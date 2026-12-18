import { around, deckBox, type Frame } from './deck-place.js';
import { geometryOfPanel } from './geometry.js';
import { isCustomLayout, KEY_GAP, keysAcross as extent, largestKey } from './panel-presets.js';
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
/** The least a page's area may be, either way: one of the least keys. */
export const MIN_AREA = 32;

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
    size: { width: box.w - around(frame).width, height: box.h - around(frame).height },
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
 *
 * **A resized grid is as large as fits, edge to edge the way that is tighter**,
 * whatever it was before: it depends on the deck's size alone, never on its own
 * last measurements. Those were rounded, so a page that kept its margin by them
 * shrank a little at every resize, at last to nothing. The margin round the
 * keys is the deck's padding.
 */
export interface Grid {
  columns: number;
  rows: number;
  /** The largest key the area takes. */
  key: number;
  area: { width: number; height: number };
  /** The gap, as a share of a key: Deckhand's, or none where there was none. */
  gap: number;
}
export type Keeps = Grid | null;

const sideOf = (panel: PanelDef) => Math.min(...panel.controls.map((c) => Math.min(c.w, c.h)));

export function keepsOf(panel: PanelDef): Keeps {
  if (isCustomLayout(panel) || panel.controls.length === 0) return null;
  const { rows, columns } = geometryOfPanel(panel, '');
  const side = sideOf(panel);
  const along = (count: number, at: 'x' | 'y', size: 'w' | 'h') => Math.max(...panel.controls.map((c) => c[at] + c[size])) - Math.min(...panel.controls.map((c) => c[at])) - count * side;
  // Under 4 the usual gap rounds to nothing too, so nothing is learned from it.
  const gapless = side >= 4 && columns * rows > 1 && (columns > 1 ? along(columns, 'x', 'w') : along(rows, 'y', 'h')) <= 0;
  const grid = { columns, rows, area: { ...panel.size }, gap: gapless ? 0 : KEY_GAP };
  return { ...grid, key: largestKey(grid, grid.area) };
}

/** The area a kept grid needs with keys this large: to its keys' edges the way that was tight, its share of it the other. */
export function areaFor(keeps: Grid, key: number): { width: number; height: number } {
  const along = (count: number, full: number) => {
    const needs = extent(count, key, keeps.gap);
    return extent(count, keeps.key + 1, keeps.gap) > full ? needs : Math.max(needs, Math.round((full * key) / keeps.key));
  };
  return { width: along(keeps.columns, keeps.area.width), height: along(keeps.rows, keeps.area.height) };
}

/** A handle, by the edges it moves. */
export interface Handle {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}
export const HANDLES: ReadonlyArray<Handle> = [-1, 0, 1].flatMap((y) => [-1, 0, 1].filter((x) => x !== 0 || y !== 0).map((x) => ({ x, y }) as Handle));

/** Half a handle as it is drawn, and a little. */
const HANDLE_HALF = 5;
/** How near a handle's middle a press takes it, where it is not on the handle itself: the mouse's, in units, and a finger's, in millimetres. */
export const HANDLE_REACH = 11;
export const FINGER_REACH_MM = 5;

/** A finger's reach on a screen: about 5 mm of it, by the desktop's usual 96 to the inch where its size is not known. Never less than the mouse's. */
export const fingerReach = (mmPerUnit: number | null): number => Math.max(HANDLE_REACH, Math.round(FINGER_REACH_MM / (mmPerUnit ?? 25.4 / 96)));

/**
 * What a press takes of the decks on a screen, the one on top first: a deck's
 * handle, or the deck itself (no handle). On a handle as it is drawn, that one.
 * On a deck, its nearest handle within reach, which is never more than a
 * quarter of the deck, so a small one can still be moved by its middle. Beside
 * every deck, the nearest handle within reach of any.
 */
export function pick(boxes: ReadonlyArray<Box>, p: { x: number; y: number }, reach: number): { at: number; handle: Handle | null } | null {
  const nearest = (b: Box, rx: number, ry: number): { handle: Handle; far: number } | null => {
    let best: { handle: Handle; far: number } | null = null;
    for (const handle of HANDLES) {
      const dx = Math.abs(p.x - (b.x + ((handle.x + 1) / 2) * b.w));
      const dy = Math.abs(p.y - (b.y + ((handle.y + 1) / 2) * b.h));
      if (dx <= rx && dy <= ry && (!best || Math.hypot(dx, dy) < best.far)) best = { handle, far: Math.hypot(dx, dy) };
    }
    return best;
  };
  for (const [at, b] of boxes.entries()) {
    const drawn = nearest(b, HANDLE_HALF, HANDLE_HALF);
    if (drawn) return { at, handle: drawn.handle };
    if (p.x >= b.x && p.y >= b.y && p.x < b.x + b.w && p.y < b.y + b.h) return { at, handle: nearest(b, Math.min(reach, b.w / 4), Math.min(reach, b.h / 4))?.handle ?? null };
  }
  let beside: { at: number; handle: Handle; far: number } | null = null;
  for (const [at, b] of boxes.entries()) {
    const near = nearest(b, reach, reach);
    if (near && (!beside || near.far < beside.far)) beside = { at, ...near };
  }
  return beside && { at: beside.at, handle: beside.handle };
}

