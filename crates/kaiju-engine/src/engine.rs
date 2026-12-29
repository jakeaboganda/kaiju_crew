//! The reducer. Every rule of the game lives here.

use crate::command::Command;
use crate::content::{CardIdx, ContentRegistry, RelicEffect, SpecialKind, Symbol};
use crate::error::EngineError;
use crate::event::{EventKind, Filled, GameEvent, Mvp};
use crate::state::*;

type Res = Result<(), EngineError>;

/// Apply one command. On error the state is untouched.
pub fn apply_command(state: &mut GameState, content: &ContentRegistry, command: Command) -> Result<Vec<GameEvent>, EngineError> {
    let mut next = state.clone();
    let mut e = Eng { s: &mut next, c: content, ev: Vec::new() };
    e.run(command)?;
    let events = e.ev;
    *state = next;
    Ok(events)
}

/// Does any icon on this card fit an open slot of any bucket?
pub fn can_play(state: &GameState, content: &ContentRegistry, card: CardIdx) -> bool {
    state.active_buckets().any(|b| content.card(card).symbols.iter().any(|s| b.accepts(*s)))
}

pub fn can_reload(state: &GameState, pilot: usize) -> bool {
    state.phase == Phase::CombatTurn && (state.hull_plates > 1 || state.mode == Mode::TrainingSim) && state.pilots.get(pilot).is_some_and(|p| p.out_of_cards() && !p.discard.is_empty())
}

fn relic(state: &GameState, content: &ContentRegistry, f: impl Fn(RelicEffect) -> Option<u8>) -> Option<u8> {
    state.relics.iter().find_map(|r| f(content.relics[*r as usize].effect))
}

/// Cards that fill the Special of this crew.
pub fn special_max(state: &GameState, content: &ContentRegistry) -> u8 {
    relic(state, content, |e| if let RelicEffect::SpecialCost { cards } = e { Some(cards) } else { None }).unwrap_or(content.balance.special_max)
}

pub fn special_ready(state: &GameState, content: &ContentRegistry, pilot: usize) -> bool {
    state.pilots.get(pilot).is_some_and(|p| p.station.is_some() && p.special_charge >= special_max(state, content))
}

/// Charged *and* it would change something right now.
pub fn special_usable(state: &GameState, content: &ContentRegistry, pilot: usize) -> bool {
    if state.phase != Phase::CombatTurn || !special_ready(state, content, pilot) {
        return false;
    }
    let Some(st) = state.pilots[pilot].station else { return false };
    match content.stations[st as usize].special {
        SpecialKind::Cleave => state.active_buckets().any(|b| b.accepts(Symbol::Strike)),
        SpecialKind::Fortress => state.active_buckets().any(|b| b.kind == BucketKind::Danger),
        SpecialKind::Reload => state.pilots.iter().any(|p| !p.discard.is_empty()),
        SpecialKind::Overdrive | SpecialKind::Barrage | SpecialKind::Wildcard => state.active_buckets().next().is_some(),
    }
}

/// Something useful can be done without paying a hull plate.
fn free_move(state: &GameState, content: &ContentRegistry) -> bool {
    (0..state.pilots.len()).any(|i| special_usable(state, content, i) || state.pilots[i].hand.iter().any(|h| can_play(state, content, h.card)))
}

/// False once the crew can only watch the clock: no playable card, special or reload.
pub fn anyone_can_act(state: &GameState, content: &ContentRegistry) -> bool {
    free_move(state, content) || (0..state.pilots.len()).any(|i| can_reload(state, i))
}

