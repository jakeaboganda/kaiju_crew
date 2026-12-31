// What every phone screen is put together from.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { HEART, heartsHtml } from '../shared/hearts';
import { wears, type LiveryId } from '../shared/liveries';
import { faceHtml } from '../shared/pilots';
import type { Catalog, ClientMsg, Mission, PilotStateView, Symbol, TimerView, UpdateFrame } from '../shared/protocol';
import { LOCK_SVG } from '../shared/symbols';
import { HAPTIC, buzz } from './haptics';
import { Sym } from './icons';

export type Frame = UpdateFrame<PilotStateView>;
export type Send = (m: ClientMsg) => void;

export interface ScreenProps {
  v: PilotStateView;
  frame: Frame;
  send: Send;
  catalog: Catalog;
  say: (m: string) => void;
  lesson: string;
}

/** The whole phone goes quiet: the show is on the TV. */
export function EyesUp({ head = 'EYES UP', order, note }: { head?: string; order: string; note?: string }) {
  return (
    <div class="eyesup" role="status">
      <div class="standby">
        <h1>{head}</h1>
        <p>{order}</p>
        {note && <em>{note}</em>}
      </div>
    </div>
  );
}

/** Who has agreed so far: [NOVA ✓] [VEX ...]. */
export function Chips({ frame, on }: { frame: Frame; on?: boolean[] }) {
  const ready = on ?? frame.crew.ready;
  return (
    <div class="chips">
      {frame.view.shared.pilots.map((p) => (
        <span key={p.id} data-chip={p.id} class={frame.connected[p.id] === false ? 'gone' : ready[p.id] ? 'on' : ''} style={accent(p)}>
          {p.name} {frame.connected[p.id] === false ? '—' : ready[p.id] ? '✓' : '...'}
        </span>
      ))}
    </div>
  );
}
export const tally = (frame: Frame) => `${frame.crew.ready.filter((x, i) => x && frame.connected[i]).length}/${frame.connected.filter(Boolean).length}`;

/** One big yes, which can be taken back until the last pilot has said it too. */
export function Agree({ frame, send, ask, name }: { frame: Frame; send: Send; ask: ComponentChildren; name: string }) {
  const mine = frame.crew.ready[frame.view.pilot];
  const locked = frame.crew.locked_ms > 0;
  return (
    <button class={`big agree${mine ? ' yes' : ' go'}`} data-action={name} data-on={mine ? 1 : 0} disabled={locked} onClick={() => (buzz(HAPTIC.tap), send({ type: 'ready', ready: !mine }))}>
      {mine ? `READY — WAITING FOR CREW (${tally(frame)})` : ask}
    </button>
  );
}

/** Host only, for a phone that died or walked off. Held down on purpose, never tapped by accident. */
export const FORCE_MS = 600;
export function Force({ frame, send, label, mission }: { frame: Frame; send: Send; label: string; mission?: Mission }) {
  const timer = useRef(0);
  const [down, setDown] = useState(false);
  const stop = () => (clearTimeout(timer.current), setDown(false));
  useEffect(() => () => clearTimeout(timer.current), []);
  if (frame.crew.host !== frame.view.pilot) return null;
  return (
    <button
      class={`force${down ? ' down' : ''}`}
      style={{ '--ms': `${FORCE_MS}ms` }}
      data-action="force"
      onPointerDown={() => {
        setDown(true);
        timer.current = window.setTimeout(() => (setDown(false), buzz(HAPTIC.special), send({ type: 'force_advance', mission })), FORCE_MS);
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
    >
      <i class="fill" />
      <span>HOST: HOLD TO {label}</span>
    </button>
  );
}

/** Whole seconds left of a server-side countdown. */
export function Countdown({ ms }: { ms: number }) {
  const end = useRef(0);
  const [, tick] = useState(0);
  useEffect(() => {
    end.current = performance.now() + ms;
    const id = setInterval(() => tick((n) => n + 1), 100);
    return () => clearInterval(id);
  }, [ms]);
  const n = Math.max(1, Math.ceil(((end.current || performance.now() + ms) - performance.now()) / 1000));
  return <b key={n}>{n}</b>;
}

/** Button text from the server uses emoji for icons; draw ours. */
const ICON_CHARS: Record<string, Symbol> = { '⚔': 'strike', '🚀': 'thrust', '⚡': 'charge', '★': 'wild' };
/** A line of text with a crimson heart in it. */
export const Hearty = ({ text }: { text: string }) => <>{text.split(HEART).flatMap((x, i) => (i ? [<span key={i} class="h">{HEART}</span>, x] : [x]))}</>;
export function Label({ text, size = 18 }: { text: string; size?: number }) {
  return (
    <>
      {text.split(/(⚔|🚀|⚡|★|🔒)/u).map((x, i) => (ICON_CHARS[x] ? <Sym key={i} s={ICON_CHARS[x]} size={size} /> : x === '🔒' ? <i key={i} class="lk" style={{ width: `${size}px`, height: `${size}px` }} dangerouslySetInnerHTML={{ __html: LOCK_SVG }} /> : x))}
    </>
  );
}

export const stationName = (c: Catalog, id: string | null) => c.stations.stations.find((s) => s.id === id)?.name ?? '—';
/** A pilot as far as looks go. */
export type Look = { station: string | null; livery_id?: LiveryId } | null | undefined;
export const accent = (p: Look) => ({ '--acc': wears(p).ui });

/** The pilot's face, in the colours of the mech. */
export const Portrait = ({ of }: { of: Look }) => <span class="portrait" dangerouslySetInnerHTML={{ __html: faceHtml(of?.station, '', of?.livery_id) }} />;

/** Hearts of one mech. */
export const Hearts = ({ n, max }: { n: number; max: number }) => <span class={`hearts${n <= 1 ? ' crit' : ''}`} role="img" aria-label={`${n} of ${max} hearts`} dangerouslySetInnerHTML={{ __html: heartsHtml(n, max) }} />;

export function Clock({ timer, phase }: { timer: TimerView; phase: string }) {
  const end = useRef(0);
  const [, tick] = useState(0);
  useEffect(() => {
    end.current = performance.now() + (timer.remaining_ms ?? 0);
    tick((n) => n + 1);
  }, [timer]);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 100);
    return () => clearInterval(id);
  }, []);
  if (phase === 'turn_climax') return <b class="clock clash">IMPACT</b>;
  if (timer.snap) return <b class="clock clash">{timer.locked ? 'LOCKED' : timer.remaining_ms ? 'CLEAR' : 'TIME'}</b>;
  if (timer.untimed) return <b class="clock calm">NO CLOCK</b>;
  const ms = timer.paused || timer.holding || timer.teaching || timer.grace || timer.scan_ms != null ? (timer.remaining_ms ?? 0) : Math.max(0, end.current - performance.now());
  return <b class={`clock${ms < 5000 && !timer.grace ? ' low' : ''}`}>{timer.remaining_ms == null ? '--' : (ms / 1000).toFixed(1)}</b>;
}
