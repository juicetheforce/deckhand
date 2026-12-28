import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { parseCombo, textToTaps } from './keymap.js';
import { Recovery } from './recovery.js';
import { TEXT_DELAY_MS } from './input-timing.js';
import type { Asker, InputSource } from './types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const BIN =
  process.env.DECKHAND_INPUT_BIN ??
  path.resolve(HERE, '..', 'helper', 'deckhand-input');

interface Pending {
  resolve: () => void;
  reject: (err: Error) => void;
}

/** The most keycodes the helper takes in one command (MAX_CODES in helper/deckhand-input.c). */
const MAX_CODES_PER_COMMAND = 16;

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
  /** The session is locked (lockDecks): no deck's action presses a key. */
  private decksLocked = false;
  /** How often it has locked or unlocked. */
  lockChanges = 0;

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

  /** `by`: who asks for a key press, which a lock may have ended. A release names nobody: it always goes through. Resolves whether it was sent. */
  private async send(command: string, by?: Asker): Promise<boolean> {
    if (by && !this.mayPress(by)) return false;
    // A press does not wait for the scan to find the helper gone.
    this.start();
    await this.waitReady();
    // Asked again: the lock may have come while the helper was starting.
    if (by && !this.mayPress(by)) return false;
    const proc = this.proc;
    if (!proc) throw new Error('input helper not running');
    await new Promise<void>((resolve, reject) => {
      this.queue.push({ resolve, reject });
      proc.stdin.write(`${command}\n`, (err) => {
        if (err) reject(err);
      });
    });
    return true;
  }

  /**
   * The session locked, or unlocked again (src/sleep.ts), for every deck, a
   * virtual one too. In a lock no deck's action presses a key: it would land in
   * the password box, and no press could let go of one held down.
   */
  lockDecks(locked: boolean): void {
    if (locked !== this.decksLocked) this.lockChanges++;
    this.decksLocked = locked;
  }

  /**
   * Whether an action may press a key now. A deck's may only until the session
   * locks, and one that was running then never again, after the unlock either:
   * an Enter must not follow half of the text before it. What it does besides
   * keys goes on. An action run over the control socket is no deck's key.
   */
  private mayPress(by: Asker): boolean {
    return by.source === 'socket' || (!this.decksLocked && !this.lockedSince(by));
  }

  /**
   * Whether the session has locked or unlocked since a deck's action began. The
   * lock let go of whatever it held down, so it has nothing left to release
   * either: a key it would let go of now is one pressed since.
   */
  lockedSince(by: Asker): boolean {
    return by.source === 'deck' && by.lockChanges !== this.lockChanges;
  }

  /** Press and release a combo, e.g. "ctrl+alt+3". Resolves whether it was pressed (mayPress). */
  async tap(combo: string, by: Asker): Promise<boolean> {
    return this.send(`TAP ${parseCombo(combo).join(' ')}`, by);
  }

  /** Press a combo and leave it held. Caller is responsible for up(). Resolves whether it was pressed (mayPress). */
  async down(combo: string, by: Asker): Promise<boolean> {
    const codes = parseCombo(combo);
    if (!this.mayPress(by)) return false;
    // Recorded before sending: if the send fails part-way, some codes may be
    // down, and releasing a code that is not down does no harm.
    for (const code of codes) this.held[by.source].add(code);
    return this.send(`DOWN ${codes.join(' ')}`, by);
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

  /** Press and hold a combo for `ms`, then release. Held as down() holds it, so a lock lets it go sooner. Resolves whether it was pressed (mayPress). */
  async hold(combo: string, ms: number, by: Asker): Promise<boolean> {
    const before = this.letGoes[by.source];
    if (!(await this.down(combo, by))) return false;
    await new Promise((r) => setTimeout(r, ms));
    // Let go sooner: another press may hold the same keys by now.
    if (before === this.letGoes[by.source]) await this.up(combo, by.source);
    return true;
  }

  /** Type a literal string (US layout). Resolves whether all of it was typed: a lock stops it at the letter it has reached (mayPress). */
  async type(text: string, by: Asker, delayMs = TEXT_DELAY_MS): Promise<boolean> {
    for (const codes of textToTaps(text)) {
      if (!(await this.send(`TAP ${codes.join(' ')}`, by))) return false;
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    }
    return true;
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
