// Equipment / breakable-part clipping check in `/tv?demo=climax`: every seated piece on every rigged
// Titan chassis (fully upgraded) and every Kaiju must not be buried in its host bone's skin.
//   node scripts/socket-check.mjs [--port 8805] [--max-share 0.2]
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const PORT = +opt('--port', 8805);
const MAX = +opt('--max-share', 0.2);
// World units (a Titan is 10 tall): the most a piece may hover off the skin below it.
const MAX_GAP = +opt('--max-gap', 0.25);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(PORT)], { stdio: 'ignore' });
let browser, failed = 0;
const settled = 'window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && !window.__demo.busy()';
const report = (host, rows) => {
  const seen = new Map();
  for (const r of rows) {
    const floats = (r.gap ?? 0) > MAX_GAP;
    const bad = r.share > MAX || floats;
    if (bad) failed++;
    seen.set(r.socket, (seen.get(r.socket) ?? 0) + 1);
    console.log(`${bad ? ' FAIL ' : '  ok  '} ${host.padEnd(14)} ${r.socket.padEnd(26)} ${r.asset.padEnd(38)} ${r.kind.padEnd(8)} buried ${(r.share * 100).toFixed(0).padStart(3)}%  deepest ${r.depth.toFixed(2)}  gap ${(r.gap ?? 0).toFixed(2)}${floats ? ' FLOATING' : ''} live ${(r.live ?? 0).toFixed(2)}  surface ${r.surface} depth ${r.size} footprint ${r.footprint}`);
  }
  for (const [s, n] of seen) if (n > 1) { failed++; console.log(` FAIL  ${host}: ${n} pieces share ${s}`); }
};
try {
  await sleep(700);
  browser = await launch();
  const problems = [];
  for (const chassis of ['vanguard_mech', 'mecha_kaiju', 'bio_kaiju']) {
    const page = await browser.newPage();
    page.on('pageerror', (e) => problems.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    await page.goto(`http://127.0.0.1:${PORT}/tv?demo=climax&panel=0&chassis=${chassis}`);
    await page.waitForFunction(settled, { timeout: 120000 });
    await page.evaluate("window.__demo.run('Max-Upgrade Silhouette')");
    await sleep(4000);
    await page.waitForFunction(settled, { timeout: 120000 });
    report(chassis, await page.evaluate("window.__tv.mounts('titan')"));
    if (chassis === 'vanguard_mech') {
      for (const wave of ['Wave 1', 'Wave 2', 'Wave 3', 'Wave 4', 'Wave 5']) {
        await page.evaluate((n) => void window.__demo.run(window.__demo.list().find((x) => x.startsWith(n))), wave);
        await sleep(1500);
        await page.waitForFunction(settled, { timeout: 120000 });
        await sleep(1500);
        report(wave.split(' ').slice(0, 2).join(' '), await page.evaluate("window.__tv.mounts('kaiju')"));
      }
    }
    await page.close();
  }
  if (problems.length) { failed++; console.log(' FAIL  errors: ' + [...new Set(problems)].slice(0, 4).join(' | ')); }
} catch (e) { console.error(e); failed++; } finally { await browser?.close().catch(() => {}); server.kill(); }
console.log(failed ? `SOCKET CHECK FAILED (${failed})` : 'SOCKET CHECK PASSED');
process.exit(failed ? 1 : 0);
