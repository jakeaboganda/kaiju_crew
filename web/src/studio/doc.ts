import * as THREE from 'three';
import { ClipSampler, PLAIN, PRESETS, type AnimClip, type BoneKey, type Keyframe, type Quat, type Vec3 } from '../tv/animation/Clip';

/** Two times are the same key within this (s). */
export const NEAR = 0.012;
export const round = (x: number, d = 5) => +x.toFixed(d);
export const quatOf = (q: THREE.Quaternion): Quat => [round(q.x), round(q.y), round(q.z), round(q.w)];

/** The game looks for these names; `attack_<move>` serves one attack only. */
export const CLIP_NAMES = ['idle', 'windup', 'attack_primary', 'hit_flinch', 'roar'];
export const MECH_CLIP_NAMES = ['idle', 'attack_primary', 'special_cleave', 'block', 'hit_flinch'];
export const LABELS = ['Idle', 'Windup', 'Peak', 'Contact', 'Recover'];

export function emptyClip(modelId: string, clipName: string, mech: boolean): AnimClip {
  const loop = clipName === 'idle';
  return { modelId, clipName, duration: loop ? 4 : 1.6, loop, keyframes: [{ time: 0, label: 'Idle', bones: {}, deformers: {} }], deformDefinitions: [], transitionProfile: structuredClone(PRESETS[mech ? 'hydraulic_mech' : 'colossal_heavy']) };
}

/** The clip being worked on, and every state it was in. */
export class ClipDoc {
  clip: AnimClip;
  dirty = false;
  private past: { clip: AnimClip; what: string }[] = [];
  private future: { clip: AnimClip; what: string }[] = [];
  private last = '';
  private at = 0;
  onChange: () => void = () => undefined;

  constructor(clip: AnimClip) {
    this.clip = clip;
  }
  open(clip: AnimClip) {
    this.clip = clip;
    this.past = [];
    this.future = [];
    this.dirty = false;
    this.last = '';
    this.onChange();
  }
  /** One step on the undo stack. The same `merge` within a second goes into one step (a slider being dragged). */
  edit(what: string, f: (c: AnimClip) => void, merge = false) {
    const next = structuredClone(this.clip), now = performance.now();
    f(next);
    next.keyframes.sort((a, b) => a.time - b.time);
    if (!(merge && what === this.last && now - this.at < 1000)) this.past.push({ clip: this.clip, what });
    if (this.past.length > 200) this.past.shift();
    this.last = what;
    this.at = now;
    this.future = [];
    this.clip = next;
    this.dirty = true;
    this.onChange();
  }
  undo() {
    const p = this.past.pop();
    if (p) this.swap(p, this.future);
    return p?.what ?? null;
  }
  redo() {
    const p = this.future.pop();
    if (p) this.swap(p, this.past);
    return p?.what ?? null;
  }
  private swap(p: { clip: AnimClip; what: string }, to: { clip: AnimClip; what: string }[]) {
    to.push({ clip: this.clip, what: p.what });
    this.clip = p.clip;
    this.last = '';
    this.dirty = true;
    this.onChange();
  }
  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
}

export const keyAt = (c: AnimClip, t: number) => c.keyframes.find((k) => Math.abs(k.time - t) < NEAR);
/** Every joint and deformer that any key of the clip has. */
export const jointsOf = (c: AnimClip) => [...new Set(c.keyframes.flatMap((k) => Object.keys(k.bones)))];
export const weightsOf = (c: AnimClip) => [...new Set(c.keyframes.flatMap((k) => Object.keys(k.deformers ?? {})))];

