#!/usr/bin/env node
// Contact sheet of sandbox shots: node scripts/fx-sandbox/sheet.mjs out.png shotA shotB ... (2 columns, half size)
import sharp from 'sharp';
const [out, ...names] = process.argv.slice(2);
const w = 640, h = 360, cols = 2, rows = Math.ceil(names.length / cols);
const tiles = await Promise.all(names.map(async (n, i) => ({ input: await sharp(`/tmp/kc-fx-shots/${n}.png`).resize(w, h).toBuffer(), left: (i % cols) * w, top: Math.floor(i / cols) * h })));
await sharp({ create: { width: w * cols, height: h * rows, channels: 3, background: '#000' } }).composite(tiles).png().toFile(out);
console.log(out);
