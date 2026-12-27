#![allow(dead_code, clippy::unwrap_used)]
use std::path::PathBuf;

use kaiju_engine::*;

pub fn content_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../content")
}

/// The on-disk content with sim tuning neutralised back to the design-brief baseline, so rule
/// tests assert the documented numbers no matter how `balance.json` is currently tuned.
pub fn content() -> ContentRegistry {
    let mut c = ContentRegistry::load_and_validate(content_dir()).expect("content must validate");
    let t = &mut c.balance.tuning;
    t.kaiju_hp_pct = 100;
    t.kaiju_damage_pct = 100;
    t.wave_hp_pct = vec![100; 3];
    t.wave_damage_pct = vec![100; 3];
    for (players, hull, scale) in [(2, 28, 100), (3, 36, 145), (4, 40, 145), (5, 48, 175), (6, 56, 205)] {
        let row = c.balance.scaling.get_mut(&players.to_string()).expect("scaling row");
        row.starting_hull = hull;
        row.kaiju_scale_pct = scale;
        row.kaiju_damage_pct = 100;
    }
    c
}

pub fn sources() -> ContentSources {
    let d = content_dir();
    let r = |f: &str| std::fs::read_to_string(d.join(f)).unwrap();
    ContentSources {
        balance: r("balance.json"),
        cards: r("cards.json"),
        stations: r("stations.json"),
        relics: r("relics.json"),
        kaijus: r("kaijus.json"),
        cosmetics: r("cosmetics.json"),
        manifest: std::fs::read_to_string(d.join("../assets/sculta-manifest.json")).unwrap(),
    }
}

pub fn lobby(c: &ContentRegistry, n: usize, seed: u64) -> GameState {
    let mut s = GameState::new(seed, c);
    for i in 0..n {
        apply_command(&mut s, c, Command::AddPilot { name: format!("P{i}") }).unwrap();
        apply_command(&mut s, c, Command::ClaimStation { pilot_id: i as u8, station: c.stations[i].id.clone() }).unwrap();
    }
    s
}

/// Started game with stations claimed in content order (blade, reactor, aegis, artillery, bridge, thrusters).
pub fn game(c: &ContentRegistry, n: usize, seed: u64) -> GameState {
    let mut s = lobby(c, n, seed);
    apply_command(&mut s, c, Command::StartRun).unwrap();
    s
}

/// Put a fresh copy of a card straight into a pilot's hand and return its instance id.
pub fn give(s: &mut GameState, c: &ContentRegistry, pilot: u8, card: &str) -> u32 {
    let id = s.next_instance_id;
    s.next_instance_id += 1;
    let card = c.card_idx(card).unwrap_or_else(|| panic!("no card {card}"));
    s.pilots[pilot as usize].hand.push(CardInstance { id, card, bonus_damage: 0, bonus_shield: 0, retain_bonus: 0, cost_override: None, temporary: false, force_exhaust: false, flicked_from: None });
    id
}

pub fn play(s: &mut GameState, c: &ContentRegistry, pilot: u8, inst: u32, part: Option<u8>, ally: Option<u8>) -> Vec<GameEvent> {
    apply_command(s, c, Command::PlayCard { pilot_id: pilot, card_instance_id: inst, target_part_id: part, target_pilot_id: ally, extra_card_instance_id: None }).expect("play should succeed")
}

/// Give + play in one step with plenty of energy.
pub fn cast(s: &mut GameState, c: &ContentRegistry, pilot: u8, card: &str, part: Option<u8>, ally: Option<u8>) -> Vec<GameEvent> {
    s.pilots[pilot as usize].energy += 3;
    let id = give(s, c, pilot, card);
    play(s, c, pilot, id, part, ally)
}

/// Empty every hand so turn-end effects are isolated.
pub fn clear_hands(s: &mut GameState) {
    for p in &mut s.pilots {
        let hand = std::mem::take(&mut p.hand);
        p.discard.extend(hand);
    }
}

pub fn resolve(s: &mut GameState, c: &ContentRegistry) -> Vec<GameEvent> {
    apply_command(s, c, Command::ResolveTurn).unwrap()
}

pub fn advance(s: &mut GameState, c: &ContentRegistry) -> Vec<GameEvent> {
    apply_command(s, c, Command::AdvanceTurn).unwrap()
}

pub fn kaiju(s: &GameState) -> &KaijuState {
    s.kaiju.as_ref().unwrap()
}

