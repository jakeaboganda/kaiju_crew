#![allow(clippy::unwrap_used)]
mod common;
use common::*;
use kaiju_engine::*;

const JAWS: u8 = 0;
const TAIL: u8 = 1;

// ---------------------------------------------------------------- content

#[test]
fn content_loads_and_validates() {
    let c = content();
    assert_eq!(c.cards.len(), 67, "7 universal/junk/token + 6 stations x 10");
    assert_eq!(c.stations.len(), 6);
    assert_eq!(c.relics.len(), 6);
    assert_eq!(c.waves.len(), 3);
    for s in &c.stations {
        assert_eq!(s.starter.len(), 8);
        assert_eq!(s.draft.len(), 6);
    }
    assert_eq!(c.asset_ids.len(), 52);
}

#[test]
fn content_validation_rejects_broken_cross_references() {
    let good = sources();
    let mut bad = good.clone();
    bad.relics = bad.relics.replace("relics/heavy_gauntlets", "relics/does_not_exist");
    let err = ContentRegistry::from_sources(&bad).unwrap_err().to_string();
    assert!(err.contains("relics/does_not_exist"), "{err}");

    let mut bad = good.clone();
    bad.kaijus = bad.kaijus.replace("kaijus/kraken_crown", "kaijus/nope");
    assert!(ContentRegistry::from_sources(&bad).unwrap_err().to_string().contains("kaijus/nope"));

    let mut bad = good.clone();
    bad.cosmetics = bad.cosmetics.replace("titan/bio_kaiju", "titan/missing");
    assert!(ContentRegistry::from_sources(&bad).is_err());

    let mut bad = good.clone();
    bad.stations = bad.stations.replace("\"guillotine_drop\"", "\"not_a_card\"");
    assert!(ContentRegistry::from_sources(&bad).unwrap_err().to_string().contains("not_a_card"));

    let mut bad = good.clone();
    bad.cards = bad.cards.replace("\"token\":\"spark\"", "\"token\":\"sparkle\"");
    assert!(ContentRegistry::from_sources(&bad).unwrap_err().to_string().contains("sparkle"));

    let mut bad = good;
    bad.cards = bad.cards.replace("\"type\":\"damage\",\"amount\":3}", "\"type\":\"dmg\",\"amount\":3}");
    assert!(matches!(ContentRegistry::from_sources(&bad), Err(ContentError::Parse { .. })));
}

// ---------------------------------------------------------------- determinism

#[test]
fn same_seed_same_commands_is_bit_exact() {
    let c = content();
    for n in 2..=6 {
        let (s1, cmds, ev1) = autoplay(&c, n, 1234);
        let (s2, _, ev2) = autoplay(&c, n, 1234);
        assert!(s1.is_over(), "{n}P scripted run should finish");
        assert_eq!(s1, s2);
        assert_eq!(serde_json::to_string(&ev1).unwrap(), serde_json::to_string(&ev2).unwrap());

        // Replay: feed the recorded commands into a fresh state.
        let mut replay = lobby(&c, n, 1234);
        let mut ev3 = Vec::new();
        for cmd in &cmds {
            ev3.extend(apply_command(&mut replay, &c, cmd.clone()).unwrap());
        }
        assert_eq!(replay, s1);
        assert_eq!(serde_json::to_string(&replay).unwrap(), serde_json::to_string(&s1).unwrap());
        assert_eq!(ev3.len(), ev1.len());
    }
    let (a, _, _) = autoplay(&c, 3, 1);
    let (b, _, _) = autoplay(&c, 3, 2);
    assert_ne!(serde_json::to_string(&a).unwrap(), serde_json::to_string(&b).unwrap());
}

#[test]
fn failed_commands_leave_state_untouched_and_commands_round_trip_json() {
    let c = content();
    let mut s = game(&c, 2, 7);
    let before = s.clone();
    assert!(apply_command(&mut s, &c, Command::PlayCard { pilot_id: 0, card_instance_id: 9999, target_part_id: None, target_pilot_id: None, extra_card_instance_id: None }).is_err());
    assert!(apply_command(&mut s, &c, Command::AdvanceTurn).is_err());
    assert!(apply_command(&mut s, &c, Command::TriggerSync { pilot_id: 0 }).is_err());
    s.pilots[0].energy = 0;
    let id = give(&mut s, &c, 0, "guillotine_drop");
    let mut expect = before.clone();
    expect.pilots[0].energy = 0;
    give(&mut expect, &c, 0, "guillotine_drop");
    assert_eq!(apply_command(&mut s, &c, Command::PlayCard { pilot_id: 0, card_instance_id: id, target_part_id: Some(JAWS), target_pilot_id: None, extra_card_instance_id: None }), Err(EngineError::NotEnoughEnergy { need: 2, have: 0 }));
    assert_eq!(s, expect);
    let id = give(&mut s, &c, 0, "feedback_static");
    assert_eq!(apply_command(&mut s, &c, Command::PlayCard { pilot_id: 0, card_instance_id: id, target_part_id: None, target_pilot_id: None, extra_card_instance_id: None }), Err(EngineError::Unplayable));

    let cmd = Command::PlayCard { pilot_id: 1, card_instance_id: 5, target_part_id: Some(CORE_TARGET), target_pilot_id: None, extra_card_instance_id: None };
    let json = serde_json::to_string(&cmd).unwrap();
    assert!(json.contains("\"type\":\"play_card\""));
    assert_eq!(serde_json::from_str::<Command>(&json).unwrap(), cmd);
}

// ---------------------------------------------------------------- redline

#[test]
fn redline_adds_two_damage_once_per_attack_card() {
    let c = content();
    let mut s = game(&c, 2, 1);
    s.titan.heat = 6;
    assert!(s.in_redline());
    cast(&mut s, &c, 0, "plasma_slash", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, 14 - 5, "3 + 2 redline");
    assert_eq!(kaiju(&s).core_hp, 34 - 5, "part damage also hits core 1:1");
    assert_eq!(s.titan.heat, 7);
    // Thermal Edge: 7 in redline, +2 flat.
    cast(&mut s, &c, 0, "thermal_edge", Some(TAIL), None);
    assert_eq!(kaiju(&s).parts[1].hp, 12 - 9);
    // Skills get no bonus; multi-hit gets it once (default redline_per_hit = false).
    s.kaiju.as_mut().unwrap().parts[0].hp = 14;
    cast(&mut s, &c, 0, "vibrablade_flurry", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, 14 - (2 + 2) - 2);
}

#[test]
fn thermal_edge_out_of_redline_deals_four() {
    let c = content();
    let mut s = game(&c, 2, 1);
    cast(&mut s, &c, 0, "thermal_edge", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, 10);
}

#[test]
fn redline_at_turn_end_shuffles_overheat_and_auto_cooler_fins_prevents_it() {
    let c = content();
    let mut s = game(&c, 2, 1);
    clear_hands(&mut s);
    s.titan.heat = 6;
    let ev = resolve(&mut s, &c);
    assert!(has(&ev, |e| matches!(e, EventKind::RedlineBlowback { cards: 1 })));
    for p in &s.pilots {
        assert_eq!(p.discard.iter().filter(|x| x.card == c.overheat).count(), 1);
    }

    let mut s = game(&c, 2, 1);
    clear_hands(&mut s);
    relic(&mut s, &c, "auto_cooler_fins");
    s.titan.heat = 6;
    let ev = resolve(&mut s, &c);
    assert_eq!(s.titan.heat, 5, "fins cool by 1 before the check");
    assert!(!has(&ev, |e| matches!(e, EventKind::RedlineBlowback { .. })));
    assert!(s.pilots.iter().all(|p| p.discard.iter().all(|x| x.card != c.overheat)));
}

