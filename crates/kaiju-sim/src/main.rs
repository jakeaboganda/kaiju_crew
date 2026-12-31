//! kaiju-sim: Monte Carlo balance for the bucket game.
//!
//! `sim` measures the current content, `calibrate` searches the bucket sizes that hit the target
//! clear rates and writes them into `content/waves.json`.

mod bots;
mod night;
mod runner;

use std::path::{Path, PathBuf};
use std::time::Instant;

use clap::{Parser, Subcommand};
use kaiju_engine::content::{SlotRow, WaveDef, WAVES};
use kaiju_engine::{CardIdx, ContentRegistry, PassiveKind, Symbol};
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
    /// What if crews had other deck sizes? For each size, Waves 3-5 are rescaled until the crew wins
    /// about as often as intended, so sizes can be compared like for like. Writes nothing.
    Decks {
        #[arg(long, value_delimiter = ',', default_value = "11,10,9,8,7,6")]
        sizes: Vec<usize>,
        /// Human delays in percent of the bots' usual pace (70 = a quick crew)
        #[arg(long, default_value_t = 100)]
        tempo: u64,
    },
    /// Whole nights: four drops chosen in the War Room, then the apex. Exits 1 if a design target is missed.
    Night,
    /// Fit the `threat` tables of content/campaign.json to the win rate of a night.
    NightCalibrate {
        #[arg(long)]
        dry_run: bool,
    },
    /// Search bucket sizes per wave and crew size, and write them into content/waves.json
    Calibrate {
        /// Print the table without writing it
        #[arg(long)]
        dry_run: bool,
    },
}

/// Coordinated full-run win rate to aim for. Early waves are held back by the casual floors below,
/// so nearly all of the risk lands on Waves 4 and 5.
const GOAL: f64 = 0.55;
/// Coordinated clear rates for the first three waves.
const EARLY: [f64; 3] = [0.995, 0.975, 0.92];
/// A casual crew that reaches one of these waves should still usually clear it.
const CASUAL_FLOOR: [f64; 2] = [0.92, 0.75];
const FULL_RUN: std::ops::RangeInclusive<f64> = 0.48..=0.62;
/// Crews of five and six get longer turns so that casual ones stand a chance; coordinated ones may win more.
const BIG_FULL_RUN: std::ops::RangeInclusive<f64> = 0.48..=0.75;
const BIG_CASUAL_RUN: f64 = 0.12;
const CASUAL_WAVE1: f64 = 0.88;

/// A crew size, with an Aegis aboard or without.
#[derive(Clone, Copy)]
struct Squad {
    n: usize,
    aegis: bool,
}

impl Squad {
    /// Six mechs always include the Aegis.
    fn all(players: &[usize]) -> Vec<Squad> {
        [true, false].into_iter().flat_map(|aegis| players.iter().filter(move |n| aegis || **n < 6).map(move |n| Squad { n: *n, aegis })).collect()
    }
    fn seats(self, c: &ContentRegistry) -> Vec<Vec<usize>> {
        crews(self.n, c.stations.iter().position(|s| s.passive == PassiveKind::Guardian).unwrap_or(0), self.aegis)
    }
    fn rows(self, w: &mut WaveDef) -> &mut std::collections::BTreeMap<String, SlotRow> {
        if self.aegis { &mut w.slots } else { &mut w.slots_no_aegis }
    }
    fn label(self) -> String {
        format!("{}p {}", self.n, if self.aegis { "aegis   " } else { "no aegis" })
    }
}

fn batch(c: &ContentRegistry, n: Squad, policy: Policy, runs: u64, seed: u64, last: usize) -> Vec<RunLog> {
    batch_at(c, n, policy, runs, seed, last, 100)
}

fn batch_at(c: &ContentRegistry, n: Squad, policy: Policy, runs: u64, seed: u64, last: usize, tempo: u64) -> Vec<RunLog> {
    let seats = n.seats(c);
    (0..runs).into_par_iter().map(|r| run(c, &seats[r as usize % seats.len()], policy, seed.wrapping_add(r.wrapping_mul(0x9e37_79b9)), last, tempo)).collect()
}

