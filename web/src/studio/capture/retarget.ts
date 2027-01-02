import * as THREE from 'three';
import { aimBone, resetPose, type MeshyCharacter } from '../../tv/skeletal';
import { P, type Mark, type Seen } from './tracker';

// ---------------------------------------------------------------------------------------------
// A person's points → the joints of a two-legged model. Limbs point where the person's point; trunk
// and head turn as far from the model's own rest as the person has from standing straight. Tails and
// tentacles are left alone.
// ---------------------------------------------------------------------------------------------

/** The person standing straight, facing the camera: everything is measured from here. */
export interface Neutral {
  /** Takes the camera's tilt and the way they stand out of it. */
  turn: THREE.Quaternion;
  trunk: THREE.Quaternion;
  hips: THREE.Quaternion;
  head: THREE.Quaternion;
  /** Hips seen from either ankle, left and right, and the leg itself (m). */
  hipsAt: [THREE.Vector3, THREE.Vector3];
  leg: number;
  /** In the picture: heights of hips and ankles, and metres to a picture height. */
  hipY: number;
  ankleY: number;
  metres: number;
}
/** What is taken from one picture, in the body's own space (+Z ahead, +X its left). */
export interface Act {
  t: number;
  at: THREE.Vector3[];
  seen: number[];
  /** Hips and the lower ankle above where they stand (m). */
  rise: number;
  feet: number;
  /** Its depth can be trusted: two cameras saw it. */
  deep?: boolean;
}
const V = () => new THREE.Vector3();
const SEEN = 0.5;
/** Left and right of every point, for acting into a mirror. */
const SWAP = [0, 4, 5, 6, 1, 2, 3, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15, 18, 17, 20, 19, 22, 21, 24, 23, 26, 25, 28, 27, 30, 29, 32, 31];

export function mirrored(s: Seen): Seen {
  const flip = (m: Mark[]) => SWAP.map((i) => ({ ...m[i], x: -m[i].x }));
  return { t: s.t, body: flip(s.body), pic: flip(s.pic), deep: s.deep };
}
const mid = (a: THREE.Vector3[], i: number, j: number) => V().addVectors(a[i], a[j]).multiplyScalar(0.5);
/** A frame with x along `x` and y as near to `y` as that leaves. */
function frame(x: THREE.Vector3, y: THREE.Vector3) {
  const a = x.clone().normalize(), c = V().crossVectors(a, y).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(a, V().crossVectors(c, a), c));
}
const trunkOf = (a: THREE.Vector3[]) => frame(V().subVectors(a[P.shoulderL], a[P.shoulderR]), V().subVectors(mid(a, P.shoulderL, P.shoulderR), mid(a, P.hipL, P.hipR)));
const hipsOf = (a: THREE.Vector3[]) => {
  // Two points do not say how far the pelvis tips forward: it goes along with half of what the back does.
  const up = V().subVectors(mid(a, P.shoulderL, P.shoulderR), mid(a, P.hipL, P.hipR)).normalize().lerp(new THREE.Vector3(0, 1, 0), 0.5);
  return frame(V().subVectors(a[P.hipL], a[P.hipR]), up);
};
const headOf = (a: THREE.Vector3[]) => {
  const x = V().subVectors(a[P.earL], a[P.earR]), ahead = V().subVectors(a[P.nose], mid(a, P.earL, P.earR));
  return frame(x, V().crossVectors(ahead, x));
};
export const legSeen = (m: { seen: number }[]) => m[P.ankleL].seen > SEEN && m[P.ankleR].seen > SEEN;
/** Enough of someone to go by. */
export const bodySeen = (s: Seen) => [P.shoulderL, P.shoulderR, P.hipL, P.hipR].every((i) => s.body[i].seen > SEEN);

