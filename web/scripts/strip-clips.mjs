// Reduce Meshy "<clip>_withSkin.glb" downloads to skeleton + animation only.
// Each download repeats the character's full mesh and textures (9-13 MB); the TV already has
// those from the rigged model, so the clip files keep just the node hierarchy and the keyframes.
//   node scripts/strip-clips.mjs public/assets/models/animations/*.glb
import { readFileSync, writeFileSync } from 'node:fs';

for (const file of process.argv.slice(2)) {
  const src = readFileSync(file);
  if (src.readUInt32LE(0) !== 0x46546c67) throw new Error(`${file}: not a GLB`);
  const jsonLen = src.readUInt32LE(12);
  const j = JSON.parse(src.subarray(20, 20 + jsonLen).toString('utf8'));
  if (!j.meshes?.length) { console.log(`${file}: already stripped`); continue; }
  const bin = src.subarray(20 + jsonLen + 8, 20 + jsonLen + 8 + src.readUInt32LE(20 + jsonLen));
  const chunks = [];
  let offset = 0;
  const accessors = [];
  const bufferViews = [];
  const remap = new Map();
  const keep = (i) => {
    if (remap.has(i)) return remap.get(i);
    const a = j.accessors[i];
    if (a.sparse) throw new Error(`${file}: sparse accessor`);
    const bv = j.bufferViews[a.bufferView];
    if (bv.byteStride) throw new Error(`${file}: interleaved animation data`);
    const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
    const bytes = { 5126: 4, 5123: 2, 5121: 1, 5125: 4, 5122: 2, 5120: 1 }[a.componentType];
    const start = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const len = a.count * comps * bytes;
    const pad = (4 - (len % 4)) % 4;
    chunks.push(bin.subarray(start, start + len), Buffer.alloc(pad));
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: len });
    offset += len + pad;
    const { bufferView: _b, byteOffset: _o, ...rest } = a;
    accessors.push({ ...rest, bufferView: bufferViews.length - 1 });
    remap.set(i, accessors.length - 1);
    return accessors.length - 1;
  };
  const animations = j.animations.map((a) => ({
    ...a,
    samplers: a.samplers.map((s) => ({ ...s, input: keep(s.input), output: keep(s.output) })),
  }));
  const nodes = j.nodes.map(({ mesh: _m, skin: _s, ...n }) => n);
  const out = { asset: j.asset, scene: j.scene ?? 0, scenes: j.scenes, nodes, animations, accessors, bufferViews, buffers: [{ byteLength: offset }] };
  let json = Buffer.from(JSON.stringify(out), 'utf8');
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + json.length + 8 + body.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(json.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(body.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  writeFileSync(file, Buffer.concat([head, jh, json, bh, body]));
  console.log(`${file}: ${(src.length / 1e6).toFixed(1)} MB -> ${((12 + 16 + json.length + body.length) / 1e3).toFixed(0)} kB`);
}
