// Procedural PBR surface recipes evaluated in model space (Sculta Y-up GLB coords).
// Each recipe returns, for a 3D point p=[x,y,z] and normal n:
//   c  : [r,g,b] albedo modulation (multiplied by the material baseColorFactor at runtime)
//   h  : height in model units (used to derive the tangent-space normal map)
//   r  : roughness 0..1      m : metalness 0..1
//   e  : emissive mask 0..1 (multiplied by the material emissiveFactor at runtime)
// `b` carries the Sculta-authored scalar factors { rough, metal, emissive:boolean }.

// ---------- hashing & noise ----------
function hash3(ix, iy, iz, seed) {
  let h = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + seed * 974711) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}
const fade = (t) => t * t * (3 - 2 * t);
export function vnoise(x, y, z, seed = 0) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = fade(x - ix), fy = fade(y - iy), fz = fade(z - iz);
  const a = hash3(ix, iy, iz, seed), b = hash3(ix + 1, iy, iz, seed);
  const c = hash3(ix, iy + 1, iz, seed), d = hash3(ix + 1, iy + 1, iz, seed);
  const e = hash3(ix, iy, iz + 1, seed), f = hash3(ix + 1, iy, iz + 1, seed);
  const g = hash3(ix, iy + 1, iz + 1, seed), h = hash3(ix + 1, iy + 1, iz + 1, seed);
  const x1 = a + (b - a) * fx, x2 = c + (d - c) * fx;
  const x3 = e + (f - e) * fx, x4 = g + (h - g) * fx;
  const y1 = x1 + (x2 - x1) * fy, y2 = x3 + (x4 - x3) * fy;
  return y1 + (y2 - y1) * fz;
}
export function fbm(x, y, z, oct = 4, seed = 0) {
  let a = 0.5, s = 0, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * vnoise(x, y, z, seed + i * 17);
    n += a; a *= 0.5; x *= 2.03; y *= 2.03; z *= 2.03;
  }
  return s / n;
}
export function ridged(x, y, z, oct = 4, seed = 0) {
  let a = 0.5, s = 0, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * (1 - Math.abs(2 * vnoise(x, y, z, seed + i * 31) - 1));
    n += a; a *= 0.5; x *= 2.1; y *= 2.1; z *= 2.1;
  }
  return s / n;
}
const W = { f1: 0, f2: 0, id: 0 };
/** 3D Worley noise. cheb=true gives angular (panel-like) cells. Result in shared object W. */
export function worley(x, y, z, seed = 0, cheb = false) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  let f1 = 9, f2 = 9, id = 0;
  for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const cx = ix + dx, cy = iy + dy, cz = iz + dz;
    const px = cx + hash3(cx, cy, cz, seed) - x;
    const py = cy + hash3(cx, cy, cz, seed + 1) - y;
    const pz = cz + hash3(cx, cy, cz, seed + 2) - z;
    const d = cheb ? Math.max(Math.abs(px), Math.abs(py), Math.abs(pz)) : Math.sqrt(px * px + py * py + pz * pz);
    if (d < f1) { f2 = f1; f1 = d; id = hash3(cx, cy, cz, seed + 3); }
    else if (d < f2) f2 = d;
  }
  W.f1 = f1; W.f2 = f2; W.id = id;
  return W;
}
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const mix = (a, b, t) => a + (b - a) * t;
const grey = (v) => [v, v, v];

