import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Conn, hasSeat } from '../shared/net';
import { fetchCatalog } from '../shared/protocol';
import type { AppearancePatch, BucketView, Catalog, ClientMsg, Fill, HandCardView, PilotStateView, StageView, Symbol, TimerView, TvStateView, UpdateFrame } from '../shared/protocol';
import { LOCK_SVG, SYMBOL_COLOR, SYMBOL_NAME, installPrism, symbolSvg } from '../shared/symbols';
import { CardFace, cardClass, kicker } from './card';
import { HAPTIC, buzz, haptics } from './haptics';
import { Icon, STATION_COLOR, StationIcon, Sym, isIcon } from './icons';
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
    if (to) say(`${SYMBOL_NAME[spilled[0].symbol]} spilled to ${to.name.toUpperCase()}`);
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
    else if (p === 'chest_cannon') (screen = 'cannon'), (body = <ChestCannon {...props} />);
    else if (p === 'turn_climax' && v.shared.kaiju?.dead) (screen = 'cannon'), (body = <Center title="DIRECT HIT" sub="WATCH THE TV" win />);
    else if (p === 'wave_outro') (screen = 'outro'), (body = <Center title="TARGET NEUTRALIZED" sub={v.shared.wave_index >= v.shared.total_waves ? 'BREACH SEALED' : 'RETURNING TO HANGAR'} win />);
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
        <small>Three quick slides on the TV</small>
      </button>
      <button class="big go sticky" data-action="launch" disabled={!ready} onClick={() => send({ type: 'start_run' })}>
        {ready ? 'LAUNCH' : s.pilots.length < 2 ? 'NEED 2+ PILOTS' : 'EVERY PILOT NEEDS A STATION'}
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ briefing

/** Everybody looks at the TV. Only the host (the first connected pilot) can cut it short. */
function Briefing({ v, frame, send }: ScreenProps) {
  const host = frame.connected.indexOf(true) === v.pilot;
  return (
    <div class="center eyes">
      <h1>EYES UP</h1>
      <p class="watch">WATCH THE TV</p>
      <p class="iconrow">
        {(['strike', 'shield', 'charge', 'thrust'] as const).map((s) => (
          <Sym key={s} s={s} size={46} />
        ))}
      </p>
      {host && (
        <button class="big" data-action="skip-briefing" onClick={() => send({ type: 'skip_briefing' })}>
          SKIP BRIEFING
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
  if (phase === 'turn_climax') return <b class="clock clash">IMPACT</b>;
  if (timer.snap) return <b class="clock clash">CLEAR</b>;
  const ms = timer.paused || timer.holding || timer.teaching ? (timer.remaining_ms ?? 0) : Math.max(0, end.current - performance.now());
  return <b class={`clock${ms < 5000 ? ' low' : ''}`}>{timer.remaining_ms == null ? '--' : (ms / 1000).toFixed(1)}</b>;
}

const BUCKET_LABEL = { danger: 'STOP OR -1 PLATE', part: 'BREAK PART', core: 'KILL THE CORE' } as const;

/** More open slots than this in one stage become counters: "⚔ ×5". */
const MANY = 6;
const CLEARED_MS = 600;

type Item = { kind: 'slot'; symbol: Symbol; full: boolean } | { kind: 'pill'; symbol: Symbol; n: number } | { kind: 'gate' };

/** What one stage shows: a box per slot, or big counters while a lot is still missing. */
function stageItems(st: StageView): Item[] {
  const open = st.slots.filter((x) => !x.filled_by);
  if (open.length <= MANY) return (st.slots.length <= MANY ? st.slots : open).map((x) => ({ kind: 'slot', symbol: x.symbol, full: !!x.filled_by }));
  const n = new Map<Symbol, number>();
  for (const x of open) n.set(x.symbol, (n.get(x.symbol) ?? 0) + 1);
  return [...n].map(([symbol, n]) => ({ kind: 'pill', symbol, n }));
}
/** Finished front stages leave; a padlock stands between what is open and what is not. */
const openStages = (b: BucketView) => b.stages.filter((st) => st.slots.some((x) => !x.filled_by));
const itemWidth = (it: Item, size: number) => (it.kind === 'slot' ? size + 5 : it.kind === 'gate' ? 40 : size * 2.15 + 7);

function Bucket({ b, size, state, hit, onTap }: { b: BucketView; size: number; state: '' | 'ok' | 'no'; hit: Hit | null; onTap: () => void }) {
  const box = { width: `${size}px`, height: `${size}px` };
  return (
    <button data-bucket={b.id} data-kind={b.kind} class={`bucket k-${b.kind}${b.cleared ? ' cleared' : ''}${state && ` ${state}`}`} onClick={onTap}>
      {b.cleared ? (
        <strong class="done">CLEARED</strong>
      ) : (
        <>
          <span class="bh">
            <b>{b.name}</b>
            <em>{BUCKET_LABEL[b.kind]}</em>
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
                      <i key={it.symbol} class="pill" style={{ '--c': SYMBOL_COLOR[it.symbol], height: `${size}px`, minWidth: `${size * 2.15}px`, fontSize: `${size * 0.72}px` }}>
                        <Sym s={it.symbol} size={Math.round(size * 0.74)} />
                        <b key={it.n}>×{it.n}</b>
                      </i>
                    ) : it.kind === 'slot' ? (
                      <i key={j} class={`slot${it.full ? ' full' : ''}`} style={{ '--c': SYMBOL_COLOR[it.symbol], ...box }}>
                        <Sym s={it.symbol} size={Math.round(size * 0.74)} />
                      </i>
                    ) : null,
                  )}
                </span>
              </>
            ))}
          </span>
        </>
      )}
      {hit && (
        <>
          <i key={`f${hit.key}`} class="flash" />
          <i key={`p${hit.key}`} class="plus" dangerouslySetInnerHTML={{ __html: `+${hit.symbols.map((x) => symbolSvg(x, 34)).join('')}` }} />
        </>
      )}
    </button>
  );
}

