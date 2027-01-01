// The Shatterdome Commander.
//
//   CommanderVoiceDirector  decides who speaks when: one line at a time, lessons interrupt chatter,
//                           chatter is rate limited. Runs without audio, so captions always show.
//   RadioVoice              makes the sound: recorded clip (or the browser's own speech when a clip is
//                           missing) through a radio chain, a push-to-talk click and burst of static
//                           either side, faint channel noise under the words, music ducked.
//
// The lines themselves live in assets/voice/commander-lines.json, which scripts/generate_commander_vo.py
// also reads, so what is written, spoken and captioned can never drift apart.
import script from '../../../../assets/voice/commander-lines.json';

export type LineKind = 'briefing' | 'jit' | 'cannon' | 'finale' | 'alert' | 'hype';
interface Line { id: string; kind: LineKind; text: string }
const LINES = new Map((script.lines as Line[]).map((l) => [l.id, l]));
export const COMMANDER_LINES = [...LINES.keys()];
export const lineText = (id: string) => LINES.get(id)?.text ?? '';

const PTT = 0.045;
const GAP = 0.04;
/** Time around the words: click, breath, words, breath, click. */
export const WRAP = 2 * (PTT + GAP);
/** A line that has to make way fades over CUT_MS, then the channel is clear for RELEASE_GAP_MS. */
export const CUT_MS = 160;
export const RELEASE_GAP_MS = 220;
/** …unless it is this close to its end: then it is simply allowed to finish. */
export const LET_FINISH_MS = 700;
/** No chatter for this long after a teaching banner has left the screen. */
const AFTER_LESSON_MS = 2000;
const FLOOR_DB = -34;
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
  private press: AudioBuffer;
  private release: AudioBuffer;
  private hiss: AudioBuffer;
  private live: { env: GainNode; stop: (AudioScheduledSourceNode | null)[]; floor: GainNode; end: number } | null = null;
  /** Diagnostics: what the last transmission actually used. */
  last: { id: string; source: 'clip' | 'speech'; at: number; seconds: number } | null = null;

  constructor(private ctx: BaseAudioContext, out: AudioNode, private volume: number) {
    this.input = ctx.createGain();
    const filter = (type: BiquadFilterType, hz: number, q: number, db = 0) => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = hz;
      f.Q.value = q;
      f.gain.value = db;
      return f;
    };
    // Clarity first: thin the chest, lift the consonants, take the fizz off, a little warmth.
    const warm = ctx.createWaveShaper();
    const curve = new Float32Array(1025);
    for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(1.15 * ((i / (curve.length - 1)) * 2 - 1)) / Math.tanh(1.15);
    warm.curve = curve;
    warm.oversample = '2x';
    this.gain = ctx.createGain();
    this.gain.gain.value = volume;
    this.input.connect(filter('highpass', 280, 0.707)).connect(filter('peaking', 2800, 1.2, 3)).connect(filter('lowpass', 4400, 0.6)).connect(warm).connect(this.gain).connect(out);

    let seed = 0x2f6e2b1;
    const noise = () => ((seed = (seed * 48271) % 0x7fffffff) / 0x7fffffff) * 2 - 1;
    const buffer = (seconds: number, f: (t: number) => number) => {
      const b = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate);
      const d = b.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = f(i / ctx.sampleRate);
      return b;
    };
    // A switch closing (a 2 ms knock with a short ring) and the static of the channel opening.
    const knock = (t: number) => (t < 0 ? 0 : Math.exp(-t / 0.0022) * (0.9 * Math.sin(2 * Math.PI * 1900 * t) + 0.5 * noise()));
    const edge = (t: number) => Math.min(1, t / 0.001, Math.max(0, PTT - t) / 0.004);
    this.press = buffer(PTT, (t) => edge(t) * (knock(t) + 0.55 * noise() * Math.min(1, Math.max(0, t - 0.006) / 0.008)));
    this.release = buffer(PTT, (t) => edge(t) * (0.7 * noise() * (t < 0.03 ? 1 : 0.35) + knock(t - 0.031)));
    this.hiss = buffer(1.5, noise);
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

  /** Push-to-talk: switch and static, band-passed like everything else on the channel. */
  private click(buffer: AudioBuffer, t: number): AudioBufferSourceNode {
    const n = this.ctx.createBufferSource();
    n.buffer = buffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2100;
    bp.Q.value = 0.7;
    const g = this.ctx.createGain();
    g.gain.value = 0.5;
    n.connect(bp).connect(g).connect(this.input);
    n.start(t);
    return n;
  }

  /** Transmit a line now. Returns its full length in seconds. */
  play(id: string, muted: boolean): number {
    this.cut();
    const t = this.ctx.currentTime;
    const total = this.duration(id);
    const words = t + PTT + GAP;
    this.click(this.press, t);
    const tail = this.click(this.release, t + total - PTT);
    // Channel noise, only while the key is down.
    const hiss = this.ctx.createBufferSource();
    hiss.buffer = this.hiss;
    hiss.loop = true;
    const band = this.ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 1700;
    band.Q.value = 0.6;
    const floor = this.ctx.createGain();
    const level = Math.pow(10, FLOOR_DB / 20) * 1.8; // the band keeps about a third of white noise's level
    floor.gain.setValueAtTime(0, t);
    floor.gain.linearRampToValueAtTime(level, t + PTT);
    floor.gain.setValueAtTime(level, t + total - PTT);
    floor.gain.linearRampToValueAtTime(0, t + total);
    hiss.connect(band).connect(floor).connect(this.gain);
    hiss.start(t);
    hiss.stop(t + total + 0.01);
    const buffer = this.clips.get(id);
    const env = this.ctx.createGain();
    env.connect(this.input);
    let src: AudioBufferSourceNode | null = null;
    if (buffer) {
      src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(env);
      src.start(words);
    } else if (!muted) speak(lineText(id), this.volume);
    this.live = { env, stop: [src, hiss], floor, end: t + total };
    this.tail = tail;
    this.last = { id, source: buffer ? 'clip' : 'speech', at: t, seconds: total };
    return total;
  }
  private tail: AudioBufferSourceNode | null = null;

  /** Fade the line out over CUT_MS and close the channel with its click. Never a hard stop. */
  cut() {
    const l = this.live;
    this.live = null;
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    const t = this.ctx.currentTime;
    if (!l || t >= l.end - PTT) return;
    const end = t + CUT_MS / 1000;
    for (const p of [l.env.gain, l.floor.gain]) {
      const now = p.value;
      p.cancelScheduledValues(t);
      p.setValueAtTime(now, t);
      p.linearRampToValueAtTime(0, end);
    }
    for (const n of l.stop) n?.stop(end + 0.01);
    this.tail?.stop(t);
    this.click(this.release, end - PTT / 2);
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

const RANK: Record<LineKind, number> = { briefing: 4, jit: 4, cannon: 5, finale: 3, alert: 2, hype: 1 };
/** Chatter waits this long after any line, and one line is not repeated within REPEAT_MS. */
const HYPE_GAP_MS = 2200;
const REPEAT_MS = 7000;
/** A queued call that could not start in time is old news. */
const STALE_MS: Record<LineKind, number> = { briefing: 1e9, jit: 1e9, cannon: 1500, finale: 1e9, alert: 3000, hype: 600 };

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
  /** The channel is clear again (a cut line has faded, plus the gap). */
  private free = -1e9;
  /** A teaching banner is or was just up: no chatter until then. */
  private calmUntil = -1e9;
  private lastSaid = new Map<string, number>();
  private flip = 0;
  /** Every line that started, in order (for checks). */
  readonly log: { id: string; at: number; until: number; cut?: boolean }[] = [];

  /** `opening`: called as he keys the microphone; everybody else gets off the channel. */
  constructor(private out: VoiceOut, private caption: (text: string | null) => void, private opening: () => void = () => undefined) {}

  /** Ask for a line. Lessons and briefing cut in (after a short fade); everything else waits its turn or is dropped. */
  say(id: string) {
    if (id === 'part_broken') id = `part_broken_${1 + (this.flip++ % 2)}`;
    const line = LINES.get(id);
    if (!line) return;
    const t = performance.now();
    const rank = RANK[line.kind];
    if (rank < 3 && t - (this.lastSaid.get(id) ?? -1e9) < REPEAT_MS) return;
    if (id === 'cannon_fire') {
      this.queue = this.queue.filter((q) => q.line.kind === 'finale');
      // Almost done talking: the order follows the last word.
      if (this.now && this.now.until - t <= LET_FINISH_MS) {
        this.queue.unshift({ line, at: t });
        return;
      }
      // The one line that lands on a moment, not after it: whatever is on air fades out under it.
      if (this.now) this.stopNow(0);
      this.free = -1e9;
      this.start(line);
      return;
    }
    if (rank >= 4) {
      this.queue = this.queue.filter((q) => RANK[q.line.kind] >= 4 || q.line.kind === 'finale');
      if (this.now && RANK[this.now.line.kind] < rank) this.yieldNow();
      this.queue.unshift({ line, at: t });
      this.update();
      return;
    }
    if (line.kind === 'hype' && t < this.calmUntil) return;
    if (line.kind === 'hype' && (this.now || this.queue.length || t - this.quietSince < HYPE_GAP_MS)) return;
    if (this.now && RANK[this.now.line.kind] === 1 && rank > 1) this.yieldNow();
    this.queue.push({ line, at: t });
    this.queue.sort((a, b) => RANK[b.line.kind] - RANK[a.line.kind] || a.at - b.at);
    this.queue.length = Math.min(this.queue.length, 3);
    this.update();
  }

  /** Milliseconds until a line that has just been asked for can start: the last one is finishing or fading. */
  get handover(): number {
    const t = performance.now();
    return Math.max(0, Math.round((this.now && this.queue.length ? this.now.until : this.now ? t : this.free) - t));
  }

  /** A teaching banner is on screen for `ms`: routine chatter waits until two seconds after it. */
  lesson(ms: number) {
    this.calmUntil = performance.now() + ms + AFTER_LESSON_MS;
  }

  /** Sandbox: play a line right away, whatever the rules say. */
  test(id: string) {
    this.hush();
    const line = LINES.get(id);
    if (line) this.queue.push({ line, at: performance.now() });
    this.update();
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
    if (t < this.free) return;
    while (this.queue.length) {
      const q = this.queue.shift()!;
      if (t - q.at <= STALE_MS[q.line.kind]) return this.start(q.line);
    }
  }

  get speaking(): string | null {
    return this.now?.line.id ?? null;
  }
  /** Speaking, or with something waiting to be said. */
  get busy(): boolean {
    return !!this.now || this.queue.length > 0;
  }

  /** Make way for something more important: finish if nearly done, else a clean fade. Never mid-word. */
  private yieldNow() {
    if (this.now && this.now.until - performance.now() > LET_FINISH_MS) this.stopNow();
  }

  private stopNow(gap = RELEASE_GAP_MS) {
    this.out.cutVoice();
    const l = this.log[this.log.length - 1];
    if (l) (l.until = performance.now()), (l.cut = true);
    this.now = null;
    this.free = performance.now() + CUT_MS + gap;
    this.caption(null);
  }

  private start(line: Line) {
    const t = performance.now();
    const until = t + (this.out.voiceSeconds(line.id) ?? guess(line.text) + WRAP) * 1000;
    this.now = { line, until };
    this.lastSaid.set(line.id, t);
    this.log.push({ id: line.id, at: t, until });
    if (this.log.length > 200) this.log.shift();
    this.opening();
    this.out.transmit(line.id);
    this.caption(line.text.replace('Shatter-dome', 'Shatterdome'));
  }
}
