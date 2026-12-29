import net from 'node:net';
import type { AppListing, AudioList, DecksResult, DiscordList, DiscordStatus, ObsAttempt, ObsList, ObsStatus, PairReply, PlaceNewReply, PlaceReply, ReloadResult, ScreensReply, StateSnapshot, StatusResult, SwitchResult, TwitchList, TwitchStatus, VtsList, VtsStatus } from '../../../src/control/protocol.js';
import type { ActionDef, ButtonDef } from '../../../src/types.js';
import type { DaemonView, ObsForm } from '../shared/bridge.js';

export type { DaemonView };

/**
 * The editor's connection to the daemon's control socket. Main process only.
 *
 * The editor is a config producer: it reads state and geometry,
 * shows previews, and never controls the daemon's lifecycle. Config reaches
 * the daemon only through config.json (config-store.ts), never this socket.
 *
 * - Subscribes to "state", "config" and "audio" events and keeps a view of
 *   the daemon: status, the geometry of connected decks (re-read when the set
 *   of connected decks changes), and the audio device lists the audio forms
 *   pick from. The daemon answers those from its cache, never by running
 *   pactl, so asking costs it nothing.
 * - Reconnects on its own when the daemon goes away (a restart, an update),
 *   retrying after 1 s, doubling to at most 10 s, while disconnected only.
 *   The daemon clears a connection's previews when it closes, so the editor
 *   re-sends whatever preview it wants after onChange reports connected.
 */

/** An error reply from the daemon, with its stable code (ErrorCode in src/control/server.ts). */
export class DaemonError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface DaemonClientOptions {
  /** From socketPath() in src/control/server.ts; null when $XDG_RUNTIME_DIR is not set. */
  socketPath: string | null;
  onChange?: (view: DaemonView) => void;
  replyTimeoutMs?: number;
  retryInitialMs?: number;
  retryMaxMs?: number;
}

interface Reply {
  id: unknown;
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string };
}

