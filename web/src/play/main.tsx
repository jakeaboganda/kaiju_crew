import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Conn, hasSeat } from '../shared/net';
import { fetchCatalog } from '../shared/protocol';
import type { AppearancePatch, CardDef, CardView, Catalog, ClientMsg, HandCardView, PilotStateView, TimerView, TvStateView, UpdateFrame } from '../shared/protocol';
import { CardFace, Glyph, cardClass, fxLine } from './card';
import { HAPTIC, buzz, haptics } from './haptics';
import { Icon, STATION_COLOR, StationIcon } from './icons';
import type { IconName } from './icons';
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
// `target_hover` tells the TV which Kaiju part this pilot is aiming at. It is ephemeral chatter:
// sent only when the aim changes, at most once per HOVER_MS, and kept out of the `window.__sent`
// log that the capture harness (scripts/lib/capture.mjs) uses to check which command a gesture
// produced, so a ping can never be mistaken for the gesture's `play_card`.
const HOVER_MS = 100;
const hover = (() => {
  let want: number | null = null;
  let sent: number | null = null;
  let last = -1e9;
  let timer = 0;
  let off = false;
  const flush = () => {
    timer = 0;
    if (off || want === sent || !conn) return;
    const msg: ClientMsg = { type: 'target_hover', part_id: want };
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
    aim(part: number | null) {
      want = part;
      if (off || want === sent || timer) return;
      const wait = last + HOVER_MS - performance.now();
      if (wait <= 0) flush();
      else timer = window.setTimeout(flush, wait);
    },
    /** A fresh socket knows nothing about the old aim. */
    reset() {
      sent = null;
      if (want != null) this.aim(want);
    },
    /** The server predates `target_hover`: stop pinging for this session. */
    disable() {
      off = true;
    },
  };
})();

const hasOp = (effects: any, op: string): boolean =>
  Array.isArray(effects) ? effects.some((e) => hasOp(e, op)) : !!effects && typeof effects === 'object' && (effects.type === op || Object.values(effects).some((v) => typeof v === 'object' && hasOp(v, op)));

// ------------------------------------------------------------------ app

