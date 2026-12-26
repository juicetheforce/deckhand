/**
 * Offline test for background textures (src/textures.ts, src/page-background.ts):
 *
 * - the built-in files are what scripts/make-textures.mjs draws, small, and
 *   meet themselves with no seam: the step across each edge is no larger than
 *   steps inside the tile; and no one scratch of a brushed one stands out, or it
 *   would be seen coming round again across a large deck;
 * - a texture, and an image as Tile, is repeated from the top left at its own
 *   pixels, whatever the deck's size, and inside a placed deck's frame at a
 *   screen's scaling; partly clear, greyscale and SVG ones too;
 * - one opacity over it; missing, refused or unknown: the colour, and why;
 * - what the config takes.
 *
 *   npm run build:ts && node scripts/smoke-textures.mjs
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { REPO, check, failureCount } from './test/control-harness.mjs';
import { TEXTURES } from './make-textures.mjs';

const sharp = createRequire(import.meta.url)('sharp');
const load = (file) => import(path.join(REPO, 'dist', file));
const { renderGround } = await load('page-background.js');
const { renderFramed } = await load('deck-frame.js');
const { frameOf, deckBox, pixels } = await load('deck-place.js');
const { BUILTIN_TEXTURES, builtinTexture, pagesWithTexture, textureRef } = await load('textures.js');
const { builtinTexturePath } = await load('builtin-icons.js');
const { BUILTIN_ICONS } = await load('default-icons.js');
const { validateConfig } = await load('config.js');

const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-textures-'));
const rawOf = async (file) => {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
};
const at = (picture, x, y) => [...picture.rgba.subarray((y * picture.width + x) * 4, (y * picture.width + x) * 4 + 4)];

console.log('the built-in textures');
check('three, none with a built-in icon\'s name', BUILTIN_TEXTURES.length === 3 && BUILTIN_TEXTURES.every((t) => !BUILTIN_ICONS.includes(t.name)));
check('a name this version has, and one it does not', builtinTexture('builtin:carbon-fibre')?.label === 'Carbon fibre' && builtinTexture('builtin:leather') === null && builtinTexture('/x/carbon-fibre') === null);
for (const { name, label } of BUILTIN_TEXTURES) {
  const file = builtinTexturePath(textureRef(name));
  const tile = await rawOf(file);
  const drawn = TEXTURES[name]();
  check(`${label}: the file is what make-textures.mjs draws`, tile.width === drawn.width && tile.height === drawn.height && tile.data.equals(drawn.data), [tile.width, tile.height]);
  check('…under 64 KB', (await fs.stat(file)).size < 64 * 1024, (await fs.stat(file)).size);
  // The average step between one column, or row, and the next, round the edge too.
  const { data, width, height } = tile;
  const value = (x, y) => data[((y % height) * width + (x % width)) * 3 + 1];
  const steps = (n, across, step) => Array.from({ length: n }, (_, i) => Array.from({ length: across }, (_, k) => step(i, k)).reduce((a, b) => a + b, 0) / across);
  const columns = steps(width, height, (x, y) => Math.abs(value(x + 1, y) - value(x, y)));
  const rows = steps(height, width, (y, x) => Math.abs(value(x, y + 1) - value(x, y)));
  const seam = (all) => all.at(-1) <= Math.max(...all.slice(0, -1)) * 1.02;
  check('…no seam where it meets itself, side to side or top to bottom', seam(columns) && seam(rows), [columns.at(-1), Math.max(...columns.slice(0, -1)), rows.at(-1), Math.max(...rows.slice(0, -1))].map((v) => v.toFixed(2)));
}
for (const name of ['brushed-aluminium', 'brushed-dark']) {
  const { data, width, height } = await rawOf(builtinTexturePath(textureRef(name)));
  let mean = 0;
  for (let i = 1; i < data.length; i += 3) mean += data[i] / (data.length / 3);
  // Each stretch of 60 pixels along a row: how far it is from the tile's own shade.
  const far = [];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x += 12) {
      let sum = 0;
      for (let k = 0; k < 60; k++) sum += data[(y * width + ((x + k) % width)) * 3 + 1] - mean;
      far.push(Math.abs(sum / 60));
    }
  const usual = Math.sqrt(far.reduce((a, d) => a + d * d, 0) / far.length);
  const most = far.reduce((a, d) => Math.max(a, d), 0);
  check(`${name}: its strongest scratch is under 2.7 times the usual`, most < 2.7 * usual, [most.toFixed(1), usual.toFixed(1)]);
}

console.log('repeated at its own pixels');
{
  const tile = await rawOf(builtinTexturePath('builtin:carbon-fibre'));
  const same = (picture, left = 0, top = 0, right = picture.width, bottom = picture.height) => {
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) {
        const t = (((y - top) % tile.height) * tile.width + ((x - left) % tile.width)) * 3;
        const p = (y * picture.width + x) * 4;
        if (tile.data[t] !== picture.rgba[p] || tile.data[t + 1] !== picture.rgba[p + 1] || tile.data[t + 2] !== picture.rgba[p + 2] || picture.rgba[p + 3] !== 255) return `${x},${y}`;
      }
    return true;
  };
  for (const [w, h] of [[1920, 720], [251, 97], [40, 30]]) {
    const { picture } = await renderGround({ texture: 'builtin:carbon-fibre' }, w, h);
    check(`${w} × ${h}: every pixel the tile's own, from the top left`, picture.width === w && picture.height === h && same(picture) === true, same(picture));
  }
  // Drawn at other pixels than it is seen at (GNOME): the tile as much larger or smaller, from the top left, and no seam.
  const stripes = path.join(TMP, 'stripes.png');
  await sharp(Buffer.from(Array.from({ length: 16 * 2 }, (_, i) => (i % 16 < 8 ? [200, 40, 30] : [30, 60, 190])).flat()), { raw: { width: 16, height: 2, channels: 3 } }).png().toFile(stripes);
  /** How often a row of it goes from one stripe to the other. */
  const turns = ({ rgba, width }, y, from = 0, to = width) => {
    let n = 0;
    for (let x = from + 1; x < to; x++) if ((rgba[(y * width + x) * 4] > 115) !== (rgba[(y * width + x - 1) * 4] > 115)) n++;
    return n;
  };
  for (const [scale, wanted] of [[1, 239], [0.75, 319], [0.5, 479], [1.5, 159]]) {
    const { picture } = await renderGround({ image: stripes, fit: 'tile' }, 1920, 60, scale);
    check(`a tile drawn at ${scale} of its size: ${wanted + 1} stripes across 1920 pixels`, picture.width === 1920 && picture.height === 60 && turns(picture, 30) === wanted && picture.rgba[0] > 115, [turns(picture, 30), picture.rgba[0]]);
  }
  // A placed deck on a screen at 125%: the tile's pixels are the screen's, not the deck's units.
  const place = { screen: 'X', corner: 'top-left', offset: { x: 0, y: 0 }, size: { width: 300, height: 120 } };
  const frame = frameOf({ border: null, radius: 0, padding: 12, shadow: false });
  const box = deckBox(place, frame);
  for (const scale of [1, 1.25]) {
    const size = { width: pixels(box.room.left + box.width + box.room.right, scale), height: pixels(box.room.top + box.height + box.room.bottom, scale), scale };
    const { picture } = await renderFramed({ texture: 'builtin:carbon-fibre' }, place, frame, size);
    const [x, y] = [pixels(box.room.left, scale), pixels(box.room.top, scale)];
    check(`a placed deck at ${scale * 100}%: not scaled with it`, same(picture, x, y, x + pixels(box.width, scale), y + pixels(box.height, scale)) === true, same(picture, x, y, x + pixels(box.width, scale), y + pixels(box.height, scale)));
  }
  // Drawn at 200% for a screen at 133%, which GNOME makes that size: there the tile's pixels are the screen's again.
  const size = { width: (box.room.left + box.width + box.room.right) * 2, height: (box.room.top + box.height + box.room.bottom) * 2, scale: 2, screenScale: 4 / 3 };
  const { picture } = await renderFramed({ image: stripes, fit: 'tile' }, place, frame, size);
  const across = turns(picture, (box.room.top + 60) * 2, box.room.left * 2, (box.room.left + box.width) * 2);
  check('one drawn at 200% for a screen at 133%: a tile half as large again', across === (box.width * 2) / 12 - 1, [across, box.width]);
}

