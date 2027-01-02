import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { KEEP_ACTION, KEEP_IDLE, maskLowerBodyTracks, maskTrunkTracks, stanceOf } from './animation/ClipMask';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MODEL_ROOT } from '../shared/device';
import { releaseAfterUpload, type BaseLook, type MaterialRole } from '../assets/ScultaAssetLoader';
import SKELETONS from './assets/skeletons.json';

// ---------------------------------------------------------------------------------------------
// Rigged Meshy characters (assets/meshy-manifest.json): one skinned PBR mesh on a Mixamo skeleton,
// plus skeleton-only clip files. `SkeletalBody` blends the clips with explicit, mass-damped
// weights and lets the rigs layer procedural bone offsets on top every frame.
// ---------------------------------------------------------------------------------------------

const ROOT = MODEL_ROOT;

export interface MeshyCharacterSpec {
  model: string;
  clips: Record<string, string>;
  /** World height the T-pose is scaled to. */
  height: number;
  /** Clip keys whose file was authored on another character's rig: only rotations carry over. */
  borrowed?: string[];
  role: MaterialRole;
  /** Auto-rigged quadruped: its bones are renamed to the short Mixamo names the rigs look up. */
  bones?: Record<string, string>;
  /** Wears its own colours: no livery is painted over it. */
  painted?: boolean;
  /** GLSL: where its visor is, from the bind-pose point `p` (feet at 0, the height it stands) and its paint `c`. */
  eyes?: string;
  /** Upright combat lean of the trunk (degrees); a quadruped's spine is already level. */
  lean?: number;
}

export const MESHY_TITAN: MeshyCharacterSpec = {
  model: 'meshy/titan_vanguard_rigged.glb',
  height: 10,
  role: 'primary',
  clips: {
    idle: 'animations/titan_idle_heavy_combat.glb',
    cleave: 'animations/titan_blade_cleave_heavy.glb',
    brace: 'animations/titan_shield_brace.glb',
    recoil: 'animations/titan_hit_recoil_heavy.glb',
    guard: 'animations/vanguard_guard_idle.glb',
  },
};

const titanClips = (id: string) => ({
  idle: 'animations/titan_idle_heavy_combat.glb',
  guard: `animations/${id}_guard_idle.glb`,
  cleave: `animations/${id}_heavy_slash.glb`,
  brace: `animations/${id}_shield_brace_impact.glb`,
  recoil: `animations/${id}_hit_recoil_heavy.glb`,
});
const kaijuClips = (id: string) => ({
  idle: `animations/${id}_idle_breathe.glb`,
  lunge: `animations/${id}_lunge_attack.glb`,
  flinch: `animations/${id}_hit_flinch.glb`,
  topple: `animations/${id}_topple_stagger.glb`,
});

export const MESHY_MECHA_KAIJU: MeshyCharacterSpec = { model: 'meshy/titan_mecha_kaiju_rigged.glb', height: 10, role: 'primary', clips: titanClips('mecha_kaiju'), borrowed: ['idle'] };
export const MESHY_BIO_KAIJU: MeshyCharacterSpec = { model: 'meshy/titan_bio_kaiju_rigged.glb', height: 10, role: 'primary', clips: titanClips('bio_kaiju'), borrowed: ['idle'] };
export const MESHY_RAZORMAW: MeshyCharacterSpec = { model: 'meshy/razormaw_rigged.glb', height: 12.5, role: 'fixed', clips: kaijuClips('razormaw') };
export const MESHY_KRAKEN_ZERO: MeshyCharacterSpec = { model: 'meshy/kraken_zero_rigged.glb', height: 16.5, role: 'fixed', clips: kaijuClips('kraken_zero') };

/** On four legs. Its joints are named by the rigger, differently each time: skeletons.json says which is which. */
const quadruped = (id: keyof typeof SKELETONS, height: number): MeshyCharacterSpec => ({
  model: `meshy/${id}_rigged.glb`,
  height,
  role: 'fixed',
  // The library's quadruped topple is a single death pose: a toppled one cowers instead.
  clips: { ...kaijuClips(id), topple: `animations/${id}_hit_flinch.glb` },
  bones: SKELETONS[id],
  lean: 0,
});
export const MESHY_TRENCH_HOUND = quadruped('trench_hound', 7.8);
export const MESHY_IRONBACK = quadruped('ironback', 9.6);
export const MESHY_VOLT_SHRIKE = quadruped('volt_shrike', 12);

