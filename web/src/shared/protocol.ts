// Wire types shared by the TV and the phone cockpit. They mirror `kaiju-engine::view` /
// `kaiju-engine::event` and the frames produced by `kaiju-server`.

import type { LiveryId } from './liveries';
export type Phase = 'lobby' | 'briefing' | /** the helicopter, until every pilot is go */ 'recon_hold' | /** the drop */ 'battle_intro' | 'combat_turn' | 'turn_climax' | 'chest_cannon' | 'wave_victory' | 'wave_outro' | 'card_draft' | 'relic_vote' | 'war_room' | 'defeat';
export type Formation = 'wide_semicircle' | 'v_wedge_pincer' | 'left_flank_push' | 'right_flank_push';
export type Symbol = 'strike' | 'shield' | 'charge' | 'thrust' | 'wild';
export type BucketKind = 'danger' | 'part' | 'core' | 'reboot';
/** What filled a slot. */
export type Via = 'card' | 'special' | 'passive' | 'relic' | 'sector';
/** How a mech stops an attack. */
export type DefenseVerb = 'shield_block' | 'jet_evade' | 'counter_slash' | 'interrupt';

export interface ColorPalette { primary_tint: string; secondary_tint: string; glow: string; finish: string }
export interface TitanAppearance {
  name: string;
  chassis_id: string;
  head_crest: string;
  dorsal_mount: string;
  color_palette: ColorPalette;
  /** station id -> weapon skin id */
  station_weapons: Record<string, string>;
  /** relic ids and trophy graft ids bolted onto the rig */
  visual_attachments: string[];
  unlocked_trophies: string[];
  evolution_tiers: string[];
}
export interface AppearancePatch {
  name?: string; chassis_id?: string; head_crest?: string; dorsal_mount?: string;
  primary_tint?: string; secondary_tint?: string; glow?: string; finish?: string; station_weapon?: string;
}

export interface SlotFill { pilot_id: number | null; pilot_name: string; station: string | null; spilled: boolean; via: Via }
export interface SlotView { symbol: Symbol; filled_by: SlotFill | null }
export interface StageView { locked: boolean; slots: SlotView[] }
/** Something to fill with icons: a red danger, a gold part, the exposed core, or a mech that is down. */
export interface BucketView {
  id: number; kind: BucketKind; part: number | null; name: string; cleared: boolean;
  /** Danger: the pilot under attack (null: everybody). Reboot: the pilot who is down. */ target: number | null;
  filled: number; /** filled before this turn's cards */ start_filled: number; total: number; stages: StageView[];
}
export interface PartView {
  index: number; id: string; name: string; socket: string; asset_id: string;
  active: boolean; broken: boolean; salvage: boolean;
}
export interface KaijuView {
  wave: number; id: string; /** which existing model set this wave wears */ rig: string; name: string; class: string; asset_id: string;
  scale: number; albedo_tint: string; emissive_color: string; emissive_boost: number;
  arena_id: string; arena_asset_id: string; weather: string; lighting: string;
  /** Live runs: what ignoring it did to it. */ strain: BreachStrain | null;
  phase2: boolean; core_exposed: boolean; dead: boolean; parts: PartView[];
}
export type KitId = 'guard' | 'breaker' | 'mobility';
/** Which of a station's two pilots is on the radio. */
export type VoiceGender = 'male' | 'female';
export type ModuleId = 'overdrive' | 'combo' | 'wildcard';
/** The deck a pilot is putting together in the lobby: 6 core cards, 3 from the kit, 2 from the module, in that order. */
export interface LoadoutView { pack_1: KitId; pack_2: ModuleId; /** indices into the catalog's cards */ cards: number[]; icons: Record<Symbol, number> }
export interface PilotPublic {
  id: number; name: string; station: string | null; /** the paint on this mech */ livery_id: LiveryId; /** null: no station yet */ voice_gender: VoiceGender | null; cards_left: number; /** a full magazine this wave */ cards_max: number;
  /** Place in the line this turn (0 = far left), and how many there are. */ slot_index: number; slot_count: number;
  /** This mech's own hearts; 0 = down. */ plates: number; downed: boolean;
  /** Action cells left this turn, and how many a turn starts with. */ actions: number; actions_max: number;
  /** Ended the turn early. */ holding: boolean;
  /** In the hangar: hearts before the repair. */ mended_from: number | null;
  special_charge: number; special_max: number; special_ready: boolean; can_reload: boolean; chosen: boolean;
  /** The next card is Wild all over (Bridge, first card of the turn). */ wild_ready: boolean;
  /** Live runs: cards on top of the deck this drop, or missing from it. */ ammo_bonus: number; ammo_missing: number;
  /** The next reload costs no heart. */ free_reload: boolean; /** Cryo: a card in this hand is frozen. */ iced: boolean;
  /** Lobby only, once a station is claimed. */ loadout: LoadoutView | null;
}
export interface StationView { id: string; name: string; role: string; /** GUARDIAN, BREAKER… */ title: string; passive_label: string; claimed_by: number | null }
export interface RelicView { index: number; id: string; name: string; text: string; asset_id: string; /** pilot ids */ voters: number[] }

