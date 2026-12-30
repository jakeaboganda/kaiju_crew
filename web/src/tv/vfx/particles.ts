// Soft particle effects: sparks, dust, charge orbs, local light pops.
// The hard-edged graphic layer (hex wall, staged crescents, smears, needles) is graphic.ts;
// every model on screen is a textured asset loaded through the asset loaders.
import * as THREE from 'three';
import { unit } from './unit';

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

interface Flash {
  light: THREE.PointLight;
  t: number;
  dur: number;
  peak: number;
}
interface Tracer {
  a: THREE.Vector3;
  b: THREE.Vector3;
  c: THREE.Vector3;
  color: THREE.Color;
  size: number;
  t: number;
  dur: number;
  onHit?: () => void;
  delay: number;
}
interface Orb {
  /** Size of the body it belongs to (see unit.ts). */
  u: number;
  sprite: THREE.Sprite;
  level: number;
  target: number;
  pos: THREE.Vector3;
  dying: boolean;
}

/** Local light pops are capped so no hit can wash the frame out. */
const FLASH_CAP = 55;

/**
 * Soft particle layer: sparks, dust, debris motes, charge orbs and local light pops. The graphic
 * hard-edged layer (hex wall, staged crescents, smears, needles) lives in graphic.ts.
 */
export class Vfx {
  readonly sparks = new Particles(5000, true);
  readonly smoke = new Particles(700, false);
  private flashes: Flash[] = [];
  private tracers: Tracer[] = [];
  private orbs = new Map<number, Orb>();
  private glow = glowTexture();
  private time = 0;

