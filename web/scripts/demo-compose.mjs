#!/usr/bin/env node
// Turns a scripts/demo.mjs capture into the demo video: re-times the slowed frames, lays out the TV
// and both phones on a 1920×1080 canvas, burns in chapter captions / mechanic call-outs / a feature
// checklist, and renders the soundtrack offline from the logged synth calls.
//
//   node scripts/demo-compose.mjs [--in ../demo/work/take] [--out ../demo/kaiju-crew-demo.mp4] [--no-audio]
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const IN = resolve(opt('--in', join(REPO, 'demo/work/take')));
const OUT = resolve(opt('--out', join(REPO, 'demo/kaiju-crew-demo.mp4')));
const BITRATE = opt('--bitrate', '7M');
const meta = JSON.parse(readFileSync(join(IN, 'meta.json'), 'utf8'));
const K = meta.K;
const T = (wall) => Math.max(0, (wall - meta.t0) / 1000 / K); // wall ms -> video seconds
const DUR = T(meta.end);
console.log(`composing ${DUR.toFixed(1)}s from ${IN}`);

// ---- frame lists -----------------------------------------------------------------------------
const TV_ONLY = !existsSync(join(IN, 'p0')); // a --tv-only take: the TV fills the frame, nothing on top
for (const d of TV_ONLY ? ['tv'] : ['tv', 'p0', 'p1']) {
  const rows = readFileSync(join(IN, d, 'index.tsv'), 'utf8').trim().split('\n').map((l) => l.split('\t')).map(([f, t]) => [f, T(+t)]);
  // keep the last frame at or before t0 as the opening frame
  let start = 0;
  while (start + 1 < rows.length && rows[start + 1][1] <= 0) start++;
  let s = '';
  for (let i = start; i < rows.length; i++) {
    const from = i === start ? 0 : rows[i][1];
    const to = i + 1 < rows.length ? Math.min(rows[i + 1][1], DUR) : DUR;
    if (to - from <= 0) continue;
    s += `file '${rows[i][0]}'\nduration ${(to - from).toFixed(5)}\n`;
  }
  writeFileSync(join(IN, d, 'list.txt'), s);
}

// ---- captions (ASS) --------------------------------------------------------------------------
const ts = (sec) => { const c = Math.max(0, Math.round(sec * 100)); return `${Math.floor(c / 360000)}:${String(Math.floor(c / 6000) % 60).padStart(2, '0')}:${String(Math.floor(c / 100) % 60).padStart(2, '0')}.${String(c % 100).padStart(2, '0')}`; };
const col = (hex, a = 0) => `&H${a.toString(16).padStart(2, '0').toUpperCase()}${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}`.toUpperCase();
const esc = (t) => t.replace(/\{/g, '(').replace(/\}/g, ')');
const wrap = (text, width) => {
  const out = [];
  let line = '';
  for (const w of text.split(' ')) {
    if (line && (line + ' ' + w).length > width) { out.push(line); line = w; } else line = line ? `${line} ${w}` : w;
  }
  if (line) out.push(line);
  return out.join('\\N');
};
const ACCENT = '#35b8ff', GOLD = '#ffd24a', TEXT = '#d5e0ee', DIM = '#475468', LIT = '#7dffb0', WHITE = '#ffffff';
const style = (name, size, hex, bold, spacing = 0) => `Style: ${name},Noto Sans,${size},${col(hex)},${col(hex)},${col('#000000')},${col('#000000', 128)},${bold ? -1 : 0},0,0,0,100,100,${spacing},0,1,0,0,7,0,0,0,1`;
const lines = [];
const ev = (from, to, sty, x, y, text, fx = '') => { if (to - from > 0.02) lines.push(`Dialogue: 0,${ts(from)},${ts(to)},${sty},,0,0,0,,{\\pos(${x},${y})${fx}}${text}`); };
const rect = (from, to, x, y, w, h, hex, alpha = 0) => { if (to - from > 0.02) lines.push(`Dialogue: 0,${ts(from)},${ts(to)},Box,,0,0,0,,{\\pos(${x},${y})\\p1\\1c${col(hex).slice(0, 2)}${col(hex).slice(4)}&\\1a&H${alpha.toString(16).padStart(2, '0')}&}m 0 0 l ${w} 0 ${w} ${h} 0 ${h}{\\p0}`); };