function App() {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [joined, setJoined] = useState(() => hasSeat(room));
  const [name, setName] = useState(() => localStorage.getItem('kaiju-name') ?? '');
  const [online, setOnline] = useState(false);
  const [kicked, setKicked] = useState(false);
  const [toast, setToast] = useState('');
  const toastTimer = useRef(0);
  const cat = useRef<Catalog | null>(null);

  const say = (m: string) => {
    setToast(m);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 2600);
  };

  useEffect(() => {
    fetchCatalog().then(
      (c) => {
        cat.current = c;
        setCatalog(c);
      },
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
        haptics(f, cat.current);
        latest = f;
        setFrame(f);
      },
      onStatus: (up) => {
        if (up) hover.reset();
        setOnline(up);
      },
      onError: (m) => {
        if (m.includes('target_hover')) return hover.disable(); // older server: pings are optional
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
    const props = { v, frame, send, catalog, say };
    if (p === 'lobby') (screen = 'lobby'), (body = <Lobby {...props} />);
    else if (p === 'combat_turn' || p === 'turn_climax') (screen = 'combat'), (body = <Combat {...props} />);
    else if (p === 'card_draft') (screen = 'draft'), (body = <Draft {...props} />);
    else if (p === 'relic_vote') (screen = 'relic'), (body = <RelicVote {...props} />);
    else if (p === 'hangar') (screen = 'hangar'), (body = <Hangar {...props} />);
    else (screen = 'end'), (body = <Center title={p === 'victory' ? 'VICTORY' : 'DEFEAT'} sub={`${v.shared.total_turns} turns · hull ${Math.max(0, v.shared.hull)}/${v.shared.max_hull}`} link win={p === 'victory'} />);
  }
  return (
    <div class={`root${frame?.view.jammed && screen === 'combat' ? ' jammed' : ''}`} data-screen={screen}>
      {joined && frame && !online && !kicked && <div class="banner">CONNECTION LOST — RELINKING…</div>}
      {body}
      {toast && <div class="toast">{toast}</div>}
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
}

const stationName = (c: Catalog, id: string | null) => c.stations.stations.find((s) => s.id === id)?.name ?? '—';
const accent = (station: string | null | undefined) => ({ '--acc': (station && STATION_COLOR[station]) || '#9fb0c8' });
const defOf = (c: Catalog, card: CardView): CardDef | undefined => c.cards.cards[card.card];

// ------------------------------------------------------------------ lobby

const FORGE_TABS: [string, IconName][] = [
  ['Chassis', 'hull'],
  ['Head/Back', 'mark'],
  ['Colors/Glow', 'cleanse'],
  ['My Weapon', 'blade_arm'],
  ['Presets', 'copy'],
];

function Lobby({ v, send, catalog, say }: ScreenProps) {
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
  const ready = s.pilots.length >= 2 && s.pilots.every((p) => p.station);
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
          return (
            <button key={st.id} data-station={st.id} style={accent(st.id)} class={`station${mine ? ' on' : ''}${taken ? ' taken' : ''}`} disabled={taken} onClick={() => send({ type: 'claim_station', station: st.id })}>
              <i class="sico">
                <StationIcon station={st.id} size={26} />
              </i>
              <span class="stx">
                <b>{st.name}</b>
                <small>{taken ? s.pilots[st.claimed_by!]?.name : mine ? 'YOU' : st.role}</small>
              </span>
            </button>
          );
        })}
      </div>
      <h2>FORGE · {a.name}</h2>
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
            <h3>DORSAL MOUNT</h3>
            {cos.dorsal_mounts.map((c) => (
              <Opt key={c.id} on={a.dorsal_mount === c.id} label={c.name} onPick={() => patch({ dorsal_mount: c.id })} />
            ))}
          </>
        )}
        {tab === 2 && (
          <>
            <h3>PRIMARY HULL</h3>
            {cos.hull_tints.map((c) => (
              <Opt key={c.id} hex={c.hex} on={a.color_palette.primary_tint === c.id} label={c.name} onPick={() => patch({ primary_tint: c.id })} />
            ))}
            <h3>SECONDARY PLATE</h3>
            {cos.hull_tints.map((c) => (
              <Opt key={c.id} hex={c.hex} on={a.color_palette.secondary_tint === c.id} label={c.name} onPick={() => patch({ secondary_tint: c.id })} />
            ))}
            <h3>EMISSIVE GLOW</h3>
            {cos.glows.map((c) => (
              <Opt key={c.id} hex={c.hex} on={a.color_palette.glow === c.id} label={c.name} onPick={() => patch({ glow: c.id })} />
            ))}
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
            <h3>FIGHTER NAME</h3>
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
      <button class="big go sticky" data-action="launch" disabled={!ready} onClick={() => send({ type: 'start_run' })}>
        {ready ? 'LAUNCH' : s.pilots.length < 2 ? 'NEED 2+ PILOTS' : 'EVERY PILOT NEEDS A STATION'}
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ combat

function Clock({ timer, phase }: { timer: TimerView; phase: string }) {
  const end = useRef(0);
  const [, tick] = useState(0);
  useEffect(() => {
    end.current = performance.now() + (timer.remaining_ms ?? 0);
  }, [timer]);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 100);
    return () => clearInterval(id);
  }, []);
  if (phase === 'turn_climax') return <b class="clock clash">CLASH</b>;
  const ms = timer.paused ? (timer.remaining_ms ?? 0) : Math.max(0, end.current - performance.now());
  return <b class={`clock${ms < 5000 ? ' low' : ''}`}>{timer.remaining_ms == null ? '--' : (ms / 1000).toFixed(1)}</b>;
}

