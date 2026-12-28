import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Conn, hasSeat } from '../shared/net';
import { fetchCatalog } from '../shared/protocol';
import type { AppearancePatch, BucketView, Catalog, ClientMsg, Fill, HandCardView, PilotStateView, TimerView, TvStateView, UpdateFrame } from '../shared/protocol';
import { LOCK_SVG, SYMBOL_COLOR, SYMBOL_NAME, installPrism } from '../shared/symbols';
import { CardFace, cardClass } from './card';
import { HAPTIC, buzz, haptics } from './haptics';
import { Icon, STATION_COLOR, StationIcon, Sym } from './icons';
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
    const spilled = (e.fills as Fill[]).filter((x) => x.spilled);
    if (!spilled.length) continue;
    const to = f.view.shared.active_buckets.find((b) => b.id === spilled[0].bucket);
    if (to) say(`${SYMBOL_NAME[spilled[0].symbol]} spilled to ${to.name.toUpperCase()}!`);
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
  const [toast, setToast] = useState('');
  const toastTimer = useRef(0);

  const say = (m: string) => {
    setToast(m);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 2600);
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
        if (f.events.length) announceSpill(f, say);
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
    const props = { v, frame, send, catalog, say };
    if (p === 'lobby') (screen = 'lobby'), (body = <Lobby {...props} />);
    else if (p === 'briefing') (screen = 'briefing'), (body = <Briefing {...props} />);
    else if (p === 'combat_turn' || p === 'turn_climax') (screen = 'combat'), (body = <Combat {...props} />);
    else if (p === 'card_draft') (screen = 'draft'), (body = <Draft {...props} />);
    else if (p === 'relic_vote') (screen = 'relic'), (body = <RelicVote {...props} />);
    else (screen = 'end'), (body = <End {...props} />);
  }
  return (
    <div class="root" data-screen={screen}>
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
      <button class={`opt toggle${s.briefing_enabled ? ' on' : ''}`} data-action="briefing" onClick={() => send({ type: 'set_briefing', enabled: !s.briefing_enabled })}>
        <b>BRIEFING: {s.briefing_enabled ? 'ON' : 'OFF'}</b>
        <small>12-second how-to on the TV</small>
      </button>
      <button class="big go sticky" data-action="launch" disabled={!ready} onClick={() => send({ type: 'start_run' })}>
        {ready ? 'LAUNCH' : s.pilots.length < 2 ? 'NEED 2+ PILOTS' : 'EVERY PILOT NEEDS A STATION'}
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ briefing

function Briefing({ v, frame, send }: ScreenProps) {
  const host = frame.connected.indexOf(true) === v.pilot;
  return (
    <div class="center eyes">
      <h1>EYES UP!</h1>
      <p class="iconrow">
        {(['strike', 'shield', 'charge', 'thrust'] as const).map((s) => (
          <Sym key={s} s={s} size={46} />
        ))}
      </p>
      {host && (
        <button class="big" data-action="skip-briefing" onClick={() => send({ type: 'skip_briefing' })}>
          SKIP
        </button>
      )}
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
  if (phase === 'turn_climax') return <b class="clock clash">CLASH</b>;
  if (timer.snap) return <b class="clock clash">CLEAR!</b>;
  const ms = timer.paused || timer.holding || timer.teaching ? (timer.remaining_ms ?? 0) : Math.max(0, end.current - performance.now());
  return <b class={`clock${ms < 5000 ? ' low' : ''}`}>{timer.remaining_ms == null ? '--' : (ms / 1000).toFixed(1)}</b>;
}

const BUCKET_LABEL = { danger: 'STOP OR -1 PLATE', part: 'BREAK PART', core: 'KILL THE CORE' } as const;

function Bucket({ b, size, state, onTap }: { b: BucketView; size: number; state: '' | 'ok' | 'no'; onTap: () => void }) {
  return (
    <button data-bucket={b.id} data-kind={b.kind} class={`bucket k-${b.kind}${b.cleared ? ' cleared' : ''}${state && ` ${state}`}`} onClick={onTap}>
      <span class="bh">
        <b>{b.name}</b>
        <em>{b.cleared ? (b.kind === 'danger' ? 'BLOCKED!' : 'DONE!') : BUCKET_LABEL[b.kind]}</em>
      </span>
      <span class="stages">
        {b.stages.map((st, i) => (
          <>
            {i > 0 && (
              <span key={`l${i}`} class={`gate${st.locked ? '' : ' open'}`}>
                <i dangerouslySetInnerHTML={{ __html: LOCK_SVG }} />→
              </span>
            )}
            <span key={i} class={`stage${st.locked ? ' locked' : ''}`}>
              {st.slots.map((sl, j) => (
                <i key={j} class={`slot${sl.filled_by ? ' full' : ''}`} style={{ '--c': SYMBOL_COLOR[sl.symbol], width: `${size}px`, height: `${size}px` }}>
                  <Sym s={sl.symbol} size={Math.round(size * 0.72)} />
                </i>
              ))}
            </span>
          </>
        ))}
      </span>
    </button>
  );
}

/** The biggest slot size at which every bucket still fits the target panel. */
function slotSize(buckets: BucketView[], w: number, h: number): number {
  for (let s = 46; s > 18; s -= 2) {
    let used = 0;
    for (const b of buckets) {
      let rows = 1;
      let x = 0;
      const inner = w - 22;
      b.stages.forEach((st, i) => {
        if (i > 0) x += 40;
        for (let j = 0; j < st.slots.length; j++) {
          if (x + s > inner) (rows += 1), (x = 0);
          x += s + 4;
        }
      });
      used += 27 + rows * (s + 4) + 12;
    }
    if (used <= h) return s;
  }
  return 18;
}

function Combat({ v, frame, send, catalog }: ScreenProps) {
  const s = v.shared;
  const live = s.phase === 'combat_turn' && !frame.timer.teaching && !frame.timer.holding && !frame.timer.snap;
  const [sel, setSel] = useState<number | null>(null);
  const [gone, setGone] = useState<number[]>([]);
  const [legend, setLegend] = useState(false);
  const [syncHidden, setSyncHidden] = useState(false);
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
  useEffect(() => {
    if (!s.sync_ready) setSyncHidden(false);
  }, [s.sync_ready]);
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const fit = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const hand = v.hand.filter((c) => !gone.includes(c.instance));
  const selCard = hand.find((c) => c.instance === sel) ?? null;
  const [dragId, setDragId] = useState<number | null>(null);
  const aimed = hand.find((c) => c.instance === dragId) ?? selCard;
  const play = (card: HandCardView, bucket: number) => {
    if (!live || !card.targets.includes(bucket)) return;
    send({ type: 'play_card', card_instance_id: card.instance, target_bucket_id: bucket });
    buzz(HAPTIC.tap);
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
    if (!d.drag) setSel((cur) => (cur === d.card.instance ? null : d.card.instance));
    else if (hit) play(d.card, hit.id);
    else hover.aim(null);
  };

  const buckets = s.active_buckets;
  const sp = v.special;
  const size = slotSize(buckets, box.w, box.h);
  return (
    <div class="combat">
      <div class="hud">
        <span class="wv">
          WAVE <b>{s.wave_index}</b>/{s.total_waves}
        </span>
        <span class={`plates${s.hull_plates <= 1 ? ' crit' : ''}`} aria-label={`${s.hull_plates} hull plates`}>
          {Array.from({ length: s.max_plates }, (_, i) => (
            <i key={i} class={i < s.hull_plates ? 'on' : ''} />
          ))}
        </span>
        <span class={`sync${s.sync_ready ? ' ready' : ''}`} aria-label={`sync ${s.sync_pips} of ${s.sync_max}`}>
          {Array.from({ length: s.sync_max }, (_, i) => (
            <i key={i} class={i < s.sync_pips ? 'on' : ''} />
          ))}
        </span>
        <Clock timer={frame.timer} phase={s.phase} />
      </div>
      <div class={`targets${live ? '' : ' idle'}`} ref={panel}>
        {buckets.map((b) => (
          <Bucket key={b.id} b={b} size={size} state={!aimed || !live ? '' : aimed.targets.includes(b.id) ? 'ok' : 'no'} onTap={() => selCard && play(selCard, b.id)} />
        ))}
        {frame.timer.teaching && <span class="lookup">LOOK UP!</span>}
      </div>
      <div class="strip" style={accent(v.station)}>
        <span class="deck">
          <i class="emblem">
            <StationIcon station={v.station} size={24} />
          </i>
          <b>{v.cards_left}</b> LEFT
        </span>
        {v.out_of_cards ? (
          <button class="reload" data-action="reload" disabled={!live || !v.can_reload} onClick={() => (send({ type: 'emergency_reload' }), buzz(HAPTIC.special))}>
            {v.can_reload ? 'EMERGENCY RELOAD (-1 PLATE)' : 'LAST PLATE: CANNOT RELOAD'}
          </button>
        ) : (
          sp && (
            <button class={`special${sp.ready ? ' ready' : ''}`} data-action="special" disabled={!live || !sp.usable} onClick={() => (send({ type: 'use_special' }), buzz(HAPTIC.special))}>
              <span>
                <b>{sp.name}</b>
                <small>{sp.label}</small>
              </span>
              <span class="pips">
                {Array.from({ length: sp.max }, (_, i) => (
                  <i key={i} class={i < sp.charge ? 'on' : ''} />
                ))}
              </span>
            </button>
          )
        )}
      </div>
      <div class="hand">
        {hand.map((c) => (
          <div
            key={c.instance}
            data-card={c.instance}
            class={`${cardClass(c)}${c.targets.length ? '' : ' off'}${sel === c.instance ? ' sel' : ''}`}
            onPointerDown={(e) => down(e, c)}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={endDrag}
            onClick={() => performance.now() - lastTap.current > 400 && setSel((cur) => (cur === c.instance ? null : c.instance))}
          >
            <CardFace c={c} />
          </div>
        ))}
      </div>
      <button class="qmark" data-action="legend" aria-label="Icon legend" onClick={() => setLegend(!legend)}>
        ?
      </button>
      {legend && (
        <div class="legend" onClick={() => setLegend(false)}>
          {(['strike', 'shield', 'charge', 'thrust', 'wild'] as const).map((x) => (
            <span key={x}>
              <Sym s={x} size={26} />
              {x === 'wild' ? 'ANY ICON' : SYMBOL_NAME[x]}
            </span>
          ))}
          <span>
            <i class="key red" /> STOP IT
          </span>
          <span>
            <i class="key gold" /> BREAK IT
          </span>
          <span>
            <i class="lk" dangerouslySetInnerHTML={{ __html: LOCK_SVG }} /> FRONT FIRST
          </span>
        </div>
      )}
      {s.sync_ready && live && !syncHidden && (
        <SyncHold v={v} frame={frame} send={send} ms={catalog.balance?.timers?.sync_hold_ms ?? 800} onHide={() => setSyncHidden(true)} />
      )}
      {s.sync_ready && syncHidden && (
        <button class="syncchip" onClick={() => setSyncHidden(false)}>
          <Icon name="sync" size={16} /> SYNC
        </button>
      )}
    </div>
  );
}

function SyncHold({ v, frame, send, ms, onHide }: { v: PilotStateView; frame: Frame; send: Send; ms: number; onHide: () => void }) {
  const [holding, setHolding] = useState(false);
  const held = useRef(false);
  const set = (on: boolean) => {
    if (held.current === on) return;
    held.current = on;
    setHolding(on);
    if (on) buzz(HAPTIC.syncHold);
    send({ type: 'sync_hold', holding: on });
  };
  useEffect(() => () => set(false), []);
  const hold = frame.sync_hold;
  return (
    <div class="syncwrap">
      <i class="rays" />
      <p>SYNC BEAM</p>
      <button
        class={`syncbtn${holding ? ' hold' : ''}${hold?.firing ? ' firing' : ''}`}
        style={{ '--ms': `${ms}ms` }}
        data-action="sync-hold"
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
        <svg viewBox="0 0 100 100">
          <circle cx="50" cy="50" r="46" />
        </svg>
        <Icon name="sync" size={50} />
        <b>{holding ? 'KEEP HOLDING' : 'EVERYONE HOLD'}</b>
      </button>
      <div class="holders">
        {v.shared.pilots.map((p) => (
          <span key={p.id} class={`${hold?.pilots[p.id] ? 'on' : ''}${frame.connected[p.id] === false ? ' off' : ''}`} style={accent(p.station)}>
            <StationIcon station={p.station} size={18} /> {p.id === v.pilot ? 'YOU' : p.name}
          </span>
        ))}
      </div>
      <button class="link" onClick={onHide}>
        NOT YET
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ between waves

function Waiting({ s }: { s: TvStateView }) {
  const w = s.pilots.filter((p) => !p.chosen).map((p) => p.name);
  return <p class="dim wait">{w.length ? `Waiting: ${w.join(', ')}` : 'All set!'}</p>;
}

function Draft({ v, frame, send }: ScreenProps) {
  return (
    <div class="pick scroll">
      <h1>GRAB A CARD</h1>
      <Clock timer={frame.timer} phase="" />
      <div class="offers">
        {v.draft_offers.map((c, i) => (
          <button
            key={i}
            data-offer={i}
            class={`${cardClass(c)} offer${v.draft_picked === i ? ' sel' : ''}${v.draft_picked != null && v.draft_picked !== i ? ' off' : ''}`}
            disabled={v.draft_picked != null}
            onClick={() => (buzz(HAPTIC.tap), send({ type: 'draft_pick', choice: i }))}
          >
            <CardFace c={c} />
          </button>
        ))}
      </div>
      {v.draft_picked != null && <p class="ok">IN YOUR DECK!</p>}
      <Waiting s={v.shared} />
    </div>
  );
}

function RelicVote({ v, frame, send }: ScreenProps) {
  return (
    <div class="pick scroll">
      <h1>VOTE A RELIC</h1>
      <Clock timer={frame.timer} phase="" />
      {v.shared.relic_offers.map((r) => (
        <button key={r.index} data-offer={r.index} class={`opt ico relic${v.relic_vote === r.index ? ' on' : ''}`} onClick={() => (buzz(HAPTIC.tap), send({ type: 'relic_vote', choice: r.index }))}>
          <i class="oico">
            <Icon name="relic" size={24} />
          </i>
          <b>
            {r.name}{' '}
            <em>
              {Array.from({ length: r.votes }, (_, i) => (
                <Icon key={i} name="ready" size={13} />
              ))}
            </em>
          </b>
          <small>{r.text}</small>
        </button>
      ))}
      <Waiting s={v.shared} />
    </div>
  );
}

function End({ v, send }: ScreenProps) {
  const win = v.shared.phase === 'victory';
  return (
    <div class={`center${win ? ' win' : ''}`}>
      <h1>{win ? 'VICTORY' : 'TITAN DOWN'}</h1>
      <p class="dim">
        WAVE {v.shared.wave_index}/{v.shared.total_waves}
      </p>
      <button class="big go" data-action="rematch" onClick={() => send({ type: 'rematch' })}>
        REMATCH
      </button>
      <a class="big" href="/">
        BACK TO BASE
      </a>
    </div>
  );
}

installPrism();
render(<App />, document.getElementById('app')!);
