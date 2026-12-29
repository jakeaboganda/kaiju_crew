// KAIJU CREW cockpit icon set. Original, hand-plotted 24×24 vector glyphs: flat `currentColor`
// silhouettes with a thick ink outline and ink detail cuts, drawn angular so they stay readable
// at 16–28 px. No assets, no dependencies: every icon is a few path strings.
import type { Symbol } from '../../shared/protocol';
import { symbolSvg } from '../../shared/symbols';

/** n-pointed burst centred on (cx, cy): outer radius ro, inner ri, rotated by `rot` turns. */
function star(cx: number, cy: number, ro: number, ri: number, n: number, rot = 0): string {
  let d = '';
  for (let i = 0; i < n * 2; i++) {
    const a = (i / (n * 2) + rot) * Math.PI * 2 - Math.PI / 2;
    const r = i % 2 ? ri : ro;
    d += `${i ? 'L' : 'M'}${(cx + Math.cos(a) * r).toFixed(1)} ${(cy + Math.sin(a) * r).toFixed(1)}`;
  }
  return d + 'z';
}

/**
 * Path layers, painted in order. Mode:
 *  f  filled silhouette (currentColor) with the ink outline
 *  k  solid ink detail
 *  l  ink detail line
 *  o  currentColor line on an ink under-stroke
 */
type Layer = [mode: 'f' | 'k' | 'l' | 'o', d: string];

const SHIELD = 'M12 1.5L21.5 5v6.5L12 22.5 2.5 11.5V5z';
const CARD = 'M5 2h14v20H5z';
const HEX = 'M12 1l9.5 5.5v11L12 23l-9.5-5.5v-11z';
const CARDS: Layer[] = [
  ['f', 'M10.5 1.5l11 2-2.5 14-11-2z'],
  ['f', 'M3 7h11v15H3z'],
];

