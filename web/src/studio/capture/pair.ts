import * as THREE from 'three';
import type { Mark, Seen } from './tracker';

// ---------------------------------------------------------------------------------------------
// Two cameras on one person. Each tracker knows well where a point is across its picture and badly how
// far away it is; what one guesses at, a camera standing to the side sees. Nothing is printed or measured:
// while the person moves, the pair finds how the second camera is turned against the first and how much
// later its pictures arrive. Two flat views alone leave the angle between them open, so the trackers'
// own rough depth and the fact that bones keep their length settle it.
// ---------------------------------------------------------------------------------------------

/** How far off a point usually is (m): across the picture, and in depth. */
const ACROSS = 0.015, DEEP = 0.07;
/** Seconds of the second camera that are kept: a whole count and take. */
const KEEP = 40;
/** Older than this, a view says nothing about now (s). */
const STALE = 0.12;
const JOINTS = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const BONES = [[11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [25, 27], [24, 26], [26, 28], [11, 12], [23, 24]];

/** From the second camera's space to the first's: turn, size, and how much later the same moment shows (s). */
export interface Link { turn: THREE.Quaternion; size: number; late: number; /** Between the two lines of sight (degrees). */ angle: number; /** What is left unexplained (m). */ error: number }

const trust = (seen: number) => Math.max(0.004, THREE.MathUtils.smoothstep(seen, 0.25, 0.8));

/** Where a point most likely is, in the first camera's space, and how badly the two disagree. `m`: the second's turn, row by row. */
function meet(a: Mark, b: Mark, m: number[], size: number, out: THREE.Vector3): number {
  const wa = trust(a.seen), wb = trust(b.seen), p = 1 / ACROSS ** 2, q = 1 / DEEP ** 2;
  const bx = b.x * size, by = b.y * size, bz = b.z * size;
  const [r0, r1, r2, r3, r4, r5, r6, r7, r8] = m;
  const x = r0 * bx + r1 * by + r2 * bz, y = r3 * bx + r4 * by + r5 * bz, z = r6 * bx + r7 * by + r8 * bz;
  // The second's certainty, turned: p everywhere but along its own line of sight (the third column).
  const d = wb * (q - p), e = wb * p;
  const b00 = e + d * r2 * r2, b01 = d * r2 * r5, b02 = d * r2 * r8, b11 = e + d * r5 * r5, b12 = d * r5 * r8, b22 = e + d * r8 * r8;
  const a00 = wa * p + b00, a11 = wa * p + b11, a22 = wa * q + b22;
  const v0 = wa * p * a.x + b00 * x + b01 * y + b02 * z, v1 = wa * p * a.y + b01 * x + b11 * y + b12 * z, v2 = wa * q * a.z + b02 * x + b12 * y + b22 * z;
  const c00 = a11 * a22 - b12 * b12, c01 = b02 * b12 - b01 * a22, c02 = b01 * b12 - b02 * a11, det = a00 * c00 + b01 * c01 + b02 * c02;
  const c11 = a00 * a22 - b02 * b02, c12 = b01 * b02 - a00 * b12, c22 = a00 * a11 - b01 * b01;
  out.set((c00 * v0 + c01 * v1 + c02 * v2) / det, (c01 * v0 + c11 * v1 + c12 * v2) / det, (c02 * v0 + c12 * v1 + c22 * v2) / det);
  const ax = out.x - a.x, ay = out.y - a.y, az = out.z - a.z, ux = out.x - x, uy = out.y - y, uz = out.z - z;
  return wa * (p * (ax * ax + ay * ay) + q * az * az) + b00 * ux * ux + b11 * uy * uy + b22 * uz * uz + 2 * (b01 * ux * uy + b02 * ux * uz + b12 * uy * uz);
}
const rows = (q: THREE.Quaternion) => {
  const e = new THREE.Matrix4().makeRotationFromQuaternion(q).elements;
  return [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]];
};

export class Pair {
  link: Link | null = null;
  /** What each camera has seen, oldest first. */
  private first: Seen[] = [];
  private second: Seen[] = [];

