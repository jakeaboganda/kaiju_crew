// Shatterdome Command: a pilot's own upgrade first, then the vote on where the squad drops.
import { useEffect, useState } from 'preact/hooks';
import { HEART } from '../shared/hearts';
import type { PilotStateView, SectorId, SectorView, WarView } from '../shared/protocol';
import { STRAIN, mmss, sectorSvg, stageLabel } from '../shared/war';
import { livery } from '../shared/words';
import { CardFace, cardClass, kicker } from './card';
import { HAPTIC, buzz } from './haptics';
import { Icon, StationIcon, Sym, isIcon } from './icons';
import { EyesUp, Force, Hearts, Hearty, Portrait, accent } from './ui';
import type { Frame, ScreenProps } from './ui';

export function WarRoom(p: ScreenProps) {
  const { v, frame } = p;
  const w = v.shared.war;
  // The TV finishes telling what happened before the alarm goes.
  const [told, setTold] = useState(false);
  useEffect(() => { const id = setTimeout(() => setTold(true), 4000); return () => clearTimeout(id); }, []);
  if (!w) return null;
  const d = w.deployment;
  // The base or the harbor is under attack: nobody votes on that.
  if (d && d.kind !== 'sector' && frame.timer.total_ms > 0 && w.report.some((b) => b.type === 'base_defense' || b.type === 'emergency_apex')) return !told ? <EyesUp order="UPDATING TACTICAL MAP..." /> : <EyesUp head="RED ALERT" order={d.kind === 'base_defense' ? 'DEFEND THE BAY!' : 'THE APEX IS SURFACING!'} />;
  if (d && w.verdict) return <Verdict w={w} v={v} frame={frame} />;
  if (d) return <EyesUp order="LAUNCHING DROP!" note={d.place} />;
  if (frame.crew.locked_ms > 0) return <EyesUp order="UPDATING TACTICAL MAP..." />;
  const me = w.pilots[v.pilot];
  const step = me.prepped ? 'vote' : w.prep === 'relic' ? 'relic' : v.draft_picked == null ? 'draft' : 'prototype';
  return (
    <div class="war" data-step={step}>
      <Head v={v} w={w} frame={frame} step={step} />
      {step === 'vote' ? <Vote {...p} w={w} /> : (
        <>
          <Repair v={v} />
          {step === 'draft' ? <DraftStep {...p} /> : step === 'relic' ? <RelicStep {...p} /> : <PrototypeStep {...p} w={w} />}
        </>
      )}
      <Force frame={frame} send={p.send} label="LOCK THE VOTE" />
    </div>
  );
}

/** How the vote came out: the same words as on the TV, until the drop takes the screen. */
function Verdict({ w, v, frame }: { w: WarView; v: PilotStateView; frame: Frame }) {
  const r = w.verdict!, d = w.deployment!;
  // A tie is drawn on the TV first: nothing here gives it away.
  const early = w.tied.length > 1 && frame.timer.remaining_ms != null ? Math.max(0, frame.timer.remaining_ms - r.hold_ms) : 0;
  const [drawn, setDrawn] = useState(early === 0);
  useEffect(() => {
    if (drawn) return;
    const id = setTimeout(() => setDrawn(true), early);
    return () => clearTimeout(id);
  }, []);
  useEffect(() => { if (drawn) buzz(HAPTIC.special); }, [drawn]);
  if (!drawn) return <EyesUp order="TIED VOTE — COMMAND DECIDES" />;
  const strain = r.breach_strain && STRAIN[r.breach_strain];
  return (
    <div class="eyesup verdict" role="status" data-verdict={r.winning_sector ?? 'harbor'}>
      <div class="standby">
        <small>{r.vote_summary}</small>
        <h1>TARGET LOCKED: <b>{r.place}</b></h1>
        <p>{r.target_kaiju.toUpperCase()}{strain && <em class="tag" style={{ '--c': strain.ui }}>{strain.name} STRAIN</em>}</p>
        {d.mod_text && <span class="tmod">MOD: {d.mod_text}</span>}
        {r.triggered_map_actions.length > 0 && (
          <ul>
            {r.triggered_map_actions.map((a) => <li key={a.pilot} style={accent(v.shared.pilots[a.pilot])}><StationIcon station={v.shared.pilots[a.pilot]?.station ?? null} size={18} />{a.name}</li>)}
          </ul>
        )}
        <strong>EYES UP — PREPARING DROP!</strong>
      </div>
    </div>
  );
}

const TITLE = { vote: 'VOTE DEPLOYMENT', draft: 'PICK 1 UPGRADE', relic: 'VOTE A SQUAD RELIC', prototype: 'WHO CARRIES THE PROTOTYPE?' };

