import * as THREE from 'three';
import { boneSocket, type MeshyCharacter } from '../skeletal';

/**
 * Pivot-normalised mounting of equipment and breakable parts on a rigged character.
 *
 * Meshy props export centred on their bounding box, so nothing is ever attached raw. Each piece is
 * wrapped in a holder whose origin is the piece's mounting point (grip, clamp face, base, centre)
 * and whose size is set relative to the host's torso. The holder is then stood off the host bone by
 * that bone's measured skin surface under the piece's footprint, plus a small clearance, so the
 * piece sits on the outside of the body instead of being buried at the joint.
 *
 * Frames: directions are given in the piece frame. For torso / head bones that is the character's
 * frame (+X its left, +Y up, +Z front). For limb bones it is the limb frame of an arm or leg hanging
 * straight down: +Y back up the limb, +Z the character's front, so "outward" is +X on the left side
 * and -X on the right.
 */
export type MountKind =
  /** Mounting face (the side facing the body) at the origin; orientation kept. */
  | 'surface'
  /** Flat piece: its thin axis is turned onto `dir`, inner face at the origin, long axis up the limb. */
  | 'plate'
  /** Long piece: thick end at the origin, pointing along `dir`. */
  | 'spike'
  /** Held weapon: grip end at the origin (in the fist), blade along `dir`. */
  | 'grip'
  /** Wraps the limb: centred on the bone, long axis along it. */
  | 'sleeve'
  /** Hovers off the surface (halos). */
  | 'float';

export interface MountSpec {
  bone: string;
  /** Fraction of the way to the next joint. */
  at?: number;
  dir: [number, number, number];
  kind: MountKind;
  /** Longest dimension, as a fraction of the host's torso height (hips → neck). */
  size: number;
}

/** Surface clearance in world units for a 10-unit Titan (scaled with the host's torso). */
const CLEARANCE = 0.08;
/** Held weapons are never longer than this fraction of the host's height. */
const MAX_WEAPON = 0.58;

const NEXT: Record<string, string> = { Arm: 'ForeArm', ForeArm: 'Hand', UpLeg: 'Leg', Leg: 'Foot', Shoulder: 'Arm', Hand: 'HandMiddle1' };
const LIMB = /^(Left|Right)(Arm|ForeArm|Hand|UpLeg|Leg)$/;

/**
 * One distinct slot per Titan socket: no two share a spot, so a fully upgraded Titan never stacks
 * two pieces on the same shoulder or chest plate.
 */
export const TITAN_SLOTS: Record<string, MountSpec> = {
  // Head.
  socket_head: { bone: 'Head', at: 0.5, dir: [0, 1, 0], kind: 'surface', size: 0.41 },
  socket_evo_head: { bone: 'Head', at: 0.5, dir: [0, 0.35, 0.94], kind: 'surface', size: 0.27 },
  socket_trophy_crown: { bone: 'Head', at: 0.5, dir: [0, 0.35, -0.94], kind: 'surface', size: 0.41 },
  socket_relic_halo: { bone: 'Spine2', dir: [0, 0.75, -0.66], kind: 'float', size: 0.68 },
  // Torso front, top to bottom.
  socket_chest: { bone: 'Spine2', dir: [0, 0, 1], kind: 'surface', size: 0.49 },
  socket_evo_chest: { bone: 'Spine', dir: [0, 0, 1], kind: 'surface', size: 0.41 },
  socket_evo_waist: { bone: 'Hips', dir: [0, -0.2, 0.98], kind: 'surface', size: 0.38 },
  // Back, top to bottom.
  socket_dorsal: { bone: 'Spine2', dir: [0, 0.2, -0.98], kind: 'surface', size: 0.68 },
  socket_relic_back: { bone: 'Spine1', dir: [0, 0, -1], kind: 'surface', size: 0.41 },
  socket_trophy_back: { bone: 'Spine', dir: [0, 0, -1], kind: 'surface', size: 0.41 },
  socket_hips_back: { bone: 'Hips', dir: [0, -0.25, -0.97], kind: 'surface', size: 0.49 },
  // Shoulders: stations on the yokes, pauldrons on the upper arms.
  socket_station_artillery: { bone: 'RightShoulder', at: 0.7, dir: [0, 1, 0], kind: 'surface', size: 0.54 },
  socket_station_bridge: { bone: 'LeftShoulder', at: 0.7, dir: [0, 1, 0], kind: 'surface', size: 0.54 },
  socket_relic_shoulder_r: { bone: 'RightArm', at: 0.3, dir: [-1, 0, 0], kind: 'surface', size: 0.49 },
  socket_relic_shoulder_l: { bone: 'LeftArm', at: 0.3, dir: [1, 0, 0], kind: 'surface', size: 0.49 },
  // Arms.
  socket_trophy_shoulder: { bone: 'LeftUpLeg', at: 0.35, dir: [1, 0, 0], kind: 'surface', size: 0.43 },
  socket_weapon_l: { bone: 'LeftForeArm', at: 0.55, dir: [0.78, 0, 0.62], kind: 'plate', size: 0.85 },
  // The blade emitter: a rail clamped flat along the outside of the right gauntlet, mouth at the wrist.
  socket_weapon_r: { bone: 'RightForeArm', at: 0.55, dir: [-1, 0, 0], kind: 'surface', size: 0.8 },
  /** The same emitter on the other arm (the Blade Arm carries two). */
  socket_blade_l: { bone: 'LeftForeArm', at: 0.55, dir: [1, 0, 0], kind: 'surface', size: 0.8 },
  socket_relic_fist_r: { bone: 'RightForeArm', at: 0.8, dir: [0, 1, 0], kind: 'sleeve', size: 0.49 },
  socket_relic_fist_l: { bone: 'LeftForeArm', at: 0.8, dir: [0, 1, 0], kind: 'sleeve', size: 0.49 },
  // Flanks and legs.
  socket_relic_flank_r: { bone: 'Spine', dir: [-1, 0, 0], kind: 'surface', size: 0.38 },
  socket_relic_flank_l: { bone: 'Spine', dir: [1, 0, 0], kind: 'surface', size: 0.38 },
  socket_relic_calf_r: { bone: 'RightLeg', at: 0.4, dir: [0, 0, -1], kind: 'surface', size: 0.41 },
  socket_relic_calf_l: { bone: 'LeftLeg', at: 0.4, dir: [0, 0, -1], kind: 'surface', size: 0.41 },
};

