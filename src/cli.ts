import net from 'node:net';
import type { AppListing, AudioList, DecksResult, DiscordStatus, StatusResult, SwitchResult, TwitchStatus, VtsList, VtsStatus } from './control/protocol.js';
import { socketPath } from './control/server.js';

/**
 * deckhand — command-line client for the daemon's control socket
 * Installed as ~/.local/bin/deckhand by
 * scripts/install.sh, as a wrapper that runs this file.
 *
 * It only talks to the socket; it never touches the decks, the config file or
 * the service. Exit codes: 0 success, 1 the daemon answered with an error,
 * 2 usage error, 3 the daemon could not be reached or did not answer.
 */

/** A virtual deck's touch state (control/protocol.ts TouchState), as `status` says it. */
const TOUCH_WORDS: Record<string, string> = {
  ready: 'ready',
  'not-paired': 'needs pairing with its touchscreen on this computer (Tap again in Settings › Decks)',
  missing: 'its touchscreen is not connected',
  opening: 'opening its touchscreen',
  failed: 'touch is not available: its touchscreen could not be opened (Tap again in Settings › Decks restores access; the journal says why)',
  locked: 'off while the session is locked',
  inactive: 'off while another session is active',
  unknown: 'off: the lock state cannot be read',
};

const USAGE = `usage: deckhand <command> [--json]

  status                              what the daemon is doing
  decks                               connected decks and their keys
  profile <id or name>                switch the active profile
  repaint [serial]                    repaint one deck, or all
  virtual on|off|toggle <deck>        turn a virtual deck's panel on or off, by its
                                        key in "decks" (as status lists it); off gives
                                        its screen and touchscreen back to the desktop
  virtual off                         turn every virtual deck off
  run [--deck <serial>] '<action>'    run an action without saving it, e.g.
                                        deckhand run '{"type":"hotkey","keys":"ctrl+1"}'
  sinks                               audio outputs you can pick
  sources                             audio inputs you can pick
  apps                                installed applications an app key can open
  obs                                 OBS: connected or not, streaming, recording
  obs password                        set OBS's WebSocket password, read from stdin
                                        (OBS: Tools > WebSocket Server Settings)
  obs port <port>                     set OBS's WebSocket port, if not 4455
  vts                                 VTube Studio: connected or not, set up or not
  vts connect [port]                  ask VTube Studio for access, and wait for the
                                        answer in its window (port: if not 8001)
  vts hotkeys                         every model's hotkeys, each as a vts.hotkey action
  vts remove                          forget VTube Studio's access
  twitch                              Twitch: linked or not, as whom, what it allows
  twitch link                         link a Twitch account: prints a code to approve at
                                        twitch.tv/activate, and waits (Ctrl+C cancels)
  twitch remove                       forget the Twitch link, and end it at Twitch
  discord                             Discord: set up or not, connected or not, as whom
  discord remove                      forget Discord's authorization, and revoke it at Discord
  watch                               print state, config and audio events until Ctrl+C
  raw '<request>'                     send one request as JSON and print the reply

  --json   print the daemon's reply as JSON instead of text`;

/** How long to wait for a reply. "run" may hold keys or type text, so it gets longer. */
const REPLY_TIMEOUT_MS = 10_000;
const RUN_REPLY_TIMEOUT_MS = 60_000;

class CliExit extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

interface Reply {
  id: unknown;
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string };
}

/** One connection to the daemon, sending requests and matching replies by id. */
class Client {
  private socket: net.Socket;
  private buffer = '';
  private nextId = 1;
  private waiting = new Map<unknown, (reply: Reply) => void>();
  onEvent: (message: { event: string; data: unknown }) => void = () => undefined;
  private closedWith: CliExit | null = null;