/** A body of its own for each station: broad ones low, lean ones tall. The shared one stands in for any that is missing. */
const stationMech = (id: string, height: number, eyes?: string): MeshyCharacterSpec => ({
  model: `mechs/${id}_rigged.glb`,
  height,
  role: 'fixed',
  painted: true,
  eyes,
  clips: Object.fromEntries(['idle', 'guard', 'cleave', 'brace', 'recoil'].map((c) => [c, `animations/mech_${id}_${c}.glb`])),
});
/** The front of the head, from `y` up and `z` out. */
const head = (y: number, z: number) => `step(abs(p.x), 1.0) * step(${y.toFixed(2)}, p.y) * step(${z.toFixed(2)}, p.z)`;
const AMBER = 'smoothstep(0.7, 0.85, c.r) * smoothstep(0.42, 0.55, c.g) * smoothstep(0.25, 0.45, c.r - c.b)';
export const STATION_MECHS: Record<string, MeshyCharacterSpec> = {
  aegis: stationMech('aegis', 9.8, 'step(abs(p.x), 0.62) * step(8.5, p.y) * step(0.7, p.z) * smoothstep(0.14, 0.3, min(c.g, c.b) - c.r) * smoothstep(0.64, 0.78, c.g)'),
  blade_arm: stationMech('blade_arm', 10, `${head(8.2, 0.9)} * ${AMBER}`),
  artillery: stationMech('artillery', 9.2, `${head(7.9, 1.1)} * ${AMBER}`),
  thrusters: stationMech('thrusters', 10.9, `${head(9.4, 0.8)} * smoothstep(0.72, 0.85, c.r) * smoothstep(0.85, 0.95, c.g)`),
  reactor: stationMech('reactor', 9.6, `${head(8, 1.2)} * step(abs(p.x), 0.8) * smoothstep(0.62, 0.8, c.g) * smoothstep(0.3, 0.5, c.g - c.b)`),
  bridge: stationMech('bridge', 10.7, `${head(9.2, 0.6)} * smoothstep(0.14, 0.3, min(c.g, c.b) - c.r) * smoothstep(0.6, 0.75, c.g)`),
};

/** Sculta asset id → the Meshy character that replaces it. */
export const MESHY_BODIES: Record<string, MeshyCharacterSpec> = {
  'titan/vanguard_mech': MESHY_TITAN,
  'titan/mecha_kaiju': MESHY_MECHA_KAIJU,
  'titan/bio_kaiju': MESHY_BIO_KAIJU,
  'kaijus/razormaw_body': MESHY_RAZORMAW,
  'kaijus/ironback_body': MESHY_IRONBACK,
  'kaijus/kraken_body': MESHY_KRAKEN_ZERO,
  'kaijus/trench_hound_body': MESHY_TRENCH_HOUND,
  'kaijus/volt_shrike_body': MESHY_VOLT_SHRIKE,
};
/** Sculta breakable-part asset id → the Meshy part mesh that replaces it. */
export const MESHY_PARTS: Record<string, { model: string; kind: 'jaw' | 'tail' }> = {
  'kaijus/razormaw_jaws': { model: 'meshy/razormaw_jaw_armor.glb', kind: 'jaw' },
  'kaijus/razormaw_tail': { model: 'meshy/razormaw_whip_tail.glb', kind: 'tail' },
};

const gltf = new GLTFLoader();
const files = new Map<string, Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>>();
function file(path: string) {
  let p = files.get(path);
  if (!p) {
    p = gltf.loadAsync(ROOT + path).then((g) => ({ scene: g.scene, animations: g.animations }));
    files.set(path, p);
  }
  return p;
}

function prepareMaterials(root: THREE.Object3D, role: MaterialRole, what: string): THREE.MeshStandardMaterial[] {
  const out: THREE.MeshStandardMaterial[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const src = mesh.material as THREE.MeshStandardMaterial;
    if (!mesh.geometry.attributes.uv || !src?.isMeshStandardMaterial || !src.map || !src.normalMap || !src.roughnessMap) {
      throw new Error(`Meshy asset ${what}: mesh "${mesh.name}" is missing UVs or PBR maps`);
    }
    const mat = src.clone();
    for (const t of [mat.map, mat.normalMap, mat.roughnessMap]) if (t) t.anisotropy = 4;
    for (const t of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap, mat.emissiveMap, mat.aoMap]) releaseAfterUpload(t);
    // The arenas' environment maps are dark storm skies, so full metals mirror them and render
    // near-black: keep the baked metalness map's variation but cap how metallic it gets.
    mat.metalness = Math.min(mat.metalness, 0.3);
    mat.roughness = Math.max(mat.roughness, 0.85);
    const base: BaseLook = { color: mat.color.clone(), emissive: mat.emissive.clone(), emissiveIntensity: mat.emissiveIntensity, roughness: mat.roughness, metalness: mat.metalness };
    mat.userData = { base, role };
    mesh.material = mat;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    out.push(mat);
  });
  if (!out.length) throw new Error(`Meshy asset ${what} contains no meshes`);
  return out;
}

export interface MeshyCharacter {
  /** Feet on y = 0, facing +Z, scaled to the spec's height. */
  root: THREE.Group;
  mats: THREE.MeshStandardMaterial[];
  bones: Map<string, THREE.Bone>;
  clips: Map<string, THREE.AnimationClip>;
  /** Model units → world units. */
  scale: number;
  /** T-pose half extents in world units. */
  half: THREE.Vector3;
  skinned: THREE.SkinnedMesh;
  /** Set while breakable pieces are lifted out of the body: those pieces, and the geometry without the holes. */
  patches?: THREE.SkinnedMesh[];
  whole?: THREE.BufferGeometry;
  rest: { bone: THREE.Bone; p: THREE.Vector3; q: THREE.Quaternion }[];
  spec: MeshyCharacterSpec;
}

