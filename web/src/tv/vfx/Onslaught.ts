// What a Kaiju throws: everything that crosses the harbour between its body and the mech it has marked.
// A strike runs on the world's clock, so it hangs in the air when time stops; it can be held short of its
// mark, let go, split round a shield or cut in half.
import * as THREE from 'three';
import { crescent } from './PlasmaArc';
import { Arc } from './TitanPower';
import type { VfxDirector } from './VfxDirector';

export type StrikeForm = 'wave' | 'cross' | 'whip' | 'fissure' | 'debris' | 'mortar' | 'stomp' | 'lance' | 'surge' | 'breath' | 'overload';
export interface StrikeLook {
  /** Height of a mech: everything is sized by what it is about to hit. */
  h: number;
  color: THREE.ColorRepresentation;
  /** The strain's, for whatever flies off it. */
  ember: THREE.ColorRepresentation;
}
const UP = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
const CRACKS = 8, SOOT = new THREE.Color(0x1a1719), STEAM = new THREE.Color(0x9fb2bd), HOT = new THREE.Color(0xff7a2a);
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const OVER = { transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor } as const;
const UV = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
const NOISE = /* glsl */ `float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y); }`;

type Shaded = THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
const shaded = (geo: THREE.BufferGeometry, frag: string, vert = UV, order = 17): Shaded => {
  const m = new THREE.Mesh(geo, new THREE.ShaderMaterial({ uniforms: { uT: { value: 0 }, uK: { value: 0 }, uC: { value: new THREE.Color() } }, vertexShader: vert, fragmentShader: `uniform float uT, uK; uniform vec3 uC; ${NOISE}\n${frag}`, ...OVER }));
  m.visible = m.frustumCulled = false;
  m.renderOrder = order;
  return m;
};
const WAVE = /* glsl */ `varying vec2 vUv; void main() {
  float tips = smoothstep(0.0, 0.16, vUv.x) * smoothstep(1.0, 0.84, vUv.x);
  float torn = n2(vec2(vUv.x * 22.0, vUv.y * 5.0 + uT * 9.0));
  float body = smoothstep(0.0, 0.75, vUv.y + 0.3 * torn - 0.15) * smoothstep(1.0, 0.93, vUv.y);
  float edge = smoothstep(0.7, 0.88, vUv.y) * smoothstep(1.0, 0.94, vUv.y);
  vec3 c = uC * body * (0.5 + 1.3 * torn) + mix(uC, vec3(1.0, 0.8, 0.5), 0.7) * edge * 1.7;
  float on = tips * uK;
  gl_FragColor = vec4(c * on, clamp(body * on, 0.0, 1.0) * 0.8); }`;
// Unit tube along +Y, seen as a rod of light: hot down the middle whichever way it is looked at.
const ROD_V = 'varying vec2 vUv; varying float vN; void main() { vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vec3 a = normalize((modelViewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz), v = normalize(-mv.xyz), n = normalize(normalMatrix * vec3(normal.x, 0.0, normal.z)); vec3 f = normalize(v - a * dot(v, a)); vN = max(0.0, dot(n, f)); gl_Position = projectionMatrix * mv; }';
const ROD = /* glsl */ `varying vec2 vUv; varying float vN; void main() {
  float s = n2(vec2(vUv.x * 9.0 + vUv.y * 4.0 - uT * 5.0, vUv.y * 13.0 - uT * 26.0));
  float core = smoothstep(0.78, 0.97, vN + 0.06 * s), sheath = pow(vN, 1.6) * (0.35 + 1.1 * s);
  float ends = smoothstep(0.0, 0.03, vUv.y) * smoothstep(1.0, 0.9, vUv.y);
  vec3 c = uC * sheath * 1.35 + mix(uC, vec3(1.0), 0.86) * core * 1.5;
  gl_FragColor = vec4(c * ends * uK, clamp(sheath + core, 0.0, 1.0) * ends * uK * 0.75); }`;
