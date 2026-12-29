import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import { around, deckBox, frameOf, pixels, type Frame, type Scaling } from '../deck-place.js';
import { largestKey, mmPerUnit } from '../panel-presets.js';
import { against, boxOf, deskAt, drawnOut, fingerReach, HANDLE_REACH, HANDLES, inRoomOf, keepsOf, kept, moved, onDesktop, overlap, pick, placeFrom, relisted, resized, roomStart, shrunk, type Box, type Desk, type Handle, type Keeps } from '../placing.js';
import { bar, dashes, drawHint, EDGE, ghost, guide, handle, HANDLE_SIZE, NAME, nameText, newBar, sizeTag, tag, TINT, type Bar, type Button, type Drawn, type NewBar, type Panel } from '../placing-art.js';
import type { PanelDef, PlaceDef, VirtualDeckDef } from '../types.js';
import { arrangeFrame, dimFrame, quitFrame, spriteFrameParts, type Arranged } from './panel-frames.js';

/**
 * Placing decks: Reposition…, from the editor (scope: boards 31c, 31d). Every
 * placed deck that is on is placed in one go, and Done is for all of them.
 *
 * **Every screen a deck can go on gets an overlay**, a display helper of its
 * own (panel/panel.c, --overlay), and the decks are shown on them while their
 * own surfaces are taken down: a surface belongs to one screen, and moving it
 * there would end the press that is dragging it. The compositor leaves a press
 * with the overlay it began on, and goes on telling it positions past its edge,
 * so that overlay's positions say where the pointer is on any screen.
 *
 * **The mouse or a finger**, one at a time. A finger stays on the touchscreen it
 * is on, so it moves and resizes a deck there; to another screen takes the mouse.
 *
 * **A deck keeps working until it is picked up**: its session goes on drawing
 * it, live, and hands the picture here (PreviewDevice). It is stretched while it
 * changes size or comes to a screen of another scaling, and drawn again at that
 * screen's real pixels as soon as it can be.
 *
 * **A deck whose screen is missing comes up on the main one.** Moved, it stays
 * where it is put; left alone, nothing is said of it, so it is still its own
 * screen's.
 *
 * **A deck being made** (Add a virtual deck…, boards 30c to 30e) is placed here
 * too, by itself (`create`): drawn out as a rectangle on the one screen chosen, or
 * a grid already there, bottom right, to be put on any. It has a bar of its own
 * beside it, with Cancel and Place, and no deck that exists is touched.
 *
 * **On GNOME an overlay is a window through X11** (panel/x11.c), which differs in
 * three things. It never has the keyboard, so Esc is the editor's to take, whose
 * window keeps it, and to the daemon that is the one who asked going away. It says
 * where the pointer is a moment after it is there, not before. And where the room
 * starts on its screen is exact, so nothing is worked out from the pointer.
 *
 * Nothing here writes the config: it ends with the places of the decks that
 * were moved or resized, which the editor saves. It runs on the pointer's events,
 * with no timer but, through X11, a short one-shot as it starts and as it ends,
 * and is over on Done, Esc, the one who asked going away, a lock, or a change of
 * screens.
 */

/** A screen that can be placed on. */
export interface PlacingScreen {
  connector: string;
  /** What recognises it (src/screens.ts). */
  key: string;
  /** What it is called (src/screen-name.ts): among the others, and by itself. */
  name: string;
  ownName: string;
  builtIn: boolean;
  widthMm: number;
  heightMm: number;
}

/** The deck, drawn live for wherever it is being put instead of by its own helper. */
export interface PreviewDevice {
  /** Draw it for a place and a scaling: handed to the sink once its whole page is. */
  previewAt(virtual: VirtualDeckDef, scaling: Scaling): void;
  /** The layout of the page it shows. */
  shownPanel(): PanelDef | undefined;
  /** Its helper is gone, so it cannot be drawn any more. */
  readonly gone: Promise<void>;
}

/** Where a deck was put (control/protocol.ts PlaceReply). */
export interface PlacedOn {
  deck: string;
  output: string;
  place: PlaceDef;
  /** It lies over a deck listed after it, so it has to be listed last. */
  onTop?: true;
}

export interface PlacingOptions {
  /** The decks to place, in the config's order. */
  decks: Array<{ id: string; virtual: VirtualDeckDef }>;
  screens: PlacingScreen[];
  /** The display helper. */
  bin: string;
  /** Bring a deck up to be drawn here, on this screen at this place if it is not shown; null when it cannot be. */
  bring: (id: string, virtual: VirtualDeckDef, sink: (picture: Drawn, scale: number) => void) => Promise<PreviewDevice | null>;
  /** The one deck in `decks` does not exist yet, and the first screen is the one chosen for it: already there, or drawn out on it. */
  create?: { name: string; drawOut: boolean };
}

/** How many decks can be placed at once: each has three pictures of its own, and a picture's id is one byte. */
export const MOST_DECKS = 82;

export class PlacingError extends Error {
  constructor(
    readonly code: 'cancelled' | 'unplaceable' | 'action_failed',
    message: string,
  ) {
    super(message);
  }
}

