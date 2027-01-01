// Reposition… and a placed deck's row in Settings › Decks (board 34a), in the
// real editor, with the real virtual driver on stand-in helpers: real Electron,
// a fake daemon on a scratch socket.
//
// - Each row says where its deck is: a placed deck its screen and its outside,
//   with no Tap again; a touchscreen what it is, with Tap again. Reposition… is
//   one button, beside Add a virtual deck…, and on no row; greyed out when no
//   placed deck is turned on.
// - Reposition…, two decks: one dragged to another screen and made larger, the
//   other moved on its own, Done: config.json has the screen, the place and the
//   size of both; every grid page of the resized one made again for that size
//   with its keys kept, in every profile; a custom page untouched; nothing of
//   any other deck changed; and the rows follow.
// - Esc changes nothing and says nothing: on the screens, whose overlay has the
//   keyboard on KDE, and in Settings, which keeps it on GNOME. The key is heard
//   there only while decks are being placed.
// - Nothing can be saved — config.json not in the editor's format, or its
//   folder not writable: Reposition… says which at once, with nothing brought
//   up to drag, and works once that is put right. Come true while decks are
//   being placed: Done says so, and the place is saved once it can be.
// - Its screen unplugged: the row says only that it is not connected, with no
//   Turn off; Reposition… brings it up on the main screen, and Done without
//   moving it leaves its config as it was.
// - Its screen filled by a virtual deck that is on: the row says it is in use.
// - A placed deck taken out of the config while the editor is open and the
//   daemon still has it is not given an empty layout back (found by the
//   maintainer's config, 2026-12-15).
//
// Usage: npm run check:placing   (builds first)

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inPage, onPrivateBus, startEditor as startEditorAt, stateOf, until } from './lib/drive-editor.mjs';

await onPrivateBus('DECKHAND_PLACING_PRIVATE_BUS');

const editorRoot = path.join(import.meta.dirname, '..');
const repoRoot = path.join(editorRoot, '..');
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-placing-'));
const configDir = path.join(scratch, 'config');
const stateDir = path.join(scratch, 'state');
const socks = path.join(scratch, 'socks');
const panelLog = path.join(scratch, 'panel.log');
const scaleFile = path.join(scratch, 'scale');
await fs.writeFile(scaleFile, '1.25');
await fs.mkdir(configDir);
await fs.mkdir(socks);

const { edid, fakeSysfs, ILITEK_NODES } = await import(pathToFileURL(path.join(repoRoot, 'scripts/test/fake-sysfs.mjs')).href);
const sysfs = fakeSysfs(scratch);
const monitor = (product, name) => edid({ maker: 'TST', product, name, widthMm: 527, heightMm: 296 });
await sysfs.plug('eDP-1', 'connected', edid({ maker: 'BOE', product: '0d79', name: 'NE160', widthMm: 345, heightMm: 215 }), ['2560x1600']);
await sysfs.plug('DP-1', 'connected', monitor('0002', 'Side'), ['1920x1080']);
for (const node of ILITEK_NODES) await sysfs.inputNode(node);
const DESKS = { 'eDP-1': { screen: [0, 0, 2048, 1280], room: [2048, 1236], scale: 1.25 }, 'DP-1': { screen: [2048, 0, 1920, 1080], room: [1920, 1080], scale: 1 } };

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
  // logind is a fake on this run's private bus, so touch can be "ready".
  DBUS_SYSTEM_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
});
const { startFakeLogind } = await import(pathToFileURL(path.join(repoRoot, 'scripts/test/fake-logind.mjs')).href);
const logind = await startFakeLogind(process.env.DBUS_SESSION_BUS_ADDRESS);
const { startDaemon, reloadLikeTheDaemon, sleep } = await import(pathToFileURL(path.join(repoRoot, 'scripts/test/control-harness.mjs')).href);
const { createVirtualDriver } = await import(pathToFileURL(path.join(repoRoot, 'dist/drivers/virtual.js')).href);
const virtualPower = await import(pathToFileURL(path.join(repoRoot, 'dist/services/virtual-power.js')).href);
const { makePanel } = await import(pathToFileURL(path.join(repoRoot, 'dist/panel-presets.js')).href);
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

