//! Single-terminal interactive playtester: one human drives every pilot of a 2P/3P crew.

use std::io::{BufRead, Write};
use std::path::Path;

use kaiju_engine::view::{pilot_view, tv_view, CardIcon, IconKind};
use kaiju_engine::{apply_command, Command, ContentRegistry, EventKind, GameEvent, GameState, HangarChoice, Phase, UpgradeMode, CORE_TARGET};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
pub struct Replay {
    pub seed: u64,
    pub players: usize,
    pub victory: bool,
    pub total_turns: u32,
    pub commands: Vec<Command>,
}

const R: &str = "\x1b[0m";
const BOLD: &str = "\x1b[1m";
const RED: &str = "\x1b[31m";
const GRN: &str = "\x1b[32m";
const YEL: &str = "\x1b[33m";
const BLU: &str = "\x1b[34m";
const MAG: &str = "\x1b[35m";
const CYN: &str = "\x1b[36m";
const DIM: &str = "\x1b[2m";

fn icon(i: &CardIcon) -> String {
    let (sym, col) = match i.kind {
        IconKind::Damage => ("dmg", RED),
        IconKind::DamageAll => ("dmg-all", RED),
        IconKind::DamageCore => ("core", RED),
        IconKind::Shield => ("shield", BLU),
        IconKind::Heat => ("heat", YEL),
        IconKind::Draw => ("draw", GRN),
        IconKind::Energy => ("energy", CYN),
        IconKind::GiveEnergy => ("give-energy", CYN),
        IconKind::LockOn => ("lock", MAG),
        IconKind::Stagger => ("stagger", MAG),
        IconKind::Topple => ("topple", MAG),
        IconKind::Flick => ("flick", GRN),
        IconKind::Sync => ("sync%", CYN),
        IconKind::Heal => ("repair", GRN),
        IconKind::Cleanse => ("cleanse", GRN),
        IconKind::Mark => ("mark+", MAG),
        IconKind::Firewall => ("firewall", BLU),
        IconKind::Evade => ("evade", BLU),
        IconKind::Reduce => ("reduce-incoming", BLU),
        IconKind::Power => ("power", YEL),
        IconKind::Carry => ("carry-shield", BLU),
        IconKind::AntiPierce => ("anti-pierce", BLU),
        IconKind::Copy => ("copy", GRN),
        IconKind::Junk => ("+junk", DIM),
        IconKind::Counter => ("riposte", RED),
    };
    let times = if i.times > 1 { format!("x{}", i.times) } else { String::new() };
    let boost = if i.boosted { BOLD } else { "" };
    format!("{col}{boost}{sym} {:+}{times}{R}", i.value)
}

fn show(s: &GameState, c: &ContentRegistry) {
    let tv = tv_view(s, c);
    println!("\n{BOLD}── {} · wave {} turn {} · phase {:?} ──{R}", tv.appearance.name, tv.wave + 1, tv.wave_turn, tv.phase);
    let red = if tv.in_redline { format!("{RED}{BOLD} REDLINE{R}") } else { String::new() };
    println!(
        "Hull {GRN}{}/{}{R}  Shield {BLU}{}{R} vs incoming {RED}{}{R}{}  Heat {YEL}{}/{}{R}{red}  Sync {CYN}{}%{R}{}",
        tv.hull,
        tv.max_hull,
        tv.shield,
        tv.incoming_total,
        if tv.perfect_block_ready { format!(" {YEL}{BOLD}PERFECT BLOCK READY{R}") } else { String::new() },
        tv.heat,
        tv.redline_threshold,
        tv.sync,
        if tv.sync_ready { format!(" {CYN}{BOLD}SYNC READY (type: s){R}") } else { String::new() }
    );
    if let Some(k) = &tv.kaiju {
        println!("{BOLD}{}{R} ({})  Core {RED}{}/{}{R}{}", k.name, k.class, k.core_hp, k.core_max, if k.phase2 { format!(" {RED}PHASE 2{R}") } else { String::new() });
        for p in &k.parts {
            if p.broken {
                println!("  [{}] {DIM}{} — BROKEN{R}", p.index, p.name);
                continue;
            }
            let i = p.intent.as_ref();
            let intent = i.map_or(String::new(), |i| {
                let mut t = format!("{} {RED}{}{R}", i.name, i.damage);
                if i.pierce {
                    t.push_str(" pierce");
                }
                if !i.jam_targets.is_empty() {
                    t.push_str(&format!(" jam->{:?}", i.jam_targets));
                }
                if i.mech_heat != 0 {
                    t.push_str(&format!(" +{} heat", i.mech_heat));
                }
                if i.guard_core != 0 {
                    t.push_str(" guards-core");
                }
                t
            });
            let mut tags = String::new();
            if p.lock_on > 0 {
                tags.push_str(&format!(" {MAG}lock x{}{R}", p.lock_on));
            }
            if p.stagger > 0 {
                tags.push_str(&format!(" {MAG}stagger {}{R}", p.stagger));
            }
            if p.toppled {
                tags.push_str(&format!(" {MAG}{BOLD}TOPPLED{R}"));
            }
            if p.salvage {
                tags.push_str(&format!(" {YEL}salvage{R}"));
            }
            println!("  [{}] {} {}/{}{tags}  → {intent}", p.index, p.name, p.hp, p.max_hp);
        }
    }
    for i in 0..s.pilots.len() {
        let Some(v) = pilot_view(s, c, i as u8) else { continue };
        println!("{BOLD}P{i} {}{R} [{}] energy {CYN}{}{R}  draw {} / discard {} / exhaust {}", v.name, v.station.as_deref().unwrap_or("-"), v.energy, v.draw_count, v.discard_count, v.exhaust_count);
        for (n, h) in v.hand.iter().enumerate() {
            let icons: Vec<String> = h.view.icons.iter().map(icon).collect();
            let dim = if h.playable { "" } else { DIM };
            println!("    {dim}{n}: ({}) {}{R} {}{}", h.view.cost, h.view.name, icons.join(" "), if h.flicked { " [flicked]" } else { "" });
        }
    }
}

