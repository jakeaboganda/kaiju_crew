// A Kaiju cut into chunks (`*_parts.glb`): loose meshes in the coordinates of the whole body, no skeleton.
// Until a part is torn off, the patch of the body it was cut from stands for it: that patch is lifted out into
// a mesh of its own on the same skeleton, so it bends with the hide and can flare by itself. When it goes, the
// patch is hidden, the rigid chunk flies, and a burnt cap closes the hole.
import * as THREE from 'three';
import type { BaseLook } from '../../assets/ScultaAssetLoader';
import type { MeshyCharacter } from '../skeletal';
import { loadOptional } from './optional';

export interface Chunk {
  object: THREE.Group;
  mats: THREE.MeshStandardMaterial[];
  /** Its middle, in the space of the character's root. */
  centre: THREE.Vector3;
  /** The middle of its last piece from there: of a pair, the half that is turned to the lens. */
  mark: THREE.Vector3;
  /** The burnt surface under it, on the body's own vertices. */
  cap: THREE.BufferGeometry | null;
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
    // Each piece turns about its own middle: the halves of a pair go their own ways.
    const mids = geos.map((g) => g.boundingBox!.getCenter(new THREE.Vector3()).sub(centre));
    geos.forEach((g, i) => {
      g.translate(-centre.x - mids[i].x, -centre.y - mids[i].y, -centre.z - mids[i].z);
      const src = found[i].material as THREE.MeshStandardMaterial;
      const mat = src.isMeshStandardMaterial ? src.clone() : new THREE.MeshStandardMaterial({ map: (src as unknown as THREE.MeshBasicMaterial).map ?? null });
      mat.metalness = Math.min(mat.metalness, 0.3);
      const base: BaseLook = { color: mat.color.clone(), emissive: mat.emissive.clone(), emissiveIntensity: mat.emissiveIntensity, roughness: mat.roughness, metalness: mat.metalness };
      mat.userData = { base, role: 'fixed' };
      mats.push(mat);
      const mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.position.copy(mids[i]);
      object.add(mesh);
    });
    const cap = all.find((m) => names.some((n) => m.name.toLowerCase() === `cap_${n}`))?.geometry ?? null;
    out.set(key, { object, mats, centre, mark: mids[mids.length - 1], cap: cap?.getAttribute('_vert') ? cap : null });
  }
  return out.size ? out : null;
}

/** The triangles of the body a chunk was cut from: by its own record of them, or by where it lies. */
function covered(char: MeshyCharacter, c: Chunk): Uint8Array {
  const geo = char.skinned.geometry, pos = geo.getAttribute('position'), index = geo.index!, n = index.count / 3;
  const out = new Uint8Array(n), meshes = c.object.children as THREE.Mesh[];
  if (meshes.every((m) => m.geometry.getAttribute('_vert') && m.geometry.index)) {
    // Two corners in order name a triangle.
    const key = (a: number, b: number) => a * pos.count + b, mine = new Set<number>();
    for (const m of meshes) {
      const at = m.geometry.getAttribute('_vert'), ix = m.geometry.index!;
      for (let i = 0; i < ix.count; i += 3) mine.add(key(at.getX(ix.getX(i)), at.getX(ix.getX(i + 1))));
    }
    for (let t = 0; t < n; t++) if (mine.has(key(index.getX(t * 3), index.getX(t * 3 + 1)))) out[t] = 1;
    return out;
  }
  const box = bodyBox(char), eps = (box.max.y - box.min.y) * 0.012, lift = geo.boundingBox!.min.y, v = new THREE.Vector3();
  const cell = (x: number, y: number, z: number) => `${Math.round(x / eps)},${Math.round(y / eps)},${Math.round(z / eps)}`;
  const taken = new Set<string>();
  for (const m of meshes) {
    const p = m.geometry.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).add(m.position).add(c.centre);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) taken.add(cell(v.x + a * eps, v.y + b * eps, v.z + d * eps));
    }
  }
  const under = new Uint8Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    under[i] = taken.has(cell(v.x * char.scale, (v.y - lift) * char.scale, v.z * char.scale)) ? 1 : 0;
  }
  for (let t = 0; t < n; t++) if (under[index.getX(t * 3)] && under[index.getX(t * 3 + 1)] && under[index.getX(t * 3 + 2)]) out[t] = 1;
  return out;
}

/** The body's own skeleton under another surface. */
function onSkeleton(char: MeshyCharacter, geo: THREE.BufferGeometry, mat: THREE.Material) {
  const m = new THREE.SkinnedMesh(geo, mat), body = char.skinned;
  m.position.copy(body.position);
  m.quaternion.copy(body.quaternion);
  m.scale.copy(body.scale);
  m.bindMode = body.bindMode;
  m.bind(body.skeleton, body.bindMatrix);
  m.castShadow = body.castShadow;
  m.receiveShadow = body.receiveShadow;
  m.frustumCulled = false;
  // It shares the body's corners: whoever samples the skin has it already.
  m.userData.patch = true;
  body.parent!.add(m);
  m.updateMatrixWorld(true);
  return m;
}

