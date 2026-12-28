// Screenshots the phone cockpit (/play) in every phase against canned frames: no server, no game.
// The real page is served by an in-process Vite dev server; its WebSocket and /api calls are mocked
// in the page. Usage (from web/):  node scripts/play-sandbox/shoot.mjs [outDir] [scene ...]
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import preact from '@preact/preset-vite';
import { createServer } from 'vite';
import { launch } from '../lib/browser.mjs';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const out = process.argv[2] || '/tmp/kaiju-play-shots';
const only = process.argv.slice(3);
mkdirSync(out, { recursive: true });
const json = (f) => JSON.parse(readFileSync(resolve(web, '../content', f), 'utf8'));
const content = { balance: json('balance.json'), cards: json('cards.json'), stations: json('stations.json'), relics: json('relics.json'), kaijus: json('kaijus.json'), cosmetics: json('cosmetics.json'), manifest: { assets: [] } };
const defs = content.cards.cards;

// ---- canned views ---------------------------------------------------------------------------
const ic = (kind, value = 0, times = 1, boosted = false) => ({ kind, value, times, boosted });
let inst = 100;
function card(id, icons, extra = {}) {
  const i = defs.findIndex((d) => d.id === id);
  const d = defs[i];
  return { card: i, id, name: d.name, cost: d.cost, card_type: d.card_type, tag: d.tag, target: d.target, retain: d.keywords.includes('retain'), exhaust: d.keywords.includes('exhaust'), junk: d.category === 'junk', icons, instance: inst++, playable: !d.keywords.includes('unplayable'), flicked: false, upgraded: false, ...extra };
}
const pilots = [
  { id: 0, name: 'ACE-1', station: 'blade_arm', energy: 3, hand_count: 5, ready: false, sync_switch: false, cards_played: 1, chosen: false },
  { id: 1, name: 'VALKYRIE', station: 'aegis', energy: 2, hand_count: 4, ready: true, sync_switch: false, cards_played: 2, chosen: true },
  { id: 2, name: 'ACE-3', station: 'bridge', energy: 3, hand_count: 5, ready: false, sync_switch: true, cards_played: 0, chosen: false },
];
const part = (index, name, hp, max_hp, extra = {}) => ({ index, id: `p${index}`, name, socket: '', asset_id: '', hp, max_hp, broken: hp <= 0, salvage: false, lock_on: 0, stagger: 0, toppled: false, marked: false, intent: null, next_intent: null, ...extra });
const intent = (damage, extra = {}) => ({ name: 'Bite', damage, base_damage: damage, pierce: false, charge: false, jam_targets: [], jam_cancelled: false, mech_heat: 0, guard_core: 0, evaded: false, ...extra });
const kaiju = {
  wave: 1, id: 'ironback', name: 'IRONBACK', class: '', asset_id: '', arena_id: '', arena_asset_id: '', weather: '', core_hp: 65, core_max: 69, phase2: true,
  parts: [
    part(0, 'Serrated Jaws', 24, 28, { intent: intent(5, { pierce: true }), lock_on: 2 }),
    part(1, 'Whip Tail', 9, 24, { intent: intent(4, { jam_targets: [0] }), salvage: true, stagger: 1, marked: true }),
    part(2, 'Dorsal Spikes', 0, 20),
    part(3, 'Siege Claw', 18, 18, { intent: intent(0, { charge: true }), toppled: true }),
  ],
};
const appearance = { name: 'TITAN-01', chassis_id: 'mecha_kaiju', head_crest: 'horned_crown', dorsal_mount: 'twin_rail_pods', color_palette: { primary_tint: 'gunmetal', secondary_tint: 'crimson', glow: 'atomic_blue', finish: 'metallic' }, station_weapons: {}, visual_attachments: [], unlocked_trophies: [], evolution_tiers: [] };
const shared = (phase, extra = {}) => ({
  phase, player_count: 3, wave: 1, wave_turn: 2, total_turns: 6, hull: 27, max_hull: 36, shield: 6, incoming_total: 9, perfect_block_ready: false, heat: 3, redline_threshold: 6, in_redline: false,
  sync: 60, sync_ready: false, sync_cascade: false, appearance, kaiju, pilots,
  stations: content.stations.stations.map((s, i) => ({ id: s.id, name: s.name, role: s.role, claimed_by: i === 0 ? 0 : i === 2 ? 1 : null })),
  relics: [], relic_offers: content.relics.relics.slice(0, 3).map((r, i) => ({ index: i, id: r.id, name: r.name, text: r.text, asset_id: r.asset_id, votes: i === 1 ? 2 : 0 })), core_target_id: 255, ...extra,
});
const view = (phase, extra = {}, sh = {}) => ({ pilot: 0, name: 'ACE-1', station: 'blade_arm', energy: 3, hand: [], draw_count: 3, discard_count: 1, exhaust_count: 0, ready: false, sync_switch: false, jammed: false, draft_offers: [], draft_picked: null, relic_vote: null, hangar: null, shared: shared(phase, sh), ...extra });
const frame = (v, timer = { remaining_ms: 17400, total_ms: 25000, paused: true }) => ({ type: 'update', room: 'TEST', seq: 1, events: [], view: v, timer, connected: [true, true, true] });