export const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * The order decks are listed in once some are put down, in the order they were:
 * one put down over a deck listed after it goes last, so it is on top the next
 * time too. `over` says whether a lies over b. Which went last is `last`.
 */
export function relisted(listed: ReadonlyArray<string>, put: ReadonlyArray<string>, over: (a: string, b: string) => boolean): { order: string[]; last: Set<string> } {
  let order = [...listed];
  const last = new Set<string>();
  for (const id of put) {
    if (!order.slice(order.indexOf(id) + 1).some((other) => over(id, other))) continue;
    order = [...order.filter((other) => other !== id), id];
    last.add(id);
  }
  return { order, last };
}

/**
 * Resized by a handle dragged to a point: the edges it does not move stay. A
 * grid page's deck takes the largest key that reaches the point, never past
 * the room; a custom page's, what the point says. The largest area either
 * can have is the room's, the least one key of 32.
 */
export function resized(from: Box, handle: Handle, to: { x: number; y: number }, keeps: Keeps, frame: Frame, room: { w: number; h: number }): Box {
  const more = around(frame);
  // How large it would be, and how large it may be, with the other edge where it is.
  const along = (at: number, size: number, full: number, side: number, point: number, pad: number) => {
    const most = side < 0 ? at + size : full - at;
    const near = side < 0 ? (Math.abs(point) <= SNAP ? 0 : point) : Math.abs(full - point) <= SNAP ? full : point;
    const want = side === 0 ? size : side < 0 ? at + size - near : near - at;
    return { most, want: Math.max(MIN_AREA + pad, Math.min(most, Math.round(want))) };
  };
  const x = along(from.x, from.w, room.w, handle.x, to.x, more.width);
  const y = along(from.y, from.h, room.h, handle.y, to.y, more.height);
  let w = x.want;
  let h = y.want;
  if (keeps) {
    const fits = (key: number, across: number, down: number) => {
      const area = areaFor(keeps, key);
      return area.width + more.width <= across && area.height + more.height <= down;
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
    w = area.width + more.width;
    h = area.height + more.height;
  }
  return kept({ x: handle.x < 0 ? from.x + from.w - w : from.x, y: handle.y < 0 ? from.y + from.h - h : from.y, w, h }, room);
}

/**
 * A deck drawn out from one point of the room to another: the edges near the
 * room's go to it, and it is never smaller than one key of 32 with its padding,
 * whichever way it was drawn.
 */
export function drawnOut(from: { x: number; y: number }, to: { x: number; y: number }, frame: Frame, room: { w: number; h: number }): Box {
  const more = around(frame);
  const along = (a: number, b: number, full: number, least: number) => {
    const edge = (v: number) => (v <= SNAP ? 0 : full - v <= SNAP ? full : Math.round(v));
    const [low, high] = [edge(Math.min(a, b)), edge(Math.max(a, b))];
    const size = Math.max(least, high - low);
    return { at: b < a ? high - size : low, size };
  };
  const x = along(from.x, to.x, room.w, MIN_AREA + more.width);
  const y = along(from.y, to.y, room.h, MIN_AREA + more.height);
  return kept({ x: x.at, y: y.at, w: x.size, h: y.size }, room);
}

/** A deck too large for a screen's room, made to fit it by its page's rule; one that fits, as it is. */
export function shrunk(size: { w: number; h: number }, keeps: Keeps, frame: Frame, room: { w: number; h: number }): { w: number; h: number } {
  if (size.w <= room.w && size.h <= room.h) return size;
  const { width: across, height: down } = around(frame);
  if (keeps) {
    for (let key = Math.min(KEY_SIDE.max, Math.ceil(keeps.key)); key > KEY_SIDE.min; key--) {
      const area = areaFor(keeps, key);
      if (area.width + across <= Math.min(size.w, room.w) && area.height + down <= Math.min(size.h, room.h)) return { w: area.width + across, h: area.height + down };
    }
  }
  const scale = Math.min((room.w - across) / (size.w - across), (room.h - down) / (size.h - down));
  return { w: Math.max(MIN_AREA, Math.floor((size.w - across) * scale)) + across, h: Math.max(MIN_AREA, Math.floor((size.h - down) * scale)) + down };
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
  const key = largestKey(keeps, size);
  const pitch = key + Math.round(gap * key);
  const left = Math.max(0, Math.round((size.width - extent(columns, key, gap)) / 2));
  const top = Math.max(0, Math.round((size.height - extent(rows, key, gap)) / 2));
  const at = new Map(geometryOfPanel(panel, '').keys.map((k) => [k.id, k]));
  const was = sideOf(panel);
  return {
    ...panel,
    size: { ...size },
    controls: panel.controls.map((c) => {
      const { row, column } = at.get(c.id)!;
      const { radius, ...rest } = c;
      return { ...rest, x: left + column * pitch, y: top + row * pitch, w: key, h: key, ...(radius !== undefined ? { radius: (radius * key) / was } : {}) };
    }),
  };
}