type Waiter = { resolve: (result: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout };

export class DaemonClient {
  private socket: net.Socket | null = null;
  private buffer = '';
  private nextId = 1;
  private waiting = new Map<number, Waiter>();
  private retryTimer: NodeJS.Timeout | null = null;
  private retryMs: number;
  private stopped = false;
  /** The reason from the latest socket error, reported by the 'close' that follows it. */
  private lastError: string | null = null;
  private reloadWaiters = new Set<{ since: string | null; resolve: (result: ReloadResult | null) => void; timer: NodeJS.Timeout }>();
  private current: DaemonView = { connected: false, problem: 'connecting…', status: null, decks: null, audio: null };

  private readonly socketPath: string | null;
  private readonly onChange: (view: DaemonView) => void;
  private readonly replyTimeoutMs: number;
  private readonly retryInitialMs: number;
  private readonly retryMaxMs: number;

  constructor(options: DaemonClientOptions) {
    this.socketPath = options.socketPath;
    this.onChange = options.onChange ?? (() => {});
    this.replyTimeoutMs = options.replyTimeoutMs ?? 10_000;
    this.retryInitialMs = options.retryInitialMs ?? 1000;
    this.retryMaxMs = options.retryMaxMs ?? 10_000;
    this.retryMs = this.retryInitialMs;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const socket = this.socket;
    this.socket = null; // before destroy(), so its 'close' is ignored as a stale socket's
    socket?.destroy();
    this.update({ connected: false, problem: 'disconnected', status: null, decks: null, audio: null, apps: null, obs: null, vts: null, twitch: null, discord: null });
  }

  view(): DaemonView {
    return this.current;
  }

  /** Show a button on a key without saving it. Resolves once the daemon has rendered it. */
  async previewSet(serial: string, key: string, button: ButtonDef): Promise<void> {
    await this.request('preview.set', { serial, key, button });
  }

  /** Clear one previewed key, or every preview on the deck. */
  async previewClear(serial: string, key?: string): Promise<void> {
    await this.request('preview.clear', key === undefined ? { serial } : { serial, key });
  }

  /** Make a profile active on the decks. */
  async switchProfile(to: string): Promise<SwitchResult> {
    return (await this.request('profile.switch', { to })) as SwitchResult;
  }

  /**
   * Show a page on one deck, by page ID. Uses action.run with a page action —
   * the socket has no page command, and this needs none. Like every socket action it gets "busy"
   * while another socket action runs.
   */
  /** The connected screens and touchscreens, for setting up a virtual deck (`screens`). */
  async screens(): Promise<ScreensReply> {
    return (await this.request('screens')) as ScreensReply;
  }

  /** On GNOME, the connectors of the screens touches may miss (`virtual.touchAstray`). */
  async touchAstray(): Promise<string[]> {
    return ((await this.request('virtual.touchAstray')) as { screens: string[] }).screens;
  }

  /** Play a clip before it is chosen (`sound.preview`), on the key's output and at its volume. */
  async previewSound(sound: { file: string; node?: string; label?: string; volume?: number }): Promise<void> {
    await this.request('sound.preview', sound);
  }

  async stopSoundPreview(): Promise<void> {
    await this.request('sound.preview', { stop: true });
  }

  /** Turn a virtual deck on or off (`virtual.power`). Whether it is on now. */
  async virtualPower(deck: string, on: boolean): Promise<boolean> {
    return ((await this.request('virtual.power', { deck, on })) as { on: boolean }).on;
  }

  /** Clear one key's failure mark (failure.clear). */
  async clearFailure(serial: string, profile: string, page: string, key: string): Promise<void> {
    await this.request('failure.clear', { serial, profile, page, key });
  }

  /** What a VTube Studio key's picker offers (vts.list): models, or one model's hotkeys or (loaded only) expressions. */
  async vtsList(kind: 'models' | 'hotkeys' | 'expressions', model?: string): Promise<VtsList> {
    return (await this.request('vts.list', kind === 'models' ? { kind } : { kind, model })) as VtsList;
  }

  /** Settings' Link: asks Twitch for a code; replies at once, and the code and how it goes arrive as "twitch" events. Cancelled if this connection closes. */
  async twitchLink(): Promise<TwitchStatus & { started: boolean }> {
    const reply = (await this.request('twitch.link')) as TwitchStatus & { started: boolean };
    const { started: _started, ...status } = reply;
    this.update({ twitch: status });
    return reply;
  }

  /** Settings' Cancel: stop linking. */
  async twitchCancel(): Promise<TwitchStatus> {
    const status = (await this.request('twitch.cancel')) as TwitchStatus;
    this.update({ twitch: status });
    return status;
  }

  /** Settings' Remove: forget the link, and end it at Twitch. `revoked`: Twitch confirmed ending it (null: nothing was linked). */
  async twitchRemove(): Promise<{ status: TwitchStatus; revoked: boolean | null }> {
    const { revoked, ...status } = (await this.request('twitch.remove')) as TwitchStatus & { revoked?: boolean | null };
    this.update({ twitch: status });
    return { status, revoked: revoked ?? null };
  }

  /** Twitch's categories matching a search (twitch.categories), for the Stream info picker. */
  async twitchCategories(query: string): Promise<TwitchList> {
    return (await this.request('twitch.categories', { query })) as TwitchList;
  }

  /** What a Discord key's picker offers (discord.list): servers, a server's voice channels, or the others in your voice channel. */
  async discordList(kind: 'guilds' | 'channels' | 'users', guild?: string): Promise<DiscordList> {
    return (await this.request('discord.list', kind === 'channels' ? { kind, guild } : { kind })) as DiscordList;
  }

  /** Settings' Connect: authorizes Deckhand in Discord; replies at once, and how it goes arrives as "discord" events. */
  async discordConnect(clientId: string): Promise<DiscordStatus & { started: boolean }> {
    const reply = (await this.request('discord.connect', { clientId })) as DiscordStatus & { started: boolean };
    const { started: _started, ...status } = reply;
    this.update({ discord: status });
    return reply;
  }

  /** Settings' Cancel: stops waiting for Discord's Authorize window. */
  async discordCancel(): Promise<DiscordStatus> {
    const status = (await this.request('discord.cancel')) as DiscordStatus;
    this.update({ discord: status });
    return status;
  }

  /** Settings' Remove: the authorization goes, revoked at Discord; no key is touched. */
  async discordRemove(): Promise<DiscordStatus & { revoked: boolean | null }> {
    const reply = (await this.request('discord.remove')) as DiscordStatus & { revoked: boolean | null };
    const { revoked: _revoked, ...status } = reply;
    this.update({ discord: status });
    return reply;
  }

  /** Settings' Connect: asks VTube Studio for access; replies at once, and how it goes arrives as "vts" events. */
  async vtsConnect(port?: number): Promise<VtsStatus & { started: boolean }> {
    const reply = (await this.request('vts.connect', port === undefined ? {} : { port })) as VtsStatus & { started: boolean };
    const { started: _started, ...status } = reply;
    this.update({ vts: status });
    return reply;
  }

  /** Settings' Remove: the saved token goes; no key is touched. */
  async vtsRemove(): Promise<VtsStatus> {
    const status = (await this.request('vts.remove')) as VtsStatus;
    this.update({ vts: status });
    return status;
  }

  /** What an OBS key's picker offers (obs.list): scenes, audio inputs, or one scene's sources. */
  async obsList(kind: 'scenes' | 'inputs' | 'sources', scene?: string): Promise<ObsList> {
    return (await this.request('obs.list', kind === 'sources' ? { kind, scene } : { kind })) as ObsList;
  }

  /** Settings' Test connection: the form's values, saved or not; changes nothing. */
  /** Whether this desktop offers idle notifications; null if the daemon cannot tell. */
  async idleAvailable(): Promise<boolean | null> {
    return ((await this.request('idle.available', {})) as { available: boolean | null }).available;
  }

  async obsTest(values: ObsForm): Promise<ObsAttempt> {
    return (await this.request('obs.test', { ...values })) as ObsAttempt;
  }

  /** Settings' Save: sets OBS up, then one attempt to connect, reported. */
  async obsSave(values: ObsForm): Promise<ObsStatus & { attempt: ObsAttempt }> {
    const saved = (await this.request('obs.credentials', { ...values })) as ObsStatus & { attempt: ObsAttempt };
    this.update({ obs: saved });
    return saved;
  }

  /** Settings' Remove: the saved connection goes; no key is touched. */
  async obsRemove(): Promise<ObsStatus> {
    const status = (await this.request('obs.remove')) as ObsStatus;
    this.update({ obs: status });
    return status;
  }

  async showPage(serial: string, page: string): Promise<void> {
    await this.request('action.run', { serial, action: { type: 'page', to: page } });
  }

  /**
   * Run an action on a deck as if one of its keys were pressed (action.run),
   * for Multi action's Test Run. Resolves when it has finished; keys it held
   * are released by the daemon. "busy" while another socket action runs.
   */
  async runAction(serial: string, action: ActionDef): Promise<void> {
    await this.request('action.run', { serial, action });
  }

  /** When the daemon last loaded config.json, or null if not known. */
  lastReloadAt(): string | null {
    return this.current.status?.config.lastReload.at ?? null;
  }

  /**
   * Resolve with the first config load reported after `since` (a lastReload
   * time read earlier), or null after `timeoutMs`. Read `since` before writing
   * the file, so a fast reload cannot be missed.
   */
  waitForReloadAfter(since: string | null, timeoutMs: number): Promise<ReloadResult | null> {
    const now = this.current.status?.config.lastReload;
    if (now && now.at !== since) return Promise.resolve(now);
    return new Promise((resolve) => {
      const waiter = {
        since,
        resolve: (result: ReloadResult | null) => {
          clearTimeout(waiter.timer);
          this.reloadWaiters.delete(waiter);
          resolve(result);
        },
        timer: setTimeout(() => waiter.resolve(null), timeoutMs),
      };
      this.reloadWaiters.add(waiter);
    });
  }

  private update(change: Partial<DaemonView>): void {
    this.current = { ...this.current, ...change };
    const reload = this.current.status?.config.lastReload;
    if (reload) {
      for (const waiter of [...this.reloadWaiters]) if (reload.at !== waiter.since) waiter.resolve(reload);
    }
    this.onChange(this.current);
  }

  private connect(): void {
    if (this.stopped) return;
    if (this.socketPath === null) {
      this.update({ connected: false, problem: 'the daemon socket is unavailable: $XDG_RUNTIME_DIR is not set', status: null, decks: null, audio: null, apps: null, obs: null, vts: null, twitch: null, discord: null });
      return; // nothing to retry: the path will not appear
    }
    const socket = net.connect(this.socketPath);
    this.socket = socket;
    this.buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => this.receive(socket, chunk));
    socket.once('connect', () => void this.handshake(socket));
    socket.on('error', (err: NodeJS.ErrnoException) => {
      if (socket !== this.socket) return;
      // Only the reason is recorded here. 'close' always follows 'error' and
      // is the one place that marks the client disconnected and drops the
      // daemon's state, so the view never says "disconnected" with stale state.
      this.lastError =
        err.code === 'ENOENT' || err.code === 'ECONNREFUSED'
          ? 'Deckhand is not running (check: systemctl --user status deckhand)'
          : `cannot reach the daemon: ${err.message}`;
    });
    socket.on('close', () => this.closed(socket));
  }

  private async handshake(socket: net.Socket): Promise<void> {
    try {
      // A subscribe replaces the set, and a daemon refuses one naming an event it does not know — whole: then without the newest, in turn.
      await this.request('subscribe', { events: ['state', 'config', 'audio', 'obs', 'vts', 'twitch', 'discord'] })
        .catch(() => this.request('subscribe', { events: ['state', 'config', 'audio', 'obs', 'vts', 'twitch'] }))
        .catch(() => this.request('subscribe', { events: ['state', 'config', 'audio', 'obs', 'vts'] }))
        .catch(() => this.request('subscribe', { events: ['state', 'config', 'audio', 'obs'] }));
      const status = (await this.request('status')) as StatusResult;
      const decks = (await this.request('decks')) as DecksResult;
      const audio = await this.readAudio();
      // A daemon from before OBS answers unknown_command: no OBS section, no gating.
      const obs = ((await this.request('obs.status').catch(() => null)) as ObsStatus | null) ?? null;
      // Likewise a daemon from before VTube Studio: no gating.
      const vts = ((await this.request('vts.status').catch(() => null)) as VtsStatus | null) ?? null;
      // And from before Twitch.
      const twitch = ((await this.request('twitch.status').catch(() => null)) as TwitchStatus | null) ?? null;
      // And from before Discord.
      const discord = ((await this.request('discord.status').catch(() => null)) as DiscordStatus | null) ?? null;
      if (socket !== this.socket) return;
      this.retryMs = this.retryInitialMs;
      this.update({ connected: true, problem: null, status, decks, audio, obs, vts, twitch, discord });
      // After, not during: listing the apps reads every desktop entry and
      // icon theme (about half a second on the Fedora laptop), and nothing
      // else waits for it.
      void this.refreshApps();
    } catch (err) {
      if (socket !== this.socket) return;
      this.update({ connected: false, problem: `the daemon did not answer: ${(err as Error).message}` });
      socket.destroy();
    }
  }

  private closed(socket: net.Socket): void {
    if (socket !== this.socket) return;
    this.socket = null;
    for (const waiter of this.waiting.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new DaemonError('closed', 'the connection to the daemon closed'));
    }
    this.waiting.clear();
    this.update({
      connected: false,
      problem: this.lastError ?? this.current.problem ?? 'the connection to the daemon closed',
      status: null,
      decks: null,
      audio: null,
      apps: null,
      obs: null,
      vts: null,
      twitch: null,
      discord: null,
    });
    this.lastError = null;
    if (this.stopped) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, this.retryMaxMs);
  }

  private request(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
    const socket = this.socket;
    if (!socket || socket.destroyed) return Promise.reject(new DaemonError('not_connected', 'not connected to the daemon'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new DaemonError('timeout', `no reply to "${cmd}" within ${this.replyTimeoutMs / 1000} s`));
      }, this.replyTimeoutMs);
      this.waiting.set(id, { resolve, reject, timer });
      // Never awaited: a slow daemon must not hold up the editor, and the
      // daemon drops a client that stops reading, not one that writes.
      socket.write(JSON.stringify(args === undefined ? { id, cmd } : { id, cmd, args }) + '\n');
    });
  }

  private receive(socket: net.Socket, chunk: string): void {
    if (socket !== this.socket) return;
    this.buffer += chunk;
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim() === '') continue;
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof message.event === 'string') {
        this.event(message.event, message.data);
        continue;
      }
      const reply = message as unknown as Reply;
      if (reply.id === null && reply.ok === false) {
        // Not tied to a request, e.g. too_many_connections before a close.
        this.update({ problem: `the daemon refused the connection: ${reply.error?.message ?? 'unknown reason'}` });
        continue;
      }
      const waiter = typeof reply.id === 'number' ? this.waiting.get(reply.id) : undefined;
      if (!waiter) continue;
      this.waiting.delete(reply.id as number);
      clearTimeout(waiter.timer);
      if (reply.ok) waiter.resolve(reply.result);
      else waiter.reject(new DaemonError(reply.error?.code ?? 'unknown', reply.error?.message ?? 'unknown error'));
    }
  }

  private event(name: string, data: unknown): void {
    const status = this.current.status;
    if (!status) return; // before the handshake finished; status will be fresh
    if (name === 'state') {
      const snapshot = data as StateSnapshot;
      this.update({ status: { ...status, activeProfile: snapshot.activeProfile, decks: snapshot.decks, previewingSound: snapshot.previewingSound, freeTouchscreens: snapshot.freeTouchscreens } });
      const connected = snapshot.decks.filter((d) => d.connected).map((d) => d.serial).sort().join(',');
      const known = (this.current.decks ?? []).map((d) => d.serial).sort().join(',');
      if (connected !== known || this.hasVirtualDeck()) void this.refreshDecks();
    } else if (name === 'config') {
      this.update({ status: { ...status, config: { ...status.config, lastReload: data as ReloadResult } } });
      if (this.hasVirtualDeck()) void this.refreshDecks();
    } else if (name === 'audio') {
      this.update({ audio: data as { sinks: AudioList; sources: AudioList } });
    } else if (name === 'obs') {
      this.update({ obs: data as ObsStatus });
    } else if (name === 'vts') {
      this.update({ vts: data as VtsStatus });
    } else if (name === 'twitch') {
      this.update({ twitch: data as TwitchStatus });
    } else if (name === 'discord') {
      this.update({ discord: data as DiscordStatus });
    }
  }

  /**
   * Both device lists, or null if the daemon has not read its audio state yet
   * (it answers "internal" then). The "audio" event fills them in later, when
   * the state first changes.
   */
  private async readAudio(): Promise<{ sinks: AudioList; sources: AudioList } | null> {
    try {
      const sinks = (await this.request('audio.sinks')) as AudioList;
      const sources = (await this.request('audio.sources')) as AudioList;
      return { sinks, sources };
    } catch (err) {
      if (err instanceof DaemonError && err.code === 'internal') return null;
      throw err;
    }
  }

  /** The daemon's app list, read afresh (it forgets its caches first). Left as it was if the request fails. */
  async refreshApps(): Promise<void> {
    try {
      const apps = (await this.request('apps')) as AppListing[];
      if (this.current.connected) this.update({ apps });
    } catch {
      // Not connected, or a daemon from before app keys: the App form says there is no list.
    }
  }

  /**
   * A virtual deck's controls change with its layout — a new size, another
   * profile's panel — while the set of decks stays the same, so with one
   * connected the geometry is read again on every state and config event. A
   * Stream Deck's never changes: without a virtual deck, nothing more is asked.
   */
  private hasVirtualDeck(): boolean {
    return (this.current.decks ?? []).some((d) => d.units === 'pixels');
  }

  private async refreshDecks(): Promise<void> {
    try {
      const decks = (await this.request('decks')) as DecksResult;
      if (this.current.connected) this.update({ decks });
    } catch {
      // A closed connection reconnects and re-reads decks in the handshake.
    }
  }
}

