/**
 * What a deck's controls look like, as the control socket reports it
 * Built from the library's CONTROLS array, so no
 * model is hardcoded here: the positions come from the device.
 */

/** The parts of a control definition this reads. Narrower than the library type on purpose. */
export interface RawControl {
  type: string;
  index?: number;
  row?: number;
  column?: number;
  feedbackType?: string;
  pixelSize?: { width: number; height: number };
  columnSpan?: number;
  rowSpan?: number;
}

export interface GeometrySource {
  MODEL?: string;
  PRODUCT_NAME?: string;
  CONTROLS?: ReadonlyArray<RawControl>;
}

/**
 * The shapes a control can have (src/shapes.ts): a Stream Deck's keys and
 * every control from before custom layouts are 'square'.
 */
export type ControlShape = 'square' | 'rectangle' | 'round' | 'hexagon';

export interface KeyPosition {
  /**
   * The control's id: what the config's `buttons`, the socket and the session
   * name it by. A Stream Deck's key 7 is "7" (src/devices.ts).
   */
  id: string;
  /** A Stream Deck key's index in the library; a virtual deck's controls have none. */
  index: number;
  row: number;
  column: number;
  /**
   * Where the control sits and how big it is, in the geometry's `units`: for a
   * Stream Deck, cells of its key grid (x is the column, y the row, 1 × 1).
   * The editor's positioned grid draws from these.
   */
  x: number;
  y: number;
  w: number;
  h: number;
  shape: ControlShape;
  /** A rectangle's corner radius, in the geometry's units; absent for square corners. */
  radius?: number;
  /**
   * Its place in the panel's own order, where the later is on top of an
   * overlap (src/hit-test.ts); keys themselves are in reading order. Absent
   * on a Stream Deck, whose keys never overlap.
   */
  z?: number;
  /** 'lcd' keys have a screen; 'rgb' and 'none' do not. */
  feedback: string;
  /** A virtual deck's slider or dial (src/value-controls.ts); absent on a button, and on every Stream Deck key. */
  kind?: 'slider' | 'dial';
  /** A slider's direction and touch, as its panel says; absent: vertical, Drag only. */
  direction?: 'vertical' | 'horizontal';
  touch?: 'drag' | 'jump';
  /** An 'lcd' key's screen in pixels, as the library gives it — not always square (a Studio's are 144×112). */
  width?: number;
  height?: number;
}

/**
 * Names the library gives two different products, so it cannot tell them apart
 * (see `MODEL_NAMES` in
 * `@elgato-stream-deck/core/dist/id.js`: both `original` and `originalv2` are
 * "Stream Deck"). Only ambiguous models are listed; every other model keeps the
 * library's own name, so a deck this table has never heard of is unaffected and
 * nothing here is load-bearing for behaviour — geometry still comes from
 * CONTROLS.
 */
const AMBIGUOUS_MODEL_NAMES: Record<string, string> = {
  original: 'Stream Deck Original',
  originalv2: 'Stream Deck Original V2',
};

export function productNameFor(model: string, libraryName: unknown): string {
  return AMBIGUOUS_MODEL_NAMES[model] ?? String(libraryName ?? model ?? 'unknown');
}

export interface DeckGeometry {
  /** The library's model id, e.g. "xl". */
  model: string;
  /** e.g. "Stream Deck XL". */
  productName: string;
  keyCount: number;
  /** What a control's x, y, w and h count: 'cells' of a key grid (a Stream Deck), or 'pixels' of a virtual deck's canvas. */
  units: 'cells' | 'pixels';
  /** A virtual deck's canvas, in pixels; absent on a Stream Deck. */
  canvas?: { width: number; height: number };
  /**
   * How many pixels one unit of the page's canvas is drawn at: a placed deck's
   * (src/deck-place.ts), or that of one drawn at other pixels than it is laid
   * out in (geometryAt). A label, counted in pixels, is drawn that much larger.
   * Absent: 1.
   */
  scale?: number;
  /** With `scale`: how wide a key's outline is, in pixels drawn. Absent: render.ts's OUTLINE_PX. */
  outline?: number;
  /** Width in pixels of the keys' screens, or null if no key has one. Each key's own size is in `keys`. */
  iconSize: number | null;
  /** Height in pixels of the keys' screens, or null: differs from iconSize where they are not square. */
  iconHeight?: number | null;
  /** Rows and columns covering every control, spans included. */
  rows: number;
  columns: number;
  keys: KeyPosition[];
  /** Controls that are not buttons (encoders, LCD segments), as the library describes them. */
  unsupported: Array<Record<string, unknown>>;
}

export function geometryOf(source: GeometrySource): DeckGeometry {
  const controls = source.CONTROLS ?? [];
  const keys: KeyPosition[] = [];
  const unsupported: Array<Record<string, unknown>> = [];
  let rows = 0;
  let columns = 0;
  let iconSize: number | null = null;
  let iconHeight: number | null = null;

  for (const control of controls) {
    const row = control.row ?? 0;
    const column = control.column ?? 0;
    rows = Math.max(rows, row + (control.rowSpan ?? 1));
    columns = Math.max(columns, column + (control.columnSpan ?? 1));

    if (control.type === 'button' && typeof control.index === 'number') {
      const feedback = control.feedbackType ?? 'none';
      const screen = feedback === 'lcd' && control.pixelSize && control.pixelSize.width > 0 && control.pixelSize.height > 0 ? control.pixelSize : null;
      const place = { id: String(control.index), index: control.index, row, column, x: column, y: row, w: 1, h: 1, shape: 'square' as const, feedback };
      keys.push(screen ? { ...place, width: screen.width, height: screen.height } : place);
      if (iconSize === null && screen) {
        iconSize = screen.width;
        iconHeight = screen.height;
      }
      continue;
    }

    const entry: Record<string, unknown> = { type: control.type, row, column };
    if (typeof control.index === 'number') entry.index = control.index;
    if (control.columnSpan !== undefined) entry.columnSpan = control.columnSpan;
    if (control.rowSpan !== undefined) entry.rowSpan = control.rowSpan;
    unsupported.push(entry);
  }

  keys.sort((a, b) => a.index - b.index);
  return {
    model: String(source.MODEL ?? 'unknown'),
    productName: productNameFor(String(source.MODEL ?? ''), source.PRODUCT_NAME),
    keyCount: keys.length > 0 ? keys[keys.length - 1].index + 1 : 0,
    units: 'cells',
    iconSize,
    iconHeight,
    rows,
    columns,
    keys,
    unsupported,
  };
}

