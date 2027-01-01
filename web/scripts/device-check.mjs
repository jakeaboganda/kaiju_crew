#!/usr/bin/env node
// The pages at the sizes Safari really gives them on iPhone and iPad (toolbars taken off), in both
// orientations: lobby and combat on the phone page, combat on the TV page. Fails when something is
// cut off, overlaps the screen edge or is too small to tap. Shots go to demo/work/devices/<label>/.
//   node scripts/device-check.mjs [label] [--no-tv] [--root <repo dir>] [--part phone|picks|war|tv]
// The parts do not depend on each other and use their own ports, so they can run side by side.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';
import { act, autoDrop, deploy, joinPhone, sleep, startServer, tapOn, until, view, watch } from './lib/session.mjs';

const args = process.argv.slice(2);
const label = args.find((a, i) => !a.startsWith('--') && !['--root', '--part'].includes(args[i - 1])) ?? 'now';
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const root = args.includes('--root') ? args[args.indexOf('--root') + 1] : REPO;
const PART = args.includes('--part') ? args[args.indexOf('--part') + 1] : null;
const does = (part) => !PART || PART === part;
const PORT = 8861 + 10 * Math.max(0, ['phone', 'picks', 'war', 'tv'].indexOf(PART));
const OUT = `${REPO}demo/work/devices/${label}/`;
mkdirSync(OUT, { recursive: true });

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const DEVICES = [
  ['se', 375, 553, 2, IPHONE], ['se-land', 667, 331, 2, IPHONE],
  ['13mini', 375, 629, 3, IPHONE],
  ['13pro', 390, 664, 3, IPHONE], ['13pro-land', 750, 342, 3, IPHONE],
  ['17promax', 440, 763, 3, IPHONE], ['17promax-land', 832, 390, 3, IPHONE],
  ['ipadmini', 744, 1026, 2, IPAD], ['ipadmini-land', 1133, 637, 2, IPAD],
  ['ipad11', 834, 1087, 2, IPAD], ['ipad11-land', 1194, 727, 2, IPAD],
  ['ipad13-land', 1376, 925, 2, IPAD],
];
const problems = [];
const browser = await launch();
const srv = await startServer({ port: PORT, root, flags: ['--turn-ms', '90000', '--briefing-ms', '1500', '--seed', '7'] });

/** Controls cut off by the screen or by a clipping parent, and tap targets under 40 px. */
const audit = (page) => page.evaluate(() => {
  const bad = [];
  const vw = innerWidth, vh = innerHeight;
  for (const el of document.querySelectorAll('button, .card, .bucket, .slot, .pill, .clock, .trigger, .wv, .paint, .verdict .standby')) {
    if (el.closest('.scroll')) continue;
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    const name = el.className || el.tagName;
    if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) bad.push(`${name} off screen (${r.left | 0},${r.top | 0} ${r.width | 0}x${r.height | 0})`);
    const clip = el.closest('.targets');
    if (clip && clip !== el && r.bottom > clip.getBoundingClientRect().bottom + 1) bad.push(`${name} cut off in the target panel`);
    if (el.matches('button, .card') && (r.width < 34 || r.height < 34)) bad.push(`${name} is only ${r.width | 0}x${r.height | 0}`);
  }
  // Under the READY bar is as good as gone.
  const bar = document.querySelector('.crewbar')?.getBoundingClientRect();
  if (bar && document.querySelector('.lobby.build')) for (const e of document.querySelectorAll('.pack, .paint button, .mini')) if (e.getBoundingClientRect().bottom > bar.top + 1) bad.push(`${e.className || e.tagName} hidden behind the READY bar`);
  for (const e of document.querySelectorAll('.war .target, .war .offer, .war .relic, .war .carrier, .war .mapact, .mini, .pack, .verdict .standby')) if (e.scrollHeight > e.clientHeight + 2 || e.scrollWidth > e.clientWidth + 2) bad.push(`${e.className} spills ${e.scrollWidth}/${e.clientWidth} ${e.scrollHeight}/${e.clientHeight}`);
  return [...new Set(bad)];
});

