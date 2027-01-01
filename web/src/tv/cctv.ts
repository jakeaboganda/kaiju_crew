// The picture is a city surveillance feed: lens vignette, scanlines, sensor grain and a breath of
// colour fringing at the very edge, plus a tear of static whenever the feed changes camera. It sits on
// the WebGL picture only; the tactical display is drawn over it and stays sharp.
import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import type { CameraPreset } from './director';

const GLITCH_S = 0.08;
const FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tDiffuse;
uniform vec2 uRes;
uniform float uTime;
uniform float uSeed;
uniform float uGlitch;
uniform float uCrt;
uniform float uPower;
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main() {
  vec2 uv = vUv;
  float bar = 0.0;
  if (uCrt > 0.0) {
    // The tube bulges: the middle comes forward, the corners stay where they are.
    vec2 q = vUv - 0.5;
    uv = 0.5 + q * (1.0 + 0.3 * dot(q, q)) / 1.15;
    // Switching on: a bright slit that opens to the full picture.
    uv.y = 0.5 + (uv.y - 0.5) / max(0.02, uPower);
    // The refresh bar drags the lines it is passing sideways.
    bar = exp(-pow((fract(vUv.y + uTime * 0.13) - 0.5) * 11.0, 2.0));
    uv.x += 0.0016 * bar + 0.0007 * sin(uv.y * 340.0 + uTime * 9.0) * hash(vec2(uSeed, 4.0));
  }
  float band = floor(uv.y * 46.0);
  if (uGlitch > 0.0) {
    float h = hash(vec2(band, uSeed));
    uv.x += (h - 0.5) * 0.09 * uGlitch * step(0.45, hash(vec2(band * 1.7, uSeed + 3.0)));
  }
  vec2 c = uv - 0.5;
  float r = length(c * vec2(1.0, uRes.y / uRes.x) * 2.0);
  // Fringing: nothing at all in the middle of the frame, 0.0018 of its width in the corners.
  vec2 off = normalize(c + 1e-5) * 0.0018 * smoothstep(0.55, 1.12, r);
  off += vec2(0.0013, 0.0) * uCrt;
  vec3 col = vec3(texture2D(tDiffuse, uv + off).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - off).b);
  // Scanlines a whole number of pixels apart, or they would beat against the panel.
  float pitch = max(3.0, floor(uRes.y / 270.0 + 0.5));
  float line = 0.5 + 0.5 * sin((gl_FragCoord.y / pitch + uTime * 0.35) * 6.2831853);
  col *= 1.0 - 0.055 * line;
  float g = hash(floor(gl_FragCoord.xy / max(1.0, uRes.y / 1080.0)) + uSeed * 37.0) - 0.5;
  col += g * 0.04 * 2.0 * (0.35 + 0.65 * (1.0 - smoothstep(0.35, 1.0, dot(col, vec3(0.333)))));
  col *= 1.0 - 0.28 * smoothstep(0.42, 1.12, r);
  if (uCrt > 0.0) {
    col *= 1.45;
    float snow = hash(floor(gl_FragCoord.xy * vec2(0.5, 1.0) * 1080.0 / uRes.y) + uSeed * 19.0) - 0.5;
    col += snow * (0.055 + 0.1 * bar) + 0.02 * bar;
    // Warm whites, green in the shadows.
    col = mix(col, vec3(dot(col, vec3(0.3, 0.59, 0.11))) * vec3(0.94, 1.05, 0.95), 0.3);
    col *= step(abs(uv.y - 0.5), 0.5);
    col += vec3(0.55, 0.65, 0.6) * (1.0 - uPower) * step(abs(uv.y - 0.5), 0.5);
  }
  if (uGlitch > 0.0) {
    float snow = hash(gl_FragCoord.xy * 0.37 + uSeed * 57.0);
    col = mix(col, vec3(snow * 0.5), 0.35 * uGlitch * step(0.62, hash(vec2(band, uSeed + 9.0))));
  }
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}`;

export class CctvFeedPass extends Pass {
  private u = { tDiffuse: { value: null as THREE.Texture | null }, uRes: { value: new THREE.Vector2(1920, 1080) }, uTime: { value: 0 }, uSeed: { value: 0 }, uGlitch: { value: 0 }, uCrt: { value: 0 }, uPower: { value: 1 } };
  private material = new THREE.ShaderMaterial({ uniforms: this.u, vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`, fragmentShader: FRAG, depthTest: false, depthWrite: false, toneMapped: false });
  private quad = new FullScreenQuad(this.material);
  private left = 0;
  glitches = 0;
  /** The surveillance look is wanted at all (a setting); the tube and a tear show either way. */
  wanted = true;
  private on = 0;

  /** An old tube in front of the picture. It warms up when it comes on, and goes with a tear of static. */
  set crt(on: boolean) {
    if (on === this.crt) return;
    this.u.uCrt.value = on ? 1 : 0;
    this.on = 0;
    if (!on) this.glitch();
  }
  get crt() {
    return this.u.uCrt.value > 0;
  }
  /** Run the switch-on from the start: the picture is about to be seen for the first time. */
  warmUp() {
    this.on = 0;
  }

  /** The feed switched cameras. */
  glitch() {
    this.left = GLITCH_S;
    this.glitches++;
  }
  get tearing() {
    return this.left > 0;
  }
  update(dtReal: number) {
    this.left = Math.max(0, this.left - dtReal);
    this.on = Math.min(1, this.on + dtReal / 0.22);
    this.u.uPower.value = this.crt ? 1 - (1 - this.on) ** 3 : 1;
    this.enabled = this.wanted || this.crt || this.left > 0;
    this.u.uGlitch.value = this.left > 0 ? 0.4 + 0.6 * (this.left / GLITCH_S) : 0;
    this.u.uTime.value = (this.u.uTime.value + dtReal) % 1000;
    this.u.uSeed.value = Math.floor(performance.now() / 41) % 97;
  }
  override setSize(w: number, h: number) {
    this.u.uRes.value.set(w, h);
  }
  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    this.u.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
  override dispose() {
    this.material.dispose();
    this.quad.dispose();
  }
}

