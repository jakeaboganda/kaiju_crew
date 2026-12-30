// The hardware behind the station moves: missiles on curved tracks, rail shots, lightning that crawls
// over the ground, and the beam and lance that come down from orbit. Poses live in rig.ts, timing in main.ts.
import * as THREE from 'three';
import { Arc } from './TitanPower';
import type { VfxDirector } from './VfxDirector';
import type { Vfx } from './particles';

const UP = new THREE.Vector3(0, 1, 0);
const CHARCOAL = new THREE.Color(0x17181c), STEEL_SMOKE = new THREE.Color(0x3b3d42);
const rand = (a: number, b: number) => a + Math.random() * (b - a);

interface Missile { a: THREE.Vector3; c: THREE.Vector3; at: () => THREE.Vector3; miss: THREE.Vector3; t: number; dur: number; owed: number; hit: (p: THREE.Vector3) => void }
type Shaft = THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;

/** A round shaft of light, brightest through its middle, along +Y from its base. */
function shaft(): Shaft {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 24, 1, true).translate(0, 0.5, 0), new THREE.ShaderMaterial({
    uniforms: { uC: { value: new THREE.Color() }, uK: { value: 0 }, uCore: { value: 0 }, uT: { value: 0 } },
    vertexShader: /* glsl */ `varying vec2 vUv; varying float vN; void main() { vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz))); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `varying vec2 vUv; varying float vN; uniform vec3 uC; uniform float uK, uCore, uT;
      void main() { float body = pow(vN, 1.8); float run = 0.85 + 0.15 * sin(vUv.y * 90.0 - uT * 60.0);
        gl_FragColor = vec4((uC * body * run + vec3(1.0) * uCore * pow(vN, 7.0)) * uK * smoothstep(1.0, 0.8, vUv.y), 1.0); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
  }));
  m.visible = false;
  m.frustumCulled = false;
  m.renderOrder = 17;
  return m;
}

export class StationMoves {
  readonly group = new THREE.Group();
  private missiles: Missile[] = [];
  private shells: THREE.InstancedMesh;
  private rails = [shaft(), shaft()].map((mesh) => ({ mesh, t: 9 }));
  private sky = shaft();
  private lance = shaft();
  private skyT = 9;
  private skyFor = 0;
  private lanceT = 9;
  private arcs = Array.from({ length: 9 }, () => new Arc());
  private surge: { from: () => THREE.Vector3; to: () => THREE.Vector3; left: number; owed: number } | null = null;
  private time = 0;
  /** The hardware is a mech's, so it is a fraction of the size of what it is thrown at. */
  size = 1;
  readonly fired = { missiles: 0, rails: 0, lances: 0, surges: 0 };

