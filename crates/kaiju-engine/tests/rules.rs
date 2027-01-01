#![allow(clippy::unwrap_used)]
mod common;

use common::*;
use kaiju_engine::view::{pilot_view, tv_view};
use kaiju_engine::Symbol::{Charge, Shield, Strike, Thrust, Wild};
use kaiju_engine::*;

const DUO: [&str; 2] = ["blade_arm", "aegis"];

fn play(p: u8, card: u32, b: u32) -> Command {
    Command::PlayCard { pilot_id: p, card_instance_id: card, target_bucket_id: b }
}

/// A duo in Wave 1 with exactly these buckets on screen.
fn stage(c: &ContentRegistry, buckets: Vec<Bucket>) -> GameState {
    let mut s = game(c, &DUO, 7);
    s.buckets = buckets;
    s
}

// ------------------------------------------------------------------ content

#[test]
fn shipped_content_is_valid_and_bad_content_is_not() {
    let c = ContentRegistry::load_and_validate(content_dir()).unwrap();
    assert_eq!(c.waves.iter().map(|w| w.turn_ms).collect::<Vec<_>>(), [30_000, 28_000, 26_000, 24_000, 22_000]);
    // Crews of five and six get longer turns.
    let clocks = |n| c.waves.iter().map(|w| w.clock_ms(n, &c.balance.timers)).collect::<Vec<_>>();
    assert_eq!(clocks(4), [30_000, 28_000, 26_000, 24_000, 22_000]);
    assert_eq!(clocks(5), [42_000, 39_200, 36_400, 33_600, 30_800]);
    assert_eq!(clocks(6), [45_000, 42_000, 39_000, 36_000, 33_000]);
    assert_eq!(c.waves.iter().map(|w| w.scale).collect::<Vec<_>>(), [0.82, 1.0, 1.0, 1.0, 1.18]);
    assert_eq!(c.waves.iter().map(|w| w.parts.iter().filter(|p| p.active).count()).collect::<Vec<_>>(), [1, 2, 2, 2, 3]);
    let mut bad = sources();
    bad.stations = bad.stations.replacen("[\"shield_bash\", 2]", "[\"shield_bash\", 1]", 1);
    let e = ContentRegistry::from_sources(&bad).unwrap_err().to_string();
    assert!(e.contains("core has 5 cards"), "{e}");
    let mut bad = sources();
    bad.relics = bad.relics.replacen("relics/gold_pauldrons", "relics/nope", 1);
    assert!(ContentRegistry::from_sources(&bad).unwrap_err().to_string().contains("relics/nope"));
}

#[test]
fn every_deck_a_pilot_can_build_has_eleven_cards_and_all_four_icons() {
    let c = content();
    for (i, s) in c.stations.iter().enumerate() {
        assert_eq!(s.core_cards.len(), 6, "{}", s.id);
        for packs in Kit::ALL.into_iter().flat_map(|k| Module::ALL.map(|m| (k, m))) {
            let deck = c.loadout(i as u8, packs);
            assert_eq!(deck.len(), 11, "{} {packs:?}", s.id);
            assert_eq!(deck[..6], s.core_cards[..], "{}", s.id);
            for sym in Symbol::BASE {
                assert!(deck.iter().any(|k| c.card(*k).symbols.contains(&sym)), "{} {packs:?} lacks {sym:?}", s.id);
            }
        }
        assert_eq!(s.starter.len(), 11, "{}", s.id);
        for sym in Symbol::BASE {
            assert!(s.starter.iter().any(|k| c.card(*k).symbols.contains(&sym)), "{} lacks {sym:?}", s.id);
        }
    }
}

/// One mech down and the other on its last plate, about to be hit.
fn last_stand(s: &mut GameState) {
    s.pilots[0].plates = 1;
    s.pilots[1].plates = 0;
    for b in s.buckets.iter_mut().filter(|b| b.kind == BucketKind::Danger) {
        b.target = Some(0);
    }
}

// ------------------------------------------------------------------ lobby, briefing, rematch

#[test]
fn lobby_rules() {
    let c = content();
    let mut s = GameState::new(1, &c);
    act(&mut s, &c, Command::AddPilot { name: "A".into() });
    act(&mut s, &c, Command::ClaimStation { pilot_id: 0, station: "aegis".into() });
    assert_eq!(apply_command(&mut s, &c, Command::StartRun), Err(EngineError::CrewNotReady));
    act(&mut s, &c, Command::AddPilot { name: "B".into() });
    assert_eq!(apply_command(&mut s, &c, Command::ClaimStation { pilot_id: 1, station: "aegis".into() }), Err(EngineError::StationTaken));
    assert!(matches!(apply_command(&mut s, &c, Command::ClaimStation { pilot_id: 1, station: "x".into() }), Err(EngineError::UnknownStation(_))));
    for i in 2..6 {
        act(&mut s, &c, Command::AddPilot { name: format!("{i}") });
    }
    assert_eq!(apply_command(&mut s, &c, Command::AddPilot { name: "7".into() }), Err(EngineError::LobbyFull));
}

#[test]
fn briefing_runs_by_default_and_is_off_after_a_rematch() {
    let c = content();
    let mut s = GameState::new(1, &c);
    for (i, st) in DUO.iter().enumerate() {
        act(&mut s, &c, Command::AddPilot { name: format!("P{i}") });
        act(&mut s, &c, Command::ClaimStation { pilot_id: i as u8, station: st.to_string() });
    }
    assert!(s.briefing_enabled);
    act(&mut s, &c, Command::StartRun);
    assert_eq!(s.phase, Phase::Briefing);
    act(&mut s, &c, Command::EndBriefing);
    assert_eq!((s.phase, s.buckets.len()), (Phase::WarRoom, 0));
    act(&mut s, &c, Command::Deploy);
    act(&mut s, &c, Command::AdvanceTurn);
    assert_eq!((s.phase, s.wave, s.wave_turn, s.buckets.len()), (Phase::ReconHold, s.wave, 0, 0), "nothing to hit from the helicopter");
    let ev = act(&mut s, &c, Command::AdvanceTurn);
    assert!(ev.iter().any(|e| matches!(e, EventKind::DropInitiated)));
    assert_eq!((s.phase, s.wave_turn, s.buckets.len()), (Phase::BattleIntro, 0, 0), "nothing to hit during the drop");
    land(&mut s, &c);
    assert_eq!((s.phase, s.wave_turn), (Phase::CombatTurn, 1));
    assert!(apply_command(&mut s, &c, Command::Rematch).is_err());
    last_stand(&mut s);
    act(&mut s, &c, Command::ResolveTurn);
    act(&mut s, &c, Command::AdvanceTurn);
    assert_eq!(s.phase, Phase::Defeat);
    s.appearance.visual_attachments.push("hull_patch".into());
    act(&mut s, &c, Command::Rematch);
    assert_eq!((s.phase, s.briefing_enabled, plates(&s)), (Phase::Lobby, false, vec![3, 3]));
    assert!(s.appearance.visual_attachments.is_empty() && s.pilots.iter().all(|p| p.station.is_some()));
    act(&mut s, &c, Command::StartRun);
    assert_eq!(s.phase, Phase::WarRoom, "no briefing the second time");
}

// ------------------------------------------------------------------ playing cards

#[test]
fn a_wave_opens_with_four_cards_seven_in_the_deck_and_the_right_buckets() {
    let c = content();
    let s = game(&c, &DUO, 3);
    for p in &s.pilots {
        assert_eq!((p.hand.len(), p.draw_pile.len(), p.discard.len()), (4, 7, 0));
    }
    let kinds: Vec<_> = s.buckets.iter().map(|b| (b.kind, b.part)).collect();
    assert_eq!(kinds, [(BucketKind::Part, Some(0)), (BucketKind::Danger, Some(0))]);
}

#[test]
fn a_card_with_no_matching_icon_is_refused_and_changes_nothing() {
    let c = content();
    let mut s = stage(&c, vec![bucket(1, BucketKind::Danger, None, &[&[Shield, Shield]]), bucket(2, BucketKind::Part, Some(0), &[&[Strike]])]);
    let id = give(&mut s, &c, 0, "strike");
    let before = s.clone();
    assert_eq!(apply_command(&mut s, &c, play(0, id, 1)), Err(EngineError::NoMatch));
    assert_eq!(apply_command(&mut s, &c, play(0, 9999, 1)), Err(EngineError::CardNotInHand(9999)));
    assert_eq!(apply_command(&mut s, &c, play(0, id, 77)), Err(EngineError::NoSuchBucket));
    assert_eq!(s, before);
}

