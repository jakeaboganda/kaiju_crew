import * as THREE from 'three';
import { ClipSampler, contactOf, PLAIN, windOf, type AnimClip, type BoneKey, type Keyframe } from '../tv/animation/Clip';
import type { CustomClipPlayer } from '../tv/animation/CustomClipPlayer';
import type { FootIKSolver } from '../tv/animation/FootIKSolver';
import type { Pose } from '../tv/animation/KaijuAttackRig';
import { BEAT, CONTACT, KaijuRig, type StrikeKind, TitanRig } from '../tv/rig';
import { IDLE_SPEED, type MeshyCharacter } from '../tv/skeletal';
import { quatOf, round } from './doc';

// ---------------------------------------------------------------------------------------------
// The motion a body has without any clip is worked out live by its rig. Here the rig is run off
// screen, its joints are written down where an authored clip would be laid over them, and what
// comes out is thinned to the few keys that still tell it: a clip like any other, to be edited.
// ---------------------------------------------------------------------------------------------

/** What each Kaiju hits with (main.ts `plan`), its usual one first; the side it swings from. */
const KAIJU_POSES: Record<string, [Pose, number][]> = {
  razormaw_scout: [['cleave', -1], ['cross', -1]],
  trench_hound: [['rear', 1], ['tail', 1]],
  ironback_siegebreaker: [['crouch', 1], ['stomp', 1]],
  volt_shrike: [['lance', 1], ['surge', 1]],
  kraken_zero_apex: [['breath', 1], ['whip', 1], ['chest', 1]],
};
/** Each station's own strike (main.ts `MOVES`). */
const MECH_POSES: Record<string, [StrikeKind, number]> = {
  blade_arm: ['uppercut', 0], aegis: ['ram', 0.35], thrusters: ['knee', 0.12], reactor: ['slam', 0.6], artillery: ['salvo', 1.1], bridge: ['call', 0.45],
};
const BEAMS: Pose[] = ['breath', 'chest', 'lance'];

/** Names of the clips that can be had from the game for this model. */
export const builtInNames = (id: string, mech: boolean) =>
  mech ? ['idle', 'attack_primary', 'block', 'hit_flinch'] : ['idle', 'windup', 'attack_primary', ...(KAIJU_POSES[id] ?? []).map(([p]) => `attack_${p}`), 'hit_flinch', 'roar'];

/** What the rig does with the whole body, which no joint shows: where it stands, how deep it sinks, feet off the ground. */
export interface Carriage { t: number; x: number; y: number; z: number; yaw: number; sag: number; drop: number; aloft: number; stance: [number, number, number, number] }
/** `off`: how far the thinned clip strays from what the rig did, at most (degrees). */
export interface Built { clip: AnimClip; carriage: Carriage[]; off: number; where: string }

export type Snap = Map<string, { q: THREE.Quaternion; p: THREE.Vector3 }>;
export interface Sample { t: number; pose: Snap; jump?: number }
const DT = 1 / 60;
/** How far the thinned clip may be from the real thing (radians) before it gets another key, and how many it may have. */
const TOLERANCE = 0.06, MOST_KEYS = 18, APART = 0.016;

