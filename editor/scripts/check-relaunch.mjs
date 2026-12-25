// The Relaunch prompt, end to end in real Electron: an editor whose window is
// open across an install shows it in the Update pill's place, and restarts only
// when it is clicked.
//
// Driven like check-tray.mjs (scripts/lib/drive-editor.mjs), on a private bus. A
// VERSION file of the check's own stands in for the install, and the editors
// that start are counted from a pid file: a restart is a process this script
// never spawned. The windows are never shown, so focus is the event the
// compositor would send, and a mouse click the events the page would be given.
//
// Usage: npm run check:relaunch   (builds first)

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inPage, onPrivateBus, startEditor as startEditorAt, stateOf, until } from './lib/drive-editor.mjs';

await onPrivateBus('DECKHAND_RELAUNCH_PRIVATE_BUS');

const editorRoot = path.join(import.meta.dirname, '..');
const repoRoot = path.join(editorRoot, '..');
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-relaunch-'));
const configDir = path.join(scratch, 'config');
const stateDir = path.join(scratch, 'state');
await fs.mkdir(configDir);
process.env.DECKHAND_CONFIG_DIR = configDir;
process.env.DECKHAND_INPUT_BIN = path.join(repoRoot, 'scripts/test/fake-input-helper.mjs');
const { FakeDeck, startDaemon, reloadLikeTheDaemon, sleep } = await import(pathToFileURL(path.join(repoRoot, 'scripts/test/control-harness.mjs')).href);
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

const SERIAL = 'RELAUNCH-XL';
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


const results = {};
const at = { profile: 'default', serial: SERIAL, page: 'main', key: '0' };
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

const configPath = path.join(configDir, 'config.json');
const CONFIG_TEXT = JSON.stringify(CONFIG, null, 2) + '\n';
const labelOnDisk = async () => JSON.parse(await fs.readFile(configPath, 'utf8')).profiles.default.layouts[SERIAL].pages.main.buttons?.['0']?.label ?? null;
const install = (version) => fs.writeFile(versionFile, `${version}\n`);
/** An editor from VERSION `version`, started afresh (its own pid file), with config.json written as `configText` first. */
const startInstalled = async (version, configText = CONFIG_TEXT) => {
  await fs.rm(pidFile, { force: true });
  await fs.writeFile(configPath, configText);
  await install(version);
  const e = startEditorAt(electronPath, editorRoot, installEnv);
  await until(() => e.reports.some((r) => r.event === 'ready'), 30_000);
  await until(() => connections() === 1);
  await until(async () => (await inPage(e, 'editor', "document.querySelector('.toolbar .pill-connected') !== null").catch(() => false)) === true);
  await sleep(1000); // past the autosave of anything the store converted on opening
  return e;
};
/** An edit, once main has applied it: 400 ms before its autosave. */
const edited = async (e, label) => {
  const before = e.reports.length;
  e.send(`edit ${JSON.stringify({ kind: 'setLabel', at, label })}`);
  return until(() => e.reports.slice(before).some((r) => r.event === 'edited' && r.result?.ok === true), 5000);
};
/** What the title bar shows of it: the button's word and tooltip, and why it was held. Null if the editor has gone. */
const prompt = (e) =>
  e.exited !== null
    ? Promise.resolve(null)
    : inPage(e, 'editor', "(() => { const b = document.querySelector('[data-relaunch]'); return { text: b?.textContent ?? null, title: b?.title ?? null, why: document.querySelector('[data-relaunch-why]')?.textContent ?? null }; })()").catch(() => null);
