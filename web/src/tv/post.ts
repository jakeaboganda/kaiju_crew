import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { CctvFeedPass } from './cctv';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

// ---------------------------------------------------------------------------------------------
// Post chain for the TV: RenderPass -> clamped bloom -> ArcaneImpactPass -> OutputPass -> CctvFeedPass.
// The impact pass works on the linear HDR buffer (before tone mapping) and owns every "frame-level"
// graphic effect: shadow halftone, finisher dim, and the 12fps impact-frame sequence.
// Nothing here can white-out the screen: the flash is a bounded lerp toward a luminance-limited tint,
// and the ink frames use an off-white "paper" that never covers the frame (speedlines + silhouette).
// ---------------------------------------------------------------------------------------------

export const BLOOM_THRESHOLD = 0.95;
export const BLOOM_STRENGTH = 0.48;
export const BLOOM_RADIUS = 0.35;

/** Seconds per impact "frame" (one 12fps step). */
const STEP = 1 / 12;
/** Chromatic tear strength for the three tear steps (frames 4, 5, 6 -> ~0.25 s). */
const TEAR = [1, 0.6, 0.28];
/** Highest lerp toward the flash tint (contract: <= 0.55). */
const FLASH_MAX = 0.4;

// How bright the whole picture is, read once per corner from a grid of samples: `vHot` is the share of it
// that is blown out, `vMid` its middle grey as the eye sees it.
const VERT = /* glsl */ `
uniform sampler2D tDiffuse;
varying vec2 vUv;
varying float vHot;
varying float vMid;
void main() {
  vUv = uv;
  float hot = 0.0, mid = 0.0;
  for (int y = 0; y < 8; y++) for (int x = 0; x < 12; x++) {
    vec3 c = clamp(textureLod(tDiffuse, (vec2(float(x), float(y)) + 0.5) / vec2(12.0, 8.0), 0.0).rgb, 0.0, 8.0);
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    hot += smoothstep(0.4, 0.9, l);
    mid += pow(l / (1.0 + l), 0.4545);
  }
  vHot = hot / 96.0;
  vMid = mid / 96.0;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
varying float vHot;
varying float vMid;
uniform sampler2D tDiffuse;
uniform vec2 uRes;
uniform int uMode;          // 0 idle, 1 flash, 2 ink A, 3 ink B, 4 tear
uniform vec2 uCenter;
uniform vec3 uTint;
uniform float uStrength;
uniform vec2 uDir;
uniform float uTear;
uniform float uSeed;
uniform float uHalftone;
uniform float uDim;
uniform float uInk;
uniform float uBulletTimeAmount;   // 0 full speed .. 1 bullet-time
uniform float uBulletTimeDesat;
uniform float uFocalProtect;
uniform float uSaturation;         // colour flood at the start of a climax
uniform float uRedline;
uniform float uGrain;              // grain seed, stepped at 12 fps

float hash1(float n) { return fract(sin(n * 91.3458) * 47453.5453); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
// rough display-referred luma of a linear HDR colour (what the eye will see after tone mapping)
float dluma(vec3 c) { return pow(clamp(luma(c), 0.0, 1.0), 0.4545); }
// the same without a ceiling, so there is still drawing inside a blast
float inkLuma(vec2 uv) { float l = clamp(luma(texture2D(tDiffuse, uv).rgb), 0.0, 60.0); return pow(l / (1.0 + l), 0.4545); }
// No picture goes white: the more of it is blown out, the lower its highlights are folded, hue kept.
vec3 holdWhites(vec3 c) {
  float over = smoothstep(0.02, 0.16, vHot);
  float m = max(c.r, max(c.g, c.b)), knee = 0.18, top = mix(6.0, 0.27, sqrt(over));
  if (over <= 0.0 || m <= knee) return c;
  return c * (knee + (top - knee) * (1.0 - exp(-(m - knee) / (top - knee)))) / m;
}

// Bullet-time grade: matte surfaces drain to steel slate, vivid light sources keep their colour.
vec3 bulletGrade(vec3 c, vec2 uv, float aspect) {
  float mx = max(c.r, max(c.g, c.b));
  // chroma and brightness as the eye will see them (display-referred, highlights kept in hue)
  vec3 d = pow(max(c, 0.0) / max(1.0, mx), vec3(0.4545));
  float hi = max(d.r, max(d.g, d.b));
  float chroma = hi - min(d.r, min(d.g, d.b));
  float focalProtect = smoothstep(0.32, 0.62, chroma) * smoothstep(0.35, 0.75, hi);
  // Forcefields, gills and cooling magma glow darker than that. Pick them out by hue: cyan (blue and
  // green well over red) and orange (green over blue). Night skies, blue or red, are neither.
  float cyan = min(d.g, d.b) - d.r;
  float orange = min(d.r - d.b, 2.5 * (d.g - d.b));
  focalProtect = max(focalProtect, max(smoothstep(0.18, 0.34, cyan), smoothstep(0.26, 0.46, orange)));
  // Blades and vents: any hue, once it is brighter than a sky ever gets.
  focalProtect = max(focalProtect, smoothstep(0.26, 0.42, chroma) * smoothstep(0.58, 0.72, hi));
  float l = luma(c);
  vec3 slate = mix(vec3(l), l * vec3(0.88, 0.95, 1.05), 0.35);
  slate += vec3(0.0070, 0.0123, 0.0194) * 0.5 * (1.0 - smoothstep(0.0, 0.12, l));   // #141D26 in the shadows
  c = mix(c, slate, uBulletTimeAmount * uBulletTimeDesat * (1.0 - focalProtect * uFocalProtect));
  // framing: a cool edge (seared crimson in Redline) and fine grain
  float edge = smoothstep(0.42, 1.0, length((uv - 0.5) * vec2(aspect, 1.0)));
  vec3 rim = mix(vec3(0.010, 0.026, 0.048), vec3(0.120, 0.005, 0.014), uRedline);
  c = c * (1.0 - 0.12 * edge * uBulletTimeAmount) + rim * edge * 0.55 * uBulletTimeAmount;
  float n = fract(sin(dot(gl_FragCoord.xy + uGrain * 61.7, vec2(12.9898, 78.233))) * 43758.5453);
  return c * (1.0 + (n - 0.5) * 0.09 * uBulletTimeAmount);
}

void main() {
  vec2 uv = vUv;
  float aspect = uRes.x / uRes.y;
  vec3 c;

  if (uMode == 4) {
    // directional chromatic tear: RGB split along uDir plus a few displaced slices across it
    vec2 d = normalize(uDir);
    vec2 perp = vec2(-d.y, d.x);
    float band = floor(dot(uv * vec2(aspect, 1.0), perp) * 13.0 + uSeed * 7.0);
    float hb = hash1(band + uSeed * 3.1);
    vec2 slip = d * (hb > 0.62 ? (hash1(band * 1.7 + 4.0) - 0.5) * 0.05 : 0.0) * uTear * uStrength;
    vec2 off = d * vec2(1.0 / aspect, 1.0) * 0.011 * uTear * uStrength;
    c.r = texture2D(tDiffuse, uv + slip + off).r;
    c.g = texture2D(tDiffuse, uv + slip).g;
    c.b = texture2D(tDiffuse, uv + slip - off).b;
  } else {
    c = texture2D(tDiffuse, uv).rgb;
  }

  if (uMode != 2 && uMode != 3) {
    c = holdWhites(max(c, 0.0));
    if (uBulletTimeAmount > 0.0) c = bulletGrade(c, uv, aspect);
    if (uSaturation != 1.0) c = max(mix(vec3(luma(c)), c, uSaturation), 0.0);
  }

  vec2 q = (uv - uCenter) * vec2(aspect, 1.0);   // hit-centred, in screen heights
  float r = length(q);

  if (uMode == 1) {
    // frame 1: a clamped heat flash that stays around the contact point
    float fall = exp(-r * r * 9.0);
    c = mix(min(c, vec3(1.0)), uTint, ${FLASH_MAX.toFixed(2)} * clamp(uStrength, 0.0, 1.0) * fall);
  } else if (uMode == 2 || uMode == 3) {
    // frames 2-3: black & white ink silhouette with radial speedlines
    // Cut against the picture's own middle grey, so a bright one still splits into fighter and ground,
    // then draw the contours in: whoever is inside the blast stays readable.
    float th = max(uMode == 2 ? uInk : uInk * 1.35, vMid * (uMode == 2 ? 1.18 : 1.3));
    float l = inkLuma(uv);
    vec2 px = 1.6 / vec2(uRes.y * aspect, uRes.y) * uRes.y / 720.0;
    float gx = inkLuma(uv + vec2(px.x, 0.0)) - inkLuma(uv - vec2(px.x, 0.0));
    float gy = inkLuma(uv + vec2(0.0, px.y)) - inkLuma(uv - vec2(0.0, px.y));
    float white = step(th, l) * step(abs(gx) + abs(gy), 0.075);
    float ang = atan(q.y, q.x) / 6.2831853 + 0.5;
    float n = uMode == 2 ? 96.0 : 72.0;
    float id = floor(ang * n);
    float f = fract(ang * n) - 0.5;
    float h = hash1(id + uSeed * 17.0 + float(uMode) * 5.0);
    float h2 = hash1(id * 3.7 + uSeed * 29.0);
    float r0 = 0.16 + 0.34 * h;                                   // where this line starts
    float wdt = (0.12 + 0.42 * h2) * clamp((r - r0) / 0.55, 0.0, 1.0);
    float line = (h > 0.38 && r > r0 && abs(f) < wdt) ? 1.0 : 0.0;
    // black lines cut the white areas; a third of the lines are knocked out of the black instead
    float ink = white * (1.0 - line) + (1.0 - white) * line * step(0.7, h2);
    // jagged hard burst right on the hit
    float burst = step(r, 0.045 + 0.05 * hash1(floor(ang * 28.0) + uSeed));
    ink = max(ink, burst);
    vec3 paper = mix(vec3(0.86, 0.84, 0.78), uTint, 0.22);
    c = mix(vec3(0.012, 0.012, 0.02), paper, ink);
  }

  if (uMode != 2 && uMode != 3) {
    // shadow-only comic halftone: 45-degree dot screen, dots grow as the shadow deepens
    if (uHalftone > 0.0) {
      float l = dluma(c);
      if (l < 0.22) {
        float cell = max(4.0, uRes.y / 150.0);
        vec2 p = gl_FragCoord.xy / cell;
        p = vec2(p.x + p.y, p.x - p.y) * 0.70710678;
        float dd = length(fract(p) - 0.5);
        float depth = 1.0 - l / 0.22;
        float dotMask = step(dd, 0.18 + 0.30 * depth);
        c *= 1.0 - uHalftone * 0.6 * dotMask * smoothstep(0.0, 0.25, depth);
      }
    }
    c *= 1.0 - 0.55 * uDim;
  }
  gl_FragColor = vec4(c, 1.0);
}`;