/** Put the skeleton back in its bind (T) pose — sockets are measured against it. */
export function resetPose(char: MeshyCharacter) {
  for (const r of char.rest) {
    r.bone.position.copy(r.p);
    r.bone.quaternion.copy(r.q);
    r.bone.scale.setScalar(1);
  }
  char.root.updateMatrixWorld(true);
}

/** Bind-pose bounds (in the character root's space) of the vertices mostly driven by `bone`. */
export function boneBounds(char: MeshyCharacter, boneName: string): THREE.Box3 {
  const sk = char.skinned;
  const index = sk.skeleton.bones.indexOf(char.bones.get(boneName)!);
  const geo = sk.geometry;
  const pos = geo.attributes.position;
  const si = geo.attributes.skinIndex;
  const sw = geo.attributes.skinWeight;
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  const lift = new THREE.Vector3(0, sk.geometry.boundingBox!.min.y, 0);
  for (let i = 0; i < pos.count; i++) {
    let w = 0;
    for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === index) w += sw.getComponent(i, k);
    if (w < 0.6) continue;
    box.expandByPoint(v.fromBufferAttribute(pos, i).sub(lift).multiplyScalar(char.scale));
  }
  return box;
}

const characters = new Map<string, Promise<MeshyCharacter>>();
/** Everything that came out of a model's file. */
const bare = new WeakSet<THREE.Object3D>();

/**
 * Another body from a model that is already loaded: its own skeleton and materials over the same geometry,
 * textures and clips.
 */
export async function cloneMeshyCharacter(spec: MeshyCharacterSpec): Promise<MeshyCharacter> {
  const src = await loadMeshyCharacter(spec);
  // Whatever a rig has bolted onto the pattern stays with it: only the bare body is copied.
  const extra: { o: THREE.Object3D; to: THREE.Object3D }[] = [];
  src.root.traverse((o) => o !== src.root && !bare.has(o) && bare.has(o.parent!) && extra.push({ o, to: o.parent! }));
  for (const { o } of extra) o.parent!.remove(o);
  const root = cloneSkinned(src.root) as THREE.Group;
  for (const { o, to } of extra) to.add(o);
  const swap = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  const bones = new Map<string, THREE.Bone>();
  let skinned: THREE.SkinnedMesh | null = null;
  root.traverse((o) => {
    if ((o as THREE.Bone).isBone) bones.set(o.name.replace(/^mixamorig:?/, ''), o as THREE.Bone);
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned = o as THREE.SkinnedMesh;
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const from = mesh.material as THREE.MeshStandardMaterial;
    if (!swap.has(from)) {
      const mat = from.clone();
      mat.userData = { base: from.userData.base, role: from.userData.role };
      swap.set(from, mat);
    }
    mesh.material = swap.get(from)!;
    mesh.frustumCulled = false;
  });
  const rest = src.rest.map((r) => ({ bone: bones.get(r.bone.name.replace(/^mixamorig:?/, ''))!, p: r.p.clone(), q: r.q.clone() }));
  const char: MeshyCharacter = { ...src, root, mats: [...swap.values()], bones, skinned: skinned!, rest, patches: undefined, whole: undefined };
  if (src.whole) char.skinned.geometry = src.whole;
  resetPose(char);
  return char;
}

/** One body per model: a Kaiju, and the pattern the squad's mechs are cloned from. */
export function loadMeshyCharacter(spec: MeshyCharacterSpec): Promise<MeshyCharacter> {
  let p = characters.get(spec.model);
  if (!p) {
    p = buildCharacter(spec);
    characters.set(spec.model, p);
    p.catch(() => characters.delete(spec.model));
  }
  return p;
}

