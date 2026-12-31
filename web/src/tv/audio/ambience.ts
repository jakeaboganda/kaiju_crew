import type { Buses } from './buses';
import { pulseCurve, softClipCurve, type ArenaKind } from './dsp';
import type { Kit } from './voices';

/** Bed levels per arena: [rain, wind, hum]. */
const BEDS: Record<ArenaKind, [number, number, number]> = {
  harbor: [0.06, 0.02, 0],
  city: [0.05, 0.012, 0],
  caldera: [0, 0.09, 0],
  hangar: [0, 0, 0.07],
};

/**
 * Everything that runs continuously: the low rumble, the arena's weather bed, the bullet-time reactor
 * pulse and the end-of-turn tension swell. All of it is noise through filters or saws through a
 * low-pass and soft clip; levels are only ever eased, so nothing here can click.
 */
export class Ambience {
  private ctx: BaseAudioContext;
  private rumble: GainNode;
  private rain: GainNode;
  private rainSlow: GainNode;
  private wind: GainNode;
  private hum: GainNode;
  private reactor: GainNode;
  private arena: ArenaKind = 'harbor';
  private tension: { gain: GainNode; metal: GainNode; sub: GainNode; lp: BiquadFilterNode; oscs: OscillatorNode[]; trem: OscillatorNode; depth: GainNode } | null = null;
  private k = 0;
  /** With a soundtrack playing, the free-running reactor throb steps back so it cannot fight the beat. */
  music = false;
  /** The lobby has its own sound (ReadyRoom): no weather, no air handling, no mains hum. */
  quiet = false;

  constructor(private kit: Kit, private buses: Buses) {
    const ctx = (this.ctx = kit.ctx);
    const g = (v = 0) => kit.gain(v);
    const loop = (color: 'white' | 'pink' | 'brown', offset: number) => {
      const s = ctx.createBufferSource();
      s.buffer = kit.noise[color];
      s.loop = true;
      s.start(0, offset);
      return s;
    };
    const filter = (type: BiquadFilterType, hz: number, q = 0.707) => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = hz;
      f.Q.value = q;
      return f;
    };
    const slow = (hz: number, depth: number, target: AudioParam) => {
      const o = ctx.createOscillator();
      o.frequency.value = hz;
      const d = g(depth);
      o.connect(d).connect(target);
      o.start();
    };

    // Low rumble under everything.
    this.rumble = g();
    loop('brown', 0.3).connect(filter('lowpass', 110)).connect(this.rumble).connect(buses.world);

    // Rain: a high sheet of hiss plus the duller patter of drops on steel, both drifting in gusts.
    const rainMix = g(1);
    loop('white', 0.2).connect(filter('highpass', 2200)).connect(filter('lowpass', 8500)).connect(rainMix);
    const patter = g(1.5);
    loop('pink', 1.1).connect(filter('bandpass', 950, 0.6)).connect(patter).connect(rainMix);
    slow(0.13, 0.18, rainMix.gain);
    slow(0.31, 0.1, rainMix.gain);
    this.rain = g();
    rainMix.connect(this.rain).connect(buses.world);
    // In bullet-time the world bus is shut at 320 Hz, which would erase rain entirely. This tap keeps
    // a soft, band-limited veil of it audible so slow-mo still sounds wet rather than dead.
    this.rainSlow = g();
    rainMix.connect(filter('lowpass', 1500)).connect(filter('highpass', 380)).connect(this.rainSlow).connect(buses.direct);

    // Ash wind: a wandering band of pink noise over a low moan.
    const windBand = filter('bandpass', 430, 1.3);
    slow(0.11, 170, windBand.frequency);
    slow(0.043, 90, windBand.frequency);
    this.wind = g();
    loop('pink', 2.0).connect(windBand).connect(this.wind).connect(buses.world);
    const moan = g(1.4);
    loop('brown', 2.2).connect(filter('bandpass', 170, 2)).connect(moan).connect(this.wind);

    // Hangar: mains hum (saws through a low-pass, roughened by noise) and air handling.
    this.hum = g();
    const humLp = filter('lowpass', 230, 0.8);
    for (const hz of [50, 100.3, 150.4]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = hz;
      o.connect(humLp);
      o.start();
    }
    const rough = g(0.7);
    const grit = g(3);
    loop('brown', 3.1).connect(grit).connect(rough.gain);
    humLp.connect(rough).connect(this.hum).connect(buses.world);
    const air = g(1.2);
    loop('pink', 0.6).connect(filter('lowpass', 1100)).connect(air).connect(this.hum);