#[test]
fn unplayed_overheat_burns_hull_through_shield() {
    let c = content();
    let mut s = game(&c, 2, 1);
    clear_hands(&mut s);
    give(&mut s, &c, 0, "overheat");
    give(&mut s, &c, 1, "overheat");
    s.titan.shield = 50;
    let ev = resolve(&mut s, &c);
    assert_eq!(s.titan.hull, 28 - 2);
    assert!(has(&ev, |e| matches!(e, EventKind::OverheatPenalty { hull_damage: 1, .. })));
    // Played Overheat exhausts instead.
    let mut s = game(&c, 2, 1);
    cast(&mut s, &c, 0, "overheat", None, None);
    assert_eq!(s.pilots[0].exhaust.len(), 1);
}

#[test]
fn supercharger_coil_pays_the_pilot_who_pushed_into_redline_once_per_turn() {
    let c = content();
    let mut s = game(&c, 2, 1);
    relic(&mut s, &c, "supercharger_coil");
    s.titan.heat = 5;
    let e0 = s.pilots[0].energy;
    cast(&mut s, &c, 0, "plasma_slash", Some(JAWS), None); // +3 from cast helper, -1 cost, +1 coil
    assert_eq!(s.pilots[0].energy, e0 + 3 - 1 + 1);
    cast(&mut s, &c, 1, "vent_heat", None, None);
    assert!(!s.in_redline());
    let e1 = s.pilots[1].energy;
    cast(&mut s, &c, 1, "redline_injector", None, None);
    assert!(s.in_redline());
    assert_eq!(s.pilots[1].energy, e1 + 3, "second entry this turn pays nothing");
}

// ---------------------------------------------------------------- perfect block

#[test]
fn perfect_block_triggers_riposte_deflection_energy_and_sync() {
    let c = content();
    let mut s = game(&c, 2, 1);
    clear_hands(&mut s);
    // Turn 1 Razormaw at 2P: Bite 7 + Tail Lash 5 = 12 incoming.
    assert_eq!(incoming_attacks(&s, &c).iter().map(|a| a.damage).sum::<i32>(), 12);
    s.titan.shield = 6;
    cast(&mut s, &c, 0, "searing_riposte", None, None);
    cast(&mut s, &c, 1, "deflection_matrix", None, None);
    assert_eq!(s.titan.shield, 12);
    let ev = resolve(&mut s, &c);
    assert!(has(&ev, |e| matches!(e, EventKind::PerfectBlock { shield_before: 12, incoming: 12 })));
    assert_eq!(s.titan.hull, 28);
    assert_eq!(kaiju(&s).parts[0].hp, 14 - 6, "riposte hits the highest-damage attacker (Jaws, 7)");
    assert_eq!(kaiju(&s).core_hp, 34 - 6);
    assert_eq!(s.titan.sync, 15);
    assert_eq!(s.phase, Phase::TurnClimax);
    advance(&mut s, &c);
    for p in &s.pilots {
        assert_eq!(p.energy, 3 + 1, "perfect block grants +1 energy");
        assert_eq!(p.hand.len(), 5 + 1, "deflection matrix grants +1 draw");
    }
}

#[test]
fn one_short_of_incoming_is_not_a_perfect_block() {
    let c = content();
    let mut s = game(&c, 2, 1);
    clear_hands(&mut s);
    s.titan.shield = 8;
    cast(&mut s, &c, 0, "searing_riposte", None, None);
    let ev = resolve(&mut s, &c);
    assert!(!has(&ev, |e| matches!(e, EventKind::PerfectBlock { .. })));
    assert_eq!(s.titan.hull, 28 - 1);
    assert_eq!(kaiju(&s).parts[0].hp, 14);
    assert_eq!(s.titan.sync, 0);
}

#[test]
fn shield_resets_each_turn_unless_anchor_lock_carries_up_to_six() {
    let c = content();
    let mut s = game(&c, 2, 1);
    clear_hands(&mut s);
    s.titan.shield = 30;
    resolve(&mut s, &c);
    advance(&mut s, &c);
    assert_eq!(s.titan.shield, 0);
    clear_hands(&mut s);
    s.titan.shield = 30;
    cast(&mut s, &c, 0, "anchor_lock", None, None);
    resolve(&mut s, &c);
    let left = s.titan.shield;
    assert!(left > 6);
    advance(&mut s, &c);
    assert_eq!(s.titan.shield, 6);
}

#[test]
fn reactive_plating_strikes_only_when_it_reaches_the_threshold() {
    let c = content();
    let mut s = game(&c, 2, 1);
    s.titan.shield = 8;
    cast(&mut s, &c, 0, "reactive_plating", Some(TAIL), None); // 11 < 12
    assert_eq!(kaiju(&s).parts[1].hp, 12);
    cast(&mut s, &c, 0, "reactive_plating", Some(TAIL), None); // 14 >= 12
    assert_eq!(kaiju(&s).parts[1].hp, 9);
    cast(&mut s, &c, 0, "reactive_plating", Some(TAIL), None); // already above
    assert_eq!(kaiju(&s).parts[1].hp, 9);
}

#[test]
fn pierce_sends_half_through_shield_unless_aegis_dome() {
    let c = content();
    let mut s = game(&c, 2, 1);
    win_wave(&mut s, &c);
    draft_all(&mut s, &c);
    // Ironback turn 1 at 2P: Piercing Thrust 8 (pierce) + Charge 0 + Searing Claw 6 (+2 heat).
    clear_hands(&mut s);
    s.titan.shield = 40;
    let hull = s.titan.hull;
    resolve(&mut s, &c);
    assert_eq!(s.titan.hull, hull - 4, "half of the 8 pierce bypasses shield");
    assert_eq!(s.titan.heat, 2, "mech heat rider");

    let mut s = game(&c, 2, 1);
    win_wave(&mut s, &c);
    draft_all(&mut s, &c);
    clear_hands(&mut s);
    s.titan.shield = 40;
    let hull = s.titan.hull;
    cast(&mut s, &c, 0, "aegis_dome", None, None);
    resolve(&mut s, &c);
    assert_eq!(s.titan.hull, hull);
}

// ---------------------------------------------------------------- lock-on

#[test]
fn lock_on_adds_three_and_is_consumed() {
    let c = content();
    let mut s = game(&c, 4, 1);
    let hp = kaiju(&s).parts[0].hp;
    cast(&mut s, &c, 3, "tracer_rounds", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, hp - 1, "tracer's own hit lands before the Lock-On");
    assert_eq!(kaiju(&s).parts[0].lock_on.len(), 1);
    let ev = cast(&mut s, &c, 0, "plasma_slash", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, hp - 1 - 6);
    assert!(kaiju(&s).parts[0].lock_on.is_empty());
    assert!(has(&ev, |e| matches!(e, EventKind::SyncChanged { reason: SyncReason::AllyLockOn, delta: 15, .. })));
    cast(&mut s, &c, 0, "plasma_slash", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, hp - 1 - 6 - 3);
}