async function buildCharacter(spec: MeshyCharacterSpec): Promise<MeshyCharacter> {
  const names = Object.keys(spec.clips);
  const [model, ...clipFiles] = await Promise.all([file(spec.model), ...names.map((n) => file(spec.clips[n]))]);
  files.delete(spec.model);
  const inner = model.scene;
  const mats = prepareMaterials(inner, spec.role, spec.model);
  const bones = new Map<string, THREE.Bone>();
  let skinned: THREE.SkinnedMesh | null = null;
  inner.traverse((o) => {
    if (spec.bones?.[o.name]) o.name = spec.bones[o.name];
    if ((o as THREE.Bone).isBone) bones.set(o.name.replace(/^mixamorig:?/, ''), o as THREE.Bone);
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned = o as THREE.SkinnedMesh;
  });
  if (!skinned || !bones.has('Hips') || !bones.has('Spine2') || !bones.has('Head')) throw new Error(`Meshy asset ${spec.model} has no usable Mixamo skeleton`);
  const geo = (skinned as THREE.SkinnedMesh).geometry;
  geo.computeBoundingBox();
  const box = geo.boundingBox!;
  const scale = spec.height / (box.max.y - box.min.y);
  const root = new THREE.Group();
  inner.scale.setScalar(scale);
  inner.position.y = -box.min.y * scale;
  root.add(inner);
  root.traverse((o) => bare.add(o));
  root.updateMatrixWorld(true);

  const hips = bones.get('Hips')!;
  const clips = new Map<string, THREE.AnimationClip>();
  names.forEach((n, i) => {
    const src = clipFiles[i].animations[0];
    if (!src) throw new Error(`Meshy clip ${spec.clips[n]} has no animation`);
    const clip = src.clone();
    clip.name = n;
    if (spec.bones) {
      // The quadruped's travel and turning live on a bone above the hips: it stays put, like all travel.
      clip.tracks = clip.tracks.filter((t) => !t.name.startsWith('root.'));
      for (const t of clip.tracks) {
        const dot = t.name.lastIndexOf('.');
        t.name = (spec.bones[t.name.slice(0, dot)] ?? t.name.slice(0, dot)) + t.name.slice(dot);
      }
    }
    // Clips play in place: the rigs own all travel (lunges, recoil), so horizontal root motion
    // is pinned to the first key and only the hips' vertical bob is kept.
    for (const t of clip.tracks) {
      if (t.name === `${hips.name}.position`) {
        const v = t.values;
        for (let k = 3; k < v.length; k += 3) {
          v[k] = v[0];
          v[k + 2] = v[2];
        }
      }
    }
    // Scale tracks would fight the procedural breathing layered on the spine.
    clip.tracks = clip.tracks.filter((t) => !t.name.endsWith('.scale'));
    if (spec.borrowed?.includes(n)) {
      // Another rig's bone lengths would stretch this one: keep joint rotations, and fit the
      // hips' bob to this skeleton's hip height.
      clip.tracks = clip.tracks.filter((t) => !t.name.endsWith('.position') || t.name === `${hips.name}.position`);
      for (const t of clip.tracks) {
        if (t.name !== `${hips.name}.position`) continue;
        const v = t.values;
        const k0 = [v[0], v[1], v[2]];
        const fit = k0[1] !== 0 ? hips.position.y / k0[1] : 1;
        for (let k = 0; k < v.length; k += 3) {
          v[k] = hips.position.x;
          v[k + 1] = v[k + 1] * fit;
          v[k + 2] = hips.position.z;
        }
      }
    }
    clips.set(n, clip);
  });
  // One planted stance for every clip (the combat guard's, or the idle's): legs and hips are held to
  // it, so no clip can pump, twist or re-place a leg. Reactions only throw the arms, neck and head.
  const stance = stanceOf(clips.get('guard') ?? clips.get('idle') ?? [...clips.values()][0]);
  for (const [n, clip] of clips) {
    if (n === 'flinch' || n === 'topple' || n === 'recoil') maskTrunkTracks(clip, stance);
    maskLowerBodyTracks(clip, n === 'idle' || n === 'guard' ? KEEP_IDLE : KEEP_ACTION, stance);
  }
  const half = new THREE.Vector3((box.max.x - box.min.x) * 0.5 * scale, spec.height * 0.5, (box.max.z - box.min.z) * 0.5 * scale);
  const rest = [...bones.values()].map((bone) => ({ bone, p: bone.position.clone(), q: bone.quaternion.clone() }));
  return { root, mats, bones, clips, scale, half, skinned: skinned as THREE.SkinnedMesh, rest, spec };
}

/** Breathing and guard loops run at half speed: a giant's limbs carry too much mass to be quick. */
export const IDLE_SPEED = 0.55;

interface Layer {
  action: THREE.AnimationAction;
  duration: number;
  w: number;
  target: number;
  /** Weight change per second. */
  rate: number;
  /** One-shots advance on their own and fade out near the end. */
  running: boolean;
  speed: number;
  fadeOut: number;
  /** One-shots stop here and hold the pose (seconds), or run to the end when undefined. */
  until: number;
  /** Stay on the last pose instead of blending back out. */
  hold: boolean;
}

export interface Motion {
  /** Clip time at which the driving bone is most pulled back before the blow. */
  wind: number;
  /** Clip time of the blow itself (peak speed of the driving bone). */
  contact: number;
  duration: number;
}

const _q = new THREE.Quaternion();
const _p = new THREE.Quaternion();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

export class SkeletalBody {
  readonly mixer: THREE.AnimationMixer;
  private clean = new Map<THREE.Bone, { q: THREE.Quaternion; p: THREE.Vector3 }>();
  private layers = new Map<string, Layer>();
  private base = 'idle';
  private baseTime = 0;
  /** A second looping stance that shares the base weight with the idle (combat guard). */
  private alt: string | null = null;
  private altMix = 0;
  private altTime = 0;

