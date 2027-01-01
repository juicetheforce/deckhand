/**
 * Shared pieces for scripts/smoke-socket.mjs: fake decks, a daemon-shaped
 * setup (Profiles, sessions, a control server on a scratch socket, wired the
 * way src/index.ts wires them), and a socket client.
 *
 * Set DECKHAND_INPUT_BIN before importing this file if the input helper
 * should be the fake one: src/input.js reads it when first imported.
 */
import { promises as fs, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Never the desktop's own D-Bus buses: its lock state would stop a virtual deck's touches, or lock a Stream Deck (no-live-buses.mjs).
import './no-live-buses.mjs';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Never the machine's own udev (src/services/hotplug.ts): a real device plugged or unplugged during a run would ask
// a scan, and fail a check by timing alone. Set before the daemon is imported or started.
process.env.DECKHAND_UDEVADM ??= path.join(REPO, 'scripts/test/fake-udevadm.mjs');

// The daemon's state directory holds the rolling backups and credentials.json
// (OBS's password). A script that has not chosen one gets a scratch directory,
// never the real ~/.local/state/deckhand: the editor asks obs.status on every
// connection, so a screenshot or a check would otherwise read — and a Save
// write — the real credentials. Read by dist/backups.js when first imported.
if (!process.env.DECKHAND_STATE_DIR) {
  const scratchState = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-state-'));
  process.env.DECKHAND_STATE_DIR = scratchState;
  process.on('exit', () => rmSync(scratchState, { recursive: true, force: true }));
}
const dist = (file) => path.join(REPO, 'dist', file);

export const { DeckSession } = await import(dist('deck.js'));
export const { hidDevice } = await import(dist('drivers/hid.js'));
export const { Profiles } = await import(dist('profiles.js'));
export const { KeyFailures } = await import(dist('key-failures.js'));
export const { validateConfig } = await import(dist('config.js'));
export const server = await import(dist('control/server.js'));
export const commands = await import(dist('control/commands.js'));
const obsService = await import(dist('services/obs.js'));
const vtsService = await import(dist('services/vts.js'));
const twitchService = await import(dist('services/twitch.js'));
const discordService = await import(dist('services/discord.js'));
const virtualPower = await import(dist('services/virtual-power.js'));
const soundService = await import(dist('services/sounds.js'));

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failures = 0;
export function check(name, condition, detail = '') {
  console.log(`  ${condition ? 'ok  ' : 'FAIL'} ${name}${!condition && detail ? ` — ${detail}` : ''}`);
  if (!condition) failures++;
}
export const failureCount = () => failures;

/** A scratch directory short enough for a socket path (Linux allows 107 bytes). */
export async function scratchDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'dh-'));
}

/** A fake deck with a grid of LCD keys, recording what is written to each key. */
export class FakeDeck {
  constructor({ columns = 8, rows = 4, pixels = 96, model = 'xl', productName = 'Fake XL' } = {}) {
    this.MODEL = model;
    this.PRODUCT_NAME = productName;
    this.CONTROLS = Array.from({ length: columns * rows }, (_, i) => ({
      type: 'button', index: i, hidIndex: i, row: Math.floor(i / columns), column: i % columns,
      feedbackType: 'lcd', pixelSize: { width: pixels, height: pixels },
    }));
    this.handlers = {};
    this.writes = new Map();
    this.images = new Map();
    this.brightness = null;
  }
  on(event, callback) { this.handlers[event] = callback; }
  press(index) { this.handlers.down?.({ type: 'button', index }); }
  release(index) { this.handlers.up?.({ type: 'button', index }); }
  async fillKeyBuffer(index, buffer) {
    this.writes.set(index, (this.writes.get(index) ?? 0) + 1);
    this.images.set(index, buffer);
  }
  async clearPanel() {}
  async setBrightness(value) { this.brightness = value; }
  async close() {}
}

/**
 * A daemon-shaped setup around a config. extraDeps fills in or overrides
 * ControlDeps (releaseSocketKeys, audioState) for tests that need them.
 *
 * options.obsDemand: as src/index.ts's syncServiceDemand, tell the OBS
 * service whenever a shown page has an OBS key, and what those keys name, so
 * OBS connects as it does in the real daemon (the demo). Off by default: the
 * checks drive the OBS service themselves.
 */
