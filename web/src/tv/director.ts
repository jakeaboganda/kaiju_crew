import * as THREE from 'three';

/**
 * The world's clock (`combatTimeScale`). `base` is the resting scale for the current phase (0.20 in a
 * combat turn, 1.0 in the climax); impacts freeze it with `hitstop`. Everything in the arena runs on it.
 */
export class TimeController {
  base = 1;
  scale = 1;
  private burstValue = 1;
  private burstUntil = 0;
  private hitstopUntil = 0;
  private now = 0;

  setBase(v: number) {
    this.base = v;
  }
  /** Jump straight to the base scale (the climax "unleash" has no ease-in). */
  snap() {
    this.scale = this.base;
    this.burstUntil = 0;
  }
  burst(value: number, ms: number) {
    this.burstValue = Math.max(value, this.base);
    this.burstUntil = Math.max(this.burstUntil, this.now + ms);
  }
  hitstop(ms: number) {
    this.hitstopUntil = Math.max(this.hitstopUntil, this.now + ms);
  }
  get frozen() {
    return this.now < this.hitstopUntil;
  }
  /** Advance by real seconds; returns the scene time scale for this frame. */
  update(dtReal: number): number {
    this.now += dtReal * 1000;
    if (this.frozen) return 0;
    const target = this.now < this.burstUntil ? this.burstValue : this.base;
    // Time sinks into bullet-time over a quarter second, and snaps back.
    this.scale = target >= this.scale ? target : Math.max(target, this.scale - ((1 - target) / 0.25) * dtReal);
    return this.scale;
  }
}

/**
 * Shots. `ots` is the one battle home: a slow oblique orbit of the fighters' midpoint on the audience
 * side, Titan on the left and Kaiju on the right with open air between them. Every other battle shot
 * stays on the same side of the Titan→Kaiju line (180° rule) and below the fighters' shoulders.
 */
export type CameraPreset = 'ots' | 'ots_wide' | 'action' | 'part_break' | 'titan_low' | 'clash' | 'cannon' | 'kaiju_low' | 'bay' | 'victory';

interface Shot {
  preset: CameraPreset;
  until: number;
  focus: THREE.Vector3 | null;
  omega: number;
}

export interface StagePoints {
  titan: THREE.Vector3;
  kaiju: THREE.Vector3;
  /** Their marks. The battle home frames these, so a lunge never drags the orbit along. */
  titanHome: THREE.Vector3;
  kaijuHome: THREE.Vector3;
  kaijuHeight: number;
  titanHeight?: number;
  /** Radius of the Kaiju's silhouette about its torso centre. Close-ups stay 1.35 of these away. */
  kaijuRadius?: number;
  /** Sampled world-space surface points of each fighter (xyz triples): the orbit frames these exactly. */
  titanCloud?: Float32Array | null;
  kaijuCloud?: Float32Array | null;
  /** Extra keep-out spheres (arena props); the fighters are added automatically. */
  colliders?: { center: THREE.Vector3; radius: number }[];
}

const DEG = Math.PI / 180;
/** The battle home orbits the fighters' midpoint inside this arc, measured off the Titan→Kaiju axis. */
export const ORBIT_MIN = 32;
export const ORBIT_MAX = 64;
/** Degrees per second of the pendulum glide. */
const ORBIT_SPEED = 1.35;
/** Lens height: just above the street lamps, looking up at everything that matters. */
const ORBIT_Y: [number, number] = [1.8, 2.7];
/** The battle home always looks up by this much (degrees). */
const PITCH: [number, number] = [10.5, 15.5];
const HOME_FOV = 38;
/** Camera distance per metre of fighter height that keeps a full body inside the HUD-free band (13%–84%) at 36°. */
const FIT = 2.32;
const MAX_HEIGHT = 3;
/**
 * Framing windows of the battle home, as fractions of the frame, with a small inner margin for
 * animation: Titan on the left, Kaiju up to the bucket column at 81%, heads under the top band and feet
 * on the edge of the pilot strip.
 */
const WIN = { tx0: 0.06, tx1: 0.43, kx0: 0.5, kx1: 0.785, y0: 0.14, y1: 0.89 };
const MIN_SIDE = 2.2;
/** The part-break close-up stands this much further back, so a severed limb has room to fly. */
const PULL = 1.15;
/** Fraction of the frame a close-up's subject sits left of centre. */
const PANEL_SHIFT = 0.09;

