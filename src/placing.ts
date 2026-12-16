import { deckBox, type Frame } from './deck-place.js';
import { geometryOfPanel } from './geometry.js';
import { isCustomLayout, SMALL_KEY_MM } from './panel-presets.js';
import type { PanelDef, PlaceDef } from './types.js';

/**
 * The rules of placing a deck on a screen (src/drivers/placing.ts does it):
 * where a point on one screen's overlay is on the next, what a deck may not go
 * past, what its edges snap to, and what a resize keeps. Pure, and in the
 * screens' own units; the editor uses remakeGrid() for the pages of a deck
 * that was resized.
 *
 * **Everything on a screen is measured in its room**: what other panels leave
 * of it, which is where the overlay is and what a deck's offset is stored from.
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A screen a deck can be put on. */
export interface Desk {
  connector: string;
  /** Where it is on the desktop, and its size. */
  screen: Box;
  /** What other panels leave of it. */
  room: { w: number; h: number };
  /** Where that starts on the screen: as the desktop says, else {0, 0} until the pointer has told (roomStart). */
  start: { x: number; y: number };
}

/** How near an edge has to come to the room's to go to it. */
export const SNAP = 12;
/** A key's side while a grid is resized. */
export const KEY_SIDE = { min: 32, max: 160 } as const;
/** The least a page's area may be, either way: one very small key. */
export const MIN_AREA = 32;
/** A key under this is "very small" where the screen's physical size is not known: 15 mm at 96 to the inch. */
export const SMALL_KEY_UNITS = 57;

/**
 * Where the room starts on its screen, from a still pointer told its place on
 * the whole screen and then in the room. The desktop rounds, and a hand moves:
 * close to one edge or the other, it is that edge.
 */
export function roomStart(desk: Pick<Desk, 'screen' | 'room'>, onScreen: { x: number; y: number }, inRoom: { x: number; y: number }): { x: number; y: number } {
  const along = (full: number, room: number, seen: number) => {
    const taken = Math.max(0, full - room);
    const edge = Math.abs(seen) <= Math.abs(seen - taken) ? 0 : taken;
    if (Math.abs(seen - edge) <= 12) return edge;
    return Math.max(0, Math.min(taken, Math.round(seen)));
  };
  return { x: along(desk.screen.w, desk.room.w, onScreen.x - inRoom.x), y: along(desk.screen.h, desk.room.h, onScreen.y - inRoom.y) };
}

/** A point in one screen's room, on the desktop. */
export function onDesktop(desk: Desk, p: { x: number; y: number }): { x: number; y: number } {
  return { x: desk.screen.x + desk.start.x + p.x, y: desk.screen.y + desk.start.y + p.y };
}

/** A point on the desktop, in a screen's room. */
export function inRoomOf(desk: Desk, p: { x: number; y: number }): { x: number; y: number } {
  return { x: p.x - desk.screen.x - desk.start.x, y: p.y - desk.screen.y - desk.start.y };
}

/** The screen a point on the desktop is on; off all of them, the nearest. */
export function deskAt<D extends Desk>(desks: ReadonlyArray<D>, p: { x: number; y: number }): D | null {
  let best: D | null = null;
  let least = Infinity;
  for (const desk of desks) {
    const { x, y, w, h } = desk.screen;
    const dx = Math.max(x - p.x, 0, p.x - (x + w - 1));
    const dy = Math.max(y - p.y, 0, p.y - (y + h - 1));
    const far = dx * dx + dy * dy;
    if (far < least) {
      least = far;
      best = desk;
    }
  }
  return best;
}

/** A place as the deck's outside in its screen's room, kept inside it. */
export function boxOf(place: PlaceDef, frame: Frame, room: { w: number; h: number }): Box {
  const { width: w, height: h } = deckBox(place, frame);
  const right = place.corner.endsWith('right');
  const bottom = place.corner.startsWith('bottom');
  return kept({ x: right ? room.w - place.offset.x - w : place.offset.x, y: bottom ? room.h - place.offset.y - h : place.offset.y, w, h }, room);
}

/** The deck's outside as a place: from the corner its middle is nearest, the page's area as its size. */
export function placeFrom(box: Box, frame: Frame, room: { w: number; h: number }): Pick<PlaceDef, 'corner' | 'offset' | 'size'> {
  const right = box.x + box.w / 2 > room.w / 2;
  const bottom = box.y + box.h / 2 > room.h / 2;
  return {
    corner: `${bottom ? 'bottom' : 'top'}-${right ? 'right' : 'left'}`,
    offset: { x: Math.max(0, right ? room.w - box.x - box.w : box.x), y: Math.max(0, bottom ? room.h - box.y - box.h : box.y) },
    size: { width: box.w - 2 * frame.padding, height: box.h - 2 * frame.padding },
  };
}