  constructor(readonly char: MeshyCharacter) {
    this.mixer = new THREE.AnimationMixer(char.root);
    for (const [name, clip] of char.clips) {
      const action = this.mixer.clipAction(clip);
      action.play();
      // Every action is stepped by hand (`time` is set explicitly), so hitstop and bullet-time
      // freeze or slow each one exactly; the mixer only evaluates and blends.
      action.paused = true;
      action.setEffectiveWeight(name === this.base ? 1 : 0);
      this.layers.set(name, { action, duration: clip.duration, w: 0, target: 0, rate: 5, running: false, speed: 1, fadeOut: 0.26, until: clip.duration, hold: false });
    }
    this.evaluate();
  }

  /**
   * Write the clips' pose. The mixer skips a bone whose track value did not change since its last
   * update (held stances, hitstop), which would leave last frame's procedural offsets and limits in
   * place to pile up, so every bone first goes back to what the mixer itself last wrote.
   */
  private evaluate() {
    for (const [b, c] of this.clean) {
      b.quaternion.copy(c.q);
      b.position.copy(c.p);
    }
    this.mixer.update(0);
    for (const b of this.char.bones.values()) {
      const c = this.clean.get(b);
      if (c) {
        c.q.copy(b.quaternion);
        c.p.copy(b.position);
      } else this.clean.set(b, { q: b.quaternion.clone(), p: b.position.clone() });
    }
  }

  has(name: string) {
    return this.layers.has(name);
  }
  bone(name: string): THREE.Bone | undefined {
    return this.char.bones.get(name);
  }

  /** Share the base loop's weight with another looping clip: 0 = all idle, 1 = all `name`. */
  blendBase(name: string, mix: number) {
    if (!this.layers.has(name)) return;
    this.alt = name;
    this.altMix = THREE.MathUtils.clamp(mix, 0, 1);
  }

  /** Blend a layer toward `weight` over `seconds` (the base loop gets whatever weight is left). */
  fade(name: string, weight: number, seconds = 0.22) {
    const l = this.layers.get(name);
    if (!l) return;
    l.target = weight;
    l.rate = 1 / Math.max(0.01, seconds);
  }
  /** Hold a layer at an exact clip time (four-beat time-warps, held poses). */
  seek(name: string, time: number) {
    const l = this.layers.get(name);
    if (!l) return;
    l.running = false;
    l.action.time = THREE.MathUtils.clamp(time, 0, l.duration - 1e-3);
  }
  weight(name: string) {
    return this.layers.get(name)?.w ?? 0;
  }
  /** Fire a clip once: blends in over `fadeIn`, plays at `speed`, blends back out over `fadeOut`. */
  playOnce(name: string, opts: { fadeIn?: number; fadeOut?: number; speed?: number; from?: number; until?: number; weight?: number; hold?: boolean } = {}) {
    const l = this.layers.get(name);
    if (!l) return;
    l.action.time = opts.from ?? 0;
    l.running = true;
    l.speed = opts.speed ?? 1;
    l.fadeOut = opts.fadeOut ?? 0.26;
    l.until = Math.min(l.duration, opts.until ?? l.duration);
    l.hold = opts.hold ?? false;
    l.target = opts.weight ?? 1;
    l.rate = 1 / (opts.fadeIn ?? 0.18);
  }

  /** `dtAction`: hitstop-aware real time (frozen at contact). `dtIdle`: the base loop's clock. */
  update(dtAction: number, dtIdleRaw: number) {
    const dtIdle = dtIdleRaw * IDLE_SPEED;
    let over = 0;
    for (const [name, l] of this.layers) {
      if (name === this.base || name === this.alt) continue;
      if (l.running) {
        l.action.time = Math.min(l.until - 1e-3, l.action.time + dtAction * l.speed);
        if (!l.hold && l.action.time >= l.until - l.fadeOut * l.speed - 1e-3 && l.target > 0) {
          l.target = 0;
          l.rate = 1 / l.fadeOut;
        }
        if (l.target === 0 && l.w <= 0.001) l.running = false;
      }
      const d = l.target - l.w;
      // Eased out: mass gets going at once and takes its time to arrive.
      l.w = Math.abs(d) < 0.004 ? l.target : l.w + d * (1 - Math.exp(-3 * l.rate * dtAction));
      over += l.w;
    }
    const norm = over > 1 ? 1 / over : 1;
    for (const [name, l] of this.layers) {
      if (name === this.base || name === this.alt) continue;
      l.action.setEffectiveWeight(l.w * norm);
    }
    const left = Math.max(0, 1 - over);
    const alt = this.alt ? this.layers.get(this.alt) : undefined;
    const mix = alt ? this.altMix : 0;
    if (alt) {
      this.altTime = (this.altTime + dtIdle) % alt.duration;
      alt.action.time = this.altTime;
      alt.action.setEffectiveWeight(left * mix);
    }
    const idle = this.layers.get(this.base);
    if (idle) {
      this.baseTime = (this.baseTime + dtIdle) % idle.duration;
      idle.action.time = this.baseTime;
      idle.action.setEffectiveWeight(left * (1 - mix));
    }
    this.evaluate();
  }

