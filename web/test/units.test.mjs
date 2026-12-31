// `npm run test`: the pieces that can be checked without a picture.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';

let vite;
const load = (f) => vite.ssrLoadModule(`/src/${f}`);
before(async () => { vite = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } }); });
after(() => vite.close());

test('hearts: what is left, what has just gone, what a hit is called', async () => {
  const { heartsHtml } = await load('shared/hearts.ts'), { hitLine } = await load('shared/words.ts');
  const kinds = (h) => [...h.matchAll(/<i class="(\w*)"/g)].map((m) => m[1]);
  assert.deepEqual(kinds(heartsHtml(3, 3)), ['on', 'on', 'on']);
  assert.deepEqual(kinds(heartsHtml(1, 3, 2)), ['on', 'lost', '']);
  assert.equal(hitLine('NOVA', 2).replace('\uFE0E', ''), 'NOVA HIT — 2 ♥ LEFT');
  assert.equal(hitLine('NOVA', 1).replace('\uFE0E', ''), 'NOVA HIT — 1 ♥ LEFT!');
  assert.equal(hitLine('NOVA', 0), 'NOVA DOWN!');
});

test('the drop fits the time the server gives it, for the biggest crew', async () => {
  const i = await load('shared/intro.ts');
  const { timers } = JSON.parse(readFileSync(new URL('../../content/balance.json', import.meta.url), 'utf8'));
  assert.ok(i.landsAt(5) + i.HOLD_MS + i.SWOOP_MS <= timers.battle_intro_ms);
  assert.ok(timers.battle_intro_ms - (i.landsAt(5) + i.HOLD_MS + i.SWOOP_MS) < 150, 'no dead air before the targets');
  assert.equal(i.altitude(0, 0), 180);
  assert.equal(i.altitude(i.landsAt(3), 3), 0);
});

test('nobody stands inside the creature, or nearer its skin than a metre and a half', async () => {
  const THREE = await load('../node_modules/three/build/three.module.js').catch(() => import('three'));
  const { Hull, CLEAR, GIRTH, METRE, OFFSET } = await load('tv/standoff.ts');
  // A round body 3 units across and 10 high, standing at (8, 0, 0).
  const skin = [];
  for (let y = 0; y <= 10; y += 0.5) for (let a = 0; a < Math.PI * 2; a += 0.05) skin.push(new THREE.Vector3(8 + 3 * Math.cos(a), y, 3 * Math.sin(a)));
  const hull = new Hull(), h = 1.3;
  hull.set(skin, new THREE.Vector3(8, 0, 0));
  for (const at of [[8, 0, 0], [6, 4, 1], [5.2, 0, -0.5], [9, 8, 2.9]]) {
    const p = hull.clear(new THREE.Vector3(...at), h);
    const d = Math.hypot(p.x - 8, p.z);
    assert.ok(d >= 3 + h * GIRTH + CLEAR - 0.02, `${at} ends ${d} from the middle`);
    assert.ok(hull.gap(p, h) >= 1.45, `${at}: ${hull.gap(p, h)} m of air`);
  }
  const far = new THREE.Vector3(-5, 0, 2);
  assert.ok(hull.clear(far, h).equals(far), 'somebody well clear is left alone');
  const face = hull.face(new THREE.Vector3(8, 6, 0), new THREE.Vector3(-1, 0, 0), 0.6);
  assert.ok(Math.abs(face.x - (5 - OFFSET)) < 0.02, 'a blow lands on the near face, just off it');
  assert.equal(METRE, 1 / 8);
});

test('a mech keeps to its arc while the ground turns, and rides it when it stands', async () => {
  const THREE = await import('three');
  const { Mover } = await load('tv/duel.ts');
  const g = new THREE.Group(), m = new Mover(g, () => null);
  m.place(0, 0);
  m.go(4, 1, { z: 4, skid: true, path: (t, out) => out.set(4 * Math.sin((t * Math.PI) / 2), 0, 4 - 4 * Math.cos((t * Math.PI) / 2)) });
  for (let i = 0; i < 30; i++) m.update(1 / 60);
  assert.ok(Math.abs(Math.hypot(g.position.x, g.position.z - 4) - 4) < 1e-6, 'on the circle half way');
  for (let i = 0; i < 40; i++) m.update(1 / 60);
  assert.ok(g.position.distanceTo(new THREE.Vector3(4, 0, 4)) < 1e-6);
  m.carry(Math.PI / 2, 0, 0, true);
  assert.ok(Math.hypot(g.position.x - 4, g.position.z + 4) < 1e-6, `turned with the ground: ${g.position.toArray()}`);
});

test('every wave says what its split model would be called', () => {
  const waves = JSON.parse(readFileSync(new URL('../../content/waves.json', import.meta.url), 'utf8')).waves;
  const script = readFileSync(new URL('../../scripts/split_kaiju_parts.py', import.meta.url), 'utf8');
  for (const w of waves) {
    const map = w.breakable_mesh_map;
    assert.match(map.file, /^kaijus\/\w+_parts\.glb$/);
    assert.ok(map.meshes.core, `${w.id} has chest plates over its Core`);
    for (const id of Object.keys(map.meshes)) assert.ok(id === 'core' || w.parts.some((p) => p.id === id), `${w.id}: ${id} is one of its parts`);
    for (const n of Object.values(map.meshes).flat()) assert.ok(script.includes(`"${n}":`), `the split script knows ${n}`);
  }
});
