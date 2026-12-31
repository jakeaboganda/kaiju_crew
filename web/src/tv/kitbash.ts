// What tells six mechs on the same chassis apart from across a room: a shield, blades, pods, wings, a
// turbine, a dish. All of it is bolted together here from chamfered plate, tube and lamp, two draw calls
// a piece, on the slots the rig already measures from its own skin (AttachmentNormalizer.ts).
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { loadOptional } from './assets/optional';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Livery } from '../shared/liveries';
import { COAT_METAL, COAT_PARS, COAT_ROUGH, coatGlsl, makeCoat, type Coat as PaintCoat } from './coat';

type V3 = [number, number, number];
type Coat = 'a' | 'b' | 'steel' | 'dark' | 'glow';
interface Bit { g: THREE.BufferGeometry; c: Coat; at?: V3; turn?: V3; k?: V3 }
/** One assembly on one slot. Units are the ten-unit body's; the frame is the slot's own. */
interface Piece {
  socket: string; bits: Bit[];
  /** The sculpted model that takes the place of `bits`, and where it sits on the slot; `lit`: which of its paint is a lamp. */
  glb?: { file: string; at: THREE.Matrix4; lit?: string };
  /** What stays lit on the model. */
  lights?: Bit[];
  /** Where on the slot it turns about. */
  home?: V3;
  /** What it does in a fight: a shield that leaves the arm, guns that kick, wings that open, a core that beats. */
  move?: 'float' | 'recoil' | 'flare' | 'pulse';
  side?: 1 | -1;
  spin?: { axis: 'x' | 'y' | 'z'; speed: number }; /** Mouths of its jets. */ jets?: V3[] }

const D = Math.PI / 180;
const box = (w: number, h: number, d: number, r = 0.08) => new RoundedBoxGeometry(w, h, d, 1, Math.min(r, w / 2.1, h / 2.1, d / 2.1));
/** A tube along +Z, open at the front when it has a bore. */
const tube = (r: number, len: number, n = 14, r2 = r) => new THREE.CylinderGeometry(r2, r, len, n).rotateX(Math.PI / 2);
const ring = (r: number, t: number, n = 28) => new THREE.TorusGeometry(r, t, 8, n);
/** A flat plate cut to an outline (in X/Y) and chamfered. */
function plate(pts: [number, number][], thick: number, bevel = 0.05) {
  const s = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
  return new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: true, bevelSegments: 1, bevelSize: bevel, bevelThickness: bevel, curveSegments: 1 }).translate(0, 0, -thick / 2);
}
const pair = (f: (s: 1 | -1) => Bit[]): Bit[] => [...f(1), ...f(-1)];

// Limb slots: +Y runs back up the limb and +Z is the front; the outside of the left arm is +X, of the right -X.
const out = (side: 'l' | 'r') => (side === 'l' ? 1 : -1);

function towerShield(): Piece {
  // A slab as tall as the pilot's nerve: worn along the left forearm, standing off its outside.
  const slab: [number, number][] = [[-1.5, 3.1], [-1, 3.8], [1, 3.8], [1.5, 3.1], [1.5, -2.8], [0.75, -4], [-0.75, -4], [-1.5, -2.8]];
  const small = slab.map(([x, y]) => [x * 0.72, y * 0.82] as [number, number]);
  const flat = (c: Coat, g: THREE.BufferGeometry, x: number, y = -0.35): Bit => ({ g, c, at: [x, y, 0.1], turn: [0, 90, 0] });
  return {
    socket: 'socket_weapon_l',
    bits: [
      flat('a', plate(slab, 0.26), 0.62), flat('b', plate(small, 0.12), 0.84), flat('steel', plate(slab.map(([x, y]) => [x * 0.42, y * 0.6] as [number, number]), 0.1), 0.95),
      { g: box(0.12, 3.6, 0.1), c: 'glow', at: [1.03, -0.35, 0.1] },
      { g: box(0.12, 0.1, 1.2), c: 'glow', at: [1.03, 0.75, 0.1] },
      { g: box(0.5, 1.5, 0.6), c: 'dark', at: [0.28, -0.1, 0.05] },
      ...pair((s) => [{ g: box(0.34, 4.2, 0.2), c: 'dark', at: [0.62, -0.35, 0.1 + s * 1.2] }]),
    ],
  };
}