/** The biggest slot size at which every bucket still fits the target panel. */
function slotSize(buckets: BucketView[], w: number, h: number): number {
  for (let s = 58; s > 22; s -= 2) {
    let used = 0;
    for (const b of buckets) {
      let rows = 1;
      let x = 0;
      const items = b.cleared ? [] : openStages(b).flatMap((st, i): Item[] => (i > 0 ? [{ kind: 'gate' }, ...stageItems(st)] : stageItems(st)));
      for (const it of items) {
        const iw = itemWidth(it, s);
        if (x + iw > w - 24) (rows += 1), (x = 0);
        x += iw;
      }
      used += 28 + rows * (s + 5) + 14;
    }
    if (used <= h) return s;
  }
  return 22;
}

interface Hit { bucket: number; symbols: Symbol[]; key: number }

/** Where a double-tapped card goes: the danger closest to blocked, else the fullest part or core. */
function slamTarget(card: HandCardView, buckets: BucketView[]): number | null {
  const fit = buckets.filter((b) => card.targets.includes(b.id));
  const red = fit.filter((b) => b.kind === 'danger').sort((a, b) => a.total - a.filled - (b.total - b.filled));
  const gold = fit.filter((b) => b.kind !== 'danger').sort((a, b) => b.filled / b.total - a.filled / a.total);
  return (red[0] ?? gold[0])?.id ?? null;
}

