//! What happened, in order. The TV and the phones choreograph from this stream.

use serde::{Deserialize, Serialize};

use crate::appearance::TitanAppearance;
use crate::content::{CardIdx, SpecialKind, Symbol};
use crate::state::{BucketKind, FillVia, Phase};

/// One slot that was just filled.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Filled {
    pub bucket: u32,
    pub kind: BucketKind,
    pub part: Option<u8>,
    pub stage: u8,
    pub slot: u8,
    pub symbol: Symbol,
    pub spilled: bool,
}

/// Whose work an action was: a pilot who fired their Special on that target, else whoever filled the
/// most of it (the finishing blow settles a tie).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Mvp {
    pub mvp_pilot: u8,
    pub mvp_pilot_name: String,
    pub mvp_station: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum EventKind {
    PhaseChanged { phase: Phase },
    PilotJoined { pilot: u8, name: String },
    PilotLeft { pilot: u8 },
    StationClaimed { pilot: u8, station: u8 },
    AppearanceUpdated { pilot: Option<u8>, appearance: Box<TitanAppearance> },
    BriefingToggled { enabled: bool },
    RunStarted { player_count: u8 },
    BriefingStarted,
    /// A new step of the practice drill (1-3; the Chest Cannon is the fourth).
    SimStep { step: u8 },
    WaveStarted { wave: u8 },
    TurnStarted { turn: u32, wave_turn: u32, dangers: u8, dual: bool, locks: bool },
    /// The first turn on which a wave attacks with two dangers at once.
    Phase2Triggered,
    CoreExposed { bucket: u32 },
    CardPlayed { pilot: u8, card: CardIdx, instance: u32, target_bucket: u32, fills: Vec<Filled> },
    CardsDrawn { pilot: u8, count: u8 },
    /// A dead hand traded one card for a playable one from the pilot's own deck.
    HandCycled { pilot: u8 },
    /// Nobody could play anything: one open slot changed into an icon the crew holds.
    SlotRerouted { bucket: u32, stage: u8, slot: u8, symbol: Symbol },
    /// Icons with no home (nothing on screen wanted them).
    IconsWasted { pilot: u8, count: u8 },
    /// Slots filled by something other than a card.
    SlotsFilled { pilot: Option<u8>, via: FillVia, fills: Vec<Filled> },
    StageUnlocked { bucket: u32, stage: u8, by: Option<u8> },
    BucketCleared { bucket: u32, kind: BucketKind, part: Option<u8>, by: Option<u8>, via: FillVia },
    SpecialCharged { pilot: u8, charge: u8, max: u8 },
    SpecialReady { pilot: u8 },
    SpecialUsed { pilot: u8, special: SpecialKind },
    ClockExtended { ms: u32 },
    DeckEmpty { pilot: u8 },
    EmergencyReload { pilot: u8 },
    /// The core bucket is clear: the wave is won, the Chest Cannon is charging.
    CoreShattered { by: Option<u8> },
    ChestCannonFired,
    AllClear,
    TurnResolving { turn: u32, all_clear: bool },
    PartBroken { part: u8, by: Option<u8>, salvage: bool, mvp: Option<Mvp> },
    DangerBlocked { bucket: u32, part: Option<u8>, name: String, mvp: Option<Mvp> },
    EnemyAttack { bucket: u32, part: Option<u8>, name: String, plates: u8 },
    /// An attack that got through in the practice drill: it costs nothing.
    SimulatedHit { bucket: u32, part: Option<u8>, name: String },
    /// Every danger of the turn was stopped.
    PerfectBlock { dangers: u8 },
    CoreDestroyed { by: Option<u8>, mvp: Option<Mvp> },
    HullChanged { plates: u8, delta: i8 },
    LastPlate,
    WaveCleared { wave: u8, turns: u32 },
    CardDrafted { pilot: u8, card: CardIdx },
    RelicVoteCast { pilot: u8 },
    RelicGained { relic: u8 },
    TrophyUnlocked { graft: String },
    EvolutionApplied { tier: String },
    RunEnded { victory: bool, total_turns: u32, plates: u8, wave: u8 },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GameEvent {
    #[serde(flatten)]
    pub kind: EventKind,
}

impl GameEvent {
    pub fn plain(kind: EventKind) -> Self {
        Self { kind }
    }
}
