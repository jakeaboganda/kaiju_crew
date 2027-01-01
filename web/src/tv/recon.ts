// Over the helicopter pictures: what command knows about the drop, typed onto the tube, and who is go.
// The server keeps the phase open until every pilot has confirmed; this only shows it.
import { HEART } from '../shared/hearts';
import { faceHtml } from '../shared/pilots';
import type { ReconView, TvStateView } from '../shared/protocol';
import { wears } from '../shared/words';

/** Phosphor characters per second, and how long after the picture comes up they start. */
const TYPE_CPS = 62;
const TYPE_AFTER_MS = 700;
export const GREEN_MS = 1000;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const hearty = (s: string) => esc(s).replaceAll(HEART, `<span class="h">${HEART}</span>`);

export class ReconBoard {
  readonly root = document.createElement('div');
  private file = document.createElement('section');
  private crew = document.createElement('section');
  private green = document.createElement('div');
  private keys = { file: '', crew: '' };
  private typed: { el: HTMLElement; text: string; from: number; shown: number }[] = [];
  private since = 0;

  constructor(parent: HTMLElement) {
    this.root.className = 'recon';
    this.file.className = 'dossier';
    this.crew.className = 'dropcheck';
    this.green.className = 'allgreen';
    this.green.innerHTML = '<b>ALL STATIONS GREEN</b><span>INITIATING DROP!</span>';
    this.root.append(this.file, this.crew, this.green);
    parent.appendChild(this.root);
  }

  get up() {
    return this.root.classList.contains('on');
  }

  show(on: boolean) {
    if (on === this.up) return;
    this.root.classList.toggle('on', on);
    this.root.classList.remove('go');
    this.keys = { file: '', crew: '' };
    this.since = performance.now();
  }
  /** The last pilot is in: the paperwork goes, the order flashes. */
  go() {
    this.root.classList.add('go');
  }

  update(v: TvStateView, recon: ReconView | null | undefined, connected: boolean[], strains: { id: string; name: string; color: string }[]) {
    if (!this.up || !recon) return;
    const b = recon.brief, file = JSON.stringify(b);
    if (file !== this.keys.file) {
      this.keys.file = file;
      const strain = strains.find((s) => s.id === b.breach_strain);
      const row = (label: string, value: string) => `<dt>${label}</dt><dd>${value}</dd>`;
      this.file.innerHTML = `
        <header><small>${esc(b.code ?? 'SHATTERDOME COMMAND')}</small><h2>OPERATION DROP ${String(b.drop).padStart(2, '0')}</h2><h3>${esc(b.sector_name)}</h3></header>
        <dl>${row('THREAT', `<b>${esc(b.kaiju_name)}</b>${strain ? `<i class="strain" style="--c:${strain.color}">${esc(strain.name)} STRAIN</i>` : ''}`)}
        ${b.sector_modifier ? row('SECTOR MOD', hearty(b.sector_modifier)) : ''}
        ${b.active_map_actions.map((a) => row('IN PLAY', `${esc(a.name)} <s>${esc(v.pilots[a.pilot]?.name ?? '')}</s>`)).join('')}</dl>
        <p class="dispatch"></p>${strain && b.strain_text ? `<p class="addendum" style="--c:${strain.color}"></p>` : ''}`;
      let from = Math.max(performance.now(), this.since + TYPE_AFTER_MS);
      this.typed = [];
      for (const [sel, text] of [['.dispatch', b.flavor_text], ['.addendum', b.strain_text]] as const) {
        const el = this.file.querySelector<HTMLElement>(sel);
        if (!el || !text) continue;
        // The whole text holds its place from the start, so nothing jumps while it is typed.
        el.innerHTML = '<span></span><u></u>';
        this.typed.push({ el, text, from, shown: -1 });
        from += (text.length / TYPE_CPS) * 1000 + 250;
      }
    }
    for (const t of this.typed) {
      const n = Math.max(0, Math.min(t.text.length, Math.floor(((performance.now() - t.from) / 1000) * TYPE_CPS)));
      if (n === t.shown) continue;
      t.shown = n;
      (t.el.firstChild as HTMLElement).textContent = t.text.slice(0, n);
      (t.el.lastChild as HTMLElement).textContent = t.text.slice(n);
      t.el.classList.toggle('typing', n > 0 && n < t.text.length);
    }
    const crew = JSON.stringify([recon.drop_ready, connected, v.pilots.map((p) => [p.name, p.station, p.livery_id])]);
    if (crew === this.keys.crew) return;
    this.keys.crew = crew;
    this.crew.innerHTML = v.pilots.map((p) => {
      const here = connected[p.id] !== false, on = recon.drop_ready[p.id];
      const role = v.stations.find((s) => s.id === p.station)?.title ?? '';
      return `<div class="${!here ? 'gone' : on ? 'ready' : ''}" style="--c:${wears(p).ui}">${faceHtml(p.station, '', p.livery_id)}<span><b>${esc(p.name)} // ${esc(role)}</b><em>${!here ? 'NO SIGNAL' : on ? 'DROP READY ✓' : 'STANDBY'}</em></span></div>`;
    }).join('');
  }
}