const READY_MS = 5000;
const QUIT_MS = 2000;
/** How long the overlays are given to say which of them the pointer is on, through X11: about 0.3 s after they are there. */
const POINTER_MS = 1000;
/** Through X11 a window is seen a frame or two after its program has drawn it: the overlays stay this much longer, or for a moment there would be neither. */
const SEEN_MS = 150;
/** Board 31c: every screen dims. */
const DIM: [[number, number, number], number] = [[6, 8, 18], Math.round(0.55 * 255)];
/** The mouse's contact, as the helper numbers them (panel/wayland.c POINTER_CONTACT): any other is a finger. */
const MOUSE = 9000;
/** How far a press goes before it is a drag: a click on a deck, and a hand that shakes, move nothing. In units, and a finger's in millimetres. */
const DRAG = 4;
const FINGER_DRAG_MM = 2;
/** How much past Done's edges a finger still presses it. */
const FINGER_ROOM = 8;
/** A new deck's gap from the bottom right of its screen's room. */
export const NEW_DECK_OFFSET = { x: 24, y: 24 };
/** The bar's distance from the top of its screen's room. */
const BAR_TOP = 12;

/** The pictures every deck shares; each deck's own come after them (Item.id), up to 253. */
const ID = { edge: 0, handle: 1, was: 2, taskbar: 3, screenEdge: 4, across: 5, down: 6, bar: 7, topBar: 254 } as const;
/** And a deck being drawn out: its fill, its edges while it is drawn, and its name. No other deck is there, so these are past one deck's own. */
const DRAWN = { tint: 20, across: 21, down: 22, name: 23 } as const;

/** One deck being placed. */
class Item {
  readonly frame: Frame;
  readonly place: PlaceDef;
  device: PreviewDevice | null = null;
  /** Where it was, when its screen is there to be placed on. */
  readonly was: { desk: Overlay; box: Box } | null;
  box: Box;
  /** The size it had or was given, kept while it is over a screen too small for it. */
  size: { w: number; h: number };
  /** It was dragged or resized: what Done saves, and only that. */
  touched = false;
  picture: { drawn: Drawn; scale: number } | null = null;
  asked = '';
  drawing = false;

  constructor(
    readonly deck: string,
    readonly virtual: VirtualDeckDef,
    private readonly n: number,
    public desk: Overlay,
    atHome: boolean,
  ) {
    this.frame = frameOf(virtual.frame);
    this.place = virtual.place!;
    this.box = boxOf(this.place, this.frame, desk.room);
    this.was = atHome ? { desk, box: { ...this.box } } : null;
    this.size = { w: this.box.w, h: this.box.h };
  }

  /** Its own pictures' ids. */
  id(which: 'deck' | 'ghost' | 'size'): number {
    return ID.bar + 1 + 3 * this.n + { deck: 0, ghost: 1, size: 2 }[which];
  }

  keeps(): Keeps {
    const panel = this.device?.shownPanel();
    return panel ? keepsOf(panel) : null;
  }

  /** On its screen, at the size it had, or the largest its page's rule gives that fits. */
  fit(): void {
    const { w, h } = shrunk(this.size, this.keeps(), this.frame, this.desk.room);
    this.box = kept({ ...this.box, w, h }, this.desk.room);
  }

  moved(): boolean {
    return !this.was || this.desk !== this.was.desk || JSON.stringify(this.box) !== JSON.stringify(this.was.box);
  }

  /** Where it is now, as the config has it. */
  target(): { output: string; place: PlaceDef } {
    const { info } = this.desk;
    return { output: info.connector, place: { ...this.place, screen: info.key, screenName: info.ownName, ...placeFrom(this.box, this.frame, this.desk.room) } };
  }
}

interface Contact {
  overlay: Overlay;
  id: number;
  /** Where it began, and whether it has gone far enough since to be a drag. */
  from: { x: number; y: number };
  begun: boolean;
  does:
    | { kind: 'move'; item: Item; grab: { x: number; y: number } }
    | { kind: 'resize'; item: Item; handle: Handle; from: Box; off: { x: number; y: number }; keeps: Keeps }
    /** A new deck's rectangle: there once the press has gone far enough to be one. */
    | { kind: 'draw'; item: Item | null }
    | { kind: 'done' }
    | { kind: 'cancel' };
}

/** One screen's overlay: its helper, and where its room is. */
class Overlay implements Desk {
  connector: string;
  screen: Box = { x: 0, y: 0, w: 0, h: 0 };
  room = { w: 0, h: 0 };
  start = { x: 0, y: 0 };
  scale = 1;
  /** Its screen's own scaling, where that is not what it is drawn at (deck-place.ts, Picture). */
  screenScale: number | undefined;
  mm: number | null = null;
  /** A window through X11: on GNOME. */
  x11 = false;
  /** The pointer's place on the whole screen, if it was there as the overlay came. */
  private seen: { x: number; y: number } | null = null;
  pointerHere = false;
  /** Once the pointer has been on it. */
  readonly pointed: Promise<void>;
  private sayPointed!: () => void;
  onEvent: (event: { ev: string } & Record<string, unknown>) => void = () => undefined;
  /** The pictures that change, as it has been given them. */
  private sent = new Map<number, Drawn>();
  private last = '';
  readonly gone: Promise<void>;
  private exited = false;

  private constructor(
    readonly info: PlacingScreen,
    private readonly proc: ChildProcessWithoutNullStreams,
  ) {
    this.connector = info.connector;
    this.pointed = new Promise((resolve) => (this.sayPointed = resolve));
    proc.stdin.on('error', () => {});
    this.gone = new Promise((resolve) => proc.on('exit', () => { this.exited = true; resolve(); }));
  }

