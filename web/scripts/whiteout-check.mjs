// No picture may go white. Plays every kind of strike on every wave from `/tv?demo=climax`, reads each
// rendered frame back small, and fails if too much of one is blank. Saves the worst frame of each.
//   node scripts/whiteout-check.mjs [--waves 1,2,3] [--port 8873] [--shots dir] [--list]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const port = +opt('--port', 8873), shots = resolve(opt('--shots', join(REPO, 'demo/work/whiteout')));
const waves = opt('--waves', '1,2,3,4,5').split(',').map(Number);
/** Share of the picture allowed to be blown out: colour frames, and the two ink frames of an impact. */
const LIMIT = { colour: 0.2, ink: 0.55 };
mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(port)], { stdio: 'ignore' });
let browser, failed = 0;
try {
  await sleep(700);
  browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const errors = new Set();
  page.on('requestfailed', (r) => console.log(`       download failed: ${r.url()} ${r.failure()?.errorText}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_NETWORK_CHANGED/.test(m.text())) errors.add(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => errors.add(String(e).slice(0, 300)));
  const settled = 'window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && !window.__tv.stats().busy && !window.__demo.busy()';
  const settle = () => page.waitForFunction(settled, { timeout: 60000 });
  await page.goto(`http://127.0.0.1:${port}/tv?demo=climax&panel=0&crew=4&stations=blade_arm,aegis,reactor,artillery`);
  await settle();
  await page.evaluate(() => {
    const src = document.querySelector('canvas'), c = document.createElement('canvas');
    c.width = 64; c.height = 36;
    const g = c.getContext('2d', { willReadFrequently: true });
    const w = (window.__white = { colour: { k: 0 }, ink: { k: 0 }, n: 0, lit: 0 });
    const look = () => {
      requestAnimationFrame(look);
      g.drawImage(src, 0, 0, 64, 36);
      const d = g.getImageData(0, 0, 64, 36).data;
      let hot = 0, lit = 0;
      for (let i = 0; i < d.length; i += 4) {
        const lo = Math.min(d[i], d[i + 1], d[i + 2]), hi = Math.max(d[i], d[i + 1], d[i + 2]);
        if (lo > 190) hot++;
        if (hi > 40) lit++;
      }
      const k = hot / 2304, f = window.__tv.ink() ? w.ink : w.colour;
      w.n++;
      w.lit += lit / 2304;
      if (k > f.k) { f.k = k; f.jpg = src.toDataURL('image/jpeg', 0.8); f.near = window.__tv.near?.(); }
    };
    requestAnimationFrame(look);
  });
  const names = await page.evaluate(() => window.__demo.list());
  const moves = names.filter((n) => n.startsWith('Move · '));
  for (const wave of waves) {
    await page.evaluate((n) => void window.__demo.run(n), names.find((n) => n.startsWith(`Wave ${wave} Preview`)));
    await sleep(600); await settle(); await sleep(800);
    for (const what of [...moves, 'Full Volley', 'Part Break Shatter', 'Battle Intro', 'Core Reveal', 'Heart Lost', 'Fire Chest Cannon']) {
      await settle();
      await page.evaluate(() => Object.assign(window.__white, { colour: { k: 0 }, ink: { k: 0 }, n: 0, lit: 0 }));
      await page.evaluate((n) => void window.__demo.run(n), what);
      await sleep(1200); await settle().catch(() => undefined);
      const w = await page.evaluate(() => window.__white);
      const bad = Object.keys(LIMIT).filter((m) => w[m].k > LIMIT[m]);
      // A dead picture is not a pass.
      if (!(w.lit / w.n > 0.25)) bad.push('dark');
      if (bad.length) failed++;
      for (const m of ['colour', 'ink']) if (w[m].jpg && (bad.includes(m) || args.includes('--list'))) writeFileSync(join(shots, `w${wave}-${what.replace(/\W+/g, '_')}-${m}.jpg`), Buffer.from(w[m].jpg.split(',')[1], 'base64'));
      console.log(`${bad.length ? ' FAIL ' : '  ok  '} wave ${wave} ${what.padEnd(26)} blown out: colour ${(w.colour.k * 100).toFixed(0)}%, ink ${(w.ink.k * 100).toFixed(0)}% of the picture, ${w.n} frames, ${((100 * w.lit) / w.n).toFixed(0)}% lit${bad.length && w.colour.near ? ` · ${w.colour.near}` : ''}`);
      if (what === 'Fire Chest Cannon') break;
      await page.evaluate(() => void window.__demo.run('Fresh Wave'));
      await sleep(300);
    }
  }
  if (errors.size) { failed++; console.log(' FAIL  console errors: ' + [...errors].slice(0, 3).join(' | ')); }
} catch (e) { console.error(e); failed++; } finally { await browser?.close().catch(() => {}); server.kill(); }
console.log(failed ? `WHITEOUT CHECK FAILED (${failed})` : 'WHITEOUT CHECK PASSED');
process.exit(failed ? 1 : 0);
