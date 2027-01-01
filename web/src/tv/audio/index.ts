// TV sound engine. Procedural WebAudio, layered for weight: every sound is a sub-bass body, noise
// driven through inharmonic resonator banks, and a generated outdoor reverb, glued by a compressor
// and soft limiter. Optional recorded foley (public/assets/audio/manifest.json) overrides any sound.
//
//   dsp.ts       noise buffers, shaper curves, reverb impulses, partial tables
//   buses.ts     signal graph: world / direct / ui / sub / reverb, bullet-time low-pass, vacuum duck
//   voices.ts    voice lifecycle + layer building blocks (sub, burst, resonator bank, scrape, brass, relay)
//   sounds.ts    one recipe per sound
//   ambience.ts  weather beds, reactor pulse, tension swell
//   readyroom.ts the lobby's pad and sonar
//   foley.ts     sample manifest loader
//   CommanderVoiceDirector.ts  the Commander: line queue, radio chain, push-to-talk clicks
//   AdaptiveMusicDirector.ts  stem soundtrack: state mixing, bullet-time slow-down, ducking
import { AdaptiveMusicDirector, type MixState, type MusicTrack, type StemName, type Stinger } from './AdaptiveMusicDirector';
import { Ambience } from './ambience';
import { PILOT_DUCK_DB, PilotRadio, YIELD_MS } from './PilotVoiceDirector';
import { CUT_MS, RadioVoice, RELEASE_GAP_MS, VOICE_DUCK_DB, VOICE_RELEASE_MS } from './CommanderVoiceDirector';
import { Buses, LP_CLOSED, LP_OPEN } from './buses';
import { mulberry32, type ArenaKind } from './dsp';
import { Foley } from './foley';
import { ReadyRoom } from './readyroom';
import { GATHER, LANDS, LOOSE } from './onslaught';
import { creatureRoar, TIER, type RoarTier, type Species } from './creature';
import { SOUNDS } from './sounds';
import { feed, HIT, sprayBooth, targetLock, WIND } from './stations';
import { Kit, type BusName, type Voice } from './voices';

export type { ArenaKind } from './dsp';
export type { MixState, MusicScene, MusicTrack, StemName } from './AdaptiveMusicDirector';

/** Timescale has to sit below 0.5 this long to count as bullet-time (a hit-stop frame does not). */
const SLOW_HOLD = 0.18;
/** Chest Cannon: charge time before the slam. */
export const CANNON_CHARGE = 0.45;

