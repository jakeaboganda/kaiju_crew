#!/usr/bin/env node
// Lists the models the TV can do without (a mech for each station, the city's buildings, 3D lobby helmets, Kaijus cut into parts) that are present under
// public/assets/models/. A file that is not listed is never requested; its stand-in is used.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const ROOT = new URL('../public/assets/models/', import.meta.url).pathname;
const ls = (dir, re) => (existsSync(ROOT + dir) ? readdirSync(ROOT + dir).filter((f) => re.test(f)).sort().map((f) => `${dir}/${f}`) : []);
const files = [...ls('mechs', /\.glb$/), ...ls('pilots', /\.glb$/), ...ls('props', /\.glb$/), ...ls('meshy', /^harbor_gantry_crane\.glb$/), ...ls('kaijus', /_parts\.glb$/)];
const text = JSON.stringify({ files }, null, 2) + '\n';
const out = `${ROOT}optional.json`;
if (!existsSync(out) || readFileSync(out, 'utf8') !== text) writeFileSync(out, text);
console.log(`optional models: ${files.length ? files.join(', ') : 'none, stand-ins in use'}`);
