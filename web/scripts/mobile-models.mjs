#!/usr/bin/env node
// The last step of `npm run build`: a second set of models for iPhone and iPad in
// dist/assets/models-mobile. Same meshes, rigs and clips; textures capped at 1024 px and
// recompressed. A 2048 px texture takes 22 MB of GPU memory whatever its file size and an arena has
// sixteen of them, which is enough for iOS to close the tab. Results are cached by content.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const WEB = fileURLToPath(new URL('../', import.meta.url));
const SRC = join(WEB, 'public/assets/models');
const OUT = join(WEB, 'dist/assets/models-mobile');
const CACHE = join(WEB, 'node_modules/.cache/mobile-models');
const MAX = 1024;
const VERSION = `1:${MAX}`;
const pad4 = (n) => (n + 3) & ~3;

async function shrink(glb) {
  const jsonLen = glb.readUInt32LE(12);
  const doc = JSON.parse(glb.subarray(20, 20 + jsonLen).toString());
  if (!doc.images?.length) return glb;
  const bin = glb.subarray(20 + jsonLen + 8);
  const normals = new Set((doc.materials ?? []).map((m) => m.normalTexture && doc.textures[m.normalTexture.index].source));
  const swapped = new Map();
  for (const [i, img] of doc.images.entries()) {
    if (img.bufferView == null) continue;
    const v = doc.bufferViews[img.bufferView];
    const raw = bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
    const pic = sharp(raw);
    const { width, height, hasAlpha } = await pic.metadata();
    const big = Math.max(width, height) > MAX;
    if (big) pic.resize(MAX, MAX, { fit: 'inside', kernel: 'lanczos3' });
    // Normal maps keep full colour resolution, or their slopes bleed into each other.
    const out = hasAlpha
      ? await pic.png({ compressionLevel: 9 }).toBuffer()
      : await pic.jpeg({ quality: normals.has(i) ? 84 : 80, mozjpeg: true, chromaSubsampling: normals.has(i) ? '4:4:4' : '4:2:0' }).toBuffer();
    if (!big && out.length >= raw.length) continue;
    swapped.set(img.bufferView, out);
    img.mimeType = hasAlpha ? 'image/png' : 'image/jpeg';
  }
  const parts = [];
  let at = 0;
  for (const [i, v] of doc.bufferViews.entries()) {
    const data = swapped.get(i) ?? bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
    v.byteOffset = at;
    v.byteLength = data.length;
    parts.push(data, Buffer.alloc(pad4(data.length) - data.length));
    at += pad4(data.length);
  }
  doc.buffers = [{ byteLength: at }];
  const text = Buffer.from(JSON.stringify(doc));
  const json = Buffer.concat([text, Buffer.alloc(pad4(text.length) - text.length, 0x20)]);
  const head = Buffer.alloc(20);
  head.write('glTF', 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(28 + json.length + at, 8);
  head.writeUInt32LE(json.length, 12);
  head.write('JSON', 16);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(at, 0);
  binHead.write('BIN\0', 4);
  return Buffer.concat([head, json, binHead, ...parts]);
}

mkdirSync(CACHE, { recursive: true });
let before = 0, after = 0, count = 0;
for (const name of readdirSync(SRC, { recursive: true }).filter((f) => f.endsWith('.glb'))) {
  const glb = readFileSync(join(SRC, name));
  const kept = join(CACHE, `${createHash('sha1').update(VERSION).update(glb).digest('hex')}.glb`);
  if (!existsSync(kept)) writeFileSync(kept, await shrink(glb));
  mkdirSync(dirname(join(OUT, name)), { recursive: true });
  cpSync(kept, join(OUT, name));
  before += glb.length;
  after += readFileSync(kept).length;
  count++;
}
// The list of models the TV can do without goes with them.
cpSync(join(SRC, 'optional.json'), join(OUT, 'optional.json'));
console.log(`mobile models: ${count} files, ${(before / 1e6).toFixed(0)} MB → ${(after / 1e6).toFixed(0)} MB`);
