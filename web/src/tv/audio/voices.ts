import type { Buses } from './buses';
import { makeNoise, softClipCurve, type NoiseColor, type Rng } from './dsp';

/** Hard cap on simultaneous one-shots; the oldest is faded out to make room. */
const MAX_VOICES = 18;

export type BusName = 'world' | 'direct' | 'ui';

/** One sound event: every node it owns, so the lot can be torn down when its last source ends. */
export class Voice {
  readonly nodes: AudioNode[] = [];
  readonly sources: AudioScheduledSourceNode[] = [];
  end = 0;
  constructor(readonly out: GainNode, readonly sub: GainNode) {}
}

export interface BurstOpts {
  color?: NoiseColor;
  dur: number;
  peak: number;
  attack?: number;
  type?: BiquadFilterType;
  f0: number;
  f1?: number;
  q?: number;
}

export interface BankOpts {
  base: number;
  ratios: number[];
  q: number;
  /** Ring time of the lowest band in seconds; higher bands die sooner. */
  decay: number;
  peak: number;
  /** Multiply every band frequency by this over the decay (groan < 1, strain > 1). */
  glide?: number;
  /** Per-band level roll-off (1 = flat, 0.7 = dark). */
  tilt?: number;
  attack?: number;
  /** Seconds the glide takes (defaults to `decay`). */
  glideTime?: number;
}

export interface BrassOpts {
  freqs: number[];
  dur: number;
  attack: number;
  peak: number;
  /** Low-pass cutoff at the start, at the top of the swell and at the end. */
  lp: [number, number, number];
  /** Pitch multiplier reached at the end (a sagging horn < 1). */
  glide?: number;
  drive?: number;
  /** Tremolo rate at the start and end, for an unstable hum. */
  flutter?: [number, number];
}

/** Voice bookkeeping plus the layered building blocks every sound is made of. */
export class Kit {
  readonly ctx: BaseAudioContext;
  readonly noise: Record<NoiseColor, AudioBuffer>;
  private active: Voice[] = [];
  private curves = new Map<number, Float32Array<ArrayBuffer>>();

  constructor(readonly buses: Buses, readonly rng: Rng) {
    this.ctx = buses.ctx;
    this.noise = {
      white: makeNoise(this.ctx, 'white', 2, rng),
      pink: makeNoise(this.ctx, 'pink', 3, rng),
      brown: makeNoise(this.ctx, 'brown', 4, rng),
    };
  }

  get voices() {
    return this.active.length;
  }

  // ---------------------------------------------------------------- voice lifecycle

  /** Open a voice on `bus` with `send` of it going to the reverb. Call `commit` when it is built. */
  voice(bus: BusName, send = 0, level = 1): Voice {
    while (this.active.length >= MAX_VOICES) this.steal(this.active[0]);
    const out = this.gain(level);
    const sub = this.gain(level);
    const v = new Voice(out, sub);
    v.nodes.push(out, sub);
    out.connect(this.buses[bus]);
    sub.connect(this.buses.sub);
    if (send > 0) {
      const s = this.gain(send);
      out.connect(s).connect(this.buses.reverb);
      v.nodes.push(s);
    }
    this.active.push(v);
    return v;
  }

  /** Arm the teardown: when the voice's last source stops, disconnect everything it owns. */
  commit(v: Voice) {
    const last = v.sources[v.sources.length - 1];
    if (!last) return this.release(v);
    // A silent sentinel that outlives every layer keeps the teardown to a single listener.
    const sentinel = this.ctx.createConstantSource();
    sentinel.offset.value = 0;
    sentinel.connect(v.out);
    sentinel.start();
    sentinel.stop(v.end + 0.05);
    v.nodes.push(sentinel);
    v.sources.push(sentinel);
    sentinel.onended = () => this.release(v);
  }

  private release(v: Voice) {
    const i = this.active.indexOf(v);
    if (i < 0) return;
    this.active.splice(i, 1);
    for (const n of v.nodes) n.disconnect();
  }

