// The drop at the start of a live wave, on one clock for the TV's cameras and the phones' rumbles.
// The server gives it `battle_intro_ms`; these are its beats.
/** The helicopter's pass. */
export const FLY_MS = 2500;
/** The first mech hits the pier this long after the drop begins, the others behind it. */
export const FALL_MS = 1150;
export const STAGGER_MS = 160;
/** Behind the squad and up to the raid view, ending with the phase. */
export const SWOOP_MS = 850;
/** Altitude the helicopter reports, and the phones count down from. */
export const ALTITUDE_M = 180;
export const landsAt = (slot: number) => FLY_MS + FALL_MS + slot * STAGGER_MS;

/** Metres above the pier for the mech in `slot`, `ms` into the intro. */
export function altitude(ms: number, slot: number): number {
  const t = Math.min(1, Math.max(0, ms / landsAt(slot)));
  return Math.round(ALTITUDE_M * (1 - t * t));
}

/** Left, middle or right of the line. */
export const lane = (slot: number, count: number) => {
  const x = count > 1 ? slot / (count - 1) : 0.5;
  return x < 0.34 ? 'LEFT' : x > 0.66 ? 'RIGHT' : 'CENTER';
};
