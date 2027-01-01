// How a Kaiju attacks: it coils, slowly and all through its body, holds there trembling, snaps, hangs at the
// end of the blow and heaves back into its stance. Everything is laid over the finished pose, bone by bone,
// and the feet stay on their marks: the body never travels and never tips as one piece.
import * as THREE from 'three';
import { aimBone, rotateWorld } from '../skeletal';

export type Pose = 'cleave' | 'cross' | 'rear' | 'tail' | 'crouch' | 'stomp' | 'lance' | 'surge' | 'breath' | 'whip' | 'chest';
type Pair = readonly [coil: number, strike: number];
interface Shape {
  /** Degrees. Twist towards (+) or away from the attacking side; lean of the trunk, neck and head, + = down. */
  yaw?: Pair; pitch?: Pair; neck?: Pair; head?: Pair;
  /** Four legs only: the forebody goes up on the hind legs (+), or down (-); the haunches swing. */
  rear?: Pair; hips?: Pair;
  /** Sinks into its knees, as a share of its height. */
  sag?: Pair;
  tail?: Pair; wings?: Pair;
  /** Which arms swing; `spread`: thrown wide and back instead. */
  arms?: 'one' | 'both' | 'spread';
  jaw: Pair;
  /** What lights up, in the order it does, and whether one after the other. */
  hot: string[]; cascade?: boolean;
  /** Where the blow leaves the body. */
  from: 'hand' | 'mouth' | 'chest' | 'back' | 'paws' | 'tail';
}
const SHAPES: Record<Pose, Shape> = {
  cleave: { yaw: [32, -22], pitch: [-15, 10], neck: [-8, 8], head: [-4, 6], sag: [0.02, 0.035], arms: 'one', jaw: [0.7, 1], hot: ['Arm', 'ForeArm', 'Hand'], from: 'hand' },
  cross: { yaw: [10, -8], pitch: [-16, 10], neck: [-12, 8], head: [-8, 6], sag: [0.02, 0.04], arms: 'both', jaw: [1, 1], hot: ['LeftForeArm', 'LeftHand', 'RightForeArm', 'RightHand'], from: 'hand' },
  whip: { yaw: [35, -25], pitch: [-12, 10], neck: [-6, 8], sag: [0.02, 0.03], arms: 'one', jaw: [0.5, 0.8], hot: ['Arm', 'ForeArm', 'Hand'], from: 'hand' },
  breath: { yaw: [14, -10], pitch: [-17, 10], neck: [-24, 16], head: [-16, 10], sag: [0.02, 0.03], arms: 'spread', jaw: [0.5, 1], hot: ['Hips', 'Spine', 'Spine2', 'Neck', 'Head'], cascade: true, from: 'mouth' },
  chest: { yaw: [8, -4], pitch: [12, -15], neck: [10, -20], head: [8, -14], sag: [0.04, 0.02], arms: 'spread', jaw: [0.4, 1], hot: ['Spine', 'Spine2', 'Spine2'], from: 'chest' },
  rear: { rear: [29, -5], yaw: [6, -4], neck: [24, 6], head: [14, -6], tail: [-10, 8], jaw: [1, 0.8], hot: ['LeftForeLeg', 'RightForeLeg', 'LeftForeFoot', 'RightForeFoot'], from: 'paws' },
  stomp: { rear: [24, -5], yaw: [8, -4], neck: [16, 8], head: [8, 0], jaw: [0.8, 0.8], hot: ['LeftForeLeg', 'RightForeLeg', 'LeftForeFoot', 'RightForeFoot'], from: 'paws' },
  crouch: { rear: [-7, 5], sag: [0.045, 0.02], neck: [14, 2], head: [8, 4], tail: [10, -8], jaw: [0.2, 0.35], hot: ['Tail', 'Spine', 'Spine2', 'Neck'], from: 'back' },
  tail: { hips: [-20, 15], yaw: [30, -26], neck: [-6, 8], sag: [0.04, 0.05], tail: [-34, 46], jaw: [0.6, 0.9], hot: ['Tail1', 'Tail2', 'Tail3', 'Tail4'], from: 'tail' },
  lance: { rear: [26, 6], neck: [-6, 26], head: [-14, 16], wings: [58, -30], tail: [-14, 10], jaw: [0.6, 1], hot: ['Tail1', 'Tail', 'Spine', 'Spine2', 'Neck'], cascade: true, from: 'mouth' },
  surge: { rear: [-8, 3], sag: [0.07, 0.03], yaw: [22, -18], neck: [10, -4], head: [-16, 12], jaw: [0.4, 1], hot: ['Tail', 'Spine2', 'Neck', 'Head'], cascade: true, from: 'mouth' },
};