#[test]
fn bunker_buster_consumes_for_five_and_own_lock_gives_no_sync() {
    let c = content();
    let mut s = game(&c, 4, 1);
    let hp = kaiju(&s).parts[0].hp;
    cast(&mut s, &c, 3, "tracer_rounds", Some(JAWS), None);
    let ev = cast(&mut s, &c, 3, "bunker_buster", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, hp - 1 - 10);
    assert!(kaiju(&s).parts[0].lock_on.is_empty());
    assert_eq!(s.titan.sync, 0);
    assert!(!has(&ev, |e| matches!(e, EventKind::SyncChanged { .. })));
    // Without Lock-On it is a plain 5.
    let hp = kaiju(&s).parts[1].hp;
    cast(&mut s, &c, 3, "bunker_buster", Some(TAIL), None);
    assert_eq!(kaiju(&s).parts[1].hp, hp - 5);
}

#[test]
fn orbital_barrage_checks_lock_on_without_consuming() {
    let c = content();
    let mut s = game(&c, 4, 1);
    let (j, t) = (kaiju(&s).parts[0].hp, kaiju(&s).parts[1].hp);
    cast(&mut s, &c, 3, "homing_beacon", Some(JAWS), Some(0));
    assert_eq!(kaiju(&s).parts[0].lock_on.len(), 2);
    cast(&mut s, &c, 3, "orbital_barrage", None, None);
    assert_eq!(kaiju(&s).parts[0].hp, j - 5);
    assert_eq!(kaiju(&s).parts[1].hp, t - 3);
    assert_eq!(kaiju(&s).parts[0].lock_on.len(), 2, "still there for teammates");
    assert_eq!(s.titan.heat, 2);
}

// ---------------------------------------------------------------- stagger / topple

#[test]
fn two_stagger_topples_and_topple_is_integer_plus_fifty_percent() {
    let c = content();
    let mut s = game(&c, 6, 1);
    s.kaiju.as_mut().unwrap().parts[0].hp = 100;
    cast(&mut s, &c, 5, "jet_ram", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].stagger, 1);
    assert!(!kaiju(&s).parts[0].toppled);
    let ev = cast(&mut s, &c, 5, "jet_ram", Some(JAWS), None);
    assert!(kaiju(&s).parts[0].toppled);
    assert!(has(&ev, |e| matches!(e, EventKind::PartToppled { part: 0, .. })));
    assert_eq!(kaiju(&s).parts[0].hp, 96);
    cast(&mut s, &c, 0, "plasma_slash", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, 96 - 4, "(3 * 3) / 2 = 4");
    cast(&mut s, &c, 3, "bunker_buster", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, 92 - 7, "(5 * 3) / 2 = 7");
    // Stagger also blunts that part's attack by 3 per stack (min 0).
    let jaws = incoming_attacks(&s, &c)[0];
    assert_eq!(jaws.damage, (intent_damage(&s, &c, 0) - 6).max(0));
    // Topple and Stagger reset next turn.
    clear_hands(&mut s);
    resolve(&mut s, &c);
    advance(&mut s, &c);
    assert_eq!(kaiju(&s).parts[0].stagger, 0);
    assert!(!kaiju(&s).parts[0].toppled);
}

#[test]
fn ankle_sweep_and_emp_pulse_topple_and_ally_topple_builds_sync() {
    let c = content();
    let mut s = game(&c, 6, 1);
    cast(&mut s, &c, 4, "signal_jammer", Some(TAIL), None);
    let ev = cast(&mut s, &c, 5, "ankle_sweep", Some(TAIL), None);
    assert!(kaiju(&s).parts[1].toppled);
    assert!(has(&ev, |e| matches!(e, EventKind::SyncChanged { reason: SyncReason::AllyTopple, .. })));
    cast(&mut s, &c, 4, "emp_pulse", Some(JAWS), None);
    assert!(kaiju(&s).parts[0].toppled && kaiju(&s).parts[0].jam_cancelled);
    let sync = s.titan.sync;
    cast(&mut s, &c, 0, "joint_cleave", Some(JAWS), None);
    assert_eq!(s.titan.sync, sync + 15, "attacking an ally's Topple");
}

#[test]
fn damage_never_goes_negative_and_core_direct_is_three_quarters() {
    let c = content();
    let mut s = game(&c, 2, 1);
    cast(&mut s, &c, 0, "plasma_slash", Some(CORE_TARGET), None);
    assert_eq!(kaiju(&s).core_hp, 34 - 2, "(3 * 3) / 4 = 2 while parts stand");
    assert_eq!(kaiju(&s).parts[0].hp, 14);
    for p in &mut s.kaiju.as_mut().unwrap().parts {
        p.broken = true;
    }
    cast(&mut s, &c, 0, "plasma_slash", Some(CORE_TARGET), None);
    assert_eq!(kaiju(&s).core_hp, 32 - 3, "full damage once all parts are broken");
    // Joint Cleave's bonus needs an unbroken part.
    cast(&mut s, &c, 0, "joint_cleave", Some(CORE_TARGET), None);
    assert_eq!(kaiju(&s).core_hp, 29 - 2);
}

// ---------------------------------------------------------------- part breaks

#[test]
fn breaking_a_part_cancels_its_intent_permanently() {
    let c = content();
    let mut s = game(&c, 2, 1);
    clear_hands(&mut s);
    s.kaiju.as_mut().unwrap().parts[1].hp = 3;
    let ev = cast(&mut s, &c, 0, "plasma_slash", Some(TAIL), None);
    assert!(has(&ev, |e| matches!(e, EventKind::PartBroken { part: 1, salvage: true, canceled_damage: 5, .. })));
    assert!(kaiju(&s).parts[1].broken);
    assert_eq!(incoming_attacks(&s, &c).len(), 1);
    let ev = resolve(&mut s, &c);
    let attackers: Vec<u8> = ev.iter().filter_map(|e| if let EventKind::EnemyAttack { part, .. } = e.kind { Some(part) } else { None }).collect();
    assert_eq!(attackers, vec![0]);
    assert_eq!(s.titan.hull, 28 - 7);
    // Still canceled on later turns; targeting a broken part is rejected.
    advance(&mut s, &c);
    assert_eq!(incoming_attacks(&s, &c).len(), 1);
    let id = give(&mut s, &c, 0, "spark");
    assert_eq!(apply_command(&mut s, &c, Command::PlayCard { pilot_id: 0, card_instance_id: id, target_part_id: Some(TAIL), target_pilot_id: None, extra_card_instance_id: None }), Err(EngineError::InvalidTarget));
}

