//! Read-only projections of `GameState` for the TV and each pilot's phone.
//! Pure functions: the server adds timers / connection info on top.

use serde::Serialize;

use crate::appearance::TitanAppearance;
use crate::command::HangarChoice;
use crate::content::{CardIdx, CardType, ContentRegistry, Keyword, TargetKind};
use crate::effects::{EffectOp, PerfectBlockTrigger};
use crate::engine::{incoming_attacks, intent_damage};
use crate::state::{CardInstance, GameState, Phase, CORE_TARGET};

#[derive(Debug, Clone, Serialize)]
pub struct IntentView {
    pub name: String,
    /// Damage as it would land now (after Stagger / Hijack / Evade).
    pub damage: i32,
    pub base_damage: i32,
    pub pierce: bool,
    pub charge: bool,
    pub jam_targets: Vec<u8>,
    pub jam_cancelled: bool,
    pub mech_heat: i32,
    pub guard_core: i32,
    pub evaded: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PartView {
    pub index: u8,
    pub id: String,
    pub name: String,
    pub socket: String,
    pub asset_id: String,
    pub hp: i32,
    pub max_hp: i32,
    pub broken: bool,
    pub salvage: bool,
    pub lock_on: i32,
    pub stagger: i32,
    pub toppled: bool,
    pub marked: bool,
    pub intent: Option<IntentView>,
    pub next_intent: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct KaijuView {
    pub wave: u8,
    pub id: String,
    pub name: String,
    pub class: String,
    pub asset_id: String,
    pub arena_id: String,
    pub arena_asset_id: String,
    pub weather: String,
    pub core_hp: i32,
    pub core_max: i32,
    pub phase2: bool,
    pub parts: Vec<PartView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PilotPublic {
    pub id: u8,
    pub name: String,
    pub station: Option<String>,
    pub energy: i32,
    pub hand_count: usize,
    pub ready: bool,
    pub sync_switch: bool,
    pub cards_played: i32,
    /// Has this pilot finished the current Draft / Vote / Hangar step?
    pub chosen: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct StationView {
    pub id: String,
    pub name: String,
    pub role: String,
    pub claimed_by: Option<u8>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RelicView {
    pub index: u8,
    pub id: String,
    pub name: String,
    pub text: String,
    pub asset_id: String,
    pub votes: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct TvStateView {
    pub phase: Phase,
    pub player_count: usize,
    pub wave: usize,
    pub wave_turn: u32,
    pub total_turns: u32,
    pub hull: i32,
    pub max_hull: i32,
    pub shield: i32,
    pub incoming_total: i32,
    pub perfect_block_ready: bool,
    pub heat: i32,
    pub redline_threshold: i32,
    pub in_redline: bool,
    pub sync: i32,
    pub sync_ready: bool,
    pub sync_cascade: bool,
    pub appearance: TitanAppearance,
    pub kaiju: Option<KaijuView>,
    pub pilots: Vec<PilotPublic>,
    pub stations: Vec<StationView>,
    pub relics: Vec<String>,
    pub relic_offers: Vec<RelicView>,
    pub core_target_id: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IconKind {
    Damage,
    DamageAll,
    DamageCore,
    Shield,
    Heat,
    Draw,
    Energy,
    GiveEnergy,
    LockOn,
    Stagger,
    Topple,
    Flick,
    Sync,
    Heal,
    Cleanse,
    Mark,
    Firewall,
    Evade,
    Reduce,
    Power,
    Carry,
    AntiPierce,
    Copy,
    Junk,
    Counter,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct CardIcon {
    pub kind: IconKind,
    pub value: i32,
    /// Number of hits / repeats.
    pub times: i32,
    /// True when a live modifier (Redline, buff, Retain charge) changed the number.
    pub boosted: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct CardView {
    pub card: CardIdx,
    pub id: String,
    pub name: String,
    pub cost: i32,
    pub card_type: CardType,
    pub tag: Option<String>,
    pub target: TargetKind,
    pub retain: bool,
    pub exhaust: bool,
    pub junk: bool,
    pub icons: Vec<CardIcon>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HandCardView {
    pub instance: u32,
    #[serde(flatten)]
    pub view: CardView,
    pub playable: bool,
    pub flicked: bool,
    pub upgraded: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeckCardView {
    pub deck_index: usize,
    #[serde(flatten)]
    pub view: CardView,
    pub can_upgrade_damage: bool,
    pub can_upgrade_shield: bool,
    pub upgraded: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct HangarView {
    pub offers: Vec<CardView>,
    pub choice: Option<HangarChoice>,
    pub deck: Vec<DeckCardView>,
    pub evolved: bool,
    pub available_evolutions: Vec<String>,
    pub attachable_trophies: Vec<String>,
    pub repair_amount: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct PilotStateView {
    pub pilot: u8,
    pub name: String,
    pub station: Option<String>,
    pub energy: i32,
    pub hand: Vec<HandCardView>,
    pub draw_count: usize,
    pub discard_count: usize,
    pub exhaust_count: usize,
    pub ready: bool,
    pub sync_switch: bool,
    pub jammed: bool,
    pub draft_offers: Vec<CardView>,
    pub draft_picked: Option<usize>,
    pub relic_vote: Option<usize>,
    pub hangar: Option<HangarView>,
    pub shared: TvStateView,
}

pub fn tv_view(state: &GameState, content: &ContentRegistry) -> TvStateView {
    let attacks = incoming_attacks(state, content);
    let incoming_total: i32 = attacks.iter().map(|a| a.damage).sum();
    let kaiju = state.kaiju.as_ref().filter(|_| !matches!(state.phase, Phase::Lobby)).map(|k| {
        let def = &content.waves[k.wave];
        KaijuView {
            wave: k.wave as u8,
            id: def.id.clone(),
            name: def.name.clone(),
            class: def.class.clone(),
            asset_id: def.asset_id.clone(),
            arena_id: def.arena.id.clone(),
            arena_asset_id: def.arena.asset_id.clone(),
            weather: def.arena.weather.clone(),
            core_hp: k.core_hp,
            core_max: k.core_max,
            phase2: k.phase2,
            parts: k
                .parts
                .iter()
                .enumerate()
                .map(|(i, p)| {
                    let pd = &def.parts[i];
                    let intent = &pd.intents[p.intent_index % pd.intents.len()];
                    let atk = attacks.iter().find(|a| a.part as usize == i);
                    PartView {
                        index: i as u8,
                        id: pd.id.clone(),
                        name: pd.name.clone(),
                        socket: pd.socket.clone(),
                        asset_id: pd.asset_id.clone(),
                        hp: p.hp,
                        max_hp: p.max_hp,
                        broken: p.broken,
                        salvage: pd.salvage,
                        lock_on: p.lock_on.len() as i32,
                        stagger: p.stagger,
                        toppled: p.toppled,
                        marked: p.marks.iter().any(|m| m.charges != Some(0)),
                        intent: (!p.broken).then(|| IntentView {
                            name: intent.name.clone(),
                            damage: atk.map_or(0, |a| a.damage),
                            base_damage: intent_damage(state, content, i),
                            pierce: intent.pierce,
                            charge: intent.charge,
                            jam_targets: p.jam_targets.clone(),
                            jam_cancelled: p.jam_cancelled,
                            mech_heat: intent.mech_heat,
                            guard_core: intent.guard_core,
                            evaded: atk.is_some_and(|a| a.evaded),
                        }),
                        next_intent: (!p.broken).then(|| pd.intents[(p.intent_index + 1) % pd.intents.len()].name.clone()),
                    }
                })
                .collect(),
        }
    });
    let chosen = |i: usize| match state.phase {
        Phase::CardDraft => state.draft.picks.get(i).is_some_and(Option::is_some),
        Phase::RelicVote => state.relic_vote.votes.get(i).is_some_and(Option::is_some),
        Phase::Hangar => state.pilots[i].ready,
        _ => false,
    };
    let mut tally = vec![0u32; state.relic_vote.offers.len()];
    if state.phase == Phase::RelicVote {
        for v in state.relic_vote.votes.iter().flatten() {
            tally[*v] += 1;
        }
    }
    TvStateView {
        phase: state.phase,
        player_count: state.player_count(),
        wave: state.wave,
        wave_turn: state.wave_turn,
        total_turns: state.total_turns,
        hull: state.titan.hull,
        max_hull: state.titan.max_hull,
        shield: state.titan.shield,
        incoming_total,
        perfect_block_ready: state.phase == Phase::CombatTurn && incoming_total > 0 && state.titan.shield >= incoming_total,
        heat: state.titan.heat,
        redline_threshold: state.titan.redline_threshold,
        in_redline: state.in_redline(),
        sync: state.titan.sync,
        sync_ready: state.titan.sync_ready,
        sync_cascade: state.titan.sync_cascade.is_some(),
        appearance: state.appearance.clone(),
        kaiju,
        pilots: state
            .pilots
            .iter()
            .enumerate()
            .map(|(i, p)| PilotPublic {
                id: i as u8,
                name: p.name.clone(),
                station: p.station.map(|s| content.stations[s as usize].id.clone()),
                energy: p.energy,
                hand_count: p.hand.len(),
                ready: p.ready,
                sync_switch: p.sync_switch,
                cards_played: p.cards_played,
                chosen: chosen(i),
            })
            .collect(),
        stations: content
            .stations
            .iter()
            .enumerate()
            .map(|(i, s)| StationView {
                id: s.id.clone(),
                name: s.name.clone(),
                role: s.role.clone(),
                claimed_by: state.pilots.iter().position(|p| p.station == Some(i as u8)).map(|p| p as u8),
            })
            .collect(),
        relics: state.relics.iter().map(|r| content.relics[*r as usize].id.clone()).collect(),
        relic_offers: if state.phase == Phase::RelicVote {
            state
                .relic_vote
                .offers
                .iter()
                .enumerate()
                .map(|(i, r)| {
                    let d = &content.relics[*r as usize];
                    RelicView { index: i as u8, id: d.id.clone(), name: d.name.clone(), text: d.text.clone(), asset_id: d.asset_id.clone(), votes: tally[i] }
                })
                .collect()
        } else {
            Vec::new()
        },
        core_target_id: CORE_TARGET,
    }
}

struct IconCtx<'a> {
    state: &'a GameState,
    content: &'a ContentRegistry,
    pilot: Option<usize>,
    /// Flat damage waiting for the first damage icon.
    flat: i32,
    shield_bonus: i32,
    boosted: bool,
}

fn push(out: &mut Vec<CardIcon>, kind: IconKind, value: i32, times: i32, boosted: bool) {
    if let Some(last) = out.last_mut()
        && last.kind == kind
        && last.value == value
        && last.boosted == boosted
    {
        last.times += times;
        return;
    }
    out.push(CardIcon { kind, value, times, boosted });
}

fn icons_for(ctx: &mut IconCtx, ops: &[EffectOp], times: i32, out: &mut Vec<CardIcon>) {
    let s = ctx.state;
    let n = s.player_count().max(2) as i32;
    for op in ops {
        match op {
            EffectOp::Damage { amount, .. } => {
                let flat = std::mem::take(&mut ctx.flat);
                if flat != 0 && times > 1 {
                    push(out, IconKind::Damage, amount + flat, 1, ctx.boosted);
                    push(out, IconKind::Damage, *amount, times - 1, false);
                } else {
                    push(out, IconKind::Damage, amount + flat, times, flat != 0 && ctx.boosted);
                }
            }
            EffectOp::DamageAllParts { amount, stagger, .. } => {
                let flat = std::mem::take(&mut ctx.flat);
                push(out, IconKind::DamageAll, amount + flat, times, flat != 0 && ctx.boosted);
                if *stagger > 0 {
                    push(out, IconKind::Stagger, *stagger, times, false);
                }
            }
            EffectOp::DamageCore { amount } => push(out, IconKind::DamageCore, *amount, times, false),
            EffectOp::DamageMultiParts { amount, count, solo_amount } => {
                let unbroken = s.kaiju.as_ref().map_or(2, |k| k.parts.iter().filter(|p| !p.broken).count());
                let flat = std::mem::take(&mut ctx.flat);
                if unbroken <= 1 {
                    push(out, IconKind::Damage, solo_amount + flat, times, flat != 0 && ctx.boosted);
                } else {
                    push(out, IconKind::Damage, amount + flat, 1, flat != 0 && ctx.boosted);
                    push(out, IconKind::Damage, *amount, count - 1, false);
                }
            }
            EffectOp::Shield { amount } => {
                let bonus = std::mem::take(&mut ctx.shield_bonus);
                push(out, IconKind::Shield, amount + bonus, times, bonus != 0);
            }
            EffectOp::CarryShield { cap } => push(out, IconKind::Carry, *cap, 1, false),
            EffectOp::Heat { amount } => push(out, IconKind::Heat, *amount, times, false),
            EffectOp::SetHeatRedline => push(out, IconKind::Heat, (s.titan.redline_threshold - s.titan.heat).max(0), 1, true),
            EffectOp::ConsumeAllHeatDamage { base, per_heat } => {
                let flat = std::mem::take(&mut ctx.flat);
                push(out, IconKind::Damage, base + per_heat * s.titan.heat + flat, 1, s.titan.heat > 0 || flat != 0);
                push(out, IconKind::Heat, -s.titan.heat, 1, false);
            }
            EffectOp::VentAllHeatAoe { damage_per_step, heat_per_step } => {
                push(out, IconKind::DamageAll, damage_per_step * (s.titan.heat / (*heat_per_step).max(1)), 1, s.titan.heat > 0);
                push(out, IconKind::Heat, -s.titan.heat, 1, false);
            }
            EffectOp::Draw { count } | EffectOp::AllyDraw { count } | EffectOp::AllDraw { count } => push(out, IconKind::Draw, *count, times, false),
            EffectOp::Energy { amount } => push(out, IconKind::Energy, *amount, times, false),
            EffectOp::AllyEnergy { amount } => push(out, IconKind::GiveEnergy, *amount, times, false),
            EffectOp::MultiPilotEnergy { max_pilots, energy, draw, .. } => {
                push(out, IconKind::GiveEnergy, *energy, *max_pilots, false);
                if *draw > 0 {
                    push(out, IconKind::Draw, *draw, *max_pilots, false);
                }
            }
            EffectOp::LockOn { stacks } => push(out, IconKind::LockOn, *stacks, times, false),
            EffectOp::Stagger { stacks } => push(out, IconKind::Stagger, *stacks, times, false),
            EffectOp::Topple => push(out, IconKind::Topple, 1, 1, false),
            EffectOp::CleanseJunk { count, .. } => push(out, IconKind::Cleanse, *count, 1, false),
            EffectOp::FlickToken { .. } | EffectOp::FlickHandCard { .. } => push(out, IconKind::Flick, 1, 1, false),
            EffectOp::CopyLastAllyCard => push(out, IconKind::Copy, 1, 1, false),
            EffectOp::Firewall | EffectOp::CancelPartJam => push(out, IconKind::Firewall, 1, 1, false),
            EffectOp::EvadeMaxHit => push(out, IconKind::Evade, 1, 1, false),
            EffectOp::ReduceAllIncoming { amount } => push(out, IconKind::Reduce, *amount, 1, false),
            EffectOp::AntiPierce => push(out, IconKind::AntiPierce, 1, 1, false),
            EffectOp::RepairHull { base, per_player } => push(out, IconKind::Heal, base + per_player * n, 1, false),
            EffectOp::SpendShieldForEnergy { shield_per_energy, max_shield } => {
                push(out, IconKind::GiveEnergy, s.titan.shield.min(*max_shield) / (*shield_per_energy).max(1), 1, false)
            }
            EffectOp::Sync { amount } => push(out, IconKind::Sync, *amount, 1, false),
            EffectOp::ApplyPower { .. } => push(out, IconKind::Power, 1, 1, false),
            EffectOp::MarkPart { bonus_damage, .. } => push(out, IconKind::Mark, *bonus_damage, 1, false),
            EffectOp::AddJunkSelf { .. } => push(out, IconKind::Junk, 1, 1, false),
            EffectOp::NextAttackBonus { amount } => push(out, IconKind::Mark, *amount, 1, false),
            EffectOp::IfRedline { then, otherwise } => {
                let red = s.in_redline();
                let before = ctx.boosted;
                ctx.boosted |= red;
                icons_for(ctx, if red { then } else { otherwise }, times, out);
                if red && let Some(last) = out.last_mut() {
                    last.boosted = true;
                }
                ctx.boosted = before;
            }
            EffectOp::IfUnbrokenPart { then, otherwise } => {
                let any = s.kaiju.as_ref().is_none_or(|k| k.parts.iter().any(|p| !p.broken));
                icons_for(ctx, if any { then } else { otherwise }, times, out);
            }
            EffectOp::IfBreaksPart { attack, .. } => icons_for(ctx, attack, times, out),
            EffectOp::IfPerfectBlockReached { then } => icons_for(ctx, then, times, out),
            EffectOp::OnTurnEndPerfectBlock { trigger } => match trigger {
                PerfectBlockTrigger::Riposte { damage } => push(out, IconKind::Counter, *damage, 1, false),
                PerfectBlockTrigger::BonusDraw { count } => push(out, IconKind::Draw, *count, 1, false),
            },
            EffectOp::IfTargetStaggered { then } => icons_for(ctx, then, times, out),
            EffectOp::IfPlayedCardThisTurn { then } => {
                if ctx.pilot.is_some_and(|p| s.pilots[p].cards_played >= 1) {
                    let at = out.len();
                    icons_for(ctx, then, times, out);
                    for i in out.iter_mut().skip(at.saturating_sub(1)) {
                        i.boosted = true;
                    }
                }
            }
            EffectOp::IfSyncReaches100 { .. } => {}
            EffectOp::ScaleByAllyAttacks { base, max_extra, effects } => {
                let allies = ctx.pilot.map_or(0, |me| s.pilots.iter().enumerate().filter(|(i, p)| *i != me && p.attacks_played > 0).count() as i32);
                let at = out.len();
                icons_for(ctx, effects, times * (base + allies.min(*max_extra)), out);
                if allies > 0 {
                    out.iter_mut().skip(at).for_each(|i| i.boosted = true);
                }
            }
            EffectOp::ScaleByAllyCardsPlayed { base, max_extra, effects } => {
                let allies = ctx.pilot.map_or(0, |me| s.pilots.iter().enumerate().filter(|(i, p)| *i != me && p.cards_played > 0).count() as i32);
                let at = out.len();
                icons_for(ctx, effects, times * (base + allies.min(*max_extra)), out);
                if allies > 0 {
                    out.iter_mut().skip(at).for_each(|i| i.boosted = true);
                }
            }
            EffectOp::ScaleBySelfCardsPlayed { effects } => {
                let played = ctx.pilot.map_or(0, |me| s.pilots[me].cards_played);
                let at = out.len();
                icons_for(ctx, effects, times * (played + 1), out);
                if played > 0 {
                    out.iter_mut().skip(at).for_each(|i| i.boosted = true);
                }
            }
            EffectOp::ScaleByShield { divisor, max } => {
                let flat = std::mem::take(&mut ctx.flat);
                push(out, IconKind::Damage, (s.titan.shield / (*divisor).max(1)).min(*max) + flat, 1, true);
            }
            EffectOp::RetainBonusPerTurn { .. } | EffectOp::RetainBonusOnRedline { .. } => {}
        }
    }
}

/// Icon summary of a card with live `[P]` / Redline / buff values pre-calculated.
pub fn card_view(state: &GameState, content: &ContentRegistry, pilot: Option<usize>, card: CardIdx, inst: Option<&CardInstance>, deck_bonus: (i32, i32)) -> CardView {
    let def = content.card(card);
    let mut flat = deck_bonus.0;
    let mut shield_bonus = deck_bonus.1;
    let mut boosted = false;
    if let Some(i) = inst {
        flat += i.bonus_damage + i.retain_bonus;
        shield_bonus += i.bonus_shield;
    }
    if let Some(p) = pilot.and_then(|p| state.pilots.get(p)).filter(|_| inst.is_some() && state.phase == Phase::CombatTurn) {
        if def.is_attack() {
            if state.in_redline() {
                flat += content.balance.redline_bonus_damage;
            }
            flat += p.next_attack_bonus;
        }
        if let Some(b) = p.next_card_buff {
            if def.deals_damage() {
                flat += b.damage;
            } else {
                shield_bonus += b.shield;
            }
        }
    }
    if flat != 0 {
        boosted = true;
    }
    let mut ctx = IconCtx { state, content, pilot, flat, shield_bonus, boosted };
    let mut icons = Vec::new();
    icons_for(&mut ctx, &def.effects, 1, &mut icons);
    let _ = ctx.content;
    CardView {
        card,
        id: def.id.clone(),
        name: def.name.clone(),
        cost: inst.and_then(|i| i.cost_override).unwrap_or(def.cost),
        card_type: def.card_type,
        tag: def.tag.clone(),
        target: def.target,
        retain: def.has(Keyword::Retain),
        exhaust: def.has(Keyword::Exhaust) || inst.is_some_and(|i| i.force_exhaust),
        junk: def.is_junk(),
        icons,
    }
}

pub fn pilot_view(state: &GameState, content: &ContentRegistry, pilot: u8) -> Option<PilotStateView> {
    let i = pilot as usize;
    let p = state.pilots.get(i)?;
    let combat = state.phase == Phase::CombatTurn;
    let hand = p
        .hand
        .iter()
        .map(|inst| {
            let def = content.card(inst.card);
            let view = card_view(state, content, Some(i), inst.card, Some(inst), (0, 0));
            HandCardView {
                instance: inst.id,
                playable: combat && !def.has(Keyword::Unplayable) && p.energy >= view.cost,
                flicked: inst.flicked_from.is_some(),
                upgraded: inst.bonus_damage > 0 || inst.bonus_shield > 0,
                view,
            }
        })
        .collect();
    let offers = |cards: &[CardIdx]| cards.iter().map(|&c| card_view(state, content, Some(i), c, None, (0, 0))).collect::<Vec<_>>();
    let hangar = (state.phase == Phase::Hangar).then(|| HangarView {
        offers: state.hangar.offers.get(i).map_or_else(Vec::new, |o| offers(o)),
        choice: state.hangar.choices.get(i).copied().flatten(),
        deck: p
            .deck
            .iter()
            .enumerate()
            .map(|(deck_index, d)| {
                let def = content.card(d.card);
                DeckCardView {
                    deck_index,
                    view: card_view(state, content, Some(i), d.card, None, (d.bonus_damage, d.bonus_shield)),
                    can_upgrade_damage: def.first_damage().is_some(),
                    can_upgrade_shield: def.has_shield(),
                    upgraded: d.bonus_damage > 0 || d.bonus_shield > 0,
                }
            })
            .collect(),
        evolved: state.hangar.evolved.get(i).copied().unwrap_or(false),
        available_evolutions: content.cosmetics.evolution_tiers.iter().filter(|e| !state.appearance.evolution_tiers.contains(&e.id)).map(|e| e.id.clone()).collect(),
        attachable_trophies: state.appearance.unlocked_trophies.iter().filter(|t| !state.appearance.visual_attachments.contains(t)).cloned().collect(),
        repair_amount: content.balance.hangar.repair_hull,
    });
    Some(PilotStateView {
        pilot,
        name: p.name.clone(),
        station: p.station.map(|s| content.stations[s as usize].id.clone()),
        energy: p.energy,
        hand,
        draw_count: p.draw_pile.len(),
        discard_count: p.discard.len(),
        exhaust_count: p.exhaust.len(),
        ready: p.ready,
        sync_switch: p.sync_switch,
        jammed: p.hand.iter().any(|c| c.card == content.station_jam),
        draft_offers: if state.phase == Phase::CardDraft { state.draft.offers.get(i).map_or_else(Vec::new, |o| offers(o)) } else { Vec::new() },
        draft_picked: state.draft.picks.get(i).copied().flatten().filter(|_| state.phase == Phase::CardDraft),
        relic_vote: state.relic_vote.votes.get(i).copied().flatten().filter(|_| state.phase == Phase::RelicVote),
        hangar,
        shared: tv_view(state, content),
    })
}
