#![allow(clippy::unwrap_used)]
//! The War Room, the sectors, the strains and the doom meter.
mod common;

use common::*;
use kaiju_engine::campaign::{Breach, Deployment, Prep, DROPS, FINALE, MAX_BREACHES};
use kaiju_engine::view::{pilot_view, tv_view};
use kaiju_engine::SectorId::*;
use kaiju_engine::Symbol::{Charge, Shield, Strike, Thrust};
use kaiju_engine::*;

const ALL: [&str; 6] = ["blade_arm", "aegis", "reactor", "artillery", "bridge", "thrusters"];

/// A live run at its first War Room.
fn night(c: &ContentRegistry, crew: &[&str], seed: u64) -> GameState {
    let mut s = GameState::new(seed, c);
    for (i, st) in crew.iter().enumerate() {
        act(&mut s, c, Command::AddPilot { name: format!("P{i}") });
        act(&mut s, c, Command::ClaimStation { pilot_id: i as u8, station: st.to_string() });
    }
    act(&mut s, c, Command::SetBriefing { enabled: false });
    act(&mut s, c, Command::StartRun);
    assert_eq!(s.phase, Phase::WarRoom);
    s
}

fn war(s: &GameState) -> &WarRoomState {
    s.war.as_ref().unwrap()
}

/// Exactly these breaches on the map: (sector, Kaiju, strain, at risk).
fn map(s: &mut GameState, breaches: &[(SectorId, u8, Option<BreachStrain>, bool)]) {
    let w = s.war.as_mut().unwrap();
    for x in &mut w.sectors {
        x.breach = None;
        if x.status == SectorStatus::Breach {
            x.status = SectorStatus::Online;
        }
    }
    for (id, kaiju, strain, blackout_risk) in breaches {
        let x = w.sector_mut(*id);
        x.status = SectorStatus::Breach;
        x.breach = Some(Breach { kaiju: *kaiju, strain: *strain, blackout_risk: *blackout_risk });
    }
}

/// Everybody through their upgrades.
fn prep(s: &mut GameState, c: &ContentRegistry) {
    for p in 0..s.pilots.len() as u8 {
        if s.phase == Phase::WarRoom && !prep_done(s, p.into()) {
            match war(s).prep {
                Prep::Relic => drop(act(s, c, Command::RelicVote { pilot_id: p, choice: 0 })),
                Prep::Draft => drop(act(s, c, Command::DraftPick { pilot_id: p, choice: 0 })),
                Prep::DraftPrototype => {
                    act(s, c, Command::DraftPick { pilot_id: p, choice: 0 });
                    act(s, c, Command::PrototypeVote { pilot_id: p, to: 1 });
                }
                Prep::None => {}
            }
        }
    }
}

fn go(s: &mut GameState, c: &ContentRegistry, to: SectorId) {
    prep(s, c);
    for p in 0..s.pilots.len() as u8 {
        act(s, c, Command::SectorVote { pilot_id: p, sector: to });
    }
    act(s, c, Command::Deploy);
}

/// Win the battle that is on, up to the next War Room (or the end of the run).
fn win(s: &mut GameState, c: &ContentRegistry) {
    if s.phase == Phase::WarRoom {
        act(s, c, Command::AdvanceTurn);
    }
    let mut guard = 0;
    while !s.won && s.phase != Phase::WarRoom {
        guard += 1;
        assert!(guard < 60, "stuck in {:?}", s.phase);
        if matches!(s.phase, Phase::ReconHold | Phase::BattleIntro) { land(s, c) } else { win_turn(s, c) }
    }
}

/// Dropped at `sector` against `kaiju`, first turn on screen.
fn fight(c: &ContentRegistry, crew: &[&str], sector: SectorId, kaiju: u8, strain: Option<BreachStrain>) -> GameState {
    let mut s = night(c, crew, 5);
    map(&mut s, &[(sector, kaiju, strain, false)]);
    go(&mut s, c, sector);
    act(&mut s, c, Command::AdvanceTurn);
    land(&mut s, c);
    s
}

