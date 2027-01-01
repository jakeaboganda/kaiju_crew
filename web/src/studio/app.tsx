import { render } from 'preact';
import { useEffect, useReducer, useRef, useState } from 'preact/hooks';
import { fetchCatalog } from '../shared/protocol';
import { VFX_SLOTS } from '../tv/vfx/VfxDirector';
import { CHAIN, PLAIN, PRESETS, type AnimClip, type DeformDefinition, type PresetName, type TransitionProfile, type Vec3 } from '../tv/animation/Clip';
import { clipsOf, loadLibrary } from '../tv/animation/CustomClipPlayer';
import { applyPatch, ClipDoc, CLIP_NAMES, dropBone, emptyClip, ensureKey, poseBone, type Scope, jointsOf, keyAt, LABELS, MECH_CLIP_NAMES, NEAR, poseSheet, readClip, round, setWeight, weightsOf } from './doc';
import { POSTURE } from '../tv/animation/CustomClipPlayer';
import { UPRIGHT, type Posture } from '../tv/animation/Posture';
import { builtInNames } from './builtin';
import { CapturePanel } from './capture/Panel';
import { StudioStage, type ModelInfo } from './stage';
import './studio.css';

const ZONES = ['eye_blink', 'wing_spread', 'throat_swell', 'jaw_flare', 'crest_fan'];
const PRESET_NAMES: Record<PresetName, string> = { colossal_heavy: 'Colossal Heavy', predator_whip: 'Predator Whip', hydraulic_mech: 'Hydraulic Mech', winged_glide: 'Winged Glide', custom: 'Custom' };
const NAME = /^[a-z0-9_-]{1,48}$/;
/** Body near level, head up and looking ahead, tail out behind as the counterweight. */
const TREX: Posture = { lean: 42, back: 8, neck: -28, head: -14, tail: 4, crouch: 0.06 };
const POSTURES: [keyof Posture, string, number, number][] = [['lean', 'Lean', -20, 70], ['back', 'Back', -30, 40], ['neck', 'Neck', -60, 30], ['head', 'Head', -50, 40], ['tail', 'Tail', -60, 60]];
const typing = (e: Event) => /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName) && (e.target as HTMLInputElement).type !== 'range';

export async function start(root: HTMLElement) {
  document.title = 'KAIJU CREW — Animation Studio';
  try {
    const [catalog] = await Promise.all([fetchCatalog(), loadLibrary()]);
    const status = await fetch('/api/studio/status').then((r) => r.json()).catch(() => ({ save: false, ai: false }));
    const canvas = document.createElement('canvas');
    render(<Studio stage={new StudioStage(canvas, catalog)} canvas={canvas} can={status} />, root);
  } catch (e) {
    root.innerHTML = '<p class="fatal"></p>';
    root.firstElementChild!.textContent = `The studio could not start: ${e instanceof Error ? e.message : e}`;
  }
}

function Slider(p: { label: string; value: number; min: number; max: number; step?: number; unit?: string; onInput: (v: number) => void }) {
  return (
    <label class="slider">
      <span>{p.label}</span>
      <input type="range" min={p.min} max={p.max} step={p.step ?? 1} value={p.value} aria-label={p.label} onInput={(e) => p.onInput(+e.currentTarget.value)} />
      <output>{round(p.value, 2)}{p.unit ?? ''}</output>
    </label>
  );
}
function Num(p: { label: string; value: number; step?: number; onChange: (v: number) => void }) {
  return <label class="num"><span>{p.label}</span><input type="number" step={p.step ?? 0.1} value={round(p.value, 3)} onChange={(e) => Number.isFinite(e.currentTarget.valueAsNumber) && p.onChange(e.currentTarget.valueAsNumber)} /></label>;
}