/** Critically damped spring towards `target` (stable for any dt). */
function spring(x: THREE.Vector3, v: THREE.Vector3, target: THREE.Vector3, omega: number, dt: number) {
  const e = Math.exp(-omega * dt);
  const dx = x.x - target.x, dy = x.y - target.y, dz = x.z - target.z;
  const tx = (v.x + omega * dx) * dt, ty = (v.y + omega * dy) * dt, tz = (v.z + omega * dz) * dt;
  v.set((v.x - omega * tx) * e, (v.y - omega * ty) * e, (v.z - omega * tz) * e);
  x.set(target.x + (dx + tx) * e, target.y + (dy + ty) * e, target.z + (dz + tz) * e);
}

/** Grounded cinema camera: one over-the-shoulder home, spring whip-pans to action shots on cue. */
export class CameraDirector {
  inspect: { pos: number[]; look: number[]; fov?: number } | null = null;
  home: CameraPreset = 'bay';
  /** Bay only: slide the Titan left of centre (world units at the Titan) to clear the docked UI. */
  lookShift = 0;
  private shot: Shot | null = null;
  private now = 0;
  private trauma = 0;
  private shakeDir = new THREE.Vector3();
  private pos = new THREE.Vector3(0, 4, 24);
  private look = new THREE.Vector3(0, 5.5, 0);
  private vPos = new THREE.Vector3();
  private vLook = new THREE.Vector3();
  private fov = 36;
  private vFov = 0;
  private kickAmount = 0;
  private kickUntil = 0;
  private snap = true;
  private wantPos = new THREE.Vector3();
  private wantLook = new THREE.Vector3();
  private tmp = new THREE.Vector3();

  constructor(readonly camera: THREE.PerspectiveCamera) {}

  /** Whip-pan to a shot for `seconds`, then spring back home. Never a hard cut. */
  cut(preset: CameraPreset, seconds: number, focus?: THREE.Vector3, omega = 13) {
    this.shot = { preset, until: this.now + seconds, focus: focus ? focus.clone() : null, omega };
  }
  release() {
    this.shot = null;
  }
  get inShot() {
    return this.shot !== null;
  }
  /** The feed goes to another preset. Return true to cut to it dead instead of whipping round. */
  onSwitch: (to: CameraPreset) => boolean = () => false;
  /** The shot on screen. */
  showing: CameraPreset = 'bay';
  /** Scene time: the glide and the operator's hand slow down with the world. */
  private drift = 0;
  /** Changing home is a scene change (bay ↔ battle), the only time the camera snaps. */
  setHome(preset: CameraPreset) {
    if (this.home !== preset) {
      this.home = preset;
      this.shot = null;
      this.snap = true;
      this.orbit = 36;
      this.orbitV = 0;
      this.orbitDir = 1;
      this.swoop = 0;
    }
  }
  /** Trauma shake; `dir` biases the jolt along a world direction (the hit normal). */
  shake(amount: number, dir?: THREE.Vector3) {
    this.trauma = Math.min(1, this.trauma + amount);
    if (dir) this.shakeDir.copy(dir).normalize();
    else this.shakeDir.set(0, 0, 0);
  }
  /** Two thousand tons came down: the whole camera sinks and rides it out, slow and heavy. */
  thud(power: number) {
    const left = this.thudK * Math.exp(-3.4 * (this.now - this.thudAt));
    if (power < left) return;
    this.thudK = Math.min(1, power);
    this.thudAt = this.now;
  }
  /** Sustained low-frequency shaking while something enormous is running (the Chest Cannon). */
  rumble(amount: number, seconds: number) {
    this.rumbleK = amount;
    this.rumbleEnd = this.now + seconds;
  }
  private rumbleK = 0;
  private rumbleEnd = -9;
  private thudK = 0;
  private thudAt = -9;
  /** Micro FOV punch (card staged: 36° → 35° for 60 ms). */
  kick(deg = -1, ms = 60) {
    this.kickAmount = deg;
    this.kickUntil = this.now + ms / 1000;
  }