#[test]
fn the_first_night_opens_on_two_breaches_and_the_bigger_one_takes_the_richer_sector() {
    let c = content();
    for seed in 0..40 {
        let s = night(&c, &ALL[..3], seed);
        let w = war(&s);
        let mut b: Vec<_> = w.sectors.iter().filter_map(|x| x.breach.map(|b| (b.kaiju, c.campaign.sector(x.id).value, b.strain))).collect();
        b.sort_by_key(|x| x.0);
        assert_eq!((w.drop, w.doom, w.prep), (1, 0, Prep::None));
        assert_eq!(b.iter().map(|x| (x.0, x.2)).collect::<Vec<_>>(), [(0, None), (1, None)]);
        assert!(b[1].1 > b[0].1);
    }
}

#[test]
fn ignoring_mutates_then_blacks_out_and_the_pylon_holds() {
    let c = content();
    let mut s = night(&c, &ALL[..2], 3);
    map(&mut s, &[(PowerGrid, 0, None, false), (NavalDrydock, 1, None, false)]);
    go(&mut s, &c, PowerGrid);
    win(&mut s, &c);
    let w = war(&s);
    let b = w.sector(NavalDrydock).breach.unwrap();
    assert!(b.strain.is_some() && b.blackout_risk);
    assert_eq!((w.drop, w.doom, w.precharged_drops, w.prep), (2, 1, 1, Prep::Draft));
    assert_ne!(w.sector(PowerGrid).status, SectorStatus::Blackout);
    let live = w.targets().len();
    assert_eq!(live, 3);
    // Skipped again, with the pylon up: it holds, and costs only the ordinary pip.
    let other = *w.targets().iter().find(|id| !matches!(id, NavalDrydock | RiftBarrier)).unwrap();
    prep(&mut s, &c);
    act(&mut s, &c, Command::MapAction { pilot_id: 1, sector: Some(NavalDrydock) });
    go(&mut s, &c, other);
    assert_eq!(war(&s).deployment.unwrap().shielded, Some(NavalDrydock));
    win(&mut s, &c);
    assert!(war(&s).report.contains(&WarBeat::Held { sector: NavalDrydock }));
    assert_eq!((war(&s).doom, war(&s).sector(NavalDrydock).status), (2, SectorStatus::Breach));
    // And without it the sector is gone, for two pips.
    let other = *war(&s).targets().iter().find(|id| !matches!(id, NavalDrydock | RiftBarrier)).unwrap();
    let mut only = s.clone();
    map(&mut only, &[(NavalDrydock, 1, Some(BreachStrain::Emp), true), (other, 2, None, false)]);
    go(&mut only, &c, other);
    win(&mut only, &c);
    assert_eq!((war(&only).doom, war(&only).sector(NavalDrydock).status), (4, SectorStatus::Blackout));
    assert!(war(&only).sector(NavalDrydock).breach.is_none());
}

#[test]
fn doom_thresholds_surge_then_attack_the_base_once_then_end_it() {
    let c = content();
    let mut s = night(&c, &ALL[..2], 8);
    s.war.as_mut().unwrap().doom = 2;
    map(&mut s, &[(PowerGrid, 0, None, false), (CommsArray, 1, None, false)]);
    go(&mut s, &c, PowerGrid);
    win(&mut s, &c);
    assert!(war(&s).surge && war(&s).report.contains(&WarBeat::Surge));
    assert!(war(&s).sectors.iter().filter_map(|x| x.breach).all(|b| b.strain.is_some()), "everything new arrives mutated");
    // One more pip: the base.
    map(&mut s, &[(PowerGrid, 0, None, false), (CommsArray, 1, None, false)]);
    go(&mut s, &c, PowerGrid);
    win(&mut s, &c);
    let d = war(&s).deployment.unwrap();
    assert_eq!((d.kind, d.sector, war(&s).doom, war(&s).drop), (DropKind::BaseDefense, None, 4, 3));
    assert!(d.strain.is_some());
    assert_eq!(apply_command(&mut s, &c, Command::SectorVote { pilot_id: 0, sector: CommsArray }), Err(EngineError::WrongPhase(Phase::WarRoom)));
    win(&mut s, &c);
    // Pushed back, and the relic of that hangar is still owed.
    assert_eq!((war(&s).doom, war(&s).drop, war(&s).prep, war(&s).deployment), (2, 3, Prep::Relic, None));
    s.war.as_mut().unwrap().doom = 5;
    map(&mut s, &[(PowerGrid, 0, None, false), (CommsArray, 2, Some(BreachStrain::Magma), true), (NavalDrydock, 1, Some(BreachStrain::Cryo), false)]);
    go(&mut s, &c, PowerGrid);
    win(&mut s, &c);
    let d = war(&s).deployment.unwrap();
    assert_eq!((d.kind, d.emergency, d.strain, war(&s).doom, war(&s).drop), (DropKind::Apex, true, Some(BreachStrain::Magma), 6, FINALE));
    win(&mut s, &c);
    assert!(s.won);
}