/** Moved no further than the room's edges: a deck stays clear of a taskbar and on its screen. */
export function kept(box: Box, room: { w: number; h: number }): Box {
  const along = (at: number, size: number, full: number) => Math.max(0, Math.min(Math.round(at), full - size));
  return { ...box, x: along(box.x, box.w, room.w), y: along(box.y, box.h, room.h) };
}

/** Moved: its edges go to the room's when they are near, and never past. */
export function moved(box: Box, room: { w: number; h: number }): Box {
  const along = (at: number, size: number, full: number) => (Math.abs(at) <= SNAP ? 0 : Math.abs(full - size - at) <= SNAP ? full - size : at);
  return kept({ ...box, x: along(box.x, box.w, room.w), y: along(box.y, box.h, room.h) }, room);
}

/** Which of the room's edges the deck is against. */
export function against(box: Box, room: { w: number; h: number }): { left: boolean; top: boolean; right: boolean; bottom: boolean } {
  return { left: box.x === 0, top: box.y === 0, right: box.x + box.w === room.w, bottom: box.y + box.h === room.h };
}

/**
 * What a page keeps when its deck is resized: a fixed grid its rows, columns
 * and square keys, so the key's size is what changes; a custom page nothing.
 */
export type Keeps = { columns: number; rows: number; key: number; area: { width: number; height: number }; tight: boolean; gap: number } | null;

/** The gap a grid's keys are made with, as a share of a key (panel-presets.ts): measured back from whole pixels it would drift with every resize. */
const GAP = 0.12 / 0.88;

export function keepsOf(panel: PanelDef): Keeps {
  if (isCustomLayout(panel) || panel.controls.length === 0) return null;
  const { rows, columns } = geometryOfPanel(panel, '');
  const key = Math.min(...panel.controls.map((c) => Math.min(c.w, c.h)));
  const lefts = panel.controls.map((c) => c.x);
  const tops = panel.controls.map((c) => c.y);
  const across = Math.max(...panel.controls.map((c) => c.x + c.w)) - Math.min(...lefts);
  const down = Math.max(...panel.controls.map((c) => c.y + c.h)) - Math.min(...tops);
  const gap = columns > 1 ? (across - columns * key) / (columns - 1) : rows > 1 ? (down - rows * key) / (rows - 1) : GAP * key;
  // Its keys reach the area's edges, as a grid made for a placed deck does: then the size is worked out from the key, exactly.
  const tight = Math.abs(across - panel.size.width) <= 1 && Math.abs(down - panel.size.height) <= 1;
  return { columns, rows, key, area: { ...panel.size }, tight, gap: Math.abs(gap - Math.round(GAP * key)) <= 1 ? GAP : gap / key };
}

/** The area a kept grid needs with keys this large. */
export function areaFor(keeps: NonNullable<Keeps>, key: number): { width: number; height: number } {
  if (!keeps.tight) return { width: Math.round((keeps.area.width * key) / keeps.key), height: Math.round((keeps.area.height * key) / keeps.key) };
  const gap = Math.round(keeps.gap * key);
  return { width: keeps.columns * key + (keeps.columns - 1) * gap, height: keeps.rows * key + (keeps.rows - 1) * gap };
}

/** A handle, by the edges it moves. */
export interface Handle {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}
export const HANDLES: ReadonlyArray<Handle> = [-1, 0, 1].flatMap((y) => [-1, 0, 1].filter((x) => x !== 0 || y !== 0).map((x) => ({ x, y }) as Handle));

/**
 * Resized by a handle dragged to a point: the edges it does not move stay. A
 * grid page's deck takes the largest key that reaches the point, never past
 * the room; a custom page's, what the point says. The largest area either
 * can have is the room's, the least one very small key.
 */
