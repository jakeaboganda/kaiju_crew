// The strike squad: one mech per pilot, all on the same chassis, each with its own paint and hardware.
//
// They are a tenth of the Kaiju's height, but nothing in the rigs knows that. Every mech stands in one
// `holder` whose scale is the size of the squad; while a mech is posed, walked and lit the holder is set
// to 1, so its feet, strides and blows are solved on a ten-unit body as they always were. Positions read
// outside `big()` are world positions; inside it they are the mech's own.
import * as THREE from 'three';
import type { ScultaAssetLoader } from '../assets/ScultaAssetLoader';
import type { Catalog, PilotPublic, TitanAppearance, TvStateView } from '../shared/protocol';
import { livery, type Livery } from '../shared/words';
import { Mover, type Move } from './duel';
import { KIT_SOCKETS } from './kitbash';
import { makePaint, type Paint } from './paint';
import { TitanRig } from './rig';
import { ForearmBlade } from './vfx/ForearmBlade';
import type { Vfx } from './vfx/particles';
import { TitanPower } from './vfx/TitanPower';
import { inUnit } from './vfx/unit';
import type { VfxDirector } from './vfx/VfxDirector';

/** Height of the chassis in its own space. */
export const BODY = 10;

/**
 * Where a station fights, from the left of the picture to the right, and how far ahead of the line it
 * stands (mech heights): the shield nose to nose, the guns on the ridge behind.
 */
const LANE: Record<string, { side: number; ahead: number }> = {
  thrusters: { side: 0, ahead: 0.7 }, blade_arm: { side: 1, ahead: 1.5 }, aegis: { side: 2, ahead: 2.1 }, reactor: { side: 3, ahead: 0.2 }, artillery: { side: 4, ahead: -0.2 }, bridge: { side: 5, ahead: 0.5 },
};
const laneOf = (station: string | null) => LANE[station ?? ''] ?? { side: 2.5, ahead: 0 };

export interface Mark { x: number; z: number }
interface Hooks {
  step(m: Mech, foot: THREE.Vector3, power: number): void;
  /** Its jets have lit under it for a jump `seconds` long, and it has come down again. */
  launch(m: Mech, at: THREE.Vector3, seconds: number): void;
  land(m: Mech, at: THREE.Vector3): void;
  bolt(m: Mech, pos: THREE.Vector3): void;
}

export class Mech {
  readonly rig: TitanRig;
  readonly walk: Mover;
  readonly power: TitanPower;
  readonly blades: ForearmBlade[] = [];
  readonly paint: Paint;
  readonly liv: Livery;
  name = '';
  /** Out of armor: on one knee, smoking. */
  down = false;
  plates = 3;
  /** Which way it faces off the squad's line (radians), and where it is turning to. */
  private yaw = 0;
  yawTo = 0;
  /** How hard its own lamps burn (1 = resting). */
  surge = 0;
  /** What it is committing to right now: what its lamps and its aim beam say. */
  aim: THREE.Vector3 | null = null;

  constructor(private squad: Squad, readonly pilot: number, readonly station: string | null, loader: ScultaAssetLoader, catalog: Catalog, fx: VfxDirector, soft: Vfx, hooks: Hooks) {
    this.liv = livery(station);
    this.paint = makePaint(this.liv.ui, 0x141d2c);
    this.rig = new TitanRig(loader, catalog, station, this.liv, (f) => squad.big(f));
    this.rig.setPaint(this.paint);
    this.rig.group.rotation.order = 'YXZ';
    this.rig.group.rotation.y = Math.PI / 2;
    this.walk = new Mover(this.rig.group, () => this.rig.ik);
    this.power = new TitanPower(this.rig, fx, soft, this.walk.flight, station === 'thrusters' ? this.liv.visor : undefined);
    if (station === 'blade_arm') this.blades.push(new ForearmBlade(this.rig, fx, 0), new ForearmBlade(this.rig, fx, 1));
    this.rig.onFootfall = (pos, power) => hooks.step(this, pos, power);
    this.walk.onStep = (foot) => hooks.step(this, foot, 0.8);
    this.walk.onLaunch = (seconds) => hooks.launch(this, this.rig.group.position, seconds);
    this.walk.onLand = () => hooks.land(this, this.rig.group.position);
    this.rig.onBoltOn = (pos) => hooks.bolt(this, pos);
    squad.holder.add(this.rig.group, this.power.group, ...this.blades.map((b) => b.group));
  }