  private constructor(socket: net.Socket) {
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => this.receive(chunk));
    socket.on('close', () => {
      this.closedWith ??= new CliExit(3, 'the daemon closed the connection');
      for (const resolve of this.waiting.values()) resolve({ id: null, ok: false, error: { code: 'closed', message: this.closedWith.message } });
      this.waiting.clear();
    });
  }

  static connect(path: string): Promise<Client> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(path);
      socket.once('connect', () => resolve(new Client(socket)));
      socket.once('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') {
          reject(new CliExit(3, `Deckhand is not running (nothing listening on ${path}).\nCheck with: systemctl --user status deckhand`));
        } else {
          reject(new CliExit(3, `cannot connect to ${path}: ${err.message}`));
        }
      });
    });
  }

  private receive(chunk: string): void {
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
        this.onEvent(message as { event: string; data: unknown });
        continue;
      }
      const resolve = this.waiting.get(message.id);
      if (resolve) {
        this.waiting.delete(message.id);
        resolve(message as unknown as Reply);
      } else if (message.id === null && message.ok === false) {
        // An error the daemon could not tie to a request, e.g. too_many_connections.
        const error = message.error as Reply['error'];
        this.closedWith = new CliExit(3, `the daemon refused the connection: ${error?.message ?? 'unknown reason'}`);
      }
    }
  }

  /** Send a request; resolves with the reply, or rejects if none comes in time. */
  request(cmd: string, args: Record<string, unknown> = {}, timeoutMs = REPLY_TIMEOUT_MS): Promise<Reply> {
    return this.send({ cmd, args }, timeoutMs);
  }

  /** Send a request object as given, adding an id if it has none. */
  send(request: Record<string, unknown>, timeoutMs = REPLY_TIMEOUT_MS): Promise<Reply> {
    const id = request.id ?? `cli-${this.nextId++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new CliExit(3, `no reply from the daemon within ${timeoutMs / 1000} s`));
      }, timeoutMs);
      this.waiting.set(id, (reply) => {
        clearTimeout(timer);
        if (reply.error?.code === 'closed') reject(this.closedWith ?? new CliExit(3, reply.error.message));
        else resolve(reply);
      });
      this.socket.write(JSON.stringify({ ...request, id }) + '\n');
    });
  }

  close(): void {
    this.socket.end();
  }
}

/** The result of a successful reply; an error reply becomes exit code 1. */
function resultOf<T>(reply: Reply): T {
  if (!reply.ok) throw new CliExit(1, `error (${reply.error?.code}): ${reply.error?.message}`);
  return reply.result as T;
}

function parseJsonArgument(text: string | undefined, what: string): Record<string, unknown> {
  if (text === undefined) throw new CliExit(2, `missing ${what}\n\n${USAGE}`);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new CliExit(2, `${what} is not valid JSON: ${(err as Error).message}`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CliExit(2, `${what} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

interface ObsStatus {
  connection: string;
  setUp: boolean;
  stream: string;
  record: string;
  recordPaused: boolean;
  host: string | null;
  port: number | null;
  passwordSet: boolean;
}

/**
 * One line from stdin. At a terminal, asked for with a prompt on stderr and
 * not echoed; piped, read as it comes (`deckhand obs password < file`).
 */
async function readSecret(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    let text = '';
    for await (const chunk of stdin) text += String(chunk);
    return text.split(/\r?\n/)[0] ?? '';
  }
  process.stderr.write(prompt);
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  try {
    return await new Promise<string>((resolve, reject) => {
      let text = '';
      const onData = (chunk: string) => {
        for (const ch of chunk) {
          if (ch === '\r' || ch === '\n') {
            stdin.off('data', onData);
            resolve(text);
            return;
          }
          if (ch === '\u0003') {
            stdin.off('data', onData);
            reject(new CliExit(130, ''));
            return;
          }
          if (ch === '\u007f' || ch === '\b') text = text.slice(0, -1);
          else text += ch;
        }
      };
      stdin.on('data', onData);
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    process.stderr.write('\n');
  }
}

function vtsStatusText(r: VtsStatus): string {
  return [
    `connection: ${r.connection}${r.setUp ? '' : " (VTube Studio is not set up: Deckhand's Settings › Integrations, or deckhand vts connect)"}`,
    `model loaded: ${r.modelId ?? (r.connection === 'connected' ? 'none' : 'not known')}`,
    `port: ${r.port ?? 8001}`,
    ...(r.approval.state === 'none' ? [] : [`access: ${r.approval.state}: ${r.approval.message ?? ''}`]),
  ].join('\n');
}

/** States of a Connect that are its answer: the command ends on one. */
const VTS_ANSWERS = new Set(['approved', 'denied', 'busy', 'not-running', 'api-off', 'unreachable', 'failed', 'none']);

/**
 * Ask VTube Studio for access and follow the "vts" events until it is
 * answered, printing each step once. Exit 0 if allowed, 1 otherwise. No
 * deadline: it waits for the person, as the daemon does; Ctrl+C stops the
 * waiting here, not the request (VTS's window stays until answered).
 */
async function vtsConnect(client: Client, json: boolean, port: number | undefined): Promise<void> {
  let last = '';
  // An answer counts only once this request is seen under way: an earlier Connect's answer may still arrive first.
  let underway = false;
  let resolveAnswer!: (status: VtsStatus) => void;
  const answered = new Promise<VtsStatus>((resolve) => (resolveAnswer = resolve));
  const follow = (status: VtsStatus) => {
    const step = `${status.approval.state}: ${status.approval.message ?? ''}`;
    if (step !== last) {
      last = step;
      if (!json) console.error(status.approval.message ?? status.approval.state);
    }
    if (status.approval.state === 'checking' || status.approval.state === 'waiting') underway = true;
    else if (underway && VTS_ANSWERS.has(status.approval.state)) resolveAnswer(status);
  };
  client.onEvent = (message) => {
    if (message.event === 'vts') follow(message.data as VtsStatus);
  };
  resultOf<{ events: string[] }>(await client.request('subscribe', { events: ['vts'] }));
  const reply = resultOf<VtsStatus & { started: boolean }>(await client.request('vts.connect', port === undefined ? {} : { port }));
  if (!reply.started && !json) console.error('Already asking VTube Studio; waiting for that answer.');
  underway = true;
  follow(reply);
  const status = await answered;
  if (json) console.log(JSON.stringify(status, null, 2));
  if (status.approval.state !== 'approved') throw new CliExit(1, '');
}

function twitchStatusText(r: TwitchStatus): string {
  const link = r.link === 'not-set-up' ? "not linked (Deckhand's Settings › Integrations, or deckhand twitch link)" : r.link === 'refused' ? 'refused: Twitch no longer accepts the link — link again' : 'linked';
  return [
    `link: ${link}`,
    ...(r.login ? [`account: ${r.login}`] : []),
    ...(r.scopes.length > 0 ? [`allows: ${r.scopes.join(', ')}`] : []),
    ...(r.linking.state === 'none' ? [] : [`linking: ${r.linking.state}: ${r.linking.message ?? ''}`]),
  ].join('\n');
}

function discordStatusText(r: DiscordStatus): string {
  const setUp = r.setUp ? `set up${r.userName ? ` as ${r.userName}` : ''}, application ${r.clientId}` : "not set up (Deckhand's Settings › Integrations › Discord)";
  return [
    setUp,
    `connection: ${r.connection}`,
    ...(r.approval.state === 'none' ? [] : [`connect: ${r.approval.state}: ${r.approval.message ?? ''}`]),
  ].join('\n');
}

/** States of a link that are its outcome: the command ends on one. */
const TWITCH_OUTCOMES = new Set(['approved', 'expired', 'cancelled', 'failed', 'none']);

/**
 * Link a Twitch account and follow the "twitch" events until it is approved
 * or ends, printing the code to approve. Exit 0 if linked, 1 otherwise.
 * **Ctrl+C cancels the link**: the daemon stops asking Twitch when the
 * connection that started it closes.
 */
async function twitchLink(client: Client, json: boolean): Promise<void> {
  let last = '';
  let underway = false;
  let resolveOutcome!: (status: TwitchStatus) => void;
  const ended = new Promise<TwitchStatus>((resolve) => (resolveOutcome = resolve));
  const follow = (status: TwitchStatus) => {
    const { linking } = status;
    const step = `${linking.state}: ${linking.message ?? ''}`;
    if (step !== last) {
      last = step;
      if (!json && linking.state === 'waiting') {
        console.error(`\nOpen ${linking.verificationUri}\nor go to twitch.tv/activate and enter the code:\n\n    ${linking.userCode}\n\nWaiting for you to approve Deckhand there (Ctrl+C cancels)…`);
      } else if (!json && linking.message) {
        console.error(linking.message);
      }
    }
    if (linking.state === 'starting' || linking.state === 'waiting') underway = true;
    else if (underway && TWITCH_OUTCOMES.has(linking.state)) resolveOutcome(status);
  };
  client.onEvent = (message) => {
    if (message.event === 'twitch') follow(message.data as TwitchStatus);
  };
  resultOf<{ events: string[] }>(await client.request('subscribe', { events: ['twitch'] }));
  const reply = resultOf<TwitchStatus & { started: boolean }>(await client.request('twitch.link'));
  if (!reply.started) throw new CliExit(1, 'A Twitch link is already in progress (Settings, or another deckhand twitch link).');
  underway = true;
  follow(reply);
  const status = await ended;
  if (json) console.log(JSON.stringify(status, null, 2));
  if (status.linking.state !== 'approved') throw new CliExit(1, '');
}

function print(json: boolean, value: unknown, text: () => string): void {
  console.log(json ? JSON.stringify(value, null, 2) : text());
}

async function main(argv: string[]): Promise<void> {
  const json = argv.includes('--json');
  const args = argv.filter((a) => a !== '--json');
  const command = args[0];
  if (command === undefined || command === 'help' || command === '--help' || command === '-h') {
    throw new CliExit(command === undefined ? 2 : 0, USAGE);
  }
  const known = ['status', 'decks', 'profile', 'repaint', 'virtual', 'run', 'sinks', 'sources', 'apps', 'obs', 'vts', 'twitch', 'discord', 'watch', 'raw'];
  if (!known.includes(command)) throw new CliExit(2, `unknown command "${command}"\n\n${USAGE}`);

  const path = socketPath();
  if (path === null) throw new CliExit(3, 'XDG_RUNTIME_DIR is not set, so the control socket cannot be found.');
  if (Buffer.byteLength(path) > 107) {
    throw new CliExit(3, `the socket path is longer than the 107 bytes Linux allows: ${path}`);
  }
  const client = await Client.connect(path);

  try {
    switch (command) {
      case 'status': {
        const s = resultOf<StatusResult>(await client.request('status'));
        print(json, s, () => {
          const lines = [
            `active profile: ${s.activeProfile ? `${s.activeProfile.name ?? s.activeProfile.id} (${s.activeProfile.id})` : 'none'}`,
            `config: ${s.config.path}`,
            `last reload: ${s.config.lastReload.ok ? 'ok' : `REFUSED — ${s.config.lastReload.error}`} at ${s.config.lastReload.at}`,
          ];
          const b = s.config.backups;
          if (b) {
            const summary = b.count === 0 ? 'none yet' : `${b.count} kept, newest ${b.newest}`;
            lines.push(`backups: ${b.dir} (${summary})`);
            if (b.error) lines.push(`backups: LAST ATTEMPT FAILED — ${b.error}`);
          }
          lines.push('decks:');
          for (const d of s.decks) {
            const where = d.page !== undefined ? `profile ${d.profile}, page ${d.page}, brightness ${d.brightness}` : '';
            const flags = [d.off ? 'turned off' : d.inUse ? 'not shown: its screen is in use' : d.connected ? 'connected' : 'not connected', d.configured ? '' : 'no layout'].filter(Boolean).join(', ');
            const previews = d.previews?.length ? `, previewing keys ${d.previews.join(' ')}` : '';
            lines.push(`  ${d.serial}  ${flags}${where ? ` — ${where}` : ''}${previews}`);
            if (d.touch !== undefined) lines.push(`    touch: ${TOUCH_WORDS[d.touch] ?? d.touch}`);
            for (const f of d.failed ?? []) lines.push(`    key ${f.key} failed (profile ${f.profile}, page ${f.page}): ${f.error}`);
          }
          return lines.join('\n');
        });
        break;
      }
      case 'decks': {
        const decks = resultOf<DecksResult>(await client.request('decks'));
        print(json, decks, () =>
          decks.length === 0
            ? 'no decks connected'
            : decks
                .map(
                  (d) =>
                    `${d.serial}  ${d.productName} (${d.model}) — ${d.keyCount} keys, ${d.rows}×${d.columns}` +
                    `${d.iconSize ? `, ${d.iconSize}${d.iconHeight && d.iconHeight !== d.iconSize ? `×${d.iconHeight}` : ''} px` : ', no screens'}` +
                    `${d.unsupported.length ? `, ${d.unsupported.length} unsupported control(s)` : ''}`,
                )
                .join('\n'),
        );
        break;
      }
      case 'profile': {
        if (args[1] === undefined) throw new CliExit(2, `missing profile\n\n${USAGE}`);
        const r = resultOf<SwitchResult>(await client.request('profile.switch', { to: args[1] }));
        print(json, r, () => `${r.changed ? 'switched to' : 'already on'} ${r.active.name ?? r.active.id} (${r.active.id})`);
        break;
      }
      case 'virtual': {
        const how = args[1];
        const deck = args[2];
        if (how === 'off' && deck === undefined) {
          const r = resultOf<{ decks: string[] }>(await client.request('virtual.power', { on: false }));
          print(json, r, () => (r.decks.length > 0 ? `turned off ${r.decks.join(', ')}` : 'no virtual deck is on'));
          break;
        }
        if ((how !== 'on' && how !== 'off' && how !== 'toggle') || deck === undefined) throw new CliExit(2, `usage: deckhand virtual on|off|toggle <deck>\n\n${USAGE}`);
        const r = resultOf<{ deck: string; on: boolean }>(await client.request('virtual.power', how === 'toggle' ? { deck } : { deck, on: how === 'on' }));
        print(json, r, () => `virtual deck ${r.deck} is ${r.on ? 'on' : 'off'}`);
        break;
      }
      case 'repaint': {
        const r = resultOf<{ repainted: string[] }>(await client.request('repaint', args[1] === undefined ? {} : { serial: args[1] }));
        print(json, r, () => `repainted ${r.repainted.join(', ') || 'nothing (no decks)'}`);
        break;
      }
      case 'run': {
        let deck: string | undefined;
        const rest = args.slice(1);
        const deckFlag = rest.indexOf('--deck');
        if (deckFlag !== -1) {
          deck = rest[deckFlag + 1];
          if (deck === undefined) throw new CliExit(2, '--deck needs a serial');
          rest.splice(deckFlag, 2);
        }
        const action = parseJsonArgument(rest[0], 'action');
        if (deck === undefined) {
          const s = resultOf<StatusResult>(await client.request('status'));
          const running = s.decks.filter((d) => d.page !== undefined).map((d) => d.serial);
          if (running.length !== 1) {
            throw new CliExit(2, running.length === 0 ? 'no deck is running' : `several decks are running; pick one with --deck: ${running.join(', ')}`);
          }
          deck = running[0];
        }
        const r = resultOf<Record<string, never>>(await client.request('action.run', { serial: deck, action }, RUN_REPLY_TIMEOUT_MS));
        print(json, r, () => 'done');
        break;
      }
      case 'sinks':
      case 'sources': {
        const r = resultOf<AudioList>(await client.request(command === 'sinks' ? 'audio.sinks' : 'audio.sources'));
        print(json, r, () =>
          r.devices
            .map((d) => `${d.node === r.default ? '*' : ' '} ${d.label}${d.available === 'no' ? '  (unavailable)' : ''}\n    ${d.node}`)
            .join('\n'),
        );
        break;
      }
      case 'apps': {
        const r = resultOf<AppListing[]>(await client.request('apps'));
        print(json, r, () => r.map((a) => `${a.name}\n    ${a.id}${a.icon ? '' : '  (no icon found)'}`).join('\n'));
        break;
      }
      case 'obs': {
        const change: Record<string, unknown> = {};
        if (args[1] === 'password') {
          // From stdin, never an argument: arguments are visible to every process in ps.
          change.password = await readSecret('OBS WebSocket password (empty to remove): ');
        } else if (args[1] === 'port') {
          const port = Number(args[2]);
          if (!Number.isInteger(port)) throw new CliExit(2, `obs port needs a number\n\n${USAGE}`);
          change.port = port;
        } else if (args[1] !== undefined && args[1] !== 'status') {
          throw new CliExit(2, `unknown obs command "${args[1]}"\n\n${USAGE}`);
        }
        const r = resultOf<ObsStatus>(await client.request(Object.keys(change).length === 0 ? 'obs.status' : 'obs.credentials', change));
        print(json, r, () =>
          [
            `connection: ${r.connection}${r.setUp ? '' : " (OBS is not set up: Deckhand's Settings › Integrations, or deckhand obs password)"}`,
            `stream: ${r.stream}`,
            `recording: ${r.record}${r.recordPaused ? ' (paused)' : ''}`,
            `address: ${r.host ?? '127.0.0.1'}:${r.port ?? 4455}`,
            `password: ${r.passwordSet ? 'set' : 'not set'}`,
          ].join('\n'),
        );
        break;
      }
      case 'vts': {
        const sub = args[1] ?? 'status';
        if (sub === 'status' || sub === 'remove') {
          const r = resultOf<VtsStatus>(await client.request(sub === 'status' ? 'vts.status' : 'vts.remove'));
          print(json, r, () => vtsStatusText(r));
        } else if (sub === 'connect') {
          const port = args[2] === undefined ? undefined : Number(args[2]);
          if (port !== undefined && !Number.isInteger(port)) throw new CliExit(2, `vts connect takes a port number\n\n${USAGE}`);
          await vtsConnect(client, json, port);
        } else if (sub === 'hotkeys') {
          const models = resultOf<VtsList>(await client.request('vts.list', { kind: 'models' }));
          if (!models.ok) throw new CliExit(1, models.message);
          const lists: Array<{ model: { id: string; name: string }; hotkeys: Array<{ id: string; name: string; type?: string }> }> = [];
          for (const model of models.items) {
            const hotkeys = resultOf<VtsList>(await client.request('vts.list', { kind: 'hotkeys', model: model.id }));
            lists.push({ model, hotkeys: hotkeys.ok ? hotkeys.items : [] });
          }
          print(json, lists, () =>
            lists
              .map(({ model, hotkeys }) =>
                [
                  `${model.name}  (${model.id})`,
                  ...(hotkeys.length === 0 ? ['    no hotkeys'] : []),
                  ...hotkeys.map(
                    (h) =>
                      `    ${h.name}  [${h.type}]\n      ${JSON.stringify({ type: 'vts.hotkey', model: model.id, hotkey: h.id, modelName: model.name, hotkeyName: h.name })}`,
                  ),
                ].join('\n'),
              )
              .join('\n'),
          );
        } else {
          throw new CliExit(2, `unknown vts command "${sub}"\n\n${USAGE}`);
        }
        break;
      }
      case 'twitch': {
        const sub = args[1] ?? 'status';
        if (sub === 'status' || sub === 'remove') {
          const r = resultOf<TwitchStatus & { revoked?: boolean | null }>(await client.request(sub === 'status' ? 'twitch.status' : 'twitch.remove'));
          print(json, r, () =>
            r.revoked === false
              ? `${twitchStatusText(r)}\nTwitch did not confirm ending the link: end it at twitch.tv/settings/connections, where it is listed as Deckhand App`
              : twitchStatusText(r),
          );
        } else if (sub === 'link') {
          await twitchLink(client, json);
        } else {
          throw new CliExit(2, `unknown twitch command "${sub}"\n\n${USAGE}`);
        }
        break;
      }
      case 'discord': {
        const sub = args[1] ?? 'status';
        if (sub !== 'status' && sub !== 'remove') throw new CliExit(2, `unknown discord command "${sub}"\n\n${USAGE}`);
        const r = resultOf<DiscordStatus & { revoked?: boolean | null }>(await client.request(sub === 'status' ? 'discord.status' : 'discord.remove'));
        print(json, r, () =>
          r.revoked === false
            ? `${discordStatusText(r)}\nDiscord did not confirm revoking the authorization: remove it in Discord's Settings › Authorized Apps`
            : discordStatusText(r),
        );
        break;
      }
      case 'raw': {
        const request = parseJsonArgument(args[1], 'request');
        const reply = await client.send(request, RUN_REPLY_TIMEOUT_MS);
        console.log(JSON.stringify(reply, null, 2));
        if (!reply.ok) throw new CliExit(1, '');
        break;
      }
      case 'watch': {
        client.onEvent = (message) => {
          console.log(json ? JSON.stringify(message) : `${new Date().toISOString()} ${message.event} ${JSON.stringify(message.data)}`);
        };
        resultOf<{ events: string[] }>(await client.request('subscribe', { events: ['state', 'config', 'audio'] }));
        if (!json) console.error('watching; Ctrl+C to stop');
        await new Promise<never>(() => undefined);
      }
    }
  } finally {
    if (command !== 'watch') client.close();
  }
}

main(process.argv.slice(2)).then(
  () => process.exit(0),
  (err: unknown) => {
    if (err instanceof CliExit) {
      if (err.message) (err.code === 0 ? console.log : console.error)(err.message);
      process.exit(err.code);
    }
    console.error(`deckhand: ${(err as Error).message}`);
    process.exit(1);
  },
);
