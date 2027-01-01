import type { LayerName } from '../../../src/value-controls.js';
import type { AppearancePatch } from './edits.js';
/**
 * The API the preload script exposes to the renderer as `window.deckhand`,
 * and the state it carries. Types only, importing nothing that touches Node:
 * shared by main (which produces the state), the preload (which implements
 * the API) and the renderer (which calls it). The renderer has no Node and no
 * direct access to Electron.
 */
import type { ExportResult, ImportChoice, ImportResult, KeptConfigList } from './backup.js';
import type { AppSettings, DeckOption } from './settings.js';
import type { SleepSettingsPatch } from './edits.js';
import type { Defaults } from '../../../src/types.js';
import type { ImageRefusal } from '../../../src/image-limits.js';
import type { InstalledOver, UpdateState } from './updates.js';
import type { AppListing, AudioList, DecksResult, DiscordList, DiscordStatus, ObsAttempt, ObsList, ObsStatus, PairReply, PlaceNewReply, ScreensReply, StatusResult, TouchAstrayReply, TouchState, TwitchList, TwitchStatus, VtsList, VtsStatus } from '../../../src/control/protocol.js';
import type { ActionDef, ButtonDef, Config, PanelDef, TemplateDef } from '../../../src/types.js';
import type { ScreenSize } from '../../../src/panel-presets.js';
import type { ApplyResult, ButtonLocation, Edit, IconChoice } from './edits.js';
import type { PairIconField } from './icons.js';
import type { DeckPositions } from './deck-positions.js';
import type { GridChoice } from './grid-choice.js';
import type { Guides } from './layout-arrange.js';

/** config.json changed on disk while the editor had unsaved edits. */
/** `defaults.sleep`, as stored. */
export type SleepSettings = NonNullable<Defaults['sleep']>;

export interface Conflict {
  /** The file's text now. */
  fileText: string;
  /** Why that text cannot be used, if it is not a valid config. */
  fileError?: string;
}

/** The editor's copy of config.json (src/main/config-store.ts). */
export interface StoreState {
  config: Config;
  /** Accepted edits not yet written. */
  dirty: boolean;
  /** The file changed on disk while there were unsaved edits. Editing is blocked until resolved. */
  conflict: Conflict | null;
  /** The file on disk is not a valid config (and nothing is unsaved). Editing is blocked until it is fixed. */
  fileError: string | null;
  /** Saving would reformat the whole file; nothing is written until acknowledged. */
  reformatPending: boolean;
  /** The most recent write failure, cleared by a successful write. */
  saveError: string | null;
}

/** The store, or why config.json could not be opened at all (missing, invalid, a symlink). */
export type StoreView = { open: true; state: StoreState } | { open: false; error: string };

/** The editor's view of the daemon (src/main/daemon-client.ts). */
export interface DaemonView {
  connected: boolean;
  /** Why the editor is not connected, in words for the user; null when connected. */
  problem: string | null;
  status: StatusResult | null;
  /** Geometry of the connected decks. */
  decks: DecksResult | null;
  /**
   * The daemon's live device lists (`audio.sinks` / `audio.sources`, kept
   * current by the "audio" event), which the audio forms pick from — the
   * editor writes a node from here, never a match string, so the key keeps
   * pointing at the device the user chose. Absent
   * or null until the daemon has read its audio state.
   */
  audio?: { sinks: AudioList; sources: AudioList } | null;
  /**
   * The installed applications an app key can open (the daemon's `apps`),
   * each with its icon resolved — what the App form picks from and what the
   * grid draws on an app key with no icon. Read once per connection, and again
   * whenever the App form opens (refreshApps). Absent or null until read.
   */
  apps?: AppListing[] | null;
  /**
   * OBS: whether it is set up, and its connection (obs.status, kept current
   * by the "obs" event). Never a secret. What gates the library's OBS actions
   * and the not-set-up faces. Absent or null from a daemon without OBS.
   */
  obs?: ObsStatus | null;
  /**
   * VTube Studio: whether it is set up, its connection and model (vts.status,
   * kept current by the "vts" event). Never the token. Gates the library's
   * VTS actions and the not-set-up faces. Absent or null from a daemon
   * without VTube Studio.
   */
  vts?: VtsStatus | null;
  /**
   * Twitch: whether it is linked, as whom (twitch.status, kept current by the
   * "twitch" event). Never a token. Gates the library's Twitch actions and
   * the not-set-up faces. Absent or null from a daemon without Twitch.
   */
  twitch?: TwitchStatus | null;
  /**
   * Discord: whether it is set up, its connection, as whom (discord.status,
   * kept current by the "discord" event). Never a token. Gates the library's
   * Discord actions and the not-set-up faces. Absent or null from a daemon
   * without Discord.
   */
  discord?: DiscordStatus | null;
}