export class AudioSynth {
  private ctx: BaseAudioContext | null = null;
  private buses!: Buses;
  private kit!: Kit;
  private ambience!: Ambience;
  private room!: ReadyRoom;
  private foley = new Foley();
  private arena: ArenaKind = 'harbor';
  private last = new Map<string, number>();
  private vacuumEnd = -1;
  private openUntil = 0;
  private slowSince = -1;
  private wasSlow = false;
  private lpTarget = LP_OPEN;
  private bedKey = '';
  private music: AdaptiveMusicDirector | null = null;
  private musicState: MixState | null = null;
  private voice: RadioVoice | null = null;
  private pilots: PilotRadio | null = null;
  private volumes = { music: 0.7, sfx: 1, voice: 1 };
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
      const rng = mulberry32(0x4b41494a);
      this.buses = new Buses(ctx, rng, this.muted);
      this.kit = new Kit(this.buses, rng);
      this.ambience = new Ambience(this.kit, this.buses);
      this.ambience.setArena(this.arena);
      this.buses.setSfxVolume(this.volumes.sfx);
      this.music = new AdaptiveMusicDirector(ctx, this.buses.music, this.volumes.music);
      this.room = new ReadyRoom(this.kit, this.music.bed);
      this.voice = new RadioVoice(ctx, this.buses.voice, this.volumes.voice);
      void this.voice.load();
      this.pilots = new PilotRadio(ctx, this.buses.voice, this.volumes.voice);
      void this.pilots.load();
      this.music.onPlaying = (on) => {
        this.ambience.music = on;
        this.bedKey = '';
      };
      // Whatever the game asked for before the first gesture starts now.
      if (this.musicState && !this.offline) this.setMusic(this.musicState);
      // Offline renders wait for foley so the soundtrack matches the live mix; live play never
      // blocks on it (resume() below has to stay inside the user gesture).
      const loading = this.foley.load(ctx);
      if (this.offline) await loading;
    }
    if (!this.offline && this.ctx.state !== 'running') await (this.ctx as AudioContext).resume().catch(() => undefined);
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.ctx) this.buses.setMuted(m);
  }

  // ------------------------------------------------------------------ soundtrack

  /** Follow the game state (see mixFor for the table). Remembered until audio is unlocked. */
  setMusic(state: MixState) {
    this.musicState = state;
    if (!this.ctx) return;
    this.music!.setMixState(state);
    const lobby = state.scene === 'lobby';
    this.room.set(lobby, this.t);
    if (this.ambience.quiet !== lobby) (this.ambience.quiet = lobby), (this.bedKey = '');
  }
  setMusicVolume(v: number) {
    this.volumes.music = v;
    this.music?.setVolume(v);
  }
  setSfxVolume(v: number) {
    this.volumes.sfx = v;
    if (this.ctx) this.buses.setSfxVolume(v);
  }
  /** Offline renders: decode the soundtrack first. */
  async prepareMusic() {
    await Promise.all([this.music?.prepare(), this.voice?.load(), this.pilots?.load()]);
  }
  preloadMusic(track: MusicTrack) {
    this.music?.preload(track);
  }
  duckForImpact(depthDb: number, attackMs = 5, holdMs = 60, releaseMs = 240) {
    if (this.ok) this.music!.duckForImpact(depthDb, attackMs, holdMs, releaseMs);
  }
  triggerSilenceVacuum(durationMs = 65) {
    if (this.ok) this.music!.triggerSilenceVacuum(durationMs);
  }
  playStinger(id: Stinger) {
    if (this.ok) this.music!.playStinger(id);
  }
  // ------------------------------------------------------------------ Commander

  setVoiceVolume(v: number) {
    this.volumes.voice = v;
    this.voice?.setVolume(v);
    this.pilots?.setVolume(v);
  }
  /** Sound one line now (the queue in CommanderVoiceDirector decides when) with the music held under it. */
  private talking = 0;
  transmit(id: string) {
    if (!this.ok) return;
    const seconds = this.voice!.play(id, this.muted);
    this.talking = this.t + seconds;
    if (this.cry && this.cry.until > this.t) this.kit.fadeTo(this.cry.voice, this.cry.level * 0.5);
    this.music!.duckForVoice(VOICE_DUCK_DB, seconds * 1000, VOICE_RELEASE_MS);
  }
  /** Fade the line out. The music stays down through the short gap before whatever cut in. */
  cutVoice() {
    if (this.ctx) this.talking = 0;
    this.voice?.cut();
    if (this.ok) this.music!.duckForVoice(VOICE_DUCK_DB, CUT_MS + RELEASE_GAP_MS, VOICE_RELEASE_MS);
  }
  voiceSeconds(id: string): number | undefined {
    return this.voice?.duration(id);
  }
  /** One pilot's bark (PilotVoiceDirector decides whose). */
  pilotSay(id: string) {
    if (!this.ok) return;
    const seconds = this.pilots!.play(id);
    if (seconds) this.music!.duckForVoice(PILOT_DUCK_DB, seconds * 1000, VOICE_RELEASE_MS);
  }
  pilotCut() {
    this.pilots?.cut();
    if (this.ok) this.music!.duckForVoice(PILOT_DUCK_DB, YIELD_MS, VOICE_RELEASE_MS);
  }
  pilotSeconds(id: string): number | undefined {
    return this.pilots?.duration(id);
  }
  get voiceDev() {
    return this.voice;
  }

  /** Sandbox controls and live readings. */
  get musicDev() {
    return this.music;
  }
  muteStem(n: StemName, on: boolean) {
    this.music?.muteStem(n, on);
  }

  // ------------------------------------------------------------------ continuous state

  /**
   * Call every frame. In bullet-time the world bus closes to a 320 Hz low-pass over a slow reactor
   * pulse and muffled rain; when the scale snaps back to 1 in combat the filter is thrown open.
   */
  setTimeScale(scale: number, inCombat: boolean) {
    if (!this.ok) return;
    const t = this.t;
    const s = Math.min(1, Math.max(0, scale));
    this.room.update(t);
    if (inCombat && s < 0.5) {
      if (this.slowSince < 0) this.slowSince = t;
    } else this.slowSince = -1;
    const slow = this.slowSince >= 0 && t - this.slowSince >= SLOW_HOLD;
    if (slow) this.wasSlow = true;
    if (this.wasSlow && s >= 0.9) {
      // Turn Climax: bullet-time just ended.
      this.wasSlow = false;
      if (inCombat) this.open(t);
    }
    if (t >= this.openUntil) {
      const target = LP_CLOSED * Math.pow(LP_OPEN / LP_CLOSED, s * s);
      if (Math.abs(target - this.lpTarget) > this.lpTarget * 0.01) {
        // Closes lazily (a 100 ms hit-stop barely dents it), opens fast.
        this.buses.lowpassTo(target, t, target < this.lpTarget ? 0.14 : 0.05);
        this.lpTarget = target;
      }
    }
    const key = `${inCombat}|${slow}|${Math.round(s * 20)}|${this.arena}`;
    if (key !== this.bedKey) {
      this.bedKey = key;
      this.ambience.update(s, inCombat, slow, t);
    }
  }

  /** 0..1 across the final 3.0 s of a bullet-time turn. Resets itself when the turn breaks. */
  setTension(k: number) {
    if (!this.ok) return;
    this.ambience.setTension(k, this.t);
  }

  /** Weather bed and reverb. Accepts the four kinds, or any arena id containing one of them. */
  setArena(kind: ArenaKind | (string & {})) {
    const k = String(kind).toLowerCase();
    this.arena = /hangar|bay/.test(k) ? 'hangar' : /caldera|volcan/.test(k) ? 'caldera' : /city|street|downtown/.test(k) ? 'city' : 'harbor';
    if (this.ctx) this.ambience.setArena(this.arena);
  }

  /**
   * The silence vacuum: ducks everything except sub-bass by 24 dB for 65 ms. Call it 65 ms before a
   * big hit is shown and the hit's sound lands exactly on the frame. partBreak / perfectBlock / gong /
   * chestCannon apply it themselves when it was not called first (their body then lands 65 ms late).
   */
  preImpact() {
    if (!this.ok) return;
    this.vacuum();
  }

  // ------------------------------------------------------------------ internals

  private get t() {
    return this.ctx!.currentTime;
  }
  private get ok() {
    return this.ctx !== null && (this.offline !== undefined || this.ctx.state === 'running');
  }

  /** Start a vacuum now, or join the one in flight. Returns when the hit should land. */
  private vacuum(): number {
    const t = this.t;
    if (t < this.vacuumEnd + 0.04) return Math.max(t, this.vacuumEnd);
    this.music!.triggerSilenceVacuum(65, t);
    return (this.vacuumEnd = this.buses.duck(t));
  }

  private open(t: number) {
    this.buses.lowpassOpen(t);
    this.lpTarget = LP_OPEN;
    this.openUntil = t + 0.1;
    this.ambience.setTension(0, t);
  }

  /** False when `name` fired less than `gap` seconds ago (physics can spam contacts). */
  private gate(name: string, gap: number): boolean {
    if (!this.ok) return false;
    const t = this.t;
    if (t - (this.last.get(name) ?? -1e9) < gap) return false;
    this.last.set(name, t);
    return true;
  }

  /** Play the foley clip for `name` if one loaded, else run the procedural recipe. */
  private play(name: string, t: number, bus: BusName, send: number, dsp: () => void) {
    const clip = this.foley.get(name);
    if (!clip) return dsp();
    const v = this.kit.voice(bus, clip.reverb ?? send);
    this.kit.sample(v, t, clip.buffer, clip.gain);
    this.kit.commit(v);
  }

  // ------------------------------------------------------------------ one-shots

  slash() {
    if (this.gate('slash', 0.04)) this.play('slash', this.t, 'direct', 0.35, () => SOUNDS.slash(this.kit, this.t));
  }
  missiles() {
    if (this.gate('missiles', 0.08)) this.play('missiles', this.t, 'direct', 0.4, () => SOUNDS.missiles(this.kit, this.t));
  }
  railgun() {
    if (this.gate('railgun', 0.08)) this.play('railgun', this.t, 'direct', 0.6, () => SOUNDS.railgun(this.kit, this.t));
  }
  /** Heavy hit; `power` 0..1. */
  impact(power: number) {
    if (!this.gate('impact', 0.045)) return;
    this.music!.duckForImpact(-2 - 4 * power, 5, 50, 200);
    this.play('impact', this.t, 'direct', 0.4, () => SOUNDS.impact(this.kit, this.t, power));
  }
  /** Titan / Kaiju footfall; `power` 0..1. */
  stomp(power = 0.6) {
    if (this.gate('stomp', 0.08)) this.play('stomp', this.t, 'direct', 0.4, () => SOUNDS.stomp(this.kit, this.t, power));
  }
  /** Armour torn off. Silence vacuum, then the slam. */
  partBreak() {
    if (!this.gate('partBreak', 0.15)) return;
    const at = this.vacuum();
    this.music!.duckForImpact(-9, 5, 140, 420, at);
    this.music!.playStinger('part_break', at);
    this.play('partBreak', at, 'direct', 0.7, () => SOUNDS.partBreak(this.kit, at));
  }
  /** Low unstable hum while an enemy part charges (world bus, so it is muffled in bullet-time). */
  chargeWhine(seconds = 1.6) {
    if (this.gate('chargeWhine', 0.2)) this.play('chargeWhine', this.t, 'world', 0.4, () => SOUNDS.chargeWhine(this.kit, this.t, seconds));
  }
  /** Back thrusters light and carry the Titan in. */
  dash() {
    if (this.gate('dash', 0.2)) this.play('dash', this.t, 'direct', 0.4, () => SOUNDS.dash(this.kit, this.t));
  }
  /** A jetpack carrying a mech for `seconds`. */
  jet(seconds: number) {
    if (this.gate('jet', 0.16)) this.play('jet', this.t, 'direct', 0.4, () => SOUNDS.jet(this.kit, this.t, seconds));
  }
  /** The recon helicopter, fading out over `seconds`. */
  rotor(seconds: number) {
    if (this.gate('rotor', 1)) this.play('rotor', this.t, 'world', 0.3, () => SOUNDS.rotor(this.kit, this.t, seconds));
  }
  /** The squad falling, `seconds` before the first of them lands. */
  dropIn(seconds: number) {
    if (this.gate('dropIn', 0.5)) this.play('dropIn', this.t, 'direct', 0.5, () => SOUNDS.dropIn(this.kit, this.t, seconds));
  }
  /** The plates come off the Core. */
  coreOpen() {
    if (!this.gate('coreOpen', 0.5)) return;
    this.music!.duckForImpact(-6, 5, 300, 700);
    this.play('coreOpen', this.t, 'direct', 0.6, () => SOUNDS.coreOpen(this.kit, this.t));
  }
  /** Claws locked on the shield, grinding. */
  grind(seconds = 0.45) {
    if (this.gate('grind', 0.2)) this.play('grind', this.t, 'direct', 0.4, () => SOUNDS.grind(this.kit, this.t, seconds));
  }
  shield() {
    if (this.gate('shield', 0.06)) this.play('shield', this.t, 'direct', 0.3, () => SOUNDS.shield(this.kit, this.t));
  }
  /** Perfect Block. Silence vacuum, then a struck hull plate. Same event as `gong`. */
  perfectBlock() {
    this.parry('perfectBlock');
  }
  /** Perfect Block (the name main.ts uses). */
  gong() {
    this.parry('gong');
  }
  private parry(name: string) {
    if (!this.gate('parry', 0.25)) return;
    const at = this.vacuum();
    this.music!.duckForImpact(-8, 5, 160, 500, at);
    this.music!.playStinger('perfect_block', at);
    const clip = this.foley.get(name) ? name : name === 'gong' ? 'perfectBlock' : 'gong';
    this.play(clip, at, 'direct', 0.7, () => SOUNDS.parry(this.kit, at));
  }
  vent() {
    if (this.gate('vent', 0.1)) this.play('vent', this.t, 'direct', 0.25, () => SOUNDS.vent(this.kit, this.t));
  }
  emp() {
    if (this.gate('emp', 0.08)) this.play('emp', this.t, 'direct', 0.45, () => SOUNDS.emp(this.kit, this.t));
  }
  flick() {
    if (this.gate('flick', 0.03)) this.play('flick', this.t, 'ui', 0, () => SOUNDS.flick(this.kit, this.t));
  }
  /** Whose throat it is. */
  species: Species = 'razormaw';
  private cry: { voice: Voice; rank: number; until: number; level: number } | null = null;
  /** The Kaiju's voice. One at a time: something worse cuts in, anything less is not heard. 6 dB under the Commander. */
  creature(tier: RoarTier) {
    if (!this.ok) return;
    const t = this.t, r = TIER[tier], now = this.cry && this.cry.until > t ? this.cry : null;
    if (now && (r.rank < now.rank || (r.rank === now.rank && now.until - t > r.dur * 0.35))) return;
    if (now) this.kit.steal(now.voice);
    this.last.set('roar', t);
    this.last.set(`roar:${tier}`, t);
    this.play('roar', t, 'world', 0.55, () => {
      const voice = creatureRoar(this.kit, t, this.species, tier), level = voice.out.gain.value;
      this.cry = { voice, rank: r.rank, until: t + r.dur, level };
      if (t < this.talking) voice.out.gain.value = level * 0.5;
    });
  }
  /** It threatens; `power` 0..1. */
  roar(power = 1) {
    this.creature(power >= 0.9 ? 'taunt' : 'chip');
  }

  /** Its attack gathers for so many seconds, … */
  threat(seconds: number) {
    if (this.gate('threat', 0.2)) this.play(`threat_${this.species}`, this.t, 'world', 0.4, () => GATHER[this.species](this.kit, this.t, seconds));
  }
  /** …breaks loose, … */
  loose(kind: keyof typeof LOOSE) {
    if (this.gate('loose', 0.1)) this.play(`loose_${kind}`, this.t, 'world', 0.5, () => LOOSE[kind](this.kit, this.t));
  }
  /** …and lands. */
  landed() {
    if (this.gate('landed', 0.1)) this.play('landed', this.t, 'direct', 0.5, () => LANDS(this.kit, this.t));
  }

  // ------------------------------------------------------------------ station weapons

  /** A station's weapon winds up; its blow lands in `lead` seconds. */
  weapon(station: string, lead: number) {
    if (WIND[station] && this.gate(`wind:${station}`, 0.12)) this.play(`wind_${station}`, this.t, 'direct', 0.35, () => WIND[station](this.kit, this.t, lead));
  }
  /** …and lands. */
  weaponHit(station: string) {
    if (HIT[station] && this.gate(`hit:${station}`, 0.05)) this.play(`hit_${station}`, this.t, 'direct', 0.45, () => HIT[station](this.kit, this.t));
  }
  /** Reactor's passive: ammunition for a mate. */
  feedAlly() {
    if (this.gate('feed', 0.15)) this.play('feed', this.t, 'direct', 0.3, () => feed(this.kit, this.t));
  }
  /** War Room: the vote is in. */
  targetLock() {
    if (this.gate('targetLock', 0.5)) this.play('targetLock', this.t, 'ui', 0.3, () => targetLock(this.kit, this.t));
  }
  /** Lobby: somebody has new paint. */
  sprayBooth() {
    if (this.gate('sprayBooth', 0.12)) this.play('sprayBooth', this.t, 'ui', 0.12, () => sprayBooth(this.kit, this.t));
  }
  /** Bullet-time: a card is staged. Dry cockpit latch, not filtered by the bullet-time low-pass. */
  stageChime(step = 0) {
    if (this.gate('stageChime', 0.03)) this.play('stageChime', this.t, 'ui', 0, () => SOUNDS.stage(this.kit, this.t, step));
  }
  /** A pilot's cut-in slashes across the screen. */
  cutIn() {
    if (!this.gate('cutIn', 0.2)) return;
    this.music!.duckForImpact(-4, 5, 200, 400);
    this.play('cutIn', this.t, 'direct', 0.3, () => SOUNDS.cutIn(this.kit, this.t));
  }
  /** Climax: throw the low-pass open (320 Hz → 20 kHz) on a sub-bass drop. */
  unleash() {
    if (!this.ok) return;
    const t = this.t;
    this.wasSlow = false;
    this.slowSince = -1;
    this.open(t);
    if (this.gate('unleash', 0.2)) this.play('unleash', t, 'direct', 0.65, () => SOUNDS.unleash(this.kit, t));
  }
  /** Bullet-time just ended: the world drops back to full speed. */
  timeSnap() {
    if (!this.ok) return;
    this.wasSlow = false;
    this.slowSince = -1;
    this.open(this.t);
    if (this.gate('timeSnap', 0.2)) this.play('timeSnap', this.t, 'direct', 0.6, () => SOUNDS.timeSnap(this.kit, this.t));
  }
  /** The surveillance feed switched cameras. */
  camSwitch() {
    if (this.gate('camSwitch', 0.15)) this.play('camSwitch', this.t, 'ui', 0.2, () => SOUNDS.camSwitch(this.kit, this.t));
  }
  radarPing() {
    if (this.gate('radarPing', 1)) this.play('radarPing', this.t, 'ui', 0.4, () => SOUNDS.radarPing(this.kit, this.t));
  }
  relayClick(heavy = false) {
    if (this.gate('relayClick', 0.05)) this.play('relayClick', this.t, 'ui', 0.1, () => SOUNDS.relayClick(this.kit, this.t, heavy ? 1 : 0));
  }
  voteBlip() {
    if (this.gate('voteBlip', 0.05)) this.play('voteBlip', this.t, 'ui', 0, () => SOUNDS.voteBlip(this.kit, this.t));
  }
  klaxon() {
    if (this.gate('klaxon', 0.9)) this.play('klaxon', this.t, 'direct', 0.5, () => SOUNDS.klaxon(this.kit, this.t));
  }
  /** Turn clock hits zero: everything snaps to full speed. */
  climax() {
    if (!this.gate('climax', 0.2)) return;
    this.play('climax', this.t, 'direct', 0.5, () => SOUNDS.climax(this.kit, this.t));
    this.creature('taunt');
  }
  hullHit(power: number) {
    if (!this.gate('hullHit', 0.06)) return;
    this.music!.duckForImpact(-4 - 3 * power, 5, 90, 300);
    this.play('hullHit', this.t, 'direct', 0.5, () => SOUNDS.hullHit(this.kit, this.t, power));
  }
  redline() {
    if (this.gate('redline', 0.3)) this.play('redline', this.t, 'direct', 0.4, () => SOUNDS.redline(this.kit, this.t));
  }
  cannonReady() {
    if (this.gate('cannonReady', 0.3)) this.play('cannonReady', this.t, 'direct', 0.35, () => SOUNDS.cannonReady(this.kit, this.t));
  }
  /** Chest Cannon: 0.45 s charge, silence vacuum over its last 65 ms, then the slam. */
  chestCannon() {
    if (!this.gate('chestCannon', 0.3)) return;
    const t = this.t;
    const land = t + CANNON_CHARGE;
    this.vacuumEnd = this.buses.duck(land - 0.065);
    this.music!.triggerSilenceVacuum(65, land - 0.065);
    this.music!.duckForImpact(-10, 5, 220, 600, land);
    this.music!.playStinger('chest_cannon', land);
    // A foley clip covers the whole event: it should place its own hit 0.45 s in.
    this.play('chestCannon', t, 'direct', 0.7, () => {
      SOUNDS.cannonCharge(this.kit, t);
      SOUNDS.cannonSlam(this.kit, land);
    });
  }
  /** After a battle: low brass opens up over the score. */
  victorySwell() {
    if (!this.gate('victorySwell', 2)) return;
    this.music!.duckForImpact(-5, 60, 900, 2200);
    this.play('fanfareVictory', this.t, 'direct', 0.7, () => SOUNDS.fanfare(this.kit, this.t, 1));
  }
  /** The Kaiju falls. */
  collapse() {
    if (this.gate('collapse', 0.5)) this.play('collapse', this.t, 'direct', 0.6, () => SOUNDS.collapse(this.kit, this.t));
  }
  /** Blast doors: they meet `travel` seconds from now. */
  doorsShut(travel: number) {
    if (this.gate('doorsShut', 0.5)) this.play('doorsShut', this.t, 'direct', 0.5, () => SOUNDS.doorsShut(this.kit, this.t, travel));
  }
  doorsOpen() {
    if (this.gate('doorsOpen', 0.5)) this.play('doorsOpen', this.t, 'direct', 0.5, () => SOUNDS.doorsOpen(this.kit, this.t));
  }
  /** Lobby: a pilot has joined the room. */
  pilotJoin() {
    if (this.gate('pilotJoin', 0.15)) this.play('pilotJoin', this.t, 'ui', 0.12, () => SOUNDS.pilotJoin(this.kit, this.t));
  }
  /** Lobby: a helmet looked at, or a station changing hands. */
  servo() {
    if (this.gate('servo', 0.07)) this.play('servo', this.t, 'ui', 0.06, () => SOUNDS.servo(this.kit, this.t));
  }
  /** Lobby: READY. The latch drives home as the helmet's nod reaches the bottom. */
  seatLock() {
    if (this.gate('seatLock', 0.1)) this.play('seatLock', this.t, 'ui', 0.12, () => SOUNDS.seatLock(this.kit, this.t));
  }
  /** The crew leaves the lobby: the reactors light, far below. */
  ignition() {
    if (this.gate('ignition', 1)) this.play('ignition', this.t, 'ui', 0.1, () => SOUNDS.ignition(this.kit, this.t));
  }
  tick() {
    if (this.gate('tick', 0.03)) this.play('tick', this.t, 'ui', 0, () => SOUNDS.tick(this.kit, this.t));
  }
  bolt() {
    if (this.gate('bolt', 0.05)) this.play('bolt', this.t, 'direct', 0.25, () => SOUNDS.bolt(this.kit, this.t));
  }
  fanfare(victory: boolean) {
    if (!this.gate('fanfare', 0.5)) return;
    this.music!.duckForImpact(-9, 30, 1600, 1500);
    if (!victory) this.music!.playStinger('defeat');
    this.play(victory ? 'fanfareVictory' : 'fanfareDefeat', this.t, 'direct', 0.7, () => SOUNDS.fanfare(this.kit, this.t, victory ? 1 : 0));
  }

  // ------------------------------------------------------------------ diagnostics

  /** scripts/audio-check.mjs: audition the sub bus or everything else on its own. */
  debugSolo(which: 'all' | 'sub' | 'main') {
    if (this.ctx) this.buses.solo(which);
  }
  /** Every one-shot so far, and when it last sounded. */
  get heard() {
    return Object.fromEntries(this.last);
  }
  /** One-shot voices currently alive (capped in voices.ts). */
  get voiceCount() {
    return this.ctx ? this.kit.voices : 0;
  }
}
