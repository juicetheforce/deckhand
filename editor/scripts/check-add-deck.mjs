// Add a virtual deck… and a placed deck's Remove… in Settings › Decks (boards 30a to 30f, 34b), in the real editor, with the
// real virtual driver on stand-in helpers: real Electron, a fake daemon on a scratch socket.
//
// - Add is there with no touchscreen connected, whose type then can't be chosen; the screens by name, the connector after it
//   when two are alike. Where the desktop can't place a deck, Any screen says so and can't be chosen.
// - A grid: its name filled in, its real size as the numbers change, the person's own texture among the backgrounds; Place
//   brings it up on the screens, and Place there saves the deck, its one page and its background, listed last, shown in the
//   editor, with nothing said.
// - Drawn out: Draw, a rectangle, Place, then its first page's starting points for that rectangle — each grid offered once —
//   a preset edge to edge, a template, or Blank, which closes Settings and opens Edit layout, empty.
// - Cancel and Esc, in the dialog and on the screen, at every step: nothing saved, no overlay left.
// - Nothing can be saved: Add a virtual deck… says why instead of opening. Come true in the dialog: Place says it, with
//   nothing brought up, and so does Add for a deck drawn by then, which adds it once, when it can be. Come true as the deck
//   is added: the dialog closes, Settings says so, and the deck is saved once it can be, once.
// - A touchscreen that is a deck of its own: in use for any screen while it is on, and not while it is off.
// - Remove… says how many pages and keys go, keeps a copy of the configuration first, then takes the deck and its pages in
//   every profile; refused, with nothing changed, when the copy can't be written.
//
// DECKHAND_ADD_SHOTS=<folder>: one picture of the dialog per run, of the step DECKHAND_ADD_SHOT names.
//
// Usage: npm run check:add-deck   (builds first)

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { capture, inPage, onPrivateBus, startEditor as startEditorAt, stateOf, until } from './lib/drive-editor.mjs';

await onPrivateBus('DECKHAND_ADD_PRIVATE_BUS');

const editorRoot = path.join(import.meta.dirname, '..');
const repoRoot = path.join(editorRoot, '..');
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-add-'));
const configDir = path.join(scratch, 'config');
const stateDir = path.join(scratch, 'state');
const socks = path.join(scratch, 'socks');
const panelLog = path.join(scratch, 'panel.log');
const scaleFile = path.join(scratch, 'scale');
await fs.writeFile(scaleFile, '1');
await fs.mkdir(configDir);
await fs.mkdir(socks);

const from = (file) => import(pathToFileURL(path.join(repoRoot, file)).href);
const { edid, fakeSysfs, ILITEK_NODES } = await from('scripts/test/fake-sysfs.mjs');
const sysfs = fakeSysfs(scratch);
const monitor = (product, name, serial) => edid({ maker: 'TST', product, name, serial, widthMm: 527, heightMm: 296 });
await sysfs.plug('eDP-1', 'connected', edid({ maker: 'BOE', product: '0d79', name: 'NE160', widthMm: 345, heightMm: 215 }), ['2560x1600']);
await sysfs.plug('DP-1', 'connected', monitor('0002', 'Twin', 'AAA1'), ['1920x1080']);
await sysfs.plug('DP-2', 'connected', monitor('0002', 'Twin', 'BBB2'), ['1920x1080']);
const DESKS = {
  'eDP-1': { screen: [0, 0, 2048, 1280], room: [2048, 1236], scale: 1.25 },
  'DP-1': { screen: [2048, 0, 1920, 1080], room: [1920, 1080], scale: 1 },
  'DP-2': { screen: [3968, 0, 1920, 1080], room: [1920, 1080], scale: 1 },
  'DP-4': { screen: [0, 1280, 1920, 720], room: [1920, 720], scale: 1 },
};
Object.assign(process.env, {
  DECKHAND_CONFIG_DIR: configDir,
  DECKHAND_INPUT_BIN: path.join(repoRoot, 'scripts/test/fake-input-helper.mjs'),
  DECKHAND_DRM_DIR: sysfs.drm,
  DECKHAND_INPUT_DIR: sysfs.input,
  DECKHAND_UDEV_DATA_DIR: sysfs.udev,
  DECKHAND_DEV_INPUT_DIR: sysfs.dev,
  DECKHAND_PANEL_BIN: path.join(repoRoot, 'scripts/test/fake-panel.mjs'),
  FAKE_PANEL_LOG: panelLog,
  FAKE_PANEL_INPUT_DIR: socks,
  FAKE_PANEL_DESKS: JSON.stringify(DESKS),
  FAKE_PANEL_SCALE_FILE: scaleFile,
  DBUS_SYSTEM_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
});
const { startFakeLogind } = await from('scripts/test/fake-logind.mjs');
const logind = await startFakeLogind(process.env.DBUS_SESSION_BUS_ADDRESS);
const { startDaemon, reloadLikeTheDaemon, sleep } = await from('scripts/test/control-harness.mjs');
const { createVirtualDriver } = await from('dist/drivers/virtual.js');
const virtualPower = await from('dist/services/virtual-power.js');
const { makePanel } = await from('dist/panel-presets.js');
const { remakeGrid } = await from('dist/placing.js');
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