#[test]
fn playing_fills_stamps_the_pilot_and_draws_a_replacement() {
    let c = content();
    let mut s = stage(&c, vec![bucket(1, BucketKind::Danger, None, &[&[Strike, Strike, Shield]])]);
    let id = give(&mut s, &c, 0, "heavy_strike");
    let (hand, pile) = (s.pilots[0].hand.len(), s.pilots[0].draw_pile.len());
    s.pilots[0].hand.remove(0);
    let ev = act(&mut s, &c, play(0, id, 1));
    assert!(matches!(&ev[0], EventKind::CardPlayed { pilot: 0, target_bucket: 1, fills, .. } if fills.len() == 2 && fills.iter().all(|f| !f.spilled)));
    assert_eq!(s.pilots[0].hand.len(), hand - 1, "back to a full hand");
    assert_eq!(s.pilots[0].draw_pile.len(), pile - 1);
    let v = tv_view(&s, &c);
    let by = v.active_buckets[0].stages[0].slots[0].filled_by.as_ref().unwrap();
    assert_eq!((by.pilot_name.as_str(), by.station.as_deref(), by.spilled), ("P0", Some("blade_arm"), false));
}

#[test]
fn leftover_icons_spill_to_the_danger_closest_to_clear_then_to_the_fullest_part() {
    let c = content();
    let mut s = stage(
        &c,
        vec![
            bucket(1, BucketKind::Part, Some(0), &[&[Shield]]),
            bucket(2, BucketKind::Danger, None, &[&[Strike, Strike, Strike]]),
            bucket(3, BucketKind::Danger, None, &[&[Strike, Shield]]),
            bucket(4, BucketKind::Part, Some(1), &[&[Strike, Charge, Charge, Charge]]),
        ],
    );
    let id = give(&mut s, &c, 0, "shield_bash"); // strike + shield
    act(&mut s, &c, play(0, id, 1));
    assert_eq!([left(&s, 1), left(&s, 2), left(&s, 3), left(&s, 4)], [0, 3, 1, 4], "the strike went to the shorter danger");
    assert!(s.bucket(3).unwrap().stages[0].slots[0].fill.unwrap().spilled);

    // No danger wants it: the part with the higher share of filled slots gets it.
    let fill = Some(Fill { pilot: None, spilled: false, via: FillVia::Relic });
    let mut half = bucket(6, BucketKind::Part, Some(1), &[&[Charge, Strike]]);
    half.stages[0].slots[0].fill = fill;
    let mut s = stage(&c, vec![bucket(1, BucketKind::Danger, None, &[&[Shield, Shield]]), bucket(5, BucketKind::Part, Some(0), &[&[Strike, Strike]]), half]);
    let id = give(&mut s, &c, 0, "shield_bash");
    act(&mut s, &c, play(0, id, 1));
    assert_eq!([left(&s, 1), left(&s, 5), left(&s, 6)], [1, 2, 0]);
}

#[test]
fn a_card_that_opens_a_padlock_carries_on_into_the_next_stage() {
    let c = content();
    let mut s = stage(&c, vec![bucket(1, BucketKind::Danger, None, &[&[Charge], &[Strike, Strike]])]);
    let strike = give(&mut s, &c, 0, "strike");
    assert_eq!(apply_command(&mut s, &c, play(0, strike, 1)), Err(EngineError::NoMatch), "stage two is padlocked");
    assert!(tv_view(&s, &c).active_buckets[0].stages[1].locked);
    let both = give(&mut s, &c, 0, "arc_blade"); // strike + charge
    let ev = act(&mut s, &c, play(0, both, 1));
    assert!(ev.contains(&EventKind::StageUnlocked { bucket: 1, stage: 1, by: Some(0) }));
    assert_eq!(left(&s, 1), 1, "the strike went into the freshly opened stage");
    assert!(!tv_view(&s, &c).active_buckets[0].stages[1].locked);
}

#[test]
fn exact_icons_land_before_wilds() {
    let c = content();
    let mut s = stage(&c, vec![bucket(1, BucketKind::Danger, None, &[&[Strike, Shield, Shield]])]);
    let id = give(&mut s, &c, 0, "wild_strike");
    act(&mut s, &c, play(0, id, 1));
    let b = s.bucket(1).unwrap();
    assert_eq!(b.left(), 1);
    assert!(b.stages[0].slots[0].fill.is_some(), "the strike took the strike slot, the wild took a shield");
}

// ------------------------------------------------------------------ end of turn

#[test]
fn unblocked_dangers_break_a_plate_each_and_parts_keep_their_progress() {
    let c = content();
    let mut s = stage(&c, vec![bucket(1, BucketKind::Danger, Some(0), &[&[Strike]]), bucket(2, BucketKind::Danger, None, &[&[Shield]]), bucket(3, BucketKind::Part, Some(0), &[&[Strike, Charge]])]);
    let id = give(&mut s, &c, 0, "strike");
    act(&mut s, &c, play(0, id, 3));
    let ev = act(&mut s, &c, Command::ResolveTurn);
    assert_eq!(ev.iter().filter(|e| matches!(e, EventKind::EnemyAttack { targets, .. } if *targets == [0])).count(), 2);
    assert_eq!((plates(&s), s.phase), (vec![1, 3], Phase::TurnClimax), "only the mech they were aimed at");
    act(&mut s, &c, Command::AdvanceTurn);
    assert_eq!(left(&s, 3), 1, "gold progress persists");
    assert!(s.bucket(1).is_none() && s.bucket(2).is_none(), "red buckets are new every turn");
}

#[test]
fn blocking_everything_is_a_perfect_block() {
    let c = content();
    let mut s = stage(&c, vec![bucket(1, BucketKind::Danger, Some(0), &[&[Shield]]), bucket(3, BucketKind::Part, Some(0), &[&[Strike]])]);
    let id = give(&mut s, &c, 0, "shield");
    act(&mut s, &c, play(0, id, 1));
    let ev = act(&mut s, &c, Command::ResolveTurn);
    assert!(ev.contains(&EventKind::PerfectBlock { dangers: 1 }));
    assert_eq!(plates(&s), [3, 3]);
}

#[test]
fn breaking_the_last_part_exposes_the_core_and_the_core_wins_the_wave() {
    let c = content();
    let mut s = stage(&c, vec![bucket(1, BucketKind::Part, Some(0), &[&[Strike]]), bucket(2, BucketKind::Danger, None, &[&[Shield]])]);
    let id = give(&mut s, &c, 0, "strike");
    act(&mut s, &c, play(0, id, 1));
    assert!(!s.all_clear());
    let ev = act(&mut s, &c, Command::ResolveTurn);
    assert!(ev.iter().any(|e| matches!(e, EventKind::PartBroken { part: 0, by: Some(0), salvage: false, mvp: Some(m), .. } if m.mvp_station == DUO[0])));
    let ev = act(&mut s, &c, Command::AdvanceTurn);
    let core = ev.iter().find_map(|e| if let EventKind::CoreExposed { bucket } = e { Some(*bucket) } else { None }).unwrap();
    assert_eq!(s.bucket(core).unwrap().kind, BucketKind::Core);
    // Clearing the core wins even with a danger still open.
    assert!(apply_command(&mut s, &c, Command::FireChestCannon).is_err(), "not before the core is clear");
    for k in 0..6 {
        let id = give(&mut s, &c, 0, "wild");
        let ev = act(&mut s, &c, play(0, id, core));
        assert_eq!(ev.contains(&EventKind::CoreShattered { by: Some(0) }), k == 5);
    }
    assert_eq!(s.phase, Phase::ChestCannon, "the shot comes before anything else");
    assert!(apply_command(&mut s, &c, Command::ResolveTurn).is_err());
    let before = plates(&s);
    let ev = act(&mut s, &c, Command::FireChestCannon);
    assert!(ev.contains(&EventKind::ChestCannonFired) && ev.iter().any(|e| matches!(e, EventKind::CoreDestroyed { by: Some(0), .. })) && !ev.iter().any(|e| matches!(e, EventKind::EnemyAttack { .. })));
    assert_eq!(plates(&s), before);
    // The victory shot, then the doors; nobody can pick anything until they have opened.
    let ev = act(&mut s, &c, Command::AdvanceTurn);
    assert!(ev.contains(&EventKind::WaveCleared { wave: 0, turns: s.wave_turn }));
    assert_eq!((s.phase, s.buckets.len()), (Phase::WaveVictory, 0));
    assert!(apply_command(&mut s, &c, Command::ForceAdvance).is_err());
    act(&mut s, &c, Command::AdvanceTurn);
    assert_eq!(s.phase, Phase::WaveOutro);
    assert!(apply_command(&mut s, &c, Command::DraftPick { pilot_id: 0, choice: 0 }).is_err());
    assert!(apply_command(&mut s, &c, Command::ForceAdvance).is_err());
    act(&mut s, &c, Command::AdvanceTurn);
    assert_eq!(s.phase, Phase::CardDraft);
}

