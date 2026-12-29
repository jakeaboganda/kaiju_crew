import './tv.css';
import * as THREE from 'three';
import type { SocketOffset } from './rig';
import { ScultaAssetLoader } from '../assets/ScultaAssetLoader';
import { Conn } from '../shared/net';
import { fetchCatalog, type BucketView, type Catalog, type ClientMsg, type Fill, type GameEvent, type Symbol, type KaijuView, type CannonView, type CrewView, type TimerView, type TvStateView, type UpdateFrame } from '../shared/protocol';
import { isSim } from '../shared/words';
import { AudioSynth, CANNON_CHARGE } from './audio';
import { COMMANDER_LINES, CommanderVoiceDirector, WRAP } from './audio/CommanderVoiceDirector';
import { CameraDirector, type CameraPreset, ORBIT_MAX, ORBIT_MIN, type StagePoints, TimeController } from './director';
import { CannonBeam, AEGIS_CYAN, AMBER, DANGER, AegisBarrier, Needles, SteppedClock, type NeedleStyle } from './graphic';
import { Hud, type Lesson, type VolumeKind } from './hud';
import { MUSIC_TRACKS, RISER_SECONDS, type MixState } from './audio/AdaptiveMusicDirector';
import { musicTab } from './musicTab';
import { makePaint } from './paint';
import { buildComposer } from './post';
import { ArenaRig, BEAT, FootIKDebug, KaijuRig, TitanRig, type StrikeKind } from './rig';
import type { FootIKSolver } from './animation/FootIKSolver';
import { Mover } from './duel';
import { feedOf } from './cctv';
import { ForearmBlade } from './vfx/ForearmBlade';
import { Scenery } from './scenery';
import { Vfx } from './vfx/particles';
import { StationMoves } from './vfx/StationMoves';
import { TitanPower } from './vfx/TitanPower';
import { VFX_SLOTS, VfxDirector, type VfxSlot } from './vfx/VfxDirector';