console.log("the person's own, and an image as Tile");
{
  // 3 × 2: red, green, clear / blue, white, half-clear black.
  const px = Buffer.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 0, 128]);
  const own = path.join(TMP, 'weave.png');
  await sharp(px, { raw: { width: 3, height: 2, channels: 4 } }).png().toFile(own);
  for (const [what, bg] of [['a texture', { texture: own }], ['an image as Tile', { image: own, fit: 'tile' }]]) {
    const { picture } = await renderGround({ ...bg, color: '#204060', opacity: 50 }, 8, 5);
    check(`${what}: repeated, the colour where it is clear, one opacity over both`,
      at(picture, 3, 2).join() === '255,0,0,128' && at(picture, 7, 4).join() === '0,255,0,128' && at(picture, 2, 0).join() === '32,64,96,128' && at(picture, 3, 1).join() === '0,0,255,128' && Math.abs(at(picture, 5, 3)[2] - 48) <= 1,
      [at(picture, 3, 2), at(picture, 7, 4), at(picture, 2, 0), at(picture, 3, 1), at(picture, 5, 3)]);
  }
  const grey = path.join(TMP, 'grey.png');
  await sharp(Buffer.from([10, 200]), { raw: { width: 2, height: 1, channels: 1 } }).toColourspace('b-w').png().toFile(grey);
  for (const fit of ['tile', 'fill']) {
    const { picture } = await renderGround({ image: grey, fit }, 4, 2);
    check(`a greyscale one, ${fit}: four channels, whatever the file has`, picture.rgba.length === 4 * 2 * 4 && new Set(at(picture, 0, 1).slice(0, 3)).size === 1 && at(picture, 0, 1)[0] < 30 && at(picture, 0, 1)[3] === 255, [picture.rgba.length, at(picture, 0, 1)]);
  }
  const deep = path.join(TMP, 'deep.png');
  await sharp(new Uint16Array([0x2020, 0xc0c0]), { raw: { width: 2, height: 1, channels: 1 } }).toColourspace('grey16').png().toFile(deep);
  const sixteen = (await renderGround({ texture: deep }, 4, 2)).picture;
  check('…and 16 bits a channel: eight', (await sharp(deep).metadata()).depth === 'ushort' && sixteen.rgba.length === 4 * 2 * 4 && at(sixteen, 0, 0).join() === '32,32,32,255' && at(sixteen, 3, 1).join() === '192,192,192,255', [(await sharp(deep).metadata()).depth, sixteen.rgba.length, at(sixteen, 0, 0), at(sixteen, 3, 1)]);
  const svg = path.join(TMP, 'dots.svg');
  await fs.writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="5" height="10" fill="#ff0000"/><rect x="5" width="5" height="10" fill="#0000ff"/></svg>');
  const { picture } = await renderGround({ texture: svg }, 25, 12);
  check('an SVG: at its own size', at(picture, 21, 11).join() === '255,0,0,255' && at(picture, 17, 3).join() === '0,0,255,255');
  // A tile a pixel wide and as tall as one may be, on a 4K screen: drawn on the daemon's own thread, between key presses.
  const thin = path.join(TMP, 'thin.png');
  await sharp({ create: { width: 1, height: 4096, channels: 3, background: '#345678' } }).png().toFile(thin);
  const times = [];
  for (let i = 0; i < 3; i++) {
    const from = performance.now();
    const ground = await renderGround({ texture: thin }, 3840, 2160);
    times.push(performance.now() - from);
    if (i === 0) check('one a pixel wide: every pixel filled', at(ground.picture, 3839, 2159).join() === '52,86,120,255' && at(ground.picture, 1237, 900).join() === '52,86,120,255');
  }
  check('…and quickly', Math.min(...times) < 100, times.map((t) => Math.round(t)));
  const large = path.join(TMP, 'large.png');
  await sharp({ create: { width: 900, height: 700, channels: 3, background: '#336699' } }).png().toFile(large);
  check('larger than the deck: its top left corner', at((await renderGround({ texture: large }, 60, 20)).picture, 59, 19).join() === '51,102,153,255');
}

