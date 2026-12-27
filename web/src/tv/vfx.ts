// Procedural combat effects: particles, beams, rings, the shield dome, weather.
// These are shader effects only — every model on screen (Titan, Kaiju, parts, weapons, relics,
// arenas) is a textured Sculta asset loaded through ScultaAssetLoader.
import * as THREE from 'three';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const rand = (a: number, b: number) => a + Math.random() * (b - a);

export interface EmitOpts {
  drag?: number;
  gravity?: number;
  endSize?: number;
}

/** CPU particle pool rendered as soft additive (or alpha) points. */
export class Particles {
  readonly points: THREE.Points;
  private n: number;
  private pos: Float32Array;
  private col: Float32Array;
  private size: Float32Array;
  private vel: Float32Array;
  private life: Float32Array;
  private max: Float32Array;
  private drag: Float32Array;
  private grav: Float32Array;
  private s0: Float32Array;
  private s1: Float32Array;
  private a0: Float32Array;
  private cursor = 0;
  private geo = new THREE.BufferGeometry();
  private mat: THREE.ShaderMaterial;

  constructor(capacity: number, additive: boolean) {
    this.n = capacity;
    this.pos = new Float32Array(capacity * 3);
    this.col = new Float32Array(capacity * 4);
    this.size = new Float32Array(capacity);
    this.vel = new Float32Array(capacity * 3);
    this.life = new Float32Array(capacity);
    this.max = new Float32Array(capacity);
    this.drag = new Float32Array(capacity);
    this.grav = new Float32Array(capacity);
    this.s0 = new Float32Array(capacity);
    this.s1 = new Float32Array(capacity);
    this.a0 = new Float32Array(capacity);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 4));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 600 } },
      vertexShader: /* glsl */ `
        attribute vec4 aColor; attribute float aSize; uniform float uScale; varying vec4 vColor;
        void main() {
          vColor = aColor;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uScale / max(0.1, -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec4 vColor;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.0, d);
          gl_FragColor = vec4(vColor.rgb, vColor.a * a * a);
        }`,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 20 : 15;
  }

  setViewport(heightPx: number, fovDeg: number) {
    this.mat.uniforms.uScale.value = heightPx / (2 * Math.tan((fovDeg * Math.PI) / 360));
  }

  emit(p: THREE.Vector3, v: THREE.Vector3, color: THREE.Color, alpha: number, life: number, size: number, o: EmitOpts = {}) {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.n;
    this.pos.set([p.x, p.y, p.z], i * 3);
    this.vel.set([v.x, v.y, v.z], i * 3);
    this.col.set([color.r, color.g, color.b, alpha], i * 4);
    this.life[i] = life;
    this.max[i] = life;
    this.drag[i] = o.drag ?? 0;
    this.grav[i] = o.gravity ?? 0;
    this.s0[i] = size;
    this.s1[i] = o.endSize ?? size * 0.2;
    this.a0[i] = alpha;
    this.size[i] = size;
  }

  update(dt: number) {
    const { pos, vel, life, max, n } = this;
    for (let i = 0; i < n; i++) {
      if (life[i] <= 0) continue;
      life[i] -= dt;
      if (life[i] <= 0) {
        this.size[i] = 0;
        continue;
      }
      const k = Math.max(0, 1 - this.drag[i] * dt);
      const j = i * 3;
      vel[j] *= k;
      vel[j + 1] = vel[j + 1] * k - this.grav[i] * dt;
      vel[j + 2] *= k;
      pos[j] += vel[j] * dt;
      pos[j + 1] += vel[j + 1] * dt;
      pos[j + 2] += vel[j + 2] * dt;
      const t = life[i] / max[i];
      this.size[i] = this.s1[i] + (this.s0[i] - this.s1[i]) * t;
      this.col[i * 4 + 3] = this.a0[i] * Math.min(1, t * 2.5);
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aColor.needsUpdate = true;
    this.geo.attributes.aSize.needsUpdate = true;
  }
}

function glowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

