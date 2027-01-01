import * as THREE from 'three';

/**
 * Two-bone foot IK (thigh → shin → foot) with latched floor pins, for a rigged biped or quadruped.
 *
 * Run it every frame after the animation mixer and every procedural hip / torso offset.
 *
 *  - Stance lock: each foot's floor spot (y = 0 of `ground`, the frame the floor lives in) and
 *    heading are latched once, when the fighter takes its stance, and never change until `reset()`.
 *    There is no stepping on the spot and no threshold: a 2,000-ton body acts above planted feet.
 *  - Steps: only a `Mover` that is taking the whole body somewhere lifts a foot (`swing`). While the
 *    body travels, `shift` keeps every planted foot where it stands in the world.
 *  - The pelvis is governed: whatever the clips and offsets ask of it, it moves at most a few
 *    percent of a leg from its stance position, on a critically damped spring, and never further
 *    than both legs can reach.
 *  - The solve works on world-space joint positions and applies world-space delta rotations
 *    converted into each bone's parent space, so it makes no assumption about bone axes.
 *  - The knee bends towards the leg's own rest-pose bend direction (the character's front for a
 *    straight-legged T-pose), never the other way.
 *  - `enabled` blends the whole thing out for knockdowns; a floor clamp stays on so no foot sinks.
 */

/** Fraction of the straight leg used in the stance (a slight standing knee bend)… */
const STANCE_REACH = 0.95;
/** …and the most a pinned leg may ever be asked for. */
const MAX_REACH = 0.985;
/** Pelvis travel from its stance position, as fractions of the leg: down, up, and horizontally. */
export const MAX_DROP = 0.045;
const MAX_RISE = 0.008;
const MAX_SHIFT = 0.075;
/** How high a swinging sole clears the floor, as a fraction of the leg. */
const STEP_LIFT = 0.17;
/** Pelvis spring (rad/s), critically damped: weight, never bounce. */
const PELVIS_OMEGA = 15;

export interface FootIKRig {
  /** The space whose y = 0 is the floor and in which pins are latched. It must not move while feet are down. */
  ground: THREE.Object3D;
  /** Skeleton root (the object the mixer animates); its +Z is the character's front. */
  root: THREE.Object3D;
  /** Bone lookup by short name (`LeftUpLeg`, `LeftLeg`, `LeftFoot`, `Hips`). */
  bone(name: string): THREE.Bone | undefined;
  /** Lowest point of each foot's skin in `root.parent` space in the rest pose (normally 0). */
  soleY?: Partial<Record<'Left' | 'Right' | 'LeftFore' | 'RightFore', number>>;
}

export interface Leg {
  side: 'Left' | 'Right';
  fore: boolean;
  up: THREE.Bone;
  low: THREE.Bone;
  foot: THREE.Bone;
  /** footSoleOffsetY: ankle height above the sole, in ground units. */
  sole: number;
  /** Straight leg length (world units) and the unit the thresholds are scaled by. */
  length: number;
  unit: number;
  /** The foot's "up" axis in its own frame (so it can be laid flat). */
  upLocal: THREE.Vector3;
  /** Rest-pose knee bend direction in the root's frame. */
  poleLocal: THREE.Vector3;
  /** Latched floor spot (ground space, y = 0). */
  pin: THREE.Vector3;
  /** Latched foot orientation (ground space) while planted. */
  pinQuat: THREE.Quaternion;
  hasQuat: boolean;
  weight: number;
  planted: boolean;
  /** Height of the sole above the floor (ground units) while it swings. */
  lift: number;
  /** A front paw off the ground (0..1), because the body has thrown its shoulder out of reach of the spot. */
  paw: number;
  pawUp: boolean;
  /** Where the pose itself has it this frame (ground units). */
  own: THREE.Vector3;
  /** The step ended just now: the spot still has to be brought within reach. */
  touch: boolean;
  /** Where the foot stands off its latched spot, because the body has moved on over it (ground units). */
  off: THREE.Vector2;
  /** A step in flight: `off` goes from → to as t goes 0 → 1. */
  step: { from: THREE.Vector2; to: THREE.Vector2; t: number } | null;
  /** Where the sole is right now (world), for contact shadows and stomps. */
  contact: THREE.Vector3;
  /** Debug: this frame's joints and knee target (world). */
  dbg: { hip: THREE.Vector3; knee: THREE.Vector3; ankle: THREE.Vector3; pole: THREE.Vector3 };
  /** Diagnostics: horizontal distance of a fully planted sole from its pin, and knee-forward sign. */
  slide: number;
  kneeOk: boolean;
}

