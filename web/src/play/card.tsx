import type { CardView, Symbol } from '../shared/protocol';
import { SYMBOL_NAME } from '../shared/symbols';
import { Icon, Sym } from './icons';

/** A card is only its icons, side by side. Nothing to read, nothing to add up. */
export function CardFace({ c }: { c: CardView }) {
  const n = c.symbols.length;
  return (
    <span class={`face n${n}`} aria-label={c.symbols.map((s) => SYMBOL_NAME[s]).join(' + ')}>
      {c.symbols.map((s, i) => (
        <Sym key={i} s={s} size={n === 1 ? 84 : n === 2 ? 68 : 50} />
      ))}
      {(c.reload > 0 || c.charge > 0) && (
        <span class="bonus">
          {c.reload > 0 && <Icon name="cards" size={20} />}
          {c.charge > 0 && <Icon name="upgrade" size={20} />}
        </span>
      )}
    </span>
  );
}

/** Frame colour: the card's first icon (Wild: prismatic). */
export const cardClass = (c: CardView) => `card s-${c.symbols[0]}`;

/** "TRIPLE STRIKE", "DOUBLE WILD", "DOUBLE SHIELD + RELOAD". */
export function kicker(c: CardView): string {
  const count = new Map<Symbol, number>();
  for (const s of c.symbols) count.set(s, (count.get(s) ?? 0) + 1);
  const parts = [...count].map(([s, n]) => ['', '', 'DOUBLE ', 'TRIPLE '][n] + SYMBOL_NAME[s]);
  if (c.reload > 0) parts.push('RELOAD');
  if (c.charge > 0) parts.push('FAST SPECIAL');
  return parts.join(' + ');
}