#[test]
fn break_triggers_guillotine_cluster_beacon_knuckles() {
    let c = content();
    // Guillotine Drop refunds on a break.
    let mut s = game(&c, 5, 1);
    s.titan.heat = 3;
    s.kaiju.as_mut().unwrap().parts[0].hp = 8;
    let e = s.pilots[0].energy;
    cast(&mut s, &c, 0, "guillotine_drop", Some(JAWS), None);
    assert_eq!(s.pilots[0].energy, e + 3 - 2 + 2);
    assert_eq!(s.titan.heat, 1);

    // Cluster Breacher splashes 5 to the Core; Tungsten Knuckles adds 4 + 25% Sync.
    let mut s = game(&c, 5, 1);
    relic(&mut s, &c, "tungsten_knuckles");
    s.kaiju.as_mut().unwrap().parts[0].hp = 3;
    let core = kaiju(&s).core_hp;
    cast(&mut s, &c, 3, "cluster_breacher", Some(JAWS), None);
    assert_eq!(kaiju(&s).core_hp, core - 3 - 5 - 4);
    assert_eq!(s.titan.sync, 25);

    // Override Beacon pays everyone next turn when a different pilot breaks the part.
    let mut s = game(&c, 5, 1);
    clear_hands(&mut s);
    cast(&mut s, &c, 4, "override_beacon", Some(JAWS), None);
    s.kaiju.as_mut().unwrap().parts[0].hp = 2;
    cast(&mut s, &c, 0, "plasma_slash", Some(JAWS), None);
    assert!(kaiju(&s).parts[0].broken);
    resolve(&mut s, &c);
    advance(&mut s, &c);
    assert!(s.pilots.iter().all(|p| p.energy == 2 + 1));

    // ...but not when the beacon's owner breaks it.
    let mut s = game(&c, 5, 1);
    clear_hands(&mut s);
    cast(&mut s, &c, 4, "override_beacon", Some(JAWS), None);
    s.kaiju.as_mut().unwrap().parts[0].hp = 1;
    cast(&mut s, &c, 4, "spark", Some(JAWS), None);
    resolve(&mut s, &c);
    advance(&mut s, &c);
    assert!(s.pilots.iter().all(|p| p.energy == 2));
}

#[test]
fn killing_the_core_wins_the_wave_immediately() {
    let c = content();
    let mut s = game(&c, 2, 1);
    let ev = win_wave(&mut s, &c);
    assert!(has(&ev, |e| matches!(e, EventKind::WaveCleared { wave: 0, .. })));
    assert_eq!(s.phase, Phase::CardDraft);
    assert_eq!(s.draft.offers.len(), 2);
    assert!(s.draft.offers.iter().all(|o| o.len() == 3));
}

// ---------------------------------------------------------------- flicking

#[test]
fn flicked_tokens_land_in_ally_hand_and_neural_link_rewards_the_flick() {
    let c = content();
    let mut s = game(&c, 2, 1);
    relic(&mut s, &c, "neural_link");
    let hand = s.pilots[1].hand.len();
    let ev = cast(&mut s, &c, 0, "arc_flick_slash", Some(JAWS), Some(1));
    assert!(has(&ev, |e| matches!(e, EventKind::CardFlicked { from: 0, to: 1, token: true, .. })));
    assert_eq!(s.pilots[1].hand.len(), hand + 1);
    let spark = *s.pilots[1].hand.last().unwrap();
    assert_eq!(c.card(spark.card).id, "spark");
    assert_eq!(spark.flicked_from, Some(0));
    assert_eq!(s.titan.shield, 2, "Neural Link +2 Shield");
    assert_eq!(s.titan.sync, 10, "Neural Link +10% Sync");
    assert_eq!(s.titan.heat, 1);
    // Playing the flicked token is cross-player synergy: +15.
    let hp = kaiju(&s).parts[1].hp;
    play(&mut s, &c, 1, spark.id, Some(TAIL), None);
    assert_eq!(kaiju(&s).parts[1].hp, hp - 2);
    assert_eq!(s.titan.sync, 25);
    assert!(s.pilots[1].exhaust.iter().any(|x| x.id == spark.id));
}

#[test]
fn comms_relay_flicks_a_hand_card_at_zero_cost_or_draws() {
    let c = content();
    let mut s = game(&c, 5, 1);
    clear_hands(&mut s);
    let buster = give(&mut s, &c, 4, "emp_pulse");
    let relay = give(&mut s, &c, 4, "comms_relay");
    apply_command(&mut s, &c, Command::PlayCard { pilot_id: 4, card_instance_id: relay, target_part_id: None, target_pilot_id: Some(0), extra_card_instance_id: Some(buster) }).unwrap();
    let got = s.pilots[0].hand.iter().find(|x| x.id == buster).copied().unwrap();
    assert_eq!(got.cost_override, Some(0));
    s.pilots[0].energy = 0;
    play(&mut s, &c, 0, buster, Some(JAWS), None);
    assert!(kaiju(&s).parts[0].toppled);
    // No other card in hand: draw 1 instead.
    let relay = give(&mut s, &c, 4, "comms_relay");
    let before = s.pilots[4].hand.len();
    play(&mut s, &c, 4, relay, None, Some(0));
    assert_eq!(s.pilots[4].hand.len(), before - 1 + 1);
    // The 0-cost override only lasts the turn.
    let card = give(&mut s, &c, 4, "emp_pulse");
    let relay = give(&mut s, &c, 4, "comms_relay");
    apply_command(&mut s, &c, Command::PlayCard { pilot_id: 4, card_instance_id: relay, target_part_id: None, target_pilot_id: Some(1), extra_card_instance_id: Some(card) }).unwrap();
    resolve(&mut s, &c);
    assert!(s.pilots[1].discard.iter().any(|x| x.id == card && x.cost_override.is_none()));
}

#[test]
fn energy_gifts_and_slipstream_override_cell() {
    let c = content();
    let mut s = game(&c, 6, 1);
    let e = s.pilots[0].energy;
    cast(&mut s, &c, 1, "power_shunt", None, Some(0));
    assert_eq!(s.pilots[0].energy, e + 1);
    assert_eq!(s.pilots[0].gifted_energy, 1);
    let ev = cast(&mut s, &c, 0, "plasma_slash", Some(JAWS), None);
    assert!(has(&ev, |e| matches!(e, EventKind::SyncChanged { reason: SyncReason::GiftedEnergy, .. })));
    cast(&mut s, &c, 5, "slipstream", None, Some(2));
    let cell = *s.pilots[2].hand.last().unwrap();
    assert_eq!(c.card(cell.card).id, "override_cell");
    let (e, heat) = (s.pilots[2].energy, s.titan.heat);
    play(&mut s, &c, 2, cell.id, None, None);
    assert_eq!(s.pilots[2].energy, e + 1);
    assert_eq!(s.titan.heat, heat + 1);
}

#[test]
fn copy_link_copies_the_last_teammate_card_as_a_free_exhausting_copy() {
    let c = content();
    let mut s = game(&c, 5, 1);
    cast(&mut s, &c, 0, "guillotine_drop", Some(JAWS), None);
    cast(&mut s, &c, 4, "copy_link", None, None);
    let copy = *s.pilots[4].hand.last().unwrap();
    assert_eq!(c.card(copy.card).id, "guillotine_drop");
    assert_eq!(copy.cost_override, Some(0));
    assert!(copy.temporary && copy.force_exhaust);
    s.pilots[4].energy = 0;
    play(&mut s, &c, 4, copy.id, Some(JAWS), None);
    assert!(s.pilots[4].exhaust.iter().any(|x| x.id == copy.id));
}

// ---------------------------------------------------------------- retain

#[test]
fn railgun_capacitor_charges_three_per_turn_up_to_eleven() {
    let c = content();
    let mut s = game(&c, 4, 1);
    clear_hands(&mut s);
    let rail = give(&mut s, &c, 3, "railgun_capacitor");
    for expect in [3, 6, 9, 9] {
        s.titan.shield = 99;
        clear_hands_except(&mut s, rail);
        resolve(&mut s, &c);
        let inst = s.pilots[3].hand.iter().find(|x| x.id == rail).copied().expect("retained in hand");
        assert_eq!(inst.retain_bonus, expect);
        advance(&mut s, &c);
    }
    s.kaiju.as_mut().unwrap().parts[0].hp = 50;
    play(&mut s, &c, 3, rail, Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, 50 - 11);
    assert!(s.pilots[3].discard.iter().any(|x| x.id == rail));
}

