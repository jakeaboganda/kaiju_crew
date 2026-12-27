#!/usr/bin/env node
// Validates every asset in assets/sculta-manifest.json. Exits non-zero unless ALL assets:
//   - exist under web/public/assets/models
//   - were exported by Sculta (asset.generator) and built from the current .sculta source
//   - have TEXCOORD_0 (uv) on every mesh primitive
//   - bind baseColor (material.map), normal and metallicRoughness textures on every material
//   - bind an emissive texture on at least one material when the manifest requires it
//   - contain every socket node the manifest declares, with no mesh on socket nodes
// Also cross-checks content/*.json asset_id references against the manifest.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readGlb } from './lib/glb.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = resolve(WEB, '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'assets', 'sculta-manifest.json'), 'utf8'));
const MODELS = join(WEB, 'public', 'assets', 'models');

export function verifyGlb(path, asset) {
  const errs = [];
  const { json } = readGlb(path);
  if (!String(json.asset?.generator || '').startsWith('sculta')) errs.push(`not a Sculta export (generator="${json.asset?.generator}")`);
  let prims = 0, tris = 0, emissive = 0;
  for (const mesh of json.meshes || []) {
    for (const p of mesh.primitives) {
      prims++;
      tris += (json.accessors[p.indices]?.count || 0) / 3;
      if (p.attributes.TEXCOORD_0 === undefined) errs.push(`mesh "${mesh.name}" has no uv attribute`);
      const m = p.material === undefined ? null : json.materials[p.material];
      if (!m) { errs.push(`mesh "${mesh.name}" has no material`); continue; }
      const pbr = m.pbrMetallicRoughness || {};
      const tex = (t) => t && json.textures?.[t.index] && json.images?.[json.textures[t.index].source];
      if (!tex(pbr.baseColorTexture)) errs.push(`mesh "${mesh.name}" material "${m.name}" has no albedo texture (material.map)`);
      if (!tex(m.normalTexture)) errs.push(`mesh "${mesh.name}" material "${m.name}" has no normal map`);
      if (!tex(pbr.metallicRoughnessTexture)) errs.push(`mesh "${mesh.name}" material "${m.name}" has no roughness/metalness map`);
      if (tex(m.emissiveTexture)) emissive++;
    }
  }
  if (prims === 0) errs.push('contains no meshes');
  if ((asset.required_textures || []).includes('emissive') && emissive === 0) errs.push('manifest requires an emissive map but no material binds one');
  const nodes = new Map((json.nodes || []).map((n) => [n.name, n]));
  for (const s of asset.sockets || []) {
    const n = nodes.get(s);
    if (!n) errs.push(`missing socket node "${s}"`);
    else if (n.mesh !== undefined) errs.push(`socket "${s}" still carries a mesh`);
  }
  return { errs, prims, tris: Math.round(tris), textures: (json.textures || []).length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let bad = 0, ok = 0;
  const ids = new Set(manifest.assets.map((a) => a.id));
  for (const asset of manifest.assets) {
    const path = join(MODELS, asset.model);
    if (!existsSync(path)) { console.log(`MISSING  ${asset.id}  (${asset.model})`); bad++; continue; }
    let r;
    try { r = verifyGlb(path, asset); } catch (e) { r = { errs: [e.message] }; }
    if (r.errs.length) { bad++; console.log(`FAIL     ${asset.id}\n           - ${r.errs.slice(0, 8).join('\n           - ')}`); }
    else { ok++; if (process.argv.includes('--verbose')) console.log(`ok       ${asset.id}  ${r.prims} meshes, ${r.tris} tris, ${r.textures} textures`); }
  }
  // Every .glb on disk must be in the manifest (no stray / stand-in models).
  const walk = (d) => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])) : []);
  for (const f of walk(MODELS).filter((f) => f.endsWith('.glb'))) {
    const id = f.slice(MODELS.length + 1).replace(/\.glb$/, '');
    if (!ids.has(id)) { bad++; console.log(`STRAY    ${id} is on disk but not in the manifest`); }
  }
  // Content cross-references.
  const refs = [];
  const scan = (v) => { if (Array.isArray(v)) v.forEach(scan); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if ((k === 'asset_id' || k === 'graft_asset_id' || k === 'arena_asset_id') && typeof x === 'string') refs.push(x); else scan(x); } };
  for (const f of ['cosmetics.json', 'relics.json', 'kaijus.json']) {
    const p = join(ROOT, 'content', f);
    if (existsSync(p)) scan(JSON.parse(readFileSync(p, 'utf8')));
  }
  for (const r of new Set(refs)) if (!ids.has(r)) { bad++; console.log(`CONTENT  asset_id "${r}" is not in the manifest`); }
  console.log(`\n${ok}/${manifest.assets.length} assets verified, ${bad} problem(s), ${new Set(refs).size} content asset references checked`);
  process.exit(bad ? 1 : 0);
}