const SITE: Record<string, string> = { harbor: 'HARBOR TOWER', downtown: 'DOWNTOWN MAST', caldera: 'CALDERA RIM' };

/** Which camera a shot comes from, and the line stamped on its picture. */
export function feedOf(preset: CameraPreset, arena: string, sim = false): { id: string; text: string } {
  if (sim && preset !== 'bay') return { id: `SIM-${preset === 'cannon' || preset === 'victory' ? preset : '00'}`, text: 'SIM-00 // SHATTERDOME COMBAT SIMULATOR // SAFE MODE' };
  if (preset === 'victory') return { id: 'DRONE-01', text: 'DRONE-01 // VICTORY ORBIT // 50mm TELE' };
  if (preset === 'bay') return { id: 'BAY-01', text: 'BAY-01 // SHATTERDOME GANTRY // STANDBY' };
  if (preset === 'heli') return { id: 'CAM-HELI', text: 'CAM-HELI // RECON-01 // ALT 180M' };
  if (preset === 'drop') return { id: 'CAM-06', text: 'CAM-06 // DROP ZONE // TRACKING' };
  if (preset === 'core') return { id: 'DRONE-03', text: 'DRONE-03 // CORE LOCK // TRACKING' };
  if (preset === 'cannon') return { id: 'CAM-07', text: 'CAM-07 // REACTOR LOCK // HIGH-GAIN' };
  if (preset.startsWith('hero_')) return { id: 'CAM-08', text: 'CAM-08 // SQUAD TRACKER // LIVE' };
  if (preset === 'part_break' || preset === 'strike') return { id: 'CAM-05', text: 'CAM-05 // STREET LEVEL // 50mm // REC ●' };
  if (preset === 'kaiju_low' || preset === 'guard' || preset === 'launch') return { id: 'CAM-05', text: 'CAM-05 // STREET LEVEL // 50mm // REC ●' };
  const site = Object.entries(SITE).find(([k]) => arena.includes(k))?.[1] ?? SITE.harbor;
  return { id: 'CAM-04', text: `CAM-04 // ${site} // GROUND LEVEL // REC ●` };
}
