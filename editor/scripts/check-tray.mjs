// The editor as a launcher, end to end in real Electron.
//
// Runs itself under dbus-run-session on a private bus with no service
// directories, so the tray icon registers there and never in the desktop's
// panel — and nothing the check starts outlives it. The editor runs in its
// "tray" check mode (src/main/main.ts): the renderer is the ordinary editor,
// and this script drives the lifecycle over stdin, one command per line,
// through the tray's real click and menu handlers and a real window close.
//
// What is checked from outside the editor, not only from its own report: the
// harness daemon sees the socket close and reopen; config.json holds an edit
// made just before closing; a real second launch exits and brings the first
// forward; the renderer process is gone while the editor sits in the tray; and
// an install — a VERSION file of the check's own changing under an editor in
// the tray — restarts it, a new process that only the pid file can show, while
// an editor whose window is open across one is never restarted, Settings
// opened however it may be. Its Relaunch prompt is check-relaunch.mjs's.
//
// Usage: npm run check:tray   (builds first)

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inPage, onPrivateBus, startEditor as startEditorAt, stateOf, until } from './lib/drive-editor.mjs';

await onPrivateBus('DECKHAND_TRAY_PRIVATE_BUS');

const editorRoot = path.join(import.meta.dirname, '..');
const repoRoot = path.join(editorRoot, '..');
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-tray-'));
const configDir = path.join(scratch, 'config');
const stateDir = path.join(scratch, 'state');
await fs.mkdir(configDir);
process.env.DECKHAND_CONFIG_DIR = configDir;
process.env.DECKHAND_INPUT_BIN = path.join(repoRoot, 'scripts/test/fake-input-helper.mjs');
const { FakeDeck, startDaemon, reloadLikeTheDaemon, sleep } = await import(pathToFileURL(path.join(repoRoot, 'scripts/test/control-harness.mjs')).href);
const virtualPower = await import(pathToFileURL(path.join(repoRoot, 'dist/services/virtual-power.js')).href);
const electronPath = (await import('electron')).default;

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (err) {
    failures++;
    console.log(`FAIL  ${name}\n      ${err.message.split('\n').join('\n      ')}`);
  }
}

const SERIAL = 'TRAY-XL';
const CONFIG = { profiles: { default: { name: 'Default', layouts: { [SERIAL]: { startPage: 'main', pages: { main: { name: 'Main', buttons: {} } } } } } } };
await fs.writeFile(path.join(configDir, 'config.json'), JSON.stringify(CONFIG, null, 2) + '\n');
const daemon = await startDaemon(scratch, CONFIG);
await daemon.attach(SERIAL, new FakeDeck());
const stopWatching = await reloadLikeTheDaemon(daemon);
const connections = () => daemon.control['connections'].size;

const env = {
  ...process.env,
  DECKHAND_EDITOR_CHECK: 'tray',
  DECKHAND_CONFIG_DIR: configDir,
  DECKHAND_STATE_DIR: stateDir,
  DECKHAND_SOCKET: daemon.socket,
  DECKHAND_BUILTIN_ICONS: path.join(repoRoot, 'assets', 'icons'),
};
delete env.ELECTRON_RUN_AS_NODE;

const startEditor = () => startEditorAt(electronPath, editorRoot, env);

