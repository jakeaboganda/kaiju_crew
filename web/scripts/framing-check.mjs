// The raid frame on every wave, for 2, 4 and 6 mechs: a small squad across the bottom, a colossal Kaiju over it.
// Each mech 8.5–18% of the frame's height, whole, above the deck plate and clear of its neighbours; the Kaiju
// 60–82%, under the raid header and off the side cards; the lens low and tilted up.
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
  for (const crew of [6, 2, 4]) {
    if (crew !== 6) await page.goto(`http://127.0.0.1:${PORT}/tv?demo=climax&panel=0&crew=${crew}`);
    for (let w = 1; w <= 5; w++) {
      if (crew !== 6 && w % 2 === 0) continue;
      await page.waitForFunction('window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && !window.__demo.busy()', { timeout: 60000 });
      await page.evaluate((n) => void window.__demo.run(window.__demo.list().find((x) => x.startsWith(n))), `Wave ${w}`);
      await sleep(1200);
      await page.waitForFunction('!window.__tv.stats().deploying && !window.__tv.stats().busy && window.__tv.stats().loads === 0', { timeout: 60000 });
      await sleep(900);
      for (const o of [-1, 1]) {
        await page.evaluate((d) => window.__tv.orbit(d), o);
        await sleep(600);
        const f = await page.evaluate('window.__tv.framing()');
        const m = [...f.mechs].sort((a, b) => a.x0 - b.x0), k = f.kaiju, tall = m.map((x) => x.y1 - x.y0);
        const bad = [];
        if (m.length !== crew) bad.push(`${m.length} mechs`);
        if (Math.min(...tall) < 0.085 || Math.max(...tall) > 0.18) bad.push('mech size');
        if (m[0].x0 < 0.01 || m.at(-1).x1 > 0.99 || Math.max(...m.map((x) => x.y1)) > 0.945) bad.push('squad cut off');
        if (m.some((x, i) => i && x.x0 < m[i - 1].x1 - 0.01)) bad.push('mechs overlap');
        if (k.y1 - k.y0 < 0.6 || k.y1 - k.y0 > 0.84 || k.y0 < 0.08) bad.push('kaiju height');
        if (k.x0 < 0.17 || k.x1 > 0.83) bad.push('kaiju behind the cards');
        if (f.tilt < 5 || f.cam[1] > 3) bad.push('lens');
        if (bad.length) failed++;
        console.log(`${bad.length ? ' FAIL ' : '  ok  '} ${crew} mechs, wave ${w}, sway ${o}: mechs ${pc(Math.min(...tall))}–${pc(Math.max(...tall))}% tall across x ${pc(m[0].x0)}–${pc(m.at(-1).x1)}, kaiju ${pc(k.y1 - k.y0)}% tall x ${pc(k.x0)}–${pc(k.x1)} from y ${pc(k.y0)}, cam y ${f.cam[1].toFixed(2)} tilt ${f.tilt.toFixed(1)}° ${bad.join(', ')}`);
        if (o === 1) await page.screenshot({ path: join(SHOTS, `c${crew}-w${w}.jpg`), type: 'jpeg', quality: 80 });
      }
      await page.evaluate('window.__tv.orbit(null)');
    }
  }
  if (problems.length) { failed++; console.log(' FAIL  console errors: ' + problems.slice(0, 3).join(' | ')); }
} catch (e) { console.error(e); failed++; } finally { await browser?.close().catch(() => {}); server.kill(); }
console.log(failed ? `FRAMING FAILED (${failed})` : 'FRAMING PASSED');
process.exit(failed ? 1 : 0);