fn narrate(c: &ContentRegistry, ev: &[GameEvent]) {
    for e in ev {
        match &e.kind {
            EventKind::DamageDealt { part, amount, toppled, .. } => println!("  {RED}» {} dmg to {}{}{R}", amount, part.map_or("CORE".to_string(), |p| format!("part {p}")), if *toppled { " (toppled +50%)" } else { "" }),
            EventKind::PartBroken { part, salvage, .. } => println!("  {YEL}{BOLD}» PART {part} BROKEN{}{R}", if *salvage { " — salvage!" } else { "" }),
            EventKind::EnemyAttack { part, damage, blocked, hull_damage, .. } => println!("  {RED}« part {part} hits for {damage} (blocked {blocked}, hull -{hull_damage}){R}"),
            EventKind::PerfectBlock { .. } => println!("  {YEL}{BOLD}★ PERFECT BLOCK{R}"),
            EventKind::SyncTriggered { damage, cascade, .. } => println!("  {CYN}{BOLD}⚡ SYNC FINISHER {damage} dmg{}{R}", if *cascade { " (cascade)" } else { "" }),
            EventKind::RedlineEntered { .. } => println!("  {RED}{BOLD}♨ REDLINE{R}"),
            EventKind::RedlineBlowback { .. } => println!("  {RED}♨ Overheat shuffled into every discard{R}"),
            EventKind::CardFlicked { from, to, card, .. } => println!("  {GRN}↪ P{from} flicks {} to P{to}{R}", c.card(*card).name),
            EventKind::RelicGained { relic, .. } => println!("  {YEL}✦ Relic: {}{R}", c.relics[*relic as usize].name),
            EventKind::Phase2Triggered { .. } => println!("  {RED}{BOLD}☠ PHASE 2 — EMP ROAR{R}"),
            EventKind::WaveCleared { wave, turns } => println!("  {GRN}{BOLD}✔ Wave {} cleared in {turns} turns{R}", wave + 1),
            EventKind::RunEnded { victory, .. } => println!("  {BOLD}{}{R}", if *victory { "VICTORY" } else { "DEFEAT" }),
            _ => {}
        }
    }
}

fn help() {
    println!("{DIM}commands: p <pilot> <hand#> [part#|c] [ally#]   play a card (c = Core)");
    println!("          e   end turn (resolve + next turn)      s   fire Sync finisher");
    println!("          d <pilot> <choice#>  draft / relic vote / hangar bonus card");
    println!("          h <pilot> repair | h <pilot> up <deck#> dmg|shield | h <pilot> card <choice#>");
    println!("          go  finish hangar     ?  help     q  quit and save replay{R}");
}

