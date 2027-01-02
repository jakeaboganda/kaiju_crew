import { BossBar, waitingLife } from './bossbar';
import { CutIn } from './cutin';
import qrcode from 'qrcode-generator';
import type { BucketView, Catalog, CannonView, CrewView, TimerView, TvStateView } from '../shared/protocol';
import { LOCK_SVG, SYMBOL_COLOR, SYMBOL_NAME, installPrism, symbolSvg } from '../shared/symbols';
import { faceHtml, mechSvg } from '../shared/pilots';
import { HelmetRack } from './helmets';
import { STRAIN, modifier, stageLabel } from '../shared/war';
import { crisis, isSim, livery, wears, targetOrder, targetTitle } from '../shared/words';
import { HEART, heartsHtml } from '../shared/hearts';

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

/** Display text with a soft dark halo (`.ol`), readable over the fight. */
const ol = (tag: string, cls: string, text: string, sized = false) => `<${tag} class="${cls} ol" data-t="${esc(text)}"${sized ? ` style="--len:${text.length}"` : ''}>${esc(text)}</${tag}>`;

const ICON = {
  pause: '<svg viewBox="0 0 16 16"><rect x="3" y="2" width="4" height="12"/><rect x="9" y="2" width="4" height="12"/></svg>',
  play: '<svg viewBox="0 0 16 16"><path d="M4 2l10 6-10 6z"/></svg>',
  sound: '<svg viewBox="0 0 16 16"><path d="M1 5.5h3l4-3.5v12l-4-3.5H1z"/><path d="M10 5l1-1q2 2 2 4t-2 4l-1-1q1.5-1.5 1.5-3T10 5z"/></svg>',
  muted: '<svg viewBox="0 0 16 16"><path d="M1 5.5h3l4-3.5v12l-4-3.5H1z"/><path d="M10 6l1-1 1.5 1.5L14 5l1 1-1.5 1.5L15 9l-1 1-1.5-1.5L11 10l-1-1 1.5-1.5z"/></svg>',
};

/** Radio trace beside the Commander's words. */
const WAVEFORM = `<em class="wavef">${Array.from({ length: 22 }, (_, i) => `<i style="--h:${(0.25 + 0.75 * Math.abs(Math.sin(i * 2.1) * Math.cos(i * 0.7))).toFixed(2)};--d:${(0.32 + ((i * 7) % 5) * 0.07).toFixed(2)}s;--o:-${((i * 0.13) % 0.6).toFixed(2)}s"></i>`).join('')}</em>`;

/** Writes only when the value changed, so calling every frame is cheap. */
class Cache {
  private last = new Map<string, string>();
  set(key: string, value: string, apply: (v: string) => void) {
    if (this.last.get(key) === value) return;
    this.last.set(key, value);
    apply(value);
  }
  get(key: string) {
    return this.last.get(key);
  }
  drop(key: string) {
    this.last.delete(key);
  }
}

export interface HudActions {
  pause(): void;
  mute(): void;
  volume(kind: VolumeKind, v: number): void;
  /** Surveillance look on / off. */
  cctv(): void;
  briefing(on: boolean): void;
  /** Something happened in the lobby that can be heard. */
  lobby(what: 'join' | 'servo' | 'lock'): void;
}
export type VolumeKind = 'music' | 'sfx' | 'voice';

/** Screen-pixel position of the 3D spot a bucket belongs to (`index` is the bucket id). */
export interface PartAnchor {
  index: number;
  x: number;
  y: number;
  visible: boolean;
}

/** One mech on screen: the point over its head, its chest (`bx`,`by`), and how tall it stands there. */
export interface MechAnchor { pilot: number; x: number; y: number; bx: number; by: number; size: number; visible: boolean; /** an open attack is coming for it */ marked: boolean }
/** A piece of the Kaiju worth a bracket. */
export interface PartMark { key: string; name: string; kind: 'part' | 'core'; locked: boolean; open: boolean; x: number; y: number; visible: boolean }

export type HudLayout = 'battle' | 'bay';
/** Everything outside the engine's view that the display needs this frame. */
export interface HudFrame { /** the squad is changing places */ moving?: boolean; remaining: number | null; timer: TimerView; connected: boolean[]; /** the server's phase: the countdown is live even while the stage catches up */ phase: string; cannon: CannonView | null; crew: CrewView }
export type StampKind = 'impact' | 'crit' | 'parry' | 'redline';

/** A just-in-time lesson: the clock is frozen and one thing on screen is lit. */
export interface Lesson { title: string; subtitle: string; target: string; pilot?: number | null; /** screen rect for targets the HUD does not draw */ rect?: { x: number; y: number; w: number; h: number } }
/** A weapons lock on a bucket's spot: `n` counts the cards aimed there and re-snaps the reticle. */
export interface Lock { id: number; n: number; kind: string; x: number; y: number }
/** Slot sizes to try, biggest first (em of the HUD's font size). */
const SLOT_EM = [3.2, 2.9, 2.6, 2.35, 2.1, 1.9, 1.7, 1.5];
const DONE = { danger: 'BLOCKED', part: 'SEVERED', core: 'SHATTERED', reboot: 'ONLINE' } as const;
const PADLOCK = '<svg class="pl" viewBox="0 0 12 14"><path d="M3 6V4a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="1.5" y="6" width="9" height="7" fill="currentColor"/></svg>';
/** Segments of the Kaiju's gauge. */
const GAUGE = 6;
/** A finished target flashes this long, then folds into one line. */
const FOLD_MS = 800;

interface PartEls {
  card: HTMLElement;
  /** In the left margin: its line leaves from the other edge. */
  left: boolean;
  line: SVGGElement;
  under: SVGPolylineElement;
  over: SVGPolylineElement;
  glow: SVGPolygonElement;
  pin: SVGPolygonElement;
  shape: string;
  /** Finished and folded away. */
  done: boolean;
  fold: number;
}

const STAMP_MS = 1100;
const CHECK = '<svg viewBox="0 0 12 12"><path d="M1.5 6.5 4.6 9.6 10.5 2.6" fill="none" stroke="currentColor" stroke-width="2"/></svg>';

const DECK_ICONS = ['strike', 'shield', 'charge', 'thrust', 'wild'] as const;
/** Fewer than this many of an icon per pilot, and the squad will be short of it. An even deck has five or six. */
const LOW_ICONS = 2.75;

export class Hud {
  /** Icon counts in the lobby, on screen and as they should be: they tick from one to the other. */
  private counts = new Map<string, { shown: number; to: number; at: number }>();
  private count(key: string, to: number) {
    const c = this.counts.get(key);
    if (c) c.to = to;
    else this.counts.set(key, { shown: to, to, at: 0 });
  }
  private rollCounts() {
    if (!this.roles.classList.contains('on')) return;
    const now = performance.now();
    for (const e of this.roles.querySelectorAll<HTMLElement>('[data-k]')) {
      const c = this.counts.get(e.dataset.k!);
      if (!c) continue;
      if (c.shown !== c.to && now - c.at > 60) (c.shown += Math.sign(c.to - c.shown)), (c.at = now), e.parentElement!.classList.add(c.to > c.shown ? 'up' : 'moved');
      else if (c.shown === c.to && now - c.at > 500) e.parentElement!.classList.remove('up', 'moved');
      if (e.textContent !== String(c.shown)) e.textContent = String(c.shown), e.parentElement!.classList.toggle('none', !c.shown);
    }
  }

