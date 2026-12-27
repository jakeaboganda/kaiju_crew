#!/usr/bin/env node
// Renders a textured preview PNG of a built GLB (front 3/4 + back 3/4) with real PBR lighting.
// Usage: npm run preview:asset -- titan/bio_kaiju.glb [--attach socket_head:cosmetics/horned_crown.glb,...] [--out file.png] [--axes]
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStatic, launch } from './lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const model = args.find((a) => a.endsWith('.glb') && !a.includes(':'));
if (!model) { console.error('usage: preview-asset <category/name.glb> [--attach socket:glb,...] [--out png]'); process.exit(2); }
const url = (m) => `/public/assets/models/${m}`;
const out = opt('--out', `/tmp/preview_${model.replace(/[\/.]/g, '_')}.png`);
const attach = (opt('--attach', '') || '').split(',').filter(Boolean).map((p) => { const [s, m] = p.split(':'); return `${s}:${url(m)}`; }).join(',');
const { server, port } = await serveStatic(WEB);
const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 640 });
page.on('pageerror', (e) => console.error('pageerror', e.message));
await page.goto(`http://127.0.0.1:${port}/scripts/preview/index.html?glb=${url(model)}&attach=${attach}${args.includes('--axes') ? '&axes=1' : ''}`);
await page.waitForFunction('window.__done', { timeout: 60000 });
console.log(JSON.stringify(await page.evaluate('window.__done')));
await page.screenshot({ path: out });
console.log(out);
await browser.close(); server.close();
