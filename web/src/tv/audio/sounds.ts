// Sound recipes. Every one is layered from the Kit's blocks: sub body + noise through inharmonic
// resonators + reverb. No bare oscillator ever reaches a bus.
import { BEAM, LATCH, PLATE, SLAB } from './dsp';
import type { Kit, Voice } from './voices';

type Recipe = (k: Kit, t: number, ...a: number[]) => void;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** Blade through armour: a short steel shriek, the cut air, a low body knock. */
const slash: Recipe = (k, t) => {
  const v = k.voice('direct', 0.35, 0.75);
  k.scrape(v, t, { dur: 0.2, base: 610, ratios: BEAM, q: 14, decay: 0.2, peak: 0.5, glide: 1.5, rasp: [140, 60], attack: 0.01, tilt: 0.85 });
  k.burst(v, t, { color: 'white', type: 'bandpass', dur: 0.14, peak: 0.3, f0: 3800, f1: 900, q: 1.1 });
  k.metal(v, t + 0.03, { base: 420, ratios: PLATE, q: 22, decay: 0.45, peak: 0.16, tilt: 0.85 });
  k.sub(v, t, 78, 40, 0.16, 0.45);
  k.commit(v);
};

/** Thruster ignition: a low thump, then a roar of pressure that climbs with the run. */
const dash: Recipe = (k, t) => {
  const v = k.voice('direct', 0.4);
  k.sub(v, t, 62, 34, 0.3, 0.55);
  k.burst(v, t, { color: 'brown', type: 'bandpass', dur: 0.55, peak: 0.6, f0: 180, f1: 720, q: 0.7, attack: 0.05 });
  k.burst(v, t + 0.02, { color: 'white', type: 'bandpass', dur: 0.42, peak: 0.09, f0: 1500, f1: 2600, q: 0.8, attack: 0.06 });
  k.commit(v);
};

/** Jetpack: the igniters catch, then the bells roar for as long as they carry the weight, and cut. */
const jet: Recipe = (k, t, seconds = 0.8) => {
  const v = k.voice('direct', 0.42), d = Math.max(0.35, seconds);
  k.sub(v, t, 74, 36, 0.34, 0.6);
  k.burst(v, t, { color: 'white', type: 'bandpass', dur: 0.09, peak: 0.16, f0: 2400, f1: 900, q: 0.9, attack: 0.004 });
  k.burst(v, t, { color: 'brown', type: 'bandpass', dur: d + 0.15, peak: 0.62, f0: 520, f1: 210, q: 0.6, attack: 0.04 });
  k.burst(v, t + 0.02, { color: 'pink', type: 'bandpass', dur: d, peak: 0.13, f0: 1700, f1: 800, q: 0.7, attack: 0.05 });
  // The braking burn, just before it touches down.
  k.burst(v, t + d * 0.55, { color: 'brown', type: 'bandpass', dur: d * 0.5, peak: 0.42, f0: 240, f1: 560, q: 0.7, attack: 0.08 });
  k.commit(v);
};

/** A helicopter a long way up, through its own airframe, gone by the end. */
const rotor: Recipe = (k, t, seconds = 2.6) => {
  const v = k.voice('world', 0.3);
  const g = k.gain(0);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(0.75, t + 0.25);
  g.gain.setValueAtTime(0.75, t + seconds * 0.55);
  g.gain.exponentialRampToValueAtTime(0.002, t + seconds);
  g.connect(v.out);
  // Blade slap, 11 a second, over the turbine.
  for (let at = 0; at < seconds; at += 1 / 11) k.burst(v, t + at, { color: 'brown', type: 'lowpass', dur: 0.075, peak: 0.6, f0: 330, f1: 90, attack: 0.006 }, g);
  k.burst(v, t, { color: 'pink', type: 'bandpass', dur: seconds, peak: 0.07, f0: 760, f1: 620, q: 2.4, attack: 0.2 }, g);
  k.commit(v);
};

/** Machines falling out of the cloud: air tearing, lower and louder as they come. */
const dropIn: Recipe = (k, t, seconds = 1.1) => {
  const v = k.voice('direct', 0.5);
  k.burst(v, t, { color: 'pink', type: 'bandpass', dur: seconds, peak: 0.3, f0: 2300, f1: 380, q: 1.1, attack: seconds * 0.75 });
  k.burst(v, t, { color: 'brown', type: 'bandpass', dur: seconds, peak: 0.62, f0: 160, f1: 420, q: 0.7, attack: seconds * 0.8 });
  k.commit(v);
};

