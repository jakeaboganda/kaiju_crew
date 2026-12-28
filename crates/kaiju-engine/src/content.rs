//! Human-editable content (`content/*.json`) and the validated `ContentRegistry`.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::effects::EffectOp;
use crate::event::Vfx;

pub type CardIdx = u16;
pub type StationIdx = u8;
pub type RelicIdx = u8;

#[derive(Debug, thiserror::Error)]
pub enum ContentError {
    #[error("cannot read {path}: {source}")]
    Io { path: String, source: std::io::Error },
    #[error("cannot parse {file}: {source}")]
    Parse { file: String, source: serde_json::Error },
    #[error("content validation failed:\n  - {}", .0.join("\n  - "))]
    Invalid(Vec<String>),
}

// ---------------------------------------------------------------- balance

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ScalingRow {
    pub cards_drawn: i32,
    pub base_energy: i32,
    pub redline_threshold: i32,
    pub starting_hull: i32,
    /// Kaiju scale as an integer percentage (1.45 => 145) for bit-exact math.
    /// Multiplies Part HP, Core HP and base damage.
    pub kaiju_scale_pct: i32,
    /// Extra multiplier on Kaiju damage only for this player count (sim-tuned, 100 = none).
    #[serde(default = "hundred")]
    pub kaiju_damage_pct: i32,
}