#[test]
fn only_a_full_squad_wipe_is_defeat() {
    let c = content();
    let mut s = game(&c, &DUO, 1);
    last_stand(&mut s);
    act(&mut s, &c, Command::ResolveTurn);
    let ev = act(&mut s, &c, Command::AdvanceTurn);
    assert!(ev.iter().any(|e| matches!(e, EventKind::RunEnded { victory: false, standing: 0, .. })));
    assert_eq!(s.phase, Phase::Defeat);
}

// ------------------------------------------------------------------ decks

#[test]
fn emergency_reload_needs_an_empty_deck_and_two_plates() {
    let c = content();
    let mut s = game(&c, &DUO, 1);
    let r = Command::EmergencyReload { pilot_id: 0 };
    assert_eq!(apply_command(&mut s, &c, r.clone()), Err(EngineError::NotOutOfCards));
    let p = &mut s.pilots[0];
    p.discard = p.hand.drain(..).chain(p.draw_pile.drain(..)).collect();
    s.pilots[0].plates = 1;
    assert_eq!(apply_command(&mut s, &c, r.clone()), Err(EngineError::ReloadLocked));
    assert!(!pilot_view(&s, &c, 0).unwrap().can_reload);
    s.pilots[0].plates = 2;
    let before = s.pilots[0].actions;
    let ev = act(&mut s, &c, r);
    assert!(ev.contains(&EventKind::LastPlate { pilot: 0 }));
    assert_eq!((plates(&s), s.pilots[0].actions), (vec![1, 3], before), "their own plate, no action");
    assert_eq!((s.pilots[0].hand.len(), s.pilots[0].draw_pile.len()), (4, 7));
}

#[test]
fn a_dead_hand_trades_a_card_for_a_live_one() {
    let c = content();
    let mut s = stage(&c, vec![bucket(1, BucketKind::Danger, None, &[&[Strike]]), bucket(2, BucketKind::Danger, None, &[&[Charge, Charge]])]);
    s.pilots[1].hand.clear();
    for _ in 0..4 {
        give(&mut s, &c, 1, "shield");
    }
    let id = give(&mut s, &c, 0, "strike");
    let ev = act(&mut s, &c, play(0, id, 1));
    assert!(ev.contains(&EventKind::HandCycled { pilot: 1 }));
    assert!(s.pilots[1].hand.iter().any(|h| can_play(&s, &c, 1, h.card)));
    assert_eq!(s.pilots[1].hand.len(), 4);
}

#[test]
fn a_crew_holding_cards_always_has_a_move() {
    let c = content();
    let mut s = stage(&c, vec![bucket(1, BucketKind::Danger, None, &[&[Strike]]), bucket(2, BucketKind::Danger, None, &[&[Thrust, Thrust]])]);
    for p in &mut s.pilots {
        p.hand.clear();
        p.draw_pile.clear();
    }
    give(&mut s, &c, 1, "shield");
    let id = give(&mut s, &c, 0, "strike");
    let ev = act(&mut s, &c, play(0, id, 1));
    assert!(ev.iter().any(|e| matches!(e, EventKind::SlotRerouted { bucket: 2, symbol: Shield, .. })));
    assert!(anyone_can_act(&s, &c));
}

// ------------------------------------------------------------------ station specials

fn charged(c: &ContentRegistry, station: &str, buckets: Vec<Bucket>) -> GameState {
    let mut s = game(c, &[station, if station == "aegis" { "blade_arm" } else { "aegis" }], 5);
    s.buckets = buckets;
    s.pilots[0].special_charge = 3;
    s
}
const SPECIAL: Command = Command::UseSpecial { pilot_id: 0, target: None };

#[test]
fn three_cards_charge_the_special() {
    let c = content();
    let mut s = stage(&c, vec![bucket(1, BucketKind::Danger, None, &[&[Strike; 6]])]);
    assert_eq!(apply_command(&mut s, &c, SPECIAL), Err(EngineError::SpecialNotReady));
    let mut ready = 0;
    for _ in 0..4 {
        let id = give(&mut s, &c, 0, "strike");
        ready += act(&mut s, &c, play(0, id, 1)).iter().filter(|e| matches!(e, EventKind::SpecialReady { .. })).count();
    }
    assert_eq!((s.pilots[0].special_charge, ready), (3, 1));
}

#[test]
fn cleave_fills_every_open_strike_of_one_chosen_target() {
    let c = content();
    let board = || {
        vec![
            bucket(1, BucketKind::Danger, None, &[&[Strike, Strike, Strike]]),
            bucket(2, BucketKind::Part, Some(0), &[&[Strike], &[Strike, Strike]]),
            bucket(3, BucketKind::Part, Some(1), &[&[Strike, Strike, Shield]]),
        ]
    };
    let mut s = charged(&c, "blade_arm", board());
    assert_eq!(pilot_view(&s, &c, 0).unwrap().special.unwrap().targets, [3, 2], "weak points only, best first");
    act(&mut s, &c, SPECIAL);
    assert_eq!([left(&s, 1), left(&s, 2), left(&s, 3)], [3, 3, 1]);
    assert_eq!(s.pilots[0].special_charge, 0);
    let mut s = charged(&c, "blade_arm", board());
    let aim = |t| Command::UseSpecial { pilot_id: 0, target: Some(t) };
    assert_eq!(apply_command(&mut s, &c, aim(1)), Err(EngineError::NoSuchBucket), "not on an attack");
    act(&mut s, &c, aim(2));
    assert_eq!([left(&s, 2), left(&s, 3)], [2, 3], "nothing behind the padlock");
    let mut s = charged(&c, "blade_arm", vec![bucket(1, BucketKind::Danger, None, &[&[Strike]])]);
    assert_eq!(apply_command(&mut s, &c, SPECIAL), Err(EngineError::SpecialNoEffect));
}

#[test]
fn intercept_blocks_the_biggest_attack_whoever_it_is_aimed_at_but_not_a_rampage() {
    let c = content();
    let mut other = bucket(2, BucketKind::Danger, None, &[&[Strike], &[Shield, Thrust]]);
    other.target = Some(1);
    let mut s = charged(&c, "aegis", vec![bucket(1, BucketKind::Danger, None, &[&[Strike]]), other, bucket(3, BucketKind::Part, Some(0), &[&[Charge; 5]])]);
    act(&mut s, &c, SPECIAL);
    assert_eq!([left(&s, 1), left(&s, 2), left(&s, 3)], [1, 0, 5]);
    let ev = act(&mut s, &c, Command::ResolveTurn);
    assert!(ev.iter().any(|e| matches!(e, EventKind::DangerBlocked { bucket: 2, target: Some(1), defense: DefenseVerb::ShieldBlock, .. })), "the shield takes it for the other mech");
    let mut all = bucket(1, BucketKind::Danger, None, &[&[Strike; 6]]);
    all.target = None;
    let mut s = charged(&c, "aegis", vec![all]);
    assert_eq!(apply_command(&mut s, &c, SPECIAL), Err(EngineError::SpecialNoEffect));
}

#[test]
fn overcharge_returns_four_cards_to_everyone_and_reboots_one_mech() {
    let c = content();
    let mut down = bucket(2, BucketKind::Reboot, None, &[&[Wild, Wild]]);
    down.target = Some(1);
    let mut s = charged(&c, "reactor", vec![bucket(1, BucketKind::Danger, None, &[&[Strike; 3]]), down]);
    s.pilots[1].plates = 0;
    for p in &mut s.pilots {
        p.discard = p.hand.drain(..).chain(p.draw_pile.drain(..)).collect();
    }
    let ev = act(&mut s, &c, SPECIAL);
    assert!(ev.contains(&EventKind::MechRebooted { pilot: 1, by: Some(0), contributors: vec![0] }));
    for p in &s.pilots {
        assert_eq!((p.hand.len(), p.discard.len()), (4, 7));
    }
    assert_eq!(plates(&s), [3, 1], "free, unlike the emergency reload");
}

