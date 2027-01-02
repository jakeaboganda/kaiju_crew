import '../shared/steady';
import './tv.css';
import * as THREE from 'three';
import './lighting';
import type { SocketOffset } from './rig';
import { ScultaAssetLoader } from '../assets/ScultaAssetLoader';
import { AdaptiveRatio, DEVICE, STEADY, TIER } from '../shared/device';
import { Conn } from '../shared/net';
import { STRAIN, stageLabel } from '../shared/war';
import { WarMap } from './warmap';
import { fetchCatalog, type BreachStrain, type BucketView, type Catalog, type ClientMsg, type Fill, type GameEvent, type KaijuView, type CannonView, type CrewView, type TimerView, type TvStateView, type UpdateFrame } from '../shared/protocol';
import { crisis, DEFENSE, hitLine, isSim, wears, passiveToast, severed, SHOUT } from '../shared/words';
import { HEART } from '../shared/hearts';
import { FALL_MS, FLY_MS, HOLD_MS, landsAt, STAGGER_MS, SWOOP_MS } from '../shared/intro';
import { AudioSynth, CANNON_CHARGE } from './audio';
import type { ReconView } from '../shared/protocol';
import { ReconBoard } from './recon';
import { PilotVoiceDirector, pilotIndex } from './audio/PilotVoiceDirector';
import type { Bark } from './audio/PilotVoiceDirector';
import { COMMANDER_LINES, CommanderVoiceDirector, WRAP } from './audio/CommanderVoiceDirector';
import { CameraDirector, type CameraPreset, raidSeat, type RaidSeat, type StagePoints, TimeController } from './director';
import { CannonBeam, AEGIS_CYAN, AMBER, DANGER, AegisBarrier, Needles, SteppedClock } from './graphic';
import { Hud, type Lesson, type PartMark, type MechAnchor, type VolumeKind } from './hud';
import { MUSIC_TRACKS, RISER_SECONDS, type MixState } from './audio/AdaptiveMusicDirector';
import { musicTab } from './musicTab';
import { makePaint } from './paint';
import { PlasmaArc } from './vfx/PlasmaArc';
import type { LiveryId } from '../shared/liveries';
import { buildComposer } from './post';
import { Onslaught, type Strike, type StrikeForm } from './vfx/Onslaught';
import { PierMarks } from './vfx/PierMarks';
import type { Pose } from './animation/KaijuAttackRig';
import { MOODS, type Mood } from './moods';
import { openLibrary, refreshClip } from './animation/CustomClipPlayer';
import { ARENA_PROPS, ArenaRig, BEAT, FootIKDebug, KaijuRig, type StrikeKind } from './rig';
import { BODY, type Mark, Mech, Squad } from './squad';
import { makeSky, skyUniforms } from './storm';
import { type Aim, type Lock as Laser, Telegraph } from './telegraph';
import type { FootIKSolver } from './animation/FootIKSolver';
import { Mover } from './duel';
import { feedOf } from './cctv';
import { ContactShade, WetFloor, type Standing } from './wetfloor';
import { CLEAR, Hull } from './standoff';
import { Trails } from './trails';
import { Scenery, TURN } from './scenery';
import { SeeThrough, type Subject } from './seethrough';
import { Vfx } from './vfx/particles';
import { inUnit } from './vfx/unit';
import { StationMoves } from './vfx/StationMoves';
import { VFX_SLOTS, VfxDirector, type VfxSlot } from './vfx/VfxDirector';

const params = new URLSearchParams(location.search);
const LOW = TIER === 'low';
const MOBILE = TIER === 'mobile';
Object.assign(document.documentElement.dataset, { tier: TIER, device: DEVICE });
/** `/tv?demo=climax`: offline sandbox that drives the stage with synthetic events. */
const DEMO = params.get('demo');
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Next painted frame (or 120ms, so a hidden tab cannot stall a load). */
const nextFrame = () => new Promise<void>((r) => { let done = false; const go = () => { if (!done) { done = true; r(); } }; requestAnimationFrame(go); setTimeout(go, 120); });
/** The helicopter stays up until somebody brings it down. */
const ALOFT_S = 1e6;
const SPLASH_MS = 2000;
const SOUND_KEY = 'kaiju-crew.tv.sound';
const CCTV_KEY = 'kaiju-crew.tv.cctv';
const LOAD_TIMEOUT_MS = 45_000;

/** Slow-motion capture (scripts/demo.mjs): log synth calls on the page clock instead of playing them;
 *  the soundtrack is rendered afterwards by `__renderAudio`. */
function makeAudio(): AudioSynth {
  const log = (window as any).__audioLog as unknown[][] | undefined;
  if (!log) return new AudioSynth();
  let muted = false;
  let lastScale = -1e9;
  // Captions and the queue keep to the recorded lengths, as they do with real sound.
  const spoken: Record<string, number> = {};
  void fetch('/assets/voice/commander/voice-manifest.json').then((r) => r.json()).then((m) => {
    for (const [id, c] of Object.entries<any>(m.clips)) spoken[id] = c.durationSec + WRAP;
  }).catch(() => undefined);
  const barks: Record<string, number> = {};
  void pilotIndex().then((all) => Object.entries(all).forEach(([id, c]) => (barks[id] = c.durationSec)));
  return new Proxy({}, {
    get(_, k) {
      if (k === 'muted') return muted;
      if (k === 'running') return true;
      return (...args: unknown[]) => {
        const now = performance.now();
        if (k === 'unlock') return Promise.resolve();
        if (k === 'voiceSeconds') return spoken[args[0] as string];
        if (k === 'pilotSeconds') return barks[args[0] as string];
        if (k === 'setMuted') muted = !!args[0];
        if (k === 'setTimeScale') {
          if (now - lastScale < 40) return undefined;
          lastScale = now;
        }
        log.push([now, k as string, ...args]);
        return undefined;
      };
    },
  }) as AudioSynth;
}

/** Replays an `__audioLog` through the synth on an OfflineAudioContext; leaves a 16-bit WAV in `__wav`. */
(window as any).__renderAudio = async (log: [number, string, ...unknown[]][], seconds: number, rate = 44100) => {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * rate), rate);
  const synth = new AudioSynth(ctx) as any;
  await synth.unlock();
  await synth.prepareMusic();
  const quantum = 128 / rate;
  const groups = new Map<number, [number, string, ...unknown[]][]>();
  const lastFrame = Math.floor(seconds / quantum) - 2;
  for (const e of log) {
    const f = Math.max(1, Math.round(e[0] / 1000 / quantum));
    if (f > lastFrame) continue;
    if (!groups.has(f)) groups.set(f, []);
    groups.get(f)!.push(e);
  }
  for (const [f, calls] of groups) {
    void ctx.suspend(f * quantum).then(() => {
      for (const [, name, ...args] of calls) synth[name](...args);
      void ctx.resume();
    });
  }
  const buf = await ctx.startRendering();
  const n = buf.length;
  const wav = new DataView(new ArrayBuffer(44 + n * 4));
  const str = (o: number, t: string) => [...t].forEach((c, i) => wav.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); wav.setUint32(4, 36 + n * 4, true); str(8, 'WAVEfmt '); wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true); wav.setUint16(22, 2, true); wav.setUint32(24, rate, true); wav.setUint32(28, rate * 4, true);
  wav.setUint16(32, 4, true); wav.setUint16(34, 16, true); str(36, 'data'); wav.setUint32(40, n * 4, true);
  const l = buf.getChannelData(0);
  const r = buf.getChannelData(1);
  for (let i = 0; i < n; i++) {
    wav.setInt16(44 + i * 4, Math.max(-1, Math.min(1, l[i])) * 32767, true);
    wav.setInt16(46 + i * 4, Math.max(-1, Math.min(1, r[i])) * 32767, true);
  }
  (window as any).__wav = new Uint8Array(wav.buffer);
  return wav.byteLength;
};

const HANGAR = 'arenas/breakwater_hangar';
const HAZE = new THREE.Color(0x2a1a3c);
const CRIMSON = new THREE.Color(0xff2a1a);
const BAY_PHASES = new Set(['lobby', 'briefing', 'card_draft', 'relic_vote', 'war_room']);
const HARBOR = 'arenas/coastal_harbor';
/** What a strain does to the look of a body, and to the storm behind it. */
const STRAIN_LOOK: Record<BreachStrain, { glow: string; boost: number; /** in the hide */ tint: number; up: number }> = { cryo: { glow: '#5ce1ff', boost: 1.5, tint: 0.75, up: 1 }, magma: { glow: '#ff7a1f', boost: 1.7, tint: 0.75, up: -1 }, emp: { glow: '#c060ff', boost: 1.6, tint: 0.6, up: 0 }, armored: { glow: '#aeb9c6', boost: 0.6, tint: 0.3, up: 0 } };
/** The view as this display stages it: the strain is in the creature's own light, and the base and the apex have the harbor for an arena. */
function stageView(v: TvStateView): TvStateView {
  const k = v.kaiju, d = v.war?.deployment;
  if (!k || !d) return v;
  if (k.strain) {
    const look = STRAIN_LOOK[k.strain];
    k.emissive_color = look.glow;
    k.emissive_boost *= look.boost;
  }
  if (d.kind === 'base_defense' || (d.kind === 'apex' && !d.sector)) {
    k.arena_asset_id = HARBOR;
    k.lighting = d.kind === 'base_defense' ? 'harbor_alert' : 'harbor_squall';
  }
  return v;
}
/** The score follows the body on screen: five waves share three battle tracks. */
const RIG_TRACK: Record<string, (typeof MUSIC_TRACKS)[number]> = { razormaw: 'wave1_razormaw', trench_hound: 'wave1_razormaw', ironback: 'wave2_ironback', volt_shrike: 'wave2_ironback', kraken_zero: 'wave3_kraken' };
const HOVER_TTL_MS = 8000;
/** Charge glows are keyed by bucket id; a mech's reactor uses this minus its pilot. */
const REACTOR = -1;
/** The Kaiju goes down for this long before the victory shot takes over. */
const COLLAPSE_MS = 1200;
/** The squad has its back to the wreck this long before it goes up. */
const BLAST_MS = 650;
/** Leaving the arena (ms): the doors meet, the room changes behind them, they part. */
const OUTRO = { travel: 300, swap: 360, open: 800, end: 1200 };
/** How long a signature move's follow-through lasts, and the pose it is struck in. */
const MOVES: Record<string, { pose: StrikeKind; ranged: boolean; hold: number }> = {
  blade_arm: { pose: 'uppercut', ranged: false, hold: 0 },
  aegis: { pose: 'ram', ranged: false, hold: 0.35 },
  thrusters: { pose: 'knee', ranged: false, hold: 0.12 },
  reactor: { pose: 'slam', ranged: true, hold: 0.6 },
  artillery: { pose: 'salvo', ranged: true, hold: 1.1 },
  bridge: { pose: 'call', ranged: true, hold: 0.45 },
};
const UP_AXIS = new THREE.Vector3(0, 1, 0);
/** Height of the squad's space in the bay (world units per mech-unit). */
const BAY_SIZE = 0.44;
/** The Kaiju stands a quarter turned: a body square to the lens has no depth to it. */
const STANCE = 0.42;
/** Scene time from the start of a strike to contact (the snap runs at 1.4x). */
const CONTACT_MS = (BEAT.coil + BEAT.snap / 1.4) * 1000;
/** A mech's flight from the dock to the thing it is hitting, and the Kaiju's walk back to its mark (ms). */
const STEAM = new THREE.Color(0x9aa4ad);
/** Watching the lead come home. */
const HOMECOMING_MS = 1300;
/** How much of a leap is seen from the ground it left. */
const LIFT_MS = 345;
const FLIGHT_MS = 820, HOME_MS = 1000, JUMP_HOME_S = 0.95;
/** The climax plays its moves at two thirds of their old speed, so mass reads; contact freezes for this long (ms). */
const WEIGHT = 0.68, CONTACT_STOP = 150;
/** A result stays up for this long before the next beat; the whole climax aims to stay under the cap (ms). */
const STAMP_MS = 520, CLIMAX_CAP = 9600;
/** The Core coming open, on top of that. */
const REVEAL_MS = 1800;
/** Between turns: how long the scramble takes (s), and how far the harbor may swing round behind the Kaiju in one go and in all (degrees). */
const SCRAMBLE_S = 1.12, SWING = [22, 35], SWING_MAX = 27;
const smoother = (t: number) => THREE.MathUtils.smootherstep(t, 0, 1);

type Group = { kind: 'card' | 'climax' | 'misc'; events: GameEvent[]; /** the view these events lead to */ next?: TvStateView };

const STARTS: Record<string, Group['kind']> = { card_played: 'card', special_used: 'card', turn_resolving: 'climax', turn_started: 'misc', wave_started: 'misc', wave_cleared: 'misc' };
function groupEvents(events: GameEvent[]): Group[] {
  const out: Group[] = [];
  let cur: Group | null = null;
  for (const e of events) {
    const starts = STARTS[e.type];
    if (starts || !cur) out.push((cur = { kind: starts ?? 'misc', events: [] }));
    cur.events.push(e);
  }
  return out;
}

/** A card played in bullet-time: it powers up the Titan now, and its consequences play out at the climax. */
interface StagedCard {
  pilot: number | null;
  special: boolean;
  /** Every slot it filled, and those that went into a part or the Core. */
  fills: Fill[];
  hits: Fill[];
}
/** One thing the climax shows. `full`: with its own cut-in; the quick version only gets the faces at the edge. */
interface Highlight {
  chapter: 1 | 2 | 3;
  full: boolean;
  ms: { full: number; quick: number };
  /** What goes quick first when there is too much to tell (highest first). */
  minor: number;
  run(full: boolean): Promise<void>;
}
/** Everything an ordinary volley lands on one part (or the Core). */
interface Hit {
  key: number | 'core';
  /** Icons landed: how hard it looks, never a number on screen. */
  icons: number;
  by: Set<number>;
}

/** One way of attacking: what crosses the harbour, the body behind it, and what it sounds like. */
interface Attack {
  form: StrikeForm;
  pose: Pose;
  side: number;
  color: number;
  sound: 'claw' | 'quake' | 'mortar' | 'thunder' | 'beam' | 'lash';
}

interface Link {
  send(msg: ClientMsg): void;
}

class Stage {
  private renderer: THREE.WebGLRenderer;
  /** The resolution follows the GPU, so that the fight keeps its 60 frames. */
  private sharp: AdaptiveRatio | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(36, 16 / 9, 0.12, 600);
  readonly fx: ReturnType<typeof buildComposer>;
  private time = new TimeController();
  private director = new CameraDirector(this.camera);
  readonly audio = makeAudio();
  /** The Commander: who speaks when. */
  readonly voice: CommanderVoiceDirector = new CommanderVoiceDirector(this.audio, (t) => this.hud?.caption(t), () => this.radio.hush());
  /** The pilots themselves, whenever he leaves them the channel. */
  readonly radio: PilotVoiceDirector = new PilotVoiceDirector(this.audio, () => this.voice.busy);
  private vfx: Vfx;
  /** Named combat effects: authored Effekseer files where present, procedural otherwise. */
  readonly fxd: VfxDirector;
  private moves: StationMoves;
  /** Cranes, containers and towers in front of a fighter turn to glass. */
  private glass = new SeeThrough();
  private scenery = new Scenery(this.glass);
  /**
   * The fighters and the lens keep to one line, the Kaiju at its end. What turns when the squad has worked
   * its way round it is everything else: this carries the arena, about the Kaiju's own mark.
   */
  private turntable = new THREE.Group();
  /** What the Kaiju has in the air, and what it has marked on the pier or done to it. */
  private throws!: Onslaught;
  private pier = new PierMarks(this.turntable);
  private deck = new THREE.Group();
  private az = 0;
  private swing: { from: number; to: number; t: number } | null = null;
  /** The Kaiju's body, off the line while it is still turning after them. */
  private lag = 0;
  private squaring = false;
  /** The squad is changing places. */
  private scrambling = false;
  /** It is coming down out of the sky. */
  private dropping = false;
  private moved = { musters: 0, scrambles: 0, drops: 0, reveals: 0, landed: [] as number[], swings: [] as number[] };
  private trails = new Trails();
  private shade = new ContactShade();
  private wet = new WetFloor();
  private trailing = new Set<Mech>();
  private hull = new Hull();
  private hullAt = -1;
  /** Closest any mech has come to the creature's skin (metres), and to what. */
  private closest = { air: 99, who: '' };
  private back = new THREE.SpotLight(0xffffff, 0, 0, 0.5, 0.6, 0);
  private walkK: Mover;
  /** Buckets the crew has locked weapons onto this turn, and how many times each. */
  private locks = new Map<number, number>();
  private hud: Hud;
  private loader: ScultaAssetLoader;
  /** One mech per pilot. */
  readonly squad: Squad;
  private telegraph = new Telegraph();
  private seat: RaidSeat = raidSeat(12, 10, 5);
  /** What the Kaiju is going for right now. */
  private kaijuEye: THREE.Vector3 | null = null;
  private kaijuYaw = 0;
  private kaiju: KaijuRig;
  private arena: ArenaRig;
  private conn!: Link;

