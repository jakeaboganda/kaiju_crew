// What an attack writes on the wet concrete: the lane it is coming down while it is still being wound up,
// and the hole it leaves where it landed.
import * as THREE from 'three';

const LANES = 6, SCARS = 6, FADE = 6;
const flat = (frag: string, order: number, blending: THREE.Blending) => {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uK: { value: 0 }, uLock: { value: 0 }, uLong: { value: 1 }, uC: { value: new THREE.Color(0xff2414) }, uSeed: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec2 vUv; uniform float uT, uK, uLock, uLong, uSeed; uniform vec3 uC;\n${frag}`,
    transparent: true, depthWrite: false, fog: false, blending, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  m.visible = m.frustumCulled = false;
  m.renderOrder = order;
  return m;
};
// uv.x runs from the Kaiju (0) to the mark (1); uLong is its length in widths.
const LANE = /* glsl */ `void main() {
  float y = abs(vUv.y - 0.5) * 2.0, x = vUv.x * uLong;
  float rail = smoothstep(0.86, 0.9, y) * smoothstep(1.0, 0.96, y);
  float s = fract(x * 1.1 + y * 0.42 - uT * 2.4), chev = smoothstep(0.0, 0.05, s) * smoothstep(0.34, 0.28, s) * step(y, 0.72);
  float drawn = smoothstep(uLock * 1.6, uLock * 1.6 - 0.12, vUv.x), ends = smoothstep(0.0, 0.12, vUv.x);
  float a = (0.13 + 0.85 * rail + 0.62 * chev) * drawn * ends * uK * (0.8 + 0.2 * sin(uT * 22.0));
  gl_FragColor = vec4(uC * a, 1.0); }`;
const LOCK = /* glsl */ `void main() {
  vec2 p = (vUv - 0.5) * 2.0; float r = length(p), a = atan(p.y, p.x), w = mix(0.96, 0.6, uLock);
  float ring = smoothstep(0.05, 0.02, abs(r - w)), gap = step(0.22, abs(fract((a + uT * 1.4) / 6.2832 * 4.0) - 0.5));
  float inner = smoothstep(0.035, 0.012, abs(r - 0.47)), tick = step(abs(fract(a / 6.2832 * 4.0 + 0.5) - 0.5), 0.02) * step(0.3, r) * step(r, 0.6);
  float on = (ring * gap * 1.2 + inner * 0.8 + tick + 0.1 * step(r, 0.47)) * uK * (0.8 + 0.2 * sin(uT * 22.0));
  gl_FragColor = vec4(uC * on, 1.0); }`;
const SCAR = /* glsl */ `float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y); }
  void main() {
    vec2 p = (vUv - 0.5) * 2.0; float r = length(p), a = atan(p.y, p.x), n = n2(p * 4.0 + uSeed);
    float bowl = smoothstep(0.75, 0.15, r + 0.35 * (n - 0.5));
    float ray = smoothstep(0.93, 1.0, sin(a * 7.0 + uSeed + 3.0 * n2(vec2(r * 5.0, uSeed)))) * smoothstep(0.95, 0.4, r + 0.3 * n);
    float ember = (smoothstep(0.55, 0.8, n) * bowl + ray * 0.8) * exp(-uT * 0.9);
    gl_FragColor = vec4(uC * ember * 1.4 + vec3(0.012), max(bowl * 0.86, ray * 0.8) * uK); }`;

const _v = new THREE.Vector3();
export class PierMarks {
  readonly group = new THREE.Group();
  private lanes = Array.from({ length: LANES }, () => ({ lane: flat(LANE, 4, THREE.AdditiveBlending), lock: flat(LOCK, 4, THREE.AdditiveBlending), on: false }));
  private scars = Array.from({ length: SCARS }, () => ({ mesh: flat(SCAR, 3, THREE.NormalBlending), t: FADE }));
  /** Scars turn with the pier they are in; `ground` is what turns. */
  constructor(private ground: THREE.Object3D) {
    this.group.add(...this.lanes.flatMap((l) => [l.lane, l.lock]));
    ground.add(...this.scars.map((s) => s.mesh));
  }
  /** From under the Kaiju to a mech's feet; the lock closes over `seconds`. */
  mark(i: number, from: THREE.Vector3, to: THREE.Vector3, h: number) {
    const l = this.lanes[i];
    if (!l) return;
    const d = _v.copy(to).sub(from).setY(0), len = d.length();
    l.on = true;
    l.lane.position.copy(from).addScaledVector(d, 0.5).setY(0.03);
    l.lane.rotation.y = Math.atan2(-d.z, d.x);
    l.lane.scale.set(len, 1, 1.15 * h);
    l.lane.material.uniforms.uLong.value = len / (1.15 * h);
    l.lock.position.copy(to).setY(0.035);
    l.lock.scale.setScalar(2.5 * h);
    for (const m of [l.lane, l.lock]) m.material.uniforms.uLock.value = 0;
  }
  release() {
    for (const l of this.lanes) l.on = false;
  }
  /** Lanes lit now, and scars still showing. */
  get state() {
    return { lanes: this.lanes.filter((l) => l.on).length, scars: this.scars.filter((s) => s.t < FADE).length };
  }
  scar(at: THREE.Vector3, size: number, color: THREE.ColorRepresentation) {
    const s = this.scars.reduce((a, b) => (b.t > a.t ? b : a));
    s.t = 0;
    this.ground.worldToLocal(s.mesh.position.copy(at).setY(0.025));
    s.mesh.scale.setScalar(size);
    s.mesh.rotation.y = Math.random() * 6.28;
    s.mesh.material.uniforms.uC.value.set(color);
    s.mesh.material.uniforms.uSeed.value = Math.random() * 40;
  }
  prime(on: boolean) {
    for (const m of [this.lanes[0].lane, this.lanes[0].lock, this.scars[0].mesh]) m.visible = on;
  }
  update(dtReal: number, dt: number) {
    for (const l of this.lanes) for (const m of [l.lane, l.lock]) {
      const u = m.material.uniforms;
      u.uT.value += dtReal;
      u.uLock.value = Math.min(1, u.uLock.value + dt / 0.55);
      u.uK.value += ((l.on ? 1 : 0) - u.uK.value) * Math.min(1, dtReal * (l.on ? 18 : 11));
      m.visible = u.uK.value > 0.02;
    }
    for (const s of this.scars) {
      s.t += dt;
      const u = s.mesh.material.uniforms;
      u.uT.value = s.t;
      u.uK.value = 1 - THREE.MathUtils.smoothstep(s.t, FADE * 0.35, FADE);
      s.mesh.visible = s.t < FADE;
    }
  }
  clear() {
    this.release();
    for (const s of this.scars) s.t = FADE;
  }
}
