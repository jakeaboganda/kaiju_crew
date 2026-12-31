// What kind of screen this is, and how much the 3D display may ask of it.
//
// Safari draws WebGL through Metal on every iPhone and iPad this game can run on, so there is no
// separate Metal switch: what a phone needs is lighter textures and a resolution that follows its GPU.

const nav = typeof navigator === 'undefined' ? null : navigator;
const query = new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('q');

const PHONE = /iPhone|iPod/.test(nav?.userAgent ?? '');
/** iPadOS introduces itself as a Mac; only the touch screen gives it away. */
const TABLET = /iPad/.test(nav?.userAgent ?? '') || (/Macintosh/.test(nav?.userAgent ?? '') && (nav?.maxTouchPoints ?? 0) > 1);

export type Tier = 'low' | 'mobile' | 'high';
/** `?q=low|mobile|high` wins; otherwise iPhone and iPad get `mobile` and everything else `high`. */
export const TIER: Tier = query === 'low' || query === 'mobile' || query === 'high' ? query : PHONE || TABLET ? 'mobile' : 'high';
/** `?q=high` nails the picture to full sharpness (recordings, comparisons); without it a slow GPU may soften it a little. */
export const STEADY = query === 'high' || query === 'low';
export const DEVICE = PHONE ? 'iphone' : TABLET ? 'ipad' : 'desktop';

/** `npm run build` writes a second set of models with textures capped at 1024 px. `vite dev` has only the originals. */
export const MODEL_ROOT = TIER === 'mobile' && !import.meta.env.DEV ? '/assets/models-mobile/' : '/assets/models/';

/**
 * The sharpest picture this GPU can hold: starts in the middle, watches real frame times and moves
 * the pixel ratio a step at a time. Safari hides the exact model, and measuring is better anyway: an
 * iPhone 13 Pro or newer climbs to full sharpness, an older or a hot phone settles lower.
 */
export class AdaptiveRatio {
  readonly max: number;
  readonly min: number;
  value: number;
  private ceiling: number;
  private time = 0;
  private frames = 0;
  private slow = 0;
  private good = 0;
  /** Set by the last step down: what it cost and what it was meant to cure. */
  private drop: { from: number; fps: number } | null = null;
  /** The refresh rate this screen turned out to be held at, or 0. */
  private capped = 0;

  /** `floor`: a big screen starts at full sharpness and never goes below this share of it. */
  constructor(dpr: number, cssPixels: number, private floor = 0) {
    if (floor) {
      this.max = this.ceiling = this.value = Math.min(dpr, 2);
      this.min = this.max * floor;
      return;
    }
    // Never above 4.2 MP: past that an iPad spends its GPU on pixels nobody can see.
    this.max = Math.max(1, Math.min(dpr, 2.5, Math.sqrt(4_200_000 / Math.max(1, cssPixels))));
    this.min = Math.min(this.max, Math.max(1, dpr / 3));
    this.ceiling = this.max;
    this.value = Math.min(this.max, Math.max(this.min, this.max * 0.75));
  }

  /** Feed one frame of a running fight. Returns the new ratio when it changed. */
  frame(dt: number): number | null {
    if (dt > 0.2) return null; // a load or a hidden tab says nothing about the GPU
    this.time += dt;
    if (++this.frames < 45) return null;
    const fps = this.frames / this.time;
    this.time = this.frames = 0;
    if (this.drop) {
      // Low Power Mode holds Safari at 30 fps whatever we draw, and some televisions run at 50: fewer pixels bought
      // nothing, so take the sharpness back and leave it alone.
      const { from, fps: was } = this.drop;
      this.drop = null;
      const held = (this.floor ? [24, 25, 30, 48, 50] : [30]).find((hz) => Math.abs(fps - hz) < (hz > 40 ? 0.8 : 2));
      if (held && fps < was * 1.06) {
        this.capped = held;
        this.ceiling = this.max;
        return this.set(from);
      }
    }
    if (this.capped) {
      // Faster means the cap is gone; well under a television's 50 means the GPU is late after all.
      if (fps > this.capped + 10 || (this.capped > 40 && fps < this.capped - 5)) this.capped = 0;
      return null;
    }
    if (fps < (this.floor ? 57 : 50)) (this.slow++, (this.good = 0));
    else if (fps > 57) (this.good++, (this.slow = 0));
    else this.slow = this.good = 0;
    if (this.slow >= 2 && this.value > this.min) {
      this.ceiling = Math.max(this.min, this.value * 0.95); // this was too much: do not climb back to it
      this.drop = { from: this.value, fps };
      return this.set(this.value * (this.floor ? 0.9 : 0.85));
    }
    if (this.good >= 4 && this.value < this.ceiling - 0.01) return this.set(this.value * 1.12);
    return null;
  }

  /** Another arena, another load on the GPU: it may try for full sharpness again. */
  fresh() {
    this.ceiling = this.max;
    this.slow = this.good = 0;
  }

  private set(v: number): number {
    this.slow = this.good = 0;
    return (this.value = Math.min(this.ceiling, Math.max(this.min, v)));
  }
}
