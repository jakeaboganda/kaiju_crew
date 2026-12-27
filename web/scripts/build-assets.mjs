#!/usr/bin/env node
// Batch-generates every asset in assets/sculta-manifest.json:
//   Sculta script (.sculta) --sculta eval--> raw GLB --bake--> textured GLB in web/public/assets/models
// Usage: npm run build:assets -- [--only <substring>] [--force] [--jobs N]
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { bakeGlb, BAKE_VERSION } from './lib/bake.mjs';
import { readGlb } from './lib/glb.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(here, '..');
const ROOT = resolve(WEB, '..');
const MANIFEST = join(ROOT, 'assets', 'sculta-manifest.json');
const OUT = join(WEB, 'public', 'assets', 'models');
const RAW = join(ROOT, 'assets', '.build');
const SCULTA = join(WEB, 'node_modules', '.bin', 'sculta');

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };

function libHash() {
  const h = createHash('sha1');
  for (const f of readdirSync(join(here, 'lib')).sort()) h.update(readFileSync(join(here, 'lib', f)));
  return h.digest('hex');
}

function sourceHash(asset, lib) {
  const h = createHash('sha1');
  h.update(readFileSync(join(ROOT, asset.source)));
  h.update(lib + BAKE_VERSION + JSON.stringify([asset.texture_density, asset.max_texture]));
  return h.digest('hex').slice(0, 16);
}

async function buildOne(asset, hash) {
  const src = join(ROOT, asset.source);
  const raw = join(RAW, asset.model);
  const out = join(OUT, asset.model);
  mkdirSync(dirname(raw), { recursive: true });
  mkdirSync(dirname(out), { recursive: true });
  const r = spawnSync(SCULTA, ['eval', '--no-strict', '--scene', '--out', raw, src], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`sculta eval failed (${r.status}):\n${(r.stdout + r.stderr).split('\n').filter((l) => /ERR|error|line/i.test(l)).slice(0, 12).join('\n') || r.stdout + r.stderr}`);
  const res = await bakeGlb(raw, out, { density: asset.texture_density ?? 44, maxTexture: asset.max_texture ?? 1024, sourceHash: hash });
  const missing = (asset.sockets || []).filter((s) => !res.sockets.includes(s));
  if (missing.length) throw new Error(`missing sockets declared in manifest: ${missing.join(', ')}`);
  return res;
}

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
const lib = libHash();

if (flag('--one')) {
  const asset = manifest.assets.find((a) => a.id === opt('--one'));
  try {
    const res = await buildOne(asset, sourceHash(asset, lib));
    console.log(`ok   ${asset.id}  ${(res.bytes / 1e6).toFixed(2)} MB  [${res.stats.join(' ')}]`);
  } catch (e) {
    console.log(`FAIL ${asset.id}: ${e.message}`);
    process.exit(1);
  }
} else {
  const only = opt('--only', '');
  const todo = [];
  let skipped = 0, missingSrc = [];
  for (const asset of manifest.assets) {
    if (only && !asset.id.includes(only)) continue;
    if (!existsSync(join(ROOT, asset.source))) { missingSrc.push(asset.id); continue; }
    const hash = sourceHash(asset, lib);
    const out = join(OUT, asset.model);
    if (!flag('--force') && existsSync(out)) {
      try { if (readGlb(out).json.asset?.extras?.source_hash === hash) { skipped++; continue; } } catch { /* rebuild */ }
    }
    todo.push(asset);
  }
  const jobs = Math.max(1, parseInt(opt('--jobs', String(Math.min(os.cpus().length, 12))), 10));
  let failed = 0, next = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (next < todo.length) {
      const asset = todo[next++];
      await new Promise((res) => {
        const p = spawn(process.execPath, [fileURLToPath(import.meta.url), '--one', asset.id], { stdio: 'inherit' });
        p.on('exit', (code) => { if (code) failed++; res(); });
      });
    }
  }));
  console.log(`\nbuilt ${todo.length - failed}, up-to-date ${skipped}, failed ${failed}, missing source ${missingSrc.length}`);
  if (missingSrc.length) console.log(`missing Sculta scripts:\n  ${missingSrc.join('\n  ')}`);
  if (failed || missingSrc.length) process.exit(1);
}
