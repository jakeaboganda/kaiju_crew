// The War Room: the Pacific on an old phosphor tube. It is all SVG and text over an opaque screen, so it
// stays sharp at any size and the 3D stage behind it can rest. It tells what the last drop won and lost,
// one thing after the other, then shows the votes as they land, and flies the squad to where it is going.
import { HEART, heartsHtml } from '../shared/hearts';
import { mechSvg } from '../shared/pilots';
import type { CampaignDef, CrewView, SectorId, SectorView, TimerView, TvStateView, WarBeat, WarView } from '../shared/protocol';
import { LOCK_SVG } from '../shared/symbols';
import { STRAIN, mmss, sectorSvg, stageLabel } from '../shared/war';
import { wears } from '../shared/words';
import { CrtFx } from './crtfx';
import { COAST, LAND, MAP_H, MAP_W } from './pacific';

/** Where things are, in map units (0..1 of the width and height). */
const SPOT: Record<SectorId | 'hq', [number, number]> = {
  naval_drydock: [0.3, 0.27], power_grid: [0.135, 0.66], munitions_depot: [0.725, 0.5], comms_array: [0.765, 0.79], rift_barrier: [0.665, 0.17], hq: [0.49, 0.56],
};
const PING_MS = 6000;
const MEND_MS = 1300;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const hearty = (s: string) => esc(s).replace('♥', `<b class="h">${HEART}</b>`);
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface MapSounds { ping(): void; relay(): void; blip(): void; klaxon(): void; good(): void; bad(): void; launch(): void; lock(): void }
type Node = Pick<SectorView, 'status' | 'breach'>;

export class WarMap {
  readonly root: HTMLElement;
  private geo: HTMLElement;
  private nodes = new Map<SectorId | 'hq', HTMLElement>();
  private arcs = new Map<SectorId, SVGPathElement>();
  private flight: SVGPathElement;
  private squad: SVGCircleElement;
  private toast: HTMLElement;
  private alarm: HTMLElement;
  private banner: HTMLElement;
  private reticle: HTMLElement;
  private last = new Map<string, string>();
  /** What the old tube does to the picture. */
  readonly fx: CrtFx;
  private lead = '';
  /** The map as it is drawn: behind the truth while the aftermath is being told. */
  private shown = new Map<SectorId, Node>();
  private doom = 0;
  private telling = false;
  private run = 0;
  private openedAt = -1e9;
  private pingAt = 0;
  private votes = '';
  on = false;
  /** Diagnostics: what has been told, in order. */
  told: string[] = [];
  /** A tie has been settled on screen; until then nothing names the winner. */
  private drawn = false;

  constructor(parent: HTMLElement, private def: CampaignDef, private sfx: MapSounds) {
    this.root = document.createElement('div');
    this.root.className = 'warmap';
    const at = (id: SectorId | 'hq') => SPOT[id].map((k, i) => k * (i ? MAP_H : MAP_W));
    const [hx, hy] = at('hq');
    const arc = (id: SectorId) => {
      const [x, y] = at(id), bow = Math.abs(x - hx) * 0.2 + 30;
      return `M${hx} ${hy}Q${(x + hx) / 2} ${Math.min(y, hy) - bow + Math.abs(y - hy) * 0.35} ${x} ${y}`;
    };
    const grid = [...Array.from({ length: 19 }, (_, i) => `M${(i * MAP_W) / 19} 0V${MAP_H}`), ...Array.from({ length: 8 }, (_, i) => `M0 ${(i * MAP_H) / 8}H${MAP_W}`)].join('');
    const ids = def.sectors.map((s) => s.id);
    this.root.innerHTML = `<div class="wtop"><div class="wl"><b>KAIJU CREW // WAR ROOM</b><small>SHATTERDOME COMMAND</small></div><div class="wdoom"></div><div class="wr"></div></div>
      <div class="wfield"><div class="wgeo">
        <svg class="land" viewBox="0 0 ${MAP_W} ${MAP_H}" preserveAspectRatio="none"><path class="grid" d="${grid}"/><path class="soil" d="${LAND}"/><path class="coast" d="${COAST}"/></svg>
        <div class="sweep" style="left:${SPOT.hq[0] * 100}%;top:${SPOT.hq[1] * 100}%"></div>
        <svg class="routes" viewBox="0 0 ${MAP_W} ${MAP_H}" preserveAspectRatio="none">${ids.map((id) => `<path data-arc="${id}" d="${arc(id)}"/>`).join('')}<path class="flight" d=""/><g class="chevs"></g><circle class="squad" r="11"/></svg>
        <div class="wfx"></div><div class="lockon"><i></i><i></i><i></i><i></i><u></u></div>
        ${[...ids, 'hq' as const].map((id) => `<div class="node" data-node="${id}" style="left:${SPOT[id][0] * 100}%;top:${SPOT[id][1] * 100}%"></div>`).join('')}
      </div><div class="wtoast"></div><div class="wverdict"></div></div>
      <div class="wask"><b></b><span></span></div><div class="wcrew"></div><div class="walarm"></div>`;
    parent.appendChild(this.root);
    const q = <T extends Element>(s: string) => this.root.querySelector<T>(s)!;
    this.geo = q('.wgeo');
    this.toast = q('.wtoast');
    this.alarm = q('.walarm');
    this.banner = q('.wverdict');
    this.reticle = q('.lockon');
    this.flight = q('.flight');
    this.squad = q('.squad');
    this.fx = new CrtFx(this.root, q('.wfx'));
    for (const id of ids) this.arcs.set(id, q(`[data-arc=${id}]`));
    for (const id of [...ids, 'hq' as const]) this.nodes.set(id, q(`[data-node=${id}]`));
    this.nodes.get('hq')!.innerHTML = `<i class="ring">${sectorSvg('hq', '58%')}</i><div class="nl"><b>SHATTERDOME</b><small>// COMMAND HQ</small></div>`;
  }