const KEY = 'deck-bar';
const PADS = 'deck-pads';
const TOUCH = 'TST-0001';
const grid = (columns, rows) => ({ size: { width: columns * 82 - 10, height: rows * 82 - 10 }, preset: 'custom', controls: Array.from({ length: columns * rows }, (_, i) => ({ id: `k${i + 1}`, x: (i % columns) * 82, y: Math.floor(i / columns) * 82, w: 72, h: 72 })) });
const BAR = grid(6, 2);
const FREE = { size: BAR.size, preset: 'free', controls: [{ id: 'c1', x: 10, y: 10, w: 100, h: 60, shape: 'round' }] };
const touchPanel = makePanel({ width: 1920, height: 720, widthMm: 243, heightMm: 91 }, 'medium');
const layout = { startPage: 'one', pages: { one: { name: 'One', panel: BAR, background: { texture: 'builtin:carbon-fibre' }, buttons: { k1: { label: 'First' }, k12: { label: 'Last' } } }, two: { name: 'Two', panel: FREE, buttons: { c1: { label: 'Round' } } }, three: { name: 'Three', panel: grid(3, 1), buttons: {} } } };
const CONFIG = {
  version: 2,
  decks: {
    [TOUCH]: { name: 'Touch 10.3″', virtual: { output: 'DP-9', touch: { vendor: '222a', product: '0001', path: 'elsewhere' }, panel: touchPanel } },
    [KEY]: { name: 'Media bar', virtual: { output: 'eDP-1', panel: BAR, place: { screen: 'BOE-0d79', screenName: 'Built-in screen', corner: 'bottom-right', offset: { x: 24, y: 24 }, size: BAR.size } } },
    [PADS]: { name: 'Pads', virtual: { output: 'eDP-1', panel: grid(2, 2), place: { screen: 'BOE-0d79', screenName: 'Built-in screen', corner: 'top-left', offset: { x: 60, y: 60 }, size: grid(2, 2).size } } },
  },
  profiles: { default: { name: 'Default', layouts: { [KEY]: layout, [PADS]: { startPage: 'one', pages: { one: { name: 'One', panel: grid(2, 2), buttons: { k1: { label: 'Pad' } } } } } } }, second: { name: 'Second', layouts: { [KEY]: structuredClone(layout) } } },
  startProfile: 'default',
};
const configFile = path.join(configDir, 'config.json');
await fs.writeFile(configFile, JSON.stringify(CONFIG, null, 2) + '\n');
const onDisk = async () => JSON.parse(await fs.readFile(configFile, 'utf8'));

