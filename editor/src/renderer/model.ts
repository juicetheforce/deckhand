/**
 * What the shell shows, worked out from the config and the daemon view.
 * Pure functions with no DOM, so test/renderer-model.test.ts runs them in Node.
 *
 * Device knowledge comes from the daemon: key positions and counts
 * are read from `decks` geometry, never assumed.
 */
import { remakeGrid } from '../../../src/placing.js';
import { DEFAULTS, fontFamily, startPageOf } from '../../../src/config-common.js';
import { geometryOfPanel, type DeckGeometry } from '../../../src/geometry.js';
import type { ShapeBox } from '../../../src/shapes.js';
import { pagePanelIn } from '../../../src/panel-presets.js';
import { backgroundOf, pictureOf } from '../../../src/background-def.js';
import { defaultIconFor, warningIconFor } from '../../../src/default-icons.js';
import type { AppListing, DecksResult, LiveFace } from '../../../src/control/protocol.js';
import type { ActionDef, ButtonDef, Config, LayoutDef, PageDef } from '../../../src/types.js';
import type { DaemonView, SettingsSection } from '../shared/bridge.js';
import { BUILTIN_PREFIX, builtinRef, keyStates } from '../shared/icons.js';
import { keyNamed, rangeSelection, type Clipboard, type KeyGrid, type Placement } from '../shared/bulk.js';
import { pageLinks, type PageLink } from '../shared/links.js';

export type DeckGeometryWithSerial = DecksResult[number];

/**
 * The keys on the page being edited whose last press on the deck failed, with
 * the error. The deck draws a badge on them, and the grid mirrors the deck,
 * so the grid draws one too. Keyed by the
 * selection's profile and page, not by what the deck shows: a key failed on
 * a page stays failed while the deck is elsewhere.
 */
/** The services whose keys need setting up before they can do anything. */
export type Integration = 'obs' | 'vts' | 'twitch' | 'discord';

/**
 * The integration an action needs set up before it can do anything: OBS's
 * actions need OBS, VTube Studio's need VTube Studio, Twitch's a linked
 * account. Null for every other action.
 */
export function integrationOf(type: string | undefined): Integration | null {
  if (type?.startsWith('obs.')) return 'obs';
  if (type?.startsWith('vts.')) return 'vts';
  if (type?.startsWith('twitch.')) return 'twitch';
  if (type?.startsWith('discord.')) return 'discord';
  return null;
}

/**
 * Whether this action's integration is known not to be set up — the daemon
 * says so (obs.status's, vts.status's, twitch.status's setUp). Not knowing
 * (no daemon, or one without it) is not "not set up": nothing is blocked on
 * a guess. Gates the
 * library's actions, and draws a key's not-set-up face in the grid and
 * inspector.
 */
export function notSetUp(daemon: DaemonView, type: string | undefined): boolean {
  const integration = integrationOf(type);
  if (integration === 'obs') return daemon.obs?.setUp === false;
  if (integration === 'vts') return daemon.vts?.setUp === false;
  if (integration === 'twitch') return daemon.twitch?.setUp === false;
  if (integration === 'discord') return daemon.discord?.setUp === false;
  return false;
}

/** Each integration as a not-set-up key names it, and what to do. */
export const INTEGRATIONS: Record<Integration, { name: string; notSetUp: string }> = {
  obs: { name: 'OBS', notSetUp: 'Its keys do nothing until it is connected in Settings › Integrations.' },
  vts: { name: 'VTube Studio', notSetUp: 'Its keys do nothing until it is connected in Settings › Integrations.' },
  twitch: { name: 'Twitch', notSetUp: 'Its keys do nothing until an account is linked in Settings › Integrations.' },
  discord: { name: 'Discord', notSetUp: 'Its keys do nothing until it is connected in Settings › Integrations.' },
};

/** What a not-set-up action says, whole: "OBS is not set up. Its keys do nothing until…". Null for a set-up one. */
export function notSetUpText(daemon: DaemonView, type: string | undefined): string | null {
  const integration = integrationOf(type);
  if (!integration || !notSetUp(daemon, type)) return null;
  return `${INTEGRATIONS[integration].name} is not set up. ${INTEGRATIONS[integration].notSetUp}`;
}

/** The Settings section where an action's integration is set up: each has its own. Null for an action of none. */
export function settingsSectionOf(type: string | undefined): SettingsSection | null {
  return integrationOf(type);
}

/** By control id, as the daemon names keys ("7" for a Stream Deck's key 7). */
export function failedKeysOn(daemon: DaemonView, selection: Pick<Selection, 'profile' | 'serial' | 'page'>): Record<string, string> {
  const deck = daemon.status?.decks.find((d) => d.serial === selection.serial);
  const failed: Record<string, string> = {};
  for (const f of deck?.failed ?? []) if (f.profile === selection.profile && f.page === selection.page) failed[f.key] = f.error;
  return failed;
}

export interface Selection {
  profile: string;
  serial: string;
  page: string;
  /**
   * The key the inspector shows, or null. With several keys selected it is
   * the anchor: the last key clicked, where a Shift+click range starts.
   */
  key: string | null;
  /**
   * Every selected key, `key` included. Empty
   * exactly when `key` is null.
   */
  keys: string[];
  /**
   * The other decks shown in the editor, each with the page it shows; empty
   * when one deck is shown, which is today's editor exactly. `serial` is the
   * focused deck — the one the toolbar, inspector and key selection act on —
   * and is never in here, so each deck's page is held in one place. Every
   * deck in here is connected and in `profile`; a deck with no layout in it
   * has page "".
   */
  others: Record<string, string>;
}

export interface Choice {
  id: string;
  label: string;
}

export interface DeckChoice extends Choice {
  connected: boolean;
  hasLayout: boolean;
}

export function profileChoices(config: Config): Choice[] {
  return Object.entries(config.profiles).map(([id, p]) => ({ id, label: p.name ?? id }));
}

/** Every virtual deck in the config, by its key under "decks": what a Virtual deck on/off key can turn off. */
export function virtualDeckChoices(config: Config): Choice[] {
  return Object.entries(config.decks ?? {})
    .filter(([, deck]) => deck.virtual !== undefined)
    .map(([id, deck]) => ({ id, label: deck.name ?? `Virtual deck on ${deck.virtual?.output ?? id}` }));
}

export function layoutFor(config: Config, profile: string, serial: string): LayoutDef | null {
  const p = Object.prototype.hasOwnProperty.call(config.profiles, profile) ? config.profiles[profile] : undefined;
  if (!p || !Object.prototype.hasOwnProperty.call(p.layouts, serial)) return null;
  return p.layouts[serial];
}