const hand5 = () => [
  card('joint_cleave', [ic('damage', 4)]),
  card('guard_parry', [ic('shield', 2), ic('damage', 2)]),
  card('vent_heat', [ic('heat', -2), ic('draw', 1)]),
  card('guillotine_drop', [ic('damage', 8), ic('energy', 2), ic('heat', -2)]),
  card('arc_flick_slash', [ic('damage', 4), ic('heat', 1), ic('flick')]),
];
const handJunk = () => [
  card('thermal_edge', [ic('damage', 7, 1, true)], { upgraded: true }),
  card('overheat', []),
  card('station_jam', []),
  card('feedback_static', []),
  card('spark', [ic('damage', 2)], { flicked: true }),
  card('override_cell', [ic('energy', 1), ic('heat', 1)], { flicked: true }),
  card('railgun_capacitor', [ic('damage', 8), ic('heat', 1)]),
];
const handWide = () => [
  card('sync_cascade', [ic('sync', 35)]),
  card('thermal_dynamo', [ic('power'), ic('shield', 2)]),
  card('vibrablade_flurry', [ic('damage', 2, 3)]),
  card('searing_riposte', [ic('shield', 3), ic('counter', 6)]),
  card('orbital_barrage', [ic('damage_all', 3), ic('heat', 2)]),
  card('emp_pulse', [ic('stagger', 2), ic('topple')]),
  card('comms_relay', [ic('flick')]),
  card('firewall_intercept', [ic('firewall'), ic('shield', 1)]),
  card('aegis_dome', [ic('shield', 9), ic('anti_pierce'), ic('heat', 1)]),
];
const offers = () => [card('meltdown_cleaver', [ic('damage', 7, 1, true), ic('heat', -3)]), card('searing_riposte', [ic('shield', 3), ic('counter', 6)]), card('severance_protocol', [ic('mark', 2)])];
const deckRow = (id, icons, i, d, s) => ({ ...card(id, icons), deck_index: i, can_upgrade_damage: d, can_upgrade_shield: s, upgraded: i === 1 });

// scene -> { frame, act?: in-page steps after load, room? }
const SCENES = {
  join: { noSeat: true },
  lobby: { frame: frame(view('lobby', {}, { kaiju: null }), { remaining_ms: null, total_ms: 0, paused: false }) },
  'lobby-colors': { frame: frame(view('lobby', {}, { kaiju: null }), { remaining_ms: null, total_ms: 0, paused: false }), act: `[...document.querySelectorAll('.tabs button')].find((b) => b.textContent.includes('Colors/Glow')).click()` },
  combat: { frame: frame(view('combat_turn', { hand: hand5() })) },
  'combat-selected': { frame: frame(view('combat_turn', { hand: hand5() })), act: `document.querySelectorAll('[data-card]')[3].click()` },
  'combat-junk': { frame: frame(view('combat_turn', { hand: handJunk(), jammed: false }, { in_redline: true, heat: 7 })) },
  'combat-wide': { frame: frame(view('combat_turn', { hand: handWide(), energy: 5 }, { perfect_block_ready: true, shield: 9 })) },
  'combat-pick': { frame: frame(view('combat_turn', { hand: hand5() })), act: `document.querySelectorAll('[data-card]')[4].click(); await new Promise((r) => setTimeout(r, 80)); document.querySelector('[data-part="0"]').click()` },
  sync: { frame: frame(view('combat_turn', { hand: hand5() }, { sync: 100, sync_ready: true })) },
  draft: { frame: frame(view('card_draft', { draft_offers: offers(), draft_picked: 1 }), { remaining_ms: 31000, total_ms: 45000, paused: true }) },
  relic: { frame: frame(view('relic_vote', { relic_vote: 1 }), { remaining_ms: 21000, total_ms: 30000, paused: true }) },
  hangar: { frame: frame(view('hangar', { hangar: { offers: offers(), choice: { type: 'repair_hull' }, deck: [deckRow('plasma_slash', [ic('damage', 3)], 0, true, false), deckRow('guard_parry', [ic('shield', 2)], 1, true, true), deckRow('emergency_bulkhead', [ic('shield', 3)], 2, false, true)], evolved: false, available_evolutions: ['battle_scarred'], attachable_trophies: ['razormaw_jaw_pauldron'], repair_amount: 4 } }), { remaining_ms: 61000, total_ms: 90000, paused: true }) },
  'hangar-upgrade': { from: 'hangar', act: `[...document.querySelectorAll('.tabs button')].find((b) => b.textContent.includes('Upgrade')).click()` },
  'hangar-bonus': { from: 'hangar', act: `[...document.querySelectorAll('.tabs button')].find((b) => b.textContent.includes('Bonus card')).click()` },
  victory: { frame: frame(view('victory')) },
  icons: { url: '/scripts/play-sandbox/icons.html', full: true },
};
for (const s of Object.values(SCENES)) if (s.from) s.frame = SCENES[s.from].frame;

