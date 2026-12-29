/**
 * The frames the daemon sends deckhand-panel on its stdin (panel/panel.c has
 * the whole protocol): u32 length of what follows, u8 type, then the body,
 * little-endian. Pure, so the tests encode exactly what the daemon does.
 */

/** A frame's first five bytes: the length of what follows them, and the type. */
function frameHead(type: string, bodyLength: number): Buffer {
  const head = Buffer.alloc(5);
  head.writeUInt32LE(bodyLength + 1, 0);
  head.write(type, 4, 'latin1');
  return head;
}

function frame(type: string, body: Buffer): Buffer {
  return Buffer.concat([frameHead(type, body.length), body]);
}

/** The panel's canvas: its size in its own units and its background. Clears the screen. */
export function canvasFrame(width: number, height: number, background: [number, number, number] = [0, 0, 0]): Buffer {
  const body = Buffer.alloc(11);
  body.writeUInt32LE(width, 0);
  body.writeUInt32LE(height, 4);
  body[8] = background[0];
  body[9] = background[1];
  body[10] = background[2];
  return frame('K', body);
}

/**
 * A page's background, over the whole screen (panel.c's 'G'): a colour and the
 * layer's opacity (0–255), and optionally a picture of it at the screen's size,
 * RGBA, the colour and image already combined at that opacity. Repaints the
 * screen, so every key is sent after it; replaced by the next canvas frame.
 */
export function groundFrame(color: [number, number, number], alpha: number, picture?: { width: number; height: number; rgba: Buffer }): Buffer {
  const head = Buffer.alloc(12);
  head[0] = color[0];
  head[1] = color[1];
  head[2] = color[2];
  head[3] = Math.max(0, Math.min(255, Math.round(alpha)));
  if (picture && picture.rgba.length !== picture.width * picture.height * 4) {
    throw new Error(`a background of ${picture.width}×${picture.height} needs ${picture.width * picture.height * 4} bytes, not ${picture.rgba.length}`);
  }
  head.writeUInt32LE(picture?.width ?? 0, 4);
  head.writeUInt32LE(picture?.height ?? 0, 8);
  return picture ? Buffer.concat([frameHead('G', head.length + picture.rgba.length), head, picture.rgba]) : frame('G', head);
}

/** One key's image, RGBA, at its place on the canvas. */
export function imageFrame(x: number, y: number, width: number, height: number, rgba: Buffer): Buffer {
  return Buffer.concat(imageFrameParts(x, y, width, height, rgba));
}

/**
 * imageFrame() as two chunks to write one after the other: its 21-byte head,
 * and the pixels themselves, not copied. What the driver sends: a copy of
 * every key's pixels on every draw — two, by concatenation — was garbage
 * enough to hold the daemon's memory ~60 MB higher on a panel whose output
 * keeps going away, as each time it comes back every key is drawn again (a
 * probe of 1,200 cycles, 24 keys of 211 px: a plateau of 180 MB, against 118).
 */
export function imageFrameParts(x: number, y: number, width: number, height: number, rgba: Buffer): [Buffer, Buffer] {
  if (rgba.length !== width * height * 4) throw new Error(`an image of ${width}×${height} needs ${width * height * 4} bytes, not ${rgba.length}`);
  const place = Buffer.alloc(16);
  place.writeInt32LE(Math.round(x), 0);
  place.writeInt32LE(Math.round(y), 4);
  place.writeUInt32LE(width, 8);
  place.writeUInt32LE(height, 12);
  return [Buffer.concat([frameHead('I', place.length + rgba.length), place]), rgba];
}

/** How bright the helper draws everything after this, a percent; 0 is pure black. */
export const brightnessFrame = (percent: number): Buffer => frame('B', Buffer.from([Math.max(0, Math.min(100, Math.round(percent)))]));
export const clearFrame = (): Buffer => frame('C', Buffer.alloc(0));

/** Follow a contact: report its movement until it lifts (panel.c's 'M') — one on a slider or dial. */
export function followFrame(contact: number): Buffer {
  const body = Buffer.alloc(4);
  body.writeUInt32LE(contact >>> 0, 0);
  return frame('M', body);
}
/** Where a placed deck is (src/deck-place.ts placeText): moves or resizes it while it is shown. */
export const placeFrame = (place: string): Buffer => frame('P', Buffer.from(place, 'latin1'));
/** Show nothing new until it is let go: what is sent between the two is seen at once. */
export const holdFrame = (on: boolean): Buffer => frame('H', Buffer.from([on ? 1 : 0]));
/** The session is locked, or no longer: through X11 a placed deck keeps its place meanwhile (panel/x11.c). */
export const lockFrame = (on: boolean): Buffer => frame('L', Buffer.from([on ? 1 : 0]));
/** A placed deck's surface made on an output, above what is shown there; '' takes it down. */
export const whereFrame = (output: string): Buffer => frame('W', Buffer.from(output, 'latin1'));

/** The placing overlay's dimming: a colour and its opacity, 0–255. */
export const dimFrame = (color: [number, number, number], alpha: number): Buffer => frame('D', Buffer.from([...color, alpha]));

/** A picture for the placing overlay, RGBA, kept under `id` until another: shown by arrangeFrame(). Two chunks, the pixels not copied. */
export function spriteFrameParts(id: number, width: number, height: number, rgba: Buffer): [Buffer, Buffer] {
  if (rgba.length !== width * height * 4) throw new Error(`a picture of ${width}×${height} needs ${width * height * 4} bytes, not ${rgba.length}`);
  const head = Buffer.alloc(9);
  head[0] = id;
  head.writeUInt32LE(width, 1);
  head.writeUInt32LE(height, 5);
  return [Buffer.concat([frameHead('S', head.length + rgba.length), head]), rgba];
}

export interface Arranged {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What the placing overlay shows, bottom first, in its pixels: these pictures, there, at those sizes, and no other. */
export function arrangeFrame(entries: ReadonlyArray<Arranged>): Buffer {
  const body = Buffer.alloc(entries.length * 17);
  entries.forEach((e, i) => {
    body[i * 17] = e.id;
    body.writeInt32LE(Math.round(e.x), i * 17 + 1);
    body.writeInt32LE(Math.round(e.y), i * 17 + 5);
    body.writeUInt32LE(Math.max(1, Math.round(e.w)), i * 17 + 9);
    body.writeUInt32LE(Math.max(1, Math.round(e.h)), i * 17 + 13);
  });
  return frame('A', body);
}
export const quitFrame = (): Buffer => frame('Q', Buffer.alloc(0));

/**
 * The touch devices to read: mode 1 a deck (each grabbed; 't' the
 * touchscreen, whose contacts are reported, 's' a sibling only grabbed),
 * mode 2 pairing (each 't' read without a grab, the first touched named), 0
 * none. Replaces whatever was read before.
 */
export function touchFrame(mode: 0 | 1 | 2 | 3, entries: ReadonlyArray<readonly ['t' | 's', string]>): Buffer {
  const parts = [Buffer.from([mode])];
  for (const [role, path] of entries) parts.push(Buffer.from(role, 'latin1'), Buffer.from(path, 'utf8'), Buffer.from([0]));
  return frame('T', Buffer.concat(parts));
}