/** From a second or so of someone standing straight. */
export function neutralOf(all: Seen[]): Neutral | null {
  const use = all.filter(bodySeen);
  if (use.length < 5) return null;
  const mean = (of: (s: Seen) => Mark[]) => use[0].body.map((_, i) => use.reduce((v, s) => v.add(of(s)[i] as unknown as THREE.Vector3), V()).divideScalar(use.length));
  const raw = mean((s) => s.body), pic = mean((s) => s.pic), feet = use.filter((s) => legSeen(s.body)).length > use.length / 2;
  const up = V().subVectors(mid(raw, P.shoulderL, P.shoulderR), feet ? mid(raw, P.ankleL, P.ankleR) : mid(raw, P.hipL, P.hipR));
  const turn = frame(V().subVectors(raw[P.shoulderL], raw[P.shoulderR]), up).invert(), a = raw.map((v) => v.applyQuaternion(turn));
  const trunk = mid(a, P.shoulderL, P.shoulderR).distanceTo(mid(a, P.hipL, P.hipR)), inPic = mid(pic, P.shoulderL, P.shoulderR).distanceTo(mid(pic, P.hipL, P.hipR));
  const hips = mid(a, P.hipL, P.hipR), hipsAt: Neutral['hipsAt'] = [hips.clone().sub(a[P.ankleL]), hips.clone().sub(a[P.ankleR])];
  return {
    turn, trunk: trunkOf(a).invert(), hips: hipsOf(a).invert(), head: headOf(a).invert(), hipsAt, leg: feet ? (hipsAt[0].y + hipsAt[1].y) / 2 : 1.7 * trunk,
    hipY: mid(pic, P.hipL, P.hipR).y, ankleY: mid(pic, P.ankleL, P.ankleR).y, metres: trunk / Math.max(0.02, inPic),
  };
}
export function actOf(s: Seen, n: Neutral): Act {
  const y = (i: number, j: number) => (s.pic[i].y + s.pic[j].y) / 2;
  return {
    t: s.t, at: s.body.map((m) => new THREE.Vector3(m.x, m.y, m.z).applyQuaternion(n.turn)), seen: s.body.map((m) => m.seen), deep: s.deep,
    rise: (y(P.hipL, P.hipR) - n.hipY) * n.metres, feet: (Math.min(s.pic[P.ankleL].y, s.pic[P.ankleR].y) - n.ankleY) * n.metres,
  };
}
/** How sure it is of the feet, 0..1, without a step in between. */
const footing = (a: Act) => THREE.MathUtils.smoothstep(Math.min(a.seen[P.ankleL], a.seen[P.ankleR]), 0.45, 0.75);
/** Off the ground by how much (m). Nobody's hips get higher than standing straight without a jump; feet that can be seen have a say too. */
export function jumpOf(a: Act) {
  const up = THREE.MathUtils.smoothstep, sure = footing(a);
  return Math.max(0, a.rise) * up(a.rise, 0.035, 0.08) * (1 - sure * (1 - up(a.feet, 0, 0.05)));
}

const DRIVEN = /^(Hips|Spine\d?|Neck|Head|(Left|Right)(Shoulder|Arm|ForeArm|Hand|UpLeg|Leg|Foot))$/;
const LIMBS = (['Left', 'Right'] as const).flatMap((s) => {
  const p = (n: string) => P[`${n}${s[0]}` as keyof typeof P];
  return [
    { bone: `${s}Arm`, to: `${s}ForeArm`, a: p('shoulder'), b: p('elbow') },
    { bone: `${s}ForeArm`, to: `${s}Hand`, a: p('elbow'), b: p('wrist') },
    { bone: `${s}UpLeg`, to: `${s}Leg`, a: p('hip'), b: p('knee') },
    { bone: `${s}Leg`, to: `${s}Foot`, a: p('knee'), b: p('ankle') },
  ];
});
const MOST_HEAD = 1.1;

export class Retargeter {
  /** Each joint at rest, in the body's own space. */
  private bind = new Map<string, THREE.Quaternion>();
  private leg: number;