struct Eng<'a> {
    s: &'a mut GameState,
    c: &'a ContentRegistry,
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
    fn emit(&mut self, kind: EventKind) {
        self.ev.push(GameEvent::plain(kind));
    }

    fn need(&self, phase: Phase) -> Res {
        if self.s.phase == phase { Ok(()) } else { Err(EngineError::WrongPhase(self.s.phase)) }
    }

    fn pilot(&self, id: u8) -> Result<usize, EngineError> {
        if (id as usize) < self.s.pilots.len() { Ok(id as usize) } else { Err(EngineError::UnknownPilot(id)) }
    }

    fn enter(&mut self, phase: Phase) {
        self.s.phase = phase;
        self.emit(EventKind::PhaseChanged { phase });
    }

    fn run(&mut self, command: Command) -> Res {
        match command {
            Command::AddPilot { name } => self.add_pilot(name),
            Command::RemovePilot { pilot_id } => self.remove_pilot(pilot_id),
            Command::ClaimStation { pilot_id, station } => self.claim(pilot_id, &station),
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
            Command::StartSim => self.start_run(Mode::TrainingSim),
            Command::EndBriefing => {
                self.need(Phase::Briefing)?;
                self.start_wave(0);
                Ok(())
            }
            Command::PlayCard { pilot_id, card_instance_id, target_bucket_id } => self.play_card(pilot_id, card_instance_id, target_bucket_id),
            Command::UseSpecial { pilot_id } => self.use_special(pilot_id),
            Command::EmergencyReload { pilot_id } => self.emergency_reload(pilot_id),
            Command::FireChestCannon => self.fire_cannon(),
            Command::ResolveTurn => self.resolve_turn(),
            Command::AdvanceTurn => self.advance_turn(),
            Command::DraftPick { pilot_id, choice } => self.draft_pick(pilot_id, choice),
            Command::RelicVote { pilot_id, choice } => self.vote(pilot_id, choice),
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
        self.s.pilots.push(Pilot::new(name.clone()));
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
        self.s.pilots[i].station = Some(st);
        self.emit(EventKind::StationClaimed { pilot: id, station: st });
        Ok(())
    }

    fn start_run(&mut self, mode: Mode) -> Res {
        self.need(Phase::Lobby)?;
        let n = self.s.pilots.len();
        if n < MIN_PILOTS || self.s.pilots.iter().any(|p| p.station.is_none()) {
            return Err(EngineError::CrewNotReady);
        }
        for p in &mut self.s.pilots {
            if let Some(st) = p.station {
                p.deck = self.c.stations[st as usize].starter.clone();
            }
            p.special_charge = 0;
        }
        self.s.hull_plates = self.c.balance.max_plates;
        self.emit(EventKind::RunStarted { player_count: n as u8 });
        self.s.mode = mode;
        if mode == Mode::TrainingSim {
            self.start_wave(0);
        } else if self.s.briefing_enabled {
            self.enter(Phase::Briefing);
            self.emit(EventKind::BriefingStarted);
        } else {
            self.start_wave(0);
        }
        Ok(())
    }

    fn rematch(&mut self) -> Res {
        if !self.s.is_over() {
            return Err(EngineError::WrongPhase(self.s.phase));
        }
        self.back_to_lobby();
        Ok(())
    }

    /// Same crew, same seats, same Titan; everything else starts over.
    fn back_to_lobby(&mut self) {
        let mut fresh = GameState::new(self.s.seed, self.c);
        // Carry the random stream on, so the second run is not a copy of the first.
        fresh.rng = self.s.rng.clone();
        fresh.next_instance_id = self.s.next_instance_id;
        fresh.next_bucket_id = self.s.next_bucket_id;
        fresh.briefing_enabled = false;
        fresh.sim_done = self.s.sim_done || self.s.mode == Mode::TrainingSim;
        fresh.pilots = self.s.pilots.iter().map(|p| Pilot { station: p.station, ..Pilot::new(p.name.clone()) }).collect();
        fresh.appearance = self.s.appearance.clone();
        fresh.appearance.visual_attachments.clear();
        fresh.appearance.unlocked_trophies.clear();
        fresh.appearance.evolution_tiers.clear();
        *self.s = fresh;
        self.enter(Phase::Lobby);
        self.appearance_event(None);
    }

    // ------------------------------------------------------------------ waves and turns

    fn start_wave(&mut self, wave: usize) {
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
        self.deal_magazines();
        self.enter(Phase::CombatTurn);
        self.emit(EventKind::WaveStarted { wave: wave as u8 });
        if self.s.mode == Mode::TrainingSim {
            self.start_sim_step(1);
            return;
        }
        // Part buckets are drawn from the whole crew's decks: every station has work on them.
        let row = def.row(self.s.pilots.len());
        for (i, p) in def.parts.iter().enumerate() {
            if p.active {
                self.open_bucket(BucketKind::Part, Some(i as u8), p.name.clone(), row.part, p.locked);
            }
        }
        self.start_turn();
    }

    /// Every pilot starts from a fresh shuffle of the cards they own.
    fn deal_magazines(&mut self) {
        let quick = relic(self.s, self.c, |e| if let RelicEffect::QuickLoad { cards } = e { Some(cards) } else { None }).unwrap_or(0) as usize;
        for i in 0..self.s.pilots.len() {
            let mut pile: Vec<CardInstance> = Vec::new();
            let magazine = self.s.pilots[i].station.map(|st| self.c.stations[st as usize].extra.as_slice()).unwrap_or_default();
            for card in self.s.pilots[i].deck.iter().chain(magazine.iter().cycle().take(quick)) {
                pile.push(CardInstance { id: self.s.next_instance_id, card: *card });
                self.s.next_instance_id += 1;
            }
            self.s.rng.shuffle(&mut pile);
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
                self.open_bucket(BucketKind::Part, Some(0), "Jaws".into(), (n + 2).max(4), false);
            }
            3 => {
                self.deal_magazines();
                let id = self.open_bucket(BucketKind::Core, None, "EXPOSED CORE".into(), 2 * n + 2, false);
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
        self.s.wave_turn += 1;
        self.s.total_turns += 1;
        self.s.buckets.retain(|b| b.kind != BucketKind::Danger && !b.is_clear());
        let step = self.s.sim_step;
        self.emit(EventKind::TurnStarted { turn: self.s.total_turns, wave_turn: self.s.wave_turn, dangers: u8::from(step != 2), dual: false, locks: false });
        if step != 2 {
            let def = &self.c.waves[0];
            let (part, name) = if step == 1 { (Some(0), &def.parts[0].attack) } else { (None, &def.body_attacks[0]) };
            self.open_bucket(BucketKind::Danger, part, name.clone(), self.s.pilots.len().clamp(2, 4) + usize::from(step == 3), false);
        }
        if step == 3 {
            // Every trigger is hot, again on every retry.
            for i in 0..self.s.pilots.len() {
                self.charge(i, special_max(self.s, self.c));
            }
        }
        self.deal_live_hands();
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
        let t = tally(self.s.pilots.iter().flat_map(|p| p.hand.iter().chain(&p.draw_pile)).flat_map(|i| c.card(i.card).symbols.iter().copied()));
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

    fn open_bucket(&mut self, kind: BucketKind, part: Option<u8>, name: String, size: usize, locked: bool) -> u32 {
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
        // Dangers lean towards shields, the Kaiju's body towards strikes.
        let bias = match kind {
            BucketKind::Danger => [2, 4, 2, 3],
            _ => [5, 2, 4, 2],
        };
        let groups = if locked && size >= 2 {
            let first = (size / 3).max(1);
            let a = self.pick_symbols(first, bias, &mut supply, None);
            let avoid = a.first().copied().filter(|_| supply.iter().filter(|x| **x > 0).count() > 1);
            let b = self.pick_symbols(size - first, bias, &mut supply, avoid);
            vec![a, b]
        } else {
            vec![self.pick_symbols(size, bias, &mut supply, None)]
        };
        let id = self.s.next_bucket_id;
        self.s.next_bucket_id += 1;
        let stages = groups.into_iter().map(|g| Stage { slots: g.into_iter().map(|symbol| Slot { symbol, fill: None }).collect() }).collect();
        self.s.buckets.push(Bucket { id, kind, part, name, stages, cleared_by: None });
        id
    }

    fn start_turn(&mut self) {
        self.s.wave_turn += 1;
        self.s.total_turns += 1;
        self.s.buckets.retain(|b| b.kind != BucketKind::Danger && !b.is_clear());
        let def = &self.c.waves[self.s.wave];
        let row = def.row(self.s.pilots.len());
        let Some(k) = self.s.kaiju.clone() else { return };
        let alive: Vec<usize> = (0..k.parts.len()).filter(|i| k.parts[*i].active && !k.parts[*i].broken).collect();
        let broken = k.parts.iter().any(|p| p.active && p.broken);
        let dual = def.dual_dangers && broken;
        let phase2_now = dual && !k.phase2;
        let count = if dual { 2 } else { 1 };
        // Attackers rotate through the surviving parts, then the body.
        let mut attackers: Vec<(Option<u8>, String)> = Vec::new();
        for j in 0..count {
            if j < alive.len() {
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
        let size = if dual { row.dual } else { row.danger };
        self.emit(EventKind::TurnStarted { turn: self.s.total_turns, wave_turn: self.s.wave_turn, dangers: count as u8, dual, locks: def.danger_locks });
        if phase2_now {
            self.emit(EventKind::Phase2Triggered);
        }
        let mut dangers = Vec::new();
        for (part, name) in attackers {
            dangers.push(self.open_bucket(BucketKind::Danger, part, name, size, def.danger_locks));
        }
        if alive.is_empty() && !k.core_exposed {
            let id = self.open_bucket(BucketKind::Core, None, "EXPOSED CORE".into(), row.core, false);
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
        self.deal_live_hands();
    }

    // ------------------------------------------------------------------ filling slots

    /// Put one icon into the first matching open slot of a bucket.
    fn fill(&mut self, bucket: u32, symbol: Symbol, fill: Fill) -> Option<Filled> {
        let b = self.s.buckets.iter_mut().find(|b| b.id == bucket)?;
        let stage = b.open_stage()?;
        let slot = b.stages[stage].slots.iter().position(|s| s.fill.is_none() && (symbol == Symbol::Wild || s.symbol == symbol))?;
        b.stages[stage].slots[slot].fill = Some(fill);
        Some(Filled { bucket, kind: b.kind, part: b.part, stage: stage as u8, slot: slot as u8, symbol: b.stages[stage].slots[slot].symbol, spilled: fill.spilled })
    }

    fn fill_any(&mut self, bucket: u32, fill: Fill) -> Option<Filled> {
        self.fill(bucket, Symbol::Wild, fill)
    }

    /// Unlocks, clears and everything a clear pays out.
    fn after_fill(&mut self, bucket: u32, stage: u8, fill: Fill) {
        let Some(b) = self.s.buckets.iter_mut().find(|b| b.id == bucket) else { return };
        if !b.stages[stage as usize].is_clear() {
            return;
        }
        if !b.is_clear() {
            self.emit(EventKind::StageUnlocked { bucket, stage: stage + 1, by: fill.pilot });
            return;
        }
        b.cleared_by = fill.pilot;
        let (kind, part) = (b.kind, b.part);
        self.emit(EventKind::BucketCleared { bucket, kind, part, by: fill.pilot, via: fill.via });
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

    /// Danger with the fewest slots left that takes `symbol` (any symbol when `None`).
    fn best_danger(&self, symbol: Option<Symbol>) -> Option<u32> {
        self.s.active_buckets().filter(|b| b.kind == BucketKind::Danger && symbol.is_none_or(|s| b.accepts(s))).min_by_key(|b| (b.left(), b.id)).map(|b| b.id)
    }

    /// Part / core bucket closest to complete that takes `symbol`.
    fn best_body_bucket(&self, symbol: Option<Symbol>) -> Option<u32> {
        self.s
            .active_buckets()
            .filter(|b| b.kind != BucketKind::Danger && symbol.is_none_or(|s| b.accepts(s)))
            .max_by_key(|b| (b.filled() * 1000 / b.total().max(1), std::cmp::Reverse(b.id)))
            .map(|b| b.id)
    }

    fn play_card(&mut self, pilot_id: u8, instance: u32, target: u32) -> Res {
        self.need(Phase::CombatTurn)?;
        let i = self.pilot(pilot_id)?;
        let at = self.s.pilots[i].hand.iter().position(|h| h.id == instance).ok_or(EngineError::CardNotInHand(instance))?;
        let b = self.s.bucket(target).filter(|b| !b.is_clear()).ok_or(EngineError::NoSuchBucket)?;
        let inst = self.s.pilots[i].hand[at];
        let card = self.c.card(inst.card).clone();
        if !card.symbols.iter().any(|s| b.accepts(*s)) {
            return Err(EngineError::NoMatch);
        }
        self.s.pilots[i].hand.remove(at);
        self.s.pilots[i].discard.push(inst);

        // Exact icons before Wilds, target first. Clearing a front stage opens the next one, and the
        // rest of the same card carries on into it.
        let mut left: Vec<Symbol> = card.symbols.clone();
        left.sort_by_key(|s| *s == Symbol::Wild);
        let mut fills = Vec::new();
        let slot = self.ev.len();
        let own = Fill { pilot: Some(pilot_id), spilled: false, via: FillVia::Card };
        while let Some(k) = left.iter().position(|s| self.s.bucket(target).is_some_and(|b| b.accepts(*s))) {
            let sym = left.remove(k);
            if let Some(f) = self.fill(target, sym, own) {
                fills.push(f);
                self.after_fill(target, f.stage, own);
            }
        }
        // Whatever is left helps where it is needed most.
        let spill = Fill { spilled: true, ..own };
        let mut wasted = 0;
        for sym in left {
            match self.best_danger(Some(sym)).or_else(|| self.best_body_bucket(Some(sym))) {
                Some(id) => {
                    if let Some(f) = self.fill(id, sym, spill) {
                        fills.push(f);
                        self.after_fill(id, f.stage, spill);
                    }
                }
                None => wasted += 1,
            }
        }
        // The play itself comes before its consequences in the stream.
        self.ev.insert(slot, GameEvent::plain(EventKind::CardPlayed { pilot: pilot_id, card: inst.card, instance, target_bucket: target, fills }));
        if wasted > 0 {
            self.emit(EventKind::IconsWasted { pilot: pilot_id, count: wasted });
        }
        if card.reload > 0 {
            self.recycle(i, card.reload as usize, Some(instance));
        }
        self.charge(i, 1 + card.charge);
        self.refill(i);
        self.settle();
        Ok(())
    }

    fn charge(&mut self, i: usize, n: u8) {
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
            let live = |c: &CardInstance, s: &GameState| can_play(s, self.c, c.card);
            let p = &self.s.pilots[i];
            if p.hand.is_empty() || p.hand.iter().any(|c| live(c, self.s)) {
                continue;
            }
            if let Some(at) = p.draw_pile.iter().rposition(|c| live(c, self.s)) {
                let p = &mut self.s.pilots[i];
                std::mem::swap(&mut p.draw_pile[at], &mut p.hand[0]);
                self.emit(EventKind::HandCycled { pilot: i as u8 });
            }
        }
        self.reroute();
    }

    /// The crew can never be painted into a corner: while anybody holds a card but nothing at all can
    /// be done, one open slot changes into an icon somebody has.
    fn reroute(&mut self) {
        if self.s.active_buckets().next().is_none() || free_move(self.s, self.c) {
            return;
        }
        let c = self.c;
        let held = tally(self.s.pilots.iter().flat_map(|p| &p.hand).flat_map(|h| c.card(h.card).symbols.iter().copied()));
        let Some(to) = self.s.rng.weighted(&held).map(|i| Symbol::BASE[i]) else { return };
        let Some(id) = self.best_danger(None).or_else(|| self.best_body_bucket(None)) else { return };
        let Some(b) = self.s.buckets.iter_mut().find(|b| b.id == id) else { return };
        let Some(stage) = b.open_stage() else { return };
        let Some(slot) = b.stages[stage].slots.iter().position(|s| s.fill.is_none()) else { return };
        b.stages[stage].slots[slot].symbol = to;
        self.emit(EventKind::SlotRerouted { bucket: id, stage: stage as u8, slot: slot as u8, symbol: to });
    }

    fn settle(&mut self) {
        if let Some(by) = self.s.buckets.iter().find(|b| b.kind == BucketKind::Core && b.is_clear()).map(|b| b.cleared_by) {
            // The wave is won, whatever else is still open.
            self.emit(EventKind::CoreShattered { by });
            if self.s.mode == Mode::TrainingSim {
                self.s.sim_step = 4;
            }
            self.enter(Phase::ChestCannon);
        } else if self.s.all_clear() {
            self.emit(EventKind::AllClear);
        } else {
            self.deal_live_hands();
        }
    }

    fn use_special(&mut self, pilot_id: u8) -> Res {
        self.need(Phase::CombatTurn)?;
        let i = self.pilot(pilot_id)?;
        if !special_ready(self.s, self.c, i) {
            return Err(EngineError::SpecialNotReady);
        }
        if !special_usable(self.s, self.c, i) {
            return Err(EngineError::SpecialNoEffect);
        }
        let Some(st) = self.s.pilots[i].station else { return Err(EngineError::SpecialNotReady) };
        let special = self.c.stations[st as usize].special;
        let k = self.c.balance.specials;
        self.s.pilots[i].special_charge = 0;
        self.emit(EventKind::SpecialUsed { pilot: pilot_id, special });
        self.emit(EventKind::SpecialCharged { pilot: pilot_id, charge: 0, max: special_max(self.s, self.c) });
        let own = Fill { pilot: Some(pilot_id), spilled: false, via: FillVia::Special };
        let active: Vec<u32> = self.s.active_buckets().map(|b| b.id).collect();
        let mut plan: Vec<(u32, Symbol)> = Vec::new();
        match special {
            SpecialKind::Cleave => plan = self.open_slots(&active, Symbol::Strike),
            SpecialKind::Overdrive => {
                self.emit(EventKind::ClockExtended { ms: k.overdrive_ms });
                plan = self.open_slots(&active, Symbol::Thrust);
            }
            SpecialKind::Barrage => plan = active.iter().map(|b| (*b, Symbol::Wild)).collect(),
            SpecialKind::Fortress => {
                // The danger that needs the most help.
                let worst = self.s.active_buckets().filter(|b| b.kind == BucketKind::Danger).max_by_key(|b| (b.left(), std::cmp::Reverse(b.id))).map(|b| (b.id, b.left()));
                if let Some((id, left)) = worst {
                    plan = vec![(id, Symbol::Wild); left];
                }
            }
            SpecialKind::Reload => {
                for j in 0..self.s.pilots.len() {
                    self.recycle(j, k.reload_cards, None);
                    self.refill(j);
                }
            }
            SpecialKind::Wildcard => {
                self.emit(EventKind::ClockExtended { ms: k.wildcard_ms });
                for _ in 0..k.wildcard_slots {
                    if let Some(id) = self.best_danger(None).or_else(|| self.best_body_bucket(None)) {
                        self.fill_all(&[(id, Symbol::Wild)], own);
                    }
                }
            }
        }
        self.fill_all(&plan, own);
        self.settle();
        Ok(())
    }

    /// One entry per unlocked empty slot showing `symbol`, taken before anything is filled.
    fn open_slots(&self, buckets: &[u32], symbol: Symbol) -> Vec<(u32, Symbol)> {
        buckets.iter().filter_map(|id| self.s.bucket(*id)).flat_map(|b| b.open_symbols().filter(|s| *s == symbol).map(|s| (b.id, s)).collect::<Vec<_>>()).collect()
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
        self.need(Phase::CombatTurn)?;
        let i = self.pilot(pilot_id)?;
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
        if self.s.mode == Mode::Live {
            self.lose_plate();
        }
        self.settle();
        Ok(())
    }

    fn lose_plate(&mut self) {
        self.s.hull_plates = self.s.hull_plates.saturating_sub(1);
        self.emit(EventKind::HullChanged { plates: self.s.hull_plates, delta: -1 });
        if self.s.hull_plates == 1 {
            self.emit(EventKind::LastPlate);
        }
    }

    fn repair(&mut self, n: u8) {
        let before = self.s.hull_plates;
        self.s.hull_plates = (before + n).min(self.c.balance.max_plates);
        let delta = self.s.hull_plates - before;
        if delta > 0 {
            self.emit(EventKind::HullChanged { plates: self.s.hull_plates, delta: delta as i8 });
        }
    }

    fn fire_cannon(&mut self) -> Res {
        self.need(Phase::ChestCannon)?;
        let core = self.s.buckets.iter().find(|b| b.kind == BucketKind::Core);
        let (by, mvp) = (core.and_then(|b| b.cleared_by), core.and_then(|b| self.mvp(b)));
        self.emit(EventKind::TurnResolving { turn: self.s.total_turns, all_clear: true });
        self.enter(Phase::TurnClimax);
        self.emit(EventKind::ChestCannonFired);
        if let Some(k) = &mut self.s.kaiju {
            k.dead = true;
        }
        self.emit(EventKind::CoreDestroyed { by, mvp });
        Ok(())
    }

    /// Who gets the credit, and so whose signature move the Titan performs.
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
        let all_clear = self.s.all_clear();
        self.emit(EventKind::TurnResolving { turn: self.s.total_turns, all_clear });
        self.enter(Phase::TurnClimax);
        let def = &self.c.waves[self.s.wave];
        let done: Vec<(u8, Option<u8>, Option<Mvp>)> = self.s.buckets.iter().filter(|b| b.kind == BucketKind::Part && b.is_clear()).filter_map(|b| b.part.map(|p| (p, b.cleared_by, self.mvp(b)))).collect();
        for (part, by, mvp) in done {
            if let Some(k) = &mut self.s.kaiju {
                k.parts[part as usize].broken = true;
            }
            // A hologram leaves no salvage.
            let graft = def.parts[part as usize].graft_id.clone().filter(|_| self.s.mode == Mode::Live);
            self.emit(EventKind::PartBroken { part, by, salvage: graft.is_some(), mvp });
            if let Some(graft) = graft
                && !self.s.appearance.unlocked_trophies.contains(&graft)
            {
                self.s.appearance.unlocked_trophies.push(graft.clone());
                self.emit(EventKind::TrophyUnlocked { graft });
            }
        }
        let dangers: Vec<(u32, Option<u8>, String, bool, Option<Mvp>)> = self.s.buckets.iter().filter(|b| b.kind == BucketKind::Danger).map(|b| (b.id, b.part, b.name.clone(), b.is_clear(), self.mvp(b))).collect();
        let blocked = dangers.iter().filter(|d| d.3).count();
        for (bucket, part, name, _, mvp) in dangers.iter().filter(|d| d.3) {
            self.emit(EventKind::DangerBlocked { bucket: *bucket, part: *part, name: name.clone(), mvp: mvp.clone() });
        }
        if blocked == dangers.len() && blocked > 0 {
            self.emit(EventKind::PerfectBlock { dangers: blocked as u8 });
        }
        for (bucket, part, name, ..) in dangers.into_iter().filter(|d| !d.3) {
            if self.s.mode == Mode::TrainingSim {
                self.emit(EventKind::SimulatedHit { bucket, part, name });
                continue;
            }
            if self.s.hull_plates == 0 {
                break;
            }
            self.emit(EventKind::EnemyAttack { bucket, part, name, plates: 1 });
            self.lose_plate();
        }
        Ok(())
    }

    fn advance_turn(&mut self) -> Res {
        match self.s.phase {
            Phase::WaveOutro => {
                self.open_hangar();
                return Ok(());
            }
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
            if self.s.mode == Mode::Live && self.s.wave + 1 == self.c.waves.len() {
                self.s.won = true;
                self.end_run(true);
            }
        } else if self.s.hull_plates == 0 {
            self.enter(Phase::Defeat);
            self.end_run(false);
        } else if self.s.mode == Mode::TrainingSim {
            self.next_sim_turn();
        } else {
            self.enter(Phase::CombatTurn);
            self.start_turn();
        }
        Ok(())
    }

    fn end_run(&mut self, victory: bool) {
        self.emit(EventKind::RunEnded { victory, total_turns: self.s.total_turns, plates: self.s.hull_plates, wave: self.s.wave as u8 });
    }

    /// The doors open on the hangar.
    fn open_hangar(&mut self) {
        let wave = self.s.wave;
        // Trophies and evolution tiers bolt themselves on: nobody has to manage them.
        let mut changed = false;
        for g in self.s.appearance.unlocked_trophies.clone() {
            if !self.s.appearance.visual_attachments.contains(&g) {
                self.s.appearance.visual_attachments.push(g);
                changed = true;
            }
        }
        if let Some(tier) = self.c.balance.evolutions.get(&(wave + 1).to_string()) {
            self.s.appearance.evolution_tiers.push(tier.clone());
            self.emit(EventKind::EvolutionApplied { tier: tier.clone() });
            changed = true;
        }
        if changed {
            self.appearance_event(None);
        }
        if wave.is_multiple_of(2) {
            self.offer_draft();
        } else {
            self.offer_relics();
        }
    }

    // ------------------------------------------------------------------ hangars

    fn offer_draft(&mut self) {
        let mut offers = Vec::new();
        for i in 0..self.s.pilots.len() {
            let mut pool = self.s.pilots[i].station.map(|st| self.c.stations[st as usize].draft.clone()).unwrap_or_default();
            self.s.rng.shuffle(&mut pool);
            pool.truncate(self.c.balance.draft_choices);
            offers.push(pool);
        }
        self.s.draft = DraftState { picks: vec![None; offers.len()], offers };
        self.enter(Phase::CardDraft);
    }

    fn offer_relics(&mut self) {
        self.repair(self.c.balance.hangar_repair);
        let max = self.c.balance.max_plates;
        let mut pool: Vec<u8> = (0..self.c.relics.len() as u8)
            .filter(|r| !self.s.relics.contains(r))
            // A repair nobody needs is not a choice.
            .filter(|r| !matches!(self.c.relics[*r as usize].effect, RelicEffect::Repair { .. }) || self.s.hull_plates < max)
            .collect();
        self.s.rng.shuffle(&mut pool);
        pool.truncate(self.c.balance.relic_choices);
        self.s.relic_vote = RelicVoteState { offers: pool, votes: vec![None; self.s.pilots.len()] };
        self.enter(Phase::RelicVote);
    }

    fn draft_pick(&mut self, pilot_id: u8, choice: usize) -> Res {
        self.need(Phase::CardDraft)?;
        let i = self.pilot(pilot_id)?;
        if self.s.draft.picks[i].is_some() {
            return Err(EngineError::AlreadyChosen);
        }
        let card = *self.s.draft.offers[i].get(choice).ok_or(EngineError::InvalidChoice)?;
        self.s.draft.picks[i] = Some(choice);
        self.s.pilots[i].deck.push(card);
        self.emit(EventKind::CardDrafted { pilot: pilot_id, card });
        Ok(())
    }

    fn vote(&mut self, pilot_id: u8, choice: usize) -> Res {
        self.need(Phase::RelicVote)?;
        let i = self.pilot(pilot_id)?;
        if choice >= self.s.relic_vote.offers.len() {
            return Err(EngineError::InvalidChoice);
        }
        if self.s.relic_vote.votes[i].is_some() {
            return Err(EngineError::AlreadyChosen);
        }
        self.s.relic_vote.votes[i] = Some(choice);
        self.emit(EventKind::RelicVoteCast { pilot: pilot_id });
        Ok(())
    }

    fn close_vote(&mut self) {
        let v = &self.s.relic_vote;
        let mut counts = vec![0u32; v.offers.len()];
        for c in v.votes.iter().flatten() {
            counts[*c] += 1;
        }
        let best = counts.iter().copied().max().unwrap_or(0);
        let top: Vec<u8> = v.offers.iter().zip(&counts).filter(|(_, n)| **n == best).map(|(r, _)| *r).collect();
        if !top.is_empty() {
            let r = top[self.s.rng.below(top.len())];
            self.gain_relic(r);
        }
        self.start_wave(self.s.wave + 1);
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
            p => Err(EngineError::WrongPhase(p)),
        }
    }
}
