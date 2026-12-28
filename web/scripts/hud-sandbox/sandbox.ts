// HUD sandbox: mounts the real `Hud` over a flat backdrop and drives it with mock `TvStateView`s.
// Run `node scripts/hud-sandbox/shoot.mjs` from web/ to screenshot every scene.
import '../../src/tv/tv.css';
import { Hud, type PartAnchor } from '../../src/tv/hud';
import type { Catalog, IntentView, PartView, Phase, PilotPublic, TvStateView } from '../../src/shared/protocol';
import balance from '../../../content/balance.json';
import cards from '../../../content/cards.json';
import stations from '../../../content/stations.json';
import relics from '../../../content/relics.json';
import kaijus from '../../../content/kaijus.json';
import cosmetics from '../../../content/cosmetics.json';

const catalog = { balance, cards, stations, relics, kaijus, cosmetics, manifest: { assets: [] } } as unknown as Catalog;
const root = document.getElementById('app')!;
const log: string[] = [];
const hud = new Hud(root, catalog, 'KJ7Q', { start: () => log.push('start'), pause: () => log.push('pause'), mute: () => log.push('mute'), skip: () => log.push('skip') });
hud.setJoinUrl('http://192.168.1.42:8080/play?room=KJ7Q');
hud.setSoundHint(true);

const NAMES = ['NOVA', 'VEK', 'TANK', 'WREN', 'BOLT', 'JETT'];
const ST = stations.stations.map((s) => s.id);
const intent = (name: string, damage: number, extra: Partial<IntentView> = {}): IntentView => ({ name, damage, base_damage: damage, pierce: false, charge: false, jam_targets: [], jam_cancelled: false, mech_heat: 0, guard_core: 0, evaded: false, ...extra });
const part = (index: number, name: string, hp: number, max_hp: number, extra: Partial<PartView> = {}): PartView => ({ index, id: name.toLowerCase(), name, socket: '', asset_id: '', hp, max_hp, broken: false, salvage: false, lock_on: 0, stagger: 0, toppled: false, marked: false, intent: null, next_intent: null, ...extra });
const pilots = (n: number, f: (i: number) => Partial<PilotPublic> = () => ({})): PilotPublic[] =>
  Array.from({ length: n }, (_, i) => ({ id: i, name: NAMES[i], station: ST[i], energy: 3, hand_count: 5, ready: false, sync_switch: false, cards_played: 0, chosen: false, ...f(i) }));

function view(phase: Phase, n = 6, over: Partial<TvStateView> = {}): TvStateView {
  return {
    phase, player_count: n, wave: 0, wave_turn: 2, total_turns: 2, hull: 84, max_hull: 100, shield: 12, incoming_total: 18, perfect_block_ready: false,
    heat: 3, redline_threshold: 6, in_redline: false, sync: 45, sync_ready: false, sync_cascade: false,
    appearance: { name: 'TITAN-01', chassis_id: 'c', head_crest: 'h', dorsal_mount: 'd', color_palette: { primary_tint: '', secondary_tint: '', glow: '', finish: '' }, station_weapons: {}, visual_attachments: [], unlocked_trophies: [], evolution_tiers: [] },
    kaiju: null, pilots: pilots(n), stations: stations.stations.map((s, i) => ({ id: s.id, name: s.name, role: s.role, claimed_by: i < n ? i : null })),
    relics: [], relic_offers: [], core_target_id: 99, ...over,
  };
}
const kaiju = (parts: PartView[], over = {}) => ({ wave: 0, id: 'razormaw', name: 'RAZORMAW', class: 'Scout Kaiju', asset_id: '', arena_id: '', arena_asset_id: '', weather: 'rain', core_hp: 27, core_max: 34, phase2: false, parts, ...over });
const fourParts = (): PartView[] => [
  part(0, 'Leviathan Maw', 14, 30, { intent: intent('Jamming Bite', 9, { jam_targets: [1], pierce: true }), lock_on: 2 }),
  part(1, 'Plasma Crown', 20, 20, { intent: intent('Charge', 0, { charge: true }), next_intent: 'Sweeping Strike', salvage: true }),
  part(2, 'Disruptor Tentacle', 6, 18, { intent: intent('Tail Lash', 5, { mech_heat: 2 }), toppled: true, marked: true }),
  part(3, 'Shield Carapace', 0, 16, { broken: true }),
];
const anchors = (): PartAnchor[] => {
  const w = root.clientWidth, h = root.clientHeight;
  return [
    { index: 0, x: w * 0.62, y: h * 0.3, visible: true },
    { index: 1, x: w * 0.7, y: h * 0.24, visible: true },
    { index: 2, x: w * 0.76, y: h * 0.62, visible: true },
    { index: 3, x: w * 0.66, y: h * 0.5, visible: true },
  ];
};

