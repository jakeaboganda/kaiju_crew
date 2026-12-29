// Footwork. Each fighter has a home mark; a clash carries both to the middle and back. An 80 m body
// never scurries: it takes one enormous footfall, rides its thrusters, or is shoved back on its heels.
import * as THREE from 'three';
import type { FootIKSolver, Leg } from './animation/FootIKSolver';

export type Ease = 'in' | 'out' | 'both';
const EASE: Record<Ease, (t: number) => number> = {
  in: (t) => t * t * t,
  out: (t) => 1 - (1 - t) ** 3,
  both: (t) => t * t * (3 - 2 * t),
};

export interface Move {
  ease?: Ease;
  /** Thruster hop: the feet leave the ground (height in units). */
  hop?: number;
  /** One footfall: `open` strides out over a planted foot, `close` brings the feet back together. */
  step?: 'open' | 'close';
  /** Scrapes back on its heels. */
  skid?: boolean;
}

/** How far one footfall carries the body, as a fraction of the leg. */
const REACH = 0.36;
interface Swing { leg: Leg; from: number; to: number; target: THREE.Vector2; up: boolean }

export class Mover {
  home = 0;
  private from = 0;
  private to = 0;
  private t = 1;
  private dur = 1;
  private o: Move = {};
  private swings: Swing[] = [];
  /** A foot came down (world position of the sole). */
  onStep: (foot: THREE.Vector3) => void = () => undefined;
  onLand: () => void = () => undefined;

  constructor(readonly group: THREE.Group, private ik: () => FootIKSolver | null) {}

  get moving() {
    return this.t < 1;
  }
  get hopping() {
    return this.moving && !!this.o.hop;
  }
  get skidding() {
    return this.moving && !!this.o.skid;
  }
  /** Walking: a foot is on its way to a new spot. */
  get stepping() {
    return this.moving && !!this.o.step;
  }
  get x() {
    return this.group.position.x;
  }
  get away() {
    return this.moving || Math.abs(this.x - this.home) > 0.05;
  }
  /** The ground one footfall covers (world units). */
  get reach() {
    return (this.ik()?.legs[0]?.length ?? 5) * REACH;
  }

  /** Stand on this mark, now. */
  place(x: number) {
    this.home = x;
    this.t = 1;
    this.swings = [];
    this.group.position.x = x;
    this.group.position.y = Math.min(0, this.group.position.y);
    this.ik()?.square();
  }

  go(x: number, seconds: number, o: Move = {}) {
    this.from = this.x;
    this.to = x;
    this.t = 0;
    this.dur = Math.max(0.05, seconds);
    this.o = o;
    this.swings = [];
    const ik = this.ik();
    if (!ik) return;
    // A step cut short goes down where it is.
    for (const leg of ik.legs) if (leg.step) {
      leg.step = null;
      leg.lift = 0;
    }
    if (o.step) this.plan(ik, o.step);
  }

  /** World +X in the feet's own ground space, per world unit. */
  private along(out = new THREE.Vector2()) {
    _v.set(1, 0, 0).applyQuaternion(_q.copy(this.group.quaternion).invert()).divideScalar(this.group.scale.x || 1);
    return out.set(_v.x, _v.z);
  }

  /** Decide which feet have to move, and when. */
  private plan(ik: FootIKSolver, how: 'open' | 'close') {
    const dir = this.along();
    const D = this.to - this.from;
    const unit = ik.legs[0].length / (this.group.scale.x || 1);
    // The leading foot (and on four legs the hind foot across from it) goes together.
    const front = ik.legs.filter((l) => l.fore === ik.legs[0].fore).sort((a, b) => (b.pin.x * dir.x + b.pin.z * dir.y - a.pin.x * dir.x - a.pin.z * dir.y) * Math.sign(D || 1));
    const lead = front[0]?.side;
    const inA = (l: Leg) => (l.side === lead) !== l.fore;
    const groups: Leg[][] = [ik.legs.filter(inA), ik.legs.filter((l) => !inA(l))];
    const want = (l: Leg, first: boolean) => {
      const left = new THREE.Vector2(l.off.x - dir.x * D, l.off.y - dir.y * D);
      if (how === 'close') return new THREE.Vector2();
      // A foot that stays put simply ends up behind the body.
      return first ? dir.clone().multiplyScalar(D) : left;
    };
    const active = groups.map((g, i) => g.map((leg) => ({ leg, to: want(leg, i === 0) })).filter(({ leg, to }) => Math.hypot(leg.off.x - dir.x * D - to.x, leg.off.y - dir.y * D - to.y) > 0.07 * unit)).filter((g) => g.length);
    const spans = active.length === 2 ? [[0.04, 0.5], [0.5, 0.96]] : [[0.08, 0.9]];
    active.forEach((g, i) => {
      const [a, b] = spans[i];
      // The body is still travelling when the foot lands: it lands that much ahead of its spot.
      const rest = D * (1 - EASE[this.o.ease ?? 'both'](b));
      for (const { leg, to } of g) this.swings.push({ leg, from: a, to: b, target: to.clone().addScaledVector(dir, rest), up: false });
    });
  }

  /** `dt` is zero while the picture is frozen, so nobody slides through an impact frame. */
  update(dt: number) {
    if (this.t >= 1 || dt <= 0) return;
    const was = this.x, before = this.t;
    this.t = Math.min(1, this.t + dt / this.dur);
    this.group.position.x = this.from + (this.to - this.from) * EASE[this.o.ease ?? 'both'](this.t);
    const ik = this.ik();
    if (this.o.hop) {
      this.group.position.y = this.t >= 1 ? 0 : this.o.hop * Math.sin(Math.PI * this.t);
      ik?.gather(1 - (1 - this.t) / Math.max(1e-3, 1 - before));
      if (this.t >= 1) this.onLand();
      return;
    }
    if (!ik) return;
    if (this.o.skid) {
      ik.gather(1 - (1 - this.t) / Math.max(1e-3, 1 - before));
      return;
    }
    const dir = this.along();
    ik.shift(dir.x * (this.x - was), dir.y * (this.x - was));
    for (const s of this.swings) {
      if (this.t < s.from) continue;
      if (!s.up) {
        s.up = true;
        ik.lift(s.leg, s.target);
      }
      if (s.leg.step && ik.swing(s.leg, (this.t - s.from) / (s.to - s.from))) this.onStep(ik.pinWorld(s.leg));
    }
  }
}

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
