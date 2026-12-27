//! Collaborative Kaiju / Titan creator state.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::content::ContentRegistry;
use crate::error::EngineError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ColorPalette {
    pub primary_tint: String,
    pub secondary_tint: String,
    pub glow: String,
    pub finish: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TitanAppearance {
    pub name: String,
    pub chassis_id: String,
    pub head_crest: String,
    pub dorsal_mount: String,
    pub color_palette: ColorPalette,
    /// station id -> weapon skin id
    pub station_weapons: BTreeMap<String, String>,
    /// Relic ids and trophy graft ids physically bolted onto the rig, in attach order.
    pub visual_attachments: Vec<String>,
    /// Trophy grafts unlocked by breaking Salvage Parts (attachable at the Hangar).
    pub unlocked_trophies: Vec<String>,
    pub evolution_tiers: Vec<String>,
}

/// Partial update: every field optional so pilots never lock each other out.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AppearancePatch {
    pub name: Option<String>,
    pub chassis_id: Option<String>,
    pub head_crest: Option<String>,
    pub dorsal_mount: Option<String>,
    pub primary_tint: Option<String>,
    pub secondary_tint: Option<String>,
    pub glow: Option<String>,
    pub finish: Option<String>,
    /// Weapon skin for the patching pilot's own station.
    pub station_weapon: Option<String>,
}

impl TitanAppearance {
    pub fn default_for(content: &ContentRegistry) -> Self {
        let c = &content.cosmetics;
        Self {
            name: c.default_name.clone(),
            chassis_id: c.defaults.chassis_id.clone(),
            head_crest: c.defaults.head_crest.clone(),
            dorsal_mount: c.defaults.dorsal_mount.clone(),
            color_palette: ColorPalette {
                primary_tint: c.defaults.primary_tint.clone(),
                secondary_tint: c.defaults.secondary_tint.clone(),
                glow: c.defaults.glow.clone(),
                finish: c.defaults.finish.clone(),
            },
            station_weapons: BTreeMap::new(),
            visual_attachments: Vec::new(),
            unlocked_trophies: Vec::new(),
            evolution_tiers: Vec::new(),
        }
    }

    /// Validate a patch against content and apply it. `station` is the patching pilot's station id.
    pub fn apply_patch(&mut self, content: &ContentRegistry, patch: &AppearancePatch, station: Option<&str>) -> Result<(), EngineError> {
        let c = &content.cosmetics;
        let bad = |what: &str, id: &str| EngineError::InvalidCosmetic(format!("{what} `{id}`"));
        let mut next = self.clone();
        if let Some(name) = &patch.name {
            let name: String = name.trim().chars().filter(|ch| !ch.is_control()).take(c.max_name_len).collect();
            if name.is_empty() {
                return Err(bad("name", ""));
            }
            next.name = name;
        }
        if let Some(id) = &patch.chassis_id {
            if !c.chassis.iter().any(|x| &x.id == id) {
                return Err(bad("chassis", id));
            }
            next.chassis_id = id.clone();
        }
        if let Some(id) = &patch.head_crest {
            if !c.head_crests.iter().any(|x| &x.id == id) {
                return Err(bad("head_crest", id));
            }
            next.head_crest = id.clone();
        }
        if let Some(id) = &patch.dorsal_mount {
            if !c.dorsal_mounts.iter().any(|x| &x.id == id) {
                return Err(bad("dorsal_mount", id));
            }
            next.dorsal_mount = id.clone();
        }
        if let Some(id) = &patch.primary_tint {
            if !c.hull_tints.iter().any(|x| &x.id == id) {
                return Err(bad("primary_tint", id));
            }
            next.color_palette.primary_tint = id.clone();
        }
        if let Some(id) = &patch.secondary_tint {
            if !c.hull_tints.iter().any(|x| &x.id == id) {
                return Err(bad("secondary_tint", id));
            }
            next.color_palette.secondary_tint = id.clone();
        }
        if let Some(id) = &patch.glow {
            if !c.glows.iter().any(|x| &x.id == id) {
                return Err(bad("glow", id));
            }
            next.color_palette.glow = id.clone();
        }
        if let Some(id) = &patch.finish {
            if !c.finishes.iter().any(|x| &x.id == id) {
                return Err(bad("finish", id));
            }
            next.color_palette.finish = id.clone();
        }
        if let Some(id) = &patch.station_weapon {
            let Some(station) = station else {
                return Err(EngineError::InvalidCosmetic("claim a station before choosing its weapon".into()));
            };
            if !c.station_weapons.iter().any(|w| &w.id == id && w.station == station) {
                return Err(bad("station_weapon", id));
            }
            next.station_weapons.insert(station.to_string(), id.clone());
        }
        *self = next;
        Ok(())
    }
}