/**
 * Settings' OBS form, as sent to the daemon: a field left out is the saved
 * one (Test) or unchanged (Save); a password of null or "" removes it.
 */
export interface ObsForm {
  host?: string;
  port?: number;
  password?: string | null;
}

/** Save's answer: the status, and how its one attempt to connect went. */
export type ObsSaveResult = { ok: true; status: ObsStatus; attempt: ObsAttempt } | { ok: false; error: string };

/** Where to open the settings window: its top, or one section. */
export type SettingsSection = 'obs' | 'vts' | 'twitch' | 'discord';

export type DaemonResult = { ok: true } | { ok: false; code: string; error: string };

/** A KDE global shortcut a combo is bound to. `component` is the display name ("KWin"). */
export interface SystemShortcut {
  component: string;
  componentId: string;
}

/**
 * At most this many bookmarked folders. The row scrolls, so the cap is a
 * guard, not a limit anyone should meet.
 */
export const MAX_BOOKMARKS = 12;

/** At most this many remembered shown decks: a guard against a corrupt preferences file, not a limit. */
export const MAX_SHOWN_DECKS = 32;

/** A folder or image in the icon picker (src/main/icon-browser.ts). */
export interface IconFolderEntry {
  name: string;
  /** Absolute path. */
  path: string;
  /** As the config would store it: ~/... under the home directory. */
  configPath: string;
  /** Images only: the file's stamp, for the icon URL (src/main/icon-files.ts). */
  stamp?: string;
  /** Folders in a listing: how many folders and images it holds, for its tile. */
  items?: number;
  /** Bookmarks only: the folder is no longer there. */
  missing?: boolean;
}

export interface IconFolderListing {
  path: string;
  configPath: string;
  /** null at the file system root. */
  parent: string | null;
  folders: IconFolderEntry[];
  images: IconFolderEntry[];
}

export interface IconSearchMatch extends IconFolderEntry {
  /** Where the match lives, relative to the searched folder; "" for the folder itself. */
  folder: string;
}

export type IconFolderResult = { ok: true; listing: IconFolderListing } | { ok: false; error: string };
export type IconSearchResult =
  | { ok: true; matches: IconSearchMatch[]; truncated: boolean }
  | { ok: false; error: string }
  /** A newer search replaced this one before it finished. */
  | { ok: false; superseded: true };

export interface EditorSnapshot {
  store: StoreView;
  daemon: DaemonView;
}

/** What the renderer reports back in the shared-import check. */
export interface SharedImportReport {
  parseCombo: number[];
  /** A value typed with StateSnapshot from the daemon's src/control/protocol.ts. */
  protocolTypeUsed: string;
  error?: string;
}

/** What a title bar button asks of its window. Maximise is a toggle: it restores a maximised window. */
export type WindowAction = 'minimise' | 'maximise' | 'close';

/** What the title bar draws from: restore or maximise, and dimmed while another window is active. */
export interface WindowState {
  maximised: boolean;
  focused: boolean;
}

/** The config is kept as `backup` (a ~/ path) before the profile goes. */
export type DeleteProfileResult = { ok: true; backup: string | null } | { ok: false; error: string };