/**
 * Pair a screen with its touchscreen (`virtual.pair`): "Tap this screen" on
 * `output`, resolving with what was tapped. On a connection of its own, not
 * the client's: the daemon waits up to a minute for the tap, longer than a
 * reply may take, and **closing this connection is what cancels it** there —
 * so `signal` aborting ends it on both sides. `forPlaced`: only to know which
 * touchscreen it is, for the decks placed there.
 */
export function pairScreen(socketPath: string, output: string, signal: AbortSignal, forPlaced = false): Promise<PairReply> {
  return byHand<PairReply>(socketPath, 'virtual.pair', { output, ...(forPlaced ? { forPlaced } : {}) }, signal, 'Pairing');
}

/** Reposition… (`virtual.place`): resolves with where each deck moved was put, once Done is clicked on a screen. */
export function placeDecks(socketPath: string, signal: AbortSignal): Promise<PlaceReply> {
  return byHand<PlaceReply>(socketPath, 'virtual.place', {}, signal, 'Placing');
}

/** What a new deck is to be, to put it somewhere (`virtual.placeNew`): drawn out on the screen `output` is, or a grid put there. */
export interface NewDeckAsk {
  output: string;
  name: string;
  grid?: { columns: number; rows: number; key: number };
  texture?: string;
  showName?: boolean;
}

