import type { CardDef, CardIcon, CardView, IconKind } from '../shared/protocol';
import { Icon, KIND_COLOR, StationIcon, isIcon } from './icons';
import type { IconName } from './icons';

const SIGNED: IconKind[] = ['heat', 'energy', 'give_energy', 'draw', 'sync', 'heal'];

/** A card-effect glyph in its accent colour. */
export function Glyph({ kind, size = 20 }: { kind: IconKind; size?: number }) {
  return <Icon name={isIcon(kind) ? kind : 'junk'} size={size} color={KIND_COLOR[kind] ?? KIND_COLOR.junk} />;
}

function iconText(i: CardIcon): string {
  let t = '';
  if (i.value !== 0) t = SIGNED.includes(i.kind) && i.value > 0 ? `+${i.value}` : `${i.value}`;
  if (i.kind === 'sync' && t) t += '%';
  if (i.times > 1) t += `×${i.times}`;
  return t;
}

/** Junk cards wear their own hazard emblem instead of an effect cluster. */
const JUNK_EMBLEM: Record<string, IconName> = { overheat: 'overheat', station_jam: 'jam', feedback_static: 'unplayable' };

const KEYWORD_LEAD = /^(?:(?:Exhaust|Retain|Unplayable)\.\s+)+/;
/** The card's rules text as one tight line: keyword sentences are already shown as chips. */
export function fxLine(def: CardDef | undefined): string {
  if (!def) return '';
  const t = def.text.replace(KEYWORD_LEAD, '').replace(/\s+Exhaust\.$/, '');
  return t || def.text;
}

/** Wrapper classes shared by the hand and the offer cards: type, station accent, junk / token treatment. */
export function cardClass(c: CardView, def: CardDef | undefined, flicked = false): string {
  const cat = def?.category ?? (c.junk ? 'junk' : '');
  return `card t-${c.card_type} st-${def?.station ?? 'none'}${c.junk ? ` junk j-${c.id}` : ''}${cat === 'token' ? ' token' : ''}${flicked ? ' flk' : ''}`;
}

export function CardFace({ c, def, flicked, upgraded }: { c: CardView; def?: CardDef; flicked?: boolean; upgraded?: boolean }) {
  const [main, ...rest] = c.icons;
  const junk = c.junk ? (JUNK_EMBLEM[c.id] ?? 'junk') : null;
  const auto = def?.keywords.includes('auto_exhaust');
  const dead = def?.keywords.includes('unplayable');
  const mainText = main ? iconText(main) : '';
  return (
    <>
      <span class="band">
        {junk ? <Icon name={junk} size={15} /> : def?.category === 'token' ? <Icon name="flick" size={15} /> : <StationIcon station={def?.station} size={15} />}
      </span>
      <span class="cost">
        <b>{c.cost}</b>
      </span>
      <span class="title">{c.name}</span>
      {c.tag && <span class={`tag tg-${c.tag.toLowerCase()}`}>{c.tag}</span>}
      <span class="icons">
        {junk && !main && (
          <span class="ic main hazard">
            <Icon name={junk} size={34} />
          </span>
        )}
        {main && (
          <span class={`ic main${main.boosted ? ' boost' : ''}${mainText.length > 2 ? ' long' : ''}`}>
            <Glyph kind={main.kind} size={mainText ? 28 : 34} />
            {mainText && <b>{mainText}</b>}
          </span>
        )}
        {rest.length > 0 && (
          <span class="sub">
            {rest.map((i, n) => (
              <span key={n} class={`ic${i.boosted ? ' boost' : ''}`}>
                <Glyph kind={i.kind} size={15} />
                <b>{iconText(i)}</b>
              </span>
            ))}
          </span>
        )}
      </span>
      <span class="fx">{fxLine(def)}</span>
      <span class="chips">
        {c.retain && (
          <i class="kw">
            <Icon name="retain" size={10} />
            RETAIN
          </i>
        )}
        {dead && (
          <i class="kw">
            <Icon name="unplayable" size={10} />
            DEAD
          </i>
        )}
        {(c.exhaust || auto) && (
          <i class="kw">
            <Icon name="exhaust" size={10} />
            {auto ? 'AUTO-EXH' : 'EXHAUST'}
          </i>
        )}
        {flicked && (
          <i class="fl">
            <Icon name="incoming" size={10} />
            FLICKED
          </i>
        )}
        {upgraded && (
          <i class="up">
            <Icon name="upgrade" size={11} />
          </i>
        )}
      </span>
    </>
  );
}
