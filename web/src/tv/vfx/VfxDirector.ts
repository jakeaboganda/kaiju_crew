// Combat effects by name. A slot plays the authored Effekseer effect when one is on disk
// (web/public/assets/vfx/<slot>.efkefc, see the README there) and a procedural one when it is not.
import * as THREE from 'three';
import { EffekseerLayer, type EfkHandle } from './EffekseerLayer';
import { Billows, Chunks, Glints, HotSparks, scatterDir, Shock } from './debris';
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
  /** Indoors with the air scrubbed: no smoke, no dust. Light and sparks still work. */
  set clean(on: boolean) {
    if (on && !this.smoke.off) this.smoke.clear();
    this.smoke.off = on;
  }
  readonly chunks = new Chunks();
  private shock = new Shock();
  private glints = new Glints();
  /** Burning pieces in the air, each dragging fire behind it. */
  private comets: { at: THREE.Vector3; v: THREE.Vector3; left: number; size: number; owed: number; u: number }[] = [];
  /** What is still to come, on the effects' own clock: a frozen frame holds it too. */
  private cues: { left: number; f: () => void; u: number }[] = [];
  private efk: EffekseerLayer;
  private speed = 1;
  private wounds: { at: () => THREE.Vector3; left: number; total: number; smoke: number; size: number; u: number }[] = [];
  private grinds = new Set<{ at: THREE.Vector3; dir?: THREE.Vector3; scale: number; left: number; owed: number; u: number }>();
  /** The colour of whatever the ground is covered in: spray, wet dust or ash. */
  readonly ground = new THREE.Color(0x5b7184);
  readonly played: Record<string, number> = {};

  constructor(renderer: THREE.WebGLRenderer, private soft: Vfx) {
    this.efk = new EffekseerLayer(renderer);
    this.group.add(this.sparks.mesh, this.smoke.mesh, this.chunks.mesh, this.shock.group, this.glints.group);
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
    if (slot === 'foot_dust' && this.smoke.off) return { move: () => undefined, stop: () => undefined };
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
    this.sparks.emit(at, { count: Math.round(70 * k), speed: 26 * k, dir, spread: 0.75, life: 0.75, width: 0.05 });
    this.sparks.emit(at, { count: Math.round(50 * k), speed: 40 * k, dir, spread: 0.3, life: 0.3, width: 0.09, streak: 0.07, gravity: 4 });
    this.shock.fire(at, null, 1.3 * k, 0.12, 0xff9c4a, true);
    this.soft.flash(at, 0xffb060, 30 * k, 0.22);
    this.chunks.emit(at, { count: Math.round(5 * k), speed: 11, dir, size: 0.28 });
    this.plume(at, dir, 4, 0.8 * k, CHARCOAL, 0.35);
    this.squib(at, dir, 0.5 * k);
    this.glint(at, 2.6 * k, 0xffb35c, 0.3);
    if (k > 0.9) this.fireball(at, 0.5 * k, dir);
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
    this.sparks.emit(at, { count: Math.round(80 * k), speed: 26, dir, spread: 0.9, life: 1.1, width: 0.055 });
    // Embers: slow, light, long-lived.
    this.sparks.emit(at, { count: Math.round(70 * k), speed: 6, spread: 1, life: 2.6, width: 0.045, gravity: 0.6, streak: 0.02 });
    this.chunks.emit(at, { count: Math.round(22 * k), speed: 15, dir, spread: 0.8, size: 0.55 });
    // A few slabs the size of a truck, thrown high enough to be seen coming down.
    this.chunks.emit(at, { count: Math.round(5 * k), speed: 11, dir: UP, spread: 0.6, size: 1.15, life: 3.6 });
    this.shock.fire(at, null, 1.8 * k, 0.16, 0xff9040, true);
    this.soft.flash(at, 0xff9a50, 34, 0.35);
    this.plume(at, UP, 7, 1.7 * k, SOOT, 0.6, 0.4, 3.4);
    this.fireball(at, 1.25 * k, dir);
    this.squib(at, UP, 0.8 * k);
    this.comet(at, dir ?? UP, 5, 13, 0.34 * k);
    this.glint(at, 5 * k, 0xffb35c, 0.4);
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
    this.comets = [];
    this.cues = [];
    for (const s of [this.sparks, this.smoke, this.chunks, this.shock, this.glints]) s.clear();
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

  // ------------------------------------------------------------------ the fireworks department
  // Miniature work, the way the rubber-suit shows do it: petrol, squibs, coloured smoke and a star filter.

  /** Petrol going up: it swells yellow, rolls over orange and leaves its own black smoke. */
  fireball(at: THREE.Vector3, size: number, dir?: THREE.Vector3) {
    const v = new THREE.Vector3(), n = Math.round(9 + 7 * Math.min(2, size));
    for (let i = 0; i < n; i++) {
      scatterDir(dir, 0.85, v);
      v.y = Math.abs(v.y) * 0.9 + 0.25;
      const s = rand(1.2, 4.4) * size;
      this.smoke.emit(at.clone().addScaledVector(v, 0.3 * size), v.multiplyScalar(s), CHARCOAL, { size: rand(0.55, 0.95) * size, grow: 2.5, life: rand(0.9, 1.5), alpha: 0.96, rise: 1.5 * size, fire: rand(0.42, 0.62) });
    }
    this.soft.flash(at, 0xff8a30, 18 * Math.min(1.6, size), 0.4);
  }

  /** A charge under the armour: a fan of gold that arcs over and rains down. */
  squib(at: THREE.Vector3, dir: THREE.Vector3 | undefined, k: number) {
    const d = (dir ?? UP).clone().multiplyScalar(0.7).addScaledVector(UP, 0.8).normalize();
    this.sparks.emit(at, { count: Math.round(75 * k), speed: 17 * Math.sqrt(k), dir: d, spread: 0.42, life: 1.5, width: 0.05, gravity: 17, streak: 0.06 });
  }

  /** One charge after another over something that is about to go. */
  squibs(where: () => THREE.Vector3, n: number, seconds: number, k: number, pop?: (i: number) => void) {
    for (let i = 0; i < n; i++) this.after((i / n) * seconds, () => {
      const p = where();
      this.squib(p, undefined, k);
      this.fireball(p, 0.5 * k);
      this.glint(p, 1.8 * k, 0xffe2b0, 0.2);
      pop?.(i);
    });
  }

  /** Burning pieces thrown high, trailing fire and smoke all the way down. */
  comet(at: THREE.Vector3, dir: THREE.Vector3, n: number, speed: number, size: number) {
    for (let i = 0; i < n; i++) {
      const v = scatterDir(dir, 0.75).multiplyScalar(speed * rand(0.6, 1.1));
      v.y = Math.abs(v.y) * 0.8 + speed * 0.55;
      this.comets.push({ at: at.clone(), v, left: rand(1, 1.7), size, owed: 0, u: unit.s });
    }
  }

  /** The star that winks off a blade, a visor or a hit. */
  glint(at: THREE.Vector3, size: number, color: THREE.ColorRepresentation, seconds = 0.35) {
    this.glints.fire(at, size, seconds, color, false, rand(-0.15, 0.15));
  }

  /** The cut itself: one bright line right across whatever was cut, `turn` radians from level. */
  slash(at: THREE.Vector3, length: number, color: THREE.ColorRepresentation, turn: number, seconds = 0.34) {
    this.glints.fire(at, length, seconds, color, true, turn);
  }

  /** Smoke in somebody's own colour, let off behind them as they land or strike their pose. */
  colours(at: THREE.Vector3, color: THREE.ColorRepresentation, size: number, n = 9) {
    // Smoke is lit, not lit up: the colour at about half its strength.
    const c = new THREE.Color(color).multiplyScalar(0.62), v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      v.set(rand(0.2, 1.2), rand(0.9, 2.6), rand(-1.4, 1.4)).multiplyScalar(1.7 * size);
      this.smoke.emit(at.clone().addScaledVector(v, 0.12), v, c, { size: rand(0.5, 0.8) * size, grow: 3.1, life: 1.9, alpha: 0.62, rise: 0.7 * size });
    }
  }

  /** The end of a monster: a wall of fire as wide as it was, three charges deep, with burning bits raining out of it. */
  detonate(at: THREE.Vector3, size: number, boom?: (i: number) => void) {
    const blasts: [number, number, number, number][] = [[0, 0, 0.35, 1.7], [0.16, -1, 0.2, 1.35], [0.26, 1, 0.22, 1.35], [0.5, 0.15, 0.75, 1.9]];
    blasts.forEach(([t, side, up, k], i) => this.after(t, () => {
      const p = at.clone().add(new THREE.Vector3(0, up * 5 * size, side * 4.2 * size));
      this.fireball(p, k * 1.7 * size, UP);
      this.squib(p, UP, 1.6 * size);
      this.comet(p, UP, i ? 3 : 6, 17 * size, 0.45 * size);
      this.shock.fire(p, null, 6 * size, 0.3, 0xffb060, true);
      if (!i) this.ring(at.clone().setY(0.15), 22 * size, 1.1, 0xff9a50);
      boom?.(i);
    }));
    this.chunks.emit(at.clone().setY(1), { count: 30, speed: 17 * size, dir: UP, spread: 0.75, size: 0.7 * size, life: 4 });
  }

  private after(seconds: number, f: () => void) {
    if (seconds <= 0) f();
    else this.cues.push({ left: seconds, f, u: unit.s });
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
    for (const c of this.cues) if ((c.left -= dt) <= 0) inUnit(c.u, c.f);
    this.cues = this.cues.filter((c) => c.left > 0);
    for (const c of this.comets) inUnit(c.u, () => {
      c.left -= dt;
      c.v.y -= 15 * dt;
      c.at.addScaledVector(c.v, dt);
      if (c.at.y < 0.1) c.left = 0;
      for (c.owed += dt * 34; c.owed >= 1; c.owed--) this.smoke.emit(c.at, _pour.copy(c.v).multiplyScalar(0.12), CHARCOAL, { size: c.size * rand(0.7, 1.1), grow: 2.4, life: 0.75, alpha: 0.85, rise: 0.4, fire: 0.45 });
      if (Math.random() < dt * 30) this.sparks.emit(c.at, { count: 2, speed: 2, life: 0.6, width: 0.04 });
    });
    this.comets = this.comets.filter((c) => c.left > 0);
    for (const t of this.timers) if ((t.left -= dt) <= 0 && t.h.exists) t.h.stopRoot();
    this.timers = this.timers.filter((t) => t.left > 0);
    this.sparks.update(dt);
    this.smoke.update(dt);
    this.chunks.update(dt);
    this.shock.update(dt, camera);
    this.glints.update(dt, camera);
    // Effekseer scales by each handle's own speed.
    this.efk.update(Math.min(0.1, dtReal));
  }

  /** After the composer has put the tone-mapped frame on the canvas. */
  draw(camera: THREE.PerspectiveCamera) {
    this.efk.draw(camera);
  }
}