/** What the clip does at `t`, as a key: whole poses, so that a new key changes nothing by being there. */
export function poseAt(c: AnimClip, t: number): Pick<Keyframe, 'bones' | 'deformers' | 'jump'> {
  const s = new ClipSampler(c, { ...(c.transitionProfile ?? PLAIN), chainLagMs: PLAIN.chainLagMs });
  const q = new THREE.Quaternion(), v = new THREE.Vector3(), bones: Record<string, BoneKey> = {};
  for (const n of s.bones) {
    bones[n] = { rotQuat: quatOf(s.rotation(n, t, q)) };
    const p = s.offset(n, t, v);
    if (p && p.lengthSq() > 1e-10) bones[n].posDelta = [round(p.x), round(p.y), round(p.z)];
  }
  const jump = round(s.jump(t), 4);
  return { bones, ...(jump ? { jump } : {}), deformers: Object.fromEntries([...s.deformers].map((n) => [n, round(s.weight(n, t), 3)])) };
}
/** The key at `t`, made from the pose there if there is none yet. */
export function ensureKey(c: AnimClip, t: number): Keyframe {
  let k = keyAt(c, t);
  if (!k) {
    c.keyframes.push((k = { time: round(t, 3), ...poseAt(c, t) }));
    c.keyframes.sort((a, b) => a.time - b.time);
  }
  return k;
}
/** Key a joint here. A joint that moves for the first time is held in its stance by every other key. */
export function setBone(c: AnimClip, t: number, bone: string, key: BoneKey, stance: (bone: string) => BoneKey) {
  const known = c.keyframes.some((k) => k.bones[bone]);
  const k = ensureKey(c, t);
  if (!known) for (const o of c.keyframes) if (o !== k) o.bones[bone] = stance(bone);
  k.bones[bone] = key;
}
export function setWeight(c: AnimClip, t: number, name: string, w: number) {
  const known = c.keyframes.some((k) => k.deformers?.[name] !== undefined);
  const k = ensureKey(c, t);
  if (!known) for (const o of c.keyframes) if (o !== k) (o.deformers ??= {})[name] = 0;
  (k.deformers ??= {})[name] = round(w, 3);
}
/** Where an edit goes: into the key here, into those around it (less and less), or into the whole clip alike. */
export type Scope = 'key' | 'near' | 'clip';
const NEARBY = 0.25;
/** Turn or move a joint at `t`, and the same turn in the other keys as far as `scope` says. */
export function poseBone(c: AnimClip, t: number, bone: string, key: BoneKey, stance: (bone: string) => BoneKey, scope: Scope) {
  const share = (k: Keyframe) => (scope === 'clip' ? 1 : Math.abs(k.time - t) < NEAR ? 1 : scope === 'near' ? Math.max(0, 0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, Math.abs(k.time - t) / NEARBY))) : 0);
  if (scope === 'key' || !c.keyframes.some((k) => share(k) > 0.5)) return setBone(c, t, bone, key, stance);
  const was = poseAt(c, t).bones[bone] ?? stance(bone), q = (x: Quat) => new THREE.Quaternion(...x), v = (x?: Vec3) => new THREE.Vector3(...(x ?? [0, 0, 0]));
  const turn = q(was.rotQuat).invert().multiply(q(key.rotQuat)), move = v(key.posDelta).sub(v(was.posDelta)), still = new THREE.Quaternion();
  if (turn.w < 0) turn.set(-turn.x, -turn.y, -turn.z, -turn.w);
  for (const k of c.keyframes) {
    const b = (k.bones[bone] ??= stance(bone)), w = share(k);
    if (!w) continue;
    b.rotQuat = quatOf(q(b.rotQuat).multiply(still.identity().slerp(turn, w)).normalize());
    const p = v(b.posDelta).addScaledVector(move, w);
    if (p.lengthSq() > 1e-8) b.posDelta = [round(p.x), round(p.y), round(p.z)];
    else delete b.posDelta;
  }
}
/** Drop joints that no key moves out of the stance, or the file grows with every click. */
export function dropBone(c: AnimClip, bone: string) {
  for (const k of c.keyframes) delete k.bones[bone];
}

