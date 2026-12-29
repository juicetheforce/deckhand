import { promises as fs } from 'node:fs';
import { CONFIG_VERSION } from './icon-fit.js';
import { ConfigBackups } from './backups.js';
import { CONFIG_PATH, configMissing, loadConfig, retryConfigWatch, watchConfig, writeNewConfig } from './config.js';
import { createHandlers, eventNotifiers, type ControlDeps } from './control/commands.js';
import type { ReloadResult } from './control/protocol.js';
import { ControlServer, socketPath } from './control/server.js';
import { DeckSession } from './deck.js';
import type { DeckDriver, FoundDevice } from './devices.js';
import { hidDriver, printHidDecks } from './drivers/hid.js';
import { createVirtualDriver } from './drivers/virtual.js';
import type { DeckGeometry } from './geometry.js';
import { input, INPUT_BIN } from './input.js';
import { Profiles } from './profiles.js';
import { clearRenderCache } from './render.js';
import { sleep } from './sleep.js';
import * as idleService from './services/idle.js';
import { DIM_TO } from './config-common.js';
import * as audioService from './services/audio.js';
import { retryMonitor } from './services/hotplug.js';
import * as mprisService from './services/mpris.js';
import * as notifications from './services/notifications.js';
import * as sessionLock from './services/session-lock.js';
import * as soundService from './services/sounds.js';
import * as virtualPower from './services/virtual-power.js';
import * as touchMap from './services/gnome-touch-map.js';
import * as discordService from './services/discord.js';
import * as obsService from './services/obs.js';
import * as twitchService from './services/twitch.js';
import * as vtsService from './services/vts.js';
import { KeyFailures } from './key-failures.js';
import type { ActionDef, Config } from './types.js';

/**
 * Decks are found by udev hotplug events (services/hotplug.ts). This poll is
 * only the safety net for a missed event or a missing udevadm. At a 3 s
 * interval it measured ~0.65% of one core at rest (about 20 ms of CPU per
 * scan), so it runs once a minute.
 */
const SAFETY_SCAN_INTERVAL_MS = 60000;

/**
 * Where decks come from (src/devices.ts): Stream Decks, and virtual decks on
 * the screens the config names. A scan reconciles against every driver's
 * list, and nothing else here asks which kind of deck it has.
 */
const virtualDriver = createVirtualDriver(() => config);
const drivers: DeckDriver[] = [hidDriver, virtualDriver];

const sessions = new Map<string, DeckSession>();

/** From the config: on every load, and when a deck comes or goes, since idle dimming runs only with a Stream Deck attached. */
function applySleepSettings(from: Config): void {
  const settings = from.defaults?.sleep;
  const dimAfter = settings?.dimAfter ?? 0;
  const sleepAfter = settings?.sleepAfter ?? 0;
  sleep.setOnLock(settings?.onLock !== false);
  // A deck woken while idle stays lit as long as the desktop's shortest timeout.
  const shortest = dimAfter > 0 && sleepAfter > 0 ? Math.min(dimAfter, sleepAfter) : dimAfter || sleepAfter;
  sleep.setIdleSettings(settings?.dimTo ?? DIM_TO.default, shortest * 1000);
  idleService.configure(dimAfter, sleepAfter, [...sessions.values()].some((s) => s.followsDesktop()));
}

let watchingLock = false;
/** Sleep on lock follows logind while any deck is attached, or about to be (src/sleep.ts). Events only. */
function syncLockWatch(starting = false): void {
  const want = starting || sessions.size > 0;
  if (want === watchingLock) return;
  watchingLock = want;
  if (want) sessionLock.acquire();
  else sessionLock.release();
}
let config: Config | null = null;
/** The file text of the running config: what a rolling backup saves when a reload replaces it. */
let configText = '';
const backups = new ConfigBackups();
/** Created with the first config; updated on every reload. */
let profiles: Profiles | null = null;
let shuttingDown = false;
/** Reported by the control socket's "status" and "config" event. */
let lastReload: ReloadResult = { ok: true, at: new Date().toISOString() };
/** " @ 96px", " @ 144×112px", or ", no screens": for the attach line. */
function screenSize(geometry: DeckGeometry): string {
  if (geometry.iconSize === null) return ', no screens';
  return geometry.iconHeight !== null && geometry.iconHeight !== geometry.iconSize ? ` @ ${geometry.iconSize}×${geometry.iconHeight}px` : ` @ ${geometry.iconSize}px`;
}

