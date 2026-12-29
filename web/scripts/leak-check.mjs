// Cycles the climax sandbox (volleys + arena swaps) and samples JS heap, GPU resource counts and the
// renderer process's RSS, to tell a leak from a one-off load spike.
import { spawn, execSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';
const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const PORT = 8799;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(PORT)], { stdio: 'ignore' });
let browser;
try {
  await sleep(700);
  browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.goto(`http://127.0.0.1:${PORT}/tv?demo=climax&panel=0`);
  await page.waitForFunction('window.__tv && window.__tv.stats().ready && window.__tv.stats().kaiju && window.__tv.stats().loads === 0', { timeout: 120000 });
  const idle = async () => { for (let i = 0; i < 200; i++) { const s = await page.evaluate('window.__tv.stats()'); if (!(await page.evaluate('window.__demo.busy()')) && s.queue === 0 && !s.busy && s.loads === 0) return; await sleep(200); } };
  const rss = () => { try { return execSync(`ps -o rss=,args= -C chrome | grep -- "--type=renderer" | sort -rn | head -1`).toString().trim().split(/\s+/)[0] / 1024 | 0; } catch { return -1; } };
  const sample = async (label) => {
    const m = await page.metrics();
    const gl = await page.evaluate('window.__tv.gl()');
    console.log(label.padEnd(26), `heap ${(m.JSHeapUsedSize / 1e6).toFixed(0)} MB  nodes ${m.Nodes}  listeners ${m.JSEventListeners}  geo ${gl.geometries} tex ${gl.textures} prog ${gl.programs}  renderer rss ${rss()} MB`);
  };
  await sample('start');
  const run = async (n) => { await page.evaluate((n) => void window.__demo.run(window.__demo.list().find((x) => x.startsWith(n))), n); await sleep(1500); await idle(); };
  for (let round = 1; round <= +(process.argv[2] ?? 4); round++) {
    for (const t of ['Wave 1', 'Full Volley', 'Fire Chest', 'Wave 2', 'Wave 3', 'Full Volley', 'Wave 4', 'Wave 5', 'Full Volley', 'Draft', 'Back to Battle']) await run(t);
    await sample(`round ${round}`);
  }
} finally {
  const proc = browser?.process();
  await Promise.race([browser?.close(), sleep(4000)]);
  proc?.kill('SIGKILL');
  server.kill();
}
