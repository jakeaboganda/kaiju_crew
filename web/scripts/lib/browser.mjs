// Shared helpers: tiny static file server + headless Chrome launcher (system Chrome via puppeteer-core).
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import puppeteer from 'puppeteer-core';

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.glb': 'model/gltf-binary', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png' };

export function serveStatic(root, port = 0) {
  const server = http.createServer((req, res) => {
    const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    let file = join(root, p);
    if (!file.startsWith(root) || !existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    if (statSync(file).isDirectory()) file = join(file, 'index.html');
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

export function findChrome() {
  const c = [process.env.CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
  const hit = c.find((p) => existsSync(p));
  if (!hit) throw new Error('Chrome not found; set CHROME_BIN');
  return hit;
}

/**
 * Headless Chrome with hardware WebGL where it works. On this hybrid laptop that is ANGLE-on-Vulkan
 * on the Radeon iGPU (RADV): the GPU sandbox has to be off, and the NVIDIA ICD cannot create a
 * headless instance, so Mesa's device is pinned. `KAIJU_GL=swiftshader` forces the software path.
 */
export function launch(extra = []) {
  const software = process.env.KAIJU_GL === 'swiftshader';
  const radv = '/usr/share/vulkan/icd.d/radeon_icd.x86_64.json';
  const gl = process.platform === 'darwin' ? ['--use-angle=metal'] : software || !existsSync(radv)
    ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : ['--disable-gpu-sandbox', '--use-angle=vulkan', '--enable-features=Vulkan'];
  return puppeteer.launch({
    executablePath: findChrome(),
    headless: true,
    // A heavy arena load on a memory-starved machine can stall a page for minutes; do not abort on it.
    protocolTimeout: 900_000,
    env: software ? process.env : { ...process.env, VK_DRIVER_FILES: process.env.VK_DRIVER_FILES ?? radv },
    args: ['--no-sandbox', ...gl, '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--mute-audio', ...extra],
  });
}
