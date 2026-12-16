import type { PageBackgroundDef } from './types.js';

/**
 * A page's background as it is drawn (types.ts PageBackgroundDef), every
 * field filled in. Import-free: the daemon's renderer (page-background.ts)
 * and the editor's both read a background through this.
 */
export interface ShownBackground {
  color: string;
  /** Repeated over the whole page: `builtin:<name>` or a path. One layer with the image, so never both. */
  texture: string | null;
  image: string | null;
  fit: 'fill' | 'fit' | 'tile';
  opacity: number;
}

export function backgroundOf(bg: PageBackgroundDef | undefined): ShownBackground {
  return {
    color: bg?.color ?? '#000000',
    texture: bg?.texture ?? null,
    image: bg?.image ?? null,
    fit: bg?.fit ?? 'fill',
    opacity: bg?.opacity ?? 100,
  };
}

/** The picture over the colour, texture or image, and whether it is repeated at its own size; null when there is none. */
export function pictureOf(b: ShownBackground): { source: string; tiled: boolean } | null {
  const source = b.texture ?? b.image;
  return source === null ? null : { source, tiled: b.texture !== null || b.fit === 'tile' };
}

/**
 * Black, opaque, no picture: what every page had before backgrounds, and a new
 * page has. The daemon sends nothing for it beyond the canvas frame, so the
 * display helper keeps today's opaque buffer.
 */
export function isPlainBlack(bg: PageBackgroundDef | undefined): boolean {
  const b = backgroundOf(bg);
  return pictureOf(b) === null && b.opacity === 100 && b.color.toLowerCase() === '#000000';
}
