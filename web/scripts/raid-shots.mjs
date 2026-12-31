// Stills of the raid from `/tv?demo=climax`, one per step, plus any console errors.
//   node scripts/raid-shots.mjs [--crew 4] [--stations aegis,blade_arm] [--size 1920x1080] [--out dir] step...
// A step is `name` (just wait and shoot), `name=Trigger`, or `name=Trigger@ms` (shoot that long after it starts).
// `name=js:expr@ms` evaluates an expression in the page instead.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : d; };
const [w, h] = opt('--size', '1920x1080').split('x').map(Number);
const port = +opt('--port', 8871), out = resolve(opt('--out', join(REPO, 'demo/work/raid')));
const query = `crew=${opt('--crew', 4)}&stations=${opt('--stations', 'aegis,blade_arm,artillery,thrusters')}`;
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(process.env.KAIJU_SERVER || join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(port)], { stdio: 'ignore' });
let browser;
try {
  await sleep(700);
  browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: w, height: h });
  const errors = new Set();
  page.on('console', (m) => { if (m.type() === 'error') errors.add(m.text().slice(0, 400)); });
  page.on('pageerror', (e) => errors.add(String(e.stack ?? e).slice(0, 400)));
  await page.goto(`http://127.0.0.1:${port}/tv?demo=climax&panel=0&${query}`);
  const settled = 'window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && !window.__tv.stats().busy && !window.__demo.busy()';
  const settle = () => page.waitForFunction(settled, { timeout: 60000 }).catch(() => console.log('did not settle'));
  await settle();
  await sleep(1800);
  for (const step of args) {
    const [, name, what, ms] = step.match(/^([^=@]+)(?:=(.*?))?(?:@(\d+))?$/);
    if (what?.startsWith('js:')) await page.evaluate(what.slice(3));
    else if (what) { await settle(); await page.evaluate((n) => void window.__demo.run(n), what); }
    if (ms) await sleep(+ms);
    else if (what) { await sleep(500); await settle(); await sleep(1500); }
    await page.screenshot({ path: join(out, `${name}.jpg`), type: 'jpeg', quality: 85 });
  }
  const st = await page.evaluate(() => ({ fps: window.__tv.stats().fps, errors: window.__tv.errors(), squad: window.__tv.squad() }));
  console.log(JSON.stringify({ fps: st.fps, seat: st.squad.seat, lit: st.squad.lit, mechs: st.squad.mechs.map((m) => `${m.station} ${m.ready ? 'ok' : 'NOT READY'} ${m.pos.map((x) => x.toFixed(1))}`) }));
  for (const e of [...errors, ...st.errors]) console.log('ERR', e);
} finally {
  await browser?.close();
  server.kill();
}