  // Graphic layer: hard-edged overlays on a stepped 12fps clock.
  private clock12 = new SteppedClock(12);
  /** Thrown up by the shield: a mech and a half wide, over its head. */
  private wall = new AegisBarrier({ width: 11.5, height: 11, radius: 8.4, base: 0.5 });
  /** Whose shield is up against something right now: the only time its light may show. */
  private shielding: Mech | null = null;
  /** The simulator's floor: a tactical grid that fades into the dark. */
  private grid = new THREE.Mesh(
    new THREE.PlaneGeometry(220, 220).rotateX(-Math.PI / 2),
    new THREE.ShaderMaterial({
      uniforms: { uT: { value: 0 } },
      vertexShader: `varying vec3 vP; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `varying vec3 vP; uniform float uT;
        float line(vec2 p, float w) { vec2 d = fwidth(p); vec2 g = abs(fract(p - 0.5) - 0.5) / max(d, vec2(1e-4)); return (1.0 - min(1.0, min(g.x, g.y) / w)) * (1.0 - smoothstep(0.25, 0.6, max(d.x, d.y))); }
        void main() {
          float r = length(vP.xz);
          float fine = line(vP.xz / 2.0, 1.2), major = line(vP.xz / 10.0, 2.0);
          float ring = exp(-pow((fract(r / 46.0 - uT * 0.16) - 0.5) * 30.0, 2.0));
          float a = (0.16 * fine + 0.42 * major) * (0.75 + 0.9 * ring) + 0.05 * ring;
          gl_FragColor = vec4(vec3(0.0, 0.83, 1.0) * a * exp(-r * r * 0.0011), 1.0);
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    }),
  );
  private needles = new Needles(LOW ? 1200 : MOBILE ? 1800 : 3200);
  private kaijuPaint = makePaint(MOODS.harbor_dusk.kaijuRim, MOODS.harbor_dusk.shadow);

  private sky: THREE.Mesh;
  private skyU = skyUniforms();
  private sun = new THREE.DirectionalLight(0xffffff, 2);
  private rim = new THREE.DirectionalLight(0xffffff, 1.4);
  private hemi = new THREE.HemisphereLight(0xffffff, 0x10131a, 0.5);
  /** Front-quarter key/fill from the audience side, so the fighters never read as black cut-outs. */
  private key = new THREE.DirectionalLight(0xfff1e0, 0);
  /** Kaiju-only lights (spot cones, so the Titan keeps its own lighting): a crisp front-quarter fill
   * on the face and chest, and the arena floor's colour bounced up onto its underside. */
  private kaijuFill = new THREE.SpotLight(0xffffff, 0, 0, 0.3, 0.55, 0);
  private titanFill = new THREE.SpotLight(0xffffff, 0, 0, 0.42, 0.5, 0);
  private kaijuBounce = new THREE.SpotLight(0xffffff, 0, 0, 0.42, 0.7, 0);
  /** Horizon mist: a soft, low-saturation glow band behind the fighters (ground to 18 m). */
  private mistU = { uColor: { value: new THREE.Color() }, uGain: { value: 0 } };
  private mist = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.ShaderMaterial({
      uniforms: this.mistU,
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec2 vUv; uniform vec3 uColor; uniform float uGain;
        void main() {
          // Densest just above the ground, gone by the top edge; feathered at both ends.
          float y = vUv.y;
          float band = smoothstep(0.0, 0.07, y) * pow(1.0 - y, 1.6);
          float ends = smoothstep(0.0, 0.22, vUv.x) * smoothstep(1.0, 0.78, vUv.x);
          gl_FragColor = vec4(uColor, band * ends * uGain);
        }`,
      transparent: true,
      depthWrite: false,
      fog: false,
    }),
  );
  private fog = new THREE.FogExp2(0x101820, 0.011);
  private pmrem: THREE.PMREMGenerator;
  private mood: Mood = MOODS.breakwater_hangar;
  private moodId = '';
  private redK = 0;
  private stormK = 0;
  private lightning = 0;
  private dim = 0;
  private dimTarget = 0;
  private layout: 'bay' | 'battle' = 'bay';
  private stageKey = '';
  private stageLoad: Promise<void> = Promise.resolve();

  /** HUD / choreography state: follows the event stream, then snaps to each frame's view. */
  private view: TvStateView | null = null;
  private timer: TimerView = { remaining_ms: null, total_ms: 0, paused: false };
  private timerAt = 0;
  private connected: boolean[] = [];
  private queue: { group?: Group; apply?: UpdateFrame<TvStateView> }[] = [];
  private pumping = false;
  /** The ClimaxQueue: cards staged this turn. */
  private cards: StagedCard[] = [];
  /** Mechs brought back this turn: told again, properly, at the climax. */
  private reboots: GameEvent[] = [];
  /** The climax is running: its clock slows and stops, its sound does not. */
  private inClimax = false;
  /** Drill: whose passive has been pointed out. */
  private shownPassive = new Set<number>();
  /** Who is holding the Chest Cannon trigger. */
  private cannon: CannonView | null = null;
  /** One beam per mech; the first carries the blast where they all meet. */
  private beams = Array.from({ length: 6 }, (_, i) => new CannonBeam(0.2, i === 0));
  private shots: { mech: Mech; beam: CannonBeam }[] = [];
  /** When the reactor began to charge (ms); 0 when it is cold. */
  private chargeAt = 0;
  /** `FIRE!` has been called for this shot. */
  private barked = false;
  /** The Kaiju is still going down: `wave_outro` belongs to the arena until the doors have met. */
  private falling = false;
  /** …and this is only its fall; after it comes the victory shot. */
  private collapsing = false;
  private crew: CrewView = { ready: [], host: null, agreed: false, locked_ms: 0, go_ms: null, mission: null };
  /** When the victory shot began (ms). */
  private heroAt = 0;
  /** Which signature moves have been performed (for the checks). */
  private signed: { station: string; pilot: string }[] = [];
  private lesson: { until: number; from: number } | null = null;
  private map: WarMap;
  private slide = -1;
  /** First (pristine) view of each wave's Kaiju, used to build its rig when the wave is staged. */
  private waveViews = new Map<number, KaijuView>();
  private waveLoads = new Map<string, Promise<unknown>>();
  /** Live target pings from the phones: pilot → bucket and when it arrived. */
  private hovers = new Map<number, { bucket: number; at: number }>();
  private serverPhase = 'lobby';
  private serverSim = false;
  /** A wave is behind the deployment splash (loading, uploading, compiling). */
  private deploying = false;
  /** Last wave this display reported ready to the server. */
  private readyWave = -1;
  private loads = 0;
  private lastTick = -1;
  private tension = 0;
  private last = performance.now();
  private fps = 60;
  private stats = { frames: 0, cards: 0, hitstops: 0, partBreaks: 0, climaxes: 0, perfectBlocks: 0, cannons: 0, popups: 0, attachments: 0, wavesBuilt: 0, impacts: 0, stamps: 0, acks: 0, warmed: 0, deployMs: 0, waveReady: 0, duelGap: 0, hovers: 0, lessons: 0, unlocks: 0, passives: 0, warRooms: 0, sectorFired: 0, scrambles: 0 };
  /** What the climaxes have shown (for the checks). */
  private told: { kind: 'solo' | 'tag' | 'strip' | 'outcome' | 'threat' | 'launch' | 'clash'; who: string[]; text: string; at: number }[] = [];
  private climaxMs: number[] = [];
  private errors: string[] = [];
  private lastBolt = 0;
  private ikGizmos: FootIKDebug[] = [];

  constructor(private root: HTMLElement, private catalog: Catalog, room: string, joinUrl: string) {
    const canvas = document.createElement('canvas');
    canvas.className = 'stage';
    root.appendChild(canvas);
    // No smoothing of the canvas itself: the scene is drawn off screen, so it would only cost time.
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    if (MOBILE) this.sharp = new AdaptiveRatio(window.devicePixelRatio, window.innerWidth * window.innerHeight);
    else if (!STEADY) this.sharp = new AdaptiveRatio(window.devicePixelRatio, window.innerWidth * window.innerHeight, 0.7);
    this.renderer.setPixelRatio(LOW ? 0.5 : (this.sharp?.value ?? Math.min(window.devicePixelRatio, 2)));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = !LOW;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.pmrem = new THREE.PMREMGenerator(this.renderer);

    this.scene.fog = this.fog;
    this.sun.position.set(-14, 26, 18);
    this.sun.castShadow = !LOW;
    this.sun.shadow.mapSize.setScalar(MOBILE ? 1024 : 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -26;
    sc.right = 26;
    sc.top = 26;
    sc.bottom = -26;
    sc.near = 1;
    sc.far = 90;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.05;
    this.rim.position.set(10, 12, -22);
    this.mist.renderOrder = -5;
    this.mist.frustumCulled = false;
    this.scene.add(this.sun, this.sun.target, this.rim, this.rim.target, this.hemi, this.key, this.key.target, this.mist);
    this.scene.add(this.titanFill, this.titanFill.target, this.kaijuFill, this.kaijuFill.target, this.kaijuBounce, this.kaijuBounce.target, this.back, this.back.target);

    // Sky dome (drawn behind everything, follows the camera) — also the source of the IBL.
    this.sky = makeSky(this.skyU);
    this.scene.add(this.sky);

    this.fx = buildComposer(this.renderer, this.scene, this.camera, MOBILE ? 0.5 : 1);
    this.fx.impact.halftone = 0;

    this.loader = new ScultaAssetLoader(catalog.manifest);
    this.loader.maxAnisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.vfx = new Vfx(this.scene);
    this.fxd = new VfxDirector(this.renderer, this.vfx);
    this.moves = new StationMoves(this.fxd, this.vfx);
    this.scene.add(this.cuts.group);
    this.moves.size = 0.45;
    this.grid.position.y = 0.06;
    this.grid.renderOrder = 1;
    this.grid.visible = false;
    void this.fxd.load((e) => this.note(e));
    this.squad = new Squad(this.loader, catalog, this.fxd, this.vfx, {
      // Both run in the mech's own ten-unit space, so the effects come out at its size.
      step: (_m, foot, power) => {
        this.fxd.play('foot_dust', foot.clone().setY(0.15), { scale: 0.5 + 0.7 * power });
        this.audio.stomp(0.3 * power);
      },
      cue: (m, cue, stop) => this.clipCue(m.rig, cue, stop),
      launch: (_m, at, seconds) => {
        this.fxd.play('foot_dust', at.clone().setY(0.15), { scale: 1.1 });
        this.fxd.ring(at.clone().setY(0.14), 8, 0.4, 0xffb070);
        this.audio.jet(seconds);
      },
      // The whole weight at once: dust, a jolt, and the pack blowing off its heat.
      land: (m, at) => {
        this.fxd.play('foot_dust', at.clone().setY(0.15), { scale: 1.7 });
        for (const s of [-1, 1]) this.fxd.plume(m.anchor('socket_relic_back'), new THREE.Vector3(-0.8, 0.5, s), 2, 0.6, STEAM, 0.3, 0, 1.4);
        this.audio.stomp(this.dropping ? 1 : 0.6);
        // In the lobby the station's own latch says it: no steam.
        if (this.view?.phase !== 'lobby') this.audio.vent();
        // This one speaks in the world's units, not the mech's.
        if (this.dropping) inUnit(1, () => this.touchdown(m));
        if (this.layout === 'battle') this.director.thud(this.dropping ? 0.8 : 0.45);
      },
      bolt: (_m, pos) => {
        this.stats.attachments++;
        // One small spark puff per fitted part, so loading a preset never whites the bay out.
        const now = performance.now();
        const quiet = now - this.lastBolt < 250;
        this.lastBolt = quiet ? this.lastBolt : now;
        this.fxd.sparks.emit(pos, { count: quiet ? 10 : 26, speed: 7, life: 0.6, width: 0.035 });
        if (!quiet) this.audio.bolt();
      },
    });
    this.turntable.add(this.deck);
    this.kaiju = new KaijuRig(this.loader, this.deck);
    this.kaiju.setPaint(this.kaijuPaint);
    this.kaiju.group.rotation.y = -Math.PI / 2 + STANCE;
    this.kaiju.group.position.set(10, 0, 0);
    this.kaiju.group.visible = false;
    void openLibrary();
    this.kaiju.onCue = (cue, stop) => this.clipCue(this.kaiju, cue, stop);
    this.kaiju.onStomp = (pos, power) => {
      this.groundBurst(pos, power);
      this.audio.stomp(power);
    };
    this.kaiju.onDebrisBounce = (pos, speed) => {
      this.groundBurst(pos, Math.min(1, speed * 0.12));
      this.fxd.sparks.emit(pos, { count: 14, speed: 7, dir: UP_AXIS, spread: 0.8, life: 0.5 });
      this.director.shake(Math.min(0.3, speed * 0.03));
      this.audio.impact(Math.min(0.6, speed * 0.05));
    };
    this.kaiju.onDebrisTrail = (pos, heat, radius) => {
      this.fxd.smoke.emit(pos, new THREE.Vector3(0, 0.6, 0), new THREE.Color(0x1b1a1c), { size: 0.5 * radius + 0.25, grow: 2.4, life: 1.5, alpha: 0.5, rise: 0.8, heat: 0.9 * heat });
      if (Math.random() < 0.5) this.fxd.sparks.emit(pos, { count: 2, speed: 2, life: 0.7, width: 0.04 });
    };
    this.throws = new Onslaught(this.fxd);
    this.arena = new ArenaRig(this.loader, this.glass);
    this.director.cameraObstacles = this.glass.cameraObstacles;
    this.deck.add(this.arena.group, this.scenery.turned);
    this.scene.add(this.turntable, this.shade.group, this.wet.mesh, this.trails.group, this.squad.holder, this.kaiju.group, this.wall.group, this.needles.object, ...this.beams.map((b) => b.group), this.scenery.group, this.fxd.group, this.telegraph.group, this.moves.group, this.throws.group, this.pier.group, this.grid);
    this.walkK = new Mover(this.kaiju.group, () => this.kaiju.ik);
    // Every footfall is an event: dust, a jolt through the lens, and the ground's own low note.
    this.walkK.onStep = (foot) => this.footfall(foot, 0.8);
    this.walkK.onLand = () => this.footfall(this.walkK.group.position, 0.9);
    this.director.onSwitch = (to) => this.switchFeed(to);
    this.ikGizmos = [new FootIKDebug(() => this.kaiju.ik)];
    for (const g of this.ikGizmos) this.scene.add(g.object);
    if (params.get('ik') === '1') for (const g of this.ikGizmos) g.object.visible = true;

    this.hud = new Hud(root, catalog, room, {
      pause: () => this.conn.send({ type: this.timer.paused ? 'resume_timer' : 'pause_timer' }),
      mute: () => this.toggleMute(),
      volume: (kind, v) => this.setVolume(kind, v),
      cctv: () => this.setCctv(!this.cctvOn),
      briefing: (enabled) => this.conn.send({ type: 'set_briefing', enabled }),
      lobby: (what) => (what === 'join' ? this.audio.pilotJoin() : what === 'lock' ? this.audio.seatLock() : this.audio.servo()),
    });
    this.brief = new ReconBoard(this.hud.root);
    this.map = new WarMap(this.hud.root, catalog.campaign, {
      ping: () => this.audio.radarPing(), relay: () => this.audio.relayClick(), blip: () => this.audio.voteBlip(), klaxon: () => this.audio.klaxon(),
      good: () => this.audio.stageChime(6), bad: () => this.audio.relayClick(true), launch: () => this.audio.dash(), lock: () => this.audio.targetLock(),
    });
    this.hud.setJoinUrl(joinUrl);
    this.hud.setSoundHint(true);
    this.restoreSound();
    let feed = true;
    try {
      feed = localStorage.getItem(CCTV_KEY) !== 'off';
    } catch {
      /* storage blocked: the default */
    }
    this.setCctv(feed, false);

    const unlock = () => this.audio.unlock().then(() => this.hud.setSoundHint(!this.audio.running));
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', (ev) => {
      unlock();
      if (ev.key === 'm') this.toggleMute();
      else if (ev.key === 'p') this.conn.send({ type: this.timer.paused ? 'resume_timer' : 'pause_timer' });
      else if (ev.key === 'n') this.conn.send({ type: 'force_advance' });
    });
    window.addEventListener('resize', () => this.resize());
    this.resize();
    void this.syncStage();

    (window as any).__tv = {
      bar: () => ({ life: this.hud.bar.life, shown: [...this.hud.bar.shown], log: this.hud.bar.log }),
      map: () => ({ on: this.map.on, told: this.map.told, fx: this.map.fx.stats }),
      inspect: (v: { pos: number[]; look: number[]; fov?: number } | null) => { this.director.inspect = v; },
      kaijuX: () => this.kaiju.group.position.x,
      /** The helmets on the lobby's cards. */
      rack: () => this.hud.rack.state,
      heads: () => this.hud.rack.heads.state,
      cuts: () => this.cuts.drawn,
      /** Scenery turned to glass in front of a fighter; `off` puts it all back. */
      glass: (off?: boolean) => { if (off !== undefined) this.glass.off = off; return this.glass.state; },
      /** Its attacks: what is planned, the pose and its stage, what glows, what is in the air and on the ground. */
      onslaught: () => ({ plan: this.plan(), pose: this.kaiju.attack?.pose ?? null, stage: this.kaiju.attack?.stage ?? 'idle', next: this.kaiju.attack?.next?.pose ?? null, glow: +Math.max(...this.kaiju.hot.light.value).toFixed(2), flying: this.throws.flying.map((x) => ({ form: x.form, u: +x.u.toFixed(2) })), fired: { ...this.throws.fired }, ...this.pier.state, loom: +this.director.loomK.toFixed(2), x: +this.kaiju.group.position.x.toFixed(3), home: +this.walkK.home.toFixed(3) }),
      cut: () => this.hud.cut,
      brief: (slide: number | null) => this.hud.briefing(slide),
      helmet: (station: string, on: boolean) => this.hud.rack.hover(station, on),
      /** The moves between turns, the drop and the Core, for the checks. */
      field: () => ({ az: +(this.az * 57.2958).toFixed(2), swinging: !!this.swing, lag: +(this.lag * 57.2958).toFixed(2), scrambling: this.scrambling, dropping: this.dropping, moved: this.moved, trails: this.trails.drawn, order: this.squad.order, formation: this.squad.formation, cue: this.director.cue, core: this.kaiju.core && { open: this.kaiju.core.open, light: this.kaiju.core.light.intensity }, split: this.kaiju.split, closest: this.closest }),
      /** The old television, and what ties the squad to the floor. */
      floor: () => ({ crt: this.fx.cctv.crt, shades: this.shade.shown, wet: this.wet.mesh.visible, mirrored: this.wet.drawn }),
      /** Metres of air between each mech and the skin of the creature right now. */
      air: () => { this.hull.set(this.kaiju.livePoints(), this.markK.set(this.walkK.home, 0, 0)); return this.squad.mechs.map((m) => ({ pilot: m.pilot, down: m.down, away: m.walk.away, girth: +m.girth.toFixed(3), air: +this.hull.gap(m.pos, m.h, m.girth).toFixed(2) })); },
      /** For finding out what draws something: the scene itself, and its clock. */
      scene: () => this.scene,
      passes: () => this.fx.composer.passes,
      clock: (k: number) => { this.time.setBase(k); this.time.snap(); },
      /** Only this mech in the picture. */
      solo: (station: string) => { for (const m of this.squad.mechs) m.rig.group.visible = m.power.group.visible = m.station === station; },
      /** One jump for the camera, away from a mech's mark and (`back`) home again. `hang` ends it in the air. Mech heights. */
      jump: (station: string, to: { dx?: number; dz?: number; hop?: number; up?: number; seconds?: number; back?: boolean }, clock = 1) => {
        const m = this.squad.on(station);
        if (!m) return null;
        this.time.setBase(clock);
        const h = m.h;
        if (to.back) this.sendHome(m);
        else m.go(m.home.x + (to.dx ?? 0) * h, m.home.z + (to.dz ?? 0) * h, to.seconds ?? 0.82, { hop: (to.hop ?? 0.55) * h, y: (to.up ?? 0) * h });
        return { ...m.home, h };
      },
      titanX: () => this.squad.centre().x,
      /** Which mech the `titan` calls below mean. */
      focus: (pilot: number) => { this.focus = pilot; return !!this.squad.of(pilot); },
      squad: () => ({ s: this.squad.s, seat: this.seat, lit: this.telegraph.lit, mechs: this.squad.mechs.map((m) => ({ pilot: m.pilot, name: m.name, station: m.station, coat: m.liv.id, down: m.down, ready: m.rig.ready, pos: m.pos.toArray(), h: m.h, aiming: !!m.aim, away: m.walk.away, levels: m.power.levels, kit: m.rig.kit?.pieces.length ?? 0 })) }),
      orbit: (deg: number | null) => { this.director.orbitLock = deg; return this.director.orbit; },
      framing: () => this.framing(),
      sockets: (who: 'titan' | 'kaiju' = 'titan') => ({ names: this.rigOf(who).socketNames(), ...this.rigOf(who).socketOffsets() }),
      nudge: (name: string, off: SocketOffset, who: 'titan' | 'kaiju' = 'titan') => this.rigOf(who).nudgeSocket(name, off),
      mounts: (who: 'titan' | 'kaiju' = 'titan') => this.rigOf(who).mounts(),
      outline: () => { const p = this.kaiju.outline(-Math.PI / 2 + STANCE), b = new THREE.Box3().setFromPoints(p); return { n: p.length, min: b.min.toArray(), max: b.max.toArray() }; },
      heights: () => ({ kaiju: this.kaiju.height }),
      /** Is this one of the two black-and-white frames of an impact? */
      ink: () => this.fx.impact.frame === 1 || this.fx.impact.frame === 2,
      /** Glowing things close to the lens right now, for the whiteout check. */
      near: () => {
        const out: string[] = [], p = new THREE.Vector3();
        this.scene.traverseVisible((o) => {
          const m = o as THREE.Mesh, mat = m.material as THREE.Material | undefined;
          if (!mat || Array.isArray(mat) || mat.blending !== THREE.AdditiveBlending) return;
          m.geometry?.computeBoundingSphere?.();
          const r = (m.geometry?.boundingSphere?.radius ?? 1) * m.getWorldScale(p).x, d = m.getWorldPosition(p).distanceTo(this.camera.position);
          if (r / d > 0.25) out.push(`${m.type}/${mat.type}#${mat.id} r${r.toFixed(1)} d${d.toFixed(1)} o${m.renderOrder}${(mat as THREE.ShaderMaterial).uniforms?.uCore ? ` shock core ${(mat as THREE.ShaderMaterial).uniforms.uCore.value} #${(mat as THREE.ShaderMaterial).uniforms.uC.value.getHexString()} at ${p.toArray().map((x) => x.toFixed(1))}` : ''}`);
        });
        this.scene.traverseVisible((o) => { const l = o as THREE.PointLight; if (l.isPointLight && l.intensity > 1) out.push(`light ${l.intensity.toFixed(0)} d${l.getWorldPosition(p).distanceTo(this.camera.position).toFixed(1)}`); });
        return out.join('; ');
      },
      feet: () => {
        const of = (ik: FootIKSolver | null) => ik ? { sole: ik.soleOffsets, height: ik.soleHeights(), weight: ik.legs.map((l) => +l.weight.toFixed(2)), slide: ik.legs.map((l) => +l.slide.toFixed(4)), knees: ik.legs.map((l) => l.kneeOk), stepping: ik.legs.map((l) => !!l.step || l.paw > 0), planted: ik.legs.map((l) => l.planted), lift: ik.legs.map((l) => +l.lift.toFixed(2)), on: +ik.enabled.toFixed(2), locks: ik.locks, at: ik.legs.map((l) => l.foot.getWorldPosition(new THREE.Vector3()).toArray()), knee: ik.legs.map((l) => l.dbg.knee.clone().sub(l.dbg.hip).angleTo(l.dbg.ankle.clone().sub(l.dbg.knee)) * 57.2958) } : null;
        // `x`: where the body stands; `walking`: it is taking steps to get somewhere else.
        const on = (ik: FootIKSolver | null, m: Mover) => { const f = of(ik); return f && { ...f, x: m.x, home: m.home, walking: m.stepping, loose: m.loose || m.airborne || m.skidding, crouching: m.flight.squat > 0 }; };
        const m = this.focused;
        return { titan: m && this.squad.big(() => on(m.rig.ik, m.walk)), mechs: this.squad.mechs.map((x) => this.squad.big(() => on(x.rig.ik, x.walk))), kaiju: on(this.kaiju.ik, this.walkK) };
      },
      voice: () => ({ speaking: this.voice.speaking, log: this.voice.log, last: this.audio.voiceDev?.last ?? null, duck: this.audio.musicDev?.voiceLevel ?? null }),
      music: () => { const a = this.audio.musicDev; return a?.info ? a.info() : null; },
      heard: () => this.audio.heard,
      look: () => ({ amount: this.fx.impact.bulletTimeAmount, scene: this.musicKey.split('|')[0] }),
      facing: () => this.kaiju.facing(),
      signed: () => this.signed,
      /** Every cut-in, face strip and outcome stamp so far, and how long each climax took (ms). */
      told: () => ({ log: this.told, climaxMs: this.climaxMs }),
      glow: () => ({ blades: this.squad.mechs.flatMap((m) => m.blades.map((b) => b.lit)), barrier: +this.wall.showing.toFixed(3), sim: this.grid.visible, holo: this.kaijuPaint.uHolo.value, fired: { ...this.moves.fired } }),
      swoop: () => ({ on: this.director.home === 'victory', t: +this.director.swoop.toFixed(2), pos: this.camera.position.toArray(), squad: this.squad.centre().toArray() }),
      beams: () => this.shots.filter((x) => x.beam.firing).map(({ mech, beam }) => { const e = beam.ends()!; return { pilot: mech.pilot, from: e.from.distanceTo(mech.chest) / mech.h, to: e.to.distanceTo(this.kaiju.corePos()) }; }),
      clips: () => ({ kaiju: this.kaiju.clips?.playing() ?? [], mechs: this.squad.mechs.map((m) => m.rig.clips?.playing() ?? []), morphs: { ...this.kaiju.morphs() } }),
      radio: () => ({ speaking: this.radio.speaking, log: this.radio.log, skipped: this.radio.skipped }),
      say: (id: string) => this.voice.say(id),
      posture: () => ({ titan: this.focused?.rig.posture(), mechs: this.squad.mechs.map((m) => m.rig.posture()), kaiju: this.kaiju.posture() }),
      heroView: () => this.director.heroView(this.camera),
      camera: () => ({ pos: this.camera.position.toArray(), torso: [this.kaiju.group.position.x, this.kaiju.height * 0.55, this.kaiju.group.position.z], radius: this.kaiju.height * 0.45, shot: this.director.inShot, showing: this.director.showing, dodged: this.director.dodged }),
      ikDebug: (on?: boolean) => { const v = on ?? !this.ikGizmos[0].object.visible; for (const g of this.ikGizmos) g.object.visible = v; return v; },
      partPos: (i: number) => this.kaiju.partPos(i).toArray(),
      gl: () => ({ ...this.renderer.info.memory, programs: this.renderer.info.programs?.length ?? 0 }),
      view: () => this.view,
      stats: () => ({
        ...this.stats, deploying: this.deploying, orbit: +this.director.orbit.toFixed(2), holding: !!this.timer.holding, phase: this.view?.phase, serverPhase: this.serverPhase, fps: Math.round(this.fps), ratio: +this.renderer.getPixelRatio().toFixed(2), timeScale: this.time.scale, world: this.worldScale, feed: this.feedId, cctv: this.cctvOn, blade: +Math.max(0, ...this.squad.mechs.flatMap((m) => m.blades.map((b) => b.extend))).toFixed(2), standing: this.squad.standing.length, lit: this.telegraph.lit, queue: this.queue.length, busy: this.pumping, staged: this.cards.length, vfx: this.fxd.state, locks: this.locks.size, titanX: +this.squad.centre().x.toFixed(2), kaijuX: +this.kaiju.group.position.x.toFixed(2), ready: !this.squad.mechs.length || this.squad.ready,
        kaiju: this.kaiju.id, arena: this.arena.asset, layout: this.layout, loads: this.loads, muted: this.audio.muted,
        camera: this.camera.position.toArray().map((x) => +x.toFixed(2)), fov: +this.camera.fov.toFixed(1),
        bloom: { strength: this.fx.bloom.strength, threshold: this.fx.bloom.threshold, radius: this.fx.bloom.radius },
      }),
      errors: () => this.errors,
    };
    if (DEMO) this.conn = new Sandbox(this, catalog, root);
    else {
      this.conn = new Conn<TvStateView>({
        room,
        role: 'tv',
        onUpdate: (f) => this.onFrame(f),
        onError: (m) => console.warn(`[server] ${m}`),
        onHover: (h) => this.onHover(h.pilot_id, h.bucket_id),
        onAnimation: (model) => void refreshClip(model),
      });
    }
    // One bad frame must never stop the picture: the loop re-arms only after the callback returns.
    this.renderer.setAnimationLoop(() => {
      try {
        this.frame();
      } catch (e) {
        this.note(e);
      }
    });
    window.addEventListener('unhandledrejection', (ev) => this.note(ev.reason));
    canvas.addEventListener('webglcontextlost', (ev) => {
      // The GPU dropped us (driver reset, memory pressure). Rejoining mid-wave is supported, so reload.
      ev.preventDefault();
      this.hud.setLoading('GPU CONTEXT LOST — RELOADING…');
      setTimeout(() => location.reload(), 1500);
    });
  }

  // ------------------------------------------------------------------ plumbing

  private fail(e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    this.errors.push(msg);
    console.error(e);
    const box = document.createElement('div');
    box.className = 'fatal';
    box.innerHTML = `<h2>Asset pipeline error</h2><pre></pre><p>Run <code>npm run build:assets</code> and <code>npm run verify:assets</code> in <code>web/</code>.</p>`;
    box.querySelector('pre')!.textContent = msg;
    this.root.appendChild(box);
  }

  private focus = 0;
  /** The mech the single-body checks and the socket tool look at. */
  /** Where the mech being inspected stands, and how tall it is. */
  focusAt() {
    const m = this.focused;
    return { x: m?.pos.x ?? 0, z: m?.pos.z ?? 0, h: m?.h ?? 1 };
  }
  private get focused(): Mech | undefined {
    return this.squad.of(this.focus) ?? this.squad.mechs[0];
  }
  private rigOf(who: 'titan' | 'kaiju') {
    return who === 'kaiju' ? this.kaiju : this.focused!.rig;
  }

  private markS = new THREE.Vector3();
  private markK = new THREE.Vector3();
  private stagePoints(): StagePoints {
    // The line's marks, not where a mech has flown to, so an assault never drags the home shot along.
    const homes = this.squad.mechs.map((m) => m.home);
    const n = Math.max(1, homes.length);
    this.markS.set(homes.reduce((a, h) => a + h.x, 0) / n, 0, homes.reduce((a, h) => a + h.z, 0) / n);
    return {
      squad: this.markS, mechs: this.squad.mechs.map((m) => m.pos), mech: BODY * this.squad.s, half: Math.max(0, ...homes.map((h) => Math.abs(h.z - this.markS.z))),
      kaiju: this.kaiju.group.position, kaijuHome: this.markK.set(this.walkK.home, 0, 0), kaijuHeight: this.kaiju.height, kaijuRoom: this.kaiju.leaning ? 0.68 : 0.45,
    };
  }

  /** Lay out the raid for the Kaiju on stage: lens, squad and creature on one line, centred on the clear floor. */
  private layField() {
    if (this.layout !== 'battle' || !this.kaiju.id || this.director.home === 'victory') return;
    const q = (this.seat = this.director.seat = raidSeat(this.kaiju.height, this.kaiju.width, this.kaiju.reach, this.camera.aspect, this.kaiju.outline(-Math.PI / 2 + STANCE)));
    const x = q.gap / 2;
    this.walkK.place(x);
    this.turntable.position.x = x;
    this.deck.position.x = -x;
    this.kaiju.ik?.reset();
    this.hullAt = -1;
    this.vfx.gain = THREE.MathUtils.clamp(q.dk / 30, 0.4, 1) ** 2;
    this.vfx.reach = Math.max(3, this.kaiju.height * 0.4);
    this.squad.facing = Math.PI / 2;
    this.squad.setSize(q.mech / BODY);
    this.squad.form(x - q.gap, q.half, x - q.dk);
    for (const m of this.squad.mechs) {
      m.rig.setGuard(1);
      m.rig.proud = false;
    }
    this.stats.duelGap = +q.gap.toFixed(1);
  }
  /** The bay: the whole squad in a row, chests to the room. */
  private layBay() {
    this.squad.facing = 0;
    this.squad.setSize(BAY_SIZE);
    const n = this.squad.mechs.length, gap = THREE.MathUtils.clamp(9 / Math.max(1, n - 1), 1.9, 2.8);
    this.squad.close(0, gap, 'x');
    this.director.row = ((n - 1) / 2) * gap;
    for (const m of this.squad.mechs) {
      m.rig.setGuard(0);
      m.rig.proud = false;
      if (m.up) m.calm();
    }
  }

  /** Something heavy met the ground: a skirt of spray or dust, and the whole street feels it. */
  private footfall(pos: THREE.Vector3, power: number) {
    this.groundBurst(pos, power);
    this.audio.stomp(power);
  }
  private groundBurst(pos: THREE.Vector3, power: number) {
    this.fxd.play('foot_dust', pos.clone().setY(0.15), { scale: 0.5 + 0.7 * power });
    if (this.layout !== 'battle') return;
    this.director.thud(0.35 + 0.65 * power);
    this.scenery.thud(power);
  }

  /** Screen-space silhouettes of both fighters (fractions of the frame), for the framing checks. */
  private framing() {
    const v = new THREE.Vector3();
    const box = (root: THREE.Object3D) => {
      const b = { x0: 1, x1: 0, y0: 1, y1: 0, n: 0 };
      root.updateWorldMatrix(true, true);
      root.traverseVisible((o) => {
        const m = o as THREE.Mesh;
        const pos = m.isMesh ? (m.geometry.getAttribute('position') as THREE.BufferAttribute | undefined) : undefined;
        if (!pos || (m.material as THREE.Material).transparent) return;
        const step = Math.max(1, Math.floor(pos.count / 1500));
        for (let i = 0; i < pos.count; i += step) {
          m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld).project(this.camera);
          if (v.z > 1) continue;
          const x = v.x * 0.5 + 0.5, y = -v.y * 0.5 + 0.5;
          b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y); b.n++;
        }
      });
      return b;
    };
    return { orbit: this.director.orbit, fov: this.camera.fov, tilt: Math.asin(this.camera.getWorldDirection(v).y) * 57.2958, cam: this.camera.position.toArray(), mechs: this.squad.mechs.map((m) => ({ pilot: m.pilot, ...box(m.rig.group) })), kaiju: box(this.kaiju.group) };
  }

  /** Record a non-fatal runtime error (shown to tests through `__tv.errors()`), at most 50. */
  private note(e: unknown) {
    const msg = e instanceof Error ? `${e.message}` : String(e);
    if (this.errors.length < 50 && this.errors[this.errors.length - 1] !== msg) {
      this.errors.push(msg);
      console.error(e);
    }
  }

  /** `p`, or a rejection after `LOAD_TIMEOUT_MS`: a load that never settles must not jam the queue. */
  private within<T>(p: Promise<T>, what: string, ms = LOAD_TIMEOUT_MS): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timed out loading ${what}`)), ms * (((window as any).__slow as number) || 1));
      p.then(resolve, reject).finally(() => clearTimeout(t));
    });
  }

  /**
   * Upload every texture in the scene and compile every shader program now, a few milliseconds per
   * frame, so the first frames of a wave do not hitch. Uploading also frees the decoded bitmaps.
   */
  private async warm(progress: (k: number) => void) {
    const texs = new Set<THREE.Texture>();
    this.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      for (const mat of Array.isArray(m) ? m : m ? [m] : []) {
        for (const v of Object.values(mat)) if (v && (v as THREE.Texture).isTexture && (v as THREE.Texture).image) texs.add(v as THREE.Texture);
      }
    });
    const props = this.renderer.properties;
    const todo = [...texs].filter((t) => !(t as any).isRenderTargetTexture && !(props.get(t) as any).__webglTexture);
    let slice = performance.now();
    for (let i = 0; i < todo.length; i++) {
      this.renderer.initTexture(todo[i]);
      if (performance.now() - slice > 6) {
        progress((i + 1) / (todo.length + 1));
        await nextFrame();
        slice = performance.now();
      }
    }
    this.throws.prime(true);
    this.pier.prime(true);
    const built = this.renderer.compileAsync(this.scene, this.camera);
    this.throws.prime(false);
    this.pier.prime(false);
    await this.within(built, 'shaders', MOBILE ? 12_000 : LOAD_TIMEOUT_MS);
    progress(1);
    this.stats.warmed += todo.length;
  }

  private splashHead(wave: number, v: TvStateView | null = this.next ?? this.view) {
    const w = this.catalog.waves[wave];
    if (this.serverSim) return { kicker: 'TRAINING SIM //', name: 'COMBAT SIMULATOR', tag: `SAFE MODE — NO ${HEART} AT RISK` };
    const d = v?.war?.deployment;
    if (v && d) {
      const strain = d.strain && this.catalog.campaign.strains.find((x) => x.id === d.strain);
      return { kicker: `${stageLabel(v)} // ${d.place}`, name: String(w?.name ?? 'KAIJU').toUpperCase(), tag: strain ? `${strain.name} STRAIN — ${strain.text}` : String(w?.tag ?? '').toUpperCase() };
    }
    return { kicker: `WAVE ${wave + 1}/${this.catalog.waves.length} //`, name: String(w?.name ?? 'KAIJU').toUpperCase(), tag: String(w?.tag ?? '').toUpperCase() };
  }

  /**
   * Wave deployment: cover the stage with the splash, load + build + upload + compile the wave
   * behind it (at least `SPLASH_MS`), reveal, then tell the server it may start the turn clock.
   */
  private async deployWave(e: GameEvent) {
    const t0 = performance.now();
    const head = this.splashHead(e.wave);
    this.deploying = true;
    this.tube(true);
    this.hud.splash(head, 0.04);
    await nextFrame();
    try {
      const k = this.waveViews.get(e.wave);
      if (k) await this.within(this.ensureWave(k), 'the wave models');
      this.hud.splash(head, 0.45);
      this.handle(e);
      await this.within(this.syncStage(), 'the arena');
      this.hud.splash(head, 0.6);
      // Two frames so the rigs pose and every mesh is in the scene graph before compiling.
      await nextFrame();
      await nextFrame();
      // A cold start may still be building the squad.
      for (let i = 0; i < 80 && this.squad.mechs.length && !this.squad.ready; i++) await wait(100);
      await nextFrame();
      this.square();
      this.lineUp(this.next ?? this.view);
      this.layField();
      await this.warm((p) => this.hud.splash(head, 0.6 + 0.4 * p));
    } catch (err) {
      this.note(err);
    }
    const left = SPLASH_MS - (performance.now() - t0);
    if (left > 0) await wait(left);
    this.stats.deployMs = Math.round(performance.now() - t0);
    // The curtain lifts only once the new arena, Kaiju and combat HUD have been drawn under it twice.
    this.applyPhase();
    const live = (p: string | undefined) => p === 'recon_hold' || p === 'battle_intro';
    const drop = live((this.next ?? this.view)?.phase) && this.squad.mechs.length > 0;
    if (drop) {
      this.dropping = this.aloft = true;
      this.squad.holder.visible = false;
      this.director.cut('heli', ALOFT_S, undefined, 9);
    }
    await nextFrame();
    await nextFrame();
    this.hud.splash(null);
    this.deploying = false;
    if (drop) {
      this.fx.cctv.warmUp();
      this.brief.show(true);
      setTimeout(() => this.aloft && (this.kaiju.playRoar(), this.audio.roar(1)), 1100);
    } else {
      this.tube(false);
      this.audio.roar(1);
      this.kaiju.playRoar();
    }
    this.reportReady(e.wave);
    if (!drop) await wait(600);
  }

  /** On the helicopter: the squad is in the bay, nobody is on the ground, and nothing is timed. */
  private aloft = false;
  private rotorAt = 0;
  private brief!: ReconBoard;
  /** Back on the ground without a drop: the run was called off, or this display came late. */
  private groundThem() {
    this.aloft = this.dropping = false;
    this.brief.show(false);
    this.director.release();
    this.tube(false);
    this.squad.holder.visible = true;
  }

  // ------------------------------------------------------------------ the drop

  /**
   * Everybody is go: the order flashes, the sirens run, and the squad falls past the helicopter onto its
   * marks one after another, with the lens dropping in behind them. All on this display's own clock.
   */
  private async dropIn() {
    const t0 = performance.now();
    const at = (ms: number) => wait(Math.max(0, ms - (performance.now() - t0)));
    const line = this.squad.order.map((p) => this.squad.of(p)).filter((m): m is Mech => !!m);
    try {
      this.aloft = false;
      this.brief.go();
      this.audio.klaxon();
      this.audio.unleash();
      this.kaiju.lookUp(1);
      // Its weight on the ground, so that from up here it stands in the place and not over it.
      const stand = (k: number) => {
        for (const leg of this.kaiju.ik?.legs ?? []) {
          const f = leg.contact.clone().setY(0.12);
          this.fxd.play('foot_dust', f, { scale: 0.9 * k });
          this.fxd.ring(f, 3.4 * k, 1.1, 0xa9c8d8);
        }
      };
      stand(0.8);
      await at(FLY_MS);
      this.brief.show(false);
      this.kaiju.lookUp(0);
      for (const m of line) m.rig.group.visible = m.power.group.visible = false;
      this.squad.holder.visible = true;
      this.director.cut('drop', (landsAt(line.length - 1) - FLY_MS + HOLD_MS + 100) / 1000, undefined, 16);
      this.audio.dropIn((FALL_MS + STAGGER_MS * (line.length - 1)) / 1000);
      line.forEach((m, i) => void at(landsAt(i) - FALL_MS).then(() => {
        const home = m.home;
        m.rig.group.visible = m.power.group.visible = true;
        m.rig.group.position.y = 13 * BODY;
        m.go(home.x, home.z, FALL_MS / 1000, { plunge: true });
        this.trail(m, 0.34, 0.5);
      }));
      await at(landsAt(line.length - 1) + HOLD_MS);
      this.director.cut('swoop', SWOOP_MS / 1000 + 0.1, undefined, 14);
      this.moved.drops++;
      await at(landsAt(line.length - 1) + HOLD_MS + SWOOP_MS);
    } finally {
      this.groundThem();
      for (const m of this.squad.mechs) {
        m.rig.group.visible = m.power.group.visible = true;
        if (m.up) m.rig.setDown(false);
      }
    }
  }
  /** Down on one knee and a fist, and up again. */
  private touchdown(m: Mech) {
    this.moved.landed.push(m.pilot);
    this.trailing.delete(m);
    this.trails.snuff(m.pilot);
    m.rig.setDown(true, true);
    setTimeout(() => m.up && m.rig.setDown(false), 380);
    const at = m.pos.setY(0.1);
    this.fxd.ring(at, 3.6 * m.h, 0.32, this.arena.asset.includes('harbor') ? 0xa9c8d8 : 0xb9a48c);
    this.fxd.plume(at, UP_AXIS, 11, 0.6, new THREE.Color(this.mood.dust), 0.5, 0, 2);
    this.fxd.sparks.emit(at, { count: 34, speed: 12, dir: UP_AXIS, spread: 0.9, life: 0.45, width: 0.03 });
    this.director.shake(0.42, UP_AXIS);
    this.scenery.thud(0.6);
    // Its own colour goes up behind it, and its visor winks as the head comes up.
    this.fxd.colours(at.clone().add(new THREE.Vector3(0.5 * m.h, 0, 0)), m.liv.ui, 0.42 * m.h, 10);
    setTimeout(() => m.up && this.fxd.glint(m.chest.setY(m.pos.y + 0.9 * m.h), 0.9 * m.h, m.liv.visor, 0.45), 330);
  }

  /** A new coat, on the gantry: a flash in its colour, and the visor comes up in the new light. */
  private sprayed(m: Mech) {
    const l = wears(this.view?.pilots[m.pilot]);
    this.vfx.flash(m.chest, l.ui, 22, 0.35);
    this.fxd.ring(m.pos.setY(0.1), 2.4, 0.5, l.ui);
    setTimeout(() => m.up && this.fxd.glint(m.head.setY(m.pos.y + 0.92 * m.h), 0.7 * m.h, l.visor, 0.5), 260);
  }

  // ------------------------------------------------------------------ changing places

  /** Its colour hangs in the air behind it for as long as it moves. `size` in mech heights. */
  private trail(m: Mech, size: number, life: number) {
    this.trailing.add(m);
    this.trails.start(m.pilot, m.liv.ui, size * m.h, life);
  }
  private untrail(m: Mech) {
    this.trailing.delete(m);
    this.trails.cut(m.pilot);
  }
  /** Who stands where this turn, as the engine has it. */
  private lineUp(v: TvStateView | null) {
    if (!v) return;
    this.squad.order = [...v.turn_slot_order];
    this.squad.formation = v.formation_preset;
  }
  /** The harbor back the way it was built. */
  private square() {
    this.swing = null;
    this.az = this.lag = 0;
    this.squaring = this.scrambling = false;
    this.turntable.rotation.y = 0;
    this.trails.clear();
    this.trailing.clear();
    this.kaiju.lookUp(0);
    this.throws.clear();
    this.pier.clear();
  }
  /** A point on the ground after it has turned by `a` about the Kaiju's mark. */
  private turned(x: number, z: number, a: number): Mark {
    const c = Math.cos(a), n = Math.sin(a), k = this.walkK.home;
    return { x: k + (x - k) * c + z * n, z: -(x - k) * n + z * c };
  }
  /** Where the harbor swings to next: far enough to see, never out of sight of anybody lying in it. */
  private nextAz(): number {
    const now = this.az * 57.2958, x = this.walkK.home, lens = x - this.seat.dk, wide = this.seat.half / this.seat.dm;
    let best = this.az, top = -1e9;
    for (let d = -SWING_MAX; d <= SWING_MAX; d++) {
      const step = Math.abs(d - now);
      if (step > SWING[1]) continue;
      // A shorter swing only if a full one would take somebody who is down out of the picture.
      let score = -Math.abs(step - 27) * 0.04 + Math.random() - (step < SWING[0] ? 4 + 0.2 * (SWING[0] - step) : 0);
      for (const m of this.squad.mechs) if (m.down) {
        const p = this.turned(m.home.x, m.home.z, (d - now) / 57.2958), off = Math.abs(p.z) / Math.max(0.1, (p.x - lens) * wide);
        if (p.x - lens < 1.6 * m.h) score -= 60;
        score -= 30 * Math.max(0, off - 0.86) + 150 * Math.max(0, off - 1.02);
      }
      if (score > top) (top = score), (best = d / 57.2958);
    }
    return best;
  }

  /**
   * The next turn begins: everybody still standing breaks for a new place round the creature, each the way
   * its machine moves, and the creature heaves itself round after them. Then the world slows down.
   */
  private async scramble() {
    const next = this.next, q = this.seat;
    if (!next || this.layout !== 'battle' || !this.kaiju.group.visible || !this.squad.ready) return;
    const slow = this.catalog.balance.cinematics.base_time_scale;
    this.scrambling = true;
    try {
      this.time.setBase(1);
      this.time.snap();
      this.director.release();
      this.lineUp(next);
      const to = isSim(next) ? this.az : this.nextAz(), D = to - this.az, x = this.walkK.home;
      const marks = this.squad.spots(x - q.gap, q.half, x - q.dk, (m) => this.turned(m.x, m.z, D));
      if (D) {
        this.swing = { from: this.az, to, t: 0 };
        this.squaring = true;
        this.moved.swings.push(Math.round(D * 57.2958));
      }
      const up = this.squad.standing, gap = Math.min(0.09, 0.36 / Math.max(1, up.length - 1));
      this.audio.dash();
      up.forEach((m, i) => {
        const mark = marks.get(m)!;
        m.home = mark;
        void this.beat(i * gap * 1000).then(() => this.dash(m, mark, to, SCRAMBLE_S - i * gap - 0.05, i));
      });
      await this.beat(SCRAMBLE_S * 1000);
      for (let i = 0; i < 24 && (this.swing || this.squad.mechs.some((m) => m.walk.moving) || this.kaiju.ik?.stepping); i++) await this.beat(20);
      for (const m of up) this.untrail(m);
      this.moved.scrambles++;
    } finally {
      this.scrambling = false;
      this.time.setBase(this.view?.phase === 'combat_turn' ? slow : 1);
    }
  }
  /** One mech along its arc about the creature, over ground that is itself turning. */
  private dash(m: Mech, mark: Mark, az: number, seconds: number, i: number) {
    const k = this.walkK.home, s = this.squad.s, h = m.h, st = m.station;
    const a = this.turned(m.pos.x, m.pos.z, -this.az), b = this.turned(mark.x, mark.z, -az);
    const ra = Math.hypot(a.x - k, a.z), rb = Math.hypot(b.x - k, b.z);
    const ta = Math.atan2(a.z, k - a.x), tb = Math.atan2(b.z, k - b.x);
    // Every other one passes behind, so nobody runs through anybody.
    const out = (st === 'thrusters' ? 0.2 : i % 2 ? 1 : -0.35) * h;
    const path = (e: number, to: THREE.Vector3) => {
      const t = THREE.MathUtils.lerp(ta, tb, e), r = THREE.MathUtils.lerp(ra, rb, e) + out * Math.sin(Math.PI * e);
      const p = this.turned(k - Math.cos(t) * r, Math.sin(t) * r, this.az);
      return to.set(p.x / s, 0, p.z / s);
    };
    this.trail(m, 0.2, 1);
    const feet = () => m.pos.setY(0.08), later = (f: number, go: () => void) => void this.beat(f * seconds * 1000).then(() => m.walk.moving && go());
    if (st === 'thrusters') m.go(mark.x, mark.z, seconds, { path, hop: 1.55 * h, ease: 'both' });
    else if (st === 'artillery') {
      m.go(mark.x, mark.z, seconds, { path, hop: 0.7 * h, ease: 'both' });
      this.fxd.plume(feet(), UP_AXIS, 5, 0.35, new THREE.Color(this.mood.dust), 0.5, 0, 1.6);
    } else if (st === 'reactor') {
      m.go(mark.x, mark.z, seconds, { path, hop: 0.3 * h, ease: 'both' });
      for (const f of [0.2, 0.45, 0.7]) later(f, () => this.fxd.ring(feet(), 1.5 * h, 0.4, 0xffdc8a));
    } else {
      const blade = st === 'blade_arm', bridge = st === 'bridge';
      m.go(mark.x, mark.z, seconds, { path, skid: true, bank: blade ? 1.35 : bridge ? 0.8 : 1, ease: blade ? 'out' : 'both' });
      for (const f of [0.15, 0.3, 0.45, 0.6, 0.75]) later(f, () => bridge
        ? this.fxd.ring(feet(), 0.8 * h, 0.35, 0x4fe3ff)
        : this.fxd.sparks.emit(feet(), { count: 9, speed: 5, dir: UP_AXIS, spread: 0.8, life: 0.45, width: 0.022 }));
    }
    if (i && i < 4) this.audio.jet(seconds);
  }
  /** The ground this frame, and everything standing on it. */
  private turnField(dt: number) {
    const w = this.swing, was = this.az, off = this.lag;
    if (w) {
      w.t = Math.min(1, w.t + dt / SCRAMBLE_S);
      const D = w.to - w.from;
      this.az = w.from + D * smoother(w.t);
      // It rides round with the ground, digs in, and brings its weight about.
      this.lag = this.az - w.from - D * smoother(THREE.MathUtils.clamp((w.t - 0.1) / 0.9, 0, 1));
      if (w.t >= 1) {
        this.az = w.to;
        this.lag = 0;
        this.swing = null;
      }
      const dA = this.az - was;
      this.turntable.rotation.y = this.az;
      this.sky.rotation.y += 0.4 * dA;
      this.needles.strafe(-dA * this.seat.dk * 0.8);
      const mark = this.markK.set(this.walkK.home, 0, 0);
      for (const m of this.squad.mechs) m.carry(dA, mark);
      this.kaiju.ik?.turn(this.lag - off - dA);
    }
    if (this.squaring && !this.kaiju.stepSquare(dt) && !this.swing) this.squaring = false;
  }

  /** Nobody ends up inside the creature: whoever is off its mark is kept out of the skin as it is posed right now. */
  private keepOut(now: number) {
    const out = this.squad.mechs.filter((m) => m.walk.away && !this.scrambling);
    if (!out.length && !this.inClimax) return;
    if (now - this.hullAt > 90) this.sense();
    for (const m of out) {
      const p = m.pos, to = this.hull.clear(p, m.h, m.girth, _hold);
      if (to.distanceToSquared(p) > 1e-6) {
        const g = m.rig.group.position, s = this.squad.s;
        g.x = to.x / s;
        g.z = to.z / s;
      }
      const air = this.hull.gap(m.pos, m.h, m.girth);
      if (air < this.closest.air) this.closest = { air: +air.toFixed(2), who: m.station ?? '' };
    }
  }
  private sense() {
    this.hullAt = performance.now();
    this.hull.set(this.kaiju.livePoints(260), this.markK.set(this.walkK.home, 0, 0));
  }
  /** The near face of something on the creature, seen from `from`: what a blow lands on. */
  private skin(p: THREE.Vector3, from: THREE.Vector3, size = 0.6): THREE.Vector3 {
    if (!this.hull.ready) this.sense();
    const n = from.clone().sub(p).setY(0);
    // Never from behind it.
    n.x = Math.min(n.x, -0.35 * Math.abs(n.z) - 0.01);
    return this.hull.face(p, n.normalize(), size);
  }

  // ------------------------------------------------------------------ the Core

  /** The last plate is off: straight in at its chest, and what it was hiding blows its way out. */
  private async coreReveal() {
    const k = this.view?.kaiju;
    if (!k || this.kaiju.core?.open) return;
    k.core_exposed = true;
    this.moved.reveals++;
    this.time.setBase(0.9);
    this.time.snap();
    this.director.cut('core', REVEAL_MS / 1000, this.kaiju.corePos(), 13);
    this.kaiju.playRoar();
    await this.beat(330);
    this.eject();
    this.told.push({ kind: 'outcome', who: [], text: 'CORE EXPOSED', at: performance.now() });
    this.stats.stamps++;
    this.hud.cut.outcome('CORE EXPOSED', 'SHATTER TO EXECUTE!', 'bad', REVEAL_MS - 430);
    this.voice.say('core_exposed');
    await this.beat(REVEAL_MS - 330 - 220);
  }
  private eject() {
    const at = this.kaiju.burstCore();
    if (!at) return;
    const out = new THREE.Vector3(-0.9, 0.35, 0.25).normalize(), size = this.kaiju.height / 10;
    this.freeze(110);
    this.impactFrame(at, DANGER, 0.75, new THREE.Vector3(-1, 0.2, 0));
    this.fxd.play('part_break', at, { dir: out, scale: 0.8 });
    this.fxd.ring(at, 6 * size, 0.7, DANGER);
    for (const s of [-1, 1]) this.fxd.plume(at, new THREE.Vector3(-0.5, 0.4, s), 5, 0.7 * size, STEAM, 0.4, 0, 1.8);
    this.vfx.flash(at, DANGER, 26, 0.6);
    this.audio.coreOpen();
    this.audio.creature('core');
    this.director.shake(0.8, new THREE.Vector3(-1, 0.2, 0));
  }

  private reportReady(wave: number) {
    this.readyWave = wave;
    this.stats.waveReady++;
    this.conn.send({ type: 'wave_ready', wave });
  }

  /** Track an asset load for the loading pill; asset failures are fatal by design (no stand-ins). */
  private track<T>(p: Promise<T>): Promise<T | undefined> {
    this.loads++;
    return p
      .catch((e) => {
        this.fail(e);
        return undefined;
      })
      .finally(() => this.loads--);
  }

  private toggleMute() {
    this.audio.unlock();
    this.audio.setMuted(!this.audio.muted);
    this.sound.muted = this.audio.muted;
    this.hud.setMuted(this.audio.muted);
    this.saveSound();
  }

  // ------------------------------------------------------------------ surveillance feed

  private cctvOn = true;
  private feedId = '';
  private setCctv(on: boolean, keep = true) {
    this.cctvOn = on;
    this.fx.cctv.wanted = on;
    this.hud.setCctv(on);
    if (!keep) return;
    try {
      localStorage.setItem(CCTV_KEY, on ? 'on' : 'off');
    } catch {
      /* storage blocked: the setting lasts for this visit */
    }
  }
  /** The wave card and the pass from the air come over an old broadcast tube; the fight never does. */
  private tube(on: boolean) {
    this.fx.cctv.crt = on;
    this.hud.setCrt(on);
  }
  /** The director changed shot. Returns true when that is another camera: the feed cuts, it never flies. */
  private switchFeed(to: CameraPreset): boolean {
    const f = feedOf(to, this.arena.asset, this.grid.visible);
    if (f.id === this.feedId) return false;
    this.feedId = f.id;
    // Off the helicopter and onto the ground: the old tube is switched away, with its own tear of static.
    if (this.fx.cctv.crt && !this.deploying && to !== 'heli') this.tube(false);
    if (!this.cctvOn) return false;
    this.fx.cctv.glitch();
    if (!this.deploying && !this.falling) this.audio.camSwitch();
    return true;
  }

  // Sound settings of this TV, kept between visits.
  private sound = { muted: false, music: 0.7, sfx: 1, voice: 1 };
  private restoreSound() {
    try {
      const s = JSON.parse(localStorage.getItem(SOUND_KEY) ?? '{}');
      const level = (v: unknown, d: number) => (typeof v === 'number' && v >= 0 && v <= 1 ? v : d);
      this.sound = { muted: s.muted === true, music: level(s.music, 0.7), sfx: level(s.sfx, 1), voice: level(s.voice, 1) };
    } catch {
      /* unreadable or blocked storage: defaults */
    }
    this.audio.setMusicVolume(this.sound.music);
    this.audio.setSfxVolume(this.sound.sfx);
    this.audio.setVoiceVolume(this.sound.voice);
    if (this.sound.muted) this.audio.setMuted(true);
    this.hud.setMuted(this.sound.muted);
    this.hud.setVolumes(this.sound.music, this.sound.sfx, this.sound.voice);
  }
  private saveSound() {
    try {
      localStorage.setItem(SOUND_KEY, JSON.stringify(this.sound));
    } catch {
      /* storage blocked: the setting lasts for this visit */
    }
  }
  private setVolume(kind: VolumeKind, v: number) {
    this.sound[kind] = v;
    if (kind === 'music') this.audio.setMusicVolume(v);
    else if (kind === 'voice') this.audio.setVoiceVolume(v);
    else this.audio.setSfxVolume(v);
    this.saveSound();
  }

  /** Sandbox: pin the soundtrack and the bullet-time look to a state (null = follow the game). */
  musicPin: Partial<MixState> | null = null;
  private musicKey = '';
  /**
   * One decision drives both the soundtrack and the bullet-time look, in the same frame as the stage
   * clock, so music, colour and motion leave bullet-time together.
   */
  private driveMood(v: TvStateView | null, battle: boolean, remaining: number | null) {
    const wave = v?.wave ?? 0;
    const cannon = battle && v?.phase === 'chest_cannon';
    const hero = battle && v?.phase === 'wave_victory';
    const swell = hero && this.heroAt ? Math.max(0, 1 - (performance.now() - this.heroAt) / 6500) : 0;
    const slow = battle && ((v?.phase === 'combat_turn' && this.time.base < 0.5) || cannon);
    const counting = !this.frozenClock && remaining !== null && !cannon;
    const left = (remaining ?? Infinity) / 1000;
    let s: MixState = {
      scene: !battle ? (!this.deploying && (!v || v.phase === 'lobby' || v.phase === 'briefing') ? 'lobby' : 'hangar') : v?.phase === 'defeat' ? 'defeat' : hero ? 'victory' : !slow ? 'climax' : counting && left <= RISER_SECONDS ? 'riser' : 'bullet',
      swell: Math.round(swell * 10) / 10,
      track: (battle && !hero && RIG_TRACK[v?.kaiju?.rig ?? '']) || 'hangar',
      remaining: Math.ceil(left * 10) / 10,
      // Down to the last plates, or the frenzy of a two-danger turn.
      redline: battle && !!v && (crisis(v) || v.rampage || (v.dual_dangers && !!v.kaiju?.phase2)),
      phase2: battle && !!v?.kaiju?.phase2,
      cannon,
    };
    if (this.musicPin) s = { ...s, ...this.musicPin };
    if (s.scene !== 'riser') delete s.remaining;
    if (s.scene !== 'victory') delete s.swell;
    const key = `${s.scene}|${s.track}|${s.remaining}|${s.redline}|${s.phase2}|${s.cannon}|${s.swell}`;
    if (key !== this.musicKey) {
      if (this.musicKey.startsWith('lobby|') && s.scene !== 'lobby') this.audio.ignition();
      this.musicKey = key;
      this.audio.setMusic(s);
      // In the bay the next wave's stems are decoded ahead of its deployment.
      if (!battle && v) this.audio.preloadMusic(RIG_TRACK[this.catalog.waves[v.phase === 'lobby' || v.phase === 'briefing' ? 0 : wave + 1]?.rig] ?? 'hangar');
    }
    this.fx.impact.setBulletTime((s.scene === 'bullet' || s.scene === 'riser') && !s.cannon, s.scene === 'climax' || s.scene === 'victory' || !!s.cannon);
    this.fx.impact.redline = this.musicPin?.redline ? 1 : Math.min(1, this.redK);
  }

  /** The turn clock is not running: paused, waiting for a wave to load, teaching, or already won. */
  private get frozenClock() {
    return this.timer.paused || !!this.timer.holding || !!this.timer.teaching || !!this.timer.snap || !!this.timer.grace || !!this.timer.untimed || (this.timer.scan_ms ?? 0) > 0;
  }

  private resize() {
    const w = this.root.clientWidth || window.innerWidth;
    const h = this.root.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.fx.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.view?.phase === 'combat_turn' && !this.deploying) this.layField();
  }

  /** A mark in an authored clip: `effect` or `effect@Joint`, and how long the picture stands still. */
  private clipCue(rig: KaijuRig | Mech['rig'], cue: string | null, stop: number) {
    if (stop > 0) this.time.hitstop(Math.min(200, stop * 1000));
    const [slot, joint] = (cue ?? '').split('@');
    if (!(VFX_SLOTS as readonly string[]).includes(slot)) return;
    const at = rig.clips?.joint(joint || (slot === 'foot_dust' ? 'Hips' : 'Spine2'));
    if (!at) return;
    if (slot === 'foot_dust' && !joint) at.y = 0;
    this.fxd.play(slot as VfxSlot, at, { scale: slot === 'foot_dust' ? 1.6 : 1, seconds: 0.6 });
  }

  private setMood(id: string) {
    if (id === this.moodId) return;
    this.moodId = id;
    this.mood = MOODS[id] ?? MOODS.harbor_dusk;
    this.needles.setStyle(this.mood.weather);
    this.fxd.ground.set(this.mood.dust);
    this.kaijuPaint.uRimColor.value.set(this.mood.kaijuRim);
    this.kaijuPaint.uShadowTint.value.set(this.mood.shadow);
    for (const m of this.squad.mechs) m.paint.uShadowTint.value.set(this.mood.shadow);
    this.applyMood(0);
    // Image-based lighting from the sky plus one soft key card.
    // The storm is the picture's, not the lamp's: only a little of its violet gets onto the armour.
    const storm = this.skyU.uStorm.value;
    this.skyU.uStorm.value = storm * 0.35;
    const env = new THREE.Scene();
    env.add(this.sky.clone());
    const card = new THREE.Mesh(new THREE.PlaneGeometry(90, 90), new THREE.MeshBasicMaterial({ color: new THREE.Color(this.mood.sun).multiplyScalar(6), side: THREE.DoubleSide }));
    card.position.set(-60, 110, 80);
    card.lookAt(0, 0, 0);
    env.add(card);
    const rt = this.pmrem.fromScene(env, 0.03, 1, 500);
    this.skyU.uStorm.value = storm;
    this.scene.environment?.dispose();
    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = 0.8;
  }

  private strainRim: THREE.Color | null = null;
  /** 0..1. The night's doom; where there is none (a gauntlet, a demo), the waves stand in for it. */
  private doomLevel(): number {
    const v = this.view, asked = params.get('doom');
    if (asked !== null) return THREE.MathUtils.clamp(+asked / 6 || 0, 0, 1);
    if (!v || isSim(v)) return 0;
    if (v.war) return v.war.finale ? 1 : THREE.MathUtils.clamp(v.war.doom / v.war.doom_max, 0, 1);
    return THREE.MathUtils.clamp((v.wave_index - 1) / Math.max(1, v.total_waves - 1), 0, 1);
  }
  private applyMood(dt: number) {
    const m = this.mood;
    const k = this.stormK;
    const c = (hex: number, hex2: number | undefined) => new THREE.Color(hex).lerp(new THREE.Color(hex2 ?? hex), k);
    this.skyU.uTop.value.copy(c(m.top, m.top2));
    this.skyU.uHorizon.value.copy(c(m.horizon, m.horizon2));
    // The haze takes the storm's violet, or the far shore would stand grey against it.
    this.fog.color.copy(c(m.fog, m.horizon2 ? m.top2 : undefined)).lerp(HAZE, 0.55 * this.skyU.uStorm.value);
    this.fog.density = m.fogDensity * (1 + k * 0.15);
    this.sun.color.set(m.sun);
    this.rim.color.copy(this.skyU.uHorizon.value).lerp(new THREE.Color(0xffffff), 0.45);
    this.hemi.color.copy(this.skyU.uHorizon.value).lerp(new THREE.Color(0xffffff), 0.35);
    // Distant lightning: it lights the cloud deck, never the whole frame.
    if (this.skyU.uStorm.value > 0.5 && dt > 0 && Math.random() < dt * (0.32 + 1.1 * this.skyU.uDoom.value ** 2)) {
      this.lightning = 1;
      this.skyU.uSeed.value = Math.random();
    }
    this.skyU.uTime.value += dt;
    // Doom winds the sky up. The turn is summed, so a change of doom changes its speed and never its place.
    const doom = (this.skyU.uDoom.value += (this.doomLevel() - this.skyU.uDoom.value) * (1 - Math.exp(-dt * 0.7)));
    this.skyU.uSpin.value += dt * (0.07 + 0.25 * doom);
    this.skyU.uChurn.value += dt * (0.5 + 2.6 * doom);
    this.lightning = Math.max(0, this.lightning - dt * 3.2);
    const bolt = this.lightning * this.lightning;
    this.skyU.uFlash.value = bolt;
    // The Chest Cannon darkens the arena's ambient light by 55%.
    const amb = 1 - 0.55 * this.dim;
    // From the air the lights behind the creature would lie on the water as one white sheet, and the others as glints.
    const low = this.director.cue === 'heli' || this.director.cue === 'swoop' ? 0.1 : 1;
    // Down by the water the same sheet lies between the lens and the squad: in the drop it is turned well down, and in
    // the victory shot the light that throws their shadows is the one that counts.
    const won = this.layout === 'battle' && this.director.home === 'victory', wet = won ? 0.06 : this.director.cue === 'drop' ? 0.12 : low;
    this.sun.intensity = m.sunI * (1 + bolt * 0.5) * amb * (low < 1 ? 0.12 : won ? 1.5 : 1);
    this.rim.intensity = (this.layout === 'battle' ? (low < 1 ? 0 : 2 * (wet < 1 ? 0.25 : 1)) : 1.3) * (1 + bolt) * amb;
    this.back.intensity = this.layout === 'battle' ? 3 * wet * (1 + bolt) * amb : 0;
    this.back.color.set(m.kaijuRim).lerp(this.skyU.uHorizon.value, 0.35);
    this.hemi.intensity = m.ambient * (1 + bolt * 0.4) * amb * (won ? 0.7 : 1);
    const battle = this.layout === 'battle';
    this.key.intensity = battle && low === 1 ? 1.05 * amb : 0;
    this.kaijuFill.intensity = battle ? (low < 1 ? 2 : 1.15) * amb : 0;
    this.kaijuFill.color.set(m.sun).lerp(new THREE.Color(0xffffff), 0.5);
    this.titanFill.intensity = (battle ? 15 * low * (won ? 0.55 : 1) : 4.2) * amb;
    this.titanFill.color.set(m.titanRim).lerp(new THREE.Color(0xffffff), 0.75);
    this.kaijuBounce.intensity = battle && m.bounce ? 1.5 * amb : 0;
    if (m.bounce) this.kaijuBounce.color.set(m.bounce);
    if (this.strainRim && battle) this.back.color.lerp(this.strainRim, 0.7);
    if (this.moodId === 'harbor_alert' && battle) {
      // The floodlights swell and die, about once a second and a half.
      const swell = 0.5 + 0.5 * Math.sin(performance.now() / 240);
      this.back.intensity *= 0.6 + 1.6 * swell;
      this.kaijuBounce.intensity *= 0.5 + 1.8 * swell;
      this.hemi.color.lerp(CRIMSON, 0.2 + 0.3 * swell);
    }
    // The mist takes the horizon's hue at low saturation and a fixed mid-low luminance.
    const mist = this.mistU.uColor.value.copy(this.skyU.uHorizon.value);
    const hsl = { h: 0, s: 0, l: 0 };
    mist.getHSL(hsl);
    mist.setHSL(hsl.h, Math.min(hsl.s, 0.3), 0.5);
    mist.convertSRGBToLinear();
    mist.lerp(HAZE, 0.5 * this.skyU.uStorm.value);
    this.mistU.uGain.value = battle ? 0.5 * amb : 0;
    // A mech on its last heart burns crimson at the edges.
    for (const x of this.squad.mechs) {
      const last = this.layout === 'battle' && x.up && x.plates <= 1;
      x.paint.uRimColor.value.set(x.liv.ui).lerp(CRIMSON, last ? 0.85 : 0);
      x.paint.uRimStrength.value = last ? 1.5 : this.layout === 'battle' ? 1.5 : 0.8;
    }
  }

  /** Bring the arena, layout, camera home and lighting in line with the display phase. */
  private syncStage(): Promise<void> {
    const v = this.view;
    const bay = !v || BAY_PHASES.has(v.phase) || !v.kaiju || (v.phase === 'wave_outro' && !this.falling);
    const k = v?.kaiju;
    const arena = bay || !k ? HANGAR : k.arena_asset_id;
    const mood = bay || !k ? 'breakwater_hangar' : isSim(v) ? 'holodeck' : k.lighting;
    const strain = bay || !k ? null : k.strain;
    const key = `${bay ? 'bay' : 'battle'}|${arena}|${mood}|${strain ?? ''}`;
    // Callers that arrive mid-transition wait for the same arena load.
    if (key === this.stageKey) return this.stageLoad;
    this.stageKey = key;
    this.stageLoad = this.enterStage(key, bay, arena, mood, strain);
    return this.stageLoad;
  }

  private async enterStage(key: string, bay: boolean, arena: string, mood: string, strain: BreachStrain | null) {
    await this.track(this.arena.set(arena));
    if (this.stageKey !== key) return;
    this.layout = bay ? 'bay' : 'battle';
    // The harbor's own water lies the other way: that one is turned to put the creature on the quay's edge.
    const quay = arena.includes('harbor');
    this.arena.group.rotation.y = bay ? 0 : quay ? -TURN : TURN;
    this.arena.group.position.x = quay ? -9 : 0;
    this.skyU.uStorm.value = bay ? 0 : mood === 'holodeck' ? 0.3 : 1;
    // The strain gets into the clouds.
    const sky = strain && this.catalog.campaign.strains.find((x) => x.id === strain);
    for (const [u, base, k] of [[this.skyU.uViolet, 0x3a1f5c, 0.85], [this.skyU.uHot, 0xb8357c, 0.8], [this.skyU.uBlood, 0x7c1626, 0.7]] as const) {
      u.value.set(base);
      // At home the alarm outshines the strain, which keeps the creature itself.
      if (mood === 'harbor_alert') u.value.lerp(new THREE.Color(0xa01014), k);
      else if (sky) u.value.lerp(new THREE.Color(u === this.skyU.uHot ? sky.color : sky.sky), k);
    }
    this.strainRim = strain ? new THREE.Color(STRAIN_LOOK[strain].glow) : null;
    this.setMood(mood);
    if (this.strainRim) this.kaijuPaint.uRimColor.value.lerp(this.strainRim, 0.75);
    const paint = this.kaijuPaint, look = strain && !bay ? STRAIN_LOOK[strain] : null;
    paint.uStrainAmt.value = look?.tint ?? 0;
    paint.uStrainUp.value = look?.up ?? 0;
    if (look) paint.uStrain.value.set(look.glow);
    this.scenery.dress(bay ? '' : arena, mood === 'harbor_alert');
    this.sharp?.fresh();
    this.grid.visible = mood === 'holodeck';
    this.kaiju.setHolo(mood === 'holodeck');
    this.moves.clear();
    this.throws.clear();
    this.pier.release();
    if (this.view?.kaiju?.rig) this.audio.species = this.view.kaiju.rig as typeof this.audio.species;
    this.audio.setArena(bay ? 'hangar' : mood.startsWith('downtown') ? 'city' : mood === 'volcanic_caldera' ? 'caldera' : 'harbor');
    // Nothing torn loose, smoking or glowing follows the fighters into the next room.
    this.fxd.clear();
    this.vfx.snuff();
    this.kaiju.clearDebris();
    this.director.setHome(bay ? 'bay' : 'ots');
    if (bay) {
      this.square();
      this.rim.position.set(10, 12, -22);
      this.rim.target.position.set(0, 0, 0);
      this.lightFrom(ORIGIN, 3, 30, 9, 26);
      this.clearStaged();
      this.layBay();
    } else {
      // Low and from behind the lens's left shoulder, so the squad's backs and the Kaiju's face are both lit.
      this.lightFrom(ORIGIN, -20, 24, -12, 26);
      this.layField();
    }
    this.hud.setLayout(this.layout);
  }

  // ------------------------------------------------------------------ server frames

  onFrame(f: UpdateFrame<TvStateView>) {
    stageView(f.view);
    this.connected = f.connected;
    this.serverPhase = f.view.phase;
    this.serverSim = isSim(f.view);
    this.timer = f.timer;
    this.timerAt = performance.now();
    this.cannon = f.cannon ?? null;
    this.crew = f.crew;
    this.recon = f.recon ?? null;
    // Every thumb is down: the order goes out on this frame, not when the choreography gets to it.
    if (f.view.phase === 'chest_cannon' && this.cannon?.firing) this.bark();
    else if (f.events.some((e) => e.type === 'chest_cannon_fired')) this.bark();
    else if (f.view.phase !== 'chest_cannon' && f.view.phase !== 'turn_climax') this.barked = false;
    if (f.events.some((e) => e.type === 'run_started')) {
      // A rematch walks the same waves again: every Kaiju is built fresh.
      this.waveViews.clear();
      this.waveLoads.clear();
      this.readyWave = -1;
    }
    // Lessons freeze the clock right now, so they never queue behind choreography.
    for (const e of f.events) if (e.type === 'jit_callout') this.teach(e);
    this.hearPilots(f);
    if (!this.view) {
      this.view = structuredClone(f.view);
      this.hud.bar.settle(this.view);
      this.applyPhase();
      // A display that joins mid-run builds its fighter now rather than when the queue drains.
      if (f.view.phase !== 'lobby') this.syncSquad();
    }
    if (f.view.war && f.events.some((e) => e.type === 'wave_started')) {
      // On the map the same creature may come twice, with another strain or in another place: always built fresh.
      this.waveViews.clear();
      this.waveLoads.clear();
      this.readyWave = -1;
    }
    this.prepare(f.view);
    // A wave is starting and nothing is left to play out: drop the curtain now, on this very frame,
    // so the bay is never seen without its panels while the choreography queue spins up.
    const starting = f.events.find((e) => e.type === 'wave_started');
    if (starting && this.queue.length === 0 && !this.deploying) {
      this.tube(true);
      this.hud.splash(this.splashHead(starting.wave, f.view), 0.02);
    }
    for (const g of groupEvents(f.events.filter((e) => e.type !== 'jit_callout'))) this.queue.push({ group: { ...g, next: f.view } });
    this.queue.push({ apply: f });
    // The server still holds the clock for a wave this display already has up (lost or late ack).
    if (f.timer.holding && !this.deploying && this.readyWave === f.view.wave) this.conn.send({ type: 'wave_ready', wave: f.view.wave });
    if (!this.pumping) void this.pump();
  }

  /** A pilot is aiming a card at a bucket (or stopped). Ephemeral: never queued behind choreography. */
  onHover(pilot: number, bucket: number | null) {
    if (bucket == null) this.hovers.delete(pilot);
    else this.hovers.set(pilot, { bucket, at: performance.now() });
    this.stats.hovers++;
  }

  /** Trying on a voice, READY in the lobby, and GO on the helicopter are answered on the spot. */
  private wasReady: boolean[] = [];
  private recon: ReconView | null = null;
  private hearPilots(f: UpdateFrame<TvStateView>) {
    const { pilots, phase } = f.view, ready = phase === 'lobby' ? f.crew.ready : [];
    for (const e of f.events) {
      if (e.type === 'voice_changed') this.radio.say(pilots[e.pilot], 'lobby_ready');
      if (e.type === 'drop_ready') {
        this.audio.vent();
        this.audio.stageChime(4);
        this.radio.say(pilots[e.pilot], 'drop_ready');
      }
    }
    const fresh = this.view ? ready.findIndex((on, i) => on && !this.wasReady[i]) : -1;
    if (fresh >= 0) this.radio.say(pilots[fresh], 'lobby_ready');
    this.wasReady = [...ready];
  }
  private barkOf(m: Mech | undefined, bark: Bark) {
    if (m) this.radio.say(this.view?.pilots[m.pilot], bark);
  }

  // ------------------------------------------------------------------ teaching

  /** A just-in-time lesson: banner, spotlight and the Commander, for as long as the clock is frozen. */
  private teach(e: GameEvent) {
    const now = performance.now();
    const lesson: Lesson = { title: e.title, subtitle: e.subtitle, target: e.spotlight_target, pilot: e.pilot };
    if (e.spotlight_target === 'kaiju') lesson.rect = this.kaijuRect();
    this.hud.teach(lesson);
    this.lesson = { from: now, until: now + e.pause_ms };
    this.stats.lessons++;
    this.audio.impact(0.5);
    this.voice.lesson(e.pause_ms);
    this.voice.say(e.voice_key);
    // The Commander finishes his sentence, or fades out of it, before the lesson starts: give it the time back.
    const late = this.voice.handover;
    if (late <= 0) return;
    this.lesson.until += late;
    this.conn.send({ type: 'lesson_delay', ms: Math.min(900, late) });
  }

  private bark() {
    if (this.barked) return;
    this.barked = true;
    // Both of these already end on the order: a quick crew must not chop them short.
    if (this.voice.speaking === 'sim_step_4' || this.voice.speaking === 'squad_cannon') return;
    this.voice.say('cannon_fire');
  }

  /** How long a Commander line holds the channel (ms), clicks included. */
  voiceMs(id: string): number {
    return (this.audio.voiceSeconds(id) ?? 4) * 1000;
  }

  /** Where the Kaiju stands on screen, from its last sampled silhouette. */
  private kaijuRect() {
    const w = this.root.clientWidth, h = this.root.clientHeight;
    const v = new THREE.Vector3(), g = this.kaiju.group.position, r = this.kaiju.width / 2;
    let x0 = w, x1 = 0, y0 = h, y1 = 0;
    for (const y of [0, this.kaiju.height]) for (const z of [-r, r]) {
      v.set(g.x, y, g.z + z).project(this.camera);
      const x = (v.x * 0.5 + 0.5) * w, sy = (-v.y * 0.5 + 0.5) * h;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
    }
    if (x1 <= x0) return { x: w * 0.5, y: h * 0.2, w: w * 0.28, h: h * 0.6 };
    x0 = Math.max(0, x0); y0 = Math.max(0, y0);
    return { x: x0, y: y0, w: Math.min(w, x1) - x0, h: Math.min(h, y1) - y0 };
  }

  /**
   * The three briefing cards. The server turns the page once every pilot has said GOT IT, so all this
   * does is show the one that is up and have the Commander read it.
   */
  private driveBriefing() {
    const slide = this.serverPhase === 'briefing' ? (this.timer.slide ?? 0) : -1;
    if (slide === this.slide) return;
    const was = this.slide;
    this.slide = slide;
    this.hud.briefing(slide < 0 ? null : slide);
    if (slide < 0) {
      if (was >= 0) this.voice.hush();
      return;
    }
    this.voice.say(`briefing_${slide + 1}`);
    // Stingers land with the drawings: the card going in, the parry, the shell cracking open.
    const at = (ms: number, f: () => void) => setTimeout(() => this.slide === slide && f(), ms);
    if (slide === 0) at(2350, () => (this.audio.stageChime(6), this.audio.shield()));
    if (slide === 1) at(1550, () => this.audio.perfectBlock());
    if (slide === 2) at(1300, () => this.audio.partBreak());
  }

  private fetched = '';
  /** Start downloading whatever the newest view needs, ahead of the choreography catching up. */
  private prepare(v: TvStateView) {
    const k = v.kaiju;
    if (v.phase === 'briefing') {
      const w = this.catalog.waves[0];
      this.loader.preload([w.asset_id, ...w.parts.map((x) => x.asset_id)]);
    }
    // The squad's favourite is fetched while they are still voting.
    if (v.phase === 'war_room' && v.war) {
      const d = v.war.deployment, open = v.war.sectors.filter((x) => x.breach);
      const lead = d ? this.catalog.waves.find((w) => w.name === d.kaiju_name) : (open.sort((a, b) => b.voters.length - a.voters.length)[0]?.voters.length ?? 0) > 0 ? this.catalog.waves[open[0].breach!.kaiju] : null;
      if (lead && lead.id !== this.fetched) {
        this.fetched = lead.id;
        this.loader.preload([lead.asset_id, ...lead.parts.map((x) => x.asset_id), lead.arena?.asset_id].filter(Boolean));
      }
      return;
    }
    this.fetched = '';
    if (!k || v.phase === 'lobby') return;
    if (!this.waveViews.has(k.wave)) {
      this.waveViews.set(k.wave, structuredClone(k));
      this.loader.preload([k.asset_id, ...k.parts.map((p) => p.asset_id), k.arena_asset_id, HANGAR]);
    }
  }

  /** Build a wave's Kaiju rig (idempotent per Kaiju). */
  private ensureWave(k: KaijuView): Promise<unknown> {
    let p = this.waveLoads.get(k.id);
    if (!p) {
      p = this.track(
        this.kaiju.build(k, this.catalog.waves[k.wave]?.breakable_mesh_map ?? undefined).then(() => {
          this.kaiju.setHolo(!!this.view && isSim(this.view));
          this.stats.wavesBuilt++;
          this.layField();
          // Warm the cache for the next wave so its reveal is quick.
          this.kaiju.setStrain(k.strain);
          const next = this.view?.war ? null : this.catalog.waves[k.wave + 1];
          if (next) {
            this.loader.preload([next.asset_id, ...next.parts.map((x: any) => x.asset_id)]);
            // The arena is the biggest file of a wave: fetch it now, during this fight, or the next one starts behind the splash.
            const arena = next.arena?.asset_id;
            if (arena) void this.loader.prefetch(arena, (ARENA_PROPS[arena] ?? []).map((x) => x.model));
          }
        }),
      );
      this.waveLoads.set(k.id, p);
    }
    return p;
  }

  /** The doors have parted on the War Room: the map tells its story, and the Commander puts a word to it. */
  private openMap(e: GameEvent) {
    const v = this.next ?? this.view;
    if (!v?.war) return;
    const { report } = v.war, has = (t: string) => report.some((b) => b.type === t);
    this.stats.warRooms++;
    this.showMap(true);
    void this.map.open(v);
    const alarm = has('base_defense') ? 'base_defense' : has('emergency_apex') ? 'apex_early' : null;
    const at = this.catalog.campaign.timers.aftermath_ms, still = (f: () => void) => () => this.map.on && f();
    if (alarm) setTimeout(still(() => this.voice.say(alarm)), at);
    else if (has('surge')) setTimeout(still(() => this.voice.say('mutation_surge')), at * 0.6);
    else if (e.drop <= v.war.drops) setTimeout(still(() => this.voice.say('war_room_open')), e.drop === 1 ? 900 : at * 0.8);
  }
  private showMap(on: boolean) {
    if (on === this.map.on) return;
    this.map.show(on);
    this.hud.root.classList.toggle('mapup', on);
    if (on) this.hud.setCrt(true);
    // The wave card that follows is on the same old tube; only a way back to the bay switches it off here.
    else if (!this.deploying && !this.fx.cctv.crt) this.hud.setCrt(false);
  }

  /** The view the events now playing lead to. */
  private next: TvStateView | null = null;
  private async pump() {
    this.pumping = true;
    while (this.queue.length) {
      const item = this.queue.shift()!;
      try {
        this.next = item.group?.next ?? null;
        if (item.group) await this.play(item.group);
        if (item.apply) {
          const v = item.apply.view;
          this.applyView(v);
          // Switched on in the middle of a brief: it has the stage to build like everybody else did.
          if (v.phase === 'recon_hold' && !this.aloft && v.kaiju) await this.deployWave({ type: 'wave_started', wave: v.wave });
        }
      } catch (e) {
        this.errors.push(String(e));
        console.error(e);
      }
    }
    this.pumping = false;
  }

  private applyView(v: TvStateView) {
    const prevPhase = this.view?.phase;
    this.view = structuredClone(v);
    this.hud.bar.settle(this.view);
    if (this.aloft && v.phase !== 'recon_hold' && v.phase !== 'battle_intro') this.groundThem();
    if (prevPhase !== v.phase) this.applyPhase();
    this.syncSquad();
    // A TV that (re)joins mid-wave never sees `wave_started`: build from the live view instead.
    const combat = v.phase === 'combat_turn' || v.phase === 'turn_climax' || v.phase === 'chest_cannon' || v.phase === 'defeat';
    if (combat && v.kaiju && v.kaiju.id !== this.kaiju.id && !this.waveLoads.has(v.kaiju.id)) {
      const wave = v.kaiju.wave;
      void this.ensureWave(v.kaiju).then(() => this.syncStage()).then(() => this.reportReady(wave));
    }
    if (v.kaiju?.core_exposed && v.kaiju.id === this.kaiju.id && this.kaiju.core && !this.kaiju.core.open) this.kaiju.core.bare();
    void this.syncStage();
  }

  /** Somebody has taken a station: their mech is let go over its slot on the gantry and locks in. */
  private async clampIn(m: Mech, built: Promise<void>) {
    m.rig.group.visible = m.power.group.visible = false;
    await built.catch(() => undefined);
    if (!this.squad.mechs.includes(m)) return;
    m.rig.group.visible = m.power.group.visible = true;
    if (this.layout !== 'bay' || !m.up) return;
    m.rig.group.position.y = 0.55 * BODY;
    m.go(m.home.x, m.home.z, 0.22, { plunge: true });
  }

  /** A mech for everybody with a station, in the shape the view says it is in. */
  private syncSquad() {
    const v = this.view;
    if (!v) return;
    const was = `${this.squad.order}|${this.squad.formation}`;
    this.lineUp(v);
    const there = new Set(this.squad.mechs);
    const { changed: crew, loads } = this.squad.sync(v), changed = crew || was !== `${this.squad.order}|${this.squad.formation}`;
    const fresh = this.squad.mechs.filter((m) => !there.has(m));
    for (const p of loads) void this.track(p);
    if (this.layout === 'bay' && v.phase === 'lobby') this.squad.mechs.forEach((m, i) => fresh.includes(m) && void this.clampIn(m, loads[i]));
    for (const m of this.squad.mechs) {
      const p = v.pilots[m.pilot];
      m.plates = p.plates;
      if (m.down !== p.downed) m.setDown(p.downed, true);
      m.rig.setDamage(damageOf(v, m.pilot));
      if (changed) m.paint.uShadowTint.value.set(this.mood.shadow);
    }
    if (!changed) return;
    if (this.layout === 'bay') this.layBay();
    else this.layField();
  }

  private applyPhase() {
    const v = this.view!;
    // The gantry's air is clean: nothing in the lobby may smoke, whatever asks for it.
    this.fxd.clean = v.phase === 'lobby';
    const cin = this.catalog.balance.cinematics;
    this.time.setBase(v.phase === 'combat_turn' ? cin.base_time_scale : v.phase === 'defeat' ? 0.3 : v.phase === 'wave_victory' && !this.collapsing ? 0.35 : 1);
    if (v.phase !== 'chest_cannon') this.chargeAt = 0;
    // Bay: the squad stands in the left two thirds, the docked UI takes the right third.
    this.director.lookShift = 4.6;
    this.director.lookDrop = v.phase === 'lobby' ? 1.45 : 0;
    void this.syncStage();
  }

  // ------------------------------------------------------------------ helpers

  private name(pilot: number | null | undefined): string {
    return (pilot != null && this.view?.pilots[pilot]?.name) || 'CREW';
  }
  private part(index: number | null | undefined) {
    return this.view?.kaiju?.parts.find((p) => p.index === index);
  }
  private posOf(key: number | 'core'): THREE.Vector3 {
    return key === 'core' ? this.kaiju.corePos() : this.kaiju.partPos(key);
  }
  /** The spot on the Kaiju a bucket belongs to. A body attack gathers at the chest. */
  private bucketPos(b: Pick<BucketView, 'kind' | 'part' | 'target'>): THREE.Vector3 {
    if (b.kind === 'reboot') return this.squad.of(b.target)?.head ?? this.squad.centre();
    if (b.kind !== 'core' && b.part != null) return this.kaiju.partPos(b.part);
    const p = this.kaiju.corePos();
    return b.kind === 'core' ? p : p.setY(p.y + this.kaiju.height * 0.1);
  }
  private screen(pos: THREE.Vector3) {
    const p = pos.clone().project(this.camera);
    return { x: (p.x * 0.5 + 0.5) * this.root.clientWidth, y: (-p.y * 0.5 + 0.5) * this.root.clientHeight, ok: p.z < 1 && Math.abs(p.x) < 1 && Math.abs(p.y) < 1 };
  }
  private stationSocket(pilot: number | null | undefined): THREE.Vector3 {
    const m = this.squad.of(pilot);
    const socket = this.catalog.stations.stations.find((s) => s.id === m?.station)?.weapon_socket;
    return !m ? this.squad.centre() : socket ? m.anchor(socket) : m.chest;
  }
  private popup(pos: THREE.Vector3, text: string, cls: string, up = false, color?: string) {
    const p = pos.clone().project(this.camera);
    if (p.z > 1) return;
    const w = this.root.clientWidth;
    const h = this.root.clientHeight;
    this.stats.popups++;
    // Clear of the name tag over a mech's head.
    this.hud.popup((p.x * 0.5 + 0.5) * w, (-p.y * 0.5 + 0.5) * h - (up ? 0.12 * h : 0), text, cls, color);
  }
  private stamp(text: string, sub: string, kind: 'impact' | 'crit' | 'parry' | 'redline') {
    this.stats.stamps++;
    this.hud.stamp(text, sub, kind);
  }

  /** Three-frame impact sequence centred on a world point (tint flash → ink frames → chromatic tear). */
  private impactFrame(at: THREE.Vector3, color: THREE.ColorRepresentation, strength: number, travel?: THREE.Vector3) {
    const p = at.clone().project(this.camera);
    let dir: THREE.Vector2 | undefined;
    if (travel) {
      const q = at.clone().add(travel).project(this.camera);
      dir = new THREE.Vector2((q.x - p.x) * this.camera.aspect, q.y - p.y);
    }
    this.stats.impacts++;
    this.fx.impact.impact({ x: THREE.MathUtils.clamp(p.x * 0.5 + 0.5, 0.05, 0.95), y: THREE.MathUtils.clamp(p.y * 0.5 + 0.5, 0.05, 0.95), color, strength, dir });
  }

  private clearStaged() {
    this.cards = [];
    this.locks.clear();
    for (const m of this.squad.mechs) if (m.up) m.calm();
  }

  // ------------------------------------------------------------------ choreography

  private async play(g: Group) {
    if (g.kind === 'card') return this.playCard(g.events);
    if (g.kind === 'climax') return this.playClimax(g.events);
    for (const e of g.events) {
      if (e.type === 'wave_started') {
        await this.deployWave(e);
        continue;
      }
      if (e.type === 'drop_initiated') {
        if (this.aloft) await this.dropIn();
        continue;
      }
      if (e.type === 'livery_changed') {
        this.audio.sprayBooth();
        const m = this.squad.of(e.pilot);
        if (m) this.sprayed(m);
        continue;
      }
      if (e.type === 'war_room_opened') {
        this.openMap(e);
        continue;
      }
      if (e.type === 'deployment_locked') {
        const w = (this.next ?? this.view)?.war;
        if (w && this.view) (this.view.war = structuredClone(w)), void this.map.launch(w);
        continue;
      }
      if (e.type === 'wave_cleared') {
        await this.victory(e);
        continue;
      }
      if (e.type === 'phase_changed' && e.phase === 'wave_outro') {
        await this.doors();
        continue;
      }
      // After the last wave, and after the drill, the lobby is behind the doors.
      if (e.type === 'phase_changed' && e.phase === 'lobby' && this.director.home === 'victory') {
        await this.doors(true);
        continue;
      }
      const hold = this.handle(e);
      if (hold) await wait(hold);
      if (e.type === 'turn_started' && e.wave_turn > 1) await this.scramble();
    }
  }

  /**
   * Bullet-time: a card never cuts the camera or plays its hit. The mech whose pilot played it turns on
   * its target, its hardware wakes up (hot blades, shield, jets, capacitors) and it holds there; the blow
   * itself waits for the climax. The buckets fill on the HUD immediately.
   */
  private async playCard(events: GameEvent[]) {
    const e0 = events[0];
    const special = e0.type === 'special_used';
    this.stats.cards++;
    const fills: Fill[] = [];
    for (const e of events) {
      if (e.fills) fills.push(...(e.fills as Fill[]));
      this.handle(e);
    }
    const card: StagedCard = { pilot: e0.pilot ?? null, special, fills, hits: fills.filter((f) => f.kind === 'part' || f.kind === 'core') };
    if (this.next) this.showBuckets(this.next);
    for (const id of new Set(fills.map((f) => f.bucket))) this.locks.set(id, (this.locks.get(id) ?? 0) + 1);
    this.cards.push(card);
    const m = this.squad.of(e0.pilot);
    if (m?.up) {
      for (const f of fills) m.power.add(f.symbol);
      m.surge = Math.min(1.6, m.surge + 0.6);
      if (card.hits.length) m.rig.setCoil(Math.min(0.6, 0.3 + 0.1 * card.hits.length));
      if (fills.some((f) => f.kind === 'danger')) {
        m.rig.setRaise(1);
        if (m.station === 'aegis') m.rig.setBrace(true);
        this.audio.shield();
      }
      const first = card.hits[0] ?? fills[0];
      const b = first && this.view?.active_buckets.find((x) => x.id === first.bucket);
      if (b) m.aimAt(this.bucketPos(b));
      this.vfx.flash(m.chest, m.liv.ui, 8, 0.35);
    }
    if (special) {
      const st = this.catalog.stations.stations.find((s) => s.id === this.view?.pilots[e0.pilot]?.station);
      this.stamp(st?.special_name ?? 'SPECIAL', `${this.name(e0.pilot)} · ${st?.special_label ?? ''}`, 'crit');
      if (m) {
        const at = this.stationSocket(e0.pilot);
        this.fxd.sparks.emit(at, { count: 40, speed: 3, life: 0.8, width: 0.02 });
        this.fxd.ring(m.pos.setY(0.1), 2.6, 0.5, m.liv.ui);
        this.vfx.flash(at, m.liv.ui, 24, 0.4);
      }
      this.audio.unleash();
    }
    // Micro FOV punch + a muffled chime: the only camera reaction a card gets.
    this.director.kick(special ? -2 : -1, 60);
    this.audio.stageChime(this.cards.length);
    await wait(60);
  }

  /** Take over the bucket state of a newer frame without waiting for the rest of its choreography. */
  private showBuckets(n: TvStateView) {
    const v = this.view;
    if (!v) return;
    v.active_buckets = structuredClone(n.active_buckets);
    v.pilots = structuredClone(n.pilots);
    v.dual_dangers = n.dual_dangers;
  }

  /**
   * The Core just gave way: everything still hanging in the air lands on it, then every mech
   * still standing charges its reactor in slow motion until the crew fires (see `cannonBeat`).
   */
  private shatterCore() {
    const core = this.kaiju.corePos();
    this.clearStaged();
    this.vfx.snuff();
    this.impactFrame(core, AMBER, 0.8, new THREE.Vector3(1, 0.2, 0));
    this.director.shake(0.7, new THREE.Vector3(1, 0.3, 0));
    this.hitVisual('core', 9, this.squad.centre());
    this.fxd.play('part_break', core, { dir: new THREE.Vector3(-0.6, 0.6, 0.5).normalize(), scale: 1.2 });
    this.audio.partBreak();
    this.kaiju.setWindup(0);
    this.kaiju.playStagger();
    // Everybody who can still stand steps into one line for it.
    for (const [m, at] of this.squad.firing(this.walkK.home - this.seat.gap, this.seat.half)) {
      m.home = at;
      m.go(at.x, at.z, 0.6, { hop: 0.3 * m.h, ease: 'both' });
    }
    this.voice.say(this.view && isSim(this.view) ? 'sim_step_4' : 'squad_cannon');
    setTimeout(() => {
      if (this.view?.phase !== 'chest_cannon') return;
      this.chargeAt = performance.now();
      this.dimTarget = 0.45;
      for (const m of this.squad.standing) {
        m.aimAt(this.kaiju.corePos());
        m.rig.setFiring(0.75);
        m.power.add('charge', 5);
      }
      this.audio.cannonReady();
      this.director.cut('cannon', 30, undefined, 7);
    }, 650);
  }

  /**
   * The climax, told in three chapters: what the squad stopped, what it did to the Kaiju, what got
   * through. Everything that matters gets a cut-in of whoever did it, a heavy move and a stamp; ordinary
   * hits go in together as one volley. When the Core is already open the Chest Cannon is the whole climax.
   */
  private async playClimax(events: GameEvent[]) {
    const cards = this.cards, reboots = this.reboots;
    this.cards = [];
    this.reboots = [];
    const t0 = performance.now();
    this.inClimax = true;
    try {
      if (events.some((e) => e.type === 'chest_cannon_fired')) await this.cannonBeat(events);
      else await this.tell(events, cards, reboots);
    } finally {
      this.inClimax = false;
      this.radio.beat(null);
      // Whatever no blow accounted for: the server has the last word.
      if (this.next) this.hud.bar.settle(this.next, true);
      this.climaxMs.push(Math.round(performance.now() - t0));
    }
  }

  private async tell(events: GameEvent[], cards: StagedCard[], reboots: GameEvent[]) {
    const attacks = events.filter((e) => e.type === 'enemy_attack' || e.type === 'simulated_hit');
    const blocked = events.filter((e) => e.type === 'danger_blocked');
    const broken = events.filter((e) => e.type === 'part_broken');
    const perfect = events.some((e) => e.type === 'perfect_block');
    const mine = new Set(['turn_resolving', 'enemy_attack', 'simulated_hit', 'danger_blocked', 'perfect_block', 'part_broken', 'last_plate']);
    const rest = events.filter((e) => !mine.has(e.type));
    const shown = new Set<GameEvent>();
    const show: Highlight[] = [];
    const face = { full: 3100, quick: 1650 }, stop = { full: 3500, quick: 2250 };

    // A Special that finished something is that thing's headline; the others get a moment of their own.
    let specials = cards.filter((c) => c.special && this.squad.of(c.pilot)?.up);
    const claim = (did: (f: Fill) => boolean, by: number[]) => {
      const c = specials.filter((x) => by.includes(x.pilot!) && x.fills.some(did));
      specials = specials.filter((x) => !c.includes(x));
      return c;
    };

    blocked.forEach((e, i) => {
      const sp = claim((f) => f.bucket === e.bucket, e.contributors ?? []);
      show.push({ chapter: 1, full: true, ms: stop, minor: i ? 6 : 1, run: (full) => this.defend(e, sp.some((c) => c.pilot === e.mvp?.mvp_pilot), full) });
    });
    const breaks = broken.map((e) => ({ e, sp: claim((f) => f.kind === 'part' && f.part === e.part, e.contributors ?? []) }));

    // The last weak point goes this turn: the Core comes open behind it.
    const k = this.view?.kaiju, baring = !!k && !k.core_exposed && broken.length > 0 && k.parts.every((p) => !p.active || p.broken || broken.some((e) => e.part === p.index));

    // Whatever else landed goes in as one volley, each mech on what it hit.
    const gone = new Set<number>(broken.map((e) => e.part));
    const hits: Hit[] = [];
    for (const c of cards) for (const f of c.hits) {
      const key = f.kind === 'core' ? 'core' as const : f.part!;
      if ((typeof key === 'number' && gone.has(key)) || specials.includes(c)) continue;
      let h = hits.find((x) => x.key === key);
      if (!h) hits.push((h = { key, icons: 0, by: new Set() }));
      h.icons++;
      if (c.pilot != null) h.by.add(c.pilot);
    }
    if (hits.length) show.push({ chapter: 2, full: false, ms: { full: 1300, quick: 1300 }, minor: 0, run: () => this.volley(hits) });
    specials.forEach((c, i) => show.push({ chapter: 2, full: true, ms: { full: 2700, quick: 1400 }, minor: 5 + i, run: (full) => this.ownSpecial(c, full) }));
    reboots.forEach((e, i) => show.push({ chapter: 2, full: true, ms: { full: 2100, quick: 1100 }, minor: 3 + i, run: (full) => this.fieldReboot(e, full) }));
    breaks.forEach(({ e, sp }, i) => show.push({ chapter: 2, full: true, ms: face, minor: i < breaks.length - 1 ? 4 : 0.5, run: async (full) => {
      const lead = await this.sever(e, baring && i === breaks.length - 1, sp.some((c) => c.pilot === e.mvp?.mvp_pilot), full);
      // The last of them is watched all the way back down, if the turn has room for it.
      if (full && lead && !baring && i === breaks.length - 1 && total() + HOMECOMING_MS <= CLIMAX_CAP) await this.homecoming(lead);
    } }));
    attacks.forEach((e, i) => show.push({ chapter: 3, full: true, ms: { full: 2600, quick: 2000 }, minor: i ? 7 : 0, run: (full) => this.punish(e, events, full, shown) }));

    // Too much for one breath: the least of it goes by without a cut-in.
    const total = () => show.reduce((n, h) => n + (h.full ? h.ms.full : h.ms.quick), (attacks.length ? 900 : 300) + (baring ? REVEAL_MS : 0));
    const cap = CLIMAX_CAP + (baring ? 900 : 0);
    for (const h of show.filter((x) => x.full && x.minor >= 1).sort((a, b) => b.minor - a.minor)) {
      if (total() <= cap) break;
      h.full = false;
    }

    this.stats.climaxes++;
    this.time.setBase(1);
    this.time.snap();
    for (const m of this.squad.mechs) {
      m.rig.setCoil(0);
      m.rig.setRaise(0);
    }
    this.kaiju.setWindup(1);
    await this.beat(160);

    let chapter = 0;
    for (const h of show) {
      if (h.chapter === 2 && chapter < 2) this.locks.clear();
      if (chapter === 1 && h.chapter !== 1) this.covered(perfect);
      chapter = h.chapter;
      this.radio.beat(true);
      await h.run(h.full);
    }
    if (chapter === 1) this.covered(perfect);
    this.locks.clear();
    if (attacks.some((e) => e.type === 'enemy_attack')) {
      const grave = events.some((e) => e.type === 'mech_downed') ? 'mech_down' : events.some((e) => e.type === 'last_plate') ? 'last_plate' : null;
      // Bad news waits for the pilot to finish; the rest has just been said by the one who was hit.
      if (grave) void wait(Math.min(900, this.radio.left)).then(() => this.voice.say(grave));
      else if (!this.radio.speaking) this.voice.say('hull_lost');
    }
    this.time.setBase(1);
    this.time.snap();
    await this.goHome();
    for (const e of rest) {
      if (shown.has(e)) continue;
      const hold = this.handle(e);
      if (hold) await wait(Math.min(hold, 1500));
    }

    this.settleStance();
    // Everyone is back in stance before the clock drops into bullet-time again.
    this.kaiju.setWindup(0);
    this.kaiju.recover();
    for (let i = 0; i < 60 && !(this.kaiju.steady && !this.walkK.away && !this.squad.mechs.some((m) => m.walk.away)); i++) await wait(25);
    this.stats.acks++;
    this.conn.send({ type: 'climax_complete', turn: events[0].turn });
  }

  private covered(perfect: boolean) {
    if (!perfect) return;
    this.stats.perfectBlocks++;
    this.audio.gong();
    this.voice.say('perfect_block');
  }

  // ------------------------------------------------------------------ the three beats of a highlight

  /** Everybody the engine credits, the one who did the most first; the ones who are down stay off screen. */
  private cast(e: Partial<Record<string, any>>): Mech[] {
    const ids = [e.mvp?.mvp_pilot, ...(e.contributors ?? [])].filter((x: any, i: number, all: any[]) => x != null && all.indexOf(x) === i);
    return ids.map((i: number) => this.squad.of(i)).filter((m: Mech | undefined): m is Mech => !!m && m.up);
  }

  /** Beat one: the world stops, whoever is about to act is slashed across it. The camera finds its place behind. */
  private async cutIn(cast: Mech[], line: string, tag: string) {
    const crew = cast.slice(0, 3), names = crew.map((m) => m.name.toUpperCase());
    if (!crew.length) return;
    const solo = crew.length === 1;
    this.told.push({ kind: solo ? 'solo' : 'tag', who: crew.map((m) => m.station!), text: line, at: performance.now() });
    this.signed.push({ station: crew[0].station!, pilot: crew[0].name });
    this.time.setBase(0);
    this.time.snap();
    this.audio.cutIn();
    const ms = this.hud.cut.show(crew.map((m) => ({ station: m.station!, name: m.name })), solo ? `${names[0]} // ${crew[0].liv.name}` : `${names.join(' + ')} // ${tag}`, line);
    await wait(ms);
  }
  /** Beat two runs at the weight of a thing that size. */
  private heavy() {
    this.time.setBase(WEIGHT);
    this.time.snap();
  }
  private strip(cast: Mech[], ms: number) {
    this.told.push({ kind: 'strip', who: cast.map((m) => m.station!), text: '', at: performance.now() });
    this.hud.cut.strip(cast.map((m) => ({ station: m.station!, name: m.name })), ms);
  }
  /** Beat three: what came of it, while the smoke settles. */
  private async outcome(text: string, sub: string, kind: 'good' | 'gold' | 'bad', full = true) {
    this.told.push({ kind: 'outcome', who: [], text, at: performance.now() });
    this.stats.stamps++;
    const ms = full ? STAMP_MS : STAMP_MS - 120;
    this.hud.cut.outcome(text, sub, kind, ms + 180);
    await wait(ms);
  }
  private freeze(ms = CONTACT_STOP) {
    this.time.hitstop(ms);
    this.hud.cut.land();
    this.stats.hitstops++;
  }

  /** Scene time: choreography waits on the same clock the fighters move on, so a frozen frame holds everything. */
  private sceneMs = 0;
  private beats: { at: number; go: () => void }[] = [];
  private beat(ms: number): Promise<void> {
    return new Promise((r) => {
      let done = false;
      const go = () => {
        if (done) return;
        done = true;
        clearTimeout(late);
        r();
      };
      // A hidden tab stops drawing: never let the turn hang on it.
      const late = setTimeout(go, ms / 0.6 + 2500);
      this.beats.push({ at: this.sceneMs + ms, go });
    });
  }

  /** Everybody back on their marks before the clock slows down again. */
  private async goHome() {
    const out = this.squad.mechs.filter((m) => m.walk.away);
    this.kaijuEye = null;
    if (!out.length && !this.walkK.away) return;
    this.director.cut('ots', 0.01, undefined, 5);
    if (this.walkK.away) this.walkK.go(this.walkK.home, HOME_MS / 1000, { z: 0, step: 'close' });
    for (const m of out) this.sendHome(m);
    for (let i = 0; i < 60 && (this.walkK.moving || this.squad.mechs.some((m) => m.walk.moving || m.walk.settling)); i++) await this.beat(50);
    for (const m of this.squad.mechs) m.power.burn(0);
  }
  private sendHome(m: Mech) {
    const to = m.home;
    m.power.burn(0);
    for (const b of m.blades) b.retract();
    m.go(to.x, to.z, JUMP_HOME_S, { hop: 0.6 * m.h });
  }

  /** A part comes off: everybody who worked on it goes in together, the one who earned it lands last. */
  private async sever(e: GameEvent, bare: boolean, special: boolean, full: boolean): Promise<Mech | null> {
    const cast = this.cast(e);
    if (!cast.length) cast.push(...this.squad.standing.slice(0, 1));
    const lead = cast[0];
    const at = () => this.posOf(e.part);
    const word = severed(this.part(e.part)?.name);
    const crew = cast.slice(1, 6);
    this.openOn(lead, at, 3.6, crew);
    this.barkOf(lead, 'special_break');
    if (full) await this.cutIn(cast, cast.length > 1 ? word : special ? SHOUT[lead.station!].special : SHOUT[lead.station!].move, 'TAG ASSAULT');
    else this.strip(cast, 1300);
    this.heavy();
    await this.strike(lead, crew, at, 0.9, true, (share) => this.hud.bar.hit(e.part, (this.hud.bar.shown.get(e.part) ?? 0) * (1 - share)));
    this.audio.preImpact();
    await this.beat(65);
    this.follow([lead, ...crew], at, 1.2);
    this.breakVisual(e);
    await this.outcome(word, '', 'gold', full);
    this.retreat([lead, ...crew]);
    if (bare) {
      await this.beat(180);
      await this.coreReveal();
      return null;
    }
    return this.leaps(lead) ? lead : null;
  }

  /** From behind its mark: down on its jets, the last hard burn, and the weight going into its knees. */
  private async homecoming(m: Mech) {
    const to = m.home;
    this.launching = { mech: m, from: new THREE.Vector3(to.x, 0, to.z) };
    this.time.setBase(0.9);
    this.director.cut('launch', 2, m.pos.setX(to.x).setZ(to.z), 11);
    await this.beat(JUMP_HOME_S * 1000 + 230);
  }

  /** A Special that finished nothing still gets its moment. */
  private async ownSpecial(c: StagedCard, full: boolean) {
    const m = this.squad.of(c.pilot);
    if (!m?.up) return;
    this.muster();
    const st = m.station!, first = c.hits[0];
    const key = first && (first.kind === 'core' ? 'core' as const : first.part!);
    if (key != null) this.openOn(m, () => this.posOf(key), 3.2);
    else this.director.cut('guard', 2.6, m.pos, 8);
    this.barkOf(m, 'special_break');
    if (full) await this.cutIn([m], SHOUT[st].special, '');
    else this.strip([m], 1100);
    this.heavy();
    if (key != null) {
      const icons = new Map<number | 'core', number>();
      for (const f of c.hits) { const x = f.kind === 'core' ? 'core' as const : f.part!; icons.set(x, (icons.get(x) ?? 0) + 1); }
      await this.strike(m, [], () => this.posOf(key), 0.75, false, () => icons.forEach((n, x) => this.bite(x, n)));
      for (const k of new Set(c.hits.map((f) => (f.kind === 'core' ? 'core' as const : f.part!)))) if (k !== key) this.hitVisual(k, 5, m.pos);
      this.kaiju.playStagger(0.6);
    } else await this.pulse(m, this.squad.standing.filter((x) => x !== m));
    await this.outcome(SHOUT[st].done, '', key != null ? 'gold' : 'good', full);
    this.retreat([m]);
  }

  /** Power thrown from one mech to others. */
  private async pulse(m: Mech, to: Mech[]) {
    m.surge = 2;
    m.rig.setRaise(1);
    m.power.add('charge', 4);
    this.audio.vent();
    await this.beat(320);
    this.audio.emp();
    this.fxd.ring(m.pos.setY(0.12), 4, 0.6, m.liv.ui);
    this.vfx.flash(m.chest, m.liv.ui, 30, 0.5);
    for (const x of to) {
      this.moves.arc(() => m.chest, () => x.chest, 0.5);
      this.vfx.flash(x.chest, m.liv.ui, 18, 0.5);
      this.fxd.ring(x.pos.setY(0.1), 2, 0.5, m.liv.ui);
      x.surge = 1.4;
    }
    this.freeze(90);
    await this.beat(300);
    m.rig.setRaise(0);
    for (const x of [m, ...to]) x.surge = 0;
  }

  private async fieldReboot(e: GameEvent, full: boolean) {
    const up = this.squad.of(e.pilot), cast = this.cast({ contributors: [e.by, ...(e.contributors ?? [])] }).filter((m) => m !== up);
    if (!up?.up || !cast.length) return;
    this.muster();
    this.director.cut('guard', 2.6, up.pos, 8);
    this.barkOf(cast[0], 'support_reboot');
    if (full) await this.cutIn(cast, 'FIELD REBOOT!', 'FIELD REBOOT');
    else this.strip(cast, 1000);
    this.heavy();
    await this.pulse(cast[0], [up]);
    await this.outcome(`${up.name} REBOOTED!`, 'BACK IN THE FIGHT', 'good', full);
  }

  /** The hits that finished nothing: everyone at once, their faces down the side. */
  private async volley(hits: Hit[]) {
    hits.sort((a, b) => b.icons - a.icons);
    const cast = new Map<Mech, Hit>();
    for (const h of hits) for (const p of h.by) {
      const m = this.squad.of(p);
      if (m?.up && !cast.has(m)) cast.set(m, h);
    }
    if (!cast.size) return;
    this.strip([...cast.keys()], 1250);
    this.director.hero('hero_volley', 1.6, () => this.squad.standing.map((m) => ({ pos: new THREE.Vector3(m.home.x, 0, m.home.z), h: m.h })), () => this.posOf(hits[0].key), 9);
    this.time.setBase(0.85);
    this.time.snap();
    let i = 0;
    for (const [m, h] of cast) void this.beat(i++ * 45).then(() => this.assault(m, () => this.posOf(h.key), false, i - 1));
    await this.beat(FLIGHT_MS + 60);
    for (const h of hits) (this.hitVisual(h.key, h.icons, this.squad.centre(), [...h.by].some((p) => this.squad.of(p)?.station === 'blade_arm') ? 0.45 : 1), this.bite(h.key, h.icons));
    this.freeze(80);
    this.audio.impact(0.7);
    this.director.shake(0.4);
    this.kaiju.playStagger(0.4);
    await this.beat(260);
    this.retreat([...cast.keys()]);
  }

  /**
   * On a cut: whoever is still out at the creature from the last beat is on its mark again. The next shot is
   * set up round where they stand, and out there it would be taken from between the creature's legs.
   */
  private muster() {
    for (const m of this.squad.standing) if (m.walk.away) {
      m.power.burn(0);
      for (const b of m.blades) b.retract();
      m.place(m.home);
      this.moved.musters++;
    }
  }
  private retreat(crew: Mech[]) {
    for (const m of crew) if (m.walk.away) this.sendHome(m);
      else m.aimAt(null);
  }

  /** The blow itself: helpers land on the heels of one another, then the lead, and the world stops at contact. */
  private async strike(lead: Mech, crew: Mech[], at: () => THREE.Vector3, power: number, breaking: boolean, bite?: (share: number) => void) {
    const gap = Math.min(110, 260 / Math.max(1, crew.length));
    // Its jets have it well off the ground: over to where it is going.
    if (this.leaps(lead)) void this.beat(crew.length * gap + LIFT_MS).then(() => this.follow([lead, ...crew], at, 2.6));
    // Each of them takes an even share of what the blow is worth; the lead has the last of it.
    let hands = crew.length + 1;
    const landed = () => bite?.(1 / Math.max(1, hands--));
    crew.forEach((m, i) => void this.beat(i * gap).then(() => this.assault(m, at, false, i + 1, landed)));
    await this.beat(crew.length * gap);
    await this.assault(lead, at, true);
    const pos = this.skin(at(), lead.pos);
    const travel = pos.clone().sub(new THREE.Vector3(lead.home.x, pos.y, lead.home.z)).normalize();
    hands = 1;
    landed();
    this.freeze();
    this.impactFrame(pos, breaking ? AMBER : lead.liv.ui, 0.75 + 0.5 * power, lead.station === 'bridge' ? new THREE.Vector3(0, -1, 0) : travel);
    this.director.shake(0.3 + 0.5 * power, travel);
    this.audio.impact(0.45 + 0.55 * power);
    this.fxd.play('melee_clash', pos, { dir: new THREE.Vector3(-0.6, 0.5, 0.6).normalize(), scale: (0.7 + 0.6 * power) * (lead.station === 'blade_arm' ? 0.4 : 1) });
    this.cutLine(lead, pos, breaking);
    this.audio.weaponHit(lead.station!);
    this.kaiju.hit(null, power, lead.pos);
    this.audio.creature('chip');
    await this.land(lead, at);
  }

  /** What steel leaves on the outside of the thing: a kick's line, a blade's crescent, two of them when armour goes. */
  private cutLine(m: Mech, at: THREE.Vector3, breaking: boolean) {
    if (m.station !== 'blade_arm' && m.station !== 'thrusters') return;
    if (m.station === 'thrusters') return this.fxd.slash(at, 2.6 * m.h, m.liv.ui, -0.62);
    this.cuts.cut(breaking ? 'cleave' : 'slash', at, 2.9 * m.h, this.plasma(m));
    // Everything the edge took off flies the way it went.
    for (const s of breaking ? [1, -1] : [1]) this.fxd.sparks.emit(at, { count: breaking ? 34 : 24, speed: 22 * (m.h / 4), dir: new THREE.Vector3(-0.35, -0.6, 0.7 * s).normalize(), spread: 0.28, life: 0.5, width: 0.05 });
  }

  private cuts = new PlasmaArc();
  /** What a mech's blade burns like. */
  private plasma = (m: Mech) => (m.liv.id === 'default' ? 0xff5a1c : m.liv.visor);
  private launching: { mech: Mech; from: THREE.Vector3 } | null = null;
  private leaps(m: Mech) {
    return !MOVES[m.station!].ranged;
  }
  /** The camera goes with whoever is doing it: over a gunner's shoulder, beside a mech in the air, or round all of them. */
  private follow(crew: Mech[], target: () => THREE.Vector3, seconds: number) {
    // The ones who fight the same way share the picture; a gunner back on the line is not part of a melee.
    const lead = crew[0], leap = this.leaps(lead);
    const cast = crew.filter((m) => this.leaps(m) === leap).slice(0, 3);
    this.director.hero(cast.length > 1 ? 'hero_tag' : leap ? 'hero_rush' : 'hero_fire', seconds, () => cast.map((m) => ({ pos: m.pos, h: m.h })), target, 8);
  }
  /** Where a strike is watched from while it is announced: behind a mech about to take off, or over the gunner's shoulder. */
  private openOn(lead: Mech, target: () => THREE.Vector3, seconds: number, crew: Mech[] = []) {
    this.launching = null;
    this.muster();
    if (this.leaps(lead)) {
      this.launching = { mech: lead, from: lead.pos };
      this.director.cut('launch', seconds, lead.pos, 9);
    }
    else this.follow([lead, ...crew], target, seconds);
  }

  /** One mech's move, from its mark to contact. The lead's blow is left to `strikeBeat`; the others land here. */
  private async assault(m: Mech, at: () => THREE.Vector3, lead: boolean, n = 0, landed?: () => void) {
    const station = m.station!, move = MOVES[station], h = m.h;
    m.aimAt(at());
    m.surge = 1;
    let contact = () => undefined as void;
    if (!move.ranged) {
      // Up off the dock on its thrusters to the outside of the thing, a little to its own side of it: its
      // own half width and a metre and a half of air off the skin. Those coming in together spread round it.
      this.sense();
      const p = at(), side = Math.sign(m.pos.z - p.z) || 1;
      const a = side * 0.22 + (n ? (n % 2 ? 1 : -1) * 0.34 * Math.ceil(n / 2) : 0);
      const face = this.skin(p, new THREE.Vector3(p.x - 10 * Math.cos(a), 0, p.z + 10 * Math.sin(a)));
      const stop = this.hull.clear(new THREE.Vector3(face.x - Math.cos(a) * (h * m.girth + CLEAR), Math.max(0, p.y - 0.62 * h), face.z + Math.sin(a) * (h * m.girth + CLEAR)), h, m.girth);
      for (const b of m.blades) b.ignite(2.4);
      m.go(stop.x, stop.z, FLIGHT_MS / 1000, { y: stop.y, hop: 0.55 * h, ease: 'both' });
      await this.beat(FLIGHT_MS - CONTACT_MS);
      m.rig.strike(move.pose, move.hold);
      contact = this.wind(m, at);
      await this.beat(CONTACT_MS - 65);
    } else {
      m.rig.strike(move.pose, move.hold);
      contact = this.wind(m, at);
      await this.beat(CONTACT_MS + (station === 'artillery' ? 300 : 0) - 65);
    }
    // The lead's contact comes out of 65 ms of silence.
    if (lead) this.audio.preImpact();
    await this.beat(65);
    contact();
    m.surge = 0;
    if (lead) return;
    landed?.();
    this.freeze(50);
    if (station === 'blade_arm') this.cutLine(m, this.skin(at(), m.pos), false);
    this.audio.weaponHit(station);
    this.audio.creature('chip');
    this.fxd.play('melee_clash', this.skin(at(), m.pos), { dir: new THREE.Vector3(-0.6, 0.4, 0.6).normalize(), scale: 0.45 });
    this.kaiju.hit(null, 0.3, m.pos);
    this.audio.impact(0.4);
    this.director.shake(0.16);
    await this.beat(220);
    if (!move.ranged) this.sendHome(m);
    else m.aimAt(null);
  }

  /** What a station does on the way to contact. Returns what it does on contact itself. */
  private wind(m: Mech, at: () => THREE.Vector3): () => void {
    const later = (ms: number, f: () => void) => void this.beat(ms).then(f);
    const station = m.station;
    // Artillery's sound is its launch, and that is told below.
    if (station && station !== 'artillery') this.audio.weapon(station, CONTACT_MS / 1000);
    if (station === 'blade_arm') {
      later(CONTACT_MS * 0.4, () => this.fxd.glint(m.anchor('socket_weapon_r'), 1.1 * m.h, m.liv.ui, 0.3));
    } else if (station === 'aegis') {
      this.vfx.flash(m.anchor('socket_weapon_l'), AEGIS_CYAN, 12, 0.5);
    } else if (station === 'reactor') {
      m.power.add('charge', 4);
    } else if (station === 'artillery') {
      later(CONTACT_MS - 60, () => {
        this.audio.weapon('artillery', 0);
        for (let i = 0; i < 8; i++) later(i * 36, () => {
          const side = i % 2 ? 1 : -1;
          this.moves.missile(this.pod(m, side), side, at, 0.5 + 0.03 * i, (p) => {
            this.fxd.play('melee_clash', p, { dir: new THREE.Vector3(-0.5, 0.5, 0.6).normalize(), scale: 0.45 });
            this.fxd.fireball(p, 0.5);
            this.kaiju.hit(null, 0.25, m.pos);
            this.audio.weaponHit('artillery');
          });
        });
      });
    } else if (station === 'bridge') {
      // The designator finds its mark 0.3 s before the lance follows it down.
      later(CONTACT_MS - 300, () => {
        this.moves.designate(at(), 0.3);
      });
    }
    return () => {
      if (station === 'reactor') {
        this.fxd.ring(m.pos.setY(0.12), 2.2, 0.6, 0xffdc8a);
        this.moves.arc(() => m.chest, at, 0.55);
      } else if (station === 'bridge') {
        this.moves.strike(at());
      }
    };
  }

  /** The rest of the lead's move, after the frozen frame. */
  private async land(m: Mech, at: () => THREE.Vector3) {
    const station = m.station;
    if (station === 'aegis' || station === 'thrusters') {
      this.kaiju.swipe();
      this.kaiju.playStagger(0.7);
      this.fxd.ring(at(), 4.5, 0.45, m.liv.ui);
      await this.beat(140);
    } else if (station === 'reactor') {
      this.kaiju.playStagger(0.6);
      await this.beat(180);
    } else if (station === 'bridge') {
      this.kaiju.playStagger(1);
      this.groundBurst(this.kaiju.group.position, 1);
      await this.beat(180);
    } else if (station === 'artillery') {
      // Two rail shots through the smoke, one from each shoulder.
      for (const i of [0, 1]) {
        await this.beat(90);
        const to = at();
        this.moves.rail(i, this.pod(m, i ? 1 : -1), to);
        this.audio.railgun();
        this.fxd.play('melee_clash', to, { dir: new THREE.Vector3(-0.6, 0.4, 0.6).normalize(), scale: 0.7 });
        this.kaiju.hit(null, 0.6, m.pos);
        m.rig.recoil(0.25);
        this.director.shake(0.3);
      }
      await this.beat(60);
    }
  }

  /** The mouth of a shoulder pod. */
  private pod(m: Mech, side: number): THREE.Vector3 {
    return m.anchor(side > 0 ? 'socket_relic_shoulder_l' : 'socket_relic_shoulder_r').add(new THREE.Vector3(0.05, 0.07, 0).multiplyScalar(m.h));
  }

  /**
   * The wave is won. The Kaiju goes down in its own dust with every light on it out; then a drone takes
   * over and circles the squad for as long as the crew wants to look at it.
   */
  private async victory(e: GameEvent) {
    const v = this.view;
    if (!v) return;
    const t0 = performance.now();
    const at = (ms: number) => wait(Math.max(0, ms - (performance.now() - t0)));
    const last = e.wave + 1 >= this.catalog.waves.length;
    v.active_buckets = [];
    this.falling = this.collapsing = true;
    this.heroAt = 0;
    this.clearStaged();
    this.settleStance();
    this.moves.clear();
    this.throws.clear();
    this.pier.release();
    this.vfx.snuff();
    this.kaiju.quench();
    this.kaiju.playDeath();
    this.dimTarget = 0;
    this.time.setBase(1);
    this.director.cut('kaiju_low', 3, undefined, 8);
    this.audio.collapse();
    this.audio.creature('death');
    const ground = this.kaiju.group.position.clone().setY(0);
    const size = this.kaiju.height / 10;
    this.fxd.collapse(ground, 0.7 * size);
    this.fxd.squibs(() => this.hide(), 5, 0.42, 0.8 * size, () => this.audio.impact(0.35));
    await at(480);
    this.fxd.collapse(ground, 1.1 * size);
    // It goes down inside its own fire: nobody sees where a monster goes.
    const w = 0.24 * Math.min(this.kaiju.width, 1.2 * this.kaiju.height);
    for (const [ms, y, z] of [[0, 0.5, 0], [110, 0.3, -w], [190, 0.3, w], [330, 0.16, 0]]) setTimeout(() => this.collapsing && this.fxd.fireball(ground.clone().add(new THREE.Vector3(-0.55 * this.kaiju.reach, y * this.kaiju.height, z)), 1.5 * size, UP_AXIS), ms);
    this.audio.partBreak();
    this.director.thud(1);
    this.director.shake(0.7, UP_AXIS);
    this.scenery.thud(1);
    this.audio.stomp(1);
    await at(COLLAPSE_MS);
    this.collapsing = false;
    v.phase = 'wave_victory';
    this.applyPhase();
    this.hero();
    // The oldest shot there is: they have their backs to it when it goes up.
    void wait(BLAST_MS).then(() => {
      if (this.view?.phase === 'wave_victory') this.blast(ground, size);
    });
    // The last wave has its own line (run_ended); the drill has already said everything.
    if (!last && !isSim(v)) this.voice.say('wave_cleared');
  }

  private blast(at: THREE.Vector3, size: number) {
    const s = THREE.MathUtils.clamp(size, 0.8, 1.7);
    this.fxd.detonate(at, s, (i) => {
      this.audio.impact(i ? 0.8 : 1);
      if (!i) this.audio.partBreak();
      this.director.shake(i ? 0.3 : 0.55, UP_AXIS);
      this.scenery.thud(1);
    });
    for (const m of this.squad.mechs) if (m.up) {
      this.fxd.colours(m.pos.add(new THREE.Vector3(0.9 * m.h, 0.1, 0)), m.liv.ui, 0.5 * m.h, 9);
      setTimeout(() => m.up && this.fxd.glint(m.chest.setY(m.pos.y + 0.9 * m.h), 0.8 * m.h, m.liv.visor, 0.5), 700);
    }
  }

  /** The victory shot: the squad shoulder to shoulder with its back to the wreck, a drone going round. */
  private hero() {
    this.heroAt = performance.now();
    this.falling = true;
    const c = this.squad.centre();
    this.squad.facing = -Math.PI / 2;
    this.squad.close(c.x, 1.05 * BODY * this.squad.s);
    for (const m of this.squad.mechs) {
      if (m.up) m.calm();
      for (const b of m.blades) b.clear();
      m.rig.setGuard(0);
      m.rig.proud = m.up;
    }
    // The light comes round behind them, so what they throw lies towards the lens on the wet ground.
    this.lightFrom(c.clone().setY(0), 15, 19, -9, 9 * BODY * this.squad.s);
    this.director.setHome('victory');
    this.audio.victorySwell();
  }

  /** The one light that casts shadows: on `at`, from that way off, sharp over `reach` units either side. */
  private lightFrom(at: THREE.Vector3, x: number, y: number, z: number, reach: number) {
    this.sun.target.position.copy(at);
    this.sun.position.copy(at).add(_hold.set(x, y, z));
    const c = this.sun.shadow.camera;
    [c.left, c.right, c.top, c.bottom] = [-reach, reach, reach, -reach];
    c.updateProjectionMatrix();
  }

  /** What a strain gives off: breath, embers, arcs, or the sparks of plates being welded shut. */
  private exude(dt: number) {
    const strain = this.view?.kaiju?.strain;
    if (!strain || LOW) return;
    const g = this.kaiju.group.position, h = this.kaiju.height, w = this.kaiju.width;
    if (strain === 'cryo' && Math.random() < dt * 9) this.fxd.smoke.emit(Math.random() < 0.5 ? new THREE.Vector3(g.x - this.kaiju.reach * 0.7, h * 0.78, g.z) : this.hide(), new THREE.Vector3(-1.6, -0.5, (Math.random() - 0.5) * 0.8), new THREE.Color(0xbfefff), { size: 0.5, grow: 2.6, life: 1.7, alpha: 0.26, rise: -0.15 });
    if (strain === 'magma' && Math.random() < dt * 16) this.fxd.sparks.emit(g.clone().add(new THREE.Vector3((Math.random() - 0.5) * w, h * Math.random() * 0.8, (Math.random() - 0.5) * w)), { count: 2, speed: 1.2, dir: UP_AXIS, spread: 0.8, life: 2.4, width: 0.03, gravity: -0.8, streak: 0.03 });
    if (strain === 'emp' && Math.random() < dt * 2.6) {
      const a = this.hide(), b = this.hide();
      this.moves.arc(() => a, () => b, 0.16);
      this.vfx.flash(a, STRAIN_LOOK.emp.glow, 9, 0.16);
    }
    if (strain === 'armored' && Math.random() < dt * 1.5) this.fxd.sparks.emit(this.hide(), { count: 16, speed: 6, life: 0.5, width: 0.035 });
  }

  /** Mist about its legs and off its shoulders, lit by the storm behind it. */
  private shroud(dt: number) {
    this.exude(dt);
    if (LOW || Math.random() > dt * 4.5) return;
    const w = this.kaiju.width, low = Math.random() < 0.65, a = Math.random() * Math.PI * 2;
    const p = this.kaiju.group.position.clone().add(new THREE.Vector3(Math.cos(a) * 0.42 * w + (low ? 0 : 0.2 * w), low ? 0.3 : this.kaiju.height * (0.55 + 0.25 * Math.random()), Math.sin(a) * 0.45 * w));
    this.fxd.smoke.emit(p, new THREE.Vector3((Math.random() - 0.5) * 0.8, low ? 0.2 : 0.5, (Math.random() - 0.5) * 0.8), new THREE.Color(this.mood.dust).lerp(this.skyU.uHorizon.value, 0.4), { size: 0.13 * Math.min(w, 9), grow: 1.8, life: 3.4, alpha: low ? 0.17 : 0.1, rise: low ? 0.12 : 0.5 });
  }

  /** What hangs in the air around machines that have just won, or have not come through it whole. */
  private smoulder(dt: number) {
    const steam = new THREE.Color(0xa3afba);
    const c = this.squad.centre(), h = BODY * this.squad.s;
    this.fxd.sweep(c.x);
    if (Math.random() < dt * 20) {
      const p = c.add(new THREE.Vector3((Math.random() - 0.5) * 7, Math.random() * 2.4 + 0.2, (Math.random() - 0.5) * 9));
      this.fxd.sparks.emit(p, { count: 2, speed: 0.5, dir: UP_AXIS, spread: 0.9, life: 2.6, width: 0.012, gravity: -0.3, streak: 0.02 });
    }
    for (const m of this.squad.mechs) if (m.up && Math.random() < dt * 2.5) this.fxd.plume(m.anchor('socket_dorsal'), new THREE.Vector3(0.5, 0.8, 0), 1, 0.08 * h, steam, 0.2, 0, 1.6);
    // Fires still going where it fell.
    if (Math.random() < dt * 14) {
      const a = Math.random() * Math.PI * 2, d = 2 + 6 * Math.random();
      this.fxd.smoke.emit(new THREE.Vector3(this.walkK.home + Math.cos(a) * d, 0.3, Math.sin(a) * d), new THREE.Vector3(0, 1.8, 0), new THREE.Color(0x2b2c30), { size: 1.5, grow: 3.4, life: 3.4, alpha: 0.5, rise: 1.4, heat: 0.5 });
    }
  }

  /**
   * The whole crew has moved on, and the server has given it 1.2 s: blast doors slam across the picture,
   * the hangar is behind them when they part. Phones stay on standby until they are open.
   */
  private async doors(home = false) {
    const v = this.view;
    if (!v) return;
    const t0 = performance.now();
    const at = (ms: number) => wait(Math.max(0, ms - (performance.now() - t0)));
    this.hud.doors('shut', [!home ? 'TARGET NEUTRALIZED' : isSim(v) ? 'SIMULATION COMPLETE' : 'MISSION COMPLETE', 'RETURNING TO BREAKWATER']);
    this.audio.doorsShut(OUTRO.travel / 1000);
    await at(OUTRO.swap);
    if (home && this.next) this.view = structuredClone(this.next);
    else v.phase = 'wave_outro';
    this.falling = false;
    this.applyPhase();
    await this.syncStage();
    // Let the new room draw (and compile) before anybody sees it.
    await nextFrame();
    await nextFrame();
    await at(OUTRO.open);
    this.hud.doors('open');
    this.audio.doorsOpen();
    await at(OUTRO.end);
    this.hud.doors(null);
  }

  /** Somewhere on the side of it that is turned to the squad. */
  private hide(): THREE.Vector3 {
    this.sense();
    const front = this.hull.points.filter((p) => p.x < this.hull.mark.x && p.y > 0.25 * this.kaiju.height);
    return front.length ? front[Math.floor(Math.random() * front.length)].clone() : this.kaiju.corePos();
  }

  /** The Core gives way: the last beat of a wave before the Kaiju falls. */
  private coreKill(pos: THREE.Vector3) {
    if (this.view?.kaiju) this.view.kaiju.dead = true;
    this.time.hitstop(160);
    this.stats.hitstops++;
    this.impactFrame(pos, DANGER, 1.3, new THREE.Vector3(1, 0.2, 0));
    this.director.shake(1, new THREE.Vector3(1, 0.3, 0));
    this.fxd.play('part_break', pos, { dir: new THREE.Vector3(0.6, 0.5, 0.5).normalize(), scale: 1.6 });
    this.audio.partBreak();
    this.kaiju.playStagger();
    // It stands there a moment with the charges going off all over it.
    this.fxd.squibs(() => this.hide(), 7, 0.75, 0.7 * Math.max(0.7, this.kaiju.height / 12), (i) => this.audio.impact(0.25 + 0.05 * i));
    this.stamp('CORE DESTROYED', '', 'crit');
  }

  /** How this Kaiju attacks right now. What has been torn off it is never what it hits with. */
  private plan(): Attack {
    const v = this.view, k = v?.kaiju, off = (id: string) => !!k?.parts.some((p) => p.id === id && p.broken), odd = (v?.wave_turn ?? 1) % 2 === 1;
    const hurt = !!k && (k.phase2 || k.parts.some((p) => p.broken));
    switch (k?.rig) {
      case 'trench_hound': return off('mandibles') ? { form: 'debris', pose: 'tail', side: 1, color: 0xff8a3a, sound: 'lash' } : { form: 'fissure', pose: 'rear', side: 1, color: 0xff6418, sound: 'quake' };
      case 'ironback': return off('siege_horn') || odd ? { form: 'mortar', pose: 'crouch', side: 1, color: 0xff5a14, sound: 'mortar' } : { form: 'stomp', pose: 'stomp', side: 1, color: 0xff6a1e, sound: 'quake' };
      case 'volt_shrike': return off('storm_wings') ? { form: 'surge', pose: 'surge', side: 1, color: 0x35c8ff, sound: 'thunder' } : { form: 'lance', pose: 'lance', side: 1, color: 0x35c8ff, sound: 'thunder' };
      case 'kraken_zero': return off('leviathan_maw') || off('plasma_crown') ? { form: 'overload', pose: 'chest', side: 1, color: 0xb43cff, sound: 'beam' } : odd || off('disruptor_tentacle') ? { form: 'breath', pose: 'breath', side: 1, color: 0xb43cff, sound: 'beam' } : { form: 'whip', pose: 'whip', side: -1, color: 0xc63cff, sound: 'lash' };
      default: return hurt ? { form: 'cross', pose: 'cross', side: -1, color: 0xff3a16, sound: 'claw' } : { form: 'wave', pose: 'cleave', side: -1, color: 0xff3a16, sound: 'claw' };
    }
  }
  /** Where a strike leaves it: the limb it was swung with, or the ground in front of it. */
  private muzzle(a: Attack): THREE.Vector3 {
    const p = this.kaiju.attack?.muzzle() ?? this.kaiju.eyes();
    if (a.form === 'fissure' || a.form === 'debris' || a.form === 'stomp') p.set(this.walkK.home - 0.55 * this.kaiju.reach, 0.1, p.z * 0.4);
    return p;
  }

  /**
   * First beat of every attack, whatever becomes of it: it coils, what it will hit with lights up, the lane
   * it is coming down is drawn on the pier, and the lens tips up at it.
   */
  private async threat(marks: Mech[], full: boolean): Promise<Attack> {
    const a = this.plan(), prime = marks[0], k = this.kaiju, ms = full ? 600 : 550;
    this.told.push({ kind: 'threat', who: marks.map((m) => m.station!), text: a.form, at: performance.now() });
    this.time.setBase(1);
    this.time.snap();
    this.muster();
    this.kaijuEye = prime.chest;
    k.recover();
    k.hot.color.value.set(a.color).lerp(new THREE.Color(DANGER), a.color === 0x35c8ff || this.view?.kaiju?.rig === 'kraken_zero' ? 0 : 0.35);
    k.attack?.coil(a.pose, ms / 1000 - 0.05, a.side, prime.chest);
    this.director.cut('ots', 1.2, undefined, 9);
    // The lane is seen first, then what is coming down it.
    void this.beat(170).then(() => k.attack?.active && this.director.loom(() => this.kaiju.attack?.muzzle() ?? this.kaiju.eyes()));
    this.audio.threat(ms / 1000);
    const from = new THREE.Vector3(this.walkK.home - 0.6 * k.reach, 0, 0);
    marks.forEach((m, i) => this.pier.mark(i, from, m.pos, m.h));
    // Light and grit are drawn into it as it gathers.
    const ember = this.view?.kaiju?.strain ? STRAIN_LOOK[this.view.kaiju.strain].glow : a.color, s = 0.1 * k.height;
    for (let i = 1; i < 6; i++) void this.beat((ms * i) / 6).then(() => {
      if (!k.attack?.active) return;
      const p = k.attack.muzzle();
      this.vfx.flash(p, a.color, 5 + 3 * i, 0.16);
      this.fxd.sparks.emit(p, { count: 5 + 2 * i, speed: 3 * s, spread: 1, dir: UP_AXIS, life: 0.35, width: 0.03 * s });
      if (a.pose === 'crouch') this.fxd.smoke.emit(p, new THREE.Vector3(0, 3.5 * s, 0), new THREE.Color(0x3a2a24), { size: 0.7 * s, grow: 2.4, life: 0.9, alpha: 0.6, rise: 1, fire: 0.3 });
      this.fxd.colours(p, ember, 0.2 * s, 2);
    });
    await this.beat(ms);
    return a;
  }
  /** Second beat: it lets go. The strikes cross the harbour and stop `short` world units off their marks. */
  private async loose(a: Attack, marks: Mech[], short: number): Promise<Strike[]> {
    const beam = a.form === 'breath' || a.form === 'overload' || a.form === 'lance', strain = this.view?.kaiju?.strain;
    this.told.push({ kind: 'launch', who: marks.map((m) => m.station!), text: a.form, at: performance.now() });
    this.kaiju.attack?.snap(beam ? 0.65 : 0.1);
    this.audio.loose(a.sound);
    this.director.loom(null);
    this.director.cut('guard', 4, marks[0].pos, 11);
    await this.beat(75);
    this.director.shake(0.4, new THREE.Vector3(-1, 0, 0));
    const secs = a.form === 'mortar' ? 0.34 : 0.3;
    let held = 0;
    const out = marks.map((m) => {
      const from = this.muzzle(a), low = a.form === 'fissure' || a.form === 'debris' || a.form === 'stomp' || a.form === 'surge';
      const to = low ? m.pos.setY(0.1) : m.chest, way = to.clone().sub(from).setY(0).length(), limit = Math.max(0.3, 1 - short / Math.max(1, way));
      held = Math.max(held, limit);
      const s = this.throws.launch(a.form, beam ? () => this.muzzle(a) : () => from.clone(), to, secs, { h: m.h, color: a.color, ember: strain ? STRAIN_LOOK[strain].glow : a.color }, limit, a.side);
      return s;
    });
    if (strain === 'armored') this.fxd.ring(this.muzzle(a).setY(0.12), 0.8 * this.kaiju.height, 0.45, 0xb9c4cc);
    if (strain === 'emp') for (const m of marks) this.moves.arc(() => this.muzzle(a), () => m.pos, 0.3);
    await this.beat(secs * 1000 * held);
    return out;
  }
  /** Whatever is still up of an attack comes down. */
  private standDown() {
    this.kaiju.attack?.stop();
    this.director.loom(null);
    this.pier.release();
    for (const s of this.throws.flying) s.end();
  }
  /** It hits the pier: rubble, the harbour thrown up over the edge, the rain blown out in a ring, a hole. */
  private wreck(at: THREE.Vector3, h: number, a: Attack) {
    const p = at.clone().setY(0.12), sea = new THREE.Color(0xa9bfcc);
    this.fxd.chunks.emit(p, { count: 16, speed: 4.2 * h, dir: UP_AXIS, spread: 0.65, size: 0.16 * h, life: 1.8 });
    this.fxd.fireball(p, 0.4 * h, UP_AXIS);
    this.fxd.sparks.emit(p, { count: 34, speed: 6 * h, dir: UP_AXIS, spread: 0.8, life: 0.7, width: 0.018 * h });
    for (const [x, z, k] of [[-0.6, 2.3, 1], [0.7, -2.4, 0.85], [1.5, 1.7, 0.6]]) for (let i = 0; i < 20; i++) {
      const v = new THREE.Vector3((Math.random() - 0.5) * 0.5, 1.6 + 4.6 * Math.random(), (Math.random() - 0.5) * 0.5).multiplyScalar(h * k);
      this.fxd.smoke.emit(p.clone().add(new THREE.Vector3(x * h, 0, z * h)), v, sea, { size: 0.075 * h * k, grow: 4, life: 0.6 + 0.4 * Math.random(), alpha: 0.3, rise: -3.4 * h * k });
    }
    this.fxd.ring(p, 3.4 * h, 0.45, 0xb9c8d4);
    this.needles.blast(p);
    this.pier.scar(at, 2.5 * h, a.color);
    this.audio.landed();
    this.scenery.thud(1);
    this.director.thud(1);
  }
  private marks(targets: (number | null)[]): Mech[] {
    return targets.some((t) => t == null) ? this.squad.standing : targets.map((t) => this.squad.of(t)).filter((m): m is Mech => !!m);
  }

  /**
   * Chapter one: an attack that was stopped, in the style of whoever stopped it. The shield takes it, the
   * jets carry its prey out from under it, the blades knock it aside, the guns shoot it down before it lands.
   */
  private async defend(e: GameEvent, special: boolean, full: boolean) {
    const prime = this.marks([e.target])[0] ?? this.squad.standing[0];
    const cast = this.cast(e);
    const hero = cast[0] ?? prime;
    if (!prime || !hero) return;
    const verb: keyof typeof DEFENSE = e.defense ?? 'interrupt';
    const marks = this.marks([e.target]), early = verb === 'interrupt';
    // It comes for them first. The guns stop it before it lets go; the rest meet it in the air.
    const a = await this.threat(marks, full), strikes = early ? [] : await this.loose(a, marks, 1.9 * prime.h);
    // From behind the guns, so the shot is seen all the way up.
    if (early) this.director.cut('ots', 3.4, undefined, 9);
    this.barkOf(hero, 'defend_block');
    this.told.push({ kind: 'clash', who: [hero.station!], text: verb, at: performance.now() + (full ? 1 : 0) });
    if (full) await this.cutIn(cast.length ? cast : [prime], cast.length > 1 ? DEFENSE[verb].stamp : special ? SHOUT[hero.station!].special : DEFENSE[verb].shout, 'TAG DEFENSE');
    else {
      this.strip(cast.length ? cast : [prime], 1300);
      this.time.hitstop(110);
    }
    if (!early) this.director.hero('hero_block', 3.2, () => [{ pos: hero.pos, h: hero.h }], () => this.kaiju.eyes(), 9);
    else this.follow([hero], () => this.kaiju.eyes(), 3.2);
    // Still looking up at something reared to its full height.
    this.director.loom(early ? () => this.kaiju.eyes() : null, 0.5);
    this.heavy();
    // The others who put something into it keep its head down while the hero works.
    cast.slice(1, 4).forEach((m, i) => void this.beat(80 + i * 90).then(() => {
      const at = this.kaiju.eyes();
      m.aimAt(at);
      m.rig.recoil(0.3);
      this.moves.rail(i, m.chest, at);
      this.fxd.play('melee_clash', at, { dir: new THREE.Vector3(-0.6, 0.4, 0.6).normalize(), scale: 0.35 });
    }));
    if (verb === 'shield_block') await this.shieldBlock(hero, prime, strikes);
    else if (verb === 'jet_evade') await this.jetEvade(hero, prime, strikes, a);
    else if (verb === 'counter_slash') await this.counterSlash(hero, prime, strikes);
    else await this.interrupt(hero, a);
    this.standDown();
    this.kaijuEye = null;
    await this.outcome(DEFENSE[verb].stamp, e.target == null ? 'WHOLE SQUAD COVERED' : hero === prime ? '' : `${prime.name} IS SAFE`, 'good', full);
    this.retreat([hero, prime, ...cast]);
    hero.power.burn(0);
  }

  private async shieldBlock(guard: Mech, prime: Mech, strikes: Strike[]) {
    const h = guard.h, goal = prime.pos, back = new THREE.Vector3(-1, 0, 0);
    // In front of its mate, and to the side the lens is not on, so both are in the picture.
    if (guard !== prime) guard.go(goal.x + 1.0 * h, goal.z + (goal.z < -0.4 ? -1 : 1) * 0.3 * h, 0.24, { hop: 0.12 * h, ease: 'out' });
    guard.rig.setBrace(true);
    guard.rig.setRaise(1);
    // The shield leaves the arm and slams its field down between them and it.
    this.shielding = guard;
    this.wall.ripple();
    this.audio.weapon('aegis', 0.26);
    await this.beat(215);
    const steel = () => (guard.shieldAt() ?? guard.anchor('socket_weapon_l')).add(new THREE.Vector3(0.12 * h, 0, 0));
    for (const s of strikes) s.run(s.along(steel()), 0.07);
    this.audio.preImpact();
    await this.beat(75);
    const at = steel();
    for (const s of strikes) s.split(at);
    this.pier.release();
    this.shielding = guard;
    this.wall.impact(at, false, 1);
    this.impactFrame(at, AEGIS_CYAN, 0.9, back);
    this.freeze();
    this.director.shake(0.6, back);
    this.director.thud(1);
    this.audio.weaponHit('aegis');
    this.audio.gong();
    this.audio.grind(0.3);
    this.fxd.play('melee_clash', at, { dir: new THREE.Vector3(0.5, 0.5, 0.7).normalize(), scale: 0.6 });
    const grapple = this.fxd.play('shield_grapple', at, { dir: new THREE.Vector3(0.3, 0.6, 0.75).normalize(), scale: 0.45, seconds: 0.2 });
    // Its heels give ground…
    const p = guard.pos;
    guard.go(p.x - 0.3 * h, p.z, 0.3, { skid: true });
    for (let i = 0; i < 4; i++) {
      grapple.move(steel());
      await this.beat(45);
    }
    grapple.stop();
    this.shielding = null;
    // …and it throws the thing off.
    guard.power.burn(0.8);
    guard.rig.setBrace(false);
    guard.rig.setRaise(0);
    guard.rig.strike('ram');
    this.fxd.ring(steel(), 5, 0.4, AEGIS_CYAN);
    this.audio.perfectBlock();
  }

  private async jetEvade(jet: Mech, prime: Mech, strikes: Strike[], a: Attack) {
    const h = jet.h, goal = prime.pos;
    // Out along the line, away from the middle, where there is room.
    const way = goal.z < 0 ? -1 : 1;
    if (jet !== prime) jet.go(goal.x - 0.2 * h, goal.z - way * 0.75 * h, 0.22, { hop: 0.35 * h, ease: 'both' });
    await this.beat(jet === prime ? 90 : 200);
    // The shove, a heartbeat before it arrives.
    this.audio.weaponHit('thrusters');
    this.vfx.flash(jet.chest, jet.liv.visor, 26, 0.4);
    this.fxd.plume(jet.anchor('socket_dorsal'), new THREE.Vector3(-0.7, 0.2, -way * 0.6), 5, 0.22, new THREE.Color(0x9fb0ba), 0.22, 0.5, 0.8);
    this.fxd.sparks.emit(jet.anchor('socket_dorsal'), { count: 26, speed: 7 * h, dir: new THREE.Vector3(-0.6, 0.1, -way * 0.8), spread: 0.25, life: 0.35, width: 0.02 * h });
    prime.go(goal.x - 0.5 * h, goal.z + way * 1.9 * h, 0.4, { hop: 0.55 * h, ease: 'out' });
    if (jet !== prime) jet.go(goal.x - 0.7 * h, goal.z + way * 1.0 * h, 0.44, { hop: 0.9 * h, ease: 'out' });
    await this.beat(70);
    for (const s of strikes) s.run(1, 0.11);
    this.audio.preImpact();
    await this.beat(120);
    // Empty ground, and what was meant for it.
    for (const s of strikes) s.end();
    this.pier.release();
    this.wreck(goal, h, a);
    this.freeze();
    this.impactFrame(goal.clone().setY(0.4 * h), jet.liv.visor, 0.7, new THREE.Vector3(0, 0, way));
    this.fxd.plume(goal.clone().setY(0.1), UP_AXIS, 4, 0.45, new THREE.Color(0x17181c), 0.5, 0.7, 2);
    this.director.shake(0.6, UP_AXIS);
    await this.beat(230);
  }

  private async counterSlash(blade: Mech, prime: Mech, strikes: Strike[]) {
    const h = blade.h, goal = prime.pos;
    for (const b of blade.blades) b.ignite(2.4);
    // In to meet it, ahead of whoever it was meant for.
    blade.go(goal.x + 1.0 * h, goal.z + (goal.z < -0.4 ? -1 : 1) * 0.3 * h, 0.36, { hop: 0.25 * h, ease: 'both' });
    blade.rig.strike('uppercut');
    this.audio.weapon('blade_arm', CONTACT_MS / 1000);
    await this.beat(CONTACT_MS - 90);
    const at = blade.chest.add(new THREE.Vector3(0.7 * h, 0.35 * h, 0));
    for (const s of strikes) s.run(s.along(at), 0.085);
    await this.beat(90);
    for (const s of strikes) s.cleave(at);
    this.pier.release();
    const up = new THREE.Vector3(0.6, 0.8, 0);
    this.freeze();
    this.impactFrame(at, blade.liv.ui, 0.7, up);
    this.cuts.cut('parry', at, 3.1 * h, this.plasma(blade));
    this.fxd.sparks.emit(at, { count: 30, speed: 24 * (h / 4), dir: up, spread: 0.3, life: 0.5, width: 0.05 });
    this.audio.weaponHit('blade_arm');
    this.audio.impact(0.9);
    this.director.shake(0.7, up);
    for (const s of [1, -1]) this.fxd.play('melee_clash', at.clone().add(new THREE.Vector3(0, 0, s * 0.25 * h)), { dir: new THREE.Vector3(0.4, 0.6, s * 0.7).normalize(), scale: 0.3 });
    this.audio.slash();
    await this.beat(260);
  }

  private async interrupt(gun: Mech, a: Attack) {
    const jaws = () => this.kaiju.eyes();
    // It is still wound up, everything in it alight, when the shot arrives.
    await this.assault(gun, jaws, true);
    const lit = this.kaiju.attack?.muzzle() ?? jaws();
    this.kaiju.attack?.stop();
    this.director.loom(null);
    this.pier.release();
    // What it had gathered bursts out of it and is gone.
    const s = 0.1 * this.kaiju.height;
    this.fxd.sparks.emit(lit, { count: 46, speed: 13 * s, dir: UP_AXIS, spread: 1, life: 0.6, width: 0.05 * s });
    this.fxd.colours(lit, a.color, 0.45 * s, 7);
    this.vfx.flash(lit, a.color, 40, 0.3);
    this.audio.emp();
    const at = jaws();
    this.freeze();
    this.impactFrame(at, gun.liv.ui, 0.95, gun.station === 'bridge' ? new THREE.Vector3(0, -1, 0) : new THREE.Vector3(1, 0.3, 0));
    this.fxd.play('melee_clash', at, { dir: new THREE.Vector3(-0.6, 0.5, 0.6).normalize(), scale: 1.1 });
    this.fxd.fireball(at, 0.9, UP_AXIS);
    this.kaiju.hit(null, 0.9, gun.pos);
    this.kaiju.playStagger(1);
    this.audio.impact(1);
    this.director.shake(0.7);
    await this.beat(240);
  }

  /** Chapter three: it got through, onto that mech itself. `done` collects the events shown on the way. */
  private async punish(e: GameEvent, events: GameEvent[], full: boolean, done: Set<GameEvent>) {
    const drill = e.type === 'simulated_hit';
    const marks = this.marks(drill ? [e.target] : e.targets);
    const prime = marks[0] ?? this.squad.standing[0];
    if (!prime) return;
    const h = prime.h, back = new THREE.Vector3(-1, 0, 0);
    const a = await this.threat(marks, full), strikes = await this.loose(a, marks, 0.25 * h);
    this.pier.release();
    for (const x of strikes) x.end();
    this.heavy();
    if (!drill) this.wreck(prime.pos, h, a);
    for (const m of marks) {
      const chest = m.chest;
      m.rig.recoil(1);
      this.fxd.play('melee_clash', chest, { dir: new THREE.Vector3(-0.6, 0.5, 0.7).normalize(), scale: drill ? 0.3 : 0.6 });
      if (drill) {
        // A hologram's claws go straight through: light, noise, and nothing lost.
        this.vfx.flash(chest, AEGIS_CYAN, 30, 0.4);
        this.fxd.ring(m.pos.setY(0.1), 2.5, 0.5, 0x35c8ec);
        continue;
      }
      const p = m.pos;
      m.go(p.x - 1.7 * h, p.z, 0.6, { ease: 'out', skid: true });
      this.fxd.squib(chest, new THREE.Vector3(-0.3, 0.7, 0.4), 0.55);
      this.fxd.fireball(chest, 0.52 * h, back);
      this.vfx.flash(chest, DANGER, 24, 0.3);
    }
    const chest = prime.chest;
    if (drill) {
      this.impactFrame(chest, AEGIS_CYAN, 0.6, back);
      this.freeze(110);
      this.director.shake(0.35, back);
      this.audio.emp();
      await this.beat(200);
      await this.outcome('SIMULATED HIT', `NO ${HEART} LOST`, 'gold', full);
      return;
    }
    this.barkOf(prime, 'hit_downed');
    this.impactFrame(chest, DANGER, 1.1, back);
    this.hud.flash('rgba(255,30,10,0.4)', 420);
    this.director.shake(0.9, back);
    this.director.thud(1);
    this.audio.hullHit(1);
    this.freeze();
    // Hearts go with the blow, not with the clock running out.
    for (const x of events) if ((x.type === 'plates_changed' || x.type === 'mech_downed') && !done.has(x) && marks.some((m) => m.pilot === x.pilot)) {
      done.add(x);
      this.handle(x);
    }
    this.hud.cut.strip(marks.map((m) => ({ station: m.station!, name: m.name, mood: m.down ? 'down' as const : 'hurt' as const })), 1500);
    await this.beat(300);
    const down = marks.filter((m) => m.down);
    const left = prime.plates;
    // Magma burns the magazine too.
    const burnt = events.filter((x) => x.type === 'ammo_scorched' && marks.some((m) => m.pilot === x.pilot));
    for (const x of burnt) done.add(x);
    const ash = burnt.length ? `-${burnt[0].count} AMMO` : '';
    if (marks.length > 1) await this.outcome('SQUAD HIT!', down.length ? `${down.map((m) => m.name).join(' + ')} DOWN` : `${this.catalog.balance.rampage_plates} ${HEART} LOST EACH${ash && ` · ${ash}`}`, 'bad', full);
    else await this.outcome(hitLine(prime.name, down.length ? 0 : left), down.length ? 'NEEDS A REBOOT' : ash, 'bad', full);
  }

  /** Sandbox: play one effect slot where it belongs. */
  testVfx(slot: VfxSlot) {
    const m = this.squad.on('aegis') ?? this.squad.mechs[0];
    if (!m) return;
    const lens = new THREE.Vector3(-0.8, 0.4, 0.3).normalize();
    if (slot === 'melee_clash') this.fxd.play(slot, this.kaiju.corePos().add(new THREE.Vector3(-2.5, 1, 1.5)), { dir: lens });
    else if (slot === 'shield_grapple') this.fxd.play(slot, m.anchor('socket_weapon_l'), { dir: lens, seconds: 0.45, scale: 0.45 });
    else if (slot === 'part_break') this.fxd.play(slot, this.kaiju.partPos(0), { dir: lens });
    else if (slot === 'chest_cannon') this.fxd.play(slot, m.chest, { dir: new THREE.Vector3(1, 0, 0), scale: 0.4 });
    else this.groundBurst(this.kaiju.group.position, 1);
  }

  private settleStance() {
    this.standDown();
    this.vfx.endCharges(new Set(), false);
    for (const m of this.squad.mechs) if (m.up) m.calm();
    this.kaijuEye = null;
    this.locks.clear();
  }

  /** The kill shot: every mech still standing opens its reactor, and the beams meet in the Core. */
  private async cannonBeat(events: GameEvent[]) {
    this.stats.climaxes++;
    this.stats.cannons++;
    const v = this.view;
    if (v) v.phase = 'turn_climax';
    const budget = Math.max(3300, (this.timer.climax?.budget_ms ?? 6600) - 200);
    const k = Math.min(1, budget / 4200);
    const guns = this.squad.standing;
    this.time.setBase(1);
    this.time.snap();
    for (const m of guns) {
      m.rig.setCoil(0);
      m.aimAt(this.kaiju.corePos());
      m.rig.setFiring(1);
      m.surge = 2;
    }
    this.dimTarget = 0.6;
    this.director.cut('cannon', 0.75, undefined, 12);
    this.audio.chestCannon();
    // The slam sits 0.45 s into the sound, after its silence.
    await wait(CANNON_CHARGE * 1000 - 90);
    this.director.cut('ots_wide', 2.6 * k + 0.4, undefined, 13);
    await wait(90);
    const core = this.kaiju.corePos();
    const travel = core.clone().sub(this.squad.centre()).normalize();
    this.chargeAt = 0;
    // A short Kaiju is shot from close by: the same light there would fill the picture.
    const near = THREE.MathUtils.clamp(this.seat.dk / 30, 0.35, 1);
    this.shots = guns.map((mech, i) => ({ mech, beam: this.beams[i] }));
    for (const { mech, beam } of this.shots) {
      beam.fire(new THREE.Color(mech.liv.ui), 1.35, near);
      this.fxd.play('chest_cannon', mech.chest, { dir: core.clone().sub(mech.chest).normalize(), scale: (0.24 * near) / Math.sqrt(guns.length) });
      this.vfx.flash(mech.chest, mech.liv.ui, 20 / guns.length, 1.2);
      mech.rig.recoil(0.7);
    }
    this.director.rumble(1, 1.25);
    // Where they meet: white heat, and molten metal thrown on through and back along the beams.
    for (let i = 0; i < 14; i++) {
      setTimeout(() => {
        this.fxd.sparks.emit(core, { count: 34, speed: 30, dir: i % 2 ? travel : travel.clone().negate(), spread: 0.7, life: 0.8, width: 0.08 });
        if (i % 2 === 0) this.fxd.plume(core.clone().addScaledVector(travel, 2.5), travel, 4, 1.6, new THREE.Color(0x16171b), 0.62, 0.9, 2.6);
      }, i * 83);
    }
    this.vfx.flash(core, 0xfff4e6, 70, 1.3);
    this.impactFrame(core, 0xffffff, 1.3 * near, travel);
    this.director.shake(1, travel);
    this.time.hitstop(135);
    this.stats.hitstops++;
    this.hud.bar.hit('core', 0);
    this.hitVisual('core', 12, this.squad.centre());
    this.stamp('SQUAD CONVERGENCE', `${guns.length} ${guns.length === 1 ? 'BEAM' : 'BEAMS'} ON THE CORE`, 'impact');
    await wait(1200 * k);
    this.coreKill(core);
    this.dimTarget = 0;
    const mine = new Set(['turn_resolving', 'chest_cannon_fired', 'core_destroyed']);
    for (const e of events) {
      if (mine.has(e.type)) continue;
      const hold = this.handle(e);
      if (hold) await wait(Math.min(hold, 1500));
    }
    await wait(450 * k);
    this.settleStance();
    this.kaiju.setWindup(0);
    this.stats.acks++;
    this.conn.send({ type: 'climax_complete', turn: events[0].turn });
  }

  // ------------------------------------------------------------------ deferred visuals

  /** `icons`: how many slots this blow filled. It sets the size of the hit; no number is shown. */
  private hitVisual(key: number | 'core', icons: number, by: THREE.Vector3, share = 1) {
    const pos = this.skin(this.posOf(key), by);
    const from = by.clone().setY(pos.y);
    // Sparks come back off the armour, towards the blade and the lens.
    const back = from.clone().sub(pos).normalize().add(new THREE.Vector3(-0.3, 0.5, 0.3)).normalize();
    const force = Math.min(1, icons / 9);
    this.fxd.play('melee_clash', pos, { dir: back, scale: (0.7 + 0.7 * force) * share });
    this.kaiju.hit(key === 'core' ? null : key, Math.min(1, icons / 9), from);
  }

  /** `icons` worth of health goes off the bar, on this frame. */
  private bite(key: number | 'core' | null, icons: number) {
    const b = this.view?.active_buckets.find((x) => (key === 'core' ? x.kind === 'core' : x.kind === 'part' && x.part === key));
    if (key != null && b) this.hud.bar.hit(key, Math.max((this.hud.bar.shown.get(key) ?? 1) - icons / Math.max(1, b.total), b.cleared ? 0 : 1 - b.filled / Math.max(1, b.total)));
  }

  private breakVisual(e: GameEvent) {
    const cin = this.catalog.balance.cinematics;
    const p = this.part(e.part);
    if (p) p.broken = true;
    this.hud.bar.hit(e.part, 0);
    const pos = this.kaiju.breakPart(e.part, this.squad.centre()) ?? this.kaiju.partPos(e.part);
    this.stats.partBreaks++;
    this.time.hitstop(Math.min(CONTACT_STOP, cin.hitstop_break_ms));
    this.stats.hitstops++;
    this.impactFrame(pos, AMBER, 0.85, new THREE.Vector3(1, 0.2, 0));
    this.director.shake(0.9, new THREE.Vector3(1, 0.3, 0));
    this.fxd.play('part_break', pos, { dir: new THREE.Vector3(0.5, 0.7, 0.5).normalize(), scale: 1 });
    const part = e.part as number;
    this.fxd.smoulder(() => this.kaiju.partPos(part), 3, this.kaiju.height / 10);
    this.vfx.endCharges(new Set(this.view?.kaiju?.parts.filter((x) => x.active && !x.broken).map((x) => x.index) ?? []), true);
    this.audio.partBreak();
    this.audio.creature('break');
    if (!this.inClimax) this.stamp('PART BREAK', severed(p?.name), 'impact');
    this.voice.say('part_broken');
  }

  /** Apply one event to the display state and fire its effects. Returns ms to hold, if any. */
  private handle(e: GameEvent): number | void {
    const v = this.view;
    if (!v) return;
    const k = v.kaiju;
    switch (e.type) {
      case 'phase_changed':
        v.phase = e.phase;
        this.applyPhase();
        return;
      case 'appearance_updated':
        v.appearance = e.appearance;
        this.syncSquad();
        return;
      case 'run_started':
        this.shownPassive.clear();
        this.hud.title('ALL MECHS', 'LAUNCH', 2200);
        this.audio.roar(0.6);
        return;
      case 'wave_started': {
        const fresh = this.waveViews.get(e.wave);
        if (fresh) v.kaiju = structuredClone(fresh);
        v.wave = e.wave;
        if (this.next) {
          this.showBuckets(this.next);
          v.wave_index = this.next.wave_index;
        }
        this.hud.bar.settle({ ...v, active_buckets: [] });
        this.clearStaged();
        this.reboots = [];
        this.stormK = 0;
        return;
      }
      case 'turn_started':
        v.wave_turn = e.wave_turn;
        if (this.next) this.showBuckets(this.next);
        this.hud.bar.settle(v);
        this.lastTick = -1;
        v.rampage = !!e.rampage;
        this.kaiju.setWindup(0);
        this.kaiju.recover();
        for (const m of this.squad.mechs) if (m.up) m.calm();
        if (e.rampage) {
          this.hud.title('RAMPAGE', 'EVERY MECH IS A TARGET', 2400, 'red');
          this.kaiju.playRoar();
          this.audio.roar(1);
        }
        return;
      case 'part_broken':
        this.director.cut('part_break', 1.1, this.kaiju.partPos(e.part), 17);
        this.breakVisual(e);
        return 1100;
      case 'core_exposed': {
        if (k) k.core_exposed = true;
        // Usually it has had its own shot already, at the end of the climax that opened it.
        if (this.kaiju.core?.open) return;
        this.eject();
        this.moved.reveals++;
        this.stamp('CORE EXPOSED', 'SHATTER TO EXECUTE!', 'crit');
        this.voice.say('core_exposed');
        return;
      }
      case 'stage_unlocked':
        this.audio.partBreak();
        this.stats.unlocks++;
        return;
      case 'bucket_cleared':
        if (e.kind === 'danger') {
          this.audio.perfectBlock();
          const m = this.squad.on('aegis') ?? this.squad.of(e.by);
          if (m) this.vfx.flash(m.anchor('socket_weapon_l'), AEGIS_CYAN, 10, 0.35);
        } else this.audio.stageChime(8);
        return;
      case 'core_shattered':
        // After the card that did it has been staged, so its own streak lands too.
        queueMicrotask(() => this.shatterCore());
        return;
      case 'special_ready':
        this.audio.cannonReady();
        return;
      case 'passive_fired': {
        const m = this.squad.of(e.pilot);
        if (!m) return;
        this.stats.passives++;
        const text = passiveToast(e as any, this.name(e.ally).toUpperCase());
        this.popup(m.head, text, 'perk', true, m.liv.ui);
        if (e.ally != null) {
          const to = this.squad.of(e.ally);
          if (to) this.moves.arc(() => m.chest, () => to.chest, 0.3);
          this.barkOf(m, 'support_reboot');
          this.audio.feedAlly();
        }
        if (isSim(v) && !this.shownPassive.has(e.pilot)) {
          this.shownPassive.add(e.pilot);
          this.stamp(text, `${this.name(e.pilot)} · YOUR PASSIVE FIRED`, 'parry');
        }
        return;
      }
      case 'actions_granted':
        for (const m of this.squad.standing) this.popup(m.head, `+${e.count} ACTION`, 'heal', true);
        this.audio.stageChime(8);
        return;
      case 'reboot_ping':
        this.telegraph.ping(e.pilot);
        this.audio.cannonReady();
        return;
      case 'emergency_reload':
        this.stamp('EMERGENCY RELOAD', `${this.name(e.pilot)} · -1 ${HEART}`, 'redline');
        {
          const m = this.squad.of(e.pilot);
          if (m) this.fxd.plume(m.anchor('socket_dorsal'), UP_AXIS, 7, 0.4, new THREE.Color(0x7f8c99), 0.4);
        }
        this.audio.vent();
        return;
      case 'all_clear':
        this.hud.flash('rgba(255,209,102,0.5)', 500);
        this.audio.perfectBlock();
        return;
      case 'plates_changed': {
        const p = v.pilots[e.pilot], m = this.squad.of(e.pilot);
        if (p) p.plates = e.plates;
        if (!m) return;
        m.plates = e.plates;
        if (e.delta && !this.inClimax) this.popup(m.head, `${e.delta > 0 ? '+' : ''}${e.delta} ${HEART}`, e.delta > 0 ? 'heal' : 'hull', true);
        m.rig.setDamage(damageOf(v, e.pilot));
        return;
      }
      case 'mech_downed': {
        const p = v.pilots[e.pilot], m = this.squad.of(e.pilot);
        if (p) p.downed = true;
        if (!m) return;
        m.setDown(true);
        this.fxd.plume(m.chest, UP_AXIS, 8, 0.5, new THREE.Color(0x17181c), 0.7, 0.8, 2.6);
        this.audio.vent();
        if (!this.inClimax) this.stamp('MECH DOWN', `${this.name(e.pilot)} NEEDS A REBOOT`, 'redline');
        return;
      }
      case 'mech_rebooted': {
        const p = v.pilots[e.pilot], m = this.squad.of(e.pilot);
        if (p) p.downed = false;
        if (!m) return;
        m.setDown(false);
        this.vfx.flash(m.chest, AEGIS_CYAN, 30, 0.6);
        this.fxd.ring(m.pos.setY(0.1), 2.6, 0.6, AEGIS_CYAN);
        if (v.phase === 'combat_turn') this.reboots.push(e);
        this.stamp('SYSTEMS ONLINE', `${this.name(e.pilot)} · BACK IN THE FIGHT`, 'parry');
        this.audio.cannonReady();
        this.voice.say('mech_reboot');
        return;
      }
      case 'last_plate':
        this.voice.say('last_plate');
        return;
      case 'phase2_triggered':
        if (k) k.phase2 = true;
        this.stormK = 1;
        this.kaiju.setEnraged(true);
        this.kaiju.playRoar();
        this.audio.roar(1);
        this.audio.emp();
        this.director.cut('kaiju_low', 1.6, undefined, 10);
        this.director.shake(0.8);
        this.fxd.plume(this.kaiju.corePos(), undefined, 10, 1.6, new THREE.Color(0x1a1012), 0.5, 0.6);
        this.groundBurst(this.kaiju.group.position, 1);
        this.impactFrame(this.kaiju.corePos(), DANGER, 1, new THREE.Vector3(-1, 0, 0));
        this.hud.title('PHASE 2', 'EMP ROAR', 2400, 'red');
        return 1500;
      case 'relic_gained': {
        const r = this.catalog.relics.relics[e.relic];
        if (r && v.phase !== 'war_room') {
          this.hud.title(r.name, r.text.toUpperCase(), 2200, 'gold');
        }
        return;
      }
      case 'slots_filled': {
        // Blade Arm's opening cut, as the squad comes down. Everything else is told with its card.
        const f = e.via === 'sector' && e.pilot != null ? (e.fills as Fill[])[0] : null;
        if (!f || !this.next || v.phase !== 'combat_turn') return;
        this.showBuckets(this.next);
        const key = f.kind === 'core' ? 'core' as const : f.part!, m = this.squad.of(e.pilot);
        this.hud.title('VANGUARD STRIKE', this.name(e.pilot).toUpperCase(), 1300, 'gold');
        this.audio.weapon('blade_arm', 0.3);
        setTimeout(() => {
          const at = this.skin(this.posOf(key), this.squad.centre());
          if (m) this.cuts.cut('slash', at, 2.9 * m.h, this.plasma(m));
          this.audio.weaponHit('blade_arm');
          this.hitVisual(key, 3, this.squad.centre());
          this.audio.impact(0.6);
          this.bite(key, 1);
          this.freeze(90);
        }, 260);
        return 700;
      }
      case 'sector_fired': {
        // Dock shells going up beside it, or a salvo from orbit across everything still open.
        const salvo = e.sector === 'comms_array';
        this.stats.sectorFired++;
        this.hud.title(salvo ? 'ORBITAL LOCK' : 'LIVE ORDNANCE', salvo ? 'SUPPORT SALVO — 1 ICON ON EVERY TARGET' : 'DOCK SHELLS HIT A 2ND TARGET', 1700, 'gold');
        const n = salvo ? 5 : 2;
        // The orbital salvo is damage of its own; the dock shells came off a card and land with it.
        const struck = salvo ? v.active_buckets.filter((b) => !b.cleared && (b.kind === 'core' || b.kind === 'part')).map((b) => (b.kind === 'core' ? 'core' as const : b.part!)) : [];
        if (salvo && this.next) this.showBuckets(this.next);
        for (let i = 0; i < n; i++) setTimeout(() => {
          if (this.layout !== 'battle' || !this.kaiju.group.visible) return;
          const at = this.hide();
          if (salvo) this.moves.strike(at);
          this.fxd.fireball(at, salvo ? 1.1 : 0.8);
          this.audio.impact(0.6);
          if (!i) for (const key of struck) this.bite(key, 1);
          this.director.shake(0.3);
        }, 160 * i);
        return salvo ? 1300 : undefined;
      }
      case 'card_frozen':
      case 'ice_shattered': {
        const m = this.squad.of(e.pilot), ice = e.type === 'card_frozen';
        if (!m) return;
        this.popup(m.head, ice ? 'CARD FROZEN' : 'ICE SHATTERED', 'perk', true, STRAIN.cryo.ui);
        this.fxd.plume(m.chest, UP_AXIS, ice ? 3 : 8, 0.5, new THREE.Color(0xbfefff), 0.35);
        if (!ice) this.audio.stageChime(5);
        return;
      }
      case 'ammo_scorched': {
        const m = this.squad.of(e.pilot);
        if (m && !this.inClimax) this.popup(m.head, `-${e.count} AMMO`, 'hull', true);
        return;
      }
      case 'icons_scrambled':
        this.stats.scrambles++;
        this.hud.zap();
        this.hud.title('EMP SCRAMBLE!', 'WEAK POINTS WANT NEW ICONS', 1500);
        this.audio.emp();
        this.vfx.flash(this.kaiju.corePos(), STRAIN_LOOK.emp.glow, 30, 0.4);
        if (this.next) this.showBuckets(this.next);
        return;
      case 'run_ended':
        // Victory has had its brass already, with the drone shot.
        if (!e.victory) this.audio.fanfare(false);
        this.voice.say(e.victory ? 'victory' : 'defeat');
        return;
    }
  }

  // ------------------------------------------------------------------ frame loop

  /** Who is aiming at whom, drawn in light: the Kaiju's lasers, the crew's own aim, and the beacons. */
  private aimLines(dtReal: number, v: TvStateView | null, on: boolean, remaining: number | null) {
    const lasers: Laser[] = [], aims: Aim[] = [];
    if (on && v?.phase === 'combat_turn' && !this.director.inShot && !this.scrambling) {
      const k = this.timer.total_ms > 0 && remaining !== null ? 1 - remaining / this.timer.total_ms : 0;
      const eyes = this.kaiju.eyes();
      for (const b of v.active_buckets) {
        if (b.kind !== 'danger' || b.cleared) continue;
        const prey = b.target == null ? this.squad.standing : [this.squad.of(b.target)];
        for (const m of prey) if (m?.up) lasers.push({ from: eyes, to: m.chest, k });
      }
      for (const m of this.squad.standing) if (m.aim) aims.push({ from: m.chest, to: m.aim, color: m.liv.ui });
    }
    const fallen = this.layout === 'battle' && !this.deploying ? this.squad.mechs.filter((m) => m.down).map((m) => ({ pilot: m.pilot, at: m.pos, h: m.h })) : [];
    this.telegraph.update(dtReal, lasers, aims, fallen);
  }

  /** `combatTimeScale` as the arena feels it this frame (0 while the picture is frozen). */
  private worldScale = 1;
  private wasSlow = false;
  private launched = new Set<Mover>();
  private sceneMid = new THREE.Vector3();
  private frame() {
    const now = performance.now();
    const dtReal = Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    this.stats.frames++;
    if (dtReal > 0) this.fps += (1 / dtReal - this.fps) * 0.05;
    if (this.sharp && !this.deploying && !document.hidden) {
      const ratio = this.sharp.frame(dtReal);
      if (ratio !== null) {
        this.renderer.setPixelRatio(ratio);
        // The same picture, only sharper or softer: nobody on the field has to move for that.
        this.fx.setSize(this.root.clientWidth || window.innerWidth, this.root.clientHeight || window.innerHeight);
      }
    }
    const scale = this.time.update(dtReal);
    const v = this.view;
    const battle = this.layout === 'battle';
    // One clock for the whole arena. It stops dead with a hit, an ink frame, a lesson or a pause; the
    // tactical display, the pings and the Commander stay on real time.
    const ink = this.fx.impact.frame;
    const still = battle && (this.time.frozen || (ink >= 0 && ink <= 2) || !!this.timer.teaching || (!DEMO && this.timer.paused));
    this.worldScale = still ? 0 : scale;
    const dt = dtReal * this.worldScale;
    this.sceneMs += dt * 1000;
    if (this.beats.length) {
      const due = this.beats.filter((b) => b.at <= this.sceneMs);
      this.beats = this.beats.filter((b) => b.at > this.sceneMs);
      for (const b of due) b.go();
    }
    if (battle && this.wasSlow && this.time.scale > 0.9) this.audio.timeSnap();
    this.wasSlow = battle && this.time.scale < 0.5;
    const steps = this.clock12.tick(dt);
    const holding = battle && v?.phase === 'chest_cannon';
    const combat = battle && !!v && (v.phase === 'combat_turn' || v.phase === 'turn_climax' || holding);

    // Turn clock.
    let remaining: number | null = this.timer.remaining_ms;
    if (remaining !== null && !this.frozenClock) remaining = Math.max(0, remaining - (now - this.timerAt));
    this.driveBriefing();
    // The map is up from the moment the doors are shut on the last fight until the next one is announced.
    this.showMap(!!v?.war && !this.deploying && (v.phase === 'war_room' || (v.phase === 'wave_outro' && !this.falling)));
    if (v && this.map.on) this.map.update(v, this.timer, remaining, this.connected, this.crew);
    this.voice.update();
    if (v) this.brief.update(v, this.recon, this.connected, this.catalog.campaign.strains);
    if (this.aloft && now >= this.rotorAt) {
      this.rotorAt = now + 6000;
      this.audio.rotor(6.4);
    }
    if (this.lesson && (now >= this.lesson.until || (now - this.lesson.from > 400 && !this.timer.teaching))) {
      this.lesson = null;
      this.hud.teach(null);
    }
    if (v?.phase === 'combat_turn' && remaining !== null) {
      const p = this.timer.total_ms > 0 ? 1 - remaining / this.timer.total_ms : 0;
      this.kaiju.setWindup(Math.min(1, Math.max(0, p)));
      const s = Math.ceil(remaining / 1000);
      if (s <= 5 && s !== this.lastTick && s > 0) {
        this.lastTick = s;
        this.audio.tick();
      }
      // Rising tension across the last three seconds of bullet-time (sent on change only).
      const tension = this.frozenClock ? 0 : Math.round(THREE.MathUtils.clamp(1 - remaining / 3000, 0, 1) * 20) / 20;
      if (tension !== this.tension) this.audio.setTension((this.tension = tension));
    }

    const kaijuOn = battle && !!v && (combat || v.phase === 'defeat' || this.kaiju.id === v.kaiju?.id) && !!v.kaiju && this.kaiju.id === v.kaiju.id;
    this.kaiju.group.visible = kaijuOn;
    if (battle) this.turnField(dt);
    this.walkK.update(dt);
    this.squad.update(dt, dtReal, this.camera, combat);
    if (kaijuOn) this.keepOut(now);
    for (const m of this.trailing) this.trails.follow(m.pilot, m.chest);
    this.trails.update(dtReal, this.camera.position);
    const open = v?.active_buckets.find((b) => b.kind === 'danger' && !b.cleared);
    const prey = this.kaijuEye ?? (combat ? (this.squad.of(open?.target) ?? this.squad.standing[0])?.chest ?? null : null);
    this.kaiju.lookAt(prey);
    if (this.kaiju.attack && kaijuOn) {
      // Until they have it covered, what it means to hit them with glows.
      const plot = !!open && v?.phase === 'combat_turn' && !this.scrambling;
      if (plot && !this.kaiju.attack.active) {
        const a = this.plan();
        this.kaiju.attack.next = { pose: a.pose, side: a.side };
        this.kaiju.hot.color.value.set(a.color);
      }
      this.kaiju.attack.menacing(plot ? 1 : 0);
    }
    // It squares up to whoever it is coming for.
    const kg = this.kaiju.group;
    const yaw = this.kaijuEye ? THREE.MathUtils.clamp(Math.atan2(this.kaijuEye.z - kg.position.z, Math.max(4, kg.position.x - this.kaijuEye.x)) - 0.7 * STANCE, -0.1, 0.1) : 0;
    const wasYaw = this.kaijuYaw;
    this.kaijuYaw += (yaw - this.kaijuYaw) * Math.min(1, dt * 3);
    this.kaiju.ik?.turn(this.kaijuYaw - wasYaw);
    kg.rotation.y = -Math.PI / 2 + STANCE + this.kaijuYaw + this.lag;
    this.kaiju.update(dt, dt);
    if (kaijuOn && !this.falling) this.shroud(dt);
    if (this.shielding) {
      this.wall.group.position.copy(this.shielding.pos).x += 0.58 * this.shielding.h;
      this.wall.group.scale.setScalar(this.squad.s);
    }
    // Heels dragged over the paving. The push that starts a lunge or a skid tears up the ground it left from.
    const drag = (m: Mover, legs: { contact: THREE.Vector3 }[], way: number) => {
      const off = m.moving && (m.skidding || m.hopping);
      if (off && !this.launched.has(m)) for (const leg of legs) this.fxd.play('foot_dust', leg.contact.clone().setY(0.15), { scale: 1.1 });
      if (off) this.launched.add(m);
      else this.launched.delete(m);
      if (m.skidding) for (const leg of legs) this.fxd.skid(leg.contact.clone().setY(0.1), new THREE.Vector3(way, 0, 0.35).normalize(), dt);
    };
    drag(this.walkK, this.kaiju.ik?.legs ?? [], -1);
    this.squad.big(() => {
      for (const m of this.squad.mechs) drag(m.walk, m.rig.ik?.legs ?? [], 1);
    });
    // The lens stays where the leap began and only tilts up after it.
    if (this.launching && this.director.showing === 'launch') this.director.track(this.launching.from.clone().setY(this.launching.mech.pos.y));
    this.moves.update(dt, this.camera);
    this.throws.update(dt, this.camera);
    this.pier.update(dtReal, dt);
    // Held through the ink of an impact: it is there when the colours come back.
    this.cuts.update(this.fx.impact.frame === 1 || this.fx.impact.frame === 2 ? 0 : dtReal, this.camera);
    (this.grid.material as THREE.ShaderMaterial).uniforms.uT.value += dtReal;
    this.kaijuPaint.uHoloTime.value += dtReal;
    // A display that joins after the battle goes straight to the victory shot.
    if (battle && v?.phase === 'wave_victory' && !this.collapsing) {
      if (this.director.home !== 'victory') this.hero();
      this.smoulder(dt);
    }
    for (const g of this.ikGizmos) g.update();

    if (v) {
      const dangers = v.active_buckets.filter((b) => b.kind === 'danger');
      this.wall.set(combat && this.shielding ? 1 : 0, 1, false);
      const keep = new Set<number>();
      if (combat && v.phase === 'combat_turn' && v.kaiju && kaijuOn) {
        // Every red danger still open gathers light where it will strike from.
        const p = this.timer.total_ms > 0 && remaining !== null ? 1 - remaining / this.timer.total_ms : 0;
        for (const b of dangers) {
          if (b.cleared) continue;
          keep.add(b.id);
          this.vfx.charge(b.id, this.bucketPos(b), 0.25 + 0.6 * p, DANGER);
        }
      }
      if (this.chargeAt && combat) {
        // The reactor builds for as long as the crew holds, and jumps with every thumb that locks in.
        const held = this.cannon?.pilots.filter(Boolean).length ?? 0;
        const k = Math.min(1, (now - this.chargeAt) / 5000) * 0.35 + 0.35 + 0.5 * (held / Math.max(1, this.squad.standing.length));
        this.squad.big(() => {
          for (const m of this.squad.standing) {
            const own = this.cannon?.pilots[m.pilot] ? 0.25 : 0;
            keep.add(REACTOR - m.pilot);
            m.surge = 0.6 + k + own;
            this.vfx.charge(REACTOR - m.pilot, m.rig.reactor(), Math.min(1, k + own), m.liv.ui);
          }
        });
      }
      this.vfx.endCharges(keep, false);

      // Hurt mechs spit sparks; one that is down smokes for as long as it kneels there.
      if (battle) this.squad.big(() => {
        for (const m of this.squad.mechs) {
          const dmg = m.rig.damage;
          if (m.down) {
            if (Math.random() < dt * 9) this.fxd.plume(m.rig.anchor('socket_dorsal'), UP_AXIS, 1, 1.5, new THREE.Color(0x1b1c20), 0.6, 0.35, 3);
            if (Math.random() < dt * 5) this.fxd.sparks.emit(m.rig.randomAnchor(), { count: 9, speed: 6, life: 0.6, width: 0.05 });
          } else if (dmg > 0.08 && combat) {
            if (Math.random() < dt * 4 * dmg) this.fxd.sparks.emit(m.rig.randomAnchor(), { count: 10, speed: 6, life: 0.6, width: 0.04 });
            if (Math.random() < dt * 2.5 * dmg) this.fxd.plume(m.rig.randomAnchor(), UP_AXIS, 1, 0.8, new THREE.Color(0x202226), 0.4);
          }
        }
      });
      this.redK += ((combat && crisis(v) ? 1 : 0) - this.redK) * Math.min(1, dtReal * 3);
      if (!(v.kaiju?.phase2 && combat)) this.stormK += (0 - this.stormK) * Math.min(1, dtReal * 2);
    } else {
      this.wall.set(0, 0, false);
    }
    this.dim += (this.dimTarget - this.dim) * Math.min(1, dtReal * 7);
    this.applyMood(dt);

    this.vfx.update(dt, dt);
    this.aimLines(dtReal, v, combat && kaijuOn, remaining);
    this.director.update(dtReal, dt, this.stagePoints());
    this.camera.updateMatrixWorld();
    {
      // The pool under each of them, everywhere; the wet ground gives them back in the victory shot alone.
      const feet: Standing[] = this.squad.holder.visible ? this.squad.mechs.filter((m) => m.rig.group.visible).map((m) => ({ pos: m.pos, h: m.h, color: m.liv.visor, feet: m.rig.ik?.legs.map((l) => l.foot.getWorldPosition(new THREE.Vector3())) ?? [] })) : [];
      this.shade.update(feet, this.director.home === 'victory' ? 1 : battle ? 0.9 : 0.6);
      const wet = battle && this.director.home === 'victory' && !LOW ? (/harbor/.test(this.arena.asset) ? 1 : /downtown/.test(this.arena.asset) ? 0.75 : 0.25) : 0;
      this.wet.update(dtReal, wet, feet, this.squad.centre());
    }
    this.fxd.setSpeed(this.worldScale);
    this.fxd.update(dtReal, this.camera);
    {
      const inView: Subject[] = [];
      if (battle && this.squad.holder.visible) for (const m of this.squad.mechs) if (m.rig.group.visible) inView.push({ at: m.pos, h: m.h, r: m.h * 0.35 });
      if (battle && this.kaiju.group.visible) inView.push({ at: this.kaiju.group.position, h: this.kaiju.height, r: Math.max(this.kaiju.width, this.kaiju.height * 0.6) * 0.5 });
      this.glass.update(dtReal, this.camera, inView);
    }
    this.scenery.update(dt, this.camera, this.sceneMid, this.renderer.domElement.height, this.dim);
    // Titan fill: from the lens side, a little above its head and off to its front, wherever the
    // camera is, so the hull's own colour reads in every arena and in the bay.
    {
      // In battle it stays with their marks on the ground: following them through the air, it would turn
      // its whole strength on the Kaiju they are jumping at.
      const tp = battle ? this.markS.clone().setY(0) : this.squad.centre(), h = BODY * this.squad.s, r = Math.max(6, this.stagePoints().half + 2 * h);
      const toCam = this.camera.position.clone().sub(tp).setY(0).normalize();
      const front = new THREE.Vector3(Math.sin(this.squad.facing), 0, Math.cos(this.squad.facing));
      const from = toCam.multiplyScalar(0.75).addScaledVector(front, 0.25).normalize();
      this.titanFill.position.copy(tp).addScaledVector(from, r * 1.7).setY(r * 2.4);
      // It dies away just past the squad, so a Kaiju leaning in over them is not lit like a mech.
      this.titanFill.distance = r * 4;
      if (battle) this.titanFill.distance = Math.min(r * 4, Math.max(r * 2, this.titanFill.position.distanceTo(this.kaiju.group.position.clone().setY(this.kaiju.height * 0.4)) - this.kaiju.reach * 0.5));
      this.titanFill.target.position.copy(tp).setY(h * 0.52);
    }
    // The key rides a front quarter of the lens; the mist stands behind the fighters, square to it.
    if (battle) {
      const mid = this.squad.centre().add(this.kaiju.group.position).multiplyScalar(0.5);
      const away = mid.clone().sub(this.camera.position).setY(0).normalize();
      const side = new THREE.Vector3(-away.z, 0, away.x);
      this.key.position.copy(mid).addScaledVector(away, -30).addScaledVector(side, -16).setY(17);
      this.key.target.position.copy(mid).setY(5);
      // Kaiju fill: from the lens side, a little above its head, onto the face and chest. Bounce:
      // from the floor in front of it, up under the jaw and belly.
      const kp = this.kaiju.group.position, kh = this.kaiju.height;
      const toCam = this.camera.position.clone().sub(kp).setY(0).normalize();
      const toTitan = this.squad.centre().sub(kp).setY(0).normalize();
      const front = toCam.clone().multiplyScalar(0.6).addScaledVector(toTitan, 0.4).normalize();
      this.kaijuFill.position.copy(kp).addScaledVector(front, kh * 2.4).setY(kh * 1.25);
      this.kaijuFill.target.position.copy(kp).setY(kh * 0.62);
      this.kaijuFill.angle = 0.34;
      this.kaijuBounce.position.copy(kp).addScaledVector(front, kh * 0.9).setY(-kh * 0.9);
      this.kaijuBounce.target.position.copy(kp).setY(kh * 0.55);
      // The storm behind it: over its far shoulders, so wet hide has an edge against the dark.
      this.back.position.copy(kp).add(new THREE.Vector3(kh * 1.5, kh * 2.3, kh * 1.1));
      this.back.target.position.copy(kp).setY(kh * 0.6);
      this.rim.position.copy(kp).add(new THREE.Vector3(16, 17, -13));
      this.rim.target.position.copy(kp).setY(kh * 0.5);
      const d = Math.max(22, mid.distanceTo(this.kaiju.group.position) + 14);
      this.mist.position.copy(mid).addScaledVector(away, d).setY(9);
      this.mist.scale.set(190, 18, 1);
      this.mist.rotation.set(0, Math.atan2(-away.x, -away.z), 0);
    }
    this.mist.visible = battle;
    // Arena props in the sight-line to either fighter are cut away (the orbit sits outside the clear floor).
    const cut = this.arena.cut;
    cut.cam.value.copy(this.camera.matrixWorld);
    if (battle) {
      const cone = (out: THREE.Vector4, g: THREE.Vector3, height: number, r: number) => out.set(g.x, height * 0.5, g.z, r + 1);
      cone(cut.a.value, this.squad.centre(), BODY * this.squad.s, this.stagePoints().half + 1);
      if (this.kaiju.group.visible) cone(cut.b.value, this.kaiju.group.position, this.kaiju.height, Math.max(this.kaiju.width, this.kaiju.height) * 0.55);
      else cut.b.value.w = 0;
    } else {
      cut.a.value.w = 0;
      cut.b.value.w = 0;
    }
    this.sky.position.copy(this.camera.position);
    this.vfx.setViewport(this.renderer.domElement.height, this.camera.fov);
    // Slow motion after the fight is only for the eye: the harbor keeps its full sound.
    this.audio.setTimeScale(v?.phase === 'wave_victory' || this.inClimax ? 1 : scale, combat);

    // Graphic layer, all on the stepped 12fps clock.
    this.wall.update(dt, steps);
    this.needles.update(dt, this.camera);
    for (const { mech, beam } of this.shots) beam.update(dt, mech.chest, this.kaiju.corePos(), this.camera);
    this.fx.impact.dim = this.dim * 0.35;
    this.driveMood(v, battle, remaining);
    this.fx.impact.update(dtReal);
    this.fx.cctv.update(dtReal);
    this.hud.setFeed(feedOf(this.director.showing, this.arena.asset, this.grid.visible).text);

    if (v) {
      const age = now - this.timerAt;
      const left = (ms: number | null | undefined) => (ms == null ? null : Math.max(0, ms - age));
      this.hud.update(v, {
        moving: this.scrambling,
        remaining, connected: this.connected, phase: this.serverPhase, cannon: this.cannon,
        timer: this.timer.scan_ms ? { ...this.timer, scan_ms: left(this.timer.scan_ms) } : this.timer,
        crew: { ...this.crew, locked_ms: left(this.crew.locked_ms) ?? 0, go_ms: left(this.crew.go_ms) },
      });
      if (combat && v.kaiju && kaijuOn) {
        this.hud.placeParts(
          v.active_buckets.map((b) => {
            // An attack has its laser and the diamond on its mark: a third line would only cross the picture.
            const at = this.screen(this.bucketPos(b));
            return { index: b.id, x: at.x, y: at.y, visible: at.ok && b.kind !== 'danger' && !this.director.inShot };
          }),
        );
      }
      const marks: PartMark[] = [];
      if (kaijuOn && (v.phase === 'combat_turn' || v.phase === 'turn_climax') && !this.deploying && !this.director.inShot) {
        const k = v.kaiju!;
        for (const p of k.parts) if (p.active && !p.broken) {
          const at = this.screen(this.kaiju.partPos(p.index));
          marks.push({ key: `p${p.index}`, name: p.name.toUpperCase(), kind: 'part', locked: v.active_buckets.some((b) => b.kind === 'part' && b.part === p.index && b.stages.some((x) => x.locked)), open: v.active_buckets.some((b) => b.kind === 'part' && b.part === p.index && !b.cleared), x: at.x, y: at.y, visible: at.ok });
        }
        const at = this.screen(this.kaiju.corePos());
        marks.push({ key: 'core', name: 'EXPOSED CORE', kind: 'core', locked: !k.core_exposed, open: k.core_exposed, x: at.x, y: at.y, visible: at.ok });
      }
      // Never up under the raid header.
      for (const m of marks) m.y = Math.max(m.y, 0.2 * this.root.clientHeight);
      this.hud.placeMarks(marks);
      // Target pings: only while cards can still be played, only on parts that are still attached.
      const pings: { pilot: number; name: string; color: string; x: number; y: number }[] = [];
      if (combat && v.phase === 'combat_turn' && v.kaiju && kaijuOn && !this.deploying) {
        for (const [pilot, hv] of this.hovers) {
          const b = v.active_buckets.find((x) => x.id === hv.bucket);
          if (now - hv.at > HOVER_TTL_MS || !v.pilots[pilot]) {
            this.hovers.delete(pilot);
            continue;
          }
          if (!b || b.cleared) continue;
          const at = this.screen(this.bucketPos(b));
          if (at.ok) pings.push({ pilot, name: v.pilots[pilot].name, color: wears(v.pilots[pilot]).ui, x: at.x, y: at.y });
        }
      } else if (this.hovers.size && v.phase !== 'combat_turn') this.hovers.clear();
      this.hud.setHovers(pings);
      const locks: { id: number; n: number; kind: string; x: number; y: number }[] = [];
      if (combat && !holding && kaijuOn && !this.deploying) {
        for (const [id, n] of this.locks) {
          const b = v.active_buckets.find((x) => x.id === id);
          if (!b) continue;
          const at = this.screen(this.bucketPos(b));
          if (at.ok) locks.push({ id, n, kind: b.kind, x: at.x, y: at.y });
        }
      }
      this.hud.setLocks(locks);
      const tags = this.deploying || this.dropping ? [] : this.squad.mechs.map((m) => {
        const at = this.screen(m.head), foot = this.screen(m.pos), body = this.screen(m.chest);
        return { pilot: m.pilot, x: at.x, y: at.y, bx: body.x, by: body.y, size: Math.abs(foot.y - at.y), visible: at.ok, marked: v.phase === 'combat_turn' && !this.director.inShot && v.active_buckets.some((b) => b.kind === 'danger' && !b.cleared && (b.target === m.pilot || (b.target == null && m.up))) };
      });
      // No two name tags on top of each other: at home the farther mech's rides higher, in a close shot it goes.
      const W = this.root.clientWidth, kept: MechAnchor[] = [];
      for (const a of [...tags].sort((p, q) => q.size - p.size)) {
        for (const b of kept) if (Math.abs(a.x - b.x) < 0.115 * W && Math.abs(a.y - b.y) < 0.042 * W) {
          // The kill shot is everybody's: there the names stack as they do at home.
          if (this.director.inShot && v.phase !== 'chest_cannon') a.visible = false;
          else a.y = b.y - 0.043 * W;
        }
        a.x = THREE.MathUtils.clamp(a.x, 0.062 * W, 0.938 * W);
        if (a.visible) kept.push(a);
      }
      this.hud.placeMechs(tags);
    }
    this.hud.rack.update(dtReal, v?.phase === 'lobby' && !this.deploying);
    this.hud.setLoading(this.loads > 0 ? 'LOADING ASSETS…' : null);
    // Behind the opaque deployment splash nothing is drawn: textures upload and shaders compile in
    // slices (see `warm`) instead of all at once inside the first frame that shows the new wave.
    if (!this.deploying && !this.map.on) {
      this.wet.render(this.renderer, this.scene, this.camera, this.squad.holder);
      this.fx.composer.render();
      // On top of the graded picture, but never over a black-and-white impact frame.
      if (ink < 0 || ink > 2) this.fxd.draw(this.camera);
    }
  }
}