function Hud({ s, frame }: { s: TvStateView; frame: Frame }) {
  const pct = (a: number, b: number) => `${Math.max(0, Math.min(100, b > 0 ? (a / b) * 100 : 0))}%`;
  return (
    <div class="hud">
      <div class="bars">
        <div class="bar hull">
          <i style={{ width: pct(s.hull, s.max_hull) }} />
          <span>
            <Icon name="hull" size={13} />
            HULL {s.hull}/{s.max_hull}
          </span>
        </div>
        <div class={`bar shield${s.perfect_block_ready ? ' gold' : ''}`}>
          <i style={{ width: s.incoming_total > 0 ? pct(s.shield, s.incoming_total) : s.shield > 0 ? '100%' : '0%' }} />
          <span>
            <Icon name="shield" size={13} />
            SHIELD {s.shield} / IN {s.incoming_total}
          </span>
        </div>
        <div class={`bar heat${s.in_redline ? ' red' : ''}`}>
          <i style={{ width: pct(s.heat, s.redline_threshold) }} />
          <span>
            <Icon name={s.in_redline ? 'redline' : 'heat'} size={13} />
            HEAT {s.heat}/{s.redline_threshold}
            {s.in_redline ? ' REDLINE' : ''}
          </span>
        </div>
        <div class={`bar sync${s.sync_ready ? ' gold' : ''}`}>
          <i style={{ width: `${s.sync}%` }} />
          <span>
            <Icon name="sync" size={13} />
            SYNC {s.sync}%
          </span>
        </div>
      </div>
      <Clock timer={frame.timer} phase={s.phase} />
    </div>
  );
}

interface Pending {
  card: HandCardView;
  part: number | null;
  pilot: number | null;
  step: 'ally' | 'card';
}