/** What the rest of the code calls a joint, and what riggers call it, whatever they put in front. */
const NAMES: Record<string, RegExp> = {
  Hips: /(^|[:_.])(hips?|pelvis)$/i, Spine: /(^|[:_.])spine_?0?1?$/i, Spine1: /(^|[:_.])spine_?0?2$/i, Spine2: /(^|[:_.])(chest|upper_?chest|spine_?0?3)$/i,
  Neck: /(^|[:_.])neck_?0?1?$/i, Head: /(^|[:_.])head$/i, Jaw: /jaw|mandible/i, Tail: /(^|[:_.])tail_?0?1?$/i,
  ...Object.fromEntries((['Left', 'Right'] as const).flatMap((s) => {
    const end = `(?:[_. ]?${s[0]})$`, start = `(?:${s}|${s[0]}_)`;
    const or = (...n: string[]) => new RegExp(`(?:${start}[_. ]?(?:${n.join('|')})$)|(?:(?:${n.join('|')})${end})`, 'i');
    return [[`${s}Shoulder`, or('shoulder', 'clavicle')], [`${s}Arm`, or('arm', 'upper_?arm')], [`${s}ForeArm`, or('fore_?arm', 'lower_?arm')], [`${s}Hand`, or('hand')], [`${s}Wing`, or('wing')]];
  })),
};
const D = THREE.MathUtils.DEG2RAD, mix = THREE.MathUtils.lerp;
const slow = (x: number) => 1 - (1 - Math.min(1, x)) ** 3;
const smooth = (x: number) => THREE.MathUtils.smoothstep(x, 0, 1);
const UP = new THREE.Vector3(0, 1, 0), RIGHT = new THREE.Vector3(1, 0, 0), FRONT = new THREE.Vector3(0, 0, 1);
const _r = new THREE.Vector3(), _f = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3();
/** How long the end of the blow is held, and how long it takes to come back from it. */
const OVER = 0.1, SETTLE = 0.62;
export const HOTSPOTS = 5;

export class KaijuAttackRig {
  private bones = new Map<string, THREE.Object3D>();
  readonly arms: boolean;
  pose: Pose | null = null;
  stage: 'idle' | 'coil' | 'held' | 'snap' | 'over' | 'settle' = 'idle';
  private side = -1;
  private t = 0;
  private dur = 1;
  private hold = OVER;
  private clock = 0;
  private aim: THREE.Vector3 | null = null;
  /** How much of the pose is on, and how far from coil (0) to strike (1) it has gone. */
  k = 0;
  m = 0;
  /** The planning phase: what it is about to use, how brightly that glows, and whom it glares at. */
  next: { pose: Pose; side: number } | null = null;
  private menace = 0;
  private menaceTo = 0;
  /** The forelegs come down. */
  onSlam: () => void = () => undefined;

  /** `spots`, `light`: world place and reach of each lit joint, and how bright; the hide's shader reads them. */
  constructor(known: Map<string, THREE.Bone>, root: THREE.Object3D, private quad: boolean, private height: () => number, readonly spots: THREE.Vector4[], readonly light: Float32Array) {
    for (const [n, b] of known) this.bones.set(n, b);
    const all: THREE.Object3D[] = [];
    root.traverse((o) => (o as THREE.Bone).isBone && all.push(o));
    for (const [n, like] of Object.entries(NAMES)) if (!this.bones.has(n)) {
      const b = all.find((o) => like.test(o.name));
      if (b) this.bones.set(n, b);
    }
    this.arms = ['Left', 'Right'].every((s) => this.bones.has(`${s}Arm`) && this.bones.has(`${s}ForeArm`));
  }