  /** Half or whole, over a few milliseconds. */
  fadeTo(v: Voice, level: number, tau = 0.03) {
    v.out.gain.setTargetAtTime(level, this.ctx.currentTime, tau);
  }

  steal(v: Voice) {
    const t = this.ctx.currentTime;
    for (const g of [v.out, v.sub]) {
      g.gain.cancelScheduledValues(t);
      g.gain.setTargetAtTime(0, t, 0.012);
    }
    for (const s of v.sources) {
      try {
        s.stop(t + 0.08);
      } catch {
        /* never started */
      }
    }
    // Out of the cap immediately; its nodes are dropped once it has faded.
    const i = this.active.indexOf(v);
    if (i >= 0) this.active.splice(i, 1);
    const last = v.sources[v.sources.length - 1];
    if (last) last.onended = () => v.nodes.forEach((n) => n.disconnect());
    else v.nodes.forEach((n) => n.disconnect());
  }

  // ---------------------------------------------------------------- plumbing

  gain(value = 1): GainNode {
    const g = this.ctx.createGain();
    g.gain.value = value;
    return g;
  }

  private own<T extends AudioNode>(v: Voice, ...nodes: T[]): T {
    v.nodes.push(...nodes);
    return nodes[0];
  }

  /** Start/stop a source and register it with the voice. */
  run(v: Voice, s: AudioScheduledSourceNode, t0: number, t1: number, offset?: number) {
    if (offset !== undefined) (s as AudioBufferSourceNode).start(t0, offset);
    else s.start(t0);
    s.stop(t1);
    v.sources.push(s);
    v.nodes.push(s);
    if (t1 > v.end) v.end = t1;
  }

  /** Percussive envelope on a gain that starts silent. */
  env(g: GainNode, t: number, peak: number, attack: number, decay: number) {
    g.gain.value = 0;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  /** Swell envelope: rise to `peak` over `attack`, then fall away until `t + dur`. */
  swell(g: GainNode, t: number, peak: number, attack: number, dur: number) {
    g.gain.value = 0;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.gain.setTargetAtTime(0, t + attack, Math.max(0.02, (dur - attack) / 4.5));
  }

  shaper(v: Voice, drive: number): WaveShaperNode {
    let c = this.curves.get(drive);
    if (!c) this.curves.set(drive, (c = softClipCurve(drive)));
    const w = this.own(v, this.ctx.createWaveShaper());
    w.curve = c;
    return w;
  }

  filter(v: Voice, type: BiquadFilterType, hz: number, q = 0.707): BiquadFilterNode {
    const f = this.own(v, this.ctx.createBiquadFilter());
    f.type = type;
    f.frequency.value = Math.min(hz, this.ctx.sampleRate * 0.45);
    f.Q.value = q;
    return f;
  }

  /** A raw looping noise source running over [t, t + dur]. */
  noiseSource(v: Voice, color: NoiseColor, t: number, dur: number): AudioBufferSourceNode {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise[color];
    s.loop = true;
    this.run(v, s, t, t + dur + 0.05, this.rng() * (s.buffer.duration - 0.1));
    return s;
  }

  /** A modulation oscillator (LFO). Never routed to a bus on its own. */
  lfo(v: Voice, type: OscillatorType, hz0: number, hz1: number, t: number, dur: number): OscillatorNode {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(hz0, t);
    if (hz1 !== hz0) o.frequency.exponentialRampToValueAtTime(hz1, t + dur);
    this.run(v, o, t, t + dur + 0.05);
    return o;
  }

  // ---------------------------------------------------------------- layers

  /** Sub-bass body: a pitch-dropping sine on the sub bus (soft-clipped there, never ducked). */
  sub(v: Voice, t: number, f0: number, f1: number, dur: number, peak: number, attack = 0.006) {
    const o = this.ctx.createOscillator();
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(18, f1), t + (attack + dur) * 0.7);
    const g = this.own(v, this.gain(0));
    this.env(g, t, peak, attack, dur);
    o.connect(g).connect(v.sub);
    this.run(v, o, t, t + attack + dur + 0.05);
  }

