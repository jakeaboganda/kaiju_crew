//! Whole nights: the War Room, the drops it leads to, and the apex.

use std::path::Path;

use kaiju_engine::campaign::{Breach, Prep, DROPS, FINALE};
use kaiju_engine::*;
use rayon::prelude::*;

use crate::bots::Policy;
use crate::runner::{fight_turn, seat, RunLog, WaveLog};
use crate::Squad;

/// How a crew reads the map.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Triage {
    /// Talks it over: sectors about to go dark first, the Rift when doom is up, map actions where they count.
    Disciplined,
    /// Everybody taps what looks good; actions whenever.
    Loose,
    /// Goes for the easiest fight and lets the map burn.
    Reckless,
}

#[derive(Debug, Clone, Default)]
pub struct NightLog {
    pub victory: bool,
    pub defended: bool,
    pub emergency: bool,
    /// Cleared or not, by drop (1-4, then the finale). `None`: never fought.
    pub drops: [Option<bool>; FINALE as usize],
    pub defense: Option<bool>,
    pub blackouts: usize,
    /// Doom when the finale begins.
    pub doom: u8,
    pub apex_strain: Option<BreachStrain>,
    pub battles: RunLog,
}

fn best_sector(s: &GameState, c: &ContentRegistry, triage: Triage, rng: &mut state::Rng) -> Option<SectorId> {
    let w = s.war.as_ref()?;
    let hurt = s.pilots.iter().filter(|p| p.plates < c.balance.max_plates).count() as i32;
    let score = |id: SectorId, b: Breach| -> i32 {
        let risk = i32::from(b.blackout_risk);
        match triage {
            Triage::Disciplined => {
                let worth = match id {
                    SectorId::RiftBarrier => 2 + 5 * i32::from(w.doom.min(3)) / 2 + 4 * risk,
                    SectorId::NavalDrydock => 3 + hurt + 2 * risk,
                    SectorId::PowerGrid => 5 + 2 * risk,
                    SectorId::MunitionsDepot => 3 + risk,
                    SectorId::CommsArray => 2 + risk,
                };
                worth + 4 * risk - i32::from(b.kaiju)
            }
            Triage::Loose => 0,
            Triage::Reckless => -10 * risk - 5 * i32::from(id == SectorId::RiftBarrier) - i32::from(b.kaiju),
        }
    };
    w.sectors.iter().filter_map(|x| x.breach.map(|b| (x.id, b))).map(|(id, b)| (score(id, b) * 8 + rng.below(8) as i32, id)).max_by_key(|x| x.0).map(|x| x.1)
}

fn war_room(s: &mut GameState, c: &ContentRegistry, triage: Triage, rng: &mut state::Rng) {
    let go = |s: &mut GameState, cmd: Command| apply_command(s, c, cmd).unwrap_or_default();
    let n = s.pilots.len();
    let prep = s.war.as_ref().map_or(Prep::None, |w| w.prep);
    let relic = rng.below(s.relic_vote.offers.len());
    let carrier = rng.below(n) as u8;
    for i in 0..n {
        let id = i as u8;
        if prep.drafts() {
            let k = rng.below(s.draft.offers[i].len());
            go(s, Command::DraftPick { pilot_id: id, choice: k });
        }
        if prep == Prep::Relic {
            go(s, Command::RelicVote { pilot_id: id, choice: relic });
        }
        if prep == Prep::DraftPrototype {
            go(s, Command::PrototypeVote { pilot_id: id, to: carrier });
        }
    }
    let Some(to) = best_sector(s, c, triage, rng) else { return };
    for i in 0..n {
        let Some(w) = &s.war else { return };
        if !map_action_ready(s, c, i) || triage == Triage::Reckless {
            continue;
        }
        let passive = s.pilots[i].station.map(|st| c.stations[st as usize].passive);
        let last = w.drop == FINALE;
        let risky = w.sectors.iter().filter(|x| x.id != to && x.breach.is_some_and(|b| b.blackout_risk)).count();
        let target = w.sector(to).breach;
        let now = triage == Triage::Loose && rng.below(100) < 35
            || match passive {
                Some(PassiveKind::Guardian) => risky > 0,
                Some(PassiveKind::Support) => to == SectorId::RiftBarrier && w.doom >= 2 || w.drop == DROPS,
                Some(PassiveKind::Evader) => last || to == SectorId::RiftBarrier,
                Some(PassiveKind::Siege) => last || target.is_some_and(|b| b.strain == Some(BreachStrain::Armored)),
                Some(PassiveKind::Tactician) => true,
                _ => last,
            };
        if now {
            go(s, Command::MapAction { pilot_id: i as u8, sector: None });
        }
    }
    for i in 0..n {
        let to = if triage == Triage::Loose { best_sector(s, c, triage, rng).unwrap_or(to) } else { to };
        go(s, Command::SectorVote { pilot_id: i as u8, sector: to });
    }
    go(s, Command::Deploy);
}

