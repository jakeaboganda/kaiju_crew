// What ties the squad to the ground it stands on: a soft dark pool under every mech, and in the victory
// shot a rain-slicked floor that gives a broken, smeared picture of them back. The mirror sees nothing but
// the squad and the lights on it, at half size, and only while that shot is up.
import * as THREE from 'three';

const LAYER = 5, MOST = 6;

export interface Standing {
  /** World position of its feet, and its height. */
  pos: THREE.Vector3;
  h: number;
  color: THREE.ColorRepresentation;
  /** Where its ankles are, when the rig can say. */
  feet: THREE.Vector3[];
}

let soft: THREE.Texture | null = null;
function softDisc() {
  if (soft) return soft;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!, r = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  r.addColorStop(0, 'rgba(0,0,0,1)');
  r.addColorStop(0.45, 'rgba(0,0,0,0.85)');
  r.addColorStop(0.75, 'rgba(0,0,0,0.3)');
  r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  return (soft = new THREE.CanvasTexture(c));
}

/** Shade under every mech: a wide soft pool for the body and a tight dark one under each foot. They stand with their feet
    nearly a body apart, so the pool alone would lie in the gap. Gone by the time it is a body off the ground. */
export class ContactShade {
  readonly group = new THREE.Group();
  private discs = Array.from({ length: MOST * 3 }, () => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: softDisc(), transparent: true, depthWrite: false, fog: false, toneMapped: false }));
    m.renderOrder = 5;
    m.visible = false;
    this.group.add(m);
    return m;
  });
  update(list: Standing[], strength: number) {
    this.discs.forEach((m, i) => {
      const s = list[Math.floor(i / 3)], n = i % 3, at = s && (n ? s.feet[n - 1] : s.pos);
      // An ankle rides about a tenth of the body up when its foot is flat.
      const off = at ? Math.max(0, at.y / s.h - (n ? 0.12 : 0)) * (n ? 3 : 1) : 1;
      m.visible = !!at && off < 1 && strength > 0;
      if (!m.visible) return;
      m.position.set(at.x, 0.04 + 0.002 * n, at.z);
      m.scale.setScalar(s.h * (n ? 0.7 : 1.8) * (1 + 0.5 * off));
      m.material.opacity = strength * (n ? 1 : 0.7) * (1 - off) ** 2;
    });
  }
  /** Mechs with shade under them. */
  get shown() {
    return this.discs.filter((d, i) => i % 3 === 0 && d.visible).length;
  }
}

export class WetFloor {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private target = new THREE.WebGLRenderTarget(960, 540, { type: THREE.HalfFloatType });
  private eye = new THREE.PerspectiveCamera();
  private u = {
    tMirror: { value: this.target.texture }, uMat: { value: new THREE.Matrix4() }, uTime: { value: 0 }, uGain: { value: 0 }, uMid: { value: new THREE.Vector3() }, uH: { value: 1 },
    uAt: { value: Array.from({ length: MOST }, () => new THREE.Vector3()) }, uTint: { value: Array.from({ length: MOST }, () => new THREE.Color()) }, uN: { value: 0 },
  };
  /** Pictures taken so far (for the checks). */
  drawn = 0;