#[test]
fn breach_blows_the_padlocks_and_fills_every_thrust() {
    let c = content();
    let mut s = charged(&c, "thrusters", vec![bucket(1, BucketKind::Danger, None, &[&[Thrust, Shield]]), bucket(2, BucketKind::Part, Some(0), &[&[Charge], &[Thrust, Thrust, Strike]])]);
    let ev = act(&mut s, &c, SPECIAL);
    assert!(ev.contains(&EventKind::LocksShattered { bucket: 2, by: 0 }));
    assert_eq!([left(&s, 1), left(&s, 2), s.bucket(2).unwrap().stages.len()], [2, 2, 1]);
}

#[test]
fn barrage_hits_the_kaiju_and_uplink_hands_out_actions() {
    let c = squad();
    let two = || vec![bucket(1, BucketKind::Danger, None, &[&[Shield; 3]]), bucket(2, BucketKind::Part, Some(0), &[&[Strike], &[Charge]])];
    let mut s = charged(&c, "artillery", two());
    act(&mut s, &c, SPECIAL);
    assert_eq!([left(&s, 1), left(&s, 2)], [3, 1]);
    let mut s = charged(&c, "bridge", two());
    act(&mut s, &c, Command::EndTurn { pilot_id: 1 });
    act(&mut s, &c, SPECIAL);
    assert_eq!([left(&s, 1), left(&s, 2)], [1, 2], "attack first");
    assert_eq!((s.pilots[0].actions, s.pilots[1].actions, s.pilots[1].active()), (1, 3, true), "and whoever had finished is back in");
}

// ------------------------------------------------------------------ the squad

#[test]
fn two_actions_each_and_the_turn_locks_when_everybody_is_done() {
    let c = squad();
    let mut s = stage(&c, vec![bucket(1, BucketKind::Part, Some(0), &[&[Strike; 9]])]);
    for k in 0..3 {
        let id = give(&mut s, &c, 0, "strike");
        if k < 2 {
            act(&mut s, &c, play(0, id, 1));
        } else {
            assert_eq!(apply_command(&mut s, &c, play(0, id, 1)), Err(EngineError::NoActions));
        }
    }
    assert!(!s.orders_locked());
    let ev = act(&mut s, &c, Command::EndTurn { pilot_id: 1 });
    assert!(s.orders_locked() && ev.contains(&EventKind::OrdersLocked));
    assert_eq!(apply_command(&mut s, &c, Command::EndTurn { pilot_id: 1 }), Err(EngineError::NoActions));
    act(&mut s, &c, Command::ResolveTurn);
    act(&mut s, &c, Command::AdvanceTurn);
    assert!(s.pilots.iter().all(|p| p.actions == 2 && !p.holding), "a new turn, new actions");
}

#[test]
fn a_downed_mech_is_out_until_somebody_reboots_it() {
    let c = squad();
    let mut s = stage(&c, vec![bucket(1, BucketKind::Danger, None, &[&[Shield]])]);
    s.pilots[0].plates = 1;
    let ev = act(&mut s, &c, Command::ResolveTurn);
    assert!(ev.contains(&EventKind::MechDowned { pilot: 0 }));
    act(&mut s, &c, Command::AdvanceTurn);
    assert_eq!(s.phase, Phase::CombatTurn, "the squad fights on");
    let id = give(&mut s, &c, 0, "strike");
    let any = s.buckets[0].id;
    assert_eq!(apply_command(&mut s, &c, play(0, id, any)), Err(EngineError::MechDown));
    assert!(s.buckets.iter().filter(|b| b.kind == BucketKind::Danger).all(|b| b.target == Some(1)), "nobody hits a mech that is down");
    let b = s.buckets.iter().find(|b| b.kind == BucketKind::Reboot).unwrap();
    assert_eq!((b.target, b.total(), b.name.as_str()), (Some(0), 2, "REBOOT P0"));
    let b = b.id;
    // Any icon will do.
    let id = give(&mut s, &c, 1, "jet_ram");
    let ev = act(&mut s, &c, play(1, id, b));
    assert!(ev.contains(&EventKind::MechRebooted { pilot: 0, by: Some(1), contributors: vec![1] }));
    assert_eq!((plates(&s), s.pilots[0].actions), (vec![1, 3], 2), "straight back into the turn");
}

#[test]
fn attacks_take_turns_and_lean_towards_the_front_line() {
    let c = content();
    let mut hits = [0u32; 4];
    for seed in 0..12 {
        let mut s = game(&c, &["aegis", "reactor", "bridge", "artillery"], seed);
        let mut first = Vec::new();
        for turn in 0..24 {
            let t = s.buckets.iter().find(|b| b.kind == BucketKind::Danger).unwrap().target.unwrap();
            hits[t as usize] += 1;
            if turn < 4 {
                first.push(t);
            }
            for p in &mut s.pilots {
                p.plates = 3;
            }
            act(&mut s, &c, Command::ResolveTurn);
            act(&mut s, &c, Command::AdvanceTurn);
        }
        first.sort_unstable();
        assert_eq!(first, [0, 1, 2, 3], "one each before anybody's second");
    }
    assert!(hits[0] > hits[1] && hits[0] < 2 * hits[1], "{hits:?}");
}

#[test]
fn from_the_last_turn_on_the_kaiju_rampages() {
    let mut c = squad();
    for r in c.waves[0].slots.values_mut() {
        r.turns = 2;
    }
    let mut s = game(&c, &DUO, 3);
    assert!(!tv_view(&s, &c).rampage);
    s.buckets.retain(|b| b.kind != BucketKind::Danger);
    act(&mut s, &c, Command::ResolveTurn);
    let ev = act(&mut s, &c, Command::AdvanceTurn);
    assert!(ev.iter().any(|e| matches!(e, EventKind::TurnStarted { rampage: true, dangers: 1, .. })));
    let v = tv_view(&s, &c);
    assert_eq!((v.rampage, v.turn_limit, v.wave_turn), (true, 2, 2));
    let b = s.buckets.iter().find(|b| b.kind == BucketKind::Danger).unwrap();
    assert_eq!((b.target, b.total()), (None, 8), "everybody, and it takes everybody to stop it");
    let ev = act(&mut s, &c, Command::ResolveTurn);
    assert!(ev.iter().any(|e| matches!(e, EventKind::EnemyAttack { targets, .. } if *targets == [0, 1])));
    assert_eq!(plates(&s), [1, 1]);
}

#[test]
fn the_hangar_mends_survivors_and_hauls_in_the_fallen() {
    let c = content();
    let mut s = game(&c, &["blade_arm", "aegis", "bridge"], 3);
    for (p, n) in s.pilots.iter_mut().zip([3, 1, 0]) {
        p.plates = n;
    }
    let core = bucket(9, BucketKind::Core, None, &[&[Strike]]);
    s.buckets = vec![core];
    let id = give(&mut s, &c, 0, "strike");
    act(&mut s, &c, play(0, id, 9));
    act(&mut s, &c, Command::FireChestCannon);
    for _ in 0..3 {
        act(&mut s, &c, Command::AdvanceTurn);
    }
    assert_eq!((s.phase, plates(&s)), (Phase::CardDraft, vec![3, 2, 1]));
    assert_eq!(tv_view(&s, &c).pilots.iter().map(|p| p.mended_from).collect::<Vec<_>>(), [Some(3), Some(1), Some(0)]);
    act(&mut s, &c, Command::ForceAdvance);
    assert!(s.pilots.iter().all(|p| p.mended_from.is_none()));
}

// ------------------------------------------------------------------ waves