fn clear_hands_except(s: &mut GameState, keep: u32) {
    for p in &mut s.pilots {
        p.hand.retain(|c| c.id == keep);
    }
}

#[test]
fn overclocked_rail_gains_two_whenever_the_crew_enters_redline_while_held() {
    let c = content();
    let mut s = game(&c, 4, 1);
    let rail = give(&mut s, &c, 3, "overclocked_rail");
    cast(&mut s, &c, 1, "redline_injector", None, None);
    assert_eq!(s.pilots[3].hand.iter().find(|x| x.id == rail).unwrap().bonus_damage, 2);
    cast(&mut s, &c, 1, "coolant_flush", None, None);
    cast(&mut s, &c, 1, "redline_injector", None, None);
    assert_eq!(s.pilots[3].hand.iter().find(|x| x.id == rail).unwrap().bonus_damage, 4);
    s.kaiju.as_mut().unwrap().parts[0].hp = 50;
    s.pilots[3].energy = 5;
    play(&mut s, &c, 3, rail, Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, 50 - (4 + 4 + 2), "base 4 + 4 charged + 2 redline");
}

#[test]
fn feedback_static_auto_exhausts_and_non_retained_cards_discard() {
    let c = content();
    let mut s = game(&c, 5, 1);
    clear_hands(&mut s);
    s.titan.shield = 99;
    cast(&mut s, &c, 4, "hijack_frequency", None, None);
    assert!(s.pilots[4].discard.iter().any(|x| x.card == c.feedback_static));
    let st = give(&mut s, &c, 4, "feedback_static");
    let slash = give(&mut s, &c, 0, "plasma_slash");
    resolve(&mut s, &c);
    assert!(s.pilots[4].exhaust.iter().any(|x| x.id == st));
    assert!(s.pilots[0].discard.iter().any(|x| x.id == slash));
    assert!(s.pilots[0].hand.is_empty());
}

// ---------------------------------------------------------------- sync finisher

#[test]
fn sync_finisher_needs_every_pilot_and_deals_six_per_pilot() {
    let c = content();
    let mut s = game(&c, 3, 1);
    s.titan.sync = 85;
    assert_eq!(apply_command(&mut s, &c, Command::TriggerSync { pilot_id: 0 }), Err(EngineError::SyncNotReady));
    cast(&mut s, &c, 2, "firewall_intercept", None, Some(0));
    cast(&mut s, &c, 1, "power_shunt", None, Some(0));
    let ev = cast(&mut s, &c, 0, "plasma_slash", Some(JAWS), None);
    assert!(has(&ev, |e| matches!(e, EventKind::SyncReady)));
    assert!(s.titan.sync_ready);
    assert_eq!(s.titan.sync, 100);
    // Jams everywhere get cleansed by the finisher.
    give(&mut s, &c, 0, "station_jam");
    s.pilots[1].discard.push(CardInstance { id: 9000, card: c.station_jam, bonus_damage: 0, bonus_shield: 0, retain_bonus: 0, cost_override: None, temporary: false, force_exhaust: false, flicked_from: None });
    let core = kaiju(&s).core_hp;
    apply_command(&mut s, &c, Command::TriggerSync { pilot_id: 0 }).unwrap();
    apply_command(&mut s, &c, Command::TriggerSync { pilot_id: 1 }).unwrap();
    assert_eq!(kaiju(&s).core_hp, core, "waits for the whole crew");
    let ev = apply_command(&mut s, &c, Command::TriggerSync { pilot_id: 2 }).unwrap();
    assert!(has(&ev, |e| matches!(e, EventKind::SyncTriggered { damage: 18, cascade: false, jams_cleansed: 2 })));
    assert_eq!(kaiju(&s).core_hp, core - 18, "6 * P straight to the Core");
    assert_eq!(s.titan.sync, 0);
    assert!(!s.titan.sync_ready);
    assert!(s.pilots.iter().all(|p| p.hand.iter().chain(&p.discard).all(|x| x.card != c.station_jam)));
}

#[test]
fn sync_cascade_makes_the_finisher_deal_fifty_percent_more() {
    let c = content();
    let mut s = game(&c, 5, 1);
    s.titan.sync = 65;
    cast(&mut s, &c, 4, "sync_cascade", None, None);
    assert!(s.titan.sync_ready);
    let core = kaiju(&s).core_hp;
    let mut last = Vec::new();
    for p in 0..5 {
        last = apply_command(&mut s, &c, Command::TriggerSync { pilot_id: p }).unwrap();
    }
    assert!(has(&last, |e| matches!(e, EventKind::SyncTriggered { damage: 45, cascade: true, .. })));
    assert_eq!(kaiju(&s).core_hp, core - 45, "(6 * 5 * 3) / 2");
    // Cascade armed first, 100 reached later the same turn.
    let mut s = game(&c, 5, 1);
    s.titan.sync = 40;
    cast(&mut s, &c, 4, "sync_cascade", None, None);
    assert!(!s.titan.sync_ready);
    cast(&mut s, &c, 4, "all_hands_on_deck", None, None);
    assert_eq!(s.titan.sync, 95);
    cast(&mut s, &c, 4, "tactical_callout", Some(JAWS), None);
    cast(&mut s, &c, 0, "plasma_slash", Some(JAWS), None);
    assert!(s.titan.sync_ready && s.titan.sync_cascade.is_some());
}

#[test]
fn tactical_callout_buffs_the_next_two_attacks() {
    let c = content();
    let mut s = game(&c, 5, 1);
    s.kaiju.as_mut().unwrap().parts[0].hp = 100;
    cast(&mut s, &c, 4, "tactical_callout", Some(JAWS), None);
    cast(&mut s, &c, 0, "plasma_slash", Some(JAWS), None);
    cast(&mut s, &c, 0, "plasma_slash", Some(JAWS), None);
    cast(&mut s, &c, 0, "plasma_slash", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, 100 - 5 - 5 - 3);
    assert_eq!(s.titan.sync, 30);
    // Severance Protocol lasts all turn.
    let mut s = game(&c, 5, 1);
    s.kaiju.as_mut().unwrap().parts[0].hp = 100;
    cast(&mut s, &c, 0, "severance_protocol", Some(JAWS), None);
    for _ in 0..3 {
        cast(&mut s, &c, 0, "plasma_slash", Some(JAWS), None);
    }
    assert_eq!(kaiju(&s).parts[0].hp, 100 - 15);
}

// ---------------------------------------------------------------- station kits

