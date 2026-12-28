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

const SVG_NS = 'http://www.w3.org/2000/svg';
function svg<K extends keyof SVGElementTagNameMap>(tag: K, cls: string, parent?: Element): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG_NS, tag);
  e.setAttribute('class', cls);
  parent?.appendChild(e);
  return e;
}

/** Outlined display text: `.ol` paints an ink-stroked copy of `data-t` behind the fill. */
const ol = (tag: string, cls: string, text: string) => `<${tag} class="${cls} ol" data-t="${esc(text)}">${esc(text)}</${tag}>`;

const ICON = {
  pause: '<svg viewBox="0 0 16 16"><rect x="3" y="2" width="4" height="12"/><rect x="9" y="2" width="4" height="12"/></svg>',
  play: '<svg viewBox="0 0 16 16"><path d="M4 2l10 6-10 6z"/></svg>',
  sound: '<svg viewBox="0 0 16 16"><path d="M1 5.5h3l4-3.5v12l-4-3.5H1z"/><path d="M10 5l1-1q2 2 2 4t-2 4l-1-1q1.5-1.5 1.5-3T10 5z"/></svg>',
  muted: '<svg viewBox="0 0 16 16"><path d="M1 5.5h3l4-3.5v12l-4-3.5H1z"/><path d="M10 6l1-1 1.5 1.5L14 5l1 1-1.5 1.5L15 9l-1 1-1.5-1.5L11 10l-1-1 1.5-1.5z"/></svg>',
};

/** Writes only when the value changed, so calling every frame is cheap. */
class Cache {
  private last = new Map<string, string>();
  set(key: string, value: string, apply: (v: string) => void) {
    if (this.last.get(key) === value) return;
    this.last.set(key, value);
    apply(value);
  }
  drop(key: string) {
    this.last.delete(key);
  }
}

export interface HudActions {
  start(): void;
  pause(): void;
  mute(): void;
  volume(kind: 'music' | 'sfx', v: number): void;
  skip(): void;
}

/** Screen-pixel position of a Kaiju part's 3D pin. */
export interface PartAnchor {
  index: number;
  x: number;
  y: number;
  visible: boolean;
}

export type HudLayout = 'battle' | 'bay';
export type StampKind = 'impact' | 'crit' | 'parry' | 'redline' | 'sync';

interface PartEls {
  card: HTMLElement;
  line: SVGGElement;
  under: SVGPolylineElement;
  over: SVGPolylineElement;
  glow: SVGPolygonElement;
  pin: SVGPolygonElement;
}

const STAMP_MS = 1100;

export class Hud {
  readonly root: HTMLElement;
  private c = new Cache();
  private hullGauge: HTMLElement;
  private hullFill: HTMLElement;
  private hullText: HTMLElement;
  private shieldFill: HTMLElement;
  private shieldText: HTMLElement;
  private shieldLabel: HTMLElement;
  private shieldGauge: HTMLElement;
  private heatSegs: HTMLElement;
  private heatText: HTMLElement;
  private heatLabel: HTMLElement;
  private heatGauge: HTMLElement;
  private syncFill: HTMLElement;
  private syncText: HTMLElement;
  private syncGauge: HTMLElement;
  private clock: HTMLElement;
  private clockLabel: HTMLElement;
  private wave: HTMLElement;
  private core: HTMLElement;
  private syncStrip: HTMLElement;
  private stagedChip: HTMLElement;
  private parts: HTMLElement;
  private leaders: SVGSVGElement;
  private partEls = new Map<number, PartEls>();
  private feedEl: HTMLElement;
  private roster: HTMLElement;
  private relics: HTMLElement;
  private lobby: HTMLElement;
  private phasePanel: HTMLElement;
  private titleEl: HTMLElement;
  private stampRail: HTMLElement;
  private flashEl: HTMLElement;
  private hoverBox: HTMLElement;
  private hoverEls = new Map<number, HTMLElement>();
  private splashEl: HTMLElement;
  private popups: HTMLElement;
  private muteBtn: HTMLButtonElement;
  private pauseBtn: HTMLButtonElement;
  private soundHint: HTMLElement;
  private soundPop: HTMLElement;
  private muteAll: HTMLButtonElement;
  private sliders = {} as Record<'music' | 'sfx', { input: HTMLInputElement; out: HTMLElement }>;
  private loading: HTMLElement;
  private joinUrl = '';
  private titleTimer = 0;
  private stampQueue: { text: string; sub: string; kind: StampKind }[] = [];
  private stampBusy = false;

