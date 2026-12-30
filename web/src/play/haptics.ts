// Phone haptics. Everything goes through `buzz`, which never throws and is a no-op on browsers
// without the Vibration API (iOS Safari, desktop).
import type { Fill, GameEvent, PilotStateView, TimerView, UpdateFrame } from '../shared/protocol';

type Pattern = number | number[];

export const HAPTIC = {
  /** a card snaps into a bucket */
  tap: 18,
  /** EYES DOWN: the controls just unlocked */
  wake: [30, 45, 30],
  /** …and the Kaiju has picked this mech */
  targeted: [30, 45, 30, 170, 70, 70, 70],
  /** somebody is down and calling */
  flare: [60, 60, 60],
  specialReady: [30, 50, 90],
  special: [50, 30, 140],
  cannonReady: [40, 60, 40, 60, 200],
  cannonHold: 30,
  cannonFire: [90, 30, 90, 30, 420],
  /** heavy rhythmic rumble: a Kaiju part shatters on the TV */
  partBreak: [110, 40, 110, 40, 110, 40, 240],
  /** this mech's own armor cracks */
  plateLost: [160, 50, 160, 50, 260],
  /** somebody else's does */
  squadHit: 60,
} satisfies Record<string, Pattern>;

export function buzz(p: Pattern): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(p);
  } catch {
    /* haptics are optional */
  }
}

// ---- climax timeline ----------------------------------------------------------------------
// The TV plays a turn's hits back during the Turn Climax, one strike per part, then the Kaiju's
// answer. The phone gets the same events, so it repeats the same beat arithmetic to land its
// rumbles with the picture. Approximations of `unleash` in tv/main.ts, not a shared clock.
const SETUP_MS = 380;
const STRIKE_MS = 450;
const BREAK_HOLD_MS = 1100;
const COUNTER_MS = 1200;
const CONTACT_MS = 204;
const MAX_STRIKES = 4;
/** Trigger to beam: the charge the TV shows and plays first. */
const CANNON_MS = 450;

/** parts and core hit this turn ('core' or the part index) */
const staged = new Set<string>();
let timers: number[] = [];

const at = (ms: number, p: Pattern) => void timers.push(window.setTimeout(() => buzz(p), Math.max(0, ms)));

function playClimax(events: GameEvent[], timer: TimerView, me: number) {
  timers.forEach(clearTimeout);
  timers = [];
  if (events.some((e) => e.type === 'chest_cannon_fired')) {
    staged.clear();
    at(CANNON_MS, HAPTIC.cannonFire);
    return;
  }
  const broken = new Set(events.filter((e) => e.type === 'part_broken').map((e) => String(e.part)));
  const hits = [...new Set([...staged, ...broken])].map((k) => broken.has(k)).sort((a, b) => Number(b) - Number(a)).slice(0, MAX_STRIKES);
  staged.clear();
  const struck = events.some((e) => e.type === 'enemy_attack');
  const nominal = SETUP_MS + hits.reduce((n, b) => n + STRIKE_MS + (b ? BREAK_HOLD_MS : 0), 0) + (struck ? COUNTER_MS : 0);
  const budget = Math.min(6600, Math.max(3300, (timer.climax?.budget_ms ?? 6600) - 200));
  const k = Math.min(1, budget / nominal);
  let t = SETUP_MS * k;
  for (const breaking of hits) {
    if (breaking) at(t + CONTACT_MS, HAPTIC.partBreak);
    t += (STRIKE_MS + (breaking ? BREAK_HOLD_MS : 0)) * k;
  }
  const mine = events.some((e) => e.type === 'enemy_attack' && (e.targets as number[]).includes(me));
  if (struck) at(t + CONTACT_MS, mine ? HAPTIC.plateLost : HAPTIC.squadHit);
}

/** Call once per update frame, before the view is rendered. */
export function haptics(f: UpdateFrame<PilotStateView>): void {
  try {
    const me = f.view.pilot;
    for (const e of f.events) {
      if (e.type === 'turn_started' || e.type === 'wave_started') staged.clear();
      else if (e.type === 'card_played' || e.type === 'slots_filled') {
        for (const x of e.fills as Fill[]) if (x.kind === 'part' || x.kind === 'core') staged.add(x.kind === 'core' ? 'core' : String(x.part));
      } else if (e.type === 'special_ready' && e.pilot === me) buzz(HAPTIC.specialReady);
      else if (e.type === 'core_shattered') buzz(HAPTIC.cannonReady);
      else if (e.type === 'reboot_ping' && e.pilot !== me) buzz(HAPTIC.flare);
      else if (e.type === 'mech_rebooted' && e.pilot === me) buzz(HAPTIC.specialReady);
    }
    if (f.events.some((e) => e.type === 'turn_resolving')) playClimax(f.events, f.timer, me);
  } catch {
    /* never let a haptic cue break the frame */
  }
}