pub fn has<F: Fn(&EventKind) -> bool>(ev: &[GameEvent], f: F) -> bool {
    ev.iter().any(|e| f(&e.kind))
}

pub fn relic(s: &mut GameState, c: &ContentRegistry, id: &str) {
    s.relics.push(c.relic_idx(id).unwrap());
}

/// Kill the current Kaiju instantly (Core to 1 HP, then a Spark to the Core).
pub fn win_wave(s: &mut GameState, c: &ContentRegistry) -> Vec<GameEvent> {
    s.kaiju.as_mut().unwrap().core_hp = 1;
    cast(s, c, 0, "spark", Some(CORE_TARGET), None)
}

pub fn draft_all(s: &mut GameState, c: &ContentRegistry) {
    for i in 0..s.pilots.len() {
        apply_command(s, c, Command::DraftPick { pilot_id: i as u8, choice: 0 }).unwrap();
    }
}

/// Drive the run to the Field Hangar (after wave 2).
pub fn to_hangar(s: &mut GameState, c: &ContentRegistry) {
    win_wave(s, c);
    draft_all(s, c);
    assert_eq!(s.wave, 1);
    win_wave(s, c);
    draft_all(s, c);
    assert_eq!(s.phase, Phase::RelicVote);
    for i in 0..s.pilots.len() {
        apply_command(s, c, Command::RelicVote { pilot_id: i as u8, choice: 0 }).unwrap();
    }
    assert_eq!(s.phase, Phase::Hangar);
}

/// Deterministic scripted crew used for replay tests: plays every affordable card with default
/// targets, fires Sync when ready, and takes the first option everywhere else.
pub fn autoplay(c: &ContentRegistry, n: usize, seed: u64) -> (GameState, Vec<Command>, Vec<GameEvent>) {
    let mut s = lobby(c, n, seed);
    let mut cmds = Vec::new();
    let mut events = Vec::new();
    let run = |s: &mut GameState, cmd: Command, cmds: &mut Vec<Command>, events: &mut Vec<GameEvent>| -> bool {
        match apply_command(s, c, cmd.clone()) {
            Ok(ev) => {
                cmds.push(cmd);
                events.extend(ev);
                true
            }
            Err(_) => false,
        }
    };
    run(&mut s, Command::StartRun, &mut cmds, &mut events);
    let mut guard = 0;
    while !s.is_over() && guard < 5000 {
        guard += 1;
        match s.phase {
            Phase::CombatTurn => {
                let mut progressed = true;
                while progressed && s.phase == Phase::CombatTurn {
                    progressed = false;
                    for p in 0..n {
                        let ids: Vec<u32> = s.pilots[p].hand.iter().map(|c| c.id).collect();
                        for id in ids {
                            if s.phase != Phase::CombatTurn {
                                break;
                            }
                            let cmd = Command::PlayCard { pilot_id: p as u8, card_instance_id: id, target_part_id: None, target_pilot_id: None, extra_card_instance_id: None };
                            if run(&mut s, cmd, &mut cmds, &mut events) {
                                progressed = true;
                            }
                        }
                    }
                    if s.phase == Phase::CombatTurn && s.titan.sync_ready {
                        for p in 0..n {
                            run(&mut s, Command::TriggerSync { pilot_id: p as u8 }, &mut cmds, &mut events);
                        }
                    }
                }
                if s.phase == Phase::CombatTurn {
                    run(&mut s, Command::ResolveTurn, &mut cmds, &mut events);
                }
            }
            Phase::TurnClimax => {
                run(&mut s, Command::AdvanceTurn, &mut cmds, &mut events);
            }
            Phase::CardDraft => {
                for p in 0..n {
                    run(&mut s, Command::DraftPick { pilot_id: p as u8, choice: 0 }, &mut cmds, &mut events);
                }
            }
            Phase::RelicVote => {
                for p in 0..n {
                    run(&mut s, Command::RelicVote { pilot_id: p as u8, choice: 0 }, &mut cmds, &mut events);
                }
            }
            Phase::Hangar => {
                for p in 0..n {
                    run(&mut s, Command::HangarChoice { pilot_id: p as u8, choice: HangarChoice::RepairHull }, &mut cmds, &mut events);
                    run(&mut s, Command::EndTurnReady { pilot_id: p as u8 }, &mut cmds, &mut events);
                }
            }
            Phase::Lobby | Phase::Victory | Phase::Defeat => break,
        }
    }
    (s, cmds, events)
}
