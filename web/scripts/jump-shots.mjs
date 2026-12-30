// Film strip of one jetpack jump up close and slowed down: out from a mech's mark, then home again.
//   node scripts/jump-shots.mjs --station blade_arm [--dx 1.6] [--dz 0] [--up 0] [--hop 0.55] [--cam side|quarter|back] [--clock 0.12]
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const runs = args.flatMap((a, i) => (a === '--run' ? [args[i + 1]] : []));
const PORT = +opt('--port', 8807), N = +opt('--n', 18), EVERY = +opt('--every', 400), COLS = +opt('--cols', 6);
const OUT = resolve(opt('--out', join(REPO, 'demo/work/look/jump.png')));
const TMP = join(dirname(OUT), `.beat-${process.pid}`);
mkdirSync(TMP, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(PORT)], { stdio: 'ignore' });
let browser;
try {
  await sleep(700);
  browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: +opt('--w', 1280), height: +opt('--h', 720) });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
  await page.goto(`http://127.0.0.1:${PORT}/tv?demo=climax&panel=0${opt('--query', '')}`);
  const settled = 'window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && !window.__demo.busy()';
  await page.waitForFunction(settled, { timeout: 90000 });
  await sleep(1200);
  const station = opt('--station', 'blade_arm'), clock = +opt('--clock', 0.12), move = { dx: +opt('--dx', 1.6), dz: +opt('--dz', 0), up: +opt('--up', 0), hop: +opt('--hop', 0.55) };
  // Where it stands, before anything moves.
  const m = await page.evaluate((s) => window.__tv.squad().mechs.find((x) => x.station === s), station);
  if (!m) throw new Error(`no ${station}`);
  const go = (to) => page.evaluate((s, t, c) => window.__tv.jump(s, t, c), station, to, clock);
  let first = await page.evaluate((s) => window.__tv.jump(s, { dx: 0, hop: 0.001, seconds: 0.05 }, 1), station);
  await sleep(900);
  const h = first.h, d = 3.1 * h, cx = first.x + (move.dx * h) / 2, cy = (0.75 + move.up / 2) * h, cz = first.z + (move.dz * h) / 2;
  const at = { side: [0.25, 0.25, 1], quarter: [0.75, 0.25, 0.75], back: [-0.9, 0.35, 0.55] }[opt('--cam', 'side')];
  await page.evaluate((c) => window.__tv.inspect(c), { pos: [cx + at[0] * d, cy + at[1] * h, cz + at[2] * d], look: [cx, cy, cz], fov: 40 });
  await page.addStyleTag({ content: 'body > *:not(:has(canvas)):not(canvas), #hud, .hud { visibility: hidden !important; }' });
  await page.evaluate((s) => window.__tv.solo(s), station);
  let i = 0;
  for (const [to, secs] of [[move, 1.35], [{ back: true }, 1.45]]) {
    const each = (secs * 1000) / clock / (N / 2), t0 = Date.now();
    await go(to);
    for (let k = 0; k < N / 2; k++) {
      await sleep(Math.max(0, t0 + k * each - Date.now()));
      await page.screenshot({ path: join(TMP, `${String(i++).padStart(3, '0')}.jpg`), type: 'jpeg', quality: 88 });
    }
  }
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', join(TMP, '%03d.jpg'), '-vf', `crop=ih:ih,scale=480:-1,tile=${COLS}x${Math.ceil(N / COLS)}`, '-frames:v', '1', OUT]);
  console.log(OUT, errors.length ? `\nconsole: ${[...new Set(errors)].slice(0, 6).join(' | ')}` : '(no console problems)');
} catch (e) { console.error(e); } finally { await browser?.close().catch(() => {}); server.kill(); rmSync(TMP, { recursive: true, force: true }); }