// ---- the War Room (`kaiju-engine::campaign`) ----
export type SectorId = 'naval_drydock' | 'power_grid' | 'munitions_depot' | 'comms_array' | 'rift_barrier';
export type SectorStatus = 'online' | 'breach' | 'blackout';
export type BreachStrain = 'cryo' | 'magma' | 'emp' | 'armored';
export type Prep = 'none' | 'draft' | 'relic' | 'draft_prototype';
export type DropKind = 'sector' | 'base_defense' | 'apex';
/** One line of the aftermath, in the order the TV tells it. */
export type WarBeat =
  | { type: 'saved'; sector: SectorId; boosted: boolean }
  | { type: 'defended' }
  | { type: 'held'; sector: SectorId }
  | { type: 'mutated'; sector: SectorId; strain: BreachStrain | null }
  | { type: 'blackout'; sector: SectorId }
  | { type: 'doom'; from: number; to: number }
  | { type: 'surge' } | { type: 'base_defense' } | { type: 'emergency_apex' }
  | { type: 'spawned'; sector: SectorId };
export interface BreachView { kaiju: number; kaiju_id: string; kaiju_name: string; strain: BreachStrain | null; /** the static hides whether it has one */ hidden: boolean; blackout_risk: boolean; locked: boolean }
export interface SectorView {
  id: SectorId; name: string; status: SectorStatus; mod_name: string; mod_text: string; reward: string;
  blackout_name: string; blackout_text: string; breach: BreachView | null; /** pilot ids */ voters: number[]; shielded: boolean;
}
export interface MapActionView { name: string; text: string; used: boolean; ready: boolean; /** in play for the coming launch */ armed: boolean }
export interface WarPilotView { prepped: boolean; vote: SectorId | null; prototype_vote: number | null; action: MapActionView | null }
export interface DeploymentView {
  kind: DropKind; sector: SectorId | null; place: string; kaiju_name: string; strain: BreachStrain | null; emergency: boolean;
  mod_name: string | null; mod_text: string | null;
}
/** The result of the vote, held on every screen before the drop. */
export interface WarRoomVerdict {
  /** null: the harbor */ winning_sector: SectorId | null; place: string; vote_summary: string; target_kaiju: string; breach_strain: BreachStrain | null;
  triggered_map_actions: { pilot: number; name: string }[];
  /** It is up for the last this-many ms of the launch clock; a tie is drawn before it. */ hold_ms: number;
}
export interface WarView {
  /** 1-4, 5 for the finale */ drop: number; drops: number; finale: boolean;
  doom: number; doom_max: number; doom_surge: number; surge: boolean; radar_static: boolean; prep: Prep;
  sectors: SectorView[]; pilots: WarPilotView[]; report: WarBeat[]; tied: SectorId[];
  /** Set from the launch until the battle is over. */ deployment: DeploymentView | null;
  /** Between the vote and the drop. */ verdict: WarRoomVerdict | null;
  relic_won: string | null; prototype_to: number | null;
}

export interface TvStateView {
  phase: Phase; player_count: number; briefing_enabled: boolean;
  mode: 'live' | 'gauntlet' | 'training_sim'; /** 1-4 in the drill, else 0 */ sim_step: number; sim_done: boolean;
  /** All waves cleared. */ won: boolean;
  /** 0-based */ wave: number; /** 1-based */ wave_index: number; total_waves: number;
  wave_turn: number; total_turns: number;
  /** Pilot ids from the left of the line to the right, and the shape they stand in. */ turn_slot_order: number[]; formation_preset: Formation;
  /** The Kaiju rampages from this turn on. */ turn_limit: number; rampage: boolean;
  /** Hearts of one mech. */ max_plates: number;
  wave_clock_max_sec: number; dual_dangers: boolean;
  active_buckets: BucketView[];
  appearance: TitanAppearance; kaiju: KaijuView | null;
  pilots: PilotPublic[]; stations: StationView[];
  /** owned relic ids */
  relics: string[];
  relic_offers: RelicView[];
  /** Live runs, from the first War Room to the end. */ war: WarView | null;
}