const promptIs = (e, shown, ms = 5000) => until(async () => ((await prompt(e))?.text !== null) === shown && e.exited === null, ms);
const focusEditor = async (e) => {
  e.send('focus-editor');
  await stateOf(e);
};
/** The daemon going away and coming back, as an install stops and starts it: the socket closed at the daemon, the editor connecting again. */
const daemonBack = async () => {
  for (const c of [...daemon.control['connections']]) c.destroy();
  await until(() => connections() === 0, 2000);
  return until(() => connections() === 1, 15_000);
};
/** A click from the keyboard or an assistive tool: no pointer, so nothing to mistake for the click that brought the window forward. */
const clickRelaunch = (e) => inPage(e, 'editor', "(setTimeout(() => document.querySelector('[data-relaunch]')?.click(), 0), true)").catch(() => false);
/** A mouse click on it, as the page is given one: the press, then the click with its count. `before` runs in the page in the same moment. */
const mouseRelaunch = (e, before = '') =>
  inPage(e, 'editor', `(setTimeout(() => { const b = document.querySelector('[data-relaunch]'); ${before}; b?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); b?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); }, 0), true)`).catch(() => false);
const restartLines = (e) => e.lines.filter((line) => line.endsWith('; restarting')).length;
const untouched = async (e) => e.exited === null && (await pids()).length === 1 && restartLines(e) === 0;

// 1. When it looks: on focus and when the daemon comes back, on nothing else; and it goes when the install is rolled back.
const prompted = await startInstalled('v3.0.0-check');
await focusEditor(prompted);
await sleep(300);
results.promptBefore = await prompt(prompted);
await install('v3.0.1-check');
await edited(prompted, 'an unrelated edit'); // config.json changes, the daemon reloads and says so: events, but none that looks
await until(async () => (await labelOnDisk()) === 'an unrelated edit');
await sleep(1000);
results.promptUnasked = await prompt(prompted);
await focusEditor(prompted);
results.promptOnFocus = await promptIs(prompted, true);
results.promptShown = await prompt(prompted);
await install('v3.0.0-check'); // rolled back, seen on focus
await focusEditor(prompted);
results.promptGoneOnFocus = await promptIs(prompted, false);
await install('v3.0.1-check');
results.daemonCameBack = await daemonBack();
results.promptOnDaemon = await promptIs(prompted, true);
await install('v3.0.0-check'); // rolled back: the installer starts the old daemon again
await daemonBack();
results.promptGoneOnDaemon = await promptIs(prompted, false);
// Rolled back with the prompt still up — neither a focus nor the daemon since: a click looks again, and restarts nothing.
await install('v3.0.1-check');
await focusEditor(prompted);
await promptIs(prompted, true);
await install('v3.0.0-check');
await clickRelaunch(prompted);
results.rolledBackClickGone = await promptIs(prompted, false);
await sleep(1000);
results.rolledBackClickUntouched = await untouched(prompted);
// 2. The click that brings the window forward, landing on the prompt: before the page hears of the focus, just after it,
// and as the prompt appears. Then a click of its own.
await install('v3.0.2-check');
await focusEditor(prompted);
await promptIs(prompted, true);
results.accidents = {};
for (const [way, before] of [
  ['the press before the focus', "window.dispatchEvent(new Event('blur'))"],
  ['the press just after the focus', "window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus'))"],
]) {
  if (prompted.exited !== null) break;
  await sleep(800);
  await mouseRelaunch(prompted, before);
  await sleep(1000);
  results.accidents[way] = await untouched(prompted);
}
if (prompted.exited === null) {
  // In focus for long, and the prompt appears under a press already on its way.
  await install('v3.0.0-check');
  await focusEditor(prompted);
  await promptIs(prompted, false);
  await inPage(prompted, 'editor', '((document.hasFocus = () => true), true)'); // a check's window never has it
  await inPage(prompted, 'editor', "(new MutationObserver((_, o) => { const b = document.querySelector('[data-relaunch]'); if (!b) return; o.disconnect(); window.__pressed = true; b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); }).observe(document.body, { childList: true, subtree: true }), true)");
  await install('v3.0.2-check');
  await focusEditor(prompted);
  await promptIs(prompted, true);
  await sleep(1000);
  const pressed = prompted.exited === null ? await inPage(prompted, 'editor', 'window.__pressed === true') : null;
  results.accidents['as the prompt appears'] = pressed === true && (await untouched(prompted));
}
await sleep(800); // a click of its own, the prompt there and the window in focus for a while
results.relaunchEdited = await edited(prompted, 'written by Relaunch');
await mouseRelaunch(prompted);
results.relaunchExited = await until(() => prompted.exited !== null, 15_000);
results.relaunchCode = prompted.exited?.code ?? null;
results.relaunchLabel = await labelOnDisk();
results.relaunched = await restartedEditor();
results.relaunchLines = restartLines(prompted);
await stopRelaunched(prompted);