const _hold = new THREE.Vector3(), ORIGIN = new THREE.Vector3();

/** Battle damage on one mech: scuffed once it has lost a heart, burning on the last one. */
function damageOf(v: TvStateView, pilot: number): number {
  const p = v.pilots[pilot];
  if (!p || v.phase === 'lobby' || v.phase === 'briefing') return 0;
  return p.plates <= 1 ? 1 : p.plates < v.max_plates ? 0.5 : 0;
}
// ---------------------------------------------------------------------------------------------
// `/tv?demo=climax` — a sandbox that feeds the stage synthetic server frames, so every beat of the
// choreography can be triggered on its own (buttons, number keys, or `__demo.run(name)`).
// ---------------------------------------------------------------------------------------------
type Aimed = 'danger' | 'part' | 'reboot';
class Sandbox implements Link {
  private view: TvStateView;
  private seq = 0;
  private turn = 1;
  private busy = false;
  readonly triggers: Record<string, () => void | Promise<void>>;
  private panel: HTMLElement | null = null;
  /** The first turn of a wave is held until the stage sends `wave_ready`. */
  private held = false;
  private report: Record<string, any> = { t0: 0, done: false };

  constructor(private stage: Stage, private catalog: Catalog, root: HTMLElement) {
    // `wave=1..5`, `turn=n`, `broken=part,part`, `phase2=1`: any fight, as far gone as you like.
    this.view = this.build(THREE.MathUtils.clamp(+(params.get('wave') ?? 1) - 1 || 0, 0, catalog.waves.length - 1));
    this.triggers = {
      'Play 3-Slide Briefing': () => this.briefing(),
      'Test All JIT Callouts & Voice': () => this.lessons(),
      'Unlock Padlock': () => this.padlock(),
      'Dual Danger Frenzy': () => this.dual(),
      'Fire Chest Cannon': () => this.coreKill(),
      'Special + Spill': () => this.special(),
      'Slash Impact Frame': () => this.strike([[0, 'part', 3]]),
      'Part Break Shatter': async () => {
        await this.needPart();
        return this.strike([[0, 'part', 99]]);
      },
      'Full Volley': () => this.strike([[0, 'part', 2], [1, 'part', 1], [2, 'danger', 2], [3, 'part', 2], [4, 'part', 1], [5, 'part', 1]]),
      'Perfect Block': () => this.strike(this.view.active_buckets.filter((b) => b.kind === 'danger').map((_, i) => [i % 2 ? 1 : Math.max(0, this.view.pilots.findIndex((p) => p.station === 'aegis')), 'danger', 99] as [number, Aimed, number])),
      'Aegis Intercept': () => this.strike([[Math.max(0, this.view.pilots.findIndex((p) => p.station === 'aegis')), 'danger', 99]]),
      'Battle Intro': () => this.intro(),
      'Next Turn': () => this.strike([], 0, 0),
      'Core Reveal': () => this.reveal(),
      'Heart Lost': () => this.strike([]),
      'Last Heart': () => this.wound(2),
      'Mech Down': () => this.wound(1),
      Reboot: () => this.reboot(),
      Rampage: () => this.rampage(),
      ...Object.fromEntries(([['Shield Block', 'aegis'], ['Jet Evade', 'thrusters'], ['Counter-Slash', 'blade_arm'], ['Interrupt', 'artillery'], ['Arc Interrupt', 'reactor'], ['Orbital Interrupt', 'bridge']] as const).map(([name, st]) => [name, () => this.stop([st])])),
      'Tag Defense': () => this.stop(this.view.pilots.slice(0, 2).map((p) => p.station!)),
      'Tag Assault': async () => {
        await this.needPart();
        const n = this.open('part')?.total ?? 6, k = Math.min(3, this.view.pilots.length);
        return this.strike(Array.from({ length: k }, (_, i) => [i, 'part', i === k - 1 ? 99 : Math.ceil(n / k)] as [number, Aimed, number]));
      },
      'Chip Volley': async () => {
        await this.needPart();
        return this.strike([[0, 'part', 1], [1, 'part', 1]]);
      },
      'Max-Upgrade Silhouette': () => this.maxed(),
      ...Object.fromEntries(this.catalog.waves.map((w, n) => [`Wave ${n + 1} Preview · ${w.name}`, () => this.wave(n)])),
      'Phase 2': () => this.phase2(),
      Draft: () => this.phase('card_draft'),
      Lobby: () => this.phase('lobby'),
      Victory: () => this.won(),
      'Training Sim': () => this.sim(),
      'Simulated Hit': () => this.drillHit(),
      ...Object.fromEntries(this.catalog.stations.stations.map((st) => [`Move · ${st.name}`, () => this.move(Math.max(0, this.view.pilots.findIndex((p) => p.station === st.id)))])),
      Defeat: () => this.phase('defeat'),
      'Back to Battle': () => this.phase('combat_turn'),
      'Fresh Wave': () => this.wave(this.view.wave),
      'Bay → Next Wave': () => this.transition(),
      'War Room': () => this.warRoom(1, 2),
      'War Room // Surge': () => this.warRoom(2, 3),
      'War Room // Doom': () => this.warRoom(4, 5),
      'Test VFX Slots': () => this.vfxTest(),
      'Plant Test': () => this.plantTest(),
      'Anti-Fold Torture': () => this.torture(),
    };
    (window as any).__demo = { report: this.report, run: (name: string) => this.triggers[name]?.(), list: () => Object.keys(this.triggers), busy: () => this.busy, vfx: (slot: VfxSlot) => this.stage.testVfx(slot) };
    if (params.get('panel') !== '0') {
      const panel = document.createElement('div');
      panel.style.cssText = 'position:absolute;left:20px;top:14%;z-index:50;display:flex;max-height:84%;overflow-y:auto;flex-direction:column;gap:4px;font:600 12px "Chakra Petch",system-ui,sans-serif';
      this.panel = panel;
      this.socketTab(root, panel);
      musicTab(this.stage, panel);
      Object.keys(this.triggers).forEach((name, i) => {
        const b = document.createElement('button');
        b.textContent = `${i < 9 ? `${i + 1} · ` : ''}${name}`;
        b.style.cssText = 'padding:5px 10px;text-align:left;color:#e8eef6;background:#0b0e14cc;border:1px solid #2b3648;cursor:pointer;text-transform:uppercase;letter-spacing:.04em';
        b.onclick = () => void this.triggers[name]();
        panel.appendChild(b);
      });
      // One button per effect slot; the label says whether an authored file or the stand-in plays.
      const row = document.createElement('div');
      row.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:4px;max-width:260px;font-size:10px';
      row.dataset.row = 'vfx';
      for (const slot of VFX_SLOTS) {
        const b = document.createElement('button');
        b.textContent = slot.replace('_', ' ');
        b.style.cssText = 'padding:5px 8px;text-align:left;color:#ffb35c;background:#0b0e14cc;border:1px solid #2b3648;cursor:pointer;text-transform:uppercase;font:inherit';
        b.onclick = () => {
          b.title = this.stage.fxd.sources()[slot];
          this.stage.testVfx(slot);
        };
        row.appendChild(b);
      }
      panel.appendChild(row);
      const ikBtn = document.createElement('button');
      ikBtn.textContent = 'I · IK debug overlay';
      ikBtn.style.cssText = 'padding:5px 10px;text-align:left;color:#35ff6a;background:#0b0e14cc;border:1px solid #2b3648;cursor:pointer;text-transform:uppercase;letter-spacing:.04em';
      ikBtn.onclick = () => (window as any).__tv.ikDebug();
      panel.appendChild(ikBtn);
      root.appendChild(panel);
      window.addEventListener('keydown', (ev) => {
        if (ev.key.toLowerCase() === 'h' && this.panel) this.panel.style.display = this.panel.style.display === 'none' ? 'flex' : 'none';
        if (ev.key === 'i' && !(ev.target instanceof HTMLInputElement)) (window as any).__tv.ikDebug();
        const i = Number(ev.key) - 1;
        const name = Object.keys(this.triggers)[i];
        if (name && i >= 0 && i < 9) void this.triggers[name]();
      });
    }
    if (DEMO === 'wave3-transition') void this.transition();
    else this.push([{ type: 'wave_started', wave: 0 }, { type: 'turn_started', turn: 1, wave_turn: 1 }]);
  }