export function geometryFor(daemon: DaemonView, serial: string): DeckGeometryWithSerial | null {
  return daemon.decks?.find((d) => d.serial === serial) ?? null;
}

/**
 * A page's keys as the editor draws them. **Every page of a virtual deck has
 * its own layout**, so its geometry comes from that page's panel in the
 * config, not from what the deck shows now — the deck may be on another page
 * with another grid. A Stream Deck's keys are its own on every page: the
 * daemon's. Null while the daemon has not described the deck.
 */
export function pageGeometry(config: Config, daemon: DaemonView, serial: string, profile: string, page: string): DeckGeometryWithSerial | null {
  const deck = geometryFor(daemon, serial);
  if (!deck || !config.decks?.[serial]?.virtual) return deck;
  const panel = pagePanelIn(config, profile, serial, page);
  // A placed deck makes a grid again for its size, as the daemon does (src/drivers/virtual.ts layoutFrom).
  const place = config.decks[serial].virtual.place;
  return panel ? { ...deck, ...geometryOfPanel(place ? remakeGrid(panel, place.size) : panel, deck.productName) } : deck;
}

/**
 * The Device dropdown: **only decks that are plugged in right now** — those
 * this profile has a layout for, in config order, then the rest.
 *
 * A deck that is not connected is not listed at all. "The list is the list" — it is a list of devices to work on, not a
 * status display, and **its absence is the indicator that it is missing.**
 * The case that settles it is a deck that has been sold, replaced or
 * upgraded: its serial stays in `config.json` for ever, and it would sit in
 * this dropdown for ever with it.
 *
 * Nothing is lost by it: a layout can only be edited with the deck present,
 * because the grid is drawn from the geometry the daemon reads off the device
 * Every entry this returns therefore has geometry, and
 * `connected` is true on all of them — kept on the type because the daemon's
 * `decks` and `status` lists can disagree for an instant, so callers still
 * guard.
 */
export function deckChoices(config: Config, profile: string, daemon: DaemonView): DeckChoice[] {
  const layouts = Object.keys(config.profiles[profile]?.layouts ?? {});
  const connected = (daemon.decks ?? []).map((d) => d.serial);
  const serials = [...layouts.filter((s) => connected.includes(s)), ...connected.filter((s) => !layouts.includes(s))];
  return serials.map((serial) => {
    const geometry = geometryFor(daemon, serial);
    const name = config.decks?.[serial]?.name ?? geometry?.productName ?? serial;
    return { id: serial, label: name, connected: geometry !== null, hasLayout: layouts.includes(serial) };
  });
}

/**
 * The decks a new profile may cover: **the connected ones**, named in config
 * first. Unlike deckChoices this is not scoped to a profile.
 *
 * Same rule and the same reason as deckChoices: a deck
 * that is not plugged in is not offered. Ticking a sold deck into a new
 * profile would write a layout nobody can edit or see. With none connected
 * the panel already says "No decks are known yet. Plug one in."
 */
export function knownDecks(config: Config, daemon: DaemonView): DeckChoice[] {
  const named = Object.keys(config.decks ?? {});
  const connected = (daemon.decks ?? []).map((d) => d.serial);
  const serials = [...named.filter((s) => connected.includes(s)), ...connected.filter((s) => !named.includes(s))];
  return serials.map((serial) => {
    const geometry = geometryFor(daemon, serial);
    return {
      id: serial,
      label: config.decks?.[serial]?.name ?? geometry?.productName ?? serial,
      connected: geometry !== null,
      hasLayout: false,
    };
  });
}

/** What deleting a page would do, for the confirmation. */
export interface PageDeletion {
  /** Keys in this layout that navigate to it, and would lose that action. */
  links: PageLink[];
  /** The page the deck would start on instead, or null if that does not change. */
  startPageAfter: string | null;
  /** Why it cannot be deleted at all, or null. */
  refusal: string | null;
}

/**
 * A description only — config-document.ts is what actually applies the delete,
 * and test/config-store.test.ts checks this description against what it does.
 * The links come from the same pageLinks() the edit uses, and the start page
 * from the daemon's own startPageOf, so neither rule is restated here.
 */
export function pageDeletion(config: Config, profile: string, serial: string, page: string): PageDeletion | null {
  const layout = layoutFor(config, profile, serial);
  if (!layout || !Object.prototype.hasOwnProperty.call(layout.pages, page)) return null;
  const remaining = Object.keys(layout.pages).filter((id) => id !== page);
  if (remaining.length === 0) {
    return { links: [], startPageAfter: null, refusal: "This is the deck's only page in this profile, and a layout must keep one." };
  }
  const pages = Object.fromEntries(Object.entries(layout.pages).filter(([id]) => id !== page));
  // No startPage fixup here, deliberately. The edit has to write one, because
  // validateConfig refuses a startPage that does not resolve; startPageOf only
  // has to *answer*, and its fallback is the first remaining page — which is
  // exactly what the edit writes. Restating the rule would be a second copy to
  // drift (config-store.test.ts checks the two agree).
  const startPageAfter = startPageOf({ ...layout, pages });
  return {
    links: pageLinks(layout, page),
    startPageAfter: startPageAfter === startPageOf(layout) ? null : startPageAfter,
    refusal: null,
  };
}

/** What a key's label inherits when it sets nothing: config `defaults`, then the daemon's. */
export function labelDefaults(config: Config): { labelPosition: 'top' | 'bottom' | 'center'; labelColor: string; labelSize: number } {
  const d = { ...DEFAULTS, ...config.defaults };
  return { labelPosition: d.labelPosition, labelColor: d.labelColor, labelSize: d.labelSize };
}

/** A profile's display name, for messages: its name, else its ID. */
export function profileLabel(config: Config, profile: string): string {
  return config.profiles[profile]?.name ?? profile;
}

/** A deck's display name, for messages: its configured name, then the model, then the serial. */
export function deckLabel(config: Config, daemon: DaemonView, serial: string): string {
  return config.decks?.[serial]?.name ?? geometryFor(daemon, serial)?.productName ?? serial;
}

/** A page's display name inside a profile's layout, for messages across profiles. */
export function pageLabelIn(config: Config, profile: string, serial: string, page: string): string {
  return config.profiles[profile]?.layouts[serial]?.pages[page]?.name ?? page;
}

/** A page's display name, for messages: its name, else its ID. */
export function pageLabel(layout: LayoutDef, page: string): string {
  return layout.pages[page]?.name ?? page;
}

