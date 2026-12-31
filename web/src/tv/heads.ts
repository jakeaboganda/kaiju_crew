// The pilots' helmets as solid things. One model per station, shared by the lobby cards and by the cut-ins
// of the battle, with a visor that can be lit: the shader finds the painted visor in the texture (by place
// and by colour) and pours light into it, so it is the helmet's own eyes that flare, not a glow in front.
import * as THREE from 'three';
import { livery, type Livery } from '../shared/liveries';
import { COAT_METAL, COAT_PARS, COAT_ROUGH, coatGlsl, dress, makeCoat, type Coat } from './coat';
import { loadOptional } from './assets/optional';

const DEG = Math.PI / 180;

interface Eyes {
  /** GLSL, 0..1: is this bit of paint visor? `p`: head space, about -1..1 facing +z. `c`: its colour, sRGB. */
  mask: string;
  /** Where the flares sit. */
  at: [number, number, number][];
  /** Width and height of the streak. */
  streak: [number, number];
  color: number;
  /** Light per unit of `glow`: a whole dome needs far less than a slit before it burns out to white. */
  gain: number;
  /** A scanner bar runs across it. */
  sweep?: boolean;
  /** A gunsight lights up around it. */
  reticle?: boolean;
}
const box = (x0: number, x1: number, y0: number, y1: number) => `step(${x0.toFixed(3)}, p.x) * step(p.x, ${x1.toFixed(3)}) * step(${y0.toFixed(3)}, p.y) * step(p.y, ${y1.toFixed(3)}) * step(0.2, p.z)`;
const disc = (x: number, y: number, r: number) => `(1.0 - smoothstep(${(r * 0.86).toFixed(3)}, ${r.toFixed(3)}, distance(p.xy, vec2(${x.toFixed(3)}, ${y.toFixed(3)}))))`;
const CYAN = 'smoothstep(0.12, 0.3, min(c.g, c.b) - c.r)';
const EYES: Record<string, Eyes> = {
  aegis: { mask: `${box(-0.52, 0.34, -0.46, 0.06)} * ${CYAN}`, at: [[-0.32, -0.05, 0.78], [0.13, -0.05, 0.78]], streak: [4.6, 0.5], color: 0x59e6ff, gain: 0.8 },
  blade_arm: { mask: `${box(-0.38, 0.38, -0.3, -0.1)} * smoothstep(0.3, 0.5, c.g) * smoothstep(0.1, 0.3, c.r - c.b)`, at: [[-0.21, -0.2, 0.74], [0.21, -0.2, 0.74]], streak: [4.6, 0.5], color: 0xffa23a, gain: 0.7 },
  artillery: { mask: `step(0.2, p.z) * max(${disc(-0.31, -0.08, 0.145)}, max(${disc(-0.52, 0.08, 0.06)}, ${disc(-0.52, -0.22, 0.06)}))`, at: [[-0.31, -0.08, 0.95]], streak: [4.4, 0.6], color: 0xffc04a, gain: 0.4, reticle: true },
  thrusters: { mask: `${box(-0.5, 0.5, -0.34, 0.06)} * step(0.05 + 0.74 * max(0.0, p.y + 0.38), abs(p.x)) * smoothstep(0.1, 0.25, c.g - c.b) * smoothstep(0.45, 0.6, c.g)`, at: [[-0.25, -0.1, 0.9], [0.25, -0.1, 0.9]], streak: [4.8, 0.5], color: 0x9dff4a, gain: 0.17 },
  reactor: { mask: `${box(-0.47, 0.47, -0.4, 0.33)} * smoothstep(0.42, 0.6, c.g) * smoothstep(0.3, 0.5, c.g - c.b)`, at: [[0, 0, 0.92]], streak: [4.6, 0.9], color: 0xffd83a, gain: 0.11 },
  bridge: { mask: `${box(-0.42, 0.42, -0.14, 0.24)} * ${CYAN}`, at: [[0, 0.03, 0.64]], streak: [4.2, 0.46], color: 0x8fe9ff, gain: 0.42, sweep: true },
};

