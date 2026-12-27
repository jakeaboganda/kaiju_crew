//! KAIJU CREW rules engine: a pure, deterministic, zero-I/O reducer.
//!
//! `apply_command(&mut GameState, &ContentRegistry, Command) -> Result<Vec<GameEvent>, EngineError>`
//! is the only way state changes. Given the same seed, content and command sequence the
//! resulting state and event stream are bit-identical on every platform (integer math only).
#![deny(clippy::unwrap_used)]

pub mod appearance;
pub mod command;
pub mod content;
pub mod effects;
pub mod engine;
pub mod error;
pub mod event;
pub mod state;
pub mod view;

pub use appearance::{AppearancePatch, ColorPalette, TitanAppearance};
pub use command::{Command, HangarChoice, UpgradeMode};
pub use content::{CardIdx, ContentError, ContentRegistry, ContentSources};
pub use effects::EffectOp;
pub use engine::{apply_command, incoming_attacks, intent_damage, IncomingAttack};
pub use error::EngineError;
pub use event::{CameraPreset, CinematicCue, DamageSource, EventKind, GameEvent, SyncReason, Vfx};
pub use state::{CardInstance, GameState, KaijuState, PartState, Phase, Pilot, CORE_TARGET};
