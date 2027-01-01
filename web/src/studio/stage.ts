import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { ScultaAssetLoader } from '../assets/ScultaAssetLoader';
import { livery } from '../shared/liveries';
import type { Catalog, KaijuView, TitanAppearance } from '../shared/protocol';
import { ClipSampler, mirrorName, PLAIN, type AnimClip, type BoneKey, type DeformDefinition } from '../tv/animation/Clip';
import { CustomClipPlayer, POSTURE, postureOf, putClip } from '../tv/animation/CustomClipPlayer';
import { compileZone, installMorphs, nativeMorphs, setMorph } from '../tv/animation/Deform';
import { raidSeat } from '../tv/director';
import { MOODS } from '../tv/moods';
import { makePaint } from '../tv/paint';
import { KaijuRig, TitanRig } from '../tv/rig';
import { CLEAR } from '../tv/standoff';
import { cloneMeshyCharacter, MESHY_BODIES, resetPose, STATION_MECHS, type MeshyCharacter } from '../tv/skeletal';
import { makeSky, skyUniforms } from '../tv/storm';
import { applyPosture, type Posture } from '../tv/animation/Posture';
import { limbOf, reach } from './limb';
import { builtIn, carriageAt, type Built } from './builtin';
import { keyAt, quatOf, round } from './doc';

export interface ModelInfo { id: string; name: string; mech: boolean }
type Bench = NonNullable<KaijuRig['bench']>;
export interface Shown { skeleton: boolean; joints: boolean; onion: boolean; dummy: boolean; grid: boolean; harbor: boolean; pin: boolean }

const PICK_PX = 16;
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3();