/** Pressure let go: plates off a boiling chest, then two slow beats of what was behind them. */
const coreOpen: Recipe = (k, t) => {
  const v = k.voice('direct', 0.6);
  k.burst(v, t, { color: 'white', type: 'highpass', dur: 0.8, peak: 0.16, f0: 2100, attack: 0.01 });
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.9, peak: 0.9, f0: 900, f1: 90, attack: 0.004 });
  for (const at of [0.45, 0.68, 1.3, 1.53]) k.sub(v, t + at, 58, 34, 0.26, at % 0.85 < 0.5 ? 0.9 : 0.6, 0.01);
  k.commit(v);
};

/** Steel on steel under load: two scrapes beating against each other over a straining low end. */
const grind: Recipe = (k, t, seconds = 0.45) => {
  const v = k.voice('direct', 0.45);
  k.scrape(v, t, { dur: seconds, base: 173, ratios: BEAM, q: 18, decay: 0.4, peak: 0.34, glide: 1.25, rasp: [34, 58] });
  k.scrape(v, t + 0.03, { dur: seconds, base: 412, ratios: PLATE, q: 26, decay: 0.3, peak: 0.13, glide: 0.86, rasp: [71, 49] });
  k.sub(v, t, 44, 38, seconds + 0.1, 0.5, 0.04);
  k.commit(v);
};

/** Four staggered launches: tube thump, pressure hiss, motor roar pulling away. */
const missiles: Recipe = (k, t) => {
  const v = k.voice('direct', 0.4);
  for (let i = 0; i < 4; i++) {
    const at = t + i * 0.055;
    k.burst(v, at, { color: 'brown', type: 'bandpass', dur: 0.38, peak: 0.55, f0: 260 + i * 40, f1: 950, q: 0.9, attack: 0.03 });
    k.burst(v, at, { color: 'white', type: 'bandpass', dur: 0.2, peak: 0.1, f0: 2400, f1: 1200, q: 0.8, attack: 0.01 });
    k.sub(v, at, 68 - i * 3, 38, 0.14, 0.4);
  }
  k.commit(v);
};

/** Magnetic rail discharge: a crack, a gut punch, the barrel ringing, a rolling dark tail. */
const railgun: Recipe = (k, t) => {
  const v = k.voice('direct', 0.6);
  k.burst(v, t, { color: 'white', type: 'highpass', dur: 0.03, peak: 0.6, f0: 1500, attack: 0.001 });
  k.metal(v, t, { base: 173, ratios: BEAM, q: 30, decay: 0.9, peak: 0.26, strike: 0.02, glide: 0.94 });
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.55, peak: 0.9, f0: 3200, f1: 160 });
  k.sub(v, t, 96, 30, 0.5, 0.95);
  k.commit(v);
};

/** Heavy hit, `power` 0..1: sub drop, concrete/steel thud, a plate ring that grows with power. */
const impact: Recipe = (k, t, power = 0.5) => {
  const p = clamp01(power);
  const v = k.voice('direct', 0.25 + p * 0.35, 0.5 + p * 0.5);
  k.sub(v, t, 62 + p * 30, 33, 0.3 + p * 0.35, 0.55 + p * 0.45);
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.14 + p * 0.14, peak: 0.6 + p * 0.5, f0: 1700 + p * 900, f1: 180 });
  k.metal(v, t, { base: 132 - p * 30, ratios: SLAB, q: 9, decay: 0.2 + p * 0.3, peak: 0.12 + p * 0.2, color: 'pink' });
  if (p > 0.55) k.metal(v, t, { base: 205, ratios: PLATE, q: 24, decay: 0.5 + p * 0.5, peak: 0.1 * p, tilt: 0.75 });
  k.commit(v);
};

/** Titan footfall. */
const stomp: Recipe = (k, t, power = 0.6) => {
  const p = clamp01(power);
  const v = k.voice('direct', 0.3 + p * 0.2);
  k.sub(v, t, 56 + p * 12, 29, 0.42 + p * 0.25, 0.6 + p * 0.4, 0.012);
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.22 + p * 0.15, peak: 0.7 + p * 0.3, f0: 800, f1: 110, attack: 0.008 });
  k.metal(v, t, { base: 74, ratios: SLAB, q: 7, decay: 0.3, peak: 0.2 + p * 0.1, color: 'brown', strike: 0.03 });
  // Loose rubble settling after the weight comes down.
  for (let i = 0; i < 3; i++) k.burst(v, t + 0.09 + k.rng() * 0.25, { color: 'pink', type: 'bandpass', dur: 0.05, peak: 0.07 * p, f0: 500 + k.rng() * 900, q: 2 });
  k.commit(v);
};

