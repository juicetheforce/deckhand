import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import { deckBox, frameOf, pixels, type Frame } from '../deck-place.js';
import { against, boxOf, deskAt, HANDLES, inRoomOf, keepsOf, kept, moved, onDesktop, placeFrom, resized, roomStart, shrunk, verySmall, type Box, type Desk, type Handle, type Keeps } from '../placing.js';
import { card, EDGE, ghost, guide, handle, HANDLE_SIZE, tag, type Card, type Drawn } from '../placing-art.js';
import { mmPerUnit } from '../panel-presets.js';
import type { PanelDef, PlaceDef, VirtualDeckDef } from '../types.js';
import { arrangeFrame, dimFrame, quitFrame, spriteFrameParts, type Arranged } from './panel-frames.js';

/**
 * Placing a deck: Reposition…, from the editor (scope: boards 31c, 31d).
 *
 * **Every screen a deck can go on gets an overlay**, a display helper of its
 * own (panel/panel.c, --overlay), and the deck is shown on them while its own
 * surface is taken down: a surface belongs to one screen, and moving it there
 * would end the press that is dragging it. The compositor leaves a press with
 * the overlay it began on, and goes on telling it positions past its edge, so
 * that overlay's positions say where the pointer is on any screen.
 *
 * **The deck keeps working until it is picked up**: its session goes on drawing
 * it, live, and hands the picture here (PreviewDevice). It is stretched while it
 * changes size or comes to a screen of another scaling, and drawn again at that
 * screen's real pixels as soon as it can be.
 *
 * Nothing here writes the config: it ends with a place, which the editor saves.
 * No timer: it runs on the pointer's events, and is over on Done, Esc, the one
 * who asked going away, a lock, or a change of screens.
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
  previewAt(virtual: VirtualDeckDef, scale: number): void;
  /** The layout of the page it shows. */
  shownPanel(): PanelDef | undefined;
}

/** Where a deck was put (control/protocol.ts PlaceReply). */
export interface PlacedOn {
  output: string;
  place: PlaceDef;
}

export interface PlacingOptions {
  virtual: VirtualDeckDef;
  screens: PlacingScreen[];
  /** The display helper. */
  bin: string;
  /** Bring the deck up to be drawn here, on this screen at this place if it is not shown; null when it cannot be. */
  bring: (virtual: VirtualDeckDef, sink: (picture: Drawn, scale: number) => void) => Promise<PreviewDevice | null>;
}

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
/** Board 31c: every screen dims. */
const DIM: [[number, number, number], number] = [[6, 8, 18], Math.round(0.55 * 255)];
/** How near a handle's middle a press takes it. */
const HANDLE_REACH = 11;

const ID = { edge: 0, handle: 1, ghost: 2, was: 3, taskbar: 4, screenEdge: 5, across: 6, down: 7, deck: 8, card: 9 } as const;

interface Contact {
  overlay: Overlay;
  id: number;
  does: { kind: 'move'; grab: { x: number; y: number } } | { kind: 'resize'; handle: Handle; from: Box; off: { x: number; y: number }; keeps: Keeps } | { kind: 'done' };
}

/** One screen's overlay: its helper, and where its room is. */
class Overlay implements Desk {
  connector: string;
  screen: Box = { x: 0, y: 0, w: 0, h: 0 };
  room = { w: 0, h: 0 };
  start = { x: 0, y: 0 };
  scale = 1;
  mm: number | null = null;
  /** The pointer's place on the whole screen, if it was there as the overlay came. */
  private seen: { x: number; y: number } | null = null;
  pointerHere = false;
  onEvent: (event: { ev: string } & Record<string, unknown>) => void = () => undefined;
  /** Which picture of the deck, and of the card, it has been given. */
  deckSent: Drawn | null = null;
  cardSent: Drawn | null = null;
  private last = '';
  readonly gone: Promise<void>;
  private exited = false;

