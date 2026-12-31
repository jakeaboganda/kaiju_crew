// The pilots' helmets in the battle's cut-ins: solid, turning, eyes alight, and drawn without a WebGL
// context of their own. Samples every frame in the page; stills go to demo/work/heads.
//   node scripts/heads-check.mjs [--stations a,b,c,d]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..'), port = 8876;
const args = process.argv.slice(2), i = args.indexOf('--stations');
const stations = i >= 0 ? args[i + 1] : 'aegis,blade_arm,artillery,thrusters,reactor,bridge';
const out = join(REPO, 'demo/work/heads');
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(process.env.KAIJU_SERVER || join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(port)], { stdio: 'ignore' });
let browser, bad = 0;
const ok = (c, what) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) bad++; };
try {
  await sleep(700);
  browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080 });
  const errors = new Set();
  page.on('console', (m) => { if (m.type() === 'error') errors.add(m.text().slice(0, 500)); });
  page.on('pageerror', (e) => errors.add(String(e.stack ?? e).slice(0, 500)));
  await page.evaluateOnNewDocument(() => {
    window.__gl = 0;
    const get = HTMLCanvasElement.prototype.getContext, had = new WeakSet();
    HTMLCanvasElement.prototype.getContext = function (kind, ...a) {
      const c = get.call(this, kind, ...a);
      if (c && /webgl/.test(kind) && this.isConnected !== undefined && !had.has(this)) { had.add(this); window.__gl++; }
      return c;
    };
  });
  await page.goto(`http://127.0.0.1:${port}/tv?demo=climax&panel=0&crew=${stations.split(',').length}&stations=${stations}`);
  const settle = () => page.waitForFunction('window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && !window.__tv.stats().busy && !window.__demo.busy()', { timeout: 60000 });
  await settle();
  const all = stations.split(',').length;
  await page.waitForFunction((n) => window.__tv.heads().ready.length === n, { timeout: 30000 }, all).catch(() => {});
  ok((await page.evaluate(() => window.__tv.heads().ready.length)) === all, 'every pilot has a solid helmet ready before the first cut-in');
  await sleep(1500);
  const before = await page.evaluate(() => window.__gl);
  await page.evaluate(() => {
    const hud = window.__tv.cut();
    // One face or several, sampled on every frame, with stills at the given times.
    window.__watch = (faces, ms, times, strip, landAt) => new Promise((done) => {
      const t0 = performance.now(), log = [], stills = [], gaps = [];
      if (strip) hud.strip(faces, ms); else hud.show(faces, 'CHECK', 'PLASMA CLEAVE!');
      let last = t0, landed = false;
      const tick = () => {
        const t = performance.now() - t0;
        gaps.push(performance.now() - last); last = performance.now();
        if (landAt && t > landAt && !landed) { landed = true; hud.land(); }
        log.push([t, window.__tv.heads().on.map((x) => x.eye)]);
        if (times.length && t >= times[0]) {
          times.shift();
          const cs = [...document.querySelectorAll('.pface.live canvas')], c = document.createElement('canvas');
          c.width = 1296; c.height = 583 * cs.length;
          const g = c.getContext('2d'); g.fillStyle = '#1b2230'; g.fillRect(0, 0, c.width, c.height);
          cs.forEach((x, n) => { const k = Math.min(1296 / x.width, 583 / x.height); g.drawImage(x, 0, n * 583, x.width * k, x.height * k); });
          stills.push(c.toDataURL('image/jpeg', 0.85)); last = performance.now();
        }
        if (t < ms + 100) requestAnimationFrame(tick); else done({ log, stills, slow: Math.max(...gaps.slice(2)) });
      };
      requestAnimationFrame(tick);
    });
  });
  const keep = (r, name) => r.stills.forEach((s, n) => writeFileSync(join(out, `${name}-${n}.jpg`), Buffer.from(s.split(',')[1], 'base64')));
  const face = (s, mood) => ({ station: s, name: s.slice(0, 5).toUpperCase(), ...(mood ? { mood } : {}) });
  const near = (r, t) => r.log.reduce((a, b) => (Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a))[1];
  for (const s of stations.split(',')) {
    await page.evaluate((f) => window.__watch([f], 800, []), face(s));
    const r = await page.evaluate((f) => window.__watch([f], 800, [90, 270, 480, 700]), face(s));
    keep(r, `solo-${s}`);
    const [a, b, c] = [near(r, 120)[0], Math.max(...r.log.map((x) => x[1][0] ?? 0)), near(r, 700)[0]];
    ok(a < 0.6 && b > 4 && c > 3, `${s}: eyes ${a} in the dark, ${b} at the snap, ${c} on the hold (longest frame ${r.slow.toFixed(0)} ms)`);
  }
  const three = stations.split(',').slice(0, 3);
  keep(await page.evaluate((f) => window.__watch(f, 850, [250, 550]), three.map((s) => face(s))), 'tag');
  const act = await page.evaluate((f) => window.__watch(f, 1200, [200, 460, 900], true, 400), three.map((s) => face(s)));
  keep(act, 'strip');
  ok(near(act, 300)[0] < 1.2 && Math.max(...act.log.map((x) => x[1][0] ?? 0)) > 3, 'side faces flare when the blow lands, not before');
  const hurt = await page.evaluate((f) => window.__watch(f, 1500, [40, 160, 900], true), [face(three[0], 'hurt'), face(three[1], 'down')]);
  keep(hurt, 'hurt');
  ok(near(hurt, 1300)[1] < 0.8, 'a downed pilot\'s visor stays dark');
  ok((await page.evaluate(() => window.__gl)) === before, `no WebGL context was made for them (${before} on the page)`);
  const st = await page.evaluate(() => window.__tv.errors());
  for (const e of [...errors, ...st]) { bad++; console.log('ERR', e); }
} finally {
  await browser?.close();
  server.kill();
}
console.log(bad ? `HEADS CHECK FAILED (${bad})` : 'HEADS CHECK PASSED');
process.exit(bad ? 1 : 0);
