import * as THREE from 'three';

/**
 * Bullet-time clock. `base` is the resting scale for the current phase (0.06 in a combat turn,
 * 1.0 in the climax); `burst` lifts it briefly, impacts freeze it with `hitstop`.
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
    // Snap up into a burst, ease back down into bullet-time.
    const rate = target > this.scale ? 28 : 5.5;
    this.scale += (target - this.scale) * Math.min(1, dtReal * rate);
    return this.scale;
  }
}

/**
 * Shots. `ots` is the one battle home: low behind the Titan on the audience side, Titan in the left
 * foreground third and the Kaiju in the right midground third. Every other battle shot stays on the
 * same side of the Titan→Kaiju line (180° rule) and below the fighters' shoulders.
 */
export type CameraPreset = 'ots' | 'ots_wide' | 'action' | 'part_break' | 'titan_low' | 'kaiju_low' | 'bay';

interface Shot {
  preset: CameraPreset;
  until: number;
  focus: THREE.Vector3 | null;
  omega: number;
}

export interface StagePoints {
  titan: THREE.Vector3;
  kaiju: THREE.Vector3;
  kaijuHeight: number;
  /** Extra keep-out spheres (arena props); the fighters are added automatically. */
  colliders?: { center: THREE.Vector3; radius: number }[];
}

const DEG = Math.PI / 180;
const OTS_BACK = 10;
const OTS_SIDE = 10;
const OTS_HEIGHT = 1.55;
const MAX_HEIGHT = 4.4;
const MIN_SIDE = 2.2;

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
  /** Changing home is a scene change (bay ↔ battle), the only time the camera snaps. */
  setHome(preset: CameraPreset) {
    if (this.home !== preset) {
      this.home = preset;
      this.shot = null;
      this.snap = true;
    }
  }
  /** Trauma shake; `dir` biases the jolt along a world direction (the hit normal). */
  shake(amount: number, dir?: THREE.Vector3) {
    this.trauma = Math.min(1, this.trauma + amount);
    if (dir) this.shakeDir.copy(dir).normalize();
    else this.shakeDir.set(0, 0, 0);
  }
  /** Micro FOV punch (card staged: 36° → 35° for 60 ms). */
  kick(deg = -1, ms = 60) {
    this.kickAmount = deg;
    this.kickUntil = this.now + ms / 1000;
  }

  private frame(preset: CameraPreset, focus: THREE.Vector3 | null, s: StagePoints): number {
    const p = this.wantPos;
    const l = this.wantLook;
    const T = s.titan;
    const K = s.kaiju;
    const tall = Math.max(0, s.kaijuHeight - 10);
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
        l.copy(f);
        return 31;
      }
      case 'part_break': {
        const f = focus ?? this.tmp.set(K.x, s.kaijuHeight * 0.55, K.z);
        const k = Math.max(1, s.kaijuHeight / 9.5);
        p.set(Math.min(f.x, K.x - 1.5) - 4.5 * k, THREE.MathUtils.clamp(f.y * 0.3, 1.0, 3.2), Math.max(MIN_SIDE, f.z) + 6.5 * k);
        l.copy(f);
        return 28;
      }
      case 'titan_low': {
        p.set(T.x + 5.5, 1.0, T.z + 12.5);
        l.set(T.x + 1.2, 6.2, T.z);
        return 34;
      }
      case 'kaiju_low': {
        p.set(K.x - 8.5, 1.2, K.z + 10.5);
        l.set(K.x - 1, s.kaijuHeight * 0.58, K.z);
        return 38;
      }
      default: {
        // ots / ots_wide: bisect the Titan and the Kaiju so they land on the left and right thirds.
        const wide = preset === 'ots_wide';
        // Bigger Kaiju push the camera back so both silhouettes keep their thirds.
        const back = OTS_BACK + (wide ? 3.2 : 0) + tall * 0.55;
        const side = OTS_SIDE + (wide ? 1.4 : 0) + tall * 0.3;
        p.set(T.x - back, OTS_HEIGHT + (wide ? 0.25 : 0), T.z + side);
        const aT = Math.atan2(T.z - p.z, T.x - p.x);
        const aK = Math.atan2(K.z - p.z, K.x - 2.5 - p.x);
        // Bias a few degrees toward the Kaiju: the Titan is a cropped foreground mass, the Kaiju the subject.
        const yaw = (aT + aK) / 2 + 5 * DEG;
        const pitch = (14 + Math.min(2, tall * 0.35)) * DEG;
        const d = 20;
        l.set(p.x + Math.cos(yaw) * d, p.y + Math.tan(pitch) * d, p.z + Math.sin(yaw) * d);
        return wide ? 40 : 36;
      }
    }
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

  update(dtReal: number, _dtScene: number, s: StagePoints) {
    this.now += dtReal;
    if (this.shot && this.now > this.shot.until) this.shot = null;
    const preset = this.shot?.preset ?? this.home;
    const battle = preset !== 'bay';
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
    }

    // Slow drift: a few degrees of yaw / pitch around the locked frame (±4° budget), in real time.
    const t = this.now;
    const yaw = (Math.sin(t * 0.21) * 1.9 + Math.sin(t * 0.47 + 1.1) * 0.7) * DEG;
    const pitch = (Math.sin(t * 0.17 + 2.3) * 0.7 + Math.sin(t * 0.39) * 0.25) * DEG;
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