  constructor() {
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: /* glsl */ `uniform mat4 uMat; varying vec4 vM; varying vec3 vW;
        void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vM = uMat * w; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */ `uniform sampler2D tMirror; uniform float uTime; uniform float uGain; uniform vec3 uMid; uniform float uH; uniform vec3 uAt[${MOST}]; uniform vec3 uTint[${MOST}]; uniform int uN;
        varying vec4 vM; varying vec3 vW;
        float h(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
        float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
        void main() {
          vec2 p = vW.xz / uH;
          // Standing water in the dips of the paving, a film everywhere else.
          float dip = n(p * 0.9 + 3.0) * 0.6 + n(p * 2.3) * 0.28 + n(p * 6.1) * 0.12;
          float wet = mix(0.4, 1.0, smoothstep(0.38, 0.6, dip));
          vec2 wob = vec2(n(p * 9.0 + uTime * 0.35), n(p * 9.0 + 7.0 - uTime * 0.3)) - 0.5;
          wob += 0.5 * (vec2(n(p * 27.0 - uTime * 0.6), n(p * 27.0 + 5.0)) - 0.5);
          vec2 uv = vM.xy / vM.w;
          float d = distance(vW, cameraPosition) / uH;
          // Rough water smears a picture upwards far more than sideways, and more the further it has come.
          vec2 px = vec2(0.0035, 0.017) * mix(1.7, 0.8, smoothstep(0.38, 0.6, dip));
          vec4 sum = vec4(0.0);
          float all = 0.0;
          for (int i = -3; i <= 3; i++) {
            float k = float(i), g = exp(-k * k * 0.16);
            sum += texture2D(tMirror, uv + wob * vec2(0.010, 0.016) + px * vec2(0.6 * sin(k * 2.4), k * 0.55)) * g;
            all += g;
          }
          sum /= all;
          vec3 v = normalize(cameraPosition - vW);
          float fres = 0.34 + 0.66 * pow(1.0 - max(v.y, 0.0), 3.0);
          float edge = 1.0 - smoothstep(2.6, 5.2, length((vW.xz - uMid.xz) / uH));
          // Their own lamps and paint, run out across the wet towards the lens.
          vec3 glow = vec3(0.0);
          vec2 to = normalize(cameraPosition.xz - uMid.xz);
          for (int i = 0; i < ${MOST}; i++) {
            if (i >= uN) break;
            vec2 q = (vW.xz - uAt[i].xz) / uH;
            float a = dot(q, to), b = dot(q, vec2(-to.y, to.x));
            glow += uTint[i] * exp(-pow((a - 0.75) / 0.85, 2.0) - pow((b + wob.x * 0.25) / 0.26, 2.0));
          }
          float k = uGain * edge * wet;
          float cover = clamp(sum.a, 0.0, 1.0) * k * fres;
          // Premultiplied: the picture hides the floor's own shine where it lies, the glow only adds.
          gl_FragColor = vec4(sum.rgb * k * fres + glow * 0.075 * k, cover * 0.85);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, fog: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    }));
    this.mesh.position.y = 0.035;
    this.mesh.renderOrder = 4;
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
  }

  /** `gain` 0 puts it away. */
  update(dt: number, gain: number, list: Standing[], mid: THREE.Vector3) {
    this.u.uGain.value += (gain - this.u.uGain.value) * Math.min(1, dt * 3);
    this.mesh.visible = this.u.uGain.value > 0.01 && gain > 0 && list.length > 0;
    if (!this.mesh.visible) return void (this.u.uGain.value = gain > 0 ? this.u.uGain.value : 0);
    const h = list[0].h;
    this.u.uTime.value += dt;
    this.u.uH.value = h;
    this.u.uMid.value.copy(mid);
    this.u.uN.value = Math.min(MOST, list.length);
    list.slice(0, MOST).forEach((s, i) => {
      this.u.uAt.value[i].copy(s.pos);
      this.u.uTint.value[i].set(s.color);
    });
    this.mesh.position.x = mid.x;
    this.mesh.position.z = mid.z;
    this.mesh.scale.set(h * 12, 1, h * 12);
  }

  /** The squad as the floor sees it. Call after the camera has been placed, before the picture is drawn. */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, squad: THREE.Object3D) {
    if (!this.mesh.visible) return;
    // Lights are picked by layer like everything else; the same set keeps the same shaders.
    scene.traverse((o) => void ((o as THREE.Light).isLight && o.layers.enable(LAYER)));
    squad.traverse((o) => void ((o as THREE.Mesh).isMesh && !(o as THREE.Mesh & { material: THREE.Material }).material.transparent && o.layers.enable(LAYER)));
    const e = this.eye, m = camera.matrixWorld.elements;
    camera.updateMatrixWorld();
    e.fov = camera.fov;
    e.aspect = camera.aspect;
    e.near = camera.near;
    e.far = camera.far;
    e.position.set(m[12], -m[13], m[14]);
    e.up.set(m[4], -m[5], m[6]);
    e.lookAt(m[12] - m[8], -(m[13] - m[9]), m[14] - m[10]);
    e.updateMatrixWorld();
    e.updateProjectionMatrix();
    e.layers.set(LAYER);
    // Where a point of the floor lies in that eye's picture.
    this.u.uMat.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(e.projectionMatrix).multiply(e.matrixWorldInverse);
    const was = { target: renderer.getRenderTarget(), shadows: renderer.shadowMap.autoUpdate, alpha: renderer.getClearAlpha(), tone: renderer.toneMapping, auto: renderer.autoClear, bg: scene.background };
    renderer.getClearColor(_c);
    renderer.shadowMap.autoUpdate = false;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.autoClear = true;
    scene.background = null;
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, e);
    renderer.setRenderTarget(was.target);
    renderer.setClearColor(_c, was.alpha);
    renderer.shadowMap.autoUpdate = was.shadows;
    renderer.toneMapping = was.tone;
    renderer.autoClear = was.auto;
    scene.background = was.bg;
    this.drawn++;
  }
}
const _c = new THREE.Color();