#[test]
fn wave_three_is_padlocked_and_wave_four_doubles_up_after_the_first_break() {
    let c = content();
    let mut s = game(&c, &DUO, 11);
    skip_to(&mut s, &c, 2);
    assert!(s.buckets.iter().filter(|b| b.kind == BucketKind::Danger).all(|b| b.stages.len() == 2));
    skip_to(&mut s, &c, 3);
    let dangers = |s: &GameState| s.buckets.iter().filter(|b| b.kind == BucketKind::Danger).count();
    assert_eq!(dangers(&s), 1);
    assert!(s.buckets.iter().all(|b| b.stages.len() == 1), "no padlocks on wave four");
    // Break one part only.
    let part = s.buckets.iter().find(|b| b.kind == BucketKind::Part).unwrap().id;
    s.buckets.iter_mut().find(|b| b.id == part).unwrap().stages[0].slots.truncate(1);
    let id = give(&mut s, &c, 0, "wild");
    act(&mut s, &c, play(0, id, part));
    act(&mut s, &c, Command::ResolveTurn);
    let ev = act(&mut s, &c, Command::AdvanceTurn);
    assert!(ev.contains(&EventKind::Phase2Triggered));
    assert_eq!(dangers(&s), 2);
    assert!(tv_view(&s, &c).dual_dangers);
    skip_to(&mut s, &c, 4);
    assert!(s.buckets.iter().filter(|b| b.kind == BucketKind::Danger).all(|b| b.stages.len() == 2));
}

#[test]
fn hangars_alternate_and_the_fifth_clear_wins() {
    let c = content();
    let mut s = game(&c, &DUO, 2);
    let mut seen = Vec::new();
    while !s.is_over() {
        match s.phase {
            Phase::CombatTurn => win_turn(&mut s, &c),
            Phase::ReconHold | Phase::BattleIntro => land(&mut s, &c),
            Phase::CardDraft => {
                seen.push("draft");
                assert!(s.draft.offers.iter().all(|o| o.len() == 3));
                for p in 0..2 {
                    act(&mut s, &c, Command::DraftPick { pilot_id: p, choice: 1 });
                }
                assert_eq!(s.phase, Phase::CardDraft, "the last pick does not drag anybody into the next wave");
                act(&mut s, &c, Command::ForceAdvance);
            }
            Phase::RelicVote => {
                seen.push("relic");
                for p in 0..2 {
                    act(&mut s, &c, Command::RelicVote { pilot_id: p, choice: 0 });
                }
                act(&mut s, &c, Command::ForceAdvance);
            }
            p => panic!("unexpected {p:?}"),
        }
    }
    assert_eq!((s.phase, s.won), (Phase::WaveVictory, true));
    assert_eq!(seen, ["draft", "relic", "draft", "relic"]);
    assert_eq!(s.relics.len(), 2);
    assert!(s.pilots.iter().all(|p| p.deck.len() >= 13));
    assert_eq!(s.appearance.evolution_tiers, ["battle_scarred", "overcharged"]);
    assert!(s.appearance.visual_attachments.iter().any(|a| a == "ironback_dorsal_rack"), "trophies bolt themselves on");
}

// ------------------------------------------------------------------ the line

#[test]
fn everybody_moves_up_one_place_a_turn_and_the_fallen_stay_put() {
    let c = content();
    let mut s = game(&c, &["blade_arm", "aegis", "bridge", "reactor"], 5);
    let next = |s: &mut GameState| {
        // Only the line matters here.
        s.buckets.clear();
        act(s, &c, Command::ResolveTurn);
        act(s, &c, Command::AdvanceTurn);
        assert_eq!(s.phase, Phase::CombatTurn);
    };
    assert_eq!((s.turn_slot_order.clone(), s.formation()), (vec![0, 1, 2, 3], state::Formation::WideSemicircle));
    next(&mut s);
    assert_eq!((s.turn_slot_order.clone(), s.formation()), (vec![3, 0, 1, 2], state::Formation::VWedgePincer));
    let v = tv_view(&s, &c);
    assert_eq!(v.pilots.iter().map(|p| (p.slot_index, p.slot_count)).collect::<Vec<_>>(), [(1, 4), (2, 4), (3, 4), (0, 4)]);
    // Pilot 1 falls in the third place and is still there two turns later, while the others go round them.
    s.pilots[1].plates = 0;
    next(&mut s);
    assert_eq!(s.turn_slot_order, [2, 3, 1, 0]);
    next(&mut s);
    assert_eq!((s.turn_slot_order.clone(), s.formation()), (vec![0, 2, 1, 3], state::Formation::RightFlankPush));
    next(&mut s);
    assert_eq!(s.formation(), state::Formation::WideSemicircle, "and the shapes come round again");
}

// ------------------------------------------------------------------ relics

fn with_relic(c: &ContentRegistry, id: &str) -> GameState {
    let mut s = game(c, &DUO, 4);
    s.pilots[0].plates = 1;
    s.pilots[1].plates = 3;
    s.phase = Phase::RelicVote;
    s.wave = 1;
    s.relic_vote = state::RelicVoteState { offers: vec![c.relic_idx(id).unwrap()], votes: vec![None; 2], won: None };
    for p in 0..2 {
        act(&mut s, c, Command::RelicVote { pilot_id: p, choice: 0 });
    }
    act(&mut s, c, Command::ForceAdvance);
    land(&mut s, c);
    assert_eq!((s.phase, s.wave), (Phase::CombatTurn, 2));
    s
}

#[test]
fn relics_do_what_they_say() {
    let c = content();
    assert_eq!(plates(&with_relic(&c, "hull_patch")), [2, 3]);
    assert_eq!(with_relic(&c, "extended_magazines").pilots[0].deck.len(), 14);
    let mut s = with_relic(&c, "quick_load_mag");
    for _ in 0..2 {
        // Two extra cards every wave, not two more each time.
        for p in &s.pilots {
            assert_eq!(p.hand.len() + p.draw_pile.len(), p.deck.len() + 2);
        }
        let next = s.wave + 1;
        skip_to(&mut s, &c, next);
    }
    let s = with_relic(&c, "aegis_auto_guard");
    assert_eq!(s.buckets.iter().filter(|b| b.kind == BucketKind::Danger).map(Bucket::filled).collect::<Vec<_>>(), [1]);

    let mut s = with_relic(&c, "overclocked_triggers");
    s.pilots[0].special_charge = 0;
    s.buckets = vec![bucket(1, BucketKind::Part, Some(0), &[&[Strike; 6]])];
    for _ in 0..2 {
        let id = give(&mut s, &c, 0, "strike");
        act(&mut s, &c, play(0, id, 1));
    }
    assert!(pilot_view(&s, &c, 0).unwrap().special.unwrap().usable);

    let mut s = with_relic(&c, "kinetic_spillover");
    s.buckets = vec![bucket(1, BucketKind::Danger, None, &[&[Strike]]), bucket(2, BucketKind::Part, Some(0), &[&[Charge; 3]])];
    let id = give(&mut s, &c, 0, "strike");
    act(&mut s, &c, play(0, id, 1));
    assert_eq!(left(&s, 2), 2);
}

// ------------------------------------------------------------------ whole runs

/// Random legal play with arbitrary turn ends: never an error, never a dead end, always replayable.
#[test]
fn random_runs_never_break_and_replay_identically() {
    let c = squad();
    let all: Vec<&str> = c.stations.iter().map(|s| s.id.as_str()).collect();
    for seed in 0..60u64 {
        let n = 2 + (seed as usize % 5);
        let crew: Vec<&str> = (0..n).map(|i| all[(i + seed as usize) % 6]).collect();
        let mut s = game(&c, &crew, seed);
        let mut log = Vec::new();
        let mut dice = state::Rng::new(seed + 999);
        for step in 0..6000 {
            if s.is_over() {
                break;
            }
            assert!(step < 5999, "seed {seed} never finished");
            let cmd = match s.phase {
                Phase::CombatTurn => {
                    if s.pilots.iter().any(|p| p.active() && !p.hand.is_empty()) && !s.all_clear() {
                        assert!(anyone_can_act(&s, &c), "seed {seed}: cards in hand but no move");
                    }
                    let i = dice.below(n);
                    if !s.pilots[i].active() && !s.all_clear() && !s.orders_locked() {
                        continue;
                    }
                    let options: Vec<Command> = s.pilots[i].hand.iter().flat_map(|h| pilot_view(&s, &c, i as u8).unwrap().hand.iter().find(|v| v.instance == h.id).unwrap().targets.clone().into_iter().map(move |b| play(i as u8, h.id, b))).collect();
                    if s.all_clear() || s.orders_locked() || dice.below(14) == 0 {
                        Command::ResolveTurn
                    } else if can_reload(&s, i) {
                        Command::EmergencyReload { pilot_id: i as u8 }
                    } else if special_usable(&s, &c, i) && dice.below(2) == 0 {
                        Command::UseSpecial { pilot_id: i as u8, target: None }
                    } else if options.is_empty() {
                        Command::EndTurn { pilot_id: i as u8 }
                    } else {
                        options[dice.below(options.len())].clone()
                    }
                }
                Phase::ReconHold | Phase::BattleIntro | Phase::TurnClimax | Phase::WaveVictory | Phase::WaveOutro => Command::AdvanceTurn,
                Phase::ChestCannon => Command::FireChestCannon,
                _ => Command::ForceAdvance,
            };
            act(&mut s, &c, cmd.clone());
            log.push(cmd);
            let extra = if s.relics.contains(&c.relic_idx("quick_load_mag").unwrap()) { 2 } else { 0 };
            for p in s.pilots.iter().filter(|_| s.phase == Phase::CombatTurn) {
                assert_eq!(p.hand.len() + p.draw_pile.len() + p.discard.len(), p.deck.len() + extra, "cards never appear or vanish");
            }
        }
        let mut again = game(&c, &crew, seed);
        for cmd in log {
            act(&mut again, &c, cmd);
        }
        assert_eq!(again, s, "seed {seed} replays bit for bit");
    }
}

