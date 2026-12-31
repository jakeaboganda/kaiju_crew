// The six pilots' helmets on their cards in the lobby. One renderer draws all of them, each into the
// rectangle of its own card (scissored), on a canvas that lies under the cards. The models are optional:
// a station whose GLB is not there shows its portrait on a slab that moves the same way.
import * as THREE from 'three';
import type { Livery } from '../shared/liveries';
import { portrait } from '../shared/pilots';
import { headLivery, headModel, HeadStage, paintHead, type HeadModel } from './heads';

const DEG = Math.PI / 180;
export type Seat = 'free' | 'taken' | 'ready';

/** A rounded square slab, its front face mapped 0..1. */
function slab(w: number, r: number, depth: number): THREE.ExtrudeGeometry {
  const s = new THREE.Shape(), h = w / 2;
  s.moveTo(-h + r, -h).lineTo(h - r, -h).quadraticCurveTo(h, -h, h, -h + r).lineTo(h, h - r).quadraticCurveTo(h, h, h - r, h).lineTo(-h + r, h).quadraticCurveTo(-h, h, -h, h - r).lineTo(-h, -h + r).quadraticCurveTo(-h, -h, -h + r, -h);
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 2, curveSegments: 6 });
  const p = g.getAttribute('position'), uv = g.getAttribute('uv');
  for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / w + 0.5, p.getY(i) / w + 0.5);
  return g.translate(0, 0, -depth / 2);
}

class Bust {
  readonly scene = new THREE.Scene();
  readonly head = new THREE.Group();
  private rim: THREE.PointLight;
  private rim2: THREE.PointLight;
  /** The backdrop's colour; the lamps and the band follow it. */
  private ui = new THREE.Color();
  private halo: THREE.MeshBasicMaterial;
  private lamp = { value: 0.4 };
  private glows: THREE.MeshStandardMaterial[] = [];
  private eyes: HeadModel | null = null;
  private picture: THREE.MeshBasicMaterial | null = null;
  private sparks: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private vel: THREE.Vector3[] = [];
  private burst = 9;
  private yaw = 0;
  /** Pitch on a spring: the nod. */
  private pitch = 0;
  private vPitch = 0;
  private nod = 9;
  private flash = 0;
  private bright = 0.4;
  hover = false;
  seat: Seat = 'free';
  model = false;
  shown = false;