console.log('when it cannot be shown');
{
  const refused = async (texture) => {
    const g = await renderGround({ texture, color: '#123456', opacity: 80 }, 30, 20);
    return { color: g.color.join(), alpha: g.alpha, picture: g.picture !== undefined, why: g.refused };
  };
  const expected = (why) => JSON.stringify({ color: '18,52,86', alpha: 204, picture: false, why });
  const gone = await refused(path.join(TMP, 'gone.png'));
  check('the file gone: the colour alone, and why', JSON.stringify(gone) === expected("gone.png isn't there any more."), gone);
  const unknown = await refused('builtin:leather');
  check('a built-in this version does not have: the same', JSON.stringify(unknown) === expected("builtin:leather isn't there any more."), unknown);
  const climbing = await refused('builtin:../icons/missing');
  check('a built-in name that climbs out of the folder: the same, nothing read', climbing.picture === false && climbing.why !== undefined, climbing);
  const wide = path.join(TMP, 'wide.png');
  await sharp({ create: { width: 5000, height: 10, channels: 3, background: '#808080' } }).png().toFile(wide);
  const large = await refused(wide);
  check("the image limits are a texture's too", JSON.stringify(large) === expected('wide.png is too large: 5000 × 10 px. The limit is 4096 px on the longer side.'), large);
}