// ------------------------------------------------------------------ whose move it was

#[test]
fn a_special_beats_icon_count_and_the_finishing_blow_settles_a_tie() {
    let c = content();
    let who = |s: &mut GameState| {
        let ev = act(s, &c, Command::ResolveTurn);
        ev.into_iter().find_map(|e| if let EventKind::PartBroken { mvp, .. } = e { mvp } else { None }).unwrap()
    };
    let three = || vec![bucket(1, BucketKind::Part, Some(0), &[&[Shield, Shield, Strike]]), bucket(2, BucketKind::Danger, None, &[&[Shield]])];
    // P1 fills two of three, P0 fires CLEAVE for the last one.
    let mut s = stage(&c, three());
    for _ in 0..2 {
        let id = give(&mut s, &c, 1, "shield");
        act(&mut s, &c, play(1, id, 1));
    }
    s.pilots[0].special_charge = 3;
    act(&mut s, &c, Command::UseSpecial { pilot_id: 0, target: None });
    let m = who(&mut s);
    assert_eq!((m.mvp_pilot, m.mvp_station.as_str(), m.mvp_pilot_name.as_str()), (0, DUO[0], "P0"));
    // The same three slots with cards only: the most icons win.
    let mut s = stage(&c, three());
    for (p, card) in [(1, "shield"), (1, "shield"), (0, "strike")] {
        let id = give(&mut s, &c, p as usize, card);
        act(&mut s, &c, play(p, id, 1));
    }
    assert_eq!(who(&mut s).mvp_pilot, 1);
    // One each: whoever finished it.
    let mut s = stage(&c, vec![bucket(1, BucketKind::Part, Some(0), &[&[Shield, Strike]]), bucket(2, BucketKind::Danger, None, &[&[Shield]])]);
    for (p, card) in [(0, "strike"), (1, "shield")] {
        let id = give(&mut s, &c, p as usize, card);
        act(&mut s, &c, play(p, id, 1));
    }
    assert_eq!(who(&mut s).mvp_pilot, 1);
}

// ------------------------------------------------------------------ practice drill

fn fill(s: &mut GameState, c: &ContentRegistry, id: u32) {
    while s.phase == Phase::CombatTurn && s.bucket(id).is_some_and(|b| !b.is_clear()) {
        let card = give(s, c, 0, "wild");
        act(s, c, play(0, card, id));
    }
}

#[test]
fn the_drill_has_four_steps_and_cannot_be_lost() {
    let c = content();
    for n in 2..=6usize {
        let mut s = GameState::new(n as u64, &c);
        for i in 0..n {
            act(&mut s, &c, Command::AddPilot { name: format!("P{i}") });
            act(&mut s, &c, Command::ClaimStation { pilot_id: i as u8, station: c.stations[i].id.clone() });
        }
        let ev = act(&mut s, &c, Command::StartSim);
        assert!(ev.contains(&EventKind::SimStep { step: 1 }), "no briefing first");
        assert_eq!((s.phase, s.mode, s.sim_step, s.buckets.len()), (Phase::CombatTurn, Mode::TrainingSim, 1, 1));
        assert_eq!((s.buckets[0].kind, s.buckets[0].total()), (BucketKind::Danger, n.clamp(2, 4)));
        // Missing it costs nothing and teaches it again.
        let ev = act(&mut s, &c, Command::ResolveTurn);
        assert!(ev.iter().any(|e| matches!(e, EventKind::SimulatedHit { .. })) && !ev.iter().any(|e| matches!(e, EventKind::EnemyAttack { .. } | EventKind::PlatesChanged { .. })));
        act(&mut s, &c, Command::AdvanceTurn);
        assert_eq!((s.sim_step, plates(&s)), (1, vec![3; n]));
        // An empty deck is free to reload.
        let p = &mut s.pilots[0];
        p.discard = p.hand.drain(..).chain(p.draw_pile.drain(..)).collect();
        act(&mut s, &c, Command::EmergencyReload { pilot_id: 0 });
        assert_eq!(plates(&s), vec![3; n]);
        let id = s.buckets[0].id;
        fill(&mut s, &c, id);
        act(&mut s, &c, Command::ResolveTurn);
        act(&mut s, &c, Command::AdvanceTurn);
        // Artillery's splash gets a second weak point to land on.
        let targets = if s.has_passive(&c, PassiveKind::Siege) { 2 } else { 1 };
        assert_eq!((s.sim_step, s.buckets.len(), s.buckets[0].kind, s.buckets[0].name.as_str()), (2, targets, BucketKind::Part, "Jaws"));
        assert_eq!(s.buckets.iter().map(|b| b.total()).sum::<usize>(), (n + 2).max(4) + 2 * (targets - 1));
        for id in s.buckets.iter().map(|b| b.id).collect::<Vec<_>>() {
            if s.buckets.iter().any(|b| b.id == id && !b.is_clear()) {
                fill(&mut s, &c, id);
            }
        }
        let ev = act(&mut s, &c, Command::ResolveTurn);
        assert!(ev.iter().any(|e| matches!(e, EventKind::PartBroken { salvage: false, mvp: Some(_), .. })));
        act(&mut s, &c, Command::AdvanceTurn);
        assert_eq!(s.sim_step, 3);
        assert!(s.pilots.iter().all(|p| p.special_charge == 3), "every trigger is hot");
        act(&mut s, &c, Command::UseSpecial { pilot_id: 0, target: None });
        act(&mut s, &c, Command::ResolveTurn);
        act(&mut s, &c, Command::AdvanceTurn);
        assert_eq!((s.sim_step, plates(&s)), (3, vec![3; n]));
        assert!(s.pilots.iter().all(|p| p.special_charge == 3), "and again on the retry");
        let core = s.buckets.iter().find(|b| b.kind == BucketKind::Core).unwrap().id;
        fill(&mut s, &c, core);
        assert_eq!((s.phase, s.sim_step), (Phase::ChestCannon, 4));
        act(&mut s, &c, Command::FireChestCannon);
        act(&mut s, &c, Command::AdvanceTurn);
        assert_eq!((s.phase, s.won, s.is_over()), (Phase::WaveVictory, false, false));
        act(&mut s, &c, Command::AdvanceTurn);
        assert_eq!((s.phase, s.mode, s.briefing_enabled, s.sim_done), (Phase::Lobby, Mode::Live, false, true));
        assert!(s.appearance.unlocked_trophies.is_empty() && s.pilots.iter().all(|p| p.station.is_some()));
        act(&mut s, &c, Command::StartRun);
        assert_eq!((s.phase, s.sim_step, s.wave), (Phase::WarRoom, 0, 0));
    }
}

// ------------------------------------------------------------------ passives

/// A turn on `buckets` with these stations aboard; pilot 0 has `card` in hand (id returned).
fn perk(c: &ContentRegistry, stations: &[&str], card: &str, buckets: Vec<Bucket>) -> (GameState, u32) {
    let mut s = game(c, stations, 5);
    s.buckets = buckets;
    let id = give(&mut s, c, 0, card);
    (s, id)
}