export interface DeckhandBridge {
  snapshot(): Promise<EditorSnapshot>;
  apply(edit: Edit): Promise<ApplyResult>;
  acknowledgeReformat(): Promise<void>;
  resolveConflict(choice: 'file' | 'mine'): Promise<void>;
  /** Try opening config.json again after it could not be opened. */
  reopenConfig(): Promise<StoreView>;
  /** Make a profile active on the decks. */
  switchProfile(to: string): Promise<DaemonResult>;
  /** Show a page on a deck, saving any unsaved edits first so a new page exists for the daemon. */
  showPage(serial: string, page: string): Promise<DaemonResult>;
  /** Clear a key's failure badge, on the deck and here: the inspector's Clear. */
  clearFailure(at: ButtonLocation): Promise<DaemonResult>;
  /** The KDE global shortcut a combo is bound to, or null — including when KDE's service is not there. */
  findSystemShortcut(combo: string): Promise<SystemShortcut | null>;
  previewSet(serial: string, key: string, button: ButtonDef): Promise<DaemonResult>;
  previewClear(serial: string, key?: string): Promise<DaemonResult>;
  /**
   * Multi action's Test Run: run the action on a deck now — but
   * refused, code "focused", while the editor's window has focus, so a test
   * never types into the editor itself.
   */
  testRun(serial: string, action: ActionDef): Promise<DaemonResult>;
  /** Play a clip before choosing it (Play sound's picker), on the key's output and at its volume; the daemon's `previewingSound` says when it ends. */
  previewSound(sound: { file: string; node?: string; label?: string; volume?: number }): Promise<DaemonResult>;
  stopSoundPreview(): Promise<DaemonResult>;
  /**
   * What an OBS key's picker offers, asked of OBS now (editor window only):
   * scenes, audio inputs, or one scene's sources. OBS not reachable is an
   * answer — the picker says "Start OBS to choose".
   */
  obsList(kind: 'scenes' | 'inputs' | 'sources', scene?: string): Promise<ObsList>;
  /**
   * What a VTube Studio key's picker offers, asked of VTS now (editor window
   * only): its models, or one model's hotkeys, by ID. VTS not reachable is an
   * answer — the picker says "Start VTube Studio to choose".
   */
  vtsList(kind: 'models' | 'hotkeys' | 'expressions', model?: string): Promise<VtsList>;
  /**
   * Twitch's categories matching a search, for the Stream info key's picker
   * (editor window only), asked through the daemon — which holds the token.
   * Not linked or not reachable is an answer, not an error.
   */
  twitchCategories(query: string): Promise<TwitchList>;
  /**
   * What a Discord key's picker offers, asked of Discord now (editor window
   * only): your servers, one server's voice channels, or the others in your
   * voice channel. Discord not reachable is an answer — "Start Discord to choose".
   */
  discordList(kind: 'guilds' | 'channels' | 'users', guild?: string): Promise<DiscordList>;
  /** Ask the daemon for its app list again; the answer arrives as the daemon view's `apps`. */
  refreshApps(): Promise<void>;

  /**
   * Which action-library sections are collapsed, by group name. Sections
   * default to expanded: collapsed by default would hide capabilities from
   * someone who does not know to look for them, which is the problem the
   * library exists to solve. Collapsing is a choice, never inherited. Editor preferences, never config.json.
   */
  collapsedLibrary(): Promise<string[]>;
  setCollapsedLibrary(groups: string[]): Promise<void>;

  /**
   * The decks shown in the editor, by serial, as last chosen in SHOW IN
   * EDITOR. Global, not per profile; editor preferences, never config.json.
   */
  shownDecks(): Promise<string[]>;
  setShownDecks(serials: string[]): Promise<void>;