  constructor(parent: HTMLElement, private catalog: Catalog, private room: string, private actions: HudActions) {
    const root = (this.root = el('div', 'hud', parent));
    root.dataset.layout = 'bay';
    window.addEventListener('resize', this.onResize);

    this.leaders = svg('svg', 'leaders', root);
    this.popups = el('div', 'popups', root);
    this.hoverBox = el('div', 'hovers', root);

    // --- top band: [wave / core] [clock] [hull shield heat sync] ---
    const top = el('div', 'topbar', root);
    const tl = el('div', 'strip tl', top);
    this.wave = el('div', 'wave', tl);
    this.core = el('div', 'core', tl);
    const clockBox = el('div', 'strip clockbox', top);
    this.clock = el('div', 'clock', clockBox);
    this.clockLabel = el('div', 'clocklbl', clockBox, '');
    const tr = el('div', 'strip tr', top);
    const gauge = (cls: string, label: string, inner: string) => el('div', `g ${cls}`, tr, `<span class="lbl">${label}</span><div class="track">${inner}</div><b class="val num"></b>`);
    this.hullGauge = gauge('hull', 'HULL', `<div class="bar"><i class="fill"></i></div><em style="left:66.667%"></em><em style="left:33.333%"></em>`);
    this.hullFill = this.hullGauge.querySelector('.fill')!;
    this.hullText = this.hullGauge.querySelector('.val')!;
    this.shieldGauge = gauge('shield', 'SHIELD', `<div class="bar"><i class="fill"></i></div>`);
    this.shieldFill = this.shieldGauge.querySelector('.fill')!;
    this.shieldText = this.shieldGauge.querySelector('.val')!;
    this.shieldLabel = this.shieldGauge.querySelector('.lbl')!;
    this.heatGauge = gauge('heat', 'HEAT', `<div class="segs"></div>`);
    this.heatSegs = this.heatGauge.querySelector('.segs')!;
    this.heatText = this.heatGauge.querySelector('.val')!;
    this.heatLabel = this.heatGauge.querySelector('.lbl')!;
    this.syncGauge = gauge('sync', 'SYNC', `<div class="bar"><i class="fill"></i></div>`);
    this.syncFill = this.syncGauge.querySelector('.fill')!;
    this.syncText = this.syncGauge.querySelector('.val')!;

    // --- one command rail under the top band ---
    const rail = el('div', 'subrail', root);
    this.syncStrip = el('div', 'syncstrip', rail);
    this.stagedChip = el('div', 'staged', rail);

    this.parts = el('div', 'parts', root);
    this.relics = el('div', 'relics', root);
    this.feedEl = el('div', 'feed', root);
    this.roster = el('div', 'roster', root);
    this.loading = el('div', 'loading', root);
    this.titleEl = el('div', 'title', root);
    this.stampRail = el('div', 'stamps', root);
    this.flashEl = el('div', 'flash', root);
    this.splashEl = el('div', 'splash', root);

    const bay = el('div', 'bay', root);
    this.lobby = el('div', 'panel lobby', bay);
    this.phasePanel = el('div', 'panel phase', bay);

    const controls = el('div', 'controls', root);
    this.soundHint = el('div', 'soundhint', controls, 'click anywhere for sound');
    this.pauseBtn = el('button', 'ctl', controls, ICON.pause);
    this.pauseBtn.title = 'Pause / resume the turn timer (P)';
    this.pauseBtn.onclick = () => this.actions.pause();
    this.muteBtn = el('button', 'ctl mute', controls, ICON.sound);
    this.muteBtn.title = 'Sound (M mutes)';
    this.muteBtn.dataset.action = 'sound';
    const pop = (this.soundPop = el('div', 'soundpop', controls));
    this.muteAll = el('button', 'muteall', pop, 'Mute all');
    this.muteAll.dataset.action = 'mute';
    this.muteAll.onclick = () => this.actions.mute();
    for (const [kind, label] of [['music', 'Music'], ['sfx', 'SFX']] as const) {
      const row = el('label', 'vol', pop);
      el('span', '', row, label);
      const input = el('input', '', row) as HTMLInputElement;
      Object.assign(input, { type: 'range', min: '0', max: '100', step: '1' });
      input.dataset.volume = kind;
      const out = el('b', '', row);
      input.oninput = () => {
        out.textContent = `${input.value}%`;
        this.actions.volume(kind, +input.value / 100);
      };
      // The TV's own shortcuts (P, N, Enter…) must not fire while a slider has focus, and vice versa.
      input.onchange = () => input.blur();
      this.sliders[kind] = { input, out };
    }
    this.muteBtn.onclick = () => this.soundPop.classList.toggle('on');
    window.addEventListener('pointerdown', (e) => {
      if (!controls.contains(e.target as Node)) this.soundPop.classList.remove('on');
    });
    this.renderClock('');
  }