  /** `legs`: the model's leg (world units). */
  constructor(private char: MeshyCharacter, legs: number) {
    this.leg = legs;
    const keep = [...char.bones.values()].map((b) => ({ b, q: b.quaternion.clone(), p: b.position.clone(), s: b.scale.clone() }));
    resetPose(char);
    const inv = char.root.getWorldQuaternion(new THREE.Quaternion()).invert();
    for (const [n, b] of char.bones) this.bind.set(n, b.getWorldQuaternion(new THREE.Quaternion()).premultiply(inv));
    for (const k of keep) k.b.quaternion.copy(k.q), k.b.position.copy(k.p), k.b.scale.copy(k.s);
    char.root.updateMatrixWorld(true);
  }

  /** Put the body, standing in its stance, into the pose. `jumps`: how much of a jump it makes of theirs, 0 = none. Returns how far off the ground it is, in its own leg lengths. */
  apply(a: Act, n: Neutral, jumps: number): number {
    const { char } = this, root = char.root.getWorldQuaternion(new THREE.Quaternion()), inv = root.clone().invert(), bone = (x: string) => char.bones.get(x);
    for (const r of char.rest) for (const [x, b] of char.bones) if (b === r.bone && DRIVEN.test(x)) b.quaternion.copy(r.q);
    char.root.updateMatrixWorld(true);
    /** Turn a joint `by` from its rest, in the body's space. */
    const set = (x: string, by: THREE.Quaternion) => {
      const b = bone(x);
      if (!b) return;
      const parent = b.parent!.getWorldQuaternion(new THREE.Quaternion()).premultiply(inv);
      b.quaternion.copy(parent.invert().multiply(by).multiply(this.bind.get(x)!));
      b.updateWorldMatrix(false, true);
    };
    const hips = hipsOf(a.at).multiply(n.hips), trunk = trunkOf(a.at).multiply(n.trunk), head = headOf(a.at).multiply(n.head);
    const bent = trunk.angleTo(head);
    if (bent > MOST_HEAD) head.copy(trunk.clone().slerp(head, MOST_HEAD / bent));
    set('Hips', hips);
    const spine = ['Spine', 'Spine1', 'Spine2'].filter((x) => bone(x));
    spine.forEach((x, i) => set(x, hips.clone().slerp(trunk, (i + 1) / spine.length)));
    set('Neck', trunk.clone().slerp(head, 0.5));
    set('Head', head);
    for (const l of LIMBS) {
      const b = bone(l.bone), to = bone(l.to), d = V().subVectors(a.at[l.b], a.at[l.a]);
      if (b && to && d.lengthSq() > 1e-6) aimBone(b, to, d.applyQuaternion(root), 1), b.updateWorldMatrix(false, true);
    }
    for (const s of ['Left', 'Right'] as const) {
      const hand = bone(`${s}Hand`), L = s === 'Left';
      if (!hand) continue;
      const wrist = a.at[L ? P.wristL : P.wristR], fore = V().subVectors(wrist, a.at[L ? P.elbowL : P.elbowR]), palm = mid(a.at, L ? P.indexL : P.indexR, L ? P.pinkyL : P.pinkyR).sub(wrist);
      if (fore.lengthSq() < 1e-6 || palm.lengthSq() < 1e-6) continue;
      const q = new THREE.Quaternion().slerp(new THREE.Quaternion().setFromUnitVectors(fore.normalize(), palm.normalize()), 0.35);
      const parent = hand.parent!.getWorldQuaternion(new THREE.Quaternion());
      hand.quaternion.premultiply(parent.clone().premultiply(inv)).premultiply(q).premultiply(parent.premultiply(inv).invert());
    }
    // The hips against the feet: that needs no fixed camera and no steady distance.
    const off = jumpOf(a), down = V(), k = this.leg / n.leg;
    const sure = footing(a);
    if (sure > 0) {
      // From the foot they stand on: a raised one says nothing about the hips.
      const feet = [a.at[P.ankleL], a.at[P.ankleR]], low = Math.min(feet[0].y, feet[1].y), w = feet.map((f) => 1 - THREE.MathUtils.smoothstep(f.y - low, 0.04, 0.15));
      feet.forEach((f, i) => down.addScaledVector(mid(a.at, P.hipL, P.hipR).sub(f).sub(n.hipsAt[i]), w[i] / (w[0] + w[1])));
      down.set(down.x * 0.8, Math.min(0, down.y), down.z * 0.5).multiplyScalar(sure);
    }
    down.y += (1 - sure) * Math.min(0, a.rise);
    down.multiplyScalar(k * (1 - THREE.MathUtils.smoothstep(off, 0.02, 0.1)));
    const h = bone('Hips');
    if (h) {
      const at = h.getWorldPosition(V()).add(down.applyQuaternion(root));
      h.position.copy(h.parent!.worldToLocal(at));
      h.updateWorldMatrix(false, true);
    }
    return (jumps * off) / n.leg;
  }
}

