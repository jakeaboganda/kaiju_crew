// Texture bake stage of the Sculta asset pipeline.
//
// Sculta (0.5.x) authors geometry, LSCM UV atlases, MikkTSpace tangents and scalar PBR
// factors, but cannot embed image textures. This stage takes the raw Sculta GLB and, for
// every mesh primitive, rasterises its UV atlas and bakes PBR maps (baseColor, normal,
// metallicRoughness, emissive) from the procedural recipe named by the Sculta material.
// It also turns `socket_*` marker parts into empty transform nodes.
import sharp from 'sharp';
import { readGlb, writeGlb, readAccessor } from './glb.mjs';
import { parseMaterialName } from './recipes.mjs';

export const BAKE_VERSION = 3;
const ALWAYS_EMISSIVE = new Set(['core', 'crystal', 'hardlight', 'neon', 'lava']);

function pow2ceil(x) { let p = 64; while (p < x) p *= 2; return p; }

function bakePrimitive(json, bin, prim, opts) {
  const mat = json.materials[prim.material];
  const parsed = parseMaterialName(mat?.name);
  if (!parsed) throw new Error(`material "${mat?.name}" does not follow <role>__<recipe> naming`);
  if (prim.attributes.TEXCOORD_0 === undefined) throw new Error(`primitive with material "${mat.name}" has no UVs (add | unwrap() in the Sculta script)`);
  if (prim.attributes.TANGENT === undefined) throw new Error(`primitive with material "${mat.name}" has no tangents`);
  const pos = readAccessor(json, bin, prim.attributes.POSITION);
  const nor = readAccessor(json, bin, prim.attributes.NORMAL);
  const uv = readAccessor(json, bin, prim.attributes.TEXCOORD_0);
  const tan = readAccessor(json, bin, prim.attributes.TANGENT);
  const idx = readAccessor(json, bin, prim.indices);

  // Surface area decides the texture resolution (constant texel density).
  let area = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    area += 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
  }
  const N = Math.min(opts.maxTexture, Math.max(128, pow2ceil(Math.sqrt(area / 0.65) * opts.density)));

  const pbr = mat.pbrMetallicRoughness || {};
  const ef = mat.emissiveFactor || [0, 0, 0];
  const emissive = ALWAYS_EMISSIVE.has(parsed.recipe) || ef[0] + ef[1] + ef[2] > 1e-4;
  const base = { rough: pbr.roughnessFactor ?? 0.5, metal: pbr.metallicFactor ?? 0, emissive };
  const fn = parsed.fn, s = parsed.scale;

  const albedo = new Uint8Array(N * N * 3);
  const normal = new Uint8Array(N * N * 3);
  const orm = new Uint8Array(N * N * 3);
  const emis = new Uint8Array(N * N * 3);
  const cover = new Uint8Array(N * N);
  const EPS = 0.012;
  const nn = [0, 0, 0];

  for (let i = 0; i < idx.length; i += 3) {
    const ia = idx[i], ib = idx[i + 1], ic = idx[i + 2];
    const ax = uv[ia * 2] * N, ay = uv[ia * 2 + 1] * N;
    const bx = uv[ib * 2] * N, by = uv[ib * 2 + 1] * N;
    const cx = uv[ic * 2] * N, cy = uv[ic * 2 + 1] * N;
    const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(den) < 1e-9) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) - 1)), x1 = Math.min(N - 1, Math.ceil(Math.max(ax, bx, cx) + 1));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy) - 1)), y1 = Math.min(N - 1, Math.ceil(Math.max(ay, by, cy) + 1));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        let wa = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / den;
        let wb = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / den;
        let wc = 1 - wa - wb;
        // Slightly conservative coverage so chart borders are filled.
        const m = -0.6 / Math.sqrt(Math.abs(den));
        if (wa < m || wb < m || wc < m) continue;
        const inside = wa >= 0 && wb >= 0 && wc >= 0;
        const t = y * N + x;
        if (cover[t] === 2 || (cover[t] === 1 && !inside)) continue;
        cover[t] = inside ? 2 : 1;
        const P = [0, 0, 0], T = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
          P[k] = wa * pos[ia * 3 + k] + wb * pos[ib * 3 + k] + wc * pos[ic * 3 + k];
          nn[k] = wa * nor[ia * 3 + k] + wb * nor[ib * 3 + k] + wc * nor[ic * 3 + k];
          T[k] = wa * tan[ia * 4 + k] + wb * tan[ib * 4 + k] + wc * tan[ic * 4 + k];
        }
        const nl = Math.hypot(nn[0], nn[1], nn[2]) || 1; nn[0] /= nl; nn[1] /= nl; nn[2] /= nl;
        const tl = Math.hypot(T[0], T[1], T[2]) || 1; T[0] /= tl; T[1] /= tl; T[2] /= tl;
        const w = tan[ia * 4 + 3] < 0 ? -1 : 1;
        const Bx = (nn[1] * T[2] - nn[2] * T[1]) * w, By = (nn[2] * T[0] - nn[0] * T[2]) * w, Bz = (nn[0] * T[1] - nn[1] * T[0]) * w;
        const o = fn(P[0], P[1], P[2], nn, base, s);
        const c0 = o.c[0], c1 = o.c[1], c2 = o.c[2], h0 = o.h, r0 = o.r, m0 = o.m, e0 = o.e;
        const hT = fn(P[0] + EPS * T[0], P[1] + EPS * T[1], P[2] + EPS * T[2], nn, base, s).h;
        const hB = fn(P[0] + EPS * Bx, P[1] + EPS * By, P[2] + EPS * Bz, nn, base, s).h;
        let nx = -(hT - h0) / EPS * opts.bump, ny = -(hB - h0) / EPS * opts.bump, nz = 1;
        const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
        const q = t * 3;
        albedo[q] = c0 * 255; albedo[q + 1] = c1 * 255; albedo[q + 2] = c2 * 255;
        normal[q] = (nx * 0.5 + 0.5) * 255; normal[q + 1] = (ny * 0.5 + 0.5) * 255; normal[q + 2] = (nz * 0.5 + 0.5) * 255;
        orm[q] = 255; orm[q + 1] = Math.max(10, r0 * 255); orm[q + 2] = m0 * 255;
        const ev = Math.min(1, Math.max(0, e0)) * 255;
        emis[q] = ev; emis[q + 1] = ev; emis[q + 2] = ev;
      }
    }
  }
  dilate([albedo, normal, orm, emis], cover, N, 6);
  // Unfilled texels of the normal map must still be a valid normal.
  for (let t = 0; t < N * N; t++) if (!cover[t]) { normal[t * 3] = 128; normal[t * 3 + 1] = 128; normal[t * 3 + 2] = 255; }
  return { N, albedo, normal, orm, emis: emissive ? emis : null, emissive, parsed };
}

