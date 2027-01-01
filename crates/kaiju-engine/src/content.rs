//! Human-editable content (`content/*.json`) and the validated `ContentRegistry`.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::campaign::Campaign;

pub type CardIdx = u16;
pub type StationIdx = u8;
pub type RelicIdx = u8;

pub const WAVES: usize = 5;

#[derive(Debug, thiserror::Error)]
pub enum ContentError {
    #[error("cannot read {path}: {source}")]
    Io { path: String, source: std::io::Error },
    #[error("cannot parse {file}: {source}")]
    Parse { file: String, source: serde_json::Error },
    #[error("content validation failed:\n  - {}", .0.join("\n  - "))]
    Invalid(Vec<String>),
}

/// The whole vocabulary of the game.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Symbol {
    Strike,
    Shield,
    Charge,
    Thrust,
    /// Fits any single open slot. Never appears as a slot.
    Wild,
}

impl Symbol {
    pub const BASE: [Symbol; 4] = [Symbol::Strike, Symbol::Shield, Symbol::Charge, Symbol::Thrust];
}

// ---------------------------------------------------------------- balance

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Specials {
    /// OVERCHARGE: discarded cards every standing pilot shuffles back into their deck.
    pub overcharge_cards: usize,
    /// UPLINK: slots filled, and extra actions for everybody else.
    pub uplink_slots: usize,
    pub uplink_actions: u8,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Timers {
    /// Shortest a briefing slide stays locked, and the quiet reading time after its voice line. Then
    /// every pilot confirms it; an idle crew is moved on after `briefing_idle_ms`.
    pub briefing_slide_ms: u64,
    pub briefing_read_ms: u64,
    pub briefing_idle_ms: u64,
    /// Everybody is ready: the 3-2-1 before a launch.
    pub launch_ms: u64,
    /// Everybody has confirmed a slide or a victory: time to see the last tick before moving on.
    pub agree_ms: u64,
    /// Everybody has chosen in the hangar: "CREW READY" before the doors close.
    pub crew_ready_ms: u64,
    /// The Kaiju hits the ground before phones may confirm the victory.
    pub victory_lock_ms: u64,
    /// New targets are on screen, the clock has not started and nobody can play yet.
    pub scan_ms: u64,
    /// The squad takes up new marks before that look, from a wave's second turn on.
    pub scramble_ms: u64,
    /// ...and look at the new targets for this long instead of `scan_ms`: the run already gave some of it.
    pub rescan_ms: u64,
    /// The drop at the start of a wave, from the TV having it loaded to the first look at the targets.
    pub battle_intro_ms: u64,
    /// The very first turn after a briefing never runs below this.
    pub grace_ms: u64,
    /// Bigger crews talk more, so they get longer turns: percent of the wave's `turn_ms` for crews of 2, 3, 4, 5 and 6.
    pub crew_clock_pct: [u64; 5],
    /// The one timed step of the practice drill.
    pub sim_turn_ms: u64,
    /// Quiet reading time after a teaching callout's voice line (its own minimum is in callouts.json).
    pub callout_read_ms: u64,
    /// "ALL CLEAR" or "TIME UP" between the end of a turn and the climax: heads up, look at the TV.
    pub all_clear_ms: u64,
    /// How long everybody must hold FIRE CHEST CANNON together, and when it fires by itself.
    pub cannon_hold_ms: u64,
    pub cannon_failsafe_ms: u64,
    /// Nobody can act any more (no cards, specials or reloads): the clock is cut to this.
    pub stranded_ms: u64,
    /// Turn Climax length: `clamp(base + per_beat * beats, min, max)`.
    pub climax_base_ms: u64,
    pub climax_per_beat_ms: u64,
    pub climax_min_ms: u64,
    pub climax_max_ms: u64,
    /// How long the server waits for the TV's `climax_complete` before advancing on its own.
    pub climax_ack_fallback_ms: u64,
    /// How long the first turn of a wave waits for the TV's `wave_ready` before its clock starts anyway.
    pub wave_ready_fallback_ms: u64,
    /// How long a wave that waits for the display goes on waiting once no display is left.
    pub tv_back_ms: u64,
    /// The blast doors, before any phone unlocks or hangar clock starts.
    pub wave_outro_ms: u64,
    pub draft_ms: u64,
    pub relic_vote_ms: u64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Cinematics {
    pub base_time_scale: f32,
    pub burst_time_scale: f32,
    pub burst_ms: u32,
    pub hitstop_min_ms: u32,
    pub hitstop_max_ms: u32,
    pub hitstop_break_ms: u32,
    /// Icons in one strike that make it a "critical".
    pub heavy_hit_icons: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Balance {
    /// Armor of one mech.
    pub max_plates: u8,
    /// Action cells of one mech per turn.
    pub actions: u8,
    /// Icons it takes to bring a downed mech back.
    pub reboot_slots: usize,
    /// What every standing mech loses when a rampage gets through.
    pub rampage_plates: u8,
    pub hand_size: usize,
    pub deck_size: usize,
    pub special_max: u8,
    pub draft_choices: usize,
    pub relic_choices: usize,
    /// Plates every surviving mech gets back in a hangar. A downed one is recovered with a single plate.
    pub hangar_repair: u8,
    /// Evolution tier bolted on after clearing wave N (1-based key).
    pub evolutions: BTreeMap<String, String>,
    pub specials: Specials,
    pub timers: Timers,
    pub cinematics: Cinematics,
}

// ---------------------------------------------------------------- cards

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CardTier {
    Starter,
    /// Drafted at the Field Hangar.
    Power,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CardDef {
    pub id: String,
    pub name: String,
    pub tier: CardTier,
    pub symbols: Vec<Symbol>,
    /// Shuffles this many of your discarded cards back into your deck.
    #[serde(default)]
    pub reload: u8,
    /// Extra Special Charge on top of the usual one.
    #[serde(default)]
    pub charge: u8,
}

#[derive(Debug, Clone, Deserialize)]
struct CardsFile {
    cards: Vec<CardDef>,
}

// ---------------------------------------------------------------- stations

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpecialKind {
    /// Fill every open Strike slot of one part or core.
    Cleave,
    /// Block one danger outright, whoever it is aimed at.
    Intercept,
    /// Everybody standing gets discarded cards back, and one downed mech reboots.
    Overcharge,
    /// Blow the padlocks off one bucket and fill its Thrust slots.
    Breach,
    /// One slot in every part and core.
    Barrage,
    /// Two slots of anything, and one more action for everybody else.
    Uplink,
}

/// What a station does on every card, all game long. Nobody presses anything for these.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PassiveKind {
    /// A Shield icon on an attack counts twice.
    Guardian,
    /// A Thrust icon is Wild on any attack.
    Evader,
    /// A Strike icon on a weak point counts twice.
    Breaker,
    /// Every card with a Charge icon also fills one slot of another target.
    Siege,
    /// Every card gives one back to the ally with the least ammo.
    Support,
    /// The first card of the turn is Wild all over.
    Tactician,
}

/// How a mech stops an attack: picks the animation and the stamp on the TV.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DefenseVerb {
    ShieldBlock,
    JetEvade,
    CounterSlash,
    Interrupt,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StationDef {
    pub id: String,
    pub name: String,
    /// Two or three words.
    pub role: String,
    pub weapon_socket: String,
    pub icon: String,
    pub signature: Symbol,
    /// One word: what this station is.
    pub title: String,
    /// Who is on the radio until the pilot chooses. The server fills it in from `assets/voice/pilot-lines.json`.
    #[serde(skip)]
    pub default_voice: VoiceGender,
    pub passive: PassiveKind,
    /// The passive in five words or so, icons included.
    pub passive_label: String,
    /// How this mech stops an attack.
    pub defense: DefenseVerb,
    pub special: SpecialKind,
    /// How much of the Kaiju's attention this mech draws, in percent of a backline one.
    pub aggro_pct: u32,
    pub special_name: String,
    /// Micro-label on the phone button.
    pub special_label: String,
    /// The cards that are always in the deck: what makes this station itself.
    pub core: Vec<(String, u8)>,
    /// The two cards of each Specialist Module.
    pub modules: Modules,
    /// What a pilot has who never opens the loadout.
    pub default_packs: Packs,
    pub draft_pool: Vec<String>,
    /// Cards the Extended Magazines relic adds.
    pub magazine: Vec<String>,
    #[serde(skip)]
    pub core_cards: Vec<CardIdx>,
    /// By [`Kit`] and [`Module`].
    #[serde(skip)]
    pub kit_cards: [Vec<CardIdx>; 3],
    #[serde(skip)]
    pub module_cards: [Vec<CardIdx>; 3],
    /// Core and default packs.
    #[serde(skip)]
    pub starter: Vec<CardIdx>,
    #[serde(skip)]
    pub draft: Vec<CardIdx>,
    #[serde(skip)]
    pub extra: Vec<CardIdx>,
}

/// A tactical coating. What each looks like is in `web/src/shared/liveries.ts`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Livery {
    /// The station's own colours.
    #[default]
    Default,
    Crimson,
    NavalBlue,
    TacticalRose,
    IndustrialGold,
    TacticalTeal,
    ArcticWhite,
    StealthObsidian,
}

/// Which of a station's two pilots is on the radio.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VoiceGender {
    #[default]
    Male,
    Female,
}

/// Pack 1, the Tactical Kit: three cards, the same for every station.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kit {
    Guard,
    Breaker,
    Mobility,
}
impl Kit {
    pub const ALL: [Kit; 3] = [Kit::Guard, Kit::Breaker, Kit::Mobility];
}

