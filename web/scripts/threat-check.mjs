// Does a Kaiju threaten first and get stopped second? Every creature, whole and with its weapon torn off,
// against every way of stopping it and none. Watches the stage from inside, frame by frame. About a minute.
//   node scripts/threat-check.mjs [--port 8857] [--shots]
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { launch } from './lib/browser.mjs';
const arg = (n, d) => { const i = process.argv.indexOf(n); return i < 0 ? d : process.argv[i + 1]; };
const port = +arg('--port', 8857), root = process.env.KAIJU_ROOT ?? '..', bin = process.env.KAIJU_SERVER ?? '../target/release/kaiju-server';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const crew = 'blade_arm,aegis,thrusters,artillery';
/** wave, how far gone, the attack it should make, the pose, and the triggers to run on it. */
const CASES = [
  [1, '', 'wave', 'cleave', ['Heart Lost', 'Counter-Slash']],
  [1, '&broken=serrated_jaws', 'cross', 'cross', ['Shield Block']],
  [2, '', 'fissure', 'rear', ['Heart Lost', 'Jet Evade']],
  [2, '&broken=mandibles', 'debris', 'tail', ['Counter-Slash']],
  [3, '', 'mortar', 'crouch', ['Shield Block', 'Interrupt']],
  [3, '&turn=2', 'stomp', 'stomp', ['Heart Lost']],
  [3, '&turn=2&broken=siege_horn', 'mortar', 'crouch', ['Jet Evade']],
  [4, '', 'lance', 'lance', ['Heart Lost', 'Tag Defense']],
  [4, '&broken=storm_wings', 'surge', 'surge', ['Shield Block']],
  [5, '', 'breath', 'breath', ['Shield Block', 'Interrupt']],
  [5, '&turn=2', 'whip', 'whip', ['Heart Lost']],
  [5, '&broken=plasma_crown', 'overload', 'chest', ['Jet Evade']],
];
const problems = [];
const ok = (good, what) => { console.log(good ? 'ok  ' : 'FAIL', what); if (!good) problems.push(what); };
const server = spawn(bin, ['--root', root, '--port', String(port)], { stdio: 'ignore' });
await sleep(600);
const READY = 'window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && !window.__tv.stats().busy && !window.__demo.busy()';
async function run([wave, extra, form, pose, triggers]) {
  const browser = await launch(), who = `wave ${wave}${extra.replaceAll('&', ' ')}`;
  try {
    const page = await browser.newPage(), errors = [];
    await page.setViewport({ width: 960, height: 540 });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
    await page.goto(`http://127.0.0.1:${port}/tv?demo=climax&panel=0&crew=4&stations=${crew}&wave=${wave}${extra}`);
    await page.waitForFunction(READY, { timeout: 60000 });
    await sleep(1200);
    const calm = await page.evaluate(() => window.__tv.onslaught());
    ok(calm.next === pose && calm.glow > 0.1 && calm.stage === 'idle', `${who}: while they plan it holds ${calm.next}, glowing ${calm.glow}`);
    for (const [i, trigger] of triggers.entries()) {
      // Two of them take turns between a pair of attacks.
      const due = i % 2 ? { mortar: 'stomp', breath: 'whip' }[form] ?? form : form;
      const from = await page.evaluate(() => {
        window.__seen = [];
        window.__on = true;
        const f = () => { if (!window.__on) return; const o = window.__tv.onslaught(), feet = window.__tv.feet().kaiju; window.__seen.push({ t: performance.now(), stage: o.stage, pose: o.pose, x: o.x, home: o.home, glow: o.glow, lanes: o.lanes, scars: o.scars, loom: o.loom, u: o.flying.map((s) => s.u), scale: window.__tv.stats().timeScale, trunk: window.__tv.posture().kaiju, slide: feet ? Math.max(...feet.slide) : 0 }); requestAnimationFrame(f); };
        f();
        return window.__tv.told().log.length;
      });
      await page.evaluate((t) => void window.__demo.run(t), trigger);
      await sleep(900);
      await page.waitForFunction(READY, { timeout: 25000 });
      const { log, seen } = await page.evaluate((n) => { window.__on = false; return { log: window.__tv.told().log.slice(n), seen: window.__seen }; }, from);
      const name = `${who} · ${trigger}`, order = log.map((l) => l.kind).join(' '), at = (k) => log.find((l) => l.kind === k)?.at ?? NaN;
      const stopped = trigger !== 'Heart Lost', early = trigger === 'Interrupt';
      const want = early ? /^threat clash (solo|tag) outcome/ : stopped ? /^threat launch (clash (solo|tag)|(solo|tag) clash) outcome/ : /^threat launch (strip )?outcome/;
      ok(want.test(order), `${name}: ${order}`);
      ok(log.find((l) => l.kind === 'threat')?.text === due, `${name}: it attacks with ${log.find((l) => l.kind === 'threat')?.text}`);
      const t = at('threat'), wind = (early ? at('clash') : at('launch')) - t;
      ok(wind >= 500 && wind <= 780, `${name}: ${Math.round(wind)} ms of warning`);
      const window_ = seen.filter((s) => s.t >= t && s.t < t + wind), peak = window_.reduce((a, s) => Math.max(a, s.glow), 0);
      ok(window_.some((s) => s.lanes > 0) && peak > 1 && Math.max(...window_.map((s) => s.loom)) > 0.6, `${name}: lane on the pier, glow up to ${peak.toFixed(2)}, lens up`);
      if (stopped && !early) {
        const held = seen.filter((s) => s.t > at('launch') + 200 && s.scale === 0 && s.u.length), far = Math.max(...held.map((s) => Math.max(...s.u)));
        ok(held.length > 8 && far > 0.3 && far < 0.99, `${name}: it hangs in the air ${far.toFixed(2)} of the way across for the cut-in (${held.length} frames)`);
      }
      if (early) ok(seen.every((s) => !s.u.length), `${name}: nothing ever leaves it`);
      if (!stopped || trigger === 'Jet Evade') ok(seen.some((s) => s.scars > 0), `${name}: a hole in the pier`);
      ok(seen.every((s) => Math.abs(s.x - s.home) < 0.02), `${name}: it never leaves its mark`);
      const last = seen.at(-1);
      ok(last.stage === 'idle' && last.lanes === 0 && !last.u.length, `${name}: all of it gone by the next turn`);
    }
    ok(!errors.length, `${who}: no stage errors ${[...new Set(errors)].join(' | ')}`);
  } finally {
    await browser.close();
  }
}
try {
  const queue = [...CASES];
  await Promise.all([0, 1, 2, 3].map(async () => { for (let c; (c = queue.shift()); ) await run(c).catch((e) => ok(false, `wave ${c[0]}${c[1]}: ${e.message}`)); }));
} finally {
  server.kill();
}
console.log(problems.length ? `PROBLEMS\n${problems.join('\n')}` : 'threats ok');
process.exit(problems.length ? 1 : 0);