/** Where a mounted asset goes when it shares a catalogue socket with something else. */
export function titanSlotFor(slotKey: string, asset: string, socket: string): string {
  if (!slotKey.startsWith('evo:')) return socket;
  if (asset.includes('overcharge')) return 'socket_evo_waist';
  return socket === 'socket_head' ? 'socket_evo_head' : 'socket_evo_chest';
}

/** Per-asset size (fraction of torso) where the slot default does not suit the piece. */
const SIZE: Record<string, number> = {
  'weapons/carapace_shield': 0.8,
  'cosmetics/dorsal_winged_thrusters': 0.7,
  'cosmetics/dorsal_jagged_bio_spines': 0.6,
  'weapons/dorsal_railcannon': 0.6,
  'weapons/signal_pike': 0.5,
};

/** Breakable Kaiju parts by catalogue socket name. Sizes are fractions of 0.36 × the Kaiju's height (hunched bodies have no usable torso length). */
export const KAIJU_SLOTS: [RegExp, MountSpec][] = [
  [/mandibles/, { bone: 'Head', dir: [0, -0.35, 0.94], kind: 'surface', size: 1.0 }],
  [/shell/, { bone: 'Spine1', dir: [0, 1, 0], kind: 'surface', size: 2.3 }],
  [/wings/, { bone: 'Spine2', dir: [0, 0.3, -0.95], kind: 'surface', size: 2.6 }],
  [/horn/, { bone: 'Head', at: 0.45, dir: [0, 0.45, 0.89], kind: 'spike', size: 0.5 }],
  [/crown/, { bone: 'Head', at: 0.6, dir: [0, 0.94, -0.34], kind: 'surface', size: 0.4 }],
  [/maw|jaw/, { bone: 'Head', at: 0.3, dir: [0, -0.12, 0.99], kind: 'surface', size: 0.36 }],
  [/vents|back/, { bone: 'Spine2', dir: [0, 0.25, -0.97], kind: 'surface', size: 0.6 }],
  [/carapace|chest/, { bone: 'Spine1', dir: [0, 0, 1], kind: 'plate', size: 0.55 }],
  [/tentacle/, { bone: 'LeftShoulder', at: 0.8, dir: [0.55, 0.62, -0.56], kind: 'spike', size: 1.0 }],
];
export const kaijuSlotFor = (socket: string): MountSpec | undefined => KAIJU_SLOTS.find(([re]) => re.test(socket))?.[1];

// ---------------------------------------------------------------------------------------------

const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();

function eachVertex(root: THREE.Object3D, cb: (v: THREE.Vector3) => void, stride = 1) {
  root.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const pos = mesh.geometry.attributes.position;
    _m.multiplyMatrices(inv, mesh.matrixWorld);
    for (let i = 0; i < pos.count; i += stride) cb(_v.fromBufferAttribute(pos, i).applyMatrix4(_m));
  });
}

const AXES = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];

/** Hips → neck in the character root's space (bind pose). */
export function torsoHeight(char: MeshyCharacter): number {
  const y = (n: string) => restWorld(char, n).y;
  const top = char.bones.has('Neck') ? y('Neck') : y('Head');
  return Math.max(0.5, top - y('Hips'));
}

