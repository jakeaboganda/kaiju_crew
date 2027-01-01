// Webcam capture in the studio: a fake camera for the tracker, a stick figure with known moves for the rest.
//   node scripts/capture-check.mjs [--port 8891] [--shots demo/work/capture] [--cam scripts/.cache/cam.y4m] [--only blade_arm,…]
// Never opens a real camera. Runs on a root of its own, like studio-check.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch, sleep, startServer, until, watch } from './lib/session.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const shots = resolve(arg('--shots', '../demo/work/capture')), cam = resolve(arg('--cam', 'scripts/.cache/cam.y4m')), problems = [];
const only = arg('--only', 'blade_arm,razormaw_scout,kraken_zero_apex').split(',');
const stage = resolve(process.env.KAIJU_ROOT ?? '../demo/work/stage'), root = join(shots, 'root');
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
cpSync(join(stage, 'content'), join(root, 'content'), { recursive: true, dereference: true });
for (const n of ['web', 'assets', 'presets']) symlinkSync(join(stage, n), join(root, n));
const ok = (yes, what) => { console.log(`  ${yes ? 'ok  ' : 'FAIL'} ${what}`); if (!yes) problems.push(what); };
const srv = await startServer({ port: +arg('--port', 8891), root, flags: ['--studio'] });
// The fake device replaces every real one. No file: Chrome's own test picture, which has nobody in it.
const browser = await launch(['--use-fake-device-for-media-stream=device-count=2', '--use-fake-ui-for-media-stream', ...(existsSync(cam) ? [`--use-file-for-fake-video-capture=${cam}`] : [])]);
try {
  const p = await browser.newPage(), away = new Set();
  await p.setViewport({ width: 1600, height: 900 });
  watch(p, 'studio', problems);
  p.on('request', (r) => { if (/^(http|ws)/.test(r.url()) && !r.url().startsWith(srv.base)) away.add(new URL(r.url()).host); });
  await p.evaluateOnNewDocument(() => { window.confirm = () => true; window.MediaRecorder = class { constructor() { window.__recorded = true; } }; });
  const S = (f, ...a) => p.evaluate(f, ...a), click = (sel) => S((s) => document.querySelector(s).click(), sel);
  const open = async (id, clip) => {
    await S(() => { if (window.__studio) window.__studio.doc.dirty = false; }).catch(() => 0);
    await p.goto(`${srv.base}/studio?model=${id}&clip=${clip}`);
    await until(() => S(() => window.__studio?.stage.bench && !document.querySelector('.wait')), 'the model', 60000);
    await click('[data-tab=capture]');
  };
  const camera = async () => {
    await until(() => S(() => !!document.querySelector('[data-action=camera]')), 'the camera button');
    await click('[data-count="3"]');
    await click('[data-action=camera]');
    await until(() => S(() => window.__studio.capture.w.step === 'measure'), 'the camera', 40000);
  };
  const where = () => S(() => { const s = window.__studio.stage; return Object.fromEntries(['Hips', 'Head', 'LeftHand', 'RightHand', 'LeftArm', 'RightArm', 'LeftFoot', 'RightFoot'].map((n) => [n, s.bench.char.bones.get(n).getWorldPosition(s.camera.position.clone()).toArray()])); });
  const gap = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));
  /** The stick figure: metres, and an act in time. */
  const figure = () => S(() => {
    window.__man = (o = {}) => {
      const { right = -1.35, left = -1.35, crouch = 0, jump = 0, lean = 0, knee = 0 } = o, m = Array.from({ length: 33 }, () => [0, 0.7, 0]);
      const tip = ([x, y, z]) => [x, y * Math.cos(lean) - z * Math.sin(lean), z * Math.cos(lean) + y * Math.sin(lean)], hipAt = 0.85 - crouch;
      for (const [s, k, a] of [[1, 0, left], [-1, 1, right]]) {
        const sh = [0.18 * s, 0.5, 0], d = [Math.cos(a) * s, Math.sin(a), 0], go = (l) => sh.map((v, i) => v + d[i] * l);
        m[7 + k] = tip([0.07 * s, 0.72, 0]), m[11 + k] = tip(sh), m[13 + k] = tip(go(0.28)), m[15 + k] = tip(go(0.53)), m[17 + k] = tip(go(0.62)), m[19 + k] = tip(go(0.62));
        const out = Math.sqrt(Math.max(0, 0.425 ** 2 - (hipAt / 2) ** 2)), up = s < 0 ? knee : 0;
        m[23 + k] = [0.1 * s, 0, 0], m[25 + k] = [0.1 * s, -hipAt / 2 + up / 2, out + up], m[27 + k] = [0.1 * s, -hipAt + up, up / 2], m[29 + k] = m[31 + k] = m[27 + k];
      }
      m[0] = tip([0, 0.72, 0.1]);
      const mk = (f) => m.map((v) => ({ ...f(v), seen: 1 }));
      return { t: performance.now() / 1000, body: mk(([x, y, z]) => ({ x, y, z })), pic: mk(([x, y]) => ({ x: 0.66 + x / 2.4, y: 0.1 + (y + hipAt + jump) / 2.4, z: 0 })) };
    };
    const c = window.__studio.capture;
    c.eye.current.onSeen = () => undefined;
    window.__act = () => ({});
    clearInterval(window.__feed);
    window.__feed = setInterval(() => c.eye.current && c.seen(window.__man(window.__act())), 33);
    Object.assign(c.w, { warm: [] });
  });
  const inside = () => S(() => { const { w } = window.__studio.capture, n = w.neutral; return JSON.stringify({ step: w.step, flip: w.flip, leg: n?.leg, metres: n?.metres, hip: w.act?.at[23].y, wrist: w.act?.at[16].y, ankle: w.act?.at[28].y, fps: Math.round(window.__studio.stage.stats.fps) }); });
  /** It has taken the figure's measure: until then it must not move. */
  const measured = () => until(() => S(() => !!window.__studio.capture.w.neutral), 'the measure of the figure');
  const hold = async (o) => { await S((o) => { window.__act = () => o; }, o); await sleep(900); return where(); };

  const counted = () => until(() => S(() => window.__studio.capture.w.step === 'live'), 'the end of the count', 12000);

  // 1. The tracker itself.
  await open(only[0], 'attack_primary');
  if (existsSync(cam)) {
    await camera();
    const got = await until(() => S(() => { const { w, eye } = window.__studio.capture; return w.act && { seen: w.act.seen[15], cost: +eye.current.cost.toFixed(1), fps: Math.round(window.__studio.stage.stats.fps) }; }), 'a body in the picture', 30000);
    await counted();
    await sleep(1500);
    const cost = await S(() => ({ ms: +window.__studio.capture.eye.current.cost.toFixed(1), fps: Math.round(window.__studio.stage.stats.fps) }));
    ok(got, `the tracker finds the person in the fake camera's picture: ${cost.ms} ms a picture, studio at ${cost.fps} fps`);
    await p.screenshot({ path: join(shots, '1-camera.png') });
    await click('[data-action=record]');
    await sleep(2500);
    await p.screenshot({ path: join(shots, '2-count.png') });
    await until(() => S(() => window.__studio.capture.w.step === 'review'), 'the take', 15000);
    const take = await S(() => { const c = window.__studio.doc.clip; return { keys: c.keyframes.length, d: c.duration, jump: Math.max(...c.keyframes.map((k) => k.jump ?? 0)), cap: c.captured, playing: window.__studio.stage.playing }; });
    ok(take.cap && take.keys > 3 && take.jump > 0.05 && take.playing, `a take from the picture becomes a clip, hop included, and plays ${JSON.stringify(take)}`);
    await click('[data-action=camera-off]');
    ok(await S(() => !document.querySelector('.cam') && !window.__studio.capture.eye.current && !window.__studio.stage.live), 'Stop Camera lets go of the camera');
  } else console.log(`  --   no ${cam}: the tracker was not tested`);

  // 2. Known moves.
  for (const id of only) {
    await open(id, 'attack_primary');
    await camera();
    if (!existsSync(cam)) {
      const pick = await S(() => { const s = document.querySelector('[aria-label=Camera]'); const other = [...s.options].find((o) => o.value !== s.value); const names = [...s.options].map((o) => o.text); s.value = other.value; s.dispatchEvent(new Event('change', { bubbles: true })); return { names, id: other.value }; });
      await until(() => S((id) => { const c = window.__studio.capture; return c.w.step === 'measure' && c.eye.current?.camera === id; }, pick.id), 'the other camera', 20000).catch(() => 0);
      ok(pick.names.length === 2 && (await S(() => window.__studio.capture.eye.current.camera)) === pick.id, `another camera can be chosen ${JSON.stringify(pick.names)}`);
    }
    await sleep(600);
    await p.screenshot({ path: join(shots, `2-${id}-count.png`) });
    ok(await S(() => window.__studio.capture.w.act === null && /^[123]$/.test(document.querySelector('.cam .big').textContent)), `${id}: after Start Camera it counts down before it copies anyone`);
    if (id === only[0]) {
      await S(() => { window.__studio.capture.eye.current.onSeen = () => undefined; });
      await sleep(3500);
      ok(await S(() => window.__studio.capture.w.step === 'measure'), 'with nobody there it waits');
    }
    await figure();
    await counted();
    await click('[data-gain="1"]');
    const leg = await S(() => window.__studio.stage.bench.ik.legs[0].length), still = await hold({}), feet = (w) => Math.max(gap(w.LeftFoot, still.LeftFoot), gap(w.RightFoot, still.RightFoot));
    const arm = await hold({ right: 1.4 });
    ok(arm.RightHand[1] > arm.RightArm[1] + 0.1 * leg && arm.LeftHand[1] < arm.LeftArm[1] && feet(arm) < 0.03 * leg, `${id}: the right arm goes up, the left stays down, feet planted (${feet(arm).toFixed(3)})`);
    await p.screenshot({ path: join(shots, `3-${id}-arm.png`) });
    if (arm.RightHand[1] < arm.RightArm[1]) console.log('  --  ', await inside());
    const low = await hold({ crouch: 0.25 }), sunk = (still.Hips[1] - low.Hips[1]) / leg;
    ok(Math.abs(sunk - 0.25 / 0.85) < 0.1 && feet(low) < 0.03 * leg, `${id}: a crouch sinks the hips ${sunk.toFixed(2)} legs, feet planted (${feet(low).toFixed(3)})`);
    const knee = await hold({ knee: 0.3 });
    ok(Math.abs(knee.Hips[1] - still.Hips[1]) < 0.06 * leg && feet(knee) < 0.03 * leg, `${id}: a raised knee is no jump`);
    if (id === only[0]) {
      // Measured while bent over, the model stands straight to it; measured again upright, all is as it was.
      const again = async (o) => { await S((o) => { window.__act = () => o; }, o); await click('[data-action=recalibrate]'); await sleep(300); const step = await S(() => window.__studio.capture.w.step); await counted(); await sleep(900); return { step, at: await where() }; };
      const bent = await again({ lean: 0.4 }), back = await again({});
      ok(bent.step === 'measure' && gap(bent.at.Head, still.Head) < 0.05 * leg && gap(back.at.Head, still.Head) < 0.03 * leg, `Recalibrate counts down and measures again (${(gap(bent.at.Head, still.Head) / leg).toFixed(3)}, ${(gap(back.at.Head, still.Head) / leg).toFixed(3)} legs off)`);
    }
    const up = await hold({ jump: 0.35 }), rose = (up.LeftFoot[1] - still.LeftFoot[1]) / leg;
    ok(Math.abs(rose - 0.35 / 0.85) < 0.1, `${id}: a jump lifts the feet ${rose.toFixed(2)} legs`);
    await p.screenshot({ path: join(shots, `4-${id}-jump.png`) });
    const down = await hold({});
    ok(feet(down) < 0.03 * leg, `${id}: it lands where it stood (${feet(down).toFixed(3)})`);
    const bow = await hold({ lean: 0.6 });
    await p.screenshot({ path: join(shots, `5-${id}-bow.png`) });
    const went = Math.hypot(bow.Head[0] - still.Head[0], bow.Head[2] - still.Head[2]) / leg;
    ok(went > 0.1 && feet(bow) < 0.03 * leg, `${id}: bending forward takes the head ${went.toFixed(2)} legs along`);
    if (id === only[0]) {
      await S(() => document.querySelector('.right input[type=checkbox]').click());
      await measured();
      await hold({});
      const m = await hold({ right: 1.4 });
      ok(m.LeftHand[1] > m.LeftArm[1] && m.RightHand[1] < m.RightArm[1], 'Mirror me swaps the sides');
      await S(() => document.querySelector('.right input[type=checkbox]').click());
      await measured();
      await hold({});
    }
    // The same figure through a poor webcam: points that shake, most of all in depth, single wild pictures, 20 a second, feet out of sight.
    await S(() => {
      let seed = 7;
      const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647), g = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.7;
      window.__poor = (m) => {
        m.body.forEach((v, i) => { const wild = rnd() < 0.02 ? 0.25 : 0; v.x += 0.008 * g() + wild * g(); v.y += 0.008 * g() + wild * g(); v.z += 0.035 * g() + wild * g(); if (i > 26) v.seen = 0.3 + 0.15 * g(); });
        m.pic.forEach((v, i) => { v.y += 0.0025 * g(); if (i > 26) v.seen = m.body[i].seen; });
        return m;
      };
      const c = window.__studio.capture;
      clearInterval(window.__feed);
      window.__feed = setInterval(() => c.eye.current && c.seen(window.__poor(window.__man(window.__act()))), 50);
    });
    await hold({});
    /** How far each joint strays while the person stands still, and the quickest twitch (degrees, degrees a picture). */
    const shake = () => S(async () => {
      const { stage } = window.__studio, names = ['Spine2', 'Head', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm'], b = names.map((n) => stage.bench.char.bones.get(n)), D = 57.3, first = b.map((x) => x.quaternion.clone()), was = b.map((x) => x.quaternion.clone());
      let far = 0, twitch = 0, which = '';
      for (const end = performance.now() + 3000; performance.now() < end;) { await new Promise(requestAnimationFrame); b.forEach((x, i) => { far = Math.max(far, x.quaternion.angleTo(first[i]) * D); const d = x.quaternion.angleTo(was[i]) * D; if (d > twitch) (twitch = d), (which = names[i]); was[i].copy(x.quaternion); }); }
      return { which, far: +far.toFixed(1), twitch: +twitch.toFixed(1) };
    });
    const sh = await shake();
    ok(sh.far < 20 && sh.twitch < 5, `${id}: standing still in front of a poor camera, it does not snap about, and drifts little ${JSON.stringify(sh)}`);
    const hop = await S(async () => {
      const { stage } = window.__studio, f = stage.bench.char.bones.get('LeftFoot'), y = () => f.getWorldPosition(stage.camera.position.clone()).y, y0 = y(), out = [];
      for (const [jump, secs] of [[0.16, 0.38], [0.02, 0.6]]) {
        const t0 = performance.now();
        window.__act = () => { const u = (performance.now() - t0) / 1000 / secs; return { jump: u < 1 ? 4 * jump * u * (1 - u) : 0 }; };
        let top = 0;
        while (performance.now() - t0 < 1400) { await new Promise(requestAnimationFrame); top = Math.max(top, y() - y0); }
        out.push(+(top / stage.bench.ik.legs[0].length).toFixed(2));
      }
      return out;
    });
    ok(hop[0] > 0.13 && hop[1] < 0.03, `${id}: a 16 cm hop with the feet out of sight is a jump, a stretch is not ${JSON.stringify(hop)} legs`);
    await figure();
    // A leap with the arm swung down on landing, started 0.8 s into the take.
    const leap = () => S(() => { const { w } = window.__studio.capture; window.__act = () => {
      if (w.step !== 'record') return {};
      const t = (performance.now() - w.at) / 1000 - 0.8, k = (a, b) => Math.min(1, Math.max(0, (t - a) / (b - a)));
      return { crouch: 0.2 * Math.sin(Math.PI * k(0, 0.4)), jump: t > 0.4 && t < 1 ? 0.4 * Math.sin(Math.PI * k(0.4, 1)) : 0, right: -1.35 + 2.7 * k(0.1, 0.6) - 2.2 * k(0.85, 1.05) };
    }; });
    await leap();
    await click('[data-secs="3"]');
    await click('[data-action=record]');
    await until(() => S(() => window.__studio.capture.w.step === 'review'), 'the take', 15000);
    const c = await S(() => { const c = window.__studio.doc.clip, at = (l) => c.keyframes.find((k) => k.label === l)?.time; return { d: c.duration, keys: c.keyframes.length, wind: at('Windup'), hit: at('Contact'), jump: Math.max(...c.keyframes.map((k) => k.jump ?? 0)), tail: c.keyframes.some((k) => Object.keys(k.bones).some((b) => /Tail|Tentacle/.test(b))), game: !!c.fromGame }; });
    ok(c.d > 1 && c.d < 2.4 && c.wind < c.hit && c.hit - c.wind > 0.15 && c.hit - c.wind < 0.5 && c.jump > 0.3 && !c.tail && !c.game, `${id}: the leap is cut to length, top and landing marked, tail left to the game ${JSON.stringify(c)}`);
    const played = await S(async () => { const { stage } = window.__studio; let top = 0; stage.time = 0; stage.play(true); const y0 = stage.bench.char.bones.get('LeftFoot').getWorldPosition(stage.camera.position.clone()).y; for (let i = 0; i < 400 && stage.playing; i++) { await new Promise(requestAnimationFrame); top = Math.max(top, stage.bench.char.bones.get('LeftFoot').getWorldPosition(stage.camera.position.clone()).y - y0); } return top; });
    ok(played > 0.3 * leg, `${id}: played back, it leaves the ground (${(played / leg).toFixed(2)} legs)`);
    await click('[data-action=keep]');
    const file = join(root, `content/animations/${id}/attack_primary.json`);
    await until(() => existsSync(file), 'the saved take', 4000);
    ok(JSON.parse(readFileSync(file, 'utf8')).captured, `${id}: saved`);
    // An idle: no jumps, and the lap closes.
    await S(() => { window.__studio.doc.dirty = false; });
    await open(id, 'idle');
    await camera();
    await figure();
    await counted();
    await S(() => { window.__act = () => { const t = performance.now() / 1000; return { left: -1.3 + 0.25 * Math.sin(t * 1.7), right: -1.3 + 0.2 * Math.sin(t * 2.3), crouch: 0.04 + 0.03 * Math.sin(t * 2), jump: Math.max(0, Math.sin(t * 2)) * 0.2 }; }; });
    await click('[data-action=record]');
    await until(() => S(() => window.__studio.capture.w.step === 'review'), 'the idle', 18000);
    const seam = await S(() => { const { stage, doc } = window.__studio, c = doc.clip, snap = (t) => { stage.playing = false; stage.time = t; stage.poseClip(t, false); return [...stage.bench.char.bones].map(([, b]) => b.quaternion.clone()); }, a = snap(0), b = snap(c.duration - 0.001); return { loop: c.loop, jump: c.keyframes.some((k) => k.jump), off: Math.max(...a.map((q, i) => q.angleTo(b[i]))), d: c.duration }; });
    ok(seam.loop && !seam.jump && seam.off < 0.03, `${id}: an idle loops without a seam and never leaves the ground ${JSON.stringify(seam)}`);
    await click('[data-action=camera-off]');
  }
  ok(!away.size, `the page talks to nobody but its own server ${[...away].join(', ')}`);
  ok(!(await S(() => window.__recorded)), 'nothing records the picture');
  await open('trench_hound', 'attack_primary');
  ok(await S(() => !document.querySelector('[data-action=camera]') && /four legs/.test(document.querySelector('.right').textContent)), 'a four-legged Kaiju says why it cannot');

  // 3. The leap in the game.
  if (only.includes('razormaw_scout')) {
    const tv = await browser.newPage();
    await tv.setViewport({ width: 1280, height: 720 });
    watch(tv, 'tv', problems);
    await tv.goto(`${srv.base}/tv?demo=climax&panel=0&wave=1`);
    await tv.waitForFunction('/razor/i.test(window.__tv?.stats().kaiju) && !window.__tv.stats().deploying', { timeout: 60000 });
    await tv.bringToFront();
    await until(() => tv.evaluate(() => !window.__demo.busy()), 'a calm /tv', 20000);
    await tv.evaluate(() => { window.__top = 0; window.__w = 0; const f = () => { const k = window.__tv.feet().kaiju; if (k) window.__top = Math.max(window.__top, Math.min(...k.height)); window.__w = Math.max(window.__w, ...window.__tv.clips().kaiju.filter((c) => c.clip === 'attack_primary').map((c) => c.w)); requestAnimationFrame(f); }; f(); window.__demo.run('Shield Block'); });
    await until(() => tv.evaluate(() => window.__w > 0.9), 'the take on /tv', 40000);
    await sleep(3500);
    const r = await tv.evaluate(() => ({ top: window.__top, w: window.__w, now: window.__tv.feet().kaiju.height, errors: window.__tv.errors().length }));
    ok(r.top > 0.5 && r.now.every((h) => Math.abs(h) < 0.05) && !r.errors, `/tv plays the leap: both feet off the ground, then down again ${JSON.stringify(r)}`);
  }
} catch (e) {
  problems.push(e.message);
  console.log(`  FAIL ${e.stack}`);
} finally {
  await browser.close();
  srv.stop();
}
console.log(problems.length ? `${problems.length} problem(s)\n${problems.join('\n')}` : 'capture ok');
process.exit(problems.length ? 1 : 0);
