// The War Room's words, colours and glyphs, shared by the TV map and the phones.
import type { BreachStrain, SectorId, TvStateView, WarView } from './protocol';

export const STRAIN: Record<BreachStrain, { name: string; ui: string }> = {
  cryo: { name: 'CRYO', ui: '#5ce1ff' },
  magma: { name: 'MAGMA', ui: '#ff7a3c' },
  emp: { name: 'EMP', ui: '#cf8bff' },
  armored: { name: 'ARMORED', ui: '#c3ccd8' },
};

/** 24×24, drawn in `currentColor`. */
const SECTOR: Record<SectorId | 'hq', string> = {
  naval_drydock: '<path d="M2 15h20l-3 6H5z"/><path d="M9 15V9h6v6zM11 9V5h2v4z"/><path d="M4 13V3h12M16 3v4" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  power_grid: '<path d="M9 2h6l1 5 5 1v2h-4.500l2.500 12h-2.500L12 16l-4.500 6H5l2.500-12H3V8l5-1z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M13 7l-4 6h3l-1 4 4-6h-3z"/>',
  munitions_depot: '<path d="M3 21V10c0-3 1-5 2.500-7C7 5 8 7 8 10v11zM9.500 21V10c0-3 1-5 2.500-7 1.500 2 2.500 4 2.500 7v11zM16 21V10c0-3 1-5 2.500-7C20 5 21 7 21 10v11z"/>',
  comms_array: '<path d="M12 11l5 11h-2.500L12 16l-2.500 6H7z"/><circle cx="12" cy="8" r="2.200"/><path d="M7.500 12.500a6.300 6.300 0 010-9M16.500 12.500a6.300 6.300 0 000-9M4.500 15a10 10 0 010-14M19.500 15a10 10 0 000-14" fill="none" stroke="currentColor" stroke-width="1.700"/>',
  rift_barrier: '<path d="M12 2l9 3.500V12c0 5-4 8.500-9 10-5-1.500-9-5-9-10V5.500z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M13 5l-4 6 4 2-3 6 6-7-4-2 3-5z"/>',
  hq: '<path d="M3 22V12h4V8h3V3h4v5h3v4h4v10h-7v-5h-4v5z"/>',
};
export const sectorSvg = (id: SectorId | 'hq', size: number | string = 24) => `<svg class="sector" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${SECTOR[id]}</svg>`;
export const SECTOR_PATHS = SECTOR;
export const SNOW_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1.500v21M2.900 6.700l18.200 10.600M2.900 17.300L21.100 6.700M9 3l3 3 3-3M9 21l3-3 3 3M3.500 10.300l4.100-1.100L6.500 5M20.500 13.700l-4.100 1.100 1.100 4.200M3.500 13.700l4.100 1.100L6.500 19M20.500 10.300l-4.100-1.100L17.500 5" fill="none" stroke="currentColor" stroke-width="1.900" stroke-linecap="round"/></svg>';

const two = (n: number) => String(n).padStart(2, '0');
/** Where in the night this is: `DROP 02/04`, `BASE DEFENSE`, `FINALE`, or the plain wave. */
export function stageLabel(s: Pick<TvStateView, 'mode' | 'sim_step' | 'wave_index' | 'total_waves' | 'war'>): string {
  if (s.mode === 'training_sim') return `SIM ${s.sim_step}/4`;
  const w = s.war;
  if (!w) return `WAVE ${s.wave_index}/${s.total_waves}`;
  if (w.deployment?.kind === 'base_defense') return 'BASE DEFENSE';
  return w.finale || w.deployment?.kind === 'apex' ? 'FINALE' : `DROP ${two(w.drop)}/${two(w.drops)}`;
}
/** The battlefield modifier of the drop that is on: `HIGH VOLTAGE: SPECIALS IN 2 ACTIONS`. */
export const modifier = (w: WarView | null) => (w?.deployment?.mod_name ? { name: w.deployment.mod_name, text: w.deployment.mod_text ?? '' } : null);
export const sectorOf = (w: WarView, id: SectorId | null | undefined) => w.sectors.find((x) => x.id === id);
export const mmss = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${two(Math.floor(s / 60))}:${two(s % 60)}`; };
