//! Plays one full run with bots and extracts challenge + fun telemetry from the event stream.

use kaiju_engine::event::RelicSource;
use kaiju_engine::{apply_command, Command, ContentRegistry, EventKind, GameEvent, GameState, Phase, SyncReason};

use crate::bots::{choose_draft, choose_hangar, choose_play, mix, BotRng, Persona};

#[derive(Debug, Clone, Default)]
pub struct CardStat {
    pub plays: u32,
    pub dead: u32,
    pub offered: u32,
    pub picked: u32,
    /// Runs in which at least one pilot had drafted this card.
    pub runs_with: u32,
    pub wins_with: u32,
}

#[derive(Debug, Clone)]
pub struct RunStats {
    pub victory: bool,
    pub waves_cleared: u8,
    pub wave_turns: [u32; 3],
    pub total_turns: u32,
    pub hull_pct: i32,
    pub part_breaks: u32,
    pub interrupts: u32,
    pub interrupt_turns: u32,
    pub attack_turns: u32,
    pub redline_dance_turns: u32,
    pub blowback_turns: u32,
    pub perfect_blocks: u32,
    pub card_plays: u32,
    pub synergy_plays: u32,
    pub sync_finishers: u32,
    pub flicks: u32,
    pub relics: u32,
    pub stations: Vec<u8>,
    pub cards: Vec<CardStat>,
}

pub fn run_seed(master: u64, players: usize, persona: Persona, index: u64) -> u64 {
    mix(mix(mix(master, players as u64), persona as u64 + 101), index)
}

struct Tracker {
    st: RunStats,
    turn_redline_attack: bool,
    turn_blowback: bool,
    turn_interrupt: bool,
    turn_attacked: bool,
}

impl Tracker {
    fn eat(&mut self, events: &[GameEvent]) {
        for e in events {
            match &e.kind {
                EventKind::CardPlayed { card, redline, .. } => {
                    self.st.card_plays += 1;
                    self.st.cards[*card as usize].plays += 1;
                    self.turn_redline_attack |= *redline;
                }
                EventKind::HandDiscarded { unplayed, .. } => {
                    for c in unplayed {
                        self.st.cards[*c as usize].dead += 1;
                    }
                }
                EventKind::SyncChanged { reason, .. } => {
                    if matches!(reason, SyncReason::AllyLockOn | SyncReason::AllyTopple | SyncReason::FlickedCard | SyncReason::GiftedEnergy | SyncReason::Callout) {
                        self.st.synergy_plays += 1;
                    }
                }
                EventKind::SyncTriggered { .. } => self.st.sync_finishers += 1,
                EventKind::CardFlicked { .. } => self.st.flicks += 1,
                EventKind::PartBroken { canceled_damage, .. } => {
                    self.st.part_breaks += 1;
                    if *canceled_damage > 0 {
                        self.st.interrupts += 1;
                        self.turn_interrupt = true;
                    }
                }
                EventKind::RedlineBlowback { .. } => self.turn_blowback = true,
                EventKind::EnemyAttack { .. } => self.turn_attacked = true,
                EventKind::PerfectBlock { .. } => self.st.perfect_blocks += 1,
                EventKind::RelicGained { source, .. } => {
                    let _: &RelicSource = source;
                    self.st.relics += 1;
                }
                EventKind::WaveCleared { wave, turns } => {
                    self.st.waves_cleared = wave + 1;
                    self.st.wave_turns[*wave as usize] = *turns;
                    self.close_turn();
                }
                EventKind::TurnStarted { .. } => self.close_turn(),
                EventKind::TurnResolving { .. } => {}
                EventKind::RunEnded { victory, total_turns, hull } => {
                    self.st.victory = *victory;
                    self.st.total_turns = *total_turns;
                    self.st.hull_pct = *hull;
                    self.close_turn();
                }
                _ => {}
            }
        }
    }
    fn close_turn(&mut self) {
        if self.turn_attacked || self.turn_interrupt {
            self.st.attack_turns += 1;
        }
        if self.turn_interrupt {
            self.st.interrupt_turns += 1;
        }
        if self.turn_blowback {
            self.st.blowback_turns += 1;
        } else if self.turn_redline_attack {
            self.st.redline_dance_turns += 1;
        }
        self.turn_redline_attack = false;
        self.turn_blowback = false;
        self.turn_interrupt = false;
        self.turn_attacked = false;
    }
}

