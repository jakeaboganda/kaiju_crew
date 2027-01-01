import * as THREE from 'three';
import type { Obstacle } from './seethrough';

/**
 * The world's clock (`combatTimeScale`). `base` is the resting scale for the current phase (0.20 in a
 * combat turn, 1.0 in the climax); impacts freeze it with `hitstop`. Everything in the arena runs on it.
 */
export class TimeController {
  base = 1;
  scale = 1;
  private burstValue = 1;
  private burstUntil = 0;
  private hitstopUntil = 0;
  private now = 0;

  setBase(v: number) {
    this.base = v;
  }
  /** Jump straight to the base scale (the climax "unleash" has no ease-in). */
  snap() {
    this.scale = this.base;
    this.burstUntil = 0;
  }
  burst(value: number, ms: number) {
    this.burstValue = Math.max(value, this.base);
    this.burstUntil = Math.max(this.burstUntil, this.now + ms);
  }
  hitstop(ms: number) {
    this.hitstopUntil = Math.max(this.hitstopUntil, this.now + ms);
  }
  get frozen() {
    return this.now < this.hitstopUntil;
  }
  /** Advance by real seconds; returns the scene time scale for this frame. */
  update(dtReal: number): number {
    this.now += dtReal * 1000;
    if (this.frozen) return 0;
    const target = this.now < this.burstUntil ? this.burstValue : this.base;
    // Time sinks into bullet-time over a quarter second, and snaps back.
    this.scale = target >= this.scale ? target : Math.max(target, this.scale - ((1 - target) / 0.25) * dtReal);
    return this.scale;
  }
}

/**
 * Shots. `ots` is the one battle home: a low seat on the ground right behind the squad, looking up over
 * its shoulders at the Kaiju. Every other battle shot stays on the squad's side of the creature.
 */
/** Shots tied to whoever is acting: their mech in front, what it does to the Kaiju behind it. */
export type HeroPreset = 'hero_fire' | 'hero_rush' | 'hero_block' | 'hero_volley' | 'hero_tag';
export interface Actor { pos: THREE.Vector3; h: number }
interface Hero { actors: () => Actor[]; target: () => THREE.Vector3; side: number; /** the way round an obstacle: turn (degrees) and distance */ way: number }
/** Ways round a crane, best first: as framed, a little round it either way, closer in. */
const WAYS: [number, number][] = [[0, 1], [15, 1], [-15, 1], [25, 1], [-25, 1], [0, 0.72], [25, 0.72], [-25, 0.72], [0, 0.5]];
/** Metres of air round the lens. */
const LENS_AIR_M = 1.2;
/** The mechs are eighty metres tall. */
const MECH_M = 80;

export type CameraPreset = HeroPreset | 'ots' | 'ots_wide' | 'strike' | 'part_break' | 'guard' | 'launch' | 'cannon' | 'kaiju_low' | 'core' | 'heli' | 'drop' | 'swoop' | 'bay' | 'victory';

interface Shot {
  preset: CameraPreset;
  until: number;
  focus: THREE.Vector3 | null;
  omega: number;
  hero?: Hero;
}

export interface StagePoints {
  /** The middle of the squad's front line, on the ground. */
  squad: THREE.Vector3;
  /** Where each mech stands right now. */
  mechs: THREE.Vector3[];
  /** Height of a mech, and how far the line reaches either side of its middle. */
  mech: number;
  half: number;
  kaiju: THREE.Vector3;
  /** Its mark. The battle home frames this, so a lunge never drags the shot along. */
  kaijuHome: THREE.Vector3;
  kaijuHeight: number;
  /** How near the lens may come to its middle, as a share of its height: further for one that leans out over its feet. */
  kaijuRoom?: number;
}

const DEG = Math.PI / 180;
const HOME_FOV = 42;
const TAN = Math.tan((HOME_FOV / 2) * DEG);
/** The raid frame, as fractions of its height: the creature, a mech in the front line, and the line's feet. */
const FRAME = { kaiju: 0.74, mech: 0.128, feet: 0.885, top: 0.125 };
/** Widest the creature may stand across the frame. */
const WIDE = 0.62;

