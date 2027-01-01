// The three materials every serious hit is made of: hot metal streaks, dirty smoke and broken chunks.
// Pooled and instanced: one draw call each.
import * as THREE from 'three';
import { unit } from './unit';

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const _d = new THREE.Vector3();

/** A cone of directions: `spread` 0 = straight along `dir`, 1 = every direction. */
export function scatterDir(dir: THREE.Vector3 | undefined, spread: number, out = new THREE.Vector3()) {
  out.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
  if (dir) out.multiplyScalar(spread).addScaledVector(dir, 1 - spread).normalize();
  return out;
}

/** Welding sparks: streaks drawn along their own velocity, cooling from white-hot through amber to dull red. */
export class HotSparks {
  readonly mesh: THREE.Mesh;
  private geo = new THREE.InstancedBufferGeometry();
  private pos: Float32Array;
  private vel: Float32Array;
  private info: Float32Array;
  private life: Float32Array;
  private max: Float32Array;
  private fall: Float32Array;
  private next = 0;

  constructor(private n = 2200) {
    this.pos = new Float32Array(n * 3);
    this.vel = new Float32Array(n * 3);
    this.info = new Float32Array(n * 3);
    this.life = new Float32Array(n);
    this.max = new Float32Array(n);
    this.fall = new Float32Array(n);
    this.geo.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    for (const [k, a] of [['aPos', this.pos], ['aVel', this.vel], ['aInfo', this.info]] as const) this.geo.setAttribute(k, new THREE.InstancedBufferAttribute(a, 3).setUsage(THREE.DynamicDrawUsage));
    this.mesh = new THREE.Mesh(this.geo, new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `attribute vec3 aPos; attribute vec3 aVel; attribute vec3 aInfo; varying float vHeat; varying vec2 vP; varying float vNear;
        void main() {
          vHeat = aInfo.x; vP = vec2(position.x, position.y);
          vec4 head = viewMatrix * vec4(aPos, 1.0);
          vec4 tail = viewMatrix * vec4(aPos - aVel * aInfo.z, 1.0);
          vec2 along = head.xy - tail.xy;
          vec2 side = length(along) > 1e-4 ? normalize(vec2(-along.y, along.x)) : vec2(1.0, 0.0);
          // One right in front of the lens would be a white sheet, not a spark.
          vNear = smoothstep(0.8, 4.0, -head.z);
          vec4 p = mix(tail, head, position.x);
          // However close it passes, a spark is a line of light and never a wedge.
          float wide = min(aInfo.y, 0.0042 * max(0.0, -head.z));
          p.xy += side * position.y * wide * step(0.001, vHeat);
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: /* glsl */ `varying float vHeat; varying vec2 vP; varying float vNear;
        void main() {
          vec3 hot = mix(vec3(0.55, 0.07, 0.01), vec3(1.6, 0.62, 0.16), smoothstep(0.0, 0.45, vHeat));
          hot = mix(hot, vec3(3.0, 1.75, 0.6), smoothstep(0.45, 0.85, vHeat));
          hot = mix(hot, vec3(3.2, 2.8, 2.0), smoothstep(0.9, 1.0, vHeat));
          // Brightest just behind the head, and pointed at both ends.
          float a = (1.0 - vP.y * vP.y) * vP.x * (1.0 - smoothstep(0.86, 1.0, vP.x)) * 1.25 * smoothstep(0.0, 0.12, vHeat) * vNear;
          gl_FragColor = vec4(hot * a, 1.0);
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 21;
  }

  emit(at: THREE.Vector3, o: { count: number; speed: number; dir?: THREE.Vector3; spread?: number; life?: number; width?: number; gravity?: number; streak?: number }) {
    const u = unit.s;
    for (let i = 0; i < o.count; i++) {
      const j = this.next;
      this.next = (j + 1) % this.n;
      scatterDir(o.dir, o.spread ?? 1, _d).multiplyScalar(u * o.speed * (0.2 + 0.8 * Math.random() ** 1.6));
      // Already spread a little: a hundred of them in one point would be a white hole.
      const out = Math.random() * 0.055;
      this.pos.set([at.x * u + _d.x * out, at.y * u + _d.y * out, at.z * u + _d.z * out], j * 3);
      this.vel.set([_d.x, _d.y, _d.z], j * 3);
      this.life[j] = this.max[j] = (o.life ?? 0.8) * rand(0.35, 1);
      this.fall[j] = (o.gravity ?? 14) * u;
      this.info[j * 3 + 1] = (o.width ?? 0.05) * Math.sqrt(u) * rand(0.6, 1.3);
      this.info[j * 3 + 2] = (o.streak ?? 0.045) * rand(0.7, 1.3);
    }
  }

  clear() {
    this.life.fill(0);
    for (let i = 0; i < this.n; i++) this.info[i * 3] = 0;
    this.geo.getAttribute('aInfo').needsUpdate = true;
  }

  update(dt: number) {
    const { pos, vel, info, life, max, fall } = this;
    const drag = Math.exp(-1.1 * dt);
    for (let i = 0; i < this.n; i++) {
      if (life[i] <= 0) continue;
      life[i] -= dt;
      const j = i * 3;
      info[j] = Math.max(0, life[i] / max[i]);
      vel[j] *= drag;
      vel[j + 1] = vel[j + 1] * drag - fall[i] * dt;
      vel[j + 2] *= drag;
      for (let k = 0; k < 3; k++) pos[j + k] += vel[j + k] * dt;
      // They skip off the ground.
      if (pos[j + 1] < 0.05 && vel[j + 1] < 0) {
        pos[j + 1] = 0.05;
        vel[j + 1] *= -0.35;
      }
    }
    for (const k of ['aPos', 'aVel', 'aInfo']) this.geo.getAttribute(k).needsUpdate = true;
  }
}

/**
 * Three octaves of value noise, 16 lattice cells to a side and seamless. Baked: puffs overlap many deep, and
 * working this out again for every pixel of each is what an integrated GPU runs out of time on.
 */
function billowNoise(size = 512): THREE.DataTexture {
  const data = new Uint8Array(size * size), octaves = [[16, 0.6], [40, 0.28], [84, 0.12]].map(([cells, k]) => ({ cells, k, v: Float32Array.from({ length: cells * cells }, Math.random) }));
  const ease = (f: number) => f * f * (3 - 2 * f);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let sum = 0;
    for (const { cells, k, v } of octaves) {
      const px = (x / size) * cells, py = (y / size) * cells, ix = Math.floor(px), iy = Math.floor(py), fx = ease(px - ix), fy = ease(py - iy);
      const jx = (ix + 1) % cells, jy = (iy + 1) % cells;
      sum += k * ((v[iy * cells + ix] * (1 - fx) + v[iy * cells + jx] * fx) * (1 - fy) + (v[jy * cells + ix] * (1 - fx) + v[jy * cells + jx] * fx) * fy);
    }
    data[y * size + x] = Math.round(sum * 255);
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RedFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** Charcoal smoke, ground dust and spray: soft lit billows, never additive. */
export class Billows {
  readonly mesh: THREE.Mesh;
  private geo = new THREE.InstancedBufferGeometry();
  private a: Float32Array;
  private b: Float32Array;
  private c: Float32Array;
  private p: { v: THREE.Vector3; life: number; max: number; s0: number; s1: number; alpha: number; rise: number; heat: number; fire: number }[] = [];
  private next = 0;
  /** Nothing new is let into the air. */
  off = false;

  constructor(private n = 640) {
    this.a = new Float32Array(n * 4);
    this.b = new Float32Array(n * 4);
    this.c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) this.p.push({ v: new THREE.Vector3(), life: 0, max: 1, s0: 1, s1: 2, alpha: 0, rise: 0, heat: 0, fire: 0 });
    this.geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.geo.setAttribute('aA', new THREE.InstancedBufferAttribute(this.a, 4).setUsage(THREE.DynamicDrawUsage)); // xyz, size
    this.geo.setAttribute('aB', new THREE.InstancedBufferAttribute(this.b, 4).setUsage(THREE.DynamicDrawUsage)); // turn, alpha, heat, seed
    this.geo.setAttribute('aC', new THREE.InstancedBufferAttribute(this.c, 3).setUsage(THREE.DynamicDrawUsage));
    this.mesh = new THREE.Mesh(this.geo, new THREE.ShaderMaterial({
      uniforms: { uBillow: { value: billowNoise() } },
      vertexShader: /* glsl */ `attribute vec4 aA; attribute vec4 aB; attribute vec3 aC; varying vec2 vP; varying vec4 vB; varying vec3 vC;
        void main() {
          vP = position.xy; vB = aB; vC = aC;
          float c = cos(aB.x), s = sin(aB.x);
          vec4 mv = viewMatrix * vec4(aA.xyz, 1.0);
          // A puff drifting past the lens would be fog over the whole picture.
          vB.y *= smoothstep(0.35, 1.2, -mv.z / max(aA.w, 0.6));
          mv.xy += mat2(c, s, -s, c) * position.xy * aA.w * step(0.001, aB.y);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `varying vec2 vP; varying vec4 vB; varying vec3 vC;
        uniform sampler2D uBillow;
        void main() {
          float k = texture2D(uBillow, (vP * 1.7 + vB.w * 37.0) / 16.0).r;
          float a = smoothstep(1.0, 0.25, length(vP) + (0.5 - k) * 0.9) * smoothstep(1.0, 0.82, length(vP)) * vB.y;
          if (a < 0.004) discard;
          // Lit from above; the heart of a fresh one still glows.
          float s = vB.x, up = vP.x * sin(s) + vP.y * cos(s);
          vec3 c = vC * (0.55 + 0.75 * k + 0.25 * up) + vec3(1.5, 0.42, 0.08) * vB.z * smoothstep(0.45, 0.8, k) * (1.0 - length(vP));
          // Burning petrol: yellow at the heart, orange folds, red rims, and soot where it has gone out.
          if (vB.z >= 2.0) {
            float t = (vB.z - 2.0) * 1.2 + (k - 0.5) * 2.3 - 0.5 * length(vP) + 0.14 * up;
            vec3 f = mix(c, vec3(0.36, 0.035, 0.006), smoothstep(0.02, 0.3, t));
            f = mix(f, vec3(0.86, 0.19, 0.018), smoothstep(0.28, 0.62, t));
            c = mix(f, vec3(1.02, 0.5, 0.09), smoothstep(0.72, 1.15, t));
          }
          gl_FragColor = vec4(c, a);
        }`,
      transparent: true, depthWrite: false,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 15;
  }

  emit(at: THREE.Vector3, v: THREE.Vector3, color: THREE.Color, o: { size: number; grow?: number; life?: number; alpha?: number; rise?: number; heat?: number; /** burns, and is out this far into its life */ fire?: number }) {
    if (this.off) return;
    const i = this.next;
    this.next = (i + 1) % this.n;
    const p = this.p[i];
    const u = unit.s;
    p.v.copy(v).multiplyScalar(u);
    p.life = p.max = (o.life ?? 1.6) * rand(0.7, 1.2);
    p.s0 = u * o.size * rand(0.7, 1.2);
    p.s1 = p.s0 * (o.grow ?? 2.6);
    p.alpha = o.alpha ?? 0.55;
    p.rise = (o.rise ?? 0.6) * u;
    p.heat = o.heat ?? 0;
    p.fire = o.fire ?? 0;
    this.a.set([at.x * u, at.y * u, at.z * u, p.s0], i * 4);
    this.b.set([rand(0, 6.28), 0, p.heat, Math.random()], i * 4);
    this.c.set([color.r, color.g, color.b], i * 3);
  }

  clear() {
    this.p.forEach((p, i) => ((p.life = 0), (this.b[i * 4 + 1] = 0)));
    this.geo.getAttribute('aB').needsUpdate = true;
  }

  update(dt: number) {
    const drag = Math.exp(-2.4 * dt);
    for (let i = 0; i < this.n; i++) {
      const p = this.p[i];
      if (p.life <= 0) continue;
      p.life -= dt;
      const t = 1 - Math.max(0, p.life) / p.max;
      p.v.multiplyScalar(drag);
      this.a[i * 4] += p.v.x * dt;
      this.a[i * 4 + 1] += (p.v.y + p.rise) * dt;
      this.a[i * 4 + 2] += p.v.z * dt;
      this.a[i * 4 + 3] = p.s0 + (p.s1 - p.s0) * (1 - (1 - t) ** 2);
      this.b[i * 4] += 0.25 * dt * (i % 2 ? 1 : -1);
      this.b[i * 4 + 1] = p.life <= 0 ? 0 : p.alpha * Math.min(1, t * 12) * (1 - t) ** 1.2;
      this.b[i * 4 + 2] = p.fire ? 2 + Math.max(0, 1 - t / p.fire) : p.heat * Math.max(0, 1 - t * 3.5);
    }
    for (const k of ['aA', 'aB', 'aC']) this.geo.getAttribute(k).needsUpdate = true;
  }
}

/** Broken armour and paving: tumbling dark chunks that bounce once and lie still, then sink. */
export class Chunks {
  readonly mesh: THREE.InstancedMesh;
  private p: { at: THREE.Vector3; v: THREE.Vector3; r: THREE.Euler; w: THREE.Vector3; s: number; life: number; g: number }[] = [];
  private next = 0;
  private o = new THREE.Object3D();

  constructor(n = 170) {
    const geo = new THREE.DodecahedronGeometry(0.5, 0).scale(1, 0.6, 0.8);
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: 0x35393f, roughness: 0.85, metalness: 0.25, flatShading: true }), n);
    this.mesh.frustumCulled = false;
    this.o.scale.setScalar(0);
    this.o.updateMatrix();
    for (let i = 0; i < n; i++) {
      this.p.push({ at: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), s: 0, life: 0, g: 22 });
      this.mesh.setMatrixAt(i, this.o.matrix);
    }
  }

  emit(at: THREE.Vector3, o: { count: number; speed: number; dir?: THREE.Vector3; spread?: number; size?: number; life?: number }) {
    const u = unit.s;
    for (let i = 0; i < o.count; i++) {
      const p = this.p[this.next];
      p.g = 22 * u;
      this.next = (this.next + 1) % this.p.length;
      p.at.copy(at).multiplyScalar(u);
      scatterDir(o.dir, o.spread ?? 0.8, p.v).multiplyScalar(u * o.speed * rand(0.3, 1));
      p.v.y = Math.abs(p.v.y) + u * o.speed * 0.25;
      p.w.set(rand(-9, 9), rand(-9, 9), rand(-9, 9));
      p.s = u * (o.size ?? 0.4) * rand(0.35, 1.2);
      p.life = o.life ?? 3.2;
    }
  }

  clear() {
    this.o.scale.setScalar(0);
    this.o.updateMatrix();
    this.p.forEach((p, i) => ((p.life = 0), this.mesh.setMatrixAt(i, this.o.matrix)));
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Anything on the lens side of `x` sinks away at once: nothing may lie in front of a close shot. */
  sweep(x: number) {
    for (const p of this.p) if (p.at.x < x) p.life = Math.min(p.life, 0.3);
  }

  update(dt: number) {
    for (let i = 0; i < this.p.length; i++) {
      const p = this.p[i];
      if (p.life <= 0) continue;
      p.life -= dt;
      p.v.y -= p.g * dt;
      p.at.addScaledVector(p.v, dt);
      if (p.at.y < p.s * 0.25 && p.v.y < 0) {
        p.at.y = p.s * 0.25;
        p.v.set(p.v.x * 0.5, p.v.y * -0.3, p.v.z * 0.5);
        p.w.multiplyScalar(0.4);
      }
      p.r.set(p.r.x + p.w.x * dt, p.r.y + p.w.y * dt, p.r.z + p.w.z * dt);
      this.o.position.copy(p.at);
      this.o.rotation.copy(p.r);
      this.o.scale.setScalar(p.s * Math.min(1, Math.max(0, p.life) * 2));
      this.o.updateMatrix();
      this.mesh.setMatrixAt(i, this.o.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** Light drawn straight onto the picture: the star that winks off steel, and the one clean line of a cut. */
export class Glints {
  readonly group = new THREE.Group();
  private all: { mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>; t: number; dur: number; size: number; turn: number }[] = [];

  constructor(n = 10) {
    const geo = new THREE.PlaneGeometry(2, 2);
    for (let i = 0; i < n; i++) {
      const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
        uniforms: { uT: { value: 0 }, uC: { value: new THREE.Color() }, uCut: { value: 0 } },
        vertexShader: `varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: /* glsl */ `varying vec2 vP; uniform float uT; uniform vec3 uC; uniform float uCut;
          void main() {
            vec2 q = abs(vP);
            float a, core;
            if (uCut > 0.5) {
              // Drawn end to end in a blink, then it thins away.
              float head = smoothstep(0.0, 0.05, min(1.0, uT * 5.0) - (vP.x * 0.5 + 0.5));
              float w = 0.085 * (1.0 - q.x * q.x) * (1.0 - smoothstep(0.25, 1.0, uT)) + 0.002;
              core = smoothstep(w * 0.55, w * 0.2, q.y) * step(q.x, 0.98);
              a = (core + 0.8 * exp(-q.y / (w * 1.3 + 0.004)) * (1.0 - q.x)) * head * (1.0 - uT);
            } else {
              float k = 1.0 - uT;
              float star = exp(-q.y * 60.0) * pow(max(0.0, 1.0 - q.x), 2.5) + 0.7 * exp(-q.x * 75.0) * pow(max(0.0, 1.0 - q.y * 1.7), 2.5);
              core = pow(max(0.0, 1.0 - length(vP) * 5.0), 2.0);
              a = (star + core) * k;
            }
            gl_FragColor = vec4(mix(uC, vec3(1.0), clamp(core, 0.0, 1.0)) * a * mix(0.95, 1.5, uCut), 1.0);
          }`,
        transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
      }));
      mesh.visible = false;
      mesh.renderOrder = 23;
      this.group.add(mesh);
      this.all.push({ mesh, t: 1, dur: 1, size: 1, turn: 0 });
    }
  }

  fire(at: THREE.Vector3, size: number, dur: number, color: THREE.ColorRepresentation, cut = false, turn = 0) {
    const s = this.all.reduce((a, b) => (a.t / a.dur > b.t / b.dur ? a : b));
    s.t = 0;
    s.dur = dur;
    s.size = size * unit.s;
    s.turn = turn;
    s.mesh.position.copy(at).multiplyScalar(unit.s);
    s.mesh.material.uniforms.uC.value.set(color);
    s.mesh.material.uniforms.uCut.value = cut ? 1 : 0;
    s.mesh.visible = true;
  }

  clear() {
    for (const s of this.all) (s.t = s.dur), (s.mesh.visible = false);
  }

  update(dt: number, camera: THREE.Camera) {
    for (const s of this.all) {
      if (!s.mesh.visible) continue;
      s.t += dt;
      if (s.t >= s.dur) {
        s.mesh.visible = false;
        continue;
      }
      const k = s.t / s.dur, cut = s.mesh.material.uniforms.uCut.value > 0;
      s.mesh.material.uniforms.uT.value = k;
      s.mesh.scale.setScalar(s.size * (cut ? 1 : 0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, k * 2.2))));
      s.mesh.quaternion.copy(camera.quaternion);
      s.mesh.rotateZ(cut ? s.turn : s.turn + 0.35 * k);
    }
  }
}

