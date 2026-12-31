// Slow-motion capture helpers for scripts/demo.mjs.
//
// Headless Chrome renders WebGL in software here (a few frames per second), so the demo is recorded
// with every page clock slowed by a factor K: the pages believe time passes K× slower, the server
// timers are stretched by K, and screencast frames are re-timed by 1/K when encoded. The result plays
// back at normal speed with a normal frame rate.
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Runs in the page before any script: slows performance.now / Date.now / timers / rAF by K. */
function dilateInPage(K) {
  const realNow = performance.now.bind(performance);
  const realDate = Date.now.bind(Date);
  const p0 = realNow();
  const d0 = realDate();
  performance.now = () => p0 + (realNow() - p0) / K;
  Date.now = () => Math.round(d0 + (realDate() - d0) / K);
  const st = window.setTimeout.bind(window);
  const si = window.setInterval.bind(window);
  const raf = window.requestAnimationFrame.bind(window);
  window.setTimeout = (f, ms = 0, ...a) => st(f, ms * K, ...a);
  window.setInterval = (f, ms = 0, ...a) => si(f, ms * K, ...a);
  window.requestAnimationFrame = (cb) => raf(() => cb(performance.now()));
  window.__slow = K;
  // The recording server's timers are stretched by K; show pages the real ones.
  const get = window.fetch.bind(window);
  window.fetch = async (url, ...a) => {
    const r = await get(url, ...a);
    if (!String(url).includes('/api/content')) return r;
    const c = await r.json();
    for (const k of Object.keys(c.balance?.timers ?? {})) if (k.endsWith('_ms')) c.balance.timers[k] /= K;
    for (const k of Object.keys(c.campaign?.timers ?? {})) c.campaign.timers[k] /= K;
    return new Response(JSON.stringify(c), { status: r.status, headers: { 'content-type': 'application/json' } });
  };
  window.__audioLog = [];
  // wall-clock ms at which this page's performance.now() read `p0`
  window.__clock = { wall0: d0, p0 };
  // every message the page sends on a WebSocket (the director checks UI gestures against these)
  window.__sent = [];
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    if (typeof data === 'string' && !data.includes('"ping"') && !data.includes('"target_hover"')) window.__sent.push(data);
    return send.call(this, data);
  };
}

/** Shows a fingertip dot wherever a pointer is down, so taps and drags read on video. */
function touchDotInPage() {
  const make = () => {
    const dot = document.createElement('div');
    dot.style.cssText = 'position:fixed;left:0;top:0;width:46px;height:46px;margin:-23px 0 0 -23px;border-radius:50%;background:rgba(255,255,255,.38);border:2px solid rgba(255,255,255,.9);box-shadow:0 0 14px rgba(0,0,0,.55);pointer-events:none;z-index:99999;opacity:0;transition:opacity .18s';
    document.documentElement.appendChild(dot);
    const at = (e) => (dot.style.transform = `translate3d(${e.clientX}px,${e.clientY}px,0)`);
    addEventListener('pointerdown', (e) => { at(e); dot.style.opacity = '1'; }, true);
    addEventListener('pointermove', (e) => at(e), true);
    addEventListener('pointerup', () => (dot.style.opacity = '0'), true);
    addEventListener('pointercancel', () => (dot.style.opacity = '0'), true);
    // The screencast keeps one repaint in `nth`. A still screen may repaint only once, and that one would
    // be lost, leaving the previous screen on video: a speck that never rests keeps the frames coming.
    const speck = document.createElement('div');
    speck.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;background:#000;pointer-events:none;z-index:99999';
    document.documentElement.appendChild(speck);
    let on = false;
    setInterval(() => (speck.style.background = (on = !on) ? '#010101' : '#000'), 33);
  };
  if (document.documentElement) make();
  else addEventListener('DOMContentLoaded', make);
}

export async function dilate(page, K, { touchDot = false } = {}) {
  await page.evaluateOnNewDocument(dilateInPage, K);
  if (touchDot) await page.evaluateOnNewDocument(touchDotInPage);
  const cdp = await page.createCDPSession();
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 / K });
  return cdp;
}

/** Streams screencast frames of `page` into `dir` and records their wall-clock timestamps. */
export async function startCast(page, dir, { quality = 93, nth = 1 } = {}) {
  mkdirSync(dir, { recursive: true });
  const cdp = await page.createCDPSession();
  const index = createWriteStream(join(dir, 'index.tsv'));
  let n = 0;
  let last = 0;
  cdp.on('Page.screencastFrame', (f) => {
    const name = `${String(n++).padStart(6, '0')}.jpg`;
    writeFileSync(join(dir, name), Buffer.from(f.data, 'base64'));
    last = f.metadata.timestamp * 1000;
    index.write(`${name}\t${last.toFixed(1)}\n`);
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  // `nth`: keep one composited frame in `nth` (a dilated page renders far more frames than the video needs).
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality, everyNthFrame: Math.max(1, Math.round(nth)) });
  return {
    get frames() { return n; },
    get lastWallMs() { return last; },
    async stop() {
      await cdp.send('Page.stopScreencast').catch(() => {});
      await new Promise((r) => index.end(r));
    },
  };
}