export interface RaidSeat {
  /** Lens to Kaiju, lens to squad, and squad to Kaiju, along the ground. */
  dk: number;
  dm: number;
  gap: number;
  /** World height of a mech. */
  mech: number;
  /** Half the width of the picture where the squad stands. */
  half: number;
  y: number;
  pitch: number;
}
/** Lay the raid out for one Kaiju: how far back the lens sits, where the squad stands, and how small it is. */
export function raidSeat(height: number, width: number, reach: number, aspect = 16 / 9, shape: THREE.Vector3[] = []): RaidSeat {
  let dk = Math.max(height / (2 * TAN * FRAME.kaiju), width / (2 * TAN * aspect * WIDE));
  if (shape.length) {
    // Its real outline: a head carried far out in front of the feet looms much larger than its height says.
    const fits = (d: number) => {
      const q = seatAt(d, reach, aspect);
      return shape.every((p) => {
        const away = d + p.x;
        return away > 0.3 * d && Math.tan(Math.atan((p.y * 1.035 - q.y) / away) - q.pitch) / TAN < 1 - 2 * FRAME.top && Math.abs(p.z) / away < TAN * aspect * WIDE;
      });
    };
    let lo = dk * 0.7, hi = dk * 2.2;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) hi = mid;
      else lo = mid;
    }
    dk = hi;
  }
  return seatAt(dk, reach, aspect);
}
function seatAt(dk: number, reach: number, aspect: number): RaidSeat {
  // Open ground between its claws and the first shield.
  const gap = THREE.MathUtils.clamp(0.48 * dk, reach + 2, 0.66 * dk);
  const dm = dk - gap;
  const mech = FRAME.mech * 2 * TAN * dm;
  const y = 0.95 * mech;
  const pitch = Math.atan((FRAME.feet * 2 - 1) * TAN) - Math.atan(y / dm);
  return { dk, dm, gap, mech, half: TAN * aspect * dm, y, pitch };
}

/** Critically damped spring towards `target` (stable for any dt). */
function spring(x: THREE.Vector3, v: THREE.Vector3, target: THREE.Vector3, omega: number, dt: number) {
  const e = Math.exp(-omega * dt);
  const dx = x.x - target.x, dy = x.y - target.y, dz = x.z - target.z;
  const tx = (v.x + omega * dx) * dt, ty = (v.y + omega * dy) * dt, tz = (v.z + omega * dz) * dt;
  v.set((v.x - omega * tx) * e, (v.y - omega * ty) * e, (v.z - omega * tz) * e);
  x.set(target.x + (dx + tx) * e, target.y + (dy + ty) * e, target.z + (dz + tz) * e);
}

/** Grounded cinema camera: one over-the-shoulder home, spring whip-pans to action shots on cue. */
export class CameraDirector {
  inspect: { pos: number[]; look: number[]; fov?: number } | null = null;
  home: CameraPreset = 'bay';
  /** Bay only: slide the Titan left of centre (world units at the Titan) to clear the docked UI. */
  lookShift = 0;
  /** …and this much further up the frame, clear of the role cards. */
  lookDrop = 0;
  /** Bay only: half the width of the squad's row, so a crew of six still fits left of the docked UI. */
  row = 0;
  private shot: Shot | null = null;
  private now = 0;
  private trauma = 0;
  private shakeDir = new THREE.Vector3();
  private pos = new THREE.Vector3(0, 4, 24);
  private look = new THREE.Vector3(0, 5.5, 0);
  private vPos = new THREE.Vector3();
  private vLook = new THREE.Vector3();
  private fov = 36;
  private vFov = 0;
  private kickAmount = 0;
  private kickUntil = 0;
  private snap = true;
  private wantPos = new THREE.Vector3();
  private wantLook = new THREE.Vector3();
  private tmp = new THREE.Vector3();

  constructor(readonly camera: THREE.PerspectiveCamera) {}

