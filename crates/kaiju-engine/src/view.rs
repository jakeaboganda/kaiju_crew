//! Read-only projections of `GameState` for the TV and each pilot's phone.
//! Pure functions: the server adds timers / connection info on top.

use serde::Serialize;

use crate::appearance::TitanAppearance;
use crate::content::{CardIdx, ContentRegistry, SpecialKind, Symbol};
use crate::engine::{can_reload, special_max, special_ready, special_targets, special_usable, takes};
use crate::state::{Bucket, BucketKind, FillVia, Formation, GameState, Mode};

#[derive(Debug, Clone, Serialize)]
pub struct PartView {
    pub index: u8,
    pub id: String,
    pub name: String,
    pub socket: String,
    pub asset_id: String,
    pub active: bool,
    pub broken: bool,
    pub salvage: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct KaijuView {
    pub wave: u8,
    pub id: String,
    pub rig: String,
    pub name: String,
    pub class: String,
    pub asset_id: String,
    pub scale: f32,
    pub albedo_tint: String,
    pub emissive_color: String,
    pub emissive_boost: f32,
    pub arena_id: String,
    pub arena_asset_id: String,
    pub weather: String,
    pub lighting: String,
    pub phase2: bool,
    pub core_exposed: bool,
    pub dead: bool,
    pub parts: Vec<PartView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FilledBy {
    pub pilot_id: Option<u8>,
    pub pilot_name: String,
    pub station: Option<String>,
    pub spilled: bool,
    pub via: FillVia,
}

#[derive(Debug, Clone, Serialize)]
pub struct SlotView {
    pub symbol: Symbol,
    pub filled_by: Option<FilledBy>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StageView {
    pub locked: bool,
    pub slots: Vec<SlotView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BucketView {
    pub id: u32,
    pub kind: BucketKind,
    pub part: Option<u8>,
    pub name: String,
    /// Danger: the pilot under attack (`None`: everybody). Reboot: the pilot who is down.
    pub target: Option<u8>,
    pub cleared: bool,
    pub filled: usize,
    pub total: usize,
    pub stages: Vec<StageView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PilotPublic {
    pub id: u8,
    pub name: String,
    pub station: Option<String>,
    pub plates: u8,
    pub downed: bool,
    /// Action cells left, and how many a turn starts with.
    pub actions: u8,
    pub actions_max: u8,
    /// Ended the turn early.
    pub holding: bool,
    /// Armor before this hangar's repair.
    pub mended_from: Option<u8>,
    /// Hand plus deck.
    pub cards_left: usize,
    /// Everything this pilot owns this wave: what a full magazine holds.
    pub cards_max: usize,
    /// Place in the line this turn (0 = far left), and how many there are.
    pub slot_index: u8,
    pub slot_count: u8,
    pub special_charge: u8,
    pub special_max: u8,
    pub special_ready: bool,
    /// Out of cards and allowed to reload.
    pub can_reload: bool,
    /// The next card is Wild all over (Bridge, until the first card of the turn).
    pub wild_ready: bool,
    /// Has this pilot finished the current hangar step?
    pub chosen: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct StationView {
    pub id: String,
    pub name: String,
    pub role: String,
    pub title: String,
    pub passive_label: String,
    pub claimed_by: Option<u8>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RelicView {
    pub index: u8,
    pub id: String,
    pub name: String,
    pub text: String,
    pub asset_id: String,
    /// Pilots who voted for this one.
    pub voters: Vec<u8>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TvStateView {
    pub phase: crate::state::Phase,
    pub player_count: usize,
    pub briefing_enabled: bool,
    pub mode: Mode,
    /// 1-4 during the practice drill, 0 otherwise.
    pub sim_step: u8,
    pub sim_done: bool,
    /// All waves are cleared.
    pub won: bool,
    /// 0-based.
    pub wave: usize,
    /// 1-based, for display.
    pub wave_index: usize,
    pub total_waves: usize,
    pub wave_turn: u32,
    pub total_turns: u32,
    /// Pilot ids from the left of the line to the right.
    pub turn_slot_order: Vec<u8>,
    pub formation_preset: Formation,
    /// The Kaiju rampages from this turn on.
    pub turn_limit: u32,
    pub rampage: bool,
    /// Armor of one mech.
    pub max_plates: u8,
    pub wave_clock_max_sec: f32,
    /// Several dangers are on the clock right now.
    pub dual_dangers: bool,
    pub active_buckets: Vec<BucketView>,
    pub appearance: TitanAppearance,
    pub kaiju: Option<KaijuView>,
    pub pilots: Vec<PilotPublic>,
    pub stations: Vec<StationView>,
    pub relics: Vec<String>,
    pub relic_offers: Vec<RelicView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CardView {
    pub card: CardIdx,
    pub id: String,
    pub name: String,
    pub symbols: Vec<Symbol>,
    pub reload: u8,
    pub charge: u8,
}

#[derive(Debug, Clone, Serialize)]
pub struct HandCardView {
    pub instance: u32,
    #[serde(flatten)]
    pub view: CardView,
    /// Buckets this card may be played on.
    pub targets: Vec<u32>,
    /// The ones only the station's passive opens up.
    pub wild_targets: Vec<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SpecialView {
    pub kind: SpecialKind,
    pub name: String,
    pub label: String,
    pub charge: u8,
    pub max: u8,
    pub ready: bool,
    pub usable: bool,
    /// Buckets a Special that hits just one can be aimed at, best first.
    pub targets: Vec<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PilotStateView {
    pub pilot: u8,
    pub name: String,
    pub station: Option<String>,
    pub hand: Vec<HandCardView>,
    pub cards_left: usize,
    pub cards_max: usize,
    pub special: Option<SpecialView>,
    pub out_of_cards: bool,
    pub can_reload: bool,
    pub draft_offers: Vec<CardView>,
    pub draft_picked: Option<usize>,
    pub relic_vote: Option<usize>,
    pub shared: TvStateView,
}

fn bucket_view(state: &GameState, content: &ContentRegistry, b: &Bucket) -> BucketView {
    let open = b.open_stage().unwrap_or(b.stages.len());
    BucketView {
        id: b.id,
        kind: b.kind,
        part: b.part,
        name: b.name.clone(),
        target: b.target,
        cleared: b.is_clear(),
        filled: b.filled(),
        total: b.total(),
        stages: b
            .stages
            .iter()
            .enumerate()
            .map(|(i, st)| StageView {
                locked: i > open,
                slots: st
                    .slots
                    .iter()
                    .map(|s| SlotView {
                        symbol: s.symbol,
                        filled_by: s.fill.map(|f| {
                            let p = f.pilot.and_then(|p| state.pilots.get(p as usize));
                            FilledBy {
                                pilot_id: f.pilot,
                                pilot_name: p.map_or_else(|| "AUTO".into(), |p| p.name.clone()),
                                station: p.and_then(|p| p.station).map(|s| content.stations[s as usize].id.clone()),
                                spilled: f.spilled,
                                via: f.via,
                            }
                        }),
                    })
                    .collect(),
            })
            .collect(),
    }
}

pub fn tv_view(state: &GameState, content: &ContentRegistry) -> TvStateView {
    let def = content.waves.get(state.wave);
    let max = special_max(state, content);
    let chosen = |i: usize| match state.phase {
        crate::state::Phase::CardDraft => state.draft.picks.get(i).is_some_and(Option::is_some),
        crate::state::Phase::RelicVote => state.relic_vote.votes.get(i).is_some_and(Option::is_some),
        _ => false,
    };
    TvStateView {
        phase: state.phase,
        player_count: state.pilots.len(),
        briefing_enabled: state.briefing_enabled,
        mode: state.mode,
        sim_step: state.sim_step,
        sim_done: state.sim_done,
        won: state.won,
        wave: state.wave,
        wave_index: state.wave + 1,
        total_waves: content.waves.len(),
        wave_turn: state.wave_turn,
        total_turns: state.total_turns,
        turn_slot_order: state.turn_slot_order.clone(),
        formation_preset: state.formation(),
        turn_limit: def.map_or(0, |_| state.row(content).turns),
        rampage: state.mode == Mode::Live && def.is_some() && state.wave_turn >= state.row(content).turns,
        max_plates: content.balance.max_plates,
        wave_clock_max_sec: def.map_or(0.0, |w| w.clock_ms(state.pilots.len(), &content.balance.timers) as f32 / 1000.0),
        dual_dangers: state.buckets.iter().filter(|b| b.kind == BucketKind::Danger).count() > 1,
        active_buckets: state.buckets.iter().map(|b| bucket_view(state, content, b)).collect(),
        appearance: state.appearance.clone(),
        kaiju: state.kaiju.as_ref().zip(def).map(|(k, w)| KaijuView {
            wave: state.wave as u8,
            id: w.id.clone(),
            rig: w.rig.clone(),
            name: w.name.clone(),
            class: w.class.clone(),
            asset_id: w.asset_id.clone(),
            scale: w.scale,
            albedo_tint: w.albedo_tint.clone(),
            emissive_color: w.emissive_color.clone(),
            emissive_boost: w.emissive_boost,
            arena_id: w.arena.id.clone(),
            arena_asset_id: w.arena.asset_id.clone(),
            weather: w.arena.weather.clone(),
            lighting: w.arena.lighting.clone(),
            phase2: k.phase2,
            core_exposed: k.core_exposed,
            dead: k.dead,
            parts: w
                .parts
                .iter()
                .zip(&k.parts)
                .enumerate()
                .map(|(i, (d, p))| PartView {
                    index: i as u8,
                    id: d.id.clone(),
                    name: d.name.clone(),
                    socket: d.socket.clone(),
                    asset_id: d.asset_id.clone(),
                    active: p.active,
                    broken: p.broken,
                    salvage: d.graft_id.is_some(),
                })
                .collect(),
        }),
        pilots: state
            .pilots
            .iter()
            .enumerate()
            .map(|(i, p)| PilotPublic {
                id: i as u8,
                name: p.name.clone(),
                station: p.station.map(|s| content.stations[s as usize].id.clone()),
                plates: p.plates,
                downed: !p.standing(),
                actions: if p.holding { 0 } else { p.actions },
                actions_max: content.balance.actions,
                holding: p.holding,
                mended_from: p.mended_from,
                cards_left: p.hand.len() + p.draw_pile.len(),
                cards_max: p.hand.len() + p.draw_pile.len() + p.discard.len(),
                slot_index: state.slot_of(i as u8),
                slot_count: state.pilots.len() as u8,
                special_charge: p.special_charge.min(max),
                special_max: max,
                special_ready: special_ready(state, content, i),
                can_reload: can_reload(state, i),
                wild_ready: p.wild_ready && p.active(),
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
                title: s.title.clone(),
                passive_label: s.passive_label.clone(),
                claimed_by: state.pilots.iter().position(|p| p.station == Some(i as u8)).map(|p| p as u8),
            })
            .collect(),
        relics: state.relics.iter().map(|r| content.relics[*r as usize].id.clone()).collect(),
        relic_offers: state
            .relic_vote
            .offers
            .iter()
            .enumerate()
            .map(|(i, r)| {
                let d = &content.relics[*r as usize];
                RelicView {
                    index: i as u8,
                    id: d.id.clone(),
                    name: d.name.clone(),
                    text: d.text.clone(),
                    asset_id: d.asset_id.clone(),
                    voters: (0u8..).zip(&state.relic_vote.votes).filter(|(_, v)| **v == Some(i)).map(|(p, _)| p).collect(),
                }
            })
            .collect(),
    }
}

fn card_view(content: &ContentRegistry, card: CardIdx) -> CardView {
    let d = content.card(card);
    CardView { card, id: d.id.clone(), name: d.name.clone(), symbols: d.symbols.clone(), reload: d.reload, charge: d.charge }
}

pub fn pilot_view(state: &GameState, content: &ContentRegistry, pilot: u8) -> Option<PilotStateView> {
    let i = pilot as usize;
    let p = state.pilots.get(i)?;
    Some(PilotStateView {
        pilot,
        name: p.name.clone(),
        station: p.station.map(|s| content.stations[s as usize].id.clone()),
        hand: p
            .hand
            .iter()
            .map(|h| HandCardView {
                instance: h.id,
                view: card_view(content, h.card),
                targets: state.active_buckets().filter(|b| content.card(h.card).symbols.iter().any(|s| takes(state, content, i, b, *s))).map(|b| b.id).collect(),
                wild_targets: state.active_buckets().filter(|b| content.card(h.card).symbols.iter().any(|s| takes(state, content, i, b, *s)) && !content.card(h.card).symbols.iter().any(|s| b.accepts(*s))).map(|b| b.id).collect(),
            })
            .collect(),
        cards_left: p.hand.len() + p.draw_pile.len(),
        cards_max: p.hand.len() + p.draw_pile.len() + p.discard.len(),
        special: p.station.map(|s| {
            let d = &content.stations[s as usize];
            let max = special_max(state, content);
            SpecialView {
                kind: d.special,
                name: d.special_name.clone(),
                label: d.special_label.clone(),
                charge: p.special_charge.min(max),
                max,
                ready: special_ready(state, content, i),
                usable: special_usable(state, content, i),
                targets: special_targets(state, content, i),
            }
        }),
        out_of_cards: state.kaiju.is_some() && p.out_of_cards(),
        can_reload: can_reload(state, i),
        draft_offers: state.draft.offers.get(i).map(|o| o.iter().map(|c| card_view(content, *c)).collect()).unwrap_or_default(),
        draft_picked: state.draft.picks.get(i).copied().flatten(),
        relic_vote: state.relic_vote.votes.get(i).copied().flatten(),
        shared: tv_view(state, content),
    })
}
