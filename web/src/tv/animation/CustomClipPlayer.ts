import * as THREE from 'three';
import type { MeshyCharacter } from '../skeletal';
import { ClipSampler, Weight, type AnimClip, type DeformDefinition } from './Clip';
import { isUpright, type Posture } from './Posture';
import { adoptMorphs, installMorphs, setMorph } from './Deform';

// ---------------------------------------------------------------------------------------------
// Plays clips made in /studio over the procedural motion. A joint the clip does not key keeps doing
// what the rig does with it, and a state without a clip is the rig's alone.
// ---------------------------------------------------------------------------------------------

export type ClipState = 'idle' | 'windup' | 'attack' | 'flinch' | 'roar' | 'block';
/** File names that serve a state, the first there is wins. `attack_<move>` beats them for that move. */
const FILES: Record<ClipState, string[]> = {
  idle: ['idle', 'idle_breathe'],
  windup: ['windup', 'attack_windup'],
  attack: ['attack_primary', 'attack', 'special_cleave', 'special'],
  flinch: ['hit_flinch', 'flinch'],
  roar: ['roar'],
  block: ['block'],
};
type Library = Record<string, Record<string, AnimClip>>;

let library: Library = {};
const listeners = new Set<(model: string) => void>();
/** All clips there are. A server without any, or none at all, leaves the library empty. */
export async function loadLibrary() {
  try {
    const r = await fetch('/api/studio/animations');
    if (r.ok) library = ((await r.json()) as { models: Library }).models ?? {};
  } catch {
    library = {};
  }
}
/** One was saved or removed in the studio while the game runs. */
export async function refreshClip(model: string) {
  await loadLibrary();
  listeners.forEach((f) => f(model));
}
/** At the start of a game: nothing waits for it, bodies that are up already take their clips when it is in. */
let opened: Promise<void> | null = null;
/** A body takes its size from how it stands, so it waits for its posture; a second at most. */
export const postures = () => Promise.race([opened ?? Promise.resolve(), new Promise((r) => setTimeout(r, 1000))]);
export const POSTURE = 'posture';
export const postureOf = (model: string): Posture | null => {
  const p = library[model]?.[POSTURE]?.posture;
  return p && !isUpright(p) ? p : null;
};
export async function openLibrary() {
  await (opened = loadLibrary());
  for (const m of Object.keys(library)) listeners.forEach((f) => f(m));
}
/** The studio's working copy: heard at once, saved or not. */
export function putClip(c: AnimClip) {
  (library[c.modelId] ??= {})[c.clipName] = c;
  listeners.forEach((f) => f(c.modelId));
}
export const clipsOf = (model: string) => library[model] ?? {};

interface Playing {
  s: ClipSampler;
  t: number;
  weight: Weight;
  target: number;
  /** The rig sets the time (a held wind-up); otherwise it runs by itself. */
  held: boolean;
}

const _q = new THREE.Quaternion(), _v = new THREE.Vector3();

export class CustomClipPlayer {
  private samplers = new Map<string, ClipSampler>();
  private base: Playing | null = null;
  private over: Playing[] = [];
  private rest = new Map<string, THREE.Vector3>();
  private touched = new Set<string>();
  /** A cue or a freeze in the clip was passed. */
  onCue: (cue: string | null, hitstop: number) => void = () => undefined;
  private off: () => void;

  constructor(private char: MeshyCharacter, readonly model: string) {
    for (const r of char.rest) for (const [n, b] of char.bones) if (b === r.bone) this.rest.set(n, r.p);
    this.build();
    const again = (m: string) => m === this.model && this.build();
    listeners.add(again);
    this.off = () => listeners.delete(again);
  }
  dispose() {
    this.off();
    for (const n of this.touched) setMorph(this.char.skinned, n, 0);
  }

  private build() {
    const clips = clipsOf(this.model);
    this.samplers.clear();
    this.over = [];
    this.base = null;
    const defs = new Map<string, DeformDefinition>();
    for (const [name, c] of Object.entries(clips)) {
      if (name === POSTURE) continue;
      this.samplers.set(name, new ClipSampler(c));
      for (const d of c.deformDefinitions ?? []) defs.set(d.name, d);
    }
    const geo = this.char.skinned.geometry, stamp = JSON.stringify([...defs.values()]);
    // Mechs of one kind share their geometry: the first one up does the work for all.
    if (defs.size || geo.userData.kcMorphs?.length) if (geo.userData.kcStamp !== stamp) {
      installMorphs(this.char, [...defs.values()]);
      geo.userData.kcStamp = stamp;
    }
    adoptMorphs(this.char);
    const idle = this.find('idle');
    if (idle) (this.base = { s: idle, t: 0, weight: new Weight(), target: 1, held: false }), this.base.weight.set(1);
  }
  private find(state: ClipState, move?: string): ClipSampler | null {
    for (const n of [...(move ? [`${state}_${move}`] : []), ...FILES[state]]) {
      const s = this.samplers.get(n);
      if (s) return s;
    }
    return null;
  }
  get any() {
    return this.samplers.size > 0;
  }
  has(state: ClipState, move?: string) {
    return !!this.find(state, move);
  }
  /** Where a joint is (world). */
  joint(name: string) {
    return this.char.bones.get(name)?.getWorldPosition(new THREE.Vector3()) ?? null;
  }
  /** Is the authored idle wanted? Not while it kneels or dies. */
  set resting(on: boolean) {
    if (this.base) this.base.target = on ? 1 : 0;
  }
  /** Names of the clips in play and how much of each is on: for the checks. */
  playing() {
    return [this.base, ...this.over].filter((p): p is Playing => !!p && p.weight.w > 0.01).map((p) => ({ clip: p.s.clip.clipName, t: +p.t.toFixed(3), w: +p.weight.w.toFixed(3) }));
  }