const _h = new THREE.Vector3();
const _k = new THREE.Vector3();
const _a = new THREE.Vector3();
const _t = new THREE.Vector3();
const _g = new THREE.Vector3();
const _d = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _rest = new THREE.Vector3();
const _from = new THREE.Vector3();
const _to = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _p = new THREE.Quaternion();
const _w = new THREE.Quaternion();
const _gq = new THREE.Quaternion();
const _w2 = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _st = new THREE.Vector3();
const _w3 = new THREE.Vector3();
const IDENT = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

/** Rotate `bone` by a world-space delta: local' = parent⁻¹ · qDelta · parent · local. */
function turnWorld(bone: THREE.Object3D, q: THREE.Quaternion) {
  bone.parent!.getWorldQuaternion(_p);
  bone.quaternion.premultiply(_p).premultiply(q).premultiply(_p.invert());
}

export class FootIKSolver {
  /** 1 = full IK, 0 = off but for the floor clamp (knockdowns, death rolls). Eased by the caller. */
  enabled = 1;
  /** Fired when a foot comes down: world position of the sole and its downward speed (units/s). */
  onPlant: (pos: THREE.Vector3, speed: number, side: 'Left' | 'Right') => void = () => undefined;
  /**
   * Stance: where each planted foot stands relative to where the clip puts it (ground units; x =
   * the character's left, z = its front). The feet step into a changed stance.
   */
  readonly stance = { Left: new THREE.Vector2(), Right: new THREE.Vector2() };
  readonly legs: Leg[] = [];
  /** Weight transfer during a step: the pelvis leans over the standing feet (ground units). */
  private readonly sway = new THREE.Vector2();
  /** Pelvis travel allowed below the stance (fraction of the leg). Raised only for a topple or a death. */
  maxDrop = MAX_DROP;
  /** Extra downward travel asked for by the rig (world units), on top of what the clips do. */
  sag = 0;
  /** An animator has the hips (0..1): they go as far as the legs can follow. */
  free = 0;
  /** How fast the hips answer: stiffer while a jump or a landing goes through the knees. */
  stiff = PELVIS_OMEGA;
  /** The forebody is reared up (0..1): the front legs hang as the pose has them instead of standing on their spots. */
  aloft = 0;
  /** The whole body off the ground (leg lengths), legs as the pose has them: a jump that is in the clip. */
  hover = 0;
  private flew = 0;
  /** In the air (0..1): the feet come up under the body and trail behind it, toes down. */
  air = 0;
  /** Travel the rig adds above the skeleton (pivot offset, ground space): not part of the stance. */
  readonly carry = new THREE.Vector3();
  /** Diagnostics: pelvis offset from its stance position (world units), and stance count. */
  readonly pelvis = new THREE.Vector3();
  private pelvisV = new THREE.Vector3();
  private hipRef = new THREE.Vector3();
  private refDrop = 0;
  locks = 0;
  /** World units per ground unit. */
  private unitScale = 1;
  private hips: THREE.Bone | undefined;
  private rootScale: number;
  private first = true;

