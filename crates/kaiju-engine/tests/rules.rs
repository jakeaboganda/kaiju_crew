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
    assert_eq!(c.waves.iter().map(|w| w.turn_ms).collect::<Vec<_>>(), [22_000, 19_000, 17_000, 15_000, 14_000]);
    assert_eq!(c.waves.iter().map(|w| w.scale).collect::<Vec<_>>(), [0.82, 1.0, 1.0, 1.0, 1.18]);
    assert_eq!(c.waves.iter().map(|w| w.parts.iter().filter(|p| p.active).count()).collect::<Vec<_>>(), [1, 2, 2, 2, 3]);
    let mut bad = sources();
    bad.stations = bad.stations.replacen("\"heavy_strike\", 3", "\"heavy_strike\", 2", 1);
    let e = ContentRegistry::from_sources(&bad).unwrap_err().to_string();
    assert!(e.contains("starter deck has 10 cards"), "{e}");
    let mut bad = sources();
    bad.relics = bad.relics.replacen("relics/gold_pauldrons", "relics/nope", 1);
    assert!(ContentRegistry::from_sources(&bad).unwrap_err().to_string().contains("relics/nope"));
}

#[test]
fn every_starter_deck_has_eleven_cards_and_all_four_icons() {
    let c = content();
    for s in &c.stations {
        assert_eq!(s.starter.len(), 11, "{}", s.id);
        for sym in Symbol::BASE {
            assert!(s.starter.iter().any(|k| c.card(*k).symbols.contains(&sym)), "{} lacks {sym:?}", s.id);
        }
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
    assert_eq!((s.phase, s.wave, s.wave_turn), (Phase::CombatTurn, 0, 1));
    assert!(apply_command(&mut s, &c, Command::Rematch).is_err());
    s.hull_plates = 1;
    act(&mut s, &c, Command::ResolveTurn);
    act(&mut s, &c, Command::AdvanceTurn);
    assert_eq!(s.phase, Phase::Defeat);
    s.appearance.visual_attachments.push("hull_patch".into());
    act(&mut s, &c, Command::Rematch);
    assert_eq!((s.phase, s.briefing_enabled, s.hull_plates), (Phase::Lobby, false, 5));
    assert!(s.appearance.visual_attachments.is_empty() && s.pilots.iter().all(|p| p.station.is_some()));
    act(&mut s, &c, Command::StartRun);
    assert_eq!(s.phase, Phase::CombatTurn, "no briefing the second time");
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
    let mut s = stage(&c, vec![bucket(1, BucketKind::Danger, Some(0), &[&[Strike]]), bucket(2, BucketKind::Danger, None, &[&[Shield]]), bucket(3, BucketKind::Part, Some(0), &[&[Strike, Strike]])]);
    let id = give(&mut s, &c, 0, "strike");
    act(&mut s, &c, play(0, id, 3));
    let ev = act(&mut s, &c, Command::ResolveTurn);
    assert_eq!(ev.iter().filter(|e| matches!(e, EventKind::EnemyAttack { plates: 1, .. })).count(), 2);
    assert_eq!((s.hull_plates, s.phase), (3, Phase::TurnClimax));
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
    assert_eq!(s.hull_plates, 5);
}

#[test]
fn breaking_the_last_part_exposes_the_core_and_the_core_wins_the_wave() {
    let c = content();
    let mut s = stage(&c, vec![bucket(1, BucketKind::Part, Some(0), &[&[Strike]]), bucket(2, BucketKind::Danger, None, &[&[Shield]])]);
    let id = give(&mut s, &c, 0, "strike");
    act(&mut s, &c, play(0, id, 1));
    assert!(!s.all_clear());
    let ev = act(&mut s, &c, Command::ResolveTurn);
    assert!(ev.iter().any(|e| matches!(e, EventKind::PartBroken { part: 0, by: Some(0), salvage: false, mvp: Some(m) } if m.mvp_station == DUO[0])));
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
    let plates = s.hull_plates;
    let ev = act(&mut s, &c, Command::FireChestCannon);
    assert!(ev.contains(&EventKind::ChestCannonFired) && ev.iter().any(|e| matches!(e, EventKind::CoreDestroyed { by: Some(0), .. })) && !ev.iter().any(|e| matches!(e, EventKind::EnemyAttack { .. })));
    assert_eq!(s.hull_plates, plates);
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
fn no_plates_left_is_defeat() {
    let c = content();
    let mut s = game(&c, &DUO, 1);
    s.hull_plates = 1;
    act(&mut s, &c, Command::ResolveTurn);
    let ev = act(&mut s, &c, Command::AdvanceTurn);
    assert!(ev.iter().any(|e| matches!(e, EventKind::RunEnded { victory: false, .. })));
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
    s.hull_plates = 1;
    assert_eq!(apply_command(&mut s, &c, r.clone()), Err(EngineError::ReloadLocked));
    assert!(!pilot_view(&s, &c, 0).unwrap().can_reload);
    s.hull_plates = 2;
    let ev = act(&mut s, &c, r);
    assert!(ev.contains(&EventKind::LastPlate));
    assert_eq!((s.hull_plates, s.pilots[0].hand.len(), s.pilots[0].draw_pile.len()), (1, 4, 7));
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
    assert!(s.pilots[1].hand.iter().any(|h| can_play(&s, &c, h.card)));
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
const SPECIAL: Command = Command::UseSpecial { pilot_id: 0 };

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
fn cleave_fills_every_open_strike_and_no_locked_one() {
    let c = content();
    let mut s = charged(&c, "blade_arm", vec![bucket(1, BucketKind::Danger, None, &[&[Strike, Shield, Strike]]), bucket(2, BucketKind::Part, Some(0), &[&[Strike], &[Strike, Strike]])]);
    act(&mut s, &c, SPECIAL);
    assert_eq!([left(&s, 1), left(&s, 2)], [1, 2]);
    assert_eq!(s.pilots[0].special_charge, 0);
    s.pilots[0].special_charge = 3;
    s.buckets = vec![bucket(1, BucketKind::Danger, None, &[&[Shield]])];
    assert_eq!(apply_command(&mut s, &c, SPECIAL), Err(EngineError::SpecialNoEffect));
}

#[test]
fn fortress_clears_the_biggest_danger_padlocks_included() {
    let c = content();
    let mut s = charged(&c, "aegis", vec![bucket(1, BucketKind::Danger, None, &[&[Strike]]), bucket(2, BucketKind::Danger, None, &[&[Strike], &[Shield, Thrust]]), bucket(3, BucketKind::Part, Some(0), &[&[Charge; 5]])]);
    act(&mut s, &c, SPECIAL);
    assert_eq!([left(&s, 1), left(&s, 2), left(&s, 3)], [1, 0, 5]);
}

#[test]
fn reload_returns_four_cards_to_everyone() {
    let c = content();
    let mut s = charged(&c, "reactor", vec![bucket(1, BucketKind::Danger, None, &[&[Wild.min(Strike); 3]])]);
    for p in &mut s.pilots {
        p.discard = p.hand.drain(..).chain(p.draw_pile.drain(..)).collect();
    }
    act(&mut s, &c, SPECIAL);
    for p in &s.pilots {
        assert_eq!((p.hand.len(), p.discard.len()), (4, 7));
    }
    assert_eq!(s.hull_plates, 5, "free, unlike the emergency reload");
}

#[test]
fn overdrive_adds_clock_and_fills_thrust() {
    let c = content();
    let mut s = charged(&c, "thrusters", vec![bucket(1, BucketKind::Danger, None, &[&[Thrust, Thrust, Shield]])]);
    let ev = act(&mut s, &c, SPECIAL);
    assert!(ev.contains(&EventKind::ClockExtended { ms: 6000 }));
    assert_eq!(left(&s, 1), 1);
}

#[test]
fn barrage_and_wildcard() {
    let c = content();
    let two = || vec![bucket(1, BucketKind::Danger, None, &[&[Shield; 3]]), bucket(2, BucketKind::Part, Some(0), &[&[Strike], &[Charge]])];
    let mut s = charged(&c, "artillery", two());
    act(&mut s, &c, SPECIAL);
    assert_eq!([left(&s, 1), left(&s, 2)], [2, 1]);
    let mut s = charged(&c, "bridge", two());
    let ev = act(&mut s, &c, SPECIAL);
    assert!(ev.contains(&EventKind::ClockExtended { ms: 3000 }));
    assert_eq!([left(&s, 1), left(&s, 2)], [1, 2], "danger first");
    let mut s = charged(&c, "bridge", vec![bucket(1, BucketKind::Danger, None, &[&[Shield]]), bucket(2, BucketKind::Part, Some(0), &[&[Strike, Charge]])]);
    act(&mut s, &c, SPECIAL);
    assert_eq!([left(&s, 1), left(&s, 2)], [0, 1], "then the body");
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
    s.hull_plates = 3;
    let mut seen = Vec::new();
    while !s.is_over() {
        match s.phase {
            Phase::CombatTurn => win_turn(&mut s, &c),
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
    assert!(s.hull_plates >= 5, "two free repairs");
    assert_eq!(s.relics.len(), 2);
    assert!(s.pilots.iter().all(|p| p.deck.len() >= 13));
    assert_eq!(s.appearance.evolution_tiers, ["battle_scarred", "overcharged"]);
    assert!(s.appearance.visual_attachments.iter().any(|a| a == "ironback_dorsal_rack"), "trophies bolt themselves on");
}

// ------------------------------------------------------------------ relics

fn with_relic(c: &ContentRegistry, id: &str) -> GameState {
    let mut s = game(c, &DUO, 4);
    s.hull_plates = 1;
    s.phase = Phase::RelicVote;
    s.wave = 1;
    s.relic_vote = state::RelicVoteState { offers: vec![c.relic_idx(id).unwrap()], votes: vec![None; 2] };
    for p in 0..2 {
        act(&mut s, c, Command::RelicVote { pilot_id: p, choice: 0 });
    }
    act(&mut s, c, Command::ForceAdvance);
    assert_eq!((s.phase, s.wave), (Phase::CombatTurn, 2));
    s
}

#[test]
fn relics_do_what_they_say() {
    let c = content();
    assert_eq!(with_relic(&c, "hull_patch").hull_plates, 3);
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
    s.buckets = vec![bucket(1, BucketKind::Danger, None, &[&[Strike; 6]])];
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
    let c = content();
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
                    if s.pilots.iter().any(|p| !p.hand.is_empty()) && !s.all_clear() {
                        assert!(anyone_can_act(&s, &c), "seed {seed}: cards in hand but no move");
                    }
                    let i = dice.below(n);
                    let options: Vec<Command> = s.pilots[i].hand.iter().flat_map(|h| pilot_view(&s, &c, i as u8).unwrap().hand.iter().find(|v| v.instance == h.id).unwrap().targets.clone().into_iter().map(move |b| play(i as u8, h.id, b))).collect();
                    if s.all_clear() || dice.below(14) == 0 {
                        Command::ResolveTurn
                    } else if can_reload(&s, i) {
                        Command::EmergencyReload { pilot_id: i as u8 }
                    } else if special_usable(&s, &c, i) && dice.below(2) == 0 {
                        Command::UseSpecial { pilot_id: i as u8 }
                    } else if options.is_empty() {
                        continue;
                    } else {
                        options[dice.below(options.len())].clone()
                    }
                }
                Phase::TurnClimax | Phase::WaveVictory | Phase::WaveOutro => Command::AdvanceTurn,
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
    act(&mut s, &c, Command::UseSpecial { pilot_id: 0 });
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
        assert!(ev.iter().any(|e| matches!(e, EventKind::SimulatedHit { .. })) && !ev.iter().any(|e| matches!(e, EventKind::EnemyAttack { .. } | EventKind::HullChanged { .. })));
        act(&mut s, &c, Command::AdvanceTurn);
        assert_eq!((s.sim_step, s.hull_plates), (1, 5));
        // An empty deck is free to reload.
        let p = &mut s.pilots[0];
        p.discard = p.hand.drain(..).chain(p.draw_pile.drain(..)).collect();
        act(&mut s, &c, Command::EmergencyReload { pilot_id: 0 });
        assert_eq!(s.hull_plates, 5);
        let id = s.buckets[0].id;
        fill(&mut s, &c, id);
        act(&mut s, &c, Command::ResolveTurn);
        act(&mut s, &c, Command::AdvanceTurn);
        assert_eq!((s.sim_step, s.buckets.len(), s.buckets[0].kind, s.buckets[0].name.as_str()), (2, 1, BucketKind::Part, "Jaws"));
        let id = s.buckets[0].id;
        fill(&mut s, &c, id);
        let ev = act(&mut s, &c, Command::ResolveTurn);
        assert!(ev.iter().any(|e| matches!(e, EventKind::PartBroken { salvage: false, mvp: Some(_), .. })));
        act(&mut s, &c, Command::AdvanceTurn);
        assert_eq!(s.sim_step, 3);
        assert!(s.pilots.iter().all(|p| p.special_charge == 3), "every trigger is hot");
        act(&mut s, &c, Command::UseSpecial { pilot_id: 0 });
        act(&mut s, &c, Command::ResolveTurn);
        act(&mut s, &c, Command::AdvanceTurn);
        assert_eq!((s.sim_step, s.hull_plates), (3, 5));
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
        assert_eq!((s.phase, s.sim_step, s.wave), (Phase::CombatTurn, 0, 0));
    }
}
