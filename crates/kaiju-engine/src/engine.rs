//! The reducer. Every rule of the game lives here.

use crate::campaign::{BreachStrain, DropKind, Prep, SectorId};
use crate::command::Command;
use crate::content::{CardIdx, ContentRegistry, DefenseVerb, Packs, PassiveKind, RelicEffect, SpecialKind, Symbol};
use crate::error::EngineError;
use crate::event::{EventKind, Filled, GameEvent, Mvp};
use crate::state::*;
use crate::warroom::weakest;

pub(crate) type Res = Result<(), EngineError>;

/// Apply one command. On error the state is untouched.
pub fn apply_command(state: &mut GameState, content: &ContentRegistry, command: Command) -> Result<Vec<GameEvent>, EngineError> {
    let mut next = state.clone();
    let mut e = Eng { s: &mut next, c: content, ev: Vec::new() };
    e.run(command)?;
    let events = e.ev;
    *state = next;
    Ok(events)
}

pub(crate) fn passive(state: &GameState, content: &ContentRegistry, pilot: usize) -> Option<PassiveKind> {
    state.pilots.get(pilot).and_then(|p| p.station).map(|s| content.stations[s as usize].passive)
}

/// Does this pilot's icon count as Wild on that bucket right now?
pub fn wild_on(state: &GameState, content: &ContentRegistry, pilot: usize, kind: BucketKind, icon: Symbol) -> bool {
    match passive(state, content, pilot) {
        Some(PassiveKind::Evader) => icon == Symbol::Thrust && kind == BucketKind::Danger,
        Some(PassiveKind::Tactician) => state.pilots[pilot].wild_ready,
        _ => false,
    }
}

/// Does an unlocked empty slot of this bucket take the icon from this pilot?
pub fn takes(state: &GameState, content: &ContentRegistry, pilot: usize, bucket: &Bucket, icon: Symbol) -> bool {
    bucket.accepts(icon) || (!bucket.is_clear() && wild_on(state, content, pilot, bucket.kind, icon))
}

/// Does any icon on this card fit an open slot of any bucket, played by this pilot?
pub fn can_play(state: &GameState, content: &ContentRegistry, pilot: usize, card: CardIdx) -> bool {
    state.active_buckets().any(|b| content.card(card).symbols.iter().any(|s| takes(state, content, pilot, b, *s)))
}

/// The same for a card in hand, which may be frozen.
pub fn playable(state: &GameState, content: &ContentRegistry, pilot: usize, card: &CardInstance) -> bool {
    state.pilots[pilot].iced != Some(card.id) && can_play(state, content, pilot, card.card)
}

/// This turn's clock: the Kaiju's own, bent by the sector and a map action.
pub fn turn_clock_ms(state: &GameState, content: &ContentRegistry) -> u64 {
    let ms = content.waves[state.wave].clock_ms(state.pilots.len(), &content.balance.timers);
    let Some(d) = state.war.as_ref().and_then(|w| w.deployment) else { return ms };
    let r = &content.campaign.rules;
    match (d.sector == Some(SectorId::RiftBarrier), d.intercept) {
        (true, false) => ms.saturating_sub(r.rift_clock_ms).max(8000),
        (false, true) if state.wave_turn <= 1 => ms + r.intercept_ms,
        _ => ms,
    }
}

/// Paid with the pilot's own armor, never with the last plate.
pub fn can_reload(state: &GameState, pilot: usize) -> bool {
    state.phase == Phase::CombatTurn && state.pilots.get(pilot).is_some_and(|p| p.active() && (p.plates > 1 || p.free_reload || state.mode == Mode::TrainingSim) && p.out_of_cards() && !p.discard.is_empty())
}

fn relic(state: &GameState, content: &ContentRegistry, f: impl Fn(RelicEffect) -> Option<u8>) -> Option<u8> {
    state.relics.iter().find_map(|r| f(content.relics[*r as usize].effect))
}

/// Cards that fill the Special of this crew.
pub fn special_max(state: &GameState, content: &ContentRegistry) -> u8 {
    let max = relic(state, content, |e| if let RelicEffect::SpecialCost { cards } = e { Some(cards) } else { None }).unwrap_or(content.balance.special_max);
    let Some(war) = &state.war else { return max };
    if war.modifier() == Some(SectorId::PowerGrid) {
        max.min(content.campaign.rules.voltage_special)
    } else {
        max + u8::from(war.dark(SectorId::PowerGrid))
    }
}

pub fn special_ready(state: &GameState, content: &ContentRegistry, pilot: usize) -> bool {
    state.pilots.get(pilot).is_some_and(|p| p.station.is_some() && p.special_charge >= special_max(state, content))
}

/// Buckets a Special that hits just one may be aimed at, best first. Empty for the others.
pub fn special_targets(state: &GameState, content: &ContentRegistry, pilot: usize) -> Vec<u32> {
    let Some(st) = state.pilots.get(pilot).and_then(|p| p.station) else { return Vec::new() };
    let open = |b: &Bucket, s: Symbol| b.open_symbols().filter(|x| *x == s).count();
    let mut found: Vec<(usize, u32)> = match content.stations[st as usize].special {
        SpecialKind::Cleave => state.active_buckets().filter(|b| matches!(b.kind, BucketKind::Part | BucketKind::Core)).map(|b| (open(b, Symbol::Strike), b.id)).filter(|x| x.0 > 0).collect(),
        SpecialKind::Breach => {
            let gain = |b: &Bucket| {
                let locked = if b.is_locked() { b.stages.iter().flat_map(|s| &s.slots).filter(|s| s.fill.is_none() && s.symbol == Symbol::Thrust).count() + 1 } else { 0 };
                locked.max(open(b, Symbol::Thrust))
            };
            state.active_buckets().filter(|b| b.kind != BucketKind::Reboot).map(|b| (gain(b), b.id)).filter(|x| x.0 > 0).collect()
        }
        // The attack that needs the most help. Nobody steps in front of a rampage alone.
        SpecialKind::Intercept => state.active_buckets().filter(|b| b.kind == BucketKind::Danger && b.target.is_some()).map(|b| (b.left(), b.id)).collect(),
        _ => Vec::new(),
    };
    found.sort_by_key(|(n, id)| (std::cmp::Reverse(*n), *id));
    found.into_iter().map(|x| x.1).collect()
}

/// Charged *and* it would change something right now.
pub fn special_usable(state: &GameState, content: &ContentRegistry, pilot: usize) -> bool {
    if state.phase != Phase::CombatTurn || !special_ready(state, content, pilot) || !state.pilots[pilot].active() {
        return false;
    }
    let Some(st) = state.pilots[pilot].station else { return false };
    match content.stations[st as usize].special {
        SpecialKind::Cleave | SpecialKind::Breach | SpecialKind::Intercept => !special_targets(state, content, pilot).is_empty(),
        SpecialKind::Overcharge => state.pilots.iter().any(|p| !p.standing() || !p.discard.is_empty()),
        SpecialKind::Barrage => state.active_buckets().any(|b| matches!(b.kind, BucketKind::Part | BucketKind::Core)),
        SpecialKind::Uplink => state.active_buckets().next().is_some(),
    }
}

/// Something useful can be done without paying a plate.
fn free_move(state: &GameState, content: &ContentRegistry) -> bool {
    (0..state.pilots.len()).any(|i| state.pilots[i].active() && (special_usable(state, content, i) || state.pilots[i].hand.iter().any(|h| playable(state, content, i, h))))
}

/// False once the crew can only watch the clock: no playable card, special or reload.
pub fn anyone_can_act(state: &GameState, content: &ContentRegistry) -> bool {
    free_move(state, content) || (0..state.pilots.len()).any(|i| can_reload(state, i))
}

pub(crate) struct Eng<'a> {
    pub(crate) s: &'a mut GameState,
    pub(crate) c: &'a ContentRegistry,
    ev: Vec<GameEvent>,
}

fn tally(symbols: impl Iterator<Item = Symbol>) -> [u32; 4] {
    let mut t = [0; 4];
    for s in symbols {
        if let Some(i) = Symbol::BASE.iter().position(|b| *b == s) {
            t[i] += 1;
        }
    }
    t
}