/** The slam that follows a silence vacuum: full-range sub, huge plate, concrete, long tail. */
function slam(k: Kit, t: number, o: { base: number; sub: [number, number, number]; ring: number; level?: number }) {
  const v = k.voice('direct', 0.75, o.level ?? 1);
  k.sub(v, t, o.sub[0], o.sub[1], o.sub[2], 1.15, 0.004);
  k.burst(v, t, { color: 'white', type: 'highpass', dur: 0.025, peak: 0.55, f0: 900, attack: 0.001 });
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.5, peak: 1.2, f0: 4200, f1: 150 });
  k.metal(v, t, { base: o.base, ratios: PLATE, q: 38, decay: o.ring, peak: 0.3, strike: 0.03, tilt: 0.82, glide: 0.97 });
  k.metal(v, t, { base: o.base * 0.5, ratios: BEAM, q: 16, decay: o.ring * 0.6, peak: 0.22, color: 'pink', strike: 0.05 });
  k.commit(v);
  return v;
}

/** Armour torn off: slam, then the plate screaming as it shears and concrete coming down. */
const partBreak: Recipe = (k, t) => {
  slam(k, t, { base: 87, sub: [98, 27, 1.3], ring: 2.2 });
  const v = k.voice('direct', 0.6);
  k.scrape(v, t + 0.03, { dur: 0.75, base: 310, ratios: PLATE, q: 20, decay: 0.75, peak: 0.34, glide: 0.55, rasp: [62, 21], attack: 0.04 });
  for (let i = 0; i < 7; i++) {
    const at = t + 0.1 + k.rng() * 0.7;
    k.burst(v, at, { color: 'brown', type: 'lowpass', dur: 0.09 + k.rng() * 0.1, peak: 0.4, f0: 700 + k.rng() * 1500, f1: 200 });
    if (i % 2 === 0) k.metal(v, at, { base: 380 + k.rng() * 500, ratios: BEAM, q: 18, decay: 0.18, peak: 0.07 });
  }
  k.commit(v);
};

/** Perfect Block: the whole shield face struck like a hull plate, long steel ring. */
const parry: Recipe = (k, t) => {
  slam(k, t, { base: 73, sub: [84, 36, 1.4], ring: 2.9 });
  const v = k.voice('direct', 0.7);
  k.metal(v, t, { base: 611, ratios: PLATE, q: 60, decay: 1.6, peak: 0.07, tilt: 0.7 });
  k.scrape(v, t + 0.02, { dur: 0.5, base: 149, ratios: BEAM, q: 26, decay: 0.5, peak: 0.16, glide: 0.9, rasp: [38, 24] });
  k.commit(v);
};

/** Enemy part charging: an unstable low hum with a bowed-metal strain climbing over it. */
const chargeWhine: Recipe = (k, t, seconds = 1.6) => {
  const v = k.voice('world', 0.4);
  k.brass(v, t, { freqs: [43.7, 65.9], dur: seconds, attack: seconds * 0.85, peak: 0.5, lp: [170, 760, 300], glide: 1.32, drive: 3, flutter: [5, 19] });
  k.scrape(v, t, { dur: seconds, base: 196, ratios: PLATE, q: 34, decay: seconds, peak: 0.3, glide: 1.7, rasp: [17, 46], attack: seconds * 0.7 });
  const o = k.voice('direct');
  k.sub(o, t, 37, 55, seconds * 0.2, 0.45, seconds * 0.8);
  k.commit(v);
  k.commit(o);
};

/** Shield takes a hit and holds: damped plate, actuator hiss, short body knock. */
const shield: Recipe = (k, t) => {
  const v = k.voice('direct', 0.3, 0.65);
  k.metal(v, t, { base: 188, ratios: PLATE, q: 14, decay: 0.4, peak: 0.26, strike: 0.02, tilt: 0.75 });
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.12, peak: 0.5, f0: 1200, f1: 200 });
  k.hiss(v, t + 0.04, 0.28, 0.1, 2600, 1300);
  k.sub(v, t, 72, 46, 0.22, 0.45);
  k.commit(v);
};

/** Coolant vent: valve clunk, then a long pneumatic release with steam weight under it. */
const vent: Recipe = (k, t) => {
  const v = k.voice('direct', 0.25, 0.65);
  k.relay(v, t, 0.9, 210, LATCH, 0.7);
  k.hiss(v, t + 0.03, 0.85, 0.3, 4200, 1500, 0.03);
  k.burst(v, t + 0.03, { color: 'brown', type: 'bandpass', dur: 0.6, peak: 0.3, f0: 240, f1: 130, q: 1.2, attack: 0.05 });
  k.commit(v);
};

