import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { ControlInput, DeckDevice, DeckDriver, FoundDevice, TouchState } from '../devices.js';
import { geometryAt, geometryOfPanel, type DeckGeometry } from '../geometry.js';
import { controlAt, type HitControl } from '../hit-test.js';
import { OUTLINE_PX, renderMessage } from '../render.js';
import { findScreen, isScreenOff, listScreens, type Screen } from '../screens.js';
import { astray, tappable } from '../services/gnome-touch-map.js';
import * as sessionLock from '../services/session-lock.js';
import * as power from '../services/virtual-power.js';
import { watchScreens, watchTouchscreens } from '../services/hotplug.js';
import { findTouch, listInputNodes, pairedElsewhere, readable, touchIdentity, type InputNode } from '../touchscreens.js';
import type { PairReply, TouchAstrayReply } from '../control/protocol.js';
import { defaultPanelOf, gridArea, gridIn, makePanel, pagePanelOf, showable } from '../panel-presets.js';
import type { Config, LayoutDef, PageBackgroundDef, PanelDef, PlaceDef, TouchDeviceDef, VirtualDeckDef } from '../types.js';
import { renderAsleep, renderFramed, type Title } from '../deck-frame.js';
import { deckBox, frameOf, pixels, placedGeometry, placeText, type DeckBox, type Frame, type Scaling } from '../deck-place.js';
import { backgroundOf, colorGround, isPlainBlack, pictureOf, renderGround, type Ground } from '../page-background.js';
import { ownName, screenName } from '../screen-name.js';
import type { NameLook } from '../name-strip.js';
import { offButton, type Drawn } from '../placing-art.js';
import { remakeGrid } from '../placing.js';
import { NewDeck } from './new-deck.js';
import { MOST_DECKS, NEW_DECK_OFFSET, Placing, PlacingError, type PlacedOn, type PlacingScreen, type PreviewDevice } from './placing.js';
import { boxesOverlap, composeBox, type PlacedFace } from './panel-compose.js';
import { brightnessFrame, canvasFrame, clearFrame, followFrame, groundFrame, imageFrame, imageFrameParts, holdFrame, lockFrame, placeFrame, quitFrame, touchFrame, whereFrame } from './panel-frames.js';

/**
 * Virtual decks: a screen the config names as one — `decks["<screen key>"]`
 * with `virtual` (src/screens.ts has the key) — shown by deckhand-panel
 * (panel/), one helper per connected screen, and pressed through the
 * touchscreen paired with it, read by the helper and grabbed. The daemon
 * renders every key and hit-tests every touch (src/hit-test.ts); the helper
 * only places images and reports where a finger went down.
 *
 * Costs nothing at rest: a scan reads sysfs (the screens, and the input nodes
 * while a virtual deck is open), and a helper runs only while its screen is
 * connected. No timer — the one-shot deadlines below are for a helper
 * starting or stopping, and for a pairing tap.
 *
 * **A placed deck** (types.ts PlaceDef) is one of these on a screen it does not
 * fill, pressed with the mouse or a finger the desktop gives its helper. It has
 * no touchscreen of its own, so no pairing; a key under "decks" of its own, so a
 * screen can hold several; and a frame round its page, drawn here with the page's
 * background as one picture (src/deck-frame.ts). Everything is drawn at its
 * screen's real pixels. What it shows stays until the whole of the next page is
 * drawn, background and every key, and is then replaced at once, so a page
 * change never flashes. **A screen with a touchscreen is one like any other to it**:
 * Deckhand reads and grabs nothing, the desktop gives it the fingers that land on
 * it and everything else on that screen gets the rest. Only a deck that fills
 * the screen takes it whole: while one is on, the placed decks there are not
 * shown (inUse), and nothing can be placed on it.
 *
 * **A right-click on a placed deck shows Turn off on it**, for a few seconds: the
 * way out of one that covers its whole screen. A deck above fullscreen apps is
 * above a taskbar's menus too, and above an auto-hidden taskbar itself, so
 * nothing else on that screen can be counted on to be reached; what covers the
 * rest can always be clicked.
 *
 * **No touch runs an action unless the session is unlocked and active**
 * (services/session-lock.ts, failing closed); when that stops being so,
 * every touch in progress is let go, and the session lets go of every key.
 * **Nor while the deck's own screen is off** (refusal()), asked as each touch,
 * click, turn of the wheel or right-click begins and never otherwise: one already
 * down lifts as usual, and a power state that cannot be read counts as on.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The helper: beside the daemon in an install, or the checkout's build. */
export const PANEL_BIN = process.env.DECKHAND_PANEL_BIN ?? path.resolve(HERE, '../../panel/deckhand-panel');

/** How long a helper may take to show its surface. */
const READY_MS = 5000;
/** How long a placed deck may take to show its first page before the next on its screen is opened regardless. */
const SHOWN_MS = 1000;
/** How long a deck just placed stays there without the config saying so: the editor saves it within a second (DECKHAND_PLACED_HOLD_MS for tests). */
const OVERRIDE_MS = Number(process.env.DECKHAND_PLACED_HOLD_MS) || 10_000;
/** How long Turn off stays on a deck after a right-click (DECKHAND_OFFER_MS for tests). */
const OFFER_MS = Number(process.env.DECKHAND_OFFER_MS) || 6000;
/** It, among the images waiting to be sent; no control's id. */
const OFFER = '\0turn-off';
/** How long a helper may take to quit before it is stopped. */
const QUIT_MS = 2000;
/** After a helper failed, its deck is not listed again for this long, so a broken helper cannot respawn in a loop. */
const RETRY_AFTER_MS = 30_000;
/** What to do when the paired touchscreen cannot be opened: usually its access is missing. */
const TAP_AGAIN = 'Tap again in Settings › Decks pairs it again, which restores its access';

/** Why touch is not available, for the log (control/protocol.ts TouchState). */
const TOUCH_UNAVAILABLE: Record<string, string> = {
  failed: `its touchscreen could not be opened. ${TAP_AGAIN}`,
  missing: 'its touchscreen is not connected',
  'not-paired': 'it needs pairing with its touchscreen on this computer: Tap again in Settings › Decks',
};

/** How long a pairing waits for the tap (DECKHAND_PAIR_MS for tests). */
export const PAIR_MS = Number(process.env.DECKHAND_PAIR_MS) || 30_000;

/** Siblings already said to be unreadable, by deck and node: once each per daemon run, not on every attach. */
const unreadSiblingsSaid = new Set<string>();

interface Ready {
  output: string;
  width: number;
  height: number;
  scale: number;
  transform: number;
  surface: string;
  /** What a deck that fills its screen is drawn at, where that is not width × height: the screen's own pixels (GNOME). */
  pixels?: [width: number, height: number];
  /** A placed deck's screen's own scaling, where what is drawn, at `scale`, is made that size by the desktop (GNOME at 133%). */
  screenScale?: number;
}

/** The pixels a deck is drawn at. */
const drawnSize = ({ width, height, pixels }: Ready): { width: number; height: number } => (pixels ? { width: pixels[0], height: pixels[1] } : { width, height });

/** A placed deck: where it is and its frame, with its name, and the same as the helper takes it. */
interface Placed {
  place: NonNullable<VirtualDeckDef['place']>;
  frame: Frame;
  title: Title;
  box: DeckBox;
  text: string;
  /** All of it, to tell a change by. */
  key: string;
}

function placedOf(virtual: VirtualDeckDef, title: Title): Placed | null {
  if (!virtual.place) return null;
  const frame = frameOf(virtual.frame);
  return { place: virtual.place, frame, title, box: deckBox(virtual.place, frame), text: placeText(virtual.place, frame), key: JSON.stringify([virtual.place, frame, title]) };
}

/** A helper line, parsed: an object with `ev`, or null. */
function parseLine(line: string): ({ ev: string } & Record<string, unknown>) | null {
  try {
    const event = JSON.parse(line);
    return event && typeof event.ev === 'string' ? event : null;
  } catch {
    return null;
  }
}

