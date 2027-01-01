// Beat 2 of the climax: whoever acts is in the picture, the Kaiju too, and nothing of the harbor stands in between.
//   node scripts/hero-check.mjs [--port 8891] [--wave 1] [--crew 6] [--shots demo/work/hero] [--only "Move · Aegis,Tag Assault"]
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch, sleep, startServer, watch } from './lib/session.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const wave = +arg('--wave', 1), shots = resolve(arg('--shots', '../demo/work/hero')), problems = [];
mkdirSync(shots, { recursive: true });
const WANT = { 'Move · Artillery': 'hero_fire', 'Move · Reactor': 'hero_fire', 'Move · Bridge': 'hero_fire', 'Move · Blade Arm': 'hero_rush', 'Move · Thrusters': 'hero_rush', 'Move · Aegis': 'hero_rush', 'Shield Block': 'hero_block', 'Jet Evade': 'hero_block', 'Counter-Slash': 'hero_block', 'Tag Assault': 'hero_tag', 'Chip Volley': 'hero_volley' };
const only = arg('--only', '').split(',').filter(Boolean), list = only.length ? only : Object.keys(WANT);
const srv = await startServer({ port: +arg('--port', 8891), root: process.env.KAIJU_ROOT }), browser = await launch();
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 1600, height: 900 });
  watch(p, 'tv', problems);
  await p.goto(`${srv.base}/tv?demo=climax&panel=0&crew=${arg('--crew', 6)}&wave=${wave}`);
  const calm = () => p.waitForFunction('window.__tv?.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && !window.__tv.stats().busy && !window.__demo.busy()', { timeout: 60000 });
  await calm();
  await sleep(800);
  await p.evaluate(() => {
    window.__hero = [];
    const tick = () => {
      const h = window.__tv.heroView();
      if (h) window.__hero.push(h);
      requestAnimationFrame(tick);
    };
    tick();
  });
  for (const what of list) {
    await calm();
    await p.evaluate((w) => { window.__hero.length = 0; void window.__demo.run(w); }, what);
    const slug = what.toLowerCase().replace(/[^a-z]+/g, '-');
    let n = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 14000) {
      const s = await p.evaluate(() => ({ on: window.__tv.heroView()?.preset, busy: window.__demo.busy() || window.__tv.stats().busy }));
      if (s.on && n < 3) await p.screenshot({ path: join(shots, `w${wave}-${slug}-${n++}.jpg`), type: 'jpeg', quality: 80 });
      if (!s.busy && Date.now() - t0 > 2500) break;
      await sleep(n ? 330 : 40);
    }
    const f = await p.evaluate(() => window.__hero), names = [...new Set(f.map((x) => x.preset))];
    const share = (g) => (f.length ? f.filter(g).length / f.length : 0), pc = (x) => `${Math.round(100 * x)}%`;
    const crew = share((x) => x.crew.every((m) => Math.abs(m.x) < 1 && Math.abs(m.y) < 1)), kaiju = share((x) => Math.abs(x.kaiju.x) < 1.15 && x.kaiju.y > -1), clear = share((x) => !x.blocked), tall = Math.max(0, ...f.flatMap((x) => x.crew.map((m) => m.tall)));
    const good = names.includes(WANT[what] ?? names[0]) && crew > 0.85 && (kaiju > 0.7 || names.includes('hero_block')) && clear > 0.95 && tall > 0.12 && tall < 0.9;
    console.log(`  ${good ? 'ok  ' : 'FAIL'} ${what.padEnd(18)} ${names.join('+') || 'no hero shot'}: acting mechs in frame ${pc(crew)}, Kaiju ${pc(kaiju)}, unobstructed ${pc(clear)}, tallest ${pc(tall)} of the picture, ${f.length} frames`);
    if (!good) problems.push(what);
  }
} catch (e) { problems.push(e.stack); }
await browser.close();
srv.stop();
console.log(problems.length ? `${problems.length} problem(s):\n${problems.join('\n')}` : 'hero cameras ok');
process.exit(problems.length ? 1 : 0);