/**
 * Connected decks with no layout in any profile, and their geometry. attach()
 * opens such a deck, finds nothing to show, and closes it again — reading its
 * controls on the way, so the control socket can describe a deck the config
 * has never mentioned without holding it open.
 */
const unattached = new Map<string, DeckGeometry>();
/**
 * Set by reload(), consumed by the next scan(): that one scan re-opens every
 * deck in `unattached` to see whether the new config covers it. Without it a
 * scan leaves them alone, which is what stops the safety-net poll opening an
 * unconfigured deck once a minute for ever.
 *
 * Skipping `unattached` unconditionally is the obvious fix and is wrong: a
 * deck that has just been given a layout would then be skipped by the very
 * scan the reload runs to pick it up, and stay dark until it was replugged.
 */
let reevaluateUnattached = false;
let control: ControlServer | null = null;
/** Event notifications for the control socket; null until it exists, so calls before then do nothing. */
let events: ReturnType<typeof eventNotifiers> | null = null;
/**
 * After anything that can change what a deck shows — a page, a profile, a
 * layout, a deck attached or gone — and after a reload: OBS and VTube Studio
 * are connected only while a shown page has one of their keys
 * (services/obs.ts, services/vts.ts). **Discord is the one exception**:
 * connected while the profile the decks show has a Discord key on any page
 * (services/discord.ts; its handshake is slow). A scan of the keys; no
 * timer.
 */
const syncServiceDemand = () => {
  const shown = [...sessions.values()].flatMap((s) => s.shownActions('obs.'));
  obsService.setWanted(shown.length > 0, obsNeedsOf(shown));
  vtsService.setWanted(
    [...sessions.values()].some((s) => s.shows('vts.')),
    [...sessions.values()].some((s) => s.shows('vts.expression')),
  );
  const discordKeys = [...sessions.values()].flatMap((s) => s.layoutActions('discord.'));
  discordService.setWanted(
    discordKeys.length > 0,
    discordKeys.some((a) => a.type === 'discord.userVolume'),
  );
};

/** What the shown OBS keys name: Mute keys' inputs, Source keys' scene items. */
function obsNeedsOf(actions: ActionDef[]): obsService.ObsNeeds {
  const named = (v: unknown): v is string => typeof v === 'string' && v !== '';
  const inputs = new Set<string>();
  const items = new Map<string, { scene: string; source: string }>();
  for (const a of actions) {
    if (a.type === 'obs.mute' && named(a.input)) inputs.add(a.input);
    if (a.type === 'obs.source' && named(a.scene) && named(a.source)) items.set(obsService.itemKey(a.scene, a.source), { scene: a.scene, source: a.source });
  }
  return { inputs: [...inputs], items: [...items.values()] };
}

const notifyState = () => {
  syncServiceDemand();
  events?.state();
};
/** Keys whose last press failed, for every deck, kept across unplugging (src/key-failures.ts). */
const keyFailures = new KeyFailures();

/**
 * Where a virtual deck turned off was — its profile and page — so turning it
 * on brings it back there (services/virtual-power.ts). Kept until it is on
 * again; memory only, as the off state is.
 */
const resumeAt = new Map<string, { profile: string; page: string }>();
/** The touchscreens no deck is paired with, as last told of. */
let freeTouchscreens = 0;

