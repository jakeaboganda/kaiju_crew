// Two-camera capture against a body whose every joint is known.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Pair } from '../src/studio/capture/pair.ts';

const noise = (seed) => { const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647; return () => (r() + r() + r() + r() - 2) * 1.7; };
const MAIN = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
/** Someone who waves, steps and turns a little. Metres from the hips, x to their left, z ahead. */
function body(t) {
  const m = Array.from({ length: 33 }, () => new THREE.Vector3(0, 0.7, 0)), v = (...a) => new THREE.Vector3(...a);
  const limb = (from, l, up, out, s) => from.clone().add(v(s * Math.cos(up) * Math.cos(out), Math.sin(up), Math.cos(up) * Math.sin(out)).multiplyScalar(l));
  for (const [s, k] of [[1, 0], [-1, 1]]) {
    m[11 + k] = v(0.18 * s, 0.5, 0), m[23 + k] = v(0.1 * s, 0, 0);
    const up = 0.9 * Math.sin(t * 1.9 + k * 1.3), out = 0.7 + 0.8 * Math.sin(t * 1.3 + k * 2);
    m[13 + k] = limb(m[11 + k], 0.28, up, out, s), m[15 + k] = limb(m[13 + k], 0.25, up + 0.5, out + 0.6, s);
    m[17 + k] = m[19 + k] = m[21 + k] = m[15 + k];
    m[25 + k] = limb(m[23 + k], 0.42, -1.3 + 0.25 * Math.sin(t * 1.5 + k * 3), 1.4, s), m[27 + k] = limb(m[25 + k], 0.42, -1.7, 1.4, s), m[29 + k] = m[31 + k] = m[27 + k];
  }
  m[0].set(0, 0.72, 0.1);
  const turn = new THREE.Quaternion().setFromAxisAngle(v(0, 1, 0), 0.4 * Math.sin(t * 0.9));
  return m.map((p) => p.clone().applyQuaternion(turn));
}
/** What a tracker makes of it: shaky, worst in depth, which it also flattens. */
function seen(t, real, cam, g, hide = []) {
  const inv = cam.clone().invert();
  return { t, body: real.map((p, i) => { const q = p.clone().applyQuaternion(inv), far = hide.includes(i); return { x: q.x + (far ? 0.15 : 0.008) * g(), y: q.y + (far ? 0.15 : 0.008) * g(), z: q.z * 0.8 + 0.04 * g(), seen: far ? 0.1 : 0.95 }; }), pic: real.map((p) => ({ x: p.x / 2.4, y: 0.5 + p.y / 2.4, z: 0, seen: 0.95 })) };
}
const rig = (deg, tip, late, hide) => {
  const cam = new THREE.Quaternion().setFromEuler(new THREE.Euler(tip / 57.3, deg / 57.3, 0.05, 'YXZ')), pair = new Pair(), g = noise(7), one = new THREE.Quaternion();
  for (let i = 0; i < 180; i++) { const t = i / 30; pair.add(0, seen(t, body(t), one, g)); pair.add(1, seen(t + late + 0.013, body(t + 0.013), cam, g)); }
  const began = performance.now();
  pair.link = pair.solve(0);
  const ms = performance.now() - began, err = [[], []];
  for (let i = 0; i < 60; i++) {
    const t = 1 + i / 15, real = body(t), a = seen(t, real, one, g, hide), f = pair.fuse(a);
    for (const j of MAIN) for (const [k, s] of [[0, a], [1, f]]) err[k].push(new THREE.Vector3(s.body[j].x, s.body[j].y, s.body[j].z).distanceTo(real[j]));
  }
  const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length;
  return { link: pair.link, off: pair.link.turn.angleTo(cam) * 57.3, one: mean(err[0]) * 100, two: mean(err[1]) * 100, ms };
};
for (const [deg, tip, late] of [[60, 0, 0], [-75, -12, 0.08], [90, 8, -0.06], [35, 5, 0.12], [135, -5, 0.05]]) test(`a second camera ${deg}° round, tipped ${tip}°, ${late * 1000} ms late`, (c) => {
  const r = rig(deg, tip, late, []);
  c.diagnostic(`turn off by ${r.off.toFixed(1)}°, late ${r.link.late}, size ${r.link.size.toFixed(2)}; joints off by ${r.one.toFixed(1)} cm with one, ${r.two.toFixed(1)} cm with two; left over ${(r.link.error * 100).toFixed(1)} cm; ${r.ms.toFixed(0)} ms`);
  assert.ok(r.off < 6 && Math.abs(r.link.late - late) < 0.03 && r.two < 0.55 * r.one);
});
test('an arm hidden from the first camera is taken from the second', (c) => {
  const r = rig(70, 0, 0.03, [13, 15]);
  c.diagnostic(`${r.one.toFixed(1)} cm with one, ${r.two.toFixed(1)} cm with two`);
  assert.ok(r.two < 0.35 * r.one);
});
test('with nothing from the second camera the first stands', () => {
  const pair = new Pair(), g = noise(3), s = seen(1, body(1), new THREE.Quaternion(), g);
  pair.add(0, s);
  assert.equal(pair.solve(0), null);
  assert.equal(pair.fuse(s), s);
});
