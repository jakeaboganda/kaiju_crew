import { useEffect, useRef, useState } from 'preact/hooks';
import type { AnimClip } from '../../tv/animation/Clip';
import type { StudioStage } from '../stage';
import { clipOf } from './record';
import { actOf, bodySeen, legSeen, mirrored, neutralOf, Retargeter, Steady, towards, type Act, type Neutral } from './retarget';
import { Pair, type Link } from './pair';
import { BodyTracker, LINES, type Seen } from './tracker';

/** They are measured standing straight over the end of the count (s). */
const MEASURE = 1.6;
/** How long they move about for two cameras to find each other (s), and how many pictures both must have. */
const MOVE = 7, ENOUGH = 50;
/** More left unexplained than this (m): that was not the same person, or they stood still. */
const LOOSE = 0.06;
type Step = 'off' | 'starting' | 'measure' | 'pair' | 'live' | 'count' | 'record' | 'review';
/** What the loop below works with, from one picture to the next. */
interface Act0 { step: Step; who: Retargeter | null; neutral: Neutral | null; warm: Seen[]; /** What they were measured from, and the same as the first camera alone saw it. */ base: Seen[]; raw: Seen[]; take: Seen[]; act: Act | null; jump: number; at: number; flip: boolean; gain: number; secs: number; count: number }

let sound: AudioContext | null = null;
function beep(hz: number, secs = 0.12) {
  try {
    sound ??= new AudioContext();
    const o = sound.createOscillator(), g = sound.createGain(), t = sound.currentTime;
    o.frequency.value = hz;
    g.gain.setValueAtTime(0.18, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + secs);
    o.connect(g).connect(sound.destination);
    o.start(t);
    o.stop(t + secs);
  } catch { /* the numbers on the screen say the same */ }
}

