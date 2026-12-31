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
  /** Sideways and up: where the move ends (both default to where the body is, and to the ground). */
  z?: number;
  y?: number;
  /** The way there when it is not a straight line: where the body is at 0..1 of the move (its own units). */
  path?: (t: number, out: THREE.Vector3) => THREE.Vector3;
  /** Dropped, not flown: straight down, faster all the way, and into the ground. */
  plunge?: boolean;
  /** Lean into it this hard (1 = as in any jump). */
  bank?: number;
}

/** Bending the knees before a jump, and taking the weight after it (seconds). */
const CROUCH_S = 0.13, SETTLE_S = 0.6;
const smooth = (t: number) => t * t * (3 - 2 * t);
/** Down on the jets: most of the speed is burned off, enough is left to land like two thousand tons. */
const fall = (d: number) => 0.72 * smooth(d) + 0.28 * d * d;
/** What a body in a jetpack jump is doing right now. */
export interface Flight {
  /** 0 standing on its feet … 1 legs tucked. */
  air: number;
  /** Knees bent: before the leap, and under the landing. */
  squat: number;
  /** Lean into the push: ahead (x) and to its left (z), radians. */
  pitch: number;
  roll: number;
  /** The jets: how hard, and which way the exhaust is thrown (ahead, left) off straight down. */
  burn: number;
  back: number;
  side: number;
}
const REST: Flight = { air: 0, squat: 0, pitch: 0, roll: 0, burn: 0, back: 0, side: 0 };

/** How far one footfall carries the body, as a fraction of the leg. */
const REACH = 0.36;
/** How far off its own spot a planted foot may be left, in leg lengths: past this a stride is a split. */
const STRIDE = 0.2;
interface Swing { leg: Leg; from: number; to: number; target: THREE.Vector2; up: boolean }

export class Mover {
  home = 0;
  homeZ = 0;
  private from = new THREE.Vector3();
  private to = new THREE.Vector3();
  private t = 1;
  private dur = 1;
  private o: Move = {};
  private swings: Swing[] = [];
  /** A foot came down (world position of the sole). */
  onStep: (foot: THREE.Vector3) => void = () => undefined;
  onLand: () => void = () => undefined;
  /** The jets have taken its weight off the ground. */
  onLaunch: (seconds: number) => void = () => undefined;
  readonly flight: Flight = { ...REST };
  /** Share of a jump spent on the ground, winding up. */
  private crouch = 0;
  private settle = 0;
  /** How far down the last landing came (units). */
  private fell = 0;

  constructor(readonly group: THREE.Group, private ik: () => FootIKSolver | null) {}

  get moving() {
    return this.t < 1;
  }
  get hopping() {
    return this.moving && (!!this.o.hop || this.from.y > 0.05 || this.to.y > 0.05);
  }
  /** Off the ground, on the way somewhere or hanging on its jets. */
  get airborne() {
    return this.hopping || this.group.position.y > 0.05;
  }
  /** Down, and still taking the weight on its knees. */
  get settling() {
    return this.settle > 0;
  }
  get skidding() {
    return this.moving && !!this.o.skid;
  }
  /** The feet were carried along in the last frame drawn (a jump or a skid, its final frame included). */
  loose = false;
  /** Walking: a foot is on its way to a new spot. */
  get stepping() {
    return this.moving && !!this.o.step;
  }
  get x() {
    return this.group.position.x;
  }
  get z() {
    return this.group.position.z;
  }
  get away() {
    return this.moving || Math.hypot(this.x - this.home, this.z - this.homeZ) > 0.05;
  }
  /** The ground one footfall covers (world units). */
  get reach() {
    return (this.ik()?.legs[0]?.length ?? 5) * REACH;
  }

  /** The ground it stands on has turned by `a` about (x, z): it goes with it, feet and all, and so does its mark if that is where it lies. */
  carry(a: number, x: number, z: number, home: boolean) {
    const c = Math.cos(a), n = Math.sin(a), turn = (px: number, pz: number): [number, number] => [x + (px - x) * c + (pz - z) * n, z - (px - x) * n + (pz - z) * c];
    if (home) [this.home, this.homeZ] = turn(this.home, this.homeZ);
    if (this.moving) return;
    [this.group.position.x, this.group.position.z] = turn(this.x, this.z);
  }

  /** Stand on this mark, now. */
  place(x: number, z = 0) {
    this.home = x;
    this.homeZ = z;
    this.t = 1;
    this.settle = 0;
    Object.assign(this.flight, REST);
    this.swings = [];
    this.group.position.set(x, Math.min(0, this.group.position.y), z);
    this.ik()?.square();
  }