function pauldron(side: 'l' | 'r', size: number): Piece {
  const o = out(side);
  return {
    socket: `socket_relic_shoulder_${side}`,
    bits: [
      { g: box(0.42 * size, 1.9 * size, 1.9 * size, 0.2), c: 'a', at: [o * 0.3, 0.3, 0], turn: [0, 0, -o * 14] },
      { g: box(0.3 * size, 1.1 * size, 1.45 * size, 0.14), c: 'b', at: [o * 0.52, 0.45, 0], turn: [0, 0, -o * 14] },
      { g: box(0.3 * size, 0.5 * size, 1.7 * size, 0.1), c: 'dark', at: [o * 0.2, -0.75 * size, 0], turn: [0, 0, -o * 6] },
      { g: box(0.08, 0.1, 1.0 * size), c: 'glow', at: [o * 0.72, 0.62, 0], turn: [0, 0, -o * 14] },
    ],
  };
}

/** Missile box and rail gun on one shoulder yoke (x to the mech's left, z ahead). */
function weaponPod(side: 'l' | 'r'): Piece {
  const o = out(side);
  const cells: Bit[] = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    cells.push({ g: tube(0.2, 0.16, 10), c: 'dark', at: [o * 0.2 + (i - 1) * 0.5, 1.15 + (j - 1) * 0.46, 1.28] });
    cells.push({ g: tube(0.11, 0.1, 8), c: 'glow', at: [o * 0.2 + (i - 1) * 0.5, 1.15 + (j - 1) * 0.46, 1.36] });
  }
  return {
    socket: side === 'l' ? 'socket_station_bridge' : 'socket_station_artillery',
    bits: [
      { g: box(1.75, 1.6, 2.4, 0.16), c: 'a', at: [o * 0.2, 1.15, 0.05] },
      { g: box(1.85, 0.4, 1.0, 0.1), c: 'b', at: [o * 0.2, 1.62, -0.55] },
      { g: box(0.7, 0.6, 0.8), c: 'dark', at: [0, 0.2, 0] },
      ...[-0.45, 0.45].map((x): Bit => ({ g: box(0.34, 0.5, 0.14), c: 'glow', at: [o * 0.2 + x, 1.1, -1.18] })),
      ...cells,
      // The rails run past the head, on the outside, nose up.
      { g: box(0.5, 0.62, 2.1, 0.1), c: 'b', at: [o * 1.45, 1.25, -0.1], turn: [-14, 0, 0] },
      ...[0.17, -0.17].map((y): Bit => ({ g: box(0.2, 0.13, 3.6, 0.04), c: 'steel', at: [o * 1.45, 1.92 + y, 2.2], turn: [-14, 0, 0] })),
      { g: box(0.1, 0.12, 2.6, 0.03), c: 'glow', at: [o * 1.45, 1.8, 1.8], turn: [-14, 0, 0] },
      { g: box(0.36, 0.6, 0.4, 0.06), c: 'dark', at: [o * 1.45, 2.32, 3.8], turn: [-14, 0, 0] },
    ],
  };
}