const params = new URLSearchParams(location.search);
const LOW = params.get('q') === 'low';
/** `/tv?demo=climax`: offline sandbox that drives the stage with synthetic events. */
const DEMO = params.get('demo');
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Next painted frame (or 120ms, so a hidden tab cannot stall a load). */
const nextFrame = () => new Promise<void>((r) => { let done = false; const go = () => { if (!done) { done = true; r(); } }; requestAnimationFrame(go); setTimeout(go, 120); });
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
  return new Proxy({}, {
    get(_, k) {
      if (k === 'muted') return muted;
      if (k === 'running') return true;
      return (...args: unknown[]) => {
        const now = performance.now();
        if (k === 'unlock') return Promise.resolve();
        if (k === 'voiceSeconds') return spoken[args[0] as string];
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

// Colour scripts: 60% low-contrast atmosphere, 30% high-contrast fighters, 10% focal emissives.
interface Mood {
  top: number;
  horizon: number;
  fog: number;
  fogDensity: number;
  sun: number;
  sunI: number;
  ambient: number;
  /** Painterly rim colours: the two fighters never share a hue. */
  titanRim: number;
  kaijuRim: number;
  /** Shadows are lifted toward this, never to black. */
  shadow: number;
  dust: number;
  weather: NeedleStyle;
  /** What the arena floor throws back up onto the Kaiju (water, street light, magma). */
  bounce?: number;
  /** Phase 2 sky. */
  top2?: number;
  horizon2?: number;
}
const HANGAR = 'arenas/shatterdome_hangar';
const MOODS: Record<string, Mood> = {
  shatterdome_hangar: { top: 0x0d121b, horizon: 0x1a2434, fog: 0x121a27, fogDensity: 0.006, sun: 0xffe2bd, sunI: 2.6, ambient: 0.42, titanRim: 0xffc078, kaijuRim: 0x2ef2e2, shadow: 0x141d2c, dust: 0x4a5261, weather: 'none' },
  harbor_dusk: { top: 0x0d1824, horizon: 0x1f3647, fog: 0x15283a, fogDensity: 0.0150, sun: 0xbcd3ee, sunI: 2.1, ambient: 0.5, titanRim: 0xff9b42, kaijuRim: 0x2ef2e2, shadow: 0x12202f, dust: 0x5b7184, weather: 'rain', bounce: 0x39c9c0 },
  harbor_squall: { top: 0x14102a, horizon: 0x4a2f52, fog: 0x231c3c, fogDensity: 0.0160, sun: 0xffc2a0, sunI: 2.0, ambient: 0.5, titanRim: 0x6ad4ff, kaijuRim: 0xff7a4d, shadow: 0x1d1833, dust: 0x6b6284, weather: 'storm', bounce: 0xb46cff },
  downtown_storm: { top: 0x0f1726, horizon: 0x1d2b42, fog: 0x151f33, fogDensity: 0.0155, sun: 0xb4c6ea, sunI: 1.9, ambient: 0.48, titanRim: 0x38bdf8, kaijuRim: 0xff7a18, shadow: 0x131b2d, dust: 0x4c5a74, weather: 'storm', bounce: 0xffb45a },
  downtown_blackout: { top: 0x07060f, horizon: 0x24123f, fog: 0x0f0a1e, fogDensity: 0.0160, sun: 0xb9a6ff, sunI: 1.55, ambient: 0.44, titanRim: 0xffb14a, kaijuRim: 0x9d6bff, shadow: 0x17102b, dust: 0x4a4064, weather: 'storm', bounce: 0x8b5cff },
  volcanic_caldera: { top: 0x180e11, horizon: 0x341418, fog: 0x231013, fogDensity: 0.0150, sun: 0xe8c4b0, sunI: 2.0, ambient: 0.46, titanRim: 0x5ce1e6, kaijuRim: 0xff3b2f, shadow: 0x1e1114, dust: 0x4a3336, weather: 'embers', top2: 0x1a0b0e, horizon2: 0x3e1217, bounce: 0xff5e2b },
  holodeck: { top: 0x030817, horizon: 0x0a2350, fog: 0x06132c, fogDensity: 0.0185, sun: 0xb9d4ff, sunI: 1.7, ambient: 0.5, titanRim: 0xffb267, kaijuRim: 0x00d4ff, shadow: 0x0a1a38, dust: 0x2b6f94, weather: 'none', bounce: 0x00a4d8 },
};
const CRIMSON = new THREE.Color(0xff2a1a);
const BAY_PHASES = new Set(['lobby', 'briefing', 'card_draft', 'relic_vote']);
/** Station accent colours (shared with the phone cockpit's `--acc`). */
const STATION_HUE: Record<string, string> = { blade_arm: '#ff4d5e', reactor: '#ffc928', aegis: '#3fc8ff', artillery: '#b4e84a', bridge: '#b98cff', thrusters: '#ff8a3c' };
/** The score follows the body on screen: five waves share three battle tracks. */
const RIG_TRACK: Record<string, (typeof MUSIC_TRACKS)[number]> = { razormaw: 'wave1_razormaw', trench_hound: 'wave1_razormaw', ironback: 'wave2_ironback', volt_shrike: 'wave2_ironback', kraken_zero: 'wave3_kraken' };
const HOVER_TTL_MS = 8000;
/** Key of the reactor's charge glow among the bucket-id keyed ones. */
const REACTOR = -1;
/** The Kaiju goes down for this long before the victory shot takes over. */
const COLLAPSE_MS = 1200;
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
/** 160 evenly spread unit directions (Fibonacci sphere) for outlining a fighter. */
const DIRS = (() => {
  const n = 160;
  const d = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), a = i * 2.399963;
    d.set([Math.cos(a) * r, y, Math.sin(a) * r], i * 3);
  }
  return d;
})();
const UP_AXIS = new THREE.Vector3(0, 1, 0);
const TITAN_BATTLE = new THREE.Vector3(-8.5, 0, 0);
/** Centre-to-centre distance between the fighters: far enough apart that the oblique camera always shows air between them. */
const duelGap = (reach: number) => THREE.MathUtils.clamp(7 + reach, 12, 18);
/** Scene time from the start of a strike to contact (the snap runs at 1.4x). */
const CONTACT_MS = (BEAT.coil + BEAT.snap / 1.4) * 1000;
/** The approach (ms): the Titan waits out the Kaiju's footfall, then hops; and the walk back to the marks. */
const CLOSE_WAIT_MS = 1050, CLOSE_MS = 850, HOME_MS = 2000;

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
  /** Icons that went into a part or the Core. */
  hits: Fill[];
}
/** One coalesced strike of the attack chain: everything aimed at one part (or the Core). */
interface Hit {
  key: number | 'core';
  /** Icons landed: how hard it looks, never a number on screen. */
  icons: number;
  symbols: Symbol[];
  cards: Set<StagedCard>;
  breaks: GameEvent[];
  kill: boolean;
  also: Hit[];
}

/** A volley mostly of ⚡: fired from where the Titan stands. */
const boltHit = (h: Hit) => {
  const all = [h, ...h.also].flatMap((x) => x.symbols);
  return all.filter((x) => x === 'charge').length * 2 > all.length;
};

interface Link {
  send(msg: ClientMsg): void;
}

class Stage {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(36, 16 / 9, 0.3, 600);
  readonly fx: ReturnType<typeof buildComposer>;
  private time = new TimeController();
  private director = new CameraDirector(this.camera);
  readonly audio = makeAudio();
  /** The Shatterdome Commander: who speaks when. */
  readonly voice = new CommanderVoiceDirector(this.audio, (t) => this.hud?.caption(t));
  private vfx: Vfx;
  /** Named combat effects: authored Effekseer files where present, procedural otherwise. */
  readonly fxd: VfxDirector;
  private power: TitanPower;
  private blade: ForearmBlade;
  private moves: StationMoves;
  private scenery = new Scenery();
  private walkT: Mover;
  private walkK: Mover;
  /** Buckets the crew has locked weapons onto this turn, and how many times each. */
  private locks = new Map<number, number>();
  private hud: Hud;
  private loader: ScultaAssetLoader;
  private titan: TitanRig;
  private kaiju: KaijuRig;
  private arena: ArenaRig;
  private conn!: Link;

  // Graphic layer: hard-edged overlays on a stepped 12fps clock.
  private clock12 = new SteppedClock(12);
  private wall = new AegisBarrier();
  /** The shield is up against something right now: the only time its light may show. */
  private shielding = false;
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
  private needles = new Needles(LOW ? 1200 : 3200);
  private titanPaint = makePaint(MOODS.shatterdome_hangar.titanRim, MOODS.shatterdome_hangar.shadow);
  private kaijuPaint = makePaint(MOODS.harbor_dusk.kaijuRim, MOODS.harbor_dusk.shadow);

  private sky: THREE.Mesh;
  private skyU = { uTop: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uFlash: { value: 0 } };
  private sun = new THREE.DirectionalLight(0xffffff, 2);
  private rim = new THREE.DirectionalLight(0xffffff, 1.4);
  private hemi = new THREE.HemisphereLight(0xffffff, 0x10131a, 0.5);
  /** Front-quarter key/fill from the audience side, so the fighters never read as black cut-outs. */
  private key = new THREE.DirectionalLight(0xfff1e0, 0);
  /** Kaiju-only lights (spot cones, so the Titan keeps its own lighting): a crisp front-quarter fill
   * on the face and chest, and the arena floor's colour bounced up onto its underside. */
  private kaijuFill = new THREE.SpotLight(0xffffff, 0, 0, 0.3, 0.55, 0);
  private titanFill = new THREE.SpotLight(0xffffff, 0, 0, 0.36, 0.6, 0);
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
  private mood: Mood = MOODS.shatterdome_hangar;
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
  /** Who is holding the Chest Cannon trigger. */
  private cannon: CannonView | null = null;
  private beam = new CannonBeam();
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
  private slide = -1;
  /** First (pristine) view of each wave's Kaiju, used to build its rig when the wave is staged. */
  private waveViews = new Map<number, KaijuView>();
  private waveLoads = new Map<string, Promise<unknown>>();
  private clouds: { titan: Float32Array | null; kaiju: Float32Array | null; at: number } = { titan: null, kaiju: null, at: 0 };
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
  private glow = new THREE.Color(0x35b8ff);
  private stats = { frames: 0, cards: 0, hitstops: 0, partBreaks: 0, climaxes: 0, perfectBlocks: 0, cannons: 0, popups: 0, attachments: 0, wavesBuilt: 0, impacts: 0, stamps: 0, acks: 0, warmed: 0, deployMs: 0, waveReady: 0, duelGap: 0, hovers: 0, lessons: 0, unlocks: 0 };
  private errors: string[] = [];
  private lastBolt = 0;
  private ikGizmos: FootIKDebug[] = [];

  constructor(private root: HTMLElement, private catalog: Catalog, room: string, joinUrl: string) {
    const canvas = document.createElement('canvas');
    canvas.className = 'stage';
    root.appendChild(canvas);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !LOW, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(LOW ? 0.5 : Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = !LOW;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.pmrem = new THREE.PMREMGenerator(this.renderer);

    this.scene.fog = this.fog;
    this.sun.position.set(-14, 26, 18);
    this.sun.castShadow = !LOW;
    this.sun.shadow.mapSize.set(2048, 2048);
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
    this.scene.add(this.sun, this.sun.target, this.rim, this.hemi, this.key, this.key.target, this.mist);
    this.scene.add(this.titanFill, this.titanFill.target, this.kaijuFill, this.kaijuFill.target, this.kaijuBounce, this.kaijuBounce.target);

    // Sky dome (drawn behind everything, follows the camera) — also the source of the IBL.
    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(300, 32, 16),
      new THREE.ShaderMaterial({
        uniforms: this.skyU,
        vertexShader: `varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `varying vec3 vDir; uniform vec3 uTop; uniform vec3 uHorizon; uniform float uFlash;
          float h(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
          float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
          void main() {
            float y = clamp(vDir.y, -0.2, 1.0);
            vec3 c = mix(uHorizon, uTop, pow(smoothstep(-0.05, 0.75, y), 0.6));
            vec2 q = vDir.xz / (abs(vDir.y) + 0.35);
            float cloud = n(q * 2.0) * 0.6 + n(q * 5.0) * 0.3 + n(q * 11.0) * 0.1;
            c *= 0.7 + 0.5 * cloud;
            c += uFlash * (0.1 + 0.3 * cloud) * vec3(0.55, 0.65, 0.85);
            gl_FragColor = vec4(c, 1.0);
          }`,
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
      }),
    );
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);

    this.fx = buildComposer(this.renderer, this.scene, this.camera);
    this.fx.impact.halftone = 0;

    this.loader = new ScultaAssetLoader(catalog.manifest);
    this.loader.maxAnisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.vfx = new Vfx(this.scene);
    this.titan = new TitanRig(this.loader, catalog);
    this.titan.setPaint(this.titanPaint);
    this.fxd = new VfxDirector(this.renderer, this.vfx);
    this.power = new TitanPower(this.titan, this.fxd, this.vfx);
    this.moves = new StationMoves(this.fxd, this.vfx);
    this.grid.position.y = 0.06;
    this.grid.renderOrder = 1;
    this.grid.visible = false;
    void this.fxd.load((e) => this.note(e));
    this.titan.onBoltOn = (pos) => {
      this.stats.attachments++;
      // One small spark puff per fitted part; the ring is kept tight and dim and at most one is
      // drawn per quarter second, so loading a preset (many parts at once) never whites the bay out.
      const now = performance.now();
      const quiet = now - this.lastBolt < 250;
      this.lastBolt = quiet ? this.lastBolt : now;
      this.fxd.sparks.emit(pos, { count: quiet ? 10 : 26, speed: 7, life: 0.6, width: 0.035 });
      if (!quiet) {
        this.audio.bolt();
      }
    };
    this.titan.onFootfall = (pos, power) => {
      this.groundBurst(pos, power);
      this.audio.stomp(power);
    };
    this.kaiju = new KaijuRig(this.loader, this.scene);
    this.kaiju.setPaint(this.kaijuPaint);
    this.kaiju.group.rotation.y = -Math.PI / 2;
    this.kaiju.group.position.set(10, 0, 0);
    this.kaiju.group.visible = false;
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
    this.arena = new ArenaRig(this.loader);
    // The Aegis barrier: a compact guard curved around the Titan's front.
    this.wall.group.position.set(TITAN_BATTLE.x + 4.6, 0, 0);
    this.scene.add(this.arena.group, this.titan.group, this.kaiju.group, this.wall.group, this.needles.object, this.beam.group, this.scenery.group, this.fxd.group, this.power.group, this.moves.group, this.grid);
    this.walkT = new Mover(this.titan.group, () => this.titan.ik);
    this.walkK = new Mover(this.kaiju.group, () => this.kaiju.ik);
    // Every footfall is an event: dust, a jolt through the lens, and the ground's own low note.
    for (const m of [this.walkT, this.walkK]) {
      m.onStep = (foot) => this.footfall(foot, 0.8);
      m.onLand = () => this.footfall(m.group.position, 0.9);
    }
    this.blade = new ForearmBlade(this.titan, this.fxd);
    this.scene.add(this.blade.group);
    this.director.onSwitch = (to) => this.switchFeed(to);
    this.ikGizmos = [new FootIKDebug(() => this.titan.ik), new FootIKDebug(() => this.kaiju.ik)];
    for (const g of this.ikGizmos) this.scene.add(g.object);
    if (params.get('ik') === '1') for (const g of this.ikGizmos) g.object.visible = true;

    this.hud = new Hud(root, catalog, room, {
      pause: () => this.conn.send({ type: this.timer.paused ? 'resume_timer' : 'pause_timer' }),
      mute: () => this.toggleMute(),
      volume: (kind, v) => this.setVolume(kind, v),
      cctv: () => this.setCctv(!this.cctvOn),
      briefing: (enabled) => this.conn.send({ type: 'set_briefing', enabled }),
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
      inspect: (v: { pos: number[]; look: number[]; fov?: number } | null) => { this.director.inspect = v; },
      kaijuX: () => this.kaiju.group.position.x,
      titanX: () => this.titan.group.position.x,
      orbit: (deg: number | null) => { this.director.orbitLock = deg; return this.director.orbit; },
      framing: () => this.framing(),
      sockets: (who: 'titan' | 'kaiju' = 'titan') => ({ names: this[who].socketNames(), ...this[who].socketOffsets() }),
      nudge: (name: string, off: SocketOffset, who: 'titan' | 'kaiju' = 'titan') => this[who].nudgeSocket(name, off),
      mounts: (who: 'titan' | 'kaiju' = 'titan') => this[who].mounts(),
      heights: () => ({ kaiju: this.kaiju.height }),
      feet: () => {
        const of = (ik: FootIKSolver | null) => ik ? { sole: ik.soleOffsets, height: ik.soleHeights(), weight: ik.legs.map((l) => +l.weight.toFixed(2)), slide: ik.legs.map((l) => +l.slide.toFixed(4)), knees: ik.legs.map((l) => l.kneeOk), stepping: ik.legs.map((l) => !!l.step), planted: ik.legs.map((l) => l.planted), lift: ik.legs.map((l) => +l.lift.toFixed(2)), on: +ik.enabled.toFixed(2), locks: ik.locks, at: ik.legs.map((l) => l.foot.getWorldPosition(new THREE.Vector3()).toArray()), knee: ik.legs.map((l) => l.dbg.knee.clone().sub(l.dbg.hip).angleTo(l.dbg.ankle.clone().sub(l.dbg.knee)) * 57.2958) } : null;
        // `x`: where the body stands; `walking`: it is taking steps to get somewhere else.
        const on = (ik: FootIKSolver | null, m: Mover) => { const f = of(ik); return f && { ...f, x: m.x, home: m.home, walking: m.stepping, loose: m.hopping || m.skidding }; };
        return { titan: on(this.titan.ik, this.walkT), kaiju: on(this.kaiju.ik, this.walkK) };
      },
      voice: () => ({ speaking: this.voice.speaking, log: this.voice.log, last: this.audio.voiceDev?.last ?? null, duck: this.audio.musicDev?.voiceLevel ?? null }),
      music: () => { const a = this.audio.musicDev; return a?.info ? a.info() : null; },
      look: () => ({ amount: this.fx.impact.bulletTimeAmount, scene: this.musicKey.split('|')[0] }),
      facing: () => this.kaiju.facing(),
      signed: () => this.signed,
      glow: () => ({ ...this.blade.lit, barrier: +this.wall.showing.toFixed(3), sim: this.grid.visible, holo: this.kaijuPaint.uHolo.value, fired: { ...this.moves.fired } }),
      swoop: () => ({ on: this.director.home === 'victory', t: +this.director.swoop.toFixed(2), pos: this.camera.position.toArray(), titan: this.titan.group.position.toArray() }),
      beam: () => { const e = this.beam.ends(); return e && { from: e.from.distanceTo(this.chest()), to: e.to.distanceTo(this.kaiju.corePos()), ahead: e.from.x - this.titan.group.position.x, y: e.from.y }; },
      say: (id: string) => this.voice.say(id),
      posture: () => ({ titan: this.titan.posture(), kaiju: this.kaiju.posture() }),
      camera: () => ({ pos: this.camera.position.toArray(), torso: [this.kaiju.group.position.x, this.kaiju.height * 0.55, this.kaiju.group.position.z], radius: this.stagePoints().kaijuRadius ?? 0, shot: this.director.inShot }),
      ikDebug: (on?: boolean) => { const v = on ?? !this.ikGizmos[0].object.visible; for (const g of this.ikGizmos) g.object.visible = v; return v; },
      partPos: (i: number) => this.kaiju.partPos(i).toArray(),
      gl: () => ({ ...this.renderer.info.memory, programs: this.renderer.info.programs?.length ?? 0 }),
      view: () => this.view,
      stats: () => ({
        ...this.stats, deploying: this.deploying, framed: this.director.framed, orbit: +this.director.orbit.toFixed(1), holding: !!this.timer.holding, phase: this.view?.phase, serverPhase: this.serverPhase, fps: Math.round(this.fps), timeScale: this.time.scale, world: this.worldScale, feed: this.feedId, cctv: this.cctvOn, blade: +this.blade.extend.toFixed(2), queue: this.queue.length, busy: this.pumping, staged: this.cards.length, vfx: this.fxd.state, power: this.power.levels, locks: this.locks.size, titanX: +this.titan.group.position.x.toFixed(2), kaijuX: +this.kaiju.group.position.x.toFixed(2), ready: this.titan.ready,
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

  /**
   * World-space outline of a fighter as it stands right now: the farthest surface point in each of
   * `DIRS` directions, so horns, tails and weapon tips are never missed by the framing.
   */
  private cloud(root: THREE.Object3D): Float32Array {
    const meshes: THREE.Mesh[] = [];
    let total = 0;
    root.updateWorldMatrix(true, true);
    root.traverseVisible((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.geometry.getAttribute('position') || (m.material as THREE.Material).transparent) return;
      meshes.push(m);
      total += m.geometry.getAttribute('position').count;
    });
    const n = DIRS.length / 3;
    const best = new Float32Array(n).fill(-Infinity);
    const out = new Float32Array(n * 3);
    const v = new THREE.Vector3();
    const step = Math.max(1, Math.floor(total / 9000));
    for (const m of meshes) {
      const count = m.geometry.getAttribute('position').count;
      for (let i = 0; i < count; i += step) {
        m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld);
        for (let d = 0; d < n; d++) {
          const dot = v.x * DIRS[d * 3] + v.y * DIRS[d * 3 + 1] + v.z * DIRS[d * 3 + 2];
          if (dot > best[d]) {
            best[d] = dot;
            out[d * 3] = v.x;
            out[d * 3 + 1] = v.y;
            out[d * 3 + 2] = v.z;
          }
        }
      }
    }
    return total ? out : new Float32Array(0);
  }

  private markT = new THREE.Vector3();
  private markK = new THREE.Vector3();
  private stagePoints(): StagePoints {
    return { titan: this.titan.group.position, kaiju: this.kaiju.group.position, titanHome: this.markT.set(this.walkT.home, 0, 0), kaijuHome: this.markK.set(this.walkK.home, 0, 0), kaijuHeight: this.kaiju.height, titanHeight: 10, titanCloud: this.clouds.titan, kaijuCloud: this.clouds.kaiju, kaijuRadius: this.kaiju.height * 0.55 };
  }

  /** Re-sample both silhouettes (battle only; a few times a second at most). */
  private refreshClouds(force = false) {
    const now = performance.now();
    // Outside bullet-time the fighters lunge and reel: the framing keeps their resting silhouettes.
    if (!force && (now - this.clouds.at < 1000 || (this.clouds.titan && this.view?.phase !== 'combat_turn') || (this.clouds.titan && (this.walkT.away || this.walkK.away)))) return;
    this.clouds.at = now;
    if (this.layout !== 'battle' || !this.kaiju.group.visible || !this.titan.ready) {
      this.clouds.titan = this.clouds.kaiju = null;
      return;
    }
    this.clouds.titan = this.cloud(this.titan.group);
    this.clouds.kaiju = this.cloud(this.kaiju.group);
  }

  /**
   * Stand the Kaiju the nearest distance from the Titan at which the oblique camera can show clear
   * air between the two silhouettes at both ends of its arc.
   */
  private spaceFighters() {
    const base = TITAN_BATTLE.x + duelGap(this.kaiju.reach);
    const was = this.kaiju.group.visible;
    this.kaiju.group.visible = true;
    this.walkT.place(TITAN_BATTLE.x);
    for (let d = 0; d <= 27; d += 1) {
      this.walkK.place(base + d);
      this.refreshClouds(true);
      if (!this.clouds.titan?.length || !this.clouds.kaiju?.length) break;
      const s = this.stagePoints();
      if (this.director.fits(ORBIT_MIN, s) && this.director.fits(ORBIT_MAX, s)) {
        // A little more than the minimum, so a swinging tail or a raised arm does not close the gap.
        // A tall Kaiju sways further.
        this.kaiju.group.position.x += Math.max(0.8, (this.kaiju.height - 10) * 0.3);
        break;
      }
    }
    // Centre the duel on the arena's clear floor.
    const half = (this.kaiju.group.position.x - TITAN_BATTLE.x) / 2;
    TITAN_BATTLE.x = -half;
    this.titan.group.position.copy(TITAN_BATTLE);
    this.walkT.place(-half);
    this.walkK.place(half);
    this.titan.ik?.reset();
    this.kaiju.ik?.reset();
    this.wall.group.position.set(TITAN_BATTLE.x + 4.6, 0, 0);
    this.refreshClouds(true);
    this.kaiju.group.visible = was;
    this.stats.duelGap = +(this.kaiju.group.position.x - TITAN_BATTLE.x).toFixed(1);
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
    return { orbit: this.director.orbit, fov: this.camera.fov, tilt: Math.asin(this.camera.getWorldDirection(v).y) * 57.2958, cam: this.camera.position.toArray(), titan: box(this.titan.group), kaiju: box(this.kaiju.group) };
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
  private within<T>(p: Promise<T>, what: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timed out loading ${what}`)), LOAD_TIMEOUT_MS * (((window as any).__slow as number) || 1));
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
    await this.within(this.renderer.compileAsync(this.scene, this.camera), 'shaders');
    progress(1);
    this.stats.warmed += todo.length;
  }

  private splashHead(wave: number) {
    const w = this.catalog.waves[wave];
    if (this.serverSim) return { kicker: 'TRAINING SIM //', name: 'COMBAT SIMULATOR', tag: 'SAFE MODE — NO ARMOR AT RISK' };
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
      // The spacing needs the Titan's real silhouette (first wave of a cold start may still be loading it).
      for (let i = 0; i < 80 && !this.titan.ready; i++) await wait(100);
      await nextFrame();
      this.spaceFighters();
      await this.warm((p) => this.hud.splash(head, 0.6 + 0.4 * p));
    } catch (err) {
      this.note(err);
    }
    const left = SPLASH_MS - (performance.now() - t0);
    if (left > 0) await wait(left);
    this.stats.deployMs = Math.round(performance.now() - t0);
    // The curtain lifts only once the new arena, Kaiju and combat HUD have been drawn under it twice.
    this.applyPhase();
    await nextFrame();
    await nextFrame();
    this.hud.splash(null);
    this.deploying = false;
    this.audio.roar(1);
    this.kaiju.playRoar();
    this.reportReady(e.wave);
    await wait(600);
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
    this.fx.cctv.enabled = on;
    this.hud.setCctv(on);
    if (!keep) return;
    try {
      localStorage.setItem(CCTV_KEY, on ? 'on' : 'off');
    } catch {
      /* storage blocked: the setting lasts for this visit */
    }
  }
  /** The director changed shot. Returns true when that is another camera: the feed cuts, it never flies. */
  private switchFeed(to: CameraPreset): boolean {
    const f = feedOf(to, this.arena.asset, this.grid.visible);
    if (f.id === this.feedId) return false;
    this.feedId = f.id;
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
      scene: !battle ? 'hangar' : v?.phase === 'defeat' ? 'defeat' : hero ? 'victory' : !slow ? 'climax' : counting && left <= RISER_SECONDS ? 'riser' : 'bullet',
      swell: Math.round(swell * 10) / 10,
      track: (battle && !hero && RIG_TRACK[v?.kaiju?.rig ?? '']) || 'hangar',
      remaining: Math.ceil(left * 10) / 10,
      // Down to the last plates, or the frenzy of a two-danger turn.
      redline: battle && !!v && (v.hull_plates <= 2 || (v.dual_dangers && !!v.kaiju?.phase2)),
      phase2: battle && !!v?.kaiju?.phase2,
      cannon,
    };
    if (this.musicPin) s = { ...s, ...this.musicPin };
    if (s.scene !== 'riser') delete s.remaining;
    if (s.scene !== 'victory') delete s.swell;
    const key = `${s.scene}|${s.track}|${s.remaining}|${s.redline}|${s.phase2}|${s.cannon}|${s.swell}`;
    if (key !== this.musicKey) {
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
  }

  private setMood(id: string) {
    if (id === this.moodId) return;
    this.moodId = id;
    this.mood = MOODS[id] ?? MOODS.harbor_dusk;
    this.needles.setStyle(this.mood.weather);
    this.fxd.ground.set(this.mood.dust);
    this.kaijuPaint.uRimColor.value.set(this.mood.kaijuRim);
    this.kaijuPaint.uShadowTint.value.set(this.mood.shadow);
    this.titanPaint.uShadowTint.value.set(this.mood.shadow);
    this.applyMood(0);
    // Image-based lighting from the sky plus one soft key card.
    const env = new THREE.Scene();
    env.add(this.sky.clone());
    const card = new THREE.Mesh(new THREE.PlaneGeometry(90, 90), new THREE.MeshBasicMaterial({ color: new THREE.Color(this.mood.sun).multiplyScalar(6), side: THREE.DoubleSide }));
    card.position.set(-60, 110, 80);
    card.lookAt(0, 0, 0);
    env.add(card);
    const rt = this.pmrem.fromScene(env, 0.03, 1, 500);
    this.scene.environment?.dispose();
    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = 0.8;
  }

  private applyMood(dt: number) {
    const m = this.mood;
    const k = this.stormK;
    const c = (hex: number, hex2: number | undefined) => new THREE.Color(hex).lerp(new THREE.Color(hex2 ?? hex), k);
    this.skyU.uTop.value.copy(c(m.top, m.top2));
    this.skyU.uHorizon.value.copy(c(m.horizon, m.horizon2));
    this.fog.color.copy(c(m.fog, m.horizon2 ? m.top2 : undefined));
    this.fog.density = m.fogDensity * (1 + k * 0.15);
    this.sun.color.set(m.sun);
    this.rim.color.copy(this.skyU.uHorizon.value).lerp(new THREE.Color(0xffffff), 0.45);
    this.hemi.color.copy(this.skyU.uHorizon.value).lerp(new THREE.Color(0xffffff), 0.35);
    // Distant lightning: it lights the cloud deck, never the whole frame.
    if (m.weather === 'storm' && dt > 0 && Math.random() < dt * 0.2) this.lightning = 1;
    this.lightning = Math.max(0, this.lightning - dt * 3.2);
    const bolt = this.lightning * this.lightning;
    this.skyU.uFlash.value = bolt;
    // The Chest Cannon darkens the arena's ambient light by 55%.
    const amb = 1 - 0.55 * this.dim;
    this.sun.intensity = m.sunI * (1 + bolt * 0.5) * amb;
    this.rim.intensity = 1.3 * amb;
    this.hemi.intensity = m.ambient * (1 + bolt * 0.4) * amb;
    const battle = this.layout === 'battle';
    this.key.intensity = battle ? 1.05 * amb : 0;
    this.kaijuFill.intensity = battle ? 1.15 * amb : 0;
    this.kaijuFill.color.set(m.sun).lerp(new THREE.Color(0xffffff), 0.5);
    this.titanFill.intensity = (battle ? 1.9 : 2.6) * amb;
    this.titanFill.color.set(m.titanRim).lerp(new THREE.Color(0xffffff), 0.75);
    this.kaijuBounce.intensity = battle && m.bounce ? 1.5 * amb : 0;
    if (m.bounce) this.kaijuBounce.color.set(m.bounce);
    // The mist takes the horizon's hue at low saturation and a fixed mid-low luminance.
    const mist = this.mistU.uColor.value.copy(this.skyU.uHorizon.value);
    const hsl = { h: 0, s: 0, l: 0 };
    mist.getHSL(hsl);
    mist.setHSL(hsl.h, Math.min(hsl.s, 0.3), 0.5);
    mist.convertSRGBToLinear();
    this.mistU.uGain.value = battle ? 0.62 * amb : 0;
    // Redline ignites a crimson rim on the Titan.
    this.titanPaint.uRimColor.value.set(m.titanRim).lerp(CRIMSON, this.redK);
    this.titanPaint.uRimStrength.value = 1 + Math.min(1, this.redK) * 0.15;
  }

  /** Bring the arena, layout, camera home and lighting in line with the display phase. */
  private syncStage(): Promise<void> {
    const v = this.view;
    const bay = !v || BAY_PHASES.has(v.phase) || !v.kaiju || (v.phase === 'wave_outro' && !this.falling);
    const k = v?.kaiju;
    const arena = bay || !k ? HANGAR : k.arena_asset_id;
    const mood = bay || !k ? 'shatterdome_hangar' : isSim(v) ? 'holodeck' : k.lighting;
    const key = `${bay ? 'bay' : 'battle'}|${arena}|${mood}`;
    // Callers that arrive mid-transition wait for the same arena load.
    if (key === this.stageKey) return this.stageLoad;
    this.stageKey = key;
    this.stageLoad = this.enterStage(key, bay, arena, mood);
    return this.stageLoad;
  }

  private async enterStage(key: string, bay: boolean, arena: string, mood: string) {
    await this.track(this.arena.set(arena));
    if (this.stageKey !== key) return;
    this.layout = bay ? 'bay' : 'battle';
    this.setMood(mood);
    this.scenery.dress(bay ? '' : arena);
    this.grid.visible = mood === 'holodeck';
    this.kaiju.setHolo(mood === 'holodeck');
    this.titan.proud = false;
    this.moves.clear();
    this.power.release();
    this.audio.setArena(bay ? 'hangar' : mood.startsWith('downtown') ? 'city' : mood === 'volcanic_caldera' ? 'caldera' : 'harbor');
    // Nothing torn loose, smoking or glowing follows the fighters into the next room.
    this.fxd.clear();
    this.vfx.snuff();
    this.kaiju.clearDebris();
    if (bay) {
      this.walkT.place(0);
      this.titan.group.position.set(0, 0, 0);
      this.titan.group.rotation.y = 0;
      this.sun.position.set(3, 30, 9);
      this.titan.aimAt(null);
      this.titan.setCoil(0);
      this.titan.setGuard(0);
      this.clearStaged();
    } else {
      this.walkT.place(TITAN_BATTLE.x);
      this.titan.group.position.copy(TITAN_BATTLE);
      this.titan.group.rotation.y = Math.PI / 2;
      this.titan.setGuard(1);
      this.sun.position.set(-14, 26, 18);
    }
    this.sun.target.position.set(0, 0, 0);
    this.director.setHome(bay ? 'bay' : 'ots');
    this.hud.setLayout(this.layout);
  }

  // ------------------------------------------------------------------ server frames

  onFrame(f: UpdateFrame<TvStateView>) {
    this.connected = f.connected;
    this.serverPhase = f.view.phase;
    this.serverSim = isSim(f.view);
    this.timer = f.timer;
    this.timerAt = performance.now();
    this.cannon = f.cannon ?? null;
    this.crew = f.crew;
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
    if (!this.view) {
      this.view = structuredClone(f.view);
      this.applyPhase();
      // A display that joins mid-run builds its fighter now rather than when the queue drains.
      if (f.view.phase !== 'lobby') this.syncTitan();
    }
    this.prepare(f.view);
    // A wave is starting and nothing is left to play out: drop the curtain now, on this very frame,
    // so the bay is never seen without its panels while the choreography queue spins up.
    const starting = f.events.find((e) => e.type === 'wave_started');
    if (starting && this.queue.length === 0 && !this.deploying) this.hud.splash(this.splashHead(starting.wave), 0.02);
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
    // In the drill his instructions already end on the order.
    if (this.voice.speaking === 'sim_step_4') return;
    this.voice.say('cannon_fire');
  }

  /** How long a Commander line holds the channel (ms), clicks included. */
  voiceMs(id: string): number {
    return (this.audio.voiceSeconds(id) ?? 4) * 1000;
  }

  /** Where the Kaiju stands on screen, from its last sampled silhouette. */
  private kaijuRect() {
    const w = this.root.clientWidth, h = this.root.clientHeight;
    const cloud = this.clouds.kaiju;
    const v = new THREE.Vector3();
    let x0 = w, x1 = 0, y0 = h, y1 = 0;
    for (let i = 0; cloud && i < cloud.length; i += 3) {
      v.fromArray(cloud, i).project(this.camera);
      const x = (v.x * 0.5 + 0.5) * w, y = (-v.y * 0.5 + 0.5) * h;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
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

  /** Start downloading whatever the newest view needs, ahead of the choreography catching up. */
  private prepare(v: TvStateView) {
    const k = v.kaiju;
    if (v.phase === 'briefing') {
      const w = this.catalog.waves[0];
      this.loader.preload([w.asset_id, ...w.parts.map((x) => x.asset_id)]);
    }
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
        this.kaiju.build(k).then(() => {
          this.kaiju.setHolo(!!this.view && isSim(this.view));
          this.stats.wavesBuilt++;
          this.walkK.place(TITAN_BATTLE.x + duelGap(this.kaiju.reach));
          // Warm the cache for the next wave so its reveal is quick.
          const next = this.catalog.waves[k.wave + 1];
          if (next) this.loader.preload([next.asset_id, ...next.parts.map((x: any) => x.asset_id)]);
        }),
      );
      this.waveLoads.set(k.id, p);
    }
    return p;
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
        if (item.apply) this.applyView(item.apply.view);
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
    if (prevPhase !== v.phase) this.applyPhase();
    this.syncTitan();
    // A TV that (re)joins mid-wave never sees `wave_started`: build from the live view instead.
    const combat = v.phase === 'combat_turn' || v.phase === 'turn_climax' || v.phase === 'chest_cannon' || v.phase === 'defeat';
    if (combat && v.kaiju && v.kaiju.id !== this.kaiju.id && !this.waveLoads.has(v.kaiju.id)) {
      const wave = v.kaiju.wave;
      void this.ensureWave(v.kaiju).then(() => this.syncStage()).then(() => this.reportReady(wave));
    }
    void this.syncStage();
  }

  private syncTitan() {
    const v = this.view;
    if (!v) return;
    const stations = v.pilots.map((p) => p.station).filter((s): s is string => !!s);
    this.track(this.titan.apply(v.appearance, stations));
    const glow = this.catalog.cosmetics.glows.find((g) => g.id === v.appearance.color_palette.glow);
    if (glow) this.glow.set(glow.hex);
  }

  private applyPhase() {
    const v = this.view!;
    const cin = this.catalog.balance.cinematics;
    this.time.setBase(v.phase === 'combat_turn' ? cin.base_time_scale : v.phase === 'defeat' ? 0.3 : v.phase === 'wave_victory' && !this.collapsing ? 0.35 : 1);
    if (v.phase !== 'chest_cannon') this.chargeAt = 0;
    // Bay: the Titan stands in the left two thirds, the docked UI takes the right third.
    this.director.lookShift = 5.2;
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
  private bucketPos(b: Pick<BucketView, 'kind' | 'part'>): THREE.Vector3 {
    if (b.kind !== 'core' && b.part != null) return this.kaiju.partPos(b.part);
    const p = this.kaiju.corePos();
    return b.kind === 'core' ? p : p.setY(p.y + this.kaiju.height * 0.2);
  }
  private screen(pos: THREE.Vector3) {
    const p = pos.clone().project(this.camera);
    return { x: (p.x * 0.5 + 0.5) * this.root.clientWidth, y: (-p.y * 0.5 + 0.5) * this.root.clientHeight, ok: p.z < 1 && Math.abs(p.x) < 1 && Math.abs(p.y) < 1 };
  }
  /** The reactor's mouth: the charge gathers here and the beam leaves from here. */
  private chest() {
    return this.titan.reactor();
  }
  private stationSocket(pilot: number | null | undefined): THREE.Vector3 {
    const st = pilot != null ? this.view?.pilots[pilot]?.station : null;
    const socket = this.catalog.stations.stations.find((s) => s.id === st)?.weapon_socket;
    return socket ? this.titan.anchor(socket) : this.chest();
  }
  private popup(pos: THREE.Vector3, text: string, cls: string) {
    const p = pos.clone().project(this.camera);
    if (p.z > 1) return;
    const w = this.root.clientWidth;
    const h = this.root.clientHeight;
    this.stats.popups++;
    this.hud.popup((p.x * 0.5 + 0.5) * w, (-p.y * 0.5 + 0.5) * h, text, cls);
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
    this.power.release();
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
    }
  }

  /**
   * Bullet-time: a card never cuts the camera or plays its hit. Each icon wakes a system on the Titan
   * (hot blade, shield emitters, thrusters, capacitors), the targeted bucket gets a weapons lock, and
   * the blow itself waits for the climax. The buckets fill on the HUD immediately.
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
    const card: StagedCard = { pilot: e0.pilot ?? null, special, hits: fills.filter((f) => f.kind !== 'danger') };
    if (this.next) this.showBuckets(this.next);
    for (const f of fills) this.power.add(f.symbol);
    for (const id of new Set(fills.map((f) => f.bucket))) this.locks.set(id, (this.locks.get(id) ?? 0) + 1);
    this.cards.push(card);
    // No clip is started here: the planted guard only turns its torso, or lifts the shield a little.
    this.titan.setCoil(Math.min(0.5, this.cards.filter((c) => c.hits.length).length / 6));
    if (fills.some((f) => f.kind === 'danger')) {
      this.titan.setRaise(1);
      this.audio.shield();
    }
    if (card.hits.length) this.titan.aimAt(this.bucketPos(card.hits[0]));
    if (special) {
      const st = this.catalog.stations.stations.find((s) => s.id === this.view?.pilots[e0.pilot]?.station);
      this.stamp(st?.special_name ?? 'SPECIAL', `${this.name(e0.pilot)} · ${st?.special_label ?? ''}`, 'crit');
      this.fxd.sparks.emit(this.stationSocket(e0.pilot), { count: 70, speed: 12, life: 0.8 });
      this.vfx.flash(this.stationSocket(e0.pilot), 0xffe2b8, 40, 0.4);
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
   * The Core just gave way: everything still hanging in the air lands on it, then the Titan plants
   * itself and charges its chest reactor in slow motion until the crew fires (see `cannonBeat`).
   */
  private shatterCore() {
    const core = this.kaiju.corePos();
    this.cards = [];
    this.locks.clear();
    this.power.release();
    this.vfx.snuff();
    this.impactFrame(core, AMBER, 0.8, new THREE.Vector3(1, 0.2, 0));
    this.director.shake(0.7, new THREE.Vector3(1, 0.3, 0));
    this.hitVisual('core', 9);
    this.fxd.play('part_break', core, { dir: new THREE.Vector3(-0.6, 0.6, 0.5).normalize(), scale: 1.2 });
    this.audio.partBreak();
    this.kaiju.setWindup(0);
    this.kaiju.playStagger();
    this.voice.say(this.view && isSim(this.view) ? 'sim_step_4' : 'cannon_ready');
    setTimeout(() => {
      if (this.view?.phase !== 'chest_cannon') return;
      this.chargeAt = performance.now();
      this.dimTarget = 0.45;
      this.titan.aimAt(null);
      this.titan.setRaise(0);
      this.titan.setCoil(0);
      this.titan.setFiring(0.75);
      this.audio.cannonReady();
      this.director.cut('cannon', 30, undefined, 7);
      this.power.add('charge', 5);
    }, 650);
  }

  /**
   * The climax: time snaps to 1.0x, the low-pass rips open and the ClimaxQueue plays as a few
   * coalesced beats: setup snap, attack chain, part breaks, the Kaiju's counter-strike. When the Core
   * is already open the Chest Cannon is the whole climax.
   */
  private async playClimax(events: GameEvent[]) {
    if (events.some((e) => e.type === 'chest_cannon_fired')) return this.cannonBeat(events);
    const cards = this.cards;
    this.cards = [];
    const attacks = events.filter((e) => e.type === 'enemy_attack');
    const blocked = events.filter((e) => e.type === 'danger_blocked');
    const drilled = events.filter((e) => e.type === 'simulated_hit');
    const perfect = events.some((e) => e.type === 'perfect_block');
    const kill = events.find((e) => e.type === 'core_destroyed');
    const mine = new Set(['turn_resolving', 'enemy_attack', 'simulated_hit', 'danger_blocked', 'perfect_block', 'core_destroyed', 'part_broken', 'hull_changed', 'last_plate']);
    const rest = events.filter((e) => !mine.has(e.type));

    // Coalesce what was staged into one strike per part.
    const hits: Hit[] = [];
    const hitFor = (key: number | 'core') => {
      let h = hits.find((x) => x.key === key);
      if (!h) hits.push((h = { key, icons: 0, symbols: [], cards: new Set(), breaks: [], kill: false, also: [] }));
      return h;
    };
    for (const c of cards) {
      for (const f of c.hits) {
        const h = hitFor(f.kind === 'core' ? 'core' : f.part!);
        h.icons++;
        h.symbols.push(f.symbol);
        h.cards.add(c);
      }
    }
    for (const e of events) if (e.type === 'part_broken') hitFor(e.part).breaks.push(e);
    if (kill) hitFor('core').kill = true;
    // Breaks and the kill come last; at most three strikes, the overflow lands with an ordinary one.
    hits.sort((a, b) => Number(a.kill) - Number(b.kill) || a.breaks.length - b.breaks.length);
    while (hits.length > 3) {
      const extra = hits.shift()!;
      hits[0].also.push(extra, ...extra.also);
    }
    const counter = attacks.length > 0 || blocked.length > 0 || drilled.length > 0;
    const big = (h: Hit) => h.breaks.length > 0 || h.kill || h.also.some((x) => x.breaks.length > 0);
    const blade = hits.some((h) => !MOVES[this.credit(h).station].ranged);
    const nominal = 350 + (blade || counter ? CLOSE_MS + CLOSE_WAIT_MS : 0) + hits.reduce((n, h) => n + 650 + (big(h) ? 800 : 0), 0) + (counter ? 1900 : 0) + (blade || counter ? HOME_MS : 0);
    const budget = Math.max(5000, (this.timer.climax?.budget_ms ?? 9000) - 300);
    // The beats between blows can be tightened; footfalls and thruster hops keep their own weight.
    const k = THREE.MathUtils.clamp(budget / nominal, 0.75, 1);

    this.stats.climaxes++;
    this.time.setBase(1);
    this.time.snap();
    this.titan.setCoil(0);
    this.titan.setRaise(0);
    this.kaiju.setWindup(1);
    await this.beat(350 * k);

    for (const h of hits) await this.strikeBeat(h, k);
    this.locks.clear();
    if (counter) await this.counterBeat(attacks, blocked, drilled, perfect, events, k);
    await this.goHome();
    for (const e of rest) {
      const hold = this.handle(e);
      if (hold) await wait(Math.min(hold, 1500));
    }

    this.settleStance();
    // Everyone is back in stance before the clock drops into bullet-time again.
    this.kaiju.setWindup(0);
    this.kaiju.recover();
    for (let i = 0; i < 60 && !(this.kaiju.steady && !this.walkT.away && !this.walkK.away); i++) await wait(25);
    this.stats.acks++;
    this.conn.send({ type: 'climax_complete', turn: events[0].turn });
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
      const late = setTimeout(go, ms + 1500);
      this.beats.push({ at: this.sceneMs + ms, go });
    });
  }

  /** Centre-to-centre distance at which they are inside each other's reach. */
  private clinch() {
    const front = (cloud: Float32Array | null, home: number, way: number, d: number) => {
      let m = 0;
      for (let i = 0; cloud && i < cloud.length; i += 3) m = Math.max(m, (cloud[i] - home) * way);
      return m || d;
    };
    return Math.max(5.5, 0.76 * (front(this.clouds.titan, this.walkT.home, 1, 3) + front(this.clouds.kaiju, this.walkK.home, -1, 5)));
  }
  /**
   * They close. The Kaiju takes one enormous step out of its corner; the Titan crosses the rest on its
   * thrusters. Resolves `early` ms before the Titan is there.
   */
  private async close(early: number, jet = false): Promise<void> {
    const gap = this.clinch();
    const kx = this.walkK.away ? this.walkK.x : Math.max(0.54 * gap, this.walkK.home - this.walkK.reach);
    const tx = kx - gap;
    if (this.walkT.x > tx - 0.6) {
      if (!jet) return this.beat(200);
      // Already toe to toe: a hop back buys the run-up.
      this.power.burn(0.6, true);
      this.walkT.go(this.walkT.x - 3.2, 0.42, { hop: 0.5 });
      await this.beat(430);
    }
    const fresh = !this.walkK.away;
    this.director.cut('clash', (CLOSE_MS + CLOSE_WAIT_MS) / 1000 + 0.6, new THREE.Vector3((tx + kx) / 2, 0, 0), 7);
    if (fresh) {
      this.walkK.go(kx, 2, { step: 'open' });
      await this.beat(CLOSE_WAIT_MS);
    }
    this.power.burn(1, jet);
    this.audio.dash();
    this.groundBurst(this.titan.group.position, 0.8);
    const s = fresh ? CLOSE_MS : 550;
    this.walkT.go(tx, s / 1000, { hop: jet ? 1.5 : fresh ? 0.7 : 0.35 });
    await this.beat(Math.max(0, s - early));
  }
  /** Both back on their marks before the clock slows down again. */
  private async goHome() {
    this.power.burn(0);
    this.blade.retract();
    if (!this.walkT.away && !this.walkK.away) return;
    this.director.cut('ots', 0.01, undefined, 5);
    if (Math.abs(this.walkK.x - this.walkK.home) > 0.05) this.walkK.go(this.walkK.home, HOME_MS / 1000, { step: 'close' });
    if (Math.abs(this.walkT.x - this.walkT.home) > 0.05) {
      this.power.burn(0.5);
      this.walkT.go(this.walkT.home, 1.1, { hop: 0.5 });
    }
    for (let i = 0; i < 60 && (this.walkT.moving || this.walkK.moving); i++) {
      await this.beat(50);
      if (!this.walkT.moving) this.power.burn(0);
    }
  }

  /** Who a strike belongs to: the engine's pick when it finished something, else whoever put the most into it. */
  private credit(h: Hit): { station: string; pilot: string } {
    const all = [h, ...h.also];
    const e = all.flatMap((x) => x.breaks).find((b) => b.mvp);
    if (e && MOVES[e.mvp.mvp_station]) return { station: e.mvp.mvp_station, pilot: e.mvp.mvp_pilot_name };
    const score = new Map<number, number>();
    for (const c of new Set(all.flatMap((x) => [...x.cards]))) if (c.pilot != null) score.set(c.pilot, (score.get(c.pilot) ?? 0) + c.hits.length + (c.special ? 100 : 0));
    const top = [...score].sort((a, b) => b[1] - a[1])[0]?.[0];
    const p = top == null ? undefined : this.view?.pilots[top];
    return { station: p?.station && MOVES[p.station] ? p.station : boltHit(h) ? 'reactor' : 'blade_arm', pilot: p?.name ?? 'CREW' };
  }

  private sign(station: string, pilot: string, text?: string) {
    this.signed.push({ station, pilot });
    this.hud.signature(station, pilot, text);
  }

  /**
   * One strike of the attack chain, in the style of the station that earned it: coil → snap → hitstop at
   * contact → heavy recovery. Blade, shield and thrusters are delivered in person and the rest of the
   * chain is fought there; reactor, artillery and bridge strike from where the Titan stands.
   */
  private async strikeBeat(h: Hit, k: number) {
    const heavy = this.catalog.balance.cinematics.heavy_hit_icons as number;
    const all = [h, ...h.also];
    const breaking = all.some((x) => x.breaks.length > 0) || h.kill;
    const { station, pilot } = this.credit(h);
    const move = MOVES[station];
    const icons = all.reduce((n, x) => n + x.icons, 0);
    const power = h.kill ? 1 : Math.min(1, icons / (heavy * 1.5));
    const lead = station === 'artillery' ? 520 : 0;
    const seconds = (650 + lead + (breaking ? 800 * k : 0)) / 1000 + 0.6;
    const at = () => this.posOf(h.key);
    this.titan.aimAt(at());

    if (!move.ranged) {
      if (station === 'blade_arm') this.blade.ignite(9);
      await this.close(CONTACT_MS, station === 'thrusters');
    }
    // Both giants stay in the picture: the move is the Titan's, the pain is the Kaiju's.
    this.director.cut('clash', seconds, undefined, 9);
    this.sign(station, pilot);
    this.titan.strike(move.pose, move.hold);
    const wind = this.wind(station, at);
    await this.beat(CONTACT_MS + lead - 65);
    // Contact comes out of 65 ms of silence.
    this.audio.preImpact();
    await this.beat(65);
    wind();

    // Contact: the whole world stops while the impact frames, sparks and shake fire.
    const pos = at();
    const travel = pos.clone().sub(this.titan.group.position).setY(0).normalize();
    this.power.burn(0);
    const tint = breaking ? AMBER : ({ reactor: this.glow, bridge: AEGIS_CYAN, aegis: AEGIS_CYAN } as Record<string, THREE.ColorRepresentation>)[station] ?? 0xffb070;
    this.time.hitstop(breaking ? 140 : Math.round(85 + 50 * power));
    this.stats.hitstops++;
    this.impactFrame(pos, tint, 0.75 + 0.5 * power, station === 'bridge' ? new THREE.Vector3(0, -1, 0) : travel);
    this.director.shake(0.3 + 0.5 * power, travel);
    if (station !== 'artillery') this.director.thud(0.5 + 0.5 * power);
    this.audio.impact(0.45 + 0.55 * power);
    for (const x of all) if (x.icons > 0 || x.kill) this.hitVisual(x.key, Math.max(x.icons, x.kill ? heavy * 2 : 0));
    if (icons >= heavy * 1.5 && !breaking) {
      this.kaiju.playStagger();
      this.stamp('CRITICAL STRIKE', 'ARMOR FAILING', 'crit');
    }
    await this.land(station, at, breaking);
    // The blade is out for the follow-through, then draws back in.
    if (station === 'blade_arm') this.blade.ignite(0.45);
    if (breaking) {
      // The mesh tears off its socket and tumbles free, and the Kaiju is driven back on its heels.
      this.audio.preImpact();
      await this.beat(65);
      this.director.cut('part_break', 0.8 * k + 0.6, at(), 12);
      for (const x of all) for (const b of x.breaks) this.breakVisual(b);
      if (h.kill) this.coreKill(at());
      if (!move.ranged && station === 'blade_arm') this.walkK.go(Math.min(this.walkK.home, this.walkK.x + 1.4), 0.75, { ease: 'out', skid: true });
      await this.beat(800 * k);
    }
    await this.beat(Math.max(200, 650 * k - 0.4 * CONTACT_MS));
  }

  /** What a station does on the way to contact. Returns what it does on contact itself. */
  private wind(station: string, at: () => THREE.Vector3): () => void {
    const later = (ms: number, f: () => void) => void this.beat(ms).then(f);
    const steam = new THREE.Color(0x9aa6b2);
    if (station === 'blade_arm') this.audio.slash();
    else if (station === 'aegis') {
      this.audio.shield();
      this.vfx.flash(this.titan.anchor('socket_weapon_l'), AEGIS_CYAN, 60, 0.5);
    } else if (station === 'thrusters') this.audio.dash();
    else if (station === 'reactor') {
      // Coils vent, then both fists go into the ground.
      this.power.add('charge', 4);
      this.audio.vent();
      for (const s of ['socket_chest', 'socket_relic_shoulder_l', 'socket_relic_shoulder_r']) this.fxd.plume(this.titan.anchor(s), UP_AXIS, 4, 0.8, steam, 0.4, 0.2, 1.4);
    } else if (station === 'artillery') {
      later(CONTACT_MS - 60, () => {
        this.audio.missiles();
        for (let i = 0; i < 8; i++) later(i * 55, () => {
          const side = i % 2 ? 1 : -1;
          this.moves.missile(this.pod(side), side, at, 0.56 + 0.03 * i, (p) => {
            this.fxd.play('melee_clash', p, { dir: new THREE.Vector3(-0.5, 0.5, 0.6).normalize(), scale: 0.6 });
            this.fxd.plume(p, UP_AXIS, 4, 1, new THREE.Color(0x15161a), 0.7, 0.8, 2.4);
            this.kaiju.hit(null, 0.25, this.titan.group.position);
            this.audio.impact(0.35);
          });
        });
      });
    } else if (station === 'bridge') {
      // The designator finds its mark 0.3 s before the lance follows it down.
      later(CONTACT_MS - 300, () => {
        this.moves.designate(at(), 0.3);
        this.audio.cannonReady();
      });
    }
    return () => {
      if (station === 'reactor') {
        const fists = this.titan.group.position.clone().add(new THREE.Vector3(3, 0.15, 0));
        this.groundBurst(fists, 1);
        this.fxd.ring(fists, 15, 0.7, 0xffdc8a);
        this.moves.arc(() => this.titan.reactor(), at, 0.6);
        this.audio.emp();
      } else if (station === 'bridge') {
        this.moves.strike(at());
        this.audio.railgun();
      }
    };
  }

  /** The rest of the move, after the frozen frame. */
  private async land(station: string, at: () => THREE.Vector3, breaking: boolean) {
    const shove = (d: number, s: number) => this.walkK.go(Math.min(this.walkK.home, this.walkK.x + d), s, { ease: 'out', skid: true });
    const right = new THREE.Vector3(1, 0, 0);
    if (station === 'aegis') {
      // Shoulder to shoulder, grinding, then thrown off.
      const guard = () => this.titan.anchor('socket_weapon_l').add(new THREE.Vector3(0.7, 0, 0.4));
      this.shielding = true;
      const grapple = this.fxd.play('shield_grapple', guard(), { dir: new THREE.Vector3(0.3, 0.6, 0.75).normalize(), scale: 1.1, seconds: 0.35 });
      this.audio.grind(0.35);
      this.power.burn(0.7);
      for (let i = 0; i < 7; i++) {
        grapple.move(guard());
        await this.beat(50);
      }
      grapple.stop();
      this.shielding = false;
      this.power.burn(0);
      shove(2.4, 0.9);
      this.kaiju.playStagger(0.7);
      this.fxd.ring(this.kaiju.group.position.clone().setY(0.15), 13, 0.7, this.fxd.ground);
      this.fxd.play('foot_dust', this.kaiju.group.position.clone().setY(0.15), { scale: 1.8 });
      this.director.shake(0.6, right);
      this.audio.impact(0.9);
    } else if (station === 'thrusters') {
      // Harbor mist dragged along behind eighty metres of steel.
      const wake = this.titan.group.position.clone();
      for (let i = 0; i < 5; i++) this.fxd.plume(wake.clone().add(new THREE.Vector3(-1.5 - i * 1.5, 0.8, 0)), new THREE.Vector3(-0.8, 0.35, 0.2), 4, 1.5, this.fxd.ground, 0.45, 0, 2.6);
      this.kaiju.swipe();
      this.kaiju.playStagger(0.8);
      shove(2, 0.8);
      await this.beat(120);
    } else if (station === 'reactor') {
      this.kaiju.playStagger(0.6);
      await this.beat(breaking ? 380 : 220);
    } else if (station === 'bridge') {
      this.kaiju.playStagger(1);
      this.groundBurst(this.kaiju.group.position, 1);
      await this.beat(200);
    } else if (station === 'artillery') {
      // Two rail shots through the smoke, one from each shoulder.
      for (const i of [0, 1]) {
        await this.beat(190);
        const to = at();
        this.moves.rail(i, this.pod(i ? 1 : -1), to);
        this.audio.railgun();
        this.fxd.play('melee_clash', to, { dir: new THREE.Vector3(-0.6, 0.4, 0.6).normalize(), scale: 0.9 });
        this.kaiju.hit(null, 0.6, this.titan.group.position);
        this.titan.recoil(0.25);
        this.director.shake(0.35, right);
      }
      this.fxd.plume(at(), UP_AXIS, 8, 1.6, new THREE.Color(0x141519), 0.7, 0.5, 3);
      await this.beat(160);
    }
  }

  /** The mouth of a shoulder pod. */
  private pod(side: number): THREE.Vector3 {
    return this.titan.anchor(side > 0 ? 'socket_relic_shoulder_l' : 'socket_relic_shoulder_r').add(new THREE.Vector3(0.5, 0.7, 0));
  }

  /**
   * The wave is won. The Kaiju goes down in its own dust with every light on it out; then a drone takes
   * over and circles the Titan for as long as the crew wants to look at it.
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
    this.vfx.snuff();
    this.kaiju.quench();
    this.kaiju.playDeath();
    this.dimTarget = 0;
    this.time.setBase(1);
    this.director.cut('kaiju_low', 3, undefined, 8);
    this.audio.collapse();
    const ground = this.kaiju.group.position.clone().setY(0);
    const size = this.kaiju.height / 10;
    this.fxd.collapse(ground, 0.7 * size);
    await at(480);
    this.fxd.collapse(ground, 1.1 * size);
    this.director.thud(1);
    this.director.shake(0.7, UP_AXIS);
    this.scenery.thud(1);
    this.audio.stomp(1);
    await at(COLLAPSE_MS);
    this.collapsing = false;
    v.phase = 'wave_victory';
    this.applyPhase();
    this.hero();
    // The last wave has its own line (run_ended); the drill has already said everything.
    if (!last && !isSim(v)) this.voice.say('wave_cleared');
  }

  /** The victory shot: feet planted, arms down, steam off the chest, a drone going round. */
  private hero() {
    this.heroAt = performance.now();
    this.falling = true;
    this.blade.clear();
    this.power.release();
    this.walkT.place(TITAN_BATTLE.x);
    this.titan.setGuard(0);
    this.titan.proud = true;
    this.titan.aimAt(null);
    this.director.setHome('victory');
    this.audio.victorySwell();
  }

  /** What hangs in the air around a machine that has just won. */
  private smoulder(dt: number) {
    const tp = this.titan.group.position;
    const near = () => this.camera.position.clone().lerp(tp, 0.2 + 0.7 * Math.random()).add(new THREE.Vector3((Math.random() - 0.5) * 16, (Math.random() - 0.3) * 9, (Math.random() - 0.5) * 16));
    if (Math.random() < dt * 26) {
      const p = near();
      if (p.y > 0.3) this.fxd.sparks.emit(p, { count: 2, speed: 1.1, dir: UP_AXIS, spread: 0.9, life: 2.6, width: 0.035, gravity: -0.5, streak: 0.02 });
    }
    const steam = new THREE.Color(0xa3afba);
    if (Math.random() < dt * 7) this.fxd.plume(this.titan.reactor().add(new THREE.Vector3(0.7, -0.5, Math.random() < 0.5 ? 0.9 : -0.9)), new THREE.Vector3(1, 0.12, 0), 1, 0.4, steam, 0.16, 0, 1.5);
    if (Math.random() < dt * 6) this.fxd.plume(this.titan.anchor('socket_dorsal'), new THREE.Vector3(-0.7, 0.8, 0), 1, 0.7, steam, 0.24, 0, 2);
    // Fires still going where it fell.
    if (Math.random() < dt * 14) {
      const a = Math.random() * Math.PI * 2, d = 2 + 6 * Math.random();
      const p = new THREE.Vector3(this.walkK.home + Math.cos(a) * d, 0.3, Math.sin(a) * d);
      this.fxd.smoke.emit(p, new THREE.Vector3(0, 1.8, 0), new THREE.Color(0x2b2c30), { size: 1.5, grow: 3.4, life: 3.4, alpha: 0.5, rise: 1.4, heat: 0.5 });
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
    this.hud.doors('shut', [!home ? 'TARGET NEUTRALIZED' : isSim(v) ? 'SIMULATION COMPLETE' : 'MISSION COMPLETE', 'RETURNING TO SHATTERDOME']);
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
    this.stamp('CORE DESTROYED', '', 'crit');
  }

  /**
   * The Kaiju answers in person, feet planted: it rears and comes down. If everything was blocked the
   * shield takes it: half a second of grinding steel, then the Titan throws it off. Whatever was left
   * open goes through onto the hull and sends the Titan back on its heels.
   */
  private async counterBeat(attacks: GameEvent[], blocked: GameEvent[], drilled: GameEvent[], perfect: boolean, events: GameEvent[], k: number) {
    this.titan.aimAt(null);
    this.audio.roar(0.5);
    await this.close(120);
    this.power.burn(0);
    this.director.cut('clash', 2.6, undefined, 9);
    this.titan.setBrace(blocked.length > 0);
    this.kaiju.playStrike();
    await this.beat(CONTACT_MS - 65);
    this.audio.preImpact();
    await this.beat(65);

    if (blocked.length) {
      const guard = () => this.titan.anchor('socket_weapon_l').add(new THREE.Vector3(0.6, 0, 0.4));
      const shield = guard();
      this.popup(shield.clone().setY(shield.y + 1.5), 'BLOCKED', 'shield');
      this.shielding = true;
      this.wall.impact(shield, false, 1);
      this.impactFrame(shield, AEGIS_CYAN, 0.9, new THREE.Vector3(-1, 0, 0));
      this.time.hitstop(100);
      this.stats.hitstops++;
      this.director.shake(0.6, new THREE.Vector3(-1, 0, 0));
      this.director.thud(1);
      this.audio.shield();
      this.audio.grind(0.55);
      this.fxd.play('melee_clash', shield, { dir: new THREE.Vector3(0.5, 0.5, 0.7).normalize(), scale: 1.1 });
      // Locked together: the Kaiju leans in, the Titan's heels give ground.
      const grapple = this.fxd.play('shield_grapple', shield, { dir: new THREE.Vector3(0.3, 0.6, 0.75).normalize(), scale: 1.1, seconds: 0.55 });
      this.walkT.go(this.walkT.x - 0.8, 0.6, { skid: true });
      this.walkK.go(this.walkK.x - 0.8, 0.6, { skid: true });
      for (let i = 0; i < 11; i++) {
        grapple.move(guard());
        this.director.shake(0.13, new THREE.Vector3(-1, 0.3, 0));
        await this.beat(50);
      }
      grapple.stop();
      this.shielding = false;
      if (!attacks.length && !drilled.length) {
        // …and throws it off, all the way back to its mark. An Aegis pilot puts a shoulder into it.
        const by = blocked.find((e) => e.mvp)?.mvp;
        const ram = by?.mvp_station === 'aegis';
        this.sign(by?.mvp_station ?? 'aegis', by?.mvp_pilot_name ?? 'CREW', ram ? undefined : 'SHIELD PARRY');
        this.power.burn(0.8);
        this.titan.strike(ram ? 'ram' : 'guard');
        if (ram) {
          this.fxd.ring(this.kaiju.group.position.clone().setY(0.15), 13, 0.7, this.fxd.ground);
          this.fxd.play('foot_dust', this.kaiju.group.position.clone().setY(0.15), { scale: 1.6 });
        }
        this.walkK.go(this.walkK.home, 0.95, { ease: 'out', skid: true });
        this.kaiju.hit(null, 0.8, this.titan.group.position);
        this.kaiju.playStagger(0.6);
        this.fxd.play('melee_clash', guard(), { dir: new THREE.Vector3(1, 0.3, 0.3).normalize(), scale: 0.9 });
        this.director.shake(0.5, new THREE.Vector3(1, 0, 0));
        this.audio.perfectBlock();
      }
      if (perfect) {
        this.stats.perfectBlocks++;
        this.audio.gong();
        this.time.hitstop(120);
        this.stats.hitstops++;
        this.stamp('PERFECT BLOCK', 'ARMOR HOLDING', 'parry');
        this.voice.say('perfect_block');
      }
      await this.beat(attacks.length || drilled.length ? 60 : 300);
      this.power.burn(0);
      this.titan.setBrace(false);
      if (attacks.length || drilled.length) {
        // One was held; the other comes in under the guard.
        this.kaiju.playStrike();
        await this.beat(CONTACT_MS);
      }
    }
    for (const [i, e] of attacks.entries()) {
      if (i) await this.beat(150);
      this.enemyHit(e);
    }
    if (drilled.length) {
      // A hologram's claws go straight through: light, noise, and nothing lost.
      const chest = this.chest();
      this.vfx.flash(chest, AEGIS_CYAN, 60, 0.4);
      this.fxd.ring(this.titan.group.position.clone().setY(0.15), 9, 0.5, 0x35c8ec);
      this.impactFrame(chest, AEGIS_CYAN, 0.6, new THREE.Vector3(-1, 0, 0));
      this.director.shake(0.35, new THREE.Vector3(-1, 0, 0));
      this.audio.emp();
      this.hud.title('SIMULATED HIT', 'NO ARMOR LOST', 2000, 'gold');
    }
    // Plates and the Commander's call follow the blow, not the clock running out.
    for (const e of events) if (e.type === 'hull_changed') this.handle(e);
    if (attacks.length) this.voice.say(events.some((e) => e.type === 'last_plate') ? 'last_plate' : 'hull_lost');
    await this.beat(attacks.length ? 800 : 650 * k);
    this.titan.setBrace(false);
  }

  /** An open danger lands: the whole creature goes through the guard and the Titan is thrown back. */
  private enemyHit(e: GameEvent) {
    const chest = this.chest();
    const back = new THREE.Vector3(-1, 0, 0);
    if (/tail|whip|tentacle|lash|claw/i.test(`${e.name} ${this.part(e.part)?.name ?? ''}`)) this.kaiju.swipe();
    this.titan.recoil(1);
    this.walkT.go(Math.max(this.walkT.home - 2.5, this.titan.group.position.x - 4.5), 0.9, { ease: 'out', skid: true });
    this.fxd.play('melee_clash', chest, { dir: new THREE.Vector3(-0.6, 0.5, 0.7).normalize(), scale: 1.4 });
    this.fxd.plume(chest, back, 6, 1.1, new THREE.Color(0x17181c), 0.6, 0.7);
    this.vfx.flash(chest, DANGER, 40, 0.3);
    this.impactFrame(chest, DANGER, 1.1, back);
    this.hud.flash('rgba(255,30,10,0.4)', 420);
    this.director.shake(0.9, back);
    this.director.thud(1);
    this.audio.hullHit(1);
    this.time.hitstop(120);
    this.stats.hitstops++;
  }

  /** Sandbox: play one effect slot where it belongs. */
  testVfx(slot: VfxSlot) {
    const lens = new THREE.Vector3(0.3, 0.4, 0.8).normalize();
    if (slot === 'melee_clash') this.fxd.play(slot, this.kaiju.corePos().add(new THREE.Vector3(-2.5, 1, 1.5)), { dir: new THREE.Vector3(-0.6, 0.4, 0.6).normalize() });
    else if (slot === 'shield_grapple') this.fxd.play(slot, this.titan.anchor('socket_weapon_l').add(new THREE.Vector3(0.6, 0, 0.4)), { dir: lens, seconds: 0.45 });
    else if (slot === 'part_break') this.fxd.play(slot, this.kaiju.partPos(0), { dir: lens });
    else if (slot === 'chest_cannon') this.fxd.play(slot, this.chest(), { dir: new THREE.Vector3(1, 0, 0) });
    else this.groundBurst(this.titan.group.position, 1);
  }

  private settleStance() {
    this.vfx.endCharges(new Set(), false);
    this.titan.aimAt(null);
    this.titan.setBrace(false);
    this.titan.setFiring(0);
    this.locks.clear();
    this.power.release();
    this.power.burn(0);
    this.blade.retract();
  }

  /** The kill shot: time snaps back, the arena drops dark, and a razor-edged beam goes through the Core. */
  private async cannonBeat(events: GameEvent[]) {
    this.stats.climaxes++;
    this.stats.cannons++;
    const v = this.view;
    if (v) v.phase = 'turn_climax';
    const budget = Math.max(3300, (this.timer.climax?.budget_ms ?? 6600) - 200);
    const k = Math.min(1, budget / 4200);
    this.time.setBase(1);
    this.time.snap();
    this.titan.setCoil(0);
    this.titan.aimAt(null);
    this.titan.setFiring(1);
    this.dimTarget = 0.6;
    this.director.cut('cannon', 0.75, undefined, 12);
    this.audio.chestCannon();
    // The slam sits 0.45 s into the sound, after its silence.
    await wait(CANNON_CHARGE * 1000 - 90);
    this.director.cut('ots_wide', 2.6 * k + 0.4, undefined, 13);
    await wait(90);
    const chest = this.chest();
    const core = this.kaiju.corePos();
    const travel = core.clone().sub(chest).normalize();
    this.chargeAt = 0;
    this.beam.fire(this.glow, 1.35);
    this.director.rumble(1, 1.25);
    this.fxd.play('chest_cannon', chest, { dir: travel, scale: 1 });
    // Where it goes in: molten metal thrown on through and back along the beam.
    for (let i = 0; i < 14; i++) {
      setTimeout(() => {
        this.fxd.sparks.emit(core, { count: 34, speed: 30, dir: i % 2 ? travel : travel.clone().negate(), spread: 0.7, life: 0.8, width: 0.08 });
        // What comes out of its back: burning smoke, driven on down the line of the beam.
        if (i % 2 === 0) this.fxd.plume(core.clone().addScaledVector(travel, 2.5), travel, 4, 1.6, new THREE.Color(0x16171b), 0.62, 0.9, 2.6);
      }, i * 83);
    }
    this.vfx.flash(core, this.glow, 160, 1.3);
    this.titan.recoil(0.7);
    this.vfx.flash(chest, this.glow, 120, 1.3);
    this.impactFrame(core, this.glow, 1.3, travel);
    this.director.shake(1, travel);
    this.time.hitstop(135);
    this.stats.hitstops++;
    this.hitVisual('core', 12);
    this.stamp('CHEST CANNON', 'DIRECT HIT', 'impact');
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
  private hitVisual(key: number | 'core', icons: number) {
    const pos = this.posOf(key);
    const from = this.titan.group.position.clone().setY(pos.y);
    // Sparks come back off the armour, towards the blade and the lens.
    const back = from.clone().sub(pos).normalize().add(new THREE.Vector3(0, 0.5, 0.7)).normalize();
    const force = Math.min(1, icons / 9);
    this.fxd.play('melee_clash', pos, { dir: back, scale: 0.7 + 0.7 * force });
    this.kaiju.hit(key === 'core' ? null : key, Math.min(1, icons / 9), from);
  }

  private breakVisual(e: GameEvent) {
    const cin = this.catalog.balance.cinematics;
    const p = this.part(e.part);
    if (p) p.broken = true;
    const pos = this.kaiju.breakPart(e.part, this.titan.group.position) ?? this.kaiju.partPos(e.part);
    this.stats.partBreaks++;
    this.time.hitstop(Math.min(140, cin.hitstop_break_ms));
    this.stats.hitstops++;
    this.impactFrame(pos, AMBER, 0.85, new THREE.Vector3(1, 0.2, 0));
    this.director.shake(0.9, new THREE.Vector3(1, 0.3, 0));
    this.fxd.play('part_break', pos, { dir: new THREE.Vector3(0.5, 0.7, 0.5).normalize(), scale: 1 });
    const part = e.part as number;
    this.fxd.smoulder(() => this.kaiju.partPos(part), 3, this.kaiju.height / 10);
    this.vfx.endCharges(new Set(this.view?.kaiju?.parts.filter((x) => x.active && !x.broken).map((x) => x.index) ?? []), true);
    this.audio.partBreak();
    const word = (p?.name ?? 'PART').split(' ').pop()!.toUpperCase().replace(/S$/, '');
    this.stamp('PART BREAK', `${word} SEVERED`, 'impact');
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
        this.syncTitan();
        return;
      case 'run_started':
        this.hud.title(v.appearance.name, 'LAUNCH', 2200);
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
        this.clearStaged();
        this.stormK = 0;
        return;
      }
      case 'turn_started':
        v.wave_turn = e.wave_turn;
        if (this.next) this.showBuckets(this.next);
        this.lastTick = -1;
        this.kaiju.setWindup(0);
        this.kaiju.recover();
        return;
      case 'part_broken':
        this.director.cut('part_break', 1.1, this.kaiju.partPos(e.part), 17);
        this.breakVisual(e);
        return 1100;
      case 'core_exposed': {
        if (k) k.core_exposed = true;
        const core = this.kaiju.corePos();
        this.fxd.play('melee_clash', core, { dir: new THREE.Vector3(-0.5, 0.4, 0.7).normalize(), scale: 1.3 });
        this.impactFrame(core, DANGER, 0.7);
        this.audio.partBreak();
        this.stamp('CORE EXPOSED', 'FINISH IT', 'crit');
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
          this.vfx.flash(this.titan.anchor('socket_weapon_l'), AEGIS_CYAN, 40, 0.35);
        } else this.audio.stageChime(8);
        return;
      case 'core_shattered':
        // After the card that did it has been staged, so its own streak lands too.
        queueMicrotask(() => this.shatterCore());
        return;
      case 'special_ready':
        this.audio.cannonReady();
        return;
      case 'clock_extended':
        this.popup(this.chest().add(new THREE.Vector3(0, 4, 0)), `+${Math.round(e.ms / 1000)} SECONDS`, 'heal');
        return;
      case 'emergency_reload':
        this.stamp('EMERGENCY RELOAD', `${this.name(e.pilot)} · -1 PLATE`, 'redline');
        this.fxd.plume(this.titan.anchor('socket_dorsal'), UP_AXIS, 9, 1, new THREE.Color(0x7f8c99), 0.4);
        this.audio.vent();
        return;
      case 'all_clear':
        this.hud.flash('rgba(255,209,102,0.5)', 500);
        this.audio.perfectBlock();
        return;
      case 'hull_changed':
        v.hull_plates = e.plates;
        if (e.delta < 0) this.popup(this.chest(), `${e.delta} PLATE`, 'hull');
        else if (e.delta > 0) {
          this.popup(this.chest(), `+${e.delta} PLATE`, 'heal');
          this.fxd.sparks.emit(this.chest(), { count: 50, speed: 8, life: 0.8, width: 0.035 });
        }
        this.titan.setDamage(damageLevel(v));
        return;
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
        if (r) {
          this.hud.title(r.name, r.text.toUpperCase(), 2200, 'gold');
        }
        return;
      }
      case 'run_ended':
        // Victory has had its brass already, with the drone shot.
        if (!e.victory) this.audio.fanfare(false);
        this.voice.say(e.victory ? 'victory' : 'defeat');
        return;
    }
  }

  // ------------------------------------------------------------------ frame loop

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
    this.voice.update();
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
    this.walkT.update(dt);
    this.walkK.update(dt);
    this.titan.update(dt, dt);
    this.kaiju.lookAt(combat ? this.chest() : null);
    this.kaiju.update(dt, dt);
    if (battle) this.wall.group.position.x = this.titan.group.position.x + 4.6;
    // Heels dragged over the paving.
    for (const [m, rig, way] of [[this.walkT, this.titan, 1], [this.walkK, this.kaiju, -1]] as const) {
      // The push that starts a lunge or a skid tears up the ground it left from.
      const off = m.moving && (m.skidding || m.hopping);
      if (off && !this.launched.has(m)) for (const leg of rig.ik?.legs ?? []) this.fxd.play('foot_dust', leg.contact.clone().setY(0.15), { scale: 1.1 });
      if (off) this.launched.add(m);
      else this.launched.delete(m);
      if (m.skidding) for (const leg of rig.ik?.legs ?? []) this.fxd.skid(leg.contact.clone().setY(0.1), new THREE.Vector3(way, 0, 0.35).normalize(), dt);
    }
    this.power.update(dt, dtReal, this.camera, combat);
    this.moves.update(dt, this.camera);
    (this.grid.material as THREE.ShaderMaterial).uniforms.uT.value += dtReal;
    this.kaijuPaint.uHoloTime.value += dtReal;
    // A display that joins after the battle goes straight to the victory shot.
    if (battle && v?.phase === 'wave_victory' && !this.collapsing) {
      if (this.director.home !== 'victory') this.hero();
      this.smoulder(dt);
    }
    this.blade.update(dt, dtReal, combat ? this.power.levels.strike : 0);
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
        const k = Math.min(1, (now - this.chargeAt) / 5000) * 0.35 + 0.35 + 0.5 * (held / Math.max(1, this.connected.filter(Boolean).length));
        // In front of the armour, on the lens side, or the hull would swallow the light.
        const chest = this.chest();
        chest.addScaledVector(this.camera.position.clone().sub(chest).normalize(), 2.4);
        keep.add(REACTOR);
        this.vfx.charge(REACTOR, chest, k, this.glow);
        if (Math.random() < dt * 12 * k) this.fxd.sparks.emit(chest, { count: 4, speed: 6, life: 0.6, width: 0.035 });
      }
      this.vfx.endCharges(keep, false);

      const dmg = this.titan.damage;
      if (dmg > 0.08 && combat) {
        if (Math.random() < dt * 5 * dmg) this.fxd.sparks.emit(this.titan.randomAnchor(), { count: 12, speed: 6, life: 0.6, width: 0.035 });
        if (Math.random() < dt * 3 * dmg) this.fxd.plume(this.titan.randomAnchor(), UP_AXIS, 1, 0.8, new THREE.Color(0x202226), 0.4);
      }
      const last = v.hull_plates <= 1 && combat;
      if (last && Math.random() < dt * 8) this.fxd.sparks.emit(this.titan.anchor('socket_dorsal'), { count: 4, speed: 5, dir: UP_AXIS, spread: 0.6, life: 1, gravity: 2, width: 0.035 });
      this.redK += ((last ? 1 : 0) - this.redK) * Math.min(1, dtReal * 3);
      if (!(v.kaiju?.phase2 && combat)) this.stormK += (0 - this.stormK) * Math.min(1, dtReal * 2);
      this.titan.setDamage(damageLevel(v));
    } else {
      this.wall.set(0, 0, false);
    }
    this.dim += (this.dimTarget - this.dim) * Math.min(1, dtReal * 7);
    this.applyMood(dt);

    this.vfx.update(dt, dt);
    this.refreshClouds();
    this.director.update(dtReal, dt, this.stagePoints());
    this.camera.updateMatrixWorld();
    this.fxd.setSpeed(this.worldScale);
    this.fxd.update(dtReal, this.camera);
    this.scenery.update(dt, this.camera, this.sceneMid, this.renderer.domElement.height, this.dim);
    // Titan fill: from the lens side, a little above its head and off to its front, wherever the
    // camera is, so the hull's own colour reads in every arena and in the bay.
    {
      const tp = this.titan.group.position, h = 10;
      const toCam = this.camera.position.clone().sub(tp).setY(0).normalize();
      const front = new THREE.Vector3(0, 0, 1).applyQuaternion(this.titan.group.quaternion);
      const from = toCam.multiplyScalar(0.75).addScaledVector(front, 0.25).normalize();
      this.titanFill.position.copy(tp).addScaledVector(from, h * 2.6).setY(h * 1.5);
      this.titanFill.target.position.copy(tp).setY(h * 0.52);
    }
    // The key rides a front quarter of the lens; the mist stands behind the fighters, square to it.
    if (battle) {
      const mid = this.titan.group.position.clone().add(this.kaiju.group.position).multiplyScalar(0.5);
      const away = mid.clone().sub(this.camera.position).setY(0).normalize();
      const side = new THREE.Vector3(-away.z, 0, away.x);
      this.key.position.copy(mid).addScaledVector(away, -30).addScaledVector(side, -16).setY(17);
      this.key.target.position.copy(mid).setY(5);
      // Kaiju fill: from the lens side, a little above its head, onto the face and chest. Bounce:
      // from the floor in front of it, up under the jaw and belly.
      const kp = this.kaiju.group.position, kh = this.kaiju.height;
      const toCam = this.camera.position.clone().sub(kp).setY(0).normalize();
      const toTitan = this.titan.group.position.clone().sub(kp).setY(0).normalize();
      const front = toCam.clone().multiplyScalar(0.6).addScaledVector(toTitan, 0.4).normalize();
      this.kaijuFill.position.copy(kp).addScaledVector(front, kh * 2.4).setY(kh * 1.25);
      this.kaijuFill.target.position.copy(kp).setY(kh * 0.62);
      this.kaijuFill.angle = 0.34;
      this.kaijuBounce.position.copy(kp).addScaledVector(front, kh * 0.9).setY(-kh * 0.9);
      this.kaijuBounce.target.position.copy(kp).setY(kh * 0.55);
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
      const cone = (out: THREE.Vector4, g: THREE.Object3D, height: number, cloud: Float32Array | null) => {
        // Radius: the silhouette's reach from its own centre line, plus a margin.
        let r = height * 0.55;
        if (cloud) for (let i = 0; i < cloud.length; i += 3) r = Math.max(r, Math.hypot(cloud[i] - g.position.x, cloud[i + 2] - g.position.z));
        out.set(g.position.x, height * 0.5, g.position.z, Math.max(r, height * 0.5) + 2);
      };
      cone(cut.a.value, this.titan.group, 10, this.clouds.titan);
      if (this.kaiju.group.visible) cone(cut.b.value, this.kaiju.group, this.kaiju.height, this.clouds.kaiju);
      else cut.b.value.w = 0;
    } else {
      cut.a.value.w = 0;
      cut.b.value.w = 0;
    }
    this.sky.position.copy(this.camera.position);
    this.vfx.setViewport(this.renderer.domElement.height, this.camera.fov);
    // Slow motion after the fight is only for the eye: the harbor keeps its full sound.
    this.audio.setTimeScale(v?.phase === 'wave_victory' ? 1 : scale, combat);

    // Graphic layer, all on the stepped 12fps clock.
    this.wall.update(dt, steps);
    this.needles.update(dt, this.camera);
    this.beam.update(dt, this.chest(), this.kaiju.corePos(), this.camera);
    this.fx.impact.dim = this.dim * 0.35;
    this.driveMood(v, battle, remaining);
    this.fx.impact.update(dtReal);
    this.fx.cctv.update(dtReal);
    this.hud.setFeed(feedOf(this.director.showing, this.arena.asset, this.grid.visible).text);

    if (v) {
      const age = now - this.timerAt;
      const left = (ms: number | null | undefined) => (ms == null ? null : Math.max(0, ms - age));
      this.hud.update(v, {
        remaining, connected: this.connected, phase: this.serverPhase, cannon: this.cannon,
        timer: this.timer.scan_ms ? { ...this.timer, scan_ms: left(this.timer.scan_ms) } : this.timer,
        crew: { ...this.crew, locked_ms: left(this.crew.locked_ms) ?? 0, go_ms: left(this.crew.go_ms) },
      });
      if (combat && v.kaiju && kaijuOn) {
        this.hud.placeParts(
          v.active_buckets.map((b) => {
            const at = this.screen(this.bucketPos(b));
            return { index: b.id, x: at.x, y: at.y, visible: at.ok };
          }),
        );
      }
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
          if (at.ok) pings.push({ pilot, name: v.pilots[pilot].name, color: STATION_HUE[v.pilots[pilot].station ?? ''] ?? '#00d4ff', x: at.x, y: at.y });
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
    }
    this.hud.setLoading(this.loads > 0 ? 'LOADING ASSETS…' : null);
    // Behind the opaque deployment splash nothing is drawn: textures upload and shaders compile in
    // slices (see `warm`) instead of all at once inside the first frame that shows the new wave.
    if (!this.deploying) {
      this.fx.composer.render();
      // On top of the graded picture, but never over a black-and-white impact frame.
      if (ink < 0 || ink > 2) this.fxd.draw(this.camera);
    }
  }
}

