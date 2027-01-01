// The drop at the start of a live wave, on one clock for the TV's cameras and the phones' rumbles.
// The server gives it `battle_intro_ms`; these are its beats.
/** All stations green: the order, the sirens, and the bay doors under them. */
export const FLY_MS = 1100;
/** Straight down, faster all the way; the others right on the heels of the first. */
export const FALL_MS = 480;
export const STAGGER_MS = 80;
/** The last one is down: this long to feel it. */
export const HOLD_MS = 300;
/** Behind the squad and up to the raid view, ending with the phase. */
export const SWOOP_MS = 620;
/** Altitude the helicopter reports, and the phones count down from. */
export const ALTITUDE_M = 180;
export const landsAt = (slot: number) => FLY_MS + FALL_MS + slot * STAGGER_MS;

/** Metres above the pier for the mech in `slot`, `ms` into the intro. */
export function altitude(ms: number, slot: number): number {
  const t = Math.min(1, Math.max(0, ms / landsAt(slot)));
  return Math.round(ALTITUDE_M * (1 - t * t));
}
