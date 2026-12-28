// Checks the phone's `target_hover` pings against a mocked socket, with the capture harness's
// `window.__sent` log installed exactly as scripts/lib/capture.mjs does it.
//   node scripts/play-sandbox/hover-check.mjs      (from web/; needs `npm run build`)
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, serveStatic } from '../lib/browser.mjs';
import { dilate } from '../lib/capture.mjs';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const json = (f) => JSON.parse(readFileSync(resolve(web, '../content', f), 'utf8'));
const content = { balance: json('balance.json'), cards: json('cards.json'), stations: json('stations.json'), relics: json('relics.json'), kaijus: json('kaijus.json'), cosmetics: json('cosmetics.json'), manifest: { assets: [] } };
const defs = content.cards.cards;
const card = (id, instance, icons) => { const i = defs.findIndex((d) => d.id === id); const d = defs[i]; return { card: i, id, name: d.name, cost: d.cost, card_type: d.card_type, tag: d.tag, target: d.target, retain: false, exhaust: false, junk: false, icons, instance, playable: true, flicked: false, upgraded: false }; };
const part = (index, name, hp) => ({ index, id: `p${index}`, name, socket: '', asset_id: '', hp, max_hp: 20, broken: hp <= 0, salvage: false, lock_on: 0, stagger: 0, toppled: false, marked: false, intent: null, next_intent: null });
const pilots = [0, 1].map((id) => ({ id, name: `ACE-${id + 1}`, station: id ? 'aegis' : 'blade_arm', energy: 3, hand_count: 2, ready: false, sync_switch: false, cards_played: 0, chosen: false }));
const view = (phase) => ({
  pilot: 0, name: 'ACE-1', station: 'blade_arm', energy: 3, draw_count: 3, discard_count: 0, exhaust_count: 0, ready: false, sync_switch: false, jammed: false, draft_offers: [], draft_picked: null, relic_vote: null, hangar: null,
  hand: [card('plasma_slash', 1, [{ kind: 'damage', value: 3, times: 1, boosted: false }]), card('vent_heat', 2, [{ kind: 'heat', value: -2, times: 1, boosted: false }])],
  shared: { phase, player_count: 2, wave: 0, wave_turn: 1, total_turns: 1, hull: 20, max_hull: 28, shield: 0, incoming_total: 5, perfect_block_ready: false, heat: 0, redline_threshold: 6, in_redline: false, sync: 0, sync_ready: false, sync_cascade: false,
    appearance: { name: 'T', chassis_id: 'mecha_kaiju', head_crest: '', dorsal_mount: '', color_palette: { primary_tint: '', secondary_tint: '', glow: '', finish: '' }, station_weapons: {}, visual_attachments: [], unlocked_trophies: [], evolution_tiers: [] },
    kaiju: { wave: 0, id: 'k', name: 'RAZORMAW', class: '', asset_id: '', arena_id: '', arena_asset_id: '', weather: '', core_hp: 60, core_max: 60, phase2: false, parts: [part(0, 'Jaws', 20), part(1, 'Tail', 20)] },
    pilots, stations: [], relics: [], relic_offers: [], core_target_id: 255 },
});
const frame = (phase, seq) => ({ type: 'update', room: 'TEST', seq, events: [], view: view(phase), timer: { remaining_ms: 20000, total_ms: 25000, paused: true }, connected: [true, true] });

