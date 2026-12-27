//! The reducer: `apply_command` and every rule it needs.

use crate::command::{Command, HangarChoice, UpgradeMode};
use crate::content::{CardIdx, ContentRegistry, Keyword, RelicEffect, RelicIdx};
use crate::effects::{EffectOp, PerfectBlockTrigger, PowerEffect};
use crate::error::EngineError;
use crate::event::{CameraPreset, CinematicCue, DamageSource, EventKind, GameEvent, RelicSource, SyncReason, Vfx};
use crate::state::{
    Callout, CardInstance, DeckCard, DraftState, GameState, HangarState, KaijuState, PartState, Phase, Pilot, RelicVoteState, TurnState, CORE_TARGET,
    MAX_PILOTS, MIN_PILOTS,
};

/// Apply one command. On `Err` the state is unchanged.
pub fn apply_command(state: &mut GameState, content: &ContentRegistry, command: Command) -> Result<Vec<GameEvent>, EngineError> {
    let mut eng = Engine { s: state, c: content, ev: Vec::new() };
    eng.dispatch(command)?;
    Ok(eng.ev)
}

/// One pending enemy attack as it would land right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IncomingAttack {
    pub part: u8,
    pub damage: i32,
    pub pierce: bool,
    pub evaded: bool,
}

/// Scaled damage of a part's current intent before Stagger / Hijack (0 for charges).
pub fn intent_damage(state: &GameState, content: &ContentRegistry, part: usize) -> i32 {
    let Some(k) = &state.kaiju else { return 0 };
    let Some(p) = k.parts.get(part) else { return 0 };
    let def = &content.waves[k.wave].parts[part];
    let intent = &def.intents[p.intent_index % def.intents.len()];
    if intent.damage <= 0 {
        return 0;
    }
    let mut dmg = content.balance.kaiju_damage(intent.damage, state.player_count(), k.wave);
    if k.phase2 {
        dmg += content.balance.phase2_bonus_damage;
    }
    dmg
}

/// Every unbroken part's attack after Stagger, Hijack Frequency and Evade Thrusters.
pub fn incoming_attacks(state: &GameState, content: &ContentRegistry) -> Vec<IncomingAttack> {
    let Some(k) = &state.kaiju else { return Vec::new() };
    let mut out = Vec::with_capacity(k.parts.len());
    for (i, p) in k.parts.iter().enumerate() {
        if p.broken {
            continue;
        }
        let def = &content.waves[k.wave].parts[i];
        let intent = &def.intents[p.intent_index % def.intents.len()];
        let base = intent_damage(state, content, i);
        let dmg = base
            .saturating_sub(p.stagger * content.balance.stagger_damage_reduction)
            .saturating_sub(state.turn.reduce_all_incoming)
            .max(0);
        out.push(IncomingAttack { part: i as u8, damage: dmg, pierce: intent.pierce, evaded: false });
    }
    if state.turn.evade
        && let Some(max) = out.iter_mut().filter(|a| a.damage > 0).max_by_key(|a| a.damage)
    {
        max.damage /= 2;
        max.evaded = true;
    }
    out
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Target {
    Part(usize),
    Core,
}

#[derive(Clone, Copy)]
enum LockMode {
    Consume(i32),
    Check(i32),
    Ignore,
}

struct CardCtx {
    pilot: u8,
    is_attack: bool,
    target: Target,
    target_pilot: Option<u8>,
    extra_card: Option<u32>,
    /// Card-wide flat damage applied to the first hit only.
    card_flat: i32,
    redline_per_hit: i32,
    /// First `Shield` op bonus.
    shield_bonus: i32,
    shield_at_start: i32,
    parts_hit: u8,
    breaks: u32,
    synergy: Option<SyncReason>,
}

struct Engine<'a> {
    s: &'a mut GameState,
    c: &'a ContentRegistry,
    ev: Vec<GameEvent>,
}

impl<'a> Engine<'a> {
    fn emit(&mut self, kind: EventKind) {
        self.ev.push(GameEvent::plain(kind));
    }
    fn emit_cue(&mut self, kind: EventKind, cue: CinematicCue) {
        self.ev.push(GameEvent { kind, cue: Some(cue) });
    }
    fn n(&self) -> usize {
        self.s.pilots.len()
    }
    fn pilot(&self, id: u8) -> Result<&Pilot, EngineError> {
        self.s.pilots.get(id as usize).ok_or(EngineError::UnknownPilot(id))
    }
    fn require(&self, phase: Phase) -> Result<(), EngineError> {
        if self.s.phase == phase { Ok(()) } else { Err(EngineError::WrongPhase(self.s.phase)) }
    }
    fn set_phase(&mut self, phase: Phase) {
        if self.s.phase != phase {
            self.s.phase = phase;
            self.emit(EventKind::PhaseChanged { phase });
        }
    }

    fn impact_cue(&self, vfx: Vfx, camera: CameraPreset, damage: i32) -> CinematicCue {
        let cin = &self.c.balance.cinematics;
        let t = (damage.max(0) as f32 / cin.heavy_hit_damage.max(1) as f32).min(1.0);
        CinematicCue {
            vfx,
            camera_preset: camera,
            hitstop_ms: (cin.hitstop_min_ms as f32 + (cin.hitstop_max_ms - cin.hitstop_min_ms) as f32 * t) as u16,
            camera_shake: 0.25 + 0.75 * t,
            time_scale_burst: cin.burst_time_scale,
        }
    }

    // ------------------------------------------------------------ dispatch

    fn dispatch(&mut self, command: Command) -> Result<(), EngineError> {
        match command {
            Command::AddPilot { name } => self.add_pilot(name),
            Command::RemovePilot { pilot_id } => self.remove_pilot(pilot_id),
            Command::ClaimStation { pilot_id, station } => self.claim_station(pilot_id, &station),
            Command::UpdateAppearance { pilot_id, patch } => {
                self.require(Phase::Lobby)?;
                let station = self.pilot(pilot_id)?.station.map(|i| self.c.stations[i as usize].id.clone());
                self.s.appearance.apply_patch(self.c, &patch, station.as_deref())?;
                let appearance = Box::new(self.s.appearance.clone());
                self.emit(EventKind::AppearanceUpdated { pilot: Some(pilot_id), appearance });
                Ok(())
            }
            Command::StartRun => self.start_run(),
            Command::PlayCard { pilot_id, card_instance_id, target_part_id, target_pilot_id, extra_card_instance_id } => {
                self.play_card(pilot_id, card_instance_id, target_part_id, target_pilot_id, extra_card_instance_id)
            }
            Command::EndTurnReady { pilot_id } => {
                if !matches!(self.s.phase, Phase::CombatTurn | Phase::Hangar) {
                    return Err(EngineError::WrongPhase(self.s.phase));
                }
                self.pilot(pilot_id)?;
                if !self.s.pilots[pilot_id as usize].ready {
                    self.s.pilots[pilot_id as usize].ready = true;
                    self.emit(EventKind::PilotReady { pilot: pilot_id });
                }
                if self.s.phase == Phase::Hangar && self.s.pilots.iter().all(|p| p.ready) {
                    self.finish_hangar();
                }
                Ok(())
            }
            Command::ResolveTurn => {
                self.require(Phase::CombatTurn)?;
                self.resolve_turn();
                Ok(())
            }
            Command::AdvanceTurn => {
                self.require(Phase::TurnClimax)?;
                self.set_phase(Phase::CombatTurn);
                self.start_turn();
                self.check_wave_end();
                Ok(())
            }
            Command::TriggerSync { pilot_id } => self.trigger_sync(pilot_id),
            Command::DraftPick { pilot_id, choice } => self.draft_pick(pilot_id, choice),
            Command::RelicVote { pilot_id, choice } => self.relic_vote(pilot_id, choice),
            Command::HangarChoice { pilot_id, choice } => self.hangar_choice(pilot_id, choice),
            Command::ApplyEvolution { pilot_id, tier_id } => self.apply_evolution(pilot_id, tier_id),
            Command::AttachTrophy { pilot_id, graft_id } => self.attach_trophy(pilot_id, graft_id),
            Command::ForceAdvance => self.force_advance(),
        }
    }

    // ------------------------------------------------------------ lobby

    fn add_pilot(&mut self, name: String) -> Result<(), EngineError> {
        self.require(Phase::Lobby)?;
        if self.n() >= MAX_PILOTS {
            return Err(EngineError::LobbyFull);
        }
        let clean: String = name.trim().chars().filter(|c| !c.is_control()).take(16).collect();
        let pilot = self.n() as u8;
        let name = if clean.is_empty() { format!("PILOT-{}", pilot + 1) } else { clean };
        self.s.pilots.push(Pilot::new(name.clone()));
        self.emit(EventKind::PilotJoined { pilot, name });
        Ok(())
    }

    fn remove_pilot(&mut self, pilot: u8) -> Result<(), EngineError> {
        self.require(Phase::Lobby)?;
        self.pilot(pilot)?;
        let removed = self.s.pilots.remove(pilot as usize);
        if let Some(st) = removed.station {
            self.s.appearance.station_weapons.remove(&self.c.stations[st as usize].id);
        }
        self.emit(EventKind::PilotLeft { pilot });
        Ok(())
    }