/** Every bone's bind-pose matrix in the character root's space (whatever pose the mixer has written). */
const restCache = new WeakMap<MeshyCharacter, Map<THREE.Object3D, THREE.Matrix4>>();
function restMatrices(char: MeshyCharacter): Map<THREE.Object3D, THREE.Matrix4> {
  let world = restCache.get(char);
  if (!world) {
    world = new Map();
    restCache.set(char, world);
    const rest = new Map(char.rest.map((r) => [r.bone, r] as const));
    const of = (o: THREE.Object3D): THREE.Matrix4 => {
      if (o === char.root) return new THREE.Matrix4();
      let w = world!.get(o);
      if (!w) {
        const r = rest.get(o as THREE.Bone);
        const local = r ? new THREE.Matrix4().compose(r.p, r.q, new THREE.Vector3(1, 1, 1)) : (o.updateMatrix(), o.matrix.clone());
        w = new THREE.Matrix4().multiplyMatrices(of(o.parent!), local);
        world!.set(o, w);
      }
      return w;
    };
    for (const b of char.bones.values()) of(b);
  }
  return world;
}
/** A bone's bind-pose position in the character root's space. */
function restWorld(char: MeshyCharacter, bone: string): THREE.Vector3 {
  const m = restMatrices(char).get(char.bones.get(bone)!);
  return m ? new THREE.Vector3().setFromMatrixPosition(m) : new THREE.Vector3();
}

/** Bind-pose skin vertices in root space, with the bone each is mostly weighted to. */
interface Skin {
  pos: Float32Array;
  /** Up to four (bone index, weight) pairs per vertex. */
  idx: THREE.BufferAttribute;
  wts: THREE.BufferAttribute;
}
const skinCache = new WeakMap<MeshyCharacter, Skin>();
function skinOf(char: MeshyCharacter): Skin {
  let s = skinCache.get(char);
  if (!s) {
    const geo = char.skinned.geometry;
    const p = geo.attributes.position;
    const lift = geo.boundingBox!.min.y;
    const pos = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      pos[i * 3] = p.getX(i) * char.scale;
      pos[i * 3 + 1] = (p.getY(i) - lift) * char.scale;
      pos[i * 3 + 2] = p.getZ(i) * char.scale;
    }
    s = { pos, idx: geo.attributes.skinIndex as THREE.BufferAttribute, wts: geo.attributes.skinWeight as THREE.BufferAttribute };
    skinCache.set(char, s);
  }
  return s;
}

/**
 * How far the skin driven by `bone` (weight >= 0.35) reaches from `origin` along `dir`, under a
 * footprint of radius `radius` (all in the character root's space, bind pose). This is the bone's
 * surface radius in the mounting direction.
 */
export function boneSurfaceRadius(char: MeshyCharacter, bone: string, origin: THREE.Vector3, dir: THREE.Vector3, radius: number, anySkin = false): number {
  const skin = skinOf(char);
  const index = char.skinned.skeleton.bones.indexOf(char.bones.get(bone)!);
  const n = skin.pos.length / 3;
  const own: number[] = [];
  let any = 0;
  const r2 = radius * radius;
  const mask = anySkin ? null : skinMask(char, bone);
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) continue;
    const x = skin.pos[i * 3] - origin.x, y = skin.pos[i * 3 + 1] - origin.y, z = skin.pos[i * 3 + 2] - origin.z;
    const t = x * dir.x + y * dir.y + z * dir.z;
    if (t <= 0) continue;
    const px = x - dir.x * t, py = y - dir.y * t, pz = z - dir.z * t;
    if (px * px + py * py + pz * pz > r2) continue;
    let w = mask ? 1 : 0;
    for (let k = 0; k < 4; k++) if (skin.idx.getComponent(i, k) === index) w += skin.wts.getComponent(i, k);
    if (w >= 0.35) own.push(t);
    else if (t > any) any = t;
  }
  // A bone with no skin of its own under the footprint (thin rigs): fall back to whatever skin is there.
  if (own.length < 4) return mask ? boneSurfaceRadius(char, bone, origin, dir, radius, true) : Math.max(any, ...own, 0);
  // The surface is where most of that skin ends; a stray spike or fin does not push the mount out.
  own.sort((a, b) => a - b);
  return own[Math.min(own.length - 1, Math.floor(own.length * 0.93))];
}

/** One bone's share of a skin-riding socket. */
interface SkinWeight {
  bone: THREE.Bone;
  name: string;
  w: number;
  restInv: THREE.Matrix4;
}

/**
 * Which skin a mount on `bone` may rest on. The head overhangs the chest and shoulders, so a line
 * leaving the jaw also meets the torso: head mounts see head skin only (null = any skin).
 */
