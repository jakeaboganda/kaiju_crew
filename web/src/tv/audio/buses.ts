import { limiterCurve, makeImpulse, softClipCurve, type ArenaKind, type Rng } from './dsp';

/** Depth and length of the pre-impact silence vacuum. */
export const VACUUM_SECONDS = 0.065;
const VACUUM_GAIN = Math.pow(10, -24 / 20);
const MASTER = 0.54;
/** Headroom: effects and soundtrack both sit 5 dB down, so a pile-up stays out of the limiter. */
const TRIM = Math.pow(10, -5 / 20);
export const LP_CLOSED = 320;
export const LP_OPEN = 20000;

/**
 * Signal graph.
 *
 *   world  ─ bullet-time low-pass ─┐
 *   direct ────────────────────────┤
 *   ui     ────────────────────────┼─ duck ─┐
 *   reverb ─ convolver ────────────┘        ├─ master ─ compressor ─ soft limiter ─ destination
 *   sub    ─ soft clip ─────────────────────┘
 *
 * The three legs above meet in `sfx` (the SFX volume); `music` joins it at the master, so the
 * soundtrack and the effects share one compressor and limiter.
 *
 * `world` carries everything that lives out in the arena air (weather beds, roars, charge hums) and
 * is what bullet-time muffles. `direct` carries hits, which must stay sharp through a hit-stop frame.
 * `ui` is the dry cockpit relay layer. `sub` skips the duck so the vacuum never thins the low end.
 */
export class Buses {
  readonly world: GainNode;
  readonly direct: GainNode;
  readonly ui: GainNode;
  readonly sub: GainNode;
  readonly reverb: GainNode;
  /** Input for the adaptive soundtrack. */
  readonly music: GainNode;
  /** Input for the Commander's radio. Not part of the SFX volume, never ducked. */
  readonly voice: GainNode;
  private sfx: GainNode;
  private lp: BiquadFilterNode[];
  private duckGain: GainNode;
  private mainOut: GainNode;
  private subOut: GainNode;
  private master: GainNode;
  private convolver: ConvolverNode;
  private impulses = new Map<ArenaKind, AudioBuffer>();

  constructor(readonly ctx: BaseAudioContext, private rng: Rng, muted: boolean) {
    const g = (v = 1) => {
      const n = ctx.createGain();
      n.gain.value = v;
      return n;
    };
    this.master = g(muted ? 0 : MASTER);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 12;
    comp.ratio.value = 6;
    comp.attack.value = 0.005;
    comp.release.value = 0.18;
    const RANGE = 3;
    const limiter = ctx.createWaveShaper();
    // Only a safety net: straight up to 0.88, which the loudest pile-up in the game just reaches.
    limiter.curve = limiterCurve(RANGE, 0.88, 0.97);
    this.master.connect(comp).connect(g(1 / RANGE)).connect(limiter).connect(ctx.destination);

    this.sfx = g();
    this.sfx.connect(g(TRIM)).connect(this.master);
    this.music = g();
    this.music.connect(g(TRIM)).connect(this.master);
    this.voice = g(1.95);
    this.voice.connect(this.master);

    this.mainOut = g();
    this.duckGain = g();
    this.duckGain.connect(this.mainOut).connect(this.sfx);

    this.world = g(1.5);
    this.lp = [0.707, 0.9].map((q) => {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = LP_OPEN;
      f.Q.value = q;
      return f;
    });
    this.world.connect(this.lp[0]).connect(this.lp[1]).connect(this.duckGain);
    this.direct = g(2.2);
    this.direct.connect(this.duckGain);
    this.ui = g();
    this.ui.connect(this.duckGain);

    this.reverb = g();
    this.convolver = ctx.createConvolver();
    this.reverb.connect(this.convolver).connect(g(3)).connect(this.duckGain);
    this.setReverb('harbor');

    this.sub = g(0.5);
    const clip = ctx.createWaveShaper();
    clip.curve = softClipCurve(1.6);
    clip.oversample = '2x';
    this.subOut = g(0.85);
    this.sub.connect(clip).connect(this.subOut).connect(this.sfx);
  }

  setMuted(m: boolean) {
    this.master.gain.setTargetAtTime(m ? 0 : MASTER, this.ctx.currentTime, 0.03);
  }

  setSfxVolume(v: number) {
    this.sfx.gain.setTargetAtTime(Math.min(1, Math.max(0, v)), this.ctx.currentTime, 0.03);
  }

  setReverb(kind: ArenaKind) {
    let ir = this.impulses.get(kind);
    if (!ir) this.impulses.set(kind, (ir = makeImpulse(this.ctx, kind, this.rng)));
    if (this.convolver.buffer !== ir) this.convolver.buffer = ir;
  }

  /** Duck everything but the sub bus to -24 dB from `t` for 65 ms. Returns when the vacuum ends. */
  duck(t: number): number {
    const end = t + VACUUM_SECONDS;
    const p = this.duckGain.gain;
    p.cancelScheduledValues(t);
    p.setValueAtTime(1, t);
    p.linearRampToValueAtTime(VACUUM_GAIN, t + 0.004);
    p.setValueAtTime(VACUUM_GAIN, end - 0.002);
    p.linearRampToValueAtTime(1, end);
    return end;
  }

  /** Ease the bullet-time low-pass towards `hz`. */
  lowpassTo(hz: number, t: number, tau: number) {
    for (const f of this.lp) f.frequency.setTargetAtTime(hz, t, tau);
  }

  /** Rip the bullet-time low-pass open: 320 Hz → 20 kHz inside `seconds`. */
  lowpassOpen(t: number, seconds = 0.02) {
    for (const f of this.lp) {
      const p = f.frequency;
      p.cancelScheduledValues(t);
      p.setValueAtTime(Math.max(LP_CLOSED, Math.min(LP_OPEN, p.value)), t);
      p.exponentialRampToValueAtTime(LP_OPEN, t + seconds);
    }
  }

  /** Diagnostics (scripts/audio-check.mjs): listen to one half of the mix. */
  solo(which: 'all' | 'sub' | 'main') {
    this.mainOut.gain.value = which === 'sub' ? 0 : 1;
    this.subOut.gain.value = which === 'main' ? 0 : 0.85;
  }
}