  go(x: number, seconds: number, o: Move = {}) {
    this.from.copy(this.group.position);
    this.to.set(x, o.y ?? 0, o.z ?? this.z);
    this.t = 0;
    this.dur = Math.max(0.05, seconds);
    this.o = o;
    this.fell = Math.max(this.from.y, o.hop ?? 0);
    this.settle = 0;
    // Already in the air: nothing to push off from.
    this.crouch = o.hop && this.from.y < 0.05 ? Math.min(0.25, CROUCH_S / this.dur) : 0;
    if (!o.hop && this.from.y < 0.05) Object.assign(this.flight, REST);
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

  /** Somewhere along the move. */
  private spot(e: number) {
    const at = this.group.position;
    if (this.o.path) {
      this.o.path(e, _w);
      at.x = _w.x;
      at.z = _w.z;
      return;
    }
    at.x = this.from.x + (this.to.x - this.from.x) * e;
    at.z = this.from.z + (this.to.z - this.from.z) * e;
  }
  /** Which way it is heading at `e`, along the ground, and how much ground the move covers. */
  private heading(e: number) {
    if (!this.o.path) return _v.copy(this.to).sub(this.from).setY(0);
    const a = this.o.path(Math.max(0, e - 0.04), _w).clone();
    return _v.copy(this.o.path(Math.min(1, e + 0.04), _w)).sub(a).setY(0).normalize().multiplyScalar(8);
  }

  /** The way it is going, in the feet's own ground space, per world unit. */
  private along(out = new THREE.Vector2()) {
    _v.copy(this.to).sub(this.from).setY(0);
    if (_v.lengthSq() < 1e-8) _v.set(1, 0, 0);
    _v.normalize().applyQuaternion(_q.copy(this.group.quaternion).invert()).divideScalar(this.group.scale.x || 1);
    return out.set(_v.x, _v.z);
  }

  /** Decide which feet have to move, and when. */
  private plan(ik: FootIKSolver, how: 'open' | 'close') {
    const dir = this.along();
    const D = Math.hypot(this.to.x - this.from.x, this.to.z - this.from.z);
    const unit = ik.legs[0].length / (this.group.scale.x || 1);
    // The leading foot (and on four legs the hind foot across from it) goes together.
    const front = ik.legs.filter((l) => l.fore === ik.legs[0].fore).sort((a, b) => (b.pin.x * dir.x + b.pin.z * dir.y - a.pin.x * dir.x - a.pin.z * dir.y) * Math.sign(D || 1));
    const lead = front[0]?.side;
    const inA = (l: Leg) => (l.side === lead) !== l.fore;
    const groups: Leg[][] = [ik.legs.filter(inA), ik.legs.filter((l) => !inA(l))];
    const want = (l: Leg, first: boolean) => {
      const left = new THREE.Vector2(l.off.x - dir.x * D, l.off.y - dir.y * D);
      if (how === 'close') return new THREE.Vector2();
      // The leading foot lands ahead of the body; the other stays put until its leg would be left behind.
      return first ? dir.clone().multiplyScalar(Math.min(D, STRIDE * unit)) : left.clampLength(0, STRIDE * unit);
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
    if (dt <= 0) return;
    this.loose = this.airborne || this.skidding;
    if (this.settle > 0) this.absorb(dt);
    if (this.t >= 1) return;
    const wx = this.x, wz = this.z, before = this.t;
    this.t = Math.min(1, this.t + dt / this.dur);
    if (this.hopping || (this.t >= 1 && (this.o.hop || this.from.y > 0.05 || this.to.y > 0.05))) return this.fly(before);
    const e = EASE[this.o.ease ?? 'both'](this.t);
    this.spot(e);
    const ik = this.ik();
    if (this.o.skid && this.o.bank) {
      // A dash along the ground: low, leaning into it, and thrown back on its heels to stop.
      this.heading(e).normalize().applyQuaternion(_q.setFromAxisAngle(_up, -this.group.rotation.y));
      const f = this.flight, push = this.t < 0.62 ? Math.sin((Math.PI * this.t) / 0.62) : -0.55 * Math.sin((Math.PI * (this.t - 0.62)) / 0.38);
      f.pitch = 0.3 * this.o.bank * push * _v.z;
      f.roll = -0.32 * this.o.bank * push * _v.x;
      f.squat = 0.5 * this.o.bank * Math.sin(Math.PI * Math.min(1, this.t * 1.1));
      f.burn = this.t < 0.6 ? 0.55 : 0.15;
      f.back = 1.4 * _v.z;
      f.side = 1.4 * _v.x;
      if (this.t >= 1) Object.assign(f, REST);
    }
    if (!ik) return;
    if (this.o.skid) {
      ik.gather(1 - (1 - this.t) / Math.max(1e-3, 1 - before));
      return;
    }
    const dir = this.along();
    const went = Math.hypot(this.x - wx, this.z - wz);
    ik.shift(dir.x * went, dir.y * went);
    for (const s of this.swings) {
      if (this.t < s.from) continue;
      if (!s.up) {
        s.up = true;
        ik.lift(s.leg, s.target);
      }
      if (s.leg.step && ik.swing(s.leg, (this.t - s.from) / (s.to - s.from))) this.onStep(ik.pinWorld(s.leg));
    }
  }

  /**
   * A jump on the jets: knees bend while they spool up, a hard burn straight off the ground, a lean into
   * the way it is going, and for a landing the same again in reverse. A move that ends in the air ends
   * hanging on the jets.
   */
  private fly(before: number) {
    const f = this.flight, at = this.group.position, p = this.crouch, down = this.to.y <= 0.05;
    this.ik()?.gather(1 - (1 - this.t) / Math.max(1e-3, 1 - before));
    if (this.o.plunge && this.t < 1) {
      this.spot(this.t);
      at.y = this.from.y * (1 - this.t * this.t);
      // Legs drawn up, then shot out for the ground.
      f.air = 1 - smooth(THREE.MathUtils.clamp((this.t - 0.7) / 0.25, 0, 1));
      f.burn = 0.35;
      f.pitch = f.roll = f.back = f.side = f.squat = 0;
      return;
    }
    if (this.t < p) {
      const k = this.t / p;
      f.squat = smooth(k);
      f.burn = 0.3 * k;
      f.back = f.side = 0;
      return;
    }
    if (before <= p && p > 0) this.onLaunch(this.dur * (1 - p));
    const u = p < 1 ? (this.t - p) / (1 - p) : 1;
    const e = EASE[this.o.ease ?? 'both'](u);
    this.spot(e);
    // Heavy off the ground, then climbing hard, and slowing into the spot it hangs at.
    const climb = this.to.y > this.from.y ? 1 - (1 - u ** 1.5) ** 2 : fall(u);
    const top = 0.44, bump = u < top ? 1 - (1 - u / top) ** 2 : 1 - fall((u - top) / (1 - top));
    at.y = Math.max(0, this.from.y + (this.to.y - this.from.y) * climb + (this.o.hop ?? 0) * bump);

    // Which way it is going, in its own frame, and how much of the push is along rather than up.
    this.heading(e);
    const far = Math.min(1, _v.length() / 8);
    if (_v.lengthSq() > 1e-6) _v.normalize().applyQuaternion(_q.setFromAxisAngle(_up, -this.group.rotation.y));
    const push = down ? (u < 0.58 ? Math.sin((Math.PI * u) / 0.58) : -0.6 * Math.sin((Math.PI * (u - 0.58)) / 0.42)) : Math.sin(Math.PI * Math.min(1, 0.12 + u * 0.88)) ** 0.7;
    // Eased in off the ground, so nothing snaps over at the first frame.
    const tip = smooth(Math.min(1, u / 0.16));
    f.pitch = 0.42 * push * far * tip * _v.z;
    f.roll = -0.34 * push * far * tip * _v.x;
    f.back = 0.8 * push * far * _v.z;
    f.side = 0.8 * push * far * _v.x;
    f.squat = Math.max(0, 1 - u / 0.14) * (p > 0 ? 1 : 0);
    // Legs trail once it is clear of the ground and reach for it again before it lands.
    const want = down ? smooth(Math.min(1, u / 0.22)) * (1 - smooth(THREE.MathUtils.clamp((u - 0.6) / 0.3, 0, 1))) : smooth(Math.min(1, u / 0.22));
    f.air = this.from.y > 0.05 && u < 0.3 ? Math.max(want, 1 - u) : want;
    // Lift-off, coast, and the braking burn over the landing spot.
    f.burn = u < 0.34 ? 1.15 : down ? 0.7 + 0.45 * smooth(THREE.MathUtils.clamp((u - 0.52) / 0.16, 0, 1)) : 1.15 - 0.55 * smooth((u - 0.34) / 0.66);
    if (this.t < 1) return;
    if (!down) {
      Object.assign(f, REST, { air: 1, burn: 0.6 });
      return;
    }
    at.y = 0;
    Object.assign(f, REST);
    this.settle = SETTLE_S;
    this.onLand();
  }

  /** The landing goes into the knees at once and comes back out slowly. */
  private absorb(dt: number) {
    this.settle = Math.max(0, this.settle - dt);
    const s = 1 - this.settle / SETTLE_S, deep = Math.min(1, 0.55 + this.fell / 12);
    this.flight.squat = deep * (s < 0.16 ? 1 - (1 - s / 0.16) ** 2 : 1 - smooth(Math.max(0, (s - 0.34) / 0.66)));
  }
}

const _up = new THREE.Vector3(0, 1, 0);
const _w = new THREE.Vector3();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