  static start(bin: string, info: PlacingScreen, keyboard: boolean): Promise<Overlay | 'unplaceable' | null> {
    return new Promise((resolve) => {
      const proc = spawn(bin, ['--output', info.connector, '--overlay', ...(keyboard ? ['--keyboard'] : [])], { stdio: ['pipe', 'pipe', 'pipe'] });
      const overlay = new Overlay(info, proc);
      let settled = false;
      const settle = (value: Overlay | 'unplaceable' | null, why?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        if (value === null) {
          console.error(`[virtual] placing on ${info.connector}: ${why}`);
          proc.kill('SIGTERM');
        }
        resolve(value);
      };
      const deadline = setTimeout(() => settle(null, `the overlay did not appear within ${READY_MS / 1000} s`), READY_MS);
      proc.on('error', (err) => settle(null, err.message));
      proc.on('exit', (code) => settle(null, `the overlay exited (${code})`));
      proc.stderr.on('data', (chunk: Buffer) => console.error(`[virtual] placing on ${info.connector}: ${chunk.toString().trim()}`));
      // One reader from the first line to the last: what the pointer says comes before "ready", and right after it.
      readline.createInterface({ input: proc.stdout }).on('line', (line) => {
        let event: ({ ev: string } & Record<string, unknown>) | null;
        try {
          event = JSON.parse(line);
        } catch {
          return;
        }
        if (!event) return;
        if (event.ev === 'ready') overlay.take(event);
        if (event.ev === 'enter') overlay.entered(event);
        if (event.ev === 'ready') settle(overlay);
        else if (event.ev === 'unplaceable') settle('unplaceable');
        else if (event.ev === 'error' && !settled) settle(null, String(event.message));
        overlay.onEvent(event);
      });
    });
  }

  private take(event: Record<string, unknown>): void {
    const [x, y, w, h] = event.screen as number[];
    const [rw, rh] = event.room as number[];
    this.screen = { x, y, w, h };
    this.room = { w: rw, h: rh };
    // Where the desktop says the room starts; 0, 0 where it does not, until the pointer tells (entered).
    const [sx, sy] = (event.start as number[] | undefined) ?? [0, 0];
    this.start = { x: Math.max(0, Math.min(sx, w - rw)), y: Math.max(0, Math.min(sy, h - rh)) };
    this.scale = Number(event.scale);
    this.screenScale = event.screenScale === undefined ? undefined : Number(event.screenScale);
    this.x11 = event.surface === 'x11-window';
    this.mm = mmPerUnit({ width: w, height: h, widthMm: this.info.widthMm, heightMm: this.info.heightMm });
    this.sent.clear();
    this.last = '';
  }

  private entered(event: Record<string, unknown>): void {
    const at = { x: Number(event.x), y: Number(event.y) };
    this.pointerHere = true;
    this.sayPointed();
    if (event.dimmed) {
      this.seen = at;
      return;
    }
    // The first time only: later, the pointer has moved between the two.
    if (this.seen && this.room.w > 0) this.start = roomStart(this, this.seen, at);
    this.seen = null;
  }

  write(chunk: Buffer): void {
    if (!this.exited && !this.proc.stdin.writableEnded) this.proc.stdin.write(chunk);
  }

  picture(id: number, d: Drawn): void {
    for (const part of spriteFrameParts(id, d.width, d.height, d.rgba)) this.write(part);
    this.last = '';
  }

  /** A picture that changes, given only when it is another. */
  now(id: number, d: Drawn): void {
    if (this.sent.get(id) === d) return;
    this.sent.set(id, d);
    this.picture(id, d);
  }

  arrange(entries: Arranged[]): void {
    const text = JSON.stringify(entries);
    if (text === this.last) return;
    this.last = text;
    this.write(arrangeFrame(entries));
  }

  async quit(): Promise<void> {
    if (this.exited) return;
    this.write(quitFrame());
    this.proc.stdin.end();
    const deadline = setTimeout(() => this.proc.kill('SIGTERM'), QUIT_MS);
    await this.gone;
    clearTimeout(deadline);
  }
}

/** The labels on one screen, at its scaling: how large they are. */
interface Labels {
  was: Drawn;
  taskbar: Drawn;
  screenEdge: Drawn;
  /** GNOME's own word for the one along the top; another there is its dock. */
  topBar: Drawn | null;
}

/** The pictures that are the same throughout, for one screen's scaling. */
async function furnish(overlay: Overlay): Promise<Labels> {
  const s = overlay.scale;
  const [grip, was, taskbar, screenEdge, across, down, topBar] = await Promise.all([
    handle(s), tag('Where it was', s), tag(overlay.x11 ? 'Dock' : 'Taskbar', s), tag('Screen edge', s), guide(overlay.room.w, 'x', s), guide(overlay.room.h, 'y', s),
    overlay.x11 ? tag('Top bar', s) : null,
  ]);
  overlay.picture(ID.edge, EDGE);
  overlay.picture(ID.handle, grip);
  overlay.picture(ID.was, was);
  overlay.picture(ID.taskbar, taskbar);
  overlay.picture(ID.screenEdge, screenEdge);
  overlay.picture(ID.across, across);
  overlay.picture(ID.down, down);
  if (topBar) overlay.picture(ID.topBar, topBar);
  return { was, taskbar, screenEdge, topBar };
}

