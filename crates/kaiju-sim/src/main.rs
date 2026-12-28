//! kaiju-sim: Monte Carlo balance for the bucket game.
//!
//! `sim` measures the current content, `calibrate` searches the bucket sizes that hit the target
//! clear rates and writes them into `content/waves.json`.

mod bots;
mod runner;

use std::path::{Path, PathBuf};
use std::time::Instant;

use clap::{Parser, Subcommand};
use kaiju_engine::content::{SlotRow, WAVES};
use kaiju_engine::ContentRegistry;
use rayon::prelude::*;

use bots::Policy;
use runner::{crews, run, RunLog};

#[derive(Parser)]
#[command(name = "kaiju-sim", about = "KAIJU CREW balance simulator")]
struct Cli {
    /// Directory holding content/*.json
    #[arg(long, global = true, default_value = "content")]
    content: PathBuf,
    #[arg(long, global = true, default_value_t = 42)]
    seed: u64,
    /// Runs per (crew size, policy)
    #[arg(long, global = true, default_value_t = 10_000)]
    runs: u64,
    #[arg(long, global = true, value_delimiter = ',', default_value = "2,3,4,5,6")]
    players: Vec<usize>,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Measure clear rates and look for symbol starvation. Exits 1 if a design target is missed.
    Sim,
    /// Search bucket sizes per wave and crew size, and write them into content/waves.json
    Calibrate {
        /// Print the table without writing it
        #[arg(long)]
        dry_run: bool,
    },
}

/// Coordinated full-run win rate to aim for. Early waves are held back by the casual floors below,
/// so nearly all of the risk lands on Waves 4 and 5.
const GOAL: f64 = 0.67;
/// Coordinated clear rates for the first three waves.
const EARLY: [f64; 3] = [0.998, 0.995, 0.98];
/// A casual crew that reaches one of these waves should still usually clear it.
const CASUAL_FLOOR: [f64; 3] = [0.95, 0.85, 0.70];
const FULL_RUN: std::ops::RangeInclusive<f64> = 0.60..=0.75;
const CASUAL_WAVE1: f64 = 0.92;

fn batch(c: &ContentRegistry, n: usize, policy: Policy, runs: u64, seed: u64, last: usize) -> Vec<RunLog> {
    let seats = crews(n);
    (0..runs).into_par_iter().map(|r| run(c, &seats[r as usize % seats.len()], policy, seed.wrapping_add(r.wrapping_mul(0x9e37_79b9)), last)).collect()
}

/// Clear rate of `wave` among the runs that reached it.
fn clear_rate(logs: &[RunLog], wave: usize) -> f64 {
    let reached = logs.iter().filter(|l| l.waves.len() > wave).count();
    let cleared = logs.iter().filter(|l| l.waves.get(wave).is_some_and(|w| w.cleared)).count();
    if reached == 0 { 0.0 } else { cleared as f64 / reached as f64 }
}

/// Bucket sizes at difficulty `k`: slots per bucket grow with the crew's output for the clock.
fn ladder(wave: usize, n: usize) -> Vec<SlotRow> {
    // Share of the load carried by (danger, one of two dangers, part, core).
    let shape: [(f64, f64, f64, f64); WAVES] = [(0.8, 0.6, 1.4, 1.8), (0.8, 0.6, 1.3, 1.9), (0.8, 0.6, 1.4, 2.0), (0.8, 0.6, 1.5, 2.1), (0.8, 0.6, 1.4, 2.3)];
    let (d, u, p, c) = shape[wave];
    let mut out: Vec<SlotRow> = Vec::new();
    for step in 0..400 {
        let k = (1.0 + step as f64 * 0.03) * (n as f64 / 2.0).powf(0.35);
        let f = |x: f64, lo: usize, hi: usize| ((x * k * 2.0).round() as usize).clamp(lo, hi);
        // Waves 1 and 2 stay short and readable however easy that makes them for a practised crew.
        let (md, mp, mc) = match wave {
            0 => (3 + n, 4 + 2 * n, 6 + 2 * n),
            1 => (4 + n, 6 + 2 * n, 8 + 2 * n),
            _ => (18, 18, 24),
        };
        let row = SlotRow { danger: f(d, 2, md), dual: f(u, 2, 14.min(md)), part: f(p, 3, mp), core: f(c, 4, mc) };
        if out.last() != Some(&row) {
            out.push(row);
        }
    }
    out
}

fn calibrate(c: &mut ContentRegistry, n: usize, runs: u64, seed: u64) {
    // Chance that a coordinated crew is still alive.
    let mut alive = 1.0;
    for wave in 0..WAVES {
        let target = match wave {
            0..=2 => EARLY[wave],
            3 => (GOAL / alive).powf(0.42),
            _ => GOAL / alive,
        };
        let rows = ladder(wave, n);
        // Harder rows clear less often: binary search, then settle between the last few neighbours.
        let mut memo: std::collections::BTreeMap<usize, f64> = Default::default();
        let mut rate = |i: usize, c: &mut ContentRegistry| -> f64 {
            *memo.entry(i).or_insert_with(|| {
                c.waves[wave].slots.insert(n.to_string(), rows[i].clone());
                clear_rate(&batch(c, n, Policy::Coordinated, runs, seed, wave), wave)
            })
        };
        let (mut lo, mut hi) = (0, rows.len() - 1);
        while hi - lo > 1 {
            let mid = (lo + hi) / 2;
            if rate(mid, c) >= target { lo = mid } else { hi = mid }
        }
        let best = (lo.saturating_sub(2)..=(hi + 2).min(rows.len() - 1))
            .map(|i| (i, (rate(i, c) - target).abs()))
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map_or(lo, |x| x.0);
        let mut pick = best;
        // Early waves also have to be fair to a crew that is still finding the buttons.
        loop {
            c.waves[wave].slots.insert(n.to_string(), rows[pick].clone());
            if wave > 2 || pick == 0 || clear_rate(&batch(c, n, Policy::Casual, runs, seed, wave), wave) >= CASUAL_FLOOR[wave] {
                break;
            }
            pick -= 1;
        }
        let r = rate(pick, c);
        alive *= r;
        c.waves[wave].slots.insert(n.to_string(), rows[pick].clone());
        println!("  {n}p wave {}: {:?}  clear {:.1}%", wave + 1, rows[pick], r * 100.0);
    }
}

