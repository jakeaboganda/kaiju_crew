// "Adaptive Music & Bullet-Time Look": the sandbox section (`/tv?demo=climax`) that pins the
// soundtrack and the bullet-time grade to any state and tunes them live.
import { BULLET_RATE, MUSIC_TRACKS, STEM_NAMES, type AdaptiveMusicDirector, type MixState, type MusicTrack, type StemName } from './audio/AdaptiveMusicDirector';
import type { ArcaneImpactPass } from './post';

export interface MusicTabHost {
  musicPin: Partial<MixState> | null;
  readonly audio: { readonly musicDev: AdaptiveMusicDirector | null; unlock(): Promise<void>; triggerSilenceVacuum(ms?: number): void; duckForImpact(db: number, a?: number, h?: number, r?: number): void };
  readonly fx: { impact: ArcaneImpactPass };
}

const BOX = 'color:#e8eef6;background:#0b0e14cc;border:1px solid #2b3648;font:inherit;letter-spacing:.04em';

export function musicTab(host: MusicTabHost, panel: HTMLElement) {
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, parent: HTMLElement, css = '', text = '') => {
    const n = document.createElement(tag);
    n.style.cssText = css;
    n.textContent = text;
    parent.appendChild(n);
    return n;
  };
  const box = el('details', panel, `${BOX};padding:5px 10px;width:250px`);
  box.dataset.role = 'music';
  el('summary', box, 'cursor:pointer;text-transform:uppercase', 'Adaptive Music & Bullet-Time Look');
  const body = el('div', box, 'display:flex;flex-direction:column;gap:5px;margin-top:6px');
  const music = () => host.audio.musicDev;
  const pin = (p: Partial<MixState>) => {
    void host.audio.unlock();
    host.musicPin = { ...host.musicPin, ...p };
  };

  const head = el('div', body, 'display:flex;align-items:center;gap:7px');
  const led = el('i', head, 'width:11px;height:11px;border-radius:50%;background:#5ce1e6;opacity:.15;flex:none');
  const read = el('span', head, 'font-variant-numeric:tabular-nums');
  read.dataset.role = 'music-read';

  const pick = el('select', body, `${BOX};padding:3px`);
  for (const t of ['follow the game', ...MUSIC_TRACKS]) el('option', pick, '', t).setAttribute('value', t);
  pick.onchange = () => {
    if (MUSIC_TRACKS.includes(pick.value as MusicTrack)) pin({ track: pick.value as MusicTrack });
    else if (host.musicPin) {
      const { track: _, ...rest } = host.musicPin;
      host.musicPin = Object.keys(rest).length ? rest : null;
    }
  };

  const grid = el('div', body, 'display:grid;grid-template-columns:1fr 1fr;gap:4px');
  const button = (label: string, run: () => void, wide = false) => {
    const b = el('button', grid, `${BOX};padding:4px 6px;text-align:left;cursor:pointer${wide ? ';grid-column:1/-1' : ''}`, label);
    b.onclick = run;
    return b;
  };
  button('Hangar', () => pin({ scene: 'hangar' }));
  button('Bullet-Time (0.68x + Desat)', () => pin({ scene: 'bullet' }));
  let riser = 0;
  const stopRiser = () => window.clearInterval(riser);
  button('Last 4.5s Riser', () => {
    stopRiser();
    const t0 = performance.now();
    riser = window.setInterval(() => {
      const left = 4.5 - (performance.now() - t0) / 1000;
      if (left > 0) pin({ scene: 'riser', remaining: Math.ceil(left * 10) / 10 });
      else {
        stopRiser();
        pin({ scene: 'climax' });
      }
    }, 50);
  });
  button('Turn Climax (1.00x + Full Color)', () => pin({ scene: 'climax' }));
  button('Toggle Redline', () => pin({ redline: !host.musicPin?.redline }));
  button('Toggle Phase 2', () => pin({ phase2: !host.musicPin?.phase2, track: 'wave3_kraken' }));
  button('65ms Silence Drop', () => host.audio.triggerSilenceVacuum(65));
  button('Duck -12dB', () => host.audio.duckForImpact(-12, 5, 150, 400));
  button('Test Loop Seam (End - 2.5s)', () => {
    pin({ scene: 'climax' });
    music()?.testSeam(2.5);
  }, true);
  button('Follow the game again', () => {
    host.musicPin = null;
    pick.selectedIndex = 0;
  }, true);
  // Any other state button ends a running riser.
  grid.addEventListener('click', (e) => { if (!(e.target as HTMLElement).textContent?.includes('Riser')) stopRiser(); }, true);

  const slider = (label: string, min: number, max: number, value: number, set: (v: number) => void) => {
    const row = el('label', body, 'display:grid;grid-template-columns:1fr 34px;gap:2px 6px');
    el('span', row, '', label);
    const out = el('b', row, 'text-align:right', value.toFixed(2));
    const input = el('input', row, 'grid-column:1/-1;width:100%;margin:0;accent-color:#5ce1e6');
    Object.assign(input, { type: 'range', min: String(min), max: String(max), step: '0.01', value: String(value) });
    input.dataset.tune = label;
    input.oninput = () => {
      out.textContent = (+input.value).toFixed(2);
      set(+input.value);
    };
  };
  slider('bulletTimePlaybackRate', 0.5, 1, BULLET_RATE, (v) => music()?.setBulletRate(v));
  slider('bulletTimeDesat', 0, 1, host.fx.impact.bulletTimeDesat, (v) => (host.fx.impact.bulletTimeDesat = v));
  slider('focalColorProtect', 0, 1, host.fx.impact.focalColorProtect, (v) => (host.fx.impact.focalColorProtect = v));

  const mutes = el('div', body, 'display:flex;gap:9px');
  for (const n of STEM_NAMES) {
    const l = el('label', mutes, 'display:flex;align-items:center;gap:3px;cursor:pointer');
    const c = el('input', l, 'margin:0');
    c.type = 'checkbox';
    c.checked = true;
    c.onchange = () => music()?.muteStem(n as StemName, !c.checked);
    el('span', l, '', n);
  }

  const tick = () => {
    requestAnimationFrame(tick);
    if (!box.open) return;
    const i = music()?.info();
    read.textContent = i ? `${i.track} · ${i.bpm.toFixed(1)} BPM · ${i.rate.toFixed(2)}x` : 'silent (click to enable sound)';
    led.style.opacity = i ? String(0.15 + 0.85 * Math.max(0, 1 - i.beat * 4)) : '0.15';
  };
  tick();
}
