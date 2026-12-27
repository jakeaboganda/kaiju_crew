import qrcode from 'qrcode-generator';
import type { Catalog, TvStateView } from '../shared/protocol';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent?: HTMLElement, html?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  parent?.appendChild(e);
  return e;
}

/** Writes only when the value changed, so calling every frame is cheap. */
class Cache {
  private last = new Map<string, string>();
  set(key: string, value: string, apply: (v: string) => void) {
    if (this.last.get(key) === value) return;
    this.last.set(key, value);
    apply(value);
  }
}

export interface HudActions {
  start(): void;
  pause(): void;
  mute(): void;
  skip(): void;
}

export interface PartAnchor {
  index: number;
  x: number;
  y: number;
  visible: boolean;
}

export class Hud {
  readonly root: HTMLElement;
  private c = new Cache();
  private top: HTMLElement;
  private hullFill: HTMLElement;
  private hullText: HTMLElement;
  private shieldFill: HTMLElement;
  private shieldText: HTMLElement;
  private shieldGauge: HTMLElement;
  private heatSegs: HTMLElement;
  private heatText: HTMLElement;
  private heatGauge: HTMLElement;
  private syncFill: HTMLElement;
  private syncText: HTMLElement;
  private syncGauge: HTMLElement;
  private clock: HTMLElement;
  private clockLabel: HTMLElement;
  private enemy: HTMLElement;
  private parts: HTMLElement;
  private partEls = new Map<number, HTMLElement>();
  private feedEl: HTMLElement;
  private roster: HTMLElement;
  private relics: HTMLElement;
  private lobby: HTMLElement;
  private phasePanel: HTMLElement;
  private titleEl: HTMLElement;
  private flashEl: HTMLElement;
  private popups: HTMLElement;
  private muteBtn: HTMLButtonElement;
  private pauseBtn: HTMLButtonElement;
  private soundHint: HTMLElement;
  private loading: HTMLElement;
  private banner: HTMLElement;
  private joinUrl = '';
  private titleTimer = 0;

  constructor(parent: HTMLElement, private catalog: Catalog, private room: string, private actions: HudActions) {
    const root = (this.root = el('div', 'hud', parent));
    this.top = el('div', 'top', root);
    const hull = el('div', 'gauge hull', this.top, `<div class="lbl"><span>HULL INTEGRITY</span><b></b></div><div class="bar"><i class="fill"></i><em style="left:66%"></em><em style="left:33%"></em></div>`);
    this.hullFill = hull.querySelector('.fill')!;
    this.hullText = hull.querySelector('b')!;
    this.shieldGauge = el('div', 'gauge shield', this.top, `<div class="lbl"><span>SHIELD ▸ INCOMING</span><b></b></div><div class="bar"><i class="fill"></i></div>`);
    this.shieldFill = this.shieldGauge.querySelector('.fill')!;
    this.shieldText = this.shieldGauge.querySelector('b')!;
    const clockBox = el('div', 'clockbox', this.top);
    this.clock = el('div', 'clock', clockBox, '--.-');
    this.clockLabel = el('div', 'clocklbl', clockBox, '');
    this.heatGauge = el('div', 'gauge heat', this.top, `<div class="lbl"><span>REACTOR HEAT</span><b></b></div><div class="segs"></div>`);
    this.heatSegs = this.heatGauge.querySelector('.segs')!;
    this.heatText = this.heatGauge.querySelector('b')!;
    this.syncGauge = el('div', 'gauge sync', this.top, `<div class="lbl"><span>SYNC</span><b></b></div><div class="bar"><i class="fill"></i></div>`);
    this.syncFill = this.syncGauge.querySelector('.fill')!;
    this.syncText = this.syncGauge.querySelector('b')!;

    this.enemy = el('div', 'enemy', root);
    this.parts = el('div', 'parts', root);
    this.popups = el('div', 'popups', root);
    this.feedEl = el('div', 'feed', root);
    this.roster = el('div', 'roster', root);
    this.relics = el('div', 'relics', root);
    this.banner = el('div', 'banner', root);
    this.lobby = el('div', 'panel lobby', root);
    this.phasePanel = el('div', 'panel phase', root);
    this.titleEl = el('div', 'title', root);
    this.flashEl = el('div', 'flash', root);
    this.loading = el('div', 'loading', root);

    const controls = el('div', 'controls', root);
    this.soundHint = el('div', 'soundhint', controls, 'click anywhere for sound');
    this.pauseBtn = el('button', 'ctl', controls, '⏸');
    this.pauseBtn.title = 'Pause / resume the turn timer (P)';
    this.pauseBtn.onclick = () => this.actions.pause();
    this.muteBtn = el('button', 'ctl mute', controls, '🔊');
    this.muteBtn.title = 'Mute / unmute (M)';
    this.muteBtn.dataset.action = 'mute';
    this.muteBtn.onclick = (e) => {
      e.stopPropagation();
      this.actions.mute();
    };
  }

