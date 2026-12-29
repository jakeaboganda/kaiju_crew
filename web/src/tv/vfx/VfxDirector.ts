// Combat effects by name. A slot plays the authored Effekseer effect when one is on disk
// (web/public/assets/vfx/<slot>.efkefc, see the README there) and a procedural one when it is not.
import * as THREE from 'three';
import { EffekseerLayer, type EfkHandle } from './EffekseerLayer';
import { Billows, Chunks, HotSparks, Shock } from './debris';
import type { Vfx } from './particles';

export const VFX_SLOTS = ['melee_clash', 'shield_grapple', 'part_break', 'chest_cannon', 'foot_dust'] as const;
export type VfxSlot = (typeof VFX_SLOTS)[number];

export interface VfxOpts { dir?: THREE.Vector3; scale?: number; /** sustained effects: seconds until they stop by themselves */ seconds?: number }
export interface VfxHandle { move(p: THREE.Vector3): void; stop(): void }

const MANIFEST = '/assets/vfx/vfx-manifest.json';
const UP = new THREE.Vector3(0, 1, 0);
const CHARCOAL = new THREE.Color(0x15161a), SOOT = new THREE.Color(0x2a2624);
const rand = (a: number, b: number) => a + Math.random() * (b - a);

export class VfxDirector {
  readonly group = new THREE.Group();
  readonly sparks = new HotSparks();
  readonly smoke = new Billows();
  private chunks = new Chunks();
  private shock = new Shock();
  private efk: EffekseerLayer;
  private speed = 1;
  private grinds = new Set<{ at: THREE.Vector3; dir?: THREE.Vector3; scale: number; left: number; owed: number }>();
  /** The colour of whatever the ground is covered in: spray, wet dust or ash. */
  readonly ground = new THREE.Color(0x5b7184);
  readonly played: Record<string, number> = {};

  constructor(renderer: THREE.WebGLRenderer, private soft: Vfx) {
    this.efk = new EffekseerLayer(renderer);
    this.group.add(this.sparks.mesh, this.smoke.mesh, this.chunks.mesh, this.shock.group);
  }

  /** Read the manifest; the WASM runtime is fetched only if it lists an effect. */
  async load(note: (e: unknown) => void) {
    try {
      const res = await fetch(MANIFEST);
      if (!res.ok) return;
      const listed = ((await res.json()).slots ?? {}) as Record<string, { file: string; scale?: number }>;
      const files = Object.fromEntries(Object.entries(listed).filter(([k]) => (VFX_SLOTS as readonly string[]).includes(k)));
      if (Object.keys(files).length) await this.efk.load(files);
    } catch (e) {
      // A broken effect file costs that effect, never the fight: its slot stays procedural.
      note(e);
    }
  }

  /** Which slots play an authored file and which are procedural. */
  sources(): Record<string, 'effekseer' | 'procedural'> {
    return Object.fromEntries(VFX_SLOTS.map((s) => [s, this.efk.has(s) ? 'effekseer' : 'procedural']));
  }
  get state() {
    return { sources: this.sources(), speed: this.speed, effekseer: this.efk.playing, played: { ...this.played } };
  }

  play(slot: VfxSlot, at: THREE.Vector3, o: VfxOpts = {}): VfxHandle {
    this.played[slot] = (this.played[slot] ?? 0) + 1;
    const scale = o.scale ?? 1;
    const h = this.efk.play(slot, at, o.dir, scale);
    if (h) return this.sustain(h, o.seconds);
    return this[slot](at, o.dir, scale, o.seconds) ?? { move: () => undefined, stop: () => undefined };
  }

  private timers: { h: EfkHandle; left: number }[] = [];
  private sustain(h: EfkHandle, seconds?: number): VfxHandle {
    if (seconds) this.timers.push({ h, left: seconds });
    return { move: (p) => h.exists && h.setLocation(p.x, p.y, p.z), stop: () => h.exists && h.stopRoot() };
  }