const D = 180 / Math.PI;
/** The clip for a reader: turns in degrees from the rest pose. */
export function poseSheet(c: AnimClip, rest: (bone: string) => THREE.Quaternion | null) {
  const e = new THREE.Euler();
  return {
    model: c.modelId, clip: c.clipName, duration: c.duration, loop: c.loop, transition: c.transitionProfile,
    keyframes: c.keyframes.map((k) => ({
      time: k.time, label: k.label, contact: !!k.hitstopAt, deformers: k.deformers,
      bones: Object.fromEntries(Object.entries(k.bones).map(([n, b]) => {
        const r = rest(n) ?? new THREE.Quaternion();
        e.setFromQuaternion(r.clone().invert().multiply(new THREE.Quaternion(...b.rotQuat)));
        return [n, [e.x, e.y, e.z].map((x) => round(x * D, 1))];
      })),
    })),
  };
}
export interface AiPatch {
  summary: string;
  keyframes: { time: number; bones: { bone: string; x: number; y: number; z: number }[]; deformers: { name: string; weight: number }[] }[];
  transition: { anticipation_pct: number; overshoot_pct: number; spine_ms: number; neck_ms: number; arms_ms: number; wings_ms: number; tail_ms: number } | null;
}
/** Put a co-pilot's patch into the clip. Turns are added to what the clip did before the patch. */
export function applyPatch(c: AnimClip, p: AiPatch, stance: (bone: string) => BoneKey) {
  const before = structuredClone(c);
  for (const k of [...p.keyframes].sort((a, b) => a.time - b.time)) {
    const was = poseAt(before, k.time);
    ensureKey(c, k.time);
    for (const b of k.bones) {
      const from = was.bones[b.bone] ?? stance(b.bone);
      const q = new THREE.Quaternion(...from.rotQuat).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(b.x / D, b.y / D, b.z / D)));
      setBone(c, k.time, b.bone, { ...from, rotQuat: quatOf(q) }, stance);
    }
    for (const d of k.deformers) setWeight(c, k.time, d.name, d.weight);
  }
  const t = p.transition;
  if (t) c.transitionProfile = { ...(c.transitionProfile ?? PLAIN), preset: 'custom', anticipationPct: t.anticipation_pct, overshootPct: t.overshoot_pct, chainLagMs: { spine: t.spine_ms, neck: t.neck_ms, arms: t.arms_ms, wings: t.wings_ms, tail: t.tail_ms } };
}

/** The same rules the server holds a file to, so an import fails here with a reason. */
export function readClip(v: any): AnimClip {
  const bad = (m: string) => new Error(m);
  if (typeof v?.modelId !== 'string' || typeof v.clipName !== 'string') throw bad('This is not a clip: modelId or clipName is missing.');
  if (!(v.duration > 0 && v.duration <= 60)) throw bad('The duration has to be between 0 and 60 seconds.');
  if (!Array.isArray(v.keyframes) || !v.keyframes.length) throw bad('The clip has no keyframes.');
  const num = (a: any, n: number) => Array.isArray(a) && a.length === n && a.every((x) => Number.isFinite(x));
  let last = -1;
  for (const k of v.keyframes) {
    if (!(k?.time > last && k.time >= 0 && k.time <= v.duration + 1e-6)) throw bad(`The keyframe at ${k?.time} s is out of order or outside the clip.`);
    last = k.time;
    for (const [n, b] of Object.entries<any>(k.bones ?? {})) if (!num(b?.rotQuat, 4) || (b.posDelta && !num(b.posDelta, 3))) throw bad(`Joint ${n} has no usable rotation.`);
    if (Object.values(k.deformers ?? {}).some((w) => !Number.isFinite(w))) throw bad('A deformer weight is not a number.');
    k.bones ??= {};
  }
  if (v.deformDefinitions && !Array.isArray(v.deformDefinitions)) throw bad('deformDefinitions has to be a list.');
  return { ...v, loop: !!v.loop };
}