export function pageChoices(layout: LayoutDef): Choice[] {
  return Object.entries(layout.pages).map(([id, page]) => ({ id, label: page.name ?? id }));
}

/**
 * Keep the selection when it still points at something that exists; otherwise
 * pick a sensible one: the daemon's active profile, the first connected deck
 * with a layout in it, and that layout's start page (the daemon's own rule).
 *
 * `preferredDeck` is the Default deck setting, passed when a window opens:
 * that deck if it is connected and the profile has a layout for it; otherwise
 * the rule above, for this opening only.
 */
export function reconcileSelection(config: Config, daemon: DaemonView, current: Selection | null, preferredDeck: string | null = null): Selection {
  const profiles = Object.keys(config.profiles);
  const active = daemon.status?.activeProfile?.id;
  const profile =
    current && profiles.includes(current.profile) ? current.profile : active && profiles.includes(active) ? active : profiles[0];

  const decks = deckChoices(config, profile, daemon);
  const keepSerial = current && current.profile === profile && decks.some((d) => d.id === current.serial);
  const preferred = preferredDeck === null ? undefined : decks.find((d) => d.id === preferredDeck && d.hasLayout);
  const serial = keepSerial
    ? current!.serial
    : (preferred ?? decks.find((d) => d.connected && d.hasLayout) ?? decks.find((d) => d.hasLayout) ?? decks[0])?.id ?? '';

  const layout = layoutFor(config, profile, serial);
  let page = '';
  if (layout) {
    const keepPage = current && current.profile === profile && current.serial === serial && Object.prototype.hasOwnProperty.call(layout.pages, current.page);
    page = keepPage ? current!.page : startPageOf(layout);
  }
  // The other shown decks: those still connected, never the focused one, each
  // on its page if that page is still in this profile, else its start page.
  const others: Record<string, string> = {};
  for (const [other, otherPage] of Object.entries(current?.others ?? {})) {
    if (other === serial || !decks.some((d) => d.id === other)) continue;
    const otherLayout = layoutFor(config, profile, other);
    const keep = current!.profile === profile && otherLayout !== null && Object.prototype.hasOwnProperty.call(otherLayout.pages, otherPage);
    others[other] = otherLayout === null ? '' : keep ? otherPage : startPageOf(otherLayout);
  }

  const samePage = current && current.profile === profile && current.serial === serial && current.page === page;
  return samePage
    ? { profile, serial, page, key: current!.key, keys: current!.keys, others }
    : { profile, serial, page, key: null, keys: [], others };
}

/**
 * The decks drawn, in the Device list's order (deckChoices): the focused deck
 * and the others. The order is fixed by the config, not by which is focused,
 * so focusing a deck does not move the grids.
 */
export function shownDecks(config: Config, daemon: DaemonView, selection: Pick<Selection, 'profile' | 'serial' | 'others'>): string[] {
  return deckChoices(config, selection.profile, daemon)
    .map((d) => d.id)
    .filter((id) => id === selection.serial || Object.prototype.hasOwnProperty.call(selection.others, id));
}

/**
 * The other shown decks, each marked to go back to its start page: for a
 * profile change, since their pages belonged to the old profile.
 * reconcileSelection turns the "" into each deck's start page in the new one.
 */
export function othersToStartPages(others: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.keys(others).map((serial) => [serial, '']));
}

/** The page a shown deck shows: the focused deck's `page`, another's entry in `others`. */
export function pageOf(selection: Pick<Selection, 'serial' | 'page' | 'others'>, serial: string): string | null {
  if (serial === selection.serial) return selection.page;
  return Object.prototype.hasOwnProperty.call(selection.others, serial) ? selection.others[serial] : null;
}

/**
 * Focus a shown deck: it takes over the toolbar, inspector and selection, and
 * the deck that had them joins the others on the page it was on. Keys are
 * never selected across decks, so the selection is cleared. Not shown: the
 * selection is returned as it is.
 */
export function focusDeck(selection: Selection, serial: string): Selection {
  if (serial === selection.serial || !Object.prototype.hasOwnProperty.call(selection.others, serial)) return selection;
  const { [serial]: page, ...rest } = selection.others;
  return { ...selection, serial, page, key: null, keys: [], others: { ...rest, [selection.serial]: selection.page } };
}

/**
 * Show a deck alongside the others, or stop showing it. A deck added opens on
 * its start page (`followDeck` then moves it to what the deck shows). The last
 * shown deck cannot be hidden. Hiding the focused deck focuses the first other
 * shown deck, in `order` (shownDecks).
 */
export function setShown(config: Config, selection: Selection, serial: string, shown: boolean, order: string[]): Selection {
  const isShown = serial === selection.serial || Object.prototype.hasOwnProperty.call(selection.others, serial);
  if (shown === isShown) return selection;
  if (shown) {
    const layout = layoutFor(config, selection.profile, serial);
    return { ...selection, others: { ...selection.others, [serial]: layout === null ? '' : startPageOf(layout) } };
  }
  if (serial !== selection.serial) {
    const { [serial]: _hidden, ...others } = selection.others;
    return { ...selection, others };
  }
  const next = order.find((s) => s !== serial && Object.prototype.hasOwnProperty.call(selection.others, s)) ?? Object.keys(selection.others)[0];
  if (next === undefined) return selection;
  const focused = focusDeck(selection, next);
  const { [serial]: _gone, ...others } = focused.others;
  return { ...focused, others };
}

/**
 * The decks remembered as shown (the editor preferences' `shownDecks`) added
 * beside the focused deck, each on its start page — followDeck then moves
 * each to what it shows. Only connected decks this editor lists; a remembered
 * deck not plugged in is skipped, and stays remembered. Done once, when the
 * daemon first reports its decks: the window opens before that, and
 * reconciling then would drop every remembered deck as unplugged.
 */
export function restoreShown(config: Config, daemon: DaemonView, selection: Selection, remembered: string[]): Selection {
  const connected = deckChoices(config, selection.profile, daemon).map((d) => d.id);
  let next = selection;
  for (const serial of remembered) {
    if (connected.includes(serial)) next = setShown(config, next, serial, true, connected);
  }
  return next;
}

/** Change the page one shown deck shows, focused or not. The focused deck's key selection goes with its page. */
export function setDeckPage(selection: Selection, serial: string, page: string): Selection {
  if (serial === selection.serial) return page === selection.page ? selection : { ...selection, page, key: null, keys: [] };
  if (!Object.prototype.hasOwnProperty.call(selection.others, serial)) return selection;
  return { ...selection, others: { ...selection.others, [serial]: page } };
}

