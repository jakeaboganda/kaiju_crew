import './tv.css';
import * as THREE from 'three';
import { ScultaAssetLoader } from '../assets/ScultaAssetLoader';
import { Conn } from '../shared/net';
import { fetchCatalog, type Catalog, type ClientMsg, type GameEvent, type KaijuView, type TimerView, type TvStateView, type UpdateFrame } from '../shared/protocol';
import { AudioSynth } from './audio';
import { CameraDirector, TimeController } from './director';
import { AEGIS_CYAN, AEGIS_GOLD, AMBER, DANGER, HexWall, Needles, Smear, StagedFx, SteppedClock, type NeedleStyle, type StagedKind } from './graphic';
import { Hud } from './hud';
import { makePaint } from './paint';
import { buildComposer } from './post';
import { ArenaRig, BEAT, KaijuRig, TitanRig, type StrikeKind } from './rig';
import { Vfx } from './vfx';

const params = new URLSearchParams(location.search);
const LOW = params.get('q') === 'low';
/** `/tv?demo=climax`: offline sandbox that drives the stage with synthetic events. */
const DEMO = params.get('demo');
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Slow-motion capture (scripts/demo.mjs): log synth calls on the page clock instead of playing them;
 *  the soundtrack is rendered afterwards by `__renderAudio`. */
