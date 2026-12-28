#!/usr/bin/env node
// Works out how each Meshy static piece sits in place of the Sculta asset it replaces: the best of
// the 24 axis-aligned orientations, a uniform scale and an offset, so the piece occupies the same
// space relative to its mount point. Writes assets/meshy-statics.json (read by the asset loader).
// Hand-tuned entries ("locked": true) are left alone.
//   node scripts/fit-meshy.mjs [id ...]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStatic, launch } from './lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(WEB, '../assets/meshy-statics.json');
const sculta = JSON.parse(readFileSync(resolve(WEB, '../assets/sculta-manifest.json'), 'utf8'));
const FIXED = new Set(['razormaw_jaw_pauldron', 'ironback_dorsal_rack', 'apex_plasma_crown', 'gold_pauldrons', 'evo_apex_crown', 'tesla_coils']);
const RENAME = { hex_buckler: 'aegis_buckler' };
const PAIR = new Set(['ironback_claws']);
const KINDS = new Set(['head_crest', 'dorsal_mount', 'station_weapon', 'relic', 'trophy_graft', 'evolution', 'kaiju_part']);
const SKIP = new Set(['kaijus/razormaw_jaws', 'kaijus/razormaw_tail']); // bone-chain parts with their own loaders
// Generated pieces that came back as the wrong object (a whole robot, a creature, a full cuirass…).
// They stay on their Sculta originals until regenerated; `verify:assets` reports them.
export const REJECTED = {
  thermal_scythe: 'a whole humanoid robot holding blades, not a scythe',
  arc_coil_array: 'a whole robot with coils in its chest, not a chest module',
  crest_twin_frills: 'a small winged dragon, not a pair of head frills',
  tesla_coils: 'a robot torso with arms, not a back plate with two coils',
  gold_pauldrons: 'a full cuirass, not a single shoulder pauldron',
  dorsal_twin_rail_pods: 'a cluttered vehicle-like block, not two rail pods',
  evo_overcharge_conduits: 'a bulbous pod, not a harness of conduits',
};
const only = process.argv.slice(2);
const prev = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : {};
const out = {};
const { server, port } = await serveStatic(WEB);
const browser = await launch();
const page = await browser.newPage();
page.on('pageerror', (e) => console.error('pageerror', e.message));
await page.goto(`http://127.0.0.1:${port}/scripts/fit/index.html`);
await page.waitForFunction('window.ready');
let missing = 0;
for (const a of sculta.assets) {
  if (!KINDS.has(a.kind) || SKIP.has(a.id)) continue;
  const base = a.id.split('/')[1];
  const name = RENAME[base] ?? base;
  const model = `meshy/${name}.glb`;
  if (REJECTED[base]) { console.log(`REJECTED ${base}: ${REJECTED[base]}`); continue; }
  if (prev[a.id]?.locked || (only.length && !only.includes(base) && prev[a.id])) { out[a.id] = prev[a.id]; continue; }
  if (!existsSync(resolve(WEB, 'public/assets/models', model))) { console.log(`MISSING ${model}`); missing++; continue; }
  const fit = await page.evaluate((r, s, p) => window.fit(r, s, p), `/public/assets/models/${a.model}`, `/public/assets/models/${model}`, PAIR.has(base));
  out[a.id] = { model, role: a.kind === 'kaiju_part' || FIXED.has(base) ? 'fixed' : 'secondary', ...(PAIR.has(base) ? { pair: true } : {}), rot: fit.rot, scale: fit.scale, pos: fit.pos };
  console.log(`${a.id.padEnd(36)} iou ${fit.iou.toFixed(2)}  scale ${fit.scale}`);
}
writeFileSync(OUT, JSON.stringify(out, null, 1).replace(/\[\n\s+([^\]]+?)\n\s+\]/g, (_, b) => `[${b.replace(/\s+/g, ' ')}]`) + '\n');
console.log(`${Object.keys(out).length} fitted, ${missing} missing -> ${OUT}`);
await browser.close();
server.close();
