import * as THREE from 'three';
import type { Posture } from './Posture';

// ---------------------------------------------------------------------------------------------
// Authored clips: content/animations/<model_id>/<clip_name>.json, made in /studio and played in /tv.
// This file is the format and the one place that turns a clip and a time into a pose, so what the
// animator sees is what the game plays.
// ---------------------------------------------------------------------------------------------

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export interface BoneKey {
  /** The joint's own rotation (local to its parent), x y z w. */
  rotQuat: Quat;
  /** Offset from where the joint rests, in the model's own units. */
  posDelta?: Vec3;
}
export interface Keyframe {
  time: number;
  /** What the animator calls it: Idle, Windup, Peak, Contact, Recover. */
  label?: string;
  bones: Record<string, BoneKey>;
  deformers?: Record<string, number>;
  /** How far the whole body is off the ground, in lengths of its leg. */
  jump?: number;
  /** The blow lands here: seconds the picture freezes. The first such key is the clip's contact. */
  hitstopAt?: number;
  /** An effect fired when the clip passes this key. */
  vfxCue?: string;
}
export interface DeformDefinition {
  name: string;
  meshName: string;
  shape?: 'ellipsoid' | 'box';
  /** World units, feet at 0 and facing +Z: the space the model stands in. */
  center: Vec3;
  radius: number | Vec3;
  /** 0 = hard edge, 1 = fades from the very middle. Cosine. */
  falloff: number;
  /** `scale` pulls towards (negative) or away from the middle; `fan` arches outward, nothing at the root. */
  deltaMode: 'translate' | 'normalInflate' | 'scale' | 'fan';
  /** World units; for `normalInflate` only x counts, for `scale` a share per axis. */
  vector: Vec3;
  /** Same zone on the other side of the body, with x turned round. */
  mirror?: boolean;
  /** Only the skin these joints carry. */
  bones?: string[];
  /** Hand-made: [vertex, dx, dy, dz] in world units, instead of a zone. */
  deltas?: [number, number, number, number][];
}
export const CHAIN = ['spine', 'neck', 'arms', 'wings', 'tail'] as const;
export type Chain = (typeof CHAIN)[number];
export type PresetName = 'colossal_heavy' | 'predator_whip' | 'hydraulic_mech' | 'winged_glide' | 'custom';
export interface TransitionProfile {
  preset: PresetName;
  /** Counter-move before each pose, share of the move (0..60). */
  anticipationPct: number;
  /** How far past each pose it swings before it settles (0..60). */
  overshootPct: number;
  chainLagMs: Record<Chain, number>;
  blendInSec: number;
  blendOutSec: number;
  /** Runs on through its keys instead of coming to rest at each: motion taken down from the game. */
  flow?: boolean;
}
export interface AnimClip {
  modelId: string;
  clipName: string;
  duration: number;
  loop: boolean;
  keyframes: Keyframe[];
  deformDefinitions?: DeformDefinition[];
  /** In a model's `posture` file, which is no move but a tilt laid over all of them. */
  posture?: Posture;
  /** The hips were moved by hand: the foot solver lets them go as far as the legs reach. */
  freeHips?: boolean;
  /** Acted in front of a camera: the crouching is in the keys, the rig adds none of its own. */
  captured?: boolean;
  /** Began as the game's own motion: the studio then shows what the rig does with the hips and feet as well. */
  fromGame?: boolean;
  transitionProfile?: TransitionProfile;
}

export const PRESETS: Record<Exclude<PresetName, 'custom'>, TransitionProfile> = {
  colossal_heavy: { preset: 'colossal_heavy', anticipationPct: 10, overshootPct: 7, chainLagMs: { spine: 50, neck: 90, arms: 130, wings: 130, tail: 160 }, blendInSec: 0.32, blendOutSec: 0.55 },
  predator_whip: { preset: 'predator_whip', anticipationPct: 18, overshootPct: 14, chainLagMs: { spine: 30, neck: 50, arms: 70, wings: 90, tail: 200 }, blendInSec: 0.16, blendOutSec: 0.35 },
  hydraulic_mech: { preset: 'hydraulic_mech', anticipationPct: 4, overshootPct: 3, chainLagMs: { spine: 25, neck: 40, arms: 60, wings: 60, tail: 60 }, blendInSec: 0.22, blendOutSec: 0.4 },
  winged_glide: { preset: 'winged_glide', anticipationPct: 12, overshootPct: 10, chainLagMs: { spine: 60, neck: 70, arms: 90, wings: 180, tail: 220 }, blendInSec: 0.4, blendOutSec: 0.6 },
};
/** No profile in the file: plain ease in and out. */
export const PLAIN: TransitionProfile = { preset: 'custom', anticipationPct: 0, overshootPct: 0, chainLagMs: { spine: 0, neck: 0, arms: 0, wings: 0, tail: 0 }, blendInSec: 0.25, blendOutSec: 0.4 };