  // ------------------------------------------------------------------ procedural stand-ins

  /** Steel into armour: a white-hot fan along the blow, a flash, a little smoke. */
  private melee_clash(at: THREE.Vector3, dir: THREE.Vector3 | undefined, k: number): undefined {
    this.sparks.emit(at, { count: Math.round(130 * k), speed: 26 * k, dir, spread: 0.75, life: 0.75, width: 0.055 });
    this.sparks.emit(at, { count: Math.round(50 * k), speed: 40 * k, dir, spread: 0.3, life: 0.3, width: 0.09, streak: 0.07, gravity: 4 });
    this.shock.fire(at, null, 2.1 * k, 0.14, 0xffe6c4, true);
    this.soft.flash(at, 0xffd9a8, 45 * k, 0.22);
    this.chunks.emit(at, { count: Math.round(5 * k), speed: 11, dir, size: 0.28 });
    this.plume(at, dir, 4, 0.8 * k, CHARCOAL, 0.35);
  }

  /** Claws grinding on a braced shield, for as long as they are locked together. */
  private shield_grapple(at: THREE.Vector3, dir: THREE.Vector3 | undefined, k: number, seconds = 0.45): VfxHandle {
    const g = { at: at.clone(), dir: dir?.clone(), scale: k, left: seconds, owed: 0 };
    this.grinds.add(g);
    this.shock.fire(at, dir ?? null, 2.8 * k, 0.25, 0x5f8494);
    return { move: (p) => void g.at.copy(p), stop: () => void this.grinds.delete(g) };
  }

  /** Something the size of a house comes off: soot, embers, chunks. */
  private part_break(at: THREE.Vector3, dir: THREE.Vector3 | undefined, k: number): undefined {
    this.sparks.emit(at, { count: Math.round(170 * k), speed: 24, dir, spread: 0.9, life: 1.1, width: 0.06 });
    // Embers: slow, light, long-lived.
    this.sparks.emit(at, { count: Math.round(70 * k), speed: 6, spread: 1, life: 2.6, width: 0.045, gravity: 0.6, streak: 0.02 });
    this.chunks.emit(at, { count: Math.round(22 * k), speed: 15, dir, spread: 0.8, size: 0.55 });
    this.shock.fire(at, null, 3.2 * k, 0.18, 0xffcf96, true);
    this.soft.flash(at, 0xffa860, 55, 0.35);
    this.plume(at, dir, 14, 1.35 * k, CHARCOAL, 0.72, 0.9);
  }

  /** The reactor's muzzle: layered blast, square shockwave, backwash along the hull. */
  private chest_cannon(at: THREE.Vector3, dir: THREE.Vector3 | undefined, k: number): undefined {
    const d = dir ?? new THREE.Vector3(1, 0, 0);
    this.shock.fire(at, null, 8 * k, 0.4, 0xfff2dc, true);
    this.shock.fire(at, d, 9 * k, 0.5, 0xcfe4ee);
    this.shock.fire(at.clone().addScaledVector(d, 2.5), d, 5.5 * k, 0.4, 0xffe2bd);
    this.sparks.emit(at, { count: 160, speed: 46 * k, dir: d, spread: 0.35, life: 0.5, width: 0.08, streak: 0.06, gravity: 2 });
    this.sparks.emit(at, { count: 90, speed: 20, dir: d.clone().negate(), spread: 0.85, life: 0.8 });
    this.soft.flash(at, 0xffe9cc, 55, 0.9);
    const back = d.clone().negate().addScaledVector(UP, 0.3);
    this.plume(at, back, 10, 1.3 * k, SOOT, 0.45, 0.5);
    const foot = at.clone().setY(0.1).addScaledVector(d, -1);
    this.foot_dust(foot, undefined, 1.6 * k);
  }

