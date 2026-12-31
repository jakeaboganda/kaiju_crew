import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MODEL_ROOT } from '../shared/device';
import type { Catalog, ManifestAsset } from '../shared/protocol';
import meshyStaticsJson from '../../../assets/meshy-statics.json';

/**
 * One entry of `assets/meshy-statics.json` (written by `scripts/fit-meshy.mjs`): the Meshy PBR
 * piece that replaces a Sculta asset, and the transform that seats it in the same space relative
 * to the mount point.
 */
export interface MeshyStatic {
  model: string;
  role: MaterialRole;
  /** A single piece authored for +X, shown twice (mirrored) to stand in for a left/right pair. */
  pair?: boolean;
  rot: number[];
  scale: number;
  pos: number[];
}
export const MESHY_STATICS = meshyStaticsJson as unknown as Record<string, MeshyStatic>;
/** Baked albedo of the titanium primer is a light gray; this lifts the lobby tint to read as paint. */
const PRIMER_TINT_GAIN = 2.2;

export type MaterialRole = 'primary' | 'secondary' | 'glow' | 'fixed';

/** Authored PBR scalars captured at load so lobby tinting can always be re-derived from them. */
export interface BaseLook {
  color: THREE.Color;
  emissive: THREE.Color;
  emissiveIntensity: number;
  roughness: number;
  metalness: number;
}

export class ScultaAssetError extends Error {}

/**
 * Free a texture's decoded CPU-side bitmap once it has been uploaded to the GPU. glTF textures are
 * ImageBitmaps (16 MB each at 2048²) and are never re-uploaded here, so keeping them only costs RAM.
 */
export function releaseAfterUpload(tex: THREE.Texture | null | undefined) {
  if (!tex || tex.userData.kcRelease) return;
  tex.userData.kcRelease = true;
  tex.onUpdate = () => {
    tex.onUpdate = null as unknown as () => void;
    (tex.source.data as { close?: () => void } | null)?.close?.();
  };
}

/**
 * Loads the textured Sculta `.glb` models listed in `assets/sculta-manifest.json`.
 *
 * - Every model is cached once and handed out as an independent instance (own materials, shared
 *   geometry + textures) so each rig can be tinted without affecting the others.
 * - Every mesh must carry UVs and a bound albedo texture. A model that does not is rejected with
 *   an error — nothing is ever swapped for an untextured stand-in.
 */
export class ScultaAssetLoader {
  private gltf = new GLTFLoader();
  private cache = new Map<string, Promise<THREE.Group>>();
  private byId = new Map<string, ManifestAsset>();
  private root: string;
  maxAnisotropy = 4;

  constructor(manifest: Catalog['manifest'], root = MODEL_ROOT) {
    this.root = root;
    for (const a of manifest.assets) this.byId.set(a.id, a);
  }

  info(id: string): ManifestAsset | undefined {
    return this.byId.get(id);
  }

  /** Start loading in the background (errors surface on the later `load`). */
  preload(ids: string[]) {
    for (const id of ids) this.template(id).catch(() => undefined);
  }

  /** Download model files into the browser's cache only: nothing is decoded, so no memory is held. */
  async prefetch(id: string, props: string[] = []) {
    const own = MESHY_STATICS[id]?.model ?? this.byId.get(id)?.model;
    for (const model of [own, ...props]) if (model) await fetch(this.root + model).then((r) => r.arrayBuffer()).catch(() => undefined);
  }