  get up() {
    return !this.down;
  }
  /** World position of its feet. */
  get pos(): THREE.Vector3 {
    return this.rig.group.position.clone().multiplyScalar(this.squad.s);
  }
  /** Its height in the world. */
  get h() {
    return BODY * this.squad.s;
  }
  get head(): THREE.Vector3 {
    return this.pos.setY(this.rig.group.position.y * this.squad.s + this.h * (this.down ? 0.74 : 1.04));
  }
  get chest(): THREE.Vector3 {
    return this.rig.ready ? this.rig.reactor() : this.pos.setY(this.h * 0.66);
  }
  anchor(socket: string): THREE.Vector3 {
    return this.rig.anchor(socket);
  }
  /** Turn its head and guns on a point in the world. */
  aimAt(world: THREE.Vector3 | null) {
    this.aim = world?.clone() ?? null;
    this.rig.aimAt(world ? world.clone().divideScalar(this.squad.s) : null);
    this.yawTo = world ? THREE.MathUtils.clamp(-Math.atan2(world.z - this.pos.z, Math.max(1, world.x - this.pos.x)), -0.07, 0.07) : 0;
  }
  /** Walk, hop or fly somewhere in the world. */
  go(x: number, z: number, seconds: number, o: Omit<Move, 'z'> = {}) {
    const s = this.squad.s;
    this.walk.go(x / s, seconds, { ...o, z: z / s, hop: o.hop && o.hop / s, y: o.y && o.y / s });
  }
  place(m: Mark) {
    this.walk.place(m.x / this.squad.s, m.z / this.squad.s);
    this.rig.group.position.y = 0;
    this.yaw = this.yawTo = 0;
    this.rig.group.rotation.y = this.squad.facing;
    this.rig.ik?.reset();
  }
  get home(): Mark {
    return { x: this.walk.home * this.squad.s, z: this.walk.homeZ * this.squad.s };
  }
  setDown(on: boolean, now = false) {
    this.down = on;
    this.rig.setDown(on, now);
    if (on) this.calm();
  }
  /** Everything it was holding ready goes quiet. */
  calm() {
    this.power.release();
    this.power.burn(0);
    this.rig.setCoil(0);
    this.rig.setRaise(0);
    this.rig.setBrace(false);
    this.rig.setFiring(0);
    this.aimAt(null);
    this.surge = 0;
    for (const b of this.blades) b.retract();
  }
  update(dt: number, dtReal: number, camera: THREE.Camera, live: boolean) {
    const was = this.yaw;
    this.yaw += (this.yawTo - this.yaw) * Math.min(1, dt * 5);
    this.rig.group.rotation.y = this.squad.facing + this.yaw;
    this.rig.ik?.turn(this.yaw - was);
    this.walk.update(dt);
    const f = this.walk.flight;
    this.rig.group.rotation.x = f.pitch;
    this.rig.group.rotation.z = f.roll;
    this.rig.setFlight(f.air, f.squat);
    this.rig.update(dt, dt);
    this.power.update(dt, dtReal, camera, live && this.up);
    // A blade pilot fights with both out; they only draw in when the fight is over.
    if (live && this.up) for (const b of this.blades) b.ignite(0.3);
    for (const b of this.blades) b.update(dt, dtReal, live && this.up ? this.power.levels.strike : 0);
    const kit = this.rig.kit;
    if (kit) {
      this.lamp += ((this.down ? 0 : 1 + this.surge) - this.lamp) * Math.min(1, dtReal * 7);
      // A dead mech's lamps stutter instead of going out clean.
      const f = this.down ? (Math.sin(performance.now() * 0.021 + this.pilot) * Math.sin(performance.now() * 0.0137) > 0.72 ? 0.7 : 0.06) : 1;
      kit.glow.color.set(this.liv.visor).multiplyScalar(this.down ? f : 1.35 * this.lamp);
    }
  }
  private lamp = 1;
  dispose() {
    this.rig.group.removeFromParent();
    this.power.group.removeFromParent();
    for (const b of this.blades) b.group.removeFromParent();
    this.rig.kit?.dispose();
  }
}

export class Squad {
  readonly holder = new THREE.Group();
  readonly mechs: Mech[] = [];
  /** World size of the squad: a mech stands `10 * s` tall. */
  s = 0.13;
  /** Yaw of the whole line: along +X in the field, out of the picture in the bay. */
  facing = Math.PI / 2;
  private lens = new THREE.PerspectiveCamera();

  constructor(private loader: ScultaAssetLoader, private catalog: Catalog, private fx: VfxDirector, private soft: Vfx, private hooks: Hooks) {
    this.holder.scale.setScalar(this.s);
  }

  private depth = 0;
  /** Run `f` in the mechs' own ten-unit space: rigs measured, effects emitted at that size. */
  big<T>(f: () => T): T {
    if (this.depth++ === 0) this.holder.scale.setScalar(1);
    try {
      return inUnit(this.s, f);
    } finally {
      if (--this.depth === 0) {
        this.holder.scale.setScalar(this.s);
        this.holder.updateMatrixWorld(true);
      }
    }
  }
  setSize(s: number) {
    this.s = s;
    this.holder.scale.setScalar(s);
  }