function Head({ v, w, frame, step }: { v: PilotStateView; w: WarView; frame: Frame; step: keyof typeof TITLE }) {
  const me = v.shared.pilots[v.pilot];
  return (
    <>
      <div class="warhead">
        <Portrait of={v.shared.pilots[v.pilot]} />
        <span class="who">
          <b>{v.name}</b>
          <small>{livery(v.station).name}</small>
          <Hearts n={me.plates} max={v.shared.max_plates} />
        </span>
        <span class="when">
          <small>{stageLabel(v.shared)}</small>
          <VoteClock frame={frame} />
        </span>
      </div>
      <div class="warbar">
        <b>{TITLE[step]}</b>
        <span class={`doom${w.doom >= w.doom_surge ? ' hot' : ''}`} role="img" aria-label={`Doom ${w.doom} of ${w.doom_max}`}>
          DOOM
          {Array.from({ length: w.doom_max }, (_, i) => <i key={i} class={i < w.doom ? 'on' : ''} />)}
        </span>
      </div>
    </>
  );
}

function VoteClock({ frame }: { frame: Frame }) {
  const { remaining_ms, paused, voting } = frame.timer;
  const [end, setEnd] = useState(() => performance.now() + (remaining_ms ?? 0));
  const [, tick] = useState(0);
  useEffect(() => {
    setEnd(performance.now() + (remaining_ms ?? 0));
    const id = setInterval(() => tick((n) => n + 1), 200);
    return () => clearInterval(id);
  }, [frame.timer]);
  if (!voting || remaining_ms == null) return <b class="vt idle">--:--</b>;
  const ms = paused ? remaining_ms : end - performance.now();
  return <b class={`vt${ms < 10_000 ? ' low' : ''}`}>{mmss(ms)}</b>;
}

/** What the bay did to this pilot's own mech. */
function Repair({ v }: { v: PilotStateView }) {
  const p = v.shared.pilots[v.pilot], max = v.shared.max_plates;
  if (p.mended_from == null) return null;
  const text = p.plates === p.mended_from ? (p.plates === max ? `FULL HEALTH: ${p.plates} / ${max} ${HEART}` : `NO REPAIRS: ${p.plates} / ${max} ${HEART}`) : p.mended_from === 0 ? `RECOVERED: ${p.plates} / ${max} ${HEART}` : `REPAIRED: ${p.mended_from} → ${p.plates} ${HEART}`;
  return (
    <p class={`mended${p.mended_from === 0 ? ' back' : ''}`} data-bar="mended">
      <Icon name="repair" size={18} />
      <span><Hearty text={text} /></span>
    </p>
  );
}

