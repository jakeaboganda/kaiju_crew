//! Player / server intents fed to the reducer.

use serde::{Deserialize, Serialize};

use crate::appearance::AppearancePatch;
use crate::campaign::SectorId;
use crate::content::{Kit, Livery, Module, VoiceGender};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Command {
    AddPilot { name: String },
    RemovePilot { pilot_id: u8 },
    ClaimStation { pilot_id: u8, station: String },
    /// Lobby: the two packs on top of the station's core cards.
    SelectLoadoutPacks { pilot_id: u8, pack_1: Kit, pack_2: Module },
    /// Lobby: the paint on this pilot's mech and helmet. Any number of pilots may wear the same one.
    SelectLivery { pilot_id: u8, livery_id: Livery },
    /// Lobby: the voice this mech has on the radio.
    SelectVoiceGender { pilot_id: u8, gender: VoiceGender },
    UpdateAppearance { pilot_id: u8, patch: AppearancePatch },
    /// Lobby toggle: play the three-card TV briefing before Wave 1.
    SetBriefing { enabled: bool },
    StartRun,
    /// The five waves in order, without a War Room.
    StartGauntlet,
    /// The four-step practice drill instead of a run. Nothing in it can be lost.
    StartSim,
    /// Ends the briefing (timer expiry or a skip): on to the War Room, or Wave 1 of a gauntlet.
    EndBriefing,
    PlayCard { pilot_id: u8, card_instance_id: u32, target_bucket_id: u32 },
    /// `target` picks the bucket for a Special that hits just one; without it the best one is taken.
    UseSpecial { pilot_id: u8, #[serde(default)] target: Option<u32> },
    /// Keep the remaining actions: this pilot is done for the turn.
    EndTurn { pilot_id: u8 },
    /// Empty hand and empty deck: reshuffle everything for one plate of the pilot's own armor.
    EmergencyReload { pilot_id: u8 },
    /// Every connected pilot held the button together (or the failsafe ran out): ends the wave.
    FireChestCannon,
    /// The clock ran out, every bucket is clear, or everybody's orders are locked.
    ResolveTurn,
    /// Leaves `TurnClimax`: next turn, the victory shot or defeat. Leaves `WaveVictory`: the blast doors,
    /// or the lobby after a drill. Leaves `ReconHold`: the drop. Leaves `WaveOutro`: the War Room or hangar. Leaves the War Room once a
    /// deployment is locked: the drop.
    AdvanceTurn,
    DraftPick { pilot_id: u8, choice: usize },
    RelicVote { pilot_id: u8, choice: usize },
    /// Who should carry the prototype card into the finale.
    PrototypeVote { pilot_id: u8, to: u8 },
    /// Where to drop next. May be changed until the vote closes.
    SectorVote { pilot_id: u8, sector: SectorId },
    /// The station's once-per-run move on the map. `sector`: where the pylon goes.
    MapAction { pilot_id: u8, #[serde(default)] sector: Option<SectorId> },
    /// Closes the vote: majority wins, ties are drawn. Whoever has not upgraded gets a random card.
    Deploy,
    /// Leaves a hangar for the next wave. Whoever has not chosen gets a random card or no vote.
    ForceAdvance,
    /// From the end screen back to the lobby with the same crew and stations.
    Rematch,
}
