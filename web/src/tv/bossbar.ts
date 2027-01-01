// The Kaiju's health as the audience has seen it. Cards fill targets the moment they are played, but the
// bar stands still until a blow lands: every contact takes its own bite, and a pale trail drains after it.
import type { BucketView, TvStateView } from '../shared/protocol';

export type HealthKey = number | 'core';
const HOLD_MS = 130, DRAIN_MS = 450, FLASH_MS = 90;

const left = (b: BucketView | undefined, filled: (b: BucketView) => number) => (b ? 1 - filled(b) / Math.max(1, b.total) : 1);

/** Health of everything on this Kaiju. While cards are being played: as it was when the turn began. */
export function healthOf(v: TvStateView, now = false): Map<HealthKey, number> {
  const out = new Map<HealthKey, number>(), k = v.kaiju;
  if (!k) return out;
  const before = !now && (v.phase === 'combat_turn' || v.phase === 'chest_cannon' || v.phase === 'recon_hold' || v.phase === 'battle_intro');
  const filled = (b: BucketView) => (before ? b.start_filled : b.filled);
  const open = (kind: string, part?: number) => v.active_buckets.find((b) => b.kind === kind && (part === undefined || b.part === part));
  for (const p of k.parts) if (p.active || p.broken) out.set(p.index, k.dead || p.broken ? 0 : left(open('part', p.index), filled));
  out.set('core', k.dead ? 0 : k.core_exposed ? left(open('core'), filled) : 1);
  return out;
}

/** Every part is a share of the gauge; the core is the last two. */
const lifeOf = (h: Map<HealthKey, number>) => {
  let sum = 0, n = 0;
  for (const [k, x] of h) k === 'core' ? ((sum += 2 * x), (n += 2)) : ((sum += x), n++);
  return n ? sum / n : 0;
};

export class BossBar {
  shown = new Map<HealthKey, number>();
  /** Diagnostics: every change on screen, and what caused it. */
  log: { why: 'hit' | 'settle'; life: number; at: number }[] = [];
  private trail = 0;
  private from = 0;
  private hitAt = -1e9;

  get life() { return lifeOf(this.shown); }

  private note(why: 'hit' | 'settle') {
    this.log.push({ why, life: +this.life.toFixed(4), at: Math.round(performance.now()) });
    if (this.log.length > 800) this.log.shift();
  }

  /** What the server says, without ceremony. */
  settle(v: TvStateView, now = false) {
    const was = this.life;
    this.shown = healthOf(v, now);
    if (Math.abs(this.life - was) < 1e-4) return;
    if (this.life > was || !this.hot) this.trail = this.from = this.life;
    this.note('settle');
  }

  /** A blow lands on `key`, on this very frame, and leaves it at `to`. Never heals. */
  hit(key: HealthKey, to: number) {
    const h = this.shown.get(key);
    if (h === undefined || to >= h - 1e-4) return;
    const t = performance.now();
    // The trail starts where it has got to, so quick blows pile up into one long bite.
    this.from = Math.max(this.trailAt(t), this.life);
    this.shown.set(key, Math.max(0, to));
    this.hitAt = t;
    this.note('hit');
  }

  private get hot() { return performance.now() - this.hitAt < HOLD_MS + DRAIN_MS; }
  private trailAt(t: number) {
    const k = Math.min(1, Math.max(0, (t - this.hitAt - HOLD_MS) / DRAIN_MS)), e = 1 - (1 - k) ** 2;
    return this.from + (this.life - this.from) * e;
  }

  /** Every frame. Segments hold `u` (health), `s` (the trail) and `b` (cards waiting to land). */
  draw(gauge: HTMLElement | null, waiting: number) {
    if (!gauge) return;
    const t = performance.now(), life = this.life;
    this.trail = this.trailAt(t);
    const key = `${life.toFixed(4)}|${this.trail.toFixed(4)}|${waiting.toFixed(4)}|${t - this.hitAt < FLASH_MS}`;
    if (gauge.dataset.key === key) return;
    gauge.dataset.key = key;
    gauge.dataset.life = life.toFixed(3);
    gauge.classList.toggle('bitten', t - this.hitAt < FLASH_MS);
    const n = gauge.children.length, part = (x: number, i: number) => Math.min(1, Math.max(0, x * n - i));
    for (let i = 0; i < n; i++) {
      const [s, u, b] = gauge.children[i].children as unknown as HTMLElement[];
      s.style.transform = `scaleX(${part(this.trail, i).toFixed(3)})`;
      u.style.transform = `scaleX(${part(life, i).toFixed(3)})`;
      const lo = part(Math.min(waiting, life), i), hi = part(life, i);
      b.style.left = `${(lo * 100).toFixed(1)}%`;
      b.style.width = `${((hi - lo) * 100).toFixed(1)}%`;
    }
  }
}

export const waitingLife = (v: TvStateView) => lifeOf(healthOf(v, true));
