#!/usr/bin/env node
// The TV sandbox, part by part: `node scripts/tv-check.mjs teach|battle|waves|outro`. Shots go to demo/work/tv/.
// One browser at a time: two at once overload the GPU and the timings stop meaning anything.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { launch, sleep, startServer, until, watch } from './lib/session.mjs';

const SLOTS = ['melee_clash', 'shield_grapple', 'part_break', 'chest_cannon', 'foot_dust'];
const part = process.argv[2] ?? 'battle';
const OUT = new URL('../../demo/work/tv/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const problems = [];
const ok = (c, what) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) problems.push(what); };
const srv = await startServer({ port: 8852 });
const browser = await launch();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 900 });
  watch(page, 'tv', problems);
  // `vfx --efk some/effect.efk`: every slot plays that file through Effekseer, without touching the assets.
  const efk = process.argv.includes('--efk') ? process.argv[process.argv.indexOf('--efk') + 1] : null;
  if (efk) {
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      const path = decodeURIComponent(new URL(r.url()).pathname);
      if (path === '/assets/vfx/vfx-manifest.json') return r.respond({ contentType: 'application/json', body: JSON.stringify({ slots: Object.fromEntries(SLOTS.map((k) => [k, { file: `/assets/vfx/${basename(efk)}` }])) }) });
      const f = path.startsWith('/assets/vfx/') && join(dirname(efk), path.slice(12));
      return f && !path.includes('..') && existsSync(f) ? r.respond({ body: readFileSync(f), contentType: 'application/octet-stream' }) : r.continue();
    });
  }
  await page.goto(`${srv.base}/tv?demo=climax&panel=${process.argv.includes('--panel') ? 1 : 0}`);
  const stats = () => page.evaluate(() => window.__tv?.stats());
  const calm = (what, ms = 40000) => until(async () => { const s = await stats(); return s && s.ready && !s.deploying && !s.busy && !s.queue && !s.loads && !(await page.evaluate(() => window.__demo.busy())); }, what, ms);
  const run = (n) => page.evaluate((x) => { const k = window.__demo.list().find((y) => y.startsWith(x)); if (!k) throw new Error(`no trigger ${x}`); void window.__demo.run(k); }, n);
  const shot = (n) => page.screenshot({ path: `${OUT}${n}.jpg`, quality: 82, type: 'jpeg' });
  await calm('the stage', 60000);
  await page.mouse.click(400, 500);
  await sleep(700);
  const only = process.argv[3];

  if (part === 'teach') {
    await until(() => page.evaluate(() => window.__tv.music()), 'music', 10000);
    await run('Play 3-Slide');
    for (let i = 1; i <= 3; i++) { await until(() => page.evaluate((n) => window.__tv.voice().speaking === `briefing_${n}`, i), `slide ${i}`, 20000); await sleep(2700); await shot(`brief-${i}`); }
    await until(() => page.evaluate(() => !window.__demo.busy()), 'the briefing to end', 25000);
    await run('Test All JIT');
    let lowest = 1, seen = '';
    const end = Date.now() + 170000; // every line in turn: about two minutes
    await sleep(600);
    while (Date.now() < end && await page.evaluate(() => window.__demo.busy())) {
      const s = await page.evaluate(() => ({ v: window.__tv.voice(), t: document.querySelector('.teach h1')?.textContent, spot: !!document.querySelector('.teach .spot')?.offsetWidth, cap: document.querySelector('.caption.on')?.textContent }));
      if (s.v.speaking) lowest = Math.min(lowest, s.v.duck);
      if (s.t && s.t !== seen) { seen = s.t; await sleep(450); await shot(`jit-${seen.replace(/\W+/g, '-').toLowerCase()}`); ok(s.spot, `spotlight for ${seen}`); }
      await sleep(90);
    }
    const v = await page.evaluate(() => window.__tv.voice());
    const LINES = JSON.parse(readFileSync(new URL('../../assets/voice/commander-lines.json', import.meta.url), 'utf8')).lines.length;
    const over = v.log.filter((l, i) => i && l.at < v.log[i - 1].until - 5);
    ok(over.length === 0, `no two of the ${v.log.length} lines overlap`);
    ok(new Set(v.log.map((l) => l.id)).size === LINES, `all ${LINES} lines played (${new Set(v.log.map((l) => l.id)).size})`);
    // A lesson arriving over combat chatter: a clean fade and a gap early on, or the last half second is let run.
    for (const late of [false, true]) {
      await sleep(7500);
      const [cut, next] = await page.evaluate(async (late) => {
        const tv = window.__tv, wait = (ms) => new Promise((r) => setTimeout(r, ms));
        tv.say('hull_lost');
        await wait(60);
        const line = tv.voice().log.at(-1);
        await wait(late ? line.until - performance.now() - 300 : 500);
        tv.say(late ? 'jit_first_deck_empty' : 'jit_first_special');
        await wait(900);
        return tv.voice().log.slice(-2);
      }, late);
      ok(cut.id === 'hull_lost' && !!cut.cut === !late && next.at - cut.until >= (late ? 0 : 200) && next.at - cut.until < 460, `${late ? 'nearly finished bark runs out' : 'bark fades out'}, lesson ${(next.at - cut.until).toFixed(0)} ms later`);
    }
    ok(v.last.source === 'clip', 'recorded clips are used');
    ok(Math.abs(20 * Math.log10(lowest) + 11) < 1, `music ducks ${(20 * Math.log10(lowest)).toFixed(1)} dB under the voice`);
    await until(() => page.evaluate(() => !window.__tv.voice().speaking), 'silence', 10000);
    await sleep(500);
    ok((await page.evaluate(() => window.__tv.voice().duck)) > 0.95, 'music is back up after the last line');
  }

  if (part === 'vfx') {
    const vfx = async () => (await stats()).vfx;
    ok(Object.values((await vfx()).sources).every((x) => x === (efk ? 'effekseer' : 'procedural')), `sources: ${JSON.stringify((await vfx()).sources)}`);
    ok(Math.abs((await vfx()).speed - 0.2) < 0.01, `bullet-time plays effects at ${(await vfx()).speed}`);
    let most = 0;
    for (const k of SLOTS) {
      const before = (await vfx()).played[k] ?? 0;
      await page.evaluate((x) => window.__demo.vfx(x), k);
      await sleep(160);
      most = Math.max(most, (await vfx()).effekseer);
      await shot(`vfx-${k}${efk ? '-efk' : ''}`);
      ok(((await vfx()).played[k] ?? 0) > before, `${k} played`);
      await sleep(1200);
    }
    if (efk) ok(most > 0, `Effekseer drew ${most} effect(s) at once`);
  }

  if (part === 'battle') {
    const steps = {
      'Slash Impact': [700, 1500, 2100], 'Full Volley': [2600], 'Unlock Padlock': [180, 500], 'Special + Spill': [250, 1450], 'Dual Danger': [2200],
      'Perfect Block': [2900], 'Part Break': [1700, 2000, 2300, 2700, 3200], 'Aegis Intercept': [1500, 1900, 2400], 'Heart Lost': [2300], 'Mech Down': [2300, 3600], Reboot: [1500], Rampage: [2300], 'Fire Chest': [3200, 4600, 5700, 6500, 7300, 8000, 8600, 9400, 10400], Victory: [900, 2500, 5000],
    };
    for (const [name, at] of Object.entries(steps)) {
      if (only && !name.startsWith(only)) continue;
      if (name === 'Fire Chest' || name === 'Part Break') { await run('Fresh Wave'); await sleep(300); await calm('a fresh wave'); }
      await run(name);
      let t = 0;
      for (const [i, ms] of at.entries()) { await sleep(ms - t); t = ms; await shot(`${name.replace(/\W+/g, '-').toLowerCase()}-${i + 1}`); }
      await calm(name, 20000).catch((e) => problems.push(e.message));
    }
    const s = await stats();
    ok(s.partBreaks >= 1 && s.perfectBlocks >= 1 && s.cannons >= 1 && s.unlocks >= 1, `beats seen: ${s.partBreaks} breaks, ${s.perfectBlocks} parries, ${s.cannons} cannon shots, ${s.unlocks} padlocks`);
  }

  // The part-break close-up on each body: `tv-check.mjs breaks`.
  if (part === 'breaks') {
    for (const w of [1, 3, 5]) {
      await run(`Wave ${w} Preview`);
      await sleep(400);
      await calm(`wave ${w}`, 60000);
      const was = (await stats()).partBreaks;
      await run('Part Break');
      await until(async () => (await stats()).partBreaks > was || (await page.evaluate(() => window.__tv.view()?.phase)) === 'turn_climax', 'the climax', 15000);
      for (let i = 0; i < 5; i++) { await sleep(i ? 500 : 800); await shot(`break-w${w}-${i}`); }
      await calm(`wave ${w} break`, 20000);
    }
  }

  // End of a wave: beam from the reactor to the Core, Kaiju facing the Titan, doors over the scene swap.
  if (part === 'outro') {
    for (const w of [1, 2, 3, 4, 5]) {
      if (only && +only !== w) continue;
      // The deployment card first: the whole name has to fit inside its brackets.
      await run(`Wave ${w} Preview`);
      const card = await until(() => page.evaluate(() => { const h = document.querySelector('.splash.on h1'), b = h?.parentElement.getBoundingClientRect(), r = h?.getBoundingClientRect(); return h && b.width && { text: h.textContent, fits: h.scrollWidth <= h.clientWidth + 1 && r.right <= b.right && r.left >= b.left }; }), 'the wave card', 6000);
      ok(card.fits, `wave ${w}: "${card.text}" fits its card`);
      await sleep(400);
      if (w === 3 || w === 4) await shot(`outro-w${w}-card`);
      await calm(`wave ${w}`, 60000);
      await sleep(900);
      const face = await page.evaluate(() => ({ ...window.__tv.facing(), lean: window.__tv.posture().kaiju.chest * 57.2958 }));
      // Waves 2 to 4 stand on four legs: their backs are level.
      ok(face.chest > 18 && face.chest < 48 && Math.abs(face.gaze) < 12 && ([2, 3, 4].includes(w) ? Math.abs(face.lean) < 5 : face.lean > 4 && face.lean < 9.5), `wave ${w}: chest ${face.chest}° open to the lens, face ${face.gaze}° off the mech it watches, leaning in ${face.lean.toFixed(1)}°`);
      const badge = () => page.evaluate(() => document.querySelector('.wave').textContent);
      ok((await badge()).startsWith(`WAVE ${w}/5`), `badge: ${await badge()}`);
      await page.evaluate(() => {
        const o = (window.__outro = { beam: [], t0: 0, shut: 0, swap: null, open: 0, panel: 0 });
        const tick = () => {
          const b = window.__tv.beams(), st = window.__tv.stats(), d = document.querySelector('.doors').dataset.state, now = performance.now();
          if (b.length && !o.t0) o.beam.push(...b);
          if (st.serverPhase === 'wave_victory' && !o.v0) o.v0 = now;
          if (window.__tv.swoop().on && !o.swoop) o.swoop = now;
          if ((st.serverPhase === 'wave_outro' || (st.serverPhase === 'lobby' && o.swoop)) && !o.t0) o.t0 = now;
          if (d === 'shut' && !o.shut) o.shut = now;
          if (d === 'open' && !o.open) o.open = now;
          const layout = document.querySelector('.hud').dataset.layout;
          if (o.t0 && layout === 'bay' && !o.swap) o.swap = { at: now, door: d, covered: document.querySelector('.leaf.l')?.getBoundingClientRect().right >= innerWidth / 2 };
          if (o.t0 && document.querySelector('.panel.on') && !o.panel) o.panel = now;
          requestAnimationFrame(tick);
        };
        tick();
      });
      await run('Fire Chest');
      await until(() => page.evaluate(() => window.__tv.beams().length > 0), 'the beam', 30000);
      await sleep(330);
      await shot(`outro-w${w}-beam`);
      await until(() => page.evaluate(() => window.__outro.v0), 'the fall', 9000);
      await sleep(700);
      await shot(`outro-w${w}-fall`);
      await until(() => page.evaluate(() => window.__outro.swoop), 'the victory shot', 5000);
      await sleep(2500);
      await shot(`outro-w${w}-victory`);
      const floor = await page.evaluate(() => ({ ...window.__tv.floor(), up: window.__tv.squad().mechs.length }));
      ok(floor.wet && floor.mirrored > 30 && floor.shades === floor.up && !floor.crt, `victory: ${floor.shades} mechs shaded and mirrored in the wet floor`);
      await until(() => page.evaluate(() => window.__outro.t0), 'the outro', 20000);
      await until(() => page.evaluate(() => window.__outro.swap), 'the swap', 5000);
      await shot(`outro-w${w}-doors`);
      const text = await page.evaluate(() => [...document.querySelectorAll('.leaf b')].map((e) => { const r = e.getBoundingClientRect(); return [e.textContent, r.left >= 0 && r.right <= innerWidth]; }));
      ok(text.length === 2 && text.every((x) => x[1]), `doors read ${text.map((x) => x[0]).join(' // ')}`);
      await until(() => page.evaluate(() => window.__outro.panel), 'the next panel', 5000);
      await sleep(700);
      if (w === 1 || w === 5) await shot(`outro-w${w}-after`);
      const o = await page.evaluate(() => window.__outro);
      const worst = (k) => Math.max(...o.beam.map((b) => b[k]));
      ok(o.beam.length > 20 && worst('from') < 0.6 && worst('to') < 0.6 && new Set(o.beam.map((b) => b.pilot)).size === 6, `beam: ${o.beam.length} frames, from ${new Set(o.beam.map((b) => b.pilot)).size} mechs, at most ${worst('from').toFixed(2)} mech heights off the chest and ${worst('to').toFixed(2)} off the Core`);
      const s = (x) => ((x - o.t0) / 1000).toFixed(2);
      ok(o.swap.door === 'shut' && o.swap.covered && o.swoop - o.v0 > 1000 && o.panel >= (w === 5 ? o.swap.at : o.open) && o.open - o.t0 < 1300, `victory shot ${((o.swoop - o.v0) / 1000).toFixed(2)}s after the kill; doors shut at ${s(o.shut)}s, room changed behind them at ${s(o.swap.at)}s, open ${s(o.open)}s, panel ${s(o.panel)}s`);
      await calm('the hangar', 20000);
    }
  }

  if (part === 'waves') {
    for (let w = 1; w <= 5; w++) {
      if (only && +only !== w) continue;
      await run(`Wave ${w} Preview`);
      await sleep(400);
      await calm(`wave ${w}`, 60000);
      await sleep(900);
      await shot(`wave-${w}`);
      const s = await stats();
      const feet = await page.evaluate(() => window.__tv.feet().kaiju);
      console.log(`wave ${w}: ${s.kaiju} fps ${s.fps} height ${(await page.evaluate(() => window.__tv.heights().kaiju)).toFixed(1)} sole ${JSON.stringify(feet?.height?.map((h) => +h.toFixed(2)))} deploy ${s.deployMs}ms`);
    }
  }
  const errs = await page.evaluate(() => window.__tv.errors());
  ok(!errs.length, `no stage errors ${errs.slice(0, 3).join(' | ')}`);
} catch (e) { problems.push(e.message); }
await browser.close();
srv.stop();
console.log(problems.length ? `PROBLEMS\n${[...new Set(problems)].join('\n')}` : `tv check (${part}) passed`);
process.exit(problems.length ? 1 : 0);