#[test]
fn a_saved_rift_comes_before_the_new_doom() {
    let c = content();
    let mut s = night(&c, &["blade_arm", "reactor"], 8);
    s.war.as_mut().unwrap().doom = 5;
    s.war.as_mut().unwrap().base_defended = true;
    map(&mut s, &[(RiftBarrier, 0, None, false), (CommsArray, 1, None, false)]);
    act(&mut s, &c, Command::MapAction { pilot_id: 1, sector: None });
    go(&mut s, &c, RiftBarrier);
    win(&mut s, &c);
    assert_eq!((war(&s).doom, war(&s).drop), (3, 2), "5 - 3 overclocked + 1");
    assert_eq!(apply_command(&mut s, &c, Command::MapAction { pilot_id: 1, sector: None }), Err(EngineError::MapActionUnavailable));
}

#[test]
fn the_apex_inherits_only_from_mutants_and_moves_to_the_harbor() {
    let c = content();
    for (left, rift_dark, strain) in [(None, false, None), (Some(BreachStrain::Emp), true, Some(BreachStrain::Emp))] {
        let mut s = night(&c, &ALL[..2], 9);
        let w = s.war.as_mut().unwrap();
        w.drop = DROPS;
        w.base_defended = true;
        if rift_dark {
            w.sector_mut(RiftBarrier).status = SectorStatus::Blackout;
        }
        map(&mut s, &[(PowerGrid, 0, None, false), (CommsArray, 2, left, false)]);
        go(&mut s, &c, PowerGrid);
        win(&mut s, &c);
        assert_eq!((war(&s).drop, war(&s).prep, war(&s).targets()), (FINALE, Prep::DraftPrototype, vec![RiftBarrier]));
        let v = tv_view(&s, &c).war.unwrap();
        assert_eq!(v.sectors[4].name, if rift_dark { "SHATTERDOME HARBOR" } else { "RIFT BARRIER" });
        go(&mut s, &c, RiftBarrier);
        let d = war(&s).deployment.unwrap();
        assert_eq!((d.kind, d.kaiju, d.strain, d.sector), (DropKind::Apex, 4, strain, (!rift_dark).then_some(RiftBarrier)));
        // The prototype went where the crew sent it.
        assert_eq!(s.pilots[1].deck.len(), 12);
        assert_eq!(s.pilots[0].deck.len(), 11);
        win(&mut s, &c);
        assert!(s.won);
    }
}

#[test]
fn upgrades_replace_a_weak_card_and_come_before_the_vote() {
    let c = content();
    let mut s = night(&c, &ALL[..2], 4);
    let to = war(&s).targets()[0];
    go(&mut s, &c, to);
    win(&mut s, &c);
    let to = war(&s).targets()[0];
    assert_eq!(apply_command(&mut s, &c, Command::SectorVote { pilot_id: 0, sector: to }), Err(EngineError::UpgradeFirst));
    let shown = pilot_view(&s, &c, 0).unwrap().draft_replaces[0].clone().unwrap();
    let ev = act(&mut s, &c, Command::DraftPick { pilot_id: 0, choice: 0 });
    assert!(matches!(ev[0], EventKind::CardDrafted { replaced: Some(old), .. } if old == shown.card));
    assert_eq!(s.pilots[0].deck.len(), 11);
    for sym in Symbol::BASE {
        assert!(s.pilots[0].deck.iter().any(|k| c.card(*k).symbols.contains(&sym)));
    }
    // No waiting for the other one, and the vote may still change.
    act(&mut s, &c, Command::SectorVote { pilot_id: 0, sector: to });
    let other = war(&s).targets()[1];
    act(&mut s, &c, Command::SectorVote { pilot_id: 0, sector: other });
    act(&mut s, &c, Command::Deploy);
    assert_eq!(war(&s).deployment.unwrap().sector, Some(other));
    assert!(s.pilots[1].deck.len() == 11 && s.draft.picks[1].is_some(), "whoever was idle got a random card");
}