function mockInPage(content, frame, noSeat) {
  if (!noSeat) sessionStorage.setItem('kaiju-token-TEST', 'sandbox');
  const realFetch = window.fetch.bind(window);
  window.fetch = async (u, o) => {
    const url = String(u);
    if (url.includes('/api/content')) return new Response(JSON.stringify(content), { headers: { 'content-type': 'application/json' } });
    if (url.includes('/api/presets')) return new Response(JSON.stringify({ presets: [{ id: 'a', name: 'CRIMSON KING' }] }), { headers: { 'content-type': 'application/json' } });
    return realFetch(u, o);
  };
  window.__out = [];
  class FakeSocket {
    constructor() {
      this.readyState = 0;
      setTimeout(() => {
        this.readyState = 1;
        this.onmessage?.({ data: JSON.stringify({ type: 'welcome', token: 'sandbox' }) });
        if (frame) this.onmessage?.({ data: JSON.stringify(frame) });
        window.__push = (f) => this.onmessage?.({ data: JSON.stringify(f) });
      }, 20);
    }
    send(d) { window.__out.push(d); }
    close() {}
  }
  const Real = window.WebSocket;
  window.WebSocket = new Proxy(Real, { construct: (T, args) => (String(args[0]).includes('/ws?') ? new FakeSocket() : new T(...args)) });
}

const server = await createServer({ configFile: false, root: web, plugins: [preact()], cacheDir: '/tmp/kaiju-play-sandbox-vite', logLevel: 'warn', server: { port: 5207, strictPort: false, host: '127.0.0.1' } });
await server.listen();
const base = `http://127.0.0.1:${server.config.server.port}`;
const browser = await launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let problems = 0;
process.on('uncaughtException', async (e) => { console.error(e); await browser.close().catch(() => {}); process.exit(1); });
process.on('unhandledRejection', async (e) => { console.error(e); await browser.close().catch(() => {}); process.exit(1); });
const SIZE = (process.env.PLAY_SIZE || '390x844').split('x').map(Number);

for (const [name, sc] of Object.entries(SCENES)) {
  if (only.length && !only.includes(name)) continue;
  const page = await browser.newPage();
  page.on('pageerror', (e) => { problems++; console.log(`  [pageerror] ${name}: ${e.message}`); });
  page.on('console', (m) => { if (m.type() === 'error') { problems++; console.log(`  [console] ${name}: ${m.text()}`); } });
  await page.setViewport({ width: SIZE[0], height: SIZE[1], isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  if (!sc.url) await page.evaluateOnNewDocument(mockInPage, content, sc.frame ?? null, !!sc.noSeat);
  await page.goto(base + (sc.url ?? '/play.html?room=TEST'), { waitUntil: 'networkidle0' });
  await page.evaluate(async () => { await Promise.all(['400 20px Bangers', '700 20px "Chakra Petch"', 'italic 700 20px "Chakra Petch"', '600 20px "Chakra Petch"'].map((f) => document.fonts.load(f))); await document.fonts.ready; });
  await sleep(250);
  if (sc.act) await page.evaluate(`(async () => { ${sc.act} })()`);
  await sleep(sc.act ? 1100 : 300);
  // Layout rule: nothing may stick out of the viewport sideways or make the page scroll horizontally.
  const wide = await page.evaluate(() => [...document.querySelectorAll('.root *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1) && !e.closest('.syncwrap') && !e.closest('[data-drag]'); }).slice(0, 4).map((e) => `${e.tagName.toLowerCase()}.${e.className}`));
  if (wide.length) { problems++; console.log(`  [overflow] ${name}: ${wide.join(', ')}`); }
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: !!sc.full });
  console.log(`shot ${name}`);
  await page.close();
}
await browser.close();
await server.close();
console.log(problems ? `${problems} problem(s)` : `OK — screenshots in ${out}`);
process.exit(problems ? 1 : 0);
