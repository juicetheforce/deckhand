// Draws the built-in background textures, assets/textures/ (src/textures.ts): small
// images that repeat without a seam. Each is worked out from a description of the
// material and is periodic by construction; nothing is photographed, and there is
// no grain standing in for a surface. The same numbers give the same image, which
// smoke-textures.mjs holds the committed files to.
//
// Usage: node scripts/make-textures.mjs [folder]   (assets/textures unless given)

import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

/** A repeatable sequence of numbers 0–1 (mulberry32): the same tile every run. */
function sequence(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v) => Math.max(0, Math.min(255, v));

/**
 * Carbon fibre, a 2/2 twill: every tow passes over two and under two, each row
 * one further along, which is what makes the diagonal. A tow is a bundle of
 * fibres, so it shines across its length: lit from above and one side, the tows
 * running one way catch the light where the others do not, brightest where the
 * tow is level and dying away where it dives under its neighbour.
 */
export function twill({ tow, repeats, dark, light, warpGain, weftGain, fibres, fibreDepth, gap, power, tilt, bend, roundness, seed }) {
  const size = tow * 4 * repeats;
  const SS = 8;
  const n = size / tow; // tows across the tile
  const rnd = sequence(seed);
  // Each tow has its own fibres, the same all along it: a little lighter or darker, as bundles lie.
  const strand = Array.from({ length: 2 }, () => Array.from({ length: n }, () => Array.from({ length: fibres }, () => (rnd() * 2 - 1))));
  const out = Buffer.alloc(size * size * 3);
  const lum = (x, y) => {
    const i = Math.floor(x / tow), j = Math.floor(y / tow);
    const k = (((i + j) % 4) + 4) % 4;
    const warp = k < 2; // the tow running up and down is on top here
    // Along the float, -1 to 1 over its two crossings; across the tow, -1 to 1.
    let along, across, which;
    if (warp) {
      const first = k === 0; // the first crossing of the float, going down (j grows with k)
      along = ((y / tow - j) + (first ? 0 : 1)) - 1;
      across = (x / tow - i) * 2 - 1;
      which = ((i % n) + n) % n;
    } else {
      const first = k === 2;
      along = ((x / tow - i) + (first ? 0 : 1)) - 1;
      across = (y / tow - j) * 2 - 1;
      which = ((j % n) + n) % n;
    }
    // The tow's slope: level in the middle, diving at both ends, so the light runs off it there.
    const slope = Math.sin(along * Math.PI / 2) * bend;
    const shine = Math.pow(Math.max(0, Math.cos(slope - tilt)), power);
    const round = 1 - roundness * across * across; // rounded across its width
    const f = strand[warp ? 0 : 1][which][Math.min(fibres - 1, Math.floor(((across + 1) / 2) * fibres))];
    // The dark line where a tow meets its neighbour, and the shadow where it goes under.
    const side = Math.min(1, (1 - Math.abs(across)) / gap);
    const end = Math.min(1, (1 - Math.abs(along)) / (gap * 0.5));
    const gain = warp ? warpGain : weftGain;
    return gain * shine * round * (1 + fibreDepth * f) * (0.25 + 0.75 * side) * (0.4 + 0.6 * end);
  };
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let s = 0;
      for (let b = 0; b < SS; b++) for (let a = 0; a < SS; a++) s += lum(x + (a + 0.5) / SS, y + (b + 0.5) / SS);
      s /= SS * SS;
      for (let c = 0; c < 3; c++) out[(y * size + x) * 3 + c] = clamp(Math.round(dark[c] + (light[c] - dark[c]) * s));
    }
  return { width: size, height: size, data: out };
}

/** The average of the box reaching rx either side and ry up and down, round the tile's edges. */
function blurred(v, width, height, rx, ry) {
  const pass = (from, n, lines, at, r) => {
    const to = new Float64Array(from.length);
    for (let l = 0; l < lines; l++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += from[at(l, (k + n) % n)];
      for (let i = 0; i < n; i++) {
        to[at(l, i)] = sum / (2 * r + 1);
        sum += from[at(l, (i + r + 1) % n)] - from[at(l, (i - r + n) % n)];
      }
    }
    return to;
  };
  const across = pass(v, width, height, (y, x) => y * width + x, rx);
  return pass(across, height, width, (x, y) => y * width + x, ry);
}