  /** Whip-pan to a shot for `seconds`, then spring back home. Never a hard cut. */
  cut(preset: CameraPreset, seconds: number, focus?: THREE.Vector3, omega = 13) {
    if (this.shot?.preset !== preset) this.shotAt = this.now;
    this.shot = { preset, until: this.now + seconds, focus: focus ? focus.clone() : null, omega };
  }
  /** What the hero shots steer round. */
  cameraObstacles: readonly Obstacle[] = [];
  /** How often one had to. */
  dodged = 0;
  /** Follow whoever is acting. `actors` and `target` are asked again every frame. */
  hero(preset: HeroPreset, seconds: number, actors: () => Actor[], target: () => THREE.Vector3, omega = 9) {
    const a = actors()[0];
    if (!a) return;
    // From the outside of the line, so the rest of the squad is not in the way; kept while the shot lasts.
    const side = this.shot?.hero?.side ?? (a.pos.z >= 0 ? 1 : -1);
    this.cut(preset, seconds, undefined, omega);
    this.shot!.hero = { actors, target, side, way: 0 };
  }
  private frameHero(preset: HeroPreset, hero: Hero, s: StagePoints): number {
    const who = hero.actors(), T = hero.target(), p = this.wantPos, l = this.wantLook;
    const c = new THREE.Vector3(), h = who[0].h;
    for (const a of who) c.addScaledVector(a.pos, 1 / who.length);
    const spread = Math.max(0, ...who.map((a) => Math.hypot(a.pos.x - c.x, a.pos.z - c.z)));
    const to = new THREE.Vector3(T.x - c.x, 0, T.z - c.z), far = Math.max(0.5, to.length());
    to.divideScalar(far);
    // To the right of the attack is +z while it goes the usual way, at the Kaiju down +x.
    const out = new THREE.Vector3(-to.z, 0, to.x).multiplyScalar(hero.side);
    let fov = 50;
    // How far the lens stands off along the attack (minus: behind), and beside it.
    let along = 0, beside = 0;
    switch (preset) {
      case 'hero_fire':
        // Behind the firing shoulder, up past it at what is being hit.
        along = -2.7 * h; beside = 1.15 * h;
        p.y = c.y + 0.5 * h;
        {
          // Between the two: the machine low on one side, what it hits high on the other.
          const up = Math.min(0.3, (0.64 * (T.y - p.y)) / (far + 2.7 * h)), over = (0.62 * beside) / -along;
          l.copy(c).addScaledVector(to, along).addScaledVector(out, beside).setY(p.y).addScaledVector(to, 10).addScaledVector(out, -10 * over * (1 - 0.35)).setY(p.y + 10 * up);
        }
        break;
      case 'hero_rush':
        // Alongside it all the way, low, from behind the shoulder: the pose, the cut, and the side it opens.
        along = -1.75 * h; beside = 2.1 * h;
        p.y = Math.max(0.35 * h, c.y + 0.15 * h);
        l.copy(c).addScaledVector(to, Math.min(far, 2.4 * h) * 0.5).setY(THREE.MathUtils.lerp(c.y + 0.6 * h, T.y, 0.3));
        fov = 54;
        break;
      case 'hero_block':
        // Round in front of the one who stands in its way, from under the shield's edge.
        along = 1.75 * h; beside = 1.9 * h;
        p.y = c.y + 0.4 * h;
        l.copy(c).addScaledVector(to, 0.45 * h).setY(c.y + 0.75 * h);
        fov = 52;
        break;
      case 'hero_tag':
        along = -(2.3 * h + 1.25 * spread); beside = 1.25 * h;
        p.y = Math.max(0.5 * h, c.y + 0.45 * h);
        l.copy(c).addScaledVector(to, far * 0.5).setY(THREE.MathUtils.lerp(c.y + 0.7 * h, T.y, 0.42));
        fov = 54;
        break;
      case 'hero_volley':
        // The whole line from behind and below, all of it firing.
        along = -(2.9 * h + 1.3 * Math.max(spread, s.half)); beside = 0.6 * h;
        p.y = 0.45 * h;
        l.copy(c).addScaledVector(to, far * 0.6).setY(s.kaijuHeight * 0.4);
        fov = 54;
        break;
    }
    const y = p.y, air = (LENS_AIR_M / MECH_M) * h * 4;
    const stand = (way: number) => {
      const [turn, near] = WAYS[way], a = turn * DEG, x = along * near, z = beside * near;
      p.copy(c).addScaledVector(to, x * Math.cos(a) - z * Math.sin(a)).addScaledVector(out, x * Math.sin(a) + z * Math.cos(a)).setY(y);
      this.collide(p, s);
      const chest = this.tmp.copy(c).setY(c.y + 0.6 * h);
      if (this.cameraObstacles.some((o) => o.blocks(p, chest, air) || o.blocks(p, l, air))) return false;
      // Nor in front of any one of them: a line of six is wider than its middle.
      return who.length < 2 || !who.some((a) => (this.tmp.copy(a.pos).setY(a.pos.y + 0.6 * h), this.cameraObstacles.some((o) => o.blocks(p, this.tmp, air * 0.5))));
    };
    if (!stand(hero.way)) {
      const way = WAYS.findIndex((_, i) => i !== hero.way && stand(i));
      if (way >= 0) (hero.way = way), this.dodged++;
      stand(hero.way);
    }
    return fov;
  }