/** Every driver's devices, as one list. A driver whose listing fails is logged and left out of this scan. */
async function listDevices(): Promise<FoundDevice[] | null> {
  const found: FoundDevice[] = [];
  for (const driver of drivers) {
    try {
      found.push(...(await driver.list()));
    } catch (err) {
      console.error(`[main] device scan failed (${driver.name}): ${(err as Error).message}`);
      return null;
    }
  }
  return found;
}

/**
 * The starter button: the Deckhand logo (the editor action's built-in
 * default), and pressing it opens the editor. A deck with nothing on it looks
 * dead and the install looks failed; this key shows it is alive and leads to
 * setting it up. It sends no keystrokes: the first starter, M1's Shift+D test
 * key, typed a capital D into whatever had focus, mid-game or in chat.
 */
const STARTER_BUTTON = { action: { type: 'editor' } };

/**
 * The configuration written when there is no deck to key one by: valid, and
 * empty. One profile, no layouts, no decks — `validateConfig` asks only for a
 * profiles object with at least one profile whose `layouts` is an object, and
 * an empty `layouts` satisfies it.
 *
 * A function rather than a constant so no caller can mutate a shared object.
 */
function emptyConfig(): Config {
  return {
    decks: {},
    profiles: { default: { name: 'Default', layouts: {} } },
    startProfile: 'default',
  };
}

/**
 * First run: no config.json exists. Write one keyed by the decks connected
 * right now — one profile, with the starter button on key 0 of each deck — so
 * the daemon starts lit rather than exiting. Returns false if there was
 * nothing to write.
 *
 * **With no deck connected the daemon still starts.** Installing before
 * plugging the hardware in is what anyone does who installs first and
 * connects later, and exiting here made systemd restart-loop and the
 * installer roll the whole install back (measured). An empty configuration
 * is written instead, and a deck plugged in afterwards arrives through the
 * same udev path as any other hotplug: no profile has a layout for it, so it
 * lands in `unattached`, where the editor can see it and configure it.
 */
async function bootstrapConfig(): Promise<boolean> {
  const devices = (await listDevices()) ?? [];
  if (devices.length === 0) {
    console.log('[main] no config.json and no Stream Decks connected — starting on an empty configuration');
    console.log('[main] plug a deck in and add it in the editor; the daemon picks it up without a restart');
    await writeNewConfig(emptyConfig());
    return true;
  }

  const decks: NonNullable<Config['decks']> = {};
  const layouts: Config['profiles'][string]['layouts'] = {};

  for (const found of devices) {
    // Opened the same way attach() opens it, so the config key matches.
    const device = await found.open();
    if (!device) continue;
    try {
      const serial = device.id;
      // The starter key goes on the first key, in reading order: "0" on a
      // Stream Deck, as it always was.
      const first = device.geometry.keys[0]?.id ?? '0';
      // No `name`: with none set the editor and logs show the model name, which
      // stays right if the library's naming improves. Writing one here would
      // freeze the library's name, which is ambiguous for some models: it
      // calls both the Original and the Original V2 "Stream Deck".
      decks[serial] = {};
      layouts[serial] = {
        startPage: 'main',
        pages: {
          main: {
            buttons: { [first]: structuredClone(STARTER_BUTTON) },
          },
        },
      };
      console.log(`[main] bootstrap: ${device.geometry.productName} (${serial})`);
    } finally {
      await device.close().catch(() => undefined);
    }
  }

  if (Object.keys(layouts).length === 0) {
    console.error('[main] bootstrap: no deck could be read — nothing written');
    return false;
  }

  const starter: Config = {
    // Written in today's format: nothing for the editor to convert (icon-fit.ts).
    version: CONFIG_VERSION,
    decks,
    profiles: { default: { name: 'Default', layouts } },
    startProfile: 'default',
  };
  await writeNewConfig(starter);
  console.log(`[main] wrote starter config to ${CONFIG_PATH}`);
  return true;
}

