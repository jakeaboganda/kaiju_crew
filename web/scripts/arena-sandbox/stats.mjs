#!/usr/bin/env node
// Per-mesh triangle counts, texture sizes and file size of built arena GLBs.
// Usage: node scripts/arena-sandbox/stats.mjs [name ...]
import { readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readGlb } from '../lib/glb.mjs';
const DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'assets', 'models', 'arenas');
const names = process.argv.slice(2).length ? process.argv.slice(2) : readdirSync(DIR).filter((f) => f.endsWith('.glb')).map((f) => f.slice(0, -4));
for (const n of names) {
  const path = join(DIR, `${n}.glb`);
  const { json } = readGlb(path);
  let total = 0; const rows = [];
  for (const m of json.meshes) for (const p of m.primitives) {
    const t = json.accessors[p.indices].count / 3; total += t;
    const mat = json.materials[p.material];
    const bytes = ['baseColorTexture', 'metallicRoughnessTexture'].map((k) => mat.pbrMetallicRoughness[k]).concat([mat.normalTexture, mat.emissiveTexture]).filter(Boolean)
      .reduce((s, t2) => s + json.bufferViews[json.images[json.textures[t2.index].source].bufferView].byteLength, 0);
    rows.push(`  ${m.name.padEnd(16)} ${String(t).padStart(6)} tris  ${mat.name.padEnd(24)} tex ${(bytes / 1e6).toFixed(2)} MB${mat.emissiveTexture ? '  emissive ' + mat.emissiveFactor.map((v) => v.toFixed(2)).join(',') : ''}`);
  }
  console.log(`${n}: ${(statSync(path).size / 1e6).toFixed(2)} MB, ${total} tris, ${json.meshes.length} meshes, ${json.textures.length} textures\n${rows.join('\n')}`);
}