  constructor(readonly station: string, private phase: number) {
    const ui = this.ui.set(headLivery(station).ui);
    const gun = new THREE.MeshStandardMaterial({ color: 0x3a4049, roughness: 0.42, metalness: 0.75 });
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.86, 1.02, 0.24, 40), gun);
    base.position.y = -1.13;
    const step = new THREE.Mesh(new THREE.CylinderGeometry(1.12, 1.18, 0.1, 40), gun);
    step.position.y = -1.29;
    this.halo = new THREE.MeshBasicMaterial({ color: ui });
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.018, 6, 48).rotateX(Math.PI / 2), this.halo);
    band.position.y = -1.13;
    // Contact shadow: darkest where the thing nearly touches the pedestal.
    const ao = new THREE.Mesh(new THREE.CircleGeometry(0.84, 32).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 v; void main() { v = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'varying vec2 v; void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, 0.8 * (1.0 - smoothstep(0.15, 1.0, length(v)))); }',
      transparent: true, depthWrite: false,
    }));
    ao.position.y = -1.005;
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), new THREE.ShaderMaterial({
      uniforms: { uC: { value: ui }, uK: this.lamp },
      vertexShader: 'varying vec2 v; void main() { v = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'varying vec2 v; uniform vec3 uC; uniform float uK; void main() { float d = length(v * vec2(1.0, 1.15)); gl_FragColor = vec4(mix(vec3(0.012, 0.014, 0.018), uC * 0.2, (0.35 + 0.35 * uK) * exp(-d * d * 7.0)), 1.0); }',
    }));
    wall.position.z = -2.2;
    const key = new THREE.DirectionalLight(0xfff0dd, 2.3), fill = new THREE.HemisphereLight(0x9fb2c8, 0x0c0e12, 0.7);
    key.position.set(-1.8, 2.6, 3.4);
    this.rim = new THREE.PointLight(ui, 16, 0, 2);
    this.rim.position.set(1.7, 1.2, -1.5);
    this.rim2 = new THREE.PointLight(ui, 7, 0, 2);
    this.rim2.position.set(-1.9, 0.4, -1.3);
    const n = 46, g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3).fill(-50), 3));
    this.sparks = new THREE.Points(g, new THREE.PointsMaterial({ color: ui.clone().lerp(new THREE.Color(0xffffff), 0.5), size: 0.045, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.sparks.frustumCulled = false;
    this.vel = Array.from({ length: n }, () => new THREE.Vector3());
    this.scene.add(wall, base, step, band, ao, this.head, key, fill, this.rim, this.rim2, this.sparks);
    void this.load();
  }

  private async load() {
    const own = await headModel(this.station);
    if (own) {
      this.eyes = own;
      this.head.add(own.scene.clone());
      this.model = true;
    } else {
      const l = headLivery(this.station);
      const edge = new THREE.MeshStandardMaterial({ color: 0x4a515b, roughness: 0.35, metalness: 0.8, emissive: l.ui, emissiveIntensity: 0.1 });
      this.glows.push(edge);
      this.picture = new THREE.MeshBasicMaterial({ color: 0xffffff });
      const back = new THREE.Mesh(slab(1.84, 0.2, 0.16), edge);
      const front = new THREE.Mesh(new THREE.ShapeGeometry(roundedSquare(1.74, 0.16), 6), this.picture);
      const p = front.geometry.getAttribute('position'), uv = front.geometry.getAttribute('uv');
      for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / 1.74 + 0.5, p.getY(i) / 1.74 + 0.5);
      front.position.z = 0.115;
      try {
        const t = await new THREE.TextureLoader().loadAsync(portrait(this.station));
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = 4;
        this.picture.map = t;
      } catch {
        // No portrait either: the drawn helmet on the card itself stays.
        return;
      }
      this.head.add(back, front);
    }
    this.shown = true;
  }

  /** Somebody took the seat, or said they are ready: chin up, down past level, and still. */
  set(seat: Seat) {
    const rank = { free: 0, taken: 1, ready: 2 };
    if (rank[seat] > rank[this.seat]) {
      this.nod = 0;
      this.pitch = -15 * DEG;
      this.vPitch = 0;
      this.flash = 1;
      this.puff();
    }
    this.seat = seat;
  }

  /** Out of the spray booth: its colour floods the card and the new coat catches the light. */
  sprayed() {
    this.ui.set(headLivery(this.station).ui);
    this.rim.color.copy(this.ui);
    this.rim2.color.copy(this.ui);
    this.sparks.material.color.copy(this.ui).lerp(new THREE.Color(0xffffff), 0.5);
    this.flash = 1;
    this.puff();
  }
  private puff() {
    this.burst = 0;
    const p = this.sparks.geometry.getAttribute('position');
    this.vel.forEach((v, i) => {
      const a = Math.random() * Math.PI * 2;
      p.setXYZ(i, Math.cos(a) * 0.95, -1.05, Math.sin(a) * 0.95);
      v.set(Math.cos(a) * (0.4 + Math.random()), 1.4 + 2.2 * Math.random(), Math.sin(a) * (0.4 + Math.random()));
    });
  }

  update(dt: number, t: number) {
    const k = this.phase, on = this.seat !== 'free';
    const wantYaw = this.hover ? 0 : 12 * DEG * Math.sin(t * 0.55 + k), idle = this.hover ? 3 * DEG : 4 * DEG * Math.sin(t * 0.41 + 2 * k);
    this.nod += dt;
    this.yaw += (wantYaw * (this.nod < 0.9 ? 0 : 1) - this.yaw) * Math.min(1, dt * 5);
    // Underdamped just enough to dip two degrees past level.
    const want = this.nod < 0.9 ? 0 : idle, w = 11, z = 0.54;
    this.vPitch += (-w * w * (this.pitch - want) - 2 * z * w * this.vPitch) * dt;
    this.pitch += this.vPitch * dt;
    this.head.rotation.set(this.pitch, this.yaw, 0);
    this.head.position.y = 0.035 * Math.sin(t * 1.3 + k) + 0.02;
    this.flash = Math.max(0, this.flash - dt / 0.6);
    const flicker = this.hover ? 0.92 + 0.08 * Math.sin(t * 47) * Math.sin(t * 31) : 1;
    const level = (this.hover ? 1.5 : on ? 0.95 : 0.4) * flicker + 2.2 * this.flash * this.flash;
    this.bright += (level - this.bright) * Math.min(1, dt * 14);
    this.lamp.value = Math.min(2, this.bright);
    for (const m of this.glows) m.emissiveIntensity = this.bright * (this.model ? 1 : 0.32);
    if (this.eyes) {
      this.eyes.glow.value = 0.5 * this.bright;
      this.eyes.paint.value = 1;
      this.eyes.sweep.value = 0.45 * Math.sin(t * 1.4);
    }
    this.picture?.color.setScalar(Math.min(1.25, 0.78 + 0.22 * this.bright));
    this.rim.intensity = (on ? 30 : 14) + 26 * this.flash + (this.hover ? 8 : 0);
    this.halo.color.copy(this.ui).multiplyScalar(0.35 + 0.8 * this.bright);
    this.burst += dt;
    this.sparks.visible = this.burst < 1.1;
    if (!this.sparks.visible) return;
    const p = this.sparks.geometry.getAttribute('position');
    this.vel.forEach((v, i) => {
      v.y -= 5 * dt;
      p.setXYZ(i, p.getX(i) + v.x * dt, p.getY(i) + v.y * dt, p.getZ(i) + v.z * dt);
    });
    p.needsUpdate = true;
    this.sparks.material.opacity = Math.max(0, 1 - this.burst / 1.1);
  }
}
function roundedSquare(w: number, r: number) {
  const s = new THREE.Shape(), h = w / 2;
  s.moveTo(-h + r, -h).lineTo(h - r, -h).quadraticCurveTo(h, -h, h, -h + r).lineTo(h, h - r).quadraticCurveTo(h, h, h - r, h).lineTo(-h + r, h).quadraticCurveTo(-h, h, -h, h - r).lineTo(-h, -h + r).quadraticCurveTo(-h, -h, -h + r, -h);
  return s;
}

