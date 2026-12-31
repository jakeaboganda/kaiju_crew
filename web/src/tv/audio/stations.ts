// What each station's weapon sounds like, from the moment it winds up to the blow. `lead` is how long after
// `t` the blow lands. No two in a row are the same: pitch and filters are off by up to six percent.
import { BEAM, LATCH, PLATE } from './dsp';
import type { Kit } from './voices';

type Recipe = (k: Kit, t: number, lead: number) => void;
const about = (k: Kit) => 1 + (k.rng() - 0.5) * 0.12;

/** Arcs: a crackle that thins out over `dur`. */
function sizzle(k: Kit, v: ReturnType<Kit['voice']>, t: number, dur: number, n: number, peak: number, j: number) {
  for (let i = 0; i < n; i++) k.burst(v, t + dur * Math.pow(k.rng(), 1.7), { color: 'white', type: 'highpass', dur: 0.004 + 0.012 * k.rng(), peak: peak * (0.5 + 0.5 * k.rng()), f0: (1700 + 2200 * k.rng()) * j, attack: 0.001 });
}

export const WIND: Record<string, Recipe> = {
  // The plasma catches and hums; then the whip through the air, just ahead of the cut.
  blade_arm: (k, t, lead) => {
    const v = k.voice('direct', 0.3, 0.85), j = about(k), cut = t + Math.max(0.05, lead - 0.13);
    k.burst(v, t, { color: 'white', type: 'bandpass', dur: 0.1, peak: 0.2, f0: 1900 * j, f1: 700, q: 1.1 });
    k.brass(v, t, { freqs: [98 * j, 147.4 * j], dur: Math.max(0.25, lead), attack: 0.09, peak: 0.2, lp: [500, 1500, 900], glide: 1.16, drive: 4, flutter: [58, 74] });
    k.burst(v, cut, { color: 'white', type: 'bandpass', dur: 0.13, peak: 0.7, f0: 900 * j, f1: 4600 * j, q: 1.8, attack: 0.05 });
    const car = k.lfo(v, 'sawtooth', 420 * j, 2300 * j, cut, 0.14), mod = k.lfo(v, 'sine', 210, 640, cut, 0.14), dev = k.gain(620), g = k.gain(0);
    v.nodes.push(dev, g);
    mod.connect(dev).connect(car.frequency);
    k.env(g, cut, 0.07, 0.07, 0.09);
    car.connect(g).connect(v.out);
    k.commit(v);
  },
  // Three tubes, then the whistle coming down.
  artillery: (k, t, lead) => {
    const v = k.voice('direct', 0.4), j = about(k), away = t + lead;
    for (let i = 0; i < 4; i++) {
      const at = away + i * 0.07;
      k.sub(v, at, (74 - 4 * i) * j, 36, 0.13, 0.5);
      k.burst(v, at, { color: 'brown', type: 'bandpass', dur: 0.24, peak: 0.6, f0: (250 + 45 * i) * j, f1: 900, q: 0.9, attack: 0.012 });
      k.burst(v, at, { color: 'white', type: 'highpass', dur: 0.02, peak: 0.16, f0: 1600, attack: 0.001 });
    }
    k.scrape(v, away + 0.16, { dur: 0.36, base: 760 * j, ratios: [1, 1.51, 2.02], q: 38, decay: 0.36, peak: 0.12, glide: 1.75, rasp: [70, 95], color: 'white', attack: 0.24 });
    k.commit(v);
  },
  // Rams run out behind a ton of steel.
  aegis: (k, t, lead) => {
    const v = k.voice('direct', 0.3, 0.8), j = about(k);
    k.hiss(v, t, 0.3, 0.2, 2600 * j, 1100, 0.03);
    k.relay(v, t, 0.8, 190 * j, LATCH, 0.5);
    k.scrape(v, t + 0.04, { dur: Math.max(0.2, lead), base: 118 * j, ratios: PLATE, q: 20, decay: 0.5, peak: 0.16, glide: 1.4, rasp: [31, 58], color: 'brown' });
    k.commit(v);
  },
  // The turbines spool up over the whole run in.
  thrusters: (k, t, lead) => {
    const v = k.voice('direct', 0.4), j = about(k), d = Math.max(0.3, lead);
    k.sub(v, t, 66, 34, 0.25, 0.5);
    k.scrape(v, t, { dur: d, base: 330 * j, ratios: [1, 1.5, 2.67], q: 26, decay: d, peak: 0.16, glide: 2.6, rasp: [80, 160], color: 'pink', attack: d * 0.75 });
    k.burst(v, t, { color: 'brown', type: 'bandpass', dur: d * 0.35, peak: 0.6, f0: 200 * j, f1: 900, q: 0.7, attack: d * 0.65 });
    k.commit(v);
  },
  // The bank charges.
  reactor: (k, t, lead) => {
    const v = k.voice('direct', 0.35), j = about(k), d = Math.max(0.3, lead);
    k.brass(v, t, { freqs: [110 * j, 165.6 * j], dur: d, attack: d * 0.88, peak: 0.26, lp: [260, 2300, 900], glide: 2.1, drive: 3, flutter: [9, 34] });
    k.metal(v, t, { base: 310 * j, ratios: BEAM, q: 30, decay: d, peak: 0.07, glide: 1.8, attack: d * 0.6 });
    k.commit(v);
  },
  // The designator finds its range, faster and faster.
  bridge: (k, t, lead) => {
    const v = k.voice('direct', 0.2, 0.8), j = about(k), n = 5;
    for (let i = 0; i < n; i++) {
      const at = t + lead * (1 - Math.pow(1 - i / n, 1.7)) * 0.95;
      k.metal(v, at, { base: (980 + 130 * i) * j, ratios: [1, 1.5, 2.25], q: 44, decay: 0.05, peak: 0.14, strike: 0.003 });
      k.relay(v, at, 0.1, 620 * j, LATCH, 0.35);
    }
    k.commit(v);
  },
};

