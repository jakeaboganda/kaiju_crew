// The five icons the whole game is played with. The TV and the phones draw them from this one file,
// so the glyph in a pilot's hand is exactly the glyph waiting in the bucket.
import type { Symbol } from './protocol';

export const SYMBOL_COLOR: Record<Symbol, string> = {
  strike: '#ff6b2b', shield: '#00d4ff', charge: '#ffd166', thrust: '#4ade80', wild: '#ffffff',
};
export const SYMBOL_NAME: Record<Symbol, string> = {
  strike: 'STRIKE', shield: 'SHIELD', charge: 'CHARGE', thrust: 'THRUST', wild: 'WILD',
};

/** 24×24 paths. `f`: filled silhouette with an ink outline. `l`: ink detail line. */
const GLYPH: Record<Symbol, ['f' | 'l', string][]> = {
  strike: [
    ['f', 'M22.5 1.5L21 7.5 9.8 18.7 5.3 14.2 16.5 3z'],
    ['f', 'M3.6 11.4l9 9-2.2 2.2-9-9z'],
    ['f', 'M4.4 17.2l2.4 2.4L3.6 22.8 1.2 20.4z'],
    ['l', 'M19 5L9 15'],
  ],
  shield: [
    ['f', 'M12 1.5L21.5 5v6.5L12 22.5 2.5 11.5V5z'],
    ['l', 'M12 6v11.5M7 9.5h10'],
  ],
  charge: [['f', 'M14.5 1L4 13.5h6L8.5 23 20 9.5h-6.5z']],
  thrust: [
    ['f', 'M12 1c3.6 2.6 5 6 5 10v5H7v-5c0-4 1.400-7.400 5-10z'],
    ['f', 'M7 10.500L3 15v5l4-2zM17 10.500l4 4.500v5l-4-2z'],
    ['f', 'M9 17.500h6l-3 5.800z'],
    ['l', 'M9.800 9h4.400'],
  ],
  wild: [['f', 'M12 .8l3 7.200 7.800.6-5.900 5.100 1.800 7.600-6.700-4-6.700 4 1.800-7.600L1.200 8.600 9 8z']],
};

export function symbolSvg(s: Symbol, size: number | string = 24, extra = ''): string {
  const fill = s === 'wild' ? 'url(#kc-prism)' : SYMBOL_COLOR[s];
  const body = GLYPH[s]
    .map(([m, d]) =>
      m === 'f'
        ? `<path d="${d}" fill="${fill}" stroke="#07090d" stroke-width="2.4" stroke-linejoin="miter" paint-order="stroke"/>`
        : `<path d="${d}" fill="none" stroke="#07090d" stroke-width="1.8" stroke-linecap="square"/>`,
    )
    .join('');
  return `<svg class="sym sym-${s}" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" ${extra}>${body}</svg>`;
}

export const LOCK_SVG = `<svg class="padlock" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11V7.500a5 5 0 0110 0V11" fill="none" stroke="#07090d" stroke-width="5.500"/><path d="M7 11V7.500a5 5 0 0110 0V11" fill="none" stroke="#f3efe2" stroke-width="2.600"/><path d="M3.500 10.500h17V22h-17z" fill="#ffd166" stroke="#07090d" stroke-width="2.200"/><path d="M12 14v4" stroke="#07090d" stroke-width="3"/></svg>`;

/** The Wild gradient lives once per page; every wild glyph points at it. */
export function installPrism(): void {
  if (document.getElementById('kc-prism')) return;
  const d = document.createElement('div');
  d.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
  d.innerHTML = '<svg width="0" height="0"><defs><linearGradient id="kc-prism" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff8fb1"/><stop offset=".3" stop-color="#fff"/><stop offset=".55" stop-color="#9be8ff"/><stop offset=".8" stop-color="#fff3a8"/><stop offset="1" stop-color="#b6ffcf"/></linearGradient></defs></svg>';
  document.body.appendChild(d);
}
