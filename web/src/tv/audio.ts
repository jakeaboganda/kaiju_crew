// Procedural WebAudio impact synth — no audio files. Two buses:
//   ambience (heartbeat, rumble, charge whines) → low-pass that opens as time speeds up
//   impacts (slashes, hits, chimes, roars)      → straight to the master
export class AudioSynth {
  private ctx: BaseAudioContext | null = null;
  private master!: GainNode;
  private ambience!: GainNode;
  private lowpass!: BiquadFilterNode;
  private impacts!: GainNode;
  private noise!: AudioBuffer;
  private rumble: GainNode | null = null;
  private nextBeat = 0;
  private beating = false;
  private unleashUntil = 0;
  muted = false;

  /** Pass an OfflineAudioContext to render a soundtrack faster than real time (demo capture). */
  constructor(private offline?: OfflineAudioContext) {}

  get running() {
    return this.offline ? this.ctx !== null : this.ctx?.state === 'running';
  }

  /** Must be called from a user gesture at least once (browser autoplay policy). */
  async unlock() {
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as any).webkitAudioContext;
      if (!Ctx && !this.offline) return;
      const ctx: BaseAudioContext = this.offline ?? new Ctx();
      this.ctx = ctx;
      this.master = ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.8;
      const comp = ctx.createDynamicsCompressor();
      this.master.connect(comp).connect(ctx.destination);
      this.lowpass = ctx.createBiquadFilter();
      this.lowpass.type = 'lowpass';
      this.lowpass.frequency.value = 360;
      this.lowpass.Q.value = 0.9;
      this.ambience = ctx.createGain();
      this.ambience.connect(this.lowpass).connect(this.master);
      this.impacts = ctx.createGain();
      this.impacts.connect(this.master);
      const len = ctx.sampleRate * 2;
      this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) {
        // Half white, half brown so one buffer serves hiss and rumble.
        const w = Math.random() * 2 - 1;
        last = (last + 0.03 * w) / 1.03;
        d[i] = w * 0.5 + last * 6;
      }
      // Constant low rumble bed.
      const src = this.noiseSource(true);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 110;
      this.rumble = ctx.createGain();
      this.rumble.gain.value = 0;
      src.connect(lp).connect(this.rumble).connect(this.ambience);
      src.start();
    }
    if (!this.offline && this.ctx.state !== 'running') await (this.ctx as AudioContext).resume().catch(() => undefined);
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.03);
  }

  /** Call every frame: muffles the ambience bus in bullet-time and opens it at full speed. */
  setTimeScale(scale: number, inCombat: boolean) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    // 360 Hz in bullet-time, wide open (20 kHz) at full speed.
    if (t >= this.unleashUntil) this.lowpass.frequency.setTargetAtTime(360 + scale * scale * 19640, t, 0.06);
    this.rumble?.gain.setTargetAtTime(inCombat ? 0.5 + scale * 0.4 : 0.12, t, 0.3);
    this.beating = inCombat && scale < 0.5;
    if (this.beating && t >= this.nextBeat) {
      this.heartbeat(t + 0.02);
      this.nextBeat = t + 1.05;
    }
  }

  private noiseSource(loop = false): AudioBufferSourceNode {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.noise;
    s.loop = loop;
    return s;
  }

  private env(g: GainNode, t: number, peak: number, attack: number, decay: number) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  private tone(type: OscillatorType, f0: number, f1: number, t: number, dur: number, peak: number, bus: AudioNode, attack = 0.005) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    const g = ctx.createGain();
    this.env(g, t, peak, attack, dur);
    o.connect(g).connect(bus);
    o.start(t);
    o.stop(t + dur + attack + 0.05);
  }

  private hiss(t: number, dur: number, peak: number, type: BiquadFilterType, f0: number, f1: number, q: number, bus: AudioNode, attack = 0.004) {
    const ctx = this.ctx!;
    const s = this.noiseSource();
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    this.env(g, t, peak, attack, dur);
    s.connect(f).connect(g).connect(bus);
    s.start(t, Math.random());
    s.stop(t + dur + attack + 0.05);
  }

  private get t() {
    return this.ctx!.currentTime;
  }
  private get ok() {
    return this.ctx !== null && (this.offline !== undefined || this.ctx.state === 'running');
  }

  private heartbeat(t: number) {
    this.tone('sine', 62, 38, t, 0.16, 0.9, this.ambience);
    this.tone('sine', 54, 34, t + 0.24, 0.2, 0.6, this.ambience);
  }

  // ------------------------------------------------------------------ one-shots

  /** Sharp metallic slash: bright noise sweep + inharmonic ring. */
  slash() {
    if (!this.ok) return;
    const t = this.t;
    this.hiss(t, 0.16, 0.5, 'bandpass', 5200, 1400, 1.2, this.impacts);
    for (const f of [1870, 2930, 4410]) this.tone('triangle', f, f * 0.985, t + 0.02, 0.32, 0.07, this.impacts);
  }
  missiles() {
    if (!this.ok) return;
    const t = this.t;
    for (let i = 0; i < 4; i++) this.hiss(t + i * 0.05, 0.3, 0.2, 'bandpass', 900 + i * 250, 2600, 2, this.impacts, 0.02);
  }
  railgun() {
    if (!this.ok) return;
    const t = this.t;
    this.tone('sawtooth', 2400, 70, t, 0.38, 0.3, this.impacts);
    this.hiss(t, 0.25, 0.4, 'highpass', 3000, 800, 0.7, this.impacts);
  }
  /** Sub-bass drop for heavy hits; `power` 0..1. */
  impact(power: number) {
    if (!this.ok) return;
    const t = this.t;
    this.tone('sine', 120 + power * 50, 32, t, 0.3 + power * 0.35, 0.6 + power * 0.4, this.impacts);
    this.hiss(t, 0.12 + power * 0.1, 0.35 + power * 0.3, 'lowpass', 2600, 300, 0.7, this.impacts);
  }
  partBreak() {
    if (!this.ok) return;
    const t = this.t;
    this.tone('sine', 150, 24, t, 1.1, 1.0, this.impacts);
    this.hiss(t, 0.5, 0.7, 'lowpass', 4200, 180, 0.8, this.impacts);
    for (let i = 0; i < 7; i++) this.hiss(t + 0.08 + Math.random() * 0.6, 0.05, 0.25, 'bandpass', 1500 + Math.random() * 4000, 900, 6, this.impacts);
  }
  /** Rising whine while an enemy part charges (ambience bus, so it is muffled in bullet-time). */
  chargeWhine(seconds = 1.6) {
    if (!this.ok) return;
    const t = this.t;
    this.tone('sawtooth', 110, 880, t, seconds, 0.22, this.ambience, 0.3);
    this.tone('sine', 220, 1760, t, seconds, 0.12, this.impacts, 0.5);
  }
  shield() {
    if (!this.ok) return;
    const t = this.t;
    this.tone('sine', 880, 884, t, 0.5, 0.16, this.impacts);
    this.tone('sine', 1320, 1316, t + 0.03, 0.6, 0.11, this.impacts);
  }
  /** Shield-parry chime: bright stacked fifths with a shimmer tail. */
  perfectBlock() {
    if (!this.ok) return;
    const t = this.t;
    [784, 1175, 1568, 2349, 3136].forEach((f, i) => this.tone('sine', f, f * 1.002, t + i * 0.035, 1.6, 0.16, this.impacts));
    this.hiss(t, 1.2, 0.18, 'highpass', 6000, 9000, 0.7, this.impacts, 0.02);
    this.impact(0.6);
  }
  vent() {
    if (!this.ok) return;
    this.hiss(this.t, 0.7, 0.35, 'highpass', 1800, 5200, 0.7, this.impacts, 0.05);
  }
  emp() {
    if (!this.ok) return;
    const t = this.t;
    this.tone('square', 90, 1400, t, 0.28, 0.14, this.impacts);
    this.tone('sine', 60, 30, t + 0.25, 0.5, 0.6, this.impacts);
  }
  flick() {
    if (!this.ok) return;
    const t = this.t;
    this.tone('sine', 520, 1560, t, 0.14, 0.14, this.impacts);
    this.tone('sine', 1040, 2080, t + 0.07, 0.12, 0.1, this.impacts);
  }
  /** Full-spectrum Kaiju roar: growling saws + formant noise with a slow wobble. */
  roar(power = 1) {
    if (!this.ok) return;
    const ctx = this.ctx!;
    const t = this.t;
    const dur = 1.1 + power * 0.7;
    const out = ctx.createGain();
    this.env(out, t, 0.5 * power + 0.2, 0.08, dur);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 23;
    const depth = ctx.createGain();
    depth.gain.value = 0.35;
    const am = ctx.createGain();
    am.gain.value = 0.65;
    lfo.connect(depth).connect(am.gain);
    for (const f of [58, 87, 131]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(f * 1.25, t);
      o.frequency.exponentialRampToValueAtTime(f * 0.7, t + dur);
      o.connect(am);
      o.start(t);
      o.stop(t + dur + 0.2);
    }
    const n = this.noiseSource();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(900, t);
    bp.frequency.exponentialRampToValueAtTime(320, t + dur);
    n.connect(bp).connect(am);
    n.start(t, Math.random());
    n.stop(t + dur + 0.2);
    am.connect(out).connect(this.impacts);
    lfo.start(t);
    lfo.stop(t + dur + 0.2);
  }
  /** Bullet-time: a card is staged in the air. Routed through the low-pass, so it lands muffled. */
  stageChime(step = 0) {
    if (!this.ok) return;
    const t = this.t;
    const f = 523 * Math.pow(2, (step % 6) / 6);
    this.tone('triangle', f, f, t, 0.5, 0.5, this.ambience, 0.004);
    this.tone('sine', f * 2.01, f * 2, t, 0.3, 0.2, this.ambience, 0.004);
    this.tone('sine', 96, 70, t, 0.14, 0.5, this.ambience);
  }
  /** Climax: rip the low-pass open (360 Hz → 20 kHz) on a sub-bass drop. */
  unleash() {
    if (!this.ok) return;
    const t = this.t;
    const f = this.lowpass.frequency;
    f.cancelScheduledValues(t);
    f.setValueAtTime(360, t);
    f.exponentialRampToValueAtTime(20000, t + 0.22);
    this.unleashUntil = t + 0.3;
    this.tone('sine', 150, 27, t, 0.9, 1.0, this.impacts, 0.01);
    this.tone('triangle', 75, 30, t, 0.6, 0.5, this.impacts, 0.01);
    this.hiss(t, 0.4, 0.45, 'highpass', 300, 9000, 0.6, this.impacts, 0.18);
  }
  /** Perfect Block: a struck bronze gong (inharmonic partials, long tail). */
  gong() {
    if (!this.ok) return;
    const t = this.t;
    const base = 98;
    [1, 1.48, 2.03, 2.71, 3.56, 4.4].forEach((r, i) => this.tone('sine', base * r * 1.01, base * r, t, 2.6 - i * 0.3, 0.42 / (1 + i * 0.6), this.impacts, 0.006));
    this.hiss(t, 0.12, 0.3, 'bandpass', 2400, 900, 2, this.impacts);
    this.tone('sine', 49, 46, t, 1.4, 0.7, this.impacts, 0.01);
  }
  /** Turn clock hits zero: everything snaps to full speed. */
  climax() {
    if (!this.ok) return;
    const t = this.t;
    this.hiss(t, 0.5, 0.5, 'highpass', 200, 6000, 0.6, this.impacts, 0.25);
    this.tone('sine', 40, 95, t, 0.45, 0.7, this.impacts, 0.2);
    this.roar(0.8);
  }
  hullHit(power: number) {
    if (!this.ok) return;
    const t = this.t;
    this.impact(Math.min(1, 0.5 + power * 0.5));
    this.tone('square', 196, 92, t, 0.25, 0.12, this.impacts);
    for (const f of [612, 947]) this.tone('triangle', f, f * 0.96, t + 0.03, 0.5, 0.08, this.impacts);
  }
  redline() {
    if (!this.ok) return;
    const t = this.t;
    for (let i = 0; i < 2; i++) this.tone('square', 660, 660, t + i * 0.16, 0.1, 0.08, this.impacts);
  }
  syncReady() {
    if (!this.ok) return;
    const t = this.t;
    [392, 494, 587, 784].forEach((f, i) => this.tone('triangle', f, f, t + i * 0.09, 0.5, 0.14, this.impacts));
    this.tone('sawtooth', 80, 640, t, 1.6, 0.12, this.impacts, 0.6);
  }
  syncBeam() {
    if (!this.ok) return;
    const t = this.t;
    this.tone('sawtooth', 60, 1900, t, 0.5, 0.3, this.impacts, 0.3);
    [262, 392, 523, 784, 1047].forEach((f) => this.tone('sawtooth', f, f * 1.01, t + 0.45, 1.6, 0.09, this.impacts, 0.02));
    this.tone('sine', 110, 26, t + 0.45, 1.8, 1.0, this.impacts);
    this.hiss(t + 0.45, 1.4, 0.7, 'lowpass', 9000, 200, 0.6, this.impacts);
  }
  tick() {
    if (!this.ok) return;
    this.tone('square', 1200, 1200, this.t, 0.04, 0.06, this.impacts);
  }
  bolt() {
    if (!this.ok) return;
    const t = this.t;
    this.hiss(t, 0.06, 0.4, 'bandpass', 3200, 2000, 4, this.impacts);
    this.tone('triangle', 1400, 700, t + 0.02, 0.2, 0.12, this.impacts);
    this.tone('sine', 140, 60, t, 0.2, 0.4, this.impacts);
  }
  fanfare(victory: boolean) {
    if (!this.ok) return;
    const t = this.t;
    const notes = victory ? [392, 523, 659, 784, 1047] : [330, 294, 247, 196, 147];
    notes.forEach((f, i) => this.tone(victory ? 'triangle' : 'sawtooth', f, f, t + i * 0.16, 0.9, 0.16, this.impacts));
  }
}
