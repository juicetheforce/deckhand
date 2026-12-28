import type { NameLook } from './name-strip.js';
import type { TouchState } from './control/protocol.js';
import type { DeckGeometry } from './geometry.js';
import type { LayoutDef, PageBackgroundDef } from './types.js';

/**
 * What the daemon needs from a deck, whatever drives it — the seam between
 * the daemon and its devices. A Stream Deck is one kind (drivers/hid.ts);
 * a virtual deck on a touchscreen will be another, and a module hub could
 * be a third. Nothing above this asks which kind it has.
 *
 * Controls are named by id, a short string: a Stream Deck's key 7 is "7",
 * so every config written so far stays valid. A virtual deck's ids are given
 * when its controls are made and never reused, so moving or resizing a
 * control never reshuffles what is on it.
 */
export interface DeckDevice {
  /** Stable identity: the config is keyed by it. A Stream Deck's serial number. */
  readonly id: string;
  /** Which driver it came from ("hid"), for logs. */
  readonly driver: string;
  /** Its controls and where they sit, from the device itself, never from a table. */
  readonly geometry: DeckGeometry;
  /** A control pressed or let go. Registered once, before anything is drawn. */
  onInput(listener: (event: ControlInput) => void): void;
  onError(listener: (err: unknown) => void): void;
  /** Show an image on a control that has a screen: raw RGBA at that screen's size. `empty`: there is nothing on the control, which a placed deck may leave undrawn. */
  draw(control: string, rgba: Buffer, empty?: boolean): Promise<void>;
  /** Blank every screen. Optional: not every device has screens to blank. */
  clear?(): Promise<void>;
  /** Optional: a device without a backlight to set has none. */
  setBrightness?(percent: number): Promise<void>;
  /** Its keys are drawn darker rather than a backlight dimmed: a virtual deck. */
  readonly dimsInSoftware?: boolean;
  close(): Promise<void>;
  /**
   * Optional: a device whose controls the layout defines — a virtual deck,
   * whose panel can differ from page to page. Called with the layout and the
   * page shown (attaching, a page change, a profile switch, a reload);
   * returns its controls for that page, which replace `geometry` for the
   * session. Pure: it only answers. A Stream Deck has none: its controls are
   * its own.
   */
  layoutFrom?(layout: LayoutDef, page: string): DeckGeometry;
  /** With layoutFrom: the controls the session now uses. Its screen is cleared, and drawn again key by key. */
  showGeometry?(geometry: DeckGeometry): void;
  /**
   * Optional: the page's background behind its controls (types.ts
   * PageBackgroundDef) — a virtual deck's, the whole screen. Called on every
   * page shown; the same background again does nothing.
   */
  setBackground?(background: PageBackgroundDef | undefined): void;
  /** Optional, with setBackground: every control of that page has been drawn, so a device that shows a page at once can. */
  pageDrawn?(): void;
  /** Optional: the device asks for every control to be drawn again (its screen was resized, say). */
  onRedraw?(listener: () => void): void;
  /**
   * Optional: the device asks that everything held be let go now, without a
   * release from it — a virtual deck when the session locks (a Stream Deck's
   * session is asked by src/sleep.ts). The session lets
   * go as on any way off a page: pending releases fired, latches released,
   * holds dropped (so a Stream key held through the lock does not stop the
   * stream), an action that must not go on unheld told (ActionHandler.letGo).
   */
  onLetGo?(listener: (reason: string) => void): void;
  /**
   * Optional: a placed deck clicked where no control is. It presses nothing;
   * a sleeping deck wakes.
   */
  onTouchElsewhere?(listener: () => void): void;
  /** Optional: whether its touches work now, for the control socket (a virtual deck: TouchState). */
  touchState?(): TouchState;
  /** Optional: told when touchState() may have changed, so the state the editor shows follows it. */
  onTouchState?(listener: () => void): void;
  /** Optional: whether a virtual deck's see-through background shows what is behind it (control/protocol.ts DeckStatus.seeThrough). */
  seesThrough?(): boolean;
  /** Optional: the connector a virtual deck is shown on now (control/protocol.ts DeckStatus.output). */
  output?(): string;
  /** Optional: what that screen is called (src/screen-name.ts). */
  screenName?(): string;
  /** Optional: how many of its screen's pixels one unit of a placed deck is (control/protocol.ts DeckStatus.scale). */
  pixelScale?(): number | undefined;
  /** Optional: how a placed deck's name is drawn on it, while it is shown (control/protocol.ts DeckStatus.nameLook). */
  nameLook?(): NameLook | undefined;
}


export interface ControlInput {
  control: string;
  /**
   * 'move': a finger on a slider or dial moved (a virtual deck's only; the
   * session asked for it by the control's kind). A button's touch is only
   * ever down and up. 'wheel': the mouse wheel over a slider or dial.
   */
  edge: 'down' | 'up' | 'move' | 'wheel';
  /** 'wheel', over a slider or dial of a placed deck: how many notches, up above 0. */
  notches?: number;
  /** Where the finger is, in the control's own box (0,0 its top-left, canvas pixels): on a slider's or dial's down and move. */
  at?: { x: number; y: number };
}

/** A device a driver can see, not yet opened. */
export interface FoundDevice {
  /** Its id, when the driver knows it without opening the device; a scan skips known ones by it. */
  id?: string;
  /** Open it. Resolves null (and logs why) when it cannot be opened or identified. */
  open(): Promise<DeckDevice | null>;
}

export interface DeckDriver {
  readonly name: string;
  /** Every device it can see now. Cheap enough for the 60-second safety scan. */
  list(): Promise<FoundDevice[]>;
  /** Optional: call back when a device may have come or gone, so the daemon rescans at once. Returns a stop function. */
  watch?(onChange: (why: string) => void): () => void;
}

export type { TouchState };
