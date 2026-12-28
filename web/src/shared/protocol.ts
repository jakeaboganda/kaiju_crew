// Wire types shared by the TV and the phone cockpit. They mirror `kaiju-engine::view` /
// `kaiju-engine::event` and the frames produced by `kaiju-server`.

export type Phase = 'lobby' | 'combat_turn' | 'turn_climax' | 'card_draft' | 'relic_vote' | 'hangar' | 'victory' | 'defeat';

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

export interface IntentView {
  name: string; damage: number; base_damage: number; pierce: boolean; charge: boolean;
  jam_targets: number[]; jam_cancelled: boolean; mech_heat: number; guard_core: number; evaded: boolean;
}
export interface PartView {
  index: number; id: string; name: string; socket: string; asset_id: string;
  hp: number; max_hp: number; broken: boolean; salvage: boolean;
  lock_on: number; stagger: number; toppled: boolean; marked: boolean;
  intent: IntentView | null; next_intent: string | null;
}
export interface KaijuView {
  wave: number; id: string; name: string; class: string; asset_id: string;
  arena_id: string; arena_asset_id: string; weather: string;
  core_hp: number; core_max: number; phase2: boolean; parts: PartView[];
}
export interface PilotPublic {
  id: number; name: string; station: string | null; energy: number; hand_count: number;
  ready: boolean; sync_switch: boolean; cards_played: number; chosen: boolean;
}
export interface StationView { id: string; name: string; role: string; claimed_by: number | null }
export interface RelicView { index: number; id: string; name: string; text: string; asset_id: string; votes: number }

export interface TvStateView {
  phase: Phase; player_count: number; wave: number; wave_turn: number; total_turns: number;
  hull: number; max_hull: number; shield: number; incoming_total: number; perfect_block_ready: boolean;
  heat: number; redline_threshold: number; in_redline: boolean;
  sync: number; sync_ready: boolean; sync_cascade: boolean;
  appearance: TitanAppearance; kaiju: KaijuView | null;
  pilots: PilotPublic[]; stations: StationView[];
  /** owned relic ids */
  relics: string[];
  relic_offers: RelicView[];
  /** `target_part_id` that addresses the Core */
  core_target_id: number;
}

export type IconKind =
  | 'damage' | 'damage_all' | 'damage_core' | 'shield' | 'heat' | 'draw' | 'energy' | 'give_energy' | 'lock_on'
  | 'stagger' | 'topple' | 'flick' | 'sync' | 'heal' | 'cleanse' | 'mark' | 'firewall' | 'evade' | 'reduce'
  | 'power' | 'carry' | 'anti_pierce' | 'copy' | 'junk' | 'counter';
export interface CardIcon { kind: IconKind; value: number; times: number; boosted: boolean }
export type TargetKind = 'none' | 'part' | 'ally' | 'any_pilot' | 'part_and_ally';
export interface CardView {
  /** index into the catalog's card list */
  card: number; id: string; name: string; cost: number; card_type: 'attack' | 'skill' | 'power';
  tag: string | null; target: TargetKind; retain: boolean; exhaust: boolean; junk: boolean; icons: CardIcon[];
}
export interface HandCardView extends CardView { instance: number; playable: boolean; flicked: boolean; upgraded: boolean }
export interface DeckCardView extends CardView { deck_index: number; can_upgrade_damage: boolean; can_upgrade_shield: boolean; upgraded: boolean }
export type HangarChoice =
  | { type: 'repair_hull' }
  | { type: 'upgrade_card'; deck_index: number; mode: 'damage' | 'shield' }
  | { type: 'draft_bonus_card'; choice: number };