export class Placing {
  private overlays: Overlay[] = [];
  private labels = new Map<Overlay, Labels>();
  /** The decks, the one picked up last on top. */
  private items: Item[] = [];
  /** The one picked up last: its size is shown. */
  private active: Item | null = null;
  private contact: Contact | null = null;
  /** The bar with Done, on each screen that has it: the main one, and any a finger has touched, which cannot reach another. */
  private bars = new Map<Overlay, Bar>();
  private size: Panel | NewBar | null = null;
  /** What to do, along the top of the screen a deck is to be drawn out on, until it is. */
  private hint: Panel | null = null;
  /** A deck drawn out has its name shown over it, when that fits. */
  private name: Drawn | null = null;
  private sizeFor = '';
  private sizeDrawing = false;
  private over = false;
  private finish!: (result: PlacedOn[] | PlacingError) => void;
  /** The config's order, with the decks put down over one listed after them last. */
  order: string[];

  /** How many millimetres one unit of a screen is, where its size is known. */
  mmPerUnit(connector: string): number | null {
    return this.overlays.find((o) => o.connector === connector)?.mm ?? null;
  }

  constructor(private readonly options: PlacingOptions) {
    this.order = options.decks.map((d) => d.id);
  }

  /** Over, with nothing placed: Esc, the one who asked gone, a lock, the screens changed. */
  cancel(why: string): void {
    this.finish?.(new PlacingError('cancelled', why));
  }

  /** Where the decks that were moved or resized were put, in the order they were; rejects when it was given up. */
  async run(): Promise<PlacedOn[]> {
    const ended = new Promise<PlacedOn[] | PlacingError>((resolve) => (this.finish = resolve));
    const { screens, bin } = this.options;
    const started = await Promise.all(screens.map((s, i) => Overlay.start(bin, s, i === 0)));
    this.overlays = started.filter((o): o is Overlay => o instanceof Overlay);
    if (started.includes('unplaceable')) throw new PlacingError('unplaceable', 'this desktop cannot place a deck on a screen');
    const { create } = this.options;
    if (create && !(started[0] instanceof Overlay)) {
      // The screen chosen is not there to draw on: turned off in the desktop's settings, a closed laptop's.
      throw new PlacingError('action_failed', `nothing can be shown on ${screens[0].name}`);
    }
    if (this.overlays.length > 0 && !(started[0] instanceof Overlay) && !this.overlays[0].x11) {
      // The one for Esc is not there: a screen plugged in but turned off in the desktop's settings, a closed laptop's. Another has the keyboard. (Through X11 none does.)
      const [instead] = this.overlays.splice(0, 1);
      await instead.quit();
      const again = await Overlay.start(bin, instead.info, true);
      if (again instanceof Overlay) this.overlays.unshift(again);
    }
    if (this.overlays.length === 0) throw new PlacingError('action_failed', 'the placing overlay could not be shown on any screen');
    for (const overlay of this.overlays) {
      overlay.onEvent = (event) => this.onEvent(overlay, event);
      void overlay.gone.then(() => this.cancel(`the overlay on ${overlay.connector} went away`));
    }
    // The main screen: a laptop's own, else where the pointer is, else the first. The bar is there, and the decks whose screen is missing.
    const known = (create && this.overlays[0]) ?? this.overlays.find((o) => o.info.builtIn) ?? this.overlays.find((o) => o.pointerHere) ?? (this.overlays.length === 1 ? this.overlays[0] : undefined);
    for (const overlay of this.overlays) {
      overlay.write(dimFrame(...DIM));
      this.labels.set(overlay, await furnish(overlay));
    }
    const main = known ?? (await this.pointedAt(ended)) ?? this.overlays[0];
    if (create) await this.begin(main, create);
    else await this.showBar(main);
    if (!create) this.items = this.options.decks.map(({ id, virtual }, n) => {
      const place = virtual.place!;
      const alike = this.overlays.filter((o) => o.info.key === place.screen);
      const home = alike.length === 1 ? alike[0] : alike.find((o) => o.connector === virtual.output);
      return new Item(id, virtual, n, home ?? main, home !== undefined);
    });
    // Each is shown as it comes: one that does not holds up no other.
    for (const item of this.items) void this.bring(item);
    const result = await ended;
    this.over = true;
    if (result instanceof PlacingError) throw result;
    return result;
  }

  /** The overlay the pointer is on, as soon as one through X11 says so; null when none does, or it is over first. A layer surface has said it by the time it is there. */
  private async pointedAt(ended: Promise<unknown>): Promise<Overlay | null> {
    const asked = this.overlays.filter((o) => o.x11);
    if (asked.length === 0) return null;
    let deadline: NodeJS.Timeout | undefined;
    const none = new Promise<null>((resolve) => (deadline = setTimeout(() => resolve(null), POINTER_MS)));
    const at = await Promise.race([...asked.map((o) => o.pointed.then(() => o)), ended.then(() => null), none]);
    clearTimeout(deadline);
    return at;
  }

  /** A new deck: bottom right on the screen chosen, or, to be drawn out, nothing yet but what to do. */
  private async begin(main: Overlay, { name, drawOut }: { name: string; drawOut: boolean }): Promise<void> {
    if (drawOut) {
      this.hint = await drawHint(main.scale);
      main.picture(ID.bar, this.hint.picture);
      main.picture(DRAWN.tint, TINT);
      this.name = await nameText(name, main.scale);
      main.picture(DRAWN.name, this.name);
      return this.show();
    }
    this.active = this.newItem(main);
    this.items = [this.active];
  }

  private newItem(desk: Overlay): Item {
    const [{ id, virtual }] = this.options.decks;
    // One too large for the screen at the size asked for is the largest that fits, still in its corner.
    const frame = frameOf(virtual.frame);
    const place = virtual.place!;
    const { width, height } = deckBox(place, frame);
    const { w, h } = shrunk({ w: width, h: height }, virtual.panel ? keepsOf(virtual.panel) : null, frame, desk.room);
    const item = new Item(id, { ...virtual, place: { ...place, size: { width: w - around(frame).width, height: h - around(frame).height } } }, 0, desk, false);
    item.touched = true;
    return item;
  }

