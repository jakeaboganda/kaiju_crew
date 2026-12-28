// Drives `/tv?demo=climax` headlessly: fires each sandbox trigger, screenshots the beats, and
// reports stage stats and console errors. Headless Chrome has no GPU here, so the page clock runs
// SLOW times slower to give the software renderer enough frames per beat.
//   node scripts/climax-sandbox.mjs [--shots demo/work/climax-shots] [--port 8797] [--only "Sync Finisher"] [--full]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';
import { dilate, startCast } from './lib/capture.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const PORT = +opt('--port', 8797);
const SHOTS = opt('--shots', new URL('../../demo/work/climax-shots', import.meta.url).pathname);
const ONLY = opt('--only', '');
const Q = args.includes('--full') ? '' : '&q=low';
// --slow K: run the page clock K times slower so screenshots sample the beats finely.
const SLOW = +opt('--slow', 4);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

const bin = join(REPO, 'target/release/kaiju-server');
if (!existsSync(bin) || !existsSync(join(WEB, 'dist/tv.html'))) { console.error('build first: cargo build --release -p kaiju-server && npm run build'); process.exit(2); }
mkdirSync(SHOTS, { recursive: true });
const server = spawn(bin, ['--root', REPO, '--port', String(PORT)], { stdio: 'ignore' });
let browser;
const problems = [];
try {
  await sleep(700);
  browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  if (SLOW > 1) await dilate(page, SLOW);
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/tv?demo=climax&panel=0${Q}`);
  await page.waitForFunction('window.__tv && window.__tv.stats().ready && window.__tv.stats().kaiju && window.__tv.stats().loads === 0', { timeout: 180000 });
  await sleep(3500);
  const stats = () => page.evaluate('window.__tv.stats()');
  console.log('renderer:', await page.evaluate(() => { const g = document.createElement('canvas').getContext('webgl2'); const e = g?.getExtension('WEBGL_debug_renderer_info'); return g && e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'none'; }));
  const idle = async () => { for (let i = 0; i < 120 * SLOW; i++) { const s = await stats(); if (!(await page.evaluate('window.__demo.busy()')) && s.queue === 0 && !s.busy && s.loads === 0) return; await sleep(250); } };
  // --inspect: fixed close-ups of the two fighters (model, socket and part placement checks).
  if (args.includes('--inspect')) {
    const k = await page.evaluate('({ kx: window.__tv.kaijuX(), p0: window.__tv.partPos(0), p1: window.__tv.partPos(1) })');
    console.log('parts', JSON.stringify(k));
    const cams = {
      'titan-front': { pos: [1.5, 6.5, 7], look: [-6.5, 5.6, 0], fov: 42 },
      'titan-back': { pos: [-16, 7.5, -7], look: [-6.5, 5.6, 0], fov: 42 },
      'titan-side': { pos: [-6.5, 6, 17], look: [-6.5, 5.4, 0], fov: 40 },
      'kaiju-front': { pos: [k.kx - 11, 7.5, 6], look: [k.kx, 6.8, 0], fov: 46 },
      'kaiju-head': { pos: [k.p0[0] - 6.5, k.p0[1] - 0.6, k.p0[2] + 4], look: k.p0, fov: 40 },
      'kaiju-head-side': { pos: [k.p0[0] - 0.5, k.p0[1], k.p0[2] + 7.5], look: k.p0, fov: 40 },
      'kaiju-side': { pos: [k.kx + 1, 6.5, 19], look: [k.kx + 1, 6, 0], fov: 46 },
      'kaiju-back': { pos: [k.kx + 12, 8, 9], look: [k.kx, 6, 0], fov: 46 },
    };
    const pick = opt('--cams', '');
    for (const [name, cam] of Object.entries(cams)) {
      if (pick && !pick.split(',').includes(name)) continue;
      await page.evaluate((c) => window.__tv.inspect(c), cam);
      await sleep(700 * SLOW);
      const cast = await startCast(page, join(SHOTS, name), { quality: 90 });
      await sleep(500 * SLOW);
      await cast.stop();
      console.log('inspect', name, 'frames', cast.frames);
    }
    await page.evaluate('window.__tv.inspect(null)');
  }
  // name → minimum hold (quarter seconds of page time) before waiting for the stage to go idle
  const plan = [
    ['Wave 1 Harbor', 1], ['Slash Impact Frame', 14], ['Full Volley', 26], ['Perfect Block', 14], ['Hull Hit', 12], ['Redline', 3], ['Sync Finisher', 22], ['Redline', 1],
    ['Part Break Shatter', 16], ['Max-Upgrade Silhouette', 4], ['Wave 2 Downtown', 4], ['Full Volley', 12], ['Wave 3 Caldera', 4], ['Caldera Phase 2', 6], ['Part Break Shatter', 10],
    ['Hangar', 4], ['Lobby', 2], ['Victory', 2],
  ].filter(([n]) => !ONLY || ONLY.split(',').includes(n));
  let step = 0;
  for (const [name, hold] of plan) {
    step++;
    // Every composited frame of the trigger lands in its own folder (screencast, not screenshots).
    const cast = await startCast(page, join(SHOTS, `${String(step).padStart(2, '0')}-${slug(name)}`), { quality: 80 });
    // Triggers that stage cards resolve only when their turn is over; do not wait on them here.
    await page.evaluate((n) => void window.__demo.run(n), name);
    await sleep(hold * 250 * SLOW);
    await idle();
    await sleep(500 * SLOW);
    const s = await stats();
    await cast.stop();
    console.log(name.padEnd(24), `frames ${cast.frames} fps ${s.fps} scale ${s.timeScale.toFixed(2)} cam ${s.camera} fov ${s.fov} layout ${s.layout} arena ${s.arena} impacts ${s.impacts} hitstops ${s.hitstops} breaks ${s.partBreaks} acks ${s.acks} stamps ${s.stamps}`);
  }
  const errs = await page.evaluate('window.__tv.errors()');
  console.log('stage errors:', errs.length, errs.slice(0, 5));
  console.log('console problems:', problems.length, problems.slice(0, 8));
  console.log('final', JSON.stringify(await stats()));
} finally {
  // A stalled software renderer can hang close(); never leave a browser behind.
  const proc = browser?.process();
  await Promise.race([browser?.close(), sleep(4000)]);
  proc?.kill('SIGKILL');
  server.kill();
  process.exit(problems.length ? 1 : 0);
}
