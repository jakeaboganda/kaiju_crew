// The pilots' own moment: a diagonal slash of colour across the frozen battle with the face of whoever is
// about to act, split between two or three when they did it together. Hits that broke nothing only get the
// small strip of faces down the left edge. The faces are the solid helmets of the lobby; a pilot whose model is
// not there keeps the flat portrait, with a flare drawn over its visor.
import { faceHtml, preloadFaces } from '../shared/pilots';
import { headLivery, type HeadStage, type Mood } from './heads';

export interface Face { station: string; name: string }
export const CUT_MS = { solo: 800, tag: 850 };
/** The cut-in is off the screen this long before the world moves again. */
const OUT_MS = 90;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export class CutIn {
  private box = document.createElement('div');
  private side = document.createElement('div');
  private out = document.createElement('div');
  private timers = { box: 0, side: 0, out: 0 };

  constructor(root: HTMLElement, private heads: () => HeadStage) {
    this.box.className = 'cutin';
    this.side.className = 'sidestrip';
    this.out.className = 'outcome';
    root.append(this.out, this.side, this.box);
    preloadFaces();
  }

  /** One, two or three faces and what they are about to do. Returns how long the world has to hold still. */
  show(faces: Face[], tag: string, line: string): number {
    // The last beat's stamp and faces make way at once.
    this.wipe('out');
    this.wipe('side');
    const list = faces.slice(0, 3), ms = list.length > 1 ? CUT_MS.tag : CUT_MS.solo;
    this.box.dataset.n = String(list.length);
    this.box.innerHTML = `<i class="dim"></i><div class="band" style="--vis:${list.length > 1 ? '#f4f7fb' : headLivery(list[0]?.station).visor}">${list
      .map((f, i) => `<div class="pane" style="--acc:${headLivery(f.station).ui};--deep:${headLivery(f.station).coat[0]};--vis:${headLivery(f.station).visor};--i:${i}"><i class="speed"></i>${this.face(f.station)}</div>`)
      .join('')}</div><div class="words" style="--acc:${headLivery(list[0]?.station).ui}"><small>[${esc(tag)}]</small><b style="--len:${Math.max(8, line.length)}">${esc(line)}</b></div>`;
    this.light(this.box, list, () => 'cut', list.length > 1 ? 0.06 : 0);
    this.play(this.box, 'box', ms, OUT_MS);
    return ms;
  }

  private face(station: string) {
    return this.heads().has(station) ? '<span class="pface live"><canvas></canvas></span>' : faceHtml(station, 'flat', headLivery(station).id);
  }
  /** Hand the canvases just made to the stage that draws into them. */
  private light(box: HTMLElement, faces: (Face & { mood?: Mood })[], mood: (f: Face & { mood?: Mood }) => Mood, stagger: number) {
    const spans = [...box.querySelectorAll('.pface')];
    this.heads().show(faces.flatMap((f, i) => {
      const out = spans[i]?.querySelector('canvas');
      return out ? [{ station: f.station, mood: mood(f), delay: i * stagger, out }] : [];
    }));
  }
  /** The blow lands: every face on screen feels it. */
  land() {
    this.heads().land();
  }

  /** The faces behind a volley, or the ones it went through. */
  strip(faces: (Face & { mood?: Mood })[], ms: number) {
    this.side.innerHTML = faces.map((f, i) => `<div style="--acc:${headLivery(f.station).ui};--i:${i}"${f.mood ? ` class="${f.mood}"` : ''}>${this.face(f.station)}<b>${esc(f.name)}</b></div>`).join('');
    this.light(this.side, faces, (f) => f.mood ?? 'act', 0.045);
    this.play(this.side, 'side', ms, 160);
  }

  /** What came of it. */
  outcome(text: string, sub: string, kind: 'good' | 'gold' | 'bad', ms: number) {
    this.out.innerHTML = `<div class="${kind}"><b style="--len:${Math.max(10, text.length)}">${esc(text)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
    this.play(this.out, 'out', ms, 140);
  }

  private play(e: HTMLElement, key: 'box' | 'side' | 'out', ms: number, fade: number) {
    clearTimeout(this.timers[key]);
    e.classList.remove('on', 'off');
    void e.offsetWidth;
    e.classList.add('on');
    this.timers[key] = window.setTimeout(() => {
      e.classList.add('off');
      this.timers[key] = window.setTimeout(() => {
        e.classList.remove('on', 'off');
        e.innerHTML = '';
      }, fade);
    }, ms - (key === 'box' ? fade : 0));
  }
  private wipe(k: 'box' | 'side' | 'out') {
    clearTimeout(this.timers[k]);
    this[k].classList.remove('on', 'off');
    this[k].innerHTML = '';
  }
  clear() {
    for (const k of ['box', 'side', 'out'] as const) this.wipe(k);
  }
}
