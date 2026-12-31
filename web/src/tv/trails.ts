// Where a mech has just been, in its own colour: a ribbon that hangs in the air for a second behind a
// dash or a drop, and a ring under it when it stops. Both run on real time: they are there to be followed.
import * as THREE from 'three';

const POINTS = 48;

class Ribbon {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private at: THREE.Vector3[] = [];
  private born: number[] = [];
  private pos = new Float32Array(POINTS * 6);
  private k = new Float32Array(POINTS * 2);
  /** Still being drawn out behind something. */
  live = false;
  width = 0.2;
  life = 1;
  id = -1;

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aK', new THREE.BufferAttribute(this.k, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSide', new THREE.BufferAttribute(new Float32Array(Array.from({ length: POINTS * 2 }, (_, i) => (i % 2 ? -1 : 1))), 1));
    g.setIndex(Array.from({ length: POINTS - 1 }, (_, i) => [i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2]).flat());
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { uC: { value: new THREE.Color() } },
      vertexShader: `attribute float aK; attribute float aSide; varying float vK; varying float vS; varying float vD; void main() { vK = aK; vS = aSide; vec4 mv = modelViewMatrix * vec4(position, 1.0); vD = -mv.z; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vK; varying float vS; varying float vD; uniform vec3 uC;
        void main() { float e = 1.0 - abs(vS); float core = smoothstep(0.62, 1.0, e);
          gl_FragColor = vec4((uC * smoothstep(0.0, 0.7, e) * 0.62 + mix(uC, vec3(1.0), 0.5) * core * 0.55) * vK * smoothstep(0.8, 2.6, vD), 1.0); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 15;
    this.mesh.visible = false;
  }
  begin(id: number, color: THREE.ColorRepresentation, width: number, life: number) {
    this.id = id;
    this.live = true;
    this.width = width;
    this.life = life;
    this.at = [];
    this.born = [];
    this.mesh.material.uniforms.uC.value.set(color);
  }
  add(p: THREE.Vector3, now: number) {
    const last = this.at[this.at.length - 1];
    if (last && last.distanceTo(p) < this.width * 0.35) return;
    this.at.push(p.clone());
    this.born.push(now);
    if (this.at.length > POINTS) (this.at.shift(), this.born.shift());
  }
  get age() {
    return this.born[0] ?? Infinity;
  }
  update(now: number, eye: THREE.Vector3) {
    while (this.born.length && now - this.born[0] > this.life) (this.at.shift(), this.born.shift());
    const n = this.at.length;
    this.mesh.visible = n > 1;
    if (n < 2) return;
    for (let i = 0; i < POINTS; i++) {
      const j = Math.min(i, n - 1), p = this.at[j];
      _a.copy(this.at[Math.min(n - 1, j + 1)]).sub(this.at[Math.max(0, j - 1)]);
      _b.copy(eye).sub(p).cross(_a).normalize().multiplyScalar(this.width * (0.35 + 0.65 * (j / (n - 1))));
      this.pos.set([p.x + _b.x, p.y + _b.y, p.z + _b.z, p.x - _b.x, p.y - _b.y, p.z - _b.z], i * 6);
      const k = Math.max(0, 1 - (now - this.born[j]) / this.life);
      this.k[i * 2] = this.k[i * 2 + 1] = k * k;
    }
    this.mesh.geometry.getAttribute('position').needsUpdate = true;
    this.mesh.geometry.getAttribute('aK').needsUpdate = true;
  }
}

export class Trails {
  readonly group = new THREE.Group();
  private ribbons = Array.from({ length: 12 }, () => new Ribbon());
  private rings = Array.from({ length: 6 }, () => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
      uniforms: { uC: { value: new THREE.Color() }, uT: { value: 0 } },
      vertexShader: `varying vec2 vP; void main() { vP = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec2 vP; uniform vec3 uC; uniform float uT;
        void main() { float r = length(vP); float R = mix(0.45, 0.92, 1.0 - pow(1.0 - uT, 3.0));
          float rim = exp(-pow((r - R) * 26.0, 2.0)) + 0.55 * exp(-pow((r - 0.45) * 34.0, 2.0));
          gl_FragColor = vec4(uC * (rim * 1.5 + 0.22 * smoothstep(0.6, 0.0, r)) * (1.0 - uT * uT), 1.0); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    }));
    m.visible = false;
    m.renderOrder = 5;
    return { m, t: 1, s: 1 };
  });
  private now = 0;
  /** Rings and ribbons shown so far (for the checks). */
  drawn = { ribbons: 0, rings: 0 };

  constructor() {
    this.group.add(...this.ribbons.map((r) => r.mesh), ...this.rings.map((r) => r.m));
  }
  /** Start a ribbon behind `id`; feed it with `follow` and let go of it with `cut`. */
  start(id: number, color: THREE.ColorRepresentation, width: number, life = 1) {
    this.cut(id);
    const r = this.ribbons.find((x) => !x.live && !x.mesh.visible) ?? this.ribbons.filter((x) => !x.live).sort((a, b) => a.age - b.age)[0];
    if (!r) return;
    r.begin(id, color, width, life);
    this.drawn.ribbons++;
  }
  follow(id: number, p: THREE.Vector3) {
    this.ribbons.find((r) => r.live && r.id === id)?.add(p, this.now);
  }
  cut(id: number) {
    for (const r of this.ribbons) if (r.id === id) r.live = false;
  }
  /** Let go of it and have it gone in `seconds`. */
  snuff(id: number, seconds = 0.12) {
    for (const r of this.ribbons) if (r.id === id) {
      r.live = false;
      r.life = Math.min(r.life, seconds);
    }
  }
  /** A ring of its colour under a mech, for `seconds`. */
  ring(at: THREE.Vector3, size: number, color: THREE.ColorRepresentation, seconds = 0.8) {
    const r = this.rings.find((x) => x.t >= 1) ?? this.rings[0];
    r.t = 0;
    r.s = seconds;
    r.m.position.copy(at).setY(0.07);
    r.m.scale.setScalar(size);
    (r.m.material as THREE.ShaderMaterial).uniforms.uC.value.set(color);
    this.drawn.rings++;
  }
  clear() {
    for (const r of this.ribbons) {
      r.live = false;
      r.mesh.visible = false;
    }
    for (const r of this.rings) r.t = 1;
  }
  update(dtReal: number, eye: THREE.Vector3) {
    this.now += dtReal;
    for (const r of this.ribbons) if (r.live || r.mesh.visible) r.update(this.now, eye);
    for (const r of this.rings) {
      r.t = Math.min(1, r.t + dtReal / r.s);
      r.m.visible = r.t < 1;
      (r.m.material as THREE.ShaderMaterial).uniforms.uT.value = r.t;
    }
  }
}
const _a = new THREE.Vector3(), _b = new THREE.Vector3();
