// The paint on the sculpted mechs, their gear and their helmets. The models come with their colours baked
// in; this finds the painted armour in the texture (by saturation and brightness, never by place) and lays
// the pilot's coating over it, keeping the texture's own shading: rivets, seams, chips. Bare metal, joints
// and lamps are left alone. In the station's own colours it is the same pass at part strength, which is
// what takes the toy shine off them.
import * as THREE from 'three';
import type { Livery } from '../shared/liveries';

export interface Coat {
  uCoatA: { value: THREE.Color };
  uCoatB: { value: THREE.Color };
  /** How much of the texture's own hue gives way: 1 for a coating. */
  uCoatK: { value: number };
  /** Lamps and visor. */
  uEye: { value: THREE.Color };
}
export const makeCoat = (l: Livery): Coat => dress({ uCoatA: { value: new THREE.Color() }, uCoatB: { value: new THREE.Color() }, uCoatK: { value: 0 }, uEye: { value: new THREE.Color() } }, l);
export function dress(c: Coat, l: Livery): Coat {
  c.uCoatA.value.set(l.coat[0]);
  c.uCoatB.value.set(l.coat[1]);
  c.uCoatK.value = l.id === 'default' ? 0.8 : 1;
  c.uEye.value.set(l.visor);
  return c;
}

/** GLSL: main plates `a` and trim `b` from saturation `s` and brightness `v` of the texture. */
const MASK: Record<string, { a: string; b: string }> = {
  // Olive drab is hardly a colour; what is one is the hazard striping.
  artillery: { a: 'smoothstep(0.05, 0.13, s) * smoothstep(0.24, 0.34, v) * (1.0 - smoothstep(0.45, 0.6, s) * smoothstep(0.3, 0.45, v))', b: 'max(smoothstep(0.45, 0.6, s) * smoothstep(0.3, 0.45, v), (1.0 - smoothstep(0.2, 0.36, s)) * smoothstep(0.45, 0.62, v))' },
  // The same olive on a far darker texture.
  'pilots/artillery': { a: 'smoothstep(0.05, 0.13, s) * smoothstep(0.1, 0.2, v) * (1.0 - smoothstep(0.45, 0.6, s) * smoothstep(0.3, 0.45, v))', b: 'max(smoothstep(0.45, 0.6, s) * smoothstep(0.3, 0.45, v), (1.0 - smoothstep(0.2, 0.36, s)) * smoothstep(0.45, 0.62, v))' },
  // White armour: found by how bright it is, not by its hue.
  bridge: { a: '(1.0 - smoothstep(0.2, 0.36, s)) * smoothstep(0.42, 0.6, v)', b: 'smoothstep(0.26, 0.44, s) * smoothstep(0.3, 0.45, v)' },
};
const HUED = { a: 'smoothstep(0.26, 0.44, s) * smoothstep(0.14, 0.28, v)', b: '(1.0 - smoothstep(0.2, 0.36, s)) * smoothstep(0.45, 0.62, v)' };
/** Typical luminance of the painted plates and of the trim in each texture (linear). */
const REF: Record<string, [number, number]> = {
  'mechs/aegis': [0.1, 0.557], 'mechs/blade_arm': [0.089, 0.3], 'mechs/artillery': [0.133, 0.37], 'mechs/thrusters': [0.445, 0.568], 'mechs/reactor': [0.358, 0.4], 'mechs/bridge': [0.518, 0.342],
  'pilots/aegis': [0.041, 0.555], 'pilots/blade_arm': [0.06, 0.296], 'pilots/artillery': [0.06, 0.253], 'pilots/thrusters': [0.642, 0.6], 'pilots/reactor': [0.251, 0.304], 'pilots/bridge': [0.527, 0.739],
  'mechs/gear_tower_shield': [0.039, 0.821], 'mechs/gear_jet_wing': [0.656, 0.6], 'mechs/gear_radar_dish': [0.698, 0.735], 'mechs/gear_siege_cannon': [0.095, 0.2],
};
export const COAT_PARS = 'uniform vec3 uCoatA, uCoatB, uEye; uniform float uCoatK;';
/**
 * Goes in after `diffuseColor` holds the bare texture. `file`: the model it is for; `eye`: GLSL name of how
 * much of a lamp this point is. Leaves `kcArmor`, how much of it is painted steel, for `COAT_ROUGH`.
 */
export function coatGlsl(file: string, station: string, eye: string): string {
  const m = MASK[file] ?? MASK[station] ?? HUED, [a, b] = REF[file.replace(/(_rigged)?\.glb$/, '')] ?? [0.2, 0.5];
  return /* glsl */ `
          float kcArmor;
          {
            vec3 q = sqrt(clamp(diffuseColor.rgb, 0.0, 1.0));
            float v = max(q.r, max(q.g, q.b)), s = (v - min(q.r, min(q.g, q.b))) / max(v, 0.001);
            float mb = (${m.b}) * (1.0 - ${eye}), ma = (${m.a}) * (1.0 - ${eye});
            mb *= 1.0 - ma;
            kcArmor = clamp(ma + mb, 0.0, 1.0);
            float l = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)), ka = l / ${a.toFixed(3)}, kb = l / ${b.toFixed(3)};
            // Seams and pits sink, worn edges catch the trim colour.
            float shade = min(ka, 1.0 + 0.45 * (1.0 - exp(1.0 - max(ka, 1.0)))) * mix(0.72, 1.0, smoothstep(0.15, 0.7, ka));
            vec3 pa = mix(uCoatA, uCoatB, 0.22 * smoothstep(1.35, 2.2, ka)) * shade;
            vec3 pb = uCoatB * min(kb, 1.35);
            vec3 worn = mix(vec3(l), diffuseColor.rgb, 0.7) * 0.86;
            vec3 painted = mix(worn, (pa * ma + pb * mb) / max(ma + mb, 0.001), uCoatK);
            painted = mix(painted, vec3(dot(painted, vec3(0.2126, 0.7152, 0.0722))), 0.16) * 0.92;
            diffuseColor.rgb = mix(diffuseColor.rgb, painted, kcArmor);
            // Lamp glass takes the colour of its light.
            diffuseColor.rgb = mix(diffuseColor.rgb, uEye * max(l, 0.25), ${eye} * smoothstep(0.9, 1.0, uCoatK));
          }`;
}
/** After `<roughnessmap_fragment>`: wet painted steel over dull crevices. */
export const COAT_ROUGH = /* glsl */ `
          roughnessFactor = mix(roughnessFactor, clamp(roughnessFactor * 0.5, 0.28, 0.4), kcArmor);`;
/** After `<metalnessmap_fragment>`. */
export const COAT_METAL = /* glsl */ `
          metalnessFactor = mix(metalnessFactor, max(metalnessFactor, 0.34), kcArmor);`;