  /** Build with the skeleton in its rest pose (feet flat on the floor). */
  constructor(private rig: FootIKRig) {
    rig.ground.updateWorldMatrix(true, true);
    this.hips = rig.bone('Hips');
    this.rootScale = rig.root.scale.x;
    const space = rig.root.parent ?? rig.ground;
    const rootInv = rig.root.getWorldQuaternion(new THREE.Quaternion()).invert();
    for (const name of ['Left', 'Right', 'LeftFore', 'RightFore'] as const) {
      const side = name.startsWith('Left') ? 'Left' : 'Right';
      const up = rig.bone(`${name}UpLeg`);
      const low = rig.bone(`${name}Leg`);
      const foot = rig.bone(`${name}Foot`);
      if (!up || !low || !foot) continue;
      const hipW = up.getWorldPosition(new THREE.Vector3());
      const kneeW = low.getWorldPosition(new THREE.Vector3());
      const ankleW = foot.getWorldPosition(new THREE.Vector3());
      const ankle = space.worldToLocal(ankleW.clone());
      const floor = rig.soleY?.[name] ?? 0;
      const upLocal = UP.clone().applyQuaternion(foot.getWorldQuaternion(new THREE.Quaternion()).invert());
      const length = hipW.distanceTo(kneeW) + kneeW.distanceTo(ankleW);
      // The leg's own bend: the knee's offset from the hip→ankle line in the rest pose, if it has one.
      const line = ankleW.clone().sub(hipW).normalize();
      const bend = kneeW.clone().sub(hipW);
      bend.addScaledVector(line, -bend.dot(line));
      const poleLocal = bend.length() > 0.08 * length ? bend.normalize().applyQuaternion(rootInv) : new THREE.Vector3(0, 0, 1);
      this.legs.push({
        side, fore: name.endsWith('Fore'), up, low, foot, sole: Math.max(0.01, ankle.y - floor), length, unit: Math.max(1, length / 2.5), upLocal, poleLocal,
        pin: new THREE.Vector3(), pinQuat: new THREE.Quaternion(), hasQuat: false, weight: 1, planted: true, lift: 0, paw: 0, pawUp: false, own: new THREE.Vector3(), touch: false, off: new THREE.Vector2(), step: null, contact: new THREE.Vector3(),
        dbg: { hip: new THREE.Vector3(), knee: new THREE.Vector3(), ankle: new THREE.Vector3(), pole: new THREE.Vector3() }, slide: 0, kneeOk: true,
      });
    }
  }

  /** Measured ankle-above-sole offsets (ground units), for tests. */
  get soleOffsets() {
    return this.legs.map((l) => +l.sole.toFixed(3));
  }

  /** Take a new stance on the next solve (spawns, scene changes). The only way a foot ever moves. */
  reset() {
    this.first = true;
  }

  /** The body moved by (dx, dz) ground units: feet on the floor stay where they are in the world. */
  shift(dx: number, dz: number) {
    for (const leg of this.legs) if (!leg.step) leg.off.set(leg.off.x - dx, leg.off.y - dz);
  }
  /** Drag every foot back under the body (0..1 of what is left): a skid, or a jump. */
  /** The body turned by `yaw` about its own middle: the planted feet stay where they are on the ground. */
  turn(yaw: number) {
    const c = Math.cos(yaw), n = Math.sin(yaw);
    for (const leg of this.legs) if (!leg.step) {
      const x = leg.pin.x + leg.off.x, z = leg.pin.z + leg.off.y;
      leg.off.set(x * c - z * n - leg.pin.x, x * n + z * c - leg.pin.z);
    }
  }
  gather(k: number) {
    for (const leg of this.legs) if (!leg.step) leg.off.multiplyScalar(1 - k);
  }
  /** Lift a foot towards `to` (offset from its latched spot at the end of the step). */
  lift(leg: Leg, to: THREE.Vector2) {
    leg.step = { from: leg.off.clone(), to: to.clone(), t: 0 };
  }
  /** Advance a swinging foot to `t`; true on the frame it comes down. */
  swing(leg: Leg, t: number): boolean {
    const st = leg.step;
    if (!st) return false;
    st.t = Math.min(1, t);
    // Peeled off slowly, carried through, set down flat: most of the height is in the first half.
    const k = st.t * st.t * (3 - 2 * st.t);
    leg.off.lerpVectors(st.from, st.to, k);
    leg.lift = STEP_LIFT * (leg.length / this.unitScale) * Math.sin(Math.PI * Math.pow(st.t, 0.8));
    if (st.t < 1) return false;
    leg.step = null;
    leg.lift = 0;
    leg.touch = true;
    return true;
  }
  /** Put every foot down on its spot at once (a scene change, or the end of a jump). */
  square() {
    for (const leg of this.legs) {
      leg.off.set(0, 0);
      leg.step = null;
      leg.lift = leg.paw = 0;
      leg.pawUp = false;
    }
  }
  get stepping() {
    return this.legs.some((l) => l.step !== null);
  }