  private start(s: ClipSampler, t: number, held: boolean) {
    for (const p of this.over) p.target = 0;
    // Going on from where it is, it stays the same layer. Starting over, a new one fades in on top.
    let p = this.over.find((x) => x.s === s && Math.abs(x.t - t) < 0.06);
    if (!p) this.over.push((p = { s, t, weight: new Weight(), target: 1, held }));
    Object.assign(p, { t, target: 1, held });
    if (this.over.length > 4) this.over.shift();
    return p;
  }
  /** Fire a clip once. */
  play(state: ClipState, move?: string, from = 0): boolean {
    const s = this.find(state, move);
    if (s) this.start(s, from, false);
    return !!s;
  }
  /** Wind up: `k` 0..1 of the way to the clip's deepest coil, held there for as long as the rig likes. */
  coil(k: number, move?: string): boolean {
    const own = this.find('windup', move), s = own ?? this.find('attack', move);
    if (!s) return false;
    const p = this.over.find((x) => x.s === s && x.held && x.target) ?? this.start(s, 0, true);
    p.t = (own ? s.clip.duration : s.wind) * THREE.MathUtils.clamp(k, 0, 1);
    return true;
  }
  /** Let go, so that the blow lands `seconds` from now. */
  release(seconds: number, move?: string): boolean {
    const s = this.find('attack', move);
    if (!s) return false;
    const p = this.start(s, s.wind, false);
    // Faster or slower to the blow, then at its own speed.
    this.rush = { p, rate: Math.max(0.05, s.contact - s.wind) / Math.max(0.03, seconds) };
    return true;
  }
  private rush: { p: Playing; rate: number } | null = null;
  stop(seconds?: number) {
    for (const p of this.over) p.target = 0;
    if (seconds !== undefined) this.quick = seconds;
  }
  private quick: number | null = null;
  clear() {
    this.over = [];
    this.rush = this.quick = null;
  }
  /** How far a clip whose hips were moved by hand is on. */
  get freeHips() {
    return this.share((c) => !!c.freeHips);
  }
  /** How far one acted in front of a camera is on. */
  get captured() {
    return this.share((c) => !!c.captured);
  }
  private share(is: (c: AnimClip) => boolean) {
    return Math.min(1, [this.base, ...this.over].reduce((a, p) => a + (p && is(p.s.clip) ? p.weight.w : 0), 0));
  }
  /** Leg lengths off the ground. */
  get jump() {
    return this.over.reduce((a, p) => a + (p.s.jump(p.t) - a) * p.weight.w, 0);
  }
  get active() {
    return this.over.some((p) => p.target > 0);
  }

  update(dt: number, dtIdle = dt) {
    if (this.base) (this.base.t += dtIdle), this.base.weight.to(this.base.target, 0.35, dt);
    for (const p of this.over) {
      const pr = p.s.profile, was = p.t;
      if (!p.held) {
        p.t += dt * (this.rush?.p === p && p.t < p.s.contact ? this.rush.rate : 1);
        if (p.target > 0) for (const k of p.s.passed(was, p.t)) this.onCue(k.vfxCue ?? null, k.hitstopAt ?? 0);
        // It starts to give way to what is underneath before it has quite run out.
        if (!p.s.clip.loop && p.t >= p.s.clip.duration + p.s.tail - 0.4 * pr.blendOutSec) p.target = 0;
      }
      p.weight.to(p.target, p.target ? pr.blendInSec : (this.quick ?? pr.blendOutSec), dt);
    }
    this.over = this.over.filter((p) => p.target > 0 || p.weight.w > 0);
    if (!this.over.length) this.quick = this.rush = null;
  }

  /** The authored idle, right after the rig's own: glances and flinches still go on top. */
  applyBase() {
    if (this.base) this.pose(this.base);
  }
  /** Everything else, last thing before the feet are put back on the floor. */
  applyOver() {
    for (const p of this.over) this.pose(p);
    if (!this.char.skinned.morphTargetInfluences) return;
    const sum = new Map<string, number>();
    for (const n of this.touched) sum.set(n, 0);
    for (const p of [this.base, ...this.over]) if (p) for (const n of p.s.deformers) {
      const w = p.weight.w, was = sum.get(n) ?? 0;
      sum.set(n, was + (p.s.weight(n, p.t) - was) * w);
    }
    for (const [n, w] of sum) this.touched.add(n), setMorph(this.char.skinned, n, w);
  }
  private pose(p: Playing) {
    const w = p.weight.w;
    if (w <= 0.001) return;
    for (const n of p.s.bones) {
      const b = this.char.bones.get(n);
      if (!b) continue;
      b.quaternion.slerp(p.s.rotation(n, p.t, _q), w);
      const d = p.s.offset(n, p.t, _v), r = this.rest.get(n);
      if (d && r) b.position.lerp(d.add(r), w);
    }
  }
}
