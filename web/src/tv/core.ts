// The Core in the creature's chest. While a weak point holds it is shut behind overlapping plates with
// barely a seam of heat between them, and the light inside does not exist. When the last one goes the
// plates are blown off and it burns out of the hole.
import * as THREE from 'three';
import { applyPaint, type Paint } from './paint';

const LEAVES = 6;

export class CoreRig {
  /** Local +Z faces out of the chest; one unit is the width of the cavity. */
  readonly group = new THREE.Group();
  readonly plates: THREE.Mesh[] = [];
  private seal = new THREE.Group();
  private emitter: THREE.Mesh<THREE.IcosahedronGeometry, THREE.MeshBasicMaterial>;
  private glow: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private seam: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  private maw: THREE.Mesh<THREE.TorusGeometry, THREE.MeshStandardMaterial>;
  readonly light = new THREE.PointLight(0xffffff, 0, 1, 1.6);
  private color = new THREE.Color();
  open = false;
  /** 0..1 as it comes up, and a flare on top of it as the plates go. */
  private rise = 0;
  private flare = 0;
  private t = 0;

  constructor(readonly size: number, color: THREE.ColorRepresentation, hide: THREE.Color, paint: Paint | null) {
    this.color.set(color);
    const plate = new THREE.MeshStandardMaterial({ color: hide.clone().multiplyScalar(0.16).lerp(new THREE.Color(0x23262b), 0.55), roughness: 0.24, metalness: 0.25, flatShading: true, side: THREE.DoubleSide });
    if (paint) applyPaint(plate, paint);
    for (let i = 0; i < LEAVES; i++) {
      // Leaves of a shallow dome, each lapping over the next, with a raised spine.
      const g = new THREE.SphereGeometry(1, 5, 5, (i / LEAVES) * Math.PI * 2, (Math.PI * 2 / LEAVES) * 0.95, 0.02, 1.2).rotateX(Math.PI / 2);
      const pos = g.getAttribute('position');
      const mid = ((i + 0.475) / LEAVES) * Math.PI * 2, spine = Math.atan2(-Math.sin(mid), -Math.cos(mid));
      for (let v = 0; v < pos.count; v++) {
        const x = pos.getX(v), y = pos.getY(v), a = Math.atan2(y, x) - spine;
        const off = Math.abs(Math.atan2(Math.sin(a), Math.cos(a)));
        pos.setZ(v, (pos.getZ(v) - 0.36) * 0.5 + 0.1 * Math.hypot(x, y) * Math.max(0, 1 - off * 2.4) + 0.03 * (i % 2));
      }
      g.computeVertexNormals();
      g.computeBoundingBox();
      const c = g.boundingBox!.getCenter(new THREE.Vector3());
      g.translate(-c.x, -c.y, -c.z);
      const m = new THREE.Mesh(g, plate);
      m.position.copy(c);
      m.userData.home = c.clone();
      m.castShadow = true;
      this.plates.push(m);
      this.seal.add(m);
    }
    this.seam = new THREE.Mesh(new THREE.CircleGeometry(0.86, 24), new THREE.MeshBasicMaterial({ color: 0x000000 }));
    this.seam.position.z = 0.02;
    this.seal.add(this.seam);
    this.maw = new THREE.Mesh(new THREE.TorusGeometry(0.78, 0.17, 6, 13), new THREE.MeshStandardMaterial({ color: 0x0c0a0b, roughness: 0.5, emissive: this.color, emissiveIntensity: 0, flatShading: true }));
    this.emitter = new THREE.Mesh(new THREE.IcosahedronGeometry(0.56, 1), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    this.emitter.scale.z = 0.7;
    this.glow = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 4.6), new THREE.ShaderMaterial({
      uniforms: { uC: { value: this.color }, uK: { value: 0 } },
      vertexShader: `varying vec2 vP; void main() { vP = uv * 2.0 - 1.0; vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0); float s = length(modelMatrix[0].xyz); mv.xy += position.xy * s; mv.z += 0.7 * s; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying vec2 vP; uniform vec3 uC; uniform float uK; void main() { float d = length(vP); float a = pow(max(0.0, 1.0 - d), 2.8); gl_FragColor = vec4(uC * a * uK, 1.0); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    }));
    this.glow.renderOrder = 14;
    this.group.add(this.seal, this.maw, this.emitter, this.glow, this.light);
    this.group.scale.setScalar(size);
    this.light.distance = size * 16;
    this.shut();
  }
  /** The creature's own chest covers it: nothing of the stand-in seal may show through. */
  buried() {
    this.seam.visible = false;
    for (const p of this.plates) p.visible = false;
  }
  shut() {
    this.open = false;
    this.rise = this.flare = 0;
    this.show();
  }
  /** Already open when this display first sees it. */
  bare() {
    this.open = true;
    this.rise = 1;
    this.seal.visible = false;
    this.show();
  }
  /** The plates have gone: it erupts. */
  burst() {
    this.open = true;
    this.flare = 1;
    this.seal.visible = false;
    this.show();
  }
  private show() {
    this.emitter.visible = this.glow.visible = this.maw.visible = this.open;
    if (!this.open) {
      this.seal.visible = true;
      this.light.intensity = 0;
    }
  }
  at(out = new THREE.Vector3()) {
    return this.group.localToWorld(out.set(0, 0, 0.3));
  }
  /** Which way out of the chest is. */
  out(out = new THREE.Vector3()) {
    return out.set(0, 0, 1).transformDirection(this.group.matrixWorld);
  }
  update(dt: number, ember: number) {
    this.t += dt;
    if (!this.open) {
      // Heat breathing behind the plates, never enough to read as a light.
      this.seam.material.color.copy(this.color).multiplyScalar((0.16 + 0.09 * Math.sin(this.t * 2.2)) * ember);
      return;
    }
    this.rise = Math.min(1, this.rise + dt / 0.55);
    this.flare = Math.max(0, this.flare - dt / 0.9);
    // Two beats and a rest, like a heart.
    const p = (this.t * 1.15) % 1, beat = Math.exp(-((p - 0.1) ** 2) / 0.004) + 0.6 * Math.exp(-((p - 0.32) ** 2) / 0.005);
    const k = this.rise * (0.75 + 0.4 * beat + 0.9 * this.flare) * ember;
    this.emitter.scale.set(1, 1, 0.7).multiplyScalar((0.35 + 0.65 * this.rise) * (1 + 0.07 * beat));
    this.emitter.material.color.copy(this.color).lerp(_white, 0.45).multiplyScalar(1.25 * k);
    this.glow.material.uniforms.uK.value = 0.55 * k;
    this.maw.material.emissiveIntensity = 0.8 * k;
    this.light.color.copy(this.color);
    this.light.intensity = 9 * this.size * k;
  }
  dispose() {
    this.group.removeFromParent();
    for (const p of this.plates) p.removeFromParent();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose?.();
    });
    for (const p of this.plates) p.geometry.dispose();
  }
}
const _white = new THREE.Color(0xffffff);