/**
 * The breadcrumb follows the deck: when the
 * selected deck is showing a page, the selection moves to that profile and
 * page, unconditionally. The selected key is kept only if the page did not
 * change. A deck with nothing to report (disconnected, no session, daemon
 * not connected) leaves the selection as it is.
 *
 * With several decks shown, each of the others follows its own page too,
 * while it shows the selection's profile; only the focused deck moves the
 * profile.
 */
export function followDeck(config: Config, daemon: DaemonView, current: Selection): Selection {
  // Settle on a deck that exists *first*, then follow that one. Following
  // `current.serial` directly misses the deck's real page whenever the
  // selection names no deck that is here: until the daemon reports its decks
  // the serial is "", the lookup below finds nothing, and the editor would
  // open on the layout's start page instead of the page the deck is showing.
  const settled = reconcileSelection(config, daemon, current);
  const status = (serial: string) => (daemon.connected ? daemon.status?.decks.find((d) => d.serial === serial) : undefined);
  const deck = status(settled.serial);
  let focused = settled;
  // Followed into another profile only when it is the active one — a key on
  // the deck switched profile. A deck the editor's profile has no keys for
  // shows an older profile's; following it there would take the editor out of
  // the profile being worked on, so it stays, on a page of its own (App.tsx
  // gives it a blank one). Choosing a deck never changes the profile.
  const active = daemon.status?.activeProfile?.id;
  if (deck?.profile && deck.page && Object.prototype.hasOwnProperty.call(config.profiles, deck.profile) && (deck.profile === settled.profile || deck.profile === active)) {
    const moved = deck.profile !== settled.profile || deck.page !== settled.page;
    // A profile change takes the other decks' pages with it: they were pages
    // of the old profile, so each goes back to its start page before following.
    const others = deck.profile === settled.profile ? settled.others : othersToStartPages(settled.others);
    focused = reconcileSelection(config, daemon, { ...settled, profile: deck.profile, page: deck.page, others, ...(moved ? { key: null, keys: [] } : {}) });
  }
  // Then each other shown deck follows its own page — only while it shows
  // this profile: a deck the profile does not cover keeps the previous one's
  // page, which is not a page here.
  let others = focused.others;
  for (const [serial, page] of Object.entries(focused.others)) {
    const other = status(serial);
    const layout = layoutFor(config, focused.profile, serial);
    if (other?.profile === focused.profile && other.page && other.page !== page && layout && Object.prototype.hasOwnProperty.call(layout.pages, other.page)) {
      others = { ...others, [serial]: other.page };
    }
  }
  return others === focused.others ? focused : { ...focused, others };
}

/**
 * The deck to edit after choosing a profile: the current one if it is
 * connected or the profile has a layout for it, otherwise the first connected deck it covers, otherwise
 * the first deck it has a layout for. Keeps the breadcrumb on a deck the new
 * profile actually shows, so following does not bounce it back.
 */
export function deckForProfile(config: Config, daemon: DaemonView, profile: string, preferred: string): string {
  // A connected deck stays: a profile with no keys for it gets a blank page (App.tsx).
  if (layoutFor(config, profile, preferred) || geometryFor(daemon, preferred) !== null) return preferred;
  const choices = deckChoices(config, profile, daemon);
  return (choices.find((d) => d.connected && d.hasLayout) ?? choices.find((d) => d.hasLayout))?.id ?? preferred;
}

/**
 * The keys selected after clicking one, the way a file manager
 * selects icons:
 * - a plain click selects that key alone;
 * - Ctrl+click adds it, or takes it out if it was selected;
 * - Shift+click selects the run from the anchor (`key`) to it, in reading
 *   order, and keeps the anchor so the next Shift+click starts from the same
 *   place.
 */
export function clickKeys(
  grid: KeyGrid,
  current: Pick<Selection, 'key' | 'keys'>,
  key: string,
  modifiers: { ctrl: boolean; shift: boolean },
): Pick<Selection, 'key' | 'keys'> {
  if (modifiers.shift && current.key !== null) {
    return { key: current.key, keys: rangeSelection(grid, current.key, key) };
  }
  if (modifiers.ctrl) {
    if (!current.keys.includes(key)) return { key, keys: [...current.keys, key] };
    const keys = current.keys.filter((k) => k !== key);
    return { key: current.key === key ? (keys[keys.length - 1] ?? null) : current.key, keys };
  }
  return { key, keys: [key] };
}

/** "3 keys (“Jump”, “Sprint” and key 7)" — what the clipboard holds, for the line under the grid. */
export function clipboardSummary(clip: Clipboard): string {
  const names = clip.keys.map((k) => keyNamed(k.button, k.sourceNumber));
  const count = clip.keys.length === 1 ? '1 key' : `${clip.keys.length} keys`;
  const shown = names.length <= 3 ? joinNames(names) : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
  return `${count} (${shown})`;
}