const TOUCH = 'TST-0004';
const weave = path.join(scratch, 'weave.png');
await fs.copyFile(path.join(repoRoot, 'assets/textures/carbon-fibre.png'), weave);
const TEMPLATE = { name: 'Big one', panel: { size: { width: 600, height: 300 }, preset: 'free', controls: [{ id: 'c1', x: 10, y: 10, w: 300, h: 200, shape: 'round' }] } };
const TOUCH_PANEL = makePanel({ width: 1920, height: 720, widthMm: 243, heightMm: 91 }, 'medium');
const CONFIG = {
  version: 2,
  decks: { [TOUCH]: { name: 'Touch 10.3″', virtual: { output: 'DP-4', touch: { vendor: '222a', product: '0001', path: 'elsewhere' }, panel: TOUCH_PANEL } } },
  textures: [weave],
  templates: [TEMPLATE],
  profiles: { default: { name: 'Default', layouts: { [TOUCH]: { startPage: 't', pages: { t: { name: 'T', panel: TOUCH_PANEL, buttons: {} } } } } }, second: { name: 'Second', layouts: {} } },
  startProfile: 'default',
};
const configFile = path.join(configDir, 'config.json');
await fs.writeFile(configFile, JSON.stringify(CONFIG, null, 2) + '\n');
const onDisk = async () => JSON.parse(await fs.readFile(configFile, 'utf8'));

const daemon = await startDaemon(scratch, CONFIG, {});
let driver = createVirtualDriver(() => daemon.state.config);
daemon.deps.virtual = driver;
let scanning = Promise.resolve();
const scan = () =>
  (scanning = scanning.then(async () => {
    const found = await driver.list();
    for (const [key, session] of daemon.sessions) {
      if (found.some((f) => f.id === key) || !/^(deck-|TST)/.test(key)) continue;
      daemon.sessions.delete(key);
      await session.close();
    }
    for (const entry of found) {
      if (daemon.sessions.has(entry.id) || !daemon.state.config.profiles.default.layouts[entry.id]) continue;
      const device = await entry.open();
      if (device) await daemon.attachDevice(entry.id, device);
    }
    daemon.events.state();
  }));
const stopDriverWatch = driver.watch(() => void scan());
const stopWatching = await reloadLikeTheDaemon(daemon, { onReload: () => void scan() });
await scan();

const env = { ...process.env, DECKHAND_EDITOR_CHECK: 'tray', DECKHAND_STATE_DIR: stateDir, DECKHAND_SOCKET: daemon.socket, DECKHAND_BUILTIN_ICONS: path.join(repoRoot, 'assets', 'icons') };
delete env.ELECTRON_RUN_AS_NODE;

const frames = async () => {
  const text = await fs.readFile(panelLog, 'utf8').catch(() => '');
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map((l) => JSON.parse(l));
};
const clickIn = (selector) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('no ' + ${JSON.stringify(selector)}); if (el.disabled) throw new Error('off: ' + ${JSON.stringify(selector)}); el.click(); return true; })()`;
const inSettings = (expression) => inPage(editor, 'settings', expression);
const click = (selector) => inSettings(clickIn(selector));
const exists = (selector) => inSettings(`document.querySelector(${JSON.stringify(selector)}) !== null`);
const type = (selector, text) => inSettings(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); return i.value; })()`);
const noticeText = () => inSettings("document.querySelector('[data-vd-notice]')?.textContent ?? null");
/** Esc, as the browser tells a modal dialog of it. */
const esc = () => inSettings("document.querySelector('dialog').dispatchEvent(new Event('cancel', { cancelable: true })), true");
const closed = () => until(async () => !(await exists('dialog')));
const shotAt = async (step) => {
  if (process.env.DECKHAND_ADD_SHOT === step) await capture(editor, path.join(process.env.DECKHAND_ADD_SHOTS, `${step}.png`), 'settings');
};
async function openSettings() {
  await inPage(editor, 'editor', "document.querySelector('.toolbar-settings').click(), true");
  await until(async () => (await stateOf(editor)).settingsOpen);
  await until(async () => inSettings("document.querySelector('.settings-footer') !== null").catch(() => false));
  await click('[data-settings-nav=decks]');
  await until(() => exists('[data-vd=add]:not([disabled])'));
}
/** The dialog, on its first step with the screens listed. */
async function openAdd() {
  await click('[data-vd=add]');
  await until(() => exists('[data-vd-screen]'));
  await sleep(100);
}
const cards = () => inSettings("[...document.querySelectorAll('[data-vd-type]')].map((b) => [...b.querySelectorAll('span')].map((s) => s.textContent).join(': ') + (b.getAttribute('aria-checked') === 'true' ? ' (chosen)' : '') + (b.disabled ? ' (off)' : ''))");
const listed = () => inSettings("[...document.querySelectorAll('[data-vd-screen]')].map((b) => [...b.querySelectorAll('span')].map((s) => s.textContent).filter(Boolean).join(' ') + (b.getAttribute('aria-checked') === 'true' ? ' (chosen)' : '') + (b.disabled ? ' (off)' : ''))");
async function toWhat(connector) {
  await openAdd();
  await click(`[data-vd-screen="${connector}"]`);
  await click('[data-vd=next]');
  await until(() => exists('[data-vd-step=what]'));
}
async function tell(output, ...events) {
  for (const event of events) {
    await new Promise((resolve, reject) => {
      const c = net.connect(path.join(socks, `overlay-${output}.sock`), () => c.end(JSON.stringify(event) + '\n', resolve));
      c.on('error', reject);
    });
    await sleep(30);
  }
}
const at = (output, edge, x, y) => ({ ev: 'touch', contact: 9000, edge, x: x * DESKS[output].scale, y: y * DESKS[output].scale });
const last = async (since, output) => (await frames()).slice(since).filter((f) => f.type === 'A' && f.of === output).at(-1)?.entries ?? [];
/** Overlays that were started since and not told to quit: each start is matched by its end. */
const overlaysLeft = async () => {
  const pids = (await frames()).filter((f) => f.type === 'start' && f.overlay).map((f) => f.pid);
  return pids.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } }).length;
};
const overlaysUp = async (since) => (await frames()).slice(since).filter((f) => f.type === 'start' && f.overlay).map((f) => f.output).sort();
/** The middle of Place, or Cancel, on a new deck's own bar: picture 10, 26 of shadow's room round it. */
const button = async (since, output, which) => {
  await sleep(300);
  const b = (await last(since, output)).find((e) => e.id === 10);
  const s = DESKS[output].scale;
  return [(b.x + b.w) / s - 26 - 8 - (which === 'Place' ? 27 : 55 + 8 + 30), b.y / s + 26 + 21];
};
const press = async (since, output, which) => {
  const [x, y] = await button(since, output, which);
  await tell(output, at(output, 'down', x, y), at(output, 'up'));
};
/** Draw, and a rectangle drawn out on a screen; not yet placed. */
async function draw(output, x0, y0, x1, y1) {
  const since = (await frames()).length;
  await click('[data-vd=place]');
  await until(async () => (await last(since, output)).some((e) => e.id === 7), 8000);
  await tell(output, at(output, 'down', x0, y0), at(output, 'move', (x0 + x1) / 2, (y0 + y1) / 2), at(output, 'move', x1, y1), at(output, 'up'));
  return since;
}
const newDecks = (config) => Object.entries(config.decks).filter(([key]) => key !== TOUCH);