  /** Writes only what changed. */
  private set(key: string, value: string, apply: () => void) {
    if (this.last.get(key) === value) return;
    this.last.set(key, value);
    apply();
  }

  show(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.root.classList.toggle('on', on);
    if (on) return;
    this.run++;
    this.telling = false;
    this.votes = '';
    this.root.classList.remove('punch', 'tear', 'verdict');
    this.unlock();
    this.fx.off();
    this.chevrons([]);
    this.geo.style.transform = '';
    this.flight.setAttribute('d', '');
    this.squad.style.opacity = '0';
    this.alarm.className = 'walarm';
    this.toast.className = 'wtoast';
  }

  private say(text: string, kind: 'good' | 'warn' | 'bad') {
    this.told.push(text);
    if (this.told.length > 60) this.told.shift();
    this.toast.className = 'wtoast';
    void this.toast.offsetWidth;
    this.toast.innerHTML = hearty(text);
    this.toast.className = `wtoast on ${kind}`;
  }
  private flash(id: SectorId | 'hq', cls: string) {
    const n = this.nodes.get(id)!;
    n.classList.remove('lit', 'f-good', 'f-warn', 'f-bad');
    void n.offsetWidth;
    n.classList.add(cls);
  }

  /** The doors are open on the map: tell what changed since it was last seen, then show it as it is. */
  async open(v: TvStateView) {
    const w = v.war;
    if (!w) return;
    const run = ++this.run;
    this.drawn = false;
    for (const n of this.nodes.values()) n.classList.remove('cursor');
    this.root.classList.remove('verdict');
    this.unlock();
    this.openedAt = performance.now();
    this.fx.boot();
    this.telling = true;
    if (!this.shown.size || w.drop === 1) for (const s of w.sectors) this.shown.set(s.id, { status: 'online', breach: null });
    const called = (id: SectorId) => this.def.sectors.find((s) => s.id === id)!.name;
    const name = (id: SectorId) => w.sectors.find((s) => s.id === id)!;
    const steps: { weight: number; go(): void }[] = [];
    const put = (id: SectorId, n: Partial<Node>) => this.shown.set(id, { ...this.shown.get(id)!, ...n });
    const beat: Record<string, (b: any) => void> = {
      saved: (b) => steps.push({ weight: 1, go: () => {
        put(b.sector, { status: 'online', breach: null });
        this.flash(b.sector, 'f-good');
        this.sfx.good();
        this.say(`${called(b.sector)} ONLINE — ${this.reward(b.sector, b.boosted)}`, 'good');
      } }),
      defended: () => steps.push({ weight: 1, go: () => (this.flash('hq', 'f-good'), this.sfx.good(), this.say('SHATTERDOME HELD', 'good')) }),
      held: (b) => steps.push({ weight: 0.8, go: () => (this.flash(b.sector, 'f-good'), this.sfx.good(), this.say(`${called(b.sector)} — PYLON HELD`, 'good')) }),
      mutated: (b) => steps.push({ weight: 1, go: () => {
        const old = this.shown.get(b.sector)?.breach ?? name(b.sector).breach;
        if (old) put(b.sector, { status: 'breach', breach: { ...old, strain: b.strain, hidden: !b.strain, blackout_risk: true } });
        this.flash(b.sector, 'f-warn');
        this.fx.glitch();
        this.sfx.bad();
        this.say(`${called(b.sector)} — MUTATED: ${b.strain ? STRAIN[b.strain as keyof typeof STRAIN].name : '???'}`, 'warn');
      } }),
      blackout: (b) => steps.push({ weight: 1.2, go: () => {
        put(b.sector, { status: 'blackout', breach: null });
        this.flash(b.sector, 'f-bad');
        this.fx.glitch();
        this.sfx.bad();
        this.say(`${called(b.sector)} BLACKOUT — ${name(b.sector).blackout_text}`, 'bad');
      } }),
      doom: (b) => {
        const by = Math.sign(b.to - b.from);
        for (let d = b.from; d !== b.to; d += by) steps.push({ weight: 0.55, go: () => {
          this.sfx.relay();
          this.doom = d + by;
          if (by > 0) this.fx.glitch();
        } });
      },
      surge: () => steps.push({ weight: 1, go: () => (this.fx.glitch(), this.sfx.bad(), this.say('MUTATION SURGE — NEW BREACHES ARRIVE MUTATED', 'warn')) }),
    };
    const alarm = w.report.find((b): b is WarBeat & { type: 'base_defense' | 'emergency_apex' } => b.type === 'base_defense' || b.type === 'emergency_apex');
    const doom = w.report.find((b) => b.type === 'doom');
    this.doom = doom && doom.type === 'doom' ? doom.from : w.doom;
    for (const b of w.report) beat[b.type]?.(b);
    const fresh = w.report.flatMap((b) => (b.type === 'spawned' ? [b.sector] : []));
    if (fresh.length) steps.push({ weight: 1, go: () => {
      for (const id of fresh) {
        put(id, { status: 'breach', breach: name(id).breach });
        this.flash(id, 'f-warn');
      }
      this.fx.glitch();
      this.sfx.bad();
      this.say(w.finale ? 'THE APEX HAS SURFACED' : `${fresh.length === 1 ? 'NEW BREACH' : `${fresh.length} NEW BREACHES`} DETECTED`, 'warn');
    } });
    const total = steps.reduce((n, s) => n + s.weight, 0) || 1, unit = Math.min(1100, (this.def.timers.aftermath_ms - 500) / total);
    await wait(300);
    for (const s of steps) {
      if (run !== this.run) return;
      s.go();
      await wait(unit * s.weight);
    }
    const left = this.def.timers.aftermath_ms - (performance.now() - this.openedAt);
    if (left > 0) await wait(left);
    if (run !== this.run) return;
    this.telling = false;
    this.toast.className = 'wtoast';
    if (alarm) {
      const base = alarm.type === 'base_defense';
      this.told.push(base ? 'ALARM BASE' : 'ALARM APEX');
      this.alarm.innerHTML = `<i class="hz"></i><div><small>ALERT //</small><h1>${base ? 'SHATTERDOME UNDER ATTACK!' : 'APEX BREACH — DOOM 6/6'}</h1><p>${base ? 'ALL MECHS — DEFEND THE BAY' : 'KRAKEN-ZERO IS SURFACING — ALL STATIONS LAUNCH'}</p></div><i class="hz"></i>`;
      this.alarm.className = 'walarm on';
      for (let i = 0; i < 3 && run === this.run; i++) (this.sfx.klaxon(), await wait(1400));
    }
  }