// 3. Edits that cannot be written hold it, and it says which; settled, it relaunches with the edit written.
const CHANGED_ELSEWHERE = JSON.stringify({ ...CONFIG, profiles: { default: { ...CONFIG.profiles.default, name: 'Changed elsewhere' } } }, null, 2) + '\n';
results.held = {};
for (const [cause, configText, spoil, settle] of [
  ['reformat', JSON.stringify(CONFIG) + '\n', async () => sleep(800), (e) => inPage(e, 'editor', 'window.deckhand.acknowledgeReformat()')],
  ['conflict', CONFIG_TEXT, async () => { await fs.writeFile(configPath, CHANGED_ELSEWHERE); await sleep(800); }, (e) => inPage(e, 'editor', "window.deckhand.resolveConflict('mine')")],
  ['failed save', CONFIG_TEXT, () => fs.chmod(configDir, 0o555), () => fs.chmod(configDir, 0o755)],
]) {
  const e = await startInstalled('v4.0.0-check', configText);
  await install('v4.0.1-check');
  await focusEditor(e);
  await promptIs(e, true);
  const label = `kept through a ${cause}`;
  const got = (results.held[cause] = { edited: await edited(e, label) });
  await spoil();
  await clickRelaunch(e);
  await until(async () => ((await prompt(e))?.why ?? null) !== null, 3000);
  got.prompt = await prompt(e);
  await sleep(1000);
  got.untouched = await untouched(e);
  got.unwritten = (await labelOnDisk()) !== label;
  await settle(e).catch(() => undefined);
  await clickRelaunch(e);
  got.exited = await until(() => e.exited !== null, 15_000);
  got.label = await labelOnDisk();
  got.restarted = await restartedEditor();
  await stopRelaunched(e);
}

// 4. Two clicks at once: one restart.
const twice = await startInstalled('v5.0.0-check');
await install('v5.0.1-check');
await focusEditor(twice);
await promptIs(twice, true);
results.twiceEdited = await edited(twice, 'written by the one restart');
await inPage(twice, 'editor', "(setTimeout(() => { const b = document.querySelector('[data-relaunch]'); b?.click(); b?.click(); }, 0), true)");
results.twiceExited = await until(() => twice.exited !== null, 15_000);
results.twiceRestarted = await restartedEditor();
results.twiceLines = restartLines(twice);
results.twiceLabel = await labelOnDisk();
await stopRelaunched(twice);

// 5. While Relaunch writes: the tray's Quit, a quit from anywhere else, or the window closed is what happens, and nothing starts again.
results.meanwhile = {};
for (const [what, command] of [["the tray's Quit", 'menu Quit Deckhand'], ['a quit from elsewhere', 'app-quit'], ['the window closed', 'close']]) {
  const e = await startInstalled('v6.0.0-check');
  await install('v6.0.1-check');
  const label = `written through ${what}`;
  await edited(e, label);
  const reported = e.reports.length;
  e.send(`relaunch-then ${command}`);
  const got = (results.meanwhile[what] = {});
  got.settled = what === 'the window closed' ? await until(async () => e.exited === null && (await stateOf(e))?.holding === false) : await until(() => e.exited !== null, 15_000);
  await sleep(2000); // a relaunched editor would have started by now
  got.duringWrite = e.reports.slice(reported).find((r) => r.event === 'relaunch-then')?.dirty ?? null;
  got.pids = (await pids()).length;
  got.lines = restartLines(e);
  got.label = await labelOnDisk();
  got.alive = e.exited === null;
  relaunched.push(...(await pids()).slice(1)); // stopped below, if any started
  await stopRelaunched(e);
}
await fs.writeFile(configPath, CONFIG_TEXT);

