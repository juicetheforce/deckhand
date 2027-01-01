import { randomBytes } from 'node:crypto';
import { promises as fs, watch, type FSWatcher } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateConfig } from '../../../src/config.js';
import { migrateStateIcons } from '../../../src/state-icons.js';
import { migrateValueControls } from '../../../src/value-controls.js';
import { migratePagePanels } from '../../../src/panel-presets.js';
import { iconFilesToSize, migrateIconFit } from '../../../src/icon-fit.js';
import { readIconFile } from '../../../src/icon-file.js';
import { imageSize, type PixelSize } from '../../../src/image-size.js';
import type { Config } from '../../../src/types.js';
import type { Conflict, StoreState } from '../shared/bridge.js';
import type { ApplyResult, Edit, EditResult } from '../shared/edits.js';
import { applyEdit, serializeConfig, type EditEnvironment } from './config-document.js';

export type { Conflict, StoreState };

/**
 * The editor's copy of config.json, and the only code that writes it.
 *
 * - Every edit is validated with the daemon's own validateConfig before it is
 *   accepted, so the editor never writes a config the daemon would refuse.
 * - Autosave: accepted edits are written after `debounceMs` without another
 *   edit, and on flush() (the editor quitting). An edit made while a write is
 *   under way is written straight after it, before the write resolves.
 * - Written as a temporary file beside config.json, then renamed onto it. The
 *   daemon's config watcher filters on the name "config.json", so the
 *   temporary file never causes a reload, and the rename causes exactly one
 *   (both confirmed in scripts/smoke-backups.mjs and this store's test).
 * - Edits made outside the editor: with nothing unsaved, the file is
 *   reloaded silently; with unsaved edits, the store reports a conflict and
 *   does not overwrite the file until told which side to keep. An invalid
 *   file on disk is never overwritten — editing stops until it is fixed.
 * - A file not already in the editor's own format (two-space JSON) would be
 *   reformatted entirely by the first save, so the store does not save until
 *   the reformat is acknowledged.
 */

export interface StoreOptions {
  configPath: string;
  debounceMs?: number;
  onChange?: (state: StoreState) => void;
  env?: Partial<EditEnvironment>;
  /** How icon sizes are read for converting an older config (iconSizesOf); a test holds a read open with it. */
  readIconSizes?: typeof iconSizesOf;
}

/** How long a burst of file events is given to settle before the file is read. */
const EXTERNAL_SETTLE_MS = 100;

export class ConfigStore {
  private config: Config;
  /** The file text the editor last loaded or wrote. A different text on disk means someone else wrote it. */
  private baseText: string;
  private dirty = false;
  private conflict: Conflict | null = null;
  private fileError: string | null = null;
  private reformatPending: boolean;
  private saveError: string | null = null;

  private saveTimer: NodeJS.Timeout | null = null;
  private externalTimer: NodeJS.Timeout | null = null;
  private watcher: FSWatcher | null = null;
  /** Writes and external reads run one at a time, in order. */
  private queue: Promise<unknown> = Promise.resolve();
  private tempCounter = 0;

  private readonly configPath: string;
  private readonly debounceMs: number;
  private readonly onChange: (state: StoreState) => void;
  private readonly env: EditEnvironment;
  private readonly readIconSizes: typeof iconSizesOf;

  private constructor(options: StoreOptions, config: Config, text: string, sizes: IconSizes) {
    this.configPath = options.configPath;
    this.debounceMs = options.debounceMs ?? 400;
    this.onChange = options.onChange ?? (() => {});
    this.env = {
      homeDir: options.env?.homeDir ?? os.homedir(),
      randomHex: options.env?.randomHex ?? ((length) => randomBytes(Math.ceil(length / 2)).toString('hex').slice(0, length)),
    };
    this.readIconSizes = options.readIconSizes ?? iconSizesOf;
    this.config = config;
    this.baseText = text;
    this.reformatPending = serializeConfig(config) !== text;
    this.migrate(sizes);
  }

