// Screenshots every HUD sandbox scene with headless Chrome and checks the layout rules (no overlaps, nothing
// off-screen, centre 65% clear in combat). Serves the sandbox with an in-process Vite dev server, so nothing is
// written to web/dist.   Usage (from web/):  node scripts/hud-sandbox/shoot.mjs [outDir] [WxH ...]
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launch } from '../lib/browser.mjs';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const out = process.argv[2] || '/tmp/kaiju-hud-shots';
const sizes = (process.argv.slice(3).length ? process.argv.slice(3) : ['1280x720']).map((s) => s.split('x').map(Number));
mkdirSync(out, { recursive: true });

const server = await createServer({ configFile: false, root: web, cacheDir: '/tmp/kaiju-hud-sandbox-vite', logLevel: 'warn', server: { port: 5199, strictPort: false, host: '127.0.0.1', fs: { allow: [resolve(web, '..')] } } });
await server.listen();
const base = `http://127.0.0.1:${server.config.server.port}/scripts/hud-sandbox/index.html`;
const browser = await launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// scene -> list of [suffix, delay ms before the shot]
const SHOTS = { combat: [['', 500]], perfect: [['', 500]], redline: [['', 500]], sync: [['', 500]], stamps: [['-1', 300], ['-2', 700], ['-3', 800]], title: [['', 500]], two: [['', 500]], lobby: [['', 600]], lobby_empty: [['', 600]], draft: [['', 600]], vote: [['', 600]], hangar: [['', 600]], victory: [['', 600]], defeat: [['', 600]] };
const COMBAT = new Set(['combat', 'perfect', 'redline', 'sync', 'stamps', 'title', 'two']);
let problems = 0;

for (const [W, H] of sizes) {
  for (const [scene, shots] of Object.entries(SHOTS)) {
    const page = await browser.newPage();
    page.on('pageerror', (e) => { problems++; console.log(`  [pageerror] ${scene}: ${e.message}`); });
    page.on('console', (m) => { if (m.type() === 'error') { problems++; console.log(`  [console] ${scene}: ${m.text()}`); } });
    await page.setViewport({ width: W, height: H });
    await page.goto(base, { waitUntil: 'networkidle0' });
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(async () => { await Promise.all(['400 20px Anton', '400 20px Bangers', '700 20px "Chakra Petch"', 'italic 700 20px "Chakra Petch"', '600 20px "Chakra Petch"', '500 20px "Space Grotesk"'].map((f) => document.fonts.load(f))); });
    await page.evaluate((s) => window.go(s), scene);
    for (const [suffix, delay] of shots) {
      await sleep(delay);
      const file = `${out}/${W === 1280 ? '' : `${W}-`}${scene}${suffix}.png`;
      await page.screenshot({ path: file });
      const rects = await page.evaluate(() => window.rects());
      const issues = [];
      const hit = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
      const mid = { x: W * 0.175, y: H * 0.175, w: W * 0.65, h: H * 0.65 };
      for (let i = 0; i < rects.length; i++) {
        const a = rects[i];
        if (a.x < -0.5 || a.y < -0.5 || a.x + a.w > W + 0.5 || a.y + a.h > H + 0.5) issues.push(`off-screen: ${a.sel}`);
        if (a.y < H * 0.11 + 0.5 && a.y + a.h > H * 0.11 + 0.5 && (a.sel === '.tl' || a.sel === '.tr')) issues.push(`top band exceeds 11%: ${a.sel}`);
        if (COMBAT.has(scene) && !['.stamp', '.title.on .card'].includes(a.sel) && hit(a, mid)) issues.push(`in centre 65%: ${a.sel} ${JSON.stringify(a)}`);
        for (let j = i + 1; j < rects.length; j++) {
          const b = rects[j];
          // the three top strips interlock along their 12° cuts, so their boxes overlap by design
          const topPair = ['.tl', '.clockbox', '.tr'].includes(a.sel) && ['.tl', '.clockbox', '.tr'].includes(b.sel);
          if (!topPair && hit(a, b)) issues.push(`overlap: ${a.sel} × ${b.sel}`);
        }
      }
      if (issues.length) problems += issues.length;
      console.log(`${file}${issues.length ? '\n  ' + issues.join('\n  ') : '  ok'}`);
    }
    await page.close();
  }
}
await browser.close();
await server.close();
console.log(problems ? `${problems} layout problem(s)` : 'layout rules hold');
process.exit(problems ? 1 : 0);