  setJoinUrl(url: string) {
    this.joinUrl = url;
  }
  setMuted(muted: boolean) {
    this.muteBtn.textContent = muted ? '🔇' : '🔊';
    this.muteBtn.classList.toggle('off', muted);
  }
  setSoundHint(show: boolean) {
    this.soundHint.style.display = show ? '' : 'none';
  }
  setLoading(text: string | null) {
    this.c.set('loading', text ?? '', (v) => {
      this.loading.textContent = v;
      this.loading.classList.toggle('on', v !== '');
    });
  }

  feed(html: string, cls = '') {
    const row = el('div', `row ${cls}`, undefined, html);
    this.feedEl.prepend(row);
    while (this.feedEl.children.length > 7) this.feedEl.lastChild!.remove();
    setTimeout(() => row.classList.add('old'), 6000);
  }

  popup(x: number, y: number, text: string, cls: string) {
    const p = el('div', `popup ${cls}`, this.popups, esc(text));
    p.style.left = `${x + (Math.random() - 0.5) * 40}px`;
    p.style.top = `${y + (Math.random() - 0.5) * 24}px`;
    p.addEventListener('animationend', () => p.remove());
  }

  title(big: string, small = '', ms = 2600, cls = '') {
    this.titleEl.className = `title on ${cls}`;
    this.titleEl.innerHTML = `<h1>${esc(big)}</h1><p>${esc(small)}</p>`;
    clearTimeout(this.titleTimer);
    this.titleTimer = window.setTimeout(() => this.titleEl.classList.remove('on'), ms);
  }

  flash(color: string, ms = 400) {
    const f = this.flashEl;
    f.style.transition = 'none';
    f.style.background = color;
    f.style.opacity = '1';
    void f.offsetWidth;
    f.style.transition = `opacity ${ms}ms ease-out`;
    f.style.opacity = '0';
  }