  /** Pose the base loop (or `alt` loop) alone at a fraction of its length, for measurements. */
  poseBase(name: string, u: number) {
    for (const [n, l] of this.layers) {
      l.action.setEffectiveWeight(n === name ? 1 : 0);
      if (n === name) l.action.time = u * (l.duration - 1e-3);
    }
    this.evaluate();
  }
  /** Blend every one-shot out within `seconds` (reactions must be over before bullet-time). */
  settle(seconds: number) {
    for (const [name, l] of this.layers) {
      if (name === this.base || name === this.alt || l.w <= 0) continue;
      l.target = 0;
      l.hold = false;
      l.rate = Math.max(l.rate, 1 / Math.max(0.01, seconds));
    }
  }

  /**
   * Find the wind-up and contact times of a strike clip by sampling it: contact is where the
   * fastest of `drivers` peaks in speed, the wind-up is where that bone was furthest from its
   * contact position beforehand.
   */
  analyse(name: string, drivers: string[]): Motion {
    const l = this.layers.get(name)!;
    const saved = [...this.layers.values()].map((x) => [x.action.getEffectiveWeight(), x.action.time] as const);
    for (const x of this.layers.values()) x.action.setEffectiveWeight(x === l ? 1 : 0);
    const step = 1 / 30;
    const n = Math.max(2, Math.floor(l.duration / step));
    const inv = new THREE.Matrix4();
    let best: Motion = { wind: l.duration * 0.3, contact: l.duration * 0.5, duration: l.duration };
    let bestSpeed = -1;
    const tracks = drivers.map((d) => ({ bone: this.char.bones.get(d), pos: [] as THREE.Vector3[] })).filter((t) => t.bone);
    for (let i = 0; i <= n; i++) {
      l.action.time = Math.min(l.duration - 1e-3, i * step);
      this.evaluate();
      this.char.root.updateMatrixWorld(true);
      inv.copy(this.char.root.matrixWorld).invert();
      for (const t of tracks) t.pos.push(t.bone!.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv));
    }
    for (const t of tracks) {
      for (let i = 2; i < t.pos.length - 1; i++) {
        const speed = t.pos[i + 1].distanceTo(t.pos[i - 1]);
        if (speed > bestSpeed) {
          bestSpeed = speed;
          const at = t.pos[Math.min(t.pos.length - 1, i + 2)];
          let wind = Math.max(0, i - 8);
          let far = -1;
          for (let k = 0; k < i; k++) {
            const d = t.pos[k].distanceTo(at);
            if (d > far) {
              far = d;
              wind = k;
            }
          }
          best = { wind: wind * step, contact: (i + 1) * step, duration: l.duration };
        }
      }
    }
    [...this.layers.values()].forEach((x, i) => {
      x.action.setEffectiveWeight(saved[i][0]);
      x.action.time = saved[i][1];
    });
    this.evaluate();
    return best;
  }
}

/** Rotate a bone by a world-space rotation (applied on top of whatever the mixer wrote). */
export function rotateWorld(bone: THREE.Object3D, axis: THREE.Vector3, angle: number) {
  if (Math.abs(angle) < 1e-5 || !bone.parent) return;
  bone.parent.updateWorldMatrix(true, false);
  bone.parent.getWorldQuaternion(_p);
  _q.setFromAxisAngle(axis, angle);
  // local' = parent⁻¹ · world-rotation · parent · local
  bone.quaternion.premultiply(_p).premultiply(_q).premultiply(_p.invert());
}

/** Swing a bone so the segment bone→child points along a world direction (blended by `weight`). */
export function aimBone(bone: THREE.Object3D, child: THREE.Object3D, dir: THREE.Vector3, weight: number) {
  if (weight <= 0.001 || !bone.parent) return;
  bone.updateWorldMatrix(true, false);
  child.updateWorldMatrix(true, false);
  bone.getWorldPosition(_a);
  child.getWorldPosition(_b).sub(_a).normalize();
  _q.setFromUnitVectors(_b, _a.copy(dir).normalize());
  _q.slerp(_p.identity(), 1 - Math.min(1, weight));
  bone.parent.getWorldQuaternion(_p);
  bone.quaternion.premultiply(_p).premultiply(_q).premultiply(_p.invert());
}

/** A socket parented to a bone at a world-space pose (measured in the rig's current pose). */
export function boneSocket(bone: THREE.Object3D, name: string, worldPos: THREE.Vector3, worldQuat?: THREE.Quaternion): THREE.Object3D {
  const s = new THREE.Object3D();
  s.name = name;
  bone.updateWorldMatrix(true, false);
  const inv = new THREE.Matrix4().copy(bone.matrixWorld).invert();
  const m = new THREE.Matrix4().compose(worldPos, worldQuat ?? new THREE.Quaternion(), new THREE.Vector3(1, 1, 1)).premultiply(inv);
  m.decompose(s.position, s.quaternion, s.scale);
  bone.add(s);
  return s;
}

