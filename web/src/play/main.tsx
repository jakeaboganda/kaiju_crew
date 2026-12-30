import { render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Conn, hasSeat } from '../shared/net';
import { fetchCatalog } from '../shared/protocol';
import type { AppearancePatch, BucketView, Catalog, ClientMsg, Fill, HandCardView, Mission, PilotPublic, PilotStateView, StageView, Symbol, TimerView, UpdateFrame } from '../shared/protocol';
import { LOCK_SVG, SYMBOL_COLOR, SYMBOL_NAME, installPrism, symbolSvg } from '../shared/symbols';
import { faceHtml, mechSvg } from '../shared/pilots';
import { BROKEN_HEART, HEART, heartsHtml } from '../shared/hearts';
import { altitude, lane } from '../shared/intro';
import { CORE_OPEN, isSim, livery, passiveToast, targetOrder, targetTitle } from '../shared/words';
import { CardFace, cardClass, kicker } from './card';
import { HAPTIC, buzz, haptics } from './haptics';
import { Icon, STATION_COLOR, StationIcon, Sym, isIcon } from './icons';
import type { IconName } from './icons';
import type { ComponentChildren } from 'preact';
import './play.css';

type Frame = UpdateFrame<PilotStateView>;
type Send = (m: ClientMsg) => void;

const room = (new URLSearchParams(location.search).get('room') ?? '').toUpperCase();
let latest: Frame | null = null;
let conn: Conn<PilotStateView> | null = null;
(window as any).__kc = {
  view: () => latest?.view ?? null,
  frame: () => latest,
  send: (m: ClientMsg) => conn?.send(m),
};

// ---- live target ping ---------------------------------------------------------------------
// `target_hover` tells the TV which bucket this pilot is aiming at. It is ephemeral chatter: sent
// only when the aim changes, at most once per HOVER_MS, and kept out of the `window.__sent` log
// that the capture harness (scripts/lib/capture.mjs) uses to check which command a gesture produced.
const HOVER_MS = 100;
const hover = (() => {
  let want: number | null = null;
  let sent: number | null = null;
  let last = -1e9;
  let timer = 0;
  const flush = () => {
    timer = 0;
    if (want === sent || !conn) return;
    const msg: ClientMsg = { type: 'target_hover', bucket_id: want };
    conn.send(msg);
    sent = want;
    last = performance.now();
    const log = (window as any).__sent;
    if (Array.isArray(log)) {
      const i = log.lastIndexOf(JSON.stringify(msg));
      if (i >= 0) log.splice(i, 1);
    }
  };
  return {
    aim(bucket: number | null) {
      want = bucket;
      if (want === sent || timer) return;
      const wait = last + HOVER_MS - performance.now();
      if (wait <= 0) flush();
      else timer = window.setTimeout(flush, wait);
    },
    /** A fresh socket knows nothing about the old aim. */
    reset() {
      sent = null;
      if (want != null) this.aim(want);
    },
  };
})();

/** Called when the server refuses a command, so an optimistic play can be put back in the hand. */
const rejected = new Set<() => void>();

/** Leftover icons that jumped to another bucket get a small, non-blocking note. */
function announceSpill(f: Frame, say: (m: string) => void) {
  for (const e of f.events) {
    if (e.type !== 'card_played' || e.pilot !== f.view.pilot) continue;
    const spilled = (e.fills as Fill[]).filter((x) => x.spilled && !x.bonus);
    if (!spilled.length) continue;
    const to = f.view.shared.active_buckets.find((b) => b.id === spilled[0].bucket);
    if (to) say(`${SYMBOL_NAME[spilled[0].symbol]} spilled to ${to.kind === 'core' ? 'THE CORE' : to.kind === 'reboot' ? 'THE REBOOT' : to.name.toUpperCase()}`);
  }
}

/** What the always-on passives just did for this pilot. In the drill the first one is spelled out. */
const taught = { sim: false, fired: false };
function announcePassives(f: Frame, say: (m: string, perk?: string) => void) {
  const v = f.view, sim = isSim(v.shared);
  if (sim !== taught.sim || f.events.some((e) => e.type === 'run_started')) Object.assign(taught, { sim, fired: false });
  for (const e of f.events) {
    if (e.type !== 'passive_fired') continue;
    if (e.ally === v.pilot) say(`+${e.count} AMMO FROM ${v.shared.pilots[e.pilot]?.name.toUpperCase()}`, livery(v.shared.pilots[e.pilot]?.station).ui);
    if (e.pilot !== v.pilot) continue;
    const text = passiveToast(e as any, v.shared.pilots[e.ally]?.name.toUpperCase());
    say(sim && !taught.fired ? `YOUR PASSIVE FIRED: ${text}` : text, livery(v.station).ui);
    taught.fired = true;
  }
}

// ------------------------------------------------------------------ app

function App() {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [joined, setJoined] = useState(() => hasSeat(room));
  const [name, setName] = useState(() => localStorage.getItem('kaiju-name') ?? '');
  const [online, setOnline] = useState(false);
  const [kicked, setKicked] = useState(false);
  const [toast, setToast] = useState<{ text: string; perk?: string; key: number } | null>(null);
  const toastTimer = useRef(0);
  /** The lesson on the TV right now; its title only travels with the event. */
  const lesson = useRef('');

  const say = (text: string, perk?: string) => {
    setToast((t) => ({ text, perk, key: (t?.key ?? 0) + 1 }));
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), perk ? 1500 + text.length * 22 : 2600);
  };

  useEffect(() => {
    fetchCatalog().then(
      setCatalog,
      (e) => say(String(e.message ?? e)),
    );
  }, []);

  useEffect(() => {
    if (!joined || !room) return;
    const c = new Conn<PilotStateView>({
      room,
      role: 'pilot',
      name: name.trim() || undefined,
      onUpdate: (f) => {
        haptics(f);
        for (const e of f.events) if (e.type === 'jit_callout') lesson.current = String(e.title);
        if (f.events.length) (announceSpill(f, say), announcePassives(f, say));
        if (f.events.some((e) => e.type === 'core_exposed')) say(CORE_OPEN, '#ff4a3d');
        for (const e of f.events) if (e.type === 'reboot_ping' && e.pilot !== f.view.pilot) say(`${f.view.shared.pilots[e.pilot]?.name} IS CALLING FOR A REBOOT`);
        latest = f;
        setFrame(f);
      },
      onStatus: (up) => {
        if (up) hover.reset();
        setOnline(up);
      },
      onError: (m) => {
        rejected.forEach((fn) => fn());
        say(m);
        if (!latest) setJoined(false); // never seated: back to the join screen
      },
      onKicked: () => setKicked(true),
    });
    conn = c;
    return () => {
      c.close();
      conn = null;
    };
  }, [joined]);

  const send: Send = (m) => conn?.send(m);
  let screen = 'join';
  let body;
  if (!room) body = <Center title="NO ROOM" sub="Scan the QR code on the TV." />;
  else if (kicked) {
    screen = 'end';
    body = <Center title="SEAT RELEASED" sub="You left the crew." link />;
  } else if (!joined || !frame) {
    body = (
      <form
        class="join"
        onSubmit={(e) => {
          e.preventDefault();
          localStorage.setItem('kaiju-name', name.trim());
          latest = null;
          setJoined(true);
        }}
      >
        <h1 class="logo">
          KAIJU <em>CREW</em>
        </h1>
        <p class="roomtag">
          PILOT LINK · ROOM <b>{room}</b>
        </p>
        <input value={name} maxLength={14} placeholder="CALLSIGN" autocomplete="off" onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        <button class="big go" data-action="join" disabled={joined}>
          {joined ? 'LINKING…' : 'STRAP IN'}
        </button>
      </form>
    );
  } else if (!catalog) body = <Center title="LOADING" sub="Fetching station data…" />;
  else {
    const v = frame.view;
    const p = v.shared.phase;
    const props = { v, frame, send, catalog, say, lesson: lesson.current };
    if (p === 'lobby') (screen = 'lobby'), (body = <Lobby {...props} />);
    else if (p === 'briefing') (screen = 'briefing'), (body = <Briefing {...props} />);
    else if (p === 'battle_intro') (screen = 'drop'), (body = <Drop {...props} />);
    else if (p === 'chest_cannon') (screen = v.shared.pilots[v.pilot]?.downed ? 'outro' : 'cannon'), (body = v.shared.pilots[v.pilot]?.downed ? <EyesUp head="MECH DOWN" order="YOUR SQUAD FINISHES IT — WATCH THE TV" /> : <ChestCannon {...props} />);
    else if ((p === 'turn_climax' && v.shared.kaiju?.dead) || p === 'wave_outro' || (p === 'wave_victory' && frame.crew.locked_ms > 0)) (screen = 'outro'), (body = <EyesUp head="TARGET NEUTRALIZED" order="WATCH THE TV" />);
    else if (p === 'wave_victory' || p === 'defeat') (screen = p === 'defeat' ? 'end' : 'victory'), (body = <AfterBattle {...props} />);
    else if (p === 'combat_turn' || p === 'turn_climax') (screen = 'combat'), (body = <Combat {...props} />);
    else if (p === 'card_draft') (screen = 'draft'), (body = <Draft {...props} />);
    else (screen = 'relic'), (body = <RelicVote {...props} />);
  }
  return (
    <div class="root" data-screen={screen} style={accent(frame?.view.station)}>
      {joined && frame && !online && !kicked && <div class="banner">CONNECTION LOST — RELINKING…</div>}
      {body}
      {toast && (
        <div key={toast.key} class={`toast${toast.perk ? ' perk' : ''}`} style={toast.perk ? { '--acc': toast.perk } : undefined}>
          {toast.text}
        </div>
      )}
    </div>
  );
}