// chapters: kicker + title + body in the band under the TV
const ch = meta.chapters.map((c) => ({ ...c, t: T(c.at) }));
ch.forEach((c, i) => {
  const end = i + 1 < ch.length ? ch[i + 1].t : DUR;
  const fresh = i === 0 || ch[i - 1].title !== c.title;
  const fade = fresh ? '\\fad(250,0)' : '';
  if (c.kicker) ev(c.t, end, 'Kicker', 44, 742, esc(c.kicker), fade);
  ev(c.t, end, 'Title', 42, 770, esc(c.title), fade);
  ev(c.t, end, 'Body', 44, 838, wrap(esc(c.text), 104), '\\fad(250,0)');
});
// mechanic call-outs: one at a time along the bottom of the band
const notes = meta.notes.map((n) => ({ ...n, t: T(n.at) }));
let prev = -10;
for (const n of notes) { n.start = Math.max(n.t, prev + 3.4); prev = n.start; }
notes.forEach((n, i) => {
  const end = Math.min(i + 1 < notes.length ? notes[i + 1].start : DUR, n.start + 7);
  rect(n.start, end, 44, 962, 6, 84, GOLD);
  rect(n.start, end, 50, 962, 1186, 84, '#141b27');
  ev(n.start, end, 'NoteTitle', 68, 968, esc(n.title), '\\fad(150,150)');
  ev(n.start, end, 'NoteText', 68, 1004, esc(n.text), '\\fad(150,150)');
});
// phone labels
const NICE = { blade_arm: 'BLADE ARM', bridge: 'BRIDGE', reactor: 'REACTOR', aegis: 'AEGIS', artillery: 'ARTILLERY', thrusters: 'THRUSTERS' };
ev(0, DUR, 'Label', 1294, 10, `PHONE 1 · ${meta.names[0]} · ${NICE[meta.stations[0]]}`);
ev(0, DUR, 'Label', 1606, 10, `PHONE 2 · ${meta.names[1]} · ${NICE[meta.stations[1]]}`);
// feature checklist
const CHECK = [
  ['join', 'QR join, pick a station'], ['briefing', 'Three-slide briefing'], ['cards', 'Tap, drag or slam cards'], ['spill', 'Icons spill over'], ['lesson', 'Lessons freeze the clock'],
  ['special', 'Station Special'], ['block', 'Attack blocked'], ['hit', 'Heart lost'], ['down', 'Mech down'], ['reboot', 'Reboot a squadmate'], ['break', 'Part break'], ['cannon', 'Squad Convergence'], ['reload', 'Emergency Reload'], ['draft', 'Card draft'], ['relic', 'Relic vote'],
  ['wave1', 'Wave 1 · Razormaw Scout'], ['wave2', 'Wave 2 · Trench-Hound'], ['wave3', 'Wave 3 · Ironback'], ['lock', 'Padlocks'], ['wave4', 'Wave 4 · Volt-Shrike'], ['phase2', 'Phase 2'], ['wave5', 'Wave 5 · Kraken-Zero Apex'], ['end', 'End screen'],
].filter(([key]) => meta.marks[key]);
ev(0, DUR, 'Kicker', 1296, 708, 'IN THIS VIDEO');
CHECK.forEach(([key, label], i) => {
  const x = i < 11 ? 1296 : 1600;
  const y = 742 + (i % 11) * 28;
  const at = meta.marks[key] ? T(meta.marks[key]) : DUR;
  ev(0, at, 'CheckDim', x, y, `•  ${label}`);
  ev(at, DUR, 'CheckLit', x, y, `•  ${label}`, '\\fad(300,0)');
});
const ass = `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${style('Kicker', 20, ACCENT, true, 3)}
${style('Title', 50, WHITE, true, 1)}
${style('Body', 27, TEXT, false)}
${style('NoteTitle', 25, GOLD, true, 2)}
${style('NoteText', 23, TEXT, false)}
${style('Label', 17, TEXT, true, 1.5)}
${style('CheckDim', 19, DIM, false)}
${style('CheckLit', 19, LIT, true)}
${style('Box', 10, WHITE, false)}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join('\n')}
`;
writeFileSync(join(IN, 'captions.ass'), ass);

