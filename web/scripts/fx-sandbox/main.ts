// FX sandbox: deterministic harness for web/src/tv/{post,paint,graphic}.ts. One shot per URL (?shot=name).
// Grey boxes here are scale stand-ins for the sandbox only.
import * as THREE from 'three';
import { buildComposer } from '../../src/tv/post';
import { applyPaint, makePaint } from '../../src/tv/paint';
import { AEGIS_CYAN, AEGIS_GOLD, AMBER, DANGER, HexWall, Needles, Smear, StagedFx, SteppedClock, type StagedKind } from '../../src/tv/graphic';

const q = new URLSearchParams(location.search);
const shot = q.get('shot') ?? 'staged-all';
const W = 1280, H = 720;

const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(W, H);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x18222e);
scene.fog = new THREE.FogExp2(0x18222e, 0.011);
const camera = new THREE.PerspectiveCamera(36, W / H, 0.3, 600);
camera.position.set(-15.5, 1.55, 6.5);
camera.lookAt(2.5, 6.54, -2.2);   // == director.ts 'ots' for titan (-6.5,0,0) / kaiju (10,0,0)
camera.updateMatrixWorld();

scene.add(new THREE.HemisphereLight(0x8fa8c8, 0x1a1c20, 1.1));
const sun = new THREE.DirectionalLight(0xfff0dc, 2.4);
sun.position.set(-8, 14, 10);
scene.add(sun);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ color: 0x2a3038, roughness: 0.9 }));
ground.rotation.x = -Math.PI / 2;
scene.add(ground);
const grey = new THREE.MeshStandardMaterial({ color: 0x777c84, roughness: 0.7 });
const titan = new THREE.Mesh(new THREE.BoxGeometry(3, 10, 3), grey);
titan.position.set(-6.5, 5, 0);
const kaiju = new THREE.Mesh(new THREE.BoxGeometry(4, 13, 4), grey);
kaiju.position.set(10, 6.5, 0);
scene.add(titan, kaiju);

const { composer, impact } = buildComposer(renderer, scene, camera);
const clock = new SteppedClock(12);
const wall = new HexWall();
wall.group.position.set(-1.5, 0, 0);
scene.add(wall.group);
const needles = new Needles();
scene.add(needles.object);
const staged = new StagedFx();
scene.add(staged.group);
const smear = new Smear();
scene.add(smear.object);

const WEAPON = new THREE.Vector3(-4.6, 7.4, 1.4);
const JAW = new THREE.Vector3(7.4, 9.6, 0.6);
const info: Record<string, unknown> = { shot };
let timeScale = 1;
let frames = 4;
const at: Record<number, () => void> = {};

function screenOf(p: THREE.Vector3) {
  const s = p.clone().project(camera);
  return { x: s.x * 0.5 + 0.5, y: s.y * 0.5 + 0.5 };
}
function swingPoints() {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < 24; i++) {
    const a = -1.2 + (i / 23) * 2.5;
    pts.push(new THREE.Vector3(3.5 + Math.sin(a) * 4.2, 7.2 + Math.cos(a) * 3.4 - 2, 1.5 + i * 0.03));
  }
  return pts;
}