  /**
   * Keys whose icons are in the old shape, one field per state, moved to the
   * Default icon and the active icon (src/state-icons.ts), drawing what they
   * drew, and saved: the daemon reads either, and no icon someone set is
   * lost. A virtual deck's panel is moved from each profile onto each of its
   * pages (src/panel-presets.ts migratePagePanels), every page keeping the
   * grid and keys it had. A config from before the icon scale has `iconFit`
   * converted (src/icon-fit.ts), each icon by its size, read beforehand
   * (iconSizesOf). A slider's or dial's fill or ring image becomes the drawn
   * level, and a round or hexagon one a rectangle (src/value-controls.ts
   * migrateValueControls). Whether the file needs reformatting is judged
   * before, on the file as it was.
   */
  private migrate(sizes: IconSizes): void {
    // All run: `||` would skip the rest whenever one changed something.
    const icons = migrateStateIcons(this.config);
    const panels = migratePagePanels(this.config);
    const fit = migrateIconFit(this.config, (icon) => sizes.get(icon) ?? null);
    // Sliders and dials before 2026-11-22's decisions: a fill or ring image becomes the drawn level, and none is round.
    const values = migrateValueControls(this.config);
    if (!icons && !panels && !fit && !values) return;
    this.dirty = true;
    this.scheduleSave();
  }

  /**
   * Load and validate config.json and start watching it. Throws if the file
   * is missing, not valid, or a symlink — the editor cannot edit any of those.
   */
  static async open(options: StoreOptions): Promise<ConfigStore> {
    const link = await fs.lstat(options.configPath);
    if (link.isSymbolicLink()) {
      // The daemon watches the config directory for writes to the name
      // config.json; a write to a symlink's target elsewhere never reaches it,
      // so the decks would not update (checked in the store's test).
      throw new Error(`${options.configPath} is a symlink. The daemon does not see changes made through it, so the editor does not write it.`);
    }
    const text = await fs.readFile(options.configPath, 'utf8');
    const config = parseAndValidate(text);
    const store = new ConfigStore(options, config, text, await (options.readIconSizes ?? iconSizesOf)(config, options.env?.homeDir ?? os.homedir()));
    store.startWatching();
    return store;
  }

  state(): StoreState {
    return {
      config: this.config,
      dirty: this.dirty,
      conflict: this.conflict,
      fileError: this.fileError,
      reformatPending: this.reformatPending,
      saveError: this.saveError,
    };
  }

  /** Apply an edit. An edit that fails, or leaves the config invalid, changes nothing. */
  apply(edit: Edit): ApplyResult {
    if (this.conflict) return { ok: false, error: 'config.json was changed outside the editor; resolve that first' };
    if (this.fileError) return { ok: false, error: `config.json on disk is not usable: ${this.fileError}` };

    const candidate = structuredClone(this.config);
    let result: EditResult;
    try {
      result = applyEdit(candidate, edit, this.env);
      validateConfig(candidate);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    // An edit that changes nothing (the same label again) writes nothing.
    if (serializeConfig(candidate) === serializeConfig(this.config)) return { ok: true, result };

    this.config = candidate;
    this.dirty = true;
    this.scheduleSave();
    this.emit();
    return { ok: true, result };
  }

  acknowledgeReformat(): void {
    if (!this.reformatPending) return;
    this.reformatPending = false;
    if (this.dirty) this.scheduleSave();
    this.emit();
  }

  /** Keep the file's version ("file") or write the editor's ("mine"). */
  resolveConflict(choice: 'file' | 'mine'): Promise<void> {
    return this.enqueue(async () => {
      const conflict = this.conflict;
      if (!conflict) return;
      this.conflict = null;
      if (choice === 'file') {
        this.dirty = false;
        // With the edits goes the save of them that failed.
        this.saveError = null;
        await this.adoptFileText(conflict.fileText);
      } else {
        // Overwrite whatever is on disk now, even if it changed again.
        this.baseText = await this.readFileText();
        this.dirty = true;
        await this.writeNow();
      }
      this.emit();
    });
  }

  /**
   * Write unsaved edits now. Called before the editor quits, and before it asks
   * the daemon to show a page that may exist only in unsaved edits. Resolves
   * true if a write happened.
   */
  flush(): Promise<boolean> {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    return this.enqueue(() => this.writeNow());
  }

  /**
   * Why an edit is not saved, or one made now would not be, with what to do about it, to be shown after "Nothing can be
   * saved yet: "; null if nothing is in the way. Asked before something is done by hand that could not be kept. What is
   * unsaved is tried again first, and then all of a save but the rename, so that the reason given is today's, and the one
   * that applies. The folder comes before the format: with both, allowing the reformat would not be enough.
   */
  async whyNotSaved(): Promise<string | null> {
    await this.flush();
    if (this.conflict) return "config.json was changed outside the editor. Choose which version to keep in the editor's main window first.";
    if (this.fileError) return `config.json on disk is not usable: ${this.fileError}`;
    try {
      await this.readFileText();
    } catch (err) {
      return `config.json cannot be read (${(err as Error).message}).`;
    }
    try {
      await this.writeBeside(serializeConfig(this.config), (temp) => fs.rm(temp));
    } catch (err) {
      return whyUnwritable(err as NodeJS.ErrnoException, path.dirname(this.configPath));
    }
    if (this.reformatPending) return "config.json is not in the editor's format. Allow reformatting in the editor's main window first.";
    return this.dirty ? this.saveError : null;
  }

  /**
   * Replace the whole config (for import). In the queue, so no save or
   * external read interleaves: reads the text being replaced and hands it to
   * `keep` first — if that fails, nothing is written — then writes the new
   * config. Unsaved edits, a conflict and a pending reformat all go: the file
   * is being replaced, which the import's review says before confirming.
   * Resolves with the replaced text (null if there was no file); throws if
   * the config is invalid or the write fails.
   */
  replace(config: Config, keep: (replacedText: string | null) => Promise<void>): Promise<string | null> {
    validateConfig(structuredClone(config));
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    return this.enqueue(async () => {
      let replaced: string | null;
      try {
        replaced = await this.readFileText();
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        replaced = null;
      }
      await keep(replaced);
      this.config = structuredClone(config);
      // An imported config is migrated as one opened is, and written so (Codex, PR #6).
      migrateStateIcons(this.config);
      migratePagePanels(this.config);
      const sizes = await this.readIconSizes(this.config, this.env.homeDir);
      migrateIconFit(this.config, (icon) => sizes.get(icon) ?? null);
      this.conflict = null;
      this.fileError = null;
      this.reformatPending = false;
      this.dirty = true;
      // writeNow() compares the file with baseText before writing; it is what
      // was just read and kept.
      this.baseText = replaced ?? '';
      if (!(await this.writeNow())) throw new Error(this.saveError ?? 'config.json was not written');
      return replaced;
    });
  }

  /** Stop watching and cancel pending work. Does not write: flush() first. */
  close(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.externalTimer) clearTimeout(this.externalTimer);
    this.watcher?.close();
    this.watcher = null;
  }