/** Every process descended from pid, with its Chromium --type (or "main"). */
function processTree(pid) {
  const children = new Map();
  for (const entry of readdirSync('/proc').filter((e) => /^\d+$/.test(e))) {
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      if (!children.has(ppid)) children.set(ppid, []);
      children.get(ppid).push(Number(entry));
    } catch {
      // Gone already.
    }
  }
  const out = [];
  const walk = (p) => {
    try {
      // Chromium rewrites its children's command lines into one space-separated
      // string, so the flag is matched rather than read as an argument.
      const type = /--type=([^\s\0]+)/.exec(readFileSync(`/proc/${p}/cmdline`, 'utf8'))?.[1] ?? 'main';
      // PSS, not RSS: shared pages are divided between the processes sharing
      // them, so the sum is what the editor costs rather than an overcount.
      const pssKb = Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${p}/smaps_rollup`, 'utf8'))?.[1] ?? 0);
      out.push({ pid: p, type, pssKb });
    } catch {
      return;
    }
    for (const c of children.get(p) ?? []) walk(c);
  };
  walk(pid);
  return out;
}
const types = (tree) => tree.map((p) => p.type).sort();
const pssMb = (tree) => Math.round(tree.reduce((sum, p) => sum + p.pssKb, 0) / 1024);
/** "main 90, gpu-process 60, ..." in MB, largest first. */
const byType = (tree) => tree.map((p) => [p.type, Math.round(p.pssKb / 1024)]).sort((a, b) => b[1] - a[1]).map(([t, mb]) => `${t} ${mb}`).join(', ');

// --- The lifecycle ----------------------------------------------------------

const editor = startEditor();
const results = {};
results.ready = (await until(() => editor.reports.some((r) => r.event === 'ready'), 30_000)) ? editor.reports.find((r) => r.event === 'ready') : null;
results.connectedAtStart = await until(() => connections() === 1);
await sleep(1500); // let the renderer settle before measuring it
results.openTree = processTree(editor.child.pid);

// An edit, then the window closed at once — inside the 400 ms autosave delay.
const at = { profile: 'default', serial: SERIAL, page: 'main', key: '0' };
editor.send(`edit ${JSON.stringify({ kind: 'setLabel', at, label: 'written on close' })}`);
editor.send('close');
results.releasedToTray = await until(async () => {
  const s = await stateOf(editor);
  return s && !s.windowOpen && !s.storeOpen && !s.holding;
});
results.trayState = await stateOf(editor);
results.socketClosed = await until(() => connections() === 0);
results.aliveInTray = editor.exited === null;
await sleep(1500); // Chromium tears the renderer down after the window goes
results.trayTree = processTree(editor.child.pid);
results.labelWritten = JSON.parse(await fs.readFile(path.join(configDir, 'config.json'), 'utf8')).profiles.default.layouts[SERIAL].pages.main.buttons?.['0']?.label ?? null;

// A second launch: it exits, and the first comes forward.
const second = startEditor();
results.secondExited = await until(() => second.exited !== null);
results.secondExitCode = second.exited?.code ?? null;
results.reopenedBySecondLaunch = await until(() => editor.reports.some((r) => r.event === 'second-instance' && r.windowOpen && r.storeOpen));
results.reconnectedAfterSecondLaunch = await until(() => connections() === 1);

// A tray click while open: no second window, no second connection.
editor.send('click');
await sleep(500);
results.clickWhileOpen = await stateOf(editor);
results.connectionsAfterClickWhileOpen = connections();

// Close, then the tray click reopens.
editor.send('close');
results.closedAgain = await until(async () => !(await stateOf(editor)).holding);
editor.send('click');
results.clickReopens = await until(async () => {
  const s = await stateOf(editor);
  return s.windowOpen && s.storeOpen;
});
results.clickReconnects = await until(() => connections() === 1);

// Close, then the menu's Open reopens.
editor.send('close');
await until(async () => !(await stateOf(editor)).holding);
editor.send('menu Open Deckhand');
results.menuOpenReopens = await until(async () => {
  const s = await stateOf(editor);
  return s.windowOpen && s.storeOpen;
});

// Turn off virtual decks, with no window open and nothing held: every one that is on is off at the daemon.
editor.send('close');
await until(async () => !(await stateOf(editor)).holding);
const asked = [];
virtualPower.setKnownDecks(() => new Set(['deck-a', 'deck-b']));
virtualPower.subscribe((deck) => asked.push(deck));
editor.send('menu Turn off virtual decks');
results.decksOff = await until(() => asked.length === 2);
results.decksOffWindow = (await stateOf(editor)).windowOpen;
results.decksOffLeft = await until(() => connections() === 0);

// The menu's Quit ends it.
editor.send('menu Quit Deckhand');
results.quitExited = await until(() => editor.exited !== null);
results.quitExitCode = editor.exited?.code ?? null;
results.socketClosedAfterQuit = await until(() => connections() === 0);

// --- With close-to-tray turned off, closing quits ---------------------------

await fs.mkdir(path.join(stateDir, 'editor'), { recursive: true });
await fs.writeFile(path.join(stateDir, 'editor', 'preferences.json'), JSON.stringify({ closeToTray: false }) + '\n');
const noTray = startEditor();
await until(() => noTray.reports.some((r) => r.event === 'ready'), 30_000);
await until(() => connections() === 1);
noTray.send('close');
results.closeQuitsWhenOff = await until(() => noTray.exited !== null);
results.closeQuitsExitCode = noTray.exited?.code ?? null;

for (const e of [editor, second, noTray]) if (e.exited === null) e.child.kill();

// --- An install while the editor is running ---------------------------------
//
// scripts/install.sh update replaces the editor on disk; an editor in the tray
// would then open the new page against its old main process. The check stands
// in for the install by changing a VERSION file the editor reads in place of
// the app directory's, and nothing else: the page and the main process on disk
// stay the same, as an install changing only the main process leaves the page.
// It counts the editors that start from a pid file: a restart is a new process
// this script never spawned.

await fs.rm(path.join(stateDir, 'editor', 'preferences.json'), { force: true }); // close to the tray again
// A signal, as `kill` or the session ending sends one, with the window open and nothing to write: it quits, and does not go to the tray.
const signalled = startEditor();
await until(() => signalled.reports.some((r) => r.event === 'ready'), 30_000);
await until(() => connections() === 1);
await sleep(700); // past the autosave of anything the store converted on opening
results.nothingToWrite = (await fs.readFile(path.join(configDir, 'config.json'), 'utf8')).includes('written on close');
signalled.child.kill('SIGTERM');
results.signalQuits = await until(() => signalled.exited !== null, 10_000);
results.signalExitCode = signalled.exited?.code ?? null;
if (signalled.exited === null) signalled.child.kill('SIGKILL');
await until(() => signalled.exited !== null && connections() === 0);

const versionFile = path.join(scratch, 'VERSION');
const pidFile = path.join(scratch, 'editor-pids');
const pids = async () => (await fs.readFile(pidFile, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(Number);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const installEnv = { ...env, DECKHAND_CHECK_VERSION_FILE: versionFile, DECKHAND_CHECK_PID_FILE: pidFile };
const relaunched = [];
/** Settings opened as the tray check does (openSettings in main), and its page loaded. */
const settingsUp = async (e) =>
  (await until(async () => (await stateOf(e))?.settingsOpen === true)) &&
  until(async () => (await inPage(e, 'settings', "document.querySelector('.settings-footer') !== null").catch(() => false)) === true);
/** Close Settings from its page; the click waits until the page has answered, or the answer is lost with the window. */
const closeSettings = async (e) => {
  await inPage(e, 'settings', '(setTimeout(() => window.deckhand.closeSettings(), 0), true)');
  return until(async () => (await stateOf(e))?.settingsOpen === false);
};
const toTray = async (e) => {
  e.send('close');
  return until(async () => !(await stateOf(e))?.holding && connections() === 0);
};
/** A new editor in the pid file, and whether it connected and stayed up without restarting again. */
const restartedEditor = async () => {
  const pid = (await until(async () => (await pids()).length === 2, 30_000)) ? (await pids())[1] : null;
  if (pid) relaunched.push(pid);
  const connects = pid !== null && (await until(() => connections() === 1, 30_000));
  await sleep(2000);
  return { pid, connects, staysUp: pid !== null && alive(pid) && (await pids()).length === 2 };
};
/** Stop the scenario's editors: those it restarted into, and its own if it never exited. */
const stopRelaunched = async (own) => {
  const pidsStopped = relaunched.splice(0);
  // SIGKILL: an editor with its window open may not quit on SIGTERM (a relaunched one here was still running 15 s later).
  for (const pid of pidsStopped) if (alive(pid)) process.kill(pid, 'SIGKILL');
  if (own.exited === null) own.child.kill('SIGKILL');
  // Until every one has exited: one still running holds the single-instance lock, and the next would start as a second launch.
  await until(() => own.exited !== null && pidsStopped.every((pid) => !alive(pid)) && connections() === 0, 15_000);
};

// 1. In the tray, then installed over, then clicked.
await fs.writeFile(versionFile, 'v1.0.0-check\n');
const stale = startEditorAt(electronPath, editorRoot, installEnv);
await until(() => stale.reports.some((r) => r.event === 'ready'), 30_000);
await until(() => connections() === 1);
results.staleInTray = await toTray(stale);
// Nothing changed yet: a click just reopens.
stale.send('click');
results.unchangedReopens = await until(async () => (await stateOf(stale))?.windowOpen === true);
await toTray(stale);
// The same version installed again (one commit installed twice): the same build, so no restart.
await fs.writeFile(versionFile, 'v1.0.0-check\n');
stale.send('click');
results.sameVersionReopens = await until(async () => (await stateOf(stale))?.windowOpen === true);
await toTray(stale);
// Mid-install, VERSION is not there (the app directory moved aside): not "changed".
await fs.rm(versionFile);
stale.send('click');
results.noVersionReopens = await until(async () => (await stateOf(stale))?.windowOpen === true);
await toTray(stale);
await fs.writeFile(versionFile, 'v1.0.1-check\n'); // the install
stale.send('click');
results.staleExited = await until(() => stale.exited !== null, 15_000);
results.staleExitCode = stale.exited?.code ?? null;
results.restarted = await restartedEditor();
await stopRelaunched(stale);

// 2. Open across the install, Settings open too: About answers with the version the editor started from, and nothing
// restarts the editor while its window is open — not by itself, and not by Settings, however it is asked for — so what
// the page holds stays. A tray click brings the window forward. Closed, the next window restarts it.
await fs.rm(pidFile, { force: true });
await fs.writeFile(versionFile, 'v2.0.0-check\n');
const openAcross = startEditorAt(electronPath, editorRoot, installEnv);
await until(() => openAcross.reports.some((r) => r.event === 'ready'), 30_000);
await until(() => connections() === 1);
openAcross.send('settings');
await settingsUp(openAcross);
results.aboutBefore = await inPage(openAcross, 'settings', 'window.deckhand.appVersion()');
// Something only this page holds, as a pick waiting for its second choice or Edit layout's Discard does: a restart would lose it.
await inPage(openAcross, 'editor', "(window.__heldByThePage = 'still here', true)");
await fs.writeFile(versionFile, 'v2.0.1-check\n'); // the install
await sleep(2000); // long enough for anything that would restart by itself to have done so
const across = openAcross.exited === null ? await stateOf(openAcross) : null;
results.openAcrossStillOpen = across?.windowOpen === true && across?.settingsOpen === true && openAcross.exited === null;
/** The editor is the one that started, unrestarted, and its page still holds what it was given. */
const stayed = async () =>
  openAcross.exited === null &&
  (await pids()).length === 1 &&
  !openAcross.lines.some((line) => line.endsWith('; restarting')) &&
  (await inPage(openAcross, 'editor', 'window.__heldByThePage').catch(() => null)) === 'still here';
// Only if it is still running: restarted, the verdicts below say so by name instead of the run stopping here.
if (results.openAcrossStillOpen) {
  results.aboutAcross = await inPage(openAcross, 'settings', 'window.deckhand.appVersion()');
  await closeSettings(openAcross);
  // Every way Settings is asked for: from the editor's window — the gear, a link to a section (an integration's, a
  // key's failure, the library's "set it up"), main's own call — and twice at once. There is none from the tray.
  results.settingsWays = {};
  for (const [way, ask] of [
    ['the gear', () => inPage(openAcross, 'editor', "(setTimeout(() => document.querySelector('.toolbar-settings').click(), 0), true)")],
    ['a link to a section', () => inPage(openAcross, 'editor', "(setTimeout(() => window.deckhand.openSettings('discord'), 0), true)")],
    ["main's own call", async () => openAcross.send('settings')],
    ['twice at once', async () => openAcross.send('settings\nsettings')],
  ]) {
    if (openAcross.exited !== null) break;
    await ask().catch(() => undefined);
    const opened = await settingsUp(openAcross);
    await sleep(1000);
    results.settingsWays[way] = { opened, stayed: await stayed(), windows: (await stateOf(openAcross))?.windows ?? null };
    if (opened && results.aboutInNewSettings === undefined) results.aboutInNewSettings = await inPage(openAcross, 'settings', 'window.deckhand.appVersion()');
    if (openAcross.exited === null) await closeSettings(openAcross);
  }
  if (openAcross.exited === null) {
    openAcross.send('click');
    await sleep(1500);
    results.clickWhileOpenStayed = await stayed();
    await toTray(openAcross);
    openAcross.send('click');
    results.closedThenRestarts = await until(() => openAcross.exited !== null, 15_000);
  }
}
results.settingsRestarted = await restartedEditor();
await stopRelaunched(openAcross);

// 3. Run from a checkout: no VERSION at all, so the build itself is the stamp — any of the built files rebuilt
// restarts it, and one missing mid-rebuild is not a change. A directory stands in for dist/, with a file of its own
// under each name the editor loads from: the main bundle, the preload and the page.
const buildDir = path.join(scratch, 'dist');
const BUILT = ['main/main.js', 'preload/preload.cjs', 'renderer/index.html'];
const writeBuild = async () => {
  for (const file of BUILT) {
    await fs.mkdir(path.dirname(path.join(buildDir, file)), { recursive: true });
    await fs.writeFile(path.join(buildDir, file), `${file} 1`);
  }
};
const checkoutEnv = { ...installEnv, DECKHAND_CHECK_VERSION_FILE: path.join(scratch, 'no-such-VERSION'), DECKHAND_CHECK_BUILD_DIR: buildDir };
const startCheckout = async () => {
  await fs.rm(pidFile, { force: true });
  await writeBuild();
  const e = startEditorAt(electronPath, editorRoot, checkoutEnv);
  await until(() => e.reports.some((r) => r.event === 'ready'), 30_000);
  await until(() => connections() === 1);
  return e;
};
const reopens = async (e) => {
  e.send('click');
  const opened = await until(async () => (await stateOf(e))?.windowOpen === true);
  await toTray(e);
  return opened;
};
const checkout = await startCheckout();
checkout.send('settings');
await settingsUp(checkout);
results.checkoutAbout = await inPage(checkout, 'settings', 'window.deckhand.appVersion()');
await closeSettings(checkout);
await toTray(checkout);
results.checkoutUnchangedReopens = await reopens(checkout);
await fs.rm(path.join(buildDir, 'preload/preload.cjs')); // mid-rebuild
results.checkoutMissingReopens = await reopens(checkout);
await fs.writeFile(path.join(buildDir, 'preload/preload.cjs'), 'preload/preload.cjs 1'); // back, the same
results.checkoutSameReopens = await reopens(checkout);
results.rebuilt = {};
for (const file of BUILT) {
  const e = file === BUILT[0] ? checkout : await startCheckout();
  if (e !== checkout) await toTray(e);
  await fs.writeFile(path.join(buildDir, file), `${file} 2`); // the rebuild
  e.send('click');
  const exited = await until(() => e.exited !== null, 15_000);
  results.rebuilt[file] = { exited, restarted: await restartedEditor() };
  await stopRelaunched(e);
}

// --- Verdicts -----------------------------------------------------------------

check('the editor starts with a tray icon, a window, config.json open and the daemon connected', () => {
  assert.ok(results.ready, `no ready report\nstderr:\n${editor.stderr}`);
  assert.equal(results.ready.trayAlive, true);
  assert.deepEqual(results.ready.menu, ['Open Deckhand', 'Turn off virtual decks', 'Quit Deckhand']);
  assert.equal(results.ready.windowOpen, true);
  assert.equal(results.ready.storeOpen, true);
  assert.equal(results.connectedAtStart, true, 'the harness daemon never saw the editor connect');
});
check('closing the window goes to the tray: still running, config.json closed, the socket closed at the daemon', () => {
  assert.equal(results.releasedToTray, true, `state: ${JSON.stringify(results.trayState)}`);
  assert.equal(results.aliveInTray, true, 'the editor exited');
  assert.equal(results.trayState.daemonConnected, false);
  assert.equal(results.socketClosed, true, `the daemon still has ${connections()} connection(s)`);
});
check('in the tray, the renderer is gone: only processes with no page are left', () => {
  assert.ok(types(results.openTree).includes('renderer'), `no renderer while open, so its absence proves nothing: ${types(results.openTree)}`);
  assert.ok(!types(results.trayTree).includes('renderer'), `a renderer is still running in the tray: ${types(results.trayTree)}`);
});
check('an edit made just before closing was written to config.json', () => assert.equal(results.labelWritten, 'written on close'));
check('launching again exits the second copy and brings the first forward, reconnected', () => {
  assert.equal(results.secondExited, true, 'the second launch kept running');
  assert.equal(results.secondExitCode, 0);
  assert.equal(results.reopenedBySecondLaunch, true);
  assert.equal(results.reconnectedAfterSecondLaunch, true);
});
check('a tray click while open brings the window forward: no second window, no second connection', () => {
  assert.equal(results.clickWhileOpen.windowOpen, true);
  assert.equal(results.connectionsAfterClickWhileOpen, 1);
});
check('after closing, a tray click reopens the editor and reconnects', () => {
  assert.equal(results.closedAgain, true);
  assert.equal(results.clickReopens, true);
  assert.equal(results.clickReconnects, true);
});
check("after closing, the menu's Open reopens the editor", () => assert.equal(results.menuOpenReopens, true));
check('Turn off virtual decks: every one that is on, with no window opened and no connection left', () => assert.deepEqual([results.decksOff, results.decksOffWindow, results.decksOffLeft], [true, false, true]));
check("the menu's Quit exits cleanly and closes the socket", () => {
  assert.equal(results.quitExited, true);
  assert.equal(results.quitExitCode, 0);
  assert.equal(results.socketClosedAfterQuit, true);
});
check('with close-to-tray turned off in preferences.json, closing the window quits', () => {
  assert.equal(results.closeQuitsWhenOff, true);
  assert.equal(results.closeQuitsExitCode, 0);
});

check('a signal with the window open and nothing unsaved quits the editor: it does not go to the tray', () => {
  assert.equal(results.nothingToWrite, true);
  assert.equal(results.signalQuits, true, 'still running 10 s after SIGTERM');
  assert.equal(results.signalExitCode, 0);
});

check('in the tray with nothing installed, a click just reopens', () => {
  assert.equal(results.staleInTray, true);
  assert.equal(results.unchangedReopens, true);
});
check('the same version installed again, or VERSION missing mid-install: a click just reopens, no restart', () => {
  assert.equal(results.sameVersionReopens, true, 'the same version restarted it');
  assert.equal(results.noVersionReopens, true, 'a missing VERSION restarted it');
});
check('installed over while in the tray — only VERSION changed — a click restarts it: the old process exits and a new one starts, connects and stays up', () => {
  assert.equal(results.staleExited, true, 'the stale editor did not exit');
  assert.equal(results.staleExitCode, 0);
  assert.ok(results.restarted.pid, 'no new editor started');
  assert.equal(results.restarted.connects, true, 'the restarted editor never opened (no connection)');
  assert.equal(results.restarted.staysUp, true, 'the restarted editor did not stay up, or restarted again');
});
check('open across an install, About answers with the version the editor started from, and nothing restarts by itself', () => {
  assert.equal(results.aboutBefore, 'v2.0.0-check');
  assert.equal(results.openAcrossStillOpen, true, 'the open windows were disturbed by the install alone');
  assert.equal(results.aboutAcross, 'v2.0.0-check', 'About read the new VERSION from disk');
});
check('open across an install, Settings opens without restarting the editor, however it is asked for, and what the page holds stays', () => {
  for (const way of ['the gear', 'a link to a section', "main's own call", 'twice at once']) {
    const got = results.settingsWays?.[way];
    assert.ok(got, `${way}: not tried (the editor had gone)`);
    assert.equal(got.opened, true, `${way}: Settings did not open`);
    assert.equal(got.stayed, true, `${way}: the editor restarted, or its page lost what it held`);
    assert.equal(got.windows, 2, `${way}: ${got.windows} windows, not the editor's and one Settings`);
  }
  assert.equal(results.aboutInNewSettings, 'v2.0.0-check', 'a Settings window opened after the install named the new version');
});
check('open across an install, a tray click brings the window forward and restarts nothing; closed, the next window restarts it', () => {
  assert.notEqual(results.clickWhileOpenStayed, undefined, 'not tried: the editor had already restarted before the tray click');
  assert.equal(results.clickWhileOpenStayed, true, 'a tray click restarted an editor whose window was open');
  assert.equal(results.closedThenRestarts, true, 'the next window after closing did not restart');
  assert.ok(results.settingsRestarted.pid, 'no new editor started');
  assert.equal(results.settingsRestarted.staysUp, true, 'the restarted editor did not stay up, or restarted again');
});
check('run from a checkout (no VERSION): About has no version; any built file rebuilt restarts it at the next window, and one missing mid-rebuild does not', () => {
  assert.equal(results.checkoutAbout, null);
  assert.equal(results.checkoutUnchangedReopens, true);
  assert.equal(results.checkoutMissingReopens, true, 'a missing built file restarted it');
  assert.equal(results.checkoutSameReopens, true, 'the same build back restarted it');
  for (const file of BUILT) {
    assert.equal(results.rebuilt[file].exited, true, `${file} rebuilt: no restart`);
    assert.ok(results.rebuilt[file].restarted.pid, `${file} rebuilt: no new editor started`);
    assert.equal(results.rebuilt[file].restarted.staysUp, true, `${file} rebuilt: the restarted editor did not stay up, or restarted again`);
  }
});

console.log(`\nmemory (PSS, MB): open ${pssMb(results.openTree)} (${byType(results.openTree)}); in the tray ${pssMb(results.trayTree)} (${byType(results.trayTree)})`);

stopWatching();
await daemon.stop();
// Retries: Electron's helper processes write to userData for a moment after
// the editor exits, so the first rmdir can meet ENOTEMPTY (check:failures did).
await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
