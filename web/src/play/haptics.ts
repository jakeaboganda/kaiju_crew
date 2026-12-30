// Phone haptics. Everything goes through `buzz`, which never throws and is a no-op on browsers
// without the Vibration API (iOS Safari, desktop).
import { landsAt } from '../shared/intro';
import type { Fill, GameEvent, PilotStateView, UpdateFrame } from '../shared/protocol';

type Pattern = number | number[];

export const HAPTIC = {
  /** a card snaps into a bucket */
  tap: 18,
  /** EYES DOWN: the controls just unlocked */
  wake: [30, 45, 30],
  /** …and the Kaiju has picked this mech */
  targeted: [30, 45, 30, 170, 70, 70, 70],
  /** …and it has one heart left: lub-dub, lub-dub */
  heartbeat: [45, 90, 70, 330, 45, 90, 70],
  /** the squad hits the pier: the others, and this mech */
  thud: 45,
  touchdown: [180, 40, 90],
  /** the plates come off the core */
  reveal: [60, 50, 60, 50, 60, 220, 200],
  /** somebody is down and calling */
  flare: [60, 60, 60],
  specialReady: [30, 50, 90],
  special: [50, 30, 140],
  cannonReady: [40, 60, 40, 60, 200],
  cannonHold: 30,
  cannonFire: [90, 30, 90, 30, 420],
  /** heavy rhythmic rumble: a Kaiju part shatters on the TV */
  partBreak: [110, 40, 110, 40, 110, 40, 240],
  /** this mech loses a heart */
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
// The TV tells a turn in chapters: what was stopped, what the squad broke, what got through. The phone
// gets the same events, so it adds up the same beats to land its rumbles with the picture. An
// approximation of `tell` in tv/main.ts, not a shared clock.
const SETUP_MS = 160;
/** One headline: cut-in, move, stamp… */
const HIGHLIGHT_MS = 3100;
/** …and when in it the blow lands. */
const CONTACT_MS = 1880;
const VOLLEY_MS = 1300;
/** The last weak point is off: the core comes open. */
const REVEAL_MS = 1800;
const QUICK = 0.52;
const CAP_MS = 9600;
/** Trigger to beam: the charge the TV shows and plays first. */
const CANNON_MS = 450;

/** parts and core hit this turn ('core' or the part index) */
const staged = new Set<string>();
let timers: number[] = [];

const at = (ms: number, p: Pattern) => void timers.push(window.setTimeout(() => buzz(p), Math.max(0, ms)));

function playClimax(events: GameEvent[], me: number, bare: boolean) {
  timers.forEach(clearTimeout);
  timers = [];
  if (events.some((e) => e.type === 'chest_cannon_fired')) {
    staged.clear();
    at(CANNON_MS, HAPTIC.cannonFire);
    return;
  }
  const blocked = events.filter((e) => e.type === 'danger_blocked').length;
  const broken = new Set(events.filter((e) => e.type === 'part_broken').map((e) => String(e.part)));
  const volley = [...staged].some((k) => !broken.has(k));
  staged.clear();
  const struck = events.some((e) => e.type === 'enemy_attack');
  // Too much for one breath: like the TV, everything but one headline goes by without its cut-in.
  const crowded = SETUP_MS + (blocked + broken.size + (struck ? 1 : 0)) * HIGHLIGHT_MS + (volley ? VOLLEY_MS : 0) > CAP_MS;
  const k = crowded ? QUICK : 1;
  let t = SETUP_MS + blocked * HIGHLIGHT_MS * k + (volley ? VOLLEY_MS : 0);
  [...broken].forEach((_, i) => {
    const k1 = i === broken.size - 1 ? 1 : k;
    at(t + CONTACT_MS * k1, HAPTIC.partBreak);
    t += HIGHLIGHT_MS * k1;
  });
  if (broken.size && bare) (at(t + 300, HAPTIC.reveal), (t += REVEAL_MS));
  const mine = events.some((e) => e.type === 'enemy_attack' && (e.targets as number[]).includes(me));
  if (struck) at(t + CONTACT_MS, mine ? HAPTIC.plateLost : HAPTIC.squadHit);
}

/** The drop starts when the server lets go of it: one thud per mech, in the order they stand. */
let dropping = false;
function playDrop(f: UpdateFrame<PilotStateView>) {
  const s = f.view.shared;
  if (s.phase !== 'battle_intro') return void (dropping = false);
  if (f.timer.holding || dropping || f.timer.remaining_ms == null) return;
  dropping = true;
  timers.forEach(clearTimeout);
  timers = [];
  const gone = f.timer.total_ms - f.timer.remaining_ms;
  // A drop cut short (no TV, a pinned clock) has no landings to feel.
  s.turn_slot_order.forEach((id, slot) => landsAt(slot) < f.timer.total_ms && landsAt(slot) > gone && at(landsAt(slot) - gone, id === f.view.pilot ? HAPTIC.touchdown : HAPTIC.thud));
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
    if (f.events.some((e) => e.type === 'turn_resolving')) playClimax(f.events, me, !f.view.shared.kaiju?.parts.some((p) => p.active && !p.broken));
    playDrop(f);
  } catch {
    /* never let a haptic cue break the frame */
  }
}