// ---------------------------------------------------------------------------------------------
// Bone-mounted breakable parts.
// ---------------------------------------------------------------------------------------------
export interface MeshyPart {
  object: THREE.Group;
  mats: THREE.MeshStandardMaterial[];
  /** Tail segments, root → tip (empty for rigid parts). */
  chain: THREE.Bone[];
}

/** Rigid jaw armor: +Z forward, +Y up, origin at the hinge line, `width` world units wide. */
export async function loadJawArmor(model: string, width: number): Promise<MeshyPart> {
  const src = await file(model);
  const inner = src.scene.clone(true);
  const mats = prepareMaterials(inner, 'fixed', model);
  const box = new THREE.Box3().setFromObject(inner);
  const s = width / (box.max.x - box.min.x);
  inner.scale.setScalar(s);
  // Origin = the hinge: 30% below the guards' tips, 45% of the depth in from the back.
  const size = box.getSize(new THREE.Vector3());
  inner.position.set(-(box.max.x + box.min.x) * 0.5 * s, -(box.max.y - 0.3 * size.y) * s, -(box.min.z + 0.45 * size.z) * s);
  const object = new THREE.Group();
  object.add(inner);
  return { object, mats, chain: [] };
}

/**
 * Whip tail: the straight Meshy tail mesh is skinned at load onto a chain of `segments` bones
 * laid along its length, so a travelling wave can run from root to tip. The returned object's
 * origin is the root cut; the tail extends along -Z.
 */
export async function loadWhipTail(model: string, length: number, segments = 7): Promise<MeshyPart> {
  const src = await file(model);
  let source: THREE.Mesh | null = null;
  src.scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !source) source = o as THREE.Mesh;
  });
  if (!source) throw new Error(`Meshy asset ${model} contains no meshes`);
  const srcMesh = source as THREE.Mesh;
  const geo = srcMesh.geometry.clone();
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const scale = length / (bb.max.z - bb.min.z);
  // Root (the thick end) sits at max z in the source; move it to the origin and scale.
  geo.translate(0, -(bb.max.y + bb.min.y) / 2, -bb.max.z);
  geo.scale(scale, scale, scale);
  const pos = geo.attributes.position;
  const seg = length / segments;
  const idx = new Uint16Array(pos.count * 4);
  const wts = new Float32Array(pos.count * 4);
  for (let i = 0; i < pos.count; i++) {
    const u = THREE.MathUtils.clamp(-pos.getZ(i) / seg, 0, segments - 1e-4);
    // Blend across each joint so the bend is smooth rather than faceted.
    const k = Math.floor(u);
    const f = u - k;
    const next = Math.min(segments - 1, k + 1);
    const prev = Math.max(0, k - 1);
    if (f > 0.5) {
      const w = (f - 0.5);
      idx[i * 4] = k; wts[i * 4] = 1 - w;
      idx[i * 4 + 1] = next; wts[i * 4 + 1] = w;
    } else {
      const w = (0.5 - f);
      idx[i * 4] = k; wts[i * 4] = 1 - w;
      idx[i * 4 + 1] = prev; wts[i * 4 + 1] = w;
    }
  }
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(idx, 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(wts, 4));
  const chain: THREE.Bone[] = [];
  for (let i = 0; i < segments; i++) {
    const b = new THREE.Bone();
    b.name = `tail_${i}`;
    b.position.z = i === 0 ? 0 : -seg;
    if (i > 0) chain[i - 1].add(b);
    chain.push(b);
  }
  const holder = new THREE.Group();
  const mesh = new THREE.SkinnedMesh(geo, srcMesh.material);
  holder.add(mesh);
  const mats = prepareMaterials(holder, 'fixed', model);
  mesh.add(chain[0]);
  mesh.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(chain));
  return { object: holder, mats, chain };
}

/**
 * Baked cyan vents carry no emissive map, so they would go dull in a dark arena: let the albedo's
 * own cyan (and only that) glow, capped. Must be applied before the paint layer.
 */
/** What counts as a vent in the baked paint, and the light it gives off (`kvAlb`, `uVentColor` in scope). */
const VENTS = {
  cyan: ['smoothstep(0.24, 0.52, min(kvAlb.g, kvAlb.b) - kvAlb.r)', 'uVentColor * max(kvAlb.g, kvAlb.b)'],
  amber: ['smoothstep(0.16, 0.42, kvAlb.r - kvAlb.b) * smoothstep(0.32, 0.6, kvAlb.r)', 'uVentColor * kvAlb.r'],
  // Two colours of vein in one hide: each keeps its own.
  violet: ['max(smoothstep(0.12, 0.36, min(kvAlb.g, kvAlb.b) - kvAlb.r), smoothstep(0.1, 0.32, min(kvAlb.r, kvAlb.b) - kvAlb.g))', 'mix(uVentColor * kvAlb.b, vec3(0.62, 0.24, 1.0) * kvAlb.b, smoothstep(0.0, 0.2, kvAlb.r - kvAlb.g))'],
};
export type VentPaint = keyof typeof VENTS;

