import * as THREE from 'three';
import type { CinematicCue } from '../shared/protocol';

/**
 * Bullet-time clock. `base` is the resting scale for the current phase (0.10 in a combat turn,
 * 1.0 in the climax); card plays `burst` it up briefly, impacts freeze it with `hitstop`.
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

export type CameraPreset = CinematicCue['camera_preset'] | 'turntable' | 'sync_lock';

interface Shot {
  preset: CameraPreset;
  until: number;
  focus: THREE.Vector3 | null;
}

export interface StagePoints {
  titan: THREE.Vector3;
  kaiju: THREE.Vector3;
  kaijuHeight: number;
}

/** Heavy cinema camera: slow low-angle orbit by default, hard cuts to shot presets on cue. */
export class CameraDirector {
  /** Resting preset between shots. */
  home: CameraPreset = 'turntable';
  /** Slide the turntable subject left of centre (world units) to clear a side panel. */
  lookShift = 0;
  private shot: Shot | null = null;
  private now = 0;
  private orbit = 0.9;
  private trauma = 0;
  private pos = new THREE.Vector3(0, 6, 22);
  private look = new THREE.Vector3(0, 6, 0);
  private fov = 42;
  private snap = true;
  private wantPos = new THREE.Vector3();
  private wantLook = new THREE.Vector3();

  constructor(readonly camera: THREE.PerspectiveCamera) {}

  cut(preset: CameraPreset, seconds: number, focus?: THREE.Vector3, hard = true) {
    this.shot = { preset, until: this.now + seconds, focus: focus ? focus.clone() : null };
    this.snap = this.snap || hard;
  }
  release() {
    this.shot = null;
  }
  setHome(preset: CameraPreset) {
    if (this.home !== preset) {
      this.home = preset;
      this.snap = true;
    }
  }
  shake(amount: number) {
    this.trauma = Math.min(1, this.trauma + amount);
  }

  update(dtReal: number, dtScene: number, s: StagePoints) {
    this.now += dtReal;
    if (this.shot && this.now > this.shot.until) this.shot = null;
    const preset = this.shot?.preset ?? this.home;
    const focus = this.shot?.focus ?? null;
    // The orbit creeps in real time and sweeps faster as scene time speeds up.
    this.orbit += dtReal * 0.035 + dtScene * 0.12;
    const mid = s.titan.clone().lerp(s.kaiju, 0.5);
    let fov = 42;
    // Taller Kaiju need a wider lens; the arenas' props start just beyond the orbit radius.
    const tall = Math.max(0, s.kaijuHeight - 10);
    const p = this.wantPos;
    const l = this.wantLook;
    switch (preset) {
      case 'turntable': {
        const a = this.orbit * 2.2;
        const r = 23;
        p.set(s.titan.x + Math.sin(a) * r, 6.2 + Math.sin(a * 0.5) * 1.2, s.titan.z + Math.cos(a) * r);
        // Aim to the camera's right of the fighter so it sits left of the lobby panel.
        l.set(s.titan.x + Math.cos(a) * this.lookShift, 6.6, s.titan.z - Math.sin(a) * this.lookShift);
        fov = 40;
        break;
      }
      case 'low_angle_hero':
      case 'sync_lock': {
        p.set(s.titan.x + 2.5, 1.3, s.titan.z + 10.5);
        l.set(s.titan.x + 0.5, 7.2, s.titan.z);
        fov = preset === 'sync_lock' ? 34 : 46;
        break;
      }
      case 'target_part_zoom': {
        const f = focus ?? s.kaiju.clone().setY(s.kaijuHeight * 0.6);
        p.set(f.x - 5.5, Math.max(1.5, f.y - 1.5), f.z + 9.5);
        l.copy(f);
        fov = 36;
        break;
      }
      case 'over_shoulder': {
        p.set(s.titan.x - 6.5, 10.2, s.titan.z + 5.2);
        l.set(s.kaiju.x, s.kaijuHeight * 0.55, s.kaiju.z);
        fov = 44;
        break;
      }
      case 'climax_wide': {
        p.set(mid.x + Math.sin(this.orbit) * 3, 5.2, mid.z + 23.5);
        l.set(mid.x, 6.2 + tall * 0.25, mid.z);
        fov = 52 + tall * 0.8;
        break;
      }
      default: {
        // orbit_slow: a low arc on the audience side of the clash so giants tower over the lens.
        const a = Math.sin(this.orbit) * 0.5;
        const r = 23.5;
        p.set(mid.x + Math.sin(a) * r, 3.2 + Math.sin(this.orbit * 0.7) * 1.2, mid.z + Math.cos(a) * r);
        l.set(mid.x, 6.4 + tall * 0.25, mid.z);
        fov = 45 + tall * 0.9;
      }
    }
    if (this.snap) {
      this.pos.copy(p);
      this.look.copy(l);
      this.fov = fov;
      this.snap = false;
    } else {
      const k = Math.min(1, dtReal * 2.6);
      this.pos.lerp(p, k);
      this.look.lerp(l, k);
      this.fov += (fov - this.fov) * k;
    }
    // Handheld drift + trauma shake (always in real time so hits jolt even inside a hitstop).
    const t = this.now;
    const drift = new THREE.Vector3(Math.sin(t * 0.63) * 0.09 + Math.sin(t * 1.7) * 0.03, Math.sin(t * 0.47 + 1.3) * 0.07, Math.sin(t * 0.52 + 2.1) * 0.06);
    this.trauma = Math.max(0, this.trauma - dtReal * 1.7);
    const sh = this.trauma * this.trauma * 1.5;
    const jolt = new THREE.Vector3(Math.sin(t * 91.3), Math.sin(t * 77.1 + 1.7), Math.sin(t * 63.7 + 0.4)).multiplyScalar(sh);
    this.camera.position.copy(this.pos).add(drift).add(jolt);
    this.camera.lookAt(this.look.clone().addScaledVector(jolt, 0.4));
    this.camera.rotateZ(Math.sin(t * 83.0) * sh * 0.03);
    if (Math.abs(this.camera.fov - this.fov) > 0.01) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
  }
}
