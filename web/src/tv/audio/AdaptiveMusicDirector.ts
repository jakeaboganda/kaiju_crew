// Adaptive soundtrack: stems from scripts/process_music.py, remixed live by game state and slowed
// down with bullet-time.
//
//   deck: [stem source] ─ stem gain ─┐
//         [stem source] ─ stem gain ─┼─ deck gain ─┐
//         [stem source] ─ stem gain ─┘             │
//   (two decks only while one track fades into the next)
//   decks ─ redline drive (dry / wet) ─ low-pass ─ duck ─┐
//   stingers ─ stinger gain ─────────────────────────────┴─ volume ─ shared master
//
// Every stem of a deck takes its playbackRate from ONE ConstantSourceNode, so there is only a single
// automation curve: stems cannot drift apart, whatever is scheduled and whenever.

export const MUSIC_ROOT = '/assets/music/';
export const BULLET_RATE = 0.68;
export const RISER_RATE = 0.86;
/** The countdown riser covers the last seconds of a bullet-time turn. */
export const RISER_SECONDS = 4.5;
const CANNON_RATE = 0.76;
const LP_MAX = 20000;
const VACUUM_DB = -32;
const LOOKAHEAD = 0.05;

export type MusicTrack = 'hangar' | 'wave1_razormaw' | 'wave2_ironback' | 'wave3_kraken';
/** `lobby`: the score is silent, ReadyRoom plays instead. */
export type MusicScene = 'lobby' | 'hangar' | 'bullet' | 'riser' | 'climax' | 'defeat' | 'victory';
export type StemName = 'drums' | 'bass' | 'other' | 'choir';
export type Stinger = 'part_break' | 'perfect_block' | 'chest_cannon' | 'wave_clear' | 'defeat';
export const MUSIC_TRACKS: MusicTrack[] = ['hangar', 'wave1_razormaw', 'wave2_ironback', 'wave3_kraken'];
export const STEM_NAMES: StemName[] = ['drums', 'bass', 'other', 'choir'];

export interface MixState {
  scene: MusicScene;
  track: MusicTrack;
  /** Seconds left on the turn clock (only read by the riser). */
  remaining?: number;
  /** 1 right after a battle, 0 once the score has settled (only read by `victory`). */
  swell?: number;
  redline?: boolean;
  phase2?: boolean;
  /** The Chest Cannon is charging: the crew is holding for the shot. */
  cannon?: boolean;
}

interface Files { ogg: string; m4a: string }
export interface TrackMeta {
  id: string;
  bpm: number;
  bars: number;
  durationSec: number;
  /** Where the loop starts inside each file (the files carry circular padding on both sides). */
  loopStartSec?: number;
  /** First downbeat, seconds into the loop. */
  beatOffsetSec?: number;
  stems: Partial<Record<StemName, Files>>;
}
interface Manifest { version: number; tracks: Record<string, TrackMeta>; stingers?: Record<string, Files> }

export interface Mix {
  rate: number;
  stems: Record<StemName, number>;
  lowpass: number;
  drive: number;
}

const cap = (v: number, hi = 1) => Math.min(hi, Math.max(0, v));
const fromDb = (d: number) => Math.pow(10, d / 20);

/** The mixing table: scene first, then the Chest Cannon, Redline and Phase 2 on top. */
export function mixFor(s: MixState, bulletRate = BULLET_RATE): Mix {
  const mk = (rate: number, drums: number, bass: number, other: number, lowpass: number, drive: number): Mix => ({ rate, stems: { drums, bass, other, choir: other }, lowpass, drive });
  let m: Mix;
  if (s.scene === 'lobby') return mk(1, 0, 0, 0, 4200, 0);
  if (s.scene === 'hangar') return mk(1, 0.35, 0.8, 0.75, 4200, 0);
  if (s.scene === 'victory') {
    // The strings and brass come up over a quiet kit, then sink into something warm to stand in.
    const k = cap(s.swell ?? 0);
    return mk(1, 0.2 + 0.25 * k, 0.85 + 0.15 * k, 0.7 + 0.3 * k, 2600 * Math.pow(9000 / 2600, k), 0);
  }
  if (s.scene === 'defeat') return mk(0.8, 0.05, 0.6, 0.6, 700, 0);
  if (s.scene === 'climax') m = mk(1, 1, 1, 1, LP_MAX, 0.15);
  else if (s.scene === 'riser') {
    const k = cap(1 - (s.remaining ?? RISER_SECONDS) / RISER_SECONDS);
    m = mk(bulletRate + Math.max(0, RISER_RATE - bulletRate) * k, 0.08 + 0.52 * k, 0.9, 0.78, 380 * Math.pow(1600 / 380, k), 0.1);
  } else m = mk(bulletRate, 0.08, 0.85, 0.68, 380, 0);
  const st = m.stems;
  if (s.cannon && s.scene !== 'climax') {
    m.rate = Math.max(m.rate, CANNON_RATE);
    st.drums = Math.max(st.drums, 0.25);
    st.bass = Math.max(st.bass, 0.95);
    st.other = st.choir = Math.max(st.other, 0.95);
    m.lowpass = Math.max(m.lowpass, 1800);
    m.drive = Math.max(m.drive, 0.25);
  }
  if (s.redline) {
    st.drums = cap(st.drums + 0.1);
    st.bass = 1;
    st.other = cap(st.other + 0.12);
    st.choir = cap(st.choir + 0.12);
    m.lowpass *= 1.25;
    m.drive = Math.max(m.drive, 0.45);
  }
  if (s.phase2 && s.track === 'wave3_kraken') {
    st.drums = st.bass = st.choir = 1;
    m.lowpass *= 1.3;
    m.drive = Math.max(m.drive, 0.55);
  }
  m.lowpass = Math.min(LP_MAX, m.lowpass);
  return m;
}