function Center({ title, sub, link, win }: { title: string; sub: string; link?: boolean; win?: boolean }) {
  return (
    <div class={`center${win ? ' win' : ''}`}>
      <h1>{title}</h1>
      <p class="dim">{sub}</p>
      {link && (
        <a class="big" href="/">
          BACK TO BASE
        </a>
      )}
    </div>
  );
}

interface ScreenProps {
  v: PilotStateView;
  frame: Frame;
  send: Send;
  catalog: Catalog;
  say: (m: string) => void;
  lesson: string;
}

// ------------------------------------------------------------------ eyes up, and moving on together

/** The whole phone goes quiet: the show is on the TV. */
function EyesUp({ head = 'EYES UP', order, note }: { head?: string; order: string; note?: string }) {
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

/** The mech is on its way down: how far still, and where it is going to land. */
function Drop({ v, frame }: ScreenProps) {
  const { holding, remaining_ms, total_ms } = frame.timer;
  const me = v.shared.pilots[v.pilot];
  const end = useRef(0);
  const [, tick] = useState(0);
  useEffect(() => {
    end.current = performance.now() + (remaining_ms ?? 0);
    if (holding) return;
    const id = setInterval(() => tick((n) => n + 1), 50);
    return () => clearInterval(id);
  }, [frame.timer]);
  const left = holding ? total_ms : Math.max(0, (end.current || performance.now() + (remaining_ms ?? 0)) - performance.now());
  const m = altitude(total_ms - left, me.slot_index);
  return (
    <div class={`eyesup drop${m <= 0 ? ' down' : ''}`} role="status">
      <div class="standby">
        <h1>EYES UP</h1>
        <p>INCOMING DROP!</p>
        <div class="alti" aria-hidden="true">
          <i class="tape" style={{ backgroundPositionY: `${m * 3}px` }} />
          <b>{m <= 0 ? 'TOUCHDOWN' : `${m} M`}</b>
          <u style={{ transform: `translateY(${(1 - m / 180) * 118}px)` }}>▼</u>
        </div>
        <Arc me={me} pilots={v.shared.pilots} order={v.shared.turn_slot_order} />
      </div>
    </div>
  );
}

/** Where this mech stands in the squad, as the TV shows it: one dot per mech on a shallow bow. */
function Arc({ me, pilots, order }: { me: PilotPublic; pilots: PilotPublic[]; order: number[] }) {
  const n = me.slot_count;
  const W = 62, at = (i: number) => (n > 1 ? i / (n - 1) : 0.5) * 2 - 1;
  return (
    <span class="arc" data-slot={me.slot_index} data-lane={lane(me.slot_index, n)} role="img" aria-label={`Position ${me.slot_index + 1} of ${n}`}>
      <svg viewBox={`0 0 ${W} 20`} aria-hidden="true">
        <path d={`M6 5 Q${W / 2} 25 ${W - 6} 5`} />
        {order.map((id, i) => {
          const x = at(i), cx = W / 2 + x * (W / 2 - 6), cy = 15 - 10 * x * x;
          return id === me.id ? (
            <g key={id} class="me">
              <circle cx={cx} cy={cy} r="5.2" />
              <circle cx={cx} cy={cy} r="2.2" />
            </g>
          ) : (
            <circle key={id} class={pilots[id]?.downed ? 'out' : ''} cx={cx} cy={cy} r="2.8" />
          );
        })}
      </svg>
      <small key={me.slot_index}>{lane(me.slot_index, n)}</small>
    </span>
  );
}

/** Who has agreed so far: [NOVA ✓] [VEX ...]. */
function Chips({ frame, on }: { frame: Frame; on?: boolean[] }) {
  const ready = on ?? frame.crew.ready;
  return (
    <div class="chips">
      {frame.view.shared.pilots.map((p) => (
        <span key={p.id} data-chip={p.id} class={frame.connected[p.id] === false ? 'gone' : ready[p.id] ? 'on' : ''} style={accent(p.station)}>
          {p.name} {frame.connected[p.id] === false ? '—' : ready[p.id] ? '✓' : '...'}
        </span>
      ))}
    </div>
  );
}
const tally = (frame: Frame) => `${frame.crew.ready.filter((x, i) => x && frame.connected[i]).length}/${frame.connected.filter(Boolean).length}`;

/** One big yes, which can be taken back until the last pilot has said it too. */
function Agree({ frame, send, ask, name }: { frame: Frame; send: Send; ask: ComponentChildren; name: string }) {
  const mine = frame.crew.ready[frame.view.pilot];
  const locked = frame.crew.locked_ms > 0;
  return (
    <button class={`big agree${mine ? ' yes' : ' go'}`} data-action={name} data-on={mine ? 1 : 0} disabled={locked} onClick={() => (buzz(HAPTIC.tap), send({ type: 'ready', ready: !mine }))}>
      {mine ? `READY — WAITING FOR CREW (${tally(frame)})` : ask}
    </button>
  );
}

/** Host only, for a phone that died or walked off. Held down on purpose, never tapped by accident. */
const FORCE_MS = 600;
function Force({ frame, send, label, mission }: { frame: Frame; send: Send; label: string; mission?: Mission }) {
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
function Countdown({ ms }: { ms: number }) {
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
const Hearty = ({ text }: { text: string }) => <>{text.split(HEART).flatMap((x, i) => (i ? [<span key={i} class="h">{HEART}</span>, x] : [x]))}</>;
function Label({ text, size = 18 }: { text: string; size?: number }) {
  return (
    <>
      {text.split(/(⚔|🚀|⚡|★|🔒)/u).map((x, i) => (ICON_CHARS[x] ? <Sym key={i} s={ICON_CHARS[x]} size={size} /> : x === '🔒' ? <i key={i} class="lk" style={{ width: `${size}px`, height: `${size}px` }} dangerouslySetInnerHTML={{ __html: LOCK_SVG }} /> : x))}
    </>
  );
}

const stationName = (c: Catalog, id: string | null) => c.stations.stations.find((s) => s.id === id)?.name ?? '—';
const accent = (station: string | null | undefined) => ({ '--acc': (station && STATION_COLOR[station]) || '#9fb0c8' });

/** The pilot's face, in the colours of the mech. */
const Portrait = ({ station }: { station: string | null }) => <span class="portrait" dangerouslySetInnerHTML={{ __html: faceHtml(station) }} />;

/** Hearts of one mech. */
const Hearts = ({ n, max }: { n: number; max: number }) => <span class={`hearts${n <= 1 ? ' crit' : ''}`} role="img" aria-label={`${n} of ${max} hearts`} dangerouslySetInnerHTML={{ __html: heartsHtml(n, max) }} />;

// ------------------------------------------------------------------ lobby

const FORGE_TABS: [string, IconName][] = [
  ['Chassis', 'hull'],
  ['Head', 'mark'],
  ['Finish', 'cleanse'],
  ['My Weapon', 'blade_arm'],
  ['Presets', 'copy'],
];

function Lobby({ v, frame, send, catalog, say }: ScreenProps) {
  const s = v.shared;
  const a = s.appearance;
  const cos = catalog.cosmetics;
  const [tab, setTab] = useState(0);
  const [presets, setPresets] = useState<{ id: string; name: string }[]>([]);
  const [fighter, setFighter] = useState(a.name);
  useEffect(() => setFighter(a.name), [a.name]);
  const loadPresets = () =>
    fetch('/api/presets')
      .then((r) => r.json())
      .then((j) => setPresets(j.presets ?? []))
      .catch(() => {});
  useEffect(() => {
    if (tab === 4) loadPresets();
  }, [tab]);
  const patch = (p: AppearancePatch) => send({ type: 'update_appearance', patch: p });
  const go = frame.crew.go_ms;
  /** The two icons a station's deck is mostly made of. */
  const specialty = (id: string) => {
    const n = new Map<Symbol, number>();
    for (const [c, many] of catalog.stations.stations.find((x) => x.id === id)?.starter_deck ?? []) for (const x of catalog.cards.cards.find((k) => k.id === c)?.symbols ?? []) n.set(x, (n.get(x) ?? 0) + many);
    return [...n].sort((x, y) => y[1] - x[1]).slice(0, 2).map(([x]) => x);
  };
  const Opt = ({ on, label, sub, onPick, hex }: { on: boolean; label: string; sub?: string; onPick: () => void; hex?: string }) => (
    <button class={`opt${on ? ' on' : ''}`} onClick={onPick}>
      {hex && <span class="sw" style={{ background: hex }} />}
      <b>{label}</b>
      {sub && <small>{sub}</small>}
    </button>
  );
  const weapons = cos.station_weapons.filter((w) => w.station === v.station);
  const myWeapon = (v.station && a.station_weapons[v.station]) || null;
  return (
    <div class="lobby scroll">
      <header>
        <b>ROOM {room}</b>
        <span>
          {v.name} · {s.pilots.length} pilot{s.pilots.length === 1 ? '' : 's'}
        </span>
        <button class="link" onClick={() => send({ type: 'leave' })}>
          LEAVE
        </button>
      </header>
      <h2>STATION</h2>
      <div class="stations">
        {s.stations.map((st) => {
          const mine = st.claimed_by === v.pilot;
          const taken = st.claimed_by != null && !mine;
          const def = catalog.stations.stations.find((x) => x.id === st.id);
          return (
            <button key={st.id} data-station={st.id} style={accent(st.id)} class={`station${mine ? ' on' : ''}${mine && frame.crew.ready[v.pilot] ? ' ready' : ''}${taken ? ' taken' : ''}`} disabled={taken} onClick={() => send({ type: 'claim_station', station: st.id })}>
              <span class="bust">
                <Portrait station={st.id} />
                <i class="mech" dangerouslySetInnerHTML={{ __html: mechSvg(st.id) }} />
                {(taken || mine) && <em>{mine ? 'YOU' : s.pilots[st.claimed_by!]?.name}</em>}
                <span class="deckicons">
                  {specialty(st.id).map((x) => (
                    <Sym key={x} s={x} size={20} />
                  ))}
                </span>
              </span>
              <b>
                {st.name} — {st.title}
              </b>
              <span class="passive">
                <Label text={st.passive_label} size={15} />
              </span>
              <small>
                {def?.special_name}: <Label text={def?.special_label ?? ''} size={13} />
              </small>
            </button>
          );
        })}
      </div>
      <h2>SQUAD FORGE · {a.name}</h2>
      <div class="tabs">
        {FORGE_TABS.map(([t, ico], i) => (
          <button key={t} class={tab === i ? 'on' : ''} onClick={() => setTab(i)}>
            <Icon name={ico} size={16} />
            <span>{t}</span>
          </button>
        ))}
      </div>
      <div class="opts">
        {tab === 0 && cos.chassis.map((c) => <Opt key={c.id} on={a.chassis_id === c.id} label={c.name} sub={c.blurb} onPick={() => patch({ chassis_id: c.id })} />)}
        {tab === 1 && (
          <>
            <h3>HEAD CREST</h3>
            {cos.head_crests.map((c) => (
              <Opt key={c.id} on={a.head_crest === c.id} label={c.name} onPick={() => patch({ head_crest: c.id })} />
            ))}
          </>
        )}
        {tab === 2 && (
          <>
            <p class="dim">Every mech wears its station's own paint.</p>
            <h3>SURFACE FINISH</h3>
            {cos.finishes.map((c) => (
              <Opt key={c.id} on={a.color_palette.finish === c.id} label={c.name} onPick={() => patch({ finish: c.id })} />
            ))}
          </>
        )}
        {tab === 3 &&
          (v.station ? (
            weapons.map((w, i) => <Opt key={w.id} on={myWeapon ? myWeapon === w.id : i === 0} label={w.name} sub={stationName(catalog, v.station)} onPick={() => patch({ station_weapon: w.id })} />)
          ) : (
            <p class="dim">Claim a station to pick its weapon.</p>
          ))}
        {tab === 4 && (
          <>
            <h3>SQUAD NAME</h3>
            <form
              class="row"
              onSubmit={(e) => {
                e.preventDefault();
                if (fighter.trim()) patch({ name: fighter.trim() });
              }}
            >
              <input value={fighter} maxLength={cos.max_name_len} onInput={(e) => setFighter((e.target as HTMLInputElement).value)} />
              <button class="opt on">RENAME</button>
            </form>
            <h3>PRESETS</h3>
            <button
              class="opt"
              onClick={() =>
                fetch('/api/presets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: a.name, appearance: a }) })
                  .then((r) => r.json())
                  .then((j) => (say(j.error ?? `Saved “${a.name}”`), loadPresets()))
                  .catch(() => say('Save failed'))
              }
            >
              <b>SAVE CURRENT LOOK</b>
              <small>as “{a.name}”</small>
            </button>
            {presets.map((p) => (
              <Opt key={p.id} on={false} label={p.name} sub="tap to load" onPick={() => send({ type: 'load_preset', id: p.id })} />
            ))}
          </>
        )}
      </div>
      <button class={`opt toggle${s.briefing_enabled ? ' on' : ''}`} data-action="briefing" onClick={() => send({ type: 'set_briefing', enabled: !s.briefing_enabled })}>
        <b>BRIEFING: {s.briefing_enabled ? 'ON' : 'OFF'}</b>
        <small>Three quick slides on the TV</small>
      </button>
      <div class="crewbar">
        <Chips frame={frame} />
        {go != null ? (
          <button class="big launching" data-action="unready" onClick={() => send({ type: 'ready', ready: false })}>
            <Countdown ms={go} />
            <span>
              {frame.crew.mission === 'sim' ? 'STARTING TRAINING SIM' : 'DEPLOYING'}
              <small>TAP TO UNREADY</small>
            </span>
          </button>
        ) : frame.crew.agreed ? (
          <>
            <p class="ask">CREW READY — CHOOSE THE MISSION</p>
            {(s.sim_done || !s.briefing_enabled ? (['live', 'sim'] as const) : (['sim', 'live'] as const)).map((m, i) => (
              <button key={m} class={`big${i ? '' : ' go'}`} data-action={`launch-${m}`} onClick={() => send({ type: 'launch', mission: m })}>
                {m === 'sim' ? 'RUN TRAINING SIM (~90s)' : `DEPLOY LIVE — ${s.total_waves} WAVES`}
              </button>
            ))}
            <button class="link" data-action="unready" onClick={() => send({ type: 'ready', ready: false })}>
              UNREADY
            </button>
          </>
        ) : v.station ? (
          <Agree frame={frame} send={send} ask="READY ✓" name="ready" />
        ) : (
          <button class="big" disabled>
            PICK A STATION
          </button>
        )}
        {go == null && !frame.crew.agreed && s.pilots.length >= 2 && <Force frame={frame} send={send} label="FORCE LAUNCH" mission="live" />}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ briefing

/** Everybody looks at the TV; the button wakes up once the Commander has finished the slide. */
function Briefing({ frame, send }: ScreenProps) {
  const { slides, slide = 0 } = frame.timer;
  const locked = frame.crew.locked_ms > 0;
  return (
    <div class="center eyes">
      <h1>EYES UP</h1>
      <p class="watch">COMMANDER BRIEFING</p>
      <p class="dim">
        SLIDE {slide + 1} / {slides?.length ?? 3}
      </p>
      <Agree frame={frame} send={send} ask={locked ? 'LISTEN TO THE COMMANDER…' : 'GOT IT ✓'} name="got-it" />
      <Chips frame={frame} />
      <Force frame={frame} send={send} label="FORCE NEXT" />
    </div>
  );
}

// ------------------------------------------------------------------ combat

function Clock({ timer, phase }: { timer: TimerView; phase: string }) {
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

/** More open slots than this in one stage become counters: "⚔ ×5". */
const MANY = 6;
const CLEARED_MS = 600;

type Item = { kind: 'slot'; symbol: Symbol } | { kind: 'pill'; symbol: Symbol; n: number } | { kind: 'gate' };

/** What one stage still needs: a box per icon, or big counters while a lot is missing. */
function stageItems(st: StageView): Item[] {
  const open = st.slots.filter((x) => !x.filled_by);
  if (open.length <= MANY) return open.map((x) => ({ kind: 'slot', symbol: x.symbol }));
  const n = new Map<Symbol, number>();
  for (const x of open) n.set(x.symbol, (n.get(x.symbol) ?? 0) + 1);
  return [...n].map(([symbol, n]) => ({ kind: 'pill', symbol, n }));
}
/** Finished front stages leave; a padlock stands between what is open and what is not. */
const openStages = (b: BucketView) => b.stages.filter((st) => st.slots.some((x) => !x.filled_by));
const itemWidth = (it: Item, size: number) => (it.kind === 'slot' ? size + 7 : it.kind === 'gate' ? 43 : size * 2.15 + 7);

const TARGET_ICON = { danger: 'incoming', part: 'lock_on', core: 'damage_core', reboot: 'repair' } as const;

/** What is left of the order when four or five targets share the screen. */
const shortOrder = (b: BucketView, pilots: PilotPublic[], me: number) => (b.kind === 'danger' ? (b.target == null ? `−2 ${HEART} EACH` : b.target === me ? '⚠ TARGETING YOU' : targetOrder(b, pilots, me)) : b.kind === 'part' ? 'BREAK IT' : b.kind === 'reboot' ? 'ANY ICON' : 'SHATTER TO EXECUTE!');

/** What this pilot should see first: the attack on them, then whoever is down. */
const urgency = (b: BucketView, me: number) => (b.kind === 'danger' && (b.target === me || b.target == null) ? 0 : b.kind === 'reboot' ? 1 : b.kind === 'danger' ? 2 : 3);

/** The icon this station lands twice, and where: Aegis blocks, Blade Arm breaks. */
const DOUBLES: Record<string, { kind: BucketView['kind']; symbol: Symbol }> = { aegis: { kind: 'danger', symbol: 'shield' }, blade_arm: { kind: 'part', symbol: 'strike' } };
/** This card on this target would land its second hit too: there has to be a slot left for it. */
function lands2x(station: string | null, c: HandCardView, b: BucketView): boolean {
  const d = DOUBLES[station ?? ''];
  if (!d || b.kind !== d.kind || b.cleared || !c.targets.includes(b.id) || !c.symbols.includes(d.symbol)) return false;
  const open = openStages(b), here = open[0]?.slots.filter((x) => !x.filled_by) ?? [], fits = (x: { symbol: string }) => x.symbol === d.symbol || x.symbol === 'wild';
  const n = here.filter(fits).length;
  // The hit that finishes one stage lets the second into the next.
  return n >= 2 || (n === 1 && here.length === 1 && !!open[1]?.slots.some(fits));
}

function Bucket({ b, size, tight, state, twice, hit, pilots, me, onTap }: { b: BucketView; size: number; tight: boolean; state: '' | 'ok' | 'no'; twice: boolean; hit: Hit | null; pilots: PilotPublic[]; me: number; onTap: () => void }) {
  const you = b.kind === 'danger' && (b.target === me || b.target == null);
  const box = { width: `${size}px`, height: `${size}px` };
  return (
    <button data-bucket={b.id} data-kind={b.kind} class={`bucket k-${b.kind}${you && !b.cleared ? ' you' : ''}${b.cleared ? ' cleared' : ''}${state && ` ${state}`}`} onClick={onTap}>
      {b.cleared ? (
        <strong class="done">{b.kind === 'danger' ? 'BLOCKED ✓' : b.kind === 'reboot' ? 'BACK ONLINE ✓' : 'CLEARED ✓'}</strong>
      ) : (
        <>
          <span class="bh">
            <Icon name={TARGET_ICON[b.kind]} size={26} />
            <span>
              <b>{targetTitle(b)}{b.kind === 'reboot' && ` (${b.total} SLOTS)`}</b>
              <em><Hearty text={tight ? shortOrder(b, pilots, me) : targetOrder(b, pilots, me)} /></em>
            </span>
          </span>
          <span class="stages">
            {openStages(b).map((st, i) => (
              <>
                {i > 0 && (
                  <span key={`l${i}`} class="gate">
                    <i dangerouslySetInnerHTML={{ __html: LOCK_SVG }} />→
                  </span>
                )}
                <span key={i} class={`stage${st.locked ? ' locked' : ''}`}>
                  {stageItems(st).map((it, j) =>
                    it.kind === 'pill' ? (
                      <i key={it.symbol} class="pill" data-sym={st.locked ? '' : it.symbol} style={{ '--c': SYMBOL_COLOR[it.symbol], height: `${size}px`, minWidth: `${size * 2.15}px`, fontSize: `${size * 0.72}px` }}>
                        <Sym s={it.symbol} size={Math.round(size * 0.74)} />
                        <b key={it.n}>×{it.n}</b>
                      </i>
                    ) : it.kind === 'slot' ? (
                      <i key={j} class="slot" data-sym={st.locked ? '' : it.symbol} style={{ '--c': SYMBOL_COLOR[it.symbol], ...box }}>
                        <Sym s={it.symbol} size={Math.round(size * 0.74)} />
                      </i>
                    ) : null,
                  )}
                </span>
              </>
            ))}
          </span>
          <span class="prog">
            <i>
              <u style={{ transform: `scaleX(${b.filled / Math.max(1, b.total)})` }} />
            </i>
            <b>
              {b.filled} / {b.total}
            </b>
          </span>
        </>
      )}
      {twice && <i class="x2">×2</i>}
      {hit && (
        <>
          <i key={`f${hit.key}`} class="flash" />
          <i key={`p${hit.key}`} class="plus" style={{ left: `${hit.x}px`, top: `${hit.y}px` }} dangerouslySetInnerHTML={{ __html: `+${hit.symbols.map((x) => symbolSvg(x, 34)).join('')}` }} />
        </>
      )}
    </button>
  );
}

/** Slot sizes from roomy to last resort; the tight ones come with one-line headers. */
const FITS = [...Array.from({ length: 24 }, (_, i) => ({ size: 76 - 2 * i, tight: false })), ...Array.from({ length: 12 }, (_, i) => ({ size: 38 - 2 * i, tight: true }))];

/** The first of FITS at which every target should fit the panel. */
function firstFit(buckets: BucketView[], w: number, h: number): number {
  const at = FITS.findIndex(({ size, tight }) => {
    let used = 0;
    for (const b of buckets) {
      let rows = 1;
      let x = 0;
      const items = b.cleared ? [] : openStages(b).flatMap((st, i): Item[] => (i > 0 ? [{ kind: 'gate' }, ...stageItems(st)] : stageItems(st)));
      for (const it of items) {
        const iw = itemWidth(it, size);
        if (x + iw > w - 40) (rows += 1), (x = 0);
        x += iw;
      }
      used += tight ? (b.cleared ? 35 : 40 + rows * (size + 5)) : b.cleared ? 60 : 36 + rows * (size + 7) + 14 + 40;
    }
    return used <= h;
  });
  return at < 0 ? FITS.length - 1 : at;
}

/** The magazine: one notch per card this pilot owns, going dark as they are played. */
function Magazine({ v, live, send }: { v: PilotStateView; live: boolean; send: Send }) {
  const sim = isSim(v.shared);
  const n = v.cards_left;
  if (v.out_of_cards)
    return (
      <button class="reload" data-action="reload" disabled={!live || !v.can_reload} onClick={() => (send({ type: 'emergency_reload' }), buzz(HAPTIC.special))}>
        {v.can_reload ? (
          <>
            {sim ? 'MAGAZINE EMPTY — EMERGENCY RELOAD (FREE IN THE SIMULATOR)' : <>MAGAZINE EMPTY — EMERGENCY RELOAD <Hearty text={`(−1 ${HEART})`} /></>}
          </>
        ) : (v.shared.pilots[v.pilot]?.plates ?? 0) <= 1 ? (
          <Hearty text={`FINAL ${HEART} — ASK REACTOR FOR AMMO`} />
        ) : (
          'MAGAZINE EMPTY'
        )}
      </button>
    );
  return (
    <div class={`mag${n === 1 ? ' last' : n <= 3 ? ' low' : ''}${sim && v.shared.sim_step === 2 ? ' teach' : ''}`} aria-label={`${n} of ${v.cards_max} cards left`}>
      <span class="magt">
        <b>
          MAGAZINE: {n} / {v.cards_max}
        </b>
        <em>{n === 1 ? 'LAST CARD!' : n <= 3 ? `LOW AMMO — ${n} LEFT` : sim && v.shared.sim_step === 2 ? 'WATCH YOUR AMMO — CARDS ARE LIMITED' : ''}</em>
      </span>
      <span class="notches">
        {Array.from({ length: v.cards_max }, (_, i) => (
          <i key={i} class={i < n ? 'on' : ''} />
        ))}
      </span>
    </div>
  );
}

interface Hit { bucket: number; symbols: Symbol[]; key: number; /** over the slot it went to */ x: number; y: number }

/** Where a double-tapped card goes: the danger closest to blocked, a mech that is down, else the fullest part or core. */
function slamTarget(card: HandCardView, buckets: BucketView[]): number | null {
  const fit = buckets.filter((b) => card.targets.includes(b.id));
  const down = fit.find((b) => b.kind === 'reboot');
  const red = fit.filter((b) => b.kind === 'danger').sort((a, b) => a.total - a.filled - (b.total - b.filled));
  const gold = fit.filter((b) => b.kind !== 'danger').sort((a, b) => b.filled / b.total - a.filled / a.total);
  return (red[0] ?? down ?? gold[0])?.id ?? null;
}

function Combat({ v, frame, send, lesson }: ScreenProps) {
  const s = v.shared;
  const t = frame.timer;
  const scan = t.scan_ms ?? null;
  const mech = s.pilots[v.pilot];
  /** The clock is running. */
  const open = s.phase === 'combat_turn' && !t.teaching && !t.holding && !t.snap && scan == null;
  /** …and this mech still has something to spend. */
  const live = open && !mech.downed && mech.actions > 0 && !mech.holding;
  const hunted = s.active_buckets.some((b) => b.kind === 'danger' && (b.target === v.pilot || b.target == null));
  // EYES DOWN: the moment the controls unlock, every phone buzzes and lights its rim.
  const [wakes, setWakes] = useState(0);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current && live) {
      buzz(mech.plates === 1 ? (hunted ? [...HAPTIC.heartbeat, 160, ...HAPTIC.targeted] : HAPTIC.heartbeat) : hunted ? HAPTIC.targeted : HAPTIC.wake);
      setWakes((n) => n + 1);
    }
    wasOpen.current = open;
  }, [open]);
  // A Special that hits one target asks which one, but only when there is a choice.
  const [aiming, setAiming] = useState(false);
  useEffect(() => {
    if (!live) setAiming(false);
  }, [live]);
  // Ending the turn with cards that still fit takes a second tap.
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const id = setTimeout(() => setSure(false), 2200);
    return () => clearTimeout(id);
  }, [sure]);
  const [sel, setSel] = useState<number | null>(null);
  const [gone, setGone] = useState<number[]>([]);
  const [legend, setLegend] = useState(false);
  const [hit, setHit] = useState<Hit | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 360, h: 300 });

  // Played cards leave the hand at once; the server's next hand (or a refusal) settles it.
  useEffect(() => {
    const back = () => setGone([]);
    rejected.add(back);
    return () => void rejected.delete(back);
  }, []);
  useEffect(() => {
    setGone((g) => (g.some((i) => !v.hand.some((c) => c.instance === i)) ? g.filter((i) => v.hand.some((c) => c.instance === i)) : g));
  }, [v.hand]);
  // A cleared bucket says so for a moment, then makes room for the others.
  const clearedAt = useRef(new Map<number, number>());
  const [, wake] = useState(0);
  const first = useRef(true);
  for (const b of s.active_buckets) if (b.cleared && !clearedAt.current.has(b.id)) clearedAt.current.set(b.id, first.current ? -1e9 : performance.now());
  first.current = false;
  const cleared = s.active_buckets.filter((b) => b.cleared).length;
  useEffect(() => {
    const id = setTimeout(() => wake((n) => n + 1), CLEARED_MS + 20);
    return () => clearTimeout(id);
  }, [cleared]);
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const fit = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const buckets = s.active_buckets.filter((b) => !b.cleared || performance.now() - (clearedAt.current.get(b.id) ?? 0) < CLEARED_MS).sort((a, b) => urgency(a, v.pilot) - urgency(b, v.pilot));
  const hand = v.hand.filter((c) => !gone.includes(c.instance));
  // Cards keep their place: a new one slides into the gap the last one left.
  const seats = useRef<(number | null)[]>([]);
  const has = (id: number | null) => id != null && v.hand.some((c) => c.instance === id);
  const next: (number | null)[] = Array.from({ length: Math.max(4, v.hand.length) }, (_, i) => (has(seats.current[i] ?? null) ? seats.current[i] : null));
  for (const c of v.hand) if (!next.includes(c.instance)) next[next.indexOf(null)] = c.instance;
  seats.current = next;
  const wanted = [...new Set(s.active_buckets.filter((b) => !b.cleared).flatMap((b) => b.stages.flatMap((st) => (st.locked ? [] : st.slots.filter((x) => !x.filled_by).map((x) => x.symbol)))))];
  const deadHand = live && hand.length > 0 && wanted.length > 0 && !hand.some((c) => c.targets.length);
  const selCard = hand.find((c) => c.instance === sel) ?? null;
  const [dragId, setDragId] = useState<number | null>(null);
  const aimed = hand.find((c) => c.instance === dragId) ?? selCard;
  const play = (card: HandCardView, bucket: number) => {
    if (!live || !card.targets.includes(bucket)) return;
    send({ type: 'play_card', card_instance_id: card.instance, target_bucket_id: bucket });
    buzz(HAPTIC.tap);
    const need = s.active_buckets.find((b) => b.id === bucket)?.stages.flatMap((st) => (st.locked ? [] : st.slots.filter((x) => !x.filled_by).map((x) => x.symbol))) ?? [];
    const red = s.active_buckets.find((b) => b.id === bucket)?.kind === 'danger';
    const symbols = card.symbols.filter((x) => x === 'wild' || mech.wild_ready || (red && x === 'thrust' && v.station === 'thrusters') || need.includes(x));
    // Over the slot it fills, measured before that slot leaves the screen.
    const el = document.querySelector<HTMLElement>(`[data-bucket="${bucket}"]`);
    const slot = el?.querySelector(`[data-sym="${symbols[0]}"]`) ?? el?.querySelector('.stages');
    const a = el?.getBoundingClientRect(), r = slot?.getBoundingClientRect();
    const x = a && r ? Math.min(a.width - 60, Math.max(60, r.left + r.width / 2 - a.left)) : 120;
    setHit((h) => ({ bucket, symbols, key: (h?.key ?? 0) + 1, x, y: a && r ? r.top + r.height / 2 - a.top : 60 }));
    setGone((g) => [...g, card.instance]);
    setSel(null);
    hover.aim(null);
  };

  // A tapped card pings its first bucket so the TV shows where it could go; a dragged one pings
  // whatever is under the finger.
  const aim = live && selCard && dragId == null ? (selCard.targets[0] ?? null) : null;
  useEffect(() => {
    if (dragId == null) hover.aim(aim);
  }, [aim, dragId]);
  useEffect(() => () => hover.aim(null), []);

  // ---- drag: transforms only, written from rAF; drop zones are measured once at drag start ----
  const g = useRef<any>(null);
  const lastTap = useRef(0);
  const tapped = useRef({ id: -1, at: -1e9 });
  const endDrag = () => {
    const d = g.current;
    g.current = null;
    if (!d) return;
    cancelAnimationFrame(d.raf);
    if (d.over) delete d.over.z.dataset.hover;
    delete d.el.dataset.drag;
    d.el.style.transform = '';
    setDragId(null);
  };
  useEffect(() => endDrag, []);
  const under = (d: any) => d.rects.find((t: any) => d.x >= t.r.left - 6 && d.x <= t.r.right + 6 && d.y >= t.r.top - 8 && d.y <= t.r.bottom + 8) ?? null;
  const down = (e: PointerEvent, card: HandCardView) => {
    endDrag();
    const el = e.currentTarget as HTMLElement;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic events have no active pointer */
    }
    g.current = { card, el, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, drag: false, rects: [], over: null, raf: 0 };
  };
  const move = (e: PointerEvent) => {
    const d = g.current;
    if (!d) return;
    d.x = e.clientX;
    d.y = e.clientY;
    if (!d.drag) {
      if (Math.hypot(d.x - d.x0, d.y - d.y0) < 10 || !live) return;
      d.drag = true;
      d.el.dataset.drag = '1';
      setDragId(d.card.instance);
      for (const z of document.querySelectorAll<HTMLElement>('[data-bucket]')) {
        const id = Number(z.dataset.bucket);
        if (d.card.targets.includes(id)) d.rects.push({ z, id, r: z.getBoundingClientRect() });
      }
    }
    if (!d.raf)
      d.raf = requestAnimationFrame(() => {
        d.raf = 0;
        if (g.current !== d) return;
        const dx = d.x - d.x0;
        d.el.style.transform = `translate3d(${dx}px,${d.y - d.y0}px,0) scale(1.06) rotate(${Math.max(-8, Math.min(8, dx / 14))}deg)`;
        const hit = under(d);
        if (hit !== d.over) {
          if (d.over) delete d.over.z.dataset.hover;
          if (hit) hit.z.dataset.hover = '1';
          d.over = hit;
          hover.aim(hit?.id ?? null);
        }
      });
  };
  const up = () => {
    const d = g.current;
    if (!d) return;
    const hit = d.drag ? under(d) : null;
    endDrag();
    lastTap.current = performance.now(); // the click that follows a pointer tap must not toggle twice
    if (!d.drag) {
      const id = d.card.instance;
      const again = tapped.current.id === id && performance.now() - tapped.current.at < 340;
      tapped.current = { id, at: performance.now() };
      const to = again ? slamTarget(d.card, buckets) : null;
      if (to != null) play(d.card, to);
      else setSel((cur) => (cur === id && !again ? null : id));
    } else if (hit) play(d.card, hit.id);
    else hover.aim(null);
  };

  const sp = v.special;
  const fires = !!sp?.ready && sp.usable;
  const special = (target?: number) => {
    send({ type: 'use_special', target });
    buzz(HAPTIC.special);
    setAiming(false);
  };
  const pull = () => (aiming ? setAiming(false) : sp && sp.targets.length > 1 ? (setSel(null), setAiming(true)) : special(sp?.targets[0]));
  const endTurn = () => {
    if (!deadHand && !sure) return setSure(true);
    setSure(false);
    send({ type: 'end_turn' });
    buzz(HAPTIC.tap);
  };
  // The estimate comes first; what was actually laid out has the last word, before anything is painted.
  const guess = firstFit(buckets, box.w, box.h);
  const crowd = `${guess}|${box.w}x${box.h}|${buckets.map((b) => `${b.id}${b.cleared ? 'x' : b.filled}`)}`;
  const [slack, setSlack] = useState({ crowd, by: 0 });
  const by = slack.crowd === crowd ? slack.by : 0;
  const { size, tight } = FITS[Math.min(FITS.length - 1, guess + by)];
  useLayoutEffect(() => {
    const el = panel.current;
    const kids = el ? ([...el.children] as HTMLElement[]) : [];
    if (!el || !kids.length || guess + by >= FITS.length - 1) return;
    if (kids[kids.length - 1].offsetTop + kids[kids.length - 1].offsetHeight - kids[0].offsetTop > el.clientHeight) setSlack({ crowd, by: by + 1 });
  }, [crowd, by]);
  const sim = isSim(s);
  /** Bridge: the next card fits anything, until it is spent. */
  const firstWild = mech.wild_ready && !mech.downed && !mech.holding && s.phase === 'combat_turn';
  /** This card can go where only the passive lets it. */
  const redOpen = s.phase === 'combat_turn' && s.active_buckets.some((b) => b.kind === 'danger' && !b.cleared);
  const perk = (c: HandCardView) => firstWild || c.wild_targets.length > 0 || (redOpen && v.station === 'thrusters' && c.symbols.includes('thrust'));
  return (
    <div class="combat">
      <div class="hud">
        <Portrait station={v.station} />
        <span class="who">
          <b>{v.name}</b>
          <small>
            {livery(v.station).name} · {sim ? `SIM ${s.sim_step}/4` : `WAVE ${s.wave_index}/${s.total_waves}`}
          </small>
        </span>
        {!sim && <Arc me={mech} pilots={s.pilots} order={s.turn_slot_order} />}
        <span class="vitals">
          <Hearts n={mech.plates} max={s.max_plates} />
          <span class="cells" aria-label={`${mech.holding ? 0 : mech.actions} actions left`}>
            {Array.from({ length: Math.max(mech.actions_max, mech.actions) }, (_, i) => (
              <i key={i} class={!mech.holding && i < mech.actions ? 'on' : ''} />
            ))}
          </span>
        </span>
        <button class="qmark" data-action="legend" aria-label="Icon legend" onClick={() => setLegend(!legend)}>
          ?
        </button>
        <Clock timer={t} phase={s.phase} />
      </div>
      <div class={`targets${buckets.length > 3 ? ` many${Math.min(5, buckets.length)}` : ''}${tight ? ' tight' : ''}${open || scan != null ? '' : ' idle'}`} ref={panel}>
        {buckets.map((b) => (
          <Bucket key={b.id} b={b} size={size} tight={tight} state={aiming ? (sp!.targets.includes(b.id) ? 'ok' : 'no') : !aimed || !live ? '' : aimed.targets.includes(b.id) ? 'ok' : 'no'} twice={!aiming && live && !!aimed && lands2x(v.station, aimed, b)} hit={hit?.bucket === b.id ? hit : null} pilots={s.pilots} me={v.pilot} onTap={() => (aiming ? sp!.targets.includes(b.id) && special(b.id) : selCard && play(selCard, b.id))} />
        ))}
      </div>
      {sp && (
        <div class="strip" style={accent(v.station)}>
          <button class={`special ${!sp.ready ? 'charging' : fires ? 'fire' : 'idle'}`} aria-label={`${sp.name}: ${sp.label}, ${sp.charge} of ${sp.max}`} data-action="special" data-state={!sp.ready ? 'charging' : fires ? 'fire' : 'idle'} disabled={!live || !fires} data-aiming={aiming ? 1 : undefined} onClick={pull}>
            {!sp.ready && (
              <span class="segs">
                {Array.from({ length: sp.max }, (_, i) => (
                  <i key={i} class={i < sp.charge ? 'on' : ''} />
                ))}
              </span>
            )}
            <StationIcon station={v.station} size={32} />
            <span class="spt">
              {aiming ? (
                <b>{sp.name}: TAP A TARGET</b>
              ) : sp.ready && !fires ? (
                <b>{mech.actions > 0 && !mech.holding ? 'READY — NO MATCHING TARGET' : `${sp.name} READY NEXT TURN`}</b>
              ) : (
                <b>
                  {fires ? `FIRE ${sp.name} — ` : `${sp.name} ${sp.charge}/${sp.max}`}
                  {fires && <Label text={sp.label} size={19} />}
                </b>
              )}
              {!sp.ready && (
                <small>
                  <Label text={sp.label} size={13} />
                </small>
              )}
            </span>
          </button>
          <button class={`endturn${deadHand ? ' want' : ''}${sure ? ' sure' : ''}`} data-action="end-turn" disabled={!live} onClick={endTurn}>
            {sure ? 'SURE?' : 'END TURN'}
          </button>
        </div>
      )}
      {firstWild && <p class="wildbar" data-bar="wild">1ST CARD WILD ACTIVE <Sym s="wild" size={18} /></p>}
      <Magazine v={v} live={live} send={send} />
      <div class={`hand${live ? '' : ' locked'}`}>
        {seats.current.map((id, i) => {
          const c = hand.find((x) => x.instance === id);
          if (!c) return <div key={`e${i}`} class="card none" />;
          return (
            <div
              key={c.instance}
              data-card={c.instance}
              class={`${cardClass(c)}${c.targets.length ? '' : ' off'}${sel === c.instance ? ' sel' : ''}${perk(c) ? ' perk' : ''}`}
              onPointerDown={(e) => down(e, c)}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={endDrag}
              onClick={() => performance.now() - lastTap.current > 400 && setSel((cur) => (cur === c.instance ? null : c.instance))}
            >
              <CardFace c={c} />
              {perk(c) && <i class="wildtag">★</i>}
              {live && buckets.some((b) => lands2x(v.station, c, b)) && <i class="x2">×2</i>}
            </div>
          );
        })}
        {open && !live && !mech.downed && (
          <p class="orders" data-bar="orders">
            <b>ORDERS LOCKED</b>
            <span>WAITING FOR SQUAD</span>
          </p>
        )}
        {deadHand && (
          <p class="handbar dead" data-bar="dead">
            NO MATCHING ICONS — CREW NEEDS
            {wanted.map((x) => (
              <Sym key={x} s={x} size={20} />
            ))}
          </p>
        )}
        {scan != null && (
          <p class="handbar scan" data-bar="scan" style={{ '--ms': `${scan}ms` }}>
            <i class="fill" />
            <span>TARGETS ACQUIRED — CALL YOUR SHOTS</span>
          </p>
        )}
      </div>
      {(sim || s.wave_index === 1) && <p class="hint">TAP CARD → TAP TARGET &nbsp;•&nbsp; OR DRAG</p>}
      {wakes > 0 && <i key={wakes} class="bezel" />}
      {s.phase === 'turn_climax' ? (
        <EyesUp order="WATCH THE CLASH" />
      ) : t.teaching ? (
        <EyesUp order="COMMANDER BRIEFING" note={lesson} />
      ) : t.snap ? (
        <EyesUp head={t.locked ? 'ORDERS LOCKED' : t.remaining_ms ? 'ALL CLEAR' : 'TIME UP'} order="EYES UP!" />
      ) : t.holding ? (
        <EyesUp order="KAIJU INBOUND" />
      ) : mech.downed ? (
        <MechDown v={v} send={send} />
      ) : null}
      {legend && (
        <div class="legend" onClick={() => setLegend(false)}>
          {(['strike', 'shield', 'charge', 'thrust', 'wild'] as const).map((x) => (
            <span key={x}>
              <Sym s={x} size={26} />
              {x === 'wild' ? 'ANY ICON' : SYMBOL_NAME[x]}
            </span>
          ))}
          <span>
            <i class="key red" /> BLOCK IT
          </span>
          <span>
            <i class="key gold" /> BREAK IT
          </span>
          <span>
            <i class="lk" dangerouslySetInnerHTML={{ __html: LOCK_SVG }} /> FRONT FIRST
          </span>
        </div>
      )}
    </div>
  );
}

