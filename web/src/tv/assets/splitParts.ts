// A Kaiju cut into chunks (`*_parts.glb`): loose meshes in the coordinates of the whole body, no skeleton.
// Each named chunk rides the bone it grew from, and the same patch of the rigged body is taken away.
import * as THREE from 'three';
import type { BaseLook } from '../../assets/ScultaAssetLoader';
import type { MeshyCharacter } from '../skeletal';
import { loadOptional } from './optional';

export interface Chunk {
  object: THREE.Group;
  mats: THREE.MeshStandardMaterial[];
  /** Its middle, in the space of the character's root. */
  centre: THREE.Vector3;
}

/** The body's bind-pose box in its root's space. */
function bodyBox(char: MeshyCharacter) {
  const b = char.skinned.geometry.boundingBox ?? (char.skinned.geometry.computeBoundingBox(), char.skinned.geometry.boundingBox!);
  const lift = new THREE.Vector3(0, -b.min.y, 0);
  return new THREE.Box3(b.min.clone().add(lift).multiplyScalar(char.scale), b.max.clone().add(lift).multiplyScalar(char.scale));
}

/** The chunks a map asks for that the file has, by map key; null when there is no usable file. */
export async function loadChunks(map: { file: string; meshes: Record<string, string[]> } | undefined, char: MeshyCharacter): Promise<Map<string, Chunk> | null> {
  const scene = map && (await loadOptional(map.file));
  if (!scene) return null;
  scene.updateMatrixWorld(true);
  // Same body, another file: laid over the rigged one by its box.
  const from = new THREE.Box3().setFromObject(scene), to = bodyBox(char);
  const k = (to.max.y - to.min.y) / Math.max(1e-6, from.max.y - from.min.y);
  const fit = new THREE.Matrix4().makeTranslation(...to.getCenter(new THREE.Vector3()).toArray())
    .multiply(new THREE.Matrix4().makeScale(k, k, k))
    .multiply(new THREE.Matrix4().makeTranslation(...from.getCenter(new THREE.Vector3()).negate().toArray()));
  const all: THREE.Mesh[] = [];
  scene.traverse((o) => void ((o as THREE.Mesh).isMesh && all.push(o as THREE.Mesh)));
  const named = (m: THREE.Mesh, n: string) => [m.name, m.parent?.name ?? ''].some((x) => x.toLowerCase().replace(/[^a-z0-9]+/g, '_').startsWith(n));
  const out = new Map<string, Chunk>();
  for (const [key, names] of Object.entries(map!.meshes)) {
    const found = all.filter((m) => names.some((n) => named(m, n)));
    if (!found.length) continue;
    const object = new THREE.Group(), mats: THREE.MeshStandardMaterial[] = [], box = new THREE.Box3();
    const geos = found.map((m) => {
      const g = m.geometry.clone().applyMatrix4(m.matrixWorld).applyMatrix4(fit);
      g.computeBoundingBox();
      box.union(g.boundingBox!);
      return g;
    });
    const centre = box.getCenter(new THREE.Vector3());
    geos.forEach((g, i) => {
      g.translate(-centre.x, -centre.y, -centre.z);
      const src = found[i].material as THREE.MeshStandardMaterial;
      const mat = src.isMeshStandardMaterial ? src.clone() : new THREE.MeshStandardMaterial({ map: (src as unknown as THREE.MeshBasicMaterial).map ?? null });
      mat.metalness = Math.min(mat.metalness, 0.3);
      const base: BaseLook = { color: mat.color.clone(), emissive: mat.emissive.clone(), emissiveIntensity: mat.emissiveIntensity, roughness: mat.roughness, metalness: mat.metalness };
      mat.userData = { base, role: 'fixed' };
      mats.push(mat);
      const mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = mesh.receiveShadow = true;
      object.add(mesh);
    });
    out.set(key, { object, mats, centre });
  }
  return out.size ? out : null;
}

/** Take the patches the chunks cover out of the rigged body. Returns how to put them back. */
export function hideUnder(char: MeshyCharacter, chunks: Iterable<Chunk>): () => void {
  const box = bodyBox(char), eps = (box.max.y - box.min.y) * 0.012;
  const cell = (x: number, y: number, z: number) => `${Math.round(x / eps)},${Math.round(y / eps)},${Math.round(z / eps)}`;
  const taken = new Set<string>();
  const v = new THREE.Vector3();
  for (const c of chunks) c.object.traverse((o) => {
    const pos = (o as THREE.Mesh).geometry?.getAttribute('position');
    if (!pos) return;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).add(c.centre);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) taken.add(cell(v.x + a * eps, v.y + b * eps, v.z + d * eps));
    }
  });
  const mesh = char.skinned, was = mesh.geometry, pos = was.getAttribute('position'), index = was.index;
  const lift = was.boundingBox!.min.y;
  const under = new Uint8Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    under[i] = taken.has(cell(v.x * char.scale, (v.y - lift) * char.scale, v.z * char.scale)) ? 1 : 0;
  }
  const keep: number[] = [];
  const n = index ? index.count : pos.count;
  for (let i = 0; i < n; i += 3) {
    const t = [0, 1, 2].map((j) => (index ? index.getX(i + j) : i + j));
    if (under[t[0]] + under[t[1]] + under[t[2]] < 3) keep.push(...t);
  }
  const cut = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(was.attributes)) cut.setAttribute(name, a);
  cut.setIndex(keep);
  cut.boundingBox = was.boundingBox;
  cut.boundingSphere = was.boundingSphere;
  mesh.geometry = cut;
  // Through the holes one looks at the inside of the hide, not out of the other side.
  const hide = mesh.material as THREE.Material, side = hide.side;
  hide.side = THREE.DoubleSide;
  hide.needsUpdate = true;
  return () => {
    mesh.geometry = was;
    hide.side = side;
    hide.needsUpdate = true;
  };
}
