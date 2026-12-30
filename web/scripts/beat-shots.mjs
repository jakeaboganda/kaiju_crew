// Film strip of a sandbox beat: runs triggers in `/tv?demo=climax`, then samples the last one.
//   node scripts/beat-shots.mjs --run "Wave 2 Preview · TRENCH-HOUND" --run "Full Volley" [--after 0] [--every 400] [--n 24] [--out sheet.png]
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
const PORT = +opt('--port', 8806), N = +opt('--n', 24), EVERY = +opt('--every', 400), COLS = +opt('--cols', 4);
const OUT = resolve(opt('--out', join(REPO, 'demo/work/look/beat.png')));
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
  const last = runs.pop();
  for (const name of runs) {
    await page.evaluate((n) => void window.__demo.run(n), name);
    await sleep(1200);
    await page.waitForFunction(settled, { timeout: 90000 });
  }
  await sleep(1500);
  if (last) await page.evaluate((n) => void window.__demo.run(n), last);
  await sleep(+opt('--after', 0));
  const t0 = Date.now();
  for (let i = 0; i < N; i++) {
    await sleep(Math.max(0, t0 + i * EVERY - Date.now()));
    const s = await page.evaluate(() => { const s = window.__tv.stats(), f = window.__tv.feet(); return { p: s.phase, w: s.world, tx: s.titanX, kx: s.kaijuX, b: s.blade, feed: s.feed, fps: s.fps, sl: Math.max(0, ...(f.titan?.slide ?? []), ...(f.kaiju?.slide ?? [])), st: [f.titan?.stepping.filter(Boolean).length, f.kaiju?.stepping.filter(Boolean).length] }; });
    console.log(String(Date.now() - t0).padStart(6), JSON.stringify(s));
    await page.screenshot({ path: join(TMP, `${String(i).padStart(3, '0')}.jpg`), type: 'jpeg', quality: 88 });
  }
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', join(TMP, '%03d.jpg'), '-vf', `scale=640:-1,tile=${COLS}x${Math.ceil(N / COLS)}`, '-frames:v', '1', OUT]);
  console.log(OUT, errors.length ? `\nconsole: ${[...new Set(errors)].slice(0, 6).join(' | ')}` : '(no console problems)');
} catch (e) { console.error(e); } finally { await browser?.close().catch(() => {}); server.kill(); rmSync(TMP, { recursive: true, force: true }); }
