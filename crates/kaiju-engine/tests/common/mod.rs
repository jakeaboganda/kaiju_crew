#![allow(dead_code, clippy::unwrap_used)]
use std::path::PathBuf;

use kaiju_engine::content::SlotRow;
use kaiju_engine::*;

pub fn content_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../content")
}

/// The on-disk content with fixed bucket sizes, so rule tests do not move when the balance does.
pub fn content() -> ContentRegistry {
    let mut c = ContentRegistry::load_and_validate(content_dir()).expect("content must validate");
    for w in &mut c.waves {
        for r in w.slots.values_mut() {
            *r = SlotRow { danger: 4, dual: 3, part: 5, core: 6 };
        }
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
        waves: r("waves.json"),
        cosmetics: r("cosmetics.json"),
        manifest: r("../assets/sculta-manifest.json"),
    }
}

pub fn act(s: &mut GameState, c: &ContentRegistry, cmd: Command) -> Vec<EventKind> {
    apply_command(s, c, cmd).unwrap().into_iter().map(|e| e.kind).collect()
}

/// A started run (briefing off) with one pilot per named station.
pub fn game(c: &ContentRegistry, stations: &[&str], seed: u64) -> GameState {
    let mut s = GameState::new(seed, c);
    for (i, st) in stations.iter().enumerate() {
        act(&mut s, c, Command::AddPilot { name: format!("P{i}") });
        act(&mut s, c, Command::ClaimStation { pilot_id: i as u8, station: st.to_string() });
    }
    act(&mut s, c, Command::SetBriefing { enabled: false });
    act(&mut s, c, Command::StartRun);
    s
}

pub fn bucket(id: u32, kind: BucketKind, part: Option<u8>, stages: &[&[Symbol]]) -> Bucket {
    Bucket {
        id,
        kind,
        part,
        name: "TEST".into(),
        stages: stages.iter().map(|s| Stage { slots: s.iter().map(|x| Slot { symbol: *x, fill: None }).collect() }).collect(),
        cleared_by: None,
    }
}

/// Put a card straight into a pilot's hand and return its instance id.
pub fn give(s: &mut GameState, c: &ContentRegistry, pilot: usize, card: &str) -> u32 {
    let id = s.next_instance_id;
    s.next_instance_id += 1;
    s.pilots[pilot].hand.push(CardInstance { id, card: c.card_idx(card).unwrap() });
    id
}

/// Icons still missing from a bucket.
pub fn left(s: &GameState, id: u32) -> usize {
    s.bucket(id).map_or(0, Bucket::left)
}

/// Skip to the start of `wave` (0-based) by clearing everything with the Sync Beam.
pub fn skip_to(s: &mut GameState, c: &ContentRegistry, wave: usize) {
    let mut guard = 0;
    while s.wave < wave || s.phase != Phase::CombatTurn {
        guard += 1;
        assert!(guard < 200, "stuck in {:?} on wave {}", s.phase, s.wave);
        match s.phase {
            Phase::CombatTurn => {
                s.sync_pips = 5;
                act(s, c, Command::FireSyncBeam);
                act(s, c, Command::ResolveTurn);
            }
            Phase::TurnClimax => {
                act(s, c, Command::AdvanceTurn);
            }
            _ => {
                act(s, c, Command::ForceAdvance);
            }
        }
    }
}