interface Timed {
  t: number;
  dur: number;
}
interface Ring extends Timed {
  mesh: THREE.Mesh;
  size: number;
  ground: boolean;
}
interface Beam extends Timed {
  mesh: THREE.Mesh;
  width: number;
}
interface Slash extends Timed {
  mesh: THREE.Mesh;
}
interface Flash extends Timed {
  light: THREE.PointLight;
  peak: number;
}
interface Tracer extends Timed {
  a: THREE.Vector3;
  b: THREE.Vector3;
  c: THREE.Vector3;
  color: THREE.Color;
  size: number;
  onHit?: () => void;
  delay: number;
}
interface Orb {
  sprite: THREE.Sprite;
  level: number;
  target: number;
  pos: THREE.Vector3;
  dying: boolean;
}

const ringMaterial = () =>
  new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color() }, uT: { value: 0 } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv; uniform vec3 uColor; uniform float uT;
      void main() {
        float d = length(vUv - 0.5) * 2.0;
        float r = mix(0.15, 0.92, uT);
        float w = mix(0.22, 0.05, uT);
        float a = smoothstep(w, 0.0, abs(d - r)) * (1.0 - uT) * (1.0 - uT);
        gl_FragColor = vec4(uColor * (1.5 + 3.0 * (1.0 - uT)), a);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });

const beamMaterial = () =>
  new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color() }, uT: { value: 0 }, uTime: { value: 0 } },
    vertexShader: /* glsl */ `varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main() { vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv; varying vec3 vN; varying vec3 vV; uniform vec3 uColor; uniform float uT; uniform float uTime;
      void main() {
        float core = pow(abs(dot(normalize(vN), normalize(vV))), 2.0);
        float streak = 0.75 + 0.25 * sin(vUv.y * 60.0 - uTime * 40.0);
        float fade = (1.0 - uT) * smoothstep(0.0, 0.08, uT + 0.08);
        gl_FragColor = vec4(mix(uColor, vec3(1.0), core * 0.7) * (2.0 + 4.0 * core) * streak, fade * (0.25 + 0.75 * core));
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });

const slashMaterial = () =>
  new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color() }, uT: { value: 0 } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv; uniform vec3 uColor; uniform float uT;
      void main() {
        // vUv.x runs along the arc, vUv.y across its width.
        float head = uT * 1.5;
        float along = smoothstep(head - 0.75, head, vUv.x) * step(vUv.x, head);
        float across = pow(vUv.y, 1.5);
        float a = along * across * (1.0 - smoothstep(0.55, 1.0, uT));
        gl_FragColor = vec4(mix(uColor, vec3(1.0), across * 0.6) * 4.0, a);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });

/** Hard-light hex dome over the crew's Titan. Brightness tracks Shield vs incoming damage. */
export class ShieldDome {
  readonly mesh: THREE.Mesh;
  private u = {
    uColor: { value: new THREE.Color(0x35b8ff) },
    uStrength: { value: 0 },
    uPulse: { value: 0 },
    uTime: { value: 0 },
    uHit: { value: new THREE.Vector3(1, 0.4, 0) },
  };
  private strength = 0;
  private gold = 0;
  private goldTarget = 0;
  private blue = new THREE.Color(0x35b8ff);
  private goldColor = new THREE.Color(0xffc531);

  constructor(radius: number) {
    const geo = new THREE.SphereGeometry(radius, 48, 24, 0, Math.PI * 2, 0, Math.PI * 0.5);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: /* glsl */ `varying vec3 vP; varying vec3 vN; varying vec3 vV;
        void main() { vP = position; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: /* glsl */ `
        varying vec3 vP; varying vec3 vN; varying vec3 vV;
        uniform vec3 uColor; uniform float uStrength; uniform float uPulse; uniform float uTime; uniform vec3 uHit;
        float hex(vec2 p) {
          p.x *= 0.57735 * 2.0; p.y += mod(floor(p.x), 2.0) * 0.5;
          p = abs(fract(p) - 0.5);
          return abs(max(p.x * 1.5 + p.y, p.y * 2.0) - 1.0);
        }
        void main() {
          vec3 n = normalize(vP);
          vec2 uv = vec2(atan(n.z, n.x) * 3.2, n.y * 7.0);
          float lines = smoothstep(0.12, 0.0, hex(uv * 2.2));
          float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2);
          float ripple = uPulse * smoothstep(0.35, 0.0, abs(distance(n, normalize(uHit)) - (1.0 - uPulse) * 2.2));
          float shimmer = 0.6 + 0.4 * sin(uTime * 2.0 + n.y * 9.0);
          float a = uStrength * (fres * 0.55 + lines * 0.35 * shimmer) + ripple * (0.5 + lines);
          gl_FragColor = vec4(uColor * (1.2 + 3.0 * ripple + 1.5 * uPulse), a);
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.renderOrder = 12;
    this.mesh.frustumCulled = false;
  }

  /** `shield` vs `incoming`: a thin shimmer for a few points, a solid lattice once the hit is covered. */
  set(shield: number, incoming: number, perfect: boolean) {
    this.strength = shield <= 0 ? 0 : Math.min(1, 0.3 + 0.7 * (incoming > 0 ? shield / incoming : 1));
    this.goldTarget = perfect ? 1 : 0;
  }
  ripple(from: THREE.Vector3) {
    this.u.uPulse.value = 1;
    this.u.uHit.value.copy(from).sub(this.mesh.position).normalize();
  }
  update(dt: number) {
    this.u.uTime.value += dt;
    this.u.uPulse.value = Math.max(0, this.u.uPulse.value - dt * 1.8);
    this.u.uStrength.value += (this.strength - this.u.uStrength.value) * Math.min(1, dt * 5);
    this.gold += (this.goldTarget - this.gold) * Math.min(1, dt * 4);
    this.u.uColor.value.copy(this.blue).lerp(this.goldColor, this.gold);
    this.mesh.visible = this.u.uStrength.value > 0.01 || this.u.uPulse.value > 0.01;
  }
}

export type Weather = 'rain' | 'storm' | 'embers' | 'none';

export class Vfx {
  readonly sparks = new Particles(5000, true);
  readonly smoke = new Particles(700, false);
  readonly dome: ShieldDome;
  private rings: Ring[] = [];
  private beams: Beam[] = [];
  private slashes: Slash[] = [];
  private flashes: Flash[] = [];
  private tracers: Tracer[] = [];
  private orbs = new Map<number, Orb>();
  private glow = glowTexture();
  private rain: THREE.LineSegments;
  private rainPos: Float32Array;
  private rainCount = 1400;
  private weather: Weather = 'none';
  private emberTimer = 0;
  private ringGeo = new THREE.PlaneGeometry(1, 1);
  private beamGeo = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
  private time = 0;

  constructor(private scene: THREE.Scene, private camera: THREE.Camera) {
    scene.add(this.sparks.points, this.smoke.points);
    this.dome = new ShieldDome(7.6);
    scene.add(this.dome.mesh);
    for (let i = 0; i < 3; i++) {
      const light = new THREE.PointLight(0xffffff, 0, 60, 1.6);
      scene.add(light);
      this.flashes.push({ light, t: 1, dur: 1, peak: 0 });
    }
    this.rainPos = new Float32Array(this.rainCount * 6);
    for (let i = 0; i < this.rainCount; i++) this.resetDrop(i, true);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    this.rain = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x9fc4e8, transparent: true, opacity: 0.32, depthWrite: false }));
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    scene.add(this.rain);
  }

  private resetDrop(i: number, anywhere: boolean) {
    const x = rand(-42, 42);
    const z = rand(-34, 34);
    const y = anywhere ? rand(0, 38) : rand(30, 40);
    this.rainPos.set([x, y, z, x + 0.25, y + 1.5, z], i * 6);
  }

  setWeather(w: Weather) {
    this.weather = w;
    this.rain.visible = w === 'rain' || w === 'storm';
    (this.rain.material as THREE.LineBasicMaterial).opacity = w === 'storm' ? 0.42 : 0.3;
  }

  setViewport(heightPx: number, fovDeg: number) {
    this.sparks.setViewport(heightPx, fovDeg);
    this.smoke.setViewport(heightPx, fovDeg);
  }

  // ------------------------------------------------------------------ primitives

  burst(pos: THREE.Vector3, color: THREE.ColorRepresentation, count: number, speed: number, opts: { up?: number; size?: number; life?: number; gravity?: number; dir?: THREE.Vector3; spread?: number } = {}) {
    const c = new THREE.Color(color);
    const white = new THREE.Color(1, 1, 1);
    for (let i = 0; i < count; i++) {
      const d = V(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
      if (opts.dir) d.lerp(opts.dir, 1 - (opts.spread ?? 0.5)).normalize();
      d.multiplyScalar(speed * rand(0.25, 1));
      d.y += opts.up ?? 0;
      const col = c.clone().lerp(white, Math.random() * 0.45).multiplyScalar(rand(1.5, 3.5));
      this.sparks.emit(pos, d, col, 1, (opts.life ?? 0.9) * rand(0.4, 1), (opts.size ?? 0.22) * rand(0.5, 1.4), { drag: 1.4, gravity: opts.gravity ?? 9 });
    }
  }

  puff(pos: THREE.Vector3, color: THREE.ColorRepresentation, count: number, size = 2.2, rise = 1.5) {
    const c = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      this.smoke.emit(pos.clone().add(V(rand(-0.6, 0.6), rand(-0.3, 0.3), rand(-0.6, 0.6))), V(rand(-0.8, 0.8), rise * rand(0.5, 1.3), rand(-0.8, 0.8)), c, rand(0.1, 0.24), rand(1.2, 2.6), size * rand(0.5, 0.9), { drag: 0.5, gravity: -0.4, endSize: size * 2.2 });
    }
  }

  ring(pos: THREE.Vector3, color: THREE.ColorRepresentation, size: number, dur = 0.6, ground = false) {
    let r = this.rings.find((x) => x.t >= 1);
    if (!r) {
      if (this.rings.length >= 12) return;
      const mesh = new THREE.Mesh(this.ringGeo, ringMaterial());
      mesh.renderOrder = 18;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      r = { mesh, t: 1, dur: 1, size: 1, ground: false };
      this.rings.push(r);
    }
    r.t = 0;
    r.dur = dur;
    r.size = size;
    r.ground = ground;
    r.mesh.position.copy(pos);
    r.mesh.visible = true;
    ((r.mesh.material as THREE.ShaderMaterial).uniforms.uColor.value as THREE.Color).set(color);
  }

  flash(pos: THREE.Vector3, color: THREE.ColorRepresentation, intensity: number, dur = 0.35) {
    const f = this.flashes.reduce((a, b) => (a.t / a.dur > b.t / b.dur ? a : b));
    f.t = 0;
    f.dur = dur;
    f.peak = intensity;
    f.light.color.set(color);
    f.light.position.copy(pos);
  }

  beam(a: THREE.Vector3, b: THREE.Vector3, color: THREE.ColorRepresentation, width: number, dur = 0.45) {
    let m = this.beams.find((x) => x.t >= 1);
    if (!m) {
      if (this.beams.length >= 8) return;
      const mesh = new THREE.Mesh(this.beamGeo, beamMaterial());
      mesh.renderOrder = 19;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      m = { mesh, t: 1, dur: 1, width: 1 };
      this.beams.push(m);
    }
    m.t = 0;
    m.dur = dur;
    m.width = width;
    const dir = b.clone().sub(a);
    const len = dir.length();
    m.mesh.position.copy(a).addScaledVector(dir, 0.5);
    m.mesh.quaternion.setFromUnitVectors(V(0, 1, 0), dir.normalize());
    m.mesh.scale.set(width, len, width);
    m.mesh.visible = true;
    ((m.mesh.material as THREE.ShaderMaterial).uniforms.uColor.value as THREE.Color).set(color);
  }

  /** Crescent blade trail sweeping across `at`, facing the camera. */
  slash(at: THREE.Vector3, color: THREE.ColorRepresentation, size: number, dur = 0.34) {
    let s = this.slashes.find((x) => x.t >= 1);
    if (!s) {
      if (this.slashes.length >= 6) return;
      const geo = new THREE.RingGeometry(0.62, 1, 40, 1, 0, Math.PI * 1.1);
      // Remap UVs: x along the arc, y across the blade width.
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      const p = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) {
        const x = p.getX(i);
        const y = p.getY(i);
        uv.setXY(i, Math.atan2(y, x) / (Math.PI * 1.1), (Math.hypot(x, y) - 0.62) / 0.38);
      }
      const mesh = new THREE.Mesh(geo, slashMaterial());
      mesh.renderOrder = 19;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      s = { mesh, t: 1, dur: 1 };
      this.slashes.push(s);
    }
    s.t = 0;
    s.dur = dur;
    s.mesh.position.copy(at);
    s.mesh.quaternion.copy(this.camera.quaternion);
    s.mesh.rotateZ(rand(0, Math.PI * 2));
    s.mesh.rotateX(rand(-0.5, 0.5));
    s.mesh.scale.setScalar(size);
    s.mesh.visible = true;
    ((s.mesh.material as THREE.ShaderMaterial).uniforms.uColor.value as THREE.Color).set(color);
  }

  /** Glowing head + trail travelling along an arc (missiles, energy tethers, flicked cards). */
  tracer(a: THREE.Vector3, b: THREE.Vector3, color: THREE.ColorRepresentation, o: { dur?: number; arc?: number; size?: number; delay?: number; side?: number; onHit?: () => void } = {}) {
    const mid = a.clone().lerp(b, 0.5).add(V(0, o.arc ?? 4, o.side ?? 0));
    this.tracers.push({ a: a.clone(), b: b.clone(), c: mid, color: new THREE.Color(color), size: o.size ?? 0.5, t: 0, dur: o.dur ?? 0.3, delay: o.delay ?? 0, onHit: o.onHit });
  }

  /** Charging-attack orb on an enemy part: grows with `level`, fizzles when the part breaks. */
  charge(key: number, pos: THREE.Vector3, level: number, color: THREE.ColorRepresentation) {
    let o = this.orbs.get(key);
    if (!o) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      sprite.renderOrder = 17;
      this.scene.add(sprite);
      o = { sprite, level: 0, target: 0, pos: pos.clone(), dying: false };
      this.orbs.set(key, o);
    }
    o.dying = false;
    o.target = level;
    o.pos.copy(pos);
    (o.sprite.material as THREE.SpriteMaterial).color.set(color);
  }
  /** Stop every charge orb not listed in `keep`. `fizzle` adds a spark pop. */
  endCharges(keep: Set<number>, fizzle: boolean) {
    for (const [k, o] of this.orbs) {
      if (keep.has(k) || o.dying) continue;
      o.dying = true;
      o.target = 0;
      if (fizzle && o.level > 0.05) {
        this.burst(o.pos, (o.sprite.material as THREE.SpriteMaterial).color, 40, 6, { life: 1.2, gravity: 2 });
        this.puff(o.pos, 0x2a2a30, 5, 2.5);
      }
    }
  }

  // ------------------------------------------------------------------ frame update

  /** `dtAction`: real time (frozen by hitstop). `dtScene`: bullet-time. */
  update(dtAction: number, dtScene: number) {
    this.time += dtAction;
    // Sparks and smoke live mostly in bullet-time but never fully stall, so bursts stay readable.
    const dtFx = dtScene + (dtAction - dtScene) * 0.22;
    this.sparks.update(dtFx);
    this.smoke.update(dtFx);
    this.dome.update(dtAction);

    for (const r of this.rings) {
      if (r.t >= 1) continue;
      r.t = Math.min(1, r.t + dtAction / r.dur);
      const s = r.size * (0.25 + 0.75 * (1 - Math.pow(1 - r.t, 3)));
      r.mesh.scale.setScalar(s);
      if (r.ground) r.mesh.rotation.set(-Math.PI / 2, 0, 0);
      else r.mesh.quaternion.copy(this.camera.quaternion);
      (r.mesh.material as THREE.ShaderMaterial).uniforms.uT.value = r.t;
      if (r.t >= 1) r.mesh.visible = false;
    }
    for (const b of this.beams) {
      if (b.t >= 1) continue;
      b.t = Math.min(1, b.t + dtAction / b.dur);
      const u = (b.mesh.material as THREE.ShaderMaterial).uniforms;
      u.uT.value = b.t;
      u.uTime.value = this.time;
      const w = b.width * (1 + 0.6 * Math.sin(b.t * Math.PI)) * (1 - b.t * 0.6);
      b.mesh.scale.x = w;
      b.mesh.scale.z = w;
      if (b.t >= 1) b.mesh.visible = false;
    }
    for (const s of this.slashes) {
      if (s.t >= 1) continue;
      s.t = Math.min(1, s.t + dtAction / s.dur);
      (s.mesh.material as THREE.ShaderMaterial).uniforms.uT.value = s.t;
      if (s.t >= 1) s.mesh.visible = false;
    }
    for (const f of this.flashes) {
      if (f.t >= f.dur) {
        f.light.intensity = 0;
        continue;
      }
      f.t += dtAction;
      f.light.intensity = f.peak * Math.pow(Math.max(0, 1 - f.t / f.dur), 2);
    }
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i];
      if (tr.delay > 0) {
        tr.delay -= dtAction;
        continue;
      }
      const prev = tr.t;
      tr.t = Math.min(1, tr.t + dtAction / tr.dur);
      const steps = 4;
      for (let k = 1; k <= steps; k++) {
        const t = prev + ((tr.t - prev) * k) / steps;
        const p = bezier(tr.a, tr.c, tr.b, t);
        this.sparks.emit(p, V(rand(-0.4, 0.4), rand(-0.4, 0.4), rand(-0.4, 0.4)), tr.color.clone().multiplyScalar(2.5), 0.9, 0.5, tr.size, { drag: 2 });
      }
      if (tr.t >= 1) {
        tr.onHit?.();
        this.tracers.splice(i, 1);
      }
    }
    for (const [k, o] of this.orbs) {
      o.level += (o.target - o.level) * Math.min(1, dtAction * 3);
      const pulse = 1 + 0.12 * Math.sin(this.time * 9 + k);
      o.sprite.position.copy(o.pos);
      o.sprite.scale.setScalar(Math.max(0.001, o.level * 7 * pulse));
      (o.sprite.material as THREE.SpriteMaterial).opacity = Math.min(1, o.level * 1.4);
      if (o.dying && o.level < 0.01) {
        this.scene.remove(o.sprite);
        this.orbs.delete(k);
      } else if (!o.dying && o.level > 0.2 && Math.random() < dtAction * 20 * o.level) {
        // Motes spiralling inward.
        const from = o.pos.clone().add(V(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize().multiplyScalar(3.5 * o.level + 1));
        this.sparks.emit(from, o.pos.clone().sub(from).multiplyScalar(1.6), (o.sprite.material as THREE.SpriteMaterial).color.clone().multiplyScalar(2), 0.9, 0.6, 0.25, {});
      }
    }

    // Weather drifts in bullet-time: rain hangs in the air during a turn, then slams down at the climax.
    if (this.rain.visible) {
      const fall = 46 * dtScene;
      const p = this.rainPos;
      for (let i = 0; i < this.rainCount; i++) {
        const j = i * 6;
        p[j + 1] -= fall;
        p[j + 4] -= fall;
        p[j] -= fall * 0.16;
        p[j + 3] -= fall * 0.16;
        if (p[j + 4] < 0) this.resetDrop(i, false);
      }
      this.rain.geometry.attributes.position.needsUpdate = true;
    }
    if (this.weather === 'embers') {
      this.emberTimer += dtScene + dtAction * 0.05;
      while (this.emberTimer > 0.012) {
        this.emberTimer -= 0.012;
        const p = V(rand(-34, 34), rand(0, 3), rand(-26, 26));
        this.sparks.emit(p, V(rand(-1.5, 1.5), rand(2, 6), rand(-1.5, 1.5)), new THREE.Color(1, rand(0.2, 0.5), 0.05).multiplyScalar(2.2), 0.9, rand(2.5, 6), rand(0.12, 0.3), { drag: 0.1, gravity: -0.6 });
      }
    }
  }
}

function bezier(a: THREE.Vector3, c: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 {
  const u = 1 - t;
  return V(u * u * a.x + 2 * u * t * c.x + t * t * b.x, u * u * a.y + 2 * u * t * c.y + t * t * b.y, u * u * a.z + 2 * u * t * c.z + t * t * b.z);
}
