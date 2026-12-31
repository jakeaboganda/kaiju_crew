#!/usr/bin/env node
// A whole night in the War Room: one TV, two to six phones, real taps on every step and real timers.
//   node scripts/war-check.mjs --crew blade_arm,aegis [--seed 7] [--ignore] (always leave the riskiest breach alone)
import { mkdirSync } from 'node:fs';
import { act, agree, deploy, fireCannon, joinPhone, launch, sleep, startServer, until, view, watch } from './lib/session.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i < 0 ? d : process.argv[i + 1]; };
const crew = arg('--crew', 'blade_arm,aegis').split(','), seed = arg('--seed', '7'), reckless = process.argv.includes('--ignore');
const OUT = new URL(`../../demo/work/war/${crew.length}p-${seed}/`, import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const problems = [];
const ok = (c, what) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) problems.push(what); };
const srv = await startServer({ port: +arg('--port', 8863), flags: ['--seed', seed] });
const browser = await launch();
let n = 0;
try {
  const tv = await browser.newPage();
  await tv.setViewport({ width: 1600, height: 900 });
  watch(tv, 'tv', problems);
  await tv.goto(`${srv.base}/tv`);
  const code = await until(() => new URL(tv.url()).searchParams.get('room'), 'a room code');
  await until(() => tv.evaluate(() => window.__tv?.stats().ready), 'the TV', 60000);
  await tv.mouse.click(400, 500);
  const phones = [];
  for (const [i, st] of crew.entries()) phones.push(await joinPhone(browser, srv.base, code, ['NOVA', 'WREN', 'JETT', 'OTTO', 'VEX', 'ISLA'][i], st, problems, i === 1 ? { width: 360, height: 640 } : undefined));
  const snap = async (name, all = true) => {
    const k = String(n++).padStart(2, '0');
    await tv.screenshot({ path: `${OUT}${k}-tv-${name}.jpg`, type: 'jpeg', quality: 80 });
    if (all) for (const [i, p] of phones.slice(0, 2).entries()) await p.screenshot({ path: `${OUT}${k}-ph${i}-${name}.jpg`, type: 'jpeg', quality: 80 });
  };
  /** Nothing below the fold, nothing cut off. */
  const fits = async (name) => {
    for (const [i, p] of phones.entries()) {
      const bad = await p.evaluate(() => {
        const h = innerHeight, w = innerWidth, out = [];
        for (const e of document.querySelectorAll('.war button, .war p, .war .warhead, .war .warbar, .war .tag, .war b, .war small')) {
          const r = e.getBoundingClientRect();
          if (r.width && (r.bottom > h + 1 || r.right > w + 1 || r.left < -1 || r.top < -1)) out.push(`${e.className || e.tagName} "${e.textContent.slice(0, 20)}" ${Math.round(r.right)}x${Math.round(r.bottom)}`);
        }
        for (const e of document.querySelectorAll('.war .target, .war .offer, .war .relic, .war .carrier, .war .mapact')) if (e.scrollHeight > e.clientHeight + 2 || e.scrollWidth > e.clientWidth + 2) out.push(`spills ${e.className} ${e.scrollWidth}/${e.clientWidth} ${e.scrollHeight}/${e.clientHeight}`);
        if (document.scrollingElement.scrollHeight > h + 1) out.push('page scrolls');
        return out;
      });
      if (bad.length) ok(false, `${name} on phone ${i + 1}: ${bad.slice(0, 4).join('; ')}`);
    }
  };
  await phones[0].evaluate(() => window.__kc.view().shared.briefing_enabled && window.__kc.send({ type: 'set_briefing', enabled: false }));
  await sleep(300);
  await deploy(phones, 'live');
  const steps = new Set(), path = [];
  let battle = '', was = '';
  const end = Date.now() + +arg('--minutes', 14) * 60000;
  for (;;) {
    if (Date.now() > end) { ok(false, 'the night ended in time'); break; }
    const f = await phones[0].evaluate(() => window.__kc.frame()), s = f.view.shared, w = s.war, t = f.timer;
    if (s.phase !== was) { console.log(`     ${s.phase}${w ? ` drop ${w.drop} doom ${w.doom}` : ''}`); was = s.phase; }
    if (s.phase === 'defeat' || s.won) { await sleep(3500); await snap('end'); path.push(s.won ? 'WON' : 'LOST'); break; }
    if (s.phase === 'war_room') {
      const at = `d${w.drop}`;
      if (f.crew.locked_ms > 0 && !w.deployment) { await sleep(1500); await snap(`${at}-aftermath`); await until(async () => !(await phones[0].evaluate(() => { const g = window.__kc.frame(); return g.crew.locked_ms > 0 && !g.view.shared.war.deployment && g.view.shared.phase === 'war_room'; })), 'the aftermath', 9000); continue; }
      if (w.deployment) { path.push(w.deployment.kind); await sleep(700); await snap(`${at}-${w.deployment.kind}`); if (w.deployment.kind !== 'sector' && w.report.some((b) => /base_defense|emergency/.test(b.type))) { await sleep(4600); await snap(`${at}-alarm`); } await until(async () => (await view(phones[0])).shared.phase !== 'war_room', 'the launch', 12000); continue; }
      // Step A, pilot by pilot; the first is on the vote while the others still choose.
      for (const [i, p] of phones.entries()) for (let k = 0; k < 3; k++) {
        const step = await p.evaluate(() => document.querySelector('.war')?.dataset.step);
        if (!step || step === 'vote') break;
        await fits(`${at} ${step}`);
        if (!steps.has(step)) { steps.add(step); await snap(`${at}-${step}`); }
        await p.evaluate(() => document.querySelector('.war [data-offer], .war [data-carrier]').click());
        await until(() => p.evaluate((x) => document.querySelector('.war')?.dataset.step !== x, step), `the step after ${step} on phone ${i + 1}`, 5000);
      }
      const open = w.sectors.filter((x) => x.breach), risk = open.find((x) => x.breach.blackout_risk);
      const goal = (reckless ? open.find((x) => !x.breach.blackout_risk) : risk) ?? open[0];
      ok(open.length <= 3, `${at}: ${open.map((x) => `${x.id}/${x.breach.kaiju_name}${x.breach.strain ? ` ${x.breach.strain}` : ''}${x.breach.blackout_risk ? ' RISK' : ''}`).join(', ')} -> ${goal.id}`);
      await sleep(300);
      await fits(`${at} vote`);
      await snap(`${at}-vote`);
      // A role action, then a split vote, then everybody together.
      const m = await phones[0].evaluate(() => document.querySelector('[data-action=map-action]')?.dataset.state);
      if (m === 'ready') { await phones[0].evaluate(() => document.querySelector('[data-action=map-action]').click()); await sleep(250); }
      await phones[0].evaluate((g) => document.querySelector(`[data-sector=${g}]`).click(), open.find((x) => x !== goal)?.id ?? goal.id);
      await until(async () => (await view(phones[0])).shared.war.pilots[0].vote, 'the vote', 4000);
      await sleep(500);
      await snap(`${at}-voted`);
      // `--tie`: everybody votes, nobody agrees, and command draws.
      if (process.argv.includes('--tie') && w.drop === 1) {
        for (const [i, p] of phones.entries()) await p.evaluate((g) => document.querySelector(`[data-sector=${g}]`).click(), open[i % 2].id);
        await until(async () => (await view(phones[0])).shared.war?.deployment, 'the draw', 50000);
        await sleep(900);
        await snap(`${at}-tie`);
        const d = (await view(phones[0])).shared.war;
        ok(d.tied.length === 2 && d.tied.includes(d.deployment.sector), `a tie of ${d.tied.join(' and ')} went to ${d.deployment.sector}`);
        continue;
      }
      for (const p of phones) { await p.evaluate((g) => document.querySelector(`[data-sector=${g}]`)?.click(), goal.id); await sleep(200); }
      await until(async () => (await view(phones[0])).shared.war?.deployment, 'the deployment', 9000);
      continue;
    }
    if (s.phase === 'battle_intro' && battle !== `i${w.drop}${path.length}`) { battle = `i${w.drop}${path.length}`; await sleep(1200); await snap(`d${w.drop}-intro`, false); }
    if (s.phase === 'chest_cannon') { await sleep(500); await fireCannon(phones.filter((_, i) => !s.pilots[i].downed)); continue; }
    if (s.phase === 'combat_turn' && !t.teaching && !t.holding && !t.snap && t.scan_ms == null) {
      const key = `c${w.drop}-${path.length}-${s.wave_turn}`;
      if (battle !== key) { battle = key; if (s.wave_turn <= 2) { await sleep(500); await snap(`d${w.drop}-turn${s.wave_turn}`); } }
      for (const p of phones) { await act(p); await sleep(250); }
    }
    if (s.phase === 'wave_victory' || s.phase === 'wave_outro') {
      if (await phones[0].$('[data-action=continue]')) { if (battle !== `v${w.drop}`) { battle = `v${w.drop}`; await sleep(600); await snap(`d${w.drop}-victory`); } await agree(phones, 'continue'); await sleep(1100); await tv.screenshot({ path: `${OUT}${String(n++).padStart(2, '0')}-tv-doors.jpg`, type: 'jpeg', quality: 80 }); }
    }
    await sleep(120);
  }
  console.log(`     ${path.join(' -> ')}`);
  console.log(`     map: ${(await tv.evaluate(() => window.__tv.map().told)).join(' | ')}`);
  const st = await tv.evaluate(() => ({ e: window.__tv.errors(), s: window.__tv.stats() }));
  // Damage the server had to write in because no blow was seen to do it.
  const bar = await tv.evaluate(() => window.__tv.bar().log), missed = bar.filter((x, i) => i && x.why === 'settle' && x.life < bar[i - 1].life - 0.004).map((x) => `${bar[bar.indexOf(x) - 1].life}→${x.life}`);
  ok(bar.some((x) => x.why === 'hit') && !missed.length, `the health bar only falls on blows (${bar.filter((x) => x.why === 'hit').length} of them; without one: ${missed.join(', ') || 'none'})`);
  ok(!st.e.length, `no stage errors ${st.e.slice(0, 2).join(' | ')}`);
  console.log(`     ${JSON.stringify(st.s).slice(0, 500)}`);
} catch (e) { problems.push(e.stack); }
await browser.close();
srv.stop();
console.log(problems.length ? `${problems.length} problem(s):\n${problems.join('\n')}` : 'war ok');
process.exit(problems.length ? 1 : 0);