  constructor(private fx: VfxDirector, private soft: Vfx) {
    this.shells = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.1, 0.42, 3, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.15, 0.7) }), 16);
    this.shells.frustumCulled = false;
    this.shells.count = 0;
    this.group.add(this.shells, this.sky, this.lance, ...this.rails.map((r) => r.mesh), ...this.arcs.map((a) => a.line));
  }

  /** One missile out of a pod: up and out, then over and down into the target. */
  missile(from: THREE.Vector3, side: number, at: () => THREE.Vector3, seconds: number, hit: (p: THREE.Vector3) => void) {
    const to = at();
    const c = from.clone().lerp(to, 0.38).add(new THREE.Vector3(rand(-0.6, 0.6), rand(5, 7.5), side * rand(3, 5.5)));
    this.missiles.push({ a: from.clone(), c, at, miss: new THREE.Vector3(rand(-0.7, 0.7), rand(-0.8, 0.8), rand(-0.5, 0.7)), t: 0, dur: seconds, owed: 0, hit });
    this.fired.missiles++;
    this.fx.sparks.emit(from, { count: 14, speed: 9 * this.size, dir: UP, spread: 0.6, life: 0.4 });
    this.fx.plume(from, new THREE.Vector3(-0.6, 0.3, 0), 2, 0.6 * this.size, STEEL_SMOKE, 0.5, 0.4, 1.4);
  }

  /** A slug from a shoulder rail: there before the eye can follow, leaving a hot line in the air. */
  rail(i: number, from: THREE.Vector3, to: THREE.Vector3) {
    const r = this.rails[i % 2], d = to.clone().sub(from);
    r.t = 0;
    r.mesh.position.copy(from);
    r.mesh.quaternion.setFromUnitVectors(UP, d.clone().normalize());
    r.mesh.scale.set(0.2 * this.size, d.length(), 0.2 * this.size);
    r.mesh.material.uniforms.uC.value.setRGB(1.5, 0.75, 0.3);
    r.mesh.material.uniforms.uCore.value = 1.6;
    this.fired.rails++;
    this.soft.flash(from, 0xffc890, 40 * this.size, 0.18);
    this.fx.sparks.emit(from, { count: 30, speed: 24 * this.size, dir: d.normalize(), spread: 0.35, life: 0.35 });
    this.fx.plume(from, d.clone().negate().addScaledVector(UP, 0.4), 4, 0.8 * this.size, CHARCOAL, 0.6, 0.5, 2);
  }

  /** Lightning from the Titan into the target for `seconds`, crawling along the ground on its way. */
  arc(from: () => THREE.Vector3, to: () => THREE.Vector3, seconds: number) {
    this.surge = { from, to, left: seconds, owed: 1 };
    this.fired.surges++;
  }

  /** A thin line down from orbit that says "there". */
  designate(at: THREE.Vector3, seconds: number) {
    this.sky.position.copy(at).setY(0.05);
    this.skyT = 0;
    this.skyFor = seconds;
  }

  /** …and what follows it down. */
  strike(at: THREE.Vector3) {
    this.lance.position.copy(at).setY(0.05);
    this.lanceT = 0;
    this.fired.lances++;
    this.soft.flash(at, 0x9fe9ff, 60, 0.5);
    this.fx.sparks.emit(at, { count: 150, speed: 24, dir: UP, spread: 0.85, life: 0.9, width: 0.07 });
    this.fx.ring(at.clone().setY(0.16), 13, 0.6, 0x7fd8f0);
    this.fx.ring(at.clone().setY(0.2), 7, 0.35, 0xe6fbff);
  }

  clear() {
    this.missiles = [];
    this.shells.count = 0;
    this.surge = null;
    this.skyT = this.lanceT = 9;
    for (const r of this.rails) r.t = 9;
    for (const m of [this.sky, this.lance, ...this.rails.map((r) => r.mesh), ...this.arcs.map((a) => a.line)]) m.visible = false;
  }

  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private one = new THREE.Vector3(1, 1, 1);
  update(dt: number, camera: THREE.Camera) {
    this.time += dt;
    const point = (x: Missile, t: number, out: THREE.Vector3) => {
      const to = x.at().add(x.miss), k = 1 - t;
      return out.set(0, 0, 0).addScaledVector(x.a, k * k).addScaledVector(x.c, 2 * k * t).addScaledVector(to, t * t);
    };
    const p = new THREE.Vector3(), n = new THREE.Vector3();
    this.missiles = this.missiles.filter((x) => {
      x.t += dt / x.dur;
      if (x.t < 1) return true;
      x.hit(point(x, 1, p).clone());
      return false;
    });
    this.missiles.slice(0, 16).forEach((x, i) => {
      // Slow off the rail, then the motor takes it.
      const t = x.t * x.t * (0.45 + 0.55 * x.t);
      point(x, t, p);
      point(x, Math.min(1, t + 0.03), n).sub(p).normalize();
      this.shells.setMatrixAt(i, this.m.compose(p, this.q.setFromUnitVectors(UP, n), this.one.setScalar(this.size)));
      x.owed += dt * 70;
      for (; x.owed >= 1; x.owed--) this.fx.smoke.emit(p, n.clone().multiplyScalar(-1.5), STEEL_SMOKE, { size: 0.32 * this.size, grow: 3, life: 1.1, alpha: 0.5, rise: 0.4, heat: 0.7 });
      if (Math.random() < dt * 60) this.fx.sparks.emit(p, { count: 3, speed: 7, dir: n.clone().negate(), spread: 0.3, life: 0.3 });
    });
    this.shells.count = Math.min(16, this.missiles.length);
    this.shells.instanceMatrix.needsUpdate = true;

    const show = (m: Shaft, k: number) => {
      m.visible = k > 0.01;
      m.material.uniforms.uK.value = k;
      m.material.uniforms.uT.value = this.time;
    };
    for (const r of this.rails) show(r.mesh, Math.max(0, 1 - (r.t += dt) / 0.16));

    this.skyT += dt;
    const on = this.skyT < this.skyFor + 0.15;
    this.sky.scale.set(0.16 + 0.03 * Math.sin(this.time * 40), 90, 0.16);
    this.sky.material.uniforms.uC.value.setRGB(0.1, 1.1, 1.5);
    this.sky.material.uniforms.uCore.value = 0.7;
    show(this.sky, on ? Math.min(1, this.skyT / 0.06) * (this.skyT > this.skyFor ? 1 - (this.skyT - this.skyFor) / 0.15 : 1) : 0);

    this.lanceT += dt;
    const w = Math.max(0, 1 - this.lanceT / 0.42);
    this.lance.scale.set(0.16 + 0.5 * w * w, 90, 0.16 + 0.5 * w * w);
    this.lance.material.uniforms.uC.value.setRGB(0.25, 0.85, 1.25);
    this.lance.material.uniforms.uCore.value = 2.2;
    show(this.lance, w > 0 ? Math.pow(w, 0.6) * 1.3 : 0);

    for (const a of this.arcs) a.update(dt);
    if (this.surge && dt > 0) {
      const s = this.surge;
      s.left -= dt;
      s.owed += dt * 26;
      for (; s.owed >= 1; s.owed--) {
        const from = s.from(), to = s.to();
        const free = this.arcs.filter((a) => !a.line.visible);
        // Two through the air, two over the paving that climb it at the far end.
        const lens = camera.position.clone().sub(to).normalize();
        for (const [i, a] of free.slice(0, 4).entries()) {
          if (i < 2) a.strike(from, to.clone().addScaledVector(lens, 0.8), camera, 0.15 * Math.sqrt(this.size), 0.09);
          else {
            const base = to.clone().setY(0.25).add(new THREE.Vector3(rand(-2.5, 0), 0, rand(0, 3)));
            a.strike(from.clone().setY(0.25), base, camera, 0.1 * Math.sqrt(this.size), 0.05);
          }
        }
        this.soft.flash(to, 0xffe9a8, rand(25, 60), 0.09);
        this.fx.sparks.emit(to, { count: 16, speed: 14, spread: 1, life: 0.5 });
      }
      if (s.left <= 0) this.surge = null;
    }
  }
}
