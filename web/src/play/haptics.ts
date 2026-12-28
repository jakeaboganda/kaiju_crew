// Phone haptics. Everything goes through `buzz`, which never throws and is a no-op on browsers
// without the Vibration API (iOS Safari, desktop).
import type { Catalog, GameEvent, PilotStateView, TimerView, UpdateFrame } from '../shared/protocol';

type Pattern = number | number[];

export const HAPTIC = {
  /** crisp tap: a card leaves the hand (flick up, drop on a target, picker confirm) */
  tap: 14,
  /** double pulse: a teammate flicked a card / token into this hand, or sent Energy */
  receive: [30, 60, 30],
  /** a Station Jam landed in this hand */
  jam: [80, 40, 80, 40, 120],
  /** Sync reached 100% */
  syncReady: [40, 60, 40, 60, 200],
  /** HOLD TO FIRE: finger down, then the switch arming */
  syncHold: 30,
  syncArm: [60, 30, 200],
  /** heavy rhythmic rumble: a Kaiju part shatters on the TV */
  partBreak: [110, 40, 110, 40, 110, 40, 240],
  /** heavier, slower rumble: a Kaiju strike gets through to the hull */
  hullHit: [160, 50, 160, 50, 260],
} satisfies Record<string, Pattern>;

export function buzz(p: Pattern): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(p);
  } catch {
    /* haptics are optional */
  }
}

// ---- climax timeline ----------------------------------------------------------------------
// The TV does not show a strike when its card is played: it stages the turn's damage and plays it
// back in the Turn Climax as one strike per part (setup snap → strikes, a broken part holding for
// its shatter cam → the Kaiju's counter-strike). The phone gets the same events, so it replays the
// same beat arithmetic to land the rumbles with the picture. Mirrors `unleash` in tv/main.ts;
// the numbers are approximations of that choreography, not a shared clock.
const SETUP_MS = 380;
const STRIKE_MS = 450;
const BREAK_HOLD_MS = 1100;
const COUNTER_MS = 1200;
const CONTACT_MS = 204;
const MAX_STRIKES = 4;

/** part key ('core' or the part index) -> whether that strike breaks the part */
const staged = new Map<string, boolean>();
let timers: number[] = [];

function at(ms: number, p: Pattern) {
  timers.push(window.setTimeout(() => buzz(p), Math.max(0, ms)));
}

function playClimax(resolving: GameEvent[], timer: TimerView | null) {
  for (const t of timers) clearTimeout(t);
  timers = [];
  const hits = [...staged.values()];
  staged.clear();
  while (hits.length > MAX_STRIKES) {
    const extra = hits.pop()!;
    hits[hits.length - 1] ||= extra;
  }
  const attacks = resolving.filter((e) => e.type === 'enemy_attack');
  const hullHit = attacks.some((e) => e.hull_damage > 0) || resolving.some((e) => e.type === 'hull_changed' && e.delta < 0);
  const lateBreak = resolving.some((e) => e.type === 'part_broken');
  const anything = hits.length > 0 || attacks.length > 0;
  const nominal = (anything ? SETUP_MS : 0) + hits.reduce((n, b) => n + STRIKE_MS + (b ? BREAK_HOLD_MS : 0), 0) + (attacks.length ? COUNTER_MS : 0);
  const budget = timer ? Math.min(6600, Math.max(3300, (timer.climax?.budget_ms ?? 6600) - 200)) : 6000;
  const k = nominal > budget ? budget / nominal : 1;
  let t = anything ? SETUP_MS * k : 0;
  for (const breaking of hits) {
    if (breaking) at(t + CONTACT_MS, HAPTIC.partBreak);
    t += STRIKE_MS * k + (breaking ? BREAK_HOLD_MS * k : 0);
  }
  if (hullHit) at(t + CONTACT_MS, HAPTIC.hullHit);
  if (attacks.length) t += COUNTER_MS * k;
  if (lateBreak) at(t, HAPTIC.partBreak);
}

/** Call once per update frame, before the view is rendered. */
export function haptics(f: UpdateFrame<PilotStateView>, catalog: Catalog | null): void {
  try {
    const me = f.view.pilot;
    const jam = catalog ? catalog.cards.cards.findIndex((c) => c.id === (catalog.balance?.junk?.station_jam ?? 'station_jam')) : -1;
    const cut = f.events.findIndex((e) => e.type === 'turn_resolving');
    const pre = cut < 0 ? f.events : f.events.slice(0, cut);
    // Strongest immediate cue wins: `navigator.vibrate` replaces whatever is still playing.
    let now: Pattern | null = null;
    let rank = 0;
    const cue = (r: number, p: Pattern) => {
      if (r > rank) (rank = r), (now = p);
    };
    let fresh = false; // events after a turn / wave start are shown by the TV straight away
    let ended = false;
    for (const e of pre) {
      switch (e.type) {
        case 'turn_started':
        case 'wave_started':
          staged.clear();
          fresh = true;
          break;
        case 'damage_dealt':
          if (!fresh) {
            const key = e.part == null ? 'core' : String(e.part);
            staged.set(key, staged.get(key) ?? false);
          }
          break;
        case 'part_broken':
          if (fresh) cue(5, HAPTIC.partBreak);
          else staged.set(String(e.part), true);
          break;
        case 'wave_cleared':
        case 'run_ended':
          ended = true;
          break;
        case 'card_flicked':
          if (e.to === me && e.from !== me) cue(3, HAPTIC.receive);
          break;
        case 'energy_changed':
          if (e.pilot === me && e.from != null && e.from !== me && e.delta > 0) cue(3, HAPTIC.receive);
          break;
        case 'junk_added':
          if (e.pilot === me && e.card === jam) cue(4, HAPTIC.jam);
          break;
        case 'sync_ready':
          cue(2, HAPTIC.syncReady);
          break;
      }
    }
    if (now != null) buzz(now);
    if (cut >= 0) playClimax(f.events.slice(cut), f.timer);
    else if (ended && staged.size) playClimax([], null); // the killing blow lands mid-turn
  } catch {
    /* never let a haptic cue break the frame */
  }
}