  /** `side`: +1 its left, -1 its right. */
  coil(pose: Pose, seconds: number, side: number, aim: THREE.Vector3) {
    Object.assign(this, { pose, side, stage: 'coil', t: 0, dur: seconds, aim: aim.clone() });
  }
  /** Let go. `hold`: how long it stays at full stretch (a beam is held for as long as it burns). */
  snap(hold = OVER) {
    if (!this.pose) return;
    Object.assign(this, { stage: 'snap', t: 0, dur: 0.17, hold: Math.max(OVER, hold) });
  }
  /** Knocked out of it. */
  stop() {
    if (this.stage !== 'idle' && this.stage !== 'settle') Object.assign(this, { stage: 'settle', t: 0, dur: 0.22 });
  }
  clear() {
    this.stage = 'idle';
    this.pose = null;
    this.k = this.m = 0;
  }
  menacing(on: number) {
    this.menaceTo = on;
  }
  get active() {
    return this.stage !== 'idle';
  }
  /** Of the pose in play. */
  private at(p: Pair | undefined) {
    return p ? this.k * mix(p[0], p[1], this.m) : 0;
  }
  /** Length of the stage it is in. */
  get beat() {
    return this.dur;
  }
  private get shape() {
    return this.pose ? SHAPES[this.pose] : null;
  }
  /** For the trunk's own limits: radians of lean asked for. */
  get lean() {
    return this.at(this.shape?.pitch) * D;
  }
  get sag() {
    return Math.max(0, this.at(this.shape?.sag));
  }
  get jaw() {
    return this.at(this.shape?.jaw);
  }
  /** How far the forelegs have left the ground: 1 = they hang from the shoulders. */
  get aloft() {
    return this.shape?.rear && this.shape.rear[0] > 10 ? this.k * (1 - smooth(this.m * (this.pose === 'lance' ? 0.9 : 1.2))) : 0;
  }

  update(dt: number) {
    this.clock += dt;
    this.menace += (this.menaceTo - this.menace) * Math.min(1, dt * 6);
    if (this.stage === 'idle') return;
    this.t += dt;
    const u = Math.min(1, this.t / this.dur);
    if (this.stage === 'coil' || this.stage === 'held') {
      this.k = slow(u);
      this.m = 0;
      if (u >= 1) this.stage = 'held';
    } else if (this.stage === 'snap') {
      this.k = Math.min(1, this.k + dt * 8);
      const was = this.m;
      this.m = u * u * (3 - 2 * u);
      if (was < 0.8 && this.m >= 0.8 && this.shape?.from === 'paws') this.onSlam();
      if (u >= 1) Object.assign(this, { stage: 'over', t: 0, dur: this.hold });
    } else if (this.stage === 'over') {
      // Past the mark, and back onto it.
      this.m = 1 + 0.12 * Math.exp(-this.t * 9) * Math.sin(this.t * 26);
      if (u >= 1) Object.assign(this, { stage: 'settle', t: 0, dur: SETTLE });
    } else {
      this.k = u >= 1 ? 0 : (1 - smooth(u)) * (1 - 0.1 * Math.sin(u * Math.PI * 3));
      if (u >= 1) this.clear();
    }
  }