  /** Every effect slot in turn, where it plays in a fight. */
  private async vfxTest() {
    this.busy = true;
    for (const slot of VFX_SLOTS) {
      this.stage.testVfx(slot);
      await wait(1600);
    }
    this.busy = false;
  }

  /**
   * Socket calibration tool (the Sockets tab of the sandbox; `/tv?demo=sockets` opens straight into
   * it with a fully upgraded Titan and a close inspection camera). Pick a host — any Titan chassis
   * or enemy Kaiju — and one of its mounted pieces, drag position / rotation / scale and watch it
   * move live; every piece shows whether it is buried in its host, and "Copy" puts the block for
   * `assets/socket-offsets.json` on the clipboard.
   */
  private socketTab(root: HTMLElement, triggers: HTMLElement) {
    const tv = (window as any).__tv;
    const tool = DEMO === 'sockets';
    const css = 'color:#e8eef6;background:#0b0e14;border:1px solid #2b3648;font:600 12px "Chakra Petch",system-ui,sans-serif;padding:4px 6px';
    const tabs = document.createElement('div');
    tabs.style.cssText = 'position:absolute;left:20px;top:calc(14% - 30px);z-index:51;display:flex;gap:4px';
    const box = document.createElement('div');
    box.dataset.tab = 'sockets';
    box.style.cssText = 'position:absolute;left:20px;top:14%;z-index:50;display:none;flex-direction:column;gap:5px;width:330px;max-height:80%;overflow:auto;padding:8px;background:#0b0e14e6;border:1px solid #2b3648;font:600 12px "Chakra Petch",system-ui,sans-serif;color:#e8eef6';
    let who: 'titan' | 'kaiju' = 'titan';
    let yaw = 35;
    let orbiting = false;
    const camera = () => {
      if (box.style.display === 'none') return;
      const mech = this.stage.focusAt();
      const X = who === 'kaiju' ? tv.kaijuX() : mech.x, Z = who === 'kaiju' ? 0 : mech.z;
      const H = who === 'kaiju' ? tv.heights().kaiju : mech.h;
      const f = who === 'kaiju' ? -1 : 1;
      const a = THREE.MathUtils.degToRad(yaw), d = H * 1.7;
      tv.inspect({ pos: [X + f * Math.cos(a) * d, H * 0.62, Z + Math.sin(a) * d], look: [X, H * 0.52, Z], fov: 40 });
    };
    const show = (which: 'triggers' | 'sockets') => {
      triggers.style.display = which === 'triggers' ? 'flex' : 'none';
      box.style.display = which === 'sockets' ? 'flex' : 'none';
      if (which === 'sockets') {
        fill();
        camera();
      } else tv.inspect(null);
    };
    for (const t of ['triggers', 'sockets'] as const) {
      const b = document.createElement('button');
      b.textContent = t.toUpperCase();
      b.dataset.tabBtn = t;
      b.style.cssText = `${css};cursor:pointer;letter-spacing:.08em`;
      b.onclick = () => show(t);
      tabs.appendChild(b);
    }
    // Host: reloading swaps the Titan chassis; a Kaiju is brought in by its wave.
    const host = document.createElement('select');
    host.dataset.role = 'host';
    host.style.cssText = css;
    const chassisNow = params.get('chassis') ?? this.catalog.cosmetics.chassis[0].id;
    for (const c of this.catalog.cosmetics.chassis) host.appendChild(Object.assign(document.createElement('option'), { value: `titan:${c.id}`, textContent: `TITAN · ${c.name ?? c.id}`, selected: c.id === chassisNow }));
    this.catalog.waves.forEach((w, i) => host.appendChild(Object.assign(document.createElement('option'), { value: `kaiju:${i}`, textContent: `KAIJU · ${w.name}` })));
    host.onchange = async () => {
      const [kind, id] = host.value.split(':');
      if (kind === 'titan') {
        if (id !== chassisNow) location.search = `?demo=${DEMO}&chassis=${id}`;
        who = 'titan';
      } else {
        who = 'kaiju';
        await this.triggers[Object.keys(this.triggers).find((n) => n.startsWith(`Wave ${+id + 1}`))!]?.();
        for (let n = 0; n < 200 && (tv.stats().deploying || tv.stats().loads > 0 || this.busy); n++) await new Promise((r) => setTimeout(r, 100));
      }
      pick.innerHTML = '';
      fill();
      camera();
    };
    const pick = document.createElement('select');
    pick.dataset.role = 'piece';
    pick.style.cssText = css;
    const fields: Record<string, HTMLInputElement> = {};
    const sliders: Record<string, HTMLInputElement> = {};
    const grid = document.createElement('div');
    grid.style.cssText = 'display:grid;grid-template-columns:54px 1fr 62px;gap:4px;align-items:center';
    const row = (label: string, key: string, min: number, max: number, step: number, text = false) => {
      grid.appendChild(Object.assign(document.createElement('span'), { textContent: label }));
      const n = document.createElement('input');
      n.type = text ? 'text' : 'number';
      n.step = String(step);
      n.style.cssText = `${css};width:100%;box-sizing:border-box;min-width:0`;
      fields[key] = n;
      if (text) {
        n.style.gridColumn = 'span 2';
        n.onchange = apply;
        grid.appendChild(n);
        return;
      }
      const r = document.createElement('input');
      r.type = 'range';
      r.min = String(min);
      r.max = String(max);
      r.step = String(step);
      r.dataset.slider = key;
      r.style.cssText = 'width:100%;accent-color:#3fc8ff';
      r.oninput = () => {
        n.value = r.value;
        apply();
      };
      n.oninput = () => {
        r.value = n.value;
        apply();
      };
      sliders[key] = r;
      grid.append(r, n);
    };
    const num = (k: string, d: number) => (Number.isFinite(parseFloat(fields[k].value)) ? parseFloat(fields[k].value) : d);
    let badgeTimer = 0;
    function apply() {
      const off: SocketOffset = { position: [num('px', 0), num('py', 0), num('pz', 0)], rotation: [num('rx', 0), num('ry', 0), num('rz', 0)], scale: num('scale', 1) };
      if (fields.bone.value.trim()) {
        off.bone = fields.bone.value.trim();
        off.at = num('at', 0.5);
      }
      tv.nudge(pick.value, off, who);
      clearTimeout(badgeTimer);
      badgeTimer = window.setTimeout(badge, 180);
    }
    const set = (k: string, v: number | string) => {
      fields[k].value = String(v);
      if (sliders[k]) sliders[k].value = String(v);
    };
    const load = () => {
      const o: SocketOffset = tv.sockets(who).offsets[pick.value] ?? {};
      const p = o.position ?? [0, 0, 0], r = o.rotation ?? [0, 0, 0];
      ['px', 'py', 'pz'].forEach((k, i) => set(k, p[i]));
      ['rx', 'ry', 'rz'].forEach((k, i) => set(k, r[i]));
      set('scale', o.scale ?? 1);
      set('bone', o.bone ?? '');
      set('at', o.at ?? 0.5);
      badge();
    };
    // Collision-overlap badges: one line per mounted piece, red when it is buried in its host.
    const badges = document.createElement('div');
    badges.dataset.role = 'badges';
    badges.style.cssText = 'display:flex;flex-direction:column;gap:2px;font:600 11px "Chakra Petch",system-ui,sans-serif';
    const badge = () => {
      const rows: { socket: string; asset: string; kind: string; share: number; depth: number }[] = tv.mounts(who);
      badges.innerHTML = '';
      const count = new Map<string, number>();
      for (const r of rows) count.set(r.socket, (count.get(r.socket) ?? 0) + 1);
      for (const r of rows) {
        const clip = r.share > 0.2, shared = (count.get(r.socket) ?? 0) > 1;
        const el = document.createElement('div');
        el.dataset.badge = clip || shared ? 'warn' : 'ok';
        el.style.cssText = `display:flex;justify-content:space-between;gap:6px;padding:2px 5px;cursor:pointer;border-left:3px solid ${clip || shared ? '#ff4d5e' : '#35ff6a'};background:${r.socket === pick.value ? '#1a2434' : 'transparent'}`;
        el.innerHTML = `<span>${r.socket.replace('socket_', '')} · ${r.asset.split('/').pop()}</span><b style="color:${clip || shared ? '#ff4d5e' : '#35ff6a'}">${shared ? 'SHARED SLOT' : clip ? `CLIPPING ${(r.share * 100).toFixed(0)}%` : 'CLEAR'}</b>`;
        el.onclick = () => {
          pick.value = r.socket;
          load();
        };
        badges.appendChild(el);
      }
      if (!rows.length) badges.textContent = 'Nothing is bolted on: its parts are cut from its own body.';
    };
    const fill = () => {
      const names: string[] = tv.sockets(who).names;
      const worn = new Map((tv.mounts(who) as { socket: string; asset: string }[]).map((m) => [m.socket, m.asset.split('/').pop()]));
      if (pick.options.length !== names.length) {
        pick.innerHTML = '';
        for (const n of names) pick.appendChild(Object.assign(document.createElement('option'), { value: n, textContent: `${n.replace('socket_', '')}${worn.has(n) ? ` — ${worn.get(n)}` : ''}` }));
        const first = names.find((n) => worn.has(n));
        if (first) pick.value = first;
      }
      if (names.length) load();
      else badge();
    };
    pick.onchange = load;
    row('POS X', 'px', -3, 3, 0.02);
    row('POS Y', 'py', -3, 3, 0.02);
    row('POS Z', 'pz', -3, 3, 0.02);
    row('ROT X°', 'rx', -180, 180, 1);
    row('ROT Y°', 'ry', -180, 180, 1);
    row('ROT Z°', 'rz', -180, 180, 1);
    row('SCALE', 'scale', 0.2, 3, 0.02);
    row('BONE', 'bone', 0, 0, 0, true);
    row('AT', 'at', 0, 1, 0.01);
    const view = document.createElement('div');
    view.style.cssText = 'display:grid;grid-template-columns:54px 1fr 62px;gap:4px;align-items:center';
    const turn = document.createElement('input');
    turn.type = 'range';
    turn.min = '-180';
    turn.max = '180';
    turn.value = String(yaw);
    turn.style.cssText = 'width:100%;accent-color:#ffc928';
    turn.oninput = () => {
      yaw = +turn.value;
      camera();
    };
    const spin = document.createElement('button');
    spin.textContent = 'ORBIT';
    spin.style.cssText = `${css};cursor:pointer`;
    spin.onclick = () => (orbiting = !orbiting);
    view.append(Object.assign(document.createElement('span'), { textContent: 'VIEW' }), turn, spin);
    window.setInterval(() => {
      if (!orbiting || box.style.display === 'none') return;
      yaw = ((yaw + 181.2) % 360) - 180;
      turn.value = String(yaw);
      camera();
    }, 33);
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:4px';
    const copy = document.createElement('button');
    copy.textContent = 'COPY socket-offsets.json';
    copy.dataset.role = 'copy';
    copy.style.cssText = `${css};cursor:pointer;flex:1;color:#0b0e14;background:#ffc928`;
    const reset = document.createElement('button');
    reset.textContent = 'RESET PIECE';
    reset.style.cssText = `${css};cursor:pointer`;
    reset.onclick = () => {
      tv.nudge(pick.value, {}, who);
      load();
    };
    const all = document.createElement('button');
    all.textContent = 'MAX GEAR';
    all.style.cssText = `${css};cursor:pointer`;
    all.onclick = () => {
      this.maxed();
      window.setTimeout(() => {
        pick.innerHTML = '';
        fill();
      }, 3500);
    };
    actions.append(copy, reset, all);
    const out = document.createElement('textarea');
    out.readOnly = true;
    out.style.cssText = `${css};height:80px;font:11px ui-monospace,monospace;resize:vertical`;
    copy.onclick = () => {
      const d = tv.sockets(who);
      // Only the slots that were actually moved.
      const moved = Object.fromEntries(Object.entries(d.offsets as Record<string, SocketOffset>).filter(([, o]) => (o.position ?? []).some((v) => v) || (o.rotation ?? []).some((v) => v) || (o.scale ?? 1) !== 1 || o.bone));
      out.value = JSON.stringify({ [d.chassis]: moved }, null, 2);
      void navigator.clipboard?.writeText(out.value).catch(() => undefined);
      copy.textContent = 'COPIED — paste into assets/socket-offsets.json';
      window.setTimeout(() => (copy.textContent = 'COPY socket-offsets.json'), 1800);
    };
    const hint = Object.assign(document.createElement('small'), { textContent: 'Offsets are in the slot frame. Torso / head: +X left, +Y up, +Z front. Limbs: +Y back up the limb, +Z front. BONE + AT move the slot itself.' });
    hint.style.cssText = 'opacity:.7;font-weight:500';
    box.append(host, pick, grid, view, actions, out, badges, hint);
    root.append(tabs, box);
    if (tool) {
      // Straight into the tool: full gear on, then the panel.
      const start = async () => {
        for (let n = 0; n < 300 && (!tv.stats().ready || tv.stats().deploying || tv.stats().loads > 0); n++) await new Promise((r) => setTimeout(r, 100));
        this.maxed();
        await new Promise((r) => setTimeout(r, 3500));
        show('sockets');
      };
      void start();
    }
  }

