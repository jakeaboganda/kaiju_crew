import * as THREE from 'three';
import { findSockets, materialsOf, roleOf, type BaseLook, type ScultaAssetLoader } from '../assets/ScultaAssetLoader';
import type { Catalog, KaijuView, TitanAppearance } from '../shared/protocol';
import { applyPaintTo, type Paint } from './paint';
import {
  MESHY_BODIES, MESHY_PARTS, SkeletalBody, addVentGlow, aimBone, boneBounds, boneSocket, loadJawArmor, loadMeshyCharacter, loadWhipTail, resetPose, rotateWorld,
  type MeshyCharacter, type Motion,
} from './skeletal';

const UP = new THREE.Vector3(0, 1, 0);
const lerp = THREE.MathUtils.lerp;

/** Map a four-beat strike clock onto a clip: wind-up by the end of the coil, blow at contact. */
function beatTime(t: number, m: Motion, held: number): number {
  if (t < BEAT.coil) return lerp(Math.max(0, m.wind - 0.3 * (1 - held)), m.wind, easeOutCubic(t / BEAT.coil));
  if (t < CONTACT) return lerp(m.wind, m.contact, Math.pow((t - BEAT.coil) / BEAT.snap, 2));
  return Math.min(m.duration, m.contact + (t - CONTACT));
}

// Where each Sculta chassis socket lives on the Mixamo skeleton. Offsets are kept relative to the
// matching body region so attachments sit on the new silhouette rather than at absolute heights.
type Region = 'head' | 'chest' | 'waist' | 'hips' | 'shoulder' | 'calf' | 'hand';
const regionOf = (name: string): Region =>
  /weapon_|fist_/.test(name) ? 'hand' : /head|crown|halo/.test(name) ? 'head' : /shoulder/.test(name) ? 'shoulder' : /calf/.test(name) ? 'calf' : /hips/.test(name) ? 'hips' : /flank/.test(name) ? 'waist' : 'chest';
/** Region anchors on the Sculta jaeger chassis (10 units tall). */
const SCULTA_ANCHOR: Record<Exclude<Region, 'hand'>, THREE.Vector3> = {
  head: new THREE.Vector3(0, 9.3, 0.2),
  chest: new THREE.Vector3(0, 7.0, 0),
  waist: new THREE.Vector3(0, 5.6, 0),
  hips: new THREE.Vector3(0, 4.6, 0),
  shoulder: new THREE.Vector3(2.6, 7.6, 0),
  calf: new THREE.Vector3(1.3, 1.9, 0),
};
const SCULTA_HALF_DEPTH = 1.75;

