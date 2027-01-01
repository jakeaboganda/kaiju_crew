import * as THREE from 'three';
import type { MeshyCharacter } from '../skeletal';
import { mirrorName, type DeformDefinition, type Vec3 } from './Clip';

// Vertex zones → real morph targets. A definition says which skin moves and how; this works out the
// offsets once and hands them to the graphics card. Weights are then `morphTargetInfluences`.

const size = (r: number | Vec3): Vec3 => (typeof r === 'number' ? [r, r, r] : r);
/** What shares of the way out from the middle a point is: 0 there, 1 on the edge. */
function far(d: DeformDefinition, x: number, y: number, z: number, side: 1 | -1) {
  const [rx, ry, rz] = size(d.radius), c = d.center;
  const a = (x - side * c[0]) / Math.max(1e-4, rx), b = (y - c[1]) / Math.max(1e-4, ry), e = (z - c[2]) / Math.max(1e-4, rz);
  return d.shape === 'box' ? Math.max(Math.abs(a), Math.abs(b), Math.abs(e)) : Math.hypot(a, b, e);
}
function fade(far: number, falloff: number) {
  if (far >= 1) return 0;
  const from = 1 - THREE.MathUtils.clamp(falloff, 0.001, 1);
  return far <= from ? 1 : 0.5 + 0.5 * Math.cos((Math.PI * (far - from)) / (1 - from));
}

const _p = new THREE.Vector3(), _n = new THREE.Vector3();
/** How much of the zone each vertex is in, and the offset it gets (model units, ready for the shader). */
export function compileZone(char: MeshyCharacter, d: DeformDefinition): { mask: Float32Array; delta: Float32Array } {
  const geo = char.skinned.geometry, pos = geo.attributes.position, nor = geo.attributes.normal, n = pos.count;
  const mask = new Float32Array(n), delta = new Float32Array(n * 3), s = char.scale;
  if (d.deltas) {
    for (const [i, x, y, z] of d.deltas) if (i >= 0 && i < n) (mask[i] = 1), delta.set([x / s, y / s, z / s], i * 3);
    return { mask, delta };
  }
  if (!geo.boundingBox) geo.computeBoundingBox();
  const floor = geo.boundingBox!.min.y;
  const si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight;
  const carried = (names: string[]) => {
    const own = new Set(names.map((b) => char.skinned.skeleton.bones.indexOf(char.bones.get(b)!)));
    return (i: number) => {
      let w = 0;
      for (let k = 0; k < 4; k++) if (own.has(si.getComponent(i, k))) w += sw.getComponent(i, k);
      return w;
    };
  };
  const sides: (1 | -1)[] = d.mirror && Math.abs(d.center[0]) > 1e-3 ? [1, -1] : [1];
  const only = d.bones?.length ? { 1: carried(d.bones), [-1]: carried(d.bones.map((b) => mirrorName(b) ?? b)) } as Record<1 | -1, (i: number) => number> : null;
  for (const side of sides) {
    for (let i = 0; i < n; i++) {
      _p.fromBufferAttribute(pos, i);
      const x = _p.x * s, y = (_p.y - floor) * s, z = _p.z * s;
      const out = far(d, x, y, z, side);
      if (out >= 1) continue;
      const k = fade(out, d.falloff) * (only ? only[side](i) : 1);
      if (k <= 0.001 || k <= mask[i]) continue;
      mask[i] = k;
      const v = d.vector;
      let dx = 0, dy = 0, dz = 0;
      if (d.deltaMode === 'normalInflate') {
        _n.fromBufferAttribute(nor, i).normalize().multiplyScalar(v[0]);
        (dx = _n.x), (dy = _n.y), (dz = _n.z);
      } else if (d.deltaMode === 'scale') {
        (dx = (x - side * d.center[0]) * v[0]), (dy = (y - d.center[1]) * v[1]), (dz = (z - d.center[2]) * v[2]);
      } else {
        const g = d.deltaMode === 'fan' ? out : 1;
        (dx = side * v[0] * g), (dy = v[1] * g), (dz = v[2] * g);
      }
      delta.set([(dx * k) / s, (dy * k) / s, (dz * k) / s], i * 3);
    }
  }
  return { mask, delta };
}