export interface HeadModel {
  scene: THREE.Group;
  /** Light poured into the visor. 0: only its paint shows. */
  glow: { value: number };
  /** How much of the visor's own paint is left: 1 lit, 0 dead glass. */
  paint: { value: number };
  /** Where the scanner bar is, -0.6..0.6. */
  sweep: { value: number };
}

const coats = new Map<string, { liv: Livery; coat: Coat }>();
/** What the station's helmet wears. There is one pilot to a station, so one coat to a helmet. */
function worn(station: string) {
  let c = coats.get(station);
  if (!c) coats.set(station, (c = { liv: livery(station), coat: makeCoat(livery(station)) }));
  return c;
}
export const headLivery = (station: string): Livery => worn(station).liv;
/** Spray it. True if that changed anything. */
export function paintHead(station: string, liv: Livery): boolean {
  const c = worn(station);
  if (c.liv === liv) return false;
  c.liv = liv;
  dress(c.coat, liv);
  return true;
}

const models = new Map<string, Promise<HeadModel | null>>();
/** The station's helmet, centred and about two units tall. Everyone who asks gets the same one. */
export function headModel(station: string): Promise<HeadModel | null> {
  let p = models.get(station);
  if (!p) models.set(station, (p = load(station)));
  return p;
}

async function load(station: string): Promise<HeadModel | null> {
  const own = await loadOptional(`pilots/${station}.glb`);
  if (!own) return null;
  const b = new THREE.Box3().setFromObject(own), size = b.getSize(new THREE.Vector3()), k = 1.86 / Math.max(size.y, size.x * 0.95);
  own.position.copy(b.getCenter(new THREE.Vector3())).multiplyScalar(-k);
  own.scale.setScalar(k);
  own.updateMatrixWorld(true);
  const out: HeadModel = { scene: own, glow: { value: 0 }, paint: { value: 1 }, sweep: { value: 9 } }, eyes = EYES[station];
  own.traverse((o) => {
    const mesh = o as THREE.Mesh, m = mesh.material as THREE.MeshStandardMaterial | undefined;
    if (!m?.isMeshStandardMaterial) return;
    // There is no room around it to mirror: bare metal would only show black.
    m.metalness = Math.min(m.metalness, 0.25);
    m.color.multiplyScalar(1.5);
    if (!eyes) return;
    const place = { value: mesh.matrixWorld.clone() };
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, { uHead: place, uGlow: out.glow, uPaint: out.paint, uSweep: out.sweep }, worn(station).coat);
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform mat4 uHead; varying vec3 vHead;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvHead = (uHead * vec4(position, 1.0)).xyz;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform float uGlow, uPaint, uSweep; varying vec3 vHead; ${COAT_PARS}`)
        .replace('#include <map_fragment>', `#include <map_fragment>
          vec3 p = vHead, c = sqrt(clamp(diffuseColor.rgb / 1.5, 0.0, 1.0));
          float visor = clamp(${eyes.mask}, 0.0, 1.0);
          vec3 lit = diffuseColor.rgb;
          diffuseColor.rgb /= 1.5;
          ${coatGlsl(`pilots/${station}`, station, 'visor')}
          // Weathered: a helmet fills the picture, so its paint needs less colour than a mech's across the pier.
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))), 0.1 * kcArmor) * mix(1.5, 1.4, kcArmor);
          lit = mix(lit, uEye * max(lit.r, max(lit.g, lit.b)), smoothstep(0.9, 1.0, uCoatK));
          diffuseColor.rgb *= mix(1.0, uPaint, visor);`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>${COAT_ROUGH}`)
        .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>${COAT_METAL}`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          totalEmissiveRadiance += mix(lit, lit * lit * 1.6, 0.6) * visor * uGlow * ${eyes.gain.toFixed(2)}${eyes.sweep ? ' * (0.4 + 2.4 * exp(-pow((p.x - uSweep) * 9.0, 2.0)))' : ''};`);
    };
    m.customProgramCacheKey = () => `head-${station}`;
  });
  return out;
}