const r = {};
const editor = startEditorAt(electronPath, editorRoot, env);
await until(() => editor.reports.some((x) => x.event === 'ready'), 30_000);
await until(async () => (await inPage(editor, 'editor', "document.querySelector('.toolbar .pill-connected') !== null")) === true);
await openSettings();

// NO TOUCHSCREEN: Add is there all the same.
await openAdd();
r.cards = await cards();
r.screens = await listed();
r.group = await inSettings("document.querySelector('[data-settings-group=virtual-decks]').textContent");
r.count = await inSettings("document.querySelector('.vd-dialog-count').textContent");
await shotAt('where');
await esc();
r.escWhere = await closed();

// A GRID.
const before = JSON.stringify(await onDisk());
await toWhat('DP-1');
r.name = await inSettings("document.querySelector('[data-vd-field=name]').value");
r.drawFirst = await inSettings("[document.querySelector('[data-vd-how=draw]').getAttribute('aria-checked'), document.querySelector('[data-vd=place]').textContent]");
r.switches = await inSettings("document.querySelector('#vd-show-name').checked");
await shotAt('draw');
await click('[data-vd-how=grid]');
r.gridSays = await inSettings("[document.querySelector('[data-vd-real-size]').textContent, document.querySelector('[data-vd=place]').textContent, document.querySelectorAll('.vd-preview-deck > span').length]");
await click('#vd-show-name');
r.gridNamed = await inSettings("[document.querySelector('[data-vd-real-size]').textContent, document.querySelector('[data-vd-preview-name]').textContent]");
await click('#vd-show-name');
for (const [stepper, label] of [['columns', 'Fewer'], ['columns', 'Fewer'], ['columns', 'Fewer'], ['rows', 'More']]) await click(`[data-vd-stepper=${stepper}] [aria-label=${label}]`);
for (let i = 0; i < 8; i++) {
  await inSettings("(() => { document.querySelector('[aria-label=\"Key size\"][role=slider]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); return true; })()");
  await sleep(30);
}
await inSettings("(() => { document.querySelector('[aria-label=\"Key size\"][role=slider]').dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true })); return true; })()");
await sleep(100);
r.keySize = await inSettings("document.querySelector('[aria-label=\"Key size\"][role=slider]').getAttribute('aria-valuenow')");
r.numbers = await inSettings("document.querySelector('[data-vd-real-size]').textContent");
r.backgrounds = await inSettings("[...document.querySelectorAll('[data-vd-background]')].map((b) => b.getAttribute('aria-label'))");
await click('[data-vd-background="builtin:brushed-aluminium"]');
r.previewed = await until(() => inSettings("/brushed-aluminium/.test(document.querySelector('[data-vd-preview]').style.backgroundImage)"));
r.fits = await inSettings("(() => { const b = document.querySelector('.vd-dialog-body'); return [b.scrollHeight - b.clientHeight, innerHeight - document.querySelector('dialog').getBoundingClientRect().bottom >= 0]; })()");
await type('[data-vd-field=name]', 'Pads');
await shotAt('grid');
let since = (await frames()).length;
await click('[data-vd=place]');
r.gridUp = await until(async () => (await last(since, 'DP-1')).some((e) => e.id === 8), 8000);
r.gridOn = await overlaysUp(since);
r.whilePlacing = await inSettings("[document.querySelector('[data-vd=place]').disabled, document.querySelector('[data-vd=cancel-add]').disabled, document.querySelector('[data-vd=add]').disabled]");
// Where it came up: 3 × 3 of 80, 24 in from the corner; then carried to the laptop's own screen.
const [w, h] = [3 * 80 + 2 * 11 + 24, 3 * 80 + 2 * 11 + 24];
const [left, top] = [1920 - 24 - w, 1080 - 24 - h];
r.gridAt = (await last(since, 'DP-1')).find((e) => e.id === 8);
await tell('DP-1', at('DP-1', 'down', left + 60, top + 60), at('DP-1', 'move', left - 100, top - 100), at('DP-1', 'move', -1000, 300), at('DP-1', 'up'));
await press(since, 'eDP-1', 'Place');
r.gridSaved = await until(async () => newDecks(await onDisk()).length === 1, 8000);
r.gridClosed = await closed();
const afterGrid = await onDisk();
const [gridKey, gridDeck] = newDecks(afterGrid)[0] ?? [];
r.gridShown = await until(() => inPage(editor, 'editor', `document.querySelector('.grid[data-deck="${gridKey}"]') !== null`));
r.gridNotice = await noticeText();
// What New page and Change layout… size its grids for: its own area, as large as its screen shows it, not a screen's.
await until(() => daemon.sessions.has(gridKey));
r.areaFor = await inPage(editor, 'editor', `window.deckhand.virtualScreenSize('${gridKey}')`);
r.gridRow = (await until(async () => /Built-in/.test((await inSettings(`document.querySelector('[data-vd-deck="${gridKey}"] .sp-row-detail')?.textContent ?? ''`))))) && (await inSettings(`[...document.querySelectorAll('[data-vd-deck="${gridKey}"] button')].map((b) => b.textContent.trim())`));
await until(async () => (await overlaysLeft()) === 0, 4000);
r.gridLeft = await overlaysLeft();