pub fn run(c: &ContentRegistry, players: usize, seed: u64, stations: &[String], replay_dir: &Path) -> Result<(), String> {
    let mut s = GameState::new(seed, c);
    let mut log: Vec<Command> = Vec::new();
    let mut go = |s: &mut GameState, cmd: Command| -> Result<Vec<GameEvent>, String> {
        let ev = apply_command(s, c, cmd.clone()).map_err(|e| e.to_string())?;
        log.push(cmd);
        Ok(ev)
    };
    for i in 0..players {
        let station = stations.get(i).cloned().unwrap_or_else(|| c.stations[i].id.clone());
        go(&mut s, Command::AddPilot { name: format!("PILOT-{}", i + 1) })?;
        go(&mut s, Command::ClaimStation { pilot_id: i as u8, station })?;
    }
    go(&mut s, Command::StartRun)?;
    help();
    let stdin = std::io::stdin();
    let mut lines = stdin.lock().lines();
    while !s.is_over() {
        show(&s, c);
        match s.phase {
            Phase::CardDraft => {
                for i in 0..players {
                    if let Some(v) = pilot_view(&s, c, i as u8) {
                        let names: Vec<String> = v.draft_offers.iter().enumerate().map(|(n, o)| format!("{n}:{}", o.name)).collect();
                        println!("  P{i} draft: {}{}", names.join("  "), if v.draft_picked.is_some() { " (picked)" } else { "" });
                    }
                }
            }
            Phase::RelicVote => {
                for r in tv_view(&s, c).relic_offers {
                    println!("  relic {}: {} — {}", r.index, r.name, r.text);
                }
            }
            Phase::Hangar => println!("  {YEL}Field Hangar{R}: choose per pilot (default repair), then `go`"),
            _ => {}
        }
        print!("> ");
        let _ = std::io::stdout().flush();
        let Some(Ok(line)) = lines.next() else { break };
        let t: Vec<&str> = line.split_whitespace().collect();
        let num = |i: usize| t.get(i).and_then(|x| x.parse::<usize>().ok());
        let result: Result<Vec<GameEvent>, String> = match t.first().copied() {
            Some("q") => break,
            Some("?") | None => {
                help();
                continue;
            }
            Some("p") => match (num(1), num(2)) {
                (Some(p), Some(h)) => match s.pilots.get(p).and_then(|pl| pl.hand.get(h)).map(|i| i.id) {
                    Some(inst_id) => {
                        let part = match t.get(3).copied() {
                            Some("c") => Some(CORE_TARGET),
                            Some(x) => x.parse::<u8>().ok(),
                            None => None,
                        };
                        go(&mut s, Command::PlayCard { pilot_id: p as u8, card_instance_id: inst_id, target_part_id: part, target_pilot_id: num(4).map(|a| a as u8), extra_card_instance_id: None })
                    }
                    None => Err("no such pilot/hand index".into()),
                },
                _ => Err("usage: p <pilot> <hand#> [part#|c] [ally#]".into()),
            },
            Some("e") => match s.phase {
                Phase::CombatTurn => go(&mut s, Command::ResolveTurn).and_then(|mut ev| {
                    if s.phase == Phase::TurnClimax {
                        ev.extend(go(&mut s, Command::AdvanceTurn)?);
                    }
                    Ok(ev)
                }),
                _ => Err("not in combat".into()),
            },
            Some("s") => {
                let mut all = Vec::new();
                let mut err = None;
                for p in 0..players {
                    match go(&mut s, Command::TriggerSync { pilot_id: p as u8 }) {
                        Ok(ev) => all.extend(ev),
                        Err(e) => err = Some(e),
                    }
                }
                err.map_or(Ok(all), Err)
            }
            Some("d") => match (num(1), num(2)) {
                (Some(p), Some(ch)) => match s.phase {
                    Phase::CardDraft => go(&mut s, Command::DraftPick { pilot_id: p as u8, choice: ch }),
                    Phase::RelicVote => go(&mut s, Command::RelicVote { pilot_id: p as u8, choice: ch }),
                    _ => Err("nothing to pick".into()),
                },
                _ => Err("usage: d <pilot> <choice#>".into()),
            },
            Some("h") => match (num(1), t.get(2).copied()) {
                (Some(p), Some("repair")) => go(&mut s, Command::HangarChoice { pilot_id: p as u8, choice: HangarChoice::RepairHull }),
                (Some(p), Some("up")) => {
                    let mode = if t.get(4).copied() == Some("shield") { UpgradeMode::Shield } else { UpgradeMode::Damage };
                    go(&mut s, Command::HangarChoice { pilot_id: p as u8, choice: HangarChoice::UpgradeCard { deck_index: num(3).unwrap_or(0), mode } })
                }
                (Some(p), Some("card")) => go(&mut s, Command::HangarChoice { pilot_id: p as u8, choice: HangarChoice::DraftBonusCard { choice: num(3).unwrap_or(0) } }),
                _ => Err("usage: h <pilot> repair | up <deck#> dmg|shield | card <choice#>".into()),
            },
            Some("go") => go(&mut s, Command::ForceAdvance),
            Some(other) => Err(format!("unknown command `{other}` (? for help)")),
        };
        match result {
            Ok(ev) => narrate(c, &ev),
            Err(e) => println!("{RED}{e}{R}"),
        }
    }
    show(&s, c);
    std::fs::create_dir_all(replay_dir).map_err(|e| e.to_string())?;
    let path = replay_dir.join(format!("play-{players}p-seed{seed}-turn{}.json", s.total_turns));
    let replay = Replay { seed, players, victory: s.phase == Phase::Victory, total_turns: s.total_turns, commands: log };
    std::fs::write(&path, serde_json::to_string_pretty(&replay).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    println!("replay saved to {}", path.display());
    Ok(())
}