    fn claim_station(&mut self, pilot: u8, station: &str) -> Result<(), EngineError> {
        self.require(Phase::Lobby)?;
        self.pilot(pilot)?;
        let idx = self.c.station_idx(station).ok_or_else(|| EngineError::UnknownStation(station.to_string()))?;
        if self.s.pilots.iter().enumerate().any(|(i, p)| i != pilot as usize && p.station == Some(idx)) {
            return Err(EngineError::StationTaken);
        }
        if let Some(old) = self.s.pilots[pilot as usize].station
            && old != idx
        {
            self.s.appearance.station_weapons.remove(&self.c.stations[old as usize].id);
        }
        self.s.pilots[pilot as usize].station = Some(idx);
        self.emit(EventKind::StationClaimed { pilot, station: idx });
        Ok(())
    }

    fn start_run(&mut self) -> Result<(), EngineError> {
        self.require(Phase::Lobby)?;
        let n = self.n();
        if !(MIN_PILOTS..=MAX_PILOTS).contains(&n) || self.s.pilots.iter().any(|p| p.station.is_none()) {
            return Err(EngineError::CrewNotReady);
        }
        let row = *self.c.balance.row(n).ok_or(EngineError::UnsupportedPlayerCount(n))?;
        self.s.titan.max_hull = row.starting_hull;
        self.s.titan.hull = row.starting_hull;
        self.s.titan.redline_threshold = row.redline_threshold;
        self.s.titan.sync = 0;
        self.s.titan.sync_ready = false;
        for p in &mut self.s.pilots {
            let Some(st) = p.station else { continue };
            let station = &self.c.stations[st as usize];
            p.deck = station.starter.iter().map(|&card| DeckCard { card, bonus_damage: 0, bonus_shield: 0 }).collect();
            if !self.s.appearance.station_weapons.contains_key(&station.id)
                && let Some(w) = self.c.cosmetics.station_weapons.iter().find(|w| w.station == station.id)
            {
                self.s.appearance.station_weapons.insert(station.id.clone(), w.id.clone());
            }
        }
        self.emit(EventKind::RunStarted { player_count: n as u8 });
        let appearance = Box::new(self.s.appearance.clone());
        self.emit(EventKind::AppearanceUpdated { pilot: None, appearance });
        self.start_wave(0);
        Ok(())
    }

    // ------------------------------------------------------------ waves & turns

    fn new_instance(&mut self, card: CardIdx) -> CardInstance {
        let id = self.s.next_instance_id;
        self.s.next_instance_id += 1;
        CardInstance { id, card, bonus_damage: 0, bonus_shield: 0, retain_bonus: 0, cost_override: None, temporary: false, force_exhaust: false, flicked_from: None }
    }

    fn start_wave(&mut self, wave: usize) {
        let n = self.n();
        let def = &self.c.waves[wave];
        let core = self.c.balance.kaiju_hp(def.base_core_hp, n, wave);
        let parts = def
            .parts
            .iter()
            .map(|p| {
                let hp = self.c.balance.kaiju_hp(p.base_hp, n, wave);
                PartState { hp, max_hp: hp, broken: false, intent_index: 0, lock_on: Vec::new(), stagger: 0, stagger_by: None, toppled: false, toppled_by: None, marks: Vec::new(), jam_cancelled: false, jam_targets: Vec::new() }
            })
            .collect();
        self.s.wave = wave;
        self.s.kaiju = Some(KaijuState { wave, core_hp: core, core_max: core, parts, phase2: false });
        self.s.wave_turn = 0;
        self.s.low_hull_triggered = false;
        self.s.titan.heat = 0;
        self.s.titan.shield = 0;
        self.s.titan.carry_shield_cap = 0;
        self.s.turn = TurnState::default();
        for i in 0..n {
            let deck: Vec<DeckCard> = self.s.pilots[i].deck.clone();
            let mut pile = Vec::with_capacity(deck.len());
            for d in deck {
                let mut inst = self.new_instance(d.card);
                inst.bonus_damage = d.bonus_damage;
                inst.bonus_shield = d.bonus_shield;
                pile.push(inst);
            }
            self.s.rng.shuffle(&mut pile);
            let p = &mut self.s.pilots[i];
            p.draw_pile = pile;
            p.hand.clear();
            p.discard.clear();
            p.exhaust.clear();
            p.powers.clear();
            p.next_turn_energy = 0;
            p.next_turn_draw = 0;
            p.sync_switch = false;
        }
        self.emit(EventKind::WaveStarted { wave: wave as u8, core_hp: core });
        // Start-of-wave relics (Ablative Plating).
        for r in self.s.relics.clone() {
            if let RelicEffect::StartOfWaveShield { base, per_player } = self.c.relics[r as usize].effect {
                self.emit(EventKind::RelicTriggered { relic: r });
                self.gain_shield(base + per_player * n as i32);
            }
        }
        // Start-of-wave Shield survives the first turn's shield reset.
        self.s.titan.carry_shield_cap = self.s.titan.shield;
        self.set_phase(Phase::CombatTurn);
        self.start_turn();
        self.check_wave_end();
    }

    fn start_turn(&mut self) {
        let n = self.n();
        let Some(row) = self.c.balance.row(n).copied() else { return };
        self.s.wave_turn += 1;
        self.s.total_turns += 1;
        // 1. carry-over shield
        let before = self.s.titan.shield;
        self.s.titan.shield = before.min(self.s.titan.carry_shield_cap);
        self.s.titan.carry_shield_cap = 0;
        if self.s.wave_turn > 1 && self.s.titan.shield != before {
            let (shield, delta) = (self.s.titan.shield, self.s.titan.shield - before);
            self.emit(EventKind::ShieldChanged { shield, delta });
        }
        // per-turn flags
        self.s.turn = TurnState::default();
        let wave = self.s.wave;
        let mut jam_rolls: Vec<(usize, u8)> = Vec::new();
        if let Some(k) = &mut self.s.kaiju {
            for (i, p) in k.parts.iter_mut().enumerate() {
                p.stagger = 0;
                p.stagger_by = None;
                p.toppled = false;
                p.toppled_by = None;
                p.marks.clear();
                p.jam_cancelled = false;
                p.jam_targets.clear();
                if !p.broken {
                    let def = &self.c.waves[wave].parts[i];
                    let intent = &def.intents[p.intent_index % def.intents.len()];
                    if intent.jam_pilots > 0 {
                        jam_rolls.push((i, intent.jam_pilots));
                    }
                }
            }
        }
        for (part, count) in jam_rolls {
            let mut seats: Vec<u8> = (0..n as u8).collect();
            self.s.rng.shuffle(&mut seats);
            seats.truncate(count as usize);
            seats.sort_unstable();
            if let Some(k) = &mut self.s.kaiju {
                k.parts[part].jam_targets = seats;
            }
        }
        for p in &mut self.s.pilots {
            p.ready = false;
            p.cards_played = 0;
            p.attacks_played = 0;
            p.next_card_buff = None;
            p.next_card_buff_from = None;
            p.next_attack_bonus = 0;
            p.gifted_energy = 0;
        }
        let (turn, wave_turn) = (self.s.total_turns, self.s.wave_turn);
        self.emit(EventKind::TurnStarted { turn, wave_turn });
        // start-of-turn Powers (Siege Mode)
        for i in 0..n {
            for power in self.s.pilots[i].powers.clone() {
                if let PowerEffect::StartOfTurnDamage { damage, heat } = power {
                    if let Some(part) = self.highest_hp_part(None) {
                        self.apply_damage(Target::Part(part), damage, Some(i as u8), DamageSource::Power, Vfx::MissileSalvo);
                    }
                    self.change_heat(heat, Some(i as u8), false);
                }
            }
        }
        // energy + draw
        for i in 0..n {
            let p = &mut self.s.pilots[i];
            let energy = row.base_energy + p.next_turn_energy;
            let draw = row.cards_drawn + p.next_turn_draw;
            p.next_turn_energy = 0;
            p.next_turn_draw = 0;
            p.energy = energy;
            self.emit(EventKind::EnergyChanged { pilot: i as u8, energy, delta: energy, from: None });
            self.draw_cards(i as u8, draw);
        }
    }

    fn highest_hp_part(&self, exclude: Option<usize>) -> Option<usize> {
        let k = self.s.kaiju.as_ref()?;
        k.parts
            .iter()
            .enumerate()
            .filter(|(i, p)| !p.broken && Some(*i) != exclude)
            .max_by(|a, b| a.1.hp.cmp(&b.1.hp).then(b.0.cmp(&a.0)))
            .map(|(i, _)| i)
    }

    fn unbroken_parts(&self) -> Vec<usize> {
        self.s.kaiju.as_ref().map_or_else(Vec::new, |k| k.parts.iter().enumerate().filter(|(_, p)| !p.broken).map(|(i, _)| i).collect())
    }

    // ------------------------------------------------------------ resources