export const HIT: Record<string, (k: Kit, t: number) => void> = {
  blade_arm: (k, t) => {
    const v = k.voice('direct', 0.35, 0.85), j = about(k);
    k.scrape(v, t, { dur: 0.2, base: 590 * j, ratios: BEAM, q: 13, decay: 0.2, peak: 0.42, glide: 1.4, rasp: [150, 60], attack: 0.006, tilt: 0.85 });
    sizzle(k, v, t, 0.34, 16, 0.24, j);
    k.sub(v, t, 80, 38, 0.18, 0.5);
    k.commit(v);
  },
  artillery: (k, t) => {
    const v = k.voice('direct', 0.55), j = about(k);
    k.sub(v, t, 70 * j, 24, 0.5, 0.95);
    k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.4, peak: 0.8, f0: 2100 * j, f1: 120 });
    k.burst(v, t + 0.04, { color: 'pink', type: 'bandpass', dur: 0.35, peak: 0.16, f0: 1400 * j, f1: 420, q: 0.8 });
    k.commit(v);
  },
  aegis: (k, t) => {
    const v = k.voice('direct', 0.6), j = about(k);
    k.metal(v, t, { base: 131 * j, ratios: PLATE, q: 46, decay: 1.3, peak: 0.24, strike: 0.02, tilt: 0.78 });
    k.sub(v, t, 72, 27, 0.45, 1);
    k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.3, peak: 0.7, f0: 900 * j, f1: 90 });
    k.commit(v);
  },
  thrusters: (k, t) => {
    const v = k.voice('direct', 0.45), j = about(k);
    // The air shuts behind it.
    k.burst(v, t, { color: 'white', type: 'highpass', dur: 0.018, peak: 0.7, f0: 1300 * j, attack: 0.001 });
    k.burst(v, t + 0.008, { color: 'white', type: 'bandpass', dur: 0.16, peak: 0.34, f0: 5200 * j, f1: 700, q: 1.3, attack: 0.002 });
    k.sub(v, t, 96, 30, 0.26, 0.85, 0.003);
    k.commit(v);
  },
  reactor: (k, t) => {
    const v = k.voice('direct', 0.45), j = about(k);
    sizzle(k, v, t, 0.5, 24, 0.32, j);
    k.brass(v, t, { freqs: [60 * j, 120.7 * j], dur: 0.5, attack: 0.012, peak: 0.36, lp: [1200, 2200, 260], glide: 0.8, drive: 5, flutter: [60, 41] });
    k.sub(v, t, 78, 30, 0.35, 0.7);
    k.commit(v);
  },
  bridge: (k, t) => {
    const v = k.voice('direct', 0.65), j = about(k);
    k.scrape(v, t, { dur: 0.55, base: 240 * j, ratios: [1, 1.49, 2.24, 3.4], q: 16, decay: 0.55, peak: 0.24, glide: 0.42, rasp: [130, 60], color: 'white', attack: 0.012 });
    k.burst(v, t, { color: 'white', type: 'bandpass', dur: 0.45, peak: 0.28, f0: 3600 * j, f1: 320, q: 0.9 });
    k.sub(v, t + 0.03, 82, 22, 0.7, 1.05);
    k.burst(v, t + 0.03, { color: 'brown', type: 'lowpass', dur: 0.6, peak: 0.8, f0: 1500 * j, f1: 90 });
    k.commit(v);
  },
};