// ------------------------------------------------------------------ shots
if (shot.startsWith('wall')) {
  const mode = shot.slice(4);
  if (mode === '0') { wall.ghost = 1; wall.set(0, 40, false); }
  else if (mode === '50') wall.set(20, 40, false);
  else if (mode === 'gold' || mode === 'goldhit') wall.set(40, 40, true);
  else wall.set(40, 40, false);
  wall.snap();
  const hit = new THREE.Vector3(-1.5, 6, 0.5);
  frames = 12;
  if (mode === 'ripple') at[0] = () => wall.ripple(hit);
  if (mode === 'crack') { wall.set(14, 40, false); wall.snap(); at[0] = () => wall.impact(hit, false, 1); }
  if (mode === 'goldhit') at[0] = () => wall.impact(hit, true, 1);
  if (mode === 'ripple' || mode === 'crack' || mode === 'goldhit') frames = 16;   // 3 steps in
} else if (shot === 'rain' || shot === 'storm' || shot === 'ash' || shot === 'embers') {
  needles.setStyle(shot);
  timeScale = 0.06;
  frames = 30;
} else if (shot.startsWith('staged-') || shot.startsWith('fired-')) {
  const kind = shot.split('-')[1];
  needles.setStyle('rain');
  timeScale = 0.06;
  const colors: Record<StagedKind, number> = { crescent: AMBER, missiles: AMBER, rail: AEGIS_CYAN, tether: AEGIS_CYAN, lock: DANGER, ring: AEGIS_GOLD };
  const add = (k: StagedKind) => staged.add(k, WEAPON, k === 'ring' ? new THREE.Vector3(1.5, 0, 2) : JAW, colors[k]);
  if (kind === 'all') {
    wall.set(30, 40, false);
    wall.snap();
    add('crescent'); add('missiles'); add('lock'); add('ring');
    frames = 14;
  } else {
    const id = add(kind as StagedKind);
    frames = 14;
    if (shot.startsWith('fired-')) {
      // fire over 0.5 s and stop the shot ~55% of the way through the flight
      at[12] = () => staged.fire(id, 0.5, () => { info.hit = true; });
      frames = 12 + 17;
    }
  }
  info.count = () => staged.count();
} else if (shot.startsWith('smear')) {
  const stage = +shot.slice(5);
  at[0] = () => {
    smear.spawn(swingPoints(), AMBER, 1.5);
    smear.ring(new THREE.Vector3(7.2, 8.5, 1), AMBER, 3.2);
    smear.ring(new THREE.Vector3(1, 0.05, 3), AEGIS_CYAN, 3, new THREE.Vector3(0, 1, 0));
    smear.spikes(new THREE.Vector3(7.2, 4, 3.2), AEGIS_GOLD, 2.6, 14);
  };
  frames = 2 + stage * 5;   // 5 frames at 60fps = one 12fps step
} else if (shot.startsWith('impact')) {
  const white = shot.startsWith('impactwhite');
  const f = +shot.replace('impactwhite', '').replace('impact', '');
  needles.setStyle('rain');
  wall.set(40, 40, false);
  wall.snap();
  staged.add('crescent', WEAPON, JAW, AMBER);
  impact.hold = f;
  frames = 8;
  at[2] = () => impact.impact({ ...screenOf(JAW), color: white ? 0xffffff : AMBER, strength: white ? 1.5 : 1, dir: new THREE.Vector2(1, 0.25) });
} else if (shot.startsWith('halftone')) {
  impact.halftone = +shot.slice(8);
  needles.setStyle('rain');
} else if (shot === 'dim') {
  impact.dim = 1;
  impact.halftone = 1;
  wall.set(40, 40, true);
  wall.snap();
} else if (shot === 'paint') {
  // left column: painted; right column: plain. Top: torus knots with a normal map. Bottom: skinned cylinders.
  titan.visible = kaiju.visible = false;
  camera.position.set(0, 5, 17);
  camera.lookAt(0, 5, 0);
  camera.updateMatrixWorld();
  sun.position.set(-10, 6, -4);   // mostly back-lit so the shadow side faces the camera
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const nx = Math.sin((x / size) * Math.PI * 16) * 0.5, ny = Math.sin((y / size) * Math.PI * 16) * 0.5;
    const i = (y * size + x) * 4;
    data[i] = 128 + nx * 127; data[i + 1] = 128 + ny * 127; data[i + 2] = 230; data[i + 3] = 255;
  }
  const normalMap = new THREE.DataTexture(data, size, size);
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(6, 2);
  normalMap.needsUpdate = true;
  const paint = makePaint(AEGIS_CYAN, 0x1c2c4a);
  paint.uRimStrength.value = 1.1;
  const knotGeo = new THREE.TorusKnotGeometry(1.7, 0.62, 160, 24);
  const mk = () => new THREE.MeshStandardMaterial({ color: 0x9a9da4, roughness: 0.55, metalness: 0.3, normalMap });
  // chain test: a pre-existing onBeforeCompile (like rig.ts's damage layer) must still run
  let prevRan = 0;
  const chained = mk();
  chained.onBeforeCompile = (shader) => {
    prevRan++;
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb *= vec3(1.0, 0.82, 0.82);');
  };
  chained.customProgramCacheKey = () => 'sandbox-prev';
  applyPaint(chained, paint);
  applyPaint(chained, paint);   // idempotent
  const a = new THREE.Mesh(knotGeo, chained);
  a.position.set(-4.4, 7.6, 0);
  const b = new THREE.Mesh(knotGeo, mk());
  b.position.set(4.4, 7.6, 0);
  // sphere with a kaiju-style warm rim, to show two Paint sets side by side
  const warm = makePaint(DANGER, 0x2a1626);
  const sm = mk();
  applyPaint(sm, warm);
  const s1 = new THREE.Mesh(new THREE.SphereGeometry(1.7, 48, 24), sm);
  s1.position.set(0, 7.6, 0);
  scene.add(a, b, s1);
  // skinned cylinders (bent by a bone)
  const skinned = (painted: boolean, x: number) => {
    const geo = new THREE.CylinderGeometry(0.9, 0.9, 4, 32, 8);
    const pos = geo.attributes.position;
    const si: number[] = [], sw: number[] = [];
    for (let i = 0; i < pos.count; i++) { const t = (pos.getY(i) + 2) / 4; si.push(0, 1, 0, 0); sw.push(1 - t, t, 0, 0); }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
    const b0 = new THREE.Bone(), b1 = new THREE.Bone();
    b0.position.y = -2; b1.position.y = 4; b0.add(b1);
    const mat = mk();
    if (painted) applyPaint(mat, paint);
    const mesh = new THREE.SkinnedMesh(geo, mat);
    mesh.add(b0);
    mesh.bind(new THREE.Skeleton([b0, b1]));
    b1.rotation.z = 0.7;
    mesh.position.set(x, 2.6, 0);
    scene.add(mesh);
  };
  skinned(true, -4.4);
  skinned(false, 4.4);
  info.prevRan = () => prevRan;
  info.key = chained.customProgramCacheKey();
}

// ------------------------------------------------------------------ deterministic run
const DT = 1 / 60;
for (let i = 0; i < frames; i++) {
  at[i]?.();
  const dtScene = DT * timeScale;
  const steps = clock.tick(DT);
  wall.update(dtScene, steps);
  needles.update(dtScene, camera);
  staged.update(DT, steps, camera);
  smear.update(steps, camera);
  impact.update(DT);
}
composer.render();
composer.render();
for (const k of Object.keys(info)) if (typeof info[k] === 'function') info[k] = (info[k] as () => unknown)();
info.impactFrame = impact.frame;
info.calls = renderer.info.render.calls;
(window as unknown as { __dbg: unknown }).__dbg = { renderer, scene, camera, needles, wall, staged, smear, impact, composer };
info.steps = clock.step;
info.programs = renderer.info.programs?.length;
(window as unknown as { __ready: unknown }).__ready = info;
