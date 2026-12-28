#!/usr/bin/env node
// Carry a Meshy retexture onto a model that is already in the game.
//
// A retexture comes back as a new, un-rigged GLB of the same geometry. For a rigged character the
// skeleton, skin weights and clips live in the in-game file, so only the new texture set (and, if
// the unwrap changed, the UVs) is transplanted into it. The meshes must match vertex for vertex;
// if they do not, nothing is written (the body would have to be re-rigged instead).
//
//   node scripts/retex-apply.mjs --check  <in-game.glb> <retextured.glb>     compare only
//   node scripts/retex-apply.mjs [--max 2048] <in-game.glb> <retextured.glb> transplant in place
//
// The untouched in-game file is kept next to the other raw downloads in assets/meshy_raw/pre-retex/.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); if (i < 0) return false; args.splice(i, 1); return true; };
const CHECK = flag('--check');
const mi = args.indexOf('--max');
const MAX = mi >= 0 ? Number(args.splice(mi, 2)[1]) : 2048;
const [targetPath, sourcePath] = args;
const KEEP = resolve(dirname(fileURLToPath(import.meta.url)), '../../assets/meshy_raw/pre-retex');
const pad4 = (b, fill = 0) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4), fill)]) : b);

function read(path) {
  const src = readFileSync(path);
  if (src.readUInt32LE(0) !== 0x46546c67) throw new Error(`${path}: not a GLB`);
  const jsonLen = src.readUInt32LE(12);
  const j = JSON.parse(src.subarray(20, 20 + jsonLen).toString('utf8'));
  const bin = src.subarray(20 + jsonLen + 8, 20 + jsonLen + 8 + src.readUInt32LE(20 + jsonLen));
  return { j, bin };
}
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
/** Float accessor as a Float32Array copy (tightly packed), plus where its bytes live. */
function floats(g, index) {
  const a = g.j.accessors[index];
  const v = g.j.bufferViews[a.bufferView];
  if (a.componentType !== 5126) throw new Error('expected a float accessor');
  const k = SIZE[a.type];
  const stride = v.byteStride ?? k * 4;
  const start = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const out = new Float32Array(a.count * k);
  for (let i = 0; i < a.count; i++) for (let c = 0; c < k; c++) out[i * k + c] = g.bin.readFloatLE(start + i * stride + c * 4);
  return { data: out, count: a.count, k, start, stride };
}
function prims(g) {
  const out = [];
  for (const m of g.j.meshes) for (const p of m.primitives) out.push(p);
  return out;
}
const bounds = (d, k) => {
  const lo = Array(k).fill(Infinity), hi = Array(k).fill(-Infinity);
  for (let i = 0; i < d.length; i++) { const c = i % k; if (d[i] < lo[c]) lo[c] = d[i]; if (d[i] > hi[c]) hi[c] = d[i]; }
  return { lo, hi };
};

const T = read(targetPath), S = read(sourcePath);
const tp = prims(T), sp = prims(S);
const name = basename(targetPath);
if (tp.length !== 1 || sp.length !== 1) { console.log(`${name}: MISMATCH primitives ${tp.length} vs ${sp.length}`); process.exit(3); }
const tPos = floats(T, tp[0].attributes.POSITION), sPos = floats(S, sp[0].attributes.POSITION);
const tUv = floats(T, tp[0].attributes.TEXCOORD_0), sUv = floats(S, sp[0].attributes.TEXCOORD_0);
if (tPos.count !== sPos.count) { console.log(`${name}: MISMATCH vertex count ${tPos.count} vs ${sPos.count}`); process.exit(3); }
// Positions compared after normalising each to its own bounding box (the rigged export is rescaled).
const tb = bounds(tPos.data, 3), sb = bounds(sPos.data, 3);
let dPos = 0;
for (let i = 0; i < tPos.data.length; i++) {
  const c = i % 3;
  const a = (tPos.data[i] - tb.lo[c]) / (tb.hi[c] - tb.lo[c]), b = (sPos.data[i] - sb.lo[c]) / (sb.hi[c] - sb.lo[c]);
  dPos = Math.max(dPos, Math.abs(a - b));
}
let dUv = 0;
for (let i = 0; i < tUv.data.length; i++) dUv = Math.max(dUv, Math.abs(tUv.data[i] - sUv.data[i]));
const sameMesh = dPos < 2e-3;
console.log(`${name}: ${tPos.count} vertices, position diff ${dPos.toExponential(1)} (${sameMesh ? 'same mesh' : 'DIFFERENT mesh'}), uv diff ${dUv.toExponential(1)} (${dUv < 1e-4 ? 'same unwrap' : 'new unwrap'})`);
if (!sameMesh) process.exit(3);
if (CHECK) process.exit(0);

