// Scenery that comes between the lens and a fighter turns to glass, whole object by whole object.
// The solid copy steps aside and a second one draws it: nearly clear face-on, brighter along the
// edges, and without depth, so the sparks and beams behind it still show.
import * as THREE from 'three';

/** Something that must stay in view: where it stands, how tall and how wide it is. */
export interface Subject { at: THREE.Vector3; h: number; r: number }

interface Spot { centre: THREE.Vector3; turn: THREE.Quaternion; half: THREE.Vector3; radius: number; matrix: THREE.Matrix4; fade: number; since: number }
/** A piece of the set the action cameras keep clear of. */
export interface Obstacle {
  /** Is the lens within `margin` of it, or does it stand on the line from there to `to`? */
  blocks(eye: THREE.Vector3, to: THREE.Vector3, margin: number): boolean;
}
interface Pane { solid: THREE.Mesh; glass: THREE.InstancedMesh; fade: THREE.InstancedBufferAttribute; own: string[]; spots: Spot[]; busy: boolean }

/** How much of an object is left, face-on. */
const CLEAR = 0.08;
const IN = 7, OUT = 2.6, HOLD = 0.35;
/** A lens that moves further than this between two frames has been cut, not flown. */
const CUT = 2.5;
const GONE = new THREE.Matrix4().makeScale(0, 0, 0);
/** Points on a subject the lens has to reach: across (half widths) and up (heights). */
const AIM: [number, number][] = [[0, 0.15], [0, 0.5], [0, 0.88], [-0.7, 0.35], [0.7, 0.35], [-0.6, 0.7], [0.6, 0.7]];