/**
 * A virtual deck's geometry, from its panel (types.ts PanelDef): the controls
 * are what the layout says, in reading order — top to bottom, then left to
 * right — and each has a screen of its own size. Rows and columns are the
 * distinct tops and lefts, so a preset's grid reads as one; the editor's
 * grid uses them until it draws positioned controls (stage 1, S4).
 */
export interface PanelSource {
  /** What made it (types.ts PanelDef): anything but "free" is a fixed grid, whose keys have rounded corners. */
  preset?: string;
  size: { width: number; height: number };
  controls: ReadonlyArray<{ id: string; x: number; y: number; w: number; h: number; shape?: ControlShape; radius?: number; kind?: 'slider' | 'dial'; direction?: 'vertical' | 'horizontal'; touch?: 'drag' | 'jump' }>;
}

/**
 * A grid key's corners on a virtual deck, as a share of its side: 16 px on a
 * 72 px key. A Stream Deck's own keys are slightly rounded, so a grid's are
 * too. A custom page's controls keep the shape each was given.
 */
export const KEY_CORNER = 2 / 9;

/** A fixed grid's key with no shape of its own: a rectangle with rounded corners. */
function gridKey(c: PanelSource['controls'][number]): PanelSource['controls'][number] {
  const plain = (c.shape === undefined || c.shape === 'square') && c.radius === undefined && c.kind === undefined;
  return plain ? { ...c, shape: 'rectangle', radius: Math.min(c.w, c.h) * KEY_CORNER } : c;
}

export function geometryOfPanel(panel: PanelSource | undefined, productName: string): DeckGeometry {
  const custom = panel?.preset === 'free';
  const controls = (panel?.controls ?? []).map((c, z) => ({ c: custom ? c : gridKey(c), z })).sort((a, b) => a.c.y - b.c.y || a.c.x - b.c.x);
  const tops = [...new Set(controls.map(({ c }) => c.y))].sort((a, b) => a - b);
  const lefts = [...new Set(controls.map(({ c }) => c.x))].sort((a, b) => a - b);
  const keys: KeyPosition[] = controls.map(({ c, z }, index) => ({
    id: c.id,
    index,
    row: tops.indexOf(c.y),
    column: lefts.indexOf(c.x),
    x: c.x,
    y: c.y,
    w: c.w,
    h: c.h,
    shape: c.shape ?? 'square',
    ...(c.radius ? { radius: c.radius } : {}),
    z,
    feedback: 'lcd',
    ...(c.kind ? { kind: c.kind } : {}),
    ...(c.kind === 'slider' && c.direction ? { direction: c.direction } : {}),
    ...(c.kind === 'slider' && c.touch ? { touch: c.touch } : {}),
    width: Math.max(1, Math.round(c.w)),
    height: Math.max(1, Math.round(c.h)),
  }));
  const first = keys[0];
  return {
    model: 'virtual',
    productName,
    keyCount: keys.length,
    units: 'pixels',
    canvas: panel ? { width: panel.size.width, height: panel.size.height } : { width: 0, height: 0 },
    iconSize: first?.width ?? null,
    iconHeight: first?.height ?? null,
    rows: tops.length,
    columns: lefts.length,
    keys,
    unsupported: [],
  };
}

/** A page's controls in the pixels they are drawn at: `scale` to a unit, the page's corner at left, top. */
export function drawnAt(keys: KeyPosition[], left: number, top: number, scale: number): KeyPosition[] {
  return keys.map((k) => {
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
}

/**
 * A deck that fills its screen, where the display helper gives the screen's own
 * pixels and they are not what the page is laid out in (panel/panel.c, "pixels":
 * GNOME): the page fitted into them, centred, as the helper fits one, so every
 * face is drawn at the pixels it is shown at. outlinePx: a key's outline, in the
 * page's pixels.
 */
export function geometryAt(page: DeckGeometry, pixels: { width: number; height: number }, outlinePx: number): DeckGeometry {
  const canvas = page.canvas ?? { width: 0, height: 0 };
  if (canvas.width <= 0 || canvas.height <= 0 || (canvas.width === pixels.width && canvas.height === pixels.height)) return page;
  const scale = Math.min(pixels.width / canvas.width, pixels.height / canvas.height);
  const keys = drawnAt(page.keys, (pixels.width - canvas.width * scale) / 2, (pixels.height - canvas.height * scale) / 2, scale);
  return { ...page, canvas: { ...pixels }, iconSize: keys[0]?.width ?? null, iconHeight: keys[0]?.height ?? null, keys, scale, outline: Math.max(1, Math.round(outlinePx * scale)) };
}