/** Expanding pressure ring (flat on the ground, or square to a blast) and the blast's brief core. */
export class Shock {
  readonly group = new THREE.Group();
  private all: { mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>; t: number; dur: number; size: number }[] = [];

  constructor(n = 10) {
    const geo = new THREE.PlaneGeometry(2, 2);
    for (let i = 0; i < n; i++) {
      const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
        uniforms: { uT: { value: 0 }, uC: { value: new THREE.Color() }, uCore: { value: 0 } },
        vertexShader: `varying vec2 vP; varying float vZ; void main() { vP = position.xy; vec4 mv = modelViewMatrix * vec4(position, 1.0); vZ = -mv.z; gl_Position = projectionMatrix * mv; }`,
        fragmentShader: /* glsl */ `varying vec2 vP; varying float vZ; uniform float uT; uniform vec3 uC; uniform float uCore;
          void main() {
            float d = length(vP);
            float ring = smoothstep(0.84, 0.97, d) * smoothstep(1.0, 0.97, d) * (1.0 - uT) * (1.0 - uT);
            float core = pow(max(0.0, 1.0 - d), 3.0) * (1.0 - uT) * (1.0 - uT);
            // A ring sweeping under the lens would light the whole picture.
            gl_FragColor = vec4(uC * mix(ring * 0.38, core * 1.1, uCore) * smoothstep(1.0, 3.5, vZ), 1.0);
          }`,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      }));
      mesh.visible = false;
      mesh.renderOrder = 19;
      this.group.add(mesh);
      this.all.push({ mesh, t: 1, dur: 1, size: 1 });
    }
  }

  /** `face`: null = towards the camera, else the ring's axis. */
  fire(at: THREE.Vector3, face: THREE.Vector3 | null, size: number, dur: number, color: THREE.ColorRepresentation, core = false) {
    const s = this.all.reduce((a, b) => (a.t / a.dur > b.t / b.dur ? a : b));
    s.t = 0;
    s.dur = dur;
    s.size = size * unit.s;
    s.mesh.position.copy(at).multiplyScalar(unit.s);
    s.mesh.userData.bill = !face;
    if (face) s.mesh.quaternion.setFromUnitVectors(_d.set(0, 0, 1), face.clone().normalize());
    const u = s.mesh.material.uniforms;
    u.uC.value.set(color);
    u.uCore.value = core ? 1 : 0;
    s.mesh.visible = true;
  }

  clear() {
    for (const s of this.all) (s.t = s.dur), (s.mesh.visible = false);
  }

  update(dt: number, camera: THREE.Camera) {
    for (const s of this.all) {
      if (!s.mesh.visible) continue;
      s.t += dt;
      if (s.t >= s.dur) {
        s.mesh.visible = false;
        continue;
      }
      const k = s.t / s.dur;
      s.mesh.material.uniforms.uT.value = k;
      s.mesh.scale.setScalar(s.size * (s.mesh.material.uniforms.uCore.value ? 0.8 + 0.2 * k : 0.12 + 0.88 * (1 - (1 - k) ** 3)));
      if (s.mesh.userData.bill) s.mesh.quaternion.copy(camera.quaternion);
    }
  }
}
