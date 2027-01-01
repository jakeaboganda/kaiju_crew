//! Read-only projections of `GameState` for the TV and each pilot's phone.
//! Pure functions: the server adds timers / connection info on top.

use serde::Serialize;

use crate::appearance::TitanAppearance;
use crate::campaign::{BreachStrain, DropKind, Prep, SectorId, SectorStatus, WarBeat, DROPS, FINALE};
use crate::content::{CardIdx, ContentRegistry, Kit, Livery, VoiceGender, Module, PassiveKind, RelicEffect, SpecialKind, Symbol};
use crate::engine::{can_reload, passive, special_max, special_ready, special_targets, special_usable, takes, turn_clock_ms};
use crate::warroom::{map_action_ready, prep_done, weakest};
use crate::state::{Bucket, BucketKind, FillVia, Formation, GameState, Mode, Phase};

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
    pub strain: Option<BreachStrain>,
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
    /// Of those, the ones from before this turn's cards: the Kaiju's health bar stands still at this until the climax.
    pub start_filled: usize,
    pub total: usize,
    pub stages: Vec<StageView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PilotPublic {
    pub id: u8,
    pub name: String,
    pub livery_id: Livery,
    /// Chosen, or the station's own. `None` without a station.
    pub voice_gender: Option<VoiceGender>,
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
    /// Notches of `cards_max` that are a bonus, and notches missing from a full magazine.
    pub ammo_bonus: usize,
    pub ammo_missing: usize,
    /// The next Emergency Reload costs nothing.
    pub free_reload: bool,
    /// A card is frozen in this hand.
    pub iced: bool,
    /// Has this pilot finished the current hangar step?
    pub chosen: bool,
    /// Lobby: the deck this pilot is putting together.
    pub loadout: Option<LoadoutView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoadoutView {
    pub pack_1: Kit,
    pub pack_2: Module,
    /// Core first, then the kit, then the module.
    pub cards: Vec<CardIdx>,
    /// Icons in all of them.
    pub icons: IconCount,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct IconCount {
    pub strike: u32,
    pub shield: u32,
    pub charge: u32,
    pub thrust: u32,
    pub wild: u32,
}
impl IconCount {
    pub fn of(content: &ContentRegistry, cards: &[CardIdx]) -> Self {
        let mut n = Self::default();
        for s in cards.iter().flat_map(|c| &content.card(*c).symbols) {
            *match s {
                Symbol::Strike => &mut n.strike,
                Symbol::Shield => &mut n.shield,
                Symbol::Charge => &mut n.charge,
                Symbol::Thrust => &mut n.thrust,
                Symbol::Wild => &mut n.wild,
            } += 1;
        }
        n
    }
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
pub struct BreachView {
    pub kaiju: u8,
    pub kaiju_id: String,
    pub kaiju_name: String,
    pub strain: Option<BreachStrain>,
    /// There is a strain question and the static hides the answer.
    pub hidden: bool,
    pub blackout_risk: bool,
    /// Something on it is padlocked, as far as anybody can see.
    pub locked: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SectorView {
    pub id: SectorId,
    /// The harbor's name when the apex comes there instead.
    pub name: String,
    pub status: SectorStatus,
    pub mod_name: String,
    pub mod_text: String,
    pub reward: String,
    pub blackout_name: String,
    pub blackout_text: String,
    pub breach: Option<BreachView>,
    pub voters: Vec<u8>,
    pub shielded: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct MapActionView {
    pub name: String,
    pub text: String,
    pub used: bool,
    pub ready: bool,
    /// Used for the launch that is coming.
    pub armed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct WarPilotView {
    /// Through with the upgrades, free to vote.
    pub prepped: bool,
    pub vote: Option<SectorId>,
    pub prototype_vote: Option<u8>,
    pub action: Option<MapActionView>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeploymentView {
    pub kind: DropKind,
    pub sector: Option<SectorId>,
    pub place: String,
    pub kaiju_name: String,
    pub strain: Option<BreachStrain>,
    pub emergency: bool,
    /// The battlefield modifier, if the place has one: "HIGH VOLTAGE", "SPECIALS IN 2 ACTIONS".
    pub mod_name: Option<String>,
    pub mod_text: Option<String>,
}

/// A map action that is in play for this drop, and who bought it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TriggeredAction {
    pub pilot: u8,
    pub name: String,
}

/// The result of the vote, held on every screen before the squad drops.
#[derive(Debug, Clone, Serialize)]
pub struct WarRoomVerdict {
    /// `None`: the harbor.
    pub winning_sector: Option<SectorId>,
    pub place: String,
    pub vote_summary: String,
    pub target_kaiju: String,
    pub breach_strain: Option<BreachStrain>,
    pub triggered_map_actions: Vec<TriggeredAction>,
    /// The verdict is up for this long at the end of the launch clock; a tie is drawn before it.
    pub hold_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct WarView {
    /// 1-4, 5 for the finale.
    pub drop: u8,
    pub drops: u8,
    pub finale: bool,
    pub doom: u8,
    pub doom_max: u8,
    pub doom_surge: u8,
    pub surge: bool,
    /// Strains read `???`.
    pub radar_static: bool,
    pub prep: Prep,
    pub sectors: Vec<SectorView>,
    pub pilots: Vec<WarPilotView>,
    pub report: Vec<WarBeat>,
    pub tied: Vec<SectorId>,
    pub deployment: Option<DeploymentView>,
    /// Only between the vote and the drop.
    pub verdict: Option<WarRoomVerdict>,
    pub relic_won: Option<String>,
    pub prototype_to: Option<u8>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TvStateView {
    pub phase: Phase,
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
    /// Live runs, from the first War Room to the end.
    pub war: Option<WarView>,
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
    /// Frozen: unplayable until a Wild breaks the ice.
    pub ice_locked: bool,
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
    /// The card each offer would replace.
    pub draft_replaces: Vec<Option<CardView>>,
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
        start_filled: b.start_filled,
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

fn armed(w: &crate::campaign::WarRoomState) -> [Option<u8>; 5] {
    [w.armed.overclock, w.armed.intercept, w.armed.vanguard, w.armed.salvo, w.armed.pylon]
}

/// The map actions the squad flies out with.
pub fn map_actions_in_play(state: &GameState, content: &ContentRegistry) -> Vec<TriggeredAction> {
    let Some(w) = &state.war else { return Vec::new() };
    let armed = armed(w);
    (0..state.pilots.len())
        .filter(|i| armed.contains(&Some(*i as u8)) || (w.scanned && passive(state, content, *i) == Some(PassiveKind::Tactician)))
        .filter_map(|i| {
            let station = &content.stations[usize::from(state.pilots[i].station?)].id;
            Some(TriggeredAction { pilot: i as u8, name: content.campaign.map_actions.get(station)?.name.clone() })
        })
        .collect()
}

fn war_view(state: &GameState, content: &ContentRegistry) -> Option<WarView> {
    let w = state.war.as_ref()?;
    let c = &content.campaign;
    let fog = state.phase == Phase::WarRoom && w.is_static();
    let finale = w.drop == FINALE;
    let place = |id: SectorId| if finale && id == SectorId::RiftBarrier && w.dark(id) { c.harbor_name.clone() } else { c.sector(id).name.clone() };
    let armed = armed(w);
    // The pylon shows where it will stand: where it was put, else over the sector that is worst off.
    let pylon = w.deployment.and_then(|d| d.shielded).or(w.armed.pylon_at);
    let locked = |kaiju: u8, strain: Option<BreachStrain>| {
        let d = &content.waves[usize::from(kaiju)];
        strain == Some(BreachStrain::Armored) || d.danger_locks || d.parts.iter().any(|p| p.active && p.locked)
    };
    Some(WarView {
        drop: w.drop,
        drops: DROPS,
        finale,
        doom: w.doom,
        doom_max: c.doom.max,
        doom_surge: c.doom.surge,
        surge: w.surge,
        radar_static: fog,
        prep: w.prep,
        sectors: w
            .sectors
            .iter()
            .map(|s| {
                let d = c.sector(s.id);
                SectorView {
                    id: s.id,
                    name: place(s.id),
                    status: s.status,
                    mod_name: d.mod_name.clone(),
                    mod_text: d.mod_text.clone(),
                    reward: if w.armed.overclock.is_some() { d.reward_boosted.clone() } else { d.reward.clone() },
                    blackout_name: d.blackout_name.clone(),
                    blackout_text: d.blackout_text.clone(),
                    breach: s.breach.map(|b| {
                        let strain = b.strain.filter(|_| !fog);
                        BreachView { kaiju: b.kaiju, kaiju_id: content.waves[usize::from(b.kaiju)].id.clone(), kaiju_name: content.waves[usize::from(b.kaiju)].name.clone(), strain, hidden: fog, blackout_risk: b.blackout_risk, locked: locked(b.kaiju, strain) }
                    }),
                    voters: (0u8..).zip(&w.votes).filter(|(_, v)| **v == Some(s.id)).map(|(p, _)| p).collect(),
                    shielded: pylon == Some(s.id),
                }
            })
            .collect(),
        pilots: (0..state.pilots.len())
            .map(|i| WarPilotView {
                prepped: prep_done(state, i),
                vote: w.votes[i],
                prototype_vote: w.prototype_votes[i],
                action: state.pilots[i].station.and_then(|s| c.map_actions.get(&content.stations[usize::from(s)].id)).map(|a| MapActionView {
                    name: a.name.clone(),
                    text: a.text.clone(),
                    used: w.action_used[i],
                    ready: map_action_ready(state, content, i),
                    armed: armed.contains(&Some(i as u8)) || (w.scanned && passive(state, content, i) == Some(PassiveKind::Tactician)),
                }),
            })
            .collect(),
        report: w.report.iter().map(|b| match b {
            WarBeat::Mutated { sector, .. } if fog => WarBeat::Mutated { sector: *sector, strain: None },
            b => b.clone(),
        }).collect(),
        tied: w.tied.clone(),
        deployment: w.deployment.map(|d| {
            let m = d.sector.map(|id| c.sector(id));
            DeploymentView {
                kind: d.kind,
                sector: d.sector,
                place: match (d.kind, d.sector) {
                    (_, Some(id)) => c.sector(id).name.clone(),
                    (DropKind::Apex, None) => c.harbor_name.clone(),
                    _ => c.hq_name.clone(),
                },
                kaiju_name: content.waves[usize::from(d.kaiju)].name.clone(),
                strain: d.strain.filter(|_| !fog),
                emergency: d.emergency,
                mod_name: m.map(|m| m.mod_name.clone()),
                mod_text: m.map(|m| m.mod_text.clone()),
            }
        }),
        verdict: w.deployment.filter(|_| state.phase == Phase::WarRoom).zip(w.vote_summary.clone()).map(|(d, vote_summary)| WarRoomVerdict {
            winning_sector: d.sector,
            place: d.sector.map_or_else(|| c.harbor_name.clone(), |id| c.sector(id).name.clone()),
            vote_summary,
            target_kaiju: content.waves[usize::from(d.kaiju)].name.clone(),
            breach_strain: d.strain.filter(|_| !fog),
            triggered_map_actions: map_actions_in_play(state, content),
            hold_ms: c.timers.verdict_ms + c.timers.launch_ms,
        }),
        relic_won: state.relic_vote.won.map(|r| content.relics[usize::from(r)].id.clone()),
        prototype_to: w.prototype_to,
    })
}

pub fn tv_view(state: &GameState, content: &ContentRegistry) -> TvStateView {
    let def = content.waves.get(state.wave);
    let max = special_max(state, content);
    let chosen = |i: usize| match state.phase {
        Phase::CardDraft => state.draft.picks.get(i).is_some_and(Option::is_some),
        Phase::RelicVote => state.relic_vote.votes.get(i).is_some_and(Option::is_some),
        Phase::WarRoom => state.war.as_ref().is_some_and(|w| w.votes[i].is_some()),
        _ => false,
    };
    let bonus = state.war.as_ref().map_or(0, |w| w.bonus_loaded);
    let quick = state.relics.iter().find_map(|r| if let RelicEffect::QuickLoad { cards } = content.relics[*r as usize].effect { Some(usize::from(cards)) } else { None }).unwrap_or(0);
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
        rampage: state.mode != Mode::TrainingSim && def.is_some() && state.wave_turn >= state.row(content).turns,
        max_plates: content.balance.max_plates,
        wave_clock_max_sec: def.map_or(0.0, |_| turn_clock_ms(state, content) as f32 / 1000.0),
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
            strain: state.war.as_ref().and_then(|w| w.strain()),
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
                livery_id: p.livery,
                voice_gender: p.voice.or_else(|| p.station.map(|s| content.stations[s as usize].default_voice)),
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
                ammo_bonus: bonus,
                ammo_missing: (p.deck.len() + quick + bonus).saturating_sub(p.hand.len() + p.draw_pile.len() + p.discard.len()),
                free_reload: p.free_reload,
                iced: p.iced.is_some(),
                chosen: chosen(i),
                loadout: (state.phase == Phase::Lobby && p.station.is_some()).then(|| LoadoutView { pack_1: p.packs.0, pack_2: p.packs.1, cards: p.deck.clone(), icons: IconCount::of(content, &p.deck) }),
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
        war: war_view(state, content),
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
                ice_locked: p.iced == Some(h.id),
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
        draft_replaces: if state.war.is_some() && state.draft.picks.get(i).is_some_and(Option::is_none) {
            state.draft.offers[i].iter().map(|c| weakest(state, content, i, *c).map(|k| card_view(content, p.deck[k]))).collect()
        } else {
            Vec::new()
        },
        draft_picked: state.draft.picks.get(i).copied().flatten(),
        relic_vote: state.relic_vote.votes.get(i).copied().flatten(),
        shared: tv_view(state, content),
    })
}