  /** The stage acknowledged a climax: start the next bullet-time turn. */
  send(msg: ClientMsg) {
    if (msg.type === 'wave_ready') {
      this.arrived?.();
      // Like the server: the held first-turn clock starts now.
      if (this.held) {
        this.held = false;
        this.report.readyAt = Math.round(performance.now() - this.report.t0);
        this.report.panelAtReady = !!document.querySelector('.panel.phase.on');
        this.push([], { remaining_ms: 22000, total_ms: 22000, paused: false, holding: false });
      }
      return;
    }
    if (msg.type !== 'climax_complete') return;
    const v = this.view;
    if (this.killed) {
      this.killed = false;
      const last = v.wave + 1 >= v.total_waves;
      void this.outro(last || isSim(v) ? 'lobby' : 'card_draft').then(() => (this.busy = false));
      return;
    }
    this.turn++;
    v.phase = 'combat_turn';
    v.total_turns = this.turn;
    v.wave_turn++;
    this.shuffle();
    const wasOpen = v.kaiju!.core_exposed;
    this.deal();
    const core = v.active_buckets.find((b) => b.kind === 'core');
    this.push([{ type: 'phase_changed', phase: 'combat_turn' }, { type: 'turn_started', turn: this.turn, wave_turn: v.wave_turn }, ...(core && !wasOpen ? [{ type: 'core_exposed', bucket: core.id }] : [])]);
    this.busy = false;
  }