    fn draw_cards(&mut self, pilot: u8, count: i32) {
        let max_hand = self.c.balance.max_hand_size;
        let mut drawn = 0;
        for _ in 0..count.max(0) {
            let i = pilot as usize;
            if self.s.pilots[i].draw_pile.is_empty() {
                if self.s.pilots[i].discard.is_empty() {
                    break;
                }
                let mut pile = std::mem::take(&mut self.s.pilots[i].discard);
                self.s.rng.shuffle(&mut pile);
                self.s.pilots[i].draw_pile = pile;
            }
            let p = &mut self.s.pilots[i];
            let Some(card) = p.draw_pile.pop() else { break };
            if p.hand.len() >= max_hand {
                p.discard.push(card);
            } else {
                p.hand.push(card);
            }
            drawn += 1;
        }
        if drawn > 0 {
            self.emit(EventKind::CardsDrawn { pilot, count: drawn });
        }
    }

    fn give_energy(&mut self, to: u8, amount: i32, from: Option<u8>) {
        if amount == 0 {
            return;
        }
        let p = &mut self.s.pilots[to as usize];
        p.energy += amount;
        let gifted = from.is_some_and(|f| f != to);
        if gifted {
            p.gifted_energy += amount;
        }
        let energy = p.energy;
        self.emit(EventKind::EnergyChanged { pilot: to, energy, delta: amount, from: if gifted { from } else { None } });
    }

    fn gain_shield(&mut self, amount: i32) {
        if amount == 0 {
            return;
        }
        self.s.titan.shield = (self.s.titan.shield + amount).max(0);
        let shield = self.s.titan.shield;
        self.emit(EventKind::ShieldChanged { shield, delta: amount });
    }

    fn change_heat(&mut self, delta: i32, by: Option<u8>, card_effect: bool) {
        let before = self.s.titan.heat;
        let after = (before + delta).max(0);
        if after == before {
            return;
        }
        self.s.titan.heat = after;
        self.emit(EventKind::HeatChanged { heat: after, delta: after - before });
        let thr = self.s.titan.redline_threshold;
        if before < thr && after >= thr {
            self.emit(EventKind::RedlineEntered { pilot: by });
            // Overclocked Rail and friends: cards in any hand gain damage.
            for p in &mut self.s.pilots {
                for inst in &mut p.hand {
                    if let Some(amount) = self.c.card(inst.card).retain_bonus_on_redline() {
                        inst.bonus_damage += amount;
                    }
                }
            }
            if !self.s.turn.redline_entered {
                self.s.turn.redline_entered = true;
                for r in self.s.relics.clone() {
                    if let (RelicEffect::OnRedlineEnter { energy }, Some(pilot)) = (self.c.relics[r as usize].effect, by) {
                        self.emit(EventKind::RelicTriggered { relic: r });
                        self.give_energy(pilot, energy, None);
                    }
                }
            }
        }
        if after < before
            && card_effect
            && let Some(pilot) = by
        {
            for power in self.s.pilots[pilot as usize].powers.clone() {
                if let PowerEffect::ShieldOnHeatReduce { shield } = power {
                    self.gain_shield(shield);
                }
            }
        }
    }

    fn add_sync(&mut self, amount: i32, reason: SyncReason, pilot: Option<u8>) {
        if amount <= 0 || self.s.titan.sync_ready || self.s.is_over() {
            return;
        }
        let max = self.c.balance.sync_max;
        let before = self.s.titan.sync;
        let after = (before + amount).min(max);
        self.s.titan.sync = after;
        self.emit(EventKind::SyncChanged { sync: after, delta: after - before, reason, pilot });
        if after >= max {
            self.s.titan.sync_ready = true;
            if let Some(bonus) = self.s.turn.sync_cascade_armed {
                self.s.titan.sync_cascade = Some(bonus);
            }
            self.emit(EventKind::SyncReady);
        }
    }

    fn add_junk(&mut self, pilot: u8, card: CardIdx) {
        let inst = self.new_instance(card);
        self.s.pilots[pilot as usize].discard.push(inst);
        self.emit(EventKind::JunkAdded { pilot, card });
    }

    fn flick(&mut self, from: u8, to: u8, mut inst: CardInstance, token: bool) {
        inst.flicked_from = Some(from);
        let card = inst.card;
        self.s.pilots[to as usize].hand.push(inst);
        self.emit_cue(
            EventKind::CardFlicked { from, to, card, token },
            CinematicCue { vfx: Vfx::TetherFlick, camera_preset: CameraPreset::OverShoulder, hitstop_ms: 0, camera_shake: 0.1, time_scale_burst: self.c.balance.cinematics.burst_time_scale },
        );
        for r in self.s.relics.clone() {
            if let RelicEffect::OnFlick { shield, sync } = self.c.relics[r as usize].effect {
                self.emit(EventKind::RelicTriggered { relic: r });
                self.gain_shield(shield);
                self.add_sync(sync, SyncReason::Relic, Some(from));
            }
        }
    }

    fn pick_ally(&self, pilot: u8, wanted: Option<u8>) -> u8 {
        let n = self.n() as u8;
        match wanted {
            Some(w) if w < n && w != pilot => w,
            _ => (pilot + 1) % n.max(1),
        }
    }

    fn pick_any(&self, pilot: u8, wanted: Option<u8>) -> u8 {
        match wanted {
            Some(w) if (w as usize) < self.n() => w,
            _ => pilot,
        }
    }

    // ------------------------------------------------------------ damage

    /// Apply already-modified damage (before Topple) to a target. Handles Topple, Core ratios,
    /// part breaks, relic break triggers and Phase 2.
    fn apply_damage(&mut self, target: Target, subtotal: i32, by: Option<u8>, source: DamageSource, vfx: Vfx) {
        let bal = &self.c.balance;
        let Some(k) = &mut self.s.kaiju else { return };
        if k.core_hp <= 0 {
            return;
        }
        let subtotal = subtotal.max(0);
        let any_unbroken = k.parts.iter().any(|p| !p.broken);
        let (part_idx, final_dmg, toppled) = match target {
            Target::Part(i) if !k.parts[i].broken => {
                let toppled = k.parts[i].toppled;
                (Some(i), if toppled { subtotal * bal.topple_num / bal.topple_den } else { subtotal }, toppled)
            }
            // A part that broke mid-card: the rest of the card spills onto the Core.
            Target::Part(_) | Target::Core => {
                let direct = source == DamageSource::Card && any_unbroken;
                (None, if direct { subtotal * bal.core_direct_num / bal.core_direct_den } else { subtotal }, false)
            }
        };
        let mut broke = false;
        let core_dmg = match part_idx {
            Some(i) => {
                let p = &mut k.parts[i];
                p.hp = (p.hp - final_dmg).max(0);
                broke = p.hp == 0;
                final_dmg * bal.core_damage_ratio_pct / 100
            }
            None => final_dmg,
        };
        k.core_hp = (k.core_hp - core_dmg).max(0);
        let (part_hp, core_hp) = (part_idx.map_or(0, |i| k.parts[i].hp), k.core_hp);
        let camera = if part_idx.is_some() { CameraPreset::TargetPartZoom } else { CameraPreset::LowAngleHero };
        let cue = self.impact_cue(vfx, camera, final_dmg);
        self.emit_cue(EventKind::DamageDealt { pilot: by, part: part_idx.map(|i| i as u8), amount: final_dmg, part_hp, core_hp, toppled, source }, cue);
        if broke && let Some(i) = part_idx {
            self.break_part(i, by);
        }
        self.check_phase2();
    }

    fn break_part(&mut self, part: usize, by: Option<u8>) {
        let canceled_damage = incoming_attacks(self.s, self.c).iter().find(|a| a.part as usize == part).map_or(0, |a| a.damage);
        let wave = self.s.wave;
        let def = &self.c.waves[wave].parts[part];
        let Some(k) = &mut self.s.kaiju else { return };
        let p = &mut k.parts[part];
        p.broken = true;
        p.hp = 0;
        let marks = std::mem::take(&mut p.marks);
        p.lock_on.clear();
        p.stagger = 0;
        p.toppled = false;
        p.jam_targets.clear();
        let cin = &self.c.balance.cinematics;
        self.emit_cue(
            EventKind::PartBroken { part: part as u8, by, salvage: def.salvage, canceled_damage },
            CinematicCue { vfx: Vfx::Shockwave, camera_preset: CameraPreset::TargetPartZoom, hitstop_ms: cin.hitstop_break_ms as u16, camera_shake: 1.0, time_scale_burst: cin.burst_time_scale },
        );
        // Override Beacon: a *different* pilot broke the marked part.
        for m in marks {
            if m.break_bonus_energy > 0 && by.is_some_and(|b| b != m.by) {
                for p in &mut self.s.pilots {
                    p.next_turn_energy += m.break_bonus_energy;
                }
            }
        }
        // Salvage: trophy graft + relic.
        if def.salvage {
            if let Some(graft) = &def.graft_id
                && !self.s.appearance.unlocked_trophies.contains(graft)
            {
                self.s.appearance.unlocked_trophies.push(graft.clone());
                self.emit(EventKind::TrophyUnlocked { graft: graft.clone() });
            }
            if self.c.balance.salvage_part_grants_relic {
                let unowned: Vec<RelicIdx> = (0..self.c.relics.len() as RelicIdx).filter(|r| !self.s.has_relic(*r)).collect();
                if !unowned.is_empty() {
                    let pick = unowned[self.s.rng.below(unowned.len())];
                    self.gain_relic(pick, RelicSource::Salvage);
                }
            }
        }
        // Relic break triggers (Tungsten Knuckles).
        for r in self.s.relics.clone() {
            if let RelicEffect::OnPartBreak { core_damage, sync } = self.c.relics[r as usize].effect {
                self.emit(EventKind::RelicTriggered { relic: r });
                self.apply_damage(Target::Core, core_damage, by, DamageSource::Relic, Vfx::Shockwave);
                self.add_sync(sync, SyncReason::Relic, by);
            }
        }
    }