  /** Short low knock on the voice's own bus (for dry UI thumps that must not hit the sub bus). */
  thump(v: Voice, t: number, f0: number, f1: number, dur: number, peak: number) {
    const o = this.ctx.createOscillator();
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = this.own(v, this.gain(0));
    this.env(g, t, peak, 0.002, dur);
    const clip = this.shaper(v, 2.5);
    o.connect(g).connect(clip).connect(v.out);
    this.run(v, o, t, t + dur + 0.05);
  }

  /** Filtered noise burst (concrete, air, debris). Returns its output so it can also excite a bank. */
  burst(v: Voice, t: number, o: BurstOpts, dest: AudioNode | null = v.out): GainNode {
    const attack = o.attack ?? 0.004;
    const s = this.noiseSource(v, o.color ?? 'brown', t, attack + o.dur);
    const f = this.filter(v, o.type ?? 'lowpass', o.f0, o.q ?? 0.7);
    f.frequency.setValueAtTime(Math.min(o.f0, this.ctx.sampleRate * 0.45), t);
    if (o.f1 !== undefined && o.f1 !== o.f0) f.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), t + attack + o.dur);
    const g = this.own(v, this.gain(0));
    this.env(g, t, o.peak, attack, o.dur);
    s.connect(f).connect(g);
    if (dest) g.connect(dest);
    return g;
  }

  /**
   * Inharmonic resonator bank: `input` drives N band-pass filters at `base × ratio`, each with its
   * own decay. Fed a click it rings like struck steel; fed sustained noise it screams or groans.
   */
  bank(v: Voice, input: AudioNode, t: number, o: BankOpts, dest: AudioNode = v.out) {
    const nyq = this.ctx.sampleRate * 0.45;
    const attack = o.attack ?? 0.003;
    // A narrow band passes little noise power: make up for it so `peak` means roughly the same at any Q.
    const makeup = Math.sqrt(o.q) * 1.6;
    o.ratios.forEach((r, i) => {
      const hz = o.base * r;
      if (hz >= nyq) return;
      const f = this.filter(v, 'bandpass', hz, o.q);
      if (o.glide && o.glide !== 1) {
        f.frequency.setValueAtTime(hz, t);
        f.frequency.exponentialRampToValueAtTime(Math.min(nyq, hz * o.glide), t + (o.glideTime ?? o.decay));
      }
      const g = this.own(v, this.gain(0));
      const decay = o.decay / (1 + i * 0.4);
      this.env(g, t, o.peak * makeup * Math.pow(o.tilt ?? 0.8, i), attack, decay);
      input.connect(f).connect(g).connect(dest);
      if (t + attack + decay > v.end) v.end = t + attack + decay;
    });
  }

  /** Struck metal: a millisecond-scale noise strike into a resonator bank. */
  metal(v: Voice, t: number, o: BankOpts & { strike?: number; color?: NoiseColor }) {
    const strike = o.strike ?? 0.012;
    const s = this.noiseSource(v, o.color ?? 'white', t, o.decay);
    const x = this.own(v, this.gain(0));
    x.gain.setValueAtTime(1, t);
    // Falls to a faint residue rather than silence: the band envelopes then shape a rough, noisy ring
    // instead of a clean bell tone.
    x.gain.setTargetAtTime(0.08, t + 0.002, strike / 2);
    s.connect(x);
    this.bank(v, x, t, o);
  }

  /**
   * Bowed / torn metal: sustained noise chopped by a stick-slip rasp and forced through a gliding
   * resonator bank. `rasp` is the chop rate in Hz at the start and end.
   */
  scrape(v: Voice, t: number, o: BankOpts & { dur: number; rasp: [number, number]; color?: NoiseColor }) {
    const s = this.noiseSource(v, o.color ?? 'pink', t, o.dur);
    const chop = this.own(v, this.gain(0.55));
    const l = this.lfo(v, 'sawtooth', o.rasp[0], o.rasp[1], t, o.dur);
    const depth = this.own(v, this.gain(0.45));
    l.connect(depth).connect(chop.gain);
    s.connect(chop);
    const attack = o.attack ?? o.dur * 0.12;
    this.bank(v, chop, t, { ...o, attack, decay: o.dur - attack, glideTime: o.dur });
  }

  /** Pneumatic release: band-limited white noise with a fast valve attack and a falling tail. */
  hiss(v: Voice, t: number, dur: number, peak: number, f0: number, f1: number, attack = 0.012) {
    this.burst(v, t, { color: 'white', type: 'bandpass', dur, peak, f0, f1, q: 0.8, attack });
    this.burst(v, t, { color: 'pink', type: 'lowpass', dur: dur * 0.6, peak: peak * 0.8, f0: 500, f1: 180, attack });
  }

  /**
   * Low brass / reactor-horn body: detuned saw pairs → resonant low-pass that opens with the swell →
   * soft clip, plus a breath-noise layer under the same envelope.
   */
  brass(v: Voice, t: number, o: BrassOpts, dest: AudioNode = v.out) {
    const end = t + o.dur;
    const lp = this.filter(v, 'lowpass', o.lp[0], 1.3);
    lp.frequency.setValueAtTime(o.lp[0], t);
    lp.frequency.exponentialRampToValueAtTime(o.lp[1], t + o.attack);
    lp.frequency.exponentialRampToValueAtTime(o.lp[2], end);
    const mix = this.own(v, this.gain(0.5 / Math.sqrt(o.freqs.length)));
    for (const f of o.freqs) {
      for (const cents of [-9, 8]) {
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.detune.value = cents + (this.rng() - 0.5) * 6;
        osc.frequency.setValueAtTime(f, t);
        if (o.glide && o.glide !== 1) osc.frequency.exponentialRampToValueAtTime(f * o.glide, end);
        osc.connect(mix);
        this.run(v, osc, t, end + 0.3);
      }
    }
    const breath = this.noiseSource(v, 'pink', t, o.dur + 0.25);
    const bf = this.filter(v, 'bandpass', o.freqs[0] * 5, 0.9);
    const bg = this.own(v, this.gain(0.35));
    breath.connect(bf).connect(bg).connect(lp);
    const body = this.own(v, this.gain(0));
    this.swell(body, t, 1, o.attack, o.dur);
    let tail: AudioNode = mix.connect(lp).connect(this.shaper(v, o.drive ?? 2)).connect(body);
    if (o.flutter) {
      const am = this.own(v, this.gain(0.72));
      const l = this.lfo(v, 'sine', o.flutter[0], o.flutter[1], t, o.dur + 0.25);
      const depth = this.own(v, this.gain(0.28));
      l.connect(depth).connect(am.gain);
      tail = tail.connect(am);
    }
    const level = this.own(v, this.gain(o.peak));
    tail.connect(level).connect(dest);
  }

  /**
   * Dry mechanical relay: a hard contact strike ringing a small steel housing, a low armature knock,
   * and a quieter contact bounce a few milliseconds later. `weight` 0 = light click, 1 = heavy latch.
   */
  relay(v: Voice, t: number, weight: number, base: number, ratios: number[], peak = 1) {
    const strike = (at: number, amp: number) => {
      this.burst(v, at, { color: 'white', type: 'highpass', dur: 0.006 + weight * 0.006, peak: 0.7 * amp, f0: 1800, attack: 0.001 });
      this.metal(v, at, { base, ratios, q: 11, decay: 0.035 + weight * 0.07, peak: 0.6 * amp, strike: 0.004, tilt: 0.78 });
    };
    strike(t, peak);
    strike(t + 0.016 + weight * 0.02, peak * 0.4);
    this.thump(v, t, 190 - weight * 50, 84 - weight * 22, 0.025 + weight * 0.045, peak * (0.07 + weight * 0.16));
  }

  /** Play a decoded foley clip through a voice. */
  sample(v: Voice, t: number, buffer: AudioBuffer, gain: number) {
    const s = this.ctx.createBufferSource();
    s.buffer = buffer;
    const g = this.own(v, this.gain(gain));
    s.connect(g).connect(v.out);
    this.run(v, s, t, t + buffer.duration + 0.02);
  }
}
