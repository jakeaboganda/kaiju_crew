#!/usr/bin/env node
// The TV sandbox, part by part: `node scripts/tv-check.mjs teach|battle|waves`. Shots go to demo/work/tv/.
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
    for (let i = 1; i <= 3; i++) { await sleep(i === 1 ? 3000 : 7000); await shot(`brief-${i}`); }
    await until(() => page.evaluate(() => !window.__demo.busy()), 'the briefing to end');
    await run('Test All JIT');
    let lowest = 1, seen = '';
    const end = Date.now() + 100000;
    await sleep(600);
    while (Date.now() < end && await page.evaluate(() => window.__demo.busy())) {
      const s = await page.evaluate(() => ({ v: window.__tv.voice(), t: document.querySelector('.teach h1')?.textContent, spot: !!document.querySelector('.teach .spot')?.offsetWidth, cap: document.querySelector('.caption.on')?.textContent }));
      if (s.v.speaking) lowest = Math.min(lowest, s.v.duck);
      if (s.t && s.t !== seen) { seen = s.t; await sleep(450); await shot(`jit-${seen.replace(/\W+/g, '-').toLowerCase()}`); ok(s.spot, `spotlight for ${seen}`); }
      await sleep(90);
    }
    const v = await page.evaluate(() => window.__tv.voice());
    const over = v.log.filter((l, i) => i && l.at < v.log[i - 1].until - 5);
    ok(over.length === 0, `no two of the ${v.log.length} lines overlap`);
    ok(new Set(v.log.map((l) => l.id)).size === 18, `all 18 lines played (${new Set(v.log.map((l) => l.id)).size})`);
    ok(v.last.source === 'clip', 'recorded clips are used');
    ok(Math.abs(20 * Math.log10(lowest) + 11) < 1, `music ducks ${(20 * Math.log10(lowest)).toFixed(1)} dB under the voice`);
    await sleep(500);
    ok((await page.evaluate(() => window.__tv.voice().duck)) > 0.95, 'music is back up after the last line');
  }

  if (part === 'vfx') {
    const vfx = async () => (await stats()).vfx;
    ok(Object.values((await vfx()).sources).every((x) => x === (efk ? 'effekseer' : 'procedural')), `sources: ${JSON.stringify((await vfx()).sources)}`);
    ok(Math.abs((await vfx()).speed - 0.68) < 0.01, `bullet-time plays effects at ${(await vfx()).speed}`);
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
      'Perfect Block': [2900], 'Part Break': [1700, 2000, 2300, 2700, 3200], 'Hull Hit': [2300], 'Fire Chest': [3200, 4600, 5700, 6500, 7300, 8000, 8600, 9400, 10400], Victory: [900],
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
    ok(s.partBreaks >= 2 && s.perfectBlocks >= 1 && s.cannons >= 1 && s.unlocks >= 1, `beats seen: ${s.partBreaks} breaks, ${s.perfectBlocks} parries, ${s.cannons} cannon shots, ${s.unlocks} padlocks`);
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
      for (let i = 0; i < 4; i++) { await sleep(i ? 350 : 800); await shot(`break-w${w}-${i}`); }
      await calm(`wave ${w} break`, 20000);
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
