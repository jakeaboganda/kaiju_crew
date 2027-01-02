// Heavy-body check (`/tv?demo=climax`): legs stay bolted through a bullet-time turn of rapid card
// plays, and nobody folds through a critical strike + part break + parry chain,
// nor under the Chest Cannon (measured up to the moment the Kaiju dies).
//   node scripts/anim-check.mjs [--chassis vanguard_mech] [--wave 1] [--shots DIR] [--port 8850]
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const PORT = +opt('--port', 8850), CHASSIS = opt('--chassis', 'vanguard_mech'), WAVE = opt('--wave', '1');
const SHOTS = opt('--shots', join(REPO, 'demo/work/anim'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(SHOTS, { recursive: true });
const server = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(PORT)], { stdio: 'ignore' });
let browser, failed = 0;
const problems = [];
const check = (ok, text) => { if (!ok) failed++; console.log(`${ok ? '  ok  ' : ' FAIL '} ${text}`); };
const f = (x, n = 1) => (Number.isFinite(x) ? x.toFixed(n) : String(x));

// Runs in the page: folds every rendered frame into extremes.
function install() {
  const D = 180 / Math.PI;
  const fresh = () => ({ frames: 0, camera: Infinity, titan: null, kaiju: null, worst: null });
  const S = (window.__anim = { on: false, r: fresh(), start() { this.r = fresh(); this.on = true; }, stop() { this.on = false; return this.r; } });
  const tick = () => {
    requestAnimationFrame(tick);
    if (!S.on) return;
    const p = window.__tv.posture(), q = window.__tv.feet(), c = window.__tv.camera(), r = S.r;
    r.frames++;
    // Put back on its mark on a cut, it takes its stance there anew.
    const back = window.__tv.field().moved.musters;
    r.musters = back - (r.back0 ??= back);
    // Between turns the ground swings about the Kaiju's mark: feet are held to the ground, not to the room.
    const az = (window.__tv.field().az / 180) * Math.PI, C = Math.cos(az), N = Math.sin(az);
    r.camera = Math.min(r.camera, Math.hypot(...c.pos.map((v, i) => v - c.torso[i])) / c.radius);
    for (const who of ['titan', 'kaiju']) {
      const a = p[who], b = q[who];
      if (!a || !b || a.death >= 0) continue; // dying, it is meant to fall
      const w = (r[who] ??= { chest: [1e9, -1e9], hips: [1e9, -1e9], roll: 0, pelvis: 0, squat: 0, foot: 0, sole: 0, knee: [1e9, -1e9], legs: b.knee.map(() => [1e9, -1e9]), bad: 0, mark: [], off: 0, locks0: b.locks });
      const span = (k, v) => { w[k][0] = Math.min(w[k][0], v); w[k][1] = Math.max(w[k][1], v); };
      // Up on its hind legs for a blow it means to lean back, and no further than that.
      const reared = who === 'kaiju' && ['rear', 'stomp', 'lance'].includes(window.__tv.onslaught().pose);
      if (reared) w.reared = Math.min(w.reared ?? 0, a.chest * D, a.hips * D);
      span('chest', reared ? Math.max(0, a.chest * D) : a.chest * D); span('hips', reared ? Math.max(0, a.hips * D) : a.hips * D);
      w.roll = Math.max(w.roll, Math.abs(a.hipsRoll * D));
      // Taking the weight of a landing (and a moment after, while the hips come back up) has its own limit.
      if (b.crouching) w.landed = performance.now();
      const k = performance.now() - (w.landed ?? -1e9) < 300 ? 'squat' : 'pelvis';
      w[k] = Math.max(w[k], -a.pelvis[1] / a.leg);
      // A planted foot never moves over the ground; the body may walk on past it. Its spot is marked
      // again each time it steps, jumps or is shoved.
      b.at.forEach((u, i) => {
        const K = q.kaiju?.home ?? 0, v = [K + (u[0] - K) * C - u[2] * N, u[1], (u[0] - K) * N + u[2] * C];
        if (b.loose || b.stepping[i]) { w.mark[i] = null; return; }
        const m = (w.mark[i] ??= v);
        w.foot = Math.max(w.foot, Math.hypot(v[0] - m[0], v[2] - m[2]));
      });
      if (!b.loose) w.sole = Math.max(w.sole, ...b.height.map(Math.abs).filter((_, i) => !b.stepping[i]));
      w.off = Math.abs(b.x - b.home);
      w.shoved = Math.max(w.shoved ?? 0, w.off / a.leg);
      b.knee.forEach((k, i) => { span('knee', k); w.legs[i][0] = Math.min(w.legs[i][0], k); w.legs[i][1] = Math.max(w.legs[i][1], k); });
      if (b.knees.includes(false)) w.bad++;
      w.strode ||= b.walking;
      w.locks = b.locks;
    }
  };
  tick();
}