  private reward(id: SectorId, boosted: boolean) {
    const d = this.def.sectors.find((s) => s.id === id) as { reward: string; reward_boosted?: string } | undefined;
    return (boosted ? d?.reward_boosted : d?.reward) ?? '';
  }

  private unlock() {
    this.banner.className = 'wverdict';
    this.reticle.className = 'lockon';
    for (const n of this.nodes.values()) n.classList.remove('won', 'lost');
  }
  /** What the crew decided, big enough for the whole room, with everything that is in play for it. */
  private verdict(w: WarView, to: SectorId) {
    const v = w.verdict, d = w.deployment!;
    if (!v) return;
    for (const [id, n] of this.nodes) if (id !== 'hq') n.classList.add(id === to ? 'won' : 'lost');
    const [x, y] = SPOT[to];
    Object.assign(this.reticle.style, { left: `${x * 100}%`, top: `${y * 100}%` });
    this.reticle.className = 'lockon on';
    const strain = v.breach_strain && STRAIN[v.breach_strain];
    const pills = [d.mod_name && `<span class="mod">${esc(d.mod_name)}</span>`, ...v.triggered_map_actions.map((a) => `<span class="act" style="--acc:${wears(this.crew[a.pilot]).ui}">${mechSvg(this.crew[a.pilot]?.station)}${esc(a.name)}</span>`)].filter(Boolean);
    this.banner.innerHTML = `<h1 style="--len:${Math.max(22, v.place.length + 17)}">TARGET LOCKED <s>//</s> ${esc(v.place)}</h1><p><b>${esc(v.vote_summary)}</b><s>•</s>${esc(v.target_kaiju.toUpperCase())}${strain ? `<span class="tg" style="--c:${strain.ui}">${strain.name} STRAIN</span>` : ''}</p>${pills.length ? `<div>${pills.map((p, i) => p!.replace('<span', `<span data-i="${i}"`)).join('')}</div>` : ''}`;
    // Never over the sector it is about.
    this.banner.className = `wverdict on ${y > 0.5 ? 'high' : 'low'}`;
    this.root.classList.add('verdict');
    this.told.push(`VERDICT ${v.vote_summary}`);
  }
  private crew: TvStateView['pilots'] = [];

