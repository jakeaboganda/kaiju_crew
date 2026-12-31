import * as THREE from 'three';

// ---------------------------------------------------------------------------------------------
// Painterly material layer: a stepped graphic Fresnel rim + an atmospheric shadow tint, injected
// into MeshStandardMaterial / MeshPhysicalMaterial fragment shaders. Fragment-only (it uses the
// final shaded `normal` and `vViewPosition`), so skinning, morphs and normal maps all just work,
// and the base colour response (map x color) is untouched.
// ---------------------------------------------------------------------------------------------

export interface Paint {
  uRimColor: { value: THREE.Color };
  uRimStrength: { value: number };
  uShadowTint: { value: THREE.Color };
  uRimSteps: { value: number };
  /** 1 = a projection of light instead of a body. */
  uHolo: { value: number };
  uHoloTime: { value: number };
  /** A Breach Strain in the hide: its colour, how much of it, and where it gathers (1 the top, -1 the belly, 0 all over). */
  uStrain: { value: THREE.Color };
  uStrainAmt: { value: number };
  uStrainUp: { value: number };
}

/** One per combatant; share it between all of that combatant's materials and animate the uniforms freely. */
export function makePaint(rim: THREE.ColorRepresentation, shadowTint: THREE.ColorRepresentation): Paint {
  return {
    uRimColor: { value: new THREE.Color(rim) },
    uRimStrength: { value: 1 },
    uShadowTint: { value: new THREE.Color(shadowTint) },
    uRimSteps: { value: 3 },
    uHolo: { value: 0 },
    uHoloTime: { value: 0 },
    uStrain: { value: new THREE.Color(0xffffff) },
    uStrainAmt: { value: 0 },
    uStrainUp: { value: 0 },
  };
}

const PAINT_PARS = /* glsl */ `
uniform vec3 uRimColor;
uniform float uRimStrength;
uniform vec3 uShadowTint;
uniform float uRimSteps;
uniform float uHolo;
uniform float uHoloTime;
uniform vec3 uStrain;
uniform float uStrainAmt;
uniform float uStrainUp;
`;

const PAINT_MAIN = /* glsl */ `
{
  // atmospheric shadow tint: whatever the lights left dark is lifted toward the tint (keeps a little albedo detail)
  float kpLum = dot(outgoingLight, vec3(0.2126, 0.7152, 0.0722));
  float kpAlb = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  float kpShade = 1.0 - smoothstep(0.0, 0.22, kpLum);
  outgoingLight = mix(outgoingLight, max(outgoingLight, uShadowTint * (0.65 + 0.9 * kpAlb)), kpShade);
  // Breach Strain: the hide takes its hue, gathers it where the strain settles, and lets it through the creases.
  if (uStrainAmt > 0.0) {
    float kpUp = normalize(normal).y * uStrainUp;
    float kpGather = uStrainUp == 0.0 ? 0.45 : smoothstep(-0.15, 0.85, kpUp);
    float kpL = dot(outgoingLight, vec3(0.2126, 0.7152, 0.0722));
    outgoingLight = mix(outgoingLight, uStrain * (0.08 + 1.5 * kpL), uStrainAmt * (0.35 + 0.45 * kpGather));
    float kpCrease = smoothstep(0.10, 0.015, kpAlb) * smoothstep(0.12, 0.6, length(fwidth(normal)) * 2.0);
    outgoingLight += uStrain * uStrainAmt * kpCrease * 0.55;
  }
  // stepped Fresnel rim: hard bands, brightest at the silhouette
  float kpF = 1.0 - clamp(abs(dot(normalize(nonPerturbedNormal), normalize(vViewPosition))), 0.0, 1.0);
  float kpSteps = max(1.0, floor(uRimSteps + 0.5));
  float kpRamp = clamp((kpF - 0.66) / 0.34, 0.0, 1.0);
  float kpBand = min(floor(kpRamp * (kpSteps + 1.0)), kpSteps) / kpSteps;
  outgoingLight = mix(outgoingLight, uRimColor, clamp(uRimStrength * 0.6 * kpBand * kpBand, 0.0, 0.85));
}
`;

