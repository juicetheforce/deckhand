import { createHash, randomBytes } from 'node:crypto';
import { promises as fs, appendFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import readline from 'node:readline';
import path from 'node:path';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, shell, type IpcMainInvokeEvent } from 'electron';
// The daemon's own modules, imported rather than copied. Only modules with no dependencies beyond Node built-ins
// may be imported for their values; anything else is `import type` only.
import { BACKUP_DIR, STATE_DIR } from '../../../src/backups.js';
import { CONFIG_PATH, DEFAULTS, expandPath, loadConfig } from '../../../src/config.js';
import { socketPath } from '../../../src/control/server.js';
import { parseCombo } from '../../../src/keymap.js';
import type { DiscordList, ObsList, PairReply, TwitchList, VtsList } from '../../../src/control/protocol.js';
import type { ActionDef, ButtonDef } from '../../../src/types.js';
import type { Appearance, DaemonResult, DeleteProfileResult, EditorSnapshot, IconFolderResult, IconSearchResult, ObsForm, ObsSaveResult, SleepSettings, SettingsSection, StoreView, WindowState } from '../shared/bridge.js';
import { MAX_SHOWN_DECKS, type NewDeckAt, type VirtualDeckRow, VirtualDecksView } from '../shared/bridge.js';
import { MAX_DECK_POSITIONS, readPositions, validPosition, validSerial, withPosition, type DeckPosition } from '../shared/deck-positions.js';
import { cleanGridChoice, readGridChoices, withGridChoice } from '../shared/grid-choice.js';
import { cleanGuides } from '../shared/layout-arrange.js';
import { IMPORT_LIMITS, MAX_KEPT_CONFIGS, type ExportResult, type ImportChoice, type ImportResult, type KeptConfigList } from '../shared/backup.js';
import { deleteProfileKeepingACopy, removeDeckKeepingACopy, type DeleteDeps } from './profile-delete.js';
import { deleteKeptConfig, keepConfigCopy, keptConfigPath, listKeptConfigs } from './kept-configs.js';
import type { AppearancePatch, ApplyResult, ButtonLocation, Edit, IconChoice, SleepSettingsPatch } from '../shared/edits.js';
import { deckSans, systemFonts } from './fonts.js';
import { BUILTIN_FOLDER, BUILTIN_PREFIX, iconUrl, isPairIconField, type PairIconField } from '../shared/icons.js';
import { LAYERS, type LayerName } from '../../../src/value-controls.js';
import { cleanSettingsPatch, deckOptions, DEFAULT_SETTINGS, readSettings, type AppSettings, type DeckOption } from '../shared/settings.js';
import { ConfigStore } from './config-store.js';
import { DaemonClient, DaemonError, mapScreenTouch, mapTouchscreen, pairScreen, placeDecks, placeNewDeck, turnOffVirtualDecks, unmapTouchscreen, type NewDeckAsk } from './daemon-client.js';
import type { ScreenSize } from '../../../src/panel-presets.js';
import type { Config, DeckDef, LayoutDef } from '../../../src/types.js';
import { deckBox, frameOf } from '../../../src/deck-place.js';
import { buildExport, suggestedExportName, writeExport } from './export-bundle.js';
import { planImport, readImport, writePlannedIcons, type ImportPlan } from './import-bundle.js';
import { existingFolders, FolderWatcher, listBuiltinFolder, listFolder, searchBuiltins, searchFolder, startFolder, type BrowseKind } from './icon-browser.js';
import { IconFiles } from './icon-files.js';
import { IconFileError, MAX_ICON_BYTES, readIconFile } from '../../../src/icon-file.js';
import type { ImageRefusal } from '../../../src/image-limits.js';
import { iconFilePath } from './builtin-icons.js';
import { builtinTexture } from '../../../src/textures.js';
import { oneAtATime } from './one-at-a-time.js';
import { editorVersion, openInBrowser, openReleases } from './about.js';
import { LATEST_RELEASE_URL, UpdateChecker } from './updates.js';
import type { InstalledOver } from '../shared/updates.js';
import { Launcher } from './launcher.js';
import { createTray, deadTray, type LauncherTray } from './tray.js';
import { Bookmarks, Preferences } from './preferences.js';
import { handleIconScheme, registerIconScheme } from './icon-protocol.js';
import { findSystemShortcut } from './system-shortcuts.js';
import { defaultPanelOf, mmPerUnit } from '../../../src/panel-presets.js';
import { AccessError, entriesOf, grantForPairing, setAccess, type PairingAccess } from './touch-access.js';

// Electron's state (cache, local storage, lock files) goes in the state
// directory, never the default ~/.config/<app name>: that would sit next to
// config.json, in a directory that may be synced. Uninstall already removes
// the state directory. Must be set before the app is ready.
app.setPath('userData', path.join(STATE_DIR, 'editor'));

registerIconScheme(); // before the app is ready

/**
 * Check modes, set only by scripts/check-*.mjs and scripts/screenshot.mjs:
 * the renderer runs the named check and reports with reportCheck(); main
 * prints one line and quits. `tray` is driven from main instead
 * (startTrayCheck).
 */
const CHECK = process.env.DECKHAND_EDITOR_CHECK ?? null;
// Offscreen frames came back 0×0 with GPU rendering.
if (CHECK === 'screenshot') app.disableHardwareAcceleration();

/**
 * One editor at a time: launching it again while it is open or
 * in the tray brings that one forward ('second-instance', below) rather than
 * starting another. The lock is per userData directory, so the checks — each
 * with its own scratch state directory — never meet the user's editor. The
 * other check modes run without it.
 */
const USES_LAUNCHER = CHECK === null || CHECK === 'tray';
const IS_PRIMARY = !USES_LAUNCHER || app.requestSingleInstanceLock();
if (!IS_PRIMARY) app.quit();

// No application menu: Electron's default one binds Ctrl+W, Ctrl+R, Ctrl+Q
// and more, which would fire while the hotkey inspector is listening. With
// it removed those combos reach the page and can be captured.
Menu.setApplicationMenu(null);

/**
 * Which install of the editor this process started from.
 * `scripts/install.sh update` swaps the app directory while an editor can sit
 * in the tray, so a window made later would load the new page against this old
 * main process — and the old main process would go on talking to the new
 * daemon. So the editor restarts whenever **the installed version** has
 * changed: the app directory's `VERSION` (about.ts's editorVersion), which
 * every install writes — a release's tag, `git describe` for a developer
 * install. Never a comparison of particular files: an install that changed
 * only the main process left the page as it was, and an editor that compared
 * the page kept its old main process through it. Read once now, and again
 * before a new editor window, which the launcher makes only when none is open;
 * if it differs, the editor restarts from what is on disk. **Never by itself
 * while its window is open**, Settings included (openSettings): a restart would
 * take whatever the window's page holds unsaved with it. There the toolbar
 * offers Relaunch instead (lookForInstall), and only its click restarts. One commit installed twice
 * is the same build, and restarts nothing —
 * except from a tree no commit describes: `install.sh update --dirty` names
 * every uncommitted state of a commit alike (`git describe --dirty`, which
 * does not count untracked files at all), and an install from outside git is
 * `unknown` each time, so two such installs look the same here.
 *
 * An editor run from a checkout has no `VERSION`, so there the build is the
 * stamp: the page, the preload and the main bundle — everything the editor
 * loads, since the page names its scripts and styles by their content hash —
 * so any rebuild restarts it.
 *
 * Checks may stand in for both: DECKHAND_CHECK_VERSION_FILE for `VERSION`
 * (About and the update check read it too), and DECKHAND_CHECK_BUILD_DIR for
 * dist/, holding the built files under their own names.
 */
const VERSION_FILE = CHECK === null ? undefined : process.env.DECKHAND_CHECK_VERSION_FILE;
/** dist/, and the files in it the editor loads: this main bundle, the preload and the page. The same names load them and stamp the build. */
const DIST = path.join(import.meta.dirname, '..');
const PRELOAD = 'preload/preload.cjs';
const PAGE = 'renderer/index.html';
const BUILT = [path.relative(DIST, import.meta.filename), PRELOAD, PAGE];
const BUILD_DIR = (CHECK !== null && process.env.DECKHAND_CHECK_BUILD_DIR) || DIST;

/** The build's files, hashed together; null if any cannot be read (mid-rebuild, say). */
function buildStamp(): string | null {
  try {
    const hash = createHash('sha256');
    for (const file of BUILT) hash.update(readFileSync(path.join(BUILD_DIR, file))).update('\0');
    return hash.digest('hex');
  } catch {
    return null;
  }
}

/** The version this process started from: what About and the update check say. Null in a checkout. */
const startedFrom = editorVersion(VERSION_FILE);
/** With no version (a checkout), the build it started from. */
const startedBuild = startedFrom === null ? buildStamp() : null;

/**
 * Whether the installed editor has changed since this process started.
 * Unreadable (mid-install, the app directory moved aside) is not "changed":
 * restarting then would start nothing. A version that can be read counts at
 * once, before the installer has seen the daemon stay up (its 8 s settle): an
 * editor restarted in that time by an install the installer then rolls back
 * runs the new install's code until Relaunch, shown again as the old daemon
 * comes back, or its next new window restarts it into the old — or, restarted
 * as the new directory was being deleted, is not running, and is opened again.
 * Edits are written first either way; what cannot be, Relaunch waits for, and
 * closing the window drops.
 */
function installChanged(): boolean {
  if (startedFrom !== null) {
    const now = editorVersion(VERSION_FILE);
    return now !== null && now !== startedFrom;
  }
  if (startedBuild === null) return false;
  const now = buildStamp();
  return now !== null && now !== startedBuild;
}

/**
 * Quit and start again from what is on disk: the launcher's, before a new editor
 * window, so with none open — the store has been released with the last one,
 * and there is nothing left to write — or for Relaunch, its edits written first
 * (saveForRelaunch). Opened from the desktop while in the
 * tray, the restart is started by a second
 * launch, which then races the relaunched editor for the single-instance lock:
 * whichever takes it is the editor, and the other exits. Seen once, on GNOME:
 * the launch took it, and the relaunched copy was gone a second later; the
 * other order, the relaunched copy taking it, has not been seen. A tray click
 * has no second launch.
 */
function restartForNewInstall(): void {
  const now = startedFrom === null ? 'a new build' : (editorVersion(VERSION_FILE) ?? 'unknown');
  console.log(`[editor] the installed editor changed since it started (${startedFrom ?? 'a checkout build'} → ${now}); restarting`);
  app.relaunch();
  app.quit();
}

/** What the Relaunch prompt shows, as last looked: another version installed over this editor, or null. */
let installedOver: InstalledOver = null;

/**
 * Look whether another version has been installed over this editor, and tell
 * both windows when the answer changed: the toolbar's Relaunch, in the Update
 * pill's place. Asked when the editor's window gains focus, as the person comes
 * back from the terminal, and when the daemon comes back, which every install
 * causes — an update can finish with this window in front, and then no focus
 * follows. A rolled-back install starts the daemon again too, and the same look
 * takes the prompt away. Never on a timer.
 */
function lookForInstall(): void {
  const next = installChanged() ? { version: editorVersion(VERSION_FILE) } : null;
  if (JSON.stringify(next) === JSON.stringify(installedOver)) return;
  installedOver = next;
  for (const w of [window, settingsWindow]) if (w && !w.isDestroyed()) w.webContents.send('installedOver', installedOver);
}

/**
 * Relaunch's save: write what is unsaved, then say whether a quit would lose
 * nothing. Written first, because a save can fail, or meet another program's
 * write, only as it is tried. A conflict, a reformat not yet allowed and a
 * failed save all leave the edits unsaved.
 */
async function saveForRelaunch(): Promise<boolean> {
  await store?.flush().catch(() => undefined);
  return !store?.state().dirty;
}

let window: BrowserWindow | null = null;
/** The settings window: a child of `window`, one at a time, closed with it. */
let settingsWindow: BrowserWindow | null = null;
/** Screenshot check only: the most recent offscreen frame. */
let lastFrame: Electron.NativeImage | null = null;
let store: ConfigStore | null = null;
let storeError: string | null = null;

/** The OBS status last sent to the settings window, so it is told only of a change. */
let sentObs = '';
let sentVts = '';
let sentTwitch = '';
let sentDiscord = '';

/** Whether the daemon was connected at its last change, to see it come back. */
let daemonWasConnected = false;

