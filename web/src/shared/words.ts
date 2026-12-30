// The words and colours the TV and the phones share, so a target or a mech looks the same on both.
import type { BucketView, PilotPublic, TvStateView } from './protocol';

/** One mech per station: its paint, its visor, and the colour that stands for it on every screen. */
export interface Livery { name: string; primary: string; secondary: string; visor: string; ui: string }
export const LIVERY: Record<string, Livery> = {
  aegis: { name: 'AEGIS', primary: '#1f4fd0', secondary: '#dfe5ec', visor: '#35e4ff', ui: '#5aa2ff' },
  blade_arm: { name: 'BLADE ARM', primary: '#b3171f', secondary: '#33363d', visor: '#ffae2b', ui: '#ff5b57' },
  artillery: { name: 'ARTILLERY', primary: '#55612f', secondary: '#e09a1c', visor: '#ffd34a', ui: '#e6c23c' },
  thrusters: { name: 'THRUSTERS', primary: '#15181a', secondary: '#7dff1f', visor: '#a4ff2e', ui: '#98f53a' },
  reactor: { name: 'REACTOR', primary: '#3b3f46', secondary: '#ffc21a', visor: '#fff04a', ui: '#ffb52e' },
  bridge: { name: 'BRIDGE', primary: '#44515f', secondary: '#9fe9ff', visor: '#5ff0ff', ui: '#8fdcf2' },
};
export const NO_LIVERY: Livery = { name: 'MECH', primary: '#5a6573', secondary: '#c5ced8', visor: '#dce5ee', ui: '#9fb0c8' };
export const livery = (station: string | null | undefined): Livery => (station && LIVERY[station]) || NO_LIVERY;
/** NOVA [AEGIS] */
export const mechName = (p: Pick<PilotPublic, 'name' | 'station'> | undefined) => (p ? `${p.name.toUpperCase()} [${livery(p.station).name}]` : 'THE SQUAD');

/** What it is: an attack to stop, a part to break, the core, or a mech to bring back. */
export const targetTitle = (b: Pick<BucketView, 'kind' | 'name' | 'target'>) =>
  b.kind === 'danger' ? (b.target == null ? 'RAMPAGE — WHOLE SQUAD' : 'INCOMING ATTACK') : b.kind === 'part' ? `WEAK POINT: ${b.name.toUpperCase()}` : b.kind === 'reboot' ? b.name.toUpperCase() : 'EXPOSED CORE';
/** What to do about it. */
export const targetOrder = (b: Pick<BucketView, 'kind' | 'target'>, pilots: PilotPublic[], me?: number) =>
  b.kind === 'danger'
    ? b.target == null
      ? 'BLOCK IT — OR EVERY MECH LOSES 2 ARMOR'
      : b.target === me
        ? '⚠ TARGETING YOU — BLOCK OR LOSE 1 ARMOR'
        : `TARGETING ${mechName(pilots[b.target])}`
    : b.kind === 'part' ? 'ATTACK THIS — BREAK PART' : b.kind === 'reboot' ? 'ANY ICON — BRING THEM BACK' : 'SHATTER TO EXECUTE';

/** Every station's own move at the climax: what the TV stamps, and what the lobby promises. */
export const SIGNATURE: Record<string, { stamp: string; move: string }> = {
  blade_arm: { stamp: 'BLADE ARM CLEAVE', move: 'Twin Plasma Blades' },
  aegis: { stamp: 'AEGIS SHIELD RAM', move: 'Tower Shield Ram' },
  reactor: { stamp: 'REACTOR ARC SURGE', move: 'Arc-Lightning Slam' },
  thrusters: { stamp: 'THRUSTER DASH KICK', move: 'Jet-Boosted Flying Knee' },
  artillery: { stamp: 'ARTILLERY SALVO', move: 'Shoulder Missile Salvo' },
  bridge: { stamp: 'ORBITAL LANCE', move: 'Orbital Kinetic Lance' },
};

export const isSim = (s: Pick<TvStateView, 'mode'>) => s.mode === 'training_sim';
/** The squad is nearly gone: a third of its armor left, or one mech standing out of several. */
export function crisis(v: Pick<TvStateView, 'pilots' | 'max_plates'>): boolean {
  const crew = v.pilots.filter((p) => p.station);
  const left = crew.reduce((n, p) => n + p.plates, 0);
  return crew.length > 0 && (left <= (crew.length * v.max_plates) / 3 || (crew.length > 2 && crew.filter((p) => !p.downed).length === 1));
}
