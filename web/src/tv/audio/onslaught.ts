// A Kaiju's attacks: what gathers while it winds up, what tears loose when it lets go, and what arrives.
import { BEAM, PLATE } from './dsp';
import type { Species } from './creature';
import type { Kit } from './voices';

const about = (k: Kit) => 1 + (k.rng() - 0.5) * 0.12;
type Gather = (k: Kit, t: number, dur: number) => void;
const crackle = (k: Kit, v: ReturnType<Kit['voice']>, t: number, dur: number, n: number, peak: number) => {
  for (let i = 0; i < n; i++) k.burst(v, t + dur * Math.pow(k.rng(), 0.6), { color: 'white', type: 'highpass', dur: 0.004 + 0.012 * k.rng(), peak: peak * (0.4 + 0.6 * k.rng()), f0: 1700 + 2400 * k.rng(), attack: 0.001 });
};
/** Everything that rises into a blow: a hum climbing under it, and what this body is made of over the top. */
const hum = (k: Kit, v: ReturnType<Kit['voice']>, t: number, dur: number, hz: number, peak: number, top: number) => k.brass(v, t, { freqs: [hz, hz * 1.503], dur, attack: dur * 0.88, peak, lp: [180, top, 500], glide: 1.7, drive: 4, flutter: [11, 34] });

export const GATHER: Record<Species, Gather> = {
  razormaw: (k, t, d) => {
    const v = k.voice('world', 0.35), j = about(k);
    hum(k, v, t, d, 92 * j, 0.24, 1700);
    k.scrape(v, t, { dur: d, base: 420 * j, ratios: BEAM, q: 20, decay: d, peak: 0.16, glide: 1.9, rasp: [22, 90], color: 'pink', attack: d * 0.7 });
    k.commit(v);
  },
  trench_hound: (k, t, d) => {
    const v = k.voice('world', 0.35), j = about(k);
    hum(k, v, t, d, 61 * j, 0.28, 900);
    k.burst(v, t, { color: 'brown', type: 'bandpass', dur: d * 0.3, peak: 0.6, f0: 130 * j, f1: 420, q: 0.8, attack: d * 0.7 });
    k.commit(v);
  },
  ironback: (k, t, d) => {
    const v = k.voice('world', 0.4), j = about(k);
    hum(k, v, t, d, 46 * j, 0.3, 700);
    k.hiss(v, t + d * 0.25, d * 0.75, 0.24, 900 * j, 3000, d * 0.6);
    k.scrape(v, t, { dur: d, base: 88 * j, ratios: PLATE, q: 20, decay: d, peak: 0.14, glide: 1.3, rasp: [14, 30], color: 'brown', attack: d * 0.5 });
    k.commit(v);
  },
  volt_shrike: (k, t, d) => {
    const v = k.voice('world', 0.4), j = about(k);
    hum(k, v, t, d, 138 * j, 0.18, 3400);
    k.metal(v, t, { base: 720 * j, ratios: BEAM, q: 34, decay: d, peak: 0.08, glide: 2, attack: d * 0.7 });
    crackle(k, v, t, d, 22, 0.26);
    k.commit(v);
  },
  kraken_zero: (k, t, d) => {
    const v = k.voice('world', 0.55), j = about(k);
    hum(k, v, t, d, 55 * j, 0.3, 1500);
    // The light goes up its back plate by plate.
    for (let i = 0; i < 5; i++) k.metal(v, t + (d * i) / 5.5, { base: (150 + 58 * i) * j, ratios: [1, 1.5, 2.02], q: 40, decay: 0.3, peak: 0.13, strike: 0.01, tilt: 0.6 });
    k.commit(v);
  },
};