fn hundred() -> i32 {
    100
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Tuning {
    /// Global multipliers on top of `kaiju_scale_pct`.
    pub kaiju_hp_pct: i32,
    pub kaiju_damage_pct: i32,
    /// Per-wave multipliers (one entry per wave in kaijus.json).
    pub wave_hp_pct: Vec<i32>,
    pub wave_damage_pct: Vec<i32>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HangarBalance {
    pub repair_hull: i32,
    pub upgrade_damage: i32,
    pub upgrade_shield: i32,
    pub bonus_card_choices: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JunkIds {
    pub overheat: String,
    pub station_jam: String,
    pub feedback_static: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Timers {
    pub turn_ms: u64,
    /// Turn Climax length: `clamp(base + per_beat * beats, min, max)`.
    pub climax_base_ms: u64,
    pub climax_per_beat_ms: u64,
    pub climax_min_ms: u64,
    pub climax_max_ms: u64,
    /// How long the server waits for the TV's `climax_complete` before advancing on its own.
    pub climax_ack_fallback_ms: u64,
    /// How long the first turn of a wave waits for the TV's `wave_ready` before its clock starts anyway.
    pub wave_ready_fallback_ms: u64,
    pub draft_ms: u64,
    pub relic_vote_ms: u64,
    pub hangar_ms: u64,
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
    pub heavy_hit_damage: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Balance {
    pub scaling: BTreeMap<String, ScalingRow>,
    pub tuning: Tuning,
    pub max_hand_size: usize,
    pub redline_bonus_damage: i32,
    pub redline_per_hit: bool,
    pub redline_overheat_cards: i32,
    pub lock_on_bonus: i32,
    pub stagger_damage_reduction: i32,
    pub topple_stagger_threshold: i32,
    pub topple_num: i32,
    pub topple_den: i32,
    pub core_damage_ratio_pct: i32,
    pub core_direct_num: i32,
    pub core_direct_den: i32,
    pub sync_max: i32,
    pub sync_gain_synergy: i32,
    pub sync_gain_perfect_block: i32,
    pub sync_finisher_damage_per_pilot: i32,
    pub perfect_block_bonus_energy: i32,
    pub phase2_bonus_damage: i32,
    pub phase2_regen_hp_pct: i32,
    pub salvage_part_grants_relic: bool,
    pub draft_choices: usize,
    pub relic_choices: usize,
    pub hangar: HangarBalance,
    pub hull_damage_thresholds_pct: Vec<i32>,
    pub junk: JunkIds,
    pub timers: Timers,
    pub cinematics: Cinematics,
}

fn scale_chain(base: i32, pcts: &[i32]) -> i32 {
    let mut num = base as i64;
    let mut den = 1i64;
    for p in pcts {
        num *= *p as i64;
        den *= 100;
    }
    ((num + den / 2) / den) as i32
}

impl Balance {
    pub fn row(&self, players: usize) -> Option<&ScalingRow> {
        self.scaling.get(&players.to_string())
    }
    /// Scaled Kaiju Part / Core HP, rounded to nearest.
    pub fn kaiju_hp(&self, base: i32, players: usize, wave: usize) -> i32 {
        let row = self.row(players).map_or(100, |r| r.kaiju_scale_pct);
        scale_chain(base, &[row, self.tuning.kaiju_hp_pct, self.tuning.wave_hp_pct.get(wave).copied().unwrap_or(100)]).max(1)
    }
    /// Scaled Kaiju intent damage, rounded to nearest (0 stays 0).
    pub fn kaiju_damage(&self, base: i32, players: usize, wave: usize) -> i32 {
        if base <= 0 {
            return 0;
        }
        let (row, row_dmg) = self.row(players).map_or((100, 100), |r| (r.kaiju_scale_pct, r.kaiju_damage_pct));
        scale_chain(base, &[row, row_dmg, self.tuning.kaiju_damage_pct, self.tuning.wave_damage_pct.get(wave).copied().unwrap_or(100)])
    }
}

// ---------------------------------------------------------------- cards

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CardCategory {
    Universal,
    Starter,
    Draft,
    Junk,
    Token,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CardType {
    Attack,
    Skill,
    Power,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Keyword {
    Retain,
    Exhaust,
    Unplayable,
    AutoExhaust,
}

/// What the phone must drag the card onto.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetKind {
    None,
    Part,
    Ally,
    AnyPilot,
    PartAndAlly,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CardDef {
    pub id: String,
    pub name: String,
    pub station: Option<String>,
    pub category: CardCategory,
    pub card_type: CardType,
    pub cost: i32,
    #[serde(default)]
    pub tag: Option<String>,
    #[serde(default)]
    pub keywords: Vec<Keyword>,
    pub target: TargetKind,
    pub vfx: Vfx,
    #[serde(default)]
    pub turn_end_hull_damage: i32,
    pub effects: Vec<EffectOp>,
    #[serde(default)]
    pub text: String,
}

impl CardDef {
    pub fn has(&self, k: Keyword) -> bool {
        self.keywords.contains(&k)
    }
    pub fn is_junk(&self) -> bool {
        self.category == CardCategory::Junk
    }
    pub fn is_attack(&self) -> bool {
        self.card_type == CardType::Attack
    }
    /// `(amount, max_base)` if this card scales while Retained.
    pub fn retain_bonus_per_turn(&self) -> Option<(i32, i32)> {
        self.effects.iter().find_map(|e| match e {
            EffectOp::RetainBonusPerTurn { amount, max_base } => Some((*amount, *max_base)),
            _ => None,
        })
    }
    pub fn retain_bonus_on_redline(&self) -> Option<i32> {
        self.effects.iter().find_map(|e| match e {
            EffectOp::RetainBonusOnRedline { amount } => Some(*amount),
            _ => None,
        })
    }
    /// Base amount of the first plain `Damage` op (used for retain caps and upgrade previews).
    pub fn first_damage(&self) -> Option<i32> {
        let mut found = None;
        for e in &self.effects {
            e.visit(&mut |op| {
                if found.is_none()
                    && let EffectOp::Damage { amount, .. } = op
                {
                    found = Some(*amount);
                }
            });
        }
        found
    }
    pub fn has_shield(&self) -> bool {
        let mut found = false;
        for e in &self.effects {
            e.visit(&mut |op| found |= matches!(op, EffectOp::Shield { .. }));
        }
        found
    }
    pub fn deals_damage(&self) -> bool {
        let mut found = false;
        for e in &self.effects {
            e.visit(&mut |op| {
                found |= matches!(
                    op,
                    EffectOp::Damage { .. }
                        | EffectOp::DamageAllParts { .. }
                        | EffectOp::DamageMultiParts { .. }
                        | EffectOp::ConsumeAllHeatDamage { .. }
                        | EffectOp::VentAllHeatAoe { .. }
                        | EffectOp::ScaleByShield { .. }
                )
            });
        }
        found
    }
}

#[derive(Debug, Clone, Deserialize)]
struct CardsFile {
    cards: Vec<CardDef>,
}

// ---------------------------------------------------------------- stations

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StationDef {
    pub id: String,
    pub name: String,
    pub role: String,
    pub weapon_socket: String,
    pub icon: String,
    pub starter_deck: Vec<(String, u8)>,
    pub draft_pool: Vec<String>,
    #[serde(skip)]
    pub starter: Vec<CardIdx>,
    #[serde(skip)]
    pub draft: Vec<CardIdx>,
}

#[derive(Debug, Clone, Deserialize)]
struct StationsFile {
    stations: Vec<StationDef>,
}

// ---------------------------------------------------------------- relics

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RelicEffect {
    OnPartBreak { core_damage: i32, sync: i32 },
    OnRedlineEnter { energy: i32 },
    StartOfWaveShield { base: i32, per_player: i32 },
    OnFlick { shield: i32, sync: i32 },
    TurnEndCooling { heat: i32 },
    LowHull { threshold_pct: i32, draw: i32, energy: i32 },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RelicDef {
    pub id: String,
    pub name: String,
    pub asset_id: String,
    pub trigger: String,
    pub text: String,
    pub effect: RelicEffect,
}

#[derive(Debug, Clone, Deserialize)]
struct RelicsFile {
    relics: Vec<RelicDef>,
}

// ---------------------------------------------------------------- kaijus

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IntentDef {
    pub name: String,
    pub damage: i32,
    #[serde(default)]
    pub pierce: bool,
    #[serde(default)]
    pub jam_pilots: u8,
    #[serde(default)]
    pub mech_heat: i32,
    /// While this intent is pending, direct Core attacks deal this much less damage.
    #[serde(default)]
    pub guard_core: i32,
    #[serde(default)]
    pub charge: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PartDef {
    pub id: String,
    pub name: String,
    pub base_hp: i32,
    pub socket: String,
    pub asset_id: String,
    pub salvage: bool,
    #[serde(default)]
    pub graft_id: Option<String>,
    pub intents: Vec<IntentDef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ArenaDef {
    pub id: String,
    pub name: String,
    pub asset_id: String,
    pub weather: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Phase2Def {
    pub core_hp_pct: i32,
    pub regen_part: bool,
    pub roar_name: String,
    pub roar_jam_pilots: u8,
    pub sky: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WaveDef {
    pub id: String,
    pub name: String,
    pub class: String,
    pub target_turns: [u8; 2],
    pub arena: ArenaDef,
    pub base_core_hp: i32,
    pub asset_id: String,
    #[serde(default)]
    pub phase2: Option<Phase2Def>,
    pub parts: Vec<PartDef>,
}

#[derive(Debug, Clone, Deserialize)]
struct KaijusFile {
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
    pub kaijus: String,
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
    pub cosmetics: Cosmetics,
    pub asset_ids: BTreeSet<String>,
    pub overheat: CardIdx,
    pub station_jam: CardIdx,
    pub feedback_static: CardIdx,
    card_index: HashMap<String, CardIdx>,
}

fn parse<T: for<'de> Deserialize<'de>>(file: &str, src: &str) -> Result<T, ContentError> {
    serde_json::from_str(src).map_err(|source| ContentError::Parse { file: file.to_string(), source })
}

impl ContentRegistry {
    /// Load `content/*.json` from `dir` plus the Sculta asset manifest at
    /// `dir/../assets/sculta-manifest.json`, and validate every cross-reference.
    pub fn load_and_validate(dir: impl AsRef<Path>) -> Result<Self, ContentError> {
        let dir = dir.as_ref();
        let manifest = dir.join("..").join("assets").join("sculta-manifest.json");
        Self::load_and_validate_with_manifest(dir, manifest)
    }

    pub fn load_and_validate_with_manifest(dir: impl AsRef<Path>, manifest: impl AsRef<Path>) -> Result<Self, ContentError> {
        let dir = dir.as_ref();
        let read = |p: &Path| {
            std::fs::read_to_string(p).map_err(|source| ContentError::Io { path: p.display().to_string(), source })
        };
        let sources = ContentSources {
            balance: read(&dir.join("balance.json"))?,
            cards: read(&dir.join("cards.json"))?,
            stations: read(&dir.join("stations.json"))?,
            relics: read(&dir.join("relics.json"))?,
            kaijus: read(&dir.join("kaijus.json"))?,
            cosmetics: read(&dir.join("cosmetics.json"))?,
            manifest: read(manifest.as_ref())?,
        };
        Self::from_sources(&sources)
    }

    pub fn from_sources(src: &ContentSources) -> Result<Self, ContentError> {
        let balance: Balance = parse("balance.json", &src.balance)?;
        let cards: CardsFile = parse("cards.json", &src.cards)?;
        let stations: StationsFile = parse("stations.json", &src.stations)?;
        let relics: RelicsFile = parse("relics.json", &src.relics)?;
        let kaijus: KaijusFile = parse("kaijus.json", &src.kaijus)?;
        let cosmetics: Cosmetics = parse("cosmetics.json", &src.cosmetics)?;
        let manifest: ManifestFile = parse("sculta-manifest.json", &src.manifest)?;

        let mut errs: Vec<String> = Vec::new();
        let asset_ids: BTreeSet<String> = manifest.assets.iter().map(|a| a.id.clone()).collect();
        if asset_ids.len() != manifest.assets.len() {
            errs.push("sculta-manifest.json: duplicate asset ids".into());
        }

        let mut card_index = HashMap::new();
        for (i, c) in cards.cards.iter().enumerate() {
            if card_index.insert(c.id.clone(), i as CardIdx).is_some() {
                errs.push(format!("cards.json: duplicate card id `{}`", c.id));
            }
        }
        let junk_idx = |id: &str, errs: &mut Vec<String>| -> CardIdx {
            match card_index.get(id) {
                Some(&i) if cards.cards[i as usize].is_junk() => i,
                Some(&i) => {
                    errs.push(format!("balance.json: junk id `{id}` is not a junk card"));
                    i
                }
                None => {
                    errs.push(format!("balance.json: junk id `{id}` does not exist"));
                    0
                }
            }
        };
        let overheat = junk_idx(&balance.junk.overheat, &mut errs);
        let station_jam = junk_idx(&balance.junk.station_jam, &mut errs);
        let feedback_static = junk_idx(&balance.junk.feedback_static, &mut errs);

        // balance
        for p in 2..=6usize {
            match balance.row(p) {
                None => errs.push(format!("balance.json: missing scaling row for {p} players")),
                Some(r) => {
                    if r.cards_drawn <= 0 || r.base_energy <= 0 || r.redline_threshold <= 0 || r.starting_hull <= 0 || r.kaiju_scale_pct <= 0 {
                        errs.push(format!("balance.json: scaling row {p} has non-positive values"));
                    }
                }
            }
        }
        if balance.topple_den <= 0 || balance.core_direct_den <= 0 {
            errs.push("balance.json: zero denominators".into());
        }
        let t = &balance.tuning;
        if t.kaiju_hp_pct <= 0 || t.kaiju_damage_pct <= 0 || t.wave_hp_pct.iter().chain(&t.wave_damage_pct).any(|p| *p <= 0) {
            errs.push("balance.json: tuning percentages must be positive".into());
        }
        if t.wave_hp_pct.len() != kaijus.waves.len() || t.wave_damage_pct.len() != kaijus.waves.len() {
            errs.push("balance.json: tuning.wave_hp_pct / wave_damage_pct need one entry per wave".into());
        }
        if balance.scaling.values().any(|r| r.kaiju_damage_pct <= 0) {
            errs.push("balance.json: scaling kaiju_damage_pct must be positive".into());
        }

        // cards
        let station_ids: BTreeSet<String> = stations.stations.iter().map(|s| s.id.clone()).collect();
        for c in &cards.cards {
            if let Some(s) = &c.station
                && !station_ids.contains(s.as_str())
            {
                errs.push(format!("cards.json: `{}` references unknown station `{s}`", c.id));
            }
            if !(0..=3).contains(&c.cost) {
                errs.push(format!("cards.json: `{}` has cost {} outside 0..=3", c.id, c.cost));
            }
            if matches!(c.category, CardCategory::Starter | CardCategory::Draft) && c.station.is_none() {
                errs.push(format!("cards.json: `{}` is a station card without a station", c.id));
            }
            for e in &c.effects {
                e.visit(&mut |op| match op {
                    EffectOp::FlickToken { token } => match card_index.get(token) {
                        Some(&i) if cards.cards[i as usize].category == CardCategory::Token => {}
                        _ => errs.push(format!("cards.json: `{}` flicks unknown token `{token}`", c.id)),
                    },
                    EffectOp::AddJunkSelf { card } => match card_index.get(card) {
                        Some(&i) if cards.cards[i as usize].is_junk() => {}
                        _ => errs.push(format!("cards.json: `{}` adds unknown junk `{card}`", c.id)),
                    },
                    EffectOp::ScaleByShield { divisor, .. } if *divisor <= 0 => {
                        errs.push(format!("cards.json: `{}` has a non-positive divisor", c.id));
                    }
                    EffectOp::VentAllHeatAoe { heat_per_step, .. } if *heat_per_step <= 0 => {
                        errs.push(format!("cards.json: `{}` has a non-positive heat_per_step", c.id));
                    }
                    EffectOp::SpendShieldForEnergy { shield_per_energy, .. } if *shield_per_energy <= 0 => {
                        errs.push(format!("cards.json: `{}` has a non-positive shield_per_energy", c.id));
                    }
                    EffectOp::IfSyncReaches100 { bonus_den, .. } if *bonus_den <= 0 => {
                        errs.push(format!("cards.json: `{}` has a non-positive bonus_den", c.id));
                    }
                    _ => {}
                });
            }
            if c.retain_bonus_per_turn().is_some() && (!c.has(Keyword::Retain) || c.first_damage().is_none()) {
                errs.push(format!("cards.json: `{}` scales on Retain but lacks Retain or a Damage op", c.id));
            }
        }

        // stations
        let mut stations = stations.stations;
        let mut seen = BTreeSet::new();
        for s in &mut stations {
            if !seen.insert(s.id.clone()) {
                errs.push(format!("stations.json: duplicate station `{}`", s.id));
            }
            let mut total = 0usize;
            for (id, n) in &s.starter_deck {
                match card_index.get(id) {
                    None => errs.push(format!("stations.json: `{}` starter card `{id}` does not exist", s.id)),
                    Some(&i) => {
                        let c = &cards.cards[i as usize];
                        if let Some(owner) = &c.station
                            && owner != &s.id
                        {
                            errs.push(format!("stations.json: `{}` starter card `{id}` belongs to `{owner}`", s.id));
                        }
                        for _ in 0..*n {
                            s.starter.push(i);
                        }
                        total += *n as usize;
                    }
                }
            }
            if total != 8 {
                errs.push(format!("stations.json: `{}` starter deck has {total} cards, expected 8", s.id));
            }
            for id in &s.draft_pool {
                match card_index.get(id) {
                    Some(&i) if cards.cards[i as usize].category == CardCategory::Draft && cards.cards[i as usize].station.as_deref() == Some(s.id.as_str()) => {
                        s.draft.push(i)
                    }
                    _ => errs.push(format!("stations.json: `{}` draft card `{id}` is missing or not a draft card of this station", s.id)),
                }
            }
            if s.draft.len() != 6 {
                errs.push(format!("stations.json: `{}` draft pool has {} cards, expected 6", s.id, s.draft.len()));
            }
        }
        if stations.len() != 6 {
            errs.push(format!("stations.json: expected 6 stations, found {}", stations.len()));
        }

        // relics
        let asset = |what: &str, id: &str, errs: &mut Vec<String>| {
            if !asset_ids.contains(id) {
                errs.push(format!("{what}: asset_id `{id}` is not in assets/sculta-manifest.json"));
            }
        };
        let mut seen = BTreeSet::new();
        for r in &relics.relics {
            if !seen.insert(r.id.as_str()) {
                errs.push(format!("relics.json: duplicate relic `{}`", r.id));
            }
            asset(&format!("relics.json `{}`", r.id), &r.asset_id, &mut errs);
        }

        // kaijus
        let graft_ids: BTreeSet<&str> = cosmetics.trophy_grafts.iter().map(|g| g.id.as_str()).collect();
        if kaijus.waves.len() != 3 {
            errs.push(format!("kaijus.json: expected 3 waves, found {}", kaijus.waves.len()));
        }
        for w in &kaijus.waves {
            asset(&format!("kaijus.json `{}`", w.id), &w.asset_id, &mut errs);
            asset(&format!("kaijus.json `{}` arena", w.id), &w.arena.asset_id, &mut errs);
            if w.base_core_hp <= 0 {
                errs.push(format!("kaijus.json: `{}` has non-positive core hp", w.id));
            }
            if !(2..=4).contains(&w.parts.len()) {
                errs.push(format!("kaijus.json: `{}` must have 2-4 parts", w.id));
            }
            let mut sockets = BTreeSet::new();
            for p in &w.parts {
                asset(&format!("kaijus.json `{}`/`{}`", w.id, p.id), &p.asset_id, &mut errs);
                if p.base_hp <= 0 || p.intents.is_empty() {
                    errs.push(format!("kaijus.json: part `{}` needs hp > 0 and at least one intent", p.id));
                }
                if p.socket.is_empty() || !sockets.insert(p.socket.as_str()) {
                    errs.push(format!("kaijus.json: part `{}` has an empty or duplicate mesh socket", p.id));
                }
                match (&p.graft_id, p.salvage) {
                    (Some(g), true) if graft_ids.contains(g.as_str()) => {}
                    (None, false) => {}
                    _ => errs.push(format!("kaijus.json: part `{}` salvage/graft_id mismatch or unknown graft", p.id)),
                }
            }
            if let Some(p2) = &w.phase2
                && !(1..=99).contains(&p2.core_hp_pct)
            {
                errs.push(format!("kaijus.json: `{}` phase2 core_hp_pct out of range", w.id));
            }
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
        Ok(Self {
            balance,
            cards: cards.cards,
            stations,
            relics: relics.relics,
            waves: kaijus.waves,
            cosmetics,
            asset_ids,
            overheat,
            station_jam,
            feedback_static,
            card_index,
        })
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
    pub fn relic_idx(&self, id: &str) -> Option<RelicIdx> {
        self.relics.iter().position(|r| r.id == id).map(|i| i as RelicIdx)
    }
}
