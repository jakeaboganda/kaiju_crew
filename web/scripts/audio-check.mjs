// Headless measurement of the TV sound engine (src/tv/audio). Bundles the engine on its own, renders
// every public sound through an OfflineAudioContext in headless Chrome and reports level and spectrum,
// then checks the pre-impact vacuum, the bullet-time filter and voice cleanup.
//
//   node scripts/audio-check.mjs [--wav out-dir]     (exit code 1 on any failed check)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { launch, serveStatic } from './lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wavDir = process.argv.includes('--wav') ? resolve(process.argv[process.argv.indexOf('--wav') + 1]) : null;

const out = await build({
  root: WEB, configFile: false, logLevel: 'silent',
  build: { write: false, minify: false, lib: { entry: join(WEB, 'src/tv/audio/index.ts'), formats: ['es'], fileName: 'audio' } },
});
const code = (Array.isArray(out) ? out[0] : out).output[0].code;

// Each entry: [label, seconds, calls...]; a call is [time, method, ...args].
const SOUNDS = [
  ['slash', 1.5, [0.1, 'slash']],
  ['missiles', 1.8, [0.1, 'missiles']],
  ['railgun', 2.2, [0.1, 'railgun']],
  ['impact(0.3)', 1.5, [0.1, 'impact', 0.3]],
  ['impact(1)', 2, [0.1, 'impact', 1]],
  ['stomp(1)', 2, [0.1, 'stomp', 1]],
  ['jet(0.95)', 2, [0.1, 'jet', 0.95]],
  ['partBreak', 3.5, [0.1, 'partBreak']],
  ['chargeWhine(1.8)', 2.6, [0.1, 'chargeWhine', 1.8]],
  ['shield', 1.5, [0.1, 'shield']],
  ['perfectBlock', 4, [0.1, 'perfectBlock']],
  ['gong', 4, [0.1, 'gong']],
  ['vent', 1.8, [0.1, 'vent']],
  ['emp', 2, [0.1, 'emp']],
  ['flick', 0.6, [0.1, 'flick']],
  ['roar(0.5)', 2.6, [0.1, 'roar', 0.5]],
  ['roar(1)', 3, [0.1, 'roar', 1]],
  ...['blade_arm', 'aegis', 'artillery', 'thrusters', 'reactor', 'bridge'].map((s) => [`weapon ${s}`, 2.6, [0.1, 'weapon', s, 0.5], [0.6, 'weaponHit', s]]),
  ...['razormaw', 'trench_hound', 'ironback', 'volt_shrike', 'kraken_zero'].flatMap((s) => ['chip', 'break', 'core', 'death'].map((x) => [`${s} ${x}`, 3.2, [0.05, 'be', s], [0.1, 'creature', x]])),
  ...['razormaw', 'trench_hound', 'ironback', 'volt_shrike', 'kraken_zero'].map((s) => [`threat ${s}`, 1.6, [0.05, 'be', s], [0.1, 'threat', 0.6]]),
  ...['claw', 'quake', 'mortar', 'thunder', 'beam', 'lash'].map((s) => [`loose ${s}`, 2.4, [0.1, 'loose', s], [0.4, 'landed']]),
  ['feedAlly', 1.6, [0.1, 'feedAlly']],
  ['targetLock', 2, [0.1, 'targetLock']],
  ['sprayBooth', 1.2, [0.1, 'sprayBooth']],
  ['stageChime(0)', 0.6, [0.1, 'stageChime', 0]],
  ['stageChime(5)', 0.6, [0.1, 'stageChime', 5]],
  ['unleash', 3, [0.1, 'unleash']],
  ['timeSnap', 2, [0.1, 'timeSnap']],
  ['climax', 3, [0.1, 'climax']],
  ['hullHit(1)', 3, [0.1, 'hullHit', 1]],
  ['redline', 2.6, [0.1, 'redline']],
  ['cannonReady', 3, [0.1, 'cannonReady']],
  ['chestCannon', 4.5, [0.1, 'chestCannon']],
  ['tick', 0.5, [0.1, 'tick']],
  ['bolt', 0.8, [0.1, 'bolt']],
  ['fanfare(true)', 5.5, [0.1, 'fanfare', true]],
  ['fanfare(false)', 5.5, [0.1, 'fanfare', false]],
  // Worst case for the limiter: the loudest things in the game on the same frame, in full combat.
  ['PILE-UP', 5, [0.05, 'setTimeScale', 1, true], [0.5, 'roar', 1], [0.5, 'partBreak'], [0.5, 'hullHit', 1], [0.5, 'railgun'], [0.6, 'chestCannon'], [0.6, 'unleash'], [0.7, 'impact', 1], [1.05, 'gong']],
];