/// One night, at most up to drop `last`.
pub fn night(c: &ContentRegistry, stations: &[usize], policy: Policy, triage: Triage, seed: u64, last: u8, mixed: bool) -> NightLog {
    let mut s = seat(c, stations, seed, mixed);
    let mut rng = state::Rng::new(seed ^ 0x9e37_79b9_7f4a_7c15);
    let _ = apply_command(&mut s, c, Command::StartRun);
    let mut log = NightLog::default();
    loop {
        let Some(w) = &s.war else { return log };
        match s.phase {
            Phase::WarRoom => {
                if let Some(d) = w.deployment {
                    let drop = usize::from(w.drop) - 1;
                    if w.drop > last {
                        return log;
                    }
                    match d.kind {
                        DropKind::BaseDefense => log.defense = Some(false),
                        _ => log.drops[drop] = Some(false),
                    }
                    if d.kind == DropKind::Apex {
                        log.emergency = d.emergency;
                        log.apex_strain = d.strain;
                        log.doom = w.doom;
                    }
                    log.defended |= d.kind == DropKind::BaseDefense;
                    log.battles.waves.push(WaveLog::default());
                    let _ = apply_command(&mut s, c, Command::AdvanceTurn);
                } else if w.drop > last {
                    return log;
                } else {
                    war_room(&mut s, c, triage, &mut rng);
                }
            }
            Phase::CombatTurn => fight_turn(c, &mut s, policy, 100, &mut rng, &mut log.battles),
            Phase::ReconHold | Phase::BattleIntro | Phase::TurnClimax | Phase::WaveVictory | Phase::WaveOutro => {
                if s.phase == Phase::WaveVictory {
                    let won = Some(true);
                    match w.deployment.map(|d| d.kind) {
                        Some(DropKind::BaseDefense) => log.defense = won,
                        _ => log.drops[usize::from(w.drop) - 1] = won,
                    }
                    log.blackouts = w.sectors.iter().filter(|x| x.status == SectorStatus::Blackout).count();
                    if s.won {
                        log.victory = true;
                        return log;
                    }
                }
                let _ = apply_command(&mut s, c, Command::AdvanceTurn);
            }
            _ => return log,
        }
    }
}

pub fn batch(c: &ContentRegistry, squad: Squad, policy: Policy, triage: Triage, runs: u64, seed: u64, last: u8, mixed: bool) -> Vec<NightLog> {
    let seats = squad.seats(c);
    (0..runs).into_par_iter().map(|r| night(c, &seats[r as usize % seats.len()], policy, triage, seed.wrapping_add(r.wrapping_mul(0x9e37_79b9)), last, mixed)).collect()
}

fn share(logs: &[NightLog], f: impl Fn(&NightLog) -> bool) -> f64 {
    logs.iter().filter(|l| f(l)).count() as f64 / logs.len().max(1) as f64
}

/// Of those who fought it, how many won this drop.
fn cleared(logs: &[NightLog], drop: usize) -> f64 {
    let fought: Vec<bool> = logs.iter().filter_map(|l| l.drops[drop]).collect();
    fought.iter().filter(|x| **x).count() as f64 / fought.len().max(1) as f64
}

