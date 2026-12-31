import * as THREE from 'three';

/**
 * Hard anatomical limits for a giant's trunk, enforced every frame after the mixer and every
 * additive reaction, right before the foot IK.
 *
 * Angles are tilts away from the rest (T) pose in the character root's frame: pitch + = forward,
 * roll about the character's front. Twist (yaw) is left alone. The chest limit is on the TOTAL lean
 * of the upper body, hips included, whatever mix of clips and reactions produced it.
 */
const D = Math.PI / 180;
export interface TrunkLimits {
  hipsPitch: [number, number];
  hipsRoll: number;
  chestPitch: [number, number];
  chestRoll: number;
  headPitch: [number, number];
  headRoll: number;
}
export const KAIJU_LIMITS: TrunkLimits = { hipsPitch: [-10 * D, 12 * D], hipsRoll: 10 * D, chestPitch: [-17.5 * D, 20.8 * D], chestRoll: 12 * D, headPitch: [-25 * D, 20 * D], headRoll: 22 * D };
export const TITAN_LIMITS: TrunkLimits = { ...KAIJU_LIMITS, chestPitch: [-16 * D, 26 * D], chestRoll: 14 * D };
/** Four feet on the ground: the spine stays near level, a lean only dips or lifts the forequarters. */
export const QUADRUPED_LIMITS: TrunkLimits = { hipsPitch: [-2 * D, 4 * D], hipsRoll: 4 * D, chestPitch: [-3 * D, 8 * D], chestRoll: 5 * D, headPitch: [-28 * D, 24 * D], headRoll: 22 * D };

const UP = new THREE.Vector3(0, 1, 0);
const _u = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _rq = new THREE.Quaternion();
const _bq = new THREE.Quaternion();
const _t = new THREE.Quaternion();
const _t2 = new THREE.Quaternion();
const _c = new THREE.Quaternion();
const _p = new THREE.Quaternion();
const _chest = new THREE.Quaternion();
const IDENT = new THREE.Quaternion();

/** Linear in the middle, then squeezed so it approaches the limit and can never pass it. */
export function softLimit(x: number, lo: number, hi: number): number {
  const lim = x >= 0 ? hi : -lo;
  const a = Math.abs(x);
  const knee = lim * 0.6;
  return a <= knee ? x : Math.sign(x) * (knee + (lim - knee) * Math.tanh((a - knee) / (lim - knee)));
}

/** Tilt part of a rotation as pitch (about X) and roll (about Z). */
function tiltOf(q: THREE.Quaternion): { pitch: number; roll: number } {
  _u.copy(UP).applyQuaternion(q);
  const angle = Math.acos(THREE.MathUtils.clamp(_u.y, -1, 1));
  _axis.crossVectors(UP, _u);
  const n = _axis.length();
  if (n < 1e-6) return { pitch: angle > 1 ? Math.PI : 0, roll: 0 };
  return { pitch: (_axis.x / n) * angle, roll: (_axis.z / n) * angle };
}
function tiltQuat(pitch: number, roll: number, out: THREE.Quaternion) {
  const a = Math.hypot(pitch, roll);
  return a < 1e-7 ? out.identity() : out.setFromAxisAngle(_axis.set(pitch / a, 0, roll / a), a);
}

export class TrunkGovernor {
  private rest = new Map<string, THREE.Quaternion>();
  /** The stance clip's own mean lean, replaced by `neutral` (clips hunch far past any limit). */
  private mean = { pitch: 0, roll: 0, hip: 0, hipRoll: 0 };
  /** Upright combat lean the stance is re-centred on. */
  neutral = 0;
  /** Reaction lean for this frame (radians): the one channel hits, staggers and strikes push. */
  pitch = 0;
  roll = 0;
  /** What was asked for and what was let through on the last frame (radians). */
  readonly last = { asked: 0, chest: 0, chestRoll: 0, hips: 0, head: 0 };

  /** Build with the skeleton in its rest pose. */
  constructor(private root: THREE.Object3D, private bone: (n: string) => THREE.Bone | undefined, private limits: TrunkLimits) {
    root.updateWorldMatrix(true, true);
    const inv = root.getWorldQuaternion(new THREE.Quaternion()).invert();
    for (const n of ['Hips', 'Spine2', 'Head']) {
      const b = bone(n);
      if (b) this.rest.set(n, inv.clone().multiply(b.getWorldQuaternion(new THREE.Quaternion())).invert());
    }
  }

  /** A bone's rotation away from its rest pose, in the root's frame. */
  private delta(name: string, out: THREE.Quaternion) {
    this.root.getWorldQuaternion(_rq).invert();
    return this.bone(name)!.getWorldQuaternion(out).premultiply(_rq).multiply(this.rest.get(name)!);
  }

