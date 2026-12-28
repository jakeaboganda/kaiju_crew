// Checks the phone's vibration cues against canned event frames (navigator.vibrate is stubbed).
//   node scripts/play-sandbox/haptics-check.mjs      (from web/; needs `npm run build`)
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, serveStatic } from '../lib/browser.mjs';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const json = (f) => JSON.parse(readFileSync(resolve(web, '../content', f), 'utf8'));
const content = { balance: json('balance.json'), cards: json('cards.json'), stations: json('stations.json'), relics: json('relics.json'), kaijus: json('kaijus.json'), cosmetics: json('cosmetics.json'), manifest: { assets: [] } };
const jam = content.cards.cards.findIndex((c) => c.id === 'station_jam');
const pilots = [0, 1].map((id) => ({ id, name: `ACE-${id + 1}`, station: id ? 'aegis' : 'blade_arm', energy: 3, hand_count: 0, ready: false, sync_switch: false, cards_played: 0, chosen: false }));
const view = (phase) => ({
  pilot: 0, name: 'ACE-1', station: 'blade_arm', energy: 3, draw_count: 3, discard_count: 0, exhaust_count: 0, ready: false, sync_switch: false, jammed: false, draft_offers: [], draft_picked: null, relic_vote: null, hangar: null, hand: [],
  shared: { phase, player_count: 2, wave: 0, wave_turn: 1, total_turns: 1, hull: 20, max_hull: 28, shield: 0, incoming_total: 5, perfect_block_ready: false, heat: 0, redline_threshold: 6, in_redline: false, sync: 0, sync_ready: false, sync_cascade: false,
    appearance: { name: 'T', chassis_id: 'mecha_kaiju', head_crest: '', dorsal_mount: '', color_palette: { primary_tint: '', secondary_tint: '', glow: '', finish: '' }, station_weapons: {}, visual_attachments: [], unlocked_trophies: [], evolution_tiers: [] },
    kaiju: null, pilots, stations: [], relics: [], relic_offers: [], core_target_id: 255 },
});
let seq = 0;
const frame = (phase, events, climax) => ({ type: 'update', room: 'TEST', seq: ++seq, events, view: view(phase), timer: { remaining_ms: 20000, total_ms: 25000, paused: true, climax: climax ?? null }, connected: [true, true] });

function mockInPage(content, first) {
  sessionStorage.setItem('kaiju-token-TEST', 'sandbox');
  window.__vib = [];
  navigator.vibrate = (p) => { window.__vib.push({ t: performance.now(), p }); return true; };
  const realFetch = window.fetch.bind(window);
  window.fetch = async (u, o) => (String(u).includes('/api/content') ? new Response(JSON.stringify(content), { headers: { 'content-type': 'application/json' } }) : realFetch(u, o));
  const Real = window.WebSocket;
  window.WebSocket = new Proxy(Real, {
    construct(T, args) {
      if (!String(args[0]).includes('/ws?')) return new T(...args);
      const ws = { readyState: 1, close() {}, send() {} };
      setTimeout(() => { ws.onmessage?.({ data: JSON.stringify({ type: 'welcome', token: 'sandbox' }) }); ws.onmessage?.({ data: JSON.stringify(first) }); window.__push = (f) => ws.onmessage?.({ data: JSON.stringify(f) }); }, 20);
      return ws;
    },
  });
}