let current: { v: TvStateView; ms: number | null; paused: boolean; connected: boolean[]; anchors?: PartAnchor[] } | null = null;
function show(v: TvStateView, ms: number | null, opts: { paused?: boolean; connected?: boolean[]; anchors?: PartAnchor[] } = {}) {
  document.body.classList.toggle('bay-bg', !(v.phase === 'combat_turn' || v.phase === 'turn_climax'));
  current = { v, ms, paused: !!opts.paused, connected: opts.connected ?? v.pilots.map(() => true), anchors: opts.anchors };
  hud.update(v, ms, current.paused, current.connected);
  if (opts.anchors) hud.placeParts(opts.anchors);
}
// Re-place leader lines every frame like main.ts does.
const tick = () => {
  if (current) {
    hud.update(current.v, current.ms, current.paused, current.connected);
    if (current.anchors) hud.placeParts(current.anchors);
  }
  requestAnimationFrame(tick);
};
requestAnimationFrame(tick);

const feedDemo = () => {
  hud.feed('<b>NOVA</b> ▸ <i>Plasma Slash</i>');
  hud.feed('<b>Leviathan Maw</b> ⚔ 9 PIERCE', 'enemy');
  hud.feed('<b>VEK</b> BROKE <i>Shield Carapace</i> — 7 dmg cancelled · SALVAGE and a very long tail that must not wrap', 'gold');
  hud.feed('<b>WREN</b> armed the Sync switch', 'sync');
  hud.feed('<b>TANK</b> ▸ <i>Emergency Bulkhead</i> <b style="color:#ff6a4a">REDLINE</b>');
  hud.feed('<b>JETT</b> ↪ flicks <i>Arc Flick Slash</i> to <b>BOLT</b>');
};

