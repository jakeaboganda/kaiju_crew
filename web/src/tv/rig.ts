import * as THREE from 'three';
import { findSockets, materialsOf, roleOf, type BaseLook, type ScultaAssetLoader } from '../assets/ScultaAssetLoader';
import type { Catalog, KaijuView, TitanAppearance } from '../shared/protocol';
import { NO_LIVERY, type Livery } from '../shared/liveries';
import { COAT_METAL, COAT_PARS, COAT_ROUGH, dress, makeCoat, type Coat as PaintCoat } from './coat';
import { PACK, buildKit, loadGear, ownColours, type Kit } from './kitbash';
import { applyPaintTo, type Paint } from './paint';
import { FootIKSolver, MAX_DROP } from './animation/FootIKSolver';
import { HOTSPOTS, KaijuAttackRig } from './animation/KaijuAttackRig';
export { FootIKDebug } from './animation/FootIKSolver';
import { KAIJU_LIMITS, QUADRUPED_LIMITS, TITAN_LIMITS, TrunkGovernor } from './animation/TrunkGovernor';
import { capOver, capRests, charMap, loadChunks, peel } from './assets/splitParts';
import { CoreRig } from './core';
import socketOffsetsJson from '../../../assets/socket-offsets.json';
import { TITAN_SLOTS, kaijuSlotFor, makeSlot, overlapOf, poseGap, seatAttachment, titanSlotFor, updateSkinSocket, type MountSpec } from './assets/AttachmentNormalizer';

/** One entry of `assets/socket-offsets.json`. */
export interface SocketOffset {
  /** Re-parent to this bone (short Mixamo name)… */
  bone?: string;
  /** …this fraction of the way to the next joint. */
  at?: number;
  /** World units, in the socket's own frame. */
  position?: number[];
  /** Degrees, XYZ order, in the socket's own frame. */
  rotation?: number[];
  scale?: number;
}
const SOCKET_OFFSETS = socketOffsetsJson as unknown as Record<string, Record<string, SocketOffset>>;
/** How much of the base loop the authored guard-stance clip takes when the Titan is on guard. */
const GUARD_CLIP = 0.6;
/** Eighty metres of mass breathes and sways slowly. */
const IDLE_PACE = 0.55;

/** Socket = its auto-placed base pose × the tuned offset. */
function applySocketOffset(socket: THREE.Object3D, off: SocketOffset | undefined) {
  const base = socket.userData.kcBase as THREE.Matrix4 | undefined;
  const p = off?.position ?? [0, 0, 0];
  const r = off?.rotation ?? [0, 0, 0];
  const k = off?.scale ?? 1;
  const d = THREE.MathUtils.DEG2RAD;
  const local = new THREE.Matrix4().compose(new THREE.Vector3(p[0], p[1], p[2]), new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0] * d, r[1] * d, r[2] * d, 'XYZ')), new THREE.Vector3(k, k, k));
  socket.userData.kcTuned = local;
  // Skin-riding slots are re-posed every frame from the skeleton (see `updateSkinSocket`).
  if (base) new THREE.Matrix4().multiplyMatrices(base, local).decompose(socket.position, socket.quaternion, socket.scale);
}
/** Re-pose every skin-riding slot of `root` once the skeleton's pose is final. */
function followSkin(root: THREE.Object3D, sockets: Iterable<THREE.Object3D>) {
  root.updateMatrixWorld(true);
  _inv.copy(root.matrixWorld).invert();
  for (const s of sockets) updateSkinSocket(s, _inv);
}
const _inv = new THREE.Matrix4();
import { hasOptional } from './assets/optional';
import { applyPosture } from './animation/Posture';
import { CustomClipPlayer, postureOf, postures } from './animation/CustomClipPlayer';
import {
  MESHY_BODIES, MESHY_PARTS, STATION_MECHS, SkeletalBody, cloneMeshyCharacter, addAlbedoLift, addHotspots, addWetHide, addVentGlow, aimBone, boneBounds, boneSocket, loadJawArmor, loadMeshyCharacter, loadWhipTail, resetPose, rotateWorld,
  type HotUniforms, type MeshyCharacter, type Motion, type VentPaint } from './skeletal';
import { GIRTH } from './standoff';
import type { SeeThrough } from './seethrough';

const UP = new THREE.Vector3(0, 1, 0);
const lerp = THREE.MathUtils.lerp;

/** Map a four-beat strike clock onto a clip: wind-up by the end of the coil, blow at contact. */
function beatTime(t: number, m: Motion, held: number): number {
  if (t < BEAT.coil) return lerp(Math.max(0, m.wind - 0.3 * (1 - held)), m.wind, easeOutCubic(t / BEAT.coil));
  if (t < CONTACT) return lerp(m.wind, m.contact, Math.pow((t - BEAT.coil) / BEAT.snap, 2));
  return Math.min(m.duration, m.contact + (t - CONTACT));
}

