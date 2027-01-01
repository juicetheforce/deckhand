import * as dbus from 'dbus-next';
import { execFile } from 'node:child_process';
import { readFileSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { STATE_DIR } from '../backups.js';
import { mutterConnector } from '../connector-names.js';
import type { TouchAstrayReply } from '../control/protocol.js';

/**
 * On GNOME, the screen a paired touchscreen's touches go to.
 *
 * A virtual deck reads its touchscreen directly, grabbed, so while it is on the
 * desktop never sees those touches. While it is off they are the desktop's, and
 * GNOME sends a touchscreen nobody has mapped, and that it cannot tell by its
 * name or size, to its built-in monitor, or with none spreads it over all the
 * screens as one (GNOME 50.1, read; measured, a touch landed on another
 * screen), and has no Settings page to change it. So **on GNOME, pairing a
 * touchscreen writes its mapping**, removing the pairing puts back whatever was
 * there before, and uninstalling does the same (Ryan's decision, 2026-12-20;
 * what was there before restored rather than cleared, 2026-12-22). **Nothing
 * is written unless mutter's DisplayConfig is on the session bus**, so KDE,
 * which may have GNOME's schemas installed too, is never touched.
 *
 * The mapping is `org.gnome.desktop.peripherals.touchscreen`'s `output`,
 * relocated per touchscreen model at
 * `/org/gnome/desktop/peripherals/touchscreens/<vid>:<pid>/`, as mutter's own
 * `[vendor, product, serial]` for the screen (from DisplayConfig's
 * GetCurrentState, never made from the daemon's EDID key, which is not
 * mutter's), with mutter's connector name as a fourth only when another
 * connected screen has the same three: mutter 50.1 uses the fourth only then
 * (`meta-input-mapper.c`, read). **Mutter treats an unset key as automatic and
 * any value, `['', '', '']` included, as set**, so what was there before is
 * read with `dconf read`, which prints nothing for an unset key, and put back
 * with `dconf reset` when it was unset.
 *
 * **One mapping per touchscreen model**: two identical touchscreens share it,
 * so GNOME sends both to one screen whatever is written. The first paired is
 * mapped; a second of the same model is paired as always and the journal says
 * so once (Ryan, 2026-12-22, a known limit). It matters only while those decks
 * are off: while on, each grabs its own touchscreen.
 *
 * **A deck placed on a screen is touched through the desktop**, so one on a
 * touchscreen nobody has mapped is not touched at all: its touches go elsewhere.
 * Settings then offers the tap a pairing has, and the mapping written from it is
 * that *screen's* (`screenOwner`), shared by every deck placed on it and put back
 * once none is. No deck reads that touchscreen, so nothing is paired. It is
 * offered only where it can be needed (`astray`): GNOME places many
 * touchscreens by itself. One such a tap was made for stays open to another, on every other
 * screen: nothing else shows that it was made for the wrong one, or could put it right.
 *
 * **A value someone has changed since Deckhand wrote it is theirs**: removing
 * the pairing then leaves it as it is. **And nothing is put back away from
 * GNOME either**: every write, the undo's included, needs mutter on the bus —
 * which also keeps a test's daemon, held off the desktop's buses, from ever
 * acting on a real record (scripts/test/no-live-buses.mjs).
 *
 * What was written, and what was there before, is kept in the state directory
 * (`gnome-touch-map.json`), so it survives restarts and the uninstaller can put
 * it back (`node dist/services/gnome-touch-map.js restore`). One change at a
 * time. Nothing here runs at rest: only a pairing, its removal, the daemon's
 * start (a pairing removed while it was not running), uninstalling, and
 * Settings › Decks asking which screens a touch may miss.
 */

/** Where what was written, and what was there before, is kept. */
export const MAP_PATH = path.join(STATE_DIR, 'gnome-touch-map.json');
/** `dconf`; overridable for tests only. */
const DCONF = process.env.DECKHAND_DCONF ?? 'dconf';
const DISPLAY_CONFIG = 'org.gnome.Mutter.DisplayConfig';
const INPUT_MAPPING = 'org.gnome.Mutter.InputMapping';
/** How long mutter is given to answer: a one-shot deadline per ask, never at rest. */
const ASK_MS = 5000;

/** One touchscreen model's mapping, as Deckhand wrote it. */
interface Entry {
  /** What `dconf read` gave before Deckhand wrote anything: null when the key was unset. */
  before: string | null;
  /** What `dconf read` gave after Deckhand wrote it. */
  wrote: string;
  /** The one of `decks` whose screen is written. */
  writer: string;
  /** Every deck paired with a touchscreen of this model, and every screen with decks placed on it that one was tapped for (screenOwner), and the value its screen would be. */
  decks: Record<string, string>;
  /**
   * When each deck's pairing was saved (config.json's time once it had it), in
   * ms: a configuration read from a file written before it cannot undo it
   * (settle). Absent: long ago.
   */
  pairedAt?: Record<string, number>;
  /** Which touchscreen of this model each was said of: its serial, else the port it hung from. Absent: not kept yet, or it has neither. */
  tapped?: Record<string, string>;
}
interface State {
  touchscreens: Record<string, Entry>;
}

export interface TouchModel {
  vendor: string;
  product: string;
}
/** A touchscreen as a tap knows it (touchscreens.ts, touchIdentity): of two of a model, which. */
export interface Tapped extends TouchModel {
  serial?: string;
  path?: string;
}

export interface MapResult {
  /** Whether the mapping now sends this touchscreen's touches to this deck's screen. */
  mapped: boolean;
  /** What happened, in a few words, for the journal and the reply. */
  says: string;
}

/** The model as mutter keys its setting (`%.4x:%.4x`), or null when the IDs are not four hex digits each. */
export function modelOf(touch: TouchModel): string | null {
  const vendor = touch.vendor.toLowerCase();
  const product = touch.product.toLowerCase();
  return /^[0-9a-f]{4}$/.test(vendor) && /^[0-9a-f]{4}$/.test(product) ? `${vendor}:${product}` : null;
}

/** Who a mapping is for when it is for the decks placed on a screen: the screen, by its key (src/screens.ts), where a pairing's is its deck. */
export const screenOwner = (screen: string): string => `screen:${screen}`;

/** Whether an owner is a screen, and not a deck. */
const isScreen = (owner: string): boolean => owner.startsWith('screen:');

/** An owner in the journal's words. */
const who = (owner: string): string => (isScreen(owner) ? `the decks placed on ${owner.slice('screen:'.length)}` : owner);

/** The model of a screen's touchscreen, which the config does not know: whichever was tapped for it. */
const ANY = '*';

/** Each virtual deck in the config with a touchscreen, and that touchscreen's model; and each screen with a deck placed on it. */
export function pairedTouchscreens(config: { decks?: Record<string, { virtual?: { touch?: TouchModel; place?: { screen: string } } }> } | null): Map<string, string> {
  const paired = new Map<string, string>();
  for (const [deck, def] of Object.entries(config?.decks ?? {})) {
    const model = def.virtual?.touch ? modelOf(def.virtual.touch) : null;
    if (model) paired.set(deck, model);
    if (def.virtual?.place) paired.set(screenOwner(def.virtual.place.screen), ANY);
  }
  return paired;
}

/** Whether a configuration still has what a mapping of `model` was written for. */
const holds = (paired: ReadonlyMap<string, string>, owner: string, model: string): boolean => [model, ANY].includes(paired.get(owner) ?? '');

/** The key of a touchscreen model's mapping, as dconf names it. */
export function settingKey(model: string): string {
  return `/org/gnome/desktop/peripherals/touchscreens/${model}/output`;
}

/** An array of strings as GVariant text, for `dconf write`: `['GRA', 'HD Display', '0x00000000']`. */
export function gvariantStrings(values: readonly string[]): string {
  return `[${values.map((v) => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`).join(', ')}]`;
}

// ---- dconf ----

class DconfError extends Error {}

function dconf(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(DCONF, args, { timeout: 5000, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) {
        const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
        reject(new DconfError(missing ? `${DCONF} is not installed` : `dconf ${args[0]} failed: ${(stderr || err.message).trim()}`));
      } else resolve(stdout.trim());
    });
  });
}

/** The key's value as dconf prints it, or null when it is unset. */
async function readKey(key: string): Promise<string | null> {
  const value = await dconf(['read', key]);
  return value === '' ? null : value;
}

/** Put a key back as it was: its old value, or unset. */
async function putBack(key: string, before: string | null): Promise<void> {
  if (before === null) await dconf(['reset', key]);
  else await dconf(['write', key, before]);
}

// ---- mutter ----

/** A screen as mutter names it, whether it is the computer's own, and its corner on the desktop: null when it is off. */
interface MutterScreen {
  connector: string;
  vendor: string;
  product: string;
  serial: string;
  builtIn: boolean;
  at: string | null;
}

interface DbusInterface {
  NameHasOwner(name: string): Promise<boolean>;
}
type MutterName = [connector: string, vendor: string, product: string, serial: string];
interface DisplayConfig {
  GetCurrentState(): Promise<[number, Array<[MutterName, unknown, Record<string, dbus.Variant>]>, Array<[x: number, y: number, number, number, boolean, MutterName[], unknown]>, unknown]>;
}
interface InputMapping {
  GetDeviceMapping(node: string): Promise<[x: number, y: number, number, number]>;
}

/**
 * What mutter answers to `ask`, or null when its DisplayConfig is not on the
 * session bus (not GNOME), or there is no session bus. Asked by name first, so
 * nothing is started by asking.
 */
async function askMutter<T>(ask: (bus: dbus.MessageBus) => Promise<T>, why?: (reason: string) => void): Promise<T | null> {
  let bus: dbus.MessageBus;
  try {
    bus = dbus.sessionBus();
  } catch (err) {
    why?.(`no session bus (${(err as Error).message})`);
    return null;
  }
  // Every way the ask can end without an answer ends it, so the one queue of
  // changes never waits for good: an error (a failed connect, a reset); a
  // clean close by the broker, which dbus-next 0.10.2 gives only as an 'end'
  // on its private connection and never answers pending calls after (as
  // src/services/mpris.ts reads it); and a one-shot deadline, for a mutter
  // that never answers. Mutter answers in milliseconds.
  let deadline: NodeJS.Timeout | undefined;
  const lost = new Promise<null>((resolve) => {
    const end = (reason: string) => {
      why?.(reason);
      resolve(null);
    };
    bus.on('error', (err: Error) => end(`the session bus went away (${err.message})`));
    (bus as unknown as { _connection?: NodeJS.EventEmitter })._connection?.on('end', () => end('the session bus closed the connection'));
    deadline = setTimeout(() => end(`mutter did not answer within ${ASK_MS / 1000} s`), ASK_MS);
  });
  const answer = async (): Promise<T | null> => {
    const daemon = await bus.getProxyObject('org.freedesktop.DBus', '/org/freedesktop/DBus');
    const names = daemon.getInterface('org.freedesktop.DBus') as unknown as DbusInterface;
    if (await names.NameHasOwner(DISPLAY_CONFIG)) return ask(bus);
    why?.(`${DISPLAY_CONFIG} is not on the session bus`);
    return null;
  };
  try {
    return await Promise.race([answer(), lost]);
  } catch (err) {
    why?.(`mutter did not answer (${(err as Error).message})`);
    return null;
  } finally {
    clearTimeout(deadline);
    bus.disconnect();
  }
}

/** The connected screens as mutter names them, or null away from GNOME. */
function mutterScreens(why?: (reason: string) => void): Promise<MutterScreen[] | null> {
  return askMutter(async (bus) => {
    const object = await bus.getProxyObject(DISPLAY_CONFIG, '/org/gnome/Mutter/DisplayConfig');
    const [, monitors, logical] = await (object.getInterface(DISPLAY_CONFIG) as unknown as DisplayConfig).GetCurrentState();
    const at = new Map(logical.flatMap(([x, y, , , , shown]) => shown.map(([connector]) => [connector, `${x},${y}`])));
    return monitors.map(([[connector, vendor, product, serial], , more]) => ({ connector, vendor, product, serial, builtIn: more['is-builtin']?.value === true, at: at.get(connector) ?? null }));
  }, why);
}

/** Where mutter sends each of these touchscreens' touches now: the corner of a screen, or null for no one screen, or for a mutter that cannot say. */
async function sentTo(nodes: readonly string[]): Promise<Array<string | null>> {
  const said = await askMutter(async (bus) => {
    const mapping = (await bus.getProxyObject(INPUT_MAPPING, '/org/gnome/Mutter/InputMapping')).getInterface(INPUT_MAPPING) as unknown as InputMapping;
    return Promise.all(nodes.map((node) => mapping.GetDeviceMapping(node).then(([x, y]) => `${x},${y}`, () => null)));
  });
  return said ?? nodes.map(() => null);
}

/** The screen on the kernel's connector `output`: as given, else as mutter spells it. */
function screenOn(screens: MutterScreen[], output: string): MutterScreen | undefined {
  return screens.find((s) => s.connector === output) ?? screens.find((s) => s.connector === mutterConnector(output));
}

/** Mutter's mapping for a screen: its three strings, and its connector when another screen shares them. */
function valueFor(screen: MutterScreen, screens: MutterScreen[]): string[] {
  const three = [screen.vendor, screen.product, screen.serial];
  const twin = screens.some((s) => s !== screen && s.vendor === screen.vendor && s.product === screen.product && s.serial === screen.serial);
  return twin ? [...three, screen.connector] : three;
}

/** A screen that says nothing of itself, as one behind an adapter may: "unknown" is mutter's word for it here, and no mapping that says so matches it (50.1, `meta-monitor.c`, read). */
const nameless = (screen: MutterScreen): boolean => [screen.vendor, screen.product, screen.serial].includes('unknown');

/** The computer's own screen, whether it is on or not, which its own touchscreen is: but with two of them only a tap can tell which is whose. */
function ownOf(screens: readonly MutterScreen[]): MutterScreen | undefined {
  const own = screens.filter((s) => s.builtIn);
  return own.length === 1 ? own[0] : undefined;
}

/** The connected screen a mapping names, as mutter finds it: by the three strings, and by the connector only among those that share them. */
function namedBy(mapping: string, screens: MutterScreen[]): MutterScreen | undefined {
  const said = [...mapping.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g)].map(([, one, other]) => (one ?? other).replace(/\\(.)/g, '$1'));
  if (said.length < 3) return undefined;
  return screens.find((s) => !nameless(s) && valueFor(s, screens).every((part, i) => i >= said.length || part === said[i]));
}

// ---- the screens a touch may miss ----

/** A touchscreen that is attached. */
export interface Attached extends TouchModel {
  devnode: string;
  /** One that is not is the computer's own. */
  usb: boolean;
}

/**
 * Of the touchscreens, those whose screen nobody has said (`loose`), those a tap for placed decks has said it of, with that
 * screen (`tapped`), and the screens the rest are said to be, by someone's own hand or a pairing (`theirs`). Said: by a
 * mapping that names a screen that is connected, for mutter can do nothing with any other. Nor is a laptop's own a question,
 * its screen being off or not.
 */
async function sortOut<T extends Attached>(attached: readonly T[], screens: MutterScreen[]): Promise<{ loose: T[]; tapped: Map<T, MutterScreen>; theirs: Set<MutterScreen> }> {
  const loose: T[] = [];
  const tapped = new Map<T, MutterScreen>();
  const theirs = new Set<MutterScreen>();
  const ours = written();
  for (const touch of attached) {
    const model = modelOf(touch);
    if (!model || (!touch.usb && ownOf(screens))) continue;
    const mapping = await readKey(settingKey(model));
    const screen = mapping === null ? undefined : namedBy(mapping, screens);
    if (!screen) loose.push(touch);
    else if (ours[model]?.wrote === mapping && isScreen(ours[model].writer)) tapped.set(touch, screen);
    else theirs.add(screen);
  }
  return { loose, tapped, theirs };
}

/**
 * On GNOME, those of the screens (`connectors`, the kernel's names) that touches may miss (`screens`): a
 * touchscreen is attached whose screen nobody has said, and mutter sends its
 * touches to another, or to all of them as one. Whether the screen is that touchscreen's
 * only a tap can tell. Never the computer's own, unless it has two, nor one another touchscreen is said to be,
 * nor one that no mapping can name; and none where all that is on shows one
 * picture, or anywhere else. `attached`: the touchscreens no virtual deck is paired with.
 * No more is read than it takes to say so. **What mutter goes by for one nobody has mapped is
 * not taken for right**: before all else a screen as large as the touchscreen says it is, and
 * a controller can say it is as large as another screen (touchscreens.ts).
 *
 * And those a tap was made for another screen than (`again`), that touchscreen being there: which of the two it was
 * meant for only the person knows. The computer's own is one of them, its touchscreen being on USB on many. Not a screen
 * that is another's by someone's own hand, or by a pairing.
 */
export function astray(connectors: readonly string[], attached: readonly Attached[]): Promise<TouchAstrayReply> {
  if (attached.length === 0 || connectors.length === 0) return Promise.resolve({ screens: [], again: [] });
  // In its turn: after a pairing that has just been removed has had its mapping put back.
  return oneAtATime(() => missedNow(connectors, attached));
}

async function missedNow(connectors: readonly string[], attached: readonly Attached[]): Promise<TouchAstrayReply> {
  const screens = (await mutterScreens()) ?? [];
  if (new Set(screens.flatMap((s) => s.at ?? [])).size < 2) return { screens: [], again: [] };
  const { loose, tapped, theirs } = await sortOut(attached, screens);
  const said = [...tapped.values()];
  const sent = loose.length === 0 ? [] : await sentTo(loose.map((t) => t.devnode));
  /** Of the screens that are on, that a mapping can name and that are nobody else's, those that `may` is true of. */
  const those = (may: (screen: MutterScreen) => boolean) =>
    connectors.filter((connector) => {
      const screen = screenOn(screens, connector);
      return screen !== undefined && screen.at !== null && !theirs.has(screen) && !nameless(screen) && may(screen);
    });
  return {
    screens: those((screen) => screen !== ownOf(screens) && !said.includes(screen) && sent.some((at) => at !== screen.at)),
    again: those((screen) => said.some((other) => other !== screen)),
  };
}

/** On GNOME, those of the touchscreens a tap can say the screen of, for the first time or again: no other is to be sent anywhere by it. */
export function tappable<T extends Attached>(attached: readonly T[]): Promise<T[]> {
  return oneAtATime(async () => {
    const screens = await mutterScreens();
    if (screens === null) return [];
    const { loose, tapped } = await sortOut(attached, screens);
    return attached.filter((touch) => loose.includes(touch) || tapped.has(touch));
  });
}

// ---- what was written ----

function load(): State {
  let text: string;
  try {
    text = readFileSync(MAP_PATH, 'utf8');
  } catch {
    return { touchscreens: {} };
  }
  try {
    const saved = JSON.parse(text) as Partial<State>;
    if (typeof saved.touchscreens !== 'object' || saved.touchscreens === null) throw new Error('no "touchscreens"');
    return { touchscreens: saved.touchscreens };
  } catch (err) {
    // Kept, not overwritten, so what it says can still be put back by hand.
    throw new Error(`${MAP_PATH} cannot be read (${(err as Error).message}): nothing is changed until it is fixed or removed`);
  }
}

/** What was written, for asking alone: nothing, when that cannot be read. */
function written(): State['touchscreens'] {
  try {
    return load().touchscreens;
  } catch {
    return {};
  }
}

async function save(state: State): Promise<void> {
  if (Object.keys(state.touchscreens).length === 0) {
    await fs.rm(MAP_PATH, { force: true });
    return;
  }
  const temp = `${MAP_PATH}.${process.pid}.tmp`;
  await fs.mkdir(STATE_DIR, { recursive: true, mode: 0o700 });
  await fs.writeFile(temp, JSON.stringify(state, null, 2) + '\n');
  await fs.rename(temp, MAP_PATH);
}

/** The newest configuration settled against, and when its file was written. */
let latest: { paired: ReadonlyMap<string, string>; readAt: number } | null = null;

/** One change at a time, each reading the file afresh. */
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

function log(line: string): void {
  console.log(`[touch-map] ${line}`);
}

/** All that is kept of one of an entry's decks or screens, gone. */
function forget(entry: Entry, owner: string): void {
  delete entry.decks[owner];
  delete entry.pairedAt?.[owner];
  delete entry.tapped?.[owner];
}

/**
 * A deck is no longer paired with a touchscreen of `model`'s, or a screen has no
 * deck placed on it any more: if it was the one written, the next of that model
 * is written instead, or, with none left, what was there before is put back —
 * unless someone has changed it since.
 */
async function releaseFrom(state: State, model: string, deck: string): Promise<void> {
  const entry = state.touchscreens[model];
  if (!entry || !(deck in entry.decks)) return;
  forget(entry, deck);
  const key = settingKey(model);
  if (entry.writer !== deck) return;
  const now = await readKey(key);
  const next = Object.keys(entry.decks).sort()[0];
  if (now !== entry.wrote) {
    log(`${key} was changed since Deckhand wrote it: left as it is`);
    if (next === undefined) delete state.touchscreens[model];
    else entry.writer = next;
    return;
  }
  if (next === undefined) {
    await putBack(key, entry.before);
    delete state.touchscreens[model];
    log(`${key} put back as it was before pairing: ${entry.before ?? 'unset'}`);
    return;
  }
  await dconf(['write', key, entry.decks[next]]);
  entry.writer = next;
  entry.wrote = (await readKey(key)) ?? '';
  log(`${key} now ${entry.wrote}, for ${who(next)}, the other with this touchscreen model`);
}

/**
 * A touchscreen of `touch`'s model was paired with `deck`, shown on the
 * kernel's connector `output`: on GNOME, send its touches to that screen.
 * Called by the editor once the pairing is saved (`virtual.mapTouch`), with
 * `savedAt`, the time of config.json once it had the pairing: a configuration
 * written after that without the pairing removes it again, whenever this runs.
 * For the decks placed on a screen, `deck` is that screen (`screenOwner`), and
 * what the configuration has to have is one of them. `twin`: another touchscreen of
 * its model is connected, whose the one mapping there is may be; without one, or with
 * the screen it names not there, the newest tap says whose it is. **A touchscreen is on one screen**:
 * what a tap for placed decks said of this very one before was made for the wrong screen, and goes; so does
 * what it said of any of the model, where there is this one alone. What a deck is paired with stays the deck's
 * until the configuration has it no more: its own touchscreen may only be unplugged.
 */
export function mapPairing(deck: string, output: string, touch: Tapped, savedAt = Date.now(), twin = false): Promise<MapResult> {
  return oneAtATime(async () => {
    const model = modelOf(touch);
    if (!model) throw new Error(`a touchscreen's vendor and product are four hex digits each, not ${touch.vendor}:${touch.product}`);
    // A config saved after the pairing, and already read without it, has removed it again (Codex, PR #27).
    if (latest && latest.readAt > savedAt && !holds(latest.paired, deck, model)) {
      log(`${who(deck)}: no longer in config.json, so the touchscreen mapping is not written`);
      return { mapped: false, says: 'no longer in config.json' };
    }
    const screens = await mutterScreens();
    if (screens === null) return { mapped: false, says: 'not GNOME: nothing written' };
    const state = load();
    // A deck has one touchscreen: one of another model it had is let go first.
    for (const other of Object.keys(state.touchscreens)) if (other !== model) await releaseFrom(state, other, deck);
    await save(state);
    const screen = screenOn(screens, output);
    if (!screen) {
      log(`mutter has no screen on ${output} (${mutterConnector(output)}): nothing written for ${model}`);
      return { mapped: false, says: `mutter has no screen on ${output}` };
    }
    if (nameless(screen)) {
      log(`the screen on ${output} says nothing of itself, so GNOME cannot be told it is ${model}'s`);
      return { mapped: false, says: 'that screen says nothing of itself, so GNOME cannot be told which it is' };
    }
    const value = gvariantStrings(valueFor(screen, screens));
    const key = settingKey(model);
    const entry = state.touchscreens[model];
    const now = await readKey(key);
    const was = structuredClone(entry);
    const unit = touch.serial ?? touch.path;
    /** Whether that was said of this very touchscreen. */
    const ofThis = (owner: string) => unit !== undefined && entry?.tapped?.[owner] === unit;
    if (entry) for (const [other, its] of Object.entries(entry.decks)) if (isScreen(other) && its !== value && (!twin || ofThis(other))) forget(entry, other);
    const keep = (its: Entry) => {
      forget(its, deck);
      its.decks[deck] = value;
      (its.pairedAt ??= {})[deck] = savedAt;
      if (unit !== undefined) (its.tapped ??= {})[deck] = unit;
    };
    /** What the one that is written wants: none, if that was only just forgotten. */
    const wanted = entry?.decks[entry.writer];
    const another = entry?.writer !== deck;
    // It stays while it says the same, or while there is another touchscreen of the model that can be on its screen: one with this
    // one's key too, as two panels alike have. A deck of its own tapped again is that deck's to change.
    if (entry && (another || isScreen(deck)) && wanted !== undefined && now === entry.wrote && (value === wanted || (twin && !ofThis(entry.writer) && namedBy(now, screens)))) {
      // Of two screens with one key, what is kept is what was said of the first.
      if (another || value === wanted) keep(entry);
      await save(state);
      if (value === wanted) return { mapped: true, says: `already ${entry.wrote}` };
      const first = another ? who(entry.writer) : `${who(entry.writer)} at ${namedBy(now, screens)?.connector}`;
      log(`GNOME keeps one mapping per touchscreen model: every ${model} touchscreen goes to the screen of ${first}, that of ${who(deck)} on ${output} too (a deck that is on and fills its touchscreen reads it itself)`);
      return { mapped: false, says: `GNOME sends every ${model} touchscreen to one screen, that of ${first}` };
    }
    // This deck again (Tap again), or the first of its model, or in another's place.
    const fresh: Entry = entry ?? { before: now, wrote: value, writer: deck, decks: {} };
    // Someone has changed it since: theirs is what there was before this.
    if (now !== fresh.wrote) fresh.before = now;
    keep(fresh);
    fresh.writer = deck;
    fresh.wrote = value;
    state.touchscreens[model] = fresh;
    // Kept before it is written, so a write that lands is never forgotten.
    await save(state);
    try {
      await dconf(['write', key, value]);
    } catch (err) {
      // As it was: nothing was written.
      if (was) state.touchscreens[model] = was;
      else delete state.touchscreens[model];
      await save(state);
      throw err;
    }
    fresh.wrote = (await readKey(key)) ?? value;
    await save(state);
    log(`${key} = ${fresh.wrote}, for ${who(deck)} on ${output} (before: ${fresh.before ?? 'unset'})`);
    return { mapped: true, says: fresh.wrote };
  });
}

