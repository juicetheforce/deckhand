import type { DeckGeometry } from './geometry.js';
import type { FrameDef, PlaceDef } from './types.js';

/**
 * A virtual deck placed on a screen it does not fill (types.ts PlaceDef): its
 * sizes, and where its controls are in the picture of it. Imports no code, so
 * the editor can use it; what it looks like is drawn in deck-frame.ts.
 *
 * **The stored size is the page's area**, without padding or shadow: a change
 * to the frame never touches a page. The deck's outside is that and its
 * padding; the border is drawn inside the padding, at the edge. Around it is
 * the room its shadow needs. All in the screen's own units; drawn at the
 * screen's real pixels, `scale` of them to a unit.
 */

export interface Frame {
  border: { width: number; color: string } | null;
  radius: number;
  padding: number;
  shadow: boolean;
}

/** What a deck has unless its config says otherwise. */
export const FRAME_DEFAULTS: Frame = { border: { width: 1, color: '#3a4066' }, radius: 16, padding: 12, shadow: true };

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
  };
}

/** A placed deck in the screen's own units: its outside, and the room around it for its shadow. */
export interface DeckBox {
  width: number;
  height: number;
  room: { left: number; top: number; right: number; bottom: number };
}

export function deckBox(place: PlaceDef, frame: Frame): DeckBox {
  const { down, blur } = SHADOW;
  return {
    width: place.size.width + 2 * frame.padding,
    height: place.size.height + 2 * frame.padding,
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
  /** Pixels to one of the screen's own units. */
  scale: number;
}

/** A length in the screen's own units as its pixels, rounded exactly as the display helper rounds it (panel/wayland.c pixels()). */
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
  const top = pixels(room.top, picture.scale) + (frame.padding + (place.size.height - canvas.height * fit) / 2) * picture.scale;
  const scale = fit * picture.scale;
  const keys = page.keys.map((k) => {
    const w = Math.max(1, Math.round(k.w * scale));
    const h = Math.max(1, Math.round(k.h * scale));
    return {
      ...k,
      x: Math.round(left + k.x * scale),
      y: Math.round(top + k.y * scale),
      w,
      h,
      width: w,
      height: h,
      ...(k.radius ? { radius: k.radius * scale } : {}),
    };
  });
  return { ...page, canvas: { width: picture.width, height: picture.height }, iconSize: keys[0]?.width ?? null, iconHeight: keys[0]?.height ?? null, keys, scale };
}