  /** What the hero shot shows right now, as the lens has it: for the checks. */
  heroView(camera: THREE.PerspectiveCamera) {
    const h = this.shot?.hero;
    if (!h) return null;
    const on = (v: THREE.Vector3) => v.project(camera), who = h.actors(), T = h.target(), eye = camera.position;
    const air = (LENS_AIR_M / MECH_M) * (who[0]?.h ?? 1) * 4;
    return {
      preset: this.shot!.preset, dodged: this.dodged,
      crew: who.map((a) => { const top = on(a.pos.clone().setY(a.pos.y + a.h)), low = on(a.pos.clone()); return { x: (top.x + low.x) / 2, y: (top.y + low.y) / 2, tall: (top.y - low.y) / 2 }; }),
      kaiju: (({ x, y }) => ({ x, y }))(on(T.clone())),
      blocked: who.some((a) => { const chest = a.pos.clone().setY(a.pos.y + 0.6 * a.h); return this.cameraObstacles.some((o) => o.blocks(eye, chest, air * 0.5)); }),
    };
  }
  /** Keep the shot on something that moves. */
  track(at: THREE.Vector3) {
    this.shot?.focus?.copy(at);
  }
  release() {
    this.shot = null;
  }
  get inShot() {
    return this.shot !== null;
  }
  get cue(): CameraPreset | null {
    return this.shot?.preset ?? null;
  }
  /** The feed goes to another preset. Return true to cut to it dead instead of whipping round. */
  onSwitch: (to: CameraPreset) => boolean = () => false;
  /** The shot on screen. */
  showing: CameraPreset = 'bay';
  /** Scene time: the glide and the operator's hand slow down with the world. */
  private drift = 0;
  /** Changing home is a scene change (bay ↔ battle), the only time the camera snaps. */
  setHome(preset: CameraPreset) {
    if (this.home !== preset) {
      this.home = preset;
      this.shot = null;
      this.snap = true;
      this.swoop = 0;
    }
  }
  /** While something winds up: the lens tips up at it and closes in a little; given nothing, it whips back. */
  loom(at: (() => THREE.Vector3) | null, k = 1) {
    this.loomTo = at ? k : 0;
    if (at) this.loomAt = at;
  }
  private loomTo = 0;
  private loomAt: () => THREE.Vector3 = () => new THREE.Vector3();
  loomK = 0;
  /** Trauma shake; `dir` biases the jolt along a world direction (the hit normal). */
  shake(amount: number, dir?: THREE.Vector3) {
    this.trauma = Math.min(1, this.trauma + amount);
    if (dir) this.shakeDir.copy(dir).normalize();
    else this.shakeDir.set(0, 0, 0);
  }
  /** Two thousand tons came down: the whole camera sinks and rides it out, slow and heavy. */
  thud(power: number) {
    const left = this.thudK * Math.exp(-3.4 * (this.now - this.thudAt));
    if (power < left) return;
    this.thudK = Math.min(1, power);
    this.thudAt = this.now;
  }
  /** Sustained low-frequency shaking while something enormous is running (the Chest Cannon). */
  rumble(amount: number, seconds: number) {
    this.rumbleK = amount;
    this.rumbleEnd = this.now + seconds;
  }
  /** The lens sits close behind small machines now: the same blow moves it less. */
  private gain = 0.42;
  private rumbleK = 0;
  private rumbleEnd = -9;
  private thudK = 0;
  private thudAt = -9;
  /** Micro FOV punch (card staged: 36° → 35° for 60 ms). */
  kick(deg = -1, ms = 60) {
    this.kickAmount = deg;
    this.kickUntil = this.now + ms / 1000;
  }

