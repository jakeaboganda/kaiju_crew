// Standalone bundle of the FX sandbox (never touches web/dist). Usage: node scripts/fx-sandbox/shoot.mjs
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  root: dirname(fileURLToPath(import.meta.url)),
  base: './',
  logLevel: 'warn',
  build: { outDir: '/tmp/kc-fx-sandbox', emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 2000 },
});
