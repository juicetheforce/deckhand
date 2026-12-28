import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { parseCombo, textToTaps } from './keymap.js';
import { Recovery } from './recovery.js';
import { TEXT_DELAY_MS } from './input-timing.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const BIN =
  process.env.DECKHAND_INPUT_BIN ??
  path.resolve(HERE, '..', 'helper', 'deckhand-input');

interface Pending {
  resolve: () => void;
  reject: (err: Error) => void;
}

/**
 * Who asked for a key to be held: a deck key press, or an action run over the
 * control socket. Tracked so that everything a socket action holds down can
 * be released when it finishes, without releasing a key a physical deck
 * press is holding.
 */
/** The most keycodes the helper takes in one command (MAX_CODES in helper/deckhand-input.c). */
const MAX_CODES_PER_COMMAND = 16;

export type InputSource = 'deck' | 'socket';

/**
 * Owns the lifetime of the C helper process. Commands run in order: the
 * helper reads stdin one line at a time and replies in order, which keeps
 * modifier state coherent. Several may be queued; each waits for its reply.
 */
class InputBridge {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private readyWaiters: Array<() => void> = [];
  /** Told when the virtual keyboard goes: whatever thought a key was held is wrong. */
  private keyboardLostListeners = new Set<() => void>();
  private queue: Pending[] = [];
  private readonly recovery = new Recovery(() => {
    console.log('[input] restarting helper');
    this.start();
  });
  private stopped = false;
  /** Keycodes currently held with down(), hold()'s included, per source. TAP releases its own. */
  private held: Record<InputSource, Set<number>> = { deck: new Set(), socket: new Set() };
  /** Counts releaseAllHeldBy(), per source: a hold() it let go sooner has nothing left to release. */
  private letGoes: Record<InputSource, number> = { deck: 0, socket: 0 };
  /** The session is locked (lockDecks): no deck's action holds a key down. */
  private decksLocked = false;

  start(): void {
    if (this.proc || this.stopped) return;
    this.recovery.started();

    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(BIN, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      console.error(`[input] cannot spawn helper at ${BIN}: ${(err as Error).message}`);
      this.recovery.lost();
      return;
    }
    this.proc = proc;

    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => this.handleLine(line.trim()));

    readline.createInterface({ input: proc.stderr }).on('line', (line) => {
      console.error(`[input] ${line}`);
    });

    proc.on('error', (err) => {
      console.error(`[input] helper error: ${err.message}`);
    });

