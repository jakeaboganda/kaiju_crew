// ASSEMBLE LOADOUT: eleven cards on the table, six of them the station's own, five from two packs.
import type { CardDef, Catalog, KitId, ModuleId, Symbol, VoiceGender } from '../shared/protocol';
import { COATINGS, livery, type LiveryId } from '../shared/liveries';
import { SYMBOL_NAME } from '../shared/symbols';
import { HAPTIC, buzz } from './haptics';
import { Sym } from './icons';
import { accent, Label, Portrait, type ScreenProps } from './ui';

const KITS: [KitId, string][] = [['guard', 'GUARD'], ['breaker', 'BREAKER'], ['mobility', 'MOBILITY']];
const MODULES: [ModuleId, string][] = [['overdrive', 'OVERDRIVE'], ['combo', 'COMBO'], ['wildcard', 'WILDCARD']];
const ALL: Symbol[] = ['strike', 'shield', 'charge', 'thrust', 'wild'];
const CORE = 6, KIT = 3;

const station = (c: Catalog, id: string | null) => c.stations.stations.find((x) => x.id === id);
const byId = (c: Catalog, id: string) => c.cards.cards.find((k) => k.id === id)!;

/** The icons a station's recommended deck is mostly made of, most of them first. */
export function specialty(c: Catalog, id: string): Symbol[] {
  const s = station(c, id), n = new Map<Symbol, number>();
  if (!s) return [];
  const [kit, module] = s.default_packs;
  const ids = [...s.core.flatMap(([card, many]) => Array<string>(many).fill(card)), ...c.stations.kits[kit], ...s.modules[module]];
  for (const x of ids.flatMap((card) => byId(c, card).symbols)) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((x, y) => y[1] - x[1]).map(([x]) => x);
}

const Mini = ({ card, tag }: { card: CardDef; tag?: string }) => (
  <span class={`mini s-${card.symbols[0]} n${card.symbols.length}${tag ? '' : ' packed'}`} aria-label={card.symbols.map((s) => SYMBOL_NAME[s]).join(' + ')}>
    {card.symbols.map((s, i) => <Sym key={i} s={s} size={24} />)}
    {tag && <em>{tag}</em>}
  </span>
);

function Packs<T extends string>({ title, name, all, cards, on, locked, pick }: { title: string; name: string; all: [T, string][]; cards: (id: T) => CardDef[]; on: T; locked: boolean; pick: (id: T) => void }) {
  return (
    <section class="packs">
      <h3>{title}</h3>
      <div role="radiogroup" aria-label={title}>
        {all.map(([id, label]) => (
          <button key={id} role="radio" aria-checked={on === id} class={`pack${on === id ? ' on' : ''}`} data-pack={`${name}-${id}`} disabled={locked} onClick={() => on !== id && (buzz(HAPTIC.tap), pick(id))}>
            <b>{label}</b>
            <span>
              {cards(id).map((c, i) => <i key={i}>{c.symbols.map((s, k) => <Sym key={k} s={s} size={15} />)}</i>)}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** The spray booth: one row, one tap. The TV repaints the helmet and the mech at once. */
function Paint({ on, station, pick, voice, speak }: { on: LiveryId; station: string | null; pick: (id: LiveryId) => void; voice: VoiceGender | null; speak: (g: VoiceGender) => void }) {
  return (
    <div class="paint" role="radiogroup" aria-label="Paint">
      <h2>PAINT <em>{COATINGS.find((c) => c.id === on)?.name}</em></h2>
      <div class="booth">
      <div class="coats">
        {COATINGS.map((c) => {
          const [a, b] = livery(station, c.id).coat;
          return <button key={c.id} data-livery={c.id} role="radio" aria-checked={c.id === on} aria-label={c.name} class={c.id === on ? 'on' : ''} style={{ '--a': a, '--b': b, '--v': livery(station, c.id).visor }} onClick={() => pick(c.id)}><i /></button>;
        })}
      </div>
      <button class="voice" data-action="voice" data-voice={voice} aria-label={`Pilot voice: ${voice}. Tap to change.`} onClick={() => speak(voice === 'male' ? 'female' : 'male')}>
        <small>VOICE</small>
        <span><b class={voice === 'male' ? 'on' : ''}>M</b><b class={voice === 'female' ? 'on' : ''}>F</b></span>
      </button>
      </div>
    </div>
  );
}

/** Everything but the READY bar, which the lobby keeps in the same place on every page. */
export function Loadout({ v, frame, send, catalog, back }: ScreenProps & { back: () => void }) {
  const me = v.shared.pilots[v.pilot], l = me.loadout, st = station(catalog, v.station);
  if (!l || !st) return null;
  const locked = frame.crew.ready[v.pilot];
  const cards = l.cards.map((i) => catalog.cards.cards[i]);
  const pick = (pack_1: KitId, pack_2: ModuleId) => send({ type: 'select_loadout_packs', pack_1, pack_2 });
  return (
    <div class="loadout" data-screen="loadout" style={accent(v.shared.pilots[v.pilot])}>
      <header>
        <Portrait of={v.shared.pilots[v.pilot]} />
        <div>
          <b>{st.name}</b>
          <small><Label text={st.passive_label} size={13} /></small>
        </div>
        <button class="link" data-action="change-station" onClick={back}>STATION / FORGE</button>
      </header>
      <h2>ASSEMBLE LOADOUT</h2>
      <div class="tray">
        {cards.slice(0, CORE).map((c, i) => <Mini key={`c${i}`} card={c} tag="CORE" />)}
        {cards.slice(CORE).map((c, i) => <Mini key={i < KIT ? `${l.pack_1}${i}` : `${l.pack_2}${i}`} card={c} />)}
        <span class="sum" aria-label="eleven cards"><b>11</b>CARDS</span>
      </div>
      <p class="icons">
        {ALL.map((s) => <span key={s} class={l.icons[s] ? '' : 'none'} data-icon={s}><Sym s={s} size={18} /><b key={l.icons[s]}>{l.icons[s]}</b></span>)}
      </p>
      <Paint on={me.livery_id} station={v.station} pick={(livery_id) => (buzz(HAPTIC.tap), send({ type: 'select_livery', livery_id }))} voice={me.voice_gender} speak={(gender) => (buzz(HAPTIC.tap), send({ type: 'select_voice_gender', gender }))} />
      <Packs title="PACK 1 (+3 CARDS)" name="kit" all={KITS} cards={(id) => catalog.stations.kits[id].map((x) => byId(catalog, x))} on={l.pack_1} locked={locked} pick={(id) => pick(id, l.pack_2)} />
      <Packs title="PACK 2 (+2 CARDS)" name="module" all={MODULES} cards={(id) => st.modules[id].map((x) => byId(catalog, x))} on={l.pack_2} locked={locked} pick={(id) => pick(l.pack_1, id)} />
    </div>
  );
}
