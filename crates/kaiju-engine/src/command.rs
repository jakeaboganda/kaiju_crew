//! Player / server intents fed to the reducer.

use serde::{Deserialize, Serialize};

use crate::appearance::AppearancePatch;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpgradeMode {
    Damage,
    Shield,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HangarChoice {
    RepairHull,
    UpgradeCard { deck_index: usize, mode: UpgradeMode },
    DraftBonusCard { choice: usize },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Command {
    AddPilot { name: String },
    RemovePilot { pilot_id: u8 },
    ClaimStation { pilot_id: u8, station: String },
    UpdateAppearance { pilot_id: u8, patch: AppearancePatch },
    StartRun,
    PlayCard {
        pilot_id: u8,
        card_instance_id: u32,
        #[serde(default)]
        target_part_id: Option<u8>,
        #[serde(default)]
        target_pilot_id: Option<u8>,
        #[serde(default)]
        extra_card_instance_id: Option<u32>,
    },
    EndTurnReady { pilot_id: u8 },
    /// Fired when all pilots are ready or the combat timer expires.
    ResolveTurn,
    /// Leaves `TurnClimax` and starts the next bullet-time turn.
    AdvanceTurn,
    TriggerSync { pilot_id: u8 },
    DraftPick { pilot_id: u8, choice: usize },
    RelicVote { pilot_id: u8, choice: usize },
    HangarChoice { pilot_id: u8, choice: HangarChoice },
    ApplyEvolution { pilot_id: u8, tier_id: String },
    AttachTrophy { pilot_id: u8, graft_id: String },
    /// Timer expiry in Draft / RelicVote / Hangar: auto-resolve whoever has not chosen.
    ForceAdvance,
}