/** Out of the fight until the others fill the reboot. */
const FLARE_MS = 3000;
function MechDown({ v, send }: { v: PilotStateView; send: Send }) {
  const [hot, setHot] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const b = v.shared.active_buckets.find((x) => x.kind === 'reboot' && x.target === v.pilot);
  return (
    <div class="mechdown" data-lock="down">
      <span class="flatline" dangerouslySetInnerHTML={{ __html: BROKEN_HEART }} />
      <h1>MECH DOWN</h1>
      <p>CALL FOR REBOOT!</p>
      <span class="boot" aria-label={`${b?.filled ?? 0} of ${b?.total ?? 2} reboot slots filled`}>
        {Array.from({ length: b?.total ?? 2 }, (_, i) => (
          <i key={i} class={i < (b?.filled ?? 0) ? 'on' : ''} />
        ))}
      </span>
      <button
        class={`flare${hot ? ' hot' : ''}`}
        style={{ '--ms': `${FLARE_MS}ms` }}
        data-action="ping-reboot"
        disabled={hot}
        onClick={() => {
          send({ type: 'ping_reboot' });
          buzz(HAPTIC.flare);
          setHot(true);
          timer.current = window.setTimeout(() => setHot(false), FLARE_MS);
        }}
      >
        <i class="fill" />
        <span>{hot ? 'FLARE LIT' : 'PING FOR REBOOT'}</span>
      </button>
      <small>ANY TWO ICONS FROM YOUR SQUAD BRING YOU BACK</small>
    </div>
  );
}

