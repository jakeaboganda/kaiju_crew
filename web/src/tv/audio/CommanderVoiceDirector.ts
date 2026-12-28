// The Shatterdome Commander.
//
//   CommanderVoiceDirector  decides who speaks when: one line at a time, lessons interrupt chatter,
//                           chatter is rate limited. Runs without audio, so captions always show.
//   RadioVoice              makes the sound: recorded clip (or the browser's own speech when a clip is
//                           missing) through a radio chain, a squelch chirp either side, music ducked.
//
// The lines themselves live in assets/voice/commander-lines.json, which scripts/generate_commander_vo.py
// also reads, so what is written, spoken and captioned can never drift apart.
import script from '../../../../assets/voice/commander-lines.json';

export type LineKind = 'briefing' | 'jit' | 'finale' | 'alert' | 'hype';
interface Line { id: string; kind: LineKind; text: string }
const LINES = new Map((script.lines as Line[]).map((l) => [l.id, l]));
export const COMMANDER_LINES = [...LINES.keys()];
export const lineText = (id: string) => LINES.get(id)?.text ?? '';

const CHIRP = 0.035;
const GAP = 0.045;
/** Time around the words: chirp, breath, words, breath, chirp. */
const WRAP = 2 * (CHIRP + GAP);
const VOICE_ROOT = '/assets/voice/commander/';
export const VOICE_DUCK_DB = -11;
export const VOICE_RELEASE_MS = 250;

/** Spoken length guess for lines without a recording (about 15 characters a second). */
const guess = (text: string) => 0.35 + text.length / 15;

// ------------------------------------------------------------------ sound

interface Clip { ogg: string; m4a: string; durationSec: number }

export class RadioVoice {
  private clips = new Map<string, AudioBuffer>();
  private index: Record<string, Clip> = {};
  private loading: Promise<void> | null = null;
  private input: GainNode;
  private gain: GainNode;
  private noise: AudioBuffer;
  private live: { src: AudioBufferSourceNode | null; env: GainNode } | null = null;
  /** Diagnostics: what the last transmission actually used. */
  last: { id: string; source: 'clip' | 'speech'; at: number; seconds: number } | null = null;

  constructor(private ctx: BaseAudioContext, out: AudioNode, private volume: number) {
    this.input = ctx.createGain();
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 280;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3400;
    const clip = ctx.createWaveShaper();
    const curve = new Float32Array(1025);
    for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(1.7 * ((i / (curve.length - 1)) * 2 - 1)) / Math.tanh(1.7);
    clip.curve = curve;
    clip.oversample = '2x';
    this.gain = ctx.createGain();
    this.gain.gain.value = volume;
    this.input.connect(hp).connect(lp).connect(clip).connect(this.gain).connect(out);
    this.noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * CHIRP), ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    let seed = 0x2f6e2b1;
    for (let i = 0; i < d.length; i++) d[i] = ((seed = (seed * 48271) % 0x7fffffff) / 0x7fffffff) * 2 - 1;
  }

  setVolume(v: number) {
    this.volume = v;
    this.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03);
  }

  /** Fetch and decode every recorded line (they are a few seconds of mono each). */
  load(): Promise<void> {
    return (this.loading ??= (async () => {
      try {
        const res = await fetch(`${VOICE_ROOT}voice-manifest.json`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        this.index = (await res.json()).clips;
      } catch (e) {
        console.warn(`[voice] no recorded Commander (${(e as Error).message}); using the browser's voice. Run scripts/generate_commander_vo.py.`);
        return;
      }
      const ogg = typeof Audio === 'undefined' || new Audio().canPlayType('audio/ogg; codecs="vorbis"') !== '';
      await Promise.all(
        Object.entries(this.index).map(async ([id, c]) => {
          for (const url of ogg ? [c.ogg, c.m4a] : [c.m4a, c.ogg]) {
            try {
              const r = await fetch(url);
              if (!r.ok) continue;
              this.clips.set(id, await this.ctx.decodeAudioData(await r.arrayBuffer()));
              return;
            } catch {
              /* try the other format; the browser voice covers a line with neither */
            }
          }
        }),
      );
    })());
  }

  has(id: string) {
    return this.clips.has(id);
  }
  duration(id: string): number {
    return (this.clips.get(id)?.duration ?? this.index[id]?.durationSec ?? guess(lineText(id))) + WRAP;
  }

  /** A short low squelch: two detuned square tones falling, with a grain of static. */
  private chirp(t: number, up: boolean) {
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.2, t + 0.003);
    env.gain.setValueAtTime(0.2, t + CHIRP - 0.008);
    env.gain.linearRampToValueAtTime(0, t + CHIRP);
    env.connect(this.input);
    for (const f of [430, 645]) {
      const o = this.ctx.createOscillator();
      o.type = 'square';
      o.frequency.setValueAtTime(up ? f * 0.85 : f, t);
      o.frequency.linearRampToValueAtTime(up ? f : f * 0.7, t + CHIRP);
      o.connect(env);
      o.start(t);
      o.stop(t + CHIRP);
    }
    const n = this.ctx.createBufferSource();
    n.buffer = this.noise;
    n.connect(env);
    n.start(t);
  }

  /** Transmit a line now. Returns its full length in seconds. */
  play(id: string, muted: boolean): number {
    this.cut();
    const t = this.ctx.currentTime;
    const total = this.duration(id);
    const words = t + CHIRP + GAP;
    this.chirp(t, true);
    this.chirp(t + total - CHIRP, false);
    const buffer = this.clips.get(id);
    const env = this.ctx.createGain();
    env.connect(this.input);
    if (buffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(env);
      src.start(words);
      this.live = { src, env };
    } else {
      this.live = { src: null, env };
      if (!muted) speak(lineText(id), this.volume);
    }
    this.last = { id, source: buffer ? 'clip' : 'speech', at: t, seconds: total };
    return total;
  }

  cut() {
    const l = this.live;
    this.live = null;
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    if (!l) return;
    const t = this.ctx.currentTime;
    l.env.gain.setTargetAtTime(0, t, 0.012);
    try {
      l.src?.stop(t + 0.06);
    } catch {
      /* already over */
    }
  }
}