  private async bring(item: Item): Promise<void> {
    if (item.was) item.desk.picture(item.id('ghost'), await ghost(item.was.box.w, item.was.box.h, item.frame.radius, item.desk.scale));
    // Given up meanwhile: the deck still has its own surface, and nothing would give it back.
    if (this.over) return;
    const device = await this.options.bring(item.deck, { ...item.virtual, ...item.target() }, (drawn, scale) => {
      item.drawing = false;
      item.picture = { drawn, scale };
      this.show();
    });
    if (this.over) return;
    if (!device) return this.drop(item);
    item.device = device;
    void device.gone.then(() => this.drop(item));
    // Its page, and so what a resize keeps, is known now.
    item.fit();
    this.show();
  }

  /** A deck that cannot be drawn: the others go on being placed without it. */
  private drop(item: Item): void {
    if (this.over || !this.items.includes(item)) return;
    this.items = this.items.filter((other) => other !== item);
    if (this.active === item) this.active = null;
    if (this.contact && 'item' in this.contact.does && this.contact.does.item === item) this.contact = null;
    if (this.items.length === 0) return this.finish(new PlacingError('action_failed', 'no deck could be shown to be placed'));
    this.show();
  }

  private async showBar(overlay: Overlay): Promise<void> {
    if (this.bars.has(overlay)) return;
    const drawn = await bar(overlay.scale);
    overlay.picture(ID.bar, drawn.picture);
    this.bars.set(overlay, drawn);
    this.show();
  }

  /**
   * The dimming gone and the decks alone on the overlays — where they were, when
   * it was given up — until their own surfaces are there; then the overlays go.
   */
  async leave(settled: Promise<unknown>, givenUp: boolean): Promise<void> {
    this.over = true;
    // One whose screen is missing is shown on none once it is over, unless it was put on one.
    if (this.options.create?.drawOut) this.items = [];
    this.items = this.items.filter((item) => item.was || (item.touched && !givenUp));
    if (givenUp) for (const item of this.items) if (item.was) [item.desk, item.box] = [item.was.desk, item.was.box];
    for (const overlay of this.overlays) {
      overlay.write(dimFrame([0, 0, 0], 0));
      overlay.arrange(this.items.filter((item) => item.desk === overlay).flatMap((item) => this.deckEntry(item)));
    }
    let deadline: NodeJS.Timeout | undefined;
    await Promise.race([settled, new Promise((resolve) => (deadline = setTimeout(resolve, QUIT_MS)))]);
    clearTimeout(deadline);
    if (this.items.length > 0 && this.overlays.some((o) => o.x11)) await new Promise((resolve) => setTimeout(resolve, SEEN_MS));
    await Promise.all(this.overlays.map((o) => o.quit()));
  }

  /** What Done saves: where each deck moved or resized is now. One left alone is not named, so nothing of it changes. */
  private placed(): PlacedOn[] {
    const put = this.items.filter((item) => item.touched && item.moved());
    // A deck whose screen is missing, left alone, is on none of these.
    const there = new Map(this.items.filter((item) => item.was || item.touched).map((item) => [item.deck, item]));
    const over = (a: string, b: string) => {
      const [x, y] = [there.get(a), there.get(b)];
      return x !== undefined && y !== undefined && x.desk === y.desk && overlap(x.box, y.box);
    };
    const { order, last } = relisted(this.order, put.map((item) => item.deck), over);
    this.order = order;
    return put.map((item) => ({ deck: item.deck, ...item.target(), ...(last.has(item.deck) ? { onTop: true as const } : {}) }));
  }

  private onEvent(overlay: Overlay, event: { ev: string } & Record<string, unknown>): void {
    if (this.over) return;
    if (event.ev === 'esc') return this.cancel('Esc');
    // Its output went, or came back another size: what was worked out for it is wrong.
    if (event.ev === 'output-lost' || event.ev === 'ready') return this.cancel(`the screen on ${overlay.connector} changed`);
    if (event.ev === 'enter' && !event.dimmed && this.dropped?.desk === overlay) {
      // Let go over another screen: the same still pointer is now told its place in that screen's room, so where the room starts is known.
      const { at } = this.dropped;
      overlay.start = roomStart(overlay, { x: at.x - overlay.screen.x, y: at.y - overlay.screen.y }, { x: Number(event.x), y: Number(event.y) });
      this.dropped = null;
      return this.show();
    }
    if (event.ev !== 'touch') return;
    const id = Number(event.contact);
    if (event.edge === 'up') {
      if (this.contact?.overlay !== overlay || this.contact.id !== id) return;
      const { does } = this.contact;
      this.contact = null;
      if (does.kind === 'done' || does.kind === 'cancel') {
        if (this.buttonAt(overlay, this.at, id !== MOUSE) === does.kind) return does.kind === 'done' ? this.finish(this.placed()) : this.cancel('Cancel');
      } else if (does.kind === 'draw') {
        // Drawn: a click that went nowhere drew nothing.
        if (does.item) this.hint = null;
      } else if (id === MOUSE && does.item.desk !== overlay) this.dropped = { desk: does.item.desk, at: onDesktop(overlay, this.at) };
      return this.show();
    }
    const at = { x: Number(event.x) / overlay.scale, y: Number(event.y) / overlay.scale };
    if (event.edge === 'down') {
      if (id !== MOUSE && !this.options.create) void this.showBar(overlay);
      if (this.contact) return;
      this.at = at;
      const does = this.take(overlay, at, id !== MOUSE);
      if (!does) return;
      this.contact = { overlay, id, from: at, begun: false, does };
      if (does.kind === 'move' || does.kind === 'resize') {
        this.active = does.item;
        this.items = [...this.items.filter((item) => item !== does.item), does.item];
      }
      return this.show();
    }
    if (event.edge === 'move' && this.contact?.overlay === overlay && this.contact.id === id) this.moveTo(this.contact, at);
  }

