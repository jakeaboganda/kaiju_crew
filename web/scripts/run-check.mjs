#!/usr/bin/env node
// A whole run with a real TV page and the real clocks (no --turn-ms override, so the server waits
// for the TV's `wave_ready`). Fails when a wave never becomes ready or the display stops moving.
//   node scripts/run-check.mjs [--ua iphone|desktop] [--throttle Mbit] [--waves 5] [--root <dir with softer content>]
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findChrome } from './lib/browser.mjs';
import { act, deploy, joinPhone, sleep, startServer, tapOn, view, watch } from './lib/session.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const OUT = `${REPO}demo/work/run/`;
mkdirSync(OUT, { recursive: true });
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const port = +opt('--port', 8871);
const problems = [];
const srv = await startServer({ port, root: opt('--root', REPO) });
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_BIN ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : findChrome()),
  headless: true, protocolTimeout: 300_000,
  args: ['--no-sandbox', '--mute-audio', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
});
const t0 = Date.now();
const log = (m) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s ${m}`);
try {
  const code = (await (await fetch(`${srv.base}/api/rooms`, { method: 'POST' })).json()).code;
  const own = await browser.createBrowserContext();
  const tv = await own.newPage();
  watch(tv, 'tv', problems);
  if (opt('--ua', 'iphone') === 'iphone') {
    await tv.setUserAgent(IPHONE);
    await tv.setViewport({ width: 750, height: 342, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  } else await tv.setViewport({ width: 1920, height: 1080 });
  const mbit = +opt('--throttle', 0);
  if (mbit) {
    const cdp = await tv.createCDPSession();
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 30, downloadThroughput: (mbit * 1e6) / 8, uploadThroughput: 1e6 });
  }
  await tv.goto(`${srv.base}/tv?room=${code}`);
  await tv.waitForFunction(() => window.__tv?.stats().ready, { timeout: 120_000 });
  log('tv ready');
  const crew = [await joinPhone(browser, srv.base, code, 'NOVA', 'blade_arm', problems), await joinPhone(browser, srv.base, code, 'JETT', 'aegis', problems)];
  await tapOn(crew[0], '[data-action=briefing]');
  await sleep(200);
  await deploy(crew);
  let last = '', holdAt = 0, stuckAt = Date.now(), restarts = 0;
  const waves = +opt('--waves', 5), end = Date.now() + 900_000;
  while (Date.now() < end) {
    const v = await view(crew[0]);
    const f = await crew[0].evaluate(() => window.__kc.frame().timer);
    const s = await tv.evaluate(() => window.__tv.stats());
    const now = `wave ${v.shared.wave_index} ${v.shared.phase}${f.holding ? ' HOLD' : ''}${f.teaching ? ' TEACH' : ''}`;
    if (now !== last) {
      if (last.endsWith('HOLD')) { log(`  held ${((Date.now() - holdAt) / 1000).toFixed(1)}s`); if (Date.now() - holdAt > 25_000) problems.push(`${last}: the TV took ${Date.now() - holdAt} ms`); }
      if (f.holding) holdAt = Date.now();
      log(`${now} | tv ${s.phase} deploying=${s.deploying} loads=${s.loads} queue=${s.queue} busy=${s.busy} fps=${s.fps} err=${JSON.stringify(s.errors ?? [])}`);
      last = now;
      stuckAt = Date.now();
    } else if (Date.now() - stuckAt > 60_000) { problems.push(`stuck at ${now}: ${JSON.stringify(s).slice(0, 700)}`); await tv.screenshot({ path: `${OUT}stuck.png` }); break; }
    const lag = s.queue > 6; if (lag) log(`  display is behind: queue ${s.queue}`);
    if (v.shared.won) { log('victory'); break; }
    if (v.shared.phase === 'defeat') {
      if (restarts++ > 4) { problems.push('lost five runs'); break; }
      log('defeat, again');
      for (const q of crew) await q.waitForSelector('[data-action=continue]:not(:disabled)').then((b) => b.evaluate((e) => e.click()));
      await crew[0].waitForSelector('[data-screen=lobby]');
      await deploy(crew);
      continue;
    }
    if (v.shared.wave_index > waves) break;
    if (!f.holding && !f.teaching)
      for (const q of crew) {
        if ((await view(q)).shared.phase === 'combat_turn') await act(q);
        await q.evaluate(() => {
          const v = window.__kc.view(), ph = v.shared.phase, send = window.__kc.send;
          if (ph === 'wave_victory') document.querySelector('[data-action=continue][data-on="0"]:not(:disabled)')?.click();
          else if (ph === 'chest_cannon') send({ type: 'cannon_hold', holding: true });
          else if (ph === 'card_draft' && v.draft_picked == null) send({ type: 'draft_pick', choice: 0 });
          else if (ph === 'relic_vote' && v.relic_vote == null) send({ type: 'relic_vote', choice: 0 });
        });
      }
    await sleep(120);
  }
} catch (e) { problems.push(e.stack); }
console.log(srv.log().replace(/\x1b\[[0-9;]*m/g, '').split('\n').filter((l) => /WARN|ERROR/.test(l)).join('\n'));
await browser.close();
srv.stop();
console.log(problems.length ? `PROBLEMS\n${[...new Set(problems)].join('\n')}` : 'run check passed');
process.exit(problems.length ? 1 : 0);