/** Add a virtual deck… (`virtual.placeNew`): resolves with where the new deck was put, once Place is clicked on a screen. */
export function placeNewDeck(socketPath: string, ask: NewDeckAsk, signal: AbortSignal): Promise<PlaceNewReply> {
  return byHand<PlaceNewReply>(socketPath, 'virtual.placeNew', { ...ask }, signal, 'Placing');
}

/** Every virtual deck that is on turned off (`virtual.power`), for the tray: on a connection of its own, as the editor may have no window and hold none. */
export function turnOffVirtualDecks(socketPath: string): Promise<{ decks: string[] }> {
  return byHand(socketPath, 'virtual.power', { on: false }, AbortSignal.timeout(5000), 'Turning off the virtual decks');
}

/**
 * On GNOME, a pairing's touchscreen mapping (`virtual.mapTouch`), once the
 * pairing is saved: its touches go to its deck's screen while the deck is off.
 * The daemon writes nothing away from GNOME.
 */
export function mapTouchscreen(socketPath: string, deck: string, output: string, touch: { vendor: string; product: string }, savedAt: number): Promise<{ mapped: boolean; says: string }> {
  return byHand(socketPath, 'virtual.mapTouch', { deck, output, touch: { vendor: touch.vendor, product: touch.product }, savedAt }, AbortSignal.timeout(15_000), 'Mapping the touchscreen');
}