// One break in the concrete: a jagged seam, white-hot at the bottom, with black lips.
const CRACK_V = 'attribute vec2 aBorn; varying vec2 vUv; varying vec2 vB; void main() { vUv = uv; vB = aBorn; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }';
const CRACK = /* glsl */ `varying vec2 vUv; varying vec2 vB; void main() {
  float on = smoothstep(vB.x, vB.x + 0.05, uT), seam = (n2(vec2(vUv.x * 5.0 + vB.y, vB.y)) - 0.5) * 0.55 + (n2(vec2(vUv.x * 19.0, vB.y)) - 0.5) * 0.18;
  float wide = 0.24 * sin(3.1416 * clamp(vUv.x, 0.0, 1.0)) + 0.03, d = abs(vUv.y - 0.5 - 0.5 * seam) / wide;
  float hot = smoothstep(1.0, 0.1, d), lip = smoothstep(1.9, 0.9, d) * smoothstep(0.0, 0.15, vUv.x) * smoothstep(1.0, 0.85, vUv.x);
  gl_FragColor = vec4((uC * hot * 1.5 + vec3(1.0, 0.85, 0.5) * pow(hot, 4.0)) * on * uK, lip * on * uK * 0.85); }`;
const RING = /* glsl */ `varying vec2 vUv; void main() {
  float r = length(vUv - 0.5) * 2.0, n = n2(vUv * 26.0 + uT), edge = smoothstep(0.8, 0.95, r + 0.05 * n) * smoothstep(1.0, 0.965, r);
  vec3 c = uC * edge * (0.7 + n) + vec3(1.0, 0.8, 0.5) * pow(edge, 5.0) * 0.6;
  gl_FragColor = vec4(c * uK, edge * uK * 0.6); }`;
const LAVA_V = 'varying vec3 vP; varying float vN; void main() { vP = position; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = dot(normalize(normalMatrix * normal), normalize(-mv.xyz)); gl_Position = projectionMatrix * mv; }';
const LAVA = /* glsl */ `varying vec3 vP; varying float vN; void main() {
  float n = n2(vP.xy * 3.4 + vP.z * 2.0 + uT * 2.0), crust = smoothstep(0.35, 0.62, n);
  vec3 c = mix(vec3(1.0, 0.86, 0.5) * 1.6, uC * 0.9, crust) * (0.55 + 0.45 * vN);
  gl_FragColor = vec4(c * uK, uK); }`;

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _d = new THREE.Vector3();

export class Strike {
  readonly group = new THREE.Group();
  busy = false;
  form: StrikeForm = 'wave';
  /** How far across it is, and how far it may go. */
  u = 0;
  readonly head = new THREE.Vector3();
  private limit = 1;
  private speed = 1;
  private age = 0;
  private from: () => THREE.Vector3 = () => new THREE.Vector3();
  private start = new THREE.Vector3();
  private to = new THREE.Vector3();
  private look: StrikeLook = { h: 1, color: 0, ember: 0 };
  private ember = new THREE.Color();
  private state: 'fly' | 'split' | 'cut' | 'end' = 'fly';
  private since = 0;
  private at = new THREE.Vector3();
  private side = 1;
  private owed = 0;
  private lit = 0;
  private born = new THREE.InstancedBufferAttribute(new Float32Array(CRACKS * 2), 2);
  private waves = [0, 1].map(() => shaded(CRESCENT, WAVE));
  private rods = [0, 1, 2].map(() => shaded(TUBE, ROD, ROD_V, 16));
  private balls = [0, 1, 2].map(() => shaded(BALL, LAVA, LAVA_V, 14));
  private rings = [0, 1, 2].map(() => shaded(PLANE, RING, UV, 6));
  private arcs = [0, 1, 2, 3].map(() => new Arc(new THREE.Color()));
  private cracks: THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private spikes: THREE.InstancedMesh;
  constructor(private fx: VfxDirector) {
    const geo = PLANE.clone().setAttribute('aBorn', this.born);
    this.cracks = new THREE.InstancedMesh(geo, shaded(PLANE, CRACK, CRACK_V).material, CRACKS);
    this.spikes = new THREE.InstancedMesh(SPIKE, ROCK, CRACKS * 2);
    this.cracks.visible = this.spikes.visible = this.cracks.frustumCulled = this.spikes.frustumCulled = false;
    this.cracks.renderOrder = 5;
    this.spikes.castShadow = true;
    this.group.add(...this.waves, ...this.rods, ...this.balls, ...this.rings, ...this.arcs.map((a) => a.line), this.cracks, this.spikes);
  }
  get parts(): THREE.Object3D[] {
    return this.group.children;
  }