const tmpColor = new THREE.Color();

export class ArcaneImpactPass extends Pass {
  /** 0..1 strength of the always-on shadow-only comic halftone dots (only where scene luma < 0.22). */
  halftone = 0;
  /** 0..1 darkening of everything (1 = -55%). */
  dim = 0;
  /** Display-luma threshold of the ink frames (0..1). Lower = more white. */
  inkThreshold = 0.3;
  /** Debug / screenshots: >= 0 pins the running sequence on that frame index (0 = flash, 1-2 = ink, 3-5 = tear). -1 = play. */
  hold = -1;
  /** How far bullet-time drains matte colour (0..1), and how much of that vivid colour is spared. */
  bulletTimeDesat = 0.68;
  focalColorProtect = 0.85;
  /** 0..1: the bullet-time edge turns from steel blue to crimson. */
  redline = 0;
  private slow = false;
  private amount = 0;
  private flood = 0;

  private fsQuad: FullScreenQuad;
  private material: THREE.ShaderMaterial;
  private u = {
    tDiffuse: { value: null as THREE.Texture | null },
    uRes: { value: new THREE.Vector2(1280, 720) },
    uMode: { value: 0 },
    uCenter: { value: new THREE.Vector2(0.5, 0.5) },
    uTint: { value: new THREE.Color(1, 0.6, 0.26) },
    uStrength: { value: 1 },
    uDir: { value: new THREE.Vector2(1, 0) },
    uTear: { value: 0 },
    uSeed: { value: 0 },
    uHalftone: { value: 0 },
    uDim: { value: 0 },
    uInk: { value: 0.3 },
    uBulletTimeAmount: { value: 0 },
    uBulletTimeDesat: { value: 0.68 },
    uFocalProtect: { value: 0.85 },
    uSaturation: { value: 1 },
    uRedline: { value: 0 },
    uGrain: { value: 0 },
  };
  private t = 0;
  private active = false;
  private frameIndex = -1;

