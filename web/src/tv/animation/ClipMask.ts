import * as THREE from 'three';

/**
 * Clip preprocessing for colossal bodies: a fighter stands on one planted stance and acts with its
 * torso, arms, head and tail. Run once per clip at load.
 */
const LEGS = ['Left', 'Right', 'LeftFore', 'RightFore'].flatMap((s) => ['UpLeg', 'Leg', 'Foot', 'ToeBase'].map((b) => s + b));
const TRUNK = ['Hips', 'Spine', 'Spine1', 'Spine2'];

/** How much of a clip's own leg / hip motion survives, relative to the shared stance. */
export const KEEP_IDLE = 0.08;
export const KEEP_ACTION = 0.18;

/** First-frame local pose of a clip: the stance every other clip's lower body is held to. */
export type Stance = Map<string, number[]>;

const short = (track: string) => track.replace(/^mixamorig:?/, '').replace(/\..*$/, '');
const find = (clip: THREE.AnimationClip, bone: string, prop: string) => clip.tracks.find((t) => short(t.name) === bone && t.name.endsWith(prop));

export function stanceOf(clip: THREE.AnimationClip): Stance {
  const out: Stance = new Map();
  for (const t of clip.tracks) out.set(`${short(t.name)}${t.name.slice(t.name.lastIndexOf('.'))}`, Array.from(t.values.slice(0, t.getValueSize())));
  return out;
}

const _a = new THREE.Quaternion();
const _b = new THREE.Quaternion();
const _c = new THREE.Quaternion();

function damp(track: THREE.KeyframeTrack | undefined, to: number[] | undefined, keep: number) {
  if (!track || !to) return;
  const v = track.values;
  const n = track.getValueSize();
  for (let k = 0; k < v.length; k += n) {
    if (n === 4) {
      _a.fromArray(to).slerp(_b.fromArray(v, k), keep).toArray(v, k);
    } else for (let c = 0; c < n; c++) v[k + c] = to[c] + (v[k + c] - to[c]) * keep;
  }
}

/**
 * Hold a clip's legs and hips to `stance`, keeping `keepWeight` of their own motion. The turn the
 * hips lose is handed to the spine, so the chest and arms still sweep exactly as animated. Hips
 * never travel horizontally.
 */
export function maskLowerBodyTracks(clip: THREE.AnimationClip, keepWeight: number, stance: Stance) {
  const hips = find(clip, 'Hips', '.quaternion');
  const spine = find(clip, 'Spine', '.quaternion');
  const was = hips ? { times: hips.times, values: hips.values.slice() } : null;
  for (const b of [...LEGS, 'Hips']) damp(find(clip, b, '.quaternion'), stance.get(`${b}.quaternion`), keepWeight);
  for (const b of LEGS) damp(find(clip, b, '.position'), stance.get(`${b}.position`), 0);
  const pos = find(clip, 'Hips', '.position');
  const p0 = stance.get('Hips.position');
  if (pos && p0) {
    for (let k = 0; k < pos.values.length; k += 3) {
      pos.values[k] = p0[0];
      pos.values[k + 1] = p0[1] + (pos.values[k + 1] - p0[1]) * keepWeight;
      pos.values[k + 2] = p0[2];
    }
  }
  if (hips && was && spine) {
    const before = new THREE.QuaternionKeyframeTrack('w', Array.from(was.times), Array.from(was.values));
    const at = (track: THREE.KeyframeTrack) => (track as any).createInterpolant(new (track.values.constructor as Float32ArrayConstructor)(4)) as THREE.Interpolant;
    const i0 = at(before), i1 = at(hips);
    for (let k = 0; k < spine.times.length; k++) {
      _a.fromArray(i0.evaluate(spine.times[k])).normalize();
      _b.fromArray(i1.evaluate(spine.times[k])).normalize().invert();
      _c.fromArray(spine.values, k * 4);
      _b.multiply(_a).multiply(_c).normalize().toArray(spine.values, k * 4);
    }
  }
}

/** Freeze a reaction clip's whole trunk at the stance: it only throws the arms, neck and head. */
export function maskTrunkTracks(clip: THREE.AnimationClip, stance: Stance) {
  for (const b of TRUNK) {
    damp(find(clip, b, '.quaternion'), stance.get(`${b}.quaternion`), 0);
    damp(find(clip, b, '.position'), stance.get(`${b}.position`), 0);
  }
}