  fire(form: StrikeForm, from: () => THREE.Vector3, to: THREE.Vector3, seconds: number, look: StrikeLook, limit: number, side: number) {
    this.clear();
    Object.assign(this, { busy: true, form, from, look, limit, side, u: 0, speed: 1 / Math.max(0.05, seconds), age: 0, state: 'fly', since: 0, owed: 0, lit: 0 });
    this.start.copy(from());
    this.to.copy(to);
    this.ember.set(look.ember);
    for (const m of [...this.waves, ...this.rods, ...this.balls, ...this.rings, this.cracks]) (m.material as THREE.ShaderMaterial).uniforms.uC.value.set(look.color);
    for (const a of this.arcs) a.color.set(look.color).multiplyScalar(1.2);
    if (form === 'fissure') this.lay();
    this.step(0);
  }
  /** Let go of what was held: to `u` (1 = home) in so many seconds. */
  run(u: number, seconds: number) {
    this.limit = u;
    this.speed = Math.max(0, u - this.u) / Math.max(0.03, seconds);
  }
  /** How far along the way a place is. */
  along(p: THREE.Vector3) {
    const d = _d.copy(this.to).sub(this.start).setY(0);
    return THREE.MathUtils.clamp(_p.copy(p).sub(this.start).setY(0).dot(d) / Math.max(1e-3, d.lengthSq()), 0, 1);
  }
  /** Caught on something: it parts to both sides of it and washes past. */
  split(at: THREE.Vector3) {
    this.at.copy(at);
    this.become('split');
  }
  /** Cut through: two halves, going out. */
  cleave(at: THREE.Vector3) {
    this.at.copy(at);
    this.become('cut');
  }
  end() {
    this.become('end');
  }
  private become(state: 'split' | 'cut' | 'end') {
    if (!this.busy || this.state !== 'fly') return;
    this.state = state;
    this.since = 0;
  }
  clear() {
    this.busy = false;
    for (const o of this.parts) o.visible = false;
  }
  private get beam() {
    return this.form === 'breath' || this.form === 'overload';
  }

  update(dt: number, camera: THREE.Camera) {
    if (!this.busy) return;
    this.age += dt;
    if (this.state === 'fly') this.u = Math.min(this.limit, this.u + dt * this.speed);
    else if ((this.since += dt) > (this.state === 'end' ? 0.32 : 0.55) + (this.form === 'fissure' ? 0.9 : 0)) return this.clear();
    this.step(dt);
    if (dt > 0 && (this.lit += dt) > 0.045) {
      this.lit = 0;
      this.bolts(camera);
    }
    for (const a of this.arcs) a.update(dt);
  }