function paint(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!);
  return new THREE.CanvasTexture(c);
}
let streakTex: THREE.Texture | null = null, reticleTex: THREE.Texture | null = null;
/** A hot point with a long thin line of light through it. */
const streak = () => (streakTex ??= paint(512, 64, (g) => {
  const img = g.createImageData(512, 64);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 512; x++) {
    const u = (x - 255.5) / 256, v = (y - 31.5) / 32, edge = (1 - u * u) * (1 - v * v);
    const a = Math.min(1, edge * (0.95 * Math.exp(-Math.abs(u) * 3.4) * Math.exp(-v * v * 90) + 0.8 * Math.exp(-(u * u * 260 + v * v * 7))));
    img.data.set([255, 255, 255, 255 * a], (y * 512 + x) * 4);
  }
  g.putImageData(img, 0, 0);
}));
/** An ember: round, soft, hot in the middle. */
let emberTex: THREE.Texture | null = null;
const ember = () => (emberTex ??= paint(32, 32, (g) => {
  const r = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  r.addColorStop(0, '#fff');
  r.addColorStop(0.35, '#fffc');
  r.addColorStop(1, '#fff0');
  g.fillStyle = r;
  g.fillRect(0, 0, 32, 32);
}));
const reticle = () => (reticleTex ??= paint(128, 128, (g) => {
  g.strokeStyle = '#fff';
  g.lineWidth = 3;
  g.beginPath();
  g.arc(64, 64, 42, 0, 7);
  for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) (g.moveTo(64 + 34 * x, 64 + 34 * y), g.lineTo(64 + 60 * x, 64 + 60 * y));
  g.stroke();
}));

/** What the pilot is doing in the picture. */
export type Mood = 'cut' | 'act' | 'hurt' | 'down' | 'still';
const SPARKS = 44;
const ease = (x: number) => { const t = Math.min(1, Math.max(0, x)); return 1 - (1 - t) ** 3; };
/** Past the mark and back onto it. */
const snap = (x: number) => { const t = Math.min(1, Math.max(0, x)) - 1; return 1 + 2.4 * t * t * t + 1.4 * t * t; };

/** One pilot in a cut-in: the lobby's helmet, lit for a fight. */
export class CombatHead {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(30, 1, 0.1, 30);
  private head = new THREE.Group();
  private key = new THREE.DirectionalLight(0xfff0dd, 0);
  private fill = new THREE.HemisphereLight(0x9fb2c8, 0x0c0e12, 0);
  private rim: THREE.PointLight;
  private rim2: THREE.PointLight;
  private flares: THREE.Sprite[] = [];
  private ring: THREE.Sprite | null = null;
  private sparks: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private vel = Array.from({ length: SPARKS }, () => new THREE.Vector3());
  private model: HeadModel | null = null;
  private eyes: Eyes | undefined;
  private mood: Mood = 'act';
  private side = 1;
  private t0 = 0;
  /** When the blow landed; its flash runs from here. */
  private hitAt = -9;
  private last = 0;
  ready = false;
  level = 0;