export class HelmetRack {
  private renderer: THREE.WebGLRenderer | null = null;
  private camera = new THREE.PerspectiveCamera(30, 1, 0.1, 30);
  private busts: Bust[] = [];
  private t = 0;
  private on = false;
  /** The same helmets in the battle's cut-ins: this renderer, and no other. */
  readonly heads: HeadStage;

  /** `cards`: the lobby's row; this draws under it and reads each card's rectangle. */
  constructor(private cards: HTMLElement, low: boolean) {
    this.heads = new HeadStage(() => this.renderer, low ? 0.6 : 1);
    const canvas = document.createElement('canvas');
    canvas.className = 'helmets';
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !low, alpha: true, powerPreference: 'high-performance' });
    } catch {
      return; // The flat portraits on the cards stay.
    }
    this.renderer.setPixelRatio(low ? 0.75 : Math.min(1.5, window.devicePixelRatio));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.setScissorTest(true);
    this.renderer.autoClear = false;
    canvas.addEventListener('webglcontextlost', () => this.fallBack());
    cards.before(canvas);
    this.camera.position.set(0, 0.12, 5.1);
    this.camera.lookAt(0, -0.2, 0);
    for (const [type, on] of [['pointerover', true], ['pointerout', false]] as const) cards.addEventListener(type, (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('.role')?.dataset.role;
      const b = this.busts.find((x) => x.station === id);
      if (b) b.hover = on;
    });
  }
  private fallBack() {
    this.renderer?.domElement.remove();
    this.renderer = null;
    this.cards.classList.remove('h3d');
  }
  seat(station: string, seat: Seat) {
    if (!this.renderer) return;
    let b = this.busts.find((x) => x.station === station);
    if (!b) this.busts.push((b = new Bust(station, this.busts.length * 1.7)));
    b.set(seat);
  }
  /** What the helmet on this card has on now. */
  paint(station: string, liv: Livery) {
    if (paintHead(station, liv)) this.busts.find((x) => x.station === station)?.sprayed();
  }
  hover(station: string, on: boolean) {
    const b = this.busts.find((x) => x.station === station);
    if (b) b.hover = on;
  }
  /** For the checks. */
  get state() {
    return { on: this.on && !!this.renderer, busts: this.busts.map((b) => ({ station: b.station, coat: headLivery(b.station).id, model: b.model, shown: b.shown, seat: b.seat, pitch: +(b.head.rotation.x / DEG).toFixed(1), yaw: +(b.head.rotation.y / DEG).toFixed(1) })) };
  }

  update(dt: number, visible: boolean) {
    const r = this.renderer;
    if (!r) return;
    const ready = visible && this.busts.length > 0 && this.busts.every((b) => b.shown);
    if (ready !== this.on) {
      this.on = ready;
      r.domElement.style.display = ready ? 'block' : 'none';
      this.cards.classList.toggle('h3d', ready);
    }
    if (!visible) this.heads.update();
    if (!ready) return;
    this.t += dt;
    const box = this.cards.getBoundingClientRect(), host = this.cards.offsetParent?.getBoundingClientRect();
    if (box.width < 2 || !host) return;
    const c = r.domElement, w = Math.round(box.width), h = Math.round(box.height);
    if (c.clientWidth !== w || c.clientHeight !== h) r.setSize(w, h);
    c.style.left = `${box.left - host.left}px`;
    c.style.top = `${box.top - host.top}px`;
    for (const b of this.busts) {
      const el = this.cards.querySelector(`[data-role="${b.station}"] .bust`);
      if (!el) continue;
      const q = el.getBoundingClientRect(), x = q.left - box.left, y = h - (q.bottom - box.top);
      r.setViewport(x, y, q.width, q.height);
      r.setScissor(x, y, q.width, q.height);
      // The same helmet in a card that is not square: fitted to the shorter side.
      this.camera.aspect = q.width / q.height;
      this.camera.fov = 30;
      this.camera.updateProjectionMatrix();
      b.update(dt, this.t);
      r.clear();
      r.render(b.scene, this.camera);
    }
  }
}
