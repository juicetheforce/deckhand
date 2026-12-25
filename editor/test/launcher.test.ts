// The launcher lifecycle (src/main/launcher.ts) with fakes: open
// or focus, close to the tray releasing everything, reopen, quit — and the
// orderings a person can produce with a tray icon, such as clicking it while a
// close is still writing edits. The same lifecycle in real Electron is
// scripts/check-tray.mjs.

import assert from 'node:assert/strict';
import { Launcher, type LauncherDeps, type LauncherWindow } from '../src/main/launcher.js';

let failures = 0;
async function check(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL ${name}\n       ${String((err as Error).stack ?? err).split('\n').slice(0, 6).join('\n       ')}`);
  }
}

class FakeWindow implements LauncherWindow {
  destroyed = false;
  minimized = false;
  focused = 0;
  private listeners: Array<() => void> = [];
  isDestroyed = () => this.destroyed;
  isMinimized = () => this.minimized;
  restore = () => {
    this.minimized = false;
  };
  show = () => undefined;
  focus = () => {
    this.focused++;
  };
  onClosed = (listener: () => void) => {
    this.listeners.push(listener);
  };
  /** The user closing it: destroyed, then 'closed'. */
  close() {
    this.destroyed = true;
    for (const l of this.listeners) l();
  }
}

/** Fakes that log every call, with a release that can be held open. */
function harness({ tray = true, closeToTray = true } = {}) {
  const log: string[] = [];
  const windows: FakeWindow[] = [];
  let holdRelease: Promise<void> | null = null;
  let failAcquire = false;
  let changed = false;
  let holdSave: Promise<void> | null = null;
  let held: 'conflict' | null = null;
  let quitBegun = false;
  const deps: LauncherDeps = {
    acquire: async () => {
      if (failAcquire) {
        failAcquire = false;
        log.push('acquire failed');
        throw new Error('config.json cannot be opened');
      }
      log.push('acquire');
    },
    release: async () => {
      log.push('release started');
      if (holdRelease) await holdRelease;
      log.push('release done');
    },
    createWindow: () => {
      const w = new FakeWindow();
      windows.push(w);
      log.push('window');
      return w;
    },
    closeToTray: async () => closeToTray,
    trayAlive: () => tray,
    quit: () => log.push('quit'),
    installChanged: () => changed,
    restart: () => log.push('restart'),
    save: async () => {
      log.push('save');
      if (holdSave) await holdSave;
      return held;
    },
    quitBegun: () => quitBegun,
  };
  return {
    launcher: new Launcher(deps),
    log,
    windows,
    hold() {
      let let_go!: () => void;
      holdRelease = new Promise((r) => (let_go = r));
      return () => {
        holdRelease = null;
        let_go();
      };
    },
    failNextAcquire() {
      failAcquire = true;
    },
    /** `scripts/install.sh update` replacing the editor on disk. */
    install() {
      changed = true;
    },
    /** The installer putting the previous version back. */
    rollBack() {
      changed = false;
    },
    /** Relaunch's write held open until the function this returns is called. */
    holdSave() {
      let let_go!: () => void;
      holdSave = new Promise((r) => (let_go = r));
      return () => {
        holdSave = null;
        let_go();
      };
    },
    /** Edits that cannot be written, or can again. */
    cannotSave(why: 'conflict' | null) {
      held = why;
    },
    /** A quit begun without the launcher: a signal, the session ending. */
    quitElsewhere() {
      quitBegun = true;
    },
  };
}

/** Let the launcher's queued turns run. */
const settle = () => new Promise((r) => setTimeout(r, 10));

await check('opening acquires, then makes a window; opening again brings that window forward, acquiring nothing', async () => {
  const h = harness();
  await h.launcher.open();
  h.windows[0].minimized = true;
  await h.launcher.open();
  assert.deepEqual(h.log, ['acquire', 'window']);
  assert.equal(h.windows.length, 1);
  assert.equal(h.windows[0].focused, 1);
  assert.equal(h.windows[0].minimized, false, 'a minimised window is restored');
  assert.deepEqual(h.launcher.state(), { windowOpen: true, holding: true });
});

await check('closing goes to the tray: everything is released and nothing quits; opening again acquires and makes a new window', async () => {
  const h = harness();
  await h.launcher.open();
  h.windows[0].close();
  await settle();
  assert.deepEqual(h.launcher.state(), { windowOpen: false, holding: false });
  await h.launcher.open();
  assert.deepEqual(h.log, ['acquire', 'window', 'release started', 'release done', 'acquire', 'window']);
  assert.equal(h.windows.length, 2);
});

await check('with close-to-tray turned off, closing quits and releases nothing itself (before-quit writes the edits)', async () => {
  const h = harness({ closeToTray: false });
  await h.launcher.open();
  h.windows[0].close();
  await settle();
  assert.deepEqual(h.log, ['acquire', 'window', 'quit']);
});

await check('with no tray icon, closing quits: never a running editor with nothing to click', async () => {
  const h = harness({ tray: false });
  await h.launcher.open();
  h.windows[0].close();
  await settle();
  assert.deepEqual(h.log, ['acquire', 'window', 'quit']);
});

await check('a tray click while the close is still writing waits for it, then acquires afresh', async () => {
  const h = harness();
  await h.launcher.open();
  const letGo = h.hold();
  h.windows[0].close();
  await settle();
  const reopened = h.launcher.open();
  await settle();
  assert.deepEqual(h.log, ['acquire', 'window', 'release started'], 'nothing may open on a store being closed');
  letGo();
  await reopened;
  assert.deepEqual(h.log, ['acquire', 'window', 'release started', 'release done', 'acquire', 'window']);
  assert.deepEqual(h.launcher.state(), { windowOpen: true, holding: true });
});

await check('opened again before the close is handled: the new window keeps what is held, nothing is released', async () => {
  const h = harness();
  await h.launcher.open();
  h.windows[0].close();
  await h.launcher.open(); // runs after the close's turn, which queued first
  await settle();
  // Either order is safe; what must hold is that the editor ends open and holding, with one window live.
  assert.deepEqual(h.launcher.state(), { windowOpen: true, holding: true });
  assert.equal(h.windows.filter((w) => !w.destroyed).length, 1);
});

await check('Quit quits, and nothing opens after it', async () => {
  const h = harness();
  await h.launcher.open();
  h.launcher.quit();
  await h.launcher.open();
  assert.deepEqual(h.log, ['acquire', 'window', 'quit']);
});

await check('an open that fails does not wedge the launcher: the next one works', async () => {
  const h = harness();
  h.failNextAcquire();
  await assert.rejects(h.launcher.open(), /cannot be opened/);
  await h.launcher.open();
  assert.deepEqual(h.log, ['acquire failed', 'acquire', 'window']);
});

await check('reopened from the tray after an install: restarts instead of making a window, and nothing opens after', async () => {
  // A window made now would load the new page against
  // this old main process.
  const h = harness();
  await h.launcher.open();
  h.windows[0].close();
  await settle();
  h.install();
  await h.launcher.open();
  await h.launcher.open();
  assert.deepEqual(h.log, ['acquire', 'window', 'release started', 'release done', 'restart']);
  assert.equal(h.windows.length, 1, 'a window was made after the install');
});

await check('a window already open when the install happens is only brought forward: it and this process still match', async () => {
  const h = harness();
  await h.launcher.open();
  h.install();
  await h.launcher.open();
  assert.deepEqual(h.log, ['acquire', 'window']);
  assert.equal(h.windows[0].focused, 1);
});

await check('the first open of a changed install restarts before acquiring anything', async () => {
  const h = harness();
  h.install();
  await h.launcher.open();
  assert.deepEqual(h.log, ['restart']);
});

await check('Relaunch writes first, then restarts; a second click while it writes restarts nothing more', async () => {
  const h = harness();
  await h.launcher.open();
  h.install();
  const letGo = h.holdSave();
  const clicks = [h.launcher.relaunch(), h.launcher.relaunch()];
  await settle();
  assert.deepEqual(h.log, ['acquire', 'window', 'save'], 'it restarted before the edits were written');
  letGo();
  assert.deepEqual(await Promise.all(clicks), [null, null]);
  assert.deepEqual(h.log, ['acquire', 'window', 'save', 'restart']);
});

await check('Relaunch with edits that cannot be written: says why, restarts nothing, and works once they can be', async () => {
  const h = harness();
  await h.launcher.open();
  h.install();
  h.cannotSave('conflict');
  assert.equal(await h.launcher.relaunch(), 'conflict');
  assert.deepEqual(h.log, ['acquire', 'window', 'save']);
  h.cannotSave(null);
  assert.equal(await h.launcher.relaunch(), null);
  assert.deepEqual(h.log, ['acquire', 'window', 'save', 'save', 'restart']);
});

await check('an install rolled back while Relaunch writes: nothing restarts, and the editor goes on', async () => {
  const h = harness();
  await h.launcher.open();
  h.install();
  const letGo = h.holdSave();
  const click = h.launcher.relaunch();
  await settle();
  h.rollBack();
  letGo();
  assert.equal(await click, null);
  h.windows[0].close();
  await settle();
  assert.deepEqual(h.log, ['acquire', 'window', 'save', 'release started', 'release done']);
});

for (const [what, act, then] of [
  ["the tray's Quit", (h: ReturnType<typeof harness>) => h.launcher.quit(), ['quit']],
  ['a quit begun elsewhere', (h: ReturnType<typeof harness>) => h.quitElsewhere(), []],
  ['the window closed', (h: ReturnType<typeof harness>) => h.windows[0].close(), ['release started', 'release done']],
] as const) {
  await check(`${what} while Relaunch writes wins: nothing restarts, even with edits that could not be written`, async () => {
    for (const held of [null, 'conflict'] as const) {
      const h = harness();
      await h.launcher.open();
      h.install();
      h.cannotSave(held);
      const letGo = h.holdSave();
      const click = h.launcher.relaunch();
      await settle();
      act(h);
      letGo();
      assert.equal(await click, null);
      await settle();
      assert.deepEqual(h.log, ['acquire', 'window', 'save', ...then]);
    }
  });
}

await check('Relaunch with no window open does nothing', async () => {
  const h = harness();
  h.install();
  assert.equal(await h.launcher.relaunch(), null);
  assert.deepEqual(h.log, []);
});

console.log(failures === 0 ? '\nlauncher: all checks passed' : `\nlauncher: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
