// What a played card does to the Titan during bullet-time. Each icon wakes one system on the machine:
// the blade heats, the shield emitters flare, the back thrusters light, the capacitors arc.
import * as THREE from 'three';
import type { Symbol } from '../../shared/protocol';
import type { Flight } from '../duel';
import type { TitanRig } from '../rig';
import type { VfxDirector } from './VfxDirector';
import type { Vfx } from './particles';

type System = Exclude<Symbol, 'wild'>;
const SYSTEMS: System[] = ['strike', 'shield', 'charge', 'thrust'];
const EMITTER = new THREE.Color(0.2, 0.85, 1.1);
const EXHAUST = new THREE.Color(0x4a4d52);
const ARC_SOCKETS = ['socket_station_artillery', 'socket_station_bridge', 'socket_chest', 'socket_relic_shoulder_r', 'socket_relic_shoulder_l'];
const rand = (a: number, b: number) => a + Math.random() * (b - a);

/** A forked spark between two points, redrawn a dozen times a second. */
export class Arc {
  readonly line: THREE.Mesh;
  private pos = new Float32Array(16 * 3 * 2);
  private t = 1;
  constructor(readonly color = new THREE.Color(0.95, 0.52, 0.14)) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSide', new THREE.BufferAttribute(new Float32Array(Array.from({ length: 32 }, (_, i) => (i % 2 ? -1 : 1))), 1));
    g.setIndex(Array.from({ length: 15 }, (_, i) => [i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2]).flat());
    // Only seen from a distance: one leaping past the lens would light the whole picture.
    this.line = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { uK: { value: 1 }, uC: { value: color } },
      vertexShader: `attribute float aSide; varying float vS; varying vec3 vV; void main() { vS = aSide; vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = mv.xyz; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: /* glsl */ `varying float vS; varying vec3 vV; uniform float uK; uniform vec3 uC;
        void main() {
          float a = 1.0 - abs(vS), core = smoothstep(0.55, 0.85, a);
          gl_FragColor = vec4(mix(uC * a * a, vec3(1.5, 1.35, 1.0), core) * uK * smoothstep(1.6, 4.0, length(vV)), 1.0);
        }`,
      // The brightest of what overlaps, not the sum: a dozen meeting at one point stay under the bloom's threshold.
      transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, side: THREE.DoubleSide,
    }));
    this.line.frustumCulled = false;
    this.line.renderOrder = 18;
    this.line.visible = false;
  }
  strike(a: THREE.Vector3, b: THREE.Vector3, camera: THREE.Camera, width: number, reach = 0.12) {
    const len = a.distanceTo(b);
    const side = b.clone().sub(a).cross(camera.position.clone().sub(a)).normalize();
    const p = new THREE.Vector3();
    for (let i = 0; i < 16; i++) {
      const k = i / 15;
      p.lerpVectors(a, b, k);
      if (i && i < 15) p.add(new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(len * reach * Math.sin(Math.PI * k)));
      // Passing close by the lens it stays a thread: never a sheet of light over the whole picture.
      const w = Math.min(width, p.distanceTo(camera.position) * 0.011) * Math.sin(Math.PI * Math.min(1, k + 0.05));
      this.pos.set([p.x + side.x * w, p.y + side.y * w, p.z + side.z * w, p.x - side.x * w, p.y - side.y * w, p.z - side.z * w], i * 6);
    }
    this.line.geometry.getAttribute('position').needsUpdate = true;
    this.line.visible = true;
    this.t = 0;
  }
  update(dt: number) {
    if (!this.line.visible) return;
    this.t += dt;
    (this.line.material as THREE.ShaderMaterial).uniforms.uK.value = Math.max(0, 1 - this.t / 0.11);
    if (this.t > 0.11) this.line.visible = false;
  }
}

/** Thruster exhaust: a short, tight flame with a white root. */
function flame(): THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial> {
  const geo = new THREE.CylinderGeometry(0.1, 0.42, 1, 18, 8, true).translate(0, 0.5, 0);
  const m = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uK: { value: 0 }, uBlue: { value: 0 }, uOwn: { value: 0 }, uJet: { value: new THREE.Color() } },
    vertexShader: /* glsl */ `varying vec2 vUv; varying float vN; uniform float uT; uniform float uK;
      void main() { vUv = uv; vec3 p = position; p.xz *= 1.0 + 0.12 * sin(uT * 47.0 + p.y * 14.0) * p.y;
        vec4 mv = modelViewMatrix * vec4(p, 1.0); vec3 n = normalize(normalMatrix * vec3(normal.x, 0.0, normal.z)); vN = abs(dot(n, normalize(-mv.xyz))) * smoothstep(0.8, 2.4, -mv.z); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `varying vec2 vUv; varying float vN; uniform float uK, uBlue; uniform float uOwn; uniform vec3 uJet;
      void main() { float y = 1.0 - vUv.y; vec3 c = mix(mix(vec3(0.95, 0.34, 0.08), vec3(0.16, 0.62, 1.6), uBlue), mix(vec3(1.7, 1.15, 0.6), vec3(1.7, 2.1, 2.5), uBlue), smoothstep(0.55, 1.0, y) * vN);
        if (uOwn > 0.5) c = mix(uJet, uJet * 1.4 + vec3(0.6), smoothstep(0.55, 1.0, y) * vN);
        gl_FragColor = vec4(c * pow(y, 1.5) * vN * uK, 1.0); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  }));
  m.visible = false;
  m.renderOrder = 16;
  m.frustumCulled = false;
  return m;
}

export class TitanPower {
  readonly group = new THREE.Group();
  private level: Record<System, number> = { strike: 0, shield: 0, charge: 0, thrust: 0 };
  private want: Record<System, number> = { strike: 0, shield: 0, charge: 0, thrust: 0 };
  /** A fresh card flares its system for a moment before it settles to a hum. */
  private flare: Record<System, number> = { strike: 0, shield: 0, charge: 0, thrust: 0 };
  private arcs = [new Arc(), new Arc(), new Arc()];
  private flames = [flame(), flame()];
  private time = 0;
  private boost = 0;
  private trail = 0;

  /** `jet`: a flying mech's exhaust burns in its own colour and never goes out in the field. */
  constructor(private titan: TitanRig, private vfx: VfxDirector, private soft: Vfx, private flight: Flight, private jet?: string) {
    if (jet) this.burnAs(jet);
    this.group.add(...this.arcs.map((a) => a.line), ...this.flames);
  }

  /** Its own colour of flame. */
  burnAs(jet: string) {
    this.jet = jet;
    for (const f of this.flames) {
      f.material.uniforms.uOwn.value = 1;
      f.material.uniforms.uJet.value.set(jet);
    }
  }

  /** `n` icons of one kind were just played. */
  add(symbol: Symbol, n = 1) {
    for (const s of symbol === 'wild' ? SYSTEMS : [symbol]) {
      this.want[s] = Math.min(1, this.want[s] + 0.22 * n);
      this.flare[s] = 1;
    }
  }
  /** Everything vents: the blow has landed. */
  release() {
    for (const s of SYSTEMS) this.want[s] = 0;
  }
  /** Full burn for a dash (0 = off). */
  burn(k: number, blue = false) {
    this.boost = k;
    if (k > 0) this.blue = blue ? 1 : 0;
  }
  /** The Thrusters' own move burns white-blue. */
  private blue = 0;
  get levels() {
    return { ...this.level };
  }
  at(s: System): THREE.Vector3 {
    return this.titan.anchor({ strike: 'socket_weapon_r', shield: 'socket_weapon_l', charge: 'socket_chest', thrust: 'socket_dorsal' }[s]);
  }

  /** `dt` runs with the world (flames, arcs, sparks), `dtReal` with the crew: a card lights its system at once. */
  update(dt: number, dtReal: number, camera: THREE.Camera, live: boolean) {
    this.time += dt;
    const k = {} as Record<System, number>;
    for (const s of SYSTEMS) {
      const to = live ? this.want[s] : 0;
      this.level[s] += (to - this.level[s]) * Math.min(1, dtReal * (to > this.level[s] ? 9 : 4));
      this.flare[s] = Math.max(0, this.flare[s] - dtReal * 2.2);
      k[s] = live ? Math.min(1.25, this.level[s] * 0.75 + this.flare[s] * 0.5) : this.level[s];
    }
    // Housings stay metal: a whole gauntlet lit from inside reads as a glowing slab stuck to the arm. The
    // blade carries its own light (ForearmBlade), and the shield only shows a breath of cyan.
    this.titan.setHeat('weapon:aegis', EMITTER, EMITTER, k.shield * 0.14 * (0.8 + 0.2 * Math.sin(this.time * 31)));
    if (this.flare.shield > 0.6 && Math.random() < dt * 30) this.soft.flash(this.at('shield'), 0x4fc4e8, 14, 0.12);
    if (this.flare.strike > 0.6 && Math.random() < dt * 20) this.soft.flash(this.at('strike'), 0xff7a35, 16, 0.18);
    // Capacitors: arcs jump between the shoulders and the chest.
    for (const a of this.arcs) {
      a.update(dt);
      if (k.charge > 0.04 && !a.line.visible && Math.random() < dt * 9 * k.charge) {
        const i = Math.floor(rand(0, ARC_SOCKETS.length)), j = (i + 1 + Math.floor(rand(0, ARC_SOCKETS.length - 1))) % ARC_SOCKETS.length;
        const from = this.titan.anchor(ARC_SOCKETS[i]), to = this.titan.anchor(ARC_SOCKETS[j]);
        const lens = camera.position.clone().sub(from).normalize();
        a.strike(from.addScaledVector(lens, 0.7), to.addScaledVector(lens, 0.7), camera, 0.045);
        this.soft.flash(from, 0xffdf9a, 12, 0.1);
      }
    }
    // The jetpack: idle flame in bullet-time, a shove along the ground, and a long hard burn that carries a jump.
    const fly = this.flight, lift = fly.burn;
    const burn = Math.max(k.thrust * 0.7, this.boost * 1.25, lift * 1.25, this.jet && live ? 0.34 : 0);
    const q = this.titan.group.getWorldQuaternion(new THREE.Quaternion());
    // Along the ground it pushes from behind; in a jump it stands on its exhaust, swung against the way it goes.
    const back = lift > 0 ? new THREE.Vector3(-fly.side, -1, -0.12 - fly.back) : new THREE.Vector3(0, -0.5 + 0.3 * this.boost, -1);
    back.normalize().applyQuaternion(q);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    const root = this.titan.anchor('socket_dorsal'), jets = this.titan.kit?.jets ?? [];
    const mouth = (i: number) => (jets[i] ? jets[i].getWorldPosition(new THREE.Vector3()) : root.clone().addScaledVector(right, i ? 0.75 : -0.75));
    this.flames.forEach((f, i) => {
      f.visible = burn > 0.02;
      if (!f.visible) return;
      f.position.copy(mouth(i)).addScaledVector(back, -0.1);
      f.quaternion.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, back);
      const flick = 1 + 0.12 * Math.sin(this.time * 61 + i * 2);
      const wide = 0.32 + 1.05 * burn + 0.7 * lift;
      f.scale.set(wide, (1.2 + 3.6 * burn + 2.4 * lift) * flick, wide);
      f.material.uniforms.uBlue.value = this.blue;
      f.material.uniforms.uT.value = this.time;
      f.material.uniforms.uK.value = Math.min(lift > 0 ? 0.95 : 1.4, burn * (0.6 + 0.7 * Math.min(1, burn)));
    });
    if (lift > 0.35) {
      // A trail that hangs where it has been, and the ground blown clear under it.
      this.trail += dt * 46 * lift;
      for (; this.trail >= 1; this.trail--) {
        const i = Math.random() < 0.5 ? 0 : 1;
        this.vfx.plume(mouth(i).addScaledVector(back, rand(4, 6.5)), back, 1, 0.75, EXHAUST, 0.34, 0.45, 1.5);
      }
      const drop = root.y / Math.max(0.3, -back.y);
      if (drop < 13) this.vfx.wash(root.clone().addScaledVector(back, drop), lift * (1 - drop / 13) * 2, dt);
      if (Math.random() < dt * 14) this.soft.flash(root.clone().addScaledVector(back, 2), this.jet ?? 0xffa35c, 6, 0.12);
    } else this.trail = 0;
    if (this.boost > 0.3 && Math.random() < dt * 40) this.vfx.plume(root.clone().addScaledVector(back, 3), back, 1, 0.8, new THREE.Color(0x24262b), 0.4, 0.4);
  }

  /** ⚡ discharge from the chest capacitors to a target. */
  bolt(to: THREE.Vector3, camera: THREE.Camera) {
    const from = this.at('charge');
    for (const a of this.arcs) a.strike(from, to, camera, 0.16, 0.07);
  }
}