// GIVEN UP, in every way, at every step.
const quiet = async (name, how) => {
  const was = JSON.stringify(await onDisk());
  await how();
  const shut = await closed();
  const gone = await until(async () => (await overlaysLeft()) === 0, 4000);
  await sleep(500);
  r[name] = [shut, gone, JSON.stringify(await onDisk()) === was, await noticeText()];
};
await quiet('cancelWhere', async () => { await openAdd(); await click('[data-vd=cancel-add]'); });
await quiet('escWhat', async () => { await toWhat('DP-1'); await esc(); });
await quiet('escOnScreen', async () => {
  await toWhat('DP-1');
  const from0 = (await frames()).length;
  await click('[data-vd=place]');
  await until(async () => (await last(from0, 'DP-1')).length > 0, 8000);
  r.drawOn = await overlaysUp(from0);
  await tell('DP-1', { ev: 'esc' });
});
await quiet('cancelOnScreen', async () => { await toWhat('DP-1'); const from0 = await draw('DP-1', 200, 200, 800, 500); await press(from0, 'DP-1', 'Cancel'); });
await quiet('cancelWhileDrawing', async () => {
  await toWhat('DP-1');
  const from0 = (await frames()).length;
  await click('[data-vd=place]');
  await until(async () => (await last(from0, 'DP-1')).length > 0, 8000);
  await click('[data-vd=cancel-add]');
});
// Esc in the dialog's own window, which keeps the keyboard on GNOME, with a grid up on the screens: the dialog goes, and Settings stays.
await quiet('escKeyWhilePlacing', async () => {
  await toWhat('DP-1');
  await click('[data-vd-how=grid]');
  const from0 = (await frames()).length;
  await click('[data-vd=place]');
  await until(async () => (await last(from0, 'DP-1')).some((e) => e.id === 8), 8000);
  editor.send('settings-key Escape');
});
r.settingsStay = (await stateOf(editor)).settingsOpen;
await quiet('escPage', async () => { await toWhat('DP-1'); const from0 = await draw('DP-1', 200, 200, 800, 500); await press(from0, 'DP-1', 'Place'); await until(() => exists('[data-vd-step=page]')); await esc(); });

// NOTHING CAN BE SAVED: said at once, and the dialog not opened; open by then, it stays as it was.
const errorText = () => inSettings("document.querySelector('[data-vd-error]')?.textContent ?? null");
const ALLOW = "[...document.querySelectorAll('.notices button')].find((b) => b.textContent === 'Allow reformatting')";
const refusal = async () => {
  const from0 = (await frames()).length;
  await click('[data-vd=place]');
  await until(async () => (await errorText()) !== null, 2500);
  const said = [await errorText(), (await overlaysUp(from0)).length, await exists('[data-vd-step=what]')];
  // Brought up all the same: given up on the screen, so that the run goes on.
  if (said[1] > 0) { await tell('DP-1', { ev: 'esc' }); await closed(); }
  return said;
};
const writeText = async (text) => {
  await fs.writeFile(`${configFile}.new`, text);
  await fs.rename(`${configFile}.new`, configFile);
};
const unchanged = await onDisk();
await writeText(JSON.stringify(unchanged, null, 2));
await until(() => inPage(editor, 'editor', `${ALLOW} !== undefined`));
await click('[data-vd=add]');
await until(async () => (await noticeText()) !== null, 2500);
r.formatRefused = [await noticeText(), await exists('dialog')];
if (r.formatRefused[1]) { await esc(); await closed(); }
await inPage(editor, 'editor', `(${ALLOW}.click(), true)`);
await toWhat('DP-1');
r.openedAfter = await noticeText();
await fs.chmod(configDir, 0o555);
r.folderRefused = await refusal();
await fs.chmod(configDir, 0o755);
if (!(await exists('dialog'))) await toWhat('DP-1');
since = (await frames()).length;
await click('[data-vd=place]');
r.placedOnce = [await until(async () => (await last(since, 'DP-1')).some((e) => e.id === 7), 8000), await errorText()];
await esc();
await closed();
r.refusedNothing = JSON.stringify(await onDisk()) === JSON.stringify(unchanged);