/** Back slot: +X to the mech's left, +Y up, and out of its back is -Z. */
function jumpPack(): Piece {
  const wing: [number, number][] = [[0, -0.5], [0.5, 0.5], [2.5, 2.5], [3.5, 3.0], [2.8, 1.3], [1.3, -0.2], [0.7, -0.9]];
  return {
    socket: 'socket_dorsal',
    jets: [[-0.72, -1.4, -1.1], [0.72, -1.4, -1.1]],
    bits: [
      { g: box(1.9, 2.1, 0.8, 0.2), c: 'a', at: [0, -0.1, -0.4] },
      { g: box(0.9, 1.5, 0.35, 0.1), c: 'dark', at: [0, 0.05, -0.9] },
      { g: box(0.5, 0.12, 0.1), c: 'glow', at: [0, 0.5, -1.1] },
      { g: box(0.5, 0.12, 0.1), c: 'glow', at: [0, 0.15, -1.1] },
      ...pair((s) => [
        { g: plate(s > 0 ? wing : wing.map(([x, y]) => [-x, y] as [number, number]).reverse(), 0.16), c: 'a', at: [s * 0.55, 0.35, -0.75], turn: [0, s * 22, 0] },
        { g: box(0.12, 3.4, 0.12, 0.03), c: 'glow', at: [s * 2.05, 2.05, -1.46], turn: [0, s * 22, -s * 46] },
        { g: tube(0.46, 1.0, 14, 0.32), c: 'dark', at: [s * 0.72, -0.95, -0.85], turn: [62, 0, 0] },
        { g: ring(0.42, 0.08, 18), c: 'b', at: [s * 0.72, -1.32, -1.05], turn: [62, 0, 0] },
        { g: tube(0.26, 0.12, 12), c: 'glow', at: [s * 0.72, -1.34, -1.07], turn: [62, 0, 0] },
      ]),
    ],
  };
}
function ankleVernier(side: 'l' | 'r'): Piece {
  return {
    socket: `socket_relic_calf_${side}`,
    bits: [
      { g: box(0.7, 1.3, 0.5, 0.12), c: 'a', at: [0, -0.7, -0.2] },
      ...pair((s) => [{ g: box(0.13, 0.95, 0.5, 0.04), c: 'b', at: [s * 0.42, -0.6, -0.35], turn: [-14, 0, 0] }]),
      { g: tube(0.22, 0.3, 12), c: 'dark', at: [0, -1.25, -0.42], turn: [60, 0, 0] },
      { g: tube(0.14, 0.1, 10), c: 'glow', at: [0, -1.36, -0.55], turn: [60, 0, 0] },
    ],
  };
}

function turbines(): Piece {
  return {
    socket: 'socket_dorsal',
    bits: [
      { g: box(1.5, 2.5, 0.7, 0.16), c: 'a', at: [0, 0.1, -0.35] },
      { g: box(0.5, 2.9, 0.4, 0.08), c: 'b', at: [0, 0.15, -0.72] },
      ...pair((s) => [
        { g: new THREE.CylinderGeometry(0.56, 0.56, 3.0, 16), c: 'dark', at: [s * 1.05, 0.45, -0.85], turn: [0, 0, -s * 7] },
        { g: new THREE.CylinderGeometry(0.4, 0.58, 0.45, 16), c: 'b', at: [s * 1.26, 2.12, -0.85], turn: [0, 0, -s * 7] },
        ...[-0.75, -0.1, 0.55, 1.2].map((y): Bit => ({ g: ring(0.62, 0.1).rotateX(Math.PI / 2), c: 'glow', at: [s * (1.05 + 0.123 * (y - 0.1)), 0.45 + y, -0.85], turn: [0, 0, -s * 7] })),
      ]),
    ],
  };
}
function conduit(): Piece {
  return { socket: 'socket_chest', bits: [{ g: ring(0.78, 0.16), c: 'b', at: [0, 0, 0.2] }, { g: ring(0.56, 0.08), c: 'glow', at: [0, 0, 0.3] }, { g: ring(0.26, 0.07, 16), c: 'glow', at: [0, 0, 0.32] }, { g: tube(0.6, 0.3, 20), c: 'dark', at: [0, 0, 0.08] }] };
}