/// Clear rate of `wave` among the runs that reached it.
fn clear_rate(logs: &[RunLog], wave: usize) -> f64 {
    let reached = logs.iter().filter(|l| l.waves.len() > wave).count();
    let cleared = logs.iter().filter(|l| l.waves.get(wave).is_some_and(|w| w.cleared)).count();
    if reached == 0 { 0.0 } else { cleared as f64 / reached as f64 }
}

/// How long a wave may take on average.
const LENGTH: [(f64, f64); WAVES] = [(2.0, 3.0), (2.0, 3.0), (3.0, 5.0), (3.0, 5.0), (3.0, 5.0)];
/// Coordinated turns per wave to aim for: a band, any value inside is fine.
const TURNS: [(f64, f64); WAVES] = [(2.1, 2.9), (2.3, 3.0), (3.1, 4.5), (3.2, 4.7), (3.2, 4.7)];
/// Plates a coordinated crew should lose per wave and pilot. Also what tells the search which way is harder
/// while the clear rate is still flat at 100%.
const PLATES: [(f64, f64); WAVES] = [(0.0, 0.2), (0.1, 0.4), (0.3, 0.9), (0.4, 1.6), (0.4, 1.9)];

/// How far outside the band `x` is.
fn off(x: f64, (lo, hi): (f64, f64)) -> f64 {
    (lo - x).max(x - hi).max(0.0)
}

fn reload_share(logs: &[RunLog]) -> f64 {
    let late: Vec<bool> = logs.iter().filter(|l| l.waves.len() > 2).map(|l| l.waves[2..].iter().any(|w| w.reloads > 0)).collect();
    late.iter().filter(|x| **x).count() as f64 / late.len().max(1) as f64
}