/** Act in front of the webcam, and the model does it. */
export function CapturePanel(p: { stage: StudioStage; holder: HTMLElement; clip: AnimClip; saved: boolean; canSave: boolean; say: (m: string) => void; onTake: (c: AnimClip) => void; onSave: () => void }) {
  const { stage } = p, idle = p.clip.clipName.startsWith('idle');
  const [step, setStep] = useState<Step>('off');
  const [secs, setSecs] = useState(idle ? 5 : 3);
  const [flip, setFlip] = useState(false);
  const [gain, setGain] = useState(2);
  const [count, setCount] = useState(5);
  const [cams, setCams] = useState<{ id: string; name: string }[]>([]);
  const [cam, setCam] = useState(() => localStorage.getItem('kaiju.studio.camera') ?? '');
  const [cam2, setCam2] = useState(() => localStorage.getItem('kaiju.studio.camera2') ?? '');
  const [linked, setLinked] = useState<Link | null>(null);
  const pair = useRef(new Pair()).current, eye2 = useRef<BodyTracker | null>(null);
  const w = useRef<Act0>({ step: 'off', who: null, neutral: null, warm: [], base: [], raw: [], take: [], act: null, jump: 0, at: 0, flip: false, gain: 2, secs: 3, count: 5 }).current;
  const eye = useRef<BodyTracker | null>(null), box = useRef<HTMLDivElement | null>(null), now = useRef(p);
  now.current = p;
  w.flip = flip;
  w.gain = gain;
  w.secs = secs;
  w.count = count;
  const to = (s: Step) => ((w.step = s), setStep(s));
  const text = (cls: string, t: string) => {
    const e = box.current?.querySelector(`.${cls}`);
    if (e && e.textContent !== t) e.textContent = t;
  };

  /** One picture of the first camera, with what the second adds to it. */
  const both = (raw: Seen) => { const s = pair.fuse(raw); return w.flip ? mirrored(s) : s; };
  /** Take their measure from the pictures of them standing straight; false when there are too few. */
  const measure = () => {
    const n = neutralOf(w.warm.map(both));
    if (n) Object.assign(w, { neutral: n, base: w.warm.map((s) => pair.fuse(s)), raw: w.warm });
    w.warm = [];
    return !!n;
  };
  const live = () => {
    const char = stage.bench!.char;
    w.who ??= new Retargeter(char, stage.bench!.ik?.legs[0]?.length ?? char.spec.height * 0.45);
    let shown: Act | null = null, then = 0;
    if (!stage.live) stage.act(() => {
      if (!w.act || !w.neutral) return 0;
      const t = performance.now(), dt = Math.min(0.2, (t - then) / 1000);
      then = t;
      shown = shown ? towards(shown, w.act, 1 - Math.exp(-dt / 0.045)) : w.act;
      return (w.jump = w.who!.apply(shown, w.neutral, now.current.clip.clipName.startsWith('idle') ? 0 : w.gain));
    });
    for (const e of [eye, eye2]) if (e.current) e.current.awake = true;
  };
  const steady = useRef(new Steady());
  const seen2 = (raw: Seen | null) => {
    draw(raw, 1);
    if (raw && bodySeen(raw)) pair.add(1, raw);
  };
  const seen = (raw: Seen | null) => {
    draw(raw);
    if (raw && bodySeen(raw)) pair.add(0, raw);
    const s = raw && both(raw);
    if (w.step !== 'measure' && w.step !== 'pair' && w.step !== 'live' && w.step !== 'count' && w.step !== 'record') return;
    if (!s || !bodySeen(s)) return text('hint', s ? 'Step back until I can see your head and hips' : 'I can’t see anyone');
    const counting = w.step === 'measure' || w.step === 'count';
    text('hint', w.step === 'pair' ? 'Move about: wave both arms, reach forward, turn a little each way' : !legSeen(s.body) ? 'I can’t see your feet. Step back, or jumps will be rougher' : counting ? 'Stand up straight and face the camera' : '');
    if (counting && performance.now() - w.at > (w.count - MEASURE) * 1000) w.warm = [...w.warm, raw!].slice(-50);
    if (!w.neutral) return;
    const a = actOf(s, w.neutral);
    if (w.step === 'record') w.take.push(raw!);
    w.act = steady.current.next(a);
  };
  const draw = (s: Seen | null, which: 0 | 1 = 0) => {
    const c = box.current?.querySelectorAll('canvas')[which], v = (which ? eye2 : eye).current?.video;
    if (!c || !v?.videoHeight) return;
    c.width = v.videoWidth, c.height = v.videoHeight;
    const g = c.getContext('2d')!, at = (i: number): [number, number] => [s!.pic[i].x * c.height, (1 - s!.pic[i].y) * c.height];
    if (!s) return;
    g.lineWidth = 4;
    g.lineCap = 'round';
    for (const [i, j] of LINES) {
      g.strokeStyle = Math.min(s.pic[i].seen, s.pic[j].seen) > 0.5 ? '#46d5e8' : '#ffa34755';
      g.beginPath();
      g.moveTo(...at(i));
      g.lineTo(...at(j));
      g.stroke();
    }
  };
  /** Only if it is there and not the first one. */
  const second = cam2 && cam2 !== (cam || cams[0]?.id) && cams.some((c) => c.id === cam2) ? cam2 : '';
  const list = () => BodyTracker.cameras().then(setCams);
  const open = async (id = cam, cam2 = second) => {
    to('starting');
    const t = new BodyTracker();
    eye.current = t;
    t.onSeen = seen;
    t.onLost = (why) => (now.current.say(why), close());
    const b = document.createElement('div');
    b.className = 'cam';
    const two = cam2 && cam2 !== id;
    b.innerHTML = `<div class="eyes"><div class="eye"><canvas></canvas></div>${two ? '<div class="eye"><canvas></canvas></div>' : ''}</div><div class="big"></div><div class="hint"></div>`;
    b.querySelector('.eye')!.prepend(t.video);
    box.current = b;
    p.holder.append(b);
    try {
      await t.open(id, !!two);
      if (eye.current !== t) return;
      setCam(t.camera);
      if (two && t.camera !== cam2) {
        const o = (eye2.current = new BodyTracker());
        o.onSeen = seen2;
        o.onLost = (why) => (now.current.say(`Second camera: ${why}`), close());
        b.querySelectorAll('.eye')[1].prepend(o.video);
        await o.open(cam2, true, true);
        if (eye.current !== t) return;
      }
      void list();
      calibrate();
    } catch (e) {
      if (eye.current !== t) return;
      now.current.say(e instanceof Error ? e.message : String(e));
      close();
    }
  };
  const close = () => {
    eye.current?.close();
    eye2.current?.close();
    eye.current = eye2.current = null;
    pair.clear();
    setLinked((pair.link = null));
    box.current?.remove();
    box.current = null;
    Object.assign(w, { neutral: null, warm: [], base: [], raw: [], take: [], act: null });
    steady.current = new Steady();
    if (stage.live) stage.act(null);
    to('off');
  };
  /** Count down, so they can walk back and stand up, and measure them. */
  const calibrate = () => {
    live();
    // Either camera may have been moved.
    setLinked((pair.link = null));
    Object.assign(w, { warm: [], at: performance.now() });
    to('measure');
  };
  const record = () => {
    live();
    Object.assign(w, { warm: [], take: [], at: performance.now() });
    to('count');
  };
  const finish = () => {
    const take = w.take;
    w.take = [];
    stage.act(null);
    for (const e of [eye, eye2]) if (e.current) e.current.awake = false;
    const c = now.current.clip, char = stage.bench!.char;
    const made = w.neutral && clipOf(take.map((x) => actOf(both(x), w.neutral!)), w.neutral, w.who!, char, c.modelId, c.clipName, stage.stanceOf, () => stage.poseBase(), w.gain);
    if (!made) {
      now.current.say('I did not see enough of you to make a move of it. Step back and try again.');
      live();
      return to('live');
    }
    now.current.onTake(made);
    to('review');
  };
  // The count and the take run on the clock, not on pictures: they end even when nobody is there.
  useEffect(() => {
    if (step !== 'measure' && step !== 'pair' && step !== 'count' && step !== 'record') return void text('big', '');
    let last = -1;
    const tick = setInterval(() => {
      const t = (performance.now() - w.at) / 1000;
      if (w.step === 'measure' || w.step === 'count') {
        const left = Math.ceil(w.count - t);
        if (left !== last && left > 0) (last = left), text('big', String(left)), beep(520);
        if (t < w.count) return;
        if (w.step === 'measure') {
          text('big', '');
          // Nobody there yet: go on looking until somebody is.
          if (w.warm.length < 15 || !measure()) return;
          steady.current = new Steady();
          beep(1040, 0.35);
          if (!eye2.current) return to('live');
          w.at = performance.now();
          return to('pair');
        }
        measure();
        w.at = performance.now();
        last = -1;
        beep(1040, 0.35);
        to('record');
      } else if (w.step === 'pair') {
        const from = w.at / 1000, left = Math.ceil(MOVE - t);
        text('big', left > 0 ? String(left) : '');
        if (t < MOVE) return;
        // One of them has not seen enough of the person: go on until it has.
        if (pair.matched(from) < ENOUGH) return text('hint', 'Both cameras must see you. Step back, or turn the second one towards you');
        const link = pair.solve(from);
        if (!link || link.error > LOOSE) {
          now.current.say('The two cameras do not agree yet. Keep moving: wave, reach and turn.');
          w.at = performance.now();
          return;
        }
        setLinked((pair.link = link));
        w.warm = w.raw;
        measure();
        steady.current = new Steady();
        beep(1040, 0.35);
        to('live');
      } else if (w.step === 'record') {
        text('big', `● ${Math.max(0, w.secs - t).toFixed(1)}`);
        if (t >= w.secs) clearInterval(tick), beep(390, 0.35), finish();
      }
    }, 50);
    return () => clearInterval(tick);
  }, [step]);
  useEffect(() => {
    (window as any).__studio.capture = { w, seen, seen2, eye, eye2, pair, steady };
    void list();
    // A phone or a webcam that is plugged in now shows up at once.
    navigator.mediaDevices?.addEventListener('devicechange', list);
    return () => (navigator.mediaDevices?.removeEventListener('devicechange', list), close());
  }, []);

  const on = step === 'live' || step === 'review', busy = step === 'measure' || step === 'pair' || step === 'count' || step === 'record';
  const wide = !!linked && linked.angle > 30 && linked.angle < 150;
  return (
    <section>
      <p>Act out <b>{p.clip.clipName}</b> in front of your webcam. Only the joint positions of your body are used. The picture is not recorded and does not leave this computer.</p>
      {cams.length > 1 && <label class="field"><span>Camera</span><select aria-label="Camera" value={cam} disabled={busy || step === 'starting'} onChange={(e) => {
        const id = e.currentTarget.value;
        localStorage.setItem('kaiju.studio.camera', id);
        setCam(id);
        if (step !== 'off') close(), void open(id);
      }}>{cams.map((c) => <option value={c.id}>{c.name}</option>)}</select></label>}
      {cams.length > 1 && <label class="field"><span>Second camera</span><select aria-label="Second camera" value={second} disabled={busy || step === 'starting'} onChange={(e) => {
        const id = e.currentTarget.value;
        localStorage.setItem('kaiju.studio.camera2', id);
        setCam2(id);
        if (step !== 'off') close(), void open(cam, id);
      }}><option value="">None</option>{cams.filter((c) => c.id !== (cam || cams[0].id)).map((c) => <option value={c.id}>{c.name}</option>)}</select></label>}
      {second && on && !linked && <p role="status" class="warn">The second camera is not in use yet. Press Recalibrate.</p>}
      {linked && on && <p role="status" class={wide ? '' : 'warn'}>{wide ? `The cameras are ${Math.round(linked.angle)}° apart.` : `The cameras are ${Math.round(linked.angle)}° apart, which adds little. Put the second one further to your side, about 60 to 90°, and recalibrate.`}</p>}
      {step === 'off' && <button class="go" data-action="camera" onClick={() => void open()}>Start Camera</button>}
      {step === 'starting' && <p role="status">Starting the camera…</p>}
      <h3>Countdown</h3>
      <div class="zones">{[3, 5, 10].map((s) => <button class={count === s ? 'on' : ''} disabled={busy} data-count={s} onClick={() => setCount(s)}>{s} s</button>)}</div>
      {(on || busy) && <>
        <h3>Length</h3>
        <div class="zones">{[2, 3, 5, 8].map((s) => <button class={secs === s ? 'on' : ''} disabled={busy} data-secs={s} onClick={() => setSecs(s)}>{s} s</button>)}</div>
        {!idle && <>
          <h3>Jump Height</h3>
          <div class="zones">{[1, 2, 3].map((g) => <button class={gain === g ? 'on' : ''} disabled={busy} data-gain={g} onClick={() => setGain(g)}>{g}×</button>)}</div>
        </>}
        <div class="row">
          {busy ? <button data-action="cancel" onClick={() => (w.neutral ? (live(), to('live')) : close())}>Cancel</button> : <button class="go" data-action="record" onClick={record}>{step === 'review' ? 'Try Again' : 'Record'}</button>}
          {step === 'review' && <button class="go" data-action="keep" disabled={!p.canSave || p.saved} onClick={p.onSave}>{p.saved ? 'Saved' : 'Save Clip'}</button>}
          <button data-action="recalibrate" disabled={busy} title="Counts down, then measures you again standing straight" onClick={calibrate}>Recalibrate</button>
          <button data-action="camera-off" onClick={close}>Stop Camera</button>
        </div>
        <label class="field"><span>Mirror me</span><input type="checkbox" checked={flip} disabled={busy} onChange={(e) => (setFlip((w.flip = e.currentTarget.checked)), (w.warm = w.base), measure(), (steady.current = new Steady()))} /></label>
      </>}
      <h3>How</h3>
      <p>1. Stand where the camera sees you from head to feet, facing it.</p>
      <p>2. Stand up straight until the count is over: that is what your moves are measured from. Recalibrate if the model stands crooked or you have moved the camera.</p>
      {second && <p>With two cameras, move about after the count, until the numbers are gone: wave, reach forward, turn a little. That is how they find each other. Put the second one 60 to 90° to your side, and do not move either of them afterwards.</p>}
      <p>3. Press Record, stand straight through the count, then act.</p>
      <p>4. {idle ? 'The feet stay planted, and the end is joined to the beginning.' : 'Jump if you like: the model leaves the ground with you. Otherwise its feet stay planted.'}</p>
      {!idle && <p>The start, the wind-up and the blow are found for you. To change them, drag their keys in the timeline.</p>}
    </section>
  );
}