  /**
   * Where each deck sits on the canvas, by serial, in key units
   * (shared/deck-positions). Global, not per profile; editor preferences,
   * never config.json. Set when a drag ends: every shown deck as drawn,
   * merged over the stored ones, so a deck never dragged stays where it was
   * seen.
   */
  deckPositions(): Promise<DeckPositions>;
  setDeckPositions(positions: DeckPositions): Promise<void>;
  /**
   * The grid last picked for a page of this virtual deck, by its key
   * (shared/grid-choice): New page preselects it. Editor preferences, never
   * config.json. Null when none has been picked.
   */
  lastGrid(serial: string): Promise<GridChoice | null>;
  setLastGrid(serial: string, choice: GridChoice): Promise<void>;
  /** Edit layout's Grid, its pitch, and Snap (shared/layout-arrange): remembered for every deck. Editor preferences, never config.json. */
  layoutGuides(): Promise<Guides>;
  setLayoutGuides(guides: Guides): Promise<void>;
  /** The decks locked in place on the canvas, by serial: their headers start no drag. Global; never config.json. */
  lockedDecks(): Promise<string[]>;
  setLockedDecks(serials: string[]): Promise<void>;

  /** Bookmarked icon folders, in order; missing ones are kept and marked (src/main/preferences.ts). */
  bookmarks(): Promise<IconFolderEntry[]>;
  /** Bookmark a folder (ignored when the list is full or it is already there); returns the list. */
  addBookmark(folder: string): Promise<IconFolderEntry[]>;
  removeBookmark(folder: string): Promise<IconFolderEntry[]>;

  /**
   * Watch exactly these icon paths (as the config stores them) and return
   * their stamps now; onIconStamps reports later changes. The renderer puts a
   * stamp in the icon URL so a file changed on disk is fetched again.
   */
  watchIconFiles(configPaths: string[]): Promise<Record<string, string>>;
  onIconStamps(callback: (stamps: Record<string, string>) => void): () => void;

