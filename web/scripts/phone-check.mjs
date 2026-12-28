#!/usr/bin/env node
// Two real phone pages against the staged server: lobby, both ways to play a card, the Special, Sync
// Beam, reload, draft and vote. No TV, so it takes seconds. Shots go to demo/work/phone/.
import { mkdirSync } from 'node:fs';
import { joinPhone, launch, sleep, startServer, until, view } from './lib/session.mjs';

const OUT = new URL('../../demo/work/phone/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const problems = [];
const ok = (c, what) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) problems.push(what); };
const srv = await startServer({ port: 8851, flags: ['--turn-ms', '6000', '--climax-ms', '500', '--pick-ms', '6000', '--briefing-ms', '700', '--seed', '7'] });
const browser = await launch();
try {
  const room = (await (await fetch(`${srv.base}/api/rooms`, { method: 'POST' })).json());
  const code = room.code ?? room.room;
  const a = await joinPhone(browser, srv.base, code, 'NOVA', 'blade_arm', problems);
  const b = await joinPhone(browser, srv.base, code, 'JETT', 'aegis', problems, { width: 360, height: 640 });
  const shot = (p, n) => p.screenshot({ path: `${OUT}${n}.png` });
  await shot(a, '1-lobby');
  await a.click('[data-action=launch]');
  await a.waitForSelector('[data-screen=briefing]');
  await shot(a, '2-briefing');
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

  // play on until every screen has been seen
  const seen = new Set();
  const end = Date.now() + 75000;
  while (Date.now() < end && !seen.has('end')) {
    for (const p of [a, b]) {
      const v = await view(p);
      const ph = v.shared.phase;
      const f = await p.evaluate(() => window.__kc.frame().timer);
      if (ph === 'combat_turn') {
        const wave = `wave${v.shared.wave_index}`;
        if (!seen.has(wave)) { seen.add(wave); await sleep(250); await shot(p, `5-${wave}`); }
        if (v.shared.sync_ready && !f.teaching && !seen.has('sync')) {
          if (f.snap || (f.remaining_ms ?? 0) < 4000) { await sleep(100); continue; } // a hold needs 0.8 s: start early in a turn
          await Promise.all([a, b].map((q) => q.waitForSelector('.syncbtn', { timeout: 3000 }).catch(() => null)));
          const r = await Promise.all([a, b].map((q) => q.$('.syncbtn').then((e) => e?.boundingBox())));
          if (r[0] && r[1]) {
            await a.mouse.move(r[0].x + 80, r[0].y + 80); await a.mouse.down(); await sleep(150);
            await shot(a, '6-sync');
            await b.mouse.move(r[1].x + 80, r[1].y + 80); await b.mouse.down();
            await sleep(1100);
            await a.mouse.up(); await b.mouse.up();
            ok((await view(a)).shared.sync_pips < 5, 'both holding fires the Sync Beam'); seen.add('sync');
          }
          continue;
        }
        if (v.special?.usable) {
          if (!seen.has('special')) await shot(p, '7-special-ready');
          await p.evaluate(() => document.querySelector('[data-action=special]:not(:disabled)')?.click());
          if (!seen.has('special')) { seen.add('special'); await sleep(120); ok(!(await view(p)).special.ready, 'one tap fires the Special'); }
        } else if (v.can_reload && v.out_of_cards) {
          if (!seen.has('reload')) await shot(p, '8-reload');
          const plates = v.shared.hull_plates;
          await p.evaluate(() => document.querySelector('[data-action=reload]:not(:disabled)')?.click());
          if (!seen.has('reload')) { seen.add('reload'); await sleep(150); ok((await view(p)).cards_left === 16 && plates > 1, 'reload refills 16 cards'); }
        } else {
          const c = v.hand.find((x) => x.targets.length);
          if (c) await p.evaluate((m) => window.__kc.send(m), { type: 'play_card', card_instance_id: c.instance, target_bucket_id: c.targets[0] });
        }
      } else if (ph === 'card_draft' || ph === 'relic_vote') {
        if (!seen.has(ph)) { seen.add(ph); await p.waitForSelector('[data-offer]'); await shot(p, `9-${ph}`); }
        await p.evaluate(() => { if (!document.querySelector('.offer.sel, .relic.on')) document.querySelector('[data-offer="0"]')?.click(); });
      } else if (ph === 'victory' || ph === 'defeat') {
        if (!seen.has('end')) { seen.add('end'); await p.waitForSelector('[data-action=rematch]'); await shot(p, '10-end'); }
      }
    }
    await sleep(40);
  }
  for (const s of ['special', 'sync', 'card_draft', 'relic_vote', 'end']) if (!seen.has(s)) ok(false, `never reached: ${s}`);
  console.log('seen:', [...seen].join(' '));
  await a.bringToFront();
} catch (e) { problems.push(e.message); }
await browser.close();
srv.stop();
console.log(problems.length ? `PROBLEMS\n${problems.join('\n')}` : 'phone check passed');
process.exit(problems.length ? 1 : 0);