/** EMP: arcing crackle, a transformer buzz dying, the power dropping out underneath. */
const emp: Recipe = (k, t) => {
  const v = k.voice('direct', 0.45);
  for (let i = 0; i < 12; i++) {
    const at = t + Math.pow(k.rng(), 1.6) * 0.34;
    k.burst(v, at, { color: 'white', type: 'highpass', dur: 0.004 + k.rng() * 0.012, peak: 0.3, f0: 1400 + k.rng() * 2000, attack: 0.001 });
  }
  k.brass(v, t, { freqs: [50, 100.6], dur: 0.7, attack: 0.02, peak: 0.42, lp: [900, 1400, 140], glide: 0.72, drive: 5, flutter: [50, 31] });
  k.metal(v, t, { base: 127, ratios: BEAM, q: 20, decay: 0.5, peak: 0.14 });
  k.sub(v, t + 0.05, 74, 27, 0.7, 0.8, 0.03);
  k.commit(v);
};

/** A card thrown from a phone: a short servo breath and a light latch. */
const flick: Recipe = (k, t) => {
  const v = k.voice('ui');
  k.burst(v, t, { color: 'pink', type: 'bandpass', dur: 0.07, peak: 0.3, f0: 700, f1: 1700, q: 1.4, attack: 0.025 });
  k.relay(v, t + 0.06, 0.25, 430, LATCH, 1);
  k.commit(v);
};

/**
 * Kaiju roar: three distorted growl sources inside 30–65 Hz, chopped by an unsteady glottal flutter
 * and pushed through moving formants; a raspy bowed-metal scrape on top; a clean sub underneath.
 */
const roar: Recipe = (k, t, power = 1) => {
  const p = Math.max(0.2, clamp01(power));
  const dur = 1.1 + p * 0.7;
  const ctx = k.ctx;
  const v = k.voice('world', 0.55);
  const chop = k.gain(0.58);
  v.nodes.push(chop);
  const flutter = k.lfo(v, 'sawtooth', 31, 18, t, dur);
  const wobble = k.lfo(v, 'sine', 6.7, 4.1, t, dur);
  for (const [l, depth] of [[flutter, 0.34], [wobble, 0.14]] as const) {
    const d = k.gain(depth);
    v.nodes.push(d);
    l.connect(d).connect(chop.gain);
  }
  for (const f of [36.5, 48.9, 63.2]) {
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(f * 1.12, t);
    o.frequency.linearRampToValueAtTime(f * 1.3, t + dur * 0.16);
    o.frequency.exponentialRampToValueAtTime(f * 0.74, t + dur);
    // The glottal flutter also bends pitch a little, so the growl never sits on a steady note.
    const bend = k.gain(f * 0.05);
    v.nodes.push(bend);
    wobble.connect(bend).connect(o.frequency);
    o.connect(chop);
    k.run(v, o, t, t + dur + 0.25);
  }
  const breath = k.noiseSource(v, 'pink', t, dur + 0.2);
  const bg = k.gain(1.6);
  v.nodes.push(bg);
  breath.connect(bg).connect(chop);
  const dist = k.shaper(v, 6);
  const out = k.gain(0);
  v.nodes.push(out);
  k.swell(out, t, 0.2 + p * 0.42, 0.09, dur);
  chop.connect(dist);
  const formants: [BiquadFilterType, number, number, number, number][] = [
    ['lowpass', 210, 150, 0.9, 0.6],
    ['bandpass', 330, 215, 3.2, 1.2],
    ['bandpass', 860, 470, 4.5, 1.0],
    ['bandpass', 2300, 1500, 5, 0.4],
  ];
  for (const [type, f0, f1, q, level] of formants) {
    const f = k.filter(v, type, f0, q);
    f.frequency.setValueAtTime(f0 * 0.8, t);
    f.frequency.linearRampToValueAtTime(f0, t + dur * 0.18);
    f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = k.gain(level);
    v.nodes.push(g);
    dist.connect(f).connect(g).connect(out);
  }
  out.connect(v.out);
  k.scrape(v, t + 0.04, { dur: dur * 0.9, base: 233, ratios: PLATE, q: 24, decay: dur * 0.9, peak: 0.25 + p * 0.3, glide: 0.62, rasp: [41, 19], attack: 0.12 });
  // The sub rides the direct path so the chest hit survives bullet-time.
  const s = k.voice('direct');
  k.sub(s, t, 47, 31, dur, 0.4 + p * 0.5, 0.1);
  k.commit(v);
  k.commit(s);
};

