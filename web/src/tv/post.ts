import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

// ---------------------------------------------------------------------------------------------
// Post chain for the TV: RenderPass -> clamped bloom -> ArcaneImpactPass -> OutputPass.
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

const FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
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

float hash1(float n) { return fract(sin(n * 91.3458) * 47453.5453); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
// rough display-referred luma of a linear HDR colour (what the eye will see after tone mapping)
float dluma(vec3 c) { return pow(clamp(luma(c), 0.0, 1.0), 0.4545); }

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

  vec2 q = (uv - uCenter) * vec2(aspect, 1.0);   // hit-centred, in screen heights
  float r = length(q);

  if (uMode == 1) {
    // frame 1: clamped tinted flash in three hard radial bands
    float fall = r < 0.22 ? 1.0 : (r < 0.5 ? 0.72 : 0.46);
    c = mix(min(c, vec3(1.0)), uTint, ${FLASH_MAX.toFixed(2)} * clamp(uStrength, 0.0, 1.0) * fall);
  } else if (uMode == 2 || uMode == 3) {
    // frames 2-3: black & white ink silhouette with radial speedlines
    float th = uMode == 2 ? uInk : uInk * 1.35;
    float l = dluma(c);
    float white = step(th, l);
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
  };
  private t = 0;
  private active = false;
  private frameIndex = -1;

  constructor() {
    super();
    this.material = new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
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

  update(dtReal: number): void {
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
): { composer: EffectComposer; bloom: UnrealBloomPass; impact: ArcaneImpactPass; setSize(w: number, h: number): void } {
  const size = renderer.getSize(new THREE.Vector2());
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(Math.max(1, size.x), Math.max(1, size.y)), BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD);
  composer.addPass(bloom);
  const impact = new ArcaneImpactPass();
  composer.addPass(impact);
  composer.addPass(new OutputPass());
  const setSize = (w: number, h: number) => {
    // EffectComposer.setSize forwards (w, h) x pixelRatio to every pass, including the impact pass
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(w, h);
  };
  setSize(Math.max(1, size.x), Math.max(1, size.y));
  return { composer, bloom, impact, setSize };
}