// DRAWN OUT, 600 × 300 with its padding on a screen of 3.6 units to the millimetre: the starting points for it.
const drawn = async (name, choose, showName = false) => {
  await toWhat('DP-1');
  await type('[data-vd-field=name]', name);
  if (showName) await click('#vd-show-name');
  const from0 = await draw('DP-1', 200, 200, 824, 524);
  await press(from0, 'DP-1', 'Place');
  await until(() => exists('[data-vd-step=page]'));
  await choose();
  const n = newDecks(await onDisk()).length;
  // Gone already only if it was added when it was to be refused.
  if (await exists('[data-vd=finish-add]')) await click('[data-vd=finish-add]');
  await until(async () => newDecks(await onDisk()).length === n + 1);
  const config = await onDisk();
  const [key, deck] = newDecks(config).at(-1);
  const layout = config.profiles.default.layouts[key];
  return { key, deck, page: layout.pages[layout.startPage], config };
};
r.preset = await drawn('Drawn', async () => {
  r.starting = await inSettings("[...document.querySelectorAll('[data-vd-step=page] [data-vd-size]')].map((l) => l.dataset.vdSize + ': ' + l.querySelector('.muted').textContent + (l.querySelector('input').checked ? ' (chosen)' : ''))");
  r.templates = await inSettings("[document.querySelectorAll('[data-template]').length, document.querySelectorAll('[data-template-more]').length]");
  await shotAt('page');
});
await closed();
r.template = await drawn('From a template', async () => {
  await click('[data-template="Big one"] input');
  // By now its folder is not writable: said on this step, which stays, with nothing made; and once it is, one deck.
  await fs.chmod(configDir, 0o555);
  await click('[data-vd=finish-add]');
  await until(async () => (await errorText()) !== null, 2500);
  r.addRefused = [await errorText(), await exists('[data-vd-step=page]'), await inSettings("document.querySelectorAll('[data-vd-deck]').length")];
  await fs.chmod(configDir, 0o755);
});
r.addedOnce = (await closed()) && (await inSettings("document.querySelectorAll('[data-vd-deck]').length"));
await closed();
await toWhat('DP-1');
await draw('DP-1', 300, 300, 330, 310).then((from0) => press(from0, 'DP-1', 'Place'));
await until(() => exists('[data-vd-step=page]'));
r.tinyStarting = await inSettings("[...document.querySelectorAll('[data-vd-step=page] [data-vd-size]')].map((l) => l.dataset.vdSize)");
await click('[data-vd=back]');
r.backTo = await until(() => exists('[data-vd-step=what]'));
await esc();
await closed();
// Changed by another program as it is added, over and over, so that the editor meets it in its own save and not before.
const beforeRace = await onDisk();
const outside = JSON.stringify({ ...beforeRace, decks: { ...beforeRace.decks, [TOUCH]: { ...beforeRace.decks[TOUCH], name: 'Renamed outside' } } }, null, 2) + '\n';
await toWhat('DP-1');
await type('[data-vd-field=name]', 'Raced');
await draw('DP-1', 200, 200, 824, 524).then((from0) => press(from0, 'DP-1', 'Place'));
await until(() => exists('[data-vd-step=page]'));
/** While `act` is done, config.json written by another program over and over. */
const against = async (text, act) => {
  let racing = true;
  const race = (async () => { while (racing) { await writeText(text); await sleep(15); } })();
  await sleep(30);
  const came = await act();
  racing = false;
  await race;
  return came;
};
r.raced = await against(outside, async () => (await click('[data-vd=finish-add]'), [await closed(), await noticeText()]));
const KEEP = "[...document.querySelectorAll('.notices button')].find((b) => b.textContent === 'Keep my edits')";
await until(() => inPage(editor, 'editor', `${KEEP} !== undefined`));
await inPage(editor, 'editor', `(${KEEP}?.click(), true)`);
await until(async () => newDecks(await onDisk()).length > newDecks(beforeRace).length);
r.racedKept = newDecks(await onDisk()).slice(newDecks(beforeRace).length).map(([, d]) => d.name);
await writeText(JSON.stringify(beforeRace, null, 2) + '\n');
await until(async () => (await inSettings("document.querySelectorAll('[data-vd-deck]').length")) === 1 + newDecks(beforeRace).length);
r.blank = await drawn('Blank one', () => click('[data-vd-size=blank] input'), true);
r.blankShut = await until(async () => !(await stateOf(editor)).settingsOpen);
r.blankMode = await until(() => inPage(editor, 'editor', `document.querySelector('[data-layout-box="${r.blank.key}"]') !== null && document.querySelectorAll('[data-layout-box] [data-layout-control], [data-layout-box] [data-control]').length === 0`));
r.blankTitle = await inPage(editor, 'editor', 'document.title');

// A TOUCHSCREEN, a deck of its own.
for (const node of ILITEK_NODES) await sysfs.inputNode(node);
await sysfs.plug('DP-4', 'connected', monitor('0004', 'Touch Panel'), ['1920x720']);
await scan();
await openSettings();
await openAdd();
r.touchCards = await cards();
r.touchOn = (await listed()).at(-1);
await click('[data-vd-type=touch]');
r.touchForTouch = (await listed()).at(-1);
await esc();
await closed();
virtualPower.setPower(TOUCH, false);
await scan();
r.touchTurnedOff = await until(async () => /Turn on/.test(await inSettings(`document.querySelector('[data-vd-deck="${TOUCH}"]').textContent`)));
await openAdd();
r.touchOff = (await listed()).at(-1);
await click('[data-vd-type=touch]');
r.touchOffForTouch = (await listed()).at(-1);
await esc();
await closed();