class PanelDevice implements DeckDevice, PreviewDevice {
  readonly driver = 'virtual';
  geometry: DeckGeometry;
  private rects = new Map<string, { x: number; y: number; w: number; h: number }>();
  /** The controls in the panel's own order, bottom first: what overlaps resolve by, for touches and for drawing. */
  private controls: HitControl[] = [];
  /** Each control's last face, as handed to draw() (never changed): what an overlapping control's image is combined from. */
  private faces = new Map<string, Buffer>();
  /**
   * The keys drawn and not yet sent, by id: a key drawn twice before the first
   * went is sent once. Its image is made when it is sent, from the faces as
   * they are then — combined when queued, an overlapping key could carry a
   * face since replaced, and nothing would draw over it again.
   */
  private pending = new Set<string>();
  private inFlight = false;
  private canvas: Buffer | null = null;
  private redrawListeners: Array<() => void> = [];
  private inputListeners: Array<(event: ControlInput) => void> = [];
  private letGoListeners: Array<(reason: string) => void> = [];
  /** Told whenever touchState() may answer differently: the touchscreen opened, gone, failed, paired elsewhere; the session locked or unlocked. */
  private touchListeners: Array<() => void> = [];
  private exited = false;
  /** The helper's output went away with the screen still plugged in (a wake, on KWin); "ready" says it is back. */
  private outputLost = false;
  private generatedSaid = false;
  /** The helper was told the session is locked (tellLock). */
  private lockTold = false;
  private closing = false;
  readonly gone: Promise<void>;
  /** Each contact down, and the control it started on (null: it started on none). */
  private contacts = new Map<number, string | null>();
  /** How many contacts are down on each control: it goes up when the last lifts. */
  private pressedBy = new Map<string, number>();
  /** The sliders and dials on the panel: a touch on one is followed (panel.c's 'M'), and its movement passed on. */
  private valueControls = new Set<string>();
  /** The contact moving each slider or dial: the first finger on it, until it lifts. */
  private driving = new Map<string, number>();
  /** The touch devices last sent to the helper, as one string, so an unchanged scan sends nothing. */
  private touchSent = '';
  private touchscreen = '';
  /** The pairing whose touchscreen was last found (JSON), so one that goes away is "not connected", not "needs pairing". */
  private touchFoundFor: string | null = null;
  /** "Needs pairing on this computer" said for this pairing (JSON): once, not on every scan. */
  private elsewhereSaid: string | null = null;
  private touch: Exclude<TouchState, 'locked' | 'inactive' | 'unknown'> = 'not-paired';
  private stopLock: () => void;
  /** The refusal() last said, so not on every touch: once, until a touch counts again or the session unlocks. */
  private refusalSaid: string | null = null;
  /** What the helper was last told (panel/panel.c's 'B'); it starts at 100. */
  private brightness = 100;
  /**
   * The page's background (panel.c's 'G'): the one asked for, as JSON, and
   * its frame for the screen as it is — null for plain black, which the
   * canvas frame already is, so an opaque black page sends what it always
   * did. Sent after every canvas frame, which resets the helper's.
   */
  private background: PageBackgroundDef | undefined;
  private backgroundKey = 'null';
  private ground: Buffer | null = null;
  /** The screen size the ground was drawn for. */
  private groundSize = '';
  /** Bumped by each new background: a picture drawn for an older one is dropped. */
  private groundToken = 0;
  /** Refusals already logged, so a refused image is said once, not on every redraw. */
  private refusalsSaid = new Set<string>();
  /**
   * A placed deck's controls or screen changed, and its page has not been shown
   * since: the session is about to (setBackground), so nothing is drawn for what was.
   */
  private awaitingPage = true;
  /** A placed deck's background, drawn or being drawn, has not been sent: nothing else is, until it can all go together. */
  private groundWaiting = true;
  /** That background, once drawn. */
  private groundDrawn: Buffer | null = null;
  /** Pages the session is drawing the keys of now, between setBackground() and pageDrawn(). */
  private pagesDrawing = 0;
  /** The helper was told to show nothing new until every key has followed the background. */
  private holding = false;
  /** A placed deck's last framed background, and what it was drawn from: waking, and a page with the same one, draw nothing. */
  private framed: { key: string; frame: Buffer; look?: NameLook } | null = null;
  /** How its name is drawn on that background; undefined while it is not shown. */
  private look: NameLook | undefined;
  /** Asleep, and to be drawn so once the page's keys are known: which of them are empty is. */
  private asleepWaiting = false;
  /** The empty keys its dark shape was drawn without. */
  private asleepWithout = '';
  /** The controls with nothing on them, as of their last draw. */
  private empties = new Set<string>();
  /** Turn off, on the deck since a right-click: where it is, the contact on it and whether that is still over it, and when it goes. */
  private offer: { x: number; y: number; w: number; h: number; rgba: Buffer; contact: number | null; over: boolean; deadline: NodeJS.Timeout } | null = null;
  /** Where it has been, each to be drawn without it. */
  private offered: Array<{ x: number; y: number; w: number; h: number }> = [];
  /** Bumped by each right-click, and by whatever makes one still being answered wrong. */
  private offerToken = 0;
  private elsewhereListeners: Array<() => void> = [];
  private hasShown: () => void = () => undefined;
  /** A placed deck's first page has been sent to its helper. */
  readonly shown = new Promise<void>((resolve) => (this.hasShown = resolve));
  /**
   * While it is being placed (drivers/placing.ts): its picture goes here, whole,
   * each time it changes, and its own surface is taken down.
   */
  private sink: ((picture: Drawn, scale: number) => void) | null = null;
  /** Its background in that picture. */
  private sinkGround: Buffer | null = null;
  private hasSettled: (() => void) | null = null;
  private hasDrawn: () => void = () => undefined;
  /** …and every key of it: the helper shows it now. */
  readonly drawn = new Promise<void>((resolve) => (this.hasDrawn = resolve));
  private lastPanel: PanelDef | undefined;

  constructor(
    readonly id: string,
    public connector: string,
    private readonly proc: ChildProcessWithoutNullStreams,
    private readonly productName: string,
    private ready: Ready,
    /** The deck's default panel, read from the config when a layout has none of its own. */
    private readonly defaultPanel: () => PanelDef | undefined,
    /** Its screen's size from the EDID (0 when unknown), for the last-resort grid. */
    private readonly screenMm: { widthMm: number; heightMm: number },
    private readonly onExit: (expected: boolean, code: number | null) => void,
    private placed: Placed | null = null,
    /** What it is called, for its strip: the driver's to change, before it moves the deck. */
    public title: Title = { text: productName },
  ) {
    // Nothing to open: the desktop gives it the mouse.
    if (placed) this.touch = 'ready';
    this.geometry = geometryOfPanel(undefined, productName);
    const lines = readline.createInterface({ input: proc.stdout });
    lines.on('line', (line) => this.onLine(line));
    this.gone = new Promise((resolve) => proc.on('exit', () => resolve()));
    // A helper that dies with frames on their way breaks the pipe; its exit (below) is how that is handled.
    // Unheard, the write's EPIPE is an uncaught error, and it stops the daemon.
    proc.stdin.on('error', () => {});
    proc.on('exit', (code) => {
      this.exited = true;
      this.stopLock();
      sessionLock.release();
      onExit(this.closing, code);
    });
    sessionLock.acquire();
    this.tellLock();
    this.stopLock = sessionLock.onLockChange((state) => {
      this.tellLock();
      this.touchChanged();
      if (state === 'open') {
        this.refusalSaid = null;
        // "Touches work" only when they do: the touchscreen open, not just the session. Its screen is asked about only
        // when it is touched, so the line says that much itself.
        console.log(
          this.touch === 'ready'
            ? `[virtual] ${this.id}: the session is unlocked; ${this.placed ? 'clicks' : 'touches'} work while its screen is on`
            : `[virtual] ${this.id}: the session is unlocked; ${this.touch === 'opening' ? 'its touchscreen is being opened' : `touch is not available: ${TOUCH_UNAVAILABLE[this.touch]}`}`,
        );
        return;
      }
      console.log(`[virtual] ${this.id}: the session is ${state === 'unknown' ? 'in an unknown state' : state}; ${this.placed ? 'clicks' : 'touches'} do nothing`);
      this.letGoAll(`the session being ${state === 'unknown' ? 'unreadable' : state}`);
    });
  }

  /** Through X11 the helper itself keeps a placed deck clear of the desktop's panels, and the lock screen has other ones, or none. */
  private tellLock(): void {
    const locked = sessionLock.lockState() === 'locked';
    if (!this.placed || this.ready.surface !== 'x11-window' || locked === this.lockTold) return;
    this.lockTold = locked;
    this.write(lockFrame(locked));
  }

  private onLine(line: string): void {
    const event = parseLine(line);
    if (!event) return;
    switch (event.ev) {
      case 'drawn':
        this.inFlight = false;
        this.sendNext();
        break;
      case 'ready':
        // Being placed: its surface is down, and this one was on its way when it was taken down.
        if (this.sink) break;
        // A resize, or the output back: the helper's canvas is new and blank. Everything again.
        if (this.outputLost) {
          this.outputLost = false;
          console.log(`[virtual] ${this.id}: its output is back; drawing the panel again`);
        }
        this.ready = event as unknown as Ready;
        this.pending.clear();
        this.inFlight = false;
        if (this.placed) {
          // The session works its controls out for the new size, if it is one, and shows the page: setBackground() then sends it all.
          this.awaitPage();
          for (const listener of this.redrawListeners) listener();
          break;
        }
        this.writeCanvas();
        for (const listener of this.redrawListeners) listener();
        // A picture is drawn for the screen's size: a new size, a new picture — and a new generation,
        // so one still being drawn for the old size is dropped when it finishes (Codex, PR #10).
        if (this.groundSize !== this.sizeNow() && pictureOf(backgroundOf(this.background))) void this.drawGround(++this.groundToken);
        break;
      case 'touch':
        this.onTouch(event);
        break;
      case 'wheel': {
        // Over a slider or dial, and while a click would be taken.
        const control = this.controlUnder(event);
        if (control !== null && this.valueControls.has(control) && this.refusal() === null) this.emit({ control, edge: 'wheel', notches: Number(event.notches) });
        break;
      }
      case 'menu':
        void this.offerOff(Number(event.x), Number(event.y));
        break;
      case 'touch-open':
        if (event.device === this.touchscreen) {
          this.setTouch('ready');
          console.log(`[virtual] ${this.id}: reading touches from ${this.touchscreen}${sessionLock.lockState() === 'open' ? '; touches work while its screen is on' : ''}`);
        }
        break;
      case 'touch-failed':
        if (event.device === this.touchscreen) {
          this.setTouch('failed');
          console.error(`[virtual] ${this.id}: touch is not available: ${String(event.message)}. ${TAP_AGAIN}`);
        } else {
          console.error(`[virtual] ${this.id}: ${String(event.message)}`);
        }
        break;
      case 'touch-gone':
        if (event.device === this.touchscreen) {
          console.log(`[virtual] ${this.id}: its touchscreen went away; the panel stays, without touch`);
          this.setTouch('missing');
          // Sent again when a scan finds it back.
          this.touchSent = '';
        }
        break;
      case 'output-lost':
        // The screen is still plugged in (the daemon quits the helper when it
        // is not): it is asleep, waking, or turned off in the display
        // settings. The helper waits for the output; nothing held stays held.
        this.outputLost = true;
        console.log(`[virtual] ${this.id}: its output went away, the screen still plugged in; waiting for it`);
        this.letGoAll('its output going away');
        break;
      case 'error':
        console.error(`[virtual] ${this.id}: ${String(event.message)}`);
        break;
    }
  }

