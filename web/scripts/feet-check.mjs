// Foot IK check on the rigged fighters (`/tv?demo=climax&chassis=vanguard_mech`): soles must stay on
// the floor (no hover, no sinking) through idle, coil, strikes, brace, recoil and the Kaiju's lunge.
//   node scripts/feet-check.mjs [--shots /tmp/kaiju-feet-shots] [--port 8800]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const PORT = +opt('--port', 8800);
const SHOTS = opt('--shots', '/tmp/kaiju-feet-shots');
const CHASSIS = opt('--chassis', 'vanguard_mech');
const TOL = 0.03; // world units (a Titan is 10 tall in its own space)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROOT = process.env.KAIJU_ROOT || REPO;
const bin = join(REPO, 'target/release/kaiju-server');
if (!existsSync(bin) || !existsSync(join(ROOT, 'web/dist/tv.html'))) { console.error('build first'); process.exit(2); }
mkdirSync(SHOTS, { recursive: true });
const server = spawn(bin, ['--root', ROOT, '--port', String(PORT)], { stdio: 'ignore' });
let browser, failed = 0;
const problems = [];
try {
  await sleep(700);
  browser = await launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080 });
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/tv?demo=climax&stations=${opt('--stations', '')}&panel=0&chassis=${CHASSIS}`);
  await page.waitForFunction('window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && window.__tv.stats().ready', { timeout: 180000 });
  const WAVE = opt('--wave', '');
  if (WAVE) {
    await page.evaluate((n) => void window.__demo.run(window.__demo.list().find((x) => x.startsWith(`Wave ${n}`))), WAVE);
    await sleep(1500);
    await page.waitForFunction('window.__tv.stats().kaiju && !window.__tv.stats().deploying && window.__tv.stats().loads === 0 && !window.__demo.busy()', { timeout: 120000 });
  }
  // Screenshots carry the IK debug overlay: pins (green = latched, yellow = lifted), bones, knee poles.
  await page.evaluate('window.__tv.ikDebug(true)');
  await sleep(1500);
  const f0 = await page.evaluate('window.__tv.feet()');
  console.log('sole offsets (ankle above sole, world units): titan', JSON.stringify(f0.titan?.sole), 'kaiju', JSON.stringify(f0.kaiju?.sole));
  if (!f0.titan || !f0.kaiju) { console.log(' FAIL  both fighters must be rigged for this check'); failed++; }
  // Sample every frame-ish through a sequence of beats.
  const sample = async (label, ms, shot) => {
    const worst = { titan: 0, kaiju: 0 }, lifted = { titan: 0, kaiju: 0 };
    const slide = { titan: 0, kaiju: 0 }, knees = { titan: 0, kaiju: 0 }, steps = { titan: 0, kaiju: 0 };
    const t = Date.now();
    let n = 0, shotDone = false;
    while (Date.now() - t < ms) {
      const f = await page.evaluate('window.__tv.feet()');
      for (const who of ['titan', 'kaiju']) {
        const x = f[who];
        if (!x) continue;

        x.height.forEach((h, i) => { if (x.weight[i] > 0.98 && !x.stepping[i] && !x.loose && x.on > 0.98) worst[who] = Math.max(worst[who], Math.abs(h)); else lifted[who]++; });
        if (!x.loose) { const m = Math.max(...x.slide); if (m > slide[who]) { slide[who] = m; if (m > TOL) console.log(`      ${who} at ${Date.now() - t} ms: ${x.slide.join(' ')} · knees ${x.knee.map((k) => k.toFixed(0)).join(' ')}`); } }
        if (x.knees.includes(false)) knees[who]++;
        if (x.stepping.includes(true)) steps[who]++;
      }
      n++;
      if (shot && !shotDone && Date.now() - t > ms * 0.45) { shotDone = true; await page.screenshot({ path: join(SHOTS, `${CHASSIS}-w${opt('--wave', '1')}-${shot}.png`) }); }
      await sleep(16);
    }
    if (lifted.titan >= n * 2 - 2) console.log('      (titan never pinned) ' + JSON.stringify((await page.evaluate('window.__tv.feet()')).titan));
    // The hound's front feet give for a tenth of a second at the snap of its own pounce.
    const give = WAVE === '2' && /block|break|hit|slash/.test(label) ? 0.26 : TOL;
    const ok = worst.titan <= TOL && worst.kaiju <= Math.max(TOL, give / 4) && slide.titan <= TOL && slide.kaiju <= give && !knees.titan && !knees.kaiju;
    if (!ok) failed++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label.padEnd(26)} planted-sole error: titan ${worst.titan.toFixed(3)}  kaiju ${worst.kaiju.toFixed(3)}  pin slide: titan ${slide.titan.toFixed(3)} kaiju ${slide.kaiju.toFixed(3)}  inverted-knee samples: ${knees.titan}/${knees.kaiju}  (${n} samples; lifted ${lifted.titan}/${lifted.kaiju}, stepping ${steps.titan}/${steps.kaiju})`);
  };
  await sample('idle (bullet-time)', 2500, 'idle');
  await page.evaluate("window.__demo.run('Slash Impact Frame')");
  await sample('slash: coil → strike', 7000, 'slash');
  await page.waitForFunction('!window.__demo.busy()', { timeout: 60000 });
  await page.evaluate("window.__demo.run('Heart Lost')");
  await sample('heart lost: brace + recoil', 7000, 'recoil');
  await page.waitForFunction('!window.__demo.busy()', { timeout: 60000 });
  await page.evaluate("window.__demo.run('Perfect Block')");
  await sample('perfect block: brace', 7000, 'brace');
  await page.waitForFunction('!window.__demo.busy()', { timeout: 60000 });
  await page.evaluate("window.__demo.run('Part Break Shatter')");
  await sample('part break: flinch / topple', 7000, 'topple');
  await page.waitForFunction('!window.__demo.busy()', { timeout: 60000 });
  await page.evaluate("window.__demo.run('Lobby')");
  await sleep(2500);
  await sample('lobby forge', 2500, 'lobby');
  await page.evaluate("window.__demo.run('Draft')");
  await sleep(2500);
  await sample('hangar bay', 2500, 'hangar');
  const errs = await page.evaluate('window.__tv.errors()');
  if (errs.length || problems.length) { failed++; console.log(' FAIL  errors: ' + [...errs, ...problems].slice(0, 4).join(' | ')); }
} catch (e) { console.error(e); failed++; } finally { await browser?.close().catch(() => {}); server.kill(); }
console.log(failed ? `FEET CHECK FAILED (${failed})` : 'FEET CHECK PASSED');
process.exit(failed ? 1 : 0);
