// The Kaijus' own voices. One throat, five bodies: a detuned saw and triangle growl that never holds a note,
// distorted and pushed through moving formants, with breath torn over the top. What tells them apart is the
// pitch, how fast the throat flutters, and what else is in there: sparks, wet metal, a second octave.
import { BEAM } from './dsp';
import type { Kit, Voice } from './voices';

export type Species = 'razormaw' | 'trench_hound' | 'ironback' | 'volt_shrike' | 'kraken_zero';
/** What drew the sound out of it, the least first. A lesser one never talks over a greater. */
export type RoarTier = 'chip' | 'taunt' | 'break' | 'core' | 'death';
export const TIER: Record<RoarTier, { rank: number; dur: number; level: number; reach: number }> = {
  chip: { rank: 0, dur: 0.4, level: 0.5, reach: 0.55 },
  taunt: { rank: 1, dur: 1.3, level: 0.8, reach: 0.8 },
  break: { rank: 2, dur: 1.0, level: 0.9, reach: 1.05 },
  core: { rank: 3, dur: 1.6, level: 1, reach: 1 },
  death: { rank: 4, dur: 2.0, level: 1, reach: 0.95 },
};
interface Throat {
  /** Fundamental, Hz: where the voice settles, and what it is driven up to. */
  lo: number; hi: number;
  /** Rattle of the throat, Hz. */
  flutter: number;
  /** Formant centres, and how loud each one is. */
  mouth: [number, number, number][];
  /** Breath in the voice, 0..1. */
  rasp: number;
  /** Clean sub-bass under it. */
  sub: number;
  gain: number;
}
const THROAT: Record<Species, Throat> = {
  razormaw: { lo: 190, hi: 420, flutter: 38, mouth: [[620, 3, 1], [1500, 5, 1.1], [3100, 6, 0.6]], rasp: 0.9, sub: 0.15, gain: 0.95 },
  trench_hound: { lo: 120, hi: 260, flutter: 29, mouth: [[380, 2.6, 1.1], [980, 4, 1.1], [2100, 5, 0.4]], rasp: 0.7, sub: 0.35, gain: 0.95 },
  ironback: { lo: 55, hi: 130, flutter: 17, mouth: [[190, 1.6, 1.3], [430, 3, 1.1], [1100, 4, 0.35]], rasp: 0.45, sub: 0.9, gain: 1 },
  volt_shrike: { lo: 320, hi: 680, flutter: 52, mouth: [[1100, 4, 1], [2300, 6, 1], [3900, 7, 0.5]], rasp: 0.6, sub: 0.1, gain: 0.8 },
  kraken_zero: { lo: 45, hi: 110, flutter: 12, mouth: [[160, 1.5, 1.4], [360, 3.4, 1.2], [820, 5, 0.5]], rasp: 0.5, sub: 1, gain: 1.05 },
};

export function creatureRoar(k: Kit, t: number, who: Species, tier: RoarTier): Voice {
  const c = THROAT[who], r = TIER[tier], dur = r.dur, drift = 1 + (k.rng() - 0.5) * 0.12;
  const v = k.voice('world', tier === 'chip' ? 0.25 : 0.5, r.level * c.gain);
  const keep = <T extends AudioNode>(n: T) => (v.nodes.push(n), n);
  const top = (c.lo + (c.hi - c.lo) * r.reach) * drift, low = c.lo * drift * (tier === 'death' ? 0.72 : 1), rise = Math.min(0.22, dur * 0.2);
  const bend = (p: AudioParam, m: number) => {
    p.setValueAtTime(m * (low + top) * 0.5, t);
    p.exponentialRampToValueAtTime(m * top, t + rise);
    // A dying one breaks: it catches once more on the way down.
    if (tier === 'death') (p.exponentialRampToValueAtTime(m * low * 1.25, t + dur * 0.55), p.exponentialRampToValueAtTime(m * low * 1.5, t + dur * 0.66));
    p.exponentialRampToValueAtTime(m * low, t + dur);
  };
  const chop = keep(k.gain(0.6));
  const wobble = k.lfo(v, 'sine', 7.3, 4.6, t, dur);
  for (const [l, depth] of [[k.lfo(v, 'sawtooth', c.flutter * 1.2, c.flutter * 0.75, t, dur), 0.32], [wobble, 0.12]] as const) l.connect(keep(k.gain(depth))).connect(chop.gain);
  // Two octaves of throat for the apex, one for the rest.
  const cords: [OscillatorType, number, number, number][] = [['sawtooth', 1, -14, 0.5], ['sawtooth', 1.007, 13, 0.5], ['triangle', 0.5, 0, 0.7], ...(who === 'kraken_zero' ? [['sawtooth', 2.01, 5, 0.35] as [OscillatorType, number, number, number]] : [])];
  for (const [type, mul, cents, level] of cords) {
    const o = k.ctx.createOscillator();
    o.type = type;
    o.detune.value = cents;
    bend(o.frequency, mul);
    wobble.connect(keep(k.gain(top * mul * 0.05))).connect(o.frequency);
    o.connect(keep(k.gain(level))).connect(chop);
    k.run(v, o, t, t + dur + 0.12);
  }
  const breath = k.noiseSource(v, 'pink', t, dur + 0.05), air = k.filter(v, 'bandpass', c.mouth[1][0], 0.8);
  breath.connect(air).connect(keep(k.gain(2.2 * c.rasp))).connect(chop);
  const out = keep(k.gain(0));
  k.swell(out, t, 0.34, Math.min(0.06, dur * 0.12), dur);
  const torn = k.shaper(v, 5);
  chop.connect(torn);
  c.mouth.forEach(([hz, q, level], i) => {
    const f = k.filter(v, i ? 'bandpass' : 'lowpass', hz, q);
    f.frequency.setValueAtTime(hz * 0.75, t);
    f.frequency.linearRampToValueAtTime(hz * 1.15, t + rise);
    f.frequency.exponentialRampToValueAtTime(hz * 0.7, t + dur);
    torn.connect(f).connect(keep(k.gain(level))).connect(out);
  });
  out.connect(v.out);
  if (c.sub > 0.2 || tier !== 'chip') k.sub(v, t, Math.min(90, top * 0.5), 28, dur * 0.7, 0.5 * c.sub + 0.1, 0.04);
  if (who === 'volt_shrike') {
    // High voltage in the throat: arcs that snap at random, and a tone that is modulated to pieces.
    for (let i = 0, n = Math.ceil(dur * 14); i < n; i++) k.burst(v, t + k.rng() * dur * 0.9, { color: 'white', type: 'highpass', dur: 0.004 + k.rng() * 0.014, peak: 0.16, f0: 2200 + k.rng() * 2500, attack: 0.001 });
    const car = k.lfo(v, 'triangle', 1180, 640, t, dur), mod = k.lfo(v, 'sawtooth', 97, 61, t, dur), g = keep(k.gain(0));
    mod.connect(keep(k.gain(700))).connect(car.frequency);
    k.swell(g, t, 0.035, 0.03, dur * 0.8);
    car.connect(g).connect(v.out);
  }
  if (who === 'kraken_zero') k.scrape(v, t, { dur, base: 118, ratios: BEAM, q: 24, decay: dur, peak: 0.14, glide: 0.72, rasp: [13, 7], color: 'brown' });
  if (who === 'ironback' && tier !== 'chip') k.scrape(v, t, { dur: dur * 0.8, base: 74, ratios: BEAM, q: 18, decay: dur, peak: 0.12, glide: 0.8, rasp: [19, 9], color: 'brown' });
  k.commit(v);
  return v;
}
