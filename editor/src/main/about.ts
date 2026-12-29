import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Settings' ABOUT: which Deckhand this is, and where its releases are. Whether
 * a newer one exists is updates.ts: it says so and links to that release's
 * page, whose notes carry the update command — nothing is downloaded.
 */

/** Where every release and its installer are listed. Fixed here: the page never names a URL to open. */
export const RELEASES_URL = 'https://github.com/juicetheforce/deckhand/releases';

/**
 * `VERSION` in the app directory, written by the installer: a release's tag
 * (`scripts/release.sh`), or `git describe` for a developer install. The
 * installed editor lives in that directory (`<app>/editor/`), and its bundled
 * `dist/main/` is three levels below it — the same reckoning as
 * builtin-icons.ts's checkout path. It reads what is on disk now, which an
 * install replaces under a running editor, so main.ts reads it once at its
 * start (`startedFrom`), for About and the update check, and again to see
 * whether it should restart. Null when there is none: an editor run from a
 * checkout. A check may name a file of its own.
 */
export function editorVersion(file: string = path.resolve(import.meta.dirname, '../../../VERSION')): string | null {
  try {
    const text = readFileSync(file, 'utf8').trim();
    return text === '' ? null : text;
  } catch {
    return null;
  }
}

/**
 * Open the releases page in the browser with `gio open`: GLib's own opener,
 * which the installer already requires for app keys, and which goes through
 * no portal outside a sandbox. Not Electron's shell.openExternal: this
 * Electron's binary carries the OpenURI portal's name, so it may use it, and
 * Deckhand uses no portal (ARCHITECTURE). Detached, so the browser outlives
 * the editor. A browser that then fails to open is not seen here; if gio
 * itself cannot run, the error the page shows names the URL, to copy.
 *
 * In a check (`checkLog` set) nothing is opened: the URL is appended to that
 * file instead, so a check can see what would have been.
 */
export function openReleases(checkLog: string | null): Promise<{ ok: true } | { ok: false; error: string }> {
  return openInBrowser(RELEASES_URL, checkLog);
}

/** Open a URL the main process chose in the browser, as openReleases does — never one a page sends. */
export function openInBrowser(url: string, checkLog: string | null): Promise<{ ok: true } | { ok: false; error: string }> {
  if (checkLog !== null) {
    appendFileSync(checkLog, `${url}\n`);
    return Promise.resolve({ ok: true });
  }
  return new Promise((resolve) => {
    const child = spawn('gio', ['open', url], { detached: true, stdio: 'ignore' });
    child.once('error', (err) => resolve({ ok: false, error: `could not open the browser (${err.message}): ${url}` }));
    child.once('spawn', () => {
      child.unref();
      resolve({ ok: true });
    });
  });
}