    fn gain_relic(&mut self, relic: RelicIdx, source: RelicSource) {
        if self.s.has_relic(relic) {
            return;
        }
        self.s.relics.push(relic);
        let id = self.c.relics[relic as usize].id.clone();
        self.emit(EventKind::RelicGained { relic, source });
        if !self.s.appearance.visual_attachments.contains(&id) {
            self.s.appearance.visual_attachments.push(id.clone());
            self.emit(EventKind::VisualAttachmentAdded { id });
        }
    }

    fn check_phase2(&mut self) {
        let wave = self.s.wave;
        let Some(p2) = &self.c.waves[wave].phase2 else { return };
        let Some(k) = &mut self.s.kaiju else { return };
        if k.phase2 || k.core_hp <= 0 || k.core_hp * 100 > k.core_max * p2.core_hp_pct {
            return;
        }
        k.phase2 = true;
        let mut regenerated = None;
        if p2.regen_part
            && let Some((i, p)) = k.parts.iter_mut().enumerate().find(|(_, p)| p.broken)
        {
            p.broken = false;
            p.hp = (p.max_hp * self.c.balance.phase2_regen_hp_pct / 100).max(1);
            regenerated = Some((i as u8, p.hp));
        }
        self.emit_cue(
            EventKind::Phase2Triggered { regenerated_part: regenerated.map(|r| r.0) },
            CinematicCue { vfx: Vfx::EmpRing, camera_preset: CameraPreset::LowAngleHero, hitstop_ms: 120, camera_shake: 0.9, time_scale_burst: 1.0 },
        );
        if let Some((part, hp)) = regenerated {
            self.emit(EventKind::PartRegenerated { part, hp });
        }
        // EMP Roar
        let n = self.n();
        let mut seats: Vec<u8> = (0..n as u8).collect();
        self.s.rng.shuffle(&mut seats);
        for &pilot in seats.iter().take(p2.roar_jam_pilots as usize) {
            self.add_junk(pilot, self.c.station_jam);
        }
    }

    /// One card hit: gathers flat modifiers, then applies damage.
    fn card_hit(&mut self, ctx: &mut CardCtx, target: Target, base: i32, lock: LockMode, vfx: Vfx) {
        let mut flat = ctx.redline_per_hit;
        flat += std::mem::take(&mut ctx.card_flat);
        let mut target = target;
        if let Target::Part(i) = target
            && self.s.kaiju.as_ref().is_none_or(|k| k.parts.get(i).is_none_or(|p| p.broken))
        {
            target = Target::Core;
        }
        let mut callout_sync = 0;
        match target {
            Target::Part(i) => {
                let first_on_part = ctx.parts_hit & (1 << i) == 0;
                ctx.parts_hit |= 1 << i;
                if let Some(k) = &mut self.s.kaiju {
                    let p = &mut k.parts[i];
                    if ctx.is_attack && first_on_part {
                        match lock {
                            LockMode::Consume(bonus) if !p.lock_on.is_empty() => {
                                // Prefer consuming an ally's stack: that is the co-op payoff.
                                let pos = p.lock_on.iter().position(|&o| o != ctx.pilot).unwrap_or(0);
                                let owner = p.lock_on.remove(pos);
                                flat += bonus;
                                if owner != ctx.pilot {
                                    ctx.synergy.get_or_insert(SyncReason::AllyLockOn);
                                }
                            }
                            LockMode::Check(bonus) if !p.lock_on.is_empty() => flat += bonus,
                            _ => {}
                        }
                        for m in &mut p.marks {
                            if m.charges == Some(0) {
                                continue;
                            }
                            flat += m.bonus_damage;
                            if m.by != ctx.pilot {
                                callout_sync += m.sync;
                            }
                            if let Some(c) = &mut m.charges {
                                *c -= 1;
                            }
                        }
                    }
                    if p.toppled && p.toppled_by.is_some_and(|b| b != ctx.pilot) {
                        ctx.synergy.get_or_insert(SyncReason::AllyTopple);
                    }
                }
            }
            Target::Core => {
                // Guard Core intents blunt direct Core attacks.
                if let Some(k) = &self.s.kaiju {
                    let wave = k.wave;
                    for (i, p) in k.parts.iter().enumerate() {
                        if !p.broken {
                            let def = &self.c.waves[wave].parts[i];
                            flat -= def.intents[p.intent_index % def.intents.len()].guard_core;
                        }
                    }
                }
            }
        }
        let breaks_before = self.ev.iter().filter(|e| matches!(e.kind, EventKind::PartBroken { .. })).count();
        self.apply_damage(target, (base + flat).max(0), Some(ctx.pilot), DamageSource::Card, vfx);
        let breaks_after = self.ev.iter().filter(|e| matches!(e.kind, EventKind::PartBroken { .. })).count();
        ctx.breaks += (breaks_after - breaks_before) as u32;
        if callout_sync > 0 {
            self.add_sync(callout_sync, SyncReason::Callout, Some(ctx.pilot));
        }
    }

    fn apply_stagger(&mut self, part: usize, stacks: i32, by: u8, ctx: Option<&mut CardCtx>) {
        let threshold = self.c.balance.topple_stagger_threshold;
        let Some(k) = &mut self.s.kaiju else { return };
        let p = &mut k.parts[part];
        if p.broken {
            return;
        }
        let ally_setup = p.stagger_by.is_some_and(|b| b != by);
        p.stagger += stacks;
        p.stagger_by.get_or_insert(by);
        let total = p.stagger;
        let topple = total >= threshold && !p.toppled;
        self.emit(EventKind::StaggerApplied { part: part as u8, total });
        if topple {
            self.topple(part, by);
            if ally_setup && let Some(ctx) = ctx {
                ctx.synergy.get_or_insert(SyncReason::AllyTopple);
            }
        }
    }

    fn topple(&mut self, part: usize, by: u8) {
        let Some(k) = &mut self.s.kaiju else { return };
        let p = &mut k.parts[part];
        if p.broken || p.toppled {
            return;
        }
        p.toppled = true;
        p.toppled_by = Some(by);
        self.emit_cue(
            EventKind::PartToppled { part: part as u8, by: Some(by) },
            CinematicCue { vfx: Vfx::Shockwave, camera_preset: CameraPreset::TargetPartZoom, hitstop_ms: 80, camera_shake: 0.6, time_scale_burst: self.c.balance.cinematics.burst_time_scale },
        );
    }

    // ------------------------------------------------------------ card play

