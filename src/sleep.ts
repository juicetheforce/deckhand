import { input } from './input.js';
import * as sessionLock from './services/session-lock.js';

/**
 * Deck sleep: who is dark, and why, for every deck at once.
 *
 * - **On lock**: while logind says the session is locked or not active, every
 *   Stream Deck is at brightness 0 **and locked with it**: a press runs nothing
 *   and wakes nothing until the session is unlocked, and what was held as the
 *   lock came is let go. Not a virtual deck: the lock screen and the monitor's
 *   power saving already cover its screen, and its driver refuses its touches.
 *   An action still running then presses no more keys, on either kind of deck
 *   (input.ts mayPress).
 *   Where the state cannot be read, a Stream Deck goes by the last thing logind
 *   said (services/session-lock.ts): it stays locked if that was a lock, and
 *   works if there was nothing, the opposite of a virtual deck's touches.
 * - **Sleep all decks** (`sleep.all`): every deck, virtual ones too, dimmed to a
 *   level, or off.
 * - **Idle**: as the compositor reports it (services/idle.ts), every Stream Deck
 *   dimmed, then dark. A virtual deck has its monitor's own power saving.
 *
 * The images are kept, so waking is one brightness write. **The first press on
 * a dark deck only wakes it, its release swallowed too**; on a dimmed one it
 * runs its key as it wakes them. A press on any deck ends Sleep all decks for
 * all of them; a press while the desktop is idle wakes only that deck. A press
 * in a lock does neither.
 *
 * **The one timer here is one-shot, never at rest.** A press that wakes a deck
 * while the desktop is still idle starts a deadline to put it back: where the
 * desktop does not see the press, the deck would stay lit until the next idle.
 * It can see it: the kernel also presents some decks, the Original V2 among
 * them, as a keyboard with one key that types nothing, and GNOME counts that
 * key as activity (KDE Plasma's KWin is written to as well; not yet tried),
 * which ends the idle. Where the desktop does not say when it is idle, as GNOME
 * does not, there is no such deadline. It is cancelled when the desktop reports
 * resumed, restarted by another deck press, and overridden by a lock.
 */

export type SleepAll = { mode: 'dim'; level: number } | { mode: 'off' };
export type SleepReason = 'lock' | 'idle' | 'all';
export type IdleLevel = 'dim' | 'sleep';
export type PressOutcome = 'none' | 'woke' | 'swallow';

/** What this needs of a deck session. */
export interface Sleeper {
  readonly serial: string;
  /** Whether it can go dark at all. */
  canDim(): boolean;
  /** Whether a lock or the desktop going idle darkens it, and a lock locks it: not a virtual deck, whose monitor and driver see to that. */
  followsDesktop(): boolean;
  setBrightness(value: number): Promise<void>;
  currentBrightness(): number;
  /** The level to show, or null for its own brightness. */
  applySleep(level: number | null): void;
  /** Everything held let go: a key's release run now, a latched combo released. */
  letGo(reason: string): void;
  /** A key showing Sleep all decks' state may need drawing again. */
  invalidateByType(types: string[]): void;
}

class SleepCoordinator {
  private decks = new Set<Sleeper>();
  private onLock = true;
  private all: SleepAll | null = null;
  /** The session was locked when last told, so the journal has a line as a lock comes and as it goes. */
  private wasLocked = false;
  /** Decks a press on which has been refused in this lock, so the journal says it once. */
  private refused = new Set<string>();
  private idle: IdleLevel | null = null;
  /** Settings' "Dim to", a percent. */
  private dimTo = 20;
  /** How long a deck woken while idle stays lit: the shortest idle timeout set. */
  private redimMs = 0;
  /** Decks woken by a press while the desktop is idle, until the deadline or it resumes. */
  private wokenFromIdle = new Set<string>();
  private redim: NodeJS.Timeout | null = null;

  constructor() {
    sessionLock.onLockChange(() => {
      this.sayLock();
      input.lockDecks(this.locked());
      // A lock overrides the deadline; whoever it woke goes back with the rest.
      this.cancelRedim();
      this.wokenFromIdle.clear();
      this.apply();
      if (this.locked()) this.letGo();
    });
  }

  /**
   * What the decks' keys hold down as the lock comes, let go: no press reaches
   * them again until it ends, and a Shift left down would spoil the password.
   * Each deck lets go of its own first, a virtual deck by its driver, which is
   * told of the lock after this; then the virtual keyboard of whatever is left.
   */
  private letGo(): void {
    for (const deck of this.decks) if (this.lockedOut(deck)) deck.letGo(`the session being ${sessionLock.lastLockState()}`);
    queueMicrotask(() => {
      input.releaseAllHeldBy('deck').catch((err: unknown) => {
        console.error(`[sleep] could not release what the decks held down: ${(err as Error).message}`);
      });
    });
  }

  private locked(): boolean {
    const state = sessionLock.lastLockState();
    return state === 'locked' || state === 'inactive';
  }