/** Seconds a change should take. */
function transition(a: MixState | null, b: MixState): number {
  if (!a || a.track !== b.track) return 1.2;
  if (a.scene !== b.scene) return b.scene === 'climax' ? 0.05 : b.scene === 'bullet' ? 0.45 : b.scene === 'riser' ? 0.12 : 1.2;
  if (!!a.phase2 !== !!b.phase2) return 0.4;
  if (!!a.cannon !== !!b.cannon) return 0.3;
  if (!!a.redline !== !!b.redline) return 0.25;
  return 0.12;
}

/** One automation curve for a whole deck, mirrored analytically so the beat clock is exact. */
class RateCurve {
  readonly node: ConstantSourceNode;
  private seg: { t0: number; t1: number; v0: number; v1: number };
  /** Seconds of music played at `seg.t0`. */
  private base = 0;

  constructor(private ctx: BaseAudioContext, at: number, rate: number) {
    this.node = ctx.createConstantSource();
    this.node.offset.value = rate;
    this.node.start();
    this.seg = { t0: at, t1: at, v0: rate, v1: rate };
  }
  value(t: number): number {
    const { t0, t1, v0, v1 } = this.seg;
    return t <= t0 ? v0 : t >= t1 ? v1 : v0 * Math.pow(v1 / v0, (t - t0) / (t1 - t0));
  }
  /** Seconds of music played by `t`: the integral of the curve. */
  position(t: number): number {
    const { t0, t1, v0, v1 } = this.seg;
    if (t <= t0) return this.base;
    const d = t1 - t0;
    const inRamp = Math.min(t, t1) - t0;
    const ramp = d <= 0 ? 0 : Math.abs(v1 - v0) < 1e-9 ? v0 * inRamp : ((this.value(t0 + inRamp) - v0) * d) / Math.log(v1 / v0);
    return this.base + ramp + Math.max(0, t - Math.max(t0, t1)) * v1;
  }
  get target() {
    return this.seg.v1;
  }
  to(rate: number, seconds: number) {
    if (Math.abs(rate - this.seg.v1) < 1e-4) return;
    // Never before the deck's own start, or the clock and the curve would disagree.
    const t = Math.max(this.ctx.currentTime, this.seg.t0);
    const v0 = this.value(t);
    this.base = this.position(t);
    this.seg = { t0: t, t1: t + seconds, v0, v1: rate };
    const p = this.node.offset;
    p.cancelScheduledValues(t);
    p.setValueAtTime(v0, t);
    p.exponentialRampToValueAtTime(rate, t + seconds);
  }
}

interface Deck {
  meta: TrackMeta;
  out: GainNode;
  rate: RateCurve;
  sources: AudioBufferSourceNode[];
  gains: Partial<Record<StemName, GainNode>>;
  /** Seconds into the loop that playback started at. */
  offset: number;
}