/// Play one run to completion. Returns stats and (optionally) the command log for replays.
pub fn run_game(c: &ContentRegistry, players: usize, persona: Persona, seed: u64, record: bool) -> (RunStats, Vec<Command>) {
    let mut rng = BotRng(mix(seed, 0xB07));
    let mut s = GameState::new(seed, c);
    let mut log = Vec::new();
    let mut tr = Tracker {
        st: RunStats {
            victory: false,
            waves_cleared: 0,
            wave_turns: [0; 3],
            total_turns: 0,
            hull_pct: 0,
            part_breaks: 0,
            interrupts: 0,
            interrupt_turns: 0,
            attack_turns: 0,
            redline_dance_turns: 0,
            blowback_turns: 0,
            perfect_blocks: 0,
            card_plays: 0,
            synergy_plays: 0,
            sync_finishers: 0,
            flicks: 0,
            relics: 0,
            stations: Vec::new(),
            cards: vec![CardStat::default(); c.cards.len()],
        },
        turn_redline_attack: false,
        turn_blowback: false,
        turn_interrupt: false,
        turn_attacked: false,
    };
    let mut go = |s: &mut GameState, cmd: Command, tr: &mut Tracker| -> bool {
        match apply_command(s, c, cmd.clone()) {
            Ok(ev) => {
                tr.eat(&ev);
                if record {
                    log.push(cmd);
                }
                true
            }
            Err(_) => false,
        }
    };

    // Random distinct stations for this crew.
    let mut stations: Vec<u8> = (0..c.stations.len() as u8).collect();
    for i in (1..stations.len()).rev() {
        stations.swap(i, rng.below(i + 1));
    }
    stations.truncate(players);
    stations.sort_unstable();
    tr.st.stations = stations.clone();
    for (i, st) in stations.iter().enumerate() {
        go(&mut s, Command::AddPilot { name: format!("BOT-{}", i + 1) }, &mut tr);
        go(&mut s, Command::ClaimStation { pilot_id: i as u8, station: c.stations[*st as usize].id.clone() }, &mut tr);
    }
    go(&mut s, Command::StartRun, &mut tr);

    let mut guard = 0u32;
    while !s.is_over() && guard < 20_000 {
        guard += 1;
        match s.phase {
            Phase::CombatTurn => {
                let forget_sync = persona == Persona::ChaoticParty && rng.chance(0.2);
                let start = rng.below(players);
                let mut passes = 0;
                let mut seat = start;
                let mut plays_this_turn = 0;
                // Two passes: go loud first, then cool down / shore up before the turn ends.
                let mut cooling = false;
                loop {
                    if passes >= players {
                        if cooling {
                            break;
                        }
                        cooling = true;
                        passes = 0;
                    }
                    if s.phase != Phase::CombatTurn || plays_this_turn >= 120 {
                        break;
                    }
                    if s.titan.sync_ready && !forget_sync {
                        for p in 0..players {
                            go(&mut s, Command::TriggerSync { pilot_id: p as u8 }, &mut tr);
                        }
                        if s.phase != Phase::CombatTurn {
                            break;
                        }
                    }
                    let played = match choose_play(&s, c, persona, seat as u8, cooling, &mut rng) {
                        Some(cmd) => go(&mut s, cmd, &mut tr),
                        None => false,
                    };
                    if played {
                        passes = 0;
                        plays_this_turn += 1;
                    } else {
                        passes += 1;
                    }
                    seat = (seat + 1) % players;
                }
                if s.phase == Phase::CombatTurn {
                    go(&mut s, Command::ResolveTurn, &mut tr);
                }
            }
            Phase::TurnClimax => {
                go(&mut s, Command::AdvanceTurn, &mut tr);
            }
            Phase::CardDraft => {
                for p in 0..players {
                    let offers = s.draft.offers[p].clone();
                    for o in &offers {
                        tr.st.cards[*o as usize].offered += 1;
                    }
                    let choice = choose_draft(&s, c, persona, p, &offers, &mut rng);
                    if let Some(o) = offers.get(choice) {
                        tr.st.cards[*o as usize].picked += 1;
                    }
                    go(&mut s, Command::DraftPick { pilot_id: p as u8, choice }, &mut tr);
                }
            }
            Phase::RelicVote => {
                for p in 0..players {
                    let choice = rng.below(s.relic_vote.offers.len().max(1));
                    go(&mut s, Command::RelicVote { pilot_id: p as u8, choice }, &mut tr);
                }
            }
            Phase::Hangar => {
                // Cosmetics first: evolutions and trophies are free.
                for p in 0..players {
                    let tier = c.cosmetics.evolution_tiers.iter().find(|e| !s.appearance.evolution_tiers.contains(&e.id)).map(|e| e.id.clone());
                    if let Some(tier_id) = tier {
                        go(&mut s, Command::ApplyEvolution { pilot_id: p as u8, tier_id }, &mut tr);
                    }
                }
                for graft_id in s.appearance.unlocked_trophies.clone() {
                    go(&mut s, Command::AttachTrophy { pilot_id: 0, graft_id }, &mut tr);
                }
                for p in 0..players {
                    let choice = choose_hangar(&s, c, persona, p, &mut rng);
                    go(&mut s, Command::HangarChoice { pilot_id: p as u8, choice }, &mut tr);
                }
                for p in 0..players {
                    go(&mut s, Command::EndTurnReady { pilot_id: p as u8 }, &mut tr);
                }
            }
            Phase::Lobby | Phase::Victory | Phase::Defeat => break,
        }
    }
    tr.st.hull_pct = if s.titan.max_hull > 0 { s.titan.hull * 100 / s.titan.max_hull } else { 0 };
    tr.st.total_turns = s.total_turns;
    if !tr.st.victory {
        tr.st.wave_turns[s.wave.min(2)] = s.wave_turn;
    }
    // Which draft cards did this crew end up owning?
    let mut owned = vec![false; c.cards.len()];
    for p in &s.pilots {
        for d in &p.deck {
            owned[d.card as usize] = true;
        }
    }
    for (i, o) in owned.iter().enumerate() {
        if *o {
            tr.st.cards[i].runs_with = 1;
            tr.st.cards[i].wins_with = tr.st.victory as u32;
        }
    }
    (tr.st, log)
}
