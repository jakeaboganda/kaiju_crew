// Pure DSP helpers: seeded randomness, noise buffers, waveshaper curves, procedural reverb impulses.

export type Rng = () => number;

/** Seeded PRNG so an offline soundtrack render is reproducible. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type NoiseColor = 'white' | 'pink' | 'brown';

/** A seamless-looping mono noise buffer normalised to 0.3 RMS. */
export function makeNoise(ctx: BaseAudioContext, color: NoiseColor, seconds: number, rng: Rng): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const fade = Math.floor(ctx.sampleRate * 0.05);
  const raw = new Float32Array(len + fade);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  let brown = 0;
  for (let i = 0; i < raw.length; i++) {
    const w = rng() * 2 - 1;
    if (color === 'white') raw[i] = w;
    else if (color === 'pink') {
      // Paul Kellet's pink filter.
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      raw[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
      b6 = w * 0.115926;
    } else {
      brown = (brown + 0.02 * w) / 1.02;
      raw[i] = brown;
    }
  }
  // Crossfade the overhang into the head so the loop point is inaudible.
  for (let i = 0; i < fade; i++) {
    const k = i / fade;
    raw[i] = raw[i] * k + raw[len + i] * (1 - k);
  }
  let sum = 0;
  for (let i = 0; i < len; i++) sum += raw[i] * raw[i];
  const norm = 0.3 / Math.sqrt(sum / len || 1);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = raw[i] * norm;
  return buf;
}

/** tanh soft-clip, unity at full scale. */
export function softClipCurve(drive: number, n = 2049): Float32Array<ArrayBuffer> {
  const c = new Float32Array(n);
  const k = Math.tanh(drive);
  for (let i = 0; i < n; i++) c[i] = Math.tanh(drive * ((i / (n - 1)) * 2 - 1)) / k;
  return c;
}

/**
 * Soft limiter over an input range of ±`range` (feed it through a 1/range gain): transparent below
 * `knee`, then bends towards `ceiling`, which it never exceeds.
 */
export function limiterCurve(range = 3, knee = 0.62, ceiling = 0.94, n = 8193): Float32Array<ArrayBuffer> {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = ((i / (n - 1)) * 2 - 1) * range;
    const a = Math.abs(x);
    const y = a <= knee ? a : knee + (ceiling - knee) * Math.tanh((a - knee) / (ceiling - knee));
    c[i] = Math.sign(x) * y;
  }
  return c;
}

/** Positive half of a sine raised to a power: a slow LFO becomes a deep, spaced pulse. */
export function pulseCurve(power = 4, n = 1025): Float32Array<ArrayBuffer> {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) c[i] = Math.pow(Math.max(0, (i / (n - 1)) * 2 - 1), power);
  return c;
}

export type ArenaKind = 'harbor' | 'city' | 'caldera' | 'hangar';

interface IrSpec {
  seconds: number;
  /** Time to fall 60 dB. */
  rt60: number;
  /** Tail low-pass at the start and at the end of the impulse (air absorption: tails get darker). */
  lp0: number;
  lp1: number;
  /** Discrete early reflections inside `earlyMs`. */
  early: number;
  earlyMs: number;
  /** 0..1 mix of short feedback combs (steel walls). */
  metallic: number;
}

const IR: Record<ArenaKind, IrSpec> = {
  // Open water: few, late reflections and a long dark tail.
  harbor: { seconds: 1.8, rt60: 1.7, lp0: 4200, lp1: 600, early: 7, earlyMs: 120, metallic: 0 },
  // Street canyon: dense slapback off buildings, same dark tail.
  city: { seconds: 1.8, rt60: 1.6, lp0: 5200, lp1: 750, early: 16, earlyMs: 95, metallic: 0 },
  // Crater bowl: darker and longer.
  caldera: { seconds: 2.4, rt60: 2.3, lp0: 2200, lp1: 320, early: 5, earlyMs: 150, metallic: 0 },
  // Steel shed: short, bright, ringing.
  hangar: { seconds: 0.9, rt60: 0.75, lp0: 9000, lp1: 2400, early: 20, earlyMs: 60, metallic: 0.55 },
};

/** Stereo reverb impulse: early reflections + exponentially decaying noise that darkens over time. */
export function makeImpulse(ctx: BaseAudioContext, kind: ArenaKind, rng: Rng): AudioBuffer {
  const s = IR[kind];
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * s.seconds);
  const buf = ctx.createBuffer(2, len, sr);
  const pre = Math.floor(sr * 0.012);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = pre; i < len; i++) {
      const t = (i - pre) / sr;
      const k = i / len;
      const cutoff = s.lp0 * Math.pow(s.lp1 / s.lp0, k);
      const a = 1 - Math.exp((-2 * Math.PI * cutoff) / sr);
      lp += a * ((rng() * 2 - 1) - lp);
      // Diffuse build-up over the first 25 ms, then the exponential tail.
      const build = Math.min(1, t / 0.025);
      d[i] = lp * build * Math.exp((-6.91 * t) / s.rt60) * Math.sqrt(s.lp0 / cutoff);
    }
    for (let e = 0; e < s.early; e++) {
      const t = 0.006 + rng() * (s.earlyMs / 1000);
      const i = Math.floor(t * sr);
      const amp = (rng() < 0.5 ? -1 : 1) * (0.9 - 0.6 * (t / (s.earlyMs / 1000))) * (e % 2 === ch ? 1 : 0.45);
      // Three-sample smear: a hard wall, not a click.
      if (i + 2 < len) {
        d[i] += amp * 0.5;
        d[i + 1] += amp;
        d[i + 2] += amp * 0.5;
      }
    }
    if (s.metallic > 0) {
      for (const ms of [3.1 + ch * 0.4, 4.7, 7.3 - ch * 0.5]) {
        const delay = Math.floor((ms / 1000) * sr);
        for (let i = delay; i < len; i++) d[i] += d[i - delay] * 0.62 * s.metallic;
      }
    }
    const fade = Math.floor(len * 0.06);
    for (let i = 0; i < fade; i++) d[len - 1 - i] *= i / fade;
  }
  return buf;
}

// Inharmonic partial ratios. None of these line up into a musical chord, which is the point.
/** Struck steel plate. */
export const PLATE = [1, 1.58, 2.24, 2.92, 3.47, 4.11, 5.43, 6.79];
/** Free steel beam (bar modes). */
export const BEAM = [1, 2.76, 5.4, 8.93, 13.34];
/** Small relay housing / latch. */
export const LATCH = [1, 1.93, 3.17, 4.61, 6.42, 9.3];
/** Concrete slab: dense, low, dull. */
export const SLAB = [1, 1.31, 1.72, 2.2, 2.63, 3.4];