#[test]
fn reactor_and_thruster_kits() {
    let c = content();
    let mut s = game(&c, 6, 1);
    // Meltdown Cleaver: 4 + all heat, heat to 0.
    s.titan.heat = 5;
    s.kaiju.as_mut().unwrap().parts[0].hp = 100;
    cast(&mut s, &c, 0, "meltdown_cleaver", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, 100 - 9);
    assert_eq!(s.titan.heat, 0);
    // Cryo-Vent Blast: 2 per 2 heat to every part.
    s.titan.heat = 5;
    let t = kaiju(&s).parts[1].hp;
    cast(&mut s, &c, 1, "cryo_vent_blast", None, None);
    assert_eq!(kaiju(&s).parts[1].hp, t - 4);
    assert_eq!(kaiju(&s).parts[0].hp, 91 - 4);
    // Thermal Dynamo: +2 Shield whenever its owner reduces Heat with a card.
    cast(&mut s, &c, 1, "thermal_dynamo", None, None);
    s.titan.heat = 4;
    s.titan.shield = 0;
    cast(&mut s, &c, 1, "vent_heat", None, None);
    assert_eq!(s.titan.shield, 2);
    cast(&mut s, &c, 0, "vent_heat", None, None);
    assert_eq!(s.titan.shield, 2, "only the Dynamo's owner");
    // Momentum Drive: 2 per card played this turn including itself.
    let played = s.pilots[5].cards_played;
    assert_eq!(played, 0);
    cast(&mut s, &c, 5, "afterburner_dash", None, None);
    let hp = kaiju(&s).parts[0].hp;
    cast(&mut s, &c, 5, "momentum_drive", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, hp - (2 + 2) - 2, "2 hits, first carries Afterburner +2");
    // Side-Step Burn: +2 more if a card was already played.
    s.titan.shield = 0;
    cast(&mut s, &c, 5, "side_step_burn", None, None);
    assert_eq!(s.titan.shield, 5);
    // Shockwave Counter: half the shield, max 10.
    s.titan.shield = 30;
    let hp = kaiju(&s).parts[0].hp;
    cast(&mut s, &c, 2, "shockwave_counter", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, hp - 10);
    // Bulkhead Transfer: 4 shield -> 2 energy for an ally.
    let e = s.pilots[0].energy;
    cast(&mut s, &c, 2, "bulkhead_transfer", None, Some(0));
    assert_eq!(s.titan.shield, 26);
    assert_eq!(s.pilots[0].energy, e + 2);
    // Nano-Weld: 2 + P hull, capped.
    s.titan.hull = 40;
    cast(&mut s, &c, 2, "nano_weld", None, None);
    assert_eq!(s.titan.hull, 48);
    cast(&mut s, &c, 2, "nano_weld", None, None);
    assert_eq!(s.titan.hull, 56);
}

#[test]
fn incoming_modifiers_evade_hijack_firewall() {
    let c = content();
    let mut s = game(&c, 6, 1);
    let base: Vec<i32> = incoming_attacks(&s, &c).iter().map(|a| a.damage).collect();
    cast(&mut s, &c, 5, "evade_thrusters", None, None);
    let now = incoming_attacks(&s, &c);
    assert_eq!(now[0].damage, base[0] / 2);
    assert!(now[0].evaded);
    cast(&mut s, &c, 4, "hijack_frequency", None, None);
    assert_eq!(incoming_attacks(&s, &c)[1].damage, base[1] - 2);

    // Firewall blocks the Station Jam rider (Jamming Bite is Jaws' 2nd intent).
    let mut s = game(&c, 3, 5);
    clear_hands(&mut s);
    s.titan.shield = 99;
    resolve(&mut s, &c);
    advance(&mut s, &c);
    clear_hands(&mut s);
    let target = kaiju(&s).parts[0].jam_targets[0];
    s.titan.shield = 99;
    cast(&mut s, &c, 2, "firewall_intercept", None, Some(target));
    let ev = resolve(&mut s, &c);
    assert!(has(&ev, |e| matches!(e, EventKind::JamBlocked { .. })));
    assert!(s.pilots.iter().all(|p| p.discard.iter().all(|x| x.card != c.station_jam)));
    // Unblocked, the jam lands in the targeted pilot's discard.
    let mut s = game(&c, 3, 5);
    clear_hands(&mut s);
    s.titan.shield = 99;
    resolve(&mut s, &c);
    advance(&mut s, &c);
    clear_hands(&mut s);
    let target = kaiju(&s).parts[0].jam_targets[0] as usize;
    s.titan.shield = 99;
    resolve(&mut s, &c);
    assert_eq!(s.pilots[target].discard.iter().filter(|x| x.card == c.station_jam).count(), 1);
}

#[test]
fn junk_cleansing_and_salvo_targets() {
    let c = content();
    let mut s = game(&c, 4, 1);
    clear_hands(&mut s);
    give(&mut s, &c, 0, "station_jam");
    give(&mut s, &c, 2, "overheat");
    s.titan.shield = 0;
    cast(&mut s, &c, 1, "scrub_matrix", None, Some(0));
    assert!(s.pilots[0].hand.is_empty() && s.pilots[2].hand.is_empty());
    assert_eq!(s.titan.shield, 4);
    // Salvo Pod: 2 to two different parts, 3 when only one remains.
    let (j, t) = (kaiju(&s).parts[0].hp, kaiju(&s).parts[1].hp);
    cast(&mut s, &c, 3, "salvo_pod", Some(TAIL), None);
    assert_eq!((kaiju(&s).parts[0].hp, kaiju(&s).parts[1].hp), (j - 2, t - 2));
    s.kaiju.as_mut().unwrap().parts[1].broken = true;
    cast(&mut s, &c, 3, "salvo_pod", Some(JAWS), None);
    assert_eq!(kaiju(&s).parts[0].hp, j - 5);
}

// ---------------------------------------------------------------- run arc

#[test]
fn hangar_choices_repair_upgrade_and_bonus_card() {
    let c = content();
    let mut s = game(&c, 3, 9);
    to_hangar(&mut s, &c);
    assert!(!s.relics.is_empty(), "relic vote granted a relic");
    s.titan.hull = 20;
    let slash = s.pilots[0].deck.iter().position(|d| c.card(d.card).id == "plasma_slash").unwrap();
    let deck2 = s.pilots[2].deck.len();
    apply_command(&mut s, &c, Command::HangarChoice { pilot_id: 0, choice: HangarChoice::UpgradeCard { deck_index: slash, mode: UpgradeMode::Damage } }).unwrap();
    apply_command(&mut s, &c, Command::HangarChoice { pilot_id: 1, choice: HangarChoice::RepairHull }).unwrap();
    apply_command(&mut s, &c, Command::HangarChoice { pilot_id: 2, choice: HangarChoice::DraftBonusCard { choice: 1 } }).unwrap();
    // Upgrading shield on a card with no shield is rejected.
    assert_eq!(apply_command(&mut s, &c, Command::HangarChoice { pilot_id: 0, choice: HangarChoice::UpgradeCard { deck_index: slash, mode: UpgradeMode::Shield } }), Err(EngineError::InvalidChoice));
    for p in 0..3 {
        assert_eq!(s.phase, Phase::Hangar);
        apply_command(&mut s, &c, Command::EndTurnReady { pilot_id: p }).unwrap();
    }
    assert_eq!(s.phase, Phase::CombatTurn);
    assert_eq!(s.wave, 2);
    assert_eq!(s.titan.hull, 24, "+4 hull");
    assert_eq!(s.pilots[0].deck[slash].bonus_damage, 2);
    assert_eq!(s.pilots[2].deck.len(), deck2 + 1);
    // The upgraded card deals +2 for the rest of the run.
    let p0 = &s.pilots[0];
    let inst = p0.hand.iter().chain(&p0.draw_pile).find(|x| c.card(x.card).id == "plasma_slash" && x.bonus_damage == 2).copied().expect("upgraded instance exists");
    s.pilots[0].hand.retain(|x| x.id != inst.id);
    s.pilots[0].draw_pile.retain(|x| x.id != inst.id);
    s.pilots[0].hand.push(inst);
    let hp = kaiju(&s).parts[0].hp;
    play(&mut s, &c, 0, inst.id, Some(0), None);
    assert_eq!(kaiju(&s).parts[0].hp, hp - 5);
}

