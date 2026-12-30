// Combat effects by name. A slot plays the authored Effekseer effect when one is on disk
// (web/public/assets/vfx/<slot>.efkefc, see the README there) and a procedural one when it is not.
import * as THREE from 'three';
import { EffekseerLayer, type EfkHandle } from './EffekseerLayer';
import { Billows, Chunks, HotSparks, Shock } from './debris';
import type { Vfx } from './particles';
import { inUnit, unit } from './unit';

export const VFX_SLOTS = ['melee_clash', 'shield_grapple', 'part_break', 'chest_cannon', 'foot_dust'] as const;
export type VfxSlot = (typeof VFX_SLOTS)[number];

export interface VfxOpts { dir?: THREE.Vector3; scale?: number; /** sustained effects: seconds until they stop by themselves */ seconds?: number }
export interface VfxHandle { move(p: THREE.Vector3): void; stop(): void }

const MANIFEST = '/assets/vfx/vfx-manifest.json';
const UP = new THREE.Vector3(0, 1, 0);
const CHARCOAL = new THREE.Color(0x15161a), SOOT = new THREE.Color(0x2a2624);
/** Smoke off a wound: a shade lighter, or it disappears against a night sky. */
const ASH = new THREE.Color(0x4a4b50);
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const _pour = new THREE.Vector3();

