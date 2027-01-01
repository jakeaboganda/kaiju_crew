//! What happened, in order. The TV and the phones choreograph from this stream.

use serde::{Deserialize, Serialize};

use crate::appearance::TitanAppearance;
use crate::campaign::{DropKind, SectorId};
use crate::content::{CardIdx, DefenseVerb, PassiveKind, SpecialKind, Symbol, Livery, VoiceGender};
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
    /// Came on top, from a station's passive.
    pub bonus: bool,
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
    /// Other packs on top of the core cards.
    LoadoutChanged { pilot: u8 },
    AppearanceUpdated { pilot: Option<u8>, appearance: Box<TitanAppearance> },
    BriefingToggled { enabled: bool },
    RunStarted { player_count: u8 },
    BriefingStarted,
    /// A new step of the practice drill (1-3; the Chest Cannon is the fourth).
    SimStep { step: u8 },
    WaveStarted { wave: u8 },
    TurnStarted { turn: u32, wave_turn: u32, dangers: u8, dual: bool, locks: bool, rampage: bool },
    /// The first turn on which a wave attacks with several dangers at once.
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
    /// A station's passive did something for the card just played: `count` slots or cards, on `bucket`
    /// or for `ally`.
    PassiveFired { pilot: u8, passive: PassiveKind, bucket: Option<u32>, count: u8, ally: Option<u8> },
    /// Slots filled by something other than a card.
    SlotsFilled { pilot: Option<u8>, via: FillVia, fills: Vec<Filled> },
    StageUnlocked { bucket: u32, stage: u8, by: Option<u8> },
    BucketCleared { bucket: u32, kind: BucketKind, part: Option<u8>, by: Option<u8>, via: FillVia },
    SpecialCharged { pilot: u8, charge: u8, max: u8 },
    SpecialReady { pilot: u8 },
    SpecialUsed { pilot: u8, special: SpecialKind },
    /// Padlocks blown open: every stage of the bucket takes icons now.
    LocksShattered { bucket: u32, by: u8 },
    /// Extra action cells for everybody else who is standing.
    ActionsGranted { by: u8, count: u8 },
    LiveryChanged { pilot: u8, livery_id: Livery },
    VoiceChanged { pilot: u8, gender: VoiceGender },
    /// Everybody is go: the squad leaves the bay.
    DropInitiated,
    /// A pilot ended the turn early.
    PilotHeld { pilot: u8 },
    /// Nobody has an action left and something is still open.
    OrdersLocked,
    DeckEmpty { pilot: u8 },
    EmergencyReload { pilot: u8 },
    /// The core bucket is clear: the wave is won, the Chest Cannon is charging.
    CoreShattered { by: Option<u8> },
    ChestCannonFired,
    AllClear,
    TurnResolving { turn: u32, all_clear: bool },
    /// `contributors`: everybody who filled a slot of it.
    PartBroken { part: u8, by: Option<u8>, salvage: bool, contributors: Vec<u8>, mvp: Option<Mvp> },
    /// `defense`: the way the MVP's mech stops things.
    DangerBlocked { bucket: u32, part: Option<u8>, name: String, target: Option<u8>, defense: DefenseVerb, contributors: Vec<u8>, mvp: Option<Mvp> },
    /// Got through: every mech in `targets` loses a plate.
    EnemyAttack { bucket: u32, part: Option<u8>, name: String, targets: Vec<u8> },
    /// An attack that got through in the practice drill: it costs nothing.
    SimulatedHit { bucket: u32, part: Option<u8>, name: String, target: Option<u8> },
    /// Every danger of the turn was stopped.
    PerfectBlock { dangers: u8 },
    CoreDestroyed { by: Option<u8>, contributors: Vec<u8>, mvp: Option<Mvp> },
    PlatesChanged { pilot: u8, plates: u8, delta: i8 },
    LastPlate { pilot: u8 },
    MechDowned { pilot: u8 },
    /// Back up with one plate, in the middle of the wave.
    MechRebooted { pilot: u8, by: Option<u8>, contributors: Vec<u8> },
    WaveCleared { wave: u8, turns: u32 },
    /// `replaced`: the weak card that left the deck for it.
    CardDrafted { pilot: u8, card: CardIdx, replaced: Option<CardIdx> },
    RelicVoteCast { pilot: u8 },
    RelicGained { relic: u8 },
    /// The map is up. What happened since the last drop is in the War Room's `report`.
    WarRoomOpened { drop: u8 },
    PrototypeVoteCast { pilot: u8, to: u8 },
    PrototypeAwarded { pilot: u8, card: CardIdx },
    SectorVoted { pilot: u8, sector: SectorId },
    MapActionUsed { pilot: u8, sector: Option<SectorId> },
    /// The squad is on its way. `tied`: sectors that had to be drawn from.
    DeploymentLocked { kind: DropKind, sector: Option<SectorId>, tied: Vec<SectorId> },
    /// The sector itself did something: shells from the depot, or the salvo of the comms array.
    SectorFired { sector: SectorId },
    CardFrozen { pilot: u8, instance: u32 },
    IceShattered { pilot: u8, instance: u32 },
    /// Magma: cards burned out of the magazine into the discard pile.
    AmmoScorched { pilot: u8, count: u8 },
    /// EMP: these weak points ask for other icons now.
    IconsScrambled { buckets: Vec<u32> },
    TrophyUnlocked { graft: String },
    EvolutionApplied { tier: String },
    RunEnded { victory: bool, total_turns: u32, standing: u8, wave: u8 },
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