export class AdaptiveMusicDirector {
  private manifest: Promise<Manifest | null> | null = null;
  private known: Manifest | null = null;
  private buffers = new Map<string, Partial<Record<StemName, AudioBuffer>>>();
  private stingers = new Map<string, AudioBuffer>();
  private pending = new Map<string, Promise<boolean>>();
  private deck: Deck | null = null;
  private state: MixState | null = null;
  private warned = false;
  private dry: GainNode;
  private wet: GainNode;
  private input: GainNode;
  private lp: BiquadFilterNode[];
  private duck: GainNode;
  /** Separate from `duck`, so a hit landing mid-sentence cannot cancel the voice's ducking. */
  private voiceDuck: GainNode;
  private stingerGain: GainNode;
  private volume: GainNode;
  private vacuumEnd = -1;
  private mutes = new Set<StemName>();
  private bulletRate = BULLET_RATE;
  /** Told whenever a track starts to sound or stops, so the procedural drone can step in or back. */
  onPlaying: (on: boolean) => void = () => undefined;

  constructor(private ctx: BaseAudioContext, out: AudioNode, volume: number) {
    const g = (v = 1) => {
      const n = ctx.createGain();
      n.gain.value = v;
      return n;
    };
    this.input = g();
    // Redline drive. No oversampling: its latency would comb-filter the wet path against the dry one.
    this.dry = g(1);
    this.wet = g(0);
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(2049);
    for (let i = 0; i < curve.length; i++) curve[i] = 0.62 * Math.tanh(3.2 * ((i / (curve.length - 1)) * 2 - 1));
    shaper.curve = curve;
    this.lp = [0.6, 0.8].map((q) => {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = LP_MAX;
      f.Q.value = q;
      return f;
    });
    this.duck = g();
    this.voiceDuck = g();
    this.volume = g(volume);
    this.stingerGain = g(0.9);
    this.input.connect(this.dry).connect(this.lp[0]);
    this.input.connect(shaper).connect(this.wet).connect(this.lp[0]);
    this.lp[0].connect(this.lp[1]).connect(this.duck).connect(this.voiceDuck).connect(this.volume).connect(out);
    this.stingerGain.connect(this.volume);
  }

  // ------------------------------------------------------------------ loading

  private warn(why: string) {
    if (this.warned) return;
    this.warned = true;
    console.warn(`[music] ${why}; using the procedural drone instead. Run scripts/process_music.py to build the soundtrack.`);
  }

  private index(): Promise<Manifest | null> {
    return (this.manifest ??= (async () => {
      try {
        const res = await fetch(`${MUSIC_ROOT}music-manifest.json`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        this.known = (await res.json()) as Manifest;
        void Promise.all(Object.entries(this.known.stingers ?? {}).map(async ([id, f]) => this.stingers.set(id, await this.fetchClip(f)))).catch(() => undefined);
        return this.known;
      } catch (e) {
        this.warn(`no soundtrack manifest (${(e as Error).message})`);
        return null;
      }
    })());
  }

  private async fetchClip(f: Files): Promise<AudioBuffer> {
    const ogg = typeof Audio === 'undefined' || new Audio().canPlayType('audio/ogg; codecs="vorbis"') !== '';
    let last: unknown;
    for (const url of ogg ? [f.ogg, f.m4a] : [f.m4a, f.ogg]) {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
        return await this.ctx.decodeAudioData(await res.arrayBuffer());
      } catch (e) {
        last = e;
      }
    }
    throw last;
  }

  /** Load one track's stems. Resolves false (after one warning) when it cannot be played. */
  private load(id: string): Promise<boolean> {
    if (this.buffers.has(id)) return Promise.resolve(true);
    let p = this.pending.get(id);
    if (!p) {
      p = (async () => {
        const meta = (await this.index())?.tracks[id];
        if (!meta) {
          if (this.known) this.warn(`no track "${id}"`);
          return false;
        }
        try {
          const names = STEM_NAMES.filter((n) => meta.stems[n]);
          const clips = await Promise.all(names.map((n) => this.fetchClip(meta.stems[n]!)));
          this.buffers.set(id, Object.fromEntries(names.map((n, i) => [n, clips[i]])));
          return true;
        } catch (e) {
          this.warn(`track "${id}" failed to load (${(e as Error).message})`);
          return false;
        }
      })().finally(() => this.pending.delete(id));
      this.pending.set(id, p);
    }
    return p;
  }

  /** Decode everything up front (offline renders, where nothing may arrive late). */
  async prepare(tracks: string[] = MUSIC_TRACKS): Promise<void> {
    const m = await this.index();
    if (!m) return;
    await Promise.all(tracks.filter((t) => m.tracks[t]).map((t) => this.load(t)));
    await Promise.all(Object.entries(m.stingers ?? {}).map(async ([id, f]) => { if (!this.stingers.has(id)) this.stingers.set(id, await this.fetchClip(f)); })).catch(() => undefined);
  }

