// Minimal GLB (glTF 2.0 binary) reader/writer used by the asset pipeline.
import { readFileSync, writeFileSync } from 'node:fs';

const MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

export function readGlb(path) {
  const buf = readFileSync(path);
  if (buf.readUInt32LE(0) !== MAGIC) throw new Error(`${path}: not a GLB file`);
  let off = 12;
  let json = null;
  let bin = Buffer.alloc(0);
  while (off < buf.length) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === CHUNK_JSON) json = JSON.parse(data.toString('utf8'));
    else if (type === CHUNK_BIN) bin = Buffer.from(data);
    off += 8 + len;
  }
  if (!json) throw new Error(`${path}: missing JSON chunk`);
  return { json, bin };
}

export function writeGlb(path, json, bin) {
  let jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = (4 - (bin.length % 4)) % 4;
  const binBuf = Buffer.concat([bin, Buffer.alloc(binPad, 0)]);
  const total = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(MAGIC, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  const jh = Buffer.alloc(8);
  jh.writeUInt32LE(jsonBuf.length, 0);
  jh.writeUInt32LE(CHUNK_JSON, 4);
  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(binBuf.length, 0);
  bh.writeUInt32LE(CHUNK_BIN, 4);
  writeFileSync(path, Buffer.concat([header, jh, jsonBuf, bh, binBuf]));
}

const COMPONENTS = { VEC2: 2, VEC3: 3, VEC4: 4, SCALAR: 1, MAT4: 16 };

/** Read an accessor into a flat typed array (floats or indices). */
export function readAccessor(json, bin, index) {
  const acc = json.accessors[index];
  const view = json.bufferViews[acc.bufferView];
  const n = COMPONENTS[acc.type];
  const base = (view.byteOffset || 0) + (acc.byteOffset || 0);
  const ct = acc.componentType;
  const size = ct === 5126 || ct === 5125 ? 4 : ct === 5123 || ct === 5122 ? 2 : 1;
  const stride = view.byteStride || n * size;
  const out = ct === 5126 ? new Float32Array(acc.count * n) : new Uint32Array(acc.count * n);
  for (let i = 0; i < acc.count; i++) {
    for (let c = 0; c < n; c++) {
      const o = base + i * stride + c * size;
      out[i * n + c] =
        ct === 5126 ? bin.readFloatLE(o)
        : ct === 5125 ? bin.readUInt32LE(o)
        : ct === 5123 ? bin.readUInt16LE(o)
        : bin.readUInt8(o);
    }
  }
  return out;
}