#[test]
fn hangar_timeout_defaults_to_repair() {
    let c = content();
    let mut s = game(&c, 2, 9);
    to_hangar(&mut s, &c);
    s.titan.hull = 10;
    apply_command(&mut s, &c, Command::ForceAdvance).unwrap();
    assert_eq!(s.titan.hull, 18);
    assert_eq!((s.phase, s.wave), (Phase::CombatTurn, 2));
}

#[test]
fn kraken_zero_phase_two_regenerates_and_enrages_once() {
    let c = content();
    let mut s = game(&c, 2, 9);
    to_hangar(&mut s, &c);
    apply_command(&mut s, &c, Command::ForceAdvance).unwrap();
    assert_eq!(c.waves[s.wave].id, "kraken_zero");
    assert_eq!(kaiju(&s).core_max, 78);
    // Break the Tentacle (index 2), then push the Core to exactly 50%.
    s.kaiju.as_mut().unwrap().parts[2].hp = 1;
    cast(&mut s, &c, 0, "spark", Some(2), None);
    assert!(kaiju(&s).parts[2].broken);
    let maw_before = intent_damage(&s, &c, 0);
    assert_eq!(maw_before, 9);
    s.kaiju.as_mut().unwrap().core_hp = 42;
    let jams_before: usize = s.pilots.iter().map(|p| p.discard.iter().filter(|x| x.card == c.station_jam).count()).sum();
    cast(&mut s, &c, 0, "plasma_slash", Some(0), None);
    assert_eq!(kaiju(&s).core_hp, 39);
    let k = kaiju(&s);
    assert!(k.phase2);
    assert!(!k.parts[2].broken, "one broken limb regenerates");
    assert_eq!(k.parts[2].hp, k.parts[2].max_hp / 2);
    assert_eq!(intent_damage(&s, &c, 0), maw_before + 2, "+2 flat to remaining intents");
    assert_eq!(intent_damage(&s, &c, 1), 0, "charging parts stay at 0");
    let jams_after: usize = s.pilots.iter().map(|p| p.discard.iter().filter(|x| x.card == c.station_jam).count()).sum();
    assert_eq!(jams_after, jams_before + 1, "EMP Roar jams one pilot");
    // Only once.
    s.kaiju.as_mut().unwrap().parts[2].broken = true;
    let ev = cast(&mut s, &c, 0, "plasma_slash", Some(0), None);
    assert!(!has(&ev, |e| matches!(e, EventKind::Phase2Triggered { .. })));
    assert!(kaiju(&s).parts[2].broken);
    // Guard Core: direct Core attacks deal 2 less while the Carapace guards.
    let core = kaiju(&s).core_hp;
    cast(&mut s, &c, 0, "guillotine_drop", Some(CORE_TARGET), None);
    assert_eq!(kaiju(&s).core_hp, core - ((8 - 2) * 3) / 4);
}

#[test]
fn full_run_reaches_victory_or_defeat_through_every_phase() {
    let c = content();
    let mut seen_victory = false;
    for seed in 0..40 {
        let (s, _, ev) = autoplay(&c, 4, seed);
        assert!(s.is_over());
        assert!(has(&ev, |e| matches!(e, EventKind::RunEnded { .. })));
        if s.phase == Phase::Victory {
            seen_victory = true;
            for phase in [Phase::CardDraft, Phase::RelicVote, Phase::Hangar, Phase::TurnClimax] {
                assert!(has(&ev, |e| matches!(e, EventKind::PhaseChanged { phase: p } if *p == phase)), "{phase:?}");
            }
        }
    }
    assert!(seen_victory, "the scripted crew should win at least once in 40 seeds");
}

// ---------------------------------------------------------------- appearance

#[test]
fn titan_appearance_updates_collaboratively_in_the_lobby() {
    let c = content();
    let mut s = lobby(&c, 3, 1);
    let patch = AppearancePatch { name: Some("  GOJI-PRIME  ".into()), chassis_id: Some("bio_kaiju".into()), head_crest: Some("plasma_maw".into()), ..Default::default() };
    let ev = apply_command(&mut s, &c, Command::UpdateAppearance { pilot_id: 0, patch }).unwrap();
    assert!(has(&ev, |e| matches!(e, EventKind::AppearanceUpdated { pilot: Some(0), .. })));
    let patch = AppearancePatch { dorsal_mount: Some("winged_thrusters".into()), glow: Some("molten_red".into()), finish: Some("obsidian_scales".into()), primary_tint: Some("midnight".into()), ..Default::default() };
    apply_command(&mut s, &c, Command::UpdateAppearance { pilot_id: 2, patch }).unwrap();
    let a = &s.appearance;
    assert_eq!((a.name.as_str(), a.chassis_id.as_str(), a.head_crest.as_str(), a.dorsal_mount.as_str()), ("GOJI-PRIME", "bio_kaiju", "plasma_maw", "winged_thrusters"));
    assert_eq!((a.color_palette.glow.as_str(), a.color_palette.finish.as_str(), a.color_palette.primary_tint.as_str()), ("molten_red", "obsidian_scales", "midnight"));
    // Own-station weapon only.
    let own = AppearancePatch { station_weapon: Some("thermal_scythe".into()), ..Default::default() };
    apply_command(&mut s, &c, Command::UpdateAppearance { pilot_id: 0, patch: own.clone() }).unwrap();
    assert_eq!(s.appearance.station_weapons["blade_arm"], "thermal_scythe");
    assert!(apply_command(&mut s, &c, Command::UpdateAppearance { pilot_id: 1, patch: own }).is_err());
    // Unknown ids are rejected atomically.
    let before = s.appearance.clone();
    let bad = AppearancePatch { chassis_id: Some("jaeger_mech".into()), glow: Some("neon_pink".into()), ..Default::default() };
    assert!(matches!(apply_command(&mut s, &c, Command::UpdateAppearance { pilot_id: 0, patch: bad }), Err(EngineError::InvalidCosmetic(_))));
    assert_eq!(s.appearance, before);
    // Starting fills in default weapons for the other stations and locks the creator.
    apply_command(&mut s, &c, Command::StartRun).unwrap();
    assert_eq!(s.appearance.station_weapons.len(), 3);
    assert_eq!(apply_command(&mut s, &c, Command::UpdateAppearance { pilot_id: 0, patch: AppearancePatch::default() }), Err(EngineError::WrongPhase(Phase::CombatTurn)));
}