const { server, port } = await serveStatic(join(WEB, 'public'));
const browser = await launch();
let failed = 0;
try {
  const page = await browser.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_NETWORK_CHANGED/.test(m.text()) && !/favicon|\/blank/.test(m.location()?.url ?? '')) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('response', (r) => { if (r.status() >= 400 && !/\/(blank|favicon\.ico)$/.test(r.url())) problems.push(`HTTP ${r.status()} ${r.url()}`); });
  await page.goto(`http://127.0.0.1:${port}/blank`).catch(() => undefined);
  // A recipe that throws leaves its context suspended for good: say so instead of waiting for it.
  const broken = new Promise((_, no) => page.on('pageerror', (e) => no(e)));
  broken.catch(() => undefined);
  await page.evaluate(async (code) => {
    const SR = 44100;
    const { AudioSynth } = await import(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    const q = (t) => (Math.max(1, Math.round((t * SR) / 128)) * 128) / SR;

    window.render = async (seconds, calls, solo = 'all') => {
      const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
      const synth = new AudioSynth(ctx);
      await synth.unlock();
      synth.debugSolo(solo);
      const groups = new Map();
      for (const c of calls) {
        const t = q(c[0]);
        if (!groups.has(t)) groups.set(t, []);
        groups.get(t).push(c);
      }
      let maxVoices = 0;
      for (const [t, list] of groups) {
        void ctx.suspend(t).then(() => {
          for (const [, name, ...args] of list) name === 'be' ? (synth.species = args[0]) : synth[name](...args);
          maxVoices = Math.max(maxVoices, synth.voiceCount);
          void ctx.resume();
        });
      }
      const buf = await ctx.startRendering();
      await new Promise((r) => setTimeout(r, 30));
      return { l: buf.getChannelData(0), r: buf.getChannelData(1), maxVoices, voicesLeft: synth.voiceCount };
    };

    const fft = (re, im) => {
      const n = re.length;
      for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
      }
      for (let len = 2; len <= n; len <<= 1) {
        const ang = (-2 * Math.PI) / len;
        for (let i = 0; i < n; i += len) {
          for (let k = 0; k < len / 2; k++) {
            const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
            const a = i + k, b = a + len / 2;
            const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
            re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          }
        }
      }
    };

    /** Level and Welch-averaged spectrum stats of [t0, t1). */
    window.stats = ({ l, r }, t0 = 0, t1 = Infinity) => {
      const a = Math.floor(t0 * SR), b = Math.min(l.length, Math.floor(t1 * SR));
      let peak = 0, sq = 0;
      const mono = new Float32Array(b - a);
      for (let i = a; i < b; i++) {
        peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
        sq += (l[i] * l[i] + r[i] * r[i]) / 2;
        mono[i - a] = (l[i] + r[i]) / 2;
      }
      const N = 8192;
      const pow = new Float64Array(N / 2);
      for (let o = 0; o + N <= Math.max(N, mono.length); o += N / 2) {
        const re = new Float64Array(N), im = new Float64Array(N);
        for (let i = 0; i < N; i++) re[i] = (mono[o + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
        fft(re, im);
        for (let i = 0; i < N / 2; i++) pow[i] += re[i] * re[i] + im[i] * im[i];
      }
      let total = 0, low = 0, sub = 0, hi = 0, cen = 0;
      for (let i = 1; i < N / 2; i++) {
        const hz = (i * SR) / N;
        total += pow[i];
        cen += pow[i] * hz;
        if (hz < 200) low += pow[i];
        if (hz < 70) sub += pow[i];
        if (hz > 2000) hi += pow[i];
      }
      return { peak, rms: Math.sqrt(sq / Math.max(1, b - a)), centroid: total ? cen / total : 0, low: total ? low / total : 0, sub: total ? sub / total : 0, hi: total ? hi / total : 0 };
    };

    window.wav = ({ l, r }) => {
      const n = l.length;
      const v = new DataView(new ArrayBuffer(44 + n * 4));
      const s = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
      s(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
      v.setUint32(24, SR, true); v.setUint32(28, SR * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, n * 4, true);
      for (let i = 0; i < n; i++) { v.setInt16(44 + i * 4, Math.round(Math.max(-1, Math.min(1, l[i])) * 32767), true); v.setInt16(46 + i * 4, Math.round(Math.max(-1, Math.min(1, r[i])) * 32767), true); }
      const u = new Uint8Array(v.buffer);
      let str = '';
      for (let i = 0; i < u.length; i += 0x8000) str += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
      return btoa(str);
    };
  }, code);

  const db = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
  const f = (x, w, d = 0) => x.toFixed(d).padStart(w);
  const check = (ok, msg) => { console.log(`${ok ? '  ok  ' : ' FAIL '} ${msg}`); if (!ok) failed++; };

  // ---- every public sound --------------------------------------------------------------------
  if (wavDir) mkdirSync(wavDir, { recursive: true });
  console.log('                    ------------- full mix -------------   --- non-sub half ---  sub half');
  console.log('sound               peak   peak dB  rms dB  centroid  <200Hz   rms dB  centroid  >2kHz    rms dB  voices');
  let worstPeak = 0;
  // Six at a time, each in a context of its own: the numbers are the same, the wait is not.
  const jobs = new Map();
  const measure = ([label, seconds, ...calls]) => page.evaluate(async (seconds, calls, wantWav) => {
      const r = await window.render(seconds, calls);
      const main = window.stats(await window.render(seconds, calls, 'main'));
      const sub = window.stats(await window.render(seconds, calls, 'sub'));
      return { ...window.stats(r), main, subRms: sub.rms, maxVoices: r.maxVoices, voicesLeft: r.voicesLeft, wav: wantWav ? window.wav(r) : null };
    }, seconds, calls, !!wavDir);
  let next = 0;
  const done = Promise.all(Array.from({ length: 6 }, async () => { while (next < SOUNDS.length) { const s = SOUNDS[next++]; jobs.set(s, await measure(s)); } }));
  await Promise.race([done, broken]);
  for (const entry of SOUNDS) {
    const [label] = entry, s = jobs.get(entry);
    worstPeak = Math.max(worstPeak, s.peak);
    console.log(`${label.padEnd(18)} ${f(s.peak, 6, 3)}  ${f(db(s.peak), 7, 1)}  ${f(db(s.rms), 6, 1)}  ${f(s.centroid, 6)}Hz  ${f(s.low * 100, 5)}%  ${f(db(s.main.rms), 7, 1)}  ${f(s.main.centroid, 6)}Hz  ${f(s.main.hi * 100, 4)}%  ${f(db(s.subRms), 8, 1)}  ${f(s.maxVoices, 4)}${s.voicesLeft ? `  (${s.voicesLeft} voices not released)` : ''}`);
    if (s.peak >= 1) failed++;
    if (s.voicesLeft) failed++;
    if (wavDir) writeFileSync(join(wavDir, label.replace(/[^\w]+/g, '_') + '.wav'), Buffer.from(s.wav, 'base64'));
  }
  console.log('');
  check(worstPeak <= 0.9, `the limiter stays idle (it starts to bend at 0.88): worst peak ${worstPeak.toFixed(3)}`);
  check(worstPeak < 1, `no clipping: worst peak ${worstPeak.toFixed(3)} (${db(worstPeak).toFixed(1)} dBFS)`);

  // ---- pre-impact vacuum ---------------------------------------------------------------------
  // A busy bed (combat ambience + a roar in full cry), then a big hit at T. Rendered with and without
  // the hit, non-sub and sub halves separately; the hit's own body only starts at T + 65 ms.
  const T = 0.8;
  const bed = [[0.05, 'setArena', 'harbor'], [0.05, 'setTimeScale', 1, true], [0.1, 'roar', 1], [0.1, 'chargeWhine', 2]];
  const win = [T + 0.014, T + 0.062]; // inside the vacuum, clear of the duck ramps and compressor look-ahead
  console.log('\nvacuum (65 ms)       non-sub drop   sub change   body lands');
  for (const name of ['preImpact', 'partBreak', 'perfectBlock', 'gong']) {
    const r = await page.evaluate(async (bed, name, T, win) => {
      const out = {};
      for (const solo of ['main', 'sub']) {
        const ref = window.stats(await window.render(1.6, bed, solo), ...win);
        const hitR = await window.render(1.6, [...bed, [T, name]], solo);
        out[solo] = window.stats(hitR, ...win).rms / ref.rms;
        if (solo === 'sub') {
          // First sample after T where the sub half rises well clear of the bed.
          const refFull = await window.render(1.6, bed, solo);
          let land = -1;
          for (let i = Math.floor(T * 44100); i < hitR.l.length; i++) if (Math.abs(hitR.l[i] - refFull.l[i]) > 0.02) { land = i / 44100 - T; break; }
          out.land = land;
        }
      }
      return out;
    }, bed, name, T, win);
    console.log(`${name.padEnd(18)} ${f(db(r.main), 9, 1)} dB ${f(db(r.sub), 9, 1)} dB   ${r.land < 0 ? '      —' : f(r.land * 1000, 5) + ' ms'}`);
    check(Math.abs(db(r.main) + 24) < 3, `${name}: non-sub ducked ${db(r.main).toFixed(1)} dB (target -24 ±3)`);
    check(Math.abs(db(r.sub)) < 1.5, `${name}: sub bus untouched (${db(r.sub).toFixed(1)} dB)`);
    if (name !== 'preImpact') check(r.land > 0.055 && r.land < 0.085, `${name}: slam lands ${(r.land * 1000).toFixed(0)} ms after the call`);
  }
  {
    // chestCannon schedules its vacuum over the last 65 ms of its own 0.45 s charge.
    const r = await page.evaluate(async (bed, T) => {
      const w = [T + 0.385 + 0.014, T + 0.385 + 0.062];
      // Reference = the same call with the duck defeated is not available, so compare against the
      // 48 ms just before the vacuum instead.
      const h = await window.render(2, [...bed, [T, 'chestCannon']], 'main');
      return window.stats(h, ...w).rms / window.stats(h, T + 0.385 - 0.055, T + 0.385 - 0.005).rms;
    }, bed, T);
    console.log(`${'chestCannon'.padEnd(18)} ${f(db(r), 9, 1)} dB (vs the 50 ms before the vacuum, charge still rising)`);
    check(db(r) < -16, `chestCannon: non-sub ducked ${db(r).toFixed(1)} dB before the slam`);
  }

  // ---- bullet-time filter, tension swell, climax open ----------------------------------------------
  const calls = [[0.05, 'setArena', 'harbor'], [0.05, 'setTimeScale', 1, true]];
  for (let t = 2; t < 9; t += 0.04) calls.push([t, 'setTimeScale', 0.12, true]);
  for (let t = 6; t < 9; t += 0.04) calls.push([t, 'setTension', (t - 6) / 3]);
  // No unleash() here: the filter has to open on the timescale snap alone.
  calls.push([9, 'setTimeScale', 1, true]);
  for (let t = 9.04; t < 10.9; t += 0.04) calls.push([t, 'setTimeScale', 1, true]);
  const bt = await page.evaluate(async (calls) => {
    const main = await window.render(11, calls, 'main');
    const all = await window.render(11, calls, 'all');
    const w = (r, a, b) => window.stats(r, a, b);
    return {
      full: w(main, 1, 2), slow: w(main, 4, 6), early: w(main, 6, 7), late: w(main, 8, 9), open: w(main, 9.02, 9.12), after: w(main, 10, 11),
      pulse: w(await window.render(11, calls, 'sub'), 4, 6), peak: w(all).peak,
    };
  }, calls);
  console.log('\nbullet-time scene (non-sub half)   rms dB  centroid Hz  <200Hz  >2kHz');
  for (const [label, s] of [['full speed, combat 1-2 s', bt.full], ['bullet-time 4-6 s', bt.slow], ['tension k 0-0.33', bt.early], ['tension k 0.67-1', bt.late], ['scale snaps to 1: 9.02-9.12 s', bt.open], ['full speed again 10-11 s', bt.after]]) {
    console.log(`${label.padEnd(34)} ${f(db(s.rms), 6, 1)}  ${f(s.centroid, 11)}  ${f(s.low * 100, 5)}%  ${f(s.hi * 100, 4)}%`);
  }
  console.log(`${'reactor pulse (sub half) 4-6 s'.padEnd(34)} ${f(db(bt.pulse.rms), 6, 1)}  ${f(bt.pulse.centroid, 11)}`);
  check(bt.slow.hi < bt.full.hi * 0.25, `bullet-time closes the top end (>2 kHz share ${(bt.full.hi * 100).toFixed(1)}% -> ${(bt.slow.hi * 100).toFixed(2)}%)`);
  check(bt.late.rms > bt.early.rms * 1.5, `tension swell rises (${db(bt.early.rms).toFixed(1)} -> ${db(bt.late.rms).toFixed(1)} dB)`);
  const hiE = (x) => x.rms * x.rms * x.hi;
  check(hiE(bt.open) > hiE(bt.after) * 0.5, `filter fully open within 20-120 ms of the scale snapping to 1 (>2 kHz energy ${(10 * Math.log10(hiE(bt.open) / hiE(bt.after))).toFixed(1)} dB re. open, ${(10 * Math.log10(hiE(bt.slow) / hiE(bt.after))).toFixed(1)} dB in bullet-time)`);
  check(bt.pulse.rms > 0.01 && bt.pulse.centroid < 80, 'reactor pulse present on the sub bus');
  check(bt.peak < 1, `scene peak ${bt.peak.toFixed(3)}`);

  // ---- reverb per arena -------------------------------------------------------------------------------
  console.log('\nreverb tail of impact(1): rms dB 0.8-1.6 s after the hit / centroid');
  for (const arena of ['harbor', 'city', 'caldera', 'hangar']) {
    const s = await page.evaluate(async (arena) => window.stats(await window.render(2.2, [[0.05, 'setArena', arena], [0.1, 'impact', 1]], 'main'), 0.9, 1.7), arena);
    console.log(`${arena.padEnd(10)} ${f(db(s.rms), 7, 1)} dB  ${f(s.centroid, 6)} Hz`);
  }

  // ---- live AudioContext smoke test ---------------------------------------------------------------
  // The real-time path: unlock, fire every public method, and make sure every voice tears itself down.
  const live = await page.evaluate(async (code) => {
    const { AudioSynth } = await import(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    const a = new AudioSynth();
    a.slash(); // before unlock: must be a silent no-op
    await a.unlock();
    const running = a.running;
    a.setArena('volcanic_caldera');
    a.setTimeScale(0.1, true);
    a.setTension(0.5);
    const calls = [['slash'], ['missiles'], ['railgun'], ['impact', 1], ['stomp', 1], ['preImpact'], ['partBreak'], ['chargeWhine', 1.2], ['shield'], ['perfectBlock'], ['gong'], ['vent'], ['emp'],
      ['flick'], ['roar', 1], ['stageChime', 2], ['unleash'], ['timeSnap'], ['camSwitch'], ['climax'], ['hullHit', 1], ['redline'], ['cannonReady'], ['chestCannon'], ['tick'], ['bolt'], ['fanfare', true]];
    let peakVoices = 0;
    for (const [name, ...args] of calls) { a[name](...args); peakVoices = Math.max(peakVoices, a.voiceCount); await new Promise((r) => setTimeout(r, 40)); }
    for (let i = 0; i < 80; i++) a.impact(0.5); // spam: rate gate + voice cap
    peakVoices = Math.max(peakVoices, a.voiceCount);
    a.setTimeScale(1, true);
    a.setMuted(true);
    await new Promise((r) => setTimeout(r, 6500));
    return { running, peakVoices, left: a.voiceCount, muted: a.muted };
  }, code);
  console.log('');
  check(live.running, 'live AudioContext runs after unlock()');
  check(live.peakVoices <= 18, `voice cap holds (peak ${live.peakVoices} of 18)`);
  check(live.left === 0, `all voices released after the sounds end (${live.left} left)`);

  check(problems.length === 0, `no console errors or failed requests${problems.length ? ': ' + problems.join(' | ') : ''}`);
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\nAUDIO CHECK FAILED (${failed})` : '\nAUDIO CHECK PASSED');
process.exit(failed ? 1 : 0);