  /** The icon picker's opening folder: the current icon's folder, a bookmark, Pictures, or home. */
  /** `kind` 'sound': Play sound's picker — sound files, the same bookmarks, no Built-in section. */
  iconStartFolder(currentIcon: string | null, kind?: 'icon' | 'sound'): Promise<string>;
  /** List a folder, and watch it: onIconFolderChanged reports changes until another folder is listed or stopIconWatch. */
  listIconFolder(folder: string, kind?: 'icon' | 'sound'): Promise<IconFolderResult>;
  stopIconWatch(): Promise<void>;
  /**
   * Whether an image file passes the file half of the image limits
   * (src/image-limits.ts): there, readable, an image in one of the five
   * formats, at most 10 MB. Null when it does; its pixel size is checked
   * where it is shown. A path as the config stores it.
   */
  checkImage(path: string): Promise<ImageRefusal | null>;
  /** Images below a folder whose name contains the query. A newer call supersedes an unfinished one. */
  searchIcons(folder: string, query: string, kind?: 'icon' | 'sound'): Promise<IconSearchResult>;
  /**
   * Set a key's icon to one of its three states — or, with `slot`,
   * one icon of its action's state pair — save, and once the daemon has
   * reloaded, clear the preview on that key — so the key shows the saved icon
   * and responds to presses again.
   */
  /** `slot`: the key's own icon (null), one of its state pair, or a slider's or dial's layer (`layer:thumb`). */
  commitIcon(at: ButtonLocation, icon: IconChoice, preview: { serial: string; key: string } | null, slot: PairIconField | `layer:${LayerName}` | null): Promise<ApplyResult>;
  onIconFolderChanged(callback: (folder: string) => void): () => void;
  /**
   * App settings, in the editor's preferences file. Both
   * windows can read them; only the settings window changes them, and every
   * change reaches both windows through onAppSettings.
   */
  appSettings(): Promise<AppSettings>;
  setAppSettings(patch: Partial<AppSettings>): Promise<AppSettings>;
  resetAppSettings(): Promise<AppSettings>;
  /** The decks the Default deck setting offers (settings window only). */
  settingsDecks(): Promise<DeckOption[]>;
  /**
   * Whether the daemon shows a desktop notification when a key needs the
   * person to do something — kept in config.json (the daemon reads it), not
   * with the app settings. Null when config.json is not open (settings window
   * only).
   */
  notifications(): Promise<boolean | null>;
  /** The installed version (the app directory's VERSION), or null in a checkout. Settings window only. */
  appVersion(): Promise<string | null>;
  /** Open the GitHub releases page in the browser. Settings window only; the URL is fixed in the main process. */
  openReleases(): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Whether a newer release exists, as the last check found (shared/updates.ts). Either window; null from anywhere else. */
  updateState(): Promise<UpdateState | null>;
  /** Whether another version was installed over the running editor, as last looked (main.ts lookForInstall). Either window; null from anywhere else. */
  installedOver(): Promise<InstalledOver>;
  /** Save, then restart the editor into the installed version. Resolves with whether edits that could not be saved held it. The editor's window only. */
  relaunch(): Promise<boolean>;
  /** Turn "Check for updates" on (asks now) or off; resolves with the state as it now is. Settings window only. */
  setUpdateCheck(on: boolean): Promise<UpdateState>;
  /** Open the newer release's page, as the check found it. Settings window only; the URL never comes from the page. */
  openUpdate(): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Copy the release's own update line. Nothing runs. */
  copyUpdateLine(): Promise<boolean>;
  /** "Not now": no pill until a newer version than this one. */
  hideUpdate(): Promise<void>;
  /** Turn them on or off; resolves with the setting as it now is. */
  setNotifications(on: boolean): Promise<boolean | null>;
  /** Built-in icons' size, percent of the key (config.json's defaults); null while config.json is not open. */
  builtinIconSize(): Promise<number | null>;
  /** Save it (null: the default). Settings › General's slider, on release. */
  setBuiltinIconSize(percent: number | null): Promise<number | null>;
  /** Settings › General › Appearance's config fields; null while config.json is not open. */
  appearance(): Promise<Appearance | null>;
  /** Each field given replaces the stored one (null: the default). Answers what is saved. */
  setAppearance(patch: AppearancePatch): Promise<Appearance | null>;
  /** The installed font families, asked of fontconfig each time (Settings only); never kept or watched. */
  systemFonts(): Promise<SystemFonts>;
  /** `defaults.labelSize`; null while config.json is not open. */
  labelSize(): Promise<number | null>;
  /** null, or the default, removes it. Answers what is saved. */
  setLabelSize(size: number | null): Promise<number | null>;
  /** `defaults.sleep`; null while config.json is not open. */
  sleepSettings(): Promise<SleepSettings | null>;
  /** Answers what is saved. */
  setSleepSettings(patch: SleepSettingsPatch): Promise<SleepSettings | null>;
  /** Whether this desktop offers idle notifications; null if that cannot be told now. */
  idleAvailable(): Promise<boolean | null>;
  /** Settings › Decks' virtual decks, and the profile a new one is added to (settings window only). */
  virtualDecks(): Promise<VirtualDecksView>;
  onVirtualDecks(callback: (view: VirtualDecksView) => void): () => void;
  /** The connected screens and touchscreens, from the daemon (`screens`). */
  virtualScreens(): Promise<{ ok: true; result: ScreensReply } | { ok: false; error: string }>;
  /** "Tap this screen" on a connector, waiting for the tap (`virtual.pair`); cancelPairing ends it. One at a time. */
  pairScreen(output: string): Promise<{ ok: true; result: PairReply } | { ok: false; code: string; error: string }>;
  cancelPairing(): Promise<void>;
  /**
   * On GNOME, the screens the tap is offered for, by connector. `screens`: one of them may be a touchscreen that GNOME cannot tell which
   * screen it is, so that a deck placed there is not touched. `again`: another screen was tapped for, and it may have been
   * meant for one of these. Both empty anywhere else.
   */
  touchAstray(): Promise<TouchAstrayReply>;
  /** The tap for a placed deck's screen, which then gets that touchscreen's touches; cancelPairing ends it. Nothing is paired. */
  setUpTouch(key: string): Promise<{ ok: true } | { ok: false; code: string; error: string }>;
  /** Why nothing done now could be saved, as a sentence to show; null if it could (settings window only). What adds, places or removes a virtual deck asks it itself, too. */
  whyNotSaved(): Promise<string | null>;
  /** Reposition…: every placed deck that is on can be put somewhere by hand, on the screens themselves, and is saved there. Answers when that is over; code `cancelled` on Esc. */
  placeDecks(): Promise<{ ok: true } | { ok: false; code: string; error: string }>;
  /**
   * Add a virtual deck…, on any screen: the deck put somewhere by hand, drawn out or as a grid, on the screens
   * themselves. Answers with where, once Place is clicked; nothing is saved. Code `cancelled` on Esc, Cancel and
   * cancelPlacing.
   */
  placeNewDeck(ask: { output: string; name: string; grid?: { columns: number; rows: number; key: number }; texture?: string; showName?: boolean }): Promise<{ ok: true; result: PlaceNewReply } | { ok: false; code: string; error: string }>;
  cancelPlacing(): Promise<void>;
  /**
   * Make the deck placed, and show it in the editor: in Edit layout, empty, with `blank`, and Settings closes, unless the
   * dialog has `more` to ask first. Answers with its key, and with what to say if it is made but not in config.json yet.
   */
  addPlacedDeck(edit: Extract<Edit, { kind: 'addPlacedDeck' }>, blank: boolean, more: boolean): Promise<{ ok: true; deck: string | null; notSaved?: string } | { ok: false; error: string }>;
  /** Remove… on a deck placed on a screen: it and its pages go, once a copy of the configuration is kept. `notSaved`: as addPlacedDeck's. */
  removePlacedDeck(key: string): Promise<{ ok: true; notSaved?: string } | { ok: false; error: string }>;
  /** A deck just added from Settings, to be shown in the editor (main window only). */
  onShowDeck(callback: (at: NewDeckAt) => void): () => void;
  /** Turn a virtual deck on or off, as a Virtual deck on/off key does (settings window only). */
  virtualPower(key: string, on: boolean): Promise<{ ok: true; on: boolean } | { ok: false; error: string }>;
  /** One of the virtual-deck edits (add, tap again, remove, a new size), from Settings › Decks. Any other edit is refused. `notSaved`: as addPlacedDeck's. */
  virtualDeckEdit(edit: Edit): Promise<{ ok: true; notSaved?: string } | { ok: false; error: string }>;
  /** A virtual deck's screen, to size a panel for it; null when it has no panel yet. Both windows. */
  virtualScreenSize(key: string): Promise<ScreenSize | null>;
  /**
   * Export the whole configuration as a .zip (settings window
   * only): with every icon file it names, or config only. Asks where to save.
   */
  exportConfig(includeIcons: boolean): Promise<ExportResult>;
  /**
   * Delete a profile, keeping a copy of config.json first: a delete can take
   * a deck's worth of keys with it, and the rolling backups can be up to 5
   * minutes old. The copy is `before-delete-<time>.json`, which the rolling
   * rotation never deletes; restore it from Settings. What it will change is
   * planProfileDeletion() (src/shared/profile-deletion.ts) — the same code
   * the delete itself runs.
   */
  deleteProfile(profile: string, pageName: string): Promise<DeleteProfileResult>;
  /** The configurations kept before an import, a profile delete or a placed deck's removal, newest first. */
  keptConfigs(): Promise<KeptConfigList>;
  /** Restore one: planned like any import, so the same review shows and the replaced config is kept. */
  restoreKeptConfig(file: string): Promise<ImportChoice>;
  /** Delete one. The only thing that removes a kept configuration. */
  deleteKeptConfig(file: string): Promise<{ ok: boolean; error?: string }>;
  /**
   * Choose an export or a config file and plan its import (settings window
   * only). Writes nothing: the review says what would happen.
   */
  chooseImport(): Promise<ImportChoice>;
  /** Carry out the import the review with this id described. */
  confirmImport(id: string): Promise<ImportResult>;
  cancelImport(id: string): Promise<void>;
  /** Open the settings window, or bring it forward (editor window only) — at a section, if given. */
  openSettings(section?: SettingsSection): Promise<void>;
  /** The settings window: called when it is asked to show a section (it is already open). */
  onSettingsSection(callback: (section: SettingsSection) => void): () => void;
  /** OBS's status, for the settings window; null with no daemon, or one without OBS. */
  obsStatus(): Promise<ObsStatus | null>;
  /** Called when OBS's status changes (settings window). */
  onObsStatus(callback: (status: ObsStatus | null) => void): () => void;
  /** Test connection with the form's values; changes nothing (settings window only). */
  obsTest(values: ObsForm): Promise<ObsAttempt | { ok: false; reason: 'daemon'; message: string }>;
  /** Save the form: sets OBS up, and tries once (settings window only). */
  obsSave(values: ObsForm): Promise<ObsSaveResult>;
  /** Remove OBS's saved connection; keys untouched (settings window only). */
  obsRemove(): Promise<{ ok: true; status: ObsStatus } | { ok: false; error: string }>;
  /** VTube Studio's status, for the settings window; null with no daemon, or one without VTube Studio. */
  vtsStatus(): Promise<VtsStatus | null>;
  /** Called when VTube Studio's status changes, Connect's progress included (settings window). */
  onVtsStatus(callback: (status: VtsStatus | null) => void): () => void;
  /** Connect: ask VTube Studio for access, looking at `port` first; how it goes arrives by onVtsStatus (settings window only). */
  vtsConnect(port?: number): Promise<{ ok: true; started: boolean; status: VtsStatus } | { ok: false; error: string }>;
  /** Remove VTube Studio's saved token; keys untouched (settings window only). */
  vtsRemove(): Promise<{ ok: true; status: VtsStatus } | { ok: false; error: string }>;
  /** Twitch: whether it is linked, as whom, and where linking is (twitch.status) — never a token. Null with no daemon. */
  twitchStatus(): Promise<TwitchStatus | null>;
  /** Every change to it, the code to show while linking included. Returns an unsubscribe. */
  onTwitchStatus(callback: (status: TwitchStatus | null) => void): () => void;
  /** Link: ask Twitch for a code; the code and how it goes arrive by onTwitchStatus (settings window only). */
  twitchLink(): Promise<{ ok: true; started: boolean; status: TwitchStatus } | { ok: false; error: string }>;
  /** Cancel linking (settings window only). */
  twitchCancel(): Promise<{ ok: true; status: TwitchStatus } | { ok: false; error: string }>;
  /** Remove the link, and end it at Twitch (settings window only). `revoked`: Twitch confirmed ending it. */
  twitchRemove(): Promise<{ ok: true; status: TwitchStatus; revoked: boolean | null } | { ok: false; error: string }>;
  /** Discord: set up or not, connected or not, as whom, and where Connect is (discord.status) — never a token. Null with no daemon. */
  discordStatus(): Promise<DiscordStatus | null>;
  /** Every change to it, Connect's progress included. Returns an unsubscribe. */
  onDiscordStatus(callback: (status: DiscordStatus | null) => void): () => void;
  /** Connect: authorize Deckhand in Discord with this Application ID; how it goes arrives by onDiscordStatus (settings window only). */
  discordConnect(clientId: string): Promise<{ ok: true; started: boolean; status: DiscordStatus } | { ok: false; error: string }>;
  /** Cancel: stop waiting for Discord's Authorize window (settings window only). */
  discordCancel(): Promise<{ ok: true; status: DiscordStatus } | { ok: false; error: string }>;
  /** Remove the authorization, and revoke it at Discord (settings window only). `revoked`: Discord accepted the revoke. */
  discordRemove(): Promise<{ ok: true; status: DiscordStatus; revoked: boolean | null } | { ok: false; error: string }>;
  /** Open the kept backups' folder in the file manager (settings window only). */
  openKeptFolder(): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Show one kept backup, by its file name, in the file manager (settings window only). */
  showKeptFile(file: string): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Open twitch.tv/activate with the code being shown filled in. The URL is the daemon's, checked in the main process (settings window only). */
  twitchOpenActivate(): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Close the settings window: its Done button (settings window only). */
  closeSettings(): Promise<void>;
  onAppSettings(callback: (settings: AppSettings) => void): () => void;
  /** Each change of the update check's state (settings window). */
  onUpdateState(callback: (state: UpdateState) => void): () => void;
  /** Each change of installedOver (both windows). */
  onInstalledOver(callback: (state: InstalledOver) => void): () => void;