  /** Two thousand tons on wet ground: a low skirt of dust or spray, and nothing bright. */
  private foot_dust(at: THREE.Vector3, _dir: THREE.Vector3 | undefined, k: number): undefined {
    const n = Math.round(11 * Math.min(2, 0.5 + k));
    const v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rand(-0.2, 0.2), s = rand(4, 7.5) * (0.5 + 0.5 * k);
      v.set(Math.cos(a) * s, rand(0.1, 0.9), Math.sin(a) * s);
      this.smoke.emit(at.clone().addScaledVector(v, 0.08).setY(0.2), v, this.ground, { size: 0.45 + 0.25 * k, grow: 3.4, life: 1.5, alpha: 0.3, rise: 0.15 });
    }
    this.shock.fire(at.clone().setY(0.12), UP, 3.2 + 2.6 * k, 0.55, this.ground.clone().multiplyScalar(1.1));
    this.chunks.emit(at.clone().setY(0.2), { count: Math.round(4 * k), speed: 6 * k + 2, dir: UP, spread: 0.7, size: 0.16 });
  }

  // ------------------------------------------------------------------ building blocks

  /** `n` billows thrown along `dir`. */
  plume(at: THREE.Vector3, dir: THREE.Vector3 | undefined, n: number, size: number, color: THREE.Color, alpha: number, heat = 0) {
    const v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      v.set(rand(-1, 1), rand(-0.5, 1), rand(-1, 1));
      if (dir) v.addScaledVector(dir, 1.2);
      this.smoke.emit(at.clone().addScaledVector(v, 0.35 * size), v.multiplyScalar(rand(1.5, 4) * size), color, { size, life: 2, alpha, heat, rise: 0.9 });
    }
  }

  /** Steel dragged over paving: call it every frame while something skids. */
  skid(at: THREE.Vector3, dir: THREE.Vector3, dt: number) {
    if (Math.random() < dt * 60) this.sparks.emit(at, { count: 5, speed: 13, dir: dir.clone().addScaledVector(UP, 0.45).normalize(), spread: 0.35, life: 0.55 });
    if (Math.random() < dt * 22) this.smoke.emit(at, dir.clone().multiplyScalar(3), this.ground, { size: 0.6, grow: 3, life: 1.2, alpha: 0.32, rise: 0.4 });
  }

  /**
   * One clock for authored and procedural effects: 0.68 in bullet-time, 0 while the picture is frozen
   * (impact frames, lessons), 1 in the climax.
   */
  setSpeed(v: number) {
    this.speed = v;
    this.efk.setSpeed(v);
  }

  update(dtReal: number, camera: THREE.Camera) {
    const dt = Math.min(0.1, dtReal) * this.speed;
    for (const g of this.grinds) {
      g.left -= dt;
      if (g.left <= 0) {
        this.grinds.delete(g);
        continue;
      }
      g.owed += dt * 260 * g.scale;
      const n = Math.floor(g.owed);
      g.owed -= n;
      this.sparks.emit(g.at, { count: n, speed: 20, dir: g.dir, spread: 0.8, life: 0.55 });
      if (Math.random() < dt * 7) this.shock.fire(g.at, null, rand(0.6, 1.2), 0.08, Math.random() < 0.35 ? 0xbfeaff : 0xffe9cf, true);
      if (Math.random() < dt * 14) this.soft.flash(g.at, 0xffe2c0, rand(10, 22), 0.08);
    }
    for (const t of this.timers) if ((t.left -= dt) <= 0 && t.h.exists) t.h.stopRoot();
    this.timers = this.timers.filter((t) => t.left > 0);
    this.sparks.update(dt);
    this.smoke.update(dt);
    this.chunks.update(dt);
    this.shock.update(dt, camera);
    // Effekseer scales by each handle's own speed.
    this.efk.update(Math.min(0.1, dtReal));
  }

  /** After the composer has put the tone-mapped frame on the canvas. */
  draw(camera: THREE.PerspectiveCamera) {
    this.efk.draw(camera);
  }
}