export class StudioStage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(35, 1, 0.1, 700);
  readonly orbit: OrbitControls;
  readonly gizmo: TransformControls;
  shown: Shown = { skeleton: true, joints: true, onion: false, dummy: true, grid: true, harbor: true, pin: true };
  model: ModelInfo | null = null;
  bench: Bench | null = null;
  private rig: KaijuRig | TitanRig | null = null;
  private loader: ScultaAssetLoader;
  private lit = new THREE.Group();
  private plain = new THREE.Group();
  private sky: THREE.Mesh;
  private env: THREE.Texture | null = null;
  private helpers = new THREE.Group();
  private bones: THREE.SkeletonHelper | null = null;
  private dots = new THREE.Group();
  private dummy: THREE.Object3D | null = null;
  private box = new THREE.Box3Helper(new THREE.Box3(), 0x46d5e8);
  private ghosts: { char: MeshyCharacter; mat: THREE.MeshBasicMaterial }[] = [];
  private zoneShape: THREE.LineSegments | null = null;
  private zoneMirror: THREE.LineSegments | null = null;
  private tint: THREE.SkinnedMesh | null = null;
  private stance = new Map<string, BoneKey>();
  private stanceP = new Map<string, { q: THREE.Quaternion; p: THREE.Vector3 }>();
  private clip: AnimClip | null = null;
  private sampler: ClipSampler | null = null;
  private exact: ClipSampler | null = null;
  private player: CustomClipPlayer | null = null;
  private clock = new THREE.Clock();
  private frozen = 0;
  private stamp = '';
  private built = new Map<string, Built | null>();
  private plainFeet: { sag: number; drop: number } | null = null;
  /** Test weights from the Deform tab's sliders. */
  test = new Map<string, number>();
  time = 0;
  playing = false;
  speed = 1;
  bone: string | null = null;
  zone: number | null = null;
  /** Bind pose, to place zones on. */
  rest = false;
  placing = false;
  symmetry = true;
  preview: { t: number; stage: number } | null = null;
  /** Someone is acting it out right now: poses the body over its stance, and says how far off the ground it is. */
  live: ((char: MeshyCharacter) => number) | null = null;
  readonly stats = { frames: 0, fps: 0 };
  onTime: () => void = () => undefined;
  onPick: (bone: string | null) => void = () => undefined;
  onPose: (keys: Record<string, BoneKey>, what: string) => void = () => undefined;
  onZone: (center: [number, number, number]) => void = () => undefined;
  onPlace: (center: [number, number, number], bone: string) => void = () => undefined;
  onCue: (text: string) => void = () => undefined;

  constructor(private canvas: HTMLCanvasElement, private catalog: Catalog) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.loader = new ScultaAssetLoader(catalog.manifest);
    this.orbit = new OrbitControls(this.camera, canvas);
    this.orbit.enableDamping = true;
    this.orbit.maxDistance = 120;
    this.gizmo = new TransformControls(this.camera, canvas);
    this.gizmo.setMode('rotate');
    this.gizmo.setSpace('local');
    this.gizmo.setSize(0.8);
    this.gizmo.addEventListener('dragging-changed', (e) => this.drag(!!e.value));
    this.gizmo.addEventListener('objectChange', () => this.dragged());

    const mood = MOODS.harbor_dusk, u = skyUniforms();
    u.uTop.value.set(mood.top);
    u.uHorizon.value.set(mood.horizon);
    this.sky = makeSky(u);
    // The harbor's light, lamp for lamp, a stop brighter: this is a workbench.
    const lamp = (hex: number, i: number, x: number, y: number, z: number) => {
      const l = new THREE.DirectionalLight(hex, i);
      l.position.set(x, y, z);
      this.lit.add(l);
      return l;
    };
    const sun = lamp(mood.sun, mood.sunI * 1.3, -14, 26, 18);
    sun.castShadow = true;
    sun.shadow.mapSize.setScalar(2048);
    Object.assign(sun.shadow.camera, { left: -22, right: 22, top: 22, bottom: -22, near: 1, far: 90 });
    sun.shadow.normalBias = 0.05;
    lamp(mood.horizon, 5, 10, 12, -22);
    lamp(mood.titanRim, 1.1, -22, 9, -6);
    lamp(0xfff1e0, 1.1, 4, 10, 30);
    this.lit.add(new THREE.HemisphereLight(new THREE.Color(mood.horizon).lerp(new THREE.Color(0xffffff), 0.35), mood.bounce, mood.ambient * 1.5));
    this.plain.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 2.4));
    const even = new THREE.DirectionalLight(0xffffff, 1.6);
    even.position.set(8, 18, 20);
    this.plain.add(even);
    const pm = new THREE.PMREMGenerator(this.renderer), room = new THREE.Scene();
    room.add(this.sky.clone());
    const card = new THREE.Mesh(new THREE.PlaneGeometry(90, 90), new THREE.MeshBasicMaterial({ color: new THREE.Color(mood.sun).multiplyScalar(6), side: THREE.DoubleSide }));
    card.position.set(-60, 110, 80);
    card.lookAt(0, 0, 0);
    room.add(card);
    this.env = pm.fromScene(room, 0.03, 1, 500).texture;
    pm.dispose();
    const deck = new THREE.Mesh(new THREE.CircleGeometry(60, 64), new THREE.MeshStandardMaterial({ color: 0x232a33, roughness: 0.9 }));
    deck.rotation.x = -Math.PI / 2;
    deck.receiveShadow = true;
    // One square is one world unit: eight metres.
    const grid = new THREE.GridHelper(60, 60, 0x5a7390, 0x2f3c4b);
    grid.position.y = 0.01;
    this.helpers.add(grid, this.box);
    (this.box.material as THREE.LineBasicMaterial).transparent = true;
    (this.box.material as THREE.LineBasicMaterial).opacity = 0.4;
    this.scene.add(this.sky, this.lit, this.plain, deck, this.handle, this.helpers, this.dots, this.gizmo.getHelper());
    this.camera.position.set(-16, 9, 24);
    this.orbit.target.set(0, 5.5, 0);

    let down = [0, 0];
    canvas.addEventListener('pointerdown', (e) => (down = [e.clientX, e.clientY]));
    canvas.addEventListener('pointerup', (e) => {
      if (Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4 && e.button === 0 && !this.dragging) this.click(e);
    });
    this.renderer.setAnimationLoop(() => this.frame());
    this.show({});
  }

  models(): ModelInfo[] {
    const m = this.catalog.stations.stations.filter((s) => STATION_MECHS[s.id]).map((s) => ({ id: s.id, name: s.name, mech: true }));
    return [...this.catalog.waves.map((w) => ({ id: w.id, name: w.name, mech: false })), ...m];
  }

  private look(): TitanAppearance {
    const c = this.catalog.cosmetics, d = c.defaults;
    return { name: c.default_name, chassis_id: d.chassis_id, head_crest: d.head_crest, dorsal_mount: d.dorsal_mount, color_palette: { primary_tint: d.primary_tint, secondary_tint: d.secondary_tint, glow: d.glow, finish: d.finish }, station_weapons: {}, visual_attachments: [], unlocked_trophies: [], evolution_tiers: [] } as unknown as TitanAppearance;
  }
  private kaijuView(id: string): KaijuView {
    const wave = this.catalog.waves.findIndex((w) => w.id === id), w = this.catalog.waves[wave];
    return {
      strain: null, wave, id: w.id, rig: w.rig, name: w.name, class: w.class, asset_id: w.asset_id, scale: w.scale, albedo_tint: w.albedo_tint, emissive_color: w.emissive_color, emissive_boost: w.emissive_boost,
      arena_id: w.arena.id, arena_asset_id: w.arena.asset_id, weather: w.arena.weather, lighting: w.arena.lighting, phase2: false, core_exposed: false, dead: false,
      parts: w.parts.map((p, i) => ({ index: i, id: p.id, name: p.name, socket: p.socket, asset_id: p.asset_id, active: p.active !== false, broken: false, salvage: !!p.salvage })),
    } as KaijuView;
  }

  /** Bring a body in as the game would, then keep the game's own motion out of it. */
  async load(m: ModelInfo) {
    this.stopAll();
    this.gizmo.detach();
    this.bench = null;
    this.built.clear();
    this.plainFeet = null;
    this.player?.dispose();
    this.player = null;
    for (const g of this.ghosts) g.char.root.removeFromParent();
    this.ghosts = [];
    this.tint?.removeFromParent();
    this.tint = null;
    this.bones?.removeFromParent();
    this.bones = null;
    if (this.rig) this.scene.remove(this.rig.group);
    if (this.dummy) this.scene.remove(this.dummy);
    this.dummy = null;
    const mood = MOODS.harbor_dusk;
    let spec, seat = { mech: 4 }, own: { h: number; view: KaijuView | null };
    if (m.mech) {
      const rig = new TitanRig(this.loader, this.catalog, m.id, livery(m.id, 'default'));
      rig.setPaint(makePaint(livery(m.id, 'default').ui, 0x141d2c));
      await rig.apply(this.look(), [m.id]);
      rig.group.rotation.y = Math.PI / 2;
      rig.setGuard(1);
      this.rig = rig;
      spec = STATION_MECHS[m.id];
      own = { h: 10, view: null };
    } else {
      const rig = new KaijuRig(this.loader, this.scene), view = this.kaijuView(m.id);
      rig.setPaint(makePaint(mood.kaijuRim, mood.shadow));
      // With the pieces the game breaks off it, cut from its own hide; without them it would get the stand-ins.
      await rig.build(view, this.catalog.waves[view.wave].breakable_mesh_map ?? undefined);
      this.rig = rig;
      spec = MESHY_BODIES[view.asset_id];
      own = { h: rig.height, view };
      seat = raidSeat(rig.height, rig.width, rig.reach, 16 / 9, rig.outline(-Math.PI / 2));
    }
    this.scene.add(this.rig.group);
    const bench = this.rig.bench;
    if (!bench) throw new Error(`${m.name} has no skeleton to pose`);
    this.model = m;
    this.bench = bench;
    this.takeStance();
    this.player = new CustomClipPlayer(bench.char, m.id);
    this.player.onCue = (c, h) => (c && this.onCue(c), h && (this.frozen = Math.min(0.4, h)));
    // Ghosts and the joint overlay share this body's space.
    for (const color of [0x4aa8ff, 0xffa347]) {
      const char = await cloneMeshyCharacter(spec);
      const mat = new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.07, depthWrite: false });
      char.root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) (mesh.material = mat), (mesh.castShadow = false);
      });
      char.root.visible = false;
      bench.char.root.parent!.add(char.root);
      char.root.position.copy(bench.char.root.position);
      this.ghosts.push({ char, mat });
    }
    this.bones = new THREE.SkeletonHelper(bench.char.root);
    const bm = this.bones.material as THREE.LineBasicMaterial;
    Object.assign(bm, { depthTest: false, transparent: true, opacity: 0.65, toneMapped: false });
    this.bones.renderOrder = 20;
    this.scene.add(this.bones);
    this.makeDots();
    await this.makeDummy(m, own, seat);
    this.stamp = '';
    this.setClip(this.clip);
    this.show({});
    this.frameUp();
  }
  frameUp() {
    const b = this.bounds(), c = b.getCenter(new THREE.Vector3()), r = b.getSize(new THREE.Vector3()).length();
    this.orbit.target.copy(c);
    this.camera.position.copy(c).add(new THREE.Vector3(this.model?.mech ? 0.7 : -0.7, 0.22, 0.75).normalize().multiplyScalar(r * 1.45));
  }
  private skin() {
    return this.bench!.char.skinned;
  }
  private bounds() {
    return new THREE.Box3().setFromObject(this.skin(), true);
  }
  /** Something of the other kind, at the distance and size it has in a fight. */
  private async makeDummy(m: ModelInfo, own: { h: number; view: KaijuView | null }, seat: { mech: number }) {
    let spec, h = seat.mech;
    if (m.mech) {
      const w = this.catalog.waves[0], far = raidSeat(12.5 * w.scale, 9, 6);
      spec = MESHY_BODIES[w.asset_id];
      const k = 10 / far.mech;
      h = spec.height * w.scale * k;
    } else spec = STATION_MECHS.aegis;
    const char = await cloneMeshyCharacter(spec), g = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: 0x6d8299, transparent: true, opacity: 0.28, depthWrite: false });
    char.root.traverse((o) => ((o as THREE.Mesh).isMesh ? (((o as THREE.Mesh).material = mat), (o.castShadow = false)) : 0));
    const arm = (n: string, s: number) => char.bones.get(n)?.rotateX(s);
    if (!char.spec.bones) arm('LeftArm', 1.1), arm('RightArm', 1.1);
    g.add(char.root);
    g.scale.setScalar(h / spec.height);
    g.rotation.y = m.mech ? -Math.PI / 2 : Math.PI / 2;
    // Where a blow lands: the two bodies all but touching, as the stand-off leaves them.
    this.poseBase();
    this.bench!.char.root.updateMatrixWorld(true);
    this.tip(this.bench!.char);
    this.bench!.char.root.updateMatrixWorld(true);
    const me = this.bounds();
    g.updateMatrixWorld(true);
    const it = new THREE.Box3().setFromObject(char.skinned, true), air = CLEAR * (m.mech ? 2.4 : 1);
    g.position.x = m.mech ? me.max.x - it.min.x + air : me.min.x - it.max.x - air;
    this.edge = m.mech ? me.max.x + air : me.min.x - air;
    this.dummy = g;
    this.scene.add(g);
  }
  private makeDots() {
    this.dots.clear();
    const geo = new THREE.SphereGeometry(1, 10, 8);
    for (const n of this.bench!.char.bones.keys()) {
      const d = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x7fe3ff, depthTest: false, transparent: true, opacity: 0.9, toneMapped: false }));
      d.name = n;
      d.renderOrder = 21;
      this.dots.add(d);
    }
  }

  /** The motion the game gives this model where nobody has made a clip, as one that can be edited. */
  builtIn(name: string): AnimClip | null {
    return structuredClone(this.game(name)?.clip ?? null);
  }
  private game(name: string): Built | null {
    if (!this.bench || !this.rig || !this.model) return null;
    let b = this.built.get(name);
    if (b === undefined) {
      const { ik } = this.bench, mech = this.model.mech;
      if (ik) this.plainFeet ??= { sag: ik.sag, drop: ik.maxDrop };
      const aim = this.dummy ? new THREE.Box3().setFromObject(this.dummy).getCenter(new THREE.Vector3()) : new THREE.Vector3(mech ? 10 : -10, 6, 0);
      b = builtIn(this.rig, this.model.id, name, aim, this.stanceOf);
      this.built.set(name, b);
      this.carry(null);
      for (const x of this.bench.char.bones.values()) x.scale.setScalar(1);
      this.poseBase();
      ik?.reset();
      this.bench.follow();
    }
    return b;
  }
  private carried = false;
  /** Hips and feet as the rig has them at this point of its own motion; null puts them back. */
  private carry(t: number | null, c = this.clip) {
    const b = t !== null && c?.fromGame && c.modelId === this.model?.id ? this.game(c.clipName) : null, ik = this.bench?.ik, pivot = this.rig?.pivot;
    if (!pivot || (!b && !this.carried && t !== null)) return;
    const k = b ? carriageAt(b, c!, t!) : null;
    pivot.position.set(k?.x ?? 0, k?.y ?? 0, k?.z ?? 0);
    pivot.rotation.set(0, k?.yaw ?? 0, 0);
    pivot.scale.setScalar(1);
    if (ik) {
      ik.sag = k?.sag ?? this.plainFeet?.sag ?? 0;
      ik.maxDrop = k?.drop ?? this.plainFeet?.drop ?? ik.maxDrop;
      ik.aloft = k?.aloft ?? 0;
      ik.carry.copy(pivot.position);
      const s = k?.stance ?? [0, 0, 0, 0];
      ik.stance.Left.set(s[0], s[1]);
      ik.stance.Right.set(s[2], s[3]);
      if (!!b !== this.carried) ik.reset();
    }
    this.carried = !!b;
  }

  /** The pose every joint has while no key says otherwise: the game's own stance. */
  private takeStance() {
    const { char, skel } = this.bench!;
    skel.poseBase(char.clips.has('guard') ? 'guard' : 'idle', 0);
    this.stance.clear();
    for (const [n, b] of char.bones) {
      this.stanceP.set(n, { q: b.quaternion.clone(), p: b.position.clone() });
      const r = this.restOf(n)!, d = b.position.clone().sub(r.p);
      this.stance.set(n, { rotQuat: quatOf(b.quaternion), ...(d.lengthSq() > 1e-8 ? { posDelta: [round(d.x), round(d.y), round(d.z)] } : {}) });
    }
  }
  stanceOf = (bone: string): BoneKey => structuredClone(this.stance.get(bone) ?? { rotQuat: [0, 0, 0, 1] });
  private restOf(bone: string) {
    const b = this.bench!.char.bones.get(bone);
    return this.bench!.char.rest.find((r) => r.bone === b) ?? null;
  }
  restTurn = (bone: string) => this.restOf(bone)?.q ?? null;
  get boneNames() {
    return [...(this.bench?.char.bones.keys() ?? [])];
  }
  /** Parent → children, for the hierarchy panel. */
  tree(): { name: string; depth: number }[] {
    const out: { name: string; depth: number }[] = [], names = new Map([...(this.bench?.char.bones ?? [])].map(([n, b]) => [b as THREE.Object3D, n]));
    const walk = (o: THREE.Object3D, depth: number) => {
      const n = names.get(o);
      if (n) out.push({ name: n, depth });
      for (const c of o.children) walk(c, depth + (n ? 1 : 0));
    };
    if (this.bench) walk(this.bench.char.root, 0);
    return out;
  }
  get meshName() {
    return this.bench?.char.skinned.name ?? '';
  }
  get natives() {
    return this.bench ? nativeMorphs(this.bench.char.skinned) : [];
  }
  get bodyHeight() {
    return this.bench?.char.spec.height ?? 10;
  }

  setClip(c: AnimClip | null) {
    this.clip = c;
    if (!c) return;
    this.sampler = new ClipSampler(c);
    this.exact = new ClipSampler(c, { ...(c.transitionProfile ?? PLAIN), chainLagMs: PLAIN.chainLagMs });
    if (!this.bench || c.modelId !== this.model?.id) return;
    putClip(c);
    const stamp = JSON.stringify(c.deformDefinitions ?? []);
    if (stamp !== this.stamp) {
      this.stamp = stamp;
      installMorphs(this.bench.char, c.deformDefinitions ?? []);
      for (const g of this.ghosts) g.char.skinned.updateMorphTargets();
    }
    this.showZone();
  }
  select(bone: string | null) {
    this.bone = bone;
    this.attach();
  }
  selectZone(i: number | null) {
    this.zone = i;
    this.showZone();
    this.attach();
  }
  /** What pulling a joint moves: itself on its limb, or the hips and with them everything. */
  private pull(): { end: string; chain: string[] } | null {
    if (!this.bone || !this.bench) return null;
    const chain = this.bone === 'Hips' ? [] : limbOf(this.bench.char.bones, this.bone);
    return { end: chain.length ? this.bone : 'Hips', chain };
  }
  /** The feet are the game's business while they are pinned. */
  get footed() {
    return !!this.bone && /Leg|Foot|Toe/.test(this.bone) && this.shown.pin;
  }
  private handle = new THREE.Object3D();
  private attach() {
    if (this.playing || this.preview || this.live) return void this.gizmo.detach();
    if (this.rest) {
      if (this.zoneShape) (this.gizmo.setMode('translate'), this.gizmo.attach(this.zoneShape));
      else this.gizmo.detach();
      return;
    }
    const b = this.bone && this.bench?.char.bones.get(this.bone);
    if (b && this.footed) return void this.gizmo.detach();
    if (b && this.mode === 'translate') {
      // Never the joint itself: that would pull it out of its limb and the skin along with it.
      this.bench!.char.bones.get(this.pull()!.end)!.getWorldPosition(this.handle.position);
      this.handle.updateMatrixWorld();
      this.gizmo.attach(this.handle);
    } else if (b) this.gizmo.attach(b);
    else this.gizmo.detach();
  }
  setMode(mode: 'rotate' | 'translate') {
    this.mode = mode;
    if (this.rest) return;
    this.gizmo.setMode(mode);
    this.gizmo.setSpace(mode === 'translate' ? 'world' : this.space);
    this.attach();
  }
  private mode: 'rotate' | 'translate' = 'rotate';
  private space: 'local' | 'world' = 'local';
  setSpace(s: 'local' | 'world') {
    this.space = s;
    if (this.mode === 'rotate') this.gizmo.setSpace(s);
  }
  setRest(on: boolean) {
    this.rest = on;
    if (on) this.stopAll();
    this.showZone();
    if (!on) this.setMode(this.mode);
    this.attach();
  }
  show(s: Partial<Shown>) {
    Object.assign(this.shown, s);
    const v = this.shown;
    if (this.bones) this.bones.visible = v.skeleton;
    if (this.dummy) this.dummy.visible = v.dummy;
    this.helpers.visible = v.grid;
    this.lit.visible = this.sky.visible = v.harbor;
    this.plain.visible = !v.harbor;
    this.scene.environment = v.harbor ? this.env : null;
    this.scene.environmentIntensity = 0.9;
    this.scene.background = new THREE.Color(v.harbor ? 0x0d1824 : 0x4a525c);
    this.renderer.toneMappingExposure = v.harbor ? 1.25 : 1;
  }

  // ---------------------------------------------------------------- posing

  private dragging = false;
  private drag(on: boolean) {
    this.orbit.enabled = !on;
    if (on) {
      this.dragging = true;
      // The feet's solver has had its hands on the hips: grab the pose as it is keyed.
      if (!this.rest) {
        this.poseClip(this.time, true);
        this.grip = new Map([...this.bench!.char.bones].map(([n, b]) => [n, { q: b.quaternion.clone(), p: b.position.clone() }]));
        const end = this.mode === 'translate' && this.bone ? this.bench!.char.bones.get(this.pull()!.end)! : null;
        // From where the hand took hold: the solver had moved the hips a little.
        if (end) this.from.copy(end.getWorldPosition(_v)), this.held.copy(this.handle.position);
      }
      return;
    }
    this.dragging = false;
    if (this.rest) {
      if (this.zoneShape) this.onZone(this.zoneShape.position.toArray().map((x) => round(x, 3)) as [number, number, number]);
      return;
    }
    if (!this.bone) return;
    const pull = this.mode === 'translate' ? this.pull()! : null, keys: Record<string, BoneKey> = {};
    for (const n of pull ? (pull.chain.length ? pull.chain : ['Hips']) : [this.bone]) {
      keys[n] = this.read(n);
      const other = this.symmetry && mirrorName(n);
      if (other && this.bench!.char.bones.has(other)) keys[other] = this.read(other);
    }
    this.onPose(keys, pull ? `move ${pull.chain.length ? this.bone : 'the whole body'}` : `turn ${this.bone}`);
    this.attach();
  }
  private dragged() {
    if (this.rest || !this.bone) return;
    if (this.mode === 'translate') {
      const { bones } = this.bench!.char, { end, chain } = this.pull()!, e = bones.get(end)!, goal = new THREE.Vector3().subVectors(this.handle.position, this.held).add(this.from);
      // Each time from where it was taken hold of: nothing adds up on the way.
      for (const n of chain.length ? chain : ['Hips']) for (const m of [n, mirrorName(n)]) {
        const g = m && this.grip.get(m);
        if (g) bones.get(m!)!.quaternion.copy(g.q), bones.get(m!)!.position.copy(g.p);
      }
      this.bench!.char.root.updateMatrixWorld(true);
      if (chain.length) reach(chain.map((n) => bones.get(n)!), e, goal);
      else e.position.copy(e.parent!.worldToLocal(goal));
      this.bench!.char.root.updateMatrixWorld(true);
      if (this.symmetry) for (const n of [...chain].reverse()) this.mirror(n);
      return;
    }
    if (this.symmetry) this.mirror(this.bone);
  }
  private read(bone: string): BoneKey {
    // The posture lies over the pose: what is keyed is the joint without it.
    const b = this.bench!.char.bones.get(bone)!, o = this.over.get(bone), d = _v.copy(b.position).sub(this.restOf(bone)!.p);
    const q = _q.copy(b.quaternion);
    if (o) q.premultiply(_q2.copy(o.post.q).invert()).premultiply(o.pre.q), d.sub(o.post.p).add(o.pre.p);
    return { rotQuat: quatOf(q), ...(d.lengthSq() > 1e-8 ? { posDelta: [round(d.x), round(d.y), round(d.z)] as [number, number, number] } : {}) };
  }
  private grip = new Map<string, { q: THREE.Quaternion; p: THREE.Vector3 }>();
  private from = new THREE.Vector3();
  private held = new THREE.Vector3();
  /** Every joint before and after the posture was laid over the pose. */
  private over = new Map<string, { pre: { q: THREE.Quaternion; p: THREE.Vector3 }; post: { q: THREE.Quaternion; p: THREE.Vector3 } }>();
  /** How this Kaiju carries itself in every move. */
  get posture(): Posture | null {
    return this.model ? postureOf(this.model.id) : null;
  }
  setPosture(p: Posture) {
    if (!this.model) return;
    putClip({ modelId: this.model.id, clipName: POSTURE, duration: 1, loop: true, keyframes: [{ time: 0, bones: {} }], posture: p });
    this.bench?.ik?.reset();
    this.attach();
  }
  private tip(char: MeshyCharacter) {
    const p = this.posture, mine = char === this.bench!.char, take = () => new Map([...char.bones].map(([n, b]) => [n, { q: b.quaternion.clone(), p: b.position.clone() }]));
    if (mine) this.over.clear();
    if (!p || this.model!.mech) return;
    const pre = mine ? take() : null;
    applyPosture((n) => char.bones.get(n), this.rig!.pivot.getWorldQuaternion(new THREE.Quaternion()), p, (this.rig as KaijuRig).height);
    if (pre) for (const [n, post] of take()) this.over.set(n, { pre: pre.get(n)!, post });
  }
  /** Give the joint on the other side the same pose, seen in the mirror. */
  private mirror(bone: string) {
    const { char } = this.bench!, other = mirrorName(bone), a = char.bones.get(bone), b = other ? char.bones.get(other) : null;
    if (!a || !b || !other) return;
    const rootInv = char.root.getWorldQuaternion(new THREE.Quaternion()).invert();
    const bindA = this.bind(bone), bindB = this.bind(other);
    // How far it has turned from the bind pose, in the body's own space; then with left and right swapped.
    const turned = a.getWorldQuaternion(_q).premultiply(rootInv).multiply(bindA.clone().invert());
    const flip = new THREE.Quaternion(turned.x, -turned.y, -turned.z, turned.w).multiply(bindB);
    const parent = b.parent!.getWorldQuaternion(_q2).premultiply(rootInv);
    b.quaternion.copy(parent.invert().multiply(flip));
    const moved = _v.copy(a.position).sub(this.restOf(bone)!.p);
    if (moved.lengthSq() > 1e-10) {
      const pa = this.bindParent(bone), pb = this.bindParent(other);
      moved.applyQuaternion(pa);
      moved.x *= -1;
      b.position.copy(this.restOf(other)!.p).add(moved.applyQuaternion(pb.invert()));
    } else b.position.copy(this.restOf(other)!.p);
    b.updateMatrixWorld(true);
  }
  private bindQ = new WeakMap<MeshyCharacter, Map<string, THREE.Quaternion>>();
  private binds() {
    const { char } = this.bench!;
    let m = this.bindQ.get(char);
    if (!m) {
      const keep = [...char.bones.values()].map((b) => ({ b, q: b.quaternion.clone(), p: b.position.clone(), s: b.scale.clone() }));
      resetPose(char);
      const inv = char.root.getWorldQuaternion(new THREE.Quaternion()).invert();
      m = new Map();
      for (const [n, b] of char.bones) {
        m.set(n, b.getWorldQuaternion(new THREE.Quaternion()).premultiply(inv));
        m.set(`^${n}`, b.parent!.getWorldQuaternion(new THREE.Quaternion()).premultiply(inv));
      }
      for (const k of keep) k.b.quaternion.copy(k.q), k.b.position.copy(k.p), k.b.scale.copy(k.s);
      char.root.updateMatrixWorld(true);
      this.bindQ.set(char, m);
    }
    return m;
  }
  private bind(n: string) {
    return this.binds().get(n)!.clone();
  }
  private bindParent(n: string) {
    return this.binds().get(`^${n}`)!.clone();
  }

  private poseClip(t: number, exact: boolean, char = this.bench!.char) {
    const s = exact ? this.exact : this.sampler;
    for (const [n, b] of char.bones) {
      const st = this.stanceP.get(n);
      if (st) b.quaternion.copy(st.q), b.position.copy(st.p);
      b.scale.setScalar(1);
    }
    if (s && this.clip?.modelId === this.model?.id) for (const n of s.bones) {
      const b = char.bones.get(n), r = this.restOf(n);
      if (!b || !r) continue;
      s.rotation(n, t, b.quaternion);
      const d = s.offset(n, t, _v);
      if (d) b.position.copy(d.add(r.p));
    }
    char.root.updateMatrixWorld(true);
    this.tip(char);
    char.root.updateMatrixWorld(true);
  }
  private weights(t: number, s: ClipSampler | null) {
    const mesh = this.bench!.char.skinned;
    for (const n of Object.keys(mesh.morphTargetDictionary ?? {})) setMorph(mesh, n, this.test.get(n) ?? s?.weight(n, t) ?? 0);
  }

  // ---------------------------------------------------------------- zones

  private showZone() {
    this.zoneShape?.removeFromParent();
    this.zoneMirror?.removeFromParent();
    this.zoneShape?.geometry.dispose();
    this.zoneShape = this.zoneMirror = null;
    this.tint?.removeFromParent();
    this.tint?.geometry.dispose();
    this.tint = null;
    const d = this.zone !== null ? this.clip?.deformDefinitions?.[this.zone] : null;
    if (!d || !this.bench || !this.rest) return;
    const r = typeof d.radius === 'number' ? [d.radius, d.radius, d.radius] : d.radius;
    const base = d.shape === 'box' ? new THREE.BoxGeometry(2, 2, 2) : new THREE.SphereGeometry(1, 16, 10);
    const line = () => {
      const l = new THREE.LineSegments(new THREE.EdgesGeometry(base, 1), new THREE.LineBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.45, depthTest: false }));
      l.scale.set(r[0], r[1], r[2]);
      l.renderOrder = 22;
      // Next to the body, in the space the numbers are in.
      this.bench!.char.root.add(l);
      return l;
    };
    this.zoneShape = line();
    this.zoneShape.position.set(...d.center);
    if (d.mirror) (this.zoneMirror = line()), this.zoneMirror.position.set(-d.center[0], d.center[1], d.center[2]);
    this.paintMask(d);
  }
  /** What the zone holds, as a colour over the hide: yellow in the middle, out to nothing. */
  private paintMask(d: DeformDefinition) {
    const { char } = this.bench!, src = char.skinned.geometry, geo = new THREE.BufferGeometry();
    geo.index = (char.whole ?? src).index;
    for (const [k, a] of Object.entries(src.attributes)) if (k !== 'color') geo.setAttribute(k, a);
    const { mask } = compileZone(char, d), rgba = new Float32Array(mask.length * 4);
    for (let i = 0; i < mask.length; i++) rgba.set([1, 0.25 + 0.65 * mask[i], 0.05, mask[i] * 0.75], i * 4);
    geo.setAttribute('color', new THREE.BufferAttribute(rgba, 4));
    geo.morphAttributes = src.morphAttributes;
    geo.morphTargetsRelative = true;
    const m = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    m.bind(char.skinned.skeleton, char.skinned.bindMatrix);
    m.frustumCulled = false;
    m.morphTargetInfluences = char.skinned.morphTargetInfluences;
    m.morphTargetDictionary = char.skinned.morphTargetDictionary;
    char.skinned.parent!.add(m);
    m.position.copy(char.skinned.position);
    m.quaternion.copy(char.skinned.quaternion);
    m.scale.copy(char.skinned.scale);
    this.tint = m;
  }
  /** How many vertices a zone moves: nothing at all is a mistake worth pointing out. */
  zoneCount(d: DeformDefinition) {
    return this.bench ? compileZone(this.bench.char, d).mask.reduce((n, w) => n + (w > 0.01 ? 1 : 0), 0) : 0;
  }

  // ---------------------------------------------------------------- picking

  private click(e: PointerEvent) {
    if (!this.bench) return;
    const r = this.canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (this.placing || this.rest) {
      if (!this.placing) return;
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2((x / r.width) * 2 - 1, 1 - (y / r.height) * 2), this.camera);
      const hide = [this.bench.char.skinned, ...(this.bench.char.patches ?? [])];
      for (const m of hide) m.boundingSphere = m.boundingBox = null as never;
      const hit = ray.intersectObjects(hide, false)[0];
      if (!hit?.face) return;
      const mesh = hit.object as THREE.SkinnedMesh;
      const geo = mesh.geometry, p = geo.attributes.position, s = this.bench.char.scale;
      let near = hit.face.a, best = Infinity;
      for (const i of [hit.face.a, hit.face.b, hit.face.c]) {
        const d = mesh.localToWorld(mesh.getVertexPosition(i, _v)).distanceToSquared(hit.point);
        if (d < best) (best = d), (near = i);
      }
      let bone = 0, w = -1;
      for (let k = 0; k < 4; k++) if (geo.attributes.skinWeight.getComponent(near, k) > w) (w = geo.attributes.skinWeight.getComponent(near, k)), (bone = geo.attributes.skinIndex.getComponent(near, k));
      const b = mesh.skeleton.bones[bone], name = [...this.bench.char.bones].find(([, o]) => o === b)?.[0] ?? '';
      _v2.fromBufferAttribute(p, near);
      this.placing = false;
      this.onPlace([round(_v2.x * s, 3), round((_v2.y - geo.boundingBox!.min.y) * s, 3), round(_v2.z * s, 3)], name);
      return;
    }
    if (this.playing || this.preview || this.live) return;
    let near: string | null = null, best = PICK_PX;
    for (const [n, b] of this.bench.char.bones) {
      b.getWorldPosition(_v).project(this.camera);
      if (_v.z > 1) continue;
      const d = Math.hypot((_v.x * 0.5 + 0.5) * r.width - x, (0.5 - _v.y * 0.5) * r.height - y);
      if (d < best) (best = d), (near = n);
    }
    if (near) this.onPick(near);
  }

  // ---------------------------------------------------------------- playing

  play(on: boolean) {
    this.preview = null;
    this.playing = on && !!this.clip;
    if (on && this.rest) this.rest = false;
    if (on && this.clip && !this.clip.loop && this.time >= this.clip.duration - 0.01) this.time = 0;
    this.frozen = 0;
    this.bench?.ik?.reset();
    this.showZone();
    this.attach();
  }
  /** Hand the body to whoever is in front of the camera, or take it back. */
  act(f: StudioStage['live']) {
    if (f) this.stopAll(), this.gizmo.detach();
    this.live = f;
    const b = this.bench;
    if (b) {
      // The feet take their spots from the stance, not from whatever pose the body is in just now.
      this.carry(null);
      this.poseBase();
      b.char.root.updateMatrixWorld(true);
      this.tip(b.char);
      b.char.root.updateMatrixWorld(true);
      if (b.ik) (b.ik.hover = 0), b.ik.reset(), b.ik.solve(0);
    }
    if (!f) this.attach();
  }
  stopAll() {
    this.playing = false;
    this.preview = null;
    this.player?.clear();
  }
  seek(t: number) {
    this.time = t;
    this.attach();
  }
  /** Idle → wind-up → blow → hit flinch → idle, through the player the TV uses. */
  blend() {
    if (!this.player) return;
    this.play(false);
    this.rest = false;
    this.preview = { t: 0, stage: 0 };
    this.showZone();
    this.attach();
  }
  get previewing() {
    return !!this.preview;
  }
  playingClips() {
    return this.player?.playing() ?? [];
  }

  private frame() {
    const raw = Math.min(0.1, this.clock.getDelta());
    this.stats.frames++;
    this.stats.fps += (1 / Math.max(raw, 1e-3) - this.stats.fps) * 0.05;
    let dt = raw * this.speed;
    if (this.frozen > 0) {
      this.frozen -= dt;
      dt = 0;
    }
    if (this.bench && !this.dragging) this.step(dt, raw);
    const c = this.canvas, w = c.clientWidth, h = c.clientHeight;
    if (w && h && (c.width !== Math.floor(w * this.renderer.getPixelRatio()) || c.height !== Math.floor(h * this.renderer.getPixelRatio()))) {
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
    this.orbit.update();
    if (this.bench) this.overlay();
    this.sky.position.copy(this.camera.position);
    this.renderer.render(this.scene, this.camera);
  }
  private step(dt: number, raw: number) {
    const b = this.bench!, c = this.clip;
    if (this.live) {
      this.poseBase();
      const jump = this.live(b.char);
      b.char.root.updateMatrixWorld(true);
      this.tip(b.char);
      this.weights(0, null);
      this.carry(null);
      if (b.ik) (b.ik.free = 1), (b.ik.hover = jump), b.ik.solve(raw);
      b.char.root.updateMatrixWorld(true);
      b.follow();
      this.ghosts.forEach((g) => (g.char.root.visible = false));
      return;
    }
    if (this.preview) return this.blendStep(dt);
    if (this.playing && c && this.sampler) {
      const was = this.time;
      let now = was + dt;
      for (const k of this.sampler.passed(was - (was === 0 ? 1e-6 : 0), now)) {
        if (k.vfxCue) this.onCue(k.vfxCue);
        // Stop the picture on the very key.
        if (k.hitstopAt) (this.frozen = Math.min(0.4, k.hitstopAt)), (now = c.loop ? now : Math.min(now, k.time));
      }
      if (c.loop) now %= c.duration;
      else if (now >= c.duration + this.sampler.tail) (now = c.duration), (this.playing = false), this.attach();
      this.time = now;
      this.onTime();
    }
    if (this.rest) resetPose(b.char);
    else this.poseClip(this.time, !this.playing && !!(c && keyAt(c, this.time)));
    this.weights(this.time, this.rest ? null : this.sampler);
    this.carry(this.rest ? null : this.time);
    if (b.ik) (b.ik.free = c?.freeHips ? 1 : 0), (b.ik.hover = this.rest ? 0 : (this.sampler?.jump(this.time) ?? 0));
    if (this.shown.pin && !this.rest && b.ik) b.ik.solve(this.playing ? dt : raw);
    b.char.root.updateMatrixWorld(true);
    b.follow();
    this.poseGhosts();
  }
  private blendStep(dt: number) {
    const p = this.preview!, b = this.bench!, x = this.player!, was = p.t;
    p.t += dt;
    const at = (t: number, f: () => void) => was < t && p.t >= t && f();
    this.poseBase();
    const COIL = 0.7, HIT = COIL + 0.9;
    if (p.t >= 0.9 && p.t < HIT) x.coil(Math.min(1, (p.t - 0.9) / COIL));
    at(HIT, () => x.release(0.17));
    at(HIT + 1.1, () => x.play('flinch'));
    if (p.t > HIT + 3 && !x.active) (this.preview = null), this.attach(), this.onTime();
    x.update(dt);
    x.applyBase();
    x.applyOver();
    this.tip(b.char);
    const on = x.playing().filter((y) => y.clip === this.clip?.clipName).at(-1);
    this.carry(on && !this.clip!.loop ? on.t : null);
    b.char.root.updateMatrixWorld(true);
    if (b.ik) (b.ik.free = x.freeHips), (b.ik.hover = x.jump);
    if (this.shown.pin) b.ik?.solve(dt);
    b.follow();
    p.stage = p.t < 0.9 ? 0 : p.t < HIT ? 1 : p.t < HIT + 1.1 ? 2 : p.t < HIT + 2.2 ? 3 : 4;
    this.poseGhosts();
  }
  /** The stance the game stands it in. */
  poseBase() {
    for (const [n, b] of this.bench!.char.bones) {
      const s = this.stanceP.get(n);
      if (s) b.quaternion.copy(s.q), b.position.copy(s.p);
    }
  }
  private ghostStamp = '';
  private poseGhosts() {
    const c = this.clip, on = this.shown.onion && !this.playing && !this.preview && !this.rest && !!c;
    const prev = on ? [...c!.keyframes].reverse().find((k) => k.time < this.time - 0.012) : undefined, next = on ? c!.keyframes.find((k) => k.time > this.time + 0.012) : undefined;
    [prev, next].forEach((k, i) => {
      const g = this.ghosts[i];
      if (!g) return;
      g.char.root.visible = !!k;
      if (k) this.poseClip(k.time, true, g.char);
    });
    this.ghostStamp = `${prev?.time ?? '-'}|${next?.time ?? '-'}`;
  }
  get ghostsAt() {
    return this.ghostStamp;
  }
  private overlay() {
    const keyed = new Set(this.sampler?.bones ?? []), vis = this.shown.joints && !this.live && !this.playing && !this.preview && !this.rest;
    this.dots.visible = vis;
    if (vis) for (const d of this.dots.children as THREE.Mesh[]) {
      const b = this.bench!.char.bones.get(d.name)!;
      b.getWorldPosition(d.position);
      const on = d.name === this.bone;
      d.scale.setScalar(this.camera.position.distanceTo(d.position) * (on ? 0.0062 : 0.0042));
      (d.material as THREE.MeshBasicMaterial).color.setHex(on ? 0xffffff : keyed.has(d.name) ? 0xffa347 : 0x7fe3ff);
    }
    if (this.shown.grid) this.boxAge = (this.boxAge + 1) % 30;
    if (this.shown.grid && this.boxAge === 1) {
      this.box.box.copy(this.bounds());
    }
  }
  private boxAge = 0;
  /** The side of the opponent that faces this body. */
  private edge = 0;
  /** How far the pose is from the opponent (world units); under 0 it reaches into it. */
  reach() {
    return this.dummy && this.bench ? { size: this.box.box.getSize(new THREE.Vector3()).toArray().map((x) => round(x, 1)), gap: round(this.model!.mech ? this.edge - this.box.box.max.x : this.box.box.min.x - this.edge, 1) } : null;
  }
}
