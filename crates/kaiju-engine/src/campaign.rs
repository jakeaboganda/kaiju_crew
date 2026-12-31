//! The War Room: which sectors are under attack, what ignoring them does, and how close the night is
//! to being lost. The content comes from `content/campaign.json`, the state lives in `GameState::war`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// Drops before the finale.
pub const DROPS: u8 = 4;
/// The finale, counted like a drop.
pub const FINALE: u8 = DROPS + 1;
/// More would not fit on a phone.
pub const MAX_BREACHES: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SectorId {
    NavalDrydock,
    PowerGrid,
    MunitionsDepot,
    CommsArray,
    RiftBarrier,
}

impl SectorId {
    pub const ALL: [Self; 5] = [Self::NavalDrydock, Self::PowerGrid, Self::MunitionsDepot, Self::CommsArray, Self::RiftBarrier];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SectorStatus {
    Online,
    Breach,
    /// Lost for the rest of the run.
    Blackout,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BreachStrain {
    /// One card in every hand is frozen each turn, until its pilot plays a Wild.
    Cryo,
    /// Attacks that get through also burn ammo.
    Magma,
    /// Weak points change the icons they ask for between turns.
    Emp,
    /// One more padlock on a weak point, later on the core as well.
    Armored,
}

impl BreachStrain {
    pub const ALL: [Self; 4] = [Self::Cryo, Self::Magma, Self::Emp, Self::Armored];
}

// ---------------------------------------------------------------- content

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SectorDef {
    pub id: SectorId,
    pub name: String,
    /// How much there is to lose: the second Kaiju of the night picks a richer sector than the first.
    pub value: u8,
    pub mod_name: String,
    pub mod_text: String,
    pub reward: String,
    /// The reward after an OVERCLOCK.
    pub reward_boosted: String,
    pub blackout_name: String,
    pub blackout_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StrainDef {
    pub id: BreachStrain,
    pub name: String,
    pub text: String,
    pub color: String,
    /// Tint of the storm behind the Kaiju.
    pub sky: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DropDef {
    /// Kaijus (wave ids) that always surface before this drop, while there is room on the map.
    pub spawn: Vec<String>,
    /// Who may fill the map up afterwards.
    pub fresh: Vec<String>,
    pub min_breaches: usize,
    /// Who attacks the base if it happens before this drop.
    pub defense: Vec<String>,
    /// A new breach opens here first, if the sector is up and quiet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_sector: Option<SectorId>,
}

/// What the phones ask first in the War Room that follows a drop.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Prep {
    /// Straight to the map: before the first drop.
    #[default]
    None,
    Draft,
    Relic,
    /// A draft, and a vote on who carries the prototype card into the finale.
    DraftPrototype,
}

impl Prep {
    pub fn drafts(self) -> bool {
        matches!(self, Self::Draft | Self::DraftPrototype)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MapActionDef {
    pub name: String,
    pub text: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DoomRules {
    /// The apex surfaces at once.
    pub max: u8,
    /// Every new breach arrives mutated.
    pub surge: u8,
    /// The base is attacked, once.
    pub defense: u8,
    /// Something was left alone.
    pub ignored: u8,
    /// On top, for each sector that goes dark.
    pub blackout: u8,
    pub rift_blackout: u8,
    pub rift_saved: u8,
    pub rift_saved_boosted: u8,
    pub defended: u8,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SectorRules {
    pub voltage_special: u8,
    pub bonus_ammo: usize,
    pub bonus_ammo_boosted: usize,
    pub ration_ammo: usize,
    pub salvo_turn: u32,
    pub rift_clock_ms: u64,
    pub intercept_ms: u64,
    pub magma_ammo: usize,
    pub core_lock_from_drop: u8,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WarTimers {
    /// The TV shows what happened; phones wait.
    pub aftermath_ms: u64,
    /// The red alert before a base defense or an early apex, after the aftermath.
    pub alert_ms: u64,
    pub vote_ms: u64,
    /// The vote clock starts by itself if the crew never gets through its upgrades.
    pub prep_idle_ms: u64,
    /// Everybody agrees: time to see the last vote land.
    pub lock_ms: u64,
    /// The cursor flickers between tied sectors.
    pub tie_ms: u64,
    /// The verdict stands on both screens while the route is drawn.
    pub verdict_ms: u64,
    /// The picture snaps into the sector.
    pub launch_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Campaign {
    pub sectors: Vec<SectorDef>,
    pub hq_name: String,
    /// Where the apex surfaces once the Rift Barrier is gone.
    pub harbor_name: String,
    pub strains: Vec<StrainDef>,
    pub drops: Vec<DropDef>,
    /// After drop 1, 2, 3 and 4.
    pub prep: Vec<Prep>,
    pub apex: String,
    pub prototype_card: String,
    /// By station id.
    pub map_actions: BTreeMap<String, MapActionDef>,
    pub doom: DoomRules,
    pub rules: SectorRules,
    pub timers: WarTimers,
    /// How hard each drop hits (1-4, then the finale), in percent of the Kaiju's own slot row, by crew size.
    pub threat: BTreeMap<String, Vec<u32>>,
    pub threat_no_aegis: BTreeMap<String, Vec<u32>>,
}

impl Campaign {
    pub fn sector(&self, id: SectorId) -> &SectorDef {
        self.sectors.iter().find(|s| s.id == id).unwrap_or(&self.sectors[0])
    }
    pub fn threat_pct(&self, players: usize, aegis: bool, drop: u8) -> u32 {
        let own = if aegis { None } else { self.threat_no_aegis.get(&players.to_string()) };
        own.or_else(|| self.threat.get(&players.to_string())).and_then(|t| t.get(usize::from(drop.max(1)) - 1)).copied().unwrap_or(100)
    }
    /// Problems with the file itself; `waves` and `stations` are the ids it may refer to.
    pub fn problems(&self, waves: &[&str], stations: &[&str]) -> Vec<String> {
        let mut errs = Vec::new();
        let mut miss = |cond: bool, what: String| {
            if !cond {
                errs.push(format!("campaign.json: {what}"));
            }
        };
        miss(self.sectors.len() == 5 && SectorId::ALL.iter().all(|id| self.sectors.iter().any(|s| s.id == *id)), "all five sectors must be there once".into());
        miss(self.strains.len() == 4 && BreachStrain::ALL.iter().all(|id| self.strains.iter().any(|s| s.id == *id)), "all four strains must be there once".into());
        miss(self.drops.len() == usize::from(DROPS) && self.prep.len() == usize::from(DROPS), format!("expected {DROPS} drops and {DROPS} preps"));
        for (i, d) in self.drops.iter().enumerate() {
            miss((2..=MAX_BREACHES).contains(&d.min_breaches) && d.spawn.len() <= MAX_BREACHES, format!("drop {} must open with 2-{MAX_BREACHES} breaches", i + 1));
            miss(!d.fresh.is_empty() && !d.defense.is_empty(), format!("drop {} needs `fresh` and `defense` Kaijus", i + 1));
            for w in d.spawn.iter().chain(&d.fresh).chain(&d.defense) {
                miss(waves.contains(&w.as_str()) && *w != self.apex, format!("drop {} names `{w}`, which is not an ordinary Kaiju", i + 1));
            }
        }
        miss(waves.contains(&self.apex.as_str()), format!("unknown apex `{}`", self.apex));
        for s in stations {
            miss(self.map_actions.contains_key(*s), format!("station `{s}` has no map action"));
        }
        miss(self.doom.surge < self.doom.defense && self.doom.defense < self.doom.max, "doom thresholds must rise".into());
        for (table, sizes) in [(&self.threat, 2..=6usize), (&self.threat_no_aegis, 2..=5)] {
            for n in sizes {
                miss(table.get(&n.to_string()).is_some_and(|t| t.len() == usize::from(FINALE) && t.iter().all(|p| (30..=300).contains(p))), format!("threat row for {n} players must have {FINALE} values of 30-300"));
            }
        }
        errs
    }
}

// ---------------------------------------------------------------- state

/// A Kaiju sitting on a sector.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Breach {
    /// Index into the waves.
    pub kaiju: u8,
    pub strain: Option<BreachStrain>,
    /// Ignored once already: ignored again, the sector goes dark.
    pub blackout_risk: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct SectorState {
    pub id: SectorId,
    pub status: SectorStatus,
    pub breach: Option<Breach>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DropKind {
    Sector,
    BaseDefense,
    Apex,
}

/// Where the squad is going, or fighting right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Deployment {
    pub kind: DropKind,
    /// `None` for the base and for the harbor.
    pub sector: Option<SectorId>,
    pub kaiju: u8,
    pub strain: Option<BreachStrain>,
    /// The apex came before the last drop.
    pub emergency: bool,
    /// Map actions that were in play at the launch.
    pub overclocked: bool,
    pub intercept: bool,
    /// The pilots who bought the opening cut and the salvo, until it has been used.
    pub vanguard: Option<u8>,
    pub salvo: Option<u8>,
    /// The breach was at risk and the pylon stands here.
    pub shielded: Option<SectorId>,
}

/// Map actions waiting for the launch: who armed them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Armed {
    pub overclock: Option<u8>,
    pub intercept: Option<u8>,
    pub vanguard: Option<u8>,
    pub salvo: Option<u8>,
    pub pylon: Option<u8>,
    /// Which sector the pylon was placed on; without one the ignored breach at most risk gets it.
    pub pylon_at: Option<SectorId>,
}

/// One line of the aftermath, in the order the TV tells it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WarBeat {
    Saved { sector: SectorId, boosted: bool },
    Defended,
    Held { sector: SectorId },
    /// Without a strain: nobody can read it through the static.
    Mutated { sector: SectorId, strain: Option<BreachStrain> },
    Blackout { sector: SectorId },
    Doom { from: u8, to: u8 },
    Surge,
    BaseDefense,
    EmergencyApex,
    Spawned { sector: SectorId },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WarRoomState {
    /// 1-4, then 5 for the finale: the one being planned or fought.
    pub drop: u8,
    pub sectors: Vec<SectorState>,
    pub doom: u8,
    pub surge: bool,
    pub base_defended: bool,
    /// Strains are on screen in spite of the static.
    pub scanned: bool,
    pub prep: Prep,
    pub votes: Vec<Option<SectorId>>,
    /// Who should get the prototype.
    pub prototype_votes: Vec<Option<u8>>,
    pub prototype_to: Option<u8>,
    pub action_used: Vec<bool>,
    pub armed: Armed,
    /// Sectors that shared the most votes when the last vote closed.
    pub tied: Vec<SectorId>,
    /// How the last vote came out, in words. `None` when nobody was asked.
    pub vote_summary: Option<String>,
    /// Set while the launch plays, and for the battle after it.
    pub deployment: Option<Deployment>,
    pub report: Vec<WarBeat>,
    /// What the apex takes over, known once the last drop is over.
    pub heir: Option<BreachStrain>,
    /// Save rewards that wait for a battle or a draft.
    pub precharged_drops: u8,
    pub bonus_ammo: usize,
    pub extra_choices: usize,
    /// Extra cards in every magazine of the battle that is on.
    pub bonus_loaded: usize,
}

impl WarRoomState {
    pub fn new(pilots: usize) -> Self {
        Self {
            drop: 1,
            sectors: SectorId::ALL.iter().map(|id| SectorState { id: *id, status: SectorStatus::Online, breach: None }).collect(),
            doom: 0,
            surge: false,
            base_defended: false,
            scanned: false,
            prep: Prep::None,
            votes: vec![None; pilots],
            prototype_votes: vec![None; pilots],
            prototype_to: None,
            action_used: vec![false; pilots],
            armed: Armed::default(),
            tied: Vec::new(),
            vote_summary: None,
            deployment: None,
            report: Vec::new(),
            heir: None,
            precharged_drops: 0,
            bonus_ammo: 0,
            extra_choices: 0,
            bonus_loaded: 0,
        }
    }
    pub fn sector(&self, id: SectorId) -> &SectorState {
        self.sectors.iter().find(|s| s.id == id).unwrap_or(&self.sectors[0])
    }
    pub fn sector_mut(&mut self, id: SectorId) -> &mut SectorState {
        let i = self.sectors.iter().position(|s| s.id == id).unwrap_or(0);
        &mut self.sectors[i]
    }
    pub fn dark(&self, id: SectorId) -> bool {
        self.sector(id).status == SectorStatus::Blackout
    }
    /// Sectors that can be voted for.
    pub fn targets(&self) -> Vec<SectorId> {
        self.sectors.iter().filter(|s| s.breach.is_some()).map(|s| s.id).collect()
    }
    /// Nobody can read the strains.
    pub fn is_static(&self) -> bool {
        self.dark(SectorId::CommsArray) && !self.scanned
    }
    /// The sector whose battlefield modifier is in force.
    pub fn modifier(&self) -> Option<SectorId> {
        self.deployment.and_then(|d| d.sector)
    }
    pub fn strain(&self) -> Option<BreachStrain> {
        self.deployment.and_then(|d| d.strain)
    }
}