impl Eng<'_> {
    pub(crate) fn emit(&mut self, kind: EventKind) {
        self.ev.push(GameEvent::plain(kind));
    }

    pub(crate) fn need(&self, phase: Phase) -> Res {
        if self.s.phase == phase { Ok(()) } else { Err(EngineError::WrongPhase(self.s.phase)) }
    }

    pub(crate) fn pilot(&self, id: u8) -> Result<usize, EngineError> {
        if (id as usize) < self.s.pilots.len() { Ok(id as usize) } else { Err(EngineError::UnknownPilot(id)) }
    }

    pub(crate) fn enter(&mut self, phase: Phase) {
        self.s.phase = phase;
        self.emit(EventKind::PhaseChanged { phase });
    }

    fn run(&mut self, command: Command) -> Res {
        match command {
            Command::AddPilot { name } => self.add_pilot(name),
            Command::RemovePilot { pilot_id } => self.remove_pilot(pilot_id),
            Command::ClaimStation { pilot_id, station } => self.claim(pilot_id, &station),
            Command::SelectLoadoutPacks { pilot_id, pack_1, pack_2 } => {
                self.need(Phase::Lobby)?;
                let i = self.pilot(pilot_id)?;
                let st = self.s.pilots[i].station.ok_or(EngineError::CrewNotReady)?;
                self.pack(i, st, (pack_1, pack_2));
                self.emit(EventKind::LoadoutChanged { pilot: pilot_id });
                Ok(())
            }
            Command::SelectLivery { pilot_id, livery_id } => {
                self.need(Phase::Lobby)?;
                let i = self.pilot(pilot_id)?;
                if std::mem::replace(&mut self.s.pilots[i].livery, livery_id) != livery_id {
                    self.emit(EventKind::LiveryChanged { pilot: pilot_id, livery_id });
                }
                Ok(())
            }
            Command::SelectVoiceGender { pilot_id, gender } => {
                self.need(Phase::Lobby)?;
                let i = self.pilot(pilot_id)?;
                if self.s.pilots[i].voice.replace(gender) != Some(gender) {
                    self.emit(EventKind::VoiceChanged { pilot: pilot_id, gender });
                }
                Ok(())
            }
            Command::UpdateAppearance { pilot_id, patch } => {
                self.need(Phase::Lobby)?;
                let i = self.pilot(pilot_id)?;
                let station = self.s.pilots[i].station.map(|s| self.c.stations[s as usize].id.clone());
                self.s.appearance.apply_patch(self.c, &patch, station.as_deref())?;
                self.appearance_event(Some(pilot_id));
                Ok(())
            }
            Command::SetBriefing { enabled } => {
                self.need(Phase::Lobby)?;
                self.s.briefing_enabled = enabled;
                self.emit(EventKind::BriefingToggled { enabled });
                Ok(())
            }
            Command::StartRun => self.start_run(Mode::Live),
            Command::StartGauntlet => self.start_run(Mode::Gauntlet),
            Command::StartSim => self.start_run(Mode::TrainingSim),
            Command::EndBriefing => {
                self.need(Phase::Briefing)?;
                self.first_drop();
                Ok(())
            }
            Command::PlayCard { pilot_id, card_instance_id, target_bucket_id } => self.play_card(pilot_id, card_instance_id, target_bucket_id),
            Command::UseSpecial { pilot_id, target } => self.use_special(pilot_id, target),
            Command::EndTurn { pilot_id } => self.end_turn(pilot_id),
            Command::EmergencyReload { pilot_id } => self.emergency_reload(pilot_id),
            Command::FireChestCannon => self.fire_cannon(),
            Command::ResolveTurn => self.resolve_turn(),
            Command::AdvanceTurn => self.advance_turn(),
            Command::DraftPick { pilot_id, choice } => self.draft_pick(pilot_id, choice),
            Command::RelicVote { pilot_id, choice } => self.vote(pilot_id, choice),
            Command::PrototypeVote { pilot_id, to } => self.prototype_vote(pilot_id, to),
            Command::SectorVote { pilot_id, sector } => self.sector_vote(pilot_id, sector),
            Command::MapAction { pilot_id, sector } => self.map_action(pilot_id, sector),
            Command::Deploy => self.deploy(),
            Command::ForceAdvance => self.force_advance(),
            Command::Rematch => self.rematch(),
        }
    }

    fn appearance_event(&mut self, pilot: Option<u8>) {
        let appearance = Box::new(self.s.appearance.clone());
        self.emit(EventKind::AppearanceUpdated { pilot, appearance });
    }

    // ------------------------------------------------------------------ lobby

    fn add_pilot(&mut self, name: String) -> Res {
        self.need(Phase::Lobby)?;
        if self.s.pilots.len() >= MAX_PILOTS {
            return Err(EngineError::LobbyFull);
        }
        self.s.pilots.push(Pilot { plates: self.c.balance.max_plates, ..Pilot::new(name.clone()) });
        self.emit(EventKind::PilotJoined { pilot: self.s.pilots.len() as u8 - 1, name });
        Ok(())
    }

    fn remove_pilot(&mut self, id: u8) -> Res {
        self.need(Phase::Lobby)?;
        let i = self.pilot(id)?;
        self.s.pilots.remove(i);
        self.emit(EventKind::PilotLeft { pilot: id });
        Ok(())
    }

    fn claim(&mut self, id: u8, station: &str) -> Res {
        self.need(Phase::Lobby)?;
        let i = self.pilot(id)?;
        let st = self.c.station_idx(station).ok_or_else(|| EngineError::UnknownStation(station.to_string()))?;
        if self.s.pilots.iter().enumerate().any(|(j, p)| j != i && p.station == Some(st)) {
            return Err(EngineError::StationTaken);
        }
        // A new seat comes with its own recommended packs; tapping the same one again changes nothing.
        if self.s.pilots[i].station != Some(st) {
            self.pack(i, st, self.c.stations[st as usize].default_packs);
        }
        self.s.pilots[i].station = Some(st);
        self.emit(EventKind::StationClaimed { pilot: id, station: st });
        Ok(())
    }

    fn pack(&mut self, i: usize, st: u8, packs: Packs) {
        self.s.pilots[i].packs = packs;
        self.s.pilots[i].deck = self.c.loadout(st, packs);
    }

    fn start_run(&mut self, mode: Mode) -> Res {
        self.need(Phase::Lobby)?;
        let n = self.s.pilots.len();
        if n < MIN_PILOTS || self.s.pilots.iter().any(|p| p.station.is_none()) {
            return Err(EngineError::CrewNotReady);
        }
        for p in &mut self.s.pilots {
            if let Some(st) = p.station {
                p.deck = self.c.loadout(st, p.packs);
            }
            p.special_charge = 0;
            p.plates = self.c.balance.max_plates;
        }
        self.emit(EventKind::RunStarted { player_count: n as u8 });
        self.s.mode = mode;
        if mode == Mode::TrainingSim {
            self.start_wave(0);
        } else if self.s.briefing_enabled {
            self.enter(Phase::Briefing);
            self.emit(EventKind::BriefingStarted);
        } else {
            self.first_drop();
        }
        Ok(())
    }

    fn first_drop(&mut self) {
        if self.s.mode == Mode::Live {
            self.open_first_war_room();
        } else {
            self.start_wave(0);
        }
    }

    fn rematch(&mut self) -> Res {
        if !self.s.is_over() {
            return Err(EngineError::WrongPhase(self.s.phase));
        }
        self.back_to_lobby();
        Ok(())
    }

    /// Same crew, same seats, same colors; everything else starts over.
    fn back_to_lobby(&mut self) {
        let mut fresh = GameState::new(self.s.seed, self.c);
        // Carry the random stream on, so the second run is not a copy of the first.
        fresh.rng = self.s.rng.clone();
        fresh.next_instance_id = self.s.next_instance_id;
        fresh.next_bucket_id = self.s.next_bucket_id;
        fresh.briefing_enabled = false;
        fresh.sim_done = self.s.sim_done || self.s.mode == Mode::TrainingSim;
        fresh.pilots = self.s.pilots.iter().map(|p| {
                let deck = p.station.map(|st| self.c.loadout(st, p.packs)).unwrap_or_default();
                Pilot { station: p.station, packs: p.packs, livery: p.livery, voice: p.voice, deck, plates: self.c.balance.max_plates, ..Pilot::new(p.name.clone()) }
            })
            .collect();
        fresh.appearance = self.s.appearance.clone();
        fresh.appearance.visual_attachments.clear();
        fresh.appearance.unlocked_trophies.clear();
        fresh.appearance.evolution_tiers.clear();
        *self.s = fresh;
        self.enter(Phase::Lobby);
        self.appearance_event(None);
    }

    // ------------------------------------------------------------------ waves and turns

    pub(crate) fn start_wave(&mut self, wave: usize) {
        self.s.wave = wave;
        self.s.wave_turn = 0;
        self.s.buckets.clear();
        self.s.draft = DraftState::default();
        self.s.relic_vote = RelicVoteState::default();
        let def = &self.c.waves[wave];
        self.s.kaiju = Some(KaijuState {
            parts: def.parts.iter().map(|p| PartState { active: p.active, broken: false }).collect(),
            phase2: false,
            core_exposed: false,
            dead: false,
            attack_index: 0,
        });
        for p in &mut self.s.pilots {
            p.aggro = 0;
            p.mended_from = None;
            p.iced = None;
            p.free_reload = false;
        }
        self.arm_sector();
        self.s.turn_slot_order = (0..self.s.pilots.len() as u8).collect();
        self.deal_magazines();
        self.enter(if self.s.mode == Mode::TrainingSim { Phase::CombatTurn } else { Phase::ReconHold });
        self.emit(EventKind::WaveStarted { wave: wave as u8 });
        if self.s.mode == Mode::TrainingSim {
            self.start_sim_step(1);
        }
    }

    /// The squad has landed: the weak points can be hit and the first turn begins.
    fn touch_down(&mut self) {
        self.enter(Phase::CombatTurn);
        // Part buckets are drawn from the whole crew's decks: every station has work on them.
        let row = self.s.row(self.c);
        let parts = &self.c.waves[self.s.wave].parts;
        // Armored: one more padlock on the toughest weak point.
        let tough = (self.strain() == Some(BreachStrain::Armored)).then(|| parts.iter().position(|p| p.active && p.locked).or_else(|| parts.iter().position(|p| p.active))).flatten();
        for (i, p) in parts.iter().enumerate() {
            if p.active {
                self.open_bucket(BucketKind::Part, Some(i as u8), p.name.clone(), row.part, usize::from(p.locked) + usize::from(tough == Some(i)), None);
            }
        }
        self.landing();
        self.start_turn();
    }

    /// Everybody standing moves up one place in the line (round to the front from its end), so each pilot
    /// gets the middle in turn. Whoever is down stays where they fell.
    fn rotate_slots(&mut self) {
        let order = self.s.turn_slot_order.clone();
        let open: Vec<usize> = (0..order.len()).filter(|i| self.s.pilots[order[*i] as usize].standing()).collect();
        for (k, from) in open.iter().enumerate() {
            self.s.turn_slot_order[open[(k + 1) % open.len()]] = order[*from];
        }
    }

    /// Every pilot starts from a fresh shuffle of the cards they own.
    fn deal_magazines(&mut self) {
        let (bonus, short) = self.s.war.as_ref().map_or((0, 0), |w| (w.bonus_loaded, if w.dark(SectorId::MunitionsDepot) { self.c.campaign.rules.ration_ammo } else { 0 }));
        let quick = bonus + relic(self.s, self.c, |e| if let RelicEffect::QuickLoad { cards } = e { Some(cards) } else { None }).unwrap_or(0) as usize;
        for i in 0..self.s.pilots.len() {
            let mut pile: Vec<CardInstance> = Vec::new();
            let magazine = self.s.pilots[i].station.map(|st| self.c.stations[st as usize].extra.as_slice()).unwrap_or_default();
            for card in self.s.pilots[i].deck.iter().chain(magazine.iter().cycle().take(quick)) {
                pile.push(CardInstance { id: self.s.next_instance_id, card: *card });
                self.s.next_instance_id += 1;
            }
            self.s.rng.shuffle(&mut pile);
            pile.truncate(pile.len().saturating_sub(short));
            let hand_size = self.c.balance.hand_size.min(pile.len());
            let p = &mut self.s.pilots[i];
            p.hand = pile.split_off(pile.len() - hand_size);
            p.draw_pile = pile;
            p.discard.clear();
        }
    }

    // ------------------------------------------------------------------ practice drill

    fn start_sim_step(&mut self, step: u8) {
        self.s.sim_step = step;
        self.emit(EventKind::SimStep { step });
        let n = self.s.pilots.len();
        match step {
            2 => {
                let slots = (n + 2).max(4);
                // Artillery's splash needs somewhere to land, so its drill has two weak points.
                let second = if self.s.has_passive(self.c, PassiveKind::Siege) { 2 } else { 0 };
                self.open_bucket(BucketKind::Part, Some(0), "Jaws".into(), slots, 0, None);
                if second > 0 {
                    let name = self.c.waves[0].parts[1].name.clone();
                    if let Some(part) = self.s.kaiju.as_mut().and_then(|k| k.parts.get_mut(1)) {
                        part.active = true;
                    }
                    self.open_bucket(BucketKind::Part, Some(1), name, second, 0, None);
                }
            }
            3 => {
                self.deal_magazines();
                let id = self.open_bucket(BucketKind::Core, None, "EXPOSED CORE".into(), 2 * n + 2, 0, None);
                if let Some(k) = &mut self.s.kaiju {
                    k.core_exposed = true;
                }
                self.emit(EventKind::CoreExposed { bucket: id });
            }
            _ => {}
        }
        self.start_sim_turn();
    }

    fn start_sim_turn(&mut self) {
        self.next_turn();
        self.fresh_actions();
        self.s.buckets.retain(|b| b.kind != BucketKind::Danger && !b.is_clear());
        self.mark_start();
        let step = self.s.sim_step;
        self.emit(EventKind::TurnStarted { turn: self.s.total_turns, wave_turn: self.s.wave_turn, dangers: u8::from(step != 2), dual: false, locks: false, rampage: false });
        if step != 2 {
            let def = &self.c.waves[0];
            let (part, name) = if step == 1 { (Some(0), &def.parts[0].attack) } else { (None, &def.body_attacks[0]) };
            let target = self.pick_targets(1).first().copied();
            self.open_bucket(BucketKind::Danger, part, name.clone(), self.s.pilots.len().clamp(2, 4) + usize::from(step == 3), 0, target);
        }
        if step == 3 {
            // Every trigger is hot, again on every retry.
            for i in 0..self.s.pilots.len() {
                self.charge(i, special_max(self.s, self.c));
            }
        } else {
            self.opening();
        }
        self.deal_live_hands();
    }

    /// Two action cells for everybody who is standing.
    fn fresh_actions(&mut self) {
        for i in 0..self.s.pilots.len() {
            let wild = passive(self.s, self.c, i) == Some(PassiveKind::Tactician);
            let p = &mut self.s.pilots[i];
            p.actions = if p.standing() { self.c.balance.actions } else { 0 };
            p.holding = false;
            p.wild_ready = wild && p.standing();
        }
    }

    /// Whose mechs the Kaiju goes for: a different one each, taking turns, frontliners a little more often.
    fn pick_targets(&mut self, n: usize) -> Vec<u8> {
        let mut order: Vec<(u32, usize, u8)> = Vec::new();
        for i in 0..self.s.pilots.len() {
            let p = &self.s.pilots[i];
            if !p.standing() {
                continue;
            }
            let pull = p.station.map_or(100, |s| self.c.stations[s as usize].aggro_pct).max(1);
            // One attack each before anybody's second; within a round the weights and the dice decide.
            let due = (p.aggro * 10_000 + 5_000) / pull;
            order.push((due, self.s.rng.below(1000), i as u8));
        }
        order.sort_unstable();
        let picked: Vec<u8> = order.into_iter().take(n).map(|x| x.2).collect();
        for i in &picked {
            self.s.pilots[*i as usize].aggro += 1;
        }
        picked
    }

    /// Next step once this one's target is done, else the same step again.
    fn next_sim_turn(&mut self) {
        let done = self.s.sim_step < 3 && self.s.buckets.iter().all(Bucket::is_clear);
        self.enter(Phase::CombatTurn);
        if done {
            self.start_sim_step(self.s.sim_step + 1);
        } else {
            self.start_sim_turn();
        }
    }

    /// Icons the crew could still play this wave (Wilds aside).
    fn supply(&self) -> [u32; 4] {
        let c = self.c;
        let t = tally(self.s.pilots.iter().filter(|p| p.standing()).flat_map(|p| p.hand.iter().chain(&p.draw_pile)).flat_map(|i| c.card(i.card).symbols.iter().copied()));
        if t.iter().sum::<u32>() > 0 {
            return t;
        }
        tally(self.s.pilots.iter().flat_map(|p| &p.deck).flat_map(|i| c.card(*i).symbols.iter().copied()))
    }

    /// `n` slot symbols the crew can actually supply, in at most three groups of equal icons.
    fn pick_symbols(&mut self, n: usize, bias: [u32; 4], supply: &mut [u32; 4], avoid: Option<Symbol>) -> Vec<Symbol> {
        let kinds = match n {
            0..=2 => 1,
            3..=5 => 2,
            _ => 3,
        };
        let mut chosen = [false; 4];
        let mut counts = [0usize; 4];
        let mut placed = 0;
        for _ in 0..kinds {
            let w: Vec<u32> = (0..4).map(|i| if chosen[i] || (avoid == Some(Symbol::BASE[i])) { 0 } else { supply[i] * bias[i] }).collect();
            if let Some(i) = self.s.rng.weighted(&w) {
                chosen[i] = true;
                counts[i] += 1;
                supply[i] -= 1;
                placed += 1;
            }
        }
        while placed < n {
            let mut w: Vec<u32> = (0..4).map(|i| if chosen[i] { supply[i] * bias[i] } else { 0 }).collect();
            if w.iter().all(|x| *x == 0) {
                // The chosen icons ran dry: widen to whatever the crew still holds, then to anything.
                w = supply.to_vec();
            }
            let i = self.s.rng.weighted(&w).unwrap_or_else(|| self.s.rng.below(4));
            chosen[i] = true;
            counts[i] += 1;
            supply[i] = supply[i].saturating_sub(1);
            placed += 1;
        }
        (0..4).flat_map(|i| std::iter::repeat_n(Symbol::BASE[i], counts[i])).collect()
    }

    /// What the slots of a bucket lean towards.
    fn bias(&self, kind: BucketKind) -> [u32; 4] {
        // The Kaiju's body leans towards strikes, attacks towards whatever this squad defends with:
        // shields while there is an Aegis, else the icons of those who dodge, slash and shoot back.
        match kind {
            BucketKind::Danger if self.s.has_passive(self.c, PassiveKind::Guardian) => [2, 5, 2, 3],
            BucketKind::Danger => {
                let lean = |p| if self.s.has_passive(self.c, p) { 6 } else { 3 };
                [lean(PassiveKind::Breaker), 1, lean(PassiveKind::Siege), lean(PassiveKind::Evader)]
            }
            _ => [5, 2, 4, 4],
        }
    }

    /// EMP: every weak point that is still up asks for something else, out of what the crew can supply.
    fn scramble(&mut self) {
        if self.strain() != Some(BreachStrain::Emp) {
            return;
        }
        let mut supply = self.supply();
        let bias = self.bias(BucketKind::Part);
        let mut hit = Vec::new();
        for b in 0..self.s.buckets.len() {
            if self.s.buckets[b].kind != BucketKind::Part || self.s.buckets[b].is_clear() {
                continue;
            }
            for st in 0..self.s.buckets[b].stages.len() {
                let open: Vec<usize> = (0..self.s.buckets[b].stages[st].slots.len()).filter(|k| self.s.buckets[b].stages[st].slots[*k].fill.is_none()).collect();
                if open.is_empty() {
                    continue;
                }
                let new = self.pick_symbols(open.len(), bias, &mut supply, None);
                for (k, sym) in open.into_iter().zip(new) {
                    self.s.buckets[b].stages[st].slots[k].symbol = sym;
                }
            }
            hit.push(self.s.buckets[b].id);
        }
        if !hit.is_empty() {
            self.emit(EventKind::IconsScrambled { buckets: hit });
        }
    }

    fn open_bucket(&mut self, kind: BucketKind, part: Option<u8>, name: String, size: usize, locks: usize, target: Option<u8>) -> u32 {
        let mut supply = self.supply();
        // What other open buckets already ask for is spoken for (while there is enough to go round).
        for b in self.s.active_buckets() {
            for s in b.stages.iter().flat_map(|s| &s.slots).filter(|s| s.fill.is_none()) {
                if let Some(i) = Symbol::BASE.iter().position(|x| *x == s.symbol)
                    && supply[i] > 1
                {
                    supply[i] -= 1;
                }
            }
        }
        let bias = self.bias(kind);
        let groups = if kind == BucketKind::Reboot {
            vec![vec![Symbol::Wild; size]]
        } else if locks > 0 && size >= 2 {
            // Each stage asks for something else than the one in front of it.
            let mut groups: Vec<Vec<Symbol>> = Vec::new();
            let mut left = size;
            for _ in 0..locks.min(size - 1) {
                let n = (size / 3).clamp(1, left - 1);
                let avoid = groups.last().and_then(|g| g.first()).copied().filter(|_| supply.iter().filter(|x| **x > 0).count() > 1);
                groups.push(self.pick_symbols(n, bias, &mut supply, avoid));
                left -= n;
                if left < 2 {
                    break;
                }
            }
            let avoid = groups.last().and_then(|g| g.first()).copied().filter(|_| supply.iter().filter(|x| **x > 0).count() > 1);
            groups.push(self.pick_symbols(left, bias, &mut supply, avoid));
            groups
        } else {
            vec![self.pick_symbols(size, bias, &mut supply, None)]
        };
        let id = self.s.next_bucket_id;
        self.s.next_bucket_id += 1;
        let stages = groups.into_iter().map(|g| Stage { slots: g.into_iter().map(|symbol| Slot { symbol, fill: None }).collect() }).collect();
        self.s.buckets.push(Bucket { id, kind, part, name, stages, cleared_by: None, target, start_filled: 0 });
        id
    }

    /// The counters move on, and from a wave's second turn so does the line.
    fn next_turn(&mut self) {
        self.s.wave_turn += 1;
        self.s.total_turns += 1;
        if self.s.wave_turn > 1 {
            self.rotate_slots();
        }
    }

    fn start_turn(&mut self) {
        self.next_turn();
        self.fresh_actions();
        self.s.buckets.retain(|b| b.kind != BucketKind::Danger && !b.is_clear());
        let def = &self.c.waves[self.s.wave];
        let row = self.s.row(self.c);
        let Some(k) = self.s.kaiju.clone() else { return };
        let alive: Vec<usize> = (0..k.parts.len()).filter(|i| k.parts[*i].active && !k.parts[*i].broken).collect();
        let broken = k.parts.iter().any(|p| p.active && p.broken);
        let dual = def.dual_dangers && broken;
        let phase2_now = dual && !k.phase2;
        let rampage = self.s.wave_turn >= row.turns;
        let standing = self.s.pilots.iter().filter(|p| p.standing()).count();
        let count = if rampage || !dual { 1 } else { row.attacks.min(standing) };
        // Attackers rotate through the surviving parts, then the body.
        let mut attackers: Vec<(Option<u8>, String)> = Vec::new();
        for j in 0..count {
            if rampage {
                attackers.push((None, "RAMPAGE".into()));
            } else if j < alive.len() {
                let i = alive[(k.attack_index + j) % alive.len()];
                attackers.push((Some(i as u8), def.parts[i].attack.clone()));
            } else {
                attackers.push((None, def.body_attacks[(k.attack_index + j) % def.body_attacks.len()].clone()));
            }
        }
        if let Some(k) = &mut self.s.kaiju {
            k.attack_index += 1;
            k.phase2 |= dual;
        }
        let size = if rampage { (4 * standing).clamp(4, 24) } else if dual { row.dual } else { row.danger };
        self.emit(EventKind::TurnStarted { turn: self.s.total_turns, wave_turn: self.s.wave_turn, dangers: count as u8, dual, locks: def.danger_locks, rampage });
        if phase2_now {
            self.emit(EventKind::Phase2Triggered);
        }
        let mut dangers = Vec::new();
        let targets = if rampage { Vec::new() } else { self.pick_targets(count) };
        for (j, (part, name)) in attackers.into_iter().enumerate() {
            dangers.push(self.open_bucket(BucketKind::Danger, part, name, size, usize::from(def.danger_locks), targets.get(j).copied()));
        }
        // Whoever is down can be brought back.
        for i in 0..self.s.pilots.len() {
            let known = self.s.buckets.iter().any(|b| b.kind == BucketKind::Reboot && b.target == Some(i as u8));
            if !self.s.pilots[i].standing() && !known {
                let name = format!("REBOOT {}", self.s.pilots[i].name);
                self.open_bucket(BucketKind::Reboot, None, name, self.c.balance.reboot_slots, 0, Some(i as u8));
            }
        }
        if alive.is_empty() && !k.core_exposed {
            let id = self.open_bucket(BucketKind::Core, None, "EXPOSED CORE".into(), row.core, self.core_locks(), None);
            if let Some(k) = &mut self.s.kaiju {
                k.core_exposed = true;
            }
            self.emit(EventKind::CoreExposed { bucket: id });
        }
        if let Some(n) = relic(self.s, self.c, |e| if let RelicEffect::DangerPrefill { slots } = e { Some(slots) } else { None }) {
            for id in dangers {
                for _ in 0..n {
                    let fill = Fill { pilot: None, spilled: false, via: FillVia::Relic };
                    if let Some(f) = self.fill_any(id, fill) {
                        self.emit(EventKind::SlotsFilled { pilot: None, via: FillVia::Relic, fills: vec![f] });
                        self.after_fill(id, f.stage, fill);
                    }
                }
            }
        }
        if self.s.total_turns == 1 {
            self.opening();
        }
        self.salvo_padlock();
        self.mark_start();
        self.freeze();
        self.deal_live_hands();
    }

    /// What is in the slots now was there before anybody played a card.
    fn mark_start(&mut self) {
        for b in &mut self.s.buckets {
            b.start_filled = b.filled();
        }
    }

    /// Everybody meets their own passive on the very first turn (and in the drill): the first attack and the first weak
    /// point ask for the icons this squad's passives work on, and each hand holds one of them.
    fn opening(&mut self) {
        for (kind, needs) in [
            (BucketKind::Danger, vec![(PassiveKind::Guardian, Symbol::Shield, 3)]),
            (BucketKind::Part, vec![(PassiveKind::Breaker, Symbol::Strike, 2), (PassiveKind::Siege, Symbol::Charge, 2)]),
        ] {
            let needs: Vec<(Symbol, usize)> = needs.into_iter().filter(|n| self.s.has_passive(self.c, n.0)).map(|n| (n.1, n.2)).collect();
            let Some(b) = self.s.buckets.iter_mut().find(|b| b.kind == kind && !b.is_clear()) else { continue };
            let Some(stage) = b.open_stage() else { continue };
            let slots = &mut b.stages[stage].slots;
            for (want, n) in &needs {
                while slots.iter().filter(|s| s.symbol == *want).count() < *n {
                    // The commonest icon nobody here is waiting for gives way.
                    let spare = |x: Symbol, slots: &[Slot]| slots.iter().filter(|s| s.symbol == x).count().saturating_sub(needs.iter().find(|m| m.0 == x).map_or(0, |m| m.1));
                    let Some(at) = (0..slots.len()).filter(|i| slots[*i].fill.is_none() && spare(slots[*i].symbol, slots) > 0).max_by_key(|i| spare(slots[*i].symbol, slots)) else { break };
                    slots[at].symbol = *want;
                }
            }
            if slots.iter().all(|s| s.fill.is_none()) {
                slots.sort_by_key(|s| Symbol::BASE.iter().position(|x| *x == s.symbol));
            }
        }
        for i in 0..self.s.pilots.len() {
            let icon = match passive(self.s, self.c, i) {
                Some(PassiveKind::Guardian) => Symbol::Shield,
                Some(PassiveKind::Breaker) => Symbol::Strike,
                Some(PassiveKind::Siege) => Symbol::Charge,
                Some(PassiveKind::Evader) => Symbol::Thrust,
                _ => continue,
            };
            let c = self.c;
            let has = |x: &CardInstance| c.card(x.card).symbols.contains(&icon);
            let p = &mut self.s.pilots[i];
            if !p.hand.is_empty()
                && !p.hand.iter().any(has)
                && let Some(at) = p.draw_pile.iter().rposition(has)
            {
                std::mem::swap(&mut p.draw_pile[at], &mut p.hand[0]);
            }
        }
    }

    // ------------------------------------------------------------------ filling slots

    /// Put one icon into the first matching open slot of a bucket.
    fn fill(&mut self, bucket: u32, symbol: Symbol, fill: Fill) -> Option<Filled> {
        let b = self.s.buckets.iter_mut().find(|b| b.id == bucket)?;
        let stage = b.open_stage()?;
        let slot = b.stages[stage].slots.iter().position(|s| s.fill.is_none() && fits(s.symbol, symbol))?;
        b.stages[stage].slots[slot].fill = Some(fill);
        Some(Filled { bucket, kind: b.kind, part: b.part, stage: stage as u8, slot: slot as u8, symbol: b.stages[stage].slots[slot].symbol, spilled: fill.spilled, bonus: fill.via == FillVia::Passive })
    }

    pub(crate) fn fill_any(&mut self, bucket: u32, fill: Fill) -> Option<Filled> {
        self.fill(bucket, Symbol::Wild, fill)
    }

    /// Unlocks, clears and everything a clear pays out.
    pub(crate) fn after_fill(&mut self, bucket: u32, stage: u8, fill: Fill) {
        let Some(b) = self.s.buckets.iter_mut().find(|b| b.id == bucket) else { return };
        if !b.stages[stage as usize].is_clear() {
            return;
        }
        if !b.is_clear() {
            self.emit(EventKind::StageUnlocked { bucket, stage: stage + 1, by: fill.pilot });
            return;
        }
        b.cleared_by = fill.pilot;
        let (kind, part, target) = (b.kind, b.part, b.target);
        let contributors = Self::contributors(b);
        self.emit(EventKind::BucketCleared { bucket, kind, part, by: fill.pilot, via: fill.via });
        if kind == BucketKind::Reboot
            && let Some(t) = target
        {
            self.reboot(t as usize, fill.pilot, contributors);
        }
        if kind == BucketKind::Part && self.s.modifier() == Some(SectorId::MunitionsDepot) {
            // Dock shells go off with it.
            if let Some(id) = self.best_danger(None).or_else(|| self.best_reboot()).or_else(|| self.best_body_bucket(None)) {
                self.emit(EventKind::SectorFired { sector: SectorId::MunitionsDepot });
                self.sector_fill(id, None);
            }
        }
        if kind == BucketKind::Danger
            && let Some(n) = relic(self.s, self.c, |e| if let RelicEffect::Spillover { slots } = e { Some(slots) } else { None })
        {
            for _ in 0..n {
                let Some(id) = self.best_body_bucket(None) else { break };
                let f = Fill { pilot: None, spilled: false, via: FillVia::Relic };
                if let Some(x) = self.fill_any(id, f) {
                    self.emit(EventKind::SlotsFilled { pilot: None, via: FillVia::Relic, fills: vec![x] });
                    self.after_fill(id, x.stage, f);
                }
            }
        }
    }

    /// Back on its feet with one plate, and into the turn that is still running.
    fn reboot(&mut self, i: usize, by: Option<u8>, contributors: Vec<u8>) {
        if self.s.pilots[i].standing() {
            return;
        }
        self.s.pilots[i].plates = 1;
        self.s.pilots[i].actions = self.c.balance.actions;
        self.s.pilots[i].holding = false;
        self.s.pilots[i].wild_ready = passive(self.s, self.c, i) == Some(PassiveKind::Tactician);
        self.emit(EventKind::MechRebooted { pilot: i as u8, by, contributors });
        self.emit(EventKind::PlatesChanged { pilot: i as u8, plates: 1, delta: 1 });
    }

    /// Reboot closest to done.
    pub(crate) fn best_reboot(&self) -> Option<u32> {
        self.s.active_buckets().filter(|b| b.kind == BucketKind::Reboot).min_by_key(|b| (b.left(), b.id)).map(|b| b.id)
    }

    /// Danger with the fewest slots left that takes `symbol` (any symbol when `None`).
    pub(crate) fn best_danger(&self, symbol: Option<Symbol>) -> Option<u32> {
        self.s.active_buckets().filter(|b| b.kind == BucketKind::Danger && symbol.is_none_or(|s| b.accepts(s))).min_by_key(|b| (b.left(), b.id)).map(|b| b.id)
    }

    /// Part / core bucket closest to complete that takes `symbol`.
    pub(crate) fn best_body_bucket(&self, symbol: Option<Symbol>) -> Option<u32> {
        self.s
            .active_buckets()
            .filter(|b| matches!(b.kind, BucketKind::Part | BucketKind::Core) && symbol.is_none_or(|s| b.accepts(s)))
            .max_by_key(|b| (b.filled() * 1000 / b.total().max(1), std::cmp::Reverse(b.id)))
            .map(|b| b.id)
    }

    /// A pilot with an action to spend.
    fn acting(&self, id: u8) -> Result<usize, EngineError> {
        self.need(Phase::CombatTurn)?;
        let i = self.pilot(id)?;
        let p = &self.s.pilots[i];
        if !p.standing() {
            Err(EngineError::MechDown)
        } else if !p.active() {
            Err(EngineError::NoActions)
        } else {
            Ok(i)
        }
    }

    fn end_turn(&mut self, id: u8) -> Res {
        let i = self.acting(id)?;
        self.s.pilots[i].holding = true;
        self.emit(EventKind::PilotHeld { pilot: id });
        self.settle();
        Ok(())
    }

    fn play_card(&mut self, pilot_id: u8, instance: u32, target: u32) -> Res {
        let i = self.acting(pilot_id)?;
        let at = self.s.pilots[i].hand.iter().position(|h| h.id == instance).ok_or(EngineError::CardNotInHand(instance))?;
        let b = self.s.bucket(target).filter(|b| !b.is_clear()).ok_or(EngineError::NoSuchBucket)?;
        let inst = self.s.pilots[i].hand[at];
        if self.s.pilots[i].iced == Some(instance) {
            return Err(EngineError::CardFrozen);
        }
        let card = self.c.card(inst.card).clone();
        if !card.symbols.iter().any(|s| takes(self.s, self.c, i, b, *s)) {
            return Err(EngineError::NoMatch);
        }
        self.s.pilots[i].hand.remove(at);
        self.s.pilots[i].discard.push(inst);
        self.s.pilots[i].actions -= 1;

        let tactical = self.s.pilots[i].wild_ready;
        // Exact icons before Wilds, target first. Clearing a front stage opens the next one, and the
        // rest of the same card carries on into it.
        let mut left: Vec<Symbol> = card.symbols.clone();
        left.sort_by_key(|s| *s == Symbol::Wild);
        let mut fills = Vec::new();
        let slot = self.ev.len();
        let own = Fill { pilot: Some(pilot_id), spilled: false, via: FillVia::Card };
        let mut perks: Vec<(u32, u8)> = Vec::new();
        loop {
            let Some(b) = self.s.bucket(target) else { break };
            // An icon in its own slot before one that is only standing in.
            let Some(k) = left.iter().position(|s| b.accepts(*s)).or_else(|| left.iter().position(|s| takes(self.s, self.c, i, b, *s))) else { break };
            let sym = left.remove(k);
            self.land(i, target, sym, own, &mut fills, &mut perks);
        }
        // Whatever is left helps where it is needed most.
        let spill = Fill { spilled: true, ..own };
        let mut wasted = 0;
        for sym in left {
            let any = |kind| if wild_on(self.s, self.c, i, kind, sym) { None } else { Some(sym) };
            match self.best_danger(any(BucketKind::Danger)).or_else(|| self.best_reboot()).or_else(|| self.best_body_bucket(any(BucketKind::Part))) {
                Some(id) => self.land(i, id, sym, spill, &mut fills, &mut perks),
                None => wasted += 1,
            }
        }
        // The play itself comes before its consequences in the stream.
        self.ev.insert(slot, GameEvent::plain(EventKind::CardPlayed { pilot: pilot_id, card: inst.card, instance, target_bucket: target, fills }));
        self.s.pilots[i].wild_ready = false;
        if let Some(kind) = passive(self.s, self.c, i) {
            if tactical {
                perks = vec![(target, 1)];
            }
            for (bucket, count) in perks {
                self.emit(EventKind::PassiveFired { pilot: pilot_id, passive: kind, bucket: Some(bucket), count, ally: None });
            }
        }
        if wasted > 0 {
            self.emit(EventKind::IconsWasted { pilot: pilot_id, count: wasted });
        }
        if card.reload > 0 {
            self.recycle(i, card.reload as usize, Some(instance));
        }
        self.charge(i, 1 + card.charge);
        if tactical || card.symbols.contains(&Symbol::Wild) {
            self.thaw(i);
        }
        self.refill(i);
        if passive(self.s, self.c, i) == Some(PassiveKind::Support) {
            self.feed(i);
        }
        self.settle();
        Ok(())
    }

    /// One icon of a card goes into a bucket that takes it, with whatever the station adds on top.
    fn land(&mut self, i: usize, bucket: u32, sym: Symbol, fill: Fill, fills: &mut Vec<Filled>, perks: &mut Vec<(u32, u8)>) {
        let Some(b) = self.s.bucket(bucket) else { return };
        let (kind, icon) = (b.kind, if b.accepts(sym) { sym } else { Symbol::Wild });
        let Some(f) = self.fill(bucket, icon, fill) else { return };
        fills.push(f);
        self.after_fill(bucket, f.stage, fill);
        let bonus = Fill { via: FillVia::Passive, ..fill };
        let (extra, icon) = match passive(self.s, self.c, i) {
            Some(PassiveKind::Guardian) if sym == Symbol::Shield && kind == BucketKind::Danger => (Some(bucket), sym),
            Some(PassiveKind::Breaker) if sym == Symbol::Strike && kind == BucketKind::Part => (Some(bucket), sym),
            // One shell per card, however many charges are in it.
            Some(PassiveKind::Siege) if sym == Symbol::Charge && perks.is_empty() => (self.splash(bucket), Symbol::Wild),
            Some(PassiveKind::Evader) if sym == Symbol::Thrust && kind == BucketKind::Danger => {
                Self::perk(perks, bucket);
                (None, sym)
            }
            _ => (None, sym),
        };
        if let Some(id) = extra
            && let Some(f) = self.fill(id, icon, bonus)
        {
            fills.push(f);
            Self::perk(perks, id);
            self.after_fill(id, f.stage, bonus);
        }
    }

    fn perk(perks: &mut Vec<(u32, u8)>, bucket: u32) {
        match perks.iter_mut().find(|p| p.0 == bucket) {
            Some(p) => p.1 += 1,
            None => perks.push((bucket, 1)),
        }
    }

    /// Where a shell bursting on `from` also hits: attacks first, then a mech that is down, then the body.
    fn splash(&self, from: u32) -> Option<u32> {
        let others = |kinds: &'static [BucketKind]| self.s.active_buckets().filter(move |b| b.id != from && kinds.contains(&b.kind));
        others(&[BucketKind::Danger])
            .min_by_key(|b| (b.left(), b.id))
            .or_else(|| others(&[BucketKind::Reboot]).min_by_key(|b| (b.left(), b.id)))
            .or_else(|| others(&[BucketKind::Part, BucketKind::Core]).max_by_key(|b| (b.filled() * 1000 / b.total().max(1), std::cmp::Reverse(b.id))))
            .map(|b| b.id)
    }

    /// One spent card goes back into the magazine of the ally who has the least left.
    fn feed(&mut self, i: usize) {
        let ammo = |p: &Pilot| p.hand.len() + p.draw_pile.len();
        let full = self.c.balance.deck_size;
        let Some(j) = (0..self.s.pilots.len()).filter(|j| *j != i).filter(|j| self.s.pilots[*j].standing() && !self.s.pilots[*j].discard.is_empty() && ammo(&self.s.pilots[*j]) < full).min_by_key(|j| ammo(&self.s.pilots[*j])) else { return };
        self.emit(EventKind::PassiveFired { pilot: i as u8, passive: PassiveKind::Support, bucket: None, count: 1, ally: Some(j as u8) });
        self.recycle(j, 1, None);
        self.refill(j);
    }

    pub(crate) fn charge(&mut self, i: usize, n: u8) {
        let max = special_max(self.s, self.c);
        let p = &mut self.s.pilots[i];
        if p.special_charge >= max {
            return;
        }
        p.special_charge = (p.special_charge + n).min(max);
        let charge = p.special_charge;
        self.emit(EventKind::SpecialCharged { pilot: i as u8, charge, max });
        if charge == max {
            self.emit(EventKind::SpecialReady { pilot: i as u8 });
        }
    }

    /// Shuffle up to `n` random discarded cards back into the pilot's deck.
    fn recycle(&mut self, i: usize, n: usize, except: Option<u32>) {
        let mut p = std::mem::take(&mut self.s.pilots[i].discard);
        let held: Vec<CardInstance> = p.iter().copied().filter(|c| Some(c.id) == except).collect();
        p.retain(|c| Some(c.id) != except);
        self.s.rng.shuffle(&mut p);
        let back = p.split_off(p.len() - n.min(p.len()));
        p.extend(held);
        self.s.pilots[i].discard = p;
        self.s.pilots[i].draw_pile.extend(back);
        let mut pile = std::mem::take(&mut self.s.pilots[i].draw_pile);
        self.s.rng.shuffle(&mut pile);
        self.s.pilots[i].draw_pile = pile;
    }

    /// Draw back up to a full hand.
    fn refill(&mut self, i: usize) {
        let size = self.c.balance.hand_size;
        let p = &mut self.s.pilots[i];
        let mut n = 0;
        while p.hand.len() < size {
            let Some(c) = p.draw_pile.pop() else { break };
            p.hand.push(c);
            n += 1;
        }
        let empty = p.out_of_cards();
        if n > 0 {
            self.emit(EventKind::CardsDrawn { pilot: i as u8, count: n });
        }
        if empty {
            self.emit(EventKind::DeckEmpty { pilot: i as u8 });
        }
    }

    /// Nobody waits on a dead hand: if none of a pilot's cards fit anything on screen, their oldest
    /// card swaps with the next one in their deck that does.
    fn deal_live_hands(&mut self) {
        for i in 0..self.s.pilots.len() {
            let live = |c: &CardInstance, s: &GameState| playable(s, self.c, i, c);
            let p = &self.s.pilots[i];
            if !p.active() || p.hand.is_empty() || p.hand.iter().any(|c| live(c, self.s)) {
                continue;
            }
            if let Some(at) = p.draw_pile.iter().rposition(|c| live(c, self.s)) {
                let p = &mut self.s.pilots[i];
                let Some(out) = p.hand.iter().position(|h| p.iced != Some(h.id)) else { continue };
                std::mem::swap(&mut p.draw_pile[at], &mut p.hand[out]);
                self.emit(EventKind::HandCycled { pilot: i as u8 });
            }
        }
        self.reroute();
    }

    /// The crew can never be painted into a corner: while anybody holds a card but nothing at all can
    /// be done, one open slot changes into an icon somebody has.
    fn reroute(&mut self) {
        if self.s.active_buckets().next().is_none() || self.s.orders_locked() || free_move(self.s, self.c) {
            return;
        }
        let c = self.c;
        let held = tally(self.s.pilots.iter().filter(|p| p.active()).flat_map(|p| p.hand.iter().filter(|h| p.iced != Some(h.id))).flat_map(|h| c.card(h.card).symbols.iter().copied()));
        let Some(to) = self.s.rng.weighted(&held).map(|i| Symbol::BASE[i]) else { return };
        let Some(id) = self.best_danger(None).or_else(|| self.best_body_bucket(None)) else { return };
        let Some(b) = self.s.buckets.iter_mut().find(|b| b.id == id) else { return };
        let Some(stage) = b.open_stage() else { return };
        let Some(slot) = b.stages[stage].slots.iter().position(|s| s.fill.is_none()) else { return };
        b.stages[stage].slots[slot].symbol = to;
        self.emit(EventKind::SlotRerouted { bucket: id, stage: stage as u8, slot: slot as u8, symbol: to });
    }

    pub(crate) fn settle(&mut self) {
        self.thaw_last_cards();
        if let Some(by) = self.s.buckets.iter().find(|b| b.kind == BucketKind::Core && b.is_clear()).map(|b| b.cleared_by) {
            // The wave is won, whatever else is still open.
            self.emit(EventKind::CoreShattered { by });
            if self.s.mode == Mode::TrainingSim {
                self.s.sim_step = 4;
            }
            self.enter(Phase::ChestCannon);
        } else if self.s.all_clear() {
            self.emit(EventKind::AllClear);
        } else if self.s.orders_locked() {
            self.emit(EventKind::OrdersLocked);
        } else {
            self.deal_live_hands();
        }
    }

    fn use_special(&mut self, pilot_id: u8, target: Option<u32>) -> Res {
        let i = self.acting(pilot_id)?;
        if !special_ready(self.s, self.c, i) {
            return Err(EngineError::SpecialNotReady);
        }
        if !special_usable(self.s, self.c, i) {
            return Err(EngineError::SpecialNoEffect);
        }
        let Some(st) = self.s.pilots[i].station else { return Err(EngineError::SpecialNotReady) };
        let choices = special_targets(self.s, self.c, i);
        let aim = match target {
            Some(t) if !choices.is_empty() && !choices.contains(&t) => return Err(EngineError::NoSuchBucket),
            Some(t) => Some(t),
            None => choices.first().copied(),
        };
        let special = self.c.stations[st as usize].special;
        let k = self.c.balance.specials;
        self.s.pilots[i].special_charge = 0;
        self.s.pilots[i].actions -= 1;
        self.emit(EventKind::SpecialUsed { pilot: pilot_id, special });
        self.emit(EventKind::SpecialCharged { pilot: pilot_id, charge: 0, max: special_max(self.s, self.c) });
        let own = Fill { pilot: Some(pilot_id), spilled: false, via: FillVia::Special };
        let mut plan: Vec<(u32, Symbol)> = Vec::new();
        match special {
            SpecialKind::Cleave => plan = aim.map(|b| self.open_slots(b, Symbol::Strike)).unwrap_or_default(),
            SpecialKind::Breach => {
                if let Some(id) = aim {
                    self.shatter(id, pilot_id);
                    plan = self.open_slots(id, Symbol::Thrust);
                }
            }
            SpecialKind::Barrage => plan = self.s.active_buckets().filter(|b| matches!(b.kind, BucketKind::Part | BucketKind::Core)).map(|b| (b.id, Symbol::Wild)).collect(),
            SpecialKind::Intercept => {
                if let Some(b) = aim.and_then(|id| self.s.bucket(id)) {
                    plan = vec![(b.id, Symbol::Wild); b.left()];
                }
            }
            SpecialKind::Overcharge => {
                if let Some(b) = self.best_reboot().and_then(|id| self.s.bucket(id)) {
                    plan = vec![(b.id, Symbol::Wild); b.left()];
                }
                // The mech about to stand up again gets its cards too.
                for j in 0..self.s.pilots.len() {
                    self.recycle(j, k.overcharge_cards, None);
                    self.refill(j);
                }
            }
            SpecialKind::Uplink => {
                for _ in 0..k.uplink_slots {
                    if let Some(id) = self.best_danger(None).or_else(|| self.best_reboot()).or_else(|| self.best_body_bucket(None)) {
                        self.fill_all(&[(id, Symbol::Wild)], own);
                    }
                }
                for (j, p) in self.s.pilots.iter_mut().enumerate() {
                    if j != i && p.standing() {
                        p.actions += k.uplink_actions;
                        p.holding = false;
                    }
                }
                self.emit(EventKind::ActionsGranted { by: pilot_id, count: k.uplink_actions });
            }
        }
        self.fill_all(&plan, own);
        self.settle();
        Ok(())
    }

    /// One entry per unlocked empty slot showing `symbol`, taken before anything is filled.
    fn open_slots(&self, bucket: u32, symbol: Symbol) -> Vec<(u32, Symbol)> {
        self.s.bucket(bucket).map(|b| b.open_symbols().filter(|s| *s == symbol).map(|s| (b.id, s)).collect()).unwrap_or_default()
    }

    /// Everything behind the padlocks joins the first stage that is still open.
    fn shatter(&mut self, bucket: u32, by: u8) {
        let Some(b) = self.s.buckets.iter_mut().find(|b| b.id == bucket && b.is_locked()) else { return };
        let Some(open) = b.open_stage() else { return };
        let behind: Vec<Slot> = b.stages.drain(open + 1..).flat_map(|s| s.slots).collect();
        b.stages[open].slots.extend(behind);
        self.emit(EventKind::LocksShattered { bucket, by });
    }

    fn fill_all(&mut self, plan: &[(u32, Symbol)], fill: Fill) {
        let mut fills = Vec::new();
        let slot = self.ev.len();
        for (id, sym) in plan {
            if let Some(f) = self.fill(*id, *sym, fill) {
                fills.push(f);
                self.after_fill(*id, f.stage, fill);
            }
        }
        if !fills.is_empty() {
            self.ev.insert(slot, GameEvent::plain(EventKind::SlotsFilled { pilot: fill.pilot, via: fill.via, fills }));
        }
    }

    fn emergency_reload(&mut self, pilot_id: u8) -> Res {
        let i = self.acting(pilot_id)?;
        if !self.s.pilots[i].out_of_cards() {
            return Err(EngineError::NotOutOfCards);
        }
        if !can_reload(self.s, i) {
            return Err(EngineError::ReloadLocked);
        }
        self.emit(EventKind::EmergencyReload { pilot: pilot_id });
        let n = self.s.pilots[i].discard.len();
        self.recycle(i, n, None);
        self.refill(i);
        if self.s.pilots[i].free_reload {
            self.s.pilots[i].free_reload = false;
        } else if self.s.mode != Mode::TrainingSim {
            self.lose_plate(i);
        }
        self.settle();
        Ok(())
    }

    fn lose_plate(&mut self, i: usize) {
        let p = &mut self.s.pilots[i];
        if !p.standing() {
            return;
        }
        p.plates -= 1;
        let (pilot, plates) = (i as u8, p.plates);
        self.emit(EventKind::PlatesChanged { pilot, plates, delta: -1 });
        match plates {
            0 => {
                self.s.pilots[i].actions = 0;
                self.emit(EventKind::MechDowned { pilot });
            }
            1 => self.emit(EventKind::LastPlate { pilot }),
            _ => {}
        }
    }

    /// `n` plates for every mech that is up.
    fn repair(&mut self, n: u8) {
        for i in 0..self.s.pilots.len() {
            let before = self.s.pilots[i].plates;
            let plates = (before + n).min(self.c.balance.max_plates);
            if plates > before {
                self.s.pilots[i].plates = plates;
                self.emit(EventKind::PlatesChanged { pilot: i as u8, plates, delta: (plates - before) as i8 });
            }
        }
    }

    /// The hangar crew: `n` plates for the survivors, and whoever went down is hauled in with `fallen`.
    pub(crate) fn hangar_repair(&mut self, n: u8, fallen: u8) {
        let down: Vec<bool> = self.s.pilots.iter().map(|p| !p.standing()).collect();
        for p in &mut self.s.pilots {
            p.mended_from = Some(p.plates);
        }
        self.repair(n);
        for (i, _) in down.iter().enumerate().filter(|x| *x.1) {
            self.s.pilots[i].plates = fallen.min(self.c.balance.max_plates);
        }
    }

    fn fire_cannon(&mut self) -> Res {
        self.need(Phase::ChestCannon)?;
        let core = self.s.buckets.iter().find(|b| b.kind == BucketKind::Core);
        let (by, mvp) = (core.and_then(|b| b.cleared_by), core.and_then(|b| self.mvp(b)));
        let contributors = core.map(Self::contributors).unwrap_or_default();
        self.emit(EventKind::TurnResolving { turn: self.s.total_turns, all_clear: true });
        self.enter(Phase::TurnClimax);
        self.emit(EventKind::ChestCannonFired);
        if let Some(k) = &mut self.s.kaiju {
            k.dead = true;
        }
        self.emit(EventKind::CoreDestroyed { by, contributors, mvp });
        Ok(())
    }

    /// Everybody who filled a slot of it.
    fn contributors(b: &Bucket) -> Vec<u8> {
        let mut v: Vec<u8> = b.stages.iter().flat_map(|s| &s.slots).filter_map(|s| s.fill.and_then(|f| f.pilot)).collect();
        v.sort_unstable();
        v.dedup();
        v
    }

    /// Who gets the credit, and so whose mech performs its signature move.
    fn mvp(&self, b: &Bucket) -> Option<Mvp> {
        let fills: Vec<Fill> = b.stages.iter().flat_map(|s| &s.slots).filter_map(|s| s.fill).collect();
        let score = |i: u8| {
            let mine = || fills.iter().filter(move |f| f.pilot == Some(i));
            (mine().any(|f| f.via == FillVia::Special), mine().count(), b.cleared_by == Some(i))
        };
        let i = (0..self.s.pilots.len() as u8).filter(|i| score(*i).1 > 0).max_by_key(|i| (score(*i), std::cmp::Reverse(*i)))?;
        let p = &self.s.pilots[i as usize];
        Some(Mvp { mvp_pilot: i, mvp_pilot_name: p.name.clone(), mvp_station: self.c.stations[p.station? as usize].id.clone() })
    }

    // ------------------------------------------------------------------ end of turn

    fn resolve_turn(&mut self) -> Res {
        self.need(Phase::CombatTurn)?;
        if self.support_salvo() {
            // It finished the core off: the wave ends with the cannon, as always.
            self.settle();
            return Ok(());
        }
        let all_clear = self.s.all_clear();
        self.emit(EventKind::TurnResolving { turn: self.s.total_turns, all_clear });
        self.enter(Phase::TurnClimax);
        let def = &self.c.waves[self.s.wave];
        // Told in three chapters, always in this order. One: what the squad stopped.
        let dangers: Vec<Bucket> = self.s.buckets.iter().filter(|b| b.kind == BucketKind::Danger).cloned().collect();
        let blocked = dangers.iter().filter(|b| b.is_clear()).count();
        for b in dangers.iter().filter(|b| b.is_clear()) {
            let mvp = self.mvp(b);
            let defense = mvp.as_ref().and_then(|m| self.s.pilots[m.mvp_pilot as usize].station).map_or(DefenseVerb::Interrupt, |s| self.c.stations[s as usize].defense);
            self.emit(EventKind::DangerBlocked { bucket: b.id, part: b.part, name: b.name.clone(), target: b.target, defense, contributors: Self::contributors(b), mvp });
        }
        if blocked == dangers.len() && blocked > 0 {
            self.emit(EventKind::PerfectBlock { dangers: blocked as u8 });
        }
        // Two: what it broke.
        let done: Vec<(u8, Option<u8>, Vec<u8>, Option<Mvp>)> = self.s.buckets.iter().filter(|b| b.kind == BucketKind::Part && b.is_clear()).filter_map(|b| b.part.map(|p| (p, b.cleared_by, Self::contributors(b), self.mvp(b)))).collect();
        for (part, by, contributors, mvp) in done {
            if let Some(k) = &mut self.s.kaiju {
                k.parts[part as usize].broken = true;
            }
            // A hologram leaves no salvage.
            let graft = def.parts[part as usize].graft_id.clone().filter(|_| self.s.mode != Mode::TrainingSim);
            self.emit(EventKind::PartBroken { part, by, salvage: graft.is_some(), contributors, mvp });
            if let Some(graft) = graft
                && !self.s.appearance.unlocked_trophies.contains(&graft)
            {
                self.s.appearance.unlocked_trophies.push(graft.clone());
                self.emit(EventKind::TrophyUnlocked { graft });
            }
        }
        // Three: what got through.
        for b in dangers.into_iter().filter(|b| !b.is_clear()) {
            if self.s.mode == Mode::TrainingSim {
                self.emit(EventKind::SimulatedHit { bucket: b.id, part: b.part, name: b.name, target: b.target });
                continue;
            }
            let targets: Vec<u8> = (0..self.s.pilots.len() as u8).filter(|i| b.target.is_none_or(|t| t == *i) && self.s.pilots[*i as usize].standing()).collect();
            self.emit(EventKind::EnemyAttack { bucket: b.id, part: b.part, name: b.name, targets: targets.clone() });
            let blow = if b.target.is_none() { self.c.balance.rampage_plates } else { 1 };
            for i in targets {
                for _ in 0..blow {
                    self.lose_plate(i as usize);
                }
                self.scorch(i as usize);
            }
        }
        Ok(())
    }

    fn advance_turn(&mut self) -> Res {
        match self.s.phase {
            Phase::ReconHold => {
                self.emit(EventKind::DropInitiated);
                self.enter(Phase::BattleIntro);
                return Ok(());
            }
            Phase::BattleIntro => {
                self.touch_down();
                return Ok(());
            }
            Phase::WaveOutro => {
                if self.s.mode == Mode::Live { self.open_war_room() } else { self.open_hangar() }
                return Ok(());
            }
            Phase::WarRoom => return self.launch(),
            Phase::WaveVictory if self.s.won || self.s.mode == Mode::TrainingSim => {
                self.back_to_lobby();
                return Ok(());
            }
            Phase::WaveVictory => {
                self.enter(Phase::WaveOutro);
                return Ok(());
            }
            _ => {}
        }
        self.need(Phase::TurnClimax)?;
        if self.s.kaiju.as_ref().is_some_and(|k| k.dead) {
            self.emit(EventKind::WaveCleared { wave: self.s.wave as u8, turns: self.s.wave_turn });
            self.s.buckets.clear();
            self.enter(Phase::WaveVictory);
            let last = match self.s.mode {
                Mode::Live => self.s.war.as_ref().and_then(|w| w.deployment).is_some_and(|d| d.kind == DropKind::Apex),
                Mode::Gauntlet => self.s.wave + 1 == self.c.waves.len(),
                Mode::TrainingSim => false,
            };
            if last {
                self.s.won = true;
                self.end_run(true);
            }
        } else if self.s.squad_down() {
            self.enter(Phase::Defeat);
            self.end_run(false);
        } else if self.s.mode == Mode::TrainingSim {
            self.next_sim_turn();
        } else {
            self.scramble();
            self.enter(Phase::CombatTurn);
            self.start_turn();
        }
        Ok(())
    }

    fn end_run(&mut self, victory: bool) {
        self.emit(EventKind::RunEnded { victory, total_turns: self.s.total_turns, standing: self.s.pilots.iter().filter(|p| p.standing()).count() as u8, wave: self.s.wave as u8 });
    }

    /// The doors open on the hangar.
    fn open_hangar(&mut self) {
        let wave = self.s.wave;
        self.hangar_repair(self.c.balance.hangar_repair, 1);
        self.dress_up(wave + 1);
        if wave.is_multiple_of(2) {
            self.offer_draft();
            self.enter(Phase::CardDraft);
        } else {
            self.offer_relics();
            self.enter(Phase::RelicVote);
        }
    }

    /// What `cleared` battles do to the look of the mechs.
    pub(crate) fn dress_up(&mut self, cleared: usize) {
        // Trophies and evolution tiers bolt themselves on: nobody has to manage them.
        let mut changed = false;
        for g in self.s.appearance.unlocked_trophies.clone() {
            if !self.s.appearance.visual_attachments.contains(&g) {
                self.s.appearance.visual_attachments.push(g);
                changed = true;
            }
        }
        if let Some(tier) = self.c.balance.evolutions.get(&cleared.to_string()) {
            self.s.appearance.evolution_tiers.push(tier.clone());
            self.emit(EventKind::EvolutionApplied { tier: tier.clone() });
            changed = true;
        }
        if changed {
            self.appearance_event(None);
        }
    }

    // ------------------------------------------------------------------ hangars

    pub(crate) fn offer_draft(&mut self) {
        let choices = self.c.balance.draft_choices + self.s.war.as_mut().map_or(0, |w| std::mem::take(&mut w.extra_choices));
        let mut offers = Vec::new();
        for i in 0..self.s.pilots.len() {
            let mut pool = self.s.pilots[i].station.map(|st| self.c.stations[st as usize].draft.clone()).unwrap_or_default();
            self.s.rng.shuffle(&mut pool);
            pool.truncate(choices);
            offers.push(pool);
        }
        self.s.draft = DraftState { picks: vec![None; offers.len()], offers };
    }

    pub(crate) fn offer_relics(&mut self) {
        let max = self.c.balance.max_plates;
        let mut pool: Vec<u8> = (0..self.c.relics.len() as u8)
            .filter(|r| !self.s.relics.contains(r))
            // A repair nobody needs is not a choice.
            .filter(|r| !matches!(self.c.relics[*r as usize].effect, RelicEffect::Repair { .. }) || self.s.pilots.iter().any(|p| p.plates < max))
            .collect();
        self.s.rng.shuffle(&mut pool);
        pool.truncate(self.c.balance.relic_choices);
        self.s.relic_vote = RelicVoteState { offers: pool, votes: vec![None; self.s.pilots.len()], won: None };
    }

    pub(crate) fn draft_pick(&mut self, pilot_id: u8, choice: usize) -> Res {
        let war = self.war_prep(|p| p.drafts());
        if !war {
            self.need(Phase::CardDraft)?;
        }
        let i = self.pilot(pilot_id)?;
        if self.s.draft.picks[i].is_some() {
            return Err(EngineError::AlreadyChosen);
        }
        let card = *self.s.draft.offers[i].get(choice).ok_or(EngineError::InvalidChoice)?;
        self.s.draft.picks[i] = Some(choice);
        // In the War Room an upgrade takes the place of a weak card, so the magazine stays the same size.
        let replaced = if war { weakest(self.s, self.c, i, card) } else { None };
        match replaced {
            Some(at) => {
                let old = std::mem::replace(&mut self.s.pilots[i].deck[at], card);
                self.emit(EventKind::CardDrafted { pilot: pilot_id, card, replaced: Some(old) });
            }
            None => {
                self.s.pilots[i].deck.push(card);
                self.emit(EventKind::CardDrafted { pilot: pilot_id, card, replaced: None });
            }
        }
        Ok(())
    }

    fn vote(&mut self, pilot_id: u8, choice: usize) -> Res {
        let war = self.war_prep(|p| p == Prep::Relic);
        if !war {
            self.need(Phase::RelicVote)?;
        }
        let i = self.pilot(pilot_id)?;
        if choice >= self.s.relic_vote.offers.len() {
            return Err(EngineError::InvalidChoice);
        }
        if self.s.relic_vote.votes[i].is_some() {
            return Err(EngineError::AlreadyChosen);
        }
        self.s.relic_vote.votes[i] = Some(choice);
        self.emit(EventKind::RelicVoteCast { pilot: pilot_id });
        if war && self.s.relic_vote.votes.iter().all(Option::is_some) {
            self.count_relics();
        }
        Ok(())
    }

    fn close_vote(&mut self) {
        self.count_relics();
        self.start_wave(self.s.wave + 1);
    }

    pub(crate) fn count_relics(&mut self) {
        if self.s.relic_vote.won.is_some() {
            return;
        }
        let v = &self.s.relic_vote;
        let mut counts = vec![0u32; v.offers.len()];
        for c in v.votes.iter().flatten() {
            counts[*c] += 1;
        }
        let best = counts.iter().copied().max().unwrap_or(0);
        let top: Vec<u8> = v.offers.iter().zip(&counts).filter(|(_, n)| **n == best).map(|(r, _)| *r).collect();
        if !top.is_empty() {
            let r = top[self.s.rng.below(top.len())];
            self.s.relic_vote.won = Some(r);
            self.gain_relic(r);
        }
    }

    fn gain_relic(&mut self, r: u8) {
        let def = &self.c.relics[r as usize];
        self.s.relics.push(r);
        self.s.appearance.visual_attachments.push(def.id.clone());
        self.emit(EventKind::RelicGained { relic: r });
        self.appearance_event(None);
        match def.effect {
            RelicEffect::Repair { plates } => self.repair(plates),
            RelicEffect::Magazines => {
                for p in &mut self.s.pilots {
                    if let Some(st) = p.station {
                        p.deck.extend(&self.c.stations[st as usize].extra);
                    }
                }
            }
            // A charged Special stays charged when the requirement drops.
            _ => {}
        }
    }

    fn force_advance(&mut self) -> Res {
        match self.s.phase {
            Phase::CardDraft => {
                for i in 0..self.s.pilots.len() {
                    if self.s.draft.picks[i].is_none() {
                        let choice = self.s.rng.below(self.s.draft.offers[i].len());
                        self.draft_pick(i as u8, choice)?;
                    }
                }
                self.start_wave(self.s.wave + 1);
                Ok(())
            }
            Phase::RelicVote => {
                self.close_vote();
                Ok(())
            }
            Phase::WarRoom => if self.s.war.as_ref().is_some_and(|w| w.deployment.is_some()) { self.launch() } else { self.deploy() },
            p => Err(EngineError::WrongPhase(p)),
        }
    }
}