    // Reactor pulse: a slow LFO shaped into a spaced throb gates a 41 Hz sub and a band of rumble.
    const pulse = ctx.createWaveShaper();
    pulse.curve = pulseCurve(4);
    const beat = ctx.createOscillator();
    beat.frequency.value = 0.92;
    beat.connect(pulse);
    beat.start();
    const core = ctx.createOscillator();
    core.frequency.value = 41;
    const coreGate = g();
    pulse.connect(coreGate.gain);
    this.reactor = g();
    core.connect(coreGate).connect(this.reactor).connect(buses.sub);
    core.start();
    const bodyGate = g();
    pulse.connect(bodyGate.gain);
    const body = g(2.2);
    loop('brown', 1.7).connect(filter('bandpass', 84, 1.8)).connect(bodyGate).connect(body).connect(this.reactor);
  }

  setArena(kind: ArenaKind) {
    this.arena = kind;
    this.buses.setReverb(kind);
  }

  /** Per-frame: bed levels follow combat state and time scale. */
  update(scale: number, inCombat: boolean, slow: boolean, t: number) {
    const [rain, wind, hum] = BEDS[this.arena];
    const live = this.quiet ? 0 : inCombat ? 1 : 0.3;
    this.rumble.gain.setTargetAtTime(this.quiet ? 0 : inCombat ? 0.1 + scale * 0.08 : 0.03, t, 0.3);
    this.rain.gain.setTargetAtTime(rain * live, t, 0.3);
    this.rainSlow.gain.setTargetAtTime(slow ? rain * 1.2 : 0, t, slow ? 0.25 : 0.03);
    this.wind.gain.setTargetAtTime(wind * live, t, 0.4);
    this.hum.gain.setTargetAtTime(hum * live, t, 0.4);
    this.reactor.gain.setTargetAtTime(slow ? (this.music ? 0.12 : 0.38) : 0, t, slow ? 0.35 : 0.04);
  }

  /** 0..1 over the last 3 s of a bullet-time turn: low brass and strained metal climbing. */
  setTension(k: number, t: number) {
    k = Math.min(1, Math.max(0, k));
    if (k === this.k) return;
    if (k > 0 && !this.tension) this.tension = this.buildTension();
    this.k = k;
    const n = this.tension;
    if (!n) return;
    // Rises smoothly, but is cut dead when the turn breaks.
    const tau = k === 0 ? 0.025 : 0.09;
    n.gain.gain.setTargetAtTime(0.16 * Math.pow(k, 1.3), t, tau);
    n.metal.gain.setTargetAtTime(0.5 * k * k, t, tau);
    n.sub.gain.setTargetAtTime(0.32 * k, t, tau);
    if (k === 0) return;
    n.lp.frequency.setTargetAtTime(150 + 1100 * k * k, t, 0.09);
    n.oscs.forEach((o, i) => o.detune.setTargetAtTime((i % 2 ? 9 : -11) + 130 * k, t, 0.09));
    n.trem.frequency.setTargetAtTime(3 + 10 * k, t, 0.09);
    n.depth.gain.setTargetAtTime(0.3 * k, t, 0.09);
  }

  private buildTension() {
    const ctx = this.ctx;
    const kit = this.kit;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 150;
    lp.Q.value = 1.6;
    const oscs: OscillatorNode[] = [];
    const mix = kit.gain(0.28);
    for (const hz of [55, 82.3, 110.2]) {
      for (const cents of [-11, 9]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = hz;
        o.detune.value = cents;
        o.connect(mix);
        o.start();
        oscs.push(o);
      }
    }
    const clip = ctx.createWaveShaper();
    clip.curve = softClipCurve(3);
    const am = kit.gain(1);
    const trem = ctx.createOscillator();
    trem.frequency.value = 3;
    const depth = kit.gain(0);
    trem.connect(depth).connect(am.gain);
    trem.start();
    const gain = kit.gain(0);
    mix.connect(lp).connect(clip).connect(am).connect(gain);
    // Past the bullet-time low-pass, otherwise the swell would be buried with the rest of the world.
    gain.connect(this.buses.direct);
    const send = kit.gain(0.35);
    gain.connect(send).connect(this.buses.reverb);

    // Strained steel: pink noise held in three narrow inharmonic bands.
    const metal = kit.gain(0);
    const src = ctx.createBufferSource();
    src.buffer = kit.noise.pink;
    src.loop = true;
    src.start(0, 0.9);
    for (const hz of [233, 368, 541, 797]) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = hz;
      bp.Q.value = 45;
      const g = kit.gain(9);
      src.connect(bp).connect(g).connect(metal);
    }
    metal.connect(am);

    const sub = kit.gain(0);
    const s = ctx.createOscillator();
    s.frequency.value = 36.7;
    s.connect(sub).connect(this.buses.sub);
    s.start();
    oscs.push(s);
    return { gain, metal, sub, lp, oscs, trem, depth };
  }
}