export function resized(from: Box, handle: Handle, to: { x: number; y: number }, keeps: Keeps, padding: number, room: { w: number; h: number }): Box {
  const pad = 2 * padding;
  // How large it would be, and how large it may be, with the other edge where it is.
  const along = (at: number, size: number, full: number, side: number, point: number) => {
    const most = side < 0 ? at + size : full - at;
    const near = side < 0 ? (Math.abs(point) <= SNAP ? 0 : point) : Math.abs(full - point) <= SNAP ? full : point;
    const want = side === 0 ? size : side < 0 ? at + size - near : near - at;
    return { most, want: Math.max(MIN_AREA + pad, Math.min(most, Math.round(want))) };
  };
  const x = along(from.x, from.w, room.w, handle.x, to.x);
  const y = along(from.y, from.h, room.h, handle.y, to.y);
  let w = x.want;
  let h = y.want;
  if (keeps) {
    const fits = (key: number, across: number, down: number) => {
      const area = areaFor(keeps, key);
      return area.width + pad <= across && area.height + pad <= down;
    };
    // A grid whose keys are smaller already keeps them, and a room too small for the least key has what fits.
    let least = Math.min(KEY_SIDE.min, Math.max(1, Math.floor(keeps.key)));
    while (least > 1 && !fits(least, x.most, y.most)) least--;
    let key = least;
    for (let k = least; k <= KEY_SIDE.max; k++) {
      // As large as the edge dragged asks for — the further of two — and the room allows.
      const reaches = (handle.x !== 0 && fits(k, x.want, Infinity)) || (handle.y !== 0 && fits(k, Infinity, y.want));
      if (reaches && fits(k, x.most, y.most)) key = k;
    }
    const area = areaFor(keeps, key);
    w = area.width + pad;
    h = area.height + pad;
  }
  return kept({ x: handle.x < 0 ? from.x + from.w - w : from.x, y: handle.y < 0 ? from.y + from.h - h : from.y, w, h }, room);
}

/** A deck too large for a screen's room, made to fit it by its page's rule; one that fits, as it is. */
export function shrunk(size: { w: number; h: number }, keeps: Keeps, padding: number, room: { w: number; h: number }): { w: number; h: number } {
  if (size.w <= room.w && size.h <= room.h) return size;
  const pad = 2 * padding;
  if (keeps) {
    for (let key = Math.min(KEY_SIDE.max, Math.ceil(keeps.key)); key > KEY_SIDE.min; key--) {
      const area = areaFor(keeps, key);
      if (area.width + pad <= Math.min(size.w, room.w) && area.height + pad <= Math.min(size.h, room.h)) return { w: area.width + pad, h: area.height + pad };
    }
  }
  const scale = Math.min((room.w - pad) / (size.w - pad), (room.h - pad) / (size.h - pad));
  return { w: Math.max(MIN_AREA, Math.floor((size.w - pad) * scale)) + pad, h: Math.max(MIN_AREA, Math.floor((size.h - pad) * scale)) + pad };
}

/**
 * A fixed grid made again for another area: the same keys, rows and columns,
 * as large as fits, square, centred. A custom page is left as it is — it is
 * shown scaled to fit, as on a screen of another size.
 */
export function remakeGrid(panel: PanelDef, size: { width: number; height: number }): PanelDef {
  const keeps = keepsOf(panel);
  if (!keeps || (panel.size.width === size.width && panel.size.height === size.height)) return panel;
  const { columns, rows, gap } = keeps;
  // A grid that kept clear of its area's edges goes on doing so, by the same share.
  const inset = keeps.tight ? 1 : Math.max(areaOf(keeps).width / panel.size.width, areaOf(keeps).height / panel.size.height);
  const fits = (k: number) => columns * k + (columns - 1) * Math.round(gap * k) <= size.width * inset + 0.5 && rows * k + (rows - 1) * Math.round(gap * k) <= size.height * inset + 0.5;
  let key = 1;
  while (fits(key + 1)) key++;
  const space = Math.round(gap * key);
  const left = Math.max(0, Math.round((size.width - columns * key - (columns - 1) * space) / 2));
  const top = Math.max(0, Math.round((size.height - rows * key - (rows - 1) * space) / 2));
  const at = new Map(geometryOfPanel(panel, '').keys.map((k) => [k.id, k]));
  return {
    ...panel,
    size: { ...size },
    controls: panel.controls.map((c) => {
      const { row, column } = at.get(c.id)!;
      const { radius, ...rest } = c;
      return { ...rest, x: left + column * (key + space), y: top + row * (key + space), w: key, h: key, ...(radius !== undefined ? { radius: (radius * key) / keeps.key } : {}) };
    }),
  };
}

/** The grid's own extent, edge to edge, at its present key. */
function areaOf(keeps: NonNullable<Keeps>): { width: number; height: number } {
  return { width: keeps.columns * keeps.key * (1 + keeps.gap) - keeps.key * keeps.gap, height: keeps.rows * keeps.key * (1 + keeps.gap) - keeps.key * keeps.gap };
}

/** A key's side in millimetres when it is under the very-small size, 0 when that is not known but it is small; null when it is not small. */
export function verySmall(key: number, mmPerUnit: number | null): number | null {
  if (mmPerUnit === null) return key < SMALL_KEY_UNITS ? 0 : null;
  const mm = key * mmPerUnit;
  return mm < SMALL_KEY_MM ? Math.round(mm) : null;
}
