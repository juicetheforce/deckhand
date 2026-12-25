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
//        node scripts/check-relaunch.mjs when click   (only those sections: when, click, held, twice, meanwhile)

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
const CONFIG = { version: 2, profiles: { default: { name: 'Default', layouts: { [SERIAL]: { startPage: 'main', pages: { main: { name: 'Main', buttons: {} } } } } } } };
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
const SECTIONS = ['when', 'click', 'held', 'twice', 'meanwhile'];
const only = process.argv.slice(2);
for (const name of only) assert.ok(SECTIONS.includes(name), `no section "${name}": ${SECTIONS.join(', ')}`);
const wanted = (section) => only.length === 0 || only.includes(section);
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
/** A new editor in the pid file, and whether it connected and stayed up without restarting again. None is waited for while `own` still runs. */
const restartedEditor = async (own) => {
  if (own.exited === null) return { pid: null, connects: false, staysUp: false };
  const pid = (await until(async () => (await pids()).length === 2, 30_000)) ? (await pids())[1] : null;
  if (pid) relaunched.push(pid);
  const connects = pid !== null && (await until(() => connections() === 1, 30_000));
  await sleep(1500);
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
const startInstalled = async (version, configText = CONFIG_TEXT, withEnv = installEnv) => {
  await fs.rm(pidFile, { force: true });
  await fs.writeFile(configPath, configText);
  await install(version);
  const e = startEditorAt(electronPath, editorRoot, withEnv);
  await until(() => e.reports.some((r) => r.event === 'ready'), 30_000);
  await until(() => connections() === 1);
  await until(async () => (await inPage(e, 'editor', "document.querySelector('.toolbar .pill-connected') !== null").catch(() => false)) === true);
  return e;
};
/** An edit, once main has applied it: 400 ms before its autosave. */
const edited = async (e, label) => {
  const before = e.reports.length;
  e.send(`edit ${JSON.stringify({ kind: 'setLabel', at, label })}`);
  return until(() => e.reports.slice(before).some((r) => r.event === 'edited' && r.result?.ok === true), 5000);
};
/** What the toolbar shows of it: the button's word and tooltip, and why it was held. Null if the editor has gone. */
const prompt = (e) =>
  e.exited !== null
    ? Promise.resolve(null)
    : inPage(e, 'editor', "(() => { const b = document.querySelector('[data-relaunch]'); return { text: b?.textContent ?? null, title: b?.title ?? null, why: document.querySelector('[data-relaunch-why]')?.textContent ?? null }; })()").catch(() => null);
/** Whether it comes to be shown, or gone. A page that gives no answer is neither. */
const promptIs = (e, shown, ms = 5000) =>
  until(async () => {
    const now = await prompt(e);
    return now !== null && now.text === (shown ? 'Relaunch' : null);
  }, ms);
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
/**
 * A mouse click on it, as the page is given one: the press, then the click with its count. `before` runs in the page in the
 * same moment. window.__tookFocus says whether the press would have moved the keyboard focus onto the button, as a press does
 * unless its mousedown is prevented.
 */
const mouseRelaunch = (e, before = '') =>
  inPage(e, 'editor', `(setTimeout(() => { const b = document.querySelector('[data-relaunch]'); ${before}; b?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); window.__tookFocus = b?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); b?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); }, 0), true)`).catch(() => false);
const tookFocus = (e) => inPage(e, 'editor', 'window.__tookFocus').catch(() => null);
const restartLines = (e) => e.lines.filter((line) => line.endsWith('; restarting')).length;
const untouched = async (e) => e.exited === null && (await pids()).length === 1 && restartLines(e) === 0;

// 1. When it looks: on focus and when the daemon comes back, on nothing else; and it goes when the install is rolled back.
if (wanted('when')) {
  const e = await startInstalled('v3.0.0-check');
  const got = (results.when = {});
  await focusEditor(e);
  await sleep(300);
  got.before = await prompt(e);
  await install('v3.0.1-check');
  await edited(e, 'an unrelated edit'); // config.json changes, the daemon reloads and says so: events, but none that looks
  got.eventsCame = await until(async () => (await labelOnDisk()) === 'an unrelated edit');
  await sleep(1000);
  got.unasked = await prompt(e);
  await focusEditor(e);
  got.onFocus = await promptIs(e, true);
  got.shown = await prompt(e);
  await install('v3.0.0-check'); // rolled back, seen on focus
  await focusEditor(e);
  got.goneOnFocus = await promptIs(e, false);
  await install('v3.0.1-check');
  got.daemonCameBack = await daemonBack();
  got.onDaemon = await promptIs(e, true);
  await install('v3.0.0-check'); // rolled back: the installer starts the old daemon again
  await daemonBack();
  got.goneOnDaemon = await promptIs(e, false);
  // Rolled back with the button still up — neither a focus nor the daemon since: a click looks again, and restarts nothing.
  await install('v3.0.1-check');
  await focusEditor(e);
  got.upAgain = await promptIs(e, true);
  await install('v3.0.0-check');
  await clickRelaunch(e);
  got.clickedAfterRollback = await promptIs(e, false);
  await sleep(1000);
  got.untouched = await untouched(e);
  await stopRelaunched(e);

  // Run from a checkout: no VERSION, so a rebuild of what the editor loads is what it sees. A directory stands in for dist/.
  const buildDir = path.join(scratch, 'dist');
  for (const file of ['main/main.js', 'preload/preload.cjs', 'renderer/index.html']) {
    await fs.mkdir(path.dirname(path.join(buildDir, file)), { recursive: true });
    await fs.writeFile(path.join(buildDir, file), `${file} 1`);
  }
  const checkout = await startInstalled('v3.0.0-check', CONFIG_TEXT, { ...installEnv, DECKHAND_CHECK_VERSION_FILE: path.join(scratch, 'no-such-VERSION'), DECKHAND_CHECK_BUILD_DIR: buildDir });
  await focusEditor(checkout);
  await sleep(300);
  got.checkoutBefore = await prompt(checkout);
  await fs.writeFile(path.join(buildDir, 'main/main.js'), 'main/main.js 2'); // rebuilt
  await focusEditor(checkout);
  await promptIs(checkout, true);
  got.checkoutRebuilt = await prompt(checkout);
  await stopRelaunched(checkout);
}

// 2. Which clicks count. Never one that brings the window forward or was on its way as the button appeared; always one of
// its own after that. A window never shown gets no focus from the compositor, so the page is given its events here.
if (wanted('click')) {
  const e = await startInstalled('v3.0.0-check');
  const FOCUS = "window.dispatchEvent(new Event('focus'))";
  const BLUR = "window.dispatchEvent(new Event('blur'))";
  const page = (script) => inPage(e, 'editor', `(${script}, true)`);
  const show = async () => {
    await install('v3.0.1-check');
    await focusEditor(e);
    return promptIs(e, true);
  };
  const hide = async () => {
    await install('v3.0.0-check');
    await focusEditor(e);
    return promptIs(e, false);
  };
  /** Do `script` in the page in the moment the button appears, before anything else of the page has run. */
  const asItAppears = (script) =>
    page(`(window.__appeared = false, new MutationObserver((_, o) => { const b = document.querySelector('[data-relaunch]'); if (!b) return; o.disconnect(); window.__appeared = true; ${script}; }).observe(document.body, { childList: true, subtree: true }))`);
  const appeared = () => inPage(e, 'editor', 'window.__appeared === true').catch(() => false);
  const PRESS = "b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))";

  // With the new version in place: one that counted would restart the editor.
  results.accidents = {};
  const accident = async (way, set, act) => {
    if (e.exited !== null) return;
    const ready = await set();
    await act();
    await sleep(1000);
    results.accidents[way] = ready === true && (await untouched(e)) && (await promptIs(e, true, 500));
  };
  const inFocusForAWhile = async () => {
    const up = await show();
    await page(FOCUS);
    await sleep(800);
    return up;
  };
  results.focusTaken = {};
  await accident('the press before the focus', inFocusForAWhile, () => mouseRelaunch(e, BLUR));
  results.focusTaken['by the press before the focus'] = await tookFocus(e);
  await accident('the press just after the focus', inFocusForAWhile, () => mouseRelaunch(e, `${BLUR}; ${FOCUS}`));
  results.focusTaken['by the press just after the focus'] = await tookFocus(e);
  await accident('the press 300 ms after the focus', async () => (await inFocusForAWhile()) && page(`${BLUR}, ${FOCUS}`).then(() => sleep(300)).then(() => true), () => mouseRelaunch(e));
  await accident('the press as the button appears', async () => {
    const down = await hide();
    await page(FOCUS);
    await sleep(800);
    await asItAppears(PRESS);
    return down && (await show()) && (await appeared());
  }, async () => undefined);

  // With the version put back just before: one that counts makes main look again, and the button goes. Nothing restarts.
  results.counted = {};
  const counts = async (click) => {
    await install('v3.0.0-check');
    await click();
    return promptIs(e, false, 1500);
  };
  if (e.exited === null) {
    results.counted['the window in focus for a while'] = (await inFocusForAWhile()) && (await counts(() => mouseRelaunch(e)));
    results.focusTaken['by one of its own'] = await tookFocus(e);
    // The page hears of its focus in the moment the button appears: both follow from the click that brought the window forward.
    await hide();
    await page(BLUR);
    await asItAppears(FOCUS);
    const late = (await show()) && (await appeared());
    await sleep(800);
    results.counted['the page told of its focus as the button appears'] = late && (await counts(() => mouseRelaunch(e)));
    // The page never hears of its focus: the first click is taken for the one that brings the window forward, the next is not.
    await hide();
    await page(BLUR);
    const never = await show();
    await sleep(800);
    results.accidents['the first, in a window the page thinks has no focus'] = never && !(await counts(() => mouseRelaunch(e)));
    await sleep(600);
    results.counted['the second, in a window the page thinks has no focus'] = never && (await counts(() => mouseRelaunch(e)));
    await page(BLUR);
    results.counted['from the keyboard, at once'] = (await show()) && (await counts(() => clickRelaunch(e)));
    results.countedUntouched = await untouched(e);
  }

  // And one that restarts.
  const got = (results.relaunch = {});
  if (e.exited === null) {
    got.shown = await inFocusForAWhile();
    got.edited = await edited(e, 'written by Relaunch');
    await mouseRelaunch(e);
    got.exited = await until(() => e.exited !== null, 10_000);
    got.code = e.exited?.code ?? null;
    got.label = await labelOnDisk();
    got.restarted = await restartedEditor(e);
    got.lines = restartLines(e);
  }
  await stopRelaunched(e);
}

// 3. Edits that cannot be written hold it, and it says which; settled, it relaunches with the edit written.
const CHANGED_ELSEWHERE = JSON.stringify({ ...CONFIG, profiles: { default: { ...CONFIG.profiles.default, name: 'Changed elsewhere' } } }, null, 2) + '\n';
/** A button of the notice on screen, pressed from the keyboard: a click with no pointer. */
const pressInNotice = (e, text) => inPage(e, 'editor', `([...document.querySelectorAll('.notice button')].find((b) => b.textContent === ${JSON.stringify(text)}).click(), true)`);
results.held = {};
for (const [cause, configText, spoil, settle] of [
  ['reformat', JSON.stringify(CONFIG) + '\n', () => sleep(800), (e) => pressInNotice(e, 'Allow reformatting')],
  ['conflict', CONFIG_TEXT, () => fs.writeFile(configPath, CHANGED_ELSEWHERE).then(() => sleep(800)), (e) => pressInNotice(e, 'Keep my edits')],
  ['failed save', CONFIG_TEXT, () => fs.chmod(configDir, 0o555), () => fs.chmod(configDir, 0o755)],
]) {
  if (!wanted('held')) break;
  const e = await startInstalled('v4.0.0-check', configText);
  const got = (results.held[cause] = {});
  await install('v4.0.1-check');
  await focusEditor(e);
  got.shown = await promptIs(e, true);
  if (got.shown) {
    const label = `kept through a ${cause}`;
    got.edited = await edited(e, label);
    await spoil();
    await clickRelaunch(e);
    await until(async () => ((await prompt(e))?.why ?? null) !== null, 3000);
    got.prompt = await prompt(e);
    if (cause === 'failed save' && got.prompt !== null) {
      await inPage(e, 'editor', "(document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), true)"); // a press anywhere else
      got.reasonGone = await until(async () => (await prompt(e))?.why === null, 3000);
    }
    if (cause === 'conflict' && got.prompt !== null) {
      // The toolbar wrapped, and the button first on its second line: the reason is still whole on the screen.
      await inPage(e, 'editor', "(document.querySelector('[data-relaunch]').parentElement.style.cssText = 'position: fixed; left: 25px; top: 90px', true)");
      await inPage(e, 'editor', "(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)");
      got.escaped = await until(async () => (await prompt(e))?.why === null, 3000);
      await clickRelaunch(e);
      await until(async () => ((await prompt(e))?.why ?? null) !== null, 3000);
      got.onScreen = await inPage(e, 'editor', "(() => { const b = document.querySelector('[data-relaunch-why]')?.getBoundingClientRect(); return b ? b.left >= 0 && b.right <= window.innerWidth : null; })()").catch(() => null);
    }
    await sleep(1000);
    got.untouched = await untouched(e);
    got.unwritten = (await labelOnDisk()) !== label;
    await settle(e).catch(() => undefined); // no page to answer, if it restarted: the verdict says so by name
    if (cause !== 'failed save') got.reasonGone = await until(async () => (await prompt(e))?.why === null, 3000);
    if (got.untouched) {
      await clickRelaunch(e);
      got.exited = await until(() => e.exited !== null, 10_000);
    }
    got.label = await labelOnDisk();
    got.restarted = await restartedEditor(e);
  }
  await stopRelaunched(e);
}

// 4. Two clicks at once: one restart.
if (wanted('twice')) {
  const e = await startInstalled('v5.0.0-check');
  const got = (results.twice = {});
  await install('v5.0.1-check');
  await focusEditor(e);
  got.shown = await promptIs(e, true);
  if (got.shown) {
    got.edited = await edited(e, 'written by the one restart');
    await inPage(e, 'editor', "(setTimeout(() => { const b = document.querySelector('[data-relaunch]'); b?.click(); b?.click(); }, 0), true)");
    got.exited = await until(() => e.exited !== null, 10_000);
    got.restarted = await restartedEditor(e);
    got.lines = restartLines(e);
    got.label = await labelOnDisk();
  }
  await stopRelaunched(e);
}

// 5. While Relaunch writes: the tray's Quit, a quit from anywhere else, or the window closed is what happens, and nothing starts again.
results.meanwhile = {};
for (const [what, command] of [["the tray's Quit", 'menu Quit Deckhand'], ['a quit from elsewhere', 'app-quit'], ['the window closed', 'close']]) {
  if (!wanted('meanwhile')) break;
  const e = await startInstalled('v6.0.0-check');
  await install('v6.0.1-check');
  const label = `written through ${what}`;
  const got = (results.meanwhile[what] = { edited: await edited(e, label) });
  const reported = e.reports.length;
  e.send(`relaunch-then ${command}`);
  got.settled = what === 'the window closed' ? await until(async () => e.exited === null && (await stateOf(e))?.holding === false) : await until(() => e.exited !== null, 10_000);
  await sleep(2000); // a relaunched editor would have started by now
  got.duringWrite = e.reports.slice(reported).find((r) => r.event === 'relaunch-then')?.dirty ?? null;
  got.pids = (await pids()).length;
  got.lines = restartLines(e);
  got.label = await labelOnDisk();
  got.alive = e.exited === null;
  relaunched.push(...(await pids()).slice(1)); // stopped below, if any started
  await stopRelaunched(e);
}

// --- Verdicts -----------------------------------------------------------------

if (wanted('when')) {
  const got = results.when;
  check('Relaunch: shown once the installed version differs — when the window regains focus, and when the daemon comes back — on nothing else, and gone when it is rolled back', () => {
    assert.deepEqual(got.before, { text: null, title: null, why: null }, 'shown with nothing installed');
    assert.equal(got.eventsCame, true, 'the edit never reached the daemon, so no event came');
    assert.deepEqual(got.unasked, { text: null, title: null, why: null }, 'shown on an event that is neither');
    assert.equal(got.onFocus, true, 'not shown on focus');
    assert.deepEqual(got.shown, { text: 'Relaunch', title: 'Deckhand v3.0.1-check is installed. Relaunch the editor to use it; your decks keep running.', why: null });
    assert.equal(got.goneOnFocus, true, 'still there on focus after a rollback');
    assert.equal(got.daemonCameBack, true, 'the editor did not reconnect');
    assert.equal(got.onDaemon, true, 'not shown when the daemon came back');
    assert.equal(got.goneOnDaemon, true, 'still there when the daemon came back after a rollback');
  });
  check('Relaunch, run from a checkout: shown once what the editor loads has been rebuilt, naming no version', () => {
    assert.deepEqual(got.checkoutBefore, { text: null, title: null, why: null }, 'shown with nothing rebuilt');
    assert.deepEqual(got.checkoutRebuilt, { text: 'Relaunch', title: 'A new build is installed. Relaunch the editor to use it; your decks keep running.', why: null });
  });
  check('Relaunch clicked after a rollback nobody has seen yet: it goes, and nothing restarts', () =>
    assert.deepEqual({ shown: got.upAgain, gone: got.clickedAfterRollback, untouched: got.untouched }, { shown: true, gone: true, untouched: true }));
}
if (wanted('click')) {
  check('a click that brings the window forward, or lands as the button appears, restarts nothing', () =>
    assert.deepEqual(results.accidents, {
      'the press before the focus': true,
      'the press just after the focus': true,
      'the press 300 ms after the focus': true,
      'the press as the button appears': true,
      'the first, in a window the page thinks has no focus': true,
    }));
  check('a press that does not count leaves the keyboard focus where it was, so a Space later is not a click on it; one that counts takes it, as any press', () =>
    assert.deepEqual(results.focusTaken, { 'by the press before the focus': false, 'by the press just after the focus': false, 'by one of its own': true }));
  check('a click of its own counts, however the page came to hear of its focus, and one from the keyboard always', () => {
    assert.deepEqual(results.counted, {
      'the window in focus for a while': true,
      'the page told of its focus as the button appears': true,
      'the second, in a window the page thinks has no focus': true,
      'from the keyboard, at once': true,
    });
    assert.equal(results.countedUntouched, true, 'one of them restarted the editor, the version put back');
  });
  check('Relaunch clicked: the edit is written, the editor exits, and one new one starts, connects and stays up', () => {
    const got = results.relaunch;
    assert.deepEqual({ shown: got.shown, edited: got.edited, exited: got.exited, code: got.code, lines: got.lines, label: got.label }, { shown: true, edited: true, exited: true, code: 0, lines: 1, label: 'written by Relaunch' });
    assert.ok(got.restarted.pid, 'no new editor started');
    assert.equal(got.restarted.connects, true);
    assert.equal(got.restarted.staysUp, true);
  });
}
if (wanted('held')) {
  for (const [cause, why] of [['reformat', 'Not saved: allow reformatting first'], ['conflict', 'Not saved: config.json conflict'], ['failed save', 'Not saved: writing failed']]) {
    check(`Relaunch held by a ${cause}: it says so and restarts nothing; settled, it relaunches with the edit written`, () => {
      const got = results.held[cause];
      assert.deepEqual({ shown: got.shown, edited: got.edited }, { shown: true, edited: true });
      assert.equal(got.prompt?.why, why);
      assert.equal(got.prompt?.text, 'Relaunch', 'the button went');
      assert.equal(got.untouched, true, 'it restarted');
      assert.equal(got.unwritten, true, 'the edit was written, so nothing was held');
      assert.equal(got.reasonGone, true, cause === 'failed save' ? 'a press elsewhere, and the reason stayed' : 'settled from the keyboard, the reason stayed');
      if (cause === 'conflict') assert.deepEqual({ escaped: got.escaped, onScreen: got.onScreen }, { escaped: true, onScreen: true }, 'Esc, and the reason whole on the screen');
      assert.equal(got.exited, true, 'settled, it did not relaunch');
      assert.equal(got.label, `kept through a ${cause}`);
      assert.equal(got.restarted.staysUp, true);
    });
  }
}
if (wanted('twice')) {
  check('Relaunch clicked twice at once: one restart, the edit on disk', () => {
    const got = results.twice;
    assert.deepEqual({ shown: got.shown, edited: got.edited, exited: got.exited, lines: got.lines, label: got.label }, { shown: true, edited: true, exited: true, lines: 1, label: 'written by the one restart' });
    assert.equal(got.restarted.staysUp, true, 'not one new editor');
  });
}
if (wanted('meanwhile')) {
  for (const what of ["the tray's Quit", 'a quit from elsewhere', 'the window closed']) {
    check(`${what} while Relaunch writes: that is what happens, the edit is written, and nothing starts again`, () => {
      const got = results.meanwhile[what];
      assert.equal(got.edited, true);
      assert.equal(got.duringWrite, true, 'the write was over already, so this shows nothing');
      assert.deepEqual({ settled: got.settled, pids: got.pids, lines: got.lines, label: got.label, alive: got.alive }, { settled: true, pids: 1, lines: 0, label: `written through ${what}`, alive: what === 'the window closed' });
    });
  }
}

stopWatching();
await daemon.stop();
// Retries: Electron's helper processes write to userData for a moment after
// the editor exits, so the first rmdir can meet ENOTEMPTY (check:failures did).
await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