/** The dish turns; the mast across from it does not. */
function radarDish(): Piece {
  const bowl = new THREE.SphereGeometry(1.55, 18, 6, 0, Math.PI * 2, 0, 0.92).translate(0, -1.55, 0).rotateX(Math.PI).translate(0, 0, 0);
  const tilt: V3 = [58, 0, 0];
  return {
    socket: 'socket_station_bridge',
    spin: { axis: 'y', speed: 0.5 },
    bits: [
      { g: new THREE.CylinderGeometry(0.2, 0.32, 1.5, 10), c: 'dark', at: [0, 0.6, 0] },
      { g: bowl, c: 'b', at: [0, 1.75, 0.1], turn: tilt },
      { g: ring(1.24, 0.07, 32).rotateX(Math.PI / 2), c: 'glow', at: [0, 1.96, 0.45], turn: tilt },
      { g: new THREE.CylinderGeometry(0.05, 0.05, 1.1, 6), c: 'steel', at: [0, 2.05, 0.6], turn: tilt },
      { g: new THREE.SphereGeometry(0.17, 10, 8), c: 'glow', at: [0, 2.36, 1.08] },
    ],
  };
}
function mast(): Piece {
  return {
    socket: 'socket_station_artillery',
    bits: [
      { g: box(0.9, 0.8, 1.1, 0.12), c: 'a', at: [0, 0.35, 0] },
      { g: new THREE.CylinderGeometry(0.07, 0.13, 4.6, 8), c: 'steel', at: [0, 2.9, -0.1] },
      ...[2.6, 3.4, 4.2].map((y, i): Bit => ({ g: box(1.5 - 0.35 * i, 0.1, 0.1, 0.03), c: 'b', at: [0, y, -0.1] })),
      { g: new THREE.SphereGeometry(0.17, 10, 8), c: 'glow', at: [0, 5.25, -0.1] },
      { g: box(0.5, 0.14, 0.1), c: 'glow', at: [0, 0.45, -0.58] },
    ],
  };
}

const visor: Piece = { socket: 'socket_evo_head', bits: [{ g: box(0.86, 0.17, 0.16, 0.05), c: 'glow', at: [0, -0.02, 0.02] }] };
/** Lit exhausts in the small of the back, so a mech seen from behind still shows its own light. */
const vents: Piece = { socket: 'socket_relic_back', bits: pair((s) => [{ g: box(0.5, 0.62, 0.3, 0.08), c: 'dark', at: [s * 0.5, 0, -0.06], turn: [0, 0, s * 10] }, { g: box(0.24, 0.4, 0.1, 0.03), c: 'glow', at: [s * 0.5, 0, -0.24], turn: [0, 0, s * 10] }]) };

/** The jetpack every other mech wears in the small of its back: two fuel tanks over two big bells. */
const jetpack: Piece = {
  socket: 'socket_relic_back',
  jets: [[-0.74, -1.25, -0.78], [0.74, -1.25, -0.78]],
  bits: [
    { g: box(1.2, 1.7, 0.7, 0.14), c: 'a', at: [0, 0.35, -0.35] },
    { g: box(0.62, 1.1, 0.3, 0.08), c: 'dark', at: [0, 0.4, -0.78] },
    { g: box(0.36, 0.1, 0.1, 0.03), c: 'glow', at: [0, 0.7, -0.94] },
    { g: box(0.36, 0.1, 0.1, 0.03), c: 'glow', at: [0, 0.42, -0.94] },
    ...pair((s) => [
      { g: new THREE.CylinderGeometry(0.4, 0.4, 1.5, 16), c: 'b', at: [s * 0.74, 0.45, -0.7] },
      { g: new THREE.SphereGeometry(0.4, 16, 8), c: 'b', at: [s * 0.74, 1.2, -0.7] },
      { g: ring(0.42, 0.07, 18).rotateX(Math.PI / 2), c: 'dark', at: [s * 0.74, 0.85, -0.7] },
      { g: new THREE.CylinderGeometry(0.26, 0.26, 0.35, 12), c: 'dark', at: [s * 0.74, -0.42, -0.72] },
      { g: new THREE.CylinderGeometry(0.26, 0.52, 0.7, 16), c: 'steel', at: [s * 0.74, -0.85, -0.76], turn: [7, 0, 0] },
      { g: ring(0.5, 0.06, 20).rotateX(Math.PI / 2), c: 'dark', at: [s * 0.74, -1.18, -0.79], turn: [7, 0, 0] },
      { g: new THREE.CylinderGeometry(0.36, 0.36, 0.08, 14), c: 'glow', at: [s * 0.74, -1.14, -0.79], turn: [7, 0, 0] },
    ]),
  ],
};

