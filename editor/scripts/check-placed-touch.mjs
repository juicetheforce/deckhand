// The touch of a deck placed on a touchscreen that GNOME has no mapping for (Settings › Decks), in the real editor, with the
// real virtual driver on stand-in helpers, a stand-in mutter and dconf, and the real root helper in its test mode behind a
// stand-in pkexec: real Electron, a fake daemon on a scratch socket.
//
// - Add a virtual deck…: once the deck is made, the tap is offered, in one line, on the screens a touch may miss. Skip and Esc
//   leave the deck as it is, and nothing is asked, read or written.
// - A placed deck's row offers it as well, for as long as it may be needed, and not on a laptop's own screen.
// - The password refused, or no tap: said, and it can be tried again. Cancelled: nothing said.
// - Tapped: the mapping is that touchscreen's, to that screen; the temporary access is dropped and no rule is ever written; it is
//   not offered again, there or in Add. It stays until no placed deck is left on that screen, and is then as it was before.
// - A deck started empty (Blank): the tap first, and then Settings closes on Edit layout.
// - With no mutter, as on KDE: nothing offered, and dconf never run.
//
// DECKHAND_TOUCH_SHOTS=<folder>: a picture of the dialog's step, or of the row, as DECKHAND_TOUCH_SHOT names: offer, tap or row.
//
// Usage: npm run check:placed-touch   (builds first)

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { capture, inPage, onPrivateBus, startEditor as startEditorAt, stateOf, until } from './lib/drive-editor.mjs';

await onPrivateBus('DECKHAND_PLACED_TOUCH_PRIVATE_BUS');

const editorRoot = path.join(import.meta.dirname, '..');
const repoRoot = path.join(editorRoot, '..');
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-ptouch-'));
const [configDir, stateDir, socks] = ['config', 'state', 'socks'].map((d) => path.join(scratch, d));
const [panelLog, dconfFile, dconfLog] = ['panel.log', 'dconf.json', 'dconf.log'].map((f) => path.join(scratch, f));
await fs.mkdir(configDir);
await fs.mkdir(socks);

const from = (file) => import(pathToFileURL(path.join(repoRoot, file)).href);
const { edid, fakeSysfs, ILITEK_NODES } = await from('scripts/test/fake-sysfs.mjs');
const sysfs = fakeSysfs(scratch);
await sysfs.plug('eDP-1', 'connected', edid({ maker: 'BOE', product: '0d79', name: 'NE160', widthMm: 345, heightMm: 215 }), ['2560x1600']);
await sysfs.plug('HDMI-A-1', 'connected', edid({ maker: 'GRA', product: '544b', name: 'Panel', widthMm: 243, heightMm: 91 }), ['1920x720']);
for (const node of ILITEK_NODES) await sysfs.inputNode(node);
// As GNOME's helper says a screen: where its room starts, and the pointer a moment after.
const DESKS = {
  'eDP-1': { screen: [0, 0, 2048, 1280], room: [1981, 1248], start: [67, 32], scale: 1.25, surface: 'x11-window' },
  'HDMI-A-1': { screen: [0, 1280, 1280, 480], room: [1280, 480], scale: 1.5, surface: 'x11-window' },
};
const SCREEN = 'GRA-544b';
const MAPPING = '/org/gnome/desktop/peripherals/touchscreens/222a:0001/output';
const TO_PANEL = "['GRA', 'Panel', '0x00000000']";
Object.assign(process.env, {
  DECKHAND_CONFIG_DIR: configDir,
  DECKHAND_STATE_DIR: path.join(scratch, 'daemon-state'),
  DECKHAND_INPUT_BIN: path.join(repoRoot, 'scripts/test/fake-input-helper.mjs'),
  DECKHAND_DRM_DIR: sysfs.drm,
  DECKHAND_INPUT_DIR: sysfs.input,
  DECKHAND_UDEV_DATA_DIR: sysfs.udev,
  DECKHAND_DEV_INPUT_DIR: sysfs.dev,
  DECKHAND_PANEL_BIN: path.join(repoRoot, 'scripts/test/fake-panel.mjs'),
  FAKE_PANEL_LOG: panelLog,
  FAKE_PANEL_INPUT_DIR: socks,
  FAKE_PANEL_DESKS: JSON.stringify(DESKS),
  // A tap not made within 2 s gives up, as the real one does after 30.
  DECKHAND_PAIR_MS: '2000',
  DECKHAND_DCONF: path.join(repoRoot, 'scripts/test/fake-dconf.mjs'),
  FAKE_DCONF_DB: dconfFile,
  FAKE_DCONF_LOG: dconfLog,
  DBUS_SYSTEM_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
});
const { startFakeLogind } = await from('scripts/test/fake-logind.mjs');
const logind = await startFakeLogind(process.env.DBUS_SESSION_BUS_ADDRESS);
const { startFakeMutter } = await from('scripts/test/fake-mutter.mjs');
const mutter = await startFakeMutter(process.env.DBUS_SESSION_BUS_ADDRESS, [
  ['eDP-1', 'BOE', '0x0d79', '0x00000000', { builtIn: true, widthMm: 345, heightMm: 215 }],
  ['HDMI-1', 'GRA', 'Panel', '0x00000000', { widthMm: 243, heightMm: 91 }],
]);
const { startDaemon, reloadLikeTheDaemon, sleep } = await from('scripts/test/control-harness.mjs');
const { createVirtualDriver } = await from('dist/drivers/virtual.js');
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