  placeParts(anchors: PartAnchor[]) {
    // Keep labels readable when parts bunch up on screen: stack overlapping ones downward.
    const placed: PartAnchor[] = [];
    const fs = parseFloat(getComputedStyle(this.root).fontSize) || 16;
    for (const a of [...anchors].sort((p, q) => p.y - q.y)) {
      if (!a.visible) continue;
      for (const b of placed) if (Math.abs(a.x - b.x) < fs * 10 && a.y - b.y < fs * 7.5) a.y = b.y + fs * 7.5;
      placed.push(a);
    }
    for (const a of anchors) {
      const e = this.partEls.get(a.index);
      if (!e) continue;
      e.style.display = a.visible ? '' : 'none';
      e.style.transform = `translate3d(${a.x.toFixed(1)}px, ${a.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
    }
  }

  /** `clockPhase` is the server's current phase: the countdown is live even while the stage catches up. */
  update(v: TvStateView, remainingMs: number | null, paused: boolean, connected: boolean[], clockPhase: string = v.phase) {
    const c = this.c;
    const combat = v.phase === 'combat_turn' || v.phase === 'turn_climax';
    c.set('phase', v.phase, (p) => (this.root.dataset.phase = p));
    c.set('redline', String(v.in_redline), (r) => this.root.classList.toggle('redline', r === 'true'));

    // --- top bar ---
    const hullPct = v.max_hull > 0 ? (100 * v.hull) / v.max_hull : 100;
    c.set('hull', `${v.hull}/${v.max_hull}`, (t) => {
      this.hullText.textContent = t;
      this.hullFill.style.width = `${Math.max(0, hullPct)}%`;
      this.hullFill.dataset.level = hullPct < 33 ? 'crit' : hullPct < 66 ? 'warn' : 'ok';
    });
    const deficit = Math.max(0, v.incoming_total - v.shield);
    c.set('shield', `${v.shield}/${v.incoming_total}/${v.perfect_block_ready}`, () => {
      const pct = v.incoming_total > 0 ? Math.min(100, (100 * v.shield) / v.incoming_total) : v.shield > 0 ? 100 : 0;
      this.shieldFill.style.width = `${pct}%`;
      this.shieldGauge.classList.toggle('gold', v.perfect_block_ready);
      this.shieldText.innerHTML = v.perfect_block_ready
        ? `<span class="pb">PERFECT BLOCK</span> ${v.shield} ▸ ${v.incoming_total}`
        : v.incoming_total > 0
          ? `${v.shield} ▸ ${v.incoming_total} <span class="def">DEFICIT ${deficit}</span>`
          : `${v.shield}`;
    });
    c.set('heat', `${v.heat}/${v.redline_threshold}`, () => {
      const n = Math.max(v.redline_threshold + 3, v.heat);
      let html = '';
      for (let i = 0; i < n; i++) html += `<i class="${i < v.heat ? 'on' : ''} ${i >= v.redline_threshold ? 'red' : ''} ${i === v.redline_threshold ? 'mark' : ''}"></i>`;
      this.heatSegs.innerHTML = html;
      this.heatText.innerHTML = v.in_redline ? `<span class="rl">REDLINE</span> ${v.heat}` : `${v.heat} / ${v.redline_threshold}`;
      this.heatGauge.classList.toggle('hot', v.in_redline);
    });
    c.set('sync', `${v.sync}/${v.sync_ready}/${v.sync_cascade}`, () => {
      this.syncFill.style.width = `${v.sync}%`;
      this.syncText.textContent = v.sync_ready ? 'READY' : `${v.sync}%${v.sync_cascade ? ' ×1.5' : ''}`;
      this.syncGauge.classList.toggle('ready', v.sync_ready);
    });
    const secs = remainingMs === null ? null : Math.max(0, remainingMs) / 1000;
    c.set('clock', secs === null ? '' : secs.toFixed(1), (t) => {
      this.clock.textContent = t === '' ? '--.-' : t;
      this.clock.classList.toggle('low', secs !== null && secs <= 5 && clockPhase === 'combat_turn');
    });
    const labels: Record<string, string> = { combat_turn: 'BULLET-TIME', turn_climax: 'CLIMAX', card_draft: 'DRAFT', relic_vote: 'RELIC VOTE', hangar: 'FIELD HANGAR', lobby: '', victory: '', defeat: '' };
    c.set('clocklbl', `${paused ? 'PAUSED' : (labels[clockPhase] ?? '')}`, (t) => (this.clockLabel.textContent = t));
    c.set('paused', String(paused), (p) => {
      this.pauseBtn.textContent = p === 'true' ? '▶' : '⏸';
      this.root.classList.toggle('paused', p === 'true');
    });

    // --- enemy header + part labels ---
    const k = v.kaiju;
    c.set('enemy', combat && k ? `${k.id}/${k.core_hp}/${k.core_max}/${k.phase2}/${v.wave}/${v.wave_turn}` : '', (key) => {
      if (!key || !k) {
        this.enemy.innerHTML = '';
        return;
      }
      const pct = Math.max(0, (100 * k.core_hp) / Math.max(1, k.core_max));
      this.enemy.innerHTML = `<div class="who"><small>WAVE ${v.wave + 1} · TURN ${v.wave_turn} · ${esc(k.class.toUpperCase())}</small><h2>${esc(k.name)}${k.phase2 ? ' <span class="p2">PHASE 2</span>' : ''}</h2></div>
        <div class="core"><div class="bar"><i class="fill" style="width:${pct}%"></i>${k.phase2 ? '' : '<em style="left:50%"></em>'}</div><b>CORE ${k.core_hp} / ${k.core_max}</b></div>`;
    });
    const parts = combat && k ? k.parts : [];
    for (const [idx, e] of this.partEls) {
      if (!parts.some((p) => p.index === idx)) {
        e.remove();
        this.partEls.delete(idx);
      }
    }
    for (const p of parts) {
      let e = this.partEls.get(p.index);
      if (!e) {
        e = el('div', 'part', this.parts);
        this.partEls.set(p.index, e);
      }
      const it = p.intent;
      const key = JSON.stringify([p.hp, p.max_hp, p.broken, p.lock_on, p.stagger, p.toppled, p.marked, it]);
      c.set(`part${p.index}`, key, () => {
        e!.className = `part ${p.broken ? 'broken' : ''} ${p.toppled ? 'toppled' : ''} ${it?.charge ? 'charging' : ''}`;
        const chips = [
          p.lock_on > 0 ? `<i class="chip lock">◎ LOCK ×${p.lock_on}</i>` : '',
          p.toppled ? `<i class="chip top">TOPPLED +50%</i>` : p.stagger > 0 ? `<i class="chip stag">STAGGER ${p.stagger}</i>` : '',
          p.marked ? `<i class="chip mark">MARKED</i>` : '',
          p.salvage && !p.broken ? `<i class="chip salv">SALVAGE</i>` : '',
        ].join('');
        let intent = '';
        if (p.broken) intent = `<div class="intent dead">BROKEN</div>`;
        else if (it) {
          const flags = `${it.pierce ? ' <u>PIERCE</u>' : ''}${it.jam_targets.length && !it.jam_cancelled ? ' <u>JAM</u>' : ''}${it.mech_heat ? ` <u>+${it.mech_heat} HEAT</u>` : ''}${it.evaded ? ' <u>EVADED</u>' : ''}`;
          intent = it.charge
            ? `<div class="intent charge">⚡ CHARGING<small>${esc(p.next_intent ?? it.name)}</small></div>`
            : `<div class="intent atk"><b>⚔ ${it.damage}</b><small>${esc(it.name)}${flags}</small></div>`;
        }
        e!.innerHTML = `${intent}<div class="name">${esc(p.name)}</div><div class="bar"><i class="fill" style="width:${(100 * p.hp) / Math.max(1, p.max_hp)}%"></i></div><div class="hp">${p.broken ? '' : `${p.hp} / ${p.max_hp}`}</div><div class="chips">${chips}</div>`;
      });
    }

    // --- roster + relics ---
    c.set('roster', JSON.stringify([v.pilots, connected, v.phase]), () => {
      this.roster.innerHTML = v.pilots
        .map((p) => {
          const st = this.catalog.stations.stations.find((s) => s.id === p.station);
          const done = v.phase === 'combat_turn' ? p.ready : v.phase === 'card_draft' || v.phase === 'relic_vote' || v.phase === 'hangar' ? p.chosen || p.ready : false;
          return `<div class="pilot ${done ? 'done' : ''} ${connected[p.id] === false ? 'off' : ''} ${p.sync_switch ? 'armed' : ''}">
            <b>${esc(p.name)}</b><small>${esc(st?.name ?? '—')}</small>
            ${combat ? `<span class="en">${'●'.repeat(Math.max(0, Math.min(8, p.energy)))}<i>${p.hand_count}🂠</i></span>` : ''}
            ${done ? '<em>READY</em>' : ''}${connected[p.id] === false ? '<em class="lost">OFFLINE</em>' : ''}</div>`;
        })
        .join('');
    });
    c.set('relics', v.relics.join(','), () => {
      this.relics.innerHTML = v.relics.map((id) => `<span>✦ ${esc(this.catalog.relics.relics.find((r) => r.id === id)?.name ?? id)}</span>`).join('');
    });
    c.set('banner', v.sync_ready && combat ? `sync${v.pilots.map((p) => +p.sync_switch).join('')}` : '', (key) => {
      this.banner.classList.toggle('on', key !== '');
      if (key) this.banner.innerHTML = `<b>SYNC READY</b> — every pilot: HOLD TO FIRE <span>${v.pilots.filter((p) => p.sync_switch).length}/${v.pilots.length}</span>`;
    });

    // --- lobby panel ---
    c.set('lobby', v.phase === 'lobby' ? JSON.stringify([v.pilots, v.stations, v.appearance.name, connected, this.joinUrl]) : '', (key) => {
      this.lobby.classList.toggle('on', key !== '');
      if (!key) return;
      const ready = v.pilots.length >= 2 && v.pilots.every((p) => p.station);
      const qr = qrcode(0, 'M');
      qr.addData(this.joinUrl || location.origin);
      qr.make();
      const rows = v.pilots.length
        ? v.pilots
            .map((p) => {
              const st = v.stations.find((s) => s.id === p.station);
              return `<li class="${connected[p.id] === false ? 'off' : ''}"><b>${esc(p.name)}</b><span>${st ? esc(st.name) : 'choosing a station…'}</span></li>`;
            })
            .join('')
        : '<li class="empty">Waiting for pilots — scan to join</li>';
      this.lobby.innerHTML = `<div class="forge"><small>KAIJU / TITAN FORGE</small><h1>${esc(v.appearance.name)}</h1></div>
        <div class="join"><div class="qr">${qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true })}</div>
        <div class="code"><small>ROOM</small><h2>${esc(this.room)}</h2><p>${esc(this.joinUrl.replace(/^https?:\/\//, ''))}</p></div></div>
        <ul class="crew">${rows}</ul>
        <button class="start" data-action="start" ${ready ? '' : 'disabled'}>${ready ? 'LAUNCH  ▶' : v.pilots.length < 2 ? 'NEED 2–6 PILOTS' : 'EVERY PILOT NEEDS A STATION'}</button>
        <p class="hint">Customise your fighter from any phone — it updates here live.</p>`;
      (this.lobby.querySelector('.start') as HTMLButtonElement).onclick = () => this.actions.start();
    });

    // --- between-wave + end panels ---
    const between = v.phase === 'card_draft' || v.phase === 'relic_vote' || v.phase === 'hangar';
    const ended = v.phase === 'victory' || v.phase === 'defeat';
    c.set('phasepanel', between || ended ? JSON.stringify([v.phase, v.pilots.map((p) => [p.chosen, p.ready]), v.relic_offers, v.wave, v.total_turns, v.hull, v.appearance.evolution_tiers, v.appearance.visual_attachments]) : '', (key) => {
      this.phasePanel.classList.toggle('on', key !== '');
      this.phasePanel.classList.toggle('end', ended);
      if (!key) return;
      const ticks = v.pilots.map((p) => `<span class="${p.chosen || p.ready ? 'ok' : ''}">${esc(p.name)} ${p.chosen || p.ready ? '✔' : '…'}</span>`).join('');
      if (v.phase === 'card_draft') {
        this.phasePanel.innerHTML = `<small>WAVE ${v.wave + 1} CLEARED</small><h1>CARD DRAFT</h1><p>Every pilot: pick 1 of 3 station upgrades on your phone.</p><div class="ticks">${ticks}</div>`;
      } else if (v.phase === 'relic_vote') {
        const offers = v.relic_offers.map((r) => `<div class="relic"><h3>${esc(r.name)}</h3><p>${esc(r.text)}</p><b>${'▮'.repeat(r.votes)}${r.votes ? ` ${r.votes}` : ''}</b></div>`).join('');
        this.phasePanel.innerHTML = `<small>SALVAGE RECOVERED</small><h1>CREW RELIC VOTE</h1><div class="relicrow">${offers}</div><p>The winner bolts onto your fighter.</p><div class="ticks">${ticks}</div>`;
      } else if (v.phase === 'hangar') {
        const evo = v.appearance.evolution_tiers.map((id) => this.catalog.cosmetics.evolution_tiers.find((e) => e.id === id)?.name ?? id);
        this.phasePanel.innerHTML = `<small>90s PIT STOP</small><h1>FIELD HANGAR</h1><p>Repair · Upgrade a card · Draft a bonus card — and evolve your fighter.</p>${evo.length ? `<p class="evo">EVOLVED: ${evo.map(esc).join(' · ')}</p>` : ''}<div class="ticks">${ticks}</div>`;
      } else {
        const win = v.phase === 'victory';
        this.phasePanel.innerHTML = `<small>${win ? 'CATEGORY-5 APEX DOWN' : 'HULL BREACH'}</small><h1 class="${win ? 'win' : 'lose'}">${win ? 'VICTORY' : 'DEFEAT'}</h1><p>${esc(v.appearance.name)} · ${v.total_turns} turns · hull ${Math.max(0, v.hull)}/${v.max_hull} · reached wave ${v.wave + 1}</p><p><a href="/">New room</a></p>`;
      }
    });
  }
}