/** One socket per equipment slot on a rigged chassis (see `TITAN_SLOTS`), with the tuned offsets applied. */
function slotSockets(char: MeshyCharacter, offsets: Record<string, SocketOffset> = {}): Map<string, THREE.Object3D> {
  const stale: THREE.Object3D[] = [];
  char.root.traverse((o) => {
    if (o.userData.kcSocket) stale.push(o);
  });
  for (const o of stale) o.removeFromParent();
  resetPose(char);
  const out = new Map<string, THREE.Object3D>();
  for (const [name, base] of Object.entries(TITAN_SLOTS)) {
    const off = offsets[name] || offsets['*'] ? { ...offsets['*'], ...offsets[name] } : undefined;
    const spec: MountSpec = { ...base };
    if (off?.bone && char.bones.has(off.bone)) spec.bone = off.bone;
    if (off?.at !== undefined) spec.at = off.at;
    if (!char.bones.has(spec.bone)) continue;
    const socket = makeSlot(char, name, spec);
    applySocketOffset(socket, off);
    out.set(name, socket);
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
export const BEAT = { coil: 0.34, snap: 0.13, recover: 0.55 };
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

export type StrikeKind = 'slash' | 'guard' | 'fire' | 'cast' | 'uppercut' | 'ram' | 'slam' | 'knee' | 'salvo' | 'call';

/**
 * Arms for the station moves: where each upper arm points when wound up, half-way and at contact, as
 * (outwards, up, forward). Left and right mirror each other when only `both` is given.
 */
type Path = [number, number, number][];
const ARMS: Partial<Record<StrikeKind, { left?: Path; right?: Path; both?: Path }>> = {
  // Low behind the hip, under and up through the target.
  uppercut: { right: [[0.5, -0.55, -0.7], [0.2, -0.55, 0.85], [-0.3, 0.72, 0.62]] },
  // Shoulder first: the off hand trails.
  ram: { right: [[0.45, -0.6, -0.6], [0.45, -0.6, -0.6], [0.4, -0.75, -0.3]] },
  // Both fists from over the head into the paving.
  slam: { both: [[0.32, 0.95, -0.1], [0.3, 0.5, 0.8], [0.18, -0.78, 0.6]] },
  knee: { both: [[0.5, -0.5, 0.5], [0.6, -0.4, -0.1], [0.6, -0.45, -0.66]] },
  salvo: { both: [[0.72, -0.6, 0.1], [0.72, -0.6, 0.05], [0.74, -0.62, -0.05]] },
  // One arm to the sky, then down on the target.
  call: { right: [[0.12, 1, 0.08], [0.05, 0.8, 0.6], [0.02, 0.12, 1]] },
};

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

/**
 * Second coat: the chassis bakes one material over its whole body, so the parts of it that wear the
 * livery's other colour are picked out by where they sit on the body in its bind pose.
 */
export interface Coat {
  uCoat: { value: THREE.Color };
  /** Bind-pose box of the body: its lowest corner and its size. */
  uBoxMin: { value: THREE.Vector3 };
  uBoxSize: { value: THREE.Vector3 };
  /** How much of the coat goes on the head, forearms, shins and hips. */
  uTrim: { value: THREE.Vector4 };
}

/** A mech that wears its own colours: they are lifted for the harbor's night, its whites held under the bloom, its visor lit. */
interface Own { lamp: { value: number }; coat: PaintCoat; station: string; char: MeshyCharacter }

function addDamageLayer(mat: THREE.MeshStandardMaterial, uniforms: { uDamage: { value: number }; uTime: { value: number } }, atlas = false, coat?: Coat, own?: Own) {
  // Auto-unwrapped (atlas) meshes pack small UV islands: use a finer grain and a calmer ember edge.
  const grain = atlas ? '6.0' : '1.0';
  const ember = atlas ? '0.35' : '1.0';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uDamage = uniforms.uDamage;
    shader.uniforms.uTime = uniforms.uTime;
    if (coat) {
      Object.assign(shader.uniforms, coat);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 kcBody; uniform vec3 uBoxMin; uniform vec3 uBoxSize;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nkcBody = (position - uBoxMin) / uBoxSize;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 kcBody; uniform vec3 uCoat; uniform vec4 uTrim;')
        .replace('#include <map_fragment>', `#include <map_fragment>
          float kcOut = abs(kcBody.x - 0.5) * 2.0;
          float kcCoat = max(max(uTrim.x * step(0.885, kcBody.y) * step(kcOut, 0.22), uTrim.y * step(0.56, kcOut) * step(kcOut, 0.83)),
                             max(uTrim.z * step(0.055, kcBody.y) * step(kcBody.y, 0.225) * step(kcOut, 0.5), uTrim.w * step(0.46, kcBody.y) * step(kcBody.y, 0.53) * step(kcOut, 0.4)));
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb / max(diffuse, vec3(0.001)) * uCoat, kcCoat);`);
    }
    if (own) {
      const lift = own.char.skinned.geometry.boundingBox!.min.y;
      Object.assign(shader.uniforms, { uLamp: own.lamp }, own.coat);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 kcRest;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>\nkcRest = (position - vec3(0.0, ${lift.toFixed(5)}, 0.0)) * ${own.char.scale.toFixed(5)};`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\nvarying vec3 kcRest; uniform float uLamp; ${COAT_PARS}`)
        .replace('#include <map_fragment>', `#include <map_fragment>
          vec3 p = kcRest;
          ${ownColours(`mechs/${own.station}`, own.station, own.char.spec.eyes)}`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>${COAT_ROUGH}`)
        .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>${COAT_METAL}`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += uEye * kcEye * uLamp * 0.7;');
    }
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${DAMAGE_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float kcN = ${own ? 'kcNoise(vec2(kcRest.x + kcRest.z * 0.8, kcRest.y + kcRest.z * 0.45) * 1.1) * 0.7 + kcNoise(vec2(kcRest.x - kcRest.z, kcRest.y) * 4.3) * 0.3' : `kcNoise(vMapUv * 7.0 * ${grain}) * 0.7 + kcNoise(vMapUv * 23.0 * ${grain}) * 0.3`};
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
  mat.customProgramCacheKey = () => (own ? `kc-own-${own.char.spec.model}` : coat ? 'kc-damage-layer-coat' : atlas ? 'kc-damage-layer-atlas' : 'kc-damage-layer');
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

/** Where each livery wears its second colour: head, forearms, shins, hips. */
const TRIM: Record<string, number[]> = { aegis: [1, 1, 1, 1], blade_arm: [0, 1, 1, 1], artillery: [1, 1, 0, 1], thrusters: [0, 0.75, 0.75, 0], reactor: [1, 0, 1, 1], bridge: [1, 1, 0, 0] };
/**
 * Paint over the chassis' mid-grey primer. Dark paints keep their hue and stay the darkest, but never so
 * dark that the hull is a silhouette; the palest are held under the bloom.
 */
function lift(c: THREE.Color, gain: number): THREE.Color {
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  return c.multiplyScalar(gain * (lum < 0.16 ? (0.11 + 0.3125 * lum) / Math.max(lum, 0.01) : Math.min(1, 0.42 / lum)));
}

/** The chassis that is a different machine on every station. */
const SIGNATURE = 'titan/vanguard_mech';

export class TitanRig {
  /** Positioned / yawed by the stage. */
  readonly group = new THREE.Group();
  /** Lunges, recoils and idle motion live on this inner pivot. */
  readonly pivot = new THREE.Group();
  /** Fired whenever a new part is bolted on mid-run (world position of the mount). */
  onBoltOn: (pos: THREE.Vector3, slot: string) => void = () => undefined;

  private chassis: THREE.Group | null = null;
  private chassisAsset = '';
  private noOwn = false;
  /** Half the width of this body in its fighting stance, in mech heights. */
  girth = GIRTH;
  /** How bright its visor burns. */
  readonly lamp = { value: 1.35 };
  private sockets = new Map<string, THREE.Object3D>();
  private mounted = new Map<string, Mounted>();
  private arms: { r?: THREE.Object3D; l?: THREE.Object3D } = {};
  private queue: Promise<void> = Promise.resolve();
  private appearance: TitanAppearance | null = null;
  private spawning: { obj: THREE.Object3D; t: number; sx: number }[] = [];
  private uniforms = { uDamage: { value: 0 }, uTime: { value: 0 } };
  private damageTarget = 0;
  private attack = { t: 9, kind: 'slash' as StrikeKind, planted: true, hold: 0 };
  private idle = 0;
  private built = false;
  private paint: Paint | null = null;
  /** Held anticipation while attacks hang staged in bullet-time (0..1). */
  private coilTarget = 0;
  private coil = 0;
  /** Bullet-time: shield forearm lifted a little while Aegis cards are staged (0..1). */
  private raiseTarget = 0;
  private raise = 0;
  private trunk: TrunkGovernor | null = null;
  private braceTarget = 0;
  private brace = 0;
  private guardTarget = 0;
  private guard = 0;
  private aim: THREE.Vector3 | null = null;
  private aimYaw = 0;
  private aimPitch = 0;
  private recoilZ = new Spring(10, 0.95);
  private recoilPitch = new Spring(9, 0.95);
  private lag = new Spring(9, 0.3);
  private lastZ = 0;
  /** Rigged Meshy chassis: clip mixer + the wind-up / contact times of its strike clip. */
  private skel: SkeletalBody | null = null;
  private cleave: Motion | null = null;
  private socketRef: { char: MeshyCharacter } | null = null;
  private stations: string[] = [];
  private offsets: Record<string, SocketOffset> = {};
  /** Feet pinned to the floor under every hip drop, brace and recoil. */
  ik: FootIKSolver | null = null;
  private footShadows = new FootShadows(this.group, 1.5);
  /** Fired when the Titan plants its weight after a strike or a heavy hit (local foot position). */
  onFootfall: (pos: THREE.Vector3, power: number) => void = () => undefined;

  /** This mech's station and paint, and what it has bolted on. */
  kit: Kit | null = null;
  private coat: Coat = { uCoat: { value: new THREE.Color(1, 1, 1) }, uBoxMin: { value: new THREE.Vector3() }, uBoxSize: { value: new THREE.Vector3(1, 1, 1) }, uTrim: { value: new THREE.Vector4() } };

  /**
   * `full` runs its argument with this body at its full ten units, whatever size it is shown at: the
   * slots, the feet and the attachments are all measured there.
   */
  constructor(private loader: ScultaAssetLoader, private catalog: Catalog, readonly station: string | null = null, public livery: Livery | null = null, private full: <T>(f: () => T) => T = (f) => f()) {
    this.group.add(this.pivot);
    if (livery) dress(this.shell, livery);
  }
  /** The coating on its own sculpted armour. */
  private shell = makeCoat(NO_LIVERY);
  /** Sprayed over where it stands. */
  repaint(l: Livery) {
    this.livery = l;
    dress(this.shell, l);
    this.tint();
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
    // A mech of its own has its pilot's helmet for a head.
    if (crest && !this.chassisAsset.startsWith('mech/')) slots.set('crest', { asset: crest.asset_id, mounts: [{ socket: crest.socket }] });
    // The back belongs to the station's own hardware.
    const dorsal = this.livery ? undefined : cos.dorsal_mounts.find((c) => c.id === a.dorsal_mount);
    if (dorsal) slots.set('dorsal', { asset: dorsal.asset_id, mounts: [{ socket: dorsal.socket }] });
    for (const st of stations) {
      const options = cos.station_weapons.filter((w) => w.station === st);
      const w = options.find((o) => o.id === a.station_weapons[st]) ?? options[0];
      if (!w || (this.livery && st !== 'blade_arm')) continue;
      slots.set(`weapon:${st}`, { asset: w.asset_id, mounts: this.livery ? [{ socket: w.socket }, { socket: 'socket_blade_l', mirror: true }] : [{ socket: w.socket }] });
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

  private async sync(a: TitanAppearance, stations: string[]): Promise<void> {
    this.stations = stations;
    const cos = this.catalog.cosmetics;
    const wanted = cos.chassis.find((c) => c.id === a.chassis_id)?.asset_id ?? cos.chassis[0].asset_id;
    // The signature chassis is a different machine on every station; the shared body covers for one that is missing.
    const own = wanted === SIGNATURE && this.livery ? STATION_MECHS[this.station ?? ''] : undefined;
    const alone = !!own && !this.noOwn && (await hasOptional(own.model));
    const chassisAsset = alone ? `mech/${this.station}` : wanted;
    const firstBuild = !this.built;
    if (chassisAsset !== this.chassisAsset) {
      const spec = alone ? own : MESHY_BODIES[chassisAsset];
      let next: THREE.Group;
      if (spec) {
        // Rigged chassis: equipment goes on bone slots measured from this body's own skin.
        const char = await cloneMeshyCharacter(spec).catch((e) => {
          if (!alone) throw e;
          console.info(`mech ${spec.model} did not load; using the shared body (${e instanceof Error ? e.message : e})`);
          this.noOwn = true;
          return null;
        });
        if (!char) return this.sync(a, stations);
        if (alone) await loadGear(this.station);
        if (this.chassis) this.pivot.remove(this.chassis);
        next = this.full(() => this.fit(char, chassisAsset));
      } else {
        next = await this.loader.load(chassisAsset);
        if (this.chassis) this.pivot.remove(this.chassis);
        this.mounted.clear();
        this.skel = null;
        this.clips?.dispose();
        this.clips = null;
        this.trunk = null;
        this.cleave = null;
        this.ik = null;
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
        const rigged = this.skel && this.socketRef;
        const socketName = rigged ? titanSlotFor(key, slot.asset, mount.socket) : mount.socket;
        const socket = this.sockets.get(socketName);
        if (!socket) {
          console.warn(`titan: chassis has no socket ${socketName} for ${slot.asset}`);
          continue;
        }
        const piece = await this.loader.load(slot.asset);
        for (const m of materialsOf(piece)) addDamageLayer(m, this.uniforms);
        let obj: THREE.Object3D = piece;
        let sx = mount.mirror ? -1 : 1;
        if (rigged && socket.userData.kcSlot) {
          // Pivot-normalised and stood off the bone's skin; the mirror lives inside the holder.
          obj = this.full(() => seatAttachment(this.socketRef!.char, socket, piece, { mirror: !!mount.mirror, asset: slot.asset }).holder);
          obj.userData.kcAsset = slot.asset;
          sx = 1;
        } else obj.scale.set(sx, 1, 1);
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

  /** Put a fresh body on the pivot and measure everything that hangs off it. */
  private fit(char: MeshyCharacter, chassisAsset: string): THREE.Group {
    this.mounted.clear();
    this.pivot.add(char.root);
    this.pivot.updateWorldMatrix(true, true);
    this.socketRef = { char };
    this.offsets = structuredClone(SOCKET_OFFSETS[chassisAsset] ?? {});
    this.sockets = slotSockets(char, this.offsets);
    resetPose(char);
    const pack = boneSocket(char.bones.get('Spine2')!, PACK, char.root.getWorldPosition(new THREE.Vector3()), char.root.getWorldQuaternion(new THREE.Quaternion()));
    this.arms = {};
    this.ik = makeFootIK(char, this.group);
    this.ik.onPlant = (pos, speed) => this.onFootfall(pos, THREE.MathUtils.clamp(speed / 5, 0.35, 1));
    this.trunk = new TrunkGovernor(char.root, (n) => char.bones.get(n), TITAN_LIMITS);
    this.skel = new SkeletalBody(char);
    this.clips?.dispose();
    this.clips = this.station && char.spec.painted ? new CustomClipPlayer(char, this.station) : null;
    if (this.clips) this.clips.onCue = (c, h) => this.onCue(c, h);
    const loop = char.clips.has('guard') ? 'guard' : 'idle';
    this.trunk.calibrate(8, (i) => this.skel!.poseBase(loop, i / 8), [0, 0.12]);
    this.skel.poseBase(loop, 0);
    this.girth = this.measure(char);
    this.cleave = this.skel.analyse('cleave', ['RightHand', 'LeftHand']);
    this.skel.seek('brace', char.clips.get('brace')!.duration * 0.42);
    for (const m of char.mats) if (!m.userData.kcDamage) {
      if (!char.spec.painted) m.userData.tintGain = 4.5;
      addDamageLayer(m, this.uniforms, true, char.spec.painted ? undefined : this.coat, char.spec.painted ? { lamp: this.lamp, coat: this.shell, station: this.station!, char } : undefined);
      m.userData.kcDamage = true;
    }
    const b = char.skinned.geometry.boundingBox!;
    this.coat.uBoxMin.value.copy(b.min);
    b.getSize(this.coat.uBoxSize.value);
    if (this.livery) {
      this.kit?.dispose();
      this.kit = buildKit(this.station, this.livery, !!char.spec.painted, this.lamp, this.shell);
      this.float = 0;
      this.floater = this.kit.pieces.find((p) => p.move === 'float') ?? null;
      for (const p of this.kit.pieces) {
        const socket = p.socket === PACK ? pack : this.sockets.get(p.socket);
        if (socket) socket.add(p.object);
        else console.warn(`mech: chassis has no ${p.socket} for the ${this.station} kit`);
      }
    }
    return char.root;
  }

  /** The box round its skin as it stands now: the wider half of it, less the fingertips. */
  private measure(char: MeshyCharacter): number {
    const pos = char.skinned.geometry.getAttribute('position'), v = new THREE.Vector3(), xs: number[] = [], zs: number[] = [];
    this.group.updateWorldMatrix(true, true);
    for (let i = 0; i < pos.count; i += Math.max(1, Math.floor(pos.count / 1500))) {
      this.group.worldToLocal(char.skinned.getVertexPosition(i, v).applyMatrix4(char.skinned.matrixWorld));
      xs.push(v.x);
      zs.push(v.z);
    }
    const half = (a: number[]) => (a.sort((p, q) => p - q), (a[Math.floor(a.length * 0.97)] - a[Math.floor(a.length * 0.03)]) / 2);
    // A fifth more for the elbows and the lean of a blow: the margin the shared body was tuned with.
    return THREE.MathUtils.clamp((1.22 * Math.max(half(xs), half(zs))) / 10, 0.3, 0.55);
  }

  /** Painterly rim + shadow tint shared by the chassis and everything bolted onto it. */
  setPaint(paint: Paint) {
    this.paint = paint;
    applyPaintTo(this.pivot, paint);
  }

  private chassisMats = new Set<THREE.Material>();
  private isMounted(m: THREE.Material): boolean {
    for (const mt of this.mounted.values()) for (const o of mt.objects) if (materialsOf(o).includes(m as THREE.MeshStandardMaterial)) return true;
    return false;
  }

  /** Lobby palette → PBR modulation. Baked albedo, normal and wear maps are never replaced. */
  private tint() {
    const a = this.appearance;
    if (!a) return;
    const cos = this.catalog.cosmetics;
    const hex = (list: { id: string; hex: string }[], id: string) => new THREE.Color(list.find((s) => s.id === id)?.hex ?? '#888888');
    const liv = this.livery;
    const primary = liv ? new THREE.Color(liv.primary) : hex(cos.hull_tints, a.color_palette.primary_tint);
    const secondary = liv ? new THREE.Color(liv.secondary) : hex(cos.hull_tints, a.color_palette.secondary_tint);
    const glow = liv ? new THREE.Color(liv.visor) : hex(cos.glows, a.color_palette.glow);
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
    this.chassisMats = new Set(this.chassis ? materialsOf(this.chassis).filter((m) => !this.isMounted(m)) : []);
    for (const m of materialsOf(this.pivot)) {
      const base = m.userData.base as BaseLook | undefined;
      if (!base) continue;
      delete m.userData.cold;
      const role = roleOf(m);
      if (role === 'primary' || role === 'secondary') {
        m.color.copy(role === 'primary' ? primary : secondary).lerp(grime, weathering * 0.35);
        // The rigged chassis bakes a mid-gray primer into its albedo; lift the tint so it reads as paint.
        if (m.userData.tintGain) {
          this.coat.uCoat.value.copy(lift(secondary.clone().lerp(grime, weathering * 0.35), m.userData.tintGain));
          this.coat.uTrim.value.fromArray(TRIM[this.station ?? ''] ?? [0, 0, 0, 0]);
          lift(m.color, m.userData.tintGain);
        }
        m.roughness = Math.max(m.userData.tintGain ? 0.46 : 0, clamp01(base.roughness * finish.roughness_mul + weathering * 0.15));
        m.metalness = clamp01(base.metalness * finish.metalness_mul);
      } else if (role === 'glow') {
        m.color.copy(glow);
      }
      const glows = role === 'glow' || (role !== 'fixed' && base.emissive.getHex() !== 0);
      if (glows) {
        m.emissive.copy(glow);
        m.emissiveIntensity = Math.min(EMISSIVE_CAP, base.emissiveIntensity * boost * (role === 'glow' ? 1.6 : 1.0));
      }
      // Polished relic metal mirrors the bay's spotlight straight into the bloom: keep it satin.
      if (!this.chassisMats.has(m)) {
        m.metalness = Math.min(m.metalness, 0.55);
        m.roughness = Math.max(m.roughness, 0.5);
        m.envMapIntensity = 0.6;
        m.emissiveIntensity = Math.min(m.emissiveIntensity, 0.7);
      }
    }
  }

  /**
   * Superheat one mounted slot: `k` 0..1 takes its metal from cold through `warm` to `hot`.
   * At 0 it goes back to the finish the forge gave it.
   */
  setHeat(slot: string, warm: THREE.Color, hot: THREE.Color, k: number) {
    for (const o of this.mounted.get(slot)?.objects ?? []) {
      for (const m of materialsOf(o)) {
        let cold = m.userData.cold as { c: THREE.Color; i: number } | undefined;
        if (k < 0.01) {
          if (!cold) continue;
          m.emissive.copy(cold.c);
          m.emissiveIntensity = cold.i;
          delete m.userData.cold;
          continue;
        }
        cold ??= m.userData.cold = { c: m.emissive.clone(), i: m.emissiveIntensity };
        const a = Math.min(1, k);
        m.emissive.copy(warm).lerp(hot, a * a).multiplyScalar(a).add(_heat.copy(cold.c).multiplyScalar(cold.i * (1 - a)));
        m.emissiveIntensity = 1;
      }
    }
  }

  /** Socket tuning (the sandbox's Sockets tab): names, current offsets, and a live setter. */
  socketNames(): string[] {
    return [...this.sockets.keys()].sort();
  }
  socketOffsets(): { chassis: string; offsets: Record<string, SocketOffset> } {
    return { chassis: this.chassisAsset, offsets: structuredClone(this.offsets) };
  }
  /** Apply an offset to one socket now. Changing `bone` / `at` re-seats everything on the new slots. */
  nudgeSocket(name: string, off: SocketOffset) {
    const prev = this.offsets[name] ?? {};
    this.offsets[name] = off;
    const socket = this.sockets.get(name);
    if (!socket || !this.socketRef) return;
    if (prev.bone !== off.bone || prev.at !== off.at) {
      for (const m of this.mounted.values()) for (const o of m.objects) o.removeFromParent();
      this.mounted.clear();
      this.sockets = slotSockets(this.socketRef.char, this.offsets);
      if (this.appearance) void this.apply(this.appearance, this.stations);
    } else applySocketOffset(socket, { ...this.offsets['*'], ...off });
  }
  /** What is mounted where, and how much of each piece is buried in its host bone (the sockets tool). */
  mounts(): { socket: string; asset: string; kind: string; share: number; depth: number }[] {
    const out: { socket: string; asset: string; kind: string; share: number; depth: number }[] = [];
    if (!this.socketRef) return out;
    for (const [name, socket] of this.sockets) {
      for (const c of socket.children) {
        if (!c.userData.kcSeat) continue;
        const o = overlapOf(this.socketRef.char, socket, c);
        const live = poseGap(this.socketRef.char, socket, c);
        out.push({ socket: name, asset: c.userData.kcAsset ?? '', kind: c.userData.kcSeat.kind, share: +o.share.toFixed(3), depth: +o.depth.toFixed(3), gap: +o.gap.toFixed(3), live: +live.toFixed(3), surface: +c.userData.kcSeat.surface.toFixed(2), size: +c.userData.kcSeat.depth.toFixed(2), footprint: +c.userData.kcSeat.footprint.toFixed(2) } as any);
      }
    }
    return out;
  }

  /** Lean and pelvis readings of the finished pose, for the animation checks. */
  posture() {
    const m = this.trunk?.measure();
    return m && this.ik ? { ...m, asked: this.trunk!.last.asked, pelvis: this.ik.pelvis.toArray(), leg: this.ik.legs[0].length } : null;
  }

  /** 0 = pristine, 0.5 = below 66% hull, 1 = below 33% hull. */
  setDamage(level: number) {
    this.damageTarget = level;
  }
  get damage() {
    return this.uniforms.uDamage.value;
  }

  /**
   * Start a four-beat strike. Contact lands `CONTACT` seconds of action time later; `hold` keeps the
   * follow-through that much longer (a salvo, a beam that is still coming down).
   */
  strike(kind: StrikeKind, hold = 0) {
    this.attack = { t: 0, kind, planted: false, hold };
    this.let = false;
  }
  /** How far the strike in play has come (s of its own clock; `CONTACT` = the blow). */
  get struck() {
    return this.attack.t;
  }
  /** What `/studio` poses, and how everything bolted on follows it. */
  get bench() {
    return this.socketRef && this.skel ? { char: this.socketRef.char, skel: this.skel, ik: this.ik, follow: () => followSkin(this.socketRef!.char.root, this.sockets.values()) } : null;
  }
  /** Clips made in the studio for this mech. */
  clips: CustomClipPlayer | null = null;
  private let = true;
  onCue: (cue: string | null, hitstop: number) => void = () => undefined;
  private driveClips(dt: number, dtIdle: number, striking: boolean) {
    const c = this.clips;
    if (!c?.any) return;
    const at = this.attack, block = at.kind === 'guard' || at.kind === 'ram';
    c.resting = !this.isDown && !this.proud;
    if (this.isDown) c.stop(0.15);
    else if (striking && !this.let) {
      if (block) this.let = c.play('block', at.kind) || true;
      else if (at.t < BEAT.coil) c.coil(at.t / BEAT.coil, at.kind);
      else this.let = c.release((CONTACT - at.t) / 1.4, at.kind) || true;
    }
    c.update(dt, dtIdle);
    c.applyBase();
  }
  /** Bullet-time: hold a share of the wind-up while attacks hang staged in the air. */
  setCoil(k: number) {
    this.coilTarget = clamp01(k);
  }
  /** The shield that leaves its arm to block, and how far off it is (0 on the arm, 1 out in front). */
  private floater: Kit['pieces'][number] | null = null;
  private float = 0;
  /** Where the block happens: the middle of the floating shield, or of the one on the arm (world). */
  shieldAt(): THREE.Vector3 | null {
    return this.floater?.object.getWorldPosition(new THREE.Vector3()) ?? null;
  }
  /** Guns kick, wings open on the jets, the core beats with the lamps. */
  private workGear(dt: number) {
    const at = this.attack, kick = at.kind === 'fire' && at.t >= CONTACT ? Math.exp(-(at.t - CONTACT) * 5) : 0;
    for (const p of this.kit?.pieces ?? []) {
      if (p.spin && !this.isDown) p.object.rotation[p.spin.axis] += p.spin.speed * dt * (p.move === 'pulse' ? this.lamp.value : 1);
      if (p.move === 'recoil') p.object.position.z = p.home.z - 0.75 * kick;
      else if (p.move === 'flare') p.object.rotation.z = p.side * (0.05 * Math.sin(this.idle * 0.9) + 0.42 * Math.max(this.air, 0.6 * this.raise) - 0.3 * this.down);
      else if (p.move === 'pulse') p.object.scale.setScalar(1 + 0.05 * Math.sin(this.idle * 5) + 0.08 * Math.max(0, this.lamp.value - 1.35));
    }
  }
  /** Hold the shield upright ahead of the body while it blocks; put it back on the arm after. */
  private hoverShield(swing: number) {
    const p = this.floater;
    if (!p) return;
    const k = easeInOut(this.float);
    p.object.position.copy(p.home);
    p.object.quaternion.identity();
    p.object.scale.setScalar(1);
    if (k < 0.001) return;
    const socket = p.object.parent!;
    socket.updateWorldMatrix(true, false);
    this.group.updateWorldMatrix(true, false);
    // It rises a little, breathes in the air, and is driven forward by a shove.
    _hover.compose(_tmp.set(0, 5.5 + 0.16 * Math.sin(this.idle * 2.1), 4.4 + 2.2 * swing), _wq2.setFromAxisAngle(UP, -Math.PI / 2), _dir.setScalar(1.12));
    _hover.premultiply(this.group.matrixWorld).premultiply(_hoverInv.copy(socket.matrixWorld).invert()).decompose(_tmp, _wq2, _dir);
    p.object.position.lerp(_tmp, k);
    p.object.quaternion.slerp(_wq2, k);
    p.object.scale.lerp(_dir, k);
  }
  /** Bullet-time: lift the shield forearm slightly (Aegis cards staged). */
  setRaise(k: number) {
    this.raiseTarget = clamp01(k);
  }
  /** Chest Cannon stance (0..1): square to the enemy, weight back on the heels, arms braced wide. */
  setFiring(k: number) {
    this.firingTarget = clamp01(k);
  }
  private firing = 0;
  private firingTarget = 0;
  /** Shield brace (held through the Kaiju's counter-strike). */
  setBrace(on: boolean) {
    this.braceTarget = on ? 1 : 0;
  }
  /**
   * Combat guard (0 = parade rest in the bay, 1 = battle): left foot forward, right foot back and
   * out, torso bladed 20° with the shield shoulder leading, head still on the enemy.
   */
  setGuard(k: number) {
    const v = clamp01(k);
    if (v === this.guardTarget) return;
    this.guardTarget = v;
    // The stance only changes with the scene: take it at once, then never move a foot again.
    this.guard = v;
    this.ik?.reset();
  }
  /** A jetpack jump: `air` tucks the legs, `squat` puts the weight on the knees (both 0..1). */
  setFlight(air: number, squat: number) {
    this.air = air;
    this.squat = squat;
  }
  private air = 0;
  private squat = 0;
  /** Out of armor: down on one knee, head hanging, until somebody brings it back. */
  setDown(on: boolean, now = false) {
    if (on === this.isDown) return;
    this.isDown = on;
    if (now) this.down = on ? 1 : 0;
    this.ik?.reset();
  }
  private isDown = false;
  private down = 0;
  /** Victory: arms down at its sides, fists by its thighs, nothing raised. */
  proud = false;
  private pride = 0;
  /** Torso / head track this world point (the currently targeted Kaiju part). */
  aimAt(world: THREE.Vector3 | null) {
    this.aim = world ? world.clone() : null;
  }
  /** Heavy hit recoil: the mass is shoved back and settles on a damped bounce. */
  recoil(power: number) {
    this.recoilZ.kick(-9 * power);
    this.recoilPitch.kick(-1.6 * power);
    this.clips?.play('flinch');
    this.skel?.playOnce('recoil', { fadeIn: 0.12, fadeOut: 0.3, speed: 1, until: 0.6, weight: 0.35 + 0.25 * Math.min(1, power) });
    this.attack.planted = false;
    this.attack.t = Math.max(this.attack.t, CONTACT + 0.01);
  }

  /** World position of a socket (falls back to the chest height when the chassis lacks it). */
  anchor(socket: string, out = new THREE.Vector3()): THREE.Vector3 {
    const s = this.sockets.get(socket);
    if (s) return s.getWorldPosition(out);
    return this.group.getWorldPosition(out).add(new THREE.Vector3(0, 6.5, 0));
  }

  /**
   * The mouth of the chest reactor: the middle of whatever is bolted onto the chest socket, or the
   * armour itself when nobody crews the reactor. The Chest Cannon charges and fires from here.
   */
  reactor(out = new THREE.Vector3()): THREE.Vector3 {
    const socket = this.sockets.get('socket_chest');
    const piece = socket?.children.find((c) => c.userData.kcSeat);
    if (!socket || !piece) return this.anchor('socket_chest', out);
    let c = piece.userData.kcCentre as THREE.Vector3 | undefined;
    if (!c) {
      const box = new THREE.Box3().setFromObject(piece, true);
      if (box.isEmpty()) return this.anchor('socket_chest', out);
      c = socket.worldToLocal(box.getCenter(new THREE.Vector3()));
      // A piece still popping into place is measured again next time.
      if (!this.spawning.length) piece.userData.kcCentre = c;
    }
    return socket.localToWorld(out.copy(c));
  }

  /**
   * The blade emitter on the right gauntlet: writes its mouth, the way the blade leaves it (along the
   * forearm, past the fist) and the way the housing faces. Null when nobody crews the blade arm.
   */
  emitter(mouth: THREE.Vector3, dir: THREE.Vector3, out: THREE.Vector3, arm = 0): { asset: string; length: number; width: number; height: number } | null {
    const holder = this.mounted.get('weapon:blade_arm')?.objects[arm];
    const socket = holder?.parent;
    if (!holder || !socket || !holder.userData.kcSeat) return null;
    let box = holder.userData.kcBox as THREE.Box3 | undefined;
    if (!box) {
      if (this.spawning.length) return null;
      box = new THREE.Box3();
      holder.updateWorldMatrix(true, true);
      const inv = holder.matrixWorld.clone().invert(), m = new THREE.Matrix4(), v = new THREE.Vector3();
      holder.traverse((o) => {
        const pos = (o as THREE.Mesh).geometry?.getAttribute('position');
        if (!pos) return;
        m.multiplyMatrices(inv, o.matrixWorld);
        for (let i = 0; i < pos.count; i++) box!.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(m));
      });
      if (box.isEmpty()) return null;
      holder.userData.kcBox = box;
      holder.userData.kcHome = holder.position.clone();
    }
    // The slot's own frame: -Y runs down the forearm to the hand, -X stands off its outside.
    socket.updateWorldMatrix(true, false);
    const k = this.group.scale.x || 1;
    mouth.set((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2).add(holder.position);
    socket.localToWorld(mouth);
    socket.getWorldQuaternion(_wq);
    dir.set(0, -1, 0).applyQuaternion(_wq);
    out.set(arm ? 1 : -1, 0, 0).applyQuaternion(_wq);
    return { asset: holder.userData.kcAsset ?? '', length: (box.max.y - box.min.y) * k, width: (box.max.z - box.min.z) * k, height: (box.max.x - box.min.x) * k };
  }
  /** 0 = stowed, 1 = the rail has run forward and locked. */
  openEmitter(k: number, arm = 0) {
    const holder = this.mounted.get('weapon:blade_arm')?.objects[arm];
    const home = holder?.userData.kcHome as THREE.Vector3 | undefined;
    const box = holder?.userData.kcBox as THREE.Box3 | undefined;
    if (holder && home && box) holder.position.copy(home).setY(home.y - 0.16 * (box.max.y - box.min.y) * k);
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

    this.down += ((this.isDown ? 1 : 0) - this.down) * Math.min(1, dtAction * 5);
    this.workGear(dtScene);

    // Idle: slow hydraulic chest heave over locked feet.
    this.idle += dtScene * IDLE_PACE;
    const heave = Math.sin(this.idle * 0.65);
    const sway = Math.sin(this.idle * 0.4 + 0.6);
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
    const ak = Math.min(1, dtAction * 2);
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
    this.firing += (this.firingTarget - this.firing) * Math.min(1, dtAction * 5);
    y -= 0.32 * this.firing;
    z -= 0.35 * this.firing;
    pitch -= 0.15 * this.firing;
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
      if (at.hold > 0 && at.t >= CONTACT + 0.05) at.hold -= dtAction;
      else at.t += dtAction * (inSnap ? 1.4 : 1);
      const c = easeOutCubic(clamp01(at.t / BEAT.coil));
      const sn = Math.pow(clamp01((at.t - BEAT.coil) / BEAT.snap), 2);
      const r = clamp01((at.t - CONTACT) / BEAT.recover);
      const settle = 1 - easeOutCubic(r);
      const wind = c * (1 - sn);
      const thrown = sn * settle;
      swing = Math.max(wind, thrown);
      y += -HIP_DROP * (wind * (1 - hold) + thrown * 0.55);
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
      } else if (at.kind === 'uppercut') {
        z += -0.6 * wind + 1.8 * thrown;
        yaw += 0.6 * wind - 0.75 * thrown;
        pitch += 0.24 * wind - 0.12 * thrown;
        y += -0.35 * wind + 0.45 * thrown;
      } else if (at.kind === 'ram') {
        z += -0.8 * wind + 2.1 * thrown;
        yaw += -0.85 * Math.max(wind, thrown);
        pitch += 0.1 * wind + 0.24 * thrown;
        y -= 0.3 * wind;
        armL = THREE.MathUtils.lerp(armL, -1.55, Math.max(wind, thrown));
      } else if (at.kind === 'slam') {
        y += 0.2 * wind - 0.75 * thrown;
        pitch += -0.16 * wind + 0.42 * thrown;
        z += -0.2 * wind + 0.35 * thrown;
      } else if (at.kind === 'knee') {
        z += -0.5 * wind + 1.7 * thrown;
        y += 0.55 * thrown;
        pitch += 0.16 * wind - 0.2 * thrown;
        yaw += 0.35 * thrown;
      } else if (at.kind === 'salvo') {
        z += -0.25 * wind - 0.5 * thrown;
        y -= 0.2 * thrown;
        pitch += 0.05 * wind - 0.1 * thrown;
      } else if (at.kind === 'call') {
        pitch += -0.12 * wind + 0.08 * thrown;
        yaw += 0.12 * wind - 0.25 * thrown;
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
    if (this.skel) this.pose(this.skel, dtAction, dtScene, { pitch, yaw, roll, heave, swing, striking, lag: lagNow });
    else {
      this.pivot.rotation.set(pitch, yaw, roll);
      if (this.arms.r) this.arms.r.rotation.x = armR;
      if (this.arms.l) this.arms.l.rotation.x = armL;
    }

    this.footShadows.update(this.ik, this.built);
    // Secondary motion: bolted-on plates and weapons lag behind the mass, then spring back.
    for (const m of this.mounted.values()) for (const o of m.objects) o.rotation.x = lagNow;
  }

  /** Skeletal clips on the four beats, then procedural bone offsets layered on top. */
  private pose(s: SkeletalBody, dtAction: number, dtIdle: number, k: { pitch: number; yaw: number; roll: number; heave: number; swing: number; striking: boolean; lag: number }) {
    const at = this.attack;
    if (this.cleave) {
      if (k.striking && at.kind === 'slash') {
        s.seek('cleave', beatTime(at.t, this.cleave, 0));
        const live = at.t < CONTACT + BEAT.recover;
        s.fade('cleave', live ? 1 : 0, at.t < CONTACT ? BEAT.coil : 0.26);
      } else {
        // Staged cards never start a clip: bullet-time only turns the torso (below).
        s.fade('cleave', 0, 0.28);
      }
    }
    const guard = k.striking && (at.kind === 'guard' || at.kind === 'ram') ? k.swing : 0;
    this.raise += (this.raiseTarget - this.raise) * Math.min(1, dtAction * 3);
    const block = Math.max(this.braceTarget, guard > 0.3 ? 1 : 0);
    const shove = k.striking && at.kind === 'ram' ? 1 : 0;
    if (this.floater) this.float += ((this.isDown ? 0 : Math.max(this.braceTarget, shove && at.t < CONTACT + 0.2 ? 1 : 0)) - this.float) * Math.min(1, dtAction * 7);
    s.fade('brace', this.floater ? 0 : Math.max(block, this.raise * 0.22), block ? 0.2 : 0.4);
    s.update(dtAction, dtIdle);
    this.driveClips(dtAction, dtIdle, k.striking);

    // The mass moves as one on the pivot; the twist and lean go into the spine.
    this.pivot.rotation.set(0, (k.yaw - this.aimYaw) * 0.15, 0);
    const right = _right.set(1, 0, 0).applyQuaternion(this.pivot.getWorldQuaternion(_wq));
    const g = this.guard;
    this.skel?.blendBase('guard', g * GUARD_CLIP);
    // The guard stands bladed; to fire, the chest comes round square to the enemy.
    const blade = -20 * THREE.MathUtils.DEG2RAD * g * (1 - this.firing);
    if (this.ik) {
      const leg = this.ik.legs[0]?.length ?? 5;
      if (this.isDown) {
        // One foot planted ahead, the other knee on the ground under the hip.
        this.ik.stance.Left.set(0.3, 0.42 * leg);
        this.ik.stance.Right.set(-0.2, -0.44 * leg);
      } else {
        this.ik.stance.Left.set(0.25 * g, 0.95 * g);
        this.ik.stance.Right.set(-0.45 * g, -0.75 * g);
      }
      this.ik.maxDrop = Math.max(MAX_DROP, 0.44 * this.down, 0.4 * this.squat);
      this.ik.stiff = 15 + 25 * Math.max(this.squat, this.air);
      this.ik.sag = Math.max(0.42 * this.down, 0.36 * this.squat) * leg;
      this.ik.air = this.air * (1 - this.down);
    }
    const twist = blade + this.aimYaw + (k.yaw - this.aimYaw) * 0.45;
    const spine = s.bone('Spine');
    const spine1 = s.bone('Spine1');
    const spine2 = s.bone('Spine2');
    const head = s.bone('Head');
    if (spine) {
      rotateWorld(spine, UP, twist * 0.35);
    }
    if (spine1) rotateWorld(spine1, UP, twist * 0.35);
    if (spine2) {
      rotateWorld(spine2, UP, twist * 0.3);
      // Hydraulic chest heave.
      spine2.scale.set(1 + k.heave * 0.014, 1 + k.heave * 0.006, 1 + k.heave * 0.018);
    }
    // All of the lean goes through one limiter: clips and recoil can never add up to a fold.
    if (this.trunk) {
      this.trunk.pitch = (k.pitch + 0.3 * this.squat) * (1 - this.down) + 0.36 * this.down;
      this.trunk.roll = k.roll + 0.05 * this.down;
      this.trunk.apply();
    }
    // Head / visor lock on the target, a little ahead of the torso.
    if (head) {
      rotateWorld(head, UP, this.aimYaw * 0.55 - blade * 0.9);
      rotateWorld(head, right, this.aimPitch * 1.2 * (1 - this.down) + 0.42 * this.down);
    }
    // Pauldrons lag behind the mass and spring back.
    for (const n of ['LeftShoulder', 'RightShoulder']) {
      const b = s.bone(n);
      if (b) rotateWorld(b, right, k.lag * 0.55);
    }
    this.pride += ((this.proud ? 1 : 0) - this.pride) * Math.min(1, dtIdle * 5);
    if (!this.proud && this.pride < 0.02) this.pride = 0;
    if (this.pride > 0) {
      const fwd = _fwd.set(0, 0, 1).applyQuaternion(_wq);
      for (const side of ['Right', 'Left']) {
        const arm = s.bone(`${side}Arm`), fore = s.bone(`${side}ForeArm`), hand = s.bone(`${side}Hand`);
        if (!arm || !fore || !hand) continue;
        const out = side === 'Left' ? 1 : -1;
        aimBone(arm, fore, _dir.copy(UP).negate().addScaledVector(right, 0.62 * out).addScaledVector(fwd, -0.12).normalize(), this.pride);
        aimBone(fore, hand, _dir.copy(UP).negate().addScaledVector(right, 0.16 * out).addScaledVector(fwd, 0.42).normalize(), this.pride);
      }
    }
    if (this.down > 0.01) {
      // One fist on the paving, the other arm across the raised knee.
      const fwd = _fwd.set(0, 0, 1).applyQuaternion(_wq);
      for (const [side, way, ahead] of [['Right', -1, 0.12], ['Left', 1, 0.62]] as const) {
        const arm = s.bone(`${side}Arm`), fore = s.bone(`${side}ForeArm`), hand = s.bone(`${side}Hand`);
        if (!arm || !fore || !hand) continue;
        aimBone(arm, fore, _dir.copy(UP).negate().addScaledVector(right, 0.3 * way).addScaledVector(fwd, ahead).normalize(), this.down);
        aimBone(fore, hand, _dir.copy(UP).multiplyScalar(-1).addScaledVector(right, -0.1 * way).addScaledVector(fwd, 0.25).normalize(), this.down);
      }
    }
    // In over the wind-up, held through the blow, out with the recovery.
    const put = !k.striking ? 0 : at.t < CONTACT ? easeOutCubic(clamp01(at.t / BEAT.coil)) : 1 - easeOutCubic(clamp01((at.t - CONTACT) / BEAT.recover));
    const loose = Math.max(this.air * 0.8, this.squat * 0.85) * (1 - this.down) * (1 - this.brace) * (1 - put);
    if (loose > 0.01) {
      // Arms thrown back out of the wind on the jets, and out wide for balance as it lands.
      const fwd = _fwd.set(0, 0, 1).applyQuaternion(_wq), wide = 0.45 + 0.5 * this.squat, aft = -0.75 * this.air - 0.3 * this.squat;
      for (const [side, out] of [['Left', 1], ['Right', -1]] as const) {
        const arm = s.bone(`${side}Arm`), fore = s.bone(`${side}ForeArm`), hand = s.bone(`${side}Hand`);
        if (!arm || !fore || !hand) continue;
        aimBone(arm, fore, _dir.copy(UP).negate().addScaledVector(right, wide * out).addScaledVector(fwd, aft).normalize(), loose);
        aimBone(fore, hand, _dir.copy(UP).negate().addScaledVector(right, 0.35 * out).addScaledVector(fwd, aft + 0.55).normalize(), loose);
      }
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
    const arms = k.striking ? ARMS[at.kind] : undefined;
    if (arms && put > 0.01) {
      const fwd = _fwd.set(0, 0, 1).applyQuaternion(_wq);
      const u = Math.pow(clamp01((at.t - BEAT.coil) / BEAT.snap), 1.4);
      for (const [side, out] of [['Left', 1], ['Right', -1]] as const) {
        const path = (side === 'Left' ? arms.left : arms.right) ?? arms.both;
        const arm = s.bone(`${side}Arm`), fore = s.bone(`${side}ForeArm`), hand = s.bone(`${side}Hand`);
        if (!path || !arm || !fore || !hand) continue;
        const mix = (i: number) => (1 - u) * (1 - u) * path[0][i] + 2 * u * (1 - u) * path[1][i] + u * u * path[2][i];
        const dir = _dir.copy(right).multiplyScalar(mix(0) * out).addScaledVector(UP, mix(1)).addScaledVector(fwd, mix(2)).normalize();
        aimBone(arm, fore, dir, put);
        aimBone(fore, hand, dir, put);
      }
    }
    if (this.firing > 0.01) {
      // Elbows out, fists low: braced against the recoil, and clear of the line of fire.
      const fwd = _fwd.set(0, 0, 1).applyQuaternion(_wq);
      for (const [side, out] of [['Left', 1], ['Right', -1]] as const) {
        const arm = s.bone(`${side}Arm`), fore = s.bone(`${side}ForeArm`), hand = s.bone(`${side}Hand`);
        if (!arm || !fore || !hand) continue;
        aimBone(arm, fore, _dir.copy(right).multiplyScalar(0.86 * out).addScaledVector(UP, -0.42).addScaledVector(fwd, -0.3).normalize(), this.firing);
        aimBone(fore, hand, _dir.copy(right).multiplyScalar(0.5 * out).addScaledVector(UP, -0.78).addScaledVector(fwd, 0.12).normalize(), this.firing);
      }
    }
    if (this.floater && this.float > 0.01) {
      // Both palms out, holding the field up; the shield hangs in the air ahead of them.
      const fwd = _fwd.set(0, 0, 1).applyQuaternion(this.group.getWorldQuaternion(_wq)), side = _right.set(1, 0, 0).applyQuaternion(_wq);
      for (const [n, out, up, ahead] of [['Left', 1, 0.05, 1], ['Right', -1, -0.3, 0.8]] as const) {
        const arm = s.bone(`${n}Arm`), fore = s.bone(`${n}ForeArm`), hand = s.bone(`${n}Hand`);
        if (!arm || !fore || !hand) continue;
        aimBone(arm, fore, _dir.copy(fwd).multiplyScalar(ahead).addScaledVector(side, 0.45 * out).addScaledVector(UP, up - 0.3).normalize(), this.float);
        aimBone(fore, hand, _dir.copy(fwd).addScaledVector(side, -0.12 * out).addScaledVector(UP, up + 0.25).normalize(), this.float);
      }
    }
    this.clips?.applyOver();
    if (this.ik) fromClips(this.ik, this.isDown ? null : this.clips);
    // Last of all: hold the hips over the planted feet.
    if (this.ik) {
      this.ik.carry.copy(this.pivot.position);
      this.ik.solve(dtAction);
    }
    // The flying knee: in the air, so after the feet have been solved. Down on the ground it stands on that foot.
    const up = k.striking && at.kind === 'knee' ? put * clamp01(at.t / BEAT.coil) * clamp01(this.air * 3) : 0;
    const thigh = s.bone('RightUpLeg'), shin = s.bone('RightLeg'), foot = s.bone('RightFoot');
    if (up > 0.01 && thigh && shin && foot) {
      const fwd = _fwd.set(0, 0, 1).applyQuaternion(_wq);
      aimBone(thigh, shin, _dir.copy(fwd).addScaledVector(UP, 0.22).normalize(), up);
      aimBone(shin, foot, _dir.copy(fwd).multiplyScalar(-0.55).addScaledVector(UP, -0.8).normalize(), up);
    }
    if (this.socketRef) followSkin(this.socketRef.char.root, this.sockets.values());
    this.hoverShield(shove * put);
  }
}

const _hover = new THREE.Matrix4(), _hoverInv = new THREE.Matrix4(), _wq2 = new THREE.Quaternion();
const easeInOut = (x: number) => x * x * (3 - 2 * x);

const _heat = new THREE.Color();
const _right = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _wq = new THREE.Quaternion();

/** Foot IK for a rigged character standing on `ground`'s floor, with the soles measured from its skin. */
/** What the clips in play have to say about hips and feet. */
function fromClips(ik: FootIKSolver, clips: CustomClipPlayer | null) {
  ik.free = clips?.freeHips ?? 0;
  ik.hover = clips?.jump ?? 0;
  ik.sag *= 1 - (clips?.captured ?? 0);
}
function makeFootIK(char: MeshyCharacter, ground: THREE.Object3D): FootIKSolver {
  resetPose(char);
  const sole = (leg: string) => {
    let y = Infinity;
    for (const n of [`${leg}Foot`, `${leg}ToeBase`]) {
      if (!char.bones.has(n)) continue;
      const b = boneBounds(char, n);
      if (!b.isEmpty()) y = Math.min(y, b.min.y);
    }
    return Number.isFinite(y) ? y : 0;
  };
  return new FootIKSolver({ ground, root: char.root, bone: (n) => char.bones.get(n), soleY: { Left: sole('Left'), Right: sole('Right'), LeftFore: sole('LeftFore'), RightFore: sole('RightFore') } });
}

/** Soft contact-shadow pools that sit under each planted foot. */
class FootShadows {
  private discs: THREE.Mesh[] = [];
  private static tex: THREE.Texture | null = null;
  constructor(private parent: THREE.Object3D, private radius: number) {}
  update(ik: FootIKSolver | null, visible: boolean) {
    const legs = ik && visible ? ik.legs : [];
    while (this.discs.length < legs.length) {
      if (!FootShadows.tex) {
        const c = document.createElement('canvas');
        c.width = c.height = 64;
        const g = c.getContext('2d')!;
        const grad = g.createRadialGradient(32, 32, 2, 32, 32, 32);
        grad.addColorStop(0, 'rgba(0,0,0,0.85)');
        grad.addColorStop(0.55, 'rgba(0,0,0,0.45)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, 64, 64);
        FootShadows.tex = new THREE.CanvasTexture(c);
      }
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: FootShadows.tex, transparent: true, depthWrite: false, fog: false, toneMapped: false }));
      m.rotation.x = -Math.PI / 2;
      m.renderOrder = 2;
      this.parent.add(m);
      this.discs.push(m);
    }
    this.discs.forEach((m, i) => {
      const leg = legs[i];
      m.visible = !!leg;
      if (!leg) return;
      this.parent.worldToLocal(m.position.copy(leg.contact));
      m.position.y = 0.04;
      // Tight and dark when the sole is down, wide and faint as it lifts.
      const k = THREE.MathUtils.clamp(leg.weight * (1 - leg.lift * 1.2) * (1 - (ik?.hover ?? 0) * 1.5), 0, 1);
      m.scale.setScalar(this.radius * (2.9 - 0.9 * k));
      (m.material as THREE.MeshBasicMaterial).opacity = 0.25 + 0.5 * k;
    });
  }
}

function sig(s: Slot): string {
  return `${s.asset}|${s.mounts.map((m) => `${m.socket}${m.mirror ? '~' : ''}`).join(',')}`;
}

// ---------------------------------------------------------------------------------------------
// Enemy Kaiju: body + one separate textured mesh per breakable part on a named socket. Parts ride
// the body's motion (breath, lunge, flinch) until they break, then tumble free in world space.
// ---------------------------------------------------------------------------------------------
type PartMotion = 'jaw' | 'tail' | 'plate' | 'wing';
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
  /** The patch of living skin that stands for a chunk while it is on the body, and what closes the hole after. */
  patch?: THREE.SkinnedMesh;
  cap?: THREE.BufferGeometry | null;
  /** The corner of the skin nearest its middle: where to aim, whatever joints carry it. */
  aim?: number;
  /** The parts its wound would be left hanging on. */
  rests?: number[];
  pieces?: { o: THREE.Object3D; at: THREE.Vector3 }[];
  radius: number;
  /** Bounding-box centre in the part's local space. */
  centre: THREE.Vector3;
  /** Whip-tail segment bones, root → tip (empty for rigid parts). */
  chain: THREE.Bone[];
  /** A pair of wings, left then right, each hinged on the middle of the back. */
  wings?: THREE.Object3D[];
}
/**
 * Cut a matched pair sculpted as one mesh (wings on a shared root) down its middle, so each half can
 * swing on its own. Returns the two halves, +X first.
 */
function splitPair(root: THREE.Object3D): THREE.Object3D[] {
  const halves: THREE.Object3D[] = [];
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => void ((o as THREE.Mesh).isMesh && meshes.push(o as THREE.Mesh)));
  for (const m of meshes) {
    const pos = m.geometry.attributes.position, index = m.geometry.index;
    const n = index ? index.count : pos.count;
    const side: number[][] = [[], []];
    for (let i = 0; i < n; i += 3) {
      const t = [0, 1, 2].map((k) => (index ? index.getX(i + k) : i + k));
      side[t.reduce((x, v) => x + pos.getX(v), 0) >= 0 ? 0 : 1].push(...t);
    }
    side.forEach((tris) => {
      const g = new THREE.BufferGeometry();
      for (const [name, a] of Object.entries(m.geometry.attributes)) g.setAttribute(name, a);
      g.setIndex(tris);
      const half = new THREE.Mesh(g, m.material);
      half.castShadow = half.receiveShadow = true;
      const hinge = new THREE.Group();
      hinge.position.copy(m.position);
      hinge.quaternion.copy(m.quaternion);
      hinge.scale.copy(m.scale);
      const swing = new THREE.Group();
      swing.add(half);
      hinge.add(swing);
      m.parent!.add(hinge);
      halves.push(swing);
    });
    m.removeFromParent();
  }
  return halves;
}

const FLIP_X = new THREE.Vector3(-1, 1, 1);
interface ArenaProp {
  model: string;
  /** World height the prop is scaled to. */
  height: number;
  at: [number, number, number];
  yaw?: number;
}
/** The duel runs along X through the origin and the camera sits on +Z, so -Z is the backdrop. */
export const ARENA_PROPS: Record<string, ArenaProp[]> = {
  // Everything here is sized against an 80 m Titan (10 units); the small stuff is in scenery.ts.
  'arenas/coastal_harbor': [
    { model: 'meshy/harbor_gantry_crane.glb', height: 7.5, at: [-10.5, 0, -10], yaw: 8 },
    { model: 'meshy/shipping_container_stack.glb', height: 1.7, at: [6.5, 0, -7.5], yaw: -20 },
    { model: 'meshy/shipping_container_stack.glb', height: 1.5, at: [-6, 0, -6.4], yaw: 35 },
  ],
  'arenas/neon_downtown': [{ model: 'meshy/shattered_highway_overpass.glb', height: 3.4, at: [4, -0.1, -8.6], yaw: 90 }],
  'arenas/volcanic_caldera': [
    { model: 'meshy/volcanic_basalt_spire.glb', height: 24, at: [-10, 0, -31], yaw: 0 },
    { model: 'meshy/volcanic_basalt_spire.glb', height: 32, at: [16, 0, -36], yaw: 140 },
  ],
};
/** The mirrored half of a paired part, kept on its own bone while the part is attached. */
interface Twin {
  part: number;
  twin: THREE.Object3D;
  target: THREE.Object3D;
}
interface Debris {
  object: THREE.Object3D;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  rest: boolean;
  radius: number;
  /** Seconds it goes on burning, and what it leaves behind it. */
  hot: number;
}

/** Tentacles that have joints of their own: where in the slow wave each one is, and how freely it swings. */
const TENTACLES: [name: string, phase: number, reach: number][] = [['TailFork', 2.1, 1], ['MidTentacle', 4.2, 0.9], ['LeftTentacle', 1.3, 1.2], ['RightTentacle', 3.4, 1.2], ['LeftLowTentacle', 5.1, 0.8], ['RightLowTentacle', 0.4, 1]];
const motionOf = (socket: string): PartMotion => (/jaw|maw|mandible/.test(socket) ? 'jaw' : /wing/.test(socket) ? 'wing' : /tail|tentacle|whip|claw/.test(socket) ? 'tail' : 'plate');

/** Seconds a Kaiju takes to go down. */
const DEATH_S = 1.25;
const ALBEDO_LIFT = 1.4;
/** How far below the horizon a Kaiju's face may point (radians) before its head is lifted. */
const MAX_BOW = 0.1;
const STUMP_HOT = new THREE.Color(0xe2560f).multiplyScalar(EMISSIVE_CAP);
const _v3 = new THREE.Vector3();
const STUMP_COLD = new THREE.Color(0x3a0f06);

/**
 * How each body stands in a fight. `yaw` (degrees) turns the group off the straight line to the Titan,
 * + towards the audience. The lens sits 32-64° off that line on the Titan's side, so a chest square to
 * the Titan reads as front-on; with each idle clip's own twist (8-17°) cancelled and the chest turned
 * about 15° past the Titan, the audience gets a three-quarter profile. The head stays on the Titan.
 */
const COMBAT_STANCE: Record<string, { yaw: number }> = {
  razormaw: { yaw: -23 },
  ironback: { yaw: -31 },
  kraken: { yaw: -31 },
  trench_hound: { yaw: -14 },
  volt_shrike: { yaw: -27 },
};
/** Every Kaiju leans into the fight by this much, whatever its idle clip sways through (radians). */
const COMBAT_LEAN = 6;
/** How far neck and head may turn off the body to keep the Titan in sight. */
const GAZE_MAX = 42 * THREE.MathUtils.DEG2RAD;
/** On four legs the neck reaches out ahead of the chest, and turns further. */
const GAZE_MAX_LONG = 58 * THREE.MathUtils.DEG2RAD;

/** Kaiju whose baked vents are not cyan. */
const VENT_PAINT: Record<string, VentPaint> = { razormaw: 'amber', trench_hound: 'amber', ironback: 'amber', kraken_zero: 'violet' };

export class KaijuRig {
  readonly group = new THREE.Group();
  readonly pivot = new THREE.Group();
  id = '';
  /** Distance from the group origin to the Kaiju's nose along its facing axis. */
  reach = 8;
  height = 10;
  /** A torn-off part hit the ground (world position, impact speed). */
  onDebrisBounce: (pos: THREE.Vector3, speed: number) => void = () => undefined;
  /** A torn-off piece in the air, still burning (world position, 0..1 heat). */
  onDebrisTrail: (pos: THREE.Vector3, heat: number, radius: number) => void = () => undefined;
  /** A foot came down hard (world position of the sole, 0..1 power). */
  onStomp: (pos: THREE.Vector3, power: number) => void = () => undefined;
  ik: FootIKSolver | null = null;
  private footShadows = new FootShadows(this.group, 1.9);
  private body: THREE.Group | null = null;
  private parts = new Map<number, PartRig>();
  private debris: Debris[] = [];
  private twins: Twin[] = [];
  private bodyMats: THREE.MeshStandardMaterial[] = [];
  private bodyFlash = 0;
  private clock = 0;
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
  private ventColor = { value: new THREE.Color(0x2ef2e2) };
  /** How hard this wave's Kaiju glows (1 = as painted). */
  private boost = 1;
  private char: MeshyCharacter | null = null;
  private bodyAsset = '';
  private offsets: Record<string, SocketOffset> = {};
  private slots = new Map<string, THREE.Object3D>();

  /** What is in its chest, and where a split model's own chest plates are kept. */
  core: CoreRig | null = null;
  private chest: { object: THREE.Object3D; socket: THREE.Object3D } | null = null;
  /** Give the body its lifted-out patches back. */
  private unpeel: (() => void) | null = null;
  private chestPatch: THREE.SkinnedMesh | null = null;
  /** The chunks of a split model are on it, not the stand-ins. */
  split = false;
  /** The lights of the hide, before their heartbeat. */
  private ventBase = 0.5;
  private pulseT = 0;
  /** Its attacks, once it has a skeleton to attack with. */
  attack: KaijuAttackRig | null = null;
  /** What its hide is lit by from inside: one set of uniforms for every body it takes. */
  readonly hot: HotUniforms = { spots: { value: Array.from({ length: HOTSPOTS }, () => new THREE.Vector4(0, -99, 0, 1)) }, light: { value: new Float32Array(HOTSPOTS) }, color: { value: new THREE.Color() } };
  /** Looking up at something in the sky (0..1). */
  private craneTo = 0;
  private crane = 0;

  /** `ground`: what torn-off pieces lie on. It may turn under the fight. */
  constructor(private loader: ScultaAssetLoader, private ground: THREE.Object3D) {
    this.group.add(this.pivot);
  }

  lookUp(k: number) {
    this.craneTo = k;
  }
  /** 0.7 to 1 and down to 0.4: every light on the hide beats together. */
  get heartbeat() {
    return Math.sin(this.pulseT * 2.2) * 0.3 + 0.7;
  }

  /** Points on its posed skin, in the world: what may not be walked into. */
  livePoints(per = 420): THREE.Vector3[] {
    const out: THREE.Vector3[] = [], v = new THREE.Vector3();
    if (!this.body) return out;
    this.group.updateWorldMatrix(true, true);
    this.pivot.traverse((o) => {
      const m = o as THREE.Mesh, pos = m.isMesh ? (m.geometry.getAttribute('position') as THREE.BufferAttribute | undefined) : undefined;
      if (!pos || !m.visible || m.userData.patch || (m.material as THREE.Material).transparent || (m.material as THREE.Material).blending === THREE.AdditiveBlending) return;
      const step = Math.max(1, Math.floor(pos.count / (m === (this.char?.skinned as THREE.Mesh) ? per * 4 : per)));
      for (let i = 0; i < pos.count; i += step) out.push(m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld).clone());
    });
    return out;
  }
  /** Half the size of a part, in the world. */
  partSize(index: number) {
    return (this.parts.get(index)?.radius ?? 1) * this.group.scale.x;
  }

  /** The hole under a split model's chest plates. */
  private openChest() {
    if (this.chestPatch) this.chestPatch.visible = false;
  }

  /** The plates over the Core are blown off it. Returns where, or null if it was open already. */
  burstCore(): THREE.Vector3 | null {
    const c = this.core;
    if (!c || c.open) return null;
    const out = c.out(), at = c.at(), side = new THREE.Vector3(), q = new THREE.Vector3();
    const loose = this.chest ? [this.chest.object] : c.plates;
    this.openChest();
    for (const o of loose) {
      o.visible = true;
      o.getWorldPosition(q);
      this.ground.attach(o);
      side.copy(q).sub(at);
      const vel = out.clone().multiplyScalar(8 + 4 * Math.random()).addScaledVector(side.normalize(), 7 + 3 * Math.random());
      vel.y += 5 + 3 * Math.random();
      this.toss(o, vel, c.size * 0.35, 1.6);
    }
    this.chest = null;
    c.burst();
    this.bodyFlash = 0.6;
    return at;
  }
  /** `vel` in the world; the piece is already lying in the ground's own space. */
  private toss(object: THREE.Object3D, vel: THREE.Vector3, radius: number, hot: number) {
    const turn = this.ground.getWorldQuaternion(new THREE.Quaternion()).invert();
    this.debris.push({ object, vel: vel.applyQuaternion(turn), spin: new THREE.Vector3((Math.random() - 0.5) * 9, (Math.random() - 0.5) * 7, (Math.random() - 0.5) * 9), rest: false, radius, hot });
  }

  setPaint(paint: Paint) {
    this.paint = paint;
    applyPaintTo(this.pivot, paint);
    for (const p of this.parts.values()) applyPaintTo(p.object, paint);
  }

  /** The rest-pose facing direction in the head bone's own frame. */
  private faceLocal: THREE.Vector3 | null = null;
  private trunk: TrunkGovernor | null = null;
  /** Trunk lean from hits (radians, + = forward) and the head snap that leads it. Heavily damped. */
  private leanSpring = new Spring(9, 0.95);
  private snapSpring = new Spring(12, 0.6);
  /** A toppled part keeps the Kaiju hunched (0..1) until it recovers. */
  private hunchTarget = 0;
  private hunch = 0;
  private shudder = 9;
  private trim = 0;
  /** This body's combat lean, and how far it may fold over (a quadruped hardly can). */
  private lean = 0;
  private fold = 1;
  /** What the head keeps its eyes on (the Titan's chest). */
  private gazeAt: THREE.Vector3 | null = null;
  private gaze = 0;
  /** 1 = alive; every light on the body goes out with it. */
  private ember = 1;
  lookAt(world: THREE.Vector3 | null) {
    this.gazeAt = world;
  }
  /** The Core is gone: no flash, vent, wound or wind-up glow outlives it. */
  quench() {
    this.ember = 0;
    this.bodyFlash = 0;
    this.windup = 0;
    this.ventBase = this.vent.value = 0;
    for (const p of this.parts.values()) {
      p.flash = 0;
      if (p.stump) p.stump.userData.heat = 0;
    }
  }
  /** Torn-off parts stay in the arena they fell in. */
  clearDebris() {
    for (const d of this.debris) d.object.visible = false;
  }
  /** Eased stagger envelope. */
  private bend = 0;

  /** Combat simulator: the whole creature becomes a translucent projection (see paint.ts). */
  setHolo(on: boolean) {
    if (this.paint) this.paint.uHolo.value = on ? 1 : 0;
    this.pivot.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!(m as THREE.MeshStandardMaterial).isMeshStandardMaterial) continue;
        // Depth is still written, so only its nearest surface shows: a shell of light, no insides.
        if (on && !m.userData.solid) {
          m.userData.solid = { transparent: m.transparent };
          m.transparent = true;
          m.needsUpdate = true;
        } else if (!on && m.userData.solid) {
          m.transparent = m.userData.solid.transparent;
          delete m.userData.solid;
          m.needsUpdate = true;
        }
      }
    });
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

  /** `split`: the file of loose chunks this body may have, and which of them is which part. */
  async build(view: KaijuView, split?: { file: string; meshes: Record<string, string[]> }) {
    // Five waves, three bodies: size, hide tint and glow are what tell them apart.
    this.glow = new THREE.Color(view.emissive_color);
    this.ventColor.value.set(view.emissive_color);
    this.boost = view.emissive_boost;
    this.ventBase = this.vent.value = 0.5 * view.emissive_boost;
    this.ember = 1;
    this.trim = 0;
    const spec = MESHY_BODIES[view.asset_id];
    if (spec) return this.buildSkeletal(view, (await Promise.all([loadMeshyCharacter(spec), postures()]))[0], split);
    const body = await this.loader.load(view.asset_id);
    const sockets = findSockets(body);
    const loaded = await Promise.all(view.parts.map((p) => this.loader.load(p.asset_id)));
    this.clear();
    this.skel = null;
    this.clips?.dispose();
    this.clips = null;
    this.ik = null;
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
    this.windup = 0;
    this.stagger = 0;
    this.bend = 0;
    this.hunch = this.hunchTarget = 0;
    this.group.position.y = 0;
    this.enrage = view.phase2 ? 1 : 0;
    this.pivot.visible = true;
  }

  /** Rigged body: breakable parts are mounted on skeleton bones and ride every clip. */
  private async buildSkeletal(view: KaijuView, char: MeshyCharacter, split?: { file: string; meshes: Record<string, string[]> }) {
    const head = boneBounds(char, 'Head');
    const headSize = head.getSize(new THREE.Vector3());
    const tall = char.half.y * 2;
    const chunks = await loadChunks(split, char);
    const loaded = await Promise.all(
      view.parts.map(async (p) => {
        const chunk = chunks?.get(p.id);
        if (chunk) return { object: chunk.object, mats: chunk.mats, chain: [] as THREE.Bone[] };
        // A split model is whole: ornaments that cannot be broken are part of its body already.
        if (chunks && !p.active) return null;
        const m = MESHY_PARTS[p.asset_id];
        if (m?.kind === 'jaw') return loadJawArmor(m.model, headSize.x * 1.3);
        if (m?.kind === 'tail') return loadWhipTail(m.model, tall * 0.9);
        const object = await this.loader.load(p.asset_id);
        return { object, mats: materialsOf(object), chain: [] as THREE.Bone[] };
      }),
    );
    this.clear();
    this.split = !!chunks;
    // A body bends, its chunks do not: until they come off, patches of the hide itself stand for them.
    const peeled = chunks ? peel(char, chunks) : null;
    this.unpeel = peeled?.undo ?? null;
    const plates = chunks?.get('core');
    this.chestPatch = peeled?.patches.get('core') ?? null;
    const skins = [...(peeled?.patches.values() ?? [])].map((m) => m.material as THREE.MeshStandardMaterial);
    this.group.scale.setScalar(1);
    this.char = char;
    this.bodyAsset = view.asset_id;
    this.offsets = structuredClone(SOCKET_OFFSETS[view.asset_id] ?? {});
    this.body = char.root;
    this.id = view.id;
    this.bodyMats = this.chestPatch ? [...char.mats, this.chestPatch.material as THREE.MeshStandardMaterial] : char.mats;
    this.pivot.position.set(0, 0, 0);
    this.pivot.rotation.set(0, 0, 0);
    this.pivot.scale.setScalar(1);
    this.pivot.add(char.root);
    this.pivot.updateWorldMatrix(true, true);
    resetPose(char);
    for (const m of [...char.mats, ...loaded.flatMap((l) => l?.mats ?? []), ...(plates?.mats ?? []), ...skins]) {
      addAlbedoLift(m);
      addWetHide(m);
      addHotspots(m, this.hot);
    }
    for (const m of [...char.mats, ...(plates?.mats ?? []), ...skins]) if (!m.userData.kcVent) {
      addVentGlow(m, this.vent, this.ventColor, VENT_PAINT[view.rig]);
      m.userData.kcVent = true;
    }
    // The baked hide is a very dark slate; lift it so the forms read under the storm lighting.
    // A tint should change the hide's hue, not its brightness: give back the light it filters out.
    const hide = new THREE.Color(view.albedo_tint);
    const lum = 0.2126 * hide.r + 0.7152 * hide.g + 0.0722 * hide.b;
    hide.multiplyScalar(ALBEDO_LIFT * Math.min(2.2, 1 / Math.max(0.1, lum)));
    for (const m of [...char.mats, ...loaded.flatMap((l) => l?.mats ?? []), ...(plates?.mats ?? []), ...skins]) (m.color.copy(hide), delete m.userData.bare);
    const rootQuat = char.root.getWorldQuaternion(new THREE.Quaternion());
    const skull = char.bones.get('Head')!.getWorldQuaternion(new THREE.Quaternion());
    this.faceLocal = new THREE.Vector3(0, 0, 1).applyQuaternion(rootQuat).applyQuaternion(skull.invert());
    const local = (bone: string) => char.root.worldToLocal(char.bones.get(bone)!.getWorldPosition(new THREE.Vector3()));
    const wings = new Map<number, THREE.Object3D[]>();
    view.parts.forEach((p, i) => {
      const part = loaded[i];
      if (!part) return;
      const kind = MESHY_PARTS[p.asset_id]?.kind;
      let bone = 'Spine2';
      let pos = local('Spine2');
      const chest = local('Spine2');
      if (/horn/.test(p.socket)) {
        bone = 'Head';
        // Rooted on the brow, thrusting forward.
        pos = new THREE.Vector3(0, head.min.y + headSize.y * 0.72, head.min.z + headSize.z * 0.8);
      } else if (/crown/.test(p.socket)) {
        bone = 'Head';
        pos = new THREE.Vector3(0, head.max.y - headSize.y * 0.12, head.min.z + headSize.z * 0.45);
      } else if (kind === 'jaw' || /jaw|maw|head/.test(p.socket)) {
        bone = 'Head';
        // Slung under the snout: lower third of the head, towards the face.
        pos = new THREE.Vector3(0, head.min.y + headSize.y * 0.1, head.min.z + headSize.z * 0.82);
      } else if (kind === 'tail' || /tail/.test(p.socket)) {
        bone = 'Hips';
        const hips = local('Hips');
        pos = new THREE.Vector3(0, hips.y - tall * 0.03, -char.half.z * 0.55);
      } else if (/vents|back/.test(p.socket)) {
        pos = new THREE.Vector3(0, chest.y + tall * 0.02, -char.half.z * 0.7);
      } else if (/carapace|chest/.test(p.socket)) {
        pos = new THREE.Vector3(0, chest.y - tall * 0.03, char.half.z * 0.7);
      } else if (/tentacle/.test(p.socket) && char.bones.has('LeftShoulder')) {
        bone = 'LeftShoulder';
        pos = local('LeftArm').add(new THREE.Vector3(0, tall * 0.02, -char.half.z * 0.3));
      } else if (/claws/.test(p.socket) && char.bones.has('RightHand')) {
        bone = 'RightHand';
        pos = local('RightHand');
      }
      // Rigid parts go on a measured bone slot: pivot-normalised, sized against the torso and stood
      // off the host bone's skin, so nothing is buried in (or run through) the body.
      const chunk = chunks?.get(p.id);
      const slotSpec = chunk || (!kind && !/claws/.test(p.socket)) ? kaijuSlotFor(p.socket) : undefined;
      let socket: THREE.Object3D;
      if (chunk) {
        // Already the right piece in the right place: it only has to follow the bone it grew on.
        const host = slotSpec && char.bones.has(slotSpec.bone) ? slotSpec.bone : bone;
        socket = boneSocket(char.bones.get(host)!, `socket_${p.socket}`, char.root.localToWorld(chunk.centre.clone()), rootQuat);
        socket.userData.kcSocket = true;
      } else if (slotSpec && char.bones.has(slotSpec.bone)) {
        const name = `socket_${p.socket}`;
        const off = this.offsets[name];
        const spec: MountSpec = { ...slotSpec };
        if (off?.bone && char.bones.has(off.bone)) spec.bone = off.bone;
        if (off?.at !== undefined) spec.at = off.at;
        socket = makeSlot(char, name, spec, tall * 0.36);
        applySocketOffset(socket, off);
        if (motionOf(p.socket) === 'wing') wings.set(p.index, splitPair(part.object));
        const seated = seatAttachment(char, socket, part.object, { asset: p.asset_id, unit: tall * 0.36 });
        seated.holder.userData.kcAsset = p.asset_id;
        const wrap = new THREE.Group();
        wrap.add(seated.holder);
        part.object = wrap;
        this.slots.set(name, socket);
      } else {
        socket = boneSocket(char.bones.get(bone)!, `socket_${p.socket}`, char.root.localToWorld(pos), rootQuat);
        socket.userData.kcSocket = true;
      }
      // A left/right pair (claw gauntlets): the right piece rides the right hand; its mirrored
      // twin stays part of the same object (so it breaks and regrows as one) but is re-seated on
      // the left hand every frame.
      const patch = chunk ? peeled!.patches.get(p.id) : undefined;
      if (!chunk && bone === 'RightHand' && part.object.children.length === 2 && char.bones.has('LeftHand')) {
        const [right, twin] = part.object.children;
        const c = new THREE.Box3().setFromObject(right).getCenter(new THREE.Vector3());
        right.position.sub(c);
        const seat = (g: THREE.Group) => void (g.rotation.y = Math.PI / 2);
        const turn = new THREE.Group();
        seat(turn);
        turn.add(right);
        part.object.add(turn);
        const mirror = twin.children[0];
        mirror.position.copy(right.position);
        const turnL = new THREE.Group();
        seat(turnL);
        turnL.add(mirror);
        twin.add(turnL);
        const left = boneSocket(char.bones.get('LeftHand')!, `socket_${p.socket}_l`, char.root.localToWorld(local('LeftHand')), rootQuat);
        left.userData.kcSocket = true;
        twin.matrixAutoUpdate = false;
        this.twins.push({ part: p.index, twin, target: left });
      }
      if (chunk || kind === 'tail' || VENT_PAINT[view.rig]) for (const m of part.mats) addVentGlow(m, this.vent, this.ventColor, VENT_PAINT[view.rig]);
      const box = new THREE.Box3().setFromObject(part.object);
      const size = box.getSize(new THREE.Vector3());
      const rig: PartRig = {
        index: p.index, object: part.object, socket, broken: false, flash: 0, mats: patch ? [...part.mats, patch.material as THREE.MeshStandardMaterial] : part.mats, patch, cap: chunk?.cap,
        rests: chunk?.cap ? view.parts.filter((o) => o.index !== p.index && chunks!.has(o.id) && capRests(char, chunk.cap!, chunks!.get(o.id)!)).map((o) => o.index) : undefined,
        motion: chunk ? 'plate' : motionOf(p.socket), phase: i * 1.7, whip: new Spring(8, 0.25), stump: null, radius: Math.max(0.6, Math.min(size.x, size.y, size.z) * 0.5), centre: chunk ? chunk.mark.clone() : box.getCenter(new THREE.Vector3()), chain: part.chain, wings: wings.get(p.index),
      };
      if (patch) {
        part.object.visible = false;
        const mid = chunk!.centre.clone().add(chunk!.mark).divideScalar(char.scale), skin = patch.geometry, v = new THREE.Vector3(), low = skin.boundingBox!.min.y;
        let near = Infinity;
        for (let k = 0; k < skin.index!.count; k += 3) {
          const c = skin.index!.getX(k), d = v.fromBufferAttribute(skin.getAttribute('position') as THREE.BufferAttribute, c).setY(v.y - low).distanceToSquared(mid);
          if (d < near) (near = d), (rig.aim = c);
        }
      }
      this.parts.set(p.index, rig);
      if (p.broken) {
        rig.broken = true;
        if (patch) patch.visible = false;
        this.addStump(rig, true);
      } else socket.add(part.object);
    });
    this.mountCore(char, view, hide, rootQuat, chunks?.get('core') ?? null);
    // Everything is seated at the body's natural size; the feet are then measured at the wave's.
    this.group.scale.setScalar(view.scale);
    const stance = Object.entries(COMBAT_STANCE).find(([k]) => view.asset_id.includes(k))?.[1];
    this.group.rotation.y = -Math.PI / 2 + THREE.MathUtils.degToRad(stance?.yaw ?? 0);
    this.group.updateWorldMatrix(true, true);
    this.ik = makeFootIK(char, this.group);
    this.ik.onPlant = (pos, speed) => this.onStomp(pos, THREE.MathUtils.clamp(speed / 5, 0.35, 1));
    this.trunk = new TrunkGovernor(char.root, (n) => char.bones.get(n), char.spec.bones ? QUADRUPED_LIMITS : KAIJU_LIMITS);
    this.lean = THREE.MathUtils.degToRad(char.spec.lean ?? COMBAT_LEAN);
    this.fold = char.spec.bones ? 0.35 : 1;
    this.skel = new SkeletalBody(char);
    this.clips?.dispose();
    this.clips = new CustomClipPlayer(char, view.id);
    this.clips.onCue = (c, h) => this.onCue(c, h);
    this.trunk.calibrate(8, (i) => this.skel!.poseBase('idle', i / 8), [this.lean, this.lean]);
    this.lunge = this.skel.analyse('lunge', ['Head']);
    this.attack = new KaijuAttackRig(char.bones, char.root, !!char.spec.bones, () => this.height, this.hot.spots.value, this.hot.light.value);
    this.attack.onSlam = () => this.ik?.legs.forEach((l) => l.fore && this.onStomp(l.contact.clone(), 1));
    if (this.paint) this.setPaint(this.paint);
    if (this.glow) this.setGlow(this.glow);
    // The upright rigged body is far shallower than the long-bodied sculpt: stand it off so the
    // lunge still has ground to cover.
    this.reach = Math.max(4.4, char.half.z + 1.6) * view.scale;
    this.height = tall * view.scale;
    this.death = -1;
    this.windup = 0;
    this.stagger = 0;
    this.bend = 0;
    this.hunch = this.hunchTarget = 0;
    this.group.position.y = 0;
    // The last one's death left this hidden, and a hidden body has no outline.
    this.pivot.visible = true;
    this.trace(view.scale);
    // Leaning out over its feet it comes closer to whoever stands in front of it.
    if (postureOf(view.id)) this.reach = this.shape.reduce((a, p) => Math.max(a, p.z), this.reach);
    this.enrage = view.phase2 ? 1 : 0;
  }

  /** Sit the Core in the middle of the chest, flush with the skin there, and shut it. */
  private mountCore(char: MeshyCharacter, view: KaijuView, hide: THREE.Color, rootQuat: THREE.Quaternion, own: { object: THREE.Group; centre: THREE.Vector3 } | null) {
    const tall = char.half.y * 2, bone = char.bones.get('Spine2') ?? char.bones.get('Spine1') ?? char.bones.get('Hips')!;
    const mid = char.root.worldToLocal(bone.getWorldPosition(new THREE.Vector3()));
    const size = Math.min(tall * 0.075, char.half.x * 0.3);
    // The skin at that height, on the centre line (bind pose, feet on zero, facing +Z).
    const g = char.skinned.geometry, pos = g.getAttribute('position'), lift = g.boundingBox!.min.y, v = new THREE.Vector3();
    const si = g.getAttribute('skinIndex'), sw = g.getAttribute('skinWeight');
    const face = new Set(['Head', 'Jaw'].map((n) => char.skinned.skeleton.bones.indexOf(char.bones.get(n)!)).filter((i) => i >= 0));
    const strip: { y: number; z: number; head: boolean }[] = [];
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      if (Math.abs(v.x * char.scale) >= size * 0.8) continue;
      let head = 0;
      for (let k = 0; k < 4; k++) if (face.has(si.getComponent(i, k))) head += sw.getComponent(i, k);
      strip.push({ y: (v.y - lift) * char.scale, z: v.z * char.scale, head: head > 0.35 });
    }
    const reach = (at: number, skull: boolean) => strip.reduce((f, p) => (p.head === skull && Math.abs(p.y - at) < size * 0.8 ? Math.max(f, p.z) : f), -Infinity);
    let y = mid.y;
    // On four legs the head hangs in front of the chest: down from there to the first place it does not cover.
    if (char.spec.bones) while (y > tall * 0.3 && reach(y, true) > -Infinity) y -= size * 0.25;
    let front = reach(y, false);
    if (!Number.isFinite(front)) front = mid.z + char.half.z * 0.6;
    const at = own ? own.centre.clone() : new THREE.Vector3(0, y, front - size * 0.12);
    const socket = boneSocket(bone, 'socket_core', char.root.localToWorld(at.clone()), rootQuat);
    socket.userData.kcSocket = true;
    this.core = new CoreRig(size, view.emissive_color, hide, this.paint);
    socket.add(this.core.group);
    if (own) {
      // A split model brings its own plates: the stand-ins stay away.
      this.core.buried();
      if (!view.core_exposed) {
        own.object.visible = false;
        socket.add(own.object);
        this.chest = { object: own.object, socket };
      }
    }
    if (view.core_exposed) {
      this.openChest();
      this.core.bare();
    }
  }

  clear() {
    this.unpeel?.();
    this.unpeel = this.chestPatch = null;
    if (this.core) {
      const s = this.core.group.parent;
      this.core.dispose();
      s?.removeFromParent();
      this.core = null;
    }
    this.chest?.object.removeFromParent();
    this.chest = null;
    this.attack = null;
    this.hot.light.value.fill(0);
    this.crane = this.craneTo = 0;
    if (this.body) this.pivot.remove(this.body);
    for (const d of this.debris) d.object.removeFromParent();
    for (const t of this.twins) t.target.removeFromParent();
    this.twins = [];
    this.slots.clear();
    for (const p of this.parts.values()) {
      p.object.removeFromParent();
      if (p.stump) {
        p.stump.removeFromParent();
        p.stump.geometry.dispose();
        (p.stump.material as THREE.Material).dispose();
      }
      if (p.socket.userData.kcSocket) p.socket.removeFromParent();
    }
    this.debris = [];
    this.parts.clear();
    // Each instance has its own bone texture; the meshes and maps are shared with the next one.
    this.body?.traverse((o) => (o as THREE.SkinnedMesh).skeleton?.dispose());
    this.body = null;
    this.id = '';
  }

  /** Part-slot tuning (the sockets tool), mirroring the Titan's. */
  socketNames(): string[] {
    return [...this.slots.keys()].sort();
  }
  socketOffsets(): { chassis: string; offsets: Record<string, SocketOffset> } {
    return { chassis: this.bodyAsset, offsets: structuredClone(this.offsets) };
  }
  nudgeSocket(name: string, off: SocketOffset) {
    this.offsets[name] = off;
    const socket = this.slots.get(name);
    if (socket) applySocketOffset(socket, off);
  }
  mounts(): { socket: string; asset: string; kind: string; share: number; depth: number }[] {
    const out: { socket: string; asset: string; kind: string; share: number; depth: number }[] = [];
    if (!this.char) return out;
    for (const [name, socket] of this.slots) {
      socket.traverse((c) => {
        if (!c.userData.kcSeat) return;
        const o = overlapOf(this.char!, socket, c);
        const live = poseGap(this.char!, socket, c);
        out.push({ socket: name, ...{ bones: (socket.userData.kcSkin as { name: string; w: number }[] | undefined)?.map((b) => `${b.name} ${b.w.toFixed(2)}`).join(', ') ?? '' }, asset: c.userData.kcAsset ?? '', kind: c.userData.kcSeat.kind, share: +o.share.toFixed(3), depth: +o.depth.toFixed(3), gap: +o.gap.toFixed(3), live: +live.toFixed(3), surface: +c.userData.kcSeat.surface.toFixed(2), size: +c.userData.kcSeat.depth.toFixed(2), footprint: +c.userData.kcSeat.footprint.toFixed(2) } as any);
      });
    }
    return out;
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
    if (p?.patch && p.aim !== undefined) return p.patch.getVertexPosition(p.aim, out).applyMatrix4(p.patch.matrixWorld);
    // The part's own centre (measured once at build), carried by its socket's live transform.
    if (p && !p.broken) return p.object.localToWorld(out.copy(p.centre));
    if (p) return p.socket.getWorldPosition(out);
    return this.corePos(out);
  }

  private pivoting: { leg: number; t: number } | null = null;
  /**
   * The ground (or the body) has turned under its feet: they are picked up and set down square again, one
   * heavy step each, never two at once. Four legs go in diagonal pairs.
   */
  stepSquare(dt: number): boolean {
    const ik = this.ik;
    if (!ik || dt <= 0) return false;
    const unit = ik.legs[0].length / this.group.scale.x;
    const p = this.pivoting;
    if (p) {
      p.t += dt / 0.34;
      const pair = ik.legs.filter((_, i) => i === p.leg || (ik.legs.length > 2 && i === ik.legs.length - 1 - p.leg));
      let down = false;
      for (const l of pair) if (l.step && ik.swing(l, p.t)) {
        down = true;
        this.onStomp(ik.pinWorld(l), 0.55);
      }
      if (down || p.t >= 1) this.pivoting = null;
      return true;
    }
    let far = 0.07 * unit, pick = -1;
    ik.legs.forEach((l, i) => {
      const d = Math.hypot(l.off.x, l.off.y);
      if (d > far) (far = d), (pick = i);
    });
    if (pick < 0) return false;
    this.pivoting = { leg: pick, t: 0 };
    const zero = new THREE.Vector2();
    ik.legs.forEach((l, i) => {
      if (i === pick || (ik.legs.length > 2 && i === ik.legs.length - 1 - pick)) ik.lift(l, zero);
    });
    return true;
  }

  /** Where it looks out from: just ahead of the brow. */
  eyes(out = new THREE.Vector3()): THREE.Vector3 {
    const head = this.skel?.bone('Head');
    if (!head || !this.faceLocal) return this.corePos(out).add(_dir.set(-0.2, 0.32, 0).multiplyScalar(this.height));
    head.updateWorldMatrix(true, false);
    head.getWorldPosition(out);
    return out.addScaledVector(_dir.copy(this.faceLocal).transformDirection(head.matrixWorld), this.height * 0.07).setY(out.y + this.height * 0.035);
  }
  /** Half its width across the picture, as built. */
  private shape: THREE.Vector3[] = [];
  /** Sample the body as it stands guard, once per wave, about its own mark and facing +Z. */
  private trace(scale: number) {
    // Let it settle into its stance first: the governor takes a second to trim the trunk to its lean.
    for (let i = 0; i < 45; i++) this.update(1 / 30, 1 / 30);
    // Built behind the hangar it is hidden, and a hidden body has no outline to trace.
    const shown = this.group.visible;
    this.group.visible = true;
    this.group.updateWorldMatrix(true, true);
    const inv = this.group.matrixWorld.clone().invert(), at = new THREE.Vector3(), m4 = new THREE.Matrix4();
    this.shape = [];
    this.group.traverseVisible((o) => {
      const m = o as THREE.Mesh, pos = m.isMesh ? (m.geometry.getAttribute('position') as THREE.BufferAttribute | undefined) : undefined;
      if (!pos || m.userData.patch || (m.material as THREE.Material).transparent) return;
      m4.multiplyMatrices(inv, m.matrixWorld);
      // Finely on the skin: the tip of a horn is what touches the top of the picture.
      const step = Math.max(1, Math.floor(pos.count / (m === (this.char?.skinned as THREE.Mesh) ? 4000 : 400)));
      for (let i = 0; i < pos.count; i += step) this.shape.push(m.getVertexPosition(i, at).applyMatrix4(m4).multiplyScalar(scale).clone());
    });
    this.group.visible = shown;
  }
  /** That outline about its mark in world axes, turned to `yaw`. */
  outline(yaw: number): THREE.Vector3[] {
    return this.shape.map((p) => p.clone().applyAxisAngle(UP, yaw));
  }

  get width() {
    return this.char ? this.char.half.x * 2 : this.height * 0.8;
  }

  corePos(out = new THREE.Vector3()): THREE.Vector3 {
    if (this.core?.group.parent) {
      this.core.group.updateWorldMatrix(true, false);
      return this.core.at(out);
    }
    return this.group.getWorldPosition(out).add(new THREE.Vector3(0, this.height * 0.5, 0));
  }

  /** Glowing seared stump left on the socket where a part was torn off. */
  private addStump(p: PartRig, cold: boolean) {
    if (p.stump) return;
    if (p.cap && this.char) {
      const burnt = new THREE.MeshStandardMaterial({ color: 0x1c1210, roughness: 0.8, emissive: STUMP_HOT, emissiveMap: charMap(), side: THREE.DoubleSide });
      p.stump = capOver(this.char, p.cap, burnt);
      p.stump.userData.heat = cold ? 0 : 1;
      this.settleCaps();
      return;
    }
    const mat = new THREE.MeshBasicMaterial({ color: cold ? STUMP_COLD.clone() : STUMP_HOT.clone(), transparent: true, opacity: 0.95, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    const stump = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), mat);
    stump.scale.set(p.radius * 0.55, p.radius * 0.55, p.radius * 0.16);
    stump.userData.heat = cold ? 0 : 1;
    stump.renderOrder = 3;
    p.socket.add(stump);
    p.stump = stump;
  }

  /** A wound on something that has gone too goes with it. */
  private settleCaps() {
    for (const p of this.parts.values()) if (p.cap && p.stump) p.stump.visible = !(p.rests ?? []).some((i) => this.parts.get(i)?.broken);
  }

  /** Hold each paired part's mirrored half on its own bone (after the skeleton has been posed). */
  private seatTwins() {
    for (const t of this.twins) {
      const p = this.parts.get(t.part);
      if (!p || p.broken) continue;
      p.object.updateWorldMatrix(true, false);
      t.target.updateWorldMatrix(true, false);
      t.twin.matrix.copy(p.object.matrixWorld).invert().multiply(t.target.matrixWorld).scale(FLIP_X);
      t.twin.matrixWorldNeedsUpdate = true;
    }
  }

  /** Tear a part off: it keeps its world transform and becomes a tumbling physical chunk. */
  breakPart(index: number, awayFrom: THREE.Vector3): THREE.Vector3 | null {
    const p = this.parts.get(index);
    if (!p || p.broken) return null;
    p.broken = true;
    const pos = this.partPos(index);
    p.object.rotation.set(0, 0, 0);
    // Out over the water, away from the squad, with whichever side it was on.
    const fling = (o: THREE.Object3D, side = 1) => {
      this.ground.attach(o);
      const dir = o.getWorldPosition(new THREE.Vector3()).sub(awayFrom).setY(0).normalize();
      const vel = dir.multiplyScalar(5 + Math.random() * 3).add(new THREE.Vector3((Math.random() - 0.5) * 2, 9 + Math.random() * 3, side * (3 + Math.random() * 4)));
      this.toss(o, vel, p.radius, 2.4);
    };
    if (p.patch) {
      p.patch.visible = false;
      p.object.visible = true;
      // The halves of a pair go to either side.
      p.pieces = [...p.object.children].map((o) => ({ o, at: o.position.clone() }));
      p.pieces.forEach(({ o }, i) => fling(o, i ? -0.8 : 1));
    } else fling(p.object);
    this.addStump(p, false);
    this.playStagger(0.8);
    return pos;
  }

  /** Phase 2 limb regeneration: the chunk on the ground is reclaimed and re-mounted. */
  regenPart(index: number) {
    const p = this.parts.get(index);
    if (!p || !p.broken) return;
    this.debris = this.debris.filter((d) => d.object !== p.object);
    p.stump?.removeFromParent();
    p.stump = null;
    if (p.patch) {
      const loose = new Set(p.pieces?.map((x) => x.o));
      this.debris = this.debris.filter((d) => !loose.has(d.object));
      for (const { o, at } of p.pieces ?? []) {
        p.object.add(o);
        o.position.copy(at);
        o.rotation.set(0, 0, 0);
        o.scale.setScalar(1);
      }
      p.patch.visible = true;
      p.object.visible = false;
    }
    p.object.position.set(0, 0, 0);
    p.object.rotation.set(0, 0, 0);
    p.object.scale.setScalar(p.patch ? 1 : 0.01);
    p.socket.add(p.object);
    p.broken = false;
    this.settleCaps();
    p.flash = 1.5;
  }

  /** Flash + flinch. `from` is where the blow came from: the head whips away from it. */
  hit(index: number | null, power = 0.5, from?: THREE.Vector3) {
    const p = index === null ? undefined : this.parts.get(index);
    if (p) {
      p.flash = 1;
      p.whip.kick((Math.random() < 0.5 ? -1 : 1) * (2 + 4 * power));
    } else this.bodyFlash = 0.45;
    this.flinchZ.kick(-(2.5 + 6 * power));
    let side = Math.random() < 0.5 ? -1 : 1;
    if (from) {
      const local = this.group.worldToLocal(from.clone());
      if (Math.abs(local.x) > 0.4) side = local.x > 0 ? -1 : 1;
    }
    this.whipYaw.kick(side * (0.5 + 1.6 * power));
    this.whipRoll.kick(side * (0.3 + 0.9 * power));
    if (this.death < 0 && this.stagger <= 0) {
      // The trunk rocks back a few degrees and the head snaps; the clip only throws the arms.
      this.leanSpring.kick(-(1.2 + 2.2 * power));
      this.snapSpring.kick(-(2.5 + 5 * power));
      if (!this.attack?.active) this.clips?.play('flinch');
      this.skel?.playOnce('flinch', { fadeIn: 0.09, fadeOut: 0.2, speed: 1, until: 0.45, weight: 0.3 + 0.1 * Math.min(1, power) });
    }
  }

  /** What `/studio` poses, and how everything bolted on follows it. */
  get bench() {
    return this.char && this.skel ? { char: this.char, skel: this.skel, ik: this.ik, follow: () => (followSkin(this.char!.root, this.slots.values()), this.seatTwins()) } : null;
  }
  /** Weights of its deformers, by name: for the checks. */
  morphs(): Record<string, number> {
    const m = this.char?.skinned;
    return Object.fromEntries(Object.entries(m?.morphTargetDictionary ?? {}).map(([n, i]) => [n, +(m!.morphTargetInfluences![i] ?? 0).toFixed(3)]));
  }
  /** Clips made in the studio for this Kaiju; they follow the attack's own beats. */
  clips: CustomClipPlayer | null = null;
  onCue: (cue: string | null, hitstop: number) => void = () => undefined;
  private beat = 'idle';
  private driveClips(dt: number, live: number) {
    const c = this.clips, a = this.attack;
    if (!c?.any || !a) return;
    c.resting = this.death < 0;
    const was = this.beat;
    this.beat = a.stage;
    if (a.stage === 'coil' || a.stage === 'held') c.coil(a.k, a.pose!);
    else if (a.stage === 'snap' && was !== 'snap') c.release(a.beat, a.pose!);
    else if (a.stage === 'settle' && (was === 'coil' || was === 'held')) c.stop(0.2);
    c.update(dt, live);
    c.applyBase();
  }

  /** Tail or claw: the strike comes round sideways instead of head-on. */
  swipe() {
    this.whipYaw.kick(5.5);
    this.whipRoll.kick(-1.6);
  }
  /**
   * Toppled or a part torn off: a grounded stagger. The hips sink, the shoulders hunch forward, the
   * arms go wide, the head is thrown aside and the whole mass shudders once. The feet never move.
   */
  playStagger(power = 1) {
    if (this.death >= 0) return;
    this.stagger = Math.max(this.stagger, power);
    this.attack?.stop();
    this.shudder = 0;
    const side = Math.random() < 0.5 ? -1 : 1;
    this.whipYaw.kick(side * 1.8 * power);
    this.whipRoll.kick(side * 1.2 * power);
    this.skel?.fade('flinch', 0, 0.12);
    this.skel?.playOnce('topple', { fadeIn: 0.12, fadeOut: 0.25, speed: 1, until: 0.45, weight: 0.32 });
    if (this.ik) for (const leg of this.ik.legs) this.onStomp(leg.contact.clone(), 0.5 + 0.5 * power);
  }
  /** Keep a controlled hunch while a part is toppled. */
  setToppled(on: boolean) {
    this.hunchTarget = on ? 1 : 0;
  }
  /** End every reaction quickly: nothing may be mid-stagger when bullet-time begins. */
  recover() {
    if (this.death >= 0) return;
    this.stagger = Math.min(this.stagger, 0.3);
    this.attack?.stop();
    this.skel?.settle(0.16);
  }
  /** True once the trunk is back in its stance (within about 3°). */
  get steady() {
    return !this.attack?.active && this.stagger < 0.05 && Math.abs(this.leanSpring.x) < 0.05 && (this.skel?.weight('topple') ?? 0) < 0.05 && (this.skel?.weight('flinch') ?? 0) < 0.05 && (this.skel?.weight('lunge') ?? 0) < 0.3;
  }
  playRoar() {
    this.roar = 1;
    this.clips?.play('roar');
  }
  playDeath() {
    if (this.death >= 0) return;
    this.death = 0;
    this.stagger = 0;
    this.clips?.stop(0.2);
    this.skel?.playOnce('topple', { fadeIn: 0.3, speed: 1.1, until: 0.45, weight: 0.35, hold: true });
  }
  /** Armored: the hide goes to dark, polished gunmetal. Every other strain is only light. */
  setStrain(strain: string | null) {
    const steel = strain === 'armored';
    for (const m of [...this.bodyMats, ...[...this.parts.values()].flatMap((p) => p.mats)] as THREE.MeshStandardMaterial[]) {
      if (!m.isMeshStandardMaterial) continue;
      const was = (m.userData.hide ??= { rough: m.roughness, metal: m.metalness });
      m.roughness = steel ? 0.34 : was.rough;
      m.metalness = steel ? 0.85 : was.metal;
      if (steel) m.color.copy((m.userData.bare ??= m.color.clone())).lerp(new THREE.Color(0.62, 0.68, 0.76), 0.75);
      else if (m.userData.bare) (m.color.copy(m.userData.bare), delete m.userData.bare);
    }
  }
  setEnraged(on: boolean) {
    this.enrage = on ? 1 : 0;
  }
  /** 0..1 progress of the bullet-time turn: the Kaiju slowly commits to its lunge. */
  setWindup(p: number) {
    this.windup = p;
  }

  /** A tail and wings of its own, when the body has the joints: no clip moves them. */
  private swayTail(s: SkeletalBody, whip: number, yaw: number, open: number) {
    const t = this.clock, calm = this.death >= 0 ? 1 - this.death : 1;
    for (let i = 0; i < 5; i++) {
      const b = s.bone(i ? `Tail${i}` : 'Tail');
      if (!b) break;
      // The wave runs from root to tip and grows as it goes; blows and turns are whipped down it late.
      const u = i / 4;
      rotateWorld(b, UP, calm * ((0.05 + 0.09 * u) * Math.sin(t * 1.15 - i * 0.8) + 0.03 * Math.sin(t * 2.7 - i * 1.2) + whip * 0.1 * (0.4 + u) - yaw * 0.5 * u));
      rotateWorld(b, _right, calm * (0.05 * Math.sin(t * 0.9 - i * 0.7) + 0.1 * open * (1 - u)));
    }
    for (const [n, phase, reach] of TENTACLES) for (let i = 0; i < 6; i++) {
      const b = s.bone(`${n}${i || ''}`);
      if (!b) break;
      // Each in its own time, never all together; thrown wide with a roar or a blow, and late into every turn.
      const u = i / 5, w = calm * reach;
      rotateWorld(b, UP, w * ((0.05 + 0.1 * u) * Math.sin(t * 1.3 + phase - i * 0.75) + whip * 0.08 * (0.4 + u) - yaw * 0.4 * u));
      rotateWorld(b, _fwd, w * ((0.03 + 0.07 * u) * Math.sin(t * 1.05 + 1.7 * phase - i * 0.7) + (n.startsWith('Right') ? -1 : 1) * 0.07 * open * (1 - 0.5 * u)));
    }
    for (const [n, side] of [['Left', 1], ['Right', -1]] as const) for (let i = 0; i < 3; i++) {
      const b = s.bone(`${n}Wing${i || ''}`);
      if (!b) break;
      // Half-furled, beating slow and deep; a lunge or a roar throws them open.
      rotateWorld(b, _fwd, side * (0.05 * Math.sin(t * 1.3 - i * 0.6) + 0.12 * open) * (i ? 0.6 : 1));
    }
  }

  /** The one place a rigged Kaiju's trunk is bent: strikes, hits, staggers, death — then the limits. */
  private react(s: SkeletalBody, dtAction: number, lean: number, roll: number) {
    const t = this.trunk;
    if (!t) return;
    this.hunch += (this.hunchTarget - this.hunch) * Math.min(1, dtAction * 5);
    this.shudder += dtAction;
    // Quick into the stagger, slow out of it.
    const peak = this.stagger;
    this.bend += (Math.min(1, peak * 1.5) - this.bend) * Math.min(1, dtAction * (peak * 1.5 > this.bend ? 16 : 7));
    const st = this.bend;
    const dying = this.death >= 0 ? easeOutCubic(clamp01(this.death / 0.45)) : 0;
    // A staggered trunk is hunched to a set angle, not pushed further by whatever else is going on.
    const held = Math.max(st * 19, this.hunch * 14, dying * 22) * this.fold * THREE.MathUtils.DEG2RAD;
    const free = lean + (this.attack?.lean ?? 0) + this.leanSpring.update(dtAction);
    const calm = 1 - Math.max(st, dying);
    // Between blows the lean is trimmed back to the combat stance; a strike or a stagger is left alone.
    if (st < 0.02 && !dying && !this.attack?.active) {
      const clip = t.last.asked - t.pitch;
      this.trim += (THREE.MathUtils.clamp(this.lean - clip, -0.3, 0.3) - this.trim) * Math.min(1, dtAction * 2.5);
    }
    t.pitch = Math.max(0, held - t.neutral) + (free + this.trim) * calm;
    const shake = this.shudder < 0.3 ? Math.sin(this.shudder * 105) * Math.exp(-this.shudder / 0.06) : 0;
    t.roll = roll * calm + shake * 0.05;
    t.apply();
    if (st > 0.01 || dying > 0) {
      const wide = 0.42 * Math.max(st, dying * 0.5);
      const fwd = _dir.set(0, 0, 1).applyQuaternion(this.pivot.getWorldQuaternion(_wq));
      for (const [n, sign] of [['LeftArm', 1], ['RightArm', -1]] as const) {
        const b = s.bone(n);
        if (b) rotateWorld(b, fwd, sign * (wide + shake * 0.06));
      }
    }
    if (this.ik) {
      // A topple may sink the hips 6% of the body's height; a death goes to its knees, then under.
      const low = Math.min(1, st);
      const down = Math.max(low * 0.06, this.attack?.sag ?? 0) * this.height;
      this.ik.maxDrop = Math.max(MAX_DROP, down / this.ik.legs[0].length, dying * 0.42);
      this.ik.sag = Math.max(down, dying * 0.42 * this.ik.legs[0].length);
      this.ik.aloft = this.death < 0 ? (this.attack?.aloft ?? 0) : 0;
    }
    const under = this.death >= 0 ? clamp01((this.death - 0.45) / 0.55) : 0;
    this.group.position.y = -under * under * this.height * 0.95;
    if (this.death >= 1) this.pivot.visible = false;
  }

  /**
   * Where the chest and the face point in the finished pose, in degrees off the straight line to the
   * Titan (-X); positive = opened towards the audience (+Z). `gaze` is the face against whoever it watches.
   */
  facing(): { chest: number; face: number; gaze: number } | null {
    const l = this.skel?.bone('LeftArm') ?? this.skel?.bone('LeftForeUpLeg'), r = this.skel?.bone('RightArm') ?? this.skel?.bone('RightForeUpLeg'), head = this.skel?.bone('Head');
    if (!l || !r || !head || !this.faceLocal) return null;
    const across = l.getWorldPosition(new THREE.Vector3()).sub(r.getWorldPosition(new THREE.Vector3()));
    const chest = across.cross(UP);
    const face = this.faceLocal.clone().transformDirection(head.matrixWorld);
    const off = (d: THREE.Vector3) => +(Math.atan2(d.z, -d.x) * THREE.MathUtils.RAD2DEG).toFixed(1);
    const to = this.gazeAt?.clone().sub(head.getWorldPosition(new THREE.Vector3()));
    const gaze = to ? off(face) - off(to) : off(face);
    return { chest: off(chest), face: off(face), gaze: +(((gaze + 540) % 360) - 180).toFixed(1) };
  }

  /** It stands bent forward: there is body well ahead of its feet. */
  get leaning() {
    return (postureOf(this.id)?.lean ?? 0) > 15;
  }
  /** Lean and pelvis readings of the finished pose, for the animation checks. */
  posture() {
    const m = this.trunk?.measure(), p = postureOf(this.id), D = THREE.MathUtils.DEG2RAD;
    // The limits are on what it does, not on how it carries itself.
    if (m && p) (m.chest -= (p.lean + p.back) * D), (m.hips -= p.lean * D);
    return m && this.ik ? { ...m, asked: this.trunk!.last.asked, head: this.trunk!.last.head, pelvis: this.ik.pelvis.clone().multiplyScalar(this.group.scale.y).toArray(), leg: this.ik.legs[0].length, steady: this.steady, stagger: this.stagger, death: this.death } : null;
  }

  update(dtAction: number, dtScene: number) {
    const live = dtScene;
    this.clock += live * IDLE_PACE;
    const breathe = Math.sin(this.clock * 0.8);
    const w = this.windup;
    let z = w * 1.6;
    let pitch = w * (this.skel ? 0.03 : 0.1) + breathe * 0.014;
    let y = 0;
    let yaw = Math.sin(this.clock * 0.55) * 0.02;
    let roll = Math.sin(this.clock * 0.8) * 0.016;

    this.attack?.update(dtAction);
    const jawOpen = this.attack?.jaw ?? 0;
    this.roar = Math.max(0, this.roar - dtAction * 1.4);
    this.stagger = Math.max(0, this.stagger - dtAction / 1.1);
    if (!this.skel && this.stagger > 0) {
      const s = this.stagger;
      roll += Math.sin((1 - s) * 9) * 0.2 * s;
      y -= 0.5 * s * s;
      pitch += 0.12 * s;
    }
    if (this.death >= 0) this.death = Math.min(1, this.death + dtAction / DEATH_S);
    if (this.death >= 0 && !this.skel) {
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
        // Bullet-time: the Kaiju slowly gathers itself as the turn timer runs down.
        if (s.weight('lunge') < 0.02 || w > 0) s.seek('lunge', this.lunge.wind);
        s.fade('lunge', this.attack?.active ? 0 : w * 0.25, 0.26);
      }
      s.update(dtAction, live);
      this.driveClips(dtAction, live);
      // The container never tilts: a body hinged at the ankles reads as a cardboard cut-out.
      this.pivot.rotation.set(0, yaw * 0.3, 0);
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
      }
      if (spine2) spine2.scale.set(1 + breathe * 0.02, 1 + breathe * 0.006, 1 + breathe * 0.026);
      this.react(s, dtAction, pitch + breathe * 0.012, roll);
      // Eyes on the Titan, whatever the clip does with the shoulders. Measured before the whip below,
      // so a blow still throws the head aside.
      if (head && this.faceLocal) {
        head.updateWorldMatrix(true, false);
        let want = 0;
        if (this.gazeAt && this.death < 0) {
          const face = this.faceLocal.clone().transformDirection(head.matrixWorld);
          const to = head.getWorldPosition(new THREE.Vector3()).sub(this.gazeAt).negate();
          const d = Math.atan2(to.x, to.z) - Math.atan2(face.x, face.z);
          const most = this.char?.spec.bones ? GAZE_MAX_LONG : GAZE_MAX;
          want = THREE.MathUtils.clamp(Math.atan2(Math.sin(d), Math.cos(d)), -most, most);
        }
        this.gaze += (want - this.gaze) * Math.min(1, dtAction * 5);
        if (neck) rotateWorld(neck, UP, this.gaze * 0.45);
        rotateWorld(head, UP, this.gaze * (neck ? 0.55 : 0.8));
      }
      // Reactive head whip away from the blow, carried by neck then head; roar throws the head up.
      if (neck) {
        rotateWorld(neck, UP, whipYaw * 0.22);
        rotateWorld(neck, fwd, whipRoll * 0.12);
      }
      if (head) {
        rotateWorld(head, UP, whipYaw * 0.3 + Math.sin(this.clock * 0.55) * 0.05);
        rotateWorld(head, fwd, whipRoll * 0.2);
        this.crane += (this.craneTo - this.crane) * Math.min(1, dtAction * 5);
        if (neck) rotateWorld(neck, right, -0.3 * this.crane);
        rotateWorld(head, right, -0.3 * this.roar - 0.42 * this.crane + this.snapSpring.update(dtAction) * 0.6);
      }
      // Eyes on the Titan: a clip that bows the skull into the chest hides the face (and sinks the
      // jaw parts into the breastplate). Lift neck and head until the face is near level.
      if (head && this.faceLocal) {
        head.updateWorldMatrix(true, false);
        const face = this.faceLocal.clone().transformDirection(head.matrixWorld);
        const bow = Math.atan2(-face.y, Math.max(0.05, face.dot(fwd)));
        const lift = THREE.MathUtils.clamp(bow - MAX_BOW, 0, 1.25) * (this.death >= 0 ? 0 : 1);
        if (neck) rotateWorld(neck, right, -lift * 0.45);
        rotateWorld(head, right, -lift * (neck ? 0.55 : 1));
      }
      this.trunk?.applyHead();
      if (this.death < 0) this.attack?.apply(wq, this.gazeAt);
      else this.hot.light.value.fill(0);
      this.swayTail(s, whipYaw, yaw, Math.max(jawOpen, this.roar, w * 0.4));
      this.clips?.applyOver();
      const posture = postureOf(this.id);
      if (posture) applyPosture((n) => s.bone(n), wq, posture, this.height);
      if (this.ik) {
        fromClips(this.ik, this.death < 0 ? this.clips : null);
        this.ik.carry.copy(this.pivot.position);
        this.ik.solve(dtAction);
        if (this.char) followSkin(this.char.root, this.slots.values());
        this.seatTwins();
      }
    } else {
      this.pivot.rotation.set(pitch, yaw, roll);
      // Deep breath: the ribcage swells sideways more than it lifts.
      this.pivot.scale.set(1 + breathe * 0.016 + e, 1 + breathe * 0.007 + e, 1 + breathe * 0.011 + e);
    }

    this.footShadows.update(this.skel ? this.ik : null, this.pivot.visible && this.death < 0.3);
    // White added to a hide greys its colours: the part that was struck flares, the body only flickers.
    this.pulseT += live;
    const beat = this.heartbeat;
    this.vent.value = this.ventBase * beat * 1.15;
    this.core?.update(live, this.ember);
    const flashMats = (mats: THREE.MeshStandardMaterial[], f: number, white = 0.25) => {
      for (const m of mats) {
        const base = m.userData.base as BaseLook;
        m.emissiveIntensity = Math.min(EMISSIVE_CAP, base.emissiveIntensity * this.boost * (1 + this.enrage * 0.8)) * this.ember * beat + f * 1.6;
        if (base.emissive.getHex() === 0) m.emissive.setScalar(f > 0.01 ? white * f : 0);
      }
    };
    this.bodyFlash = Math.max(0, this.bodyFlash - dtAction * 5);
    flashMats(this.bodyMats, this.bodyFlash, 0.04);
    for (const p of this.parts.values()) {
      p.flash = Math.max(0, p.flash - dtAction * 5);
      flashMats(p.mats, p.flash);
      if (p.stump) {
        const heat = (p.stump.userData.heat = Math.max(0, p.stump.userData.heat - live * 0.12));
        const pulse = 0.82 + 0.18 * Math.sin(this.clock * 5 + p.phase);
        const mat = p.stump.material as THREE.MeshBasicMaterial | THREE.MeshStandardMaterial;
        if ('emissive' in mat) mat.emissiveIntensity = (0.5 + 1.3 * heat) * pulse * this.ember;
        else mat.color.copy(STUMP_COLD).lerp(STUMP_HOT, (0.25 + 0.75 * heat) * pulse * this.ember);
      }
      if (p.broken) continue;
      if (p.patch) continue;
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
      } else if (p.wings) {
        // Half-furled, beating slow and deep; a lunge or a roar throws them open.
        const open = Math.max(jawOpen, this.roar, this.windup * 0.4);
        const beat = 0.34 - 0.3 * open + 0.13 * Math.sin(this.clock * 1.1 + p.phase) + Math.abs(whip);
        p.wings.forEach((g, i) => g.rotation.set(0, (i ? -1 : 1) * beat, (i ? -1 : 1) * 0.1 * Math.sin(this.clock * 1.1 + p.phase - 0.7)));
      } else {
        o.set(0.025 * breathe + whip * 0.5, 0, whip * 0.5);
      }
    }

    // Detached parts: gravity, tumbling, bounce — in bullet-time, so they hang in the air.
    for (const d of this.debris) {
      if (d.rest) continue;
      if (d.hot > 0) {
        d.hot -= dtScene;
        this.onDebrisTrail(d.object.getWorldPosition(_v3), clamp01(d.hot / 1.5), d.radius);
      }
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
        if (speed > 2) this.onDebrisBounce(d.object.getWorldPosition(new THREE.Vector3()), speed);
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

  /**
   * Sight-line cut. The battle camera orbits outside the arena's clear floor, so any prop standing
   * in the cone between the lens and a fighter is stippled away; props beside or behind the fighters
   * stay, which keeps foreground parallax. `a` / `b`: xyz = a fighter's centre, w = its radius
   * (0 = off).
   */
  readonly cut = { a: { value: new THREE.Vector4() }, b: { value: new THREE.Vector4() }, cam: { value: new THREE.Matrix4() } };

  constructor(private loader: ScultaAssetLoader, private glass: SeeThrough) {}

  private cutaway(mat: THREE.Material) {
    const prev = mat.onBeforeCompile;
    const prevKey = mat.customProgramCacheKey?.bind(mat);
    mat.onBeforeCompile = (shader, renderer) => {
      prev?.call(mat, shader, renderer);
      shader.uniforms.uKcA = this.cut.a;
      shader.uniforms.uKcB = this.cut.b;
      shader.uniforms.uKcCam = this.cut.cam;
      shader.fragmentShader = shader.fragmentShader
        .replace(
          'void main() {',
          `uniform vec4 uKcA; uniform vec4 uKcB; uniform mat4 uKcCam;
          // Distance from p to the lens→fighter line, less the cone's radius there (< 0 = inside).
          float kcCone(vec3 p, vec3 eye, vec4 f) {
            vec3 d = f.xyz - eye;
            float t = clamp(dot(p - eye, d) / dot(d, d), 0.0, 1.12);
            return length(p - (eye + d * t)) - mix(1.0, f.w, min(t, 1.0));
          }
          void main() {`,
        )
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
          if (uKcA.w > 0.0 || uKcB.w > 0.0) {
            vec3 kcWorld = (uKcCam * vec4(-vViewPosition, 1.0)).xyz;
            vec3 kcEye = uKcCam[3].xyz;
            float kcD = 1e9;
            if (uKcA.w > 0.0) kcD = min(kcD, kcCone(kcWorld, kcEye, uKcA));
            if (uKcB.w > 0.0) kcD = min(kcD, kcCone(kcWorld, kcEye, uKcB));
            // Between the two fighters as well, but only on the lens's side of them.
            if (uKcA.w > 0.0 && uKcB.w > 0.0) {
              vec3 kcMid = 0.5 * (uKcA.xyz + uKcB.xyz) - kcEye;
              float kcT = dot(kcWorld - kcEye, kcMid) / dot(kcMid, kcMid);
              if (kcT > 0.0 && kcT < 0.9) kcD = min(kcD, length(kcWorld - kcEye - kcMid * kcT) - kcT * 0.62 * distance(uKcA.xyz, uKcB.xyz));
            }
            // Dock clutter right in front of the lens only ever hides the fight.
            kcD = min(kcD, length(kcWorld.xz - kcEye.xz) - 18.0);
            vec2 kcCell = floor(gl_FragCoord.xy / 3.0);
            float kcHash = fract(sin(dot(kcCell, vec2(12.9898, 78.233))) * 43758.5453);
            if (kcD < 0.7 * kcHash) discard;
          }`,
        );
    };
    mat.customProgramCacheKey = () => `kc-cut|${prevKey ? prevKey() : ''}`;
    mat.needsUpdate = true;
  }

  /**
   * The arenas were modelled around a much smaller fighter. Lamps, signs and lane paint that would
   * dwarf a truck go, and so do the towers (scenery.ts has all of them at their real size); the paving
   * loses the coarse grain a low lens shows up.
   */
  private toScale(mesh: THREE.Mesh) {
    const mat = mesh.material as THREE.MeshStandardMaterial;
    if (/^(lamps|lights|beacons|signs?_|markings|containers|cranes|towers|skyline|warehouses|blocks|concrete)/.test(mesh.name)) mesh.visible = false;
    else if (/^(ground|apron|floor|concrete)/.test(mesh.name)) {
      mat.normalScale?.multiplyScalar(0.3);
      mat.roughness = Math.max(mat.roughness, 0.8);
      mat.envMapIntensity = 0.6;
    }
  }

  /** The loose props of the arena on show, freed with it. */
  private props: THREE.Object3D[] = [];

  async set(asset: string) {
    if (asset === this.asset || asset === this.pending) return;
    this.pending = asset;
    const next = await this.loader.load(asset);
    if (this.pending !== asset) return;
    next.traverse((o) => {
      o.castShadow = false;
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && !asset.includes('hangar')) this.toScale(mesh);
      // Everything but the ground can be cut away in front of the fighters (see `cut`).
      if (mesh.isMesh && !/apron|ground|floor|sea/i.test(mesh.name) && !asset.includes('hangar')) this.cutaway(mesh.material as THREE.Material);
    });
    // Hero scale props (Meshy PBR) behind the duel line, for depth and a sense of size.
    const props = await Promise.all((ARENA_PROPS[asset] ?? []).map(async (p) => ({ p, obj: await this.loader.loadProp(p.model, p.height) })));
    if (this.pending !== asset) return;
    for (const { p, obj } of props) {
      const solid: THREE.Mesh[] = [];
      obj.position.set(p.at[0], p.at[1], p.at[2]);
      obj.rotation.y = THREE.MathUtils.degToRad(p.yaw ?? 0);
      obj.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.castShadow = false;
          solid.push(mesh);
        }
      });
      next.add(obj);
      for (const m of solid) this.glass.watch(m);
    }
    if (this.current) {
      this.group.remove(this.current);
      for (const o of this.props) this.glass.release(o), this.loader.free(o);
      if (!this.asset.includes("hangar")) this.loader.evict(this.asset);
    }
    this.current = next;
    this.props = props.map((x) => x.obj);
    this.asset = asset;
    this.pending = '';
    this.group.add(next);
  }
}