/// Walk the four bucket sizes of each wave, one slot at a time, towards the clear rate and the turn
/// count. Waves are settled in order: a wave is judged on the
/// plates its crews really arrive with.
fn calibrate(c: &mut ContentRegistry, squad: Squad, runs: u64, seed: u64) {
    let n = squad.n;
    let mut alive = 1.0;
    let mut last = SlotRow { turns: 5, danger: 2 + n, dual: 1 + n, attacks: if n >= 5 { 3 } else { 2 }, part: 3 + n, core: 4 + 2 * n };
    for wave in 0..WAVES {
        let turns = c.waves[wave].row(n, squad.aegis).turns;
        let target = match wave {
            0..=2 => EARLY[wave],
            3 => (GOAL / alive).powf(0.45),
            _ => GOAL / alive,
        };
        // When the rampage starts decides how long a losing fight drags on.
        let starts = if wave >= 3 && turns > 4 { vec![turns, 4] } else if wave >= 3 { vec![5, 4] } else { vec![turns] };
        let mut found: Option<(f64, u32, [usize; 4])> = None;
        for turns in starts {
        let mut memo: std::collections::HashMap<[usize; 4], f64> = Default::default();
        let mut cost = |x: [usize; 4], c: &mut ContentRegistry| -> f64 {
            *memo.entry(x).or_insert_with(|| {
                let [danger, dual, part, core] = x;
                squad.rows(&mut c.waves[wave]).insert(n.to_string(), SlotRow { turns, danger, dual, attacks: last.attacks, part, core });
                let logs = batch(c, squad, Policy::Coordinated, runs, seed, wave);
                let at: Vec<u32> = logs.iter().filter_map(|l| l.waves.get(wave)).map(|w| w.turns).collect();
                let turns = f64::from(at.iter().sum::<u32>()) / at.len().max(1) as f64;
                let lost = logs.iter().filter_map(|l| l.waves.get(wave)).map(|w| f64::from(w.plates_lost)).sum::<f64>() / (at.len().max(1) * n) as f64;
                let mut cost = 0.4 * off(lost, PLATES[wave]) + 20.0 * (clear_rate(&logs, wave) - target).abs() + if wave < 2 { 2.0 } else { 6.0 } * off(turns, TURNS[wave]);
                if wave < 2 {
                    // Early waves also have to be fair to a crew that is still finding the buttons.
                    cost += 10.0 * (CASUAL_FLOOR[wave] - clear_rate(&batch(c, squad, Policy::Casual, runs, seed, wave), wave)).max(0.0);
                }
                // Readable shapes: two dangers are each smaller than a lone one, parts are worth
                // hitting, a core is bigger than a part.
                let ratio = |a: usize, b: usize| a as f64 / b as f64;
                cost + 4.0 * (off(ratio(dual, danger), (0.6, 0.85)) + off(ratio(part, danger), (0.6, 2.0)) + off(ratio(core, part), (1.25, 2.2)))
            })
        };
        // The clear rate is flat for a long way and then falls off a cliff (the rampage). Find the edge
        // first: attacks take a fixed share of what the crew can play in a turn, and the Kaiju's body
        // grows until the target is met.
        let mut x = [0; 4];
        let mut best = f64::MAX;
        for share in if n >= 5 { [0.32, 0.46] } else { [0.26, 0.34] } {
            let shape = |k: f64| {
                let hit = share * 3.6 * n as f64;
                [hit.round() as usize, (hit * 0.75).round() as usize, k.round() as usize, ((k * 1.6).round() as usize).min(30)].map(|v| v.max(2))
            };
            let (mut lo, mut hi) = (2.0, 24.0);
            for _ in 0..6 {
                let mid = (lo + hi) / 2.0;
                let [danger, dual, part, core] = shape(mid);
                squad.rows(&mut c.waves[wave]).insert(n.to_string(), SlotRow { turns, danger, dual, attacks: last.attacks, part, core });
                if clear_rate(&batch(c, squad, Policy::Coordinated, runs, seed, wave), wave) > target { lo = mid } else { hi = mid }
            }
            for k in [lo, hi, lo * 0.85, lo * 0.7] {
                let v = cost(shape(k), c);
                if v < best {
                    (best, x) = (v, shape(k));
                }
            }
        }
        let mut step = 2;
        while step > 0 {
            let mut better = None;
            // Single sizes, and the two pairs that belong together.
            for m in [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1], [1, 1, 0, 0], [0, 0, 1, 1i64], [1, 1, -1, -1]] {
                for sign in [-1, 1] {
                    let y: [usize; 4] = std::array::from_fn(|i| (x[i] as i64 + m[i] * sign * step).clamp(2, [18, 14, 24, 30][i]) as usize);
                    let v = cost(y, c);
                    if v < best {
                        best = v;
                        better = Some(y);
                    }
                }
            }
            match better {
                Some(y) => x = y,
                None => step /= 2,
            }
        }
            if found.is_none_or(|f| best < f.0) {
                found = Some((best, turns, x));
            }
        }
        let Some((best, turns, x)) = found else { return };
        last = SlotRow { turns, danger: x[0], dual: x[1], attacks: last.attacks, part: x[2], core: x[3] };
        squad.rows(&mut c.waves[wave]).insert(n.to_string(), last.clone());
        let r = clear_rate(&batch(c, squad, Policy::Coordinated, runs * 4, seed ^ 0x55, wave), wave);
        alive *= r;
        println!("  {} wave {}: {last:?}  clear {:.1}% (aim {:.1}%)  cost {best:.2}", squad.label(), wave + 1, r * 100.0, target * 100.0);
    }
}

/// Cut a deck to `size`, always taking from the card it holds most of, never the last of an icon.
fn trim(c: &ContentRegistry, deck: &[CardIdx], size: usize) -> Vec<CardIdx> {
    let mut deck = deck.to_vec();
    let covered = |d: &[CardIdx]| Symbol::BASE.iter().all(|s| d.iter().any(|x| c.card(*x).symbols.contains(s)));
    while deck.len() > size {
        let copies = |x: CardIdx| deck.iter().filter(|y| **y == x).count();
        let mut order: Vec<usize> = (0..deck.len()).collect();
        order.sort_by_key(|i| std::cmp::Reverse(copies(deck[*i])));
        let Some(cut) = order.into_iter().find(|i| {
            let mut rest = deck.clone();
            rest.remove(*i);
            covered(&rest)
        }) else { break };
        deck.remove(cut);
    }
    deck
}