  private place(u: number, out: THREE.Vector3) {
    return out.lerpVectors(this.start, this.to, u);
  }
  private step(dt: number) {
    const { h } = this.look, fly = this.state === 'fly', gone = fly ? 0 : Math.min(1, this.since / (this.state === 'end' ? 0.3 : 0.5)), k = Math.min(1, this.age * 14) * (1 - gone * gone);
    const paint = (m: { material: THREE.Material | THREE.Material[] }, a: number) => {
      const u = (m.material as THREE.ShaderMaterial).uniforms;
      u.uT.value = this.age;
      u.uK.value = a;
    };
    if (this.beam || this.form === 'lance') this.start.copy(this.from());
    this.place(this.u, this.head);
    _d.copy(this.to).sub(this.start).normalize();
    const way = _d.clone(), left = new THREE.Vector3().crossVectors(UP, way).normalize();
    const { form, head } = this;

    if (form === 'wave' || form === 'cross' || form === 'whip' || form === 'debris') {
      const grow = 0.55 + 0.45 * this.u, low = form === 'debris', size = h * (low ? 1.9 : form === 'whip' ? 1.7 : 1.75) * grow;
      this.waves.forEach((m, i) => {
        const halves = this.state === 'split' || this.state === 'cut';
        m.visible = k > 0 && (i === 0 || form === 'cross' || halves);
        if (!m.visible) return;
        const s = i ? -1 : 1;
        m.position.copy(halves ? this.at : head).setY(Math.max(low ? 0.25 * h : 0.6 * h, halves ? this.at.y : head.y));
        if (halves) m.position.addScaledVector(left, s * h * (0.35 + 1.5 * gone)).addScaledVector(way, h * (this.state === 'split' ? 1.5 : 0.2) * gone).addScaledVector(UP, this.state === 'cut' ? h * 0.5 * gone : 0);
        m.quaternion.setFromUnitVectors(Z, way).multiply(_q.setFromAxisAngle(Z, low ? 0 : (form === 'cross' || halves ? s : this.side) * (form === 'whip' ? 0.35 : 0.72)));
        m.scale.set(size, size * (low ? 0.42 : 1), size).multiplyScalar(halves ? 0.75 : 1);
        paint(m, k);
      });
    }
    // Rods: the breath itself, a glow round the lightning, and whatever is thrown aside by a shield.
    this.rods.forEach((m, i) => {
      const main = i === 0 && (this.beam || form === 'lance'), fork = i > 0 && this.state === 'split';
      m.visible = (main || fork) && k > 0;
      if (!m.visible) return;
      const a = _p, b = new THREE.Vector3();
      if (main) (a.copy(this.start), b.copy(this.state === 'split' || this.state === 'cut' ? this.at : head));
      else (a.copy(this.at), b.copy(this.at).addScaledVector(way, 2.3 * h).addScaledVector(left, (i === 1 ? 1 : -1) * 1.25 * h).setY(0.12 * h));
      const len = Math.max(0.01, a.distanceTo(b)), r = h * (form === 'overload' && main ? 0.42 : form === 'lance' && main ? 0.1 : main ? 0.3 : 0.07 * (1 - 0.6 * gone)) * (1 + 0.06 * Math.sin(this.age * 70));
      m.position.copy(a);
      m.quaternion.setFromUnitVectors(UP, b.sub(a).divideScalar(len));
      m.scale.set(r, len, r);
      paint(m, main ? (form === 'lance' ? 0.4 * k : k) : 0.55 * k);
    });
    if (form === 'mortar') this.balls.forEach((m, i) => {
      const u = THREE.MathUtils.clamp(this.u * 1.16 - i * 0.08, 0, 1);
      m.visible = k > 0 && u > 0 && fly;
      if (!m.visible) return;
      this.place(u, m.position);
      const far = this.start.distanceTo(this.to);
      m.position.addScaledVector(left, (i - 1) * 0.55 * h * u).y += Math.sin(Math.PI * u) * (0.3 + 0.05 * i) * far;
      m.scale.setScalar(h * (0.24 - 0.03 * i));
      m.rotation.set(this.age * 5, this.age * 3, 0);
      paint(m, 1);
      if (i === 0) head.copy(m.position);
      if (dt > 0) this.fx.smoke.emit(m.position, _d.copy(way).multiplyScalar(-0.6), SOOT, { size: 0.3 * h, grow: 2.6, life: 1.1, alpha: 0.75, rise: 0.4, fire: 0.3 });
    });
    if (form === 'stomp') this.rings.forEach((m, i) => {
      const u = Math.max(0, this.u - i * 0.13), r = _p.copy(this.to).sub(this.start).setY(0).length() * u;
      m.visible = k > 0 && r > 0.1;
      m.position.copy(this.start).setY(0.06 + 0.01 * i);
      m.rotation.x = -Math.PI / 2;
      m.scale.setScalar(2.06 * r);
      paint(m, k * (1 - 0.28 * i));
    });
    if (form === 'fissure') this.erupt(k);
    if (dt > 0 && fly && this.u < 1) this.trail(dt, way, left);
    if (dt > 0 && this.state === 'split' && gone < 0.7) for (const s of [1, -1]) this.fx.sparks.emit(this.at, { count: 5, speed: 9 * h, dir: _d.copy(way).addScaledVector(left, 0.75 * s).addScaledVector(UP, 0.18), spread: 0.16, life: 0.4, width: 0.02 * h });
  }