export function builtIn(rig: KaijuRig | TitanRig, id: string, name: string, aim: THREE.Vector3, stanceOf: (bone: string) => BoneKey): Built | null {
  const mech = rig instanceof TitanRig, bench = rig.bench;
  if (!bench) return null;
  const { char, ik } = bench, state = stateOf(name, id, mech);
  if (!state) return null;
  // It listens where the clip player sits: under the procedural layers for an idle, over them for the rest.
  let heard: Snap = new Map();
  const listen = (base: boolean) => {
    if (base === (state.kind === 'idle')) heard = snapshot(char);
  };
  const ear = { any: true, resting: true, play: () => false, coil: () => false, release: () => false, stop: () => undefined, update: () => undefined, applyBase: () => listen(true), applyOver: () => listen(false) };
  const own = rig.clips;
  rig.clips = ear as unknown as CustomClipPlayer;
  const out: (Sample & { body: Carriage })[] = [];
  const step = (t?: number) => {
    rig.update(DT, DT);
    if (t !== undefined) out.push({ t, pose: heard, body: carriage(t, rig.pivot, ik) });
  };
  let marks: [number, string][] = [];
  try {
    if (rig instanceof KaijuRig) rig.lookAt(aim);
    else rig.aimAt(aim);
    for (let i = 0; i < 150; i++) step();
    if (state.kind === 'idle') {
      const loop = char.clips.get('guard') ?? char.clips.get('idle');
      const d = Math.min(12, Math.round((loop?.duration ?? 4) / IDLE_SPEED / DT) * DT), lead = Math.round((0.2 * d) / DT), n = Math.round(d / DT);
      for (let i = -lead; i <= n; i++) step(i * DT);
      // The end runs into what came before the beginning, so that the lap closes.
      for (let i = 0; i <= lead; i++) {
        const k = THREE.MathUtils.smoothstep(i / lead, 0, 1), to = out[n + i], from = out[i];
        for (const [b, v] of to.pose) v.q.slerp(from.pose.get(b)!.q, k), v.p.lerp(from.pose.get(b)!.p, k);
      }
      out.splice(0, lead);
      marks = [[0, 'Idle']];
    } else if (state.kind === 'strike' && rig instanceof TitanRig) {
      step(0);
      rig.strike(state.pose as StrikeKind, state.hold);
      let t = 0, hit = 0;
      do {
        step((t += DT));
        if (!hit && rig.struck >= CONTACT) hit = t;
      } while (rig.struck < CONTACT + BEAT.recover && t < 6);
      marks = [[0, 'Idle'], [BEAT.coil, 'Windup'], [hit, 'Contact'], [t, 'Recover']];
    } else if ((state.kind === 'strike' || state.kind === 'windup') && rig instanceof KaijuRig) {
      const a = rig.attack;
      if (!a) return null;
      const WIND = 0.5;
      step(0);
      a.coil(state.pose as Pose, WIND, state.side, aim);
      // A held wind-up is set by how far it has come, not by the clock: so are the keys.
      do step(0), (out.at(-1)!.t = out.at(-1)!.body.t = WIND * a.k);
      while (a.stage === 'coil');
      // Nearly there it still breathes and trembles for a while: of that only the last pose counts.
      for (let i = out.length - 2; i > 0; i--) if (out[i].t > 0.94 * WIND) out.splice(i, 1);
      marks = [[0, 'Idle'], [WIND, 'Windup']];
      if (state.kind === 'strike') {
        a.snap(state.hold);
        let t = WIND, hit = 0;
        do {
          step((t += DT));
          if (!hit && a.stage !== 'snap') hit = t;
        } while (a.active && t < 6);
        marks.push([hit, 'Contact'], [t, 'Recover']);
      }
    } else {
      step(0);
      if (rig instanceof TitanRig) rig.recoil(0.7);
      else if (state.kind === 'roar') rig.playRoar();
      // Struck from its own right, so that it comes out the same every time.
      else rig.hit(null, 0.7, rig.group.localToWorld(new THREE.Vector3(-4, 6, 8)));
      const d = state.kind === 'roar' ? 1.2 : 1;
      for (let t = DT; t < d; t += DT) step(t);
      marks = [[0, 'Idle'], [out.at(-1)!.t, 'Recover']];
    }
  } finally {
    if (rig instanceof KaijuRig) rig.attack?.clear();
    rig.clips = own;
  }
  return { ...thin(char, id, name, state.kind === 'idle', out, marks, stanceOf), carriage: out.map((s) => s.body) };
}

type State = { kind: 'idle' | 'flinch' | 'roar' } | { kind: 'strike' | 'windup'; pose: Pose | StrikeKind; side: number; hold: number };
function stateOf(name: string, id: string, mech: boolean): State | null {
  if (/^idle(_breathe)?$/.test(name)) return { kind: 'idle' };
  if (/^(hit_)?flinch$/.test(name)) return { kind: 'flinch' };
  if (name === 'roar') return mech ? null : { kind: 'roar' };
  if (mech) {
    const [pose, hold] = MECH_POSES[id] ?? ['slash', 0];
    if (name === 'block') return { kind: 'strike', pose: id === 'aegis' ? 'ram' : 'guard', side: 1, hold: id === 'aegis' ? hold : 0 };
    return /^(attack_primary|attack|special_cleave|special)$/.test(name) || name === `attack_${pose}` ? { kind: 'strike', pose, side: 1, hold } : null;
  }
  const own = KAIJU_POSES[id] ?? [], coil = /^(attack_)?windup$/.test(name);
  const it = coil || /^(attack_primary|attack|special_cleave|special)$/.test(name) ? own[0] : own.find(([p]) => name === `attack_${p}`);
  return it ? { kind: coil ? 'windup' : 'strike', pose: it[0], side: it[1], hold: BEAMS.includes(it[0]) ? 0.65 : 0.1 } : null;
}

