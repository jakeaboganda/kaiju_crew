// The sky over a raid: one vast eye of cloud turning slowly behind the Kaiju's head, violet and magenta
// folding into crimson, with lightning running out along its arms. The bay and the ambient light use the
// same dome with the storm turned down.
import * as THREE from 'three';

export const skyUniforms = () => ({
  uTop: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uFlash: { value: 0 },
  uTime: { value: 0 }, /** 0 = plain overcast, 1 = the vortex. */ uStorm: { value: 0 }, uSeed: { value: 0 },
  uDeep: { value: new THREE.Color(0x0b0714) }, uViolet: { value: new THREE.Color(0x3a1f5c) }, uHot: { value: new THREE.Color(0xb8357c) }, uBlood: { value: new THREE.Color(0x7c1626) },
});
export type SkyUniforms = ReturnType<typeof skyUniforms>;

export function makeSky(u: SkyUniforms): THREE.Mesh {
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(300, 48, 24),
    new THREE.ShaderMaterial({
      uniforms: u,
      vertexShader: `varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `varying vec3 vDir;
        uniform vec3 uTop, uHorizon, uDeep, uViolet, uHot, uBlood; uniform float uFlash, uTime, uStorm, uSeed;
        float h(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
        float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
        float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * n(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.1; a *= 0.5; } return s; }
        mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
        void main() {
          vec3 d = normalize(vDir);
          float y = clamp(d.y, -0.2, 1.0);
          vec3 c = mix(uHorizon, uTop, pow(smoothstep(-0.05, 0.75, y), 0.6));
          vec2 q = d.xz / (abs(d.y) + 0.35);
          float cloud = n(q * 2.0) * 0.6 + n(q * 5.0) * 0.3 + n(q * 11.0) * 0.1;
          c *= 0.7 + 0.5 * cloud;
          vec3 bolt = vec3(0.0);
          if (uStorm > 0.001) {
            // Flat coordinates about the eye, which hangs over the creature, squashed like a ceiling seen from below.
            vec3 eye = normalize(vec3(0.9, 0.4, 0.02));
            vec3 r = normalize(cross(vec3(0.0, 1.0, 0.0), eye)), w = cross(eye, r);
            float f = dot(d, eye);
            vec2 p = vec2(dot(d, r) * 0.62, dot(d, w) * 1.35) / max(0.12, f + 0.35);
            float R = length(p);
            // Wound tighter towards the eye, and still turning.
            vec2 s = turn(1.15 / (R + 0.16) + uTime * 0.035) * p;
            vec2 s2 = turn(0.8 / (R + 0.2) + uTime * 0.055) * p;
            float warp = fbm(s2 * 3.0 + 7.0);
            float a = fbm(s * vec2(5.2, 5.2) + warp * 1.5);
            float b = fbm(s2 * 9.0 - warp * 1.1 + 13.0);
            // Three arms wound into the eye carry the big shapes; the noise only tears their edges.
            float arm = 0.5 + 0.5 * sin(3.0 * atan(p.y, p.x) + 6.5 * log(R + 0.05) - uTime * 0.1 + (warp - 0.5) * 5.0);
            float mass = smoothstep(0.3, 0.86, a * 0.5 + b * 0.24 + arm * 0.36);
            float lit = exp(-R * 4.6);
            float ridge = pow(1.0 - abs(a * 2.0 - 1.0), 5.0);
            vec3 v = mix(uDeep, uViolet, mass);
            v = mix(v, uBlood, smoothstep(0.35, 0.8, b) * smoothstep(0.95, 0.15, R) * 0.75);
            v = mix(v, uHot, ridge * (0.25 + 0.9 * lit) * 0.8);
            v += uHot * lit * (0.12 + 0.75 * mass) + vec3(1.0, 0.62, 0.8) * exp(-R * 13.0) * 0.45;
            // Under the deck it goes to rain haze, so the skyline still reads.
            v = mix(mix(uHorizon, uViolet, 0.6) * 0.8, v, smoothstep(-0.02, 0.24, d.y));
            v *= 0.24 + 0.72 * mass * mass;
            // Lightning: a torn thread running out from the eye, and the cloud round it lit from inside.
            if (uFlash > 0.002) {
              for (int i = 0; i < 3; i++) {
                float k = float(i) * 2.1 + uSeed * 6.28;
                vec2 dir = vec2(cos(k), sin(k) * 0.5 - 0.35);
                vec2 from = vec2(cos(k * 1.7), sin(k * 2.3)) * 0.12;
                vec2 z = p - from;
                float t = dot(z, normalize(dir));
                float off = dot(z, vec2(-normalize(dir).y, normalize(dir).x));
                float jag = (fbm(vec2(t * 9.0, k * 5.0)) - 0.5) * 0.34 + (n(vec2(t * 42.0, k)) - 0.5) * 0.05;
                float line = abs(off - jag * smoothstep(0.0, 0.25, t));
                float on = step(0.0, t) * smoothstep(0.95, 0.5, t) * step(float(i), 1.0 + uSeed * 2.0);
                bolt += on * (vec3(0.9, 0.75, 1.0) * smoothstep(0.0065, 0.0, line) * 2.2 + vec3(0.62, 0.3, 0.95) * exp(-line * 42.0) * 0.6);
              }
              v += uFlash * (0.08 + 0.45 * mass) * vec3(0.72, 0.45, 0.95) * exp(-R * 1.4);
            }
            c = mix(c, v, uStorm);
          }
          c += uFlash * (1.0 - 0.8 * uStorm) * (0.1 + 0.3 * cloud) * vec3(0.55, 0.65, 0.85) + bolt * uFlash * uStorm * step(0.02, d.y);
          gl_FragColor = vec4(c, 1.0);
        }`,
      side: THREE.BackSide, depthWrite: false, fog: false,
    }),
  );
  // The dearest pixels in the picture: last of the solid things, so none are spent behind the others.
  sky.renderOrder = 100;
  sky.frustumCulled = false;
  return sky;
}
