// The animation studio, end to end: pose, mirror, undo, zones, physics, save, and /tv playing what was saved.
//   node scripts/studio-check.mjs [--port 8887] [--shots demo/work/studio]
// Runs on a root of its own (content copied, nothing in content/animations is touched).
import { cpSync, mkdirSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch, sleep, startServer, until, watch } from './lib/session.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const shots = resolve(arg('--shots', '../demo/work/studio')), problems = [];
const stage = resolve(process.env.KAIJU_ROOT ?? '../demo/work/stage'), root = join(shots, 'root');
mkdirSync(shots, { recursive: true });
rmSync(root, { recursive: true, force: true });
mkdirSync(root);
cpSync(join(stage, 'content'), join(root, 'content'), { recursive: true, dereference: true });
rmSync(join(root, 'content/animations'), { recursive: true, force: true });
for (const n of ['web', 'assets', 'presets']) symlinkSync(join(stage, n), join(root, n));
const ok = (yes, what) => { console.log(`  ${yes ? 'ok  ' : 'FAIL'} ${what}`); if (!yes) problems.push(what); };
const srv = await startServer({ port: +arg('--port', 8887), root, flags: ['--studio'] });
const browser = await launch();
const near = (a, b, e) => Math.abs(a - b) <= e;
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 1600, height: 900 });
  watch(p, 'studio', problems);
  const S = (f, ...a) => p.evaluate(f, ...a);
  const click = (sel) => S((s) => document.querySelector(s).click(), sel);
  const loaded = () => until(() => S(() => window.__studio?.stage.bench && !document.querySelector('.wait')), 'the model', 60000);
  const model = async (id, clip = '') => { await p.goto(`${srv.base}/studio?model=${id}${clip && `&clip=${clip}`}`); await loaded(); await sleep(500); };
  await model('volt_shrike');
  const ids = await S(() => window.__studio.stage.models().map((m) => m.id));
  ok((await S(() => window.__studio.stage.dots.children.length)) > 15 && !(await S(() => document.querySelector('.note'))), 'the Kaiju is up with its joints');
  ok(ids.length === 11, `5 Kaijus and 6 mechs on the list (${ids.length})`);
  await p.screenshot({ path: join(shots, '1-open.png') });

  // Pick a wing joint in the view, turn it with the gizmo's own events, and see the other side follow.
  const wing = await S(() => { const s = window.__studio.stage, b = s.bench.char.bones.get('LeftWing'), v = b.getWorldPosition(s.camera.position.clone()).project(s.camera), r = document.querySelector('canvas').getBoundingClientRect(); return [r.left + (v.x / 2 + 0.5) * r.width, r.top + (0.5 - v.y / 2) * r.height]; });
  await p.mouse.click(...wing);
  const picked = await S(() => window.__studio.stage.bone);
  ok(/Wing|Arm|Shoulder|Spine|UpLeg/.test(picked ?? ''), `a click on the wing's root picks a joint there (${picked})`);
  const seek = (t) => S((x) => { const s = window.__studio.stage; s.seek(x); s.onTime(); }, t);
  /** Hold the gizmo and turn: what a drag does, without having to find a ring's pixels. */
  const turn = (bone, axis, deg) => S((bone, axis, deg) => {
    const { stage } = window.__studio;
    stage.onPick(bone);
    stage.gizmo.dispatchEvent({ type: 'dragging-changed', value: true });
    const b = stage.bench.char.bones.get(bone);
    b[`rotate${axis}`]((deg * Math.PI) / 180);
    stage.gizmo.dispatchEvent({ type: 'objectChange' });
    stage.gizmo.dispatchEvent({ type: 'dragging-changed', value: false });
  }, bone, axis, deg);
  const keyAt = (t) => S((x) => window.__studio.doc.clip.keyframes.find((k) => Math.abs(k.time - x) < 0.02), t);
  const setKey = async (t, label, hit) => { await seek(t); await S(() => document.querySelector('[data-action=add-key]:not(:disabled)')?.click()); await S((x, label, hit) => window.__studio.doc.edit('label', (c) => { const k = c.keyframes.find((k) => Math.abs(k.time - x) < 0.02); k.label = label; if (hit) (k.hitstopAt = 0.12), (k.vfxCue = 'foot_dust'); }), t, label, hit); };
  await setKey(0.6, 'Windup');
  await setKey(0.8, 'Contact', true);
  await setKey(1.3, 'Recover');
  await seek(0.6);
  await turn('LeftWing', 'Z', 35);
  const k = await keyAt(0.6), k0 = await keyAt(0);
  ok(k.bones.LeftWing && k.bones.RightWing, 'the mirror keys the right wing too');
  const heights = await S(() => { const s = window.__studio.stage, y = (n) => { const b = s.bench.char.bones.get(n); b.updateWorldMatrix(true, false); return b.getWorldPosition(s.camera.position.clone()).y; }; return [y('LeftWing1'), y('RightWing1')]; });
  ok(near(heights[0], heights[1], 1.2), `both wings are up (${heights.map((x) => x.toFixed(2))})`);
  ok(JSON.stringify(k0.bones.LeftWing) !== JSON.stringify(k.bones.LeftWing), 'the first key keeps the stance');
  await turn('Neck', 'X', -18);
  await p.keyboard.down('Control'); await p.keyboard.press('z'); await p.keyboard.up('Control');
  ok(!(await keyAt(0.6)).bones.Neck, 'Ctrl+Z takes the neck back');
  await p.keyboard.down('Control'); await p.keyboard.press('y'); await p.keyboard.up('Control');
  ok(!!(await keyAt(0.6)).bones.Neck, 'Ctrl+Y puts it back');
  await click('[data-view=onion]');
  await sleep(400);
  await p.screenshot({ path: join(shots, '2-pose.png') });
  await click('[data-view=onion]');

  // Zones: one placed by a click on the hide, one written in by its numbers.
  await click('[data-tab=deform]');
  await sleep(300);
  await click('[data-action=place-zone]');
  const spot = await S(() => { const s = window.__studio.stage, b = s.bench.char.bones.get('Head'), v = b.getWorldPosition(s.camera.position.clone()).project(s.camera), r = document.querySelector('canvas').getBoundingClientRect(); return [r.left + (v.x / 2 + 0.5) * r.width, r.top + (0.5 - v.y / 2) * r.height]; });
  await p.mouse.click(...spot);
  await sleep(200);
  const z0 = await S(() => window.__studio.doc.clip.deformDefinitions[0]);
  ok(z0?.name === 'eye_blink', `a click places the first zone, eye_blink (${z0?.center})`);
  await S(() => {
    const { doc, stage } = window.__studio;
    doc.edit('shape', (c) => {
      const z = c.deformDefinitions[0];
      Object.assign(z, { deltaMode: 'scale', vector: [0, -0.9, 0], radius: [0.5, 0.35, 0.5] });
      const b = stage.bench.char, w = b.bones.get('LeftWing1');
      c.deformDefinitions.push({ name: 'wing_spread', meshName: stage.meshName, shape: 'ellipsoid', center: [3.2, 8.5, -1.5], radius: [4.5, 4.5, 4.5], falloff: 0.6, deltaMode: 'fan', vector: [1.6, 0.9, 0], mirror: true, bones: ['LeftWing', 'LeftWing1', 'LeftWing2'] });
    });
    stage.selectZone(1);
  });
  const counts = await S(() => window.__studio.doc.clip.deformDefinitions.map((z) => window.__studio.stage.zoneCount(z)));
  ok(counts.every((n) => n > 20), `both zones hold skin (${counts} vertices)`);
  await sleep(300);
  await p.screenshot({ path: join(shots, '3-zone.png') });
  await click('[data-tab=pose]');
  const weigh = (t, w) => S((t, w) => window.__studio.doc.edit('weights', (c) => { for (const k of c.keyframes) if (Math.abs(k.time - t) < 0.02) k.deformers = { ...k.deformers, ...w }; else k.deformers = { eye_blink: 0, wing_spread: 0, ...k.deformers }; }), t, w);
  await weigh(0.6, { eye_blink: 1, wing_spread: 1 });
  await seek(0.6);
  await sleep(200);
  const inf = () => S(() => [...window.__studio.stage.bench.char.skinned.morphTargetInfluences]);
  ok((await inf()).every((x) => x > 0.95), `the sliders move real morph targets (${await inf()})`);
  // Wings and jaws are meshes of their own: a zone that did not reach them would tear them off the body.
  const torn = () => { const c = window.__studio.stage.bench.char; return c.patches?.filter((m) => m.morphTargetInfluences !== c.skinned.morphTargetInfluences || m.geometry.morphAttributes.position !== c.skinned.geometry.morphAttributes.position).length; };
  ok((await S(torn)) === 0, 'and every piece cut from the body bends with it');
  await p.screenshot({ path: join(shots, '4-spread.png') });

  await click('[data-tab=motion]');
  await click('[data-preset=colossal_heavy]');
  ok((await S(() => window.__studio.doc.clip.transitionProfile.preset)) === 'colossal_heavy', 'Colossal Heavy is on');
  await p.screenshot({ path: join(shots, '5-motion.png') });
  await click('[data-action=blend]');
  const seen = new Set();
  let low = 9;
  for (let i = 0; i < 24; i++) {
    const r = await S(() => { const s = window.__studio.stage; return { on: s.previewing, clips: s.playingClips().map((x) => x.clip), low: Math.min(...s.bench.ik.legs.map((l) => l.contact.y)) }; });
    r.clips.forEach((c) => seen.add(c));
    low = Math.min(low, r.low);
    if (i === 9) await p.screenshot({ path: join(shots, '6-blend.png') });
    if (!r.on && i > 5) break;
    await sleep(250);
  }
  ok(seen.has('attack_primary') && low > -0.15, `the blend preview runs the attack with the feet on the floor (${[...seen]}, lowest sole ${low.toFixed(2)})`);
  await click('[data-action=play]');
  await sleep(700);
  ok((await S(() => window.__studio.stage.time)) > 0.2, 'play runs the clip');
  ok((await S(() => window.__studio.stage.stats.fps)) > 40, `smooth (${Math.round(await S(() => window.__studio.stage.stats.fps))} fps)`);

  // Export → import comes out the same.
  const json = await S(() => JSON.stringify(window.__studio.doc.clip));
  await S(async (json) => { const dt = new DataTransfer(); dt.items.add(new File([json], 'x.json')); window.confirm = () => true; const i = document.querySelector('input[type=file]'); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true })); await new Promise((r) => setTimeout(r, 400)); }, json);
  ok((await S(() => JSON.stringify(window.__studio.doc.clip))) === json, 'a file goes out and comes back the same');
  // A co-pilot's patch goes on the undo stack like anything else.
  await S(() => window.__studio.applyPatch({ summary: 'x', keyframes: [{ time: 0.3, bones: [{ bone: 'Head', x: -10, y: 0, z: 0 }], deformers: [{ name: 'eye_blink', weight: 1 }] }], transition: null }));
  ok(!!(await keyAt(0.3))?.bones.Head, 'a co-pilot patch adds its key');
  await S(() => window.__studio.doc.undo());
  ok(!(await keyAt(0.3)), 'and one undo takes it out again');

  // The game, with the studio open next to it.
  const tv = await browser.newPage();
  await tv.setViewport({ width: 1280, height: 720 });
  watch(tv, 'tv', problems);
  await tv.goto(`${srv.base}/tv?demo=climax&panel=0&wave=4`);
  await tv.waitForFunction('window.__tv?.stats().kaiju === "volt_shrike" && !window.__tv.stats().deploying', { timeout: 60000 });
  ok((await tv.evaluate(() => window.__tv.clips().kaiju.length)) === 0, '/tv has nothing authored to play yet');
  await p.bringToFront();
  await click('[data-action=save]');
  const path = join(root, 'content/animations/volt_shrike/attack_primary.json');
  await until(() => existsSync(path), 'the saved file', 4000);
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  ok(saved.keyframes.length === 4 && saved.deformDefinitions.length === 2 && saved.transitionProfile.preset === 'colossal_heavy', 'Save Clip writes keys, zones and profile');
  await tv.bringToFront();
  // The sandbox has no socket of its own: it reads the library when it loads.
  await tv.reload();
  await tv.waitForFunction('window.__tv?.stats().kaiju === "volt_shrike" && !window.__tv.stats().deploying', { timeout: 60000 });
  await sleep(2500);
  await tv.evaluate(() => { window.__seen = { clips: {}, morphs: {} }; setInterval(() => { const c = window.__tv.clips(); for (const x of c.kaiju) window.__seen.clips[x.clip] = Math.max(window.__seen.clips[x.clip] ?? 0, x.w); for (const [n, w] of Object.entries(c.morphs)) window.__seen.morphs[n] = Math.max(window.__seen.morphs[n] ?? 0, w); }, 30); window.__demo.run('Heart Lost'); });
  await until(() => tv.evaluate(() => window.__seen.morphs.wing_spread > 0.5), 'the authored attack on /tv', 40000).catch(() => {});
  await tv.screenshot({ path: join(shots, '7-tv.png') });
  await sleep(1500);
  const played = await tv.evaluate(() => window.__seen);
  ok(played.clips.attack_primary > 0.9 && played.morphs.eye_blink > 0.5 && played.morphs.wing_spread > 0.5, `/tv plays it, deformers and all ${JSON.stringify(played)}`);
  ok((await tv.evaluate(() => window.__tv.errors().length)) === 0, 'no stage errors');
  await tv.close();

  // A real room hears of a save at once.
  const { code } = await (await fetch(`${srv.base}/api/rooms`, { method: 'POST' })).json();
  const heard = new Promise((res) => { const ws = new WebSocket(`${srv.base.replace('http', 'ws')}/ws?room=${code}&role=tv`); ws.onmessage = (m) => { const f = JSON.parse(m.data); if (f.type === 'animation') res(f); }; ws.onopen = () => setTimeout(() => void click('[data-action=save]'), 300); });
  const msg = await Promise.race([heard, sleep(5000)]);
  ok(msg?.model === 'volt_shrike' && msg.clip === 'attack_primary', 'an open TV is told to load it again');

  await S(() => (window.__studio.doc.dirty = false));
  await model('blade_arm', 'special_cleave');
  await seek(0.5);
  await turn('RightArm', 'Z', 40);
  await turn('Spine2', 'Y', 20);
  await sleep(300);
  await p.screenshot({ path: join(shots, '8-mech.png') });
  ok((await keyAt(0.5))?.bones.LeftArm, 'a mech poses the same way');
  await S(() => (window.__studio.doc.dirty = false));
  for (const id of ids.filter((x) => !['volt_shrike', 'blade_arm'].includes(x))) {
    await model(id);
    const up = await S(() => ({ joints: window.__studio.stage.dots.children.length, reach: window.__studio.stage.reach(), note: document.querySelector('.note')?.textContent }));
    const own = await S(() => { const r = window.__studio.stage.rig; return r.split === undefined || (r.split && r.chest !== null && [...r.parts.values()].every((x) => x.patch)); });
    ok(own, `${id} wears only pieces cut from its own body`);
    if (id === 'razormaw_scout') {
      const gone = await S(() => { const { char } = window.__studio.stage.bench, leg = char.bones.get('LeftUpLeg'), tip = char.bones.get('Tail5'); if (!tip) return 'no tail joints'; const i = char.skinned.skeleton.bones.indexOf(tip), g = char.skinned.geometry, J = g.attributes.skinIndex, W = g.attributes.skinWeight; let n = 0; for (let v = 0; v < J.count; v++) if (J.getX(v) === i && W.getX(v) > 0.9) n++; return n > 100 && !leg.getObjectByName(tip.name) ? '' : `${n} corners on the tip`; });
      ok(!gone, `its tail has joints of its own and hangs from no leg ${gone}`);
    }
    ok(up.joints > 15 && up.reach && !up.note, `${id} loads: ${up.joints} joints, ${up.reach?.gap} from the opponent ${up.note ?? ''}`);
    await p.screenshot({ path: join(shots, `m-${id}.png`) });
  }
} catch (e) {
  problems.push(e.stack);
} finally {
  await browser.close();
  srv.stop?.();
}
console.log(problems.length ? `${problems.length} problem(s):\n${problems.join('\n')}` : 'studio check passed');
process.exit(problems.length ? 1 : 0);
