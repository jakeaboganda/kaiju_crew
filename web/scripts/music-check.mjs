// Offline measurement of the adaptive soundtrack (src/tv/audio/AdaptiveMusicDirector.ts): stem lock and
// beat clock through repeated bullet-time slow-downs, mix states, vacuum, clipping, loop seam, fallback.
//   node scripts/music-check.mjs      (exit code 1 on any failed check)
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { launch, serveStatic } from './lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = await build({ root: WEB, configFile: false, logLevel: 'silent', build: { write: false, minify: false, lib: { entry: join(WEB, 'src/tv/audio/index.ts'), formats: ['es'], fileName: 'audio' } } });
const code = (Array.isArray(out) ? out[0] : out).output[0].code;
const { server, port } = await serveStatic(join(WEB, 'public'));
const browser = await launch();
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? '  ok  ' : ' FAIL '} ${msg}`); if (!ok) failed++; };
const db = (x) => (x > 0 ? 20 * Math.log10(x) : -200);
try {
  const page = await browser.newPage();
  const problems = [], warnings = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'warn' || m.type() === 'warning') warnings.push(m.text()); });
  await page.goto(`http://127.0.0.1:${port}/blank`).catch(() => undefined);
  await page.evaluate(async (code) => {
    const SR = 48000;
    const { AudioSynth } = await import(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    window.AudioSynth = AudioSynth;
    const q = (t) => (Math.max(1, Math.round((t * SR) / 128)) * 128) / SR;
    /** calls: [time, method, ...args]; `probe` runs with the synth at each call time. */
    window.render = async (seconds, calls, setup, probeAt = []) => {
      const ctx = new OfflineAudioContext(2, seconds * SR, SR);
      const synth = new AudioSynth(ctx);
      await synth.unlock();
      if (setup) setup(ctx, synth); else await synth.prepareMusic();
      const at = new Map();
      for (const [t, name, ...a] of calls) { const k = q(t); at.set(k, [...(at.get(k) ?? []), () => synth[name](...a)]); }
      const probes = [];
      for (const t of probeAt) { const k = q(t); at.set(k, [...(at.get(k) ?? []), () => probes.push([ctx.currentTime, synth.musicDev.getBeatPhase(), synth.musicDev.info()?.rate])]); }
      for (const [t, list] of at) void ctx.suspend(t).then(() => { for (const f of list) f(); void ctx.resume(); });
      const b = await ctx.startRendering();
      return { l: b.getChannelData(0), r: b.getChannelData(1), probes };
    };
    window.level = ({ l, r }, a, b) => {
      let sq = 0, peak = 0;
      const i0 = Math.floor(a * SR), i1 = Math.min(l.length, Math.floor(b * SR));
      for (let i = i0; i < i1; i++) { sq += (l[i] ** 2 + r[i] ** 2) / 2; peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i])); }
      return { rms: Math.sqrt(sq / (i1 - i0)), peak };
    };
    /** Bullet-time turns of `turn` seconds: slow, riser, climax. */
    window.game = (turns, turn, climax, track = 'wave1_razormaw') => {
      const calls = [[0.05, 'setMusic', { scene: 'climax', track }]];
      let t = 1;
      for (let i = 0; i < turns; i++) {
        calls.push([t, 'setMusic', { scene: 'bullet', track }]);
        for (let left = 1.5; left > 0; left -= 0.1) calls.push([t + turn - left, 'setMusic', { scene: 'riser', track, remaining: left * 3 }]);
        t += turn;
        calls.push([t, 'setMusic', { scene: 'climax', track }]);
        t += climax;
      }
      return { calls, end: t };
    };
  }, code);

  // 1. Stem lock: a stem and its own inverse, equal gains in a climax. Any drift stops them cancelling.
  const lock = await page.evaluate(async () => {
    const g = window.game(13, 3, 1);
    const setup = (invert) => (ctx, s) => {
      const n = 48000 * 4.8, a = ctx.createBuffer(2, n, 48000), b = ctx.createBuffer(2, n, 48000);
      for (let c = 0; c < 2; c++) for (let i = 0, x = a.getChannelData(c), y = b.getChannelData(c); i < n; i++) { x[i] = (Math.random() - 0.5) * 0.4; y[i] = invert ? -x[i] : x[i]; }
      s.musicDev.inject({ id: 'wave1_razormaw', bpm: 100, bars: 2, durationSec: 4.8, loopStartSec: 0, stems: { drums: {}, bass: {} } }, { drums: a, bass: b });
    };
    const res = await window.render(Math.ceil(g.end), g.calls, setup(true)), ref = await window.render(Math.ceil(g.end), g.calls, setup(false));
    return { left: window.level(res, g.end - 0.6, g.end - 0.05).rms, ref: window.level(ref, g.end - 0.6, g.end - 0.05).rms };
  });
  check(db(lock.left / lock.ref) < -90, `stems still sample-locked after 13 slow-downs (null test ${db(lock.left / lock.ref).toFixed(0)} dB)`);

  // 2. The beat clock against clicks actually rendered, and the real playback rates.
  const beat = await page.evaluate(async () => {
    const g = window.game(6, 4, 2);
    const setup = (ctx, s) => {
      const b = ctx.createBuffer(2, 48000 * 4, 48000);
      for (let k = 0; k < 8; k++) for (let c = 0; c < 2; c++) for (let i = 0; i < 40; i++) b.getChannelData(c)[k * 24000 + i] = 0.8;
      s.musicDev.inject({ id: 'wave1_razormaw', bpm: 120, bars: 2, durationSec: 4, loopStartSec: 0, stems: { drums: {} } }, { drums: b });
    };
    const probes = Array.from({ length: Math.floor((g.end - 1) / 0.02) }, (_, i) => 0.5 + i * 0.02);
    const r = await window.render(Math.ceil(g.end), g.calls, setup, probes);
    const clicks = [];
    for (let i = 0; i < r.l.length; i++) if (Math.abs(r.l[i]) > 0.15) { clicks.push(i / 48000); i += 9600; }
    // Predicted beat times from the clock's phase wraps.
    const wraps = [];
    for (let i = 1; i < r.probes.length; i++) { const [t0, p0] = r.probes[i - 1], [t1, p1] = r.probes[i]; if (p1 < p0 - 0.5) wraps.push(t0 + ((t1 - t0) * (1 - p0)) / (1 - p0 + p1)); }
    const errs = clicks.filter((t) => t > 0.6 && t < g.end - 0.7).map((t) => t - 0.006).map((t) => Math.min(...wraps.map((w) => Math.abs(w - t)))); // the shared compressor looks ahead 6 ms
    const rateAt = (t) => r.probes.reduce((a, b) => (Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a))[2];
    return { n: errs.length, worst: Math.max(...errs), slow: rateAt(2.2), slowEarly: rateAt(1.2), snap: rateAt(5.06), riser: rateAt(4.95) };
  });
  check(beat.n > 8 && beat.worst < 0.004, `beat clock matches ${beat.n} rendered beats, worst error ${(beat.worst * 1000).toFixed(1)} ms`);
  check(Math.abs(beat.slow - 0.68) < 0.001 && beat.slowEarly > 0.7 && beat.slowEarly < 0.98, `bullet-time eases to ${beat.slow.toFixed(3)}x (${beat.slowEarly.toFixed(2)}x after 0.2 s)`);
  check(beat.riser > 0.83 && Math.abs(beat.snap - 1) < 0.001, `riser reaches ${beat.riser.toFixed(2)}x, climax is at ${beat.snap.toFixed(3)}x within 60 ms`);

  // 3. The real soundtrack in every state, alone and under the loudest thing the game can do.
  console.log('\nstate              rms dB   peak');
  const states = await page.evaluate(async () => {
    const res = {};
    for (const [name, s] of Object.entries({
      hangar: { scene: 'hangar', track: 'hangar' }, 'bullet w1': { scene: 'bullet', track: 'wave1_razormaw' }, 'cannon hold w1': { scene: 'bullet', track: 'wave1_razormaw', cannon: true }, 'climax w1': { scene: 'climax', track: 'wave1_razormaw' },
      'climax w2 redline': { scene: 'climax', track: 'wave2_ironback', redline: true }, 'bullet w3 phase2': { scene: 'bullet', track: 'wave3_kraken', phase2: true }, 'climax w3 phase2': { scene: 'climax', track: 'wave3_kraken', phase2: true, redline: true },
    })) res[name] = window.level(await window.render(6, [[0.05, 'setMusic', s]]), 2, 6);
    const loud = [[0.05, 'setMusicVolume', 1], [0.05, 'setMusic', { scene: 'climax', track: 'wave3_kraken', phase2: true, redline: true }], [0.05, 'setTimeScale', 1, true]];
    for (const [t, ...c] of [[0.5, 'roar', 1], [0.5, 'partBreak'], [0.5, 'hullHit', 1], [0.5, 'railgun'], [0.6, 'chestCannon'], [0.6, 'unleash'], [0.7, 'impact', 1], [1.05, 'gong']]) loud.push([t + 2, ...c]);
    res['PILE-UP, vol 100%'] = window.level(await window.render(6, loud), 0, 6);
    return res;
  });
  for (const [k, s] of Object.entries(states)) console.log(`${k.padEnd(18)} ${db(s.rms).toFixed(1).padStart(6)}  ${s.peak.toFixed(3)}`);
  check(Object.values(states).every((s) => s.peak < 1 && s.rms > 0.003), 'every state is audible and nothing clips');
  check(states['climax w1'].rms > states['bullet w1'].rms * 1.3, `climax opens up ${(db(states['climax w1'].rms) - db(states['bullet w1'].rms)).toFixed(1)} dB over bullet-time`);

  // 4. Silence vacuum on the music, then back.
  const vac = await page.evaluate(async () => {
    const s = { scene: 'climax', track: 'wave1_razormaw' };
    const ref = await window.render(4, [[0.05, 'setMusic', s]]), hit = await window.render(4, [[0.05, 'setMusic', s], [2.5, 'triggerSilenceVacuum', 65]]);
    const r = (a, b) => window.level(hit, a, b).rms / window.level(ref, a, b).rms;
    return { inside: r(2.512, 2.562), after: r(2.7, 3.2) };
  });
  check(db(vac.inside) < -24, `65 ms vacuum pulls the music down ${db(vac.inside).toFixed(0)} dB`);
  check(Math.abs(db(vac.after)) < 1, `and it is back afterwards (${db(vac.after).toFixed(1)} dB)`);

  // 5. No soundtrack at all: silent fallback, one warning.
  const music = () => warnings.filter((w) => !/voice/i.test(w)).length;
  const before = music();
  const quiet = await page.evaluate(async () => {
    const real = window.fetch;
    window.fetch = async () => new Response('', { status: 404 });
    const ctx = new OfflineAudioContext(2, 48000, 48000), s = new window.AudioSynth(ctx);
    await s.unlock();
    for (const track of ['hangar', 'wave1_razormaw', 'wave2_ironback']) { s.setMusic({ scene: 'climax', track }); await new Promise((r) => setTimeout(r, 30)); }
    window.fetch = real;
    return { playing: s.musicDev.playing };
  });
  check(!quiet.playing && music() - before === 1, `missing manifest: ${music() - before} warning, procedural drone stays`);
  check(!problems.length, `no page errors ${problems.slice(0, 2).join(' | ')}`);
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\nMUSIC CHECK FAILED (${failed})` : '\nMUSIC CHECK PASSED');
process.exit(failed ? 1 : 0);