/// Pack 2, the Specialist Module: two cards cut for the station.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Module {
    Overdrive,
    Combo,
    Wildcard,
}
impl Module {
    pub const ALL: [Module; 3] = [Module::Overdrive, Module::Combo, Module::Wildcard];
}

/// Both choices of one pilot.
pub type Packs = (Kit, Module);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Kits {
    pub guard: Vec<String>,
    pub breaker: Vec<String>,
    pub mobility: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Modules {
    pub overdrive: Vec<String>,
    pub combo: Vec<String>,
    pub wildcard: Vec<String>,
}

pub const CORE_CARDS: usize = 6;
pub const KIT_CARDS: usize = 3;
pub const MODULE_CARDS: usize = 2;

#[derive(Debug, Clone, Deserialize)]
struct StationsFile {
    kits: Kits,
    stations: Vec<StationDef>,
}

// ---------------------------------------------------------------- relics

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RelicEffect {
    /// Every mech gets this many plates back right now.
    Repair { plates: u8 },
    /// Every danger starts with this many slots filled.
    DangerPrefill { slots: u8 },
    /// Specials need this many cards.
    SpecialCost { cards: u8 },
    /// Every pilot's deck gains their station's magazine.
    Magazines,
    /// Every pilot starts each wave with this many extra cards from their station's magazine.
    QuickLoad { cards: u8 },
    /// Clearing a danger fills this many part / core slots.
    Spillover { slots: u8 },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RelicDef {
    pub id: String,
    pub name: String,
    pub asset_id: String,
    /// A few words, shown on the phone and TV vote.
    pub text: String,
    pub effect: RelicEffect,
}

#[derive(Debug, Clone, Deserialize)]
struct RelicsFile {
    relics: Vec<RelicDef>,
}

// ---------------------------------------------------------------- waves

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PartDef {
    pub id: String,
    pub name: String,
    pub socket: String,
    pub asset_id: String,
    /// `false`: worn by the Kaiju but never targeted on this wave.
    #[serde(default = "yes")]
    pub active: bool,
    /// Name of the danger this part threatens.
    pub attack: String,
    /// Two-stage padlocked bucket.
    #[serde(default)]
    pub locked: bool,
    /// Trophy bolted onto the Titan after the wave if this part was broken.
    #[serde(default)]
    pub graft_id: Option<String>,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ArenaDef {
    pub id: String,
    pub name: String,
    pub asset_id: String,
    pub weather: String,
    /// Lighting preset on the TV.
    pub lighting: String,
}

/// Bucket sizes for one crew size (written by `kaiju-sim calibrate`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SlotRow {
    /// From this turn on the Kaiju rampages: one heavy attack on the whole squad, every turn.
    pub turns: u32,
    /// Slots of a lone danger.
    pub danger: usize,
    /// Slots of each danger when several attack at once.
    pub dual: usize,
    /// How many attack at once then.
    pub attacks: usize,
    /// Slots of each part bucket.
    pub part: usize,
    pub core: usize,
}

impl SlotRow {
    pub fn scaled(self, pct: u32) -> Self {
        let k = |x: usize| ((x * pct as usize + 50) / 100).clamp(2, 30);
        Self { danger: k(self.danger), dual: k(self.dual), part: k(self.part), core: k(self.core), ..self }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BreakableMeshes {
    /// Under `assets/models/`.
    pub file: String,
    /// Part id (or `core` for the plates over the core) -> mesh names in the file.
    pub meshes: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WaveDef {
    pub id: String,
    /// Which Kaiju rig wears this wave.
    pub rig: String,
    pub name: String,
    pub class: String,
    /// Tag line of the deployment splash.
    pub tag: String,
    pub turn_ms: u64,
    pub asset_id: String,
    pub scale: f32,
    pub albedo_tint: String,
    pub emissive_color: String,
    pub emissive_boost: f32,
    pub arena: ArenaDef,
    /// Dangers are padlocked in two stages.
    #[serde(default)]
    pub danger_locks: bool,
    /// Several dangers at once from the turn after the first part breaks.
    #[serde(default)]
    pub dual_dangers: bool,
    /// Danger names used by the body once parts are gone (or for the second danger).
    pub body_attacks: Vec<String>,
    pub parts: Vec<PartDef>,
    /// The body cut into chunks that really come off. Optional: the TV does without when the file is missing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub breakable_mesh_map: Option<BreakableMeshes>,
    pub slots: BTreeMap<String, SlotRow>,
    /// The same for squads without an Aegis (six mechs always have one).
    pub slots_no_aegis: BTreeMap<String, SlotRow>,
}

impl WaveDef {
    /// The turn clock for a crew of this size.
    pub fn clock_ms(&self, players: usize, timers: &Timers) -> u64 {
        self.turn_ms * timers.crew_clock_pct[players.clamp(2, 6) - 2] / 100
    }

    pub fn row(&self, players: usize, aegis: bool) -> SlotRow {
        let own = if aegis { None } else { self.slots_no_aegis.get(&players.to_string()) };
        own.or_else(|| self.slots.get(&players.to_string())).cloned().unwrap_or(SlotRow { turns: 5, danger: 3, dual: 2, attacks: 2, part: 4, core: 4 })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct WavesFile {
    waves: Vec<WaveDef>,
}

// ---------------------------------------------------------------- cosmetics

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChassisDef {
    pub id: String,
    pub name: String,
    pub asset_id: String,
    pub blurb: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SlotItemDef {
    pub id: String,
    pub name: String,
    pub asset_id: String,
    pub socket: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SwatchDef {
    pub id: String,
    pub name: String,
    pub hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FinishDef {
    pub id: String,
    pub name: String,
    pub roughness_mul: f32,
    pub metalness_mul: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WeaponDef {
    pub id: String,
    pub name: String,
    pub station: String,
    pub asset_id: String,
    pub socket: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MountDef {
    pub socket: String,
    #[serde(default)]
    pub mirror: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RelicMountDef {
    pub relic: String,
    pub mounts: Vec<MountDef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EvolutionDef {
    pub id: String,
    pub name: String,
    pub tier: u8,
    pub asset_id: String,
    pub socket: String,
    pub weathering: f32,
    pub emissive_boost: f32,
    pub blurb: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CosmeticDefaults {
    pub chassis_id: String,
    pub head_crest: String,
    pub dorsal_mount: String,
    pub primary_tint: String,
    pub secondary_tint: String,
    pub glow: String,
    pub finish: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Cosmetics {
    pub default_name: String,
    pub max_name_len: usize,
    pub chassis: Vec<ChassisDef>,
    pub head_crests: Vec<SlotItemDef>,
    pub dorsal_mounts: Vec<SlotItemDef>,
    pub hull_tints: Vec<SwatchDef>,
    pub glows: Vec<SwatchDef>,
    pub finishes: Vec<FinishDef>,
    pub station_weapons: Vec<WeaponDef>,
    pub relic_mounts: Vec<RelicMountDef>,
    pub trophy_grafts: Vec<SlotItemDef>,
    pub evolution_tiers: Vec<EvolutionDef>,
    pub defaults: CosmeticDefaults,
}

// ---------------------------------------------------------------- manifest

#[derive(Debug, Clone, Deserialize)]
struct ManifestAsset {
    id: String,
}

#[derive(Debug, Clone, Deserialize)]
struct ManifestFile {
    assets: Vec<ManifestAsset>,
}

// ---------------------------------------------------------------- registry

/// Raw JSON sources for a registry (lets tests and the server build one without touching disk).
#[derive(Debug, Clone)]
pub struct ContentSources {
    pub balance: String,
    pub cards: String,
    pub stations: String,
    pub relics: String,
    pub waves: String,
    pub campaign: String,
    pub cosmetics: String,
    pub manifest: String,
}

#[derive(Debug, Clone)]
pub struct ContentRegistry {
    pub balance: Balance,
    pub cards: Vec<CardDef>,
    pub stations: Vec<StationDef>,
    pub relics: Vec<RelicDef>,
    pub waves: Vec<WaveDef>,
    pub campaign: Campaign,
    pub cosmetics: Cosmetics,
    card_index: HashMap<String, CardIdx>,
}

fn parse<T: for<'de> Deserialize<'de>>(file: &str, src: &str) -> Result<T, ContentError> {
    serde_json::from_str(src).map_err(|source| ContentError::Parse { file: file.to_string(), source })
}

impl ContentRegistry {
    /// Load `content/*.json` from `dir` plus the asset manifest at
    /// `dir/../assets/sculta-manifest.json`, and validate every cross-reference.
    pub fn load_and_validate(dir: impl AsRef<Path>) -> Result<Self, ContentError> {
        let dir = dir.as_ref();
        let read = |p: &Path| std::fs::read_to_string(p).map_err(|source| ContentError::Io { path: p.display().to_string(), source });
        Self::from_sources(&ContentSources {
            balance: read(&dir.join("balance.json"))?,
            cards: read(&dir.join("cards.json"))?,
            stations: read(&dir.join("stations.json"))?,
            relics: read(&dir.join("relics.json"))?,
            waves: read(&dir.join("waves.json"))?,
            campaign: read(&dir.join("campaign.json"))?,
            cosmetics: read(&dir.join("cosmetics.json"))?,
            manifest: read(&dir.join("..").join("assets").join("sculta-manifest.json"))?,
        })
    }

    pub fn from_sources(src: &ContentSources) -> Result<Self, ContentError> {
        let balance: Balance = parse("balance.json", &src.balance)?;
        let cards: CardsFile = parse("cards.json", &src.cards)?;
        let stations: StationsFile = parse("stations.json", &src.stations)?;
        let relics: RelicsFile = parse("relics.json", &src.relics)?;
        let waves: WavesFile = parse("waves.json", &src.waves)?;
        let campaign: Campaign = parse("campaign.json", &src.campaign)?;
        let cosmetics: Cosmetics = parse("cosmetics.json", &src.cosmetics)?;
        let manifest: ManifestFile = parse("sculta-manifest.json", &src.manifest)?;

        let mut errs: Vec<String> = Vec::new();
        let asset_ids: BTreeSet<String> = manifest.assets.iter().map(|a| a.id.clone()).collect();
        if asset_ids.len() != manifest.assets.len() {
            errs.push("sculta-manifest.json: duplicate asset ids".into());
        }
        let asset = |what: &str, id: &str, errs: &mut Vec<String>| {
            if !asset_ids.contains(id) {
                errs.push(format!("{what}: asset_id `{id}` is not in assets/sculta-manifest.json"));
            }
        };

        // balance
        if balance.max_plates == 0 || balance.actions == 0 || balance.reboot_slots == 0 || balance.hand_size == 0 || balance.special_max == 0 {
            errs.push("balance.json: plates, hand size and special maximums must be positive".into());
        }
        for (wave, tier) in &balance.evolutions {
            if !cosmetics.evolution_tiers.iter().any(|t| &t.id == tier) || !wave.parse::<usize>().is_ok_and(|w| (1..=WAVES).contains(&w)) {
                errs.push(format!("balance.json: evolution `{tier}` after wave `{wave}` is invalid"));
            }
        }

        // cards
        let mut card_index = HashMap::new();
        for (i, c) in cards.cards.iter().enumerate() {
            if card_index.insert(c.id.clone(), i as CardIdx).is_some() {
                errs.push(format!("cards.json: duplicate card id `{}`", c.id));
            }
            if !(1..=3).contains(&c.symbols.len()) {
                errs.push(format!("cards.json: `{}` must show 1-3 icons", c.id));
            }
        }

        // stations
        let StationsFile { kits, mut stations } = stations;
        let station_ids: BTreeSet<String> = stations.iter().map(|s| s.id.clone()).collect();
        if station_ids.len() != 6 || stations.len() != 6 {
            errs.push(format!("stations.json: expected 6 distinct stations, found {}", station_ids.len()));
        }
        if balance.deck_size != CORE_CARDS + KIT_CARDS + MODULE_CARDS {
            errs.push(format!("balance.json: deck_size is {}, a loadout has {}", balance.deck_size, CORE_CARDS + KIT_CARDS + MODULE_CARDS));
        }
        for s in &mut stations {
            let mut counts = Vec::new();
            let mut list = |ids: &[String], tier: Option<CardTier>, what: &str| -> Vec<CardIdx> {
                let mut out = Vec::new();
                for id in ids {
                    match card_index.get(id) {
                        Some(&i) if tier.is_none_or(|t| cards.cards[i as usize].tier == t) => out.push(i),
                        _ => errs.push(format!("stations.json: `{}` {what} card `{id}` is missing or of the wrong tier", s.id)),
                    }
                }
                out
            };
            let core: Vec<String> = s.core.iter().flat_map(|(id, n)| std::iter::repeat_n(id.clone(), *n as usize)).collect();
            let mut set = |ids: &[String], n: usize, what: &str| {
                if ids.len() != n {
                    counts.push(format!("stations.json: `{}` {what} has {} cards, expected {n}", s.id, ids.len()));
                }
                list(ids, Some(CardTier::Starter), what)
            };
            let core = set(&core, CORE_CARDS, "core");
            let kit_cards = [set(&kits.guard, KIT_CARDS, "guard kit"), set(&kits.breaker, KIT_CARDS, "breaker kit"), set(&kits.mobility, KIT_CARDS, "mobility kit")];
            let module_cards = [set(&s.modules.overdrive, MODULE_CARDS, "overdrive"), set(&s.modules.combo, MODULE_CARDS, "combo"), set(&s.modules.wildcard, MODULE_CARDS, "wildcard")];
            let (kit, module) = s.default_packs;
            let starter = [&core[..], &kit_cards[kit as usize], &module_cards[module as usize]].concat();
            let draft = list(&s.draft_pool, Some(CardTier::Power), "draft");
            let extra = list(&s.magazine, None, "magazine");
            (s.core_cards, s.kit_cards, s.module_cards, s.starter, s.draft, s.extra) = (core, kit_cards, module_cards, starter, draft, extra);
            errs.append(&mut counts);
            if !(50..=300).contains(&s.aggro_pct) {
                errs.push(format!("stations.json: `{}` aggro_pct out of range", s.id));
            }
            for sym in Symbol::BASE {
                // Of the core alone, so that no choice of packs leaves a pilot unable to help.
                if !s.core_cards.iter().any(|c| cards.cards[*c as usize].symbols.contains(&sym)) {
                    errs.push(format!("stations.json: `{}` core has no {sym:?} icon", s.id));
                }
            }
            if s.extra.iter().any(|c| cards.cards[*c as usize].symbols.len() != 2) {
                errs.push(format!("stations.json: `{}` magazine must be double-icon cards", s.id));
            }
            if s.draft.len() < balance.draft_choices {
                errs.push(format!("stations.json: `{}` draft pool is smaller than one offer", s.id));
            }
        }

        // relics
        let mut seen = BTreeSet::new();
        for r in &relics.relics {
            if !seen.insert(r.id.as_str()) {
                errs.push(format!("relics.json: duplicate relic `{}`", r.id));
            }
            asset(&format!("relics.json `{}`", r.id), &r.asset_id, &mut errs);
            if matches!(r.effect, RelicEffect::SpecialCost { cards: 0 }) {
                errs.push(format!("relics.json: `{}` makes specials free", r.id));
            }
        }

        // waves
        let graft_ids: BTreeSet<&str> = cosmetics.trophy_grafts.iter().map(|g| g.id.as_str()).collect();
        if waves.waves.len() != WAVES {
            errs.push(format!("waves.json: expected {WAVES} waves, found {}", waves.waves.len()));
        }
        let mut wave_ids = BTreeSet::new();
        for w in &waves.waves {
            if !wave_ids.insert(w.id.as_str()) {
                errs.push(format!("waves.json: duplicate wave `{}`", w.id));
            }
            asset(&format!("waves.json `{}`", w.id), &w.asset_id, &mut errs);
            asset(&format!("waves.json `{}` arena", w.id), &w.arena.asset_id, &mut errs);
            if w.turn_ms < 5000 || !(0.4..=2.0).contains(&w.scale) {
                errs.push(format!("waves.json: `{}` turn_ms or scale out of range", w.id));
            }
            if !(1..=4).contains(&w.parts.iter().filter(|p| p.active).count()) {
                errs.push(format!("waves.json: `{}` must have 1-4 active parts", w.id));
            }
            if w.body_attacks.is_empty() || (w.dual_dangers && w.body_attacks.len() < 2) {
                errs.push(format!("waves.json: `{}` needs more body_attacks", w.id));
            }
            let mut sockets = BTreeSet::new();
            for p in &w.parts {
                asset(&format!("waves.json `{}`/`{}`", w.id, p.id), &p.asset_id, &mut errs);
                if p.socket.is_empty() || !sockets.insert(p.socket.as_str()) {
                    errs.push(format!("waves.json: part `{}` has an empty or duplicate mesh socket", p.id));
                }
                if let Some(g) = &p.graft_id
                    && !graft_ids.contains(g.as_str())
                {
                    errs.push(format!("waves.json: part `{}` references unknown graft `{g}`", p.id));
                }
            }
            for (n, row) in (2..=6usize).map(|n| (n, w.slots.get(&n.to_string()))).chain((2..=5usize).map(|n| (n, w.slots_no_aegis.get(&n.to_string())))) {
                match row {
                    None => errs.push(format!("waves.json: `{}` has no slot row for {n} players", w.id)),
                    Some(r) => {
                        if [r.danger, r.dual, r.part, r.core].iter().any(|x| !(2..=30).contains(x)) || !(1..=4).contains(&r.attacks) || r.turns < 2 {
                            errs.push(format!("waves.json: `{}` slot row {n} must stay within 2-30 slots, 1-4 attacks and at least 2 turns", w.id));
                        }
                    }
                }
            }
        }

        // campaign
        let wave_list: Vec<&str> = waves.waves.iter().map(|w| w.id.as_str()).collect();
        errs.extend(campaign.problems(&wave_list, &station_ids.iter().map(String::as_str).collect::<Vec<_>>()));
        if !card_index.contains_key(&campaign.prototype_card) {
            errs.push(format!("campaign.json: unknown prototype card `{}`", campaign.prototype_card));
        }

        // cosmetics
        for c in &cosmetics.chassis {
            asset(&format!("cosmetics.json chassis `{}`", c.id), &c.asset_id, &mut errs);
        }
        for (what, list) in [("head_crest", &cosmetics.head_crests), ("dorsal_mount", &cosmetics.dorsal_mounts), ("trophy_graft", &cosmetics.trophy_grafts)] {
            for c in list.iter() {
                asset(&format!("cosmetics.json {what} `{}`", c.id), &c.asset_id, &mut errs);
            }
        }
        for e in &cosmetics.evolution_tiers {
            asset(&format!("cosmetics.json evolution `{}`", e.id), &e.asset_id, &mut errs);
        }
        for w in &cosmetics.station_weapons {
            asset(&format!("cosmetics.json weapon `{}`", w.id), &w.asset_id, &mut errs);
            if !station_ids.contains(w.station.as_str()) {
                errs.push(format!("cosmetics.json: weapon `{}` references unknown station `{}`", w.id, w.station));
            }
        }
        for s in &stations {
            if !cosmetics.station_weapons.iter().any(|w| w.station == s.id) {
                errs.push(format!("cosmetics.json: station `{}` has no weapon skins", s.id));
            }
        }
        for r in &relics.relics {
            if !cosmetics.relic_mounts.iter().any(|m| m.relic == r.id && !m.mounts.is_empty()) {
                errs.push(format!("cosmetics.json: relic `{}` has no relic_mounts entry", r.id));
            }
        }
        for m in &cosmetics.relic_mounts {
            if !relics.relics.iter().any(|r| r.id == m.relic) {
                errs.push(format!("cosmetics.json: relic_mounts references unknown relic `{}`", m.relic));
            }
        }
        let d = &cosmetics.defaults;
        let has = |list: &[String], id: &str| list.iter().any(|x| x == id);
        let ids = |f: &dyn Fn() -> Vec<String>| f();
        let checks: [(&str, &str, Vec<String>); 7] = [
            ("chassis_id", &d.chassis_id, ids(&|| cosmetics.chassis.iter().map(|c| c.id.clone()).collect())),
            ("head_crest", &d.head_crest, ids(&|| cosmetics.head_crests.iter().map(|c| c.id.clone()).collect())),
            ("dorsal_mount", &d.dorsal_mount, ids(&|| cosmetics.dorsal_mounts.iter().map(|c| c.id.clone()).collect())),
            ("primary_tint", &d.primary_tint, ids(&|| cosmetics.hull_tints.iter().map(|c| c.id.clone()).collect())),
            ("secondary_tint", &d.secondary_tint, ids(&|| cosmetics.hull_tints.iter().map(|c| c.id.clone()).collect())),
            ("glow", &d.glow, ids(&|| cosmetics.glows.iter().map(|c| c.id.clone()).collect())),
            ("finish", &d.finish, ids(&|| cosmetics.finishes.iter().map(|c| c.id.clone()).collect())),
        ];
        for (field, id, list) in &checks {
            if !has(list, id) {
                errs.push(format!("cosmetics.json: defaults.{field} `{id}` does not exist"));
            }
        }

        if !errs.is_empty() {
            return Err(ContentError::Invalid(errs));
        }
        Ok(Self { balance, cards: cards.cards, stations, relics: relics.relics, waves: waves.waves, campaign, cosmetics, card_index })
    }

    /// The deck a pilot starts a run with: the station's core, then both packs.
    pub fn loadout(&self, station: StationIdx, (kit, module): Packs) -> Vec<CardIdx> {
        let s = &self.stations[station as usize];
        if s.default_packs == (kit, module) {
            return s.starter.clone();
        }
        [&s.core_cards[..], &s.kit_cards[kit as usize], &s.module_cards[module as usize]].concat()
    }

    pub fn card(&self, idx: CardIdx) -> &CardDef {
        &self.cards[idx as usize]
    }
    pub fn card_idx(&self, id: &str) -> Option<CardIdx> {
        self.card_index.get(id).copied()
    }
    pub fn station_idx(&self, id: &str) -> Option<StationIdx> {
        self.stations.iter().position(|s| s.id == id).map(|i| i as StationIdx)
    }
    pub fn wave_idx(&self, id: &str) -> Option<u8> {
        self.waves.iter().position(|w| w.id == id).map(|i| i as u8)
    }
    pub fn relic_idx(&self, id: &str) -> Option<RelicIdx> {
        self.relics.iter().position(|r| r.id == id).map(|i| i as RelicIdx)
    }
}