export class VfxDirector {
  readonly group = new THREE.Group();
  readonly sparks = new HotSparks();
  readonly smoke = new Billows();
  readonly chunks = new Chunks();
  private shock = new Shock();
  private efk: EffekseerLayer;
  private speed = 1;
  private wounds: { at: () => THREE.Vector3; left: number; total: number; smoke: number; size: number; u: number }[] = [];
  private grinds = new Set<{ at: THREE.Vector3; dir?: THREE.Vector3; scale: number; left: number; owed: number; u: number }>();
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
    const h = this.efk.play(slot, at.clone().multiplyScalar(unit.s), o.dir, scale * unit.s);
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
    const g = { at: at.clone(), dir: dir?.clone(), scale: k, left: seconds, owed: 0, u: unit.s };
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
    // A few slabs the size of a truck, thrown high enough to be seen coming down.
    this.chunks.emit(at, { count: Math.round(5 * k), speed: 11, dir: UP, spread: 0.6, size: 1.15, life: 3.6 });
    this.shock.fire(at, null, 3.2 * k, 0.18, 0xffcf96, true);
    this.soft.flash(at, 0xffa860, 55, 0.35);
    this.plume(at, dir, 14, 1.35 * k, CHARCOAL, 0.72, 0.9);
    this.plume(at, UP, 7, 1.7 * k, SOOT, 0.6, 0.4, 3.4);
  }

  /** A torn socket keeps burning: thick charcoal smoke rolling off it, bits still dropping out of it. */
  smoulder(at: () => THREE.Vector3, seconds = 3, size = 1) {
    this.wounds.push({ at, left: seconds, total: seconds, smoke: 0, size, u: unit.s });
  }

  /** Something the size of a tower hits the deck: a wall of dust rolling outwards from under it. */
  collapse(at: THREE.Vector3, size: number) {
    const v = new THREE.Vector3();
    const n = 46;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rand(-0.15, 0.15), s = rand(5, 15) * size;
      v.set(Math.cos(a) * s, rand(0.4, 3.2), Math.sin(a) * s);
      this.smoke.emit(at.clone().addScaledVector(v, 0.12).setY(rand(0.2, 1.2)), v, this.ground, { size: rand(1.1, 2) * size, grow: 3, life: 3, alpha: 0.5, rise: 0.5 });
    }
    this.plume(at.clone().setY(1.5), UP, 12, 2.2 * size, SOOT, 0.55, 0, 3);
    this.shock.fire(at.clone().setY(0.14), UP, 15 * size, 0.8, this.ground.clone().multiplyScalar(1.3));
    this.chunks.emit(at.clone().setY(0.6), { count: 26, speed: 13, dir: UP, spread: 0.8, size: 0.6 });
  }

  /** Scene change: nothing airborne follows the fighters into the next room. */
  clear() {
    this.grinds.clear();
    this.wounds = [];
    for (const s of [this.sparks, this.smoke, this.chunks, this.shock]) s.clear();
  }

  /** Rubble on the lens side of `x` sinks away. */
  sweep(x: number) {
    this.chunks.sweep(x);
  }

  /** The reactor's muzzle: layered blast, square shockwave, backwash along the hull. */
  private chest_cannon(at: THREE.Vector3, dir: THREE.Vector3 | undefined, k: number): undefined {
    const d = dir ?? new THREE.Vector3(1, 0, 0);
    // The flare and pressure rings ride on the beam itself (see CannonBeam); this is what they kick up.
    this.sparks.emit(at, { count: 160, speed: 46 * k, dir: d, spread: 0.35, life: 0.5, width: 0.08, streak: 0.06, gravity: 2 });
    this.sparks.emit(at, { count: 90, speed: 20, dir: d.clone().negate(), spread: 0.85, life: 0.8 });
    this.soft.flash(at, 0xffe9cc, 55 * Math.min(1, k * 2), 0.9);
    const back = d.clone().negate().addScaledVector(UP, 0.3);
    this.plume(at, back, 10, 1.3 * k, SOOT, 0.45, 0.5);
    const foot = at.clone().setY(0.1).addScaledVector(d, -1);
    this.foot_dust(foot, undefined, 1.6 * k);
  }

  /** Two thousand tons on wet ground: a low skirt of dust or spray, and nothing bright. */
  private foot_dust(at: THREE.Vector3, _dir: THREE.Vector3 | undefined, k: number): undefined {
    const n = Math.round(16 * Math.min(2, 0.5 + k));
    const v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rand(-0.2, 0.2), s = rand(4, 7.5) * (0.5 + 0.5 * k);
      v.set(Math.cos(a) * s, rand(0.1, 0.9), Math.sin(a) * s);
      this.smoke.emit(at.clone().addScaledVector(v, 0.08).setY(0.2), v, this.ground, { size: 0.6 + 0.35 * k, grow: 3.4, life: 2.1, alpha: 0.42, rise: 0.2 });
    }
    // Spray thrown up round the ankle and falling back.
    this.sparksOfWater(at, k);
    this.shock.fire(at.clone().setY(0.12), UP, 3.2 + 2.6 * k, 0.55, this.ground.clone().multiplyScalar(1.1));
    this.chunks.emit(at.clone().setY(0.2), { count: Math.round(4 * k), speed: 6 * k + 2, dir: UP, spread: 0.7, size: 0.16 });
  }

  private sparksOfWater(at: THREE.Vector3, k: number) {
    const v = new THREE.Vector3();
    for (let i = 0; i < 5 * k; i++) {
      v.set(rand(-2, 2), rand(3, 6) * (0.5 + 0.5 * k), rand(-2, 2));
      this.smoke.emit(at.clone().setY(0.3), v, this.ground, { size: 0.45 + 0.2 * k, grow: 2.6, life: 1.3, alpha: 0.36, rise: -1.6 });
    }
  }

  // ------------------------------------------------------------------ building blocks

  /** A pressure ring rolling out over the ground. */
  ring(at: THREE.Vector3, size: number, seconds: number, color: THREE.ColorRepresentation) {
    this.shock.fire(at, UP, size, seconds, color);
  }

  /** Jets playing on the ground: dust and spray driven out flat from under them, for as long as they do. */
  wash(at: THREE.Vector3, k: number, dt: number) {
    for (let n = dt * 70 * Math.min(1.4, k); n > 0; n--) {
      if (n < 1 && Math.random() > n) break;
      const a = rand(0, Math.PI * 2), s = rand(6, 11);
      const v = new THREE.Vector3(Math.cos(a) * s, rand(0.2, 1.4), Math.sin(a) * s);
      this.smoke.emit(at.clone().addScaledVector(v, 0.07).setY(0.25), v, this.ground, { size: rand(0.7, 1.1), grow: 3.2, life: 1.6, alpha: 0.4, rise: 0.3 });
    }
  }

  /** `n` billows thrown along `dir`. */
  plume(at: THREE.Vector3, dir: THREE.Vector3 | undefined, n: number, size: number, color: THREE.Color, alpha: number, heat = 0, life = 2) {
    const v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      v.set(rand(-1, 1), rand(-0.5, 1), rand(-1, 1));
      if (dir) v.addScaledVector(dir, 1.2);
      this.smoke.emit(at.clone().addScaledVector(v, 0.35 * size), v.multiplyScalar(rand(1.5, 4) * size), color, { size, life, alpha, heat, rise: 0.9 });
    }
  }

  /** Steel dragged over paving: call it every frame while something skids. */
  skid(at: THREE.Vector3, dir: THREE.Vector3, dt: number) {
    if (Math.random() < dt * 60) this.sparks.emit(at, { count: 5, speed: 13, dir: dir.clone().addScaledVector(UP, 0.45).normalize(), spread: 0.35, life: 0.55 });
    // A bow wave of dust and spray piles up round the ankles and hangs there after they stop.
    if (Math.random() < dt * 48) this.smoke.emit(at, dir.clone().multiplyScalar(rand(2, 6)).setY(rand(0.3, 2.4)), this.ground, { size: rand(0.7, 1.2), grow: 3.2, life: 2.2, alpha: 0.46, rise: 0.3 });
  }

  /**
   * One clock for authored and procedural effects: 0.68 in bullet-time, 0 while the picture is frozen
   * (impact frames, lessons), 1 in the climax.
   */
  setSpeed(v: number) {
    this.speed = v;
    this.efk.setSpeed(v);
  }

  private grind(g: { at: THREE.Vector3; dir?: THREE.Vector3; scale: number; owed: number }, dt: number) {
    g.owed += dt * 420 * g.scale;
    const n = Math.floor(g.owed);
    g.owed -= n;
    // Molten metal: thrown off the contact in one direction, then pouring down to the paving.
    this.sparks.emit(g.at, { count: Math.ceil(n * 0.35), speed: 21, dir: g.dir, spread: 0.45, life: 0.7, gravity: 20 });
    this.sparks.emit(g.at, { count: Math.floor(n * 0.65), speed: 9, dir: _pour.copy(g.dir ?? UP).multiplyScalar(0.7).setY(-0.35).normalize(), spread: 0.5, life: 1.5, gravity: 26, width: 0.06, streak: 0.05 });
    if (Math.random() < dt * 7) this.shock.fire(g.at, null, rand(0.6, 1.2), 0.08, Math.random() < 0.35 ? 0xbfeaff : 0xffe9cf, true);
    if (Math.random() < dt * 14) this.soft.flash(g.at, 0xffe2c0, rand(10, 22), 0.08);
  }
  private bleed(w: { at: () => THREE.Vector3; left: number; total: number; smoke: number; size: number }, dt: number) {
    w.left -= dt;
    const k = Math.max(0, w.left / w.total);
    w.smoke += dt * (8 + 14 * k);
    for (; w.smoke >= 1; w.smoke--) {
      const p = w.at();
      this.smoke.emit(p, new THREE.Vector3(rand(-1, 1), rand(1.5, 3.4), rand(-1, 1)), Math.random() < 0.6 ? ASH : SOOT, { size: 0.95 * w.size, grow: 3.6, life: 2.6, alpha: 0.4 + 0.4 * k, rise: 1.7, heat: 0.7 * k * k });
    }
    if (Math.random() < dt * 5 * k) this.chunks.emit(w.at(), { count: 1, speed: 3, spread: 1, size: 0.4 });
    if (Math.random() < dt * 9 * k) this.sparks.emit(w.at(), { count: 5, speed: 5, spread: 1, life: 1.2 });
  }

  update(dtReal: number, camera: THREE.Camera) {
    const dt = Math.min(0.1, dtReal) * this.speed;
    for (const g of this.grinds) {
      g.left -= dt;
      if (g.left <= 0) {
        this.grinds.delete(g);
        continue;
      }
      inUnit(g.u, () => this.grind(g, dt));
    }
    for (const w of this.wounds) inUnit(w.u, () => this.bleed(w, dt));
    this.wounds = this.wounds.filter((w) => w.left > 0);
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
