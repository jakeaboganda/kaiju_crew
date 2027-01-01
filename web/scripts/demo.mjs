#!/usr/bin/env node
// Records an example session: one /tv page and two /play phones on camera, two more pilots on plain
// sockets, a full run on the real rules at a human pace. Pages run on a clock slowed by K (see
// lib/capture.mjs) and the server's timers are stretched to match; demo-compose.mjs makes the video.
//
//   node scripts/stage.mjs                         build the client into demo/work/stage first
//   node scripts/demo.mjs --dry --seed 5           play only, no pages, real speed: how does it end?
//   node scripts/demo.mjs --tv-only --seed 5       just the TV, full HD, one battle, no phones on camera
//   node scripts/demo.mjs --tv-only --full --seed 5   the same for all five waves; --battles N stops after N
//   node scripts/demo.mjs --seed 5 [--k 3] [--out ../demo/work/take] [--until-wave N]
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dilate, startCast } from './lib/capture.mjs';
import { WsPilot } from './lib/director.mjs';
import { autoDrop, launch, sleep, startServer, until, watch } from './lib/session.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const DRY = args.includes('--dry');
const TV_ONLY = args.includes('--tv-only');
const FULL = args.includes('--full'); // all five waves, not just the first
const K = +opt('--k', DRY ? 1 : 3);
// 1 = a sharp crew that is never hit; larger is slower.
const PACE = +opt('--pace', 1.8);
// Turns on which the crew forgets about red, so the video also shows a hit landing.
const SLIPS = opt('--slips', '4,8').split(',').map(Number);
const SEED = +opt('--seed', 5);
const PORT = +opt('--port', 8860);
const UNTIL = +opt('--until-wave', 0);
const BATTLES = +opt('--battles', 0); // stop once this many have been won
const WORK = resolve(new URL('../../demo/work', import.meta.url).pathname);
const STAGE = process.env.KAIJU_ROOT || join(WORK, 'stage'), ROOT = join(WORK, `stage-demo-${PORT}`), OUT = resolve(opt('--out', join(WORK, 'take')));
const CREW = opt('--crew', 'blade_arm,aegis,reactor,artillery').split(',').map((st, i) => [['NOVA', 'JETT', 'VEX', 'WREN', 'OTTO', 'ISLA'][i], st]);
/** `--paint a,b,c,d`: a coat for each mech, put on in the lobby. */
const PAINT = opt('--paint', '').split(',');
const vs = (ms) => sleep(ms * K); // sleep in video milliseconds
const t00 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t00) / 1000 / K).toFixed(0).padStart(4)}s]`, ...a);

// ---- the real content, with every server timer stretched by K
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
for (const n of ['web', 'assets', 'presets']) symlinkSync(join(STAGE, n), join(ROOT, n));
cpSync(join(STAGE, 'content'), join(ROOT, 'content'), { recursive: true, dereference: true });
const edit = (f, fn) => { const p = join(ROOT, 'content', f); const j = JSON.parse(readFileSync(p, 'utf8')); fn(j); writeFileSync(p, JSON.stringify(j)); };
edit('balance.json', (b) => { for (const k of Object.keys(b.timers)) if (k.endsWith('_ms')) b.timers[k] *= K; b.timers.briefing_slide_ms = K * 8800; });
edit('waves.json', (w) => w.waves.forEach((x) => (x.turn_ms *= K)));
edit('campaign.json', (c) => {
  for (const k of Object.keys(c.timers)) c.timers[k] *= K;
  const clocks = (o) => { for (const k of Object.keys(o)) if (o[k] && typeof o[k] === 'object') clocks(o[k]); else if (k === 'rift_clock_ms' || k === 'intercept_ms') o[k] *= K; };
  clocks(c);
});
edit('callouts.json', (c) => c.callouts.forEach((x) => (x.pause_ms = Math.max(x.pause_ms, 5900) * K)));

const meta = { K, seed: SEED, t0: 0, end: 0, names: CREW.map((c) => c[0]), stations: CREW.map((c) => c[1]), chapters: [], notes: [], marks: {}, problems: [], warnings: [], audio: [], tvClock: null };
const chapter = (kicker, title, text) => { meta.chapters.push({ at: Date.now(), kicker, title, text }); log(`— ${title}`); };
const mark = (k) => (meta.marks[k] ??= Date.now());
const noted = new Set();
const note = (key, title, text) => { mark(key); if (noted.has(key)) return; noted.add(key); meta.notes.push({ at: Date.now(), title, text }); };
const warn = (m) => { meta.warnings.push(m); log(`WARN ${m}`); };

// ---- phone gestures
const box = async (page, sel) => { const h = await page.$(sel); const b = await h?.boundingBox(); return b && { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
async function tap(page, sel, hold = 120) {
  const b = await box(page, sel);
  if (!b) return false;
  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  await vs(hold);
  await page.mouse.up();
  return true;
}
async function drag(page, from, to, ms = 380) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await vs(70);
  for (let i = 1; i <= 12; i++) { const e = 1 - (1 - i / 12) ** 2; await page.mouse.move(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e); await vs(ms / 12); }
  await vs(80);
  await page.mouse.up();
}

/** The seat a pilot plays from: a phone page, or a socket. */
class Phone {
  constructor(page) { this.page = page; this.n = 0; }
  view() { return this.page.evaluate(() => window.__kc?.view() ?? null).catch(() => null); }
  async play(c, bucket) {
    if (this.n++ % 3 === 1) {
      if (!(await tap(this.page, `[data-card="${c.instance}"]`))) return;
      await vs(230);
      await tap(this.page, `[data-bucket="${bucket}"]`);
      return;
    }
    const from = await box(this.page, `[data-card="${c.instance}"]`), to = await box(this.page, `[data-bucket="${bucket}"]`);
    if (from && to) await drag(this.page, from, to);
  }
  async special(target, choice) {
    if (!(await tap(this.page, '[data-action=special]:not(:disabled)'))) return;
    if (choice) { await vs(420); await tap(this.page, `[data-bucket="${target}"]`); }
  }
  /** Ending early with cards that still fit takes a second tap. */
  async endTurn() {
    await tap(this.page, '[data-action=end-turn]:not(:disabled)');
    await vs(260);
    await tap(this.page, '[data-action=end-turn].sure:not(:disabled)');
  }
  ping() { return tap(this.page, '[data-action=ping-reboot]'); }
  reload() { return tap(this.page, '[data-action=reload]:not(:disabled)'); }
  /** Press and keep the Chest Cannon trigger down until `done` says so. */
  async hold(done) {
    if (!(await this.page.waitForSelector('[data-action=cannon-hold]', { timeout: 1200 * K }).catch(() => null))) return;
    const b = await box(this.page, '[data-action=cannon-hold]');
    if (!b) return;
    await this.page.mouse.move(b.x, b.y);
    await this.page.mouse.down();
    while (!done()) await sleep(30);
    await this.page.mouse.up();
  }
  agree(action) { return tap(this.page, `[data-action=${action}]:not(:disabled)`); }
  launch(mission) { return mission === 'gauntlet' ? this.page.evaluate(() => window.__kc.send({ type: 'launch', mission: 'gauntlet' })) : tap(this.page, `[data-action=launch-${mission}]`); }
  war(sel) { return tap(this.page, sel); }
  async pick(i) { await this.page.waitForSelector(`[data-offer="${i}"]`, { timeout: 8000 * K }).catch(() => null); return tap(this.page, `[data-offer="${i}"]`); }
}
class Socket {
  constructor(ws) { this.ws = ws; }
  async view() { return this.ws.view; }
  play(c, b) { this.ws.send({ type: 'play_card', card_instance_id: c.instance, target_bucket_id: b }); }
  special(target) { this.ws.send({ type: 'use_special', target }); }
  endTurn() { this.ws.send({ type: 'end_turn' }); }
  ping() { this.ws.send({ type: 'ping_reboot' }); }
  reload() { this.ws.send({ type: 'emergency_reload' }); }
  async hold(done) { this.ws.send({ type: 'cannon_hold', holding: true }); while (!done()) await sleep(30); this.ws.send({ type: 'cannon_hold', holding: false }); }
  agree() { this.ws.send({ type: 'ready', ready: true }); }
  launch(mission) { this.ws.send({ type: 'launch', mission }); }
  war(sel, msg) { this.ws.send(msg); }
  pick(i, phase) { this.ws.send(phase === 'card_draft' ? { type: 'draft_pick', choice: i } : { type: 'relic_vote', choice: i }); }
}

/** The play a crew that talks makes (the same judgement as the simulator's coordinated bots). */
function choose(v) {
  let best = null;
  const s = v.shared, bs = s.active_buckets.filter((b) => !b.cleared), slip = SLIPS.includes(s.total_turns);
  const reach = 2 * s.pilots.reduce((n, p) => n + (p.downed || p.holding ? 0 : p.actions), 0);
  const open = (b) => b.stages.filter((x) => !x.locked).flatMap((x) => x.slots).filter((x) => !x.filled_by).map((x) => x.symbol);
  for (const c of v.hand) for (const id of c.targets) {
    const b = bs.find((x) => x.id === id);
    if (!b || (b.kind === 'danger' && slip)) continue;
    // Icons land by nature first, then by the station's passive (see kaiju-sim's `landing`).
    const me = s.pilots[v.pilot], st = me.station;
    const pool = bs.flatMap((t) => open(t).map((x) => ({ id: t.id, kind: t.kind, x })));
    const take = (ok) => { const i = pool.findIndex(ok); return i < 0 ? null : pool.splice(i, 1)[0]; };
    let fits = 0, lost = 0, shells = 1;
    for (const x of [...c.symbols].sort((p, q) => (p === 'wild') - (q === 'wild'))) {
      const fit = (t) => x === 'wild' || t.x === x || t.x === 'wild';
      const any = (t) => fit(t) || me.wild_ready || (st === 'thrusters' && x === 'thrust' && t.kind === 'danger');
      const got = take((t) => t.id === id && fit(t)) ?? take((t) => t.id === id && any(t)) ?? take(any);
      if (!got) { lost++; continue; }
      if (got.id === id) fits++;
      if ((st === 'aegis' && x === 'shield' && got.kind === 'danger') || (st === 'blade_arm' && x === 'strike' && got.kind === 'part')) { if (take((t) => t.id === got.id && fit(t)) && got.id === id) fits++; }
      else if (st === 'artillery' && x === 'charge' && shells && take((t) => t.id !== got.id)) { shells--; fits += 0.7; }
    }
    if (!fits) continue;
    const urgent = b.kind === 'danger' ? (b.total - b.filled <= reach ? 30 : 8) : b.kind === 'reboot' ? 26 : 12 + (8 * b.filled) / b.total;
    const score = fits * urgent - lost * 14 - 6 * c.symbols.filter((x) => x === 'wild').length;
    if (!best || score > best.score) best = { score, c, id };
  }
  return best;
}
/** Is a hot Special worth an action right now? */
function worth(v, station) {
  const bs = v.shared.active_buckets.filter((b) => !b.cleared), left = (k) => bs.filter((b) => b.kind === k).reduce((n, b) => n + b.total - b.filled, 0);
  const slip = SLIPS.includes(v.shared.total_turns);
  if (station === 'aegis') return !slip && left('danger') >= 2;
  if (station === 'reactor') return bs.some((b) => b.kind === 'reboot') || v.shared.pilots.some((p) => !p.downed && p.cards_left <= 2) || v.shared.mode === 'training_sim' || !noted.has('surge') && v.shared.wave_index === 1 && !left('danger') && !!noted.add('surge');
  if (station === 'artillery') return bs.filter((b) => b.kind === 'part' || b.kind === 'core').length >= 2 || (!left('danger') && left('part') + left('core') > 0);
  return true;
}

/** The five waves in a row, without the War Room. */
const GAUNTLET = args.includes('--gauntlet');
let over = null, stop = false;
let browser, srv, tv;
const casts = [];
const wsAll = [];
const finish = async (code) => {
  await browser?.close().catch(() => {});
  srv?.stop();
  rmSync(ROOT, { recursive: true, force: true });
  process.exit(code);
};
process.on('SIGINT', () => finish(130));
const save = () => writeFileSync(join(OUT, 'meta.json'), JSON.stringify(meta));

try {
  srv = await startServer({ port: PORT, root: ROOT, flags: ['--seed', String(SEED)] });
  const made = await (await fetch(`${srv.base}/api/rooms`, { method: 'POST' })).json();
  const code = made.code;
  const seats = [];
  const phones = [];
  const join4 = async (from) => {
    for (const [name, station] of CREW.slice(from)) {
      const ws = new WsPilot(srv.base, code, name);
      await ws.opened;
      ws.send({ type: 'claim_station', station });
      const coat = PAINT[wsAll.length];
      if (coat) setTimeout(() => ws.send({ type: 'select_livery', livery_id: coat }), DRY ? 0 : 500 * K);
      wsAll.push(ws);
      seats.push(new Socket(ws));
      if (!DRY) await vs(650);
    }
  };
  if (DRY) {
    await join4(0);
    await sleep(200);
    wsAll[0].send({ type: 'set_briefing', enabled: false });
  } else {
    rmSync(OUT, { recursive: true, force: true });
    mkdirSync(OUT, { recursive: true });
    browser = await launch();
    tv = await browser.newPage();
    await tv.setViewport(TV_ONLY ? { width: 1920, height: 1080 } : { width: 1280, height: 720 });
    watch(tv, 'tv', meta.problems);
    await dilate(tv, K);
    await tv.goto(`${srv.base}/tv?q=high&room=${code}`);
    await until(() => tv.evaluate(() => window.__tv?.stats().ready && window.__tv.stats().loads === 0), 'the TV', 90000);
    await tv.mouse.click(300, 400);
    for (let i = 0; i < (TV_ONLY ? 0 : 2); i++) {
      const page = await (await browser.createBrowserContext()).newPage();
      await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
      watch(page, `phone${i + 1}`, meta.problems);
      await dilate(page, K, { touchDot: true });
      // Long enough on camera to be read.
      await autoDrop(page, 6000 + 900 * i);
      await page.goto(`${srv.base}/play?room=${code}`);
      await page.waitForSelector('.join input');
      phones.push(page);
    }
    for (const [page, dir] of [[tv, 'tv'], ...phones.map((p, i) => [p, `p${i}`])]) casts.push(await startCast(page, join(OUT, dir), { nth: K }));
    meta.t0 = Date.now();
    meta.tvClock = await tv.evaluate('window.__clock');

    chapter('LOBBY', 'SCAN AND JOIN', 'Phones scan the code on the TV, type a name and pick a station. Two phones are shown here; two more pilots play off camera.');
    await vs(2200);
    for (const [i, page] of phones.entries()) {
      const [name, station] = CREW[i];
      await tap(page, '.join input');
      for (const ch of name) { await page.keyboard.type(ch); await vs(90); }
      await tap(page, '[data-action=join]');
      await page.waitForSelector(`[data-station=${station}]`);
      await vs(500);
      await tap(page, `[data-station=${station}]`);
      await page.waitForSelector('.station.on, [data-screen=loadout]');
      mark('join');
      seats.push(new Phone(page));
      await vs(400);
    }
    await join4(phones.length);
    if (TV_ONLY) wsAll[0].send({ type: 'set_briefing', enabled: false });
    await vs(1500);
  }

  const ws = wsAll[0];
  const shared = () => ws.view?.shared;
  const left = () => ws.timer.untimed ? 99 : (ws.timer.remaining_ms - (ws.timer.teaching || ws.timer.paused || ws.timer.holding ? 0 : Date.now() - ws.timerAt)) / K;
  const WAVES = [
    ['HARBOR BREACH', 'WAVE 1 · RAZORMAW SCOUT', 'Every card shows icons. Drop it on a target that needs them. Red targets are attacks: fill them before the clock runs out or the mech in the red laser loses a plate.'],
    ['HARBOR SQUALL', 'WAVE 2 · TRENCH-HOUND', 'Low, armored, and less time on the clock. Gold targets break parts off; with every part gone the core is open.'],
    ['DOWNTOWN', 'WAVE 3 · IRONBACK SIEGEBREAKER', 'Armor. Icons behind a padlock cannot be filled until the ones in front of it are.'],
    ['BLACKOUT', 'WAVE 4 · VOLT-SHRIKE', 'In its second phase two red attacks land at once, so the crew has to split up and talk.'],
    ['CALDERA', 'WAVE 5 · KRAKEN-ZERO APEX', 'The final wave: padlocks, double attacks and a 22-second clock.'],
  ];
  let wave = 0, phase = '', turn = 0, seen = 0, battles = 0;

  const director = async () => {
    while (!over && !stop) {
      const s = shared();
      if (!s) { await sleep(20); continue; }
      if (s.phase !== phase) {
        phase = s.phase;
        if (phase === 'briefing') { chapter('BRIEFING', 'THREE SLIDES OF RULES', 'The Commander reads each one out. The next slide comes when every phone has said GOT IT.'); mark('briefing'); }
        if (phase === 'combat_turn' && s.mode === 'training_sim' && !meta.marks.sim) { chapter('TRAINING SIM', 'FOUR SAFE STEPS', 'Block for a squadmate, break, fire a Special, fire the Squad Cannon, against a hologram that cannot hurt anybody.'); mark('sim'); }
        if (phase === 'wave_victory' && s.mode === 'training_sim') chapter('TRAINING SIM', 'SIMULATION COMPLETE', 'Back to the lobby when everybody has agreed, with the real mission lined up.');
        else if (phase === 'wave_victory' && !s.won) { chapter(s.war ? `${s.war.deployment?.place ?? 'SECTOR'} HELD` : `WAVE ${s.wave_index} CLEARED`, 'A MOMENT FOR THE SQUAD', 'The camera circles until every pilot has tapped CONTINUE.'); mark('victory'); }
        if (phase === 'wave_victory' && s.mode !== 'training_sim' && ++battles === BATTLES) { await vs(DRY ? 0 : 7500); stop = true; break; }
        if (phase === 'wave_victory' && TV_ONLY && !FULL) { await vs(DRY ? 0 : 7500); stop = true; break; }
        if (phase === 'war_room') { const w = s.war; chapter('WAR ROOM', w.finale ? 'THE APEX IS HERE' : `DROP ${w.drop} OF ${w.drops}`, 'Several breaches, one squad. Everyone votes on a phone; what is left alone mutates, then goes dark.'); mark(`war${w.drop}`); }
        if (phase === 'card_draft') { chapter('HANGAR', 'GRAB A CARD', 'Everyone picks one of three new cards on their own phone. Every mech is repaired by one heart, and a downed mech comes back with one.'); mark('draft'); }
        if (phase === 'relic_vote') { chapter('HANGAR', 'RELIC VOTE', 'The crew votes on one upgrade for everybody. It bolts onto one of the mechs.'); mark('relic'); }
        if (phase === 'defeat' || (phase === 'wave_victory' && s.won)) {
          over = s;
          chapter(s.won ? 'APEX DOWN' : s.war ? `REACHED DROP ${s.war.drop}` : `REACHED WAVE ${s.wave_index}`, s.won ? 'MISSION COMPLETE' : 'DEFEAT', s.won ? (s.war ? 'Four drops and the apex, in one night.' : 'All five waves cleared.') : 'Every mech is down. The same crew goes straight back to the lobby.');
          mark('end');
        }
      }
      if (phase === 'combat_turn' && s.war && `d${s.war.drop}${s.war.deployment?.kind}` !== wave) {
        wave = `d${s.war.drop}${s.war.deployment?.kind}`;
        const d = s.war.deployment, k = s.kaiju;
        chapter(d.place, k.name, d.kind === 'base_defense' ? 'Doom reached four: they hit the base itself. Holding it buys two pips back.' : [k.strain && `${k.strain.toUpperCase()} STRAIN.`, d.mod_name && `${d.mod_name}: ${d.mod_text}.`].filter(Boolean).join(' ') || 'Block red. Break gold.');
        mark(`drop${s.war.drop}${d.kind === 'base_defense' ? 'base' : ''}`);
        if (!DRY) { meta.audio = await tv.evaluate('window.__audioLog'); save(); }
      } else if (phase === 'combat_turn' && s.mode !== 'training_sim' && !s.war && s.wave_index !== wave) {
        wave = s.wave_index;
        if (UNTIL && wave > UNTIL) { stop = true; break; }
        chapter(...WAVES[wave - 1]);
        mark(`wave${wave}`);
        if (!DRY) { meta.audio = await tv.evaluate('window.__audioLog'); save(); }
      }
      if (s.total_turns !== turn) { turn = s.total_turns; log(`turn ${turn}: wave ${s.wave_index}, hearts ${s.pilots.map((p) => p.plates).join('/')}`); }
      for (; seen < ws.events.length; seen++) {
        const e = ws.events[seen];
        if (/^(enemy_attack|chest_cannon_fired|special_used|phase2_triggered|emergency_reload|core_destroyed|mech_downed|mech_rebooted|jit_callout)$/.test(e.type)) log(`   ${e.type} ${e.name ?? e.id ?? e.special ?? ''}`);
        if (e.type === 'card_played') { mark('cards'); if (e.fills?.some((f) => f.spilled)) note('spill', 'SPILL', 'Icons that do not fit the target jump to another one that needs them. Nothing useful is wasted.'); }
        if (e.type === 'jit_callout') note('lesson', 'LESSONS ON THE SPOT', 'The first time something new happens, the clock freezes and the Commander explains it.');
        if (e.type === 'special_used') note('special', 'STATION SPECIAL', 'Three cards charge it, one tap fires it. Every station has a different one.');
        if (e.type === 'danger_blocked') log(`   blocked ${e.defense}`), note('block', 'BLOCKED', 'A full red target stops that attack.');
        if (e.type === 'enemy_attack') note('hit', 'HEART LOST', 'An unfilled red target costs the marked mech one of its three hearts. At zero it goes down.');
        if (e.type === 'part_broken') note('break', 'PART BREAK', 'A full gold target tears that part off, in the style of the station that finished it.');
        if (e.type === 'stage_unlocked') note('lock', 'PADLOCK SMASHED', 'The front icons are in, so the rest of the target opens.');
        if (e.type === 'mech_downed') note('down', 'MECH DOWN', 'That pilot can only call for help. Any icons on the cyan REBOOT target bring the mech back.');
        if (e.type === 'mech_rebooted') note('reboot', 'REBOOTED', 'Back in the fight with one heart.');
        if (e.type === 'phase2_triggered') note('phase2', 'PHASE 2', 'The Kaiju is enraged, and the music with it.');
        if (e.type === 'core_shattered') note('cannon', 'SQUAD CONVERGENCE', 'The core is open. Everyone holds their phone together and every standing mech fires into it.');
        if (e.type === 'emergency_reload') note('reload', 'EMERGENCY RELOAD', 'Out of cards? Trade one of your own hearts for a fresh deck.');
      }
      await sleep(25);
    }
  };

  const pilot = async (i) => {
    const seat = seats[i];
    let rnd = SEED * 97 + i * 31;
    const jitter = () => (rnd = (rnd * 16807) % 2147483647) / 2147483647;
    let picked = '', wasTurn = -1, agreedAt = '', sims = args.includes('--sim') ? 1 : 0;
    while (!over && !stop) {
      const s = shared();
      const v = await seat.view();
      if (!s || !v) { await sleep(40); continue; }
      const t = ws.timer;
      const c = ws.crew;
      if (s.phase === 'lobby' || s.phase === 'briefing' || s.phase === 'wave_victory') {
        // Everybody says yes in their own time; the first pilot picks the mission.
        const key = `${s.phase}${s.wave_index}${s.total_turns}${t.slide ?? ''}${s.sim_done}`;
        const alone = seats.length < CREW.length;
        if (!alone && !c.locked_ms && !c.ready[i] && agreedAt !== key) {
          await vs((s.phase === 'wave_victory' ? 5200 : 500) + 480 * i + 500 * jitter());
          await seat.agree({ lobby: 'ready', briefing: 'got-it', wave_victory: 'continue' }[s.phase]);
          agreedAt = key;
        } else if (s.phase === 'lobby' && i === 0 && c.ready.length === CREW.length && c.ready.every(Boolean) && !c.mission) {
          await vs(1400);
          await seat.launch(sims && !s.sim_done ? 'sim' : GAUNTLET ? 'gauntlet' : 'live');
          await vs(400);
        }
        await sleep(50);
        continue;
      }
      if (s.phase === 'war_room') {
        const w = s.war, me = w.pilots[v.pilot], key = `${w.drop}${s.total_turns}`;
        if (w.deployment || c.locked_ms > 0) { await sleep(60); continue; }
        if (!me.prepped) {
          await vs(1900 + 500 * i);
          if (w.prep === 'relic') await seat.war('[data-offer="0"]', { type: 'relic_vote', choice: 0 });
          else if (v.draft_picked == null) { const n = Math.floor(jitter() * v.draft_offers.length); await seat.war(`[data-offer="${n}"]`, { type: 'draft_pick', choice: n }); }
          else await seat.war('[data-carrier="0"]', { type: 'prototype_vote', to: 0 });
          await vs(300);
        } else if (picked !== key) {
          await vs(2600 + 900 * i);
          const open = w.sectors.filter((x) => x.breach), goal = open.find((x) => x.breach.blackout_risk) ?? open[0];
          if (me.action?.ready && v.station !== 'aegis' && w.drop > 1) { await seat.war('[data-action=map-action]', { type: 'map_action' }); await vs(700); }
          await seat.war(`[data-sector=${goal.id}]`, { type: 'sector_vote', sector: goal.id });
          picked = key;
        }
        await sleep(60);
        continue;
      }
      if (s.phase === 'card_draft' || s.phase === 'relic_vote') {
        const key = `${s.phase}${s.wave_index}`;
        if (picked !== key) { await vs(2200 + 700 * i); await seat.pick(s.phase === 'relic_vote' ? 0 : Math.floor(jitter() * 3), s.phase); picked = key; }
        await sleep(60);
        continue;
      }
      if (s.phase === 'chest_cannon') {
        await vs(1700 + 260 * i);
        await seat.hold(() => over || stop || shared().phase !== 'chest_cannon');
        continue;
      }
      if (s.phase !== 'combat_turn' || t.holding || t.teaching || t.snap || t.scan_ms > 0 || t.paused) { await sleep(40); continue; }
      if (s.total_turns !== wasTurn) { wasTurn = s.total_turns; await vs(PACE * (700 + 350 * i + 300 * jitter())); continue; } // look at the board first
      const mech = s.pilots[v.pilot];
      if (mech.downed) { await vs(900); if (shared().phase === 'combat_turn') await seat.ping(); await vs(4000); continue; }
      if (!mech.actions || mech.holding) { await sleep(60); continue; }
      if (v.special?.usable && worth(v, v.station)) { await seat.special(v.special.targets[0] ?? null, v.special.targets.length > 1); await vs(900 + 400 * jitter()); continue; }
      if (v.can_reload && v.out_of_cards) { if (mech.plates > 1) { await vs(500); await seat.reload(); } await vs(800); continue; }
      const p = choose(v);
      if (!p && left() > 0.5) { await vs(900); if (shared().phase === 'combat_turn') await seat.endTurn(); await vs(700); continue; }
      if (p && left() > 0.5) await seat.play(p.c, p.id);
      await vs(PACE * ((p ? (seat instanceof Phone ? 850 : 1350) : 350) + 500 * jitter()));
    }
  };
  await Promise.all([director(), ...seats.map((_, i) => pilot(i))]);
  if (over) log(`${over.phase} at wave ${over.wave_index}, ${over.total_turns} turns, hearts ${over.pilots.map((p) => p.plates).join('/')}`);
  if (!DRY) {
    await vs(over ? 9000 : 500);
    meta.end = Date.now();
    meta.result = over && { phase: over.phase, wave: over.wave_index, plates: over.pilots.map((p) => p.plates), turns: over.total_turns };
    meta.audio = await tv.evaluate('window.__audioLog');
    meta.tvErrors = await tv.evaluate('window.__tv.errors()');
    meta.voice = await tv.evaluate('window.__tv.voice().log');
    for (const c of casts) await c.stop();
    save();
    const secs = (meta.end - meta.t0) / 1000 / K;
    log(`captured ${secs.toFixed(0)}s: tv ${(casts[0].frames / secs).toFixed(1)} fps, phones ${casts.slice(1).map((c) => (c.frames / secs).toFixed(1)).join('/')}; warnings ${meta.warnings.length}, page problems ${meta.problems.length}, stage errors ${meta.tvErrors.length}`);
    for (const p of [...new Set([...meta.problems, ...meta.tvErrors])].slice(0, 8)) log('problem:', p);
  }
} catch (e) {
  console.error('demo crashed:', e.stack ?? e, srv?.log().split('\n').slice(-5).join('\n'));
  meta.end = Date.now();
  if (!DRY) save();
  await finish(1);
}
await finish(0);
