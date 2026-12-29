import * as THREE from 'three';

// ---------------------------------------------------------------------------------------------
// Hard-edged graphic VFX for the TV (Arcane / Spider-Verse overlays). Everything here is procedural
// effect geometry driven by a stepped 12fps clock: no soft sprites, no fuzzy falloffs.
// All pools are allocated up front; update() paths do not allocate.
// ---------------------------------------------------------------------------------------------

export const AEGIS_CYAN = 0x00d4ff;
export const AEGIS_GOLD = 0xffd166;
export const AMBER = 0xff9b42;
export const DANGER = 0xff3b2f;

const RIBBON_POINTS = 33;
const v0 = new THREE.Vector3();
const camRight = new THREE.Vector3();
const camUp = new THREE.Vector3();
const camFwd = new THREE.Vector3();
const Z = new THREE.Vector3(0, 0, 1);

function cameraBasis(camera: THREE.Camera) {
  const e = camera.matrixWorld.elements;
  camRight.set(e[0], e[1], e[2]).normalize();
  camUp.set(e[4], e[5], e[6]).normalize();
  camFwd.set(-e[8], -e[9], -e[10]).normalize();
}

/** 12fps stepped accumulator for graphic overlays. */
export class SteppedClock {
  readonly stepSeconds: number;
  private acc = 0;
  private n = 0;
  constructor(fps = 12) {
    this.stepSeconds = 1 / fps;
  }
  /** Feed real seconds; returns how many steps elapsed this frame (usually 0 or 1, capped at 4). */
  tick(dt: number): number {
    this.acc += Math.max(0, dt);
    let k = Math.floor(this.acc / this.stepSeconds);
    if (k <= 0) return 0;
    this.acc -= k * this.stepSeconds;
    if (k > 4) k = 4;
    this.n += k;
    return k;
  }
  get step(): number {
    return this.n;
  }
}

// ---------------------------------------------------------------------------------------------
// AegisBarrier
// ---------------------------------------------------------------------------------------------
const AEGIS_GOLD_RIM = 0xffe66d;
/** Resting fill / rim opacity, and the fill a pulse rises to. */
const BARRIER = { fill: 0.13, fillGold: 0.17, rim: 0.5, pulse: 0.28, pulseMs: 350 };