  solve(dt: number) {
    const { rig } = this;
    // A chassis popping in is scaled from zero: nothing to ground until it is full size.
    if (!this.legs.length || Math.abs(rig.root.scale.x - this.rootScale) > 1e-3) {
      this.first = true;
      return;
    }
    const ground = rig.ground;
    ground.updateWorldMatrix(true, true);
    ground.getWorldQuaternion(_gq);
    const gs = ground.getWorldScale(_s).y || 1;
    const on = THREE.MathUtils.clamp(this.enabled, 0, 1);
    this.unitScale = gs;

    if (!this.hips) return;

    // 1. Take the stance once: floor spots, headings and the pelvis height the legs can carry.
    if (this.first) {
      this.first = false;
      this.locks++;
      this.square();
      this.hipRef.copy(ground.worldToLocal(this.hips.getWorldPosition(_h))).sub(this.carry);
      this.refDrop = -Infinity;
      for (const leg of this.legs) {
        ground.worldToLocal(leg.foot.getWorldPosition(_a)).sub(this.carry);
        ground.worldToLocal(leg.up.getWorldPosition(_h)).sub(this.carry);
        const st = this.stanceOf(leg);
        let wx = _a.x + st.x, wz = _a.z + st.z;
        // The stance may not ask for a spot the hip cannot comfortably stand over.
        const span = Math.hypot(wx - _h.x, wz - _h.z), most = (leg.length * 0.5) / gs;
        if (span > most) {
          wx = _h.x + ((wx - _h.x) * most) / span;
          wz = _h.z + ((wz - _h.z) * most) / span;
        }
        leg.pin.set(wx, 0, wz);
        leg.hasQuat = false;
        leg.planted = true;
        leg.weight = 1;
        const reach = (leg.length * STANCE_REACH) / gs;
        const flat = Math.hypot(_h.x - wx, _h.z - wz);
        this.refDrop = Math.max(this.refDrop, _h.y - leg.sole - Math.sqrt(Math.max(0, reach * reach - flat * flat)));
      }
      // Stand no higher than the straighter leg allows, and no lower than the clip already does.
      this.refDrop = Math.max(0, this.refDrop);
      this.pelvis.set(0, 0, 0);
      this.pelvisV.set(0, 0, 0);
    }
    const high = (this.hover * this.legs[0].length) / gs, flying = THREE.MathUtils.smoothstep(this.hover, 0.01, 0.1);
    const target = (leg: Leg, out: THREE.Vector3) => {
      out.set(leg.pin.x, leg.sole + high, leg.pin.z);
      out.x += leg.off.x;
      out.z += leg.off.y;
      out.y += leg.lift;
      if (this.air > 0) {
        // One knee drawn up, the other leg left behind.
        const long = leg.length / gs, lead = leg.side === 'Left';
        out.y += this.air * (lead ? 0.36 : 0.2) * long;
        out.z -= this.air * ((lead ? 0.12 : 0.3) * long + leg.pin.z * 0.5);
        out.x -= this.air * leg.pin.x * 0.25;
      }
      return out;
    };

    // 2. Pelvis governor.
    {
      const len = this.legs[0].length / gs;
      // Weight goes over the standing feet while another swings.
      let sx = 0, sz = 0, up = 0;
      for (const leg of this.legs) {
        if (!leg.step) continue;
        const k = Math.sin(Math.PI * leg.step.t);
        sx -= (leg.pin.x - this.hipRef.x) * k;
        sz -= (leg.pin.z - this.hipRef.z) * k;
        up++;
      }
      if (up) {
        sx /= up;
        sz /= up;
      }
      const lean = up ? Math.min(1, (0.05 * len) / (Math.hypot(sx, sz) || 1)) : 0;
      this.sway.set(sx * lean, sz * lean);
      const spread = Math.max(...this.legs.map((l) => l.off.length())) / len;
      const now = ground.worldToLocal(this.hips.getWorldPosition(_g)).clone();
      _t.copy(now).sub(this.hipRef);
      _t.x += this.sway.x;
      _t.z += this.sway.y;
      // A wide step sinks the hips between the feet.
      _t.y = THREE.MathUtils.clamp(_t.y - this.sag / gs - 0.16 * spread * len, -(Math.max(this.maxDrop, 0.5 * this.free) + Math.min(0.2 * spread, this.legs.length > 2 ? 1 : 0.004)) * len, Math.max(MAX_RISE, 0.1 * this.free) * len);
      const flat = Math.hypot(_t.x, _t.z), most = Math.max(MAX_SHIFT, 0.5 * this.free) * len;
      if (flat > most) {
        _t.x *= most / flat;
        _t.z *= most / flat;
      }
      if (dt > 0) {
        const e = Math.exp(-this.stiff * dt);
        for (const k of ['x', 'y', 'z'] as const) {
          const d = this.pelvis[k] - _t[k];
          const tmp = (this.pelvisV[k] + this.stiff * d) * dt;
          this.pelvisV[k] = (this.pelvisV[k] - this.stiff * tmp) * e;
          this.pelvis[k] = _t[k] + (d + tmp) * e;
        }
      }
      // Never beyond what both legs can reach: pull the sideways travel in until they can.
      const want = _k.copy(this.hipRef).setY(this.hipRef.y - this.refDrop + high).add(this.pelvis);
      const over = () => {
        let o = 0;
        for (const leg of this.legs) {
          if (leg.pawUp) continue;
          leg.up.getWorldPosition(_h);
          // Its length as it is now: a swelling ribcage stretches and shortens the front legs.
          const long = leg.fore ? _h.distanceTo(leg.low.getWorldPosition(_a)) + _a.distanceTo(leg.foot.getWorldPosition(_t)) : leg.length;
          ground.worldToLocal(_h).sub(now).add(want);
          target(leg, _a);
          o = Math.max(o, _h.distanceTo(_a) - (long * (leg.fore ? 0.96 : MAX_REACH)) / gs);
        }
        return o;
      };
      for (let i = 0; i < 6 && over() > 0; i++) {
        want.x = this.hipRef.x + (want.x - this.hipRef.x) * 0.6;
        want.z = this.hipRef.z + (want.z - this.hipRef.z) * 0.6;
      }
      // …then sink until the furthest foot is in reach. A slanted leg gains less than the hips drop, so
      // take a few bites at it. Four legs share one pelvis and need more give.
      let give = ((this.legs.length > 2 ? 0.17 : 0.03) + 0.7 * spread) * len;
      for (let i = 0; i < 5 && give > 0; i++) {
        const o = over();
        if (o <= 1e-4) break;
        const dy = Math.min(1.2 * o, give);
        want.y -= dy;
        give -= dy;
      }
      const parent = this.hips.parent!;
      _d.copy(want).sub(now).multiplyScalar(on);
      ground.localToWorld(_t.copy(now).add(_d)).sub(ground.localToWorld(_a.copy(now)));
      _d.copy(_t).applyQuaternion(parent.getWorldQuaternion(_p).invert()).divideScalar(parent.getWorldScale(_s).y || 1);
      this.hips.position.add(_d);
      this.hips.updateWorldMatrix(false, true);
    }

    // 3. Two-bone solve per leg on world-space joints. Front legs hang from a ribcage that swells
    // unevenly as it breathes, which skews the solve: they take a few more passes to close the gap.
    const fore = this.legs.filter((l) => l.fore);
    // A shoulder thrown out of reach takes its paw with it, off the ground and into the swipe: dragged
    // along the floor it would look like ice. It comes down on the same spot once the leg reaches it.
    for (const leg of fore) {
      leg.up.getWorldPosition(_h);
      const long = _h.distanceTo(leg.low.getWorldPosition(_a)) + _a.distanceTo(leg.foot.getWorldPosition(_t));
      const reach = _h.distanceTo(ground.localToWorld(target(leg, _a))) / long;
      ground.worldToLocal(leg.own.copy(leg.foot.getWorldPosition(_t)));
      const was = leg.paw;
      leg.pawUp = !leg.step && this.air === 0 && (this.aloft > 0.03 || reach > (leg.pawUp ? 0.95 : 0.975));
      leg.paw = THREE.MathUtils.clamp(leg.paw + (leg.pawUp ? 9 : -7) * dt, 0, 1);
      if (was > 0 && leg.paw === 0) this.onPlant(this.pinWorld(leg), 2, leg.side);
    }
    for (const leg of [...this.legs, ...fore, ...fore, ...fore, ...fore]) {
      const w = leg.weight * on * (1 - flying);
      leg.up.getWorldPosition(_h);
      if (leg.touch) {
        // A step lands where the leg can stand this very frame. Put down any further out, the foot would
        // glide the last of the way to its spot once the hips had followed.
        leg.touch = false;
        ground.worldToLocal(_t.copy(_h));
        target(leg, _a);
        const dx = _a.x - _t.x, dz = _a.z - _t.z, flat = Math.hypot(dx, dz), r = (leg.length * 0.995) / gs;
        const far = Math.sqrt(Math.max(0, r * r - (_t.y - leg.sole) ** 2));
        if (flat > far) {
          leg.off.x -= dx * (1 - far / flat);
          leg.off.y -= dz * (1 - far / flat);
        }
      }
      leg.low.getWorldPosition(_k);
      leg.foot.getWorldPosition(_a);
      // Goal: the pin blended against the clip, and never under the floor even with IK off.
      ground.worldToLocal(_g.copy(_a));
      target(leg, _t);
      if (flying > 0) {
        // It stands with its knees a little bent: hung out straight, the legs would eat that much of the jump.
        const hip = ground.worldToLocal(_w3.copy(_h)).y - high - leg.sole;
        _g.y += Math.max(0, leg.length / gs - hip) * flying;
      }
      _t.lerpVectors(_g, _t, w);
      if (leg.paw > 0) {
        // Held at what the leg can span, and clear of the floor.
        const k = leg.paw * leg.paw * (3 - 2 * leg.paw);
        ground.worldToLocal(_w3.copy(_h));
        _t.lerp(_w3.set(_w3.x + (_t.x - _w3.x) * 0.72, _t.y, _w3.z + (_t.z - _w3.z) * 0.72), k);
        _t.y += (k * 0.16 * leg.length) / gs;
      }
      if (leg.fore && this.aloft > 0) _t.lerp(leg.own, this.aloft * this.aloft * (3 - 2 * this.aloft));
      const sunk = _t.y < leg.sole;
      if (sunk) _t.y = leg.sole;
      const solveIt = w > 0.001 || sunk || flying > 0;
      if (solveIt) {
        ground.localToWorld(_t);
        const l1 = _h.distanceTo(_k), l2 = _k.distanceTo(_a);
        _d.subVectors(_t, _h);
        const dist = THREE.MathUtils.clamp(_d.length(), Math.abs(l1 - l2) + 1e-3, (l1 + l2) * 0.9995);
        _d.normalize();
        // Pole: the leg's rest bend direction, pulled towards where the clip already has the knee
        // as long as that is on the same side — so a knee can never flip backwards.
        rig.root.getWorldQuaternion(_w);
        _rest.copy(leg.poleLocal).applyQuaternion(_w);
        _rest.addScaledVector(_d, -_rest.dot(_d));
        if (_rest.lengthSq() < 1e-6) _rest.set(1, 0, 0).applyQuaternion(_w);
        _rest.normalize();
        _pole.subVectors(_k, _h);
        _pole.addScaledVector(_d, -_pole.dot(_d));
        const bent = _pole.length();
        const agree = bent > 0.03 * leg.length ? Math.max(0, _pole.dot(_rest) / bent) : 0;
        _pole.multiplyScalar(bent > 1e-6 ? agree / bent : 0).addScaledVector(_rest, 0.35).normalize();
        const along = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
        const out = Math.sqrt(Math.max(0, l1 * l1 - along * along));
        const knee = _g.copy(_h).addScaledVector(_d, along).addScaledVector(_pole, out);
        leg.dbg.pole.copy(_h).addScaledVector(_d, along).addScaledVector(_pole, leg.length * 0.6);

        _from.subVectors(_k, _h).normalize();
        _to.subVectors(knee, _h).normalize();
        turnWorld(leg.up, _q.setFromUnitVectors(_from, _to));
        leg.up.updateWorldMatrix(false, true);

        leg.low.getWorldPosition(_k);
        leg.foot.getWorldPosition(_a);
        _from.subVectors(_a, _k).normalize();
        _to.copy(_h).addScaledVector(_d, dist).sub(_k).normalize();
        turnWorld(leg.low, _q.setFromUnitVectors(_from, _to));
        leg.low.updateWorldMatrix(false, true);

        if (w > 0.001) {
          // Lay the foot flat on the floor with a world-up delta…
          leg.foot.getWorldQuaternion(_p);
          _from.copy(leg.upLocal).applyQuaternion(_p).normalize();
          _to.copy(UP).applyQuaternion(_gq);
          _q.setFromUnitVectors(_from, _to).slerp(IDENT, 1 - w);
          turnWorld(leg.foot, _q);
          // …and hold the heading it landed with, so a twisting torso cannot swivel it on the spot.
          if (leg.planted) {
            leg.foot.updateWorldMatrix(false, false);
            leg.foot.getWorldQuaternion(_w);
            if (!leg.hasQuat) {
              leg.pinQuat.copy(_gq).invert().multiply(_w);
              leg.hasQuat = true;
            } else {
              _q.copy(_gq);
              // Heel off first, toe down last.
              if (leg.step) _q.multiply(_w2.setFromAxisAngle(_h.set(leg.step.to.y - leg.step.from.y, 0, leg.step.from.x - leg.step.to.x).normalize(), 0.32 * Math.sin(Math.PI * leg.step.t)));
              if (this.air > 0) _q.multiply(_w2.setFromAxisAngle(_h.set(1, 0, 0), (leg.side === 'Left' ? 0.5 : 0.85) * this.air));
              _q.multiply(leg.pinQuat);
              _w.slerp(_q, w);
              leg.foot.parent!.getWorldQuaternion(_p);
              leg.foot.quaternion.copy(_p.invert()).multiply(_w);
            }
          }
        }
        leg.foot.updateWorldMatrix(false, true);
      }
      leg.up.getWorldPosition(leg.dbg.hip);
      leg.low.getWorldPosition(leg.dbg.knee);
      leg.foot.getWorldPosition(leg.dbg.ankle);
      if (!solveIt) leg.dbg.pole.copy(leg.dbg.knee);
      // Diagnostics: is the knee on its rest side of the hip→ankle line, and is a pinned sole on its pin.
      _d.subVectors(leg.dbg.ankle, leg.dbg.hip).normalize();
      _pole.subVectors(leg.dbg.knee, leg.dbg.hip);
      _pole.addScaledVector(_d, -_pole.dot(_d));
      _rest.copy(leg.poleLocal).applyQuaternion(rig.root.getWorldQuaternion(_w));
      leg.kneeOk = _pole.length() < 0.04 * leg.length || _pole.dot(_rest) > -0.02 * leg.length;
      ground.worldToLocal(_a.copy(leg.dbg.ankle));
      leg.slide = leg.planted && !leg.step && leg.paw === 0 && this.air === 0 && this.hover === 0 && w > 0.98 ? Math.hypot(_a.x - leg.pin.x - leg.off.x, _a.z - leg.pin.z - leg.off.y) : 0;
      ground.localToWorld(leg.contact.set(_a.x, 0, _a.z));
    }
    // Back on the ground after a jump: both feet at once.
    if (this.flew > 0.08 && this.hover < 0.02) {
      for (const leg of this.legs) if (!leg.fore) this.onPlant(this.pinWorld(leg), 7, leg.side);
      this.flew = 0;
    } else this.flew = this.hover < 0.02 ? 0 : Math.max(this.flew, this.hover);
  }