  /** Like the engine: everybody into another place, in another shape. */
  private shuffle() {
    const v = this.view, was = v.turn_slot_order, shapes = ['wide_semicircle', 'v_wedge_pincer', 'left_flank_push', 'right_flank_push'] as const;
    const k = 1 + (this.turn % Math.max(1, was.length - 1));
    v.turn_slot_order = was.map((_, i) => was[(i + k) % was.length]);
    v.formation_preset = shapes[(shapes.indexOf(v.formation_preset) + 1) % shapes.length];
    v.pilots.forEach((p) => (p.slot_index = v.turn_slot_order.indexOf(p.id)));
  }
  private arrived: (() => void) | null = null;
  /** The drop at the start of a live wave. */
  private async intro() {
    if (this.busy) return;
    this.busy = true;
    const v = this.build(this.view.wave), ms = this.catalog.balance.timers.battle_intro_ms as number;
    v.phase = 'battle_intro';
    const ready = new Promise<void>((r) => (this.arrived = r));
    this.push([{ type: 'run_started', player_count: v.pilots.length }, { type: 'phase_changed', phase: 'battle_intro' }, { type: 'wave_started', wave: v.wave }], { remaining_ms: ms, total_ms: ms, paused: false, holding: true });
    await ready;
    this.arrived = null;
    this.push([], { remaining_ms: ms, total_ms: ms, paused: false });
    await wait(ms);
    v.phase = 'combat_turn';
    this.push([{ type: 'phase_changed', phase: 'combat_turn' }, { type: 'turn_started', turn: this.turn, wave_turn: 1 }]);
    this.busy = false;
  }
  /** The last weak point comes off. */
  private async reveal() {
    if (this.busy) return;
    if (this.view.kaiju!.core_exposed || this.view.phase !== 'combat_turn') await this.needPart();
    const parts = this.view.kaiju!.parts.filter((p) => p.active && !p.broken);
    for (const p of parts.slice(1)) p.broken = true;
    this.view.active_buckets = [];
    this.deal();
    this.push([]);
    return this.strike([[0, 'part', 99]]);
  }