const size = async (page, [, width, height, deviceScaleFactor, ua]) => {
  await page.setUserAgent(ua);
  await page.setViewport({ width, height, deviceScaleFactor, isMobile: true, hasTouch: true });
  await sleep(250);
};
const sweep = async (page, what, devices = DEVICES) => {
  for (const d of devices) {
    await size(page, d);
    await page.screenshot({ path: `${OUT}${what}-${d[0]}.png` });
    for (const b of await audit(page)) problems.push(`${what} ${d[0]}: ${b}`);
  }
};

/** One battle of a live run, then the War Room: every step on the phone, the map on the display. */
async function war() {
  // The verdict is on for two seconds and a half: hold it, so every size gets a look.
  const slow = mkdtempSync(join(tmpdir(), 'kaiju-devices-'));
  cpSync(join(root, 'content'), join(slow, 'content'), { recursive: true, dereference: true });
  for (const n of ['assets', 'web', 'presets']) symlinkSync(realpathSync(join(root, n)), join(slow, n));
  const rules = JSON.parse(readFileSync(join(slow, 'content/campaign.json')));
  Object.assign(rules.timers, { verdict_ms: 45_000, vote_ms: 600_000, prep_idle_ms: 600_000 });
  writeFileSync(join(slow, 'content/campaign.json'), JSON.stringify(rules));
  const g = await startServer({ port: PORT + 3, root: slow, flags: ['--turn-ms', '20000', '--climax-ms', '300', '--briefing-ms', '900', '--seed', '7'] });
  const room = (await (await fetch(`${g.base}/api/rooms`, { method: 'POST' })).json()).code;
  const crew = [await joinPhone(browser, g.base, room, 'NOVA', 'blade_arm', problems), await joinPhone(browser, g.base, room, 'JETT', 'aegis', problems)];
  await crew[0].evaluate(() => window.__kc.view().shared.briefing_enabled && window.__kc.send({ type: 'set_briefing', enabled: false }));
  await sleep(200);
  await deploy(crew, 'live');
  const step = (q) => q.evaluate(() => document.querySelector('.war')?.dataset.step);
  let tv = null;
  const seen = new Set(), end = Date.now() + 240_000;
  while (Date.now() < end && !seen.has('vote')) {
    const ph = (await view(crew[0])).shared.phase;
    if (ph === 'defeat') break;
    if (ph === 'war_room') {
      const s = await step(crew[0]);
      if (s) {
        if (!seen.has(s)) { seen.add(s); await sleep(400); await crew[0].bringToFront(); await sweep(crew[0], `war-${s}`); await size(crew[0], DEVICES[3]); }
        if (s !== 'vote') await tapOn(crew[0], '.war [data-offer], .war [data-carrier]');
      }
      const m = await step(crew[1]);
      if (m && m !== 'vote') await tapOn(crew[1], '.war [data-offer], .war [data-carrier]');
    }
    for (const q of crew) {
      if (ph === 'combat_turn') await act(q);
      if (ph === 'wave_victory') await q.evaluate(() => document.querySelector('[data-action=continue][data-on="0"]:not(:disabled)')?.click());
    }
    await sleep(100);
  }
  if (!seen.has('vote')) problems.push('never reached: war room vote');
  else if (!args.includes('--no-tv')) {
    tv = await (await browser.createBrowserContext()).newPage();
    watch(tv, 'war tv', problems);
    await tv.evaluateOnNewDocument(() => Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 5 }));
    await size(tv, DEVICES.find((d) => d[0] === 'ipad11-land'));
    await tv.goto(`${g.base}/tv?room=${room}`);
    await until(() => tv.evaluate(() => document.querySelector('.warmap.on')), 'the map', 60000);
    await sleep(3000);
    for (const d of DEVICES.filter((x) => ['13pro', '13pro-land', 'ipad11', 'ipad11-land'].includes(x[0]))) {
      await size(tv, d);
      await sleep(1200);
      await tv.screenshot({ path: `${OUT}tvwar-${d[0]}.png` });
      const cut = await tv.evaluate(() => [...document.querySelectorAll('.wtop b, .wtop strong, .wtop small, .node .nl, .wask, .wask span, .wp')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1); }).map((e) => `${e.className || e.tagName} "${e.textContent.slice(0, 24)}"`));
      if (cut.length) problems.push(`war map ${d[0]}: off screen ${cut.slice(0, 5).join('; ')}`);
    }
  }
  if (seen.has('vote')) {
    for (const q of crew) await tapOn(q, '.war .target.risk, .war .target');
    await crew[0].bringToFront();
    if (await crew[0].waitForSelector('.verdict .standby', { timeout: 15_000 }).catch(() => null)) {
      await sweep(crew[0], 'verdict');
      if (tv) {
        await tv.bringToFront();
        for (const d of DEVICES.filter((x) => ['13pro', '13pro-land', 'ipad11', 'ipad11-land'].includes(x[0]))) {
          await size(tv, d);
          await sleep(900);
          await tv.screenshot({ path: `${OUT}tvverdict-${d[0]}.png` });
          const cut = await tv.evaluate(() => { const e = document.querySelector('.wverdict.on'); if (!e) return 'not shown'; const r = e.getBoundingClientRect(); return r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || e.scrollWidth > e.clientWidth + 2 ? `cut off (${r.left | 0},${r.top | 0} ${r.width | 0}x${r.height | 0}, content ${e.scrollWidth})` : ''; });
          if (cut) problems.push(`tv verdict ${d[0]}: ${cut}`);
        }
      }
    } else problems.push('never reached: the verdict');
  }
  for (const q of [tv, ...crew]) await q?.close();
  g.stop();
  rmSync(slow, { recursive: true, force: true });
}