  /** The leg's stance offset turned from the character's frame into ground space. */
  private stanceOf(leg: Leg) {
    const s = this.stance[leg.side];
    this.rig.root.getWorldQuaternion(_q);
    this.rig.ground.getWorldQuaternion(_p);
    _q.premultiply(_p.invert());
    return _st.set(s.x, 0, s.y).applyQuaternion(_q).setY(0);
  }

  /** How far each sole is from the floor right now (ground units; 0 = flush). For tests. */
  soleHeights(): number[] {
    return this.legs.map((leg) => +(this.rig.ground.worldToLocal(leg.foot.getWorldPosition(new THREE.Vector3())).y - leg.sole).toFixed(4));
  }

  /** World position of a leg's floor pin. */
  pinWorld(leg: Leg, out = new THREE.Vector3()) {
    return this.rig.ground.localToWorld(out.set(leg.pin.x + leg.off.x, 0, leg.pin.z + leg.off.y));
  }
}

/**
 * Debug gizmos for one solver: floor pins (green = pinned, yellow = lifted or stepping), leg bone
 * lines (red if a knee is on the wrong side) and knee pole targets. Add `object` to the scene.
 */
export class FootIKDebug {
  readonly object = new THREE.Group();
  private pins: THREE.Mesh[] = [];
  private poles: THREE.Mesh[] = [];
  private lines: THREE.Line[] = [];