  /** Turn `bones` by an equal share each of a root-frame rotation (they add up to all of it). */
  private spread(q: THREE.Quaternion, bones: string[]) {
    const list = bones.map((n) => this.bone(n)).filter((b): b is THREE.Bone => !!b);
    if (!list.length) return;
    this.root.getWorldQuaternion(_rq);
    _c.copy(IDENT).slerp(q, 1 / list.length).premultiply(_rq).multiply(_rq.invert());
    for (const b of list) {
      b.parent!.getWorldQuaternion(_p);
      b.quaternion.premultiply(_p).premultiply(_c).premultiply(_p.invert());
      b.updateWorldMatrix(false, true);
    }
  }

  /** Measure the stance's own lean: call `pose(i)` for each sample of the base loop. */
  calibrate(samples: number, pose: (i: number) => void, neutral?: [number, number]) {
    const sum = { pitch: 0, roll: 0, hip: 0, hipRoll: 0 };
    for (let i = 0; i < samples; i++) {
      pose(i);
      this.root.updateMatrixWorld(true);
      const c = tiltOf(this.delta('Spine2', _bq));
      sum.pitch += c.pitch;
      sum.roll += c.roll;
      const h = tiltOf(this.delta('Hips', _bq));
      sum.hip += h.pitch;
      sum.hipRoll += h.roll;
    }
    this.mean = { pitch: sum.pitch / samples, roll: sum.roll / samples, hip: sum.hip / samples, hipRoll: sum.hipRoll / samples };
    const [lo, hi] = neutral ?? [4 * D, 9 * D];
    this.neutral = THREE.MathUtils.clamp(this.mean.pitch, lo, hi);
  }

  apply() {
    const L = this.limits;
    this.root.updateWorldMatrix(true, true);
    // Hips: keep them near level; what is left of the clip's tilt is centred on zero.
    this.delta('Hips', _bq);
    const h = tiltOf(_bq);
    const hp = softLimit(h.pitch - this.mean.hip, ...L.hipsPitch), hr = softLimit(h.roll - this.mean.hipRoll, -L.hipsRoll, L.hipsRoll);
    tiltQuat(h.pitch, h.roll, _t).invert();
    this.spread(tiltQuat(hp, hr, _t2).multiply(_t).clone(), ['Hips']);
    // Chest: total lean, re-centred on the upright stance, plus this frame's reaction.
    this.delta('Spine2', _bq);
    const c = tiltOf(_bq);
    // The clip's lean includes what the hips had; judge its change against the stance's mean.
    const asked = this.neutral + (c.pitch - hp + h.pitch - this.mean.pitch) + this.pitch;
    const cp = softLimit(asked, ...L.chestPitch), cr = softLimit(c.roll - hr + h.roll - this.mean.roll + this.roll, -L.chestRoll, L.chestRoll);
    tiltQuat(c.pitch, c.roll, _t).invert();
    this.spread(tiltQuat(cp, cr, _t2).multiply(_t).clone(), ['Spine', 'Spine1', 'Spine2']);
    this.last.asked = asked;
    this.last.chest = cp;
    this.last.chestRoll = cr;
    this.last.hips = hp;
  }

  /** Neck and head together, relative to the chest. Call after gaze and whip offsets. */
  applyHead() {
    if (!this.rest.has('Head')) return;
    const L = this.limits;
    this.root.updateWorldMatrix(true, true);
    this.delta('Spine2', _chest);
    this.delta('Head', _bq).premultiply(_t.copy(_chest).invert());
    const r = tiltOf(_bq);
    const p = softLimit(r.pitch, ...L.headPitch), ro = softLimit(r.roll, -L.headRoll, L.headRoll);
    this.last.head = p;
    tiltQuat(r.pitch, r.roll, _t).invert();
    // Correction is in the chest's turned frame: bring it into the root's.
    const q = tiltQuat(p, ro, _t2).multiply(_t).premultiply(_chest).multiply(_p.copy(_chest).invert()).clone();
    this.spread(q, this.bone('Neck') ? ['Neck', 'Head'] : ['Head']);
  }

  /** Measured lean of the finished pose (radians), from the bones themselves. For tests. */
  measure() {
    this.root.updateWorldMatrix(true, true);
    const c = tiltOf(this.delta('Spine2', _bq));
    const h = tiltOf(this.delta('Hips', _bq));
    return { chest: c.pitch, chestRoll: c.roll, hips: h.pitch, hipsRoll: h.roll };
  }
}
