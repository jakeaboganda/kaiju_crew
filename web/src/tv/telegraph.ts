// Who is aiming at whom. The Kaiju paints the mech it is about to hit with a crimson beam from its eyes;
// a mech that has committed points a thread of its own colour at what it is going for; a mech that is
// down stands under a cyan beacon that flares when its pilot calls.
import * as THREE from 'three';

type Beam = THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
const UP = new THREE.Vector3(0, 1, 0);
const _d = new THREE.Vector3();

function beam(): Beam {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 12, 1, true).translate(0, 0.5, 0), new THREE.ShaderMaterial({
    uniforms: { uC: { value: new THREE.Color() }, uK: { value: 0 }, uCore: { value: 0 }, uT: { value: 0 }, uLen: { value: 1 }, /** dashes per unit, 0 = solid */ uDash: { value: 0 }, /** fades out along its length */ uFade: { value: 0 } },
    vertexShader: /* glsl */ `varying vec2 vUv; varying float vN; void main() { vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz))); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `varying vec2 vUv; varying float vN; uniform vec3 uC; uniform float uK, uCore, uT, uLen, uDash, uFade;
      void main() {
        float z = vUv.y * uLen;
        float run = uDash > 0.0 ? smoothstep(0.42, 0.5, abs(fract(z * uDash - uT * 1.6) - 0.5)) : 0.78 + 0.22 * sin(z * 5.0 - uT * 26.0);
        float body = pow(vN, 2.2), core = pow(vN, 9.0);
        gl_FragColor = vec4((uC * body + mix(uC, vec3(1.0), 0.75) * uCore * core) * run * uK * mix(1.0, pow(1.0 - vUv.y, 1.6), uFade), 1.0);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide, fog: false,
  }));
  m.visible = false;
  m.frustumCulled = false;
  m.renderOrder = 17;
  return m;
}

export interface Lock { from: THREE.Vector3; to: THREE.Vector3; /** 0..1: how close the blow is */ k: number }
export interface Aim { from: THREE.Vector3; to: THREE.Vector3; color: string }
export interface Fallen { pilot: number; at: THREE.Vector3; h: number }

export class Telegraph {
  readonly group = new THREE.Group();
  private locks = Array.from({ length: 8 }, beam);
  private aims = Array.from({ length: 6 }, beam);
  private poles = Array.from({ length: 6 }, beam);
  private pings = new Map<number, number>();
  private t = 0;
  /** How many of each are lit, for the checks. */
  lit = { locks: 0, aims: 0, beacons: 0 };

  constructor() {
    this.group.add(...this.locks, ...this.aims, ...this.poles);
  }
  ping(pilot: number) {
    this.pings.set(pilot, 1);
  }

  private lay(m: Beam, from: THREE.Vector3, to: THREE.Vector3, r: number, color: THREE.ColorRepresentation, k: number, core: number, dash = 0, fade = 0) {
    const len = from.distanceTo(to);
    m.visible = k > 0.005 && len > 0.05;
    if (!m.visible) return;
    m.position.copy(from);
    m.quaternion.setFromUnitVectors(UP, _d.copy(to).sub(from).divideScalar(len));
    m.scale.set(r, len, r);
    const u = m.material.uniforms;
    u.uC.value.set(color);
    u.uK.value = k;
    u.uCore.value = core;
    u.uT.value = this.t;
    u.uLen.value = len;
    u.uDash.value = dash;
    u.uFade.value = fade;
  }

  /** Real time throughout: these are instruments, and they keep running while the world is slowed. */
  update(dtReal: number, locks: Lock[], aims: Aim[], fallen: Fallen[]) {
    this.t += dtReal;
    const beat = 0.72 + 0.28 * Math.sin(this.t * 7.5);
    this.locks.forEach((m, i) => {
      const l = locks[i];
      if (!l) return void (m.visible = false);
      this.lay(m, l.from, l.to, 0.085 + 0.05 * l.k * beat, 0xff1408, (1.15 + 0.7 * l.k) * beat, 0.8);
    });
    this.aims.forEach((m, i) => {
      const a = aims[i];
      if (!a) return void (m.visible = false);
      this.lay(m, a.from, a.to, 0.03, a.color, 0.75, 0.8, 1.1);
    });
    this.poles.forEach((m, i) => {
      const f = fallen[i];
      if (!f) return void (m.visible = false);
      const flare = this.pings.get(f.pilot) ?? 0;
      this.lay(m, f.at, _p.copy(f.at).setY(f.at.y + f.h * (3.4 + 7 * flare)), f.h * (0.09 + 0.2 * flare), 0x18d8f0, 0.45 + 0.25 * beat + 1.4 * flare, 0.8 + flare, 0, 1);
    });
    for (const [k, v] of this.pings) {
      if (v - dtReal / 1.6 <= 0) this.pings.delete(k);
      else this.pings.set(k, v - dtReal / 1.6);
    }
    this.lit = { locks: Math.min(8, locks.length), aims: Math.min(6, aims.length), beacons: Math.min(6, fallen.length) };
  }
}
const _p = new THREE.Vector3();
