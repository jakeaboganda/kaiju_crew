// Everything that tells the eye how big the fighters are. One unit is 8 metres, so the 10-unit Titan
// stands 80 m tall, a shipping container is 1.5 long, a street lamp 1.1 high and a car 0.56.
// All of it is instanced: boxes, and one sculpted model each for the towers, warehouses and cranes.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { loadOptional } from './assets/optional';
import { SeeThrough } from './seethrough';

type V3 = [number, number, number];
interface Box { s: V3; at: V3; c?: number; /** unlit, bright */ glow?: boolean }

/** Repeatable "random": the dockyard looks the same every night. */
function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

function merged(boxes: Box[]): THREE.BufferGeometry | null {
  if (!boxes.length) return null;
  const c = new THREE.Color();
  return mergeGeometries(boxes.map((b) => {
    const g = new THREE.BoxGeometry(...b.s).translate(...b.at);
    g.deleteAttribute('uv');
    c.set(b.c ?? 0xffffff);
    const n = g.getAttribute('position').count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  }));
}

interface Spot { x: number; y?: number; z: number; yaw?: number; k?: number | V3; tint?: number }

/** Lit body and unlit lamps of one kind of prop, drawn once per spot. */
function scatter(boxes: Box[], spots: Spot[], rough = 0.8, glowGain = 1): THREE.InstancedMesh[] {
  if (!spots.length) return [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
  const out: THREE.InstancedMesh[] = [];
  for (const glow of [false, true]) {
    const geo = merged(boxes.filter((b) => !!b.glow === glow));
    if (!geo) continue;
    const mat = glow
      ? new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color().setScalar(glowGain) })
      : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: rough, metalness: 0.1 });
    const mesh = new THREE.InstancedMesh(geo, mat, spots.length);
    spots.forEach((o, i) => {
      const k = o.k ?? 1;
      if (typeof k === 'number') s.setScalar(k);
      else s.set(...k);
      mesh.setMatrixAt(i, m.compose(p.set(o.x, o.y ?? 0, o.z), q.setFromAxisAngle(up, o.yaw ?? 0), s));
      if (!glow && o.tint !== undefined) mesh.setColorAt(i, c.set(o.tint));
    });
    mesh.computeBoundingSphere();
    out.push(mesh);
  }
  return out;
}

