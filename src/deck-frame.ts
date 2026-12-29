import sharp from 'sharp';
import type { OverlayOptions } from 'sharp';
import { LOGO_SMALL } from './logo.js';
import { deckBox, pixels, SHADOW, type Frame, type Picture } from './deck-place.js';
import type { DeckGeometry } from './geometry.js';
import { escapeXml, fitLine, measureLine, nameStyle } from './label-fit.js';
import { nameLetters, nameLook, STRIP, TONES, type NameLook } from './name-strip.js';
import { renderGround, type Ground } from './page-background.js';
import { cornerRadius, shapePath } from './shapes.js';
import type { PageBackgroundDef, PlaceDef } from './types.js';

/**
 * A placed deck's frame, drawn (deck-place.ts has its sizes): shadow, the
 * page's background inside the rounded outline, border, and its name when that
 * is shown, as one picture the display helper puts under the controls. Drawn here, so it looks the same on
 * every desktop and the helper stays a placer of images.
 */

const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };

/** The deck's outside in the picture: whole pixels, and its outline as a path at its own place. */
function outside(place: PlaceDef, frame: Frame, picture: Picture) {
  const box = deckBox(place, frame);
  const x = pixels(box.room.left, picture.scale);
  const y = pixels(box.room.top, picture.scale);
  const w = Math.max(1, pixels(box.width, picture.scale));
  const h = Math.max(1, pixels(box.height, picture.scale));
  const radius = cornerRadius({ w, h, radius: frame.radius * picture.scale });
  return { x, y, w, h, radius, path: shapePath({ w, h, radius }) };
}

