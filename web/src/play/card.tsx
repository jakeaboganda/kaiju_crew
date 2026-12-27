import type { CardIcon, CardView, IconKind } from '../shared/protocol';

// One stroke glyph per icon kind (24×24 viewBox) and its accent colour.
const GLYPH: Record<IconKind, [string, string]> = {
  damage: ['M5 19l2.5-.5L19 7V4h-3L4.5 15.5zM14 6l4 4M4 20l3-3', '#ff6b5e'],
  damage_all: ['M12 2v5M12 17v5M2 12h5M17 12h5M5 5l3.5 3.5M15.5 15.5L19 19M19 5l-3.5 3.5M8.5 15.5L5 19', '#ff6b5e'],
  damage_core: ['M12 3l8 9-8 9-8-9zM12 8l3.5 4-3.5 4-3.5-4z', '#ff6b5e'],
  shield: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z', '#5cc8ff'],
  heat: ['M12 3c1 4 5 6 5 11a5 5 0 01-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-4-1-6 1-10z', '#ffb02e'],
  draw: ['M7 4h10v16H7zM4 7v12M20 7v12', '#7dffa8'],
  energy: ['M13 2L5 13h6l-1 9 8-11h-6z', '#ffe45c'],
  give_energy: ['M11 2L4 12h5l-1 8 7-10h-5zM16 15h6M19 12l3 3-3 3', '#ffe45c'],
  lock_on: ['M12 2v5M12 17v5M2 12h5M17 12h5M12 8a4 4 0 100 8 4 4 0 000-8z', '#ff7bd5'],
  stagger: ['M3 8l5 4-5 4M10 8l5 4-5 4M17 8l4 4-4 4', '#c79bff'],
  topple: ['M5 4h14M12 7v12M6 13l6 6 6-6', '#c79bff'],
  flick: ['M4 18c2-8 8-12 15-12M13 3l6 3-3 6', '#7dffa8'],
  sync: ['M12 3a9 9 0 019 9M12 21a9 9 0 01-9-9M21 6v6h-6M3 18v-6h6', '#5cf0ff'],
  heal: ['M12 5v14M5 12h14M12 3a9 9 0 100 18 9 9 0 000-18z', '#7dffa8'],
  cleanse: ['M12 3c4 5 6 8 6 11a6 6 0 01-12 0c0-3 2-6 6-11zM9 15a3 3 0 003 3', '#7de9ff'],
  mark: ['M6 21V4M6 4h11l-3 4 3 4H6', '#ff7bd5'],
  firewall: ['M3 5h18v14H3zM3 12h18M9 5v7M15 12v7', '#5cc8ff'],
  evade: ['M4 7l6 5-6 5M12 7l6 5-6 5', '#5cc8ff'],
  reduce: ['M5 6l7 6 7-6M5 13l7 6 7-6', '#5cc8ff'],
  power: ['M12 2l3 7h7l-5.5 4.5 2 7.5-6.5-4.5L5.5 21l2-7.5L2 9h7z', '#ffe45c'],
  carry: ['M12 3l7 3v5c0 5-3 7-7 9-4-2-7-4-7-9V6zM12 8v7M8.5 11.5h7', '#5cc8ff'],
  anti_pierce: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM8 9l8 6M16 9l-8 6', '#5cc8ff'],
  copy: ['M8 8h12v12H8zM4 16V4h12', '#7dffa8'],
  junk: ['M5 5l14 14M19 5L5 19', '#8a94a6'],
  counter: ['M20 12a8 8 0 11-3-6M20 4v5h-5', '#ff6b5e'],
};

const SIGNED: IconKind[] = ['heat', 'energy', 'give_energy', 'draw', 'sync', 'heal'];

export function Glyph({ kind, size = 20 }: { kind: IconKind; size?: number }) {
  const [d, color] = GLYPH[kind] ?? GLYPH.junk;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <path d={d} />
    </svg>
  );
}

function iconText(i: CardIcon): string {
  let t = '';
  if (i.value !== 0) t = SIGNED.includes(i.kind) && i.value > 0 ? `+${i.value}` : `${i.value}`;
  if (i.kind === 'sync' && t) t += '%';
  if (i.times > 1) t += `×${i.times}`;
  return t;
}

export function CardFace({ c, flicked, upgraded }: { c: CardView; flicked?: boolean; upgraded?: boolean }) {
  return (
    <>
      <span class="cost">{c.cost}</span>
      <span class="title">{c.name}</span>
      <span class="icons">
        {c.icons.map((i, n) => (
          <span key={n} class={`ic${i.boosted ? ' boost' : ''}`}>
            <Glyph kind={i.kind} />
            <b>{iconText(i)}</b>
          </span>
        ))}
      </span>
      <span class="chips">
        {c.retain && <i>RETAIN</i>}
        {c.exhaust && <i>EXHAUST</i>}
        {flicked && <i class="fl">FLICKED</i>}
        {upgraded && <i class="up">★</i>}
      </span>
    </>
  );
}