  /** The lobby as last heard: nothing sounds for what was already so when this display opened. */
  private crewSize: number | null = null;
  private seats = new Map<string, string>();
  readonly root: HTMLElement;
  private c = new Cache();
  /** The Kaiju's health, as far as the blows have landed. */
  readonly bar = new BossBar();
  private bossEl: HTMLElement;
  private turnEl: HTMLElement;
  private dangers: HTMLElement;
  private mechBox: HTMLElement;
  private mechEls = new Map<number, HTMLElement>();
  private markBox: HTMLElement;
  private markEls = new Map<string, HTMLElement>();
  private briefEl: HTMLElement;
  private teachEl: HTMLElement;
  private captionEl: HTMLElement;
  private lesson: Lesson | null = null;
  private slotEm = 0;
  private clock: HTMLElement;
  private clockLabel: HTMLElement;
  private wave: HTMLElement;
  private cannonEl: HTMLElement;
  private parts: HTMLElement;
  private leaders: SVGSVGElement;
  private partEls = new Map<number, PartEls>();
  private beatEl: HTMLElement;
  private victoryEl: HTMLElement;
  private roster: HTMLElement;
  private relics: HTMLElement;
  private lobby: HTMLElement;
  private roles: HTMLElement;
  /** The pilots' helmets on those cards, in three dimensions. */
  readonly rack: HelmetRack;
  private phasePanel: HTMLElement;
  private titleEl: HTMLElement;
  private stampRail: HTMLElement;
  private flashEl: HTMLElement;
  private hoverBox: HTMLElement;
  private hoverEls = new Map<number, HTMLElement>();
  private lockBox: HTMLElement;
  private lockEls = new Map<number, HTMLElement>();
  private splashEl: HTMLElement;
  private doorsEl: HTMLElement;
  private popups: HTMLElement;
  private muteBtn: HTMLButtonElement;
  private pauseBtn: HTMLButtonElement;
  private soundHint: HTMLElement;
  private soundPop: HTMLElement;
  private muteAll: HTMLButtonElement;
  private cctvBtn: HTMLButtonElement;
  private stampEl: HTMLElement;
  private sliders = {} as Record<VolumeKind, { input: HTMLInputElement; out: HTMLElement }>;
  private loading: HTMLElement;
  private joinUrl = '';
  private titleTimer = 0;
  private stampQueue: { text: string; sub: string; kind: StampKind }[] = [];
  private stampBusy = false;

  /** Pilot cut-ins, the volley strip and the outcome stamps of the climax. */
  readonly cut: CutIn;

