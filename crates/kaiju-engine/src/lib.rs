//! KAIJU CREW rules engine: a pure, deterministic, zero-I/O reducer.
//!
//! `apply_command(&mut GameState, &ContentRegistry, Command) -> Result<Vec<GameEvent>, EngineError>`
//! is the only way state changes. Given the same seed, content and command sequence the
//! resulting state and event stream are bit-identical on every platform.
//!
//! The game itself has no arithmetic for players: cards carry icons, buckets on the TV have icon
//! slots, and a turn is about what the squad does with two actions per mech.
#![deny(clippy::unwrap_used)]

pub mod appearance;
pub mod campaign;
pub mod command;
pub mod content;
pub mod engine;
pub mod error;
pub mod event;
pub mod state;
pub mod view;
mod warroom;

pub use appearance::{AppearancePatch, ColorPalette, TitanAppearance};
pub use campaign::{BreachStrain, DropKind, SectorId, SectorStatus, WarBeat, WarRoomState};
pub use command::Command;
pub use content::{CardIdx, ContentError, ContentRegistry, ContentSources, DefenseVerb, Kit, Livery, Module, Packs, PassiveKind, SpecialKind, Symbol, VoiceGender};
pub use engine::{anyone_can_act, apply_command, can_play, can_reload, playable, special_targets, special_usable, takes, turn_clock_ms, wild_on};
pub use warroom::{map_action_ready, prep_done};
pub use error::EngineError;
pub use event::{EventKind, Filled, GameEvent, Mvp};
pub use view::IconCount;
pub use state::{Bucket, BucketKind, CardInstance, Fill, FillVia, GameState, KaijuState, Mode, PartState, Phase, Pilot, Slot, Stage};
