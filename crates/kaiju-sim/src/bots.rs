//! Heuristic bot personas. Bots are card-agnostic: every candidate play is tried on a cloned
//! state through the real reducer and scored with a persona-weighted evaluation function.

use kaiju_engine::content::{CardType, TargetKind};
use kaiju_engine::{apply_command, incoming_attacks, Command, ContentRegistry, GameState, HangarChoice, Phase, UpgradeMode, CORE_TARGET};
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, clap::ValueEnum)]
#[serde(rename_all = "snake_case")]
#[clap(rename_all = "snake_case")]
pub enum Persona {
    /// Coordinated crew: blocks what it can, chases Perfect Blocks, dances on the Redline.
    BalancedCrew,
    /// Everyone tunnel-visions damage and ignores the incoming hits.
    GreedyDps,
    /// Balanced intentions with ~20% couch-party misplays.
    ChaoticParty,
}

impl Persona {
    pub fn name(self) -> &'static str {
        match self {
            Persona::BalancedCrew => "balanced_crew",
            Persona::GreedyDps => "greedy_dps",
            Persona::ChaoticParty => "chaotic_party",
        }
    }
    fn weights(self) -> Weights {
        match self {
            Persona::BalancedCrew | Persona::ChaoticParty => Weights { core: 1.0, part: 0.7, part_alive: 4.0, hull_loss: 2.6, perfect_block: 4.0, redline_end: 1.6, misplay: if self == Persona::ChaoticParty { 0.2 } else { 0.0 } },
            Persona::GreedyDps => Weights { core: 1.3, part: 0.8, part_alive: 3.0, hull_loss: 0.25, perfect_block: 0.0, redline_end: 0.0, misplay: 0.0 },
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Weights {
    core: f64,
    part: f64,
    part_alive: f64,
    hull_loss: f64,
    perfect_block: f64,
    redline_end: f64,
    misplay: f64,
}

/// SplitMix64: tiny deterministic RNG for bot decisions (kept separate from the engine RNG).
#[derive(Debug, Clone)]
pub struct BotRng(pub u64);

impl BotRng {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    pub fn below(&mut self, n: usize) -> usize {
        if n <= 1 { 0 } else { (self.next() % n as u64) as usize }
    }
    pub fn chance(&mut self, p: f64) -> bool {
        p > 0.0 && (self.next() >> 11) as f64 / (1u64 << 53) as f64 <= p
    }
}

pub fn mix(a: u64, b: u64) -> u64 {
    let mut r = BotRng(a ^ b.wrapping_mul(0xD6E8_FEB8_6659_FD93));
    r.next()
}

/// `cooling` = second half of the turn: the crew stops valuing Heat and tries to leave Redline
/// before the Overheat check (the "Redline dance").
fn evaluate(s: &GameState, c: &ContentRegistry, w: &Weights, cooling: bool) -> f64 {
    match s.phase {
        Phase::Defeat => return -1.0e6,
        Phase::Victory => return 1.0e6,
        _ => {}
    }
    let n = s.pilots.len() as f64;
    let mut v = s.wave as f64 * 10_000.0;
    if !matches!(s.phase, Phase::CombatTurn | Phase::TurnClimax) {
        // Wave cleared: worth more than anything else on the board.
        return v + 5_000.0 + s.titan.hull as f64 * 3.0;
    }
    let t = &s.titan;
    if let Some(k) = &s.kaiju {
        v -= w.core * k.core_hp as f64;
        for p in k.parts.iter().filter(|p| !p.broken) {
            v -= w.part * p.hp as f64 + w.part_alive;
            v += 1.2 * (p.lock_on.len().min(2) as f64);
            if p.toppled {
                v += 1.5;
            }
            v += 0.8 * p.marks.iter().filter(|m| m.charges != Some(0)).count() as f64;
        }
        let attacks = incoming_attacks(s, c);
        let total: i32 = attacks.iter().map(|a| a.damage).sum();
        let mut shield = t.shield;
        let mut loss = 0;
        for a in &attacks {
            let direct = if a.pierce && !s.turn.anti_pierce { a.damage / 2 } else { 0 };
            let to_shield = a.damage - direct;
            let blocked = to_shield.min(shield);
            shield -= blocked;
            loss += direct + to_shield - blocked;
        }
        for p in &s.pilots {
            loss += p.hand.iter().map(|x| c.card(x.card).turn_end_hull_damage).sum::<i32>();
        }
        if t.hull - loss <= 0 {
            v -= 5_000.0;
        }
        let urgency = 1.0 + 1.5 * (1.0 - t.hull as f64 / t.max_hull.max(1) as f64);
        v -= w.hull_loss * urgency * loss as f64;
        let perfect = total > 0 && t.shield >= total;
        if perfect {
            v += w.perfect_block + 0.5 * n * w.perfect_block / 4.0;
            v += 4.5 * s.turn.ripostes.len() as f64 * w.core + 0.6 * n * s.turn.deflection_draw as f64;
        }
        v += 0.5 * shield.min(t.carry_shield_cap) as f64;
        if cooling {
            if s.in_redline() {
                v -= w.redline_end * n;
            }
            v -= 0.12 * t.heat as f64;
        } else if w.redline_end > 0.0 {
            // Heat is fuel while attacks are still coming: +2 per Attack card once in Redline.
            let attacks = s.pilots.iter().flat_map(|p| &p.hand).filter(|x| c.card(x.card).card_type == CardType::Attack).count().min(5) as f64;
            v += 0.3 * t.heat.min(t.redline_threshold) as f64;
            if s.in_redline() {
                v += 1.1 * attacks - 0.4 * n;
            }
        } else if s.in_redline() {
            v += 2.0;
        }
    }
    v += 1.4 * (1.0 + (1.0 - t.hull as f64 / t.max_hull.max(1) as f64)) * t.hull as f64;
    v += 0.09 * w.core * n * t.sync as f64 + if t.sync_ready { 3.0 } else { 0.0 };
    for p in &s.pilots {
        v += 1.5 * p.energy as f64 + 1.0 * p.next_turn_energy as f64 + 0.6 * p.next_turn_draw as f64;
        v += 0.7 * p.next_attack_bonus as f64 + if p.next_card_buff.is_some() { 1.0 } else { 0.0 };
        v += 5.0 * p.powers.len() as f64;
        for inst in &p.hand {
            let def = c.card(inst.card);
            v += if def.is_junk() {
                -1.0
            } else if let (Some((_, max_base)), Some(base)) = (def.retain_bonus_per_turn(), def.first_damage()) {
                // A charging Retain card is worth holding until it is nearly capped.
                let now = base + inst.retain_bonus;
                if now >= max_base { 0.5 } else { 1.6 * w.core * (now + 2) as f64 }
            } else {
                0.6
            };
        }
    }
    v
}

fn candidates(s: &GameState, c: &ContentRegistry, pilot: u8) -> Vec<Command> {
    let p = &s.pilots[pilot as usize];
    let n = s.pilots.len() as u8;
    let parts: Vec<u8> = s.kaiju.as_ref().map_or_else(Vec::new, |k| k.parts.iter().enumerate().filter(|(_, p)| !p.broken).map(|(i, _)| i as u8).collect());
    let mut out = Vec::new();
    let mut seen: Vec<(u16, i32, Option<i32>)> = Vec::new();
    for inst in &p.hand {
        let def = c.card(inst.card);
        let cost = inst.cost_override.unwrap_or(def.cost);
        if cost > p.energy || def.has(kaiju_engine::content::Keyword::Unplayable) {
            continue;
        }
        // Identical copies produce identical outcomes: evaluate one.
        let key = (inst.card, inst.bonus_damage + inst.retain_bonus * 100 + inst.bonus_shield * 10_000, inst.cost_override);
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        let mk = |part: Option<u8>, ally: Option<u8>| Command::PlayCard { pilot_id: pilot, card_instance_id: inst.id, target_part_id: part, target_pilot_id: ally, extra_card_instance_id: None };
        match def.target {
            TargetKind::None => out.push(mk(None, None)),
            TargetKind::Part | TargetKind::PartAndAlly => {
                for &i in &parts {
                    out.push(mk(Some(i), None));
                }
                if def.card_type == CardType::Attack || parts.is_empty() {
                    out.push(mk(Some(CORE_TARGET), None));
                }
            }
            TargetKind::Ally => {
                for a in (0..n).filter(|&a| a != pilot) {
                    out.push(mk(None, Some(a)));
                }
            }
            TargetKind::AnyPilot => {
                for a in 0..n {
                    out.push(mk(None, Some(a)));
                }
            }
        }
    }
    out
}

/// Choose this pilot's next play, or `None` to pass.
pub fn choose_play(s: &GameState, c: &ContentRegistry, persona: Persona, pilot: u8, cooling: bool, rng: &mut BotRng) -> Option<Command> {
    let w = persona.weights();
    let cands = candidates(s, c, pilot);
    if cands.is_empty() {
        return None;
    }
    if rng.chance(w.misplay) {
        // Couch misplay: slam a random card at a random target, or zone out and pass.
        return if rng.chance(0.3) { None } else { Some(cands[rng.below(cands.len())].clone()) };
    }
    let base = evaluate(s, c, &w, cooling);
    let mut best: Option<(f64, Command)> = None;
    for cmd in cands {
        let mut trial = s.clone();
        if apply_command(&mut trial, c, cmd.clone()).is_err() {
            continue;
        }
        let gain = evaluate(&trial, c, &w, cooling) - base;
        if gain > 0.05 && best.as_ref().is_none_or(|(g, _)| gain > *g) {
            best = Some((gain, cmd));
        }
    }
    best.map(|(_, cmd)| cmd)
}

pub fn choose_draft(s: &GameState, c: &ContentRegistry, persona: Persona, pilot: usize, offers: &[u16], rng: &mut BotRng) -> usize {
    if offers.is_empty() {
        return 0;
    }
    let random = rng.below(offers.len());
    let prefer = |want_attack: bool| offers.iter().position(|&o| (c.card(o).card_type == CardType::Attack) == want_attack).unwrap_or(random);
    let _ = pilot;
    match persona {
        Persona::ChaoticParty => random,
        Persona::GreedyDps => if rng.chance(0.75) { prefer(true) } else { random },
        Persona::BalancedCrew => {
            if rng.chance(0.5) {
                random
            } else {
                prefer(s.titan.hull * 100 > s.titan.max_hull * 60)
            }
        }
    }
}

pub fn choose_hangar(s: &GameState, c: &ContentRegistry, persona: Persona, pilot: usize, rng: &mut BotRng) -> HangarChoice {
    let deck = &s.pilots[pilot].deck;
    let upgrade = || -> Option<HangarChoice> {
        // Upgrade the hardest-hitting attack that is not already upgraded.
        deck.iter()
            .enumerate()
            .filter(|(_, d)| d.bonus_damage == 0 && c.card(d.card).first_damage().is_some())
            .max_by_key(|(i, d)| (c.card(d.card).first_damage().unwrap_or(0), std::cmp::Reverse(*i)))
            .map(|(deck_index, _)| HangarChoice::UpgradeCard { deck_index, mode: UpgradeMode::Damage })
            .or_else(|| deck.iter().position(|d| c.card(d.card).has_shield()).map(|deck_index| HangarChoice::UpgradeCard { deck_index, mode: UpgradeMode::Shield }))
    };
    let bonus = HangarChoice::DraftBonusCard { choice: rng.below(s.hangar.offers[pilot].len().max(1)) };
    match persona {
        Persona::GreedyDps => upgrade().unwrap_or(bonus),
        Persona::ChaoticParty => match rng.below(3) {
            0 => HangarChoice::RepairHull,
            1 => upgrade().unwrap_or(bonus),
            _ => bonus,
        },
        Persona::BalancedCrew => {
            if s.titan.hull * 100 < s.titan.max_hull * 70 {
                HangarChoice::RepairHull
            } else if rng.chance(0.5) {
                upgrade().unwrap_or(bonus)
            } else {
                bonus
            }
        }
    }
}
