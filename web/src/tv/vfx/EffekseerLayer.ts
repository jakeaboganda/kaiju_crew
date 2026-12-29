// EffekseerForWebGL (WASM), loaded only when the manifest lists at least one authored effect.
import type * as THREE from 'three';

const RUNTIME = '/vendor/effekseer/effekseer.min.js';
const WASM = '/vendor/effekseer/effekseer.wasm';

export interface EfkHandle {
  readonly exists: boolean;
  stop(): void;
  stopRoot(): void;
  setLocation(x: number, y: number, z: number): void;
  setRotation(x: number, y: number, z: number): void;
  setScale(x: number, y: number, z: number): void;
  setSpeed(v: number): void;
}
interface EfkContext {
  init(gl: WebGL2RenderingContext | WebGLRenderingContext, settings?: object): void;
  update(frames: number): void;
  draw(): void;
  setProjectionMatrix(m: ArrayLike<number>): void;
  setCameraMatrix(m: ArrayLike<number>): void;
  setRestorationOfStatesFlag(on: boolean): void;
  loadEffect(path: string, scale: number, onload: () => void, onerror: (reason: string, path: string) => void): object;
  play(effect: object, x: number, y: number, z: number): EfkHandle | null;
}
interface EfkGlobal {
  initRuntime(wasm: string, onload: () => void, onerror: () => void): void;
  createContext(): EfkContext;
}

let runtime: Promise<EfkGlobal> | null = null;
function loadRuntime(): Promise<EfkGlobal> {
  return (runtime ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = RUNTIME;
    s.onerror = () => reject(new Error(`${RUNTIME} did not load`));
    s.onload = () => {
      const efk = (window as any).effekseer as EfkGlobal;
      efk.initRuntime(WASM, () => resolve(efk), () => reject(new Error(`${WASM} did not load`)));
    };
    document.head.appendChild(s);
  }));
}

export class EffekseerLayer {
  private ctx: EfkContext | null = null;
  private effects = new Map<string, object>();
  private live = new Set<EfkHandle>();
  private speed = 1;

  constructor(private renderer: THREE.WebGLRenderer) {}

  /** Load the runtime and every effect in `files` (slot → file). Rejects with the first problem. */
  async load(files: Record<string, { file: string; scale?: number }>): Promise<void> {
    const efk = await loadRuntime();
    const ctx = efk.createContext();
    ctx.init(this.renderer.getContext(), { instanceMaxCount: 6000, squareMaxCount: 12000 });
    // three.js re-establishes its own state after every draw (resetState), so Effekseer need not.
    ctx.setRestorationOfStatesFlag(false);
    this.renderer.resetState();
    this.ctx = ctx;
    const jobs = Object.entries(files).map(([slot, f]) => new Promise<void>((resolve, reject) => {
      const e = ctx.loadEffect(f.file, f.scale ?? 1, () => {
        this.effects.set(slot, e);
        resolve();
      }, (reason, path) => reject(new Error(`${slot}: ${reason} (${path})`)));
    }));
    const bad = (await Promise.allSettled(jobs)).filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    this.renderer.resetState();
    if (bad.length) throw bad[0].reason;
  }

  has(slot: string) {
    return this.effects.has(slot);
  }
  get slots() {
    return [...this.effects.keys()];
  }
  get playing() {
    return this.live.size;
  }

  play(slot: string, at: THREE.Vector3, dir: THREE.Vector3 | undefined, scale: number): EfkHandle | null {
    const e = this.effects.get(slot);
    const h = e && this.ctx ? this.ctx.play(e, at.x, at.y, at.z) : null;
    if (!h) return null;
    // Effects are authored facing +Z.
    if (dir) h.setRotation(-Math.asin(Math.max(-1, Math.min(1, dir.y))), Math.atan2(dir.x, dir.z), 0);
    h.setScale(scale, scale, scale);
    h.setSpeed(this.speed);
    this.live.add(h);
    return h;
  }

  /** 1 = real time, 0 = frozen. Applied to every effect in flight. */
  setSpeed(v: number) {
    if (v === this.speed) return;
    this.speed = v;
    for (const h of this.live) h.setSpeed(v);
  }

  update(dt: number) {
    if (!this.ctx) return;
    this.ctx.update(dt * 60);
    for (const h of this.live) if (!h.exists) this.live.delete(h);
  }

  /** Straight onto the finished, tone-mapped picture, so sparks stay incandescent. */
  draw(camera: THREE.PerspectiveCamera) {
    if (!this.ctx || !this.live.size) return;
    this.renderer.setRenderTarget(null);
    this.ctx.setProjectionMatrix(camera.projectionMatrix.elements);
    this.ctx.setCameraMatrix(camera.matrixWorldInverse.elements);
    this.ctx.draw();
    this.renderer.resetState();
  }
}