const KITS: Record<string, () => Piece[]> = {
  aegis: () => [towerShield(), pauldron('l', 1.15), pauldron('r', 1.3)],
  blade_arm: () => [pauldron('l', 0.8), pauldron('r', 0.8)],
  artillery: () => [weaponPod('l'), weaponPod('r')],
  thrusters: () => [jumpPack(), ankleVernier('l'), ankleVernier('r')],
  reactor: () => [turbines(), conduit()],
  bridge: () => [radarDish(), mast()],
};
/** The slot of everything carried on a station's own back: rigid on the upper spine, in the standing body's own coordinates (feet at 0, front +Z). */
export const PACK = 'pack';
/** Where a sculpted pack lets its jets out. */
const mouths = (x: number, y: number, z: number): Piece => ({ socket: PACK, bits: [], jets: [[-x, y, z], [x, y, z]] });
const m4 = (f: (o: THREE.Object3D) => void) => {
  const o = new THREE.Object3D();
  f(o);
  o.updateMatrix();
  return o.matrix;
};
const CYAN = 'smoothstep(0.12, 0.3, min(c.g, c.b) - c.r) * smoothstep(0.55, 0.75, c.g)';

function siegeCannon(side: 'l' | 'r'): Piece {
  const k = 3.9, o = out(side), up = -14 * D;
  // The gun runs along the outside of the missile box, nose up like it.
  const along = (z: number, y = 0): V3 => [o * 1.3, 0.75 + y - z * Math.sin(up), z * Math.cos(up)];
  const turn: V3 = [-14, 0, 0];
  return {
    // On the pack, not the yoke: the flat shoulder armor swings with the arms.
    ...weaponPod(side), socket: PACK, home: [o * 1.95, 8.3, -0.1],
    move: 'recoil',
    glb: { file: 'mechs/gear_siege_cannon.glb', at: m4((x) => { x.position.set(0, 0.224 * k - 0.3, 0); x.rotation.x = up; x.scale.set(o * k, k, k); }) },
    lights: [
      { g: box(0.72, 0.8, 1.9, 0.12), c: 'a', at: along(-0.3), turn },
      { g: tube(0.27, 3.4, 16), c: 'steel', at: along(1.9), turn },
      { g: tube(0.35, 1.0, 16), c: 'dark', at: along(1.0), turn },
      { g: box(0.86, 0.62, 0.7, 0.08), c: 'dark', at: along(3.6), turn },
      { g: tube(0.2, 0.08, 14), c: 'glow', at: along(3.97), turn },
      { g: box(0.1, 0.1, 1.2, 0.03), c: 'glow', at: along(-0.3, 0.44), turn },
      ...[-0.18, 0.18].map((x): Bit => { const a = along(-1.28); return { g: box(0.2, 0.42, 0.1), c: 'glow', at: [a[0] + x, a[1], a[2]], turn }; }),
    ],
  };
}
/** Hinged at its root on the pack, swept out, up and back; it opens on the jets. */
function jetWing(side: 'l' | 'r'): Piece {
  const k = 5.4, o = out(side);
  const at = m4((x) => x.scale.set(o, 1, 1))
    .multiply(m4((x) => { x.rotation.set(0, 26 * D, 0); }))
    .multiply(m4((x) => { x.rotation.set(0, 0, 38 * D); }))
    .multiply(m4((x) => { x.rotation.set(-Math.PI / 2, 0, 0); }))
    .multiply(m4((x) => { x.position.set(0.44 * k, 0, 0); x.scale.setScalar(k); }));
  return { socket: PACK, home: [o * 0.55, 8.7, -1.6], move: 'flare', side: o, bits: side === 'l' ? jumpPack().bits : [], glb: { file: 'mechs/gear_jet_wing.glb', at }, lights: [] };
}
/** Lit coils round the generators in its cradle, and the core burning between them. */
function reactorCore(): Piece[] {
  return [
    { socket: PACK, move: 'pulse', home: [0, 7.7, -2.0], bits: [
      { g: new THREE.SphereGeometry(0.34, 20, 14), c: 'glow' },
      { g: ring(0.62, 0.13), c: 'dark' }, { g: ring(0.62, 0.035), c: 'glow', at: [0, 0, -0.12] },
    ] },
    { socket: PACK, move: 'pulse', home: [0, 7.7, -2.05], spin: { axis: 'z', speed: 1.1 }, bits: [0, 120, 240].map((a): Bit => ({ g: new THREE.TorusGeometry(0.92, 0.045, 8, 14, 70 * D), c: 'glow', turn: [0, 0, a] })) },
  ];
}

