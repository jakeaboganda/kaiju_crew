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

const TAU = Math.PI * 2;
const v0 = new THREE.Vector3();
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const v3 = new THREE.Vector3();
const v4 = new THREE.Vector3();
const v5 = new THREE.Vector3();
const camRight = new THREE.Vector3();
const camUp = new THREE.Vector3();
const camFwd = new THREE.Vector3();
const m4 = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);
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
// HexWall
// ---------------------------------------------------------------------------------------------
const HEX_EVENTS = 4;
const HEX_CELL = 1.5;

const HEX_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform vec3 uColor;
uniform vec2 uHalf;
uniform float uCover;
uniform float uPresence;
uniform float uGhost;
uniform float uStep;
uniform vec4 uEv[${HEX_EVENTS}];     // s, y, radius, intensity
uniform float uEvKind[${HEX_EVENTS}]; // 0 ripple, 1 gold shockwave, 2 crack
const vec2 HS = vec2(1.0, 1.7320508);
float hash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec2 p = vUv / ${HEX_CELL.toFixed(2)};
  vec4 hc = floor(vec4(p, p - vec2(0.5, 1.0)) / HS.xyxy) + 0.5;
  vec4 h = vec4(p - hc.xy * HS, p - (hc.zw + 0.5) * HS);
  bool first = dot(h.xy, h.xy) < dot(h.zw, h.zw);
  vec2 local = first ? h.xy : h.zw;
  vec2 centre = (first ? hc.xy * HS : (hc.zw + 0.5) * HS) * ${HEX_CELL.toFixed(2)};
  // whole cells only: the panel silhouette is a ragged hex outline, never a straight mesh cut
  vec2 nrm = abs(centre / uHalf);
  float dn = pow(nrm.x * nrm.x * nrm.x + nrm.y * nrm.y * nrm.y, 0.3333);
  if (dn > 1.0) discard;
  vec2 a = abs(local);
  float e = 0.5 - max(dot(a, HS * 0.5), a.x);   // distance to the cell edge, in cell units
  float aa = max(fwidth(e), 1e-4);

  float lit = (uCover > 0.001 && dn <= uCover * 1.02) ? 1.0 : 0.0;
  vec3 col = uColor;
  float edgeGain = mix(0.11 * max(uPresence, uGhost), 1.25 * uPresence, lit);
  float fill = 0.009 * lit * uPresence;
  float thick = 0.024;
  float cellHash = hash2(centre + 3.7);

  for (int i = 0; i < ${HEX_EVENTS}; i++) {
    float inten = uEv[i].w;
    if (inten <= 0.0) continue;
    float d = distance(centre, uEv[i].xy);
    float ring = step(abs(d - uEv[i].z), ${(HEX_CELL * 0.8).toFixed(2)}) * inten;
    if (uEvKind[i] < 0.5) {
      edgeGain = max(edgeGain, 1.7 * ring);
      thick = max(thick, 0.055 * ring);
      fill = max(fill, 0.05 * ring);
    } else if (uEvKind[i] < 1.5) {
      if (ring > 0.0) { col = vec3(1.0, 0.82, 0.4); edgeGain = max(edgeGain, 1.8 * ring); thick = max(thick, 0.065 * ring); fill = max(fill, 0.06 * ring); }
    } else {
      float inside = step(d, uEv[i].z + ${(HEX_CELL * 0.8).toFixed(2)}) * inten;
      float fl = hash2(centre + uStep * 1.37 + float(i));
      if (inside > 0.0) {
        if (fl > 0.5) { col = mix(vec3(1.0, 0.23, 0.18), vec3(1.0, 0.5, 0.2), cellHash); edgeGain = max(edgeGain, 1.5 * inside); thick = max(thick, 0.045); fill = max(fill, 0.05 * inside); }
        else if (fl < 0.22) { edgeGain *= 1.0 - inside; fill *= 1.0 - inside; }
      }
    }
  }

  float edge = 1.0 - smoothstep(thick - aa * 0.5, thick + aa * 0.5, e);
  float core = 1.0 - smoothstep(thick * 0.38 - aa * 0.5, thick * 0.38 + aa * 0.5, e);
  vec3 rgb = col * (edge * edgeGain + fill) + vec3(1.0) * core * min(edgeGain, 1.5) * 0.4;
  gl_FragColor = vec4(rgb, 1.0);
}`;

/** Forward-only curved hex Aegis wall. Group origin = ground point under the panel's apex; local +X faces the enemy. */
export class HexWall {
  readonly group = new THREE.Group();
  /** 0..1: show the faint cell outlines even with no shield (default 0 = wall hidden at zero shield). */
  ghost = 0;
  private mesh: THREE.Mesh;
  private radius: number;
  private height: number;
  private arcHalf: number;
  private cyan = new THREE.Color(AEGIS_CYAN);
  private goldColor = new THREE.Color(AEGIS_GOLD);
  private u = {
    uColor: { value: new THREE.Color(AEGIS_CYAN) },
    uHalf: { value: new THREE.Vector2(1, 1) },
    uCover: { value: 0 },
    uPresence: { value: 0 },
    uGhost: { value: 0 },
    uStep: { value: 0 },
    uEv: { value: [] as THREE.Vector4[] },
    uEvKind: { value: [] as number[] },
  };
  private coverTarget = 0;
  private presenceTarget = 0;
  private goldTarget = 0;
  private gold = 0;
  private evLife = new Float32Array(HEX_EVENTS);
  private evGrow = new Float32Array(HEX_EVENTS);
  private evPeak = new Float32Array(HEX_EVENTS);

  constructor(o: { width?: number; height?: number; radius?: number } = {}) {
    const width = o.width ?? 13;
    this.height = o.height ?? 11;
    const halfAngle = o.radius ? Math.asin(Math.min(1, width / 2 / o.radius)) : (55 * Math.PI) / 180;
    this.radius = o.radius ?? width / 2 / Math.sin(halfAngle);
    this.arcHalf = halfAngle * this.radius;
    const nx = 40;
    const ny = 14;
    const pos = new Float32Array((nx + 1) * (ny + 1) * 3);
    const uv = new Float32Array((nx + 1) * (ny + 1) * 2);
    const idx: number[] = [];
    for (let j = 0; j <= ny; j++) {
      for (let i = 0; i <= nx; i++) {
        const k = j * (nx + 1) + i;
        const th = -halfAngle + (2 * halfAngle * i) / nx;
        const y = (this.height * j) / ny;
        pos[k * 3] = this.radius * Math.cos(th) - this.radius;
        pos[k * 3 + 1] = y;
        pos[k * 3 + 2] = this.radius * Math.sin(th);
        uv[k * 2] = th * this.radius;
        uv[k * 2 + 1] = y - this.height / 2;
        if (i < nx && j < ny) idx.push(k, k + 1, k + nx + 1, k + 1, k + nx + 2, k + nx + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    this.u.uHalf.value.set(this.arcHalf, this.height / 2);
    for (let i = 0; i < HEX_EVENTS; i++) {
      this.u.uEv.value.push(new THREE.Vector4(0, 0, 0, 0));
      this.u.uEvKind.value.push(0);
    }
    const mat = new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: HEX_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.renderOrder = 12;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.group.add(this.mesh);
  }

  /** Covered fraction = shield / incoming (1 when nothing is incoming). Zero shield hides the wall (see `ghost`). */
  set(shield: number, incoming: number, perfect: boolean): void {
    this.presenceTarget = shield > 0 ? 1 : 0;
    this.coverTarget = shield <= 0 ? 0 : incoming > 0 ? Math.min(1, shield / incoming) : 1;
    this.goldTarget = perfect ? 1 : 0;
  }

  /** Skip the stepped ease and show the current targets immediately. */
  snap(): void {
    this.u.uCover.value = this.coverTarget;
    this.u.uPresence.value = this.presenceTarget;
    this.gold = this.goldTarget;
    this.refresh();
  }

  ripple(world: THREE.Vector3): void {
    this.event(world, 0, 1, 1.5, 6);
  }

  impact(world: THREE.Vector3, gold: boolean, strength = 1): void {
    this.event(world, gold ? 1 : 2, Math.min(1.5, Math.max(0.3, strength)), gold ? 1.9 : 1.5, gold ? 7 : 6);
  }

  private event(world: THREE.Vector3, kind: number, peak: number, grow: number, life: number) {
    let slot = 0;
    let best = Infinity;
    for (let i = 0; i < HEX_EVENTS; i++) {
      if (this.evLife[i] < best) {
        best = this.evLife[i];
        slot = i;
      }
    }
    this.group.updateWorldMatrix(true, false);
    v0.copy(world);
    this.group.worldToLocal(v0);
    const th = Math.atan2(v0.z, v0.x + this.radius);
    const s = Math.min(this.arcHalf, Math.max(-this.arcHalf, th * this.radius));
    const y = Math.min(this.height / 2, Math.max(-this.height / 2, v0.y - this.height / 2));
    this.u.uEv.value[slot].set(s, y, 0, peak);
    this.u.uEvKind.value[slot] = kind;
    this.evLife[slot] = life;
    this.evGrow[slot] = grow;
    this.evPeak[slot] = peak;
    this.refresh();
  }

  update(_dtScene: number, steps: number): void {
    if (steps <= 0) {
      if (this.u.uGhost.value !== this.ghost) this.refresh();
      return;
    }
    for (let s = 0; s < steps; s++) {
      const c = this.u.uCover;
      c.value += Math.min(0.14, Math.max(-0.14, this.coverTarget - c.value));
      const p = this.u.uPresence;
      p.value += Math.min(0.34, Math.max(-0.34, this.presenceTarget - p.value));
      this.gold += Math.min(0.34, Math.max(-0.34, this.goldTarget - this.gold));
      for (let i = 0; i < HEX_EVENTS; i++) {
        if (this.evLife[i] <= 0) continue;
        this.evLife[i] -= 1;
        const ev = this.u.uEv.value[i];
        ev.z += this.evGrow[i];
        ev.w = this.evLife[i] <= 0 ? 0 : this.evPeak[i] * Math.min(1, this.evLife[i] / 3);
      }
    }
    this.u.uStep.value = (this.u.uStep.value + steps) % 4096;
    this.refresh();
  }

  private refresh() {
    this.u.uGhost.value = this.ghost;
    if (Math.abs(this.gold - this.goldTarget) < 0.01) this.gold = this.goldTarget;
    this.u.uColor.value.copy(this.cyan).lerp(this.goldColor, this.gold);
    let live = false;
    for (let i = 0; i < HEX_EVENTS; i++) if (this.evLife[i] > 0) live = true;
    this.mesh.visible = live || this.u.uPresence.value > 0.01 || this.ghost > 0.01;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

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
const GLYPH_CHEVRON = 0;
const GLYPH_DIAMOND = 1;
const GLYPH_ARROW = 2;

class Glyphs {
  readonly mesh: THREE.InstancedMesh;
  private color: Float32Array;
  private kind: Float32Array;
  private max: number;
  private n = 0;

  constructor(max: number) {
    this.max = max;
    const geo = new THREE.PlaneGeometry(1, 1);
    this.color = new Float32Array(max * 3);
    this.kind = new Float32Array(max);
    const ca = new THREE.InstancedBufferAttribute(this.color, 3);
    const ka = new THREE.InstancedBufferAttribute(this.kind, 1);
    ca.setUsage(THREE.DynamicDrawUsage);
    ka.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aColor', ca);
    geo.setAttribute('aKind', ka);
    const mat = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        attribute vec3 aColor; attribute float aKind;
        varying vec2 vP; varying vec3 vColor; varying float vKind;
        void main() { vP = uv - 0.5; vColor = aColor; vKind = aKind;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vP; varying vec3 vColor; varying float vKind;
        float tri(vec2 p) { float t = (0.48 - p.x) / 0.9; return (p.x > -0.42 && t > 0.0 && abs(p.y) < 0.46 * t) ? 1.0 : 0.0; }
        void main() {
          float a; float hot = 0.0;
          if (vKind < 0.5) { a = tri(vP) * (1.0 - tri(vP + vec2(0.27, 0.0))); }
          else if (vKind < 1.5) { float d = abs(vP.x) / 0.5 + abs(vP.y) / 0.24; a = step(d, 1.0); hot = step(d, 0.55); }
          else { a = tri(vP); hot = tri(vP * 1.9 + vec2(0.1, 0.0)); }
          if (a < 0.5) discard;
          vec3 base = max(mix(vec3(dot(vColor, vec3(0.2126, 0.7152, 0.0722))), vColor, 1.3), 0.0);
          vec3 c = mix(base, mix(vColor, vec3(1.0, 0.96, 0.84), 0.55) * 1.15, hot);
          gl_FragColor = vec4(c, 1.0);
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 21;
    this.mesh.count = 0;
  }

  begin(): void {
    this.n = 0;
  }
  /** Camera-facing glyph whose +X points along `dir` (world). Requires cameraBasis() to be current. */
  put(kind: number, pos: THREE.Vector3, dir: THREE.Vector3, sx: number, sy: number, color: THREE.Color): void {
    if (this.n >= this.max) return;
    const i = this.n++;
    v3.copy(dir).addScaledVector(camFwd, -dir.dot(camFwd));
    if (v3.lengthSq() < 1e-6) v3.copy(camRight);
    v3.normalize();
    v4.copy(camFwd).negate();
    v5.crossVectors(v4, v3);
    m4.makeBasis(v3, v5, v4);
    const e = m4.elements;
    e[0] *= sx; e[1] *= sx; e[2] *= sx;
    e[4] *= sy; e[5] *= sy; e[6] *= sy;
    e[12] = pos.x; e[13] = pos.y; e[14] = pos.z;
    this.mesh.setMatrixAt(i, m4);
    this.color[i * 3] = color.r;
    this.color[i * 3 + 1] = color.g;
    this.color[i * 3 + 2] = color.b;
    this.kind[i] = kind;
  }
  end(): void {
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.geometry.attributes.aColor.needsUpdate = true;
    this.mesh.geometry.attributes.aKind.needsUpdate = true;
  }
  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}

// ---------------------------------------------------------------------------------------------
// StagedFx
// ---------------------------------------------------------------------------------------------
export type StagedKind = 'crescent' | 'missiles' | 'rail' | 'tether' | 'lock' | 'ring';

interface StagedItem {
  id: number;
  kind: StagedKind;
  from: THREE.Vector3;
  to: THREE.Vector3;
  color: THREE.Color;
  ribbons: Ribbon[];
  firing: boolean;
  t: number;
  dur: number;
  onHit: (() => void) | undefined;
  age: number;
  seed: number;
}

const RIBBON_POINTS = 33;
const NEED: Record<StagedKind, number> = { crescent: 1, missiles: 5, rail: 1, tether: 1, lock: 1, ring: 2 };

export class StagedFx {
  readonly group = new THREE.Group();
  /** ids currently staged or in flight, oldest first (live array: do not mutate). */
  readonly ids: number[] = [];
  private items: StagedItem[] = [];
  private free: Ribbon[] = [];
  private all: Ribbon[] = [];
  private glyphs = new Glyphs(64);
  private nextId = 1;
  private dirty = false;
  private done: (() => void)[] = [];

  constructor(maxRibbons = 28) {
    for (let i = 0; i < maxRibbons; i++) {
      const r = new Ribbon(RIBBON_POINTS);
      this.all.push(r);
      this.free.push(r);
      this.group.add(r.mesh);
    }
    this.group.add(this.glyphs.mesh);
  }

  add(kind: StagedKind, from: THREE.Vector3, to: THREE.Vector3, color: THREE.ColorRepresentation): number {
    const id = this.nextId++;
    const item: StagedItem = {
      id, kind, from: from.clone(), to: to.clone(), color: new THREE.Color(color), ribbons: [],
      firing: false, t: 0, dur: 1, onHit: undefined, age: 0, seed: (id * 0.618034) % 1,
    };
    for (let i = 0; i < NEED[kind] && this.free.length > 0; i++) item.ribbons.push(this.free.pop()!);
    this.items.push(item);
    this.ids.push(id);
    this.dirty = true;
    return id;
  }

  /** Re-anchor a staged graphic (e.g. the weapon or the target moved). */
  move(id: number, from: THREE.Vector3, to: THREE.Vector3): void {
    const it = this.find(id);
    if (!it) return;
    it.from.copy(from);
    it.to.copy(to);
    this.dirty = true;
  }

  /** Unknown / already-finished ids call `onHit` immediately so game flow never stalls. */
  fire(id: number, seconds: number, onHit?: () => void): void {
    const it = this.find(id);
    if (!it) {
      onHit?.();
      return;
    }
    it.firing = true;
    it.t = 0;
    it.dur = Math.max(0.001, seconds);
    it.onHit = onHit;
    this.dirty = true;
  }

  /** Remove one graphic without firing it (no callback). */
  remove(id: number): void {
    const i = this.items.findIndex((x) => x.id === id);
    if (i >= 0) this.release(i);
    this.dirty = true;
  }

  count(kind?: StagedKind): number {
    if (!kind) return this.items.length;
    let n = 0;
    for (const it of this.items) if (it.kind === kind) n++;
    return n;
  }

  clear(): void {
    for (let i = this.items.length - 1; i >= 0; i--) this.release(i);
    this.dirty = true;
  }

  private find(id: number): StagedItem | undefined {
    for (const it of this.items) if (it.id === id) return it;
    return undefined;
  }

  private release(index: number) {
    const it = this.items[index];
    for (const r of it.ribbons) {
      r.hide();
      this.free.push(r);
    }
    it.ribbons.length = 0;
    this.items.splice(index, 1);
    const k = this.ids.indexOf(it.id);
    if (k >= 0) this.ids.splice(k, 1);
  }

  update(dtReal: number, steps: number, camera: THREE.Camera): void {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      if (!it.firing) continue;
      it.t += dtReal;
      if (it.t >= it.dur) {
        if (it.onHit) this.done.push(it.onHit);
        this.release(i);
        this.dirty = true;
      }
    }
    if (steps > 0 || this.dirty) {
      this.dirty = false;
      cameraBasis(camera);
      this.glyphs.begin();
      for (const it of this.items) {
        it.age += steps;
        this.build(it);
      }
      this.glyphs.end();
    }
    if (this.done.length > 0) {
      // callbacks run last so they may add()/fire() freely
      for (let i = 0; i < this.done.length; i++) this.done[i]();
      this.done.length = 0;
    }
  }

  private build(it: StagedItem) {
    const p = it.firing ? Math.min(1, it.t / it.dur) : 0;
    const rb = it.ribbons;
    const col = it.color;
    const dir = v0.subVectors(it.to, it.from);
    const dist = dir.length() || 1;
    dir.multiplyScalar(1 / dist);

    if (it.kind === 'crescent') {
      if (rb.length < 1) return;
      // arc lies in the camera plane; it bulges back toward the launcher, tips reaching for the target
      const B = v1.copy(dir).negate();
      B.addScaledVector(camFwd, -B.dot(camFwd));
      if (B.lengthSq() < 0.04) B.copy(camRight).multiplyScalar(dir.dot(camRight) > 0 ? -1 : 1);
      B.normalize();
      const U = v2.crossVectors(camFwd, B);
      const R = 2.4 * (1 + 0.3 * p);
      const W = 1.0 * (1 + 0.5 * p);
      const back = 2.6 * (1 - p);
      const cx = it.to.x + B.x * (back - R);
      const cy = it.to.y + B.y * (back - R);
      const cz = it.to.z + B.z * (back - R);
      const r = rb[0];
      r.style(col, 0.2, 0.2, 1.0);
      r.begin();
      const N = 25;
      for (let i = 0; i < N; i++) {
        const u = i / (N - 1);
        const phi = (u - 0.5) * 2.7;
        const c = Math.cos(phi) * R;
        const s = Math.sin(phi) * R;
        r.push(cx + B.x * c + U.x * s, cy + B.y * c + U.y * s, cz + B.z * c + U.z * s, W * Math.pow(Math.sin(Math.PI * u), 0.75));
      }
      r.end();
    } else if (it.kind === 'missiles') {
      const n = Math.min(rb.length, 3 + (it.id % 3));
      const S = v1.crossVectors(dir, UP);
      if (S.lengthSq() < 1e-4) S.set(0, 0, 1);
      S.normalize();
      for (let k = 0; k < rb.length; k++) {
        const r = rb[k];
        if (k >= n) {
          r.hide();
          continue;
        }
        const lift = 2.0 + 0.9 * k + dist * 0.06;
        const side = (k - (n - 1) / 2) * 1.7;
        // quadratic Bezier control point
        const mx = (it.from.x + it.to.x) / 2 + S.x * side;
        const my = (it.from.y + it.to.y) / 2 + lift;
        const mz = (it.from.z + it.to.z) / 2 + S.z * side;
        const h0 = 0.74 - 0.06 * k;
        const head = h0 + (1 - h0) * p;
        const tail = p * 0.92 * head;
        r.style(col, 0, 0, 1.1, Math.max(1, Math.round(11 * (head - tail))));
        r.begin();
        const N = 18;
        for (let i = 0; i < N; i++) {
          const t = tail + ((head - tail) * i) / (N - 1);
          const a = (1 - t) * (1 - t);
          const b = 2 * t * (1 - t);
          const c = t * t;
          r.push(a * it.from.x + b * mx + c * it.to.x, a * it.from.y + b * my + c * it.to.y, a * it.from.z + b * mz + c * it.to.z, 0.13);
        }
        r.end();
        // chevron at the head, along the tangent
        const a = (1 - head) * (1 - head);
        const b = 2 * head * (1 - head);
        const c = head * head;
        v2.set(a * it.from.x + b * mx + c * it.to.x, a * it.from.y + b * my + c * it.to.y, a * it.from.z + b * mz + c * it.to.z);
        v5.set(
          2 * (1 - head) * (mx - it.from.x) + 2 * head * (it.to.x - mx),
          2 * (1 - head) * (my - it.from.y) + 2 * head * (it.to.y - my),
          2 * (1 - head) * (mz - it.from.z) + 2 * head * (it.to.z - mz),
        ).normalize();
        v2.addScaledVector(v5, 0.45);
        // put() reads its `dir` (v5) before reusing v3..v5 as scratch; S (v1) survives for the next arc
        this.glyphs.put(GLYPH_CHEVRON, v2, v5, 0.85, 0.85, col);
      }
    } else if (it.kind === 'rail') {
      if (rb.length < 1) return;
      const head = 0.5 + 0.5 * p;
      const tail = Math.max(0, head - 0.36) + 0.3 * p * p;
      const r = rb[0];
      r.style(col, 0.45, 0, 1.1);
      r.begin();
      v1.lerpVectors(it.from, it.to, Math.min(tail, head - 0.02));
      v2.lerpVectors(it.from, it.to, head);
      r.pushV(v1, 0.05);
      r.pushV(v2, 0.17);
      r.end();
      this.glyphs.put(GLYPH_DIAMOND, v2, dir, 1.7, 1.0, col);
    } else if (it.kind === 'tether') {
      if (rb.length < 1) return;
      const S = v1.crossVectors(dir, UP);
      if (S.lengthSq() < 1e-4) S.set(0, 0, 1);
      S.normalize();
      const T = v2.crossVectors(S, dir);
      const r = rb[0];
      r.style(col, 0.4, 0, it.firing ? 1.25 : 1.05);
      r.begin();
      const N = 15;
      const amp = Math.min(1.1, dist * 0.07) * (it.firing ? 1.5 : 1);
      const w = it.firing ? 0.3 : 0.13;
      for (let i = 0; i < N; i++) {
        const t = i / (N - 1);
        const pin = i === 0 || i === N - 1 ? 0 : 1;
        // strict alternation + jitter keeps it a zig-zag rather than a wobble
        const a = pin * amp * (i % 2 === 0 ? 1 : -1) * (0.35 + 0.65 * Math.random());
        const b = pin * amp * 0.6 * (Math.random() - 0.5);
        r.push(
          it.from.x + (it.to.x - it.from.x) * t + T.x * a + S.x * b,
          it.from.y + (it.to.y - it.from.y) * t + T.y * a + S.y * b,
          it.from.z + (it.to.z - it.from.z) * t + T.z * a + S.z * b,
          w,
        );
      }
      r.end();
    } else if (it.kind === 'lock') {
      const rad = it.firing ? 1.5 * (1 - p) + 0.55 : Math.max(1.5, 3.4 - 0.16 * it.age);
      const spin = it.age * 0.26;
      if (rb.length > 0) {
        const r = rb[0];
        r.style(col, 0, 0, 1.05, 16);
        r.begin();
        const N = 33;
        const rr = rad + 0.75;
        for (let i = 0; i < N; i++) {
          const a = (i / (N - 1)) * TAU - spin * 0.5;
          const c = Math.cos(a) * rr;
          const s = Math.sin(a) * rr;
          r.push(it.to.x + camRight.x * c + camUp.x * s, it.to.y + camRight.y * c + camUp.y * s, it.to.z + camRight.z * c + camUp.z * s, 0.07);
        }
        r.end(true);
      }
      for (let k = 0; k < 3; k++) {
        const a = spin + (k * TAU) / 3;
        const c = Math.cos(a);
        const s = Math.sin(a);
        v1.set(camRight.x * c + camUp.x * s, camRight.y * c + camUp.y * s, camRight.z * c + camUp.z * s);
        v2.copy(it.to).addScaledVector(v1, rad);
        v1.negate();
        this.glyphs.put(it.firing ? GLYPH_ARROW : GLYPH_CHEVRON, v2, v1, 1.15, 1.15, col);
      }
    } else {
      // ring: two flat loops on the horizontal plane through `to`
      const k = 1 - 0.85 * p;
      const y = it.to.y + 0.06;
      for (let j = 0; j < rb.length; j++) {
        const r = rb[j];
        const rad = (j === 0 ? 2.5 : 1.75) * k;
        const rot = j === 0 ? 0 : it.age * 0.21;
        r.style(col, j === 0 ? 0.4 : 0, 0, 1.05, j === 0 ? 0 : 10);
        r.begin();
        const N = 33;
        for (let i = 0; i < N; i++) {
          const a = (i / (N - 1)) * TAU + rot;
          r.push(it.to.x + Math.cos(a) * rad, y, it.to.z + Math.sin(a) * rad, (j === 0 ? 0.2 : 0.11) * (1 + p));
        }
        r.end(true);
      }
    }
  }

  dispose(): void {
    for (const r of this.all) r.dispose();
    this.glyphs.dispose();
  }
}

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