const headMask = new WeakMap<MeshyCharacter, Uint8Array>();
function skinMask(char: MeshyCharacter, bone: string): Uint8Array | null {
  if (!/^head/i.test(bone)) return null;
  let mask = headMask.get(char);
  if (!mask) {
    const skin = skinOf(char);
    const n = skin.pos.length / 3;
    const own = new Set([...char.bones].filter(([name]) => /^head/i.test(name)).map(([, b]) => char.skinned.skeleton.bones.indexOf(b)));
    mask = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      let w = 0;
      for (let k = 0; k < 4; k++) if (own.has(skin.idx.getComponent(i, k))) w += skin.wts.getComponent(i, k);
      if (w >= 0.35) mask[i] = 1;
    }
    headMask.set(char, mask);
  }
  return mask;
}

/** The skin weights of the outermost skin under a footprint along `dir` (root space, bind pose). */
function surfaceWeights(char: MeshyCharacter, host: string, origin: THREE.Vector3, dir: THREE.Vector3, radius: number): SkinWeight[] | null {
  const skin = skinOf(char);
  const n = skin.pos.length / 3;
  const r2 = radius * radius;
  const found: [number, number][] = [];
  const mask = skinMask(char, host);
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) continue;
    const x = skin.pos[i * 3] - origin.x, y = skin.pos[i * 3 + 1] - origin.y, z = skin.pos[i * 3 + 2] - origin.z;
    const t = x * dir.x + y * dir.y + z * dir.z;
    if (t <= 0) continue;
    const px = x - dir.x * t, py = y - dir.y * t, pz = z - dir.z * t;
    if (px * px + py * py + pz * pz <= r2) found.push([t, i]);
  }
  if (found.length < 4) return null;
  found.sort((a, b) => a[0] - b[0]);
  const top = found[Math.min(found.length - 1, Math.floor(found.length * 0.93))][0];
  const sum = new Map<number, number>();
  for (const [t, i] of found) {
    if (t < top - radius * 0.8 || t > top + radius * 0.4) continue;
    for (let k = 0; k < 4; k++) sum.set(skin.idx.getComponent(i, k), (sum.get(skin.idx.getComponent(i, k)) ?? 0) + skin.wts.getComponent(i, k));
  }
  // Auto-rigs bleed a little shoulder weight into the face; a head mount must not follow the arms.
  if (mask) for (const [name, b] of char.bones) if (!/^head/i.test(name)) sum.delete(char.skinned.skeleton.bones.indexOf(b));
  const best = [...sum].sort((a, b) => b[1] - a[1]).slice(0, 4).filter(([, w]) => w > 0);
  const total = best.reduce((a, [, w]) => a + w, 0);
  if (!total) return null;
  const rest = restMatrices(char);
  const names = new Map([...char.bones].map(([name, b]) => [b, name] as const));
  const out: SkinWeight[] = [];
  for (const [index, w] of best) {
    const bone = char.skinned.skeleton.bones[index];
    const m = rest.get(bone);
    if (!m || !names.has(bone)) return null;
    out.push({ bone, name: names.get(bone)!, w: w / total, restInv: m.clone().invert() });
  }
  return out;
}

const _S = new THREE.Matrix4();
const _B = new THREE.Matrix4();
/**
 * Move a skin-riding socket to where the skin has gone: the same linear blend of bone transforms
 * the vertices under it get, applied to its bind-pose frame. Call once the pose is final (after IK)
 * with the bones' world matrices up to date; `rootInv` is the character root's inverse world matrix.
 */
export function updateSkinSocket(socket: THREE.Object3D, rootInv: THREE.Matrix4) {
  const weights = socket.userData.kcSkin as SkinWeight[] | undefined;
  if (!weights) return;
  const e = _S.elements.fill(0);
  for (const sw of weights) {
    _B.multiplyMatrices(rootInv, sw.bone.matrixWorld).multiply(sw.restInv);
    for (let i = 0; i < 16; i++) e[i] += _B.elements[i] * sw.w;
  }
  _S.multiply(socket.userData.kcRest as THREE.Matrix4);
  if (socket.userData.kcTuned) _S.multiply(socket.userData.kcTuned as THREE.Matrix4);
  _S.decompose(socket.position, socket.quaternion, socket.scale);
}

export interface Slot {
  spec: MountSpec;
  /** Anchor on the bone axis and the piece frame, in the character root's bind space. */
  origin: THREE.Vector3;
  basis: THREE.Quaternion;
}