fn decks(base: &ContentRegistry, players: &[usize], sizes: &[usize], runs: u64, seed: u64, tempo: u64) {
    println!("crew deck | as is: win reload | rescaled: slots win  turns W3/W4/W5  reload  plates lost  cards each per late wave  starved");
    for &n in players {
        let crew = Squad { n, aegis: true };
        for &size in sizes {
            let mut c = base.clone();
            for s in 0..c.stations.len() {
                c.stations[s].starter = trim(base, &base.stations[s].starter, size);
            }
            let wins = |l: &[RunLog]| l.iter().filter(|x| x.victory).count() as f64 / l.len() as f64;
            let as_is = batch_at(&c, crew, Policy::Coordinated, runs, seed, WAVES - 1, tempo);
            let scaled = |f: f64| {
                let mut c = c.clone();
                for w in 2..WAVES {
                    if let Some(r) = c.waves[w].slots.get_mut(&n.to_string()) {
                        let k = |x: usize| ((x as f64 * f).round() as usize).max(2);
                        *r = SlotRow { turns: r.turns, danger: k(r.danger), dual: k(r.dual), attacks: r.attacks, part: k(r.part), core: k(r.core) };
                    }
                }
                c
            };
            let (mut lo, mut hi) = (0.4, 2.5);
            for _ in 0..8 {
                let mid = (lo + hi) / 2.0;
                if wins(&batch_at(&scaled(mid), crew, Policy::Coordinated, runs / 4, seed ^ 1, WAVES - 1, tempo)) > GOAL { lo = mid } else { hi = mid }
            }
            let f = (lo + hi) / 2.0;
            let logs = batch_at(&scaled(f), crew, Policy::Coordinated, runs, seed ^ 2, WAVES - 1, tempo);
            let at = |w: usize, m: &dyn Fn(&runner::WaveLog) -> f64| {
                let v: Vec<f64> = logs.iter().filter_map(|l| l.waves.get(w)).map(m).collect();
                v.iter().sum::<f64>() / v.len().max(1) as f64
            };
            let turns = |w| at(w, &|x| f64::from(x.turns));
            let lost: f64 = (2..WAVES).map(|w| at(w, &|x| f64::from(x.plates_lost))).sum();
            let cards = (2..WAVES).map(|w| at(w, &|x| f64::from(x.cards))).sum::<f64>() / 3.0 / n as f64;
            println!(
                "{n}p   {size:>3}  | {:>5.1}% {:>4.0}%    | x{f:.2} {:>5.1}%  {:.1}/{:.1}/{:.1}  {:>4.0}%  {lost:.1}  {cards:.1}  {}",
                wins(&as_is) * 100.0, reload_share(&as_is) * 100.0, wins(&logs) * 100.0, turns(2), turns(3), turns(4), reload_share(&logs) * 100.0, logs.iter().map(|l| l.starved).sum::<u32>()
            );
        }
    }
}