  /** What it drags along the ground under it. */
  private trail(dt: number, way: THREE.Vector3, left: THREE.Vector3) {
    const { h } = this.look, foot = _p.copy(this.head).setY(0.12), back = way.clone().multiplyScalar(-0.5).addScaledVector(UP, 0.8);
    for (this.owed += dt * 60; this.owed >= 1; this.owed--) {
      const p = foot.clone().addScaledVector(left, rand(-0.5, 0.5) * h);
      this.fx.sparks.emit(p, { count: 3, speed: 3.2 * h, dir: back, spread: 0.5, life: 0.45, width: 0.012 * h });
      if (Math.random() < 0.4) this.fx.colours(p, this.ember, 0.22 * h, 2);
      if (Math.random() < 0.55) this.fx.smoke.emit(p, new THREE.Vector3(0, 0.5 * h, 0), this.beam || this.form === 'surge' || this.form === 'lance' ? STEAM : SOOT, { size: 0.28 * h, grow: 2.6, life: 0.9, alpha: 0.35, rise: 0.8, heat: this.form === 'fissure' ? 0.6 : 0 });
      if ((this.form === 'fissure' || this.form === 'debris') && Math.random() < 0.7) this.fx.chunks.emit(p, { count: this.form === 'debris' ? 3 : 1, speed: 3 * h, dir: this.form === 'debris' ? way.clone().addScaledVector(UP, 0.7) : UP, spread: 0.4, size: 0.09 * h, life: 1.1 });
    }
  }

  /** Lightning is redrawn from scratch some twenty times a second. */
  private bolts(camera: THREE.Camera) {
    const { h } = this.look, { form, head, start } = this;
    if (this.state === 'end' || (form !== 'lance' && form !== 'surge')) return;
    const to = this.state === 'fly' ? head : this.at;
    if (form === 'lance') {
      this.arcs[0].strike(start, to, camera, 0.09 * h, 0.05);
      this.arcs[1].strike(start, to, camera, 0.05 * h, 0.09);
      for (const i of [2, 3]) {
        const a = start.clone().lerp(to, rand(0.35, 0.8));
        this.arcs[i].strike(a, a.clone().add(new THREE.Vector3(-rand(0.3, 1.3), -rand(0.5, 1.4), rand(-1.2, 1.2)).multiplyScalar(h)).setY(Math.max(0.1, a.y - rand(0.8, 1.6) * h)), camera, 0.03 * h, 0.12);
      }
    } else this.arcs.forEach((arc, i) => {
      // Skittering over the puddles: a low tangle that hugs the ground.
      const a = start.clone().lerp(to, Math.max(0, 0.75 - 0.25 * i)).setY(0.15 + rand(0, 0.25) * h), b = to.clone().setY(0.1 + rand(0, 0.5) * h);
      b.z += rand(-0.4, 0.4) * h;
      if (i === 0) a.copy(start);
      arc.strike(a, b, camera, 0.07 * h, 0.07);
    });
  }