  /** The last point of the press, in the room of the screen it began on. */
  private at = { x: 0, y: 0 };
  /** Where on the desktop the mouse let a deck go over another screen. */
  private dropped: { desk: Overlay; at: { x: number; y: number } } | null = null;

  /** What a press here takes: a button, a handle, a deck, or nothing; a deck to be drawn out starts anywhere. */
  private take(overlay: Overlay, p: { x: number; y: number }, finger: boolean): Contact['does'] | null {
    const button = this.buttonAt(overlay, p, finger);
    if (button) return { kind: button };
    if (this.hint) return { kind: 'draw', item: null };
    if (this.overNewBar(overlay, p)) return null;
    const here = this.items.filter((item) => item.desk === overlay && item.device).reverse();
    const found = pick(here.map((item) => item.box), p, finger ? fingerReach(overlay.mm) : HANDLE_REACH);
    if (!found) return null;
    const item = here[found.at];
    const { box } = item;
    if (!found.handle) return { kind: 'move', item, grab: { x: p.x - box.x, y: p.y - box.y } };
    const x = box.x + ((found.handle.x + 1) / 2) * box.w;
    const y = box.y + ((found.handle.y + 1) / 2) * box.h;
    return { kind: 'resize', item, handle: found.handle, from: { ...box }, off: { x: x - p.x, y: y - p.y }, keeps: item.keeps() };
  }

  private moveTo(contact: Contact, at: { x: number; y: number }): void {
    const { overlay, does } = contact;
    this.at = at;
    if (does.kind === 'done' || does.kind === 'cancel') return;
    if (!contact.begun) {
      const least = contact.id === MOUSE ? DRAG : Math.max(DRAG, FINGER_DRAG_MM / (overlay.mm ?? 25.4 / 96));
      if (Math.hypot(at.x - contact.from.x, at.y - contact.from.y) < least) return;
      contact.begun = true;
    }
    if (does.kind === 'draw') {
      if (!does.item) {
        does.item = this.active = this.newItem(overlay);
        this.items = [does.item];
        void this.bring(does.item);
      }
      does.item.box = drawnOut(contact.from, at, does.item.frame, overlay.room);
      does.item.size = { w: does.item.box.w, h: does.item.box.h };
      return this.show();
    }
    const { item } = does;
    item.touched = true;
    if (does.kind === 'resize') {
      item.box = resized(does.from, does.handle, { x: at.x + does.off.x, y: at.y + does.off.y }, does.keeps, item.frame, item.desk.room);
      item.size = { w: item.box.w, h: item.box.h };
      return this.show();
    }
    // The overlay pressed says where the pointer is past its own edge too: the screen that is, is where the deck goes.
    const onto = deskAt(this.overlays, onDesktop(overlay, at)) ?? item.desk;
    if (onto !== item.desk) {
      item.desk = onto;
      item.fit();
    }
    const p = inRoomOf(onto, onDesktop(overlay, at));
    // Held by the same part of it, as far as a smaller deck has that part.
    const grab = { x: Math.min(does.grab.x, item.box.w - 1), y: Math.min(does.grab.y, item.box.h - 1) };
    item.box = moved({ ...item.box, x: p.x - grab.x, y: p.y - grab.y }, onto.room);
    this.show();
  }

  // -------------------------------------------------------------------------
  // What is shown
  // -------------------------------------------------------------------------

  private barAt(overlay: Overlay, drawn: Bar): { x: number; y: number } {
    return { x: Math.max(0, Math.round((overlay.room.w - drawn.width) / 2)), y: BAR_TOP };
  }

  /** The button a press is on: the bar's Done, or a new deck's Place and Cancel. A finger has a little room round each, where none is nearer. */
  private buttonAt(overlay: Overlay, p: { x: number; y: number }, finger: boolean): 'done' | 'cancel' | null {
    const buttons: Array<['done' | 'cancel', Button]> = [];
    const drawn = this.bars.get(overlay);
    if (drawn) {
      const at = this.barAt(overlay, drawn);
      buttons.push(['done', { ...drawn.done, x: at.x + drawn.done.x, y: at.y + drawn.done.y }]);
    }
    const own = this.newBarOn(overlay);
    if (own) for (const which of ['done', 'cancel'] as const) buttons.push([which, { ...own.bar[which], x: own.at.x + own.bar[which].x, y: own.at.y + own.bar[which].y }]);
    const on = (more: number) => buttons.find(([, b]) => p.x >= b.x - more && p.x < b.x + b.w + more && p.y >= b.y - more && p.y < b.y + b.h + more)?.[0] ?? null;
    return on(0) ?? (finger ? on(FINGER_ROOM) : null);
  }

  /** A new deck's bar, when it is on this screen, and where. */
  private newBarOn(overlay: Overlay): { bar: NewBar; at: { x: number; y: number } } | null {
    if (!this.active || this.active.desk !== overlay || !this.size || !('cancel' in this.size)) return null;
    return { bar: this.size, at: this.besideAt(this.active, this.size) };
  }

