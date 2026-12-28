#!/usr/bin/env node
// Measures emissive coverage of a recipe on a flat ground plane / wall (colour-script budget check).
// Usage: node scripts/arena-sandbox/coverage.mjs basalt 1 [facade 0.6 ...]
import { parseMaterialName } from '../lib/recipes.mjs';
const a = process.argv.slice(2);
for (let i = 0; i < a.length; i += 2) {
  const p = parseMaterialName(`fixed__${a[i]}__s${a[i + 1] || 1}`);
  const b = { rough: 0.9, metal: 0, emissive: true };
  let g = 0, gs = 0, w = 0, ws = 0, n = 0;
  for (let x = -90; x < 90; x += 0.11) for (let z = -90; z < 90; z += 0.11) {
    if (x * x + z * z > 8100) continue;
    const e = p.fn(x, 0, z, [0, 1, 0], b, p.scale).e; n++; if (e > 0.1) g++; gs += e;
  }
  let m = 0;
  for (let x = -40; x < 40; x += 0.05) for (let y = 0; y < 40; y += 0.05) { const e = p.fn(x, y, 7, [0, 0, 1], b, p.scale).e; m++; if (e > 0.1) w++; ws += e; }
  console.log(`${a[i]} s${p.scale}: ground lit ${(100 * g / n).toFixed(2)}% (mean e ${(gs / n).toFixed(4)}), wall lit ${(100 * w / m).toFixed(2)}% (mean e ${(ws / m).toFixed(4)})`);
}
