// Optional recorded foley. `public/assets/audio/manifest.json` maps sound names to clips; a clip that
// loads replaces the procedural recipe for that name. Nothing is fetched that the manifest does not
// list, and every failure is swallowed: no manifest, no clip or a bad file all mean "use the DSP".

import '../../shared/steady';
export const FOLEY_ROOT = '/assets/audio/';

export interface Clip {
  buffer: AudioBuffer;
  gain: number;
  /** Reverb send override; undefined keeps the sound's own send. */
  reverb?: number;
}

type Entry = string | { file: string; gain?: number; reverb?: number };

export class Foley {
  private clips = new Map<string, Clip>();
  private started = false;

  get(name: string): Clip | undefined {
    return this.clips.get(name);
  }

  /** Idempotent. Resolves when every listed clip has loaded or failed. */
  async load(ctx: BaseAudioContext, root = FOLEY_ROOT): Promise<void> {
    if (this.started || typeof fetch !== 'function') return;
    this.started = true;
    try {
      const res = await fetch(root + 'manifest.json');
      if (!res.ok) return;
      const sounds = ((await res.json()) as { sounds?: Record<string, Entry> }).sounds ?? {};
      await Promise.all(
        Object.entries(sounds).map(async ([name, entry]) => {
          if (name.startsWith('_') || !entry) return;
          const e = typeof entry === 'string' ? { file: entry } : entry;
          if (!/^[\w.-]+\.(ogg|wav)$/i.test(e.file ?? '')) return;
          try {
            const clip = await fetch(root + e.file);
            if (!clip.ok) return;
            const buffer = await ctx.decodeAudioData(await clip.arrayBuffer());
            this.clips.set(name, { buffer, gain: e.gain ?? 1, reverb: e.reverb });
          } catch {
            /* procedural fallback */
          }
        }),
      );
    } catch {
      /* procedural fallback */
    }
  }
}