async function attach(found: FoundDevice): Promise<void> {
  const device = await found.open();
  if (!device) return;
  const serial = device.id;

  if (sessions.has(serial)) {
    await device.close().catch(() => undefined);
    return;
  }

  // Before a Stream Deck is lit, or a key of it can be pressed: the session may be locked already (src/sleep.ts).
  // And before its layout is chosen, so a reload that lands meanwhile counts.
  if (!device.dimsInSoftware) {
    syncLockWatch(true);
    await sessionLock.answered();
  }

  const profileId = profiles?.chooseProfileFor(serial) ?? null;
  if (!config || !profiles || profileId === null) {
    // "not in config" is matched by scripts/install.sh; keep the phrase.
    console.warn(
      `[main] deck ${serial} (${device.geometry.model}) is connected but not in config — ` +
        `no profile has a layout for it; add one under a profile's "layouts" to use it`,
    );
    unattached.set(serial, device.geometry);
    syncLockWatch();
    notifyState();
    await device.close().catch(() => undefined);
    return;
  }

  // A const copy: TypeScript does not carry the null check above into the
  // switchProfile callback, because the module-level variable could change.
  // It never does after main() sets it.
  const profileState = profiles;
  const hardware = config.decks?.[serial] ?? {};
  // A virtual deck turned back on: the page it was on, if it shows the same profile.
  const resume = resumeAt.get(serial);
  resumeAt.delete(serial);
  const session = new DeckSession(device, {
    serial,
    hardware,
    layout: profileState.layoutFor(profileId, serial),
    defaults: config.defaults ?? {},
    switchProfile: async (ref) => {
      await profileState.switchTo(ref, sessions);
    },
    onStateChange: notifyState,
    // A key that needs the person to do something says so on the desktop too,
    // unless notifications are off in the config (read now, so a reload counts).
    onActionNeeded: (failure) => {
      if (config?.notifications === false) return;
      const deck = config?.decks?.[serial]?.name ?? device.geometry.productName;
      // A label of several lines is one line in a notification's title.
      const key = failure.label?.split('\n').join(' ') ?? failure.keyName;
      void notifications.notify(failure.slot, `${deck}: ${key}`, failure.message);
    },
    onFailureCleared: (slot) => notifications.forget(slot),
    failures: keyFailures,
    // Recorded as shown only once the deck has started (below), so until then
    // it is the profile it was attached with.
    profileOf: () => profileState.shownProfileFor(serial) ?? profileId,
    page: resume?.profile === profileId ? resume.page : undefined,
  });

  try {
    await session.start();
  } catch (err) {
    console.error(`[main] failed to start deck ${serial}: ${(err as Error).message}`);
    await session.close();
    syncLockWatch();
    return;
  }

  sessions.set(serial, session);
  syncLockWatch();
  if (config) applySleepSettings(config);
  unattached.delete(serial);
  profileState.markShown(serial, profileId);
  notifyState();
  console.log(
    `[main] attached ${hardware.name ?? session.model} (${serial}) — ` +
      `${session.keyCount} keys${screenSize(session.geometry)}, profile "${profileId}"`,
  );
}

/**
 * Reconcile open sessions with connected decks: close sessions for decks that
 * are gone, attach decks that are new. Called on a hotplug event, on config
 * reload, at startup, and by the safety-net poll — always through
 * requestScan(), never directly.
 */