#[test]
fn the_verdict_says_how_the_vote_went_and_what_is_in_play() {
    let c = content();
    let vote = |votes: &[Option<SectorId>]| {
        let mut s = night(&c, &ALL[..votes.len()], 3);
        map(&mut s, &[(PowerGrid, 0, None, false), (NavalDrydock, 1, None, false)]);
        for (i, v) in votes.iter().enumerate() {
            if let Some(sector) = *v {
                act(&mut s, &c, Command::SectorVote { pilot_id: i as u8, sector });
            }
        }
        assert!(kaiju_engine::view::tv_view(&s, &c).war.unwrap().verdict.is_none(), "not before the vote closes");
        act(&mut s, &c, Command::MapAction { pilot_id: 0, sector: None });
        act(&mut s, &c, Command::Deploy);
        let v = kaiju_engine::view::tv_view(&s, &c).war.unwrap().verdict.unwrap();
        act(&mut s, &c, Command::AdvanceTurn);
        assert!(kaiju_engine::view::tv_view(&s, &c).war.unwrap().verdict.is_none(), "gone with the drop");
        v
    };
    let (a, b) = (Some(PowerGrid), Some(NavalDrydock));
    let v = vote(&[a, a, a]);
    assert_eq!((v.winning_sector, v.vote_summary.as_str()), (a, "UNANIMOUS"));
    assert_eq!(v.triggered_map_actions.iter().map(|x| x.pilot).collect::<Vec<_>>(), [0]);
    assert_eq!(vote(&[a, b, a, a, a]).vote_summary, "4\u{2013}1 MAJORITY");
    assert_eq!(vote(&[b, b, None]).vote_summary, "2\u{2013}0 MAJORITY");
    assert_eq!(vote(&[a, b]).vote_summary, "TIE-BREAK LOCK");
    assert_eq!(vote(&[None, None]).vote_summary, "COMMAND DECISION");
}

#[test]
fn a_tie_is_drawn_from_the_tied_sectors() {
    let c = content();
    let mut seen = std::collections::BTreeSet::new();
    for seed in 0..20 {
        let mut s = night(&c, &ALL[..2], seed);
        map(&mut s, &[(PowerGrid, 0, None, false), (CommsArray, 1, None, false), (NavalDrydock, 1, None, false)]);
        act(&mut s, &c, Command::SectorVote { pilot_id: 0, sector: PowerGrid });
        act(&mut s, &c, Command::SectorVote { pilot_id: 1, sector: CommsArray });
        act(&mut s, &c, Command::Deploy);
        assert_eq!(war(&s).tied, [PowerGrid, CommsArray]);
        seen.insert(war(&s).deployment.unwrap().sector.unwrap());
    }
    assert_eq!(seen.len(), 2);
}

// ------------------------------------------------------------------ sectors

#[test]
fn every_sector_bends_the_battle_its_own_way() {
    let c = content();
    // Repair Pier: the first reload is free, even on the last heart.
    let mut s = fight(&c, &ALL[..2], NavalDrydock, 1, None);
    for paid in [0, 1] {
        s.pilots[0].plates = 2 - paid;
        let p = &mut s.pilots[0];
        let mut cards = std::mem::take(&mut p.hand);
        cards.append(&mut p.draw_pile);
        p.discard.extend(cards);
        if paid == 0 {
            act(&mut s, &c, Command::EmergencyReload { pilot_id: 0 });
            assert_eq!(s.pilots[0].plates, 2);
        } else {
            assert!(!can_reload(&s, 0), "the second one is not");
        }
    }
    // High Voltage: two cards.
    assert_eq!(tv_view(&fight(&c, &ALL[..2], PowerGrid, 1, None), &c).pilots[0].special_max, 2);
    // Live Ordnance: a break reaches another target.
    let mut s = fight(&c, &ALL[..2], MunitionsDepot, 1, None);
    s.buckets = vec![bucket(1, BucketKind::Part, Some(0), &[&[Strike]]), bucket(2, BucketKind::Danger, None, &[&[Shield; 3]])];
    let id = give(&mut s, &c, 0, "strike");
    let ev = act(&mut s, &c, Command::PlayCard { pilot_id: 0, card_instance_id: id, target_bucket_id: 1 });
    assert!(ev.contains(&EventKind::SectorFired { sector: MunitionsDepot }));
    assert_eq!(left(&s, 2), 2);
    // Orbital Lock: after turn 2, one slot everywhere.
    let mut s = fight(&c, &ALL[..2], CommsArray, 1, None);
    for turn in 1..=2 {
        s.buckets = vec![bucket(1, BucketKind::Part, Some(0), &[&[Strike; 3]]), bucket(2, BucketKind::Part, Some(1), &[&[Charge], &[Thrust; 2]])];
        let ev = act(&mut s, &c, Command::ResolveTurn);
        assert_eq!(ev.contains(&EventKind::SectorFired { sector: CommsArray }), turn == 2);
        assert_eq!((left(&s, 1), left(&s, 2)), if turn == 2 { (2, 2) } else { (3, 3) });
        act(&mut s, &c, Command::AdvanceTurn);
    }
    // Unstable Breach: four seconds less.
    let s = fight(&c, &ALL[..2], RiftBarrier, 1, None);
    assert_eq!(turn_clock_ms(&s, &c), 24_000);
}

