// Wire types shared by the TV and the phone cockpit. They mirror `kaiju-engine::view` /
// `kaiju-engine::event` and the frames produced by `kaiju-server`.

export type Phase = 'lobby' | 'briefing' | 'combat_turn' | 'turn_climax' | 'chest_cannon' | 'wave_outro' | 'card_draft' | 'relic_vote' | 'victory' | 'defeat';
export type Symbol = 'strike' | 'shield' | 'charge' | 'thrust' | 'wild';
export type BucketKind = 'danger' | 'part' | 'core';
/** What filled a slot. */
export type Via = 'card' | 'special' | 'relic';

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
/** Something to fill with icons: a red danger, a gold part, or the exposed core. */
export interface BucketView {
  id: number; kind: BucketKind; part: number | null; name: string; cleared: boolean;
  filled: number; total: number; stages: StageView[];
}
export interface PartView {
  index: number; id: string; name: string; socket: string; asset_id: string;
  active: boolean; broken: boolean; salvage: boolean;
}
export interface KaijuView {
  wave: number; id: string; /** which existing model set this wave wears */ rig: string; name: string; class: string; asset_id: string;
  scale: number; albedo_tint: string; emissive_color: string; emissive_boost: number;
  arena_id: string; arena_asset_id: string; weather: string; lighting: string;
  phase2: boolean; core_exposed: boolean; dead: boolean; parts: PartView[];
}
export interface PilotPublic {
  id: number; name: string; station: string | null; cards_left: number;
  special_charge: number; special_max: number; special_ready: boolean; can_reload: boolean; chosen: boolean;
}
export interface StationView { id: string; name: string; role: string; claimed_by: number | null }
export interface RelicView { index: number; id: string; name: string; text: string; asset_id: string; /** pilot ids */ voters: number[] }

export interface TvStateView {
  phase: Phase; player_count: number; briefing_enabled: boolean;
  /** 0-based */ wave: number; /** 1-based */ wave_index: number; total_waves: number;
  wave_turn: number; total_turns: number;
  hull_plates: number; max_plates: number;
  wave_clock_max_sec: number; dual_dangers: boolean;
  active_buckets: BucketView[];
  appearance: TitanAppearance; kaiju: KaijuView | null;
  pilots: PilotPublic[]; stations: StationView[];
  /** owned relic ids */
  relics: string[];
  relic_offers: RelicView[];
}

export interface CardView {
  /** index into the catalog's card list */
  card: number; id: string; name: string; symbols: Symbol[]; reload: number; charge: number;
}
export interface HandCardView extends CardView { instance: number; /** bucket ids with a free matching slot */ targets: number[] }
export interface SpecialView { kind: string; name: string; label: string; charge: number; max: number; ready: boolean; usable: boolean }
export interface PilotStateView {
  pilot: number; name: string; station: string | null; hand: HandCardView[]; cards_left: number;
  special: SpecialView | null; out_of_cards: boolean; can_reload: boolean;
  draft_offers: CardView[]; draft_picked: number | null; relic_vote: number | null;
  shared: TvStateView;
}

/** One slot filled by a card, special or relic. */
export interface Fill { bucket: number; kind: BucketKind; part: number | null; stage: number; slot: number; symbol: Symbol; spilled: boolean }
/** Every engine event: `type` plus that event's own fields (see `EventKind` in kaiju-engine/src/event.rs). */
export interface GameEvent { type: string; [field: string]: any }

export interface TimerView {
  remaining_ms: number | null; total_ms: number; paused: boolean;
  /** First turn of a wave: the clock is frozen until the TV sends `wave_ready`. */ holding?: boolean;
  /** The turn ended early because every bucket is full. */ snap?: boolean;
  /** A just-in-time lesson is on the TV: the clock is frozen. */ teaching?: boolean;
  climax?: { beats: number; budget_ms: number } | null;
  /** Briefing: how long each slide stays up, in order. */ slides?: number[];
}
/** Who has a thumb on the Chest Cannon, and whether everyone has. */
export interface CannonView { pilots: boolean[]; firing: boolean }
export interface UpdateFrame<V> { type: 'update'; room: string; seq: number; events: GameEvent[]; view: V; timer: TimerView; connected: boolean[]; cannon?: CannonView }

/** Messages a client may send over `/ws`. The server fills in the pilot id from the session. */
export type ClientMsg =
  | { type: 'claim_station'; station: string }
  | { type: 'update_appearance'; patch: AppearancePatch }
  | { type: 'load_preset'; id: string }
  | { type: 'set_briefing'; enabled: boolean }
  | { type: 'start_run' }
  | { type: 'skip_briefing' }
  | { type: 'play_card'; card_instance_id: number; target_bucket_id: number }
  | { type: 'use_special' }
  | { type: 'emergency_reload' }
  /** The Chest Cannon fires once every connected pilot has held for `cannon_hold_ms`. */
  | { type: 'cannon_hold'; holding: boolean }
  | { type: 'draft_pick'; choice: number }
  | { type: 'relic_vote'; choice: number }
  | { type: 'rematch' }
  | { type: 'leave' }
  | { type: 'kick'; pilot_id: number }
  | { type: 'pause_timer' } | { type: 'resume_timer' } | { type: 'force_advance' } | { type: 'ping' }
  /** TV only: the climax choreography for `turn` (the view's `total_turns`) has finished. */
  | { type: 'climax_complete'; turn: number }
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
  arena_id: string; arena_asset_id: string; weather: string; lighting: string; parts: any[]; [k: string]: any;
}
export interface Catalog {
  balance: any;
  cards: { cards: CardDef[] };
  stations: { stations: { id: string; name: string; role: string; weapon_socket: string; icon: string; signature: Symbol; special: string; special_name: string; special_label: string }[] };
  relics: { relics: { id: string; name: string; asset_id: string; text: string }[] };
  waves: WaveDef[];
  cosmetics: Cosmetics;
  manifest: { model_root?: string; assets: ManifestAsset[] };
}

export async function fetchCatalog(): Promise<Catalog> {
  const r = await fetch('/api/content');
  if (!r.ok) throw new Error(`content failed to load (${r.status})`);
  return r.json();
}