// ---------- recipes ----------
// Every recipe takes (x, y, z, n, b, s) where s is a frequency multiplier.
const R = {
  // Overlapping reptile scales with dark crevices; emissive = glowing seams in patches.
  hide(x, y, z, n, b, s) {
    const w = worley(x * 3.2 * s, y * 3.2 * s, z * 3.2 * s, 11);
    const edge = w.f2 - w.f1, id = w.id;
    const plate = sstep(0.02, 0.22, edge);
    const big = fbm(x * 0.6 * s, y * 0.6 * s, z * 0.6 * s, 3, 5);
    const fine = fbm(x * 14 * s, y * 14 * s, z * 14 * s, 2, 9);
    const v = (0.5 + 0.5 * plate) * (0.72 + 0.28 * id) * (0.8 + 0.4 * big) * (0.92 + 0.16 * fine);
    const patch = sstep(0.5, 0.68, fbm(x * 0.9 * s, y * 0.9 * s, z * 0.9 * s, 2, 77));
    return {
      c: [clamp01(v * 1.02), clamp01(v), clamp01(v * 0.94)],
      h: 0.045 * plate * (0.7 + 0.3 * id) + 0.008 * fine,
      r: clamp01(b.rough + 0.18 * (1 - plate) - 0.1 * id * plate),
      m: b.metal,
      e: b.emissive ? (1 - sstep(0.0, 0.1, edge)) * patch : 0,
    };
  },
  // Wrinkled membrane / flesh with pulsing veins.
  flesh(x, y, z, n, b, s) {
    const rd = ridged(x * 1.8 * s, y * 1.8 * s, z * 1.8 * s, 4, 21);
    const fine = fbm(x * 9 * s, y * 9 * s, z * 9 * s, 3, 4);
    const vein = sstep(0.86, 0.95, ridged(x * 1.1 * s, y * 1.1 * s, z * 1.1 * s, 2, 55));
    const v = 0.55 + 0.35 * rd + 0.1 * fine;
    return {
      c: [clamp01(v * 1.05), clamp01(v * 0.95), clamp01(v * 0.95)],
      h: 0.05 * rd + 0.01 * fine + 0.02 * vein,
      r: clamp01(b.rough - 0.15 * rd),
      m: b.metal,
      e: b.emissive ? vein : 0,
    };
  },
  // Bone / horn / tooth: growth striations and pores.
  bone(x, y, z, n, b, s) {
    const st = fbm(x * 9 * s, y * 0.9 * s, z * 9 * s, 3, 8);
    const band = 0.5 + 0.5 * Math.sin((y * 5 + fbm(x * 2, y * 2, z * 2, 2, 3) * 3) * s);
    const pores = sstep(0.72, 0.8, vnoise(x * 22 * s, y * 22 * s, z * 22 * s, 6));
    const v = 0.7 + 0.2 * st + 0.1 * band - 0.25 * pores;
    return { c: [clamp01(v), clamp01(v * 0.97), clamp01(v * 0.9)], h: 0.02 * st + 0.012 * band - 0.02 * pores, r: clamp01(b.rough + 0.1 * st), m: b.metal, e: 0 };
  },
  // Chitin / carapace shell: glossy growth ridges and speckle.
  chitin(x, y, z, n, b, s) {
    const warp = fbm(x * 1.2 * s, y * 1.2 * s, z * 1.2 * s, 3, 13);
    const ridge = 0.5 + 0.5 * Math.sin((x * 1.5 + y * 6 + z * 2.5 + warp * 5) * s);
    const speck = vnoise(x * 18 * s, y * 18 * s, z * 18 * s, 2);
    const crack = sstep(0.9, 0.96, ridged(x * 2.2 * s, y * 2.2 * s, z * 2.2 * s, 3, 61));
    const v = 0.62 + 0.25 * ridge * ridge + 0.13 * speck - 0.3 * crack;
    return {
      c: grey(clamp01(v)),
      h: 0.03 * ridge * ridge - 0.03 * crack,
      r: clamp01(b.rough + 0.2 * (1 - ridge) * speck),
      m: b.metal,
      e: b.emissive ? crack : 0,
    };
  },
  // Armor plate metal: angular panels, seams, scratches; emissive = glowing reactor seams.
  plate(x, y, z, n, b, s) {
    const w = worley(x * 0.85 * s, y * 0.85 * s, z * 0.85 * s, 31, true);
    const edge = w.f2 - w.f1, id = w.id;
    const seam = 1 - sstep(0.015, 0.05, edge);
    const scr = sstep(0.7, 0.85, fbm(x * 30 * s, y * 2 * s, z * 4 * s, 2, 3)) * 0.6 + sstep(0.75, 0.9, fbm(x * 3 * s, y * 28 * s, z * 3 * s, 2, 19)) * 0.4;
    const grime = fbm(x * 1.3 * s, y * 1.3 * s, z * 1.3 * s, 4, 41);
    const micro = vnoise(x * 40 * s, y * 40 * s, z * 40 * s, 7);
    const v = (0.74 + 0.18 * id) * (0.8 + 0.3 * grime) * (1 - 0.7 * seam) + 0.14 * scr;
    const patch = sstep(0.42, 0.6, fbm(x * 0.7 * s, y * 0.7 * s, z * 0.7 * s, 2, 88));
    return {
      c: grey(clamp01(v)),
      h: -0.035 * seam - 0.006 * scr + 0.003 * micro,
      r: clamp01(b.rough + 0.25 * (grime - 0.5) - 0.12 * scr + 0.3 * seam),
      m: clamp01(b.metal * (1 - 0.5 * seam)),
      e: b.emissive ? seam * patch : 0,
    };
  },
  // Painted industrial hull: paint chips to bare metal, vertical grime streaks, panel seams.
  painted(x, y, z, n, b, s) {
    const w = worley(x * 0.7 * s, y * 0.7 * s, z * 0.7 * s, 47, true);
    const seam = 1 - sstep(0.015, 0.045, w.f2 - w.f1);
    const chipN = fbm(x * 5 * s, y * 5 * s, z * 5 * s, 4, 23);
    const chip = sstep(0.62, 0.66, chipN + 0.25 * seam);
    const streak = fbm(x * 6 * s, y * 0.5 * s, z * 6 * s, 3, 29);
    const scr = sstep(0.78, 0.9, fbm(x * 26 * s, y * 3 * s, z * 5 * s, 2, 3));
    const paint = (0.82 + 0.12 * w.id) * (0.75 + 0.35 * streak) * (1 - 0.6 * seam);
    const v = mix(paint, 0.42 + 0.2 * scr, chip);
    return {
      c: grey(clamp01(v + 0.08 * scr)),
      h: -0.03 * seam - 0.012 * chip,
      r: clamp01(mix(b.rough + 0.2 * (streak - 0.5), 0.35, chip)),
      m: clamp01(mix(b.metal, 1, chip)),
      e: b.emissive ? seam * sstep(0.45, 0.6, fbm(x * 0.6, y * 0.6, z * 0.6, 2, 90)) : 0,
    };
  },
  // Brushed / spun metal (copper coils, rails, blades).
  brushed(x, y, z, n, b, s) {
    const a = fbm(x * 3 * s, y * 60 * s, z * 3 * s, 2, 14);
    const tar = fbm(x * 2 * s, y * 2 * s, z * 2 * s, 3, 15);
    const v = 0.78 + 0.16 * a - 0.2 * sstep(0.55, 0.8, tar);
    return { c: grey(clamp01(v)), h: 0.004 * a, r: clamp01(b.rough + 0.2 * (a - 0.5) + 0.2 * sstep(0.55, 0.8, tar)), m: b.metal, e: b.emissive ? sstep(0.6, 0.9, a) : 0 };
  },
  // Glazed ceramic / gold leaf plating with fine crackle.
  ceramic(x, y, z, n, b, s) {
    const w = worley(x * 5 * s, y * 5 * s, z * 5 * s, 71);
    const crack = 1 - sstep(0.0, 0.035, w.f2 - w.f1);
    const tone = fbm(x * 1.5 * s, y * 1.5 * s, z * 1.5 * s, 3, 72);
    const v = (0.85 + 0.15 * tone) * (1 - 0.45 * crack);
    return { c: grey(clamp01(v)), h: -0.01 * crack, r: clamp01(b.rough + 0.35 * crack), m: clamp01(b.metal * (1 - 0.6 * crack)), e: b.emissive ? crack : 0 };
  },
  // Frosted cryo metal: ice crystals over pale alloy.
  frost(x, y, z, n, b, s) {
    const w = worley(x * 7 * s, y * 7 * s, z * 7 * s, 81);
    const ice = sstep(0.45, 0.75, fbm(x * 2.2 * s, y * 2.2 * s, z * 2.2 * s, 4, 82));
    const cr = 1 - sstep(0.0, 0.12, w.f1);
    const v = mix(0.7, 0.95 + 0.05 * cr, ice);
    return { c: [clamp01(v * 0.96), clamp01(v), clamp01(v * 1.04)], h: 0.02 * ice * (0.5 + 0.5 * cr), r: clamp01(mix(b.rough, 0.75, ice)), m: clamp01(b.metal * (1 - 0.8 * ice)), e: b.emissive ? ice * cr : 0 };
  },
  // Ribbed rubber / cabling / hydraulics.
  rubber(x, y, z, n, b, s) {
    const rib = 0.5 + 0.5 * Math.sin(y * 24 * s);
    const dust = fbm(x * 3 * s, y * 3 * s, z * 3 * s, 3, 91);
    const v = 0.7 + 0.2 * dust + 0.1 * rib;
    return { c: grey(clamp01(v)), h: 0.012 * rib, r: clamp01(b.rough + 0.1 * dust), m: b.metal, e: 0 };
  },
  // Glowing reactor core / plasma: turbulent cells. Emissive everywhere.
  core(x, y, z, n, b, s) {
    const wx = fbm(x * 1.4 * s, y * 1.4 * s, z * 1.4 * s, 3, 101) * 2.5;
    const w = worley((x + wx) * 2.4 * s, (y + wx) * 2.4 * s, (z - wx) * 2.4 * s, 102);
    const cell = sstep(0.0, 0.5, w.f2 - w.f1);
    const hot = 0.45 + 0.55 * (1 - cell);
    return { c: grey(clamp01(0.6 + 0.4 * hot)), h: 0.015 * cell, r: clamp01(b.rough), m: b.metal, e: clamp01(0.35 + 0.65 * hot) };
  },
  // Faceted crystal / plasma blade: sharp facets with bright edges. Emissive everywhere.
  crystal(x, y, z, n, b, s) {
    const w = worley(x * 1.6 * s, y * 1.6 * s, z * 1.6 * s, 111, true);
    const edge = 1 - sstep(0.0, 0.08, w.f2 - w.f1);
    const v = 0.65 + 0.35 * w.id;
    return { c: grey(clamp01(v + 0.3 * edge)), h: 0.02 * w.id - 0.02 * edge, r: clamp01(b.rough * (0.6 + 0.6 * w.id)), m: b.metal, e: clamp01(0.4 + 0.3 * w.id + 0.6 * edge) };
  },
  // Hard-light hex lattice projected along the dominant normal axis. Emissive lines.
  hardlight(x, y, z, n, b, s) {
    const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
    let u, v;
    if (ax >= ay && ax >= az) { u = y; v = z; } else if (ay >= az) { u = x; v = z; } else { u = x; v = y; }
    const k = 2.6 * s; u *= k; v *= k;
    // hex distance field
    const q = v / 0.8660254, r0 = u - q * 0.5;
    const rq = Math.round(q), rr = Math.round(r0);
    const rs = Math.round(-q - r0);
    const dq = Math.abs(rq - q), dr = Math.abs(rr - r0), ds = Math.abs(rs + q + r0);
    const d = Math.max(dq, dr, ds);
    const line = sstep(0.36, 0.48, d);
    return { c: grey(0.55 + 0.45 * line), h: 0.012 * line, r: clamp01(b.rough), m: b.metal, e: clamp01(0.25 + 0.75 * line) };
  },
  // Neon tube / sign: full emissive with scanlines.
  neon(x, y, z, n, b, s) {
    const scan = 0.85 + 0.15 * Math.sin(y * 40 * s);
    return { c: grey(0.9), h: 0, r: clamp01(b.rough), m: b.metal, e: scan };
  },
  // Natural rock / basalt: strata + ridged fractures; emissive = lava in cracks.
  rock(x, y, z, n, b, s) {
    const rd = ridged(x * 0.9 * s, y * 0.9 * s, z * 0.9 * s, 5, 121);
    const strata = 0.5 + 0.5 * Math.sin((y * 4 + fbm(x, y, z, 2, 122) * 4) * s);
    const fine = fbm(x * 8 * s, y * 8 * s, z * 8 * s, 3, 123);
    const crack = sstep(0.88, 0.95, ridged(x * 0.6 * s, y * 0.6 * s, z * 0.6 * s, 3, 124));
    const v = 0.5 + 0.3 * rd + 0.1 * strata + 0.1 * fine - 0.35 * crack;
    return { c: grey(clamp01(v)), h: 0.08 * rd + 0.015 * strata + 0.01 * fine - 0.05 * crack, r: clamp01(b.rough + 0.1 * fine), m: b.metal, e: b.emissive ? crack : 0 };
  },
  // Molten lava surface: glowing flows between cooled crust plates. Emissive everywhere.
  lava(x, y, z, n, b, s) {
    const wx = fbm(x * 0.5 * s, y * 0.5 * s, z * 0.5 * s, 3, 131) * 2;
    const w = worley((x + wx) * 0.9 * s, y * 0.9 * s, (z + wx) * 0.9 * s, 132);
    const crust = sstep(0.05, 0.3, w.f2 - w.f1);
    return { c: grey(mix(1.0, 0.25 + 0.15 * w.id, crust)), h: 0.06 * crust, r: clamp01(mix(0.4, 0.95, crust)), m: 0, e: clamp01(1 - 0.92 * crust) };
  },
  // Cast concrete: stains, formwork lines, pitting.
  concrete(x, y, z, n, b, s) {
    const stain = fbm(x * 0.8 * s, y * 0.25 * s, z * 0.8 * s, 4, 141);
    const line = 1 - sstep(0.0, 0.03, Math.abs(((y * 0.8 * s) % 1 + 1) % 1 - 0.5));
    const pit = sstep(0.78, 0.84, vnoise(x * 16 * s, y * 16 * s, z * 16 * s, 142));
    const v = 0.62 + 0.3 * stain - 0.25 * line - 0.2 * pit;
    return { c: grey(clamp01(v)), h: -0.02 * line - 0.015 * pit + 0.01 * stain, r: clamp01(b.rough + 0.1 * stain), m: b.metal, e: 0 };
  },
  // Skyscraper facade: mullion grid with randomly lit windows on vertical faces.
  building(x, y, z, n, b, s) {
    const vertical = Math.abs(n[1]) < 0.5;
    const u = Math.abs(n[0]) > Math.abs(n[2]) ? z : x;
    const cu = u * 1.6 * s, cv = y * 1.25 * s;
    const fu = cu - Math.floor(cu), fv = cv - Math.floor(cv);
    const win = vertical && fu > 0.14 && fu < 0.86 && fv > 0.2 && fv < 0.8 ? 1 : 0;
    const idr = hash3(Math.floor(cu), Math.floor(cv), Math.round(n[0] * 2 + n[2] * 5), 151);
    const lit = win && idr > 0.62 ? 0.5 + 0.5 * hash3(Math.floor(cu), Math.floor(cv), 7, 152) : 0;
    const dirt = fbm(x * 1.2, y * 0.3, z * 1.2, 3, 153);
    const v = win ? 0.28 + 0.1 * idr : 0.6 + 0.3 * dirt;
    return { c: grey(clamp01(v)), h: win ? -0.03 : 0.0, r: clamp01(win ? 0.12 : b.rough + 0.15 * dirt), m: win ? 0.6 : b.metal, e: b.emissive ? lit : 0 };
  },
  // Rusted structural steel (cranes, girders, containers).
  rust(x, y, z, n, b, s) {
    const rs = sstep(0.42, 0.62, fbm(x * 2.2 * s, y * 2.2 * s, z * 2.2 * s, 5, 161));
    const streak = fbm(x * 7 * s, y * 0.6 * s, z * 7 * s, 3, 162);
    const fine = vnoise(x * 30 * s, y * 30 * s, z * 30 * s, 163);
    const pv = 0.72 + 0.2 * streak;
    const rv = 0.55 + 0.3 * fine;
    return {
      c: [clamp01(mix(pv, rv * 1.15, rs)), clamp01(mix(pv, rv * 0.62, rs)), clamp01(mix(pv, rv * 0.38, rs))],
      h: 0.015 * rs * fine,
      r: clamp01(mix(b.rough, 0.92, rs)),
      m: clamp01(mix(b.metal, 0.15, rs)),
      e: 0,
    };
  },
  // Wet asphalt / tarmac with cracks and puddles.
  asphalt(x, y, z, n, b, s) {
    const grain = vnoise(x * 26 * s, y * 26 * s, z * 26 * s, 171);
    const crack = sstep(0.9, 0.96, ridged(x * 0.8 * s, y * 0.8 * s, z * 0.8 * s, 3, 172));
    const puddle = sstep(0.55, 0.65, fbm(x * 0.35 * s, y * 0.35 * s, z * 0.35 * s, 3, 173));
    const v = (0.55 + 0.25 * grain - 0.3 * crack) * mix(1, 0.6, puddle);
    return { c: grey(clamp01(v)), h: mix(0.012 * grain - 0.03 * crack, 0, puddle), r: clamp01(mix(b.rough, 0.06, puddle)), m: b.metal, e: b.emissive ? crack : 0 };
  },
  // Open water: layered wave height, glossy.
  water(x, y, z, n, b, s) {
    const wv = fbm(x * 0.7 * s, 0, z * 0.7 * s, 4, 181);
    const chop = fbm(x * 3 * s, 0, z * 3 * s, 3, 182);
    const foam = sstep(0.68, 0.8, wv);
    const v = 0.55 + 0.3 * wv + 0.4 * foam;
    return { c: grey(clamp01(v)), h: 0.08 * wv + 0.02 * chop, r: clamp01(b.rough + 0.5 * foam), m: b.metal, e: 0 };
  },

  // ---------- arena colour-script recipes (atmospheric backgrounds; added, existing recipes untouched) ----------
  // Distant tower facade: low-contrast mullion grid, only ~3% of windows lit, in small clusters.
  facade(x, y, z, n, b, s) {
    const vertical = Math.abs(n[1]) < 0.5;
    const u = Math.abs(n[0]) > Math.abs(n[2]) ? z : x;
    const cu = u * 1.6 * s, cv = y * 1.25 * s;
    const fu = cu - Math.floor(cu), fv = cv - Math.floor(cv);
    const win = vertical && fu > 0.16 && fu < 0.84 && fv > 0.25 && fv < 0.75 ? 1 : 0;
    const idr = hash3(Math.floor(cu), Math.floor(cv), Math.round(n[0] * 2 + n[2] * 5), 151);
    const cluster = sstep(0.55, 0.75, fbm(x * 0.11, y * 0.16, z * 0.11, 2, 154));
    const lit = win && idr < 0.02 + 0.18 * cluster ? 0.45 + 0.55 * hash3(Math.floor(cu), Math.floor(cv), 7, 152) : 0;
    const dirt = fbm(x * 1.2, y * 0.3, z * 1.2, 3, 153);
    const v = win ? 0.48 + 0.06 * idr : 0.56 + 0.16 * dirt;
    return { c: grey(clamp01(v)), h: win ? -0.02 : 0.0, r: clamp01(win ? 0.3 : b.rough + 0.15 * dirt), m: win ? 0.4 : b.metal, e: b.emissive ? lit : 0 };
  },
  // Cooled columnar basalt: dark polygonal crust plates, thin recessed cracks; magma glows only in the
  // cracks of scattered patches on upward faces (well under 12% of a ground plane).
  basalt(x, y, z, n, b, s) {
    const up = sstep(0.35, 0.75, n[1]);
    const wx = fbm(x * 0.25 * s, y * 0.25 * s, z * 0.25 * s, 2, 201) * 1.6;
    const w = worley((x + wx) * 0.42 * s, y * 0.42 * s, (z + wx) * 0.42 * s, 202);
    const edge = w.f2 - w.f1, id = w.id;
    const crack = 1 - sstep(0.012, 0.05, edge);
    const fine = fbm(x * 7 * s, y * 7 * s, z * 7 * s, 3, 203);
    const rd = ridged(x * 1.4 * s, y * 1.4 * s, z * 1.4 * s, 4, 204);
    const strata = 0.5 + 0.5 * Math.sin((y * 5 + fbm(x * 0.7, y * 0.7, z * 0.7, 2, 205) * 3) * s);
    const patch = sstep(0.5, 0.64, fbm(x * 0.09 * s, 0, z * 0.09 * s, 3, 206));
    const hot = (1 - sstep(0.006, 0.034, edge)) * patch * up;
    const v = (0.42 + 0.2 * id) * (0.75 + 0.35 * rd) * (0.9 + 0.2 * fine) * mix(0.8 + 0.2 * strata, 1, up) * (1 - 0.75 * crack);
    return { c: grey(clamp01(v)), h: 0.05 * rd + 0.012 * fine - 0.07 * crack + 0.02 * (1 - up) * strata, r: clamp01(b.rough + 0.08 * fine - 0.25 * hot), m: b.metal, e: b.emissive ? hot : 0 };
  },
  // Hangar bulkhead plating: large staggered rectangular plates (4 x 3 units), seams, rivet rows, grime streaks.
  bulkhead(x, y, z, n, b, s) {
    const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
    let u, v;
    if (ay >= ax && ay >= az) { u = x; v = z; } else if (ax >= az) { u = z; v = y; } else { u = x; v = y; }
    const pv = v * s / 3, row = Math.floor(pv);
    const pu = u * s / 4 + (row & 1 ? 0.5 : 0), col = Math.floor(pu);
    const fu = pu - col, fv = pv - row;
    const du = Math.min(fu, 1 - fu) * 4 / s, dv = Math.min(fv, 1 - fv) * 3 / s;
    const d = Math.min(du, dv);
    const seam = 1 - sstep(0.04, 0.1, d);
    const along = (du < dv ? v : u) * s / 0.5;
    const rr = (along - Math.floor(along) - 0.5) * 0.5 / s;
    const rivet = 1 - sstep(0.05, 0.09, Math.hypot(rr, d - 0.22));
    const id = hash3(col, row, Math.round(n[0] * 2 + n[2] * 5), 211);
    const streak = fbm(u * 4 * s, v * 0.3 * s, 3.7, 3, 212);
    const grime = fbm(x * 0.5 * s, y * 0.5 * s, z * 0.5 * s, 3, 213);
    const val = (0.6 + 0.22 * id) * (0.7 + 0.3 * streak + 0.2 * grime) * (1 - 0.7 * seam) + 0.1 * rivet;
    return { c: grey(clamp01(val)), h: -0.04 * seam + 0.015 * rivet, r: clamp01(b.rough + 0.2 * (grime - 0.5) + 0.2 * seam), m: clamp01(b.metal * (1 - 0.5 * seam)), e: 0 };
  },
  // Wet hangar / dock concrete: 6-unit slabs with expansion joints, stains, drag scuffs and glossy puddles.
  deck(x, y, z, n, b, s) {
    const g = 6 / s;
    const fx = x / g - Math.floor(x / g), fz = z / g - Math.floor(z / g);
    const d = Math.min(fx, 1 - fx, fz, 1 - fz) * g;
    const joint = 1 - sstep(0.03, 0.09, d);
    const stain = fbm(x * 0.5 * s, y * 0.5 * s, z * 0.5 * s, 4, 221);
    const grain = vnoise(x * 22 * s, y * 22 * s, z * 22 * s, 222);
    const puddle = sstep(0.52, 0.62, fbm(x * 0.22 * s, 0, z * 0.22 * s, 3, 223)) * (1 - joint);
    const scuff = sstep(0.8, 0.92, fbm(x * 1.1 * s, 0, z * 9 * s, 2, 224));
    const v = (0.55 + 0.28 * stain + 0.1 * grain - 0.4 * joint - 0.12 * scuff) * mix(1, 0.55, puddle);
    return { c: grey(clamp01(v)), h: mix(0.01 * grain - 0.03 * joint, 0, puddle), r: clamp01(mix(b.rough + 0.15 * (stain - 0.5), 0.12, puddle)), m: b.metal, e: 0 };
  },
  // Hazard paint: diagonal stripes of the material colour and black, worn.
  hazard(x, y, z, n, b, s) {
    const t = Math.abs(n[1]) > 0.5 ? x + z : (Math.abs(n[0]) > Math.abs(n[2]) ? z : x) + y;
    const f = t * s / 0.9 - Math.floor(t * s / 0.9);
    const wear = sstep(0.55, 0.78, fbm(x * 3 * s, y * 3 * s, z * 3 * s, 3, 231));
    const v = mix(f < 0.5 ? 0.92 : 0.06, 0.28, wear * 0.6);
    return { c: grey(v), h: -0.004 * wear, r: clamp01(b.rough + 0.2 * wear), m: b.metal, e: 0 };
  },
  // Flat safety paint (catwalk rails, floor lines): lightly chipped; uniform faint self-glow when emissive= is set
  // so human-scale rails stay readable in a dark bay.
  safety(x, y, z, n, b, s) {
    const wear = fbm(x * 4 * s, y * 4 * s, z * 4 * s, 3, 241);
    const chip = sstep(0.7, 0.76, wear);
    return { c: grey(mix(0.92, 0.35, chip)), h: -0.004 * chip, r: clamp01(b.rough + 0.1 * wear), m: clamp01(mix(b.metal, 0.8, chip)), e: b.emissive ? 1 - 0.6 * chip : 0 };
  },
  // Floodlight face: grid of LED cells (give the material an emissive= colour).
  lamp(x, y, z, n, b, s) {
    const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
    let u, v;
    if (ay >= ax && ay >= az) { u = x; v = z; } else if (ax >= az) { u = z; v = y; } else { u = x; v = y; }
    const fu = u * 5 * s - Math.floor(u * 5 * s), fv = v * 5 * s - Math.floor(v * 5 * s);
    const cell = 1 - sstep(0.3, 0.44, Math.max(Math.abs(fu - 0.5), Math.abs(fv - 0.5)));
    return { c: grey(0.25 + 0.7 * cell), h: 0.01 * cell, r: clamp01(b.rough), m: b.metal, e: b.emissive ? clamp01(0.1 + 0.9 * cell) : 0 };
  },
};

export const RECIPE_NAMES = Object.keys(R);

/**
 * Parse a Sculta material name of the form `<role>__<recipe>[__s<scale>]`.
 * role: primary | secondary | glow | fixed  (drives lobby palette tinting at runtime)
 */
export function parseMaterialName(name) {
  const parts = String(name || '').split('__');
  if (parts.length < 2) return null;
  const [role, recipe, ...rest] = parts;
  if (!['primary', 'secondary', 'glow', 'fixed'].includes(role)) return null;
  if (!R[recipe]) return null;
  let scale = 1;
  for (const r of rest) if (/^s[0-9.]+$/.test(r)) scale = parseFloat(r.slice(1));
  return { role, recipe, scale, fn: R[recipe] };
}
