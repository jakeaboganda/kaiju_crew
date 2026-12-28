#!/usr/bin/env node
// Builds the FX sandbox to /tmp, serves it, and screenshots every shot with headless Chrome (SwiftShader).
// Usage (from web/): node scripts/fx-sandbox/shoot.mjs [shot ...] [--no-build]
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { serveStatic, launch } from '../lib/browser.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, '../..');
const OUT = '/tmp/kc-fx-shots';
const ALL = [
  'wall0', 'wall50', 'wall100', 'wallgold', 'wallripple', 'wallcrack', 'wallgoldhit',
  'rain', 'storm', 'ash', 'embers',
  'staged-crescent', 'staged-missiles', 'staged-rail', 'staged-tether', 'staged-lock', 'staged-ring', 'staged-all',
  'fired-crescent', 'fired-missiles', 'fired-rail', 'fired-tether', 'fired-lock', 'fired-ring',
  'smear0', 'smear1', 'smear2', 'smear3', 'smear4',
  'impact0', 'impact1', 'impact2', 'impact3', 'impact5', 'impactwhite0',
  'halftone0', 'halftone1', 'dim', 'paint',
];
const args = process.argv.slice(2);
const shots = args.filter((a) => !a.startsWith('--'));
if (!args.includes('--no-build')) execFileSync('npx', ['vite', 'build', '-c', resolve(HERE, 'vite.config.mjs')], { cwd: WEB, stdio: 'inherit' });
mkdirSync(OUT, { recursive: true });
const { server, port } = await serveStatic('/tmp/kc-fx-sandbox');
const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
page.on('pageerror', (e) => console.error('pageerror', e.message));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.error('console', m.text().slice(0, 600)); });
for (const shot of shots.length ? shots : ALL) {
  await page.goto(`http://127.0.0.1:${port}/index.html?shot=${shot}`);
  await page.waitForFunction('window.__ready', { timeout: 180000 });
  const info = await page.evaluate('window.__ready');
  const path = `${OUT}/${shot}.png`;
  await page.screenshot({ path });
  const { data, info: meta } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let max = 0, sum = 0, hot = 0;
  const n = meta.width * meta.height;
  for (let i = 0; i < n; i++) {
    const l = (0.2126 * data[i * 3] + 0.7152 * data[i * 3 + 1] + 0.0722 * data[i * 3 + 2]) / 255;
    if (l > max) max = l;
    if (l > 0.95) hot++;
    sum += l;
  }
  console.log(`${path}  maxLuma=${max.toFixed(3)} meanLuma=${(sum / n).toFixed(3)} >0.95=${((hot / n) * 100).toFixed(2)}%  ${JSON.stringify(info)}`);
}
await browser.close();
server.close();
