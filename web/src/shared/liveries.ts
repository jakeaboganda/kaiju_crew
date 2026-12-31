// The paint shop: what each station wears by itself, and the coatings a pilot can have sprayed over it.
// The ids are the server's (`kaiju-engine::content::Livery`).
export type LiveryId = 'default' | 'crimson' | 'naval_blue' | 'tactical_rose' | 'industrial_gold' | 'tactical_teal' | 'arctic_white' | 'stealth_obsidian';
export interface Coating { id: LiveryId; name: string; armorPrimary: string; armorSecondary: string; visorGlow: string; hudAccent: string }

/** `default` has no colours of its own: they are the station's. */
export const COATINGS: (Pick<Coating, 'id' | 'name'> & Partial<Coating>)[] = [
  { id: 'default', name: 'STATION STANDARD' },
  { id: 'crimson', name: 'CRIMSON GUARD', armorPrimary: '#8E2B2B', armorSecondary: '#2B2F36', visorGlow: '#FF9E2C', hudAccent: '#F0645A' },
  { id: 'naval_blue', name: 'NAVAL COBALT', armorPrimary: '#2E5283', armorSecondary: '#C4CDD6', visorGlow: '#38E8FF', hudAccent: '#6BA6F0' },
  { id: 'tactical_rose', name: 'VALKYRIE ROSE', armorPrimary: '#9E4B6C', armorSecondary: '#2A2830', visorGlow: '#FF4FA3', hudAccent: '#F07FB0' },
  { id: 'industrial_gold', name: 'HAZARD OCHRE', armorPrimary: '#B88A2E', armorSecondary: '#2C3036', visorGlow: '#FFD43B', hudAccent: '#EDBC4E' },
  { id: 'tactical_teal', name: 'ABYSSAL TEAL', armorPrimary: '#2A7B76', armorSecondary: '#262B2E', visorGlow: '#42F5C8', hudAccent: '#4FD6BE' },
  { id: 'arctic_white', name: 'ARCTIC GHOST', armorPrimary: '#C8D2D8', armorSecondary: '#3C4652', visorGlow: '#49D5FF', hudAccent: '#C3DCE8' },
  { id: 'stealth_obsidian', name: 'NIGHT OPS', armorPrimary: '#1E2126', armorSecondary: '#353A42', visorGlow: '#B85CFF', hudAccent: '#BC86F5' },
];

/** What a mech wears, and the colour that stands for its pilot on every screen. */
export interface Livery {
  id: LiveryId;
  /** The station's name. */
  name: string;
  /** Colours of the parts that are built, not sculpted, and of the drawn stand-ins. */
  primary: string; secondary: string; visor: string; ui: string;
  /** The paint on the sculpted armour: main plates, and trim. */
  coat: [string, string];
}
const own = (name: string, primary: string, secondary: string, visor: string, ui: string, coat: [string, string]): Livery => ({ id: 'default', name, primary, secondary, visor, ui, coat });
export const LIVERY: Record<string, Livery> = {
  aegis: own('AEGIS', '#1f4fd0', '#dfe5ec', '#35e4ff', '#5aa2ff', ['#31517f', '#b9bcb8']),
  blade_arm: own('BLADE ARM', '#b3171f', '#33363d', '#ffae2b', '#ff5b57', ['#7d242a', '#4a4f57']),
  artillery: own('ARTILLERY', '#55612f', '#e09a1c', '#ffd34a', '#e6c23c', ['#5a6334', '#a87f38']),
  thrusters: own('THRUSTERS', '#15181a', '#7dff1f', '#a4ff2e', '#98f53a', ['#6c8040', '#33393b']),
  reactor: own('REACTOR', '#3b3f46', '#ffc21a', '#fff04a', '#ffb52e', ['#a2742a', '#4b4f55']),
  bridge: own('BRIDGE', '#44515f', '#9fe9ff', '#5ff0ff', '#8fdcf2', ['#b3bdc4', '#7499a8']),
};
export const NO_LIVERY = own('MECH', '#5a6573', '#c5ced8', '#dce5ee', '#9fb0c8', ['#5a6573', '#c5ced8']);

const worn = new Map<string, Livery>();
export function livery(station: string | null | undefined, id: LiveryId | null | undefined = 'default'): Livery {
  const base = (station && LIVERY[station]) || NO_LIVERY, c = COATINGS.find((x) => x.id === id);
  if (!c?.armorPrimary) return base;
  const key = `${station}|${id}`;
  let l = worn.get(key);
  if (!l) worn.set(key, (l = { id: c.id, name: base.name, primary: c.armorPrimary, secondary: c.armorSecondary!, visor: c.visorGlow!, ui: c.hudAccent!, coat: [c.armorPrimary, c.armorSecondary!] }));
  return l;
}
/** The paint this pilot has on. */
export const wears = (p: { station: string | null; livery_id?: LiveryId } | null | undefined): Livery => livery(p?.station, p?.livery_id);