  private onResize = () => (this.geo = null);

  setJoinUrl(url: string) {
    this.joinUrl = url;
  }
  setMuted(muted: boolean) {
    this.muteBtn.innerHTML = muted ? ICON.muted : ICON.sound;
    this.muteBtn.classList.toggle('off', muted);
    this.muteAll.classList.toggle('off', muted);
    this.muteAll.textContent = muted ? 'Unmute' : 'Mute all';
  }
  setVolumes(music: number, sfx: number) {
    for (const [k, v] of [['music', music], ['sfx', sfx]] as const) {
      this.sliders[k].input.value = String(Math.round(v * 100));
      this.sliders[k].out.textContent = `${Math.round(v * 100)}%`;
    }
  }
  setSoundHint(show: boolean) {
    this.soundHint.style.display = show ? '' : 'none';
  }
  /**
   * Wave deployment splash: a full-frame graphic card that covers the stage while a wave's models
   * load and compile. `null` lifts it. `progress` (0..1) drives the loading rule under the title.
   */
  splash(head: { kicker: string; name: string; tag: string } | null, progress = 0) {
    const key = head ? `${head.kicker}|${head.name}|${head.tag}` : '';
    this.c.set('splash', key, () => {
      this.splashEl.classList.toggle('on', !!head);
      if (!head) return;
      this.splashEl.innerHTML = `<div class="slab"><div class="kick">${esc(head.kicker)}</div>${ol('h1', '', head.name)}<span class="plate">${esc(head.tag)}</span><div class="rule"><i></i></div><small>DEPLOYING</small></div>`;
    });
    if (head) this.c.set('splashp', progress.toFixed(2), (v) => (this.splashEl.querySelector<HTMLElement>('.rule i')!.style.transform = `scaleX(${v})`));
    else this.c.drop('splashp');
  }

  setLoading(text: string | null) {
    this.c.set('loading', text ?? '', (v) => {
      this.loading.textContent = v;
      this.loading.classList.toggle('on', v !== '');
    });
  }

  /** `'battle'`: combat frame. `'bay'`: fighter on the left 66%, every panel docked in the right 34% column. */
  setLayout(mode: HudLayout) {
    if (this.root.dataset.layout !== mode) this.root.dataset.layout = mode;
    this.geo = null;
  }

  /** "N ATTACKS STAGED" chip beside the clock rail; hidden at 0. */
  setStaged(count: number) {
    const n = Math.max(0, Math.floor(count) || 0);
    this.c.set('staged', String(n), () => {
      this.stagedChip.classList.toggle('on', n > 0);
      this.stagedChip.innerHTML = `<b class="num">${n}</b> ATTACK${n === 1 ? '' : 'S'} STAGED`;
    });
  }

  feed(html: string, cls = '') {
    const row = el('div', `row ${cls}`, undefined, html);
    this.feedEl.prepend(row);
    while (this.feedEl.children.length > 5) this.feedEl.lastChild!.remove();
    setTimeout(() => row.classList.add('old'), 6000);
  }

  popup(x: number, y: number, text: string, cls: string) {
    const p = el('div', `popup ol ${cls}`, this.popups, esc(text));
    p.dataset.t = text;
    p.style.left = `${x + (Math.random() - 0.5) * 40}px`;
    p.style.top = `${y + (Math.random() - 0.5) * 24}px`;
    p.addEventListener('animationend', () => p.remove());
  }

  /** Title card (wave intro etc.). Lives in its own zone left of the stamp rail, so the two never overlap. */
  title(big: string, small = '', ms = 2600, cls = '') {
    // Sync readiness has exactly one surface: the command strip under the top band.
    if (big.trim().toUpperCase() === 'SYNC READY') return;
    this.titleEl.className = `title ${cls}`;
    this.titleEl.innerHTML = `<div class="card">${ol('h1', '', big)}<span class="plate">${esc(small)}</span></div>`;
    this.fit(this.titleEl.firstElementChild as HTMLElement, this.titleEl, 0.052);
    void this.titleEl.offsetWidth;
    this.titleEl.classList.add('on');
    clearTimeout(this.titleTimer);
    this.titleTimer = window.setTimeout(() => this.titleEl.classList.remove('on'), ms);
  }

