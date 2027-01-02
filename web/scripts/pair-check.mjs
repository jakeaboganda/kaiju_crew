// Two-camera capture in the studio. Two fake cameras for the trackers, then a stick figure seen from two sides.
//   node scripts/pair-check.mjs [--port 8892] [--shots demo/work/pair] [--cam scripts/.cache/cam.y4m] [--model blade_arm]
// Never opens a real camera, and saves nothing.
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch, sleep, startServer, until, watch } from './lib/session.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const shots = resolve(arg('--shots', '../demo/work/pair')), cam = resolve(arg('--cam', 'scripts/.cache/cam.y4m')), model = arg('--model', 'blade_arm'), problems = [];
mkdirSync(shots, { recursive: true });
const ok = (yes, what) => { console.log(`  ${yes ? 'ok  ' : 'FAIL'} ${what}`); if (!yes) problems.push(what); };
const srv = await startServer({ port: +arg('--port', 8892), root: resolve(process.env.KAIJU_ROOT ?? '../demo/work/stage'), flags: ['--studio'] });
const browser = await launch(['--use-fake-device-for-media-stream=device-count=2', '--use-fake-ui-for-media-stream', ...(existsSync(cam) ? [`--use-file-for-fake-video-capture=${cam}`] : [])]);
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 1600, height: 900 });
  watch(p, 'studio', problems);
  await p.evaluateOnNewDocument(() => {
    window.confirm = () => true;
    // A film as the fake camera makes one device. The page is told of two, and both are that one.
    const d = navigator.mediaDevices, list = d.enumerateDevices.bind(d), get = d.getUserMedia.bind(d);
    d.enumerateDevices = async () => { const all = (await list()).filter((x) => x.kind === 'videoinput'); return all.length > 1 ? all : [...all, { kind: 'videoinput', deviceId: 'twin', label: 'Twin camera' }]; };
    d.getUserMedia = (c) => { if (c.video?.deviceId?.exact === 'twin') { c = { ...c, video: { ...c.video } }; delete c.video.deviceId; } return get(c); };
  });
  const S = (f, ...a) => p.evaluate(f, ...a), click = (sel) => S((s) => document.querySelector(s).click(), sel);
  await p.goto(`${srv.base}/studio?model=${model}&clip=attack_primary`);
  await until(() => S(() => window.__studio?.stage.bench && !document.querySelector('.wait')), 'the model', 60000);
  await click('[data-tab=capture]');
  await until(() => S(() => document.querySelector('[aria-label="Second camera"]')?.options.length === 2), 'the second camera in the list');
  await S(() => { const s = document.querySelector('[aria-label="Second camera"]'); s.value = s.options[1].value; s.dispatchEvent(new Event('change', { bubbles: true })); });
  await click('[data-count="3"]');
  await click('[data-action=camera]');
  const step = () => S(() => window.__studio.capture.w.step);
  await until(async () => (await step()) === 'measure', 'both cameras', 40000);
  const C = () => S(() => { const { eye, eye2 } = window.__studio.capture; return { a: eye.current?.cost, b: eye2.current?.cost }; });

  // 1. Two trackers side by side.
  if (existsSync(cam)) {
    await until(async () => (await step()) === 'pair', 'the count', 15000);
    await S(() => { const c = window.__studio.capture; window.__n = [0, 0]; for (const [i, e] of [c.eye, c.eye2].entries()) { const f = e.current.onSeen; e.current.onSeen = (s) => (s && window.__n[i]++, f(s)); } });
    await sleep(4000);
    const n = await S(() => window.__n.map((x) => x / 4)), cost = await C(), fps = await S(() => Math.round(window.__studio.stage.stats.fps));
    await p.screenshot({ path: join(shots, '1-move.png') });
    ok(Math.min(...n) > 8 && Math.min(...n) > 0.6 * Math.max(...n), `both trackers find the person: ${n.map((x) => x.toFixed(0)).join(' and ')} pictures a second, ${cost.a.toFixed(0)} and ${cost.b.toFixed(0)} ms each, studio at ${fps} fps`);
  }

  // 2. The stick figure, from the front and from 70° to its left, points shaking most in depth, which is flattened.
  await S(() => {
    const c = window.__studio.capture;
    c.eye.current.onSeen = c.eye2.current.onSeen = () => undefined;
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, g = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.7;
    /** `reach`: how far each fist is ahead of its shoulder, 0..1. */
    window.__figure = ({ reach = [0, 0], up = [0, 0], turn = 0 }) => {
      const m = Array.from({ length: 33 }, () => [0, 0.7, 0]);
      for (const [s, k] of [[1, 0], [-1, 1]]) {
        const sh = [0.18 * s, 0.5, 0], e = (-1.35 * (1 - reach[k])) + up[k], d = [Math.cos(e) * s * (1 - reach[k]), Math.sin(e) * (1 - reach[k] * 0.9), reach[k]], n = Math.hypot(...d), go = (l) => sh.map((v, i) => v + (d[i] / n) * l);
        m[7 + k] = [0.07 * s, 0.72, 0], m[11 + k] = sh, m[13 + k] = go(0.28), m[15 + k] = go(0.53), m[17 + k] = m[19 + k] = go(0.62);
        m[23 + k] = [0.1 * s, 0, 0], m[25 + k] = [0.1 * s, -0.425, 0.01], m[27 + k] = m[29 + k] = m[31 + k] = [0.1 * s, -0.85, 0];
      }
      m[0] = [0, 0.72, 0.1];
      return m.map(([x, y, z]) => [x * Math.cos(turn) + z * Math.sin(turn), y, z * Math.cos(turn) - x * Math.sin(turn)]);
    };
    window.__act = () => ({});
    const from = (m, a, t) => { const v = m.map(([x, y, z]) => [x * Math.cos(a) - z * Math.sin(a), y, z * Math.cos(a) + x * Math.sin(a)]); return { t, body: v.map(([x, y, z]) => ({ x: x + 0.008 * g(), y: y + 0.008 * g(), z: 0.8 * z + 0.035 * g(), seen: 1 })), pic: v.map(([x, y]) => ({ x: 0.66 + x / 2.4, y: 0.1 + (y + 0.85) / 2.4, z: 0, seen: 1 })) }; };
    window.__side = true;
    window.__feed = setInterval(() => { if (!c.eye.current) return; const t = performance.now() / 1000, m = window.__figure(window.__act()); if (window.__side) c.seen2(from(m, 70 / 57.3, t)); c.seen(from(m, 0, t)); }, 33);
  });
  await click('[data-action=cancel]').catch(() => 0);
  if ((await step()) === 'off') throw new Error('Cancel let the cameras go while they were finding each other');
  await click('[data-action=recalibrate]');
  await until(async () => (await step()) === 'pair', 'the count', 12000);
  await S(() => { window.__act = () => { const t = performance.now() / 1000; return { reach: [0.5 + 0.5 * Math.sin(t * 2), 0.5 + 0.5 * Math.sin(t * 2.7)], up: [0.5 * Math.sin(t * 1.7), 0.5 * Math.cos(t * 1.4)], turn: 0.4 * Math.sin(t * 1.1) }; }; });
  await until(async () => (await step()) === 'live', 'the cameras finding each other', 20000);
  await S(() => { window.__act = () => ({}); });
  await sleep(900);
  const link = await S(() => { const l = window.__studio.capture.pair.link; return { angle: l.angle, error: l.error, late: l.late, text: document.querySelector('.right [role=status]')?.textContent }; });
  ok(Math.abs(link.angle - 70) < 8 && /apart/.test(link.text), `the cameras find each other: ${link.angle.toFixed(0)}° of 70°, ${(link.error * 100).toFixed(1)} cm left over. "${link.text}"`);
  const punch = async (side) => { await S((s) => { window.__side = s; window.__act = () => ({ reach: [0, 1] }); }, side); await sleep(1500); return S(async () => { const out = []; for (let i = 0; i < 60; i++) { await new Promise(requestAnimationFrame); const a = window.__studio.capture.w.act.at; out.push(a[16].z - a[12].z); } const mean = out.reduce((a, b) => a + b) / out.length; return { mean, shake: Math.max(...out) - Math.min(...out) }; }); };
  const two = await punch(true);
  await p.screenshot({ path: join(shots, '2-punch.png') });
  const one = await punch(false);
  ok(Math.abs(two.mean - 0.53) < 0.04 && Math.abs(two.mean - 0.53) < Math.abs(one.mean - 0.53), `a fist 53 cm ahead: ${(two.mean * 100).toFixed(0)} cm with two cameras, ${(one.mean * 100).toFixed(0)} cm with one`);
  await S(() => { window.__side = true; window.__act = () => { const { w } = window.__studio.capture, t = w.step === 'record' ? (performance.now() - w.at) / 1000 - 1 : 0, k = (a, b) => Math.min(1, Math.max(0, (t - a) / (b - a))); return { reach: [0, k(0.3, 0.5) * (1 - k(0.9, 1.2))] }; }; });
  await click('[data-secs="3"]');
  await click('[data-action=record]');
  await until(async () => (await step()) === 'review', 'the take', 15000);
  const take = await S(() => { const c = window.__studio.doc.clip; return { keys: c.keyframes.length, d: c.duration, cap: c.captured }; });
  ok(take.cap && take.keys > 3, `a punch seen by both becomes a clip ${JSON.stringify(take)}`);
  await click('[data-action=camera-off]');
  ok(await S(() => { const { eye, eye2 } = window.__studio.capture; return !eye.current && !eye2.current && !document.querySelector('.cam'); }), 'Stop Camera lets go of both');
} catch (e) {
  problems.push(e.message);
  console.log(`  FAIL ${e.stack}`);
} finally {
  await browser.close();
  srv.stop();
}
console.log(problems.length ? `${problems.length} problem(s)\n${problems.join('\n')}` : 'pair ok');
process.exit(problems.length ? 1 : 0);