  constructor(parent: HTMLElement, private catalog: Catalog, private room: string, private actions: HudActions) {
    const root = (this.root = el('div', 'hud', parent));
    root.dataset.layout = 'bay';
    window.addEventListener('resize', this.onResize);
    installPrism();

    this.leaders = svg('svg', 'leaders', root);
    this.popups = el('div', 'popups', root);
    this.markBox = el('div', 'marks', root);
    this.mechBox = el('div', 'mechs', root);
    this.lockBox = el('div', 'locks3d', root);
    this.hoverBox = el('div', 'hovers', root);

    // --- corners of the frame, and the raid header: [wave // feed] [boss, gauge, parts] [turn, clock] ---
    el('div', 'frame', root, '<i></i><i></i><i></i><i></i>');
    const top = el('div', 'topbar', root);
    const tl = el('div', 'tl', top);
    this.wave = el('div', 'wave', tl);
    this.bossEl = el('div', 'boss', top);
    const tr = el('div', 'tr clockbox', top);
    this.turnEl = el('div', 'turn', tr);
    const time = el('div', 'time', tr);
    this.clockLabel = el('div', 'clocklbl', time, '');
    this.clock = el('div', 'clock', time);

    this.stampEl = el('div', 'cctv', root);
    el('div', 'tube', root).innerHTML = '<i class="mask"></i><i class="roll"></i><i class="glass"></i><i class="power"></i>';
    this.dangers = el('div', 'parts l', root);
    this.parts = el('div', 'parts', root);
    this.relics = el('div', 'relics', root);
    this.roster = el('div', 'roster', root);
    this.loading = el('div', 'loading', root);
    this.titleEl = el('div', 'title', root);
    this.stampRail = el('div', 'stamps', root);
    this.flashEl = el('div', 'flash', root);
    this.cut = new CutIn(root, () => this.rack.heads);
    this.beatEl = el('div', 'beat', root);
    this.victoryEl = el('div', 'victory', root);
    this.cannonEl = el('div', 'cannon', root);
    this.teachEl = el('div', 'teach', root);
    this.splashEl = el('div', 'splash', root);
    this.doorsEl = el('div', 'doors', root);
    this.briefEl = el('div', 'brief', root);
    this.captionEl = el('div', 'caption', root);

    const bay = el('div', 'bay', root);
    this.lobby = el('div', 'panel lobby', bay);
    this.roles = el('div', 'roles', this.root);
    this.rack = new HelmetRack(this.roles, new URLSearchParams(location.search).get('q') === 'low');
    // Looking at a helmet turns it on its stand.
    let over = '';
    this.roles.addEventListener('pointerover', (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('.role')?.dataset.role ?? '';
      if (id && id !== over) this.actions.lobby('servo');
      over = id;
    });
    this.roles.addEventListener('pointerleave', () => (over = ''));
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
    this.cctvBtn = el('button', 'cctvtoggle', pop);
    this.cctvBtn.dataset.action = 'cctv';
    this.cctvBtn.onclick = () => {
      this.actions.cctv();
      this.cctvBtn.blur();
    };
    for (const [kind, label] of [['music', 'Music'], ['sfx', 'SFX'], ['voice', 'Voice']] as const) {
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
  /** The surveillance stamp: which camera this picture comes from. */
  private feedText = '';
  setFeed(text: string) {
    if (text === this.feedText) return;
    this.feedText = text;
    this.stampEl.innerHTML = text.replace('●', '<i>●</i>');
  }
  setCctv(on: boolean) {
    this.cctvBtn.textContent = `CCTV FEED: ${on ? 'ON' : 'OFF'}`;
    this.cctvBtn.classList.toggle('off', !on);
    this.stampEl.classList.toggle('on', on);
  }
  setMuted(muted: boolean) {
    this.muteBtn.innerHTML = muted ? ICON.muted : ICON.sound;
    this.muteBtn.classList.toggle('off', muted);
    this.muteAll.classList.toggle('off', muted);
    this.muteAll.textContent = muted ? 'Unmute' : 'Mute all';
  }
  setVolumes(music: number, sfx: number, voice: number) {
    for (const [k, v] of [['music', music], ['sfx', sfx], ['voice', voice]] as const) {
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
      // The card has the screen to itself.
      this.titleEl.className = 'title';
      this.titleEl.innerHTML = '';
      this.splashEl.innerHTML = `<div class="slab"><div class="kick">${esc(head.kicker)}</div><h1 class="ol" style="--len:${head.name.length}">${esc(head.name)}</h1><span class="plate">${esc(head.tag)}</span><div class="rule"><i></i></div><small>DEPLOYING</small></div>`;
    });
    if (head) this.c.set('splashp', progress.toFixed(2), (v) => (this.splashEl.querySelector<HTMLElement>('.rule i')!.style.transform = `scaleX(${v})`));
    else this.c.drop('splashp');
  }

  /**
   * Blast doors across the whole picture: `shut` slams them together, `open` runs them apart, null puts
   * them away. Each leaf carries its half of the message, so it splits when they part.
   */
  doors(state: 'shut' | 'open' | null, text?: [string, string]) {
    if (text) {
      const leaf = (side: string, t: string) => `<div class="leaf ${side}"><i class="hz"></i><i class="ribs"></i><b>${esc(t)}</b><small>${side === 'l' ? 'BAY 01' : 'SEAL //'}</small></div>`;
      this.doorsEl.innerHTML = leaf('l', text[0]) + leaf('r', text[1]);
      void this.doorsEl.offsetWidth;
    }
    this.doorsEl.dataset.state = state ?? '';
  }

  /** The whole picture on an old tube: the wave card and the first shot from the air. Everything drawn over the stage goes with it. */
  setCrt(on: boolean) {
    this.root.classList.toggle('crt', on);
  }

  setLoading(text: string | null) {
    this.c.set('loading', text ?? '', (v) => {
      this.loading.textContent = v;
      this.loading.classList.toggle('on', v !== '');
    });
  }

  /** A strain's interference: the brackets jump and the picture hums for a moment. */
  zap() {
    this.root.classList.add('zap');
    setTimeout(() => this.root.classList.remove('zap'), 460);
  }

  /** `'battle'`: combat frame. `'bay'`: fighter on the left 66%, every panel docked in the right 34% column. */
  setLayout(mode: HudLayout) {
    if (this.root.dataset.layout !== mode) this.root.dataset.layout = mode;
    this.geo = null;
  }

  /** What the Commander is saying right now. */
  caption(text: string | null) {
    this.c.set('caption', text ?? '', (t) => {
      this.captionEl.classList.toggle('on', t !== '');
      if (t) this.captionEl.innerHTML = `<b>COMMAND</b>${WAVEFORM}<span>${esc(t)}</span>`;
    });
  }

  /** One of the three full-screen briefing cards (0..2), or null to clear them. */
  briefing(slide: number | null) {
    this.c.set('briefing', String(slide), () => {
      this.briefEl.classList.toggle('on', slide !== null);
      if (slide === null) {
        this.briefEl.innerHTML = '';
        return;
      }
      const KEYS = ['strike', 'shield', 'charge', 'thrust'] as const;
      const sym = (s: (typeof KEYS)[number], i: number, cls = '') => `<span class="bslot ${cls}" style="--c:${SYMBOL_COLOR[s]};--i:${i}">${symbolSvg(s, '100%')}</span>`;
      const plates = (n: number) => `<div class="bhearts">${heartsHtml(n, 3, 3)}</div>`;
      const attack = (inner: string, cls = '') => `<div class="battack ${cls}"><b>INCOMING ATTACK</b><div>${inner}</div></div>`;
      // The card as the phone draws it: dark, a strip of its colours along the top, an icon in each half.
      const card = (a: (typeof KEYS)[number], b: (typeof KEYS)[number], cls = '') => `<span class="bcardv${cls}" style="--c:${SYMBOL_COLOR[a]};--d:${SYMBOL_COLOR[b]}"><i>${symbolSvg(a, '100%')}</i><i>${symbolSvg(b, '100%')}</i></span>`;
      const art = [
        // A whole card, both its icons, leaves the hand, crosses to the red target and fills two slots at once.
        `<div class="bdeal"><div class="bphone"><i class="ear"></i><small>YOUR PHONE</small><div class="hand">${card('shield', 'shield', ' play')}${card('strike', 'charge')}${card('thrust', 'strike')}${card('shield', 'thrust')}</div></div>
          <div class="btarget">${attack(`<span class="bslot hole" style="--c:${SYMBOL_COLOR.shield}">${symbolSvg('shield', '100%')}</span>`.repeat(2), 'live')}<em>1 CARD → 2 SLOTS!</em></div>
          <span class="btrail" style="--c:${SYMBOL_COLOR.shield}"></span>${card('shield', 'shield', ' fly')}</div>`,
        `<div class="bstop"><div class="bcase good"><small>EVERY ICON FILLED</small>${attack(sym('shield', 0, 'key') + sym('shield', 1, 'key'))}${plates(3)}<b>STRIKE BLOCKED</b></div><div class="bcase bad"><small>LEFT OPEN</small>${attack('<span class="bslot empty"></span><span class="bslot empty"></span>')}${plates(2)}<b>THAT MECH: -1 ${HEART}</b></div></div>`,
        `<div class="bcore"><svg viewBox="0 0 360 170"><g class="ring"><circle cx="180" cy="85" r="78"/><path d="M180 1v14M180 155v14M96 85h14M250 85h14"/></g><path class="gem" d="M180 45l34 40-34 40-34-40z"/><path class="gem2" d="M180 66l16 19-16 19-16-19z"/><path class="shell l" d="M176 22L128 44 116 85l12 41 48 22v-34l-22-29 22-29z"/><path class="shell r" d="M184 22l48 22 12 41-12 41-48 22v-34l22-29-22-29z"/><path class="wire" d="M112 60H62M214 85h84"/><text x="58" y="57" text-anchor="end">WEAK POINT</text><text x="302" y="82">CORE</text></svg></div>`,
      ][slide];
      const title = ['MATCH THE ICONS', 'BLOCK RED ATTACKS', 'BREAK GOLD WEAK POINTS'][slide];
      const cue = ['DRAG A CARD TO A TARGET — OR TAP CARD → TAP TARGET', 'IT MARKS ONE MECH — ANYONE CAN BLOCK IT', 'THEN SHATTER THE CORE'][slide];
      this.briefEl.innerHTML = `<div class="bcard c${slide}"><i class="corners"></i><div class="bkick">OPERATIONS BRIEFING <b>0${slide + 1}/03</b></div><h1>${title}</h1>${art}<div class="bcue">[${cue}]</div></div><div class="bcrew"></div><div class="bbar">${[0, 1, 2].map((i) => `<i class="${i <= slide ? 'on' : ''}"></i>`).join('')}</div>`;
      this.c.drop('bcrew');
    });
  }

  /** `[NOVA ✓] [VEX …]`: who has agreed to what the screen asks. */
  private chips(v: TvStateView, connected: boolean[], done: (id: number) => boolean) {
    return v.pilots.map((p) => {
      const off = connected[p.id] === false;
      return `<span class="chip${done(p.id) ? ' on' : ''}${off ? ' off' : ''}" data-chip="${p.id}" style="--acc:${wears(p).ui}">${esc(p.name)}<i>${off ? 'OFFLINE' : done(p.id) ? CHECK : '···'}</i></span>`;
    }).join('');
  }

  /** Freeze-frame lesson: a hazard strip in the upper-centre safe band and a spotlight on one thing. */
  teach(lesson: Lesson | null) {
    this.lesson = lesson;
    this.teachEl.classList.toggle('on', !!lesson);
    this.root.classList.toggle('teaching', !!lesson);
    this.c.drop('beat');
    this.c.drop('spot');
    if (!lesson) {
      this.teachEl.innerHTML = '';
      return;
    }
    this.teachEl.innerHTML = `<div class="spot"></div><div class="banner">${ol('h1', '', lesson.title, true)}<span class="plate">${esc(lesson.subtitle)}</span></div>`;
    this.placeSpot();
  }
  get teaching() {
    return this.lesson !== null;
  }

  private placeSpot() {
    const l = this.lesson;
    if (!l) return;
    const pick: Record<string, string> = { special: l.pilot != null ? `.mech[data-pilot="${l.pilot}"] .tag` : '.mech.spec .tag', plates: '.mech .hearts', lock: '.gate:not(.open)', dangers: '.part.k-danger', magazine: '.mech .ammo' };
    const nodes = pick[l.target] ? [...this.root.querySelectorAll<HTMLElement>(pick[l.target])] : [];
    const own = l.target === 'dangers' || l.target === 'magazine' || l.target === 'plates' ? nodes : nodes.slice(0, 1);
    const rr = this.root.getBoundingClientRect();
    let box = l.rect ?? null;
    if (own.length) {
      const rs = own.map((n) => n.getBoundingClientRect());
      const x = Math.min(...rs.map((r) => r.left)), y = Math.min(...rs.map((r) => r.top));
      box = { x: x - rr.left, y: y - rr.top, w: Math.max(...rs.map((r) => r.right)) - x, h: Math.max(...rs.map((r) => r.bottom)) - y };
    }
    const spot = this.teachEl.querySelector<HTMLElement>('.spot')!;
    this.c.set('spot', box ? [box.x, box.y, box.w, box.h].map(Math.round).join() : 'none', (k) => {
      spot.style.display = k === 'none' ? 'none' : '';
      if (!box) return;
      const pad = rr.height * 0.012;
      Object.assign(spot.style, { left: `${box.x - pad}px`, top: `${box.y - pad}px`, width: `${box.w + 2 * pad}px`, height: `${box.h + 2 * pad}px` });
    });
  }

  /** Weapons locks: one bracket reticle per targeted spot, held until the climax fires. */
  setLocks(list: Lock[]) {
    for (const l of list) {
      let e = this.lockEls.get(l.id);
      if (!e) {
        e = el('div', `lock k-${l.kind}`, this.lockBox, '<i></i><i></i><i></i><i></i><u></u>');
        this.lockEls.set(l.id, e);
      }
      this.c.set(`lockat${l.id}`, `${Math.round(l.x)}px, ${Math.round(l.y)}px`, (v) => (e!.style.transform = `translate(${v})`));
      this.c.set(`lockn${l.id}`, String(l.n), () => {
        // Restart the snap: the brackets close in again for every card.
        e!.classList.remove('snap');
        void e!.offsetWidth;
        e!.classList.add('snap');
      });
    }
    for (const [id, e] of this.lockEls) {
      if (list.some((l) => l.id === id)) continue;
      e.remove();
      this.lockEls.delete(id);
      this.c.drop(`lockat${id}`);
      this.c.drop(`lockn${id}`);
    }
  }

  popup(x: number, y: number, text: string, cls: string, color?: string) {
    const p = el('div', `popup ol ${cls}`, this.popups, esc(text));
    if (color) p.style.setProperty('--sig', color);
    p.dataset.t = text;
    p.style.left = `${x + (Math.random() - 0.5) * 40}px`;
    p.style.top = `${y + (Math.random() - 0.5) * 24}px`;
    p.addEventListener('animationend', () => p.remove());
  }

  /** Title card (wave intro etc.). Lives in its own zone left of the stamp rail, so the two never overlap. */
  title(big: string, small = '', ms = 2600, cls = '') {
    if (this.splashEl.classList.contains('on')) return;
    this.titleEl.className = `title ${cls}`;
    this.titleEl.innerHTML = `<div class="card">${ol('h1', '', big)}<span class="plate">${esc(small)}</span></div>`;
    this.fit(this.titleEl.firstElementChild as HTMLElement, this.titleEl);
    void this.titleEl.offsetWidth;
    this.titleEl.classList.add('on');
    clearTimeout(this.titleTimer);
    this.titleTimer = window.setTimeout(() => this.titleEl.classList.remove('on'), ms);
  }

  /** Queues a call-out on the single stamp rail. Stamps play one at a time and never overlap. */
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
    const lines = ol('div', 'l', s.text);
    const e = el('div', `stamp ${s.kind}`, this.stampRail, `${lines}<span class="plate">${esc(s.sub)}</span>`);
    e.style.animationDuration = `${ms}ms`;
    this.fit(e, this.stampRail);
    window.setTimeout(() => {
      e.remove();
      this.nextStamp();
    }, ms);
  }