  /**
   * The window's own title bar: both windows are frameless, so
   * the page asks the main process to minimise, maximise or close the window
   * it is in. The settings window may only close.
   */
  windowControl(action: WindowAction): Promise<void>;
  /** Read once when the bar mounts: a reload is not a maximise or focus event. */
  windowState(): Promise<WindowState>;
  /** Called when the window is maximised or restored, focused or left. */
  onWindowState(callback: (state: WindowState) => void): () => void;

  /** Called on every store change; returns a function that stops the calls. */
  onStore(callback: (view: StoreView) => void): () => void;
  /** Called on every daemon view change; returns a function that stops the calls. */
  onDaemon(callback: (view: DaemonView) => void): () => void;

  /** Checks only (scripts/check-*.mjs): report a result to the main process, which prints it and quits. */
  reportCheck(name: string, report: unknown): void;
}

/** A virtual deck, as Settings › Decks lists it. */
export interface VirtualDeckRow {
  /** Its key under "decks": what recognises its screen (src/screens.ts). */
  key: string;
  /** Its name, or the screen's when it has none. */
  label: string;
  /** The connector it is shown on now, or, while it is not shown, the one it was set up on: where Tap again pairs it. */
  output: string;
  connected: boolean;
  /** Turned off (a Virtual deck on/off key, or here): not connected, on purpose, until turned on. */
  off: boolean;
  /** A placed deck not shown because a virtual deck that is on fills its screen. */
  inUse: boolean;
  /** Whether its touch works, and if not why (control/protocol.ts TouchState); null when not connected. */
  touch: TouchState | null;
  paired: boolean;
  /** A deck placed on a screen it does not fill, rather than a touchscreen. */
  placed: boolean;
  /** What its screen is called; null for a touchscreen, which is named for it. */
  screen: string | null;
  /** A placed deck's outside, in its screen's own units; a touchscreen's size. Null when not known. */
  size: { width: number; height: number } | null;
  /** What goes with a placed deck when it is removed: its pages and their keys, in every profile. */
  pages: number;
  keys: number;
}