function DraftStep({ v, send }: ScreenProps) {
  return (
    <div class={`offers n${v.draft_offers.length}`}>
      {v.draft_offers.map((c, i) => {
        const out = v.draft_replaces[i];
        return (
          <button key={i} data-offer={i} class={`${cardClass(c)} offer`} onClick={() => (buzz(HAPTIC.tap), send({ type: 'draft_pick', choice: i }))}>
            <span class="kick">{kicker(c)}</span>
            <CardFace c={c} />
            {out && (
              <span class="swap">
                REPLACES {out.symbols.map((s, k) => <Sym key={k} s={s} size={17} />)}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function RelicStep({ v, send }: ScreenProps) {
  const s = v.shared;
  return (
    <div class="offers">
      {s.relic_offers.map((r) => {
        const emblem = `relic_${r.id}`;
        return (
          <button key={r.index} data-offer={r.index} class={`relic r-${r.id}`} onClick={() => (buzz(HAPTIC.tap), send({ type: 'relic_vote', choice: r.index }))}>
            <i class="emblem"><Icon name={isIcon(emblem) ? emblem : 'relic'} size={62} /></i>
            <span class="rt">
              <small>{r.name}</small>
              <b><Hearty text={r.text.replace('♥', HEART)} /></b>
            </span>
            <Pips ids={r.voters} v={v} />
          </button>
        );
      })}
    </div>
  );
}

/** One ★★★ card, one pilot: everybody has a say in whose deck it goes. */
function PrototypeStep({ v, w, send }: ScreenProps & { w: WarView }) {
  return (
    <>
      <p class="protocard"><Sym s="wild" size={34} /><Sym s="wild" size={34} /><Sym s="wild" size={34} /><span>FITS ANY 3 ICONS<small>ONE CARD, FOR THE FINALE</small></span></p>
      <div class="offers carriers">
        {v.shared.pilots.map((p) => (
          <button key={p.id} data-carrier={p.id} class="carrier" style={accent(p)} onClick={() => (buzz(HAPTIC.tap), send({ type: 'prototype_vote', to: p.id }))}>
            <Portrait of={p} />
            <b>{p.id === v.pilot ? 'ME' : p.name}<small>{livery(p.station).name}</small></b>
            <Pips ids={w.pilots.flatMap((x, i) => (x.prototype_vote === p.id ? [i] : []))} v={v} />
          </button>
        ))}
      </div>
    </>
  );
}

/** Who voted for this. */
const Pips = ({ ids, v }: { ids: number[]; v: PilotStateView }) => (
  <span class="pips">
    {ids.map((id) => <i key={id} style={accent(v.shared.pilots[id])}><StationIcon station={v.shared.pilots[id]?.station ?? null} size={15} /></i>)}
  </span>
);

function Vote({ v, w, frame, send }: ScreenProps & { w: WarView }) {
  const me = w.pilots[v.pilot];
  const open = w.sectors.filter((s) => s.breach);
  const [placing, setPlacing] = useState(false);
  const act = me.action;
  useEffect(() => { if (!act?.ready) setPlacing(false); }, [act?.ready]);
  const pylon = v.station === 'aegis';
  const lead = Math.max(...open.map((s) => s.voters.length));
  const winning = lead > 0 ? open.filter((s) => s.voters.length === lead) : [];
  /** A sector nobody will reach in time; the one the squad is heading for needs no pylon. */
  const canShield = (s: SectorView) => !!s.breach?.blackout_risk && !(winning.length === 1 && winning[0].id === s.id);
  const spots = open.filter(canShield);
  const tap = (s: SectorView) => {
    if (placing) {
      if (!canShield(s)) return;
      send({ type: 'map_action', sector: s.id });
      buzz(HAPTIC.special);
      return setPlacing(false);
    }
    send({ type: 'sector_vote', sector: s.id });
    buzz(HAPTIC.tap);
  };
  const use = () => {
    if (pylon && spots.length) return setPlacing(!placing);
    send({ type: 'map_action' });
    buzz(HAPTIC.special);
  };
  return (
    <>
      <div class={`sectors n${open.length}${placing ? ' placing' : ''}`}>
        {open.map((s) => <Target key={s.id} s={s} v={v} mine={me.vote === s.id} off={placing && !canShield(s)} onTap={() => tap(s)} />)}
      </div>
      {act && (
        <button class={`mapact${act.armed ? ' armed' : ''}`} style={accent(v.shared.pilots[v.pilot])} data-action="map-action" data-state={act.armed ? 'armed' : act.used ? 'used' : act.ready ? 'ready' : 'idle'} disabled={!act.ready} onClick={use}>
          <StationIcon station={v.station} size={34} />
          <span>
            <b>{act.name}{act.armed ? ' ✓' : act.used ? ' — USED' : ' (1X RUN)'}</b>
            <small>{placing ? 'TAP THE SECTOR TO SHIELD' : act.armed ? 'READY FOR THIS DROP' : !act.used && !act.ready ? idleNote(v.station) : act.text}</small>
          </span>
        </button>
      )}
      <p class="crewvote">{frame.crew.go_ms != null || frame.crew.agreed ? 'VOTE LOCKED' : me.vote ? `WAITING FOR CREW (${w.pilots.filter((x, i) => x.vote && frame.connected[i]).length}/${frame.connected.filter(Boolean).length}) — TAP TO CHANGE` : open.length === 1 ? 'TAP TO CONFIRM THE DROP' : 'TAP A SECTOR — THE OTHERS GET WORSE'}</p>
    </>
  );
}

/** Why the button is asleep right now. */
const idleNote = (station: string | null) => (station === 'bridge' ? 'RADAR IS CLEAR — SAVE IT' : station === 'aegis' ? 'NO SECTOR AT RISK — SAVE IT' : station === 'artillery' ? 'NO PADLOCKS — SAVE IT' : 'NOTHING TO DO THIS DROP');

function Target({ s, v, mine, off, onTap }: { s: SectorView; v: PilotStateView; mine: boolean; off: boolean; onTap: () => void }) {
  const b = s.breach!;
  return (
    <button data-sector={s.id satisfies SectorId} class={`target${mine ? ' on' : ''}${b.blackout_risk ? ' risk' : ''}${off ? ' off' : ''}${s.shielded ? ' shielded' : ''}`} onClick={onTap}>
      <span class="tname">
        <i dangerouslySetInnerHTML={{ __html: sectorSvg(s.id, 26) }} />
        <b>{s.name}</b>
        {mine ? <em class="voted">✓ VOTED</em> : <Pips ids={s.voters} v={v} />}
      </span>
      {b.blackout_risk && <span class={`tag risk${s.shielded ? ' safe' : ''}`}>{s.shielded ? 'PYLON HOLDS IT' : '⚠\uFE0E BLACKOUT RISK'}</span>}
      <span class="tkaiju">
        {b.kaiju_name.toUpperCase()}
        {b.hidden ? <em class="tag static">??? RADAR STATIC</em> : b.strain && <em class="tag" style={{ '--c': STRAIN[b.strain].ui }}>{STRAIN[b.strain].name} STRAIN</em>}
      </span>
      {s.mod_text && <span class="tmod">MOD: {s.mod_text}</span>}
      {s.reward && !v.shared.war?.finale && <span class="tag reward"><Hearty text={`REWARD: ${s.reward.replace('♥', HEART)}`} /></span>}
    </button>
  );
}