/** Soft round light sprites: lamps and strobes seen through rain. */
class Lights {
  readonly points: THREE.Points;
  private u = { uTime: { value: 0 }, uScale: { value: 900 } };
  constructor(list: { at: V3; c: number; size: number; /** blinks per second (0 = steady) */ blink?: number; phase?: number }[]) {
    const g = new THREE.BufferGeometry();
    const c = new THREE.Color();
    g.setAttribute('position', new THREE.Float32BufferAttribute(list.flatMap((l) => l.at), 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(list.flatMap((l) => c.set(l.c).toArray()), 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(list.flatMap((l) => [l.size, l.blink ?? 0, l.phase ?? 0]), 3));
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: /* glsl */ `attribute vec3 aInfo; attribute vec3 color; uniform float uTime; uniform float uScale; varying vec3 vC; varying float vA;
        void main() {
          vC = color;
          // A strobe is a short flash, not a sine.
          vA = aInfo.y > 0.0 ? smoothstep(0.2, 0.0, fract(uTime * aInfo.y + aInfo.z)) : 1.0;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vA *= exp(-mv.z * mv.z * 0.00022);
          gl_PointSize = min(90.0, aInfo.x * uScale / max(1.0, -mv.z));
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `varying vec3 vC; varying float vA;
        void main() { float d = length(gl_PointCoord - 0.5) * 2.0; float a = pow(max(0.0, 1.0 - d), 2.6); gl_FragColor = vec4(vC * a * vA, 1.0); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
  }
  update(time: number, scale: number) {
    this.u.uTime.value = time;
    this.u.uScale.value = scale;
  }
}

const AMBER = 0xffb452, COOL = 0xcfe2ff, RED = 0xff3320, WHITE = 0xffffff;

const CONTAINER: Box[] = [
  { s: [1.5, 0.32, 0.3], at: [0, 0.16, 0] },
  // Corner posts and door bars, so a stack reads as separate boxes.
  ...[-0.74, 0.74].map((x): Box => ({ s: [0.03, 0.33, 0.315], at: [x, 0.16, 0], c: 0x6b6b6b })),
  ...[-0.5, -0.25, 0, 0.25, 0.5].map((x): Box => ({ s: [0.02, 0.28, 0.312], at: [x, 0.16, 0], c: 0xa8a8a8 })),
];
const FLOODLIGHT: Box[] = [
  { s: [0.06, 3, 0.06], at: [0, 1.5, 0], c: 0x3a4048 }, { s: [0.7, 0.05, 0.08], at: [0, 3, 0], c: 0x3a4048 },
  ...[-0.26, 0, 0.26].map((x): Box => ({ s: [0.17, 0.1, 0.06], at: [x, 3.07, 0.05], c: AMBER, glow: true })),
];
const BOLLARD: Box[] = [{ s: [0.09, 0.1, 0.09], at: [0, 0.05, 0], c: 0x4a4f57 }, { s: [0.13, 0.03, 0.13], at: [0, 0.11, 0], c: 0xc79a2a }];
/** Ship-to-shore crane, 80 m to the top of the frame. */
const CRANE: Box[] = [
  ...[-1.6, 1.6].flatMap((x) => [-1.4, 1.4].map((z): Box => ({ s: [0.22, 6.4, 0.22], at: [x, 3.2, z], c: 0x46505c }))),
  ...[2, 6.2].flatMap((y): Box[] => [{ s: [3.4, 0.2, 0.16], at: [0, y, 1.4], c: 0x46505c }, { s: [3.4, 0.2, 0.16], at: [0, y, -1.4], c: 0x46505c }, { s: [0.16, 0.2, 3], at: [1.6, y, 0], c: 0x46505c }, { s: [0.16, 0.2, 3], at: [-1.6, y, 0], c: 0x46505c }]),
  { s: [0.5, 0.3, 14], at: [0, 6.6, 2.5], c: 0x55606d }, { s: [1.2, 0.8, 1.6], at: [0, 7.1, -2.6], c: 0x3a424c },
  { s: [0.2, 3.2, 0.2], at: [0, 8.2, 1.2], c: 0x46505c }, { s: [0.4, 0.4, 0.5], at: [0, 6.2, 4.6], c: 0x2e353e },
  ...[-3, 0.5, 4, 8].map((z): Box => ({ s: [0.12, 0.08, 0.12], at: [0, 6.4, z], c: AMBER, glow: true })),
];
const STREETLAMP: Box[] = [
  { s: [0.035, 1.1, 0.035], at: [0, 0.55, 0], c: 0x3c434d }, { s: [0.3, 0.025, 0.03], at: [0.14, 1.1, 0], c: 0x3c434d }, { s: [0.13, 0.035, 0.06], at: [0.27, 1.08, 0], c: COOL, glow: true },
];
const SIGNAL: Box[] = [
  { s: [0.04, 0.75, 0.04], at: [0, 0.37, 0], c: 0x33393f }, { s: [0.7, 0.03, 0.03], at: [0.34, 0.75, 0], c: 0x33393f }, { s: [0.07, 0.19, 0.06], at: [0.62, 0.68, 0], c: 0x15181c },
  { s: [0.045, 0.045, 0.075], at: [0.62, 0.74, 0], c: RED, glow: true },
];
const CAR: Box[] = [
  { s: [0.56, 0.08, 0.23], at: [0, 0.075, 0] }, { s: [0.3, 0.075, 0.2], at: [-0.03, 0.15, 0], c: 0x22282f },
  ...[-0.17, 0.17].map((x): Box => ({ s: [0.09, 0.07, 0.245], at: [x, 0.04, 0], c: 0x101215 })),
  ...[-0.075, 0.075].flatMap((z): Box[] => [{ s: [0.02, 0.03, 0.05], at: [0.285, 0.085, z], c: 0xfff0cf, glow: true }, { s: [0.02, 0.03, 0.05], at: [-0.285, 0.085, z], c: RED, glow: true }]),
];
const BEACON: Box[] = [{ s: [0.07, 0.6, 0.07], at: [0, 0.3, 0], c: 0x4a4644 }, { s: [0.22, 0.06, 0.22], at: [0, 0.03, 0], c: 0xb8862a }, { s: [0.09, 0.09, 0.09], at: [0, 0.64, 0], c: RED, glow: true }];
const HELI: Box[] = [
  { s: [0.95, 0.34, 0.34], at: [0.1, 0, 0], c: 0x2a3036 }, { s: [0.35, 0.24, 0.3], at: [0.62, -0.03, 0], c: 0x161b20 }, { s: [1.1, 0.1, 0.09], at: [-0.85, 0.08, 0], c: 0x2a3036 },
  { s: [0.2, 0.4, 0.04], at: [-1.35, 0.22, 0], c: 0x2a3036 }, { s: [0.5, 0.1, 0.85], at: [0.05, -0.1, 0], c: 0x22282d }, { s: [0.12, 0.14, 0.12], at: [0.08, 0.23, 0], c: 0x1a1e22 },
];

interface Block { x: number; z: number; w: number; d: number; h: number }
/** A building face with some of its windows lit: 12 floors to a repeat. */
function facadeTexture(rand: () => number, warm: boolean) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const on = rand();
    if (on > 0.34) continue;
    const l = 30 + 50 * rand();
    g.fillStyle = warm || on < 0.1 ? `hsl(${34 + 10 * rand()} 80% ${l}%)` : `hsl(${205 + 15 * rand()} 45% ${l}%)`;
    g.fillRect(x * 16 + 3, y * 16 + 4, 10, 8);
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/** A block of lit buildings, 8 m floors to the texture so windows stay window-sized. */
function buildings(list: { x: number; z: number; w: number; d: number; h: number }[], rand: () => number, warm: boolean) {
  const geos = list.map((b) => {
    const g = new THREE.BoxGeometry(b.w, b.h, b.d).translate(b.x, b.h / 2, b.z);
    const uv = g.getAttribute('uv') as THREE.BufferAttribute;
    const n = g.getAttribute('normal');
    const o = Math.floor(rand() * 16) / 16;
    for (let i = 0; i < uv.count; i++) {
      // A repeat is 16 windows of 0.5 units; roofs stay dark.
      const roof = Math.abs(n.getY(i)) > 0.5;
      const span = Math.abs(n.getX(i)) > 0.5 ? b.d : b.w;
      uv.setXY(i, roof ? 0 : (uv.getX(i) * Math.round(span / 0.5)) / 16 + o, roof ? 0 : (uv.getY(i) * Math.round(b.h / 0.5)) / 16 + o);
    }
    return g;
  });
  const mesh = new THREE.Mesh(mergeGeometries(geos), new THREE.MeshStandardMaterial({ color: 0x2a3140, roughness: 0.85, emissive: 0xffffff, emissiveMap: facadeTexture(rand, warm), emissiveIntensity: 0.8 }));
  return mesh;
}

/** Sculpted props: base on the ground, centred, one unit high; `w` and `d` are the footprint at that height. */
interface Sculpted { geo: THREE.BufferGeometry; mat: THREE.MeshStandardMaterial; w: number; d: number }
const GLASS = 'props/city_tower_glass.glb', CONCRETE = 'props/city_tower_concrete.glb', WAREHOUSE = 'props/city_warehouse.glb', GANTRY = 'meshy/harbor_gantry_crane.glb';
/** Loaded once and kept: the same four models dress every arena. */
const sculpted = new Map<string, Promise<Sculpted | null>>();
function sculpt(file: string): Promise<Sculpted | null> {
  let p = sculpted.get(file);
  if (!p) sculpted.set(file, (p = loadOptional(file).then((scene) => {
    let mesh: THREE.Mesh | undefined;
    scene?.updateMatrixWorld(true);
    scene?.traverse((o) => { if ((o as THREE.Mesh).isMesh) mesh ??= o as THREE.Mesh; });
    if (!mesh) return null;
    const geo = mesh.geometry.applyMatrix4(mesh.matrixWorld);
    geo.computeBoundingBox();
    const b = geo.boundingBox!, k = 1 / (b.max.y - b.min.y);
    geo.translate(-(b.min.x + b.max.x) / 2, -b.min.y, -(b.min.z + b.max.z) / 2).scale(k, k, k);
    const mat = mesh.material as THREE.MeshStandardMaterial;
    mat.metalness = Math.min(mat.metalness, 0.2);
    mat.side = THREE.FrontSide;
    if (file === WAREHOUSE) mat.onBeforeCompile = (s) => {
      // The windows painted as lit are lit.
      s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          vec3 kcP = sqrt(clamp(texture2D(map, vMapUv).rgb, 0.0, 1.0));
          totalEmissiveRadiance += vec3(1.0, 0.72, 0.38) * smoothstep(0.62, 0.86, kcP.r) * smoothstep(0.14, 0.3, kcP.r - kcP.b) * 1.5;`);
    };
    else if (file !== GANTRY) mat.onBeforeCompile = (s) => {
      // Painted windows blur away at this distance: rooms four metres wide, some of them with the light on.
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 kcRoom; varying vec3 kcFace; varying float kcSeed;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          kcRoom = position * vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
          kcFace = normal; kcSeed = fract(instanceMatrix[3].x * 0.713 + instanceMatrix[3].z * 0.291) * 97.0;`);
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 kcRoom; varying vec3 kcFace; varying float kcSeed;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          vec2 kcAt = vec2(abs(kcFace.x) > abs(kcFace.z) ? kcRoom.z : kcRoom.x, kcRoom.y) / 0.5, kcCell = floor(kcAt), kcIn = fract(kcAt);
          float kcH = fract(sin(dot(kcCell + kcSeed, vec2(12.9898, 78.233))) * 43758.5453);
          float kcOn = step(0.8, kcH) * step(abs(kcFace.y), 0.4) * step(0.22, kcIn.x) * step(kcIn.x, 0.78) * step(0.28, kcIn.y) * step(kcIn.y, 0.72);
          totalEmissiveRadiance += mix(vec3(1.0, 0.7, 0.36), vec3(0.62, 0.8, 1.0), step(0.94, kcH)) * kcOn * (0.35 + 3.0 * fract(kcH * 57.0)) * 0.5;`);
    };
    return { geo, mat, w: (b.max.x - b.min.x) * k, d: (b.max.z - b.min.z) * k };
  })));
  return p;
}

/** Knee-high sea mist, rain spray or ash, drifting between the two fighters. */
class DriftMist {
  readonly group = new THREE.Group();
  private u = { uTime: { value: 0 }, uColor: { value: new THREE.Color() }, uGain: { value: 0 } };
  private sheets: { mesh: THREE.Mesh; depth: number }[] = [];

  constructor() {
    const geo = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
    // Metres behind (+) or in front of (-) the midpoint between the fighters, seen from the lens.
    for (const [i, [depth, height, gain]] of ([[-6.5, 1.5, 0.4], [0.5, 3, 0.75], [4, 3.6, 0.8], [13, 6, 1]] as V3[]).entries()) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { ...this.u, uK: { value: new THREE.Vector3(i * 7.3, gain, 0.05 + 0.02 * i) } },
        vertexShader: /* glsl */ `varying vec2 vUv; varying vec2 vP; void main() { vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vP = vec2(uv.x * 80.0, w.y); gl_Position = projectionMatrix * viewMatrix * w; }`,
        fragmentShader: /* glsl */ `varying vec2 vUv; varying vec2 vP; uniform float uTime; uniform vec3 uColor; uniform float uGain; uniform vec3 uK;
          float h(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
          float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
          void main() {
            vec2 p = vP * vec2(0.16, 0.5) + vec2(uTime * uK.z * 3.0 + uK.x, -uTime * 0.03);
            float c = n(p) * 0.55 + n(p * 2.3 + 4.0) * 0.3 + n(p * 5.1) * 0.15;
            float y = vUv.y;
            // Billows over a dense foot, gone by the top edge.
            float a = smoothstep(0.0, 0.03, y) * smoothstep(1.0, 0.1, y + (0.5 - c) * 0.7) * smoothstep(0.18, 0.75, c);
            a *= smoothstep(0.0, 0.15, vUv.x) * smoothstep(1.0, 0.85, vUv.x);
            gl_FragColor = vec4(uColor, a * uK.y * uGain);
          }`,
        transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.scale.set(80, height, 1);
      mesh.frustumCulled = false;
      mesh.renderOrder = 4;
      this.group.add(mesh);
      this.sheets.push({ mesh, depth });
    }
  }
  set(color: THREE.ColorRepresentation, gain: number) {
    this.u.uColor.value.set(color);
    this.u.uGain.value = gain;
  }
  get gain() {
    return this.u.uGain;
  }
  update(time: number, camera: THREE.Camera, mid: THREE.Vector3) {
    this.u.uTime.value = time;
    const dx = mid.x - camera.position.x, dz = mid.z - camera.position.z;
    const d = Math.hypot(dx, dz) || 1;
    for (const { mesh, depth } of this.sheets) {
      mesh.position.set(mid.x + (dx / d) * depth, 0, mid.z + (dz / d) * depth);
      mesh.rotation.y = Math.atan2(-dx, -dz);
    }
  }
}

const MIST: Record<string, [number, number]> = { harbor: [0x9db4c6, 0.34], downtown: [0x8d9cba, 0.3], caldera: [0x7d6560, 0.36] };

/**
 * Sets are laid out with their backdrop towards -Z and then turned to stand behind the Kaiju (`TURN`), so
 * `z` below runs from the far skyline (-) past the creature (0) and the squad to the lens (+), and `x`
 * across the picture. The ground they fight over stays clear: a wedge opening away from the lens.
 */
export const TURN = -Math.PI / 2;
const LANE = 7;
const inLane = (x: number, z: number) => z > -7.5 && Math.abs(x) < LANE + Math.max(0, 4 - z) * 0.35;

export class Scenery {
  readonly group = new THREE.Group();
  private set?: { root: THREE.Group; lights: Lights | null; helis: { body: THREE.Object3D; rotor: THREE.Mesh; at: V3; phase: number; lights: Lights }[] };
  /** The set itself. It belongs on whatever carries the arena's ground; the mist (`group`) faces the lens. */
  readonly turned = new THREE.Group();
  private kind = '';
  private mist = new DriftMist();
  private time = 0;
  private bump = 0;

  constructor(private glass: SeeThrough) {
    this.turned.rotation.y = TURN;
    this.group.add(this.mist.group);
    this.group.visible = false;
  }

  /** Dress the arena (`arenas/coastal_harbor`…); anything else clears the stage. */
  dress(asset: string, sirens = false) {
    const kind = asset.includes('harbor') ? 'harbor' : asset.includes('downtown') ? 'downtown' : asset.includes('caldera') ? 'caldera' : '';
    const key = kind + (sirens ? '!' : '');
    if (key === this.kind) return;
    this.kind = key;
    if (this.set) {
      this.glass.release(this.set.root);
      this.turned.remove(this.set.root);
      this.set.root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.geometry) return;
        if (m.userData.shared) return void (m as THREE.InstancedMesh).dispose();
        m.geometry.dispose();
        const mat = m.material as THREE.MeshStandardMaterial;
        mat.emissiveMap?.dispose();
        mat.dispose();
        (o as THREE.InstancedMesh).isInstancedMesh && (o as THREE.InstancedMesh).dispose();
      });
      this.set = undefined;
    }
    this.group.visible = kind !== '';
    if (!kind) return;
    this.set = { root: new THREE.Group(), lights: null, helis: [] };
    this.mist.set(...MIST[kind]);
    if (kind === 'harbor') this.harbor();
    else if (kind === 'downtown') this.downtown();
    else this.caldera();
    if (sirens) {
      // Red floodlights and sirens round the whole yard, out of step with each other.
      const alarm = new Lights(Array.from({ length: 22 }, (_, i) => {
        const a = (i / 22) * Math.PI * 2, d = 17 + (i % 3) * 5;
        return { at: [Math.cos(a) * d, 1.6 + (i % 4) * 1.5, Math.sin(a) * d] as V3, c: RED, size: i % 2 ? 3.4 : 2.2, blink: i % 2 ? 0.8 : 1.7, phase: (i * 0.37) % 1 };
      }));
      this.alarm = alarm;
      this.add(alarm.points);
    } else this.alarm = null;
    this.turned.add(this.set.root);
  }
  private alarm: Lights | null = null;

  private add(...m: THREE.Object3D[]) {
    if (!m.length) return;
    this.set!.root.add(...m);
    for (const o of m) if ((o as THREE.InstancedMesh).isInstancedMesh) this.glass.watch(o as THREE.InstancedMesh);
  }
  /** Put a sculpted model on every spot as soon as it is in; `standin` holds the place until then, and for good without it. */
  private sculpted(file: string, spots: (m: Sculpted) => Spot[], standin: THREE.Object3D[]) {
    const set = this.set!;
    this.add(...standin);
    void sculpt(file).then((m) => {
      if (!m || this.set !== set) return;
      const list = spots(m), mesh = new THREE.InstancedMesh(m.geo, m.mat, list.length);
      const at = new THREE.Object3D(), c = new THREE.Color();
      list.forEach((o, i) => {
        at.position.set(o.x, o.y ?? 0, o.z);
        at.rotation.y = o.yaw ?? 0;
        const k = o.k ?? 1;
        if (typeof k === 'number') at.scale.setScalar(k);
        else at.scale.set(...k);
        at.updateMatrix();
        mesh.setMatrixAt(i, at.matrix);
        mesh.setColorAt(i, c.set(o.tint ?? 0xffffff));
      });
      mesh.computeBoundingSphere();
      mesh.userData.shared = true;
      for (const s of standin) {
        this.glass.release(s);
        s.removeFromParent();
        (s as THREE.Mesh).geometry.dispose();
        const mat = (s as THREE.Mesh).material as THREE.MeshStandardMaterial;
        mat.emissiveMap?.dispose();
        mat.dispose();
        if ((s as THREE.InstancedMesh).isInstancedMesh) (s as THREE.InstancedMesh).dispose();
      }
      mesh.name = file;
      set.root.add(mesh);
      this.glass.watch(mesh);
    });
  }
  /** Towers: glass for the tall ones, concrete for the rest; plain blocks for whatever is too squat for either. */
  private towers(list: Block[], r: () => number, warm: boolean) {
    const tall = list.filter((b) => b.h > 1.3 * b.w), squat = list.filter((b) => b.h <= 1.3 * b.w);
    if (squat.length) this.add(buildings(squat, r, warm));
    const shade = [0xffffff, 0xc4ccd8, 0xd8cfc4, 0x9aa6b8];
    for (const [file, some] of [[GLASS, tall.filter((b) => b.h > 11)], [CONCRETE, tall.filter((b) => b.h <= 11)]] as const) {
      if (!some.length) continue;
      this.sculpted(file, (m) => some.map((b, i) => {
        // As wide as its plot, but never squeezed or stretched out of shape.
        const fit = THREE.MathUtils.clamp(b.w / (m.w * b.h), 0.75, 1.5);
        return { x: b.x, z: b.z, yaw: (i % 4) * (Math.PI / 2), k: [b.h * fit, b.h, b.h * fit], tint: shade[(i * 7) % 4] };
      }), [buildings([...some], r, warm)]);
    }
  }
  private lit(list: ConstructorParameters<typeof Lights>[0]) {
    this.set!.lights = new Lights(list);
    this.add(this.set!.lights.points);
  }

  private harbor() {
    const r = rng(11);
    const paint = [0x7a2f22, 0x1f5560, 0x8a5a1e, 0x34465c, 0x6e6a62, 0x3d5a34];
    const boxes: Spot[] = [];
    // Warehouses: 60 m long, 22 m to the ridge.
    const sheds: Spot[] = [[-12, -9.6], [11.5, -10], [21, -9.4], [-26, -7], [31, -6]].map(([x, z], i) => ({ x, z, yaw: [0.03, -0.05, 0, 0.06, 0][i], k: 2.8, tint: [0xffffff, 0xd9c8b8, 0xbfc9d4][i % 3] }));
    // Yards: rows of stacks, thinning out towards the fight.
    const yard = (x0: number, x1: number, z0: number, z1: number, most: number) => {
      for (let z = z0; z < z1; z += 0.36) {
        if (Math.floor((z - z0) / 0.36) % 7 === 6) continue; // lanes for the straddle carriers
        for (let x = x0; x < x1; x += 1.62) {
          if (inLane(x, z) || r() < 0.3) continue;
          const n = 1 + Math.floor(r() * most);
          for (let k = 0; k < n; k++) boxes.push({ x: x + r() * 0.04, y: k * 0.33, z, tint: paint[Math.floor(r() * paint.length)] });
        }
      }
    };
    yard(-16, -4, -11, -4.6, 3);
    yard(1, 24, -13, -5, 4);
    yard(20, 36, -3, 5, 5);
    yard(-34, -20, -12, 0, 4);
    yard(-20, -11, 3.5, 7, 2);
    yard(12, 20, 2.5, 7, 2);
    // Strays knocked about by the fight.
    for (let i = 0; i < 26; i++) {
      const x = -18 + r() * 36, z = -LANE - r() * 3.5;
      if (inLane(x, z)) continue;
      boxes.push({ x, z, yaw: r() * 3.1, tint: paint[Math.floor(r() * paint.length)] });
    }
    this.add(...scatter(CONTAINER, boxes.filter((b) => !sheds.some((s) => Math.abs(b.x - s.x) < 4.6 && Math.abs(b.z - s.z) < 2.6)), 0.6));
    const poles: Spot[] = [];
    for (let x = -30; x <= 34; x += 6.4) for (const z of [-10.5, -4.2, 6.2]) if (Math.abs(x + 0.5) > (z > 0 ? 12 : 8)) poles.push({ x: x + r(), z: z + r() * 0.5, yaw: z > 0 ? Math.PI : 0 });
    this.add(...scatter(FLOODLIGHT, poles, 0.7, 1.5));
    const bollards: Spot[] = [];
    for (let x = -40; x <= 40; x += 1.3) bollards.push({ x, z: -12.7 });
    this.add(...scatter(BOLLARD, bollards));
    const cranes: Spot[] = [[-31, -11], [-15, -11.4], [14, -11.2], [27, -11], [40, -9]].map(([x, z], i) => ({ x, z, yaw: [0.2, -0.1, 0.05, -0.35, -0.9][i], k: 1.25 }));
    this.sculpted(GANTRY, () => cranes.map((c) => ({ ...c, yaw: c.yaw! + Math.PI / 2, k: 11.5 })), scatter(CRANE, cranes, 0.7, 1.3));
    this.sculpted(WAREHOUSE, () => sheds, []);
    // The city across the bay: lit towers a kilometre off.
    const city: { x: number; z: number; w: number; d: number; h: number }[] = [];
    for (let x = -80; x < 84; x += 4 + r() * 3) city.push({ x, z: -46 - r() * 16, w: 2.5 + r() * 3, d: 3, h: 5 + r() * r() * 24 });
    this.towers(city, r, true);
    this.lit([
      ...poles.map((p) => ({ at: [p.x, 3.07, p.z + 0.05] as V3, c: 0xb87428, size: 0.85 })),
      ...cranes.map((c, i) => ({ at: [c.x, 12.4, c.z] as V3, c: RED, size: 0.8, blink: 0.55, phase: i * 0.37 })),
    ]);
  }

  private downtown() {
    const r = rng(23);
    const lamps: Spot[] = [], cars: Spot[] = [];
    // Two avenues run along the duel, one crosses it.
    for (let x = -36; x <= 40; x += 2.4) for (const z of [-7.6, -4.6, 5, 8]) lamps.push({ x, z, yaw: z === -7.6 || z === 5 ? -Math.PI / 2 : Math.PI / 2 });
    for (let z = -40; z <= -10; z += 2.4) for (const x of [-1.8, 1.8]) lamps.push({ x, z, yaw: x < 0 ? 0 : Math.PI });
    // Nothing stands between the lens and the squad, or in among their feet.
    const clear = (s: Spot) => !(s.z > 2 && Math.abs(s.x) < 11);
    const tint = [0x39424f, 0x6d747e, 0x5c1f1c, 0x1f3a52, 0x9a9890, 0x7d6322];
    for (let i = 0; i < 190; i++) {
      const row = Math.floor(r() * 6);
      const z = [-6.9, -6.4, -5.7, -5.2, 5.6, 6.2][row];
      // Abandoned in the evacuation: mostly in lane, a few slewed across it.
      cars.push({ x: -36 + r() * 76, z: z + (r() - 0.5) * 0.12, yaw: (row % 2 ? 0 : Math.PI) + (r() < 0.2 ? (r() - 0.5) * 1.6 : (r() - 0.5) * 0.06), tint: tint[Math.floor(r() * tint.length)] });
    }
    for (let i = 0; i < 26; i++) cars.push({ x: r() < 0.5 ? -0.5 : 0.5, z: -10 - r() * 28, yaw: Math.PI / 2, tint: tint[Math.floor(r() * tint.length)] });
    this.add(...scatter(STREETLAMP, lamps.filter(clear), 0.8, 1.5), ...scatter(CAR, cars.filter(clear), 0.45, 1.3));
    const signals: Spot[] = [[-2.4, -7.9, 0], [2.4, -4.3, Math.PI], [-2.4, 4.6, 0], [2.4, 8.3, Math.PI], [15, -7.9, 0], [15, 8.3, Math.PI], [-17, -4.3, Math.PI], [-17, 4.6, 0]].map(([x, z, yaw]) => ({ x, z, yaw })).filter(clear);
    this.add(...scatter(SIGNAL, signals, 0.8, 1.4));
    const list: { x: number; z: number; w: number; d: number; h: number }[] = [];
    for (let row = 0; row < 3; row++) {
      for (let x = -40; x < 46; ) {
        const w = 2 + Math.round(r() * 4) * 0.5;
        const cx = x + w / 2;
        x += w + 0.25 + (r() < 0.15 ? 1.2 : 0);
        if (Math.abs(cx) < 2.3 + w / 2) continue; // the cross street
        list.push({ x: cx, z: -10.4 - row * 4.4 - r() * 0.6, w, d: 2.5 + Math.round(r() * 2) * 0.5, h: 1.5 + Math.round((1.5 + row * 2.2) * r() * 4) * 0.5 });
      }
    }
    for (let z = -8; z < 10; z += 3.4) list.push({ x: 33 + r() * 2, z, w: 3, d: 3, h: 3 + Math.round(r() * 12) * 0.5 });
    // High-rises behind them, up to twice the Titan's height, thinning into the haze.
    for (let x = -60; x < 66; x += 5 + r() * 4) if (Math.abs(x) > 4) list.push({ x, z: -30 - r() * 22, w: 3 + r() * 2.5, d: 4, h: 8 + r() * 15 });
    this.towers(list, r, false);
    this.lit([
      ...lamps.filter(clear).map((l) => ({ at: [l.x + Math.cos(l.yaw!) * 0.27, 1.07, l.z - Math.sin(l.yaw!) * 0.27] as V3, c: 0x51647f, size: 0.42 })),
      ...signals.map((s) => ({ at: [s.x + Math.cos(s.yaw!) * 0.62, 0.74, s.z] as V3, c: RED, size: 0.3, blink: 0.5 })),
    ]);
  }

  private caldera() {
    const r = rng(37);
    const spires: Spot[] = [];
    for (let i = 0; i < 520; i++) {
      const a = r() * Math.PI * 2, d = 5 + Math.sqrt(r()) * 34;
      const x = Math.cos(a) * d, z = Math.sin(a) * d * 0.8;
      if (inLane(x, z)) continue;
      const k = 0.18 + r() * r() * (z < -9 ? 2.2 : 0.75);
      spires.push({ x, z, yaw: r() * 6, k: [k * (0.35 + 0.3 * r()), k * (0.8 + r()), k * (0.35 + 0.3 * r())], tint: [0x2c2526, 0x3a2f2e, 0x231d20][i % 3] });
    }
    const cone = new THREE.ConeGeometry(0.5, 1.4, 5, 1).translate(0, 0.65, 0);
    const mesh = scatter([{ s: [1, 1, 1], at: [0, 0, 0] }], spires, 0.95)[0];
    mesh.geometry.dispose();
    const flat = cone.toNonIndexed();
    flat.computeVertexNormals();
    flat.setAttribute('color', new THREE.Float32BufferAttribute(new Array(flat.getAttribute('position').count * 3).fill(1), 3));
    mesh.geometry = flat;
    mesh.computeBoundingSphere();
    mesh.name = 'spires';
    this.add(mesh);
    const beacons: Spot[] = [];
    for (let i = 0; i < 40; i++) beacons.push({ x: -34 + i * 1.8, z: i % 2 ? -4.4 : 6.2 });
    this.add(...scatter(BEACON, beacons, 0.8, 1.4));
    this.lit(beacons.map((b, i) => ({ at: [b.x, 0.64, b.z] as V3, c: 0xff3a1c, size: 0.5, blink: 0.5, phase: i * 0.05 })));
    for (const [i, at] of ([[-3, 9.4, -13], [6.5, 12.6, -20], [22, 10.4, -11]] as V3[]).entries()) {
      const body = new THREE.Group();
      body.add(...scatter(HELI, [{ x: 0, z: 0 }], 0.6));
      const rotor = new THREE.Mesh(new THREE.CircleGeometry(1.05, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x9aa4ad, transparent: true, opacity: 0.13, depthWrite: false, side: THREE.DoubleSide }));
      const blades = new THREE.Mesh(mergeGeometries([new THREE.BoxGeometry(2.1, 0.015, 0.07), new THREE.BoxGeometry(0.07, 0.015, 2.1)]), new THREE.MeshBasicMaterial({ color: 0x1a1e22 }));
      rotor.position.y = 0.32;
      rotor.add(blades);
      const lights = new Lights([{ at: [-1.35, 0.45, 0], c: RED, size: 1, blink: 0.9, phase: i * 0.3 }, { at: [0.1, -0.22, 0], c: WHITE, size: 1.3, blink: 1.1, phase: 0.5 + i * 0.21 }]);
      body.add(rotor, lights.points);
      body.rotation.y = [0.5, 2.7, 2.2][i];
      this.add(body);
      this.set!.helis.push({ body, rotor, at, phase: i * 2.1, lights });
    }
  }

  /** A giant's foot came down: the lamps and the mist jump. */
  thud(power: number) {
    this.bump = Math.min(1, this.bump + power);
  }

  update(dt: number, camera: THREE.PerspectiveCamera, mid: THREE.Vector3, heightPx: number, dim: number) {
    if (!this.group.visible || !this.set) return;
    this.time += dt;
    const scale = heightPx / (2 * Math.tan((camera.fov * Math.PI) / 360));
    this.bump = Math.max(0, this.bump - dt * 3);
    this.alarm?.update(this.time, scale);
    this.set.lights?.update(this.time, scale * (1 - 0.35 * this.bump * Math.random()));
    this.mist.gain.value = MIST[this.kind.replace('!', '')][1] * (1 - 0.5 * dim);
    this.mist.update(this.time, camera, mid);
    for (const h of this.set.helis) {
      const t = this.time * 0.35 + h.phase;
      h.body.position.set(h.at[0] + Math.sin(t) * 0.7, h.at[1] + Math.sin(t * 1.7) * 0.25, h.at[2] + Math.cos(t * 0.8) * 0.5);
      h.body.rotation.z = Math.cos(t) * 0.06;
      h.rotor.rotation.y = this.time * 23;
      h.lights.update(this.time, scale);
    }
  }
}