#[test]
fn a_salvo_that_finishes_the_core_still_ends_with_the_cannon() {
    let c = content();
    let mut s = fight(&c, &ALL[..2], CommsArray, 1, None);
    s.wave_turn = 2;
    s.buckets = vec![bucket(1, BucketKind::Core, None, &[&[Strike]]), bucket(2, BucketKind::Danger, None, &[&[Shield; 3]])];
    act(&mut s, &c, Command::ResolveTurn);
    assert_eq!(s.phase, Phase::ChestCannon);
    act(&mut s, &c, Command::FireChestCannon);
    act(&mut s, &c, Command::AdvanceTurn);
    assert_eq!(s.phase, Phase::WaveVictory);
}

#[test]
fn rewards_and_blackouts_follow_the_squad() {
    let c = content();
    let after = |id: SectorId, crew: &[&str], boost: bool| {
        let mut s = night(&c, crew, 6);
        map(&mut s, &[(id, 0, None, false), (if id == CommsArray { PowerGrid } else { CommsArray }, 1, None, false)]);
        if boost {
            act(&mut s, &c, Command::MapAction { pilot_id: 0, sector: None });
        }
        go(&mut s, &c, id);
        act(&mut s, &c, Command::AdvanceTurn);
        land(&mut s, &c);
        for (p, n) in s.pilots.iter_mut().zip([1, 1]) {
            p.plates = n;
        }
        win(&mut s, &c);
        s
    };
    assert_eq!(plates(&after(NavalDrydock, &["reactor", "aegis"], false)), [3, 3]);
    assert_eq!(plates(&after(PowerGrid, &["reactor", "aegis"], false)), [2, 2]);
    assert_eq!(after(CommsArray, &["reactor", "aegis"], false).draft.offers[0].len(), 4);
    assert_eq!(after(CommsArray, &["reactor", "aegis"], true).draft.offers[0].len(), 5);
    let next = |mut s: GameState| {
        let to = *war(&s).targets().iter().find(|id| **id != PowerGrid).unwrap();
        go(&mut s, &c, to);
        act(&mut s, &c, Command::AdvanceTurn);
        land(&mut s, &c);
        s
    };
    assert!(tv_view(&next(after(PowerGrid, &["reactor", "aegis"], false)), &c).pilots.iter().all(|p| p.special_ready));
    let v = tv_view(&next(after(MunitionsDepot, &["reactor", "aegis"], true)), &c);
    assert_eq!((v.pilots[0].cards_max, v.pilots[0].ammo_bonus, v.pilots[0].ammo_missing), (15, 4, 0));
    // Everything dark at once.
    let mut s = night(&c, &["reactor", "aegis"], 6);
    for id in [NavalDrydock, PowerGrid, MunitionsDepot, CommsArray] {
        s.war.as_mut().unwrap().sector_mut(id).status = SectorStatus::Blackout;
    }
    map(&mut s, &[(RiftBarrier, 1, Some(BreachStrain::Emp), false)]);
    let b = tv_view(&s, &c).war.unwrap().sectors[4].breach.clone().unwrap();
    assert_eq!((b.strain, b.hidden), (None, true), "nobody can read the strain");
    go(&mut s, &c, RiftBarrier);
    act(&mut s, &c, Command::AdvanceTurn);
    land(&mut s, &c);
    let v = tv_view(&s, &c);
    assert_eq!((v.pilots[0].cards_max, v.pilots[0].ammo_missing, v.pilots[0].special_max), (9, 2, 4));
    assert_eq!(v.kaiju.unwrap().strain, Some(BreachStrain::Emp), "in the battle it is plain to see");
    s.pilots[0].plates = 2;
    s.pilots[1].plates = 0;
    win_turn(&mut s, &c);
    win(&mut s, &c);
    assert_eq!(plates(&s)[1], 1);
}