function glassOf(from: THREE.Material): THREE.Material {
  const mat = from.clone(), before = from.onBeforeCompile;
  mat.transparent = true;
  mat.depthWrite = false;
  const lit = (mat as THREE.MeshStandardMaterial).isMeshStandardMaterial;
  mat.onBeforeCompile = function (this: THREE.Material, shader, renderer) {
    before.call(this, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'attribute float kcFade; varying float vKcFade;\nvoid main() {\n  vKcFade = kcFade;');
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'varying float vKcFade;\nvoid main() {')
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>
        ${lit ? 'float kcEdge = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 2.5);' : 'float kcEdge = 0.4;'}
        // A lit window is brighter than anything it now stands in front of.
        gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(mix(16.0, 0.6, vKcFade)));
        gl_FragColor.rgb += vec3(0.10, 0.17, 0.22) * kcEdge * vKcFade;
        gl_FragColor.a = mix(1.0, ${CLEAR.toFixed(2)} + 0.3 * kcEdge, vKcFade);`);
  };
  mat.customProgramCacheKey = () => `kc-glass-${lit ? 'lit' : 'flat'}|${before.toString()}`;
  return mat;
}

export class SeeThrough {
  private panes: Pane[] = [];
  private eye = new THREE.Vector3(1e6, 0, 0);
  private rays: { to: THREE.Vector3; end: number }[] = [];

  /** Let this mesh (every instance of it on its own) clear out of the way. It must be in place under its parent. */
  watch(solid: THREE.Mesh) {
    const inst = (solid as THREE.InstancedMesh).isInstancedMesh ? (solid as THREE.InstancedMesh) : null;
    const n = inst?.count ?? 1, from = solid.geometry;
    if (!solid.parent || !n) return;
    if (!from.boundingBox) from.computeBoundingBox();
    const mid = from.boundingBox!.getCenter(new THREE.Vector3()), size = from.boundingBox!.getSize(new THREE.Vector3());
    // The same vertices, with a fade of its own per instance.
    const geo = new THREE.BufferGeometry();
    geo.setIndex(from.index);
    for (const [name, a] of Object.entries(from.attributes)) geo.setAttribute(name, a);
    const own = Object.keys(from.attributes);
    const fade = new THREE.InstancedBufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('kcFade', fade);
    const glass = new THREE.InstancedMesh(geo, glassOf(solid.material as THREE.Material), n);
    glass.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (inst?.instanceColor) glass.instanceColor = inst.instanceColor.clone() as THREE.InstancedBufferAttribute;
    glass.position.copy(solid.position);
    glass.quaternion.copy(solid.quaternion);
    glass.scale.copy(solid.scale);
    glass.frustumCulled = false;
    glass.visible = false;
    glass.renderOrder = 1;
    solid.parent.add(glass);
    const spots = Array.from({ length: n }, (_, i): Spot => {
      const matrix = new THREE.Matrix4(), at = new THREE.Vector3(), turn = new THREE.Quaternion(), k = new THREE.Vector3();
      inst?.getMatrixAt(i, matrix);
      matrix.decompose(at, turn, k);
      const half = size.clone().multiply(k).multiplyScalar(0.5);
      return { centre: mid.clone().applyMatrix4(matrix), turn: turn.invert(), half, radius: half.length(), matrix, fade: 0, since: 9 };
    });
    const pane: Pane = { solid, glass, fade, own, spots, busy: false };
    this.panes.push(pane);
    this.cameraObstacles.push(this.asObstacle(pane));
  }

  /** Stop watching whatever is under `root`, and free the glass. The solid meshes are the caller's. */
  release(root: THREE.Object3D) {
    const under = new Set<THREE.Object3D>();
    root.traverse((o) => under.add(o));
    const gone = new Set<number>();
    this.panes = this.panes.filter((p, i) => {
      if (!under.has(p.solid)) return true;
      gone.add(i);
      p.glass.removeFromParent();
      // The vertices are shared with the solid mesh, which may well go on being drawn.
      p.glass.geometry.setIndex(null);
      for (const name of p.own) p.glass.geometry.deleteAttribute(name);
      p.glass.geometry.dispose();
      (p.glass.material as THREE.Material).dispose();
      p.glass.dispose();
      return false;
    });
    const left = this.cameraObstacles.filter((_, i) => !gone.has(i));
    this.cameraObstacles.splice(0, Infinity, ...left);
  }

  /** Cranes, gantries, light towers, containers, buildings: everything watched, for the cameras to steer by. */
  readonly cameraObstacles: Obstacle[] = [];
  private asObstacle(p: Pane): Obstacle {
    return {
      blocks: (eye, to, margin) => {
        if (!p.solid.parent) return false;
        p.glass.updateWorldMatrix(true, false);
        _inv.copy(p.glass.matrixWorld).invert();
        const m = margin / p.glass.matrixWorld.getMaxScaleOnAxis();
        _from.copy(eye).applyMatrix4(_inv);
        const d = _line.copy(to).applyMatrix4(_inv).sub(_from);
        return p.spots.some((s) => near(s, _from, m) || blocks(s, _from, d, 0.92, m * 0.5));
      },
    };
  }

  /** What is glass right now, for the checks. */
  get state() {
    return this.panes.map((p) => ({ of: p.solid.name || p.solid.geometry.type, n: p.spots.length, glass: p.spots.filter((s) => s.fade > 0).length, most: Math.max(...p.spots.map((s) => s.fade)) })).filter((p) => p.glass);
  }

  off = false;

  update(dt: number, camera: THREE.Camera, subjects: Subject[]) {
    const eye = _eye.setFromMatrixPosition(camera.matrixWorld);
    const cut = eye.distanceTo(this.eye) > CUT;
    this.eye.copy(eye);
    _side.setFromMatrixColumn(camera.matrixWorld, 0);
    let n = 0;
    if (!this.off) for (const s of subjects) for (const [across, up] of AIM) {
      const ray = (this.rays[n++] ??= { to: new THREE.Vector3(), end: 1 });
      ray.to.copy(s.at).addScaledVector(_side, across * s.r);
      ray.to.y += up * s.h;
      // What stands at its feet, or is touching it, is not in front of it.
      ray.end = 1 - Math.min(0.6, s.r / Math.max(0.01, ray.to.distanceTo(eye)));
    }
    for (const p of this.panes) {
      const seen = p.solid.parent;
      if (!seen) continue;
      p.glass.updateWorldMatrix(true, false);
      _inv.copy(p.glass.matrixWorld).invert();
      _from.copy(eye).applyMatrix4(_inv);
      for (let i = 0; i < n; i++) (_to[i] ??= new THREE.Vector3()).copy(this.rays[i].to).applyMatrix4(_inv).sub(_from);
      let moved = false, any = false;
      for (const s of p.spots) {
        s.since += dt;
        for (let i = 0; i < n; i++) if (blocks(s, _from, _to[i], this.rays[i].end)) { s.since = 0; break; }
        const want = s.since < (cut ? 1e-6 : HOLD) ? 1 : 0;
        const next = cut ? want : want > s.fade ? Math.min(1, s.fade + dt * IN) : Math.max(want, s.fade - dt * OUT);
        if (next !== s.fade) moved = true;
        s.fade = next;
        any ||= next > 0;
      }
      if (moved) this.deal(p, any);
    }
  }

  /** Solid instances to the one mesh, glass ones to the other. */
  private deal(p: Pane, any: boolean) {
    const inst = (p.solid as THREE.InstancedMesh).isInstancedMesh ? (p.solid as THREE.InstancedMesh) : null;
    p.spots.forEach((s, i) => {
      inst?.setMatrixAt(i, s.fade > 0 ? GONE : s.matrix);
      p.glass.setMatrixAt(i, s.fade > 0 ? s.matrix : GONE);
      p.fade.setX(i, s.fade);
    });
    if (inst) inst.instanceMatrix.needsUpdate = true;
    else p.solid.visible = !any;
    p.glass.instanceMatrix.needsUpdate = p.fade.needsUpdate = true;
    p.glass.visible = any;
  }
}

const _eye = new THREE.Vector3(), _side = new THREE.Vector3(), _from = new THREE.Vector3(), _inv = new THREE.Matrix4(), _line = new THREE.Vector3();
const _to: THREE.Vector3[] = [], _o = new THREE.Vector3(), _d = new THREE.Vector3();

/** Is the point inside the instance's box, or within `margin` of it? */
function near(s: Spot, at: THREE.Vector3, margin: number) {
  _o.copy(at).sub(s.centre);
  if (_o.lengthSq() > (s.radius + margin) ** 2) return false;
  _o.applyQuaternion(s.turn);
  return Math.abs(_o.x) < s.half.x + margin && Math.abs(_o.y) < s.half.y + margin && Math.abs(_o.z) < s.half.z + margin;
}
/** Does the line from `from` along `d`, up to `end` of its length, pass through the instance's box? */
function blocks(s: Spot, from: THREE.Vector3, d: THREE.Vector3, end: number, margin = 0.05) {
  _o.copy(from).sub(s.centre);
  // Most are nowhere near the line.
  const t = Math.min(end, Math.max(0, -_o.dot(d) / d.lengthSq()));
  if (_d.copy(_o).addScaledVector(d, t).lengthSq() > (s.radius + margin) ** 2) return false;
  _o.applyQuaternion(s.turn);
  _d.copy(d).applyQuaternion(s.turn);
  let first = 0, far = end;
  for (const a of ['x', 'y', 'z'] as const) {
    const h = s.half[a] + margin;
    if (Math.abs(_d[a]) < 1e-6) { if (Math.abs(_o[a]) > h) return false; continue; }
    const p = (-h - _o[a]) / _d[a], q = (h - _o[a]) / _d[a];
    first = Math.max(first, Math.min(p, q));
    far = Math.min(far, Math.max(p, q));
    if (first > far) return false;
  }
  return true;
}