/** Which part of the chain a joint follows in. Hips and legs lead: they carry the rest. */
export function chainOf(bone: string): Chain | null {
  if (/tail|tentacle/i.test(bone)) return 'tail';
  if (/wing/i.test(bone)) return 'wings';
  if (/leg|foot|toe|hip/i.test(bone)) return null;
  if (/neck|head|jaw/i.test(bone)) return 'neck';
  if (/arm|hand|shoulder|finger|thumb|index|middle|ring|pinky/i.test(bone)) return 'arms';
  return /spine|chest/i.test(bone) ? 'spine' : null;
}
/** The joint on the other side of the body, or null for one in the middle. */
export function mirrorName(bone: string): string | null {
  if (bone.includes('Left')) return bone.replace('Left', 'Right');
  return bone.includes('Right') ? bone.replace('Right', 'Left') : null;
}

const byLabel = (c: AnimClip, re: RegExp) => c.keyframes.find((k) => k.label && re.test(k.label))?.time;
/** When the blow lands. */
export const contactOf = (c: AnimClip) => c.keyframes.find((k) => k.hitstopAt)?.time ?? byLabel(c, /contact/i) ?? c.duration * 0.55;
/** When it is wound up as far as it goes. */
export function windOf(c: AnimClip) {
  const hit = contactOf(c), t = byLabel(c, /wind/i) ?? byLabel(c, /peak/i);
  return t !== undefined && t < hit ? t : (c.keyframes.filter((k) => k.time < hit).at(-1)?.time ?? hit * 0.6);
}

const smoother = (x: number) => x * x * x * (x * (x * 6 - 15) + 10);
const bump = (x: number) => (x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * x) ** 2);
/** From one pose (0) to the next (1): it first goes back a little, arrives early, swings past, settles. */
export function ease(u: number, p: TransitionProfile) {
  const back = p.anticipationPct / 100, over = p.overshootPct / 100;
  if (p.flow) return u - back * bump(u / 0.36) + over * bump((u - 0.68) / 0.32);
  const from = back > 0 ? 0.14 : 0, to = over > 0 ? 0.78 : 1;
  const s = smoother(THREE.MathUtils.clamp((u - from) / (to - from), 0, 1));
  return s - back * bump(u / 0.36) + over * bump((u - 0.68) / 0.32);
}

interface Track<T> { t: number[]; v: T[] }
/** A clip made ready to be asked for its pose at any time. */
export class ClipSampler {
  private rot = new Map<string, Track<THREE.Quaternion>>();
  private pos = new Map<string, Track<THREE.Vector3>>();
  private morph = new Map<string, Track<number>>();
  private air: Track<number> = { t: [], v: [] };
  private lag = new Map<string, number>();
  readonly profile: TransitionProfile;
  readonly contact: number;
  readonly wind: number;
  /** The last joint has arrived this long after the clip's end. */
  readonly tail: number;

  constructor(readonly clip: AnimClip, p: TransitionProfile = clip.transitionProfile ?? PLAIN) {
    this.profile = p;
    this.contact = contactOf(clip);
    this.wind = windOf(clip);
    const put = <T>(m: Map<string, Track<T>>, k: string, t: number, v: T) => {
      const tr = m.get(k) ?? { t: [], v: [] };
      m.set(k, tr);
      tr.t.push(t);
      tr.v.push(v);
    };
    for (const k of clip.keyframes) {
      for (const [n, b] of Object.entries(k.bones)) {
        put(this.rot, n, k.time, new THREE.Quaternion(...b.rotQuat).normalize());
        put(this.pos, n, k.time, new THREE.Vector3(...(b.posDelta ?? [0, 0, 0])));
      }
      for (const [n, w] of Object.entries(k.deformers ?? {})) put(this.morph, n, k.time, w);
    }
    for (const [n, tr] of this.pos) if (tr.v.every((v) => v.lengthSq() < 1e-12)) this.pos.delete(n);
    if (clip.keyframes.some((k) => k.jump)) for (const k of clip.keyframes) this.air.t.push(k.time), this.air.v.push(k.jump ?? 0);
    let last = 0;
    for (const n of this.rot.keys()) {
      const c = chainOf(n), ms = c ? p.chainLagMs[c] / 1000 : 0;
      this.lag.set(n, ms);
      last = Math.max(last, ms);
    }
    this.tail = clip.loop ? 0 : last;
  }