const BARRIER_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform vec3 uColor;
uniform vec3 uRim;
uniform vec2 uHalf;     // half extents of the panel (arc length, height)
uniform float uFill;
uniform float uRimA;
uniform float uPresence;
void main() {
  // One flat tint inside a rounded outline; a thin brighter line on the outline. No pattern at all.
  float r = min(uHalf.x, uHalf.y) * 0.34;
  vec2 q = abs(vUv) - (uHalf - r);
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;   // signed distance to the outline
  float aa = max(fwidth(d), 1e-4);
  float inside = 1.0 - smoothstep(-aa, aa, d);
  float line = inside * smoothstep(-0.085 - aa, -0.085 + aa, d);
  float a = (uFill * inside * (1.0 - line) + uRimA * line) * uPresence;
  if (a <= 0.002) discard;
  gl_FragColor = vec4(mix(uColor, uRim, line), a);
}`;

/**
 * The Aegis shield: a compact curved guard in front of the Titan, one flat transparent colour with a
 * thin rim. Cyan while shield is up, gold when the block is perfect; it swells with shield cover and
 * pulses brighter for 350 ms when an Aegis card lands or a strike hits it. Group origin = ground
 * point under the panel's apex; local +X faces the enemy.
 */
export class AegisBarrier {
  readonly group = new THREE.Group();
  /** Kept for API compatibility; the barrier is hidden at zero shield. */
  ghost = 0;
  private mesh: THREE.Mesh;
  private radius: number;
  private cyan = new THREE.Color(AEGIS_CYAN);
  private goldColor = new THREE.Color(AEGIS_GOLD);
  private u = {
    uColor: { value: new THREE.Color(AEGIS_CYAN) },
    uRim: { value: new THREE.Color(AEGIS_CYAN) },
    uHalf: { value: new THREE.Vector2(1, 1) },
    uFill: { value: BARRIER.fill },
    uRimA: { value: BARRIER.rim },
    uPresence: { value: 0 },
  };
  private presence = 0;
  private presenceTarget = 0;
  private cover = 0;
  private coverTarget = 0;
  private gold = 0;
  private goldTarget = 0;
  private pulseUntil = 0;
  private pulseGold = false;
  private last = performance.now();
  /** Opaque fill right now (for tests). */
  get fill() {
    return this.u.uFill.value * this.u.uPresence.value;
  }

  /** `height` is the top of the guard above the ground: at most 70% of the Titan's height. */
  constructor(o: { width?: number; height?: number; radius?: number; base?: number } = {}) {
    const top = o.height ?? 7;
    const base = o.base ?? 1.5;
    this.radius = o.radius ?? 4.6;
    const halfAngle = Math.asin(Math.min(1, (o.width ?? 6.4) / 2 / this.radius));
    const arcHalf = halfAngle * this.radius;
    const nx = 28;
    const pos = new Float32Array((nx + 1) * 2 * 3);
    const uv = new Float32Array((nx + 1) * 2 * 2);
    const idx: number[] = [];
    for (let j = 0; j <= 1; j++) {
      for (let i = 0; i <= nx; i++) {
        const k = j * (nx + 1) + i;
        const th = -halfAngle + (2 * halfAngle * i) / nx;
        pos[k * 3] = this.radius * Math.cos(th) - this.radius;
        pos[k * 3 + 1] = j ? top : base;
        pos[k * 3 + 2] = this.radius * Math.sin(th);
        uv[k * 2] = th * this.radius;
        uv[k * 2 + 1] = (j ? 1 : -1) * ((top - base) / 2);
        if (i < nx && j < 1) idx.push(k, k + 1, k + nx + 1, k + 1, k + nx + 2, k + nx + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    this.u.uHalf.value.set(arcHalf, (top - base) / 2);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: BARRIER_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      fog: false,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.renderOrder = 12;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    // Swells from its centre as cover grows.
    this.mesh.position.y = 0;
    this.group.add(this.mesh);
    this.pivotY = (top + base) / 2;
  }
  private pivotY: number;

  /** Covered fraction = shield / incoming (1 when nothing is incoming). Zero shield hides the barrier. */
  set(shield: number, incoming: number, perfect: boolean): void {
    this.presenceTarget = shield > 0 ? 1 : 0;
    this.coverTarget = shield <= 0 ? 0 : incoming > 0 ? Math.min(1, shield / incoming) : 1;
    this.goldTarget = perfect ? 1 : 0;
  }

  /** Show the current targets immediately. */
  snap(): void {
    this.presence = this.presenceTarget;
    this.cover = this.coverTarget;
    this.gold = this.goldTarget;
    this.refresh(performance.now());
  }

  /** An Aegis card landed: pulse. */
  ripple(_world?: THREE.Vector3): void {
    this.pulseUntil = performance.now() + BARRIER.pulseMs;
    this.pulseGold = false;
  }

  /** A strike hit the barrier: pulse (gold on a Perfect Block). */
  impact(_world: THREE.Vector3, gold: boolean, _strength = 1): void {
    this.pulseUntil = performance.now() + BARRIER.pulseMs;
    this.pulseGold = gold;
  }

  update(_dtScene: number, _steps: number): void {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const ease = (x: number, to: number, rate: number) => x + (to - x) * Math.min(1, dt * rate);
    // A pulse shows the barrier even at zero shield (a strike that got through still flares it).
    const pulsing = now < this.pulseUntil;
    this.presence = ease(this.presence, pulsing ? 1 : this.presenceTarget, 9);
    this.cover = ease(this.cover, this.coverTarget, 6);
    this.gold = ease(this.gold, pulsing && this.pulseGold ? 1 : this.goldTarget, 12);
    this.refresh(now);
  }

  private refresh(now: number) {
    const left = (this.pulseUntil - now) / BARRIER.pulseMs;
    // Snap up, ease out.
    const pulse = left > 0 ? Math.min(1, left * 2.2) : 0;
    const rest = THREE.MathUtils.lerp(BARRIER.fill, BARRIER.fillGold, this.gold);
    this.u.uFill.value = THREE.MathUtils.lerp(rest, BARRIER.pulse, pulse);
    this.u.uRimA.value = BARRIER.rim + 0.3 * pulse;
    this.u.uPresence.value = this.presence < 0.01 ? 0 : this.presence;
    this.u.uColor.value.copy(this.cyan).lerp(this.goldColor, this.gold);
    this.u.uRim.value.copy(this.cyan).lerp(v0Color.set(AEGIS_GOLD_RIM), this.gold);
    // 62%..100% of full size with cover, about the panel's centre.
    const k = 0.62 + 0.38 * this.cover;
    this.mesh.scale.set(1, k, k);
    this.mesh.position.y = this.pivotY * (1 - k);
    this.mesh.visible = this.u.uPresence.value > 0;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
const v0Color = new THREE.Color();

// ---------------------------------------------------------------------------------------------
// Needles: screen-space ~1px streaks (rain / storm / ash / embers)
// ---------------------------------------------------------------------------------------------
export type NeedleStyle = 'rain' | 'storm' | 'ash' | 'embers' | 'none';

interface NeedleLook {
  vel: [number, number, number];
  len: number;
  minPx: number;
  maxPx: number;
  opacity: number;
  color: number;
  frac: number;
  additive: boolean;
  wobble: number;
  gain: number;
}
const NEEDLE_LOOKS: Record<Exclude<NeedleStyle, 'none'>, NeedleLook> = {
  rain: { vel: [-5, -40, -2], len: 1.5, minPx: 3, maxPx: 40, opacity: 0.22, color: 0x9fc4e8, frac: 0.8, additive: false, wobble: 0, gain: 1 },
  storm: { vel: [-16, -46, -5], len: 1.9, minPx: 4, maxPx: 40, opacity: 0.28, color: 0xa9cdf0, frac: 1, additive: false, wobble: 0, gain: 1 },
  ash: { vel: [-1.4, -1.8, 0.5], len: 0.32, minPx: 2, maxPx: 9, opacity: 0.26, color: 0xb9b2a8, frac: 0.55, additive: false, wobble: 0.5, gain: 1 },
  embers: { vel: [1.0, 2.6, 0.4], len: 0.36, minPx: 2, maxPx: 10, opacity: 0.6, color: 0xff8a3c, frac: 0.45, additive: true, wobble: 0.7, gain: 1.8 },
};
const NEEDLE_BOX = new THREE.Vector3(64, 40, 64);

export class Needles {
  readonly object: THREE.Object3D;
  private mesh: THREE.Mesh;
  private geo: THREE.InstancedBufferGeometry;
  private mat: THREE.ShaderMaterial;
  private count: number;
  private look: NeedleLook | null = null;
  private vel = new THREE.Vector3();
  private u = {
    uDisp: { value: new THREE.Vector3() },
    uCenter: { value: new THREE.Vector3() },
    uSize: { value: NEEDLE_BOX.clone() },
    uDir: { value: new THREE.Vector3(0, -1, 0) },
    uLen: { value: 1 },
    uPx: { value: new THREE.Vector3(1.3, 3, 40) },   // width, min length, max length (pixels at 720p)
    uRes: { value: new THREE.Vector2(1280, 720) },
    uColor: { value: new THREE.Color(0x9fc4e8) },
    uOpacity: { value: 0.22 },
    uWobble: { value: 0 },
    uTime: { value: 0 },
  };

  constructor(count = 3200) {
    this.count = count;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0]), 3));
    geo.setIndex([0, 1, 2, 1, 3, 2]);
    const off = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      off[i * 3] = Math.random();
      off[i * 3 + 1] = Math.random();
      off[i * 3 + 2] = Math.random();
      seed[i] = Math.random();
    }
    geo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(off, 3));
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 1));
    geo.instanceCount = 0;
    this.geo = geo;
    this.mat = new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: /* glsl */ `
        attribute vec3 aOffset; attribute float aSeed;
        uniform vec3 uDisp; uniform vec3 uCenter; uniform vec3 uSize; uniform vec3 uDir; uniform float uLen;
        uniform vec3 uPx; uniform vec2 uRes; uniform float uWobble; uniform float uTime;
        varying float vAlpha;
        void main() {
          float k = 0.75 + 0.25 * floor(aSeed * 2.999);
          vec3 p = aOffset * uSize + uDisp * k;
          p = uCenter + mod(p - uCenter + 0.5 * uSize, uSize) - 0.5 * uSize;
          p.xz += uWobble * vec2(sin(uTime * 0.9 + aSeed * 40.0), cos(uTime * 0.7 + aSeed * 23.0));
          vec4 a = projectionMatrix * viewMatrix * vec4(p, 1.0);
          vec4 b = projectionMatrix * viewMatrix * vec4(p - uDir * uLen * (0.55 + 0.9 * fract(aSeed * 7.31)), 1.0);
          vAlpha = 0.0;
          if (a.w < 0.4 || b.w < 0.4) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          float px = uRes.y / 720.0;
          vec2 sa = a.xy / a.w * uRes * 0.5;
          vec2 sb = b.xy / b.w * uRes * 0.5;
          vec2 d = sb - sa;
          float L = length(d);
          vec2 dir = L > 1e-3 ? d / L : vec2(0.0, 1.0);
          float Lc = clamp(L, uPx.y * px, uPx.z * px);
          vec2 nrm = vec2(-dir.y, dir.x);
          vec2 s = sa + dir * Lc * position.y + nrm * position.x * 0.5 * max(1.0, uPx.x * px);
          gl_Position = vec4(s / (uRes * 0.5) * a.w, a.z, a.w);
          // near streaks full strength, far ones thin out into the fog
          vAlpha = (0.55 + 0.45 * fract(aSeed * 13.7)) * (1.0 - smoothstep(26.0, 46.0, a.w));
        }`,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform vec3 uColor; uniform float uOpacity; varying float vAlpha;
        void main() { if (vAlpha <= 0.003) discard; gl_FragColor = vec4(uColor, uOpacity * vAlpha); }`,
      transparent: true,
      depthWrite: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 9;
    this.mesh.visible = false;
    const res = this.u.uRes.value;
    this.mesh.onBeforeRender = (renderer) => {
      const rt = renderer.getRenderTarget();
      if (rt) res.set(rt.width, rt.height);
      else renderer.getDrawingBufferSize(res);
    };
    this.object = this.mesh;
  }

  setStyle(style: NeedleStyle, color?: THREE.ColorRepresentation): void {
    if (style === 'none') {
      this.look = null;
      this.mesh.visible = false;
      return;
    }
    const look = NEEDLE_LOOKS[style];
    this.look = look;
    this.mesh.visible = true;
    this.vel.set(look.vel[0], look.vel[1], look.vel[2]);
    this.u.uDir.value.copy(this.vel).normalize();
    this.u.uLen.value = look.len;
    this.u.uPx.value.set(1.3, look.minPx, look.maxPx);
    this.u.uOpacity.value = look.opacity;
    this.u.uWobble.value = look.wobble;
    this.u.uColor.value.set(color ?? look.color).multiplyScalar(look.gain);
    this.geo.instanceCount = Math.max(1, Math.floor(this.count * look.frac));
    const blending = look.additive ? THREE.AdditiveBlending : THREE.NormalBlending;
    if (this.mat.blending !== blending) {
      this.mat.blending = blending;
      this.mat.needsUpdate = true;
    }
  }

  update(dtScene: number, camera: THREE.Camera): void {
    if (!this.look) return;
    const d = this.u.uDisp.value;
    const s = this.u.uSize.value;
    d.addScaledVector(this.vel, dtScene);
    // speed classes are k/4 (k = 3,4,5), so wrapping at 4 box sizes is seamless for all of them
    d.x = ((d.x % (4 * s.x)) + 4 * s.x) % (4 * s.x);
    d.y = ((d.y % (4 * s.y)) + 4 * s.y) % (4 * s.y);
    d.z = ((d.z % (4 * s.z)) + 4 * s.z) % (4 * s.z);
    this.u.uTime.value = (this.u.uTime.value + dtScene) % 1000;
    cameraBasis(camera);
    v0.setFromMatrixPosition(camera.matrixWorld).addScaledVector(camFwd, 20);
    this.u.uCenter.value.copy(v0);
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}