  private overNewBar(overlay: Overlay, p: { x: number; y: number }): boolean {
    const own = this.newBarOn(overlay);
    return own !== null && p.x >= own.at.x && p.x < own.at.x + own.bar.width && p.y >= own.at.y && p.y < own.at.y + own.bar.height;
  }

  /** Where a deck's size, or a new one's bar, goes: above it, else below, else over its top; never off the screen. */
  private besideAt({ box, desk }: Item, { width, height }: Panel): { x: number; y: number } {
    const below = box.y + box.h + 12;
    return {
      x: Math.max(4, Math.min(box.x + (box.w - width) / 2, desk.room.w - width - 4)),
      y: box.y - 12 - height >= 4 ? box.y - 12 - height : below + height + 4 <= desk.room.h ? below : box.y + 12,
    };
  }

  /** What is said beside a deck: its size, and of a new grid its keys. */
  private about({ box, frame }: Item, keeps: Keeps): string {
    const size = `${box.w} × ${box.h}`;
    if (!this.options.create) return size;
    if (!keeps) return this.hint ? `${size} px` : size;
    const key = largestKey(keeps, { width: box.w - around(frame).width, height: box.h - around(frame).height });
    return `${keeps.columns} × ${keeps.rows} · ${key} px keys · ${size}`;
  }

  /** The size of the deck picked up last, for what it is now: one drawn at a time, the newest when it is done. */
  private drawSize(): void {
    if (!this.active || this.sizeDrawing) return;
    const { desk } = this.active;
    const about = this.about(this.active, this.active.keeps());
    const withButtons = this.options.create !== undefined && !this.hint;
    const key = JSON.stringify([about, desk.scale, withButtons]);
    if (key === this.sizeFor) return;
    this.sizeDrawing = true;
    void (withButtons ? newBar(about, desk.scale) : sizeTag(about, desk.scale)).then((drawn) => {
      this.sizeDrawing = false;
      this.sizeFor = key;
      this.size = drawn;
      this.show();
    });
  }

  /** A deck drawn for what it is now — its size and its screen's scaling — one at a time, the newest when it is done. */
  private drawDeck(item: Item): void {
    const { output, place } = item.target();
    const { scale, screenScale } = item.desk;
    const key = JSON.stringify([place.size, scale, screenScale]);
    if (key === item.asked || item.drawing || !item.device) return;
    item.asked = key;
    item.drawing = true;
    item.device.previewAt({ ...item.virtual, output, place }, { scale, screenScale });
  }

  /** A deck's picture, its shadow round it, where it is. */
  private deckEntry(item: Item): Arranged[] {
    if (this.options.create?.drawOut) return this.rectangle(item);
    if (!item.picture) return [];
    const { box, frame, desk } = item;
    desk.now(item.id('deck'), item.picture.drawn);
    const { room } = deckBox({ ...item.place, size: { width: box.w - around(frame).width, height: box.h - around(frame).height } }, frame);
    const s = desk.scale;
    const corner = desk.x11 ? this.asItsWindow(item) : { x: Math.round(box.x * s), y: Math.round(box.y * s) };
    return [{ id: item.id('deck'), x: corner.x - pixels(room.left, s), y: corner.y - pixels(room.top, s), w: pixels(room.left + box.w + room.right, s), h: pixels(room.top + box.h + room.bottom, s) }];
  }

  /**
   * The overlay's pixel a deck's corner is at, just as its own window will have it (panel/x11.c's fit_axis), or it would be
   * seen to step aside at Done: worked out from the corner it is placed from, on the whole screen, whose room can start
   * between two pixels, beside a dock at 150%.
   */
  private asItsWindow(item: Item): { x: number; y: number } {
    const { box, desk } = item;
    const { corner } = item.moved() ? item.target().place : item.place;
    const along = (far: boolean, start: number, at: number, size: number) =>
      (far ? pixels(start + at + size, desk.scale) - pixels(size, desk.scale) : pixels(start + at, desk.scale)) - pixels(start, desk.scale);
    return { x: along(corner.endsWith('right'), desk.start.x, box.x, box.w), y: along(corner.startsWith('bottom'), desk.start.y, box.y, box.h) };
  }

  /** A deck being drawn out: where it will be, and its name. Its edges are dashed until it is let go. */
  private rectangle({ box, desk }: Item): Arranged[] {
    const px = (v: number) => Math.round(v * desk.scale);
    const [x, y, w, h] = [px(box.x), px(box.y), px(box.w), px(box.h)];
    const out: Arranged[] = [{ id: DRAWN.tint, x, y, w, h }];
    if (!this.hint) {
      if (this.name && this.name.width <= w - 2 * px(NAME.x) && this.name.height <= h - 2 * px(NAME.y)) out.push({ id: DRAWN.name, x: x + px(NAME.x), y: y + px(NAME.y), w: this.name.width, h: this.name.height });
      return out;
    }
    const thick = Math.max(1, Math.round(desk.scale));
    if (this.edges?.w !== w || this.edges.h !== h) {
      this.edges = { w, h };
      desk.picture(DRAWN.across, dashes(w, thick, 'x', desk.scale));
      desk.picture(DRAWN.down, dashes(h, thick, 'y', desk.scale));
    }
    return [...out, { id: DRAWN.across, x, y, w, h: thick }, { id: DRAWN.across, x, y: y + h - thick, w, h: thick }, { id: DRAWN.down, x, y, w: thick, h }, { id: DRAWN.down, x: x + w - thick, y, w: thick, h }];
  }
  private edges: { w: number; h: number } | null = null;