/** The same for the decks placed on a screen, by its key, once its touchscreen was tapped: until none of them is there. */
export function mapScreenTouch(socketPath: string, screen: string, output: string, touch: { vendor: string; product: string }, savedAt: number): Promise<{ mapped: boolean; says: string }> {
  return byHand(socketPath, 'virtual.mapTouch', { screen, output, touch: { vendor: touch.vendor, product: touch.product }, savedAt }, AbortSignal.timeout(15_000), 'Mapping the touchscreen');
}

/** A pairing removed: on GNOME, its touchscreen's mapping put back as it was (`virtual.unmapTouch`). */
export function unmapTouchscreen(socketPath: string, deck: string): Promise<Record<string, never>> {
  return byHand(socketPath, 'virtual.unmapTouch', { deck }, AbortSignal.timeout(15_000), 'Putting back the touchscreen mapping');
}

/**
 * A request that waits for a person, however long they take, on a connection
 * of its own: closing it is how the daemon is told to give up.
 */
function byHand<T>(socketPath: string, cmd: string, args: Record<string, unknown>, signal: AbortSignal, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    let buffer = '';
    const done = (fn: () => void) => {
      signal.removeEventListener('abort', onAbort);
      socket.destroy();
      fn();
    };
    const onAbort = () => done(() => reject(new DaemonError('cancelled', `${what} was cancelled.`)));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort);
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(JSON.stringify({ id: 1, cmd, args }) + '\n'));
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const nl = buffer.indexOf('\n');
      if (nl < 0) return;
      let reply: { ok?: boolean; result?: T; error?: { code: string; message: string } };
      try {
        reply = JSON.parse(buffer.slice(0, nl));
      } catch {
        done(() => reject(new DaemonError('bad_reply', 'The daemon sent something that is not JSON.')));
        return;
      }
      done(() => (reply.ok && reply.result ? resolve(reply.result) : reject(new DaemonError(reply.error?.code ?? 'internal', reply.error?.message ?? `${what} failed.`))));
    });
    socket.on('error', (err) => done(() => reject(new DaemonError('not_connected', `Cannot reach the daemon: ${err.message}`))));
    socket.on('close', () => done(() => reject(new DaemonError('not_connected', 'The daemon closed the connection.'))));
  });
}