type Loose = (k: Kit, t: number) => void;
export const LOOSE: Record<'claw' | 'quake' | 'mortar' | 'thunder' | 'beam' | 'lash', Loose> = {
  claw: (k, t) => {
    const v = k.voice('world', 0.4), j = about(k);
    k.burst(v, t, { color: 'white', type: 'bandpass', dur: 0.26, peak: 0.6, f0: 700 * j, f1: 3600 * j, q: 1.2, attack: 0.06 });
    k.scrape(v, t + 0.03, { dur: 0.3, base: 520 * j, ratios: BEAM, q: 14, decay: 0.3, peak: 0.3, glide: 0.6, rasp: [150, 50], attack: 0.01 });
    k.sub(v, t, 88, 40, 0.24, 0.6);
    k.commit(v);
  },
  quake: (k, t) => {
    const v = k.voice('world', 0.5), j = about(k);
    k.sub(v, t, 66 * j, 24, 0.55, 0.95);
    // The slab parts, crack after crack, coming closer.
    for (let i = 0; i < 7; i++) {
      const at = t + 0.03 + i * 0.045;
      k.burst(v, at, { color: 'pink', type: 'bandpass', dur: 0.05, peak: 0.34 + 0.05 * i, f0: (500 + 130 * i) * j, f1: 260, q: 1.4, attack: 0.002 });
      k.thump(v, at, (92 + 7 * i) * j, 40, 0.09, 0.4);
    }
    k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.5, peak: 0.7, f0: 1100, f1: 130 });
    k.commit(v);
  },
  mortar: (k, t) => {
    const v = k.voice('world', 0.5), j = about(k);
    for (let i = 0; i < 3; i++) {
      const at = t + i * 0.055;
      k.sub(v, at, (78 - 5 * i) * j, 32, 0.2, 0.6);
      k.burst(v, at, { color: 'brown', type: 'bandpass', dur: 0.2, peak: 0.6, f0: (230 + 40 * i) * j, f1: 760, q: 0.9, attack: 0.008 });
    }
    k.scrape(v, t + 0.12, { dur: 0.4, base: 620 * j, ratios: [1, 1.51, 2.02], q: 34, decay: 0.4, peak: 0.1, glide: 0.6, rasp: [60, 90], color: 'white', attack: 0.2 });
    k.commit(v);
  },
  thunder: (k, t) => {
    const v = k.voice('world', 0.65), j = about(k);
    k.burst(v, t, { color: 'white', type: 'highpass', dur: 0.03, peak: 0.75, f0: 1200 * j, attack: 0.001 });
    crackle(k, v, t, 0.4, 24, 0.34);
    k.burst(v, t + 0.02, { color: 'brown', type: 'lowpass', dur: 0.7, peak: 0.85, f0: 1900 * j, f1: 110 });
    k.sub(v, t + 0.02, 74, 26, 0.5, 0.8);
    k.commit(v);
  },
  beam: (k, t) => {
    const v = k.voice('world', 0.55), j = about(k), d = 0.75;
    k.brass(v, t, { freqs: [58 * j, 87.6 * j, 174 * j], dur: d, attack: 0.03, peak: 0.42, lp: [900, 2600, 300], glide: 0.82, drive: 5, flutter: [44, 27] });
    k.burst(v, t, { color: 'pink', type: 'bandpass', dur: d, peak: 0.36, f0: 900 * j, f1: 420, q: 0.6, attack: 0.03 });
    k.sub(v, t, 70, 30, 0.6, 0.85);
    k.commit(v);
  },
  lash: (k, t) => {
    const v = k.voice('world', 0.45), j = about(k);
    k.burst(v, t, { color: 'white', type: 'bandpass', dur: 0.2, peak: 0.55, f0: 420 * j, f1: 5200 * j, q: 2, attack: 0.12 });
    k.burst(v, t + 0.14, { color: 'white', type: 'highpass', dur: 0.016, peak: 0.7, f0: 1500, attack: 0.001 });
    k.sub(v, t + 0.12, 92, 36, 0.24, 0.7);
    k.commit(v);
  },
};
/** It lands on the pier: mostly felt. */
export const LANDS: Loose = (k, t) => {
  const v = k.voice('direct', 0.5), j = about(k);
  k.sub(v, t, 58 * j, 22, 0.6, 1);
  k.burst(v, t, { color: 'brown', type: 'lowpass', dur: 0.45, peak: 0.75, f0: 1300 * j, f1: 90 });
  // Rubble, and the water coming back down.
  for (let i = 0; i < 6; i++) k.thump(v, t + 0.18 + 0.4 * k.rng(), 130 + 90 * k.rng(), 60, 0.05, 0.16);
  k.hiss(v, t + 0.1, 0.7, 0.12, 2600, 700, 0.12);
  k.commit(v);
};