/// Replace every `"N": { "danger": … }` line of waves.json, leaving the rest of the file alone.
fn write_slots(dir: &Path, c: &ContentRegistry) -> std::io::Result<()> {
    let path = dir.join("waves.json");
    let text = std::fs::read_to_string(&path)?;
    let mut rows = c.waves.iter().flat_map(|w| w.slots.values());
    let mut out = String::new();
    for line in text.lines() {
        match (line.contains("\"danger\":"), line.split_once('{')) {
            (true, Some((head, _))) => {
                let r = rows.next().ok_or_else(|| std::io::Error::other("more slot rows in the file than in the content"))?;
                let comma = if line.trim_end().ends_with(',') { "," } else { "" };
                out += &format!("{head}{{ \"danger\": {}, \"dual\": {}, \"part\": {}, \"core\": {} }}{comma}\n", r.danger, r.dual, r.part, r.core);
            }
            _ => {
                out += line;
                out.push('\n');
            }
        }
    }
    std::fs::write(path, out)
}

fn report(c: &ContentRegistry, players: &[usize], runs: u64, seed: u64) -> bool {
    let mut ok = true;
    let mut miss = |cond: bool, what: String| {
        if !cond {
            println!("  MISSED: {what}");
            ok = false;
        }
    };
    for &n in players {
        for policy in [Policy::Coordinated, Policy::Casual] {
            let logs = batch(c, n, policy, runs, seed ^ 0xabcd, WAVES - 1);
            let wins = logs.iter().filter(|l| l.victory).count() as f64 / runs as f64;
            let waves: Vec<String> = (0..WAVES)
                .map(|w| {
                    let at: Vec<_> = logs.iter().filter_map(|l| l.waves.get(w)).collect();
                    let m = |f: &dyn Fn(&runner::WaveLog) -> f64| at.iter().map(|x| f(x)).sum::<f64>() / at.len().max(1) as f64;
                    format!("{:>3.0}% {:.1}t {:.0}s -{:.1}", clear_rate(&logs, w) * 100.0, m(&|x| x.turns.into()), m(&|x| x.clock_ms as f64 / 1000.0), m(&|x| x.plates_lost.into()))
                })
                .collect();
            let per = |f: &dyn Fn(&runner::WaveLog) -> u32| logs.iter().flat_map(|l| &l.waves).map(f).sum::<u32>() as f64 / runs as f64;
            let starved: u32 = logs.iter().map(|l| l.starved).sum();
            let stuck: u32 = logs.iter().map(|l| l.stuck).sum();
            println!("{n}p {policy:<12?} win {:>5.1}%  | {} |  reloads {:.1} syncs {:.1}  starved {starved} stuck {stuck}", wins * 100.0, waves.join(" | "), per(&|w| w.reloads), per(&|w| w.syncs));
            miss(starved == 0, format!("{starved} turns opened with no legal play"));
            miss(clear_rate(&logs, 0) >= CASUAL_WAVE1, format!("wave 1 below {CASUAL_WAVE1}"));
            if policy == Policy::Coordinated {
                miss(FULL_RUN.contains(&wins), format!("full-run win rate {:.1}% outside 60-75%", wins * 100.0));
            }
        }
    }
    // Every pair of stations on its own: two decks must never paint themselves into a corner.
    let per_pair = (runs / 5).max(200);
    for pair in crews(2) {
        let logs: Vec<RunLog> = (0..per_pair).into_par_iter().map(|r| run(c, &pair, if r % 2 == 0 { Policy::Coordinated } else { Policy::Casual }, seed.wrapping_add(r * 7919), WAVES - 1)).collect();
        let (starved, stuck): (u32, u32) = (logs.iter().map(|l| l.starved).sum(), logs.iter().map(|l| l.stuck).sum());
        let wins = logs.iter().step_by(2).filter(|l| l.victory).count() as f64 / (per_pair as f64 / 2.0);
        println!("  {:<10} + {:<10} coordinated win {:>5.1}%  starved {starved} stuck {stuck}", c.stations[pair[0]].id, c.stations[pair[1]].id, wins * 100.0);
        miss(starved == 0, "that pair starves".into());
    }
    ok
}

fn main() {
    let cli = Cli::parse();
    let mut c = match ContentRegistry::load_and_validate(&cli.content) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    };
    let t = Instant::now();
    match cli.cmd {
        Cmd::Sim => {
            let ok = report(&c, &cli.players, cli.runs, cli.seed);
            println!("{:.1}s — {}", t.elapsed().as_secs_f32(), if ok { "all targets met" } else { "TARGETS MISSED" });
            if !ok {
                std::process::exit(1);
            }
        }
        Cmd::Calibrate { dry_run } => {
            for &n in &cli.players {
                calibrate(&mut c, n, cli.runs, cli.seed);
            }
            if !dry_run && let Err(e) = write_slots(&cli.content, &c) {
                eprintln!("could not write waves.json: {e}");
                std::process::exit(1);
            }
            println!("{:.1}s{}", t.elapsed().as_secs_f32(), if dry_run { " (not written)" } else { " — content/waves.json updated" });
        }
    }
}