const daemon = await startDaemon(scratch, CONFIG, {});
const driver = createVirtualDriver(() => daemon.state.config);
daemon.deps.virtual = driver;
/** The daemon's scan, for the virtual decks: one no longer listed is closed; one listed and not open is opened. */
let scanning = Promise.resolve();
const scan = () =>
  (scanning = scanning.then(async () => {
    const found = await driver.list();
    for (const key of [TOUCH, KEY, PADS]) {
      const session = daemon.sessions.get(key);
      if (!session || found.some((f) => f.id === key)) continue;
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
// As src/index.ts: every reload is followed by a scan, which gives a running deck its pairing afresh.
const stopWatching = await reloadLikeTheDaemon(daemon, { onReload: () => void scan() });
await scan();

const env = {
  ...process.env,
  DECKHAND_EDITOR_CHECK: 'tray',
  DECKHAND_STATE_DIR: stateDir,
  DECKHAND_SOCKET: daemon.socket,
  DECKHAND_BUILTIN_ICONS: path.join(repoRoot, 'assets', 'icons'),
};
delete env.ELECTRON_RUN_AS_NODE;

// Every frame the fake helper logged, but not the idle probe Settings starts (`--idle-probe`, no output): only panels.
const frames = async () =>
  (await fs.readFile(panelLog, 'utf8').catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((f) => f.type !== 'start' || !f.output.startsWith('/'));
const clickIn = (selector) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('no ' + ${JSON.stringify(selector)}); el.click(); return true; })()`;
const exists = (selector) => inPage(editor, 'settings', `document.querySelector(${JSON.stringify(selector)}) !== null`);
const rowDetail = () => inPage(editor, 'settings', `document.querySelector('[data-vd-deck="${KEY}"] .sp-row-detail')?.textContent ?? null`);
const noticeText = () => inPage(editor, 'settings', "document.querySelector('[data-vd-notice]')?.textContent ?? null");
const row = (key) => inPage(editor, 'settings', `(() => { const d = document.querySelector('[data-vd-deck="${key}"]'); return d ? [d.querySelector('.sp-row-title').textContent.trim(), d.querySelector('.sp-row-detail').textContent, ...[...d.querySelectorAll('.vd-actions button')].map((b) => b.textContent.trim() + (b.disabled ? ' (off)' : ''))] : null; })()`);
/** What a screen's overlay hears, as the real helper says it: units of that screen, at its scaling. */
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
const entries = async (from, output) => (await frames()).slice(from).filter((f) => f.type === 'A' && f.of === output).at(-1)?.entries ?? [];
const REPOSITION = '[data-settings-group=virtual-decks] .sp-group-head [data-vd=reposition]';
const ready = () => until(async () => inPage(editor, 'settings', `!document.querySelector('${REPOSITION}').disabled`));
/** Reposition…, and both decks up to be placed: 8 and 11 are the pictures of the first and the second listed. */
const begin = async () => {
  await ready();
  const from = (await frames()).length;
  await inPage(editor, 'settings', clickIn(REPOSITION));
  const up = await until(async () => {
    const ids = [...(await entries(from, 'eDP-1')), ...(await entries(from, 'DP-1'))].map((e) => e.id);
    return ids.includes(8) && ids.includes(11);
  }, 8000);
  await sleep(250);
  return { from, up };
};
/** Done, on the bar along the top of the laptop's own screen: 8 from its right, the picture 26 wider. */
const done = async (from) => {
  const bar = (await entries(from, 'eDP-1')).find((e) => e.id === 7);
  const [x, y] = [(bar.x + bar.w) / 1.25 - 60, bar.y / 1.25 + 47];
  await tell('eDP-1', at('eDP-1', 'down', x, y), at('eDP-1', 'up'));
};

const r = {};
const editor = startEditorAt(electronPath, editorRoot, env);
await until(() => editor.reports.some((x) => x.event === 'ready'), 30_000);
await until(async () => (await inPage(editor, 'editor', "document.querySelector('.toolbar .pill-connected') !== null")) === true);
await inPage(editor, 'editor', "document.querySelector('.toolbar-settings').click(), true");
await until(async () => (await stateOf(editor)).settingsOpen);
await until(async () => (await inPage(editor, 'settings', "document.querySelector('.settings-footer') !== null")) === true);
await inPage(editor, 'settings', clickIn('[data-settings-nav=decks]'));
await until(() => exists(`[data-vd-deck="${KEY}"]`));

// A TEXTURE on a deck whose screen is at 125%: its tile at the screen's pixels, so drawn smaller than the deck's units.
r.texture = await until(async () => {
  const drawn = await inPage(editor, 'editor', `(() => { const g = document.querySelector('[data-deck-panel="${KEY}"] [data-placed-deck]'); const l = g?.querySelector('.page-ground-layer'); return l && getComputedStyle(l).backgroundRepeat === 'repeat' ? { tile: parseFloat(getComputedStyle(l).backgroundSize), deck: g.offsetWidth } : null; })()`);
  r.textureDrawn = drawn;
  return drawn !== null && Math.abs(drawn.tile - (96 / 1.25) * (drawn.deck / (BAR.size.width + 24))) < 0.3;
});

// THE ROWS, and the buttons over them.
await until(async () => (await rowDetail()) === 'Built-in screen · 506 × 178');
await until(() => exists('[data-vd=add]'));
r.bar = await row(KEY);
r.touch = await row(TOUCH);
r.head = await inPage(editor, 'settings', "[...document.querySelectorAll('[data-settings-group=virtual-decks] .sp-group-head button')].map((b) => b.textContent.trim() + (b.disabled ? ' (off)' : ''))");
virtualPower.setPower(KEY, false);
virtualPower.setPower(PADS, false);
await scan();
r.noneOn = await until(async () => inPage(editor, 'settings', `document.querySelector('${REPOSITION}').disabled`));
r.offRow = await row(KEY);
virtualPower.setPower(KEY, true);
virtualPower.setPower(PADS, true);
await scan();
await until(async () => daemon.sessions.has(KEY) && daemon.sessions.has(PADS));
await sleep(300);

// DRAGGED to the other screen, its bottom right handle pulled out; the other deck moved on its own; Done.
let run = await begin();
r.began = run.up;
const left = 2048 - 24 - 506;
const top = 1236 - 24 - 178;
await tell('eDP-1', at('eDP-1', 'down', left + 100, top + 50), at('eDP-1', 'move', 2048 + 400, 350), at('eDP-1', 'up'));
await sleep(300);
await tell('DP-1', at('DP-1', 'down', 300 + 506, 300 + 178), at('DP-1', 'move', 300 + 506 + 260, 300 + 178 + 40), at('DP-1', 'up'));
await tell('eDP-1', at('eDP-1', 'down', 60 + 89, 60 + 89), at('eDP-1', 'move', 60 + 89 + 200, 60 + 89 + 140), at('eDP-1', 'up'));
await sleep(400);
await done(run.from);
r.saved = await until(async () => (await onDisk()).decks[KEY].virtual.output === 'DP-1', 8000);
r.after = await onDisk();
r.rowAfter = (await until(async () => /^Side/.test((await rowDetail()) ?? ''))) ? await rowDetail() : await rowDetail();
r.notice = await noticeText();
await until(async () => daemon.sessions.get(KEY)?.outputName() === 'DP-1');
r.shownOn = daemon.sessions.get(KEY)?.outputName();

// ESC.
run = await begin();
await tell('eDP-1', { ev: 'esc' });
await ready();
await sleep(600);
r.afterEsc = JSON.stringify(await onDisk()) === JSON.stringify(r.after);
r.escNotice = await noticeText();

// ESC as on GNOME, where nothing on the screens has the keyboard: pressed in Settings, the button clicked greyed out meanwhile.
await inPage(editor, 'settings', "(window.__keys = [], window.addEventListener('keydown', (e) => window.__keys.push(e.key)), true)");
editor.send('settings-key Escape');
await sleep(300);
r.escAtRest = await inPage(editor, 'settings', 'window.__keys.splice(0)');
run = await begin();
await tell('eDP-1', at('eDP-1', 'down', 60 + 89, 60 + 89), at('eDP-1', 'move', 60 + 189, 60 + 189), at('eDP-1', 'up'));
r.escKeyBefore = await inPage(editor, 'settings', `document.querySelector('${REPOSITION}').disabled`);
// Any other key is nobody's: Settings is behind the dimming, and a Tab and an Enter would press what cannot be seen.
for (const key of ['Tab', 'Enter', 'a']) editor.send(`settings-key ${key}`);
await sleep(300);
r.otherKeys = [await inPage(editor, 'settings', 'window.__keys.splice(0)'), await inPage(editor, 'settings', `document.querySelector('${REPOSITION}').disabled`)];
editor.send('settings-key Escape');
r.escKey = await until(async () => inPage(editor, 'settings', `!document.querySelector('${REPOSITION}').disabled`), 3000);
await sleep(600);
r.escKeySaved = JSON.stringify(await onDisk()) === JSON.stringify(r.after);
r.escKeyNotice = await noticeText();
r.escKeyHeard = await inPage(editor, 'settings', 'window.__keys.splice(0)');
r.escKeyOverlays = (await frames()).slice(run.from).filter((f) => f.type === 'Q' && f.of).length;
// Whatever became of it: the run goes on from a screen with nothing on it.
if (!r.escKey) await tell('eDP-1', { ev: 'esc' });
await ready();
await sleep(300);

// NOTHING CAN BE SAVED: said at once, with nothing brought up to be dragged.
const writeText = async (text) => {
  await fs.writeFile(`${configFile}.new`, text);
  await fs.rename(`${configFile}.new`, configFile);
};
const write = (config) => writeText(JSON.stringify(config, null, 2) + '\n');
const ALLOW = "[...document.querySelectorAll('.notices button')].find((b) => b.textContent === 'Allow reformatting')";
const asksToReformat = () => until(() => inPage(editor, 'editor', `${ALLOW} !== undefined`), 3000);
const allow = () => inPage(editor, 'editor', `(${ALLOW}?.click(), true)`);
/** What Reposition… says, and how many overlays it brought up. Any there are given up, so that the run goes on. */
const refusal = async () => {
  await ready();
  const from = (await frames()).length;
  await inPage(editor, 'settings', clickIn(REPOSITION));
  await until(async () => (await noticeText()) !== null, 2500);
  const up = (await frames()).slice(from).filter((f) => f.type === 'start' && f.overlay).length;
  const said = await noticeText();
  if (up > 0) await tell('eDP-1', { ev: 'esc' });
  await ready();
  return [said, up];
};
/** Up, and the small deck carried to the right by 50: then Done, with whatever `meanwhile` did in between. Answers with what is said. */
const moveThen = async (meanwhile) => {
  run = await begin();
  await tell('eDP-1', at('eDP-1', 'down', 260 + 89, 200 + 89), at('eDP-1', 'move', 260 + 139, 200 + 89), at('eDP-1', 'up'));
  await sleep(300);
  await meanwhile();
  await done(run.from);
  await until(async () => (await noticeText()) !== null, 2500);
  return noticeText();
};
const padsAt = async () => (await onDisk()).decks[PADS].virtual.place.offset.x;
await writeText(JSON.stringify(r.after, null, 2));
await asksToReformat();
r.format = await refusal();
await allow();
run = await begin();
r.formatAllowed = run.up;
/** Where the small deck's picture is, across, in its screen's units. */
const padsDrawn = async () => (await entries(run.from, 'eDP-1')).find((e) => e.id === 11)?.x / 1.25;
const drawnBefore = await padsDrawn();
await tell('eDP-1', { ev: 'esc' });
await ready();
await fs.chmod(configDir, 0o555);
r.folder = await refusal();
await fs.chmod(configDir, 0o755);
// Moved in the editor alone, which could not save it: Reposition… saves it, and brings the deck up there, not where the daemon had it.
await fs.chmod(configDir, 0o555);
const pads = r.after.decks[PADS].virtual;
await inPage(editor, 'editor', `window.deckhand.apply(${JSON.stringify({ kind: 'placeVirtualDecks', decks: [{ deck: PADS, output: pads.output, place: { ...pads.place, offset: { x: 360, y: 200 } } }] })}).then((x) => x.ok)`);
await sleep(600);
await fs.chmod(configDir, 0o755);
run = await begin();
r.savedFirst = [await padsAt(), Math.round((await padsDrawn()) - drawnBefore)];
await tell('eDP-1', { ev: 'esc' });
await ready();
await write(r.after);
await until(() => daemon.state.config.decks[PADS].virtual.place.offset.x === 260);
await sleep(300);
r.folderMeanwhile = await moveThen(() => fs.chmod(configDir, 0o555));
r.folderMeanwhileAt = await padsAt();
await fs.chmod(configDir, 0o755);
// Asked again once it can be written: what was not saved is, first, and nothing is refused.
run = await begin();
r.folderMended = [run.up, await padsAt(), await noticeText()];
await tell('eDP-1', { ev: 'esc' });
await ready();
await write(r.after);
await sleep(600);
r.formatMeanwhile = await moveThen(async () => (await writeText(JSON.stringify(r.after, null, 2)), asksToReformat()));
r.formatMeanwhileAt = await padsAt();
await allow();
r.formatMended = await until(async () => (await padsAt()) === 310, 3000);
await write(r.after);
await sleep(600);

// UNPLUGGED.
await sysfs.plug('DP-1', 'disconnected');
await scan();
await until(async () => /not connected/.test((await rowDetail()) ?? ''));
r.missing = await row(KEY);
run = await begin();
r.missingUp = (await entries(run.from, 'eDP-1')).some((e) => e.id === 8) && (await entries(run.from, 'eDP-1')).some((e) => e.id === 11);
await done(run.from);
await ready();
await sleep(600);
r.leftAlone = JSON.stringify(await onDisk()) === JSON.stringify(r.after);
r.missingAfter = await until(async () => (await rowDetail()) === 'not connected');
await sysfs.plug('DP-1', 'connected', monitor('0002', 'Side'), ['1920x1080']);
await scan();
await until(async () => (await rowDetail()) !== null && !/not connected/.test(await rowDetail()));

// On a touchscreen that is a deck of its own, on and then off.
await sysfs.plug('DP-2', 'connected', monitor('0001', 'Touch'), ['1920x720']);
const onTouch = structuredClone(r.after);
onTouch.decks[PADS].virtual = { ...onTouch.decks[PADS].virtual, output: 'DP-2', place: { ...onTouch.decks[PADS].virtual.place, screen: TOUCH, screenName: 'Touch' } };
await write(onTouch);
const padsDetail = async () => (await row(PADS))?.[1];
await until(async () => !daemon.sessions.has(PADS));
daemon.events.state();
await until(async () => /in use/.test((await padsDetail()) ?? ''));
r.inUse = await row(PADS);
virtualPower.setPower(TOUCH, false);
await scan();
r.freed = (await until(async () => (await padsDetail()) === 'Touch · 178 × 178')) || (await padsDetail());

// TAKEN OUT of the config by another program, the daemon a moment behind.
const without = await onDisk();
for (const key of [KEY, PADS]) {
  delete without.decks[key];
  for (const p of Object.values(without.profiles)) delete p.layouts[key];
}
await write(without);
await until(async () => (await row(KEY)) === null);
await sleep(1500);
r.leftBehind = Object.values((await onDisk()).profiles).map((p) => Object.keys(p.layouts));

check('its texture in the editor: the tile as large against the deck as its screen at 125% shows it', () => assert.equal(r.texture, true, JSON.stringify(r.textureDrawn)));
check('a placed deck\'s row: its screen and its size, Turn off and Remove…', () => assert.deepEqual(r.bar, ['Media bar', 'Built-in screen · 506 × 178', 'Turn off', 'Remove…']));
check('a touchscreen\'s whose screen is missing says only that, with Tap again, Turn off and Remove…', () => assert.deepEqual(r.touch, ['Touch 10.3″', 'not connected', 'Tap again (off)', 'Turn off (off)', 'Remove…']));
check('Reposition… is one button, beside Add a virtual deck…', () => assert.deepEqual(r.head, ['Reposition…', 'Add a virtual deck…']));
check('…greyed out with no placed deck turned on', () => assert.deepEqual([r.noneOn, r.offRow], [true, ['Media bar', 'Built-in screen · 506 × 178', 'Turn on', 'Remove…']]));
check('Reposition… brings both up to be placed', () => assert.equal(r.began, true));
const { place } = r.after.decks[KEY].virtual;
check('Done: the screen and the place are saved, its size larger', () => {
  assert.equal(r.saved, true);
  assert.equal(place.screen, 'TST-0002');
  assert.equal(place.screenName, 'Side');
  assert.equal(place.corner, 'top-left');
  assert.deepEqual(place.offset, { x: 300, y: 300 });
  assert.ok(place.size.width > 600, JSON.stringify(place.size));
  assert.equal(r.notice, null, 'and nothing said about it');
});
check('…and the other deck, moved in the same go, is saved with it', () => {
  const was = CONFIG.decks[PADS].virtual;
  assert.deepEqual(r.after.decks[PADS].virtual, { ...was, place: { ...was.place, offset: { x: 260, y: 200 } } });
  assert.deepEqual(r.after.profiles.default.layouts[PADS], CONFIG.profiles.default.layouts[PADS]);
});
check('…every grid page made again for it in every profile, its keys kept; a custom page left alone', () => {
  for (const profile of ['default', 'second']) {
    const pages = r.after.profiles[profile].layouts[KEY].pages;
    assert.deepEqual(pages.one.panel.size, place.size);
    assert.equal(pages.one.panel.controls.length, 12);
    assert.ok(pages.one.panel.controls.every((c) => c.w === c.h && c.w > 72 && c.x + c.w <= place.size.width && c.y + c.h <= place.size.height));
    assert.deepEqual(pages.one.buttons, layout.pages.one.buttons);
    assert.deepEqual(pages.three.panel.size, place.size);
    assert.equal(pages.three.panel.controls.length, 3);
    assert.deepEqual(pages.two, layout.pages.two);
  }
  assert.deepEqual(r.after.decks[KEY].virtual.panel.size, place.size, 'the default for new pages too');
});
check('…no other deck touched, the deck on that screen, its row saying so', () => {
  assert.deepEqual(r.after.decks[TOUCH], CONFIG.decks[TOUCH]);
  assert.equal(r.shownOn, 'DP-1');
  assert.equal(r.rowAfter, `Side · ${place.size.width + 24} × ${place.size.height + 24}`);
});
check('Esc: nothing saved, nothing said', () => assert.deepEqual([r.afterEsc, r.escNotice], [true, null]));
check('Esc in Settings, which keeps the keyboard on GNOME: given up, nothing saved, nothing said, and it goes no further', () => {
  assert.equal(r.escKeyBefore, true);
  assert.deepEqual([r.escKey, r.escKeySaved, r.escKeyNotice, r.escKeyHeard, r.escKeyOverlays], [true, true, null, [], 2]);
});
check('…and any other key there meanwhile does nothing, in what the dimming hides', () => assert.deepEqual(r.otherKeys, [[], true]));
check('…and with nothing being placed it is the page\'s, as any key', () => assert.deepEqual(r.escAtRest, ['Escape']));
const FORMAT = "config.json is not in the editor's format. Allow reformatting in the editor's main window first.";
const FOLDER = `the folder config.json is in, ${configDir}, cannot be written to. Change its permissions first.`;
check("config.json not in the editor's format: Reposition… says so at once and brings nothing up, and works once that is allowed", () => assert.deepEqual([r.format, r.formatAllowed], [[`Nothing can be saved yet: ${FORMAT}`, 0], true]));
check('its folder not writable: the same, naming the folder', () => assert.deepEqual(r.folder, [`Nothing can be saved yet: ${FOLDER}`, 0]));
check('…a place the editor had kept until now is saved first, and the deck comes up there', () => assert.deepEqual(r.savedFirst, [360, 100]));
check('…not writable by the time of Done: said, and saved the next time anything is', () => assert.deepEqual([r.folderMeanwhile, r.folderMeanwhileAt, r.folderMended], [`Not saved yet: ${FOLDER}`, 260, [true, 310, null]]));
check('…in another format by then: said, and saved as soon as that is allowed', () => assert.deepEqual([r.formatMeanwhile, r.formatMeanwhileAt, r.formatMended], [`Not saved yet: ${FORMAT}`, 260, true]));
check('its screen unplugged: only "not connected", with no Turn off; Reposition… brings it up on the built-in screen', () => {
  assert.deepEqual(r.missing, ['Media bar', 'not connected', 'Remove…']);
  assert.equal(r.missingUp, true);
});
check('…and Done without moving it leaves it assigned to its own', () => assert.deepEqual([r.leftAlone, r.missingAfter], [true, true]));
check('on a touchscreen that is a deck of its own: only "in use" while that is on, and shown while it is off', () => {
  assert.deepEqual(r.inUse, ['Pads', 'in use', 'Remove…']);
  assert.equal(r.freed, true);
});
check('taken out of the config by another program: not given an empty layout back', () => assert.deepEqual(r.leftBehind, [[], []]));

console.log(`\nrecorded: ${JSON.stringify({ ...r, after: undefined }, null, 0)}`);
editor.child.kill();
stopWatching();
stopDriverWatch();
await daemon.stop();
await logind.stop();
await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
