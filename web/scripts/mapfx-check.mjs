// The War Room's old tube, staged in the sandbox at three levels of doom: it boots, it flickers without
// strobing, it jolts for 140 ms on bad news, the sweep lights the nodes, and the leading vote gets arrows.
//   node scripts/mapfx-check.mjs          stills in demo/work/mapfx
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..'), port = 8879, out = join(REPO, 'demo/work/mapfx');
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(process.env.KAIJU_SERVER || join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(port)], { stdio: 'ignore' });
let browser, bad = 0;
const ok = (c, what) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) bad++; };
async function open(reduced) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080 });
  if (reduced) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  page.on('pageerror', (e) => ok(false, String(e.stack ?? e).slice(0, 300)));
  await page.goto(`http://127.0.0.1:${port}/tv?demo=climax&panel=0&crew=4&stations=aegis,blade_arm,artillery,thrusters`);
  await page.waitForFunction('window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && !window.__tv.stats().busy', { timeout: 60000 });
  await page.evaluate(() => {
    window.__seen = { cls: [], dim: [], gaps: [] };
    const m = document.querySelector('.warmap');
    let was = '', last = performance.now();
    const tick = () => {
      const now = performance.now(), c = ['boot', 'jolt'].filter((x) => m.classList.contains(x)).join();
      if (c !== was) (window.__seen.cls.push([now, c]), (was = c));
      if (m.classList.contains('on')) (window.__seen.dim.push([now, window.__tv.map().fx.dim]), window.__seen.gaps.push(now - last));
      last = now;
      requestAnimationFrame(tick);
    };
    tick();
  });
  return page;
}
try {
  await sleep(700);
  browser = await launch();
  const page = await open(false);
  for (const [name, level] of [['War Room', 0], ['War Room // Surge', 1], ['War Room // Doom', 2]]) {
    await page.evaluate((n) => { Object.assign(window.__seen, { cls: [], dim: [], gaps: [] }); window.__fx0 = { ...window.__tv.map().fx }; void window.__demo.run(n); }, name);
    await sleep(9500);
    await page.screenshot({ path: join(out, `level-${level}.jpg`), type: 'jpeg', quality: 88 });
    const r = await page.evaluate(() => ({ ...window.__seen, fx: window.__tv.map().fx, was: window.__fx0, grid: document.querySelector('.warmap').dataset.grid ?? '0', chevs: document.querySelectorAll('.chevs path').length, dead: document.querySelectorAll('.node.blackout .snow').length }));
    const jolts = r.cls.flatMap(([t, c], i) => (c === 'jolt' ? [(r.cls[i + 1]?.[0] ?? 1e9) - t] : []));
    ok(r.grid === String(level), `${name}: grid at level ${r.grid}`);
    ok(jolts.length >= 3 && jolts.every((x) => x < 230), `${jolts.length} jolts, ${jolts.map((x) => x.toFixed(0))} ms`);
    const dims = r.dim.map((x) => x[1]), peak = Math.max(...dims), limit = [0.045, 0.06, 0.22][level];
    // A flash is a dip of more than a tenth: never three in any one second.
    const falls = r.dim.filter(([, d], i) => i && d > 0.1 && r.dim[i - 1][1] <= 0.1).map((x) => x[0]);
    ok(peak > 0.02 && peak <= limit && falls.every((t, i) => !falls[i + 2] || falls[i + 2] - t > 1000), `flicker up to ${(peak * 100).toFixed(1)} %, ${falls.length} dips in ${(dims.length / 60).toFixed(0)} s`);
    ok(r.fx.pings - r.was.pings >= 4, `the sweep lit ${r.fx.pings - r.was.pings} nodes`);
    ok(r.chevs === 5 && r.dead === 1, `${r.chevs} arrows to the leader, ${r.dead} dead sector under snow`);
    const s = [...r.gaps].sort((a, b) => a - b);
    console.log(`     frame time: median ${s[s.length >> 1].toFixed(1)} ms, 99th ${s[Math.floor(s.length * 0.99)].toFixed(1)} ms`);
  }
  ok((await page.evaluate(() => window.__tv.map().fx.boots)) === 3, 'it booted each time it opened');
  // Held still in the middle of a jolt and of the boot, for the pictures.
  for (const [cls, at] of [['jolt', 20], ['boot', 60], ['boot', 210]]) {
    await page.evaluate((c, t) => { const m = document.querySelector('.warmap'); m.classList.add(c); for (const a of document.getAnimations()) if (['mapsync', 'mapboot', 'vhold'].includes(a.animationName)) (a.pause(), (a.currentTime = t)); }, cls, at);
    await page.screenshot({ path: join(out, `${cls}-${at}.jpg`), type: 'jpeg', quality: 85 });
    await page.evaluate((c) => document.querySelector('.warmap').classList.remove(c), cls);
  }
  // The first briefing card: the whole card on its way, then both slots filled.
  await page.evaluate(() => window.__tv.brief(0));
  for (const t of [600, 1300, 1900, 2800]) {
    await page.evaluate((x) => { for (const a of document.getAnimations()) if (/^(bfly|btrail|bleave|bhole|bblock|bdone)$/.test(a.animationName)) (a.pause(), (a.currentTime = x)); }, t);
    await page.screenshot({ path: join(out, `brief-${t}.jpg`), type: 'jpeg', quality: 85 });
  }
  await page.close();
  const still = await open(true);
  await still.evaluate(() => void window.__demo.run('War Room // Doom'));
  await sleep(4000);
  const c = await still.evaluate(() => ({ cls: window.__seen.cls, dim: Math.max(...window.__seen.dim.map((x) => x[1])) }));
  ok(!c.cls.length && c.dim === 0, 'with reduced motion nothing flickers or tears');
  const errs = await still.evaluate(() => window.__tv.errors());
  for (const e of errs) ok(false, e);
} finally {
  await browser?.close();
  server.kill();
}
console.log(bad ? `MAP FX CHECK FAILED (${bad})` : 'MAP FX CHECK PASSED');
process.exit(bad ? 1 : 0);
