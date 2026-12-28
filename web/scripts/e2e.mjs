#!/usr/bin/env node
// End-to-end check: real kaiju-server + headless Chrome. One /tv page and N /play phone pages join
// through the UI, customise the fighter live, then play a full 3-wave run (cards, part breaks,
// turn climaxes, draft, relic vote, hangar, Sync Finisher) and assert zero console errors.
//
//   npm run e2e [-- --players 3 --port 8795 --shots /tmp/kaiju-e2e-shots --hull-x 4 --keep]
//
// The server runs against a scratch copy of content/ with a tougher hull (--hull-x) and faster
// Sync gain so scripted pilots reliably reach Wave 3 and fire a finisher; rules code is unchanged.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const PLAYERS = +opt('--players', 3);
const PORT = +opt('--port', 8795);
const SHOTS = opt('--shots', '/tmp/kaiju-e2e-shots');
const HULL_X = +opt('--hull-x', 4);
const KEEP = args.includes('--keep');
// --allow-defeat: use with a low --hull-x to exercise battle damage; a lost run is then not a failure.
const ALLOW_DEFEAT = args.includes('--allow-defeat');
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s]`, ...a);

if (!existsSync(join(WEB, 'dist/tv.html'))) { console.error('web/dist missing — run `npm run build` first'); process.exit(2); }
const bin = join(REPO, 'target/release/kaiju-server');
if (!existsSync(bin)) { console.error('server binary missing — run `cargo build --release -p kaiju-server`'); process.exit(2); }

// ---- scratch root -------------------------------------------------------------------------
const root = mkdtempSync(join(tmpdir(), 'kaiju-e2e-'));
cpSync(join(REPO, 'content'), join(root, 'content'), { recursive: true });
symlinkSync(join(REPO, 'assets'), join(root, 'assets'));
mkdirSync(join(root, 'web'));
symlinkSync(join(WEB, 'dist'), join(root, 'web/dist'));
const balPath = join(root, 'content/balance.json');
const bal = JSON.parse(readFileSync(balPath, 'utf8'));
for (const row of Object.values(bal.scaling)) row.starting_hull *= HULL_X;
bal.sync_gain_synergy = 40;
writeFileSync(balPath, JSON.stringify(bal, null, 2));
mkdirSync(SHOTS, { recursive: true });

const server = spawn(bin, ['--root', root, '--port', String(PORT), '--turn-ms', '9000', '--pick-ms', '20000'], { stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));

const problems = [];
let browser;
const cleanup = async (code) => {
  try { await browser?.close(); } catch {}
  server.kill();
  if (!KEEP) rmSync(root, { recursive: true, force: true });
  process.exit(code);
};
process.on('SIGINT', () => cleanup(130));

const check = (cond, what) => { if (cond) log('  ok  ', what); else { log('  FAIL', what); problems.push(what); } };

function watch(page, label) {
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`[${label}] console.error: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`[${label}] pageerror: ${e.message}`));
  page.on('requestfailed', (r) => { if (!r.url().includes('/ws')) problems.push(`[${label}] request failed: ${r.url()} ${r.failure()?.errorText}`); });
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`[${label}] HTTP ${r.status()} ${r.url()}`); });
}