/** Native morph targets of the file itself, by name. */
export const nativeMorphs = (mesh: THREE.Mesh) => (mesh.geometry.userData.kcNative ??= (mesh.geometry.morphAttributes.position ?? []).map((a, i) => a.name || `morph_${i}`)) as string[];

/**
 * Give the body these named targets, next to whatever the file brought along. The geometry is shared by
 * every copy of the body, so each copy asks for its own influences with `adoptMorphs`.
 */
export function installMorphs(char: MeshyCharacter, defs: DeformDefinition[]) {
  const geo = char.skinned.geometry, own = nativeMorphs(char.skinned);
  const natives = (geo.userData.kcNativeAttrs ??= [...(geo.morphAttributes.position ?? [])]) as THREE.BufferAttribute[];
  const relative = (geo.userData.kcRelative ??= geo.morphTargetsRelative || !natives.length) as boolean;
  const names = [...own];
  const attrs: (THREE.BufferAttribute | THREE.InterleavedBufferAttribute)[] = natives.map((a) => {
    if (relative) return a;
    const out = new Float32Array(a.count * 3), p = geo.attributes.position;
    for (let i = 0; i < a.count; i++) out.set([a.getX(i) - p.getX(i), a.getY(i) - p.getY(i), a.getZ(i) - p.getZ(i)], i * 3);
    return new THREE.BufferAttribute(out, 3);
  });
  for (const d of defs) {
    const at = names.indexOf(d.name), attr = new THREE.BufferAttribute(compileZone(char, d).delta, 3);
    attr.name = d.name;
    if (at >= 0) attrs[at] = attr;
    else names.push(d.name), attrs.push(attr);
  }
  // three keeps the targets in a texture made for this geometry: throwing the geometry's buffers away
  // makes it build both again.
  // Pieces lifted out of the body (jaws, wings) have its corners, so they bend by the same offsets.
  for (const g of [geo, ...(char.patches ?? []).map((m) => m.geometry)]) {
    if (g.userData.kcMorphs) g.dispose();
    // Morphed normals of the file would need one entry per target: ours have none.
    delete g.morphAttributes.normal;
    if (attrs.length) g.morphAttributes.position = attrs as THREE.BufferAttribute[];
    else delete g.morphAttributes.position;
    g.morphTargetsRelative = true;
    g.userData.kcMorphs = names;
  }
  adoptMorphs(char);
}
export function adoptMorphs(char: MeshyCharacter) {
  adopt(char.skinned);
  // One set of weights for all of it: what moves the body moves its pieces.
  for (const m of char.patches ?? []) (m.morphTargetInfluences = char.skinned.morphTargetInfluences), (m.morphTargetDictionary = char.skinned.morphTargetDictionary);
}
function adopt(mesh: THREE.Mesh) {
  const names = (mesh.geometry.userData.kcMorphs ?? nativeMorphs(mesh)) as string[];
  if (!names.length) {
    mesh.morphTargetInfluences = undefined;
    mesh.morphTargetDictionary = undefined;
    return;
  }
  if (mesh.morphTargetInfluences?.length === names.length && names.every((n, i) => mesh.morphTargetDictionary?.[n] === i)) return;
  mesh.morphTargetInfluences = names.map(() => 0);
  mesh.morphTargetDictionary = Object.fromEntries(names.map((n, i) => [n, i]));
}
export function setMorph(mesh: THREE.Mesh, name: string, w: number) {
  const i = mesh.morphTargetDictionary?.[name];
  if (i !== undefined && mesh.morphTargetInfluences) mesh.morphTargetInfluences[i] = w;
}