function speak(text: string, volume: number) {
  if (typeof speechSynthesis === 'undefined') return;
  const u = new SpeechSynthesisUtterance(text.replace(/—/g, ', '));
  const voices = speechSynthesis.getVoices().filter((v) => v.lang.startsWith('en'));
  u.voice = voices.find((v) => /daniel|george|ryan|male/i.test(v.name) && !/female/i.test(v.name)) ?? voices.find((v) => v.lang === 'en-GB') ?? voices[0] ?? null;
  u.lang = u.voice?.lang ?? 'en-GB';
  u.rate = 1.08;
  u.pitch = 0.92;
  u.volume = volume;
  speechSynthesis.speak(u);
}

// ------------------------------------------------------------------ who speaks when

const RANK: Record<LineKind, number> = { briefing: 4, jit: 4, finale: 3, alert: 2, hype: 1 };
/** Chatter waits this long after any line, and one line is not repeated within REPEAT_MS. */
const HYPE_GAP_MS = 2200;
const REPEAT_MS = 7000;
/** A queued call that could not start in time is old news. */
const STALE_MS: Record<LineKind, number> = { briefing: 1e9, jit: 1e9, finale: 1e9, alert: 3000, hype: 600 };

export interface VoiceOut {
  /** Start sounding a line now. */
  transmit(id: string): void;
  cutVoice(): void;
  /** Length of a line in seconds, or undefined while nothing is known about it. */
  voiceSeconds(id: string): number | undefined;
}

export class CommanderVoiceDirector {
  private now: { line: Line; until: number } | null = null;
  private queue: { line: Line; at: number }[] = [];
  private quietSince = -1e9;
  private lastSaid = new Map<string, number>();
  private flip = 0;
  /** Every line that started, in order (for checks). */
  readonly log: { id: string; at: number; until: number; cut?: boolean }[] = [];

  constructor(private out: VoiceOut, private caption: (text: string | null) => void) {}

  /** Ask for a line. Lessons and briefing cut in at once; everything else waits its turn or is dropped. */
  say(id: string) {
    if (id === 'part_broken') id = `part_broken_${1 + (this.flip++ % 2)}`;
    const line = LINES.get(id);
    if (!line) return;
    const t = performance.now();
    const rank = RANK[line.kind];
    if (rank < 3 && t - (this.lastSaid.get(id) ?? -1e9) < REPEAT_MS) return;
    if (rank === 4) {
      this.queue = this.queue.filter((q) => RANK[q.line.kind] === 4 || q.line.kind === 'finale');
      if (this.now && RANK[this.now.line.kind] < 4) this.stopNow();
      if (this.now) this.queue.unshift({ line, at: t });
      else this.start(line);
      return;
    }
    if (line.kind === 'hype' && (this.now || this.queue.length || t - this.quietSince < HYPE_GAP_MS)) return;
    if (this.now && RANK[this.now.line.kind] === 1 && rank > 1) this.stopNow();
    this.queue.push({ line, at: t });
    this.queue.sort((a, b) => RANK[b.line.kind] - RANK[a.line.kind] || a.at - b.at);
    this.queue.length = Math.min(this.queue.length, 3);
    this.update();
  }

  /** Sandbox: play a line right away, whatever the rules say. */
  test(id: string) {
    this.hush();
    const line = LINES.get(id);
    if (line) this.start(line);
  }

  /** Silence now, and forget what was waiting (briefing skipped, room left). */
  hush() {
    this.queue = [];
    if (this.now) this.stopNow();
  }

  /** Call every frame. */
  update() {
    const t = performance.now();
    if (this.now) {
      if (t < this.now.until) return;
      this.now = null;
      this.quietSince = t;
      this.caption(null);
    }
    while (this.queue.length) {
      const q = this.queue.shift()!;
      if (t - q.at <= STALE_MS[q.line.kind]) return this.start(q.line);
    }
  }

  get speaking(): string | null {
    return this.now?.line.id ?? null;
  }

  private stopNow() {
    this.out.cutVoice();
    const l = this.log[this.log.length - 1];
    if (l) (l.until = performance.now()), (l.cut = true);
    this.now = null;
    this.caption(null);
  }

  private start(line: Line) {
    const t = performance.now();
    const until = t + (this.out.voiceSeconds(line.id) ?? guess(line.text) + WRAP) * 1000;
    this.now = { line, until };
    this.lastSaid.set(line.id, t);
    this.log.push({ id: line.id, at: t, until });
    if (this.log.length > 200) this.log.shift();
    this.out.transmit(line.id);
    this.caption(line.text);
  }
}