const WIN: std::ops::RangeInclusive<f64> = 0.45..=0.60;
const DEFENSE: std::ops::RangeInclusive<f64> = 0.20..=0.40;
/// Crews that talk hardly ever see the apex early; crews that let it all burn do.
const EMERGENCY_DISCIPLINED: f64 = 0.03;
const EMERGENCY_RECKLESS: f64 = 0.15;
/// What a talking crew should clear: the drops hurt, the finale decides. Casual crews feel every percent
/// taken off the early drops several times over, so nearly all of the risk is saved for last.
const CLEAR: [f64; 4] = [0.99, 0.98, 0.965, 0.95];
/// Threat that no drop but the finale may exceed.
const CEILING: [u32; 4] = [90, 100, 105, 110];
/// Whole-night win rate to aim for. Big crews get the top of the band: they are the hardest to keep in step.
const GOAL: f64 = 0.56;
const BIG_GOAL: f64 = 0.585;
/// Casual crews are slow and clumsy, not hopeless. Five or six of them seldom make it.
const CASUAL_WIN: f64 = 0.07;
const BIG_CASUAL_WIN: f64 = 0.03;

pub fn report(c: &ContentRegistry, players: &[usize], runs: u64, seed: u64) -> bool {
    let mut ok = true;
    let mut miss = |cond: bool, what: String| {
        if !cond {
            println!("  MISSED: {what}");
            ok = false;
        }
    };
    for n in Squad::all(players) {
        for (policy, triage) in [(Policy::Coordinated, Triage::Disciplined), (Policy::Casual, Triage::Loose), (Policy::Coordinated, Triage::Reckless)] {
            let logs = batch(c, n, policy, triage, runs, seed ^ 0xabcd, FINALE, false);
            let wins = share(&logs, |l| l.victory);
            let defense = share(&logs, |l| l.defended);
            let early = share(&logs, |l| l.emergency);
            let reached: Vec<&NightLog> = logs.iter().filter(|l| l.drops[4].is_some()).collect();
            let mean = |f: &dyn Fn(&NightLog) -> f64| reached.iter().map(|l| f(l)).sum::<f64>() / reached.len().max(1) as f64;
            let turns = logs.iter().flat_map(|l| &l.battles.waves).map(|w| f64::from(w.turns)).sum::<f64>() / logs.iter().map(|l| l.battles.waves.len()).sum::<usize>().max(1) as f64;
            let (starved, stuck): (u32, u32) = (logs.iter().map(|l| l.battles.starved).sum(), logs.iter().map(|l| l.battles.stuck).sum());
            let drops: Vec<String> = (0..5).map(|d| format!("{:>3.0}%", cleared(&logs, d) * 100.0)).collect();
            println!(
                "{} {:<11} win {:>5.1}%  drops {}  base defense {:>4.1}%  early apex {:>4.1}%  finale: doom {:.1}, {:.1} dark, strained {:.0}%  {turns:.1} turns a battle  starved {starved} stuck {stuck}",
                n.label(),
                format!("{triage:?}"),
                wins * 100.0,
                drops.join(" "),
                defense * 100.0,
                early * 100.0,
                mean(&|l| l.doom.into()),
                mean(&|l| l.blackouts as f64),
                mean(&|l| f64::from(u8::from(l.apex_strain.is_some()))) * 100.0
            );
            if std::env::var("DOOM").is_ok() {
                println!("    doom at the finale: {:?}", (0..=6).map(|d| (reached.iter().filter(|l| !l.emergency && l.doom == d).count() * 100 / reached.len().max(1), reached.iter().filter(|l| !l.emergency && l.doom == d && !l.defended).count() * 100 / reached.len().max(1))).collect::<Vec<_>>());
            }
            miss(starved == 0 && stuck == 0, format!("{starved} turns opened with no legal play, {stuck} stuck"));
            match triage {
                Triage::Disciplined => {
                    miss(WIN.contains(&wins), format!("win rate {:.1}% outside 45-60%", wins * 100.0));
                    miss(DEFENSE.contains(&defense), format!("base defense in {:.1}% of runs, outside 20-40%", defense * 100.0));
                    miss(early <= EMERGENCY_DISCIPLINED, format!("early apex in {:.1}% of disciplined runs", early * 100.0));
                }
                Triage::Reckless => miss(early >= EMERGENCY_RECKLESS, format!("reckless runs meet the early apex in only {:.1}%", early * 100.0)),
                Triage::Loose => {
                    miss(cleared(&logs, 0) >= 0.88, "casual crews lose the first drop too often".into());
                    let floor = if n.n >= 5 { BIG_CASUAL_WIN } else { CASUAL_WIN };
                    miss(wins >= floor, format!("casual win rate {:.1}% below {:.0}%", wins * 100.0, floor * 100.0));
                }
            }
        }
        // The same crews with packs picked at random: nobody may win or lose a night in the lobby.
        let logs = batch(c, n, Policy::Coordinated, Triage::Disciplined, runs, seed ^ 0x51ed, FINALE, true);
        let wins = share(&logs, |l| l.victory);
        let (starved, stuck): (u32, u32) = (logs.iter().map(|l| l.battles.starved).sum(), logs.iter().map(|l| l.battles.stuck).sum());
        println!("{} mixed packs win {:>5.1}%  starved {starved} stuck {stuck}", n.label(), wins * 100.0);
        miss(WIN.contains(&wins) && starved == 0 && stuck == 0, format!("mixed packs: win rate {:.1}% outside 45-60%, or a crew that could not play", wins * 100.0));
    }
    ok
}