/** Lift the patches the chunks were cut from out of the body, each into a mesh of its own. `undo` puts them back. */
export function peel(char: MeshyCharacter, chunks: Map<string, Chunk>): { patches: Map<string, THREE.SkinnedMesh>; undo: () => void } {
  const body = char.skinned, was = body.geometry, index = was.index!;
  const share = (tris: number[]) => {
    const g = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(was.attributes)) g.setAttribute(name, a);
    g.setIndex(tris);
    g.morphAttributes = { ...was.morphAttributes };
    g.morphTargetsRelative = was.morphTargetsRelative;
    g.boundingBox = was.boundingBox;
    g.boundingSphere = was.boundingSphere;
    return g;
  };
  const patches = new Map<string, THREE.SkinnedMesh>(), left = new Uint8Array(index.count / 3).fill(1);
  for (const [key, c] of chunks) {
    const mine = covered(char, c), tris: number[] = [];
    for (let t = 0; t < mine.length; t++) if (mine[t] && left[t]) {
      left[t] = 0;
      tris.push(index.getX(t * 3), index.getX(t * 3 + 1), index.getX(t * 3 + 2));
    }
    const from = body.material as THREE.MeshStandardMaterial, mat = from.clone();
    mat.onBeforeCompile = THREE.Material.prototype.onBeforeCompile;
    mat.customProgramCacheKey = THREE.Material.prototype.customProgramCacheKey;
    mat.userData = { base: from.userData.base, role: from.userData.role };
    patches.set(key, onSkeleton(char, share(tris), mat));
  }
  const rest: number[] = [];
  for (let t = 0; t < left.length; t++) if (left[t]) rest.push(index.getX(t * 3), index.getX(t * 3 + 1), index.getX(t * 3 + 2));
  body.geometry = share(rest);
  char.patches = [...patches.values()];
  char.whole = was;
  // Through a hole one looks at the inside of the hide, not out of the other side.
  const hide = body.material as THREE.Material, side = hide.side;
  hide.side = THREE.DoubleSide;
  hide.needsUpdate = true;
  return {
    patches,
    undo: () => {
      body.geometry.dispose();
      body.geometry = was;
      char.patches = char.whole = undefined;
      hide.side = side;
      hide.needsUpdate = true;
      for (const m of patches.values()) {
        m.removeFromParent();
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    },
  };
}

/** Whether a cap sits on another chunk, and goes when that one does. */
export function capRests(char: MeshyCharacter, cap: THREE.BufferGeometry, on: Chunk): boolean {
  // By place: a seam in the paint gives one place two corners.
  const pos = char.skinned.geometry.getAttribute('position'), at = (i: number) => [pos.getX(i), pos.getY(i), pos.getZ(i)].map((x) => x.toFixed(4)).join();
  const mine = cap.getAttribute('_vert'), theirs = new Set<string>();
  for (const m of on.object.children as THREE.Mesh[]) {
    const v = m.geometry.getAttribute('_vert');
    for (let i = 0; v && i < v.count; i++) theirs.add(at(v.getX(i)));
  }
  let n = 0;
  for (let i = 0; i < mine.count; i++) if (theirs.has(at(mine.getX(i)))) n++;
  return n > mine.count * 0.6;
}

let charred: THREE.CanvasTexture | null = null;
/** Burnt flesh with the heat still in its cracks: dark plates, light only in between. */
export function charMap(): THREE.CanvasTexture {
  if (charred) return charred;
  const n = 256, c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d')!, img = g.createImageData(n, n);
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const cells = Array.from({ length: 46 }, () => [rnd(), rnd(), 0.35 + 0.65 * rnd()]);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = x / n + 0.02 * Math.sin(y * 0.11), v = y / n + 0.02 * Math.sin(x * 0.13);
    let a = 9, b = 9, k = 1;
    for (const [cx, cy, w] of cells) {
      const d = Math.hypot(cx - u, cy - v);
      if (d < a) (b = a), (a = d), (k = w);
      else if (d < b) b = d;
    }
    const crack = Math.exp(-(((b - a) / 0.014) ** 2)) * k, rim = Math.min(1, Math.max(0, (0.5 - Math.hypot(x / n - 0.5, y / n - 0.5)) * 5));
    const i = (y * n + x) * 4, e = 255 * (crack * (0.35 + 0.65 * rim) + 0.1 * rim * k);
    img.data[i] = img.data[i + 1] = img.data[i + 2] = e;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  charred = new THREE.CanvasTexture(c);
  charred.wrapS = charred.wrapT = THREE.RepeatWrapping;
  charred.colorSpace = THREE.SRGBColorSpace;
  return charred;
}

/** The burnt surface under a chunk, on the living skeleton. */
export function capOver(char: MeshyCharacter, cap: THREE.BufferGeometry, mat: THREE.Material): THREE.SkinnedMesh {
  const g = cap.clone(), vert = cap.getAttribute('_vert'), body = char.skinned.geometry;
  for (const name of ['skinIndex', 'skinWeight']) {
    const src = body.getAttribute(name), to = new THREE.Float32BufferAttribute(vert.count * 4, 4);
    for (let i = 0; i < vert.count; i++) for (let k = 0; k < 4; k++) to.setComponent(i, k, src.getComponent(vert.getX(i), k));
    g.setAttribute(name, name === 'skinIndex' ? new THREE.Uint16BufferAttribute(Uint16Array.from(to.array), 4) : to);
  }
  g.computeVertexNormals();
  const m = onSkeleton(char, g, mat);
  m.castShadow = false;
  return m;
}
