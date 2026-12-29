// Footwork. Each fighter has a home mark; a clash carries both to centre stage and back.
import * as THREE from 'three';
import type { FootIKSolver } from './animation/FootIKSolver';

export type Ease = 'in' | 'out' | 'both';
const EASE: Record<Ease, (t: number) => number> = {
  in: (t) => t * t * t,
  out: (t) => 1 - (1 - t) ** 3,
  both: (t) => t * t * (3 - 2 * t),
};

export interface Move { ease?: Ease; /** thruster hop: the feet leave the ground */ hop?: number; /** walks it, planting each foot */ stride?: number; /** scrapes back on its heels */ skid?: boolean }

export class Mover {
  home = 0;
  private from = 0;
  private to = 0;
  private t = 1;
  private dur = 1;
  private o: Move = {};
  private phase = 0;
  onStep: (foot: THREE.Vector3) => void = () => undefined;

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
  get x() {
    return this.group.position.x;
  }
  get away() {
    return this.moving || Math.abs(this.x - this.home) > 0.05;
  }

  /** Stand on this mark, now. */
  place(x: number) {
    this.home = x;
    this.t = 1;
    this.group.position.x = x;
    this.stride(0);
  }
  go(x: number, seconds: number, o: Move = {}) {
    this.from = this.x;
    this.to = x;
    this.t = 0;
    this.dur = Math.max(0.05, seconds);
    this.o = o;
    this.phase = 0;
  }

  private stride(amp: number) {
    const ik = this.ik();
    if (!ik) return;
    ik.stride.amp = amp;
    ik.stride.phase = this.phase;
  }

  /** `dt` is zero while the picture is frozen, so nobody slides through an impact frame. */
  update(dt: number) {
    if (this.t >= 1 || dt <= 0) return;
    const was = this.x;
    this.t = Math.min(1, this.t + dt / this.dur);
    this.group.position.x = this.from + (this.to - this.from) * EASE[this.o.ease ?? 'both'](this.t);
    const arc = Math.sin(Math.PI * this.t);
    if (this.o.hop) this.group.position.y = this.t >= 1 ? 0 : this.o.hop * arc;
    if (this.o.stride) {
      const amp = this.o.stride * Math.min(1, arc * 2.5);
      const before = Math.floor(this.phase / Math.PI);
      // A foot on the ground travels back under the body as fast as the body goes forward.
      this.phase += (Math.abs(this.x - was) * Math.PI) / (2 * this.o.stride);
      if (Math.floor(this.phase / Math.PI) !== before) {
        const ik = this.ik();
        const leg = ik?.legs[before % 2];
        if (leg) this.onStep(leg.contact.clone());
      }
      this.stride(this.t >= 1 ? 0 : amp);
    } else this.stride(0);
  }
}