export interface CardView {
  /** index into the catalog's card list */
  card: number; id: string; name: string; symbols: Symbol[]; reload: number; charge: number;
}
export interface HandCardView extends CardView { instance: number; /** bucket ids with a free matching slot */ targets: number[]; /** the ones only the station's passive opens up */ wild_targets: number[]; /** Cryo: frozen until this pilot plays a Wild */ ice_locked: boolean }
export interface SpecialView { kind: string; name: string; label: string; charge: number; max: number; ready: boolean; usable: boolean; /** what a one-target Special can be aimed at, best first */ targets: number[] }
export interface PilotStateView {
  pilot: number; name: string; station: string | null; hand: HandCardView[]; cards_left: number; cards_max: number;
  special: SpecialView | null; out_of_cards: boolean; can_reload: boolean;
  draft_offers: CardView[]; /** War Room: the weak card each offer would push out */ draft_replaces: (CardView | null)[]; draft_picked: number | null; relic_vote: number | null;
  shared: TvStateView;
}

/** One slot filled by a card, special or relic. */
export interface Fill { bucket: number; kind: BucketKind; part: number | null; stage: number; slot: number; symbol: Symbol; spilled: boolean; /** on top, from a passive */ bonus?: boolean }
/** Every engine event: `type` plus that event's own fields (see `EventKind` in kaiju-engine/src/event.rs). */
export interface GameEvent { type: string; [field: string]: any }

export interface TimerView {
  remaining_ms: number | null; total_ms: number; paused: boolean;
  /** Start of a wave: nothing moves until the TV sends `wave_ready`. */ holding?: boolean;
  /** The turn is over: a beat before the clash. */ snap?: boolean;
  /** It ended early because nobody has an action left, with something still open. */ locked?: boolean;
  /** A just-in-time lesson is on the TV: the clock is frozen. */ teaching?: boolean;
  /** War Room: the vote clock is running. */ voting?: boolean;
  climax?: { beats: number; budget_ms: number } | null;
  /** Briefing: how long each slide stays locked, in order, and which one is up. */ slides?: number[]; slide?: number;
  /** Targets are up, nobody can play yet: milliseconds until the clock starts. */ scan_ms?: number | null; /** ...of this many. */ scan_total_ms?: number | null;
  /** First turn after a briefing: the clock waits until every target is clear. */ grace?: boolean;
  /** Practice step without a clock. */ untimed?: boolean;
}
/** Who has a thumb on the Chest Cannon, and whether everyone has. */
export interface CannonView { pilots: boolean[]; firing: boolean }
/** Who has agreed to what the screen asks. `locked_ms`: too early to answer. `go_ms`: everybody has, it happens then. */
export interface CrewView { ready: boolean[]; host: number | null; agreed: boolean; locked_ms: number; go_ms: number | null; mission: Mission | null }
/** `gauntlet`: the five Kaijus in a row without a map. Nothing on the phones offers it; the checks use it. */
export type Mission = 'live' | 'sim' | 'gauntlet';
export interface UpdateFrame<V> { type: 'update'; room: string; seq: number; events: GameEvent[]; view: V; timer: TimerView; connected: boolean[]; crew: CrewView; cannon?: CannonView; /** From the helicopter to the ground. */ recon?: ReconView | null }

/** What command knows about the coming drop (`content/mission-briefs.json`). */
export interface MissionBrief {
  /** 1-based */ drop: number; kind: DropKind | null; code: string | null; sector_name: string; kaiju_name: string; breach_strain: BreachStrain | null;
  sector_modifier: string | null; active_map_actions: { pilot: number; name: string }[]; flavor_text: string | null; strain_text: string | null;
}
export interface ReconView { /** by pilot id */ drop_ready: boolean[]; brief: MissionBrief }