fn fired(ev: &[EventKind]) -> Vec<(PassiveKind, Option<u32>, u8, Option<u8>)> {
    ev.iter().filter_map(|e| if let EventKind::PassiveFired { passive, bucket, count, ally, .. } = e { Some((*passive, *bucket, *count, *ally)) } else { None }).collect()
}

#[test]
fn guardian_and_breaker_count_their_icon_twice_where_it_matters() {
    let c = content();
    let on = |kind| vec![bucket(1, kind, Some(0), &[&[Shield, Shield, Strike, Strike, Charge]]), bucket(2, BucketKind::Part, Some(1), &[&[Thrust; 6]])];
    for (station, card, kind, left_after, passive) in [
        ("aegis", "shield", BucketKind::Danger, 3, Some(PassiveKind::Guardian)),
        ("aegis", "shield", BucketKind::Part, 4, None),
        ("blade_arm", "strike", BucketKind::Part, 3, Some(PassiveKind::Breaker)),
        ("blade_arm", "strike", BucketKind::Danger, 4, None),
        ("blade_arm", "strike", BucketKind::Core, 4, None),
        // Two icons, two slots of theirs: nothing left to double.
        ("aegis", "bulwark", BucketKind::Danger, 3, Some(PassiveKind::Guardian)),
    ] {
        let (mut s, id) = perk(&c, &[station, "reactor"], card, on(kind));
        let ev = act(&mut s, &c, play(0, id, 1));
        assert_eq!(left(&s, 1), left_after, "{station} plays {card} on {kind:?}");
        assert_eq!(fired(&ev).first().map(|f| (f.0, f.1)), passive.map(|p| (p, Some(1))), "{station} {card} {kind:?}");
        assert_eq!(left(&s, 2), 6, "the bonus never leaves the target");
    }
}

#[test]
fn thrust_is_wild_on_attacks_for_the_evader_only() {
    let c = content();
    let on = || vec![bucket(1, BucketKind::Danger, None, &[&[Shield, Shield]]), bucket(2, BucketKind::Part, Some(0), &[&[Strike, Strike]])];
    let (mut s, id) = perk(&c, &["thrusters", "reactor"], "burn", on());
    let v = view::pilot_view(&s, &c, 0).unwrap();
    let h = v.hand.iter().find(|h| h.instance == id).unwrap();
    assert_eq!((&h.targets, &h.wild_targets), (&vec![1], &vec![1]));
    assert_eq!(apply_command(&mut s.clone(), &c, play(0, id, 2)), Err(EngineError::NoMatch));
    let ev = act(&mut s, &c, play(0, id, 1));
    assert_eq!((left(&s, 1), fired(&ev)), (0, vec![(PassiveKind::Evader, Some(1), 2, None)]));
    let (mut s, id) = perk(&c, &["reactor", "thrusters"], "burn", on());
    assert_eq!(apply_command(&mut s, &c, play(0, id, 1)), Err(EngineError::NoMatch));
}

#[test]
fn siege_splashes_once_per_charge_card_onto_another_target() {
    let c = content();
    let on = || vec![bucket(1, BucketKind::Part, Some(0), &[&[Charge, Charge, Charge]]), bucket(2, BucketKind::Danger, None, &[&[Shield, Shield]])];
    let (mut s, id) = perk(&c, &["artillery", "reactor"], "surge", on());
    let ev = act(&mut s, &c, play(0, id, 1));
    assert_eq!((left(&s, 1), left(&s, 2)), (1, 1));
    assert_eq!(fired(&ev), [(PassiveKind::Siege, Some(2), 1, None)]);
    let by = s.bucket(2).unwrap().stages[0].slots[0].fill.unwrap();
    assert_eq!((by.pilot, by.via), (Some(0), FillVia::Passive));
    // Nothing else on screen: nothing to splash.
    let (mut s, id) = perk(&c, &["artillery", "reactor"], "surge", vec![bucket(1, BucketKind::Part, Some(0), &[&[Charge, Charge, Charge]])]);
    let ev = act(&mut s, &c, play(0, id, 1));
    assert_eq!((left(&s, 1), fired(&ev).len()), (1, 0));
}

#[test]
fn support_feeds_the_ally_with_the_least_ammo() {
    let c = content();
    let on = vec![bucket(1, BucketKind::Core, None, &[&[Charge; 9]])];
    let (mut s, id) = perk(&c, &["reactor", "aegis", "bridge"], "charge", on);
    let first = s.clone();
    let ev = act(&mut s, &c, play(0, id, 1));
    assert!(fired(&ev).is_empty(), "every magazine is full");
    let mut s = first;
    let spend = |p: &mut Pilot, n| {
        let gone = p.draw_pile.split_off(p.draw_pile.len() - n);
        p.discard.extend(gone);
    };
    spend(&mut s.pilots[1], 2);
    spend(&mut s.pilots[2], 3);
    let ev = act(&mut s, &c, play(0, id, 1));
    assert_eq!(fired(&ev), [(PassiveKind::Support, None, 1, Some(2))]);
    assert_eq!((s.pilots[2].hand.len() + s.pilots[2].draw_pile.len(), s.pilots[2].discard.len()), (9, 2));
    // Nobody feeds a wreck.
    s.pilots[2].plates = 0;
    let id = give(&mut s, &c, 0, "charge");
    let ev = act(&mut s, &c, play(0, id, 1));
    assert_eq!(fired(&ev), [(PassiveKind::Support, None, 1, Some(1))]);
}

#[test]
fn the_first_card_of_a_tactician_is_wild_and_the_second_is_not() {
    let c = content();
    let (mut s, id) = perk(&c, &["bridge", "reactor"], "burn", vec![bucket(1, BucketKind::Core, None, &[&[Shield; 6]])]);
    let again = give(&mut s, &c, 0, "burn");
    assert!(view::tv_view(&s, &c).pilots[0].wild_ready && !view::tv_view(&s, &c).pilots[1].wild_ready);
    let ev = act(&mut s, &c, play(0, id, 1));
    assert_eq!((left(&s, 1), fired(&ev)), (4, vec![(PassiveKind::Tactician, Some(1), 1, None)]));
    assert!(!view::tv_view(&s, &c).pilots[0].wild_ready);
    assert_eq!(apply_command(&mut s, &c, play(0, again, 1)), Err(EngineError::NoMatch));
    act(&mut s, &c, Command::ResolveTurn);
    act(&mut s, &c, Command::AdvanceTurn);
    assert!(s.pilots[0].wild_ready, "fresh every turn");
}

#[test]
fn decks_lean_on_their_own_icon() {
    let c = content();
    for s in &c.stations {
        let icons: Vec<Symbol> = s.starter.iter().flat_map(|k| c.card(*k).symbols.clone()).collect();
        let own = icons.iter().filter(|x| **x == s.signature).count() as f64 / icons.len() as f64;
        match s.passive {
            PassiveKind::Support => assert!(own < 0.4, "{} is balanced, not {own:.2}", s.id),
            PassiveKind::Tactician => assert!(icons.iter().filter(|x| **x == Symbol::Wild).count() >= 4),
            _ => assert!((0.55..=0.65).contains(&own), "{}: {own:.2}", s.id),
        }
    }
}

#[test]
fn attacks_ask_for_what_the_squad_defends_with() {
    let c = content();
    let share = |stations: &[&str]| {
        let mut count = [0usize; 2];
        for seed in 0..200 {
            let s = game(&c, stations, seed);
            for b in s.buckets.iter().filter(|b| b.kind == BucketKind::Danger) {
                count[0] += b.stages.iter().flat_map(|s| &s.slots).filter(|x| x.symbol == Shield).count();
                count[1] += b.total();
            }
        }
        count[0] as f64 / count[1] as f64
    };
    let (with, without) = (share(&["aegis", "blade_arm", "artillery"]), share(&["blade_arm", "artillery", "thrusters"]));
    assert!(with > 0.45, "shields for the Aegis: {with:.2}");
    assert!(without < 0.12, "no wall of shields without one: {without:.2}");
}

