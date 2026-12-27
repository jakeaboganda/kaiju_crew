import './tv.css';
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ScultaAssetLoader } from '../assets/ScultaAssetLoader';
import { Conn } from '../shared/net';
import { fetchCatalog, type Catalog, type CinematicCue, type GameEvent, type KaijuView, type TimerView, type TvStateView, type UpdateFrame } from '../shared/protocol';
import { AudioSynth } from './audio';
import { CameraDirector, TimeController } from './director';
import { Hud } from './hud';
import { ArenaRig, KaijuRig, TitanRig } from './rig';
import { Vfx, type Weather } from './vfx';

const params = new URLSearchParams(location.search);
const LOW = params.get('q') === 'low';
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

// Per-arena lighting moods (presentation only; the arena models themselves are Sculta assets).
interface Mood {
  top: number;
  horizon: number;
  fog: number;
  fogDensity: number;
  sun: number;
  sunI: number;
  rim: number;
  rimI: number;
  ambient: number;
}
const MOODS: Record<string, Mood> = {
  coastal_harbor: { top: 0x070f1c, horizon: 0x2f4a63, fog: 0x16242f, fogDensity: 0.0105, sun: 0xc4dcff, sunI: 2.4, rim: 0x54c8ff, rimI: 3.2, ambient: 0.55 },
  neon_downtown: { top: 0x070512, horizon: 0x3a1c5c, fog: 0x150c26, fogDensity: 0.0115, sun: 0xb9a4ff, sunI: 2.0, rim: 0xff4fd8, rimI: 3.6, ambient: 0.5 },
  volcanic_caldera: { top: 0x0d0403, horizon: 0x6e2208, fog: 0x260d06, fogDensity: 0.0125, sun: 0xffb480, sunI: 2.3, rim: 0xff5a1f, rimI: 3.8, ambient: 0.5 },
};
const CRIMSON = new THREE.Color(0xff2412);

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

