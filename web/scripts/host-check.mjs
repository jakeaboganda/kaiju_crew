#!/usr/bin/env node
// Two phones play a whole run against a display that is already open somewhere else, e.g. the iPad
// host app:   node scripts/host-check.mjs http://192.168.1.20:8080 ABCD
import puppeteer from 'puppeteer-core';
import { findChrome } from './lib/browser.mjs';
import { act, deploy, joinPhone, sleep, view } from './lib/session.mjs';

const [base, code] = process.argv.slice(2);
if (!code) { console.error('usage: host-check.mjs <http://address:port> <room>'); process.exit(2); }
const problems = [];
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_BIN ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : findChrome()),
  headless: true, args: ['--mute-audio', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
});
const t0 = Date.now();
const log = (m) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s ${m}`);
try {
  const crew = [await joinPhone(browser, base, code, 'NOVA', 'blade_arm', problems), await joinPhone(browser, base, code, 'JETT', 'aegis', problems)];
  await crew[0].evaluate(() => window.__kc.view().shared.briefing_enabled && window.__kc.send({ type: 'set_briefing', enabled: false }));
  await sleep(200);
  await deploy(crew);
  let last = '', since = Date.now();
  for (const end = Date.now() + 900_000; Date.now() < end; await sleep(150)) {
    const v = await view(crew[0]);
    const f = await crew[0].evaluate(() => window.__kc.frame().timer);
    const now = `wave ${v.shared.wave_index} ${v.shared.phase}${f.holding ? ' HOLD' : ''}`;
    if (now !== last) {
      if (last.endsWith('HOLD')) { log(`display ready after ${((Date.now() - since) / 1000).toFixed(1)}s (${last})`); if (Date.now() - since > 60_000) problems.push(`${last}: display too slow`); }
      else if (/draft|vote|war_room|victory|defeat/.test(now)) log(now);
      last = now; since = Date.now();
    } else if (Date.now() - since > 100_000) { problems.push(`stuck at ${now}`); break; }
    if (v.shared.won) { log('run won'); break; }
    if (v.shared.phase === 'defeat') { problems.push('lost the run'); break; }
    if (f.holding || f.teaching) continue;
    for (const q of crew) {
      if ((await view(q)).shared.phase === 'combat_turn') await act(q);
      await q.evaluate(() => {
        const v = window.__kc.view(), ph = v.shared.phase, send = window.__kc.send;
        if (ph === 'wave_victory') document.querySelector('[data-action=continue][data-on="0"]:not(:disabled)')?.click();
        else if (ph === 'war_room') (document.querySelector('.war [data-offer], .war [data-carrier]') ?? document.querySelector('.war .target.risk:not(.on), .war .target:not(.on)'))?.click();
        else if (ph === 'chest_cannon') send({ type: 'cannon_hold', holding: true });
        else if (ph === 'card_draft' && v.draft_picked == null) send({ type: 'draft_pick', choice: 0 });
        else if (ph === 'relic_vote' && v.relic_vote == null) send({ type: 'relic_vote', choice: 0 });
      });
    }
  }
} catch (e) { problems.push(e.message); }
await browser.close();
console.log(problems.length ? `PROBLEMS\n${[...new Set(problems)].join('\n')}` : 'host check passed');
process.exit(problems.length ? 1 : 0);
