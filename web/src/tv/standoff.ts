// One boundary for everything that comes near the creature: its posed skin, sampled in the world, its box,
// and how far out along any direction that skin reaches at a given height. A mech stops there plus its own
// half width and 1.5 m of air; nothing is ever aimed at the middle of the body.
import * as THREE from 'three';

/** World units in a metre. */
export const METRE = 1 / 8;
/** Air left between a mech and the skin, and how far off a high target the blow is aimed. */
export const CLEAR = 1.5 * METRE, OFFSET = 1.2 * METRE;
/** Half the width of a mech, in mech heights, for a body that has not been measured. */
export const GIRTH = 0.36;

export class Hull {
  readonly points: THREE.Vector3[] = [];
  readonly box = new THREE.Box3();
  /** The mark it stands on, and the furthest any of it reaches from there along the ground. */
  readonly mark = new THREE.Vector3();
  radius = 0;

  /** Take the body as it is posed right now. */
  set(points: THREE.Vector3[], mark: THREE.Vector3) {
    this.points.length = 0;
    this.points.push(...points);
    this.box.setFromPoints(points);
    this.mark.copy(mark);
    this.radius = points.reduce((r, p) => Math.max(r, Math.hypot(p.x - mark.x, p.z - mark.z)), 0);
  }
  get ready() {
    return this.points.length > 0;
  }

  /** How far the skin reaches from `o` along the level direction `n`, near height `y` (0 if there is none there). */
  reach(o: THREE.Vector3, n: THREE.Vector3, y: number, band: number, wide: number): number {
    let far = 0;
    for (const p of this.points) {
      if (Math.abs(p.y - y) > band) continue;
      const dx = p.x - o.x, dz = p.z - o.z;
      if (Math.abs(dx * n.z - dz * n.x) > wide) continue;
      far = Math.max(far, dx * n.x + dz * n.z);
    }
    return far;
  }

  /** The nearest a mech `h` tall with its feet at `at` may come: `at` itself, or pushed straight out of the body. */
  clear(at: THREE.Vector3, h: number, girth = GIRTH, out = new THREE.Vector3()): THREE.Vector3 {
    out.copy(at);
    if (!this.ready) return out;
    const n = _n.set(at.x - this.mark.x, 0, at.z - this.mark.z);
    const d = n.length();
    if (d < 1e-3) n.set(-1, 0, 0);
    else n.divideScalar(d);
    const need = this.reach(this.mark, n, at.y + h * 0.5, h * 0.6, h * girth) + h * girth + CLEAR;
    if (d < need) out.set(this.mark.x + n.x * need, at.y, this.mark.z + n.z * need);
    return out;
  }

  /** A point on the outer face of something at `c` about `size` across, on the side `n` looks from. */
  face(c: THREE.Vector3, n: THREE.Vector3, size: number, out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(c).addScaledVector(n, this.reach(c, n, c.y, size, size) + OFFSET);
  }

  /** Metres of air between a mech standing (or flying) at `at` and the skin; negative = inside it. */
  gap(at: THREE.Vector3, h: number, girth = GIRTH): number {
    const n = _n.set(at.x - this.mark.x, 0, at.z - this.mark.z), d = n.length();
    if (!this.ready || d < 1e-3) return -99;
    n.divideScalar(d);
    return (d - this.reach(this.mark, n, at.y + h * 0.5, h * 0.55, h * girth) - h * girth) / METRE;
  }
}
const _n = new THREE.Vector3();