  /** Current orbit angle in degrees (32..64). */
  orbit = 36;
  /** Sandbox / capture only: pin the orbit to an angle. */
  orbitLock: number | null = null;
  private orbitV = 0;
  private orbitDir = 1;

  /** Seconds into the victory shot. */
  swoop = 0;

  private frame(preset: CameraPreset, focus: THREE.Vector3 | null, s: StagePoints): number {
    const p = this.wantPos;
    const l = this.wantLook;
    const T = s.titan;
    const K = s.kaiju;
    switch (preset) {
      case 'bay': {
        p.set(T.x + 1.5, 4.0, T.z + 24);
        l.set(T.x + this.lookShift, 5.6, T.z);
        return 36;
      }
      case 'action': {
        const f = focus ?? this.tmp.set(K.x, s.kaijuHeight * 0.55, K.z);
        // Stay on the Titan's side of the Kaiju (parts on its back would otherwise put the lens in
        // its flank) and back off in proportion to its size.
        const k = Math.max(1, s.kaijuHeight / 9.5);
        p.set(Math.min(f.x, K.x - 1.5) - 6.5 * k, THREE.MathUtils.clamp(f.y * 0.28, 1.0, 3.0), Math.max(MIN_SIDE, f.z) + 8.5 * k);
        this.clearTorso(p, s, 31);
        this.keepHead(l.copy(f), s);
        this.clearPanel(p, l, 31);
        return 31;
      }
      case 'part_break': {
        const f = focus ?? this.tmp.set(K.x, s.kaijuHeight * 0.55, K.z);
        const k = Math.max(1, s.kaijuHeight / 9.5);
        p.set(Math.min(f.x, K.x - 1.5) - 4.5 * PULL * k, THREE.MathUtils.clamp(f.y * 0.3, 1.0, 3.2), Math.max(MIN_SIDE, f.z) + 6.5 * PULL * k);
        this.clearTorso(p, s, 28, PULL);
        this.keepHead(l.copy(f), s);
        this.clearPanel(p, l, 28);
        return 28;
      }
      case 'clash': {
        // Centre stage from the street: both giants whole, the contact in the middle.
        // It pulls back and follows as one of them is thrown clear.
        const f = this.tmp.set((T.x + K.x) / 2, 0, 0);
        // A body taller than the Titan needs more room still, or its head goes under the top band.
        const d = Math.max(16, s.kaijuHeight * 1.28 + 3 + Math.max(0, s.kaijuHeight - 10.5) * 1.5, 7 + 1.35 * Math.abs(K.x - T.x));
        p.set(f.x - 3.2, 1.8, d);
        l.set(f.x, 1.8 + Math.tan(14 * DEG) * d, 0);
        this.clearPanel(p, l, 38);
        return 38;
      }
      case 'victory': {
        // One unbroken move round the Titan: in close at its ankles, out and up past its shoulder, then
        // drifting to and fro across the front three-quarter view for as long as the crew likes.
        const t = this.swoop;
        const k = THREE.MathUtils.smootherstep(t, 0, 13);
        const a = (70 - 46 * Math.cos((t / 52) * Math.PI * 2)) * DEG;
        const late = Math.max(0, t - 13);
        const y = THREE.MathUtils.lerp(2.2, 12, k) - 2.2 * (1 - Math.cos(late * 0.13)) * 0.5 * Math.min(1, late / 10);
        const d = THREE.MathUtils.lerp(13.5, 23, k);
        const flat = Math.sqrt(Math.max(36, d * d - (y - 5) * (y - 5)));
        p.set(T.x + Math.cos(a) * flat, y, T.z + Math.sin(a) * flat);
        l.set(T.x, THREE.MathUtils.lerp(6.4, 5.1, k), T.z);
        return THREE.MathUtils.lerp(44, 34, k);
      }
      case 'titan_low': {
        p.set(T.x + 5.5, 1.0, T.z + 12.5);
        l.set(T.x + 1.2, 6.2, T.z);
        return 34;
      }
      case 'cannon': {
        // Front quarter on the charging chest, which sits above the banner in the lower third.
        p.set(T.x + 14.5, 2.6, T.z + 12.5);
        l.set(T.x + 0.4, 5.1, T.z);
        return 38;
      }
      case 'kaiju_low': {
        // Stand far enough back that the whole creature fits: a fixed offset put the lens inside the
        // larger Kaiju.
        const d = Math.max(13.5, s.kaijuHeight * 1.9);
        p.set(K.x - 0.63 * d, 1.2, K.z + 0.78 * d);
        l.set(K.x - 1, s.kaijuHeight * 0.58, K.z);
        return 38;
      }
      default: {
        // ots / ots_wide: a low oblique seat on the audience side of the fighters' midpoint. The
        // orbit angle is measured off the Titan→Kaiju axis from behind the Titan, so at any angle in
        // the arc the Titan is the nearer figure on the left and the Kaiju stands clear on the right.
        const wide = preset === 'ots_wide';
        this.solveOrbit(this.orbit, s, wide ? 1.12 : 1);
        return wide ? 38 : HOME_FOV;
      }
    }
  }