  /** Where the slow pendulum behind the squad is, -1 (left) .. 1 (right). */
  orbit = 0;
  /** Sandbox / capture only: pin it. */
  orbitLock: number | null = null;
  seat: RaidSeat = raidSeat(12, 10, 5);

  /** Seconds into the victory shot. */
  swoop = 0;

  private frame(preset: CameraPreset, focus: THREE.Vector3 | null, s: StagePoints): number {
    const p = this.wantPos, l = this.wantLook;
    const { squad: S, kaiju: K, mech: h, kaijuHeight: H } = s;
    // Close-ups come in from whichever side of the creature the action is on.
    const side = focus && Math.abs(focus.z) > 0.4 ? Math.sign(focus.z) : 1;
    switch (preset) {
      case 'bay': {
        const far = Math.max(1, (this.row + 1.3) / 4.6);
        if (this.camera.aspect < 1) {
          // Upright phone or tablet: the panel is docked along the bottom, the squad stands above it.
          p.set(S.x + 1.2, 3.1, S.z + 21 * far);
          l.set(S.x, -1.4 * far, S.z);
          return 58;
        }
        p.set(S.x + 1.2, 3.1, S.z + 21 * far);
        l.set(S.x + this.lookShift * far, 3.7 - this.lookDrop * far, S.z);
        return 36;
      }
      case 'strike':
      case 'part_break': {
        // Off the squad's shoulder and up: the mech in the air, the thing it is hitting, and enough of
        // the creature round it to know whose it is.
        const f = focus ?? this.tmp.set(K.x, H * 0.55, 0);
        const back = preset === 'part_break' ? 1.05 : 0.95;
        const d = Math.max(8, H * back);
        p.set(Math.min(f.x, K.x) - 0.8 * d, THREE.MathUtils.clamp(f.y * 0.4, h, H * 0.3), f.z * 0.5 + side * 0.5 * d);
        l.set(THREE.MathUtils.lerp(f.x, K.x, 0.3), THREE.MathUtils.lerp(f.y, H * 0.56, 0.45), THREE.MathUtils.lerp(f.z, 0, 0.35));
        return 38;
      }
      case 'guard': {
        // Down with the mech it is coming for, looking up past it into the claws.
        const f = focus ?? S;
        p.set(f.x - 4.6 * h, 0.55 * h, f.z + side * 2.3 * h);
        l.set(f.x + 2.4 * h, 2.35 * h, f.z * 0.72);
        return 52;
      }
      case 'launch': {
        // On the dock right behind it: the pack lights in the middle of the picture and climbs away at the enemy.
        const f = focus ?? S;
        p.set(f.x - 2.7 * h, 0.5 * h, f.z + side * 1.35 * h);
        l.set(f.x + 1.7 * h, 1.5 * h + 0.66 * f.y, f.z * 0.85);
        return 58;
      }
      case 'cannon': {
        // Along the line of reactors from its near end, the target towering over the far one.
        const t = this.now - this.shotAt;
        p.set(S.x - 6.4 * h - 0.05 * t, 0.6 * h, -(s.half + 2.6 * h) + 0.04 * t);
        l.set(THREE.MathUtils.lerp(S.x, K.x, 0.55), H * 0.29, 0.6);
        return 56;
      }
      case 'heli': {
        // A pass at 180 m that comes round and down through the cloud on the creature.
        const t = Math.min(1, (this.now - this.shotAt) / 2.6), k = t * t * (3 - 2 * t);
        const a = THREE.MathUtils.lerp(1.2, 0.35, k), R = THREE.MathUtils.lerp(2.35, 1.6, k) * H + 5;
        p.set(K.x - Math.cos(a) * R, THREE.MathUtils.lerp(22.5, Math.max(8, H * 0.95), k), K.z + Math.sin(a) * R);
        l.set(K.x - 0.1 * H, H * THREE.MathUtils.lerp(0.42, 0.62, k), K.z);
        // Then it holds off there and circles, slowly to and fro, for as long as the crew takes.
        const held = Math.max(0, this.now - this.shotAt - 2.6);
        if (held) {
          const b = 0.35 + 0.42 * Math.sin(held * 0.11);
          p.set(K.x - Math.cos(b) * R, p.y + 0.06 * H * Math.sin(held * 0.17), K.z + Math.sin(b) * R);
        }
        // The brief is on the left of the screen, so the creature stands to the right of it.
        const ax = l.x - p.x, az = l.z - p.z, flat = Math.hypot(ax, az) || 1, off = this.camera.aspect > 1 ? 0.2 * R * k : 0;
        l.x += (az / flat) * off;
        l.z -= (ax / flat) * off;
        // Two rotors through the airframe.
        const n = this.now;
        p.y += 0.035 * Math.sin(n * 71) + 0.02 * Math.sin(n * 113);
        l.x += 0.05 * Math.sin(n * 83 + 1);
        l.y += 0.06 * Math.sin(n * 67);
        return 50;
      }
      case 'drop': {
        // On the ground among the landing marks: up into the cloud for the streaks, and down with them.
        const t = THREE.MathUtils.clamp((this.now - this.shotAt - 0.04) / 0.4, 0, 1), k = t * t * (3 - 2 * t);
        const far = Math.max(4.2 * h, s.half * 1.25 + 1.9 * h);
        p.set(S.x - far, 0.42 * h, S.z + 1.7 * h);
        l.set(S.x + 2 * h, THREE.MathUtils.lerp(13, 2.1, k) * h, S.z - 0.2 * h);
        return 58;
      }
      case 'swoop': {
        // Down past their shoulders into the seat they fight from.
        const q = this.seat, t = THREE.MathUtils.clamp((this.now - this.shotAt) / 0.58, 0, 1), k = 1 - (1 - t) ** 3;
        const x = s.kaijuHome.x - q.dk;
        p.set(x - (1 - k) * 2.2 * h, q.y + (1 - k) * 4.2 * h, 0.042 * q.dk * this.orbit + (1 - k) * 2.4 * h);
        l.set(x + 20, q.y + Math.tan(q.pitch) * 20 - (1 - k) * 3 * h, 0.01 * q.dk * this.orbit);
        return THREE.MathUtils.lerp(HOME_FOV + 12, HOME_FOV, k);
      }
      case 'core': {
        // Straight at its chest, outside its reach, and still pushing in.
        const f = focus ?? this.tmp.set(K.x, H * 0.55, K.z);
        const t = Math.min(1, (this.now - this.shotAt) / 1.8), d = THREE.MathUtils.lerp(0.98, 0.84, t) * H + 1;
        p.set(f.x - 0.92 * d, Math.max(0.8 * h, f.y - 0.22 * H), f.z + 0.36 * d);
        l.set(THREE.MathUtils.lerp(f.x, K.x, 0.1), f.y + 0.06 * H, f.z);
        return 42;
      }
      case 'victory': {
        // One unbroken move round the whole squad: in close at its ankles, out and up past its shoulders,
        // then drifting to and fro across its front for as long as the crew likes. It has turned its back
        // on the wreck, so the wreck and the storm stand behind it.
        const t = this.swoop;
        const k = THREE.MathUtils.smootherstep(t, 0, 13);
        const a = (180 + 26 * Math.cos((t / 52) * Math.PI * 2)) * DEG;
        const late = Math.max(0, t - 13);
        const y = (THREE.MathUtils.lerp(0.22, 1.35, k) - 0.32 * (1 - Math.cos(late * 0.13)) * 0.5 * Math.min(1, late / 10)) * h;
        const wide = s.half + 0.9 * h;
        const d = THREE.MathUtils.lerp(Math.max(2.1 * h, wide * 1.45), Math.max(3.2 * h, wide * 1.8), k);
        p.set(S.x + Math.cos(a) * d, y, S.z + Math.sin(a) * d);
        l.set(S.x, THREE.MathUtils.lerp(0.78, 0.72, k) * h, S.z);
        return THREE.MathUtils.lerp(50, 38, k);
      }
      case 'kaiju_low': {
        const d = Math.max(12, H * 1.45);
        p.set(K.x - 0.86 * d, Math.max(0.8, h * 0.7), K.z + 0.5 * d);
        l.set(K.x, H * 0.47, K.z);
        return 44;
      }
      default: {
        // ots / ots_wide.
        const q = this.seat, back = preset === 'ots_wide' ? 1.14 : 1;
        const x = s.kaijuHome.x - q.dk * back;
        p.set(x, q.y, 0.042 * q.dk * this.orbit);
        l.set(x + 20, q.y + Math.tan(q.pitch) * 20, 0.01 * q.dk * this.orbit);
        return HOME_FOV;
      }
    }
  }
  private shotAt = 0;

