// Smoke test of the socket calibration tool (`/tv?demo=sockets`): it opens on a fully geared Titan,
// lists pieces with overlap badges, a slider nudge moves the piece, Copy yields the JSON block, and
// switching the host to each Kaiju lists what is bolted on, or says its parts are its own.
//   node scripts/sockets-tool-check.mjs [--shots dir] [--port 8806]
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const PORT = +opt('--port', 8806);
const SHOTS = resolve(opt('--shots', join(REPO, 'demo/work/sockets-tool')));
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(PORT)], { stdio: 'ignore' });
let browser, failed = 0;
const check = (ok, what) => { if (!ok) failed++; console.log(`${ok ? '  ok  ' : ' FAIL '} ${what}`); };
try {
  await sleep(700);
  browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 900 });
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await page.goto(`http://127.0.0.1:${PORT}/tv?demo=sockets`);
  await page.waitForFunction("document.querySelector('[data-tab=sockets]')?.style.display === 'flex' && document.querySelectorAll('[data-badge]').length > 2", { timeout: 180000 });
  await sleep(1500);
  const n = await page.evaluate("document.querySelectorAll('[data-badge]').length");
  const warn = await page.evaluate("document.querySelectorAll('[data-badge=warn]').length");
  check(n >= 4, `Mech: ${n} mounted pieces listed with overlap badges (${warn} flagged)`);
  await page.screenshot({ path: join(SHOTS, 'titan.png') });
  // Nudge the selected piece with the X slider and confirm it moved.
  const before = await page.evaluate("JSON.stringify(window.__tv.sockets('titan').offsets[document.querySelector('[data-role=piece]').value] ?? {})");
  await page.evaluate("(() => { const s = document.querySelector('[data-slider=px]'); s.value = '0.4'; s.dispatchEvent(new Event('input')); })()");
  await sleep(500);
  const after = await page.evaluate("window.__tv.sockets('titan').offsets[document.querySelector('[data-role=piece]').value]");
  check(after?.position?.[0] === 0.4 && before !== JSON.stringify(after), `slider nudge applied live (${JSON.stringify(after?.position)})`);
  await page.evaluate("document.querySelector('[data-role=copy]').click()");
  const json = await page.evaluate("document.querySelector('[data-tab=sockets] textarea').value");
  let parsed = null; try { parsed = JSON.parse(json); } catch {}
  check(parsed && Object.keys(parsed)[0]?.startsWith('titan/') && Object.values(Object.values(parsed)[0]).some((o) => o.position?.[0] === 0.4), `Copy gives the socket-offsets.json block: ${json.replace(/\s+/g, ' ').slice(0, 110)}`);
  for (const [i, name] of [[2, 'ironback'], [4, 'kraken']]) {
    await page.evaluate((v) => { const h = document.querySelector('[data-role=host]'); h.value = v; h.dispatchEvent(new Event('change')); }, `kaiju:${i}`);
    await page.waitForFunction(`window.__tv.stats().kaiju?.includes('${name}') && window.__tv.facing() && !window.__tv.stats().deploying && document.querySelectorAll('[data-badge]').length === window.__tv.mounts('kaiju').length`, { timeout: 40000 });
    await sleep(2500);
    const parts = await page.evaluate("window.__tv.mounts('kaiju').map((m) => m.socket.replace('socket_', '') + (m.share > 0.2 ? ' CLIPPING' : ' clear')).join(', ')");
    const says = await page.evaluate("document.querySelector('[data-role=badges]').textContent");
    check(parts ? !parts.includes('CLIPPING') : says.startsWith('Nothing is bolted on'), `${name}: ${parts || says}`);
    await page.screenshot({ path: join(SHOTS, `${name}.png`) });
  }
  check(!problems.length, `no console errors${problems.length ? ': ' + [...new Set(problems)].slice(0, 3).join(' | ') : ''}`);
} catch (e) { console.error(e); failed++; } finally { await browser?.close().catch(() => {}); server.kill(); }
console.log(failed ? `SOCKETS TOOL CHECK FAILED (${failed})` : 'SOCKETS TOOL CHECK PASSED');
process.exit(failed ? 1 : 0);