  private lay() {
    const d = _d.copy(this.to).sub(this.start).setY(0), len = d.length(), yaw = Math.atan2(-d.z, d.x);
    for (let i = 0; i < CRACKS; i++) {
      const u = (i + 0.5) / CRACKS, p = this.start.clone().addScaledVector(d, u).setY(0.05);
      _q.setFromAxisAngle(UP, yaw + (i % 2 ? 1 : -1) * rand(0.05, 0.28)).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2));
      this.cracks.setMatrixAt(i, _m.compose(p, _q, _s.set((len / CRACKS) * 1.45, this.look.h * 0.95, 1)));
      this.born.setXY(i, 0, rand(0, 50));
    }
    this.cracks.instanceMatrix.needsUpdate = true;
  }
  /** The seam opens as the front passes, and the rock comes up through it. */
  private erupt(k: number) {
    const { h } = this.look;
    this.cracks.visible = this.spikes.visible = k > 0;
    for (let i = 0; i < CRACKS; i++) if (this.u * CRACKS < i + 0.2) this.born.setX(i, this.age + 0.01);
    this.born.needsUpdate = true;
    const u = this.cracks.material.uniforms, stay = this.state === 'fly' ? 1 : Math.max(0, 1 - this.since / 1.3);
    u.uT.value = this.age;
    u.uK.value = stay;
    for (let i = 0; i < CRACKS * 2; i++) {
      const c = i >> 1, up = this.age - this.born.getX(c), rise = up <= 0 ? 0 : (1 - Math.exp(-up * 22)) * stay;
      this.cracks.getMatrixAt(c, _m);
      _p.setFromMatrixPosition(_m);
      const lean = ((i * 37) % 11) / 11 - 0.5;
      _p.z += (i % 2 ? 1 : -1) * 0.22 * h;
      _q.setFromEuler(new THREE.Euler((i % 2 ? 1 : -1) * 0.4, lean * 3, 0.35 + lean * 0.5));
      this.spikes.setMatrixAt(i, _m.compose(_p, _q, _s.set(0.24 * h, Math.max(0.001, (0.8 + 0.6 * (lean + 0.5) + 0.7 * (c / CRACKS)) * h * rise), 0.24 * h)));
    }
    this.spikes.instanceMatrix.needsUpdate = true;
  }
}
const CRESCENT = crescent(), PLANE = new THREE.PlaneGeometry(1, 1), BALL = new THREE.IcosahedronGeometry(1, 2);
const TUBE = new THREE.CylinderGeometry(1, 1, 1, 24, 1, true).translate(0, 0.5, 0), SPIKE = new THREE.ConeGeometry(1, 1, 5).translate(0, 0.45, 0);
const ROCK = new THREE.MeshStandardMaterial({ color: 0x2c2624, roughness: 0.85, emissive: HOT, emissiveIntensity: 0.22, flatShading: true });

/** All the strikes there can be at once: one for each mech of a full squad. */
export class Onslaught {
  readonly group = new THREE.Group();
  private pool: Strike[];
  /** Launched so far, by form, for the checks. */
  readonly fired: Partial<Record<StrikeForm, number>> = {};
  constructor(fx: VfxDirector) {
    this.pool = Array.from({ length: 6 }, () => new Strike(fx));
    this.group.add(...this.pool.map((s) => s.group));
  }
  launch(form: StrikeForm, from: () => THREE.Vector3, to: THREE.Vector3, seconds: number, look: StrikeLook, limit = 1, side = 1): Strike {
    const s = this.pool.find((x) => !x.busy) ?? this.pool[0];
    s.fire(form, from, to, seconds, look, limit, side);
    this.fired[form] = (this.fired[form] ?? 0) + 1;
    return s;
  }
  get flying() {
    return this.pool.filter((s) => s.busy);
  }
  /** Everything visible for one draw, so its shaders are built before the first attack. */
  prime(on: boolean) {
    for (const o of this.pool[0].parts) o.visible = on;
  }
  update(dt: number, camera: THREE.Camera) {
    for (const s of this.pool) s.update(dt, camera);
  }
  clear() {
    for (const s of this.pool) s.clear();
  }
}
