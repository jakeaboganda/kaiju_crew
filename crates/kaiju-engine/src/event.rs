//! Mechanical events plus structured cinematic cues for the TV director.

use serde::{Deserialize, Serialize};

use crate::appearance::TitanAppearance;
use crate::content::CardIdx;
use crate::state::Phase;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Vfx {
    SlashArc,
    MissileSalvo,
    RailgunBeam,
    ShieldDome,
    CryoVent,
    EmpRing,
    Shockwave,
    TetherFlick,
    SyncBeam,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CameraPreset {
    OrbitSlow,
    LowAngleHero,
    TargetPartZoom,
    OverShoulder,
    ClimaxWide,
}

/// Presentation-only metadata. Never read back by the rules.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CinematicCue {
    pub vfx: Vfx,
    pub camera_preset: CameraPreset,
    /// 0..=160
    pub hitstop_ms: u16,
    /// 0.0..=1.0
    pub camera_shake: f32,
    pub time_scale_burst: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DamageSource {
    Card,
    Power,
    Relic,
    Riposte,
    Sync,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncReason {
    AllyLockOn,
    AllyTopple,
    FlickedCard,
    GiftedEnergy,
    PerfectBlock,
    Callout,
    CardEffect,
    Relic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RelicSource {
    Salvage,
    Vote,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum EventKind {
    PhaseChanged { phase: Phase },
    PilotJoined { pilot: u8, name: String },
    PilotLeft { pilot: u8 },
    StationClaimed { pilot: u8, station: u8 },
    AppearanceUpdated { pilot: Option<u8>, appearance: Box<TitanAppearance> },
    RunStarted { player_count: u8 },
    WaveStarted { wave: u8, core_hp: i32 },
    TurnStarted { turn: u32, wave_turn: u32 },
    CardPlayed { pilot: u8, card: CardIdx, instance: u32, target_part: Option<u8>, target_pilot: Option<u8>, cost: i32, redline: bool },
    DamageDealt { pilot: Option<u8>, part: Option<u8>, amount: i32, part_hp: i32, core_hp: i32, toppled: bool, source: DamageSource },
    PartBroken { part: u8, by: Option<u8>, salvage: bool, canceled_damage: i32 },
    PartRegenerated { part: u8, hp: i32 },
    ShieldChanged { shield: i32, delta: i32 },
    HeatChanged { heat: i32, delta: i32 },
    RedlineEntered { pilot: Option<u8> },
    LockOnApplied { part: u8, total: i32 },
    StaggerApplied { part: u8, total: i32 },
    PartToppled { part: u8, by: Option<u8> },
    PartMarked { part: u8, pilot: u8 },
    CardsDrawn { pilot: u8, count: i32 },
    EnergyChanged { pilot: u8, energy: i32, delta: i32, from: Option<u8> },
    CardFlicked { from: u8, to: u8, card: CardIdx, token: bool },
    JunkAdded { pilot: u8, card: CardIdx },
    JunkCleansed { pilot: u8, card: CardIdx },
    SyncChanged { sync: i32, delta: i32, reason: SyncReason, pilot: Option<u8> },
    SyncReady,
    SyncSwitch { pilot: u8 },
    SyncTriggered { damage: i32, cascade: bool, jams_cleansed: i32 },
    PowerApplied { pilot: u8, card: CardIdx },
    RelicTriggered { relic: u8 },
    PilotReady { pilot: u8 },
    TurnResolving { turn: u32 },
    OverheatPenalty { pilot: u8, hull_damage: i32 },
    HandDiscarded { pilot: u8, unplayed: Vec<CardIdx> },
    RedlineBlowback { cards: i32 },
    EnemyAttack { part: u8, damage: i32, blocked: i32, hull_damage: i32, pierce: bool, evaded: bool },
    JamBlocked { pilot: u8, part: u8 },
    PerfectBlock { shield_before: i32, incoming: i32 },
    HullChanged { hull: i32, delta: i32 },
    Phase2Triggered { regenerated_part: Option<u8> },
    WaveCleared { wave: u8, turns: u32 },
    DraftOffered,
    CardDrafted { pilot: u8, card: CardIdx },
    RelicVoteCast { pilot: u8 },
    RelicGained { relic: u8, source: RelicSource },
    TrophyUnlocked { graft: String },
    VisualAttachmentAdded { id: String },
    EvolutionApplied { pilot: u8, tier: String },
    HangarChoiceMade { pilot: u8 },
    CardUpgraded { pilot: u8, card: CardIdx },
    RunEnded { victory: bool, total_turns: u32, hull: i32 },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GameEvent {
    #[serde(flatten)]
    pub kind: EventKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cue: Option<CinematicCue>,
}

impl GameEvent {
    pub fn plain(kind: EventKind) -> Self {
        Self { kind, cue: None }
    }
}