  /** A contact down or up: hit-tested on its way down, and belonging to that control until it lifts. */
  private onTouch(event: Record<string, unknown>): void {
    const contact = Number(event.contact);
    if (event.edge === 'move' && this.offer?.contact === contact) {
      this.offer.over = this.onOffer(event);
      return;
    }
    if (event.edge === 'move') {
      // Only a contact this driver followed, still on its control, and the one driving it.
      const control = this.contacts.get(contact);
      if (control === undefined || control === null || this.driving.get(control) !== contact) return;
      const rect = this.rects.get(control);
      if (!rect) return;
      this.emit({ control, edge: 'move', at: { x: Number(event.x) - rect.x, y: Number(event.y) - rect.y } });
      return;
    }
    if (event.edge === 'up') {
      if (!this.contacts.has(contact)) return; // never seen down, or let go already
      const control = this.contacts.get(contact) ?? null;
      this.contacts.delete(contact);
      if (this.offer?.contact === contact) {
        const { over } = this.offer;
        this.withdrawOffer();
        if (over) this.turnOff();
        return;
      }
      if (control === null) return;
      if (this.driving.get(control) === contact) this.driving.delete(control);
      const count = (this.pressedBy.get(control) ?? 1) - 1;
      if (count > 0) {
        this.pressedBy.set(control, count);
        return;
      }
      this.pressedBy.delete(control);
      this.emit({ control, edge: 'up' });
      return;
    }
    if (event.edge !== 'down' || this.contacts.has(contact)) return;
    const refusal = this.refusal();
    if (refusal !== null) {
      // Dropped, not queued: not in `contacts`, it is nothing until it lifts, whatever changes meanwhile.
      if (this.refusalSaid !== refusal) console.log(`[virtual] ${this.id}: a ${this.placed ? 'click' : 'touch'} while ${refusal}: ignored`);
      this.refusalSaid = refusal;
      return;
    }
    this.refusalSaid = null;
    if (this.offer) {
      // As a menu is: pressed, or put away by a click anywhere else, which does nothing more.
      this.contacts.set(contact, null);
      if (!this.onOffer(event)) return this.withdrawOffer();
      if (this.offer.contact !== null) return;
      this.offer.contact = contact;
      this.offer.over = true;
      this.write(followFrame(contact));
      return;
    }
    const control = this.controlUnder(event);
    this.contacts.set(contact, control);
    if (control === null) {
      // A placed deck has room between its keys: a click there presses nothing, and wakes one asleep.
      if (this.placed) for (const listener of this.elsewhereListeners) listener();
      return;
    }
    const count = (this.pressedBy.get(control) ?? 0) + 1;
    this.pressedBy.set(control, count);
    if (count !== 1) return;
    if (!this.valueControls.has(control)) {
      this.emit({ control, edge: 'down' });
      return;
    }
    // A slider or dial: its finger's movement is what moves it, so the helper follows this contact.
    const rect = this.rects.get(control)!;
    this.driving.set(control, contact);
    this.write(followFrame(contact));
    this.emit({ control, edge: 'down', at: { x: Number(event.x) - rect.x, y: Number(event.y) - rect.y } });
  }

  /**
   * Why nothing begun on the deck now counts, if anything. The session first:
   * what the lock refuses is the lock's, dark or not. Then its own screen
   * being off, asked of the kernel at that moment: a key nobody can see is
   * not pressed, and nothing here wakes the screen.
   */
  private refusal(): string | null {
    const lock = sessionLock.lockState();
    if (lock !== 'open') return `the session is ${lock}`;
    return isScreenOff(this.connector) ? 'its screen is off' : null;
  }

  /** The control a point is on: the one seen there, so never an empty one that is hidden. */
  private controlUnder(event: Record<string, unknown>): string | null {
    const seen = this.placed?.frame.hideEmpty && this.empties.size > 0 ? this.controls.filter((c) => !this.empties.has(c.id)) : this.controls;
    return controlAt(seen, Number(event.x), Number(event.y));
  }

  private onOffer(event: Record<string, unknown>): boolean {
    const { x, y, w, h } = this.offer!;
    return Number(event.x) >= x && Number(event.x) < x + w && Number(event.y) >= y && Number(event.y) < y + h;
  }

  /** A right-click: Turn off, beside it and whole on the deck. Wakes a deck asleep, as any click does, and presses nothing. */
  private async offerOff(x: number, y: number): Promise<void> {
    if (!this.placed || this.sink || this.refusal() !== null) return;
    const token = ++this.offerToken;
    for (const listener of this.elsewhereListeners) listener();
    const { scale } = this.ready;
    const { box } = this.placed;
    const deck = { x: pixels(box.room.left, scale), y: pixels(box.room.top, scale), w: pixels(box.width, scale), h: pixels(box.height, scale) };
    const drawn = await offButton(scale, box);
    if (token !== this.offerToken || this.exited || this.sink) return;
    this.withdrawOffer();
    const within = (at: number, from: number, full: number, size: number) => Math.max(from, Math.min(Math.round(at), from + full - size));
    const deadline = setTimeout(() => this.withdrawOffer(), OFFER_MS);
    deadline.unref();
    this.offer = { x: within(x + 2 * scale, deck.x, deck.w, drawn.width), y: within(y + 2 * scale, deck.y, deck.h, drawn.height), w: drawn.width, h: drawn.height, rgba: drawn.rgba, contact: null, over: false, deadline };
    this.pending.add(OFFER);
    this.sendNext();
  }

  /** Turn off goes, and what was under it is drawn again; `redrawn`: all of it is about to be anyway. */
  private withdrawOffer(redrawn = false): void {
    if (redrawn) {
      this.offerToken++;
      this.offered = [];
      this.pending.delete(OFFER);
    }
    if (!this.offer) return;
    const { x, y, w, h, deadline } = this.offer;
    clearTimeout(deadline);
    this.offer = null;
    if (redrawn) return;
    this.offered.push({ x, y, w, h });
    this.pending.add(OFFER);
    this.sendNext();
  }

  private turnOff(): void {
    console.log(`[virtual] ${this.id}: turned off by its own button`);
    try {
      power.setPower(this.id, false);
    } catch (err) {
      console.error(`[virtual] ${this.id}: ${(err as Error).message}`);
    }
  }

  private emit(event: ControlInput): void {
    for (const listener of this.inputListeners) listener(event);
  }

  /** Forget every touch in progress, and ask the session to let go of everything held. */
  private letGoAll(reason: string): void {
    this.contacts.clear();
    this.pressedBy.clear();
    this.driving.clear();
    this.offerToken++;
    this.withdrawOffer();
    for (const listener of this.letGoListeners) listener(reason);
  }

  private write(chunk: Buffer): void {
    // Not after close(): a draw still on its way when the deck closed has nowhere to go.
    if (!this.exited && !this.proc.stdin.writableEnded) this.proc.stdin.write(chunk);
  }

  private sendNext(): void {
    if (this.sink) return this.sendPicture();
    if (this.inFlight || (this.placed && (this.groundWaiting || this.pagesDrawing > 0 || this.brightness === 0))) return;
    const next = this.pending.values().next();
    if (next.done) {
      if (this.holding) this.hold(false);
      return;
    }
    const control = next.value;
    this.pending.delete(control);
    // Where Turn off was comes before where it is now.
    const rect = control === OFFER ? (this.offered.shift() ?? this.offer) : this.rects.get(control);
    if (control === OFFER && (this.offered.length > 0 || (this.offer && rect !== this.offer))) this.pending.add(OFFER);
    if (!rect || (control !== OFFER && !this.faces.has(control))) return this.sendNext();
    this.inFlight = true;
    for (const part of imageFrameParts(rect.x, rect.y, rect.w, rect.h, this.imageAt(rect))) this.write(part);
  }

  /**
   * Give the helper the paired touchscreen and its siblings, or none: at
   * opening, and on each scan, so a touchscreen plugged back in is read
   * again. Sends nothing when nothing changed.
   */
  syncTouch(touch: TouchDeviceDef | undefined, nodes: () => InputNode[], claimed: () => ReadonlySet<string> = () => new Set()): void {
    if (this.exited) return;
    if (!touch) {
      this.setTouch('not-paired');
      this.sendTouch('', []);
      return;
    }
    const found = findTouch(nodes(), touch);
    const pairing = JSON.stringify(touch);
    if (!found) {
      // A pairing not found since the config gave it, with a touchscreen of
      // its model connected and no other deck's: it is for another port or
      // another computer (a config restored from one) — Tap again pairs it
      // here. One found earlier that has gone is unplugged, whatever else is
      // connected. Never read without the tap: Deckhand reads only the
      // touchscreen tapped.
      if (this.touchFoundFor !== pairing && pairedElsewhere(nodes(), touch, claimed())) {
        if (this.elsewhereSaid !== pairing) console.log(`[virtual] ${this.id}: its pairing names a touchscreen on another USB port or another computer; the panel shows, without touch, until Tap again in Settings › Decks pairs it on this computer`);
        this.elsewhereSaid = pairing;
        this.setTouch('not-paired');
      } else {
        if (this.touch !== 'missing') console.log(`[virtual] ${this.id}: its touchscreen is not connected; the panel shows, without touch`);
        this.setTouch('missing');
      }
      this.sendTouch('', []);
      return;
    }
    this.touchFoundFor = pairing;
    this.elsewhereSaid = null;
    // A sibling this process may not open is expected — access is given to the
    // paired touchscreen alone — so it is not sent to fail, and said once, not
    // as an error on every attach.
    const siblings = found.siblings.filter((sibling) => {
      if (readable(sibling)) return true;
      const said = `${this.id} ${sibling.devnode}`;
      if (!unreadSiblingsSaid.has(said)) {
        unreadSiblingsSaid.add(said);
        console.log(
          `[virtual] ${this.id}: not grabbing ${sibling.node} (${sibling.name}), another node of its touchscreen: Deckhand may not read it, ` +
            `as pairing gives access to the touchscreen itself only, for the user who paired it. ${sibling.absolute ? 'It can report positions, so any touch the panel sent through it would reach the desktop.' : 'It cannot report positions.'}`,
        );
      }
      return false;
    });
    const entries: Array<['t' | 's', string]> = [['t', found.touchscreen.devnode], ...siblings.map((s) => ['s', s.devnode] as ['s', string])];
    const before = this.touchSent;
    this.sendTouch(found.touchscreen.devnode, entries);
    // Until the helper says it opened it.
    if (this.touchSent !== before) this.setTouch('opening');
  }

  private sendTouch(touchscreen: string, entries: Array<['t' | 's', string]>): void {
    const key = JSON.stringify(entries);
    if (key === this.touchSent) return;
    this.touchSent = key;
    this.touchscreen = touchscreen;
    // A touch in progress on a device being replaced will never lift.
    if (this.contacts.size > 0) this.letGoAll('its touchscreen changing');
    this.write(touchFrame(entries.length > 0 ? 1 : 0, entries));
  }

  touchState(): TouchState {
    const lock = sessionLock.lockState();
    if (this.touch === 'ready' && lock !== 'open') return lock;
    return this.touch;
  }

  onInput(listener: (event: ControlInput) => void): void {
    this.inputListeners.push(listener);
  }

  onError(_listener: (err: unknown) => void): void {}

  onRedraw(listener: () => void): void {
    this.redrawListeners.push(listener);
  }

  onLetGo(listener: (reason: string) => void): void {
    this.letGoListeners.push(listener);
  }

  onTouchElsewhere(listener: () => void): void {
    this.elsewhereListeners.push(listener);
  }

  onTouchState(listener: () => void): void {
    this.touchListeners.push(listener);
  }

  /** Every change of touch goes through here, so whoever shows it (the editor, `deckhand status`) is told. */
  private setTouch(state: Exclude<TouchState, 'locked' | 'inactive' | 'unknown'>): void {
    if (this.touch === state) return;
    this.touch = state;
    this.touchChanged();
  }

  private touchChanged(): void {
    for (const listener of this.touchListeners) listener();
  }

