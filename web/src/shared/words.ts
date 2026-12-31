// The words and colours the TV and the phones share, so a target or a mech looks the same on both.
import { HEART } from './hearts';
import type { BucketView, DefenseVerb, PilotPublic, TvStateView } from './protocol';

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

/** The last weak point is gone. */
export const CORE_OPEN = 'CORE EXPOSED — SHATTER TO EXECUTE!';
/** What a hit left: `NOVA HIT — 1 ♥ LEFT!` */
export const hitLine = (name: string, left: number) => (left <= 0 ? `${name} DOWN!` : `${name} HIT — ${left} ${HEART} LEFT${left === 1 ? '!' : ''}`);

/** What it is: an attack to stop, a part to break, the core, or a mech to bring back. */
export const targetTitle = (b: Pick<BucketView, 'kind' | 'name' | 'target'>) =>
  b.kind === 'danger' ? (b.target == null ? 'RAMPAGE — WHOLE SQUAD' : 'INCOMING ATTACK') : b.kind === 'part' ? `WEAK POINT: ${b.name.toUpperCase()}` : b.kind === 'reboot' ? b.name.toUpperCase() : 'EXPOSED CORE';
/** What to do about it. */
export const targetOrder = (b: Pick<BucketView, 'kind' | 'target'>, pilots: PilotPublic[], me?: number, magma = false) =>
  b.kind === 'danger'
    ? b.target == null
      ? `BLOCK THIS — OR EVERY MECH LOSES 2 ${HEART}${magma ? ' + 2 AMMO' : ''}`
      : b.target === me
        ? magma ? `⚠ TARGETING YOU: BLOCK OR LOSE 1 ${HEART} + 2 AMMO` : `⚠ TARGETING YOU: BLOCK THIS — OR LOSE 1 ${HEART}`
        : `TARGETING ${mechName(pilots[b.target])}`
    : b.kind === 'part' ? 'ATTACK THIS — BREAK PART' : b.kind === 'reboot' ? 'ANY ICON — BRING THEM BACK' : 'SHATTER TO EXECUTE!';

/** What a cut-in shouts: the station's Special, its ordinary finishing move, and what is left of the Kaiju when a Special breaks nothing. */
export const SHOUT: Record<string, { special: string; move: string; done: string }> = {
  blade_arm: { special: 'PLASMA CLEAVE!', move: 'TWIN BLADES!', done: 'ARMOR SHREDDED!' },
  aegis: { special: 'INTERCEPT!', move: 'SHIELD RAM!', done: 'SHIELD BLOCKED!' },
  reactor: { special: 'OVERCHARGE!', move: 'ARC SURGE!', done: 'SQUAD RELOADED!' },
  thrusters: { special: 'BREACH!', move: 'JET KNEE!', done: 'BREACHED!' },
  artillery: { special: 'BARRAGE!', move: 'MISSILE SALVO!', done: 'DIRECT HITS!' },
  bridge: { special: 'UPLINK!', move: 'ORBITAL LANCE!', done: 'SQUAD BOOSTED!' },
};
/** How an attack was stopped: the shout before, the stamp after. */
export const DEFENSE: Record<DefenseVerb, { shout: string; stamp: string }> = {
  shield_block: { shout: 'SHIELD WALL!', stamp: 'SHIELD BLOCKED!' },
  jet_evade: { shout: 'JET EVADE!', stamp: 'JET EVADED!' },
  counter_slash: { shout: 'COUNTER-SLASH!', stamp: 'COUNTER-SLASHED!' },
  interrupt: { shout: 'INTERRUPT FIRE!', stamp: 'ATTACK INTERRUPTED!' },
};
/** `JAWS SEVERED!` */
export const severed = (part: string | undefined) => `${(part ?? 'ARMOR').split(' ').pop()!.toUpperCase()} SEVERED!`;

/** What a station's always-on passive just did. `ally`: the one it fed. */
export function passiveToast(e: { passive: string; count: number }, ally?: string): string {
  switch (e.passive) {
    case 'guardian': return '2× GUARDIAN BLOCK!';
    case 'evader': return 'JET EVADE!';
    case 'breaker': return '2× BREAKER HIT!';
    case 'siege': return `SIEGE SPLASH +${e.count}!`;
    case 'support': return `+${e.count} AMMO → ${ally ?? 'ALLY'}`;
    default: return 'TACTICAL WILD!';
  }
}

export const isSim = (s: Pick<TvStateView, 'mode'>) => s.mode === 'training_sim';
/** The squad is nearly gone: a third of its hearts left, or one mech standing out of several. */
export function crisis(v: Pick<TvStateView, 'pilots' | 'max_plates'>): boolean {
  const crew = v.pilots.filter((p) => p.station);
  const left = crew.reduce((n, p) => n + p.plates, 0);
  return crew.length > 0 && (left <= (crew.length * v.max_plates) / 3 || (crew.length > 2 && crew.filter((p) => !p.downed).length === 1));
}