/** Messages a client may send over `/ws`. The server fills in the pilot id from the session. */
export type ClientMsg =
  | { type: 'claim_station'; station: string }
  /** Lobby, before READY. */
  | { type: 'select_loadout_packs'; pack_1: KitId; pack_2: ModuleId }
  | { type: 'select_livery'; livery_id: LiveryId }
  | { type: 'select_voice_gender'; gender: VoiceGender }
  /** On the helicopter: this pilot is go. There is no taking it back. */
  | { type: 'confirm_drop_ready' }
  | { type: 'update_appearance'; patch: AppearancePatch }
  | { type: 'load_preset'; id: string }
  | { type: 'set_briefing'; enabled: boolean }
  /** READY, GOT IT, CONTINUE: nothing happens until every connected pilot has said so. */
  | { type: 'ready'; ready: boolean }
  /** Lobby, once everybody is ready. */
  | { type: 'launch'; mission: Mission }
  | { type: 'play_card'; card_instance_id: number; target_bucket_id: number }
  /** `target`: which bucket, for the Specials that hit just one. */
  | { type: 'use_special'; target?: number | null }
  | { type: 'end_turn' }
  /** While down: light the beacon on the TV and the other phones. */
  | { type: 'ping_reboot' }
  | { type: 'emergency_reload' }
  /** The Chest Cannon fires once every connected pilot still standing has held for `cannon_hold_ms`. */
  | { type: 'cannon_hold'; holding: boolean }
  | { type: 'draft_pick'; choice: number }
  | { type: 'relic_vote'; choice: number }
  /** War Room: who carries the prototype, where to drop, and the station's once-per-run move. */
  | { type: 'prototype_vote'; to: number }
  | { type: 'sector_vote'; sector: SectorId }
  | { type: 'map_action'; sector?: SectorId | null }
  | { type: 'leave' }
  | { type: 'kick'; pilot_id: number }
  | { type: 'pause_timer' } | { type: 'resume_timer' } | { type: 'force_advance'; mission?: Mission } | { type: 'ping' }
  /** TV only: the climax choreography for `turn` (the view's `total_turns`) has finished. */
  | { type: 'climax_complete'; turn: number }
  /** TV only: the Commander is finishing a sentence; the lesson starts this much later. */
  | { type: 'lesson_delay'; ms: number }
  /** TV only: wave `wave`'s models are loaded and compiled; the server may start the turn clock. */
  | { type: 'wave_ready'; wave: number }
  /** Pilot only, ephemeral: the bucket this pilot is aiming a card at right now (null = none). */
  | { type: 'target_hover'; bucket_id: number | null };

/** Ephemeral relay to TVs (not part of the update stream, never replayed). */
export interface HoverFrame { type: 'hover'; pilot_id: number; bucket_id: number | null }

// ---- `/api/content`: the raw content/*.json files plus the Sculta manifest ----
export interface CardDef { id: string; name: string; tier: string; symbols: Symbol[]; reload?: number; charge?: number }
export interface SlotItem { id: string; name: string; asset_id: string; socket: string }
export interface Swatch { id: string; name: string; hex: string }
export interface Cosmetics {
  default_name: string; max_name_len: number;
  chassis: { id: string; name: string; asset_id: string; blurb: string }[];
  head_crests: SlotItem[]; dorsal_mounts: SlotItem[];
  hull_tints: Swatch[]; glows: Swatch[];
  finishes: { id: string; name: string; roughness_mul: number; metalness_mul: number }[];
  station_weapons: (SlotItem & { station: string })[];
  relic_mounts: { relic: string; mounts: { socket: string; mirror?: boolean }[] }[];
  trophy_grafts: SlotItem[];
  evolution_tiers: (SlotItem & { tier: number; weathering: number; emissive_boost: number; blurb: string })[];
  defaults: Record<string, string>;
}
export interface ManifestAsset { id: string; kind: string; model: string; scale: number; mounts: { socket: string; mirror?: boolean }[]; sockets: string[]; required_textures: string[] }
export interface WaveDef {
  id: string; rig: string; name: string; class: string; asset_id: string; scale: number;
  albedo_tint: string; emissive_color: string; emissive_boost: number;
  /** The body cut into chunks that come off: a GLB under `assets/models/`, and which meshes belong to which part. */ breakable_mesh_map?: { file: string; meshes: Record<string, string[]> };
  arena_id: string; arena_asset_id: string; weather: string; lighting: string; parts: any[]; [k: string]: any;
}
export interface CampaignDef {
  sectors: { id: SectorId; name: string; reward: string }[]; hq_name: string; harbor_name: string; prototype_card: string;
  strains: { id: BreachStrain; name: string; text: string; color: string; sky: string }[];
  timers: { aftermath_ms: number; alert_ms: number; vote_ms: number; prep_idle_ms: number; lock_ms: number; tie_ms: number; verdict_ms: number; launch_ms: number };
  rules: { rift_clock_ms: number; magma_ammo: number; [k: string]: number };
}
export interface Catalog {
  balance: any;
  cards: { cards: CardDef[] };
  stations: { stations: { id: string; name: string; role: string; weapon_socket: string; icon: string; signature: Symbol; title: string; passive: string; passive_label: string; defense: DefenseVerb; special: string; special_name: string; special_label: string; core: [string, number][]; modules: Record<ModuleId, string[]>; default_packs: [KitId, ModuleId] }[]; kits: Record<KitId, string[]> };
  relics: { relics: { id: string; name: string; asset_id: string; text: string }[] };
  waves: WaveDef[];
  campaign: CampaignDef;
  cosmetics: Cosmetics;
  manifest: { model_root?: string; assets: ManifestAsset[] };
}

export async function fetchCatalog(): Promise<Catalog> {
  const r = await fetch('/api/content');
  if (!r.ok) throw new Error(`content failed to load (${r.status})`);
  return r.json();
}