#[test]
fn salvage_parts_unlock_trophy_grafts_and_relics_bolt_onto_the_rig() {
    let c = content();
    let mut s = game(&c, 2, 3);
    s.kaiju.as_mut().unwrap().parts[1].hp = 1;
    let ev = cast(&mut s, &c, 0, "spark", Some(TAIL), None);
    assert!(has(&ev, |e| matches!(e, EventKind::TrophyUnlocked { graft } if graft == "razormaw_jaw_pauldron")));
    assert!(has(&ev, |e| matches!(e, EventKind::RelicGained { .. })));
    assert_eq!(s.appearance.unlocked_trophies, vec!["razormaw_jaw_pauldron".to_string()]);
    assert_eq!(s.relics.len(), 1);
    let relic_id = c.relics[s.relics[0] as usize].id.clone();
    assert_eq!(s.appearance.visual_attachments, vec![relic_id]);
    // Trophies and evolution tiers are applied at the Hangar.
    assert!(apply_command(&mut s, &c, Command::AttachTrophy { pilot_id: 0, graft_id: "razormaw_jaw_pauldron".into() }).is_err());
    to_hangar(&mut s, &c);
    let attached = s.appearance.visual_attachments.len();
    apply_command(&mut s, &c, Command::AttachTrophy { pilot_id: 1, graft_id: "razormaw_jaw_pauldron".into() }).unwrap();
    assert_eq!(s.appearance.visual_attachments.len(), attached + 1);
    assert!(apply_command(&mut s, &c, Command::AttachTrophy { pilot_id: 1, graft_id: "razormaw_jaw_pauldron".into() }).is_err());
    assert!(apply_command(&mut s, &c, Command::AttachTrophy { pilot_id: 1, graft_id: "apex_plasma_crown".into() }).is_err(), "not unlocked");
    apply_command(&mut s, &c, Command::ApplyEvolution { pilot_id: 0, tier_id: "overcharged".into() }).unwrap();
    assert!(apply_command(&mut s, &c, Command::ApplyEvolution { pilot_id: 0, tier_id: "apex_crown".into() }).is_err(), "one free tier per pilot");
    assert!(apply_command(&mut s, &c, Command::ApplyEvolution { pilot_id: 1, tier_id: "overcharged".into() }).is_err(), "already applied");
    apply_command(&mut s, &c, Command::ApplyEvolution { pilot_id: 1, tier_id: "battle_scarred".into() }).unwrap();
    assert_eq!(s.appearance.evolution_tiers, vec!["overcharged".to_string(), "battle_scarred".to_string()]);
}

#[test]
fn ablative_plating_and_emergency_ejectors() {
    let c = content();
    let mut s = game(&c, 4, 1);
    relic(&mut s, &c, "ablative_plating");
    relic(&mut s, &c, "emergency_ejectors");
    win_wave(&mut s, &c);
    draft_all(&mut s, &c);
    assert_eq!(s.titan.shield, 4 + 2 * 4, "wave starts with 4 + 2P shield");
    clear_hands(&mut s);
    s.titan.shield = 99;
    s.titan.hull = 20;
    let ev = resolve(&mut s, &c);
    assert!(has(&ev, |e| matches!(e, EventKind::RelicTriggered { .. })));
    advance(&mut s, &c);
    assert!(s.pilots.iter().all(|p| p.energy == 2 + 1 + 1 && p.hand.len() == 4 + 2), "ejectors (+1E, +2 draw) plus perfect block (+1E)");
    clear_hands(&mut s);
    s.titan.shield = 99;
    resolve(&mut s, &c);
    advance(&mut s, &c);
    assert!(s.pilots.iter().all(|p| p.hand.len() == 4), "once per wave");
}

// ---------------------------------------------------------------- scaling

#[test]
fn two_to_six_player_scaling_matches_the_balance_table() {
    let c = content();
    // (players, draw, energy, redline, hull, razormaw core, jaws hp, bite dmg)
    let table = [(2, 5, 3, 6, 28, 34, 14, 7), (3, 5, 3, 6, 36, 49, 20, 10), (4, 4, 2, 8, 40, 49, 20, 10), (5, 4, 2, 8, 48, 60, 25, 12), (6, 4, 2, 8, 56, 70, 29, 14)];
    for (n, draw, energy, redline, hull, core, jaws, bite) in table {
        let s = game(&c, n, 11);
        assert_eq!(s.pilots.len(), n);
        for p in &s.pilots {
            assert_eq!(p.hand.len(), draw, "{n}P hand");
            assert_eq!(p.energy, energy, "{n}P energy");
            assert_eq!(p.deck.len(), 8);
            assert_eq!(p.hand.len() + p.draw_pile.len(), 8);
        }
        assert_eq!(s.titan.redline_threshold, redline);
        assert_eq!((s.titan.hull, s.titan.max_hull), (hull, hull));
        assert_eq!(kaiju(&s).core_hp, core, "{n}P core = round(34 * scale)");
        assert_eq!(kaiju(&s).parts[0].max_hp, jaws, "{n}P jaws = round(14 * scale)");
        assert_eq!(intent_damage(&s, &c, 0), bite, "{n}P bite = round(7 * scale)");
    }
    // Lobby limits.
    let mut s = lobby(&c, 6, 1);
    assert_eq!(apply_command(&mut s, &c, Command::AddPilot { name: "x".into() }), Err(EngineError::LobbyFull));
    let mut s = lobby(&c, 1, 1);
    assert_eq!(apply_command(&mut s, &c, Command::StartRun), Err(EngineError::CrewNotReady));
    let mut s = lobby(&c, 2, 1);
    assert_eq!(apply_command(&mut s, &c, Command::ClaimStation { pilot_id: 1, station: "blade_arm".into() }), Err(EngineError::StationTaken));
}

// ---------------------------------------------------------------- views & cues

#[test]
fn views_precalculate_redline_and_player_count_values() {
    let c = content();
    let mut s = game(&c, 5, 1);
    clear_hands(&mut s);
    give(&mut s, &c, 0, "plasma_slash");
    give(&mut s, &c, 2, "nano_weld");
    let v = view::pilot_view(&s, &c, 0).unwrap();
    assert_eq!(v.hand[0].view.icons[0].value, 3);
    assert!(!v.hand[0].view.icons[0].boosted);
    s.titan.heat = 8;
    let v = view::pilot_view(&s, &c, 0).unwrap();
    assert_eq!(v.hand[0].view.icons[0].value, 5);
    assert!(v.hand[0].view.icons[0].boosted);
    let v = view::pilot_view(&s, &c, 2).unwrap();
    assert_eq!(v.hand[0].view.icons[0].value, 2 + 5, "Nano-Weld shows 2 + P");
    let tv = view::tv_view(&s, &c);
    assert_eq!(tv.kaiju.as_ref().unwrap().parts.len(), 2);
    assert!(tv.in_redline);
    assert!(serde_json::to_string(&tv).unwrap().contains("\"phase\":\"combat_turn\""));
}

#[test]
fn combat_events_carry_cinematic_cues_within_range() {
    let c = content();
    let (_, _, ev) = autoplay(&c, 4, 77);
    let mut cued = 0;
    for e in &ev {
        let needs = matches!(e.kind, EventKind::CardPlayed { .. } | EventKind::DamageDealt { .. } | EventKind::PartBroken { .. } | EventKind::EnemyAttack { .. } | EventKind::PerfectBlock { .. } | EventKind::SyncTriggered { .. });
        if needs {
            let cue = e.cue.expect("combat event must carry a cue");
            assert!(cue.hitstop_ms <= 160);
            assert!((0.0..=1.0).contains(&cue.camera_shake));
            assert!(cue.time_scale_burst > 0.0);
            cued += 1;
        }
    }
    assert!(cued > 50);
    let json = serde_json::to_string(&ev[..]).unwrap();
    assert!(json.contains("\"vfx\":\"slash_arc\"") || json.contains("\"vfx\":\"shockwave\""));
    assert!(json.contains("\"camera_preset\":"));
    let back: Vec<GameEvent> = serde_json::from_str(&json).unwrap();
    assert_eq!(back.len(), ev.len());
}