// --- transplant ---------------------------------------------------------------------------------
const bin = Buffer.from(T.bin);
if (dUv >= 1e-4) for (let i = 0; i < tUv.count; i++) for (let c = 0; c < 2; c++) bin.writeFloatLE(sUv.data[i * 2 + c], tUv.start + i * tUv.stride + c * 4);
const tm = T.j.materials[tp[0].material], sm = S.j.materials[sp[0].material];
const slotsOf = (m) => ({
  baseColor: m.pbrMetallicRoughness?.baseColorTexture, metalRough: m.pbrMetallicRoughness?.metallicRoughnessTexture,
  normal: m.normalTexture, emissive: m.emissiveTexture, occlusion: m.occlusionTexture,
});
const imageBytes = (g, tex) => {
  const im = g.j.images[g.j.textures[tex.index].source];
  const v = g.j.bufferViews[im.bufferView];
  return g.bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
};
const replace = new Map(); // target bufferView index -> new bytes
const extra = []; // new images to append
const ts = slotsOf(tm), ss = slotsOf(sm);
const set = (m, slot, ref) => {
  if (slot === 'baseColor') (m.pbrMetallicRoughness ??= {}).baseColorTexture = ref;
  else if (slot === 'metalRough') (m.pbrMetallicRoughness ??= {}).metallicRoughnessTexture = ref;
  else if (slot === 'normal') m.normalTexture = ref;
  else if (slot === 'emissive') m.emissiveTexture = ref;
  else m.occlusionTexture = ref;
};
const done = [];
for (const slot of Object.keys(ss)) {
  if (!ss[slot]) continue;
  let data = imageBytes(S, ss[slot]);
  const meta = await sharp(data).metadata();
  let p = sharp(data);
  if (Math.max(meta.width, meta.height) > MAX) p = p.resize(MAX, MAX, { fit: 'inside' });
  data = await p.flatten({ background: '#000' }).jpeg({ quality: 90, chromaSubsampling: '4:4:4' }).toBuffer();
  if (ts[slot]) {
    const im = T.j.images[T.j.textures[ts[slot].index].source];
    im.mimeType = 'image/jpeg';
    replace.set(im.bufferView, data);
  } else {
    extra.push({ slot, data });
  }
  done.push(slot);
}
if (sm.emissiveFactor) tm.emissiveFactor = sm.emissiveFactor;
if (sm.extensions?.KHR_materials_emissive_strength) {
  (tm.extensions ??= {}).KHR_materials_emissive_strength = sm.extensions.KHR_materials_emissive_strength;
  if (!(T.j.extensionsUsed ??= []).includes('KHR_materials_emissive_strength')) T.j.extensionsUsed.push('KHR_materials_emissive_strength');
}
const parts = [];
let offset = 0;
for (let v = 0; v < T.j.bufferViews.length; v++) {
  const bv = T.j.bufferViews[v];
  const data = replace.get(v) ?? bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
  parts.push(pad4(data));
  bv.byteOffset = offset;
  bv.byteLength = data.length;
  offset += parts[parts.length - 1].length;
}
for (const { slot, data } of extra) {
  T.j.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.length });
  parts.push(pad4(data));
  offset += parts[parts.length - 1].length;
  T.j.images.push({ bufferView: T.j.bufferViews.length - 1, mimeType: 'image/jpeg' });
  T.j.textures.push({ source: T.j.images.length - 1, ...(T.j.samplers?.length ? { sampler: 0 } : {}) });
  set(tm, slot, { index: T.j.textures.length - 1 });
}
mkdirSync(KEEP, { recursive: true });
if (!existsSync(resolve(KEEP, name))) copyFileSync(targetPath, resolve(KEEP, name));
const body = Buffer.concat(parts);
T.j.buffers[0].byteLength = body.length;
const json = pad4(Buffer.from(JSON.stringify(T.j), 'utf8'), 0x20);
const head = Buffer.alloc(12);
head.writeUInt32LE(0x46546c67, 0);
head.writeUInt32LE(2, 4);
head.writeUInt32LE(12 + 8 + json.length + 8 + body.length, 8);
const jh = Buffer.alloc(8);
jh.writeUInt32LE(json.length, 0);
jh.writeUInt32LE(0x4e4f534a, 4);
const bh = Buffer.alloc(8);
bh.writeUInt32LE(body.length, 0);
bh.writeUInt32LE(0x004e4942, 4);
writeFileSync(targetPath, Buffer.concat([head, jh, json, bh, body]));
console.log(`${name}: transplanted ${done.join(', ')}${dUv >= 1e-4 ? ' + UVs' : ''} -> ${((20 + json.length + 8 + body.length) / 1e6).toFixed(2)} MB`);