// ---------------------------------------------------------------------------------------------
// Shared: camera-facing hard-banded ribbon
// ---------------------------------------------------------------------------------------------
const RIBBON_VERT = /* glsl */ `
attribute vec3 aTan; attribute vec2 aUv; attribute float aW;
uniform float uWScale;
varying vec2 vUv;
void main() {
  vUv = aUv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec3 t = (modelViewMatrix * vec4(aTan, 0.0)).xyz;
  vec3 n = cross(t, mv.xyz);
  float l = length(n);
  n = l > 1e-5 ? n / l : vec3(0.0, 1.0, 0.0);
  mv.xyz += n * aUv.y * aW * 0.5 * uWScale;
  gl_Position = projectionMatrix * mv;
}`;
const RIBBON_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform vec3 uColor; uniform float uAlpha; uniform float uDash; uniform vec2 uTrim;
uniform float uCore; uniform float uEdge; uniform float uGain;
void main() {
  if (vUv.x < uTrim.x || vUv.x > uTrim.y) discard;
  if (uDash > 0.0 && fract(vUv.x * uDash) > 0.58) discard;
  float a = abs(vUv.y);
  vec3 base = max(mix(vec3(dot(uColor, vec3(0.2126, 0.7152, 0.0722))), uColor, 1.3), 0.0);
  vec3 c = base * uGain;
  if (a < uCore) c = mix(uColor, vec3(1.0, 0.96, 0.84), 0.55) * (uGain * 1.12);
  else if (a > 1.0 - uEdge) c = base * 0.3;
  gl_FragColor = vec4(c, uAlpha);
}`;

class Ribbon {
  readonly mesh: THREE.Mesh;
  readonly u = {
    uColor: { value: new THREE.Color(1, 1, 1) },
    uAlpha: { value: 1 },
    uDash: { value: 0 },
    uTrim: { value: new THREE.Vector2(0, 1) },
    uCore: { value: 0.35 },
    uEdge: { value: 0.2 },
    uGain: { value: 1.05 },
    uWScale: { value: 1 },
  };
  private max: number;
  private pos: Float32Array;
  private tan: Float32Array;
  private uv: Float32Array;
  private w: Float32Array;
  private n = 0;
  private geo: THREE.BufferGeometry;

  constructor(maxPoints: number) {
    this.max = maxPoints;
    this.pos = new Float32Array(maxPoints * 6);
    this.tan = new Float32Array(maxPoints * 6);
    this.uv = new Float32Array(maxPoints * 4);
    this.w = new Float32Array(maxPoints * 2);
    const idx: number[] = [];
    for (let i = 0; i < maxPoints - 1; i++) idx.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
    const geo = new THREE.BufferGeometry();
    const dyn = (a: Float32Array, size: number) => {
      const attr = new THREE.BufferAttribute(a, size);
      attr.setUsage(THREE.DynamicDrawUsage);
      return attr;
    };
    geo.setAttribute('position', dyn(this.pos, 3));
    geo.setAttribute('aTan', dyn(this.tan, 3));
    geo.setAttribute('aUv', dyn(this.uv, 2));
    geo.setAttribute('aW', dyn(this.w, 1));
    geo.setIndex(idx);
    geo.setDrawRange(0, 0);
    this.geo = geo;
    const mat = new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: RIBBON_VERT,
      fragmentShader: RIBBON_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 20;
    this.mesh.visible = false;
  }

  style(color: THREE.Color, core: number, edge: number, gain: number, dash = 0): void {
    this.u.uColor.value.copy(color);
    this.u.uCore.value = core;
    this.u.uEdge.value = edge;
    this.u.uGain.value = gain;
    this.u.uDash.value = dash;
    this.u.uAlpha.value = 1;
    this.u.uTrim.value.set(0, 1);
    this.u.uWScale.value = 1;
  }

  begin(): void {
    this.n = 0;
  }
  push(x: number, y: number, z: number, width: number): void {
    if (this.n >= this.max) return;
    const i = this.n++;
    const p = this.pos;
    p[i * 6] = p[i * 6 + 3] = x;
    p[i * 6 + 1] = p[i * 6 + 4] = y;
    p[i * 6 + 2] = p[i * 6 + 5] = z;
    this.w[i * 2] = this.w[i * 2 + 1] = width;
  }
  pushV(p: THREE.Vector3, width: number): void {
    this.push(p.x, p.y, p.z, width);
  }
  end(closed = false): void {
    const n = this.n;
    const p = this.pos;
    const t = this.tan;
    for (let i = 0; i < n; i++) {
      let a = i - 1;
      let b = i + 1;
      if (closed) {
        // first and last point coincide on a closed loop
        if (a < 0) a = n - 2;
        if (b > n - 1) b = 1;
      } else {
        if (a < 0) a = 0;
        if (b > n - 1) b = n - 1;
      }
      const tx = p[b * 6] - p[a * 6];
      const ty = p[b * 6 + 1] - p[a * 6 + 1];
      const tz = p[b * 6 + 2] - p[a * 6 + 2];
      const l = Math.hypot(tx, ty, tz) || 1;
      t[i * 6] = t[i * 6 + 3] = tx / l;
      t[i * 6 + 1] = t[i * 6 + 4] = ty / l;
      t[i * 6 + 2] = t[i * 6 + 5] = tz / l;
      const u = n > 1 ? i / (n - 1) : 0;
      this.uv[i * 4] = this.uv[i * 4 + 2] = u;
      this.uv[i * 4 + 1] = -1;
      this.uv[i * 4 + 3] = 1;
    }
    const g = this.geo;
    g.attributes.position.needsUpdate = true;
    g.attributes.aTan.needsUpdate = true;
    g.attributes.aUv.needsUpdate = true;
    g.attributes.aW.needsUpdate = true;
    g.setDrawRange(0, Math.max(0, n - 1) * 6);
    this.mesh.visible = n > 1;
  }
  hide(): void {
    this.mesh.visible = false;
  }
  dispose(): void {
    this.geo.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

// ---------------------------------------------------------------------------------------------
// Shared: instanced camera-facing glyphs (chevrons, diamonds, arrowheads)

// ---------------------------------------------------------------------------------------------
// Smear: stepped strike ribbons, impact rings and spark spikes
// ---------------------------------------------------------------------------------------------
const SMEAR_TRIM = [0, 0.22, 0.5, 0.76];
const SMEAR_W = [1, 0.85, 0.6, 0.35];
const RING_R = [0.34, 0.62, 0.82, 0.94, 1.0];
const RING_T = [0.3, 0.2, 0.12, 0.07, 0.035];
const SPIKE_OUT = [0.55, 1.0, 1.0, 1.0];
const SPIKE_IN = [0, 0, 0.42, 0.74];

const BURST_FRAG = /* glsl */ `
precision highp float;
varying vec2 vP;
uniform vec3 uColor; uniform float uMode; uniform float uA; uniform float uB; uniform float uSeed; uniform float uCount;
float hash1(float n) { return fract(sin(n * 91.3458) * 47453.5453); }
void main() {
  float r = length(vP);
  float a = 0.0; float hot = 0.0;
  if (uMode < 0.5) {
    // hard ring: outer radius uA, thickness uB; inner third of the band is the hot core
    float inner = uA - uB;
    a = step(r, uA) * step(inner, r);
    hot = step(r, uA - uB * 0.3) * step(inner + uB * 0.3, r);
  } else {
    float ang = atan(vP.y, vP.x) / 6.2831853 + 0.5;
    float id = floor(ang * uCount);
    float f = abs(fract(ang * uCount) - 0.5);
    float len = (0.42 + 0.58 * hash1(id + uSeed * 31.0)) * uA;
    float halfW = 0.5 * (0.3 + 0.45 * hash1(id * 2.3 + uSeed * 11.0));
    float taper = clamp(1.0 - r / len, 0.0, 1.0);
    a = step(f, halfW * taper) * step(uB * len, r);
    hot = step(f, halfW * taper * 0.4) * step(uB * len, r);
    if (uB <= 0.0) { float core = step(r, 0.16 * uA); a = max(a, core); hot = max(hot, core); }
  }
  if (a < 0.5) discard;
  vec3 base = max(mix(vec3(dot(uColor, vec3(0.2126, 0.7152, 0.0722))), uColor, 1.3), 0.0);
  vec3 c = mix(base, mix(uColor, vec3(1.0, 0.96, 0.84), 0.55) * 1.15, hot);
  gl_FragColor = vec4(c, 1.0);
}`;

interface SmearRibbon {
  ribbon: Ribbon;
  stage: number;
}
interface Burst {
  mesh: THREE.Mesh;
  u: { uColor: { value: THREE.Color }; uMode: { value: number }; uA: { value: number }; uB: { value: number }; uSeed: { value: number }; uCount: { value: number } };
  stage: number;
  spikes: boolean;
  facing: boolean;
}

export class Smear {
  readonly object: THREE.Object3D;
  private ribbons: SmearRibbon[] = [];
  private bursts: Burst[] = [];
  private quad = new THREE.PlaneGeometry(2, 2);
  private tmpColor = new THREE.Color();

  constructor(maxRibbons = 6, maxBursts = 12) {
    const group = new THREE.Group();
    for (let i = 0; i < maxRibbons; i++) {
      const ribbon = new Ribbon(RIBBON_POINTS);
      group.add(ribbon.mesh);
      this.ribbons.push({ ribbon, stage: -1 });
    }
    for (let i = 0; i < maxBursts; i++) {
      const u = { uColor: { value: new THREE.Color() }, uMode: { value: 0 }, uA: { value: 1 }, uB: { value: 0.1 }, uSeed: { value: 0 }, uCount: { value: 12 } };
      const mat = new THREE.ShaderMaterial({
        uniforms: u,
        vertexShader: /* glsl */ `varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: BURST_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      });
      const mesh = new THREE.Mesh(this.quad, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 22;
      mesh.visible = false;
      group.add(mesh);
      this.bursts.push({ mesh, u, stage: -1, spikes: false, facing: true });
    }
    this.object = group;
  }

  spawn(points: THREE.Vector3[], color: THREE.ColorRepresentation, width = 1.2): void {
    if (points.length < 2) return;
    // free slot, else recycle the most decayed
    let slot = this.ribbons[0];
    for (const s of this.ribbons) {
      if (s.stage < 0) {
        slot = s;
        break;
      }
      if (s.stage > slot.stage) slot = s;
    }
    const r = slot.ribbon;
    r.style(this.tmpColor.set(color), 0.34, 0.18, 1.05);
    r.begin();
    const N = Math.min(RIBBON_POINTS, points.length);
    for (let i = 0; i < N; i++) {
      const u = N > 1 ? i / (N - 1) : 0;
      const p = points[Math.min(points.length - 1, Math.round(u * (points.length - 1)))];
      // thin tail, fat body, pointed leading edge
      const w = width * (0.08 + 0.92 * Math.pow(u, 0.8)) * Math.min(1, (1 - u) / 0.1 + 0.04);
      r.pushV(p, w);
    }
    r.end();
    slot.stage = 0;
    this.applyRibbon(slot);
  }

  ring(at: THREE.Vector3, color: THREE.ColorRepresentation, size: number, normal?: THREE.Vector3): void {
    const b = this.burstSlot();
    b.spikes = false;
    b.u.uMode.value = 0;
    b.facing = !normal;
    if (normal) b.mesh.quaternion.setFromUnitVectors(Z, v0.copy(normal).normalize());
    this.startBurst(b, at, color, size);
  }

  spikes(at: THREE.Vector3, color: THREE.ColorRepresentation, size: number, count = 14): void {
    const b = this.burstSlot();
    b.spikes = true;
    b.u.uMode.value = 1;
    b.u.uCount.value = Math.max(3, Math.round(count));
    b.facing = true;
    this.startBurst(b, at, color, size);
  }

  private burstSlot(): Burst {
    let slot = this.bursts[0];
    for (const b of this.bursts) {
      if (b.stage < 0) return b;
      if (b.stage > slot.stage) slot = b;
    }
    return slot;
  }

  private startBurst(b: Burst, at: THREE.Vector3, color: THREE.ColorRepresentation, size: number) {
    b.u.uColor.value.set(color);
    b.u.uSeed.value = Math.random();
    b.mesh.position.copy(at);
    b.mesh.scale.setScalar(size);
    b.mesh.visible = true;
    b.stage = 0;
    this.applyBurst(b);
  }

  private applyRibbon(s: SmearRibbon) {
    if (s.stage >= SMEAR_TRIM.length) {
      s.stage = -1;
      s.ribbon.hide();
      return;
    }
    s.ribbon.u.uTrim.value.set(SMEAR_TRIM[s.stage], 1);
    s.ribbon.u.uWScale.value = SMEAR_W[s.stage];
    // last stage: the hot core is gone, only the flat colour slab is left
    s.ribbon.u.uCore.value = s.stage >= SMEAR_TRIM.length - 1 ? 0 : 0.34;
  }

  private applyBurst(b: Burst) {
    const n = b.spikes ? SPIKE_OUT.length : RING_R.length;
    if (b.stage >= n) {
      b.stage = -1;
      b.mesh.visible = false;
      return;
    }
    b.u.uA.value = b.spikes ? SPIKE_OUT[b.stage] : RING_R[b.stage];
    b.u.uB.value = b.spikes ? SPIKE_IN[b.stage] : RING_T[b.stage];
  }

  /** True while anything is on screen. */
  get busy(): boolean {
    for (const s of this.ribbons) if (s.stage >= 0) return true;
    for (const b of this.bursts) if (b.stage >= 0) return true;
    return false;
  }

  update(steps: number, camera: THREE.Camera): void {
    for (let k = 0; k < steps; k++) {
      for (const s of this.ribbons) {
        if (s.stage < 0) continue;
        s.stage++;
        this.applyRibbon(s);
      }
      for (const b of this.bursts) {
        if (b.stage < 0) continue;
        b.stage++;
        this.applyBurst(b);
      }
    }
    for (const b of this.bursts) if (b.stage >= 0 && b.facing) b.mesh.quaternion.copy(camera.quaternion);
  }

  dispose(): void {
    for (const s of this.ribbons) s.ribbon.dispose();
    for (const b of this.bursts) (b.mesh.material as THREE.Material).dispose();
    this.quad.dispose();
  }
}

