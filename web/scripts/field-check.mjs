// The moves between turns and the big shots, on one wave: the drop, the change of places (with a mech down),
// the line for the kill shot, the air kept between mechs and the creature, and the Core.
//   node scripts/field-check.mjs [--wave 1] [--crew 4] [--port 8877]
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..'), args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const wave = +opt('--wave', 1), crew = +opt('--crew', 4), port = +opt('--port', 8877), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = join(REPO, 'demo/work/regress/field');
mkdirSync(SHOTS, { recursive: true });
let failed = 0;
const t0 = performance.now();
const ok = (c, what) => { console.log(`${c ? '  ok  ' : ' FAIL '} ${String(Math.round((performance.now() - t0) / 1000)).padStart(3)}s ${what}`); if (!c) failed++; };
const server = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(port)], { stdio: 'ignore' });
const browser = await launch();
try {
  await sleep(500);
  const page = await browser.newPage(), errors = [];
  await page.setViewport({ width: 1600, height: 900 });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/tv?demo=climax&panel=0&crew=${crew}`);
  const ready = 'window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && !window.__tv.stats().loads && !window.__tv.stats().busy && !window.__demo.busy()';
  const calm = (ms = 40000) => page.waitForFunction(ready, { timeout: ms });
  const run = (n) => page.evaluate((x) => void window.__demo.run(window.__demo.list().find((k) => k.startsWith(x))), n);
  const field = () => page.evaluate(() => window.__tv.field()), shot = (n) => page.screenshot({ path: join(SHOTS, `w${wave}-${n}.jpg`), type: 'jpeg', quality: 85 });
  await calm();
  if (wave > 1) { await run(`Wave ${wave} `); await sleep(400); await calm(); }
  // Watch every frame from inside the page.
  await page.evaluate(() => {
    const w = (window.__watch = { feeds: [], crt: [], said: [], lasersInScramble: 0, scramble: [], drop: [], fps: [] });
    let was = null;
    const tick = () => {
      const f = window.__tv.field(), s = window.__tv.stats(), t = performance.now();
      if (w.feeds.at(-1)?.id !== s.feed) w.feeds.push({ id: s.feed, t });
      if (f.scrambling) { w.scramble.push({ t, az: f.az, lag: f.lag, scale: s.timeScale }); const l = window.__tv.squad().lit; if ((l.locks || l.aims) && w.scramble.length > 2) w.lasersInScramble++; }
      if (f.dropping) w.drop.push(t);
      const crt = window.__tv.floor().crt;
      if (w.crt.at(-1)?.on !== crt) w.crt.push({ on: crt, feed: s.feed, t });
      if (/REPOSITION|NEW PLACE|SWAP|ROTAT/i.test(document.querySelector('.hud').innerText)) w.said.push(t);
      w.fps.push(s.fps);
      if (!f.scrambling && was) w.after = { scale: s.timeScale, t };
      was = f.scrambling;
      requestAnimationFrame(tick);
    };
    tick();
  });
  const watch = () => page.evaluate(() => window.__watch);

  // The drop.
  await run('Battle Intro');
  await page.waitForFunction('window.__watch.drop.length > 0 && !window.__tv.stats().deploying', { timeout: 30000, polling: 50 });
  await sleep(1500);
  await shot('heli');
  ok(await page.evaluate(() => window.__tv.floor().crt && /heli/i.test(window.__tv.stats().feed)), 'the helicopter shot is on the old television');
  await page.waitForFunction('!window.__tv.field().dropping', { timeout: 12000, polling: 50 });
  let w = await watch(), f = await field();
  const lands = f.moved.landed;
  ok(lands.length === crew && lands.every((p, i) => p === f.order[i]), `the squad came down one after another, left to right (${lands})`);
  const feeds = w.feeds.map((x) => x.id);
  ok(['heli', 'drop'].every((k) => feeds.some((x) => x.toLowerCase().includes(k))) || feeds.length >= 3, `cameras: ${feeds.join(' > ')}`);
  ok(w.drop.at(-1) - w.drop[0] < 5000, `the drop took ${((w.drop.at(-1) - w.drop[0]) / 1000).toFixed(1)} s`);
  await calm();
  const tube = await page.evaluate(() => ({ now: window.__tv.floor(), log: window.__watch.crt }));
  ok(!tube.now.crt && !/heli/i.test(tube.log.at(-1).feed), `the television goes off at the cut to ${tube.log.at(-1).feed}`);
  ok(tube.now.shades === crew && !tube.now.wet, `${tube.now.shades} mechs with shade under their feet, no mirror in the fight`);
  let air = await page.evaluate(() => window.__tv.air());
  ok(air.every((m) => m.air > 1.5), `on their marks: ${Math.min(...air.map((m) => m.air)).toFixed(0)} m or more from the skin`);

  // Three turns, somebody down in the second.
  let az = f.az;
  for (const [i, how] of ['Next Turn', 'Mech Down', 'Next Turn'].entries()) {
    const was = (await field()).order.join(), before = await page.evaluate(() => window.__tv.squad().mechs.map((m) => ({ p: m.pilot, down: m.down, pos: m.pos })));
    await page.evaluate(() => { window.__watch.scramble = []; window.__watch.lasersInScramble = 0; });
    await run(how);
    await page.waitForFunction('window.__watch.scramble.length > 0', { timeout: 25000, polling: 50 });
    await sleep(550);
    await shot(`scramble-${i + 1}`);
    await page.waitForFunction('!window.__tv.field().scrambling', { timeout: 6000, polling: 30 });
    w = await watch(); f = await field();
    const step = f.az - az, took = (w.scramble.at(-1).t - w.scramble[0].t) / 1000;
    const lying = await page.evaluate(() => window.__tv.squad().mechs.some((m) => m.down));
    ok(Math.abs(step) >= (lying ? 0 : 21.9) && Math.abs(step) <= 35.1, `turn ${i + 2}: the harbor swung ${step.toFixed(0)} degrees (now ${f.az.toFixed(0)})${Math.abs(step) < 21.9 ? ', short to keep a downed mech in the picture' : ''}`);
    ok(took > 0.9 && took < 1.7, `turn ${i + 2}: places changed in ${took.toFixed(2)} s at full speed (${Math.min(...w.scramble.slice(3).map((x) => x.scale)).toFixed(2)}x)`);
    ok(w.lasersInScramble === 0, `turn ${i + 2}: no laser on anybody while they move (${w.lasersInScramble} frames of ${w.scramble.length})`);
    ok(f.order.join() !== was, `turn ${i + 2}: a new order, ${f.order.join(' ')} in ${f.formation}`);
    az = f.az;
    await sleep(700);
    await shot(`turn-${i + 2}`);
    const now = await page.evaluate(() => ({ mechs: window.__tv.squad().mechs, fr: window.__tv.framing(), air: window.__tv.air(), scale: window.__tv.stats().timeScale, lit: window.__tv.squad().lit.locks + window.__tv.squad().lit.aims, k: window.__tv.kaijuX() }));
    ok(now.scale < 0.35, `turn ${i + 2}: back in slow motion (${now.scale.toFixed(2)}x), ${now.lit} laser${now.lit === 1 ? '' : 's'} up`);
    const off = now.fr.mechs.filter((m) => m.x0 < 0 || m.x1 > 1 || m.y1 > 1);
    ok(!off.length, `turn ${i + 2}: everybody is in the picture ${off.map((m) => `${m.pilot}: ${m.x0.toFixed(2)}..${m.x1.toFixed(2)}`).join(' ')}`);
    ok(now.air.every((m) => m.air > 1.5), `turn ${i + 2}: ${Math.min(...now.air.map((m) => m.air)).toFixed(0)} m or more of air`);
    const crowd = now.mechs.flatMap((a, x) => now.mechs.slice(x + 1).map((b) => Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2]) / a.h));
    ok(Math.min(...crowd) > 0.75, `turn ${i + 2}: nobody on top of anybody (${Math.min(...crowd).toFixed(2)} mech heights apart)`);
    const s = step / 57.2958;
    for (const m of now.mechs.filter((x) => x.down && before.find((b) => b.p === x.pilot)?.down)) {
      const b = before.find((x) => x.p === m.pilot).pos, dx = b[0] - now.k, want = [now.k + dx * Math.cos(s) + b[2] * Math.sin(s), -dx * Math.sin(s) + b[2] * Math.cos(s)];
      ok(Math.hypot(m.pos[0] - want[0], m.pos[2] - want[1]) < 0.25, `turn ${i + 2}: the mech that is down lies where it fell on the ground`);
    }
    await calm();
  }

  ok(!(await watch()).said.length, 'nothing on the screen talks about changing places');

  // Up against it: whoever lunges stops short of the skin.
  // On a fresh wave, everybody up: with a small crew all of it may be down by now.
  await run(`Wave ${wave} `);
  await sleep(400);
  await calm();
  let opened = 0;
  for (const what of ['Tag Assault', 'Core Reveal']) {
    opened = (await field()).moved.reveals;
    await run(what);
    await sleep(600);
    if (what === 'Core Reveal') {
      ok(!(await field()).core?.open, 'the Core is sealed until the last weak point goes');
      await page.waitForFunction('window.__tv.field().core?.open', { timeout: 30000, polling: 40 }).catch(() => undefined);
      await sleep(650);
      await shot('core');
    }
    await calm(60000);
  }
  f = await field();
  ok(f.closest.air >= 1.4 && f.closest.air < 99, `closest anybody came to the skin: ${f.closest.air} m (${f.closest.who})`);
  ok(f.moved.reveals - opened === 1 && f.core?.open && f.core.light > 0, `the last weak point opens the Core once (${f.moved.reveals - opened}) and it burns`);
  await run('Fire Chest Cannon');
  await page.waitForFunction("window.__tv.view().phase === 'chest_cannon'", { timeout: 30000, polling: 50 }).catch(() => undefined);
  await sleep(1300);
  await shot('line');
  const line = (await page.evaluate(() => window.__tv.squad().mechs)).filter((m) => !m.down).sort((a, b) => a.pos[2] - b.pos[2]), mid = line.reduce((n, m) => n + m.pos[2], 0) / line.length;
  const gaps = line.slice(1).map((m, i) => m.pos[2] - line[i].pos[2]);
  ok(Math.abs(mid) < 0.2 && Math.max(...gaps) - Math.min(...gaps) < 0.15, `the kill shot is fired from an even line about the middle (off by ${mid.toFixed(2)}, gaps ${gaps.map((g) => g.toFixed(2)).join(' ')})`);
  const tags = await page.evaluate(() => [...document.querySelectorAll('.mech')].map((e) => ({ t: e.querySelector('.tag')?.innerText.replace(/\s+/g, ' '), o: +getComputedStyle(e).opacity, d: getComputedStyle(e).display, cls: e.className })));
  ok(tags.length === crew && tags.every((t) => t.d !== 'none'), `everybody is named on the kill shot ${tags.filter((t) => t.d === 'none').map((t) => t.t)}`);
  const text = await page.evaluate(() => document.body.innerText);
  ok(!/\b(PLATES?|ARMOR LOST|ARMOR AT RISK)\b/.test(text), 'no plates on the screen');
  w = await watch();
  const slow = [...w.fps].sort((a, b) => a - b)[Math.floor(w.fps.length * 0.02)];
  ok(slow > 50, `${slow} frames a second at worst (2nd percentile)`);
  const bad = [...errors, ...(await page.evaluate(() => window.__tv.errors()))];
  ok(!bad.length, `no errors ${bad.slice(0, 3).join(' | ')}`);
} catch (e) {
  ok(false, String(e.message ?? e));
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `${failed} FAILED` : 'all good');
process.exit(failed ? 1 : 0);