    fn play_card(&mut self, pilot: u8, instance_id: u32, target_part: Option<u8>, target_pilot: Option<u8>, extra_card: Option<u32>) -> Result<(), EngineError> {
        self.require(Phase::CombatTurn)?;
        let p = self.pilot(pilot)?;
        let pos = p.hand.iter().position(|c| c.id == instance_id).ok_or(EngineError::CardNotInHand(instance_id))?;
        let inst = p.hand[pos];
        let c = self.c;
        let def = c.card(inst.card);
        if def.has(Keyword::Unplayable) {
            return Err(EngineError::Unplayable);
        }
        let cost = inst.cost_override.unwrap_or(def.cost);
        if p.energy < cost {
            return Err(EngineError::NotEnoughEnergy { need: cost, have: p.energy });
        }
        if let Some(t) = target_pilot
            && t as usize >= self.n()
        {
            return Err(EngineError::InvalidTarget);
        }
        let Some(k) = &self.s.kaiju else { return Err(EngineError::WrongPhase(self.s.phase)) };
        let target = match target_part {
            Some(CORE_TARGET) => Target::Core,
            Some(i) => match k.parts.get(i as usize) {
                Some(part) if !part.broken => Target::Part(i as usize),
                Some(_) => return Err(EngineError::InvalidTarget),
                None => return Err(EngineError::InvalidTarget),
            },
            // Lenient default for couch play: weakest unbroken part, else the Core.
            None => k
                .parts
                .iter()
                .enumerate()
                .filter(|(_, p)| !p.broken)
                .min_by_key(|(i, p)| (p.hp, *i))
                .map_or(Target::Core, |(i, _)| Target::Part(i)),
        };

        // ---- commit
        let redline = self.s.in_redline();
        let is_attack = def.is_attack();
        let p = &mut self.s.pilots[pilot as usize];
        p.hand.remove(pos);
        p.energy -= cost;
        let gifted_spent = p.gifted_energy.min(cost);
        p.gifted_energy -= gifted_spent;
        let buff = p.next_card_buff.take();
        let buff_from = p.next_card_buff_from.take();
        let mut card_flat = inst.bonus_damage + inst.retain_bonus;
        let mut shield_bonus = inst.bonus_shield;
        let deals_damage = def.deals_damage();
        if let Some(b) = buff {
            if deals_damage {
                card_flat += b.damage;
            } else {
                shield_bonus += b.shield;
            }
        }
        if is_attack {
            card_flat += std::mem::take(&mut p.next_attack_bonus);
        }
        let per_hit = self.c.balance.redline_per_hit;
        let redline_bonus = if redline && is_attack { self.c.balance.redline_bonus_damage } else { 0 };
        if !per_hit {
            card_flat += redline_bonus;
        }
        let mut ctx = CardCtx {
            pilot,
            is_attack,
            target,
            target_pilot,
            extra_card,
            card_flat,
            redline_per_hit: if per_hit { redline_bonus } else { 0 },
            shield_bonus,
            shield_at_start: self.s.titan.shield,
            parts_hit: 0,
            breaks: 0,
            synergy: None,
        };
        if inst.flicked_from.is_some_and(|f| f != pilot) {
            ctx.synergy = Some(SyncReason::FlickedCard);
        } else if gifted_spent > 0 || (buff.is_some() && buff_from.is_some_and(|f| f != pilot)) {
            ctx.synergy = Some(SyncReason::GiftedEnergy);
        }
        let cin = &self.c.balance.cinematics;
        let camera = match def.vfx {
            Vfx::SlashArc | Vfx::Shockwave => CameraPreset::LowAngleHero,
            Vfx::MissileSalvo | Vfx::RailgunBeam => CameraPreset::OverShoulder,
            Vfx::TetherFlick | Vfx::EmpRing => CameraPreset::OverShoulder,
            Vfx::ShieldDome | Vfx::CryoVent => CameraPreset::OrbitSlow,
            Vfx::SyncBeam => CameraPreset::ClimaxWide,
        };
        self.emit_cue(
            EventKind::CardPlayed {
                pilot,
                card: inst.card,
                instance: inst.id,
                target_part: match target {
                    Target::Part(i) if def.target == crate::content::TargetKind::Part || def.target == crate::content::TargetKind::PartAndAlly => Some(i as u8),
                    Target::Core if target_part == Some(CORE_TARGET) => Some(CORE_TARGET),
                    _ => None,
                },
                target_pilot,
                cost,
                redline: redline && is_attack,
            },
            CinematicCue { vfx: def.vfx, camera_preset: camera, hitstop_ms: 0, camera_shake: 0.0, time_scale_burst: cin.burst_time_scale },
        );

        self.run_ops(&mut ctx, &def.effects, def.vfx);

        // ---- after resolution
        let p = &mut self.s.pilots[pilot as usize];
        p.cards_played += 1;
        if is_attack {
            p.attacks_played += 1;
        }
        self.s.turn.plays.push((pilot, inst.card));
        let mut spent = inst;
        spent.cost_override = None;
        spent.flicked_from = None;
        if def.card_type == crate::content::CardType::Power {
            self.emit(EventKind::PowerApplied { pilot, card: inst.card });
        } else if def.has(Keyword::Exhaust) || inst.force_exhaust {
            self.s.pilots[pilot as usize].exhaust.push(spent);
        } else {
            self.s.pilots[pilot as usize].discard.push(spent);
        }
        if let Some(reason) = ctx.synergy {
            self.add_sync(self.c.balance.sync_gain_synergy, reason, Some(pilot));
        }
        self.check_wave_end();
        Ok(())
    }

    fn run_ops(&mut self, ctx: &mut CardCtx, ops: &'a [EffectOp], vfx: Vfx) {
        for op in ops {
            if self.s.kaiju.as_ref().is_none_or(|k| k.core_hp <= 0) {
                return;
            }
            self.run_op(ctx, op, vfx);
        }
    }