// ---- soundtrack ------------------------------------------------------------------------------
let wav = null;
if (!args.includes('--no-audio') && meta.audio?.length && meta.tvClock) {
  const off = (meta.tvClock.wall0 - meta.t0) / K - meta.tvClock.p0; // page-clock ms -> video ms
  const log = [];
  const held = {};
  for (const e of meta.audio) {
    const t = e[0] + off;
    if (t <= 0) { if (e[1] === 'setMuted' || e[1] === 'setTimeScale') held[e[1]] = e; continue; }
    log.push([t, ...e.slice(1)]);
  }
  for (const e of Object.values(held)) log.unshift([10, ...e.slice(1)]);
  const port = 8811;
  const server = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', process.env.KAIJU_ROOT || join(REPO, 'demo/work/stage'), '--port', String(port)], { stdio: 'ignore' });
  let browser;
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 80; i++) { if (await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false)) break; await new Promise((r) => setTimeout(r, 100)); }
    const { code } = await (await fetch(`${base}/api/rooms`, { method: 'POST' })).json();
    browser = await launch();
    const page = await browser.newPage();
    await page.goto(`${base}/tv?room=${code}&q=low`);
    await page.waitForFunction('typeof window.__renderAudio === "function"', { timeout: 60000 });
    const t0 = Date.now();
    const bytes = await page.evaluate((log, dur) => window.__renderAudio(log, dur), log, DUR + 0.5);
    const parts = [];
    const CH = 3 * 1024 * 1024;
    for (let o = 0; o < bytes; o += CH) {
      const b64 = await page.evaluate((o, n) => {
        const u = window.__wav.subarray(o, o + n);
        let s = '';
        for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
        return btoa(s);
      }, o, CH);
      parts.push(Buffer.from(b64, 'base64'));
    }
    wav = join(IN, 'audio.wav');
    writeFileSync(wav, Buffer.concat(parts));
    console.log(`soundtrack: ${log.length} synth calls rendered in ${((Date.now() - t0) / 1000).toFixed(0)}s → ${(bytes / 1e6).toFixed(0)} MB wav`);
  } finally {
    try { await browser?.close(); } catch {}
    server.kill();
  }
} else console.log('no soundtrack');

// ---- composite -------------------------------------------------------------------------------
const PW = 300, PH = 650;
const filter = [
  `color=c=0x090c12:s=1920x1080:r=30:d=${DUR.toFixed(3)}[bg]`,
  `[0:v]fps=30,format=yuv420p[tv]`,
  `[1:v]fps=30,scale=${PW}:${PH}:flags=lanczos[pa]`,
  `[2:v]fps=30,scale=${PW}:${PH}:flags=lanczos[pb]`,
  `[bg]drawbox=x=1292:y=38:w=${PW + 4}:h=${PH + 4}:color=0x2a3546:t=fill,drawbox=x=1604:y=38:w=${PW + 4}:h=${PH + 4}:color=0x2a3546:t=fill,drawbox=x=1280:y=0:w=1:h=1080:color=0x1c2533:t=fill,drawbox=x=0:y=720:w=1280:h=1:color=0x1c2533:t=fill[b0]`,
  `[b0][tv]overlay=0:0[b1]`,
  `[b1][pa]overlay=1294:40[b2]`,
  `[b2][pb]overlay=1606:40[b3]`,
  `[b3]ass=captions.ass[v]`,
].join(';');
const ff = ['-y', '-loglevel', 'error',
  '-f', 'concat', '-safe', '0', '-i', 'tv/list.txt', ...(TV_ONLY ? [] : ['-f', 'concat', '-safe', '0', '-i', 'p0/list.txt', '-f', 'concat', '-safe', '0', '-i', 'p1/list.txt']),
  ...(wav ? ['-i', 'audio.wav'] : []),
  '-filter_complex', TV_ONLY ? '[0:v]fps=30,format=yuv420p[v]' : filter, '-map', '[v]', ...(wav ? ['-map', TV_ONLY ? '1:a' : '3:a', '-af', 'alimiter=limit=0.84:level=false', '-c:a', 'aac', '-b:a', '160k'] : []),
  '-c:v', 'libopenh264', '-b:v', BITRATE, '-maxrate', BITRATE, '-pix_fmt', 'yuv420p', '-g', '60', '-r', '30', '-t', DUR.toFixed(3), '-movflags', '+faststart', OUT];
execFileSync('ffmpeg', ff, { cwd: IN, stdio: 'inherit' });
console.log(`wrote ${OUT}`);
if (existsSync(OUT)) console.log(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size,bit_rate:stream=codec_name,width,height,r_frame_rate', '-of', 'default=nw=1', OUT]).toString());