  constructor(private ik: () => FootIKSolver | null) {
    this.object.visible = false;
    this.object.renderOrder = 999;
  }

  private make(n: number) {
    const mat = (c: number) => new THREE.MeshBasicMaterial({ color: c, depthTest: false, transparent: true, opacity: 0.95, fog: false, toneMapped: false });
    while (this.pins.length < n) {
      const pin = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.7, 28), mat(0x35ff6a));
      pin.rotation.x = -Math.PI / 2;
      const pole = new THREE.Mesh(new THREE.OctahedronGeometry(0.22), mat(0x4fc3ff));
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, fog: false, toneMapped: false }));
      line.frustumCulled = false;
      for (const o of [pin, pole, line]) {
        o.renderOrder = 999;
        this.object.add(o);
      }
      this.pins.push(pin);
      this.poles.push(pole);
      this.lines.push(line);
    }
  }

  update() {
    if (!this.object.visible) return;
    const ik = this.ik();
    const legs = ik ? ik.legs : [];
    this.make(legs.length);
    this.pins.forEach((pin, i) => {
      const leg = legs[i];
      pin.visible = this.poles[i].visible = this.lines[i].visible = !!leg;
      if (!leg || !ik) return;
      ik.pinWorld(leg, pin.position);
      pin.position.y += 0.06;
      (pin.material as THREE.MeshBasicMaterial).color.setHex(leg.planted && !leg.step ? 0x35ff6a : 0xffd21f);
      this.poles[i].position.copy(leg.dbg.pole);
      const line = this.lines[i];
      (line.material as THREE.LineBasicMaterial).color.setHex(leg.kneeOk ? 0xffffff : 0xff2030);
      const p = line.geometry.attributes.position as THREE.BufferAttribute;
      [leg.dbg.hip, leg.dbg.knee, leg.dbg.ankle, leg.contact].forEach((v, k) => p.setXYZ(k, v.x, v.y, v.z));
      p.needsUpdate = true;
    });
  }
}