  add(which: 0 | 1, s: Seen) {
    const to = which ? this.second : this.first;
    to.push(s);
    while (to[0].t < s.t - KEEP) to.shift();
  }
  /** Forget the pictures, not how the cameras stand. */
  clear() {
    this.first = [];
    this.second = [];
  }
  /** The second view at a time of its own, between its pictures. */
  private view(t: number): Mark[] | null {
    const all = this.second;
    let lo = 0, hi = all.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (all[m].t <= t) lo = m + 1;
      else hi = m;
    }
    const a = all[lo - 1], b = all[lo];
    if (!a || !b) {
      const only = a ?? b;
      return only && Math.abs(only.t - t) < STALE ? only.body : null;
    }
    if (b.t - a.t > 2 * STALE) return t - a.t < STALE ? a.body : b.t - t < STALE ? b.body : null;
    const k = (t - a.t) / (b.t - a.t);
    return a.body.map((m, i) => ({ x: m.x + (b.body[i].x - m.x) * k, y: m.y + (b.body[i].y - m.y) * k, z: m.z + (b.body[i].z - m.z) * k, seen: Math.min(m.seen, b.body[i].seen) }));
  }

  /** Since `from` (s): how many pictures both have of the person. */
  matched(from: number) {
    return this.first.filter((s) => s.t >= from && this.view(s.t)).length;
  }

  /** Work out how the cameras stand from what both saw since `from`. Null when it does not add up. */
  solve(from: number): Link | null {
    const all = this.first.filter((s) => s.t >= from && this.view(s.t)), step = Math.max(1, all.length / 70);
    const use = Array.from({ length: Math.floor(all.length / step) }, (_, i) => all[Math.floor(i * step)]);
    if (use.length < 25) return null;
    const p = new THREE.Vector3(), at = JOINTS.map(() => new THREE.Vector3()), slot = new Map(JOINTS.map((j, i) => [j, i]));
    const views = new Map<number, (Mark[] | null)[]>();
    const seconds = (late: number) => {
      const k = Math.round(late * 1000);
      if (!views.has(k)) views.set(k, use.map((s) => this.view(s.t + k / 1000)));
      return views.get(k)!;
    };
    const cost = (q: THREE.Quaternion, size: number, late: number) => {
      const m = rows(q), other = seconds(late), sum = BONES.map(() => [0, 0, 0]);
      let miss = 0, n = 0;
      use.forEach((s, f) => {
        const b = other[f];
        if (!b) return;
        JOINTS.forEach((j, i) => {
          // One wild point must not turn the camera.
          const e = meet(s.body[j], b[j], m, size, p);
          miss += (9 * e) / (9 + e);
          n++;
          at[i].copy(p);
        });
        BONES.forEach(([i, j], k) => {
          if (Math.min(Math.max(s.body[i].seen, b[i].seen), Math.max(s.body[j].seen, b[j].seen)) < 0.5) return;
          const l = at[slot.get(i)!].distanceTo(at[slot.get(j)!]);
          sum[k][0]++, (sum[k][1] += l), (sum[k][2] += l * l);
        });
      });
      if (n < 25 * JOINTS.length) return Infinity;
      let bend = 0, bones = 0;
      for (const [c, x, xx] of sum) if (c > 10) (bend += xx / c - (x / c) ** 2), bones++;
      return miss / n + (4 * bend) / Math.max(1, bones) / ACROSS ** 2;
    };
    let best = { q: new THREE.Quaternion(), size: 1, late: 0, e: Infinity };
    const tryIt = (q: THREE.Quaternion, size: number, late: number) => {
      if (Math.abs(late) > 0.35 || size < 0.7 || size > 1.4) return false;
      const e = cost(q, size, late);
      return e < best.e ? ((best = { q, size, late, e }), true) : false;
    };
    // Cameras stand upright, more or less: look round the circle first, then in ever smaller steps every way.
    const Y = new THREE.Vector3(0, 1, 0), axes = [Y, new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1)];
    for (let d = -180; d < 180; d += 15) tryIt(new THREE.Quaternion().setFromAxisAngle(Y, d / 57.3), 1, 0);
    for (let turn = 8 / 57.3, size = 0.04, late = 0.06; turn > 0.1 / 57.3; turn /= 2, size /= 2, late /= 2) {
      for (let again = true, k = 0; again && k < 8; k++) {
        again = false;
        for (const s of [1, -1]) {
          for (const x of axes) again = tryIt(new THREE.Quaternion().setFromAxisAngle(x, s * turn).multiply(best.q), best.size, best.late) || again;
          again = tryIt(best.q, best.size + s * size, best.late) || again;
          if (late > 0.002) again = tryIt(best.q, best.size, best.late + s * late) || again;
        }
      }
    }
    const look = new THREE.Vector3(0, 0, 1).applyQuaternion(best.q);
    if (!Number.isFinite(best.e)) return null;
    return { turn: best.q, size: best.size, late: Math.round(best.late * 1000) / 1000, angle: Math.acos(THREE.MathUtils.clamp(look.z, -1, 1)) * 57.3, error: Math.sqrt(best.e) * ACROSS };
  }

  /** One picture of the first camera, with what the second saw at that moment. Just the one when there is nothing to add. */
  fuse(s: Seen): Seen {
    if (s.deep) return s;
    const l = this.link, b = l && this.view(s.t + l.late);
    if (!l || !b) return s;
    const m = rows(l.turn), p = new THREE.Vector3();
    const body = s.body.map((a, i) => (meet(a, b[i], m, l.size, p), { x: p.x, y: p.y, z: p.z, seen: Math.max(a.seen, b[i].seen) }));
    // Points hidden from the first camera, put into its picture where they must be: jumps are read off there.
    const span = (of: Mark[]) => Math.hypot(of[11].x + of[12].x - of[23].x - of[24].x, of[11].y + of[12].y - of[23].y - of[24].y) / 2;
    const metres = span(s.body) / Math.max(0.02, span(s.pic)), hip = (s.pic[23].y + s.pic[24].y) / 2, mid = (body[23].y + body[24].y) / 2;
    const pic = s.pic.map((a, i) => {
      const k = Math.max(0, trust(b[i].seen) - trust(a.seen));
      return { ...a, y: a.y + (hip + (body[i].y - mid) / metres - a.y) * k };
    });
    return { t: s.t, body, pic, deep: true };
  }
}
