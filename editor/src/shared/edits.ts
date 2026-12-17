/**
 * The edits the editor can make to a config, as plain data. The renderer
 * builds them; the main process applies them (src/main/config-document.ts).
 *
 * Types only, importing nothing that touches Node: the renderer imports this.
 */
import type { LayerName } from '../../../src/value-controls.js';
import type { PlaceReply } from '../../../src/control/protocol.js';
import type { ActionDef, ButtonDef, FrameDef, PageBackgroundDef, PanelDef, PlaceDef, TouchDeviceDef } from '../../../src/types.js';
import type { ButtonWrite } from './bulk.js';
import type { PairIconField } from './icons.js';

export interface ButtonLocation {
  profile: string;
  serial: string;
  page: string;
  /** The key, by control id ("7" on a Stream Deck, "k7" on a virtual deck). */
  key: string;
}

/** A change to `defaults.sleep`: dimAfter and sleepAfter in seconds, null being off. */
export interface SleepSettingsPatch {
  onLock?: boolean;
  dimAfter?: number | null;
  dimTo?: number | null;
  sleepAfter?: number | null;
}

export type Edit =
  /** Set the key's press action, keeping icon, label and anything else on it. */
  | { kind: 'setAction'; at: ButtonLocation; action: ActionDef }
  /**
   * An action dragged from the library onto a key — authoring: a button *is* its action, icon and label, so the drop replaces
   * the action, removes any release action with it, and clears the icon and
   * the label, whatever was there. The action's default icon then renders.
   * Other fields (background, label style) stay.
   */
  | { kind: 'assignAction'; at: ButtonLocation; action: ActionDef }
  /**
   * Press/Release: `keyHold` down with these keys as the press
   * action and `keyHold` up with the same keys as the release action, together.
   * null removes both, keeping icon and label, like Clear hotkey.
   */
  | { kind: 'setPressRelease'; at: ButtonLocation; keys: string | null }
  /** "Clear hotkey": remove the press action, keeping icon and label. */
  | { kind: 'removeAction'; at: ButtonLocation }
  /** Set the key's icon to one of its three states. */
  | { kind: 'setIcon'; at: ButtonLocation; icon: IconChoice }
  /**
   * One icon of a state pair, on the action (see `pairIconFields`). A
   * file or built-in sets it; `default` removes it. No `none`: the daemon has
   * no deliberately blank half.
   */
  | { kind: 'setActionIcon'; at: ButtonLocation; field: PairIconField; icon: IconChoice }
  /**
   * A slider's or dial's layer (round 5, src/value-controls.ts): an image
   * (`file`), None (`none`: Fill, Base and Level ring only), or the built-in
   * art again (`default`). The knob back to built-in takes its angles with it:
   * they go with the knob's art.
   */
  | { kind: 'setLayer'; at: ButtonLocation; layer: LayerName; icon: IconChoice }
  /** A dial's start and end angles, degrees from straight up; null: the defaults again (−135°, 135°). */
  | { kind: 'setAngles'; at: ButtonLocation; angles: { start: number; end: number } | null }
  /** A slider's fill or a dial's ring, drawn by Deckhand: shown or not, and its colour (null: the action's). */
  | { kind: 'setLevel'; at: ButtonLocation; show: boolean; color: string | null }
  /** How far a notch of the wheel moves a slider or dial, 1–50 (src/value-controls.ts STEP); the default is stored as nothing. */
  | { kind: 'setStep'; at: ButtonLocation; step: number }
  /** Set or (null or "") remove the label. */
  | { kind: 'setLabel'; at: ButtonLocation; label: string | null }
  /**
   * How the label is drawn. null removes
   * the field, so the key falls back to `defaults` in config.
   */
  | {
      kind: 'setLabelStyle';
      at: ButtonLocation;
      field: 'labelPosition' | 'labelColor' | 'labelSize';
      value: string | number | null;
    }
  /** "Clear button": remove the whole key — an empty, dark slot. */
  | { kind: 'clearButton'; at: ButtonLocation }
  /**
   * Write whole buttons into slots on one page, or (null) empty them — every
   * bulk operation: paste, copy to page or device, duplicate,
   * clear and swap (src/shared/bulk.ts decides what to write). One edit, so a
   * paste of ten keys is validated, saved and reloaded once, and a refused one
   * changes nothing at all.
   */
  | { kind: 'putButtons'; profile: string; serial: string; page: string; writes: ButtonWrite[] }
  /**
   * Bare "add page": a new, empty, named page in one layout. On a virtual
   * deck it has its own layout: `panel`, the grid picked, else the deck's
   * default size. Refused with a panel on a Stream Deck.
   */
  | { kind: 'addPage'; profile: string; serial: string; name: string; panel?: PanelDef }
  /**
   * A new profile, with a layout for each of these decks.
   * A layout must hold at least one page to be valid, so each gets one empty
   * page named `pageName`, and starts on it.
   */
  | { kind: 'addProfile'; name: string; serials: string[]; pageName: string }
  /** Give an existing profile a layout for a deck it does not cover, on the same terms. A virtual deck's page gets the deck's default size. */
  | { kind: 'addLayout'; profile: string; serial: string; pageName: string }
  /**
   * A screen made a virtual deck (Settings › Decks): its pairing under
   * `decks[key]`, and — when `profile` has no layout for it — one with `panel`
   * and an empty page. A layout kept from an earlier pairing is used as it is.
   */
  | { kind: 'addVirtualDeck'; key: string; output: string; touch: TouchDeviceDef; profile: string; panel: PanelDef; pageName: string }
  /**
   * Add a virtual deck…, on any screen: a new deck where it was put
   * (`virtual.placeNew`'s answer), listed last so it is on top, with one page in
   * `profile`. `panel` is its grid, the default for later pages and, unless
   * `page` (a template's layout) is given, the first page's. A later page starts
   * black: `background` is the first one's alone.
   */
  | { kind: 'addPlacedDeck'; name: string; output: string; place: PlaceDef; panel: PanelDef; page?: PanelDef; background: PageBackgroundDef | null; profile: string; pageName: string; showName?: boolean }
  /** The Frame panel, for a deck placed on a screen: its frame, whole, as the config keeps it (src/deck-place.ts frameDef), and whether it stays above fullscreen apps. */
  | { kind: 'setFrame'; serial: string; frame: FrameDef | null; aboveFullscreen: boolean }
  /**
   * Remove… on a deck placed on a screen: the deck, and its pages in every
   * profile. Only with a copy of the configuration kept first
   * (src/main/profile-delete.ts).
   */
  | { kind: 'removePlacedDeck'; key: string }
  /** Tap again: a new touchscreen pairing, or the connector it is now on. */
  | { kind: 'repairVirtualDeck'; key: string; output: string; touch: TouchDeviceDef }
  /** Remove a touchscreen deck: only its pairing goes; its name and layouts stay, used again if the same screen is set up later. */
  | { kind: 'removeVirtualDeck'; key: string }
  /**
   * Reposition…: the placed decks that were moved or resized, each where it was
   * put (`virtual.place`'s answer), all of them or none. At another size, every
   * page that is a fixed grid is made again for it, its rows, columns and keys
   * kept; a custom page is left as it is, and shown scaled to fit. `onTop`: it
   * now lies over a deck listed after it, so it goes last, in the order given.
   */
  | { kind: 'placeVirtualDecks'; decks: PlaceReply['decks'] }
  /** "Change layout…": one page of a virtual deck at another fixed grid. Its keys keep their row and column (shared/panel-size.ts); the rest are dropped. */
  | { kind: 'setPagePanel'; profile: string; serial: string; page: string; panel: PanelDef }
  /**
   * Edit layout's save (round 2a): one page of a virtual deck given a custom
   * layout — its panel, and its keys whole, each by a control on that panel.
   * **Refused for a panel with no controls**: a layout with no controls is
   * never saved (Ryan, 2026-11-18). A grid page with keys is never made custom
   * (Ryan, 2026-11-20): only one with none, a new page started from Blank.
   */
  | { kind: 'setLayout'; profile: string; serial: string; page: string; panel: PanelDef; buttons: Record<string, ButtonDef> }
  /**
   * A page put back exactly as Edit layout found it — its panel, a fixed grid
   * or custom, and its keys: Discard changes, and a layout left with no
   * controls (never saved empty: it goes back instead, 2026-11-18).
   */
  | { kind: 'restorePage'; profile: string; serial: string; page: string; panel: PanelDef; buttons: Record<string, ButtonDef> }
  /**
   * Save as template (round 2b): this layout — places, sizes and shapes only
   * (shared/templates.ts) — under a name, newest last. A name in use is
   * refused unless `replace`, which replaces that template.
   */
  /**
   * A virtual deck page's background (round 3): the whole of it, replacing
   * what was there; null removes it, so the page is black and opaque as before.
   */
  | { kind: 'setPageBackground'; profile: string; serial: string; page: string; background: PageBackgroundDef | null }
  /**
   * A texture of the person's own added to the list every virtual deck's pages
   * are offered (types.ts Config.textures), and given to the page it was added
   * from, as its whole background, in one go. One already there is only chosen.
   */
  | { kind: 'addTexture'; texture: string; profile: string; serial: string; page: string; background: PageBackgroundDef }
  /** One taken off that list: every page with it, in every profile, is left with its colour. The file is not touched. */
  | { kind: 'removeTexture'; texture: string }
  | { kind: 'saveTemplate'; name: string; panel: PanelDef; replace: boolean }
  /** A template renamed from the picker; refused onto another's name. */
  | { kind: 'renameTemplate'; name: string; to: string }
  /** A template deleted from the picker. Pages made from it are not changed: they were never linked. */
  | { kind: 'deleteTemplate'; name: string }
  /**
   * Delete a page. Keys in the same
   * layout that navigated to it lose that action — a `page` action with a
   * missing target logs and does nothing on the deck, so leaving them would
   * leave keys that are invisibly dead. `startPage` is
   * moved if it named this page, because validateConfig refuses one that does
   * not resolve. Refused for a layout's last page: a layout must keep one.
   */
  | { kind: 'deletePage'; profile: string; serial: string; page: string }
  /**
   * Rename a deck (`decks.<serial>.name`). Deck config sits outside profiles, so a name set once
   * applies everywhere. null (or a blank name) removes it, and the deck falls
   * back to the model name the daemon reports.
   */
  | { kind: 'renameDeck'; serial: string; name: string | null }
  /**
   * Desktop notifications for a key that needs the person to do something
   * (src/action-error.ts). In config.json because the daemon sends them; on
   * is the field's absence, so a default config does not carry it.
   */
  | { kind: 'setNotifications'; on: boolean }
  /**
   * Built-in icons' size, percent of the key (Settings › General › Icon
   * size). In config.json because the daemon draws them; null, or the
   * default, removes the field, so a default config does not carry it.
   */
  | { kind: 'setBuiltinIconSize'; percent: number | null }
  /**
   * A key's own icon scale (round 4, src/icon-scale.ts), percent of the
   * control, 20–200; null removes it, so a built-in follows Icon size again
   * and a file is drawn at 100%.
   */
  | { kind: 'setIconScale'; at: ButtonLocation; percent: number | null }
  /** A key's own background colour ("#rrggbb"); null is Default, following Settings › General › Key colour. */
  | { kind: 'setKeyBackground'; at: ButtonLocation; color: string | null }
  /**
   * Settings › General › Appearance's config fields (round 4): the label font
   * (null: Deckhand's default), Touch feedback (on is the field's absence) and
   * Key colour, the default button colour (`defaults.background`; null: the
   * built-in default).
   */
  | { kind: 'setAppearance'; patch: AppearancePatch }
  /** Settings › General › Label size; null, or the default, removes it. */
  | { kind: 'setLabelSize'; size: number | null }
  /** Settings › General's Sleep group. Each field given replaces the stored one; null, or the default, removes it. */
  | { kind: 'setSleep'; patch: SleepSettingsPatch }
  /**
   * Rename a page.
   *
   * Pages resolve by ID first and then by name, and the editor writes
   * IDs — but a hand-written `"to": "Combat"`, or a `startPage` naming the
   * page, would stop resolving the moment it is renamed. Those follow the
   * page to its new name; links by ID are left as they are. Pinning name links
   * to the ID would keep them working but make a hand-written config
   * unreadable.
   */
  | { kind: 'renamePage'; profile: string; serial: string; page: string; name: string }
  /**
   * Rename a profile. The same rule as renamePage, over the whole config:
   * a `profile` action resolves across every profile, so a key anywhere, and
   * `startProfile`, that named the profile follows it to the new name.
   */
  | { kind: 'renameProfile'; profile: string; name: string }
  /**
   * Delete a profile. Keys in the other profiles that switched to it lose
   * that action, keeping icon and label; `startProfile` moves if it named
   * this one; a deck no remaining profile covers gets a fresh layout, whose
   * one page is called `pageName` — a deck with nothing on it is worse than a
   * deck with a blank page. Refused for the last profile.
   * The rules, and the planning the confirmation shows, are in
   * src/shared/profile-deletion.ts.
   */
  | { kind: 'deleteProfile'; profile: string; pageName: string };

/**
 * A button's icon has three states, and they are not interchangeable.
 * One field, three readings — rather
 * than a second flag that could disagree with the first.
 */
export type IconChoice =
  /**
   * This file — or a built-in: `path` is `builtin:<name>`, stored as is.
   * Absolute paths under $HOME are stored as ~/...
   */
  | { kind: 'file'; path: string }
  /** Deliberately none: writes `"icon": null`, so a label-only button stays label-only even when its action has a default icon. */
  | { kind: 'none' }
  /** Nothing chosen: removes the key, so the action's built-in default renders. */
  | { kind: 'default' };

export type EditResult = { pageId?: string; profileId?: string; deckKey?: string };

export type ApplyResult = { ok: true; result: EditResult } | { ok: false; error: string };

/** What setAppearance changes: each field given replaces the stored one; null removes it. */
export interface AppearancePatch {
  labelFont?: string | null;
  touchFeedback?: boolean;
  keyColor?: string | null;
}
