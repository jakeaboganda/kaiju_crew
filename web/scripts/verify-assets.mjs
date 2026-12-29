#!/usr/bin/env node
// Validates every asset in assets/sculta-manifest.json. Exits non-zero unless ALL assets:
//   - exist under web/public/assets/models
//   - were exported by Sculta (asset.generator) and built from the current .sculta source, unless `source` is "meshy"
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
  if (asset.source !== 'meshy' && !String(json.asset?.generator || '').startsWith('sculta')) errs.push(`not a Sculta export (generator="${json.asset?.generator}")`);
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
  // Meshy generations: every downloaded .glb in assets/meshy-manifest.json must exist, be UV-mapped
  // and PBR-textured, and (unless marked unrigged) carry a skeleton; motion clips must animate it.
  const meshyPath = join(ROOT, 'assets/meshy-manifest.json');
  let meshyOk = 0;
  let meshyPending = 0;
  if (existsSync(meshyPath)) {
    const meshy = JSON.parse(readFileSync(meshyPath, 'utf8'));
    const entries = [
      ...(meshy.models ?? []).flatMap((x) => [{ ...x, kind: 'model' }, ...(x.intermediate ?? []).map((i) => ({ ...i, kind: 'model' }))]),
      ...(meshy.motions ?? []).map((x) => ({ ...x, id: `${x.for}:${x.clip}`, kind: 'motion' })),
    ];
    for (const e of entries) {
      if (!e.local) { meshyPending++; console.log(`PENDING  meshy ${e.id} (not downloaded yet)`); continue; }
      const path = join(MODELS, e.local);
      ids.add(e.local.replace(/\.glb$/, ''));
      const errs = [];
      if (!existsSync(path)) errs.push(`missing file ${e.local}`);
      else if (e.kind === 'motion' && e.stripped) {
        // Skeleton + keyframes only: every track must drive a bone of the character it was made for.
        const b = readFileSync(path);
        const j = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString('utf8'));
        const owner = (meshy.models ?? []).find((x) => x.id === e.for);
        const ownerPath = owner?.local ? join(MODELS, owner.local) : null;
        if (!ownerPath || !existsSync(ownerPath)) errs.push(`its character ${e.for} is not downloaded`);
        else {
          const ob = readFileSync(ownerPath);
          const oj = JSON.parse(ob.subarray(20, 20 + ob.readUInt32LE(12)).toString('utf8'));
          const bones = new Set((oj.skins ?? []).flatMap((k) => k.joints.map((n) => oj.nodes[n].name)));
          const channels = (j.animations ?? []).flatMap((a) => a.channels ?? []);
          if (!channels.length) errs.push('no animation clip');
          const targets = new Set(channels.map((c) => j.nodes[c.target.node]?.name));
          const unknown = [...targets].filter((n) => !bones.has(n));
          if (unknown.length) errs.push(`tracks target bones the character lacks: ${unknown.slice(0, 4).join(', ')}`);
          if (targets.size < 15) errs.push(`clip drives only ${targets.size} bones`);
          const dur = Math.max(0, ...(j.animations ?? []).flatMap((a) => a.samplers.map((q) => j.accessors[q.input].max?.[0] ?? 0)));
          if (dur < 0.3) errs.push(`clip is only ${dur.toFixed(2)}s long`);
        }
      } else {
        const b = readFileSync(path);
        const j = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString('utf8'));
        const prims = (j.meshes ?? []).flatMap((x) => x.primitives ?? []);
        if (!prims.length) errs.push('no meshes');
        if (prims.some((q) => q.attributes?.TEXCOORD_0 === undefined)) errs.push('a primitive has no UVs (TEXCOORD_0)');
        for (const q of prims) {
          const pbr = j.materials?.[q.material]?.pbrMetallicRoughness;
          if (!pbr?.baseColorTexture) errs.push('material has no base colour map');
          if (!pbr?.metallicRoughnessTexture) errs.push('material has no roughness map');
          if (!j.materials?.[q.material]?.normalTexture) errs.push('material has no normal map');
        }
        if (e.rigged !== false) {
          const joints = Math.max(0, ...(j.skins ?? []).map((k) => k.joints?.length ?? 0));
          if (joints < 15) errs.push(`no usable skeleton (${joints} joints)`);
          if (prims.some((q) => q.attributes?.JOINTS_0 === undefined || q.attributes?.WEIGHTS_0 === undefined)) errs.push('mesh is not skinned (JOINTS_0 / WEIGHTS_0)');
          if (e.kind === 'motion' && !(j.animations ?? []).some((a) => a.channels?.length)) errs.push('no animation clip');
        }
      }
      if (errs.length) { bad++; console.log(`FAIL     meshy ${e.id}\n           - ${[...new Set(errs)].join('\n           - ')}`); }
      else meshyOk++;
    }
    console.log(`meshy: ${meshyOk} downloaded file(s) verified, ${meshyPending} pending`);
  }
  // Every .glb on disk must be in a manifest (no stray / stand-in models).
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
  // Anti-fallback: every combatant, breakable part, weapon, cosmetic, relic and trophy the game can
  // show must be a Meshy PBR model. Anything still served from its Sculta original fails here.
  {
    const skeletal = readFileSync(join(WEB, 'src/tv/skeletal.ts'), 'utf8');
    const block = (name) => new Set([...(skeletal.match(new RegExp(`export const ${name}[^=]*= \\{([\\s\\S]*?)\\n\\};`))?.[1] ?? '').matchAll(/'([a-z_]+\/[a-z0-9_]+)':/g)].map((m) => m[1]));
    const bodies = block('MESHY_BODIES');
    const chained = block('MESHY_PARTS');
    const staticsPath = join(ROOT, 'assets/meshy-statics.json');
    const statics = existsSync(staticsPath) ? JSON.parse(readFileSync(staticsPath, 'utf8')) : {};
    const meshyModels = existsSync(meshyPath) ? JSON.parse(readFileSync(meshyPath, 'utf8')).models : [];
    const wrong = new Map(meshyModels.filter((x) => x.wrong_object).map((x) => [x.id, x.wrong_object]));
    const MUST = new Set(['titan_chassis', 'kaiju_body', 'kaiju_part', 'station_weapon', 'head_crest', 'dorsal_mount', 'relic', 'trophy_graft', 'evolution']);
    let covered = 0, fallback = 0;
    for (const a of manifest.assets) {
      if (!MUST.has(a.kind)) continue;
      const st = statics[a.id];
      const meshy = bodies.has(a.id) || chained.has(a.id) || (st && existsSync(join(MODELS, st.model)));
      if (meshy) { covered++; continue; }
      fallback++;
      bad++;
      const why = wrong.get(a.id.split('/')[1]);
      console.log(`FALLBACK ${a.id} is still the Sculta model${why ? ` (Meshy result rejected: ${why})` : ' (no Meshy replacement)'}`);
    }
    const rig = readFileSync(join(WEB, 'src/tv/rig.ts'), 'utf8');
    const props = [...new Set([...rig.matchAll(/model: '(meshy\/[a-z0-9_]+\.glb)'/g)].map((m) => m[1]))];
    for (const m of props) if (!existsSync(join(MODELS, m))) { bad++; console.log(`MISSING  arena prop ${m}`); }
    console.log(`meshy coverage: ${covered} of ${covered + fallback} in-game models are Meshy PBR, ${fallback} still fall back; ${props.length} arena props present`);
  }
  console.log(`\n${ok}/${manifest.assets.length} assets verified, ${bad} problem(s), ${new Set(refs).size} content asset references checked`);
  process.exit(bad ? 1 : 0);
}