  /** The vote is closed: draw between the tied, hold the verdict while the route is flown, and punch in on it. */
  async launch(w: WarView) {
    const d = w.deployment;
    if (!d || (d.kind !== 'sector' && w.report.some((b) => b.type === 'base_defense' || b.type === 'emergency_apex'))) return;
    const run = ++this.run;
    this.telling = false;
    const to = d.sector ?? w.sectors.find((s) => s.breach)?.id ?? 'rift_barrier';
    const t = this.def.timers;
    const mark = (id: SectorId | null) => { for (const [k, n] of this.nodes) n.classList.toggle('cursor', k === id); };
    if (w.tied.length > 1) {
      this.say('TIED VOTE — COMMAND DECIDES', 'warn');
      const t0 = performance.now();
      for (let i = 0, gap = 90; performance.now() - t0 < t.tie_ms - 350; i++, gap *= 1.1) {
        if (run !== this.run) return;
        mark(w.tied[i % w.tied.length]);
        this.sfx.relay();
        await wait(gap);
      }
      mark(to);
      await wait(Math.max(0, t.tie_ms - (performance.now() - t0)));
    }
    if (run !== this.run) return;
    this.drawn = true;
    mark(to);
    this.told.push(`LAUNCH ${to}`);
    this.toast.className = 'wtoast';
    this.verdict(w, to);
    this.sfx.lock();
    this.chevrons([]);
    const path = this.arcs.get(to)!;
    this.flight.setAttribute('d', path.getAttribute('d')!);
    const len = this.flight.getTotalLength(), t0 = performance.now() + 450, fly = t.verdict_ms - 800;
    this.squad.style.opacity = '1';
    for (;;) {
      if (run !== this.run) return;
      const k = Math.min(1, Math.max(0, (performance.now() - t0) / fly)), e = k * k * (3 - 2 * k), p = this.flight.getPointAtLength(len * e);
      this.flight.style.strokeDasharray = `${len * e} ${len}`;
      this.squad.setAttribute('cx', String(p.x));
      this.squad.setAttribute('cy', String(p.y));
      if (k >= 1) break;
      await new Promise((r) => requestAnimationFrame(r));
    }
    await wait(Math.max(0, t.verdict_ms - 450 - (performance.now() - t0)));
    if (run !== this.run) return;
    this.sfx.launch();
    this.fx.glitch();
    this.root.classList.add('punch');
    this.geo.style.transformOrigin = `${SPOT[to][0] * 100}% ${SPOT[to][1] * 100}%`;
    this.geo.style.transform = 'scale(3.4)';
    await wait(t.launch_ms - 90);
    if (run === this.run) this.root.classList.add('tear');
  }

  /** Arrows run out from the Shatterdome to whatever is ahead in the vote. */
  private chevrons(to: SectorId[]) {
    if (to.join() === this.lead) return;
    this.lead = to.join();
    this.root.querySelector('.chevs')!.innerHTML = to.map((id) => Array.from({ length: 5 }, (_, i) => `<path d="M-13 -12L5 0L-13 12L-6 0Z"><animateMotion dur="2.5s" begin="${(-i * 0.5).toFixed(1)}s" repeatCount="indefinite" rotate="auto" path="${this.arcs.get(id)!.getAttribute('d')}"/></path>`).join('')).join('');
  }