/** What goes on a station's own body. A piece whose model is missing is bolted together from its `bits`. */
const GEAR: Record<string, () => Piece[]> = {
  aegis: () => [
    { ...towerShield(), move: 'float', lights: [], glb: { file: 'mechs/gear_tower_shield.glb', lit: CYAN, at: m4((x) => { x.position.set(0.62, -0.35, 0.1); x.rotation.y = Math.PI / 2; x.scale.set(7.4, 7.4, 6.2); }) } },
    mouths(0.95, 5.8, -1.6),
  ],
  blade_arm: () => [mouths(0.55, 6.6, -1.2)],
  artillery: () => [siegeCannon('l'), siegeCannon('r'), mouths(0.95, 5.5, -1.6)],
  thrusters: () => [jetWing('l'), jetWing('r'), mouths(0.5, 6.9, -1.35)],
  reactor: () => [...reactorCore(), mouths(1.3, 5.5, -1.7)],
  bridge: () => [
    { ...radarDish(), socket: PACK, home: [-0.9, 8.75, -1.05], lights: [], glb: { file: 'mechs/gear_radar_dish.glb', lit: CYAN, at: m4((x) => { x.position.set(0, 1.45, 0); x.scale.setScalar(3.1); }) } },
    mouths(0.55, 7.1, -1.4),
  ],
};

