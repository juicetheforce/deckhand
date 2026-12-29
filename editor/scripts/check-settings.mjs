// The settings window, end to end in real Electron.
//
// Driven like check-tray.mjs (scripts/lib/drive-editor.mjs), on a private bus.
// The settings window is opened by clicking the editor's gear, and every
// setting is changed by using its control in the settings window's page. What
// is checked from outside the page: preferences.json on disk, the accent on
// the editor's root element, how many windows exist, and whether closing the
// editor quits.
//
// The config lists the V2 before the XL, so Automatic opens on the V2 — the
// reason the Default deck setting exists.
//
// Usage: npm run check:settings   (builds first)

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inPage, onPrivateBus, startEditor as startEditorAt, stateOf, until } from './lib/drive-editor.mjs';

await onPrivateBus('DECKHAND_SETTINGS_PRIVATE_BUS');

const editorRoot = path.join(import.meta.dirname, '..');
const repoRoot = path.join(editorRoot, '..');
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-settings-'));
const configDir = path.join(scratch, 'config');
const stateDir = path.join(scratch, 'state');
const prefsFile = path.join(stateDir, 'editor', 'preferences.json');
await fs.mkdir(configDir);
process.env.DECKHAND_CONFIG_DIR = configDir;
process.env.DECKHAND_INPUT_BIN = path.join(repoRoot, 'scripts/test/fake-input-helper.mjs');
// Before the daemon's modules load: Settings' idle question goes to a stand-in, not this desktop.
process.env.DECKHAND_PANEL_BIN = path.join(editorRoot, '..', 'scripts/test/fake-idle-helper.mjs');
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

const XL = 'SETTINGS-XL';
const V2 = 'SETTINGS-V2';
const page = { startPage: 'main', pages: { main: { name: 'Main', buttons: {} } } };
const CONFIG = {
  decks: { [V2]: { name: 'Deck V2' }, [XL]: { name: 'Deck XL' } },
  profiles: { default: { name: 'Default', layouts: { [V2]: page, [XL]: page } } },
};
await fs.writeFile(path.join(configDir, 'config.json'), JSON.stringify(CONFIG, null, 2) + '\n');
const daemon = await startDaemon(scratch, CONFIG);
await daemon.attach(V2, new FakeDeck({ columns: 5, rows: 3, pixels: 72, model: 'original-v2', productName: 'Stream Deck' }));
await daemon.attach(XL, new FakeDeck());
const stopWatching = await reloadLikeTheDaemon(daemon);

// ABOUT: a VERSION file standing in for an install's, and a file the
// releases link writes to instead of opening a browser.
const versionFile = path.join(scratch, 'VERSION');
await fs.writeFile(versionFile, 'v9.8.7-check\n');
const openLog = path.join(scratch, 'opened.log');

const UPDATE_LINE = 'curl -fsSL https://github.com/juicetheforce/deckhand/releases/latest/download/install.sh | bash';
// The update check, against a GitHub of the check's own: a newer release, and every request it gets.
const githubRequests = [];
const github = http.createServer((req, res) => {
  githubRequests.push({ url: req.url, headers: req.headers });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ tag_name: 'v9.9.0', html_url: 'https://github.com/juicetheforce/deckhand/releases/tag/v9.9.0', body: `**What's new**\n\n- **First** line\n- Second line\n- Third line\n- Fourth line\n\n\nInstall or update: \`${UPDATE_LINE}\`. SHA256SUMS lets the installer check it.\n` }));
});
await new Promise((resolve) => github.listen(0, '127.0.0.1', resolve));

const env = {
  ...process.env,
  DECKHAND_CHECK_VERSION_FILE: versionFile,
  DECKHAND_CHECK_OPEN_LOG: openLog,
  DECKHAND_CHECK_UPDATE_URL: `http://127.0.0.1:${github.address().port}/repos/juicetheforce/deckhand/releases/latest`,
  DECKHAND_EDITOR_CHECK: 'tray',
  DECKHAND_CONFIG_DIR: configDir,
  DECKHAND_STATE_DIR: stateDir,
  DECKHAND_SOCKET: daemon.socket,
  DECKHAND_BUILTIN_ICONS: path.join(repoRoot, 'assets', 'icons'),
};
delete env.ELECTRON_RUN_AS_NODE;
const startEditor = () => startEditorAt(electronPath, editorRoot, env);

const prefs = async () => {
  try {
    return JSON.parse(await fs.readFile(prefsFile, 'utf8'));
  } catch {
    return {};
  }
};
/**
 * The deck the editor has open, once it is connected and has followed the
 * deck: the Device dropdown's value with one deck connected, the SHOW IN
 * EDITOR button's data-deck with two or more.
 */
