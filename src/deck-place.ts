import { drawnAt, type DeckGeometry } from './geometry.js';
import { STRIP } from './name-strip.js';
import type { FrameDef, PlaceDef } from './types.js';

/**
 * A virtual deck placed on a screen it does not fill (types.ts PlaceDef): its
 * sizes, and where its controls are in the picture of it. Imports nothing that
 * needs Node, so the editor can use it; what it looks like is drawn in deck-frame.ts.
 *
 * **The stored size is the page's area**, without padding, name or shadow: a
 * change to the frame never touches a page. The deck's outside is that, its
 * padding, and above the page the strip with its name when that is shown
 * (name-strip.ts); the border is drawn inside the padding, at the edge. Around
 * it is the room its shadow needs. All in the screen's own units; drawn at the
 * screen's real pixels, `scale` of them to a unit.
 */

export interface Frame {
  border: { width: number; color: string } | null;
  radius: number;
  padding: number;
  shadow: boolean;
  /** Its name is shown, and how; null: it is not. */
  name: { logo: boolean; align: 'left' | 'center' } | null;
  /** A key with nothing on it is not drawn. */
  hideEmpty: boolean;
}

/** What a deck has unless its config says otherwise. */
export const FRAME_DEFAULTS: Frame = { border: { width: 1, color: '#3a4066' }, radius: 16, padding: 12, shadow: true, name: null, hideEmpty: false };

/** The limits the config holds a frame to. */
export const FRAME_LIMITS = { border: { min: 1, max: 8 }, radius: { min: 0, max: 48 }, padding: { min: 0, max: 48 } } as const;

/** Black, `down` below the deck, blurred over `blur`: the room it needs is that blur, less or more the drop. */
export const SHADOW = { down: 12, blur: 29, opacity: 0.45 };

export function frameOf(def: FrameDef | undefined): Frame {
  return {
    border: def?.border === undefined ? FRAME_DEFAULTS.border : def.border,
    radius: def?.radius ?? FRAME_DEFAULTS.radius,
    padding: def?.padding ?? FRAME_DEFAULTS.padding,
    shadow: def?.shadow ?? FRAME_DEFAULTS.shadow,
    name: def?.name ? { logo: def.name.logo ?? false, align: def.name.align ?? 'left' } : null,
    hideEmpty: def?.hideEmpty ?? FRAME_DEFAULTS.hideEmpty,
  };
}

/** The frame as the config keeps it: only what is not a deck's anyway; undefined when nothing is. */
export function frameDef(frame: Frame): FrameDef | undefined {
  const def: FrameDef = {};
  const was = FRAME_DEFAULTS.border!;
  if (!frame.border) def.border = null;
  else if (frame.border.width !== was.width || frame.border.color.toLowerCase() !== was.color) def.border = { width: frame.border.width, color: frame.border.color.toLowerCase() };
  if (frame.radius !== FRAME_DEFAULTS.radius) def.radius = frame.radius;
  if (frame.padding !== FRAME_DEFAULTS.padding) def.padding = frame.padding;
  if (!frame.shadow) def.shadow = false;
  if (frame.hideEmpty) def.hideEmpty = true;
  if (frame.name) def.name = { ...(frame.name.logo ? { logo: true } : {}), ...(frame.name.align !== 'left' ? { align: frame.name.align } : {}) };
  return Object.keys(def).length > 0 ? def : undefined;
}

/** How far down the page begins below the padding: the strip's height, and nothing without one. */
export const stripOf = (frame: Frame): number => (frame.name ? STRIP.height + STRIP.gap : 0);

/** What the frame adds to the page's area, to make the deck's outside. */
export const around = (frame: Frame): { width: number; height: number } => ({ width: 2 * frame.padding, height: 2 * frame.padding + stripOf(frame) });

/** A placed deck in the screen's own units: its outside, and the room around it for its shadow. */
export interface DeckBox {
  width: number;
  height: number;
  room: { left: number; top: number; right: number; bottom: number };
}

export function deckBox(place: PlaceDef, frame: Frame): DeckBox {
  const { down, blur } = SHADOW;
  return {
    width: place.size.width + around(frame).width,
    height: place.size.height + around(frame).height,
    room: frame.shadow ? { left: blur, top: blur - down, right: blur, bottom: blur + down } : { left: 0, top: 0, right: 0, bottom: 0 },
  };
}

/** The place as the display helper takes it (panel/panel.c, PLACE). */
export function placeText(place: PlaceDef, frame: Frame): string {
  const box = deckBox(place, frame);
  const { left, top, right, bottom } = box.room;
  return [place.corner, place.offset.x, place.offset.y, box.width, box.height, left, top, right, bottom, frame.radius, place.aboveFullscreen === false ? 0 : 1].join(',');
}

/** The picture of a placed deck, in pixels: the helper's "ready". */
export interface Picture {
  width: number;
  height: number;
  /** Pixels to one of the screen's own units, as drawn. */
  scale: number;
  /** The screen's own scaling, where that is another (GNOME at 133%, which makes the picture smaller itself). */
  screenScale?: number;
}
/** What a picture is drawn for. */
export type Scaling = Pick<Picture, 'scale' | 'screenScale'>;

/** A length in the screen's own units as its pixels, rounded exactly as the display helper rounds it (panel/wayland.c pixels(), panel/x11.c to_pixels()). */
export function pixels(units: number, scale: number): number {
  return Math.floor((units * Math.round(scale * 120) + 60) / 120);
}

/**
 * A page's controls where they are in the picture, at its pixels: the page's
 * canvas fitted into the deck's area, centred — one to one unless the page was
 * made for another size — so every face is drawn at the pixels it is shown at.
 */
export function placedGeometry(page: DeckGeometry, place: PlaceDef, frame: Frame, picture: Picture): DeckGeometry {
  const canvas = page.canvas ?? { width: 0, height: 0 };
  const { room } = deckBox(place, frame);
  const fit = canvas.width > 0 && canvas.height > 0 ? Math.min(place.size.width / canvas.width, place.size.height / canvas.height) : 1;
  // From the deck's own edge, which is at a whole pixel.
  const left = pixels(room.left, picture.scale) + (frame.padding + (place.size.width - canvas.width * fit) / 2) * picture.scale;
  const top = pixels(room.top, picture.scale) + (frame.padding + stripOf(frame) + (place.size.height - canvas.height * fit) / 2) * picture.scale;
  const scale = fit * picture.scale;
  const keys = drawnAt(page.keys, left, top, scale);
  // Its outline: one of the page's units, in whole pixels — on its small keys, the share of a key that a touchscreen deck's is.
  const outline = Math.max(1, Math.round(scale));
  return { ...page, canvas: { width: picture.width, height: picture.height }, iconSize: keys[0]?.width ?? null, iconHeight: keys[0]?.height ?? null, keys, scale, outline };
}