const ICONS = {
  // ---- stations -------------------------------------------------------------------------
  blade_arm: [
    ['f', 'M22.5 1.5L21 8l-9.5 9.5-5-5L16 3z'],
    ['f', 'M4 10.5l9.5 9.5-2 2L2 12.5z'],
    ['f', 'M5.5 16.5l2 2-4 4-2-2z'],
    ['l', 'M19.5 4.5L10 14'],
  ],
  reactor: [
    ['f', 'M12 1l9.5 5.5v11L12 23l-9.5-5.5v-11zM12 6.5l-4.8 2.8v5.4l4.8 2.8 4.8-2.8V9.3z'],
    ['f', 'M12 9l3 3-3 3-3-3z'],
  ],
  aegis: [
    ['f', 'M3 2h18v11l-9 9.5L3 13z'],
    ['l', 'M7.5 7l4.5 4 4.5-4M7.5 12l4.5 4 4.5-4'],
  ],
  artillery: [
    ['f', 'M6.5 14l3.5 3.5-7.5 4z'],
    ['f', 'M6.5 9.5L1.5 11l3.5 3.5z'],
    ['f', 'M14.5 17.5L13 22.5 9.5 19z'],
    ['f', 'M22 2l-1 8-6.5 6.5-7-7L14 3z'],
    ['k', 'M16.5 6l1.5 1.5-1.5 1.5L15 7.5z'],
  ],
  bridge: [
    ['o', 'M6 2a8 8 0 000 10M18 2a8 8 0 010 10'],
    ['f', 'M12 9l5 14H7z'],
    ['f', 'M12 3.5l3 3-3 3-3-3z'],
    ['l', 'M9 18h6'],
  ],
  thrusters: [
    ['f', 'M5 12.5h4l-2 9.5z'],
    ['f', 'M15 12.5h4l-2 9.5z'],
    ['f', 'M10 12.5h4l-2 11z'],
    ['f', 'M7.5 1h9l3.5 10H4z'],
    ['l', 'M6.5 6h11'],
  ],

  // ---- card effect kinds (IconKind) -----------------------------------------------------
  damage: [['f', star(12, 12, 11.5, 5.6, 8, 0.02)]],
  damage_all: [
    ['f', star(12, 12, 7.5, 3.6, 8, 0.02)],
    ['f', 'M1 1h6L5 3l2.5 2.5-2 2L3 5 1 7z'],
    ['f', 'M23 1h-6l2 2-2.5 2.5 2 2L21 5l2 2z'],
    ['f', 'M1 23h6l-2-2 2.5-2.5-2-2L3 19l-2-2z'],
    ['f', 'M23 23h-6l2-2-2.5-2.5 2-2L21 19l2-2z'],
  ],
  damage_core: [
    ['f', 'M12 1l9.5 11L12 23 2.5 12z'],
    ['k', 'M12 7.5l4 4.5-4 4.5L8 12z'],
  ],
  shield: [
    ['f', SHIELD],
    ['l', 'M12 5.5v12.5'],
  ],
  heat: [
    ['f', 'M12.5 1c.5 4 5.5 6.5 5.5 12.5 0 5-3 9.5-6 9.5s-6-4-6-8.5c0-3 1.5-5 3-6.5 0 2 .5 3.5 2 4 .5-4-1-7 1.5-11z'],
    ['k', 'M12 20.5c-1.4 0-2.3-1.1-2.3-2.6s1.1-2.5 2.3-3.9c1.2 1.4 2.3 2.4 2.3 3.9s-.9 2.6-2.3 2.6z'],
  ],
  draw: [...CARDS, ['l', 'M8.5 11v7M5 14.5h7']],
  energy: [['f', 'M14.5 1L4 13.5h6L8.5 23 20 9.5h-6.5z']],
  give_energy: [
    ['f', 'M9.5 1.5L2 12h4.5L5 21.5 13 11H8.5z'],
    ['f', 'M13.5 13.5h4V10l6 5.5-6 5.5v-3.5h-4z'],
  ],
  lock_on: [
    ['f', 'M12 4a8 8 0 100 16 8 8 0 000-16zm0 3.5a4.5 4.5 0 110 9 4.5 4.5 0 010-9z'],
    ['f', 'M10.5 0h3v6h-3zM10.5 18h3v6h-3zM0 10.5h6v3H0zM18 10.5h6v3h-6z'],
    ['f', 'M12 10l2 2-2 2-2-2z'],
  ],
  stagger: [
    ['f', star(10, 13.5, 10, 3.6, 4)],
    ['f', star(19, 5.5, 5, 1.9, 4)],
  ],
  topple: [
    ['f', 'M8 1h8v8.5h5.5L12 19 2.5 9.5H8z'],
    ['f', 'M2 20.5h20V23.5H2z'],
  ],
  flick: [['f', 'M1.5 22c1-9 6-14.5 13.5-15.5V2L23.5 9 15 16v-4.5c-4.5.5-8 3.5-9.5 10.5z']],
  cannon: [
    ['f', 'M12 1.5l8.500 5v10.500L12 22.500 3.500 17V6.500z'],
    ['f', star(12, 12, 6.8, 3, 8)],
  ],
  relic_hull_patch: [
    ['f', 'M12 1.200L22 5v7c0 5.500-4.500 9-10 11C6.500 21 2 17.500 2 12V5z'],
    ['l', 'M12 7v10M7 12h10'],
  ],
  relic_aegis_auto_guard: [
    ['f', 'M12 1.200L21 5v6.500L12 22.500 3 11.500V5z'],
    ['f', star(12, 10.5, 5.4, 2.300, 5)],
  ],
  relic_overclocked_triggers: [
    ['f', 'M12 2a10 10 0 11-.010 0z'],
    ['f', 'M13.500 4L7 13h4l-1 7 7-9.500h-4.200z'],
  ],
  relic_extended_magazines: [
    ['f', 'M2 7l5.500-1.500L11 19l-5.500 1.500z'],
    ['f', 'M8.500 3.500h7v18h-7z'],
    ['f', 'M16.500 5.500L22 7l-3.500 13.500L13 19z'],
    ['l', 'M12 9v6M9.500 12h5'],
  ],
  relic_quick_load_mag: [
    ['f', 'M9 2h12v20H9z'],
    ['l', 'M12 7h6M12 12h6M12 17h6'],
    ['f', 'M.8 6l6.700 6-6.700 6v-4z'],
  ],
  relic_kinetic_spillover: [
    ['f', 'M2 3h9v9H2z'],
    ['f', 'M12.500 10.500L22.500 12l-2.800 2.800 2.500 2.500-4.400 4.400-2.500-2.500L12.500 22z'],
    ['l', 'M4.500 7.500h4'],
  ],
  heal: [['f', 'M8.5 2h7v6.5H22v7h-6.5V22h-7v-6.5H2v-7h6.5z']],
  cleanse: [
    ['f', 'M12 1l6.5 10c1 1.8 1.5 3 1.5 4.5a8 8 0 01-16 0c0-1.5.5-2.7 1.5-4.5z'],
    ['l', 'M12 11v7M8.5 14.5h7'],
  ],
  mark: [
    ['f', 'M8 2h14.5l-4.5 5 4.5 5H8z'],
    ['f', 'M3.5 1h3.5v22H3.5z'],
  ],
  firewall: [
    ['f', 'M1 4h22v16H1z'],
    ['l', 'M1 9.5h22M1 14.5h22M8 4v5.5M16 4v5.5M12 9.5v5M6.5 14.5V20M17.5 14.5V20'],
  ],
  evade: [
    ['f', 'M1 5.5h6.5v2.5H1zM1 10.75h9v2.5H1zM1 16h6.5v2.5H1z'],
    ['f', 'M9.5 3h6l7 9-7 9h-6l7-9z'],
  ],
  reduce: [
    ['f', 'M2 2.5l10 6.5 10-6.5V8l-10 6.5L2 8z'],
    ['f', 'M2 11.5l10 6.5 10-6.5V17l-10 6.5L2 17z'],
  ],
  power: [
    ['f', HEX],
    ['k', 'M12 5.5l5.5 6.5h-3.3v6h-4.4v-6H6.5z'],
  ],
  carry: [
    ['f', 'M8 2.5l7 2.5v5.5L8 20 1 10.5V5z'],
    ['f', 'M13.5 14h4v-3.5l6 5.5-6 5.5V18h-4z'],
  ],
  anti_pierce: [
    ['o', 'M12 1.2L22 4.8v7L12 23 2 11.8v-7z'],
    ['f', 'M12 6l5.5 2v3.5L12 17.5 6.5 11.5V8z'],
  ],
  copy: [
    ['f', 'M8.5 2H22v13.5H8.5z'],
    ['f', 'M2 8.5h13.5V22H2z'],
  ],
  junk: [
    ['f', CARD],
    ['l', 'M8.5 8l7 8M15.5 8l-7 8'],
  ],
  counter: [['f', 'M2.5 2.5h4V10a3.5 3.5 0 003.5 3.5h5V9.5L23.5 16 15 22.5v-4.5h-5A8 8 0 012.5 10z']],

  // ---- mechanics & keywords --------------------------------------------------------------
  redline: [
    ['f', 'M1 19a11 11 0 0122 0h-4.5a6.5 6.5 0 00-13 0z'],
    ['f', 'M10.2 18.5L18.5 6l1.8 1.2-5.8 12.8z'],
    ['f', 'M12 16.5l2.5 2.5-2.5 2.5-2.5-2.5z'],
  ],
  pierce: [
    ['f', 'M10 1h4v6h-4zM10 17h4v6h-4z'],
    ['f', 'M1 10.2h14V6.5l8.5 5.5-8.5 5.5v-3.7H1z'],
  ],
  repair: [['f', 'M21.5 6.5l-4 4-3-1-1-3 4-4a6 6 0 00-7.6 7.6L2 18l4 4 7.9-7.9a6 6 0 007.6-7.6z']],
  exhaust: [
    ['f', 'M4.5 2h11.5v12.5l-4 2.5-2 5H4.5z'],
    ['f', 'M15 18h3v3h-3zM19.5 13.5H22V16h-2.5zM19 20.5h2.5V23H19z'],
  ],
  retain: [
    ['f', 'M8.5 4.5h7v15h-7z'],
    ['f', 'M1 2h6v3.5H4.5v13H7V22H1z'],
    ['f', 'M23 2h-6v3.5h2.5v13H17V22h6z'],
  ],
  jam: [
    ['f', 'M2 3h14v4.5H2zM8 9.75h14v4.5H8zM4 16.5h12V21H4z'],
    ['f', 'M18.5 3H22v4.5h-3.5zM1 9.75h4.5v4.5H1zM18.5 16.5H22V21h-3.5z'],
  ],
  overheat: [
    ['f', 'M12 1.5L23 21.5H1z'],
    ['k', 'M10.8 8h2.4l-.5 7h-1.4zM10.8 16.5h2.4v2.4h-2.4z'],
  ],
  unplayable: [
    ['f', 'M12 2a10 10 0 100 20 10 10 0 000-20zm0 4a6 6 0 110 12 6 6 0 010-12z'],
    ['f', 'M5.5 16.5l11-11 2 2-11 11z'],
  ],
  hull: [
    ['f', 'M7 2h10l5.5 10L17 22H7L1.5 12z'],
    ['l', 'M9.5 7.5h5l2.5 4.5-2.5 4.5h-5L7 12z'],
  ],
  attack: [['f', 'M5 2h4L5.5 22h-4zM11.5 2h4L12 22H8zM18 2h4l-3.5 20h-4z']],
  charge: [
    ['f', 'M4 1h16v4.5L14.5 12l5.5 6.5V23H4v-4.5L9.5 12 4 5.5z'],
    ['l', 'M8 19.5h8'],
  ],
  salvage: [
    ['f', 'M2 7l10-5 10 5v10l-10 5-10-5z'],
    ['l', 'M2 7l10 5 10-5M12 12v10'],
  ],
  relic: [
    ['f', 'M6 2.5h12l5 6.5-11 13L1 9z'],
    ['l', 'M1 9h22M8.5 9L12 22M15.5 9L12 22'],
  ],
  cards: CARDS,
  ready: [['f', 'M1.5 13l4.5-4.5 4.5 4.5 8-9.5 4.5 4-12.5 14z']],
  upgrade: [['f', star(12, 12.5, 11.5, 4.8, 5)]],
  incoming: [
    ['f', 'M9 1h6v7.5h5L12 17 4 8.5h5z'],
    ['f', 'M2 14.5h3.5v5h13v-5H22V23H2z'],
  ],
  timer: [
    ['f', 'M12 4a9.5 9.5 0 100 19 9.5 9.5 0 000-19z'],
    ['f', 'M9.5 0h5v3h-5z'],
    ['l', 'M12 8v6l4 2.5'],
  ],
} satisfies Record<string, Layer[]>;