function makeAudio(): AudioSynth {
  const log = (window as any).__audioLog as unknown[][] | undefined;
  if (!log) return new AudioSynth();
  let muted = false;
  let lastScale = -1e9;
  return new Proxy({}, {
    get(_, k) {
      if (k === 'muted') return muted;
      if (k === 'running') return true;
      return (...args: unknown[]) => {
        const now = performance.now();
        if (k === 'unlock') return Promise.resolve();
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
  /** Phase 2 sky. */
  top2?: number;
  horizon2?: number;
}
const HANGAR = 'arenas/shatterdome_hangar';
const MOODS: Record<string, Mood> = {
  shatterdome_hangar: { top: 0x0d121b, horizon: 0x1a2434, fog: 0x121a27, fogDensity: 0.006, sun: 0xffe2bd, sunI: 2.6, ambient: 0.42, titanRim: 0xffc078, kaijuRim: 0x2ef2e2, shadow: 0x141d2c, dust: 0x4a5261, weather: 'none' },
  coastal_harbor: { top: 0x0d1824, horizon: 0x1f3647, fog: 0x15283a, fogDensity: 0.0105, sun: 0xbcd3ee, sunI: 2.1, ambient: 0.5, titanRim: 0xff9b42, kaijuRim: 0x2ef2e2, shadow: 0x12202f, dust: 0x5b7184, weather: 'rain' },
  neon_downtown: { top: 0x0f1726, horizon: 0x1d2b42, fog: 0x151f33, fogDensity: 0.0112, sun: 0xb4c6ea, sunI: 1.9, ambient: 0.48, titanRim: 0x38bdf8, kaijuRim: 0xff7a18, shadow: 0x131b2d, dust: 0x4c5a74, weather: 'storm' },
  volcanic_caldera: { top: 0x180e11, horizon: 0x341418, fog: 0x231013, fogDensity: 0.0118, sun: 0xe8c4b0, sunI: 2.0, ambient: 0.46, titanRim: 0x5ce1e6, kaijuRim: 0xff3b2f, shadow: 0x1e1114, dust: 0x4a3336, weather: 'embers', top2: 0x1a0b0e, horizon2: 0x3e1217 },
};
const CRIMSON = new THREE.Color(0xff2a1a);
const BAY_PHASES = new Set(['lobby', 'card_draft', 'relic_vote', 'hangar', 'victory']);
const TITAN_BATTLE = new THREE.Vector3(-6.5, 0, 0);
/** Real seconds from the start of a strike to contact (the snap runs at 1.4x). */
const CONTACT_MS = (BEAT.coil + BEAT.snap / 1.4) * 1000;

type Group = { kind: 'card' | 'climax' | 'sync' | 'misc'; events: GameEvent[] };

function groupEvents(events: GameEvent[]): Group[] {
  const out: Group[] = [];
  let cur: Group | null = null;
  for (const e of events) {
    const starts: Group['kind'] | null =
      e.type === 'card_played' ? 'card' : e.type === 'turn_resolving' ? 'climax' : e.type === 'sync_triggered' ? 'sync' : e.type === 'turn_started' || e.type === 'wave_started' ? 'misc' : null;
    if (starts || !cur) {
      cur = { kind: starts ?? 'misc', events: [] };
      out.push(cur);
    }
    cur.events.push(e);
  }
  return out;
}

/** A card frozen in the air during bullet-time; its consequences play out at the climax. */
interface StagedCard {
  pilot: number | null;
  vfx: string;
  fx: number[];
  dmg: GameEvent[];
  breaks: GameEvent[];
  topples: GameEvent[];
  /** Cinematic events (Phase 2 roar, regrowth) that must not cut the camera mid-turn. */
  later: GameEvent[];
}
/** One coalesced strike of the attack chain: everything aimed at one part (or the Core). */
interface Hit {
  key: number | 'core';
  amount: number;
  toppled: boolean;
  cards: Set<StagedCard>;
  breaks: GameEvent[];
  topples: GameEvent[];
  sync: boolean;
}
/** Events that end the fight mid-turn: staged cards must be unleashed before they are shown. */
const ENDERS = new Set(['wave_cleared', 'run_ended']);

interface Link {
  send(msg: ClientMsg): void;
}

class Stage {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(36, 16 / 9, 0.3, 600);
  private fx: ReturnType<typeof buildComposer>;
  private time = new TimeController();
  private director = new CameraDirector(this.camera);
  private audio = makeAudio();
  private vfx: Vfx;
  private hud: Hud;
  private loader: ScultaAssetLoader;
  private titan: TitanRig;
  private kaiju: KaijuRig;
  private arena: ArenaRig;
  private conn!: Link;

  // Graphic layer: hard-edged overlays on a stepped 12fps clock.
  private clock12 = new SteppedClock(12);
  private wall = new HexWall();
  private needles = new Needles(LOW ? 1200 : 3200);
  private staged = new StagedFx();
  private smear = new Smear();
  private titanPaint = makePaint(MOODS.shatterdome_hangar.titanRim, MOODS.shatterdome_hangar.shadow);
  private kaijuPaint = makePaint(MOODS.coastal_harbor.kaijuRim, MOODS.coastal_harbor.shadow);

  private sky: THREE.Mesh;
  private skyU = { uTop: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uFlash: { value: 0 } };
  private sun = new THREE.DirectionalLight(0xffffff, 2);
  private rim = new THREE.DirectionalLight(0xffffff, 1.4);
  private hemi = new THREE.HemisphereLight(0xffffff, 0x10131a, 0.5);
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
  /** The ClimaxQueue: cards (and a Sync Finisher) staged this turn. */
  private cards: StagedCard[] = [];
  private syncStaged: { e: GameEvent; card: StagedCard } | null = null;
  /** First (pristine) view of each wave's Kaiju, used to build its rig when the wave is staged. */
  private waveViews = new Map<number, KaijuView>();
  private waveLoads = new Map<string, Promise<unknown>>();
  private serverPhase = 'lobby';
  private loads = 0;
  private lastTick = -1;
  private last = performance.now();
  private fps = 60;
  private glow = new THREE.Color(0x35b8ff);
  private stats = { frames: 0, cards: 0, hitstops: 0, partBreaks: 0, climaxes: 0, perfectBlocks: 0, syncs: 0, popups: 0, attachments: 0, wavesBuilt: 0, impacts: 0, stamps: 0, acks: 0 };
  private errors: string[] = [];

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
    this.scene.add(this.sun, this.sun.target, this.rim, this.hemi);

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
    this.fx.impact.halftone = 0.55;

    this.loader = new ScultaAssetLoader(catalog.manifest);
    this.loader.maxAnisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.vfx = new Vfx(this.scene);
    this.titan = new TitanRig(this.loader, catalog);
    this.titan.setPaint(this.titanPaint);
    this.titan.onBoltOn = (pos) => {
      this.stats.attachments++;
      this.vfx.burst(pos, 0xffd98a, 36, 7, { life: 0.8 });
      this.smear.ring(pos, 0xffd98a, 3.2);
      this.audio.bolt();
    };
    this.titan.onFootfall = (pos, power) => {
      this.vfx.dust(pos, this.mood.dust, Math.round(10 + 10 * power), 5 + 3 * power);
      this.director.shake(0.1 * power);
    };
    this.kaiju = new KaijuRig(this.loader, this.scene);
    this.kaiju.setPaint(this.kaijuPaint);
    this.kaiju.group.rotation.y = -Math.PI / 2;
    this.kaiju.group.position.set(10, 0, 0);
    this.kaiju.group.visible = false;
    this.kaiju.onDebrisBounce = (pos, speed) => {
      this.vfx.dust(pos, this.mood.dust, 16, 4 + speed * 0.4);
      this.vfx.burst(pos, 0xffb060, 10, 5, { life: 0.5, size: 0.14 });
      this.director.shake(Math.min(0.3, speed * 0.03));
      this.audio.impact(Math.min(0.6, speed * 0.05));
    };
    this.arena = new ArenaRig(this.loader);
    // The Aegis wall stands between the fighters, curved around the Titan's front.
    this.wall.group.position.set(TITAN_BATTLE.x + 4.4, 0, 0);
    this.scene.add(this.arena.group, this.titan.group, this.kaiju.group, this.wall.group, this.needles.object, this.staged.group, this.smear.object);

    this.hud = new Hud(root, catalog, room, {
      start: () => this.conn.send({ type: 'start_run' }),
      pause: () => this.conn.send({ type: this.timer.paused ? 'resume_timer' : 'pause_timer' }),
      mute: () => this.toggleMute(),
      skip: () => this.conn.send({ type: 'force_advance' }),
    });
    this.hud.setJoinUrl(joinUrl);
    this.hud.setSoundHint(true);

    const unlock = () => this.audio.unlock().then(() => this.hud.setSoundHint(!this.audio.running));
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', (ev) => {
      unlock();
      if (ev.key === 'm') this.toggleMute();
      else if (ev.key === 'p') this.conn.send({ type: this.timer.paused ? 'resume_timer' : 'pause_timer' });
      else if (ev.key === 'Enter') this.conn.send({ type: 'start_run' });
      else if (ev.key === 'n') this.conn.send({ type: 'force_advance' });
    });
    window.addEventListener('resize', () => this.resize());
    this.resize();
    void this.syncStage();

    (window as any).__tv = {
      inspect: (v: { pos: number[]; look: number[]; fov?: number } | null) => { this.director.inspect = v; },
      kaijuX: () => this.kaiju.group.position.x,
      partPos: (i: number) => this.kaiju.partPos(i).toArray(),
      gl: () => ({ ...this.renderer.info.memory, programs: this.renderer.info.programs?.length ?? 0 }),
      view: () => this.view,
      stats: () => ({
        ...this.stats, fps: Math.round(this.fps), timeScale: this.time.scale, queue: this.queue.length, busy: this.pumping, staged: this.cards.length, ready: this.titan.ready,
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
        onError: (m) => this.hud.feed(`⚠ ${m}`, 'enemy'),
      });
    }
    this.renderer.setAnimationLoop(() => this.frame());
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
    this.hud.setMuted(this.audio.muted);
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
    this.mood = MOODS[id] ?? MOODS.coastal_harbor;
    this.needles.setStyle(this.mood.weather);
    this.kaijuPaint.uRimColor.value.set(this.mood.kaijuRim);
    if (id !== 'shatterdome_hangar') this.kaiju.setGlow(this.mood.kaijuRim);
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
    // The Sync Finisher darkens the arena's ambient light by 55%.
    const amb = 1 - 0.55 * this.dim;
    this.sun.intensity = m.sunI * (1 + bolt * 0.5) * amb;
    this.rim.intensity = 1.3 * amb;
    this.hemi.intensity = m.ambient * (1 + bolt * 0.4) * amb;
    // Redline ignites a crimson rim on the Titan.
    this.titanPaint.uRimColor.value.set(m.titanRim).lerp(CRIMSON, this.redK);
    this.titanPaint.uRimStrength.value = 1 + Math.min(1, this.redK) * 0.15;
  }

  /** Bring the arena, layout, camera home and lighting in line with the display phase. */
  private syncStage(): Promise<void> {
    const v = this.view;
    const bay = !v || BAY_PHASES.has(v.phase) || !v.kaiju;
    const k = v?.kaiju;
    const arena = bay || !k ? HANGAR : k.arena_asset_id;
    const mood = bay || !k ? 'shatterdome_hangar' : k.arena_id;
    const key = `${bay ? 'bay' : 'battle'}|${arena}`;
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
    if (bay) {
      this.titan.group.position.set(0, 0, 0);
      this.titan.group.rotation.y = 0;
      this.sun.position.set(3, 30, 9);
      this.titan.aimAt(null);
      this.titan.setCoil(0);
      this.clearStaged();
    } else {
      this.titan.group.position.copy(TITAN_BATTLE);
      this.titan.group.rotation.y = Math.PI / 2;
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
    this.timer = f.timer;
    this.timerAt = performance.now();
    if (!this.view) {
      this.view = structuredClone(f.view);
      this.applyPhase();
    }
    this.prepare(f.view);
    for (const g of groupEvents(f.events)) this.queue.push({ group: g });
    this.queue.push({ apply: f });
    if (!this.pumping) void this.pump();
  }

  /** Start downloading whatever the newest view needs, ahead of the choreography catching up. */
  private prepare(v: TvStateView) {
    const k = v.kaiju;
    if (!k || v.phase === 'lobby') return;
    if (!this.waveViews.has(k.wave)) {
      this.waveViews.set(k.wave, structuredClone(k));
      this.loader.preload([k.asset_id, ...k.parts.map((p) => p.asset_id), k.arena_asset_id]);
    }
  }

  /** Build a wave's Kaiju rig (idempotent per Kaiju). */
  private ensureWave(k: KaijuView): Promise<unknown> {
    let p = this.waveLoads.get(k.id);
    if (!p) {
      p = this.track(
        this.kaiju.build(k).then(() => {
          this.stats.wavesBuilt++;
          this.kaiju.group.position.x = 1.6 + this.kaiju.reach;
          this.kaiju.setGlow((MOODS[k.arena_id] ?? MOODS.coastal_harbor).kaijuRim);
          // Warm the cache for the next wave so its reveal is quick.
          const next = this.catalog.kaijus.waves[k.wave + 1];
          if (next) this.loader.preload([next.asset_id, ...next.parts.map((x: any) => x.asset_id)]);
        }),
      );
      this.waveLoads.set(k.id, p);
    }
    return p;
  }

  private async pump() {
    this.pumping = true;
    while (this.queue.length) {
      const item = this.queue.shift()!;
      try {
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
    const combat = v.phase === 'combat_turn' || v.phase === 'turn_climax' || v.phase === 'defeat';
    if (combat && v.kaiju && v.kaiju.id !== this.kaiju.id && !this.waveLoads.has(v.kaiju.id)) void this.ensureWave(v.kaiju);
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
    this.time.setBase(v.phase === 'combat_turn' ? cin.base_time_scale : v.phase === 'defeat' ? 0.3 : 1);
    // Bay: the Titan stands in the left two thirds, the docked UI takes the right third.
    this.director.lookShift = v.phase === 'victory' ? 2 : 5.2;
    if (v.phase !== 'combat_turn' && v.phase !== 'turn_climax') this.hud.setStaged(0);
    void this.syncStage();
  }

  // ------------------------------------------------------------------ helpers

  private name(pilot: number | null | undefined): string {
    return (pilot != null && this.view?.pilots[pilot]?.name) || 'CREW';
  }
  private cardName(idx: number): string {
    return this.catalog.cards.cards[idx]?.name ?? 'card';
  }
  private part(index: number) {
    return this.view?.kaiju?.parts.find((p) => p.index === index);
  }
  private keyOf(part: number | null | undefined): number | 'core' {
    return part == null || part === this.view?.core_target_id ? 'core' : part;
  }
  private posOf(key: number | 'core'): THREE.Vector3 {
    return key === 'core' ? this.kaiju.corePos() : this.kaiju.partPos(key);
  }
  private chest() {
    return this.titan.anchor('socket_chest');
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
  private stamp(text: string, sub: string, kind: 'impact' | 'crit' | 'parry' | 'redline' | 'sync') {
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

  /** Camera-facing blade arc through `at`, for the snap's smear ribbon. */
  private arc(at: THREE.Vector3, radius: number): THREE.Vector3[] {
    const e = this.camera.matrixWorld.elements;
    const right = new THREE.Vector3(e[0], e[1], e[2]);
    const up = new THREE.Vector3(e[4], e[5], e[6]);
    const a0 = 2.3 + Math.random() * 0.5;
    const centre = at.clone().addScaledVector(right, -radius * 0.55).addScaledVector(up, -radius * 0.2);
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 16; i++) {
      const a = a0 - (i / 16) * 2.5;
      pts.push(centre.clone().addScaledVector(right, Math.cos(a) * radius).addScaledVector(up, Math.sin(a) * radius));
    }
    return pts;
  }

  private stageFx(card: StagedCard, kind: StagedKind, from: THREE.Vector3, to: THREE.Vector3, color: THREE.ColorRepresentation) {
    // Keep the air readable (and inside the ribbon pool) when six pilots unload at once.
    if (this.staged.count() >= 18 || this.staged.count(kind) >= (kind === 'missiles' ? 2 : 5)) return;
    card.fx.push(this.staged.add(kind, from, to, color));
  }

  private clearStaged() {
    this.staged.clear();
    this.cards = [];
    this.syncStaged = null;
    this.hud.setStaged(0);
  }

  // ------------------------------------------------------------------ choreography

  private async play(g: Group) {
    if (g.kind === 'card') return this.playCard(g.events);
    if (g.kind === 'climax') return this.playClimax(g.events);
    if (g.kind === 'sync') return this.playSync(g.events);
    for (const e of g.events) {
      if (e.type === 'wave_started') {
        // Hold the reveal until the wave's Kaiju is built.
        const k = this.waveViews.get(e.wave);
        if (k) await this.ensureWave(k);
      }
      const hold = this.handle(e, null);
      if (e.type === 'wave_started') await this.syncStage();
      if (hold) await wait(hold);
    }
  }

  /**
   * Bullet-time: a card never cuts the camera or plays its hit. It is staged — a hard-edged graphic
   * frozen mid-air — and pushed onto the ClimaxQueue. The HUD numbers follow the rules immediately.
   */
  private async playCard(events: GameEvent[]) {
    const cp = events[0];
    this.stats.cards++;
    this.hud.feed(`<b>${this.name(cp.pilot)}</b> ▸ <i>${this.cardName(cp.card)}</i>${cp.redline ? ' <b style="color:#ff6a4a">REDLINE</b>' : ''}`);
    const card: StagedCard = { pilot: cp.pilot ?? null, vfx: cp.cue?.vfx ?? 'shockwave', fx: [], dmg: [], breaks: [], topples: [], later: [] };
    const end = events.findIndex((e) => ENDERS.has(e.type));
    const body = end < 0 ? events.slice(1) : events.slice(1, end);
    for (const e of body) this.handle(e, card);

    const key = this.keyOf(cp.target_part);
    const targeted = cp.target_part != null || card.dmg.length > 0;
    const target = this.posOf(card.dmg.length ? this.keyOf(card.dmg[0].part) : key);
    const from = this.stationSocket(cp.pilot);
    switch (card.vfx) {
      case 'slash_arc':
        this.stageFx(card, 'crescent', from, target, AMBER);
        break;
      case 'missile_salvo':
        this.stageFx(card, 'missiles', from, target, AMBER);
        break;
      case 'railgun_beam':
        this.stageFx(card, 'rail', from, target, this.glow);
        break;
      case 'shield_dome':
        this.wall.ripple(this.kaiju.corePos());
        break;
      case 'cryo_vent':
        this.vfx.puff(this.titan.anchor('socket_dorsal'), 0xcfe8ff, 8, 2.4, 3.5);
        break;
      case 'emp_ring':
        this.stageFx(card, 'ring', from, target, 0x7fd6ff);
        break;
      case 'tether_flick':
        this.stageFx(card, 'tether', from, cp.target_pilot != null ? this.stationSocket(cp.target_pilot) : this.chest(), this.glow);
        break;
      case 'sync_beam':
        this.stageFx(card, 'tether', from, this.chest(), this.glow);
        break;
      default:
        if (targeted) this.stageFx(card, 'ring', from, target, this.glow);
    }
    this.cards.push(card);
    const attacks = this.cards.filter((c) => c.dmg.length).length;
    this.titan.setCoil(attacks / 3);
    if (targeted) this.titan.aimAt(target);
    this.hud.setStaged(this.cards.length + (this.syncStaged ? 1 : 0));
    // Micro FOV punch + a muffled chime: the only camera reaction a card gets.
    this.director.kick(-1, 60);
    this.audio.stageChime(this.cards.length);
    await wait(70);

    if (end >= 0) {
      // The killing blow landed mid-turn: there is no server climax, so unleash right here.
      await this.unleash(null);
      for (const e of events.slice(end)) {
        const hold = this.handle(e, null);
        if (hold) await wait(hold);
      }
    }
  }

  /** A Sync Finisher fired during the turn: it charges now and is the climax's last beat. */
  private async playSync(events: GameEvent[]) {
    const e0 = events[0];
    this.stats.syncs++;
    const card: StagedCard = { pilot: null, vfx: 'sync_beam', fx: [], dmg: [], breaks: [], topples: [], later: [] };
    const end = events.findIndex((e) => ENDERS.has(e.type));
    for (const e of end < 0 ? events.slice(1) : events.slice(1, end)) this.handle(e, card);
    if (this.view) {
      this.view.sync = 0;
      this.view.sync_ready = false;
    }
    const chest = this.chest();
    for (const p of this.view?.pilots ?? []) if (p.station) this.stageFx(card, 'tether', this.stationSocket(p.id), chest, this.glow);
    this.syncStaged = { e: e0, card };
    this.hud.setStaged(this.cards.length + 1);
    this.hud.feed(`<b>SYNC FINISHER</b> locked — ${e0.damage} to the Core${e0.jams_cleansed ? `, ${e0.jams_cleansed} jams cleansed` : ''}`, 'sync');
    this.audio.syncReady();
    this.director.kick(-1.5, 90);
    await wait(120);
    if (end >= 0 || this.view?.phase !== 'combat_turn') {
      await this.unleash(null);
      for (const e of end < 0 ? [] : events.slice(end)) {
        const hold = this.handle(e, null);
        if (hold) await wait(hold);
      }
    }
  }

  private async playClimax(events: GameEvent[]) {
    await this.unleash(events);
  }

  /**
   * The climax: time snaps to 1.0x, the low-pass rips open and the ClimaxQueue plays as a few
   * coalesced beats — setup snap, attack chain, part breaks, the Kaiju's counter-strike, Sync Finisher.
   * `resolving` is the server's end-of-turn event group (null for a mid-turn kill).
   */
  private async unleash(resolving: GameEvent[] | null) {
    const cin = this.catalog.balance.cinematics;
    const cards = this.cards;
    const sync = this.syncStaged;
    this.cards = [];
    this.syncStaged = null;
    const attacks = (resolving ?? []).filter((e) => e.type === 'enemy_attack');
    const perfect = (resolving ?? []).find((e) => e.type === 'perfect_block');
    const rest = (resolving ?? []).filter((e) => e.type !== 'enemy_attack' && e.type !== 'perfect_block' && e.type !== 'turn_resolving');

    // Coalesce staged damage into one strike per part.
    const hits: Hit[] = [];
    const hitFor = (key: number | 'core') => {
      let h = hits.find((x) => x.key === key);
      if (!h) hits.push((h = { key, amount: 0, toppled: false, cards: new Set(), breaks: [], topples: [], sync: false }));
      return h;
    };
    for (const c of cards) {
      for (const d of c.dmg) {
        const h = hitFor(this.keyOf(d.part));
        h.amount += d.amount;
        h.toppled ||= !!d.toppled;
        h.cards.add(c);
      }
      for (const b of c.breaks) hitFor(b.part).breaks.push(b);
      for (const t of c.topples) hitFor(t.part).topples.push(t);
    }
    // At most four strikes: the overflow lands together with the last one.
    while (hits.length > 4) {
      const extra = hits.pop()!;
      const into = hits[hits.length - 1];
      (into as any).also = [...((into as any).also ?? []), extra];
    }
    const setup = cards.filter((c) => !c.dmg.length && c.fx.length);
    const anything = cards.length > 0 || sync || attacks.length > 0;

    const nominal = (anything ? 380 : 0) + hits.reduce((n, h) => n + 450 + (h.breaks.length ? 1100 : 0), 0) + (attacks.length ? 1200 : 0) + (sync ? 2400 : 0);
    const budget = resolving ? Math.min(6600, Math.max(3300, (this.timer.climax?.budget_ms ?? 6600) - 200)) : 6000;
    const k = nominal > budget ? budget / nominal : 1;

    this.stats.climaxes++;
    this.time.setBase(1);
    this.time.snap();
    this.audio.unleash();
    this.hud.setStaged(0);
    this.titan.setCoil(0);
    this.kaiju.setWindup(1);

    if (anything) {
      // Setup snap: tethers fire into the Titan, lock-ons clamp shut, Redline flares.
      for (const c of setup) for (const id of c.fx) this.staged.fire(id, 0.3);
      if (this.view?.in_redline) this.redK = 1.6;
      if (setup.length) this.smear.ring(this.chest(), this.glow, 3.4);
      await wait(380 * k);
    }

    for (const h of hits) await this.strikeBeat(h, k, cin.heavy_hit_damage);

    // Cinematics that were triggered mid-turn (Phase 2) play once the strikes have landed.
    for (const e of [...cards, ...(sync ? [sync.card] : [])].flatMap((c) => c.later)) {
      const hold = this.handle(e, null);
      if (hold) await wait(Math.min(hold, 1500));
    }
    if (attacks.length) await this.counterBeat(attacks, perfect, k);
    for (const e of rest) {
      const hold = this.handle(e, null);
      if (hold) await wait(Math.min(hold, 1500));
    }
    // Phase 2 may regrow a part inside the same climax: only fire the finisher at a living Kaiju.
    if (sync) await this.syncBeat(sync, k);

    this.vfx.endCharges(new Set(), false);
    this.titan.aimAt(null);
    this.titan.setBrace(false);
    this.staged.clear();
    if (resolving && resolving[0]?.type === 'turn_resolving') {
      this.stats.acks++;
      this.conn.send({ type: 'climax_complete', turn: resolving[0].turn });
    }
  }

  /** One strike of the attack chain: coil → snap → hitstop at contact → heavy recovery. */
  private async strikeBeat(h: Hit, k: number, heavy: number) {
    const also: Hit[] = (h as any).also ?? [];
    const all = [h, ...also];
    const pos = this.posOf(h.key);
    const cards = all.flatMap((x) => [...x.cards]);
    const breaking = all.some((x) => x.breaks.length > 0);
    const kind: StrikeKind = cards.some((c) => c.vfx === 'slash_arc' || c.vfx === 'shockwave') ? 'slash' : cards.some((c) => c.vfx === 'missile_salvo' || c.vfx === 'railgun_beam') ? 'fire' : 'cast';
    const amount = all.reduce((n, x) => n + x.amount, 0);
    const power = Math.min(1, amount / (heavy * 1.5));
    const travel = pos.clone().sub(this.titan.group.position).setY(0).normalize();

    // Whip-pan to a tight low-angle shot on the audience side of the line.
    this.director.cut(breaking ? 'part_break' : 'action', (450 * k + (breaking ? 1100 * k : 0)) / 1000 + 0.2, pos, breaking ? 17 : 15);
    this.titan.aimAt(pos);
    this.titan.strike(kind);
    for (const c of cards) {
      for (const id of c.fx) this.staged.fire(id, CONTACT_MS / 1000);
      c.fx = [];
    }
    if (kind === 'slash') this.audio.slash();
    else if (cards.some((c) => c.vfx === 'railgun_beam')) this.audio.railgun();
    else if (kind === 'fire') this.audio.missiles();
    else this.audio.emp();
    await wait(BEAT.coil * 1000);
    // Explosive snap: the stepped smear ribbon is the blade's whole arc in one drawing.
    if (kind === 'slash') this.smear.spawn(this.arc(pos, 4.6), AMBER, 1.7);
    await wait((BEAT.snap / 1.4) * 1000);

    // Contact: both fighters freeze while the impact frames, sparks and shake fire.
    const stop = breaking ? 140 : Math.round(85 + 50 * power);
    this.time.hitstop(stop);
    this.stats.hitstops++;
    this.impactFrame(pos, breaking ? AMBER : this.glow, 0.75 + 0.5 * power, travel);
    this.director.shake(0.3 + 0.5 * power, travel);
    this.audio.impact(0.45 + 0.55 * power);
    for (const x of all) {
      if (x.amount > 0) this.hitVisual(x.key, x.amount, x.toppled || x.amount >= heavy, 'card');
      for (const t of x.topples) this.toppleVisual(t);
    }
    if (amount >= heavy * 1.5 && !breaking) this.stamp('CRITICAL STRIKE!', `${amount} DAMAGE`, 'crit');
    if (breaking) {
      // Part break: the mesh tears off its socket and tumbles free.
      await wait(stop);
      for (const x of all) for (const b of x.breaks) this.breakVisual(b);
      await wait(Math.max(300, 1100 * k));
    }
    await wait(Math.max(120, stop + 450 * k - CONTACT_MS));
  }

  /** The Kaiju's surviving parts slam into the Aegis wall (or the hull) in one wide beat. */
  private async counterBeat(attacks: GameEvent[], perfect: GameEvent | undefined, k: number) {
    this.director.cut('ots_wide', (1200 * k) / 1000 + 0.3, undefined, 9);
    this.titan.aimAt(null);
    this.titan.setBrace(attacks.some((a) => a.blocked > 0));
    this.kaiju.playStrike();
    this.audio.roar(0.5);
    await wait(CONTACT_MS);
    const gap = Math.min(90, 420 / attacks.length);
    attacks.forEach((e, i) => setTimeout(() => this.enemyHit(e, !!perfect), i * gap));
    await wait(attacks.length * gap + 40);
    if (perfect) {
      this.stats.perfectBlocks++;
      const c = this.wall.group.position.clone().setY(5.5);
      this.wall.impact(c, true, 1.1);
      this.smear.ring(c, AEGIS_GOLD, 9, new THREE.Vector3(1, 0, 0));
      this.smear.spikes(c, AEGIS_GOLD, 5, 16);
      this.audio.gong();
      this.time.hitstop(120);
      this.stats.hitstops++;
      this.director.shake(0.45, new THREE.Vector3(-1, 0, 0));
      this.stamp('PERFECT PARRY!', '+1 ENERGY · +SYNC', 'parry');
      this.hud.feed(`<b>PERFECT BLOCK</b> — ${perfect.shield_before} shield vs ${perfect.incoming} incoming · +1 Energy, +Sync`, 'gold');
    }
    await wait(Math.max(250, 1200 * k - CONTACT_MS - attacks.length * gap));
    this.titan.setBrace(false);
  }

  private enemyHit(e: GameEvent, gold: boolean) {
    const cin = this.catalog.balance.cinematics;
    const part = this.part(e.part);
    const from = this.kaiju.partPos(e.part);
    const chest = this.chest();
    // Where the blow crosses the wall's plane.
    const wx = this.wall.group.position.x;
    const t = THREE.MathUtils.clamp((wx - from.x) / (chest.x - from.x || 1e-3), 0, 1);
    const onWall = from.clone().lerp(chest, t);
    this.hud.feed(`<b>${part?.name ?? 'KAIJU'}</b> ⚔ ${e.damage}${e.pierce ? ' PIERCE' : ''}${e.evaded ? ' (evaded)' : ''}`, 'enemy');
    this.smear.spawn([from, from.clone().lerp(onWall, 0.5).add(new THREE.Vector3(0, 0.8, 0)), e.hull_damage > 0 ? chest : onWall], DANGER, e.damage >= cin.heavy_hit_damage ? 1.5 : 1.0);
    if (e.blocked > 0) {
      this.wall.impact(onWall, gold, 0.5 + Math.min(1, e.blocked / cin.heavy_hit_damage));
      this.smear.ring(onWall, gold ? AEGIS_GOLD : AEGIS_CYAN, 3 + Math.min(3, e.blocked * 0.2), new THREE.Vector3(1, 0, 0));
      this.vfx.burst(onWall, gold ? AEGIS_GOLD : AEGIS_CYAN, 22, 9, { life: 0.5, dir: new THREE.Vector3(1, 0.3, 0), spread: 0.7 });
      this.popup(onWall, `BLOCK ${e.blocked}`, 'shield');
      if (e.hull_damage <= 0 && !gold) this.audio.shield();
    }
    if (e.hull_damage > 0) {
      const power = Math.min(1, e.hull_damage / cin.heavy_hit_damage);
      this.titan.recoil(0.5 + 0.5 * power);
      // Debris shards thrown back off the hull.
      this.vfx.burst(chest, 0x2a2f38, 26, 11, { life: 1.1, size: 0.3, dir: new THREE.Vector3(-1, 0.5, 0), spread: 0.6, gravity: 16 });
      this.vfx.burst(chest, 0xff8a3a, 40, 12, { life: 0.7, dir: new THREE.Vector3(-1, 0.4, 0), spread: 0.7 });
      this.vfx.puff(chest, 0x2a2420, 5, 3);
      this.vfx.flash(chest, DANGER, 40, 0.3);
      this.smear.spikes(chest, DANGER, 3.5 + 2 * power, 12);
      this.impactFrame(chest, DANGER, 0.6 + 0.5 * power, new THREE.Vector3(-1, 0, 0));
      this.hud.flash('rgba(255,30,10,0.4)', 420);
      this.director.shake(0.45 + power * 0.45, new THREE.Vector3(-1, 0, 0));
      this.audio.hullHit(power);
      this.time.hitstop(85 + 50 * power);
      this.stats.hitstops++;
    } else {
      this.director.shake(0.16, new THREE.Vector3(-1, 0, 0));
    }
    if (e.evaded) this.popup(chest.clone().add(new THREE.Vector3(0, 3, 0)), 'EVADED ½', 'status');
  }

  /** Sync Finisher: the arena darkens, the Titan charges low-angle, then a razor-edged beam. */
  private async syncBeat(sync: { e: GameEvent; card: StagedCard }, k: number) {
    const { e, card } = sync;
    this.dimTarget = 1;
    this.director.cut('titan_low', 0.85 * k + 0.15, undefined, 12);
    this.titan.strike('cast');
    this.audio.syncBeam();
    for (const id of card.fx) this.staged.fire(id, 0.45);
    this.stamp('SYNC FINISHER!', e.cascade ? 'CASCADE ×1.5' : 'ALL STATIONS', 'sync');
    await wait(800 * k);
    this.director.cut('ots_wide', 1.6 * k + 0.3, undefined, 11);
    const chest = this.chest();
    const core = this.kaiju.corePos();
    const travel = core.clone().sub(chest).normalize();
    // The beam is redrawn on every 12fps step: a dark-outlined colour body with a pale razor core.
    for (let i = 0; i < 8; i++) {
      setTimeout(() => {
        this.smear.spawn([chest, core.clone().addScaledVector(travel, 6)], this.glow, 2.6 - i * 0.22);
        this.smear.spawn([chest, core.clone().addScaledVector(travel, 6)], 0xe6f4ff, 0.7 - i * 0.05);
      }, i * 83);
    }
    await wait(120);
    this.time.hitstop(135);
    this.stats.hitstops++;
    this.impactFrame(core, this.glow, 1.3, travel);
    this.director.shake(0.9, travel);
    this.audio.impact(1);
    this.smear.spikes(core, this.glow, 7, 18);
    const dealt = card.dmg.reduce((n, d) => n + d.amount, 0);
    if (dealt > 0) this.hitVisual('core', dealt, true, 'sync');
    for (const b of card.breaks) this.breakVisual(b);
    await wait(Math.max(700, 1500 * k));
    this.dimTarget = 0;
  }

  // ------------------------------------------------------------------ deferred visuals

  private hitVisual(key: number | 'core', amount: number, big: boolean, source: string) {
    const pos = this.posOf(key);
    const from = this.titan.group.position.clone().setY(pos.y);
    const away = pos.clone().sub(from).normalize();
    this.popup(pos, `${amount}`, big ? 'dmg big' : 'dmg');
    this.vfx.burst(pos, source === 'sync' ? this.glow : 0xffb060, 14 + amount * 4, 7 + amount * 0.5, { life: 0.8, dir: away, spread: 0.75 });
    this.smear.spikes(pos, source === 'sync' ? this.glow : AMBER, 2.2 + Math.min(3, amount * 0.18), 12);
    this.vfx.flash(pos, 0xffb060, 18 + amount * 2, 0.25);
    this.kaiju.hit(key === 'core' ? null : key, Math.min(1, amount / 14), from);
  }

  private toppleVisual(e: GameEvent) {
    const p = this.part(e.part);
    const pos = this.kaiju.partPos(e.part);
    this.popup(pos, 'TOPPLED!', 'topple');
    this.smear.ring(pos, AEGIS_GOLD, 5);
    this.kaiju.playStagger();
    this.director.shake(0.4);
    this.audio.impact(0.7);
    this.hud.feed(`<i>${p?.name ?? 'Part'}</i> TOPPLED — takes +50%`, 'gold');
  }

  private breakVisual(e: GameEvent) {
    const cin = this.catalog.balance.cinematics;
    const p = this.part(e.part);
    const pos = this.kaiju.breakPart(e.part, this.titan.group.position) ?? this.kaiju.partPos(e.part);
    this.stats.partBreaks++;
    this.time.hitstop(Math.min(140, cin.hitstop_break_ms));
    this.stats.hitstops++;
    this.impactFrame(pos, AMBER, 0.85, new THREE.Vector3(1, 0.2, 0));
    this.director.shake(0.9, new THREE.Vector3(1, 0.3, 0));
    this.vfx.burst(pos, 0xff7a1a, 120, 15, { life: 1.5, size: 0.28 });
    this.vfx.burst(pos, 0x1c1f26, 30, 9, { life: 1.4, size: 0.34, gravity: 14 });
    this.vfx.puff(pos, 0x221a16, 8, 3.2);
    this.smear.spikes(pos, AMBER, 6, 18);
    this.smear.ring(pos, 0xffd9a0, 7);
    this.vfx.endCharges(new Set(this.view?.kaiju?.parts.filter((x) => x.index !== e.part).map((x) => x.index) ?? []), true);
    this.audio.partBreak();
    const word = (p?.name ?? 'PART').split(' ').pop()!.toUpperCase().replace(/S$/, '');
    this.stamp('IMPACT: PART BREAK!', `${word} SEVERED!${e.salvage ? ' · SALVAGE' : ''}`, 'impact');
    this.hud.feed(`<b>${this.name(e.by)}</b> BROKE <i>${p?.name ?? 'a part'}</i>${e.canceled_damage ? ` — ${e.canceled_damage} dmg cancelled` : ''}${e.salvage ? ' · SALVAGE' : ''}`, 'gold');
  }

  /**
   * Apply one event to the display state and fire its effects. With `card` set (bullet-time) the
   * hit / break / topple visuals are deferred onto that staged card. Returns ms to hold, if any.
   */
  private handle(e: GameEvent, card: StagedCard | null): number | void {
    const v = this.view;
    if (!v) return;
    const k = v.kaiju;
    switch (e.type) {
      case 'phase_changed':
        v.phase = e.phase;
        this.applyPhase();
        return;
      case 'pilot_joined':
        this.hud.feed(`<b>${e.name}</b> joined the crew`);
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
        const w = this.catalog.kaijus.waves[e.wave];
        const fresh = this.waveViews.get(e.wave);
        if (fresh) v.kaiju = structuredClone(fresh);
        v.wave = e.wave;
        this.clearStaged();
        this.hud.title(w?.name ?? `WAVE ${e.wave + 1}`, `WAVE ${e.wave + 1} · ${(w?.class ?? '').toUpperCase()}`, 2800, 'red');
        this.audio.roar(1);
        this.kaiju.playRoar();
        this.stormK = 0;
        return 600;
      }
      case 'turn_started':
        v.wave_turn = e.wave_turn;
        this.lastTick = -1;
        this.kaiju.setWindup(0);
        return;
      case 'damage_dealt': {
        if (k) {
          k.core_hp = e.core_hp;
          const p = e.part != null ? this.part(e.part) : undefined;
          if (p) p.hp = e.part_hp;
        }
        if (e.amount <= 0) return;
        if (card) card.dmg.push(e);
        else this.hitVisual(this.keyOf(e.part), e.amount, e.amount >= this.catalog.balance.cinematics.heavy_hit_damage || e.toppled, e.source);
        return;
      }
      case 'part_broken': {
        const p = this.part(e.part);
        if (p) {
          p.broken = true;
          p.hp = 0;
          p.intent = null;
        }
        if (card) {
          card.breaks.push(e);
          return;
        }
        this.director.cut('part_break', 1.1, this.kaiju.partPos(e.part), 17);
        this.breakVisual(e);
        return 1100;
      }
      case 'part_regenerated': {
        const p = this.part(e.part);
        if (p) {
          p.broken = false;
          p.hp = e.hp;
        }
        this.kaiju.regenPart(e.part);
        this.hud.feed(`<b>${p?.name ?? 'Limb'}</b> regenerates!`, 'enemy');
        return;
      }
      case 'shield_changed':
        v.shield = e.shield;
        if (e.delta > 0) {
          this.wall.ripple(this.kaiju.corePos());
          this.popup(this.chest().add(new THREE.Vector3(0, 3.5, 0)), `+${e.delta} SHIELD`, 'shield');
          this.audio.shield();
        }
        return;
      case 'heat_changed':
        v.heat = e.heat;
        v.in_redline = v.heat >= v.redline_threshold;
        if (e.delta <= -2) this.vfx.puff(this.titan.anchor('socket_dorsal'), 0xd6ecff, 6, 2.4, 3.5);
        return;
      case 'redline_entered':
        this.audio.redline();
        this.stamp('REDLINE!', '+2 DAMAGE', 'redline');
        this.hud.feed(`<b>${this.name(e.pilot)}</b> pushed the reactor into <b style="color:#ff6a4a">REDLINE</b>`, 'enemy');
        this.vfx.burst(this.titan.anchor('socket_dorsal'), 0xff3a1a, 40, 7, { up: 5, life: 1.2 });
        return;
      case 'lock_on_applied': {
        const p = this.part(e.part);
        if (p) p.lock_on = e.total;
        const pos = this.kaiju.partPos(e.part);
        if (card) this.stageFx(card, 'lock', pos, pos, AEGIS_CYAN);
        this.popup(pos, '◎ LOCK-ON', 'status');
        return;
      }
      case 'stagger_applied': {
        const p = this.part(e.part);
        if (p) p.stagger = e.total;
        this.popup(this.kaiju.partPos(e.part), 'STAGGER', 'status');
        return;
      }
      case 'part_toppled': {
        const p = this.part(e.part);
        if (p) p.toppled = true;
        if (card) card.topples.push(e);
        else this.toppleVisual(e);
        return;
      }
      case 'part_marked': {
        const p = this.part(e.part);
        if (p) p.marked = true;
        return;
      }
      case 'energy_changed':
        if (e.from != null && e.from !== e.pilot) {
          if (card) this.stageFx(card, 'tether', this.stationSocket(e.from), this.stationSocket(e.pilot), 0x7fe0ff);
          else this.vfx.tracer(this.stationSocket(e.from), this.stationSocket(e.pilot), 0x7fe0ff, { dur: 0.25, arc: 3, size: 0.5 });
          this.hud.feed(`<b>${this.name(e.from)}</b> ⚡ → <b>${this.name(e.pilot)}</b>`);
        }
        return;
      case 'card_flicked':
        if (!card) this.vfx.tracer(this.stationSocket(e.from), this.stationSocket(e.to), this.glow, { dur: 0.28, arc: 4, size: 0.65 });
        this.audio.flick();
        this.hud.feed(`<b>${this.name(e.from)}</b> ↪ flicks <i>${this.cardName(e.card)}</i> to <b>${this.name(e.to)}</b>`);
        return;
      case 'junk_added':
        this.hud.feed(`<b>${this.name(e.pilot)}</b> is hit with <i>${this.cardName(e.card)}</i>`, 'enemy');
        return;
      case 'jam_blocked':
        this.hud.feed(`Firewall blocks the jam on <b>${this.name(e.pilot)}</b>`);
        return;
      case 'sync_changed':
        v.sync = e.sync;
        return;
      case 'sync_ready':
        // The HUD's SYNC READY strip is the single surface for this: no title card, no camera move.
        v.sync_ready = true;
        this.audio.syncReady();
        return;
      case 'sync_switch':
        if (v.pilots[e.pilot]) v.pilots[e.pilot].sync_switch = true;
        this.hud.feed(`<b>${this.name(e.pilot)}</b> armed the Sync switch`, 'sync');
        return;
      case 'relic_triggered': {
        const r = this.catalog.relics.relics[e.relic];
        if (r) this.hud.feed(`✦ <i>${r.name}</i>`, 'gold');
        return;
      }
      case 'pilot_ready':
        if (v.pilots[e.pilot]) v.pilots[e.pilot].ready = true;
        return;
      case 'overheat_penalty':
        this.hud.feed(`<b>${this.name(e.pilot)}</b> held an Overheat — hull −${e.hull_damage}`, 'enemy');
        return;
      case 'redline_blowback':
        this.hud.feed(`Reactor still in Redline — <i>Overheat</i> shuffled into every deck`, 'enemy');
        this.vfx.puff(this.titan.anchor('socket_dorsal'), 0x3a2a26, 12, 3, 3);
        return;
      case 'hull_changed':
        v.hull = e.hull;
        if (e.delta < 0) this.popup(this.chest(), `${e.delta} HULL`, 'hull');
        else if (e.delta > 0) {
          this.popup(this.chest(), `+${e.delta} HULL`, 'heal');
          this.vfx.burst(this.chest(), 0x7dffb0, 40, 6, { up: 4, gravity: -1, life: 1.2 });
        }
        this.titan.setDamage(damageLevel(v, this.catalog));
        return;
      case 'phase2_triggered':
        if (k) k.phase2 = true;
        if (card) {
          card.later.push(e);
          return;
        }
        this.stormK = 1;
        this.kaiju.setEnraged(true);
        this.kaiju.playRoar();
        this.audio.roar(1);
        this.audio.emp();
        this.director.cut('kaiju_low', 1.6, undefined, 10);
        this.director.shake(0.8);
        this.smear.ring(this.kaiju.corePos(), DANGER, 12);
        this.smear.spikes(this.kaiju.corePos(), DANGER, 8, 20);
        this.impactFrame(this.kaiju.corePos(), DANGER, 1, new THREE.Vector3(-1, 0, 0));
        this.hud.title('PHASE 2', 'EMP ROAR', 2400, 'red');
        return 1500;
      case 'wave_cleared': {
        this.kaiju.playDeath();
        this.time.burst(0.6, 2600);
        this.director.cut('kaiju_low', 2.6, undefined, 8);
        this.audio.roar(1);
        this.audio.partBreak();
        const core = this.kaiju.corePos();
        for (let i = 0; i < 5; i++) {
          setTimeout(() => {
            const p = core.clone().add(new THREE.Vector3((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6));
            this.vfx.burst(p, 0xff8a2a, 60, 13, { life: 1.3 });
            this.smear.spikes(p, AMBER, 4 + Math.random() * 2, 14);
            this.director.shake(0.4);
            this.audio.impact(0.8);
          }, i * 380);
        }
        this.vfx.endCharges(new Set(), true);
        this.staged.clear();
        this.hud.title('WAVE CLEARED', `${e.turns} TURNS`, 1900, 'gold');
        return 2700;
      }
      case 'card_drafted':
        this.hud.feed(`<b>${this.name(e.pilot)}</b> drafted <i>${this.cardName(e.card)}</i>`);
        return;
      case 'relic_gained': {
        const r = this.catalog.relics.relics[e.relic];
        if (r) {
          this.hud.feed(`✦ RELIC: <i>${r.name}</i> bolts onto ${v.appearance.name}`, 'gold');
          this.hud.title(r.name, e.source === 'salvage' ? 'SALVAGE RELIC' : 'CREW RELIC', 2200, 'gold');
        }
        return;
      }
      case 'trophy_unlocked': {
        const t = this.catalog.cosmetics.trophy_grafts.find((g) => g.id === e.graft);
        this.hud.feed(`Trophy unlocked: <i>${t?.name ?? e.graft}</i> — bolt it on at the Hangar`, 'gold');
        return;
      }
      case 'evolution_applied': {
        const t = this.catalog.cosmetics.evolution_tiers.find((g) => g.id === e.tier);
        this.hud.feed(`<b>${this.name(e.pilot)}</b> evolves the fighter: <i>${t?.name ?? e.tier}</i>`, 'gold');
        return;
      }
      case 'card_upgraded':
        this.hud.feed(`<b>${this.name(e.pilot)}</b> upgraded <i>${this.cardName(e.card)}</i>`);
        return;
      case 'run_ended':
        this.audio.fanfare(e.victory);
        return;
    }
  }

  // ------------------------------------------------------------------ frame loop

  private frame() {
    const now = performance.now();
    const dtReal = Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    this.stats.frames++;
    if (dtReal > 0) this.fps += (1 / dtReal - this.fps) * 0.05;
    const scale = this.time.update(dtReal);
    // Hitstop freezes both fighters' animation outright.
    const dtAction = this.time.frozen ? 0 : dtReal;
    const dtScene = dtReal * scale;
    const steps = this.clock12.tick(dtReal);
    const v = this.view;
    const battle = this.layout === 'battle';
    const combat = battle && !!v && (v.phase === 'combat_turn' || v.phase === 'turn_climax');

    // Turn clock.
    let remaining: number | null = this.timer.remaining_ms;
    if (remaining !== null && !this.timer.paused) remaining = Math.max(0, remaining - (now - this.timerAt));
    if (v?.phase === 'combat_turn' && remaining !== null) {
      const p = this.timer.total_ms > 0 ? 1 - remaining / this.timer.total_ms : 0;
      this.kaiju.setWindup(Math.min(1, Math.max(0, p)));
      const s = Math.ceil(remaining / 1000);
      if (s <= 5 && s !== this.lastTick && s > 0) {
        this.lastTick = s;
        this.audio.tick();
      }
    }

    const kaijuOn = battle && !!v && (combat || v.phase === 'defeat' || this.kaiju.id === v.kaiju?.id) && !!v.kaiju && this.kaiju.id === v.kaiju.id;
    this.kaiju.group.visible = kaijuOn;
    this.titan.update(dtAction, dtScene);
    this.kaiju.update(dtAction, dtScene);

    if (v) {
      this.wall.set(combat ? v.shield : 0, v.incoming_total, v.perfect_block_ready);
      const keep = new Set<number>();
      if (combat && v.phase === 'combat_turn' && v.kaiju && kaijuOn) {
        const p = this.timer.total_ms > 0 && remaining !== null ? 1 - remaining / this.timer.total_ms : 0;
        const heavy = this.catalog.balance.cinematics.heavy_hit_damage * 2;
        for (const part of v.kaiju.parts) {
          if (part.broken || !part.intent) continue;
          const level = part.intent.charge ? 0.3 + 0.7 * p : Math.min(1, part.intent.damage / heavy) * (0.15 + 0.5 * p);
          if (level < 0.05) continue;
          keep.add(part.index);
          this.vfx.charge(part.index, this.kaiju.partPos(part.index), level, part.intent.charge ? this.mood.kaijuRim : DANGER);
        }
        if (v.kaiju.parts.some((x) => x.intent?.charge && !x.broken) && this.lastTick === -1) {
          this.lastTick = -2;
          this.audio.chargeWhine(1.8);
        }
      }
      this.vfx.endCharges(keep, false);

      const dmg = this.titan.damage;
      if (dmg > 0.08 && combat) {
        if (Math.random() < dtReal * 5 * dmg) this.vfx.burst(this.titan.randomAnchor(), 0xffb060, 8, 5, { life: 0.6, size: 0.16 });
        if (Math.random() < dtReal * 3 * dmg) this.vfx.puff(this.titan.randomAnchor(), 0x6a6e76, 1, 1.8, 2.2);
      }
      if (v.in_redline && combat && Math.random() < dtReal * 8) this.vfx.burst(this.titan.anchor('socket_dorsal'), 0xff3a1a, 3, 3, { up: 4, gravity: -2, life: 1.0, size: 0.18 });
      this.redK += ((v.in_redline && combat ? 1 : 0) - this.redK) * Math.min(1, dtReal * 3);
      if (!(v.kaiju?.phase2 && combat)) this.stormK += (0 - this.stormK) * Math.min(1, dtReal * 2);
      this.titan.setDamage(damageLevel(v, this.catalog));
    } else {
      this.wall.set(0, 0, false);
    }
    this.dim += (this.dimTarget - this.dim) * Math.min(1, dtReal * 7);
    this.applyMood(dtReal);

    this.vfx.update(dtAction, dtScene);
    this.director.update(dtReal, dtScene, { titan: this.titan.group.position, kaiju: this.kaiju.group.position, kaijuHeight: this.kaiju.height });
    this.camera.updateMatrixWorld();
    this.sky.position.copy(this.camera.position);
    this.vfx.setViewport(this.renderer.domElement.height, this.camera.fov);
    this.audio.setTimeScale(scale, combat);

    // Graphic layer, all on the stepped 12fps clock.
    this.wall.update(dtScene, steps);
    this.needles.update(dtScene, this.camera);
    this.staged.update(dtReal, steps, this.camera);
    this.smear.update(steps, this.camera);
    this.fx.impact.dim = this.dim * 0.35;
    this.fx.impact.update(dtReal);

    if (v) {
      this.hud.update(v, remaining, this.timer.paused, this.connected, this.serverPhase);
      if (combat && v.kaiju && kaijuOn) {
        const w = this.root.clientWidth;
        const h = this.root.clientHeight;
        this.hud.placeParts(
          v.kaiju.parts.map((p) => {
            const pos = this.kaiju.partPos(p.index).project(this.camera);
            return { index: p.index, x: (pos.x * 0.5 + 0.5) * w, y: (-pos.y * 0.5 + 0.5) * h, visible: this.kaiju.attached(p.index) && pos.z < 1 && Math.abs(pos.x) < 1 && Math.abs(pos.y) < 1 };
          }),
        );
      }
    }
    this.hud.setLoading(this.loads > 0 ? 'LOADING ASSETS…' : null);
    this.fx.composer.render();
  }
}

function damageLevel(v: TvStateView, catalog: Catalog): number {
  if (v.max_hull <= 0 || v.phase === 'lobby') return 0;
  const pct = (100 * v.hull) / v.max_hull;
  const [hi, lo] = catalog.balance.hull_damage_thresholds_pct as number[];
  return pct < lo ? 1 : pct < hi ? 0.5 : 0;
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

  constructor(private stage: Stage, private catalog: Catalog, root: HTMLElement) {
    this.view = this.build(0);
    this.triggers = {
      'Slash Impact Frame': () => this.strike([['slash_arc', 0, 6]]),
      'Part Break Shatter': () => this.strike([['slash_arc', this.firstAlive(), 99]]),
      'Full Volley': () => this.strike([['missile_salvo', 0, 4], ['railgun_beam', 1, 7], ['slash_arc', 0, 5], ['emp_ring', 1, 3], ['tether_flick', null, 0], ['shield_dome', null, 0]]),
      'Perfect Block': () => this.counter(true),
      'Hull Hit': () => this.counter(false),
      Redline: () => this.redline(),
      'Sync Finisher': () => this.sync(),
      'Max-Upgrade Silhouette': () => this.maxed(),
      'Wave 1 Harbor': () => this.wave(0),
      'Wave 2 Downtown': () => this.wave(1),
      'Wave 3 Caldera': () => this.wave(2),
      'Caldera Phase 2': () => this.phase2(),
      Hangar: () => this.phase('hangar'),
      Lobby: () => this.phase('lobby'),
      Victory: () => this.phase('victory'),
      'Back to Battle': () => this.phase('combat_turn'),
      'Regrow Parts': () => this.regrow(),
    };
    (window as any).__demo = { run: (name: string) => this.triggers[name]?.(), list: () => Object.keys(this.triggers), busy: () => this.busy };
    if (params.get('panel') !== '0') {
      const panel = document.createElement('div');
      panel.style.cssText = 'position:absolute;left:20px;top:14%;z-index:50;display:flex;flex-direction:column;gap:4px;font:600 12px "Chakra Petch",system-ui,sans-serif';
      Object.keys(this.triggers).forEach((name, i) => {
        const b = document.createElement('button');
        b.textContent = `${i < 9 ? `${i + 1} · ` : ''}${name}`;
        b.style.cssText = 'padding:5px 10px;text-align:left;color:#e8eef6;background:#0b0e14cc;border:1px solid #2b3648;cursor:pointer;text-transform:uppercase;letter-spacing:.04em';
        b.onclick = () => void this.triggers[name]();
        panel.appendChild(b);
      });
      root.appendChild(panel);
      window.addEventListener('keydown', (ev) => {
        const i = Number(ev.key) - 1;
        const name = Object.keys(this.triggers)[i];
        if (name && i >= 0 && i < 9) void this.triggers[name]();
      });
    }
    this.push([{ type: 'wave_started', wave: 0, core_hp: this.view.kaiju!.core_hp }, { type: 'turn_started', turn: 1, wave_turn: 1 }]);
  }

  /** The stage acknowledged a climax: start the next bullet-time turn. */
  send(msg: ClientMsg) {
    if (msg.type !== 'climax_complete') return;
    this.turn++;
    const v = this.view;
    v.phase = 'combat_turn';
    v.total_turns = this.turn;
    v.wave_turn++;
    v.shield = 0;
    v.perfect_block_ready = false;
    v.incoming_total = this.incoming();
    this.push([{ type: 'phase_changed', phase: 'combat_turn' }, { type: 'turn_started', turn: this.turn, wave_turn: v.wave_turn }]);
    this.busy = false;
  }

  private build(wave: number): TvStateView {
    const c = this.catalog;
    const w = c.kaijus.waves[wave];
    const d = c.cosmetics.defaults;
    const names = ['NOVA', 'VEX', 'TANK', 'WREN', 'BOLT', 'JETT'];
    const stations = c.stations.stations;
    const parts = w.parts.map((p: any, i: number) => {
      const it = p.intents[0];
      return {
        index: i, id: p.id, name: p.name, socket: p.socket, asset_id: p.asset_id, hp: p.base_hp, max_hp: p.base_hp, broken: false, salvage: !!p.salvage,
        lock_on: 0, stagger: 0, toppled: false, marked: false,
        intent: { name: it.name, damage: it.damage ?? 0, base_damage: it.damage ?? 0, pierce: !!it.pierce, charge: !!it.charge, jam_targets: [], jam_cancelled: false, mech_heat: 0, guard_core: 0, evaded: false },
        next_intent: p.intents[1]?.name ?? null,
      };
    });
    const prev = this.view;
    return {
      phase: 'combat_turn', player_count: 6, wave, wave_turn: 1, total_turns: this.turn, hull: prev?.hull ?? 60, max_hull: 60, shield: 0,
      incoming_total: parts.reduce((n: number, p: any) => n + p.intent.damage, 0), perfect_block_ready: false, heat: 2, redline_threshold: 8, in_redline: false,
      sync: 40, sync_ready: false, sync_cascade: false,
      appearance: prev?.appearance ?? {
        name: c.cosmetics.default_name, chassis_id: d.chassis_id, head_crest: d.head_crest, dorsal_mount: d.dorsal_mount,
        color_palette: { primary_tint: d.primary_tint, secondary_tint: d.secondary_tint, glow: d.glow, finish: d.finish },
        station_weapons: {}, visual_attachments: [], unlocked_trophies: [], evolution_tiers: [],
      },
      kaiju: { wave, id: w.id, name: w.name, class: w.class, asset_id: w.asset_id, arena_id: w.arena.id, arena_asset_id: w.arena.asset_id, weather: w.arena.weather, core_hp: w.base_core_hp, core_max: w.base_core_hp, phase2: false, parts },
      pilots: names.map((name, i) => ({ id: i, name, station: stations[i % stations.length].id, energy: 3, hand_count: 5, ready: false, sync_switch: false, cards_played: 0, chosen: false })),
      stations: stations.map((s, i) => ({ id: s.id, name: s.name, role: s.role, claimed_by: i })),
      relics: [], relic_offers: [], core_target_id: 255,
    };
  }

  private incoming() {
    return this.view.kaiju!.parts.reduce((n, p) => n + (p.broken ? 0 : (p.intent?.damage ?? 0)), 0);
  }
  private firstAlive() {
    return this.view.kaiju!.parts.find((p) => !p.broken)?.index ?? 0;
  }

  private push(events: GameEvent[], climax = false) {
    const timer: TimerView = climax ? { remaining_ms: 6800, total_ms: 6800, paused: false, climax: { beats: 6, budget_ms: 6800 } } : { remaining_ms: 22400, total_ms: 25000, paused: true };
    this.stage.onFrame({ type: 'update', room: 'DEMO', seq: this.seq++, events, view: structuredClone(this.view), timer, connected: this.view.pilots.map(() => true) });
  }

  private cue(vfx: string) {
    return { vfx, camera_preset: 'orbit_slow', hitstop_ms: 100, camera_shake: 0.5, time_scale_burst: 0.85 } as GameEvent['cue'];
  }

  /** Stage cards one by one, then let the clock run out. */
  private async strike(plays: [string, number | null, number][], attacks = true) {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    this.busy = true;
    const k = this.view.kaiju!;
    for (const [i, [vfx, part, dmg]] of plays.entries()) {
      const events: GameEvent[] = [{ type: 'card_played', pilot: i % 6, card: i, instance: i, target_part: part, target_pilot: vfx === 'tether_flick' ? (i + 1) % 6 : null, cost: 1, redline: this.view.in_redline, cue: this.cue(vfx) }];
      const p = part == null ? undefined : k.parts.find((x) => x.index === part && !x.broken);
      if (vfx === 'shield_dome') {
        this.view.shield += 6;
        events.push({ type: 'shield_changed', shield: this.view.shield, delta: 6 });
      }
      if (vfx === 'emp_ring' && p) events.push({ type: 'lock_on_applied', part: p.index, total: 1 });
      if (p && dmg > 0) {
        const dealt = Math.min(dmg, p.hp);
        p.hp -= dealt;
        k.core_hp = Math.max(1, k.core_hp - dealt);
        events.push({ type: 'damage_dealt', pilot: i % 6, part: p.index, amount: dealt, part_hp: p.hp, core_hp: k.core_hp, toppled: false, source: 'card' });
        if (p.hp <= 0) {
          p.broken = true;
          p.intent = null;
          events.push({ type: 'part_broken', part: p.index, by: i % 6, salvage: p.salvage, canceled_damage: 0 });
        }
      }
      this.view.incoming_total = this.incoming();
      this.push(events);
      await wait(520);
    }
    await wait(900);
    this.resolve(attacks ? 'through' : 'none');
  }

  private resolve(mode: 'through' | 'perfect' | 'none') {
    const v = this.view;
    const events: GameEvent[] = [{ type: 'turn_resolving', turn: this.turn }];
    let shield = v.shield;
    let hull = 0;
    if (mode !== 'none') {
      for (const p of v.kaiju!.parts) {
        const dmg = p.broken ? 0 : (p.intent?.damage ?? 0);
        if (dmg <= 0) continue;
        const blocked = Math.min(shield, dmg);
        shield -= blocked;
        hull += dmg - blocked;
        events.push({ type: 'enemy_attack', part: p.index, damage: dmg, blocked, hull_damage: dmg - blocked, pierce: false, evaded: false });
      }
    }
    if (mode === 'perfect') events.push({ type: 'perfect_block', shield_before: v.shield, incoming: v.incoming_total });
    if (hull > 0) {
      v.hull = Math.max(8, v.hull - hull);
      events.push({ type: 'hull_changed', hull: v.hull, delta: -hull });
    }
    v.shield = 0;
    v.phase = 'turn_climax';
    events.push({ type: 'phase_changed', phase: 'turn_climax' });
    this.push(events, true);
  }

  private async counter(perfect: boolean) {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    this.busy = true;
    const v = this.view;
    v.incoming_total = this.incoming();
    if (perfect) {
      v.shield = v.incoming_total + 2;
      v.perfect_block_ready = true;
      this.push([{ type: 'card_played', pilot: 2, card: 3, instance: 1, target_part: null, target_pilot: null, cost: 1, redline: false, cue: this.cue('shield_dome') }, { type: 'shield_changed', shield: v.shield, delta: v.shield }]);
    } else {
      v.shield = 3;
      this.push([{ type: 'shield_changed', shield: 3, delta: 3 }]);
    }
    await wait(1600);
    this.resolve(perfect ? 'perfect' : 'through');
  }

  private redline() {
    const v = this.view;
    v.in_redline = !v.in_redline;
    v.heat = v.in_redline ? v.redline_threshold + 1 : 2;
    this.push(v.in_redline ? [{ type: 'heat_changed', heat: v.heat, delta: 7 }, { type: 'redline_entered', pilot: 1 }] : [{ type: 'heat_changed', heat: v.heat, delta: -7 }]);
  }

  private async sync() {
    if (this.busy || this.view.phase !== 'combat_turn') return;
    this.busy = true;
    const v = this.view;
    const k = v.kaiju!;
    v.sync = 100;
    v.sync_ready = true;
    this.push([{ type: 'sync_changed', sync: 100, delta: 60, reason: 'card_effect', pilot: 0 }, { type: 'sync_ready' }]);
    await wait(1400);
    k.core_hp = Math.max(1, k.core_hp - 18);
    v.sync = 0;
    v.sync_ready = false;
    this.push([{ type: 'sync_triggered', damage: 18, cascade: false, jams_cleansed: 0, cue: this.cue('sync_beam') }, { type: 'damage_dealt', pilot: null, part: null, amount: 18, part_hp: 0, core_hp: k.core_hp, toppled: false, source: 'sync' }]);
    await wait(1500);
    this.resolve('none');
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
    this.view = this.build(i);
    this.push([{ type: 'phase_changed', phase: 'combat_turn' }, { type: 'wave_started', wave: i, core_hp: this.view.kaiju!.core_hp }, { type: 'turn_started', turn: this.turn, wave_turn: 1 }]);
  }

  private phase2() {
    if (this.busy) return;
    if (this.view.wave !== 2) this.wave(2);
    this.view.kaiju!.phase2 = true;
    this.push([{ type: 'phase2_triggered', regenerated_part: null }]);
  }

  private phase(phase: TvStateView['phase']) {
    if (this.busy) return;
    this.view.phase = phase;
    this.push([{ type: 'phase_changed', phase }]);
  }

  private regrow() {
    const events: GameEvent[] = [];
    for (const p of this.view.kaiju!.parts) {
      if (!p.broken) continue;
      p.broken = false;
      p.hp = p.max_hp;
      const def = this.catalog.kaijus.waves[this.view.wave].parts[p.index].intents[0];
      p.intent = { name: def.name, damage: def.damage ?? 0, base_damage: def.damage ?? 0, pierce: !!def.pierce, charge: !!def.charge, jam_targets: [], jam_cancelled: false, mech_heat: 0, guard_core: 0, evaded: false };
      events.push({ type: 'part_regenerated', part: p.index, hp: p.hp });
    }
    this.view.incoming_total = this.incoming();
    this.push(events);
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