  /** Decoded stems are large: keep the active track and the one expected next. */
  private tidy(active: string) {
    const i = MUSIC_TRACKS.indexOf(active as MusicTrack);
    const next = active === 'hangar' ? null : 'hangar';
    if (this.ctx instanceof OfflineAudioContext) return;
    for (const id of [...this.buffers.keys()]) if (id !== active && id !== next && !(active === 'hangar' && MUSIC_TRACKS.indexOf(id as MusicTrack) > i)) this.buffers.delete(id);
    if (next) void this.load(next);
  }

  /** Warm up a track that is about to be needed (the next wave, while the crew is in the bay). */
  preload(id: MusicTrack) {
    for (const k of [...this.buffers.keys()]) if (k !== id && k !== 'hangar' && k !== this.deck?.meta.id) this.buffers.delete(k);
    void this.load(id);
  }

  /** Tests: play these buffers as a track instead of fetching one. */
  inject(meta: TrackMeta, stems: Partial<Record<StemName, AudioBuffer>>) {
    this.known = this.known ?? { version: 1, tracks: {} };
    this.known.tracks[meta.id] = meta;
    this.manifest = Promise.resolve(this.known);
    this.buffers.set(meta.id, stems);
  }

  // ------------------------------------------------------------------ mixing

  /** Follow the game. Cheap to call often; only what changed is ramped, never stepped. */
  setMixState(next: MixState) {
    const prev = this.state;
    this.state = { ...next };
    const seconds = transition(prev, next);
    if (this.deck?.meta.id !== next.track) {
      if (prev?.track !== next.track || !this.deck) this.change(next.track);
      return;
    }
    this.apply(seconds);
  }

  private change(id: MusicTrack) {
    if (this.deck) {
      this.fadeOut(this.deck, 1.2);
      this.deck = null;
    }
    if (this.buffers.has(id)) {
      this.start(id, 0, 1.2);
      return;
    }
    void this.load(id).then((ok) => {
      if (this.state?.track !== id || this.deck) return;
      if (ok) this.start(id, 0, 1.2);
      else this.onPlaying(false);
    });
  }

  private start(id: string, offset: number, fade: number) {
    const { ctx } = this;
    const meta = this.known!.tracks[id];
    const clips = this.buffers.get(id)!;
    const when = ctx.currentTime + LOOKAHEAD;
    const mix = mixFor(this.state!, this.bulletRate);
    const from = meta.loopStartSec ?? 0;
    const deck: Deck = { meta, out: ctx.createGain(), rate: new RateCurve(ctx, when, mix.rate), sources: [], gains: {}, offset };
    deck.out.gain.setValueAtTime(0, when);
    deck.out.gain.linearRampToValueAtTime(1, when + fade);
    deck.out.connect(this.input);
    for (const n of STEM_NAMES) {
      const buffer = clips[n];
      if (!buffer) continue;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.loopStart = from;
      src.loopEnd = from + meta.durationSec;
      src.playbackRate.value = 0;
      deck.rate.node.connect(src.playbackRate);
      const g = ctx.createGain();
      g.gain.value = this.mutes.has(n) ? 0 : mix.stems[n];
      src.connect(g).connect(deck.out);
      src.start(when, from + offset);
      deck.sources.push(src);
      deck.gains[n] = g;
    }
    this.deck = deck;
    this.apply(0.12);
    this.onPlaying(true);
    this.tidy(id);
  }

  private fadeOut(deck: Deck, seconds: number) {
    const t = this.ctx.currentTime;
    deck.out.gain.cancelScheduledValues(t);
    deck.out.gain.setTargetAtTime(0, t, seconds / 5);
    for (const s of deck.sources) s.stop(t + seconds + 0.3);
    deck.rate.node.stop(t + seconds + 0.4);
    deck.sources[0]?.addEventListener('ended', () => deck.out.disconnect(), { once: true });
  }

  private apply(seconds: number) {
    const deck = this.deck;
    if (!deck || !this.state) return;
    const t = this.ctx.currentTime;
    const mix = mixFor(this.state, this.bulletRate);
    const tau = seconds / 4;
    deck.rate.to(mix.rate, seconds);
    for (const n of STEM_NAMES) deck.gains[n]?.gain.setTargetAtTime(this.mutes.has(n) ? 0 : mix.stems[n], t, tau);
    for (const f of this.lp) f.frequency.setTargetAtTime(mix.lowpass, t, tau);
    this.dry.gain.setTargetAtTime(1 - mix.drive, t, tau);
    this.wet.gain.setTargetAtTime(mix.drive, t, tau);
  }