/** Battle damage on the Titan: scuffed below four plates, burning on the last one. */
function damageLevel(v: TvStateView): number {
  if (v.phase === 'lobby' || v.phase === 'briefing') return 0;
  return v.hull_plates <= 1 ? 1 : v.hull_plates <= 3 ? 0.5 : 0;
}

// ---------------------------------------------------------------------------------------------
// `/tv?demo=climax` — a sandbox that feeds the stage synthetic server frames, so every beat of the
// choreography can be triggered on its own (buttons, number keys, or `__demo.run(name)`).
// ---------------------------------------------------------------------------------------------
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
    this.view = this.build(0);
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
      'Perfect Block': () => this.strike(this.view.active_buckets.filter((b) => b.kind === 'danger').map(() => [2, 'danger', 99] as [number, 'danger', number])),
      'Hull Hit': () => this.strike([]),
      'Last Plate': () => this.lastPlate(),
      'Max-Upgrade Silhouette': () => this.maxed(),
      ...Object.fromEntries(this.catalog.waves.map((w, n) => [`Wave ${n + 1} Preview · ${w.name}`, () => this.wave(n)])),
      'Phase 2': () => this.phase2(),
      Draft: () => this.phase('card_draft'),
      Lobby: () => this.phase('lobby'),
      Victory: () => this.won(),
      'Training Sim': () => this.sim(),
      'Simulated Hit': () => this.drillHit(),
      ...Object.fromEntries(this.catalog.stations.stations.map((st, i) => [`Move · ${st.name}`, () => this.move(i)])),
      Defeat: () => this.phase('defeat'),
      'Back to Battle': () => this.phase('combat_turn'),
      'Fresh Wave': () => this.wave(this.view.wave),
      'Bay → Next Wave': () => this.transition(),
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
      const X = who === 'kaiju' ? tv.kaijuX() : tv.titanX();
      const H = who === 'kaiju' ? tv.heights().kaiju : 10;
      const f = who === 'kaiju' ? -1 : 1;
      const a = THREE.MathUtils.degToRad(yaw), d = H * 1.7;
      tv.inspect({ pos: [X + f * Math.cos(a) * d, H * 0.62, Math.sin(a) * d], look: [X, H * 0.52, 0], fov: 40 });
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
    const wasOpen = v.kaiju!.core_exposed;
    this.deal();
    const core = v.active_buckets.find((b) => b.kind === 'core');
    this.push([{ type: 'phase_changed', phase: 'combat_turn' }, { type: 'turn_started', turn: this.turn, wave_turn: v.wave_turn }, ...(core && !wasOpen ? [{ type: 'core_exposed', bucket: core.id }] : [])]);
    this.busy = false;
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

  private killed = false;
  private nextId = 1;
  private locked = 0;
  private bucket(kind: BucketView['kind'], part: number | null, name: string, total: number, locked: boolean): BucketView {
    const pool = kind === 'danger' ? (['shield', 'thrust', 'shield', 'strike'] as const) : (['strike', 'charge', 'strike', 'thrust'] as const);
    const cut = locked ? Math.ceil(total / 2) : total;
    const slots = (n: number, off: number) => Array.from({ length: n }, (_, i) => ({ symbol: pool[(i + off) % pool.length], filled_by: null }));
    return { id: this.nextId++, kind, part, name, cleared: false, filled: 0, total, stages: [{ locked: false, slots: slots(cut, 0) }, ...(locked ? [{ locked: true, slots: slots(total - cut, 1) }] : [])] };
  }
  /** Lay out a turn's buckets from the real wave table (six pilots). */
  private deal(dual = false, locks = false) {
    const v = this.view;
    const k = v.kaiju!;
    const w = this.catalog.waves[v.wave];
    const n = w.slots['6'];
    const alive = k.parts.filter((p) => p.active && !p.broken);
    const keep = v.active_buckets.filter((b) => b.kind !== 'danger' && !b.cleared);
    dual ||= v.wave >= 3 && k.phase2;
    const danger = (i: number) => {
      const p = alive[i];
      return this.bucket('danger', p?.index ?? null, p ? w.parts[p.index].attack : w.body_attacks[i % w.body_attacks.length], dual ? n.dual : n.danger, locks || !!w.danger_locks);
    };
    const target = keep.length ? [] : alive.length ? [this.bucket('part', alive[0].index, alive[0].name, n.part, locks || !!w.parts[alive[0].index].locked)] : [this.bucket('core', null, 'Core', n.core, false)];
    k.core_exposed = !alive.length;
    v.dual_dangers = dual;
    v.active_buckets = [danger(0), ...(dual ? [danger(1)] : []), ...keep, ...target];
  }

  private build(wave: number): TvStateView {
    const c = this.catalog;
    const w = c.waves[wave];
    const d = c.cosmetics.defaults;
    const names = ['NOVA', 'VEX', 'TANK', 'WREN', 'BOLT', 'JETT'];
    const stations = c.stations.stations;
    const prev = this.view;
    this.view = {
      phase: 'combat_turn', player_count: 6, briefing_enabled: true, mode: 'live', sim_step: 0, sim_done: false, won: false, wave, wave_index: wave + 1, total_waves: c.waves.length, wave_turn: 1, total_turns: this.turn,
      hull_plates: 5, max_plates: 5, wave_clock_max_sec: 22, dual_dangers: false, active_buckets: [],
      appearance: prev?.appearance ?? {
        name: c.cosmetics.default_name, chassis_id: params.get('chassis') ?? d.chassis_id, head_crest: d.head_crest, dorsal_mount: d.dorsal_mount,
        color_palette: { primary_tint: params.get('tint') ?? d.primary_tint, secondary_tint: params.get('tint2') ?? d.secondary_tint, glow: d.glow, finish: params.get('finish') ?? d.finish },
        station_weapons: {}, visual_attachments: [], unlocked_trophies: [], evolution_tiers: [],
      },
      kaiju: {
        wave, id: w.id, rig: w.rig, name: w.name, class: w.class, asset_id: w.asset_id, scale: w.scale, albedo_tint: w.albedo_tint, emissive_color: w.emissive_color, emissive_boost: w.emissive_boost,
        arena_id: w.arena.id, arena_asset_id: w.arena.asset_id, weather: w.arena.weather, lighting: w.arena.lighting, phase2: false, core_exposed: false, dead: false,
        parts: w.parts.map((p, i) => ({ index: i, id: p.id, name: p.name, socket: p.socket, asset_id: p.asset_id, active: p.active !== false, broken: false, salvage: !!p.salvage })),
      },
      pilots: names.map((name, i) => ({ id: i, name, station: stations[i % stations.length].id, cards_left: 11, cards_max: 11, special_charge: i % 3, special_max: 3, special_ready: false, can_reload: false, chosen: false })),
      stations: stations.map((s, i) => ({ id: s.id, name: s.name, role: s.role, claimed_by: i })),
      relics: [], relic_offers: [],
    };
    this.deal();
    return this.view;
  }

  private push(events: GameEvent[], over?: TimerView, cannon?: CannonView) {
    const climax = this.view.phase === 'turn_climax';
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
  private open(kind: 'danger' | 'part') {
    return this.view.active_buckets.find((b) => !b.cleared && (kind === 'danger' ? b.kind === 'danger' : b.kind !== 'danger'));
  }

  /** A part to break: start the wave over if every one is already off. */
  private async needPart() {
    if (this.busy || this.view.active_buckets.some((b) => b.kind === 'part' && !b.cleared)) return;
    await this.wave(this.view.wave);
    const st = () => (window as any).__tv.stats();
    for (let n = 0; n < 150 && (this.busy || this.held || st().deploying || st().loads > 0); n++) await wait(100);
  }

  /** Stage cards one by one ([pilot, where, icons]), then let the clock run out. */
  private async strike(plays: [number, 'danger' | 'part', number][], gap = 520, hold = 900) {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    this.busy = true;
    for (const [pilot, kind, n] of plays) {
      const b = this.open(kind);
      const { fills, after } = this.fill(b, n, pilot, 'card');
      this.view.pilots[pilot].cards_left = Math.max(0, this.view.pilots[pilot].cards_left - 1);
      if (b) this.push([{ type: 'card_played', pilot, card: 0, instance: pilot, target_bucket: b.id, fills }, ...after]);
      await wait(gap);
    }
    if (this.view.active_buckets.some((b) => b.kind === 'core' && b.cleared)) return this.fireCannon();
    await wait(hold);
    this.resolve();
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
    for (const b of v.active_buckets) {
      if (b.kind === 'part' && b.cleared) {
        k.parts[b.part!].broken = true;
        events.push({ type: 'part_broken', part: b.part, by: 0, salvage: false, mvp: this.mvp(b) });
      }
    }
    {
      const dangers = v.active_buckets.filter((b) => b.kind === 'danger');
      const through = dangers.filter((b) => !b.cleared);
      for (const b of dangers) events.push(b.cleared ? { type: 'danger_blocked', bucket: b.id, part: b.part, name: b.name, mvp: this.mvp(b) } : isSim(v) ? { type: 'simulated_hit', bucket: b.id, part: b.part, name: b.name } : { type: 'enemy_attack', bucket: b.id, part: b.part, name: b.name, plates: 1 });
      if (!through.length) events.push({ type: 'perfect_block', dangers: dangers.length });
      else if (!isSim(v)) {
        v.hull_plates = Math.max(1, v.hull_plates - through.length);
        events.push({ type: 'hull_changed', plates: v.hull_plates, delta: -through.length });
        if (v.hull_plates === 1) events.push({ type: 'last_plate' });
      }
    }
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
      for (this.ready = 1; this.ready <= 6; this.ready++) {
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
    for (let i = 1; i <= 6; i++) {
      this.push([], clock(cannon_failsafe_ms - 2200 - i * 220), { pilots: v.pilots.map((_, n) => n < i), firing: i === 6 });
      await wait(220);
    }
    await wait(cannon_hold_ms);
    this.killed = true;
    v.kaiju!.dead = true;
    v.phase = 'turn_climax';
    this.push([{ type: 'turn_resolving', turn: this.turn, all_clear: true }, { type: 'phase_changed', phase: 'turn_climax' }, { type: 'chest_cannon_fired' }, { type: 'core_destroyed', by: 0 }]);
  }

  private lastPlate() {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    this.view.hull_plates = 2;
    this.push([{ type: 'hull_changed', plates: 2, delta: -1 }]);
    return this.strike([]);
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
      location.replace(`/tv?room=${made.code}${LOW ? '&q=low' : ''}`);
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
