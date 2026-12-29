#!/usr/bin/env node
// A whole evening in one go: one /tv page and two /play phones play all five waves at real speed
// against the staged build (`node scripts/stage.mjs` first), then agree to go back to the lobby.
//   npm run e2e [-- --plates 9 --port 8853]
// Real timers, so it takes about six minutes. A scratch copy of content/ gives the crew a tougher
// hull (`--plates`) so they see every wave; decks and buckets are the real ones.
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { agree, deploy, fireCannon, joinPhone, launch, sleep, startServer, until, view, watch } from './lib/session.mjs';
import { doorsHome, judgeTv, watchTv } from './lib/sample.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const WORK = resolve(new URL('../../demo/work', import.meta.url).pathname);
const STAGE = join(WORK, 'stage'), ROOT = join(WORK, 'stage-e2e'), OUT = join(WORK, 'e2e');
rmSync(ROOT, { recursive: true, force: true });
rmSync(OUT, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
mkdirSync(OUT, { recursive: true });
for (const n of ['web', 'assets', 'presets']) symlinkSync(join(STAGE, n), join(ROOT, n));
cpSync(join(STAGE, 'content'), join(ROOT, 'content'), { recursive: true, dereference: true });
const balance = JSON.parse(readFileSync(join(ROOT, 'content/balance.json')));
balance.max_plates = +opt('--plates', 9);
writeFileSync(join(ROOT, 'content/balance.json'), JSON.stringify(balance));

const problems = [];
const ok = (c, what) => { console.log(`${c ? '  ok  ' : ' FAIL '} ${what}`); if (!c) problems.push(what); };
const srv = await startServer({ port: +opt('--port', 8853), root: ROOT, flags: ['--seed', opt('--seed', '11')] });
const browser = await launch();
const t0 = Date.now();
const log = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s ${s}`);
try {
  const tv = await browser.newPage();
  await tv.setViewport({ width: 1600, height: 900 });
  watch(tv, 'tv', problems);
  await tv.goto(`${srv.base}/tv`);
  // The bare /tv page makes a room and moves to it.
  const code = await until(() => new URL(tv.url()).searchParams.get('room'), 'a room code');
  await sleep(500);
  await until(() => tv.evaluate(() => window.__tv?.stats().ready), 'the TV', 60000);
  await tv.mouse.click(300, 400);
  const shot = (n) => tv.screenshot({ path: join(OUT, `${n}.jpg`), type: 'jpeg', quality: 80 });
  await watchTv(tv);
  // Sampled inside the page every frame, so slow round trips cannot hide anything.
  await tv.evaluate(() => {
    const s = (window.__e2e = { lessons: {}, minDuck: 1, longest: 0, slow: 0, frames: 0, last: 0, waves: {}, off: {}, turn: 0, turnAt: 0 });
    const tick = (t) => {
      requestAnimationFrame(tick);
      const v = window.__tv.voice();
      if (v.speaking && v.duck != null) s.minDuck = Math.min(s.minDuck, v.duck);
      const title = document.querySelector('.teach.on h1')?.textContent;
      const clock = parseFloat(document.querySelector('.clock')?.textContent ?? '');
      if (title) { const l = (s.lessons[title] ??= { from: t, to: t, a: clock, b: clock }); l.to = t; l.b = clock; }
      const fighting = window.__tv.stats().layout === 'battle' && !window.__tv.stats().deploying;
      if (s.last && fighting) { const dt = t - s.last; const w = (s.waves[window.__tv.view()?.wave_index] ??= { n: 0, ms: 0 }); w.n++; w.ms += dt; s.frames++; if (dt > 34) s.slow++; s.longest = Math.max(s.longest, dt); }
      s.last = fighting ? t : 0;
      // How long into each planning turn the Kaiju stays behind the bucket column.
      const view = window.__tv.view(), turn = view?.phase === 'combat_turn' && fighting ? view.total_turns : 0;
      if (turn !== s.turn) { s.turn = turn; s.turnAt = t; }
      if (turn && s.frames % 6 === 0) { const x1 = window.__tv.framing()?.kaiju.x1; if (x1 > 0.83) s.off[`w${view.wave_index}t${turn}`] = [Math.round(t - s.turnAt), +x1.toFixed(2)]; }
    };
    requestAnimationFrame(tick);
  });

  const a = await joinPhone(browser, srv.base, code, 'NOVA', 'blade_arm', problems);
  const b = await joinPhone(browser, srv.base, code, 'JETT', 'aegis', problems, { width: 360, height: 740 });
  const phones = [a, b];
  await sleep(800);
  await shot('0-lobby');
  const phaseOf = async () => (await view(a)).shared.phase;
  await deploy(phones, 'live', async () => { await sleep(3500); ok((await phaseOf()) === 'lobby', 'one READY launches nothing'); });
  await a.waitForSelector('[data-screen=briefing]');
  ok(await until(() => tv.evaluate(() => !!document.querySelector('.brief.on h1')), 'the briefing', 4000), 'the briefing plays on the TV');
  ok((await Promise.all(phones.map((q) => q.evaluate(() => document.querySelector('[data-screen]').dataset.screen)))).every((x) => x === 'briefing'), 'every phone says to watch the TV');
  ok(!!(await a.$('[data-action=force]')) && !(await b.$('[data-action=force]')), 'only the host has the escape hatch');
  const b0 = Date.now(), slideOf = () => a.evaluate(() => window.__kc.frame().timer.slide);
  for (let n = 0; n < 3; n++) {
    await until(async () => (await slideOf()) === n, `slide ${n + 1}`, 6000);
    const s0 = Date.now();
    await sleep(2600);
    await shot(`0-briefing-${n + 1}`);
    await agree(phones, 'got-it', async () => { if (n === 0) { await sleep(2500); await shot('0-briefing-one-got-it'); } ok((await slideOf()) === n, `one GOT IT keeps slide ${n + 1}`); });
    const line = await tv.evaluate((id) => window.__tv.voice().log.findLast((l) => l.id === id) ?? null, `briefing_${n + 1}`);
    ok(!!line && !line.cut, `slide ${n + 1}: the Commander finished (${((Date.now() - s0) / 1000).toFixed(1)} s up)`);
  }
  await a.waitForSelector('[data-screen=combat]', { timeout: 40000 });
  log(`briefing took ${((Date.now() - b0) / 1000).toFixed(1)}s`);

  const opened = new Set(), clocks = [], seen = new Set(), holds = [], waves = new Set(), shots = new Set(), frames = [];
  let taught = '', over = null, victories = 0, waveAt = 0;
  const end = Date.now() + 14 * 60000;
  while (Date.now() < end && !over) {
    for (const p of phones) {
      const v = await view(p);
      const f = await p.evaluate(() => window.__kc.frame().timer);
      const ph = v.shared.phase, wave = v.shared.wave_index;
      if (ph === 'defeat') { over = v.shared; break; }
      if (ph === 'wave_victory') {
        const key = `victory-${wave}`;
        await until(() => tv.evaluate(() => window.__tv.swoop().on), 'the victory shot', 9000);
        for (let i = 0; i < (wave === 1 ? 6 : 2); i++) { await sleep(wave === 1 ? 2200 : 1400); await shot(`${key}-${i}`); }
        if (v.shared.won) { over = v.shared; break; }
        await agree(phones, 'continue', async () => { await sleep(1800); ok((await phaseOf()) === 'wave_victory', `wave ${wave}: one CONTINUE moves nobody`); });
        await until(async () => (await phaseOf()) !== 'wave_victory', 'the doors', 4000);
        victories++;
        continue;
      }
      if (f.teaching) {
        const s = await tv.evaluate(() => document.querySelector('.teach.on h1')?.textContent ?? '');
        if (s && s !== taught) { taught = s; log(`lesson: ${s}`); await sleep(500); await shot(`lesson-${s.replace(/\W+/g, '-').toLowerCase()}`); }
        continue;
      }
      if (ph === 'card_draft' || ph === 'relic_vote') {
        if (!opened.has(wave)) { opened.add(wave); clocks.push(f.total_ms - f.remaining_ms); }
        if (!seen.has(ph)) { seen.add(ph); await sleep(600); await shot(ph); }
        await p.evaluate(() => { if (!document.querySelector('.offer.sel, .relic.sel')) document.querySelector('[data-offer="0"]')?.click(); });
        continue;
      }
      if (ph === 'chest_cannon') {
        const first = !seen.has('cannon');
        seen.add('cannon');
        await sleep(first ? 1800 : 900);
        holds.push(await fireCannon(phones, async () => { if (first) await shot('cannon-1-charge'); }));
        if (first) for (const [i, ms] of [350, 300, 500, 900].entries()) { await sleep(ms); await shot(`cannon-2-fire-${i}`); }
        continue;
      }
      if (ph !== 'combat_turn' || f.holding || f.snap || f.scan_ms > 0) continue;
      if (!waves.has(wave)) {
        waves.add(wave);
        waveAt = Date.now();
        const s = await tv.evaluate(() => window.__tv.stats());
        log(`wave ${wave}: ${s.kaiju} in ${s.arena}`);
      }
      if (!shots.has(wave) && Date.now() - waveAt > 1500) {
        shots.add(wave);
        const badge = await tv.evaluate(() => document.querySelector('.wave').textContent);
        ok(badge.startsWith(`WAVE ${wave}/5`), `badge ${badge}`);
        await shot(`wave-${wave}`);
        const fr = await tv.evaluate(() => { const x = window.__tv.framing(), s = window.__tv.stats(); return { titan: [x.titan.x0, x.titan.x1], kaiju: [x.kaiju.x0, x.kaiju.x1], gap: s.duelGap, x: [window.__tv.titanX(), window.__tv.kaijuX()], orbit: s.orbit, framed: s.framed, cam: s.camera }; });
        frames.push([wave, fr]);
      }
      if (v.special?.usable && (await p.evaluate(() => { const e = document.querySelector('[data-action=special]:not(:disabled)'); e?.click(); return !!e; }))) { seen.add('special'); await sleep(250); continue; }
      if (v.can_reload && v.out_of_cards) {
        const plates = v.shared.hull_plates;
        await sleep(300);
        if (await p.evaluate(() => { const e = document.querySelector('[data-action=reload]:not(:disabled)'); e?.click(); return !!e; })) {
          await sleep(200);
          const n = await view(p);
          if (!seen.has('reload')) ok(n.cards_left > 0 && n.shared.hull_plates < plates, `Emergency Reload costs a plate and refills the deck (${plates} -> ${n.shared.hull_plates}, ${n.cards_left} cards)`);
          seen.add('reload');
        }
        continue;
      }
      // Red first. In wave 1 the crew leaves the core alone until somebody has run dry, to reach that lesson.
      const kind = (id) => v.shared.active_buckets.find((x) => x.id === id)?.kind;
      const rank = (id) => ({ danger: 0, part: 1, core: 2 })[kind(id)];
      let best = null;
      for (const c of v.hand) for (const t of c.targets) {
        if (wave === 1 && !seen.has('reload') && kind(t) === 'core') continue;
        if (!best || rank(t) < rank(best.t)) best = { c: c.instance, t };
      }
      if (best) await p.evaluate((m) => window.__kc.send(m), { type: 'play_card', card_instance_id: best.c, target_bucket_id: best.t });
    }
    await sleep(320);
  }
  ok(!!over, 'the run reached an end');
  log(`${over?.phase} after ${over?.total_turns} turns, ${over?.hull_plates} plates left`);
  await sleep(2500);
  await shot('end');
  ok(clocks.length === 4 && clocks.every((x) => x < 900), `hangar clocks were full when the phones opened (${clocks.map((x) => Math.round(x)).join(', ')} ms used)`);
  ok(waves.size === 5, `all five waves were played (${[...waves].join(' ')})`);
  for (const s of ['special', 'cannon', 'reload', 'card_draft', 'relic_vote']) ok(seen.has(s), `seen: ${s}`);
  const r = await tv.evaluate(() => ({ ...window.__e2e, stats: window.__tv.stats(), errors: window.__tv.errors(), log: window.__tv.voice().log, gl: window.__tv.gl() }));
  for (const [t, l] of Object.entries(r.lessons)) ok(Math.abs(l.a - l.b) < 0.11 && l.to - l.from > 4000 && l.to - l.from < 10600, `${t} froze the clock at ${l.a} for ${((l.to - l.from) / 1000).toFixed(1)}s`);
  ok(Object.keys(r.lessons).length === 5, `all five lessons, once each (${Object.keys(r.lessons).join(', ')})`);
  ok(r.log.every((l, i) => !i || l.at >= r.log[i - 1].until - 5), `no overlap in ${r.log.length} spoken lines`);
  ok(Math.abs(20 * Math.log10(r.minDuck) + 11) < 1, `music ducks ${(20 * Math.log10(r.minDuck)).toFixed(1)} dB under the voice`);
  await judgeTv(tv, ok, { waves: waves.size });
  ok(victories === 4, `${victories} times through the doors by agreement`);
  console.log('last moment behind the buckets, ms into the turn:', JSON.stringify(r.off));
  for (const [w, f] of frames) ok(f.kaiju[1] <= 0.82 && f.kaiju[0] > f.titan[1], `wave ${w} framing ${JSON.stringify(f, (_, v) => (typeof v === 'number' ? +v.toFixed(2) : v))}`);
  const fps = Object.fromEntries(Object.entries(r.waves).map(([w, x]) => [w, +((1000 * x.n) / x.ms).toFixed(1)]));
  ok(Object.values(fps).every((x) => x >= 55), `fps by wave ${JSON.stringify(fps)}; ${r.slow} of ${r.frames} battle frames over 34 ms, longest ${r.longest.toFixed(0)} ms`);
  ok(!r.errors.length, `no stage errors ${r.errors.slice(0, 3).join(' | ')}`);
  console.log(`breaks ${r.stats.partBreaks} parries ${r.stats.perfectBlocks} cannon shots ${r.stats.cannons} (held ${holds.join(', ')} ms) padlocks ${r.stats.unlocks} textures ${r.gl.textures} geometries ${r.gl.geometries}`);

  await agree(phones, 'continue', async () => { await sleep(1500); ok((await phaseOf()) === over.phase, 'one RETURN TO LOBBY moves nobody'); });
  await a.waitForSelector('[data-action=ready]', { timeout: 10000 });
  ok(!(await view(a)).shared.briefing_enabled, 'back in the lobby with the briefing off');
  await sleep(1500);
  await doorsHome(tv, ok);
  await deploy(phones, 'live');
  await until(async () => { const s = await tv.evaluate(() => window.__tv.stats()); return s.kaiju === 'razormaw_scout' && !s.deploying; }, 'wave 1 again on the TV', 30000);
  await sleep(1500);
  await shot('again');
  ok((await view(a)).shared.wave_index === 1, 'the next run starts at wave 1');
} catch (e) { problems.push(e.message); }
await browser.close();
srv.stop();
const bad = [...new Set(problems)];
console.log(bad.length ? `E2E FAILED\n${bad.slice(0, 12).join('\n')}` : 'E2E PASSED');
process.exit(bad.length ? 1 : 0);
