#!/usr/bin/env node
// Builds the client into demo/work/stage/ and links content, assets and models next to it, so checks
// can run a server with `--root demo/work/stage` without touching the web/dist a live server is using.
import { mkdirSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import './models-manifest.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
/** KAIJU_STAGE: build somewhere else, while checks are still using the usual place. */
export const STAGE = process.env.KAIJU_STAGE ? resolve(process.env.KAIJU_STAGE) : join(REPO, 'demo/work/stage');
const dist = join(STAGE, 'web/dist');
const link = (from, to) => { rmSync(to, { recursive: true, force: true }); symlinkSync(from, to); };
const linkInto = (src, dst) => {
  mkdirSync(dst, { recursive: true });
  for (const n of readdirSync(src)) {
    const from = join(src, n);
    if (n === 'assets' && statSync(from).isDirectory()) linkInto(from, join(dst, n));
    else link(from, join(dst, n));
  }
};
mkdirSync(join(STAGE, 'web'), { recursive: true });
for (const n of ['content', 'assets', 'presets']) link(join(REPO, n), join(STAGE, n));
await build({ root: WEB, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
linkInto(join(WEB, 'public'), dist);
console.log(`staged ${dist}`);
