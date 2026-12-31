// The cut a plasma blade leaves in the air: a crescent bent round the thing it went into, white along its
// middle and burning out to the colour of the blade. It lives on real time, so it is still being drawn
// while the world stands still on the blow.
import * as THREE from 'three';

const STEPS = 40, SPAN = 2.15;
/** An arc in its own plane, a blade's breadth wide at the belly, bulging towards the lens. */
export function crescent(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry(), pos: number[] = [], uv: number[] = [], index: number[] = [];
  for (let i = 0; i <= STEPS; i++) {
    const u = i / STEPS, a = (u - 0.5) * SPAN, belly = Math.pow(Math.sin(Math.PI * u), 0.8);
    for (const s of [0, 1]) {
      const r = 1 - (1 - s) * 0.34 * belly;
      pos.push(Math.sin(a) * r, Math.cos(a) * r - 0.8, 0.3 * Math.cos(a) * (0.6 + 0.4 * s));
      uv.push(u, s);
    }
    if (i < STEPS) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  return g;
}
export type Cut = 'slash' | 'cleave' | 'parry';
const _z = new THREE.Vector3(), _x = new THREE.Vector3(), _y = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1);

export class PlasmaArc {
  readonly group = new THREE.Group();
  /** Cuts drawn so far, by kind, and where the last one was (for the checks). */
  readonly drawn = { slash: 0, cleave: 0, parry: 0, last: new THREE.Vector3() };
  private geo = crescent();
  private arcs = Array.from({ length: 8 }, () => {
    const mesh = new THREE.Mesh(this.geo, new THREE.ShaderMaterial({
      uniforms: { uT: { value: 2 }, uC: { value: new THREE.Color() } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `varying vec2 vUv; uniform float uT; uniform vec3 uC;
        void main() {
          // The point runs ahead over the first third; the tail burns out behind it.
          float head = smoothstep(0.0, 1.0, min(1.0, uT * 3.0)) * 1.08, tail = max(0.0, uT - 0.3) / 0.7;
          float drawn = smoothstep(head, head - 0.05, vUv.x) * smoothstep(tail * 1.1 - 0.35, tail * 1.1, vUv.x + 0.02);
          float across = vUv.y;
          float lip = smoothstep(0.0, 0.72, across) * smoothstep(1.0, 0.9, across);
          float core = smoothstep(0.7, 0.86, across) * smoothstep(0.99, 0.92, across);
          float tear = 0.8 + 0.2 * sin(vUv.x * 61.0 + across * 17.0 - uT * 30.0);
          float tips = smoothstep(0.0, 0.12, vUv.x) * smoothstep(1.0, 0.88, vUv.x);
          vec3 c = uC * lip * lip * 2.1 * tear + mix(uC, vec3(1.0), 0.85) * core * 1.7;
          float on = drawn * tips * (1.0 - tail * tail);
          // It covers what is behind it: light added to the white of a burst would not show at all.
          gl_FragColor = vec4(c * on, on * smoothstep(0.0, 0.3, across) * smoothstep(1.0, 0.95, across) * 0.92);
        }`,
      transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, fog: false,
    }));
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = 19;
    this.group.add(mesh);
    return { mesh, t: 9, dur: 0.22, wait: 0, at: new THREE.Vector3(), roll: 0, size: 1 };
  });

  /**
   * At a point on the outside of the body, `size` world units across. One stroke; two crossed, a moment
   * apart; or one drawn upwards by a parry.
   */
  cut(kind: Cut, at: THREE.Vector3, size: number, color: THREE.ColorRepresentation) {
    this.drawn[kind]++;
    this.drawn.last.copy(at);
    // Radians the arc is rolled in the picture. The mirrored one runs the other way.
    const strokes: [number, number, number][] = kind === 'slash' ? [[-0.785, 0.06, 0.32]] : kind === 'cleave' ? [[-0.785, 0.04, 0.44], [0.785, 0.12, 0.44]] : [[2.05, 0, 0.36]];
    for (const [roll, wait, dur] of strokes) {
      const a = this.arcs.reduce((p, q) => (q.t - q.wait > p.t - p.wait ? q : p));
      Object.assign(a, { t: 0, dur, wait, roll, size: size * (kind === 'cleave' ? 1.35 : kind === 'slash' ? 1.15 : 0.95) });
      a.at.copy(at);
      a.mesh.material.uniforms.uC.value.set(color);
    }
  }
  update(dtReal: number, camera: THREE.Camera) {
    for (const a of this.arcs) {
      a.t += dtReal;
      const k = (a.t - a.wait) / a.dur;
      a.mesh.visible = k >= 0 && k < 1;
      if (!a.mesh.visible) continue;
      a.mesh.material.uniforms.uT.value = k;
      // Square to the lens, then rolled; the arc's own bulge does the rest.
      camera.getWorldPosition(_z).sub(a.at).normalize();
      _x.set(0, 1, 0).cross(_z).normalize();
      _m.makeBasis(_x, _y.crossVectors(_z, _x), _z);
      a.mesh.quaternion.setFromRotationMatrix(_m).multiply(_q.setFromAxisAngle(Z, a.roll));
      a.mesh.position.copy(a.at);
      a.mesh.scale.setScalar(a.size * (0.92 + 0.14 * Math.min(1, k * 2)));
    }
  }
  clear() {
    for (const a of this.arcs) (a.t = 9), (a.wait = 0);
  }
}
