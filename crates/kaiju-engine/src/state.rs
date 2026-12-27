//! Flat, ID-indexed game state. All rules math is integer.

use rand_chacha::ChaCha8Rng;
use rand::{RngCore, SeedableRng};
use serde::{Deserialize, Serialize};

use crate::appearance::TitanAppearance;
use crate::command::HangarChoice;
use crate::content::{CardIdx, ContentRegistry, RelicIdx, StationIdx};
use crate::effects::{NextCardBuff, PowerEffect};

/// `target_part_id` value that addresses the Kaiju Core directly.
pub const CORE_TARGET: u8 = 255;
pub const MAX_PILOTS: usize = 6;
pub const MIN_PILOTS: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Lobby,
    CombatTurn,
    TurnClimax,
    CardDraft,
    RelicVote,
    Hangar,
    Victory,
    Defeat,
}

/// Deterministic RNG wrapper. Only raw `next_u32` is used so results never depend on the
/// sampling algorithms of a particular `rand` release.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rng(ChaCha8Rng);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Self(ChaCha8Rng::seed_from_u64(seed))
    }
    /// Uniform-ish integer in `0..n` (n > 0) via widening multiply.
    pub fn below(&mut self, n: usize) -> usize {
        if n <= 1 {
            return 0;
        }
        ((self.0.next_u32() as u64 * n as u64) >> 32) as usize
    }
    pub fn shuffle<T>(&mut self, items: &mut [T]) {
        for i in (1..items.len()).rev() {
            let j = self.below(i + 1);
            items.swap(i, j);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeckCard {
    pub card: CardIdx,
    /// Permanent Hangar upgrades.
    pub bonus_damage: i32,
    pub bonus_shield: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardInstance {
    pub id: u32,
    pub card: CardIdx,
    pub bonus_damage: i32,
    pub bonus_shield: i32,
    /// Damage gained while Retained (wave-scoped, capped by the card's `max_base`).
    pub retain_bonus: i32,
    /// Cost override for this turn only (Comms Relay, Copy Link).
    pub cost_override: Option<i32>,
    /// Removed from play at turn end if still in hand (Copy Link copies).
    pub temporary: bool,
    /// Gains Exhaust regardless of the card definition.
    pub force_exhaust: bool,
    /// Pilot who flicked this card/token here (cleared once played or discarded).
    pub flicked_from: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pilot {
    pub name: String,
    pub station: Option<StationIdx>,
    pub deck: Vec<DeckCard>,
    pub draw_pile: Vec<CardInstance>,
    pub hand: Vec<CardInstance>,
    pub discard: Vec<CardInstance>,
    pub exhaust: Vec<CardInstance>,
    pub powers: Vec<PowerEffect>,
    pub energy: i32,
    /// Portion of `energy` gifted by allies this turn (spending it builds Sync).
    pub gifted_energy: i32,
    pub ready: bool,
    pub sync_switch: bool,
    pub cards_played: i32,
    pub attacks_played: i32,
    pub next_card_buff: Option<NextCardBuff>,
    pub next_card_buff_from: Option<u8>,
    pub next_attack_bonus: i32,
    pub next_turn_energy: i32,
    pub next_turn_draw: i32,
}

impl Pilot {
    pub fn new(name: String) -> Self {
        Self {
            name,
            station: None,
            deck: Vec::new(),
            draw_pile: Vec::new(),
            hand: Vec::new(),
            discard: Vec::new(),
            exhaust: Vec::new(),
            powers: Vec::new(),
            energy: 0,
            gifted_energy: 0,
            ready: false,
            sync_switch: false,
            cards_played: 0,
            attacks_played: 0,
            next_card_buff: None,
            next_card_buff_from: None,
            next_attack_bonus: 0,
            next_turn_energy: 0,
            next_turn_draw: 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Callout {
    pub bonus_damage: i32,
    /// Remaining attacks that benefit; `None` = all turn.
    pub charges: Option<i32>,
    pub sync: i32,
    pub break_bonus_energy: i32,
    pub by: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PartState {
    pub hp: i32,
    pub max_hp: i32,
    pub broken: bool,
    pub intent_index: usize,
    /// One entry per Lock-On stack: the pilot who applied it.
    pub lock_on: Vec<u8>,
    pub stagger: i32,
    pub stagger_by: Option<u8>,
    pub toppled: bool,
    pub toppled_by: Option<u8>,
    pub marks: Vec<Callout>,
    pub jam_cancelled: bool,
    /// Pilots targeted by this turn's Station Jam rider (rolled at turn start).
    pub jam_targets: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KaijuState {
    pub wave: usize,
    pub core_hp: i32,
    pub core_max: i32,
    pub parts: Vec<PartState>,
    pub phase2: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TurnState {
    /// Bitmask of pilots protected by Firewall Intercept.
    pub firewalled: u8,
    pub evade: bool,
    pub reduce_all_incoming: i32,
    pub anti_pierce: bool,
    pub ripostes: Vec<i32>,
    pub deflection_draw: i32,
    pub redline_entered: bool,
    pub sync_cascade_armed: Option<(i32, i32)>,
    /// Every card played this turn in order: (pilot, card).
    pub plays: Vec<(u8, CardIdx)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TitanState {
    pub hull: i32,
    pub max_hull: i32,
    pub shield: i32,
    pub carry_shield_cap: i32,
    pub heat: i32,
    pub redline_threshold: i32,
    pub sync: i32,
    pub sync_ready: bool,
    /// Finisher multiplier armed by Sync Cascade.
    pub sync_cascade: Option<(i32, i32)>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DraftState {
    /// Per pilot: offered cards.
    pub offers: Vec<Vec<CardIdx>>,
    pub picks: Vec<Option<usize>>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RelicVoteState {
    pub offers: Vec<RelicIdx>,
    pub votes: Vec<Option<usize>>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HangarState {
    pub offers: Vec<Vec<CardIdx>>,
    pub choices: Vec<Option<HangarChoice>>,
    pub evolved: Vec<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GameState {
    pub seed: u64,
    pub rng: Rng,
    pub phase: Phase,
    pub pilots: Vec<Pilot>,
    pub titan: TitanState,
    pub appearance: TitanAppearance,
    pub relics: Vec<RelicIdx>,
    pub kaiju: Option<KaijuState>,
    pub wave: usize,
    /// Turn number within the current wave (1-based once combat starts).
    pub wave_turn: u32,
    pub total_turns: u32,
    pub turn: TurnState,
    pub draft: DraftState,
    pub relic_vote: RelicVoteState,
    pub hangar: HangarState,
    pub low_hull_triggered: bool,
    pub next_instance_id: u32,
}

impl GameState {
    pub fn new(seed: u64, content: &ContentRegistry) -> Self {
        Self {
            seed,
            rng: Rng::new(seed),
            phase: Phase::Lobby,
            pilots: Vec::new(),
            titan: TitanState { hull: 0, max_hull: 0, shield: 0, carry_shield_cap: 0, heat: 0, redline_threshold: 0, sync: 0, sync_ready: false, sync_cascade: None },
            appearance: TitanAppearance::default_for(content),
            relics: Vec::new(),
            kaiju: None,
            wave: 0,
            wave_turn: 0,
            total_turns: 0,
            turn: TurnState::default(),
            draft: DraftState::default(),
            relic_vote: RelicVoteState::default(),
            hangar: HangarState::default(),
            low_hull_triggered: false,
            next_instance_id: 1,
        }
    }

    pub fn player_count(&self) -> usize {
        self.pilots.len()
    }

    pub fn in_redline(&self) -> bool {
        self.titan.redline_threshold > 0 && self.titan.heat >= self.titan.redline_threshold
    }

    pub fn has_relic(&self, idx: RelicIdx) -> bool {
        self.relics.contains(&idx)
    }

    pub fn is_over(&self) -> bool {
        matches!(self.phase, Phase::Victory | Phase::Defeat)
    }
}