  /** The lens stays out of the creature, out of every mech, and off the ground. */
  private collide(p: THREE.Vector3, s: StagePoints) {
    const push = (c: THREE.Vector3, r: number) => {
      const dx = p.x - c.x, dz = p.z - c.z, d = Math.hypot(dx, dz);
      if (d >= r) return;
      p.x = c.x + (d > 1e-3 ? dx / d : -1) * r;
      p.z = c.z + (d > 1e-3 ? dz / d : 0) * r;
    };
    push(s.kaiju, Math.max(4, s.kaijuHeight * (s.kaijuRoom ?? 0.45)));
    for (const m of s.mechs) if (p.y < m.y + 1.3 * s.mech) push(m, 1.5 * s.mech);
    p.y = Math.max(0.3, p.y);
  }

  update(dtReal: number, dtScene: number, s: StagePoints) {
    this.now += dtReal;
    this.drift += dtScene;
    if (this.shot && this.now > this.shot.until) this.shot = null;
    const preset = this.shot?.preset ?? this.home;
    const battle = preset !== 'bay' && preset !== 'victory';
    if (this.home === 'victory') this.swoop += dtReal;
    if (preset !== this.showing) {
      this.showing = preset;
      if (this.onSwitch(preset)) this.snap = true;
    }
    // The home breathes from one shoulder of the squad to the other, on the world's clock.
    this.orbit = this.orbitLock ?? Math.sin(this.drift * 0.16);
    const fov = this.shot?.hero?.actors().length ? this.frameHero(preset as HeroPreset, this.shot.hero, s) : this.frame(preset, this.shot?.focus ?? null, s);
    if (battle) this.collide(this.wantPos, s);
    if (this.snap) {
      this.pos.copy(this.wantPos);
      this.look.copy(this.wantLook);
      this.vPos.set(0, 0, 0);
      this.vLook.set(0, 0, 0);
      this.fov = fov;
      this.vFov = 0;
      this.snap = false;
    } else {
      // Whip into a shot, settle back home a little heavier.
      const omega = this.shot ? this.shot.omega : 6.5;
      spring(this.pos, this.vPos, this.wantPos, omega, dtReal);
      spring(this.look, this.vLook, this.wantLook, omega * 1.15, dtReal);
      const e = Math.exp(-omega * dtReal);
      const df = this.fov - fov;
      const tf = (this.vFov + omega * df) * dtReal;
      this.vFov = (this.vFov - omega * tf) * e;
      this.fov = fov + (df + tf) * e;
      // The spring's path into (or out of) a close-up may not cut through a body either.
      if (battle) this.collide(this.pos, s);
    }

    // Slow drift: a few degrees of yaw / pitch around the locked frame (±4° budget), on the world's
    // clock, with the last tremor of a long lens on a heavy head over it.
    const t = this.now, d = this.drift;
    // The battle home already glides; there the drift is only a breath so the framing bounds hold.
    const amp = battle ? 0.3 : 1;
    const hand = (Math.sin(d * 3.1) * 0.5 + Math.sin(d * 5.3 + 0.9) * 0.3 + Math.sin(d * 8.7 + 2) * 0.2) * 0.045;
    const yaw = ((Math.sin(d * 0.21) * 1.9 + Math.sin(d * 0.47 + 1.1) * 0.7) * amp + hand) * DEG;
    const pitch = ((Math.sin(d * 0.17 + 2.3) * 0.7 + Math.sin(d * 0.39) * 0.25) * amp + 0.8 * hand * Math.sin(d * 1.3)) * DEG;
    const dir = this.tmp.copy(this.look).sub(this.pos);
    const dist = dir.length();
    const lookAt = this.look.clone();
    // Yaw about world up, pitch as a vertical offset at the look distance.
    const c = Math.cos(yaw), sn = Math.sin(yaw);
    lookAt.set(this.pos.x + dir.x * c - dir.z * sn, this.look.y + Math.tan(pitch) * dist, this.pos.z + dir.x * sn + dir.z * c);

    this.loomK += (this.loomTo - this.loomK) * Math.min(1, dtReal * (this.loomTo > this.loomK ? 8 : 15));
    if (this.loomK > 0.002) {
      // Up by eight degrees, and a quarter of the way round to what is being raised.
      const want = this.loomAt().sub(this.pos), flat = Math.hypot(want.x, want.z), here = Math.hypot(dir.x, dir.z);
      const off = Math.atan2(want.z, want.x) - Math.atan2(dir.z, dir.x), turn = THREE.MathUtils.clamp(Math.atan2(Math.sin(off), Math.cos(off)) * 0.25, -0.09, 0.09) * this.loomK;
      const lx = lookAt.x - this.pos.x, lz = lookAt.z - this.pos.z, tilt = flat > 1 ? 8 * DEG * this.loomK : 0;
      lookAt.set(this.pos.x + lx * Math.cos(turn) - lz * Math.sin(turn), lookAt.y + here * (Math.tan(Math.atan2(lookAt.y - this.pos.y, here) + tilt) - (lookAt.y - this.pos.y) / Math.max(1e-3, here)), this.pos.z + lx * Math.sin(turn) + lz * Math.cos(turn));
    }

    // Trauma shake, always in real time so hits jolt even inside a hitstop.
    this.trauma = Math.max(0, this.trauma - dtReal * 1.9);
    const sh = this.trauma * this.trauma;
    const jolt = new THREE.Vector3(Math.sin(t * 91.3), Math.sin(t * 77.1 + 1.7), Math.sin(t * 63.7 + 0.4)).multiplyScalar(sh * 0.9 * this.gain);
    if (this.shakeDir.lengthSq() > 0) jolt.addScaledVector(this.shakeDir, Math.sin(t * 58) * sh * 1.6 * this.gain);
    const left = this.rumbleEnd - t;
    if (left > 0) {
      const a = this.rumbleK * Math.min(1, left / 0.35);
      jolt.x += this.gain * a * 0.16 * Math.sin(t * 31);
      jolt.y += this.gain * a * (0.24 * Math.sin(t * 25.1 + 0.8) + 0.1 * Math.sin(t * 44));
    }
    const since = t - this.thudAt;
    if (since < 2) jolt.y -= 0.34 * this.gain * this.thudK * Math.exp(-3.4 * since) * Math.sin(since * 4.4 * Math.PI * 2);
    this.camera.position.copy(this.pos).add(jolt);
    // A lens near the ground is jolted along it, never through it.
    this.camera.position.y = Math.max(battle ? 0.25 : 0.75 * Math.min(1.2, this.pos.y), this.camera.position.y);
    this.camera.lookAt(lookAt.addScaledVector(jolt, 0.35));
    this.camera.rotateZ(Math.sin(t * 83.0) * sh * 0.025);

    const kicked = this.fov - 3 * this.loomK + (t < this.kickUntil ? this.kickAmount : 0);
    if (Math.abs(this.camera.fov - kicked) > 0.005) {
      this.camera.fov = kicked;
      this.camera.updateProjectionMatrix();
    }
    // Inspection override (sandbox / capture scripts only): a fixed close-up of a model.
    if (this.inspect) {
      this.camera.position.fromArray(this.inspect.pos);
      this.camera.lookAt(this.inspect.look[0], this.inspect.look[1], this.inspect.look[2]);
      this.camera.fov = this.inspect.fov ?? 36;
      this.camera.updateProjectionMatrix();
    }
  }
}
