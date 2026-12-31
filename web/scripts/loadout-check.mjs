#!/usr/bin/env node
// ASSEMBLE LOADOUT for real: two phones (one small) and the TV. Eleven true cards, both packs swapping live
// on phone and TV, nothing scrolled or cut off on any page of the READY bar, and no WebGL on the phone.
import { mkdirSync } from 'node:fs';
import { joinPhone, launch, sleep, startServer, tapOn, until, view, watch } from './lib/session.mjs';

const OUT = new URL('../../demo/work/loadout/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const problems = [];
const ok = (c, what) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) problems.push(what); };
const srv = await startServer({ port: 8859, flags: ['--seed', '7'] });
const browser = await launch();
try {
  const tv = await browser.newPage();
  await tv.setViewport({ width: 1600, height: 900 });
  watch(tv, 'tv', problems);
  await tv.goto(`${srv.base}/tv`);
  const code = await until(() => new URL(tv.url()).searchParams.get('room'), 'a room code');
  await until(() => tv.evaluate(() => window.__tv?.stats().ready), 'the TV', 60000);
  const phones = [await joinPhone(browser, srv.base, code, 'NOVA', 'blade_arm', problems), await joinPhone(browser, srv.base, code, 'MAXIMILIAN', 'aegis', problems, { width: 360, height: 640 })];
  const read = (p) => p.evaluate(() => ({
    cards: [...document.querySelectorAll('.tray .mini')].map((e) => e.getAttribute('aria-label')), core: document.querySelectorAll('.tray .mini em').length,
    icons: Object.fromEntries([...document.querySelectorAll('.icons [data-icon]')].map((e) => [e.dataset.icon, +e.textContent])), gl: !!document.querySelector('canvas'),
  }));
  const cut = (p) => p.evaluate(() => {
    const out = [], root = document.querySelector('.lobby.build');
    if (!root) return ['no loadout'];
    if (root.scrollHeight > root.clientHeight + 1 || document.scrollingElement.scrollHeight > innerHeight + 1) out.push(`scrolls ${root.scrollHeight}/${root.clientHeight}`);
    for (const e of root.querySelectorAll('button, b, small, .mini, .mini .symwrap, .pack i, .icons span, h2, h3, .crewbar span')) {
      const r = e.getBoundingClientRect(), q = e.parentElement.getBoundingClientRect();
      if (r.width && (r.bottom > innerHeight + 1 || r.right > innerWidth + 1 || r.left < -1 || r.top < -1)) out.push(`off screen: ${e.className || e.tagName} "${e.textContent.slice(0, 16)}"`);
      else if (r.width && (r.right > q.right + 2 || r.left < q.left - 2)) out.push(`over its box: ${e.className || e.tagName} "${e.textContent.slice(0, 16)}"`);
    }
    // No two rows of the page on top of each other.
    const rows = [...root.querySelectorAll('.loadout > *, .crewbar')].map((e) => e.getBoundingClientRect()).filter((r) => r.height);
    rows.forEach((r, i) => i && r.top < rows[i - 1].bottom - 1 && out.push(`row ${i} overlaps by ${(rows[i - 1].bottom - r.top).toFixed(0)}px`));
    return [...new Set(out)];
  });
  const fit = async (what) => { for (const [i, p] of phones.entries()) { const bad = await cut(p); ok(!bad.length, `${what}, phone ${i + 1}: ${bad.slice(0, 5).join('; ') || 'fits'}`); await p.screenshot({ path: `${OUT}${what.replace(/ /g, '-')}-${i + 1}.png` }); } };
  await sleep(500);
  for (const p of phones) { const r = await read(p); ok(r.cards.length === 11 && r.core === 6 && !r.gl, `eleven cards at once: ${r.cards.join(' | ')}`); }
  await fit('defaults');
  const onTv = (id) => tv.evaluate((id) => Object.fromEntries(['strike', 'shield', 'charge', 'thrust', 'wild'].map((s) => [s, +document.querySelector(`[data-k="${id}${s}"]`)?.textContent])), id);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const [a, b] = phones, before = await read(a);
  ok(same(await onTv(0), before.icons), `the TV counts the same icons ${JSON.stringify(before.icons)}`);
  for (const [kit, module] of [['guard', 'overdrive'], ['guard', 'combo'], ['mobility', 'wildcard']]) {
    const t = Date.now();
    await a.click(`[data-pack=kit-${kit}]`);
    await a.click(`[data-pack=module-${module}]`);
    await until(() => a.evaluate((k, m) => document.querySelector(`[data-pack=kit-${k}].on`) && document.querySelector(`[data-pack=module-${m}].on`), kit, module), 'the packs', 2000);
    const took = Date.now() - t, now = await read(a);
    await until(async () => same(await onTv(0), (await read(a)).icons), 'the TV to count up', 3000).catch(() => null);
    ok(now.cards.length === 11 && same(now.cards.slice(0, 6), before.cards.slice(0, 6)) && same(await onTv(0), now.icons), `${kit} + ${module} in ${took} ms: ${now.cards.slice(6).join(' | ')} → TV ${JSON.stringify(await onTv(0))}`);
  }
  // The numbers roll to their new value: read them once they have stopped.
  await sleep(1200);
  const all = await onTv('all'), sum = [await onTv(0), await onTv(1)];
  ok(Object.keys(all).every((k) => all[k] === sum[0][k] + sum[1][k]), `squad totals ${JSON.stringify(all)}`);
  await tv.screenshot({ path: `${OUT}tv.jpg`, type: 'jpeg', quality: 85 });
  // Back to what both came with: hardly any charge between them.
  await a.click('[data-pack=kit-breaker]'); await a.click('[data-pack=module-overdrive]');
  await sleep(1300);
  ok((await tv.evaluate(() => [...document.querySelectorAll('.squad .low')].map((e) => e.dataset.sym).join())) === 'charge', 'the icon nobody packed is amber');
  await tv.screenshot({ path: `${OUT}tv-low.jpg`, type: 'jpeg', quality: 85 });
  await a.click('[data-action=ready]');
  await sleep(500);
  ok(await a.evaluate(() => [...document.querySelectorAll('.pack')].every((e) => e.disabled)), 'READY locks the packs');
  await a.evaluate(() => window.__kc.send({ type: 'select_loadout_packs', pack_1: 'guard', pack_2: 'combo' }));
  await sleep(300);
  ok((await view(a)).shared.pilots[0].loadout.pack_1 === 'breaker', 'and the server holds them');
  await fit('one ready');
  await a.click('[data-action=ready]');
  await sleep(300);
  ok(await a.evaluate(() => [...document.querySelectorAll('.pack')].every((e) => !e.disabled)), 'UNREADY opens them again');
  await a.click('[data-action=change-station]');
  await a.waitForSelector('.station.on');
  await a.click('[data-action=loadout]');
  await a.waitForSelector('[data-screen=loadout]');
  for (const p of phones) await p.click('[data-action=ready]');
  await a.waitForSelector('[data-action=launch-live]');
  await sleep(300);
  await fit('choose mission');
  await tapOn(a, '[data-action=launch-live]');
  await a.waitForSelector('.launching');
  await fit('countdown');
} catch (e) { problems.push(e.message); console.log('FAIL', e.message); }
await browser.close();
srv.stop();
console.log(problems.length ? `LOADOUT CHECK FAILED (${problems.length})` : 'LOADOUT CHECK PASSED');
process.exit(problems.length ? 1 : 0);
