// The Titan's melee weapon: a gunmetal emitter clamped along the outside of the right gauntlet, and the
// thermal blade it throws straight ahead of the fist. The housing is a mesh on the rig (rig.ts); this
// draws everything hot — vents, the drip from the mouth, the blade and the ribbon it leaves in the air.
import * as THREE from 'three';
import type { TitanRig } from '../rig';
import type { VfxDirector } from './VfxDirector';

const NOISE = /* glsl */ `
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y); }`;

/** Blade shapes by weapon id: edges across the forearm (offsets), length, breadth, sweep of the tip. */
interface Shape { edges: number[]; length: number; width: number; sweep: number }
const SHAPES: Record<string, Shape> = {
  'weapons/plasma_greatsword': { edges: [0], length: 5.2, width: 0.62, sweep: 0 },
  'weapons/energy_claws': { edges: [-0.42, 0, 0.42], length: 3.9, width: 0.3, sweep: 0.08 },
  'weapons/thermal_scythe': { edges: [0], length: 4.4, width: 1.0, sweep: 0.26 },
};

const VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const BLADE = /* glsl */ `varying vec2 vUv; uniform float uT; uniform float uK; uniform float uSweep; uniform float uSeed; uniform vec3 uHue; ${NOISE}
void main() {
  // u: 0 at the emitter .. 1 at the tip. v: across, -1 .. 1.
  float u = vUv.x / max(uK, 0.001);
  if (u > 1.0) discard;
  float v = vUv.y * 2.0 - 1.0;
  v -= uSweep * 1.6 * u * u;
  // Heat streams from the mouth to the tip; the edge it leaves is torn, never a clean line.
  float flow = n2(vec2(u * 7.0 - uT * 5.0 + uSeed, v * 2.0)) * 0.6 + n2(vec2(u * 19.0 - uT * 11.0, v * 5.0 + uSeed)) * 0.4;
  float body = mix(0.52, 0.4, u) * (1.0 - smoothstep(0.72, 1.0, u + 0.12 * (flow - 0.5)));
  float edge = body * (0.8 + 0.42 * flow);
  float d = abs(v) / max(edge, 0.001);
  float core = 1.0 - smoothstep(0.3, 0.62, d);
  float heat = 1.0 - smoothstep(0.55, 1.0, d);
  float halo = exp(-max(0.0, abs(v) - edge * 0.7) * 6.5) * (1.0 - smoothstep(0.7, 1.0, u));
  vec3 c = uHue * 1.35 * heat * (0.75 + 0.5 * flow) + vec3(1.35, 1.05, 0.72) * core + uHue * 0.6 * halo * 0.55;
  gl_FragColor = vec4(c, clamp(heat * 0.95 + halo * 0.35, 0.0, 1.0));
}`;
const RIBBON_VERT = /* glsl */ `attribute float aAge; varying vec2 vUv; varying float vAge; void main() { vUv = uv; vAge = aAge; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const RIBBON = /* glsl */ `varying vec2 vUv; varying float vAge; uniform float uT; uniform vec3 uHue; ${NOISE}
void main() {
  // v: 0 near the fist .. 1 at the tip. The outer edge stays hot longest.
  float a = clamp(1.0 - vAge, 0.0, 1.0);
  float v = vUv.y;
  float tear = n2(vec2(vUv.x * 9.0, v * 6.0 - uT * 2.0));
  float k = smoothstep(1.0 - a * 0.95, 1.0, v + 0.25 * tear * a) * a;
  float lip = smoothstep(0.86, 0.985, v) * (1.0 - smoothstep(0.985, 1.0, v)) * a;
  gl_FragColor = vec4(uHue * 0.8 * k + vec3(1.3, 0.85, 0.45) * lip, 1.0);
}`;

/** What the plasma burns like unless the pilot has other paint on. */
export const EMBER = new THREE.Color().setRGB(1, 0.266, 0.037);

const TRAIL = 96, TRAIL_S = 0.3;
const WHITE = new THREE.Color(1, 1, 1);
const _p = new THREE.Vector3(), _d = new THREE.Vector3(), _n = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _x = new THREE.Vector3();
const _s = new THREE.Vector3();
const _m = new THREE.Matrix4();

export class ForearmBlade {
  readonly group = new THREE.Group();
  /** 0 = stowed, 1 = the emitter is open and hot (⚔ cards on the table). */
  hot = 0;
  private want = 0;
  private hold = 0;
  /** How much of the blade is out (0..1). */
  extend = 0;
  private time = 0;
  /** The colour of the heat; its middle is white whatever that is. */
  readonly hue = { value: EMBER.clone() };
  private quads: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>[] = [];
  private vents: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[] = [];
  private trail: { root: THREE.Vector3; tip: THREE.Vector3; at: number }[] = [];
  private ribbon: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

  /** `arm`: 0 = right, 1 = left. Lives inside the squad's holder, in the mech's own ten-unit space. */
  constructor(private titan: TitanRig, private fx: VfxDirector, private arm = 0) {
    for (let i = 0; i < 6; i++) {
      // Two crossed sheets an edge, so the blade never turns side-on and vanishes.
      const geo = new THREE.PlaneGeometry(1, 1).translate(0.5, 0, 0);
      const m = new THREE.Mesh(geo, new THREE.ShaderMaterial({
        uniforms: { uT: { value: 0 }, uK: { value: 0 }, uSweep: { value: 0 }, uSeed: { value: i * 3.7 }, uHue: this.hue },
        vertexShader: VERT, fragmentShader: BLADE, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation,
      }));
      m.frustumCulled = false;
      m.matrixAutoUpdate = false;
      m.renderOrder = 17;
      m.visible = false;
      this.quads.push(m);
      this.group.add(m);
    }
    for (let i = 0; i < 5; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xff6a1a, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false }));
      m.frustumCulled = false;
      m.matrixAutoUpdate = false;
      m.renderOrder = 15;
      this.vents.push(m);
      this.group.add(m);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 6), 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(Array.from({ length: TRAIL }, (_, i) => [i / TRAIL, 0, i / TRAIL, 1]).flat()), 2));
    g.setAttribute('aAge', new THREE.BufferAttribute(new Float32Array(TRAIL * 2), 1).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(Array.from({ length: TRAIL - 1 }, (_, i) => [i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2]).flat());
    this.ribbon = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: { uT: { value: 0 }, uHue: this.hue }, vertexShader: RIBBON_VERT, fragmentShader: RIBBON, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
    this.ribbon.frustumCulled = false;
    this.ribbon.renderOrder = 16;
    this.ribbon.visible = false;
    this.group.add(this.ribbon);
  }

  /** Throw the blade and keep it out for `seconds` (scene time); it draws back in over 0.4 s after that. */
  ignite(seconds: number) {
    this.want = 1;
    this.hold = Math.max(this.hold, seconds);
  }
  retract() {
    this.hold = 0;
    this.want = 0;
  }
  clear() {
    this.retract();
    this.extend = 0;
    this.trail = [];
  }

  /** What of it can be seen right now (for the checks). */
  get lit() {
    return { blade: this.quads.some((q) => q.visible), ribbon: this.ribbon.visible, mouth: this.vents[4].visible, vents: this.vents[0].visible };
  }

  /** `dt` runs with the world, `dtReal` with the crew's hands: a card opens the emitter at once. */
  update(dt: number, dtReal: number, heat: number) {
    this.time += dt;
    this.hold -= dt;
    if (this.hold <= 0) this.want = 0;
    this.extend = this.want ? Math.min(1, this.extend + dt / 0.16) : Math.max(0, this.extend - dt / 0.4);
    const open = Math.max(heat, this.extend);
    this.hot += (open - this.hot) * Math.min(1, dtReal * (open > this.hot ? 16 : 3));
    const e = this.titan.emitter(_p, _d, _n, this.arm);
    this.titan.openEmitter(Math.min(1, this.hot * 1.4), this.arm);
    this.group.visible = !!e;
    if (!e) return;
    const flick = 0.85 + 0.15 * Math.sin(this.time * 43) * Math.sin(this.time * 17);
    // Vents: a coal glow when stowed, a furnace when open.
    const side = _s.crossVectors(_n, _d).normalize();
    this.vents.forEach((m, i) => {
      const mouth = i === 4;
      const s = i % 2 ? -1 : 1, back = i < 2 ? 0.3 : 0.68;
      // Nothing on the arm glows unless the blade is out.
      m.visible = this.extend > 0.01;
      const glow = 1.9 * Math.min(this.hot, this.extend) * flick;
      m.material.color.copy(this.hue.value).lerp(WHITE, 0.12 * this.hot).multiplyScalar(1.15 * glow);
      if (mouth) {
        _m.makeBasis(_a.copy(side).multiplyScalar(e.width * 0.55), _b.copy(_n).multiplyScalar(e.height * 0.5), _d);
        _m.setPosition(_a.copy(_p).addScaledVector(_d, 0.02));
      } else {
        _m.makeBasis(_a.copy(_d).multiplyScalar(e.length * 0.13), _b.copy(_n).multiplyScalar(e.height * 0.3), side);
        _m.setPosition(_a.copy(_p).addScaledVector(_d, -e.length * back).addScaledVector(side, s * (e.width * 0.5 + 0.02)));
      }
      m.matrix.copy(_m);
      m.matrixWorldNeedsUpdate = true;
    });
    // Sparks crackle round the open emitter and molten metal drips from its mouth.
    if (this.extend > 0.01 && this.hot > 0.15) {
      if (Math.random() < dt * 26 * this.hot) this.fx.sparks.emit(_p, { count: 3, speed: 5, spread: 1, life: 0.5, width: 0.035 });
      if (this.extend > 0.01 && Math.random() < dt * 34 * this.hot) this.fx.sparks.emit(_p, { count: 2, speed: 1.2, dir: DOWN, spread: 0.5, life: 1.3, gravity: 16, width: 0.07, streak: 0.045 });
    }
    // The blade, along the forearm and past the fist.
    const shape = SHAPES[e.asset] ?? SHAPES['weapons/plasma_greatsword'];
    const out = this.extend * (2 - this.extend);
    this.quads.forEach((m, i) => {
      const edge = Math.floor(i / 2);
      m.visible = out > 0.01 && edge < shape.edges.length;
      if (!m.visible) return;
      const across = i % 2 ? _a.copy(side) : _a.copy(_n);
      const w = shape.width * (i % 2 ? 1.2 : 2.4);
      _b.copy(across).multiplyScalar(w);
      _m.makeBasis(_x.copy(_d).multiplyScalar(shape.length), _b, _n.clone().cross(_d));
      _m.setPosition(_a.copy(_p).addScaledVector(side, shape.edges[edge]).addScaledVector(_d, -0.1));
      m.matrix.copy(_m);
      m.matrixWorldNeedsUpdate = true;
      const u = m.material.uniforms;
      u.uT.value = this.time;
      u.uK.value = out;
      u.uSweep.value = i % 2 ? 0 : shape.sweep;
    });
    const tip = _p.clone().addScaledVector(_d, shape.length * out * 0.92);
    this.sweep(dt, out > 0.4 ? _p.clone().addScaledVector(_d, shape.length * 0.18) : null, tip);
  }

  /** The air it has just cut through: a ribbon between the last positions of the blade. */
  private sweep(dt: number, root: THREE.Vector3 | null, tip: THREE.Vector3) {
    if (root && dt > 0) {
      const last = this.trail[0];
      if (!last) this.trail.unshift({ root, tip: tip.clone(), at: this.time });
      else if (last.tip.distanceTo(tip) > 0.06) {
        // A snap covers a quarter turn in a few frames: fill the arc in between, not the chord.
        const a = last.tip.clone().sub(last.root), b = tip.clone().sub(root), la = a.length(), lb = b.length();
        const turn = a.angleTo(b), n = THREE.MathUtils.clamp(Math.ceil(turn / 0.09), 1, 16);
        const axis = a.clone().cross(b).normalize();
        a.normalize();
        for (let i = 1; i <= n; i++) {
          const k = i / n, r = last.root.clone().lerp(root, k);
          const dir = turn > 0.01 ? a.clone().applyAxisAngle(axis, turn * k) : a.clone();
          this.trail.unshift({ root: r, tip: r.clone().addScaledVector(dir, la + (lb - la) * k), at: last.at + (this.time - last.at) * k });
        }
      }
    }
    if (this.extend <= 0.01) this.trail = [];
    this.trail = this.trail.filter((s) => this.time - s.at < TRAIL_S).slice(0, TRAIL);
    const n = this.trail.length;
    this.ribbon.visible = n > 2 && this.extend > 0.01;
    if (!this.ribbon.visible) return;
    const g = this.ribbon.geometry;
    const pos = g.attributes.position as THREE.BufferAttribute, age = g.attributes.aAge as THREE.BufferAttribute;
    this.trail.forEach((s, i) => {
      pos.setXYZ(i * 2, s.root.x, s.root.y, s.root.z);
      pos.setXYZ(i * 2 + 1, s.tip.x, s.tip.y, s.tip.z);
      const a = (this.time - s.at) / TRAIL_S;
      age.setX(i * 2, a);
      age.setX(i * 2 + 1, a);
    });
    pos.needsUpdate = age.needsUpdate = true;
    g.setDrawRange(0, (n - 1) * 6);
    this.ribbon.material.uniforms.uT.value = this.time;
  }
}
const DOWN = new THREE.Vector3(0, -1, 0);