// ------------------------------------------------------------------ strains

#[test]
fn cryo_freezes_one_card_until_a_wild_is_played() {
    let c = content();
    let mut s = fight(&c, &["aegis", "bridge"], PowerGrid, 1, Some(BreachStrain::Cryo));
    for i in 0..2 {
        let ice = s.pilots[i].iced.unwrap();
        assert_eq!(pilot_view(&s, &c, i as u8).unwrap().hand.iter().filter(|h| h.ice_locked).map(|h| h.view.symbols.contains(&Symbol::Wild)).collect::<Vec<_>>(), [false]);
        s.buckets = vec![bucket(1, BucketKind::Part, Some(0), &[&[Symbol::Wild; 12]])];
        assert_eq!(apply_command(&mut s, &c, Command::PlayCard { pilot_id: i as u8, card_instance_id: ice, target_bucket_id: 1 }), Err(EngineError::CardFrozen));
        if i == 0 {
            let id = give(&mut s, &c, 0, "strike");
            act(&mut s, &c, Command::PlayCard { pilot_id: 0, card_instance_id: id, target_bucket_id: 1 });
            assert_eq!(s.pilots[0].iced, Some(ice), "an ordinary card does not break it");
            let id = give(&mut s, &c, 0, "wild");
            act(&mut s, &c, Command::PlayCard { pilot_id: 0, card_instance_id: id, target_bucket_id: 1 });
        } else {
            // The Bridge's first card of the turn counts as one.
            let id = give(&mut s, &c, 1, "strike");
            act(&mut s, &c, Command::PlayCard { pilot_id: 1, card_instance_id: id, target_bucket_id: 1 });
        }
        assert_eq!(s.pilots[i].iced, None);
        act(&mut s, &c, Command::PlayCard { pilot_id: i as u8, card_instance_id: ice, target_bucket_id: 1 });
    }
}

#[test]
fn a_pilot_is_never_left_with_only_a_frozen_card() {
    let c = content();
    let mut s = fight(&c, &["aegis", "reactor"], PowerGrid, 1, Some(BreachStrain::Cryo));
    s.buckets = vec![bucket(1, BucketKind::Part, Some(0), &[&[Symbol::Wild; 12]])];
    s.pilots[0].draw_pile.clear();
    let ice = s.pilots[0].iced.unwrap();
    for h in s.pilots[0].hand.clone().iter().filter(|h| h.id != ice) {
        assert!(s.pilots[0].iced.is_some());
        act(&mut s, &c, Command::PlayCard { pilot_id: 0, card_instance_id: h.id, target_bucket_id: 1 });
    }
    assert_eq!((s.pilots[0].iced, s.pilots[0].hand.len()), (None, 1));
}

#[test]
fn magma_burns_ammo_with_the_heart() {
    let c = content();
    let mut s = fight(&c, &["aegis", "reactor"], PowerGrid, 1, Some(BreachStrain::Magma));
    s.buckets = vec![bucket(1, BucketKind::Danger, None, &[&[Shield; 3]])];
    let before = tv_view(&s, &c).pilots[0].cards_left;
    let ev = act(&mut s, &c, Command::ResolveTurn);
    assert!(ev.contains(&EventKind::AmmoScorched { pilot: 0, count: 2 }));
    assert_eq!((plates(&s), tv_view(&s, &c).pilots[0].cards_left), (vec![2, 3], before - 2));
}

