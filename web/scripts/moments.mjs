// Contact sheets of moments in the sandbox: runs a trigger, then a still every so often, tiled into one picture.
//   node scripts/moments.mjs [--crew 4] [--wave 0] [--every 350] [--count 16] [--from 0] [--stations a,b] [--phase lobby] [--out dir] "Battle Intro" "Next Turn" ...
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : d; };
const port = +opt('--port', 8874), out = resolve(opt('--out', join(REPO, 'demo/work/moments')));
const every = +opt('--every', 350), count = +opt('--count', 16), from = +opt('--from', 0), wave = +opt('--wave', 0), cols = +opt('--cols', 4);
const stations = opt('--stations', ''), crew = opt('--crew', 4), only = opt('--only', ''), extra = opt('--query', '');
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(port)], { stdio: 'inherit' });
let browser;
try {
  await sleep(600);
  browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 900 });
  const errors = new Set();
  page.on('console', (m) => { if (m.type() === 'error') errors.add(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => errors.add(String(e.stack ?? e).slice(0, 400)));
  await page.goto(`http://127.0.0.1:${port}/tv?demo=climax&panel=0&crew=${crew}&stations=${stations}${extra}`);
  const settle = () => page.waitForFunction('window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && !window.__tv.stats().busy && !window.__demo.busy()', { timeout: 60000 }).catch(() => console.log('did not settle'));
  await settle();
  if (wave) {
    await page.evaluate((n) => void window.__demo.run(window.__demo.list().find((x) => x.startsWith(`Wave ${n + 1} `))), wave);
    await sleep(500);
    await settle();
  }
  await sleep(1200);
  for (const what of args) {
    await settle();
    const slug = `${what.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-w${wave + 1}`;
    await page.evaluate((x) => { window.__from = performance.now(); void window.__demo.run(x); }, what);
    // The drop runs from the moment the curtain lifts.
    if (what === 'Battle Intro') { await sleep(400); await page.waitForFunction('!window.__tv.stats().deploying', { timeout: 30000, polling: 30 }); await page.evaluate(() => { window.__from = performance.now(); }); }
    for (let i = 0; i < count; i++) {
      const now = await page.evaluate(() => performance.now() - window.__from);
      await sleep(Math.max(0, from + i * every - now));
      await page.screenshot({ path: join(out, `tmp-${String(i).padStart(2, '0')}.jpg`), type: 'jpeg', quality: 88 });
    }
    const f = await page.evaluate(() => window.__tv.field());
    console.log(what, JSON.stringify(f));
    if (!only) spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', join(out, 'tmp-%02d.jpg'), '-vf', `scale=640:-1,tile=${cols}x${Math.ceil(count / cols)}`, '-frames:v', '1', '-q:v', '3', join(out, `${slug}.jpg`)]);
    else spawnSync('cp', [join(out, `tmp-${only.padStart(2, '0')}.jpg`), join(out, `${slug}-one.jpg`)]);
    for (let i = 0; i < count; i++) rmSync(join(out, `tmp-${String(i).padStart(2, '0')}.jpg`), { force: true });
  }
  const st = await page.evaluate(() => ({ fps: window.__tv.stats().fps, errors: window.__tv.errors() }));
  console.log(`fps ${st.fps}`);
  for (const e of [...errors, ...st.errors]) console.log('ERR', e);
  if (errors.size || st.errors.length) process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
}