async function scan(): Promise<void> {
  if (shuttingDown) return;
  // Read and cleared here, not at the end: a reload that lands while this scan
  // is running sets it again, and requestScan() then runs one more scan for it.
  const reevaluate = reevaluateUnattached;
  reevaluateUnattached = false;
  const devices = await listDevices();
  if (devices === null) return;
  // The editor asks again which screens touches may miss (virtual.touchAstray).
  const free = virtualDriver.freeTouchscreens();
  if (free !== freeTouchscreens) {
    freeTouchscreens = free;
    notifyState();
  }

  const seen = new Set(devices.map((d) => d.id).filter((id): id is string => id !== undefined));

  for (const serial of unattached.keys()) {
    if (!seen.has(serial)) {
      unattached.delete(serial);
      notifyState();
    }
  }

  for (const [serial, session] of sessions) {
    if (!seen.has(serial)) {
      if (virtualPower.isOff(serial)) {
        resumeAt.set(serial, { profile: profiles?.shownProfileFor(serial) ?? '', page: session.currentPage() });
        console.log(`[main] virtual deck ${serial} closed: it is turned off`);
      } else if (virtualDriver.inUse(serial)) {
        console.log(`[main] virtual deck ${serial} closed: its screen is in use by a virtual deck that fills it`);
      } else {
        console.log(`[main] deck ${serial} disconnected`);
      }
      await session.close();
      sessions.delete(serial);
      syncLockWatch();
      if (config) applySleepSettings(config);
      notifyState();
    }
  }

  for (const device of devices) {
    const serial = device.id;
    if (serial && sessions.has(serial)) continue;
    // Already known to have no layout: opening it again would read the same
    // serial, log the same warning and close it again, every 60 s for ever
    // (measured: two decks, two journal lines a minute at rest). Only a config
    // change can make it attachable, so only a reload's scan looks again. A deck that is unplugged meanwhile leaves
    // `unattached` in the loop above, so replugging it is picked up as normal.
    // An enumeration entry with no serial cannot be matched and is opened as
    // before: the serial is optional in the library's types.
    if (serial && !reevaluate && unattached.has(serial)) continue;
    await attach(device);
  }
}

let scanRunning = false;
let scanQueued = false;

/**
 * Run scan(), never two at once. Scans start from several places (a
 * hotplug event can land during the safety-net poll or a reload), and two
 * overlapping scans could both open the same new deck before either records
 * its session. A request that arrives mid-scan runs one more scan afterwards.
 */
async function requestScan(): Promise<void> {
  if (scanRunning) {
    scanQueued = true;
    return;
  }
  scanRunning = true;
  try {
    do {
      scanQueued = false;
      await scan();
    } while (scanQueued);
  } finally {
    scanRunning = false;
  }
}

/** When config.json was last written, read before reading it (services/gnome-touch-map.ts's settle); now, if it cannot be read. */
async function configWrittenAt(): Promise<number> {
  return (await fs.stat(CONFIG_PATH).then((st) => st.mtimeMs, () => Date.now()));
}

