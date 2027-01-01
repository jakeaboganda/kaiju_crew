//! Flat, ID-indexed game state.

use rand::{RngCore, SeedableRng};
use rand_chacha::ChaCha8Rng;
use serde::{Deserialize, Serialize};

use crate::appearance::TitanAppearance;
use crate::campaign::{DropKind, SectorId, WarRoomState, DROPS};
use crate::content::{CardIdx, ContentRegistry, Kit, Livery, VoiceGender, Module, Packs, PassiveKind, RelicIdx, SlotRow, StationIdx, Symbol};

pub const MAX_PILOTS: usize = 6;
pub const MIN_PILOTS: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Lobby,
    /// Three comic cards on the TV before Wave 1.
    Briefing,
    /// A live wave opens from the air: a helicopter circles the Kaiju until the whole crew has said go.
    ReconHold,
    /// The squad drops in. Nobody can act.
    BattleIntro,
    CombatTurn,
    TurnClimax,
    /// The exposed core is clear: every standing pilot holds one button and the squad ends the Kaiju.
    ChestCannon,
    /// The Kaiju is down: the camera circles the squad until the whole crew wants to move on.
    WaveVictory,
    /// The blast doors close on the battlefield. Nothing can be done until they open.
    WaveOutro,
    /// Between the drops of a live run: upgrades, then the vote on where to go next. Also the launch.
    WarRoom,
    /// Gauntlet hangar after Waves 1 and 3: one power card each.
    CardDraft,
    /// Gauntlet hangar after Waves 2 and 4: one relic for the crew, plus a repair.
    RelicVote,
    Defeat,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// Four drops chosen in the War Room, then the apex.
    #[default]
    Live,
    /// All five waves in order, without a map: what the simulator sizes the Kaijus with.
    Gauntlet,
    /// The holographic drill: four steps, no way to fail.
    TrainingSim,
}

/// The shape the squad stands in this turn. Every one of them keeps clear of the Kaiju; the TV owns the ground.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Formation {
    #[default]
    WideSemicircle,
    VWedgePincer,
    LeftFlankPush,
    RightFlankPush,
}