// REMOVE…, with a page in another profile too.
const more = await onDisk();
more.profiles.default.layouts[gridKey].pages[more.profiles.default.layouts[gridKey].startPage].buttons = { k1: { label: 'One' }, k2: { label: 'Two' }, k3: {} };
more.profiles.second.layouts[gridKey] = { startPage: 'm', pages: { m: { name: 'M', panel: gridDeck.virtual.panel, buttons: { k1: { label: 'Three' } } } } };
await fs.writeFile(`${configFile}.new`, JSON.stringify(more, null, 2) + '\n');
await fs.rename(`${configFile}.new`, configFile);
await sleep(800);
const removeOf = (key) => `[data-vd-deck="${key}"] [data-vd=remove]`;
const asks = () => inSettings("[document.querySelector('dialog .vd-dialog-title').textContent, document.querySelector('dialog .vd-says').textContent]");
await click(removeOf(gridKey));
r.removeAsks = await asks();
await shotAt('remove');
await click('[data-vd=cancel-remove]');
await closed();
r.removeCancelled = JSON.stringify(await onDisk()) === JSON.stringify(more);
// Nothing can be saved: refused before a copy is kept.
const backups = path.join(stateDir, 'backups');
const copies = async () => (await fs.readdir(backups).catch(() => [])).filter((f) => f.startsWith('before-remove-')).length;
await fs.chmod(configDir, 0o555);
await click(removeOf(gridKey));
await click('[data-vd=confirm-remove]');
await until(async () => (await noticeText()) !== null, 2500);
r.removeUnsaveable = [await noticeText(), await exists(removeOf(gridKey)), await copies()];
await fs.chmod(configDir, 0o755);
// Gone all the same: there again, and its copy gone, so that the run goes on.
const putBack = async () => {
  for (const f of await fs.readdir(backups).catch(() => [])) if (f.startsWith('before-remove-')) await fs.rm(path.join(backups, f));
  if (await exists(removeOf(gridKey))) return;
  await inSettings('window.deckhand.whyNotSaved()');
  await writeText(JSON.stringify(more, null, 2) + '\n');
  await until(() => exists(removeOf(gridKey)));
};
await putBack();
// Changed by another program as it is removed: said, and the file's version kept.
r.removeRaced = await against(JSON.stringify({ ...more, decks: { ...more.decks, [TOUCH]: { ...more.decks[TOUCH], name: 'Renamed outside' } } }, null, 2) + '\n', async () => {
  await click(removeOf(gridKey));
  await click('[data-vd=confirm-remove]');
  await until(async () => (await noticeText()) !== null && !(await exists(removeOf(gridKey))), 2500);
  return noticeText();
});
const FILES = "[...document.querySelectorAll('.notices button')].find((b) => b.textContent === \"Keep the file's version\")";
await until(() => inPage(editor, 'editor', `${FILES} !== undefined`));
await inPage(editor, 'editor', `(${FILES}?.click(), true)`);
r.removeRacedBack = await until(() => exists(removeOf(gridKey)));
await putBack();
await writeText(JSON.stringify(more, null, 2) + '\n');
await sleep(800);
// The copy can't be written: a file where its folder should be.
await fs.rename(backups, `${backups}.away`).catch(() => undefined);
await fs.writeFile(backups, '');
await click(removeOf(gridKey));
await click('[data-vd=confirm-remove]');
await until(async () => (await noticeText()) !== null);
r.refused = [await noticeText(), JSON.stringify(await onDisk()) === JSON.stringify(more)];
await fs.rm(backups);
await fs.rename(`${backups}.away`, backups).catch(() => undefined);
await click(removeOf(gridKey));
await click('[data-vd=confirm-remove]');
r.removed = await until(async () => !(await onDisk()).decks[gridKey]);
const afterRemove = await onDisk();
r.keptNames = (await fs.readdir(backups)).filter((f) => f.startsWith('before-remove-'));
r.kept = r.keptNames.length === 1 ? JSON.parse(await fs.readFile(path.join(backups, r.keptNames[0]), 'utf8')) : null;
r.rowGone = await until(async () => !(await exists(`[data-vd-deck="${gridKey}"]`)));
r.sessionGone = await until(async () => !daemon.sessions.has(gridKey));
await sleep(1200);
r.notGivenBack = Object.values((await onDisk()).profiles).every((p) => !p.layouts[gridKey]);
await click(removeOf(r.preset.key));
r.removeOne = (await asks())[1];
await click('[data-vd=cancel-remove]');
await closed();

// A DESKTOP THAT CAN'T.
process.env.FAKE_PANEL_FAIL = 'unplaceable';
stopDriverWatch();
driver = createVirtualDriver(() => daemon.state.config);
daemon.deps.virtual = driver;
await openAdd();
r.cannot = await cards();
await esc();
await closed();