try {
  for (let i = 0; i < 50; i++) { if (await fetch(`${BASE}/api/health`).then((r) => r.ok).catch(() => false)) break; await sleep(100); }
  const made = await (await fetch(`${BASE}/api/rooms`, { method: 'POST' })).json();
  const code = made.code;
  log(`room ${code} — ${PLAYERS} pilots, hull ×${HULL_X}`);

  browser = await launch();
  const tv = await browser.newPage();
  // Full quality at 1080p on hardware WebGL; KAIJU_GL=swiftshader drops to the low preset at 720p.
  const soft = process.env.KAIJU_GL === 'swiftshader';
  await tv.setViewport(soft ? { width: 1280, height: 720 } : { width: 1920, height: 1080 });
  watch(tv, 'tv');
  await tv.goto(`${BASE}/tv?room=${code}${soft ? '&q=low' : ''}`);
  await tv.waitForFunction('window.__tv && window.__tv.view() && window.__tv.stats().ready', { timeout: 120000 });
  const tvStats = () => tv.evaluate('window.__tv.stats()');
  const tvView = () => tv.evaluate('window.__tv.view()');
  const shot = async (name) => { await tv.screenshot({ path: join(SHOTS, `${name}.png`) }); log(`  shot ${name}.png`); };
  const tvIdle = async (ms = 60000) => tv.waitForFunction('window.__tv.stats().queue === 0 && window.__tv.stats().loads === 0', { timeout: ms }).catch(() => log('  (tv still busy)'));

  // ---- pilots join through the phone UI ---------------------------------------------------
  const stations = ['blade_arm', 'aegis', 'bridge', 'artillery', 'thrusters', 'reactor'].slice(0, PLAYERS);
  const pilots = [];
  for (let i = 0; i < PLAYERS; i++) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    watch(page, `pilot${i}`);
    await page.goto(`${BASE}/play?room=${code}`);
    await page.waitForSelector('[data-screen="join"] input');
    await page.type('[data-screen="join"] input', `ACE-${i + 1}`);
    await page.click('[data-action="join"]');
    await page.waitForSelector('[data-screen="lobby"]');
    await page.click(`[data-station="${stations[i]}"]`);
    await page.waitForFunction((s) => window.__kc.view()?.station === s, {}, stations[i]);
    pilots.push(page);
  }
  const kc = (i) => pilots[i].evaluate('window.__kc.view()');
  const send = (i, msg) => pilots[i].evaluate((m) => window.__kc.send(m), msg);
  log('pilots joined and claimed stations via the phone UI');

  // ---- live fighter creator ---------------------------------------------------------------
  const clickText = (page, scope, text) => page.evaluate((scope, text) => {
    const b = [...document.querySelectorAll(`${scope} button`)].find((x) => x.textContent.includes(text));
    if (!b) throw new Error(`no button "${text}" in ${scope}`);
    b.click();
  }, scope, text);
  await tvIdle();
  await shot('01-lobby-default');
  const before = await tvStats();
  await clickText(pilots[0], '.tabs', 'Chassis');
  await clickText(pilots[0], '.opts', opt('--chassis', 'Mecha-Kaiju'));
  await clickText(pilots[1], '.tabs', 'Colors/Glow');
  await clickText(pilots[1], '.opts', opt('--glow', 'Toxic Emerald'));
  await clickText(pilots[1], '.opts', opt('--finish', 'Obsidian Scales'));
  await clickText(pilots[PLAYERS - 1], '.tabs', 'Head/Back');
  await clickText(pilots[PLAYERS - 1], '.opts', 'Plasma Maw');
  await clickText(pilots[PLAYERS - 1], '.opts', 'Winged Thrusters');
  await tv.waitForFunction('(() => { const a = window.__tv.view().appearance; return a.chassis_id !== "" && a.head_crest === "plasma_maw" && a.dorsal_mount === "winged_thrusters" ; })()', { timeout: 20000 });
  await tvIdle();
  await sleep(1500);
  const after = await tvStats();
  check(after.attachments > before.attachments, `creator edits from three phones re-mounted Sculta parts live on the TV (${after.attachments - before.attachments} bolt-ons)`);
  await shot('02-lobby-customised');
  await pilots[0].screenshot({ path: join(SHOTS, 'phone-lobby.png') });
  // Presets round-trip.
  const look = (await tvView()).appearance;
  const saved = await fetch(`${BASE}/api/presets`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'E2E Look', appearance: look }) });
  const listed = await (await fetch(`${BASE}/api/presets`)).json();
  check(saved.ok && listed.presets.some((p) => p.id === 'e2e-look'), 'preset saved and listed');

  // ---- launch -----------------------------------------------------------------------------
  await pilots[0].waitForSelector('[data-action="launch"]:not([disabled])');
  await pilots[0].click('[data-action="launch"]');
  await pilots[0].waitForSelector('[data-screen="combat"]', { timeout: 20000 });
  await tv.waitForFunction('window.__tv.stats().kaiju === "razormaw"', { timeout: 120000 });
  await tvIdle();
  log('run launched; Wave 1 arena + Kaiju loaded');

  // ---- a few real gestures on the phone ---------------------------------------------------
  {
    const v = await kc(0);
    const card = v.hand.find((c) => c.playable && c.target === 'part');
    if (card) {
      const c = await pilots[0].$(`[data-card="${card.instance}"]`);
      const p = await pilots[0].$('[data-part="0"]');
      const cb = await c.boundingBox();
      const pb = await p.boundingBox();
      await pilots[0].mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
      await pilots[0].mouse.down();
      for (let s = 1; s <= 8; s++) await pilots[0].mouse.move(cb.x + cb.width / 2 + ((pb.x + pb.width / 2 - cb.x - cb.width / 2) * s) / 8, cb.y + cb.height / 2 + ((pb.y + pb.height / 2 - cb.y - cb.height / 2) * s) / 8);
      await pilots[0].mouse.up();
      await pilots[0].waitForFunction((id) => !window.__kc.view().hand.some((c) => c.instance === id), { timeout: 5000 }, card.instance).then(() => check(true, 'card dragged onto an enemy part pill was played'), () => check(false, 'card dragged onto an enemy part pill was played'));
    }
    await pilots[0].screenshot({ path: join(SHOTS, 'phone-combat.png') });
  }
  // Bullet-time baseline: some combat turn must settle at the slow scale (the first turn may already
  // be in its climax by the time the wave reveal has finished).
  await tvIdle();
  await tv.waitForFunction('window.__tv.view().phase === "combat_turn" && window.__tv.stats().timeScale < 0.2', { timeout: 45000 }).catch(() => {});
  const calm = await tvStats();
  check(calm.timeScale < 0.2, `bullet-time baseline during a combat turn (timeScale ${calm.timeScale.toFixed(2)})`);
  await shot('03-wave1-bullet-time');

  // ---- scripted crew ----------------------------------------------------------------------
  const seen = { phases: new Set(), waves: new Set(), maxScale: 0, syncUi: false, shots: new Set(), damage: 0 };
  const once = async (name) => { if (!seen.shots.has(name)) { seen.shots.add(name); await shot(name); } };
  const pick = (v) => {
    const s = v.shared;
    const parts = (s.kaiju?.parts ?? []).filter((p) => !p.broken);
    const target = parts.length ? parts.slice().sort((a, b) => a.hp - b.hp)[0].index : s.core_target_id;
    const ally = (v.pilot + 1) % s.pilots.length;
    const needShield = s.shield < s.incoming_total;
    const playable = v.hand.filter((c) => c.playable && !c.junk);
    const score = (c) => {
      const has = (k) => c.icons.some((i) => i.kind === k);
      let x = 0;
      if (has('shield')) x += needShield ? 5 : 0.5;
      if (has('damage') || has('damage_all')) x += 3;
      if (has('stagger') || has('lock_on') || has('topple')) x += 2;
      if (has('sync') || has('flick') || has('give_energy')) x += 2.5;
      return x - c.cost * 0.4 + (c.cost === 0 ? 1 : 0);
    };
    playable.sort((a, b) => score(b) - score(a));
    const c = playable[0];
    if (!c) return null;
    const other = v.hand.find((h) => h.instance !== c.instance && !h.junk);
    return { type: 'play_card', card_instance_id: c.instance, target_part_id: target, target_pilot_id: c.target === 'any_pilot' ? v.pilot : ally, extra_card_instance_id: other?.instance ?? null };
  };

  let last = '';
  let stuck = 0;
  const deadline = Date.now() + 20 * 60 * 1000;
  for (;;) {
    if (Date.now() > deadline) { problems.push('run did not finish within 20 minutes'); break; }
    const views = await Promise.all(pilots.map((_, i) => kc(i)));
    const s = views[0].shared;
    seen.phases.add(s.phase);
    seen.waves.add(s.wave);
    const st = await tvStats();
    seen.maxScale = Math.max(seen.maxScale, st.timeScale);
    if (st.partBreaks > 0) await once('part-break');
    if (st.syncs > 0) await once('sync-finisher');
    const key = `${s.phase}/${s.wave}/${s.wave_turn}`;
    if (key !== last) { last = key; stuck = 0; log(`${key}  hull ${s.hull}/${s.max_hull}  core ${s.kaiju?.core_hp ?? '-'}  sync ${s.sync}  tv queue ${st.queue}`); } else stuck++;
    if (s.phase === 'victory' || s.phase === 'defeat') break;

    if (s.phase === 'combat_turn') {
      if (s.sync_ready) {
        for (let i = 0; i < PLAYERS; i++) {
          if (views[i].sync_switch) continue;
          const btn = !seen.syncUi && (await pilots[i].$('[data-action="sync-fire"]'));
          if (btn) {
            // Hold the full-screen switch on a real phone page once.
            const b = await btn.boundingBox();
            await pilots[i].screenshot({ path: join(SHOTS, 'phone-sync.png') });
            await pilots[i].mouse.move(b.x + b.width / 2, b.y + b.height / 2);
            await pilots[i].mouse.down();
            await sleep(900);
            await pilots[i].mouse.up();
            seen.syncUi = await pilots[i].waitForFunction('window.__kc.view().sync_switch === true', { timeout: 3000 }).then(() => true, () => false);
            check(seen.syncUi, 'HOLD TO FIRE switch armed Sync from the phone UI');
            if (!seen.syncUi) await send(i, { type: 'trigger_sync' });
          } else await send(i, { type: 'trigger_sync' });
        }
        await sleep(300);
        continue;
      }
      let played = false;
      for (let i = 0; i < PLAYERS; i++) {
        if (views[i].ready) continue;
        const msg = pick(views[i]);
        if (msg) { await send(i, msg); played = true; }
      }
      if (!played || stuck > 12) {
        for (let i = 0; i < PLAYERS; i++) if (!views[i].ready) await pilots[i].click('[data-action="ready"]').catch(() => send(i, { type: 'end_turn_ready' }));
      }
      if (s.wave === 1) await once('05-wave2');
      if (s.wave === 2) await once('08-wave3');
      if (s.kaiju?.phase2) await once('09-wave3-phase2');
      const pct = (100 * s.hull) / s.max_hull;
      if (pct < 66) { seen.damage = Math.max(seen.damage, 1); await once('battle-damage-66'); }
      if (pct < 33) { seen.damage = 2; await once('battle-damage-33'); }
      await sleep(120);
    } else if (s.phase === 'turn_climax') {
      await sleep(700);
      await once('04-turn-climax');
      await sleep(300);
    } else if (s.phase === 'card_draft') {
      await sleep(2600);
      for (let i = 0; i < PLAYERS; i++) if (views[i].draft_picked == null) await pilots[i].click(`[data-offer="${i % 3}"]`).catch(() => send(i, { type: 'draft_pick', choice: 0 }));
      await once('06-card-draft');
      await sleep(400);
    } else if (s.phase === 'relic_vote') {
      await once('07a-relic-vote');
      await pilots[0].screenshot({ path: join(SHOTS, 'phone-relic.png') });
      for (let i = 0; i < PLAYERS; i++) if (views[i].relic_vote == null) await pilots[i].click('[data-offer="0"]').catch(() => send(i, { type: 'relic_vote', choice: 0 }));
      await sleep(400);
    } else if (s.phase === 'hangar') {
      for (let i = 0; i < PLAYERS; i++) {
        if (views[i].ready) continue;
        const h = views[i].hangar;
        await pilots[i].click('[data-hangar="repair"]').catch(() => send(i, { type: 'hangar_choice', choice: { type: 'repair_hull' } }));
        if (h && !h.evolved && h.available_evolutions.length) await send(i, { type: 'apply_evolution', tier_id: h.available_evolutions[0] });
        if (h && h.attachable_trophies.length && i === 0) for (const g of h.attachable_trophies) await send(i, { type: 'attach_trophy', graft_id: g });
      }
      await pilots[0].screenshot({ path: join(SHOTS, 'phone-hangar.png') });
      await sleep(2500);
      await tvIdle(15000);
      await sleep(1500);
      await shot('07b-hangar-evolved');
      for (let i = 0; i < PLAYERS; i++) await pilots[i].click('[data-action="ready"]').catch(() => send(i, { type: 'end_turn_ready' }));
      await sleep(500);
    } else await sleep(300);
  }

  // ---- verdict ----------------------------------------------------------------------------
  await tvIdle(90000);
  await sleep(1500);
  await shot('10-end');
  await pilots[0].screenshot({ path: join(SHOTS, 'phone-end.png') });
  const final = await tvView();
  const st = await tvStats();
  const assetErrors = await tv.evaluate('window.__tv.errors()');
  log('tv stats', JSON.stringify(st));
  if (ALLOW_DEFEAT) {
    check(final.phase === 'victory' || final.phase === 'defeat', `run ended (${final.phase}) after ${final.total_turns} turns, battle-damage level reached: ${seen.damage}`);
  } else {
    check(final.phase === 'victory', `run ended in victory after ${final.total_turns} turns (phase ${final.phase})`);
    check([0, 1, 2].every((w) => seen.waves.has(w)), 'all three waves were played');
    check(['card_draft', 'relic_vote', 'hangar', 'turn_climax'].every((p) => seen.phases.has(p)), 'draft, relic vote, hangar and turn climax phases all occurred');
    check(st.wavesBuilt === 3, `TV built all 3 Kaiju (rigged Meshy Razormaw + Sculta Ironback and Kraken) (${st.wavesBuilt})`);
  }
  check(st.cards > 20 && st.hitstops > 10, `card-play impact bursts with hitstop (${st.cards} cards, ${st.hitstops} hitstops)`);
  if (!ALLOW_DEFEAT) {
    check(st.partBreaks >= 3, `part-break shatter cams (${st.partBreaks})`);
    check(st.climaxes >= 6, `turn climaxes staged (${st.climaxes})`);
    check(st.syncs >= 1, `Sync Finisher fired (${st.syncs})`);
  }
  check(seen.maxScale > 0.8, `time scale snapped to full speed at some point (max sampled ${seen.maxScale.toFixed(2)})`);
  if (!ALLOW_DEFEAT) check(final.appearance.visual_attachments.length > 0 && final.appearance.evolution_tiers.length > 0, `fighter evolved during the run (attachments: ${final.appearance.visual_attachments.join(', ')}; tiers: ${final.appearance.evolution_tiers.join(', ')})`);
  check(assetErrors.length === 0, 'no asset / choreography errors on the TV');
  const consoleProblems = problems.filter((p) => p.startsWith('['));
  check(consoleProblems.length === 0, `zero console errors / failed requests across TV + ${PLAYERS} phones`);
  const replays = serverLog.match(/replay saved/g)?.length ?? 0;
  check(replays === 1, 'server auto-saved the replay');
} catch (e) {
  problems.push(`e2e crashed: ${e.stack ?? e}`);
}

if (problems.length) {
  console.log('\nPROBLEMS:');
  for (const p of [...new Set(problems)].slice(0, 40)) console.log(' -', p);
  console.log('\nserver log tail:\n' + serverLog.split('\n').slice(-8).join('\n'));
} else console.log(`\nE2E PASSED in ${((Date.now() - t0) / 1000).toFixed(0)}s — screenshots in ${SHOTS}`);
await cleanup(problems.length ? 1 : 0);