function joinNames(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * What a paste or copy did, in words — the status line has to name what was
 * skipped and what lost its navigation, because neither is
 * visible on the grid being looked at.
 */
export function placementMessage(verb: 'Pasted' | 'Copied', placement: Placement, destination: string, skippedWhy = 'no place on that deck'): string {
  const written = placement.writes.length;
  const parts: string[] = [];
  if (written === 0 && placement.wrongKind.length > 0 && placement.skipped.length === 0) parts.push(`Nothing ${verb.toLowerCase()} to ${destination}.`);
  else if (written === 0) parts.push(`Nothing ${verb.toLowerCase()}: no copied key has a place on ${destination}.`);
  else parts.push(`${verb} ${written === 1 ? '1 key' : `${written} keys`} to ${destination}.`);
  if (written > 0 && placement.skipped.length > 0) {
    const names = joinNames(placement.skipped.map((k) => keyNamed(k.button, k.sourceNumber)));
    parts.push(`Skipped ${names}: ${placement.skipped.length === 1 ? 'it has' : 'they have'} ${skippedWhy}.`);
  }
  if (placement.wrongKind.length > 0) {
    const names = joinNames(placement.wrongKind.map((k) => keyNamed(k.button, k.sourceNumber)));
    const one = placement.wrongKind.length === 1;
    parts.push(`Skipped ${names}: a slider's or dial's key goes only on a slider or dial, and a button's only on a button, so ${one ? 'it has' : 'they have'} nowhere to land there.`);
  }
  if (placement.lostNavigation.length > 0) {
    const names = joinNames(placement.lostNavigation.map((l) => keyNamed(l.clip.button, l.clip.sourceNumber)));
    const one = placement.lostNavigation.length === 1;
    parts.push(`${names} lost ${one ? 'its' : 'their'} Go to page: that page is not on this deck, so ${one ? 'it needs' : 'they need'} a new target.`);
  }
  return parts.join(' ');
}

/** A deck that Copy to device can send keys to, with its pages. */
export interface DeviceTarget {
  serial: string;
  label: string;
  /** Keys land by row and column, so a deck whose geometry the editor cannot see cannot be copied to. */
  connected: boolean;
  pages: Choice[];
}

/**
 * Where "Copy to device" can send keys: every other deck the profile being
 * edited has a layout for, in the Device dropdown's order. Another profile's
 * decks are reached with Copy, a profile switch and Paste — a copy that reached
 * into a profile you are not looking at would be one you cannot see land.
 */
export function deviceTargets(config: Config, daemon: DaemonView, selection: Selection): DeviceTarget[] {
  return deckChoices(config, selection.profile, daemon)
    .filter((deck) => deck.hasLayout && deck.id !== selection.serial)
    .map((deck) => ({
      serial: deck.id,
      label: deck.label,
      connected: deck.connected,
      pages: pageChoices(layoutFor(config, selection.profile, deck.id)!),
    }));
}

/** Whether a selection change can be shown on the deck right now. */
export function canSwitchDeck(daemon: DaemonView, serial: string): boolean {
  return daemon.connected && (daemon.status?.decks.some((d) => d.serial === serial && d.connected && d.page !== undefined) ?? false);
}

export type KeyKind = 'empty' | 'unbound' | 'bound';

/**
 * - empty: no button.
 * - unbound: shows something (icon, label or background) but does nothing on
 *   press — marked in the grid, since it looks like a bound key.
 * - bound: has an action.
 */
export function keyKind(button: ButtonDef | undefined): KeyKind {
  if (!button || Object.keys(button).length === 0) return 'empty';
  if (!button.action && !button.onRelease) return 'unbound';
  return 'bound';
}

export interface KeyFace {
  background: string;
  icon: string | null;
  /**
   * The icon's scale as a fraction, on the deck's one rule (src/icon-scale.ts):
   * at 1 the whole image fits the key's box, centred; above, it zooms in and
   * the key cuts it. The key's own `iconScale`; else a built-in's is
   * defaults.builtinIconSize and a file's 1, as the deck draws them.
   */
  iconScale: number;
  /** Whether the key sets its own scale, or follows (a built-in: Icon size; a file: 100%). */
  ownScale: boolean;
  /** The share of the key a built-in is drawn at: the missing placeholder's, whatever the key's icon. */
  builtinScale: number;
  label: string | null;
  labelColor: string;
  labelPosition: 'top' | 'bottom' | 'center';
  /** The label size as a fraction of the key's width, from the deck's pixel size. */
  labelScale: number;
  /** The label's font family, as CSS (label-fit.ts fontFamily): the chosen font, falling back to Deckhand's default. */
  labelFont: string;
}

/** Each listed app's resolved icon file, by desktop file ID. */
export type AppIcons = Record<string, string>;

export function appIconsOf(apps: AppListing[] | null | undefined): AppIcons {
  const icons: AppIcons = {};
  for (const app of apps ?? []) if (app.icon) icons[app.id] = app.icon;
  return icons;
}

/**
 * The icon a key shows, as the config would write it: its own
 * icon — a path or `builtin:<name>` — when it has one; none when `icon` is
 * `null`; otherwise its action's built-in default, from the same
 * `defaultIconFor` the daemon draws with. A key with no action has no default.
 *
 * An app key with no icon shows its app's icon from `appIcons` (the daemon's
 * app list, appIconsOf()), as the deck does; it is never written either.
 *
 * A key with states (src/state-icons.ts) draws the state the daemon says
 * the deck shows it in (`live`, liveFacesOn()): its active icon while
 * active, a warning over any icon (warningIconFor), else its own icon or the
 * built-in for that state — the deck's rules. With no live state — another
 * page, no daemon — it shows its default state. Now playing shows its idle
 * icon. The deck is the truth.
 */
export function faceIcon(button: ButtonDef | undefined, live: LiveFace | null = null, appIcons: AppIcons = {}): string | null {
  if (!button) return null;
  const action = button.action;
  const warning = live ? warningIconFor(action, live.state) : null;
  if (warning) return builtinRef(warning);
  if (live?.active && typeof action?.iconActive === 'string' && action.iconActive !== '') return action.iconActive;
  // Present-but-null is "deliberately none"; `in` tells it from absent, which `??` cannot.
  if ('icon' in button) return typeof button.icon === 'string' ? button.icon : null;
  // An app key draws its app's icon, as the daemon resolved it; the built-in only when it has none.
  const appIcon = action?.type === 'app' && typeof action.app === 'string' ? appIcons[action.app] : undefined;
  if (appIcon) return appIcon;
  // The built-in for the state the key is in: its default state, having no live one.
  const state = action?.type === 'media.info' ? { idle: true } : (live?.state ?? keyStates(action)?.defaultState ?? {});
  const name = defaultIconFor(action, state);
  return name === null ? null : builtinRef(name);
}

/**
 * The keys this deck is holding down right now, from the daemon's status.
 * Only while the grid is showing the page the deck is on: a latch is released
 * when the deck leaves the page, so a latch on another page cannot exist, and
 * drawing one would be a lie. The deck is the truth.
 */
export function latchedKeysOn(daemon: DaemonView, selection: Pick<Selection, 'profile' | 'serial' | 'page'>): string[] {
  const deck = daemon.status?.decks.find((d) => d.serial === selection.serial);
  if (!deck || deck.profile !== selection.profile || deck.page !== selection.page) return [];
  return deck.latched ?? [];
}

/**
 * The state each key with states is in on this deck right now, by control
 * id, from the daemon's status — only while the grid shows the page the deck
 * is on, as latchedKeysOn(): elsewhere a key has no live state, and drawing
 * one would be a lie. The deck is the truth.
 */
export function liveFacesOn(daemon: DaemonView, selection: Pick<Selection, 'profile' | 'serial' | 'page'>): Record<string, LiveFace> {
  const deck = daemon.status?.decks.find((d) => d.serial === selection.serial);
  if (!deck || deck.profile !== selection.profile || deck.page !== selection.page) return {};
  return deck.live ?? {};
}

/** Each slider's and dial's value on the deck now, whole percent of its range, by control id: only while the deck shows this page. */
export function valuesOn(daemon: DaemonView, selection: Pick<Selection, 'profile' | 'serial' | 'page'>): Record<string, number> {
  const deck = daemon.status?.decks.find((d) => d.serial === selection.serial);
  if (!deck || deck.profile !== selection.profile || deck.page !== selection.page) return {};
  return deck.values ?? {};
}

/**
 * An approximation of the key face; the deck is the truth. Live faces — clock
 * time, track, active output — are not drawn; default icons are (faceIcon).
 */
export function keyFace(config: Config, button: ButtonDef | undefined, iconSize: number | null, live: LiveFace | null = null, appIcons: AppIcons = {}): KeyFace {
  const d = { ...DEFAULTS, ...config.defaults };
  const size = iconSize ?? 72;
  const icon = faceIcon(button, live, appIcons);
  const builtinScale = d.builtinIconSize / 100;
  return {
    background: button?.background ?? d.background,
    icon,
    iconScale: button?.iconScale !== undefined ? button.iconScale / 100 : icon !== null && icon.startsWith(BUILTIN_PREFIX) ? builtinScale : 1,
    ownScale: button?.iconScale !== undefined,
    builtinScale,
    labelFont: fontFamily(config.defaults?.labelFont),
    label: button?.label ?? null,
    labelColor: button?.labelColor ?? d.labelColor,
    labelPosition: button?.labelPosition ?? d.labelPosition,
    labelScale: (button?.labelSize ?? d.labelSize) / size,
  };
}

/**
 * The fields each editable action type may carry. An action with anything else
 * on it is shown read-only, so editing it here cannot silently drop settings
 * the inspector has no field for.
 */
const EDITABLE_FIELDS: Record<string, readonly string[]> = {
  // A sequence (keys as a list) and gapMs stay read-only: Multi action does sequences.
  hotkey: ['keys', 'holdMs', 'repeat'],
  text: ['text'],
  // `exec` and `wait` are hand-edited only.
  command: ['command'],
  // With its release action; see isPressRelease.
  keyHold: ['keys', 'state'],
  // The toggle: the combo, and its held-down icon the picker sets (shared/icons.ts
  // pairIconFields). `labelOn`/`labelOff` and the backgrounds stay hand-edited.
  toggle: ['keys', 'iconActive'],
  // Each step is checked on its own (MultiForm.tsx); one it cannot edit is shown read-only.
  multi: ['steps'],
  page: ['to', 'back'],
  profile: ['to'],
  // Settings left out here — `player`, `maxChars`, the mute backgrounds —
  // keep a hand-edited key read-only.
  clock: ['format'],
  noop: [],
  editor: [],
  app: ['app'],
  brightness: ['delta', 'value', 'showLevel', 'deck'],
  // On a slider or dial, its device (inspector/ValueForms.tsx): node, label, and input for an input.
  'audio.volume': ['delta', 'showLevel', 'node', 'label', 'input'],
  'audio.micMute': ['iconActive', 'labelMuted', 'labelUnmuted'],
  'audio.mute': ['iconActive', 'labelMuted', 'labelUnmuted'],
  'media.control': ['method', 'iconActive'],
  'media.info': ['show', 'showArt', 'idleLabel', 'pressAction'],
  // By its key under "decks" (inspector/SystemForms.tsx).
  'virtual.power': ['deck', 'iconActive'],
  'sleep.all': ['mode', 'level', 'iconActive'],
  // `match` / `matches` are hand-edited config only: a key using them stays read-only.
  'audio.sink': ['node', 'label', 'moveStreams'],
  'audio.source': ['node', 'label', 'moveStreams'],
  'audio.cycle': ['devices', 'showCurrent', 'moveStreams'],
  'audio.cycleSource': ['devices', 'showCurrent', 'moveStreams'],
  // The soundboard (inspector/SoundForms.tsx): the output as Output device stores it, node and label.
  'sound.play': ['file', 'node', 'label', 'volume', 'mode', 'iconActive'],
  'sound.stopAll': [],
  // With an icon of the person's own for their active state (shared/icons.ts KEY_STATES).
  'obs.stream': ['iconActive'],
  'obs.record': ['iconActive'],
  'obs.recordPause': ['iconActive'],
  // Picked from OBS's own lists, by name (inspector/ObsForms.tsx).
  'obs.scene': ['scene', 'iconActive'],
  'obs.mute': ['input', 'iconActive'],
  'obs.source': ['scene', 'source', 'iconActive'],
  // Picked from VTube Studio's own lists, by ID; the names kept to show (inspector/VtsForms.tsx).
  'vts.hotkey': ['model', 'hotkey', 'modelName', 'hotkeyName'],
  'vts.model': ['model', 'modelName', 'iconActive'],
  'vts.expression': ['model', 'expression', 'modelName', 'expressionName', 'iconActive'],
  // Written in the form (inspector/TwitchForms.tsx).
  'twitch.chat': ['message'],
  'twitch.marker': ['description'],
  'twitch.clip': ['title', 'duration'],
  // The category picked from Twitch's search, by ID; its name kept to show.
  'twitch.streamInfo': ['title', 'category', 'categoryName'],
  // Nothing else to set: what they act on is Discord itself.
  // Mute, Deafen and Input mode: an icon of the person's own for their active state (shared/icons.ts KEY_STATES).
  'discord.mute': ['iconActive'],
  'discord.deafen': ['iconActive'],
  'discord.inputMode': ['iconActive'],
  'discord.leave': [],
  // Picked from Discord's own lists, by ID; the names kept to show (inspector/DiscordForms.tsx).
  'discord.join': ['guild', 'channel', 'guildName', 'channelName'],
  'discord.userVolume': ['user', 'userName', 'delta', 'showLevel'],
};

/** Whether the inspector has a form for this action type (src/renderer/inspector/). */
export function hasForm(type: string): boolean {
  return Object.prototype.hasOwnProperty.call(EDITABLE_FIELDS, type);
}

/**
 * Whether the inspector may edit this key's action as `type`. Only a type with
 * a form. True for a key with no action — it can become anything — and for a
 * key with **another** action: a library pick retargets it, and the form
 * writes the new action once its setting is chosen, keeping icon and label
 * For an action already of that type, only if it carries fields the form has
 * a control for, so editing cannot silently drop one. A key with onRelease is
 * editable only as the Press/Release pair.
 */
export function actionEditable(button: ButtonDef | undefined, type: string): boolean {
  const fields = EDITABLE_FIELDS[type];
  if (!fields) return false;
  // A release action belongs to Press/Release alone, and only as the pair it writes.
  if (button?.onRelease) return type === 'keyHold' && isPressRelease(button);
  const action = button?.action;
  if (!action) return true;
  if (action.type !== type) return true;
  // A hotkey sequence is an array; the form edits single combos only. No keys
  // at all is a hotkey dropped from the library, waiting to be recorded.
  if (type === 'hotkey' && action.keys !== undefined && typeof action.keys !== 'string') return false;
  return Object.keys(action).every((k) => k === 'type' || fields.includes(k));
}

/**
 * Whether a key is exactly what the Press/Release form writes: `keyHold` down
 * on press and `keyHold` up with the same keys on release, and nothing else on
 * either. Any other release action is read-only here.
 */
export function isPressRelease(button: ButtonDef | undefined): boolean {
  const press = button?.action;
  const release = button?.onRelease;
  const only = (a: ActionDef) => Object.keys(a).every((k) => k === 'type' || k === 'keys' || k === 'state');
  return (
    press?.type === 'keyHold' &&
    release?.type === 'keyHold' &&
    typeof press.keys === 'string' &&
    press.keys === release.keys &&
    press.state !== 'up' &&
    release.state === 'up' &&
    only(press) &&
    only(release)
  );
}

const nonEmpty = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

/**
 * Whether an action lacks a setting it cannot run without — what an action
 * dragged from the library has until its form is filled in. The grid marks
 * such a key "not set up": it shows its default icon and looks
 * placed, while a press only logs an error.
 *
 * Mirrors the refusals in the daemon's src/actions/ — a copy, so
 * test/renderer-model.test.ts runs the daemon's own handler on each case here
 * and checks it refuses. A setting that is present but wrong (a device not
 * plugged in, a page that is gone) is not "not set up": other warnings cover
 * those.
 */
export function actionIncomplete(action: ActionDef | undefined): boolean {
  if (!action) return false;
  switch (action.type) {
    case 'hotkey':
      return Array.isArray(action.keys) ? action.keys.length === 0 || !nonEmpty(action.keys[0]) : !nonEmpty(action.keys);
    case 'keyHold':
    case 'toggle':
      return !nonEmpty(action.keys);
    case 'text':
      return typeof action.text !== 'string';
    case 'command':
      return !nonEmpty(action.command) && !(Array.isArray(action.exec) && nonEmpty(action.exec[0]));
    case 'app':
      return !nonEmpty(action.app);
    case 'page':
      return action.back !== true && typeof action.to !== 'string';
    case 'profile':
      return typeof action.to !== 'string';
    case 'multi':
      // A step missing its setting is refused when the key is pressed, and the rest still run.
      return !Array.isArray(action.steps) || action.steps.length === 0 || action.steps.some((step) => actionIncomplete(step as ActionDef));
    case 'brightness':
      return typeof action.value !== 'number' && typeof action.delta !== 'number';
    case 'audio.sink':
      return !nonEmpty(action.node) && !nonEmpty(action.match);
    case 'audio.source':
      return !nonEmpty(action.node);
    case 'audio.cycle':
      return !(Array.isArray(action.devices) && action.devices.length >= 2) && !(Array.isArray(action.matches) && action.matches.length >= 2);
    // No `matches` form for audio.cycleSource: it has only ever taken `devices`.
    case 'audio.cycleSource':
      return !(Array.isArray(action.devices) && action.devices.length >= 2);
    case 'sound.play':
      return !nonEmpty(action.file);
    case 'virtual.power':
      return !nonEmpty(action.deck);
    case 'obs.scene':
      return !nonEmpty(action.scene);
    case 'obs.mute':
      return !nonEmpty(action.input);
    case 'obs.source':
      return !nonEmpty(action.scene) || !nonEmpty(action.source);
    case 'vts.hotkey':
      return !nonEmpty(action.model) || !nonEmpty(action.hotkey);
    case 'vts.model':
      return !nonEmpty(action.model);
    case 'vts.expression':
      return !nonEmpty(action.model) || !nonEmpty(action.expression);
    case 'twitch.chat':
      return !nonEmpty(action.message);
    // Marker and Clip need nothing set.
    case 'twitch.streamInfo':
      return !nonEmpty(action.title) && !nonEmpty(action.category);
    case 'discord.join':
      return !nonEmpty(action.channel);
    case 'discord.userVolume':
      return !nonEmpty(action.user);
    default:
      return false;
  }
}

/**
 * The decks a profile covers, by display name, so the UI can say plainly which
 * decks a profile switch changes. Connected decks it does not cover feed the
 * uncovered-deck warning.
 */
export function profileCoverage(
  config: Config,
  daemon: DaemonView,
  profile: string,
): { covered: string[]; uncoveredConnected: string[] } {
  const layouts = Object.keys(config.profiles[profile]?.layouts ?? {});
  const label = (serial: string) =>
    config.decks?.[serial]?.name ?? geometryFor(daemon, serial)?.productName ?? serial;
  const uncoveredConnected = (daemon.decks ?? []).filter((d) => !layouts.includes(d.serial)).map((d) => label(d.serial));
  return { covered: layouts.map(label), uncoveredConnected };
}

/** Every serial any profile has a layout for — the same set the daemon calls `configured`. */
function configuredSerials(config: Config): string[] {
  const serials = new Set<string>();
  for (const profile of Object.values(config.profiles)) for (const serial of Object.keys(profile.layouts)) serials.add(serial);
  return [...serials];
}

/**
 * Why there is no grid to show. Five situations, each said differently:
 *
 * - `daemon-down` — the socket is not answering, so **nothing** is known:
 *   not which decks exist, not whether any is plugged in.
 * - `never-configured` — the daemon is there, no deck is plugged in, and no
 *   profile has a layout for any deck. The empty configuration a first
 *   install with no hardware writes.
 * - `all-unplugged` — decks are configured; **none** is plugged in.
 * - `no-layout` — a deck **is** plugged in and this profile has no layout for
 *   it. The only case where offering to add a layout means anything.
 * - `deck-unplugged` — **a guard, not a state you can reach by clicking.**
 *   The Device dropdown lists only connected decks, so the selection is
 *   always a deck that is present; this covers the instant in which the
 *   daemon's `decks` and `status` lists disagree, rather than a deck someone
 *   selected and unplugged. Kept because drawing a grid with no geometry is
 *   the alternative.
 *
 * The order matters as much as the list. "Nothing is connected" is tested
 * before anything per-deck, because with nothing plugged in the selection
 * names no deck (or, for an instant, a stale one), and a per-deck sentence
 * would either be about a deck that is not there or name one deck while
 * every deck is missing.
 *
 * Null means there is a grid to draw.
 */
export type EmptyStateKind = 'daemon-down' | 'never-configured' | 'all-unplugged' | 'no-layout' | 'deck-unplugged';

export interface EmptyState {
  kind: EmptyStateKind;
  /** The heading. */
  title: string;
  /** The sentence under it. */
  detail: string;
  /** Only `no-layout` offers it: there is no deck to add a layout for in the others. */
  canAddLayout: boolean;
}

export function emptyState(config: Config, daemon: DaemonView, selection: Pick<Selection, 'profile' | 'serial'>): EmptyState | null {
  // First, because it is the answer to every other question: with no daemon
  // the editor does not know what is plugged in, so it must not say.
  if (!daemon.connected) {
    return {
      kind: 'daemon-down',
      title: 'The Deckhand daemon is not running',
      // Carries what the Notices banner would otherwise repeat underneath:
      // App.tsx hides that one while this shows.
      detail: `${daemon.problem ?? 'The editor cannot reach it'}. Until it starts, the editor cannot see any deck. Your edits are still saved, and the decks pick them up when it runs.`,
      canAddLayout: false,
    };
  }

  // Before anything per-deck: with nothing plugged in at all, a sentence about
  // one deck understates it. Say what is true of the whole machine, then name
  // the decks it is waiting for.
  if ((daemon.decks ?? []).length === 0) {
    const configured = configuredSerials(config);
    if (configured.length === 0) {
      return {
        kind: 'never-configured',
        title: 'No Stream Deck is connected',
        detail: 'Nothing has been set up yet. Plug a deck in and it appears here — the daemon picks it up without a restart.',
        canAddLayout: false,
      };
    }
    const names = joinNames(configured.map((serial) => deckLabel(config, daemon, serial)));
    return {
      kind: 'all-unplugged',
      title: 'No Stream Deck is connected',
      detail: `${names} ${configured.length === 1 ? 'is' : 'are'} set up, but not plugged in. Plug one in to edit its layout.`,
      canAddLayout: false,
    };
  }

  // Something is plugged in, so from here the per-deck language is about a
  // deck that really is there, or really is the one missing.
  const layout = layoutFor(config, selection.profile, selection.serial);
  if (layout) {
    if (geometryFor(daemon, selection.serial) !== null) return null;
    return {
      kind: 'deck-unplugged',
      title: `${deckLabel(config, daemon, selection.serial)} is not connected`,
      detail: 'Its layout comes from the deck itself, so plug it in to edit this page.',
      canAddLayout: false,
    };
  }

  // A real, connected deck this profile does not cover: the one case where
  // this sentence is true and adding a layout makes sense.
  const name = deckLabel(config, daemon, selection.serial);
  return {
    kind: 'no-layout',
    title: `This profile has no layout for ${name}`,
    detail: `Switching to this profile leaves ${name} showing whatever it had.`,
    canAddLayout: true,
  };
}

/**
 * The toolbar's connection state. It does not depend on a deck being
 * selected: the case that most needs it, nothing connected at all, has none.
 */
export type ConnectionState = 'daemon-down' | 'no-decks' | 'connected' | 'disconnected';

export interface ConnectionPill {
  state: ConnectionState;
  label: string;
}

export function connectionPill(config: Config, daemon: DaemonView, selection: Pick<Selection, 'profile' | 'serial'>): ConnectionPill {
  if (!daemon.connected) return { state: 'daemon-down', label: 'Daemon not running' };
  // The same precedence emptyState() uses, so the pill and the card can never
  // disagree: with nothing plugged in at all, "Not connected" would read as
  // being about the selected deck and imply the others are fine.
  if ((daemon.decks ?? []).length === 0) return { state: 'no-decks', label: 'No decks connected' };
  // Past here at least one deck is plugged in, so "No decks connected" would
  // be false: a selection that is not among them is a *stale* selection, and
  // "Not connected" is the true thing to say about it.
  const selected = deckChoices(config, selection.profile, daemon).find((d) => d.id === selection.serial);
  if (!selected || !selected.connected) return { state: 'disconnected', label: 'Not connected' };
  return { state: 'connected', label: 'Connected' };
}

/** One line describing what a key does, for its tooltip and the inspector. */
export function describeAction(button: ButtonDef | undefined): string {
  const action = button?.action;
  if (!action) return button?.onRelease ? 'runs an action on release only' : 'does nothing when pressed';
  if (action.type === 'hotkey') {
    const keys = Array.isArray(action.keys) ? action.keys.join(', then ') : String(action.keys ?? '');
    return `hotkey ${keys}`;
  }
  return action.type;
}

/**
 * A key's box and shape, for its icon scale's mark (src/icon-scale.ts
 * wholeImageMark): a virtual deck's control at its size in pixels with its
 * shape; a Stream Deck's key square, as it is drawn (a Studio's too).
 */
export function keyBoxOf(geometry: Pick<DeckGeometry, 'units' | 'keys'> | null, key: string): ShapeBox | null {
  const k = geometry?.keys.find((p) => p.id === key);
  if (!k) return null;
  if (geometry?.units === 'pixels') return { w: k.w, h: k.h, shape: k.shape, radius: k.radius };
  return { w: 1, h: 1 };
}

/**
 * Every image file the shown pages draw, for the main process to watch and
 * stamp (IconFiles.watchFiles): a file put back or replaced gets a new stamp,
 * so the grid fetches it again. Both faces of a key with states — its default
 * and its active state's, which the daemon's live state flips it to — and a
 * virtual deck page's background image or texture (Codex, PR #10), and a slider's or
 * dial's chosen layer images (Codex, PR #12).
 */
export function watchedImages(pages: ReadonlyArray<PageDef>, appIcons: AppIcons = {}): string[] {
  return [
    ...new Set(
      pages
        .flatMap((p) => Object.values(p.buttons))
        // Not `.map(faceIcon)`: that passes the array index as the second argument.
        .flatMap((b) => {
          const states = keyStates(b.action);
          return [faceIcon(b, null, appIcons), states ? faceIcon(b, { state: states.activeState, active: true }, appIcons) : null];
        })
        .filter((i): i is string => i !== null)
        .concat(pages.flatMap((p) => pictureOf(backgroundOf(p.background))?.source ?? []))
        // A slider's or dial's chosen layer images: replaced on disk, the grid draws the new one (Codex, PR #12).
        .concat(pages.flatMap((p) => Object.values(p.buttons).flatMap((b) => Object.values(b.layers ?? {}).filter((l): l is string => typeof l === 'string' && l !== '')))),
    ),
  ];
}