  /**
   * A page as this deck's geometry: the page's own panel, else the deck's
   * default (a page made by hand in config.json may have none), else — no
   * panel anywhere — a Medium grid for this screen. **Never
   * zero keys** (found on both machines, 2026-10-17: a later profile attached
   * the deck with "0 keys, no screens").
   */
  layoutFrom(layout: LayoutDef, page: string): DeckGeometry {
    // A panel with no controls is never shown (answer 2): the page falls back as one with no panel does.
    let panel = showable(pagePanelOf(layout, page)) ?? showable(this.defaultPanel());
    if (this.placed) {
      const { place, frame } = this.placed;
      panel ??= makePanel({ ...place.size, tight: true }, 'medium');
      this.lastPanel = panel;
      // A grid is made again for the deck's size, its labels as large as they were set; a custom page is scaled to it.
      panel = remakeGrid(panel, place.size);
      return placedGeometry(geometryOfPanel(panel, this.productName), place, frame, this.ready);
    }
    if (!panel) {
      panel = makePanel({ width: this.ready.width, height: this.ready.height, widthMm: this.screenMm.widthMm, heightMm: this.screenMm.heightMm }, 'medium');
      if (!this.generatedSaid) {
        this.generatedSaid = true;
        console.log(`[virtual] ${this.id}: no panel in the config for it; showing a Medium grid for its screen`);
      }
    }
    const made = geometryOfPanel(panel, this.productName);
    return this.ready.pixels ? geometryAt(made, drawnSize(this.ready), OUTLINE_PX) : made;
  }

  showGeometry(geometry: DeckGeometry): void {
    this.geometry = geometry;
    this.rects = new Map(geometry.keys.map((k) => [k.id, { x: k.x, y: k.y, w: k.width ?? 0, h: k.height ?? 0 }]));
    // In the panel's order (z), not reading order, so the later of two overlapping controls is on top.
    this.controls = [...geometry.keys]
      .sort((a, b) => (a.z ?? a.index) - (b.z ?? b.index))
      .map((k) => ({ id: k.id, x: k.x, y: k.y, w: k.w, h: k.h, shape: k.shape, radius: k.radius }));
    this.valueControls = new Set(geometry.keys.filter((k) => k.kind === 'slider' || k.kind === 'dial').map((k) => k.id));
    this.faces.clear();
    this.empties.clear();
    this.blanks.clear();
    // A touch that started on the old controls belongs to none of the new
    // ones; the session lets go of what was held on a panel change.
    this.contacts.clear();
    this.pressedBy.clear();
    this.driving.clear();
    this.pending.clear();
    const size = geometry.canvas ?? { width: 0, height: 0 };
    this.canvas = canvasFrame(size.width, size.height);
    if (this.placed) {
      this.awaitPage();
      return;
    }
    this.writeCanvas();
  }

  /** The canvas frame, which clears the screen to opaque black, then the page's background if it has one. */
  private writeCanvas(): void {
    if (this.canvas) this.write(this.canvas);
    if (this.ground) this.write(this.ground);
  }

  /**
   * The page's background, on every page shown. The same again does nothing;
   * another repaints the screen: a colour at once, an image once it is drawn
   * (the old background stays until then), then every key again from its last
   * face. Plain black is the canvas frame itself.
   */
  setBackground(background: PageBackgroundDef | undefined): void {
    const key = JSON.stringify(isPlainBlack(background) ? null : background);
    if (this.placed) {
      // Another page, or this one again: what Turn off was asked for over is being drawn anew.
      this.offerToken++;
      this.withdrawOffer();
      this.pagesDrawing++;
      if (key === this.backgroundKey && !this.awaitingPage) return;
      this.backgroundKey = key;
      this.background = isPlainBlack(background) ? undefined : background;
      void this.drawPlaced();
      return;
    }
    if (key === this.backgroundKey) return;
    this.backgroundKey = key;
    this.background = isPlainBlack(background) ? undefined : background;
    const token = ++this.groundToken;
    if (!pictureOf(backgroundOf(this.background))) {
      this.ground = this.background ? this.groundFrameOf(colorGround(this.background)) : null;
      this.groundSize = '';
      this.repaintAll();
      return;
    }
    void this.drawGround(token);
  }

  /** A placed deck whose controls or screen just changed: what it shows stays as it is until its page is shown again. */
  private awaitPage(): void {
    this.withdrawOffer(true);
    this.groundToken++;
    this.awaitingPage = true;
    this.groundWaiting = true;
    this.groundDrawn = null;
  }

  /** Every key of a page shown has been drawn (or failed to be). */
  pageDrawn(): void {
    if (!this.placed) return;
    this.pagesDrawing--;
    if (this.pagesDrawing > 0) return;
    // Asleep, and another page's keys or an edit's: its dark shape is drawn again if other keys are empty now.
    if (this.asleepWaiting || (this.brightness === 0 && this.placed.frame.hideEmpty && !this.groundWaiting && this.asleepWithout !== [...this.empties].sort().join())) return void this.drawPlaced();
    if (this.groundDrawn) return this.sendPlaced();
    // The same background and controls as the page before: its keys alone, but seen at once all the same.
    if (this.groundWaiting || this.brightness === 0 || this.pending.size === 0) return;
    this.hold(true);
    this.sendNext();
  }

  /** Have the helper show nothing new, or all it has been sent since. */
  private hold(on: boolean): void {
    if (this.sink) return;
    this.write(holdFrame(on));
    this.holding = on;
    if (on) return;
    this.hasDrawn();
    this.hasSettled?.();
    this.hasSettled = null;
  }

  /**
   * A placed deck's whole picture but its controls — the frame with the page's
   * background in it, or the dark shape of a deck asleep — drawn, then sent
   * (sendPlaced). Dropped if a newer one was asked for meanwhile.
   */
  private async drawPlaced(): Promise<void> {
    const placed = this.placed!;
    const token = ++this.groundToken;
    this.awaitingPage = false;
    this.groundWaiting = true;
    this.groundDrawn = null;
    const asleep = this.brightness === 0;
    this.asleepWaiting = asleep && placed.frame.hideEmpty && this.pagesDrawing > 0;
    if (this.asleepWaiting) return;
    const { width, height, scale, screenScale } = this.ready;
    const key = JSON.stringify([this.backgroundKey, placed.key, width, height, scale, screenScale]);
    const kept = !asleep && this.framed?.key === key ? this.framed : null;
    let ground = kept?.frame;
    if (ground) this.setLook(kept?.look);
    else if (asleep) {
      this.asleepWithout = [...this.empties].sort().join();
      const keys = this.geometry.keys.filter((k) => !(placed.frame.hideEmpty && this.empties.has(k.id)));
      const drawn = await renderAsleep(placed.place, placed.frame, this.ready, keys);
      if (token !== this.groundToken || this.exited) return;
      ground = this.groundFrameOf(drawn);
    } else {
      await testGroundDelay(this.ready);
      const drawn = await renderFramed(this.background, placed.place, placed.frame, this.ready, placed.title);
      if (token !== this.groundToken || this.exited) return;
      this.sayRefused(drawn);
      ground = this.groundFrameOf(drawn);
      // Not one whose image was refused: the file may be put right.
      if (!drawn.refused) this.framed = { key, frame: ground, ...(drawn.name ? { look: drawn.name } : {}) };
      this.setLook(drawn.name);
    }
    this.groundDrawn = ground;
    this.sendPlaced();
  }

  /** How its name is drawn changed: the editor draws it the same. */
  private setLook(look: NameLook | undefined): void {
    if (JSON.stringify(look) === JSON.stringify(this.look)) return;
    this.look = look;
    this.touchChanged();
  }

  nameLook(): NameLook | undefined {
    return this.look;
  }

  /**
   * Send a placed deck's background and every key after it, once the
   * background is drawn and the session has drawn the page's keys. The helper
   * shows none of it until the last key is in place, then all of it.
   */
  private sendPlaced(): void {
    if (!this.groundDrawn || this.pagesDrawing > 0) return;
    if (this.sink) {
      // The picture's pixels, without the frame's head.
      this.sinkGround = this.groundDrawn.subarray(this.groundDrawn.length - this.ready.width * this.ready.height * 4);
      this.groundDrawn = null;
      this.groundWaiting = false;
      this.hasShown();
      for (const id of this.faces.keys()) this.pending.add(id);
      if (this.pending.size === 0) this.pending.add('');
      return this.sendPicture();
    }
    const asleep = this.brightness === 0;
    this.hold(true);
    this.write(brightnessFrame(asleep ? 100 : this.brightness));
    if (this.canvas) this.write(this.canvas);
    this.write(this.groundDrawn);
    this.groundDrawn = null;
    this.groundWaiting = false;
    this.hasShown();
    this.pending.clear();
    if (asleep) return this.hold(false);
    for (const id of this.faces.keys()) this.pending.add(id);
    if (this.offer) this.pending.add(OFFER);
    this.sendNext();
  }

  /** The whole deck as one picture, for where it is being placed: its background, and every control over it. */
  private sendPicture(): void {
    if (!this.sink || !this.sinkGround || this.groundWaiting || this.pagesDrawing > 0 || this.pending.size === 0) return;
    this.pending.clear();
    const { width: w, height: h, scale } = this.ready;
    const layers: PlacedFace[] = [{ x: 0, y: 0, w, h, rgba: this.sinkGround }];
    for (const c of this.brightness === 0 ? [] : this.controls) {
      const face = this.faces.get(c.id);
      const r = this.rects.get(c.id);
      if (face && r) layers.push({ x: Math.round(r.x), y: Math.round(r.y), w: r.w, h: r.h, rgba: face });
    }
    this.sink({ width: w, height: h, rgba: composeBox({ x: 0, y: 0, w, h }, layers) }, scale);
  }

  /** Taken down to be placed: what is held is let go, and its picture goes to the sink from now on. */
  startPreview(sink: (picture: Drawn, scale: number) => void): void {
    this.withdrawOffer(true);
    this.sink = sink;
    this.letGoAll('being placed');
    this.write(whereFrame(''));
    this.pending.clear();
    this.inFlight = this.holding = false;
  }

  previewAt(virtual: VirtualDeckDef, { scale, screenScale }: Scaling): void {
    const next = placedOf(virtual, this.title);
    if (!this.sink || !next) return;
    const { width, height, room } = next.box;
    this.placed = next;
    this.ready = { ...this.ready, scale, screenScale, width: pixels(room.left + width + room.right, scale), height: pixels(room.top + height + room.bottom, scale) };
    this.awaitPage();
    for (const listener of this.redrawListeners) listener();
  }