try {
  let code = '';
  if (does('phone') || does('tv')) {
    code = (await (await fetch(`${srv.base}/api/rooms`, { method: 'POST' })).json()).code;
    const ctx = await browser.createBrowserContext();
    const p = await ctx.newPage();
    watch(p, 'phone', problems);
    await size(p, DEVICES[3]);
    await autoDrop(p);
    await p.goto(`${srv.base}/play?room=${code}`);
    if (does('phone')) await sweep(p, 'join');
    await size(p, DEVICES[3]);
    await p.type('.join input', 'NOVA');
    await p.click('[data-action=join]');
    await p.waitForSelector('[data-station]');
    if (does('phone')) await sweep(p, 'lobby');
    await p.click('[data-station=blade_arm]');
    await p.waitForSelector('[data-screen=loadout]');
    await sleep(500);
    if (does('phone')) await sweep(p, 'loadout');
    await size(p, DEVICES[3]);
    const mate = await joinPhone(browser, srv.base, code, 'JETT', 'aegis', problems);
    if (does('phone') && !args.includes('--no-tv')) {
      const tv = await ctx.newPage();
      await size(tv, DEVICES[4]);
      await tv.goto(`${srv.base}/tv?room=${code}`);
      await sleep(12000);
      for (const d of DEVICES.filter((x) => ['13pro', '13pro-land', 'ipad11', 'ipad11-land'].includes(x[0]))) {
        await size(tv, d);
        await sleep(1200);
        await tv.screenshot({ path: `${OUT}tvlobby-${d[0]}.png` });
        const hid = await tv.evaluate(() => {
          const top = document.querySelector('.roles.on')?.getBoundingClientRect(), out = [];
          for (const e of document.querySelectorAll('.panel.on > *, .panel.on .qr')) { const r = e.getBoundingClientRect(); if (top && r.height && r.right > top.left + 2 && r.left < top.right - 2 && r.bottom > top.top + 1) out.push(e.className || e.tagName); if (r.height && r.bottom > innerHeight) out.push(`${e.className} below the screen`); }
          return [...out, ...(top && top.bottom > innerHeight + 1 ? ['pilot cards below the screen'] : [])];
        });
        if (hid.length) problems.push(`tv lobby ${d[0]}: covered ${hid.join(', ')}`);
      }
      await tv.close();
    }
    await p.bringToFront();
    await p.evaluate(() => window.__kc.view().shared.briefing_enabled && window.__kc.send({ type: 'set_briefing', enabled: false }));
    await sleep(200);
    await deploy([p, mate], 'gauntlet');
    await p.waitForSelector('[data-screen=combat]', { timeout: 60000 });
    await until(async () => (await view(p)).hand.length === 4, 'a hand', 60000);
    await sleep(600);
    if (does('phone')) await sweep(p, 'combat');
  }
  if (does('picks')) {
    // The other screens, from a second, fast game that plays itself.
    const quick = await startServer({ port: PORT + 1, root, flags: ['--turn-ms', '20000', '--climax-ms', '300', '--pick-ms', '60000', '--briefing-ms', '900', '--seed', '7'] });
    const room2 = (await (await fetch(`${quick.base}/api/rooms`, { method: 'POST' })).json()).code;
    const crew = [await joinPhone(browser, quick.base, room2, 'NOVA', 'blade_arm', problems), await joinPhone(browser, quick.base, room2, 'JETT', 'aegis', problems)];
    await crew[0].bringToFront();
    await crew[0].evaluate(() => window.__kc.view().shared.briefing_enabled && window.__kc.send({ type: 'set_briefing', enabled: false }));
    await sleep(200);
    await deploy(crew, 'gauntlet');
    const SCREENS = ['chest_cannon', 'wave_victory', 'card_draft', 'relic_vote'];
    const seen = new Set();
    const end = Date.now() + 150_000;
    while (Date.now() < end && !SCREENS.every((x) => seen.has(x))) {
      const ph = (await view(crew[0])).shared.phase;
      if (SCREENS.includes(ph) && !seen.has(ph) && (ph !== 'wave_victory' || (await crew[0].$('[data-action=continue]:not(:disabled)')))) {
        seen.add(ph);
        await sleep(300);
        // The cannon fires by itself after six seconds: only the tight sizes get a look.
        const few = DEVICES.filter((d) => ['se', 'se-land', '13pro-land', 'ipad11', 'ipad11-land'].includes(d[0]));
        await sweep(crew[0], ph, ph === 'chest_cannon' ? few : DEVICES);
      }
      for (const q of crew) {
        if ((await view(q)).shared.phase === 'combat_turn') await act(q);
        await q.evaluate(() => {
          const v = window.__kc.view(), ph = v.shared.phase;
          if (ph === 'wave_victory') document.querySelector('[data-action=continue][data-on="0"]:not(:disabled)')?.click();
          else if ((ph === 'card_draft' || ph === 'relic_vote') && !document.querySelector('.offer.sel, .relic.sel')) document.querySelector('[data-offer="0"]')?.click();
        });
      }
      await sleep(80);
    }
    for (const x of SCREENS) if (!seen.has(x)) problems.push(`never reached: ${x}`);
    quick.stop();
    for (const q of crew) await q.close();
  }
  if (does('war')) await war();

  if (does('tv') && !args.includes('--no-tv'))
    for (const d of DEVICES.filter((x) => ['13pro', '13pro-land', '17promax-land', 'ipad11', 'ipad11-land'].includes(x[0]))) {
      const own = await browser.createBrowserContext();
      const tv = await own.newPage();
      watch(tv, `tv ${d[0]}`, problems);
      await tv.evaluateOnNewDocument(() => Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 5 }));
      let bytes = 0;
      const cdp = await tv.createCDPSession();
      await cdp.send('Network.enable');
      cdp.on('Network.loadingFinished', (e) => (bytes += e.encodedDataLength));
      await size(tv, d);
      await tv.goto(`${srv.base}/tv?room=${code}`);
      await sleep(25000);
      await tv.screenshot({ path: `${OUT}tv-${d[0]}.png` });
      const info = await tv.evaluate(() => { const c = document.querySelector('canvas.stage'); return { canvas: c && `${c.width}x${c.height}`, device: document.documentElement.dataset.device, tier: document.documentElement.dataset.tier, s: window.__tv?.stats?.() }; });
      console.log(`tv ${d[0]}: ${(bytes / 1e6).toFixed(1)} MB downloaded, canvas ${info.canvas}, ${info.device ?? ''} ${info.tier ?? ''}, ${info.s?.fps ?? '?'} fps, ratio ${info.s?.ratio ?? '-'}`);
      await own.close();
    }
} catch (e) { problems.push(e.stack); }
await browser.close();
srv.stop();
console.log(problems.length ? `PROBLEMS (${problems.length})\n${problems.join('\n')}` : 'device check passed');
process.exit(problems.length ? 1 : 0);