  private sayLock(): void {
    const locked = this.locked();
    if (locked === this.wasLocked) return;
    this.wasLocked = locked;
    this.refused.clear();
    if (![...this.decks].some((deck) => deck.followsDesktop())) return;
    console.log(
      locked
        ? `[sleep] the session is ${sessionLock.lastLockState()}; ${this.onLock ? 'Stream Decks are dark and their' : "Stream Decks'"} keys do nothing`
        : '[sleep] the session is unlocked; Stream Decks are as they were',
    );
  }

  /** Whether the lock has this deck: its keys do nothing, whatever the setting says of its light. */
  private lockedOut(deck: Sleeper): boolean {
    return deck.followsDesktop() && this.locked();
  }

  /** Whether the lock darkens it. */
  private lockApplies(deck: Sleeper): boolean {
    return this.onLock && this.lockedOut(deck);
  }

  private idleLevel(deck: Sleeper): number | null {
    if (this.idle === null || !deck.followsDesktop() || this.wokenFromIdle.has(deck.serial)) return null;
    return this.idle === 'sleep' ? 0 : this.dimTo;
  }

  private allLevel(): number | null {
    if (this.all === null) return null;
    return this.all.mode === 'off' ? 0 : this.all.level;
  }

  /** Why a deck is dark or dimmed now: whichever makes it darkest, a lock first. */
  reason(deck: Sleeper): SleepReason | null {
    if (!deck.canDim()) return null;
    if (this.lockApplies(deck)) return 'lock';
    const idle = this.idleLevel(deck);
    const all = this.allLevel();
    if (idle === null) return all === null ? null : 'all';
    return all === null || idle <= all ? 'idle' : 'all';
  }

  /** The level a deck should show now, or null for its own brightness. */
  levelFor(deck: Sleeper): number | null {
    const reason = this.reason(deck);
    if (reason === null) return null;
    if (reason === 'lock') return 0;
    return reason === 'idle' ? this.idleLevel(deck) : this.allLevel();
  }

  add(deck: Sleeper): void {
    this.decks.add(deck);
  }

  remove(deck: Sleeper): void {
    this.decks.delete(deck);
  }

  /** A connected deck, for a key that acts on another one (Brightness's target). */
  deck(serial: string): Sleeper | undefined {
    for (const deck of this.decks) if (deck.serial === serial) return deck;
    return undefined;
  }

  /** Keys of these types on every deck may need drawing again. */
  invalidateByType(types: string[]): void {
    for (const deck of this.decks) deck.invalidateByType(types);
  }

  /** Settings' "Sleep when the screen locks"; read from the config on every load. */
  setOnLock(on: boolean): void {
    if (on === this.onLock) return;
    this.onLock = on;
    this.apply();
  }

  /** The desktop's idle state, as the compositor says it. */
  setIdle(level: IdleLevel | null): void {
    if (level === this.idle) return;
    this.idle = level;
    if (level === null) {
      this.cancelRedim();
      this.wokenFromIdle.clear();
    }
    this.apply();
  }

  /** Settings' "Dim to", and how long a deck woken while idle stays lit. */
  setIdleSettings(dimTo: number, redimMs: number): void {
    this.dimTo = dimTo;
    this.redimMs = redimMs;
    this.apply();
  }

  private cancelRedim(): void {
    if (this.redim) clearTimeout(this.redim);
    this.redim = null;
  }

  private startRedim(): void {
    this.cancelRedim();
    if (this.redimMs <= 0 || this.locked()) return;
    this.redim = setTimeout(() => {
      this.redim = null;
      this.wokenFromIdle.clear();
      this.apply();
    }, this.redimMs);
    this.redim.unref();
  }

  /** A deck's key went down: whether that wakes anything, and whether the key still runs. */
  press(deck: Sleeper): PressOutcome {
    // First of all: in a lock a press does nothing, to this deck or to any other.
    if (this.lockedOut(deck)) {
      if (!this.refused.has(deck.serial)) console.log(`[sleep] ${deck.serial}: a key pressed while the session is ${sessionLock.lastLockState()}: ignored`);
      this.refused.add(deck.serial);
      return 'swallow';
    }
    const reason = this.reason(deck);
    const dark = this.levelFor(deck) === 0;
    const wasAll = this.all !== null;
    // Another press while one is counting down: it starts again.
    if (this.redim) this.startRedim();
    if (reason === null && !wasAll) return 'none';
    if (this.idleLevel(deck) !== null) {
      this.wokenFromIdle.add(deck.serial);
      this.startRedim();
    }
    this.setAll(null);
    return dark ? 'swallow' : 'woke';
  }

  toggleAll(next: SleepAll): void {
    this.setAll(this.all ? null : next);
  }

  allActive(): boolean {
    return this.all !== null;
  }

  private setAll(next: SleepAll | null): void {
    const changed = (this.all === null) !== (next === null);
    this.all = next;
    this.apply();
    if (changed) this.invalidateByType(['sleep.all']);
  }

  private apply(): void {
    for (const deck of this.decks) deck.applySleep(this.levelFor(deck));
  }
}

export const sleep = new SleepCoordinator();
