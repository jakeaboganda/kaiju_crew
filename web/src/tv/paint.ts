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
}

/** One per combatant; share it between all of that combatant's materials and animate the uniforms freely. */
export function makePaint(rim: THREE.ColorRepresentation, shadowTint: THREE.ColorRepresentation): Paint {
  return {
    uRimColor: { value: new THREE.Color(rim) },
    uRimStrength: { value: 1 },
    uShadowTint: { value: new THREE.Color(shadowTint) },
    uRimSteps: { value: 3 },
  };
}

const PAINT_PARS = /* glsl */ `
uniform vec3 uRimColor;
uniform float uRimStrength;
uniform vec3 uShadowTint;
uniform float uRimSteps;
`;

const PAINT_MAIN = /* glsl */ `
{
  // atmospheric shadow tint: whatever the lights left dark is lifted toward the tint (keeps a little albedo detail)
  float kpLum = dot(outgoingLight, vec3(0.2126, 0.7152, 0.0722));
  float kpAlb = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  float kpShade = 1.0 - smoothstep(0.0, 0.22, kpLum);
  outgoingLight = mix(outgoingLight, max(outgoingLight, uShadowTint * (0.65 + 0.9 * kpAlb)), kpShade);
  // stepped Fresnel rim: hard bands, brightest at the silhouette
  float kpF = 1.0 - clamp(abs(dot(normalize(nonPerturbedNormal), normalize(vViewPosition))), 0.0, 1.0);
  float kpSteps = max(1.0, floor(uRimSteps + 0.5));
  float kpRamp = clamp((kpF - 0.66) / 0.34, 0.0, 1.0);
  float kpBand = min(floor(kpRamp * (kpSteps + 1.0)), kpSteps) / kpSteps;
  outgoingLight = mix(outgoingLight, uRimColor, clamp(uRimStrength * 0.6 * kpBand * kpBand, 0.0, 0.85));
}
`;

const KEY = '|kc-paint-2';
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
    const anchor = shader.fragmentShader.includes('#include <opaque_fragment>') ? '#include <opaque_fragment>' : '#include <output_fragment>';
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PAINT_PARS}`)
      .replace(anchor, `${PAINT_MAIN}\n${anchor}`);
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