    fn run_op(&mut self, ctx: &mut CardCtx, op: &'a EffectOp, vfx: Vfx) {
        let pilot = ctx.pilot;
        let n = self.n();
        match op {
            EffectOp::Damage { amount, lock_on_bonus } => {
                let bonus = lock_on_bonus.unwrap_or(self.c.balance.lock_on_bonus);
                self.card_hit(ctx, ctx.target, *amount, LockMode::Consume(bonus), vfx);
            }
            EffectOp::DamageAllParts { amount, lock_on_bonus, stagger } => {
                let parts = self.unbroken_parts();
                if parts.is_empty() {
                    self.card_hit(ctx, Target::Core, *amount, LockMode::Ignore, vfx);
                }
                let mode = if *lock_on_bonus > 0 { LockMode::Check(*lock_on_bonus) } else { LockMode::Ignore };
                for i in parts {
                    self.card_hit(ctx, Target::Part(i), *amount, mode, vfx);
                    if *stagger > 0 {
                        self.apply_stagger(i, *stagger, pilot, Some(ctx));
                    }
                }
            }
            EffectOp::DamageCore { amount } => self.apply_damage(Target::Core, *amount, Some(pilot), DamageSource::Relic, vfx),
            EffectOp::DamageMultiParts { amount, count, solo_amount } => {
                let mut parts = self.unbroken_parts();
                if parts.len() <= 1 {
                    let t = parts.first().map_or(Target::Core, |&i| Target::Part(i));
                    self.card_hit(ctx, t, *solo_amount, LockMode::Consume(self.c.balance.lock_on_bonus), vfx);
                    return;
                }
                let hp = |e: &Self, i: usize| e.s.kaiju.as_ref().map_or(0, |k| k.parts[i].hp);
                parts.sort_by(|&a, &b| hp(self, b).cmp(&hp(self, a)).then(a.cmp(&b)));
                if let Target::Part(t) = ctx.target
                    && let Some(pos) = parts.iter().position(|&i| i == t)
                {
                    parts.remove(pos);
                    parts.insert(0, t);
                }
                for &i in parts.iter().take((*count).max(1) as usize) {
                    self.card_hit(ctx, Target::Part(i), *amount, LockMode::Consume(self.c.balance.lock_on_bonus), vfx);
                }
            }
            EffectOp::Shield { amount } => {
                let bonus = std::mem::take(&mut ctx.shield_bonus);
                self.gain_shield(*amount + bonus);
            }
            EffectOp::CarryShield { cap } => self.s.titan.carry_shield_cap = self.s.titan.carry_shield_cap.max(*cap),
            EffectOp::Heat { amount } => self.change_heat(*amount, Some(pilot), true),
            EffectOp::SetHeatRedline => {
                let delta = self.s.titan.redline_threshold - self.s.titan.heat;
                if delta > 0 {
                    self.change_heat(delta, Some(pilot), true);
                }
            }
            EffectOp::ConsumeAllHeatDamage { base, per_heat } => {
                let heat = self.s.titan.heat;
                self.change_heat(-heat, Some(pilot), true);
                self.card_hit(ctx, ctx.target, base + per_heat * heat, LockMode::Consume(self.c.balance.lock_on_bonus), vfx);
            }
            EffectOp::VentAllHeatAoe { damage_per_step, heat_per_step } => {
                let heat = self.s.titan.heat;
                self.change_heat(-heat, Some(pilot), true);
                let dmg = damage_per_step * (heat / heat_per_step.max(&1));
                if dmg > 0 {
                    let parts = self.unbroken_parts();
                    if parts.is_empty() {
                        self.card_hit(ctx, Target::Core, dmg, LockMode::Ignore, vfx);
                    }
                    for i in parts {
                        self.card_hit(ctx, Target::Part(i), dmg, LockMode::Ignore, vfx);
                    }
                }
            }
            EffectOp::Draw { count } => self.draw_cards(pilot, *count),
            EffectOp::AllyDraw { count } => {
                let ally = self.pick_ally(pilot, ctx.target_pilot);
                self.draw_cards(ally, *count);
            }
            EffectOp::AllDraw { count } => {
                for i in 0..n {
                    self.draw_cards(i as u8, *count);
                }
            }
            EffectOp::Energy { amount } => self.give_energy(pilot, *amount, None),
            EffectOp::AllyEnergy { amount } => {
                let ally = self.pick_ally(pilot, ctx.target_pilot);
                self.give_energy(ally, *amount, Some(pilot));
            }
            EffectOp::MultiPilotEnergy { max_pilots, energy, draw, buff } => {
                let mut order: Vec<u8> = Vec::with_capacity(n);
                if let Some(t) = ctx.target_pilot {
                    order.push(t);
                }
                let mut rest: Vec<u8> = (0..n as u8).filter(|i| !order.contains(i)).collect();
                // Allies first (lowest energy first), the caster last.
                rest.sort_by_key(|&i| (i == pilot, self.s.pilots[i as usize].energy, i));
                order.extend(rest);
                for &t in order.iter().take((*max_pilots).max(0) as usize) {
                    self.give_energy(t, *energy, Some(pilot));
                    if *draw > 0 {
                        self.draw_cards(t, *draw);
                    }
                    if let Some(b) = buff {
                        let p = &mut self.s.pilots[t as usize];
                        p.next_card_buff = Some(*b);
                        p.next_card_buff_from = Some(pilot);
                    }
                }
            }
            EffectOp::LockOn { stacks } => {
                if let (Target::Part(i), Some(k)) = (ctx.target, &mut self.s.kaiju)
                    && !k.parts[i].broken
                {
                    for _ in 0..*stacks {
                        k.parts[i].lock_on.push(pilot);
                    }
                    let total = k.parts[i].lock_on.len() as i32;
                    self.emit(EventKind::LockOnApplied { part: i as u8, total });
                }
            }
            EffectOp::Stagger { stacks } => {
                if let Target::Part(i) = ctx.target {
                    self.apply_stagger(i, *stacks, pilot, Some(ctx));
                }
            }
            EffectOp::Topple => {
                if let Target::Part(i) = ctx.target {
                    let ally = self.s.kaiju.as_ref().is_some_and(|k| k.parts[i].stagger_by.is_some_and(|b| b != pilot) && !k.parts[i].toppled && !k.parts[i].broken);
                    self.topple(i, pilot);
                    if ally {
                        ctx.synergy.get_or_insert(SyncReason::AllyTopple);
                    }
                }
            }
            EffectOp::CleanseJunk { count, shield_per_card } => {
                let first = self.pick_any(pilot, ctx.target_pilot);
                let mut order = vec![first];
                order.extend((0..n as u8).filter(|&i| i != first));
                let mut left = *count;
                for t in order {
                    while left > 0 {
                        let hand = &mut self.s.pilots[t as usize].hand;
                        let Some(pos) = hand.iter().position(|c| self.c.card(c.card).is_junk()) else { break };
                        let inst = hand.remove(pos);
                        self.s.pilots[t as usize].exhaust.push(inst);
                        self.emit(EventKind::JunkCleansed { pilot: t, card: inst.card });
                        self.gain_shield(*shield_per_card);
                        left -= 1;
                    }
                }
            }
            EffectOp::FlickToken { token } => {
                if let Some(card) = self.c.card_idx(token) {
                    let ally = self.pick_ally(pilot, ctx.target_pilot);
                    let inst = self.new_instance(card);
                    self.flick(pilot, ally, inst, true);
                }
            }
            EffectOp::FlickHandCard { cost_override, fallback_draw } => {
                let hand = &self.s.pilots[pilot as usize].hand;
                let pos = ctx
                    .extra_card
                    .and_then(|id| hand.iter().position(|c| c.id == id))
                    .or_else(|| {
                        // Auto-pick: the most expensive playable non-junk card.
                        hand.iter()
                            .enumerate()
                            .filter(|(_, c)| {
                                let d = self.c.card(c.card);
                                !d.is_junk() && !d.has(Keyword::Unplayable)
                            })
                            .max_by_key(|(i, c)| (self.c.card(c.card).cost, std::cmp::Reverse(*i)))
                            .map(|(i, _)| i)
                    });
                match pos {
                    Some(pos) => {
                        let mut inst = self.s.pilots[pilot as usize].hand.remove(pos);
                        inst.cost_override = Some(*cost_override);
                        let ally = self.pick_ally(pilot, ctx.target_pilot);
                        self.flick(pilot, ally, inst, false);
                    }
                    None => self.draw_cards(pilot, *fallback_draw),
                }
            }
            EffectOp::CopyLastAllyCard => {
                let last = self.s.turn.plays.iter().rev().find(|(p, card)| *p != pilot && !self.c.card(*card).is_junk()).map(|(_, card)| *card);
                if let Some(card) = last {
                    let mut inst = self.new_instance(card);
                    inst.cost_override = Some(0);
                    inst.temporary = true;
                    inst.force_exhaust = true;
                    self.s.pilots[pilot as usize].hand.push(inst);
                    self.emit(EventKind::CardsDrawn { pilot, count: 1 });
                }
            }
            EffectOp::Firewall => {
                let t = self.pick_any(pilot, ctx.target_pilot);
                self.s.turn.firewalled |= 1 << t;
            }
            EffectOp::CancelPartJam => {
                if let (Target::Part(i), Some(k)) = (ctx.target, &mut self.s.kaiju) {
                    k.parts[i].jam_cancelled = true;
                }
            }
            EffectOp::EvadeMaxHit => self.s.turn.evade = true,
            EffectOp::ReduceAllIncoming { amount } => self.s.turn.reduce_all_incoming += amount,
            EffectOp::AntiPierce => self.s.turn.anti_pierce = true,
            EffectOp::RepairHull { base, per_player } => self.repair_hull(base + per_player * n as i32),
            EffectOp::SpendShieldForEnergy { shield_per_energy, max_shield } => {
                let per = (*shield_per_energy).max(1);
                let spend = self.s.titan.shield.min(*max_shield) / per * per;
                if spend > 0 {
                    self.gain_shield(-spend);
                    let ally = self.pick_ally(pilot, ctx.target_pilot);
                    self.give_energy(ally, spend / per, Some(pilot));
                }
            }
            EffectOp::Sync { amount } => self.add_sync(*amount, SyncReason::CardEffect, Some(pilot)),
            EffectOp::ApplyPower { power } => self.s.pilots[pilot as usize].powers.push(*power),
            EffectOp::MarkPart { bonus_damage, charges, sync, break_bonus_energy } => {
                if let (Target::Part(i), Some(k)) = (ctx.target, &mut self.s.kaiju)
                    && !k.parts[i].broken
                {
                    k.parts[i].marks.push(Callout { bonus_damage: *bonus_damage, charges: *charges, sync: *sync, break_bonus_energy: *break_bonus_energy, by: pilot });
                    self.emit(EventKind::PartMarked { part: i as u8, pilot });
                }
            }
            EffectOp::AddJunkSelf { card } => {
                if let Some(card) = self.c.card_idx(card) {
                    self.add_junk(pilot, card);
                }
            }
            EffectOp::NextAttackBonus { amount } => self.s.pilots[pilot as usize].next_attack_bonus += amount,
            EffectOp::IfRedline { then, otherwise } => {
                let branch = if self.s.in_redline() { then } else { otherwise };
                self.run_ops(ctx, branch, vfx);
            }
            EffectOp::IfUnbrokenPart { then, otherwise } => {
                let ok = matches!(ctx.target, Target::Part(i) if self.s.kaiju.as_ref().is_some_and(|k| !k.parts[i].broken));
                self.run_ops(ctx, if ok { then } else { otherwise }, vfx);
            }
            EffectOp::IfBreaksPart { attack, then } => {
                let before = ctx.breaks;
                self.run_ops(ctx, attack, vfx);
                if ctx.breaks > before {
                    self.run_ops(ctx, then, vfx);
                }
            }
            EffectOp::IfPerfectBlockReached { then } => {
                let incoming: i32 = incoming_attacks(self.s, self.c).iter().map(|a| a.damage).sum();
                if incoming > 0 && ctx.shield_at_start < incoming && self.s.titan.shield >= incoming {
                    self.run_ops(ctx, then, vfx);
                }
            }
            EffectOp::OnTurnEndPerfectBlock { trigger } => match trigger {
                PerfectBlockTrigger::Riposte { damage } => self.s.turn.ripostes.push(*damage),
                PerfectBlockTrigger::BonusDraw { count } => self.s.turn.deflection_draw += count,
            },
            EffectOp::IfTargetStaggered { then } => {
                let ok = matches!(ctx.target, Target::Part(i) if self.s.kaiju.as_ref().is_some_and(|k| !k.parts[i].broken && k.parts[i].stagger >= 1));
                if ok {
                    self.run_ops(ctx, then, vfx);
                }
            }
            EffectOp::IfPlayedCardThisTurn { then } => {
                if self.s.pilots[pilot as usize].cards_played >= 1 {
                    self.run_ops(ctx, then, vfx);
                }
            }
            EffectOp::IfSyncReaches100 { bonus_num, bonus_den } => {
                self.s.turn.sync_cascade_armed = Some((*bonus_num, *bonus_den));
                if self.s.titan.sync_ready {
                    self.s.titan.sync_cascade = Some((*bonus_num, *bonus_den));
                }
            }
            EffectOp::ScaleByAllyAttacks { base, max_extra, effects } => {
                let allies = self.s.pilots.iter().enumerate().filter(|(i, p)| *i != pilot as usize && p.attacks_played > 0).count() as i32;
                for _ in 0..(base + allies.min(*max_extra)) {
                    self.run_ops(ctx, effects, vfx);
                }
            }
            EffectOp::ScaleByAllyCardsPlayed { base, max_extra, effects } => {
                let allies = self.s.pilots.iter().enumerate().filter(|(i, p)| *i != pilot as usize && p.cards_played > 0).count() as i32;
                for _ in 0..(base + allies.min(*max_extra)) {
                    self.run_ops(ctx, effects, vfx);
                }
            }
            EffectOp::ScaleBySelfCardsPlayed { effects } => {
                for _ in 0..(self.s.pilots[pilot as usize].cards_played + 1) {
                    self.run_ops(ctx, effects, vfx);
                }
            }
            EffectOp::ScaleByShield { divisor, max } => {
                let dmg = (self.s.titan.shield / (*divisor).max(1)).min(*max);
                self.card_hit(ctx, ctx.target, dmg, LockMode::Consume(self.c.balance.lock_on_bonus), vfx);
            }
            EffectOp::RetainBonusPerTurn { .. } | EffectOp::RetainBonusOnRedline { .. } => {}
        }
    }

    fn repair_hull(&mut self, amount: i32) {
        let before = self.s.titan.hull;
        let after = (before + amount).min(self.s.titan.max_hull);
        if after != before {
            self.s.titan.hull = after;
            self.emit(EventKind::HullChanged { hull: after, delta: after - before });
        }
    }

    fn damage_hull(&mut self, amount: i32) {
        if amount <= 0 {
            return;
        }
        let before = self.s.titan.hull;
        let after = (before - amount).max(0);
        self.s.titan.hull = after;
        self.emit(EventKind::HullChanged { hull: after, delta: after - before });
    }

