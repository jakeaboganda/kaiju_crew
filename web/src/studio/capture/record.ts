import * as THREE from 'three';
import type { AnimClip, BoneKey } from '../../tv/animation/Clip';
import type { MeshyCharacter } from '../../tv/skeletal';
import { snapshot, thin, type Sample } from '../builtin';
import { jumpOf, median, type Act, type Neutral, type Retargeter } from './retarget';
import { P } from './tracker';

// ---------------------------------------------------------------------------------------------
// What was acted → a clip: smoothed both ways in time (so nothing lags), cut to where something
// happens, its wind-up and blow found, and thinned to keys.
// ---------------------------------------------------------------------------------------------

const RATE = 30;
/** Evenly spaced and smoothed. Points that were out of sight are carried over from when they were last seen. */
export function smooth(shaky: Act[], sigma = 0.06, deep = 0.11): Act[] {
  const raw = shaky.map((a, i) => median(shaky.slice(Math.max(0, i - 1), i + 2), a));
  const t0 = raw[0].t, n = Math.floor((raw.at(-1)!.t - t0) * RATE) + 1, out: Act[] = [];
  for (let i = 0; i < n; i++) {
    const t = t0 + i / RATE, near = raw.filter((a) => Math.abs(a.t - t) < 3 * deep), bell = (s: number) => (a: Act) => Math.exp(-((a.t - t) ** 2) / (2 * s * s)) + 1e-9, by = bell(sigma), quick = bell(0.035), slow = bell(deep);
    const around = near.length ? near : [raw.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a))];
    const mean = (of: (a: Act) => number, w: (a: Act) => number = by) => around.reduce((s, a) => s + of(a) * w(a), 0) / around.reduce((s, a) => s + w(a), 0);
    out.push({
      t: i / RATE, seen: raw[0].at.map((_, j) => mean((a) => a.seen[j])), rise: mean((a) => a.rise, quick), feet: mean((a) => a.feet, quick),
      at: raw[0].at.map((_, j) => {
        const w = (f: (a: Act) => number) => (a: Act) => f(a) * (0.05 + a.seen[j]), p = new THREE.Vector3(mean((a) => a.at[j].x, w(by)), mean((a) => a.at[j].y, w(by)), mean((a) => a.at[j].z, w(slow)));
        // Hardly seen: it goes there, but slowly.
        const k = THREE.MathUtils.smoothstep(mean((a) => a.seen[j], slow), 0.05, 0.45);
        return i ? out[i - 1].at[j].clone().lerp(p, Math.max(0.05, k)) : p;
      }),
    });
  }
  return out;
}
const MOVERS = [P.wristL, P.wristR, P.elbowL, P.elbowR, P.nose, P.shoulderL, P.shoulderR];
/** How fast the fastest part moves (m/s). */
const speeds = (acts: Act[]) => acts.map((a, i) => {
  const b = acts[Math.max(0, i - 1)], c = acts[Math.min(acts.length - 1, i + 1)], dt = Math.max(1e-3, c.t - b.t);
  return Math.max(Math.abs(c.rise - b.rise) / dt, ...MOVERS.map((j) => c.at[j].distanceTo(b.at[j]) / dt));
});

export interface Beats { from: number; to: number; wind?: number; hit?: number }
/** Where it starts and ends, and for a blow: wound up, and landed. Indices. */
export function beats(acts: Act[], n: Neutral, kind: 'loop' | 'blow' | 'move'): Beats {
  const end = acts.length - 1, v = speeds(acts), pad = (s: number) => Math.round(s * RATE);
  if (kind === 'loop') return { from: 0, to: end };
  const top = Math.max(...v), on = Math.max(0.3, 0.2 * top);
  const from = Math.max(0, v.findIndex((x) => x > on) - pad(0.15));
  let to = end;
  while (to > from && v[to] <= on) to--;
  to = Math.min(end, to + pad(0.3));
  // Nothing much moved: keep it all.
  if (to - from < pad(0.4)) return { from: 0, to: end, ...(kind === 'blow' ? { wind: Math.round(end * 0.4), hit: Math.round(end * 0.55) } : {}) };
  if (kind === 'move') return { from, to };
  const up = acts.map(jumpOf), high = up.indexOf(Math.max(...up));
  let wind: number, hit: number;
  if (up[high] > 0.08 * n.leg) {
    // A leap: wound up at the top, and the blow is the landing.
    wind = high;
    hit = up.findIndex((x, i) => i > high && x < 0.1 * up[high]);
    if (hit < 0) hit = to;
  } else {
    // A swing lands just after it is fastest, and is wound up where it last stood still before that.
    const fast = v.indexOf(top);
    hit = fast;
    while (hit < to && v[hit + 1] < v[hit] && v[hit] > 0.45 * top) hit++;
    wind = fast;
    while (wind > from && (v[wind - 1] < v[wind] || v[wind] > 0.5 * top)) wind--;
  }
  wind = THREE.MathUtils.clamp(wind, from + 2, to - 4);
  return { from, to, wind, hit: THREE.MathUtils.clamp(hit, wind + 2, to - 1) };
}

export function clipOf(raw: Act[], n: Neutral, who: Retargeter, char: MeshyCharacter, id: string, name: string, stanceOf: (b: string) => BoneKey, stand: () => void, jumps = 1): AnimClip | null {
  if (raw.length < 8 || raw.at(-1)!.t - raw[0].t < 0.5) return null;
  const acts = smooth(raw), loop = name.startsWith('idle'), kind = loop ? 'loop' : /^(attack|special|block|windup)/.test(name) ? 'blow' : 'move', b = beats(acts, n, kind);
  let all: Sample[] = acts.slice(b.from, b.to + 1).map((a, i) => {
    stand();
    const jump = who.apply(a, n, loop ? 0 : jumps);
    return { t: i / RATE, pose: snapshot(char), jump: jump > 0.004 ? jump : 0 };
  });
  if (loop) {
    // The last fifth runs into what came before the first picture that is kept, so that the lap closes.
    const lead = Math.round(all.length * 0.2), last = all.length - 1 - lead;
    for (let i = 0; i <= lead; i++) {
      const k = THREE.MathUtils.smoothstep(i / lead, 0, 1), to = all[last + i], from = all[i];
      for (const [x, v] of to.pose) v.q.slerp(from.pose.get(x)!.q, k), v.p.lerp(from.pose.get(x)!.p, k);
    }
    all = all.slice(lead).map((s, i) => ({ ...s, t: i / RATE }));
  }
  const T = (i: number) => (i - b.from) / RATE, marks: [number, string][] = [[0, 'Idle']];
  if (kind === 'blow') marks.push([T(b.wind!), 'Windup'], [T(b.hit!), 'Contact']);
  if (!loop) marks.push([all.at(-1)!.t, 'Recover']);
  const { clip } = thin(char, id, name, loop, all, marks, stanceOf, Math.min(90, 14 + Math.round(9 * all.at(-1)!.t)));
  delete clip.fromGame;
  return Object.assign(clip, { captured: true, freeHips: true });
}