  /** Like the server: the victory shot until everybody has said so, the doors, then the next room. */
  private async outro(next: TvStateView['phase'], look = 6000) {
    const v = this.view;
    const ms = this.catalog.balance.timers.wave_outro_ms;
    const last = v.wave + 1 >= v.total_waves && !isSim(v);
    v.phase = 'wave_victory';
    v.won = last;
    if (v.kaiju) v.kaiju.dead = true;
    v.active_buckets = [];
    this.push([{ type: 'wave_cleared', wave: v.wave, turns: v.wave_turn }, { type: 'phase_changed', phase: 'wave_victory' }, ...(last ? [{ type: 'run_ended', victory: true }] : [])], { remaining_ms: null, total_ms: 0, paused: false });
    await wait(look);
    for (let n = 1; n <= v.pilots.length; n++) {
      this.ready = n;
      this.push([], { remaining_ms: null, total_ms: 0, paused: false });
      await wait(180);
    }
    this.ready = 0;
    if (next !== 'lobby') {
      v.phase = 'wave_outro';
      this.push([{ type: 'phase_changed', phase: 'wave_outro' }], { remaining_ms: ms, total_ms: ms, paused: false });
      await wait(ms);
    }
    v.phase = next;
    v.mode = 'live';
    v.sim_step = 0;
    this.push([{ type: 'phase_changed', phase: next }], { remaining_ms: 15000, total_ms: 15000, paused: false });
  }
  /** How many pilots have agreed. */
  private ready = 0;