    // ------------------------------------------------------------ sync finisher

    fn trigger_sync(&mut self, pilot: u8) -> Result<(), EngineError> {
        self.require(Phase::CombatTurn)?;
        self.pilot(pilot)?;
        if !self.s.titan.sync_ready {
            return Err(EngineError::SyncNotReady);
        }
        if !self.s.pilots[pilot as usize].sync_switch {
            self.s.pilots[pilot as usize].sync_switch = true;
            self.emit(EventKind::SyncSwitch { pilot });
        }
        if !self.s.pilots.iter().all(|p| p.sync_switch) {
            return Ok(());
        }
        let base = self.c.balance.sync_finisher_damage_per_pilot * self.n() as i32;
        let cascade = self.s.titan.sync_cascade.take();
        let damage = cascade.map_or(base, |(num, den)| base * num / den.max(1));
        // Cleanse Station Jam from every hand and discard pile.
        let jam = self.c.station_jam;
        let mut cleansed = 0;
        for p in &mut self.s.pilots {
            p.sync_switch = false;
            for pile in [&mut p.hand, &mut p.discard] {
                let before = pile.len();
                pile.retain(|c| c.card != jam);
                cleansed += (before - pile.len()) as i32;
            }
        }
        self.s.titan.sync = 0;
        self.s.titan.sync_ready = false;
        self.emit_cue(
            EventKind::SyncTriggered { damage, cascade: cascade.is_some(), jams_cleansed: cleansed },
            CinematicCue { vfx: Vfx::SyncBeam, camera_preset: CameraPreset::LowAngleHero, hitstop_ms: 160, camera_shake: 1.0, time_scale_burst: 1.0 },
        );
        self.apply_damage(Target::Core, damage, None, DamageSource::Sync, Vfx::SyncBeam);
        self.check_wave_end();
        Ok(())
    }

    // ------------------------------------------------------------ end of turn

    fn resolve_turn(&mut self) {
        let n = self.n();
        let turn = self.s.total_turns;
        self.emit(EventKind::TurnResolving { turn });

        // 1. Unplayed Overheat penalty (bypasses Shield).
        for i in 0..n {
            let dmg: i32 = self.s.pilots[i].hand.iter().map(|c| self.c.card(c.card).turn_end_hull_damage).sum();
            if dmg > 0 {
                self.emit(EventKind::OverheatPenalty { pilot: i as u8, hull_damage: dmg });
                self.damage_hull(dmg);
            }
        }

        // 2. Hand end effects.
        for i in 0..n {
            let hand = std::mem::take(&mut self.s.pilots[i].hand);
            let mut unplayed = Vec::new();
            for mut inst in hand {
                let def = self.c.card(inst.card);
                inst.cost_override = None;
                inst.flicked_from = None;
                if inst.temporary {
                    continue;
                }
                if def.has(Keyword::AutoExhaust) {
                    self.s.pilots[i].exhaust.push(inst);
                } else if def.has(Keyword::Retain) {
                    if let (Some((amount, max_base)), Some(base)) = (def.retain_bonus_per_turn(), def.first_damage()) {
                        inst.retain_bonus = (inst.retain_bonus + amount).min((max_base - base).max(0));
                    }
                    self.s.pilots[i].hand.push(inst);
                } else {
                    if !def.is_junk() {
                        unplayed.push(inst.card);
                    }
                    self.s.pilots[i].discard.push(inst);
                }
            }
            self.emit(EventKind::HandDiscarded { pilot: i as u8, unplayed });
        }

        // 3. Cooling relics, then the Redline Overheat check.
        for r in self.s.relics.clone() {
            if let RelicEffect::TurnEndCooling { heat } = self.c.relics[r as usize].effect
                && self.s.titan.heat > 0
            {
                self.emit(EventKind::RelicTriggered { relic: r });
                self.change_heat(-heat, None, false);
            }
        }
        if self.s.in_redline() {
            let cards = self.c.balance.redline_overheat_cards;
            self.emit(EventKind::RedlineBlowback { cards });
            for i in 0..n {
                for _ in 0..cards {
                    self.add_junk(i as u8, self.c.overheat);
                }
            }
        }

        // 4. Unbroken part intents.
        let attacks = incoming_attacks(self.s, self.c);
        let shield_before = self.s.titan.shield;
        let total_incoming: i32 = attacks.iter().map(|a| a.damage).sum();
        let wave = self.s.wave;
        for a in &attacks {
            let part = a.part as usize;
            let (intent_jam, mech_heat) = {
                let Some(k) = &self.s.kaiju else { break };
                let def = &self.c.waves[wave].parts[part];
                let intent = &def.intents[k.parts[part].intent_index % def.intents.len()];
                (intent.jam_pilots > 0, intent.mech_heat)
            };
            if a.damage > 0 {
                let pierce = a.pierce && !self.s.turn.anti_pierce;
                let direct = if pierce { a.damage / 2 } else { 0 };
                let to_shield = a.damage - direct;
                let blocked = to_shield.min(self.s.titan.shield);
                let hull_damage = direct + (to_shield - blocked);
                if blocked > 0 {
                    self.s.titan.shield -= blocked;
                }
                let t = (hull_damage as f32 / 10.0).min(1.0);
                self.emit_cue(
                    EventKind::EnemyAttack { part: a.part, damage: a.damage, blocked, hull_damage, pierce, evaded: a.evaded },
                    CinematicCue { vfx: if hull_damage > 0 { Vfx::Shockwave } else { Vfx::ShieldDome }, camera_preset: CameraPreset::ClimaxWide, hitstop_ms: if hull_damage > 0 { 100 } else { 60 }, camera_shake: 0.3 + 0.7 * t, time_scale_burst: 1.0 },
                );
                if blocked > 0 {
                    let shield = self.s.titan.shield;
                    self.emit(EventKind::ShieldChanged { shield, delta: -blocked });
                }
                self.damage_hull(hull_damage);
            }
            // Riders from surviving parts.
            if intent_jam {
                let (cancelled, targets) = self.s.kaiju.as_ref().map_or((true, Vec::new()), |k| (k.parts[part].jam_cancelled, k.parts[part].jam_targets.clone()));
                for t in targets {
                    if cancelled || self.s.turn.firewalled & (1 << t) != 0 {
                        self.emit(EventKind::JamBlocked { pilot: t, part: a.part });
                    } else {
                        self.add_junk(t, self.c.station_jam);
                    }
                }
            }
            if mech_heat != 0 {
                self.change_heat(mech_heat, None, false);
            }
        }

        // 5. Perfect Block.
        if total_incoming > 0 && shield_before >= total_incoming {
            self.emit_cue(
                EventKind::PerfectBlock { shield_before, incoming: total_incoming },
                CinematicCue { vfx: Vfx::ShieldDome, camera_preset: CameraPreset::ClimaxWide, hitstop_ms: 140, camera_shake: 0.5, time_scale_burst: 1.0 },
            );
            for dmg in std::mem::take(&mut self.s.turn.ripostes) {
                let target = attacks
                    .iter()
                    .filter(|a| a.damage > 0 && self.s.kaiju.as_ref().is_some_and(|k| !k.parts[a.part as usize].broken))
                    .max_by(|a, b| a.damage.cmp(&b.damage).then(b.part.cmp(&a.part)))
                    .map(|a| a.part as usize);
                if let Some(part) = target {
                    self.apply_damage(Target::Part(part), dmg, None, DamageSource::Riposte, Vfx::SlashArc);
                }
            }
            let bonus_draw = self.s.turn.deflection_draw;
            let bonus_energy = self.c.balance.perfect_block_bonus_energy;
            for p in &mut self.s.pilots {
                p.next_turn_draw += bonus_draw;
                p.next_turn_energy += bonus_energy;
            }
            self.add_sync(self.c.balance.sync_gain_perfect_block, SyncReason::PerfectBlock, None);
        }

        // 6. Low-hull relics (Emergency Ejectors) — pays out at the start of next turn.
        if !self.s.low_hull_triggered {
            for r in self.s.relics.clone() {
                if let RelicEffect::LowHull { threshold_pct, draw, energy } = self.c.relics[r as usize].effect
                    && self.s.titan.hull > 0
                    && self.s.titan.hull * 100 <= self.s.titan.max_hull * threshold_pct
                {
                    self.s.low_hull_triggered = true;
                    self.emit(EventKind::RelicTriggered { relic: r });
                    for p in &mut self.s.pilots {
                        p.next_turn_draw += draw;
                        p.next_turn_energy += energy;
                    }
                }
            }
        }

        // 7. Outcome / advance intents.
        if self.s.titan.hull <= 0 {
            self.end_run(false);
            return;
        }
        if self.check_wave_end() {
            return;
        }
        if let Some(k) = &mut self.s.kaiju {
            for p in &mut k.parts {
                if !p.broken {
                    p.intent_index += 1;
                }
            }
        }
        self.set_phase(Phase::TurnClimax);
    }

    fn end_run(&mut self, victory: bool) {
        let (total_turns, hull) = (self.s.total_turns, self.s.titan.hull);
        self.set_phase(if victory { Phase::Victory } else { Phase::Defeat });
        self.emit(EventKind::RunEnded { victory, total_turns, hull });
    }

