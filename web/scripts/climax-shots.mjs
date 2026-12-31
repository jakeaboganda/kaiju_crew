// Stills of the climax at its own beats: each cut-in, the blow behind it, and the stamp that follows.
//   node scripts/climax-shots.mjs [--crew 4] [--stations aegis,blade_arm] [--out dir] "Jet Evade" "Tag Assault" ...
// Prints what each climax told and how long it took.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : d; };
const [w, h] = opt('--size', '1920x1080').split('x').map(Number);
const port = +opt('--port', 8873), out = resolve(opt('--out', join(REPO, 'demo/work/climax')));
const query = `crew=${opt('--crew', 4)}&stations=${opt('--stations', 'aegis,blade_arm,artillery,thrusters')}`;
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(process.env.KAIJU_SERVER || join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(port)], { stdio: 'inherit' });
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
  const settle = () => page.waitForFunction('window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && !window.__tv.stats().busy && !window.__demo.busy()', { timeout: 60000 }).catch(() => console.log('did not settle'));
  await settle();
  await sleep(1500);
  const told = () => page.evaluate(() => { const t = window.__tv.told(); return { log: t.log, done: t.climaxMs.length, ms: t.climaxMs.at(-1), now: performance.now() }; });
  for (const what of args) {
    await settle();
    const slug = what.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const from = await told();
    let seen = from.log.length, n = 0;
    await page.evaluate((x) => void window.__demo.run(x), what);
    const shoot = async (tag) => page.screenshot({ path: join(out, `${slug}-${String(n++).padStart(2, '0')}-${tag}.jpg`), type: 'jpeg', quality: 82 });
    const until = Date.now() + 40000;
    for (;;) {
      const t = await told();
      if (t.done > from.done) {
        console.log(`${what}: ${(t.ms / 1000).toFixed(1)}s  ${t.log.slice(from.log.length).map((x) => (x.kind === 'outcome' ? `=> ${x.text}` : `[${x.kind} ${x.who.join('+')}${x.text ? ` "${x.text}"` : ''}]`)).join(' ')}`);
        break;
      }
      if (Date.now() > until) { console.log(`${what}: never finished`); break; }
      if (t.log.length > seen) {
        const e = t.log[seen++], at = async (ms, tag) => { await sleep(Math.max(0, e.at + ms - (await told()).now)); await shoot(tag); };
        if (e.kind === 'outcome') await at(180, 'stamp');
        else if (e.kind === 'strip') { await at(450, 'strip'); await at(1000, 'blow'); }
        else { await at(260, 'cut'); await at(1500, 'move'); await at(2050, 'blow'); }
      }
      await sleep(25);
    }
  }
  const st = await page.evaluate(() => ({ fps: window.__tv.stats().fps, errors: window.__tv.errors() }));
  console.log(`fps ${st.fps}`);
  for (const e of [...errors, ...st.errors]) console.log('ERR', e);
  if (errors.size || st.errors.length) process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
}