const scenes: Record<string, () => void> = {
  combat() {
    const v = view('combat_turn', 6, { kaiju: kaiju(fourParts(), { name: 'KRAKEN-ZERO', class: 'Category-5 Apex', core_hp: 61, core_max: 80 }), wave: 2, relics: ['tungsten_knuckles', 'supercharger_coil', 'auto_cooler_fins'] });
    v.pilots = pilots(6, (i) => ({ ready: i === 1 || i === 4, energy: [3, 0, 2, 5, 1, 8][i], hand_count: [5, 2, 4, 6, 3, 7][i] }));
    show(v, 22400, { anchors: anchors(), connected: [true, true, true, true, true, false] });
    hud.setStaged(3);
    feedDemo();
    hud.popup(root.clientWidth * 0.6, root.clientHeight * 0.55, '14', 'dmg');
    hud.popup(root.clientWidth * 0.7, root.clientHeight * 0.45, 'TOPPLED', 'topple');
  },
  perfect() {
    const v = view('combat_turn', 6, { kaiju: kaiju(fourParts()), shield: 20, incoming_total: 18, perfect_block_ready: true, hull: 52 });
    show(v, 4200, { anchors: anchors() });
    hud.setStaged(1);
    feedDemo();
  },
  redline() {
    const v = view('combat_turn', 4, { kaiju: kaiju(fourParts().slice(0, 2), { phase2: true, core_hp: 12 }), heat: 8, in_redline: true, hull: 22, shield: 4, incoming_total: 23, sync: 80, sync_cascade: true });
    show(v, 9900, { anchors: anchors().slice(0, 2), paused: true });
    hud.setStaged(0);
    hud.flash('#ffffff', 600000);
    feedDemo();
  },
  sync() {
    const v = view('combat_turn', 6, { kaiju: kaiju(fourParts()), sync: 100, sync_ready: true });
    v.pilots = pilots(6, (i) => ({ sync_switch: i < 3, ready: i === 5 }));
    show(v, 15000, { anchors: anchors() });
    hud.setStaged(2);
    hud.title('SYNC READY', 'HOLD TO FIRE', 1800, 'violet'); // must be swallowed: the strip is the only sync surface
    feedDemo();
  },
  stamps() {
    const v = view('turn_climax', 6, { kaiju: kaiju(fourParts()) });
    show(v, null, { anchors: anchors() });
    hud.setStaged(0);
    hud.stamp('IMPACT: PART BREAK!', 'JAW SEVERED! +15 SYNC', 'impact');
    hud.stamp('CRITICAL STRIKE!', '', 'crit');
    hud.stamp('PERFECT PARRY!', '+1 ENERGY', 'parry');
  },
  title() {
    const v = view('turn_climax', 6, { kaiju: kaiju(fourParts()) });
    show(v, null, { anchors: anchors() });
    hud.setStaged(0);
    hud.title('KRAKEN-ZERO', 'WAVE 3 · CATEGORY-5 APEX', 60000, 'red');
    hud.stamp('REDLINE!', 'REACTOR OVER THRESHOLD', 'redline');
  },
  two() {
    const v = view('combat_turn', 2, { kaiju: kaiju(fourParts().slice(0, 2)), shield: 0, incoming_total: 0 });
    show(v, 30000, { anchors: [{ ...anchors()[0] }, { ...anchors()[1], visible: false }] });
    hud.setStaged(0);
    hud.setLoading('LOADING SCULTA ASSETS…');
  },
  lobby() {
    const v = view('lobby', 5);
    v.pilots = pilots(5, (i) => ({ station: i === 3 ? null : ST[i] }));
    hud.setLoading(null);
    show(v, null, { connected: [true, true, false, true, true] });
  },
  lobby_empty() {
    show(view('lobby', 0), null);
  },
  draft() {
    const v = view('card_draft', 6, { relics: ['tungsten_knuckles'] });
    v.pilots = pilots(6, (i) => ({ chosen: i % 2 === 0 }));
    show(v, 41300);
    hud.title('WAVE CLEARED', '4 TURNS', 60000, 'gold');
  },
  vote() {
    const v = view('relic_vote', 6, { relic_offers: relics.relics.slice(0, 3).map((r, i) => ({ index: i, id: r.id, name: r.name, text: r.text, asset_id: r.asset_id, votes: [3, 0, 1][i] })) });
    v.pilots = pilots(6, (i) => ({ chosen: i < 4 }));
    show(v, 18700);
  },
  hangar() {
    const v = view('hangar', 6, { wave: 1, hull: 61, relics: ['tungsten_knuckles', 'neural_link'] });
    v.appearance.evolution_tiers = ['battle_scarred'];
    v.pilots = pilots(6, (i) => ({ ready: i === 0 }));
    show(v, 73500);
  },
  victory() {
    show(view('victory', 6, { wave: 2, total_turns: 14, hull: 37, relics: ['tungsten_knuckles', 'neural_link'] }), null);
  },
  defeat() {
    show(view('defeat', 3, { wave: 1, total_turns: 9, hull: -4 }), null);
  },
};

/** Rects of every visible HUD block, for the automated overlap / clipping check in shoot.mjs. */
function rects() {
  const sel = ['.tl', '.clockbox', '.tr', '.syncstrip.on', '.staged.on', '.part', '.feed', '.relics', '.pilot', '.loading.on', '.controls', '.title.on .card', '.stamp', '.panel.on'];
  const out: { sel: string; x: number; y: number; w: number; h: number }[] = [];
  for (const s of sel)
    for (const e of root.querySelectorAll<HTMLElement>(`.hud ${s}`)) {
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      if (r.width && r.height && cs.visibility !== 'hidden' && cs.display !== 'none') out.push({ sel: s, x: r.left, y: r.top, w: r.width, h: r.height });
    }
  return out;
}

Object.assign(window, { hud, scenes, rects, log, go: (name: string) => scenes[name]() });
const first = new URLSearchParams(location.search).get('scene');
if (first && scenes[first]) document.fonts.ready.then(() => scenes[first]());