const CONFIG = { version: 2, decks: {}, profiles: { default: { name: 'Default', layouts: {} } }, startProfile: 'default' };
const configFile = path.join(configDir, 'config.json');
await fs.writeFile(configFile, JSON.stringify(CONFIG, null, 2) + '\n');
const onDisk = async () => JSON.parse(await fs.readFile(configFile, 'utf8'));
const decksOn = async (output) => Object.entries((await onDisk()).decks).filter(([, d]) => d.virtual.output === output).map(([key]) => key);

const daemon = await startDaemon(scratch, CONFIG, {});
const driver = createVirtualDriver(() => daemon.state.config);
daemon.deps.virtual = driver;
let scanning = Promise.resolve();
const scan = () =>
  (scanning = scanning.then(async () => {
    const found = await driver.list();
    for (const [key, session] of daemon.sessions) {
      if (found.some((f) => f.id === key)) continue;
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

const env = { ...process.env, DECKHAND_EDITOR_CHECK: 'tray', DECKHAND_STATE_DIR: stateDir, DECKHAND_SOCKET: daemon.socket, DECKHAND_BUILTIN_ICONS: path.join(repoRoot, 'assets', 'icons') };
delete env.ELECTRON_RUN_AS_NODE;

// The root helper's world, as in check:virtual: the touchscreen, stand-ins for udevadm and the ACL tools, and a pkexec that runs the
// real helper as this user, or refuses as a dismissed password does.
const ht = path.join(scratch, 'touch-access');
for (const d of ['sys/class/input/event15/device/id', 'dev/input', 'bin', 'acl', 'props', 'rules']) await fs.mkdir(path.join(ht, d), { recursive: true });
await fs.writeFile(path.join(ht, 'sys/class/input/event15/device/id/vendor'), '222a\n');
await fs.writeFile(path.join(ht, 'sys/class/input/event15/device/id/product'), '0001\n');
await fs.writeFile(path.join(ht, 'dev/input/event15'), '');
await fs.writeFile(path.join(ht, 'props/event15'), 'ID_INPUT_TOUCHSCREEN=1\n');
const script = (body) => `#!/bin/bash\n${body}\n`;
await fs.writeFile(path.join(ht, 'bin/udevadm'), script(`[ "$1" = info ] && cat "${ht}/props/$(basename "\${@: -1}")"; exit 0`), { mode: 0o755 });
await fs.writeFile(path.join(ht, 'bin/setfacl'), script(`f="${ht}/acl/$(basename "$3")"; case "$1" in -m) echo "user:\${2#u:}" >> "$f" ;; -x) [ -f "$f" ] && sed -i "/^user:\${2#u:}:/d" "$f" ;; esac; exit 0`), { mode: 0o755 });
await fs.writeFile(path.join(ht, 'bin/getfacl'), script(`cat "${ht}/acl/$(basename "\${@: -1}")" 2>/dev/null; exit 0`), { mode: 0o755 });
const [pkexecLog, refuse] = [path.join(ht, 'pkexec.log'), path.join(ht, 'refuse')];
await fs.writeFile(path.join(ht, 'pkexec'), script(`echo "\${@:2}" >> "${pkexecLog}"; [ -e "${refuse}" ] && exit 126; exec env PKEXEC_UID="$(id -u)" DECKHAND_TOUCH_ACCESS_TEST="${ht}" bash "$@"`), { mode: 0o755 });
env.DECKHAND_TOUCH_ACCESS = path.join(repoRoot, 'udev/deckhand-touch-access');
env.DECKHAND_PKEXEC = path.join(ht, 'pkexec');
const passwords = async () => (await fs.readFile(pkexecLog, 'utf8').catch(() => '')).split('\n').filter(Boolean);
const acl = () => fs.readFile(path.join(ht, 'acl/event15'), 'utf8').catch(() => '');
/** Nobody can read the touchscreen, and no rule says anybody may. */
const noAccess = () => until(async () => (await acl()) === '' && (await fs.readdir(path.join(ht, 'rules'))).length === 0, 3000);

const mapping = async () => JSON.parse(await fs.readFile(dconfFile, 'utf8').catch(() => '{}'))[MAPPING] ?? null;
const dconfRuns = async () => (await fs.readFile(dconfLog, 'utf8').catch(() => '')).split('\n').filter(Boolean);
const dconfWrites = async () => (await dconfRuns()).filter((l) => !l.startsWith('read '));
const frames = async () => {
  const text = await fs.readFile(panelLog, 'utf8').catch(() => '');
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map((l) => JSON.parse(l));
};
const inSettings = (expression) => inPage(editor, 'settings', expression);
const click = (selector) => inSettings(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('no ' + ${JSON.stringify(selector)}); if (el.disabled) throw new Error('off: ' + ${JSON.stringify(selector)}); el.click(); return true; })()`);
const exists = (selector) => inSettings(`document.querySelector(${JSON.stringify(selector)}) !== null`);
const closed = () => until(async () => !(await exists('dialog')));
const noticeText = () => inSettings("document.querySelector('[data-vd-notice]')?.textContent ?? null");
const esc = () => inSettings("document.querySelector('dialog').dispatchEvent(new Event('cancel', { cancelable: true })), true");
const shotAt = async (what) => {
  if (process.env.DECKHAND_TOUCH_SHOT === what) await capture(editor, path.join(process.env.DECKHAND_TOUCH_SHOTS, `${what}.png`), 'settings');
};
async function openSettings() {
  await inPage(editor, 'editor', "document.querySelector('.toolbar-settings').click(), true");
  await until(async () => (await stateOf(editor)).settingsOpen);
  await until(async () => inSettings("document.querySelector('.settings-footer') !== null").catch(() => false));
  await click('[data-settings-nav=decks]');
  await until(() => exists('[data-vd=add]:not([disabled])'));
}
async function tell(sock, ...events) {
  for (const event of events) {
    await until(
      () =>
        new Promise((resolve) => {
          const c = net.connect(path.join(socks, `${sock}.sock`), () => c.end(JSON.stringify(event) + '\n', () => resolve(true)));
          c.on('error', () => resolve(false));
        }),
      3000,
    );
    await sleep(30);
  }
}
const at = (output, edge, x, y) => ({ ev: 'touch', contact: 9000, edge, x: x * DESKS[output].scale, y: y * DESKS[output].scale });
const last = async (since, output) => (await frames()).slice(since).filter((f) => f.type === 'A' && f.of === output).at(-1)?.entries ?? [];
/** Place, on a new deck's own bar: picture 10, 26 of shadow's room round it. */
const pressPlace = async (since, output) => {
  await sleep(300);
  const b = (await last(since, output)).find((e) => e.id === 10);
  const s = DESKS[output].scale;
  const [x, y] = [(b.x + b.w) / s - 26 - 8 - 27, b.y / s + 26 + 21];
  await tell(`overlay-${output}`, at(output, 'down', x, y), at(output, 'up'));
};
/** A deck of four keys put on a screen by Add a virtual deck…; its key, once it is saved. */
async function add(output) {
  const n = Object.keys((await onDisk()).decks).length;
  await until(() => exists('[data-vd=add]:not([disabled])'));
  await click('[data-vd=add]');
  await until(() => exists(`[data-vd-screen="${output}"]:not([disabled])`));
  await click(`[data-vd-screen="${output}"]`);
  await click('[data-vd=next]');
  await until(() => exists('[data-vd-step=what]'));
  await click('[data-vd-how=grid]');
  for (const [stepper, times] of [['columns', 4], ['rows', 0]]) for (let i = 0; i < times; i++) await click(`[data-vd-stepper=${stepper}] [aria-label=Fewer]`);
  const since = (await frames()).length;
  await click('[data-vd=place]');
  await until(async () => (await last(since, output)).some((e) => e.id === 8), 8000);
  await pressPlace(since, output);
  await until(async () => Object.keys((await onDisk()).decks).length === n + 1);
  return Object.keys((await onDisk()).decks).at(-1);
}
const offered = () => until(() => exists('[data-vd-step=touch]'), 2500);
const button = (key) => `[data-vd-deck="${key}"] [data-vd=set-up-touch]`;
/** Once the tap is waited for on the panel: the helper that says so, reading every touchscreen and grabbing none. */
const waiting = (since) => until(async () => (await frames()).slice(since).some((f) => f.type === 'T' && f.mode === 2), 5000);
const tap = () => tell('HDMI-A-1', { ev: 'tap', device: `${sysfs.dev}/event15` });
async function remove(key) {
  await click(`[data-vd-deck="${key}"] [data-vd=remove]`);
  await click('[data-vd=confirm-remove]');
  await until(async () => !(await onDisk()).decks[key]);
  await until(async () => !(await exists(`[data-vd-deck="${key}"]`)));
}

const r = {};
const editor = startEditorAt(electronPath, editorRoot, env);
// A check that throws leaves no editor behind.
process.on('exit', () => editor.child.kill());
await until(() => editor.reports.some((x) => x.event === 'ready'), 30_000);
await until(async () => (await inPage(editor, 'editor', "document.querySelector('.toolbar .pill-connected') !== null")) === true);
await openSettings();

// ADDED on the panel: offered, and skipped.
const first = await add('HDMI-A-1');
r.offered = await offered();
r.offer = await inSettings("(() => { const d = document.querySelector('dialog'); return [d.querySelector('.vd-dialog-body').innerText.split('\\n').filter(Boolean), [...d.querySelectorAll('.vd-dialog-foot button')].map((b) => b.textContent.trim())]; })()");
r.madeFirst = (await decksOn('HDMI-A-1')).length;
await shotAt('offer');
await click('[data-vd=skip-touch]');
r.skipped = [await closed(), await noticeText(), await passwords(), await dconfWrites(), (await onDisk()).decks[first] !== undefined];

// THE ROWS: the panel's deck has it, one on the laptop's own screen has not, and is not offered it as it is added.
r.rowOffers = await until(() => exists(button(first)));
const own = await add('eDP-1');
r.ownNotOffered = (await closed()) && !(await exists('[data-vd-step=touch]'));
await until(() => exists(`[data-vd-deck="${own}"] [data-vd=power]`));
await sleep(300);
r.rows = [await exists(button(first)), await exists(button(own))];
r.rowSays = await inSettings(`document.querySelector('${button(first)}').textContent`);
await shotAt('row');

// The password REFUSED.
await fs.writeFile(refuse, '');
await click(button(first));
await until(async () => (await noticeText()) !== null);
r.refused = [await noticeText(), await exists(button(first)), await noAccess()];
await fs.rm(refuse);

// CANCELLED, while the screen says to tap.
let since = (await frames()).length;
await click(button(first));
r.waits = await waiting(since);
r.waitsOn = (await frames()).slice(since).filter((f) => f.type === 'start' && !f.place).map((f) => f.output);
r.whileWaiting = [(await acl()) !== '', await inSettings(`document.querySelector('[data-vd-deck="${first}"] .vd-confirm').innerText.replace(/\\s+/g, ' ').trim()`)];
await click(`[data-vd-deck="${first}"] [data-vd=cancel-tap]`);
r.cancelled = [await until(() => exists(button(first))), await noticeText(), await noAccess(), await dconfWrites()];

// NOBODY TAPS.
await click(button(first));
await until(async () => (await noticeText()) !== null, 8000);
r.noTap = [await noticeText(), await until(() => exists(button(first))), await noAccess(), await dconfWrites()];

// TAPPED.
since = (await frames()).length;
await click(button(first));
await waiting(since);
await tap();
r.mapped = await until(async () => (await mapping()) === TO_PANEL);
await until(async () => !(await exists(`[data-vd-deck="${first}"] .vd-confirm`)));
r.gone = await until(async () => !(await exists(button(first))));
r.tapped = [await noticeText(), await noAccess(), (await onDisk()).decks[first].virtual.touch ?? null, JSON.stringify((await onDisk()).decks[first]) === JSON.stringify(daemon.state.config.decks[first])];
r.shownAgain = await until(async () => daemon.sessions.has(first));

// Mapped now: another on that screen is not offered it.
const second = await add('HDMI-A-1');
r.notAgain = (await closed()) && !(await exists('[data-vd-step=touch]')) && !(await exists(button(second)));

// REMOVED, one and then the other: the mapping goes with the last.
await remove(first);
await sleep(700);
r.oneLeft = await mapping();
await remove(second);
r.noneLeft = await until(async () => (await mapping()) === null, 5000);
r.reset = (await dconfRuns()).filter((l) => !l.startsWith('read ')).at(-1);

// ADDED again, and Esc: as Skip. Then the tap from the dialog itself, tried twice.
const third = await add('HDMI-A-1');
await offered();
await esc();
r.escSkips = [await closed(), (await onDisk()).decks[third] !== undefined, await mapping()];
await remove(third);
const fourth = await add('HDMI-A-1');
await offered();
since = (await frames()).length;
await click('[data-vd=set-up-touch]');
await waiting(since);
r.tapStep = await inSettings("(() => { const d = document.querySelector('dialog'); return [d.querySelector('.vd-dialog-body').innerText.split('\\n').filter(Boolean), [...d.querySelectorAll('.vd-dialog-foot button')].map((b) => b.textContent.trim())]; })()");
await shotAt('tap');
await until(() => exists('dialog [data-vd-error]'), 8000);
r.triedInVain = [await inSettings("document.querySelector('dialog [data-vd-error]').textContent"), await exists('dialog [data-vd=set-up-touch]:not([disabled])')];
since = (await frames()).length;
await click('dialog [data-vd=set-up-touch]');
await waiting(since);
await tap();
r.fromDialog = [await closed(), await mapping(), await noticeText(), await noAccess()];
// Moved to the laptop's own screen, as Reposition… saves it: none is left there.
const moved = await onDisk();
moved.decks[fourth].virtual = { ...moved.decks[fourth].virtual, output: 'eDP-1', place: { ...moved.decks[fourth].virtual.place, screen: 'BOE-0d79', screenName: 'Built-in screen' } };
await fs.writeFile(`${configFile}.new`, JSON.stringify(moved, null, 2) + '\n');
await fs.rename(`${configFile}.new`, configFile);
r.movedAway = await until(async () => (await mapping()) === null, 5000);

// DRAWN OUT and Blank: the tap, and then Edit layout.
await click('[data-vd=add]');
await until(() => exists('[data-vd-screen="HDMI-A-1"]:not([disabled])'));
await click('[data-vd-screen="HDMI-A-1"]');
await click('[data-vd=next]');
await until(() => exists('[data-vd-step=what]'));
since = (await frames()).length;
await click('[data-vd=place]');
await until(async () => (await last(since, 'HDMI-A-1')).some((e) => e.id === 7), 8000);
await tell('overlay-HDMI-A-1', at('HDMI-A-1', 'down', 100, 100), at('HDMI-A-1', 'move', 300, 200), at('HDMI-A-1', 'move', 700, 400), at('HDMI-A-1', 'up'));
await pressPlace(since, 'HDMI-A-1');
await until(() => exists('[data-vd-step=page]'));
await click('[data-vd-size=blank] input');
await click('[data-vd=finish-add]');
r.blankOffered = await offered();
r.blankStays = (await stateOf(editor)).settingsOpen;
since = (await frames()).length;
await click('[data-vd=set-up-touch]');
await waiting(since);
await tap();
r.blank = [await until(async () => !(await stateOf(editor)).settingsOpen), await mapping(), await until(() => inPage(editor, 'editor', "document.querySelector('[data-layout-box]') !== null"))];
const blank = (await decksOn('HDMI-A-1'))[0];
await openSettings();
await remove(blank);
await until(async () => (await mapping()) === null, 5000);

// NO MUTTER, as on KDE.
await mutter.stop();
const runs = (await dconfRuns()).length;
const last1 = await add('HDMI-A-1');
r.onKde = [await closed(), await exists('[data-vd-step=touch]'), await exists(button(last1)), (await dconfRuns()).length - runs];

const [SAYS, HOW] = [['Is Panel a touchscreen?', 'GNOME may send its touches to another screen until you tap it once.'], ['Skip', 'Set up touch']];
check('a deck added on a screen a touch may miss: the deck is made, and the tap offered in one line', () => {
  assert.deepEqual([r.offered, r.madeFirst], [true, 1]);
  assert.deepEqual(r.offer, [SAYS, HOW]);
});
check('Skip: closed, nothing said, no password, nothing written, the deck there', () => assert.deepEqual(r.skipped, [true, null, [], [], true]));
check("a deck's row offers it too, and not one on the laptop's own screen, which is not offered it as it is added", () => {
  assert.equal(r.rowOffers, true);
  assert.equal(r.ownNotOffered, true);
  assert.deepEqual(r.rows, [true, false]);
  assert.equal(r.rowSays.trim(), 'Set up touch');
});
check('the password refused: said, and it can be tried again', () => assert.deepEqual(r.refused, ['Not set up: it needs your password.', true, true]));
check('the tap is waited for on that screen, which every touchscreen can be read for meanwhile', () => {
  assert.equal(r.waits, true);
  assert.deepEqual(r.waitsOn, ['HDMI-A-1']);
  assert.deepEqual(r.whileWaiting, [true, 'Tap the screen that says “Tap this screen”… Cancel']);
});
check('Cancel: nothing said, the access dropped, nothing written', () => assert.deepEqual(r.cancelled, [true, null, true, []]));
check('nobody taps: said, and it can be tried again', () => assert.deepEqual(r.noTap, ['No touch was detected on Panel.', true, true, []]));
check('tapped: GNOME sends that touchscreen to that screen, the access is dropped and no rule written, and the deck is as it was', () => {
  assert.equal(r.mapped, true);
  assert.deepEqual(r.tapped, [null, true, null, true]);
  assert.equal(r.shownAgain, true);
});
check('…and it is offered no more, nor for another deck there', () => assert.deepEqual([r.gone, r.notAgain], [true, true]));
check('one of the two decks removed: the mapping stays; the last: it is as it was before, unset', () => {
  assert.equal(r.oneLeft, TO_PANEL);
  assert.deepEqual([r.noneLeft, r.reset], [true, `reset ${MAPPING}`]);
});
check('Esc is Skip', () => assert.deepEqual(r.escSkips, [true, true, null]));
check('the tap from the dialog: what to do, that nothing is readable after, and a way out', () => {
  assert.deepEqual(r.tapStep, [['Tap the screen that says “Tap this screen”', 'Enter your password first if asked: until you tap, Deckhand can read every touchscreen; after, none. You have 30 seconds from when the screen says to tap.'], ['Cancel']]);
});
check('…not tapped: said there, and tried again; tapped: closed, mapped, nothing said', () => {
  assert.deepEqual(r.triedInVain, ['No touch was detected on Panel.', true]);
  assert.deepEqual(r.fromDialog, [true, TO_PANEL, null, true]);
});
check('the last deck there moved to another screen: the mapping is as it was before', () => assert.equal(r.movedAway, true));
check('a deck started empty: Settings stays for the tap, and then closes on Edit layout', () => assert.deepEqual([r.blankOffered, r.blankStays, ...r.blank], [true, true, true, TO_PANEL, true]));
check('without mutter, as on KDE: nothing offered, and dconf never run', () => assert.deepEqual(r.onKde, [true, false, false, 0]));
const asked = await passwords();
check('every password was for a tap: none to write a rule', () => assert.ok(asked.length === 7 && asked.every((l) => l === 'pair'), asked.join(' | ')));

console.log(`\nrecorded: ${JSON.stringify(r)}`);
editor.child.kill();
stopWatching();
stopDriverWatch();
await daemon.stop();
await logind.stop();
await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
