// Close-ups of the Titan's equipment sockets in `/tv?demo=climax`, optionally with trial offsets:
//   node scripts/socket-shots.mjs [--nudge '{"socket_weapon_l":{...}}'] [--shots /tmp/kaiju-socket-shots] [--chassis vanguard_mech]
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const PORT = +opt('--port', 8801);
const SHOTS = opt('--shots', '/tmp/kaiju-socket-shots');
const NUDGE = JSON.parse(opt('--nudge', '{}'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(SHOTS, { recursive: true });
const server = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(PORT)], { stdio: 'ignore' });
let browser;
try {
  await sleep(700);
  browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  page.on('console', (m) => { if (m.type() === 'error') console.log('ERR', m.text().slice(0, 200)); });
  await page.goto(`http://127.0.0.1:${PORT}/tv?demo=climax&panel=0&chassis=${opt('--chassis', 'vanguard_mech')}`);
  await page.waitForFunction('window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && window.__tv.stats().ready', { timeout: 180000 });
  await sleep(1500);
  for (const [name, off] of Object.entries(NUDGE)) await page.evaluate((n, o) => window.__tv.nudge(n, o), name, off);
  const f = await page.evaluate('window.__tv.framing()');
  const tx = await page.evaluate('window.__tv.titanX ? window.__tv.titanX() : null');
  console.log('titan x', tx, 'sockets', JSON.stringify(await page.evaluate('window.__tv.sockets().offsets')));
  const T = tx ?? -14;
  // The Titan faces +X in battle.
  const cams = {
    front: { pos: [T + 15, 6.5, 0.01], look: [T, 5.8, 0], fov: 40 },
    left: { pos: [T + 2, 6.5, -14], look: [T, 5.8, 0], fov: 40 },
    right: { pos: [T + 2, 6.5, 14], look: [T, 5.8, 0], fov: 40 },
    quarter: { pos: [T + 11, 7, 10], look: [T, 5.8, 0], fov: 40 },
    back: { pos: [T - 14, 7, 4], look: [T, 5.8, 0], fov: 40 },
  };
  for (const [name, cam] of Object.entries(cams)) {
    await page.evaluate((c) => window.__tv.inspect(c), cam);
    await sleep(500);
    await page.screenshot({ path: join(SHOTS, `${name}.png`), clip: { x: 240, y: 80, width: 800, height: 560 } });
  }
  void f;
} catch (e) { console.error(e); } finally { await browser?.close().catch(() => {}); server.kill(); }