  /** Over the finished pose, before the feet are put back. `frame`: which way the body faces. */
  apply(frame: THREE.Quaternion, prey: THREE.Vector3 | null) {
    const b = (n: string) => this.bones.get(n), right = _r.copy(RIGHT).applyQuaternion(frame), front = _f.copy(FRONT).applyQuaternion(frame);
    const turn = (n: string, axis: THREE.Vector3, deg: number) => {
      const o = b(n);
      if (o && deg) rotateWorld(o, axis, deg * D);
    };
    // Before anything flies it already looms over the one it means to hit.
    const calm = this.menace * (1 - this.k), chest = b('Spine2');
    if (calm > 0.01 && prey && chest) {
      const to = _a.copy(prey).sub(chest.getWorldPosition(_b)).setY(0).normalize();
      const off = Math.atan2(to.x, to.z) - Math.atan2(front.x, front.z), yaw = THREE.MathUtils.clamp(Math.atan2(Math.sin(off), Math.cos(off)) / D, -12, 12);
      // On four legs the shoulders carry the front feet: there it is the neck that comes round.
      for (const [n, k] of this.quad ? [['Neck', 1]] as const : [['Spine1', 0.25], ['Spine2', 0.25]] as const) turn(n, UP, calm * yaw * k);
      // The face is on it already: the body comes round under a head that stays where it was.
      turn('Head', UP, -calm * yaw * (this.quad ? 1 : 0.5));
      turn('Neck', right, calm * 6);
      turn('Head', right, calm * 5);
    }
    const S = this.shape;
    if (!S || this.k <= 0) return this.glow();
    const s = this.side, tense = this.stage === 'held' || (this.stage === 'coil' && this.t > 0.7 * this.dur) ? Math.sin(this.clock * 74) * 0.7 + Math.sin(this.clock * 51) * 0.5 : 0;
    // A body with no arms to swing puts all of it into the twist and the shoulders.
    const more = S.arms && !this.arms ? 1.4 : 1;
    turn('Hips', UP, s * this.at(S.hips));
    if (this.quad) turn('Hips', right, -this.at(S.rear) + 0.25 * tense);
    const yaw = s * this.at(S.yaw) * more + 0.5 * tense, spine = ['Spine', 'Spine1', 'Spine2'].filter((n) => b(n));
    for (const n of spine) turn(n, UP, yaw / spine.length);
    // The head stays on its prey while the shoulders wind up under it.
    turn('Neck', UP, -0.45 * yaw);
    turn('Head', UP, -0.35 * yaw);
    turn('Neck', right, this.at(S.neck) * more + 0.6 * tense);
    turn('Head', right, this.at(S.head));
    turn('Jaw', right, 24 * this.at(S.jaw));
    if (S.tail) for (let i = 0; i < 5; i++) turn(i ? `Tail${i}` : 'Tail', S.hips ? UP : right, (S.hips ? s : 1) * this.at(S.tail) * (0.5 + 0.2 * i));
    if (S.wings) for (const [n, w] of [['Left', 1], ['Right', -1]] as const) for (let i = 0; i < 3; i++) turn(`${n}Wing${i || ''}`, front, w * (this.at(S.wings) * (i ? 0.45 : 1) + (1 - this.m) * this.k * 14 * Math.sin(this.clock * 21 - i * 0.7)));
    if (S.arms && this.arms) for (const [n, w] of [['Left', 1], ['Right', -1]] as const) {
      const own = S.arms !== 'one' || w === s, arm = b(`${n}Arm`)!, fore = b(`${n}ForeArm`)!, hand = b(`${n}Hand`);
      turn(`${n}Shoulder`, front, own ? w * 12 * this.k * (1 - this.m) : 0);
      const go = (v: THREE.Vector3, x: number, y: number, z: number) => v.set(w * x, y, z).normalize().applyQuaternion(frame);
      if (S.arms === 'spread') {
        aimBone(arm, fore, go(_a, 0.85, mix(-0.35, -0.1, this.m), -0.45), 0.7 * this.k);
        if (hand) aimBone(fore, hand, go(_a, 0.6, 0.2, mix(0.3, -0.2, this.m)), 0.6 * this.k);
        continue;
      }
      if (!own) {
        // The other one goes the opposite way, for balance.
        aimBone(arm, fore, go(_a, 0.6, -0.5, mix(0.5, -0.5, this.m)), 0.5 * this.k);
        continue;
      }
      // Up, out and behind; over the top; down across its own front at the prey.
      const over = Math.sin(Math.PI * Math.min(1, Math.max(0, this.m)));
      go(_a, 0.62, 0.8, -0.5).lerp(this.reach(arm, w, frame, _b), this.m).addScaledVector(UP, 0.7 * over).normalize();
      aimBone(arm, fore, _a, 0.92 * this.k);
      if (hand) {
        go(_a, 0.35, 0.95, -0.1).lerp(this.reach(fore, w, frame, _b), this.m).addScaledVector(UP, 0.35 * over).normalize();
        aimBone(fore, hand, _a, 0.92 * this.k);
      }
    }
    this.glow();
  }
  /** From a joint towards the prey and past it, across the body. */
  private reach(from: THREE.Object3D, w: number, frame: THREE.Quaternion, out: THREE.Vector3) {
    if (this.aim) out.copy(this.aim).sub(from.getWorldPosition(new THREE.Vector3())).normalize();
    else out.copy(FRONT).applyQuaternion(frame);
    return out.addScaledVector(new THREE.Vector3(-w * 0.45, -0.25, 0).applyQuaternion(frame), 1).normalize();
  }