  /** Placed, or put back: its surface made there, above the others. Resolves once its page is on it. */
  endPreview(virtual: VirtualDeckDef, connector: string): Promise<void> {
    const settled = new Promise<void>((resolve) => (this.hasSettled = resolve));
    this.sink = this.sinkGround = null;
    this.moveTo(virtual, connector, true);
    return settled;
  }

  /** No longer placed, and nowhere to go: it is about to be closed. */
  stopPreview(): void {
    this.sink = null;
  }

  beingPlaced(): boolean {
    return this.sink !== null;
  }

  shownPanel(): PanelDef | undefined {
    return this.lastPanel;
  }

  /** Shown at a place on a screen: the same one, moved (setPlace), or another, on a surface made there. */
  moveTo(virtual: VirtualDeckDef, connector: string, again = false): void {
    if (connector === this.connector && !again) return this.setPlace(virtual);
    const next = placedOf(virtual, this.title);
    if (!next) return;
    this.connector = connector;
    this.placed = next;
    this.outputLost = false;
    this.letGoAll('being moved to another place');
    this.awaitPage();
    this.write(placeFrame(next.text));
    this.write(whereFrame(connector));
  }

  /**
   * The deck's place or frame in the config changed while it is shown. The
   * helper says "ready" again when its picture has another size, and
   * everything is then drawn again. With the picture the same size it says
   * nothing: the session is asked to work the controls out again if they can
   * have moved inside it, and otherwise only a change of frame draws.
   */
  setPlace(virtual: VirtualDeckDef): void {
    const next = placedOf(virtual, this.title);
    if (!next || !this.placed || next.key === this.placed.key) return;
    const was = this.placed;
    this.placed = next;
    if (next.text !== was.text) this.write(placeFrame(next.text));
    if (JSON.stringify(next.box) !== JSON.stringify(was.box)) this.awaitPage();
    else if (JSON.stringify([next.place.size, next.frame.padding, next.frame.hideEmpty]) !== JSON.stringify([was.place.size, was.frame.padding, was.frame.hideEmpty])) {
      this.awaitPage();
      for (const listener of this.redrawListeners) listener();
    } else if (!this.awaitingPage && JSON.stringify([next.frame, next.frame.name && next.title]) !== JSON.stringify([was.frame, was.frame.name && was.title])) void this.drawPlaced();
  }

  private sayRefused(ground: Ground): void {
    if (!ground.refused || this.refusalsSaid.has(ground.refused)) return;
    this.refusalsSaid.add(ground.refused);
    console.error(`[virtual] ${this.id}: the page's background picture is refused, so its colour alone is shown: ${ground.refused}`);
  }

  /** What a background's picture is drawn for now: the pixels, and the width they stand for, which is how large a repeated image is. */
  private sizeNow(): string {
    const { width, height } = drawnSize(this.ready);
    return `${width}x${height} for ${this.ready.width}`;
  }

  /** Draw the background's picture for the screen as it is, then show it; dropped if another background came since. */
  private async drawGround(token: number): Promise<void> {
    const size = drawnSize(this.ready);
    // From here on: the size is told again before this is drawn, and one that is then asked for is to be drawn, even the last.
    this.groundSize = this.sizeNow();
    await testGroundDelay(size);
    // A repeated image is as large against the keys as they are laid out, at whatever pixels both are drawn.
    const ground = await renderGround(this.background, size.width, size.height, size.width / this.ready.width);
    if (token !== this.groundToken || this.exited) return;
    this.sayRefused(ground);
    this.ground = this.groundFrameOf(ground);
    this.repaintAll();
  }

  private groundFrameOf(ground: Ground): Buffer {
    return groundFrame(ground.color, ground.alpha, ground.picture);
  }

  /**
   * The background again, then every key from its last face: what a background
   * change needs. The background frame repaints the whole screen itself; going
   * back to plain black is the canvas frame, which is that.
   */
  private repaintAll(): void {
    if (!this.canvas) return;
    this.write(this.ground ?? this.canvas);
    for (const id of this.faces.keys()) this.pending.add(id);
    this.sendNext();
  }

  async draw(control: string, rgba: Buffer, empty = false): Promise<void> {
    const rect = this.rects.get(control);
    if (!rect) throw new Error(`no key "${control}" on this panel`);
    // Refused here, where it is one key's failure: found when it is sent, it would stop every face after it.
    if (rgba.length !== rect.w * rect.h * 4) throw new Error(`key "${control}" is ${rect.w}×${rect.h}, which is not the size of the image drawn for it`);
    if (empty) this.empties.add(control);
    else this.empties.delete(control);
    this.faces.set(control, empty && this.placed?.frame.hideEmpty ? this.blank(rgba.length) : rgba);
    this.pending.add(control);
    this.sendNext();
  }

  /** A control not drawn: clear all over, one picture for all its size, kept only while these controls are shown. */
  private blanks = new Map<number, Buffer>();
  private blank(length: number): Buffer {
    const made = this.blanks.get(length) ?? Buffer.alloc(length);
    this.blanks.set(length, made);
    return made;
  }

  /**
   * What to send for a control's box: its own face, or — when another control's
   * box overlaps it — every control touching it, combined in the
   * panel's order (panel-compose.ts), since the helper puts the background
   * under the whole rectangle. A control with no overlap costs nothing more.
   * Turn off, while it is shown, is over them all; where it was, they are drawn
   * without it.
   */
  private imageAt(rect: { x: number; y: number; w: number; h: number }): Buffer {
    const target = { x: Math.round(rect.x), y: Math.round(rect.y), w: rect.w, h: rect.h };
    const layers: PlacedFace[] = [];
    for (const c of this.controls) {
      const face = this.faces.get(c.id);
      const r = this.rects.get(c.id);
      if (!face || !r) continue;
      const box = { x: Math.round(r.x), y: Math.round(r.y), w: r.w, h: r.h };
      if (boxesOverlap(box, target)) layers.push({ ...box, rgba: face });
    }
    if (this.offer && boxesOverlap(this.offer, target)) layers.push(this.offer);
    const [only] = layers;
    return layers.length === 1 && only.x === target.x && only.y === target.y && only.w === target.w && only.h === target.h ? only.rgba : composeBox(target, layers);
  }

  async clear(): Promise<void> {
    this.pending.clear();
    this.write(clearFrame());
  }

  /** Dimmed by the helper, not the screen's own backlight: Plasma's control moved most monitors too little to use. */
  readonly dimsInSoftware = true;

  /**
   * The level alone: the helper keeps the screen drawn at full brightness and
   * dims it as it shows each frame, so nothing is cleared or sent again. A
   * slider dragged quickly sends a few bytes a step, and the helper shows the
   * newest level it has read — never a backlog of redraws, never a black
   * screen between them (panel/panel.c's 'B').
   */
  async setBrightness(percent: number): Promise<void> {
    if (percent === this.brightness) return;
    const was = this.brightness;
    this.brightness = percent;
    if (percent === 0) this.withdrawOffer(true);
    // A placed deck falling asleep or waking is drawn again: at 0 it keeps its shape, very dark, rather than going black.
    if (this.placed && (percent === 0 || was === 0)) {
      if (!this.awaitingPage) void this.drawPlaced();
      return;
    }
    this.write(brightnessFrame(percent));
  }

  /** Whether a background turned down shows what is behind the deck: not where it is a full-screen window, as far as is known (GNOME). */
  seesThrough(): boolean {
    return this.ready.surface !== 'fullscreen-window';
  }

  /** Whether it is a deck placed on its screen rather than one that fills it. */
  isPlaced(): boolean {
    return this.placed !== null;
  }

  /** The connector it is shown on now: found by its screen's EDID, so not always its config's `output`. */
  output(): string {
    return this.connector;
  }

  /** What its screen is called among those connected: set at every scan. */
  named = '';
  screenName(): string {
    return this.named || this.connector;
  }

  /** How many of its screen's pixels one unit of a placed deck is; undefined for one that fills its screen, laid out in pixels. */
  pixelScale(): number | undefined {
    return this.placed ? this.ready.screenScale ?? this.ready.scale : undefined;
  }

  /** The screen as the helper last reported it. */
  screen(): Ready {
    return this.ready;
  }

  async close(): Promise<void> {
    this.closing = true;
    this.withdrawOffer(true);
    if (this.exited) return;
    this.write(quitFrame());
    this.proc.stdin.end();
    const deadline = setTimeout(() => this.proc.kill('SIGTERM'), QUIT_MS);
    await this.gone;
    clearTimeout(deadline);
  }
}

/**
 * Tests only: DECKHAND_TEST_GROUND_DELAY="1920x720:700" holds back a background
 * drawn for that screen size by that many milliseconds, so a test can make an
 * older render finish after a newer one (smoke-virtual). Unset, nothing.
 */
async function testGroundDelay(size: { width: number; height: number }): Promise<void> {
  const [at, ms] = (process.env.DECKHAND_TEST_GROUND_DELAY ?? '').split(':');
  if (at === `${size.width}x${size.height}` && Number(ms) > 0) await new Promise((resolve) => setTimeout(resolve, Number(ms)));
}

/**
 * Start a helper on an output — at a place on it, for a placed deck — and wait
 * until its surface is shown. Resolves null, logged, if it is not;
 * 'unplaceable' when this desktop has no way to place one.
 */
function startHelper(id: string, output: string, place?: string): Promise<{ proc: ChildProcessWithoutNullStreams; ready: Ready } | 'unplaceable' | null> {
  return new Promise((resolve) => {
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(PANEL_BIN, ['--output', output, ...(place ? ['--place', place] : [])], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      console.error(`[virtual] cannot start ${PANEL_BIN}: ${(err as Error).message}`);
      resolve(null);
      return;
    }
    let settled = false;
    const settle = (value: { proc: ChildProcessWithoutNullStreams; ready: Ready } | 'unplaceable' | null, why?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      lines.close();
      if (value === null) {
        console.error(`[virtual] ${id} on ${output}: ${why}`);
        proc.kill('SIGTERM');
      }
      resolve(value);
    };
    const deadline = setTimeout(() => settle(null, `the panel did not appear within ${READY_MS / 1000} s`), READY_MS);
    const lines = readline.createInterface({ input: proc.stdout });
    lines.on('line', (line) => {
      const event = parseLine(line);
      if (event?.ev === 'ready') settle({ proc, ready: event as unknown as Ready });
      else if (event?.ev === 'unplaceable') settle('unplaceable');
      else if (event?.ev === 'error') settle(null, String(event.message));
    });
    proc.stderr.on('data', (chunk: Buffer) => console.error(`[virtual] ${id}: ${chunk.toString().trim()}`));
    proc.on('error', (err) => settle(null, `cannot start ${PANEL_BIN}: ${err.message}`));
    proc.on('exit', (code) => settle(null, `the panel exited (${code})`));
  });
}