  constructor(private scene: THREE.Scene) {
    scene.add(this.sparks.points, this.smoke.points);
    for (let i = 0; i < 3; i++) {
      const light = new THREE.PointLight(0xffffff, 0, 60, 1.6);
      scene.add(light);
      this.flashes.push({ light, t: 1, dur: 1, peak: 0 });
    }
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
      const col = c.clone().lerp(white, Math.random() * 0.3).multiplyScalar(rand(1.0, 1.9));
      this.sparks.emit(pos, d, col, 1, (opts.life ?? 0.9) * rand(0.4, 1), (opts.size ?? 0.22) * rand(0.5, 1.4), { drag: 1.4, gravity: opts.gravity ?? 9 });
    }
  }

  puff(pos: THREE.Vector3, color: THREE.ColorRepresentation, count: number, size = 2.2, rise = 1.5) {
    const c = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      this.smoke.emit(pos.clone().add(V(rand(-0.6, 0.6), rand(-0.3, 0.3), rand(-0.6, 0.6))), V(rand(-0.8, 0.8), rise * rand(0.5, 1.3), rand(-0.8, 0.8)), c, rand(0.1, 0.24), rand(1.2, 2.6), size * rand(0.5, 0.9), { drag: 0.5, gravity: -0.4, endSize: size * 2.2 });
    }
  }

  /** Low dust / spray skirt kicked out along the ground (foot plants, debris bounces). */
  dust(pos: THREE.Vector3, color: THREE.ColorRepresentation, count: number, speed = 5) {
    const c = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      const a = rand(0, Math.PI * 2);
      const s = speed * rand(0.4, 1);
      this.smoke.emit(V(pos.x, 0.25, pos.z), V(Math.cos(a) * s, rand(0.2, 1.4), Math.sin(a) * s), c, rand(0.08, 0.18), rand(0.8, 1.8), rand(0.9, 1.6), { drag: 2.2, gravity: -0.2, endSize: rand(3, 5) });
    }
  }

  /** How far a pop carries (world units): a hit on the head lights the head, not the pale belly below it. */
  reach = 60;
  /** Under 1 on a small Kaiju: the same light that rims a big one would bleach it from head to tail. */
  gain = 1;
  /** A brief local light pop on the fighters (never a screen flash). */
  flash(pos: THREE.Vector3, color: THREE.ColorRepresentation, intensity: number, dur = 0.3) {
    const f = this.flashes.reduce((a, b) => (a.t / a.dur > b.t / b.dur ? a : b));
    f.t = 0;
    f.dur = dur;
    const u = unit.s;
    f.peak = Math.min(FLASH_CAP, intensity) * this.gain * u ** 1.6;
    f.light.color.set(color);
    f.light.distance = this.reach;
    // Off the surface, back towards the lens (behind the squad): a light touching armour burns a white hole in it.
    f.light.position.set(pos.x - 4.4, pos.y + 1.4, pos.z + 2).multiplyScalar(u);
  }

  /** Spark head + trail travelling along an arc (energy gifts, flicked cards). */
  tracer(a: THREE.Vector3, b: THREE.Vector3, color: THREE.ColorRepresentation, o: { dur?: number; arc?: number; size?: number; delay?: number; side?: number; onHit?: () => void } = {}) {
    const mid = a.clone().lerp(b, 0.5).add(V(0, o.arc ?? 4, o.side ?? 0));
    this.tracers.push({ a: a.clone(), b: b.clone(), c: mid, color: new THREE.Color(color), size: o.size ?? 0.5, t: 0, dur: o.dur ?? 0.3, delay: o.delay ?? 0, onHit: o.onHit });
  }

  /** Charging-attack orb on an enemy part: grows with `level`, fizzles when the part breaks. */
  charge(key: number, pos: THREE.Vector3, level: number, color: THREE.ColorRepresentation) {
    let o = this.orbs.get(key);
    const u = unit.s;
    if (!o) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      sprite.renderOrder = 17;
      this.scene.add(sprite);
      o = { sprite, level: 0, target: 0, pos: pos.clone(), dying: false, u };
      this.orbs.set(key, o);
    }
    o.dying = false;
    o.target = level;
    o.pos.copy(pos).multiplyScalar(u);
    o.u = u;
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

  /** Every orb and flash out, this frame. */
  snuff() {
    for (const o of this.orbs.values()) this.scene.remove(o.sprite);
    this.orbs.clear();
    for (const f of this.flashes) (f.t = f.dur), (f.light.intensity = 0);
  }

  // ------------------------------------------------------------------ frame update

  /** `dtAction`: real time (frozen by hitstop). `dtScene`: bullet-time. */
  update(dtAction: number, dtScene: number) {
    this.time += dtAction;
    // Sparks and smoke live mostly in bullet-time but never fully stall, so bursts stay readable.
    const dtFx = dtScene + (dtAction - dtScene) * 0.22;
    this.sparks.update(dtFx);
    this.smoke.update(dtFx);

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
        this.sparks.emit(p, V(rand(-0.4, 0.4), rand(-0.4, 0.4), rand(-0.4, 0.4)), tr.color.clone().multiplyScalar(1.6), 0.9, 0.5, tr.size, { drag: 2 });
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
      o.sprite.scale.setScalar(Math.max(0.001, o.level * 4.2 * pulse * o.u));
      (o.sprite.material as THREE.SpriteMaterial).opacity = Math.min(0.8, o.level * 1.1);
      if (o.dying && o.level < 0.01) {
        this.scene.remove(o.sprite);
        this.orbs.delete(k);
      } else if (!o.dying && o.level > 0.2 && Math.random() < dtAction * 20 * o.level) {
        // Motes spiralling inward.
        const from = o.pos.clone().add(V(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize().multiplyScalar((3.5 * o.level + 1) * o.u));
        this.sparks.emit(from, o.pos.clone().sub(from).multiplyScalar(1.6), (o.sprite.material as THREE.SpriteMaterial).color.clone().multiplyScalar(1.5), 0.9, 0.6, 0.25 * o.u, {});
      }
    }
  }
}

function bezier(a: THREE.Vector3, c: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 {
  const u = 1 - t;
  return V(u * u * a.x + 2 * u * t * c.x + t * t * b.x, u * u * a.y + 2 * u * t * c.y + t * t * b.y, u * u * a.z + 2 * u * t * c.z + t * t * b.z);
}