/** Create the socket object for a slot. Call with the skeleton in its bind pose. */
export function makeSlot(char: MeshyCharacter, name: string, spec: MountSpec, unit?: number): THREE.Object3D {
  const limb = LIMB.exec(spec.bone);
  const side = /^(Left|Right)/.exec(spec.bone)?.[1] ?? '';
  const part = spec.bone.replace(/^(Left|Right)/, '');
  const here = restWorld(char, spec.bone);
  const nextName = spec.bone === 'Head' ? 'HeadTop_End' : NEXT[part] ? `${side}${NEXT[part]}` : '';
  const next = nextName && char.bones.has(nextName) ? restWorld(char, nextName) : null;
  const origin = next ? here.clone().lerp(next, spec.at ?? 0) : here.clone();
  const basis = new THREE.Quaternion();
  if (limb) {
    const prev = part === 'Hand' ? restWorld(char, `${side}ForeArm`) : null;
    const along = (next && part !== 'Hand' ? next.clone().sub(here) : here.clone().sub(prev ?? here.clone().add(new THREE.Vector3(0, 1, 0)))).normalize();
    // The hand has no usable next joint on every rig: push the grip out past the wrist instead.
    if (part === 'Hand') origin.copy(here).addScaledVector(along, 0.09 * torsoHeight(char));
    const z = new THREE.Vector3(0, 0, 1);
    const y = along.clone().negate();
    const x = new THREE.Vector3().crossVectors(y, z).normalize();
    z.crossVectors(x, y).normalize();
    basis.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  }
  const rootQuat = char.root.getWorldQuaternion(new THREE.Quaternion());
  // Torso and head mounts ride the skin itself (a weighted blend of the bones that drive the skin
  // under the mount, exactly as its vertices are skinned). On a hunched or heavily shelled body a
  // piece rigid to one joint drifts off the surface, or into it, as soon as the spine bends.
  if (spec.kind !== 'grip' && spec.kind !== 'sleeve') {
    const dir = new THREE.Vector3().fromArray(spec.dir).normalize().applyQuaternion(basis);
    const weights = surfaceWeights(char, spec.bone, origin, dir, 0.14 * (unit ?? torsoHeight(char)));
    if (weights) {
      const mask = skinMask(char, spec.bone);
      const socket = new THREE.Object3D();
      socket.name = name;
      char.root.add(socket);
      socket.userData.kcSocket = true;
      socket.userData.kcSkin = weights;
      socket.userData.kcRest = new THREE.Matrix4().compose(origin, basis, new THREE.Vector3(1, 1, 1));
      socket.userData.kcSlot = { spec: { ...spec, bone: mask ? spec.bone : weights[0].name }, origin, basis } satisfies Slot;
      socket.position.copy(origin);
      socket.quaternion.copy(basis);
      return socket;
    }
  }
  const socket = boneSocket(char.bones.get(spec.bone)!, name, char.root.localToWorld(origin.clone()), rootQuat.multiply(basis));
  socket.userData.kcSocket = true;
  socket.userData.kcSlot = { spec, origin, basis } satisfies Slot;
  socket.updateMatrix();
  socket.userData.kcBase = socket.matrix.clone();
  return socket;
}

/** Signed unit axis `i` of the box running from its thin end to its thick end. */
function thickEnd(piece: THREE.Object3D, box: THREE.Box3, i: number): number {
  const lo = box.min.getComponent(i), len = box.max.getComponent(i) - lo;
  const a = new THREE.Box3(), b = new THREE.Box3();
  eachVertex(piece, (v) => {
    const u = (v.getComponent(i) - lo) / len;
    if (u < 0.22) a.expandByPoint(v);
    else if (u > 0.78) b.expandByPoint(v);
  }, 3);
  const area = (bx: THREE.Box3) => {
    if (bx.isEmpty()) return 0;
    const s = bx.getSize(new THREE.Vector3());
    s.setComponent(i, 1);
    return s.x * s.y * s.z;
  };
  return area(b) > area(a) ? 1 : -1;
}

export interface Seated {
  /** Add this to the socket. Its origin is the piece's mounting point. */
  holder: THREE.Group;
  kind: MountKind;
  /** World-unit size along the mounting direction and across it. */
  depth: number;
  footprint: number;
  /** Measured bone surface under the piece, and the stand-off applied. */
  surface: number;
  standoff: number;
}

/**
 * Wrap `piece` (a freshly loaded attachment, at the identity) in a pivot-normalised holder and
 * stand it off the bone surface of `socket`'s slot. `mirror` flips a right-hand piece for the left.
 */
