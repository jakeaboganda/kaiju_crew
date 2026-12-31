#!/usr/bin/env node
// Obstacles in front of the fighters turn to glass and come back. Looks through the worst angles in
// each arena with the effect off and on, and writes both pictures.  node scripts/glass-check.mjs [out]
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = resolve(process.argv[2] ?? join(REPO, 'demo/work/glass'));
mkdirSync(OUT, { recursive: true });
const PORT = 8841, Z = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(process.env.KAIJU_SERVER || join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || REPO, '--port', String(PORT)], { stdio: 'ignore' });
let bad = 0, browser;
const ok = (is, text) => { console.log(is ? '  ok  ' : ' FAIL ', text); if (!is) bad++; };
try {
  await Z(600);
  browser = await launch();
  await Promise.all([1, 3, 4, 5].map(async (wave) => {
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 300)));
    await page.setViewport({ width: 1280, height: 720 });
    await page.goto(`http://127.0.0.1:${PORT}/tv?demo=climax&panel=0&wave=${wave}&crew=4&stations=blade_arm,aegis,thrusters,artillery`);
    await page.waitForFunction('window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && !window.__demo.busy()', { timeout: 60000 });
    await Z(1500);
    console.log(`       wave ${wave}: ${await page.evaluate(() => window.__tv.stats().arena)}`);
    const home = await page.evaluate(() => window.__tv.glass());
    // The worst places for a lens: just behind each piece of scenery, looking past it at the Kaiju.
    const spots = await page.evaluate(() => {
      const x = window.__tv.kaijuX(), found = [];
      window.__tv.scene().traverse((o) => {
        if (!o.isInstancedMesh || !/crane|tower|warehouse|spires/.test(o.name)) return;
        const m = o.matrixWorld.clone();
        for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, m); m.premultiply(o.matrixWorld); const e = m.elements; if (e[5] > (o.name === 'spires' ? 1.6 : 0)) found.push([e[12], e[14], o.name, e[5]]); }
      });
      return found.map(([a, c, name, h]) => ({ name, h, d: Math.hypot(a - x, c), a, c, x })).filter((s) => s.d > 12 && s.d < 60).sort((p, q) => p.d - q.d).slice(0, 2);
    });
    for (const [i, s] of spots.entries()) {
      const far = (s.d + 9) / s.d;
      const pos = [s.x + (s.a - s.x) * far, 3.5, s.c * far];
      const name = `w${wave}-${i}`;
      await page.evaluate((pos, x) => { window.__tv.glass(true); window.__tv.inspect({ pos, look: [x, 5, 0], fov: 40 }); }, pos, s.x);
      await Z(700);
      await page.screenshot({ path: join(OUT, `${name}-off.jpg`), type: 'jpeg', quality: 85 });
      await page.evaluate(() => window.__tv.glass(false));
      await Z(900);
      const on = await page.evaluate(() => window.__tv.glass());
      await page.screenshot({ path: join(OUT, `${name}-on.jpg`), type: 'jpeg', quality: 85 });
      ok(on.some((g) => g.of === s.name && g.most === 1), `wave ${wave}: ${s.name.replace(/.*\//, '')} in the way is glass (${on.map((g) => `${g.of.replace(/.*\//, '')} ${g.glass}/${g.n}`).join(', ')})`);
    }
    await page.evaluate(() => window.__tv.inspect(null));
    await Z(1500);
    const back = await page.evaluate(() => window.__tv.glass());
    const count = (l) => l.reduce((n, g) => n + g.glass, 0);
    ok(Math.abs(count(back) - count(home)) <= 6, `wave ${wave}: solid again from the home seat (${count(home)} before, ${count(back)} after: ${back.map((g) => `${g.of} ${g.glass}/${g.n}`).join(', ')})`);
    await page.screenshot({ path: join(OUT, `w${wave}-home.jpg`), type: 'jpeg', quality: 85 });
    ok(!errors.length, `wave ${wave}: no page errors ${errors.slice(0, 2).join(' | ')}`);
    await page.close();
  }));
} finally {
  await browser?.close();
  server.kill();
}
console.log(bad ? `GLASS CHECK FAILED (${bad})` : 'glass ok');
process.exit(bad ? 1 : 0);