  constructor(readonly station: string) {
    const l = livery(station), ui = new THREE.Color(l.ui);
    this.eyes = EYES[station];
    // The same lamps as the lobby's stand, so the helmet needs no second shader.
    this.rim = new THREE.PointLight(ui, 30, 0, 2);
    this.rim2 = new THREE.PointLight(ui, 20, 0, 2);
    this.rim.position.set(1.7, 1.2, -1.5);
    this.rim2.position.set(-1.9, 0.4, -1.3);
    this.key.position.set(-1.8, 2.6, 3.4);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SPARKS * 3).fill(-50), 3));
    this.sparks = new THREE.Points(g, new THREE.PointsMaterial({ color: ui.clone().lerp(new THREE.Color(0xffffff), 0.45), size: 0.07, map: ember(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.sparks.frustumCulled = false;
    const e = this.eyes;
    const sprite = (map: THREE.Texture) => new THREE.Sprite(new THREE.SpriteMaterial({ map, color: e!.color, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0, toneMapped: false }));
    for (const at of e?.at ?? []) {
      const s = sprite(streak());
      s.position.set(...at);
      this.flares.push(s);
      this.head.add(s);
    }
    if (e?.reticle) {
      this.ring = sprite(reticle());
      this.ring.position.set(...e.at[0]);
      this.head.add(this.ring);
    }
    this.scene.add(this.head, this.key, this.fill, this.rim, this.rim2, this.sparks);
    void headModel(station).then((m) => {
      if (!m) return;
      this.model = m;
      this.head.add(m.scene.clone());
      this.ready = true;
    });
  }

  /** `now`, `at`: seconds. `at` may lie a little ahead: the second face of a pair comes in later. */
  play(mood: Mood, at: number, index: number) {
    this.mood = mood;
    this.t0 = at;
    this.last = at;
    this.side = index % 2 ? -1 : 1;
    this.hitAt = -9;
    this.sparks.geometry.getAttribute('position').array.fill(-50);
    this.sparks.material.size = mood === 'cut' ? 0.07 : 0.045;
    if (mood === 'hurt' || mood === 'down') this.land(at);
  }
  /** The blow this face belongs to lands now. */
  land(now: number) {
    if (now - this.hitAt < 0.35) return;
    this.hitAt = now;
    this.burst(this.mood === 'hurt' || this.mood === 'down');
  }
  /** From behind the head outwards; when it is the one being hit, off the front of it. */
  private burst(hurt: boolean) {
    const p = this.sparks.geometry.getAttribute('position');
    this.vel.forEach((v, i) => {
      const a = Math.random() * Math.PI * 2, r = 0.5 + 0.4 * Math.random();
      p.setXYZ(i, Math.cos(a) * r, Math.sin(a) * r * 0.8, hurt ? 0.7 : -0.9);
      v.set(Math.cos(a) * (2 + 4 * Math.random()), Math.sin(a) * (1 + 2 * Math.random()) + (hurt ? 1 : 0), hurt ? 0.6 : 0);
    });
  }

  private dressed: Livery | null = null;
  /** The lamps behind it, its sparks and the flare over its eyes go with the paint. */
  private dress() {
    const l = headLivery(this.station);
    if (l === this.dressed) return;
    this.dressed = l;
    this.rim.color.set(l.ui);
    this.rim2.color.set(l.ui);
    this.sparks.material.color.set(l.ui).lerp(new THREE.Color(0xffffff), 0.45);
    for (const f of [...this.flares, ...(this.ring ? [this.ring] : [])]) f.material.color.set(l.id === 'default' ? this.eyes!.color : l.visor);
  }

  update(now: number, aspect: number) {
    const m = this.model;
    if (!m) return;
    this.dress();
    const t = now - this.t0, dt = Math.min(0.05, Math.max(0, now - this.last)), s = this.side, hit = now - this.hitAt;
    this.last = now;
    // How bright the eyes are, how bright the flare across them, where the head points, how near the lens is.
    let eye = 0.4, flare = 0, yaw = 0, pitch = 0, roll = 0, near = 0, light = 1, paintLeft = 1;
    if (this.mood === 'cut') {
      // Out of the dark, half turned away; then round to face us in a tenth of a second, chin down, eyes alight.
      const k = snap((t - 0.2) / 0.17), up = ease((t - 0.2) / 0.1), settle = ease((t - 0.36) / 0.3);
      if (t >= 0.2 && this.hitAt < this.t0) this.land(now);
      yaw = s * DEG * (25 - 3 * Math.min(1, Math.max(0, t / 0.2))) * (1 - k);
      pitch = DEG * (-5 + 8 * k);
      near = 0.5 * ease((t - 0.2) / 0.4);
      light = 0.1 + 0.9 * up;
      eye = 0.4 + up * (5.2 - 1.2 * settle);
      flare = up * (1 - 0.45 * settle);
    } else if (this.mood === 'still') {
      // The picture on the phones: `scripts/render_pilot_portraits.mjs`.
      yaw = DEG * 17;
      pitch = DEG * 2;
      eye = this.station === 'thrusters' ? 9 : 2.4;
      flare = 0.3;
    } else if (this.mood === 'act') {
      const f = hit >= 0 ? Math.exp(-hit * 3.2) : 0, turn = hit >= 0 ? ease(hit / 0.12) : 0;
      yaw = DEG * (16 * (1 - turn) + 2.5 * Math.sin(now * 1.7 + s));
      pitch = DEG * (1.5 * Math.sin(now * 2.6) + 3 * turn);
      near = 0.35 * turn;
      eye = 0.9 + 4 * f;
      flare = 0.12 + 0.9 * f;
    } else {
      // Knocked back, then the visor gutters. A mech that is down never gets it back.
      const jolt = Math.exp(-hit * 5) * Math.cos(hit * 22), dead = this.mood === 'down';
      const gutter = Math.sin(now * 61) * Math.sin(now * 37) > 0.1 ? 1 : 0.25, bow = dead ? ease((hit - 0.25) / 0.5) : 0;
      yaw = s * DEG * (10 + 16 * jolt);
      pitch = DEG * (-17 * jolt + 21 * bow);
      roll = s * DEG * (7 * jolt + 6 * bow);
      const spark = Math.sin(now * 5.1) * Math.sin(now * 8.7) > 0.72 ? 0.7 : 0;
      paintLeft = dead ? 0.1 + 0.6 * spark : 0.25 + 0.75 * gutter * Math.min(1, 0.4 + hit);
      eye = dead ? (hit < 0.3 ? gutter : 0.8 * spark) : 0.9 * gutter;
      flare = hit < 0.12 ? 0.6 : 0;
      light = dead ? 1 - 0.55 * bow : 1;
    }
    this.level = eye;
    this.head.rotation.set(pitch, yaw, roll);
    this.head.position.y = this.mood === 'cut' ? 0 : 0.03 * Math.sin(now * 2.6);
    this.key.intensity = 2.5 * light;
    this.fill.intensity = 0.7 * light;
    this.rim.intensity = this.rim2.intensity = 34 + 20 * flare;
    m.glow.value = eye;
    m.paint.value = paintLeft;
    // The bar runs left to right while the eyes are up.
    const run = this.mood === 'cut' ? (t - 0.2) / 0.45 : hit >= 0 ? hit / 0.5 : 0.5, bar = this.eyes?.sweep ? -0.38 + 0.76 * Math.min(1, Math.max(0, run)) : 9;
    m.sweep.value = bar;
    for (const f of this.flares) {
      if (this.eyes!.sweep) f.position.set(bar, 0.01 + 0.95 * bar * bar, 0.66 - 2 * bar * bar);
      const [w, h] = this.eyes!.streak;
      f.scale.set(w * (0.35 + 0.65 * flare), h * (0.6 + 0.4 * flare), 1);
      f.material.opacity = Math.min(1, flare);
    }
    if (this.ring) {
      this.ring.material.opacity = 0.85 * flare;
      this.ring.scale.setScalar(0.5 + 0.5 * (1 - Math.min(1, flare)));
    }
    this.camera.aspect = aspect;
    // Framed on the eyes. In the band the head is taller than the picture: the band crops crown and shoulders.
    const big = this.mood === 'cut', eyeY = this.eyes?.at[0][1] ?? 0;
    const y = big ? eyeY - 0.06 : 0.04;
    this.camera.position.set(0, y + 0.06, (big ? 3.95 : 4.1) - near);
    this.camera.lookAt(0, y, 0);
    this.camera.updateProjectionMatrix();
    const p = this.sparks.geometry.getAttribute('position');
    if ((this.sparks.visible = hit >= 0 && hit < 0.7)) {
      this.vel.forEach((v, i) => p.setXYZ(i, p.getX(i) + v.x * dt, p.getY(i) + v.y * dt, p.getZ(i) + v.z * dt));
      this.sparks.material.opacity = 1 - hit / 0.7;
      p.needsUpdate = true;
    }
  }
}

interface Slot { head: CombatHead; out: HTMLCanvasElement }
/** Draws every head on screen in one pass of the lobby's renderer, side by side, and hands each its part. */
export class HeadStage {
  private heads = new Map<string, CombatHead>();
  private slots: Slot[] = [];
  private warm: CombatHead[] = [];
  private size = new THREE.Vector2();
  frames = 0;

  constructor(private renderer: () => THREE.WebGLRenderer | null, private scale: number) {}

  /** These will be needed: load them now, not in the middle of a blow. */
  want(stations: (string | null)[]) {
    if (!this.renderer()) return;
    for (const s of stations) if (s && !this.heads.has(s)) {
      const h = new CombatHead(s);
      this.heads.set(s, h);
      this.warm.push(h);
    }
  }
  has(station: string) {
    return !!this.renderer() && !!this.heads.get(station)?.ready;
  }
  /** Put these on. `outs[i]` is the canvas in the page that shows station i. */
  show(cast: { station: string; mood: Mood; delay: number; out: HTMLCanvasElement }[]) {
    const now = performance.now() / 1000;
    this.slots = cast.map(({ station, mood, delay, out }, i) => {
      const head = this.heads.get(station)!;
      head.play(mood, now + delay, i);
      return { head, out };
    });
  }
  land() {
    for (const s of this.slots) s.head.land(performance.now() / 1000);
  }
  clear() {
    this.slots = [];
  }
  get state() {
    return { frames: this.frames, ready: [...this.heads.values()].filter((h) => h.ready).map((h) => h.station), on: this.slots.map((s) => ({ station: s.head.station, eye: +s.head.level.toFixed(2) })) };
  }

  update() {
    const r = this.renderer();
    if (!r) return;
    this.slots = this.slots.filter((s) => s.out.isConnected);
    if (!this.slots.length) {
      // One a frame, into a corner nobody sees: textures up, shaders built.
      const i = this.warm.findIndex((h) => h.ready);
      if (i < 0) return;
      const [h] = this.warm.splice(i, 1);
      h.update(performance.now() / 1000, 1);
      this.cell(r, 0, 0, 8, 8);
      r.render(h.scene, h.camera);
      return;
    }
    // Sizes in whole pixels, stacked top to bottom.
    const cells = this.slots.map(({ out }) => ({ w: Math.max(2, Math.round(out.clientWidth * this.scale)), h: Math.max(2, Math.round(out.clientHeight * this.scale)) }));
    const k = r.getPixelRatio(), W = Math.max(...cells.map((c) => c.w)), H = cells.reduce((n, c) => n + c.h, 0);
    r.getDrawingBufferSize(this.size);
    if (this.size.x < W || this.size.y < H) r.setSize(Math.ceil(Math.max(W, this.size.x) / k), Math.ceil(Math.max(H, this.size.y) / k));
    r.getDrawingBufferSize(this.size);
    const now = performance.now() / 1000;
    let y = 0;
    this.slots.forEach(({ head }, i) => {
      const { w, h } = cells[i];
      head.update(now, w / h);
      this.cell(r, 0, y / k, w / k, h / k);
      r.render(head.scene, head.camera);
      y += h;
    });
    y = 0;
    this.slots.forEach(({ out }, i) => {
      const { w, h } = cells[i];
      if (out.width !== w || out.height !== h) {
        out.width = w;
        out.height = h;
      }
      const g = out.getContext('2d')!;
      g.clearRect(0, 0, w, h);
      // The page counts rows from the top, the renderer from the bottom.
      g.drawImage(r.domElement, 0, this.size.y - y - h, w, h, 0, 0, w, h);
      y += h;
    });
    this.frames++;
  }
  private cell(r: THREE.WebGLRenderer, x: number, y: number, w: number, h: number) {
    r.setViewport(x, y, w, h);
    r.setScissor(x, y, w, h);
    r.clear();
  }
}
