#!/usr/bin/env node
// Meshy textures arrive as 2K PNG/JPEG sets (5-12 MB a model). Attachments and props are small on
// screen and a Titan wears a dozen at once, so their maps are capped at --max (default 1024) and
// re-encoded as JPEG. The untouched download is kept in assets/meshy_raw/ (not served, not in git).
//   node scripts/shrink-meshy.mjs [--max 1024] public/assets/models/meshy/aegis_buckler.glb ...
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const args = process.argv.slice(2);
const mi = args.indexOf('--max');
const MAX = mi >= 0 ? Number(args.splice(mi, 2)[1]) : 1024;
const RAW = resolve(dirname(fileURLToPath(import.meta.url)), '../../assets/meshy_raw');
mkdirSync(RAW, { recursive: true });
const pad4 = (b, fill = 0) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4), fill)]) : b);

for (const file of args) {
  const src = readFileSync(file);
  if (src.readUInt32LE(0) !== 0x46546c67) throw new Error(`${file}: not a GLB`);
  const jsonLen = src.readUInt32LE(12);
  const j = JSON.parse(src.subarray(20, 20 + jsonLen).toString('utf8'));
  const bin = src.subarray(20 + jsonLen + 8, 20 + jsonLen + 8 + src.readUInt32LE(20 + jsonLen));
  if (j.buffers.length !== 1) throw new Error(`${file}: expected one buffer`);
  const imageViews = new Map((j.images ?? []).map((im, i) => [im.bufferView, i]));
  // An image that carries alpha the material uses must stay a PNG.
  const needsAlpha = new Set();
  for (const m of j.materials ?? []) {
    if (m.alphaMode && m.alphaMode !== 'OPAQUE') {
      const t = m.pbrMetallicRoughness?.baseColorTexture?.index;
      if (t !== undefined) needsAlpha.add(j.textures[t].source);
    }
  }
  let changed = false;
  const parts = [];
  let offset = 0;
  for (let v = 0; v < j.bufferViews.length; v++) {
    const bv = j.bufferViews[v];
    let data = bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
    const img = imageViews.get(v);
    if (img !== undefined) {
      const meta = await sharp(data).metadata();
      const alpha = needsAlpha.has(img);
      const big = Math.max(meta.width, meta.height) > MAX;
      if (big || (!alpha && meta.format !== 'jpeg')) {
        let p = sharp(data);
        if (big) p = p.resize(MAX, MAX, { fit: 'inside' });
        data = alpha ? await p.png({ compressionLevel: 9 }).toBuffer() : await p.flatten({ background: '#000' }).jpeg({ quality: 88, chromaSubsampling: '4:4:4' }).toBuffer();
        j.images[img].mimeType = alpha ? 'image/png' : 'image/jpeg';
        changed = true;
      }
    }
    parts.push(pad4(data));
    bv.byteOffset = offset;
    bv.byteLength = data.length;
    offset += parts[parts.length - 1].length;
  }
  if (!changed) { console.log(`${basename(file)}: already small`); continue; }
  const raw = resolve(RAW, basename(file));
  if (!existsSync(raw)) copyFileSync(file, raw);
  const body = Buffer.concat(parts);
  j.buffers[0].byteLength = body.length;
  const json = pad4(Buffer.from(JSON.stringify(j), 'utf8'), 0x20);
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
  writeFileSync(file, Buffer.concat([head, jh, json, bh, body]));
  console.log(`${basename(file)}: ${(src.length / 1e6).toFixed(1)} MB -> ${((20 + json.length + 8 + body.length) / 1e6).toFixed(2)} MB`);
}