  /** Queues a comic stamp on the single stamp rail. Stamps play one at a time and never overlap. */
  stamp(text: string, sub = '', kind: StampKind = 'impact') {
    this.stampQueue.push({ text, sub, kind });
    if (this.stampQueue.length > 6) this.stampQueue.splice(0, this.stampQueue.length - 6);
    if (!this.stampBusy) this.nextStamp();
  }

  private nextStamp() {
    const s = this.stampQueue.shift();
    if (!s) {
      this.stampBusy = false;
      return;
    }
    this.stampBusy = true;
    const ms = Math.max(520, STAMP_MS - 240 * this.stampQueue.length);
    // "IMPACT: PART BREAK!" reads as two stacked lines.
    const lines = s.text.split(/(?<=:)\s+/).map((l) => ol('div', 'l', l)).join('');
    const e = el('div', `stamp ${s.kind}`, this.stampRail, `${lines}<span class="plate">${esc(s.sub)}</span>`);
    e.style.animationDuration = `${ms}ms`;
    this.fit(e, this.stampRail, 0.105);
    window.setTimeout(() => {
      e.remove();
      this.nextStamp();
    }, ms);
  }

  /** Shrinks a tilted block until it sits fully inside its zone (`tilt` = sin of the rotation). */
  private fit(e: HTMLElement, box: HTMLElement, tilt: number) {
    e.style.fontSize = '';
    const w = e.offsetWidth;
    const h = e.offsetHeight;
    if (!w || !h) return;
    const k = Math.min(1, box.clientWidth / (w + h * tilt), box.clientHeight / (h + w * tilt));
    if (k < 1) e.style.fontSize = `${(k * 0.98).toFixed(3)}em`;
  }

  /** Never a white-out: a tinted edge vignette capped at 18% opacity. */
  flash(color: string, ms = 400) {
    const f = this.flashEl;
    f.style.transition = 'none';
    f.style.color = color;
    f.style.opacity = '0.18';
    void f.offsetWidth;
    f.style.transition = `opacity ${ms}ms ease-out`;
    f.style.opacity = '0';
  }

  /** Draws the leader line from each part card (right margin stack) to its 3D pin. */
  private geo: { fs: number; cards: Map<number, { cx: number; cy: number }> } | null = null;

  /**
   * Live target pings: one station-coloured diamond reticle per pilot, pulsing on the part that
   * pilot is aiming a card at. Pilots aiming at the same part get nested rings.
   */
  setHovers(list: { pilot: number; name: string; color: string; x: number; y: number }[]) {
    const seen = new Set<number>();
    const rank = new Map<string, number>();
    for (const h of list) {
      seen.add(h.pilot);
      let e = this.hoverEls.get(h.pilot);
      if (!e) {
        e = el('div', 'hover', this.hoverBox, '<i></i><b></b>');
        this.hoverEls.set(h.pilot, e);
      }
      const spot = `${Math.round(h.x / 6)},${Math.round(h.y / 6)}`;
      const n = rank.get(spot) ?? 0;
      rank.set(spot, n + 1);
      this.c.set(`hover${h.pilot}`, `${Math.round(h.x)}|${Math.round(h.y)}|${h.color}|${h.name}|${n}`, () => {
        e!.style.transform = `translate(${Math.round(h.x)}px, ${Math.round(h.y)}px)`;
        e!.style.setProperty('--c', h.color);
        e!.style.setProperty('--k', String(1 + n * 0.42));
        e!.querySelector('b')!.textContent = h.name;
        (e!.querySelector('b') as HTMLElement).style.top = `${1.5 + n * 1.25}em`;
      });
    }
    for (const [pilot, e] of this.hoverEls) {
      if (seen.has(pilot)) continue;
      e.remove();
      this.hoverEls.delete(pilot);
      this.c.drop(`hover${pilot}`);
    }
  }