  private constructor(
    readonly info: PlacingScreen,
    private readonly proc: ChildProcessWithoutNullStreams,
  ) {
    this.connector = info.connector;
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
    this.mm = mmPerUnit({ width: w, height: h, widthMm: this.info.widthMm, heightMm: this.info.heightMm });
    this.deckSent = this.cardSent = null;
    this.last = '';
  }

  private entered(event: Record<string, unknown>): void {
    const at = { x: Number(event.x), y: Number(event.y) };
    this.pointerHere = true;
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

/** The pictures that are the same throughout, for one screen's scaling. */
async function furnish(overlay: Overlay, frame: Frame, was: Box | null): Promise<{ was: Drawn; taskbar: Drawn; screenEdge: Drawn }> {
  const s = overlay.scale;
  const [grip, wasTag, taskbar, screenEdge, across, down] = await Promise.all([
    handle(s), tag('Where it was', s), tag('Taskbar', s), tag('Screen edge', s), guide(overlay.room.w, 'x', s), guide(overlay.room.h, 'y', s),
  ]);
  overlay.picture(ID.edge, EDGE);
  overlay.picture(ID.handle, grip);
  overlay.picture(ID.was, wasTag);
  overlay.picture(ID.taskbar, taskbar);
  overlay.picture(ID.screenEdge, screenEdge);
  overlay.picture(ID.across, across);
  overlay.picture(ID.down, down);
  if (was) overlay.picture(ID.ghost, await ghost(was.w, was.h, frame.radius, s));
  return { was: wasTag, taskbar, screenEdge };
}

export class Placing {
  private overlays: Overlay[] = [];
  private tags = new Map<Overlay, { was: Drawn; taskbar: Drawn; screenEdge: Drawn }>();
  private readonly frame: Frame;
  private device: PreviewDevice | null = null;
  private desk!: Overlay;
  private box!: Box;
  /** Where it was, when its screen is connected. */
  private was: { desk: Overlay; box: Box } | null = null;
  /** The size it had or was given, kept while it is over a screen too small for it. */
  private size!: { w: number; h: number };
  private resizedHere = false;
  private contact: Contact | null = null;
  private picture: { drawn: Drawn; scale: number } | null = null;
  private asked = '';
  private drawing = false;
  private card: Card | null = null;
  private cardFor = '';
  private cardDrawing = false;
  private over = false;
  private finish!: (result: PlacedOn | PlacingError) => void;

  constructor(private readonly options: PlacingOptions) {
    this.frame = frameOf(options.virtual.frame);
  }

  /** Over, without a place: Esc, the one who asked gone, a lock, the screens changed. */
  cancel(why: string): void {
    this.finish?.(new PlacingError('cancelled', why));
  }

  async run(): Promise<PlacedOn> {
    const ended = new Promise<PlacedOn | PlacingError>((resolve) => (this.finish = resolve));
    const { screens, bin } = this.options;
    const started = await Promise.all(screens.map((s, i) => Overlay.start(bin, s, i === 0)));
    this.overlays = started.filter((o): o is Overlay => o instanceof Overlay);
    if (started.includes('unplaceable')) throw new PlacingError('unplaceable', 'this desktop cannot place a deck on a screen');
    if (this.overlays.length > 0 && !(started[0] instanceof Overlay)) {
      // The one for Esc is not there: a screen plugged in but turned off in the desktop's settings, a closed laptop's. Another has the keyboard.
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
    const place = this.options.virtual.place!;
    const home = this.overlays.find((o) => o.info.key === place.screen && (o.connector === this.options.virtual.output || this.overlays.filter((x) => x.info.key === place.screen).length === 1));
    // A deck whose screen is missing comes up on the main one: a laptop's own, else where the pointer is, else the first.
    this.desk = home ?? this.overlays.find((o) => o.info.builtIn) ?? this.overlays.find((o) => o.pointerHere) ?? this.overlays[0];
    this.box = boxOf(place, this.frame, this.desk.room);
    if (home) this.was = { desk: home, box: { ...this.box } };
    this.size = { w: this.box.w, h: this.box.h };
    for (const overlay of this.overlays) {
      overlay.write(dimFrame(...DIM));
      this.tags.set(overlay, await furnish(overlay, this.frame, this.was?.desk === overlay ? this.was.box : null));
    }
    this.fitDesk();
    this.device = await Promise.race([
      this.options.bring({ ...this.options.virtual, ...this.target() }, (drawn, scale) => this.onPicture(drawn, scale)),
      ended.then(() => null),
    ]);
    if (this.device) {
      // Its page, and so what a resize keeps, is known now.
      this.fitDesk();
      this.show();
    } else this.finish(new PlacingError('action_failed', 'the deck could not be shown to be placed'));
    const result = await ended;
    this.over = true;
    if (result instanceof PlacingError) throw result;
    return result;
  }

  /** The dimming gone and the deck alone on the overlay, until its own surface is there; then the overlays go. */
  async leave(settled: Promise<unknown>, keepDeck: boolean): Promise<void> {
    this.over = true;
    for (const overlay of this.overlays) {
      overlay.write(dimFrame([0, 0, 0], 0));
      overlay.arrange(keepDeck && overlay === this.desk ? this.deckEntry(overlay) : []);
    }
    let deadline: NodeJS.Timeout | undefined;
    await Promise.race([settled, new Promise((resolve) => (deadline = setTimeout(resolve, QUIT_MS)))]);
    clearTimeout(deadline);
    await Promise.all(this.overlays.map((o) => o.quit()));
  }

  /** Whether where it was put is over another deck's place on that screen. */
  covers(other: VirtualDeckDef): boolean {
    const b = boxOf(other.place!, frameOf(other.frame), this.desk.room);
    const a = this.box;
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  }

  /** Where it is now, as the config has it. */
  private target(): PlacedOn {
    const place = this.options.virtual.place!;
    const { info } = this.desk;
    return { output: info.connector, place: { ...place, screen: info.key, screenName: info.ownName, ...placeFrom(this.box, this.frame, this.desk.room) } };
  }

  private keeps() {
    const panel = this.device?.shownPanel();
    return panel ? keepsOf(panel) : null;
  }

  /** On this screen, at the size it had, or the largest its page's rule gives that fits. */
  private fitDesk(): void {
    const { w, h } = shrunk(this.size, this.keeps(), this.frame.padding, this.desk.room);
    this.box = kept({ ...this.box, w, h }, this.desk.room);
  }

  private onPicture(drawn: Drawn, scale: number): void {
    this.drawing = false;
    this.picture = { drawn, scale };
    this.show();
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
    if (event.ev !== 'touch' || !this.device) return;
    const id = Number(event.contact);
    if (event.edge === 'up') {
      if (this.contact?.overlay !== overlay || this.contact.id !== id) return;
      const { does } = this.contact;
      this.contact = null;
      if (this.desk !== overlay && this.at) this.dropped = { desk: this.desk, at: onDesktop(overlay, this.at) };
      if (does.kind === 'done' && this.overDone(this.at!)) return this.finish(this.target());
      return this.show();
    }
    const at = { x: Number(event.x) / overlay.scale, y: Number(event.y) / overlay.scale };
    if (event.edge === 'down') {
      if (this.contact || overlay !== this.desk) return;
      this.at = at;
      const does = this.take(at);
      if (does) this.contact = { overlay, id, does };
      return this.show();
    }
    if (event.edge !== 'move' || this.contact?.overlay !== overlay || this.contact.id !== id) return;
    this.moveTo(overlay, at, this.contact.does);
  }

  /** The last point of the press, in the room of the screen it began on. */
  private at: { x: number; y: number } | null = null;
  /** Where on the desktop it was let go over another screen. */
  private dropped: { desk: Overlay; at: { x: number; y: number } } | null = null;

  /** What a press here takes: Done, a handle, the deck, or nothing. */
  private take(p: { x: number; y: number }): Contact['does'] | null {
    if (this.overDone(p)) return { kind: 'done' };
    const { box } = this;
    for (const h of HANDLES) {
      const x = box.x + ((h.x + 1) / 2) * box.w;
      const y = box.y + ((h.y + 1) / 2) * box.h;
      if (Math.abs(p.x - x) <= HANDLE_REACH && Math.abs(p.y - y) <= HANDLE_REACH) return { kind: 'resize', handle: h, from: { ...box }, off: { x: x - p.x, y: y - p.y }, keeps: this.keeps() };
    }
    if (p.x >= box.x && p.y >= box.y && p.x < box.x + box.w && p.y < box.y + box.h) return { kind: 'move', grab: { x: p.x - box.x, y: p.y - box.y } };
    return null;
  }

  private moveTo(overlay: Overlay, at: { x: number; y: number }, does: Contact['does']): void {
    this.at = at;
    if (does.kind === 'done') return;
    if (does.kind === 'resize') {
      this.box = resized(does.from, does.handle, { x: at.x + does.off.x, y: at.y + does.off.y }, does.keeps, this.frame.padding, this.desk.room);
      this.size = { w: this.box.w, h: this.box.h };
      this.resizedHere = true;
      return this.show();
    }
    // The overlay pressed says where the pointer is past its own edge too: the screen that is, is where the deck goes.
    const onto = deskAt(this.overlays, onDesktop(overlay, at)) ?? this.desk;
    if (onto !== this.desk) {
      this.desk = onto;
      this.fitDesk();
    }
    const p = inRoomOf(onto, onDesktop(overlay, at));
    // Held by the same part of it, as far as a smaller deck has that part.
    const grab = { x: Math.min(does.grab.x, this.box.w - 1), y: Math.min(does.grab.y, this.box.h - 1) };
    this.box = moved({ ...this.box, x: p.x - grab.x, y: p.y - grab.y }, onto.room);
    this.show();
  }

  // -------------------------------------------------------------------------
  // What is shown
  // -------------------------------------------------------------------------

  private cardAt(): { x: number; y: number } {
    const { width, height } = this.card!;
    const { box, desk } = this;
    const x = Math.max(4, Math.min(box.x + box.w - width, desk.room.w - width - 4));
    const above = box.y - 12 - height;
    const below = box.y + box.h + 12;
    return { x, y: above >= 4 ? above : below + height + 4 <= desk.room.h ? below : Math.max(4, box.y + 12) };
  }

  private overDone(p: { x: number; y: number }): boolean {
    if (!this.card) return false;
    const at = this.cardAt();
    const { done } = this.card;
    return p.x >= at.x + done.x && p.x < at.x + done.x + done.w && p.y >= at.y + done.y && p.y < at.y + done.y + done.h;
  }

  private say(): { text: string; warning: string | null } {
    const { box, desk } = this;
    const keeps = this.keeps();
    // Once it has been made smaller here: a deck is not told off for the size it came with.
    const key = keeps ? Math.round((keeps.key * (box.w - 2 * this.frame.padding)) / keeps.area.width) : null;
    const small = this.resizedHere && key !== null && this.was?.box.w !== box.w ? verySmall(key, desk.mm) : null;
    return {
      text: `${box.w} × ${box.h} · on ${desk.info.name}`,
      warning: small === null ? null : small === 0 ? 'Very small. Hard to press.' : `Very small · about ${small} mm. Hard to press.`,
    };
  }

  /** The card for what it says now: one drawn at a time, the newest when it is done. */
  private drawCard(): void {
    const { text, warning } = this.say();
    const key = JSON.stringify([text, warning, this.desk.scale]);
    if (key === this.cardFor || this.cardDrawing) return;
    this.cardDrawing = true;
    void card(text, warning, this.desk.scale).then((drawn) => {
      this.cardDrawing = false;
      this.cardFor = key;
      this.card = drawn;
      this.show();
    });
  }

  /** The deck drawn for what it is now — its size and its screen's scaling — one at a time, the newest when it is done. */
  private drawDeck(): void {
    const { output, place } = this.target();
    const key = JSON.stringify([place.size, this.desk.scale]);
    if (key === this.asked || this.drawing || !this.device) return;
    this.asked = key;
    this.drawing = true;
    this.device.previewAt({ ...this.options.virtual, output, place }, this.desk.scale);
  }

  /** The deck's picture, its shadow round it, where it is. */
  private deckEntry(overlay: Overlay): Arranged[] {
    if (!this.picture) return [];
    if (overlay.deckSent !== this.picture.drawn) {
      overlay.picture(ID.deck, this.picture.drawn);
      overlay.deckSent = this.picture.drawn;
    }
    const place = { ...this.options.virtual.place!, size: { width: this.box.w - 2 * this.frame.padding, height: this.box.h - 2 * this.frame.padding } };
    const { room } = deckBox(place, this.frame);
    const s = overlay.scale;
    return [{ id: ID.deck, x: Math.round(this.box.x * s) - pixels(room.left, s), y: Math.round(this.box.y * s) - pixels(room.top, s), w: pixels(room.left + this.box.w + room.right, s), h: pixels(room.top + this.box.h + room.bottom, s) }];
  }

  private show(): void {
    if (this.over) return;
    this.drawDeck();
    this.drawCard();
    for (const overlay of this.overlays) overlay.arrange(this.entries(overlay));
  }

  private entries(overlay: Overlay): Arranged[] {
    const s = overlay.scale;
    const tags = this.tags.get(overlay);
    if (!tags) return [];
    const out: Arranged[] = [];
    const px = (v: number) => Math.round(v * s);
    const { box, was } = this;
    if (was?.desk === overlay && (overlay !== this.desk || JSON.stringify(was.box) !== JSON.stringify(box))) {
      out.push({ id: ID.ghost, x: px(was.box.x), y: px(was.box.y), w: px(was.box.w), h: px(was.box.h) });
      const above = was.box.y >= 22;
      out.push({ id: ID.was, x: px(was.box.x), y: px(above ? was.box.y - 20 : was.box.y + was.box.h + 3), w: tags.was.width, h: tags.was.height });
    }
    if (overlay !== this.desk) return out;
    const { room, screen, start } = overlay;
    const at = against(box, room);
    const line = Math.max(1, Math.round(s));
    // What is past each edge of the room: another panel, a taskbar most often, or the end of the screen.
    const beyond = { left: start.x, top: start.y, right: screen.w - room.w - start.x, bottom: screen.h - room.h - start.y };
    const name = (side: keyof typeof beyond) => (beyond[side] > 0 ? ID.taskbar : ID.screenEdge);
    const sized = (id: number) => (id === ID.taskbar ? tags.taskbar : tags.screenEdge);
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
    out.push(...this.deckEntry(overlay));
    // Its outline two units out, and a handle at each corner and the middle of each side.
    const [x0, y0, x1, y1] = [px(box.x - 2), px(box.y - 2), px(box.x + box.w + 2), px(box.y + box.h + 2)];
    const e = Math.max(1, Math.round(1.5 * s));
    out.push({ id: ID.edge, x: x0, y: y0, w: x1 - x0, h: e }, { id: ID.edge, x: x0, y: y1 - e, w: x1 - x0, h: e }, { id: ID.edge, x: x0, y: y0, w: e, h: y1 - y0 }, { id: ID.edge, x: x1 - e, y: y0, w: e, h: y1 - y0 });
    const g = px(HANDLE_SIZE);
    for (const h of HANDLES) out.push({ id: ID.handle, x: px(box.x + ((h.x + 1) / 2) * box.w) - Math.floor(g / 2), y: px(box.y + ((h.y + 1) / 2) * box.h) - Math.floor(g / 2), w: g, h: g });
    if (this.card) {
      const c = this.cardAt();
      if (overlay.cardSent !== this.card.picture) {
        overlay.picture(ID.card, this.card.picture);
        overlay.cardSent = this.card.picture;
      }
      // Drawn for another scaling, until this screen's own is: the same size on it.
      out.push({ id: ID.card, x: px(c.x - this.card.room), y: px(c.y - this.card.room), w: px(this.card.width + 2 * this.card.room), h: px(this.card.height + 2 * this.card.room) });
    }
    return out;
  }
}
