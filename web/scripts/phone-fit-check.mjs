#!/usr/bin/env node
// Every crowd of targets a crew of 2 to 6 can meet, on a normal and a small phone: nothing may be cut off.
// The page believes whatever targets this script puts into the server's frames.
import { mkdirSync, readFileSync } from 'node:fs';
import { deploy, joinPhone, launch, sleep, startServer, tapOn, until } from './lib/session.mjs';

const OUT = new URL('../../demo/work/phone/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const waves = JSON.parse(readFileSync(new URL('../../content/waves.json', import.meta.url))).waves;
const problems = [];
const ok = (c, what) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) problems.push(what); };
const SYM = ['strike', 'shield', 'charge', 'thrust'];
const slots = (n) => Array.from({ length: n }, (_, i) => ({ symbol: SYM[i % 4], filled_by: null }));
let id = 1;
const bucket = (kind, name, n, locks) => {
  const cut = locks ? Math.ceil(n * 0.6) : n;
  const stages = [{ slots: slots(cut), locked: false, cleared: false }];
  if (locks) stages.push({ slots: slots(n - cut), locked: true, cleared: false });
  return { id: id++, kind, part: 0, name, stages, filled: 0, total: n, cleared: false };
};
const crowds = [];
for (const [w, wave] of waves.entries()) for (const players of [2, 4, 6]) {
  const s = wave.slots[players], names = wave.parts.map((p) => p.name ?? p.part ?? 'SHIELD CARAPACE');
  const parts = names.slice(0, 3).map((n) => bucket('part', n, s.part));
  const danger = [bucket('danger', 'MANDIBLE CRUSH', s.danger, wave.danger_locks)];
  const dual = [1, 2].map((i) => bucket('danger', `ATTACK ${i}`, s.dual, wave.danger_locks));
  crowds.push([`w${w + 1} ${players}p one attack`, [...parts, ...danger]], [`w${w + 1} ${players}p core`, [bucket('core', 'CORE', s.core), ...danger]]);
  crowds.push([`w${w + 1} ${players}p mech down`, [...parts, ...danger, bucket('reboot', 'REBOOT JETT', 2)]]);
  if (wave.dual_dangers) crowds.push([`w${w + 1} ${players}p two attacks`, [...parts, ...dual]]);
}
const srv = await startServer({ port: 8857, flags: ['--turn-ms', '600000', '--seed', '7'] });
const browser = await launch();
try {
  const code = (await (await fetch(`${srv.base}/api/rooms`, { method: 'POST' })).json()).code;
  const a = await joinPhone(browser, srv.base, code, 'NOVA', 'blade_arm', problems);
  const b = await joinPhone(browser, srv.base, code, 'JETT', 'aegis', problems, { width: 360, height: 640 });
  for (const p of [a, b]) await p.evaluate(() => {
    const parse = JSON.parse;
    JSON.parse = (t, r) => { const o = parse(t, r); if (o?.type === 'update' && window.__crowd) o.view.shared.active_buckets = window.__crowd; return o; };
  });
  // The switch sits on the station page, one tap behind the loadout.
  if (await a.$('[data-action=change-station]')) await tapOn(a, '[data-action=change-station]');
  await tapOn(a, '[data-action=briefing]');
  await sleep(200);
  await deploy([a, b], 'gauntlet');
  for (const p of [a, b]) await p.waitForSelector('[data-screen=combat]');
  let smallest = 99;
  for (const [name, list] of crowds) {
    for (const p of [a, b]) await p.evaluate((l) => { window.__crowd = l; }, list);
    await a.evaluate(() => window.__kc.send({ type: 'pause_timer' }));
    await a.evaluate(() => window.__kc.send({ type: 'resume_timer' }));
    for (const [p, size] of [[a, '390'], [b, '360']]) {
      await until(() => p.evaluate((n) => document.querySelectorAll('[data-bucket]').length === n, list.length), name, 4000);
      await sleep(60);
      const r = await p.evaluate(() => {
        const box = document.querySelector('.targets').getBoundingClientRect();
        const bad = [];
        for (const e of document.querySelectorAll('[data-bucket]')) {
          const q = e.getBoundingClientRect();
          if (q.top < box.top - 1 || q.bottom > box.bottom + 1) bad.push(`${e.textContent.slice(0, 24)} ${Math.round(q.top - box.top)}..${Math.round(q.bottom - box.bottom)}`);
          for (const i of e.querySelectorAll('.slot, .pill, .bh b')) { const x = i.getBoundingClientRect(); if (x.left < q.left || x.right > q.right + 1 || x.bottom > q.bottom + 1 || i.scrollWidth > i.clientWidth + 6) bad.push(`inside: ${i.className} ${i.textContent.slice(0, 20)}`); }
        }
        return { bad, icon: Math.min(...[...document.querySelectorAll('.slot, .pill')].map((e) => e.getBoundingClientRect().height)), tight: !!document.querySelector('.targets.tight') };
      });
      smallest = Math.min(smallest, r.icon);
      if (r.bad.length) ok(false, `${name} at ${size}: ${r.bad.join('; ')}`);
      if (/w5 [26]p (one|two|mech)|w4 6p two/.test(name)) await p.screenshot({ path: `${OUT}fit-${name.replace(/ /g, '-')}-${size}.png` });
    }
  }
  ok(smallest >= 16, `${crowds.length} crowds on two phones, smallest icon box ${smallest}px`);
} catch (e) { problems.push(e.message); }
await browser.close();
srv.stop();
console.log(problems.length ? `${problems.length} PROBLEMS` : 'phone fit check passed');
process.exit(problems.length ? 1 : 0);