/** Card staged: a heavy lock-on latch. Each further card seats a little lower and heavier. */
const stage: Recipe = (k, t, step = 0) => {
  const n = Math.max(0, Math.floor(step)) % 6;
  const v = k.voice('ui');
  k.relay(v, t, 0.75 + n * 0.05, 290 - n * 17, LATCH, 0.95);
  // The ratchet seating behind the latch.
  k.metal(v, t + 0.055, { base: 1180 - n * 60, ratios: BEAM, q: 16, decay: 0.03, peak: 0.07, strike: 0.003 });
  k.commit(v);
};

/** Countdown tick: one small dry relay. */
const tick: Recipe = (k, t) => {
  const v = k.voice('ui');
  k.relay(v, t, 0.12, 520, LATCH, 1.1);
  k.commit(v);
};

/** A loose bolt hits the deck: a small bar clank and a dull knock. */
const bolt: Recipe = (k, t) => {
  const v = k.voice('direct', 0.25, 0.5);
  k.metal(v, t, { base: 760 + k.rng() * 520, ratios: BEAM, q: 28, decay: 0.16, peak: 0.4, strike: 0.004 });
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.05, peak: 0.6, f0: 900, f1: 220, attack: 0.002 });
  k.commit(v);
};

/** Climax release: sub drop, steel slam, a pressure wave of air and a short low horn blast. */
const unleash: Recipe = (k, t) => {
  const v = k.voice('direct', 0.65);
  k.sub(v, t, 118, 27, 1.0, 1.1, 0.008);
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.55, peak: 1.0, f0: 240, f1: 5200, attack: 0.16 });
  k.metal(v, t, { base: 61, ratios: PLATE, q: 30, decay: 1.5, peak: 0.4, strike: 0.04 });
  k.burst(v, t, { color: 'white', type: 'highpass', dur: 0.05, peak: 0.4, f0: 1200, attack: 0.002 });
  k.brass(v, t, { freqs: [55, 82.6, 110.3], dur: 1.1, attack: 0.07, peak: 0.36, lp: [240, 1500, 220], glide: 0.94, drive: 3 });
  k.commit(v);
};

/** Time snaps back to speed: air dragged up out of nothing, then a short, hard drop underneath. */
const timeSnap: Recipe = (k, t) => {
  const v = k.voice('direct', 0.5);
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.3, peak: 0.9, f0: 90, f1: 2600, attack: 0.09 });
  k.sub(v, t + 0.07, 104, 30, 0.7, 1.0, 0.006);
  k.burst(v, t + 0.07, { color: 'white', type: 'highpass', dur: 0.035, peak: 0.24, f0: 1700, attack: 0.002 });
  k.commit(v);
};

/** The feed changes camera: a relay closing in a console across the room. */
const camSwitch: Recipe = (k, t) => {
  const v = k.voice('ui');
  k.relay(v, t, 0.2, 620, LATCH, 1);
  k.burst(v, t, { color: 'white', type: 'bandpass', dur: 0.07, peak: 0.05, f0: 3200, f1: 1800, q: 0.7, attack: 0.002 });
  k.commit(v);
};

/** The War Room's radar comes round: a soft knock on glass, a long way down. */
const radarPing: Recipe = (k, t) => {
  const v = k.voice('ui', 0.4, 0.5);
  k.metal(v, t, { base: 880, ratios: [1, 2.01], q: 60, decay: 0.9, peak: 0.1, strike: 0.006 });
  k.commit(v);
};
/** A doom pip falls into place: a heavy telephone-exchange relay. */
const relayClick: Recipe = (k, t, heavy = 0) => {
  const v = k.voice('ui', 0.15);
  k.relay(v, t, heavy ? 0.34 : 0.26, heavy ? 300 : 410, LATCH, 1.4);
  k.sub(v, t, 92, 48, 0.09, heavy ? 0.34 : 0.2);
  k.commit(v);
};
/** A helmet lands on the map. */
const voteBlip: Recipe = (k, t) => {
  const v = k.voice('ui');
  k.relay(v, t, 0.13, 760, LATCH, 0.8);
  k.metal(v, t, { base: 1240, ratios: [1, 1.5], q: 40, decay: 0.12, peak: 0.08, strike: 0.003 });
  k.commit(v);
};
/** The base's own horn, through a lot of concrete. */
const klaxon: Recipe = (k, t) => {
  const v = k.voice('direct', 0.5, 0.8);
  for (const at of [0, 0.52]) k.brass(v, t + at, { freqs: [196, 233, 294], dur: 0.44, attack: 0.03, peak: 0.24, lp: [260, 900, 320], glide: 1.05, drive: 3 });
  k.commit(v);
};