function dilate(maps, cover, N, passes) {
  for (let p = 0; p < passes; p++) {
    const add = [];
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const t = y * N + x;
      if (cover[t]) continue;
      let src = -1;
      if (x > 0 && cover[t - 1]) src = t - 1;
      else if (x < N - 1 && cover[t + 1]) src = t + 1;
      else if (y > 0 && cover[t - N]) src = t - N;
      else if (y < N - 1 && cover[t + N]) src = t + N;
      if (src >= 0) add.push(t, src);
    }
    for (let i = 0; i < add.length; i += 2) {
      const t = add[i] * 3, sI = add[i + 1] * 3;
      for (const m of maps) { m[t] = m[sI]; m[t + 1] = m[sI + 1]; m[t + 2] = m[sI + 2]; }
    }
    for (let i = 0; i < add.length; i += 2) cover[add[i]] = 1;
  }
}

async function encode(data, N, quality) {
  return sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width: N, height: N, channels: 3 } })
    .jpeg({ quality, chromaSubsampling: '4:4:4' })
    .toBuffer();
}

/**
 * Bake one raw Sculta GLB into a textured game-ready GLB.
 * opts: { density (px/unit), maxTexture, bump, sourceHash }
 */
export async function bakeGlb(inPath, outPath, opts = {}) {
  const o = { density: 44, maxTexture: 1024, bump: 1.6, ...opts };
  const { json, bin } = readGlb(inPath);
  if (!String(json.asset?.generator || '').startsWith('sculta')) throw new Error(`${inPath}: not a Sculta export`);
  const chunks = [bin];
  let binLen = bin.length;
  const pad = () => { const p = (4 - (binLen % 4)) % 4; if (p) { chunks.push(Buffer.alloc(p)); binLen += p; } };
  pad();
  json.images = []; json.textures = []; json.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }];
  const srcMaterials = json.materials || [];
  const outMaterials = [];
  const addTexture = (buf) => {
    pad();
    json.bufferViews.push({ buffer: 0, byteOffset: binLen, byteLength: buf.length });
    chunks.push(buf); binLen += buf.length;
    json.images.push({ bufferView: json.bufferViews.length - 1, mimeType: 'image/jpeg' });
    json.textures.push({ sampler: 0, source: json.images.length - 1 });
    return { index: json.textures.length - 1 };
  };

  // 1. sockets: marker meshes -> empty nodes
  const sockets = [];
  for (const node of json.nodes) {
    if (!node.name?.startsWith('socket_') || node.mesh === undefined) continue;
    const prim = json.meshes[node.mesh].primitives[0];
    const acc = json.accessors[prim.attributes.POSITION];
    const t = node.translation || [0, 0, 0];
    node.translation = [0, 1, 2].map((k) => t[k] + (acc.min[k] + acc.max[k]) / 2);
    delete node.mesh;
    delete node.extras;
    sockets.push(node.name);
  }
  // 2. drop meshes no longer referenced, remap indices
  const used = new Set(json.nodes.filter((n) => n.mesh !== undefined).map((n) => n.mesh));
  const remap = new Map();
  json.meshes = json.meshes.filter((m, i) => { if (!used.has(i)) return false; remap.set(i, remap.size); return true; });
  for (const n of json.nodes) { if (n.mesh !== undefined) n.mesh = remap.get(n.mesh); if (n.extras) delete n.extras; }

  // 3. bake every primitive
  const stats = [];
  for (const mesh of json.meshes) {
    delete mesh.extras;
    for (const prim of mesh.primitives) {
      delete prim.extras;
      if (prim.material === undefined) throw new Error(`mesh "${mesh.name}" has no material`);
      let baked;
      try { baked = bakePrimitive({ ...json, materials: srcMaterials }, bin, prim, o); }
      catch (e) { throw new Error(`mesh "${mesh.name}": ${e.message}`); }
      const src = srcMaterials[prim.material];
      const m = JSON.parse(JSON.stringify(src));
      m.pbrMetallicRoughness = m.pbrMetallicRoughness || {};
      m.pbrMetallicRoughness.baseColorTexture = addTexture(await encode(baked.albedo, baked.N, 88));
      m.pbrMetallicRoughness.metallicRoughnessTexture = addTexture(await encode(baked.orm, baked.N, 86));
      m.pbrMetallicRoughness.metallicFactor = 1;
      m.pbrMetallicRoughness.roughnessFactor = 1;
      m.normalTexture = addTexture(await encode(baked.normal, baked.N, 92));
      if (baked.emissive) {
        m.emissiveTexture = addTexture(await encode(baked.emis, baked.N, 88));
        const ef = m.emissiveFactor || [0, 0, 0];
        if (ef[0] + ef[1] + ef[2] <= 1e-4) m.emissiveFactor = (m.pbrMetallicRoughness.baseColorFactor || [1, 1, 1]).slice(0, 3);
      }
      m.extras = { role: baked.parsed.role, recipe: baked.parsed.recipe };
      outMaterials.push(m);
      prim.material = outMaterials.length - 1;
      stats.push(`${mesh.name}:${baked.parsed.recipe}@${baked.N}`);
    }
  }
  json.materials = outMaterials;
  json.buffers[0].byteLength = binLen;
  json.asset.extras = { ...(json.asset.extras || {}), kaiju_bake: BAKE_VERSION, source_hash: o.sourceHash || '' };
  const outBin = Buffer.concat(chunks);
  writeGlb(outPath, json, outBin);
  return { sockets, stats, bytes: outBin.length };
}