export function seatAttachment(char: MeshyCharacter, socket: THREE.Object3D, piece: THREE.Object3D, opts: { mirror?: boolean; asset?: string; hostHeight?: number; unit?: number } = {}): Seated {
  const slot = socket.userData.kcSlot as Slot;
  const { spec } = slot;
  const torso = opts.unit ?? torsoHeight(char);
  const dir = new THREE.Vector3().fromArray(spec.dir).normalize();
  // Work on the un-mirrored piece: a mirrored mount sees the direction flipped back.
  const d = opts.mirror ? new THREE.Vector3(-dir.x, dir.y, dir.z) : dir.clone();
  const box = new THREE.Box3();
  eachVertex(piece, (v) => box.expandByPoint(v));
  const c = box.getCenter(new THREE.Vector3());
  const e = box.getSize(new THREE.Vector3());
  const order = [0, 1, 2].sort((a, b) => e.getComponent(b) - e.getComponent(a));
  const [iLong, , iThin] = order;
  const q = new THREE.Quaternion();
  const pivot = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  let depth = 0;
  let footprint = 0;
  const kind = spec.kind;
  if (kind === 'surface' || kind === 'float') {
    const h = (Math.abs(d.x) * e.x + Math.abs(d.y) * e.y + Math.abs(d.z) * e.z) / 2;
    pivot.copy(c).addScaledVector(d, -h);
    depth = 2 * h;
    footprint = Math.sqrt(Math.max(0, e.lengthSq() - depth * depth)) / 2;
  } else if (kind === 'plate') {
    const n = AXES[iThin].clone();
    if (n.dot(d) < 0) n.negate();
    q.setFromUnitVectors(n, d);
    // Long axis up the limb, as near as the plate's own shape allows.
    const l = AXES[iLong].clone().applyQuaternion(q);
    const want = up.clone().addScaledVector(d, -up.dot(d));
    l.addScaledVector(d, -l.dot(d));
    if (want.lengthSq() > 1e-4 && l.lengthSq() > 1e-4) {
      l.normalize();
      want.normalize();
      if (l.dot(want) < 0) l.negate();
      const ang = Math.atan2(new THREE.Vector3().crossVectors(l, want).dot(d), l.dot(want));
      q.premultiply(new THREE.Quaternion().setFromAxisAngle(d, ang));
    }
    pivot.copy(c).applyQuaternion(q).addScaledVector(d, -e.getComponent(iThin) / 2);
    depth = e.getComponent(iThin);
    footprint = e.getComponent(iLong) / 2;
  } else if (kind === 'spike' || kind === 'grip') {
    const a = AXES[iLong].clone();
    let sign = thickEnd(piece, box, iLong);
    if (kind === 'grip') {
      // The fitted piece keeps the sculpt's origin at its grip, when it is clearly off-centre.
      const off = -c.getComponent(iLong) / e.getComponent(iLong);
      sign = Math.abs(off) > 0.12 ? Math.sign(off) : sign;
    }
    // `sign` points at the base (thick end / grip); the piece runs the other way.
    a.multiplyScalar(-sign);
    q.setFromUnitVectors(a, d);
    pivot.copy(c).addScaledVector(a, -e.getComponent(iLong) / 2).applyQuaternion(q);
    depth = e.getComponent(iLong);
    footprint = e.getComponent(order[1]) / 2;
  } else {
    const a = AXES[iLong].clone();
    if (a.dot(up) < 0) a.negate();
    q.setFromUnitVectors(a, up);
    pivot.copy(c).applyQuaternion(q);
    depth = e.getComponent(order[1]);
    footprint = e.getComponent(iLong) / 2;
  }
  let size = (SIZE[opts.asset ?? ''] ?? spec.size) * torso;
  if (kind === 'grip') {
    // Stubby hand weapons (claws) are sized like gauntlets; blades are capped against the host.
    if (e.getComponent(iLong) < 2.2 * e.getComponent(order[1]) && !SIZE[opts.asset ?? '']) size = 0.7 * torso;
    size = Math.min(size, MAX_WEAPON * (opts.hostHeight ?? char.half.y * 2));
  }
  const k = size / e.getComponent(iLong);
  const inner = new THREE.Group();
  inner.name = 'kc_pivot';
  inner.quaternion.copy(q);
  inner.scale.setScalar(k);
  inner.position.copy(pivot).multiplyScalar(-k);
  inner.add(piece);
  const holder = new THREE.Group();
  holder.name = 'kc_mount';
  if (opts.mirror) {
    const flip = new THREE.Group();
    flip.scale.x = -1;
    flip.add(inner);
    holder.add(flip);
  } else holder.add(inner);
  depth *= k;
  footprint *= k;

  // Stand the mounting point off the bone's skin under the piece.
  let surface = 0;
  let standoff = 0;
  if (kind !== 'grip' && kind !== 'sleeve') {
    const dirRoot = dir.clone().applyQuaternion(slot.basis);
    surface = boneSurfaceRadius(char, spec.bone, slot.origin, dirRoot, Math.max(0.06 * torso, footprint * 0.45));
    const clear = CLEARANCE * (torso / 3) + (kind === 'float' ? 0.22 * torso : 0);
    // Spikes and curved shells are rooted a little under the skin so no gap shows at the base.
    const root = kind === 'spike' ? Math.min(0.12 * depth, 0.25 * footprint + 0.05 * torso) : 0;
    standoff = Math.max(0, surface + clear - root);
    // Settle: a wide piece over a sloping or hollow patch (a dome's shoulder, the dip between two
    // shells) would hover at that height. Lower it until its nearest point meets the skin, then
    // bed it in slightly so no daylight shows under the far edge.
    if (kind === 'surface' || kind === 'plate') {
      const gap = restGap(char, slot, holder, dir, standoff, torso);
      if (gap !== null && gap > 0) standoff = Math.max(0, standoff - gap - Math.min(0.05 * depth, 0.03 * torso));
    }
    holder.position.copy(dir).multiplyScalar(standoff);
  }
  const seated: Seated = { holder, kind, depth, footprint, surface, standoff };
  holder.userData.kcSeat = seated;
  return seated;
}