/** Reactor feeds a mate: a small arc, and a warm chime that climbs. */
export const feed = (k: Kit, t: number) => {
  const v = k.voice('direct', 0.3, 0.8), j = about(k);
  sizzle(k, v, t, 0.16, 7, 0.16, j);
  for (const [i, m] of [1, 1.25, 1.5, 2].entries()) {
    k.metal(v, t + 0.05 + i * 0.06, { base: 294 * m * j, ratios: [1, 2.01, 3.02], q: 70, decay: 0.5, peak: 0.13, strike: 0.006, tilt: 0.5 });
    k.thump(v, t + 0.05 + i * 0.06, 294 * m * j, 290 * m * j, 0.2, 0.05);
  }
  k.commit(v);
};
/** The vote is in: servos swing onto the bearing, then the breech goes home. */
export const targetLock = (k: Kit, t: number) => {
  const v = k.voice('ui', 0.3);
  for (let i = 0; i < 4; i++) k.relay(v, t + i * 0.055, 0.2, 520 + 70 * i, LATCH, 0.8);
  k.scrape(v, t, { dur: 0.24, base: 160, ratios: PLATE, q: 24, decay: 0.24, peak: 0.16, glide: 1.6, rasp: [40, 90], color: 'brown' });
  k.relay(v, t + 0.27, 1, 170, LATCH, 1.3);
  k.sub(v, t + 0.27, 88, 30, 0.5, 0.9);
  k.metal(v, t + 0.27, { base: 220, ratios: BEAM, q: 50, decay: 0.8, peak: 0.12 });
  k.commit(v);
};
/** The spray booth: valve, mist, and the clamps let go. Kept soft: the lobby is a quiet room. */
export const sprayBooth = (k: Kit, t: number) => {
  const v = k.voice('ui', 0.12, 0.7);
  k.relay(v, t, 0.3, 330, LATCH, 0.7);
  k.burst(v, t + 0.03, { color: 'pink', type: 'bandpass', dur: 0.26, peak: 0.4, f0: 1700, f1: 900, q: 0.8, attack: 0.05 });
  k.thump(v, t + 0.36, 150, 70, 0.08, 0.6);
  k.relay(v, t + 0.36, 0.7, 210, LATCH, 0.7);
  k.commit(v);
};
