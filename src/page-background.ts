import { promises as fs } from 'node:fs';
import sharp from 'sharp';
import { BUILTIN_PREFIX, builtinTexturePath } from './builtin-icons.js';
import { expandPath } from './config.js';
import { isInStateDir } from './icon-file.js';
import { IMAGE_FORMATS, MAX_IMAGE_BYTES, refusalText, sideRefusal, type ImageRefusal } from './image-limits.js';
import type { PageBackgroundDef } from './types.js';
import { backgroundOf, pictureOf } from './background-def.js';

export { backgroundOf, isPlainBlack, pictureOf } from './background-def.js';

/**
 * A virtual deck page's background (types.ts PageBackgroundDef), made into
 * what the display helper takes (panel/panel.c's 'G'): a colour with the
 * layer's opacity, and — with a texture or an image — a picture of the whole
 * layer at the screen's size, that fitted or repeated over the colour and the
 * opacity applied.
 *
 * Drawn once per page change, a background edit or the
 * screen coming back — never on a clock — and kept by the driver until one of
 * those.
 */

export interface Ground {
  color: [number, number, number];
  /** The layer's opacity, 0–255. */
  alpha: number;
  picture?: { width: number; height: number; rgba: Buffer };
  /** The texture or image was refused: why, said once in the log. The colour is still drawn. */
  refused?: string;
}

function rgbOf(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

const alphaOf = (opacity: number) => Math.round((Math.max(0, Math.min(100, opacity)) * 255) / 100);

/** The image's file checked against the limits, before sharp reads it: the refusal, or its bytes. */
async function readImage(filePath: string): Promise<{ data: Buffer } | { refusal: ImageRefusal }> {
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return { refusal: { kind: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable' } };
  }
  // Not a regular file (a device or FIFO never finishes reading), or in the
  // state directory (credentials.json): the same rule as every icon (icon-file.ts).
  if (!stat.isFile() || (await isInStateDir(filePath))) return { refusal: { kind: 'unreadable' } };
  if (stat.size > MAX_IMAGE_BYTES) return { refusal: { kind: 'too-big', bytes: stat.size } };
  try {
    const data = await fs.readFile(filePath);
    if (data.length > MAX_IMAGE_BYTES) return { refusal: { kind: 'too-big', bytes: data.length } };
    return { data };
  } catch {
    return { refusal: { kind: 'unreadable' } };
  }
}

/** A background's colour and opacity alone, at once: all there is to one with no picture. */
export function colorGround(bg: PageBackgroundDef | undefined): Ground {
  const b = backgroundOf(bg);
  return { color: rgbOf(b.color), alpha: alphaOf(b.opacity) };
}

/**
 * A small image repeated over width × height from the top left corner, pixel for
 * pixel: never scaled, so a texture looks the same on a small deck and a large one.
 */
/** The tile over the whole of it, `scale` times as large: repeated first and then scaled, so that no edge of one shows. */
async function repeated(tile: Buffer, tileWidth: number, tileHeight: number, width: number, height: number, scale: number): Promise<Buffer> {
  const [w, h] = [Math.max(1, Math.round(width / scale)), Math.max(1, Math.round(height / scale))];
  const data = tiled(tile, tileWidth, tileHeight, w, h);
  return w === width && h === height ? data : sharp(data, { raw: { width: w, height: h, channels: 4 } }).resize(width, height, { fit: 'fill' }).raw().toBuffer();
}

function tiled(tile: Buffer, tileWidth: number, tileHeight: number, width: number, height: number): Buffer {
  const out = Buffer.allocUnsafe(width * height * 4);
  const stride = width * 4;
  const row = tileWidth * 4;
  for (let y = 0; y < Math.min(tileHeight, height); y++) {
    // The tile's row once, then what is there doubled until it is full: a copy for each repeat
    // of a tile a pixel wide held the daemon for most of a second (Codex, PR #20).
    const start = y * stride;
    let filled = tile.copy(out, start, y * row, y * row + Math.min(row, stride));
    while (filled < stride) {
      out.copyWithin(start + filled, start, start + Math.min(filled, stride - filled));
      filled *= 2;
    }
  }
  for (let y = tileHeight; y < height; y++) out.copyWithin(y * stride, (y - tileHeight) * stride, (y - tileHeight + 1) * stride);
  return out;
}

/** Draw a page's background for a screen of width × height pixels. `tileScale`: how many of them one pixel of a repeated image is. */
export async function renderGround(bg: PageBackgroundDef | undefined, width: number, height: number, tileScale = 1): Promise<Ground> {
  const b = backgroundOf(bg);
  const { color, alpha } = colorGround(bg);
  const chosen = pictureOf(b);
  if (chosen === null || width <= 0 || height <= 0) return { color, alpha };
  const builtin = chosen.source.startsWith(BUILTIN_PREFIX);
  const filePath = builtin ? builtinTexturePath(chosen.source) : expandPath(chosen.source);
  // A built-in texture this version does not have: from a newer one's config.
  if (filePath === null) return { color, alpha, refused: refusalText(chosen.source, { kind: 'missing' }) };
  const read = await readImage(filePath);
  if ('refusal' in read) return { color, alpha, refused: refusalText(filePath, read.refusal) };
  try {
    // Only the first frame of an animated image; sharp's own pixel limit stands as well.
    const image = sharp(read.data, { animated: false });
    const meta = await image.metadata();
    if (!meta.format || !IMAGE_FORMATS.includes(meta.format)) return { color, alpha, refused: refusalText(filePath, { kind: 'not-an-image' }) };
    const side = sideRefusal(meta.width ?? 0, meta.height ?? 0);
    if (side) return { color, alpha, refused: refusalText(filePath, side) };
    const background = { r: color[0], g: color[1], b: color[2], alpha: 1 };
    const drawn = await (chosen.tiled ? image : image.resize(width, height, { fit: b.fit === 'fit' ? 'contain' : 'cover', position: 'centre', background }))
      // Where the image itself is transparent, the colour shows.
      .flatten({ background })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const data = chosen.tiled ? await repeated(drawn.data, drawn.info.width, drawn.info.height, width, height, tileScale) : drawn.data;
    // One opacity over the whole layer, colour and picture alike.
    for (let i = 3; i < data.length; i += 4) data[i] = alpha;
    return { color, alpha, picture: { width, height, rgba: data } };
  } catch {
    return { color, alpha, refused: refusalText(filePath, { kind: 'not-an-image' }) };
  }
}