  placeParts(anchors: PartAnchor[]) {
    if (!this.partEls.size) return;
    // Measuring forces a layout, so it only happens after something that can move the cards.
    if (!this.geo) {
      const rr = this.root.getBoundingClientRect();
      const cards = new Map<number, { cx: number; cy: number }>();
      for (const [idx, pe] of this.partEls) {
        const r = pe.card.getBoundingClientRect();
        cards.set(idx, { cx: Math.round(r.left - rr.left), cy: Math.round(r.top - rr.top + r.height / 2) + 0.5 });
      }
      this.geo = { fs: parseFloat(getComputedStyle(this.root).fontSize) || 16, cards };
    }
    const fs = this.geo.fs;
    const d = Math.max(4, fs * 0.36);
    for (const [idx, pe] of this.partEls) {
      const a = anchors.find((q) => q.index === idx);
      const at = this.geo.cards.get(idx);
      if (!a || !a.visible || !at) {
        this.c.set(`line${idx}`, '', () => (pe.line.style.display = 'none'));
        continue;
      }
      const { cx, cy } = at;
      const ax = Math.round(a.x) + 0.5;
      const ay = Math.round(a.y) + 0.5;
      const bx = cx - Math.round(fs * 1.4);
      const pts = ax < bx ? `${cx},${cy} ${bx},${cy} ${ax},${ay}` : `${cx},${cy} ${ax},${ay}`;
      this.c.set(`line${idx}`, pts, () => {
        pe.line.style.display = '';
        pe.under.setAttribute('points', pts);
        pe.over.setAttribute('points', pts);
        const diamond = (k: number) => `${ax},${ay - k} ${ax + k},${ay} ${ax},${ay + k} ${ax - k},${ay}`;
        pe.glow.setAttribute('points', diamond(d * 1.9));
        pe.pin.setAttribute('points', diamond(d));
      });
    }
  }

  private renderClock(t: string) {
    const chars = t === '' ? '--.-' : t;
    this.clock.innerHTML = [...chars].map((ch) => `<i${ch === '.' ? ' class="dot"' : ''}>${ch}</i>`).join('') + '<i class="s">s</i>';
  }