    proc.on('exit', (code, signal) => {
      console.error(`[input] helper exited (code=${code} signal=${signal})`);
      this.ready = false;
      this.proc = null;
      // The virtual keyboard went with the helper, so nothing is held any more.
      this.held.deck.clear();
      this.held.socket.clear();
      // A latched deck key would otherwise show itself as down with nothing
      // holding it.
      for (const listener of this.keyboardLostListeners) {
        try {
          listener();
        } catch (err) {
          console.error(`[input] keyboard-lost listener failed: ${(err as Error).message}`);
        }
      }
      this.failAllPending(new Error('input helper exited'));
      this.recovery.lost();
    });
  }

  private handleLine(line: string): void {
    if (line === 'READY') {
      this.ready = true;
      console.log('[input] virtual keyboard ready');
      for (const w of this.readyWaiters) w();
      this.readyWaiters = [];
      return;
    }
    const pending = this.queue.shift();
    if (!pending) return;
    if (line === 'OK') pending.resolve();
    else pending.reject(new Error(`input helper replied: ${line}`));
  }

  private failAllPending(err: Error): void {
    const queued = this.queue;
    this.queue = [];
    for (const p of queued) p.reject(err);
  }

  /** The 60-second scan: start the helper again if it is gone. */
  retry(): void {
    this.recovery.retry();
  }

  private waitReady(timeoutMs = 5000): Promise<void> {
    if (this.ready) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('input helper not ready')), timeoutMs);
      this.readyWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private async send(command: string): Promise<void> {
    // A press does not wait for the scan to find the helper gone.
    this.start();
    await this.waitReady();
    const proc = this.proc;
    if (!proc) throw new Error('input helper not running');
    return new Promise<void>((resolve, reject) => {
      this.queue.push({ resolve, reject });
      proc.stdin.write(`${command}\n`, (err) => {
        if (err) reject(err);
      });
    });
  }

  /** Press and release a combo, e.g. "ctrl+alt+3". */
  async tap(combo: string): Promise<void> {
    await this.send(`TAP ${parseCombo(combo).join(' ')}`);
  }

  /**
   * Press a combo and leave it held. Caller is responsible for up(). Resolves
   * whether it was pressed: not for a deck in a lock (lockDecks).
   */
  async down(combo: string, source: InputSource = 'deck'): Promise<boolean> {
    const codes = parseCombo(combo);
    if (source === 'deck' && this.decksLocked) return false;
    // Recorded before sending: if the send fails part-way, some codes may be
    // down, and releasing a code that is not down does no harm.
    for (const code of codes) this.held[source].add(code);
    await this.send(`DOWN ${codes.join(' ')}`);
    return true;
  }

  /**
   * The session locked, or unlocked again (src/sleep.ts). In a lock no deck's
   * action holds a key down, a step of one still running included: no press
   * could let go of it, and a Shift left down would spoil the password.
   */
  lockDecks(locked: boolean): void {
    this.decksLocked = locked;
  }

  /** Release a combo previously pressed with down(). */
  async up(combo: string, source: InputSource = 'deck'): Promise<void> {
    const codes = parseCombo(combo);
    for (const code of codes) this.held[source].delete(code);
    await this.send(`UP ${codes.join(' ')}`);
  }

  /**
   * Release every key `source` still holds, except any key another source is
   * also holding (a physical push-to-talk must not be cut off by a socket
   * action finishing). In commands the helper accepts, and each key tracked
   * until its command has succeeded, so a release that fails throws and can
   * be tried again. Returns the keycodes released.
   */
  async releaseAllHeldBy(source: InputSource): Promise<number[]> {
    this.letGoes[source]++;
    const other: InputSource = source === 'socket' ? 'deck' : 'socket';
    const held = this.held[source];
    const codes = [...held].filter((code) => {
      if (!this.held[other].has(code)) return true;
      held.delete(code);
      return false;
    });
    for (let i = 0; i < codes.length; i += MAX_CODES_PER_COMMAND) {
      const batch = codes.slice(i, i + MAX_CODES_PER_COMMAND);
      await this.send(`UP ${batch.join(' ')}`);
      for (const code of batch) held.delete(code);
    }
    return codes;
  }

  /**
   * Be told when the helper dies and takes the virtual keyboard with it, so
   * state about what is held can be dropped (a latched key). Returns an
   * unsubscribe.
   */
  onKeyboardLost(listener: () => void): () => void {
    this.keyboardLostListeners.add(listener);
    return () => this.keyboardLostListeners.delete(listener);
  }

  /** Press and hold a combo for `ms`, then release. Held as down() holds it, so a lock lets it go sooner. */
  async hold(combo: string, ms: number, source: InputSource = 'deck'): Promise<void> {
    const before = this.letGoes[source];
    if (!(await this.down(combo, source))) return;
    await new Promise((r) => setTimeout(r, ms));
    // Let go sooner: another press may hold the same keys by now.
    if (before === this.letGoes[source]) await this.up(combo, source);
  }

  /** Type a literal string (US layout). */
  async type(text: string, delayMs = TEXT_DELAY_MS): Promise<void> {
    for (const codes of textToTaps(text)) {
      await this.send(`TAP ${codes.join(' ')}`);
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  stop(): void {
    this.stopped = true;
    this.recovery.cancel();
    this.proc?.kill('SIGTERM');
    this.proc = null;
  }
}

export const input = new InputBridge();
export const INPUT_BIN = BIN;