async function reload(): Promise<void> {
  try {
    const readAt = await configWrittenAt();
    const { config: next, text } = await loadConfig();
    // Not awaited: saving a backup must not delay the decks picking up the
    // new config. Backups queue among themselves and never throw.
    void backups.afterGoodReload(configText, text);
    config = next;
    twitchService.setClientId(next.twitch?.clientId);
    configText = text;
    lastReload = { ok: true, at: new Date().toISOString() };
    clearRenderCache();
    applySleepSettings(next);
    virtualPower.forgetMissing();
    // On GNOME, a pairing gone from the config, however it went, has its touchscreen mapping put back.
    void touchMap.settle(touchMap.pairedTouchscreens(next), readAt);
    // An edited key is not the key that failed: its mark goes before the decks
    // redraw with the new layout.
    if (keyFailures.prune(next)) notifyState();

    const applyStarted = Date.now();
    await profiles?.applyReload(next, sessions);
    // A reload that kept the page can still add or remove an OBS key on it.
    syncServiceDemand();
    // Announced only once every deck has the new layout. The editor takes this
    // event as "saved and on the decks" and clears its preview on it. Sent
    // before applyReload, a cleared key would be redrawn from the old layout
    // and flash its old icon until its deck's turn came.
    // Tests mirror this order: scripts/test/control-harness.mjs
    // reloadLikeTheDaemon().
    events?.config();
    console.log(`[main] config reloaded, on ${sessions.size} deck(s) in ${Date.now() - applyStarted} ms`);
    // Picks up decks that were connected but previously unconfigured — and
    // only this scan does, which is why the flag is set rather than scan()
    // looking at `unattached` every time. It also catches the reverse:
    // applyReload() closes the session of a deck the new config no longer
    // covers, and this scan puts it back in `unattached` where the editor can
    // still see it.
    reevaluateUnattached = true;
    await requestScan();
  } catch (err) {
    // Keep running on the last good config — a typo while editing should
    // not take your deck down mid-game.
    lastReload = { ok: false, at: new Date().toISOString(), error: (err as Error).message };
    events?.config();
    console.error(`[main] config reload failed, keeping previous: ${(err as Error).message}`);
  }
}

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[main] ${signal}, shutting down`);
  await control?.stop();
  for (const session of sessions.values()) await session.close();
  sessions.clear();
  // The soundboard's players are the daemon's children; a daemon run in a
  // terminal would otherwise leave them playing after it.
  soundService.stopAll();
  input.stop();
  mprisService.disconnect();
  process.exit(0);
}

async function main(): Promise<void> {
  if (process.argv.includes('--list') || process.argv.includes('--decks')) {
    await printHidDecks();
    return;
  }

  console.log(`[main] deckhand starting`);
  console.log(`[main] config: ${CONFIG_PATH}`);
  console.log(`[main] input helper: ${INPUT_BIN}`);

  if (await configMissing()) {
    try {
      if (!(await bootstrapConfig())) process.exit(1);
    } catch (err) {
      console.error(`[main] bootstrap failed: ${(err as Error).message}`);
      process.exit(1);
    }
  }

  let configReadAt = Date.now();
  try {
    configReadAt = await configWrittenAt();
    ({ config, text: configText } = await loadConfig());
    applySleepSettings(config);
    twitchService.setClientId(config.twitch?.clientId);
  } catch (err) {
    console.error(`[main] cannot load config: ${(err as Error).message}`);
    process.exit(1);
  }
  console.log(`[main] config backups: ${backups.dir}`);
  void backups.init();
  profiles = new Profiles(config);
  profiles.setChangeListener(notifyState);
  console.log(`[main] starting on profile "${profiles.activeProfile()}"`);

  input.start();

  const stopWatching = watchConfig(() => void reload());

  const stopAudio = audioService.subscribe(() => {
    sessions.forEach((s) => s.invalidateByType(['audio.sink', 'audio.cycle', 'audio.source', 'audio.micMute', 'audio.volume', 'audio.mute']));
    events?.audio();
  });
  // A virtual deck turned on or off: the scan closes or opens it, and every
  // key that shows its state is redrawn (services/virtual-power.ts).
  virtualPower.setKnownDecks(() => new Set(Object.entries(config?.decks ?? {}).filter(([, d]) => d.virtual).map(([id]) => id)));
  // Off stays off across a restart: read before the first scan opens anything.
  virtualPower.load();
  virtualPower.forgetMissing();
  // On GNOME, a touchscreen mapping whose pairing went while the daemon was not running is put back (services/gnome-touch-map.ts).
  void touchMap.settle(touchMap.pairedTouchscreens(config), configReadAt);
  const stopPower = virtualPower.subscribe((deck) => {
    console.log(virtualPower.isOff(deck) ? `[main] virtual deck ${deck} turned off: its screen and touchscreen go back to the desktop` : `[main] virtual deck ${deck} turned on`);
    void requestScan();
    sessions.forEach((s) => s.invalidateByType(['virtual.power']));
    events?.state();
  });
  // A sound key's face follows its player starting and ending (services/sounds.ts).
  // And the editor's preview of a clip is in "state" while it plays.
  let previewWas: string | null = null;
  const stopSounds = soundService.subscribe(() => {
    sessions.forEach((s) => s.invalidateByType(['sound.play']));
    const previewing = soundService.previewing();
    if (previewing !== previewWas) {
      previewWas = previewing;
      events?.state();
    }
  });
  const stopMpris = mprisService.subscribe(() =>
    sessions.forEach((s) => s.invalidateByType(['media.control', 'media.info'])),
  );
  const stopObs = obsService.subscribe(() => {
    sessions.forEach((s) => s.invalidateByType(['obs.stream', 'obs.record', 'obs.recordPause', 'obs.scene', 'obs.mute', 'obs.source']));
    events?.obs();
  });
  const stopVts = vtsService.subscribe(() => {
    sessions.forEach((s) => s.invalidateByType(['vts.hotkey', 'vts.model', 'vts.expression']));
    events?.vts();
  });
  const stopDiscord = discordService.subscribe(() => {
    sessions.forEach((s) => s.invalidateByType(['discord.mute', 'discord.deafen', 'discord.inputMode', 'discord.join', 'discord.leave', 'discord.userVolume']));
    events?.discord();
  });
  const stopTwitch = twitchService.subscribe(() => {
    sessions.forEach((s) => s.invalidateByType(['twitch.chat', 'twitch.marker', 'twitch.clip', 'twitch.streamInfo']));
    events?.twitch();
  });
  // A saved link is validated now and hourly after (Twitch's rule): the one
  // recurring timer Twitch has, and only while it is linked (ARCHITECTURE).
  void twitchService.start();

  const stopWatchers = drivers.flatMap((driver) =>
    driver.watch
      ? [
          driver.watch((why) => {
            console.log(`[hotplug] ${why}, rescanning`);
            void requestScan();
          }),
        ]
      : [],
  );

  await requestScan();
  // The same tick retries a lost session bus (mpris.ts retryLostBus), an
  // OBS, a VTube Studio or a Discord that was not there while a key wanted it
  // (obs.ts, vts.ts, discord.ts retry), logind for the decks' lock state
  // (session-lock.ts), and whatever has failed its one quick retry
  // (recovery.ts: the input helper, pactl subscribe, udevadm monitor, the
  // config watch), so none needs a timer of its own; each does nothing while
  // there is nothing to retry.
  const scanner = setInterval(() => {
    void requestScan();
    mprisService.retryLostBus();
    obsService.retry();
    vtsService.retry();
    discordService.retry();
    sessionLock.retry();
    input.retry();
    audioService.retrySubscribe();
    retryMonitor();
    retryConfigWatch();
    idleService.retry();
  }, SAFETY_SCAN_INTERVAL_MS);
  // A virtual deck's touch state is in the socket's "state": a lock or an
  // unlock changes it.
  const stopLock = sessionLock.onLockChange(() => events?.state());

  // After the decks, and not awaited by anything they need: the socket must
  // never be able to hold up or take down the decks.
  const controlPath = socketPath();
  if (controlPath === null) {
    console.error('[control] XDG_RUNTIME_DIR is not set; no control socket');
  } else {
    const deps: ControlDeps = {
      sessions,
      profiles: () => profiles,
      configPath: CONFIG_PATH,
      lastReload: () => lastReload,
      backups: () => backups.status(),
      unattachedDecks: () => unattached,
      releaseSocketKeys: () => input.releaseAllHeldBy('socket'),
      audioState: () => audioService.cachedState(),
      virtual: virtualDriver,
    };
    control = new ControlServer(createHandlers(deps));
    events = eventNotifiers(control, deps);
    void control.start(controlPath);
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      clearInterval(scanner);
      stopLock();
      for (const stop of stopWatchers) stop();
      stopWatching();
      stopAudio();
      stopPower();
      stopSounds();
      stopMpris();
      stopObs();
      obsService.setWanted(false);
      stopVts();
      vtsService.setWanted(false);
      stopDiscord();
      discordService.setWanted(false);
      stopTwitch();
      twitchService.stop();
      void shutdown(signal);
    });
  }

  process.on('uncaughtException', (err) => {
    console.error(`[main] uncaught: ${err.stack ?? err.message}`);
  });
  process.on('unhandledRejection', (reason) => {
    console.error(`[main] unhandled rejection: ${String(reason)}`);
  });
}

void main();