/** The screens connected, and which each is, in a line to compare with another. */
const signatureOf = (screens: ReadonlyArray<Screen>): string => screens.map((s) => `${s.connector}=${s.key}`).join(',');

/**
 * Whether a display event changed anything a virtual deck cares about. A
 * DRM "change" on the card is the GPU's hotplug signal, and some come in
 * bursts with no screen coming or going (seen on the laptop: one every ~9 s
 * for two minutes, nothing plugged — a monitor going in and out of standby,
 * probably). So: with no virtual deck configured, never; otherwise only when
 * the connected screens or their keys differ from the last look — a few small
 * sysfs reads, instead of a rescan of every driver.
 */
export function screenChangeFilter(wanted: () => boolean, drmDir?: string): () => boolean {
  const signature = () => signatureOf(listScreens(drmDir));
  let last = signature();
  return () => {
    if (!wanted()) return false;
    const now = signature();
    if (now === last) return false;
    last = now;
    return true;
  };
}

/** What each connected screen is called (src/screen-name.ts), by its connector. */
function namesOf(screens: ReadonlyArray<Screen>): Map<string, string> {
  const all = screens.map((s) => ({ connector: s.connector, builtIn: s.builtIn, name: s.edid?.name }));
  return new Map(all.map((s) => [s.connector, screenName(s, all)]));
}

/** What a pairing found (control/protocol.ts). */
export type Pairing = PairReply;

/** Why a pairing did not pair. `code` is the control socket's. */
export class PairingError extends Error {
  constructor(
    readonly code: 'not_found' | 'busy' | 'action_failed' | 'cancelled' | 'unplaceable',
    message: string,
  ) {
    super(message);
  }
}
/** Placing that ended with nothing placed: why, in the journal, and as the one who asked is told. */
function notPlaced(err: unknown): unknown {
  if (!(err instanceof PlacingError)) return err;
  console.log(`[virtual] nothing was placed: ${err.message}`);
  return new PairingError(err.code, err.message);
}

/** A deck to be made (`placeNew`). */
export interface NewDeckWanted {
  /** The connector of the screen chosen for it. */
  output: string;
  name: string;
  /** Its keys; absent, it is drawn out instead. */
  grid?: { columns: number; rows: number; key: number };
  background?: PageBackgroundDef;
  /** With its name on it. */
  showName?: boolean;
}
export interface NewDeckPlaced {
  output: string;
  place: PlaceDef;
  /** Its page's area in millimetres, by the desktop's usual 96 units to the inch where the screen's size is not known. */
  widthMm: number;
  heightMm: number;
}

export interface VirtualDriver extends DeckDriver {
  /** The connected screens, and the touchscreens, for setting a virtual deck up. */
  screens(): { screens: Screen[]; touchscreens: InputNode[] };
  /** Whether this desktop can place a deck on a screen; null when it cannot be asked. Asked once, of a helper that shows nothing. */
  canPlace(): Promise<boolean | null>;
  /**
   * Show "Tap this screen" on a connector and wait for a touchscreen to be
   * touched: the one touched is that screen's — nothing else links a
   * touchscreen to its screen. A virtual deck on that screen is closed meanwhile, and
   * comes back after. Ends early, rejected, when `signal` aborts. `forPlaced`:
   * for the decks placed there, whose touches the desktop gives them, and not to
   * make a deck of it, as the screen then says. They stay where they are, and only the
   * touchscreens touchAstray is about are read, and held from the desktop.
   */
  pair(connector: string, signal?: AbortSignal, forPlaced?: boolean): Promise<Pairing>;
  /** On GNOME, the connectors of the screens a tap can be made for, for a deck placed on one (services/gnome-touch-map.ts). */
  touchAstray(): Promise<TouchAstrayReply>;
  /**
   * Another number is a reason to ask that again: the screens connected are others, or the touchscreens no deck is paired with. 0 where
   * there is nothing to ask: no such touchscreen, or no deck placed on a screen.
   */
  touchVersion(): number;
  /**
   * Let every placed deck that is on be put somewhere else, on any screen, by
   * hand (drivers/placing.ts): resolves with where each one moved or resized
   * was put, once Done is clicked, and shows them there at once. Rejects on
   * Esc, or when `signal` aborts, with every deck back where it was. The daemon
   * writes nothing: the caller saves it.
   */
  place(signal?: AbortSignal): Promise<PlacedOn[]>;
  /**
   * Put a deck that does not exist yet somewhere, by hand: drawn out on the
   * screen `output` is, or a grid shown there at its size, to be put on any.
   * Resolves with where, and how large in millimetres, once Place is clicked; the
   * caller makes the deck. Rejects as `place` does, and on Cancel. No deck there
   * is is touched.
   */
  placeNew(deck: NewDeckWanted, signal?: AbortSignal): Promise<NewDeckPlaced>;
  /** Whether a placed deck is not shown because its screen is filled by a virtual deck that is on. */
  inUse(id: string): boolean;
}

/**
 * The driver. `config` is read at every scan, so a reload that adds or
 * removes a virtual deck takes effect on the scan the reload runs.
 */
