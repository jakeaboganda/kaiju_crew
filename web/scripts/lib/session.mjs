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

export async function startServer({ port, root = join(REPO, 'demo/work/stage'), flags = [] }) {
  const child = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', root, '--port', String(port), ...flags], { stdio: ['ignore', 'pipe', 'pipe'] });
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

export async function joinPhone(browser, base, room, name, station, problems, size = { width: 390, height: 844 }) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ ...size, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  watch(page, name, problems);
  await page.evaluateOnNewDocument(() => { navigator.vibrate = (p) => ((window.__buzz ??= []).push(p), true); });
  await page.goto(`${base}/play?room=${room}`);
  await page.type('.join input', name);
  await page.click('[data-action=join]');
  await page.waitForSelector('[data-station]');
  await page.click(`[data-station=${station}]`);
  await page.waitForSelector('.station.on');
  return page;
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
