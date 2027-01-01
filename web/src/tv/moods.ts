import type { NeedleStyle } from './graphic';

// Colour scripts: 60% low-contrast atmosphere, 30% high-contrast fighters, 10% focal emissives.
export interface Mood {
  top: number;
  horizon: number;
  fog: number;
  fogDensity: number;
  sun: number;
  sunI: number;
  ambient: number;
  /** Painterly rim colours: the two fighters never share a hue. */
  titanRim: number;
  kaijuRim: number;
  /** Shadows are lifted toward this, never to black. */
  shadow: number;
  dust: number;
  weather: NeedleStyle;
  /** What the arena floor throws back up onto the Kaiju (water, street light, magma). */
  bounce?: number;
  /** Phase 2 sky. */
  top2?: number;
  horizon2?: number;
}
export const MOODS: Record<string, Mood> = {
  shatterdome_hangar: { top: 0x0d121b, horizon: 0x1a2434, fog: 0x121a27, fogDensity: 0, sun: 0xffe2bd, sunI: 2.6, ambient: 0.42, titanRim: 0xffc078, kaijuRim: 0x2ef2e2, shadow: 0x141d2c, dust: 0x4a5261, weather: 'none' },
  harbor_dusk: { top: 0x0d1824, horizon: 0x1f3647, fog: 0x15283a, fogDensity: 0.0150, sun: 0xbcd3ee, sunI: 2.1, ambient: 0.5, titanRim: 0xff9b42, kaijuRim: 0x2ef2e2, shadow: 0x12202f, dust: 0x5b7184, weather: 'rain', bounce: 0x39c9c0 },
  harbor_squall: { top: 0x14102a, horizon: 0x4a2f52, fog: 0x231c3c, fogDensity: 0.0160, sun: 0xffc2a0, sunI: 2.0, ambient: 0.5, titanRim: 0x6ad4ff, kaijuRim: 0xff7a4d, shadow: 0x1d1833, dust: 0x6b6284, weather: 'storm', bounce: 0xb46cff },
  downtown_storm: { top: 0x0f1726, horizon: 0x1d2b42, fog: 0x151f33, fogDensity: 0.0155, sun: 0xb4c6ea, sunI: 1.9, ambient: 0.48, titanRim: 0x38bdf8, kaijuRim: 0xff7a18, shadow: 0x131b2d, dust: 0x4c5a74, weather: 'storm', bounce: 0xffb45a },
  downtown_blackout: { top: 0x07060f, horizon: 0x24123f, fog: 0x0f0a1e, fogDensity: 0.0160, sun: 0xb9a6ff, sunI: 1.55, ambient: 0.44, titanRim: 0xffb14a, kaijuRim: 0x9d6bff, shadow: 0x17102b, dust: 0x4a4064, weather: 'storm', bounce: 0x8b5cff },
  volcanic_caldera: { top: 0x180e11, horizon: 0x341418, fog: 0x231013, fogDensity: 0.0150, sun: 0xe8c4b0, sunI: 2.0, ambient: 0.46, titanRim: 0x5ce1e6, kaijuRim: 0xff3b2f, shadow: 0x1e1114, dust: 0x4a3336, weather: 'embers', top2: 0x1a0b0e, horizon2: 0x3e1217, bounce: 0xff5e2b },
  /** The base itself is under attack: red floodlights that swell and die, sirens on the cranes. */
  harbor_alert: { top: 0x16070b, horizon: 0x4a1518, fog: 0x2a1014, fogDensity: 0.0150, sun: 0xffb0a0, sunI: 1.9, ambient: 0.46, titanRim: 0xffc890, kaijuRim: 0xff3a2a, shadow: 0x24121a, dust: 0x6b4a4c, weather: 'storm', bounce: 0xff3322 },
  holodeck: { top: 0x030817, horizon: 0x0a2350, fog: 0x06132c, fogDensity: 0.0185, sun: 0xb9d4ff, sunI: 1.7, ambient: 0.5, titanRim: 0xffb267, kaijuRim: 0x00d4ff, shadow: 0x0a1a38, dust: 0x2b6f94, weather: 'none', bounce: 0x00a4d8 },
};
