//! Player / server intents fed to the reducer.

use serde::{Deserialize, Serialize};

use crate::appearance::AppearancePatch;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Command {
    AddPilot { name: String },
    RemovePilot { pilot_id: u8 },
    ClaimStation { pilot_id: u8, station: String },
    UpdateAppearance { pilot_id: u8, patch: AppearancePatch },
    /// Lobby toggle: play the three-card TV briefing before Wave 1.
    SetBriefing { enabled: bool },
    StartRun,
    /// Ends the briefing (timer expiry or a skip) and deploys Wave 1.
    EndBriefing,
    PlayCard { pilot_id: u8, card_instance_id: u32, target_bucket_id: u32 },
    UseSpecial { pilot_id: u8 },
    /// Empty hand and empty deck: reshuffle everything for one hull plate.
    EmergencyReload { pilot_id: u8 },
    /// Every connected pilot held the button together (or the failsafe ran out): ends the wave.
    FireChestCannon,
    /// The clock ran out, or every bucket is clear.
    ResolveTurn,
    /// Leaves `TurnClimax`: next turn, the wave's outro or defeat. Leaves `WaveOutro`: next hangar or victory.
    AdvanceTurn,
    DraftPick { pilot_id: u8, choice: usize },
    RelicVote { pilot_id: u8, choice: usize },
    /// Timer expiry in a hangar: resolves whoever has not chosen.
    ForceAdvance,
    /// From the end screen back to the lobby with the same crew and stations.
    Rematch,
}