  get bones() {
    return this.rot.keys();
  }
  get deformers() {
    return this.morph.keys();
  }
  /** The joint's own clock: it trails the hips, but all of it is there when the blow lands. */
  private late(t: number, lag: number) {
    if (!lag) return t;
    const near = this.clip.loop ? 1 : Math.min(1, Math.abs(t - this.contact) / Math.max(0.3, lag * 1.6));
    return t - lag * near;
  }
  /** The four keys around `t`, for a curve that runs through them: values, and their times from the second on. */
  private run<T>(tr: Track<T>, t: number): { v: [T, T, T, T]; h: [number, number, number]; u: number } | null {
    const { duration: d, loop } = this.clip, n = tr.t.length;
    if (!this.profile.flow || n < 3) return null;
    if (loop) t = ((t % d) + d) % d;
    // A loop's last key may sit on the seam and be its first one again.
    const m = loop && d - tr.t[n - 1] + tr.t[0] < 1e-3 ? n - 1 : n;
    let i = -1;
    while (i + 1 < m && tr.t[i + 1] <= t + 1e-9) i++;
    if (!loop && (i < 0 || i >= m - 1)) return null;
    const at = (j: number) => (loop ? tr.t[((j % m) + m) % m] + Math.floor(j / m) * d : tr.t[Math.min(m - 1, Math.max(0, j))]);
    const val = (j: number) => tr.v[loop ? ((j % m) + m) % m : Math.min(m - 1, Math.max(0, j))];
    const h: [number, number, number] = [at(i) - at(i - 1), at(i + 1) - at(i), at(i + 2) - at(i + 1)];
    return { v: [val(i - 1), val(i), val(i + 1), val(i + 2)], h, u: ease((t - at(i)) / h[1], this.profile) };
  }
  private span<T>(tr: Track<T>, t: number): { a: T; b: T; u: number } {
    const { duration: d, loop } = this.clip, n = tr.t.length;
    if (loop) t = ((t % d) + d) % d;
    if (n === 1) return { a: tr.v[0], b: tr.v[0], u: 0 };
    let i = -1;
    while (i + 1 < n && tr.t[i + 1] <= t + 1e-9) i++;
    if (loop && (i < 0 || i === n - 1)) {
      // Round the seam, from the last key to the first of the next lap.
      const gap = d - tr.t[n - 1] + tr.t[0];
      return gap < 1e-6 ? { a: tr.v[n - 1], b: tr.v[0], u: 0 } : { a: tr.v[n - 1], b: tr.v[0], u: ease((i < 0 ? t + d - tr.t[n - 1] : t - tr.t[n - 1]) / gap, this.profile) };
    }
    if (i < 0) return { a: tr.v[0], b: tr.v[0], u: 0 };
    if (i >= n - 1) return { a: tr.v[n - 1], b: tr.v[n - 1], u: 0 };
    return { a: tr.v[i], b: tr.v[i + 1], u: ease((t - tr.t[i]) / (tr.t[i + 1] - tr.t[i]), this.profile) };
  }
  rotation(bone: string, t: number, out: THREE.Quaternion) {
    const tr = this.rot.get(bone)!;
    const at = this.late(t, this.lag.get(bone) ?? 0), r = this.run(tr, at);
    if (r) {
      const q = r.v.map((x) => x.toArray() as number[]);
      for (const [i, j] of [[1, 0], [1, 2], [2, 3]]) if (q[i].reduce((s, x, k) => s + x * q[j][k], 0) < 0) q[j] = q[j].map((x) => -x);
      const c = (k: number) => curve(q[0][k], q[1][k], q[2][k], q[3][k], r.h, r.u);
      return out.set(c(0), c(1), c(2), c(3)).normalize();
    }
    const { a, b, u } = this.span(tr, at);
    return turn(a, b, u, out);
  }
  offset(bone: string, t: number, out: THREE.Vector3) {
    const tr = this.pos.get(bone);
    if (!tr) return null;
    const at = this.late(t, this.lag.get(bone) ?? 0), r = this.run(tr, at);
    if (r) {
      const c = (k: 'x' | 'y' | 'z') => curve(r.v[0][k], r.v[1][k], r.v[2][k], r.v[3][k], r.h, r.u);
      return out.set(c('x'), c('y'), c('z'));
    }
    const { a, b, u } = this.span(tr, at);
    return out.lerpVectors(a, b, u);
  }
  weight(deformer: string, t: number) {
    const tr = this.morph.get(deformer);
    if (!tr) return 0;
    const { a, b, u } = this.span(tr, t);
    return a + (b - a) * THREE.MathUtils.clamp(u, 0, 1.15);
  }
  /** Leg lengths off the ground at `t`. */
  jump(t: number) {
    if (!this.air.t.length) return 0;
    const r = this.run(this.air, t);
    if (r) return Math.max(0, curve(...r.v, r.h, r.u));
    const { a, b, u } = this.span(this.air, t);
    return Math.max(0, a + (b - a) * u);
  }
  /** Keys with a cue or a freeze passed on the way from `a` to `b`. */
  passed(a: number, b: number): Keyframe[] {
    if (b <= a) return [];
    const { loop, duration: d, keyframes } = this.clip;
    return keyframes.filter((k) => (k.vfxCue || k.hitstopAt) && (loop ? Math.floor((b - k.time) / d) > Math.floor((a - k.time) / d) : k.time > a && k.time <= b));
  }
}