check('no touchscreen: Add is there, A touchscreen says None connected and is off, and nothing else is said', () => {
  assert.deepEqual(r.cards, ['A touchscreen: None connected (off)', 'Any screen: A panel you place (chosen)']);
  assert.equal(r.count, '1 of 2');
  assert.doesNotMatch(r.group.replace(/Add a virtual deck1 of 2.*/s, ''), /No touchscreen|Look again/);
});
check('the screens by name, the connector after two alike, the first chosen', () => assert.deepEqual(r.screens, ['Built-in screen 2560 × 1600 (chosen)', 'Twin · DP-1 1920 × 1080', 'Twin · DP-2 1920 × 1080']));
check('step 2: a name filled in, not shown on the deck, and Draw on screen first', () => {
  assert.equal(r.name, 'Deck 2');
  assert.deepEqual(r.drawFirst, ['true', 'Draw']);
  assert.equal(r.switches, false);
});
check('Grid: 6 × 2 at 72 px is 506 × 178, as drawn, and the size follows the numbers', () => {
  assert.deepEqual(r.gridSays, ['506 × 178 px', 'Place', 12]);
  assert.deepEqual(r.gridNamed, ['506 × 214 px', 'DECK 2'], 'with its name shown');
  assert.equal(r.keySize, '80');
  assert.equal(r.numbers, `${w} × ${h} px`);
});
check("the backgrounds: Black, the three built in and the person's own, shown on the preview", () => {
  assert.deepEqual(r.backgrounds, ['Black', 'Carbon fibre', 'Aluminium', 'Dark', 'weave.png']);
  assert.equal(r.previewed, true);
});
check('…all of it inside the window, with nothing to scroll', () => assert.deepEqual(r.fits, [0, true]));
check('Place: up on the chosen screen, bottom right, with every other screen to go to; the dialog waits, its Cancel on', () => {
  assert.equal(r.gridUp, true);
  assert.deepEqual(r.gridOn, ['DP-1', 'DP-2', 'eDP-1']);
  assert.deepEqual([r.gridAt.x, r.gridAt.y, r.gridAt.w, r.gridAt.h], [left - 29, top - 17, w + 58, h + 58]);
  assert.deepEqual(r.whilePlacing.slice(0, 2), [true, false]);
});
check('put on another screen: saved there, with its name, its grid, one page and its background', () => {
  assert.equal(r.gridSaved, true);
  assert.match(gridKey, /^deck-[0-9a-f]{4,}$/);
  assert.equal(Object.keys(afterGrid.decks).at(-1), gridKey, 'listed last, so on top');
  assert.equal(gridDeck.name, 'Pads');
  assert.equal(gridDeck.virtual.output, 'eDP-1');
  assert.equal(gridDeck.virtual.place.screen, 'BOE-0d79');
  assert.equal(gridDeck.virtual.place.screenName, 'Built-in screen');
  assert.deepEqual(gridDeck.virtual.place.size, { width: w - 24, height: h - 24 });
  assert.equal(gridDeck.virtual.panel.controls.length, 9);
  assert.deepEqual(gridDeck.virtual.panel.controls[8], { id: 'k9', x: 182, y: 182, w: 80, h: 80 });
  const layout = afterGrid.profiles.default.layouts[gridKey];
  const pages = Object.values(layout.pages);
  assert.deepEqual(pages, [{ name: 'Main', buttons: {}, panel: gridDeck.virtual.panel, background: { texture: 'builtin:brushed-aluminium' } }]);
  assert.deepEqual(Object.keys(afterGrid.profiles.second.layouts), []);
  const { decks, profiles, ...rest } = afterGrid;
  const { decks: d0, profiles: p0, ...was } = JSON.parse(before);
  assert.deepEqual([rest, decks[TOUCH]], [was, d0[TOUCH]]);
});
check('…the dialog closed, its row there, the editor showing it, no overlay left and nothing said', () => assert.deepEqual([r.gridClosed, r.gridRow, r.gridShown, r.gridLeft, r.gridNotice], [true, ['Turn off', 'Remove…'], true, 0, null]));
check('…and its later pages are sized for its own area, in millimetres of its screen, edge to edge', () => {
  const { width, height, widthMm, heightMm, tight } = r.areaFor;
  assert.deepEqual([width, height, tight], [w - 24, h - 24, true]);
  assert.ok(Math.abs(widthMm - (w - 24) * (215 / 1600)) < 0.1 && Math.abs(heightMm - widthMm) < 0.1, JSON.stringify(r.areaFor));
});
check('Esc on the first step closes it', () => assert.equal(r.escWhere, true));
for (const [key, what] of [['cancelWhere', 'Cancel on the first step'], ['escWhat', 'Esc on the second'], ['escOnScreen', 'Esc on the screen'], ['cancelOnScreen', 'Cancel beside the rectangle'], ['cancelWhileDrawing', "the dialog's Cancel while the screen is dimmed"], ['escKeyWhilePlacing', 'Esc in Settings while the screens are dimmed'], ['escPage', 'Esc at the starting points']])
  check(`${what}: closed, no overlay left, nothing saved, nothing said`, () => assert.deepEqual(r[key], [true, true, true, null]));