export const snapshot = (c: MeshyCharacter): Snap => new Map([...c.bones].map(([n, b]) => [n, { q: b.quaternion.clone(), p: b.position.clone() }]));
const carriage = (t: number, pivot: THREE.Object3D, ik: FootIKSolver | null): Carriage => ({
  t, x: pivot.position.x, y: pivot.position.y, z: pivot.position.z, yaw: pivot.rotation.y, sag: ik?.sag ?? 0, drop: ik?.maxDrop ?? 0, aloft: ik?.aloft ?? 0,
  stance: ik ? [ik.stance.Left.x, ik.stance.Left.y, ik.stance.Right.x, ik.stance.Right.y] : [0, 0, 0, 0],
});

/** As few keys as tell the same story: the named beats, then wherever the clip is furthest off. */
export function thin(char: MeshyCharacter, id: string, name: string, loop: boolean, all: Sample[], marks: [number, string][], stanceOf: (bone: string) => BoneKey, mostKeys = MOST_KEYS): { clip: AnimClip; off: number; where: string } {
  const q = new THREE.Quaternion(), rest = new Map(char.rest.map((r) => [r.bone, r.p]));
  const still = (n: string) => {
    const s = stanceOf(n);
    q.set(...s.rotQuat);
    const p = rest.get(char.bones.get(n)!)!.clone().add(new THREE.Vector3(...(s.posDelta ?? [0, 0, 0])));
    return all.every((x) => x.pose.get(n)!.q.angleTo(q) < 0.008 && x.pose.get(n)!.p.distanceTo(p) < 0.002 * char.spec.height);
  };
  const names = [...char.bones.keys()].filter((n) => !still(n));
  const near = (t: number) => all.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  const key = (s: Sample, t: number, label?: string): Keyframe => ({
    time: round(t, 3), ...(label ? { label } : {}), ...(s.jump ? { jump: round(s.jump, 4) } : {}), deformers: {},
    bones: Object.fromEntries(names.map((n) => {
      const v = s.pose.get(n)!, d = v.p.clone().sub(rest.get(char.bones.get(n)!)!);
      return [n, { rotQuat: quatOf(v.q), ...(d.lengthSq() > 1e-8 ? { posDelta: [round(d.x), round(d.y), round(d.z)] as [number, number, number] } : {}) }];
    })),
  });
  const end = round(all.at(-1)!.t, 3);
  const clip: AnimClip = { modelId: id, clipName: name, duration: end, loop, fromGame: true, keyframes: marks.map(([t, l]) => key(near(t), t, l)), deformDefinitions: [], transitionProfile: { ...structuredClone(PLAIN), flow: true } };
  for (;;) {
    const s = new ClipSampler(clip);
    let worst: Sample | null = null, off = TOLERANCE, most = 0, where = '';
    for (const x of all) {
      const taken = clip.keyframes.some((k) => Math.abs(k.time - x.t) < APART) || (loop && end - x.t < APART);
      for (const n of names) {
        const e = s.rotation(n, x.t, q).angleTo(x.pose.get(n)!.q);
        if (e > most) (most = e), (where = `${n} at ${x.t.toFixed(2)}`);
        if (e > off && !taken) (off = e), (worst = x);
      }
      // Two hundredths of a leg in the air weigh as much as the tolerance for a turn.
      const h = 3 * Math.abs(s.jump(x.t) - (x.jump ?? 0));
      if (h > off && !taken) (off = h), (worst = x);
    }
    if (!worst || clip.keyframes.length >= mostKeys) return { clip, off: +THREE.MathUtils.radToDeg(most).toFixed(1), where };
    clip.keyframes.push(key(worst, worst.t));
    clip.keyframes.sort((a, b) => a.time - b.time);
  }
}

/** The carriage at a time of the clip, which may have been stretched since: beat for beat. */
export function carriageAt(b: Built, c: AnimClip, t: number): Carriage {
  const beats = (x: AnimClip) => [0, windOf(x), contactOf(x), x.duration];
  if (!c.loop && !b.clip.loop) {
    const now = beats(c), was = beats(b.clip), i = t < now[1] ? 0 : t < now[2] ? 1 : 2;
    t = THREE.MathUtils.mapLinear(Math.min(t, c.duration), now[i], Math.max(now[i] + 1e-4, now[i + 1]), was[i], was[i + 1]);
  } else t = (t / c.duration) * b.clip.duration;
  return b.carriage.reduce((a, x) => (Math.abs(x.t - t) < Math.abs(a.t - t) ? x : a));
}
