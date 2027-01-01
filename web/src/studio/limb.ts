import * as THREE from 'three';
import { chainOf } from '../tv/animation/Clip';
import { rotateWorld } from '../tv/skeletal';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _ax = new THREE.Vector3(), _q = new THREE.Quaternion();
const LEG = /Leg|Foot|Toe/;

/** The joints that bend when this one is pulled along, nearest first. None: it can only go with the whole body. */
export function limbOf(bones: Map<string, THREE.Object3D>, name: string): string[] {
  const names = new Map([...bones].map(([n, b]) => [b, n])), own = chainOf(name), out: string[] = [];
  for (let o = bones.get(name)?.parent; o && out.length < 6; o = o.parent) {
    const n = names.get(o);
    if (!n || n === 'Hips' || /Shoulder$/.test(n)) break;
    const c = chainOf(n);
    if (!(LEG.test(name) ? LEG.test(n) : c && (c === own || (own === 'neck' && c === 'spine')))) break;
    out.push(n);
  }
  // A hand or a foot is carried by two bones; the rest of the leg or arm is no part of it.
  return /Hand$|Foot$/.test(name) ? out.slice(0, 2) : out;
}

const turnTo = (b: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3, share = 1) => {
  _ax.crossVectors(from, to);
  const s = _ax.length();
  if (s > 1e-9) rotateWorld(b, _ax.divideScalar(s), share * Math.atan2(s, from.dot(to)));
};

/** Bend `chain` so that `end` comes to `goal` (world), or as near as it reaches. No bone is stretched. */
export function reach(chain: THREE.Object3D[], end: THREE.Object3D, goal: THREE.Vector3) {
  if (chain.length === 2) {
    const [mid, root] = chain, A = root.getWorldPosition(new THREE.Vector3()), B = mid.getWorldPosition(new THREE.Vector3()), C = end.getWorldPosition(new THREE.Vector3());
    const l1 = A.distanceTo(B), l2 = B.distanceTo(C), d = THREE.MathUtils.clamp(A.distanceTo(goal), Math.abs(l1 - l2) * 1.02 + 1e-4, (l1 + l2) * 0.995);
    _a.subVectors(A, B).normalize();
    _b.subVectors(C, B).normalize();
    const now = _a.angleTo(_b), want = Math.acos(THREE.MathUtils.clamp((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1, 1));
    _ax.crossVectors(_a, _b);
    // A limb stretched straight bends about its own side.
    if (_ax.lengthSq() < 1e-8) _ax.set(1, 0, 0).applyQuaternion(mid.getWorldQuaternion(_q));
    rotateWorld(mid, _ax.normalize().clone(), want - now);
    turnTo(root, end.getWorldPosition(_b).sub(A).normalize(), _c.subVectors(goal, A).normalize());
    return;
  }
  for (let i = 0; i < 24; i++) for (const b of chain) {
    b.getWorldPosition(_a);
    // Every joint gives a little, so that the whole length bends and not only its end.
    turnTo(b, end.getWorldPosition(_b).sub(_a).normalize(), _c.subVectors(goal, _a).normalize(), 0.35);
  }
}