check('…and Settings is still open', () => assert.equal(r.settingsStay, true));
const FOLDER = `Nothing can be saved yet: the folder config.json is in, ${configDir}, cannot be written to. Change its permissions first.`;
check("config.json not in the editor's format: Add a virtual deck… says so instead of opening, and opens once that is allowed", () => {
  assert.deepEqual([r.formatRefused, r.openedAfter], [["Nothing can be saved yet: config.json is not in the editor's format. Allow reformatting in the editor's main window first.", false], null]);
});
check('its folder not writable by the time of Place: said there, nothing comes up and the dialog stays', () => {
  assert.deepEqual(r.folderRefused, [FOLDER, 0, true]);
  assert.deepEqual([r.placedOnce, r.refusedNothing], [[true, null], true]);
});
check('…its folder not writable by the time of Add: the same, with nothing made, and one deck made once it is', () => assert.deepEqual([r.addRefused, r.addedOnce], [[FOLDER, true, 3], 4]));
check('…config.json changed by another program as it is added: the dialog closes, Settings says it is not saved, and it is saved once, when it can be', () => {
  assert.deepEqual([r.raced, r.racedKept], [[true, "Not saved yet: config.json was changed outside the editor. Choose which version to keep in the editor's main window first."], ['Raced']]);
});
check('Draw dims the chosen screen alone', () => assert.deepEqual(r.drawOn, ['DP-1']));
check('the starting points, worked out for the rectangle, Medium chosen; the templates to choose from, not to change', () => {
  assert.deepEqual(r.starting.map((s) => s.split(':')[0]), ['small', 'medium', 'large', 'custom', 'blank']);
  assert.match(r.starting[1], /^medium: 3 × 5 keys, about 25 mm \(chosen\)$/);
  assert.deepEqual(r.templates, [1, 0]);
});
check('a preset: where it was drawn, its grid edge to edge, so a resize changes nothing', () => {
  const { deck, page } = r.preset;
  assert.deepEqual(deck.virtual.place, { screen: 'TST-0002-AAA1', corner: 'top-left', offset: { x: 200, y: 200 }, size: { width: 600, height: 300 }, screenName: 'Twin' });
  assert.deepEqual(page.panel, deck.virtual.panel);
  assert.equal(page.background, undefined, 'black');
  const { width, height } = page.panel.size;
  const far = { x: Math.max(...page.panel.controls.map((c) => c.x + c.w)), y: Math.max(...page.panel.controls.map((c) => c.y + c.h)) };
  assert.ok(width - far.x <= 1 || height - far.y <= 4, JSON.stringify(far));
  const there = remakeGrid(remakeGrid(page.panel, { width: 900, height: 450 }), page.panel.size);
  assert.deepEqual(there.controls.map((c) => [c.x, c.y, c.w]), page.panel.controls.map((c) => [c.x, c.y, c.w]));
});
check('a template: a copy for the first page, a Medium grid for the ones after it', () => {
  const { deck, page } = r.template;
  assert.deepEqual(page.panel, TEMPLATE.panel);
  assert.equal(deck.virtual.panel.preset, 'medium');
});
check('a very small one offers each grid once, and Back goes back', () => assert.deepEqual([r.tinyStarting, r.backTo], [['medium', 'custom', 'blank'], true]));
check('Blank: a Medium grid on disk, Settings closed, and Edit layout open on it, empty', () => {
  const { deck, page } = r.blank;
  assert.deepEqual([page.panel, page.buttons, deck.virtual.panel.preset], [deck.virtual.panel, {}, 'medium']);
  assert.deepEqual([r.blankShut, r.blankMode, r.blankTitle], [true, true, 'Edit layout — Blank one']);
});
check('Show name: the strip is in what was drawn, so its page has the rest; the others have no frame of their own', () => {
  const { frame, place } = r.blank.deck.virtual;
  assert.deepEqual([frame, place.size], [{ name: {} }, { width: 600, height: 264 }]);
  assert.deepEqual([r.preset.deck.virtual.frame, gridDeck.virtual.frame], [undefined, undefined]);
});
check('a touchscreen that is a deck: in use for any screen while it is on, offered while it is off; never set up twice', () => {
  assert.deepEqual(r.touchCards, ['A touchscreen: Fills the screen', 'Any screen: A panel you place (chosen)']);
  assert.equal(r.touchOn, 'Touch Panel in use (off)');
  assert.equal(r.touchForTouch, 'Touch Panel in use (off)');
  assert.equal(r.touchOff, 'Touch Panel 1920 × 720');
  assert.equal(r.touchOffForTouch, 'Touch Panel in use (off)');
});
check('Remove… names the pages and keys in every profile, and Cancel changes nothing', () => {
  assert.deepEqual(r.removeAsks, ['Remove Pads?', 'Removes its 2 pages and 3 keys. A backup is kept.']);
  assert.equal(r.removeCancelled, true);
  assert.equal(r.removeOne, 'Removes its 1 page. A backup is kept.');
});
check('…refused when nothing can be saved, its row there and no copy kept', () => assert.deepEqual(r.removeUnsaveable, [FOLDER, true, 0]));
check('…config.json changed by another program as it is removed: said, and there again once the file\'s version is kept', () => assert.deepEqual([r.removeRaced, r.removeRacedBack], ["Not saved yet: config.json was changed outside the editor. Choose which version to keep in the editor's main window first.", true]));
check('…refused, with nothing changed, when the copy can\'t be written', () => {
  assert.match(r.refused[0], /^nothing was removed: your configuration could not be kept first/);
  assert.equal(r.refused[1], true);
});
check('…the copy kept, then the deck and its pages gone from every profile, and no other', () => {
  assert.equal(r.removed, true);
  assert.deepEqual(r.kept, more);
  const expected = structuredClone(more);
  delete expected.decks[gridKey];
  for (const p of Object.values(expected.profiles)) delete p.layouts[gridKey];
  assert.deepEqual(afterRemove, expected);
});
check('…its row and its panel gone, and not given back', () => assert.deepEqual([r.rowGone, r.sessionGone, r.notGivenBack], [true, true, true]));
check("a desktop that can't place a deck: Any screen says so and is off", () => assert.deepEqual(r.cannot, ['A touchscreen: Fills the screen (chosen)', 'Any screen: Not on this desktop (off)']));

console.log(`\nrecorded: ${JSON.stringify({ ...r, kept: undefined, preset: undefined, template: undefined, blank: undefined }, null, 0)}`);
editor.child.kill();
stopWatching();
await daemon.stop();
await logind.stop();
await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
