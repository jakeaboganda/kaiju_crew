import type { Kit } from './voices';

/** Level of the pad: about -17 dBFS RMS out of the speakers with the music volume where it starts (70%). */
const LEVEL = 2.4;
/** Resonant low-pass: centre and swing in Hz, breathing once every eight seconds. */
const CUT = 270, SWING = 85, BREATH_HZ = 0.12;
const D1 = 36.71, A1 = 55, D2 = 73.42, D4 = 293.66;

/**
 * The lobby: a warm fifth on D held by detuned oscillators behind a slow low-pass, and now and then a
 * sonar a long way out over the water. There is no noise source in it, so there is nothing to hiss.
 * It plays into the soundtrack's own ducking, so the Commander is always heard over it.
 */
export class ReadyRoom {
  private out: GainNode;
  private sea: GainNode;
  private on = false;
  private pingAt = Infinity;

  constructor(private kit: Kit, dest: AudioNode) {
    const ctx = kit.ctx;
    this.out = kit.gain(0);
    this.out.connect(dest);
    const mix = kit.gain(LEVEL);
    const [a, b] = [1.1, 0.6].map((q) => {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = CUT;
      f.Q.value = q;
      return f;
    });
    mix.connect(a).connect(b).connect(this.out);
    const lfo = (hz: number, depth: number, to: AudioParam[]) => {
      const o = ctx.createOscillator(), d = kit.gain(depth);
      o.frequency.value = hz;
      o.connect(d);
      for (const p of to) d.connect(p);
      o.start();
    };
    lfo(BREATH_HZ, SWING, [a.frequency, b.frequency]);
    // [pitch, wave, level]; each is a pair a few cents apart, one to either side.
    const parts: [number, OscillatorType, number][] = [[D1, 'triangle', 0.2], [A1, 'sawtooth', 0.17], [D2, 'sawtooth', 0.17], [2 * A1, 'triangle', 0.17]];
    parts.forEach(([hz, type, level], i) => {
      for (const side of [-1, 1]) {
        const o = ctx.createOscillator(), pan = ctx.createStereoPanner();
        o.type = type;
        o.frequency.value = hz;
        o.detune.value = side * (3 + i);
        pan.pan.value = side * 0.12 * i;
        const one = kit.gain(level);
        lfo(0.043 + 0.017 * i, 0.2 * level, [one.gain]);
        o.connect(one).connect(pan).connect(mix);
        o.start();
      }
    });
    // The sonar's echo: each return later, softer and duller than the last.
    this.sea = kit.gain(1);
    const delay = ctx.createDelay(1), dull = ctx.createBiquadFilter(), back = kit.gain(0.42);
    delay.delayTime.value = 0.46;
    dull.type = 'lowpass';
    dull.frequency.value = 340;
    this.sea.connect(this.out);
    this.sea.connect(delay).connect(dull).connect(back).connect(delay);
    back.connect(this.out);
  }

  /** Fades up slowly; leaves quicker, under the ignition. */
  set(on: boolean, t: number) {
    if (on === this.on) return;
    this.on = on;
    this.out.gain.setTargetAtTime(on ? 1 : 0, t, on ? 0.9 : 0.4);
    this.pingAt = on ? t + 3 : Infinity;
  }

  /** Every frame. */
  update(t: number) {
    if (t < this.pingAt) return;
    this.pingAt = t + 4.5 + 1.5 * this.kit.rng();
    const o = this.kit.ctx.createOscillator(), g = this.kit.gain(0);
    o.frequency.setValueAtTime(D4, t);
    o.frequency.linearRampToValueAtTime(D4 * 0.985, t + 0.9);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.13, t + 0.025);
    g.gain.setTargetAtTime(0, t + 0.025, 0.2);
    o.connect(g).connect(this.sea);
    o.start(t);
    o.stop(t + 1.6);
    o.onended = () => g.disconnect();
  }
}