/**
 * Brushed metal: thousands of fine scratches, all one way, each drawn as its own
 * line — long, hair thin, fading at both ends — a lit edge or a shadowed one. They
 * run off one side of the tile and on at the other.
 */
export function brushed({ width, height, base, layers, seed, patch = [48, 5] }) {
  const rnd = sequence(seed);
  const v = new Float64Array(width * height);
  for (const { count, length, thick, depth } of layers) {
    for (let n = 0; n < count; n++) {
      // Spread evenly down the tile, or chance leaves bands.
      const y0 = ((n + rnd()) / count) * height;
      const x0 = rnd() * width;
      const len = length[0] + (length[1] - length[0]) * rnd();
      const t = thick[0] + (thick[1] - thick[0]) * rnd();
      const d = depth * (n % 2 ? -1 : 1) * (0.35 + 0.65 * rnd());
      const top = y0 - t / 2, bottom = y0 + t / 2;
      for (let y = Math.floor(top); y < bottom; y++) {
        const cover = Math.min(y + 1, bottom) - Math.max(y, top);
        if (cover <= 0) continue;
        const row = (((y % height) + height) % height) * width;
        for (let x = 0; x < len; x++) {
          const e = Math.min(x, len - x) / (len * 0.35);
          const fade = e >= 1 ? 1 : e * e * (3 - 2 * e);
          v[row + Math.floor(x0 + x) % width] += d * cover * fade;
        }
      }
    }
  }
  // What is broader than a few scratches is taken out: a light or dark patch would
  // be seen coming round again on a large deck, where single scratches are not.
  const slow = blurred(v, width, height, patch[0], patch[1]);
  const fine = v.map((value, n) => value - slow[n]);
  // And no scratch stands far out from the others, for the same reason: the deepest
  // are held near twice the usual depth, however many happen to cross there.
  const most = 2 * Math.sqrt(fine.reduce((sum, d) => sum + d * d, 0) / fine.length);
  const out = Buffer.alloc(width * height * 3);
  for (let n = 0; n < fine.length; n++) for (let c = 0; c < 3; c++) out[n * 3 + c] = clamp(Math.round(base[c] + most * Math.tanh(fine[n] / most)));
  return { width, height, data: out };
}

/** The three, by the name each has in assets/textures/. */
export const TEXTURES = {
  'carbon-fibre': () => twill({ tow: 8, repeats: 3, dark: [9, 9, 10], light: [82, 84, 89], warpGain: 1, weftGain: 0.38, fibres: 5, fibreDepth: 0.14, gap: 0.2, power: 2.5, tilt: 0.25, bend: 0.85, roundness: 0.35, seed: 12 }),
  'brushed-aluminium': () =>
    brushed({
      width: 512,
      height: 256,
      base: [172, 175, 180],
      seed: 22,
      layers: [
        { count: 1800, length: [220, 500], thick: [0.6, 1.2], depth: 13 },
        { count: 260, length: [260, 500], thick: [0.5, 0.9], depth: 22 },
      ],
    }),
  'brushed-dark': () =>
    brushed({
      width: 512,
      height: 256,
      base: [38, 40, 44],
      seed: 32,
      layers: [
        { count: 1800, length: [220, 500], thick: [0.6, 1.2], depth: 7 },
        { count: 260, length: [260, 500], thick: [0.5, 0.9], depth: 14 },
      ],
    }),
};

export const toPng = (tile) => sharp(tile.data, { raw: { width: tile.width, height: tile.height, channels: 3 } }).png({ compressionLevel: 9 }).toBuffer();

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const folder = process.argv[2] ?? path.join(import.meta.dirname, '..', 'assets', 'textures');
  await fs.mkdir(folder, { recursive: true });
  for (const [name, draw] of Object.entries(TEXTURES)) {
    const png = await toPng(draw());
    await fs.writeFile(path.join(folder, `${name}.png`), png);
    console.log(`${name}.png  ${png.length} bytes`);
  }
}