// Combat simulator: cyan light with a bright edge, the sculpt's own creases as wires, and scan lines
// climbing through it. Goes in after the output, so it owns the alpha.
const HOLO_MAIN = /* glsl */ `
if (uHolo > 0.5) {
  vec3 hN = normalize(normal);
  float hF = 1.0 - clamp(abs(dot(hN, normalize(vViewPosition))), 0.0, 1.0);
  float hRim = pow(hF, 1.7);
  // Facets: where the surface turns quickly, a wire.
  float hWire = smoothstep(0.10, 0.55, length(fwidth(hN)));
  float hLum = dot(gl_FragColor.rgb, vec3(0.3, 0.55, 0.15));
  float hLine = 0.5 + 0.5 * sin(gl_FragCoord.y * 0.9 - uHoloTime * 7.0);
  float hSweep = exp(-pow(fract(uHoloTime * 0.22 + vViewPosition.y * 0.045) * 9.0 - 1.0, 2.0));
  float hFlick = 0.94 + 0.06 * sin(uHoloTime * 31.0) * sin(uHoloTime * 13.7);
  vec3 hC = vec3(0.0, 0.42, 0.62) * (0.35 + 1.1 * hLum) + vec3(0.05, 0.8, 1.0) * (0.95 * hRim + 0.55 * hWire + 0.5 * hSweep);
  gl_FragColor = vec4(hC * hFlick * (0.78 + 0.22 * hLine), clamp(0.34 + 0.6 * hRim + 0.35 * hWire + 0.3 * hSweep, 0.0, 0.95) * (0.82 + 0.18 * hLine));
}
`;

const KEY = '|kc-paint-4';
const painted = new WeakMap<THREE.Material, { paint: Paint }>();

export function applyPaint(material: THREE.Material, paint: Paint): void {
  if (!(material as THREE.MeshStandardMaterial).isMeshStandardMaterial) return;
  const slot = painted.get(material);
  if (slot) {
    // already injected: just re-point it at the new uniform set
    if (slot.paint !== paint) {
      slot.paint = paint;
      material.needsUpdate = true;
    }
    return;
  }
  const state = { paint };
  painted.set(material, state);
  const prevCompile = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey;
  material.onBeforeCompile = function (this: THREE.Material, shader, renderer) {
    prevCompile.call(this, shader, renderer);
    const p = state.paint;
    shader.uniforms.uRimColor = p.uRimColor;
    shader.uniforms.uRimStrength = p.uRimStrength;
    shader.uniforms.uShadowTint = p.uShadowTint;
    shader.uniforms.uRimSteps = p.uRimSteps;
    shader.uniforms.uHolo = p.uHolo;
    shader.uniforms.uHoloTime = p.uHoloTime;
    shader.uniforms.uStrain = p.uStrain;
    shader.uniforms.uStrainAmt = p.uStrainAmt;
    shader.uniforms.uStrainUp = p.uStrainUp;
    const anchor = shader.fragmentShader.includes('#include <opaque_fragment>') ? '#include <opaque_fragment>' : '#include <output_fragment>';
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PAINT_PARS}`)
      .replace(anchor, `${PAINT_MAIN}\n${anchor}\n${HOLO_MAIN}`);
  };
  material.customProgramCacheKey = function (this: THREE.Material) {
    return prevKey.call(this) + KEY;
  };
  material.needsUpdate = true;
}

/** Convenience: paint every standard material under an object (skips materials already painted with the same Paint). */
export function applyPaintTo(root: THREE.Object3D, paint: Paint): void {
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material;
    if (!m) return;
    if (Array.isArray(m)) for (const x of m) applyPaint(x, paint);
    else applyPaint(m, paint);
  });
}