  private named(n: string, side: number) {
    return this.bones.get(n) ?? this.bones.get(`${side > 0 ? 'Left' : 'Right'}${n}`);
  }
  /** A joint, or the hide over it where what glows sits on the back. */
  private point(n: string, S: Shape, side: number, out: THREE.Vector3) {
    const o = this.named(n, side);
    if (!o) return null;
    o.getWorldPosition(out);
    if (S.cascade || S.from === 'back') out.y += n === 'Head' ? 0 : (this.quad ? 0.13 : 0.03) * this.height();
    return out;
  }
  private glow() {
    const plan = this.pose ? { pose: this.pose, side: this.side } : this.next, S = plan && SHAPES[plan.pose];
    // Slow and ominous while they plan; up to white through the coil; out with the blow.
    const idle = this.menace * (0.42 + 0.26 * Math.sin(this.clock * 9));
    const drawn = this.stage === 'coil' || this.stage === 'held' ? 0.4 + 1.1 * this.k + 0.25 * Math.sin(this.clock * 40) * this.k : this.stage === 'snap' || this.stage === 'over' ? 1.6 : this.stage === 'settle' ? 1.2 * this.k : idle;
    for (let i = 0; i < HOTSPOTS; i++) {
      const n = S?.hot[i], at = n && S && this.point(n, S, plan!.side, _a);
      this.light[i] = 0;
      if (!at) continue;
      this.spots[i].set(at.x, at.y, at.z, (S!.cascade ? 0.15 : 0.13) * this.height());
      const wave = !S!.cascade ? 1 : this.pose ? (this.stage === 'coil' ? smooth(this.k * 1.5 - (0.5 * i) / S!.hot.length) : 1) : 0.45 + 0.55 * Math.max(0, Math.sin(this.clock * 7 - i * 1.1));
      this.light[i] = drawn * wave;
    }
  }

  /** Where the blow leaves the body. */
  muzzle(out = new THREE.Vector3()): THREE.Vector3 {
    const S = this.shape ?? SHAPES[this.next?.pose ?? 'chest'], H = this.height();
    const o = (n: string) => this.named(n, this.side)?.getWorldPosition(new THREE.Vector3());
    const mid = o('Spine2') ?? o('Spine') ?? new THREE.Vector3();
    if (S.from === 'hand') return out.copy(o('Hand') ?? o('ForeArm') ?? mid);
    if (S.from === 'back') return out.copy(mid).lerp(o('Tail') ?? mid, 0.4).setY(mid.y + 0.24 * H);
    if (S.from === 'tail') return out.copy(o('Tail4') ?? o('Tail') ?? mid);
    if (S.from === 'paws') return out.copy(o('LeftForeFoot') ?? mid).lerp(o('RightForeFoot') ?? mid, 0.5).setY(0.1);
    const to = _b.copy(this.aim ?? mid).sub(mid).normalize();
    if (S.from === 'chest') return out.copy(mid).addScaledVector(to, 0.13 * H);
    return out.copy(o('Head') ?? mid).addScaledVector(to, 0.09 * H);
  }
}
