// The helicopter: a clean lobby, voices, the mission brief on both screens, one pilot is not a crew, and the drop.
//   node scripts/recon-check.mjs [--port 8885] [--shots demo/work/recon]
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { agree, deploy, joinPhone, launch, sleep, startServer, tapOn, until, view, watch } from './lib/session.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const shots = resolve(arg('--shots', '../demo/work/recon')), problems = [];
mkdirSync(shots, { recursive: true });
const ok = (yes, what) => { console.log(`  ${yes ? 'ok  ' : 'FAIL'} ${what}`); if (!yes) problems.push(what); };
const srv = await startServer({ port: +arg('--port', 8885), root: process.env.KAIJU_ROOT });
const browser = await launch();
const phase = async () => (await view(phones[0])).shared.phase;
let phones = [];
try {
  const { code } = await (await fetch(`${srv.base}/api/rooms`, { method: 'POST' })).json();
  const tv = await browser.newPage();
  await tv.setViewport({ width: 1600, height: 900 });
  watch(tv, 'tv', problems);
  await tv.goto(`${srv.base}/tv?room=${code}`);
  await tv.waitForFunction('window.__tv', { timeout: 20000 });
  await tv.mouse.click(800, 20);
  for (const [n, s] of [['ACE', 'blade_arm'], ['BEE', 'aegis'], ['KIT', 'artillery']]) phones.push(await joinPhone(browser, srv.base, code, n, s, problems));
  for (const p of phones) await p.evaluate(() => (window.__byHand = true));
  await phones[0].bringToFront();
  await phones[0].screenshot({ path: join(shots, 'phone-lobby.png') });
  const gender = async () => (await view(phones[0])).shared.pilots[0].voice_gender, was = await gender();
  ok(was === 'female', `Blade Arm speaks with its default voice (${was})`);
  await tapOn(phones[0], '[data-action=voice]');
  await until(async () => (await gender()) !== was, 'the other voice', 3000);
  await tv.bringToFront();
  await sleep(400);
  const radio = () => tv.evaluate(() => window.__tv.radio());
  const said = async (id) => { const r = await radio(); return r.log.some((x) => x.id === id) || r.skipped.silent > 0; };
  await until(() => said('blade_arm_m_lobby_ready'), 'the pilot', 3000).catch(() => null);
  ok(await said('blade_arm_m_lobby_ready'), 'the TV answers with the new voice (or has no recording yet)');
  await sleep(1500);
  await tv.screenshot({ path: join(shots, 'tv-lobby.png') });
  await phones[0].evaluate(() => window.__kc.send({ type: 'set_briefing', enabled: false }));
  await deploy(phones, 'live');
  // Through the War Room.
  await until(async () => {
    const s = (await view(phones[0])).shared;
    if (s.phase === 'recon_hold') return true;
    if (s.war && !s.war.deployment) for (const p of phones) await p.evaluate(() => document.querySelector('[data-sector]:not(:disabled)')?.click());
    await sleep(400);
    return false;
  }, 'the helicopter', 60000);
  await tv.bringToFront();
  await until(() => tv.evaluate(() => document.querySelector('.recon.on .dispatch span')?.textContent.length > 20), 'the brief being typed', 40000);
  const cam = () => tv.evaluate(() => window.__tv.camera().pos);
  const a = await cam();
  await sleep(4500);
  const b = await cam();
  await tv.screenshot({ path: join(shots, 'tv-brief.png') });
  ok(Math.hypot(a[0] - b[0], a[2] - b[2]) > 1, `the helicopter keeps circling (${Math.hypot(a[0] - b[0], a[2] - b[2]).toFixed(1)} m in 4.5 s)`);
  const brief = await phones[1].evaluate(() => window.__kc.frame().recon.brief);
  const shown = await tv.evaluate(() => document.querySelector('.recon .dossier').textContent);
  ok(brief.flavor_text && shown.includes(brief.flavor_text) && shown.includes(brief.sector_modifier), `the TV shows the dispatch for ${brief.kaiju_name} at ${brief.sector_name}`);
  for (const [w, h] of [[390, 844], [360, 640], [844, 390]]) {
    await phones[1].setViewport({ width: w, height: h, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await phones[1].bringToFront();
    await sleep(200);
    const fit = await phones[1].evaluate(() => { const e = document.querySelector('.reconp'), o = e.querySelector('.sitrep'), h = e.querySelector('header').getBoundingClientRect(), q = o.getBoundingClientRect(), b = e.querySelector('[data-action=drop-ready]').getBoundingClientRect(); return { over: document.documentElement.scrollHeight - innerHeight, cut: o.scrollHeight - o.clientHeight, low: b.bottom - innerHeight, stacked: innerWidth > innerHeight ? q.right <= b.left + 1 : h.bottom <= q.top + 1 && q.bottom <= b.top + 1, seen: e.querySelector('h1').contains(document.elementFromPoint(h.left + 20, e.querySelector('h1').getBoundingClientRect().top + 8)) }; });
    ok(fit.over <= 0 && fit.cut <= 1 && fit.low <= 0 && fit.stacked && fit.seen, `the phone's brief fits ${w}x${h} ${JSON.stringify(fit)}`);
    await phones[1].screenshot({ path: join(shots, `phone-brief-${w}.png`) });
  }
  await phones[1].setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await tapOn(phones[0], '[data-action=drop-ready]');
  await sleep(700);
  ok((await phase()) === 'recon_hold', 'one pilot is not a crew');
  await phones[0].bringToFront();
  await phones[0].screenshot({ path: join(shots, 'phone-ready.png') });
  await tv.bringToFront();
  await tv.screenshot({ path: join(shots, 'tv-one-ready.png') });
  ok(await said('blade_arm_m_drop_ready'), 'the pilot calls green for drop');
  await agree(phones.slice(1), 'drop-ready');
  await until(() => tv.evaluate(() => document.querySelector('.recon.go')), 'the order', 5000);
  await sleep(350);
  await tv.screenshot({ path: join(shots, 'tv-green.png') });
  await until(async () => (await tv.evaluate(() => window.__tv.stats())).phase !== 'recon_hold' && (await phase()) === 'combat_turn', 'the first turn', 12000);
  await sleep(1500);
  await tv.screenshot({ path: join(shots, 'tv-combat.png') });
  ok(!(await tv.evaluate(() => document.querySelector('.recon.on'))), 'the brief is gone in combat');
  const st = await tv.evaluate(() => window.__tv.errors());
  ok(!st.length, `no stage errors ${st.slice(0, 2).join(' | ')}`);
} catch (e) { problems.push(e.stack); }
await browser.close();
srv.stop();
console.log(problems.length ? `${problems.length} problem(s):\n${problems.join('\n')}` : 'recon ok');
process.exit(problems.length ? 1 : 0);