/** The middle one of each point's last few places: a single wild picture leaves no trace. */
export function median(acts: Act[], of: Act): Act {
  const m = (f: (a: Act) => number) => acts.map(f).sort((x, y) => x - y)[acts.length >> 1];
  return { ...of, at: of.at.map((_, i) => new THREE.Vector3(m((a) => a.at[i].x), m((a) => a.at[i].y), m((a) => a.at[i].z))), rise: m((a) => a.rise), feet: m((a) => a.feet) };
}
/** From one picture to the next in as many steps as the screen has: `k` of the way there. */
export const towards = (from: Act, to: Act, k: number): Act => ({ ...to, at: to.at.map((v, i) => from.at[i].clone().lerp(v, k)), rise: from.rise + (to.rise - from.rise) * k, feet: from.feet + (to.feet - from.feet) * k });
/** What the points still shake by once they have been steadied (m/s): that much speed is not a movement. */
const SHAKE = 0.25;
/** Steadies the live picture: slow when the point is, quick when it is. Depth is the camera's weak side and gets the most of it. */
export class Steady {
  private last: Act[] = [];
  private was: Act | null = null;
  private v: THREE.Vector3[] = [];
  next(raw: Act): Act {
    if (this.was && raw.t - this.was.t > 0.5) this.was = null, (this.last = []);
    this.last = [...this.last, raw].slice(-3);
    const a = median(this.last, raw), p = this.was, dt = p ? a.t - p.t : 0;
    if (!p || dt <= 0) {
      this.v = a.at.map(V);
      return (this.was = a);
    }
    const mix = (hz: number) => 1 - Math.exp(-2 * Math.PI * hz * dt);
    const seen = a.seen.map((s, i) => p.seen[i] + (s - p.seen[i]) * mix(1));
    const at = a.at.map((x, i) => {
      this.v[i].lerp(V().subVectors(x, p.at[i]).divideScalar(dt), mix(1.5));
      // A point it is only guessing at follows slowly, and never jumps back in.
      const v = Math.max(0, Math.hypot(this.v[i].x, this.v[i].y, a.deep ? this.v[i].z : 0) - SHAKE), sure = 0.15 + 0.85 * THREE.MathUtils.smoothstep(seen[i], 0.2, 0.6);
      const xy = mix(Math.min(8, 0.7 + 3 * v) * sure), z = a.deep ? xy : mix(Math.min(5, 0.25 + 1.6 * v + 0.4 * Math.max(0, Math.abs(this.v[i].z) - 2 * SHAKE)) * sure);
      return new THREE.Vector3(p.at[i].x + (x.x - p.at[i].x) * xy, p.at[i].y + (x.y - p.at[i].y) * xy, p.at[i].z + (x.z - p.at[i].z) * z);
    });
    const k = mix(8);
    return (this.was = { t: a.t, at, seen, deep: a.deep, rise: p.rise + (a.rise - p.rise) * k, feet: p.feet + (a.feet - p.feet) * k });
  }
}
