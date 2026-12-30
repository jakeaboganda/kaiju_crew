// The size of whatever is throwing off sparks. Every mech is animated as a ten-unit body inside a holder
// that shrinks it (squad.ts); while its own code runs, its effects are emitted in that same big space and
// brought down to the world here, so a mech's sparks, smoke and light are as small as the mech.
export const unit = { s: 1 };
export function inUnit<T>(s: number, f: () => T): T {
  const was = unit.s;
  unit.s = s;
  try {
    return f();
  } finally {
    unit.s = was;
  }
}