  private emit(): void {
    this.onChange(this.state());
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.enqueue(() => this.writeNow());
    }, this.debounceMs);
  }

  private async readFileText(): Promise<string> {
    return fs.readFile(this.configPath, 'utf8');
  }

  /**
   * Write unsaved edits; resolves true if config.json was written. An edit applied once the text to write is
   * made — while the file is written, synced and renamed — is not in it: apply() does not wait on the queue, and a
   * person's next click can come in that time, which on an NVMe drive left idle 200 ms or more was about 44 ms
   * (measured; most likely the drive waking for the fsync). So the store stays unsaved and writes again before this
   * resolves: nothing is marked saved that was not written, and a caller that closes the store after a flush
   * (quitting, closing to the tray) loses nothing. A write that fails, or finds config.json changed by another
   * program, stops it there.
   */
  private async writeNow(): Promise<boolean> {
    let wrote = false;
    while (this.dirty && !this.conflict && !this.fileError && !this.reformatPending) {
      if (!(await this.writeOnce())) break;
      wrote = true;
    }
    return wrote;
  }

  /** One write of the config as it is now; resolves false if nothing was written. */
  private async writeOnce(): Promise<boolean> {
    // Last check before overwriting: the file must still be what the editor
    // last saw. The watcher usually reports a change first, but a write can
    // land between its event and this save.
    let onDisk: string;
    try {
      onDisk = await this.readFileText();
    } catch (err) {
      this.saveError = `cannot read config.json before saving: ${(err as Error).message}`;
      this.emit();
      return false;
    }
    if (onDisk !== this.baseText) {
      this.enterConflict(onDisk);
      return false;
    }

    const text = serializeConfig(this.config);
    try {
      await this.writeBeside(text, (temp) => fs.rename(temp, this.configPath));
    } catch (err) {
      this.saveError = `could not save config.json: ${(err as Error).message}`;
      this.emit();
      return false;
    }
    this.baseText = text;
    // Saved only if what the store holds is what was written: an edit applied meanwhile is still to write.
    this.dirty = serializeConfig(this.config) !== text;
    this.saveError = null;
    this.emit();
    return true;
  }

  /** The text, written out whole to a file of its own beside config.json, for `then` to rename or remove. Nothing is left of it if either fails. */
  private async writeBeside(text: string, then: (temp: string) => Promise<void>): Promise<void> {
    const temp = path.join(path.dirname(this.configPath), `.${path.basename(this.configPath)}.editor-${process.pid}-${++this.tempCounter}.tmp`);
    try {
      const { mode } = await fs.stat(this.configPath);
      const handle = await fs.open(temp, 'wx', mode & 0o777);
      try {
        await handle.writeFile(text, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await then(temp);
    } catch (err) {
      await fs.rm(temp, { force: true });
      throw err;
    }
  }

  private startWatching(): void {
    const name = path.basename(this.configPath);
    this.watcher = watch(path.dirname(this.configPath), (_event, filename) => {
      if (filename !== null && filename.toString() !== name) return;
      if (this.externalTimer) clearTimeout(this.externalTimer);
      this.externalTimer = setTimeout(() => {
        this.externalTimer = null;
        void this.enqueue(() => this.checkExternalChange());
      }, EXTERNAL_SETTLE_MS);
    });
    this.watcher.on('error', () => {
      // A watcher that stops reporting only loses silent reloads; writeNow()
      // still checks the file before every save.
      this.watcher?.close();
      this.watcher = null;
    });
  }

  private async checkExternalChange(): Promise<void> {
    let text: string;
    try {
      text = await this.readFileText();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        // Mid-rename by another program, or deleted. Report it; a later event
        // re-checks when the file comes back.
        this.fileError = this.dirty ? this.fileError : 'config.json is missing';
        this.emit();
        return;
      }
      throw err;
    }
    if (text === this.baseText) {
      if (this.fileError === 'config.json is missing') {
        this.fileError = null;
        this.emit();
      }
      return; // the editor's own write, or no real change
    }
    if (this.dirty) {
      this.enterConflict(text);
      return;
    }
    await this.adoptFileText(text);
    this.emit();
  }

  private enterConflict(fileText: string): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.conflict = { fileText };
    try {
      parseAndValidate(fileText);
    } catch (err) {
      this.conflict.fileError = (err as Error).message;
    }
    this.emit();
  }

  /** Take the file's text as the new base. An invalid file blocks editing but keeps the last good config on screen. */
  private async adoptFileText(text: string): Promise<void> {
    let config: Config;
    try {
      config = parseAndValidate(text);
    } catch (err) {
      this.baseText = text;
      this.fileError = (err as Error).message;
      return;
    }
    const sizes = await this.readIconSizes(config, this.env.homeDir);
    // An edit accepted while the icons were being read (apply() does not wait on the queue) would
    // be lost by adopting the file now (Codex, PR #11): the two are a conflict, as when the file
    // changes under unsaved edits.
    if (this.dirty) {
      this.enterConflict(text);
      return;
    }
    this.baseText = text;
    this.config = config;
    this.fileError = null;
    this.reformatPending = serializeConfig(this.config) !== text;
    this.migrate(sizes);
  }
}