const sculpted = new Map<string, THREE.Group | null>();
/** Have a station's sculpted gear ready before its kit is built. */
export async function loadGear(station: string | null) {
  await Promise.all((GEAR[station ?? '']?.() ?? []).map(async ({ glb }) => {
    if (glb && !sculpted.has(glb.file)) sculpted.set(glb.file, await loadOptional(glb.file));
  }));
}
/** The model in its place on the slot: its colours lifted like the body's, its lamps on the mech's own switch. */
function sculpt(glb: NonNullable<Piece['glb']>, lamp: { value: number }, coat: PaintCoat, station: string): { object: THREE.Object3D; mats: THREE.Material[] } | null {
  const src = sculpted.get(glb.file);
  if (!src) return null;
  const object = new THREE.Group(), model = src.clone(), mats: THREE.Material[] = [];
  glb.at.decompose(object.position, object.quaternion, object.scale);
  object.add(model);
  model.traverse((o) => {
    const mesh = o as THREE.Mesh, from = mesh.material as THREE.MeshStandardMaterial | undefined;
    if (!from?.isMeshStandardMaterial) return;
    const m = from.clone();
    m.metalness = Math.min(m.metalness, 0.3);
    m.roughness = Math.max(m.roughness, 0.85);
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, { uLamp: lamp }, coat);
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform float uLamp; ${COAT_PARS}`)
        .replace('#include <map_fragment>', `#include <map_fragment>\n${ownColours(glb.file, station, glb.lit)}`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>${COAT_ROUGH}`)
        .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>${COAT_METAL}`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += uEye * kcEye * uLamp * 0.7;');
    };
    m.customProgramCacheKey = () => `kc-gear-${glb.file}`;
    mesh.material = m;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mats.push(m);
  });
  return { object, mats };
}

/**
 * GLSL for a model that wears its own colours: lifted for the harbor's night, its whites held under the
 * bloom. Leaves `kcEye`, how much of a lamp this point is (`lit`, from the paint `c`).
 */
export const ownColours = (file: string, station: string, lit?: string) => `
          vec3 c = sqrt(clamp(diffuseColor.rgb, 0.0, 1.0));
          float kcEye = ${lit ? `clamp(${lit}, 0.0, 1.0)` : '0.0'};
${coatGlsl(file, station, 'kcEye')}
          diffuseColor.rgb *= 1.5;
          float kcL = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
          diffuseColor.rgb *= (min(kcL, 0.3) + 0.17 * (1.0 - exp(-max(kcL - 0.3, 0.0) / 0.3))) / max(kcL, 0.001);
          kcL = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
          diffuseColor.rgb = max(mix(vec3(kcL), diffuseColor.rgb, mix(1.4, 1.1, kcArmor)), 0.0);`;

/** Slots a station's own hardware stands on: no trophy is hung there. */
export const KIT_SOCKETS: Record<string, string[]> = Object.fromEntries(Object.entries(KITS).map(([k, f]) => [k, f().map((p) => p.socket)]));

export interface Kit { pieces: { socket: string; object: THREE.Group; spin?: Piece['spin']; move?: Piece['move']; side: 1 | -1; home: THREE.Vector3 }[]; glow: THREE.MeshBasicMaterial; paint: THREE.MeshStandardMaterial; /** Points at the mouths of the pack's nozzles. */ jets: THREE.Object3D[]; dispose(): void }

/** `own`: the body is the station's own, with its shoulders, visor and back sculpted in; it only takes the gear. */
export function buildKit(station: string | null, liv: Livery, own = false, lamp = { value: 1.35 }, shell = makeCoat(liv)): Kit {
  const coat: Record<Exclude<Coat, 'glow'>, THREE.Color> = { a: new THREE.Color(liv.primary), b: new THREE.Color(liv.secondary), steel: new THREE.Color(0x858e99), dark: new THREE.Color(0x23272d) };
  const paint = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.3, flatShading: false });
  const glow = new THREE.MeshBasicMaterial({ color: new THREE.Color(liv.visor).multiplyScalar(1.5) });
  const geos: THREE.BufferGeometry[] = [];
  const place = (b: Bit) => {
    const g = b.g.index ? b.g.toNonIndexed() : b.g;
    g.deleteAttribute('uv');
    if (b.k) g.scale(...b.k);
    if (b.turn) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(b.turn[0] * D, b.turn[1] * D, b.turn[2] * D)));
    if (b.at) g.translate(...b.at);
    if (b.c !== 'glow') {
      const n = g.getAttribute('position').count, col = new Float32Array(n * 3), c = coat[b.c];
      for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    }
    return g;
  };
  const jets: THREE.Object3D[] = [], mats: THREE.Material[] = [];
  const parts = own ? GEAR[station ?? '']?.() ?? [] : [visor, station === 'thrusters' ? vents : jetpack, ...(KITS[station ?? '']?.() ?? [])];
  const pieces = parts.map((p) => {
    const object = new THREE.Group();
    object.name = `kit:${p.socket}`;
    object.userData.kcKit = true;
    if (p.home) object.position.set(...p.home);
    const model = p.glb && sculpt(p.glb, lamp, shell, station ?? '');
    if (model) {
      object.add(model.object);
      mats.push(...model.mats);
    }
    for (const lit of [false, true]) {
      const bits = (model ? p.lights ?? [] : p.bits).filter((b) => (b.c === 'glow') === lit);
      if (!bits.length) continue;
      const g = mergeGeometries(bits.map(place));
      geos.push(g);
      const mesh = new THREE.Mesh(g, lit ? glow : paint);
      mesh.castShadow = !lit;
      mesh.receiveShadow = !lit;
      mesh.frustumCulled = false;
      object.add(mesh);
    }
    for (const at of p.jets ?? []) {
      const j = new THREE.Object3D();
      j.position.set(...at);
      object.add(j);
      jets.push(j);
    }
    return { socket: p.socket, object, spin: p.spin, move: p.move, side: p.side ?? 1, home: object.position.clone() };
  });
  return {
    pieces, glow, paint, jets,
    dispose() {
      for (const p of pieces) p.object.removeFromParent();
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
      paint.dispose();
      glow.dispose();
    },
  };
}
