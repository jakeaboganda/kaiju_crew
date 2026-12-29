// The words the TV and the phones share, so a target is called the same thing on both.
import type { BucketView, TvStateView } from './protocol';

/** What it is: an attack to stop, a part to break, or the core. */
export const targetTitle = (b: Pick<BucketView, 'kind' | 'name'>) => (b.kind === 'danger' ? 'INCOMING ATTACK' : b.kind === 'part' ? `WEAK POINT: ${b.name.toUpperCase()}` : 'EXPOSED CORE');
/** What to do about it. */
export const TARGET_ORDER = { danger: 'BLOCK THIS — OR LOSE 1 ARMOR', part: 'ATTACK THIS — BREAK PART', core: 'SHATTER TO EXECUTE' } as const;

/** Every station's own move at the climax: what the TV stamps, and what the lobby promises. */
export const SIGNATURE: Record<string, { stamp: string; move: string }> = {
  blade_arm: { stamp: 'BLADE ARM CLEAVE', move: 'Forearm Plasma Blade' },
  aegis: { stamp: 'AEGIS SHOULDER RAM', move: 'Shield Surge Ram' },
  reactor: { stamp: 'REACTOR ARC SURGE', move: 'Arc-Lightning Slam' },
  thrusters: { stamp: 'THRUSTER DASH KICK', move: 'Jet-Boosted Flying Knee' },
  artillery: { stamp: 'ARTILLERY SALVO', move: 'Shoulder Missile Salvo' },
  bridge: { stamp: 'ORBITAL LANCE', move: 'Orbital Kinetic Lance' },
};

export const isSim = (s: Pick<TvStateView, 'mode'>) => s.mode === 'training_sim';