  /** `clockPhase` is the server's current phase: the countdown is live even while the stage catches up. */
  update(v: TvStateView, remainingMs: number | null, paused: boolean, connected: boolean[], clockPhase: string = v.phase) {
    const c = this.c;
    const combat = v.phase === 'combat_turn' || v.phase === 'turn_climax';
    c.set('phase', v.phase, (p) => {
      this.root.dataset.phase = p;
      this.setLayout(combat ? 'battle' : 'bay');
    });
    c.set('redline', String(v.in_redline && combat), (r) => this.root.classList.toggle('redline', r === 'true'));

    // --- top band, right: hull / shield / heat / sync ---
    const hullPct = v.max_hull > 0 ? (100 * v.hull) / v.max_hull : 100;
    c.set('hull', `${v.hull}/${v.max_hull}`, () => {
      const level = hullPct < 33 ? 'crit' : hullPct < 66 ? 'warn' : 'ok';
      this.hullText.innerHTML = `${Math.max(0, v.hull)}<small>/${v.max_hull}</small>`;
      this.hullFill.style.width = `${Math.max(0, Math.min(100, hullPct))}%`;
      this.hullFill.dataset.level = level;
      this.hullGauge.dataset.level = level;
    });
    const deficit = Math.max(0, v.incoming_total - v.shield);
    c.set('shield', `${v.shield}/${v.incoming_total}/${v.perfect_block_ready}`, () => {
      const pct = v.incoming_total > 0 ? Math.min(100, (100 * v.shield) / v.incoming_total) : v.shield > 0 ? 100 : 0;
      this.shieldFill.style.width = `${v.perfect_block_ready ? 100 : pct}%`;
      this.shieldGauge.classList.toggle('gold', v.perfect_block_ready);
      this.shieldLabel.textContent = v.perfect_block_ready ? 'PERFECT' : 'SHIELD';
      this.shieldText.innerHTML =
        v.incoming_total > 0 ? `${v.shield}<small> vs </small>${v.incoming_total}${deficit > 0 && !v.perfect_block_ready ? `<span class="def">−${deficit}</span>` : ''}` : `${v.shield}`;
    });
    c.set('heat', `${v.heat}/${v.redline_threshold}/${v.in_redline}`, () => {
      const n = Math.max(v.redline_threshold + 3, v.heat);
      let html = '';
      for (let i = 0; i < n; i++) html += `<i class="${i < v.heat ? 'on' : ''} ${i >= v.redline_threshold ? 'red' : ''} ${i === v.redline_threshold ? 'mark' : ''}"></i>`;
      this.heatSegs.innerHTML = html;
      this.heatLabel.textContent = v.in_redline ? 'REDLINE' : 'HEAT';
      this.heatText.innerHTML = `${v.heat}<small>/${v.redline_threshold}</small>`;
      this.heatGauge.classList.toggle('hot', v.in_redline);
    });
    c.set('sync', `${v.sync}/${v.sync_ready}/${v.sync_cascade}`, () => {
      this.syncFill.style.width = `${Math.max(0, Math.min(100, v.sync))}%`;
      this.syncText.innerHTML = v.sync_ready ? 'READY' : `${v.sync}%${v.sync_cascade ? '<small> ×1.5</small>' : ''}`;
      this.syncGauge.classList.toggle('ready', v.sync_ready);
    });

    // --- top band, centre: clock ---
    const secs = remainingMs === null ? null : Math.max(0, remainingMs) / 1000;
    c.set('clock', secs === null ? '' : secs.toFixed(1), (t) => this.renderClock(t));
    c.set('clocklow', String(secs !== null && secs <= 5 && clockPhase === 'combat_turn'), (l) => this.clock.classList.toggle('low', l === 'true'));
    const labels: Record<string, string> = { combat_turn: 'BULLET-TIME', turn_climax: 'CLIMAX', card_draft: 'DRAFT', relic_vote: 'RELIC VOTE', hangar: 'FIELD HANGAR', lobby: '', victory: '', defeat: '' };
    c.set('clocklbl', `${paused ? 'PAUSED' : (labels[clockPhase] ?? '')}`, (t) => (this.clockLabel.textContent = t));
    c.set('paused', String(paused), (p) => {
      this.pauseBtn.innerHTML = p === 'true' ? ICON.play : ICON.pause;
      this.root.classList.toggle('paused', p === 'true');
    });

    // --- top band, left: wave / kaiju / class + core ---
    const k = v.kaiju;
    const waveKey = combat
      ? k
        ? `k/${k.id}/${k.name}/${k.class}/${k.core_hp}/${k.core_max}/${k.phase2}/${v.wave}/${v.wave_turn}`
        : `w/${v.wave}`
      : `${v.phase}/${v.wave}/${v.appearance.name}`;
    c.set('wave', waveKey, () => {
      if (combat && k) {
        const pct = Math.max(0, Math.min(100, (100 * k.core_hp) / Math.max(1, k.core_max)));
        this.wave.textContent = `WAVE ${v.wave + 1}: ${k.name} — ${k.class}`;
        this.core.innerHTML = `<span class="lbl">CORE</span><div class="track"><div class="bar"><i class="fill" style="width:${pct}%;background:var(--danger)"></i></div>${k.phase2 ? '' : '<em style="left:50%"></em>'}</div>
          <b class="val num" style="min-width:0">${Math.max(0, k.core_hp)}<small>/${k.core_max}</small></b>${k.phase2 ? '<span class="p2">PHASE 2</span>' : ''}<span class="turn">TURN ${v.wave_turn}</span>`;
        return;
      }
      const heads: Record<string, string> = { card_draft: `WAVE ${v.wave + 1} CLEARED — CARD DRAFT`, relic_vote: 'SALVAGE RECOVERED — RELIC VOTE', hangar: 'FIELD HANGAR — PIT STOP' };
      this.wave.textContent = heads[v.phase] ?? `WAVE ${v.wave + 1}`;
      this.core.innerHTML = `<span class="sub">${esc(v.appearance.name)}</span>`;
    });

    // --- command rail: the one and only SYNC READY surface ---
    c.set('syncstrip', v.sync_ready && combat ? `sync${v.pilots.map((p) => +p.sync_switch).join('')}` : '', (key) => {
      this.syncStrip.classList.toggle('on', key !== '');
      if (key) this.syncStrip.innerHTML = `SYNC READY — HOLD TO FIRE <span class="num">${v.pilots.filter((p) => p.sync_switch).length}/${v.pilots.length}</span>`;
    });

    // --- part cards (stable order by part index) ---
    const parts = combat && k ? [...k.parts].sort((a, b) => a.index - b.index) : [];
    for (const [idx, pe] of this.partEls) {
      if (!parts.some((p) => p.index === idx)) {
        pe.card.remove();
        pe.line.remove();
        this.partEls.delete(idx);
        this.geo = null;
        c.drop(`part${idx}`);
        c.drop(`line${idx}`);
      }
    }
    for (const p of parts) {
      let pe = this.partEls.get(p.index);
      if (!pe) {
        const card = el('div', 'part');
        card.style.order = String(p.index);
        this.parts.appendChild(card);
        const line = svg('g', '', this.leaders);
        line.style.display = 'none';
        pe = { card, line, under: svg('polyline', 'ul', line), over: svg('polyline', 'ln', line), glow: svg('polygon', 'glow', line), pin: svg('polygon', 'pin', line) };
        this.partEls.set(p.index, pe);
        this.geo = null;
      }
      const it = p.intent;
      const key = JSON.stringify([p.name, p.hp, p.max_hp, p.broken, p.lock_on, p.stagger, p.toppled, p.marked, p.salvage, p.next_intent, it]);
      c.set(`part${p.index}`, key, () => {
        const state = p.broken ? 'broken' : p.toppled ? 'toppled' : it?.charge ? 'charging' : it ? 'atk' : '';
        this.geo = null;
        pe!.card.className = `part ${state}`;
        pe!.line.setAttribute('class', state);
        const tags: string[] = [];
        if (p.broken) tags.push('<i class="tag dead">BROKEN</i>');
        else if (it) {
          if (it.charge) tags.push(`<i class="tag chg">CHARGING</i><i class="tag iname">${esc(p.next_intent ?? it.name)}</i>`);
          else tags.push(`<i class="tag dmg">⚔ ${it.damage}</i><i class="tag iname">${esc(it.name)}</i>`);
          if (it.pierce) tags.push('<i class="tag flag">PIERCE</i>');
          if (it.jam_targets.length && !it.jam_cancelled) tags.push('<i class="tag flag">JAM</i>');
          if (it.mech_heat) tags.push(`<i class="tag flag">+${it.mech_heat} HEAT</i>`);
          if (it.evaded) tags.push('<i class="tag lock">EVADED</i>');
        }
        if (!p.broken) {
          if (p.lock_on > 0) tags.push(`<i class="tag lock">LOCK ×${p.lock_on}</i>`);
          if (p.toppled) tags.push('<i class="tag tp">TOPPLED +50%</i>');
          else if (p.stagger > 0) tags.push(`<i class="tag stag">STAGGER ${p.stagger}</i>`);
          if (p.marked) tags.push('<i class="tag mark">MARKED</i>');
          if (p.salvage) tags.push('<i class="tag salv">SALVAGE</i>');
        }
        const pct = Math.max(0, Math.min(100, (100 * p.hp) / Math.max(1, p.max_hp)));
        pe!.card.innerHTML = `<div class="hd"><span class="name">${esc(p.name)}</span><b class="hp num">${p.broken ? '0' : p.hp}<small>/${p.max_hp}</small></b></div>
          <div class="pbar"><i class="fill" style="width:${pct}%"></i></div><div class="tags">${tags.join('')}</div>`;
      });
    }

    // --- pilot strip + relics ---
    c.set('roster', JSON.stringify([v.pilots, connected, v.phase]), () => {
      this.roster.style.setProperty('--n', String(Math.max(1, v.pilots.length)));
      this.roster.innerHTML = v.pilots
        .map((p) => {
          const st = this.catalog.stations.stations.find((s) => s.id === p.station);
          const off = connected[p.id] === false;
          const done = v.phase === 'combat_turn' ? p.ready : v.phase === 'card_draft' || v.phase === 'relic_vote' || v.phase === 'hangar' ? p.chosen || p.ready : false;
          const energy = Math.max(0, Math.min(8, p.energy));
          const status = combat
            ? `<span class="pips">${'<i></i>'.repeat(energy)}</span><span class="hand num">${p.hand_count}</span>`
            : `<span class="wait">${esc(st?.name ?? 'no station')}</span>`;
          const flag = off ? '<em class="lost">OFFLINE</em>' : p.sync_switch && combat ? '<em class="arm">SYNC ARMED</em>' : done ? '<em>READY</em>' : '';
          return `<div class="pilot ${done ? 'done' : ''} ${off ? 'off' : ''} ${p.sync_switch && combat ? 'armed' : ''}">
            <div class="who">${esc(p.name)}${combat ? ` <span>— ${esc(st?.name ?? 'no station')}</span>` : ''}</div><div class="st">${status}${flag}</div></div>`;
        })
        .join('');
    });
    c.set('relics', v.relics.join(','), () => {
      this.relics.innerHTML = v.relics.map((id) => `<span>${esc(this.catalog.relics.relics.find((r) => r.id === id)?.name ?? id)}</span>`).join('');
    });

    // --- bay column: lobby ---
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
              return `<li class="${connected[p.id] === false ? 'off' : ''} ${st ? 'set' : ''}"><b>${esc(p.name)}</b><span>${st ? esc(st.name) : 'choosing…'}</span></li>`;
            })
            .join('')
        : '<li class="empty">Waiting for pilots — scan to join</li>';
      this.lobby.innerHTML = `<div class="kick">KAIJU CREW / TITAN FORGE</div><h1>${esc(v.appearance.name)}</h1>
        <div class="join"><div class="qr">${qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true })}</div>
        <div class="code"><div class="kick">ROOM</div><h2>${esc(this.room)}</h2><p>${esc(this.joinUrl.replace(/^https?:\/\//, ''))}</p></div></div>
        <ul class="crew">${rows}</ul>
        <button class="start" data-action="start" ${ready ? '' : 'disabled'}>${ready ? 'LAUNCH  ▶' : v.pilots.length < 2 ? 'NEED 2–6 PILOTS' : 'EVERY PILOT NEEDS A STATION'}</button>
        <p class="hint">Customise your fighter from any phone — it updates here live.</p>`;
      (this.lobby.querySelector('.start') as HTMLButtonElement).onclick = () => this.actions.start();
    });

    // --- bay column: between-wave + end panels ---
    // Strictly state-driven: once the server is in combat these panels are gone, even if the
    // choreography queue (and so the displayed view) has not caught up yet.
    const live = clockPhase === 'combat_turn' || clockPhase === 'turn_climax';
    const between = !live && (v.phase === 'card_draft' || v.phase === 'relic_vote' || v.phase === 'hangar');
    const ended = v.phase === 'victory' || v.phase === 'defeat';
    c.set('phasepanel', between || ended ? JSON.stringify([v.phase, v.pilots.map((p) => [p.name, p.chosen, p.ready]), v.relic_offers, v.wave, v.total_turns, v.hull, v.max_hull, v.appearance.name, v.appearance.evolution_tiers, v.appearance.visual_attachments, v.relics.length]) : '', (key) => {
      this.phasePanel.classList.toggle('on', key !== '');
      this.phasePanel.classList.toggle('end', ended);
      if (!key) return;
      const ticks = `<div class="ticks">${v.pilots.map((p) => `<span class="${p.chosen || p.ready ? 'ok' : ''}"><b>${esc(p.name)}</b><i>${p.chosen || p.ready ? 'LOCKED IN' : 'choosing…'}</i></span>`).join('')}</div>`;
      if (v.phase === 'card_draft') {
        this.phasePanel.innerHTML = `<div class="kick">WAVE ${v.wave + 1} CLEARED</div><h1>CARD DRAFT</h1><p>Every pilot: pick 1 of 3 station upgrades on your phone.</p>${ticks}`;
      } else if (v.phase === 'relic_vote') {
        const offers = v.relic_offers
          .map((r) => `<div class="relic"><h3><span>${esc(r.name)}</span>${r.votes ? `<b>${r.votes}</b>` : ''}</h3><p>${esc(r.text)}</p>${r.votes ? `<div class="votes">${'<i></i>'.repeat(r.votes)}</div>` : ''}</div>`)
          .join('');
        this.phasePanel.innerHTML = `<div class="kick">SALVAGE RECOVERED</div><h1>CREW RELIC VOTE</h1><div class="relicrow">${offers}</div><p>The winner bolts onto your fighter.</p>${ticks}`;
      } else if (v.phase === 'hangar') {
        const evo = v.appearance.evolution_tiers.map((id) => this.catalog.cosmetics.evolution_tiers.find((e) => e.id === id)?.name ?? id);
        this.phasePanel.innerHTML = `<div class="kick">90s PIT STOP</div><h1>FIELD HANGAR</h1><p>Repair · Upgrade a card · Draft a bonus card — and evolve your fighter.</p>${evo.length ? `<p class="evo">EVOLVED: ${evo.map(esc).join(' · ')}</p>` : ''}${ticks}`;
      } else {
        const win = v.phase === 'victory';
        this.phasePanel.innerHTML = `<div class="kick">${win ? 'CATEGORY-5 APEX DOWN' : 'HULL BREACH'}</div><h1 class="${win ? 'win' : 'lose'}">${win ? 'VICTORY!' : 'DEFEAT'}</h1><p>${esc(v.appearance.name)}</p>
          <div class="stats"><div><small>TURNS</small><b class="num">${v.total_turns}</b></div><div><small>HULL</small><b class="num">${Math.max(0, v.hull)}/${v.max_hull}</b></div><div><small>REACHED WAVE</small><b class="num">${v.wave + 1}</b></div><div><small>RELICS</small><b class="num">${v.relics.length}</b></div></div>
          <p><a href="/">New room</a></p>`;
      }
    });
  }
}