export function addVentGlow(mat: THREE.MeshStandardMaterial, uniform: { value: number }, color: { value: THREE.Color }, paint: VentPaint = 'cyan') {
  const [mask, hue] = VENTS[paint];
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  mat.onBeforeCompile = function (this: THREE.Material, shader, renderer) {
    prev.call(this, shader, renderer);
    shader.uniforms.uVentGlow = uniform;
    shader.uniforms.uVentColor = color;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uVentGlow;\nuniform vec3 uVentColor;')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        vec3 kvAlb = diffuseColor.rgb / max(diffuse, vec3(1e-4));
        float kvCyan = ${mask};
        // The wave's own glow colour replaces the baked vents, light and paint both.
        vec3 kvHue = ${hue};
        diffuseColor.rgb = mix(diffuseColor.rgb, kvHue, kvCyan);
        totalEmissiveRadiance += kvHue * kvCyan * uVentGlow;`,
      );
  };
  mat.customProgramCacheKey = function (this: THREE.Material) {
    return prevKey.call(this) + `|kc-vent-${paint}`;
  };
}

/**
 * Keep a Kaiju's painted albedo legible under filmic tone mapping: a gentle lift of the dark end
 * (so deep hides do not crush to charcoal) and a small saturation boost. Apply before the vent glow
 * and the paint layer.
 */
export function addAlbedoLift(mat: THREE.MeshStandardMaterial) {
  if (mat.userData.kcLift) return;
  mat.userData.kcLift = true;
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  mat.onBeforeCompile = function (this: THREE.Material, shader, renderer) {
    prev.call(this, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `#include <map_fragment>
      vec3 kcAlb = max(diffuseColor.rgb, vec3(0.0));
      kcAlb = mix(kcAlb, pow(kcAlb, vec3(0.82)) * 1.18, 0.55);
      float kcLum = dot(kcAlb, vec3(0.2126, 0.7152, 0.0722));
      diffuseColor.rgb = max(mix(vec3(kcLum), kcAlb, 1.18), vec3(0.0));`,
    );
  };
  mat.customProgramCacheKey = function (this: THREE.Material) {
    return prevKey.call(this) + '|kc-lift';
  };
}

/** Storm-soaked hide: whatever the texture says about roughness ends up between 0.15 and 0.25. */
export const WET = [0.15, 0.25];
export function addWetHide(mat: THREE.MeshStandardMaterial) {
  if (mat.userData.kcWet) return;
  mat.userData.kcWet = true;
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  mat.onBeforeCompile = function (this: THREE.Material, shader, renderer) {
    prev.call(this, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
      roughnessFactor = mix(${WET[0].toFixed(2)}, ${WET[1].toFixed(2)}, smoothstep(0.3, 0.95, roughnessFactor));`,
    ).replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
      // Water on scales, not glazed china: the lamps glint, they do not paint the body white.
      reflectedLight.directSpecular = 0.42 * reflectedLight.directSpecular / (1.0 + 0.5 * max(reflectedLight.directSpecular.r, max(reflectedLight.directSpecular.g, reflectedLight.directSpecular.b)));`,
    );
  };
  mat.customProgramCacheKey = function (this: THREE.Material) {
    return prevKey.call(this) + '|kc-wet';
  };
}

/** Hide lit from inside round up to five joints: what the creature is about to hit with. */
export interface HotUniforms { spots: { value: THREE.Vector4[] }; light: { value: Float32Array }; color: { value: THREE.Color } }
export function addHotspots(mat: THREE.MeshStandardMaterial, u: HotUniforms) {
  if (mat.userData.kcHot) return;
  mat.userData.kcHot = true;
  const n = u.spots.value.length;
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  mat.onBeforeCompile = function (this: THREE.Material, shader, renderer) {
    prev.call(this, shader, renderer);
    Object.assign(shader.uniforms, { uHotAt: u.spots, uHotK: u.light, uHotC: u.color });
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 kcHotP;').replace('#include <project_vertex>', '#include <project_vertex>\nkcHotP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 kcHotP; uniform vec4 uHotAt[${n}]; uniform float uHotK[${n}]; uniform vec3 uHotC;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      {
        float hot = 0.0;
        for (int i = 0; i < ${n}; i++) { vec3 d = (kcHotP - uHotAt[i].xyz) / uHotAt[i].w; hot = max(hot, uHotK[i] * exp(-dot(d, d))); }
        // The paint still shows through: ridges and veins burn, folds stay dark.
        float ridge = dot(diffuseColor.rgb, vec3(0.3, 0.5, 0.2));
        totalEmissiveRadiance += uHotC * hot * (0.12 + 1.5 * smoothstep(0.02, 0.45, ridge)) + vec3(1.0, 0.85, 0.7) * 0.5 * max(0.0, hot - 1.0) * smoothstep(0.2, 0.5, ridge);
      }`);
  };
  mat.customProgramCacheKey = function (this: THREE.Material) {
    return prevKey.call(this) + '|kc-hot';
  };
}