  /** Keep a close-up lens at least 1.35 silhouette radii from the Kaiju's torso centre. */
  private clearTorso(p: THREE.Vector3, s: StagePoints, fov: number, back = 1) {
    // …and far enough that three quarters of the creature fits the frame, whatever was hit.
    const fit = (0.78 * s.kaijuHeight) / (2 * Math.tan((fov / 2) * DEG));
    const need = Math.max(1.35 * (s.kaijuRadius ?? s.kaijuHeight * 0.55), fit) * back;
    const cy = s.kaijuHeight * 0.55;
    const dx = p.x - s.kaiju.x, dz = p.z - s.kaiju.z, dy = p.y - cy;
    const flat = Math.hypot(dx, dz) || 1e-3;
    const want = Math.sqrt(Math.max(0, need * need - dy * dy));
    if (flat >= want) return;
    p.x = s.kaiju.x + (dx / flat) * want;
    p.z = s.kaiju.z + (dz / flat) * want;
  }

  /** Close-ups aim a little right of their subject, so it stands clear of the bucket column. */
  private clearPanel(p: THREE.Vector3, l: THREE.Vector3, fov: number) {
    const dx = l.x - p.x, dz = l.z - p.z;
    const off = 2 * PANEL_SHIFT * Math.tan((fov / 2) * DEG) * this.camera.aspect;
    l.x -= dz * off;
    l.z += dx * off;
  }

  /** Aim between the hit and the chest, so a blow to the belly or tail still shows whose it is. */
  private keepHead(l: THREE.Vector3, s: StagePoints) {
    l.y = THREE.MathUtils.lerp(l.y, s.kaijuHeight * 0.68, 0.75);
    l.x = THREE.MathUtils.lerp(l.x, s.kaiju.x, 0.35);
  }

  private scratch = new THREE.PerspectiveCamera(HOME_FOV, 16 / 9, 0.3, 600);
  private solved = { key: '', R: 0, yaw: 0, pitch: 0, ok: false };
  /** Whether the last orbit solve met every framing window. */
  get framed() {
    return this.solved.ok;
  }

  private seat(deg: number, R: number, s: StagePoints, out: THREE.Vector3) {
    const T = s.titanHome, K = s.kaijuHome;
    const D = Math.hypot(K.x - T.x, K.z - T.z) || 1;
    const ax = (K.x - T.x) / D, az = (K.z - T.z) / D;
    const c = Math.cos(deg * DEG), sn = Math.sin(deg * DEG);
    const y = THREE.MathUtils.lerp(ORBIT_Y[0], ORBIT_Y[1], (deg - ORBIT_MIN) / (ORBIT_MAX - ORBIT_MIN));
    return out.set((T.x + K.x) / 2 + (-c * ax - sn * az) * R, y, (T.z + K.z) / 2 + (-c * az + sn * ax) * R);
  }