/** A deck just added from Settings: its first page, and whether that starts empty in Edit layout. */
export interface NewDeckAt {
  serial: string;
  profile: string;
  page: string;
  blank: boolean;
}

export interface VirtualDecksView {
  decks: VirtualDeckRow[];
  /** The person's own background textures, and the saved templates: what a new deck's first page can start with. */
  textures: string[];
  templates: TemplateDef[];
  /**
   * Screens that were virtual decks and were removed, whose layout in the
   * active profile is kept, by key: set up again, they use it as it is, and no
   * size is asked.
   */
  keptLayouts: string[];
  /** Where a new virtual deck gets its layout: the profile the decks show now. */
  activeProfile: { id: string; name: string } | null;
  /** The daemon's: another number, and touchAstray is asked again. */
  touchVersion: number;
}

/** Settings › General › Appearance as saved in config.json: each the stored value, or null for the default. */
export interface Appearance {
  labelFont: string | null;
  touchFeedback: boolean;
  /** `defaults.background`, the default button colour; null: the built-in default. */
  keyColor: string | null;
}

export interface SystemFonts {
  /** Whether fontconfig could be asked at all (fc-list). */
  available: boolean;
  /** One per family, A to Z. */
  families: string[];
  /** What Deckhand's default, sans-serif, resolves to here; null if fc-match could not say. */
  defaultName: string | null;
}
