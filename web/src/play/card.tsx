import type { CardView } from '../shared/protocol';
import { SYMBOL_NAME } from '../shared/symbols';
import { Icon, Sym } from './icons';

/** A card is only its icons. Nothing to read, nothing to add up. */
export function CardFace({ c }: { c: CardView }) {
  const n = c.symbols.length;
  return (
    <span class={`face n${n}`} aria-label={c.symbols.map((s) => SYMBOL_NAME[s]).join(' + ')}>
      {c.symbols.map((s, i) => (
        <Sym key={i} s={s} size={n === 1 ? 78 : n === 2 ? 66 : 54} />
      ))}
      {(c.reload > 0 || c.charge > 0) && (
        <span class="bonus">
          {c.reload > 0 && <Icon name="cards" size={16} />}
          {c.charge > 0 && <Icon name="upgrade" size={16} />}
        </span>
      )}
    </span>
  );
}

/** Frame colour: the card's first icon. */
export const cardClass = (c: CardView) => `card s-${c.symbols[0]}`;
