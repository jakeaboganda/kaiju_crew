// Models the game can do without. `scripts/models-manifest.mjs` lists the ones that are there at build
// time, so nothing is ever asked for that would only come back as a 404.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { releaseAfterUpload } from '../../assets/ScultaAssetLoader';
import { MODEL_ROOT } from '../../shared/device';

const ROOT = MODEL_ROOT;
let listed: Promise<Set<string>> | null = null;
const present = () => (listed ??= fetch(`${ROOT}optional.json`).then((r) => (r.ok ? r.json() : { files: [] })).then((m) => new Set<string>(m.files ?? [])).catch(() => new Set<string>()));

export const hasOptional = async (file: string) => (await present()).has(file);

/** The scene of an optional GLB, or null when it is not there or will not load. */
export async function loadOptional(file: string): Promise<THREE.Group | null> {
  if (!(await present()).has(file)) return null;
  try {
    const { scene } = await new GLTFLoader().loadAsync(ROOT + file);
    scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (m) for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.emissiveMap, m.aoMap]) releaseAfterUpload(t);
    });
    return scene;
  } catch (e) {
    console.info(`optional model ${file} did not load; using the stand-in (${e instanceof Error ? e.message : e})`);
    return null;
  }
}