/**
 * The nearest a piece (in `holder`, stood `standoff` out along the slot's `dir`) comes to the skin
 * below it, in the bind pose; null when no skin lies under it.
 */
function restGap(char: MeshyCharacter, slot: Slot, holder: THREE.Object3D, dir: THREE.Vector3, standoff: number, torso: number): number | null {
  const skin = skinOf(char);
  const dirRoot = dir.clone().applyQuaternion(slot.basis);
  const all: number[] = [];
  const mask = skinMask(char, slot.spec.bone);
  const n = skin.pos.length / 3;
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) continue;
    const x = skin.pos[i * 3] - slot.origin.x, y = skin.pos[i * 3 + 1] - slot.origin.y, z = skin.pos[i * 3 + 2] - slot.origin.z;
    const t = x * dirRoot.x + y * dirRoot.y + z * dirRoot.z;
    if (t > 0) all.push(t, x - dirRoot.x * t, y - dirRoot.y * t, z - dirRoot.z * t);
  }
  const near = (0.07 * torso) ** 2;
  let gap = Infinity;
  let count = 0;
  holder.traverse((o) => { if ((o as THREE.Mesh).isMesh) count += (o as THREE.Mesh).geometry.attributes.position.count; });
  const p = new THREE.Vector3();
  eachVertex(holder, (v) => {
    p.copy(v).addScaledVector(dir, standoff).applyQuaternion(slot.basis);
    const t = p.dot(dirRoot);
    const px = p.x - dirRoot.x * t, py = p.y - dirRoot.y * t, pz = p.z - dirRoot.z * t;
    let under = -1;
    for (let b = 0; b < all.length; b += 4) {
      const dx = all[b + 1] - px, dy = all[b + 2] - py, dz = all[b + 3] - pz;
      if (dx * dx + dy * dy + dz * dz < near && all[b] > under) under = all[b];
    }
    if (under > 0) gap = Math.min(gap, t - under);
  }, Math.max(1, Math.floor(count / 400)));
  return gap === Infinity ? null : gap;
}

/**
 * How much of a seated piece is buried in its host bone's skin: the share of its vertices that lie
 * more than a tolerance below the bone's surface (measured along the slot direction, in the bind
 * pose), and the deepest of them in world units. Grips and sleeves wrap the limb by design.
 * Also the gap left between the piece and the skin, for mounts that float off the body.
 */
