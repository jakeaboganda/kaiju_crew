// Close-up turnaround sheets of the Titan or the Kaiju in `/tv?demo=climax`.
//   node scripts/inspect-shots.mjs --who titan|kaiju [--chassis mecha_kaiju] [--run "Wave 2 Downtown"] [--run "Max-Upgrade Silhouette"] [--out sheet.png]
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const runs = args.flatMap((a, i) => (a === '--run' ? [args[i + 1]] : []));
const WHO = opt('--who', 'titan');
const PORT = +opt('--port', 8803);
const OUT = resolve(opt('--out', join(REPO, 'demo/work/meshy-shots', `${WHO}-${opt('--chassis', 'vanguard_mech')}.png`)));
const TMP = join(dirname(OUT), `.inspect-${process.pid}`);
mkdirSync(TMP, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(PORT)], { stdio: 'ignore' });
let browser;
try {
  await sleep(700);
  browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
  await page.goto(`http://127.0.0.1:${PORT}/tv?demo=climax&panel=0&chassis=${opt('--chassis', 'vanguard_mech')}`);
  const settled = 'window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && !window.__demo.busy()';
  await page.waitForFunction(settled, { timeout: 90000 });
  for (const name of runs) {
    await page.evaluate((n) => void window.__demo.run(n), name);
    await sleep(1200);
    await page.waitForFunction(settled, { timeout: 90000 });
  }
  await sleep(2500);
  // --hide socket_x: shrink a part away, to see what is behind it. --mounts: print where parts are anchored.
  for (const n of args.flatMap((v, i) => (v === '--hide' ? [args[i + 1]] : []))) await page.evaluate((n, w) => window.__tv.nudge(n, { scale: 0.001 }, w), n, WHO);
  if (args.includes('--mounts')) console.log((await page.evaluate((w) => window.__tv.mounts(w), WHO)).map((m) => `${m.socket}: ${m.bones ?? ''} | gap ${m.gap} live ${m.live} surface ${m.surface}`).join('\n'));
  const kaiju = WHO === 'kaiju';
  const X = await page.evaluate(kaiju ? 'window.__tv.kaijuX()' : 'window.__tv.titanX()');
  const f = kaiju ? -1 : 1; // which way the figure faces along X
  const H = +opt('--height', kaiju ? 13 : 10);
  const h = kaiju ? H * 0.52 : 5.8, d = +opt('--dist', kaiju ? H * 1.75 : 15);
  const cams = {
    front: { pos: [X + f * d, h + 1, 0.01], look: [X, h, 0], fov: 40 },
    quarter: { pos: [X + f * d * 0.72, h + 1.5, d * 0.68], look: [X, h, 0], fov: 40 },
    side: { pos: [X + f * 1, h + 1, -d], look: [X, h, 0], fov: 40 },
    back: { pos: [X - f * d * 0.85, h + 2, d * 0.45], look: [X, h, 0], fov: 40 },
  };
  for (const [name, cam] of Object.entries(cams)) {
    await page.evaluate((c) => window.__tv.inspect(c), cam);
    await sleep(600);
    await page.screenshot({ path: join(TMP, `${name}.png`), clip: { x: 240, y: 70, width: 800, height: 580 } });
  }
  const p = (n) => join(TMP, `${n}.png`);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', p('front'), '-i', p('quarter'), '-i', p('side'), '-i', p('back'), '-filter_complex', '[0][1]hstack[a];[2][3]hstack[b];[a][b]vstack', OUT]);
  console.log(OUT, errors.length ? `\nconsole: ${[...new Set(errors)].slice(0, 6).join(' | ')}` : '(no console problems)');
} catch (e) { console.error(e); } finally { await browser?.close().catch(() => {}); server.kill(); execFileSync('rm', ['-rf', TMP]); }