#[test]
fn emp_changes_the_open_icons_and_keeps_the_filled_ones() {
    let c = content();
    let mut s = fight(&c, &["aegis", "reactor"], PowerGrid, 1, Some(BreachStrain::Emp));
    let part = s.buckets.iter().position(|b| b.kind == BucketKind::Part).unwrap();
    s.buckets[part].stages[0].slots[0].fill = Some(Fill { pilot: Some(0), spilled: false, via: FillVia::Card });
    let kept = s.buckets[part].stages[0].slots[0];
    let id = s.buckets[part].id;
    let mut changed = false;
    for _ in 0..3 {
        let old = s.bucket(id).unwrap().clone();
        act(&mut s, &c, Command::ResolveTurn);
        s.pilots[0].plates = 3;
        s.pilots[1].plates = 3;
        let ev = act(&mut s, &c, Command::AdvanceTurn);
        assert!(ev.iter().any(|e| matches!(e, EventKind::IconsScrambled { buckets } if buckets.contains(&id))));
        assert_eq!(s.bucket(id).unwrap().stages[0].slots[0], kept);
        changed |= s.bucket(id).unwrap() != &old;
    }
    assert!(changed);
}

#[test]
fn armored_adds_a_padlock_and_the_salvo_takes_one_off() {
    let c = content();
    let locks = |s: &GameState, k: BucketKind| s.buckets.iter().filter(|b| b.kind == k).map(|b| b.stages.len()).max().unwrap();
    assert_eq!(locks(&fight(&c, &ALL[..2], PowerGrid, 1, Some(BreachStrain::Armored)), BucketKind::Part), 2);
    assert_eq!(locks(&fight(&c, &ALL[..2], PowerGrid, 2, Some(BreachStrain::Armored)), BucketKind::Part), 3);
    for (kaiju, strain, spent) in [(1, Some(BreachStrain::Armored), true), (1, None, false)] {
        let mut s = night(&c, &["artillery", "aegis"], 5);
        map(&mut s, &[(PowerGrid, kaiju, strain, false), (CommsArray, 2, None, false)]);
        act(&mut s, &c, Command::MapAction { pilot_id: 0, sector: None });
        go(&mut s, &c, PowerGrid);
        assert_eq!(war(&s).action_used[0], spent, "nothing to shatter: the shot is handed back");
        act(&mut s, &c, Command::AdvanceTurn);
        land(&mut s, &c);
        assert_eq!(locks(&s, BucketKind::Part), 1);
    }
    // From drop 3 on the core is padlocked too.
    let mut s = night(&c, &ALL[..2], 5);
    s.war.as_mut().unwrap().drop = 3;
    map(&mut s, &[(PowerGrid, 0, Some(BreachStrain::Armored), false)]);
    go(&mut s, &c, PowerGrid);
    act(&mut s, &c, Command::AdvanceTurn);
    land(&mut s, &c);
    for b in &mut s.buckets {
        b.stages.iter_mut().flat_map(|x| &mut x.slots).for_each(|x| x.fill = Some(Fill { pilot: None, spilled: false, via: FillVia::Relic }));
    }
    act(&mut s, &c, Command::ResolveTurn);
    act(&mut s, &c, Command::AdvanceTurn);
    assert_eq!(locks(&s, BucketKind::Core), 2);
}

#[test]
fn vanguard_and_intercept_work_at_the_landing() {
    let c = content();
    let mut s = night(&c, &["blade_arm", "thrusters"], 5);
    map(&mut s, &[(PowerGrid, 1, None, false)]);
    for p in 0..2 {
        act(&mut s, &c, Command::MapAction { pilot_id: p, sector: None });
    }
    go(&mut s, &c, PowerGrid);
    act(&mut s, &c, Command::AdvanceTurn);
    land(&mut s, &c);
    assert_eq!(s.buckets.iter().filter(|b| b.kind == BucketKind::Part).map(Bucket::filled).sum::<usize>(), 1);
    assert_eq!(turn_clock_ms(&s, &c), 33_000);
    s.wave_turn = 2;
    assert_eq!(turn_clock_ms(&s, &c), 28_000);
    let d = Deployment { sector: Some(RiftBarrier), ..war(&s).deployment.unwrap() };
    s.war.as_mut().unwrap().deployment = Some(d);
    assert_eq!(turn_clock_ms(&s, &c), 28_000, "no Rift penalty either");
}