  private nodeHtml(s: SectorView, n: Node, v: TvStateView) {
    const b = n.breach;
    const reward = s.reward && !v.war?.finale ? `<span class="tg ok">${hearty(s.reward)}</span>` : '';
    const strain = !b ? '' : b.hidden ? '<span class="tg static">??? RADAR STATIC</span>' : b.strain ? `<span class="tg" style="--c:${STRAIN[b.strain].ui}">${STRAIN[b.strain].name}</span>` : '';
    const body = b
      ? `<small>${esc(b.kaiju_name.toUpperCase())}${b.locked ? `<i class="lk">${LOCK_SVG}</i>` : ''}</small><div class="tags">${strain}${b.blackout_risk ? `<span class="tg risk">${s.shielded ? 'PYLON UP' : 'BLACKOUT RISK'}</span>` : ''}${reward}</div>`
      : n.status === 'blackout' ? `<small>OFFLINE</small><div class="tags"><span class="tg risk">${esc(s.blackout_text)}</span></div>` : `<small>ONLINE</small><div class="tags">${reward}</div>`;
    const pips = s.voters.map((id) => `<i style="--acc:${wears(v.pilots[id]).ui}">${mechSvg(v.pilots[id]?.station ?? '')}</i>`).join('');
    const warn = b ? `<u class="orbit">${Array.from({ length: 6 }, (_, i) => `<i style="--a:${i * 60}deg"></i>`).join('')}</u><u class="pulse"></u><u class="pulse p2"></u>` : '';
    const dead = !b && n.status === 'blackout' ? '<u class="snow"></u><u class="lost">SIGNAL LOST</u>' : '';
    return `${warn}${dead}<u class="echo"></u><i class="ring">${sectorSvg(s.id, '56%')}</i>${s.shielded ? '<svg class="hex" viewBox="0 0 100 100"><path d="M50 3l41 23.500v47L50 97 9 73.500v-47z"/></svg>' : ''}<div class="nl"><b>${esc(this.telling ? this.def.sectors.find((x) => x.id === s.id)!.name : s.name)}</b>${body}<div class="vp">${pips}</div></div>`;
  }

