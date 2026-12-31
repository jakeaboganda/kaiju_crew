// The pilots' faces: the TV's own helmets, photographed in every coat by `scripts/render_pilot_portraits.mjs`.
// If a picture is missing the station's standard one stands in, and behind that a drawn helmet.
import { livery, type LiveryId } from './liveries';

export const PILOTS = ['aegis', 'blade_arm', 'artillery', 'thrusters', 'reactor', 'bridge'];
export const portrait = (station: string, id: LiveryId = 'default') => `/assets/pilots/renders/${station}_${id}.webp`;

/** A closed flight helmet, three-quarter view. What tells them apart is the hardware on the shell. */
const KIT: Record<string, string> = {
  aegis: '<path d="M50 9l9 4v21l-9 6-9-6V13z" fill="var(--b)"/>',
  blade_arm: '<path d="M46 26L22 5l10 30zM56 24L78 4 70 34z" fill="var(--a)" stroke="#07090d" stroke-width="2.5"/>',
  artillery: '<path d="M72 30h18v16H72z" fill="var(--b)" stroke="#07090d" stroke-width="2.5"/><circle cx="83" cy="38" r="4.5" fill="var(--v)"/>',
  thrusters: '<path d="M24 34L6 24l12 24zM77 34l18-10-12 24z" fill="var(--b)" stroke="#07090d" stroke-width="2.5"/>',
  reactor: '<path d="M23 60c-12 4-12 20-4 28M77 60c12 4 12 20 4 28" fill="none" stroke="var(--b)" stroke-width="6"/>',
  bridge: '<path d="M77 34L86 4" stroke="#07090d" stroke-width="5"/><path d="M77 34L86 4" stroke="var(--b)" stroke-width="2.5"/><circle cx="86" cy="5" r="4" fill="var(--v)"/>',
};
export function helmetSvg(station: string | null | undefined, id?: LiveryId): string {
  const l = livery(station, id);
  return `<svg class="helm" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice" aria-hidden="true" style="--a:${l.primary};--b:${l.secondary};--v:${l.visor}">
    <path d="M0 0h100v100H0z" fill="#0d131c"/><path d="M8 100c2-16 16-22 42-22s40 6 42 22z" fill="var(--a)" stroke="#07090d" stroke-width="3"/>
    ${KIT[station ?? ''] ?? ''}
    <path d="M50 14c20 0 31 13 31 32 0 12-3 22-9 30l-10 7H38l-10-7c-6-8-9-18-9-30 0-19 11-32 31-32z" fill="var(--a)" stroke="#07090d" stroke-width="3"/>
    <path d="M24 43c6-6 15-8 26-8s20 2 26 8l-4 15c-6 4-13 6-22 6s-16-2-22-6z" fill="var(--v)" stroke="#07090d" stroke-width="3"/>
    <path d="M30 45l16-5-10 18-5-3z" fill="#fff" opacity=".45"/><path d="M42 70h16l-3 9H45z" fill="var(--b)" stroke="#07090d" stroke-width="2.5"/></svg>`;
}

/** The picture over the drawn helmet; one that will not load gives way to the station's standard one, then to the drawing. */
export function faceHtml(station: string | null | undefined, cls = '', id: LiveryId = 'default'): string {
  const known = !!station && PILOTS.includes(station), plain = known ? portrait(station) : '';
  const img = known ? `<img src="${portrait(station, id)}" alt="" draggable="false" onload="this.parentNode.classList.add('lit')" onerror="this.src.endsWith('${plain}')?this.remove():this.src='${plain}'">` : '';
  return `<span class="pface ${cls}" data-livery="${id}" style="--acc:${livery(station, id).ui}">${helmetSvg(station, id)}${img}</span>`;
}

/** Fetch them up front, so a face never waits for a download. */
export function preloadFaces(worn: [string, LiveryId][] = PILOTS.map((s) => [s, 'default'])): void {
  for (const [s, id] of worn) new Image().src = portrait(s, id);
}

/** The station's mech as a badge: one chassis, told apart by what is bolted onto it. */
const HARDWARE: Record<string, string> = {
  aegis: '<path d="M4 34l15-6 15 6v34L19 84 4 68z"/>',
  blade_arm: '<path d="M22 52L6 98l22-34zM78 52l16 46-22-34z"/>',
  artillery: '<path d="M10 6h26v22H10zM64 6h26v22H64z"/>',
  thrusters: '<path d="M32 28L2 6l8 34 22 8zM68 28L98 6l-8 34-22 8z"/>',
  reactor: '<path fill-rule="evenodd" d="M50 2a27 27 0 110 54 27 27 0 010-54zm0 8a19 19 0 100 38 19 19 0 000-38z"/>',
  bridge: '<path d="M30 28L20 0h5l12 26zM64 26L82 2l4 3-14 24zM74 0h20v7H74z"/>',
};
export const mechSvg = (station: string | null | undefined) =>
  `<svg class="mechbadge" viewBox="0 0 100 100" fill="currentColor" aria-hidden="true"><path d="M43 12h14l3 10-4 6H44l-4-6zM24 26l16-2 4 6h12l4-6 16 2 6 14-6 6 4 22-10 2-6-24-2 14H38l-2-14-6 24-10-2 4-22-6-6zM37 62h11l-1 16 2 20H29l5-20zM52 62h11l3 16 5 20H51l2-20z"/>${HARDWARE[station ?? ''] ?? ''}</svg>`;
