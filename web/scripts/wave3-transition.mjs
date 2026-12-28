// Drives `/tv?demo=wave3-transition` headlessly in real time: Wave 2 battle → wave cleared →
// Field Hangar → Wave 3 with the server-style clock hold. Fails on any console error, a stuck
// hangar panel, a missing splash, a clock that runs while held, or a frame gap over the limit.
//   node scripts/wave3-transition.mjs [--shots /tmp/kaiju-wave3-shots] [--port 8798] [--low]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const PORT = +opt('--port', 8798);
const SHOTS = opt('--shots', '/tmp/kaiju-wave3-shots');
const Q = args.includes('--low') ? '&q=low' : '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const bin = join(REPO, 'target/release/kaiju-server');
if (!existsSync(bin) || !existsSync(join(process.env.KAIJU_ROOT ? join(process.env.KAIJU_ROOT, 'web') : WEB, 'dist/tv.html'))) { console.error('build first: cargo build --release -p kaiju-server && npm run build'); process.exit(2); }
mkdirSync(SHOTS, { recursive: true });
const server = spawn(bin, ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(PORT)], { stdio: 'ignore' });
let browser;
const problems = [];
let failed = 0;
const check = (ok, label) => { console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}`); if (!ok) failed++; };
try {
  await sleep(700);
  browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080 });
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()}`));
  // Longest gap between painted frames, reset on demand.
  await page.evaluateOnNewDocument(() => {
    const g = (window.__gap = { max: 0, last: 0, frames: 0 });
    const tick = (t) => { if (g.last) g.max = Math.max(g.max, t - g.last); g.last = t; g.frames++; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await page.goto(`http://127.0.0.1:${PORT}/tv?demo=wave3-transition&panel=0${Q}`);
  await page.waitForFunction('window.__tv && window.__demo', { timeout: 60000 });
  const report = () => page.evaluate('({ ...window.__demo.report })');
  const stats = () => page.evaluate('window.__tv.stats()');
  const shot = (n) => page.screenshot({ path: join(SHOTS, `${n}.png`) });
  const until = async (f, ms, what) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await sleep(60); } console.log(`   (timed out waiting for ${what})`); return false; };

  await until(async () => (await stats()).kaiju === 'ironback' && !(await stats()).deploying, 120000, 'Wave 2 on stage');
  await sleep(600);
  await shot('1-wave2');
  await until(async () => (await report()).panelInHangar !== undefined, 60000, 'the hangar');
  await shot('2-hangar');
  check((await report()).panelInHangar === true, 'Field Hangar panel is up during the hangar phase');
  await page.evaluate('window.__gap.max = 0');
  await until(async () => (await report()).splashAtCombat !== null, 30000, 'the Wave 3 frame');
  await sleep(250);
  await shot('3-splash');
  await until(async () => (await report()).done, 120000, 'the transition to finish');
  const r = await report();
  const s = await stats();
  const gap = await page.evaluate('window.__gap.max');
  await shot('4-wave3');
  await sleep(3000);
  await shot('5-wave3-later');
  const s2 = await stats();
  const clock2 = await page.evaluate("document.querySelector('.clock')?.textContent ?? ''");
  console.log('report', JSON.stringify(r));
  console.log('stats ', JSON.stringify({ kaiju: s.kaiju, arena: s.arena, layout: s.layout, phase: s.phase, deployMs: s.deployMs, warmed: s.warmed, waveReady: s.waveReady, fps: s2.fps, maxFrameGapMs: Math.round(gap) }));
  check(r.panelAtCombat === false, 'hangar panel is gone on the first frame the server is in combat');
  check(r.panelAtReady === false, 'hangar panel is gone when the wave reports ready');
  check(r.splashAtCombat === true, 'deployment splash is up while Wave 3 loads');
  check(r.splashAfter === false, 'splash lifted');
  check(/WAVE 3/.test(await page.evaluate("document.querySelector('.splash')?.textContent ?? ''")) && /KRAKEN-ZERO/.test(await page.evaluate("document.querySelector('.splash')?.textContent ?? ''")), 'splash reads WAVE 3 // KRAKEN-ZERO');
  check(s.deployMs >= 2000, `splash held at least 2.0 s (${s.deployMs} ms)`);
  check(r.readyAt >= 2000, `wave_ready sent after the wave was up (${r.readyAt} ms after the phase change)`);
  check(/^25(\.0)?/.test(String(r.clockStartedHeld).trim()), `clock frozen at 25.0 while held (showed "${String(r.clockStartedHeld).trim()}")`);
  check(parseFloat(clock2) < 25 && parseFloat(clock2) > 15, `clock running after ready (shows "${clock2.trim()}")`);
  check(s.kaiju === 'kraken_zero' && s.layout === 'battle' && s.phase === 'combat_turn', `Kraken-Zero on the battle stage (${s.kaiju}, ${s.layout}, ${s.phase})`);
  check(s2.frames > s.frames + 60, `picture still running (${s2.frames - s.frames} frames in 3 s)`);
  check(gap < 500, `no frame gap over 500 ms during the transition (max ${Math.round(gap)} ms)`);
  const errs = await page.evaluate('window.__tv.errors()');
  check(errs.length === 0, `no stage errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
  check(problems.length === 0, `no console errors${problems.length ? ': ' + problems.slice(0, 4).join(' | ') : ''}`);
} catch (e) {
  console.error(e);
  failed++;
} finally {
  await browser?.close().catch(() => {});
  server.kill();
}
console.log(failed ? `WAVE3 TRANSITION FAILED (${failed})` : 'WAVE3 TRANSITION PASSED');
process.exit(failed ? 1 : 0);
