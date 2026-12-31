// The lobby by ear: a minute of the Ready-Room rendered offline, and every sound a pilot can cause in it.
// Fails on anything that could be heard as hiss, on a level outside the brief, or if the Commander is
// not given room.
//
//   node scripts/lobby-audio.mjs [--wav out-dir]     (exit code 1 on any failed check)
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
  await page.evaluate(async (code) => {
    const SR = 48000;
    const { AudioSynth } = await import(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    const q = (t) => (Math.max(1, Math.round((t * SR) / 128)) * 128) / SR;

    window.render = async (seconds, calls, solo = 'all') => {
      const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
      const synth = new AudioSynth(ctx);
      await synth.unlock();
      await synth.prepareMusic();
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
          for (const [, name, ...args] of list) synth[name](...args);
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
  const check = (ok, msg) => { console.log(`${ok ? '  ok  ' : ' FAIL '} ${msg}`); if (!ok) failed++; };
  if (wavDir) mkdirSync(wavDir, { recursive: true });
  const LOBBY = [[0.02, 'setArena', 'hangar'], [0.02, 'setMusic', { scene: 'lobby', track: 'hangar' }]];
  for (let t = 0.03; t < 62; t += 0.25) LOBBY.push([t, 'setTimeScale', 1, false]);
  const until = (s) => LOBBY.filter((c) => c[0] < s);
  /** Level in dB of what is left above `hz` (4th-order high-pass), over [a, b). */
  await page.evaluate(() => {
    window.above = async (r, hz, a, b) => {
      const n = r.l.length, c = new OfflineAudioContext(2, n, 48000), buf = c.createBuffer(2, n, 48000), s = c.createBufferSource();
      buf.copyToChannel(r.l, 0); buf.copyToChannel(r.r, 1); s.buffer = buf;
      const f = [0.54, 1.31].map((q) => Object.assign(c.createBiquadFilter(), { type: 'highpass' }) && ((x) => ((x.type = 'highpass'), (x.frequency.value = hz), (x.Q.value = 20 * Math.log10(q)), x))(c.createBiquadFilter()));
      s.connect(f[0]).connect(f[1]).connect(c.destination); s.start();
      const o = await c.startRendering();
      return window.stats({ l: o.getChannelData(0), r: o.getChannelData(1) }, a, b).rms;
    };
  });
  const save = (name, wav) => wavDir && writeFileSync(join(wavDir, name + '.wav'), Buffer.from(wav, 'base64'));

  // Rendered side by side; reported in order.
  const bedP = page.evaluate(async (calls) => {
    const r = await window.render(62, calls), parts = [];
    for (let t = 6; t < 60; t += 6) parts.push(window.stats(r, t, t + 6).rms);
    return { all: window.stats(r, 6, 62), parts, hiss: await window.above(r, 500, 6, 62), air: await window.above(r, 2000, 6, 62), wav: window.wav(r) };
  }, LOBBY);
  const NAMES = [['pilotJoin', 1.2], ['servo', 0.4], ['seatLock', 1.6], ['ignition', 2.6]];
  const stings = Object.fromEntries(NAMES.map(([name, seconds]) => [name, page.evaluate(async (calls, name, seconds) => {
      const alone = await window.render(seconds + 0.3, [[0.1, name]]), bed = await window.render(6 + seconds, calls), mix = await window.render(6 + seconds, [...calls, ...(name === 'ignition' ? ['drums', 'bass', 'other'].map((n) => [5.9, 'muteStem', n, true]).concat([[6, 'setMusic', { scene: 'hangar', track: 'hangar' }]]) : []), [6, name]]);
      // Against the bed where the ear, and a TV's speakers, will look for it; the ignition is all bass, and takes most of a second to swell.
      const [hz, from, len] = name === 'ignition' ? [20, 0.7, 0.8] : [150, 0, name === 'servo' ? 0.12 : seconds];
      const part = (r) => window.above(r, hz, 6 + from, 6 + from + len);
      return { ...window.stats(alone, 0.1), air: await window.above(alone, 2000, 0.1, 0.1 + seconds), over: (await part(mix)) / (await part(bed)), left: alone.voicesLeft, mix: window.stats(mix).peak, wav: window.wav(mix) };
    }, until(6 + seconds), name, seconds)]));
  const bed = await bedP;
  save('ready-room', bed.wav);
  console.log(`ready room: ${db(bed.all.rms).toFixed(1)} dB rms, peak ${bed.all.peak.toFixed(2)}, centroid ${bed.all.centroid.toFixed(0)} Hz; six-second windows ${bed.parts.map((x) => db(x).toFixed(1)).join(' ')}`);
  check(db(bed.all.rms) > -18.5 && db(bed.all.rms) < -15.5, `the bed sits at ${db(bed.all.rms).toFixed(1)} dB rms (-16 to -18)`);
  check(db(bed.hiss) < -45 && db(bed.air) < -80, `no hiss: ${db(bed.hiss).toFixed(0)} dB above 500 Hz, ${db(bed.air).toFixed(0)} dB above 2 kHz`);

  const was = await page.evaluate(async (calls) => {
    const r = await window.render(12, calls.map((c) => (c[1] === 'setMusic' ? [c[0], 'setMusic', { scene: 'hangar', track: 'hangar' }] : c)));
    return { hiss: await window.above(r, 500, 4, 12), air: await window.above(r, 2000, 4, 12) };
  }, until(12));
  console.log(`       for comparison, the hangar mix that used to play here: ${db(was.hiss).toFixed(0)} dB above 500 Hz, ${db(was.air).toFixed(0)} dB above 2 kHz`);

  // The Commander speaks: only the bed is measured, so his own line is turned down.
  const duck = await page.evaluate(async (calls) => {
    const say = [[7.9, 'setVoiceVolume', 0], [8, 'transmit', 'briefing_1']];
    const ref = await window.render(24, calls), r = await window.render(24, [...calls, ...say]);
    const at = (a, b) => window.stats(r, a, b).rms / window.stats(ref, a, b).rms;
    let step = 0;
    for (let i = Math.floor(7.9 * 48000); i < 9 * 48000; i++) step = Math.max(step, Math.abs(r.l[i] - r.l[i - 1]));
    return { under: at(9, 10.5), after: at(22.5, 24), step };
  }, until(24));
  check(db(duck.under) < -4, `the bed drops ${(-db(duck.under)).toFixed(1)} dB under the Commander, without a click (largest step ${duck.step.toFixed(3)})`);
  check(Math.abs(db(duck.after)) < 1 && duck.step < 0.05, `and comes back (${db(duck.after).toFixed(1)} dB)`);

  console.log('\nsound        peak  over the bed  centroid   above 2 kHz');
  for (const [name, seconds] of NAMES) {
    const s = await stings[name];
    save(name, s.wav);
    console.log(`${name.padEnd(11)} ${s.peak.toFixed(2).padStart(5)}  ${db(s.over).toFixed(1).padStart(9)} dB  ${s.centroid.toFixed(0).padStart(6)} Hz  ${db(s.air).toFixed(0).padStart(8)} dB`);
    check(s.centroid < 700 && db(s.air) < -50 && s.mix < 0.88 && !s.left && db(s.over) > (name === 'ignition' ? 1 : 3), `${name}: heard over the bed, warm, no harsh top, no limiter`);
  }
  const gone = await page.evaluate(async (calls) => {
    const r = await window.render(14, [...calls, [8, 'muteStem', 'drums', true], [8, 'muteStem', 'bass', true], [8, 'muteStem', 'other', true], [8, 'setMusic', { scene: 'hangar', track: 'hangar' }]]);
    let step = 0;
    for (let i = 8 * 48000 - 100; i < 9 * 48000; i++) step = Math.max(step, Math.abs(r.l[i] - r.l[i - 1]));
    return { half: window.stats(r, 8.3, 8.7).rms, end: window.stats(r, 12, 14).rms, step };
  }, until(8));
  check(db(gone.end) < -40 && gone.step < 0.05, `the pad fades out on launch (${db(gone.half).toFixed(0)} dB after half a second, ${db(gone.end).toFixed(0)} dB after four)`);
  check(problems.length === 0, `no page errors ${problems.slice(0, 2).join(' | ')}`);
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\nLOBBY AUDIO FAILED (${failed})` : '\nLOBBY AUDIO PASSED');
process.exit(failed ? 1 : 0);