/// Replace every `"N": { "danger": … }` line of waves.json, leaving the rest of the file alone.
fn write_slots(dir: &Path, c: &ContentRegistry) -> std::io::Result<()> {
    let path = dir.join("waves.json");
    let text = std::fs::read_to_string(&path)?;
    let mut rows = c.waves.iter().flat_map(|w| w.slots.values().chain(w.slots_no_aegis.values()));
    let mut out = String::new();
    for line in text.lines() {
        match (line.contains("\"danger\":"), line.split_once('{')) {
            (true, Some((head, _))) => {
                let r = rows.next().ok_or_else(|| std::io::Error::other("more slot rows in the file than in the content"))?;
                let comma = if line.trim_end().ends_with(',') { "," } else { "" };
                out += &format!("{head}{{ \"turns\": {}, \"danger\": {}, \"dual\": {}, \"attacks\": {}, \"part\": {}, \"core\": {} }}{comma}\n", r.turns, r.danger, r.dual, r.attacks, r.part, r.core);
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
    let mut table = None;
    for n in Squad::all(players) {
        if table != Some(n.aegis) {
            println!("{}", if n.aegis { "== SQUADS WITH AN AEGIS" } else { "== SQUADS WITHOUT AN AEGIS" });
            table = Some(n.aegis);
        }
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
            // Of the runs that reach Wave 3: how many reload at least once in Waves 3-5.
            let late = reload_share(&logs);
            // And of all Wave 3-5 fights, how many see one.
            let fights: Vec<u32> = logs.iter().flat_map(|l| l.waves.iter().skip(2)).map(|w| w.reloads).collect();
            let fights = fights.iter().filter(|x| **x > 0).count() as f64 / fights.len().max(1) as f64;
            let starved: u32 = logs.iter().map(|l| l.starved).sum();
            let stuck: u32 = logs.iter().map(|l| l.stuck).sum();
            println!("{} {policy:<12?} win {:>5.1}%  | {} |  reloads {:.1}/run, in {:.0}% of late runs, {:.0}% of late waves  starved {starved} stuck {stuck}", n.label(), wins * 100.0, waves.join(" | "), per(&|w| w.reloads), late * 100.0, fights * 100.0);
            miss(starved == 0, format!("{starved} turns opened with no legal play"));
            miss(clear_rate(&logs, 0) >= CASUAL_WAVE1, format!("wave 1 below {CASUAL_WAVE1}"));
            if policy == Policy::Coordinated {
                for w in 0..WAVES {
                    let at: Vec<f64> = logs.iter().filter_map(|l| l.waves.get(w)).map(|x| x.turns.into()).collect();
                    let turns = at.iter().sum::<f64>() / at.len().max(1) as f64;
                    miss(off((turns * 10.0).round() / 10.0, LENGTH[w]) == 0.0, format!("wave {} takes {turns:.2} turns", w + 1));
                }
                let goal = if n.n >= 5 { BIG_FULL_RUN } else { FULL_RUN };
                miss(goal.contains(&wins), format!("full-run win rate {:.1}% outside {:.0}-{:.0}%", wins * 100.0, goal.start() * 100.0, goal.end() * 100.0));
            } else if n.n >= 5 {
                miss(wins >= BIG_CASUAL_RUN, format!("casual full-run win rate {:.1}% below {:.0}%", wins * 100.0, BIG_CASUAL_RUN * 100.0));
            }
        }
    }
    // Every pair of stations on its own: two decks must never paint themselves into a corner.
    let per_pair = (runs / 5).max(200);
    for pair in [true, false].into_iter().flat_map(|aegis| Squad { n: 2, aegis }.seats(c)) {
        let logs: Vec<RunLog> = (0..per_pair).into_par_iter().map(|r| run(c, &pair, if r % 2 == 0 { Policy::Coordinated } else { Policy::Casual }, seed.wrapping_add(r * 7919), WAVES - 1, 100)).collect();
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
        Cmd::Night => {
            let ok = night::report(&c, &cli.players, cli.runs, cli.seed);
            println!("{:.1}s — {}", t.elapsed().as_secs_f32(), if ok { "all targets met" } else { "TARGETS MISSED" });
            if !ok {
                std::process::exit(1);
            }
        }
        Cmd::NightCalibrate { dry_run } => {
            night::calibrate(&mut c, &cli.players, cli.runs, cli.seed);
            if !dry_run && let Err(e) = night::write_threat(&cli.content, &c) {
                eprintln!("could not write campaign.json: {e}");
                std::process::exit(1);
            }
            println!("{:.1}s", t.elapsed().as_secs_f32());
        }
        Cmd::Decks { sizes, tempo } => {
            decks(&c, &cli.players, &sizes, cli.runs, cli.seed, tempo);
            println!("{:.1}s", t.elapsed().as_secs_f32());
        }
        Cmd::Calibrate { dry_run } => {
            for n in Squad::all(&cli.players) {
                calibrate(&mut c, n, cli.runs, cli.seed);
                let logs = batch(&c, n, Policy::Coordinated, cli.runs * 4, cli.seed ^ 0xabcd, WAVES - 1);
                println!("  {} full run {:.1}%", n.label(), logs.iter().filter(|l| l.victory).count() as f64 / logs.len() as f64 * 100.0);
            }
            if !dry_run && let Err(e) = write_slots(&cli.content, &c) {
                eprintln!("could not write waves.json: {e}");
                std::process::exit(1);
            }
            println!("{:.1}s{}", t.elapsed().as_secs_f32(), if dry_run { " (not written)" } else { " — content/waves.json updated" });
        }
    }
}
