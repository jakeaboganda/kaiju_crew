#!/usr/bin/env node
// Renders arenas from the in-game camera positions (battle cam / hangar cam) with stand-in mood lighting + fog.
// Usage: node scripts/arena-sandbox/render.mjs <arena-id|all> [--outdir /tmp/arena] [--views a,b] [--nobloom]
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { serveStatic, launch } from '../lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const which = args[0] || 'all';
const outdir = opt('--outdir', '/tmp/arena');
mkdirSync(outdir, { recursive: true });
const M = '/public/assets/models/';
const titan = (pos, rotY) => ({ glb: M + 'titan/jaeger_mech.glb', pos, rotY });
const battleActors = (k, s) => [titan([-6.5, 0, 0], Math.PI / 2), { glb: M + `kaijus/${k}_body.glb`, pos: [10, 0, 0], rotY: -Math.PI / 2, scale: s }];
const orbit = (deg, r = 24.2, y = 4, tx = -3) => { const a = Math.atan2(3 - tx, 24) + deg * Math.PI / 180; return [tx + r * Math.sin(a), y, r * Math.cos(a)]; };
// Battle views: the default shoulder cam, +-4 deg drift, plus a reverse/wide check.
const battle = {
  shoulder: { cam: [-17, 1.5, 7], target: [6, 6, -1], fov: 36 },
  shoulderR: { cam: [-17.4, 1.8, 5.4], target: [6, 6, -1], fov: 36 },
  shoulderL: { cam: [-16.4, 1.4, 8.6], target: [6, 6, -1], fov: 36 },
  wide: { cam: [-30, 12, 4], target: [10, 5, -1], fov: 46 },
  top: { cam: [0, 150, 0.1], target: [0, 0, 0], fov: 60, fogDensity: 0, bloom: false },
};
const ARENAS = {
  coastal_harbor: { top: '#0D1824', horizon: '#1F3647', fog: '#16273A', fogDensity: 0.0105, sun: '#c4dcff', sunI: 2.0, rim: '#7fb4d8', rimI: 1.8, ambient: 0.55, actors: battleActors('razormaw', 1), views: battle },
  neon_downtown: { top: '#0F1726', horizon: '#1D2B42', fog: '#162134', fogDensity: 0.0115, sun: '#b4c4ff', sunI: 1.8, rim: '#7fa8e0', rimI: 1.8, ambient: 0.5, actors: battleActors('ironback', 1), views: battle },
  volcanic_caldera: { top: '#180E11', horizon: '#341418', fog: '#261114', fogDensity: 0.0125, sun: '#e0b8a8', sunI: 1.6, rim: '#c2452a', rimI: 1.6, ambient: 0.5, actors: battleActors('kraken', 1), views: battle },
  shatterdome_hangar: {
    top: '#06090F', horizon: '#0D121B', fog: '#0B1018', fogDensity: 0.006, sun: '#cfe0ff', sunI: 1.4, rim: '#9fc4ff', rimI: 1.2, ambient: 0.45,
    // stand-ins for real lights at the lamp banks (see report): two warm tower floods + one cool door flood
    points: [{ color: '#ffd6a0', i: 70, pos: [-9.5, 13.5, -3.5] }, { color: '#ffd6a0', i: 70, pos: [9.5, 13.5, -3.5] }, { color: '#bcd8ff', i: 120, pos: [0, 22, -12] }],
    actors: [titan([0, 0, 0], 0)],
    views: {
      hangar: { cam: [3, 4, 24], target: [-3, 5.5, 0], fov: 40 },
      hangarL: { cam: orbit(-15), target: [-3, 5.5, 0], fov: 40 },
      hangarR: { cam: orbit(15), target: [-3, 5.5, 0], fov: 40 },
      wide: { cam: [26, 16, 44], target: [0, 9, -4], fov: 46 },
      top: { cam: [0, 110, 0.1], target: [0, 0, 0], fov: 50, fogDensity: 0, bloom: false },
    },
  },
};
const { server, port } = await serveStatic(WEB);
const browser = await launch();
const only = (opt('--views', '') || '').split(',').filter(Boolean);
for (const [id, a] of Object.entries(ARENAS)) {
  if (which !== 'all' && which !== id) continue;
  for (const [vn, v] of Object.entries(a.views)) {
    if (only.length && !only.includes(vn)) continue;
    const { views, ...rest } = a;
    const cfg = { ...rest, ...v, glb: `${M}arenas/${id}.glb` };
    if (args.includes('--nobloom')) cfg.bloom = false;
    if (args.includes('--noactors')) cfg.actors = [];
    if (args.includes('--clear')) cfg.clear = id === 'shatterdome_hangar' ? 8 : 16;
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    page.on('pageerror', (e) => console.error('pageerror', e.message));
    await page.goto(`http://127.0.0.1:${port}/scripts/arena-sandbox/index.html?cfg=${encodeURIComponent(JSON.stringify(cfg))}`);
    await page.waitForFunction('window.__done', { timeout: 180000 });
    const info = await page.evaluate('window.__done');
    const out = `${outdir}/${id}_${vn}.png`;
    await page.screenshot({ path: out });
    console.log(out, JSON.stringify(info));
    await page.close();
  }
}
await browser.close(); server.close();
