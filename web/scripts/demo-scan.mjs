#!/usr/bin/env node
// Plays the demo crew headless at full speed for a range of server seeds and prints which game
// features each seed's run shows, so scripts/demo.mjs can record a seed that covers everything.
//   node scripts/demo-scan.mjs --from 1 --to 60 [--players 6] [--json out.json]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WsPilot, act, runGame } from './lib/director.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const STATIONS = ['blade_arm', 'bridge', 'reactor', 'aegis', 'artillery', 'thrusters'];

export function scratchRoot(withWeb = false) {
  const root = mkdtempSync(join(tmpdir(), 'kaiju-demo-'));
  symlinkSync(join(REPO, 'content'), join(root, 'content'));
  symlinkSync(join(REPO, 'assets'), join(root, 'assets'));
  if (withWeb) { mkdirSync(join(root, 'web')); symlinkSync(join(WEB, 'dist'), join(root, 'web/dist')); }
  return root;
}

export function summarize(events, result) {
  const c = {};
  let minHull = 1;
  const jammed = new Set();
  const giftedTo = new Set();
  const flickedTo = new Set();
  for (const e of events) {
    c[e.type] = (c[e.type] ?? 0) + 1;
    if (e.type === 'hull_changed') minHull = Math.min(minHull, e.hull / result.final.max_hull);
    if (e.type === 'junk_added') jammed.add(e.pilot);
    if (e.type === 'energy_changed' && e.from != null && e.delta > 0) giftedTo.add(e.pilot);
    if (e.type === 'card_flicked') flickedTo.add(e.to);
    if (e.type === 'part_broken' && e.salvage) c.salvage = (c.salvage ?? 0) + 1;
  }
  const w = [0, 1, 2].map((x) => result.turns.filter((t) => t.wave === x).length);
  return {
    phase: result.final.phase, hull: `${result.final.hull}/${result.final.max_hull}`, minHullPct: Math.round(minHull * 100),
    turns: w.join('+'), maxPlays: Math.max(...result.turns.map((t) => t.plays)),
    perfect: c.perfect_block ?? 0, redline: c.redline_entered ?? 0, blowback: c.redline_blowback ?? 0, overheatHit: c.overheat_penalty ?? 0,
    breaks: c.part_broken ?? 0, salvage: c.salvage ?? 0, topples: c.part_toppled ?? 0, flicks: c.card_flicked ?? 0, sync: c.sync_triggered ?? 0,
    phase2: c.phase2_triggered ?? 0, regen: c.part_regenerated ?? 0, relicTrig: c.relic_triggered ?? 0, jamBlocked: c.jam_blocked ?? 0,
    jam01: [0, 1].filter((p) => jammed.has(p)).join(''), gift01: [0, 1].filter((p) => giftedTo.has(p)).join(''), flick01: [0, 1].filter((p) => flickedTo.has(p)).join(''),
    relics: result.final.relics.join(','), rejected: result.trace.filter((t) => !t.ok).length,
  };
}

export async function dryRun(seed, players, port) {
  const root = scratchRoot();
  const server = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', root, '--port', String(port), '--seed', String(seed), '--turn-ms', '3600000', '--climax-ms', '1', '--pick-ms', '3600000'], { stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 100; i++) { if (await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false)) break; await sleep(30); }
    const catalog = await (await fetch(`${base}/api/content`)).json();
    const { code } = await (await fetch(`${base}/api/rooms`, { method: 'POST' })).json();
    const seats = [];
    for (let i = 0; i < players; i++) { const p = new WsPilot(base, code, `P${i}`); await p.opened; seats.push(p); }
    for (let i = 0; i < players; i++) await act(seats, i, { type: 'claim_station', station: STATIONS[i] });
    await act(seats, 0, { type: 'start_run' });
    const result = await runGame({ seats, catalog, idleMs: 2 });
    await sleep(30);
    const events = seats[players - 1].events;
    seats.forEach((s) => s.close());
    return { seed, result, events, summary: summarize(events, result) };
  } finally {
    server.kill();
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const from = +opt('--from', 1), to = +opt('--to', 40), players = +opt('--players', 6), par = +opt('--par', 8);
  const out = [];
  let next = from;
  await Promise.all(Array.from({ length: par }, async (_, w) => {
    while (next <= to) {
      const seed = next++;
      try {
        const r = await dryRun(seed, players, 8900 + w);
        out.push(r);
      } catch (e) { console.log(`seed ${seed} failed: ${e.message}`); }
    }
  }));
  out.sort((a, b) => a.seed - b.seed);
  const cols = Object.keys(out[0].summary);
  console.log(['seed', ...cols].join('\t'));
  for (const r of out) console.log([r.seed, ...cols.map((k) => r.summary[k])].join('\t'));
  const wins = out.filter((r) => r.summary.phase === 'victory').length;
  console.log(`\n${wins}/${out.length} victories`);
  if (opt('--json')) writeFileSync(opt('--json'), JSON.stringify(out.map((r) => ({ seed: r.seed, summary: r.summary }))));
}
