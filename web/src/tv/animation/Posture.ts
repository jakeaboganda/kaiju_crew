import * as THREE from 'three';
import { rotateWorld } from '../skeletal';

// ---------------------------------------------------------------------------------------------
// How a Kaiju carries itself, whatever it is doing: a tilt of the whole body that is laid over every
// move, the game's own and the studio's. Kept next to its clips, as `posture`.
// ---------------------------------------------------------------------------------------------

/** Degrees, + = forward and down (`tail`: + = up). `crouch`: share of the body's height. */
export interface Posture { lean: number; back: number; neck: number; head: number; tail: number; crouch: number }
export const UPRIGHT: Posture = { lean: 0, back: 0, neck: 0, head: 0, tail: 0, crouch: 0 };
export const isUpright = (p: Posture | null | undefined) => !p || Object.values(p).every((v) => !v);

const _x = new THREE.Vector3(), _q = new THREE.Quaternion(), _p = new THREE.Vector3();
/** What hangs from the trunk but is not tipped over with it: arms and legs keep their own heading. */
const LIMBS = ['LeftArm', 'RightArm', 'LeftUpLeg', 'RightUpLeg', 'LeftForeUpLeg', 'RightForeUpLeg'];

/** Over the finished pose, before the feet are put back on their marks. `facing`: which way the body looks. */
export function applyPosture(bone: (n: string) => THREE.Object3D | undefined, facing: THREE.Quaternion, p: Posture, height: number) {
  const right = _x.set(1, 0, 0).applyQuaternion(facing), D = THREE.MathUtils.DEG2RAD, hips = bone('Hips');
  if (!hips) return;
  hips.updateWorldMatrix(true, true);
  const limbs = LIMBS.map(bone).filter((b) => !!b).map((b) => ({ b: b!, q: b!.getWorldQuaternion(new THREE.Quaternion()) }));
  const turn = (names: string[], deg: number) => {
    const list = names.map(bone).filter((b) => !!b);
    if (deg) for (const b of list) rotateWorld(b!, right, (deg * D) / list.length);
  };
  turn(['Hips'], p.lean);
  turn(['Spine', 'Spine1', 'Spine2'], p.back);
  turn(['Neck'], p.neck);
  turn(['Head'], p.head);
  turn(['Tail', 'Tail1', 'Tail2', 'Tail3', 'Tail4'], p.tail);
  if (p.crouch) {
    hips.getWorldPosition(_p).y -= p.crouch * height;
    hips.position.copy(hips.parent!.worldToLocal(_p));
  }
  hips.updateWorldMatrix(false, true);
  for (const { b, q } of limbs) {
    b.quaternion.copy(b.parent!.getWorldQuaternion(_q).invert().multiply(q));
    b.updateWorldMatrix(false, true);
  }
}
