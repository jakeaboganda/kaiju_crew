#!/usr/bin/env node
// The Kaiju's health bar for real: one /tv and two phones play turns of the first wave. While cards go down
// the bar and the part percentages may not move; in the climax they fall only on blows; afterwards the
// bar is the server's. A second display opened half way through a turn has to show the same.
import { mkdirSync } from 'node:fs';
import { act, deploy, joinPhone, launch, sleep, startServer, until, view, watch } from './lib/session.mjs';

const OUT = new URL('../../demo/work/bar/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const problems = [], TURNS = 3;
const ok = (c, what) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) problems.push(what); };
const srv = await startServer({ port: 8857, flags: ['--seed', '7'] });
const browser = await launch();
const openTv = async (url) => {
  const tv = await browser.newPage();
  await tv.setViewport({ width: 1600, height: 900 });
  watch(tv, 'tv', problems);
  await tv.goto(url);
  await until(() => new URL(tv.url()).searchParams.get('room'), 'a room code');
  await sleep(300);
  await until(() => tv.evaluate(() => window.__tv?.stats().ready), 'the TV', 60000);
  return tv;
};
/** Health by the server's own count, as the bar adds it up. */
const life = (v, field) => {
  const k = v.kaiju, left = (b) => (b ? 1 - b[field] / b.total : 1);
  let sum = 2 * (k.dead ? 0 : k.core_exposed ? left(v.active_buckets.find((b) => b.kind === 'core')) : 1), n = 2;
  for (const p of k.parts) if (p.active || p.broken) (n++, (sum += k.dead || p.broken ? 0 : left(v.active_buckets.find((b) => b.kind === 'part' && b.part === p.index))));
  return sum / n;
};
try {
  const tv = await openTv(`${srv.base}/tv`);
  const code = await until(() => new URL(tv.url()).searchParams.get('room'), 'a room code');
  await tv.mouse.click(300, 400);
  await sleep(300);
  const heard = () => tv.evaluate(() => window.__tv.heard());
  ok(!Object.keys(await heard()).some((k) => /pilotJoin|servo|seatLock/.test(k)), 'an empty lobby makes no sound of its own accord');
  const phones = [await joinPhone(browser, srv.base, code, 'NOVA', 'blade_arm', problems), await joinPhone(browser, srv.base, code, 'JETT', 'artillery', problems)];
  await tv.bringToFront();
  // Every frame: what is on the glass.
  await tv.evaluate(() => {
    window.__bar = [];
    const width = (e) => +(e.style.transform.match(/scaleX\(([\d.]+)/)?.[1] ?? 1);
    const tick = () => {
      const g = document.querySelector('.gauge'), s = window.__tv.stats();
      if (g?.dataset.key) {
        const sum = (sel) => [...g.children].reduce((a, i) => a + width(i.querySelector(sel)), 0) / g.children.length;
        window.__bar.push({ t: performance.now(), server: s.serverPhase, phase: s.phase, scale: s.world, tall: g.getBoundingClientRect().height, health: sum('u'), trail: sum('s'), flash: g.classList.contains('bitten') && g.getBoundingClientRect().height > 10, badges: document.querySelector('.badges')?.textContent ?? '', deploying: s.deploying });
      }
      requestAnimationFrame(tick);
    };
    tick();
  });
  await sleep(700);
  const joined = await heard();
  ok(joined.pilotJoin && joined.servo && !joined.seatLock && !joined.vent, `joining chimes and the station clicks, without steam (${Object.keys(joined).join(', ')})`);
  if (await phones[0].$('[data-action=change-station]')) await phones[0].click('[data-action=change-station]');
  await phones[0].click('[data-station=reactor]').catch(() => undefined);
  await sleep(700);
  ok((await heard()).servo > joined.servo, 'changing station clicks again');
  if (await phones[0].$('[data-action=change-station]')) await phones[0].click('[data-action=change-station]');
  await phones[0].click('[data-station=blade_arm]');
  await sleep(500);
  ok((await tv.evaluate(() => window.__tv.look().scene)) === 'lobby', 'the lobby plays its own bed');
  await tv.screenshot({ path: `${OUT}lobby.jpg`, type: 'jpeg', quality: 80 });
  await phones[0].evaluate(() => window.__kc.send({ type: 'set_briefing', enabled: false }));
  await sleep(300);
  await deploy(phones, 'gauntlet');
  await sleep(600);
  const left = await heard();
  ok(left.seatLock && left.ignition, 'READY latches, and the launch lights the reactors');
  for (let turn = 1; turn <= TURNS; turn++) {
    await until(async () => { const s = await tv.evaluate(() => window.__tv.stats()); return s.serverPhase === 'combat_turn' && s.phase === 'combat_turn' && !s.deploying && !s.holding; }, `turn ${turn}`, 90000);
    await sleep(500);
    const start = (await view(phones[0])).shared, mark = await tv.evaluate(() => window.__bar.length), marks = await tv.evaluate(() => window.__tv.bar().log.length);
    if (start.phase !== 'combat_turn') break;
    let seen = 0, other = null, first = null;
    for (const end = Date.now() + 40000; Date.now() < end; ) {
      const s = (await view(phones[0])).shared;
      if (s.phase !== 'combat_turn' || s.wave_turn !== start.wave_turn) break;
      const filled = s.active_buckets.filter((b) => b.kind === 'part' || b.kind === 'core').reduce((a, b) => a + b.filled - b.start_filled, 0);
      if (filled > seen) {
        seen = filled;
        await tv.screenshot({ path: `${OUT}t${turn}-cards-${filled}.jpg`, type: 'jpeg', quality: 85 });
        if (turn === 2 && !other) {
          other = await openTv(tv.url());
          first = await until(() => other.evaluate(() => { const b = window.__tv.bar(); return window.__tv.view()?.kaiju ? b.life : null; }), 'the second display');
          const now = (await view(phones[0])).shared;
          if (now.phase === 'combat_turn') ok(Math.abs(first - life(now, 'start_filled')) < 0.005, `a display opened mid-turn shows the health the turn began with (${first.toFixed(3)})`);
          await other.close();
          await tv.bringToFront();
        }
      }
      for (const p of phones) await act(p);
      await sleep(350);
    }
    await until(() => tv.evaluate(() => window.__tv.stats().phase !== 'combat_turn' || window.__tv.stats().serverPhase !== 'combat_turn'), 'the climax', 15000);
    // Photograph the first blow and the trail behind it.
    await until(() => tv.evaluate((n) => window.__tv.bar().log.slice(n).some((x) => x.why === 'hit'), marks), 'a blow', 25000).catch(() => null);
    await tv.screenshot({ path: `${OUT}t${turn}-blow.jpg`, type: 'jpeg', quality: 85 });
    const next = await until(async () => { const s = (await view(phones[0])).shared; return s.phase !== 'turn_climax' && !(s.phase === 'combat_turn' && s.wave_turn === start.wave_turn) && s; }, 'the end of the climax', 40000);
    await sleep(900);
    const { rows, log, now } = await tv.evaluate((n, m) => ({ rows: window.__bar.slice(n), log: window.__tv.bar().log.slice(m), now: window.__tv.bar().life }), mark, marks);
    const playing = rows.filter((r) => r.server === 'combat_turn' && r.phase === 'combat_turn' && r.t < (log[0]?.at ?? Infinity) - 1);
    const lives = new Set(playing.map((r) => r.health.toFixed(3))), badges = new Set(playing.map((r) => r.badges));
    ok(seen > 0 && lives.size === 1 && badges.size === 1, `turn ${turn}: ${seen} icons played, bar still at ${[...lives].join(' / ')}, badges "${[...badges].join('" / "')}" over ${playing.length} frames`);
    const hits = log.filter((x) => x.why === 'hit'), settled = log.filter((x) => x.why === 'settle');
    ok(hits.length > 0, `turn ${turn}: ${hits.length} blows took ${hits.map((x) => x.life.toFixed(3)).join(' → ')}`);
    ok(hits.every((x, i) => !i || x.life <= hits[i - 1].life), `turn ${turn}: never back up between blows`);
    // The last word may only correct a rounding, not do the work of the blows.
    const lastHit = hits.at(-1)?.life ?? 0, jump = settled.filter((x) => x.at >= (hits[0]?.at ?? 0)).map((x) => Math.abs(x.life - lastHit));
    ok(!jump.length || Math.min(...jump) < 0.02, `turn ${turn}: the blows account for the damage (server's correction ${jump.map((x) => x.toFixed(3)).join(', ') || 'none'})`);
    const early = rows.filter((r) => r.health < playing[0]?.health - 0.002 && r.t < (hits[0]?.at ?? 0) - 40);
    ok(!early.length, `turn ${turn}: nothing falls before the first contact`);
    ok(rows.filter((r) => r.server === 'turn_climax').every((r) => r.tall > 10), `turn ${turn}: the gauge stays up through the climax`);
    // Each blow: frozen or slowed on that frame, flash, then a trail that drains.
    const at = (t, a, b) => rows.filter((r) => r.t >= t + a && r.t <= t + b);
    ok(hits.every((x) => at(x.at, -5, 90).some((r) => r.flash)), `turn ${turn}: a flash on every blow`);
    const last = hits.at(-1)?.at ?? 0, behind = at(last, 0, 130), gone = at(last, 700, 1200);
    ok(behind.some((r) => r.trail > r.health + 0.005) && (!gone.length || gone.every((r) => r.trail - r.health < 0.003)), `turn ${turn}: a trail that is gone 0.7 s later`);
    ok(hits.every((x) => at(x.at, -60, 140).some((r) => r.scale === 0)), `turn ${turn}: every blow on its hit-stop (slowest clock around each: ${hits.map((x) => Math.min(...at(x.at, -60, 140).map((r) => r.scale)).toFixed(2)).join(' ')})`);
    if (next.phase === 'combat_turn') ok(Math.abs(now - life(next, 'start_filled')) < 0.005, `turn ${turn}: ends on the server's health (${now.toFixed(3)} of ${life(next, 'start_filled').toFixed(3)})`);
    else break;
  }
} catch (e) {
  problems.push(e.message);
  console.log(`FAIL ${e.message}`);
} finally {
  await browser.close();
  srv.stop();
}
console.log(problems.length ? `BAR CHECK FAILED (${problems.length})` : 'BAR CHECK PASSED');
process.exit(problems.length ? 1 : 0);