class Stage {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.3, 600);
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private time = new TimeController();
  private director = new CameraDirector(this.camera);
  private audio = makeAudio();
  private vfx: Vfx;
  private hud: Hud;
  private loader: ScultaAssetLoader;
  private titan: TitanRig;
  private kaiju: KaijuRig;
  private arena: ArenaRig;
  private conn: Conn<TvStateView>;

  private sky: THREE.Mesh;
  private skyU = { uTop: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uFlash: { value: 0 } };
  private sun = new THREE.DirectionalLight(0xffffff, 2);
  private rim = new THREE.DirectionalLight(0xffffff, 3);
  private hemi = new THREE.HemisphereLight(0xffffff, 0x10131a, 0.5);
  private fog = new THREE.FogExp2(0x101820, 0.011);
  private pmrem: THREE.PMREMGenerator;
  private mood: Mood = MOODS.coastal_harbor;
  private moodId = '';
  private redK = 0;
  private stormK = 0;
  private lightning = 0;
  private bloomSurge = 0;

  /** HUD / choreography state: follows the event stream, then snaps to each frame's view. */
  private view: TvStateView | null = null;
  private timer: TimerView = { remaining_ms: null, total_ms: 0, paused: false };
  private timerAt = 0;
  private connected: boolean[] = [];
  private queue: { group?: Group; apply?: UpdateFrame<TvStateView> }[] = [];
  private pumping = false;
  /** First (pristine) view of each wave's Kaiju, used to build its rig when the wave is staged. */
  private waveViews = new Map<number, KaijuView>();
  private waveLoads = new Map<string, Promise<unknown>>();
  private serverPhase = 'lobby';
  private loads = 0;
  private lastTick = -1;
  private last = performance.now();
  private glow = new THREE.Color(0x35b8ff);
  private stats = { frames: 0, cards: 0, hitstops: 0, partBreaks: 0, climaxes: 0, perfectBlocks: 0, syncs: 0, popups: 0, attachments: 0, wavesBuilt: 0 };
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
            c *= 0.55 + 0.75 * cloud;
            c += uFlash * (0.4 + cloud) * vec3(0.8, 0.85, 1.0);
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

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1280, 720), 0.55, 0.55, 0.8);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.loader = new ScultaAssetLoader(catalog.manifest);
    this.loader.maxAnisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.vfx = new Vfx(this.scene, this.camera);
    this.titan = new TitanRig(this.loader, catalog);
    this.titan.group.position.set(-6.5, 0, 0);
    this.titan.group.rotation.y = Math.PI / 2;
    this.titan.onBoltOn = (pos) => {
      this.stats.attachments++;
      this.vfx.burst(pos, 0xffd98a, 46, 8, { life: 0.8 });
      this.vfx.ring(pos, 0xffffff, 5, 0.45);
      this.vfx.flash(pos, 0xffe2a0, 40, 0.3);
      this.audio.bolt();
    };
    this.kaiju = new KaijuRig(this.loader, this.scene);
    this.kaiju.group.rotation.y = -Math.PI / 2;
    this.kaiju.group.position.set(10, 0, 0);
    this.arena = new ArenaRig(this.loader);
    this.scene.add(this.arena.group, this.titan.group, this.kaiju.group);
    this.vfx.dome.mesh.position.set(-6.5, 0, 0);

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
    this.setMood(catalog.kaijus.waves[0]?.arena?.id ?? 'coastal_harbor', (catalog.kaijus.waves[0]?.arena?.weather ?? 'rain') as Weather);
    this.track(this.arena.set(catalog.kaijus.waves[0].arena.asset_id));

    this.conn = new Conn<TvStateView>({
      room,
      role: 'tv',
      onUpdate: (f) => this.onFrame(f),
      onError: (m) => this.hud.feed(`⚠ ${m}`, 'enemy'),
    });

    (window as any).__tv = {
      view: () => this.view,
      stats: () => ({ ...this.stats, timeScale: this.time.scale, queue: this.queue.length, ready: this.titan.ready, kaiju: this.kaiju.id, arena: this.arena.asset, loads: this.loads, muted: this.audio.muted }),
      errors: () => this.errors,
    };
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
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private setMood(arenaId: string, weather: Weather) {
    if (arenaId === this.moodId) return;
    this.moodId = arenaId;
    this.mood = MOODS[arenaId] ?? MOODS.coastal_harbor;
    this.vfx.setWeather(weather);
    this.applyMood(0);
    // Image-based lighting from the storm sky plus two light cards (key + rim).
    const env = new THREE.Scene();
    const dome = this.sky.clone();
    env.add(dome);
    const card = (color: number, intensity: number, pos: THREE.Vector3, size: number) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide }));
      m.position.copy(pos);
      m.lookAt(0, 0, 0);
      env.add(m);
    };
    card(this.mood.sun, 9, new THREE.Vector3(-60, 110, 80), 90);
    card(this.mood.rim, 7, new THREE.Vector3(70, 40, -110), 80);
    const rt = this.pmrem.fromScene(env, 0.03, 1, 500);
    this.scene.environment?.dispose();
    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = 0.85;
  }

  private applyMood(dt: number) {
    const m = this.mood;
    const k = Math.max(this.redK * 0.6, this.stormK * 0.6);
    const mix = (hex: number, amount: number) => new THREE.Color(hex).lerp(CRIMSON, amount);
    this.skyU.uTop.value.copy(mix(m.top, k * 0.35));
    this.skyU.uHorizon.value.copy(mix(m.horizon, k * 0.55));
    this.fog.color.copy(mix(m.fog, k * 0.3)).multiplyScalar(1 - k * 0.25);
    this.fog.density = m.fogDensity * (1 + this.stormK * 0.25);
    this.sun.color.copy(mix(m.sun, k * 0.6));
    this.rim.color.copy(mix(m.rim, k * 0.85));
    this.hemi.color.copy(mix(m.horizon, k * 0.6)).lerp(new THREE.Color(0xffffff), 0.35);
    // Lightning (storm weather / Phase 2 crimson storm).
    const stormy = this.moodId === 'neon_downtown' || this.stormK > 0.5;
    if (stormy && dt > 0 && Math.random() < dt * 0.22) this.lightning = 1;
    this.lightning = Math.max(0, this.lightning - dt * 3.2);
    const bolt = this.lightning * this.lightning;
    this.skyU.uFlash.value = bolt;
    this.sun.intensity = m.sunI * (1 + bolt * 2.5);
    this.rim.intensity = m.rimI * (1 + this.redK * 0.5);
    this.hemi.intensity = m.ambient * (1 + bolt);
  }

  // ------------------------------------------------------------------ server frames

  private onFrame(f: UpdateFrame<TvStateView>) {
    this.connected = f.connected;
    this.serverPhase = f.view.phase;
    this.timer = f.timer;
    this.timerAt = performance.now();
    if (!this.view) this.view = structuredClone(f.view);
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

  /** Swap in a wave's arena, lighting mood and Kaiju rig together (idempotent per Kaiju). */
  private ensureWave(k: KaijuView): Promise<unknown> {
    let p = this.waveLoads.get(k.id);
    if (!p) {
      p = this.track(
        Promise.all([this.arena.set(k.arena_asset_id), this.kaiju.build(k)]).then(() => {
          this.stats.wavesBuilt++;
          this.kaiju.group.position.x = 1.6 + this.kaiju.reach;
          this.setMood(k.arena_id, k.weather as Weather);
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

  /** Shorten beats when pilots are spamming cards faster than they can be staged. */
  private get hurry() {
    const n = this.queue.filter((q) => q.group).length;
    return n > 12 ? 0.2 : n > 6 ? 0.35 : n > 3 ? 0.6 : 1;
  }

  private applyView(v: TvStateView) {
    const prevPhase = this.view?.phase;
    this.view = structuredClone(v);
    if (prevPhase !== v.phase) this.applyPhase();
    this.syncTitan();
    // A TV that (re)joins mid-wave never sees `wave_started`: build from the live view instead.
    const combat = v.phase === 'combat_turn' || v.phase === 'turn_climax' || v.phase === 'defeat';
    if (combat && v.kaiju && v.kaiju.id !== this.kaiju.id && !this.waveLoads.has(v.kaiju.id)) void this.ensureWave(v.kaiju);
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
    switch (v.phase) {
      case 'combat_turn':
        this.time.setBase(cin.base_time_scale);
        this.director.setHome('orbit_slow');
        break;
      case 'turn_climax':
        this.time.setBase(1);
        this.director.setHome('orbit_slow');
        break;
      case 'defeat':
        this.time.setBase(0.3);
        this.director.setHome('orbit_slow');
        break;
      default:
        this.time.setBase(1);
        this.director.setHome('turntable');
    }
    this.director.lookShift = v.phase === 'lobby' || v.phase === 'card_draft' || v.phase === 'relic_vote' || v.phase === 'hangar' ? 6 : 0;
  }

  // ------------------------------------------------------------------ choreography

  private async play(g: Group) {
    if (g.kind === 'card') return this.playCard(g.events);
    if (g.kind === 'climax') return this.playClimax(g.events);
    if (g.kind === 'sync') return this.playSync(g.events);
    for (const e of g.events) {
      if (e.type === 'wave_started') {
        // Hold the reveal until the wave's arena and Kaiju are on stage.
        const k = this.waveViews.get(e.wave);
        if (k) await this.ensureWave(k);
      }
      const hold = this.handle(e);
      if (hold) await wait(hold);
    }
  }

  private name(pilot: number | null | undefined): string {
    return (pilot != null && this.view?.pilots[pilot]?.name) || 'CREW';
  }
  private cardName(idx: number): string {
    return this.catalog.cards.cards[idx]?.name ?? 'card';
  }
  private part(index: number) {
    return this.view?.kaiju?.parts.find((p) => p.index === index);
  }
  private targetPos(part: number | null | undefined): THREE.Vector3 {
    if (part == null || part === this.view?.core_target_id) return this.kaiju.corePos();
    return this.kaiju.partPos(part);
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

  private async playCard(events: GameEvent[]) {
    const cp = events[0];
    const cin = this.catalog.balance.cinematics;
    const cue: CinematicCue = cp.cue ?? { vfx: 'shockwave', camera_preset: 'orbit_slow', hitstop_ms: cin.hitstop_min_ms, camera_shake: 0.3, time_scale_burst: cin.burst_time_scale };
    const hurry = this.hurry;
    const target = this.targetPos(cp.target_part);
    const glow = this.glow;
    this.stats.cards++;
    this.hud.feed(`<b>${this.name(cp.pilot)}</b> ▸ <i>${this.cardName(cp.card)}</i>${cp.redline ? ' <b style="color:#ff6a4a">REDLINE</b>' : ''}`);

    // 0.10 → 0.85 burst while the Titan executes the move.
    this.time.burst(cue.time_scale_burst, cin.burst_ms + 120);
    if (cue.camera_preset !== 'orbit_slow') this.director.cut(cue.camera_preset, 1.1 * hurry + 0.3, target, false);
    const from = this.stationSocket(cp.pilot);
    switch (cue.vfx) {
      case 'slash_arc':
        this.titan.playAttack('slash');
        this.audio.slash();
        await wait(200 * hurry);
        this.vfx.slash(target, glow, 6.5);
        break;
      case 'missile_salvo':
        this.titan.playAttack('fire');
        this.audio.missiles();
        for (let i = 0; i < 5; i++) this.vfx.tracer(from, target.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2)), 0xffb060, { dur: 0.24, arc: 3 + Math.random() * 4, side: (Math.random() - 0.5) * 8, delay: i * 0.02, size: 0.45 });
        await wait(250 * hurry);
        break;
      case 'railgun_beam':
        this.titan.playAttack('fire');
        this.audio.railgun();
        await wait(130 * hurry);
        this.vfx.beam(from, target, glow, 0.55, 0.4);
        this.vfx.burst(from, glow, 20, 6, { life: 0.4 });
        break;
      case 'shield_dome':
        this.titan.playAttack('guard');
        this.audio.shield();
        await wait(120 * hurry);
        this.vfx.dome.ripple(this.kaiju.corePos());
        break;
      case 'cryo_vent':
        this.titan.playAttack('cast');
        this.audio.vent();
        this.vfx.puff(this.titan.anchor('socket_dorsal'), 0xcfe8ff, 10, 2.6, 4);
        this.vfx.burst(this.titan.anchor('socket_dorsal'), 0x9fdcff, 40, 7, { up: 6, gravity: -1, life: 1.4 });
        await wait(130 * hurry);
        break;
      case 'emp_ring':
        this.titan.playAttack('cast');
        this.audio.emp();
        await wait(130 * hurry);
        this.vfx.ring(target, 0xc9a8ff, 15, 0.7);
        this.vfx.ring(target.clone().setY(0.3), 0xc9a8ff, 22, 0.9, true);
        this.vfx.burst(target, 0xc9a8ff, 50, 12, { gravity: 0, life: 0.7 });
        break;
      case 'tether_flick': {
        this.titan.playAttack('cast');
        this.audio.flick();
        const to = cp.target_pilot != null ? this.stationSocket(cp.target_pilot) : this.chest();
        this.vfx.tracer(from, to, glow, { dur: 0.22, arc: 2.5, size: 0.5 });
        await wait(120 * hurry);
        break;
      }
      case 'sync_beam':
        this.titan.playAttack('cast');
        this.audio.syncReady();
        this.vfx.ring(this.chest(), 0xe19bff, 14, 0.8);
        await wait(120 * hurry);
        break;
      default:
        this.titan.playAttack('slash');
        await wait(200 * hurry);
        this.vfx.ring(target.clone().setY(0.3), glow, 14, 0.7, true);
        this.vfx.ring(target, 0xffffff, 8, 0.4);
    }

    // Impact frame: resolve everything the card did, then freeze.
    let dealt = 0;
    let hold = 0;
    for (const e of events.slice(1)) {
      if (e.type === 'damage_dealt') dealt += e.amount;
      hold = Math.max(hold, this.handle(e) ?? 0);
    }
    if (dealt > 0) {
      this.time.hitstop(cue.hitstop_ms);
      this.stats.hitstops++;
      this.director.shake(cue.camera_shake);
      this.audio.impact(cue.camera_shake);
      this.vfx.flash(target, glow, 30 + 90 * cue.camera_shake, 0.35);
      this.vfx.ring(target, 0xffffff, 5 + 6 * cue.camera_shake, 0.4);
      await wait(cue.hitstop_ms + 150 * hurry);
    } else {
      await wait(110 * hurry);
    }
    if (hold) await wait(hold);
  }

  private async playClimax(events: GameEvent[]) {
    this.stats.climaxes++;
    // The clock snapped shut: full speed, wide angle, filter open.
    this.time.setBase(1);
    this.time.burst(1, 400);
    this.audio.climax();
    this.director.cut('climax_wide', 3.4, undefined, true);
    this.hud.flash('rgba(255,255,255,0.25)', 300);
    this.kaiju.setWindup(1);
    const attacks = events.filter((e) => e.type === 'enemy_attack').length;
    const gap = Math.min(520, Math.max(260, 2100 / Math.max(1, attacks)));
    for (const e of events) {
      if (e.type === 'enemy_attack') {
        await this.enemyStrike(e);
        await wait(gap);
      } else {
        const hold = this.handle(e);
        if (hold) await wait(hold);
      }
    }
    this.vfx.endCharges(new Set(), false);
  }

  private async enemyStrike(e: GameEvent) {
    const cin = this.catalog.balance.cinematics;
    const part = this.part(e.part);
    const from = this.kaiju.partPos(e.part);
    this.kaiju.playStrike();
    this.hud.feed(`<b>${part?.name ?? 'KAIJU'}</b> ⚔ ${e.damage}${e.pierce ? ' PIERCE' : ''}${e.evaded ? ' (evaded)' : ''}`, 'enemy');
    await wait(150);
    const chest = this.chest();
    const heavy = e.damage >= cin.heavy_hit_damage;
    if (heavy) this.vfx.beam(from, chest, 0xff4a2a, 0.9, 0.45);
    else this.vfx.tracer(from, chest, 0xff5a3a, { dur: 0.12, arc: 1, size: 0.7 });
    this.vfx.slash(chest, 0xff4a2a, heavy ? 8 : 5.5);
    if (e.blocked > 0) {
      this.vfx.dome.ripple(from);
      const surface = chest.clone().add(from.clone().sub(chest).normalize().multiplyScalar(6.5));
      this.vfx.burst(surface, 0x7fd6ff, 36, 10, { life: 0.6 });
      this.vfx.ring(surface, 0x7fd6ff, 7, 0.45);
      this.popup(surface, `BLOCK ${e.blocked}`, 'shield');
      if (e.hull_damage <= 0) this.audio.shield();
    }
    if (e.hull_damage > 0) {
      const power = Math.min(1, e.hull_damage / cin.heavy_hit_damage);
      this.hud.flash('rgba(255,30,10,0.4)', 420);
      this.director.shake(0.5 + power * 0.5);
      this.vfx.burst(chest, 0xff7a2a, 70, 13, { life: 0.9 });
      this.vfx.puff(chest, 0x2a2420, 6, 3);
      this.vfx.flash(chest, 0xff3a1a, 120, 0.4);
      this.audio.hullHit(power);
      this.time.hitstop(80 + 60 * power);
      this.stats.hitstops++;
    } else {
      this.director.shake(0.22);
    }
    if (e.evaded) this.popup(chest.clone().add(new THREE.Vector3(0, 3, 0)), 'EVADED ½', 'status');
  }

  private async playSync(events: GameEvent[]) {
    const e0 = events[0];
    this.stats.syncs++;
    this.director.cut('sync_lock', 1.0, undefined, true);
    this.time.burst(1, 2400);
    this.audio.syncBeam();
    this.titan.playAttack('cast');
    this.hud.title('SYNC FINISHER', e0.cascade ? 'CASCADE ×1.5' : 'ALL STATIONS', 2200, 'violet');
    const chest = this.chest();
    for (let i = 0; i < 6; i++) {
      const from = this.titan.randomAnchor();
      this.vfx.tracer(from.add(new THREE.Vector3(0, 0, 0)), chest, this.glow, { dur: 0.4, arc: 2, side: (Math.random() - 0.5) * 6, delay: i * 0.04, size: 0.6 });
    }
    await wait(480);
    this.director.cut('climax_wide', 1.9, undefined, true);
    const core = this.kaiju.corePos();
    this.vfx.beam(chest, core, this.glow, 2.8, 1.3);
    for (const s of ['socket_weapon_r', 'socket_weapon_l', 'socket_station_artillery', 'socket_station_bridge']) this.vfx.beam(this.titan.anchor(s), core, 0xffffff, 0.6, 1.0);
    this.bloomSurge = 1;
    this.hud.flash('#ffffff', 800);
    this.vfx.ring(core, this.glow, 30, 1.0);
    this.vfx.ring(core, 0xffffff, 18, 0.6);
    this.vfx.ring(core.clone().setY(0.3), this.glow, 40, 1.2, true);
    this.vfx.burst(core, this.glow, 260, 22, { life: 1.6, size: 0.35 });
    this.vfx.flash(core, this.glow, 400, 0.9);
    this.time.hitstop(160);
    this.stats.hitstops++;
    this.director.shake(1);
    this.popup(core, `SYNC ${e0.damage}`, 'sync');
    this.hud.feed(`<b>SYNC FINISHER</b> — ${e0.damage} to the Core${e0.jams_cleansed ? `, ${e0.jams_cleansed} jams cleansed` : ''}`, 'sync');
    if (this.view) {
      this.view.sync = 0;
      this.view.sync_ready = false;
    }
    let hold = 0;
    for (const e of events.slice(1)) hold = Math.max(hold, this.handle(e) ?? 0);
    await wait(1200);
    if (hold) await wait(hold);
  }

  /** Apply one event to the display state and fire its effects. Returns ms to hold, if any. */
  private handle(e: GameEvent): number | void {
    const v = this.view;
    if (!v) return;
    const k = v.kaiju;
    const cin = this.catalog.balance.cinematics;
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
        this.hud.title(w?.name ?? `WAVE ${e.wave + 1}`, `WAVE ${e.wave + 1} · ${(w?.class ?? '').toUpperCase()}`, 2800, 'red');
        this.audio.roar(1);
        this.stormK = 0;
        return 600;
      }
      case 'turn_started':
        v.wave_turn = e.wave_turn;
        this.lastTick = -1;
        this.kaiju.setWindup(0);
        return;
      case 'damage_dealt': {
        const pos = this.targetPos(e.part);
        const big = e.amount >= cin.heavy_hit_damage || e.toppled;
        if (e.amount > 0) {
          this.popup(pos, `${e.amount}`, big ? 'dmg big' : 'dmg');
          this.vfx.burst(pos, e.source === 'sync' ? this.glow : 0xffb060, 14 + e.amount * 5, 7 + e.amount * 0.6, { life: 0.8 });
          this.kaiju.hit(e.part ?? null);
        }
        if (k) {
          k.core_hp = e.core_hp;
          const p = e.part != null ? this.part(e.part) : undefined;
          if (p) p.hp = e.part_hp;
        }
        return;
      }
      case 'part_broken': {
        // Shatter cam: 1.2s zoom on the limb as the Sculta part mesh tears free.
        const p = this.part(e.part);
        const pos = this.kaiju.breakPart(e.part, this.titan.group.position) ?? this.kaiju.partPos(e.part);
        if (p) {
          p.broken = true;
          p.hp = 0;
          p.intent = null;
        }
        this.stats.partBreaks++;
        this.director.cut('target_part_zoom', 1.2, pos, true);
        this.time.hitstop(cin.hitstop_break_ms);
        this.time.burst(0.5, 1200 + cin.hitstop_break_ms);
        this.director.shake(1);
        this.vfx.burst(pos, 0xff7a1a, 180, 16, { life: 1.6, size: 0.3 });
        this.vfx.burst(pos, 0xffe2a0, 60, 9, { life: 0.8 });
        this.vfx.ring(pos, 0xffb060, 16, 0.7);
        this.vfx.flash(pos, 0xff8a2a, 260, 0.6);
        this.vfx.puff(pos, 0x221a16, 10, 3.5);
        this.vfx.endCharges(new Set(k?.parts.filter((x) => x.index !== e.part).map((x) => x.index) ?? []), true);
        this.audio.partBreak();
        this.popup(pos, 'BREAK!', 'break');
        this.hud.feed(`<b>${this.name(e.by)}</b> BROKE <i>${p?.name ?? 'a part'}</i>${e.canceled_damage ? ` — ${e.canceled_damage} dmg cancelled` : ''}${e.salvage ? ' · SALVAGE' : ''}`, 'gold');
        return 1200;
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
          this.vfx.dome.ripple(this.kaiju.corePos());
          this.popup(this.chest().add(new THREE.Vector3(0, 3.5, 0)), `+${e.delta} SHIELD`, 'shield');
        }
        return;
      case 'heat_changed':
        v.heat = e.heat;
        v.in_redline = v.heat >= v.redline_threshold;
        if (e.delta <= -2) this.vfx.puff(this.titan.anchor('socket_dorsal'), 0xd6ecff, 6, 2.4, 3.5);
        return;
      case 'redline_entered':
        this.audio.redline();
        this.popup(this.chest().add(new THREE.Vector3(0, 5, 0)), 'REDLINE +2', 'hull');
        this.hud.feed(`<b>${this.name(e.pilot)}</b> pushed the reactor into <b style="color:#ff6a4a">REDLINE</b>`, 'enemy');
        this.vfx.burst(this.titan.anchor('socket_dorsal'), 0xff3a1a, 60, 8, { up: 5, life: 1.2 });
        return;
      case 'lock_on_applied': {
        const p = this.part(e.part);
        if (p) p.lock_on = e.total;
        this.popup(this.kaiju.partPos(e.part), '◎ LOCK-ON', 'status');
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
        const pos = this.kaiju.partPos(e.part);
        this.popup(pos, 'TOPPLED!', 'topple');
        this.vfx.ring(pos, 0xffd257, 12, 0.6);
        this.director.shake(0.5);
        this.audio.impact(0.7);
        this.hud.feed(`<i>${p?.name ?? 'Part'}</i> TOPPLED — takes +50%`, 'gold');
        return;
      }
      case 'part_marked': {
        const p = this.part(e.part);
        if (p) p.marked = true;
        return;
      }
      case 'energy_changed':
        if (e.from != null && e.from !== e.pilot) {
          this.vfx.tracer(this.stationSocket(e.from), this.stationSocket(e.pilot), 0x7fe0ff, { dur: 0.25, arc: 3, size: 0.5 });
          this.hud.feed(`<b>${this.name(e.from)}</b> ⚡ → <b>${this.name(e.pilot)}</b>`);
        }
        return;
      case 'card_flicked':
        this.vfx.tracer(this.stationSocket(e.from), this.stationSocket(e.to), this.glow, { dur: 0.28, arc: 4, size: 0.65 });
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
        v.sync_ready = true;
        this.audio.syncReady();
        this.director.cut('sync_lock', 2.4, undefined, false);
        this.hud.title('SYNC READY', 'HOLD TO FIRE', 1800, 'violet');
        this.vfx.ring(this.chest(), 0xe19bff, 16, 0.9);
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
      case 'perfect_block': {
        this.stats.perfectBlocks++;
        const c = this.chest();
        this.hud.flash('rgba(255,210,80,0.55)', 700);
        this.vfx.ring(c, 0xffd866, 30, 1.0);
        this.vfx.ring(c.clone().setY(0.3), 0xffd866, 44, 1.2, true);
        this.vfx.burst(c, 0xffe9a8, 160, 18, { life: 1.2, gravity: 0 });
        this.vfx.flash(c, 0xffd866, 320, 0.8);
        this.vfx.dome.ripple(this.kaiju.corePos());
        this.audio.perfectBlock();
        this.time.hitstop(140);
        this.stats.hitstops++;
        this.director.shake(0.6);
        this.popup(c.clone().add(new THREE.Vector3(0, 4, 0)), 'PERFECT BLOCK', 'gold');
        this.hud.feed(`<b>PERFECT BLOCK</b> — ${e.shield_before} shield vs ${e.incoming} incoming · +1 Energy, +Sync`, 'gold');
        return 500;
      }
      case 'phase2_triggered':
        if (k) k.phase2 = true;
        this.stormK = 1;
        this.kaiju.setEnraged(true);
        this.audio.roar(1);
        this.audio.emp();
        this.director.cut('target_part_zoom', 1.6, this.kaiju.corePos(), true);
        this.director.shake(0.9);
        this.time.burst(0.7, 1600);
        this.vfx.ring(this.kaiju.corePos(), 0xff2412, 34, 1.2);
        this.vfx.ring(this.kaiju.corePos().setY(0.3), 0xff2412, 50, 1.5, true);
        this.hud.flash('rgba(255,20,10,0.5)', 900);
        this.hud.title('PHASE 2', 'EMP ROAR', 2400, 'red');
        return 1500;
      case 'wave_cleared': {
        this.kaiju.playDeath();
        this.time.burst(0.6, 2600);
        this.director.cut('target_part_zoom', 2.6, this.kaiju.corePos(), true);
        this.audio.roar(1);
        this.audio.partBreak();
        const core = this.kaiju.corePos();
        for (let i = 0; i < 6; i++) {
          setTimeout(() => {
            const p = core.clone().add(new THREE.Vector3((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6));
            this.vfx.burst(p, 0xff8a2a, 90, 14, { life: 1.4 });
            this.vfx.ring(p, 0xffb060, 12, 0.6);
            this.vfx.flash(p, 0xff8a2a, 200, 0.5);
            this.director.shake(0.5);
            this.audio.impact(0.8);
          }, i * 340);
        }
        this.vfx.endCharges(new Set(), true);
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
    const scale = this.time.update(dtReal);
    const dtAction = this.time.frozen ? 0 : dtReal;
    const dtScene = dtReal * scale;
    const v = this.view;
    const combat = !!v && (v.phase === 'combat_turn' || v.phase === 'turn_climax');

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

    this.kaiju.group.visible = !!v && (combat || v.phase === 'defeat') && !!v.kaiju && this.kaiju.id === v.kaiju.id;
    this.titan.update(dtAction, dtScene);
    this.kaiju.update(dtAction, dtScene);

    if (v) {
      // Shield dome + charge orbs + battle damage ambience.
      this.vfx.dome.set(combat ? v.shield : 0, v.incoming_total, v.perfect_block_ready);
      const keep = new Set<number>();
      if (v.phase === 'combat_turn' && v.kaiju && this.kaiju.id === v.kaiju.id) {
        const p = this.timer.total_ms > 0 && remaining !== null ? 1 - remaining / this.timer.total_ms : 0;
        const heavy = this.catalog.balance.cinematics.heavy_hit_damage * 2;
        for (const part of v.kaiju.parts) {
          if (part.broken || !part.intent) continue;
          const level = part.intent.charge ? 0.3 + 0.7 * p : Math.min(1, part.intent.damage / heavy) * (0.15 + 0.5 * p);
          if (level < 0.05) continue;
          keep.add(part.index);
          this.vfx.charge(part.index, this.kaiju.partPos(part.index), level, part.intent.charge ? this.mood.rim : 0xff5a2a);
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
    }
    this.applyMood(dtReal);

    this.vfx.update(dtAction, dtScene);
    this.director.update(dtReal, dtScene, { titan: this.titan.group.position, kaiju: this.kaiju.group.position, kaijuHeight: this.kaiju.height });
    this.sky.position.copy(this.camera.position);
    this.vfx.setViewport(this.renderer.domElement.height, this.camera.fov);
    this.audio.setTimeScale(scale, combat);

    this.bloomSurge = Math.max(0, this.bloomSurge - dtReal * 0.9);
    this.bloom.strength = 0.55 + this.bloomSurge * 2.2 + this.redK * 0.15;

    if (v) {
      this.hud.update(v, remaining, this.timer.paused, this.connected, this.serverPhase);
      if (combat && v.kaiju && this.kaiju.id === v.kaiju.id) {
        const w = this.root.clientWidth;
        const h = this.root.clientHeight;
        this.hud.placeParts(
          v.kaiju.parts.map((p) => {
            const pos = this.kaiju.partPos(p.index).add(new THREE.Vector3(0, 1.6, 0)).project(this.camera);
            return { index: p.index, x: Math.min(w * 0.94, Math.max(w * 0.06, (pos.x * 0.5 + 0.5) * w)), y: Math.max(h * 0.44, (-pos.y * 0.5 + 0.5) * h), visible: pos.z < 1 && Math.abs(pos.x) < 1.1 && Math.abs(pos.y) < 1.1 };
          }),
        );
      }
    }
    this.hud.setLoading(this.loads > 0 ? 'LOADING SCULTA ASSETS…' : null);
    this.composer.render();
  }
}

function damageLevel(v: TvStateView, catalog: Catalog): number {
  if (v.max_hull <= 0 || v.phase === 'lobby') return 0;
  const pct = (100 * v.hull) / v.max_hull;
  const [hi, lo] = catalog.balance.hull_damage_thresholds_pct as number[];
  return pct < lo ? 1 : pct < hi ? 0.5 : 0;
}

async function boot() {
  const root = document.getElementById('app')!;
  const fatal = (html: string) => (root.innerHTML = `<div class="hud"><div class="fatal">${html}</div></div>`);
  try {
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