/** From `b` to `c` on a curve through a, b, c, d that never swings past a key (`h`: the gaps between them). */
function curve(a: number, b: number, c: number, d: number, h: [number, number, number], u: number) {
  const s = (c - b) / h[1], slope = (x: number, y: number, p: number, q: number) => (x * y <= 0 ? 0 : (3 * (p + q)) / ((2 * q + p) / x + (q + 2 * p) / y));
  const m0 = h[0] > 0 ? slope((b - a) / h[0], s, h[0], h[1]) : s, m1 = h[2] > 0 ? slope(s, (d - c) / h[2], h[1], h[2]) : s;
  const v = u * u, w = v * u;
  return (2 * w - 3 * v + 1) * b + (w - 2 * v + u) * h[1] * m0 + (3 * v - 2 * w) * c + (w - v) * h[1] * m1;
}
const _d = new THREE.Quaternion(), _ax = new THREE.Vector3();
/** Slerp the short way that also goes on past either end. */
function turn(a: THREE.Quaternion, b: THREE.Quaternion, u: number, out: THREE.Quaternion) {
  if (u >= 0 && u <= 1) return out.slerpQuaternions(a, b, u);
  _d.copy(a).invert().multiply(b);
  if (_d.w < 0) _d.set(-_d.x, -_d.y, -_d.z, -_d.w);
  const s = Math.sqrt(Math.max(0, 1 - _d.w * _d.w));
  if (s < 1e-5) return out.copy(a);
  _ax.set(_d.x / s, _d.y / s, _d.z / s);
  const angle = 2 * Math.acos(Math.min(1, _d.w)) * u;
  return out.copy(a).multiply(_d.setFromAxisAngle(_ax, angle));
}

/** A weight that is pulled to its target by a critically damped spring: no kink going in or out. */
export class Weight {
  w = 0;
  private v = 0;
  to(target: number, seconds: number, dt: number) {
    const om = 5.5 / Math.max(0.03, seconds), x = this.w - target, e = Math.exp(-om * dt), c = this.v + om * x;
    this.w = target + (x + c * dt) * e;
    this.v = (this.v - om * c * dt) * e;
    if (Math.abs(this.w - target) < 0.002 && Math.abs(this.v) < 0.02) (this.w = target), (this.v = 0);
    return this.w;
  }
  set(w: number) {
    this.w = w;
    this.v = 0;
  }
}
