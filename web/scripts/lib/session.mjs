// Starts a server on the staged build and joins phones through the real UI. Shared by the checks.
import { spawn } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './browser.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function until(fn, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(60);
  }
}

export async function startServer({ port, root = process.env.KAIJU_ROOT || process.env.KAIJU_STAGE || join(REPO, 'demo/work/stage'), flags = [] }) {
  const child = spawn(process.env.KAIJU_SERVER || join(REPO, 'target/release/kaiju-server'), ['--root', root, '--port', String(port), ...flags], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  await until(async () => (await fetch(`${base}/api/health`).catch(() => null))?.ok, `server on ${port}`, 8000).catch((e) => { child.kill(); throw new Error(`${e.message}\n${log}`); });
  return { base, stop: () => child.kill(), log: () => log };
}

export function watch(page, name, problems) {
  page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`${name}: ${m.text()}`); });
}

/** Calls green for drop a second into every mission brief. A script that wants to do it by hand sets `window.__byHand`. */
export const autoDrop = (page, after = 1000) => page.evaluateOnNewDocument((after) => {
  let since = 0;
  setInterval(() => {
    const b = document.querySelector('[data-action=drop-ready]:not(:disabled)');
    if (!b || window.__byHand) return void (since = 0);
    since ||= Date.now();
    if (Date.now() - since > after) b.click();
  }, 200);
}, after);

export async function joinPhone(browser, base, room, name, station, problems, size = { width: 390, height: 844 }) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ ...size, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  watch(page, name, problems);
  await page.evaluateOnNewDocument(() => { navigator.vibrate = (p) => ((window.__buzz ??= []).push(p), true); });
  await autoDrop(page);
  await page.goto(`${base}/play?room=${room}`);
  await page.type('.join input', name);
  await page.click('[data-action=join]');
  await page.waitForSelector('[data-station]');
  await page.click(`[data-station=${station}]`);
  await page.waitForSelector('.station.on, [data-screen=loadout]');
  return page;
}

const tapOn = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); if (!e || e.disabled) return false; e.click(); return true; }, sel);
export { tapOn };

/** One phone after the other agrees; `alone(n)` runs after each one but the last, when nothing may have moved yet. */
export async function agree(phones, action, alone = async () => {}) {
  for (const [i, p] of phones.entries()) {
    await until(() => p.evaluate((s) => { const e = document.querySelector(s); return e && !e.disabled; }, `[data-action=${action}]`), `${action} on phone ${i + 1}`, 20000);
    await p.evaluate((s) => document.querySelector(s).click(), `[data-action=${action}]`);
    if (i < phones.length - 1) await alone(i + 1);
  }
}

/** Lobby: everybody ready, a mission picked, and the count run down. `gauntlet` is the five waves in a row, which no phone offers. */
export async function deploy(phones, mission = 'live', alone) {
  await agree(phones, 'ready', alone);
  if (mission === 'gauntlet') {
    await phones[0].waitForSelector('[data-action=launch-live]', { timeout: 6000 });
    await phones[0].evaluate(() => window.__kc.send({ type: 'launch', mission: 'gauntlet' }));
  } else await until(() => tapOn(phones[0], `[data-action=launch-${mission}]`), `launch-${mission}`, 6000);
  await until(async () => (await view(phones[0])).shared.phase !== 'lobby', 'the launch', 8000);
}

/** The plays a phone could make right now, red first. */
export async function bestPlay(page, skip = () => false) {
  const v = await view(page);
  const rank = { danger: 0, reboot: 1, part: 2, core: 3 };
  const kind = (id) => v.shared.active_buckets.find((x) => x.id === id)?.kind;
  let best = null;
  for (const c of v.hand) for (const t of c.targets) if (!skip(kind(t)) && (!best || rank[kind(t)] < rank[kind(best.t)])) best = { c: c.instance, t };
  return best;
}
export const play = (page, b) => page.evaluate((m) => window.__kc.send(m), { type: 'play_card', card_instance_id: b.c, target_bucket_id: b.t });

/** What a sensible pilot does next: a hot Special, the best card, a reload, or END TURN. Says which. */
export async function act(page, { skip, special = true } = {}) {
  const v = await view(page), me = v.shared.pilots[v.pilot];
  if (me.downed) return 'down';
  if (!me.actions || me.holding) return 'done';
  if (special && v.special?.usable) { await page.evaluate((t) => window.__kc.send({ type: 'use_special', target: t }), v.special.targets[0] ?? null); return 'special'; }
  const best = await bestPlay(page, skip);
  if (best) { await play(page, best); return 'card'; }
  if (v.out_of_cards && v.can_reload) { await page.evaluate(() => window.__kc.send({ type: 'emergency_reload' })); return 'reload'; }
  await page.evaluate(() => window.__kc.send({ type: 'end_turn' }));
  return 'end';
}

/** Everyone holds the Chest Cannon trigger until it fires. `during` runs while only the first thumb is down. */
export async function fireCannon(phones, during = async () => {}) {
  const boxes = await Promise.all(phones.map((q) => q.waitForSelector('[data-action=cannon-hold]', { timeout: 3000 }).then((e) => e.boundingBox())));
  for (const [i, q] of phones.entries()) {
    await q.mouse.move(boxes[i].x + boxes[i].width / 2, boxes[i].y + boxes[i].height / 2);
    await q.mouse.down();
    if (i === 0) await during();
  }
  const t0 = Date.now();
  await until(async () => (await view(phones[0])).shared.phase !== 'chest_cannon', 'the cannon to fire', 7000);
  const took = Date.now() - t0;
  for (const q of phones) await q.mouse.up();
  return took;
}

export const view = (page) => page.evaluate(() => window.__kc.view());
export { launch };
