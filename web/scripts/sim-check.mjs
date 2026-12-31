#!/usr/bin/env node
// The training sim for real: one /tv, two phones, the server's own timers (about 90 s, as long as the drill takes).
import { mkdirSync } from 'node:fs';
import { act, agree, deploy, fireCannon, joinPhone, launch, sleep, startServer, tapOn, until, view, watch } from './lib/session.mjs';
import { doorsHome, judgeTv, watchTv } from './lib/sample.mjs';

const OUT = new URL('../../demo/work/sim/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const problems = [];
const ok = (c, what) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) problems.push(what); };
const srv = await startServer({ port: 8855, flags: ['--seed', '7'] });
const browser = await launch();
const t0 = Date.now();
try {
  const tv = await browser.newPage();
  await tv.setViewport({ width: 1600, height: 900 });
  watch(tv, 'tv', problems);
  await tv.goto(`${srv.base}/tv`);
  const code = await until(() => new URL(tv.url()).searchParams.get('room'), 'a room code');
  await until(() => tv.evaluate(() => window.__tv?.stats().ready), 'the TV', 60000);
  await tv.mouse.click(300, 400);
  await watchTv(tv);
  const shot = (n) => tv.screenshot({ path: `${OUT}${n}.jpg`, type: 'jpeg', quality: 80 });
  const a = await joinPhone(browser, srv.base, code, 'NOVA', 'blade_arm', problems);
  const b = await joinPhone(browser, srv.base, code, 'JETT', 'aegis', problems);
  const both = [a, b];
  await sleep(600);
  await shot('0-lobby');
  await agree(both, 'ready', async () => { await sleep(500); await shot('0-lobby-one-ready'); });
  await until(() => tapOn(a, '[data-action=launch-sim]'), 'RUN TRAINING SIM', 5000);
  await sleep(900);
  await shot('0-lobby-count');
  await until(async () => (await view(a)).shared.phase !== 'lobby', 'the launch', 8000);
  const began = Date.now(), steps = {}, locks = new Set();
  let hit = false, slow = 0;
  for (const end = Date.now() + 200000; Date.now() < end; await sleep(140)) {
    const v = await view(a), s = v.shared;
    if (s.phase === 'wave_victory') break;
    const f = await a.evaluate(() => ({ t: window.__kc.frame().timer, lock: document.querySelector('.eyesup')?.textContent ?? '', cover: (() => { const e = document.querySelector('.eyesup'); if (!e) return null; const r = e.getBoundingClientRect(); return r.width >= innerWidth && r.height >= innerHeight - 6; })() }));
    if (f.lock && !locks.has(f.lock)) { locks.add(f.lock); ok(f.cover, `full-screen lock: ${f.lock}`); await a.screenshot({ path: `${OUT}lock-${locks.size}.png` }); }
    if (!hit && (await tv.evaluate(() => document.body.textContent.includes('SIMULATED HIT')))) { hit = true; await sleep(250); await shot('3-simulated-hit'); }
    if (s.phase === 'chest_cannon') { await sleep(2600); await shot('4-cannon'); await fireCannon(both); continue; }
    if (s.phase === 'turn_climax' && slow++ % 9 === 5) await shot(`climax-${s.sim_step}-${slow}`);
    if (s.phase !== 'combat_turn' || f.lock || f.t.scan_ms > 0) continue;
    if (!steps[s.sim_step]) { steps[s.sim_step] = Date.now(); await sleep(300); await shot(`${s.sim_step}-step`); await a.screenshot({ path: `${OUT}phone-${s.sim_step}.png` }); }
    if (s.sim_step === 3 && !hit) continue; // let the first practice turn run out
    for (const p of both) { await act(p); await sleep(350); }
  }
  ok(hit && (await view(a)).shared.pilots.every((x) => x.plates === 3), 'a missed attack reads SIMULATED HIT and costs nothing');
  ok([...locks].some((l) => l.startsWith('ALL CLEAR')), 'a cleared step without a clock says ALL CLEAR');
  ok(!!(steps[1] && steps[2] && steps[3]), `drill steps ${Object.keys(steps)}`);
  await until(() => tv.evaluate(() => window.__tv.swoop().on), 'the victory shot', 9000);
  for (let i = 0; i < 4; i++) { await sleep(1300); await shot(`5-victory-${i}`); }
  await agree(both, 'continue', async () => { await sleep(1500); ok((await view(a)).shared.phase === 'wave_victory', 'one RETURN TO LOBBY moves nobody'); });
  await until(async () => (await view(a)).shared.phase === 'lobby', 'the lobby', 5000);
  console.log(`sim took ${((Date.now() - began) / 1000).toFixed(0)} s including the missed turn`);
  await sleep(1500);
  await shot('6-lobby');
  await doorsHome(tv, ok);
  ok(!(await view(a)).shared.briefing_enabled, 'briefing switched off');
  await agree(both, 'ready');
  await a.waitForSelector('[data-action=launch-live]');
  await sleep(200);
  await a.screenshot({ path: `${OUT}phone-lobby-after.png` });
  ok(await a.evaluate(() => document.querySelector('[data-action=launch-live]').classList.contains('go') && !document.querySelector('[data-action=launch-sim]').classList.contains('go')), 'DEPLOY LIVE is the highlighted choice');
  await tapOn(a, '[data-action=launch-live]');
  for (const p of [a, b]) { await p.waitForSelector('.war[data-step=vote] [data-sector]', { timeout: 20000 }); await p.evaluate(() => document.querySelector('[data-sector]').click()); }
  await until(async () => { const s = await tv.evaluate(() => ({ ...window.__tv.stats(), glow: window.__tv.glow() })); return s.kaiju === 'razormaw_scout' && s.layout === 'battle' && !s.deploying && s; }, 'live wave 1', 30000);
  await sleep(800);
  await shot('7-live');
  const g = await tv.evaluate(() => window.__tv.glow());
  ok(g.holo === 0 && !g.sim, 'the live Kaiju is solid again');
  const w = await judgeTv(tv, ok, { waves: 1 });
  ok(w.holo > 100, 'the drill Kaiju was a hologram');
  const said = w.voice.map((l) => l.id);
  for (const n of [1, 2, 3, 4]) ok(said.includes(`sim_step_${n}`), `Commander: sim_step_${n}`);
  ok(!w.voice.some((l) => l.cut && l.id.startsWith('sim_')), 'no drill line cut short');
  console.log('said:', said.join(' '));
} catch (e) { problems.push(e.message); }
await browser.close();
srv.stop();
console.log(problems.length ? `PROBLEMS\n${[...new Set(problems)].join('\n')}` : `sim check passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
process.exit(problems.length ? 1 : 0);
