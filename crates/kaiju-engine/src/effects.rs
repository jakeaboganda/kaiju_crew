//! Composable, data-driven card effect primitives deserialized from `content/cards.json`.
//! No card has a hard-coded `match` branch anywhere in the engine: cards are lists of `EffectOp`.

use serde::{Deserialize, Serialize};

fn one() -> i32 {
    1
}

/// A persistent (rest-of-wave) Power effect.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PowerEffect {
    /// Whenever the owner reduces Heat via a card effect, add Shield.
    ShieldOnHeatReduce { shield: i32 },
    /// At the start of each turn, damage the highest-HP unbroken part and add Heat.
    StartOfTurnDamage { damage: i32, heat: i32 },
}

/// A reactive trigger armed for the end-of-turn Perfect Block check.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PerfectBlockTrigger {
    /// Deal damage to the highest-damage attacking unbroken part.
    Riposte { damage: i32 },
    /// Every pilot draws extra cards next turn.
    BonusDraw { count: i32 },
}

/// Buff attached to a pilot's next card by `MultiPilotEnergy`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct NextCardBuff {
    pub damage: i32,
    pub shield: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum EffectOp {
    // ---- core variants -------------------------------------------------
    /// Deal damage to the targeted part (or Core). `lock_on_bonus` overrides the default
    /// Lock-On consume bonus (Bunker Buster).
    Damage {
        amount: i32,
        #[serde(default)]
        lock_on_bonus: Option<i32>,
    },
    /// Damage every unbroken part (or Core if none remain). `lock_on_bonus` is added to parts
    /// that have Lock-On *without* consuming it. `stagger` applies stacks to every part hit.
    DamageAllParts {
        amount: i32,
        #[serde(default)]
        lock_on_bonus: i32,
        #[serde(default)]
        stagger: i32,
    },
    /// Splash damage straight to the Core at full ratio.
    DamageCore { amount: i32 },
    /// Damage `count` different unbroken parts (target + highest-HP others); `solo_amount`
    /// if only one part / the Core remains.
    DamageMultiParts { amount: i32, count: i32, solo_amount: i32 },
    Shield { amount: i32 },
    /// Up to `cap` leftover Shared Shield carries into next turn.
    CarryShield { cap: i32 },
    /// Signed Heat change.
    Heat { amount: i32 },
    /// Jump Heat to the Redline threshold if below it.
    SetHeatRedline,
    /// One hit of `base + per_heat * heat`, consuming all Heat.
    ConsumeAllHeatDamage { base: i32, per_heat: i32 },
    /// Drop Heat to 0; deal `damage_per_step * (vented / heat_per_step)` to all unbroken parts.
    VentAllHeatAoe { damage_per_step: i32, heat_per_step: i32 },
    Draw { count: i32 },
    AllyDraw { count: i32 },
    AllDraw { count: i32 },
    Energy { amount: i32 },
    AllyEnergy { amount: i32 },
    /// Up to `max_pilots` pilots (chosen target first, then auto-filled) gain energy / draw / a buff.
    MultiPilotEnergy {
        max_pilots: i32,
        energy: i32,
        #[serde(default)]
        draw: i32,
        #[serde(default)]
        buff: Option<NextCardBuff>,
    },
    LockOn { stacks: i32 },
    Stagger { stacks: i32 },
    Topple,
    /// Exhaust up to `count` Junk cards from pilots' hands (chosen pilot first).
    CleanseJunk { count: i32, shield_per_card: i32 },
    /// Create a token card and flick it into an ally's hand.
    FlickToken { token: String },
    /// Flick another card from hand to an ally at an overridden cost this turn.
    FlickHandCard { cost_override: i32, fallback_draw: i32 },
    CopyLastAllyCard,
    /// Block Station Jam riders targeting the chosen pilot this turn.
    Firewall,
    /// Cancel the targeted part's Station Jam rider this turn.
    CancelPartJam,
    /// Halve the single largest incoming part attack this turn.
    EvadeMaxHit,
    ReduceAllIncoming { amount: i32 },
    AntiPierce,
    RepairHull { base: i32, per_player: i32 },
    SpendShieldForEnergy { shield_per_energy: i32, max_shield: i32 },
    Sync { amount: i32 },
    ApplyPower { power: PowerEffect },
    /// Mark a part: crew Attacks against it gain `bonus_damage` (for `charges` attacks, or all
    /// turn if `None`) and `sync`; `break_bonus_energy` pays out next turn if a different pilot
    /// breaks it this turn.
    MarkPart {
        bonus_damage: i32,
        #[serde(default)]
        charges: Option<i32>,
        #[serde(default)]
        sync: i32,
        #[serde(default)]
        break_bonus_energy: i32,
    },
    AddJunkSelf { card: String },
    /// The owner's next Attack this turn deals bonus damage.
    NextAttackBonus { amount: i32 },

    // ---- conditionals & dynamic scalers --------------------------------
    IfRedline {
        then: Vec<EffectOp>,
        #[serde(default, rename = "else")]
        otherwise: Vec<EffectOp>,
    },
    /// Target is an unbroken part (not the Core).
    IfUnbrokenPart {
        then: Vec<EffectOp>,
        #[serde(default, rename = "else")]
        otherwise: Vec<EffectOp>,
    },
    /// Run `attack`; if it broke any part, run `then`.
    IfBreaksPart { attack: Vec<EffectOp>, then: Vec<EffectOp> },
    /// This card brought Shared Shield from below to at-or-above total incoming damage.
    IfPerfectBlockReached { then: Vec<EffectOp> },
    OnTurnEndPerfectBlock { trigger: PerfectBlockTrigger },
    IfTargetStaggered { then: Vec<EffectOp> },
    IfPlayedCardThisTurn { then: Vec<EffectOp> },
    /// Arms the Sync Finisher bonus if Sync reaches 100 this turn.
    IfSyncReaches100 { bonus_num: i32, bonus_den: i32 },
    /// Repeat `effects` `base` times, +1 per *other* pilot who played an Attack this turn.
    ScaleByAllyAttacks {
        #[serde(default = "one")]
        base: i32,
        max_extra: i32,
        effects: Vec<EffectOp>,
    },
    /// Repeat `effects` `base` times, +1 per *other* pilot who played any card this turn.
    ScaleByAllyCardsPlayed {
        #[serde(default = "one")]
        base: i32,
        max_extra: i32,
        effects: Vec<EffectOp>,
    },
    /// Repeat `effects` once per card the owner has played this turn (including this one).
    ScaleBySelfCardsPlayed { effects: Vec<EffectOp> },
    /// One hit of `min(shared_shield / divisor, max)`.
    ScaleByShield { divisor: i32, max: i32 },
    /// Passive: while Retained in hand at turn end, gain `amount` damage up to `max_base`.
    RetainBonusPerTurn { amount: i32, max_base: i32 },
    /// Passive: gain `amount` damage for the wave whenever the crew enters Redline while in hand.
    RetainBonusOnRedline { amount: i32 },
}

impl EffectOp {
    /// Depth-first visit of this op and every nested op.
    pub fn visit<'a>(&'a self, f: &mut dyn FnMut(&'a EffectOp)) {
        f(self);
        let nested: [&[EffectOp]; 2] = match self {
            EffectOp::IfRedline { then, otherwise } | EffectOp::IfUnbrokenPart { then, otherwise } => [then, otherwise],
            EffectOp::IfBreaksPart { attack, then } => [attack, then],
            EffectOp::IfPerfectBlockReached { then }
            | EffectOp::IfTargetStaggered { then }
            | EffectOp::IfPlayedCardThisTurn { then } => [then, &[]],
            EffectOp::ScaleByAllyAttacks { effects, .. }
            | EffectOp::ScaleByAllyCardsPlayed { effects, .. }
            | EffectOp::ScaleBySelfCardsPlayed { effects } => [effects, &[]],
            _ => [&[], &[]],
        };
        for list in nested {
            for op in list {
                op.visit(f);
            }
        }
    }
}
