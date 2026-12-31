// Watches the TV from inside the page, every frame: what was on screen, for how long, and whether it fitted.
export const watchTv = (tv) => tv.evaluate(() => {
  const s = (window.__watch = { beats: [], moves: [], clipped: {}, glow: {}, victories: [], phases: [], doors: [], sigs: {}, holo: 0 });
  let beat = null, run = null, vic = null, phase = '', door = '', n = 0;
  const tick = (t) => {
    requestAnimationFrame(tick);
    const T = window.__tv, st = T?.stats(), view = T?.view();
    if (!st || !view) return;
    if (st.serverPhase !== phase) s.phases.push([(phase = st.serverPhase), Math.round(t)]);
    const clock = document.querySelector('.clock')?.textContent ?? '';
    const b = document.querySelector('.beat')?.dataset.beat ?? '';
    if (b !== (beat?.b ?? '')) { if (beat) s.beats.push(beat); beat = b ? { b, from: t, to: t, c0: clock, c1: clock, wave: view.wave_index } : null; }
    if (beat) { beat.to = t; beat.c1 = clock; }
    // The run to new places says nothing on the screen, so it is read off the squad.
    if (T.field().scrambling) { if (!run) s.moves.push((run = { from: t, to: t, c0: clock, c1: clock, held: 0 }));
      // A lesson card stops the whole scene, wherever they are in the run.
      if (document.querySelector('.teach.on')) run.held += t - run.to;
      run.to = t; run.c1 = clock; } else run = null;
    const d = document.querySelector('.doors')?.dataset.state ?? '';
    if (d !== door) s.doors.push([(door = d), Math.round(t), st.layout]);
    if (st.layout !== s.room) { if (s.room === 'battle') s.left = [st.serverPhase, d]; s.room = st.layout; }
    const g = T.glow();
    if (g.holo > 0 && view.phase !== 'lobby') s.holo++;
    // Nothing may shine off the forearm or the shield while nobody is striking.
    if (view.phase === 'wave_victory' && T.swoop().on || (view.phase === 'combat_turn' && !st.busy && !st.queue)) {
      for (const k of ['ribbon', 'mouth', 'vents']) if (g[k]) s.glow[k] = (s.glow[k] ?? 0) + 1;
      if (g.barrier > 0.05) s.glow.barrier = (s.glow.barrier ?? 0) + 1;
    }
    const sw = T.swoop();
    if (sw.on) {
      if (!vic) s.victories.push((vic = { wave: view.wave_index, from: t, to: t, y0: 1e9, y1: 0, a0: null, turn: 0, tx: [...sw.squad], drift: 0, jump: 0, last: null }));
      vic.to = t;
      vic.y0 = Math.min(vic.y0, sw.pos[1]); vic.y1 = Math.max(vic.y1, sw.pos[1]);
      const a = Math.atan2(sw.pos[2] - sw.squad[2], sw.pos[0] - sw.squad[0]);
      if (vic.a0 != null) { let da = a - vic.a0; da = Math.atan2(Math.sin(da), Math.cos(da)); vic.turn += Math.abs(da); }
      vic.a0 = a;
      if (vic.last) vic.jump = Math.max(vic.jump, Math.hypot(...sw.pos.map((x, i) => x - vic.last[i])));
      vic.last = [...sw.pos];
      vic.drift = Math.max(vic.drift, Math.hypot(sw.squad[0] - vic.tx[0], sw.squad[2] - vic.tx[2]));
    } else vic = null;
    if (n++ % 6 === 0) for (const e of document.querySelectorAll('.hud h1, .stamp, .title')) {
      const r = e.getBoundingClientRect();
      const panel = e.closest('.panel'); // one that is sliding away is not a banner
      if ((panel && !panel.classList.contains('on')) || !r.width || !e.textContent.trim() || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const moving = (x) => x.playState === 'running';
      let still = !e.getAnimations({ subtree: true }).some(moving);
      for (let p = e.parentElement; p && still; p = p.parentElement) still = !p.getAnimations().some(moving);
      if (!still) continue;
      if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1 || e.scrollWidth > e.clientWidth + 3) s.clipped[e.textContent.trim().slice(0, 50)] = [r.left, r.right, e.scrollWidth, e.clientWidth].map(Math.round);
    }
  };
  requestAnimationFrame(tick);
});