export function createVirtualDriver(config: () => Config | null): VirtualDriver {
  const failedAt = new Map<string, number>();
  const open = new Map<string, PanelDevice>();
  /** This desktop cannot place a deck on a screen: said once, and not tried again until the daemon starts afresh. */
  let unplaceable = false;

  /** Connectors being paired: no virtual deck is shown on them meanwhile. */
  /** The connectors a tap is waited for on, and whether the decks there are taken down for it. */
  const pairing = new Map<string, { away: boolean }>();
  /** The touchscreens that are connected and no deck is paired with. */
  const unpaired = (): InputNode[] => {
    const nodes = listInputNodes();
    const paired = Object.values(config()?.decks ?? {}).flatMap(({ virtual }) => (virtual?.touch ? [findTouch(nodes, virtual.touch)?.touchscreen] : []));
    return nodes.filter((n) => n.touchscreen && !paired.includes(n));
  };
  /**
   * touchVersion, and what it is the number of, as the last scan found it (`on`): the touchscreens no deck is paired with (`free`), where a deck is
   * placed on a screen, and the screens. Those touchscreens are listed with each configuration (`of`), and again once an input
   * device has come or gone, that forgotten; not at every scan.
   */
  const asking: { of?: Config | null; free: string; on: string; version: number } = { free: '', on: '', version: 0 };
  const warnedAmbiguous = new Set<string>();
  let rescan: ((why: string) => void) | null = null;
  let asked: Promise<boolean | null> | null = null;
  /** The decks being placed, on which screens, and what a device opened for one is given. */
  let placing: { run: Placing; decks: Set<string>; on: Set<string>; opening: Map<string, { sink: (picture: Drawn, scale: number) => void; opened: (device: PanelDevice) => void }> } | null = null;
  /** The last placing's decks are not all back on their own surfaces yet. */
  let leaving: Promise<void> = Promise.resolve();
  /** The placed decks not shown because their screen is another deck's, as of the last scan. */
  const hidden = new Set<string>();
  /** The connectors of the screens a virtual deck fills: each that is on. One turned off leaves its screen an ordinary one. */
  const filledOf = (screens: Screen[]): Set<string> =>
    new Set(
      Object.entries(config()?.decks ?? {}).flatMap(([key, d]) => {
        const s = d.virtual && !d.virtual.place && !power.isOff(key) ? findScreen(screens, key, d.virtual.output) : null;
        return s && s !== 'ambiguous' ? [s.connector] : [];
      }),
    );
  /**
   * Where a deck just placed is, until the config says so too: the editor saves
   * it a moment later. Any reload after ends it, and so does OVERRIDE_MS, so a
   * save that failed shows what the config has.
   */
  const placedAt = new Map<string, { virtual: VirtualDeckDef; from: Config | null; deadline: NodeJS.Timeout | null }>();
  const forgetPlaced = (id: string) => {
    const held = placedAt.get(id);
    if (held?.deadline) clearTimeout(held.deadline);
    placedAt.delete(id);
  };
  /** What a deck's config says it is, or where it has just been placed. */
  const virtualOf = (id: string, virtual: VirtualDeckDef): VirtualDeckDef => {
    const held = placedAt.get(id);
    if (!held) return virtual;
    if (held.deadline === null || held.from === config()) return held.virtual;
    forgetPlaced(id);
    return virtual;
  };

  /** What a deck is called, in the log, the editor and on its strip: its name, else its screen's. */
  const nameOf = (id: string, name: string | undefined, screen: Screen | null) => name ?? screen?.edid?.name ?? (screen ? `Virtual deck on ${screen.connector}` : id);
  const titleOf = (id: string, name: string | undefined, screen: Screen | null): Title => {
    const font = config()?.defaults?.labelFont;
    return { text: nameOf(id, name, screen), ...(font ? { font } : {}) };
  };

  /** Until a deck has been shown, or SHOWN_MS has passed: one that never is holds up no other. */
  async function within(shown: Promise<unknown>): Promise<void> {
    let deadline: NodeJS.Timeout | undefined;
    await Promise.race([shown, new Promise((resolve) => (deadline = setTimeout(resolve, SHOWN_MS)))]);
    clearTimeout(deadline);
  }
  /** Until every placed deck on a screen has been shown. */
  const shownOn = (connector: string) => within(Promise.all([...open.values()].filter((d) => d.isPlaced() && d.connector === connector).map((d) => d.shown)));

  /**
   * Placing is over: each deck on a surface of its own again, where it goes
   * now. One after another on a screen, in the order they are listed, since the
   * compositor puts the one made last on top.
   */
  async function settle(order: string[], goes: ReadonlyMap<string, VirtualDeckDef>): Promise<void> {
    const on = new Map<string, Array<() => Promise<void>>>();
    for (const id of order) {
      const device = open.get(id);
      const virtual = goes.get(id);
      if (!device?.beingPlaced() || !virtual) continue;
      on.set(virtual.output, [...(on.get(virtual.output) ?? []), () => (device.beingPlaced() ? within(device.endPreview(virtual, virtual.output)) : Promise.resolve())]);
    }
    await Promise.all(
      [...on.values()].map(async (decks) => {
        for (const show of decks) await show();
      }),
    );
  }

  /** Screens as placing takes them, without those a virtual deck that is on fills. */
  const screensFor = (found: Screen[]): PlacingScreen[] => {
    const filled = filledOf(found);
    const names = namesOf(found);
    return found
      .map((s) => ({ connector: s.connector, key: s.key, builtIn: s.builtIn, name: names.get(s.connector)!, ownName: ownName({ connector: s.connector, builtIn: s.builtIn, name: s.edid?.name }), widthMm: s.edid?.widthMm ?? 0, heightMm: s.edid?.heightMm ?? 0 }))
      .filter((s) => !filled.has(s.connector));
  };
  /** Give placing up when the one who asked goes, the session locks or the screens are no longer those found. Returns what stops watching. */
  const giveUpWhen = (run: Placing, found: Screen[], signal?: AbortSignal): (() => void) => {
    const connected = JSON.stringify(found.map((s) => [s.connector, s.key]));
    const onAbort = () => run.cancel('the one who asked has gone');
    signal?.addEventListener('abort', onAbort);
    sessionLock.acquire();
    const stopLock = sessionLock.onLockChange((state) => {
      if (state === 'locked' || state === 'inactive') run.cancel(`the session is ${state}`);
    });
    const stopWatching = watchScreens(() => {
      if (JSON.stringify(listScreens().map((s) => [s.connector, s.key])) !== connected) run.cancel('the screens changed');
    });
    return () => {
      signal?.removeEventListener('abort', onAbort);
      stopLock();
      stopWatching();
      sessionLock.release();
    };
  };
  const refuseIfBusy = () => {
    if (placing || pairing.size > 0) throw new PairingError('busy', placing ? 'the decks are being placed already' : 'a screen is being paired');
  };
  /** A deck just made by placeNew, until it is shown where it was put: what stands in for it is left up that long. */
  let arriving: { place: string; shown: () => void } | null = null;
  const placeKey = (output: string, { screen, corner, offset, size }: PlaceDef) => JSON.stringify([output, screen, corner, offset.x, offset.y, size.width, size.height]);

  return {
    name: 'virtual',
    async list(): Promise<FoundDevice[]> {
      const found: FoundDevice[] = [];
      const screens = listScreens();
      const names = namesOf(screens);
      // Read once per scan, and only if an open deck needs it.
      let nodes: InputNode[] | null = null;
      const inputNodes = () => (nodes ??= listInputNodes());
      // The touchscreens the virtual decks' pairings name, by device node, so
      // a deck whose own is gone is not told to pair with another deck's.
      let claimedNodes: Set<string> | null = null;
      const claimed = () =>
        (claimedNodes ??= new Set(
          Object.values(config()?.decks ?? {}).flatMap((d) => {
            const found = d.virtual?.touch ? findTouch(inputNodes(), d.virtual.touch) : null;
            return found ? [found.touchscreen.devnode] : [];
          }),
        ));
      if (asking.of !== config()) {
        asking.of = config();
        asking.free = Object.values(config()?.decks ?? {}).some((d) => d.virtual?.place) ? unpaired().map((n) => JSON.stringify(touchIdentity(n))).join() : '';
      }
      const on = asking.free && `${asking.free} ${signatureOf(screens)}`;
      if (on !== asking.on) {
        asking.on = on;
        asking.version += 1;
      }
      const filled = filledOf(screens);
      hidden.clear();
      // A deck being placed taken out of the config or turned off, or a screen it can go on become a deck itself.
      for (const id of placing?.decks ?? []) {
        if (!config()?.decks?.[id]?.virtual?.place) placing?.run.cancel(`${id} is no longer in the config`);
        else if (power.isOff(id)) placing?.run.cancel(`${id} was turned off`);
      }
      if (placing && [...filled].some((connector) => placing?.on.has(connector))) placing.run.cancel('a virtual deck was turned on that fills one of the screens');
      for (const [id, deck] of Object.entries(config()?.decks ?? {})) {
        if (!deck.virtual) continue;
        const virtual = virtualOf(id, deck.virtual);
        // Turned off (services/virtual-power.ts): left out, so its session
        // closes and its helper quits, as if its screen were unplugged.
        if (power.isOff(id)) continue;
        const screenOf = findScreen(screens, virtual.place?.screen ?? id, virtual.output);
        const title = titleOf(id, deck.name, screenOf === 'ambiguous' ? null : screenOf);
        const placed = placedOf(virtual, title);
        if (placed && unplaceable) continue;
        const running = open.get(id);
        // Its surface is down, and it is wherever it is being put.
        if (running?.beingPlaced()) {
          found.push({ id, open: async () => null });
          continue;
        }
        const screen = screenOf;
        if (screen === 'ambiguous') {
          if (!warnedAmbiguous.has(id)) {
            warnedAmbiguous.add(id);
            console.error(`[virtual] ${id}: several identical screens are connected and none is on ${virtual.output}, where it was set up; showing it on none`);
          }
          continue;
        }
        warnedAmbiguous.delete(id);
        if (!screen || pairing.get(screen.connector)?.away) continue;
        if (placed && filled.has(screen.connector)) {
          hidden.add(id);
          continue;
        }
        if (running) {
          running.named = names.get(screen.connector) ?? '';
          if (running.isPlaced() !== (placed !== null)) {
            // Made another kind of deck: closed by this scan, opened by the next.
            void running.gone.then(() => rescan?.(`virtual deck ${id} changed`));
            continue;
          }
          running.title = title;
          if (placed) running.moveTo(virtual, screen.connector);
          else running.syncTouch(virtual.touch, inputNodes, claimed);
          found.push({ id, open: async () => null });
          continue;
        }
        if (Date.now() - (failedAt.get(id) ?? -Infinity) < RETRY_AFTER_MS) continue;
        const touch = virtual.touch;
        found.push({
          id,
          open: async () => {
            // The compositor puts the deck shown last on top, so one listed after another is started once that one is there.
            if (placed) await shownOn(screen.connector);
            const started = await startHelper(id, screen.connector, placed?.text);
            if (started === 'unplaceable') {
              unplaceable = true;
              console.error(`[virtual] ${id}: this desktop cannot place a deck on a screen (it has neither layer-shell nor X11); decks with a "place" are not shown on it`);
              return null;
            }
            if (!started) {
              failedAt.set(id, Date.now());
              return null;
            }
            failedAt.delete(id);
            const name = nameOf(id, deck.name, screen);
            const screenMm = { widthMm: screen.edid?.widthMm ?? 0, heightMm: screen.edid?.heightMm ?? 0 };
            const device = new PanelDevice(id, screen.connector, started.proc, name, started.ready, () => defaultPanelOf(config(), id), screenMm, (expected, code) => {
              if (open.get(id) === device) open.delete(id);
              if (expected) return;
              // The helper stopped unasked — the compositor would not show
              // it, or went away. Losing the output is not a stop: the helper
              // waits for it. Every such stop counts as a failure: the scan
              // this asks for then leaves the deck out even with its screen
              // connected, so the session closes and lets every key go,
              // instead of staying open around a helper that is gone; and a
              // broken helper cannot loop.
              failedAt.set(id, Date.now());
              rescan?.(`virtual deck ${id}'s panel stopped (${code})`);
            }, placed, title);
            device.named = names.get(screen.connector) ?? '';
            open.set(id, device);
            if (!placed) device.syncTouch(touch, inputNodes, claimed);
            if (placed && arriving?.place === placeKey(virtual.output, placed.place)) void device.drawn.then(arriving.shown);
            const wanted = placing?.opening.get(id);
            if (wanted) {
              device.startPreview(wanted.sink);
              wanted.opened(device);
            }
            return device;
          },
        });
      }
      return found;
    },

    watch(onChange) {
      rescan = onChange;
      const screensChanged = screenChangeFilter(() => Object.values(config()?.decks ?? {}).some((d) => d.virtual));
      const why = (action: string, devpath: string) => `${action} ${devpath.split('/').pop()}`;
      const stopScreens = watchScreens((action, devpath) => {
        if (screensChanged()) onChange(why(action, devpath));
      });
      const stopTouchscreens = watchTouchscreens((action, devpath) => {
        delete asking.of;
        onChange(why(action, devpath));
      });
      return () => {
        stopScreens();
        stopTouchscreens();
        rescan = null;
      };
    },

    screens() {
      return { screens: listScreens(), touchscreens: listInputNodes().filter((n) => n.touchscreen) };
    },

    canPlace() {
      asked ??= new Promise((resolve) => {
        const proc = spawn(PANEL_BIN, ['--can-place'], { stdio: ['ignore', 'pipe', 'ignore'] });
        let said = '';
        proc.stdout.on('data', (chunk: Buffer) => (said += chunk));
        const answer = (value: boolean | null) => {
          clearTimeout(deadline);
          // No compositor to ask yet, say: asked again the next time.
          if (value === null) asked = null;
          resolve(value);
        };
        const deadline = setTimeout(() => proc.kill('SIGKILL'), READY_MS);
        proc.on('error', () => answer(null));
        proc.on('close', () => answer(/"can-place"/.test(said) ? true : /"unplaceable"/.test(said) ? false : null));
      });
      return asked;
    },

    async place(signal) {
      await leaving;
      refuseIfBusy();
      const decks = Object.entries(config()?.decks ?? {})
        .flatMap(([id, d]) => (d.virtual?.place && !power.isOff(id) ? [{ id, virtual: virtualOf(id, d.virtual) }] : []))
        .slice(0, MOST_DECKS);
      if (decks.length === 0) throw new PairingError('not_found', 'no deck placed on a screen is turned on');
      const found = listScreens();
      const screens = screensFor(found);
      if (screens.length === 0) throw new PairingError('not_found', 'no screen to put one on is connected');

      const run: Placing = new Placing({
        decks,
        screens,
        bin: PANEL_BIN,
        bring: async (id, at, sink) => {
          const running = open.get(id);
          if (running) {
            running.startPreview(sink);
            return running;
          }
          // Its screen is not there to be placed on: brought up on the one it is being placed on, for as long as that takes.
          const device = new Promise<PanelDevice>((resolve) => placing?.opening.set(id, { sink, opened: resolve }));
          placedAt.set(id, { virtual: at, from: null, deadline: null });
          failedAt.delete(id);
          rescan?.(`placing virtual deck ${id}`);
          let deadline: NodeJS.Timeout | undefined;
          const got = await Promise.race([device, new Promise<null>((resolve) => (deadline = setTimeout(() => resolve(null), READY_MS)))]);
          clearTimeout(deadline);
          if (!got && placing?.run === run) {
            placing.opening.delete(id);
            forgetPlaced(id);
            console.error(`[virtual] ${id}: could not be shown to be placed; the other decks are placed without it`);
          }
          return got;
        },
      });
      const wasShown = new Set(decks.map((d) => d.id).filter((id) => open.has(id)));
      placing = { run, decks: new Set(decks.map((d) => d.id)), on: new Set(screens.map((s) => s.connector)), opening: new Map() };
      const stopWatching = giveUpWhen(run, found, signal);
      // Where each deck goes when it is over: where it was, unless it was put somewhere.
      const goes = new Map<string, VirtualDeckDef>();
      for (const { id, virtual } of decks) if (wasShown.has(id)) goes.set(id, { ...virtual, output: open.get(id)?.connector ?? virtual.output });
      let givenUp = true;
      try {
        if (signal?.aborted) throw new PlacingError('cancelled', 'the one who asked has gone');
        const placed = await run.run();
        givenUp = false;
        for (const at of placed) {
          const { virtual } = decks.find((d) => d.id === at.deck)!;
          const next = { ...virtual, output: at.output, place: at.place };
          goes.set(at.deck, next);
          forgetPlaced(at.deck);
          const saved = config()?.decks?.[at.deck]?.virtual;
          if (JSON.stringify([saved?.output, saved?.place]) !== JSON.stringify([next.output, next.place])) {
            const deadline = setTimeout(() => {
              forgetPlaced(at.deck);
              rescan?.(`where virtual deck ${at.deck} was placed was not saved`);
            }, OVERRIDE_MS);
            deadline.unref();
            placedAt.set(at.deck, { virtual: next, from: config(), deadline });
          }
          console.log(`[virtual] ${at.deck}: placed on ${at.output}, ${at.place.corner} ${at.place.offset.x},${at.place.offset.y}, ${at.place.size.width} × ${at.place.size.height}`);
        }
        return placed;
      } catch (err) {
        throw notPlaced(err);
      } finally {
        const there = listScreens();
        const inUseNow = filledOf(there);
        for (const { id, virtual } of decks) {
          if (goes.has(id)) continue;
          // Brought up only to be placed, and left alone. With its screen there — its helper had just stopped, say, or
          // the screen came back meanwhile — it is shown on it; else it goes again.
          forgetPlaced(id);
          const screen = findScreen(there, virtual.place!.screen, virtual.output);
          if (screen && screen !== 'ambiguous' && !inUseNow.has(screen.connector)) goes.set(id, { ...virtual, output: screen.connector });
          else open.get(id)?.stopPreview();
        }
        placing = null;
        stopWatching();
        rescan?.('placing is over');
        // And once they are all back: what was held up meanwhile, a screen filled by a deck turned on, say.
        leaving = run.leave(settle(run.order, goes), givenUp).then(() => void rescan?.('the decks placed are back on their screens'));
      }
    },

    async placeNew(deck, signal) {
      await leaving;
      refuseIfBusy();
      const found = listScreens();
      const screens = screensFor(found);
      const chosen = screens.find((s) => s.connector === deck.output);
      if (!chosen) throw new PairingError('not_found', found.some((s) => s.connector === deck.output) ? `the screen on ${deck.output} is in use` : `no screen is connected on ${deck.output}`);
      const { grid } = deck;
      const size = grid ? gridArea(grid.columns, grid.rows, grid.key) : { width: 0, height: 0 };
      const panel = grid && gridIn(grid.columns, grid.rows, size);
      const id = 'new';
      const run: Placing = new Placing({
        decks: [{ id, virtual: { output: chosen.connector, ...(panel ? { panel } : {}), ...(deck.showName ? { frame: { name: {} } } : {}), place: { screen: chosen.key, corner: 'bottom-right', offset: NEW_DECK_OFFSET, size } } }],
        // Drawn out on the one chosen, which alone dims; a grid can be put on any, the one chosen first.
        screens: grid ? [chosen, ...screens.filter((s) => s !== chosen)] : [chosen],
        bin: PANEL_BIN,
        bring: async (_id, _at, sink) => new NewDeck({ panel, background: deck.background, defaults: config()?.defaults, name: deck.name }, sink),
        create: { name: deck.name, drawOut: !grid },
      });
      placing = { run, decks: new Set(), on: new Set(grid ? screens.map((s) => s.connector) : [chosen.connector]), opening: new Map() };
      const stopWatching = giveUpWhen(run, found, signal);
      let there: Promise<unknown> = Promise.resolve();
      let givenUp = true;
      try {
        if (signal?.aborted) throw new PlacingError('cancelled', 'the one who asked has gone');
        const [{ output, place }] = await run.run();
        givenUp = false;
        const mm = run.mmPerUnit(output) ?? 25.4 / 96;
        console.log(`[virtual] a new deck: placed on ${output}, ${place.corner} ${place.offset.x},${place.offset.y}, ${place.size.width} × ${place.size.height}`);
        // A grid is made at once, so its picture stays until it is shown; one drawn out is first given a page.
        if (grid) there = new Promise<void>((resolve) => (arriving = { place: placeKey(output, place), shown: resolve }));
        return { output, place, widthMm: place.size.width * mm, heightMm: place.size.height * mm };
      } catch (err) {
        throw notPlaced(err);
      } finally {
        placing = null;
        stopWatching();
        leaving = run.leave(there, givenUp).then(() => void (arriving = null));
        rescan?.('placing a new deck is over');
      }
    },

    inUse: (id) => hidden.has(id),

    touchAstray() {
      const screens = listScreens();
      // One that is a touchscreen deck's has its touchscreen, that deck being off too.
      const paired = Object.entries(config()?.decks ?? {}).map(([key, { virtual }]) => (virtual?.touch ? findScreen(screens, key, virtual.output) : null));
      return astray(screens.filter((s) => !paired.includes(s)).map((s) => s.connector), unpaired());
    },

    touchVersion: () => (asking.on === '' ? 0 : asking.version),

    async pair(connector, signal, forPlaced) {
      await leaving;
      const screen = listScreens().find((s) => s.connector === connector);
      if (!screen) throw new PairingError('not_found', `no screen is connected on ${connector}`);
      // For the decks placed there, only those it can be about: a finger on any other touchscreen meanwhile, a laptop's own, says nothing.
      const nodes = listInputNodes();
      const touchscreens = forPlaced ? await tappable(unpaired()) : nodes.filter((n) => n.touchscreen);
      if (touchscreens.length === 0) throw new PairingError('not_found', forPlaced ? 'no touchscreen is connected that needs it' : 'no touchscreen is connected');
      if (pairing.has(connector)) throw new PairingError('busy', `${connector} is being paired already`);
      if (placing) throw new PairingError('busy', 'decks are being placed');
      // Decks placed there read no touchscreen, so for them all stay, under what says to tap.
      pairing.set(connector, { away: !forPlaced });
      let proc: ChildProcessWithoutNullStreams | null = null;
      try {
        // A virtual deck on this screen goes first: its helper holds the grab,
        // and a grabbed touchscreen tells nobody else it was touched.
        const showing = forPlaced ? [] : [...open.values()].filter((d) => d.connector === connector);
        if (showing.length > 0) {
          rescan?.(`pairing ${connector}`);
          let deadline: NodeJS.Timeout | undefined;
          await Promise.race([Promise.all(showing.map((d) => d.gone)), new Promise((resolve) => (deadline = setTimeout(resolve, READY_MS)))]);
          clearTimeout(deadline);
        }
        const started = await startHelper(`pairing ${connector}`, connector);
        if (!started || started === 'unplaceable') throw new PairingError('action_failed', `the panel could not be shown on ${connector}`);
        proc = started.proc;
        // The deck is laid out at the one size, and this drawn at the other.
        const { width, height } = started.ready;
        const drawn = drawnSize(started.ready);
        const message = await renderMessage(['Tap this screen', forPlaced ? 'to set up its touch' : 'to use it as a deck'], drawn.width, drawn.height);
        proc.stdin.write(canvasFrame(drawn.width, drawn.height));
        proc.stdin.write(imageFrame(0, 0, drawn.width, drawn.height, message));
        // Such a one's touches go to another screen, so the desktop is not to have this one: it would press whatever is there. Nor by
        // another node of the same device, a "mouse" that may click with it, where Deckhand may read that: as a deck holds its own.
        const siblings = forPlaced ? nodes.filter((n) => !n.touchscreen && readable(n) && touchscreens.some((t) => t.physical === n.physical)) : [];
        proc.stdin.write(touchFrame(forPlaced ? 3 : 2, [...touchscreens.map((n) => ['t', n.devnode] as ['t', string]), ...siblings.map((n) => ['s', n.devnode] as ['s', string])]));

        const helper = proc;
        const tapped = await new Promise<string>((resolve, reject) => {
          const failed = new Map<string, string>();
          const lines = readline.createInterface({ input: helper.stdout });
          const done = (fn: () => void) => {
            clearTimeout(deadline);
            signal?.removeEventListener('abort', onAbort);
            lines.close();
            fn();
          };
          const onAbort = () => done(() => reject(new PairingError('action_failed', 'pairing was cancelled')));
          const deadline = setTimeout(() => done(() => reject(new PairingError('action_failed', `nothing was tapped within ${PAIR_MS / 1000} s`))), PAIR_MS);
          if (signal?.aborted) return onAbort();
          signal?.addEventListener('abort', onAbort);
          helper.on('exit', () => done(() => reject(new PairingError('action_failed', 'the panel closed before a tap'))));
          lines.on('line', (line) => {
            const event = parseLine(line);
            if (event?.ev === 'tap') done(() => resolve(String(event.device)));
            else if (event?.ev === 'touch-failed' && touchscreens.some((n) => n.devnode === event.device)) {
              failed.set(String(event.device), String(event.message));
              // Every touchscreen refused: nothing can be tapped. Usually the
              // udev rule that lets Deckhand read touchscreens is not installed.
              if (failed.size === touchscreens.length) done(() => reject(new PairingError('action_failed', [...failed.values()].join('; '))));
            }
          });
        });
        const node = touchscreens.find((n) => n.devnode === tapped);
        if (!node) throw new PairingError('action_failed', `the helper named ${tapped}, which is not a touchscreen`);
        return {
          connector,
          screen: screen.key,
          touch: touchIdentity(node),
          touchName: node.name,
          width,
          height,
          widthMm: screen.edid?.widthMm ?? 0,
          heightMm: screen.edid?.heightMm ?? 0,
          ...(screen.edid?.name ? { name: screen.edid.name } : {}),
        };
      } finally {
        if (proc && proc.exitCode === null) {
          const gone = new Promise((resolve) => proc!.once('exit', resolve));
          proc.stdin.write(quitFrame());
          proc.stdin.end();
          const deadline = setTimeout(() => proc!.kill('SIGTERM'), QUIT_MS);
          await gone;
          clearTimeout(deadline);
        }
        pairing.delete(connector);
        if (!forPlaced) rescan?.(`pairing ${connector} finished`);
      }
    },
  };
}