/** Turn clock hits zero. */
const climax: Recipe = (k, t) => {
  const v = k.voice('direct', 0.5);
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.5, peak: 0.8, f0: 200, f1: 4200, attack: 0.22 });
  k.sub(v, t, 42, 76, 0.45, 0.7, 0.2);
  k.commit(v);
  roar(k, t, 0.8);
};

/** Hull breach: the hit, then the frame groaning under the load. */
const hullHit: Recipe = (k, t, power = 0.5) => {
  const p = clamp01(power);
  impact(k, t, Math.min(1, 0.5 + p * 0.5));
  const v = k.voice('direct', 0.5);
  k.metal(v, t, { base: 96, ratios: PLATE, q: 26, decay: 0.8 + p * 0.5, peak: 0.2 + p * 0.1, strike: 0.03 });
  k.scrape(v, t + 0.06, { dur: 0.7 + p * 0.5, base: 61, ratios: BEAM, q: 22, decay: 1, peak: 0.2 + p * 0.14, glide: 0.8, rasp: [23, 11], color: 'brown' });
  k.commit(v);
};

/** Redline / Phase 2: two throbs of distorted low-bass dread behind a breaker slamming shut. */
const redline: Recipe = (k, t) => {
  const v = k.voice('direct', 0.4);
  k.relay(v, t, 1, 190, LATCH, 0.7);
  for (let i = 0; i < 2; i++) {
    const at = t + 0.03 + i * 0.62;
    k.brass(v, at, { freqs: [41.2, 43.4, 61.9], dur: 0.9, attack: 0.09, peak: 0.42, lp: [150, 900, 130], glide: 0.9, drive: 7, flutter: [13, 9] });
    k.sub(v, at, 41.2, 33, 0.8, 0.7, 0.06);
  }
  k.scrape(v, t + 0.1, { dur: 1.3, base: 277, ratios: PLATE, q: 30, decay: 1.3, peak: 0.07, glide: 0.86, rasp: [15, 9] });
  k.commit(v);
};

/** Core shattered, the Chest Cannon arms: reactors spin up to a low powered hum, then the interlock latches. */
const cannonReady: Recipe = (k, t) => {
  const v = k.voice('direct', 0.35);
  k.brass(v, t, { freqs: [55, 82.3, 110.4], dur: 1.9, attack: 1.0, peak: 0.42, lp: [120, 680, 240], glide: 1.06, drive: 2.5, flutter: [3, 11] });
  k.sub(v, t, 34, 55, 0.9, 0.5, 0.9);
  k.burst(v, t, { color: 'brown', type: 'bandpass', dur: 0.9, peak: 0.25, f0: 140, f1: 420, q: 1.5, attack: 0.8 });
  k.commit(v);
  const u = k.voice('ui');
  k.relay(u, t, 0.6, 330, LATCH, 0.7);
  k.relay(u, t + 1.05, 1, 205, LATCH, 1);
  k.commit(u);
};

/** Chest Cannon charge: 0.45 s of rising reactor strain (the slam is scheduled separately). */
const cannonCharge: Recipe = (k, t) => {
  const v = k.voice('direct', 0.4);
  k.brass(v, t, { freqs: [41, 61.7], dur: 0.5, attack: 0.4, peak: 0.5, lp: [160, 1900, 600], glide: 1.9, drive: 4, flutter: [9, 34] });
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.08, peak: 0.6, f0: 300, f1: 3600, attack: 0.4 });
  k.scrape(v, t, { dur: 0.45, base: 240, ratios: PLATE, q: 26, decay: 0.45, peak: 0.16, glide: 2.2, rasp: [24, 90], attack: 0.36 });
  k.sub(v, t, 36, 62, 0.1, 0.5, 0.36);
  k.commit(v);
};