export interface HangarView {
  offers: CardView[]; choice: HangarChoice | null; deck: DeckCardView[]; evolved: boolean;
  available_evolutions: string[]; attachable_trophies: string[]; repair_amount: number;
}
export interface PilotStateView {
  pilot: number; name: string; station: string | null; energy: number; hand: HandCardView[];
  draw_count: number; discard_count: number; exhaust_count: number;
  ready: boolean; sync_switch: boolean; jammed: boolean;
  draft_offers: CardView[]; draft_picked: number | null; relic_vote: number | null;
  hangar: HangarView | null; shared: TvStateView;
}

export interface CinematicCue {
  vfx: 'slash_arc' | 'missile_salvo' | 'railgun_beam' | 'shield_dome' | 'cryo_vent' | 'emp_ring' | 'shockwave' | 'tether_flick' | 'sync_beam';
  camera_preset: 'orbit_slow' | 'low_angle_hero' | 'target_part_zoom' | 'over_shoulder' | 'climax_wide';
  hitstop_ms: number; camera_shake: number; time_scale_burst: number;
}
/** Every engine event: `type` plus that event's own fields (see `EventKind` in kaiju-engine/src/event.rs). */
export interface GameEvent { type: string; cue?: CinematicCue; [field: string]: any }

export interface TimerView { remaining_ms: number | null; total_ms: number; paused: boolean; /** First turn of a wave: the clock is frozen until the TV sends `wave_ready`. */ holding?: boolean; climax?: { beats: number; budget_ms: number } | null }
export interface UpdateFrame<V> { type: 'update'; room: string; seq: number; events: GameEvent[]; view: V; timer: TimerView; connected: boolean[] }

/** Messages a client may send over `/ws`. The server fills in the pilot id from the session. */
export type ClientMsg =
  | { type: 'claim_station'; station: string }
  | { type: 'update_appearance'; patch: AppearancePatch }
  | { type: 'load_preset'; id: string }
  | { type: 'start_run' }
  | { type: 'play_card'; card_instance_id: number; target_part_id?: number | null; target_pilot_id?: number | null; extra_card_instance_id?: number | null }
  | { type: 'end_turn_ready' }
  | { type: 'trigger_sync' }
  | { type: 'draft_pick'; choice: number }
  | { type: 'relic_vote'; choice: number }
  | { type: 'hangar_choice'; choice: HangarChoice }
  | { type: 'apply_evolution'; tier_id: string }
  | { type: 'attach_trophy'; graft_id: string }
  | { type: 'leave' }
  | { type: 'kick'; pilot_id: number }
  | { type: 'pause_timer' } | { type: 'resume_timer' } | { type: 'force_advance' } | { type: 'ping' }
  /** TV only: the climax choreography for `turn` (the view's `total_turns`) has finished. */
  | { type: 'climax_complete'; turn: number }
  /** TV only: wave `wave`'s models are loaded and compiled; the server may start the turn clock. */
  | { type: 'wave_ready'; wave: number }
  /** Pilot only, ephemeral: the Kaiju part this pilot is aiming a card at right now (null = none). */
  | { type: 'target_hover'; part_id: number | null };

/** Ephemeral relay to TVs (not part of the update stream, never replayed). */
export interface HoverFrame { type: 'hover'; pilot_id: number; part_id: number | null }

// ---- `/api/content`: the raw content/*.json files plus the Sculta manifest ----
export interface CardDef { id: string; name: string; station: string | null; category: string; card_type: string; cost: number; tag: string | null; keywords: string[]; target: TargetKind; vfx: string; effects: any[]; text: string }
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
export interface Catalog {
  balance: any;
  cards: { cards: CardDef[] };
  stations: { stations: { id: string; name: string; role: string; weapon_socket: string; icon: string }[] };
  relics: { relics: { id: string; name: string; asset_id: string; trigger: string; text: string }[] };
  kaijus: { waves: any[] };
  cosmetics: Cosmetics;
  manifest: { model_root?: string; assets: ManifestAsset[] };
}

export async function fetchCatalog(): Promise<Catalog> {
  const r = await fetch('/api/content');
  if (!r.ok) throw new Error(`content failed to load (${r.status})`);
  return r.json();
}