impl Formation {
    pub const CYCLE: [Self; 4] = [Self::WideSemicircle, Self::VWedgePincer, Self::LeftFlankPush, Self::RightFlankPush];
    /// The shape of a wave's turn (1-based).
    pub fn of_turn(wave_turn: u32) -> Self {
        Self::CYCLE[wave_turn.saturating_sub(1) as usize % Self::CYCLE.len()]
    }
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
    /// Index drawn with the given weights; `None` when they are all zero.
    pub fn weighted(&mut self, weights: &[u32]) -> Option<usize> {
        let total: u32 = weights.iter().sum();
        if total == 0 {
            return None;
        }
        let mut r = self.below(total as usize) as u32;
        for (i, w) in weights.iter().enumerate() {
            if r < *w {
                return Some(i);
            }
            r -= w;
        }
        None
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardInstance {
    pub id: u32,
    pub card: CardIdx,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pilot {
    pub name: String,
    pub station: Option<StationIdx>,
    /// Chosen in the lobby. Meaningless without a station.
    pub packs: Packs,
    /// Kept for the run and for the next one.
    pub livery: Livery,
    /// Who speaks for this mech; `None` is the station's own choice. Kept like the paint.
    #[serde(default)]
    pub voice: Option<VoiceGender>,
    /// The cards this pilot owns for the run; each wave starts from a fresh shuffle of them.
    pub deck: Vec<CardIdx>,
    /// Top of the pile is the end of the vector.
    pub draw_pile: Vec<CardInstance>,
    pub hand: Vec<CardInstance>,
    pub discard: Vec<CardInstance>,
    pub special_charge: u8,
    /// Armor on this pilot's own mech. None left: the mech is down.
    pub plates: u8,
    /// Action cells left this turn.
    pub actions: u8,
    /// Ended the turn early.
    pub holding: bool,
    /// Tactician: the next card is Wild all over.
    pub wild_ready: bool,
    /// Attacks aimed at this mech so far in the wave.
    pub aggro: u32,
    /// Armor before the last hangar repair, while the crew is still in that hangar.
    pub mended_from: Option<u8>,
    /// Cryo: this card (instance id) cannot be played until the ice breaks.
    pub iced: Option<u32>,
    /// Repair Pier: the next Emergency Reload costs nothing.
    pub free_reload: bool,
}

impl Pilot {
    pub fn new(name: String) -> Self {
        Self {
            name,
            station: None,
            packs: (Kit::Breaker, Module::Overdrive),
            livery: Livery::Default,
            voice: None,
            deck: Vec::new(),
            draw_pile: Vec::new(),
            hand: Vec::new(),
            discard: Vec::new(),
            special_charge: 0,
            plates: 0,
            actions: 0,
            holding: false,
            wild_ready: false,
            aggro: 0,
            mended_from: None,
            iced: None,
            free_reload: false,
        }
    }
    pub fn standing(&self) -> bool {
        self.plates > 0
    }
    /// May still do something this turn.
    pub fn active(&self) -> bool {
        self.standing() && self.actions > 0 && !self.holding
    }
    pub fn out_of_cards(&self) -> bool {
        self.hand.is_empty() && self.draw_pile.is_empty()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BucketKind {
    /// Red: clear it before the turn ends or the mech it is aimed at loses a plate. New every turn.
    Danger,
    /// Cyan: clear it to bring a downed mech back. Any icon fits.
    Reboot,
    /// Gold: keeps its progress between turns; clearing it breaks the part.
    Part,
    /// The exposed core: clearing it wins the wave.
    Core,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FillVia {
    Card,
    Special,
    /// The bonus of a station's passive.
    Passive,
    Relic,
    /// The sector the squad is fighting for, or a map action from the War Room.
    Sector,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Fill {
    /// `None` for relics.
    pub pilot: Option<u8>,
    pub spilled: bool,
    pub via: FillVia,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Slot {
    pub symbol: Symbol,
    pub fill: Option<Fill>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stage {
    pub slots: Vec<Slot>,
}

impl Stage {
    pub fn is_clear(&self) -> bool {
        self.slots.iter().all(|s| s.fill.is_some())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bucket {
    pub id: u32,
    pub kind: BucketKind,
    /// The part this bucket belongs to (`None`: the Kaiju's body / core).
    pub part: Option<u8>,
    pub name: String,
    /// More than one stage means an ordered lock: a stage opens when the one before it is clear.
    pub stages: Vec<Stage>,
    pub cleared_by: Option<u8>,
    /// Danger: the pilot under attack (`None`: the whole squad). Reboot: the pilot who is down.
    pub target: Option<u8>,
    /// Slots that were full when the turn began: the damage everybody has already seen land.
    pub start_filled: usize,
}

/// Does a slot showing `slot` take this icon? Wild fits anywhere, and a Wild slot takes anything.
pub fn fits(slot: Symbol, icon: Symbol) -> bool {
    icon == Symbol::Wild || slot == Symbol::Wild || slot == icon
}

impl Bucket {
    /// The stage that currently accepts icons.
    pub fn open_stage(&self) -> Option<usize> {
        self.stages.iter().position(|s| !s.is_clear())
    }
    pub fn is_clear(&self) -> bool {
        self.open_stage().is_none()
    }
    pub fn total(&self) -> usize {
        self.stages.iter().map(|s| s.slots.len()).sum()
    }
    pub fn filled(&self) -> usize {
        self.stages.iter().flat_map(|s| &s.slots).filter(|s| s.fill.is_some()).count()
    }
    pub fn left(&self) -> usize {
        self.total() - self.filled()
    }
    /// Unlocked, unfilled symbols.
    pub fn open_symbols(&self) -> impl Iterator<Item = Symbol> + '_ {
        self.open_stage().into_iter().flat_map(|i| self.stages[i].slots.iter().filter(|s| s.fill.is_none()).map(|s| s.symbol))
    }
    /// Does an unlocked empty slot take this icon?
    pub fn accepts(&self, symbol: Symbol) -> bool {
        self.open_symbols().any(|s| fits(s, symbol))
    }
    /// Something is still behind a padlock.
    pub fn is_locked(&self) -> bool {
        self.open_stage().is_some_and(|i| i + 1 < self.stages.len())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PartState {
    /// Inactive parts are scenery on this wave: visible, never targeted.
    pub active: bool,
    pub broken: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KaijuState {
    pub parts: Vec<PartState>,
    pub phase2: bool,
    pub core_exposed: bool,
    pub dead: bool,
    /// Rotates which part attacks.
    pub attack_index: usize,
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
    /// The vote is closed and this one won.
    pub won: Option<RelicIdx>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GameState {
    pub seed: u64,
    pub rng: Rng,
    pub phase: Phase,
    pub briefing_enabled: bool,
    pub mode: Mode,
    /// 1-4 during a drill, 0 otherwise.
    pub sim_step: u8,
    /// This crew has finished the drill.
    pub sim_done: bool,
    /// The apex is down (or the last wave of a gauntlet).
    pub won: bool,
    pub pilots: Vec<Pilot>,
    pub appearance: TitanAppearance,
    pub relics: Vec<RelicIdx>,
    pub kaiju: Option<KaijuState>,
    /// Everything on screen this turn, cleared ones included (they leave at the next turn).
    pub buckets: Vec<Bucket>,
    /// 0-based.
    pub wave: usize,
    /// Turn number within the current wave (1-based once combat starts).
    pub wave_turn: u32,
    pub total_turns: u32,
    /// Pilot ids from the left of the line to the right: who stands where this turn.
    pub turn_slot_order: Vec<u8>,
    pub draft: DraftState,
    pub relic_vote: RelicVoteState,
    /// Live runs only.
    pub war: Option<WarRoomState>,
    pub next_instance_id: u32,
    pub next_bucket_id: u32,
}

impl GameState {
    pub fn new(seed: u64, content: &ContentRegistry) -> Self {
        Self {
            seed,
            rng: Rng::new(seed),
            phase: Phase::Lobby,
            briefing_enabled: true,
            mode: Mode::Live,
            sim_step: 0,
            sim_done: false,
            won: false,
            pilots: Vec::new(),
            appearance: TitanAppearance::default_for(content),
            relics: Vec::new(),
            kaiju: None,
            buckets: Vec::new(),
            wave: 0,
            wave_turn: 0,
            total_turns: 0,
            turn_slot_order: Vec::new(),
            draft: DraftState::default(),
            relic_vote: RelicVoteState::default(),
            war: None,
            next_instance_id: 1,
            next_bucket_id: 1,
        }
    }

    pub fn formation(&self) -> Formation {
        Formation::of_turn(self.wave_turn)
    }
    /// Where a pilot stands in the line, 0 = far left.
    pub fn slot_of(&self, pilot: u8) -> u8 {
        self.turn_slot_order.iter().position(|p| *p == pilot).map_or(pilot, |i| i as u8)
    }

    pub fn has_passive(&self, content: &ContentRegistry, passive: PassiveKind) -> bool {
        self.pilots.iter().any(|p| p.station.is_some_and(|s| content.stations[s as usize].passive == passive))
    }
    /// Bucket sizes of the current wave for this squad.
    pub fn row(&self, content: &ContentRegistry) -> SlotRow {
        let (n, aegis) = (self.pilots.len(), self.has_passive(content, PassiveKind::Guardian));
        let row = content.waves[self.wave].row(n, aegis);
        match &self.war {
            // An attack on the base just before the finale is no harder than the last drop.
            Some(w) => row.scaled(content.campaign.threat_pct(n, aegis, if w.deployment.is_some_and(|d| d.kind == DropKind::BaseDefense) { w.drop.min(DROPS) } else { w.drop })),
            None => row,
        }
    }
    /// The sector whose battlefield modifier is in force.
    pub fn modifier(&self) -> Option<SectorId> {
        self.war.as_ref().and_then(WarRoomState::modifier)
    }
    pub fn is_over(&self) -> bool {
        self.won || self.phase == Phase::Defeat
    }
    pub fn bucket(&self, id: u32) -> Option<&Bucket> {
        self.buckets.iter().find(|b| b.id == id)
    }
    /// Buckets that still need icons.
    pub fn active_buckets(&self) -> impl Iterator<Item = &Bucket> {
        self.buckets.iter().filter(|b| !b.is_clear())
    }
    /// Every mech still up has spent its actions or ended its turn.
    pub fn orders_locked(&self) -> bool {
        self.phase == Phase::CombatTurn && !self.pilots.iter().any(Pilot::active)
    }
    /// Active parts still on the Kaiju.
    pub fn weak_points(&self) -> usize {
        self.kaiju.as_ref().map_or(0, |k| k.parts.iter().filter(|p| p.active && !p.broken).count())
    }
    pub fn squad_down(&self) -> bool {
        !self.pilots.iter().any(Pilot::standing)
    }
    pub fn all_clear(&self) -> bool {
        self.phase == Phase::CombatTurn && !self.buckets.is_empty() && self.buckets.iter().all(Bucket::is_clear)
    }
}