/** Back in the lobby: the battle was left behind shut doors, not by a cut. */
export async function doorsHome(tv, ok) {
  const left = await tv.evaluate(() => window.__watch.left);
  ok(left?.[0] === 'lobby' && left[1] === 'shut', `the lobby comes up behind shut doors (${left})`);
}

/** What the watcher saw, judged. Shared by the live run and the simulator. */
export async function judgeTv(tv, ok, { waves }) {
  const w = await tv.evaluate(() => ({ ...window.__watch, signed: window.__tv.signed(), voice: window.__tv.voice().log, errors: window.__tv.errors() }));
  const len = (b) => b.to - b.from - (b.held ?? 0);
  const of = (k) => w.beats.filter((b) => b.b === k);
  const range = (l) => `${l.length}x ${Math.round(Math.min(...l.map(len)))}-${Math.round(Math.max(...l.map(len)))} ms`;
  // The first look at a wave is 2.5 s; after a change of places the squad has already had the run to look, so 2 s.
  const moved = (x) => w.moves.some((m) => x.from > m.from && x.from - m.to < 700), first = of('scan').filter((b) => !moved(b)), later = of('scan').filter(moved);
  if (first.length) ok(first.every((b) => len(b) > 2100 && len(b) < 2900 && b.c0 === b.c1), `the first TARGETS ACQUIRED of a wave holds the clock 2.5 s: ${range(first)}`);
  if (later.length) ok(later.every((b) => len(b) > 1450 && len(b) < 2500 && b.c0 === b.c1), `after a scramble it holds the clock 2 s: ${range(later)}`);
  if (w.moves.length) ok(w.moves.every((b) => len(b) > 650 && len(b) < 1900 && b.c0 === b.c1), `the squad changes places in about 1.2 s with the clock held: ${range(w.moves)}${w.moves.some((b) => b.held) ? `, ${w.moves.filter((b) => b.held).length} with a lesson in the middle (${w.moves.filter((b) => b.held).map((b) => Math.round(b.held)).join(', ')} ms)` : ''}`);
  ok(!of('move').length, 'and without a word about it');
  const done = [...of('clear'), ...of('up')];
  ok(done.length > 0 && done.every((b) => len(b) > 1200 && len(b) < 1900), `EYES UP beat after each turn is 1.5 s: ${range(done)}`);
  ok(!Object.keys(w.clipped).length, `no clipped banner ${JSON.stringify(w.clipped)}`);
  ok(!Object.keys(w.glow).length, `no stray blade or shield light ${JSON.stringify(w.glow)}`);
  ok(w.victories.length === waves, `${w.victories.length} victory shots`);
  for (const v of w.victories) ok(v.drift < 0.05 && v.y1 > 2.5 * v.y0 && v.turn > 0.05 && v.jump < 0.6, `victory after wave ${v.wave}: ${((v.to - v.from) / 1000).toFixed(1)} s, camera ${v.y0.toFixed(1)} to ${v.y1.toFixed(1)} high, ${(v.turn * 57.3).toFixed(0)}° round, squad moved ${v.drift.toFixed(2)}, largest step ${v.jump.toFixed(2)}`);
  ok(!w.errors.length, `no stage errors ${w.errors.slice(0, 3).join(' | ')}`);
  console.log('moves:', w.signed.map((s) => `${s.station}/${s.pilot}`).join(' '));
  console.log('cut lines:', w.voice.filter((l) => l.cut).map((l) => l.id).join(' ') || 'none');
  return w;
}