export async function startDaemon(directory, config, extraDeps = {}, options = {}) {
  const socket = path.join(directory, 'c.sock');
  const state = { config: validateConfig(structuredClone(config)), lastReload: { ok: true, at: 'start' } };
  const profiles = new Profiles(state.config);
  const failures = new KeyFailures();
  const sessions = new Map();
  const unattached = new Map();
  let events = null;
  const syncObsDemand = () => {
    if (!options.obsDemand) return;
    const shown = [...sessions.values()].flatMap((s) => s.shownActions('obs.'));
    const named = (v) => typeof v === 'string' && v !== '';
    const inputs = [...new Set(shown.filter((a) => a.type === 'obs.mute' && named(a.input)).map((a) => a.input))];
    const items = shown.filter((a) => a.type === 'obs.source' && named(a.scene) && named(a.source)).map((a) => ({ scene: a.scene, source: a.source }));
    obsService.setWanted(shown.length > 0, { inputs, items });
  };
  const stateChanged = () => {
    syncObsDemand();
    events?.state();
  };
  profiles.setChangeListener(stateChanged);

  const deps = {
    sessions,
    profiles: () => profiles,
    configPath: '/test/config.json',
    lastReload: () => state.lastReload,
    backups: () => ({ dir: '/test/backups', count: 0, newest: null }),
    unattachedDecks: () => unattached,
    releaseSocketKeys: async () => [],
    audioState: () => null,
    ...extraDeps,
  };
  const control = new server.ControlServer(commands.createHandlers(deps));
  events = commands.eventNotifiers(control, deps);
  // As src/index.ts: OBS's status reaches subscribers as the "obs" event.
  const stopObs = obsService.subscribe(() => {
    // With obsDemand, as src/index.ts: the OBS keys' faces follow OBS's state.
    if (options.obsDemand) {
      for (const s of sessions.values()) s.invalidateByType(['obs.stream', 'obs.record', 'obs.recordPause', 'obs.scene', 'obs.mute', 'obs.source']);
    }
    events.obs();
  });
  // As src/index.ts: VTube Studio's status reaches subscribers as the "vts" event.
  const stopVts = vtsService.subscribe(() => events.vts());
  // And Twitch's, as the "twitch" event.
  const stopTwitch = twitchService.subscribe(() => events.twitch());
  // And Discord's, as the "discord" event.
  const stopDiscord = discordService.subscribe(() => events.discord());
  // As src/index.ts: the config's virtual decks can be turned off, which "state" says.
  // (No scan here: a check attaches its decks itself.)
  virtualPower.setKnownDecks(() => new Set(Object.entries(state.config.decks ?? {}).filter(([, d]) => d.virtual).map(([id]) => id)));
  const stopPower = virtualPower.subscribe(() => events.state());
  // As src/index.ts: the editor's preview of a clip is in "state" while it plays.
  let previewWas = null;
  const stopSounds = soundService.subscribe(() => {
    if (soundService.previewing() === previewWas) return;
    previewWas = soundService.previewing();
    events.state();
  });
  if (!(await control.start(socket))) throw new Error('control server did not start');

  async function attach(serial, fake) {
    return attachDevice(serial, hidDevice(fake, serial));
  }

  /** A device as a driver opens it — a virtual deck through the real virtual driver and its fake helper, say. */
  async function attachDevice(serial, device) {
    const id = profiles.chooseProfileFor(serial);
    const session = new DeckSession(device, {
      serial: serial,
      hardware: state.config.decks?.[serial] ?? {},
      layout: profiles.layoutFor(id, serial),
      defaults: {},
      switchProfile: async (ref) => { await profiles.switchTo(ref, sessions); },
      onStateChange: stateChanged,
      failures,
      profileOf: () => profiles.shownProfileFor(serial) ?? id,
    });
    await session.start();
    sessions.set(serial, session);
    profiles.markShown(serial, id);
    stateChanged();
    return session;
  }

  async function stop() {
    if (options.obsDemand) obsService.setWanted(false);
    stopObs();
    stopVts();
    stopTwitch();
    stopDiscord();
    stopPower();
    stopSounds();
    soundService.stopAll();
    await control.stop();
    for (const session of sessions.values()) await session.close();
  }

  return { socket, control, events, profiles, failures, sessions, unattached, state, deps, attach, attachDevice, stop };
}

/**
 * Reload config.json into a startDaemon() daemon whenever it changes, the way
 * src/index.ts reload() does and **in the same order**: record the reload,
 * drop the failure marks of edited keys, apply it to the decks, then announce
 * it with the `config` event. The editor
 * clears a preview on that event, so the order is what stops a key flashing
 * its old icon. This is the one copy the checks share; keep
 * it in step with reload().
 *
 * `applyDelayMs` holds the apply back, so a check sees what depends on the
 * order every run rather than by luck. `settleTouch`: GNOME's touchscreen
 * mappings follow the config too, as they do there; off, because it would hide
 * an editor that no longer asks for that itself (check:virtual, check:repair).
 * `onReload(ok)` is told after each reload, good or refused. Import only after DECKHAND_CONFIG_DIR is set:
 * dist/config.js reads it when first imported. Returns stop().
 */
export async function reloadLikeTheDaemon(daemon, { applyDelayMs = 0, onReload = () => undefined, settleTouch = false } = {}) {
  const { CONFIG_PATH, loadConfig, watchConfig } = await import(dist('config.js'));
  const touchMap = await import(dist('services/gnome-touch-map.js'));
  return watchConfig(async () => {
    try {
      const readAt = await fs.stat(CONFIG_PATH).then((st) => st.mtimeMs, () => Date.now());
      const { config } = await loadConfig();
      daemon.state.config = config;
      daemon.state.lastReload = { ok: true, at: new Date().toISOString() };
      if (settleTouch) void touchMap.settle(touchMap.pairedTouchscreens(config), readAt);
      if (daemon.failures.prune(config)) daemon.events.state();
      if (applyDelayMs > 0) await sleep(applyDelayMs);
      await daemon.profiles.applyReload(config, daemon.sessions);
      daemon.events.config();
      onReload(true);
    } catch (err) {
      daemon.state.lastReload = { ok: false, at: new Date().toISOString(), error: err.message };
      daemon.events.config();
      onReload(false);
    }
  });
}

let nextRequestId = 1;

/** A socket client: request() resolves with the reply; events collects events. */
export async function connect(socketPath) {
  const socket = net.connect(socketPath);
  const replies = new Map();
  const events = [];
  const lines = [];
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('error', () => undefined);
  socket.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const message = JSON.parse(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      lines.push(message);
      if (message.event) events.push(message);
      else replies.get(message.id)?.(message);
    }
  });
  const closed = new Promise((resolve) => socket.on('close', resolve));
  // A refused or missing socket rejects: swallowed, it left the caller
  // waiting for a connect that would never come, and hung the whole suite.
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  return {
    socket,
    events,
    lines,
    closed,
    request(cmd, args) {
      const id = nextRequestId++;
      return new Promise((resolve) => {
        replies.set(id, resolve);
        socket.write(JSON.stringify({ id, cmd, args }) + '\n');
      });
    },
    write(text) { socket.write(text); },
    close() { socket.destroy(); },
  };
}