  setVolume(v: number) {
    this.volume.gain.setTargetAtTime(cap(v), this.ctx.currentTime, 0.03);
  }

  // ------------------------------------------------------------------ ducking and stingers

  /** Whatever plays in here is ducked, and turned down, together with the score. */
  get bed(): AudioNode {
    return this.duck;
  }

  private holdDuck(t: number, gain = this.duck.gain) {
    const p = gain as AudioParam & { cancelAndHoldAtTime?: (t: number) => void };
    if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t);
    else {
      p.cancelScheduledValues(t);
      p.setValueAtTime(t <= this.ctx.currentTime ? p.value : 1, t);
    }
    return p;
  }

  /** Step the music back under a hit. Waits for a silence vacuum in flight to finish first. */
  duckForImpact(depthDb = -6, attackMs = 5, holdMs = 60, releaseMs = 240, at = this.ctx.currentTime) {
    const t = Math.max(at, this.vacuumEnd);
    const p = this.holdDuck(t);
    const low = fromDb(-Math.abs(depthDb));
    p.linearRampToValueAtTime(low, t + attackMs / 1000);
    p.setValueAtTime(low, t + (attackMs + holdMs) / 1000);
    p.linearRampToValueAtTime(1, t + (attackMs + holdMs + releaseMs) / 1000);
  }

  /** Near-silence right before a big hit lands. */
  triggerSilenceVacuum(durationMs = 65, at = this.ctx.currentTime) {
    const end = at + durationMs / 1000;
    const p = this.holdDuck(at);
    p.linearRampToValueAtTime(fromDb(VACUUM_DB), at + 0.006);
    p.setValueAtTime(fromDb(VACUUM_DB), end);
    p.linearRampToValueAtTime(1, end + 0.02);
    this.vacuumEnd = end;
  }

  /** Hold the music down for exactly one spoken line, then let it back up. */
  duckForVoice(depthDb: number, holdMs: number, releaseMs = 250, at = this.ctx.currentTime) {
    // Set from the level heard now: holding and ramping twice at one instant (a line cutting another
    // off) makes Chrome overshoot well below `low`.
    const p = this.voiceDuck.gain;
    if (at > this.ctx.currentTime) this.holdDuck(at, p);
    else {
      const now = Math.min(1, Math.max(fromDb(-Math.abs(depthDb)), p.value));
      p.cancelScheduledValues(0);
      p.setValueAtTime(now, at);
    }
    const low = fromDb(-Math.abs(depthDb));
    p.linearRampToValueAtTime(low, at + 0.05);
    p.setValueAtTime(low, at + Math.max(0.06, holdMs / 1000));
    p.linearRampToValueAtTime(1, at + Math.max(0.06, holdMs / 1000) + releaseMs / 1000);
  }
  /** Current voice-duck gain (1 = open). */
  get voiceLevel() {
    return this.voiceDuck.gain.value;
  }

  playStinger(id: Stinger, at = this.ctx.currentTime) {
    const buffer = this.stingers.get(id);
    if (!buffer) return;
    const s = this.ctx.createBufferSource();
    s.buffer = buffer;
    s.connect(this.stingerGain);
    s.start(at);
  }

  // ------------------------------------------------------------------ clock and dev tools

  get playing() {
    return this.deck !== null;
  }
  /** Position inside the current beat, 0..1, exact through every slow-down (-1 when silent). */
  getBeatPhase(at = this.ctx.currentTime): number {
    const d = this.deck;
    if (!d) return -1;
    const beats = ((d.rate.position(at) + d.offset - (d.meta.beatOffsetSec ?? 0)) * d.meta.bpm) / 60;
    return beats - Math.floor(beats);
  }
  info() {
    const d = this.deck;
    return d ? { track: d.meta.id, bpm: d.meta.bpm, rate: d.rate.value(this.ctx.currentTime), beat: this.getBeatPhase(), scene: this.state?.scene, stems: Object.keys(d.gains), mix: mixFor(this.state!, this.bulletRate) } : null;
  }
  setBulletRate(v: number) {
    this.bulletRate = Math.min(1, Math.max(0.5, v));
    this.apply(0.12);
  }
  muteStem(n: StemName, on: boolean) {
    if (on) this.mutes.add(n);
    else this.mutes.delete(n);
    this.apply(0.05);
  }
  /** Jump to shortly before the loop point, to judge the seam by ear. */
  testSeam(before = 2.5) {
    const d = this.deck;
    if (!d) return;
    this.fadeOut(d, 0.08);
    this.start(d.meta.id, Math.max(0, d.meta.durationSec - before), 0.05);
  }
}