function retargetSockets(ref: THREE.Object3D, char: MeshyCharacter): Map<string, THREE.Object3D> {
  // Drop sockets (and whatever was bolted to them) from an earlier build of this character.
  const stale: THREE.Object3D[] = [];
  char.root.traverse((o) => {
    if (o.userData.kcSocket) stale.push(o);
  });
  for (const o of stale) o.removeFromParent();
  resetPose(char);
  ref.updateMatrixWorld(true);
  const refInv = new THREE.Matrix4().copy(ref.matrixWorld).invert();
  const rootInv = new THREE.Matrix4().copy(char.root.matrixWorld).invert();
  const rootQuat = char.root.getWorldQuaternion(new THREE.Quaternion());
  const at = (bone: string) => char.bones.get(bone)!.getWorldPosition(new THREE.Vector3()).applyMatrix4(rootInv);
  const mid = (a: string, b: string) => at(a).lerp(at(b), 0.5);
  const depth = char.half.z / SCULTA_HALF_DEPTH;
  const out = new Map<string, THREE.Object3D>();
  for (const [name, socket] of findSockets(ref)) {
    const ps = socket.getWorldPosition(new THREE.Vector3()).applyMatrix4(refInv);
    const left = /_l$/.test(name) || (!/_r$/.test(name) && ps.x > 0.5);
    const side = left ? 'Left' : 'Right';
    const region = regionOf(name);
    let bone: string;
    let pos: THREE.Vector3;
    let quat = rootQuat.clone();
    if (region === 'hand') {
      // Sculta arms hang straight down (-Y) with the weapon facing +Z; carry that frame onto the hand.
      bone = `${side}Hand`;
      const hand = at(bone);
      const along = hand.clone().sub(at(`${side}ForeArm`)).normalize();
      const z = new THREE.Vector3(0, 0, 1);
      const y = along.clone().negate();
      const x = new THREE.Vector3().crossVectors(y, z).normalize();
      z.crossVectors(x, y).normalize();
      const basis = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
      const extra = /weapon/.test(name) ? 0.35 : 0.1;
      pos = hand.addScaledVector(along, extra);
      quat = rootQuat.clone().multiply(basis);
    } else {
      const anchorS = SCULTA_ANCHOR[region].clone();
      if (region === 'shoulder' || region === 'calf') anchorS.x *= ps.x < 0 ? -1 : 1;
      const d = ps.clone().sub(anchorS);
      let anchorM: THREE.Vector3;
      if (region === 'head') {
        bone = 'Head';
        anchorM = mid('Head', 'HeadTop_End');
      } else if (region === 'chest') {
        bone = 'Spine2';
        anchorM = at('Spine2');
        d.z *= depth;
      } else if (region === 'waist') {
        bone = 'Spine';
        anchorM = at('Spine');
        d.z *= depth;
      } else if (region === 'hips') {
        bone = 'Hips';
        anchorM = at('Hips');
        d.z *= depth;
      } else if (region === 'shoulder') {
        const s2 = ps.x > 0 ? 'Left' : 'Right';
        bone = `${s2}Shoulder`;
        anchorM = at(`${s2}Arm`);
        d.y += 0.5;
      } else {
        const s2 = ps.x > 0 ? 'Left' : 'Right';
        bone = `${s2}Leg`;
        anchorM = mid(`${s2}Leg`, `${s2}Foot`);
      }
      pos = anchorM.add(d);
    }
    const made = boneSocket(char.bones.get(bone)!, name, char.root.localToWorld(pos), quat);
    made.userData.kcSocket = true;
    out.set(name, made);
  }
  return out;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeOutBack = (t: number) => 1 + 2.7 * Math.pow(t - 1, 3) + 1.7 * Math.pow(t - 1, 2);
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

/** Relic / trophy / reactor emissives never exceed this, so the silhouette stays readable. */
export const EMISSIVE_CAP = 0.85;

/**
 * Weight beats shared by every strike (seconds of action time; hitstop freezes them at contact):
 * coil anticipation → explosive snap → [hitstop at contact] → heavy recovery.
 */
export const BEAT = { coil: 0.14, snap: 0.09, recover: 0.26 };
export const CONTACT = BEAT.coil + BEAT.snap;
const HIP_DROP = 0.35;

/** Under-damped spring: a heavy mass that overshoots once and settles. */
class Spring {
  x = 0;
  v = 0;
  constructor(private omega: number, private zeta: number) {}
  kick(v: number) {
    this.v += v;
  }
  update(dt: number, target = 0): number {
    // Sub-step so a long frame cannot blow the integration up.
    let left = Math.min(dt, 0.1);
    while (left > 1e-5) {
      const h = Math.min(left, 1 / 120);
      this.v += (-2 * this.zeta * this.omega * this.v - this.omega * this.omega * (this.x - target)) * h;
      this.x += this.v * h;
      left -= h;
    }
    return this.x;
  }
}

export type StrikeKind = 'slash' | 'guard' | 'fire' | 'cast';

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

function addDamageLayer(mat: THREE.MeshStandardMaterial, uniforms: { uDamage: { value: number }; uTime: { value: number } }, atlas = false) {
  // Auto-unwrapped (atlas) meshes pack small UV islands: use a finer grain and a calmer ember edge.
  const grain = atlas ? '6.0' : '1.0';
  const ember = atlas ? '0.35' : '1.0';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uDamage = uniforms.uDamage;
    shader.uniforms.uTime = uniforms.uTime;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${DAMAGE_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float kcN = kcNoise(vMapUv * 7.0 * ${grain}) * 0.7 + kcNoise(vMapUv * 23.0 * ${grain}) * 0.3;
        float kcScorch = uDamage * smoothstep(0.95 - uDamage * 0.55, 1.0 - uDamage * 0.35, kcN);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.05 + vec3(0.012), kcScorch);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        float kcEdge = kcScorch * (1.0 - kcScorch) * 4.0;
        totalEmissiveRadiance += vec3(1.0, 0.26, 0.04) * ${ember} * kcEdge * (0.9 + 0.6 * sin(uTime * 6.0 + kcN * 40.0));`,
      );
  };
  mat.customProgramCacheKey = () => (atlas ? 'kc-damage-layer-atlas' : 'kc-damage-layer');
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
  private attack = { t: 9, kind: 'slash' as StrikeKind, planted: true };
  private idle = 0;
  private built = false;
  private paint: Paint | null = null;
  /** Held anticipation while attacks hang staged in bullet-time (0..1). */
  private coilTarget = 0;
  private coil = 0;
  private braceTarget = 0;
  private brace = 0;
  private aim: THREE.Vector3 | null = null;
  private aimYaw = 0;
  private aimPitch = 0;
  private recoilZ = new Spring(13, 0.38);
  private recoilPitch = new Spring(11, 0.34);
  private lag = new Spring(9, 0.3);
  private lastZ = 0;
  /** Rigged Meshy chassis: clip mixer + the wind-up / contact times of its strike clip. */
  private skel: SkeletalBody | null = null;
  private cleave: Motion | null = null;
  /** Fired when the Titan plants its weight after a strike or a heavy hit (local foot position). */
  onFootfall: (pos: THREE.Vector3, power: number) => void = () => undefined;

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
      const spec = MESHY_BODIES[chassisAsset];
      let next: THREE.Group;
      if (spec) {
        // Rigged chassis: the Sculta model is loaded only as the reference for socket placement.
        const [char, ref] = await Promise.all([loadMeshyCharacter(spec), this.loader.load(chassisAsset)]);
        if (this.chassis) this.pivot.remove(this.chassis);
        this.mounted.clear();
        next = char.root;
        this.pivot.add(next);
        this.pivot.updateWorldMatrix(true, true);
        this.sockets = retargetSockets(ref, char);
        this.arms = {};
        this.skel = new SkeletalBody(char);
        this.cleave = this.skel.analyse('cleave', ['RightHand', 'LeftHand']);
        this.skel.seek('brace', char.clips.get('brace')!.duration * 0.42);
        for (const m of char.mats) if (!m.userData.kcDamage) {
          m.userData.tintGain = 4.5;
          addDamageLayer(m, this.uniforms, true);
          m.userData.kcDamage = true;
        }
      } else {
        next = await this.loader.load(chassisAsset);
        if (this.chassis) this.pivot.remove(this.chassis);
        this.mounted.clear();
        this.skel = null;
        this.cleave = null;
        this.sockets = findSockets(next);
        this.arms = { r: next.getObjectByName('arm_r'), l: next.getObjectByName('arm_l') };
        for (const m of materialsOf(next)) addDamageLayer(m, this.uniforms);
        this.pivot.add(next);
      }
      this.chassis = next;
      this.chassisAsset = chassisAsset;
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
    if (this.paint) applyPaintTo(this.pivot, this.paint);
    this.built = true;
  }

  /** Painterly rim + shadow tint shared by the chassis and everything bolted onto it. */
  setPaint(paint: Paint) {
    this.paint = paint;
    applyPaintTo(this.pivot, paint);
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
        // The rigged chassis bakes a mid-gray primer into its albedo; lift the tint so it reads as paint.
        if (m.userData.tintGain) m.color.multiplyScalar(m.userData.tintGain);
        m.roughness = clamp01(base.roughness * finish.roughness_mul + weathering * 0.15);
        m.metalness = clamp01(base.metalness * finish.metalness_mul);
      } else if (role === 'glow') {
        m.color.copy(glow);
      }
      const glows = role === 'glow' || (role !== 'fixed' && base.emissive.getHex() !== 0);
      if (glows) {
        m.emissive.copy(glow);
        m.emissiveIntensity = Math.min(EMISSIVE_CAP, base.emissiveIntensity * boost * (role === 'glow' ? 1.6 : 1.0));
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

  /** Start a four-beat strike. Contact lands `CONTACT` seconds of action time later. */
  strike(kind: StrikeKind) {
    this.attack = { t: 0, kind, planted: false };
  }
  /** Bullet-time: hold a share of the wind-up while attacks hang staged in the air. */
  setCoil(k: number) {
    this.coilTarget = clamp01(k);
  }
  /** Shield brace (held through the Kaiju's counter-strike). */
  setBrace(on: boolean) {
    this.braceTarget = on ? 1 : 0;
  }
  /** Torso / head track this world point (the currently targeted Kaiju part). */
  aimAt(world: THREE.Vector3 | null) {
    this.aim = world ? world.clone() : null;
  }
  /** Heavy hit recoil: the mass is shoved back and settles on a damped bounce. */
  recoil(power: number) {
    this.recoilZ.kick(-9 * power);
    this.recoilPitch.kick(-1.6 * power);
    this.skel?.playOnce('recoil', { fadeIn: 0.18, fadeOut: 0.28, speed: 1.1, weight: 0.55 + 0.45 * Math.min(1, power) });
    this.attack.planted = false;
    this.attack.t = Math.max(this.attack.t, CONTACT + 0.01);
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
    this.uniforms.uTime.value += dtAction;
    this.uniforms.uDamage.value += (this.damageTarget - this.uniforms.uDamage.value) * Math.min(1, dtAction * 2.5);

    for (let i = this.spawning.length - 1; i >= 0; i--) {
      const s = this.spawning[i];
      s.t = Math.min(1, s.t + dtAction * 2.2);
      const k = Math.max(0.001, easeOutBack(s.t));
      s.obj.scale.set(s.sx * k, k, k);
      if (s.t >= 1) this.spawning.splice(i, 1);
    }

    // Idle: slow hydraulic chest heave. It never fully stalls, even at 0.06x.
    const live = dtScene + (dtAction - dtScene) * 0.12;
    this.idle += live;
    const heave = Math.sin(this.idle * 1.15);
    const sway = Math.sin(this.idle * 0.7 + 0.6);
    let y = heave * 0.07;
    let z = 0;
    let pitch = heave * 0.014;
    let yaw = 0;
    let roll = sway * 0.012;
    let armR = Math.sin(this.idle * 1.0) * 0.05 - 0.15;
    let armL = Math.sin(this.idle * 1.0 + 1.4) * 0.05 - 0.15;

    // Torso tracks the targeted part.
    let wantYaw = 0;
    let wantPitch = 0;
    if (this.aim) {
      const local = this.group.worldToLocal(this.aim.clone());
      wantYaw = THREE.MathUtils.clamp(Math.atan2(local.x, Math.max(1, local.z)), -0.32, 0.32);
      wantPitch = THREE.MathUtils.clamp(-Math.atan2(local.y - 7, Math.max(4, local.z)) * 0.35, -0.12, 0.12);
    }
    const ak = Math.min(1, dtAction * 3.2);
    this.aimYaw += (wantYaw - this.aimYaw) * ak;
    this.aimPitch += (wantPitch - this.aimPitch) * ak;
    yaw += this.aimYaw;
    pitch += this.aimPitch;

    // Held anticipation + brace.
    this.coil += (this.coilTarget - this.coil) * Math.min(1, dtAction * 2.4);
    this.brace += (this.braceTarget - this.brace) * Math.min(1, dtAction * 9);
    const hold = this.coil * 0.45;
    y -= HIP_DROP * hold;
    z -= 0.5 * hold;
    yaw += 0.2 * hold;
    armR -= 1.25 * hold;
    y -= 0.22 * this.brace;
    pitch += 0.08 * this.brace;
    yaw -= 0.22 * this.brace;
    armL = THREE.MathUtils.lerp(armL, -1.5, this.brace);

    // Four-beat strike.
    const at = this.attack;
    const total = CONTACT + BEAT.recover;
    let swing = 0;
    const striking = at.t < total + 0.4;
    if (striking) {
      // The snap runs at 1.4x clip rate.
      const inSnap = at.t >= BEAT.coil && at.t < CONTACT;
      at.t += dtAction * (inSnap ? 1.4 : 1);
      const c = easeOutCubic(clamp01(at.t / BEAT.coil));
      const sn = Math.pow(clamp01((at.t - BEAT.coil) / BEAT.snap), 2);
      const r = clamp01((at.t - CONTACT) / BEAT.recover);
      const settle = 1 - easeOutCubic(r);
      const wind = c * (1 - sn);
      const thrown = sn * settle;
      swing = Math.max(wind, thrown);
      // Damped hip bounce as the weight lands.
      const bounce = at.t > CONTACT ? Math.sin(Math.min(1.6, (at.t - CONTACT) / BEAT.recover) * Math.PI * 2) * Math.exp(-3.2 * (at.t - CONTACT) / BEAT.recover) : 0;
      y += -HIP_DROP * (wind * (1 - hold) + thrown * 0.55) - 0.14 * bounce;
      if (at.kind === 'slash') {
        z += -0.7 * wind + 2.0 * thrown;
        yaw += 0.45 * wind - 0.85 * thrown;
        pitch += 0.14 * thrown;
        armR = THREE.MathUtils.lerp(armR, -2.85, wind);
        armR = THREE.MathUtils.lerp(armR, 0.95, thrown);
      } else if (at.kind === 'fire') {
        z += -0.25 * wind - 1.1 * thrown;
        pitch += 0.05 * wind - 0.2 * thrown;
        armR = THREE.MathUtils.lerp(armR, -1.35, Math.max(wind, thrown));
      } else if (at.kind === 'guard') {
        z += 0.5 * thrown;
        yaw += -0.3 * Math.max(wind, thrown);
        armL = THREE.MathUtils.lerp(armL, -1.55, Math.max(wind, thrown));
      } else {
        y += 0.3 * thrown;
        pitch += -0.1 * wind + 0.06 * thrown;
        armR = THREE.MathUtils.lerp(armR, -2.0, Math.max(wind, thrown));
        armL = THREE.MathUtils.lerp(armL, -2.0, Math.max(wind, thrown));
      }
      if (!at.planted && at.t > CONTACT + 0.07) {
        at.planted = true;
        this.onFootfall(this.group.localToWorld(new THREE.Vector3(0.9, 0, 1.4 + z)), at.kind === 'slash' ? 1 : 0.6);
      }
    }

    z += this.recoilZ.update(dtAction);
    pitch += this.recoilPitch.update(dtAction) * 0.12;
    this.pivot.position.set(0, y, z);
    let lagNow = 0;
    if (dtAction > 0) {
      const vz = (z - this.lastZ) / dtAction;
      this.lastZ = z;
      lagNow = THREE.MathUtils.clamp(this.lag.update(dtAction, -vz * 0.028), -0.3, 0.3);
    } else lagNow = THREE.MathUtils.clamp(this.lag.x, -0.3, 0.3);
    if (this.skel) this.pose(this.skel, dtAction, live, { pitch, yaw, roll, heave, swing, striking, lag: lagNow });
    else {
      this.pivot.rotation.set(pitch, yaw, roll);
      if (this.arms.r) this.arms.r.rotation.x = armR;
      if (this.arms.l) this.arms.l.rotation.x = armL;
    }

    // Secondary motion: bolted-on plates and weapons lag behind the mass, then spring back.
    for (const m of this.mounted.values()) for (const o of m.objects) o.rotation.x = lagNow;
  }

  /** Skeletal clips on the four beats, then procedural bone offsets layered on top. */
  private pose(s: SkeletalBody, dtAction: number, dtIdle: number, k: { pitch: number; yaw: number; roll: number; heave: number; swing: number; striking: boolean; lag: number }) {
    const at = this.attack;
    if (this.cleave) {
      if (k.striking && at.kind === 'slash') {
        s.seek('cleave', beatTime(at.t, this.cleave, this.coil));
        const live = at.t < CONTACT + BEAT.recover;
        s.fade('cleave', live ? 1 : 0, at.t < CONTACT ? BEAT.coil : 0.26);
      } else {
        // Bullet-time: part of the wind-up is held while attacks hang staged in the air.
        if (s.weight('cleave') < 0.02 || this.coilTarget > 0) s.seek('cleave', this.cleave.wind);
        s.fade('cleave', this.coil * 0.6, 0.28);
      }
    }
    const guard = k.striking && at.kind === 'guard' ? k.swing : 0;
    s.fade('brace', Math.max(this.braceTarget, guard > 0.3 ? 1 : 0), 0.2);
    s.update(dtAction, dtIdle);

    // The mass moves as one on the pivot; the twist and lean go into the spine.
    this.pivot.rotation.set(k.pitch * 0.3, (k.yaw - this.aimYaw) * 0.3, k.roll);
    const right = _right.set(1, 0, 0).applyQuaternion(this.pivot.getWorldQuaternion(_wq));
    const twist = this.aimYaw + (k.yaw - this.aimYaw) * 0.45;
    const lean = k.pitch * 0.7;
    const spine = s.bone('Spine');
    const spine1 = s.bone('Spine1');
    const spine2 = s.bone('Spine2');
    const head = s.bone('Head');
    if (spine) {
      rotateWorld(spine, UP, twist * 0.35);
      rotateWorld(spine, right, lean * 0.6);
    }
    if (spine1) rotateWorld(spine1, UP, twist * 0.35);
    if (spine2) {
      rotateWorld(spine2, UP, twist * 0.3);
      rotateWorld(spine2, right, lean * 0.4);
      // Hydraulic chest heave.
      spine2.scale.set(1 + k.heave * 0.014, 1 + k.heave * 0.006, 1 + k.heave * 0.018);
    }
    // Head / visor lock on the target, a little ahead of the torso.
    if (head) {
      rotateWorld(head, UP, this.aimYaw * 0.55);
      rotateWorld(head, right, this.aimPitch * 1.2);
    }
    // Pauldrons lag behind the mass and spring back.
    for (const n of ['LeftShoulder', 'RightShoulder']) {
      const b = s.bone(n);
      if (b) rotateWorld(b, right, k.lag * 0.55);
    }
    // Ranged and channelled strikes have no clip: the arms are swung onto the line of fire.
    if (k.striking && (at.kind === 'fire' || at.kind === 'cast') && k.swing > 0.01) {
      const fwd = _fwd.set(0, 0, 1).applyQuaternion(_wq);
      const sides = at.kind === 'fire' ? ['Right'] : ['Right', 'Left'];
      for (const side of sides) {
        const arm = s.bone(`${side}Arm`);
        const fore = s.bone(`${side}ForeArm`);
        const hand = s.bone(`${side}Hand`);
        if (!arm || !fore || !hand) continue;
        const dir = _dir.copy(fwd);
        if (at.kind === 'cast') dir.addScaledVector(UP, 0.9).addScaledVector(right, side === 'Left' ? 0.35 : -0.35);
        else if (this.aim) dir.copy(this.aim).sub(arm.getWorldPosition(_tmp)).normalize();
        aimBone(arm, fore, dir, k.swing);
        aimBone(fore, hand, dir, k.swing);
      }
    }
  }
}

const _right = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _wq = new THREE.Quaternion();

function sig(s: Slot): string {
  return `${s.asset}|${s.mounts.map((m) => `${m.socket}${m.mirror ? '~' : ''}`).join(',')}`;
}

// ---------------------------------------------------------------------------------------------
// Enemy Kaiju: body + one separate textured mesh per breakable part on a named socket. Parts ride
// the body's motion (breath, lunge, flinch) until they break, then tumble free in world space.
// ---------------------------------------------------------------------------------------------
type PartMotion = 'jaw' | 'tail' | 'plate';
interface PartRig {
  index: number;
  object: THREE.Object3D;
  socket: THREE.Object3D;
  broken: boolean;
  flash: number;
  mats: THREE.MeshStandardMaterial[];
  motion: PartMotion;
  phase: number;
  whip: Spring;
  stump: THREE.Mesh | null;
  radius: number;
  /** Bounding-box centre in the part's local space. */
  centre: THREE.Vector3;
  /** Whip-tail segment bones, root → tip (empty for rigid parts). */
  chain: THREE.Bone[];
}
interface Debris {
  object: THREE.Object3D;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  rest: boolean;
  radius: number;
}

const motionOf = (socket: string): PartMotion => (/jaw|maw|head|horn|crown/.test(socket) ? 'jaw' : /tail|tentacle|whip|claw/.test(socket) ? 'tail' : 'plate');

const ALBEDO_LIFT = 2.2;
const STUMP_HOT = new THREE.Color(0xe2560f).multiplyScalar(EMISSIVE_CAP);
const STUMP_COLD = new THREE.Color(0x3a0f06);

export class KaijuRig {
  readonly group = new THREE.Group();
  readonly pivot = new THREE.Group();
  id = '';
  /** Distance from the group origin to the Kaiju's nose along its facing axis. */
  reach = 8;
  height = 10;
  /** A torn-off part hit the ground (world position, impact speed). */
  onDebrisBounce: (pos: THREE.Vector3, speed: number) => void = () => undefined;
  private body: THREE.Group | null = null;
  private parts = new Map<number, PartRig>();
  private debris: Debris[] = [];
  private bodyMats: THREE.MeshStandardMaterial[] = [];
  private bodyFlash = 0;
  private clock = 0;
  private strike = 9;
  private death = -1;
  private windup = 0;
  private enrage = 0;
  private stagger = 0;
  private roar = 0;
  private paint: Paint | null = null;
  private glow: THREE.Color | null = null;
  private flinchZ = new Spring(12, 0.36);
  private whipYaw = new Spring(10, 0.3);
  private whipRoll = new Spring(9, 0.32);
  /** Rigged Meshy body: clip mixer + the wind-up / contact times of its lunge clip. */
  private skel: SkeletalBody | null = null;
  private lunge: Motion | null = null;
  private vent = { value: 0.5 };

  constructor(private loader: ScultaAssetLoader, private scene: THREE.Scene) {
    this.group.add(this.pivot);
  }

  setPaint(paint: Paint) {
    this.paint = paint;
    applyPaintTo(this.pivot, paint);
    for (const p of this.parts.values()) applyPaintTo(p.object, paint);
  }

  /** Recolour the Kaiju's own emissives (vents, cracks, crowns) to the wave's colour script. */
  setGlow(color: THREE.ColorRepresentation) {
    this.glow = new THREE.Color(color);
    const mats = [...this.bodyMats, ...[...this.parts.values()].flatMap((p) => p.mats)];
    for (const m of mats) {
      const base = m.userData.base as BaseLook | undefined;
      if (!base) continue;
      const glows = roleOf(m) === 'glow';
      if (glows) m.color.copy(this.glow);
      if (glows || base.emissive.getHex() !== 0) m.emissive.copy(this.glow);
    }
  }

  async build(view: KaijuView) {
    const spec = MESHY_BODIES[view.asset_id];
    if (spec) return this.buildSkeletal(view, await loadMeshyCharacter(spec));
    const body = await this.loader.load(view.asset_id);
    const sockets = findSockets(body);
    const loaded = await Promise.all(view.parts.map((p) => this.loader.load(p.asset_id)));
    this.clear();
    this.skel = null;
    this.lunge = null;
    this.body = body;
    this.id = view.id;
    this.bodyMats = materialsOf(body);
    this.pivot.add(body);
    view.parts.forEach((p, i) => {
      const socket = sockets.get(`socket_${p.socket}`);
      if (!socket) throw new Error(`kaiju ${view.id}: body has no socket_${p.socket}`);
      const object = loaded[i];
      const box = new THREE.Box3().setFromObject(object);
      const size = box.getSize(new THREE.Vector3());
      const rig: PartRig = {
        index: p.index, object, socket, broken: false, flash: 0, mats: materialsOf(object),
        motion: motionOf(p.socket), phase: i * 1.7, whip: new Spring(8, 0.25), stump: null, radius: Math.max(0.6, Math.min(size.x, size.y, size.z) * 0.5), centre: box.getCenter(new THREE.Vector3()), chain: [],
      };
      this.parts.set(p.index, rig);
      if (p.broken) {
        rig.broken = true;
        this.addStump(rig, true);
      } else socket.add(object);
    });
    if (this.paint) this.setPaint(this.paint);
    if (this.glow) this.setGlow(this.glow);
    this.pivot.position.set(0, 0, 0);
    this.pivot.rotation.set(0, 0, 0);
    this.pivot.scale.setScalar(1);
    this.pivot.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.pivot);
    const inv = this.group.matrixWorld.clone().invert();
    box.applyMatrix4(inv);
    this.reach = box.max.z;
    this.height = box.max.y;
    this.death = -1;
    this.strike = 9;
    this.windup = 0;
    this.stagger = 0;
    this.enrage = view.phase2 ? 1 : 0;
    this.pivot.visible = true;
  }

  /** Rigged body: breakable parts are mounted on skeleton bones and ride every clip. */
  private async buildSkeletal(view: KaijuView, char: MeshyCharacter) {
    const head = boneBounds(char, 'Head');
    const headSize = head.getSize(new THREE.Vector3());
    const tall = char.half.y * 2;
    const loaded = await Promise.all(
      view.parts.map(async (p) => {
        const m = MESHY_PARTS[p.asset_id];
        if (m?.kind === 'jaw') return loadJawArmor(m.model, headSize.x * 1.3);
        if (m?.kind === 'tail') return loadWhipTail(m.model, tall * 0.9);
        const object = await this.loader.load(p.asset_id);
        return { object, mats: materialsOf(object), chain: [] as THREE.Bone[] };
      }),
    );
    this.clear();
    this.body = char.root;
    this.id = view.id;
    this.bodyMats = char.mats;
    this.pivot.position.set(0, 0, 0);
    this.pivot.rotation.set(0, 0, 0);
    this.pivot.scale.setScalar(1);
    this.pivot.add(char.root);
    this.pivot.updateWorldMatrix(true, true);
    resetPose(char);
    for (const m of char.mats) if (!m.userData.kcVent) {
      addVentGlow(m, this.vent);
      m.userData.kcVent = true;
    }
    // The baked hide is a very dark slate; lift it so the forms read under the storm lighting.
    for (const m of [...char.mats, ...loaded.flatMap((l) => l.mats)]) m.color.setScalar(ALBEDO_LIFT);
    const rootQuat = char.root.getWorldQuaternion(new THREE.Quaternion());
    const local = (bone: string) => char.root.worldToLocal(char.bones.get(bone)!.getWorldPosition(new THREE.Vector3()));
    view.parts.forEach((p, i) => {
      const part = loaded[i];
      const kind = MESHY_PARTS[p.asset_id]?.kind;
      let bone = 'Spine2';
      let pos = local('Spine2');
      if (kind === 'jaw' || /jaw|maw|head|horn|crown/.test(p.socket)) {
        bone = 'Head';
        // Slung under the snout: lower third of the head, towards the face.
        pos = new THREE.Vector3(0, head.min.y + headSize.y * 0.1, head.min.z + headSize.z * 0.82);
      } else if (kind === 'tail' || /tail/.test(p.socket)) {
        bone = 'Hips';
        const hips = local('Hips');
        pos = new THREE.Vector3(0, hips.y - tall * 0.03, -char.half.z * 0.55);
      }
      const socket = boneSocket(char.bones.get(bone)!, `socket_${p.socket}`, char.root.localToWorld(pos), rootQuat);
      socket.userData.kcSocket = true;
      if (kind === 'tail') for (const m of part.mats) addVentGlow(m, this.vent);
      const box = new THREE.Box3().setFromObject(part.object);
      const size = box.getSize(new THREE.Vector3());
      const rig: PartRig = {
        index: p.index, object: part.object, socket, broken: false, flash: 0, mats: part.mats,
        motion: motionOf(p.socket), phase: i * 1.7, whip: new Spring(8, 0.25), stump: null, radius: Math.max(0.6, Math.min(size.x, size.y, size.z) * 0.5), centre: box.getCenter(new THREE.Vector3()), chain: part.chain,
      };
      this.parts.set(p.index, rig);
      if (p.broken) {
        rig.broken = true;
        this.addStump(rig, true);
      } else socket.add(part.object);
    });
    this.skel = new SkeletalBody(char);
    this.lunge = this.skel.analyse('lunge', ['Head']);
    if (this.paint) this.setPaint(this.paint);
    if (this.glow) this.setGlow(this.glow);
    // The upright rigged body is far shallower than the long-bodied sculpt: stand it off so the
    // lunge still has ground to cover.
    this.reach = Math.max(4.4, char.half.z + 1.6);
    this.height = tall;
    this.death = -1;
    this.strike = 9;
    this.windup = 0;
    this.stagger = 0;
    this.enrage = view.phase2 ? 1 : 0;
    this.pivot.visible = true;
  }

  clear() {
    if (this.body) this.pivot.remove(this.body);
    for (const d of this.debris) d.object.removeFromParent();
    for (const p of this.parts.values()) {
      p.object.removeFromParent();
      p.stump?.removeFromParent();
      if (p.socket.userData.kcSocket) p.socket.removeFromParent();
    }
    this.debris = [];
    this.parts.clear();
    this.body = null;
    this.id = '';
  }

  get alive() {
    return this.body !== null && this.death < 0;
  }
  attached(index: number) {
    const p = this.parts.get(index);
    return !!p && !p.broken;
  }

  partPos(index: number, out = new THREE.Vector3()): THREE.Vector3 {
    const p = this.parts.get(index);
    // The part's own centre (measured once at build), carried by its socket's live transform.
    if (p && !p.broken) return p.object.localToWorld(out.copy(p.centre));
    if (p) return p.socket.getWorldPosition(out);
    return this.corePos(out);
  }

  corePos(out = new THREE.Vector3()): THREE.Vector3 {
    return this.group.getWorldPosition(out).add(new THREE.Vector3(0, this.height * 0.5, 0));
  }

  /** Glowing seared stump left on the socket where a part was torn off. */
  private addStump(p: PartRig, cold: boolean) {
    if (p.stump) return;
    const mat = new THREE.MeshBasicMaterial({ color: cold ? STUMP_COLD.clone() : STUMP_HOT.clone(), transparent: true, opacity: 0.95, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    const stump = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), mat);
    stump.scale.set(p.radius * 0.55, p.radius * 0.55, p.radius * 0.16);
    stump.userData.heat = cold ? 0 : 1;
    stump.renderOrder = 3;
    p.socket.add(stump);
    p.stump = stump;
  }

  /** Tear a part off: it keeps its world transform and becomes a tumbling physical chunk. */
  breakPart(index: number, awayFrom: THREE.Vector3): THREE.Vector3 | null {
    const p = this.parts.get(index);
    if (!p || p.broken) return null;
    p.broken = true;
    const pos = this.partPos(index);
    p.object.rotation.set(0, 0, 0);
    this.scene.attach(p.object);
    const dir = p.object.getWorldPosition(new THREE.Vector3()).sub(awayFrom).setY(0).normalize();
    const vel = dir.multiplyScalar(5 + Math.random() * 3).add(new THREE.Vector3((Math.random() - 0.5) * 2, 9 + Math.random() * 3, 3 + Math.random() * 4));
    const spin = new THREE.Vector3((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 8);
    this.debris.push({ object: p.object, vel, spin, rest: false, radius: p.radius });
    this.addStump(p, false);
    this.whipYaw.kick(1.4 * (Math.random() < 0.5 ? -1 : 1));
    this.flinchZ.kick(-7);
    return pos;
  }

  /** Phase 2 limb regeneration: the chunk on the ground is reclaimed and re-mounted. */
  regenPart(index: number) {
    const p = this.parts.get(index);
    if (!p || !p.broken) return;
    this.debris = this.debris.filter((d) => d.object !== p.object);
    p.stump?.removeFromParent();
    p.stump = null;
    p.object.position.set(0, 0, 0);
    p.object.rotation.set(0, 0, 0);
    p.object.scale.setScalar(0.01);
    p.socket.add(p.object);
    p.broken = false;
    p.flash = 1.5;
  }

  /** Flash + flinch. `from` is where the blow came from: the head whips away from it. */
  hit(index: number | null, power = 0.5, from?: THREE.Vector3) {
    const p = index === null ? undefined : this.parts.get(index);
    if (p) {
      p.flash = 1;
      p.whip.kick((Math.random() < 0.5 ? -1 : 1) * (2 + 4 * power));
    } else this.bodyFlash = 1;
    this.flinchZ.kick(-(2.5 + 6 * power));
    let side = Math.random() < 0.5 ? -1 : 1;
    if (from) {
      const local = this.group.worldToLocal(from.clone());
      if (Math.abs(local.x) > 0.4) side = local.x > 0 ? -1 : 1;
    }
    this.whipYaw.kick(side * (0.5 + 1.6 * power));
    this.whipRoll.kick(side * (0.3 + 0.9 * power));
    if (this.death < 0 && this.stagger <= 0) this.skel?.playOnce('flinch', { fadeIn: 0.18, fadeOut: 0.28, speed: 1.35, weight: 0.5 + 0.5 * Math.min(1, power) });
  }

  /** Four-beat lunge. Contact lands `CONTACT` seconds of action time later. */
  playStrike() {
    this.strike = 0;
    this.roar = 1;
  }
  /** Toppled: a long drunken stagger. */
  playStagger() {
    this.stagger = 1;
    this.whipRoll.kick(2.2);
    this.flinchZ.kick(-6);
    this.skel?.fade('flinch', 0, 0.18);
    this.skel?.playOnce('topple', { fadeIn: 0.2, fadeOut: 0.28, speed: 1.5 });
  }
  playRoar() {
    this.roar = 1;
  }
  playDeath() {
    if (this.death >= 0) return;
    this.death = 0;
    const topple = this.skel?.char.clips.get('topple');
    if (topple) this.skel!.playOnce('topple', { fadeIn: 0.24, speed: 1.2, until: topple.duration * 0.8, hold: true });
  }
  setEnraged(on: boolean) {
    this.enrage = on ? 1 : 0;
  }
  /** 0..1 progress of the bullet-time turn: the Kaiju slowly commits to its lunge. */
  setWindup(p: number) {
    this.windup = p;
  }

  update(dtAction: number, dtScene: number) {
    const live = dtScene + (dtAction - dtScene) * 0.12;
    this.clock += live;
    const breathe = Math.sin(this.clock * 1.5);
    const w = this.windup;
    let z = w * 1.6;
    let pitch = w * 0.1 + breathe * 0.014;
    let y = 0;
    let yaw = Math.sin(this.clock * 0.55) * 0.02;
    let roll = Math.sin(this.clock * 0.8) * 0.016;

    const total = CONTACT + BEAT.recover;
    let jawOpen = 0;
    if (this.strike < total + 0.3) {
      const inSnap = this.strike >= BEAT.coil && this.strike < CONTACT;
      this.strike += dtAction * (inSnap ? 1.4 : 1);
      const c = easeOutCubic(clamp01(this.strike / BEAT.coil));
      const sn = Math.pow(clamp01((this.strike - BEAT.coil) / BEAT.snap), 2);
      const r = clamp01((this.strike - CONTACT) / BEAT.recover);
      const wind = c * (1 - sn);
      const thrown = sn * (1 - easeOutCubic(r));
      z += -1.3 * wind + 4.2 * thrown;
      y += -HIP_DROP * wind;
      pitch += -0.1 * wind + 0.26 * thrown;
      jawOpen = Math.max(wind, thrown);
    }
    this.roar = Math.max(0, this.roar - dtAction * 1.4);
    this.stagger = Math.max(0, this.stagger - dtAction / 1.4);
    if (this.stagger > 0) {
      const s = this.stagger;
      roll += Math.sin((1 - s) * 9) * 0.2 * s;
      y -= 0.5 * s * s;
      pitch += 0.12 * s;
    }
    if (this.death >= 0) {
      this.death = Math.min(1, this.death + dtAction / 2.6);
      const t = this.death;
      roll += t * t * 1.25;
      y -= t * t * this.height * 0.28;
      z -= t * 2.5;
      if (t >= 1) this.pivot.visible = false;
    }
    z += this.flinchZ.update(dtAction) * 0.22;
    const whipYaw = this.whipYaw.update(dtAction);
    const whipRoll = this.whipRoll.update(dtAction);
    yaw += whipYaw * 0.16;
    roll += whipRoll * 0.12;
    this.pivot.position.set(0, y, z);
    const e = this.enrage * 0.03;
    if (this.skel) {
      const s = this.skel;
      if (this.lunge) {
        const on = this.strike < total;
        if (on) s.seek('lunge', beatTime(this.strike, this.lunge, w));
        else if (s.weight('lunge') < 0.02 || w > 0) s.seek('lunge', this.lunge.wind);
        // Bullet-time: the Kaiju slowly commits to its lunge as the turn timer runs down.
        s.fade('lunge', on ? 1 : w * 0.45, on && this.strike < CONTACT ? BEAT.coil : 0.26);
      }
      s.update(dtAction, live);
      this.pivot.rotation.set(pitch * 0.4, yaw * 0.3, roll * 0.5);
      this.pivot.scale.setScalar(1 + e);
      const wq = this.pivot.getWorldQuaternion(_wq);
      const right = _right.set(1, 0, 0).applyQuaternion(wq);
      const fwd = _fwd.set(0, 0, 1).applyQuaternion(wq);
      const spine = s.bone('Spine');
      const spine2 = s.bone('Spine2');
      const neck = s.bone('Neck');
      const head = s.bone('Head');
      // Deep lunging breath: the ribcage swells sideways and forward more than it lifts.
      if (spine) {
        spine.scale.set(1 + breathe * 0.022, 1 + breathe * 0.008, 1 + breathe * 0.03);
        rotateWorld(spine, right, w * 0.1 + breathe * 0.02);
      }
      if (spine2) spine2.scale.set(1 + breathe * 0.02, 1 + breathe * 0.006, 1 + breathe * 0.026);
      // Reactive head whip away from the blow, carried by neck then head; roar throws the head up.
      if (neck) {
        rotateWorld(neck, UP, whipYaw * 0.22);
        rotateWorld(neck, fwd, whipRoll * 0.12);
      }
      if (head) {
        rotateWorld(head, UP, whipYaw * 0.3 + Math.sin(this.clock * 0.55) * 0.05);
        rotateWorld(head, fwd, whipRoll * 0.2);
        rotateWorld(head, right, -0.22 * this.roar);
      }
    } else {
      this.pivot.rotation.set(pitch, yaw, roll);
      // Deep breath: the ribcage swells sideways more than it lifts.
      this.pivot.scale.set(1 + breathe * 0.016 + e, 1 + breathe * 0.007 + e, 1 + breathe * 0.011 + e);
    }

    const flashMats = (mats: THREE.MeshStandardMaterial[], f: number) => {
      for (const m of mats) {
        const base = m.userData.base as BaseLook;
        m.emissiveIntensity = Math.min(EMISSIVE_CAP, base.emissiveIntensity * (1 + this.enrage * 0.8)) + f * 1.6;
        if (base.emissive.getHex() === 0) m.emissive.setScalar(f > 0.01 ? 0.25 * f : 0);
      }
    };
    this.bodyFlash = Math.max(0, this.bodyFlash - dtAction * 5);
    flashMats(this.bodyMats, this.bodyFlash);
    for (const p of this.parts.values()) {
      p.flash = Math.max(0, p.flash - dtAction * 5);
      flashMats(p.mats, p.flash);
      if (p.stump) {
        const heat = (p.stump.userData.heat = Math.max(0, p.stump.userData.heat - live * 0.12));
        const pulse = 0.82 + 0.18 * Math.sin(this.clock * 5 + p.phase);
        (p.stump.material as THREE.MeshBasicMaterial).color.copy(STUMP_COLD).lerp(STUMP_HOT, (0.25 + 0.75 * heat) * pulse);
      }
      if (p.broken) continue;
      const target = 1 + Math.min(1, p.flash) * 0.1;
      const s = p.object.scale.x + (target - p.object.scale.x) * Math.min(1, dtAction * 10);
      p.object.scale.setScalar(s);
      // Part-level secondary motion on its socket.
      const whip = p.whip.update(dtAction) * 0.08;
      const o = p.object.rotation;
      if (p.motion === 'jaw') {
        const snap = Math.max(0, Math.sin(this.clock * 2.3 + p.phase)) ** 6;
        o.set(0.05 * Math.sin(this.clock * 1.5 + p.phase) + 0.1 * snap + 0.34 * Math.max(jawOpen, this.roar) + Math.abs(whip), whip * 0.6, 0);
      } else if (p.motion === 'tail' && p.chain.length) {
        // Travelling sine wave from root to tip, with the whip lag growing down the chain.
        o.set(0, whip * 0.6 - yaw * 1.2, 0);
        const n = p.chain.length;
        for (let i = 0; i < n; i++) {
          const u = i / (n - 1);
          const droop = i === 0 ? -0.62 : 0.16 - 0.05 * u;
          const wave = Math.sin(this.clock * 1.25 + p.phase - i * 0.75);
          const flick = Math.sin(this.clock * 2.9 + p.phase - i * 1.1);
          // The tail sweeps round to the Kaiju's left (the audience side) so it reads in the OTS frame.
          const sweep = i < 3 ? -0.42 + 0.08 * i : 0.1;
          p.chain[i].rotation.set(
            droop + 0.05 * wave * (0.4 + u),
            sweep + (0.13 * wave + 0.05 * flick) * (0.35 + u) + whip * 1.6 * u - yaw * 0.8 * u,
            0,
          );
        }
      } else if (p.motion === 'tail') {
        o.set(0.05 * Math.sin(this.clock * 1.3 + p.phase), 0.2 * Math.sin(this.clock * 1.1 + p.phase) + 0.1 * Math.sin(this.clock * 2.7 + p.phase) + whip * 2 - yaw * 2.5, 0.06 * Math.sin(this.clock * 0.9));
      } else {
        o.set(0.025 * breathe + whip * 0.5, 0, whip * 0.5);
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
      const floor = d.radius;
      if (d.object.position.y < floor && d.vel.y < 0) {
        d.object.position.y = floor;
        const speed = -d.vel.y;
        d.vel.y *= -0.38;
        d.vel.x *= 0.62;
        d.vel.z *= 0.62;
        // Ground contact scrubs the tumble and kicks a little new spin from the slide.
        d.spin.multiplyScalar(0.5).add(new THREE.Vector3(d.vel.z * 0.25, 0, -d.vel.x * 0.25));
        if (speed > 2) this.onDebrisBounce(d.object.position.clone(), speed);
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
      if (!this.asset.includes("hangar")) this.loader.evict(this.asset);
    }
    this.current = next;
    this.asset = asset;
    this.pending = '';
    this.group.add(next);
  }
}