export type IconName = keyof typeof ICONS;
export const ICON_NAMES = Object.keys(ICONS) as IconName[];

/** Station id -> its accent colour (also used for card frames). */
export const STATION_COLOR: Record<string, string> = {
  blade_arm: '#ff4d5e', reactor: '#ffc928', aegis: '#3fc8ff', artillery: '#b4e84a', bridge: '#b98cff', thrusters: '#ff8a3c',
};

export const isIcon = (n: string | null | undefined): n is IconName => !!n && Object.prototype.hasOwnProperty.call(ICONS, n);

export function Icon({ name, size = 20, color, class: cls }: { name: IconName; size?: number; color?: string; class?: string }) {
  const layers: Layer[] = ICONS[name] ?? ICONS.junk;
  return (
    <svg class={`ki${cls ? ` ${cls}` : ''}`} width={size} height={size} viewBox="0 0 24 24" style={color ? { color } : undefined} aria-hidden="true" focusable="false">
      {layers.map(([m, d], i) =>
        m === 'f' ? (
          <path key={i} d={d} fill="currentColor" fill-rule="evenodd" stroke="var(--ki-ink,#07090d)" stroke-width="2.4" stroke-linejoin="miter" stroke-miterlimit="2.5" paint-order="stroke" />
        ) : m === 'k' ? (
          <path key={i} d={d} fill="var(--ki-ink,#07090d)" />
        ) : m === 'l' ? (
          <path key={i} d={d} fill="none" stroke="var(--ki-ink,#07090d)" stroke-width="1.9" stroke-linecap="square" stroke-linejoin="miter" />
        ) : (
          <g key={i} fill="none" stroke-linecap="square">
            <path d={d} stroke="var(--ki-ink,#07090d)" stroke-width="4.6" />
            <path d={d} stroke="currentColor" stroke-width="2.4" />
          </g>
        ),
      )}
    </svg>
  );
}

/** One of the five game symbols (same drawing as the TV). */
export function Sym({ s, size = 24 }: { s: Symbol; size?: number }) {
  return <span class="symwrap" dangerouslySetInnerHTML={{ __html: symbolSvg(s, size) }} />;
}

/** Station emblem; falls back to the reactor hex for an unknown station id. */
export function StationIcon({ station, size = 20 }: { station: string | null | undefined; size?: number }) {
  return <Icon name={isIcon(station) ? station : 'power'} size={size} />;
}