#[test]
fn deep_scan_reads_through_the_static_for_one_war_room() {
    let c = content();
    let mut s = night(&c, &["bridge", "aegis"], 5);
    assert!(!map_action_ready(&s, &c, 0), "nothing to scan while the array is up");
    map(&mut s, &[(PowerGrid, 1, Some(BreachStrain::Emp), false), (RiftBarrier, 0, None, false)]);
    s.war.as_mut().unwrap().sector_mut(CommsArray).status = SectorStatus::Blackout;
    act(&mut s, &c, Command::MapAction { pilot_id: 0, sector: None });
    assert_eq!(tv_view(&s, &c).war.unwrap().sectors[1].breach.as_ref().unwrap().strain, Some(BreachStrain::Emp));
    go(&mut s, &c, PowerGrid);
    win(&mut s, &c);
    assert!(tv_view(&s, &c).war.unwrap().radar_static);
}

/// Random nights, random everything: always a legal move, never more than three breaches, replayable.
#[test]
fn random_nights_always_finish_and_replay_identically() {
    let c = squad();
    let mut kinds = [0; 3];
    for seed in 0..120u64 {
        let n = 2 + (seed as usize % 5);
        let crew: Vec<&str> = (0..n).map(|i| ALL[(i + seed as usize) % 6]).collect();
        let mut s = night(&c, &crew, seed);
        let mut log = Vec::new();
        let mut dice = state::Rng::new(seed + 999);
        for step in 0..9000 {
            if s.is_over() {
                break;
            }
            assert!(step < 8999, "seed {seed} never finished");
            let i = dice.below(n);
            let id = i as u8;
            let w = war(&s);
            assert!(w.targets().len() <= MAX_BREACHES && w.doom <= 6);
            assert!(w.drop < FINALE || w.base_defended || w.doom < 4 || w.doom == 6, "the base is always attacked first");
            let cmd = match s.phase {
                Phase::WarRoom if w.deployment.is_some() => {
                    kinds[w.deployment.unwrap().kind as usize] += 1;
                    Command::AdvanceTurn
                }
                Phase::WarRoom => {
                    assert!(!w.targets().is_empty());
                    let drafts = w.prep.drafts() && s.draft.picks[i].is_none();
                    match dice.below(8) {
                        0 => Command::Deploy,
                        1 if map_action_ready(&s, &c, i) => Command::MapAction { pilot_id: id, sector: None },
                        _ if drafts => Command::DraftPick { pilot_id: id, choice: 0 },
                        _ if w.prep == Prep::Relic && s.relic_vote.votes[i].is_none() => Command::RelicVote { pilot_id: id, choice: 0 },
                        _ if w.prep == Prep::DraftPrototype && w.prototype_votes[i].is_none() => Command::PrototypeVote { pilot_id: id, to: 0 },
                        k => Command::SectorVote { pilot_id: id, sector: w.targets()[k % w.targets().len()] },
                    }
                }
                Phase::CombatTurn => {
                    assert!(s.buckets.iter().all(|b| b.start_filled <= b.filled()), "seed {seed}: the health bar never shows more damage than there is");
                    if s.pilots.iter().any(|p| p.active() && !p.hand.is_empty()) && !s.all_clear() {
                        assert!(anyone_can_act(&s, &c), "seed {seed}: cards in hand but no move");
                    }
                    // Keep the squad alive most of the time, so that the later drops are seen too.
                    let done = s.all_clear() || s.orders_locked();
                    if !s.pilots[i].active() && !done {
                        continue;
                    }
                    let options: Vec<Command> = pilot_view(&s, &c, id).unwrap().hand.iter().filter(|h| !h.ice_locked).flat_map(|h| h.targets.iter().map(|b| Command::PlayCard { pilot_id: id, card_instance_id: h.instance, target_bucket_id: *b })).collect();
                    if done {
                        Command::ResolveTurn
                    } else if can_reload(&s, i) {
                        Command::EmergencyReload { pilot_id: id }
                    } else if special_usable(&s, &c, i) {
                        Command::UseSpecial { pilot_id: id, target: None }
                    } else if options.is_empty() {
                        Command::EndTurn { pilot_id: id }
                    } else {
                        options[dice.below(options.len())].clone()
                    }
                }
                Phase::ChestCannon => Command::FireChestCannon,
                _ => Command::AdvanceTurn,
            };
            act(&mut s, &c, cmd.clone());
            log.push(cmd);
        }
        let mut again = night(&c, &crew, seed);
        for cmd in log {
            act(&mut again, &c, cmd);
        }
        assert_eq!(again, s, "seed {seed} replays bit for bit");
    }
    assert!(kinds.iter().all(|k| *k > 0), "every kind of drop was seen: {kinds:?}");
}