export function overlapOf(char: MeshyCharacter, socket: THREE.Object3D, holder: THREE.Object3D): { share: number; depth: number; gap: number } {
  const slot = socket.userData.kcSlot as Slot | undefined;
  const seat = holder.userData.kcSeat as Seated | undefined;
  if (!slot || !seat || seat.kind === 'grip' || seat.kind === 'sleeve') return { share: 0, depth: 0, gap: 0 };
  const torso = torsoHeight(char);
  const skin = skinOf(char);
  const index = char.skinned.skeleton.bones.indexOf(char.bones.get(slot.spec.bone)!);
  const dir = new THREE.Vector3().fromArray(slot.spec.dir).normalize().applyQuaternion(slot.basis);
  // The host bone's skin as (t along dir, perpendicular position).
  const body: number[] = [];
  // All skin on the mount's side, whichever bone drives it: what the piece should be touching.
  const all: number[] = [];
  const mask = skinMask(char, slot.spec.bone);
  const n = skin.pos.length / 3;
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) continue;
    const x = skin.pos[i * 3] - slot.origin.x, y = skin.pos[i * 3 + 1] - slot.origin.y, z = skin.pos[i * 3 + 2] - slot.origin.z;
    const t = x * dir.x + y * dir.y + z * dir.z;
    if (t <= 0) continue;
    all.push(t, x - dir.x * t, y - dir.y * t, z - dir.z * t);
    let w = 0;
    for (let k = 0; k < 4; k++) if (skin.idx.getComponent(i, k) === index) w += skin.wts.getComponent(i, k);
    if (w >= 0.35) body.push(t, x - dir.x * t, y - dir.y * t, z - dir.z * t);
  }
  // Socket's bind-pose matrix in root space: slot frame × the tuned offset.
  const tuned = (socket.userData.kcTuned as THREE.Matrix4 | undefined) ?? new THREE.Matrix4();
  const toRoot = new THREE.Matrix4().compose(slot.origin, slot.basis, new THREE.Vector3(1, 1, 1)).multiply(tuned);
  socket.updateWorldMatrix(true, false);
  const toSocket = new THREE.Matrix4().copy(socket.matrixWorld).invert();
  const tol = 0.05 * torso, near = (0.07 * torso) ** 2;
  let total = 0, inside = 0, deepest = 0, gap = Infinity;
  holder.updateWorldMatrix(true, true);
  holder.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const pos = mesh.geometry.attributes.position;
    const m = new THREE.Matrix4().multiplyMatrices(toRoot, new THREE.Matrix4().multiplyMatrices(toSocket, mesh.matrixWorld));
    const stride = Math.max(1, Math.floor(pos.count / 260));
    for (let i = 0; i < pos.count; i += stride) {
      _v.fromBufferAttribute(pos, i).applyMatrix4(m).sub(slot.origin);
      const t = _v.dot(dir);
      const px = _v.x - dir.x * t, py = _v.y - dir.y * t, pz = _v.z - dir.z * t;
      let surf = -1;
      for (let b = 0; b < body.length; b += 4) {
        const dx = body[b + 1] - px, dy = body[b + 2] - py, dz = body[b + 3] - pz;
        if (dx * dx + dy * dy + dz * dz < near && body[b] > surf) surf = body[b];
      }
      let under = -1;
      for (let b = 0; b < all.length; b += 4) {
        const dx = all[b + 1] - px, dy = all[b + 2] - py, dz = all[b + 3] - pz;
        if (dx * dx + dy * dy + dz * dz < near && all[b] > under) under = all[b];
      }
      if (under > 0) gap = Math.min(gap, t - under);
      total++;
      if (surf > 0 && t < surf - tol) {
        inside++;
        deepest = Math.max(deepest, surf - t);
      }
    }
  });
  // `gap`: the nearest the piece comes to the skin below it. Above zero it is floating by that much;
  // with no skin under it at all it hangs in the open.
  return { share: total ? inside / total : 0, depth: deepest, gap: seat.kind === 'float' ? 0 : gap === Infinity ? 99 : Math.max(0, gap) };
}

/**
 * The same gap measured on the body as it is posed right now (skinned vertices, world space):
 * what a mount that drifts off the skin when the spine bends looks like in numbers. World units;
 * 99 when no skin lies under the piece at all.
 */
export function poseGap(char: MeshyCharacter, socket: THREE.Object3D, holder: THREE.Object3D): number {
  const slot = socket.userData.kcSlot as Slot | undefined;
  const seat = holder.userData.kcSeat as Seated | undefined;
  if (!slot || !seat || seat.kind === 'grip' || seat.kind === 'sleeve' || seat.kind === 'float') return 0;
  char.root.updateWorldMatrix(true, true);
  const origin = socket.getWorldPosition(new THREE.Vector3());
  const dir = new THREE.Vector3().fromArray(slot.spec.dir).normalize().transformDirection(socket.matrixWorld);
  const scale = holder.getWorldScale(new THREE.Vector3()).y / Math.max(1e-6, holder.scale.y);
  const torso = torsoHeight(char) * scale;
  const mesh = char.skinned;
  const count = mesh.geometry.attributes.position.count;
  const all: number[] = [];
  const mask = skinMask(char, slot.spec.bone);
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    if (mask && !mask[i]) continue;
    mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld).sub(origin);
    const t = v.dot(dir);
    all.push(t, v.x - dir.x * t, v.y - dir.y * t, v.z - dir.z * t);
  }
  const near = (0.07 * torso) ** 2;
  let gap = Infinity;
  holder.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const pos = m.geometry.attributes.position;
    const stride = Math.max(1, Math.floor(pos.count / 260));
    for (let i = 0; i < pos.count; i += stride) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld).sub(origin);
      const t = v.dot(dir);
      const px = v.x - dir.x * t, py = v.y - dir.y * t, pz = v.z - dir.z * t;
      let under = -Infinity;
      for (let b = 0; b < all.length; b += 4) {
        const dx = all[b + 1] - px, dy = all[b + 2] - py, dz = all[b + 3] - pz;
        if (dx * dx + dy * dy + dz * dz < near && all[b] > under && all[b] < t + torso) under = all[b];
      }
      if (under > -Infinity) gap = Math.min(gap, t - under);
    }
  });
  return gap === Infinity ? 99 : gap / scale;
}
