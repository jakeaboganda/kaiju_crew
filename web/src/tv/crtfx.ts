// The War Room's tube is old and the grid behind it is failing: everything that makes the map look like a
// signal instead of a drawing. Only layers over the map move; the words and badges stay above them, sharp.
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const GLITCH_MS = 140;

/** Grey static, small and tiled; the styles jump it about. */
function noise(): string {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!, img = g.createImageData(128, 128);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random() ** 2 * 255;
    img.data.set([v * 0.86, v, v * 0.93, 60 + v * 0.7], i);
  }
  g.putImageData(img, 0, 0);
  return `url(${c.toDataURL()})`;
}

export class CrtFx {
  private dim: HTMLElement;
  private heat: HTMLElement;
  private sweep: HTMLElement;
  private angle = 0;
  private timer = 0;
  private level = 0;
  /** The next dip of the voltage, once the grid is going. */
  private dipAt = 0;
  private dip = 0;
  private last = 0;
  /** Diagnostics. */
  readonly stats = { glitches: 0, pings: 0, dim: 0, boots: 0 };

  /** `under`: the layers between the map and its nodes. */
  constructor(private root: HTMLElement, under: HTMLElement) {
    root.style.setProperty('--noise', noise());
    under.innerHTML = '<i class="wdim"></i><i class="wheat"></i><i class="wsnow"></i>';
    this.dim = under.querySelector('.wdim')!;
    this.heat = under.querySelector('.wheat')!;
    this.sweep = root.querySelector('.sweep')!;
  }

  private restart(cls: string, ms: number) {
    this.root.classList.remove(cls);
    void this.root.offsetWidth;
    this.root.classList.add(cls);
    return window.setTimeout(() => this.root.classList.remove(cls), ms);
  }
  /** Switched on: a line, then the picture, which rolls once before it holds. */
  boot() {
    this.stats.boots++;
    if (!calm()) this.restart('boot', 340);
  }
  /** Something got worse: the picture tears, its colours part, and it snaps back. */
  glitch() {
    this.stats.glitches++;
    if (calm()) return;
    clearTimeout(this.timer);
    this.timer = this.restart('jolt', GLITCH_MS);
  }
  off() {
    clearTimeout(this.timer);
    this.root.classList.remove('jolt', 'boot');
  }

  /** `at`: where the nodes are on the map, in pixels from the radar. */
  update(now: number, doom: number, at: Iterable<{ el: HTMLElement; x: number; y: number }>) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const level = doom >= 4 ? 2 : doom >= 3 ? 1 : 0, t = now / 1000;
    if (level !== this.level) {
      this.level = level;
      this.root.dataset.grid = String(level);
    }
    if (calm()) {
      this.dim.style.opacity = '0';
      this.heat.style.opacity = level ? '0.6' : '0';
      return;
    }
    // Never a beat to it: three waves that do not share a period, 2 to 4 % deep.
    const wander = (Math.sin(t * 7.3) * Math.sin(t * 3.1 + 1) + Math.sin(t * 17.9 + 2) * 0.5 + 1.5) / 3;
    let dark = (level === 1 ? 0.055 : 0.04) * wander;
    if (level === 2) {
      // The voltage sags now and then, for a third of a second, never twice within a second.
      if (now > this.dipAt) (this.dipAt = now + 1300 + Math.random() * 2600), (this.dip = 1);
      this.dip = Math.max(0, this.dip - dt / 0.35);
      dark += 0.16 * Math.sin(Math.PI * this.dip);
    } else this.dip = 0;
    this.stats.dim = +dark.toFixed(4);
    this.dim.style.opacity = dark.toFixed(3);
    this.heat.style.opacity = (level === 0 ? 0 : level === 1 ? 0.55 + 0.15 * Math.sin(t * 2.2) : 0.7 + 0.3 * Math.sin(t * 3.4)).toFixed(3);
    // The bright edge of the sweep goes over a node, and it lights up.
    const a = this.sweep.getAnimations()[0], span = Number(a?.effect?.getTiming().duration) || 6000;
    const angle = ((Number(a?.currentTime ?? 0) % span) / span) * Math.PI * 2, was = this.angle;
    this.angle = angle;
    for (const { el, x, y } of at) {
      const n = (Math.atan2(x, -y) + Math.PI * 2) % (Math.PI * 2);
      if (!(was <= angle ? n > was && n <= angle : n > was || n <= angle)) continue;
      this.stats.pings++;
      el.classList.remove('lit');
      void el.offsetWidth;
      el.classList.add('lit');
    }
  }
}