/// Fit each squad's threat, drop by drop: every drop is judged on crews that really got there.
pub fn calibrate(c: &mut ContentRegistry, players: &[usize], runs: u64, seed: u64) {
    for n in Squad::all(players) {
        let key = n.n.to_string();
        for drop in 1..=FINALE {
            let i = usize::from(drop) - 1;
            let set = |c: &mut ContentRegistry, pct: u32| {
                let t = if n.aegis { &mut c.campaign.threat } else { &mut c.campaign.threat_no_aegis };
                if let Some(row) = t.get_mut(&key) {
                    row[i] = pct;
                }
            };
            let rate = |c: &mut ContentRegistry, pct: u32, runs: u64| {
                set(c, pct);
                let logs = batch(c, n, Policy::Coordinated, Triage::Disciplined, runs, seed, drop, false);
                if drop == FINALE { share(&logs, |l| l.victory) } else { cleared(&logs, i) }
            };
            let goal = if n.n >= 5 { BIG_GOAL } else { GOAL };
            let target = if drop == FINALE { goal } else { CLEAR[i] };
            let cap = CEILING.get(i).copied().unwrap_or(260);
            let (mut lo, mut hi) = (40, cap);
            while hi - lo > 6 {
                let mid = (lo + hi) / 2;
                if rate(c, mid, runs) > target { lo = mid } else { hi = mid }
            }
            // Rounding makes steps: take the best of what is around the edge.
            let mut best = (f64::MAX, lo);
            for pct in (lo.saturating_sub(6)..=(hi + 6).min(cap)).step_by(3) {
                let off = (rate(c, pct, runs * 2) - target).abs();
                if off < best.0 {
                    best = (off, pct);
                }
            }
            let pct = best.1;
            let r = rate(c, pct, runs * 2);
            println!("  {} drop {drop}: {pct}%  clear {:.1}% (aim {:.1}%)", n.label(), r * 100.0, target * 100.0);
        }
    }
}

/// Replace the `"N": [..]` rows of the two threat tables, leaving the rest of the file alone.
pub fn write_threat(dir: &Path, c: &ContentRegistry) -> std::io::Result<()> {
    let path = dir.join("campaign.json");
    let text = std::fs::read_to_string(&path)?;
    let mut rows = c.campaign.threat.values().chain(c.campaign.threat_no_aegis.values());
    let mut out = String::new();
    let mut inside = false;
    for line in text.lines() {
        inside |= line.contains("\"threat");
        match (inside && line.trim_end().trim_end_matches(',').ends_with(']'), line.split_once('[')) {
            (true, Some((head, _))) => {
                let row = rows.next().ok_or_else(|| std::io::Error::other("more threat rows in the file than in the content"))?;
                let comma = if line.trim_end().ends_with(',') { "," } else { "" };
                out += &format!("{head}{row:?}{comma}\n");
            }
            _ => {
                out += line;
                out.push('\n');
            }
        }
    }
    std::fs::write(path, out)
}