function mockInPage(content, first) {
  sessionStorage.setItem('kaiju-token-TEST', 'sandbox');
  const realFetch = window.fetch.bind(window);
  window.fetch = async (u, o) => (String(u).includes('/api/content') ? new Response(JSON.stringify(content), { headers: { 'content-type': 'application/json' } }) : realFetch(u, o));
  // A socket that connects nowhere but still runs the capture harness's WebSocket.prototype.send
  // wrapper, so `window.__sent` is filled exactly as it is in a recording.
  window.__wire = [];
  const hooked = WebSocket.prototype.send;
  const Real = window.WebSocket;
  window.WebSocket = new Proxy(Real, {
    construct(T, args) {
      if (!String(args[0]).includes('/ws?')) return new T(...args);
      const ws = {
        readyState: 1,
        close() {},
        send(data) {
          try { hooked.call(this, data); } catch { /* the native send rejects a fake socket, after the log is written */ }
          window.__wire.push({ t: performance.now(), m: JSON.parse(data) });
        },
      };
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
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
await dilate(page, 1); // installs window.__sent the way the demo recorder does
await page.evaluateOnNewDocument(mockInPage, content, frame('combat_turn', 1));
await page.goto(`http://127.0.0.1:${port}/play.html?room=TEST`, { waitUntil: 'networkidle0' });
await page.waitForSelector('[data-card="1"]');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const box = async (sel) => { const b = await (await page.$(sel)).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
const wire = () => page.evaluate(() => window.__wire.map((w) => w.m));
const sent = () => page.evaluate(() => window.__sent.map((s) => JSON.parse(s)));
const reset = () => page.evaluate(() => { window.__wire.length = 0; window.__sent.length = 0; });
let failed = 0;
const check = (ok, what, extra = '') => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ` ${extra}`}`); if (!ok) failed++; };
const hovers = (w) => w.filter((m) => m.type === 'target_hover').map((m) => m.part_id);

// 1. drag a card across part 0, then part 1, and drop it there
const c = await box('[data-card="1"]');
const p0 = await box('[data-drop="0"][data-kind="part"]');
const p1 = await box('[data-drop="1"][data-kind="part"]');
await page.mouse.move(c.x, c.y);
await page.mouse.down();
for (const to of [p0, p0, p1, p1]) { await page.mouse.move(to.x, to.y, { steps: 6 }); await sleep(160); }
await page.mouse.up();
await sleep(300);
let w = await wire();
// (the drag path crosses the CORE pill on its way up, so a 255 ping may lead)
check(JSON.stringify(hovers(w).filter((x) => x !== 255)) === '[0,1,null]', 'drag over part 0 → part 1 → drop pings 0, 1, null', JSON.stringify(hovers(w)));
let s = await sent();
check(s.length === 1 && s[0].type === 'play_card' && s[0].target_part_id === 1, '__sent holds only the play_card', JSON.stringify(s));
check(w.filter((m) => m.type === 'play_card').length === 1, 'play_card went out on the wire once');

// 2. tap-select pings a legal part; clearing the selection pings null
await reset();
await page.mouse.click(c.x, c.y);
await sleep(250);
w = await wire();
check(JSON.stringify(hovers(w)) === '[1]', 'tap-select pings the last-aimed legal part', JSON.stringify(hovers(w)));
await page.mouse.click(c.x, c.y);
await sleep(250);
w = await wire();
check(JSON.stringify(hovers(w)) === '[1,null]', 'clearing the selection pings null', JSON.stringify(hovers(w)));
check((await sent()).length === 0, '__sent stays empty for selection pings');

// 3. tap-select, then tap the target: first logged message is the play_card
await reset();
await page.mouse.click(c.x, c.y);
await sleep(200);
await page.mouse.click(p0.x, p0.y);
await sleep(300);
s = await sent();
w = await wire();
check(s.length === 1 && s[0].type === 'play_card' && s[0].target_part_id === 0, 'tap-select + tap target logs only play_card', JSON.stringify(s));
check(hovers(w).at(-1) === null, 'playing the card ends on a null ping', JSON.stringify(hovers(w)));

// 4. a card with no part target never pings
await reset();
const c2 = await box('[data-card="2"]');
await page.mouse.click(c2.x, c2.y);
await sleep(200);
check(hovers(await wire()).length === 0, 'selecting a self-target card sends no ping');
await page.mouse.click(c2.x, c2.y);

// 5. leaving combat clears the aim
await reset();
await page.mouse.click(c.x, c.y);
await sleep(200);
await page.evaluate((f) => window.__push(f), frame('turn_climax', 2));
await sleep(300);
w = await wire();
check(hovers(w).length === 2 && hovers(w)[1] === null, 'phase leaving combat_turn pings null', JSON.stringify(hovers(w)));

// 6. throttle: a fast scrub never exceeds ~10 pings a second
await page.evaluate((f) => window.__push(f), frame('combat_turn', 3));
await sleep(200);
await reset();
await page.mouse.move(c.x, c.y);
await page.mouse.down();
const t0 = Date.now();
while (Date.now() - t0 < 1000) { await page.mouse.move(p0.x, p0.y, { steps: 2 }); await page.mouse.move(p1.x, p1.y, { steps: 2 }); }
await page.mouse.move(c.x, c.y + 40);
await page.mouse.up();
await sleep(300);
const times = await page.evaluate(() => window.__wire.filter((x) => x.m.type === 'target_hover').map((x) => x.t));
const gaps = times.slice(1).map((t, i) => t - times[i]);
check(times.length <= 13 && gaps.every((g) => g >= 95), `scrubbing for 1 s sent ${times.length} pings, min gap ${Math.round(Math.min(...gaps))} ms`);
check(errors.length === 0, 'no console errors', errors.join(' | '));

await browser.close();
server.close();
console.log(failed ? `HOVER CHECK FAILED (${failed})` : 'HOVER CHECK PASSED');
process.exit(failed ? 1 : 0);