  constructor() {
    super();
    this.material = new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: VERT,
      fragmentShader: FRAG,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.fsQuad = new FullScreenQuad(this.material);
  }

  get busy(): boolean {
    return this.active;
  }
  /** Current frame of the running sequence (0 flash, 1-2 ink, 3-5 tear), -1 when idle. */
  get frame(): number {
    return this.active ? this.frameIndex : -1;
  }

  impact(o: { x: number; y: number; color: THREE.ColorRepresentation; strength?: number; dir?: THREE.Vector2 }): void {
    this.u.uCenter.value.set(o.x, o.y);
    // luminance-limit the tint so even a white request cannot flash white
    tmpColor.set(o.color);
    const l = 0.2126 * tmpColor.r + 0.7152 * tmpColor.g + 0.0722 * tmpColor.b;
    if (l > 0.45) tmpColor.multiplyScalar(0.45 / l);
    this.u.uTint.value.copy(tmpColor);
    this.u.uStrength.value = Math.min(1.5, Math.max(0, o.strength ?? 1));
    if (o.dir && o.dir.lengthSq() > 1e-6) this.u.uDir.value.copy(o.dir).normalize();
    else this.u.uDir.value.set(1, 0);
    this.u.uSeed.value = (this.u.uSeed.value * 1.618 + 0.37) % 1;
    this.t = 0;
    this.active = true;
    this.applyFrame(this.hold >= 0 ? this.hold : 0);
  }