/** Chest Cannon lands: the biggest slam in the game with a sustained beam body behind it. */
const cannonSlam: Recipe = (k, t) => {
  slam(k, t, { base: 55, sub: [112, 26, 1.8], ring: 3 });
  const v = k.voice('direct', 0.7);
  k.brass(v, t, { freqs: [55, 82.7, 110.5, 164.2], dur: 1.7, attack: 0.03, peak: 0.5, lp: [3800, 4600, 180], glide: 0.92, drive: 5, flutter: [27, 12] });
  k.burst(v, t, { color: 'pink', type: 'lowpass', dur: 1.4, peak: 0.6, f0: 7000, f1: 200 });
  k.scrape(v, t + 0.05, { dur: 1.2, base: 347, ratios: PLATE, q: 22, decay: 1.2, peak: 0.16, glide: 0.6, rasp: [70, 26] });
  k.commit(v);
};

/** The Kaiju goes down: a body the size of a building meeting the ground, and the ground giving. */
const collapse: Recipe = (k, t) => {
  const v = k.voice('direct', 0.6);
  k.sub(v, t, 62, 22, 1.5, 1.2, 0.02);
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 1.3, peak: 0.95, f0: 620, f1: 70, attack: 0.02 });
  for (let i = 0; i < 9; i++) k.burst(v, t + 0.12 + k.rng() * 1.0, { color: 'brown', type: 'lowpass', dur: 0.1 + k.rng() * 0.12, peak: 0.28, f0: 400 + k.rng() * 700, f1: 120 });
  k.commit(v);
};

/** Blast doors run together on hydraulics and lock: `SHUT` seconds of travel, then the slam. */
const doorsShut: Recipe = (k, t, travel = 0.3) => {
  const v = k.voice('direct', 0.5);
  k.burst(v, t, { color: 'pink', type: 'bandpass', dur: travel, peak: 0.4, f0: 420, f1: 1300, q: 1.2, attack: 0.05 });
  k.scrape(v, t, { dur: travel, base: 96, ratios: BEAM, q: 18, decay: travel, peak: 0.24, glide: 1.25, rasp: [34, 58], color: 'brown' });
  const at = t + travel;
  k.sub(v, at, 78, 26, 0.7, 1.05, 0.004);
  k.burst(v, at, { color: 'brown', type: 'lowpass', dur: 0.35, peak: 1.1, f0: 2600, f1: 130, attack: 0.002 });
  k.metal(v, at, { base: 68, ratios: SLAB, q: 26, decay: 1.1, peak: 0.42, strike: 0.02 });
  // Four locking bolts, then the pressure bled off.
  for (let i = 0; i < 4; i++) k.metal(v, at + 0.1 + i * 0.045, { base: 330 + i * 24, ratios: BEAM, q: 24, decay: 0.14, peak: 0.18, strike: 0.004 });
  k.burst(v, at + 0.14, { color: 'white', type: 'highpass', dur: 0.45, peak: 0.12, f0: 2600, attack: 0.03 });
  k.commit(v);
};

const doorsOpen: Recipe = (k, t) => {
  const v = k.voice('direct', 0.5);
  k.metal(v, t, { base: 210, ratios: BEAM, q: 22, decay: 0.2, peak: 0.25, strike: 0.005 });
  k.burst(v, t, { color: 'white', type: 'highpass', dur: 0.3, peak: 0.14, f0: 2200, attack: 0.01 });
  k.scrape(v, t + 0.03, { dur: 0.42, base: 88, ratios: BEAM, q: 18, decay: 0.42, peak: 0.2, glide: 0.8, rasp: [52, 26], color: 'brown' });
  k.sub(v, t + 0.38, 58, 34, 0.3, 0.5, 0.01);
  k.commit(v);
};

/** End of run: a low brass swell. Victory opens upward on an open fifth; defeat sags and closes. */
const fanfare: Recipe = (k, t, victory = 1) => {
  const v = k.voice('direct', 0.7);
  if (victory) {
    k.brass(v, t, { freqs: [73.4, 110.1, 146.9], dur: 3.6, attack: 1.3, peak: 0.42, lp: [220, 1900, 420], drive: 2.5, flutter: [4.5, 5.5] });
    k.brass(v, t + 0.9, { freqs: [220.3, 293.8], dur: 2.7, attack: 0.9, peak: 0.2, lp: [300, 1700, 500], drive: 2 });
    k.sub(v, t, 55, 36.7, 2.4, 0.7, 0.5);
    k.metal(v, t + 1.3, { base: 73.4, ratios: PLATE, q: 40, decay: 2.2, peak: 0.12, strike: 0.04 });
  } else {
    k.brass(v, t, { freqs: [58.3, 69.3, 87.4], dur: 3.8, attack: 0.5, peak: 0.42, lp: [900, 1100, 110], glide: 0.84, drive: 4, flutter: [6, 2.5] });
    k.sub(v, t, 46, 27, 3.0, 0.75, 0.2);
    k.scrape(v, t + 0.2, { dur: 2.6, base: 87, ratios: BEAM, q: 24, decay: 2.6, peak: 0.16, glide: 0.72, rasp: [14, 6], color: 'brown' });
  }
  k.commit(v);
};