const svgOf = (picture: Picture, body: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${picture.width}" height="${picture.height}">${body}</svg>`);

/** The border: a ring between the outline and the outline drawn in by its width, whole pixels wide so its edge is sharp. */
function borderSvg(frame: Frame, at: ReturnType<typeof outside>, picture: Picture, paint: string): string {
  if (!frame.border) return '';
  const width = Math.max(1, Math.round(frame.border.width * picture.scale));
  const w = at.w - 2 * width;
  const h = at.h - 2 * width;
  if (w <= 0 || h <= 0) return `<path transform="translate(${at.x} ${at.y})" d="${at.path}" ${paint}/>`;
  const inner = shapePath({ w, h, radius: Math.max(0, at.radius - width) });
  // The inner outline as a hole: evenodd, each drawn from its own corner.
  return `<g transform="translate(${at.x} ${at.y})"><path fill-rule="evenodd" ${paint} d="${at.path}${shift(inner, width)}"/></g>`;
}

/** A path made by shapePath moved by `by` both ways: its commands are all absolute. */
function shift(path: string, by: number): string {
  return path.replace(/([MHVA])([^MHVAZ]*)/g, (_all, command: string, rest: string) => {
    const n = rest.trim().split(/[ ,]+/).map(Number);
    if (command === 'A') return `A${n[0]} ${n[1]} ${n[2]} ${n[3]} ${n[4]} ${n[5] + by} ${n[6] + by}`;
    return `${command}${n.map((v) => v + by).join(' ')}`;
  });
}

/** What a deck is called, for its strip, and the label font it is drawn in. */
export interface Title {
  text: string;
  font?: string;
}

/**
 * A deck's name in its strip, with the logo beside it if chosen: cut with an
 * ellipsis where there is no room. Its letters are light or dark by what of the
 * page's background is under them, and nothing else (name-strip.ts).
 */
async function nameSvg(title: Title, frame: Frame, at: ReturnType<typeof outside>, picture: Picture, page: Buffer): Promise<{ svg: string; look: NameLook }> {
  const s = picture.scale;
  const { logo, align } = frame.name!;
  const size = STRIP.text * s;
  const left = (frame.padding + STRIP.side) * s;
  const room = Math.max(0, at.w - 2 * left);
  const before = logo ? (STRIP.logo + STRIP.logoGap) * s : 0;
  const letters = nameLetters(title.text);
  const line = room - before > size ? await fitLine(letters, size, Math.floor(room - before), title.font, nameStyle) : '';
  const wide = line === '' ? 0 : await measureLine(line, size, title.font, nameStyle);
  const whole = (line === '' && logo ? STRIP.logo * s : before) + wide;
  const x = Math.max(left, align === 'center' ? (at.w - whole) / 2 : left);
  const middle = (frame.padding + STRIP.height / 2) * s;
  // What is under the letters.
  const under = { left: Math.min(at.w - 1, Math.floor(x + before)), top: Math.min(at.h - 1, Math.max(0, Math.floor(middle - size / 2))) };
  const box = { ...under, width: Math.max(1, Math.min(at.w - under.left, Math.ceil(wide))), height: Math.max(1, Math.min(at.h - under.top, Math.ceil(size))) };
  const look = nameLook(await sharp(page, { raw: { width: at.w, height: at.h, channels: 4 } }).extract(box).raw().toBuffer());
  // Capitals: their middle is 0.36 of their size above the line they stand on.
  const text = (more: string) => `<text class="lbl" x="${x + before}" y="${middle + size * 0.36}" ${more}>${escapeXml(line)}</text>`;
  const svg =
    `<defs><style>${nameStyle(size, TONES[look.tone], title.font)}</style><filter id="soft" x="-20%" y="-100%" width="140%" height="300%"><feGaussianBlur stdDeviation="${1.5 * s}"/></filter></defs>` +
    `<g transform="translate(${at.x} ${at.y})">` +
    (logo ? `<svg x="${x}" y="${middle - (STRIP.logo / 2) * s}" width="${STRIP.logo * s}" height="${STRIP.logo * s}" viewBox="0 0 128 128">${LOGO_SMALL}</svg>` : '') +
    (look.edge && line !== '' ? text(`style="fill:${TONES[look.tone === 'light' ? 'dark' : 'light']}" stroke="${TONES[look.tone === 'light' ? 'dark' : 'light']}" stroke-width="${3 * s}" stroke-linejoin="round" filter="url(#soft)"`) : '') +
    text('') +
    '</g>';
  return { svg, look };
}

/**
 * A page's background with the deck's frame round it, the whole picture:
 * shadow, then the background inside the rounded outline — with its one
 * opacity — then the border. Clear outside them, and the shadow is only
 * outside the outline, so a see-through page shows the desktop, not a shadow.
 */
export async function renderFramed(bg: PageBackgroundDef | undefined, place: PlaceDef, frame: Frame, picture: Picture, title: Title): Promise<Ground & { name?: NameLook }> {
  const at = outside(place, frame, picture);
  // A repeated image is drawn at the screen's pixels.
  const ground = await renderGround(bg, at.w, at.h, picture.scale / (picture.screenScale ?? picture.scale));
  const [r, g, b] = ground.color;
  const page = ground.picture?.rgba ?? Buffer.alloc(at.w * at.h * 4, Buffer.from([r, g, b, ground.alpha]));
  const body = await sharp(page, { raw: { width: at.w, height: at.h, channels: 4 } })
    .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${at.w}" height="${at.h}"><path d="${at.path}" fill="#fff"/></svg>`), blend: 'dest-in' }])
    .png()
    .toBuffer();
  const layers: OverlayOptions[] = [];
  if (frame.shadow) {
    const s = picture.scale;
    const outline = `<path transform="translate(${at.x} ${at.y})" d="${at.path}"`;
    layers.push({
      input: svgOf(
        picture,
        `<defs><filter id="blur" filterUnits="userSpaceOnUse" x="0" y="0" width="${picture.width}" height="${picture.height}"><feGaussianBlur stdDeviation="${(SHADOW.blur / 2) * s}"/></filter>` +
          `<mask id="outside" maskUnits="userSpaceOnUse" x="0" y="0" width="${picture.width}" height="${picture.height}"><rect width="100%" height="100%" fill="#fff"/>${outline} fill="#000"/></mask></defs>` +
          `<g mask="url(#outside)"><g filter="url(#blur)"><path transform="translate(${at.x} ${at.y + SHADOW.down * s})" d="${at.path}" fill="#000" fill-opacity="${SHADOW.opacity}"/></g></g>`,
      ),
      top: 0,
      left: 0,
    });
  }
  layers.push({ input: body, top: at.y, left: at.x });
  if (frame.border) layers.push({ input: svgOf(picture, borderSvg(frame, at, picture, `fill="${frame.border.color}"`)), top: 0, left: 0 });
  const name = frame.name ? await nameSvg(title, frame, at, picture, page) : null;
  if (name) layers.push({ input: svgOf(picture, name.svg), top: 0, left: 0 });
  return { color: [0, 0, 0], alpha: 0, picture: await flat(picture, layers), ...(ground.refused ? { refused: ground.refused } : {}), ...(name ? { name: name.look } : {}) };
}

/**
 * A deck asleep (brightness 0): its shape, its border and its empty keys, very
 * dark — so there is something to click, and nothing of the desktop is darkened.
 * Its name is not on it.
 */
export async function renderAsleep(place: PlaceDef, frame: Frame, picture: Picture, keys: DeckGeometry['keys']): Promise<Ground> {
  const at = outside(place, frame, picture);
  const edge = 2 * Math.max(1, Math.round(picture.scale)); // twice as wide, its outer half cut away, as a key's outline
  const faces = keys
    .map((k, i) => {
      const d = shapePath({ w: k.w, h: k.h, shape: k.shape, radius: k.radius });
      return `<clipPath id="k${i}"><path d="${d}"/></clipPath><g transform="translate(${k.x} ${k.y})"><path d="${d}" fill="#0a0b11"/><path d="${d}" clip-path="url(#k${i})" fill="none" stroke="#fff" stroke-opacity="0.05" stroke-width="${edge}"/></g>`;
    })
    .join('');
  const body = `<path transform="translate(${at.x} ${at.y})" d="${at.path}" fill="#050609"/>${faces}${borderSvg(frame, at, picture, 'fill="#fff" fill-opacity="0.07"')}`;
  return { color: [0, 0, 0], alpha: 0, picture: await flat(picture, [{ input: svgOf(picture, body), top: 0, left: 0 }]) };
}

async function flat(picture: Picture, layers: OverlayOptions[]): Promise<NonNullable<Ground['picture']>> {
  const rgba = await sharp({ create: { width: picture.width, height: picture.height, channels: 4, background: CLEAR } }).composite(layers).raw().toBuffer();
  return { width: picture.width, height: picture.height, rgba };
}
