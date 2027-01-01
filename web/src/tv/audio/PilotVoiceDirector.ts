// The pilots on their helmet radios.
//
//   PilotVoiceDirector  decides who speaks: the Commander owns the channel, then whoever is in the cut-in
//                       or taking the hit for the squad, then support and damage calls. One pilot at a
//                       time, one bark per beat of the climax, and what cannot be said now is not said.
//   PilotRadio          plays the clips. The helmet sound is baked in by scripts/generate_pilot_vo.py;
//                       a clip that has not been recorded is simply silent.
//
// Lines, profiles and default voices: assets/voice/pilot-lines.json.
import script from '../../../../assets/voice/pilot-lines.json';
import type { VoiceGender } from '../../shared/protocol';

export type Bark = 'lobby_ready' | 'drop_ready' | 'defend_block' | 'special_break' | 'support_reboot' | 'hit_downed';
export interface Speaker { station: string | null; voice_gender: VoiceGender | null }

type Role = { voice_profiles: Record<VoiceGender, { id: string }>; lines: Record<Bark, string> };
const ROLES = script.roles as Record<string, Role>;
const ACTIVE = script.priority_order.indexOf('pilot_cutin_or_block');
const RANK: Record<Bark, number> = {
  lobby_ready: ACTIVE, drop_ready: ACTIVE, defend_block: ACTIVE, special_break: ACTIVE,
  support_reboot: script.priority_order.indexOf('pilot_support_or_hit'), hit_downed: script.priority_order.indexOf('pilot_support_or_hit'),
};
const ROOT = '/assets/voice/pilots/';
/** A pilot who has to make way is gone in this long. */
export const YIELD_MS = 140;
export const PILOT_DUCK_DB = -6;

export const clipId = (who: Speaker, bark: Bark): string | null => {
  const id = who.station && ROLES[who.station]?.voice_profiles[who.voice_gender ?? 'male']?.id;
  return id ? `${id}_${bark}` : null;
};
export const barkText = (station: string, bark: Bark) => ROLES[station]?.lines[bark] ?? '';

export class PilotRadio {
  private clips = new Map<string, AudioBuffer>();
  private loading: Promise<void> | null = null;
  private live: { src: AudioBufferSourceNode; env: GainNode } | null = null;
  private gain: GainNode;

  constructor(private ctx: BaseAudioContext, out: AudioNode, volume: number) {
    this.gain = ctx.createGain();
    this.gain.gain.value = volume;
    this.gain.connect(out);
  }
  setVolume(v: number) {
    this.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03);
  }
  load(): Promise<void> {
    return (this.loading ??= (async () => {
      const index = await pilotIndex();
      const ogg = typeof Audio === 'undefined' || new Audio().canPlayType('audio/ogg; codecs="vorbis"') !== '';
      await Promise.all(Object.entries(index).map(async ([id, c]) => {
        for (const url of ogg ? [c.ogg, c.m4a] : [c.m4a, c.ogg]) {
          try {
            const r = await fetch(url);
            if (!r.ok) continue;
            this.clips.set(id, await this.ctx.decodeAudioData(await r.arrayBuffer()));
            return;
          } catch {
            /* the other format, or silence */
          }
        }
      }));
    })());
  }
  duration(id: string): number | undefined {
    return this.clips.get(id)?.duration;
  }
  play(id: string): number {
    this.cut();
    const buffer = this.clips.get(id);
    if (!buffer) return 0;
    const src = this.ctx.createBufferSource(), env = this.ctx.createGain();
    src.buffer = buffer;
    src.connect(env).connect(this.gain);
    src.start();
    this.live = { src, env };
    return buffer.duration;
  }
  cut() {
    const l = this.live, t = this.ctx.currentTime;
    this.live = null;
    if (!l) return;
    l.env.gain.setValueAtTime(1, t);
    l.env.gain.linearRampToValueAtTime(0, t + YIELD_MS / 1000);
    l.src.stop(t + YIELD_MS / 1000 + 0.01);
  }
}

interface Clip { ogg: string; m4a: string; durationSec: number }
let index: Promise<Record<string, Clip>> | null = null;
/** What has been recorded. Nothing yet is fine. */
export const pilotIndex = () => (index ??= fetch(`${ROOT}voice-manifest.json`).then((r) => (r.ok ? r.json() : { clips: {} })).then((m) => m.clips as Record<string, Clip>, () => ({})));

export interface PilotOut {
  pilotSay(id: string): void;
  pilotCut(): void;
  /** Seconds, or undefined when there is no such recording. */
  pilotSeconds(id: string): number | undefined;
}

export class PilotVoiceDirector {
  private now: { id: string; rank: number; until: number } | null = null;
  /** The beat of the climax that has had its bark. */
  private spent = false;
  private inBeat = false;
  readonly log: { id: string; at: number; until: number; cut?: boolean }[] = [];
  /** Barks that were asked for and not said, by reason (for checks). */
  readonly skipped = { commander: 0, busy: 0, beat: 0, silent: 0 };

  /** `commander`: he is on the air, or about to be. */
  constructor(private out: PilotOut, private commander: () => boolean) {}

  /** A new beat of the climax: room for one bark. `null`: the climax is over. */
  beat(on: true | null) {
    this.inBeat = !!on;
    this.spent = false;
  }

  /** Say it now or not at all. */
  say(who: Speaker | null | undefined, bark: Bark): boolean {
    const id = who && clipId(who, bark), rank = RANK[bark], t = performance.now();
    if (!id) return false;
    const seconds = this.out.pilotSeconds(id);
    if (!seconds) return this.skip('silent');
    if (this.commander()) return this.skip('commander');
    if (this.inBeat && this.spent) return this.skip('beat');
    // Trying on a voice in the lobby always answers the last tap.
    if (this.speaking && this.now!.rank <= rank && bark !== 'lobby_ready') return this.skip('busy');
    if (this.speaking) this.hush();
    this.spent = true;
    this.now = { id, rank, until: t + seconds * 1000 };
    this.log.push({ id, at: t, until: this.now.until });
    if (this.log.length > 200) this.log.shift();
    this.out.pilotSay(id);
    return true;
  }
  private skip(why: keyof PilotVoiceDirector['skipped']) {
    this.skipped[why]++;
    return false;
  }

  /** The Commander keys his microphone, or the room moves on. */
  hush() {
    if (!this.speaking) return;
    this.out.pilotCut();
    const l = this.log[this.log.length - 1];
    l.until = performance.now() + YIELD_MS;
    l.cut = true;
    this.now = null;
  }
  get speaking(): string | null {
    return this.now && performance.now() < this.now.until ? this.now.id : null;
  }
  /** Milliseconds until whoever is speaking has finished. */
  get left(): number {
    return this.speaking ? this.now!.until - performance.now() : 0;
  }
}
