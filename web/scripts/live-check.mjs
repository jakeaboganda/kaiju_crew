#!/usr/bin/env node
// A real battle, real timers: one TV and a phone per station. Plays until `--turns` climaxes are over and
// judges what each one told: a cut-in and a stamp for everything that matters, in story order, in time.
//   node scripts/live-check.mjs --crew blade_arm,artillery,thrusters [--turns 6] [--sim] [--seed 7]
import { mkdirSync } from 'node:fs';
import { act, agree, deploy, fireCannon, joinPhone, launch, sleep, startServer, until, view, watch } from './lib/session.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i < 0 ? d : process.argv[i + 1]; };
const crew = arg('--crew', 'aegis,blade_arm,artillery,thrusters').split(','), turns = +arg('--turns', 6), sim = process.argv.includes('--sim');
const tag = `${crew.length}p${crew.includes('aegis') ? '' : '-no-aegis'}${sim ? '-sim' : ''}`;
const OUT = new URL(`../../demo/work/live/${tag}/`, import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const problems = [];
const ok = (c, what) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) problems.push(what); };
const srv = await startServer({ port: +arg('--port', 8861), flags: ['--seed', arg('--seed', '7')] });
const browser = await launch();
try {
  const tv = await browser.newPage();
  await tv.setViewport({ width: 1600, height: 900 });
  watch(tv, 'tv', problems);
  await tv.goto(`${srv.base}/tv`);
  const code = await until(() => new URL(tv.url()).searchParams.get('room'), 'a room code');
  await until(() => tv.evaluate(() => window.__tv?.stats().ready), 'the TV', 60000);
  const phones = [];
  for (const [i, st] of crew.entries()) phones.push(await joinPhone(browser, srv.base, code, ['NOVA', 'WREN', 'JETT', 'OTTO', 'VEX', 'ISLA'][i], st, problems));
  for (const p of phones) await p.evaluate(() => {
    window.__toasts = [];
    new MutationObserver(() => { const t = document.querySelector('.toast.perk')?.textContent, at = window.__kc.view()?.shared.total_turns; if (t && t !== window.__toasts.at(-1)?.t) window.__toasts.push({ t, at }); }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  // Everything the server says about each turn, and any headline that does not fit.
  await tv.evaluate(() => {
    window.__clip = {};
    window.__both = 0;
    const watch = () => { requestAnimationFrame(watch); if (document.querySelector('.cutin.on') && document.querySelector('.outcome.on, .sidestrip.on')) window.__both++; };
    watch();
    setInterval(() => { for (const e of document.querySelectorAll('.outcome.on b, .cutin.on .words b, .cutin.on .words small, .sidestrip.on b')) { const r = e.getBoundingClientRect(); let still = true; for (let p = e; p; p = p.parentElement) if (p.getAnimations().some((a) => a.playState === 'running')) still = false; if (r.width && still && (r.left < 0 || r.right > innerWidth || r.bottom > innerHeight || r.top < 0)) window.__clip[e.textContent] = [r.left | 0, r.right | 0]; } }, 90);
  });
  if (!sim) await phones[0].evaluate(() => window.__kc.view().shared.briefing_enabled && window.__kc.send({ type: 'set_briefing', enabled: false }));
  await sleep(300);
  await deploy(phones, sim ? 'sim' : 'gauntlet');
  let shots = 0, was = 0, seen = 0, busy = false;
  const story = [];
  const camera = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const n = await tv.evaluate(() => window.__tv.told().log.length);
      if (n > was && shots < 26) { was = n; await sleep(260); await tv.screenshot({ path: `${OUT}${String(shots++).padStart(2, '0')}.jpg`, type: 'jpeg', quality: 70 }); }
    } catch { /* the page is closing */ }
    busy = false;
  }, 60);
  const end = Date.now() + 240000;
  while (Date.now() < end) {
    const f = await phones[0].evaluate(() => window.__kc.frame()), s = f.view.shared, t = f.timer;
    const told = await tv.evaluate(() => window.__tv.told());
    if (told.climaxMs.length > seen) {
      const log = told.log.slice(story.reduce((n, x) => n + x.log.length, 0));
      story.push({ log, ms: told.climaxMs[seen++] });
      console.log(`     climax ${seen}: ${(story.at(-1).ms / 1000).toFixed(1)} s  ${log.map((x) => (x.kind === 'outcome' ? `=> ${x.text}` : `[${x.kind} ${x.who.join('+')}${x.text ? ` "${x.text}"` : ''}]`)).join(' ')}`);
    }
    if (seen >= turns || ['wave_victory', 'defeat'].includes(s.phase)) break;
    if (s.phase === 'chest_cannon') { await sleep(500); await fireCannon(phones.filter((_, i) => !s.pilots[i].downed)); continue; }
    if (s.phase === 'combat_turn' && !t.teaching && !t.holding && !t.snap && t.scan_ms == null) for (const p of phones) { await act(p); await sleep(250); }
    await sleep(120);
  }
  clearInterval(camera);
  await sleep(300);
  const quiet = story.filter((x) => x.log.length);
  ok(quiet.length >= Math.min(2, turns), `${seen} climaxes played`);
  const longest = Math.max(...quiet.map((x) => x.ms));
  ok(longest <= 11000, `the longest climax took ${(longest / 1000).toFixed(1)} s`);
  // Story order: what was stopped, what the squad did, what got through.
  const chapter = (x) => (/HIT —|HIT!|DOWN!/.test(x) ? 3 : /BLOCKED|EVADED|COUNTER|INTERRUPTED/.test(x) ? 1 : 2);
  ok(quiet.every(({ log }) => log.filter((x) => x.kind === 'outcome').map((x) => chapter(x.text)).every((c, i, l) => !i || l[i - 1] <= c)), 'defense, then assault, then retaliation');
  const clip = await tv.evaluate(() => window.__clip);
  ok(!Object.keys(clip).length, `no headline leaves the screen ${JSON.stringify(clip)}`);
  const both = await tv.evaluate(() => window.__both);
  ok(both === 0, `a cut-in never shares the screen with the last stamp (${both} frames)`);
  ok(quiet.some(({ log }) => log.some((x) => x.kind === 'solo' || x.kind === 'tag')), 'pilots got their cut-ins');
  for (const [i, p] of phones.entries()) { const l = await p.evaluate(() => window.__toasts); ok(l.length > 0, `${crew[i]}: ${l.length} passive notes, first in turn ${l[0]?.at}: ${[...new Set(l.map((x) => x.t))].slice(0, 5).join(' | ')}`); }
  const st = await tv.evaluate(() => ({ e: window.__tv.errors(), red: window.__tv.view()?.wave_index }));
  ok(!st.e.length, `no stage errors ${st.e.slice(0, 2).join(' | ')}`);
} catch (e) { problems.push(e.stack); }
await browser.close();
srv.stop();
console.log(problems.length ? `${problems.length} problem(s):\n${problems.join('\n')}` : 'live ok');
process.exit(problems.length ? 1 : 0);
