// Samples the battle home camera across its orbit arc on every wave and checks the street-level framing:
// eye 1.8–3.0 units up, tilted 10–16° upward through a 34–38° lens; both giants whole between the top bar
// and the pilot strip (y 12–90.5%), clear of the bucket column (x < 81%) and not in front of each other.
//   node scripts/framing-check.mjs [--shots /tmp/kaiju-framing-shots] [--port 8799] [--chassis <id>]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const PORT = +opt('--port', 8799);
const SHOTS = opt('--shots', '/tmp/kaiju-framing-shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bin = join(REPO, 'target/release/kaiju-server');
if (!existsSync(bin) || !existsSync(join(process.env.KAIJU_ROOT ? join(process.env.KAIJU_ROOT, 'web') : WEB, 'dist/tv.html'))) { console.error('build first'); process.exit(2); }
mkdirSync(SHOTS, { recursive: true });
const server = spawn(bin, ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(PORT)], { stdio: 'ignore' });
let browser, failed = 0;
const problems = [];
try {
  await sleep(700);
  browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080 });
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/tv?demo=climax&panel=0`);
  await page.waitForFunction('window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0', { timeout: 180000 });
  const pc = (x) => (100 * x).toFixed(0).padStart(3);
  const waves = ['Wave 1', 'Wave 2', 'Wave 3', 'Wave 4', 'Wave 5'];
  for (let w = 0; w < waves.length; w++) {
    if (w > 0) {
      await page.evaluate((n) => void window.__demo.run(window.__demo.list().find((x) => x.startsWith(n))), waves[w]);
      await sleep(1500);
      await page.waitForFunction('!window.__tv.stats().deploying && !window.__tv.stats().busy && window.__tv.stats().loads === 0', { timeout: 180000 });
    }
    for (const deg of [32, 48, 64]) {
      await page.evaluate((d) => window.__tv.orbit(d), deg);
      await sleep(1600);
      const f = await page.evaluate('window.__tv.framing()');
      const t = f.titan, k = f.kaiju;
      const gap = k.x0 - t.x1;
      const y = f.cam[1];
      const ok = t.x0 >= 0.04 && k.x1 <= 0.81 && gap >= 0 && Math.min(t.y0, k.y0) >= 0.12 && Math.max(t.y1, k.y1) <= 0.905 && y >= 1.79 && y <= 3.01 && f.tilt >= 9.8 && f.tilt <= 16.2 && f.fov >= 34 && f.fov <= 38;
      if (!ok) failed++;
      console.log(`${ok ? '  ok  ' : ' FAIL '} ${waves[w].padEnd(16)} ${String(deg).padStart(2)}°  titan x ${pc(t.x0)}–${pc(t.x1)} y ${pc(t.y0)}–${pc(t.y1)}   kaiju x ${pc(k.x0)}–${pc(k.x1)} y ${pc(k.y0)}–${pc(k.y1)}   gap ${pc(gap)}   cam y ${y.toFixed(1)} tilt ${f.tilt.toFixed(1)}° lens ${f.fov.toFixed(0)}°`);
      if (deg !== 48) await page.screenshot({ path: join(SHOTS, `w${w + 1}-${deg}.png`) });
    }
    await page.evaluate('window.__tv.orbit(null)');
  }
  // The free-running glide: speed and bounds over 6 s.
  const a0 = await page.evaluate('window.__tv.framing().orbit');
  const seen = [];
  for (let i = 0; i < 12; i++) { await sleep(500); seen.push(await page.evaluate('window.__tv.framing().orbit')); }
  const speeds = seen.map((a, i) => Math.abs(a - (i ? seen[i - 1] : a0)) / 0.5);
  const top = Math.max(...speeds), lo = Math.min(...seen), hi = Math.max(...seen);
  const glide = top <= 1.6 && lo >= 32 && hi <= 64;
  if (!glide) failed++;
  console.log(`${glide ? '  ok  ' : ' FAIL '} free glide: ${lo.toFixed(1)}°–${hi.toFixed(1)}° over 6 s, top speed ${top.toFixed(2)}°/s`);
  if (problems.length) { failed++; console.log(' FAIL  console errors: ' + problems.slice(0, 3).join(' | ')); }
} catch (e) { console.error(e); failed++; } finally { await browser?.close().catch(() => {}); server.kill(); }
console.log(failed ? `FRAMING FAILED (${failed})` : 'FRAMING PASSED');
process.exit(failed ? 1 : 0);