// --- Verdicts -----------------------------------------------------------------

check('Relaunch: shown once the installed version differs — when the window regains focus, and when the daemon comes back — on nothing else, and gone when it is rolled back', () => {
  assert.equal(results.promptBefore?.text, null, 'shown with nothing installed');
  assert.equal(results.promptUnasked?.text, null, 'shown on an event that is neither');
  assert.equal(results.promptOnFocus, true, 'not shown on focus');
  assert.deepEqual(results.promptShown, { text: 'Relaunch', title: 'Deckhand v3.0.1-check is installed. Relaunch the editor to use it; your decks keep running.', why: null });
  assert.equal(results.promptGoneOnFocus, true, 'still there on focus after a rollback');
  assert.equal(results.daemonCameBack, true, 'the editor did not reconnect');
  assert.equal(results.promptOnDaemon, true, 'not shown when the daemon came back');
  assert.equal(results.promptGoneOnDaemon, true, 'still there when the daemon came back after a rollback');
});
check('Relaunch clicked after a rollback nobody has seen yet: it goes, and nothing restarts', () => assert.deepEqual([results.rolledBackClickGone, results.rolledBackClickUntouched], [true, true]));
check('Relaunch: the click that brings the window forward, or lands as it appears, restarts nothing', () =>
  assert.deepEqual(results.accidents, { 'the press before the focus': true, 'the press just after the focus': true, 'as the prompt appears': true }));
check('Relaunch clicked: the edit is written, the editor exits, and one new one starts, connects and stays up', () => {
  assert.equal(results.relaunchEdited, true);
  assert.equal(results.relaunchExited, true, 'it did not exit');
  assert.equal(results.relaunchCode, 0);
  assert.equal(results.relaunchLabel, 'written by Relaunch');
  assert.equal(results.relaunchLines, 1);
  assert.ok(results.relaunched.pid, 'no new editor started');
  assert.equal(results.relaunched.connects, true);
  assert.equal(results.relaunched.staysUp, true);
});
for (const [cause, why] of [['reformat', 'Not saved: allow reformatting first'], ['conflict', 'Not saved: config.json conflict'], ['failed save', 'Not saved: writing failed']]) {
  check(`Relaunch held by a ${cause}: it says so and restarts nothing; settled, it relaunches with the edit written`, () => {
    const got = results.held[cause];
    assert.equal(got.edited, true);
    assert.equal(got.prompt?.why, why);
    assert.equal(got.prompt?.text, 'Relaunch', 'the prompt went');
    assert.equal(got.untouched, true, 'it restarted');
    assert.equal(got.unwritten, true, 'the edit was written, so nothing was held');
    assert.equal(got.exited, true, 'settled, it did not relaunch');
    assert.equal(got.label, `kept through a ${cause}`);
    assert.equal(got.restarted.staysUp, true);
  });
}
check('Relaunch clicked twice at once: one restart, the edit on disk', () => {
  assert.equal(results.twiceEdited, true);
  assert.equal(results.twiceExited, true);
  assert.equal(results.twiceLines, 1);
  assert.equal(results.twiceRestarted.staysUp, true, 'not one new editor');
  assert.equal(results.twiceLabel, 'written by the one restart');
});
for (const what of ["the tray's Quit", 'a quit from elsewhere', 'the window closed']) {
  check(`${what} while Relaunch writes: that is what happens, the edit is written, and nothing starts again`, () => {
    const got = results.meanwhile[what];
    assert.equal(got.duringWrite, true, 'the write was over already, so this shows nothing');
    assert.deepEqual({ settled: got.settled, pids: got.pids, lines: got.lines, label: got.label, alive: got.alive }, { settled: true, pids: 1, lines: 0, label: `written through ${what}`, alive: what === 'the window closed' });
  });
}

stopWatching();
await daemon.stop();
// Retries: Electron's helper processes write to userData for a moment after
// the editor exits, so the first rmdir can meet ENOTEMPTY (check:failures did).
await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