console.log('the config');
{
  const config = (background, textures) => ({ ...(textures !== undefined ? { textures } : {}), profiles: { p: { layouts: { X: { pages: { main: { buttons: {}, background } } } } } } });
  const refuses = (...args) => {
    try {
      validateConfig(config(...args));
      return false;
    } catch {
      return true;
    }
  };
  check('a texture by name or path, Tile, and the list', !refuses({ texture: 'builtin:brushed-dark' }, ['~/a.png', '/b.jpg']) && !refuses({ texture: '~/a.png', opacity: 40 }) && !refuses({ image: '~/a.png', fit: 'tile' }) && !refuses({}, []));
  check('…refused: a texture and an image at once, an empty or other texture, a list that is not one of paths',
    refuses({ texture: 'builtin:brushed-dark', image: '~/a.png' }) && refuses({ texture: '' }) && refuses({ texture: 3 }) && refuses({}, 'x') && refuses({}, ['']) && refuses({}, [3]));
  const many = { profiles: { a: { layouts: { X: { pages: { 1: { buttons: {}, background: { texture: '~/w.png' } }, 2: { buttons: {} } } } } }, b: { layouts: { X: { pages: { 1: { buttons: {}, background: { texture: '~/w.png' } } } }, Y: { pages: { 1: { buttons: {}, background: { texture: '~/v.png' } } } } } } } };
  check('pages with a texture are counted in every profile', pagesWithTexture(many, '~/w.png') === 2 && pagesWithTexture(many, '~/v.png') === 1 && pagesWithTexture(many, '~/u.png') === 0);
}

await fs.rm(TMP, { recursive: true, force: true });
console.log(failureCount() === 0 ? '\nall checks passed' : `\n${failureCount()} check(s) failed`);
process.exit(failureCount() === 0 ? 0 : 1);