function Studio({ stage, canvas, can }: { stage: StudioStage; canvas: HTMLCanvasElement; can: { save: boolean; ai: boolean } }) {
  const [, again] = useReducer((x: number) => x + 1, 0);
  const models = useRef(stage.models()).current;
  const [model, setModel] = useState<ModelInfo>(models.find((m) => m.id === new URLSearchParams(location.search).get('model')) ?? models[0]);
  const doc = useRef<ClipDoc>(null as never);
  doc.current ??= new ClipDoc(emptyClip(model.id, 'attack_primary', model.mech));
  const d = doc.current, clip = d.clip;
  const [bone, setBoneSel] = useState<string | null>(null);
  const [zone, setZone] = useState<number | null>(null);
  const [tab, setTab] = useState<'capture' | 'posture' | 'pose' | 'deform' | 'motion'>('pose');
  const [mode, setMode] = useState<'rotate' | 'translate'>('rotate');
  const [local, setLocal] = useState(true);
  const [mirror, setMirror] = useState(true);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(true);
  const [cue, setCue] = useState('');
  const [ask, setAsk] = useState('');
  const [thinking, setThinking] = useState(false);
  const holder = useRef<HTMLDivElement>(null), bar = useRef<HTMLDivElement>(null), file = useRef<HTMLInputElement>(null);
  const say = (m: string) => setNote(m);

  // What is on the disk. The library itself also holds the working copy, saved or not.
  const disk = useRef<Map<string, AnimClip>>(null as never);
  disk.current ??= new Map(models.flatMap((m) => Object.entries(clipsOf(m.id)).map(([n, c]) => [`${m.id}/${n}`, structuredClone(c)] as const)));
  const savedOf = (m: string, n: string) => disk.current.get(`${m}/${n}`);
  const game = builtInNames(model.id, model.mech);
  // A move from the game has a key every few frames: changing one of them is a twitch, so there it is all of them.
  const [wish, setWish] = useState<Scope | null>(null);
  const scope: Scope = wish ?? (clip.fromGame ? 'clip' : 'key');
  const posture = stage.posture ?? UPRIGHT, [stood, setStood] = useState(false);
  const stand = (p: Posture) => (stage.setPosture(p), setStood(true), again(0));
  const names = [...new Set([...(model.mech ? MECH_CLIP_NAMES : CLIP_NAMES), ...game, ...[...disk.current.keys()].filter((k) => k.startsWith(`${model.id}/`)).map((k) => k.split('/')[1]), clip.clipName])].filter((n) => n !== POSTURE);
  const t = stage.time, key = keyAt(clip, t);
  const edit = d.edit.bind(d);

  const open = (m: ModelInfo, name: string) => {
    // Nobody's clip yet: what the game does by itself, once the model is there to ask.
    const saved = savedOf(m.id, name) ?? (stage.model?.id === m.id ? stage.builtIn(name) : null);
    stage.stopAll();
    stage.test.clear();
    stage.time = 0;
    d.open(saved ? structuredClone(saved) : emptyClip(m.id, name, m.mech));
    setZone(null);
    stage.selectZone(null);
  };
  /** Unsaved work is only left behind after a yes. */
  const leave = () => !d.dirty || confirm(`${clip.clipName} has unsaved changes. Leave them?`);
  /** The posture is the model's, not the clip's: it stays while clips come and go. */
  const unstood = () => !stood || confirm(`${model.name}'s posture is not saved. Leave it?`);
  const savePosture = async () => {
    const body = { modelId: model.id, clipName: POSTURE, duration: 1, loop: true, keyframes: [{ time: 0, bones: {} }], posture };
    const r = await fetch(`/api/studio/animations/${model.id}/${POSTURE}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    if (!r?.ok) return say('Not saved: the server did not take it.');
    setStood(false);
    say(`${model.name} now stands like this in every move.`);
  };
  const pick = (b: string | null) => {
    setBoneSel(b);
    stage.select(b);
  };
  const go = (time: number) => {
    stage.playing = false;
    stage.seek(Math.min(clip.duration, Math.max(0, round(time, 3))));
    again(0);
  };
  const step = (dir: 1 | -1) => {
    const ks = clip.keyframes.map((k) => k.time), to = dir > 0 ? ks.find((x) => x > t + NEAR) : ks.reverse().find((x) => x < t - NEAR);
    if (to !== undefined) go(to);
  };
  const history = (what: string | null, verb: string) => say(what ? `${verb}: ${what}` : `Nothing to ${verb === 'Undone' ? 'undo' : 'redo'}`);
  const play = () => (stage.play(!stage.playing), again(0));
  const addKey = () => edit('add key', (c) => void ensureKey(c, t));
  const dropKey = () => {
    if (!key) return say('There is no key at this time.');
    if (clip.keyframes.length < 2) return say('A clip keeps at least one key.');
    edit('delete key', (c) => void (c.keyframes = c.keyframes.filter((k) => Math.abs(k.time - key.time) >= NEAR)));
  };
  const copyKey = () => {
    if (!key) return say('There is no key at this time.');
    const next = clip.keyframes.find((k) => k.time > key.time + NEAR)?.time ?? clip.duration, at = round(next - key.time > 0.1 ? (key.time + next) / 2 : key.time + 0.05, 3);
    if (at > clip.duration || clip.keyframes.some((k) => Math.abs(k.time - at) < NEAR)) return say('There is no room after this key.');
    edit('duplicate key', (c) => void c.keyframes.push({ ...structuredClone(key), time: at, hitstopAt: undefined, vfxCue: undefined }));
    go(at);
  };
  const save = async () => {
    const r = await fetch(`/api/studio/animations/${clip.modelId}/${clip.clipName}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(clip) }).catch(() => null);
    if (!r?.ok) return say(`Not saved: ${(await r?.json().catch(() => null))?.error ?? 'the server did not answer'}. Export JSON keeps your work.`);
    d.dirty = false;
    disk.current.set(`${clip.modelId}/${clip.clipName}`, structuredClone(clip));
    say(`Saved to content/animations/${clip.modelId}/${clip.clipName}.json`);
    again(0);
  };
  const fromGame = () => {
    const b = stage.builtIn(clip.clipName);
    if (!b) return say('The game has no motion of its own for this name.');
    edit("the game's motion", (c) => void Object.assign(c, b, { deformDefinitions: c.deformDefinitions }));
    go(0);
  };
  const exportJson = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(clip, null, 2)], { type: 'application/json' }));
    a.download = `${clip.modelId}.${clip.clipName}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const importJson = async (f?: File) => {
    if (!f) return;
    try {
      const c = readClip(JSON.parse(await f.text())), m = models.find((x) => x.id === c.modelId);
      if (!m) throw new Error(`There is no model ${c.modelId}.`);
      if (!leave()) return;
      if (m !== model) (setModel(m), await show(m));
      d.open(c);
      d.dirty = true;
      stage.time = 0;
      say(`Imported ${c.clipName}`);
    } catch (e) {
      say(e instanceof Error ? e.message : String(e));
    }
  };
  const resetBone = () => bone && edit(`reset ${bone}`, (c) => {
    const k = keyAt(c, t);
    if (k?.bones[bone]) k.bones[bone] = stage.stanceOf(bone);
    if (c.keyframes.every((x) => !x.bones[bone] || JSON.stringify(x.bones[bone]) === JSON.stringify(stage.stanceOf(bone)))) dropBone(c, bone);
  });
  const resetPose = () => edit('reset pose', (c) => {
    const k = ensureKey(c, t);
    for (const b of Object.keys(k.bones)) k.bones[b] = stage.stanceOf(b);
    for (const n of Object.keys(k.deformers ?? {})) k.deformers![n] = 0;
  });
  const show = async (m: ModelInfo) => {
    setBusy(true);
    pick(null);
    try {
      await stage.load(m);
      say('');
      if (!d.dirty && d.clip.modelId === m.id && !savedOf(m.id, d.clip.clipName)) open(m, d.clip.clipName);
    } catch (e) {
      console.error(e);
      say(`${m.name} did not load: ${e instanceof Error ? e.message : e}`);
    }
    setBusy(false);
  };

  // The stage calls back into whatever this render knows.
  stage.onPick = pick;
  stage.onTime = () => again(0);
  stage.onPose = (keys, what) => edit(what, (c) => {
    for (const [b, k] of Object.entries(keys)) poseBone(c, t, b, k, stage.stanceOf, scope);
    if (what === 'move the whole body') c.freeHips = true;
  });
  stage.onZone = (center) => zone !== null && edit('move zone', (c) => void (c.deformDefinitions![zone].center = center));
  stage.onPlace = (center, joint) => {
    const taken = new Set((clip.deformDefinitions ?? []).map((x) => x.name)), name = ZONES.find((z) => !taken.has(z)) ?? `zone_${taken.size + 1}`, h = stage.bodyHeight;
    const def: DeformDefinition = { name, meshName: stage.meshName, shape: 'ellipsoid', center, radius: [0.05 * h, 0.05 * h, 0.05 * h].map((x) => round(x, 2)) as Vec3, falloff: 0.7, deltaMode: 'normalInflate', vector: [0.02 * h, 0, 0], mirror: Math.abs(center[0]) > 0.02 * h };
    edit(`add ${name}`, (c) => void (c.deformDefinitions ??= []).push(def));
    setZone(clip.deformDefinitions?.length ?? 0);
    stage.selectZone(clip.deformDefinitions?.length ?? 0);
    say(joint ? `Zone placed on ${joint}` : 'Zone placed');
  };
  stage.onCue = (c) => (setCue(c), setTimeout(() => setCue(''), 600));
  d.onChange = () => (stage.setClip(d.clip), (stage.time = Math.min(stage.time, d.clip.duration)), again(0));

  const unsaved = useRef(false);
  unsaved.current = stood;
  useEffect(() => {
    holder.current!.prepend(canvas);
    open(model, new URLSearchParams(location.search).get('clip') ?? 'attack_primary');
    void show(model);
    (window as any).__studio = { stage, doc: d, applyPatch: (p: any) => d.edit('AI refine', (c) => applyPatch(c, p, stage.stanceOf)) };
    const bye = (e: BeforeUnloadEvent) => (d.dirty || unsaved.current) && e.preventDefault();
    window.addEventListener('beforeunload', bye);
    return () => window.removeEventListener('beforeunload', bye);
  }, []);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (typing(e)) return;
      const k = e.key.toLowerCase(), meta = e.ctrlKey || e.metaKey;
      const act: (() => void) | undefined = meta
        ? k === 's' ? () => void save() : k === 'z' && !e.shiftKey ? () => history(d.undo(), 'Undone') : k === 'y' || k === 'z' ? () => history(d.redo(), 'Redone') : undefined
        : ({ r: () => (setMode('rotate'), stage.setMode('rotate')), w: () => (setMode('translate'), stage.setMode('translate')), x: () => flipSpace(), ' ': play, k: addKey, delete: dropKey, arrowleft: () => step(-1), arrowright: () => step(1), escape: () => pick(null) } as Record<string, () => void>)[k];
      if (!act) return;
      e.preventDefault();
      act();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });
  const flipSpace = () => {
    setLocal(!local);
    stage.setSpace(local ? 'world' : 'local');
  };
  /** Two legs, like whoever stands in front of the camera. */
  const biped = !busy && !!stage.bench && !stage.bench.char.spec.bones;
  const toTab = (x: typeof tab) => {
    setTab(x);
    stage.setRest(x === 'deform');
    if (x !== 'deform') stage.placing = false;
    again(0);
  };
  const toggle = (k: keyof typeof stage.shown) => (stage.show({ [k]: !stage.shown[k] }), again(0));

  // ---- timeline
  const x = (time: number) => `${(100 * time) / clip.duration}%`;
  const timeAt = (e: PointerEvent) => {
    const r = bar.current!.getBoundingClientRect();
    return Math.min(clip.duration, Math.max(0, ((e.clientX - r.left) / r.width) * clip.duration));
  };
  const follow = (e: PointerEvent, move: (e: PointerEvent) => void, done?: () => void) => {
    e.preventDefault();
    const up = () => (window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up), done?.());
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const scrub = (e: PointerEvent) => {
    go(timeAt(e));
    follow(e, (m) => go(timeAt(m)));
  };
  const dragKey = (e: PointerEvent, from: number) => {
    e.stopPropagation();
    go(from);
    let at = from;
    follow(e, (m) => {
      const to = round(timeAt(m), 2);
      if (to === at || d.clip.keyframes.some((k) => Math.abs(k.time - at) >= NEAR && Math.abs(k.time - to) < 0.02)) return;
      d.edit(`move key ${from}`, (c) => void (keyAt(c, at)!.time = to), true);
      at = to;
      stage.seek(to);
    });
  };

  const prof = clip.transitionProfile ?? PLAIN;
  const tune = (what: string, f: (p: TransitionProfile) => void) => edit(what, (c) => {
    const p = structuredClone(c.transitionProfile ?? PLAIN);
    p.preset = 'custom';
    f(p);
    c.transitionProfile = p;
  }, true);
  const defs = clip.deformDefinitions ?? [], z = zone !== null ? defs[zone] : undefined;
  const reshape = (what: string, f: (z: DeformDefinition) => void) => zone !== null && edit(what, (c) => f(c.deformDefinitions![zone]), true);
  const weights = [...new Set([...stage.natives, ...defs.map((q) => q.name), ...weightsOf(clip)])];
  const liveWeight = (n: string) => stage.bench?.char.skinned.morphTargetInfluences?.[stage.bench.char.skinned.morphTargetDictionary?.[n] ?? -1] ?? 0;
  const refine = async () => {
    setThinking(true);
    say('');
    try {
      const r = await fetch('/api/studio/ai-assist', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: ask, clip: poseSheet(clip, stage.restTurn), bones: stage.boneNames, deformers: weights }) });
      const a = await r.json();
      if (!r.ok) throw new Error(a.error);
      if (d.clip !== clip) throw new Error('The clip changed while the co-pilot was at work. Ask again.');
      edit('AI refine', (c) => applyPatch(c, a.patch, stage.stanceOf));
      say(a.patch.summary);
    } catch (e) {
      say(`The co-pilot changed nothing: ${e instanceof Error ? e.message : e}`);
    }
    setThinking(false);
  };
  const reach = stage.reach(), leg = !!bone && /Leg|Foot|Toe/.test(bone) && stage.shown.pin;

  return (
    <div class="studio">
      <header>
        <b>ANIMATION STUDIO</b>
        <select aria-label="Model" value={model.id} onChange={(e) => {
          const m = models.find((q) => q.id === e.currentTarget.value)!;
          if (!leave() || !unstood()) return again(0);
          setStood(false);
          setModel(m);
          open(m, 'attack_primary');
          void show(m);
        }}>
          <optgroup label="Kaijus">{models.filter((m) => !m.mech).map((m) => <option value={m.id}>{m.name}</option>)}</optgroup>
          <optgroup label="Mechs">{models.filter((m) => m.mech).map((m) => <option value={m.id}>{m.name}</option>)}</optgroup>
        </select>
        <select aria-label="Clip" value={clip.clipName} onChange={(e) => {
          let n = e.currentTarget.value;
          if (!leave()) return again(0);
          if (n === '+') n = prompt('Name of the clip (a-z, 0-9, _). attack_<move> plays for one attack only.', 'attack_cleave') ?? '';
          if (!NAME.test(n)) return (say(n ? 'Use lower-case letters, digits and _ only.' : ''), again(0));
          open(model, n);
        }}>
          {names.map((n) => <option value={n}>{n}{savedOf(model.id, n) ? ' (saved)' : game.includes(n) ? ' (from the game)' : ' (new)'}</option>)}
          <option value="+">New clip…</option>
        </select>
        <button data-action="builtin" title="Replace this clip's keys with the motion the game makes by itself" onClick={fromGame}>Game Motion</button>
        <button data-action="empty" title="Take every key out and start from the stance" onClick={() => (edit('start empty', (c) => void Object.assign(c, { ...emptyClip(c.modelId, c.clipName, model.mech), deformDefinitions: c.deformDefinitions, fromGame: undefined })), go(0))}>Start Empty</button>
        <button class="go" data-action="save" disabled={!can.save} title={can.save ? 'Ctrl+S' : 'Start the server with --studio to save here'} onClick={save}>Save Clip{d.dirty ? ' •' : ''}</button>
        <button data-action="export" onClick={exportJson}>Export JSON</button>
        <button data-action="import" onClick={() => file.current!.click()}>Import JSON</button>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => (void importJson(e.currentTarget.files?.[0]), (e.currentTarget.value = ''))} />
        <i />
        <button data-action="undo" disabled={!d.canUndo} title="Ctrl+Z" onClick={() => history(d.undo(), 'Undone')}>Undo</button>
        <button data-action="redo" disabled={!d.canRedo} title="Ctrl+Y" onClick={() => history(d.redo(), 'Redone')}>Redo</button>
      </header>

      <aside class="left">
        <h3>Joints</h3>
        <div class="tree">
          {stage.tree().map((b) => <button class={b.name === bone ? 'on' : jointsOf(clip).includes(b.name) ? 'keyed' : ''} style={{ paddingLeft: `${8 + Math.min(b.depth, 9) * 9}px` }} onClick={() => pick(b.name)}>{b.name}</button>)}
        </div>
      </aside>

      <main ref={holder}>
        {busy && <div class="wait">Loading {model.name}…</div>}
        <div class="tools">
          <button class={mode === 'rotate' ? 'on' : ''} title="R" onClick={() => (setMode('rotate'), stage.setMode('rotate'))}>Rotate</button>
          <button class={mode === 'translate' ? 'on' : ''} title="W" onClick={() => (setMode('translate'), stage.setMode('translate'))}>Move</button>
          <button class={bone === 'Hips' ? 'on' : ''} data-action="body" title="Move or turn the whole body; the feet stay planted" onClick={() => (pick('Hips'), setMode('translate'), stage.setMode('translate'))}>Whole Body</button>
          <button title="X" onClick={flipSpace}>{local ? 'Local' : 'World'}</button>
          <button class={mirror ? 'on' : ''} data-action="mirror" onClick={() => (setMirror(!mirror), (stage.symmetry = !mirror))}>L/R Mirror</button>
          <button onClick={() => stage.frameUp()}>Frame</button>
        </div>
        <div class="views">
          {([['skeleton', 'Skeleton'], ['joints', 'Joints'], ['onion', 'Onion Skin'], ['pin', 'Pin Feet'], ['dummy', 'Opponent'], ['grid', 'Grid + Box'], ['harbor', 'Harbor Light']] as const).map(([k, label]) => <button class={stage.shown[k] ? 'on' : ''} data-view={k} onClick={() => toggle(k)}>{label}</button>)}
        </div>
        {cue && <div class="cue">{cue}</div>}
        {reach && stage.shown.grid && <div class="reach">1 square = 8 m · body {reach.size.map((v) => Math.round(v * 8)).join(' × ')} m · {reach.gap >= 0 ? `${Math.round(reach.gap * 8)} m short of the opponent` : `${Math.round(-reach.gap * 8)} m into the opponent`}</div>}
        {note && <div class="note" role="status" onClick={() => say('')}>{note}</div>}
      </main>

      <aside class="right">
        <nav>{([['capture', 'Capture'] as const, ...(model.mech ? [] : [['posture', 'Posture'] as const]), ['pose', 'Pose'] as const, ['deform', 'Deform'] as const, ['motion', 'Motion'] as const]).map(([k, l]) => <button class={tab === k ? 'on' : ''} data-tab={k} onClick={() => toTab(k)}>{l}</button>)}</nav>
        {tab === 'capture' && (busy ? null : biped
          ? <CapturePanel key={model.id} stage={stage} holder={holder.current!} clip={clip} saved={!d.dirty} canSave={can.save} say={say} onSave={save} onTake={(c) => {
            edit('camera take', (x) => void Object.assign(x, c, { fromGame: undefined, deformDefinitions: x.deformDefinitions }));
            stage.seek(0);
            stage.play(true);
          }} />
          : <section><p>{model.name} walks on four legs, and the camera only reads two. Capture works for the mechs, Razormaw and Kraken-Zero.</p></section>)}
        {tab === 'posture' && !model.mech && <section>
          <p>How {model.name} carries itself in every move. Press Play and drag the sliders.</p>
          <div class="row">
            <button data-action="trex" onClick={() => stand(TREX)}>T-Rex</button>
            <button data-action="upright" onClick={() => stand(UPRIGHT)}>Upright</button>
          </div>
          {POSTURES.map(([k, label, min, max]) => <Slider label={label} unit="°" min={min} max={max} value={posture[k]} onInput={(v) => stand({ ...posture, [k]: v })} />)}
          <Slider label="Crouch" unit="%" min={0} max={20} step={0.5} value={posture.crouch * 100} onInput={(v) => stand({ ...posture, crouch: v / 100 })} />
          <button class="go" data-action="save-posture" disabled={!can.save || !stood} onClick={savePosture}>Save Posture{stood ? ' •' : ''}</button>
        </section>}
        {tab === 'pose' && <section>
          <div class="zones scope">{([['clip', 'Whole Move'], ['near', 'Around Here'], ['key', 'This Key']] as const).map(([k, l]) => <button class={scope === k ? 'on' : ''} data-scope={k} onClick={() => setWish(k)}>{l}</button>)}</div>
          <p>{scope === 'clip' ? 'A change goes into every key: the whole move is played in the new pose.' : scope === 'near' ? 'A change fades out a quarter of a second to either side.' : 'A change goes into the key at the current time only.'}</p>
          <h3>{bone ?? 'No joint selected'}</h3>
          <p>{!bone ? 'Click a joint in the view or in the list.' : leg ? 'The game plants the feet and bends the legs itself. Use Whole Body to move them, or switch Pin Feet off.' : mode === 'translate' ? 'Drag the arrows. The limb bends to follow.' : 'Drag the rings to turn the joint.'}</p>
          <div class="row">
            <button data-action="reset-bone" disabled={!bone} onClick={resetBone}>Reset Bone</button>
            <button data-action="reset-pose" onClick={resetPose}>Reset Pose</button>
          </div>
          <h3>Key at {t.toFixed(2)} s</h3>
          {key ? <>
            <label class="field"><span>Label</span><input list="labels" value={key.label ?? ''} onChange={(e) => edit('label key', (c) => void (keyAt(c, t)!.label = e.currentTarget.value || undefined))} /></label>
            <datalist id="labels">{LABELS.map((l) => <option value={l} />)}</datalist>
            <label class="field"><span>Hitstop</span><input type="checkbox" checked={!!key.hitstopAt} onChange={(e) => {
              const on = e.currentTarget.checked;
              edit('hitstop', (c) => {
                // One blow per clip.
                for (const k of c.keyframes) delete k.hitstopAt;
                if (on) keyAt(c, t)!.hitstopAt = 0.12;
              });
            }} />{key.hitstopAt ? <input type="number" min="0.02" max="0.4" step="0.01" value={key.hitstopAt} onChange={(e) => edit('hitstop', (c) => void (keyAt(c, t)!.hitstopAt = Math.min(0.4, Math.max(0.02, e.currentTarget.valueAsNumber || 0.12))))} /> : null}</label>
            <label class="field"><span>VFX cue</span><select value={(key.vfxCue ?? '').split('@')[0]} onChange={(e) => {
              const v = e.currentTarget.value;
              edit('VFX cue', (c) => void (keyAt(c, t)!.vfxCue = v ? `${v}${bone ? `@${bone}` : ''}` : undefined));
            }}><option value="">None</option>{VFX_SLOTS.map((s) => <option value={s}>{s}</option>)}</select></label>
            {key.vfxCue && <p>{key.vfxCue.includes('@') ? `Fires at ${key.vfxCue.split('@')[1]}.` : 'Fires at the chest. Select a joint first to fire it there.'}</p>}
          </> : <p>No key here. Posing a joint makes one.</p>}
          <h3>Deformers</h3>
          {!weights.length && <p>None yet. Make them under Deform Targets.</p>}
          {weights.map((n) => <Slider label={n} min={0} max={1} step={0.01} value={liveWeight(n)} onInput={(v) => edit(`weight ${n}`, (c) => setWeight(c, t, n, v), true)} />)}
        </section>}

        {tab === 'deform' && <section>
          <p>The body stands in its bind pose here. Place a zone, shape it, then key its weight under Pose.</p>
          <button data-action="place-zone" class={stage.placing ? 'on' : ''} onClick={() => ((stage.placing = !stage.placing), again(0))}>{stage.placing ? 'Click on the body…' : 'New Zone'}</button>
          <div class="zones">{defs.map((q, i) => <button class={i === zone ? 'on' : ''} onClick={() => (setZone(i), stage.selectZone(i))}>{q.name}</button>)}</div>
          {z && <>
            <label class="field"><span>Name</span><input list="zones" value={z.name} onChange={(e) => {
              const n = e.currentTarget.value.trim(), was = z.name;
              if (!NAME.test(n) || defs.some((q, i) => i !== zone && q.name === n)) return (say('Zone names are lower-case, and used once.'), again(0));
              edit('rename zone', (c) => {
                c.deformDefinitions![zone!].name = n;
                for (const k of c.keyframes) if (k.deformers?.[was] !== undefined) (k.deformers[n] = k.deformers[was]), delete k.deformers[was];
              });
            }} /></label>
            <datalist id="zones">{ZONES.map((n) => <option value={n} />)}</datalist>
            <label class="field"><span>Shape</span><select value={z.shape ?? 'ellipsoid'} onChange={(e) => reshape('zone shape', (q) => void (q.shape = e.currentTarget.value as 'box'))}><option value="ellipsoid">Sphere / ellipsoid</option><option value="box">Box</option></select></label>
            <div class="trio">{(['X', 'Y', 'Z'] as const).map((a, i) => <Num label={a} value={z.center[i]} onChange={(v) => reshape('zone centre', (q) => void (q.center[i] = v))} />)}</div>
            {(['Width', 'Height', 'Depth'] as const).map((a, i) => <Slider label={a} min={0.05} max={stage.bodyHeight * 0.6} step={0.05} value={typeof z.radius === 'number' ? z.radius : z.radius[i]} onInput={(v) => reshape(`zone ${a}`, (q) => {
              const r = typeof q.radius === 'number' ? ([q.radius, q.radius, q.radius] as Vec3) : q.radius;
              r[i] = v;
              q.radius = r;
            })} />)}
            <Slider label="Falloff" min={0} max={1} step={0.01} value={z.falloff} onInput={(v) => reshape('zone falloff', (q) => void (q.falloff = v))} />
            <label class="field"><span>X symmetry</span><input type="checkbox" checked={!!z.mirror} onChange={(e) => reshape('zone symmetry', (q) => void (q.mirror = e.currentTarget.checked))} /></label>
            <label class="field"><span>Only skin of</span><select value={z.bones?.[0] ?? ''} onChange={(e) => {
              const v = e.currentTarget.value;
              reshape('zone joints', (q) => void (q.bones = v ? [v, ...stage.boneNames.filter((n) => n !== v && n.startsWith(v) && /^\d*$/.test(n.slice(v.length)))] : undefined));
            }}><option value="">Any joint</option>{stage.boneNames.map((n) => <option value={n}>{n}</option>)}</select></label>
            <label class="field"><span>Move</span><select value={z.deltaMode} onChange={(e) => {
              const m = e.currentTarget.value as DeformDefinition['deltaMode'], h = stage.bodyHeight;
              reshape('zone move', (q) => ((q.deltaMode = m), (q.vector = m === 'scale' ? [0, -0.9, 0] : m === 'normalInflate' ? [round(0.02 * h, 2), 0, 0] : m === 'fan' ? [round(0.05 * h, 2), round(0.03 * h, 2), 0] : [0, round(-0.02 * h, 2), 0])));
            }}><option value="translate">Translate</option><option value="scale">Pinch / Spread</option><option value="normalInflate">Inflate / Deflate</option><option value="fan">Fan</option></select></label>
            {z.deltaMode === 'normalInflate'
              ? <Slider label="Amount" min={-0.1 * stage.bodyHeight} max={0.1 * stage.bodyHeight} step={0.01} value={z.vector[0]} onInput={(v) => reshape('zone amount', (q) => void (q.vector = [v, 0, 0]))} />
              : (['X', 'Y', 'Z'] as const).map((a, i) => <Slider label={`${z.deltaMode === 'scale' ? 'Pinch' : 'Move'} ${a}`} min={z.deltaMode === 'scale' ? -1 : -0.3 * stage.bodyHeight} max={z.deltaMode === 'scale' ? 1 : 0.3 * stage.bodyHeight} step={0.01} value={z.vector[i]} onInput={(v) => reshape(`zone move ${a}`, (q) => void (q.vector[i] = v))} />)}
            <p>{stage.zoneCount(z)} vertices</p>
            <button data-action="drop-zone" onClick={() => {
              edit(`delete ${z.name}`, (c) => {
                c.deformDefinitions!.splice(zone!, 1);
                for (const k of c.keyframes) delete k.deformers?.[z.name];
              });
              setZone(null);
              stage.selectZone(null);
            }}>Delete Zone</button>
          </>}
          <h3>Test</h3>
          {weights.map((n) => <Slider label={n} min={0} max={1} step={0.01} value={stage.test.get(n) ?? 0} onInput={(v) => (v ? stage.test.set(n, v) : stage.test.delete(n), again(0))} />)}
          {stage.test.size > 0 && <button onClick={() => (stage.test.clear(), again(0))}>Stop Testing</button>}
        </section>}

        {tab === 'motion' && <section>
          <h3>Weight</h3>
          <div class="zones">{(Object.keys(PRESETS) as (keyof typeof PRESETS)[]).map((p) => <button class={prof.preset === p ? 'on' : ''} data-preset={p} onClick={() => edit(`preset ${PRESET_NAMES[p]}`, (c) => void (c.transitionProfile = structuredClone(PRESETS[p])))}>{PRESET_NAMES[p]}</button>)}</div>
          <Slider label="Anticipation" unit="%" min={0} max={60} value={prof.anticipationPct} onInput={(v) => tune('anticipation', (p) => void (p.anticipationPct = v))} />
          <Slider label="Overshoot" unit="%" min={0} max={60} value={prof.overshootPct} onInput={(v) => tune('overshoot', (p) => void (p.overshootPct = v))} />
          <h3>Follow-through</h3>
          {CHAIN.map((c) => <Slider label={c[0].toUpperCase() + c.slice(1)} unit=" ms" min={0} max={600} step={5} value={prof.chainLagMs[c]} onInput={(v) => tune(`lag ${c}`, (p) => void (p.chainLagMs[c] = v))} />)}
          <h3>Between clips</h3>
          <Slider label="Blend in" unit=" s" min={0.05} max={1.5} step={0.01} value={prof.blendInSec} onInput={(v) => tune('blend in', (p) => void (p.blendInSec = v))} />
          <Slider label="Blend out" unit=" s" min={0.05} max={1.5} step={0.01} value={prof.blendOutSec} onInput={(v) => tune('blend out', (p) => void (p.blendOutSec = v))} />
          <button data-action="blend" onClick={() => (stage.blend(), again(0))}>Preview Idle → Attack → Hit Flinch → Idle</button>
          <h3>AI Refine Transition / Motion</h3>
          <textarea rows={3} maxLength={2000} disabled={!can.ai} placeholder="Add a quick double blink during the windup and make the recovery heavier" value={ask} onInput={(e) => setAsk(e.currentTarget.value)} />
          <button data-action="refine" disabled={!can.ai || thinking || !ask.trim()} onClick={refine}>{thinking ? 'Working…' : 'Refine'}</button>
          {!can.ai && <p>{can.save ? 'Off: the server has no ANTHROPIC_API_KEY.' : 'Off: start the server with --studio and an ANTHROPIC_API_KEY.'} Everything else works without it.</p>}
        </section>}
      </aside>

      <footer>
        <div class="transport">
          <button class="go" data-action="play" title="Space" onClick={play}>{stage.playing ? 'Pause' : 'Play'}</button>
          <button class={clip.loop ? 'on' : ''} data-action="loop" onClick={() => edit('loop', (c) => void (c.loop = !c.loop))}>Loop</button>
          {[0.25, 0.5, 1].map((s) => <button class={stage.speed === s ? 'on' : ''} onClick={() => ((stage.speed = s), again(0))}>{s}×</button>)}
          <output>{t.toFixed(2)} s</output>
          <Num label="Length" step={0.1} value={clip.duration} onChange={(v) => {
            const last = clip.keyframes.at(-1)!.time;
            if (v < last || v > 60 || v <= 0) return (say(`The length has to be between the last key (${last} s) and 60 s.`), again(0));
            edit('length', (c) => void (c.duration = round(v, 3)));
          }} />
          <i />
          <button data-action="add-key" title="K" disabled={!!key} onClick={addKey}>Add Key</button>
          <button data-action="copy-key" disabled={!key} onClick={copyKey}>Duplicate</button>
          <button data-action="drop-key" title="Delete" disabled={!key} onClick={dropKey}>Delete Key</button>
        </div>
        <div class="timeline" ref={bar} onPointerDown={scrub}>
          {Array.from({ length: Math.floor(clip.duration / tick(clip)) + 1 }, (_, i) => <span class="tick" style={{ left: x(i * tick(clip)) }}>{round(i * tick(clip), 2)}</span>)}
          {clip.keyframes.map((k) => <button key={k.time} class={`key${k === key ? ' on' : ''}${k.hitstopAt ? ' hit' : ''}`} style={{ left: x(k.time) }} title={`${k.label ?? 'Key'} at ${k.time} s`} onPointerDown={(e) => dragKey(e, k.time)}><em>{k.label ?? ''}{k.vfxCue ? ' ✦' : ''}</em></button>)}
          <div class="head" style={{ left: x(Math.min(t, clip.duration)) }} />
        </div>
      </footer>
    </div>
  );
}
const tick = (c: AnimClip) => (c.duration > 20 ? 5 : c.duration > 6 ? 1 : c.duration > 2.5 ? 0.5 : 0.2);
