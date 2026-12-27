//! kaiju-sim: Monte Carlo balance + fun telemetry (`sim`) and an interactive playtester (`play`).

mod bots;
mod play;
mod report;
mod runner;

use std::path::PathBuf;
use std::time::Instant;

use clap::{Parser, Subcommand};
use kaiju_engine::ContentRegistry;
use rayon::prelude::*;

use bots::Persona;
use report::{Agg, Report, StationReport};

#[derive(Parser)]
#[command(name = "kaiju-sim", about = "KAIJU CREW balance simulator and terminal playtester")]
struct Cli {
    /// Directory holding content/*.json
    #[arg(long, global = true, default_value = "content")]
    content: PathBuf,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Rayon-parallel Monte Carlo sweep
    Sim {
        /// Runs per (player count, bot) bucket
        #[arg(long, default_value_t = 2000)]
        runs: u64,
        #[arg(long, value_delimiter = ',', default_value = "2,3,4,5,6")]
        players: Vec<usize>,
        #[arg(long, default_value_t = 42)]
        seed: u64,
        #[arg(long, value_delimiter = ',', value_enum, default_value = "balanced_crew,greedy_dps,chaotic_party")]
        bots: Vec<Persona>,
        #[arg(long)]
        json_out: Option<PathBuf>,
        /// Save one sample replay (first balanced run) to this file
        #[arg(long)]
        replay_out: Option<PathBuf>,
        /// What-if override of balance.json tuning.kaiju_hp_pct (not written to disk)
        #[arg(long)]
        hp_pct: Option<i32>,
        /// What-if override of balance.json tuning.kaiju_damage_pct
        #[arg(long)]
        dmg_pct: Option<i32>,
        /// What-if override of per-player kaiju_scale_pct, e.g. `2=100,3=140`
        #[arg(long, value_delimiter = ',')]
        scale: Vec<String>,
        /// What-if override of per-player starting hull, e.g. `2=30,6=60`
        #[arg(long, value_delimiter = ',')]
        hull: Vec<String>,
        /// Print only the challenge table
        #[arg(long)]
        brief: bool,
    },
    /// Interactive terminal playtest: one human drives a whole 2P/3P crew
    Play {
        #[arg(long, default_value_t = 2)]
        players: usize,
        #[arg(long, default_value_t = 1)]
        seed: u64,
        /// Comma-separated station ids (default: first N stations)
        #[arg(long, value_delimiter = ',')]
        stations: Vec<String>,
        #[arg(long, default_value = "replays")]
        replay_dir: PathBuf,
    },
}

fn main() {
    let cli = Cli::parse();
    let mut content = match ContentRegistry::load_and_validate(&cli.content) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    };
    match cli.cmd {
        Cmd::Sim { runs, players, seed, bots, json_out, replay_out, hp_pct, dmg_pct, scale, hull, brief } => {
            if let Some(v) = hp_pct {
                content.balance.tuning.kaiju_hp_pct = v;
            }
            if let Some(v) = dmg_pct {
                content.balance.tuning.kaiju_damage_pct = v;
            }
            for (list, is_scale) in [(&scale, true), (&hull, false)] {
                for kv in list {
                    let parsed = kv.split_once('=').and_then(|(k, v)| Some((k.to_string(), v.parse::<i32>().ok()?)));
                    match parsed.and_then(|(k, v)| content.balance.scaling.get_mut(&k).map(|row| (row, v))) {
                        Some((row, v)) if is_scale => row.kaiju_scale_pct = v,
                        Some((row, v)) => row.starting_hull = v,
                        None => {
                            eprintln!("bad override `{kv}` (expected <players>=<value>)");
                            std::process::exit(2);
                        }
                    }
                }
            }
            if let Some(bad) = players.iter().find(|p| !(2..=6).contains(*p)) {
                eprintln!("player count {bad} is outside 2..=6");
                std::process::exit(2);
            }
            let start = Instant::now();
            let n_cards = content.cards.len();
            let mut buckets = Vec::new();
            let mut health = Agg::new(n_cards);
            let health_bot = if bots.contains(&Persona::BalancedCrew) { Persona::BalancedCrew } else { bots[0] };
            for &p in &players {
                for &bot in &bots {
                    let agg = (0..runs)
                        .into_par_iter()
                        .fold(
                            || Agg::new(n_cards),
                            |acc, i| {
                                let (stats, _) = runner::run_game(&content, p, bot, runner::run_seed(seed, p, bot, i), false);
                                acc.add(&stats)
                            },
                        )
                        .reduce(|| Agg::new(n_cards), Agg::merge);
                    buckets.push(report::bucket_report(p, bot, &agg));
                    if bot == health_bot {
                        health = health.merge(agg);
                    }
                }
            }
            let secs = start.elapsed().as_secs_f64();
            let total = runs * players.len() as u64 * bots.len() as u64;
            let cards = report::card_reports(&content, &health);
            let stations = content
                .stations
                .iter()
                .enumerate()
                .map(|(i, s)| StationReport { station: s.name.clone(), runs: health.station_runs[i], win_rate: if health.station_runs[i] == 0 { 0.0 } else { 100.0 * health.station_wins[i] as f64 / health.station_runs[i] as f64 } })
                .collect();
            let anomalies = report::anomalies(&buckets, &cards, &content);
            let rep = Report {
                master_seed: seed,
                runs_per_bucket: runs,
                total_runs: total,
                wall_clock_secs: secs,
                runs_per_sec: total as f64 / secs.max(1e-9),
                threads: rayon::current_num_threads(),
                buckets,
                card_health_bot: health_bot.name(),
                cards,
                stations,
                anomalies,
            };
            report::print(&rep, brief);
            if let Some(path) = json_out {
                match serde_json::to_string_pretty(&rep).map(|j| std::fs::write(&path, j)) {
                    Ok(Ok(())) => println!("report written to {}", path.display()),
                    other => eprintln!("could not write {}: {other:?}", path.display()),
                }
            }
            if let Some(path) = replay_out {
                let p = players[0];
                let rs = runner::run_seed(seed, p, health_bot, 0);
                let (stats, commands) = runner::run_game(&content, p, health_bot, rs, true);
                let replay = play::Replay { seed: rs, players: p, victory: stats.victory, total_turns: stats.total_turns, commands };
                match serde_json::to_string(&replay).map(|j| std::fs::write(&path, j)) {
                    Ok(Ok(())) => println!("sample replay written to {}", path.display()),
                    other => eprintln!("could not write {}: {other:?}", path.display()),
                }
            }
        }
        Cmd::Play { players, seed, stations, replay_dir } => {
            if !(2..=3).contains(&players) {
                eprintln!("play supports a 2P or 3P crew");
                std::process::exit(2);
            }
            if let Err(e) = play::run(&content, players, seed, &stations, &replay_dir) {
                eprintln!("{e}");
                std::process::exit(1);
            }
        }
    }
}