/**
 * The Chest Cannon's beam: three nested open cylinders (ink outline, colour body, pale core) from the
 * Titan's chest clean through the Kaiju. It slams open, flickers on twos and closes to a thread.
 */
export class CannonBeam {
  readonly group = new THREE.Group();
  private shells: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>[];
  private t = 0;
  private dur = 0;
  private dir = new THREE.Vector3();

  constructor() {
    const geo = new THREE.CylinderGeometry(1, 0.72, 1, 20, 1, true).translate(0, 0.5, 0);
    this.shells = [
      [1.75, 0x05070b, THREE.BackSide],
      [1.5, 0xffffff, THREE.BackSide],
      [0.62, 0xf2faff, THREE.FrontSide],
    ].map(([r, color, side], i) => {
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, side: side as THREE.Side, fog: false }));
      m.userData.r = r;
      m.renderOrder = 14 + i;
      m.frustumCulled = false;
      this.group.add(m);
      return m;
    });
    this.group.visible = false;
  }

  fire(color: THREE.Color, seconds: number) {
    this.shells[1].material.color.copy(color);
    this.t = 0;
    this.dur = seconds;
    this.group.visible = true;
  }

  update(dt: number, from: THREE.Vector3, to: THREE.Vector3) {
    if (!this.group.visible) return;
    this.t += dt;
    if (this.t >= this.dur) {
      this.group.visible = false;
      return;
    }
    const k = this.t / this.dur;
    const step = Math.floor(this.t * 12) % 2;
    const w = Math.min(1, this.t / 0.07) * (k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3) * (step ? 1 : 0.88);
    this.dir.copy(to).sub(from);
    const length = this.dir.length() + 40;
    this.group.position.copy(from);
    this.group.quaternion.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, this.dir.normalize());
    for (const m of this.shells) m.scale.set(m.userData.r * w, length, m.userData.r * w);
  }
}
