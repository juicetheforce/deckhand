// Reposition… and a placed deck's row in Settings › Decks (board 34a), in the
// real editor, with the real virtual driver on stand-in helpers: real Electron,
// a fake daemon on a scratch socket.
//
// - Each row says where its deck is: a placed deck its screen and its outside,
//   with Reposition… and no Tap again; a touchscreen what it is, with Tap again.
// - Reposition…, the deck dragged to another screen and made larger, Done:
//   config.json has the screen, the place and the size; every grid page of the
//   deck made again for that size with its keys kept, in every profile; a custom
//   page untouched; nothing of any other deck changed; and the row follows.
// - Esc changes nothing and says nothing.
// - Its screen unplugged: the row says not connected, with no Turn off, and
//   Reposition… brings it up on the main screen.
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
await fs.mkdir(configDir);
await fs.mkdir(socks);

const { edid, fakeSysfs } = await import(pathToFileURL(path.join(repoRoot, 'scripts/test/fake-sysfs.mjs')).href);
const sysfs = fakeSysfs(scratch);
const monitor = (product, name) => edid({ maker: 'TST', product, name, widthMm: 527, heightMm: 296 });
await sysfs.plug('eDP-1', 'connected', edid({ maker: 'BOE', product: '0d79', name: 'NE160', widthMm: 345, heightMm: 215 }), ['2560x1600']);
await sysfs.plug('DP-1', 'connected', monitor('0002', 'Side'), ['1920x1080']);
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
  // logind is a fake on this run's private bus, so touch can be "ready".
  DBUS_SYSTEM_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
});
const { startFakeLogind } = await import(pathToFileURL(path.join(repoRoot, 'scripts/test/fake-logind.mjs')).href);
const logind = await startFakeLogind(process.env.DBUS_SESSION_BUS_ADDRESS);
const { startDaemon, reloadLikeTheDaemon, sleep } = await import(pathToFileURL(path.join(repoRoot, 'scripts/test/control-harness.mjs')).href);
const { createVirtualDriver } = await import(pathToFileURL(path.join(repoRoot, 'dist/drivers/virtual.js')).href);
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
const TOUCH = 'TST-0001';
const grid = (columns, rows) => ({ size: { width: columns * 82 - 10, height: rows * 82 - 10 }, preset: 'custom', controls: Array.from({ length: columns * rows }, (_, i) => ({ id: `k${i + 1}`, x: (i % columns) * 82, y: Math.floor(i / columns) * 82, w: 72, h: 72 })) });
const BAR = grid(6, 2);
const FREE = { size: BAR.size, preset: 'free', controls: [{ id: 'c1', x: 10, y: 10, w: 100, h: 60, shape: 'round' }] };
const touchPanel = makePanel({ width: 1920, height: 720, widthMm: 243, heightMm: 91 }, 'medium');
const layout = { startPage: 'one', pages: { one: { name: 'One', panel: BAR, buttons: { k1: { label: 'First' }, k12: { label: 'Last' } } }, two: { name: 'Two', panel: FREE, buttons: { c1: { label: 'Round' } } }, three: { name: 'Three', panel: grid(3, 1), buttons: {} } } };
const CONFIG = {
  version: 2,
  decks: {
    [TOUCH]: { name: 'Touch 10.3″', virtual: { output: 'DP-9', touch: { vendor: '222a', product: '0001', path: 'elsewhere' }, panel: touchPanel } },
    [KEY]: { name: 'Media bar', virtual: { output: 'eDP-1', panel: BAR, place: { screen: 'BOE-0d79', screenName: 'Built-in screen', corner: 'bottom-right', offset: { x: 24, y: 24 }, size: BAR.size } } },
  },
  profiles: { default: { name: 'Default', layouts: { [KEY]: layout } }, second: { name: 'Second', layouts: { [KEY]: structuredClone(layout) } } },
  startProfile: 'default',
};
const configFile = path.join(configDir, 'config.json');
await fs.writeFile(configFile, JSON.stringify(CONFIG, null, 2) + '\n');
const onDisk = async () => JSON.parse(await fs.readFile(configFile, 'utf8'));