  of(pilot: number | null | undefined): Mech | undefined {
    return this.mechs.find((m) => m.pilot === pilot);
  }
  /** The mech on a station, standing if there is a choice. */
  on(station: string): Mech | undefined {
    return this.mechs.find((m) => m.station === station && m.up) ?? this.mechs.find((m) => m.station === station);
  }
  get standing() {
    return this.mechs.filter((m) => m.up);
  }
  get ready() {
    return this.mechs.length > 0 && this.mechs.every((m) => m.rig.ready);
  }
  centre(out = new THREE.Vector3()): THREE.Vector3 {
    out.set(0, 0, 0);
    for (const m of this.mechs) out.add(m.pos);
    return this.mechs.length ? out.divideScalar(this.mechs.length).setY(0) : out;
  }

  /** One mech per pilot who has taken a station. Returns the builds under way, and whether the line changed. */
  sync(v: TvStateView): { changed: boolean; loads: Promise<void>[] } {
    let changed = false;
    const crew = v.pilots.map((p, i) => ({ p, i })).filter(({ p }) => !!p.station);
    for (const m of [...this.mechs]) if (!crew.some(({ p, i }) => i === m.pilot && p.station === m.station)) {
      this.mechs.splice(this.mechs.indexOf(m), 1);
      m.dispose();
      changed = true;
    }
    const loads: Promise<void>[] = [];
    for (const { p, i } of crew) {
      let m = this.of(i);
      if (!m) {
        m = new Mech(this, i, p.station, this.loader, this.catalog, this.fx, this.soft, this.hooks);
        this.mechs.push(m);
        changed = true;
      }
      m.name = p.name;
    }
    const looks = this.trophies(v.appearance);
    for (const m of this.mechs) loads.push(m.rig.apply(looks.get(m)!, [m.station!]));
    return { changed, loads };
  }

  /** Relics and trophies are the crew's: each one hangs on one mech, where that mech has room for it. */
  private trophies(a: TitanAppearance): Map<Mech, TitanAppearance> {
    const out = new Map<Mech, TitanAppearance>(this.mechs.map((m) => [m, { ...a, visual_attachments: [], evolution_tiers: a.evolution_tiers.slice(0, 0) }]));
    const cos = this.catalog.cosmetics;
    const taken = new Map<Mech, Set<string>>(this.mechs.map((m) => [m, new Set([...(KIT_SOCKETS[m.station ?? ''] ?? []), 'socket_relic_back', 'socket_evo_head', ...(m.station === 'blade_arm' ? ['socket_weapon_r', 'socket_blade_l'] : [])])]));
    a.visual_attachments.forEach((id, i) => {
      const mounts = cos.relic_mounts.find((r) => r.relic === id)?.mounts.map((x) => x.socket) ?? [cos.trophy_grafts.find((t) => t.id === id)?.socket ?? ''];
      for (let k = 0; k < this.mechs.length; k++) {
        const m = this.mechs[(i + k) % this.mechs.length], used = taken.get(m)!;
        if (mounts.some((s) => used.has(s))) continue;
        for (const s of mounts) used.add(s);
        out.get(m)!.visual_attachments.push(id);
        return;
      }
    });
    return out;
  }

  /** Left to right across the picture. */
  private line(): Mech[] {
    return [...this.mechs].sort((a, b) => laneOf(a.station).side - laneOf(b.station).side || a.pilot - b.pilot);
  }

  /**
   * The field: a wide shallow crescent, `x0` its middle, spread evenly across a picture `half` units wide
   * either side at that depth.
   */
  form(x0: number, half: number, lensX: number) {
    const line = this.line(), n = line.length, h = BODY * this.s;
    line.forEach((m, i) => {
      const u = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
      const x = x0 + laneOf(m.station).ahead * h;
      // Even spacing on the screen, not on the ground: the ones further off stand further out.
      const spread = half * (n === 2 ? 0.42 : n === 3 ? 0.6 : n === 4 ? 0.7 : 0.8) * ((x - lensX) / (x0 - lensX));
      m.place({ x, z: u * spread });
    });
  }
  /** Shoulder to shoulder, for the drone and the lineup in the bay. */
  close(x0: number, gap: number, along: 'x' | 'z' = 'z') {
    const line = this.line(), n = line.length;
    line.forEach((m, i) => {
      const u = (i - (n - 1) / 2) * gap, back = (i % 2) * (along === 'x' ? 1.7 : gap * 0.55) + Math.abs(u) * 0.12;
      m.place(along === 'z' ? { x: x0 - back, z: u } : { x: x0 + u, z: -back });
    });
  }

  update(dt: number, dtReal: number, camera: THREE.PerspectiveCamera, live: boolean) {
    this.lens.position.copy(camera.position).divideScalar(this.s);
    this.lens.quaternion.copy(camera.quaternion);
    this.big(() => {
      for (const m of this.mechs) m.update(dt, dtReal, this.lens, live);
    });
  }
}

export type { PilotPublic };