// ------------------------------------------------------------------ squad cannon

/** The core is gone: everyone still standing holds one button and the whole squad fires. */
function ChestCannon({ v, frame, send, catalog }: ScreenProps) {
  const [holding, setHolding] = useState(false);
  const held = useRef(false);
  const set = (on: boolean) => {
    if (held.current === on) return;
    held.current = on;
    setHolding(on);
    if (on) buzz(HAPTIC.cannonHold);
    send({ type: 'cannon_hold', holding: on });
  };
  useEffect(() => () => set(false), []);
  const hold = frame.cannon;
  const crew = v.shared.pilots.filter((p) => frame.connected[p.id] !== false && !p.downed);
  const locked = crew.filter((p) => hold?.pilots[p.id]).length;
  return (
    <div class="cannon">
      <button
        class={`trigger${holding ? ' hold' : ''}${hold?.firing ? ' firing' : ''}`}
        style={{ '--ms': `${catalog.balance?.timers?.cannon_hold_ms ?? 700}ms` }}
        data-action="cannon-hold"
        onPointerDown={(e) => {
          try {
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          } catch {
            /* synthetic */
          }
          set(true);
        }}
        onPointerUp={() => set(false)}
        onPointerCancel={() => set(false)}
        onContextMenu={(e) => e.preventDefault()}
      >
        <i class="fill" />
        <Icon name="cannon" size={84} />
        <b>{holding ? 'KEEP HOLDING' : 'HOLD TOGETHER'}</b>
        <strong>FIRE SQUAD CANNON!</strong>
        <small>EXECUTE THE KAIJU</small>
      </button>
      <p class="count">
        {locked}/{crew.length} LOCKED
      </p>
      <div class="holders">
        {crew.map((p) => (
          <span key={p.id} class={hold?.pilots[p.id] ? 'on' : ''} style={accent(p.station)}>
            <StationIcon station={p.station} size={18} /> {p.name} {hold?.pilots[p.id] ? '✓' : ''}
          </span>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ between waves

const picks = (frame: Frame) => frame.view.shared.pilots.map((p) => p.chosen);
/** Who has locked in, and the moment everybody has. */
function HangarCrew({ frame, send }: { frame: Frame; send: Send }) {
  return (
    <div class="hangarcrew">
      {frame.crew.go_ms != null ? <p class="ask">CREW READY — DEPLOYING</p> : <Chips frame={frame} on={picks(frame)} />}
      {frame.crew.go_ms == null && <Force frame={frame} send={send} label="FORCE NEXT" />}
    </div>
  );
}

function Draft({ v, frame, send }: ScreenProps) {
  const done = v.draft_picked != null;
  return (
    <div class="pick">
      <header>
        <h1>GRAB A CARD</h1>
        <Clock timer={frame.timer} phase="" />
      </header>
      <Mended v={v} />
      <div class="offers">
        {v.draft_offers.map((c, i) => (
          <button
            key={i}
            data-offer={i}
            class={`${cardClass(c)} offer${v.draft_picked === i ? ' sel' : ''}${done && v.draft_picked !== i ? ' off' : ''}`}
            disabled={done}
            onClick={() => (buzz(HAPTIC.tap), send({ type: 'draft_pick', choice: i }))}
          >
            <span class="kick">{kicker(c)}</span>
            <CardFace c={c} />
            {v.draft_picked === i && <Stamp />}
          </button>
        ))}
      </div>
      <HangarCrew frame={frame} send={send} />
    </div>
  );
}

/** What the bay did to this pilot's own mech. */
function Mended({ v }: { v: PilotStateView }) {
  const p = v.shared.pilots[v.pilot];
  if (p?.mended_from == null) return null;
  const max = v.shared.max_plates;
  return (
    <p class={`mended${p.mended_from === 0 ? ' back' : ''}`} data-bar="mended">
      <Icon name="repair" size={18} />
      <span><Hearty text={p.mended_from === 0 ? `RECOVERED: ${p.plates} / ${max} ${HEART}` : p.plates > p.mended_from ? `REPAIRED: ${p.mended_from} → ${p.plates} ${HEART}` : `FULL HEALTH: ${p.plates} / ${max} ${HEART}`} /></span>
      <Hearts n={p.plates} max={max} />
    </p>
  );
}

const Stamp = () => (
  <span class="stamp">
    LOCKED IN
    <small>WAITING FOR CREW</small>
  </span>
);

function RelicVote({ v, frame, send }: ScreenProps) {
  const s = v.shared;
  return (
    <div class="pick">
      <header>
        <h1>VOTE A RELIC</h1>
        <Clock timer={frame.timer} phase="" />
      </header>
      <Mended v={v} />
      <div class="offers">
        {s.relic_offers.map((r) => {
          const emblem = `relic_${r.id}`;
          return (
            <button key={r.index} data-offer={r.index} class={`relic r-${r.id}${v.relic_vote === r.index ? ' sel' : ''}`} disabled={v.relic_vote != null} onClick={() => (buzz(HAPTIC.tap), send({ type: 'relic_vote', choice: r.index }))}>
              <i class="emblem">
                <Icon name={isIcon(emblem) ? emblem : 'relic'} size={62} />
              </i>
              <span class="rt">
                <small>{r.name}</small>
                <b><Hearty text={r.text.replace('♥', HEART)} /></b>
              </span>
              <span class="voters">
                {r.voters.map((id) => (
                  <i key={id} style={accent(s.pilots[id]?.station)}>
                    <StationIcon station={s.pilots[id]?.station ?? null} size={16} /> {id === v.pilot ? 'YOU' : s.pilots[id]?.name}
                  </i>
                ))}
              </span>
            </button>
          );
        })}
      </div>
      <HangarCrew frame={frame} send={send} />
    </div>
  );
}

/** After every battle: enjoy the TV, and move on when everybody wants to. */
function AfterBattle({ v, frame, send }: ScreenProps) {
  const s = v.shared;
  const [title, sub, ask] =
    s.phase === 'defeat'
      ? ['SQUAD DOWN', `WAVE ${s.wave_index} OF ${s.total_waves}`, 'RETURN TO LOBBY ✓']
      : isSim(s)
        ? ['SIMULATION COMPLETE', 'READY FOR LIVE DEPLOYMENT', 'RETURN TO LOBBY ✓']
        : s.won
          ? ['MISSION COMPLETE!', 'BREACH SEALED', 'RETURN TO LOBBY ✓']
          : [`VICTORY — WAVE ${s.wave_index} CLEARED`, `${s.kaiju?.name ?? 'KAIJU'} NEUTRALIZED`, 'CONTINUE TO HANGAR ✓'];
  return (
    <div class={`center after${s.phase === 'defeat' ? '' : ' win'}`}>
      <h1>{title}</h1>
      <p class="sub">{sub}</p>
      <Agree frame={frame} send={send} ask={ask} name="continue" />
      <Chips frame={frame} />
      <Force frame={frame} send={send} label="FORCE NEXT" />
    </div>
  );
}

installPrism();
render(<App />, document.getElementById('app')!);