const daemon = await startDaemon(scratch, CONFIG, {});
const driver = createVirtualDriver(() => daemon.state.config);
daemon.deps.virtual = driver;
/** The daemon's scan, for the one virtual deck: a deck no longer listed is closed; one listed and not open is opened. */
let scanning = Promise.resolve();
const scan = () =>
  (scanning = scanning.then(async () => {
    const entry = (await driver.list()).find((f) => f.id === KEY);
    const session = daemon.sessions.get(KEY);
    if (!entry && session) {
      daemon.sessions.delete(KEY);
      await session.close();
      daemon.events.state();
    } else if (entry && !session) {
      const device = await entry.open();
      if (device) await daemon.attachDevice(KEY, device);
    } else daemon.events.state();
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
const begin = async () => {
  const from = (await frames()).length;
  await inPage(editor, 'settings', clickIn(`[data-vd-deck="${KEY}"] [data-vd=reposition]`));
  const up = await until(async () => [...(await entries(from, 'eDP-1')), ...(await entries(from, 'DP-1'))].some((e) => e.id === 9), 8000);
  await sleep(250);
  return { from, up };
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

// THE ROWS.
await until(async () => (await rowDetail()) === 'Built-in screen · 506 × 178');
r.bar = await row(KEY);
r.touch = await row(TOUCH);

// DRAGGED to the other screen, its bottom right handle pulled out, Done.
let run = await begin();
r.began = run.up;
const left = 2048 - 24 - 506;
const top = 1236 - 24 - 178;
await tell('eDP-1', at('eDP-1', 'down', left + 100, top + 50), at('eDP-1', 'move', 2048 + 400, 350), at('eDP-1', 'up'));
await sleep(300);
await tell('DP-1', at('DP-1', 'down', 300 + 506, 300 + 178), at('DP-1', 'move', 300 + 506 + 260, 300 + 178 + 40), at('DP-1', 'up'));
await sleep(400);
const card = (await entries(run.from, 'DP-1')).find((e) => e.id === 9);
await tell('DP-1', at('DP-1', 'down', card.x + card.w - 54, card.y + 46), at('DP-1', 'up'));
r.saved = await until(async () => (await onDisk()).decks[KEY].virtual.output === 'DP-1', 8000);
r.after = await onDisk();
r.rowAfter = (await until(async () => /^Side/.test((await rowDetail()) ?? ''))) ? await rowDetail() : await rowDetail();
r.notice = await noticeText();
await until(async () => daemon.sessions.get(KEY)?.outputName() === 'DP-1');
r.shownOn = daemon.sessions.get(KEY)?.outputName();

// ESC.
await until(async () => inPage(editor, 'settings', `!document.querySelector('[data-vd-deck="${KEY}"] [data-vd=reposition]').disabled`));
run = await begin();
await tell('eDP-1', { ev: 'esc' });
await until(async () => inPage(editor, 'settings', `!document.querySelector('[data-vd-deck="${KEY}"] [data-vd=reposition]').disabled`));
await sleep(600);
r.afterEsc = JSON.stringify(await onDisk()) === JSON.stringify(r.after);
r.escNotice = await noticeText();

// UNPLUGGED.
await sysfs.plug('DP-1', 'disconnected');
await scan();
await until(async () => /not connected/.test((await rowDetail()) ?? ''));
r.missing = await row(KEY);
run = await begin();
r.missingUp = (await entries(run.from, 'eDP-1')).some((e) => e.id === 8);
await tell('eDP-1', { ev: 'esc' });
await sleep(400);
await sysfs.plug('DP-1', 'connected', monitor('0002', 'Side'), ['1920x1080']);
await scan();
await until(async () => (await rowDetail()) !== null && !/not connected/.test(await rowDetail()));

// TAKEN OUT of the config by another program, the daemon a moment behind.
const without = await onDisk();
delete without.decks[KEY];
for (const p of Object.values(without.profiles)) delete p.layouts[KEY];
await fs.writeFile(`${configFile}.new`, JSON.stringify(without, null, 2) + '\n');
await fs.rename(`${configFile}.new`, configFile);
await until(async () => (await row(KEY)) === null);
await sleep(1500);
r.leftBehind = Object.values((await onDisk()).profiles).map((p) => Object.keys(p.layouts));

check('a placed deck\'s row: its screen and its size, Reposition… and Turn off', () => assert.deepEqual(r.bar, ['Media bar', 'Built-in screen · 506 × 178', 'Reposition…', 'Turn off']));
check('a touchscreen\'s: what it is, Tap again, Turn off and Remove…', () => assert.deepEqual(r.touch, ['Touch 10.3″', 'Touchscreen · not connected', 'Tap again (off)', 'Turn off (off)', 'Remove…']));
check('Reposition… brings the overlays up', () => assert.equal(r.began, true));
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
check('its screen unplugged: said, with no Turn off; Reposition… brings it up on the built-in screen', () => {
  assert.deepEqual(r.missing, ['Media bar', 'Side · not connected', 'Reposition…']);
  assert.equal(r.missingUp, true);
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
