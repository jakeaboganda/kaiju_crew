#!/usr/bin/env node
// Photographs the pilots' helmets for the phones, which have no WebGL: six stations in eight coats, with the
// TV's own model, paint shader, lamps and framing (`CombatHead`), on a transparent ground.
//   node scripts/render_pilot_portraits.mjs
// Writes public/assets/pilots/renders/<station>_<livery>.webp, and <station>.png in the standard coat.
import { mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { createServer } from 'vite';
import { launch } from './lib/browser.mjs';
import './models-manifest.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(WEB, 'public/assets/pilots'), SIZE = 256, SHOT = 768;
const PAGE = `<!doctype html><link rel="icon" href="data:,"><body><script type="module">
import * as THREE from 'three';
import { CombatHead, paintHead } from '/src/tv/heads.ts';
import { COATINGS, livery } from '/src/shared/liveries.ts';
import { PILOTS } from '/src/shared/pilots.ts';
const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
r.setSize(${SHOT}, ${SHOT});
r.setClearColor(0, 0);
r.toneMapping = THREE.ACESFilmicToneMapping;
const heads = Object.fromEntries(PILOTS.map((s) => [s, new CombatHead(s)]));
window.list = PILOTS.flatMap((s) => COATINGS.map((c) => [s, c.id]));
window.ready = () => PILOTS.every((s) => heads[s].ready);
window.shoot = (s, id) => {
  paintHead(s, livery(s, id));
  heads[s].play('still', 0, 0);
  heads[s].update(0, 1);
  r.render(heads[s].scene, heads[s].camera);
  return r.domElement.toDataURL('image/png').split(',')[1];
};
</script>`;

const vite = await createServer({
  root: WEB, logLevel: 'warn', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null },
  plugins: [{ name: 'portraits', configureServer: (s) => void s.middlewares.use('/portraits', async (_q, a) => { a.setHeader('content-type', 'text/html'); a.end(await s.transformIndexHtml('/portraits', PAGE)); }) }],
});
await vite.listen();
const browser = await launch(), problems = [];
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text().slice(0, 600)));
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/portraits`);
  await page.waitForFunction('window.ready?.()', { timeout: 60_000 });
  mkdirSync(join(OUT, 'renders'), { recursive: true });
  let bytes = 0;
  const list = await page.evaluate('window.list');
  for (const [station, id] of list) {
    const shot = sharp(Buffer.from(await page.evaluate((s, i) => window.shoot(s, i), station, id), 'base64')).resize(SIZE, SIZE);
    const file = join(OUT, 'renders', `${station}_${id}.webp`);
    await shot.clone().webp({ quality: 68, alphaQuality: 70, effort: 6 }).toFile(file);
    if (id === 'default') await shot.clone().png({ palette: true }).toFile(join(OUT, `${station}.png`));
    bytes += statSync(file).size;
  }
  console.log(`${list.length} portraits, ${(bytes / 1024).toFixed(0)} KB`);
  if (problems.length) throw new Error(problems.join('\n'));
} finally {
  await browser.close();
  await vite.close();
}