  private won() {
    if (this.busy) return;
    this.busy = true;
    this.view.wave = this.view.total_waves - 1;
    this.view.wave_index = this.view.total_waves;
    void this.outro('lobby').then(() => (this.busy = false));
  }

  /** The combat simulator, on the first Kaiju. */
  private sim() {
    if (this.busy) return;
    this.build(0);
    this.view.mode = 'training_sim';
    this.view.sim_step = 1;
    this.push([{ type: 'run_started', player_count: 6 }, { type: 'phase_changed', phase: 'combat_turn' }, { type: 'wave_started', wave: 0 }, { type: 'sim_step', step: 1 }, { type: 'turn_started', turn: this.turn, wave_turn: 1 }]);
  }
  private drillHit() {
    if (this.view.mode === 'training_sim') return this.strike([]);
  }

  /** One pilot tears a part off: that station's signature move. */
  private async move(pilot: number) {
    await this.needPart();
    return this.strike([[pilot, 'part', 99]]);
  }

  /** The map between two drops, with the grid failing this badly; the votes come in one after the other. */
  private async warRoom(from: number, to: number) {
    const c = this.catalog.campaign, ids = c.sectors.map((x) => x.id);
    const breach = (i: number, strain: BreachStrain | null) => ({ kaiju: i, kaiju_id: this.catalog.waves[i].kaiju_id, kaiju_name: this.catalog.waves[i].name, strain, hidden: false, blackout_risk: !!strain, locked: false });
    const sector = (i: number) => ({ id: ids[i], name: c.sectors[i].name, reward: c.sectors[i].reward, status: i === 1 ? 'blackout' : i === 0 ? 'online' : 'breach', mod_name: '', mod_text: '', blackout_name: 'BLACKOUT', blackout_text: 'GRID DOWN', breach: i < 2 ? null : breach(i - 1, i === 2 ? 'magma' : null), voters: [] as number[], shielded: false });
    const v = this.view;
    v.phase = 'war_room';
    v.war = {
      drop: 2, drops: 4, finale: false, doom: to, doom_max: 6, doom_surge: 3, surge: to >= 3, radar_static: false, prep: 'relic', sectors: ids.map((_, i) => sector(i)), tied: [], deployment: null, relic_won: null, prototype_to: null,
      pilots: v.pilots.map(() => ({ prepped: true, vote: null, prototype_vote: null, action: null })),
      report: [{ type: 'mutated', sector: ids[2], strain: 'magma' }, { type: 'blackout', sector: ids[1] }, { type: 'doom', from, to }, { type: 'spawned', sector: ids[3] }],
    } as unknown as NonNullable<TvStateView['war']>;
    this.push([{ type: 'war_room_opened', drop: 2 }]);
    await wait(c.timers.aftermath_ms + 700);
    for (const p of v.pilots.slice(0, 3)) {
      if (v.phase !== 'war_room' || !v.war) return;
      const to = ids[p.id === 1 ? 4 : 3];
      v.war.pilots[p.id].vote = to;
      v.war.sectors.find((x) => x.id === to)!.voters.push(p.id);
      this.push([]);
      await wait(450);
    }
  }

  /** These stations stop the red attack between them. */
  private async stop(stations: string[]) {
    const crew = stations.map((st) => this.view.pilots.findIndex((p) => p.station === st)).filter((i) => i >= 0);
    if (!this.open('danger')) await this.wave(this.view.wave);
    const each = Math.max(1, Math.floor((this.open('danger')?.total ?? 2) / Math.max(1, crew.length)));
    return this.strike(crew.map((i, k) => [i, 'danger', k === crew.length - 1 ? 99 : each] as [number, Aimed, number]));
  }

  private killed = false;
  private nextId = 1;
  private locked = 0;
  private bucket(kind: BucketView['kind'], part: number | null, name: string, total: number, locked: boolean, target: number | null = null): BucketView {
    const pool = kind === 'danger' ? (['shield', 'thrust', 'shield', 'strike'] as const) : (['strike', 'charge', 'strike', 'thrust'] as const);
    const cut = locked ? Math.ceil(total / 2) : total;
    const slots = (n: number, off: number) => Array.from({ length: n }, (_, i) => ({ symbol: pool[(i + off) % pool.length], filled_by: null }));
    return { id: this.nextId++, kind, part, name, target, cleared: false, filled: 0, start_filled: 0, total, stages: [{ locked: false, slots: slots(cut, 0) }, ...(locked ? [{ locked: true, slots: slots(total - cut, 1) }] : [])] };
  }
  /** Lay out a turn's buckets from the real wave table (six pilots). */
  private deal(dual = false, locks = false) {
    const v = this.view;
    const k = v.kaiju!;
    const w = this.catalog.waves[v.wave];
    const n = w.slots[String(v.pilots.length)];
    const alive = k.parts.filter((p) => p.active && !p.broken);
    const up = v.pilots.filter((p) => !p.downed);
    for (const p of v.pilots) Object.assign(p, { actions: p.downed ? 0 : p.actions_max, holding: false });
    const keep = v.active_buckets.filter((b) => (b.kind === 'part' || b.kind === 'core') && !b.cleared);
    const fallen = v.pilots.filter((p) => p.downed).map((p) => this.bucket('reboot', null, p.name, 3, false, p.id));
    dual ||= v.wave >= 3 && k.phase2;
    const danger = (i: number) => {
      const p = alive[i];
      return this.bucket('danger', p?.index ?? null, p ? w.parts[p.index].attack : w.body_attacks[i % w.body_attacks.length], dual ? n.dual : n.danger, locks || !!w.danger_locks, v.rampage ? null : (up[(this.turn + 1 + i * 2) % up.length]?.id ?? null));
    };
    const target = keep.length ? [] : alive.length ? [this.bucket('part', alive[0].index, alive[0].name, n.part, locks || !!w.parts[alive[0].index].locked)] : [this.bucket('core', null, 'Core', n.core, false)];
    k.core_exposed = !alive.length;
    v.dual_dangers = dual;
    v.active_buckets = [danger(0), ...(dual ? [danger(1)] : []), ...keep, ...target, ...fallen];
  }

  private build(wave: number): TvStateView {
    const c = this.catalog;
    const w = c.waves[wave];
    const d = c.cosmetics.defaults;
    const names = ['NOVA', 'VEX', 'TANK', 'WREN', 'BOLT', 'JETT'].slice(0, Math.min(6, Math.max(2, +(params.get('crew') ?? 6))));
    const seats = (params.get('stations') ?? '').split(',').filter(Boolean);
    const stations = c.stations.stations;
    const prev = this.view, gone = (params.get('broken') ?? '').split(',');
    this.view = {
      phase: 'combat_turn', player_count: names.length, briefing_enabled: true, mode: 'live', sim_step: 0, sim_done: false, won: false, wave, wave_index: wave + 1, total_waves: c.waves.length, wave_turn: +(params.get('turn') ?? 1), total_turns: this.turn,
      turn_limit: 5, rampage: false, max_plates: 3, wave_clock_max_sec: 22, dual_dangers: false, active_buckets: [],
      appearance: prev?.appearance ?? {
        name: c.cosmetics.default_name, chassis_id: params.get('chassis') ?? d.chassis_id, head_crest: d.head_crest, dorsal_mount: d.dorsal_mount,
        color_palette: { primary_tint: params.get('tint') ?? d.primary_tint, secondary_tint: params.get('tint2') ?? d.secondary_tint, glow: d.glow, finish: params.get('finish') ?? d.finish },
        station_weapons: {}, visual_attachments: [], unlocked_trophies: [], evolution_tiers: [],
      },
      kaiju: {
        strain: (params.get('strain') as BreachStrain) || null, wave, id: w.id, rig: w.rig, name: w.name, class: w.class, asset_id: w.asset_id, scale: w.scale, albedo_tint: w.albedo_tint, emissive_color: w.emissive_color, emissive_boost: w.emissive_boost,
        arena_id: w.arena.id, arena_asset_id: w.arena.asset_id, weather: w.arena.weather, lighting: w.arena.lighting, phase2: params.get('phase2') === '1', core_exposed: false, dead: false,
        parts: w.parts.map((p, i) => ({ index: i, id: p.id, name: p.name, socket: p.socket, asset_id: p.asset_id, active: p.active !== false, broken: gone.includes(p.id), salvage: !!p.salvage })),
      },
      pilots: names.map((name, i) => ({ id: i, name, voice_gender: null, livery_id: ((params.get('coats') ?? '').split(',')[i] || 'default') as LiveryId, station: seats[i] ?? stations[i % stations.length].id, cards_left: 11, cards_max: 11, plates: 3, downed: false, actions: 2, actions_max: 2, holding: false, mended_from: null, loadout: null, ammo_bonus: 0, ammo_missing: 0, free_reload: false, iced: false, special_charge: i % 3, special_max: 3, slot_index: i, slot_count: names.length, special_ready: false, can_reload: false, chosen: false, wild_ready: (seats[i] ?? stations[i % stations.length].id) === 'bridge' })),
      stations: stations.map((s, i) => ({ id: s.id, name: s.name, role: s.role, title: s.title, passive_label: s.passive_label, claimed_by: names.findIndex((_, k) => (seats[k] ?? stations[k % stations.length].id) === s.id) < 0 ? null : names.findIndex((_, k) => (seats[k] ?? stations[k % stations.length].id) === s.id) })),
      relics: [], relic_offers: [], turn_slot_order: names.map((_, i) => i), formation_preset: 'wide_semicircle', war: null,
    };
    if (this.view.kaiju!.strain) Object.assign(this.view.kaiju!, { emissive_color: STRAIN_LOOK[this.view.kaiju!.strain].glow, emissive_boost: w.emissive_boost * STRAIN_LOOK[this.view.kaiju!.strain].boost });
    if (params.get('alert')) Object.assign(this.view.kaiju!, { arena_asset_id: HARBOR, lighting: 'harbor_alert' });
    this.deal();
    return this.view;
  }

  private push(events: GameEvent[], over?: TimerView, cannon?: CannonView) {
    const climax = this.view.phase === 'turn_climax';
    if (events.some((e) => e.type === 'turn_started')) for (const b of this.view.active_buckets) b.start_filled = b.filled;
    const timer: TimerView = over ?? (climax ? { remaining_ms: 9500, total_ms: 9500, paused: false, climax: { beats: 6, budget_ms: 9500 } } : { remaining_ms: 19600, total_ms: 22000, paused: true });
    this.stage.onFrame({ type: 'update', room: 'DEMO', seq: this.seq++, events, view: structuredClone(this.view), timer, connected: this.view.pilots.map(() => true), crew: { ready: this.view.pilots.map((_, i) => i < this.ready), host: 0, agreed: this.ready >= this.view.pilots.length, locked_ms: this.locked, go_ms: null, mission: null }, cannon: cannon ?? { pilots: this.view.pilots.map(() => false), firing: false } });
  }

  /** Fill up to `n` open slots of a bucket the way the engine does: front stage first. */
  private fill(b: BucketView | undefined, n: number, pilot: number | null, via: 'card' | 'special', spilled = false): { fills: Fill[]; after: GameEvent[] } {
    const fills: Fill[] = [];
    const after: GameEvent[] = [];
    if (!b) return { fills, after };
    const p = pilot == null ? null : this.view.pilots[pilot];
    b.stages.forEach((st, stage) => {
      if (st.locked) return;
      st.slots.forEach((s, slot) => {
        if (s.filled_by || fills.length >= n) return;
        s.filled_by = { pilot_id: pilot, pilot_name: p?.name ?? '', station: p?.station ?? null, spilled, via };
        b.filled++;
        fills.push({ bucket: b.id, kind: b.kind, part: b.part, stage, slot, symbol: s.symbol, spilled });
      });
      const next = b.stages[stage + 1];
      if (next?.locked && st.slots.every((s) => s.filled_by)) {
        next.locked = false;
        after.push({ type: 'stage_unlocked', bucket: b.id, stage: stage + 1, by: pilot });
      }
    });
    if (b.filled === b.total && !b.cleared) {
      b.cleared = true;
      after.push({ type: 'bucket_cleared', bucket: b.id, kind: b.kind, part: b.part, by: pilot, via });
    }
    return { fills, after };
  }
  private open(kind: Aimed) {
    return this.view.active_buckets.find((b) => !b.cleared && (kind === 'part' ? b.kind === 'part' || b.kind === 'core' : b.kind === kind));
  }

  /** A part to break: start the wave over if every one is already off. */
  private async needPart() {
    if (this.busy || this.view.active_buckets.some((b) => b.kind === 'part' && !b.cleared)) return;
    await this.wave(this.view.wave);
    const st = () => (window as any).__tv.stats();
    for (let n = 0; n < 150 && (this.busy || this.held || st().deploying || st().loads > 0); n++) await wait(100);
  }

  /** Stage cards one by one ([pilot, where, icons]), then let the clock run out. */
  private async strike(plays: [number, Aimed, number][], gap = 520, hold = 900) {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    this.busy = true;
    for (const [pilot, kind, n] of plays) {
      const b = this.open(kind);
      const { fills, after } = this.fill(b, n, pilot, 'card');
      const p = this.view.pilots[pilot];
      if (!p || p.downed) continue;
      p.cards_left = Math.max(0, p.cards_left - 1);
      p.actions = Math.max(0, p.actions - 1);
      if (b?.kind === 'reboot' && b.cleared) {
        Object.assign(this.view.pilots[b.target!], { downed: false, plates: 1, actions: 2 });
        after.push({ type: 'mech_rebooted', pilot: b.target, by: pilot, contributors: this.hands(b) }, { type: 'plates_changed', pilot: b.target, plates: 1, delta: 1 });
      }
      if (b) this.push([{ type: 'card_played', pilot, card: 0, instance: pilot, target_bucket: b.id, fills }, ...after]);
      await wait(gap);
    }
    if (this.view.active_buckets.some((b) => b.kind === 'core' && b.cleared)) return this.fireCannon();
    await wait(hold);
    this.resolve();
  }

  /** Everybody who filled a slot of it. */
  private hands(b: BucketView): number[] {
    return [...new Set(b.stages.flatMap((st) => st.slots.map((x) => x.filled_by?.pilot_id)))].filter((x): x is number => x != null).sort();
  }
  private mvp(b: BucketView) {
    const n = new Map<number, number>();
    for (const st of b.stages) for (const x of st.slots) if (x.filled_by?.pilot_id != null) n.set(x.filled_by.pilot_id, (n.get(x.filled_by.pilot_id) ?? 0) + 1);
    const top = [...n].sort((a, c) => c[1] - a[1])[0]?.[0];
    const p = top == null ? null : this.view.pilots[top];
    return p && { mvp_pilot: p.id, mvp_pilot_name: p.name, mvp_station: p.station };
  }

  private resolve() {
    const v = this.view;
    const k = v.kaiju!;
    const events: GameEvent[] = [{ type: 'turn_resolving', turn: this.turn, all_clear: v.active_buckets.every((b) => b.cleared) }];
    const broken: GameEvent[] = [], hurt: GameEvent[] = [];
    for (const b of v.active_buckets) {
      if (b.kind === 'part' && b.cleared) {
        k.parts[b.part!].broken = true;
        broken.push({ type: 'part_broken', part: b.part, by: 0, salvage: false, contributors: this.hands(b), mvp: this.mvp(b) });
      }
    }
    const dangers = v.active_buckets.filter((b) => b.kind === 'danger');
    for (const b of dangers) {
      const base = { bucket: b.id, part: b.part, name: b.name, target: b.target };
      if (b.cleared) {
        const mvp = this.mvp(b);
        const defense = this.catalog.stations.stations.find((x) => x.id === mvp?.mvp_station)?.defense ?? 'interrupt';
        events.push({ type: 'danger_blocked', ...base, defense, contributors: this.hands(b), mvp });
      } else if (isSim(v)) hurt.push({ type: 'simulated_hit', ...base });
      else {
        const hit = v.pilots.filter((p) => !p.downed && (b.target == null || p.id === b.target));
        hurt.push({ type: 'enemy_attack', ...base, targets: hit.map((p) => p.id) });
        for (const p of hit) {
          const lost = Math.min(p.plates, b.target == null ? 2 : 1);
          p.plates -= lost;
          hurt.push({ type: 'plates_changed', pilot: p.id, plates: p.plates, delta: -lost });
          if (p.plates === 1) hurt.push({ type: 'last_plate', pilot: p.id });
          if (p.plates === 0) {
            p.downed = true;
            hurt.push({ type: 'mech_downed', pilot: p.id });
          }
        }
      }
    }
    if (dangers.length && dangers.every((b) => b.cleared)) events.push({ type: 'perfect_block', dangers: dangers.length });
    // Defense, assault, retaliation: the order the engine tells it in.
    events.push(...broken, ...hurt);
    v.phase = 'turn_climax';
    events.push({ type: 'phase_changed', phase: 'turn_climax' });
    this.push(events);
  }

  /** Like the server: each slide is read out, then waits for the crew. */
  private async briefing() {
    if (this.busy) return;
    this.busy = true;
    const back = this.view.phase;
    const { briefing_slide_ms, briefing_read_ms } = this.catalog.balance.timers;
    this.view.phase = 'briefing';
    for (const slide of [0, 1, 2]) {
      const ms = Math.round(Math.max(briefing_slide_ms, this.stage.voiceMs(`briefing_${slide + 1}`) + briefing_read_ms));
      const timer: TimerView = { remaining_ms: ms, total_ms: ms, paused: false, slide };
      this.locked = ms;
      this.push(slide ? [] : [{ type: 'phase_changed', phase: 'briefing' }, { type: 'briefing_started' }], timer);
      await wait(ms);
      this.locked = 0;
      for (this.ready = 1; this.ready <= this.view.pilots.length; this.ready++) {
        this.push([], timer);
        await wait(200);
      }
      this.ready = 0;
    }
    this.view.phase = back;
    this.push([{ type: 'phase_changed', phase: back }]);
    this.busy = false;
  }

  /** Every lesson on the thing it teaches, then every other line the Commander knows. */
  private async lessons() {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    this.busy = true;
    const v = this.view;
    const { callouts } = (await import('../../../content/callouts.json')).default;
    v.pilots[0].special_charge = 3;
    v.pilots[0].special_ready = true;
    v.active_buckets = v.active_buckets.filter((b) => b.kind !== 'danger');
    this.deal(true, true);
    this.push([]);
    await wait(500);
    for (const c of callouts) {
      const pause_ms = Math.round(Math.max(c.pause_ms, this.stage.voiceMs(c.voice_key) + this.catalog.balance.timers.callout_read_ms));
      this.push([{ type: 'jit_callout', ...c, pause_ms, pilot: c.spotlight_target === 'special' ? 0 : null }], { remaining_ms: 19600, total_ms: 22000, paused: true, teaching: true });
      await wait(pause_ms);
      this.push([]);
      await wait(700);
    }
    for (const id of COMMANDER_LINES.filter((n) => !/^(jit|briefing)_/.test(n))) {
      this.stage.voice.test(id);
      while (this.stage.voice.speaking) await wait(50);
      await wait(150);
    }
    this.busy = false;
  }

  private padlock() {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    if (!this.view.active_buckets.some((b) => b.kind === 'danger' && b.stages[1]?.locked)) {
      this.view.active_buckets = this.view.active_buckets.filter((b) => b.kind !== 'danger');
      this.deal(false, true);
      this.push([]);
    }
    const b = this.view.active_buckets.find((x) => x.kind === 'danger' && x.stages[1]?.locked)!;
    const { fills, after } = this.fill(b, b.stages[0].slots.filter((s) => !s.filled_by).length, 2, 'card');
    this.push([{ type: 'card_played', pilot: 2, card: 0, instance: 1, target_bucket: b.id, fills }, ...after]);
  }

  private dual() {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    this.view.active_buckets = this.view.active_buckets.filter((b) => b.kind !== 'danger');
    this.view.kaiju!.phase2 = true;
    this.deal(true);
    this.push([{ type: 'phase2_triggered' }, { type: 'turn_started', turn: this.turn, wave_turn: this.view.wave_turn, dual: true }]);
  }

  /** A charged Barrage, then a card whose spare icons jump to the next bucket. */
  private async special() {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    this.busy = true;
    const got = this.view.active_buckets.map((b) => this.fill(b, 1, 3, 'special'));
    this.push([{ type: 'special_used', pilot: 3, special: 'barrage' }, { type: 'slots_filled', pilot: 3, via: 'special', fills: got.flatMap((g) => g.fills) }, ...got.flatMap((g) => g.after)]);
    await wait(1200);
    const a = this.fill(this.open('danger'), 1, 0, 'card');
    const b = this.fill(this.open('part'), 1, 0, 'card', true);
    this.push([{ type: 'card_played', pilot: 0, card: 0, instance: 5, target_bucket: a.fills[0]?.bucket, fills: [...a.fills, ...b.fills] }, ...a.after, ...b.after]);
    this.busy = false;
  }

  /** The Core is open: every thumb goes down one after the other, then the shot. */
  private async fireCannon() {
    const v = this.view;
    const { cannon_hold_ms, cannon_failsafe_ms } = this.catalog.balance.timers;
    const clock = (left: number): TimerView => ({ remaining_ms: left, total_ms: cannon_failsafe_ms, paused: false });
    v.phase = 'chest_cannon';
    this.push([{ type: 'core_shattered', by: 0 }, { type: 'phase_changed', phase: 'chest_cannon' }], clock(cannon_failsafe_ms));
    await wait(2200);
    const crew = v.pilots.length;
    for (let i = 1; i <= crew; i++) {
      this.push([], clock(cannon_failsafe_ms - 2200 - i * 220), { pilots: v.pilots.map((_, n) => n < i), firing: i === crew });
      await wait(220);
    }
    await wait(cannon_hold_ms);
    this.killed = true;
    v.kaiju!.dead = true;
    v.phase = 'turn_climax';
    this.push([{ type: 'turn_resolving', turn: this.turn, all_clear: true }, { type: 'phase_changed', phase: 'turn_climax' }, { type: 'chest_cannon_fired' }, { type: 'core_destroyed', by: 0 }]);
  }

  /** Bring whoever the Kaiju has marked down to `plates`, then let it through. */
  private wound(plates: number) {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    const p = this.view.pilots[this.open('danger')?.target ?? 0];
    const delta = plates - p.plates;
    p.plates = plates;
    this.push([{ type: 'plates_changed', pilot: p.id, plates, delta }]);
    return this.strike([]);
  }
  /** Somebody is down: three icons bring them back. */
  private async reboot() {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    if (!this.open('reboot')) {
      await this.wound(1);
      await this.idle();
    }
    const b = this.open('reboot');
    if (!b) return;
    this.push([{ type: 'reboot_ping', pilot: b.target }]);
    await wait(1200);
    const by = this.view.pilots.find((p) => !p.downed)!.id;
    return this.strike([[by, 'reboot', 99]]);
  }
  /** Past the turn limit: one attack on everybody, two plates each. */
  private rampage() {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    this.view.rampage = true;
    this.view.active_buckets = this.view.active_buckets.filter((b) => b.kind !== 'danger');
    this.deal();
    this.push([{ type: 'turn_started', turn: this.turn, wave_turn: this.view.wave_turn, rampage: true }]);
  }

  private coreKill() {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    const v = this.view;
    for (const p of v.kaiju!.parts) p.broken = true;
    v.active_buckets = [];
    this.deal();
    this.push([{ type: 'core_exposed', bucket: v.active_buckets.find((b) => b.kind === 'core')!.id }]);
    return this.strike([[2, 'danger', 99], [1, 'part', 3], [0, 'part', 99]], 900);
  }

  /** Six cards in quick succession, then the rest of a long bullet-time turn: the feet must not move. */
  private plantTest() {
    return this.strike([[0, 'part', 1], [2, 'danger', 1], [3, 'part', 1], [1, 'part', 1], [2, 'danger', 1], [4, 'part', 1]], 220, 20_500);
  }

  /** Critical strike, part break with a hull hit, then a parry, with no time to settle in between. */
  private async torture() {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    await this.needPart();
    const n = this.open('part')?.total ?? 0;
    await this.strike([[0, 'part', n - 1]]);
    await this.idle();
    await this.strike([[3, 'part', 99]]);
    await this.idle();
    await this.strike([[1, 'part', 2], [2, 'danger', 99], [2, 'danger', 99]]);
    await this.idle();
  }

  private maxed() {
    const c = this.catalog.cosmetics;
    const a = this.view.appearance;
    const full = a.visual_attachments.length === 0;
    a.visual_attachments = full ? [...this.catalog.relics.relics.map((r) => r.id), ...c.trophy_grafts.map((t) => t.id)] : [];
    a.unlocked_trophies = full ? c.trophy_grafts.map((t) => t.id) : [];
    a.evolution_tiers = full ? c.evolution_tiers.map((t) => t.id) : [];
    this.push([{ type: 'appearance_updated', pilot: null, appearance: structuredClone(a) }]);
  }

  private wave(i: number) {
    if (this.busy) return;
    this.build(i);
    // `run_started` makes the stage forget the Kaiju it has, so a wave can be shown again fresh.
    this.push([{ type: 'run_started', player_count: 6 }, { type: 'phase_changed', phase: 'combat_turn' }, { type: 'wave_started', wave: i }, { type: 'turn_started', turn: this.turn, wave_turn: 1 }]);
  }

  /**
   * `/tv?demo=wave3-transition`: Wave 2 battle → wave cleared → relic vote → Wave 3, with the
   * server's clock hold, exactly as a live run sequences it. `__demo.report` records what happened.
   */
  private async transition() {
    if (this.busy) return;
    this.busy = true;
    const r = this.report;
    Object.assign(r, { t0: performance.now(), done: false, readyAt: -1, panelAtCombat: null, panelAtReady: null, splashAtCombat: null, clockStartedHeld: null });
    this.build(1);
    this.push([{ type: 'phase_changed', phase: 'combat_turn' }, { type: 'wave_started', wave: 1 }, { type: 'turn_started', turn: this.turn, wave_turn: 1 }]);
    await this.idle();
    await wait(1200);
    await this.outro('relic_vote', 1500);
    await this.idle();
    await wait(2500);
    r.panelInHangar = !!document.querySelector('.panel.phase.on');
    // Bay → Wave 3, first turn held.
    this.build(2);
    this.held = true;
    r.t0 = performance.now();
    this.push([{ type: 'phase_changed', phase: 'combat_turn' }, { type: 'wave_started', wave: 2 }, { type: 'turn_started', turn: this.turn, wave_turn: 1 }], { remaining_ms: 22000, total_ms: 22000, paused: false, holding: true });
    await nextFrame();
    await nextFrame();
    r.panelAtCombat = !!document.querySelector('.panel.phase.on');
    r.splashAtCombat = !!document.querySelector('.splash.on');
    await wait(700);
    r.clockStartedHeld = document.querySelector('.clock')?.textContent ?? '';
    await this.idle();
    await wait(1500);
    r.clockAfter = document.querySelector('.clock')?.textContent ?? '';
    r.splashAfter = !!document.querySelector('.splash.on');
    r.done = true;
    this.busy = false;
  }

  /** Resolves once the stage has played everything pushed so far. */
  private async idle() {
    const st = () => (window as any).__tv.stats();
    do await wait(100);
    while (st().busy || st().queue > 0 || (this.busy && this.view.phase === 'turn_climax'));
  }

  private phase2() {
    if (this.busy) return;
    this.view.kaiju!.phase2 = true;
    this.push([{ type: 'phase2_triggered' }]);
  }

  private phase(phase: TvStateView['phase']) {
    if (this.busy) return;
    this.view.phase = phase;
    this.push([{ type: 'phase_changed', phase }, ...(phase === 'defeat' ? [{ type: 'run_ended', victory: false }] : [])]);
  }
}

async function boot() {
  const root = document.getElementById('app')!;
  const fatal = (html: string) => (root.innerHTML = `<div class="hud"><div class="fatal">${html}</div></div>`);
  try {
    if (DEMO) {
      new Stage(root, await fetchCatalog(), 'DEMO', `${location.origin}/play?room=DEMO`);
      return;
    }
    let room = params.get('room')?.toUpperCase() ?? '';
    if (!room) {
      const r = await fetch('/api/rooms', { method: 'POST' });
      const made = await r.json();
      location.replace(`/tv?room=${made.code}${params.has('q') ? `&q=${TIER}` : ''}`);
      return;
    }
    const info = await fetch(`/api/rooms/${room}`);
    if (!info.ok) {
      fatal(`<h2>No room “${room}”</h2><p><a href="/">Host a new game</a></p>`);
      return;
    }
    const meta = await info.json();
    const catalog = await fetchCatalog();
    new Stage(root, catalog, room, meta.join_url ?? `${location.origin}/play?room=${room}`);
  } catch (e) {
    console.error(e);
    fatal(`<h2>Could not start the TV display</h2><pre>${String(e)}</pre>`);
  }
}

void boot();