async function openDeck(editor) {
  await until(async () => (await inPage(editor, 'editor', "document.querySelector('.toolbar .pill-connected') !== null")) === true);
  await sleep(300);
  return inPage(editor, 'editor', "(() => { const d = document.querySelector('[data-crumb=\"device\"]'); return d.dataset.deck ?? d.dataset.value; })()");
}
const editorAccent = (editor) => inPage(editor, 'editor', "document.documentElement.dataset.accent ?? 'blue'");
const clickGear = (editor) => inPage(editor, 'editor', "document.querySelector('.toolbar-settings').click(), true");
// A dropdown from a page string: its list, opened and closed to read it; and a choice, as a person makes it.
const listOf = (id) => `(() => { const t = document.querySelector('${id}'); t.click(); const rows = [...document.querySelectorAll('[data-dropdown-menu] [role=option]')].map((o) => o.querySelector('.dropdown-shown').textContent); t.click(); return rows; })()`;
const pickIn = (id, value) => `(() => { const t = document.querySelector('${id}'); t.click(); document.querySelector('[data-dropdown-menu] [role=option][data-value=' + JSON.stringify(${JSON.stringify(value)}) + ']').click(); return true; })()`;
const setSelect = (value) => pickIn('#settings-default-deck', value);
const clickIn = (selector) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('no ' + ${JSON.stringify(selector)}); el.click(); return true; })()`;
const clickButton = (text) =>
  `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); if (!b) throw new Error('no button ' + ${JSON.stringify(text)}); b.click(); return true; })()`;
/**
 * Click a button that closes the settings window. The click waits until the
 * page has answered: closing the window first can lose the answer, and the
 * check then fails with "no answer" (seen once in a full run).
 */
const clickClosing = (text) =>
  `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); if (!b) throw new Error('no button ' + ${JSON.stringify(text)}); setTimeout(() => b.click(), 0); return true; })()`;
/** Show one page of the settings window, by its sidebar entry. */
const nav = (editor, page) => inPage(editor, 'settings', clickIn(`[data-settings-nav=${page}]`)).then(() => sleep(100));
async function openSettings(editor) {
  await clickGear(editor);
  await until(async () => (await stateOf(editor)).settingsOpen);
  await until(async () => (await inPage(editor, 'settings', "document.querySelector('.settings-footer') !== null")) === true);
}

const r = {};
const editor = startEditor();
await until(() => editor.reports.some((x) => x.event === 'ready'), 30_000);

// Automatic: the first connected deck with a layout — the V2.
r.automaticOpensOn = await openDeck(editor);

// The gear opens the settings window; clicking it again brings that one forward.
await openSettings(editor);
await clickGear(editor);
await sleep(300);
r.windowsWithSettings = (await stateOf(editor)).windows;
// It opens on General; the pages are the sidebar's.
r.layout = await inPage(
  editor,
  'settings',
  `({
    page: document.querySelector('.settings').dataset.settingsPage,
    nav: [...document.querySelectorAll('[data-settings-nav]')].map((b) => b.textContent.trim()),
    heading: document.querySelector('.sp-nav-heading')?.textContent ?? null,
    note: document.querySelector('.settings-note').textContent,
  })`,
);
r.shown = await inPage(
  editor,
  'settings',
  `({
    closeToTray: document.querySelector('#settings-close-to-tray').checked,
    subtitle: document.querySelector('#settings-close-to-tray').closest('.sp-row').querySelector('.sp-row-detail').textContent,
    accentChecked: document.querySelector('[role=radio][aria-checked=true]').dataset.accentSwatch,
    title: document.title,
  })`,
);
await nav(editor, 'decks');
Object.assign(
  r.shown,
  await inPage(
    editor,
    'settings',
    `({
      deckOptions: ${listOf('#settings-default-deck')},
      deckValue: document.querySelector('#settings-default-deck').dataset.value,
      decksNote: document.querySelector('.settings-note').textContent,
    })`,
  ),
);
// The pages whose changes do not save by themselves do not say they do: OBS has its own Save.
r.notes = {};
for (const page of ['obs', 'vts', 'twitch', 'backups', 'about']) {
  await nav(editor, page);
  r.notes[page] = await inPage(editor, 'settings', "document.querySelector('.settings-note').textContent");
}

// ABOUT: the version, selectable; the releases link opens only the releases page.
await nav(editor, 'about');
r.about = await inPage(
  editor,
  'settings',
  `(() => { const v = document.querySelector('.settings-version'); const icon = document.querySelector('.sp-about-icon');
    return { text: v.textContent, select: getComputedStyle(v).userSelect, icon: icon?.getAttribute('src') ?? null, iconLoaded: icon ? icon.complete && icon.naturalWidth > 0 : false }; })()`,
);
r.editorOpenRefused = await inPage(editor, 'editor', 'window.deckhand.openReleases()');
await inPage(editor, 'settings', clickIn('[data-about=releases]'));
await sleep(300);
r.opened = await fs.readFile(openLog, 'utf8').catch(() => '');

// UPDATES: asked once when the editor opened; v9.9.0 is newer than v9.8.7-check.
const updateView = `(() => ({
  available: document.querySelector('[data-about=update]') !== null,
  row: document.querySelector('[data-about=updates]')?.textContent ?? null,
  dot: document.querySelector('[data-settings-nav=about] [data-dot=update]') !== null,
  switchHere: document.querySelector('#settings-check-updates') !== null,
}))()`;
r.updatesOnOpen = { requests: githubRequests.length, headers: githubRequests[0]?.headers ?? null };
r.updateShown = await inPage(editor, 'settings', updateView);
await fs.writeFile(openLog, '');
// Only if it is there: missing, the checks below say so by name instead of the run stopping here.
if (r.updateShown.available) await inPage(editor, 'settings', clickIn('[data-about=update]'));
await sleep(300);
r.updateOpened = await fs.readFile(openLog, 'utf8').catch(() => '');

// The pill, in the editor: left of the settings icon, its panel below it.
const pillView = `(() => {
  const pill = document.querySelector('[data-update-pill]');
  const panel = document.querySelector('[data-update-panel]');
  return {
    pill: pill?.textContent ?? null,
    title: pill?.getAttribute('title') ?? null,
    label: pill?.getAttribute('aria-label') ?? null,
    beforeSettings: document.querySelector('.toolbar-settings')?.previousElementSibling?.contains(pill) ?? false,
    panelTitle: panel?.querySelector('.update-panel-title')?.textContent ?? null,
    sub: panel?.querySelector('.update-panel-sub')?.textContent ?? null,
    lines: panel ? [...panel.querySelectorAll('.update-panel-text')].map((l) => l.textContent) : null,
    command: panel?.querySelector('[data-update-line]')?.textContent ?? null,
    copy: panel?.querySelector('[data-update-copy]')?.textContent ?? null,
    hint: panel?.querySelector('.update-panel-hint')?.textContent ?? null,
    onTop: panel ? (() => { const b = panel.getBoundingClientRect(); return panel.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)) && b.left >= 0 && b.right <= window.innerWidth && b.bottom <= window.innerHeight; })() : null,
  };
})()`;
r.pillAtRest = await inPage(editor, 'editor', pillView);
await inPage(editor, 'editor', clickIn('[data-update-pill]'));
await sleep(100);
r.pillOpen = await inPage(editor, 'editor', pillView);
await fs.writeFile(openLog, '');
await inPage(editor, 'editor', clickIn('[data-update-copy]'));
await sleep(100);
r.pillCopied = await inPage(editor, 'editor', pillView);
r.copiedLog = await fs.readFile(openLog, 'utf8').catch(() => '');
await sleep(2200);
r.pillCopiedAfter = (await inPage(editor, 'editor', pillView)).copy;
await fs.writeFile(openLog, '');
await inPage(editor, 'editor', clickIn('[data-update-notes]'));
await sleep(300);
r.notesOpened = await fs.readFile(openLog, 'utf8').catch(() => '');
await inPage(editor, 'editor', "(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)");
await sleep(100);
r.pillEscaped = await inPage(editor, 'editor', pillView);
await inPage(editor, 'editor', clickIn('[data-update-pill]'));
await sleep(100);
await inPage(editor, 'editor', "(document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), true)");
await sleep(100);
r.pillClickedOutside = (await inPage(editor, 'editor', pillView)).panelTitle;
await inPage(editor, 'editor', clickIn('[data-update-pill]'));
await sleep(100);
await inPage(editor, 'editor', clickIn('[data-update-pill]'));
await sleep(100);
r.pillClickedAgain = (await inPage(editor, 'editor', pillView)).panelTitle;
// The toolbar wrapped, and the pill first on its second line, near the window's left edge: the panel is still whole on the screen.
const holderAt = (css) => inPage(editor, 'editor', `(document.querySelector('.update-holder').style.cssText = ${JSON.stringify(css)}, true)`);
await holderAt('position: fixed; left: 25px; top: 90px');
await inPage(editor, 'editor', clickIn('[data-update-pill]'));
await sleep(100);
r.pillAtTheLeft = await inPage(editor, 'editor', "(() => { const b = document.querySelector('[data-update-panel]').getBoundingClientRect(); return { left: b.left >= 0, right: b.right <= window.innerWidth }; })()");
await inPage(editor, 'editor', clickIn('[data-update-pill]'));
await holderAt('');
await sleep(100);
await inPage(editor, 'editor', clickIn('[data-update-pill]'));
await sleep(100);
// The pill's own path: the line copied from the open panel, v9.9.0 installed in a terminal, and back to the editor.
const relaunchView = "({ relaunch: document.querySelector('[data-relaunch]')?.textContent ?? null, before: document.querySelector('.toolbar-settings')?.previousElementSibling?.contains(document.querySelector('[data-relaunch]') ?? document) ?? false, same: window.__pill === document.querySelector('[data-relaunch]'), pill: document.querySelector('[data-update-pill]') !== null, panel: document.querySelector('[data-update-panel]') !== null })";
await inPage(editor, 'editor', "(window.__pill = document.querySelector('[data-update-pill]'), true)");
await fs.writeFile(versionFile, 'v9.9.0\n');
editor.send('focus-editor');
await until(async () => (await inPage(editor, 'editor', relaunchView)).relaunch !== null, 3000);
r.installedOver = { ...(await inPage(editor, 'editor', relaunchView)), about: (await inPage(editor, 'settings', updateView)).available };
await nav(editor, 'general');
await nav(editor, 'about'); // opened after the install: the page asks, where before it was told
await sleep(300);
r.installedOver.aboutOpenedAfter = (await inPage(editor, 'settings', updateView)).available;
await fs.writeFile(versionFile, 'v9.8.7-check\n'); // and rolled back
editor.send('focus-editor');
await until(async () => (await inPage(editor, 'editor', relaunchView)).relaunch === null, 3000);
r.rolledBack = { ...(await inPage(editor, 'editor', relaunchView)), about: (await inPage(editor, 'settings', updateView)).available };
if (!r.rolledBack.panel) await inPage(editor, 'editor', clickIn('[data-update-pill]'));
await sleep(100);
await inPage(editor, 'editor', clickIn('[data-update-later]'));
r.notNowStored = await until(async () => (await prefs()).dismissedUpdate === 'v9.9.0');
await sleep(100);
r.afterNotNow = { pill: (await inPage(editor, 'editor', pillView)).pill, about: (await inPage(editor, 'settings', updateView)).available };

// The switch: in General now. Off, nothing shown, nothing asked; on again, asked at once.
await nav(editor, 'general');
r.switchInGeneral = await inPage(editor, 'settings', `(() => { const g = document.querySelector('[data-settings-group=updates]'); return { text: g?.textContent ?? null, on: document.querySelector('#settings-check-updates')?.checked ?? null, heading: [...document.querySelectorAll('.sp-group')].map((x) => x.querySelector('h2,h3,.sp-group-heading')?.textContent ?? '') }; })()`);
await inPage(editor, 'settings', clickIn('#settings-check-updates'));
r.updateOffStored = await until(async () => (await prefs()).checkForUpdates === false);
await nav(editor, 'about');
r.updateOff = { view: await inPage(editor, 'settings', updateView), pill: (await inPage(editor, 'editor', pillView)).pill, requests: githubRequests.length };
// v9.9.0 installed while the editor stays open: it still runs v9.8.7-check, so About and the update check say so —
// both answer with the version the editor started from, never what is on disk since.
await fs.writeFile(versionFile, 'v9.9.0\n');
await nav(editor, 'general');
await inPage(editor, 'settings', clickIn('#settings-check-updates'));
await nav(editor, 'about');
r.updateOnAgain = { shown: await until(async () => (await inPage(editor, 'settings', updateView)).available), requests: githubRequests.length };
r.aboutAfterInstall = await inPage(editor, 'settings', "window.deckhand.appVersion()");
await fs.writeFile(versionFile, 'v9.8.7-check\n');
await nav(editor, 'general');

// The editor window cannot change settings, even through the bridge.
// Read back from main, not preferences.json: the file is written 400 ms after
// a change, so reading it straight away passed whatever the guard did.
r.editorRefused = await inPage(editor, 'editor', "window.deckhand.setAppSettings({ accent: 'teal' }).then(() => window.deckhand.appSettings()).then((s) => s.accent)");

// Default deck → the XL; purple accent — each saved at once, the accent live in the editor.
await nav(editor, 'decks');
await inPage(editor, 'settings', setSelect(XL));
r.deckSaved = await until(async () => (await prefs()).defaultDeck === XL);
await nav(editor, 'general');
await inPage(editor, 'settings', clickIn('[data-accent-swatch=purple]'));
r.accentSaved = await until(async () => (await prefs()).accent === 'purple');
r.accentLiveInEditor = await until(async () => (await editorAccent(editor)) === 'purple');
r.accentInSettings = await inPage(editor, 'settings', "document.documentElement.dataset.accent ?? 'blue'");
r.editorStillOnV2 = await openDeck(editor); // a setting changes the next opening, not this one

// Closing the editor takes the settings window with it; reopening opens on the XL, still purple.
editor.send('close');
r.closedToTray = await until(async () => {
  const s = await stateOf(editor);
  return !s.windowOpen && !s.holding && !s.settingsOpen;
});
r.windowsInTray = (await stateOf(editor)).windows;
editor.send('click');
await until(async () => (await stateOf(editor)).windowOpen);
r.reopensOn = await openDeck(editor);
r.accentAfterReopen = await editorAccent(editor);

// Unplug the XL. The setting still names it — unplugging must not lose the
// choice — but the list offers only what is plugged in, and until the XL is
// back the editor opens as Automatic would. Plugged back in, it opens on the XL.
await daemon.sessions.get(XL).close();
daemon.sessions.delete(XL);
daemon.events.state();
r.unpluggedMovesToV2 = await until(async () => (await openDeck(editor)) === V2);
await openSettings(editor);
await nav(editor, 'decks');
r.unpluggedShown = await inPage(
  editor,
  'settings',
  `({ options: ${listOf('#settings-default-deck')}, value: document.querySelector('#settings-default-deck').dataset.value })`,
);
r.unpluggedStillSaved = (await prefs()).defaultDeck;
await inPage(editor, 'settings', clickClosing('Done'));
await until(async () => !(await stateOf(editor)).settingsOpen);
editor.send('close');
await until(async () => !(await stateOf(editor)).windowOpen);
editor.send('click');
await until(async () => (await stateOf(editor)).windowOpen);
r.unpluggedReopensOn = await openDeck(editor);
await daemon.attach(XL, new FakeDeck());
editor.send('close');
await until(async () => !(await stateOf(editor)).windowOpen);
editor.send('click');
await until(async () => (await stateOf(editor)).windowOpen);
r.replugReopensOn = await until(async () => (await openDeck(editor)) === XL);

// Notifications: in config.json, because the daemon sends them — not in the preferences.
await openSettings(editor);
const configJson = async () => JSON.parse(await fs.readFile(path.join(configDir, 'config.json'), 'utf8'));
r.notificationsShown = await inPage(editor, 'settings', "[document.querySelector('#settings-notifications').checked, document.querySelector('#settings-notifications').disabled]");
await inPage(editor, 'settings', clickIn('#settings-notifications'));
r.notificationsOffSaved = await until(async () => (await configJson()).notifications === false);
r.notificationsNotInPrefs = !('notifications' in (await prefs()));

// Icon size (Claude Design's 16a–16c): a slider in Appearance, in config.json
// because the daemon draws the icons. The sample follows every move; config.json
// changes only on release — a key let go, or the end of a drag.
const slider = "document.querySelector('[role=slider][aria-label=\"Icon size\"]')";
const sliderState = `(() => { const s = ${slider}; const img = document.querySelector('[data-settings=icon-sample] img'); return { now: s.getAttribute('aria-valuenow'), text: s.getAttribute('aria-valuetext'), min: s.getAttribute('aria-valuemin'), max: s.getAttribute('aria-valuemax'), value: s.parentElement.querySelector('.sp-slider-value').textContent, ticks: s.querySelectorAll('.sp-slider-tick').length, sample: img.getAttribute('width'), row: s.closest('.sp-row')?.textContent ?? '' }; })()`;
const key = (type, k) => `(() => { ${slider}.dispatchEvent(new KeyboardEvent('${type}', { key: '${k}', bubbles: true, cancelable: true })); return true; })()`;
const iconSizeOnDisk = async () => (await configJson()).defaults?.builtinIconSize ?? 'absent';
r.iconSizeAtRest = await inPage(editor, 'settings', sliderState);
await inPage(editor, 'settings', key('keydown', 'ArrowRight'));
await sleep(100);
await inPage(editor, 'settings', key('keydown', 'ArrowRight'));
// Longer than the store's 400 ms autosave: a value saved too early would be on disk by now.
await sleep(900);
r.iconSizeWhileHeld = { shown: await inPage(editor, 'settings', sliderState), onDisk: await iconSizeOnDisk() };
await inPage(editor, 'settings', key('keyup', 'ArrowRight'));
r.iconSizeKeySaved = await until(async () => (await iconSizeOnDisk()) === 55);
await inPage(editor, 'settings', key('keydown', 'End'));
await inPage(editor, 'settings', key('keyup', 'End'));
r.iconSizeEnd = await until(async () => (await iconSizeOnDisk()) === 100);
// A drag, by pointer: down at the left end, move to the middle, up.
const pointer = (type, fraction) => `(() => { const s = ${slider}; const r = s.getBoundingClientRect(); s.dispatchEvent(new PointerEvent('${type}', { bubbles: true, pointerId: 1, button: 0, clientX: r.left + r.width * ${fraction}, clientY: r.top + 12 })); return true; })()`;
await inPage(editor, 'settings', pointer('pointerdown', 0.02));
await inPage(editor, 'settings', pointer('pointermove', 0.5));
await sleep(900);
r.iconSizeWhileDragging = { shown: await inPage(editor, 'settings', sliderState), onDisk: await iconSizeOnDisk() };
await inPage(editor, 'settings', pointer('pointerup', 0.5));
r.iconSizeDragSaved = await until(async () => (await iconSizeOnDisk()) === 65);

// Round 4's rows in Appearance: Touch feedback, Label font and Key colour, in config.json.
r.appearanceRows = await inPage(editor, 'settings', "(() => { const t = [...document.querySelectorAll('[data-settings-section=general] .sp-row-title')].map((e) => e.textContent); return t.slice(t.indexOf('Accent color')); })()");
r.touchAtRest = await inPage(editor, 'settings', "(() => { const s = document.querySelector('#settings-touch-feedback'); return { checked: s.checked, row: s.closest('.sp-row').textContent }; })()");
await inPage(editor, 'settings', clickIn('#settings-touch-feedback'));
r.touchOffSaved = await until(async () => (await configJson()).defaults?.touchFeedback === false);
const fontMenu = "(() => { const t = document.querySelector('[data-settings=label-font]'); t.click(); const rows = [...document.querySelectorAll('[data-dropdown-menu] [role=option]')].map((o) => ({ value: o.dataset.value, label: o.querySelector('.dropdown-shown').textContent, face: o.querySelector('.dropdown-shown').style.fontFamily, note: o.querySelector('.dropdown-note')?.textContent ?? null })); t.click(); return { trigger: t.dataset.value, detail: t.closest('.sp-row').querySelector('.sp-row-detail')?.textContent ?? null, rows }; })()";
// until() answers only whether it saw it: what it saw is kept here.
r.fontsAtRest = null;
await until(async () => {
  const m = await inPage(editor, 'settings', fontMenu);
  if (m.rows.length > 2) r.fontsAtRest = m;
  return r.fontsAtRest !== null;
});
const someFont = r.fontsAtRest ? r.fontsAtRest.rows[1].value : null;
if (someFont !== null) await inPage(editor, 'settings', pickIn('[data-settings=label-font]', someFont));
r.fontSaved = someFont !== null && (await until(async () => (await configJson()).defaults?.labelFont === someFont));
// A font that is not installed, as a config from another machine names one: written by hand, then looked at again.
{
  const c = await configJson();
  c.defaults = { ...c.defaults, labelFont: 'Orbitron Not Here' };
  await fs.writeFile(path.join(configDir, 'config.json'), JSON.stringify(c, null, 2) + '\n');
}
r.fontMissing = null;
await until(async () => {
  await inPage(editor, 'settings', "(() => { window.dispatchEvent(new Event('focus')); return true; })()");
  const m = await inPage(editor, 'settings', fontMenu);
  if (m.trigger === 'Orbitron Not Here' && m.detail === 'Not installed. Using the default.') r.fontMissing = m;
  return r.fontMissing !== null;
});
const colourOnDisk = async () => (await configJson()).defaults?.background ?? 'absent';
r.colourAtRest = await inPage(editor, 'settings', "(() => { const p = document.querySelector('[data-colour-picker=key-colour]'); return { value: p.dataset.value, swatch: p.querySelector('[data-colour-swatch]').style.background, hex: p.querySelector('[data-colour-hex]').value, placeholder: p.querySelector('[data-colour-hex]').placeholder }; })()");
await inPage(editor, 'settings', clickIn('[data-colour-picker=key-colour] [data-colour-swatch]'));
r.colourChips = await inPage(editor, 'settings', "[...document.querySelectorAll('[data-colour-picker=key-colour] [data-colour-chip]')].map((c) => c.dataset.colourChip)");
await inPage(editor, 'settings', clickIn('[data-colour-picker=key-colour] [data-colour-chip=\"#2b2350\"]'));
r.colourSaved = await until(async () => (await colourOnDisk()) === '#2b2350');
await inPage(editor, 'settings', clickIn('[data-colour-picker=key-colour] [data-colour-chip=default]'));
r.colourDefault = await until(async () => (await colourOnDisk()) === 'absent');
await inPage(editor, 'settings', "(() => { const i = document.querySelector('[data-colour-picker=key-colour] [data-colour-hex]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, '#17382C'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
r.colourTyped = await until(async () => (await colourOnDisk()) === '#17382c');
r.colourEscCloses = await inPage(editor, 'settings', "(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return new Promise((done) => setTimeout(() => done(document.querySelector('[data-colour-picker=key-colour] [data-colour-chip]') === null), 80)); })()");

// Sleep when the screen locks: on by default, in config.json because the daemon sleeps the decks.
r.sleepShown = await inPage(editor, 'settings', "[document.querySelector('#settings-sleep-on-lock').checked, document.querySelector('#settings-sleep-on-lock').disabled]");
// The line under it, and that it fits on one: a locked session's decks do nothing whatever the switch says (src/sleep.ts).
r.sleepLine = await inPage(editor, 'settings', "(() => { const line = document.querySelector('[data-settings-group=sleep] .sp-row-detail'); const text = document.createRange(); text.selectNodeContents(line); return { says: line.textContent, lines: text.getClientRects().length }; })()");
await inPage(editor, 'settings', clickIn('#settings-sleep-on-lock'));
r.sleepOffSaved = await until(async () => (await configJson()).defaults?.sleep?.onLock === false);

// Idle dimming: a desktop that offers it (a stand-in says so), then one that doesn't.
const idleView = `(() => ({
  dimAfter: document.querySelector('#settings-dim-after').dataset.value,
  dimDisabled: document.querySelector('#settings-dim-after').disabled,
  sleepDisabled: document.querySelector('#settings-sleep-after').disabled,
  dimToDisabled: String(document.querySelector('[role=slider][aria-label="Dim to"]').closest('.sp-slider, [class*=sp-slider]')?.className.includes('sp-slider-disabled') ?? null),
  dimToNow: document.querySelector('[role=slider][aria-label="Dim to"]').getAttribute('aria-valuenow'),
  note: document.querySelector('[data-settings=idle-unavailable]')?.textContent ?? null,
  options: document.querySelector('#settings-dim-after').disabled ? null : ${listOf('#settings-dim-after')},
}))()`;
const choose = pickIn;
const sleepOnDisk = async () => (await configJson()).defaults?.sleep ?? null;
r.idleAtRest = await inPage(editor, 'settings', idleView);
await inPage(editor, 'settings', choose('#settings-dim-after', '60'));
await inPage(editor, 'settings', choose('#settings-sleep-after', '300'));
r.idleSaved = await until(async () => { const v = await sleepOnDisk(); return v?.dimAfter === 60 && v?.sleepAfter === 300 && v?.onLock === false; });
r.idleEnabled = await inPage(editor, 'settings', idleView);
await inPage(editor, 'settings', choose('#settings-dim-after', ''));
await inPage(editor, 'settings', choose('#settings-sleep-after', ''));
r.idleOffSaved = await until(async () => { const v = await sleepOnDisk(); return v?.dimAfter === undefined && v?.sleepAfter === undefined; });
process.env.FAKE_IDLE_UNAVAILABLE = '1';
await inPage(editor, 'settings', "window.location.reload(), true").catch(() => undefined);
await sleep(1200);
await nav(editor, 'general');
// The page asks the daemon, which starts a helper to find out (a stand-in in Node here), and greys the controls out
// until the answer comes: read before it, they were greyed out for that reason and the note was not there yet
// (seen twice in five runs on a busy machine). So the note is waited for, and the controls read after it.
await until(async () => (await inPage(editor, 'settings', "document.querySelector('[data-settings=idle-unavailable]') !== null").catch(() => false)) === true, 10_000);
r.idleUnavailable = await inPage(editor, 'settings', idleView);
delete process.env.FAKE_IDLE_UNAVAILABLE;
await inPage(editor, 'settings', "window.location.reload(), true").catch(() => undefined);
await sleep(1200);
await nav(editor, 'general');

// Label size: the same slider, over defaults.labelSize. Saved on release, the sample live.
const labelSlider = "document.querySelector('[role=slider][aria-label=\"Label size\"]')";
const labelState = `(() => { const s = ${labelSlider}; return { now: s.getAttribute('aria-valuenow'), min: s.getAttribute('aria-valuemin'), max: s.getAttribute('aria-valuemax'), sample: document.querySelector('[data-settings=label-sample]').style.fontSize }; })()`;
const labelKey = (type, k) => `(() => { ${labelSlider}.dispatchEvent(new KeyboardEvent('${type}', { key: '${k}', bubbles: true, cancelable: true })); return true; })()`;
const labelOnDisk = async () => (await configJson()).defaults?.labelSize ?? 'absent';
r.labelAtRest = await inPage(editor, 'settings', labelState);
await inPage(editor, 'settings', labelKey('keydown', 'End'));
await sleep(900);
r.labelWhileHeld = { shown: await inPage(editor, 'settings', labelState), onDisk: await labelOnDisk() };
await inPage(editor, 'settings', labelKey('keyup', 'End'));
r.labelSaved = await until(async () => (await labelOnDisk()) === 28);

// Dropdowns: none is native, whose popup is the system's, and each looks like Show in
// editor's trigger and panel: the Device crumb here, with two decks connected.
const look = `const lookOf = (el) => { const c = getComputedStyle(el); return [c.display, c.backgroundColor, c.borderTopWidth, c.borderTopColor, c.borderTopLeftRadius, c.paddingTop, c.paddingLeft, c.fontSize].join(' '); };`;
r.deviceLook = await inPage(editor, 'editor', `(() => { ${look} const d = document.querySelector('.show-in-editor-trigger'); d.click(); return new Promise((done) => setTimeout(() => { const p = document.querySelector('.show-in-editor'); const c = getComputedStyle(p); const out = { trigger: lookOf(d), panel: [c.backgroundColor, c.borderTopLeftRadius, c.borderTopWidth, c.borderTopColor, c.boxShadow].join(' '), multideck: d.closest('[data-multideck]') !== null }; d.click(); done(out); }, 80)); })()`);
const dropdownsIn = `(() => { ${look}
  const rgb = (c) => (c.match(/[\\d.]+/g) || []).map(Number);
  const lum = (c) => { const v = rgb(c).slice(0, 3).map((x) => { const s = x / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
  const seen = [...document.querySelectorAll('[data-dropdown]')].map((t) => {
    const name = t.id || t.dataset.crumb || t.getAttribute('aria-label');
    const trigger = lookOf(t);
    if (t.disabled) return { name, trigger, panel: null };
    t.click();
    const m = document.querySelector('[data-dropdown-menu]');
    const c = getComputedStyle(m);
    const o = getComputedStyle(m.querySelector('[role=option]'));
    const a = lum(c.backgroundColor), b = lum(o.color);
    const box = m.getBoundingClientRect();
    const out = { name, trigger, panel: [c.backgroundColor, c.borderTopLeftRadius, c.borderTopWidth, c.borderTopColor, c.boxShadow].join(' '), contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), inWindow: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight, box: [box.left, box.top, box.right, box.bottom, innerWidth, innerHeight].map(Math.round).join(' '), onTop: m.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) };
    t.click();
    return out;
  });
  return { native: document.querySelectorAll('select').length, seen };
})()`;
r.dropdownsSettings = await inPage(editor, 'settings', dropdownsIn);
r.dropdownsEditor = await inPage(editor, 'editor', dropdownsIn);
// By keyboard: an arrow opens it on the selection, an arrow moves, Enter picks, and Esc only closes.
const keys = (id, key) => `(() => { const el = document.activeElement; el.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true })); return true; })()`;
await inPage(editor, 'settings', "(document.querySelector('#settings-sleep-after').focus(), true)");
await inPage(editor, 'settings', keys('', 'ArrowDown'));
r.keyboardOpen = await inPage(editor, 'settings', "document.activeElement?.getAttribute('role')");
await inPage(editor, 'settings', keys('', 'ArrowDown'));
r.keyboardMoved = await inPage(editor, 'settings', "document.activeElement?.dataset.value");
await inPage(editor, 'settings', keys('', 'Escape'));
await sleep(100);
r.keyboardEscaped = await inPage(editor, 'settings', "({ open: document.querySelector('[data-dropdown-menu]') !== null, focus: document.activeElement?.id, value: document.querySelector('#settings-sleep-after').dataset.value })");
// Tab out of an open list: back on the trigger, the browser left to move on from there, so nobody loses their place.
await inPage(editor, 'settings', "(document.querySelector('#settings-sleep-after').click(), true)");
r.keyboardTab = await inPage(editor, 'settings', "(() => { const prevented = !document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })); return new Promise((done) => setTimeout(() => done({ prevented, focus: document.activeElement?.id, open: document.querySelector('[data-dropdown-menu]') !== null }), 80)); })()");


// Reset to defaults asks first: a button, not a link, and one click changes nothing; Keep keeps.
r.resetButton = await inPage(
  editor,
  'settings',
  "(() => { const b = document.querySelector('[data-settings=reset]'); return { text: b.textContent, tag: b.tagName, quiet: b.classList.contains('sp-button-quiet') }; })()",
);
const prefsBeforeReset = JSON.stringify(await prefs());
await inPage(editor, 'settings', clickIn('[data-settings=reset]'));
r.resetAsks = await inPage(editor, 'settings', "document.querySelector('[data-settings-confirm=reset]')?.textContent ?? null");
await sleep(600);
r.oneClickChangesNothing = JSON.stringify(await prefs()) === prefsBeforeReset && (await configJson()).notifications === false;
await inPage(editor, 'settings', clickIn('[data-settings=keep-settings]'));
await sleep(600);
r.keepKeeps = JSON.stringify(await prefs()) === prefsBeforeReset && (await inPage(editor, 'settings', "document.querySelector('[data-settings-confirm=reset]') === null"));
// Reset, confirmed: all three back, the accent gone from the editor, notifications on again.
await inPage(editor, 'settings', clickIn('[data-settings=reset]'));
await inPage(editor, 'settings', clickIn('[data-settings=confirm-reset]'));
r.notificationsBackOn = await until(async () => !('notifications' in (await configJson())));
r.iconSizeBackToDefault = await until(async () => (await iconSizeOnDisk()) === 'absent') && (await inPage(editor, 'settings', sliderState)).now === '45.5';
r.sleepBackOn = await until(async () => (await configJson()).defaults?.sleep === undefined);
r.labelBackToDefault = await until(async () => (await labelOnDisk()) === 'absent');
r.appearanceBackToDefault = await until(async () => {
  const d = (await configJson()).defaults ?? {};
  return d.touchFeedback === undefined && d.labelFont === undefined && d.background === undefined;
});
r.reset = await until(async () => {
  const p = await prefs();
  return p.defaultDeck === null && p.closeToTray === true && p.accent === 'blue';
});
r.accentAfterReset = await until(async () => (await editorAccent(editor)) === 'blue');
r.resetShown = [
  await nav(editor, 'decks').then(() => inPage(editor, 'settings', "document.querySelector('#settings-default-deck').dataset.value")),
  await nav(editor, 'general').then(() => inPage(editor, 'settings', "document.querySelector('#settings-close-to-tray').checked")),
];

// Done closes the settings window and leaves the editor open.
await inPage(editor, 'settings', clickClosing('Done'));
r.doneCloses = await until(async () => {
  const s = await stateOf(editor);
  return !s.settingsOpen && s.windowOpen;
});

// Close to system tray, unticked: closing the editor now quits.
await openSettings(editor);
await inPage(editor, 'settings', clickIn('#settings-close-to-tray'));
r.trayOffSaved = await until(async () => (await prefs()).closeToTray === false);
editor.send('close');
r.quitWhenOff = await until(() => editor.exited !== null);
r.quitCode = editor.exited?.code ?? null;
if (editor.exited === null) editor.child.kill();

check('Automatic opens on the first connected deck with a layout (the V2, first in config)', () => assert.equal(r.automaticOpensOn, V2));
check('the gear opens one settings window; a second click brings it forward rather than opening another', () => assert.equal(r.windowsWithSettings, 2));
check('it opens on General, with the sidebar: General, Decks, INTEGRATIONS (OBS Studio, VTube Studio, Twitch, Discord), Backups, About', () => {
  assert.equal(r.layout.page, 'general');
  assert.deepEqual(r.layout.nav, ['General', 'Decks', 'OBS Studio', 'VTube Studio', 'Twitch', 'Discord', 'Backups', 'About']);
  assert.equal(r.layout.heading, 'INTEGRATIONS');
});
check('"Changes save automatically" only where it is true: General and Decks, not OBS (its own Save) or the other pages', () => {
  assert.equal(r.layout.note, 'Changes save automatically');
  assert.equal(r.shown.decksNote, 'Changes save automatically');
  assert.deepEqual(r.notes, { obs: '', vts: '', twitch: '', backups: '', about: '' });
});
check('the settings window shows every deck by name, Automatic, close-to-tray on, blue, and the corrected subtitle', () => {
  assert.deepEqual(r.shown.deckOptions, ['Automatic', 'Deck V2', 'Deck XL']);
  assert.equal(r.shown.deckValue, '');
  assert.equal(r.shown.closeToTray, true);
  assert.equal(r.shown.accentChecked, 'blue');
  assert.match(r.shown.subtitle, /system tray/);
  assert.doesNotMatch(r.shown.subtitle, /keys/i, 'the keys run whatever the editor does');
  assert.equal(r.shown.title, 'Deckhand Settings');
});
check('the editor window cannot change settings through the bridge', () => assert.notEqual(r.editorRefused, 'teal'));
check("About shows the installed version, selectable to copy, beside Deckhand's own icon", () => {
  assert.equal(r.about.text, 'v9.8.7-check');
  assert.equal(r.about.select, 'text');
  assert.match(r.about.icon ?? '', /deckhand/);
  assert.equal(r.about.iconLoaded, true);
});
check('the releases link opens the GitHub releases page, once, and only from the settings window', () => {
  assert.equal(r.opened, 'https://github.com/juicetheforce/deckhand/releases\n');
  assert.equal(r.editorOpenRefused.ok, false);
});
check('Check for updates: asked GitHub once when the editor opened, as "Deckhand", saying nothing about this install', () => {
  assert.equal(r.updatesOnOpen.requests, 1);
  assert.equal(r.updatesOnOpen.headers['user-agent'], 'Deckhand');
  assert.ok(!JSON.stringify(r.updatesOnOpen.headers).includes('9.8.7'), 'the installed version was sent');
});
check('a newer release: About says "Update available" and names it; no dot on About, and the switch has left', () => {
  assert.equal(r.updateShown.available, true);
  assert.match(r.updateShown.row ?? '', /Update available.*Deckhand v9\.9\.0/);
  assert.equal(r.updateShown.dot, false);
  assert.equal(r.updateShown.switchHere, false);
});
check("its link opens that release's page", () => {
  assert.equal(r.updateOpened, 'https://github.com/juicetheforce/deckhand/releases/tag/v9.9.0\n');
});
check('the pill: one word, immediately left of the settings icon, with the design\'s tooltip and label; no panel until asked', () => {
  assert.deepEqual({ pill: r.pillAtRest.pill, title: r.pillAtRest.title, label: r.pillAtRest.label, before: r.pillAtRest.beforeSettings, panel: r.pillAtRest.panelTitle }, {
    pill: 'Update', title: 'Deckhand v9.9.0 is available', label: 'Update available: Deckhand v9.9.0', before: true, panel: null,
  });
});
check('the panel: the version, what you have, three lines of What\'s new in plain text, the release\'s own line, Copy, the hint', () => {
  assert.equal(r.pillOpen.panelTitle, 'Deckhand v9.9.0');
  assert.equal(r.pillOpen.sub, 'You have v9.8.7-check');
  assert.deepEqual(r.pillOpen.lines, ['First line', 'Second line', 'Third line']);
  assert.equal(r.pillOpen.command, `$${UPDATE_LINE}`);
  assert.equal(r.pillOpen.copy, 'Copy');
  assert.equal(r.pillOpen.hint, 'When it’s done, relaunch here.');
  assert.equal(r.pillOpen.onTop, true, 'the panel is whole, inside the window, and on top');
});
check('Copy: copies the line, says Copied, and is back after 2 s; nothing runs', () => {
  assert.equal(r.pillCopied.copy, 'Copied');
  assert.equal(r.copiedLog, `copied ${UPDATE_LINE}\n`);
  assert.equal(r.pillCopiedAfter, 'Copy');
});
check('Full release notes opens the page from the editor', () => assert.equal(r.notesOpened, 'https://github.com/juicetheforce/deckhand/releases/tag/v9.9.0\n'));
check('Esc, a click outside and the pill again each close it, and the pill stays', () => {
  assert.equal(r.pillEscaped.panelTitle, null);
  assert.equal(r.pillEscaped.pill, 'Update');
  assert.equal(r.pillClickedOutside, null);
  assert.equal(r.pillClickedAgain, null);
});
check('the update installed while its panel is open: Relaunch, a button of its own, in the pill\'s place, the panel closed, About\'s row gone', () => {
  assert.deepEqual(r.installedOver, { relaunch: 'Relaunch', before: true, same: false, pill: false, panel: false, about: false, aboutOpenedAfter: false });
});
check('and rolled back: the pill again, its panel closed, About\'s row back', () => {
  assert.deepEqual({ relaunch: r.rolledBack.relaunch, pill: r.rolledBack.pill, panel: r.rolledBack.panel, about: r.rolledBack.about }, { relaunch: null, pill: true, panel: false, about: true });
});
check('the panel is whole on the screen where the toolbar wraps and the pill comes first on its second line', () => assert.deepEqual(r.pillAtTheLeft, { left: true, right: true }));
check('Not now: no pill, stored for that version, and About still says', () => {
  assert.equal(r.notNowStored, true);
  assert.deepEqual(r.afterNotNow, { pill: null, about: true });
});
check('Check for updates is in General, with the design\'s words, after Appearance', () => {
  assert.match(r.switchInGeneral.text ?? '', /Check for updatesShows Update in the title bar when a new version is out/);
  assert.equal(r.switchInGeneral.on, true);
});
check('switched off: nothing shown, nothing asked, kept in the preferences', () => {
  assert.equal(r.updateOffStored, true);
  assert.equal(r.updateOff.view.available, false);
  assert.equal(r.updateOff.pill, null);
  assert.equal(r.updateOff.requests, 1);
});
check('switched on again: asked once more, at once, and shown', () => {
  assert.equal(r.updateOnAgain.shown, true, 'asked again after an install of v9.9.0 while open, the update check took the version on disk, not the one running');
  assert.equal(r.updateOnAgain.requests, 2);
  assert.equal(r.aboutAfterInstall, 'v9.8.7-check', 'About read the version on disk, not the one running');
});
check('Notifications starts ticked; unticking writes "notifications": false to config.json, not the preferences', () => {
  assert.deepEqual(r.notificationsShown, [true, false]);
  assert.equal(r.notificationsOffSaved, true);
  assert.equal(r.notificationsNotInPrefs, true);
});
check('Reset to defaults is a button, without an ellipsis, and asks first: one click changes nothing, Keep keeps', () => {
  assert.deepEqual(r.resetButton, { text: 'Reset to defaults', tag: 'BUTTON', quiet: false });
  assert.match(r.resetAsks ?? '', /^Reset the default deck, close to tray, sleep settings, notifications, accent color, icon size, touch feedback, label font, key colour and label size to their defaults\?ResetKeep$/);
  assert.equal(r.oneClickChangesNothing, true);
  assert.equal(r.keepKeeps, true);
});
check('Reset to defaults turns notifications back on: the field leaves config.json', () => assert.equal(r.notificationsBackOn, true));
check('Icon size: a slider in Appearance showing the true figure (Ryan, 2026-11-22) — 25–100% in steps of 5, no ticks (more than 12 steps), the default 45.5 shown as 46% — its sample a 56 px key\'s icon at 45.5% of it', () => {
  assert.deepEqual({ ...r.iconSizeAtRest, row: undefined }, { now: '45.5', text: '46%', min: '25', max: '100', value: '46%', ticks: 0, sample: '25', row: undefined });
  assert.match(r.iconSizeAtRest.row, /^Icon sizeBuilt-in icons on keys/);
});
check('Icon size by keyboard: from the in-between 45.5, onto the steps — 50, then 55 — the sample following at once, config.json changing only when the key is let go, the figure stored as shown; End is the top (100: a built-in filling the key)', () => {
  // Two steps up: 55% shown and stored, a 31 px sample.
  assert.deepEqual(r.iconSizeWhileHeld, { shown: { ...r.iconSizeWhileHeld.shown, now: '55', value: '55%', sample: '31' }, onDisk: 'absent' });
  assert.equal(r.iconSizeKeySaved, true);
  assert.equal(r.iconSizeEnd, true);
});
check('Icon size by dragging: snapped to the step, the sample live, nothing saved until the pointer is let go', () => {
  assert.equal(r.iconSizeWhileDragging.shown.now, '65', 'the middle of 25–100 (62.5), on a step');
  assert.equal(r.iconSizeWhileDragging.onDisk, 100);
  assert.equal(r.iconSizeDragSaved, true);
});
check('Reset to defaults puts Icon size back to 46% (45.5): the field leaves config.json', () => assert.equal(r.iconSizeBackToDefault, true));
check('Appearance, in order: Accent color, Icon size, Touch feedback, Label font, Key colour, Label size', () =>
  assert.deepEqual(r.appearanceRows.slice(0, 6), ['Accent color', 'Icon size', 'Touch feedback', 'Label font', 'Key colour', 'Label size']));
check('Touch feedback: on by default, "Pressed look on virtual decks", and off is saved in config.json', () => {
  assert.equal(r.touchAtRest.checked, true);
  assert.match(r.touchAtRest.row, /^Touch feedbackPressed look on virtual decks/);
  assert.equal(r.touchOffSaved, true);
});
check('Label font: Default first with the font it is, then the installed fonts, each in its own face; a choice is saved', () => {
  assert.ok(r.fontsAtRest, 'no fonts listed');
  const [first, ...fonts] = r.fontsAtRest.rows;
  assert.equal(first.label, 'Default');
  assert.equal(first.value, '');
  assert.ok(first.note && first.note.length > 0, 'Default names the font it is');
  assert.ok(fonts.every((f) => f.face.startsWith(`"${f.value}"`) || f.face.startsWith(`'${f.value}'`) || f.face.startsWith(f.value)), JSON.stringify(fonts.slice(0, 3)));
  const labels = fonts.map((f) => f.label);
  assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })), 'A to Z');
  assert.equal(r.fontSaved, true);
});
check('a chosen font that is not installed keeps its name and says "Not installed. Using the default."', () => {
  assert.ok(r.fontMissing, 'never shown');
  assert.equal(r.fontMissing.rows[1].label, 'Orbitron Not Here', 'listed under Default, with its name');
});
check('Key colour: Default to start; Default and the twelve swatches; a swatch, Default and a typed colour each saved as defaults.background; Esc closes', () => {
  assert.deepEqual(r.colourAtRest, { value: 'default', swatch: 'rgb(16, 16, 20)', hex: '', placeholder: 'Default' });
  assert.equal(r.colourChips.length, 13);
  assert.equal(r.colourChips[0], 'default');
  assert.equal(r.colourSaved, true);
  assert.equal(r.colourDefault, true);
  assert.equal(r.colourTyped, true);
  assert.equal(r.colourEscCloses, true);
});
check('Reset to defaults puts Touch feedback, Label font and Key colour back: their fields leave config.json', () => assert.equal(r.appearanceBackToDefault, true));
check('Dim after, Dim to and Sleep after: off by default, each saved in config.json without losing the others, Dim to only with Dim after', () => {
  assert.deepEqual({ ...r.idleAtRest, options: undefined }, { dimAfter: '', dimDisabled: false, sleepDisabled: false, dimToDisabled: 'true', dimToNow: '20', note: null, options: undefined });
  assert.deepEqual(r.idleAtRest.options, ['Off', '1 minute', '2 minutes', '5 minutes', '10 minutes', '15 minutes', '30 minutes', '1 hour']);
  assert.equal(r.idleSaved, true);
  assert.equal(r.idleEnabled.dimToDisabled, 'false');
  assert.equal(r.idleOffSaved, true);
});
check('a desktop without idle notifications: the controls greyed out, and the sentence that says why', () => {
  assert.equal(r.idleUnavailable.dimDisabled, true);
  assert.equal(r.idleUnavailable.sleepDisabled, true);
  assert.equal(r.idleUnavailable.dimToDisabled, 'true');
  assert.equal(r.idleUnavailable.note, 'Dimming after idle isn’t available on this desktop; the decks still sleep when the screen locks.');
});
check('no dropdown is native, in either window: a native popup is the system\'s to draw', () => {
  assert.equal(r.dropdownsSettings.native, 0);
  assert.equal(r.dropdownsEditor.native, 0);
});
check('every dropdown looks like Show in editor: its trigger and its panel, readable, whole and on top', () => {
  assert.equal(r.deviceLook.multideck, true);
  const all = [...r.dropdownsSettings.seen, ...r.dropdownsEditor.seen];
  const names = all.map((d) => d.name);
  for (const name of ['settings-dim-after', 'settings-sleep-after', 'profile']) assert.ok(names.includes(name), `${name} was not looked at: ${names.join()}`);
  for (const d of all) {
    assert.equal(d.trigger, r.deviceLook.trigger, `${d.name}: trigger`);
    if (d.panel === null) continue;
    assert.equal(d.panel, r.deviceLook.panel, `${d.name}: panel`);
    assert.ok(d.contrast >= 4.5, `${d.name}: contrast ${d.contrast}`);
    assert.equal(d.inWindow, true, `${d.name}: outside the window (left top right bottom, window: ${d.box})`);
    assert.equal(d.onTop, true, `${d.name}: covered`);
  }
});
check('a dropdown by keyboard: an arrow opens it on an option, an arrow moves, Esc closes it, changes nothing, and returns to it', () => {
  assert.equal(r.keyboardOpen, 'option');
  assert.equal(r.keyboardMoved, '60');
  assert.deepEqual(r.keyboardEscaped, { open: false, focus: 'settings-sleep-after', value: '' });
});
check('Tab out of an open list closes it, on its trigger, and leaves the browser to move on', () => {
  assert.deepEqual(r.keyboardTab, { prevented: false, focus: 'settings-sleep-after', open: false });
});
check('Sleep when the screen locks: on by default, off saved in config.json, and Reset to defaults turns it on', () => {
  assert.deepEqual(r.sleepShown, [true, false]);
  assert.deepEqual(r.sleepLine, { says: 'Stream Decks go dark until you unlock. On or off, their keys do nothing while locked.', lines: 1 });
  assert.equal(r.sleepOffSaved, true);
  assert.equal(r.sleepBackOn, true);
});
check('Label size: a slider from 8 to 28, 14 by default, the sample live, saved on release, and Reset to defaults removes it', () => {
  assert.deepEqual(r.labelAtRest, { now: '14', min: '8', max: '28', sample: '11px' });
  assert.deepEqual(r.labelWhileHeld, { shown: { now: '28', min: '8', max: '28', sample: '22px' }, onDisk: 'absent' });
  assert.equal(r.labelSaved, true);
  assert.equal(r.labelBackToDefault, true);
});
check('each change is saved at once; the accent reaches the editor behind it live, and the settings window too', () => {
  assert.equal(r.deckSaved, true);
  assert.equal(r.accentSaved, true);
  assert.equal(r.accentLiveInEditor, true);
  assert.equal(r.accentInSettings, 'purple');
});
check('changing Default deck does not move the editor that is open', () => assert.equal(r.editorStillOnV2, V2));
check('closing the editor closes the settings window with it', () => {
  assert.equal(r.closedToTray, true);
  assert.equal(r.windowsInTray, 0);
});
check('reopened, the editor opens on the Default deck (the XL), in the chosen accent', () => {
  assert.equal(r.reopensOn, XL);
  assert.equal(r.accentAfterReopen, 'purple');
});
check('with the XL unplugged the setting still names it, but the list offers only the V2 and shows Automatic', () => {
  assert.equal(r.unpluggedMovesToV2, true);
  assert.deepEqual(r.unpluggedShown, { options: ['Automatic', 'Deck V2'], value: '' });
  assert.equal(r.unpluggedStillSaved, XL);
});
check('reopened with the XL unplugged it opens on the first connected deck; with the XL back, on the XL', () => {
  assert.equal(r.unpluggedReopensOn, V2);
  assert.equal(r.replugReopensOn, true);
});
check('Reset to defaults puts all three back, on disk, in the window and in the editor', () => {
  assert.equal(r.reset, true);
  assert.equal(r.accentAfterReset, true);
  assert.deepEqual(r.resetShown, ['', true]);
});
check('Done closes the settings window and leaves the editor open', () => assert.equal(r.doneCloses, true));
check('with Close to system tray unticked, closing the editor quits', () => {
  assert.equal(r.trayOffSaved, true);
  assert.equal(r.quitWhenOff, true);
  assert.equal(r.quitCode, 0);
});

stopWatching();
await daemon.stop();
github.close();
// Retries: Electron's helper processes write to userData for a moment after
// the editor exits, so the first rmdir can meet ENOTEMPTY (check:failures did).
await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