#[test]
fn every_passive_has_something_to_do_on_the_first_turn() {
    let mut c = squad();
    // The real bucket sizes: the smallest crews get the fewest slots.
    c.waves = ContentRegistry::load_and_validate(content_dir()).unwrap().waves;
    for stations in [&["aegis", "artillery"][..], &["blade_arm", "artillery", "thrusters"], &["aegis", "blade_arm", "artillery", "thrusters"], &["aegis", "blade_arm", "artillery", "thrusters", "reactor", "bridge"]] {
        for seed in 0..300 {
            let s = game(&c, stations, seed);
            for (i, st) in stations.iter().enumerate() {
                let (icon, kind, want) = match *st {
                    "aegis" => (Shield, BucketKind::Danger, PassiveKind::Guardian),
                    "blade_arm" => (Strike, BucketKind::Part, PassiveKind::Breaker),
                    "artillery" => (Charge, BucketKind::Part, PassiveKind::Siege),
                    "thrusters" => (Thrust, BucketKind::Danger, PassiveKind::Evader),
                    _ => continue,
                };
                let ok = s.pilots[i].hand.iter().filter(|h| c.card(h.card).symbols.contains(&icon)).any(|h| {
                    s.buckets.iter().filter(|b| b.kind == kind).any(|b| {
                        let mut t = s.clone();
                        apply_command(&mut t, &c, play(i as u8, h.id, b.id)).is_ok_and(|ev| ev.iter().any(|e| matches!(&e.kind, EventKind::PassiveFired { passive, .. } if *passive == want)))
                    })
                });
                assert!(ok, "{st} in {stations:?}, seed {seed}");
            }
        }
    }
}

#[test]
fn a_climax_is_told_in_three_chapters() {
    let c = content();
    let mut s = game(&c, &["thrusters", "blade_arm", "artillery"], 5);
    s.buckets = vec![bucket(1, BucketKind::Danger, Some(0), &[&[Shield]]), bucket(2, BucketKind::Danger, None, &[&[Shield, Shield]]), bucket(3, BucketKind::Part, Some(0), &[&[Strike, Strike, Charge]])];
    for (p, card, b) in [(1, "strike", 3), (2, "charge", 3)] {
        // The shell also bursts on the shorter attack.
        let id = give(&mut s, &c, p, card);
        act(&mut s, &c, play(p as u8, id, b));
    }
    let id = give(&mut s, &c, 0, "burn");
    assert_eq!(left(&s, 1), 0);
    s.buckets[1].stages[0].slots[0].fill = None;
    let mut other = s.clone();
    let ev = act(&mut other, &c, Command::ResolveTurn);
    let at = |f: &dyn Fn(&EventKind) -> bool| ev.iter().position(|e| f(e));
    let blocked = at(&|e| matches!(e, EventKind::DangerBlocked { defense: DefenseVerb::Interrupt, contributors, .. } if *contributors == [2])).unwrap();
    let broken = at(&|e| matches!(e, EventKind::PartBroken { contributors, .. } if *contributors == [1, 2])).unwrap();
    let hit = at(&|e| matches!(e, EventKind::EnemyAttack { .. })).unwrap();
    assert!(blocked < broken && broken < hit);
    // The jets take the other one.
    act(&mut s, &c, play(0, id, 2));
    let ev = act(&mut s, &c, Command::ResolveTurn);
    assert!(ev.iter().any(|e| matches!(e, EventKind::DangerBlocked { bucket: 2, defense: DefenseVerb::JetEvade, .. })));
}

#[test]
fn the_turn_start_fill_stands_still_while_cards_are_played() {
    let c = content();
    let mut s = game(&c, &["blade_arm", "aegis"], 3);
    s.buckets = vec![bucket(900, BucketKind::Part, Some(0), &[&[Symbol::Strike; 12]]), bucket(901, BucketKind::Danger, None, &[&[Symbol::Shield; 2]])];
    let card = give(&mut s, &c, 0, "heavy_strike");
    act(&mut s, &c, Command::PlayCard { pilot_id: 0, card_instance_id: card, target_bucket_id: 900 });
    let part = |s: &GameState| s.buckets.iter().find(|b| b.id == 900).map(|b| (b.start_filled, b.filled())).unwrap();
    let (before, now) = part(&s);
    assert!(before == 0 && now >= 2, "played, but not landed: {before} of {now}");
    act(&mut s, &c, Command::ResolveTurn);
    assert_eq!(part(&s).0, 0, "still not landed while the climax plays");
    act(&mut s, &c, Command::AdvanceTurn);
    let (before, after) = part(&s);
    assert!(s.phase == Phase::CombatTurn && before == after && after == now, "the next turn starts from it: {before} {after}");
}

#[test]
fn paint_is_free_to_pick_and_stays_on_for_the_next_run() {
    use kaiju_engine::Livery;
    let c = content();
    let mut s = GameState::new(5, &c);
    let coat = |pilot_id, livery_id| Command::SelectLivery { pilot_id, livery_id };
    for (i, st) in ["blade_arm", "aegis"].iter().enumerate() {
        act(&mut s, &c, Command::AddPilot { name: st.to_string() });
        act(&mut s, &c, Command::ClaimStation { pilot_id: i as u8, station: st.to_string() });
    }
    let worn = |s: &GameState| serde_json::to_value(kaiju_engine::view::tv_view(s, &c)).unwrap()["pilots"].as_array().unwrap().iter().map(|p| p["livery_id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!(worn(&s), ["default", "default"]);
    act(&mut s, &c, coat(0, Livery::TacticalRose));
    act(&mut s, &c, coat(1, Livery::TacticalRose));
    assert_eq!(worn(&s), ["tactical_rose", "tactical_rose"], "two may wear the same");
    act(&mut s, &c, Command::ClaimStation { pilot_id: 1, station: "bridge".into() });
    assert_eq!(worn(&s)[1], "tactical_rose", "a new seat keeps the paint");
    act(&mut s, &c, Command::SetBriefing { enabled: false });
    act(&mut s, &c, Command::StartGauntlet);
    assert!(apply_command(&mut s, &c, coat(0, Livery::Crimson)).is_err(), "not in a battle");
    s.phase = Phase::Defeat;
    act(&mut s, &c, Command::Rematch);
    assert_eq!(worn(&s), ["tactical_rose", "tactical_rose"]);
}

#[test]
fn packs_are_chosen_in_the_lobby_and_carried_into_the_run() {
    let c = content();
    let mut s = GameState::new(5, &c);
    act(&mut s, &c, Command::AddPilot { name: "A".into() });
    let pick = |pack_1, pack_2| Command::SelectLoadoutPacks { pilot_id: 0, pack_1, pack_2 };
    assert!(apply_command(&mut s, &c, pick(Kit::Guard, Module::Combo)).is_err(), "no station, no loadout");
    let seat = |id: u8, st: &str| Command::ClaimStation { pilot_id: id, station: st.into() };
    act(&mut s, &c, seat(0, "blade_arm"));
    let shown = |s: &GameState| kaiju_engine::view::tv_view(s, &c).pilots[0].loadout.clone();
    let first = shown(&s).unwrap();
    assert_eq!((first.pack_1, first.pack_2, first.cards.len()), (Kit::Breaker, Module::Overdrive, 11), "recommended packs from the start");
    act(&mut s, &c, pick(Kit::Guard, Module::Wildcard));
    let now = shown(&s).unwrap();
    assert!(now.icons.wild == 1 && now.icons.shield > first.icons.shield && now.icons.strike < first.icons.strike, "{:?} {:?}", first.icons, now.icons);
    act(&mut s, &c, seat(0, "blade_arm"));
    assert_eq!(s.pilots[0].packs, (Kit::Guard, Module::Wildcard), "the same seat again keeps the packs");
    act(&mut s, &c, Command::AddPilot { name: "B".into() });
    act(&mut s, &c, seat(1, "aegis"));
    act(&mut s, &c, Command::SetBriefing { enabled: false });
    act(&mut s, &c, Command::StartGauntlet);
    assert_eq!(s.pilots[0].deck, now.cards);
    assert!(shown(&s).is_none() && apply_command(&mut s, &c, pick(Kit::Breaker, Module::Combo)).is_err(), "locked once the run is on");
    let mut other = GameState::new(5, &c);
    act(&mut other, &c, Command::AddPilot { name: "A".into() });
    act(&mut other, &c, seat(0, "aegis"));
    act(&mut other, &c, pick(Kit::Breaker, Module::Combo));
    act(&mut other, &c, seat(0, "bridge"));
    assert_eq!(other.pilots[0].packs, (Kit::Mobility, Module::Wildcard), "a new seat brings its own");
}