/** `deck` is no longer paired with any touchscreen (`virtual.unmapTouch`). */
export function releasePairing(deck: string): Promise<void> {
  return oneAtATime(async () => {
    if ((await mutterScreens()) === null) return;
    const state = load();
    for (const model of Object.keys(state.touchscreens)) await releaseFrom(state, model, deck);
    await save(state);
  });
}

/**
 * A pairing no longer in the configuration — removed by the editor, an
 * import, a restore or a hand edit, while the daemon ran or before it started
 * — is let go as if removed then; one replaced by a touchscreen of another
 * model too. `paired` is what the configuration read has (pairedTouchscreens); `readAt`, when the file read was written (its mtime,
 * taken before reading). **A pairing mapped after that is kept**: the file
 * predates it, as a reload of an older file finishing late would. Called at
 * start and after every reload that succeeds.
 */
export function settle(paired: ReadonlyMap<string, string>, readAt: number): Promise<void> {
  // Known at once, not when its turn comes: a pairing queued behind this, saved before it, is checked against it.
  if (!latest || readAt >= latest.readAt) latest = { paired, readAt };
  return oneAtATime(async () => {
    let state: State;
    try {
      state = load();
    } catch (err) {
      log((err as Error).message);
      return;
    }
    // Nothing written, nothing to settle: no bus asked at all.
    const gone = (model: string, entry: Entry, deck: string) => !holds(paired, deck, model) && (entry.pairedAt?.[deck] ?? 0) < readAt;
    const stale = Object.entries(state.touchscreens).some(([model, entry]) => Object.keys(entry.decks).some((deck) => gone(model, entry, deck)));
    if (!stale) return;
    let reason = '';
    if ((await mutterScreens((r) => (reason = r))) === null) {
      log(`a mapping whose pairing has gone is left until GNOME is running: ${reason}`);
      return;
    }
    for (const [model, entry] of Object.entries(state.touchscreens)) {
      for (const deck of Object.keys(entry.decks)) if (gone(model, entry, deck)) await releaseFrom(state, model, deck);
    }
    await save(state);
  }).catch((err) => log(`cannot put a mapping back: ${(err as Error).message}`));
}