function Combat({ v, frame, send, catalog }: ScreenProps) {
  const s = v.shared;
  const me = v.pilot;
  const [sel, setSel] = useState<number | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [syncHidden, setSyncHidden] = useState(false);
  const live = s.phase === 'combat_turn';
  useEffect(() => {
    if (!s.sync_ready) setSyncHidden(false);
  }, [s.sync_ready]);
  const selCard = v.hand.find((c) => c.instance === sel && c.playable) ?? null;
  const needsExtra = (c: CardView) => hasOp(catalog.cards.cards[c.card]?.effects, 'flick_hand_card');
  const others = s.pilots.filter((p) => p.id !== me);

  const fire = (card: HandCardView, part: number | null, pilot: number | null, extra: number | null) => {
    send({ type: 'play_card', card_instance_id: card.instance, target_part_id: part, target_pilot_id: pilot, extra_card_instance_id: extra });
    buzz(HAPTIC.tap);
    setSel(null);
    setPending(null);
  };
  /** Continue a play once its primary target is known; opens a picker when a second choice is needed. */
  const begin = (card: HandCardView, part: number | null, pilot: number | null) => {
    if (card.target === 'part_and_ally' && pilot == null) {
      if (others.length > 1) return setPending({ card, part, pilot: null, step: 'ally' });
      pilot = others[0]?.id ?? null;
    }
    if (needsExtra(card) && v.hand.some((c) => c.instance !== card.instance)) return setPending({ card, part, pilot, step: 'card' });
    fire(card, part, pilot, null);
  };
  const partOk = (c: CardView | null, broken: boolean) => !!c && live && !broken && (c.target === 'part' || c.target === 'part_and_ally');
  const pilotOk = (c: CardView | null, id: number) => !!c && live && (c.target === 'any_pilot' || (c.target === 'ally' && id !== me));

  // ---- live target ping: which Kaiju part this pilot is aiming at (see `hover`) ----
  // Dragging pings the pill under the card. A tap-selected card has no pill under it, so it pings
  // the part the pilot aimed at last if that is still a legal target, else the first legal one.
  const lastAim = useRef<number | null>(null);
  const k = s.kaiju;
  let aim: number | null = null;
  if (live && pending) aim = pending.part;
  else if (k && partOk(selCard, false)) {
    const legal = [...k.parts.filter((p) => !p.broken).map((p) => p.index), s.core_target_id];
    aim = lastAim.current != null && legal.includes(lastAim.current) ? lastAim.current : legal[0];
  }
  const aimRef = useRef<number | null>(null);
  aimRef.current = aim;
  useEffect(() => {
    if (!g.current?.drag) hover.aim(aim);
  }, [aim]);
  useEffect(() => () => hover.aim(null), []);

  // ---- drag / flick: transforms only, written from rAF; drop zones are measured once at drag start ----
  const g = useRef<any>(null);
  const zones = () => Array.from(document.querySelectorAll<HTMLElement>('[data-drop]'));
  const endDrag = () => {
    const d = g.current;
    g.current = null;
    if (!d) return;
    cancelAnimationFrame(d.raf);
    zones().forEach((z) => (delete z.dataset.ok, delete z.dataset.hover));
    delete d.el.dataset.drag;
    d.el.style.transform = '';
    if (d.drag) hover.aim(aimRef.current);
  };
  const down = (e: PointerEvent, card: HandCardView) => {
    endDrag();
    const el = e.currentTarget as HTMLElement;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic events have no active pointer */
    }
    g.current = { card, el, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, x: e.clientX, y: e.clientY, drag: false, rects: [], hover: null, raf: 0 };
  };
  const move = (e: PointerEvent) => {
    const d = g.current;
    if (!d) return;
    d.x = e.clientX;
    d.y = e.clientY;
    d.dx = d.x - d.x0;
    d.dy = d.y - d.y0;
    if (!d.drag) {
      if (Math.hypot(d.dx, d.dy) < 10 || !d.card.playable || !live) return;
      d.drag = true;
      d.el.dataset.drag = '1';
      hover.aim(null);
      for (const z of zones()) {
        const id = Number(z.dataset.drop);
        const ok = z.dataset.kind === 'part' ? partOk(d.card, z.dataset.broken === '1') : pilotOk(d.card, id);
        if (ok) {
          z.dataset.ok = '1';
          d.rects.push({ z, r: z.getBoundingClientRect(), id, kind: z.dataset.kind });
        }
      }
    }
    if (!d.raf)
      d.raf = requestAnimationFrame(() => {
        d.raf = 0;
        if (g.current !== d) return;
        d.el.style.transform = `translate3d(${d.dx}px,${d.dy}px,0) scale(1.06) rotate(${Math.max(-8, Math.min(8, d.dx / 14))}deg)`;
        const hit = d.rects.find((t: any) => d.x >= t.r.left - 6 && d.x <= t.r.right + 6 && d.y >= t.r.top - 6 && d.y <= t.r.bottom + 10) ?? null;
        if (hit !== d.hover) {
          if (d.hover) delete d.hover.z.dataset.hover;
          if (hit) hit.z.dataset.hover = '1';
          d.hover = hit;
          const part: number | null = hit && hit.kind === 'part' ? hit.id : null;
          if (part != null) lastAim.current = part;
          hover.aim(part);
        }
      });
  };
  const lastTap = useRef(0);
  const up = () => {
    const d = g.current;
    if (!d) return;
    const { card, drag, dy, x, y, rects } = d;
    const hit = rects.find((t: any) => x >= t.r.left - 6 && x <= t.r.right + 6 && y >= t.r.top - 6 && y <= t.r.bottom + 10) ?? null;
    endDrag();
    lastTap.current = performance.now(); // the click that follows a mouse drag must not toggle the selection
    if (!drag) {
      setSel((cur) => (cur === card.instance ? null : card.instance));
    } else if (hit) begin(card, hit.kind === 'part' ? hit.id : null, hit.kind === 'pilot' ? hit.id : null);
    else if (card.target === 'none' && dy < -80) begin(card, null, null);
  };
  useEffect(() => endDrag, []);

  const holdouts = s.pilots.filter((p) => !p.sync_switch).map((p) => p.name);
  const selDef = selCard ? defOf(catalog, selCard) : undefined;
  return (
    <div class="combat">
      <Hud s={s} frame={frame} />
      {k && (
        <div class="targets">
          <div class="kname">
            <b>{k.name}</b>
            <span>
              WAVE {k.wave + 1} · TURN {s.wave_turn}
              {k.phase2 ? ' · PHASE 2' : ''}
            </span>
          </div>
          <div class="parts">
            {k.parts.map((p) => {
              const ok = partOk(selCard, p.broken);
              const it = p.intent;
              return (
                <button key={p.index} data-part={p.index} data-drop={p.index} data-kind="part" data-broken={p.broken ? '1' : '0'} class={`part${p.broken ? ' broken' : ''}${ok ? ' ok' : ''}${p.toppled ? ' toppled' : ''}`} onClick={() => ok && begin(selCard!, p.index, null)}>
                  <b>{p.name}</b>
                  <span class="hp">
                    <i style={{ width: `${(p.hp / p.max_hp) * 100}%` }} />
                    <em>{p.broken ? 'BROKEN' : `${p.hp}/${p.max_hp}`}</em>
                  </span>
                  <span class="flags">
                    {!p.broken &&
                      it &&
                      (it.charge ? (
                        <u class="chg">
                          <Icon name="charge" size={10} />
                          CHARGE
                        </u>
                      ) : (
                        <u class="atk">
                          <Icon name="attack" size={10} />
                          {it.damage}
                        </u>
                      ))}
                    {!p.broken && it?.pierce && (
                      <u class="atk">
                        <Icon name="pierce" size={10} />
                        PIERCE
                      </u>
                    )}
                    {!p.broken && it && it.jam_targets.length > 0 && !it.jam_cancelled && (
                      <u class={it.jam_targets.includes(me) ? 'atk' : 'chg'}>
                        <Icon name="jam" size={10} />
                        JAM{it.jam_targets.includes(me) ? ' YOU' : ''}
                      </u>
                    )}
                    {p.lock_on > 0 && (
                      <u class="lock">
                        <Icon name="lock_on" size={10} />
                        LOCK {p.lock_on}
                      </u>
                    )}
                    {p.stagger > 0 && (
                      <u class="stg">
                        <Icon name="stagger" size={10} />
                        STAGGER {p.stagger}
                      </u>
                    )}
                    {p.toppled && (
                      <u class="stg">
                        <Icon name="topple" size={10} />
                        TOPPLED
                      </u>
                    )}
                    {p.marked && (
                      <u class="lock">
                        <Icon name="mark" size={10} />
                        MARKED
                      </u>
                    )}
                    {p.salvage && !p.broken && (
                      <u class="slv">
                        <Icon name="salvage" size={10} />
                        SALVAGE
                      </u>
                    )}
                  </span>
                </button>
              );
            })}
            <button data-part={s.core_target_id} data-drop={s.core_target_id} data-kind="part" data-broken="0" class={`part core${partOk(selCard, false) ? ' ok' : ''}`} onClick={() => partOk(selCard, false) && begin(selCard!, s.core_target_id, null)}>
              <b>
                <Icon name="damage_core" size={12} /> CORE
              </b>
              <span class="hp">
                <i style={{ width: `${(k.core_hp / k.core_max) * 100}%` }} />
                <em>
                  {k.core_hp}/{k.core_max}
                </em>
              </span>
            </button>
          </div>
        </div>
      )}
      <div class="crew">
        {s.pilots.map((p) => {
          const ok = pilotOk(selCard, p.id);
          return (
            <button key={p.id} data-pilot={p.id} data-drop={p.id} data-kind="pilot" style={accent(p.station)} class={`pilot${p.id === me ? ' me' : ''}${ok ? ' ok' : ''}${p.ready ? ' rdy' : ''}`} onClick={() => ok && begin(selCard!, null, p.id)}>
              <i class="pico">
                <StationIcon station={p.station} size={18} />
              </i>
              <span class="ptx">
                <b>{p.id === me ? 'YOU' : p.name}</b>
                <small>{stationName(catalog, p.station)}</small>
                <span>
                  <Icon name="energy" size={11} />
                  {p.energy}
                  <Icon name="cards" size={11} />
                  {p.hand_count}
                  {p.ready && <Icon name="ready" size={11} />}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      <div class="deck">
        <span class="pips">
          {Array.from({ length: Math.max(v.energy, 0) }, (_, i) => (
            <i key={i} />
          ))}
          <b>{v.energy}</b>
        </span>
        <span class="dim">
          DRAW {v.draw_count} · DISC {v.discard_count} · EXH {v.exhaust_count}
        </span>
        {s.sync_ready && v.sync_switch && <span class="armed">ARMED · waiting: {holdouts.join(', ') || '—'}</span>}
      </div>
      <div class="hint">
        {selCard ? (
          <div class="brief" style={accent(selDef?.station)}>
            <b>
              {selCard.name}
              {selCard.tag && <em class={`tag tg-${selCard.tag.toLowerCase()}`}>{selCard.tag}</em>}
            </b>
            <span>{selDef?.text}</span>
            {selCard.target === 'none' ? (
              <button class="opt on" data-action="play-selected" onClick={() => begin(selCard, null, null)}>
                PLAY {selCard.name} ▲
              </button>
            ) : (
              <i>Tap a glowing target for {selCard.name}</i>
            )}
          </div>
        ) : live ? (
          <span class="dim">Flick a card up · drag onto a target</span>
        ) : (
          <span class="dim">Kaiju strikes…</span>
        )}
      </div>
      <div class={`hand${v.hand.length * 70 > window.innerWidth - 22 ? ' tight' : ''}`} style={{ '--n': v.hand.length }}>
        {v.hand.map((c) => {
          const def = defOf(catalog, c);
          return (
            <div
              key={c.instance}
              data-card={c.instance}
              class={`${cardClass(c, def, c.flicked)}${c.playable ? '' : ' off'}${sel === c.instance ? ' sel' : ''}`}
              onPointerDown={(e) => down(e, c)}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={endDrag}
              onClick={() => {
                // Synthetic clicks (no pointer events) still select the card.
                if (performance.now() - lastTap.current > 400) setSel((cur) => (cur === c.instance ? null : c.instance));
              }}
            >
              <CardFace c={c} def={def} flicked={c.flicked} upgraded={c.upgraded} />
            </div>
          );
        })}
      </div>
      <button class={`big ready${v.ready ? ' on' : ''}`} data-action="ready" disabled={!live || v.ready} onClick={() => send({ type: 'end_turn_ready' })}>
        {v.ready ? 'READY ✓' : 'END TURN — READY'}
      </button>
      {pending && (
        <div class="sheet" onClick={() => setPending(null)}>
          <div onClick={(e) => e.stopPropagation()}>
            <h2>{pending.step === 'ally' ? 'SEND TO' : 'FLICK WHICH CARD?'}</h2>
            {pending.step === 'ally'
              ? others.map((p) => (
                  <button key={p.id} class="opt ico" style={accent(p.station)} data-pick-pilot={p.id} onClick={() => begin(pending.card, pending.part, p.id)}>
                    <i class="oico">
                      <StationIcon station={p.station} size={20} />
                    </i>
                    <b>{p.name}</b>
                    <small>{stationName(catalog, p.station)}</small>
                  </button>
                ))
              : v.hand
                  .filter((c) => c.instance !== pending.card.instance)
                  .map((c) => (
                    <button key={c.instance} class="opt ico" style={accent(defOf(catalog, c)?.station)} data-pick-card={c.instance} onClick={() => fire(pending.card, pending.part, pending.pilot, c.instance)}>
                      <i class="oico">
                        <Icon name="flick" size={20} />
                      </i>
                      <b>
                        ({c.cost}) {c.name}
                      </b>
                      <small>{fxLine(defOf(catalog, c))}</small>
                    </button>
                  ))}
            <button class="link" onClick={() => setPending(null)}>
              CANCEL
            </button>
          </div>
        </div>
      )}
      {s.sync_ready && !v.sync_switch && !syncHidden && <SyncSwitch onFire={() => send({ type: 'trigger_sync' })} onHide={() => setSyncHidden(true)} holdouts={holdouts} />}
      {s.sync_ready && !v.sync_switch && syncHidden && (
        <button class="syncchip" onClick={() => setSyncHidden(false)}>
          <Icon name="sync" size={14} />
          SYNC READY
        </button>
      )}
    </div>
  );
}

function SyncSwitch({ onFire, onHide, holdouts }: { onFire: () => void; onHide: () => void; holdouts: string[] }) {
  const [holding, setHolding] = useState(false);
  const t = useRef(0);
  const stop = () => {
    clearTimeout(t.current);
    setHolding(false);
  };
  const start = () => {
    setHolding(true);
    buzz(HAPTIC.syncHold);
    t.current = window.setTimeout(() => {
      buzz(HAPTIC.syncArm);
      onFire();
    }, 600);
  };
  useEffect(() => stop, []);
  return (
    <div class="syncwrap">
      <i class="rays" />
      <p>SYNC 100%</p>
      <button class={`syncbtn${holding ? ' hold' : ''}`} data-action="sync-fire" onPointerDown={start} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop} onContextMenu={(e) => e.preventDefault()}>
        <svg viewBox="0 0 100 100">
          <circle cx="50" cy="50" r="46" />
        </svg>
        <Icon name="sync" size={46} />
        <b>
          HOLD TO FIRE
          <br />
          SYNC BEAM
        </b>
      </button>
      <small>Waiting on: {holdouts.join(', ')}</small>
      <button class="link" onClick={onHide}>
        NOT YET — BACK TO CARDS
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ between waves

function Waiting({ s }: { s: TvStateView }) {
  const w = s.pilots.filter((p) => !p.chosen).map((p) => p.name);
  return <p class="dim wait">{w.length ? `Still choosing: ${w.join(', ')}` : 'Everyone has chosen…'}</p>;
}

function Offer({ c, def, on, onPick, attrs }: { c: CardView; def?: CardDef; on?: boolean; onPick?: () => void; attrs?: Record<string, any> }) {
  return (
    <div {...attrs} class={`${cardClass(c, def)} offer${on ? ' sel' : ''}`} onClick={onPick}>
      <CardFace c={c} def={def} />
    </div>
  );
}

function Draft({ v, frame, send, catalog }: ScreenProps) {
  return (
    <div class="pick scroll">
      <h1>DRAFT AN UPGRADE</h1>
      <Clock timer={frame.timer} phase="" />
      <div class="offers">
        {v.draft_offers.map((c, i) => (
          <div key={i} class="offerwrap">
            <Offer c={c} def={defOf(catalog, c)} on={v.draft_picked === i} attrs={{ 'data-offer': i }} onPick={() => v.draft_picked == null && send({ type: 'draft_pick', choice: i })} />
            <small>{catalog.cards.cards[c.card]?.text}</small>
          </div>
        ))}
      </div>
      {v.draft_picked != null && <p class="ok">LOCKED IN</p>}
      <Waiting s={v.shared} />
    </div>
  );
}

function RelicVote({ v, frame, send }: ScreenProps) {
  return (
    <div class="pick scroll">
      <h1>SALVAGE RELIC VOTE</h1>
      <Clock timer={frame.timer} phase="" />
      {v.shared.relic_offers.map((r) => (
        <button key={r.index} data-offer={r.index} class={`opt ico relic${v.relic_vote === r.index ? ' on' : ''}`} onClick={() => send({ type: 'relic_vote', choice: r.index })}>
          <i class="oico">
            <Icon name="relic" size={24} />
          </i>
          <b>
            {r.name}{' '}
            {r.votes > 0 && (
              <em>
                {Array.from({ length: r.votes }, (_, i) => (
                  <Icon key={i} name="ready" size={13} />
                ))}
              </em>
            )}
          </b>
          <small>{r.text}</small>
        </button>
      ))}
      <Waiting s={v.shared} />
    </div>
  );
}

const HANGAR_TABS: [string, IconName][] = [
  ['Repair', 'repair'],
  ['Upgrade', 'upgrade'],
  ['Bonus card', 'draw'],
];

function Hangar({ v, frame, send, catalog }: ScreenProps) {
  const h = v.hangar;
  const [tab, setTab] = useState(0);
  if (!h) return <Center title="FIELD HANGAR" sub="…" />;
  const ch = h.choice;
  const cos = catalog.cosmetics;
  return (
    <div class="pick scroll">
      <h1>FIELD HANGAR</h1>
      <Clock timer={frame.timer} phase="" />
      <p class="dim">Secret pit-stop choice — pick one.</p>
      <div class="tabs">
        {HANGAR_TABS.map(([t, ico], i) => (
          <button key={t} class={tab === i ? 'on' : ''} onClick={() => setTab(i)}>
            <Icon name={ico} size={16} />
            <span>{t}</span>
          </button>
        ))}
      </div>
      {tab === 0 && (
        <button class={`opt ico${ch?.type === 'repair_hull' ? ' on' : ''}`} data-hangar="repair" onClick={() => send({ type: 'hangar_choice', choice: { type: 'repair_hull' } })}>
          <i class="oico">
            <Icon name="repair" size={24} />
          </i>
          <b>REPAIR HULL +{h.repair_amount}</b>
          <small>
            Shared hull {v.shared.hull}/{v.shared.max_hull}
          </small>
        </button>
      )}
      {tab === 1 &&
        h.deck
          .filter((d) => d.can_upgrade_damage || d.can_upgrade_shield)
          .map((d) => {
            const on = ch?.type === 'upgrade_card' && ch.deck_index === d.deck_index;
            return (
              <div key={d.deck_index} class={`upg${on ? ' on' : ''}`} style={accent(defOf(catalog, d)?.station)}>
                <b>
                  ({d.cost}) {d.name}
                  {d.upgraded ? ' ★' : ''}
                </b>
                {d.can_upgrade_damage && (
                  <button onClick={() => send({ type: 'hangar_choice', choice: { type: 'upgrade_card', deck_index: d.deck_index, mode: 'damage' } })}>
                    <Glyph kind="damage" size={16} /> +{catalog.balance?.hangar?.upgrade_damage ?? 2}
                  </button>
                )}
                {d.can_upgrade_shield && (
                  <button onClick={() => send({ type: 'hangar_choice', choice: { type: 'upgrade_card', deck_index: d.deck_index, mode: 'shield' } })}>
                    <Glyph kind="shield" size={16} /> +{catalog.balance?.hangar?.upgrade_shield ?? 2}
                  </button>
                )}
              </div>
            );
          })}
      {tab === 2 && (
        <div class="offers">
          {h.offers.map((c, i) => (
            <div key={i} class="offerwrap">
              <Offer c={c} def={defOf(catalog, c)} on={ch?.type === 'draft_bonus_card' && ch.choice === i} onPick={() => send({ type: 'hangar_choice', choice: { type: 'draft_bonus_card', choice: i } })} />
              <small>{catalog.cards.cards[c.card]?.text}</small>
            </div>
          ))}
        </div>
      )}
      {!h.evolved && h.available_evolutions.length > 0 && (
        <>
          <h2>VISUAL EVOLUTION (FREE)</h2>
          {h.available_evolutions.map((id) => {
            const e = cos.evolution_tiers.find((t) => t.id === id);
            return (
              <button key={id} class="opt ico" data-evolution={id} onClick={() => send({ type: 'apply_evolution', tier_id: id })}>
                <i class="oico">
                  <Icon name="upgrade" size={22} />
                </i>
                <b>{e?.name ?? id}</b>
                <small>{e?.blurb}</small>
              </button>
            );
          })}
        </>
      )}
      {h.attachable_trophies.length > 0 && (
        <>
          <h2>BOLT ON A TROPHY</h2>
          {h.attachable_trophies.map((id) => (
            <button key={id} class="opt ico" data-trophy={id} onClick={() => send({ type: 'attach_trophy', graft_id: id })}>
              <i class="oico">
                <Icon name="salvage" size={22} />
              </i>
              <b>{cos.trophy_grafts.find((t) => t.id === id)?.name ?? id}</b>
            </button>
          ))}
        </>
      )}
      <button class={`big ready sticky${v.ready ? ' on' : ''}`} data-action="ready" disabled={v.ready} onClick={() => send({ type: 'end_turn_ready' })}>
        {v.ready ? 'READY ✓' : ch ? 'READY — BACK TO THE FIGHT' : `READY (DEFAULT: REPAIR +${h.repair_amount})`}
      </button>
      <p class="dim wait">Waiting on: {v.shared.pilots.filter((p) => !p.ready).map((p) => p.name).join(', ') || '—'}</p>
    </div>
  );
}

render(<App />, document.getElementById('app')!);