function Combat({ v, frame, send }: ScreenProps) {
  const s = v.shared;
  const live = s.phase === 'combat_turn' && !frame.timer.teaching && !frame.timer.holding && !frame.timer.snap;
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

  const buckets = s.active_buckets.filter((b) => !b.cleared || performance.now() - (clearedAt.current.get(b.id) ?? 0) < CLEARED_MS);
  const hand = v.hand.filter((c) => !gone.includes(c.instance));
  const selCard = hand.find((c) => c.instance === sel) ?? null;
  const [dragId, setDragId] = useState<number | null>(null);
  const aimed = hand.find((c) => c.instance === dragId) ?? selCard;
  const play = (card: HandCardView, bucket: number) => {
    if (!live || !card.targets.includes(bucket)) return;
    send({ type: 'play_card', card_instance_id: card.instance, target_bucket_id: bucket });
    buzz(HAPTIC.tap);
    const need = s.active_buckets.find((b) => b.id === bucket)?.stages.flatMap((st) => (st.locked ? [] : st.slots.filter((x) => !x.filled_by).map((x) => x.symbol))) ?? [];
    setHit((h) => ({ bucket, symbols: card.symbols.filter((x) => x === 'wild' || need.includes(x)), key: (h?.key ?? 0) + 1 }));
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
        <span class="deck" aria-label={`${v.cards_left} cards left`}>
          <Icon name="cards" size={20} />
          <b>{v.cards_left}</b>
        </span>
        <button class="qmark" data-action="legend" aria-label="Icon legend" onClick={() => setLegend(!legend)}>
          ?
        </button>
        <Clock timer={frame.timer} phase={s.phase} />
      </div>
      <div class={`targets${live ? '' : ' idle'}`} ref={panel}>
        {buckets.map((b) => (
          <Bucket key={b.id} b={b} size={size} state={!aimed || !live ? '' : aimed.targets.includes(b.id) ? 'ok' : 'no'} hit={hit?.bucket === b.id ? hit : null} onTap={() => selCard && play(selCard, b.id)} />
        ))}
        {!buckets.length && s.phase === 'combat_turn' && <span class="lookup">ALL CLEAR</span>}
        {frame.timer.teaching && <span class="lookup">EYES UP</span>}
      </div>
      <div class="strip" style={accent(v.station)}>
        {v.out_of_cards ? (
          <button class="reload" data-action="reload" disabled={!live || !v.can_reload} onClick={() => (send({ type: 'emergency_reload' }), buzz(HAPTIC.special))}>
            {v.can_reload ? 'EMERGENCY RELOAD (-1 PLATE)' : 'LAST PLATE: CANNOT RELOAD'}
          </button>
        ) : (
          sp && (
            <button class={`special${sp.ready ? ' ready' : ''}`} aria-label={`${sp.name}: ${sp.label}, ${sp.charge} of ${sp.max}`} data-action="special" disabled={!live || !sp.usable} onClick={() => (send({ type: 'use_special' }), buzz(HAPTIC.special))}>
              <span class="segs">
                {Array.from({ length: sp.max }, (_, i) => (
                  <i key={i} class={i < sp.charge ? 'on' : ''} />
                ))}
              </span>
              <StationIcon station={v.station} size={34} />
              <span class="spt">
                <b>{sp.label}</b>
                <small>{sp.ready ? (sp.usable ? `TAP TO FIRE · ${sp.name}` : `${sp.name}: NOTHING TO HIT`) : `${sp.name} · PLAY ${sp.max - sp.charge} MORE`}</small>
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
    </div>
  );
}

// ------------------------------------------------------------------ chest cannon

/** The core is gone: everyone holds one button and the Titan finishes it. */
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
  const crew = v.shared.pilots.filter((p) => frame.connected[p.id] !== false);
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
        <strong>FIRE CHEST CANNON</strong>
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

function Waiting({ s }: { s: TvStateView }) {
  const w = s.pilots.filter((p) => !p.chosen).map((p) => p.name);
  return <p class="dim wait">{w.length ? `Waiting: ${w.join(', ')}` : 'All stations ready'}</p>;
}

function Draft({ v, frame, send }: ScreenProps) {
  const done = v.draft_picked != null;
  return (
    <div class="pick">
      <header>
        <h1>GRAB A CARD</h1>
        <Clock timer={frame.timer} phase="" />
      </header>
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
      <Waiting s={v.shared} />
    </div>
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
                <b>{r.text}</b>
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
      <Waiting s={s} />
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