const daemon = new DaemonClient({
  socketPath: socketPath(),
  onChange: (view) => {
    if (view.connected && !daemonWasConnected) lookForInstall();
    daemonWasConnected = view.connected;
    window?.webContents.send('daemon', view);
    const obs = JSON.stringify(view.obs ?? null);
    const vts = JSON.stringify(view.vts ?? null);
    const settings = settingsWindow && !settingsWindow.isDestroyed() ? settingsWindow : null;
    if (obs !== sentObs) {
      sentObs = obs;
      settings?.webContents.send('obsStatus', view.obs ?? null);
    }
    if (vts !== sentVts) {
      sentVts = vts;
      settings?.webContents.send('vtsStatus', view.vts ?? null);
    }
    const twitch = JSON.stringify(view.twitch ?? null);
    if (twitch !== sentTwitch) {
      sentTwitch = twitch;
      settings?.webContents.send('twitchStatus', view.twitch ?? null);
    }
    const discord = JSON.stringify(view.discord ?? null);
    if (discord !== sentDiscord) {
      sentDiscord = discord;
      settings?.webContents.send('discordStatus', view.discord ?? null);
    }
    sendVirtualDecks();
  },
});

/**
 * Settings › Decks' virtual decks: each from config.json's `decks` (those
 * with `virtual`) and what the daemon says of it. Sizes are not listed:
 * every page has its own layout, changed on the page (2026-11-17).
 */
function virtualDecksView(): VirtualDecksView {
  const config = store?.state().config ?? null;
  const view = daemon.view();
  const active = view.status?.activeProfile ?? null;
  const decks = Object.entries(config?.decks ?? {}).flatMap(([key, deck]) => {
    if (!deck.virtual || !config) return [];
    const status = view.status?.decks.find((d) => d.serial === key);
    const geometry = view.decks?.find((d) => d.serial === key);
    return [{
      key,
      label: deck.name ?? geometry?.productName ?? key,
      // Where it is shown now, which Tap again pairs on: its config's output is
      // where it was set up, another connector after a restore from another
      // computer, say. Where it was, while it is not shown.
      output: status?.output ?? deck.virtual.output,
      connected: status?.connected === true,
      off: status?.off === true,
      inUse: status?.inUse === true,
      touch: status?.touch ?? null,
      paired: deck.virtual.touch !== undefined,
      ...rowPlace(deck.virtual, status?.screenName),
      ...pagesAndKeys(config, key),
    }];
  });
  const activeLayouts = active ? (config?.profiles[active.id]?.layouts ?? {}) : {};
  // A layout with a panel anywhere — the layout's, before pages had their own, or a page's — for a screen no longer a virtual deck.
  const kept = (layout: LayoutDef) => layout.panel !== undefined || Object.values(layout.pages).some((page) => page.panel !== undefined);
  const keptLayouts = Object.entries(activeLayouts).flatMap(([key, layout]) => (kept(layout) && !config?.decks?.[key]?.virtual ? [key] : []));
  return { decks, textures: config?.textures ?? [], templates: config?.templates ?? [], keptLayouts, activeProfile: active ? { id: active.id, name: active.name ?? active.id } : null, touchVersion: view.status?.touchVersion ?? 0 };
}

/** How many pages a deck has, and keys with something on them, in every profile. */
function pagesAndKeys(config: Config, key: string): Pick<VirtualDeckRow, 'pages' | 'keys'> {
  const pages = Object.values(config.profiles).flatMap((profile) => Object.values(profile.layouts[key]?.pages ?? {}));
  return { pages: pages.length, keys: pages.flatMap((page) => Object.values(page.buttons)).filter((button) => Object.keys(button).length > 0).length };
}

/** Where a deck is, for its row: a placed one's screen and its outside, shadow left out; a touchscreen's own size. */
function rowPlace(virtual: NonNullable<DeckDef['virtual']>, screenName: string | undefined): Pick<VirtualDeckRow, 'placed' | 'screen' | 'size'> {
  const { place, panel } = virtual;
  if (!place) return { placed: false, screen: null, size: panel ? { width: panel.size.width, height: panel.size.height } : null };
  const box = deckBox(place, frameOf(virtual.frame));
  return { placed: true, screen: screenName ?? place.screenName ?? virtual.output, size: { width: box.width, height: box.height } };
}

let sentVirtual = '';
/** Tell the settings window, when it is open and something it lists changed. */
function sendVirtualDecks(): void {
  if (!settingsWindow || settingsWindow.isDestroyed()) return;
  const view = virtualDecksView();
  const text = JSON.stringify(view);
  if (text === sentVirtual) return;
  sentVirtual = text;
  settingsWindow.webContents.send('virtualDecks', view);
}

/**
 * On GNOME, a touchscreen's mapping follows its pairing, as its access does
 * (services/gnome-touch-map.ts in the daemon): written once a pairing is
 * saved, put back once one is removed — only once config.json has the edit.
 * The daemon also puts back a pairing gone from the file on every reload, so
 * an import, a restore or a hand edit is followed too. The daemon writes nothing away from
 * GNOME. Never waited for and never a reason to refuse the edit: the pairing
 * stands either way, and the daemon's journal says what was done.
 */
function followTouchMapping(kind: string, edit: { key?: unknown; output?: unknown; touch?: unknown }, savedAt: number): void {
  const path = socketPath();
  if (typeof edit.key !== 'string' || path === null) return;
  const deck = edit.key;
  const touch = edit.touch as Partial<PairReply['touch']> | undefined;
  let work: Promise<unknown> | null = null;
  if ((kind === 'addVirtualDeck' || kind === 'repairVirtualDeck') && typeof edit.output === 'string' && typeof touch?.vendor === 'string' && typeof touch.product === 'string') {
    work = mapTouchscreen(path, deck, edit.output, { ...touch, vendor: touch.vendor, product: touch.product }, savedAt);
  } else if (kind === 'removeVirtualDeck') {
    work = unmapTouchscreen(path, deck);
  }
  work?.catch((err: Error) => console.error(`[touch-map] ${deck}: ${err.message}`));
}

/** The one pairing in progress, from Settings › Decks: aborting it closes its connection, which ends it in the daemon too. */
let pairing: AbortController | null = null;
/**
 * The touchscreens' temporary access for that pairing (touch-access.ts): held
 * from the password until the deck is added (the rule written for the
 * touchscreen tapped) or the pairing is given up (nothing written).
 */
let access: PairingAccess | null = null;
/** The decks being placed, from Settings › Decks' Reposition…, or a new one, from Add a virtual deck…. */
let placing: AbortController | null = null;
/** What deleting with a copy kept first needs (profile-delete.ts). */
const deleteDeps = (): DeleteDeps => ({ store, storeError, backupDir: BACKUP_DIR, configPath: CONFIG_PATH, keptPath: (file) => keptConfigPath(BACKUP_DIR, file), tildePath });
/** The only edits Settings › Decks may make by themselves. */
const VIRTUAL_DECK_EDITS = new Set(['addVirtualDeck', 'repairVirtualDeck', 'removeVirtualDeck']);

/**
 * The settings window's OBS form, from the page: only the fields it may set,
 * of the right types. A password is a string, "" or null (remove it); the
 * port a whole number in range; anything else is left out.
 */
function cleanObsForm(values: unknown): ObsForm {
  const v = (typeof values === 'object' && values !== null ? values : {}) as Record<string, unknown>;
  const form: ObsForm = {};
  if (typeof v.host === 'string' && v.host.trim() !== '') form.host = v.host.trim();
  if (typeof v.port === 'number' && Number.isInteger(v.port) && v.port >= 1 && v.port <= 65535) form.port = v.port;
  if (typeof v.password === 'string' || v.password === null) form.password = v.password;
  return form;
}

function storeView(): StoreView {
  return store ? { open: true, state: store.state() } : { open: false, error: storeError ?? 'config.json is not open' };
}

async function openStore(): Promise<StoreView> {
  store?.close();
  store = null;
  try {
    store = await ConfigStore.open({
      configPath: CONFIG_PATH,
      onChange: () => {
        window?.webContents.send('store', storeView());
        sendVirtualDecks();
      },
    });
    storeError = null;
  } catch (err) {
    storeError = err instanceof Error ? err.message : String(err);
  }
  return storeView();
}

/**
 * The editor's actions on the decks — a page shown, a profile made active, a
 * Test Run — run one at a time, each whole (its save, its request, its wait
 * for the deck's state), so the editor never collides with itself on the
 * daemon's one-socket-action rule (one-at-a-time.ts).
 */
const deckAction = oneAtATime();