  /** Once a frame while it is up. */
  update(v: TvStateView, timer: TimerView, remaining: number | null, connected: boolean[], crew: CrewView) {
    const w = v.war;
    this.crew = v.pilots;
    if (!w || !this.on) return;
    const now = performance.now();
    const settled = !this.telling && v.phase === 'war_room';
    if (settled) {
      for (const s of w.sectors) this.shown.set(s.id, s);
      this.doom = w.doom;
    } else if (!this.shown.size) for (const s of w.sectors) this.shown.set(s.id, s);
    if (now - this.pingAt > PING_MS) (this.pingAt = now), this.sfx.ping();

    const votes = w.pilots.map((p) => p.vote ?? '-').join();
    if (settled && votes !== this.votes) {
      if (this.votes && /[a-z]/.test(votes)) this.sfx.blip();
      this.votes = votes;
    }
    for (const s of w.sectors) {
      const n = this.shown.get(s.id) ?? s;
      this.set(s.id, JSON.stringify([s.name, s.reward, n.status, n.breach, s.voters, s.shielded]), () => {
        const e = this.nodes.get(s.id)!;
        for (const c of ['online', 'breach', 'blackout', 'risk']) e.classList.toggle(c, c === (n.breach ? 'breach' : n.status) || (c === 'risk' && !!n.breach?.blackout_risk));
        e.innerHTML = this.nodeHtml(s, n, v);
      });
      this.set(`arc${s.id}`, `${!!n.breach}${s.voters.length}`, () => {
        const a = this.arcs.get(s.id)!;
        a.classList.toggle('live', !!n.breach);
        a.classList.toggle('hot', s.voters.length > 0);
      });
    }
    const most = Math.max(...w.sectors.map((s) => s.voters.length));
    if (!settled) this.chevrons([]);
    else if (!w.deployment) this.chevrons(most ? w.sectors.filter((s) => s.voters.length === most).map((s) => s.id) : []);
    const gw = this.geo.clientWidth, gh = this.geo.clientHeight;
    this.fx.update(now, this.doom, [...this.nodes].filter(([id]) => id !== 'hq').map(([id, el]) => ({ el, x: (SPOT[id][0] - SPOT.hq[0]) * gw, y: (SPOT[id][1] - SPOT.hq[1]) * gh })));
    const doom = this.doom, hot = doom >= w.doom_surge;
    this.set('doom', `${doom}${w.doom_max}`, () => {
      const side = `<div class="chv"><i></i><small>${hot ? `MUTATION THREAT // ${Math.round((100 * doom) / w.doom_max)}%` : 'THREAT NOMINAL'}</small></div>`;
      const box = this.root.querySelector('.wdoom')!;
      box.classList.toggle('hot', hot);
      box.innerHTML = `${side}<div class="dm"><b>DOOM METER</b><span>${Array.from({ length: w.doom_max }, (_, i) => `<i class="${i < doom ? 'on' : ''}"></i>`).join('')}</span></div>${side}`;
    });
    const locked = !!w.deployment && !this.telling, drawing = locked && w.tied.length > 1 && !this.drawn;
    const time = drawing ? 'TIED VOTE' : locked ? 'TARGET LOCKED' : timer.voting && remaining != null ? `VOTE TIME: ${mmss(remaining)}` : 'STAND BY';
    // What the alarm is about to say is not given away while the map is still being told.
    const stage = this.telling && w.deployment ? 'STAND BY' : stageLabel(v).replace('/', ' / ');
    this.set('time', `${stage}|${time}`, () => (this.root.querySelector('.wr')!.innerHTML = `<b>DEPLOYMENT: ${stage}</b><strong class="${timer.voting && (remaining ?? 1e9) < 10_000 ? 'low' : ''}">${time}</strong>`));

    const here = v.pilots.filter((p) => connected[p.id] !== false), voted = here.filter((p) => w.pilots[p.id]?.vote).length;
    const prepping = here.some((p) => !w.pilots[p.id]?.prepped);
    const ask = drawing ? 'TIED VOTE // COMMAND DECIDES' : !settled ? 'UPDATING TACTICAL MAP...' : locked ? 'DEPLOYMENT CONFIRMED // EYES UP' : voted === 0 && prepping ? 'PREPARE YOUR MECH // CHECK YOUR PHONE' : w.finale ? 'FINAL DROP // CONFIRM ON YOUR PHONE' : 'VOTE NEXT DEPLOYMENT // SELECT SECTOR TO DROP';
    const status = drawing ? 'DRAWING A SECTOR' : locked ? `LOCKED: ${w.deployment!.place}` : !settled ? '' : crew.agreed ? 'LOCKED' : `MAJORITY REQUIRED // ${here.length - voted} PENDING`;
    this.set('ask', `${ask}|${status}`, () => {
      this.root.querySelector('.wask b')!.textContent = ask;
      this.root.querySelector('.wask span')!.textContent = status;
    });
    // Hearts are first what came home, then what the bay made of them.
    const mended = v.phase === 'war_room' && now - this.openedAt > MEND_MS;
    this.set('crew', JSON.stringify([v.pilots.map((p) => [p.name, p.station, p.plates, p.mended_from]), w.pilots, connected, mended, settled]), () => {
      this.root.querySelector('.wcrew')!.innerHTML = v.pilots.map((p) => {
        const me = w.pilots[p.id], from = p.mended_from ?? p.plates, n = mended ? p.plates : Math.min(from, p.plates);
        const off = connected[p.id] === false;
        const state = off ? 'OFFLINE' : !settled ? (p.mended_from == null ? 'STANDING BY' : p.plates > from ? (mended ? `REPAIRED: ${from} → ${p.plates} ♥` : 'REPAIRING...') : 'HULL CHECKED') : me?.vote ? `VOTED: ${w.sectors.find((s) => s.id === me.vote)!.name}` : me?.prepped ? 'VOTING...' : w.prep === 'relic' ? 'CHOOSING A RELIC...' : 'DRAFTING...';
        const tool = me?.action?.armed ? `<em>${esc(me.action.name)}</em>` : '';
        return `<div class="wp${me?.vote ? ' done' : ''}${off ? ' off' : ''}" data-pilot="${p.id}" style="--acc:${wears(p).ui}"><i class="hm">${mechSvg(p.station ?? '')}</i><div><b>[${esc(p.name.toUpperCase())} // ${wears(p).name}]</b><span class="hearts">${heartsHtml(n, v.max_plates)}</span><small>${hearty(state)}</small>${tool}</div></div>`;
      }).join('');
    });
  }
}