try {
  await sleep(700);
  browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/tv?demo=climax&stations=${opt('--stations', '')}&panel=0&chassis=${CHASSIS}`);
  const settled = 'window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && window.__tv.stats().ready && !window.__demo.busy()';
  await page.waitForFunction(settled, { timeout: 120000 });
  if (WAVE !== '1') {
    await page.evaluate((n) => void window.__demo.run(window.__demo.list().find((x) => x.startsWith(`Wave ${n}`))), WAVE);
    await sleep(1500);
    await page.waitForFunction(settled, { timeout: 120000 });
  }
  await sleep(1500);
  await page.evaluate(install);
  const shot = (n) => page.screenshot({ path: join(SHOTS, `${CHASSIS}-w${WAVE}-${n}.jpg`), type: 'jpeg', quality: 80 });
  const common = (label, r, { pelvis }) => {
    for (const who of ['titan', 'kaiju']) {
      const w = r[who];
      if (!w) { check(false, `${label}: ${who} is not rigged`); continue; }
      // A body shoved off its mark stands with its feet apart, and sinks by a fifth of that.
      const drop = who === 'kaiju' ? pelvis + 0.2 * (w.shoved ?? 0) : 0.05;
      // The hound's front feet hang from its chest: at the snap of its own pounce one gives for a tenth of a second.
      const give = who === 'kaiju' && WAVE === '2' && label === 'chain' ? 0.26 : 0.03;
      check(w.foot <= give && w.locks - w.locks0 <= (who === 'titan' ? r.musters : 0), `${label}: ${who} feet moved ${f(w.foot, 3)} (stances taken ${w.locks - w.locks0})`);
      check(w.off < 0.06, `${label}: ${who} is back on its mark (${f(w.off, 3)} off)`);
      check(w.sole <= 0.03 && !w.bad, `${label}: ${who} sole off floor ${f(w.sole, 3)}, inverted knees ${w.bad}`);
      // Feet planted wide after squaring up let the hips a hair lower (0.2 of the spread, in FootIKSolver).
      check(w.pelvis <= drop + (w.strode ? 0.14 : 0) + (who === 'kaiju' ? 0.008 : 0.002), `${label}: ${who} pelvis drop ${f(w.pelvis * 100)}% of leg (limit ${f((drop + (w.strode ? 0.14 : 0)) * 100)}); knee bend ${f(w.knee[0])}..${f(w.knee[1])}°`);
      if (w.reared != null) check(w.reared >= -36, `${label}: ${who} rears back ${f(-w.reared)}° (limit 36)`);
      if (w.squat) check(w.squat <= 0.402, `${label}: ${who} lands ${f(w.squat * 100)}% of leg deep`);
      check(w.chest[0] >= -18.05 && w.chest[1] <= 22.05 + (who === 'titan' ? 4 : 0), `${label}: ${who} lean ${f(w.chest[0])}..${f(w.chest[1])}°`);
      check(w.hips[0] >= -10.05 && w.hips[1] <= 12.05 && w.roll <= 10.05, `${label}: ${who} hips ${f(w.hips[0])}..${f(w.hips[1])}°, roll ${f(w.roll)}°`);
    }
    check(r.frames > 40, `${label}: ${r.frames} frames sampled`);
  };

  // 1. Six rapid card plays in bullet-time, then hold.
  await shot('0-stance');
  await page.evaluate(() => { window.__anim.start(); void window.__demo.run('Plant Test'); });
  await sleep(1500); await shot('1-cards');
  await sleep(6500); await shot('2-held');
  const plant = await page.evaluate('window.__anim.stop()');
  common('plant', plant, { pelvis: 0.045 });
  for (const who of ['titan', 'kaiju']) {
    const travel = Math.max(...(plant[who]?.legs ?? [[0, 99]]).map(([a, b]) => b - a));
    check(travel <= 7, `plant: ${who} knee travel ${f(travel)}°`);
  }
  await page.waitForFunction('!window.__demo.busy()', { timeout: 60000 });
  await sleep(500);

  // 2. The torture chain, on a whole Kaiju (the plant test may have broken its part).
  await page.evaluate("window.__demo.run('Fresh Wave')");
  await sleep(1500);
  await page.waitForFunction(settled, { timeout: 60000 });
  await sleep(1500);
  await page.evaluate(() => { window.__anim.start(); window.__done = false; void window.__demo.run('Anti-Fold Torture').then(() => (window.__done = true)); });
  const t0 = Date.now();
  for (let i = 0; Date.now() - t0 < 60000; i++) {
    if (await page.evaluate('window.__done && !window.__demo.busy() && !window.__tv.stats().busy')) break;
    await shot(`3-chain-${String(i).padStart(2, '0')}`);
    await sleep(250);
  }
  const chain = await page.evaluate('window.__anim.stop()');
  // A topple may sink 6% of the Kaiju's height; everything else stays within 4.5% of a leg.
  const sink = await page.evaluate('0.06 * window.__tv.heights().kaiju / window.__tv.posture().kaiju.leg');
  common('chain', chain, { pelvis: sink });
  check(chain.camera >= 1.34, `chain: closest camera ${f(chain.camera, 2)} × the Kaiju's radius`);
  const rest = (await page.evaluate('window.__tv.posture()')).kaiju;
  check(!!rest && rest.chest * 57.3 > -6 && rest.chest * 57.3 < 16, `next turn: kaiju lean ${f(rest?.chest * 57.3)}°, steady ${rest?.steady}`);
  await shot('4-next-turn');

  // 3. The kill shot. Sampling stops as the climax ends: after that the Kaiju is meant to fall.
  await page.evaluate(() => {
    const acks = window.__tv.stats().acks;
    window.__anim.start();
    window.__shot = null;
    const tick = () => { if (window.__tv.stats().acks > acks) window.__shot = window.__anim.stop(); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    void window.__demo.run('Fire Chest Cannon');
  });
  await page.waitForFunction('window.__shot', { timeout: 30000 });
  common('cannon', await page.evaluate('window.__shot'), { pelvis: sink });
  const errs = [...(await page.evaluate('window.__tv.errors()')), ...problems];
  check(!errs.length, `errors: ${errs.length} ${errs.slice(0, 3).join(' | ')}`);
} catch (e) { console.error(e); failed++; } finally { await browser?.close().catch(() => {}); server.kill(); }
console.log(failed ? `ANIM CHECK FAILED (${failed})` : 'ANIM CHECK PASSED');
process.exit(failed ? 1 : 0);
