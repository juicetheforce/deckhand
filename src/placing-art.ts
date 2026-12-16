import sharp from 'sharp';
import { escapeXml } from './label-fit.js';

/**
 * The pictures a deck is placed with (src/drivers/placing.ts), drawn at a
 * screen's scaling: the handles, the card with the size and Done, the tags and
 * the dashed lines. The deck's own picture is the deck's.
 */
export interface Drawn {
  width: number;
  height: number;
  rgba: Buffer;
}

const ACCENT = '#8f9cf0';

async function drawn(width: number, height: number, scale: number, body: string): Promise<Drawn> {
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w / scale} ${h / scale}">${body}</svg>`;
  return { width: w, height: h, rgba: await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer() };
}

/** One pixel of the outline round a deck being placed, stretched along its edges. */
export const EDGE: Drawn = { width: 1, height: 1, rgba: Buffer.from([0x8f, 0x9c, 0xf0, 255]) };

export const HANDLE_SIZE = 9;
export const handle = (scale: number): Promise<Drawn> =>
  drawn(HANDLE_SIZE, HANDLE_SIZE, scale, `<rect x="0.75" y="0.75" width="7.5" height="7.5" rx="2" fill="#fff" stroke="#5b6ee8" stroke-width="1.5"/>`);

/** A dashed line one unit thick: a guide along an edge a deck is against. */
export const guide = (length: number, along: 'x' | 'y', scale: number): Promise<Drawn> =>
  along === 'x'
    ? drawn(length, 1, scale, `<path d="M0 0.5H${length}" stroke="${ACCENT}" stroke-dasharray="4 3"/>`)
    : drawn(1, length, scale, `<path d="M0.5 0V${length}" stroke="${ACCENT}" stroke-dasharray="4 3"/>`);

/** Where the deck was: its outline, dashed. */
export const ghost = (width: number, height: number, radius: number, scale: number): Promise<Drawn> =>
  drawn(width, height, scale, `<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${radius}" fill="none" stroke="#fff" stroke-opacity="0.65" stroke-dasharray="4 3"/>`);

const TAG = { size: 9.5, height: 17 };
/** A small label: "Where it was", "Taskbar", "Screen edge". */
export function tag(text: string, scale: number): Promise<Drawn> {
  const width = Math.ceil(text.length * TAG.size * 0.56) + 12;
  return drawn(width, TAG.height, scale, `<rect width="${width}" height="${TAG.height}" rx="4" fill="#5b6ee8" fill-opacity="0.75"/><text x="${width / 2}" y="12" text-anchor="middle" font-family="sans-serif" font-weight="600" font-size="${TAG.size}" fill="#dfe3fb">${escapeXml(text)}</text>`);
}

/** The card beside the deck: its size and screen, Done, and a second line when there is something to warn of. */
export interface Card {
  picture: Drawn;
  /** The card itself in the picture, whose rest is its shadow's room. */
  width: number;
  height: number;
  room: number;
  /** Done, from the card's own corner. */
  done: { x: number; y: number; w: number; h: number };
}

const CARD = { room: 26, text: 11.5, char: 0.602, done: 52, line: 42 };
export async function card(text: string, warning: string | null, scale: number): Promise<Card> {
  const textWidth = Math.ceil(Array.from(text).length * CARD.text * CARD.char);
  const width = Math.max(12 + textWidth + 10 + CARD.done + 8, warning ? Math.ceil(warning.length * 10.5 * 0.56) + 24 : 0);
  const height = CARD.line + (warning ? 18 : 0);
  const done = { x: width - 8 - CARD.done, y: 7, w: CARD.done, h: 28 };
  const { room } = CARD;
  const body =
    `<defs><filter id="s" x="-20%" y="-60%" width="140%" height="240%"><feGaussianBlur stdDeviation="8"/></filter></defs>` +
    `<g transform="translate(${room} ${room})"><rect y="7" width="${width}" height="${height}" rx="12" fill="#000" fill-opacity="0.5" filter="url(#s)"/>` +
    `<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="11.5" fill="#16192c" fill-opacity="0.97" stroke="#fff" stroke-opacity="0.14"/>` +
    `<text x="12" y="25" font-family="monospace" font-weight="600" font-size="${CARD.text}" fill="#eef0fa">${escapeXml(text)}</text>` +
    `<rect x="${done.x}" y="${done.y}" width="${done.w}" height="${done.h}" rx="9" fill="#5265e0"/>` +
    `<text x="${done.x + done.w / 2}" y="25.5" text-anchor="middle" font-family="sans-serif" font-weight="600" font-size="12" fill="#fff">Done</text>` +
    (warning ? `<text x="12" y="50" font-family="sans-serif" font-size="10.5" fill="#e8b45a">${escapeXml(warning)}</text>` : '') +
    `</g>`;
  return { picture: await drawn(width + 2 * room, height + 2 * room, scale, body), width, height, room, done };
}