const { server, port } = await serveStatic(resolve(web, 'dist'));
const browser = await launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
await page.evaluateOnNewDocument(mockInPage, content, frame('combat_turn', [{ type: 'turn_started', turn: 1, wave_turn: 1 }]));
await page.goto(`http://127.0.0.1:${port}/play.html?room=TEST`, { waitUntil: 'networkidle0' });
await page.waitForSelector('[data-screen="combat"]');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what, extra = '') => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ` ${extra}`}`); if (!ok) failed++; };
/** Pushes a frame, waits, and returns the vibrations it caused as [ms after the push, pattern]. */
const run = async (f, waitMs = 150) => {
  const t0 = await page.evaluate((f) => { window.__vib.length = 0; const t = performance.now(); window.__push(f); return t; }, f);
  await sleep(waitMs);
  return (await page.evaluate(() => window.__vib)).map((v) => [Math.round(v.t - t0), JSON.stringify(v.p)]);
};
const P = { receive: '[30,60,30]', jam: '[80,40,80,40,120]', sync: '[40,60,40,60,200]', brk: '[110,40,110,40,110,40,240]', hull: '[160,50,160,50,260]' };

let v = await run(frame('combat_turn', [{ type: 'card_flicked', from: 1, to: 0, card: 5, token: true }]));
check(v.length === 1 && v[0][1] === P.receive, 'flicked token received → double pulse', JSON.stringify(v));
v = await run(frame('combat_turn', [{ type: 'energy_changed', pilot: 0, energy: 4, delta: 1, from: 1 }]));
check(v.length === 1 && v[0][1] === P.receive, 'energy from a teammate → double pulse', JSON.stringify(v));
v = await run(frame('combat_turn', [{ type: 'energy_changed', pilot: 0, energy: 4, delta: 1, from: null }, { type: 'card_flicked', from: 0, to: 1, card: 5, token: true }]));
check(v.length === 0, 'own energy gain / outgoing flick → silent', JSON.stringify(v));
v = await run(frame('combat_turn', [{ type: 'sync_ready' }]));
check(v.length === 1 && v[0][1] === P.sync, 'sync ready → short pattern', JSON.stringify(v));
v = await run(frame('combat_turn', [{ type: 'junk_added', pilot: 0, card: jam }, { type: 'sync_ready' }]));
check(v.length === 1 && v[0][1] === P.jam, 'one cue per frame, strongest wins (jam over sync)', JSON.stringify(v));

// A card breaks part 1 mid-turn: nothing yet (the TV stages it), then the climax replays it.
v = await run(frame('combat_turn', [{ type: 'card_played', pilot: 1, card: 9, instance: 3 }, { type: 'damage_dealt', pilot: 1, part: 0, amount: 4 }, { type: 'damage_dealt', pilot: 1, part: 1, amount: 9 }, { type: 'part_broken', part: 1, by: 1 }]));
check(v.length === 0, 'mid-turn part break is held for the climax', JSON.stringify(v));
v = await run(frame('turn_climax', [{ type: 'turn_resolving', turn: 1 }, { type: 'enemy_attack', part: 0, damage: 5, blocked: 2, hull_damage: 3 }, { type: 'hull_changed', hull: 17, delta: -3 }, { type: 'phase_changed', phase: 'turn_climax' }], { beats: 3, budget_ms: 6800 }), 3600);
// setup 380 → strike on part 0 (450) → strike on part 1 at 830, contact +204 → counter after its 450 + 1100 hold
const near = (got, want) => Math.abs(got - want) < 90;
check(v.length === 2 && v[0][1] === P.brk && near(v[0][0], 1034) && v[1][1] === P.hull && near(v[1][0], 2584), 'climax: part-break rumble at ~1.03 s, hull-hit rumble at ~2.58 s', JSON.stringify(v));
v = await run(frame('turn_climax', [{ type: 'turn_resolving', turn: 2 }, { type: 'enemy_attack', part: 0, damage: 5, blocked: 5, hull_damage: 0 }, { type: 'perfect_block', shield_before: 5, incoming: 5 }], { beats: 1, budget_ms: 3500 }), 1900);
check(v.length === 0, 'fully blocked counter-strike → no rumble', JSON.stringify(v));
check(errors.length === 0, 'no console errors', errors.join(' | '));

await browser.close();
server.close();
console.log(failed ? `HAPTICS CHECK FAILED (${failed})` : 'HAPTICS CHECK PASSED');
process.exit(failed ? 1 : 0);