async function daemonCall(call: () => Promise<void>): Promise<DaemonResult> {
  try {
    await call();
    return { ok: true };
  } catch (err) {
    if (err instanceof DaemonError) return { ok: false, code: err.code, error: err.message };
    return { ok: false, code: 'internal', error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Show a page on a deck. The page may exist only
 * in edits not yet saved — a page just added — so save first, and if that
 * wrote the file, wait for the daemon to report the reload.
 *
 * Success is read from the deck's state, not from the reply: a page action
 * for a page the deck does not have yet logs and returns without an error
 * (`DeckSession.goToPage`), so action.run answers ok while nothing moved.
 * No retry is needed after a save: the daemon reports a reload only once the
 * decks have it (src/index.ts reload()), and the editor is installed from
 * the same commit as the daemon.
 */
async function showPage(serial: string, page: string): Promise<DaemonResult> {
  const before = daemon.lastReloadAt();
  const wrote = (await store?.flush()) ?? false;
  if (wrote) {
    const reload = await daemon.waitForReloadAfter(before, 5000);
    if (reload === null) return { ok: false, code: 'timeout', error: 'the daemon did not pick up the saved config within 5 s' };
    if (!reload.ok) return { ok: false, code: 'config_refused', error: `the daemon refused the saved config: ${reload.error}` };
  }
  const shows = () => daemon.view().status?.decks.some((d) => d.serial === serial && d.page === page) ?? false;
  const result = await daemonCall(() => daemon.showPage(serial, page));
  if (!result.ok) return result;
  const started = Date.now();
  while (!shows() && Date.now() - started < 500) await new Promise((resolve) => setTimeout(resolve, 20));
  return shows() ? result : { ok: false, code: 'not_shown', error: `the deck did not switch to page "${page}"` };
}

/**
 * Make a profile active. Mirrors showPage, and for
 * the same reason: the profile may exist only in edits not yet saved — one
 * just created — so save first, and wait for the daemon to report the reload,
 * which it does only after profiles.applyReload() (src/index.ts reload()).
 */
async function switchProfile(to: string): Promise<DaemonResult> {
  const before = daemon.lastReloadAt();
  const wrote = (await store?.flush()) ?? false;
  if (wrote) {
    const reload = await daemon.waitForReloadAfter(before, 5000);
    if (reload === null) return { ok: false, code: 'timeout', error: 'the daemon did not pick up the saved config within 5 s' };
    if (!reload.ok) return { ok: false, code: 'config_refused', error: `the daemon refused the saved config: ${reload.error}` };
  }
  return daemonCall(() => daemon.switchProfile(to).then(() => undefined));
}

/**
 * Multi action's Test Run. The renderer
 * counts down while the user clicks into the window the keys should reach;
 * this refuses if the editor still has focus when the count ends, so a test
 * never types into the editor. Electron knows its own focus — nothing
 * compositor-specific.
 */
async function testRun(serial: string, action: ActionDef): Promise<DaemonResult> {
  if (window?.isFocused()) {
    return { ok: false, code: 'focused', error: 'the editor still had focus, so nothing was sent' };
  }
  return daemonCall(() => daemon.runAction(serial, action));
}

// --- Icon picker ------------------------------------------------------------

// The editor's own preferences, in Electron's userData — never
// beside config.json, which belongs to the daemon.
const preferences = new Preferences(path.join(app.getPath('userData'), 'preferences.json'));
const bookmarks = new Bookmarks(preferences);
const folderWatcher = new FolderWatcher((folder) => window?.webContents.send('iconFolderChanged', folder));
const iconFiles = new IconFiles((stamps) => window?.webContents.send('iconStamps', stamps));
/** Bumped by every search; a walk still running for an older number stops. */
let searchGeneration = 0;

/**
 * The file half of the image limits (src/image-limits.ts) for an image the
 * person chose — a page's background: read under the rule every icon is
 * (src/icon-file.ts: a regular file, at most 10 MB, never in the state
 * directory) and as an image in one of the five formats. Its pixel size is
 * checked by the renderer, which loads it anyway. Null: it passes.
 */
async function checkImage(configPath: string): Promise<ImageRefusal | null> {
  // A built-in texture is an image like any other; a built-in icon, or a texture this version does not have, is none.
  if (configPath.startsWith('builtin:') && !builtinTexture(configPath)) return { kind: 'missing' };
  const filePath = iconFilePath(configPath) ?? expandPath(configPath);
  try {
    await readIconFile(filePath, { image: true });
    return null;
  } catch (err) {
    if (!(err instanceof IconFileError)) return { kind: 'unreadable' };
    if (err.reason === 'not found') return { kind: 'missing' };
    if (err.reason === 'not an image') return { kind: 'not-an-image' };
    if (err.reason === 'too large') return { kind: 'too-big', bytes: (await fs.stat(filePath).catch(() => null))?.size ?? MAX_ICON_BYTES + 1 };
    return { kind: 'unreadable' };
  }
}

async function listIconFolder(folder: string, kind: BrowseKind): Promise<IconFolderResult> {
  // The pinned Built-in section: listed from the checkout, nothing to watch. Icons only.
  if (folder === BUILTIN_FOLDER && kind === 'icon') {
    folderWatcher.close();
    return { ok: true, listing: await listBuiltinFolder() };
  }
  try {
    const listing = await listFolder(folder, os.homedir(), kind);
    folderWatcher.watch(folder);
    return { ok: true, listing };
  } catch (err) {
    folderWatcher.close();
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function searchIcons(folder: string, query: string, kind: BrowseKind): Promise<IconSearchResult> {
  const mine = ++searchGeneration;
  if (folder === BUILTIN_FOLDER && kind === 'icon') return { ok: true, matches: await searchBuiltins(query), truncated: false };
  try {
    const outcome = await searchFolder(folder, query, os.homedir(), () => mine === searchGeneration, {}, kind);
    if (outcome.cancelled || mine !== searchGeneration) return { ok: false, superseded: true };
    return { ok: true, matches: outcome.matches, truncated: outcome.truncated };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Choosing (or removing) an icon. The preview on the key is cleared only
 * after the daemon has reloaded the saved file, so the key goes straight from
 * the preview to the saved icon — and presses work again, since a previewed
 * key is inert. The daemon announces a reload only after every deck has the
 * new layout (src/index.ts reload()).
 */
async function commitIcon(
  at: ButtonLocation,
  icon: IconChoice,
  preview: { serial: string; key: string } | null,
  slot: PairIconField | `layer:${LayerName}` | null,
): Promise<ApplyResult> {
  if (!store) return { ok: false, error: storeError ?? 'config.json is not open' };
  const layer = typeof slot === 'string' && slot.startsWith('layer:') ? (slot.slice(6) as LayerName) : null;
  const result = store.apply(layer !== null ? { kind: 'setLayer', at, layer, icon } : slot === null ? { kind: 'setIcon', at, icon } : { kind: 'setActionIcon', at, field: slot as PairIconField, icon });
  if (!result.ok) return result;
  const before = daemon.lastReloadAt();
  const wrote = await store.flush();
  if (wrote && daemon.view().connected) await daemon.waitForReloadAfter(before, 5000);
  if (preview) await daemonCall(() => daemon.previewClear(preview.serial, preview.key));
  return result;
}

function isIconChoice(value: unknown): value is IconChoice {
  const v = value as IconChoice;
  if (typeof v !== 'object' || v === null) return false;
  if (v.kind === 'none' || v.kind === 'default') return true;
  return v.kind === 'file' && typeof v.path === 'string' && v.path !== '';
}

function isLocation(value: unknown): value is ButtonLocation {
  const v = value as ButtonLocation;
  return typeof v === 'object' && v !== null && typeof v.profile === 'string' && typeof v.serial === 'string' && typeof v.page === 'string' && typeof v.key === 'string' && v.key !== '';
}

/** Only this window's own page may call in. */
function fromOurWindow(event: IpcMainInvokeEvent): boolean {
  return window !== null && event.sender === window.webContents;
}

/**
 * The settings window loads the same preload, so it could call anything the
 * editor can; every editor call answers only the editor's window
 * (fromOurWindow), and the settings window gets the few below that it needs.
 */
function fromSettingsWindow(event: IpcMainInvokeEvent): boolean {
  return settingsWindow !== null && event.sender === settingsWindow.webContents;
}

/** The window a title bar call came from: the editor's or the settings window, nothing else. */
function callingWindow(event: IpcMainInvokeEvent): BrowserWindow | null {
  if (fromOurWindow(event)) return window;
  if (fromSettingsWindow(event)) return settingsWindow;
  return null;
}

function windowState(w: BrowserWindow): WindowState {
  // A screenshot window is hidden and so never focused: it is drawn focused
  // unless the screenshot asks for the other look (screenshot.mjs --unfocused).
  const screenshotFocus = CHECK === 'screenshot' && !process.env.DECKHAND_EDITOR_UNFOCUSED;
  return { maximised: w.isMaximized(), focused: w.isFocused() || screenshotFocus };
}

/**
 * Keep a frameless window's title bar in step with it. The page
 * cannot see whether its window is maximised, so it is told, to draw restore
 * rather than maximise; and it is told about focus because nothing outside the
 * application dims an inactive window — KDE's own applications do it
 * themselves, through Qt's inactive palette, and a window drawing its own bar
 * takes that on. The page also reads the state once when
 * it mounts (windowState), because a reload is none of these events.
 */
function reportWindowState(w: BrowserWindow): void {
  const send = () => {
    if (!w.isDestroyed()) w.webContents.send('windowState', windowState(w));
  };
  w.on('maximize', send);
  w.on('unmaximize', send);
  w.on('focus', send);
  w.on('blur', send);
}

async function appSettings(): Promise<AppSettings> {
  return readSettings(await preferences.read());
}

/**
 * The update check (updates.ts), for the Update pill and Settings › About: once each time the window
 * opens (createWindow), never on a timer. A check asks only a server it names
 * itself, and nothing otherwise — never GitHub.
 */
const updates = new UpdateChecker({
  url: CHECK === null ? LATEST_RELEASE_URL : (process.env.DECKHAND_CHECK_UPDATE_URL ?? null),
  // What this process runs, not what is on disk since: an editor left open across an install says it is still the old one.
  version: () => startedFrom,
  enabled: async () => (await preferences.read()).checkForUpdates !== false,
  dismissed: async () => {
    const version = (await preferences.read()).dismissedUpdate;
    return typeof version === 'string' ? version : null;
  },
  onChange: (state) => {
    for (const w of [window, settingsWindow]) if (w && !w.isDestroyed()) w.webContents.send('updateState', state);
  },
});

/** Tell both windows the settings changed, so each applies them at once. */
async function broadcastSettings(): Promise<void> {
  const settings = await appSettings();
  for (const w of [window, settingsWindow]) if (w && !w.isDestroyed()) w.webContents.send('appSettings', settings);
}

function openSettings(section?: SettingsSection): void {
  if (!window) return;
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    // A check's windows are never shown (created with show: false): show()
    // here would map one on the desktop and hand it the keyboard mid-check.
    if (CHECK === null) {
      settingsWindow.show();
      settingsWindow.focus();
    }
    if (section) settingsWindow.webContents.send('settingsSection', section);
    return;
  }
  // Never a restart here, even after an install: the editor's window is open,
  // and a restart would take what its page holds unsaved with it — a pick
  // waiting for its second choice, a hotkey not yet saved, Edit layout's
  // Discard, the key clipboard. So Settings opens the new install's page
  // against this main process, the one mismatch accepted, and the editor
  // restarts when Relaunch is clicked, or the next time it is opened with no
  // window up (the launcher).
  settingsWindow = new BrowserWindow({
    // A child of the editor's window, but on Wayland that does not keep it
    // above: KWin puts it behind the editor like any other window (measured,
    // framed or not), and alwaysOnTop is unsupported on Wayland.
    // So clicking into the editor closes it instead (closeSettingsOnFocus).
    parent: window,
    // Frameless, so the content is the window: a 32 px title bar
    // (TitleBar.tsx), then the sidebar, the page and the footer (Claude
    // Design, section 14: 780 × 540). A long page — an import's review —
    // scrolls inside the page; the sidebar and footer stay.
    width: SETTINGS_WIDTH,
    height: SETTINGS_HEIGHT,
    resizable: false,
    minimizable: false,
    maximizable: false,
    // Its own bar, with a close button only (createWindow says why frameless).
    frame: false,
    title: 'Deckhand Settings',
    backgroundColor: '#0e1020',
    show: CHECK === null,
    webPreferences: {
      preload: path.join(DIST, PRELOAD),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // The window's own title, not the page's, which would otherwise replace it.
  settingsWindow.on('page-title-updated', (event) => event.preventDefault());
  // Only if it is still the one: closeSettingsOnFocus lets go of a window
  // before it has finished closing, and a new one may be open by then.
  const created = settingsWindow;
  settingsLeft = false;
  created.on('focus', () => (settingsLeft = false));
  created.on('blur', () => (settingsLeft = true));
  created.on('closed', () => {
    if (settingsWindow === created) settingsWindow = null;
    // A pairing it started would otherwise leave "Tap this screen" up, and
    // the touchscreens readable, until their deadlines.
    pairing?.abort();
    access?.cancel();
    access = null;
    sentVirtual = '';
  });
  reportWindowState(created);
  sentObs = JSON.stringify(daemon.view().obs ?? null);
  sentVts = JSON.stringify(daemon.view().vts ?? null);
  sentTwitch = JSON.stringify(daemon.view().twitch ?? null);
  sentDiscord = JSON.stringify(daemon.view().discord ?? null);
  void settingsWindow.loadFile(path.join(DIST, PAGE), { query: { view: 'settings', ...(section ? { section } : {}) } });
}

/**
 * Whether the settings window has lost focus since it last had it. Clicking
 * into the editor blurs the settings window and then focuses the editor, 1 ms
 * apart (measured); a focus on the editor without that blur first is
 * not a click away from Settings, and is ignored. Such focus events do arrive:
 * one closed a settings window moments after it opened, in the title bar check.
 */
let settingsLeft = false;

/**
 * Going back to the editor closes the settings window. It
 * cannot stay above the editor on Wayland (openSettings), and left to go
 * behind it, it looked closed anyway. Nothing is lost: every setting is saved
 * the moment it changes.
 *
 * The reference is dropped before the window has closed, so a click on the
 * gear — which focuses the editor first — opens a new one rather than
 * bringing forward the one that is closing.
 */
function closeSettingsOnFocus(): void {
  const closing = settingsWindow;
  if (!closing || closing.isDestroyed() || closing === window || !settingsLeft) return;
  settingsWindow = null;
  closing.close();
}

/** The settings window's size (openSettings). */
const SETTINGS_WIDTH = 780;
const SETTINGS_HEIGHT = 540;

/** The home directory as `~`, for showing a path. */
function tildePath(file: string): string {
  const home = os.homedir();
  return file === home || file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file;
}

/**
 * Export the configuration as it is on disk:
 * unsaved edits are saved first; any that cannot be (a conflict, a reformat
 * not yet allowed) are left out, and the result says so. The destination is
 * the system save dialog's — or, for checks only, DECKHAND_CHECK_EXPORT_PATH.
 */
async function exportConfig(includeIcons: boolean): Promise<ExportResult> {
  await store?.flush();
  const unsavedLeftOut = store?.state().dirty ?? false;
  let text: string;
  try {
    text = await fs.readFile(CONFIG_PATH, 'utf8');
  } catch (err) {
    return { ok: false, error: `cannot read config.json: ${(err as Error).message}` };
  }

  let destination: string;
  const checkPath = CHECK === null ? undefined : process.env.DECKHAND_CHECK_EXPORT_PATH;
  if (checkPath) {
    destination = checkPath;
  } else {
    const parent = settingsWindow ?? window;
    const options = {
      title: 'Export Deckhand configuration',
      defaultPath: path.join(os.homedir(), suggestedExportName(includeIcons)),
      filters: [{ name: 'Deckhand export', extensions: ['zip'] }],
    };
    const picked = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
    if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true };
    // A name typed without an extension gets one; any other extension is kept as typed.
    destination = path.extname(picked.filePath) === '' ? `${picked.filePath}.zip` : picked.filePath;
  }

  try {
    const { zip, manifest, iconFiles } = await buildExport(text, includeIcons);
    await writeExport(destination, zip);
    return { ok: true, path: tildePath(destination), includesIcons: includeIcons, iconFiles, bytes: zip.length, missing: manifest.missing, unsavedLeftOut };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * The import waiting for confirmation: chosen and planned, not
 * yet written. The plan stays here; the settings window sees only its review
 * and id, so a page can never hand main a list of places to write.
 */
let pendingImport: { id: string; plan: ImportPlan } | null = null;

/**
 * Choose a file and plan its import, writing nothing. The
 * file is the system open dialog's — or, for checks only,
 * DECKHAND_CHECK_IMPORT_PATH.
 */
async function chooseImport(): Promise<ImportChoice> {
  pendingImport = null;
  let source: string;
  const checkPath = CHECK === null ? undefined : process.env.DECKHAND_CHECK_IMPORT_PATH;
  if (checkPath) {
    source = checkPath;
  } else {
    const parent = settingsWindow ?? window;
    const options = {
      title: 'Import Deckhand configuration',
      defaultPath: os.homedir(),
      properties: ['openFile' as const],
      filters: [{ name: 'Deckhand export or config file', extensions: ['zip', 'json'] }],
    };
    const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, cancelled: true };
    source = picked.filePaths[0];
  }

  return planImportOf(source);
}

/** Read and plan one file, and hold the plan for confirmImport: the review writes nothing. */
async function planImportOf(source: string): Promise<ImportChoice> {
  pendingImport = null;
  let plan: ImportPlan;
  try {
    const { size } = await fs.stat(source);
    if (size > IMPORT_LIMITS.totalBytes) throw new Error(`it is larger than ${IMPORT_LIMITS.totalBytes / 1024 / 1024} MB`);
    plan = await planImport(readImport(new Uint8Array(await fs.readFile(source))));
  } catch (err) {
    return { ok: false, error: `${path.basename(source)} cannot be imported: ${(err as Error).message}` };
  }
  const id = randomBytes(8).toString('hex');
  pendingImport = { id, plan };
  const connected = new Set((daemon.view().decks ?? []).map((d) => d.serial));
  const state = store?.state();
  return {
    ok: true,
    review: {
      id,
      kind: plan.kind,
      source: tildePath(source),
      exportedAt: plan.exportedAt,
      exportedHome: plan.exportedHome,
      includesIcons: plan.includesIcons,
      profiles: plan.profiles,
      decks: plan.decks.map((d) => ({ ...d, connected: connected.has(d.serial) })),
      icons: plan.icons,
      builtinsMissing: plan.builtinsMissing,
      oldHomeElsewhere: plan.oldHomeElsewhere,
      unsavedDiscarded: Boolean(state && (state.dirty || state.conflict)),
      backupFolder: tildePath(BACKUP_DIR),
    },
  };
}

/**
 * The configurations kept before an import or a profile delete.
 * Read for the list in Settings, so choosing one never means opening files.
 */
async function keptConfigs(): Promise<KeptConfigList> {
  return { entries: await listKeptConfigs(BACKUP_DIR), max: MAX_KEPT_CONFIGS, folder: tildePath(BACKUP_DIR) };
}

/**
 * Restore a kept configuration: planned as any other import, so it goes
 * through the same review and keeps the configuration it replaces. Restoring
 * is destructive too, and its undo is the copy that restoring makes.
 */
async function planKeptRestore(file: string): Promise<ImportChoice> {
  try {
    return await planImportOf(keptConfigPath(BACKUP_DIR, file));
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * Carry out the reviewed import: icons first, into empty places only; then
 * the store keeps the replaced config.json as backups/before-import-<time>.json
 * — a name the rolling backups never delete — and writes the new one. If
 * keeping it fails, config.json is not touched.
 */
async function confirmImport(id: string): Promise<ImportResult> {
  const pending = pendingImport;
  if (!pending || pending.id !== id) return { ok: false, error: 'this import is no longer waiting; choose the file again' };
  pendingImport = null;
  if (!store) return { ok: false, error: storeError ?? 'config.json is not open' };
  try {
    const { written, appeared } = await writePlannedIcons(pending.plan.writes);
    let backup: string | null = null;
    const before = daemon.lastReloadAt();
    await store.replace(pending.plan.config, async (replacedText) => {
      if (replacedText === null) return;
      // Throws at the cap, and store.replace then leaves config.json alone.
      const kept = await keepConfigCopy(BACKUP_DIR, replacedText, 'import');
      backup = tildePath(keptConfigPath(BACKUP_DIR, kept.file));
    });
    if (daemon.view().connected) await daemon.waitForReloadAfter(before, 5000);
    return { ok: true, written: written.length, appeared: appeared.map(tildePath), backup };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

function registerIpc(): void {
  // --- App settings ---
  ipcMain.handle('appSettings', (event) => (fromOurWindow(event) || fromSettingsWindow(event) ? appSettings() : DEFAULT_SETTINGS));
  ipcMain.handle('setAppSettings', async (event, patch: unknown) => {
    if (!fromSettingsWindow(event)) return appSettings();
    await preferences.set(cleanSettingsPatch(patch));
    await broadcastSettings();
    return appSettings();
  });
  ipcMain.handle('resetAppSettings', async (event) => {
    if (!fromSettingsWindow(event)) return appSettings();
    await preferences.set({ ...DEFAULT_SETTINGS });
    await broadcastSettings();
    return appSettings();
  });
  // In config.json, not the preferences: the daemon sends the notifications.
  const notificationsOn = (): boolean | null => {
    const view = store?.state();
    return view ? view.config.notifications !== false : null;
  };
  ipcMain.handle('notifications', (event) => (fromSettingsWindow(event) ? notificationsOn() : null));
  // Built-in icons' size, in config.json too: the daemon draws them. Null while config.json is not open.
  const builtinIconSize = (): number | null => {
    const view = store?.state();
    return view ? (view.config.defaults?.builtinIconSize ?? DEFAULTS.builtinIconSize) : null;
  };
  ipcMain.handle('builtinIconSize', (event) => (fromSettingsWindow(event) ? builtinIconSize() : null));
  ipcMain.handle('setBuiltinIconSize', (event, percent: unknown) => {
    if (!fromSettingsWindow(event) || !store || (percent !== null && typeof percent !== 'number')) return builtinIconSize();
    store.apply({ kind: 'setBuiltinIconSize', percent: percent as number | null });
    return builtinIconSize();
  });
  // Settings › General › Appearance's config fields, in config.json: the daemon draws them. Null while it is not open.
  const appearance = (): Appearance | null => {
    const view = store?.state();
    if (!view) return null;
    const d = view.config.defaults;
    return { labelFont: d?.labelFont ?? null, touchFeedback: d?.touchFeedback !== false, keyColor: d?.background ?? null };
  };
  ipcMain.handle('appearance', (event) => (fromSettingsWindow(event) ? appearance() : null));
  ipcMain.handle('setAppearance', (event, patch: unknown) => {
    if (!fromSettingsWindow(event) || !store || typeof patch !== 'object' || patch === null) return appearance();
    const { labelFont, touchFeedback, keyColor } = patch as Record<string, unknown>;
    const clean: AppearancePatch = {};
    if (labelFont === null || typeof labelFont === 'string') clean.labelFont = labelFont;
    if (typeof touchFeedback === 'boolean') clean.touchFeedback = touchFeedback;
    if (keyColor === null || typeof keyColor === 'string') clean.keyColor = keyColor;
    store.apply({ kind: 'setAppearance', patch: clean });
    return appearance();
  });
  // Asked of fontconfig only when Settings asks (fonts.ts): nothing kept, nothing at rest.
  ipcMain.handle('systemFonts', (event) => (fromSettingsWindow(event) ? systemFonts() : { available: false, families: [], defaultName: null }));
  // Both in config.json too: the daemon draws the labels and sleeps the decks. Null while config.json is not open.
  const labelSize = (): number | null => {
    const view = store?.state();
    return view ? (view.config.defaults?.labelSize ?? DEFAULTS.labelSize) : null;
  };
  ipcMain.handle('labelSize', (event) => (fromSettingsWindow(event) ? labelSize() : null));
  ipcMain.handle('setLabelSize', (event, size: unknown) => {
    if (!fromSettingsWindow(event) || !store || (size !== null && typeof size !== 'number')) return labelSize();
    store.apply({ kind: 'setLabelSize', size: size as number | null });
    return labelSize();
  });
  const sleepSettings = (): SleepSettings | null => {
    const view = store?.state();
    return view ? (view.config.defaults?.sleep ?? {}) : null;
  };
  ipcMain.handle('sleepSettings', (event) => (fromSettingsWindow(event) ? sleepSettings() : null));
  ipcMain.handle('setSleepSettings', (event, patch: unknown) => {
    if (!fromSettingsWindow(event) || !store || typeof patch !== 'object' || patch === null) return sleepSettings();
    store.apply({ kind: 'setSleep', patch: patch as SleepSettingsPatch });
    return sleepSettings();
  });
  // Asked of the daemon, which asks the compositor once. Null if it cannot be told.
  ipcMain.handle('idleAvailable', async (event) => {
    if (!fromSettingsWindow(event)) return null;
    try {
      return await daemon.idleAvailable();
    } catch {
      return null;
    }
  });
  // ABOUT: the version this editor started from, the releases page in the browser, and the update check (updates.ts).
  ipcMain.handle('appVersion', (event) => (fromSettingsWindow(event) ? startedFrom : null));
  ipcMain.handle('updateState', (event) => (fromOurWindow(event) || fromSettingsWindow(event) ? updates.state() : null));
  ipcMain.handle('installedOver', (event) => (fromOurWindow(event) || fromSettingsWindow(event) ? installedOver : null));
  ipcMain.handle('relaunch', async (event) => {
    if (!fromOurWindow(event)) return false;
    const held = await launcher.relaunch();
    lookForInstall(); // rolled back since the prompt appeared: it goes
    return held;
  });
  // The pill's panel. Only ever what the check found: a page sends nothing here.
  ipcMain.handle('copyUpdateLine', async (event) => {
    const { updateLine } = updates.state();
    if (!fromOurWindow(event) || updateLine === null) return false;
    // A check never touches the real clipboard: it may name a file to see what would have been copied.
    if (CHECK !== null) await fs.appendFile(process.env.DECKHAND_CHECK_OPEN_LOG ?? '/dev/null', `copied ${updateLine}\n`);
    else clipboard.writeText(updateLine);
    return true;
  });
  ipcMain.handle('hideUpdate', async (event) => {
    const { latest } = updates.state();
    if (!fromOurWindow(event) || latest === null) return;
    await preferences.set({ dismissedUpdate: latest });
    updates.hide();
  });
  ipcMain.handle('setUpdateCheck', async (event, on: unknown) => {
    if (!fromSettingsWindow(event) || typeof on !== 'boolean') return updates.state();
    await preferences.set({ checkForUpdates: on });
    await updates.setEnabled(on);
    return updates.state();
  });
  ipcMain.handle('openUpdate', (event) => {
    // The page found by the check — this repository's release page, checked in shared/updates.ts — never one a page sends.
    const { url } = updates.state();
    if (!(fromOurWindow(event) || fromSettingsWindow(event)) || url === null) return { ok: false, error: 'no update to show' };
    return openInBrowser(url, CHECK === null ? null : (process.env.DECKHAND_CHECK_OPEN_LOG ?? '/dev/null'));
  });
  ipcMain.handle('openReleases', (event) => {
    if (!fromSettingsWindow(event)) return { ok: false, error: 'not from the settings window' };
    // A check opens nothing: it may name a file to see what would have opened.
    return openReleases(CHECK === null ? null : (process.env.DECKHAND_CHECK_OPEN_LOG ?? '/dev/null'));
  });
  ipcMain.handle('setNotifications', (event, on: unknown) => {
    if (!fromSettingsWindow(event) || typeof on !== 'boolean' || !store) return notificationsOn();
    store.apply({ kind: 'setNotifications', on });
    return notificationsOn();
  });
  // --- Virtual decks (Settings › Decks) ---
  ipcMain.handle('virtualDecks', (event) => {
    if (!fromSettingsWindow(event)) return { decks: [], textures: [], templates: [], keptLayouts: [], activeProfile: null, touchVersion: 0 };
    const view = virtualDecksView();
    sentVirtual = JSON.stringify(view);
    return view;
  });
  ipcMain.handle('virtualPower', async (event, key: unknown, on: unknown) => {
    if (!fromSettingsWindow(event) || typeof key !== 'string' || key === '' || typeof on !== 'boolean') return { ok: false, error: 'not allowed' };
    try {
      return { ok: true, on: await daemon.virtualPower(key, on) };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
  ipcMain.handle('virtualScreens', async (event) => {
    if (!fromSettingsWindow(event)) return { ok: false, error: 'not allowed' };
    try {
      return { ok: true, result: await daemon.screens() };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
  /** Before a deck is added, put somewhere, tapped for or taken away: the answer that says why that would not be saved, if it would not. */
  const unsaveable = async (): Promise<{ ok: false; code: string; error: string } | null> => {
    const why = await store!.whyNotSaved();
    return why === null ? null : { ok: false, code: 'not_saved', error: `Nothing can be saved yet: ${why}` };
  };
  /** After an edit and its flush: what to say if it is not in config.json all the same. The editor keeps it, and saves it with the next thing it saves. */
  const unsaved = async (): Promise<string | undefined> => {
    const why = store!.state().dirty ? await store!.whyNotSaved() : null;
    return why === null ? undefined : `Not saved yet: ${why}`;
  };
  // Asked as Add is clicked: its dialog is gone once the person is in the main window, where some of this is put right.
  ipcMain.handle('whyNotSaved', async (event) => (fromSettingsWindow(event) && store ? ((await unsaveable())?.error ?? null) : null));
  /** "Tap this screen" on a connector, and which touchscreen was tapped: with the touchscreens' temporary access held in `access` when it was. */
  const tapOn = async (output: string, forPlaced: boolean): Promise<{ ok: true; result: PairReply } | { ok: false; code: string; error: string }> => {
    const path = socketPath();
    if (path === null) return { ok: false, code: 'not_connected', error: 'XDG_RUNTIME_DIR is not set, so the daemon cannot be reached.' };
    pairing?.abort();
    access?.cancel();
    access = null;
    const mine = new AbortController();
    pairing = mine;
    try {
      // A pairing is saved once it is tapped for; for a deck that is there already (setUpTouch) nothing is.
      const refused = forPlaced ? null : await unsaveable();
      if (refused) return refused;
      if (mine.signal.aborted) return { ok: false, code: 'cancelled', error: 'cancelled' };
      // The password first: until it is given, no touchscreen can be read.
      const granted = await grantForPairing();
      if (mine.signal.aborted) {
        granted.cancel();
        return { ok: false, code: 'cancelled', error: 'cancelled' };
      }
      access = granted;
      return { ok: true, result: await pairScreen(path, output, mine.signal, forPlaced) };
    } catch (err) {
      access?.cancel();
      access = null;
      if (err instanceof AccessError) return { ok: false, code: err.code, error: err.message };
      return { ok: false, code: err instanceof DaemonError ? err.code : 'internal', error: (err as Error).message };
    } finally {
      if (pairing === mine) pairing = null;
    }
  };
  ipcMain.handle('pairScreen', async (event, output: unknown) =>
    fromSettingsWindow(event) && store && typeof output === 'string' && output !== '' ? tapOn(output, false) : { ok: false, code: 'not_allowed', error: 'not allowed' },
  );
  // The screens the tap is offered for, on GNOME: asked only while Settings › Decks shows a deck placed on one, or adds one.
  ipcMain.handle('touchAstray', async (event) => {
    const none = { screens: [], again: [] };
    return fromSettingsWindow(event) ? daemon.touchAstray().catch(() => none) : none;
  });
  // The tap for a deck placed on a touchscreen GNOME has no mapping for. No deck reads that touchscreen, so the
  // access is only for the tap: dropped once it is made, and never a rule.
  ipcMain.handle('setUpTouch', async (event, key: unknown) => {
    const path = socketPath();
    if (!fromSettingsWindow(event) || !store || typeof key !== 'string' || path === null) return { ok: false, code: 'not_allowed', error: 'not allowed' };
    // Only for a deck config.json has, as a pairing's mapping is (virtualDeckEdit), and as old as the file that has it: one
    // written since, as the tap is waited for, with none on that screen, wins (services/gnome-touch-map.ts).
    await store.flush();
    const { config, dirty, conflict, saveError } = store.state();
    const virtual = config.decks?.[key]?.virtual;
    if (!virtual?.place) return { ok: false, code: 'not_allowed', error: 'not allowed' };
    if (dirty || conflict || saveError) return { ok: false, code: 'not_saved', error: 'Not set up: there are changes that are not saved yet.' };
    const savedAt = await fs.stat(CONFIG_PATH).then((st) => st.mtimeMs, () => Date.now());
    const output = daemon.view().status?.decks.find((d) => d.serial === key)?.output ?? virtual.output;
    const tapped = await tapOn(output, true);
    access?.cancel();
    access = null;
    if (!tapped.ok) return tapped.code === 'not_authorized' ? { ...tapped, error: 'Not set up: it needs your password.' } : tapped;
    try {
      const { mapped, says } = await mapScreenTouch(path, virtual.place.screen, output, tapped.result.touch, savedAt);
      return mapped ? { ok: true } : { ok: false, code: 'not_mapped', error: `Not set up: ${says}.` };
    } catch (err) {
      return { ok: false, code: 'internal', error: `Not set up: ${(err as Error).message}` };
    }
  });
  /**
   * Something placed by hand, on the screens themselves: one at a time, and given up with Settings, or by Esc.
   * On KDE the screens have the keyboard meanwhile, and hear Esc. On GNOME nothing there can, and Settings, where it
   * was started, keeps it: so Esc is heard here too, before the page, whatever in it has the focus, and no other key gets
   * to the page, which is behind the dimming, or waits for what is done on another screen.
   */
  const byHand = async <T>(event: IpcMainInvokeEvent, run: (path: string, signal: AbortSignal) => Promise<T>): Promise<T | { ok: false; code: string; error: string }> => {
    if (!fromSettingsWindow(event) || !store) return { ok: false, code: 'not_allowed', error: 'not allowed' };
    const path = socketPath();
    if (path === null) return { ok: false, code: 'not_connected', error: 'XDG_RUNTIME_DIR is not set, so the daemon cannot be reached.' };
    if (placing) return { ok: false, code: 'busy', error: 'The decks are being placed already.' };
    const mine = new AbortController();
    placing = mine;
    const settings = event.sender;
    const giveUp = () => mine.abort();
    // Closing Settings gives it up, as quitting does: the connection closes.
    settings.once('destroyed', giveUp);
    const onKey = (e: Electron.Event, input: Electron.Input) => {
      e.preventDefault();
      if (input.type === 'keyDown' && input.key === 'Escape') giveUp();
    };
    settings.on('before-input-event', onKey);
    try {
      return await run(path, mine.signal);
    } catch (err) {
      return { ok: false, code: err instanceof DaemonError ? err.code : 'internal', error: (err as Error).message };
    } finally {
      if (!settings.isDestroyed()) settings.off('before-input-event', onKey).off('destroyed', giveUp);
      placing = null;
    }
  };
  ipcMain.handle('placeDecks', (event) =>
    byHand(event, async (path, signal) => {
      const before = daemon.lastReloadAt();
      const wrote = await store!.flush();
      const refused = await unsaveable();
      if (refused) return refused;
      // The decks come up where the daemon has them: what was saved only now may have moved one.
      if (wrote && daemon.view().connected) await daemon.waitForReloadAfter(before, 5000);
      const { decks } = await placeDecks(path, signal);
      // Done with none moved: nothing to save.
      if (decks.length === 0) return { ok: true };
      const result = store!.apply({ kind: 'placeVirtualDecks', decks });
      if (!result.ok) return { ok: false, code: 'not_saved', error: `Not saved: ${result.error}` };
      // At once: the daemon has them there already, and holds them only until the config says so.
      await store!.flush();
      const notSaved = await unsaved();
      return notSaved === undefined ? { ok: true } : { ok: false, code: 'not_saved', error: notSaved };
    }),
  );
  ipcMain.handle('placeNewDeck', (event, ask: NewDeckAsk) =>
    // What it is asked for is the daemon's to check.
    byHand(event, async (path, signal) => (await unsaveable()) ?? { ok: true, result: await placeNewDeck(path, ask, signal) }),
  );
  ipcMain.handle('cancelPlacing', (event) => {
    if (fromSettingsWindow(event)) placing?.abort();
  });
  ipcMain.handle('addPlacedDeck', async (event, edit: Extract<Edit, { kind: 'addPlacedDeck' }>, blank: unknown, more: unknown) => {
    if (!fromSettingsWindow(event) || !store || edit?.kind !== 'addPlacedDeck') return { ok: false, error: 'not allowed' };
    // Before it is made: added and then not saved, a second click of Add would make another.
    const refused = await unsaveable();
    if (refused) return refused;
    const result = store.apply(edit);
    if (!result.ok) return { ok: false, error: result.error };
    // At once: a grid's picture stays on the screen only until its deck is there.
    await store.flush();
    const notSaved = await unsaved();
    const { deckKey, pageId } = result.result;
    if (deckKey && pageId) window?.webContents.send('showDeck', { serial: deckKey, profile: edit.profile, page: pageId, blank: blank === true } satisfies NewDeckAt);
    // An empty layout is made in the editor, which Settings lies over: closed now, unless its dialog has something left to ask, and then closes it itself.
    if (blank === true && more !== true && notSaved === undefined) settingsWindow?.close();
    return { ok: true, deck: deckKey ?? null, notSaved };
  });
  ipcMain.handle('removePlacedDeck', async (event, key: unknown) => {
    if (!fromSettingsWindow(event) || !store || typeof key !== 'string') return { ok: false, error: 'not allowed' };
    const refused = await unsaveable();
    if (refused) return refused;
    const removed = await removeDeckKeepingACopy(deleteDeps(), key);
    if (!removed.ok) return removed;
    await store.flush();
    return { ok: true, notSaved: await unsaved() };
  });
  ipcMain.handle('cancelPairing', (event) => {
    if (!fromSettingsWindow(event)) return;
    pairing?.abort();
    access?.cancel();
    access = null;
  });
  // A virtual deck's screen, for sizing a panel: its pixels from a panel it
  // already has, its millimetres from the daemon's read of the EDID.
  ipcMain.handle('virtualScreenSize', async (event, key: unknown): Promise<ScreenSize | null> => {
    if ((!fromOurWindow(event) && !fromSettingsWindow(event)) || typeof key !== 'string') return null;
    const config = store?.state().config;
    const virtual = config?.decks?.[key]?.virtual;
    if (virtual?.place) {
      // Its page's area, in its screen's own units, of which the daemon says how many pixels one is.
      const { screen: on, size } = virtual.place;
      const connected = await daemon.screens().then((r) => r.screens.find((x) => x.key === on), () => undefined);
      const scale = daemon.view().status?.decks.find((d) => d.serial === key)?.scale ?? 1;
      const mm = (connected?.width && connected.height ? mmPerUnit({ width: connected.width / scale, height: connected.height / scale, widthMm: connected.widthMm, heightMm: connected.heightMm }) : null) ?? 25.4 / 96;
      return { ...size, widthMm: size.width * mm, heightMm: size.height * mm, tight: true };
    }
    const panel = defaultPanelOf(config, key);
    if (!panel) return null;
    const screen = await daemon.screens().then((r) => r.screens.find((x) => x.key === key), () => undefined);
    return { width: panel.size.width, height: panel.size.height, widthMm: screen?.widthMm ?? 0, heightMm: screen?.heightMm ?? 0 };
  });
  ipcMain.handle('virtualDeckEdit', async (event, edit: unknown) => {
    const kind = (edit as { kind?: unknown } | null)?.kind;
    if (!fromSettingsWindow(event) || !store || typeof kind !== 'string' || !VIRTUAL_DECK_EDITS.has(kind)) return { ok: false, error: 'not allowed' };
    const refused = await unsaveable();
    if (refused) return refused;
    // The touchscreen rule changes with the pairings, before the config does:
    // a deck is never saved with a touchscreen it cannot read, and a removed
    // deck's touchscreen is no longer readable once it is gone.
    const config = store.state().config;
    const e = edit as { kind: string; key?: unknown; touch?: unknown };
    try {
      if ((kind === 'addVirtualDeck' || kind === 'repairVirtualDeck') && typeof e.key === 'string') {
        if (!access) return { ok: false, error: 'Its touchscreen has no access yet: tap the screen again.' };
        const pairingAccess = access;
        access = null;
        await pairingAccess.commit(entriesOf(config, { key: e.key, touch: e.touch as never }));
      } else if (kind === 'removeVirtualDeck' && typeof e.key === 'string') {
        const after = entriesOf(config, { key: e.key, touch: null });
        if (after.join(' ') !== entriesOf(config).join(' ')) await setAccess(after);
      }
    } catch (err) {
      if (kind === 'removeVirtualDeck' && err instanceof AccessError && err.code === 'not_authorized') {
        return { ok: false, error: "Not removed: removing a virtual deck needs your password, to take away its touchscreen's access." };
      }
      return { ok: false, error: `Not saved: ${(err as Error).message}` };
    }
    const result = store.apply(edit as Edit);
    if (!result.ok) return { ok: false, error: result.error };
    // GNOME's touchscreen mapping changes only once the edit is in config.json (Codex, PR #27): a save that
    // fails, or meets an outside edit, must not leave the mapping for a pairing the file does not have.
    await store.flush();
    // The password can take long, and what was savable when it was asked for may not be now.
    const notSaved = await unsaved();
    if (notSaved === undefined) {
      // When the file had it: a later config without the pairing removes it again, however late the mapping runs.
      const savedAt = await fs.stat(CONFIG_PATH).then((st) => st.mtimeMs, () => Date.now());
      followTouchMapping(kind, e as { key?: unknown; output?: unknown; touch?: unknown }, savedAt);
    }
    else console.error(`[touch-map] ${String(e.key)}: config.json does not have the edit yet, so its touchscreen mapping is left as it is`);
    return { ok: true, notSaved };
  });
  ipcMain.handle('settingsDecks', async (event): Promise<DeckOption[]> => {
    if (!fromSettingsWindow(event)) return [];
    return deckOptions(store?.state().config ?? null, daemon.view().decks);
  });
  // --- Export ---
  ipcMain.handle('exportConfig', async (event, includeIcons: unknown): Promise<ExportResult> => {
    if (!fromSettingsWindow(event) || typeof includeIcons !== 'boolean') return { ok: false, error: 'not allowed' };
    return exportConfig(includeIcons);
  });
  // --- Profile delete, kept configurations and import ---
  ipcMain.handle('deleteProfile', async (event, profile: string, pageName: string): Promise<DeleteProfileResult> =>
    fromOurWindow(event)
      ? deleteProfileKeepingACopy(deleteDeps(), profile, pageName)
      : { ok: false, error: 'not allowed' },
  );
  ipcMain.handle('keptConfigs', async (event): Promise<KeptConfigList> =>
    fromSettingsWindow(event) ? keptConfigs() : { entries: [], max: MAX_KEPT_CONFIGS, folder: '' },
  );
  ipcMain.handle('restoreKeptConfig', async (event, file: string): Promise<ImportChoice> =>
    fromSettingsWindow(event) ? planKeptRestore(file) : { ok: false, error: 'not allowed' },
  );
  ipcMain.handle('deleteKeptConfig', async (event, file: string): Promise<{ ok: boolean; error?: string }> => {
    if (!fromSettingsWindow(event)) return { ok: false, error: 'not allowed' };
    try {
      await deleteKeptConfig(BACKUP_DIR, file);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
  // Settings › Backups' Open folder and Show file: the kept folder, and one
  // kept file in it, named by the page and resolved here — never a path the
  // page sends. A check opens nothing, as About's link (about.ts).
  const checkOpenLog = () => (CHECK === null ? null : (process.env.DECKHAND_CHECK_OPEN_LOG ?? '/dev/null'));
  ipcMain.handle('openKeptFolder', async (event): Promise<{ ok: true } | { ok: false; error: string }> => {
    if (!fromSettingsWindow(event)) return { ok: false, error: 'not allowed' };
    await fs.mkdir(BACKUP_DIR, { recursive: true }).catch(() => undefined);
    return openInBrowser(BACKUP_DIR, checkOpenLog());
  });
  ipcMain.handle('showKeptFile', (event, file: unknown): { ok: true } | { ok: false; error: string } => {
    if (!fromSettingsWindow(event) || typeof file !== 'string') return { ok: false, error: 'not allowed' };
    let full: string;
    try {
      full = keptConfigPath(BACKUP_DIR, path.basename(file));
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
    const log = checkOpenLog();
    if (log !== null) appendFileSync(log, `show ${full}\n`);
    else shell.showItemInFolder(full);
    return { ok: true };
  });
  ipcMain.handle('chooseImport', async (event): Promise<ImportChoice> => (fromSettingsWindow(event) ? chooseImport() : { ok: false, error: 'not allowed' }));
  ipcMain.handle('confirmImport', async (event, id: unknown): Promise<ImportResult> =>
    fromSettingsWindow(event) && typeof id === 'string' ? confirmImport(id) : { ok: false, error: 'not allowed' },
  );
  ipcMain.handle('cancelImport', (event, id: unknown) => {
    if (fromSettingsWindow(event) && pendingImport?.id === id) pendingImport = null;
  });
  ipcMain.handle('openSettings', (event, section: unknown) => {
    if (fromOurWindow(event)) openSettings(section === 'obs' || section === 'vts' || section === 'twitch' || section === 'discord' ? section : undefined);
  });
  // --- OBS, in Settings › Integrations. Never a secret back: the daemon reports only whether a password is set. ---
  ipcMain.handle('obsStatus', (event) => (fromOurWindow(event) || fromSettingsWindow(event) ? (daemon.view().obs ?? null) : null));
  ipcMain.handle('obsTest', async (event, values: unknown) => {
    if (!fromSettingsWindow(event)) return { ok: false, reason: 'daemon', message: 'not allowed' };
    try {
      return await daemon.obsTest(cleanObsForm(values));
    } catch (err) {
      return { ok: false, reason: 'daemon', message: `Deckhand's service did not answer: ${(err as Error).message}` };
    }
  });
  ipcMain.handle('obsSave', async (event, values: unknown): Promise<ObsSaveResult> => {
    if (!fromSettingsWindow(event)) return { ok: false, error: 'not allowed' };
    try {
      const { attempt, ...status } = await daemon.obsSave(cleanObsForm(values));
      return { ok: true, status, attempt };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
  ipcMain.handle('obsRemove', async (event) => {
    if (!fromSettingsWindow(event)) return { ok: false, error: 'not allowed' };
    try {
      return { ok: true, status: await daemon.obsRemove() };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
  // --- VTube Studio, in Settings › Integrations. Never the token back: the daemon reports only whether one is saved. ---
  ipcMain.handle('vtsStatus', (event) => (fromOurWindow(event) || fromSettingsWindow(event) ? (daemon.view().vts ?? null) : null));
  ipcMain.handle('vtsConnect', async (event, port: unknown) => {
    if (!fromSettingsWindow(event)) return { ok: false, error: 'not allowed' };
    if (port !== undefined && (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)) return { ok: false, error: 'the port is a whole number from 1 to 65535' };
    try {
      const { started, ...status } = await daemon.vtsConnect(port as number | undefined);
      return { ok: true, started, status };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
  ipcMain.handle('vtsRemove', async (event) => {
    if (!fromSettingsWindow(event)) return { ok: false, error: 'not allowed' };
    try {
      return { ok: true, status: await daemon.vtsRemove() };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
  ipcMain.handle('twitchStatus', (event) => (fromOurWindow(event) || fromSettingsWindow(event) ? (daemon.view().twitch ?? null) : null));
  const settingsCall = async <T,>(event: Electron.IpcMainInvokeEvent, call: () => Promise<T>) => {
    if (!fromSettingsWindow(event)) return { ok: false as const, error: 'not allowed' };
    try {
      return { ok: true as const, ...(await call()) };
    } catch (err) {
      return { ok: false as const, error: (err as Error).message };
    }
  };
  ipcMain.handle('twitchLink', (event) =>
    settingsCall(event, async () => {
      const { started, ...status } = await daemon.twitchLink();
      return { started, status };
    }),
  );
  ipcMain.handle('twitchCancel', (event) => settingsCall(event, async () => ({ status: await daemon.twitchCancel() })));
  ipcMain.handle('twitchRemove', (event) => settingsCall(event, () => daemon.twitchRemove()));
  ipcMain.handle('twitchOpenActivate', (event) => {
    if (!fromSettingsWindow(event)) return { ok: false, error: 'not allowed' };
    // The daemon's URL, never the page's, and only Twitch's activate page.
    const url = daemon.view().twitch?.linking.verificationUri;
    if (!url || !/^https:\/\/www\.twitch\.tv\/activate(\?|$)/.test(url)) return { ok: false, error: 'no Twitch code is waiting to be approved' };
    return openInBrowser(url, CHECK === null ? null : (process.env.DECKHAND_CHECK_OPEN_LOG ?? '/dev/null'));
  });
  // --- Discord, in Settings › Integrations. Never a token back: the daemon reports only whether one is saved, and as whom. ---
  ipcMain.handle('discordStatus', (event) => (fromOurWindow(event) || fromSettingsWindow(event) ? (daemon.view().discord ?? null) : null));
  ipcMain.handle('discordConnect', (event, clientId: unknown) => {
    if (typeof clientId !== 'string' || !/^\d{15,25}$/.test(clientId.trim())) return { ok: false, error: 'the Application ID is the long number from the Developer Portal' };
    return settingsCall(event, async () => {
      const { started, ...status } = await daemon.discordConnect(clientId.trim());
      return { started, status };
    });
  });
  ipcMain.handle('discordCancel', (event) => settingsCall(event, async () => ({ status: await daemon.discordCancel() })));
  ipcMain.handle('discordRemove', (event) =>
    settingsCall(event, async () => {
      const { revoked, ...status } = await daemon.discordRemove();
      return { status, revoked };
    }),
  );
  ipcMain.handle('closeSettings', (event) => {
    if (fromSettingsWindow(event)) settingsWindow?.close();
  });
  // --- The title bar ---
  ipcMain.handle('windowControl', (event, action: unknown) => {
    const w = callingWindow(event);
    if (!w) return;
    const from = w === window ? 'editor' : 'settings';
    // close(), not destroy(): destroy() skips the 'close' event, which is where
    // the settings window is closed with the editor's (createWindow). The
    // launcher then takes it to the tray, or quits, from 'closed'.
    if (action === 'close') w.close();
    // The settings window has a close button only.
    else if (w !== window) return trayCheckReport('windowControl', { action, from, obeyed: false });
    else if (action === 'minimise') w.minimize();
    // A toggle, like double-clicking the bar, which Chromium does by itself.
    else if (action === 'maximise') {
      if (w.isMaximized()) w.unmaximize();
      else w.maximize();
    } else return trayCheckReport('windowControl', { action, from, obeyed: false });
    // The title bar check reads this rather than isMinimized(): a check window is
    // never shown, and minimising one that was never mapped only sometimes takes
    // (1 run in 6).
    trayCheckReport('windowControl', { action, from, obeyed: true });
  });
  ipcMain.handle('windowState', (event): WindowState => {
    const w = callingWindow(event);
    return w ? windowState(w) : { maximised: false, focused: true };
  });
  ipcMain.handle('snapshot', (event): EditorSnapshot | null =>
    fromOurWindow(event) ? { store: storeView(), daemon: daemon.view() } : null,
  );
  ipcMain.handle('apply', (event, edit: Edit) => {
    if (!fromOurWindow(event)) return { ok: false, error: 'not allowed' };
    if (!store) return { ok: false, error: storeError ?? 'config.json is not open' };
    return store.apply(edit);
  });
  ipcMain.handle('acknowledgeReformat', (event) => {
    if (fromOurWindow(event)) store?.acknowledgeReformat();
  });
  ipcMain.handle('resolveConflict', async (event, choice: 'file' | 'mine') => {
    if (fromOurWindow(event) && (choice === 'file' || choice === 'mine')) await store?.resolveConflict(choice);
  });
  ipcMain.handle('reopenConfig', async (event) => (fromOurWindow(event) ? openStore() : storeView()));
  ipcMain.handle('previewSet', (event, serial: string, key: string, button: ButtonDef) =>
    fromOurWindow(event) ? daemonCall(() => daemon.previewSet(serial, key, button)) : { ok: false, code: 'not_allowed', error: 'not allowed' },
  );
  ipcMain.handle('previewClear', (event, serial: string, key?: string) =>
    fromOurWindow(event) ? daemonCall(() => daemon.previewClear(serial, key)) : { ok: false, code: 'not_allowed', error: 'not allowed' },
  );
  ipcMain.handle('testRun', (event, serial: unknown, action: unknown) => {
    const a = action as { type?: unknown } | null;
    if (!fromOurWindow(event) || typeof serial !== 'string' || typeof a !== 'object' || a === null || typeof a.type !== 'string') {
      return { ok: false, code: 'not_allowed', error: 'not allowed' };
    }
    return deckAction(() => testRun(serial, a as ActionDef));
  });
  ipcMain.handle('previewSound', (event, sound: unknown) => {
    const v = sound as { file?: unknown; node?: unknown; label?: unknown; volume?: unknown } | null;
    if (!fromOurWindow(event) || typeof v !== 'object' || v === null || typeof v.file !== 'string' || v.file === '') return { ok: false, code: 'not_allowed', error: 'not allowed' };
    return daemonCall(() => daemon.previewSound({ file: v.file as string, node: typeof v.node === 'string' ? v.node : undefined, label: typeof v.label === 'string' ? v.label : undefined, volume: typeof v.volume === 'number' ? v.volume : undefined }));
  });
  ipcMain.handle('stopSoundPreview', (event) => (fromOurWindow(event) ? daemonCall(() => daemon.stopSoundPreview()) : { ok: false, code: 'not_allowed', error: 'not allowed' }));
  ipcMain.handle('obsList', async (event, kind: unknown, scene: unknown): Promise<ObsList> => {
    if (!fromOurWindow(event) || (kind !== 'scenes' && kind !== 'inputs' && kind !== 'sources')) return { ok: false, reason: 'other', message: 'not allowed' };
    if (kind === 'sources' && (typeof scene !== 'string' || scene === '')) return { ok: false, reason: 'other', message: 'Choose a scene first' };
    try {
      return await daemon.obsList(kind, kind === 'sources' ? (scene as string) : undefined);
    } catch (err) {
      // No daemon, or one from before OBS: the picker says why.
      return { ok: false, reason: 'other', message: (err as Error).message };
    }
  });
  ipcMain.handle('twitchCategories', async (event, query: unknown): Promise<TwitchList> => {
    if (!fromOurWindow(event) || typeof query !== 'string' || query.trim() === '' || query.length > 100) return { ok: false, reason: 'other', message: 'not allowed' };
    try {
      return await daemon.twitchCategories(query);
    } catch (err) {
      // No daemon, or one from before Twitch: the picker says why.
      return { ok: false, reason: 'other', message: (err as Error).message };
    }
  });
  ipcMain.handle('vtsList', async (event, kind: unknown, model: unknown): Promise<VtsList> => {
    if (!fromOurWindow(event) || (kind !== 'models' && kind !== 'hotkeys' && kind !== 'expressions')) return { ok: false, reason: 'other', message: 'not allowed' };
    if (kind !== 'models' && (typeof model !== 'string' || model === '')) return { ok: false, reason: 'other', message: 'Choose a model first' };
    try {
      return await daemon.vtsList(kind, kind === 'models' ? undefined : (model as string));
    } catch (err) {
      // No daemon, or one from before VTube Studio: the picker says why.
      return { ok: false, reason: 'other', message: (err as Error).message };
    }
  });
  ipcMain.handle('discordList', async (event, kind: unknown, guild: unknown): Promise<DiscordList> => {
    if (!fromOurWindow(event) || (kind !== 'guilds' && kind !== 'channels' && kind !== 'users')) return { ok: false, reason: 'other', message: 'not allowed' };
    if (kind === 'channels' && (typeof guild !== 'string' || guild === '')) return { ok: false, reason: 'other', message: 'Choose a server first' };
    try {
      return await daemon.discordList(kind, kind === 'channels' ? (guild as string) : undefined);
    } catch (err) {
      // No daemon, or one from before Discord: the picker says why.
      return { ok: false, reason: 'other', message: (err as Error).message };
    }
  });
  ipcMain.handle('refreshApps', async (event) => {
    if (fromOurWindow(event)) await daemon.refreshApps();
  });
  ipcMain.handle('findSystemShortcut', (event, combo: unknown) =>
    fromOurWindow(event) && typeof combo === 'string' && combo.length < 200 ? findSystemShortcut(combo) : null,
  );
  ipcMain.handle('switchProfile', (event, to: string) =>
    fromOurWindow(event) ? deckAction(() => switchProfile(to)) : { ok: false, code: 'not_allowed', error: 'not allowed' },
  );
  ipcMain.handle('clearFailure', (event, at: unknown) => {
    if (!fromOurWindow(event) || !isLocation(at)) return { ok: false, code: 'not_allowed', error: 'not allowed' };
    return daemonCall(() => daemon.clearFailure(at.serial, at.profile, at.page, at.key));
  });
  ipcMain.handle('showPage', (event, serial: string, page: string) =>
    fromOurWindow(event) ? deckAction(() => showPage(serial, page)) : { ok: false, code: 'not_allowed', error: 'not allowed' },
  );
  ipcMain.handle('watchIconFiles', (event, configPaths: unknown) => {
    if (!fromOurWindow(event) || !Array.isArray(configPaths) || configPaths.some((p) => typeof p !== 'string')) return {};
    return iconFiles.watchFiles(configPaths as string[]);
  });
  ipcMain.handle('iconStartFolder', async (event, currentIcon: unknown, kind: unknown) => {
    if (!fromOurWindow(event)) return os.homedir();
    const sound = kind === 'sound';
    // A key showing a built-in opens on the Built-in section, as a file opens on its folder.
    if (!sound && typeof currentIcon === 'string' && currentIcon.startsWith(BUILTIN_PREFIX)) return BUILTIN_FOLDER;
    const icon = typeof currentIcon === 'string' && currentIcon !== '' ? expandPath(currentIcon) : null;
    // Newest bookmark first: the list is kept oldest-first for the row's order.
    // The same bookmarks for sounds as for icons: one row of saved places.
    const saved = [...(await bookmarks.list())].reverse();
    return startFolder(icon, saved, [app.getPath(sound ? 'music' : 'pictures'), os.homedir()]);
  });
  ipcMain.handle('listIconFolder', (event, folder: unknown, kind: unknown) =>
    fromOurWindow(event) && typeof folder === 'string' ? listIconFolder(folder, kind === 'sound' ? 'sound' : 'icon') : { ok: false, error: 'not allowed' },
  );
  ipcMain.handle('checkImage', (event, filePath: unknown) =>
    (fromOurWindow(event) || fromSettingsWindow(event)) && typeof filePath === 'string' && filePath.length < 4096 ? checkImage(filePath) : ({ kind: 'unreadable' } satisfies ImageRefusal),
  );
  ipcMain.handle('stopIconWatch', (event) => {
    if (fromOurWindow(event)) folderWatcher.close();
  });
  ipcMain.handle('searchIcons', (event, folder: unknown, query: unknown, kind: unknown) =>
    fromOurWindow(event) && typeof folder === 'string' && typeof query === 'string' && query.length < 200
      ? searchIcons(folder, query, kind === 'sound' ? 'sound' : 'icon')
      : { ok: false, error: 'not allowed' },
  );
  ipcMain.handle('collapsedLibrary', async (event) => {
    if (!fromOurWindow(event)) return [];
    const saved = (await preferences.read()).collapsedLibrary;
    return Array.isArray(saved) ? saved.filter((g): g is string => typeof g === 'string') : [];
  });
  ipcMain.handle('setCollapsedLibrary', async (event, groups: unknown) => {
    if (!fromOurWindow(event) || !Array.isArray(groups) || groups.some((g) => typeof g !== 'string')) return;
    await preferences.set({ collapsedLibrary: groups });
  });
  // The decks shown in the editor, by serial (SHOW IN EDITOR). Written only
  // when the person changes them; never pruned here, so a deck unplugged for
  // a while is still shown when it comes back.
  ipcMain.handle('shownDecks', async (event) => {
    if (!fromOurWindow(event)) return [];
    const saved = (await preferences.read()).shownDecks;
    return Array.isArray(saved) ? saved.filter((s): s is string => typeof s === 'string').slice(0, MAX_SHOWN_DECKS) : [];
  });
  ipcMain.handle('setShownDecks', async (event, serials: unknown) => {
    if (!fromOurWindow(event) || !Array.isArray(serials) || serials.length > MAX_SHOWN_DECKS) return;
    if (serials.some((s) => typeof s !== 'string' || s.length === 0 || s.length > 200)) return;
    await preferences.set({ shownDecks: serials });
  });
  // Where each deck sits on the canvas, by serial, in key units
  // (shared/deck-positions). Written when a drag ends: every shown deck, as
  // drawn, merged over the rest — a hidden deck's is kept, so showing it
  // again puts it back.
  ipcMain.handle('deckPositions', async (event) => (fromOurWindow(event) ? readPositions((await preferences.read()).deckPositions) : {}));
  ipcMain.handle('setDeckPositions', async (event, positions: unknown) => {
    if (!fromOurWindow(event) || positions === null || typeof positions !== 'object' || Array.isArray(positions)) return;
    const entries = Object.entries(positions as Record<string, unknown>);
    if (entries.length === 0 || entries.length > MAX_DECK_POSITIONS || entries.some(([s, p]) => !validSerial(s) || !validPosition(p))) return;
    let stored = readPositions((await preferences.read()).deckPositions);
    for (const [serial, position] of entries as [string, DeckPosition][]) stored = withPosition(stored, serial, position);
    await preferences.set({ deckPositions: stored });
  });
  // The grid last picked for each virtual deck's new page (shared/grid-choice).
  ipcMain.handle('lastGrid', async (event, serial: unknown) =>
    fromOurWindow(event) && validSerial(serial) ? (readGridChoices((await preferences.read()).lastGrids)[serial] ?? null) : null,
  );
  ipcMain.handle('setLastGrid', async (event, serial: unknown, choice: unknown) => {
    const clean = cleanGridChoice(choice);
    if (!fromOurWindow(event) || !validSerial(serial) || clean === null) return;
    await preferences.set({ lastGrids: withGridChoice(readGridChoices((await preferences.read()).lastGrids), serial, clean) });
  });
  // Edit layout's Grid, its pitch, and Snap (shared/layout-arrange): global, like the canvas's.
  ipcMain.handle('layoutGuides', async (event) => cleanGuides(fromOurWindow(event) ? (await preferences.read()).layoutGuides : null));
  ipcMain.handle('setLayoutGuides', async (event, guides: unknown) => {
    if (!fromOurWindow(event)) return;
    await preferences.set({ layoutGuides: cleanGuides(guides) });
  });
  // The decks locked in place on the canvas, by serial; global, like the positions.
  ipcMain.handle('lockedDecks', async (event) => {
    if (!fromOurWindow(event)) return [];
    const saved = (await preferences.read()).lockedDecks;
    return Array.isArray(saved) ? saved.filter(validSerial).slice(0, MAX_DECK_POSITIONS) : [];
  });
  ipcMain.handle('setLockedDecks', async (event, serials: unknown) => {
    if (!fromOurWindow(event) || !Array.isArray(serials) || serials.length > MAX_DECK_POSITIONS || !serials.every(validSerial)) return;
    await preferences.set({ lockedDecks: serials });
  });
  ipcMain.handle('bookmarks', async (event) => (fromOurWindow(event) ? existingFolders(await bookmarks.list(), os.homedir(), true) : []));
  ipcMain.handle('addBookmark', async (event, folder: unknown) => {
    if (!fromOurWindow(event) || typeof folder !== 'string' || !path.isAbsolute(folder)) return [];
    return existingFolders(await bookmarks.add(folder), os.homedir(), true);
  });
  ipcMain.handle('removeBookmark', async (event, folder: unknown) => {
    if (!fromOurWindow(event) || typeof folder !== 'string') return [];
    return existingFolders(await bookmarks.remove(folder), os.homedir(), true);
  });
  ipcMain.handle('commitIcon', (event, at: unknown, icon: unknown, preview: unknown, slot: unknown) => {
    if (!fromOurWindow(event) || !isLocation(at) || !isIconChoice(icon)) return { ok: false, error: 'not allowed' };
    const isLayer = typeof slot === 'string' && slot.startsWith('layer:') && ([...LAYERS.slider, ...LAYERS.dial] as string[]).includes(slot.slice(6));
    if (slot !== null && !isLayer && !isPairIconField(slot)) return { ok: false, error: 'not allowed' };
    const p = preview as { serial?: unknown; key?: unknown } | null;
    const target = p && typeof p.serial === 'string' && typeof p.key === 'string' ? { serial: p.serial, key: p.key } : null;
    return commitIcon(at, icon, target, slot as PairIconField | `layer:${LayerName}` | null);
  });
  ipcMain.on('reportCheck', (event, name: string, report: unknown) => {
    if (!CHECK || event.sender !== window?.webContents || name !== CHECK) return;
    finishCheck(report).catch((err) => {
      // A check that cannot finish must fail, not hang until the script's timeout.
      console.error(`DECKHAND_EDITOR_CHECK failed in main: ${(err as Error).stack ?? err}`);
      app.exit(1);
    });
  });
}

async function finishCheck(rendererReport: unknown): Promise<void> {
  const report: Record<string, unknown> = {
    electron: process.versions.electron,
    node: process.versions.node,
    userData: app.getPath('userData'),
    configPath: CONFIG_PATH,
    renderer: rendererReport,
  };
  if (CHECK === 'shared') {
    try {
      const { config } = await loadConfig();
      report.mainValidateConfig = { ok: true, profiles: Object.keys(config.profiles) };
    } catch (err) {
      report.mainValidateConfig = { ok: false, error: (err as Error).message };
    }
    report.mainParseCombo = parseCombo('ctrl+1');
  }
  if (CHECK === 'bridge' && store) {
    // The protocol's refusals, seen as HTTP statuses: an <img> fails the same
    // way whether a text file is refused or served, so the page alone cannot tell.
    const icon = Object.values(store.state().config.profiles)
      .flatMap((p) => Object.values(p.layouts))
      .flatMap((l) => Object.values(l.pages))
      .map((page) => page.buttons['0']?.icon)
      .find((p) => p !== undefined);
    if (icon) {
      const status = async (p: string) => (await net.fetch(iconUrl(p))).status;
      report.iconStatuses = {
        image: await status(icon),
        textFile: await status(icon.replace(/dot\.png$/, 'secret.txt')),
        missing: await status(icon.replace(/dot\.png$/, 'absent.png')),
        builtin: await status('builtin:speaker'),
        builtinUnknown: await status('builtin:nope'),
        builtinClimbing: await status('builtin:../missing'),
      };
    }
  }
  if (CHECK === 'screenshot' && window && process.env.DECKHAND_EDITOR_SCREENSHOT) {
    // A single paint is not reliable: it can be a frame from before the
    // check's click, or the blank first paint after invalidate(). So repaint a few times, let frames settle, and keep the latest.
    for (let i = 0; i < 3; i++) {
      window.webContents.invalidate();
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    const image = lastFrame;
    if (!image) throw new Error('no frame was painted');
    await fs.writeFile(process.env.DECKHAND_EDITOR_SCREENSHOT, image.toPNG());
    report.screenshot = { path: process.env.DECKHAND_EDITOR_SCREENSHOT, ...image.getSize() };
  }
  console.log(`DECKHAND_EDITOR_CHECK ${JSON.stringify(report)}`);
  app.quit(); // goes through before-quit, so unsaved edits are flushed
}

/** What the page's `sans-serif` is: the deck's (fonts.ts); unset, the browser's own. */
let sansSerif: string | null = null;

function createWindow(): void {
  // Each time the editor opens: one look at GitHub's latest release, if allowed (updates.ts).
  void updates.check();
  // Screenshots only: render the settings window's page in this window, at its size.
  const settingsShot = CHECK === 'screenshot' && process.env.DECKHAND_EDITOR_VIEW === 'settings';
  window = new BrowserWindow({
    width: settingsShot ? SETTINGS_WIDTH : 1400,
    height: settingsShot ? SETTINGS_HEIGHT : 900,
    show: CHECK === null,
    /*
     * The editor draws its own title bar: frame:
     * false, or KWin draws its own above it and there are two. Kept opaque,
     * with the drop shadow left on — measured with Electron 44.3.0 on KDE
     * Wayland: opaque, transparent and shadowless frameless
     * windows all resized from every edge and corner, dragged, and opened
     * KWin's window menu on a right-click of the bar; opaque with the shadow
     * is the one that looked right.
     */
    frame: false,
    // What shows before the page paints: the body's darkest colour, not
    // Electron's white, which a frameless window would flash edge to edge.
    backgroundColor: '#0d0e18',
    webPreferences: {
      preload: path.join(DIST, PRELOAD),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      ...(sansSerif ? { defaultFontFamily: { sansSerif } } : {}),
      // capturePage() fails here with "UnknownVizError", shown or offscreen;
      // offscreen rendering hands over frames through the
      // 'paint' event instead, which the screenshot check keeps.
      offscreen: CHECK === 'screenshot',
    },
  });
  if (CHECK === 'screenshot') window.webContents.on('paint', (_e, _dirty, image) => (lastFrame = image));
  // The settings window goes with it — to the tray or on quitting. Electron 44
  // already closes a child with its parent here (check:settings passes without
  // this line); it stays so that does not have to hold on every platform.
  window.on('close', () => settingsWindow?.close());
  window.on('focus', closeSettingsOnFocus);
  window.on('focus', lookForInstall);
  window.on('closed', () => (window = null));
  reportWindowState(window);
  const query: Record<string, string> = {};
  // The tray check drives the lifecycle from main; its renderer is the ordinary editor.
  if (CHECK && CHECK !== 'tray') query.check = CHECK;
  if (CHECK === 'screenshot' && process.env.DECKHAND_EDITOR_SELECT_KEY) query.selectKey = process.env.DECKHAND_EDITOR_SELECT_KEY;
  if (CHECK === 'screenshot' && process.env.DECKHAND_EDITOR_SELECT_DECK) query.selectDeck = process.env.DECKHAND_EDITOR_SELECT_DECK;
  if (CHECK === 'screenshot' && process.env.DECKHAND_EDITOR_SHOW_DECKS) query.showDecks = process.env.DECKHAND_EDITOR_SHOW_DECKS;
  if (CHECK === 'screenshot' && process.env.DECKHAND_EDITOR_SELECT_TAB) query.selectTab = process.env.DECKHAND_EDITOR_SELECT_TAB;
  if (CHECK === 'screenshot' && process.env.DECKHAND_EDITOR_OPEN) query.open = process.env.DECKHAND_EDITOR_OPEN;
  if (CHECK === 'screenshot' && process.env.DECKHAND_EDITOR_PAGE) query.page = process.env.DECKHAND_EDITOR_PAGE;
  if (CHECK === 'screenshot' && process.env.DECKHAND_EDITOR_SEARCH) query.search = process.env.DECKHAND_EDITOR_SEARCH;
  if (settingsShot) {
    query.view = 'settings';
    settingsWindow = window; // so the settings calls answer it
  }
  void window.loadFile(path.join(DIST, PAGE), { query });
}

// Write unsaved edits before quitting. Autosave waits 400 ms after the last
// edit, so an edit made just before closing would otherwise be lost.
let flushedBeforeQuit = false;
/** Set as any quit begins, and never cleared, since every quit begun is finished (below): a Relaunch still writing then starts nothing (Launcher.relaunch). */
let quitBegun = false;
app.on('before-quit', (event) => {
  quitBegun = true;
  if (flushedBeforeQuit || !store) return;
  event.preventDefault();
  flushedBeforeQuit = true;
  const current = store;
  void Promise.allSettled([current.flush(), preferences.flush()]).finally(() => {
    current.close();
    daemon.stop();
    // In a turn of its own. With nothing to write, this comes while Electron is
    // still inside the quit held above when that one came from a signal, and a
    // quit asked for then is dropped with it: the window closed and the editor
    // went to the tray instead (every time), a quit begun and never finished.
    setImmediate(() => app.quit());
  });
});

/**
 * What closing to the tray hands back: unsaved edits and
 * preferences are written, then config.json's watcher, the daemon socket and
 * the icon watchers are closed. A closed window runs no React cleanup, so the
 * icon watchers are closed here rather than left to the renderer.
 */
async function release(): Promise<void> {
  const current = store;
  store = null;
  await Promise.allSettled([current?.flush(), preferences.flush()]);
  current?.close();
  daemon.stop();
  folderWatcher.close();
  iconFiles.close();
}

let tray: LauncherTray = deadTray();

const launcher = new Launcher({
  acquire: async () => {
    await openStore();
    daemon.start();
  },
  release,
  createWindow: () => {
    createWindow();
    const created = window!;
    return {
      isDestroyed: () => created.isDestroyed(),
      isMinimized: () => created.isMinimized(),
      restore: () => created.restore(),
      show: () => created.show(),
      focus: () => created.focus(),
      onClosed: (listener) => created.on('closed', listener),
    };
  },
  closeToTray: async () => (await appSettings()).closeToTray,
  trayAlive: () => tray.alive(),
  quit: () => app.quit(),
  installChanged,
  restart: restartForNewInstall,
  save: saveForRelaunch,
  quitBegun: () => quitBegun,
});

if (IS_PRIMARY && USES_LAUNCHER) app.on('second-instance', () => void launcher.open().then(() => trayCheckReport('second-instance')));

app.whenReady().then(async () => {
  if (!IS_PRIMARY) return;
  handleIconScheme();
  registerIpc();
  if (USES_LAUNCHER) {
    tray = createTray({
      iconPath: path.join(import.meta.dirname, '../icons/tray.png'),
      open: () => void launcher.open(),
      // With the daemon not there, no deck is shown either: nothing to say but in the log.
      decksOff: () => {
        const path = socketPath();
        if (path !== null) turnOffVirtualDecks(path).catch((err: Error) => console.error(`[tray] the virtual decks could not be turned off: ${err.message}`));
      },
      quit: () => launcher.quit(),
    });
  }
  // The tray check counts the editors that start, to see a restart happen:
  // a relaunched editor is a new process the check did not spawn.
  if (CHECK === 'tray' && process.env.DECKHAND_CHECK_PID_FILE) appendFileSync(process.env.DECKHAND_CHECK_PID_FILE, `${process.pid}\n`);
  sansSerif = await deckSans();
  await launcher.open();
  if (CHECK === 'tray') startTrayCheck();
});

// The window closing is the launcher's to handle (to the tray, or quit), and
// the check modes quit through it too: with no tray, a closed window quits.
app.on('window-all-closed', () => undefined);

/**
 * The tray check (scripts/check-tray.mjs), driven over stdin one command per
 * line, reporting state on stdout as `DECKHAND_TRAY {json}`. The tray and its
 * menu are driven through their real handlers; the window is closed as a user
 * closing it would, so the same 'closed' path runs.
 */
function trayCheckReport(event: string, extra: Record<string, unknown> = {}): void {
  if (CHECK !== 'tray') return;
  const state = {
    ...launcher.state(),
    storeOpen: store !== null,
    daemonConnected: daemon.view().connected,
    trayAlive: tray.alive(),
    settingsOpen: settingsWindow !== null && !settingsWindow.isDestroyed(),
    windows: BrowserWindow.getAllWindows().length,
    // The editor window as main sees it, for the title bar check.
    maximised: window && !window.isDestroyed() ? window.isMaximized() : null,
  };
  console.log(`DECKHAND_TRAY ${JSON.stringify({ event, ...state, ...extra })}`);
}

function startTrayCheck(): void {
  trayCheckReport('ready', { menu: tray.handlers().menu.map((item) => item.label) });
  const commands = readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const [command, ...rest] = line.trim().split(' ');
    const handlers = tray.handlers();
    if (command === 'state') trayCheckReport('state');
    else if (command === 'close') window?.close();
    else if (command === 'click') handlers.click();
    else if (command === 'menu') handlers.menu.find((item) => item.label === rest.join(' '))?.click();
    else if (command === 'edit') trayCheckReport('edited', { result: store?.apply(JSON.parse(rest.join(' ')) as Edit) ?? null });
    else if (command === 'settings') openSettings();
    // A quit that does not come from the tray's menu.
    else if (command === 'app-quit') app.quit();
    // Relaunch, and another command while it is still writing (`dirty` says whether it was).
    else if (command === 'relaunch-then') {
      void launcher.relaunch();
      setImmediate(() => {
        trayCheckReport('relaunch-then', { dirty: store?.state().dirty ?? null });
        commands.emit('line', rest.join(' '));
      });
    }
    // Check windows are never shown, so never focused: these emit the events
    // the compositor would, to run what listens for them. A click from Settings
    // into the editor is 'click-editor'; 'focus-editor' is the editor's focus
    // alone, with no blur first.
    else if (command === 'click-editor') {
      if (settingsWindow && !settingsWindow.isDestroyed() && settingsWindow !== window) settingsWindow.emit('blur');
      window?.emit('focus');
    } else if (command === 'focus-editor') window?.emit('focus');
    // A key pressed in the settings window, as the desktop would give it: through the main process, then the page.
    else if (command === 'settings-key') {
      for (const type of ['keyDown', 'keyUp'] as const) settingsWindow?.webContents.sendInputEvent({ type, keyCode: rest[0] });
    }
    // Run script in a window's page, as a person clicking there would, and report what it returns.
    else if (command === 'editor-js' || command === 'settings-js') {
      const target = command === 'editor-js' ? window : settingsWindow;
      // Wrapped so a throw in the page reports its own message: executeJavaScript
      // gives every page exception as "Script failed to execute", which hid which
      // step of a run had stopped and why.
      const script = `(async () => { try { return { value: await (${rest.join(' ')}) }; } catch (e) { return { thrown: String((e && e.message) || e) }; } })()`;
      if (!target || target.isDestroyed()) trayCheckReport(command, { error: 'no such window' });
      else
        void target.webContents
          .executeJavaScript(script)
          .then((r: { value?: unknown; thrown?: string }) => trayCheckReport(command, r.thrown !== undefined ? { error: r.thrown } : { result: r.value }))
          .catch((err: unknown) => trayCheckReport(command, { error: err instanceof Error ? err.message : String(err) }));
    }
    // The editor's window as a PNG, or the settings window's, for looking at what a check drove (check:layout).
    else if (command === 'capture' || command === 'capture-settings') {
      const file = rest.join(' ');
      const target = command === 'capture' ? window : settingsWindow;
      if (!target || target.isDestroyed() || file === '') trayCheckReport('captured', { error: 'no window or no path' });
      else
        // Only the first capture of a hidden window ever resolves (stayHidden, invalidate() and background
        // throttling off did not change that, 2026-11-18): a check takes one per run.
        void target.webContents
          .capturePage()
          .then((image) => fs.writeFile(file, image.toPNG()).then(() => trayCheckReport('captured', { path: file, ...image.getSize() })))
          .catch((err: unknown) => trayCheckReport('captured', { error: String(err) }));
    }
  });
}