  /** Shrinks a block until it sits fully inside its zone. */
  private fit(e: HTMLElement, box: HTMLElement) {
    e.style.fontSize = '';
    const w = e.offsetWidth;
    const h = e.offsetHeight;
    if (!w || !h) return;
    const k = Math.min(1, box.clientWidth / w, box.clientHeight / h);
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
        cards.set(idx, { cx: Math.round((pe.left ? r.right : r.left) - rr.left), cy: Math.round(r.top - rr.top + r.height / 2) + 0.5 });
      }
      this.geo = { fs: parseFloat(getComputedStyle(this.root).fontSize) || 16, cards };
    }
    const fs = this.geo.fs;
    const d = Math.max(4, fs * 0.36);
    for (const [idx, pe] of this.partEls) {
      if (pe.done) {
        this.c.set(`line${idx}`, '', () => (pe.line.style.display = 'none'));
        continue;
      }
      const a = anchors.find((q) => q.index === idx);
      const at = this.geo.cards.get(idx);
      if (!a || !a.visible || !at) {
        this.c.set(`line${idx}`, '', () => (pe.line.style.display = 'none'));
        continue;
      }
      const { cx, cy } = at;
      const ax = Math.round(a.x) + 0.5;
      const ay = Math.round(a.y) + 0.5;
      const bx = cx + Math.round(fs * 1.4) * (pe.left ? 1 : -1);
      const pts = (pe.left ? ax > bx : ax < bx) ? `${cx},${cy} ${bx},${cy} ${ax},${ay}` : `${cx},${cy} ${ax},${ay}`;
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

  /** The floating bracket over every mech: who it is, its hearts, its actions and what is left in the magazine. */
  placeMechs(list: MechAnchor[]) {
    for (const a of list) {
      let e = this.mechEls.get(a.pilot);
      if (!e) {
        e = el('div', 'mech', this.mechBox, '<div class="tag"></div><i class="reticle"></i>');
        e.dataset.pilot = String(a.pilot);
        this.mechEls.set(a.pilot, e);
        this.c.drop(`mech${a.pilot}`);
      }
      const body = e;
      this.c.set(`mechat${a.pilot}`, a.visible ? `${Math.round(a.x)}px, ${Math.round(a.y)}px` : '', (v) => {
        body.style.display = v ? '' : 'none';
        if (v) body.style.transform = `translate(${v})`;
      });
      this.c.set(`mechmark${a.pilot}`, a.marked ? `${Math.round(a.bx - a.x)}px, ${Math.round(a.by - a.y)}px|${Math.round(a.size * 0.62)}` : '', (v) => {
        const mark = body.querySelector<HTMLElement>('.reticle')!;
        body.classList.toggle('marked', v !== '');
        if (!v) return;
        const [at, size] = v.split('|');
        mark.style.translate = at.replace(',', '');
        mark.style.setProperty('--r', `${size}px`);
      });
    }
    for (const [id, e] of this.mechEls) {
      if (list.some((a) => a.pilot === id)) continue;
      e.remove();
      this.mechEls.delete(id);
      for (const k of ['mech', 'mechat', 'mechmark']) this.c.drop(`${k}${id}`);
    }
  }

  /** Brackets on the creature itself: `[DORSAL SHELL]`, `[CORE]` behind its padlock. */
  placeMarks(list: PartMark[]) {
    // Two parts can sit on one spot of the picture: the later name steps down under the earlier one.
    const row = 1.35 * (parseFloat(getComputedStyle(this.markBox).fontSize) || 16), named: { x: number; y: number }[] = [];
    for (const m of list) {
      let e = this.markEls.get(m.key);
      if (!e) {
        e = el('div', 'mark', this.markBox, '<i></i><i></i><i></i><i></i><b></b>');
        this.markEls.set(m.key, e);
      }
      const box = e;
      this.c.set(`mark${m.key}`, `${m.name}|${m.locked}|${m.open}|${m.kind}`, () => {
        box.className = `mark k-${m.kind}${m.open ? ' open' : ''}`;
        box.querySelector('b')!.innerHTML = `[${esc(m.name)}${m.locked ? ` ${PADLOCK}` : ''}]`;
      });
      this.c.set(`markat${m.key}`, m.visible ? `${Math.round(m.x)}px, ${Math.round(m.y)}px` : '', (v) => {
        box.style.display = v ? '' : 'none';
        if (v) box.style.transform = `translate(${v})`;
      });
      if (!m.visible) continue;
      let y = m.y;
      for (const o of named) if (Math.abs(o.x - m.x) < 9 * row && Math.abs(o.y - y) < row) y = o.y + row;
      named.push({ x: m.x, y });
      this.c.set(`markdy${m.key}`, `${Math.round(y - m.y)}`, (v) => (box.querySelector('b')!.style.translate = `0 ${v}px`));
    }
    for (const [key, e] of this.markEls) {
      if (list.some((m) => m.key === key)) continue;
      e.remove();
      this.markEls.delete(key);
      this.c.drop(`mark${key}`);
      this.c.drop(`markat${key}`);
      this.c.drop(`markdy${key}`);
    }
  }

  private renderClock(t: string) {
    const chars = t === '' ? '--.-' : t;
    this.clock.innerHTML = [...chars].map((ch) => `<i${ch === '.' ? ' class="dot"' : ''}>${ch}</i>`).join('') + '<i class="s">s</i>';
  }

  /** Biggest slot size at which both margins fit their cards. */
  private fitSlots(all: BucketView[]): number {
    const fs = parseFloat(getComputedStyle(this.root).fontSize) || 16;
    const w = this.parts.clientWidth / fs - 1.3;
    const fits = (col: BucketView[], s: number) => {
      const open = col.filter((b) => !this.partEls.get(b.id)?.done);
      let used = 2.4 * (col.length - open.length);
      for (const b of open) {
        let rows = 1, x = 0;
        b.stages.forEach((st, i) => {
          if (i > 0) x += 2.1;
          for (let j = 0; j < st.slots.length; j++) {
            if (x + s > w) (rows += 1), (x = 0);
            x += s + 0.2;
          }
        });
        used += 4.4 + rows * (s + 0.2);
      }
      return used <= (this.root.clientHeight * 0.5) / fs;
    };
    const left = all.filter((b) => b.kind === 'danger'), right = all.filter((b) => b.kind !== 'danger');
    return SLOT_EM.find((s) => fits(left, s) && fits(right, s)) ?? SLOT_EM[SLOT_EM.length - 1];
  }

  update(v: TvStateView, f: HudFrame) {
    const c = this.c;
    const { remaining: remainingMs, timer, connected, phase: clockPhase, cannon, crew } = f;
    const paused = timer.paused;
    const sim = isSim(v);
    const firing = v.phase === 'chest_cannon';
    const combat = v.phase === 'combat_turn' || v.phase === 'turn_climax' || firing;
    c.set('phase', v.phase, (p) => {
      this.root.dataset.phase = p;
      // During the outro the stage itself says when the doors are shut and the room has changed.
      if (p !== 'wave_outro') this.setLayout(combat || p === 'wave_victory' || p === 'recon_hold' || p === 'battle_intro' ? 'battle' : 'bay');
    });
    c.set('redline', String(crisis(v) && combat), (r) => this.root.classList.toggle('redline', r === 'true'));

    // --- over every mech ---
    for (const [id, e] of this.mechEls) {
      const p = v.pilots[id];
      if (!p) continue;
      const mend = !combat && p.mended_from != null && v.phase !== 'lobby';
      const n = p.cards_left, max = Math.max(1, p.cards_max);
      const off = connected[id] === false;
      const held = firing && !!cannon?.pilots[id];
      c.set(`mech${id}`, JSON.stringify([p, off, held, v.phase, v.max_plates]), () => {
        const old = e.querySelectorAll('.hearts i.on').length;
        const hearts = `<span class="hearts${p.plates === 1 ? ' last' : ''}">${heartsHtml(p.plates, v.max_plates, old)}</span>`;
        const acts = v.phase === 'combat_turn' && !p.downed ? `<span class="acts${p.holding ? ' held' : ''}">[${Array.from({ length: Math.max(p.actions_max, p.actions) }, (_, i) => `<i class="${i < p.actions && !p.holding ? 'on' : ''}"></i>`).join('')}]</span>` : '';
        const ammo = combat && !firing && !p.downed ? `<span class="ammo${n === 0 ? ' dry' : n <= 3 ? ' low' : ''}" title="${n}/${max}">${Array.from({ length: max }, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('')}</span>` : '';
        const note = off ? 'OFFLINE' : p.downed ? 'MECH DOWN' : held ? 'LOCKED' : mend ? (p.mended_from === 0 ? `RECOVERED: ${p.plates} ${HEART}` : p.plates > p.mended_from! ? `+${p.plates - p.mended_from!} ${HEART} REPAIRED` : `FULL ${HEART}`) : combat && !firing && p.special_ready ? 'SPECIAL READY' : '';
        const row = v.phase === 'lobby' || v.phase === 'briefing' ? '' : `<div class="row">${hearts}${acts}</div>`;
        e.style.setProperty('--acc', wears(p).ui);
        e.classList.toggle('down', p.downed);
        e.classList.toggle('spec', combat && p.special_ready);
        e.classList.toggle('held', held);
        e.querySelector('.tag')!.innerHTML = `${note ? `<em>${note}</em>` : ''}<b>[${esc(p.name.toUpperCase().slice(0, 10))} // ${esc(wears(p).name)}]</b>${row}${ammo}`;
      });
    }

    // --- top band, centre: clock ---
    const secs = remainingMs === null || clockPhase === 'chest_cannon' || clockPhase === 'recon_hold' || v.phase === 'recon_hold' || clockPhase === 'battle_intro' || v.phase === 'battle_intro' || clockPhase === 'wave_outro' || v.phase === 'wave_outro' ? null : Math.max(0, remainingMs) / 1000;
    c.set('clock', secs === null ? '' : secs.toFixed(1), (t) => this.renderClock(t));
    c.set('clocklow', String(secs !== null && secs <= 5 && clockPhase === 'combat_turn' && !timer.snap), (l) => this.clock.classList.toggle('low', l === 'true'));
    const scanning = (timer.scan_ms ?? 0) > 0;
    const beat = timer.teaching ? '' : timer.locked ? 'locked' : timer.snap ? (remainingMs ? 'clear' : 'up') : f.moving ? '' : scanning ? 'scan' : timer.grace ? 'grace' : 'turn';
    const labels: Record<string, string> = { recon_hold: 'DROP CHECK', battle_intro: 'INCOMING DROP', combat_turn: 'BULLET-TIME', turn_climax: 'CLIMAX', chest_cannon: 'KILL SHOT', card_draft: 'DRAFT', relic_vote: 'RELIC VOTE' };
    c.set('clocklbl', timer.teaching ? 'STAND BY' : beat === 'clear' ? 'ALL CLEAR' : beat === 'locked' ? 'ORDERS LOCKED' : beat === 'up' ? 'TIME UP' : paused ? 'PAUSED' : scanning ? 'STAND BY' : beat === 'grace' ? 'CLOCK HELD' : timer.untimed && clockPhase === 'combat_turn' ? 'NO CLOCK' : (labels[clockPhase] ?? ''), (t) => {
      this.clockLabel.textContent = t;
      this.clockLabel.classList.toggle('clear', t === 'ALL CLEAR');
    });
    // --- the beat between two screens: read the targets, or look up ---
    const acts = v.pilots.reduce((n, p) => n + (p.downed || p.holding ? 0 : p.actions), 0);
    const togo = `${acts} ${acts === 1 ? 'ACTION' : 'ACTIONS'} REMAINING`;
    const BEATS: Record<string, [string, string, string]> = {
      scan: ['TARGETS ACQUIRED — CALL YOUR SHOTS', togo, ''], turn: [togo, 'BLOCK RED · BREAK GOLD', 'calm'], grace: ['FIRST TURN GRACE — CLEAR TARGETS TO BEGIN', togo, ''],
      clear: ['ALL CLEAR — EYES UP!', 'EVERY TARGET COVERED', 'gold'], locked: ['ORDERS LOCKED — EYES UP!', 'NO ACTIONS LEFT', 'gold'], up: ['TIME UP — EYES UP!', 'BRACE', 'red'],
    };
    c.set('beat', clockPhase === 'combat_turn' && v.phase === 'combat_turn' && beat ? `${beat}|${acts}` : '', (b) => {
      const id = b.split('|')[0];
      this.beatEl.className = `beat${b ? ` on ${BEATS[id][2]}` : ''}`;
      this.beatEl.dataset.beat = id;
      if (b) this.beatEl.innerHTML = `<div>${ol('h1', '', BEATS[id][0], true)}<small>${BEATS[id][1]}</small>${id === 'scan' ? '<div class="ramp"><i></i></div>' : ''}</div>`;
    });
    if (beat === 'scan') {
      const total = timer.scan_total_ms ?? (this.catalog.balance.timers.scan_ms as number);
      const ramp = this.beatEl.querySelector<HTMLElement>('.ramp i');
      if (ramp) ramp.style.transform = `scaleX(${Math.min(1, Math.max(0, 1 - timer.scan_ms! / total)).toFixed(3)})`;
    }
    c.set('paused', String(paused), (p) => {
      this.pauseBtn.innerHTML = p === 'true' ? ICON.play : ICON.pause;
      this.root.classList.toggle('paused', p === 'true');
    });

    // --- top band: WAVE X/5 // …, the boss and its gauge, TURN X / Y ---
    const k = v.kaiju;
    const facing = combat && !!k;
    const mod = modifier(v.war);
    c.set('wave', `${stageLabel(v)}/${mod?.name}/${v.mode}/${v.sim_step}/${v.wave_index}/${v.total_waves}/${facing ? `${k!.name}/${k!.phase2}` : v.phase}`, () => {
      const heads: Record<string, string> = { recon_hold: 'MISSION BRIEF', battle_intro: 'INCOMING DROP', card_draft: 'CARD DRAFT', relic_vote: 'RELIC VOTE', briefing: 'BRIEFING' };
      this.wave.innerHTML = sim ? `<b>TRAINING SIM</b> // STEP ${v.sim_step} OF 4` : `<b>${stageLabel(v)}</b> // ${esc(facing ? (v.wave_index === v.total_waves ? 'APEX RAID ENCOUNTER' : 'RAID ENCOUNTER') : (heads[v.phase] ?? ''))}${facing && k!.phase2 ? ' <span class="p2">PHASE 2</span>' : ''}`;
      this.wave.style.setProperty('--len', String(this.wave.textContent!.length));
      if (mod && facing) this.wave.insertAdjacentHTML('beforeend', `<span class="mod">SECTOR MOD // ${esc(mod.name)}: ${esc(mod.text)}</span>`);
    });

    const parts = k?.parts.filter((p) => p.active || p.broken) ?? [];
    const health = parts.map((p) => this.bar.shown.get(p.index) ?? 1), core = this.bar.shown.get('core') ?? 1;
    c.set('boss', facing ? JSON.stringify([k!.strain, k!.name, v.wave_index, k!.phase2, v.rampage]) : '', (key) => {
      this.bossEl.classList.toggle('on', key !== '');
      if (!key) return;
      this.bossEl.innerHTML = `<h2>${esc(k!.name.toUpperCase())} <s>//</s> <em>THREAT LEVEL ${v.wave_index}</em>${k!.strain ? `<span class="strain" style="--c:${STRAIN[k!.strain].ui}">${STRAIN[k!.strain].name} STRAIN</span>` : ''}${k!.phase2 ? '<q>PHASE 2</q>' : ''}${v.rampage ? '<q>RAMPAGE</q>' : ''}</h2><div class="gauge">${'<i><s></s><u></u><b></b></i>'.repeat(GAUGE)}</div><div class="badges"></div>`;
      c.drop('badges');
    });
    c.set('badges', facing ? JSON.stringify([parts.map((p) => p.name), k!.core_exposed, health, core]) : '', (key) => {
      if (!key) return;
      const badge = (name: string, h: number) => `<span class="${h <= 0 ? 'gone' : ''}">[${esc(name.toUpperCase())} ${h <= 0 ? 'SEVERED' : `${Math.ceil(h * 100 - 1e-6)}%`}]</span>`;
      this.bossEl.querySelector('.badges')!.innerHTML = `${parts.map((p, i) => badge(p.name, health[i])).join('')}<span class="core ${k!.core_exposed ? 'open' : 'shut'}">[EXPOSED CORE ${k!.core_exposed ? (core <= 0 ? 'SHATTERED' : `${Math.ceil(core * 100 - 1e-6)}%`) : PADLOCK}]</span>`;
    });
    if (facing) this.bar.draw(this.bossEl.querySelector('.gauge'), v.phase === 'combat_turn' ? waitingLife(v) : this.bar.life);
    c.set('turn', facing && !sim ? `${v.wave_turn}/${v.turn_limit}/${v.rampage}` : '', (t) => {
      this.turnEl.innerHTML = !t ? '' : v.wave_turn > v.turn_limit ? `OVERTIME +${v.wave_turn - v.turn_limit}` : `TURN ${String(v.wave_turn).padStart(2, '0')} / ${v.turn_limit}`;
      this.turnEl.classList.toggle('late', v.rampage || v.wave_turn >= v.turn_limit);
    });

    // --- the kill shot: one banner, and who has a thumb on the trigger ---
    const hands = v.pilots.filter((p) => connected[p.id] !== false && !p.downed);
    const locked = hands.filter((p) => cannon?.pilots[p.id]).length;
    const armed = clockPhase === 'chest_cannon' && firing;
    c.set('cannon', armed ? 'on' : '', (key) => {
      this.cannonEl.classList.toggle('on', key !== '');
      this.cannonEl.innerHTML = key ? `<div class="cb">${ol('h2', '', 'CORE SHATTERED')}${ol('h1', '', 'HOLD TOGETHER — FIRE SQUAD CANNON!', true)}</div><div class="locks"></div>` : '';
    });
    c.set('locks', armed ? `${cannon?.firing}|${hands.map((p) => `${p.id}${!!cannon?.pilots[p.id]}`)}` : '', (key) => {
      if (!key) return;
      const chips = hands.map((p) => `<span class="${cannon?.pilots[p.id] ? 'on' : ''}" style="--acc:${wears(p).ui}">${esc(p.name)}</span>`).join('');
      this.cannonEl.querySelector('.locks')!.innerHTML = `<b>${cannon?.firing ? 'FIRING' : `${locked}/${hands.length} LOCKED`}</b>${chips}`;
    });

    // --- buckets (dangers first, then the part, then the core) ---
    const order = { danger: 0, reboot: 1, part: 2, core: 3 };
    // Once the Core is gone there is nothing left to fill: the kill shot owns the screen.
    const won = v.active_buckets.some((b) => b.kind === 'core' && b.cleared);
    const buckets = combat && !firing && !(won && v.phase === 'turn_climax') ? [...v.active_buckets].sort((a, b) => order[a.kind] - order[b.kind] || a.id - b.id) : [];
    for (const [id, pe] of this.partEls) {
      if (!buckets.some((b) => b.id === id)) {
        clearTimeout(pe.fold);
        pe.card.remove();
        pe.line.remove();
        this.partEls.delete(id);
        this.geo = null;
        c.drop(`part${id}`);
        c.drop(`line${id}`);
      }
    }
    c.set('slotem', buckets.map((b) => (this.partEls.get(b.id)?.done ? 'x' : '') + b.stages.map((s) => s.slots.length).join('+')).join('|') + this.root.clientWidth, () => {
      const em = this.fitSlots(buckets);
      if (em !== this.slotEm) for (const box of [this.parts, this.dangers]) box.style.setProperty('--s', `${(this.slotEm = em)}em`);
      this.geo = null;
    });
    buckets.forEach((b, order) => {
      let pe = this.partEls.get(b.id);
      const shape = JSON.stringify([b.kind, b.name, b.target, b.target != null && v.pilots[b.target]?.name, b.stages.map((s) => s.slots.map((x) => x.symbol))]);
      if (!pe) {
        const left = b.kind === 'danger';
        const card = el('div', 'part', left ? this.dangers : this.parts);
        const line = svg('g', '', this.leaders);
        line.style.display = 'none';
        pe = { card, left, line, under: svg('polyline', 'ul', line), over: svg('polyline', 'ln', line), glow: svg('polygon', 'glow', line), pin: svg('polygon', 'pin', line), shape: '', done: false, fold: 0 };
        this.partEls.set(b.id, pe);
      }
      if (pe.shape !== shape) {
        pe.shape = shape;
        this.geo = null;
        c.drop(`part${b.id}`);
        pe.card.style.order = String(order);
        pe.done = false;
        clearTimeout(pe.fold);
        pe.fold = 0;
        pe.line.setAttribute('class', `k-${b.kind}`);
        pe.card.innerHTML = `<div class="hd"><span class="name">${esc(targetTitle(b))}</span><em class="num"></em></div><div class="order"${b.target != null ? ` style="--acc:${wears(v.pilots[b.target]).ui}"` : ''}>${esc(targetOrder(b, v.pilots, undefined, k?.strain === 'magma'))}</div><div class="slots">${b.stages
          .map((s, i) => `${i ? `<span class="gate">${LOCK_SVG}<b>→</b></span>` : ''}${s.slots.map((x) => `<i class="slot" data-stage="${i}" style="--c:${SYMBOL_COLOR[x.symbol]}">${symbolSvg(x.symbol, '74%')}<u></u></i>`).join('')}`)
          .join('')}</div><div class="pill">${CHECK}<span>${esc(b.kind === 'core' ? 'CORE' : b.name)} — ${DONE[b.kind]}</span></div>`;
      }
      c.set(`part${b.id}`, JSON.stringify([b.cleared, b.stages.map((s) => [s.locked, s.slots.map((x) => x.filled_by && [x.filled_by.pilot_id, x.filled_by.via])])]), () => {
        const card = pe!.card;
        card.className = `part k-${b.kind}${b.cleared ? ' cleared' : ''}${pe!.done ? ' done' : ''}`;
        card.querySelector('em')!.textContent = b.cleared ? DONE[b.kind] : `${b.filled}/${b.total}`;
        if (b.cleared && !pe!.fold) pe!.fold = window.setTimeout(() => {
          pe!.done = true;
          card.classList.add('done');
          this.geo = null;
        }, FOLD_MS);
        const slots = card.querySelectorAll<HTMLElement>('.slot');
        const gates = card.querySelectorAll<HTMLElement>('.gate');
        let n = 0;
        b.stages.forEach((s, i) => {
          if (i) gates[i - 1].classList.toggle('open', !s.locked);
          for (const x of s.slots) {
            const e = slots[n++];
            e.classList.toggle('locked', s.locked);
            e.classList.toggle('full', !!x.filled_by);
            const who = x.filled_by;
            const tag = e.querySelector('u')!;
            tag.textContent = !who ? '' : who.via === 'relic' ? 'RELIC' : who.pilot_name.slice(0, 5);
            tag.style.background = wears(who).ui;
          }
        });
      });
    });

    // --- pilot strip + relics ---
    const choosing = v.phase === 'card_draft' || v.phase === 'relic_vote';
    c.set('roster', JSON.stringify([v.pilots, connected, v.phase, cannon?.pilots]), () => {
      this.roster.style.setProperty('--n', String(Math.max(1, v.pilots.length)));
      this.roster.innerHTML = v.pilots
        .map((p) => {
          const st = this.catalog.stations.stations.find((s) => s.id === p.station);
          const off = connected[p.id] === false;
          const done = choosing && p.chosen;
          const held = firing && !!cannon?.pilots[p.id];
          const n = p.cards_left, max = Math.max(1, p.cards_max);
          const ammo = `<span class="ammo${n === 0 ? ' dry' : n <= 3 ? ' low' : ''}" title="${n}/${max}">${Array.from({ length: max }, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('')}</span>`;
          const pips = `<span class="pips">${Array.from({ length: p.special_max }, (_, i) => `<i class="${i < p.special_charge ? 'on' : ''}"></i>`).join('')}</span>`;
          const flag = off ? '<em class="lost">OFFLINE</em>' : held ? '<em class="arm">LOCKED</em>' : combat && !firing && n === 0 ? '<em class="lost">RELOAD</em>' : done ? '<em>READY</em>' : '';
          return `<div data-pilot="${p.id}" class="pilot${done ? ' done' : ''}${off ? ' off' : ''}${held ? ' armed' : ''}${combat && p.special_ready ? ' spec' : ''}" style="--acc:${wears(p).ui}">
            <div class="who">${esc(p.name)}${combat ? ` <span>— ${esc(st?.name ?? 'no station')}</span>` : ''}</div>${combat ? pips : ''}<div class="st">${combat ? ammo : `<span class="wait">${esc(st?.name ?? 'no station')}</span>`}${flag}</div></div>`;
        })
        .join('');
    });
    c.set('relics', v.relics.join(','), () => {
      this.relics.innerHTML = v.relics.map((id) => `<span>${esc(this.catalog.relics.relics.find((r) => r.id === id)?.name ?? id)}</span>`).join('');
    });

    // --- everybody agrees, or nothing happens ---
    const here = v.pilots.filter((p) => connected[p.id] !== false);
    const yes = (id: number) => !!crew.ready[id];
    const count = here.filter((p) => yes(p.id)).length;
    const go = crew.go_ms === null ? null : Math.max(1, Math.ceil(crew.go_ms / 1000));
    const said = JSON.stringify([crew.ready, connected, crew.agreed]);

    // --- briefing: a slide stays up until the whole crew has it ---
    c.set('bcrew', v.phase === 'briefing' || clockPhase === 'briefing' ? `${said}${crew.locked_ms > 0}` : '', (key) => {
      const box = this.briefEl.querySelector<HTMLElement>('.bcrew');
      if (box) box.innerHTML = key && crew.locked_ms <= 0 ? `<b>${count} / ${here.length} GOT IT</b>${this.chips(v, connected, yes)}` : '';
    });

    // --- after a battle: the Titan has the stage, the words keep to the edges ---
    const past = v.phase === 'wave_victory';
    c.set('victory', past ? JSON.stringify([v.mode, v.wave_index, v.won, v.total_turns, v.pilots.map((p) => p.plates), said]) : '', (key) => {
      this.victoryEl.classList.toggle('on', key !== '');
      if (!key) return;
      const [head, sub] = sim ? ['SIMULATION COMPLETE', 'READY FOR LIVE DEPLOYMENT'] : v.won ? ['MISSION COMPLETE // COAST SECURED', `${v.war ? `${v.war.sectors.filter((x) => x.status !== 'blackout').length}/${v.war.sectors.length} SECTORS STANDING` : `${v.total_waves}/${v.total_waves} WAVES`} · ${v.total_turns} TURNS · ${v.pilots.filter((p) => p.station && !p.downed).length}/${v.pilots.length} MECHS STANDING`] : [v.war ? `VICTORY // ${v.war.deployment?.place ?? stageLabel(v)} HELD` : `VICTORY // WAVE ${v.wave_index}/${v.total_waves} CLEARED`, `${(v.kaiju?.name ?? 'KAIJU').toUpperCase()} NEUTRALIZED`];
      this.victoryEl.innerHTML = `<div class="vhead">${ol('h1', '', head, true)}<p>${esc(sub)}</p></div><div class="vcrew">${this.chips(v, connected, yes)}<b>${crew.agreed ? 'CREW READY' : 'WAITING FOR CREW'}</b></div>`;
    });

    // --- lobby: the six pilots to choose from, under the mechs already chosen ---
    c.set('roles', v.phase === 'lobby' ? JSON.stringify(v.stations.map((s) => [s.id, s.claimed_by != null ? v.pilots[s.claimed_by]?.name : null, s.claimed_by != null ? v.pilots[s.claimed_by]?.livery_id : null])) : '', (key) => {
      this.roles.classList.toggle('on', key !== '');
      if (!key) return;
      const icons = (t: string) => esc(t).replace(/⚔|🚀|⚡|★|🔒/gu, (x) => `<i class="ic">${x === '🔒' ? LOCK_SVG : symbolSvg(({ '⚔': 'strike', '🚀': 'thrust', '⚡': 'charge', '★': 'wild' } as const)[x]!, '100%')}</i>`);
      this.roles.innerHTML = v.stations
        .map((s) => {
          const def = this.catalog.stations.stations.find((d) => d.id === s.id), who = s.claimed_by != null ? v.pilots[s.claimed_by] : null;
          return `<div class="role${who ? ' on' : ''}" data-role="${s.id}" style="--acc:${livery(s.id, who?.livery_id).ui}"><div class="bust">${faceHtml(s.id, '', who?.livery_id)}<i class="mech">${mechSvg(s.id)}</i>${who ? `<em>${esc(who.name)}</em>` : ''}</div>
            <b>${esc(s.name)}<span> — ${esc(s.title)}</span></b>${who ? `<div class="syms">${DECK_ICONS.map((x) => `<span data-sym="${x}"><i class="ic">${symbolSvg(x, '100%')}</i><b data-k="${who.id}${x}"></b></span>`).join('')}</div>` : ''}<div class="passive"><span>${icons(s.passive_label)}</span></div><small>${esc(def?.special_name ?? '')}<br>${icons(def?.special_label ?? '')}</small></div>`;
        })
        .join('') + `<div class="squad"><strong>SQUAD DECK TOTALS</strong>${DECK_ICONS.map((x) => `<span data-sym="${x}"><i class="ic">${symbolSvg(x, '100%')}</i><b data-k="all${x}"></b></span>`).join('')}<em></em></div>`;
      c.drop('decks');
    });
    // Everybody's icons, and the squad's: what nobody has packed turns amber.
    const packed = here.filter((p) => p.loadout);
    c.set('decks', v.phase === 'lobby' ? JSON.stringify(packed.map((p) => [p.id, p.loadout!.icons])) : '', (key) => {
      if (!key) return;
      const few: string[] = [];
      for (const x of DECK_ICONS) {
        for (const p of packed) this.count(`${p.id}${x}`, p.loadout!.icons[x]);
        const all = packed.reduce((n, p) => n + p.loadout!.icons[x], 0), low = x !== 'wild' && packed.length > 1 && all < LOW_ICONS * packed.length;
        this.count(`all${x}`, all);
        this.roles.querySelector(`.squad [data-sym="${x}"]`)!.classList.toggle('low', low);
        if (low) few.push(SYMBOL_NAME[x]);
      }
      this.roles.querySelector('.squad')!.classList.toggle('on', packed.length > 0);
      this.roles.querySelector('.squad em')!.textContent = few.length ? `LOW ON ${few.join(' + ')}` : '';
    });
    this.rollCounts();

    this.rack.heads.want(v.pilots.map((p) => p.station));
    for (const st of v.stations) this.rack.paint(st.id, livery(st.id, st.claimed_by == null ? 'default' : v.pilots[st.claimed_by]?.livery_id));
    if (v.phase === 'lobby') {
      const cues = new Set<'join' | 'servo' | 'lock'>();
      if (this.crewSize !== null && v.pilots.length > this.crewSize) cues.add('join');
      this.crewSize = v.pilots.length;
      for (const st of v.stations) {
        const seat = st.claimed_by == null ? 'free' : crew.ready[st.claimed_by] ? 'ready' : 'taken', was = this.seats.get(st.id);
        if (was !== undefined && was !== seat) cues.add(seat === 'ready' ? 'lock' : 'servo');
        this.seats.set(st.id, seat);
        // The helmet nods on this very frame, and so does its sound.
        this.rack.seat(st.id, seat);
      }
      for (const what of cues) this.actions.lobby(what);
    }

    // --- bay column: lobby ---
    c.set('lobby', v.phase === 'lobby' ? JSON.stringify([v.pilots.map((p) => [p.name, p.station]), v.appearance.name, said, this.joinUrl, v.briefing_enabled, v.sim_done, go, crew.mission]) : '', (key) => {
      this.lobby.classList.toggle('on', key !== '');
      if (!key) return;
      const qr = qrcode(0, 'M');
      qr.addData(this.joinUrl || location.origin);
      qr.make();
      const rows = v.pilots.length
        ? v.pilots
            .map((p) => {
              const st = v.stations.find((s) => s.id === p.station);
              return `<li class="${connected[p.id] === false ? 'off' : ''} ${st ? 'set' : ''}${yes(p.id) ? ' ok' : ''}" data-chip="${p.id}"><b>${esc(p.name)}</b><span style="color:${st ? livery(st.id, p.livery_id).ui : ''}">${st ? esc(st.name) : 'choosing…'}</span><i>${yes(p.id) ? CHECK : ''}</i></li>`;
            })
            .join('')
        : '<li class="empty">Waiting for pilots: scan to join</li>';
      const sims = crew.mission === 'sim';
      const state = go !== null
        ? `<div class="launch"><b class="count">${go}</b><span>${sims ? 'RUN TRAINING SIM' : 'DEPLOY LIVE — 4 DROPS + THE APEX'}<small>ANY PILOT CAN TAP UNREADY TO CANCEL</small></span></div>`
        : crew.agreed && v.pilots.length >= 2
          ? `<div class="mission"><small>CREW READY — CHOOSE ON ANY PHONE</small><span class="${v.sim_done ? '' : 'hot'}">RUN TRAINING SIM <i>~90s</i></span><span class="${v.sim_done ? 'hot' : ''}">DEPLOY LIVE — 4 DROPS + THE APEX</span></div>`
          : `<div class="state">${v.pilots.length < 2 ? 'NEED 2–6 PILOTS' : v.pilots.some((p) => !p.station) ? 'EVERY PILOT PICKS A STATION' : `${count} / ${here.length} READY`}</div>`;
      this.lobby.innerHTML = `<div class="kick">KAIJU CREW / BREAKWATER</div><h1>STRIKE SQUAD</h1>
        <div class="join"><div class="qr">${qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true })}</div>
        <div class="code"><div class="kick">ROOM</div><h2>${esc(this.room)}</h2><p>${esc(this.joinUrl.replace(/^https?:\/\//, ''))}</p></div></div>
        <ul class="crew">${rows}</ul>${state}
        <button class="toggle${v.briefing_enabled ? ' on' : ''}" data-action="briefing">BRIEFING: ${v.briefing_enabled ? 'ON' : 'OFF'}</button>`;
      this.lobby.querySelector<HTMLButtonElement>('.toggle')!.onclick = () => this.actions.briefing(!v.briefing_enabled);
    });

    // --- bay column: between-wave + end panels ---
    // Strictly state-driven: once the server is in combat these panels are gone, even if the
    // choreography queue (and so the displayed view) has not caught up yet.
    const live = clockPhase === 'combat_turn' || clockPhase === 'turn_climax' || clockPhase === 'chest_cannon';
    const between = !live && choosing;
    const ended = v.phase === 'defeat';
    c.set('phasepanel', between || ended ? JSON.stringify([v.phase, v.pilots.map((p) => [p.name, p.chosen]), v.relic_offers, v.wave, v.total_turns, said, go !== null]) : '', (key) => {
      this.phasePanel.classList.toggle('on', key !== '');
      this.phasePanel.classList.toggle('end', ended);
      if (!key) return;
      const picked = v.pilots.filter((p) => p.chosen).length;
      const ticks = `<div class="cwrap">${this.chips(v, connected, (id) => !!v.pilots[id]?.chosen)}</div>${go !== null || (picked === v.pilots.length && picked > 0) ? '<div class="state ok">CREW READY — DEPLOYING</div>' : `<div class="state">${picked} / ${v.pilots.length} LOCKED IN</div>`}`;
      const kick = `<div class="kick">WAVE ${v.wave_index} CLEARED · SQUAD REPAIRED</div>`;
      if (v.phase === 'card_draft') {
        this.phasePanel.innerHTML = `${kick}<h1>DRAFT A CARD</h1><p>Pick 1 of 3 on your console.</p>${ticks}`;
      } else if (v.phase === 'relic_vote') {
        const offers = v.relic_offers
          .map((r) => `<div class="relic"><h3><span>${esc(r.name)}</span></h3><p>${esc(r.text)}</p>${r.voters.length ? `<div class="votes">${r.voters.map((id) => `<i style="--acc:${wears(v.pilots[id]).ui}">${esc(v.pilots[id]?.name ?? '?')}</i>`).join('')}</div>` : ''}</div>`)
          .join('');
        this.phasePanel.innerHTML = `${kick}<h1>VOTE A RELIC</h1><div class="relicrow">${offers}</div>${ticks}`;
      } else {
        this.phasePanel.innerHTML = `<div class="kick">ALL MECHS OFFLINE</div><h1 class="lose">SQUAD DOWN</h1><p>${esc((v.kaiju?.name ?? 'THE KAIJU').toUpperCase())} IS STILL STANDING</p>
          <div class="stats"><div><small>REACHED</small><b class="num">${stageLabel(v)}</b></div><div><small>TURNS</small><b class="num">${v.total_turns}</b></div></div>
          <div class="cwrap">${this.chips(v, connected, yes)}</div><div class="state${crew.agreed ? ' ok' : ''}">${crew.agreed ? 'BACK TO THE LOBBY' : `${count} / ${here.length} READY TO REGROUP`}</div>`;
      }
    });
    this.placeSpot();
  }
}