    /// Returns true if the wave ended (and the phase moved on).
    fn check_wave_end(&mut self) -> bool {
        if !matches!(self.s.phase, Phase::CombatTurn) {
            return false;
        }
        if self.s.kaiju.as_ref().is_none_or(|k| k.core_hp > 0) {
            return false;
        }
        let (wave, turns) = (self.s.wave, self.s.wave_turn);
        self.emit(EventKind::WaveCleared { wave: wave as u8, turns });
        if wave + 1 >= self.c.waves.len() {
            self.end_run(true);
        } else {
            self.begin_draft();
        }
        true
    }

    // ------------------------------------------------------------ between waves

    fn offer_cards(&mut self, pilot: usize, count: usize) -> Vec<CardIdx> {
        let Some(st) = self.s.pilots[pilot].station else { return Vec::new() };
        let owned: Vec<CardIdx> = self.s.pilots[pilot].deck.iter().map(|d| d.card).collect();
        let pool = &self.c.stations[st as usize].draft;
        let mut fresh: Vec<CardIdx> = pool.iter().copied().filter(|c| !owned.contains(c)).collect();
        if fresh.len() < count {
            fresh = pool.clone();
        }
        self.s.rng.shuffle(&mut fresh);
        fresh.truncate(count);
        fresh
    }

    fn begin_draft(&mut self) {
        let n = self.n();
        let count = self.c.balance.draft_choices;
        let offers = (0..n).map(|i| self.offer_cards(i, count)).collect();
        self.s.draft = DraftState { offers, picks: vec![None; n] };
        self.set_phase(Phase::CardDraft);
        self.emit(EventKind::DraftOffered);
    }

    fn draft_pick(&mut self, pilot: u8, choice: usize) -> Result<(), EngineError> {
        self.require(Phase::CardDraft)?;
        self.pilot(pilot)?;
        let i = pilot as usize;
        if self.s.draft.picks[i].is_some() {
            return Err(EngineError::AlreadyChosen);
        }
        let card = *self.s.draft.offers[i].get(choice).ok_or(EngineError::InvalidChoice)?;
        self.s.draft.picks[i] = Some(choice);
        self.s.pilots[i].deck.push(DeckCard { card, bonus_damage: 0, bonus_shield: 0 });
        self.emit(EventKind::CardDrafted { pilot, card });
        if self.s.draft.picks.iter().all(Option::is_some) {
            self.after_draft();
        }
        Ok(())
    }

    fn after_draft(&mut self) {
        if self.s.wave == 0 {
            self.start_wave(1);
        } else {
            self.begin_relic_vote();
        }
    }

    fn begin_relic_vote(&mut self) {
        let n = self.n();
        let mut unowned: Vec<RelicIdx> = (0..self.c.relics.len() as RelicIdx).filter(|r| !self.s.has_relic(*r)).collect();
        if unowned.is_empty() {
            self.begin_hangar();
            return;
        }
        self.s.rng.shuffle(&mut unowned);
        unowned.truncate(self.c.balance.relic_choices);
        unowned.sort_unstable();
        self.s.relic_vote = RelicVoteState { offers: unowned, votes: vec![None; n] };
        self.set_phase(Phase::RelicVote);
    }

    fn relic_vote(&mut self, pilot: u8, choice: usize) -> Result<(), EngineError> {
        self.require(Phase::RelicVote)?;
        self.pilot(pilot)?;
        if choice >= self.s.relic_vote.offers.len() {
            return Err(EngineError::InvalidChoice);
        }
        self.s.relic_vote.votes[pilot as usize] = Some(choice);
        self.emit(EventKind::RelicVoteCast { pilot });
        if self.s.relic_vote.votes.iter().all(Option::is_some) {
            self.finish_relic_vote();
        }
        Ok(())
    }

    fn finish_relic_vote(&mut self) {
        let offers = self.s.relic_vote.offers.clone();
        let mut tally = vec![0u32; offers.len()];
        for v in self.s.relic_vote.votes.iter().flatten() {
            tally[*v] += 1;
        }
        let best = tally.iter().copied().max().unwrap_or(0);
        let tied: Vec<usize> = (0..offers.len()).filter(|&i| tally[i] == best).collect();
        let winner = tied[self.s.rng.below(tied.len())];
        self.gain_relic(offers[winner], RelicSource::Vote);
        self.begin_hangar();
    }

    fn begin_hangar(&mut self) {
        let n = self.n();
        let count = self.c.balance.hangar.bonus_card_choices;
        let offers = (0..n).map(|i| self.offer_cards(i, count)).collect();
        self.s.hangar = HangarState { offers, choices: vec![None; n], evolved: vec![false; n] };
        for p in &mut self.s.pilots {
            p.ready = false;
        }
        self.set_phase(Phase::Hangar);
    }

    fn hangar_choice(&mut self, pilot: u8, choice: HangarChoice) -> Result<(), EngineError> {
        self.require(Phase::Hangar)?;
        self.pilot(pilot)?;
        let i = pilot as usize;
        match choice {
            HangarChoice::RepairHull => {}
            HangarChoice::UpgradeCard { deck_index, mode } => {
                let d = self.s.pilots[i].deck.get(deck_index).ok_or(EngineError::InvalidChoice)?;
                let def = self.c.card(d.card);
                let ok = match mode {
                    UpgradeMode::Damage => def.first_damage().is_some(),
                    UpgradeMode::Shield => def.has_shield(),
                };
                if !ok {
                    return Err(EngineError::InvalidChoice);
                }
            }
            HangarChoice::DraftBonusCard { choice } => {
                if choice >= self.s.hangar.offers[i].len() {
                    return Err(EngineError::InvalidChoice);
                }
            }
        }
        self.s.hangar.choices[i] = Some(choice);
        self.emit(EventKind::HangarChoiceMade { pilot });
        Ok(())
    }

    fn apply_evolution(&mut self, pilot: u8, tier: String) -> Result<(), EngineError> {
        self.require(Phase::Hangar)?;
        self.pilot(pilot)?;
        if self.s.hangar.evolved[pilot as usize] {
            return Err(EngineError::AlreadyChosen);
        }
        if !self.c.cosmetics.evolution_tiers.iter().any(|e| e.id == tier) || self.s.appearance.evolution_tiers.contains(&tier) {
            return Err(EngineError::InvalidCosmetic(format!("evolution `{tier}`")));
        }
        self.s.hangar.evolved[pilot as usize] = true;
        self.s.appearance.evolution_tiers.push(tier.clone());
        self.emit(EventKind::EvolutionApplied { pilot, tier });
        let appearance = Box::new(self.s.appearance.clone());
        self.emit(EventKind::AppearanceUpdated { pilot: Some(pilot), appearance });
        Ok(())
    }

    fn attach_trophy(&mut self, pilot: u8, graft: String) -> Result<(), EngineError> {
        self.require(Phase::Hangar)?;
        self.pilot(pilot)?;
        if !self.s.appearance.unlocked_trophies.contains(&graft) || self.s.appearance.visual_attachments.contains(&graft) {
            return Err(EngineError::InvalidCosmetic(format!("trophy `{graft}`")));
        }
        self.s.appearance.visual_attachments.push(graft.clone());
        self.emit(EventKind::VisualAttachmentAdded { id: graft });
        let appearance = Box::new(self.s.appearance.clone());
        self.emit(EventKind::AppearanceUpdated { pilot: Some(pilot), appearance });
        Ok(())
    }

    fn finish_hangar(&mut self) {
        let n = self.n();
        let h = self.c.balance.hangar;
        for i in 0..n {
            match self.s.hangar.choices[i].unwrap_or(HangarChoice::RepairHull) {
                HangarChoice::RepairHull => self.repair_hull(h.repair_hull),
                HangarChoice::UpgradeCard { deck_index, mode } => {
                    if let Some(d) = self.s.pilots[i].deck.get_mut(deck_index) {
                        match mode {
                            UpgradeMode::Damage => d.bonus_damage += h.upgrade_damage,
                            UpgradeMode::Shield => d.bonus_shield += h.upgrade_shield,
                        }
                        let card = d.card;
                        self.emit(EventKind::CardUpgraded { pilot: i as u8, card });
                    }
                }
                HangarChoice::DraftBonusCard { choice } => {
                    if let Some(&card) = self.s.hangar.offers[i].get(choice) {
                        self.s.pilots[i].deck.push(DeckCard { card, bonus_damage: 0, bonus_shield: 0 });
                        self.emit(EventKind::CardDrafted { pilot: i as u8, card });
                    }
                }
            }
        }
        let next = self.s.wave + 1;
        self.start_wave(next);
    }

    fn force_advance(&mut self) -> Result<(), EngineError> {
        match self.s.phase {
            Phase::CardDraft => {
                for i in 0..self.n() {
                    if self.s.draft.picks[i].is_none() && self.s.phase == Phase::CardDraft {
                        self.draft_pick(i as u8, 0)?;
                    }
                }
                Ok(())
            }
            Phase::RelicVote => {
                self.finish_relic_vote();
                Ok(())
            }
            Phase::Hangar => {
                self.finish_hangar();
                Ok(())
            }
            other => Err(EngineError::WrongPhase(other)),
        }
    }
}