/** A pilot is slashed across the screen: a blade of air, a bright struck plate, a stamp of low end. */
const cutIn: Recipe = (k, t) => {
  const v = k.voice('direct', 0.3, 0.8);
  k.burst(v, t, { color: 'white', type: 'bandpass', dur: 0.16, peak: 0.34, f0: 900, f1: 5200, q: 1.3, attack: 0.05 });
  k.metal(v, t + 0.11, { base: 587, ratios: PLATE, q: 26, decay: 0.38, peak: 0.2, tilt: 0.9 });
  k.metal(v, t + 0.17, { base: 880, ratios: PLATE, q: 26, decay: 0.3, peak: 0.12, tilt: 0.9 });
  k.sub(v, t + 0.11, 92, 44, 0.24, 0.7);
  k.commit(v);
};

/** A soft sine with an octave shade over it: the only clean tones in the game, kept for the lobby. */
function tone(k: Kit, v: Voice, t: number, hz: number, peak: number, attack: number, decay: number) {
  for (const [mult, level] of [[1, 1], [2, 0.12]]) {
    const o = k.ctx.createOscillator(), g = k.gain(0);
    o.frequency.value = hz * mult;
    k.env(g, t, peak * level, attack, decay / mult);
    o.connect(g).connect(v.out);
    v.nodes.push(g);
    k.run(v, o, t, t + attack + decay + 0.05);
  }
}
/** A pilot on the net: two warm notes, a fourth apart, closing on the lobby's own D. */
const pilotJoin: Recipe = (k, t) => {
  const v = k.voice('ui', 0.12);
  tone(k, v, t, 220, 0.72, 0.012, 0.3);
  tone(k, v, t + 0.13, 293.66, 0.76, 0.012, 0.55);
  k.commit(v);
};
/** A helmet turning on its stand: a damped servo, nothing above the low mids. */
const servo: Recipe = (k, t) => {
  const v = k.voice('ui', 0.06);
  k.thump(v, t, 210, 120, 0.05, 0.5);
  k.burst(v, t, { color: 'brown', type: 'bandpass', dur: 0.05, peak: 1.2, f0: 420, f1: 260, q: 1.2, attack: 0.003 });
  k.thump(v, t + 0.055, 150, 90, 0.045, 0.3);
  k.commit(v);
};
/** How long the lock's piston travels: the helmet's nod passes level here. */
const LOCK_AT = 0.2;
/** Ready: a piston runs in, the latch goes home, and a fifth opens up over it. */
const seatLock: Recipe = (k, t) => {
  const v = k.voice('ui', 0.12), at = t + LOCK_AT;
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.05, peak: 0.4, f0: 160, f1: 420, attack: LOCK_AT - 0.03 });
  k.sub(v, at, 84, 38, 0.26, 0.55, 0.004);
  k.thump(v, at, 150, 70, 0.09, 0.5);
  k.burst(v, at, { color: 'brown', type: 'lowpass', dur: 0.08, peak: 0.5, f0: 520, f1: 140, attack: 0.003 });
  tone(k, v, at + 0.02, 146.83, 0.62, 0.05, 0.9);
  tone(k, v, at + 0.14, 220, 0.58, 0.07, 1.0);
  k.commit(v);
};
/** Launch: a sub-bass swell that climbs, holds, and lets go under whatever closes over the lobby. */
const ignition: Recipe = (k, t) => {
  const v = k.voice('ui', 0.1, 1.7);
  k.sub(v, t, 27, 58, 1.5, 1.3, 0.9);
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 1.2, peak: 0.55, f0: 70, f1: 190, attack: 0.9 });
  tone(k, v, t, 73.42, 1, 0.9, 1.3);
  k.commit(v);
};

export const SOUNDS = {
  pilotJoin, servo, seatLock, ignition,
  cutIn,
  slash, dash, jet, rotor, dropIn, coreOpen, grind, missiles, railgun, impact, stomp, partBreak, parry, chargeWhine, shield, vent, emp, flick, roar,
  stage, tick, bolt, unleash, timeSnap, camSwitch, radarPing, relayClick, voteBlip, klaxon, climax, hullHit, redline, cannonReady, cannonCharge, cannonSlam, fanfare, collapse, doorsShut, doorsOpen,
} satisfies Record<string, Recipe>;
