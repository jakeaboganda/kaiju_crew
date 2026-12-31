#!/usr/bin/env node
// The six roles as players meet them: the lobby cards on both screens, then Wave 1, Turn 1 on every phone,
// where each always-on passive has to show itself and fire. `--crew blade_arm,artillery,thrusters`, `--no-tv`.
import { mkdirSync } from 'node:fs';
import { act, deploy, joinPhone, launch, sleep, startServer, until, view, watch } from './lib/session.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i < 0 ? d : process.argv[i + 1]; };
const crew = arg('--crew', 'aegis,blade_arm,artillery,thrusters,reactor,bridge').split(',');
const OUT = new URL('../../demo/work/roles/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const problems = [];
const ok = (c, what) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) problems.push(what); };
const srv = await startServer({ port: Number(arg('--port', 8859)), flags: ['--turn-ms', '60000', '--climax-ms', '700', '--pick-ms', '3000', '--seed', arg('--seed', '5')] });
const browser = await launch();
try {
  const code = (await (await fetch(`${srv.base}/api/rooms`, { method: 'POST' })).json()).code;
  const names = ['WREN', 'NOVA', 'OTTO', 'JETT', 'VEX', 'ISLA'], phones = [];
  for (const [i, st] of crew.entries()) phones.push(await joinPhone(browser, srv.base, code, names[i], st, problems, i % 2 ? { width: 360, height: 640 } : undefined));
  await sleep(400);
  await phones[0].screenshot({ path: `${OUT}lobby-phone.png` });
  await phones[1].screenshot({ path: `${OUT}lobby-phone-small.png` });
  for (const p of phones) if (await p.$('[data-action=change-station]')) await p.click('[data-action=change-station]');
  await sleep(300);
  const spill = await phones[1].evaluate(() => [...document.querySelectorAll('.station, .station > b, .station > small, .passive')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent.slice(0, 30)));
  ok(!spill.length, `lobby cards hold their text at 360 px ${spill.join(' | ')}`);
  ok(await phones[0].evaluate(() => [...document.querySelectorAll('.station')].every((e) => e.querySelector('img')?.naturalWidth > 0 && e.querySelector('.mech svg') && e.querySelector('.passive'))), 'every card has its portrait, mech badge and passive');
  if (!process.argv.includes('--no-tv')) {
    const tv = await browser.newPage();
    await tv.setViewport({ width: 1920, height: 1080 });
    watch(tv, 'tv', problems);
    await tv.goto(`${srv.base}/tv?room=${code}`);
    await tv.waitForSelector('.roles.on .role', { timeout: 60000 });
    await sleep(9000);
    await tv.screenshot({ path: `${OUT}lobby-tv.jpg`, type: 'jpeg', quality: 88 });
    const cut = await tv.evaluate(() => [...document.querySelectorAll('.role, .role > b, .role .passive, .role small')].filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().bottom > innerHeight).map((e) => e.textContent.slice(0, 30)));
    ok(!cut.length, `TV role cards hold their text ${cut.join(' | ')}`);
    await tv.close();
  }
  await phones[0].evaluate(() => window.__kc.view().shared.briefing_enabled && window.__kc.send({ type: 'set_briefing', enabled: false }));
  await sleep(200);
  // Every toast each phone shows, from the first card on.
  for (const p of phones) await p.evaluate(() => { window.__toasts = []; new MutationObserver(() => { const t = document.querySelector('.toast.perk')?.textContent; if (t && t !== window.__toasts.at(-1)) window.__toasts.push(t); }).observe(document.body, { childList: true, subtree: true, characterData: true }); });
  await deploy(phones, 'gauntlet');
  await until(async () => { const f = await phones[0].evaluate(() => { const f = window.__kc.frame(); return f?.view.shared.phase === 'combat_turn' && !f.timer.holding && !f.timer.teaching && f.timer.scan_ms == null; }); return f; }, 'the first turn', 40000);
  await sleep(300);
  for (const [i, p] of phones.entries()) await p.screenshot({ path: `${OUT}turn1-${crew[i]}.png` });
  // The doubled icon is announced before it is played: on the card, then on the target it is aimed at.
  for (const st of ['aegis', 'blade_arm'].filter((x) => crew.includes(x))) {
    const p = phones[crew.indexOf(st)];
    const card = await p.evaluate(() => { const c = document.querySelector('.card:has(> .x2)'); c?.click(); return !!c; });
    await sleep(120);
    ok(card && !!(await p.$('.bucket.ok > .x2')) && !(await p.$('.bucket.no > .x2')), `${st}: ×2 on the card and on its target`);
    await p.screenshot({ path: `${OUT}x2-${st}.png` });
    await p.evaluate(() => document.querySelector('.card.sel')?.click());
  }
  if (crew.includes('bridge')) {
    const p = phones[crew.indexOf('bridge')];
    ok(!!(await p.$('[data-bar=wild]')) && (await p.$$('.card.perk')).length === 4, 'Bridge: the bar is up and all four cards are marked');
  }
  if (crew.includes('thrusters')) {
    const p = phones[crew.indexOf('thrusters')], v = await view(p);
    const jets = v.hand.filter((c) => c.symbols.includes('thrust')).length, red = v.shared.active_buckets.filter((b) => b.kind === 'danger' && !b.cleared).map((b) => b.id);
    ok(red.length > 0 && v.hand.filter((c) => c.symbols.includes('thrust')).every((c) => red.every((r) => c.targets.includes(r))), `Thrusters: ${jets} jet cards all fit the Red Attack`);
  }
  // Turn 1: everybody plays what they are holding.
  // The jets and the shells need the attack still open; a doubled block can close it before their turn.
  const early = (i) => ['thrusters', 'artillery'].indexOf(crew[i]) + 1 || 3;
  const order = [...phones.entries()].sort((a, b) => early(a[0]) - early(b[0]));
  const room = [];
  for (let k = 0; k < 2; k++) for (const [i, p] of order) {
    if ((await view(p)).shared.phase !== 'combat_turn') break;
    // The icon this station's passive is about, on the kind of target it works on.
    const [icon, on] = { aegis: ['shield', 'danger'], blade_arm: ['strike', 'part'], artillery: ['charge', 'part'], thrusters: ['thrust', 'danger'] }[crew[i]] ?? [];
    // Three passives share one small attack: whoever comes last may find no room left for theirs.
    if (k === 0) room[i] = await p.evaluate((st) => {
      const open = window.__kc.view().shared.active_buckets.filter((b) => !b.cleared), left = (kind, sym) => open.filter((b) => b.kind === kind).flatMap((b) => b.stages.flatMap((x) => x.slots)).filter((x) => !x.filled_by && (x.symbol === sym || !sym)).length;
      return st === 'aegis' ? left('danger', 'shield') >= 2 : st === 'blade_arm' ? left('part', 'strike') >= 2 : st === 'thrusters' ? left('danger') > 0 : st === 'artillery' ? left('part', 'charge') > 0 && left('danger') > 0 : true;
    }, crew[i]);
    const own = icon && (await p.evaluate((icon, on) => {
      const v = window.__kc.view(), c = v.hand.find((x) => x.symbols.includes(icon) && v.shared.active_buckets.some((b) => b.kind === on && x.targets.includes(b.id)));
      if (c) window.__kc.send({ type: 'play_card', card_instance_id: c.instance, target_bucket_id: v.shared.active_buckets.find((b) => b.kind === on && c.targets.includes(b.id)).id });
      return !!c;
    }, icon, on));
    if (!own) await act(p);
    await sleep(160);
    if (k === 0) await p.screenshot({ path: `${OUT}toast-${crew[i]}.png` });
    await sleep(500);
  }
  const WANT = { aegis: '2× GUARDIAN', blade_arm: '2× BREAKER', artillery: 'SIEGE SPLASH', thrusters: 'JET EVADE', reactor: 'AMMO → ', bridge: 'TACTICAL WILD' };
  for (const [i, p] of phones.entries()) {
    const fired = (await p.evaluate(() => window.__toasts)).some((t) => t.includes(WANT[crew[i]]));
    ok(fired || !room[i], `${crew[i]}'s passive ${fired ? 'fired' : room[i] ? 'fired' : 'had no room: teammates took the slots'} on Wave 1, Turn 1`);
  }
  for (const [i, p] of phones.entries()) console.log(`     ${crew[i].padEnd(10)} ${JSON.stringify(await p.evaluate(() => window.__toasts))}`);
} catch (e) { problems.push(e.stack); }
await browser.close();
srv.stop();
console.log(problems.length ? `${problems.length} problem(s):\n${problems.join('\n')}` : 'roles ok');
process.exit(problems.length ? 1 : 0);
