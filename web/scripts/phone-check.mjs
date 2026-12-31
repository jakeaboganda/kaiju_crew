#!/usr/bin/env node
// Two real phone pages against the staged server: lobby, every way to play a card, the Special, the
// Chest Cannon, reload, draft and vote. No TV, so it takes seconds. Shots go to demo/work/phone/.
import { mkdirSync } from 'node:fs';
import { act, agree, deploy, fireCannon, tapOn, joinPhone, launch, sleep, startServer, until, view } from './lib/session.mjs';

const OUT = new URL('../../demo/work/phone/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const problems = [];
const ok = (c, what) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) problems.push(what); };
const srv = await startServer({ port: 8851, flags: ['--turn-ms', '6000', '--climax-ms', '500', '--pick-ms', '6000', '--briefing-ms', '2500', '--seed', '7'] });
const browser = await launch();
try {
  const room = (await (await fetch(`${srv.base}/api/rooms`, { method: 'POST' })).json());
  const code = room.code ?? room.room;
  const a = await joinPhone(browser, srv.base, code, 'NOVA', 'blade_arm', problems);
  const b = await joinPhone(browser, srv.base, code, 'JETT', 'aegis', problems, { width: 360, height: 640 });
  const shot = (p, n) => p.screenshot({ path: `${OUT}${n}.png` });
  await shot(a, '1-lobby');
  await shot(b, '1-lobby-small');
  const screen = (p) => p.evaluate(() => document.querySelector('[data-screen]').dataset.screen);
  ok(await a.evaluate(() => [...document.querySelectorAll('[data-station]')].every((e) => e.querySelectorAll('.deckicons svg').length === 2)), 'every station card shows its two deck icons');
  const both = [a, b];
  const phase = async () => (await view(a)).shared.phase;
  // One READY moves nobody, and taking it back stops the count.
  await a.click('[data-action=ready]');
  await sleep(4000);
  ok((await phase()) === 'lobby' && !(await a.$('[data-action=launch-live]')), 'one READY out of two launches nothing');
  await shot(a, '1-lobby-ready');
  await b.click('[data-action=ready]');
  await a.waitForSelector('[data-action=launch-sim]');
  await sleep(200);
  await shot(a, '1-lobby-mission');
  await a.click('[data-action=launch-sim]');
  await sleep(1200);
  await shot(b, '1-lobby-count');
  await b.click('[data-action=unready]');
  await sleep(3500);
  ok((await phase()) === 'lobby', 'one UNREADY cancels the 3-2-1');

  // The drill: four steps, no way to lose, and everybody agrees to leave.
  await deploy([b], 'sim');
  ok((await view(a)).shared.mode === 'training_sim', 'the training sim runs');
  const steps = new Set(), locks = new Set();
  let missed = false;
  for (const end = Date.now() + 90000; Date.now() < end && (await phase()) !== 'wave_victory'; await sleep(60)) {
    const v = await view(a), ph = v.shared.phase, step = v.shared.sim_step;
    if (ph === 'chest_cannon') { await sleep(400); await shot(a, 'sim-cannon'); await fireCannon(both); continue; }
    const lock = await a.evaluate(() => document.querySelector('.lock h1, .lock b, .eyes h1')?.textContent ?? '');
    if (lock && !locks.has(lock)) { locks.add(lock); await sleep(250); await shot(a, `sim-lock-${locks.size}`); }
    if (ph !== 'combat_turn' || lock) continue;
    if (!steps.has(step)) { steps.add(step); await sleep(350); await shot(a, `sim-step-${step}`); await shot(b, `sim-step-${step}-small`); }
    if (step === 3 && !missed) { missed = true; await sleep(7500); ok((await view(a)).shared.pilots.every((x) => x.plates === 3) && (await view(a)).shared.sim_step === 3, 'a missed attack in the drill costs nothing and the step repeats'); continue; }
    for (const p of both) { await act(p); await sleep(120); }
  }
  console.log('locks:', [...locks].join(' | '));
  ok(steps.size >= 3, `drill steps seen: ${[...steps]}`);
  await a.waitForSelector('[data-screen=victory]');
  await sleep(1400);
  await shot(a, 'sim-victory');
  await agree(both, 'continue', async () => { await sleep(1500); ok((await phase()) === 'wave_victory', 'one RETURN TO LOBBY moves nobody'); });
  await until(async () => (await phase()) === 'lobby', 'the lobby', 5000);
  await sleep(300);
  await shot(a, 'sim-back-in-lobby');
  ok(!(await view(a)).shared.briefing_enabled && (await view(a)).shared.sim_done, 'back in the lobby with the briefing off');
  // The switch sits on the station page, one tap behind the loadout.
  if (await a.$('[data-action=change-station]')) await tapOn(a, '[data-action=change-station]');
  await tapOn(a, '[data-action=briefing]');

  await deploy(both, 'gauntlet');
  await a.waitForSelector('[data-screen=briefing]');
  await b.waitForSelector('[data-screen=briefing]');
  await shot(a, '2-briefing-listening');
  ok(await a.evaluate(() => document.querySelector('[data-action=got-it]')?.disabled !== false), 'GOT IT is locked while he speaks');
  ok(!!(await a.$('[data-action=force]')) && !(await b.$('[data-action=force]')), 'only the host has the escape hatch');
  for (let n = 0; n < 3; n++) {
    await until(async () => (await a.evaluate(() => window.__kc.frame().timer.slide)) === n, `slide ${n + 1}`, 5000);
    await agree(both, 'got-it', async () => {
      await sleep(900);
      if (!n) { await shot(a, '2-briefing-got-it'); await shot(b, '2-briefing-small'); }
      ok((await a.evaluate(() => window.__kc.frame().timer.slide)) === n, `one GOT IT keeps slide ${n + 1} up`);
    });
  }
  await a.waitForSelector('[data-screen=combat]');
  await until(async () => (await view(a)).hand.length === 4, 'a hand');

  // tap card, tap bucket
  const targetOf = async (p) => { const v = await view(p); const c = v.hand.find((x) => x.targets.length); return c && { card: c.instance, bucket: c.targets[0] }; };
  let t = await until(() => targetOf(a), 'a playable card');
  await a.tap(`[data-card="${t.card}"]`);
  await a.waitForSelector('.card.sel');
  await sleep(150);
  await shot(a, '3-selected');
  const left = (await view(a)).cards_left;
  await a.tap(`[data-bucket="${t.bucket}"]`);
  await until(async () => (await view(a)).cards_left < left, 'the tapped card to be played');
  ok(true, 'tap card, tap bucket plays it');

  // drag
  t = await until(() => targetOf(b), 'a playable card on phone 2');
  const box = async (p, s) => (await p.$(s)).boundingBox();
  const from = await box(b, `[data-card="${t.card}"]`);
  const to = await box(b, `[data-bucket="${t.bucket}"]`);
  await b.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await b.mouse.down();
  await b.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await sleep(80);
  await shot(b, '4-drag-small-phone');
  const leftB = (await view(b)).cards_left;
  await b.mouse.up();
  await until(async () => (await view(b)).cards_left < leftB, 'the dragged card to be played');
  ok(true, 'drag to bucket plays it');
  ok((await a.evaluate(() => window.__buzz?.includes(18))) === true, 'placing a card buzzes 18 ms');

  // double tap
  await until(async () => (await view(a)).shared.phase === 'combat_turn', 'a turn');
  t = await until(() => targetOf(a), 'a card to slam');
  const leftA = (await view(a)).cards_left;
  const at = await box(a, `[data-card="${t.card}"]`);
  for (let i = 0; i < 2; i++) { await a.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2); await sleep(60); }
  await until(async () => (await view(a)).cards_left < leftA, 'the double-tapped card to be played', 2500);
  ok(true, 'double tap slams a card');

  // play on until every screen has been seen
  const seen = new Set();
  const end = Date.now() + 110000;
  while (Date.now() < end && !seen.has('end')) {
    for (const p of [a, b]) {
      const v = await view(p);
      const ph = v.shared.phase;
      const f = await p.evaluate(() => window.__kc.frame().timer);
      if (ph === 'combat_turn') {
        const wave = `wave${v.shared.wave_index}`;
        if (!seen.has(wave)) { seen.add(wave); await sleep(250); await shot(p, `5-${wave}`); }
        const me = v.shared.pilots[v.pilot];
        if (me.downed && !seen.has('down')) { seen.add('down'); await sleep(200); await shot(p, '5-mech-down'); }
        const mark = v.shared.active_buckets.find((x) => x.kind === 'danger' && !x.cleared && x.target != null);
        if (mark && !f.scan_ms && !f.teaching && !f.holding && !f.snap) {
          const mine = mark.target === v.pilot, key = mine ? 'aimed-at-me' : 'aimed-at-mate';
          if (!seen.has(key)) { seen.add(key); await shot(p, `5-${key}`); const t = await p.evaluate((id) => document.querySelector(`[data-bucket="${id}"]`)?.textContent ?? '', mark.id); ok(mine ? t.includes('TARGETING YOU') : t.includes(`TARGETING ${v.shared.pilots[mark.target].name}`), `${key}: ${t.slice(0, 70)}`); }
        }
        if (!me.actions && !seen.has('locked') && !me.downed && !f.snap) { seen.add('locked'); await sleep(150); const t = await p.evaluate(() => document.querySelector('.orders, .eyesup')?.textContent ?? ''); await shot(p, '5-orders-locked'); ok(/ORDERS LOCKED|EYES UP/.test(t), `out of actions: ${t}`); }
        if (v.special?.usable && !seen.has('special')) await shot(p, '7-special-ready');
        const did = await act(p);
        if (did === 'special') seen.add('special');
        if (did === 'reload') seen.add('reload');
      } else if (ph === 'chest_cannon') {
        const first = !seen.has('cannon');
        seen.add('cannon');
        const took = await fireCannon([a, b], async () => { if (first) { await sleep(200); await shot(a, '6-cannon-holding'); await shot(b, '6-cannon-small'); } });
        if (first) ok(took > 500 && took < 1600, `both holding fires the Chest Cannon (${took} ms)`);
      } else if (ph === 'wave_victory') {
        const last = v.shared.won;
        const key = last ? 'end' : 'victory';
        const first = !seen.has(key);
        seen.add(key);
        await p.waitForSelector('[data-screen=victory]', { timeout: 4000 });
        if (first) { await sleep(1500); await shot(a, last ? '10-end' : '8-victory'); await shot(b, last ? '10-end-small' : '8-victory-small'); }
        await agree([a, b], 'continue', async () => { if (first) { await sleep(1600); ok((await phase()) === 'wave_victory', 'one CONTINUE moves nobody'); } });
        await until(async () => (await phase()) !== 'wave_victory', 'the crew to move on', 4000);
      } else if (ph === 'wave_outro') {
        if (!seen.has('outro')) {
          seen.add('outro');
          await shot(p, '8-outro');
          ok(await p.evaluate(() => document.querySelector('[data-screen]').dataset.screen === 'outro' && !document.querySelector('button:not(.pip)')), 'standby card while the doors shut, nothing to press');
        }
      } else if (ph === 'card_draft' || ph === 'relic_vote') {
        if (!seen.has(`${ph}-clock`)) { seen.add(`${ph}-clock`); ok(f.remaining_ms > f.total_ms - 600, `${ph} opens with a full clock (${f.remaining_ms}/${f.total_ms} ms)`); }
        if (!seen.has(ph)) { seen.add(ph); await p.waitForSelector('[data-offer]'); await shot(p, `9-${ph}`); await p.click('[data-offer]'); await sleep(350); await shot(p, `9-${ph}-picked`); }
        await p.evaluate(() => { if (!document.querySelector('.offer.sel, .relic.sel')) document.querySelector('[data-offer="0"]')?.click(); });
      } else if (ph === 'defeat') {
        if (!seen.has('end')) { seen.add('end'); await p.waitForSelector('[data-action=continue]'); await shot(p, '10-end'); }
      }
    }
    await sleep(40);
  }
  for (const s of ['special', 'cannon', 'victory', 'outro', 'card_draft', 'relic_vote', 'end']) if (!seen.has(s)) ok(false, `never reached: ${s}`);
  console.log('seen:', [...seen].join(' '));
  await a.bringToFront();
} catch (e) { problems.push(e.message); }
await browser.close();
srv.stop();
console.log(problems.length ? `PROBLEMS\n${problems.join('\n')}` : 'phone check passed');
process.exit(problems.length ? 1 : 0);