  /** A fresh, independently tintable instance of the asset. */
  async load(id: string): Promise<THREE.Group> {
    const template = await this.template(id);
    const inst = template.clone(true);
    inst.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const src = mesh.material as THREE.MeshStandardMaterial;
      const mat = src.clone();
      mat.userData = { ...src.userData, base: src.userData.base };
      mesh.material = mat;
    });
    inst.userData.assetId = id;
    return inst;
  }

  /** A Meshy scenery prop (not a Sculta asset): feet on y = 0, scaled to `height`, never tinted. */
  async loadProp(model: string, height: number): Promise<THREE.Group> {
    const g = await this.gltf.loadAsync(this.root + model);
    g.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.userData.role = 'fixed';
      mat.metalness = Math.min(mat.metalness, 0.2);
      mat.roughness = Math.max(mat.roughness, 0.85);
    });
    const scene = this.prepare(model, g.scene);
    const box = new THREE.Box3().setFromObject(scene);
    const k = height / (box.max.y - box.min.y);
    scene.scale.setScalar(k);
    scene.position.set(-(box.min.x + box.max.x) * 0.5 * k, -box.min.y * k, -(box.min.z + box.max.z) * 0.5 * k);
    const root = new THREE.Group();
    root.add(scene);
    root.userData.meshy = model;
    return root;
  }

  /** Drop a cached model and free its GPU memory (arenas are large and used one at a time). */
  evict(id: string) {
    const p = this.cache.get(id);
    if (!p) return;
    this.cache.delete(id);
    p.then((g) => this.free(g)).catch(() => undefined);
  }

  /** Free the GPU memory of a model nobody else uses (a prop from `loadProp`, or an evicted template). */
  free(g: THREE.Object3D) {
    g.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      const m = mesh.material as THREE.MeshStandardMaterial;
      for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.emissiveMap]) t?.dispose();
      m.dispose();
    });
  }

  private template(id: string): Promise<THREE.Group> {
    let p = this.cache.get(id);
    if (!p) {
      const entry = this.byId.get(id);
      const meshy = MESHY_STATICS[id];
      p = !entry
        ? Promise.reject(new ScultaAssetError(`asset "${id}" is not in the Sculta manifest`))
        : meshy
          ? this.gltf.loadAsync(this.root + meshy.model).then((g) => this.prepare(id, seatMeshy(g.scene, meshy)))
          : this.gltf.loadAsync(this.root + entry.model).then((g) => this.prepare(id, g.scene));
      this.cache.set(id, p);
    }
    return p;
  }

  private prepare(id: string, scene: THREE.Group): THREE.Group {
    let meshes = 0;
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      meshes++;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      if (!mesh.geometry.attributes.uv) throw new ScultaAssetError(`Sculta asset "${id}": mesh "${mesh.name}" has no UVs`);
      if (!mat || !mat.isMeshStandardMaterial || !mat.map) throw new ScultaAssetError(`Sculta asset "${id}": mesh "${mesh.name}" has no albedo texture`);
      mat.map.colorSpace = THREE.SRGBColorSpace;
      if (mat.emissiveMap) mat.emissiveMap.colorSpace = THREE.SRGBColorSpace;
      for (const t of [mat.map, mat.normalMap, mat.roughnessMap, mat.emissiveMap]) if (t) t.anisotropy = this.maxAnisotropy;
      for (const t of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap, mat.emissiveMap, mat.aoMap]) releaseAfterUpload(t);
      const base: BaseLook = { color: mat.color.clone(), emissive: mat.emissive.clone(), emissiveIntensity: mat.emissiveIntensity, roughness: mat.roughness, metalness: mat.metalness };
      mat.userData.base = base;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    });
    if (meshes === 0) throw new ScultaAssetError(`Sculta asset "${id}" contains no meshes`);
    return scene;
  }
}

/** Wrap a Meshy piece so its root sits at the mount point the Sculta original was authored around. */
function seatMeshy(scene: THREE.Group, m: MeshyStatic): THREE.Group {
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    mat.userData.role = m.role;
    mat.userData.meshy = true;
    if (m.role !== 'fixed') mat.userData.tintGain = PRIMER_TINT_GAIN;
    // Dark storm environment maps turn full metals near-black (see skeletal.ts).
    mat.metalness = Math.min(mat.metalness, 0.3);
    mat.roughness = Math.max(mat.roughness, 0.8);
  });
  const seat = new THREE.Group();
  seat.name = 'meshy_seat';
  seat.quaternion.fromArray(m.rot);
  seat.scale.setScalar(m.scale);
  seat.position.fromArray(m.pos);
  seat.add(scene);
  const root = new THREE.Group();
  root.add(seat);
  if (m.pair) {
    const twin = seat.clone(true);
    const flip = new THREE.Group();
    flip.scale.x = -1;
    flip.add(twin);
    root.add(flip);
  }
  root.userData.meshy = m.model;
  return root;
}

/** Named `socket_*` empties of a model (collect before mounting attachments onto it). */
export function findSockets(root: THREE.Object3D): Map<string, THREE.Object3D> {
  const out = new Map<string, THREE.Object3D>();
  root.traverse((o) => {
    if (o.name.startsWith('socket_')) out.set(o.name, o);
  });
  return out;
}

export function materialsOf(root: THREE.Object3D): THREE.MeshStandardMaterial[] {
  const out: THREE.MeshStandardMaterial[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) out.push(mesh.material as THREE.MeshStandardMaterial);
  });
  return out;
}

export function roleOf(mat: THREE.Material): MaterialRole {
  const role = mat.userData.role ?? String(mat.name).split('__')[0];
  return role === 'primary' || role === 'secondary' || role === 'glow' ? role : 'fixed';
}
