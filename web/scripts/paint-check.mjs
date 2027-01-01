#!/usr/bin/env node
// The paint shop and the vote's verdict, for real: two phones (one small) and the TV. A tap on a swatch
// repaints helmet, mech and phone; the coat follows into the War Room and the fight; no phone uses WebGL.
import { mkdirSync } from 'node:fs';
import { agree, joinPhone, launch, sleep, startServer, tapOn, until, view, watch } from './lib/session.mjs';

const OUT = new URL('../../demo/work/paint/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const problems = [];
const ok = (c, what) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) problems.push(what); };
const COATS = ['crimson', 'naval_blue', 'tactical_rose', 'industrial_gold', 'tactical_teal', 'arctic_white', 'stealth_obsidian', 'default'];
const srv = await startServer({ port: 8858, flags: ['--seed', '7'] });
const browser = await launch();
try {
  const tv = await browser.newPage();
  await tv.setViewport({ width: 1600, height: 900 });
  watch(tv, 'tv', problems);
  await tv.goto(`${srv.base}/tv`);
  const code = await until(() => new URL(tv.url()).searchParams.get('room'), 'a room code');
  await until(() => tv.evaluate(() => window.__tv?.stats().ready), 'the TV', 60000);
  const a = await joinPhone(browser, srv.base, code, 'NOVA', 'blade_arm', problems), b = await joinPhone(browser, srv.base, code, 'JETT', 'bridge', problems, { width: 360, height: 640 });
  const phones = [a, b];
  const snap = async (name) => {
    await tv.screenshot({ path: `${OUT}tv-${name}.jpg`, type: 'jpeg', quality: 88 });
    for (const [i, p] of phones.entries()) await p.screenshot({ path: `${OUT}ph${i}-${name}.jpg`, type: 'jpeg', quality: 88 });
  };
  const coats = () => tv.evaluate(() => ({ mech: Object.fromEntries(window.__tv.squad().mechs.map((m) => [m.station, m.coat])), head: Object.fromEntries(window.__tv.rack().busts.map((b) => [b.station, b.coat])) }));
  const faces = (p) => p.evaluate(() => ({ gl: !!document.querySelector('canvas'), list: [...document.querySelectorAll('.pface')].map((f) => { const i = f.querySelector('img'); return { id: f.dataset.livery, src: i?.src.split('/').pop() ?? 'DRAWN', ok: !!i?.complete && i.naturalWidth === 256 }; }) }));
  const pictures = async (what) => {
    for (const [i, p] of phones.entries()) {
      await until(async () => (await faces(p)).list.every((f) => f.ok), 'the pictures', 4000).catch(() => null);
      const f = await faces(p);
      ok(!f.gl && f.list.length > 0 && f.list.every((x) => x.ok && x.src.endsWith(`_${x.id}.webp`)), `${what}, phone ${i + 1}: ${f.list.map((x) => x.src).join(', ') || 'NO FACE'}${f.gl ? ' WEBGL' : ''}`);
    }
  };
  await until(() => tv.evaluate(() => window.__tv.squad().mechs.every((m) => m.ready) && window.__tv.rack().busts.every((x) => x.shown)), 'helmets and mechs', 30000);
  await sleep(600);
  await snap('standard');
  for (const id of COATS) {
    const t = Date.now();
    await a.tap(`[data-livery=${id}][role=radio]`);
    await until(async () => { const c = await coats(); return c.mech.blade_arm === id && c.head.blade_arm === id; }, `${id} on the TV`, 3000).catch(() => null);
    const took = Date.now() - t, c = await coats();
    ok(c.mech.blade_arm === id && c.head.blade_arm === id && c.mech.bridge === 'default', `${id}: helmet and mech on the TV in ${took} ms`);
  }
  await a.tap('[data-livery=tactical_rose][role=radio]');
  await b.tap('[data-livery=stealth_obsidian][role=radio]');
  await sleep(350);
  await tv.screenshot({ path: `${OUT}tv-spraying.jpg`, type: 'jpeg', quality: 88 });
  await sleep(1200);
  await pictures('loadout');
  await tapOn(b, '[data-action=change-station]');
  await sleep(500);
  await b.screenshot({ path: `${OUT}ph1-stations.jpg`, type: 'jpeg', quality: 88 });
  await tapOn(b, '[data-action=loadout]');
  await until(() => b.$('[data-screen=loadout]'), 'the loadout again', 4000);
  await snap('painted');
  for (const [i, p] of phones.entries()) {
    const bad = await p.evaluate(() => { const r = document.querySelector('.lobby.build'), s = [...document.querySelectorAll('.paint .coats button')].map((e) => e.getBoundingClientRect()); return { scroll: r.scrollHeight - r.clientHeight, page: document.scrollingElement.scrollHeight - innerHeight, rows: new Set(s.map((q) => Math.round(q.top))).size, n: s.length, tap: Math.min(...s.map((q) => Math.min(q.width, q.height))), out: s.some((q) => q.right > innerWidth || q.left < 0), on: document.querySelectorAll('.paint button.on').length }; });
    ok(bad.scroll <= 1 && bad.page <= 1 && bad.rows === 1 && bad.n === 8 && !bad.out && bad.on === 1, `phone ${i + 1}: eight swatches in one row, nothing scrolls ${JSON.stringify(bad)}`);
  }
  await a.evaluate(() => window.__kc.view().shared.briefing_enabled && window.__kc.send({ type: 'set_briefing', enabled: false }));
  await agree(phones, 'ready');
  await until(() => tapOn(a, '[data-action=launch-live]'), 'launch', 6000);
  await until(async () => (await view(a)).shared.phase === 'war_room', 'the War Room', 15000);
  await until(async () => (await a.evaluate(() => window.__kc.frame().crew.locked_ms)) === 0, 'the map to be told', 30000).catch(() => null);
  for (const p of phones) for (let k = 0; k < 3; k++) {
    const step = await p.evaluate(() => document.querySelector('.war')?.dataset.step);
    if (!step || step === 'vote') break;
    await p.evaluate(() => document.querySelector('.war [data-offer], .war [data-carrier]').click());
    await until(() => p.evaluate((x) => document.querySelector('.war')?.dataset.step !== x, step), 'the next step', 5000);
  }
  const goal = (await view(a)).shared.war.sectors.find((s) => s.breach).id;
  await a.evaluate((g) => document.querySelector(`[data-sector=${g}]`).click(), goal);
  await sleep(500);
  await pictures('War Room');
  await snap('vote');
  // The clock of the verdict, as the two screens show it.
  const spy = (p, sel) => p.evaluate((sel) => { window.__seen = { on: 0, off: 0 }; const f = () => { const v = document.querySelector(sel), s = window.__seen, up = !!v && getComputedStyle(v).visibility !== 'hidden' && +getComputedStyle(v).opacity > 0.4; if (up && !s.on) s.on = performance.now(); if (!up && s.on && !s.off) s.off = performance.now(); requestAnimationFrame(f); }; f(); }, sel);
  await spy(tv, '.wverdict.on');
  await spy(a, '[data-verdict]');
  await b.evaluate((g) => document.querySelector(`[data-sector=${g}]`).click(), goal);
  await until(() => a.evaluate(() => !!document.querySelector('[data-verdict]')), 'the verdict', 9000);
  await sleep(1100);
  await snap('verdict');
  const words = [await tv.evaluate(() => document.querySelector('.wverdict').innerText.replace(/\s+/g, ' ')), await a.evaluate(() => document.querySelector('[data-verdict]').innerText.replace(/\s+/g, ' '))];
  ok(words.every((w) => /UNANIMOUS/.test(w)), `the same verdict twice: "${words.join('" / "')}"`);
  await until(async () => (await view(a)).shared.phase !== 'war_room', 'the drop', 9000);
  await sleep(700);
  const held = [];
  for (const p of [tv, a]) held.push(await p.evaluate(() => ((window.__seen.off || performance.now()) - window.__seen.on) / 1000));
  ok(held.every((h) => h > 1.9 && h < 3.6), `it stands for ${held.map((h) => h.toFixed(2)).join(' s on the TV, ')} s on the phone`);
  await until(async () => (await view(a)).shared.phase === 'combat_turn', 'the fight', 40000);
  await until(() => tv.evaluate(() => !window.__tv.stats().busy && !window.__tv.stats().deploying), 'the mechs to land', 20000).catch(() => null);
  await sleep(1500);
  await pictures('combat');
  await snap('combat');
  const c = (await coats()).mech;
  ok(c.blade_arm === 'tactical_rose' && c.bridge === 'stealth_obsidian', `in the fight: ${JSON.stringify(c)}`);
  const errors = await tv.evaluate(() => window.__tv.errors());
  ok(!errors.length, `no stage errors ${errors.slice(0, 2).join(' | ')}`);
} catch (e) { problems.push(e.stack); }
await browser.close();
srv.stop();
console.log(problems.length ? `${problems.length} problem(s):\n${problems.join('\n')}` : 'paint ok');
process.exit(problems.length ? 1 : 0);