  /** Stop the sequence immediately. */
  cancel(): void {
    this.active = false;
    this.frameIndex = -1;
    this.u.uMode.value = 0;
  }

  /** Enter or leave the bullet-time look. `flood` adds the colour pop of a climax on the way out. */
  setBulletTime(on: boolean, flood = true): void {
    if (on === this.slow) return;
    this.slow = on;
    this.flood = !on && flood ? 1 : 0;
  }
  /** 0 = full colour, 1 = full bullet-time grade. */
  get bulletTimeAmount(): number {
    return this.amount;
  }

  private grade(dtReal: number) {
    // 0.40 s in; 0.08 s out, together with the music and the clock.
    this.amount = this.slow ? Math.min(1, this.amount + dtReal / 0.4) : Math.max(0, this.amount - dtReal / 0.08);
    this.u.uBulletTimeAmount.value = this.slow ? this.amount * this.amount * (3 - 2 * this.amount) : this.amount;
    this.u.uSaturation.value = 1 + 0.18 * this.flood;
    this.flood = Math.max(0, this.flood - dtReal / 0.09);
    this.u.uGrain.value = Math.floor(performance.now() / (STEP * 1000)) % 97;
  }

  update(dtReal: number): void {
    this.grade(Math.max(0, dtReal));
    if (!this.active) return;
    if (this.hold >= 0) {
      this.applyFrame(this.hold);
      return;
    }
    // never skip a frame of the sequence, even at a few fps: at most one step per update
    this.t = Math.min(this.t + Math.max(0, dtReal), (this.frameIndex + 1) * STEP + 1e-4);
    const f = Math.floor(this.t / STEP);
    if (f >= 3 + TEAR.length) this.cancel();
    else if (f !== this.frameIndex) this.applyFrame(f);
  }

  private applyFrame(f: number) {
    this.frameIndex = f;
    if (f <= 0) this.u.uMode.value = 1;
    else if (f === 1) this.u.uMode.value = 2;
    else if (f === 2) this.u.uMode.value = 3;
    else {
      this.u.uMode.value = 4;
      this.u.uTear.value = TEAR[Math.min(TEAR.length - 1, f - 3)];
    }
  }

  override setSize(width: number, height: number): void {
    this.u.uRes.value.set(width, height);
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    this.u.tDiffuse.value = readBuffer.texture;
    this.u.uHalftone.value = Math.min(1, Math.max(0, this.halftone));
    this.u.uDim.value = Math.min(1, Math.max(0, this.dim));
    this.u.uInk.value = this.inkThreshold;
    this.u.uBulletTimeDesat.value = this.bulletTimeDesat;
    this.u.uFocalProtect.value = this.focalColorProtect;
    this.u.uRedline.value = Math.min(1, Math.max(0, this.redline));
    if (this.renderToScreen) {
      renderer.setRenderTarget(null);
    } else {
      renderer.setRenderTarget(writeBuffer);
      if (this.clear) renderer.clear();
    }
    this.fsQuad.render(renderer);
  }

  override dispose(): void {
    this.material.dispose();
    this.fsQuad.dispose();
  }
}

export function buildComposer(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  /** Glow is soft by nature: phones compute it at half size and nobody can tell. */
  bloomScale = 1,
): { composer: EffectComposer; bloom: UnrealBloomPass; impact: ArcaneImpactPass; cctv: CctvFeedPass; setSize(w: number, h: number): void } {
  const size = renderer.getSize(new THREE.Vector2());
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(Math.max(1, size.x), Math.max(1, size.y)), BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD);
  composer.addPass(bloom);
  const impact = new ArcaneImpactPass();
  composer.addPass(impact);
  composer.addPass(new OutputPass());
  const cctv = new CctvFeedPass();
  composer.addPass(cctv);
  const setSize = (w: number, h: number) => {
    // EffectComposer.setSize forwards (w, h) x pixelRatio to every pass, including the impact pass
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(w, h);
    const k = renderer.getPixelRatio() * bloomScale;
    if (bloomScale !== 1) bloom.setSize(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  };
  setSize(Math.max(1, size.x), Math.max(1, size.y));
  return { composer, bloom, impact, cctv, setSize };
}
