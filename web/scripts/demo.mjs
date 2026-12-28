#!/usr/bin/env node
// Records the feature demo: one /tv page and two /play phones on camera, four more pilots on plain
// sockets, a full 6-pilot run on real content with a fixed server seed. Pages run on a slowed clock
// (see lib/capture.mjs); scripts/demo-compose.mjs turns the captured frames into the video.
//
//   node scripts/demo.mjs [--k 14] [--seed 95] [--out ../demo/work/take] [--q low] [--until-turn N]
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';
import { dilate, startCast } from './lib/capture.mjs';
import { WsPilot, act, runGame, settle } from './lib/director.mjs';
import { STATIONS, dryRun } from './demo-scan.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const K = +opt('--k', 14);
const SEED = +opt('--seed', 95);
const OUT = resolve(opt('--out', join(REPO, 'demo/work/take')));
const QUALITY = opt('--q', '');
const UNTIL = +opt('--until-turn', 0);
const PORT = +opt('--port', 8797);
const BASE = `http://127.0.0.1:${PORT}`;
const PLAYERS = 6;
const NAMES = ['NOVA', 'VEX', 'TANK', 'WREN', 'BOLT', 'JETT'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const vs = (ms) => sleep(ms * K); // sleep in video (page-clock) milliseconds
const started = Date.now();
const log = (...a) => console.log(`[${((Date.now() - started) / 60000).toFixed(1).padStart(5)}m]`, ...a);

if (!existsSync(join(WEB, 'dist/tv.html'))) { console.error('web/dist missing — run `npm run build` first'); process.exit(2); }

// ---- plan: the same seed played headless first (pacing + divergence check) -------------------
log(`dry run of seed ${SEED}…`);
const plan = await dryRun(SEED, PLAYERS, PORT + 1);
log(`plan: ${plan.summary.phase} ${plan.summary.hull}, turns ${plan.summary.turns}, ${plan.result.trace.length} actions`);
const planTurns = plan.result.turns;

// ---- scratch root: real content, timers stretched by K ---------------------------------------
const root = mkdtempSync(join(tmpdir(), 'kaiju-demo-'));
cpSync(join(REPO, 'content'), join(root, 'content'), { recursive: true });
symlinkSync(join(REPO, 'assets'), join(root, 'assets'));
mkdirSync(join(root, 'web'));
symlinkSync(join(WEB, 'dist'), join(root, 'web/dist'));
{
  const p = join(root, 'content/balance.json');
  const bal = JSON.parse(readFileSync(p, 'utf8'));
  for (const k of Object.keys(bal.timers)) bal.timers[k] *= K;
  writeFileSync(p, JSON.stringify(bal, null, 2));
}
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const server = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', root, '--port', String(PORT), '--seed', String(SEED)], { stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));

// ---- timeline bookkeeping (all times are wall-clock ms; compose converts to video time) ------
const meta = { K, seed: SEED, t0: 0, end: 0, names: NAMES, stations: STATIONS, chapters: [], notes: [], marks: {}, problems: [], warnings: [], audio: [], tvClock: null };
const chapter = (title, text, kicker = '') => { meta.chapters.push({ at: Date.now(), kicker, title, text }); log(`— ${title}`); };
const body = (text) => { const c = meta.chapters[meta.chapters.length - 1]; meta.chapters.push({ at: Date.now(), kicker: c.kicker, title: c.title, text }); };
const mark = (key) => { if (!meta.marks[key]) meta.marks[key] = Date.now(); };
const seenNotes = new Set();
const note = (key, title, text) => { if (seenNotes.has(key)) return; seenNotes.add(key); meta.notes.push({ at: Date.now(), title, text }); log(`   note: ${title}`); };
const warn = (m) => { meta.warnings.push(m); log(`   WARN ${m}`); };
const save = () => writeFileSync(join(OUT, 'meta.json'), JSON.stringify(meta));

let browser;
const casts = [];
const cleanup = async (code) => {
  try { await browser?.close(); } catch {}
  server.kill();
  rmSync(root, { recursive: true, force: true });
  process.exit(code);
};
process.on('SIGINT', () => cleanup(130));

function watch(page, label) {
  page.on('console', (m) => { if (m.type() === 'error') meta.problems.push(`[${label}] console.error: ${m.text()}`); });
  page.on('pageerror', (e) => meta.problems.push(`[${label}] pageerror: ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 400) meta.problems.push(`[${label}] HTTP ${r.status()} ${r.url()}`); });
}

// ---- phone gestures --------------------------------------------------------------------------
async function boxOf(page, target, block = 'center') {
  const h = typeof target === 'string' ? await page.$(target) : target;
  if (!h) return null;
  await h.evaluate((e, block) => e.scrollIntoView({ block, inline: 'nearest' }), block);
  const b = await h.boundingBox();
  return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width, h: b.height } : null;
}
async function tap(page, target, hold = 130, block = 'center') {
  const b = await boxOf(page, target, block);
  if (!b) return false;
  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  await vs(hold);
  await page.mouse.up();
  return true;
}
async function drag(page, from, to, ms = 420) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await vs(90);
  const steps = 12;
  for (let s = 1; s <= steps; s++) {
    const e = 1 - (1 - s / steps) ** 2;
    await page.mouse.move(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e);
    await vs(ms / steps);
  }
  await vs(110);
  await page.mouse.up();
}
const byText = (page, scope, text) => page.evaluateHandle((scope, text) => [...document.querySelectorAll(`${scope} button`)].find((x) => x.textContent.includes(text)) ?? null, scope, text).then((h) => h.asElement());
async function tapText(page, scope, text) {
  const h = await byText(page, scope, text);
  if (!h) { warn(`no button "${text}" in ${scope}`); return false; }
  return tap(page, h);
}

/** A phone page as a crew seat. */
class PageSeat {
  constructor(page, name) { this.page = page; this.name = name; this.last = { seq: -1, view: null, errors: 0 }; this.taps = 0; }
  async state() {
    try {
      const r = await this.page.evaluate(() => { const f = window.__kc?.frame(); return f ? { seq: f.seq, view: f.view } : null; });
      if (r) this.last = { ...r, errors: 0 };
    } catch { /* navigating */ }
    return this.last;
  }
  send(msg) { return this.page.evaluate((m) => window.__kc.send(m), msg); }
  clearSent() { return this.page.evaluate(() => { window.__sent.length = 0; }); }
  /** Waits for the UI to send a message; returns it parsed, or null. */
  async sent(ms = 1500) {
    const ok = await this.page.waitForFunction('window.__sent.length > 0', { timeout: ms * K, polling: 50 }).then(() => true, () => false);
    return ok ? JSON.parse(await this.page.evaluate('window.__sent[0]')) : null;
  }
}
const same = (a, b) => ['type', 'card_instance_id', 'target_part_id', 'target_pilot_id', 'extra_card_instance_id', 'choice', 'tier_id', 'graft_id'].every((k) => JSON.stringify(a[k] ?? null) === JSON.stringify(b[k] ?? null));

/** Runs a UI gesture that should make the phone send `msg`; falls back to sending it directly. */
async function viaUi(seat, msg, gesture, what) {
  await seat.clearSent();
  let sent = null;
  try {
    await gesture();
    sent = await seat.sent();
  } catch (e) { warn(`${seat.name} ${what}: gesture threw ${e.message}`); }
  if (!sent) {
    warn(`${seat.name} ${what}: UI sent nothing, sending directly`);
    await seat.page.evaluate(() => document.querySelector('.sheet .link')?.click()).catch(() => {});
    await seat.send(msg);
  } else if (!same(sent, msg)) warn(`${seat.name} ${what}: UI sent ${JSON.stringify(sent)} but the plan was ${JSON.stringify(msg)}`);
}

async function uiPlay(seat, msg, card, s) {
  const page = seat.page;
  await viaUi(seat, msg, async () => {
    const from = await boxOf(page, `[data-card="${card.instance}"]`, 'nearest');
    if (!from) throw new Error('card not in hand UI');
    const dropSel = msg.target_part_id != null ? `[data-drop="${msg.target_part_id}"][data-kind="part"]` : msg.target_pilot_id != null ? `[data-drop="${msg.target_pilot_id}"][data-kind="pilot"]` : null;
    const tapStyle = dropSel && seat.taps++ % 6 === 4;
    if (tapStyle) {
      // tap to select, then tap the target
      await tap(page, `[data-card="${card.instance}"]`, 110, 'nearest');
      await vs(260);
      await tap(page, dropSel, 110, 'nearest');
    } else if (dropSel) {
      const to = await boxOf(page, dropSel, 'nearest');
      if (!to) throw new Error(`no drop target ${dropSel}`);
      await drag(page, from, to);
    } else {
      await drag(page, from, { x: from.x + 14, y: from.y - 260 }, 300); // flick up
    }
    if (card.target === 'part_and_ally' && s.pilots.length > 2) {
      await page.waitForSelector(`[data-pick-pilot="${msg.target_pilot_id}"]`, { timeout: 1500 * K });
      await vs(420);
      await tap(page, `[data-pick-pilot="${msg.target_pilot_id}"]`);
    }
    if (msg.extra_card_instance_id != null) {
      await page.waitForSelector(`[data-pick-card="${msg.extra_card_instance_id}"]`, { timeout: 1500 * K });
      await vs(420);
      await tap(page, `[data-pick-card="${msg.extra_card_instance_id}"]`);
    }
  }, `play ${card.id}`);
}

// ================================================================================== the show
try {
  for (let i = 0; i < 80; i++) { if (await fetch(`${BASE}/api/health`).then((r) => r.ok).catch(() => false)) break; await sleep(100); }
  const catalog = await (await fetch(`${BASE}/api/content`)).json();
  const cards = catalog.cards.cards;
  const { code } = await (await fetch(`${BASE}/api/rooms`, { method: 'POST' })).json();
  log(`room ${code}, K=${K}, seed ${SEED}, out ${OUT}`);

  browser = await launch();
  const tv = await browser.newPage();
  await tv.setViewport({ width: 1280, height: 720 });
  watch(tv, 'tv');
  await dilate(tv, K);
  await tv.goto(`${BASE}/tv?room=${code}${QUALITY ? `&q=${QUALITY}` : ''}`);
  await tv.waitForFunction('window.__tv && window.__tv.view() && window.__tv.stats().ready', { timeout: 600000 });
  await tv.mouse.click(640, 400); // dismiss the "click for sound" hint
  const tvStats = () => tv.evaluate('window.__tv.stats()');
  const tvIdle = async (maxMs = 4000, minMs = 0) => {
    const t = Date.now();
    await vs(minMs);
    while (Date.now() - t < maxMs * K) {
      const st = await tvStats();
      if (st.queue === 0 && st.loads === 0) return true;
      await sleep(60);
    }
    return false;
  };

  const phones = [];
  for (let i = 0; i < 2; i++) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
    watch(page, `phone${i}`);
    const cdp = await dilate(page, K, { touchDot: true });
    page.__anim = cdp;
    await page.goto(`${BASE}/play?room=${code}`);
    await page.waitForSelector('[data-screen="join"] input');
    phones.push(page);
  }
  const seats = [new PageSeat(phones[0], NAMES[0]), new PageSeat(phones[1], NAMES[1])];

  // ---- roll camera ----------------------------------------------------------------------------
  // On hardware WebGL the slowed page still composites ~60 frames per real second, K times what the
  // video needs; keeping every frame filled RAM until the kernel OOM-killed the TV page.
  const nth = process.env.KAIJU_GL === 'swiftshader' ? 1 : K;
  casts.push(await startCast(tv, join(OUT, 'tv'), { nth }), await startCast(phones[0], join(OUT, 'p0'), { nth }), await startCast(phones[1], join(OUT, 'p1'), { nth }));
  meta.t0 = Date.now();
  meta.tvClock = await tv.evaluate('window.__clock');
  const dumpAudio = async () => { meta.audio = await tv.evaluate('window.__audioLog'); save(); };

  // ---- 1. lobby -------------------------------------------------------------------------------
  chapter('JOIN FROM YOUR PHONE', 'The TV hosts the room and shows a QR code. Each phone opens the link, types a callsign and claims one of the six stations. No install, and no WebGL on the phone.', 'LOBBY');
  await vs(3500);
  mark('qr');
  for (let i = 0; i < 2; i++) {
    const p = phones[i];
    await tap(p, '[data-screen="join"] input');
    for (const ch of NAMES[i]) { await p.keyboard.type(ch); await vs(110); }
    await vs(300);
    await tap(p, '[data-action="join"]');
    await p.waitForSelector('[data-screen="lobby"]');
    await vs(900);
    await tap(p, `[data-station="${STATIONS[i]}"]`);
    await p.waitForFunction((s) => window.__kc.view()?.station === s, { polling: 50 }, STATIONS[i]);
    mark('claim');
    await vs(700);
  }
  body('Four more pilots join the same way (off camera here). The TV roster fills in as stations are claimed: Blade Arm, Bridge, Reactor, Aegis, Artillery, Thrusters.');
  for (let i = 2; i < PLAYERS; i++) {
    const b = new WsPilot(BASE, code, NAMES[i]);
    await b.opened;
    seats.push(b);
    await vs(450);
    await act(seats.slice(i), 0, { type: 'claim_station', station: STATIONS[i] });
    await vs(450);
  }
  await tvIdle(4000, 1200);
  // TV controls
  await tv.click('[data-action="sound"]');
  await tv.click('[data-action="mute"]');
  note('mute', 'TV CONTROLS', 'Mute (M), music and SFX volume, and timer pause (P) live in the corner of the TV.');
  await vs(1400);
  await tv.click('[data-action="mute"]');
  await tv.click('[data-action="sound"]');
  await vs(800);

  // ---- 2. forge -------------------------------------------------------------------------------
  const [A, B] = phones;
  const pickOpt = async (page, tab, label, waitMs = 2300) => {
    if (tab) { await tapText(page, '.tabs', tab); await vs(450); }
    await tapText(page, '.opts', label);
    await tvIdle(5000, waitMs);
  };
  chapter('THE FORGE', 'Every pilot edits the same fighter at once and the TV turntable updates live. Three chassis archetypes, each a textured rig with attachment sockets.', 'LOBBY');
  await pickOpt(A, 'Chassis', 'Armored Bio-Kaiju', 3200);
  await pickOpt(A, null, 'Mecha-Kaiju', 3200);
  mark('chassis');
  body('Head crests and dorsal mounts swap onto named sockets on whichever chassis is active.');
  await pickOpt(B, 'Head/Back', 'Cyclops Visor');
  await pickOpt(B, null, 'Twin Frills');
  await pickOpt(B, null, 'Plasma Maw');
  await pickOpt(B, null, 'Cryo-Radiator Fins');
  await pickOpt(B, null, 'Winged Thrusters');
  mark('crest');
  body('Hull tints, emissive glow and surface finish modulate the baked textures instead of replacing them.');
  const swatch = async (page, heading, label, waitMs = 1700) => {
    const h = await page.evaluateHandle((heading, label) => {
      let on = false;
      for (const el of document.querySelectorAll('.opts > *')) {
        if (el.tagName === 'H3') on = el.textContent.includes(heading);
        else if (on && el.textContent.includes(label)) return el;
      }
      return null;
    }, heading, label).then((x) => x.asElement());
    if (!h) return warn(`no swatch ${heading}/${label}`);
    await tap(page, h);
    await tvIdle(4000, waitMs);
  };
  await tapText(A, '.tabs', 'Colors/Glow');
  await vs(450);
  await swatch(A, 'PRIMARY', 'Midnight');
  await swatch(A, 'SECONDARY', 'Desert Ochre');
  await swatch(A, 'EMISSIVE', 'Molten Red');
  await swatch(A, 'EMISSIVE', 'Toxic Emerald');
  await swatch(A, 'EMISSIVE', 'Violet Plasma');
  await swatch(A, 'FINISH', 'Matte');
  await swatch(A, 'FINISH', 'Obsidian');
  mark('colors');
  body('Each pilot chooses the weapon skin for their own station. Six stations, six weapon mounts.');
  const weaponsOf = (st) => catalog.cosmetics.station_weapons.filter((w) => w.station === st);
  await tapText(A, '.tabs', 'My Weapon');
  await vs(450);
  for (const w of weaponsOf(STATIONS[0]).slice(1)) await pickOpt(A, null, w.name, 2000);
  await tapText(B, '.tabs', 'My Weapon');
  await vs(450);
  for (const w of weaponsOf(STATIONS[1]).slice(1, 2)) await pickOpt(B, null, w.name, 2000);
  for (let i = 2; i < PLAYERS; i++) {
    const w = weaponsOf(STATIONS[i])[1];
    if (w) { await act(seats, i, { type: 'update_appearance', patch: { station_weapon: w.id } }); await tvIdle(4000, 1500); }
  }
  mark('weapons');
  body('Name the fighter, save the look as a preset, and load it back later. Presets are stored on the server.');
  await tapText(A, '.tabs', 'Presets');
  await vs(500);
  {
    const input = await A.$('.opts form input');
    await tap(A, input);
    await A.evaluate(() => { const i = document.querySelector('.opts form input'); i.select(); });
    await A.keyboard.press('Backspace');
    for (const ch of 'EMBERFANG') { await A.keyboard.type(ch); await vs(100); }
    await vs(300);
    await tapText(A, '.opts form', 'RENAME');
    await vs(1600);
    await tapText(A, '.opts', 'SAVE CURRENT LOOK');
    await vs(2200);
    // wreck the look from the other phone, then restore it from the preset
    await pickOpt(B, 'Chassis', 'Heavy Jaeger Mech', 2600);
    await tapText(A, '.opts', 'tap to load');
    await tvIdle(6000, 3200);
    mark('presets');
  }
  await dumpAudio();

  // ---- 3. launch ------------------------------------------------------------------------------
  chapter('WAVE 1 · RAZORMAW', 'Three waves, one shared hull. Every combat turn is 25 seconds of bullet-time: all six pilots play cards at once, and each play lands on the TV as an impact burst.', 'COASTAL HARBOR');
  await tap(A, '[data-action="launch"]');
  await A.waitForSelector('[data-screen="combat"]', { timeout: 60000 * K });

  // ---- 4. the run -----------------------------------------------------------------------------
  const obs = seats[2]; // a socket pilot: its frames carry the shared event stream and timer
  const remaining = () => (obs.timer?.remaining_ms == null ? 25000 : (obs.timer.paused ? obs.timer.remaining_ms : obs.timer.remaining_ms - (Date.now() - obs.timerAt)) / K);
  let turnIdx = -1;
  let gap = 900;
  let lastPlayAt = 0;
  let playsThisTurn = 0;
  let evCursor = 0;
  let lowHull = 0;
  const rush = () => remaining() < 1800;
  const WAVE = [
    null,
    ['WAVE 2 · IRONBACK', 'An armoured Kaiju with three breakable parts: a piercing horn, a charging beam and heat-spiking claws. Drafted cards are now in the decks.', 'NEON DOWNTOWN'],
    ['WAVE 3 · KRAKEN-ZERO', 'The Category-5 apex: four parts and a second phase at half Core. The fighter carries every relic, trophy and evolution earned so far.', 'VOLCANIC CALDERA'],
  ];
  const digest = () => {
    const evs = obs.events;
    for (; evCursor < evs.length; evCursor++) {
      const e = evs[evCursor];
      switch (e.type) {
        case 'card_played': note('burst', 'IMPACT BURST', 'Each card ramps time from 0.10× to 0.85×, freezes on the hit (hitstop), then eases back into bullet-time.'); mark('burst'); break;
        case 'lock_on_applied': note('lock', 'LOCK-ON', 'The next Attack on that part deals +3. Set up by one pilot, cashed in by another.'); mark('lock'); break;
        case 'stagger_applied': note('stagger', 'STAGGER', 'That part hits for 3 less this turn. A second Stagger topples it.'); break;
        case 'part_toppled': note('topple', 'TOPPLE', 'Two Stagger on one part: it takes +50% damage for the rest of the turn.'); mark('topple'); break;
        case 'card_flicked': note('flick', 'FLICK', 'A card or token jumps into a teammate\'s hand mid-turn. Watch for the energy tether on the TV.'); mark('flick'); break;
        case 'energy_changed': if (e.from != null && e.delta > 0) { note('gift', 'ENERGY GIFT', 'One pilot spends a card to power a teammate\'s turn.'); mark('gift'); } break;
        case 'sync_ready': note('syncready', 'SYNC 100%', 'Cross-pilot combos fill the Sync meter. At 100% every phone flips to a HOLD TO FIRE switch.'); break;
        case 'sync_triggered': note('sync', 'SYNC FINISHER', 'Once every pilot holds the switch: 6 damage per pilot straight to the Core, and all Station Jams are cleansed.'); mark('sync'); break;
        case 'perfect_block': note('pb', 'PERFECT BLOCK', 'The shared shield covered every hit: +1 Energy for everyone next turn and +15% Sync.'); mark('pb'); break;
        case 'part_broken': note('break', 'PART BREAK', 'The part\'s mesh detaches and its pending attack is cancelled for good.'); mark('break'); break;
        case 'relic_gained': if (e.source === 'salvage') { note('salvage', 'SALVAGE', 'Breaking a salvage part grants a relic that bolts onto the fighter, plus a trophy graft for the Hangar.'); mark('salvage'); } break;
        case 'junk_added': {
          const id = cards[e.card]?.id;
          if (id === 'station_jam') { note('jam', 'STATION JAM', 'A junk card clogs that pilot\'s hand until it is played or cleansed. The jammed phone glitches.'); mark('jam'); }
          break;
        }
        case 'redline_entered': note('redline', 'REDLINE', 'Heat reached the threshold: every Attack deals +2 while it stays there.'); mark('redline'); break;
        case 'redline_blowback': note('blowback', 'OVERHEAT BLOWBACK', 'The turn ended in Redline, so an Overheat card is shuffled into every pilot\'s discard pile.'); mark('blowback'); break;
        case 'overheat_penalty': note('ohpen', 'UNPLAYED OVERHEAT', 'An Overheat left in hand at turn end costs 1 hull, straight through the shield.'); break;
        case 'jam_blocked': note('firewall', 'JAM BLOCKED', 'A Station Jam rider was intercepted before it reached the pilot.'); break;
        case 'relic_triggered': note('relictrig', 'RELIC TRIGGER', 'Crew-wide relic passives fire on their own and are called out in the TV feed.'); break;
        case 'enemy_attack': if (e.hull_damage > 0) note('hullhit', 'HULL HIT', 'Damage past the shield comes off the shared hull. There is no player elimination; the crew wins or loses together.'); break;
        case 'hull_changed': {
          const pct = e.hull / (obs.view?.shared.max_hull ?? 56);
          if (pct < 0.66 && lowHull < 1) { lowHull = 1; note('dmg66', 'BATTLE DAMAGE', 'Below 66% hull the rig picks up scorch marks, sparks and steam.'); mark('damage'); }
          if (pct < 0.33 && lowHull < 2) { lowHull = 2; note('dmg33', 'CRITICAL DAMAGE', 'Below 33% the damage overlays intensify.'); mark('damage'); }
          break;
        }
        case 'phase2_triggered': note('p2', 'PHASE 2', 'At half Core the apex regenerates a broken limb, every remaining part hits +2 harder, and the sky turns crimson.'); mark('phase2'); if (e.regenerated_part != null) mark('regen'); break;
        case 'turn_resolving': mark('climax'); break;
        default: break;
      }
    }
  };

  const stage = {
    seats,
    catalog,
    idleMs: 40,
    async perform(i, msg, info) {
      const seat = seats[i];
      const isPhone = i < 2;
      // Divergence check against the headless plan.
      const expected = plan.result.trace[actions++];
      if (expected && (expected.i !== i || JSON.stringify(expected.msg) !== JSON.stringify(msg)) && !diverged) { diverged = true; warn(`run diverged from the plan at action ${actions - 1}: expected seat ${expected.i} ${JSON.stringify(expected.msg)}, got seat ${i} ${JSON.stringify(msg)}`); }
      switch (info.kind) {
        case 'play': {
          const wait = lastPlayAt + gap * K - Date.now();
          if (wait > 0 && !rush()) await sleep(wait);
          lastPlayAt = Date.now();
          playsThisTurn++;
          if (isPhone && !rush()) await uiPlay(seat, msg, info.card, info.s);
          else await seat.send(msg);
          break;
        }
        case 'sync':
          if (isPhone && !rush()) {
            await viaUi(seat, msg, async () => {
              await seat.page.waitForSelector('[data-action="sync-fire"]', { timeout: 2500 * K });
              await vs(i === 0 ? 1300 : 300);
              const b = await boxOf(seat.page, '[data-action="sync-fire"]');
              await seat.page.mouse.move(b.x, b.y);
              await seat.page.mouse.down();
              await vs(820);
              await seat.page.mouse.up();
              mark('syncswitch');
            }, 'sync switch');
          } else { await vs(200); await seat.send(msg); }
          break;
        case 'ready':
          if (isPhone) await viaUi(seat, msg, async () => { await vs(200); await tap(seat.page, '[data-action="ready"]', 110, 'nearest'); }, 'ready');
          else { await vs(110); await seat.send(msg); }
          break;
        case 'draft':
        case 'vote':
          if (isPhone) await viaUi(seat, msg, async () => { await vs(i === 0 ? 3800 : 900); await tap(seat.page, `[data-offer="${msg.choice}"]`); await vs(700); }, info.kind);
          else { await vs(450); await seat.send(msg); }
          break;
        case 'hangar':
          if (isPhone) {
            await viaUi(seat, msg, async () => {
              const p = seat.page;
              const ch = msg.choice;
              await vs(i === 0 ? 2500 : 600);
              if (ch.type === 'repair_hull') await tap(p, '[data-hangar="repair"]');
              else if (ch.type === 'upgrade_card') {
                await tapText(p, '.tabs', 'Upgrade');
                await vs(900);
                const order = info.view.hangar.deck.filter((d) => d.can_upgrade_damage || d.can_upgrade_shield).map((d) => d.deck_index);
                const row = (await p.$$('.upg'))[order.indexOf(ch.deck_index)];
                const btns = await row.$$('button');
                await tap(p, ch.mode === 'damage' ? btns[0] : btns[btns.length - 1]);
              } else {
                await tapText(p, '.tabs', 'Bonus card');
                await vs(1100);
                const wraps = await p.$$('.offerwrap');
                await tap(p, await wraps[ch.choice].$(':scope > :first-child'));
              }
              await vs(900);
            }, 'hangar choice');
          } else { await vs(500); await seat.send(msg); }
          mark('hangar');
          break;
        case 'evolution':
          if (isPhone) await viaUi(seat, msg, async () => { await tap(seat.page, `[data-evolution="${msg.tier_id}"]`); }, 'evolution');
          else await seat.send(msg);
          mark('evolution');
          await tvIdle(5000, 2600);
          break;
        case 'trophy':
          if (isPhone) await viaUi(seat, msg, async () => { await tap(seat.page, `[data-trophy="${msg.graft_id}"]`); }, 'trophy');
          else await seat.send(msg);
          mark('trophy');
          await tvIdle(5000, 2600);
          break;
        default:
          await seat.send(msg);
      }
    },
    async on(ev, d) {
      digest();
      if (ev === 'turn') {
        turnIdx = d.index;
        if (UNTIL && turnIdx >= UNTIL) throw new Error('__stop__');
        playsThisTurn = 0;
        const s = d.s;
        if (s.wave_turn === 1) {
          if (WAVE[s.wave]) chapter(...WAVE[s.wave]);
          await tv.waitForFunction((id) => window.__tv.stats().kaiju === id && window.__tv.stats().loads === 0, { timeout: 120000 * K, polling: 100 }, s.kaiju.id);
          await tvIdle(6000, 1200);
          mark(`wave${s.wave + 1}`);
          mark('bullet');
        }
        if (turnIdx === 0) {
          body('The top bar is the whole fight: shared hull, shield versus incoming damage, reactor heat, Sync, and the 25-second clock. Phones drag cards onto enemy parts or teammates.');
          mark('drag');
        }
        if (turnIdx === 1) body('Pilots can end the turn early by readying up. The enemy\'s next attacks are posted on each part, so the crew can plan the block.');
        if (turnIdx === 2) {
          body('A phone can drop and come back: reloading the page restores the same seat and hand from its reconnect token.');
          await vs(600);
          try {
            await B.reload();
            await B.__anim.send('Animation.setPlaybackRate', { playbackRate: 1 / K }).catch(() => {});
            await B.waitForSelector('[data-screen="combat"]', { timeout: 30000 * K });
            mark('reconnect');
            note('reconnect', 'RECONNECT', 'VEX reloaded the page mid-fight and is back in the same seat with the same hand.');
          } catch (e) { warn(`reconnect demo failed: ${e.message}`); }
          await vs(900);
        }
        const p = planTurns[turnIdx] ?? { plays: 18, syncs: 6 };
        const budget = remaining() - 2800 - (p.syncs ? 6500 : 0) - (turnIdx === 1 ? 3600 : 0);
        gap = Math.max(430, Math.min(turnIdx === 0 ? 1150 : 1300, budget / Math.max(1, p.plays)));
        log(`turn ${turnIdx + 1}: wave ${s.wave + 1}.${s.wave_turn} hull ${s.hull}/${s.max_hull} core ${s.kaiju?.core_hp}  plan ${p.plays} plays${p.syncs ? ' + sync' : ''}  gap ${Math.round(gap)}ms  clock ${(remaining() / 1000).toFixed(1)}s  frames ${casts[0].frames}`);
        await dumpAudio();
      } else if (ev === 'played') {
        if (turnIdx === 1 && playsThisTurn === 6) {
          // timer pause / resume from the TV
          await vs(500);
          await tv.click('.ctl:not(.mute)');
          note('pause', 'PAUSE', 'The TV can pause the turn clock (P) for snack breaks, and resume it.');
          mark('pause');
          await vs(3000);
          await tv.click('.ctl:not(.mute)');
          await vs(300);
        }
      } else if (ev === 'sync') {
        await tvIdle(2500, 300);
      } else if (ev === 'turn_end') {
        if (turnIdx === 0) {
          // Let the clock run out once: the server resolves the turn on its own.
          body('Nobody readies up this turn, so the clock runs to zero. Then time snaps to full speed and every unbroken part attacks: the Turn Climax.');
          while ((await settle(seats))[0].shared.phase === 'combat_turn') await sleep(200);
          mark('timeout');
          actions += PLAYERS; // the headless plan readied everyone here instead
          return true;
        }
        await tvIdle(2500, 200);
      } else if (ev === 'phase') {
        const s = d.s;
        if (s.phase === 'turn_climax') mark('climax');
        if (s.phase === 'card_draft') {
          chapter('CARD DRAFT', 'After each wave every pilot secretly picks one of three upgrades for their own station. The TV shows who has locked in.', `WAVE ${s.wave + 1} CLEARED`);
          await tvIdle(6000, 2500);
          mark('draft');
        } else if (s.phase === 'relic_vote') {
          chapter('RELIC VOTE', 'After Wave 2 the crew votes on one of three salvage relics. The winner is a crew-wide passive and its model mounts onto the fighter.', 'WAVE 2 CLEARED');
          await tvIdle(5000, 2000);
          mark('vote');
        } else if (s.phase === 'hangar') {
          chapter('FIELD HANGAR', 'A pit stop before the apex. Each pilot secretly repairs the hull, upgrades a card or drafts a bonus card. The crew also applies free visual evolutions and bolts on trophies from broken salvage parts.', 'VISUAL EVOLUTION');
          await tvIdle(6000, 3000);
        } else if (s.phase === 'victory' || s.phase === 'defeat') {
          chapter(s.phase === 'victory' ? 'VICTORY' : 'DEFEAT', s.phase === 'victory' ? `The apex falls with ${s.hull} of ${s.max_hull} hull left after ${s.total_turns} turns. The server saves a replay of every run.` : 'The shared hull reached zero.', 'RUN COMPLETE');
          mark('end');
        }
      } else if (ev === 'hangar_done') {
        body('Battle-Scarred plating, Overcharged veins and the Apex Crown are on, along with the Razormaw and Ironback trophies. Everything carries into Wave 3.');
        await tvIdle(5000, 3500);
      }
      return false;
    },
  };
  let actions = 0;
  let diverged = false;

  let result = null;
  try {
    result = await runGame(stage);
  } catch (e) {
    if (e.message !== '__stop__') throw e;
    log('stopped early (--until-turn)');
  }
  digest();
  if (result) {
    await tvIdle(12000, 2000);
    await vs(9000);
    log(`run ended: ${result.final.phase}, hull ${result.final.hull}/${result.final.max_hull}, ${result.final.total_turns} turns`);
    meta.result = { phase: result.final.phase, hull: result.final.hull, max_hull: result.final.max_hull, turns: result.final.total_turns };
  } else await vs(1500);

  meta.end = Date.now();
  meta.tvStats = await tvStats();
  meta.tvErrors = await tv.evaluate('window.__tv.errors()');
  await dumpAudio();
  for (const c of casts) await c.stop();
  meta.frames = casts.map((c) => c.frames);
  save();
  const secs = (meta.end - meta.t0) / 1000 / K;
  log(`captured ${secs.toFixed(0)}s of video: tv ${casts[0].frames} frames (${(casts[0].frames / secs).toFixed(1)} fps), phones ${casts[1].frames}/${casts[2].frames}`);
  log(`warnings: ${meta.warnings.length}, page problems: ${meta.problems.length}, tv asset errors: ${meta.tvErrors.length}`);
  for (const p of [...new Set(meta.problems)].slice(0, 15)) log('  problem:', p);
} catch (e) {
  console.error('demo crashed:', e.stack ?? e);
  meta.end = Date.now();
  meta.crash = String(e.stack ?? e);
  save();
  console.error('server log tail:\n' + serverLog.split('\n').slice(-6).join('\n'));
  await cleanup(1);
}
await cleanup(0);
