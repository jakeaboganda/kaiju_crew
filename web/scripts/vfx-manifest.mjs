#!/usr/bin/env node
// Lists the authored Effekseer effects in public/assets/vfx/ for the TV. Drop `<slot>.efkefc` (or .efk)
// in that folder and rebuild; a slot without a file plays its procedural stand-in. A `scale` already
// written in the manifest is kept.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

export const SLOTS = ['melee_clash', 'shield_grapple', 'part_break', 'chest_cannon', 'foot_dust'];
const DIR = new URL('../public/assets/vfx/', import.meta.url).pathname;
const FILE = `${DIR}vfx-manifest.json`;
const old = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')).slots ?? {}) : {};
const files = readdirSync(DIR);
const slots = {};
for (const s of SLOTS) {
  const f = [`${s}.efkefc`, `${s}.efk`].find((n) => files.includes(n));
  if (f) slots[s] = { file: `/assets/vfx/${f}`, scale: old[s]?.scale ?? 1 };
}
const stray = files.filter((n) => /\.efk(efc)?$/.test(n) && !SLOTS.includes(n.replace(/\.efk(efc)?$/, '')));
if (stray.length) console.warn(`vfx: not a known slot: ${stray.join(', ')} (slots: ${SLOTS.join(', ')})`);
const text = JSON.stringify({ version: 1, slots }, null, 2) + '\n';
if (!existsSync(FILE) || readFileSync(FILE, 'utf8') !== text) writeFileSync(FILE, text);
console.log(`vfx: ${Object.keys(slots).length} authored, ${SLOTS.length - Object.keys(slots).length} procedural`);