/** Each icon file's pixel size, by the path the config writes, for converting `iconFit`. */
type IconSizes = Map<string, PixelSize>;

/**
 * The size of every icon file an older config names (none for a converted
 * one), read under the same rules as every icon (src/icon-file.ts); a file
 * that cannot be read or told is left out, and drawn at 100% from then.
 */
export async function iconSizesOf(config: Config, homeDir: string): Promise<IconSizes> {
  const sizes: IconSizes = new Map();
  // On a copy with its state icons in today's shape first: a key's resting icon still in its
  // action's old field (iconUnmuted, iconOff) becomes its own icon, which is what gets a scale (Codex, PR #11).
  const shaped = structuredClone(config);
  migrateStateIcons(shaped);
  await Promise.all(
    iconFilesToSize(shaped).map(async (icon) => {
      const file = icon === '~' ? homeDir : icon.startsWith('~/') ? path.join(homeDir, icon.slice(2)) : icon;
      try {
        const size = imageSize((await readIconFile(file, { image: false })).data);
        if (size) sizes.set(icon, size);
      } catch {
        // Unreadable: no number for it.
      }
    }),
  );
  return sizes;
}

/** Why a file could not be written in `dir`, and what to do about it where that is known. */
function whyUnwritable(err: NodeJS.ErrnoException, dir: string): string {
  if (err.code === 'EACCES') return `the folder config.json is in, ${dir}, cannot be written to. Change its permissions first.`;
  if (err.code === 'EROFS') return 'the disk config.json is on is read-only.';
  if (err.code === 'ENOSPC') return 'the disk config.json is on is full. Make room on it first.';
  return `config.json could not be written (${err.message}).`;
}

function parseAndValidate(text: string): Config {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`config.json is not valid JSON: ${(err as Error).message}`);
  }
  return validateConfig(parsed);
}