  /** Project both clouds from seat `p` aimed at (yaw, pitch); returns screen-fraction extents. */
  private extents(p: THREE.Vector3, yaw: number, pitch: number, s: StagePoints) {
    const cam = this.scratch;
    cam.position.copy(p);
    cam.lookAt(p.x + Math.cos(yaw), p.y + Math.tan(pitch), p.z + Math.sin(yaw));
    cam.updateMatrixWorld();
    const v = this.tmp;
    const box = (pts: Float32Array) => {
      let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
      for (let i = 0; i < pts.length; i += 3) {
        v.set(pts[i], pts[i + 1], pts[i + 2]).project(cam);
        const x = v.x * 0.5 + 0.5, y = -v.y * 0.5 + 0.5;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
      return { x0, x1, y0, y1 };
    };
    return { t: box(s.titanCloud!), k: box(s.kaijuCloud!) };
  }

  /** Aim from distance `R`: slide the pair into its windows, then report whether everything fits. */
  private aim(deg: number, R: number, s: StagePoints, p: THREE.Vector3) {
    this.seat(deg, R, s, p);
    const tanV = Math.tan((this.scratch.fov / 2) * DEG), tanH = tanV * this.scratch.aspect;
    let yaw = (Math.atan2(s.titanHome.z - p.z, s.titanHome.x - p.x) + Math.atan2(s.kaijuHome.z - p.z, s.kaijuHome.x - p.x)) / 2;
    let pitch = PITCH[0] * DEG;
    let ok = false;
    let err = 0;
    for (let pass = 0; pass < 3; pass++) {
      const { t, k } = this.extents(p, yaw, pitch, s);
      const lo = Math.max(WIN.tx0 - t.x0, WIN.kx0 - k.x0), hi = Math.min(WIN.tx1 - t.x1, WIN.kx1 - k.x1);
      const top = Math.min(t.y0, k.y0), bottom = Math.max(t.y1, k.y1);
      err = Math.max(0, lo - hi) + Math.max(0, WIN.y0 - top) + Math.max(0, bottom - WIN.y1);
      ok = err <= 0.004;
      if (pass === 2) break;
      // Image right = yaw left; image down = pitch up.
      yaw -= Math.atan(((lo + hi) / 2) * 2 * tanH);
      // Centre them, but never by looking down on giants: the tilt stays between its limits.
      pitch = THREE.MathUtils.clamp(pitch + Math.atan(((WIN.y0 + WIN.y1 - top - bottom) / 2) * 2 * tanV), PITCH[0] * DEG, PITCH[1] * DEG);
    }
    return { yaw, pitch, ok, err };
  }

  /** Does the pair fit its windows from orbit angle `deg` at some distance? (Used to space the fighters.) */
  fits(deg: number, s: StagePoints): boolean {
    if (!s.titanCloud?.length || !s.kaijuCloud?.length) return true;
    this.scratch.aspect = this.camera.aspect;
    this.scratch.updateProjectionMatrix();
    const p = new THREE.Vector3();
    for (let R = 14; R < 70; R *= 1.06) if (this.aim(deg, R, s, p).ok) return true;
    return false;
  }

  private solveOrbit(deg: number, s: StagePoints, back: number) {
    const p = this.wantPos, l = this.wantLook;
    const T = s.titanHome, K = s.kaijuHome;
    if (!s.titanCloud?.length || !s.kaijuCloud?.length) {
      // No silhouettes yet: frame the nominal heights.
      const tH = s.titanHeight ?? 10, kH = s.kaijuHeight;
      const D = Math.hypot(K.x - T.x, K.z - T.z) || 1;
      const c = Math.cos(deg * DEG);
      this.seat(deg, Math.max(tH * FIT + (D / 2) * c, kH * FIT - (D / 2) * c) * back, s, p);
      const yaw = (Math.atan2(T.z - p.z, T.x - p.x) + Math.atan2(K.z - p.z, K.x - p.x)) / 2;
      l.set(p.x + Math.cos(yaw) * 24, p.y + Math.tan(PITCH[0] * DEG) * 24, p.z + Math.sin(yaw) * 24);
      return;
    }
    const key = `${deg.toFixed(1)}|${s.titanCloud.length}|${s.kaijuCloud.length}|${s.titanCloud[0].toFixed(2)}|${s.kaijuCloud[0].toFixed(2)}|${K.x.toFixed(2)}|${this.camera.aspect.toFixed(3)}`;
    const sol = this.solved;
    if (sol.key !== key) {
      sol.key = key;
      this.scratch.aspect = this.camera.aspect;
      this.scratch.updateProjectionMatrix();
      // The nearest seat from which everything fits: step out, then bisect back in.
      let R = 14, prev = 14, a = this.aim(deg, R, s, p);
      let best = a, bestR = R;
      for (let i = 0; i < 24 && !a.ok; i++) {
        prev = R;
        R *= 1.07;
        a = this.aim(deg, R, s, p);
        // Least-bad seat if nothing fits: small error, and no further out than it has to be.
        if (a.err + R * 0.0004 < best.err + bestR * 0.0004) {
          best = a;
          bestR = R;
        }
      }
      // No seat fits (fighters too close together for this angle): take the least-bad one.
      if (!a.ok) {
        a = best;
        R = prev = bestR;
      }
      if (a.ok && R > prev) {
        let near = prev;
        for (let i = 0; i < 5; i++) {
          const mid = (near + R) / 2;
          const m = this.aim(deg, mid, s, p);
          if (m.ok) {
            R = mid;
            a = m;
          } else near = mid;
        }
      }
      sol.R = R;
      sol.yaw = a.yaw;
      sol.pitch = a.pitch;
      sol.ok = a.ok;
    }
    this.seat(deg, sol.R * back, s, p);
    l.set(p.x + Math.cos(sol.yaw) * 24, p.y + Math.tan(sol.pitch) * 24, p.z + Math.sin(sol.yaw) * 24);
  }

  private collide(p: THREE.Vector3, s: StagePoints, battle: boolean) {
    const push = (cx: number, cy: number, cz: number, r: number) => {
      const dx = p.x - cx, dy = p.y - cy, dz = p.z - cz;
      const d = Math.hypot(dx, dy, dz);
      if (d >= r) return;
      if (d < 1e-4) {
        p.z = cz + r;
        return;
      }
      // Push out sideways (towards the audience), never up over the fighters.
      const h = Math.hypot(dx, dz) || 1e-4;
      const need = Math.sqrt(Math.max(0, r * r - dy * dy));
      p.x = cx + (dx / h) * need;
      p.z = cz + (dz / h) * need;
    };
    for (const y of [2.2, 5.2, 8.2]) push(s.titan.x, y, s.titan.z, 3.4);
    if (battle) {
      const r = Math.max(4, s.kaijuHeight * 0.42);
      push(s.kaiju.x, s.kaijuHeight * 0.3, s.kaiju.z, r);
      push(s.kaiju.x, s.kaijuHeight * 0.7, s.kaiju.z, r);
    }
    for (const c of s.colliders ?? []) push(c.center.x, c.center.y, c.center.z, c.radius);
    if (battle) {
      p.y = THREE.MathUtils.clamp(p.y, 0.7, MAX_HEIGHT);
      p.z = Math.max(p.z, Math.max(s.titan.z, s.kaiju.z) + MIN_SIDE);
    } else {
      p.y = Math.max(0.7, p.y);
    }
  }

  update(dtReal: number, dtScene: number, s: StagePoints) {
    this.now += dtReal;
    this.drift += dtScene;
    if (this.shot && this.now > this.shot.until) this.shot = null;
    const preset = this.shot?.preset ?? this.home;
    const battle = preset !== 'bay' && preset !== 'victory';
    if (this.home === 'victory') this.swoop += dtReal;
    if (preset !== this.showing) {
      this.showing = preset;
      if (this.onSwitch(preset)) this.snap = true;
    }
    // Pendulum glide across the oblique arc, on the world's clock, easing through each turnaround.
    if (this.orbitLock != null) this.orbit = this.orbitLock;
    else if (this.home !== 'bay' && this.home !== 'victory') {
      if (this.orbit > ORBIT_MAX - 2.2) this.orbitDir = -1;
      else if (this.orbit < ORBIT_MIN + 2.2) this.orbitDir = 1;
      this.orbitV += (this.orbitDir * ORBIT_SPEED - this.orbitV) * Math.min(1, dtScene * 0.7);
      this.orbit = THREE.MathUtils.clamp(this.orbit + this.orbitV * dtScene, ORBIT_MIN, ORBIT_MAX);
    }
    const fov = this.frame(preset, this.shot?.focus ?? null, s);
    this.collide(this.wantPos, s, battle);
    if (this.snap) {
      this.pos.copy(this.wantPos);
      this.look.copy(this.wantLook);
      this.vPos.set(0, 0, 0);
      this.vLook.set(0, 0, 0);
      this.fov = fov;
      this.vFov = 0;
      this.snap = false;
    } else {
      // Whip into a shot, settle back home a little heavier.
      const omega = this.shot ? this.shot.omega : 6.5;
      spring(this.pos, this.vPos, this.wantPos, omega, dtReal);
      spring(this.look, this.vLook, this.wantLook, omega * 1.15, dtReal);
      const e = Math.exp(-omega * dtReal);
      const df = this.fov - fov;
      const tf = (this.vFov + omega * df) * dtReal;
      this.vFov = (this.vFov - omega * tf) * e;
      this.fov = fov + (df + tf) * e;
      this.collide(this.pos, s, battle);
      // The spring's path into (or out of) a close-up may not cut through the body either.
      if (battle) this.clearTorso(this.pos, s, fov);
    }

    // Slow drift: a few degrees of yaw / pitch around the locked frame (±4° budget), on the world's
    // clock, with the last tremor of a long lens on a heavy head over it.
    const t = this.now, d = this.drift;
    // The battle home already glides; there the drift is only a breath so the framing bounds hold.
    const amp = battle ? 0.3 : 1;
    const hand = (Math.sin(d * 3.1) * 0.5 + Math.sin(d * 5.3 + 0.9) * 0.3 + Math.sin(d * 8.7 + 2) * 0.2) * 0.045;
    const yaw = ((Math.sin(d * 0.21) * 1.9 + Math.sin(d * 0.47 + 1.1) * 0.7) * amp + hand) * DEG;
    const pitch = ((Math.sin(d * 0.17 + 2.3) * 0.7 + Math.sin(d * 0.39) * 0.25) * amp + 0.8 * hand * Math.sin(d * 1.3)) * DEG;
    const dir = this.tmp.copy(this.look).sub(this.pos);
    const dist = dir.length();
    const lookAt = this.look.clone();
    // Yaw about world up, pitch as a vertical offset at the look distance.
    const c = Math.cos(yaw), sn = Math.sin(yaw);
    lookAt.set(this.pos.x + dir.x * c - dir.z * sn, this.look.y + Math.tan(pitch) * dist, this.pos.z + dir.x * sn + dir.z * c);

    // Trauma shake, always in real time so hits jolt even inside a hitstop.
    this.trauma = Math.max(0, this.trauma - dtReal * 1.9);
    const sh = this.trauma * this.trauma;
    const jolt = new THREE.Vector3(Math.sin(t * 91.3), Math.sin(t * 77.1 + 1.7), Math.sin(t * 63.7 + 0.4)).multiplyScalar(sh * 0.9);
    if (this.shakeDir.lengthSq() > 0) jolt.addScaledVector(this.shakeDir, Math.sin(t * 58) * sh * 1.6);
    const left = this.rumbleEnd - t;
    if (left > 0) {
      const a = this.rumbleK * Math.min(1, left / 0.35);
      jolt.x += a * 0.16 * Math.sin(t * 31);
      jolt.y += a * (0.24 * Math.sin(t * 25.1 + 0.8) + 0.1 * Math.sin(t * 44));
    }
    const since = t - this.thudAt;
    if (since < 2) jolt.y -= 0.34 * this.thudK * Math.exp(-3.4 * since) * Math.sin(since * 4.4 * Math.PI * 2);
    this.camera.position.copy(this.pos).add(jolt);
    if (battle) this.camera.position.y = Math.max(0.5, this.camera.position.y);
    this.camera.lookAt(lookAt.addScaledVector(jolt, 0.35));
    this.camera.rotateZ(Math.sin(t * 83.0) * sh * 0.025);

    const kicked = this.fov + (t < this.kickUntil ? this.kickAmount : 0);
    if (Math.abs(this.camera.fov - kicked) > 0.005) {
      this.camera.fov = kicked;
      this.camera.updateProjectionMatrix();
    }
    // Inspection override (sandbox / capture scripts only): a fixed close-up of a model.
    if (this.inspect) {
      this.camera.position.fromArray(this.inspect.pos);
      this.camera.lookAt(this.inspect.look[0], this.inspect.look[1], this.inspect.look[2]);
      this.camera.fov = this.inspect.fov ?? 36;
      this.camera.updateProjectionMatrix();
    }
  }
}
