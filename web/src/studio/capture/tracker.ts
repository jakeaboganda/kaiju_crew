import type { PoseLandmarker } from '@mediapipe/tasks-vision';
import loaderUrl from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url';
import wasmUrl from '../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url';

// ---------------------------------------------------------------------------------------------
// The webcam, read live. Each picture goes from the camera to the body tracker in this page and is
// gone with the next one: nothing is recorded, stored or sent. What comes out are 33 points on a body.
// The package is held at 0.10.35: from 1.0.0 on it reports its use to Google.
// ---------------------------------------------------------------------------------------------

/** One point: where it is, and how sure the tracker is that it can see it (0..1). */
export interface Mark { x: number; y: number; z: number; seen: number }
export interface Seen {
  /** Seconds. */
  t: number;
  /** Metres from the middle of the hips: x to the person's left (when facing the camera), y up, z towards the camera. */
  body: Mark[];
  /** In the picture: x across in picture heights, y up, 0..1. */
  pic: Mark[];
  /** Two cameras saw it: its depth is as good as the rest. */
  deep?: boolean;
}

/** Points by name. */
export const P = { nose: 0, earL: 7, earR: 8, shoulderL: 11, shoulderR: 12, elbowL: 13, elbowR: 14, wristL: 15, wristR: 16, pinkyL: 17, pinkyR: 18, indexL: 19, indexR: 20, hipL: 23, hipR: 24, kneeL: 25, kneeR: 26, ankleL: 27, ankleR: 28 } as const;
export const LINES: [number, number][] = [[7, 0], [0, 8], [11, 12], [11, 13], [13, 15], [15, 19], [12, 14], [14, 16], [16, 20], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [27, 31], [24, 26], [26, 28], [28, 32]];

export class BodyTracker {
  readonly video = document.createElement('video');
  private mind: PoseLandmarker | null = null;
  private stream: MediaStream | null = null;
  private beat = 0;
  private closed = false;
  private last = -1;
  /** The camera's clock against the page's: pictures are stamped when they came, not when they were read. */
  private base = Infinity;
  private t = 0;
  /** Turn off while nobody needs it: the picture keeps running, the tracker rests. */
  awake = true;
  /** Milliseconds per picture, for the checks. */
  cost = 0;
  onSeen: (s: Seen | null) => void = () => undefined;
  onLost: (why: string) => void = () => undefined;

  /** The cameras there are. Browsers only name them once the page may use one. */
  static async cameras(): Promise<{ id: string; name: string }[]> {
    const all = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
    return all.filter((d) => d.kind === 'videoinput' && d.deviceId).map((d, i) => ({ id: d.deviceId, name: d.label.replace(/ \([0-9a-f]{4}:[0-9a-f]{4}\)$/, '') || `Camera ${i + 1}` }));
  }
  /** Which one it is looking through. */
  get camera() {
    return this.stream?.getVideoTracks()[0]?.getSettings().deviceId ?? '';
  }
  /** `camera`: the one to use. If it is not plugged in any more, whichever there is, unless it is `only` this one. `fast`: the lighter body model. */
  async open(camera = '', fast = false, only = false) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('The browser only gives a page the camera on localhost or over https. Open the studio on the computer that runs the server, at http://localhost:8080/studio.');
    try {
      const ask = (which: MediaTrackConstraints) => navigator.mediaDevices.getUserMedia({ audio: false, video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 }, ...which } });
      // Only "exact" is taken seriously.
      this.stream = await (camera ? ask({ deviceId: { exact: camera } }).catch((e: DOMException) => (!only && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError') ? ask({}) : Promise.reject(e))) : ask({}));
    } catch (e) {
      const n = (e as DOMException).name;
      throw new Error(n === 'NotAllowedError' ? 'The browser was not allowed to use the camera. Allow it from the icon next to the address, then try again.' : n === 'NotFoundError' || n === 'OverconstrainedError' ? (only ? 'The second camera is not plugged in.' : 'There is no camera.') : n === 'NotReadableError' ? 'Another program is using the camera.' : `The camera did not start: ${(e as Error).message}`);
    }
    if (this.closed) return this.close();
    this.stream!.getVideoTracks()[0].addEventListener('ended', () => !this.closed && this.onLost('The camera was unplugged or switched off.'));
    Object.assign(this.video, { muted: true, playsInline: true, srcObject: this.stream });
    await this.video.play();
    const { PoseLandmarker } = await import('@mediapipe/tasks-vision');
    const make = (delegate: 'GPU' | 'CPU') => PoseLandmarker.createFromOptions({ wasmLoaderPath: loaderUrl, wasmBinaryPath: wasmUrl }, { baseOptions: { modelAssetPath: `/mocap/pose_landmarker_${fast ? 'full' : 'heavy'}.task`, delegate }, runningMode: 'VIDEO', numPoses: 1 });
    this.mind = await make('GPU').catch(() => make('CPU'));
    if (this.closed) return this.close();
    this.tick();
  }
  private tick = () => {
    if (this.closed) return;
    this.beat = requestAnimationFrame(this.tick);
    const v = this.video;
    if (!this.awake || v.readyState < 2 || v.currentTime === this.last) return;
    this.last = v.currentTime;
    const now = performance.now();
    this.base = Math.min(this.base, now / 1000 - v.currentTime);
    this.t = Math.max(this.t + 0.001, this.base + v.currentTime);
    const r = this.mind!.detectForVideo(v, now), wide = v.videoWidth / v.videoHeight;
    this.cost += (performance.now() - now - this.cost) * 0.1;
    const w = r.worldLandmarks[0], l = r.landmarks[0];
    this.onSeen(w && l ? {
      t: this.t,
      body: w.map((p) => ({ x: p.x, y: -p.y, z: -p.z, seen: p.visibility })),
      pic: l.map((p) => ({ x: p.x * wide, y: 1 - p.y, z: 0, seen: p.visibility })),
    } : null);
  };
  close() {
    this.closed = true;
    cancelAnimationFrame(this.beat);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.mind?.close();
    this.mind = null;
  }
}