/**
 * Uninstalling: every mapping Deckhand wrote put back, and the record removed.
 * Returns what it says. Away from GNOME it changes nothing, and says what to run
 * there instead, since the record goes with the state directory.
 */
export function restoreAll(): Promise<string[]> {
  return oneAtATime(async () => {
    const state = load();
    const said: string[] = [];
    if (Object.keys(state.touchscreens).length > 0 && (await mutterScreens()) === null) {
      for (const [model, entry] of Object.entries(state.touchscreens)) {
        const key = settingKey(model);
        said.push(`not on GNOME, so left as it is: ${key}; on GNOME, ${entry.before === null ? `dconf reset ${key}` : `dconf write ${key} "${entry.before}"`}`);
      }
      return said;
    }
    for (const [model, entry] of Object.entries(state.touchscreens)) {
      const key = settingKey(model);
      if ((await readKey(key)) !== entry.wrote) said.push(`${key}: changed since Deckhand wrote it, left as it is`);
      else {
        await putBack(key, entry.before);
        said.push(`${key}: put back as it was, ${entry.before ?? 'unset'}`);
      }
      delete state.touchscreens[model];
      await save(state);
    }
    return said;
  });
}

/** Settled once every change so far is done: for the tests. */
export function settled(): Promise<void> {
  return queue.then(() => undefined);
}

// `node dist/services/gnome-touch-map.js restore`: the uninstaller's, with the daemon stopped.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === 'restore') {
  restoreAll().then(
    (said) => {
      for (const line of said) console.log(line);
    },
    (err) => {
      console.error((err as Error).message);
      process.exitCode = 1;
    },
  );
}
