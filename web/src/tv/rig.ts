import * as THREE from 'three';
import { findSockets, materialsOf, roleOf, type BaseLook, type ScultaAssetLoader } from '../assets/ScultaAssetLoader';
import type { Catalog, KaijuView, TitanAppearance } from '../shared/protocol';

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeOutBack = (t: number) => 1 + 2.7 * Math.pow(t - 1, 3) + 1.7 * Math.pow(t - 1, 2);

// ---------------------------------------------------------------------------------------------
// Battle-damage overlay: a procedural scorch layer injected into the Sculta PBR materials.
// The baked albedo / normal / wear textures stay untouched underneath it.
// ---------------------------------------------------------------------------------------------
const DAMAGE_GLSL = /* glsl */ `
uniform float uDamage;
uniform float uTime;
float kcHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float kcNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(kcHash(i), kcHash(i + vec2(1.0, 0.0)), f.x), mix(kcHash(i + vec2(0.0, 1.0)), kcHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
`;

function addDamageLayer(mat: THREE.MeshStandardMaterial, uniforms: { uDamage: { value: number }; uTime: { value: number } }) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uDamage = uniforms.uDamage;
    shader.uniforms.uTime = uniforms.uTime;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${DAMAGE_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float kcN = kcNoise(vMapUv * 7.0) * 0.7 + kcNoise(vMapUv * 23.0) * 0.3;
        float kcScorch = uDamage * smoothstep(0.95 - uDamage * 0.55, 1.0 - uDamage * 0.35, kcN);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.05 + vec3(0.012), kcScorch);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        float kcEdge = kcScorch * (1.0 - kcScorch) * 4.0;
        totalEmissiveRadiance += vec3(1.0, 0.26, 0.04) * kcEdge * (0.9 + 0.6 * sin(uTime * 6.0 + kcN * 40.0));`,
      );
  };
  mat.customProgramCacheKey = () => 'kc-damage-layer';
}

// ---------------------------------------------------------------------------------------------
// Crew Titan / Kaiju: chassis + modular attachments on named sockets, PBR tinting, damage.
// ---------------------------------------------------------------------------------------------
interface Mount {
  socket: string;
  mirror?: boolean;
}
interface Slot {
  asset: string;
  mounts: Mount[];
}
interface Mounted {
  sig: string;
  objects: THREE.Object3D[];
}

export class TitanRig {
  /** Positioned / yawed by the stage. */
  readonly group = new THREE.Group();
  /** Lunges, recoils and idle motion live on this inner pivot. */
  readonly pivot = new THREE.Group();
  /** Fired whenever a new part is bolted on mid-run (world position of the mount). */
  onBoltOn: (pos: THREE.Vector3, slot: string) => void = () => undefined;

  private chassis: THREE.Group | null = null;
  private chassisAsset = '';
  private sockets = new Map<string, THREE.Object3D>();
  private mounted = new Map<string, Mounted>();
  private arms: { r?: THREE.Object3D; l?: THREE.Object3D } = {};
  private queue: Promise<void> = Promise.resolve();
  private appearance: TitanAppearance | null = null;
  private spawning: { obj: THREE.Object3D; t: number; sx: number }[] = [];
  private uniforms = { uDamage: { value: 0 }, uTime: { value: 0 } };
  private damageTarget = 0;
  private attack = { t: 1, kind: 'slash' as 'slash' | 'guard' | 'fire' | 'cast' };
  private clock = 0;
  private built = false;

  constructor(private loader: ScultaAssetLoader, private catalog: Catalog) {
    this.group.add(this.pivot);
  }

  get ready() {
    return this.built;
  }

  /** Bring the rig in line with the crew's appearance. Calls are serialised; only changes rebuild. */
  apply(appearance: TitanAppearance, claimedStations: string[]): Promise<void> {
    this.queue = this.queue.then(() => this.sync(appearance, claimedStations)).catch((e) => console.error(e));
    return this.queue;
  }

  private desired(a: TitanAppearance, stations: string[]): Map<string, Slot> {
    const cos = this.catalog.cosmetics;
    const slots = new Map<string, Slot>();
    const crest = cos.head_crests.find((c) => c.id === a.head_crest);
    if (crest) slots.set('crest', { asset: crest.asset_id, mounts: [{ socket: crest.socket }] });
    const dorsal = cos.dorsal_mounts.find((c) => c.id === a.dorsal_mount);
    if (dorsal) slots.set('dorsal', { asset: dorsal.asset_id, mounts: [{ socket: dorsal.socket }] });
    for (const st of stations) {
      const options = cos.station_weapons.filter((w) => w.station === st);
      const w = options.find((o) => o.id === a.station_weapons[st]) ?? options[0];
      if (w) slots.set(`weapon:${st}`, { asset: w.asset_id, mounts: [{ socket: w.socket }] });
    }
    for (const id of a.visual_attachments) {
      const relic = this.catalog.relics.relics.find((r) => r.id === id);
      const trophy = cos.trophy_grafts.find((t) => t.id === id);
      if (relic) {
        const mounts = cos.relic_mounts.find((m) => m.relic === id)?.mounts ?? this.loader.info(relic.asset_id)?.mounts ?? [];
        slots.set(`attach:${id}`, { asset: relic.asset_id, mounts });
      } else if (trophy) {
        slots.set(`attach:${id}`, { asset: trophy.asset_id, mounts: [{ socket: trophy.socket }] });
      }
    }
    for (const id of a.evolution_tiers) {
      const evo = cos.evolution_tiers.find((e) => e.id === id);
      if (evo) slots.set(`evo:${id}`, { asset: evo.asset_id, mounts: [{ socket: evo.socket }] });
    }
    return slots;
  }

  private async sync(a: TitanAppearance, stations: string[]) {
    const cos = this.catalog.cosmetics;
    const chassisAsset = cos.chassis.find((c) => c.id === a.chassis_id)?.asset_id ?? cos.chassis[0].asset_id;
    const firstBuild = !this.built;
    if (chassisAsset !== this.chassisAsset) {
      const next = await this.loader.load(chassisAsset);
      if (this.chassis) this.pivot.remove(this.chassis);
      this.mounted.clear();
      this.chassis = next;
      this.chassisAsset = chassisAsset;
      this.sockets = findSockets(next);
      this.arms = { r: next.getObjectByName('arm_r'), l: next.getObjectByName('arm_l') };
      for (const m of materialsOf(next)) addDamageLayer(m, this.uniforms);
      this.pivot.add(next);
      if (!firstBuild) this.spawning.push({ obj: next, t: 0, sx: 1 });
    }
    const want = this.desired(a, stations);
    for (const [key, m] of this.mounted) {
      const w = want.get(key);
      if (!w || sig(w) !== m.sig) {
        for (const o of m.objects) o.removeFromParent();
        this.mounted.delete(key);
      }
    }
    for (const [key, slot] of want) {
      if (this.mounted.has(key)) continue;
      const objects: THREE.Object3D[] = [];
      for (const mount of slot.mounts) {
        const socket = this.sockets.get(mount.socket);
        if (!socket) {
          console.warn(`titan: chassis has no socket ${mount.socket} for ${slot.asset}`);
          continue;
        }
        const obj = await this.loader.load(slot.asset);
        const sx = mount.mirror ? -1 : 1;
        obj.scale.set(sx, 1, 1);
        for (const m of materialsOf(obj)) addDamageLayer(m, this.uniforms);
        socket.add(obj);
        objects.push(obj);
        if (!firstBuild) {
          this.spawning.push({ obj, t: 0, sx });
          obj.scale.set(sx * 0.001, 0.001, 0.001);
          this.onBoltOn(socket.getWorldPosition(new THREE.Vector3()), key);
        }
      }
      this.mounted.set(key, { sig: sig(slot), objects });
    }
    this.appearance = a;
    this.tint();
    this.built = true;
  }

  /** Lobby palette → PBR modulation. Baked albedo, normal and wear maps are never replaced. */
  private tint() {
    const a = this.appearance;
    if (!a) return;
    const cos = this.catalog.cosmetics;
    const hex = (list: { id: string; hex: string }[], id: string) => new THREE.Color(list.find((s) => s.id === id)?.hex ?? '#888888');
    const primary = hex(cos.hull_tints, a.color_palette.primary_tint);
    const secondary = hex(cos.hull_tints, a.color_palette.secondary_tint);
    const glow = hex(cos.glows, a.color_palette.glow);
    const finish = cos.finishes.find((f) => f.id === a.color_palette.finish) ?? { roughness_mul: 1, metalness_mul: 1 };
    let weathering = 0;
    let boost = 1;
    for (const id of a.evolution_tiers) {
      const evo = cos.evolution_tiers.find((e) => e.id === id);
      if (evo) {
        weathering = Math.max(weathering, evo.weathering);
        boost = Math.max(boost, evo.emissive_boost);
      }
    }
    const grime = new THREE.Color(0x3a2f26);
    for (const m of materialsOf(this.pivot)) {
      const base = m.userData.base as BaseLook | undefined;
      if (!base) continue;
      const role = roleOf(m);
      if (role === 'primary' || role === 'secondary') {
        m.color.copy(role === 'primary' ? primary : secondary).lerp(grime, weathering * 0.35);
        m.roughness = clamp01(base.roughness * finish.roughness_mul + weathering * 0.15);
        m.metalness = clamp01(base.metalness * finish.metalness_mul);
      } else if (role === 'glow') {
        m.color.copy(glow);
      }
      const glows = role === 'glow' || (role !== 'fixed' && base.emissive.getHex() !== 0);
      if (glows) {
        m.emissive.copy(glow);
        m.emissiveIntensity = base.emissiveIntensity * boost * (role === 'glow' ? 1.6 : 1.0);
      }
    }
  }

  /** 0 = pristine, 0.5 = below 66% hull, 1 = below 33% hull. */
  setDamage(level: number) {
    this.damageTarget = level;
  }
  get damage() {
    return this.uniforms.uDamage.value;
  }

  playAttack(kind: 'slash' | 'guard' | 'fire' | 'cast') {
    this.attack = { t: 0, kind };
  }

  /** World position of a socket (falls back to the chest height when the chassis lacks it). */
  anchor(socket: string, out = new THREE.Vector3()): THREE.Vector3 {
    const s = this.sockets.get(socket);
    if (s) return s.getWorldPosition(out);
    return this.group.getWorldPosition(out).add(new THREE.Vector3(0, 6.5, 0));
  }

  /** A random socket position, for battle-damage sparks and steam. */
  randomAnchor(out = new THREE.Vector3()): THREE.Vector3 {
    const all = [...this.sockets.values()];
    if (!all.length) return this.anchor('socket_chest', out);
    return all[Math.floor(Math.random() * all.length)].getWorldPosition(out);
  }

  /** `dtAction` runs in (hitstop-aware) real time, `dtScene` in bullet-time. */
  update(dtAction: number, dtScene: number) {
    this.clock += dtScene;
    this.uniforms.uTime.value += dtAction;
    this.uniforms.uDamage.value += (this.damageTarget - this.uniforms.uDamage.value) * Math.min(1, dtAction * 2.5);

    for (let i = this.spawning.length - 1; i >= 0; i--) {
      const s = this.spawning[i];
      s.t = Math.min(1, s.t + dtAction * 2.2);
      const k = Math.max(0.001, easeOutBack(s.t));
      s.obj.scale.set(s.sx * k, k, k);
      if (s.t >= 1) this.spawning.splice(i, 1);
    }

    // Idle: heavy breathing sway.
    const idle = Math.sin(this.clock * 1.3);
    this.pivot.position.set(0, idle * 0.06, 0);
    this.pivot.rotation.set(idle * 0.012, 0, Math.sin(this.clock * 0.9) * 0.01);
    let armR = Math.sin(this.clock * 1.1) * 0.05 - 0.15;
    let armL = Math.sin(this.clock * 1.1 + 1.4) * 0.05 - 0.15;

    const at = this.attack;
    if (at.t < 1) {
      at.t = Math.min(1, at.t + dtAction / 0.62);
      const t = at.t;
      const windup = clamp01(t / 0.3);
      const strike = clamp01((t - 0.3) / 0.18);
      const recover = clamp01((t - 0.55) / 0.45);
      const hit = strike * (1 - recover);
      if (at.kind === 'slash') {
        armR = -2.7 * windup + 2.1 * strike;
        armR = THREE.MathUtils.lerp(armR, -0.15, recover);
        this.pivot.position.z += 1.6 * hit;
        this.pivot.rotation.y = 0.35 * windup - 0.75 * strike + 0.4 * recover;
        this.pivot.rotation.x += 0.12 * hit;
      } else if (at.kind === 'guard') {
        armL = THREE.MathUtils.lerp(-0.15, -1.45, windup * (1 - recover));
        this.pivot.rotation.y = -0.25 * windup * (1 - recover);
        this.pivot.position.z -= 0.3 * hit;
      } else if (at.kind === 'fire') {
        this.pivot.rotation.x -= 0.16 * hit;
        this.pivot.position.z -= 0.9 * hit;
        armR = THREE.MathUtils.lerp(-0.15, -1.2, windup * (1 - recover));
      } else {
        armR = THREE.MathUtils.lerp(-0.15, -1.9, windup * (1 - recover));
        armL = THREE.MathUtils.lerp(-0.15, -1.9, windup * (1 - recover));
        this.pivot.position.y += 0.25 * windup * (1 - recover);
      }
    }
    if (this.arms.r) this.arms.r.rotation.x = armR;
    if (this.arms.l) this.arms.l.rotation.x = armL;
  }
}

function sig(s: Slot): string {
  return `${s.asset}|${s.mounts.map((m) => `${m.socket}${m.mirror ? '~' : ''}`).join(',')}`;
}

// ---------------------------------------------------------------------------------------------
// Enemy Kaiju: body + one separate textured Sculta mesh per breakable part on a named socket.
// ---------------------------------------------------------------------------------------------
interface PartRig {
  index: number;
  object: THREE.Object3D;
  socket: THREE.Object3D;
  broken: boolean;
  flash: number;
  mats: THREE.MeshStandardMaterial[];
}
interface Debris {
  object: THREE.Object3D;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  rest: boolean;
}

export class KaijuRig {
  readonly group = new THREE.Group();
  readonly pivot = new THREE.Group();
  id = '';
  /** Distance from the group origin to the Kaiju's nose along its facing axis. */
  reach = 8;
  height = 10;
  private body: THREE.Group | null = null;
  private parts = new Map<number, PartRig>();
  private debris: Debris[] = [];
  private bodyMats: THREE.MeshStandardMaterial[] = [];
  private bodyFlash = 0;
  private clock = 0;
  private strike = 1;
  private death = -1;
  private windup = 0;
  private enrage = 0;

  constructor(private loader: ScultaAssetLoader, private scene: THREE.Scene) {
    this.group.add(this.pivot);
  }

  async build(view: KaijuView) {
    const body = await this.loader.load(view.asset_id);
    const sockets = findSockets(body);
    const loaded = await Promise.all(view.parts.map((p) => this.loader.load(p.asset_id)));
    this.clear();
    this.body = body;
    this.id = view.id;
    this.bodyMats = materialsOf(body);
    this.pivot.add(body);
    view.parts.forEach((p, i) => {
      const socket = sockets.get(`socket_${p.socket}`);
      if (!socket) throw new Error(`kaiju ${view.id}: body has no socket_${p.socket}`);
      const object = loaded[i];
      const rig: PartRig = { index: p.index, object, socket, broken: false, flash: 0, mats: materialsOf(object) };
      this.parts.set(p.index, rig);
      if (p.broken) rig.broken = true;
      else socket.add(object);
    });
    const box = new THREE.Box3().setFromObject(this.pivot);
    this.reach = box.max.z;
    this.height = box.max.y;
    this.death = -1;
    this.strike = 1;
    this.windup = 0;
    this.enrage = view.phase2 ? 1 : 0;
    this.pivot.visible = true;
  }

  clear() {
    if (this.body) this.pivot.remove(this.body);
    for (const d of this.debris) d.object.removeFromParent();
    for (const p of this.parts.values()) p.object.removeFromParent();
    this.debris = [];
    this.parts.clear();
    this.body = null;
    this.id = '';
  }

  get alive() {
    return this.body !== null && this.death < 0;
  }

  partPos(index: number, out = new THREE.Vector3()): THREE.Vector3 {
    const p = this.parts.get(index);
    if (p && !p.broken) {
      const box = new THREE.Box3().setFromObject(p.object);
      if (!box.isEmpty()) return box.getCenter(out);
    }
    if (p) return p.socket.getWorldPosition(out);
    return this.corePos(out);
  }

  corePos(out = new THREE.Vector3()): THREE.Vector3 {
    return this.group.getWorldPosition(out).add(new THREE.Vector3(0, this.height * 0.5, 0));
  }

  /** Tear a part off: it keeps its world transform and becomes a tumbling physical chunk. */
  breakPart(index: number, awayFrom: THREE.Vector3): THREE.Vector3 | null {
    const p = this.parts.get(index);
    if (!p || p.broken) return null;
    p.broken = true;
    const pos = this.partPos(index);
    this.scene.attach(p.object);
    const dir = p.object.getWorldPosition(new THREE.Vector3()).sub(awayFrom).setY(0).normalize();
    const vel = dir.multiplyScalar(5 + Math.random() * 4).add(new THREE.Vector3((Math.random() - 0.5) * 3, 9 + Math.random() * 4, (Math.random() - 0.5) * 6));
    const spin = new THREE.Vector3((Math.random() - 0.5) * 7, (Math.random() - 0.5) * 7, (Math.random() - 0.5) * 7);
    this.debris.push({ object: p.object, vel, spin, rest: false });
    return pos;
  }

  /** Phase 2 limb regeneration: the chunk on the ground is reclaimed and re-mounted. */
  regenPart(index: number) {
    const p = this.parts.get(index);
    if (!p || !p.broken) return;
    this.debris = this.debris.filter((d) => d.object !== p.object);
    p.object.position.set(0, 0, 0);
    p.object.rotation.set(0, 0, 0);
    p.object.scale.setScalar(0.01);
    p.socket.add(p.object);
    p.broken = false;
    p.flash = 1.5;
  }

  hit(index: number | null) {
    const p = index === null ? undefined : this.parts.get(index);
    if (p) p.flash = 1;
    else this.bodyFlash = 1;
  }

  playStrike() {
    this.strike = 0;
  }
  playDeath() {
    if (this.death < 0) this.death = 0;
  }
  setEnraged(on: boolean) {
    this.enrage = on ? 1 : 0;
  }
  /** 0..1 progress of the bullet-time turn: the Kaiju slowly commits to its lunge. */
  setWindup(p: number) {
    this.windup = p;
  }

  update(dtAction: number, dtScene: number) {
    this.clock += dtScene;
    const breathe = Math.sin(this.clock * 1.6);
    const w = this.windup;
    let z = w * 1.6;
    let pitch = w * 0.1 + breathe * 0.012;
    let y = 0;
    let roll = Math.sin(this.clock * 0.8) * 0.015;
    if (this.strike < 1) {
      this.strike = Math.min(1, this.strike + dtAction / 0.5);
      const t = this.strike;
      const lunge = t < 0.3 ? t / 0.3 : 1 - (t - 0.3) / 0.7;
      z += lunge * 3.4;
      pitch += lunge * 0.22;
    }
    if (this.death >= 0) {
      this.death = Math.min(1, this.death + dtAction / 2.6);
      const t = this.death;
      roll += t * t * 1.25;
      y -= t * t * this.height * 0.28;
      z -= t * 2.5;
      if (t >= 1) this.pivot.visible = false;
    }
    this.pivot.position.set(0, y, z);
    this.pivot.rotation.set(pitch, 0, roll);
    this.pivot.scale.setScalar(1 + breathe * 0.006 + this.enrage * 0.03);

    const flashMats = (mats: THREE.MeshStandardMaterial[], f: number) => {
      for (const m of mats) {
        const base = m.userData.base as BaseLook;
        m.emissiveIntensity = base.emissiveIntensity * (1 + this.enrage * 0.8) + f * 3;
        if (base.emissive.getHex() === 0) m.emissive.setScalar(f > 0.01 ? 0.25 * f : 0);
      }
    };
    this.bodyFlash = Math.max(0, this.bodyFlash - dtAction * 5);
    flashMats(this.bodyMats, this.bodyFlash);
    for (const p of this.parts.values()) {
      p.flash = Math.max(0, p.flash - dtAction * 5);
      flashMats(p.mats, p.flash);
      if (!p.broken) {
        const target = 1 + Math.min(1, p.flash) * 0.1;
        const s = p.object.scale.x + (target - p.object.scale.x) * Math.min(1, dtAction * 10);
        p.object.scale.setScalar(s);
      }
    }

    // Detached parts: gravity, tumbling, bounce — in bullet-time, so they hang in the air.
    for (const d of this.debris) {
      if (d.rest) continue;
      d.vel.y -= 24 * dtScene;
      d.object.position.addScaledVector(d.vel, dtScene);
      d.object.rotation.x += d.spin.x * dtScene;
      d.object.rotation.y += d.spin.y * dtScene;
      d.object.rotation.z += d.spin.z * dtScene;
      const floor = 0.6;
      if (d.object.position.y < floor && d.vel.y < 0) {
        d.object.position.y = floor;
        d.vel.y *= -0.36;
        d.vel.x *= 0.6;
        d.vel.z *= 0.6;
        d.spin.multiplyScalar(0.5);
        if (Math.abs(d.vel.y) < 1.2) d.rest = true;
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Arena: textured Sculta terrain + props, swapped per wave.
// ---------------------------------------------------------------------------------------------
export class ArenaRig {
  readonly group = new THREE.Group();
  asset = '';
  private current: THREE.Group | null = null;
  private pending = '';

  constructor(private loader: ScultaAssetLoader) {}

  async set(asset: string) {
    if (asset === this.asset || asset === this.pending) return;
    this.pending = asset;
    const next = await this.loader.load(asset);
    if (this.pending !== asset) return;
    next.traverse((o) => {
      o.castShadow = false;
    });
    if (this.current) {
      this.group.remove(this.current);
      this.loader.evict(this.asset);
    }
    this.current = next;
    this.asset = asset;
    this.pending = '';
    this.group.add(next);
  }
}