  private show(): void {
    if (this.over) return;
    for (const item of this.items) this.drawDeck(item);
    this.drawSize();
    for (const overlay of this.overlays) overlay.arrange(this.entries(overlay));
  }

  private entries(overlay: Overlay): Arranged[] {
    const labels = this.labels.get(overlay);
    if (!labels) return [];
    const px = (v: number) => Math.round(v * overlay.scale);
    const out: Arranged[] = [];
    for (const item of this.items) {
      const { was } = item;
      if (was?.desk !== overlay || !item.touched || !item.moved()) continue;
      out.push({ id: item.id('ghost'), x: px(was.box.x), y: px(was.box.y), w: px(was.box.w), h: px(was.box.h) });
      const above = was.box.y >= 22;
      out.push({ id: ID.was, x: px(was.box.x), y: px(above ? was.box.y - 20 : was.box.y + was.box.h + 3), w: labels.was.width, h: labels.was.height });
    }
    if (this.hint) {
      const x = Math.round((overlay.room.w - this.hint.width) / 2);
      out.push({ id: ID.bar, x: px(x - this.hint.room), y: px(BAR_TOP - this.hint.room), w: this.hint.picture.width, h: this.hint.picture.height });
    }
    const held = this.contact && 'item' in this.contact.does ? this.contact.does.item : null;
    if (held?.desk === overlay) out.push(...this.guides(overlay, held.box, labels));
    for (const item of this.items) if (item.desk === overlay && item.device) out.push(...this.deckEntry(item), ...(this.hint ? [] : this.outline(item)));
    if (this.active?.desk === overlay && this.size) {
      // Drawn for another scaling, until this screen's own is: the same size on it.
      const { width, height, room, picture } = this.size;
      overlay.now(this.active.id('size'), picture);
      const { x, y } = this.besideAt(this.active, this.size);
      out.push({ id: this.active.id('size'), x: px(x - room), y: px(y - room), w: px(width + 2 * room), h: px(height + 2 * room) });
    }
    const drawn = this.bars.get(overlay);
    if (drawn) {
      const at = this.barAt(overlay, drawn);
      out.push({ id: ID.bar, x: px(at.x - drawn.room), y: px(at.y - drawn.room), w: drawn.picture.width, h: drawn.picture.height });
    }
    return out;
  }

  /** A line along each edge of the room the deck held is against, and what is there. */
  private guides(overlay: Overlay, box: Box, labels: Labels): Arranged[] {
    const out: Arranged[] = [];
    const px = (v: number) => Math.round(v * overlay.scale);
    const { room, screen, start } = overlay;
    const at = against(box, room);
    const line = Math.max(1, Math.round(overlay.scale));
    // What is past each edge of the room: another panel, a taskbar most often, or the end of the screen.
    const beyond = { left: start.x, top: start.y, right: screen.w - room.w - start.x, bottom: screen.h - room.h - start.y };
    const name = (side: keyof typeof beyond) => (beyond[side] <= 0 ? ID.screenEdge : side === 'top' && labels.topBar ? ID.topBar : ID.taskbar);
    const sized = (id: number) => (id === ID.taskbar ? labels.taskbar : (id === ID.topBar && labels.topBar) || labels.screenEdge);
    for (const side of ['top', 'bottom'] as const) {
      if (!at[side]) continue;
      const t = sized(name(side));
      out.push({ id: ID.across, x: 0, y: side === 'top' ? 0 : px(room.h) - line, w: px(room.w), h: line });
      // At the far end from the deck, so it is never under it.
      out.push({ id: name(side), x: box.x + box.w / 2 < room.w / 2 ? px(room.w - 10) - t.width : px(10), y: side === 'top' ? px(4) : px(room.h - 4) - t.height, w: t.width, h: t.height });
    }
    for (const side of ['left', 'right'] as const) {
      if (!at[side]) continue;
      const t = sized(name(side));
      out.push({ id: ID.down, x: side === 'left' ? 0 : px(room.w) - line, y: 0, w: line, h: px(room.h) });
      out.push({ id: name(side), x: side === 'left' ? px(7) : px(room.w - 7) - t.width, y: box.y + box.h / 2 < room.h / 2 ? px(room.h - 60) - t.height : px(60), w: t.width, h: t.height });
    }
    return out;
  }

  /** Its outline two units out, and a handle at each corner and the middle of each side. */
  private outline({ box, desk }: Item): Arranged[] {
    const px = (v: number) => Math.round(v * desk.scale);
    const [x0, y0, x1, y1] = [px(box.x - 2), px(box.y - 2), px(box.x + box.w + 2), px(box.y + box.h + 2)];
    const e = Math.max(1, Math.round(1.5 * desk.scale));
    const g = px(HANDLE_SIZE);
    return [
      { id: ID.edge, x: x0, y: y0, w: x1 - x0, h: e },
      { id: ID.edge, x: x0, y: y1 - e, w: x1 - x0, h: e },
      { id: ID.edge, x: x0, y: y0, w: e, h: y1 - y0 },
      { id: ID.edge, x: x1 - e, y: y0, w: e, h: y1 - y0 },
      ...HANDLES.map((h) => ({ id: ID.handle, x: px(box.x + ((h.x + 1) / 2) * box.w) - Math.floor(g / 2), y: px(box.y + ((h.y + 1) / 2) * box.h) - Math.floor(g / 2), w: g, h: g })),
    ];
  }
}
