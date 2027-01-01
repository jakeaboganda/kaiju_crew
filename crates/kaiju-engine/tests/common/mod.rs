#![allow(dead_code, clippy::unwrap_used)]
use std::path::PathBuf;

use kaiju_engine::content::SlotRow;
use kaiju_engine::*;

pub fn content_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../content")
}

/// The on-disk content with fixed bucket sizes and actions to spare, so rule tests do not move when the
/// balance does. `squad()` has the real two actions.
pub fn content() -> ContentRegistry {
    let mut c = ContentRegistry::load_and_validate(content_dir()).expect("content must validate");
    for w in &mut c.waves {
        for r in w.slots.values_mut().chain(w.slots_no_aegis.values_mut()) {
            *r = SlotRow { turns: 40, danger: 4, dual: 3, attacks: 2, part: 5, core: 6 };
        }
    }
    c.balance.actions = 40;
    c
}

pub fn squad() -> ContentRegistry {
    let mut c = content();
    c.balance.actions = 2;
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
        campaign: r("campaign.json"),
        cosmetics: r("cosmetics.json"),
        manifest: r("../assets/sculta-manifest.json"),
    }
}

pub fn act(s: &mut GameState, c: &ContentRegistry, cmd: Command) -> Vec<EventKind> {
    apply_command(s, c, cmd).unwrap().into_iter().map(|e| e.kind).collect()
}

/// A started five-wave gauntlet (briefing off) with one pilot per named station.
pub fn game(c: &ContentRegistry, stations: &[&str], seed: u64) -> GameState {
    let mut s = GameState::new(seed, c);
    for (i, st) in stations.iter().enumerate() {
        act(&mut s, c, Command::AddPilot { name: format!("P{i}") });
        act(&mut s, c, Command::ClaimStation { pilot_id: i as u8, station: st.to_string() });
    }
    act(&mut s, c, Command::SetBriefing { enabled: false });
    act(&mut s, c, Command::StartGauntlet);
    land(&mut s, c);
    s
}

/// Off the helicopter, out of the drop and into the first turn.
pub fn land(s: &mut GameState, c: &ContentRegistry) {
    if s.phase == Phase::ReconHold {
        act(s, c, Command::AdvanceTurn);
    }
    assert_eq!(s.phase, Phase::BattleIntro);
    act(s, c, Command::AdvanceTurn);
}

pub fn bucket(id: u32, kind: BucketKind, part: Option<u8>, stages: &[&[Symbol]]) -> Bucket {
    Bucket {
        id,
        kind,
        part,
        name: "TEST".into(),
        stages: stages.iter().map(|s| Stage { slots: s.iter().map(|x| Slot { symbol: *x, fill: None }).collect() }).collect(),
        cleared_by: None,
        target: (kind == BucketKind::Danger).then_some(0),
        start_filled: 0,
    }
}

/// Armor of every mech.
pub fn plates(s: &GameState) -> Vec<u8> {
    s.pilots.iter().map(|p| p.plates).collect()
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

/// Clear the whole screen (or the core) and leave the turn, all the way through the climax.
pub fn win_turn(s: &mut GameState, c: &ContentRegistry) {
    let last = s.buckets.iter().position(|b| b.kind == BucketKind::Core).unwrap_or(0);
    for (i, b) in s.buckets.iter_mut().enumerate() {
        let n = b.total();
        for (k, slot) in b.stages.iter_mut().flat_map(|s| &mut s.slots).enumerate() {
            if i != last || k + 1 < n {
                slot.fill = Some(Fill { pilot: None, spilled: false, via: FillVia::Relic });
            }
        }
    }
    let target = s.buckets[last].id;
    s.pilots[0].plates = s.pilots[0].plates.max(1);
    s.pilots[0].actions = 1;
    let id = give(s, c, 0, "wild");
    act(s, c, Command::PlayCard { pilot_id: 0, card_instance_id: id, target_bucket_id: target });
    act(s, c, if s.phase == Phase::ChestCannon { Command::FireChestCannon } else { Command::ResolveTurn });
    act(s, c, Command::AdvanceTurn);
    while !s.won && matches!(s.phase, Phase::WaveVictory | Phase::WaveOutro) {
        act(s, c, Command::AdvanceTurn);
    }
}

/// Skip to the start of `wave` (0-based).
pub fn skip_to(s: &mut GameState, c: &ContentRegistry, wave: usize) {
    let mut guard = 0;
    while s.wave < wave || s.phase != Phase::CombatTurn {
        guard += 1;
        assert!(guard < 200, "stuck in {:?} on wave {}", s.phase, s.wave);
        match s.phase {
            Phase::CombatTurn => win_turn(s, c),
            Phase::ReconHold | Phase::BattleIntro => land(s, c),
            _ => {
                act(s, c, Command::ForceAdvance);
            }
        }
    }
}
