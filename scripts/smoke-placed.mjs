/**
 * A virtual deck placed on a screen it does not fill (types.ts PlaceDef),
 * pressed with the mouse.
 *
 * With a stand-in helper (scripts/test/fake-panel.mjs):
 * - what the config accepts of a place and a frame, and refuses;
 * - its sizes (src/deck-place.ts): drawn at its screen's real pixels, a page
 *   made for another size fitted and centred;
 * - the driver: no touchscreen, so no pairing and no touch frame; the frame and
 *   the page's background as one picture, sent with every key between "hold"
 *   and "let go", never before the whole page is drawn;
 * - a click between keys does nothing, and wakes a deck asleep, as a click on a
 *   key does without pressing it; asleep it is a dark shape with nothing drawn
 *   on it; a locked session refuses clicks and lets go of what was held;
 * - its monitor off: a click, the wheel, a right-click and Turn off already shown
 *   do nothing, and wake no deck asleep; another monitor's power never counts, and
 *   after a move it is the new one's that does;
 * - the wheel over a slider or dial: its own step a notch, 5 unless set, held to
 *   the range; not on a key, nor while it is dragged, locked or asleep; and a
 *   drag never goes by the step;
 * - its name in a strip over the page, its letters light or dark by what is under
 *   them, said in its state and drawn again when the name, the font or the
 *   background changes; a key with nothing on it left undrawn when asked, asleep too;
 * - a right-click shows Turn off on it, over its keys, whole on the deck: pressed,
 *   the deck is off; a click anywhere else, a few seconds, a page change or a lock
 *   puts it away, and what was under it is as it was; locked, it is not shown;
 * - through X11 (GNOME), whose lock screen has no dock, the helper is told of the
 *   lock, to keep the deck's place; on any other desktop it is told nothing;
 * - moved and resized in the config while shown, by the same helper; a move to
 *   another screen; its screen gone and back; a desktop that cannot place one
 *   is said once and not asked again.
 *
 * With the real helper under a headless KWin at 125% (skipped, saying so,
 * without kwin_wayland or the helper's build), pressed with KWin's own fake
 * mouse and finger (scripts/test/fake-pointer.mjs):
 * - it is a layer surface though X11 is there, and loads nothing of X11's;
 * - it is drawn at 1.25 pixels a unit; a click and a tap reach the key under
 *   them, the right and middle buttons nothing but Turn off, which a click turns the deck off by; a click outside the rounded
 *   outline, on the shadow, or on a background at 0% never reaches the deck; one
 *   on a background at 5% does, and on nothing but the deck;
 * - fingers, by the desktop's own touch: a hold, two at once, one on a slider; one
 *   beside the deck is not the deck's, though another is down on it; a lock lets
 *   go of what one holds, and refuses the next;
 * - a drag of a slider follows the mouse past the deck's edge; the wheel over it
 *   moves it by its step, small movements adding up to notches, and over a key
 *   does nothing;
 * - a page change is one frame: every frame KWin is given is wholly the page
 *   before or wholly the page after;
 * - at 0% brightness nothing outside the deck is darkened;
 * - at rest, no CPU time.
 *
 *   make -C panel && npm run build:ts && node scripts/smoke-placed.mjs
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import nodeFs, { existsSync, readFileSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
if (!process.env.DECKHAND_SMOKE_PRIVATE_BUS) {
  // A private bus nothing can be activated on, as scripts/smoke-unattached.mjs: the session's and, for the lock, the system's.
  const busConfig = path.join(os.tmpdir(), `deckhand-smoke-placed-bus-${process.pid}.conf`);
  await fs.writeFile(
    busConfig,
    `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:tmpdir=${os.tmpdir()}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n`,
  );
  const rerun = spawnSync('dbus-run-session', [`--config-file=${busConfig}`, '--', process.execPath, ...process.argv.slice(1)], { stdio: 'inherit', env: { ...process.env, DECKHAND_SMOKE_PRIVATE_BUS: '1' } });
  await fs.rm(busConfig, { force: true });
  process.exit(rerun.status ?? 1);
}

let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail !== '' ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(15);
  }
  return false;
}

const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-placed-'));
const PANEL_LOG = path.join(TMP, 'panel.log');
const INPUT_LOG = path.join(TMP, 'input.log');
const SCALE_FILE = path.join(TMP, 'scale');
const SURFACE_FILE = path.join(TMP, 'surface');
const { edid, fakeSysfs } = await import('./test/fake-sysfs.mjs');
const { startFakeLogind } = await import('./test/fake-logind.mjs');
const sysfs = fakeSysfs(TMP);
// Every fake before anything of the daemon's is imported: the real input helper would type into this desktop.
Object.assign(process.env, {
  DECKHAND_DRM_DIR: sysfs.drm,
  DECKHAND_INPUT_DIR: sysfs.input,
  DECKHAND_UDEV_DATA_DIR: sysfs.udev,
  DECKHAND_DEV_INPUT_DIR: sysfs.dev,
  DECKHAND_STATE_DIR: path.join(TMP, 'state'),
  DECKHAND_OFFER_MS: '700',
  DECKHAND_CONFIG_DIR: path.join(TMP, 'config'),
  DECKHAND_INPUT_BIN: path.join(REPO, 'scripts/test/fake-input-helper.mjs'),
  FAKE_INPUT_LOG: INPUT_LOG,
  DECKHAND_PANEL_BIN: path.join(TMP, 'panel.sh'),
  DBUS_SYSTEM_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
});
/** Which helper the driver starts: one script, rewritten, since the driver reads its path once. */
const useHelper = async (line) => {
  await fs.writeFile(`${process.env.DECKHAND_PANEL_BIN}.new`, `#!/bin/sh\n${line}\n`, { mode: 0o755 });
  await fs.rename(`${process.env.DECKHAND_PANEL_BIN}.new`, process.env.DECKHAND_PANEL_BIN);
};
const FAKE = `FAKE_PANEL_LOG='${PANEL_LOG}' FAKE_PANEL_INPUT_DIR='${TMP}' FAKE_PANEL_SCALE_FILE='${SCALE_FILE}' FAKE_PANEL_SURFACE_FILE='${SURFACE_FILE}' FAKE_PANEL_RGBA_MAX=200000 exec '${path.join(REPO, 'scripts/test/fake-panel.mjs')}' "$@"`;
await useHelper(FAKE);
await fs.writeFile(INPUT_LOG, '');
const logind = await startFakeLogind(process.env.DBUS_SYSTEM_BUS_ADDRESS);

const load = (file) => import(path.join(REPO, 'dist', file));
const { validateConfig } = await load('config.js');
const { deckBox, frameDef, frameOf, pixels, placedGeometry, placeText } = await load('deck-place.js');
const { geometryOfPanel } = await load('geometry.js');
const { remakeGrid } = await load('placing.js');
const { createVirtualDriver } = await load('drivers/virtual.js');
const { DeckSession } = await load('deck.js');
const { KeyFailures } = await load('key-failures.js');
const { input } = await load('input.js');
const { sleep: decksAsleep } = await load('sleep.js');
input.start();

const A = 'TST-0001';
const B = 'TST-0002';
const monitor = (product, name) => edid({ maker: 'TST', product, name, widthMm: 527, heightMm: 296 });
await sysfs.plug('Virtual-0', 'connected', monitor('0001', 'Screen A'), ['1920x1080']);
await sysfs.plug('Virtual-1', 'connected', monitor('0002', 'Screen B'), ['1920x1080']);

const grid = (columns, rows) => ({
  size: { width: columns * 82 - 10, height: rows * 82 - 10 },
  preset: 'custom',
  controls: Array.from({ length: columns * rows }, (_, i) => ({ id: `k${i + 1}`, x: (i % columns) * 82, y: Math.floor(i / columns) * 82, w: 72, h: 72 })),
});
const PLACE = { screen: A, screenName: 'Screen A', corner: 'bottom-right', offset: { x: 24, y: 24 }, size: { width: 482, height: 154 } };
const KEY = 'deck-test';
const pages = {
  one: { panel: grid(6, 2), buttons: { k1: { background: '#c00000', action: { type: 'hotkey', keys: 'a' } }, k2: { background: '#c00000', action: { type: 'keyHold', keys: 'b', state: 'down' }, onRelease: { type: 'keyHold', keys: 'b', state: 'up' } } } },
  two: { panel: grid(3, 1), background: { color: '#204060', opacity: 50 }, buttons: { k1: { background: '#00c000' } } },
  clear: { panel: grid(6, 2), background: { opacity: 0 }, buttons: {} },
  faint: { panel: grid(6, 2), background: { opacity: 5 }, buttons: {} },
  narrow: { panel: grid(5, 2), buttons: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`k${i + 1}`, { label: `slow ${i}`, background: `#30${i}050` }])) },
  turn: {
    panel: { size: PLACE.size, preset: 'free', controls: [{ id: 's', x: 0, y: 0, w: 60, h: 154, kind: 'slider' }, { id: 'd', x: 100, y: 0, w: 150, h: 150, kind: 'dial' }, { id: 'b', x: 300, y: 0, w: 60, h: 60 }, { id: 'none', x: 400, y: 0, w: 60, h: 150, kind: 'slider' }] },
    buttons: { s: { action: { type: 'brightness' } }, d: { step: 12, action: { type: 'brightness' } }, b: { action: { type: 'brightness', delta: -10 } } },
  },
  // Nothing on "over", which lies over a key and half of a slider.
  under: {
    panel: { size: PLACE.size, preset: 'free', controls: [{ id: 'key', x: 0, y: 0, w: 72, h: 72 }, { id: 's', x: 100, y: 0, w: 60, h: 154, kind: 'slider' }, { id: 'over', x: 0, y: 0, w: 170, h: 72 }] },
    buttons: { key: { background: '#c00000', action: { type: 'hotkey', keys: 'a' } }, s: { action: { type: 'brightness' } } },
  },
  label: { panel: grid(6, 2), buttons: { k1: { label: 'H', background: '#000000' } } },
  typing: { panel: grid(6, 2), buttons: { k1: { background: '#c00000', action: { type: 'multi', steps: [{ type: 'text', text: 'a text long enough to be still on its way as the lock comes' }, { type: 'hotkey', keys: 'enter' }, { type: 'brightness', value: 60 }] } }, k2: { background: '#c00000', action: { type: 'multi', steps: [{ type: 'noop', delayMs: 900 }, { type: 'text', text: 'x' }, { type: 'hotkey', keys: 'enter' }, { type: 'brightness', value: 55 }] } } } },
};
const configOf = (virtual = {}, more = {}) => ({
  version: 2,
  decks: { [KEY]: { name: 'Media bar', virtual: { output: 'Virtual-0', panel: grid(6, 2), place: PLACE, ...virtual } } },
  profiles: { p: { layouts: { [KEY]: { startPage: 'one', pages } } } },
  ...more,
});
const refused = (config) => {
  try {
    validateConfig(structuredClone(config));
    return null;
  } catch (err) {
    return err.message;
  }
};

console.log('the config');
check('a place and no frame is accepted', refused(configOf()) === null, refused(configOf()));
check('a whole frame, and one with no border', refused(configOf({ frame: { border: { width: 5, color: '#2b3050' }, radius: 26, padding: 16, shadow: false } })) === null && refused(configOf({ frame: { border: null } })) === null);
for (const [what, virtual, says] of [
  ['a corner that is not one', { place: { ...PLACE, corner: 'middle' } }, /place\.corner/],
  ['an offset off the screen', { place: { ...PLACE, offset: { x: -4, y: 0 } } }, /place\.offset/],
  ['half a unit', { place: { ...PLACE, size: { width: 482.5, height: 154 } } }, /place\.size/],
  ['an area smaller than one very small key', { place: { ...PLACE, size: { width: 31, height: 154 } } }, /place\.size/],
  ['no screen', { place: { ...PLACE, screen: undefined } }, /place\.screen/],
  ['a touchscreen as well', { touch: { vendor: '222a', product: '0001' } }, /cannot have a "touch"/],
  ['a border that is not a colour', { frame: { border: { width: 1, color: 'red' } } }, /frame\.border/],
  ['a border 9 wide', { frame: { border: { width: 9, color: '#2b3050' } } }, /frame\.border/],
  ['corners of 49', { frame: { radius: 49 } }, /frame\.radius/],
  ['padding of 49', { frame: { padding: 49 } }, /frame\.padding/],
  ['a name at the right', { frame: { name: { align: 'right' } } }, /frame\.name/],
  ['a name that is a word', { frame: { name: 'Bar' } }, /frame\.name/],
  ['half hidden keys', { frame: { hideEmpty: 'some' } }, /frame\.hideEmpty/],
]) {
  const said = refused(configOf(virtual));
  check(`refused: ${what}`, said !== null && says.test(said), said);
}

{
  const stepped = (step) => {
    const c = configOf();
    c.profiles.p.layouts[KEY].pages = { turn: structuredClone(pages.turn) };
    c.profiles.p.layouts[KEY].startPage = 'turn';
    c.profiles.p.layouts[KEY].pages.turn.buttons.s.step = step;
    return refused(c);
  };
  check('a step is a whole number from 1 to 50', stepped(1) === null && stepped(50) === null && [0, 51, 2.5, '5', null].every((v) => /"step" must be/.test(stepped(v) ?? '')), [0, 51, 2.5, '5', null].map(stepped));
}

console.log('its sizes');
const frame = frameOf(undefined);
check('a 6 × 2 grid of 72 px keys is 506 × 178 outside, as the boards have it', JSON.stringify([deckBox(PLACE, frame).width, deckBox(PLACE, frame).height]) === '[506,178]');
check('the frame never touches the page: a wider one leaves its area alone', deckBox(PLACE, frameOf({ padding: 16 })).width === 514);
check('the place as the helper takes it', placeText(PLACE, frame) === 'bottom-right,24,24,506,178,29,17,29,41,16,1', placeText(PLACE, frame));
check('…not above fullscreen apps, no shadow', placeText({ ...PLACE, aboveFullscreen: false }, frameOf({ shadow: false })).endsWith('0,0,0,0,16,0'));
{
  const every = { border: { width: 5, color: '#2b3050' }, radius: 26, padding: 16, shadow: false, hideEmpty: true, name: { logo: true, align: 'center' } };
  check('its name adds 36 above the page, and nothing to its width', JSON.stringify([deckBox(PLACE, frameOf({ name: {} })).width, deckBox(PLACE, frameOf({ name: {} })).height]) === '[506,214]');
  check('a frame is kept as what is not a deck\'s anyway, and read back the same', frameDef(frame) === undefined && JSON.stringify(frameDef(frameOf(every))) === JSON.stringify(every) && JSON.stringify([frameDef(frameOf({ name: {} })), frameDef(frameOf({ border: null }))]) === '[{"name":{}},{"border":null}]' && refused(configOf({ frame: every })) === null);
}
check('lengths are rounded as the helper rounds them, halves up', pixels(29, 1.5) === 44 && pixels(12, 145 / 120) === 15 && pixels(506, 1.25) === 633);
{
  const at = (panel, scale) => placedGeometry(geometryOfPanel(panel, 'D'), PLACE, frame, { width: pixels(564, scale), height: pixels(236, scale), scale });
  const one = at(grid(6, 2), 1.25);
  check('at 125% a 72 px key is 90 pixels, its corners in proportion', one.keys.every((k) => k.w === 90 && k.h === 90 && Math.abs(k.radius - 20) < 1e-9), JSON.stringify(one.keys[0]));
  check('…the first in from the deck\'s own edge by its padding', one.keys[0].x === pixels(29, 1.25) + 15 && one.keys[0].y === pixels(17, 1.25) + 15, JSON.stringify(one.keys[0]));
  const small = at(grid(3, 1), 1);
  check('a page made for another size is fitted and centred: 3 × 1 fills the width, its keys grown', small.keys[0].x === 29 + 12 && small.keys[0].w === 147 && Math.abs(small.keys[0].y - (17 + 12 + (154 - 147) / 2)) <= 1, JSON.stringify(small.keys[0]));
}

// ---------------------------------------------------------------------------
/** A log's whole lines: the last may still be being written. */
const linesOf = async (file) => {
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean);
};
/**
 * Every frame the stand-in helper has logged, each line parsed once. The log only grows, and with whole images
 * in it reaches tens of MB: read and parsed whole on every call, one call took longer on a slower machine than
 * the steps it was timing (Turn off's 700 ms had gone before the click meant to put it away).
 */
const parsedLog = { bytes: 0, frames: [] };
const frames = async () => {
  const file = await fs.open(PANEL_LOG, 'r').catch(() => null);
  if (!file) return [...parsedLog.frames];
  try {
    const { size } = await file.stat();
    if (size > parsedLog.bytes) {
      const chunk = Buffer.alloc(size - parsedLog.bytes);
      const { bytesRead } = await file.read(chunk, 0, chunk.length, parsedLog.bytes);
      // Whole lines only: the last may still be being written.
      const end = chunk.subarray(0, bytesRead).lastIndexOf(0x0a);
      if (end >= 0) {
        for (const line of chunk.subarray(0, end).toString('utf8').split('\n')) if (line) parsedLog.frames.push(JSON.parse(line));
        parsedLog.bytes += end + 1;
      }
    }
  } finally {
    await file.close();
  }
  return [...parsedLog.frames];
};
const typed = async () => (await linesOf(INPUT_LOG)).map((l) => JSON.parse(l)).filter((e) => ['TAP', 'DOWN', 'UP', 'COMBO'].includes(e.cmd)).map((e) => `${e.cmd} ${e.codes.join('+')}`);
const says = async (output, ...events) => {
  for (const event of events) {
    await new Promise((resolve, reject) => {
      const c = net.connect(path.join(TMP, `${output}.sock`), () => c.end(JSON.stringify(event) + '\n', resolve));
      c.on('error', reject);
    });
    await sleep(30);
  }
};
const logged = [];
for (const stream of ['log', 'error']) {
  const real = console[stream].bind(console);
  console[stream] = (...args) => {
    const line = args.join(' ');
    if (/^\[/.test(line)) logged.push(line);
    else real(...args);
  };
}

let config = validateConfig(configOf());
const driver = createVirtualDriver(() => config);
const rescans = [];
driver.watch((why) => rescans.push(why));
let session;
let device;
/** Times the session said its state changed. */
let states = 0;
async function attach() {
  const [found] = await driver.list();
  device = found ? await found.open() : null;
  if (!device) return false;
  session = new DeckSession(device, { serial: KEY, hardware: config.decks[KEY], layout: config.profiles.p.layouts[KEY], defaults: {}, switchProfile: async () => {}, failures: new KeyFailures(), profileOf: () => 'p', onStateChange: () => states++ });
  await session.start();
  return true;
}
/** The frames since `from`, as their types in one string; a run of images as one "I". */
const shape = (list) => list.map((f) => (f.type === 'H' ? `H${f.on ? 1 : 0}` : f.type)).join(' ').replace(/I( I)*/g, 'I');
const whole = async (from) => until(async () => (await frames()).slice(from).some((f) => f.type === 'H' && !f.on));
const pixelOf = (g, x, y) => [...Buffer.from(g.rgba, 'base64').subarray((y * g.w + x) * 4, (y * g.w + x) * 4 + 4)];

console.log('shown');
check('listed by its own key, its screen found by what it names', (await driver.list()).map((f) => f.id).join() === KEY);
check('attached', await attach());
await whole(0);
let all = await frames();
check('its helper started at its place', all[0].output === 'Virtual-0' && all[0].place === 'bottom-right,24,24,506,178,29,17,29,41,16,1', all[0]);
check('no touchscreen: no touch frame, and its clicks work', !all.some((f) => f.type === 'T') && device.touchState() === 'ready', device.touchState());
let from = all.findIndex((f) => f.type === 'H');
check('held, then the canvas, the background, every key, and let go: one whole page', /^H1 B K G I H0$/.test(shape(all.slice(from))) && all.slice(from).filter((f) => f.type === 'I').length === 12, shape(all));
let ground = all.find((f) => f.type === 'G');
check('the picture is the deck and its shadow\'s room', ground.w === 564 && ground.h === 236, [ground.w, ground.h]);
check('…clear at its corner, the line at its edge, the page\'s black inside', pixelOf(ground, 29, 17)[3] < 80 && pixelOf(ground, 282, 17).join() === '58,64,102,255' && pixelOf(ground, 282, 23).join() === '0,0,0,255', [pixelOf(ground, 29, 17), pixelOf(ground, 282, 17), pixelOf(ground, 282, 23)]);
check('…and a shadow below it, deeper than above', pixelOf(ground, 282, 17 + 178 + 4)[3] > 60 && pixelOf(ground, 282, 12)[3] < pixelOf(ground, 282, 17 + 178 + 4)[3], [pixelOf(ground, 282, 199), pixelOf(ground, 282, 12)]);

console.log('a page change');
from = all.length;
process.env.DECKHAND_TEST_GROUND_DELAY = '564x236:400';
const went = session.goToPage('two');
await sleep(250);
check('nothing is sent while the next page is being drawn: the last one stays', (await frames()).length === from, shape((await frames()).slice(from)));
await went;
await whole(from);
delete process.env.DECKHAND_TEST_GROUND_DELAY;
all = await frames();
check('then all of it at once', /^H1 B K G I H0$/.test(shape(all.slice(from))), shape(all.slice(from)));
ground = all.slice(from).find((f) => f.type === 'G');
const inside = pixelOf(ground, 60, 150);
check('its background at 50%, and no shadow under it', inside[3] === 128 && Math.abs(inside[0] - 0x20) <= 1 && Math.abs(inside[2] - 0x60) <= 1, inside);

await session.goToPage('one');
await sleep(200);
from = (await frames()).length;
await session.goToPage('narrow');
await whole(from);
all = (await frames()).slice(from);
check('a page whose background is ready before its keys waits for them all the same', /^H1 B K G I H0$/.test(shape(all)) && all.filter((f) => f.type === 'I').length === 10, shape(all));

await session.goToPage('one');
await sleep(200);
from = (await frames()).length;
await session.goToPage('label');
await whole(from);
all = (await frames()).slice(from);
check('two pages alike but for their keys: the keys alone, all at once', /^H1 I H0$/.test(shape(all)) && all.filter((f) => f.type === 'I').length === 12, shape(all));
await session.goToPage('one');
await sleep(200);

console.log('clicks');
await session.goToPage('one');
await sleep(200);
const point = (column, row) => ({ x: 29 + 12 + column * 82 + 36, y: 17 + 12 + row * 82 + 36 });
const click = (at, contact = 9000) => says('Virtual-0', { ev: 'touch', contact, edge: 'down', ...at }, { ev: 'touch', contact, edge: 'up' });
await click(point(0, 0));
check('a click on a key presses it', (await typed()).join() === 'TAP 30', await typed());
await click({ x: 29 + 12 + 77, y: point(0, 0).y });
check('a click between keys does nothing', (await typed()).length === 1 && decksAsleep.allActive() === false);
logind.lock(true);
await until(() => device.touchState() === 'locked');
await click(point(0, 0));
check('locked: refused', (await typed()).length === 1 && device.touchState() === 'locked');
logind.lock(false);
await until(() => device.touchState() === 'ready');
check('…and unlocked, the log promises clicks only while its screen is on', logged.some((l) => /the session is unlocked; clicks work while its screen is on$/.test(l)), logged.filter((l) => /unlocked/.test(l)));
await says('Virtual-0', { ev: 'touch', contact: 9000, edge: 'down', ...point(1, 0) });
logind.lock(true);
await until(async () => (await typed()).at(-1) === 'UP 48');
check('a key held when the lock comes is let go', (await typed()).slice(-2).join() === 'DOWN 48,UP 48', await typed());
logind.lock(false);
await until(() => device.touchState() === 'ready');
{
  const level = session.currentBrightness();
  await session.goToPage('typing');
  await sleep(200);
  let told = (await typed()).length;
  await click(point(0, 0));
  await until(async () => (await typed()).length > told + 3);
  logind.lock(true);
  await until(() => device.touchState() === 'locked');
  // Its last step has run, so it is over: every key it pressed is in the log.
  check('one still typing when the lock comes goes on with what sends no key', await until(() => session.currentBrightness() === 60), session.currentBrightness());
  const some = (await typed()).slice(told);
  check('…its text cut short, and its Enter not pressed', some.length < 59 && !some.includes('TAP 28'), some);
  logind.lock(false);
  await until(() => device.touchState() === 'ready');
  told = (await typed()).length;
  await click(point(1, 0));
  for (const locked of [true, false]) {
    logind.lock(locked);
    await until(() => device.touchState() === (locked ? 'locked' : 'ready'));
  }
  check('one the lock came and went under finishes', session.currentBrightness() === 60 && (await until(() => session.currentBrightness() === 55)), session.currentBrightness());
  check('…and presses no key after the unlock', (await typed()).length === told, (await typed()).slice(told));
  // The deck turned off while its key types: its driver lets go of logind, the action does not.
  await click(point(0, 0));
  await until(async () => (await typed()).length > told + 3);
  await session.close();
  const off = (await typed()).length;
  check('a deck turned off while its key types: it types on', await until(async () => (await typed()).length > off + 5), (await typed()).length - off);
  logind.lock(true);
  await sleep(150);
  const stopped = (await typed()).length;
  await sleep(300);
  check('…until the lock comes', (await typed()).length === stopped && stopped < told + 59 && !(await typed()).includes('TAP 28'), [stopped - told, (await typed()).length - stopped]);
  logind.lock(false);
  await attach();
  await until(() => device.touchState() === 'ready');
  told = (await typed()).length;
  await session.setBrightness(level);
  await session.goToPage('one');
  await sleep(200);
  await click(point(0, 0));
  check('a click after it presses its key again', await until(async () => (await typed()).slice(told).join() === 'TAP 30'), (await typed()).slice(told));
}

console.log('asleep');
from = (await frames()).length;
decksAsleep.toggleAll({ mode: 'off' });
await whole(from);
all = await frames();
check('drawn once as a dark shape, with no key on it', /^H1 B K G H0$/.test(shape(all.slice(from))), shape(all.slice(from)));
ground = all.slice(from).find((f) => f.type === 'G');
check('…very dark, its corners still clear, its empty keys told apart', pixelOf(ground, 282, 23).join() === '5,6,9,255' && pixelOf(ground, 29, 17)[3] < 80 && pixelOf(ground, point(0, 0).x, point(0, 0).y).join() === '10,11,17,255' && pixelOf(ground, 282, 10)[3] === 0, [pixelOf(ground, 282, 23), pixelOf(ground, 29, 17), pixelOf(ground, 77, 65)]);
check('…at full level: the helper is not asked to black it out', all.slice(from).find((f) => f.type === 'B').percent === 100);
from = all.length;
await session.repaint();
check('drawn again while asleep, its keys stay off', !(await frames()).slice(from).some((f) => f.type === 'I' || f.type === 'G'));
let presses = (await typed()).length;
await click({ x: 29 + 12 + 77, y: point(0, 0).y });
check('a click between keys wakes it', decksAsleep.allActive() === false && (await whole(from)) && /^H1 B K G I H0$/.test(shape((await frames()).slice(from))), shape((await frames()).slice(from)));
decksAsleep.toggleAll({ mode: 'off' });
await sleep(200);
await click(point(0, 0));
check('a click on a key wakes it and does not press the key', decksAsleep.allActive() === false && (await typed()).length === presses, (await typed()).slice(presses));
await sleep(200);
await click(point(0, 0));
check('…and the next one does', (await typed()).length === presses + 1);
// Asleep in the middle of a page being drawn: what is shown in the end is the deck asleep.
from = (await frames()).length;
process.env.DECKHAND_TEST_GROUND_DELAY = '564x236:150';
const crossing = session.goToPage('clear');
await sleep(40);
decksAsleep.toggleAll({ mode: 'off' });
await crossing;
await sleep(500);
delete process.env.DECKHAND_TEST_GROUND_DELAY;
all = (await frames()).slice(from);
check('put to sleep while a page is being drawn: it ends asleep, nothing of the page after', pixelOf(all.filter((f) => f.type === 'G').at(-1), 282, 23).join() === '5,6,9,255' && all.findLastIndex((f) => f.type === 'I') < all.findLastIndex((f) => f.type === 'G'), shape(all));
decksAsleep.toggleAll({ mode: 'off' });
await sleep(200);
await session.goToPage('one');
await sleep(200);

console.log('dimmed');
from = (await frames()).length;
await session.setBrightness(40);
check('a level is the level alone', shape((await frames()).slice(from)) === 'B' || (await until(async () => shape((await frames()).slice(from)) === 'B')), shape((await frames()).slice(from)));
await session.setBrightness(100);

console.log('the wheel');
{
  await session.goToPage('turn');
  await sleep(200);
  const wheel = (x, y, notches) => says('Virtual-0', { ev: 'wheel', x: 41 + x, y: 29 + y, notches });
  const level = () => session.currentBrightness();
  await session.setBrightness(50);
  await wheel(30, 80, 1);
  check('a notch up over a slider: 5 more', await until(() => level() === 55), level());
  await wheel(30, 80, -2);
  check('…two down: 10 less', await until(() => level() === 45), level());
  await wheel(175, 75, 1);
  check('over a dial with a step of its own: that', await until(() => level() === 57), level());
  for (let i = 0; i < 8; i++) await wheel(175, 75, 1);
  check('never past the range', await until(() => level() === 100), level());
  for (let i = 0; i < 12; i++) await wheel(175, 75, -1);
  check('…nor under it: a brightness stops at 5', await until(() => level() === 5), level());
  await session.setBrightness(50);
  await wheel(330, 30, 1);
  await wheel(280, 100, 1);
  await wheel(430, 70, 1);
  await sleep(100);
  check('over a key, the background, or a slider with nothing to set: nothing', level() === 50, level());
  logind.lock(true);
  await until(() => device.touchState() === 'locked');
  await wheel(30, 80, 1);
  logind.lock(false);
  await until(() => device.touchState() === 'ready');
  check('locked: nothing', level() === 50, level());
  decksAsleep.toggleAll({ mode: 'off' });
  await sleep(150);
  await wheel(30, 80, 1);
  check('asleep: nothing, and it stays asleep', level() === 50 && decksAsleep.allActive());
  decksAsleep.toggleAll({ mode: 'off' });
  await sleep(150);
  // A drag follows the finger to any level, never only to the step's; and the wheel waits for it.
  await says('Virtual-0', { ev: 'touch', contact: 9000, edge: 'down', x: 41 + 30, y: 29 + 80 });
  const seen = new Set();
  for (let i = 1; i <= 24; i++) {
    await says('Virtual-0', { ev: 'touch', contact: 9000, edge: 'move', x: 41 + 30, y: 29 + 80 - i });
    seen.add(level());
  }
  const held = level();
  await wheel(30, 80, 1);
  check('a drag is as smooth as it was: levels between the steps', seen.size > 10 && [...seen].some((v) => v % 5 !== 0), [...seen]);
  check('…and the wheel does nothing while it lasts', level() === held, [held, level()]);
  await says('Virtual-0', { ev: 'touch', contact: 9000, edge: 'up' });
  await session.setBrightness(100);
  await session.goToPage('one');
  await sleep(200);
}

console.log('its screen dark');
{
  // The driver reads through this same module, so each time it asks the kernel whether a screen is off is counted.
  let powerReads = 0;
  nodeFs.readFileSync = (file, ...rest) => {
    if (String(file).endsWith('/dpms')) powerReads++;
    return readFileSync(file, ...rest);
  };
  // The power of the monitor it stands on, and no other's.
  const pressed = async (at = point(0, 0)) => {
    const from = (await typed()).length;
    await click(at);
    return (await typed()).slice(from).join();
  };
  await sysfs.power('Virtual-0', 'On');
  await sysfs.power('Virtual-1', 'Off');
  check('the other monitor off: a click on a key presses it', (await pressed()) === 'TAP 30');
  await sysfs.power('Virtual-0', 'Off');
  await sysfs.power('Virtual-1', 'On');
  check('its own off: a click does nothing', (await pressed()) === '');
  check('…said as a click', logged.some((l) => /a click while its screen is off: ignored/.test(l)));
  decksAsleep.toggleAll({ mode: 'off' });
  await sleep(200);
  await click(point(0, 0));
  await click({ x: 29 + 12 + 77, y: point(0, 0).y });
  check('…nor wakes a deck asleep, on a key or between two', decksAsleep.allActive());
  const at = (await frames()).length;
  await says('Virtual-0', { ev: 'menu', x: 29 + 12 + 77, y: point(0, 0).y });
  await sleep(120);
  check('a right-click there shows no Turn off', device.offer === null && !(await frames()).slice(at).some((f) => f.type === 'I'));
  check('…and wakes nothing either', decksAsleep.allActive());
  decksAsleep.toggleAll({ mode: 'off' });
  await sleep(200);
  await session.goToPage('turn');
  await session.setBrightness(50);
  await sleep(200);
  const wheel = () => says('Virtual-0', { ev: 'wheel', x: 41 + 30, y: 29 + 80, notches: 1 });
  await wheel();
  await sleep(100);
  check('the wheel over a slider turns nothing', session.currentBrightness() === 50, session.currentBrightness());
  await sysfs.power('Virtual-0', 'On');
  await wheel();
  check('…and on again, it does', await until(() => session.currentBrightness() === 55), session.currentBrightness());
  await session.setBrightness(100);
  await session.goToPage('one');
  await sleep(200);
  check('…and a click presses', (await pressed()) === 'TAP 30');
  check('its screen asked about once at each of five clicks, two turns of the wheel and a right-click, and at no other time', powerReads === 8, powerReads);
  nodeFs.readFileSync = readFileSync;
  await sysfs.power('Virtual-0', null);
  await sysfs.power('Virtual-1', null);
}

const edit = async (virtual) => {
  config = validateConfig(configOf(virtual));
  await session.reconfigure(config.decks[KEY], config.profiles.p.layouts[KEY], {}, true);
  await sleep(100);
  const at = (await frames()).length;
  const listed = await driver.list();
  return { at, listed };
};
const starts = async () => (await frames()).filter((f) => f.type === 'start').length;

console.log('its name');
const { nameLook, nameLookOf, STRIP, TONES } = await load('name-strip.js');
const { LOGO_SMALL } = await load('logo.js');
check('the logo is the app\'s own small one', (await fs.readFile(path.join(REPO, 'assets/logo/deckhand-small.svg'), 'utf8')).includes(LOGO_SMALL));
check('light letters on black and on a dark photo, dark ones on white and on aluminium\'s grey', ['#000000', '#1d2a4a', '#4a4a4a'].every((c) => nameLookOf(c, 100).tone === 'light') && ['#ffffff', '#a8aab0', '#ffd60a'].every((c) => nameLookOf(c, 100).tone === 'dark'));
check('…an edge only where it is mixed, or shows what is behind', !nameLookOf('#000000', 100).edge && nameLookOf('#000000', 40).edge && nameLookOf('#000000', 0).tone === 'light' && nameLook(Buffer.concat([Buffer.alloc(400, 255), Buffer.from(Array(40).fill([0, 0, 0, 255]).flat())])).edge);
/** The letters' colours found in a deck's picture, in its strip: how many pixels of each, and where they begin and end. */
const letters = (g, tone, scale = 1) => {
  const n = parseInt(TONES[tone].slice(1), 16);
  const want = [n >> 16, (n >> 8) & 255, n & 255];
  const px = Buffer.from(g.rgba, 'base64');
  let count = 0;
  let [from, to] = [Infinity, -1];
  for (let y = Math.round((17 + 12) * scale); y < Math.round((17 + 12 + STRIP.height) * scale); y++)
    for (let x = Math.round(29 * scale); x < g.w - Math.round(29 * scale); x++) {
      const o = (y * g.w + x) * 4;
      if (want.some((v, i) => Math.abs(px[o + i] - v) > 6)) continue;
      count++;
      from = Math.min(from, x);
      to = Math.max(to, x);
    }
  return { count, from, to };
};
const groundAfter = async (at) => {
  await whole(at);
  await sleep(120);
  return (await frames()).slice(at).filter((f) => f.type === 'G').at(-1);
};
let name = '';
/** The deck's frame, its name and the label font changed in the config, as a reload brings them. */
const reframe = async (frame, { deck = 'Media bar', font, buttons } = {}) => {
  name = deck;
  config = validateConfig(configOf({ frame }, font ? { defaults: { labelFont: font } } : {}));
  config.decks[KEY].name = deck;
  if (buttons) config.profiles.p.layouts[KEY].pages.one.buttons = buttons;
  await session.reconfigure(config.decks[KEY], config.profiles.p.layouts[KEY], {}, true);
  await sleep(150);
  const at = (await frames()).length;
  await driver.list();
  return at;
};
{
  const said = states;
  let at = await reframe({ name: {} });
  let g = await groundAfter(at);
  const first = (await frames()).slice(at).find((f) => f.type === 'I');
  check('shown: the deck 36 taller, its keys the same size, 36 lower', g.h === 236 + 36 && g.w === 564 && first.w === 72 && first.y === 17 + 12 + 36, [g.w, g.h, first.y]);
  let seen = letters(g, 'light');
  check('…its letters light, at the left', seen.count > 100 && seen.from >= 29 + 16 && seen.from < 29 + 20 && seen.to < 29 + 140, seen);
  check('…which its state says, and tells', JSON.stringify(session.nameLook()) === '{"tone":"light","edge":false}' && states > said, [session.nameLook(), states - said]);
  const media = seen;
  at = await reframe({ name: { align: 'center' } });
  seen = letters(await groundAfter(at), 'light');
  check('…in the middle', Math.abs((seen.from + seen.to) / 2 - 282) <= 2, seen);
  at = await reframe({ name: { logo: true } });
  g = await groundAfter(at);
  seen = letters(g, 'light');
  check('…and after the logo', seen.from >= media.from + 30 && seen.from <= media.from + 32 && pixelOf(g, 29 + 12 + 4 + 12, 17 + 12 + 2).join() === '26,30,56,255', [seen, pixelOf(g, 57, 31)]);
  at = await reframe({ name: {} }, { deck: 'A name that is far too long for a deck of this size, and then some more of it' });
  seen = letters(await groundAfter(at), 'light');
  check('a name too long for it is cut, inside the deck', seen.to <= 29 + 506 - 16 && seen.to > 29 + 400, seen);
  at = await reframe({ name: {} }, { deck: 'Media bar', font: 'monospace' });
  seen = letters(await groundAfter(at), 'light');
  check('in the label font', seen.count > 0 && seen.count !== media.count, [seen, media]);
  await session.goToPage('faint');
  await sleep(200);
  check('on a page that shows what is behind: an edge round them', session.nameLook()?.edge === true, session.nameLook());
  // The look is the background's, drawn after the page change was told: told again once it is known.
  await session.goToPage('one');
  await sleep(200);
  process.env.DECKHAND_TEST_GROUND_DELAY = '564x272:250';
  const going = session.goToPage('clear');
  await sleep(150);
  const before = states;
  const was = session.nameLook()?.edge;
  await going;
  await sleep(400);
  delete process.env.DECKHAND_TEST_GROUND_DELAY;
  check('told again when it changes', was === false && session.nameLook()?.edge === true && states > before, [was, session.nameLook(), states - before]);
  await session.goToPage('one');
  await sleep(200);
  decksAsleep.toggleAll({ mode: 'off' });
  await sleep(200);
  decksAsleep.toggleAll({ mode: 'off' });
  await sleep(200);
  await session.goToPage('clear');
  await sleep(200);
  await session.goToPage('one');
  await sleep(200);
  decksAsleep.toggleAll({ mode: 'off' });
  await sleep(200);
  decksAsleep.toggleAll({ mode: 'off' });
  await sleep(200);
  check('known still after a sleep, whose picture is not drawn again', session.nameLook()?.tone === 'light', session.nameLook());
  at = await reframe({});
  await groundAfter(at);
  check('not shown: as it was, and nothing said of it', session.nameLook() === undefined);
  at = await reframe({}, { deck: 'Other' });
  await sleep(200);
  check('a name nobody sees changed: nothing drawn for it', !(await frames()).slice(at).some((f) => f.type === 'G'), shape((await frames()).slice(at)));
}

console.log('empty keys hidden');
{
  const clear = (list) => list.filter((f) => f.type === 'I').map((f) => Buffer.from(f.rgba, 'base64').every((v) => v === 0));
  let at = await reframe({ hideEmpty: true });
  await whole(at);
  await sleep(150);
  let keys = clear((await frames()).slice(at));
  check('the two with something on them are drawn, the ten others clear', keys.length === 12 && keys.slice(0, 2).every((c) => !c) && keys.slice(2).every(Boolean), keys);
  at = (await frames()).length;
  decksAsleep.toggleAll({ mode: 'off' });
  let g = await groundAfter(at);
  const keyAt = (column, row) => pixelOf(g, point(column, row).x, point(column, row).y).join();
  check('asleep too: only those two in the dark shape', keyAt(0, 0) === '10,11,17,255' && keyAt(1, 0) === '10,11,17,255' && keyAt(2, 0) === '5,6,9,255' && keyAt(5, 1) === '5,6,9,255', [keyAt(0, 0), keyAt(2, 0)]);
  // A page shown while it is asleep: which of its keys are empty is known only once they are drawn.
  at = (await frames()).length;
  await session.goToPage('label');
  g = await groundAfter(at);
  check('…and on a page it is shown while asleep', keyAt(0, 0) === '10,11,17,255' && keyAt(1, 0) === '5,6,9,255', [keyAt(0, 0), keyAt(1, 0)]);
  await session.goToPage('one');
  decksAsleep.toggleAll({ mode: 'off' });
  await sleep(250);
  at = (await frames()).length;
  await click(point(3, 0));
  check('touched, it is still not there', clear((await frames()).slice(at)).every(Boolean), clear((await frames()).slice(at)));
  at = (await frames()).length;
  await session.setPreview('k4', { background: '#00c000' });
  await sleep(100);
  check('one given something is drawn, as a preview is', clear((await frames()).slice(at)).join() === 'false');
  await session.clearPreview('k4').catch(() => {});
  await session.goToPage('under');
  await sleep(200);
  presses = (await typed()).length;
  await click(point(0, 0));
  check('one hidden lies over nothing: the key seen through it is pressed', (await typed()).length === presses + 1, (await typed()).slice(presses));
  await session.setBrightness(50);
  await says('Virtual-0', { ev: 'wheel', x: 41 + 130, y: 29 + 30, notches: 1 });
  check('…and the slider turned by the wheel', await until(() => session.currentBrightness() === 55), session.currentBrightness());
  await session.setBrightness(100);
  await session.goToPage('one');
  await sleep(200);
  {
    // Resized again and again, what is kept to leave a key out is for the size it has now.
    const { place } = config.decks[KEY].virtual;
    for (let i = 1; i <= 6; i++) {
      config.decks[KEY].virtual.place = { ...place, size: { width: 482 + 12 * i, height: 154 + 4 * i } };
      const n = (await frames()).length;
      await driver.list();
      await whole(n);
    }
    check('its picture of nothing is not kept for sizes it no longer has', device.blanks.size === 1, device.blanks.size);
    config.decks[KEY].virtual.place = place;
  }
  at = await reframe({});
  await whole(at);
  await sleep(150);
  keys = clear((await frames()).slice(at));
  check('not hidden any more: all twelve', keys.length === 12 && keys.every((c) => !c), keys);
}

console.log('a right-click');
{
  const power = await load('services/virtual-power.js');
  power.setKnownDecks(() => new Set([KEY]));
  const menu = (at) => says('Virtual-0', { ev: 'menu', ...at });
  const images = async (from) => (await frames()).slice(from).filter((f) => f.type === 'I');
  const shownAt = async (from) => (await until(async () => (await images(from)).length > 0)) && (await images(from)).at(-1);
  await fs.writeFile(INPUT_LOG, '');
  const middle = { x: 29 + 12 + 77, y: point(0, 0).y };
  let at = (await frames()).length;
  await menu(middle);
  let off = await shownAt(at);
  check('Turn off is shown beside it, presses nothing', off?.w === 86 && off.h === 36 && off.x === middle.x + 2 && off.y === middle.y + 2 && (await typed()).length === 0, off && [off.x, off.y, off.w, off.h]);
  const pixel = (f, x, y) => [...Buffer.from(f.rgba, 'base64').subarray((y * f.w + x) * 4, (y * f.w + x) * 4 + 4)];
  check('…over the key that is under it', pixel(off, 12, 18).join() === '22,25,44,255', pixel(off, 12, 18));
  // The key under it, drawn again meanwhile, is drawn with it.
  at = (await frames()).length;
  await session.setPreview('k2', { background: '#00c000' });
  await sleep(100);
  const under = (await images(at)).at(-1);
  check('a key drawn again meanwhile does not cover it', pixel(under, off.x - under.x + 12, off.y - under.y + 18).join() === '22,25,44,255' && pixel(under, 6, 20).join() === '0,192,0,255', [pixel(under, 6, 20)]);
  at = (await frames()).length;
  await click(point(0, 0));
  const back = (await images(at)).at(-1);
  // Nothing drawn since the click is Turn off left where it was: a failure, not a stop.
  check('a click anywhere else puts it away, and presses nothing', back !== undefined && back.w === 86 && back.x === off.x && pixel(back, 2, 18)[3] === 0 && pixel(back, 12, 18).join() === '0,192,0,255' && (await typed()).length === 0, back === undefined ? ['nothing drawn', await typed()] : [back.w, pixel(back, 2, 18), pixel(back, 12, 18), await typed()]);
  await session.clearPreview('k2').catch(() => {});
  await click(point(0, 0));
  check('…and the next one is a press again', (await typed()).length === 1);
  at = (await frames()).length;
  await menu({ x: 29 + 505, y: 17 + 177 });
  off = await shownAt(at);
  check('at the deck\'s corner, it is whole on the deck', off.x + off.w === 29 + 506 && off.y + off.h === 17 + 178, [off.x, off.y]);
  at = (await frames()).length;
  check('it goes by itself', await until(async () => (await images(at)).some((f) => f.w === 86), 2000));
  // Moved by two more right-clicks while the helper is busy with another picture: the places it was are drawn without it all the same.
  await session.goToPage('one');
  await sleep(200);
  {
    const slow = await frames();
    const pid = slow.filter((f) => f.type === 'start' && f.place).at(-1).pid;
    process.kill(pid, 'SIGSTOP');
    const at = slow.length;
    void session.setPreview('k9', { background: '#00c000' });
    await sleep(60);
    await device.offerOff(middle.x, middle.y);
    await device.offerOff(middle.x + 100, middle.y + 30);
    await device.offerOff(middle.x + 200, middle.y + 60);
    await sleep(60);
    process.kill(pid, 'SIGCONT');
    await sleep(250);
    const here = (await images(at)).filter((f) => f.w === 86).map((f) => [f.x, f.y]);
    check('moved while another picture was on its way: gone from everywhere it was', [0, 1, 2].every((i) => here.some(([x, y]) => x === middle.x + 2 + 100 * i && y === middle.y + 2 + 30 * i)), here);
    await click(point(0, 0));
    await session.clearPreview('k9').catch(() => {});
  }
  await menu(middle);
  await sleep(80);
  await session.goToPage('label');
  await sleep(200);
  check('a page alike but for its keys puts it away too', device.offer === null && (await images(0)).filter((f) => f.w === 86).slice(-1).every((f) => pixel(f, 12, 18).join() !== '22,25,44,255'), [device.offer === null, (await images(0)).slice(-16).map((f) => f.w)]);
  await session.goToPage('one');
  await sleep(200);
  await menu(middle);
  await sleep(80);
  await session.goToPage('two');
  await sleep(200);
  check('a page change puts it away', (await images((await frames()).findLastIndex((f) => f.type === 'G'))).every((f) => f.w !== 86));
  await session.goToPage('one');
  await sleep(200);
  logind.lock(true);
  await until(() => device.touchState() === 'locked');
  at = (await frames()).length;
  await menu(middle);
  await sleep(120);
  check('locked: not shown', (await images(at)).length === 0);
  logind.lock(false);
  await until(() => device.touchState() === 'ready');
  decksAsleep.toggleAll({ mode: 'off' });
  await sleep(200);
  at = (await frames()).length;
  await menu(middle);
  check('asleep: it wakes, with it shown', await until(async () => !decksAsleep.allActive() && (await images(at)).some((f) => f.w === 86)));
  decksAsleep.toggleAll({ mode: 'off' });
  await sleep(150);
  await click(middle);
  check('put to sleep with it shown: the next click wakes, as any does', decksAsleep.allActive() === false);
  await sleep(200);
  at = (await frames()).length;
  await menu(middle);
  await shownAt(at);
  // Pressed, and let go off it: a button is let go of that way.
  off = (await images(at)).find((f) => f.w === 86);
  const on = { x: off.x + 20, y: off.y + 18 };
  await says('Virtual-0', { ev: 'touch', contact: 9000, edge: 'down', ...on }, { ev: 'touch', contact: 9000, edge: 'move', x: on.x - 90, y: on.y }, { ev: 'touch', contact: 9000, edge: 'up' });
  check('pressed and let go beside it: nothing', !power.isOff(KEY));
  at = (await frames()).length;
  await menu(middle);
  await shownAt(at);
  await sysfs.power('Virtual-0', 'Off');
  const shown = device.offer;
  await click({ x: middle.x + 20, y: middle.y + 20 });
  check('its screen dark with it shown: a click on it does nothing, and leaves it there', shown !== null && device.offer === shown && !power.isOff(KEY), [shown !== null, device.offer === shown, power.isOff(KEY)]);
  await menu(point(0, 0));
  check('…and so does a right-click elsewhere', shown !== null && device.offer === shown, [shown !== null, device.offer === shown]);
  await sysfs.power('Virtual-0', null);
  at = (await frames()).length;
  await menu(middle);
  await shownAt(at);
  logged.length = 0;
  await click({ x: middle.x + 20, y: middle.y + 20 });
  check('pressed: the deck is off, and left out of the next scan', power.isOff(KEY) && (await driver.list()).length === 0 && logged.some((l) => /turned off by its own button/.test(l)), logged);
  check('every one that is on turned off at once: none is', power.allOff().length === 0);
  power.setPower(KEY, true);
  check('…and one, once it is back on', power.allOff().join() === KEY);
  power.setPower(KEY, true);
  await session.close();
  await attach();
  await sleep(300);
  at = (await frames()).length;
  await menu(middle);
  await shownAt(at);
  await says('Virtual-0', { ev: 'touch', contact: 9001, edge: 'down', x: middle.x + 20, y: middle.y + 20 });
  await sysfs.power('Virtual-0', 'Off');
  await says('Virtual-0', { ev: 'touch', contact: 9001, edge: 'up' });
  check('pressed with its screen on, let go in the dark: the deck is off all the same', power.isOff(KEY));
  await sysfs.power('Virtual-0', null);
  power.setPower(KEY, true);
  await session.close();
  await attach();
  await sleep(300);
}

console.log('moved, resized, its frame changed, while shown');
let before = await starts();
let { at } = await edit({ place: { ...PLACE, corner: 'top-left', offset: { x: 100, y: 0 } } });
await sleep(300);
check('moved: told its place, nothing drawn again, the same helper', shape((await frames()).slice(at)) === 'P' && (await starts()) === before, shape((await frames()).slice(at)));
({ at } = await edit({ place: PLACE, frame: { border: { width: 3, color: '#ff0000' } } }));
await whole(at);
all = (await frames()).slice(at);
check('its border changed: drawn again', /^P H1 B K G I H0$/.test(shape(all)) && pixelOf(all.find((f) => f.type === 'G'), 282, 19).join() === '255,0,0,255', shape(all));
({ at } = await edit({ place: { ...PLACE, size: { width: 964, height: 308 } } }));
await whole(at);
all = (await frames()).slice(at);
check('twice the size: the keys twice as large, in one go', /^P H1 B K G I H0$/.test(shape(all)) && all.filter((f) => f.type === 'I').every((f) => f.w === 144), [shape(all), all.find((f) => f.type === 'I')?.w]);
await fs.writeFile(SCALE_FILE, '1.25');
({ at } = await edit({ place: PLACE }));
await whole(at);
all = (await frames()).slice(at);
check('its screen at 125%: every face drawn at 90 pixels', all.filter((f) => f.type === 'I').length === 12 && all.filter((f) => f.type === 'I').every((f) => f.w === 90), [shape(all), all.find((f) => f.type === 'I')?.w]);
{
  // The padding takes what the page gives up, so the outside, and the helper's picture, are the size they were.
  const { at } = await edit({ place: { ...PLACE, size: { width: 474, height: 146 } }, frame: { padding: 16 } });
  await whole(at);
  await sleep(150);
  const first = (await frames()).slice(at).find((f) => f.type === 'I');
  const { place, frame: padded } = config.decks[KEY].virtual;
  const now = placedGeometry(geometryOfPanel(remakeGrid(grid(6, 2), place.size), 'D'), place, frameOf(padded), { width: 705, height: 295, scale: 1.25 }).keys[0];
  check('its padding changed and its page with it, the outside the same: its keys are where they now belong', first?.x === now.x && first.w === now.w && now.w < 90, [first?.x, first?.w, now.x, now.w, shape((await frames()).slice(at))]);
  const back = await edit({ place: PLACE });
  await whole(back.at);
}
{
  // The label and the outline are in the page's units, so on a screen at 200% they are twice the pixels.
  const faceAt = async (scale) => {
    await fs.writeFile(SCALE_FILE, String(scale));
    const { at } = await edit({ place: { ...PLACE, offset: { x: 24, y: scale } }, frame: { padding: 12 + scale } });
    await whole(at);
    const n = (await frames()).length;
    await session.goToPage('label');
    await until(async () => (await frames()).slice(n).some((f) => f.type === 'I' && f.w === 72 * scale));
    await sleep(150);
    const f = (await frames()).slice(n).find((f) => f.type === 'I');
    await session.goToPage('one');
    await sleep(150);
    const px = Buffer.from(f.rgba, 'base64');
    const red = (x, y) => px[(y * f.w + x) * 4];
    let tall = 0;
    for (let y = Math.floor(f.h / 2); y < f.h - 4 * scale; y++) if (Array.from({ length: f.w - 16 * scale }, (_, x) => red(x + 8 * scale, y)).some((v) => v > 200)) tall++;
    let edge = 0;
    while (red(edge, f.h / 2) > 30) edge++;
    return { tall, edge };
  };
  const one = await faceAt(1);
  const two = await faceAt(2);
  // What the editor draws a texture by: one of the screen's pixels, told as it changes.
  const before = states;
  await fs.writeFile(SCALE_FILE, '1.25');
  process.kill((await frames()).filter((f) => f.type === 'start').at(-1).pid, 'SIGUSR1');
  await until(() => session.pixelScale() === 1.25);
  check("its screen's scaling is in its state, and a change of it says so", session.pixelScale() === 1.25 && states > before, [session.pixelScale(), states - before]);
  await fs.writeFile(SCALE_FILE, '2');
  process.kill((await frames()).filter((f) => f.type === 'start').at(-1).pid, 'SIGUSR1');
  await until(() => session.pixelScale() === 2);
  check('its labels and outlines are drawn in proportion at 200%', one.tall >= 8 && Math.abs(two.tall - 2 * one.tall) <= 2 && one.edge === 1 && two.edge === 2, { one, two });
}
await fs.writeFile(SCALE_FILE, '');
{
  // The screen's scaling changes while a slow face is still being drawn for the old one — a preview of a large image,
  // taken back at once: that face is of no use, and handed on at the wrong size it would stop every face after it.
  const sharp = (await import('sharp')).default;
  const large = path.join(TMP, 'large.jpg');
  await sharp({ create: { width: 4000, height: 4000, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).jpeg({ quality: 50 }).toFile(large);
  check('(a large image, within the limits)', (await fs.stat(large)).size < 10_000_000, (await fs.stat(large)).size);
  const helper = (await frames()).filter((f) => f.type === 'start').at(-1).pid;
  logged.length = 0;
  const slow = session.setPreview('k9', { icon: large }).catch(() => undefined);
  await sleep(5);
  void session.clearPreview('k9');
  await fs.writeFile(SCALE_FILE, '1.25');
  process.kill(helper, 'SIGUSR1');
  await slow;
  await sleep(300);
  const n = (await frames()).length;
  await session.goToPage('two');
  await whole(n);
  const after = (await frames()).slice(n).filter((f) => f.type === 'I');
  check('its scaling changed while a slow face was being drawn: that face is dropped, and it still draws', after.length === 3 && !logged.some((l) => /bytes|failed/.test(l)), [after.length, logged.filter((l) => /bytes|failed/.test(l)).slice(0, 2)]);
  await session.goToPage('one');
  await sleep(200);
}
await fs.writeFile(SCALE_FILE, '');

console.log('its screen');
{
  before = await starts();
  const page = session.currentPage();
  const { at: from1, listed } = await edit({ output: 'Virtual-1', place: { ...PLACE, screen: B } });
  await whole(from1);
  all = (await frames()).slice(from1);
  check('on another screen in the config: the same helper makes its surface there, and draws it whole', listed.length === 1 && (await starts()) === before && all.some((f) => f.type === 'W' && f.output === 'Virtual-1') && /H1 B K G I H0$/.test(shape(all)), shape(all));
  check('…still on its page, and said to be there', session.currentPage() === page && device.output() === 'Virtual-1', device.output());
  {
    // The same helper, still heard where it started: what counts is the screen the deck is on now.
    await session.goToPage('one');
    await sleep(200);
    const pressed = async () => {
      const from = (await typed()).length;
      await click(point(0, 0));
      return (await typed()).slice(from).join();
    };
    await sysfs.power('Virtual-0', 'Off');
    await sysfs.power('Virtual-1', 'On');
    check('…the screen it left dark: a click presses', (await pressed()) === 'TAP 30');
    await sysfs.power('Virtual-0', 'On');
    await sysfs.power('Virtual-1', 'Off');
    check('…the one it is on dark: nothing', (await pressed()) === '');
    await sysfs.power('Virtual-0', null);
    await sysfs.power('Virtual-1', null);
  }
  await sysfs.plug('Virtual-1', 'disconnected');
  check('its screen unplugged: not listed, like an unplugged deck', (await driver.list()).length === 0);
  await session.close();
  await sysfs.plug('Virtual-1', 'connected', monitor('0002', 'Screen B'), ['1920x1080']);
  check('…and back with it', (await attach()) && (await driver.list()).length === 1);
  await session.close();
}
console.log('two on one screen');
{
  // The compositor puts what was shown last on top: the config's order is kept even when the first is slower to draw.
  const two = configOf({ place: { ...PLACE, screen: A }, output: 'Virtual-0' });
  two.decks.second = structuredClone(two.decks[KEY]);
  two.profiles.p.layouts.second = structuredClone(two.profiles.p.layouts[KEY]);
  const both = validateConfig(two);
  const other = createVirtualDriver(() => both);
  from = (await frames()).length;
  process.env.DECKHAND_TEST_GROUND_DELAY = '564x236:400';
  const opened = [];
  for (const found of await other.list()) {
    const dev = await found.open();
    const s = new DeckSession(dev, { serial: found.id, hardware: {}, layout: both.profiles.p.layouts[found.id], defaults: {}, switchProfile: async () => {}, failures: new KeyFailures(), profileOf: () => 'p' });
    await s.start();
    opened.push(s);
  }
  delete process.env.DECKHAND_TEST_GROUND_DELAY;
  const order = (await frames()).slice(from).filter((f) => f.type === 'start' || f.type === 'G').map((f) => f.type);
  check('both are shown on it, the second started once the first is there', opened.length === 2 && order.slice(0, 3).join() === 'start,G,start', order);
  for (const s of opened) await s.close();
}
console.log('told of the lock');
{
  /** What the helper is told of a lock, and of its end: opened before one, and in the middle of another. */
  const told = async (surface) => {
    await fs.writeFile(SURFACE_FILE, `${surface}\n`);
    const at = (await frames()).length;
    const locks = async () => (await frames()).slice(at).filter((f) => f.type === 'L').map((f) => Number(f.on)).join('');
    await attach();
    logind.lock(true);
    await until(() => device.touchState() === 'locked');
    await sleep(100);
    const during = await locks();
    logind.lock(false);
    await until(() => device.touchState() === 'ready');
    await sleep(100);
    const after = await locks();
    await session.close();
    logind.lock(true);
    await sleep(100);
    await attach();
    await sleep(100);
    const started = await locks();
    logind.lock(false);
    await until(() => device.touchState() === 'ready');
    await session.close();
    await fs.rm(SURFACE_FILE);
    return [during, after, started];
  };
  const x11 = await told('x11-window');
  check('through X11: that it is locked, that it is no longer, and as it starts in a locked session', x11.join() === '1,10,101', x11);
  const layer = await told('layer-shell');
  check('on any other desktop: nothing', layer.join() === ',,', layer);
}
console.log('a desktop that cannot place one');
await useHelper(`FAKE_PANEL_FAIL=unplaceable ${FAKE}`);
{
  const other = createVirtualDriver(() => config);
  const [found] = await other.list();
  logged.length = 0;
  before = await starts();
  check('not opened, and said why', (await found.open()) === null && logged.filter((l) => /cannot place a deck/.test(l)).length === 1, logged);
  check('not tried again', (await other.list()).length === 0 && (await starts()) === before + 1);
}

// ---------------------------------------------------------------------------
const which = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0;
const HELPER = path.join(REPO, 'panel/deckhand-panel');
let stopKwin = async () => {};
if (!which('kwin_wayland') || !which('kscreen-doctor') || !existsSync(HELPER)) {
  console.log(`the real helper: skipped — ${existsSync(HELPER) ? 'no kwin_wayland or kscreen-doctor on this machine' : 'no helper built (make -C panel)'}`);
} else {
  console.log('the real helper, on a screen at 125%');
  const { fakePointer } = await import('./test/fake-pointer.mjs');
  const SOCKET = `dh-placed-${process.pid}`;
  const env = { ...process.env, KWIN_WAYLAND_NO_PERMISSION_CHECKS: '1', ...Object.fromEntries(['CONFIG', 'DATA', 'STATE', 'CACHE'].map((k) => [`XDG_${k}_HOME`, path.join(TMP, `kwin-${k}`)])) };
  delete env.WAYLAND_DISPLAY;
  delete env.DISPLAY;
  const kwin = spawn('kwin_wayland', ['--virtual', '--socket', SOCKET, '--width', '1920', '--height', '1080', '--no-lockscreen'], { env: { ...env, QT_QPA_PLATFORM: 'offscreen' }, stdio: 'ignore', detached: true });
  const gone = new Promise((resolve) => kwin.on('exit', resolve));
  stopKwin = async () => {
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      try {
        process.kill(-kwin.pid, signal);
      } catch {}
      if (await Promise.race([gone.then(() => true), sleep(5000).then(() => false)])) return;
    }
  };
  try {
    const socketPath = path.join(process.env.XDG_RUNTIME_DIR, SOCKET);
    check('a headless KWin', await until(() => existsSync(socketPath), 10000));
    await sleep(500);
    const desk = { ...env, WAYLAND_DISPLAY: SOCKET, QT_QPA_PLATFORM: 'wayland', KSCREEN_BACKEND: 'kwayland' };
    execFileSync('kscreen-doctor', ['output.Virtual-0.scale.1.25'], { env: desk, stdio: 'ignore', timeout: 20000 });
    await sleep(500);
    const pointer = await fakePointer(socketPath);
    const PRESENTS = path.join(TMP, 'presents.log');
    const SHOT = path.join(TMP, 'shot.ppm');
    const PID = path.join(TMP, 'helper.pid');
    const SAID = path.join(TMP, 'said.log');
    /** What a helper by itself says first, or first of a kind; one that dies without a word, or says none, is not waited for. */
    const firstWord = (proc, kind = '') => Promise.race([
      new Promise((resolve) => proc.stdout.on('data', (chunk) => chunk.toString().split('\n').forEach((line) => line !== '' && line.includes(kind) && resolve(line)))),
      new Promise((resolve) => proc.once('exit', (code, signal) => setTimeout(() => resolve(`it ended, ${signal ?? code}, saying nothing`), 200))),
      sleep(8000).then(() => 'nothing said'),
    ]);
    // The helper itself, its frames logged, what it says kept, and its picture written when it quits.
    await useHelper(`echo $$ > '${PID}'\nWAYLAND_DISPLAY='${SOCKET}' '${HELPER}' "$@" --present-log '${PRESENTS}' --dump '${SHOT}' | tee -a '${SAID}'`);
    const said = async () => (await linesOf(SAID)).map((l) => JSON.parse(l));
    if (which('Xwayland')) {
      // X11 is there for the asking on KDE too: an X server of its own on this KWin, which a window shown there would crash, having no window manager.
      const display = 90 + (process.pid % 100);
      const server = spawn('Xwayland', [`:${display}`, '-rootless', '-noreset', '-ac'], { env: desk, stdio: 'ignore' });
      check('an X server on it', await until(() => existsSync(`/tmp/.X11-unix/X${display}`)));
      for (const [what, args] of [['placed', ['--place', 'top-left,3,0,333,98,0,0,0,0,0,1']], ['over its whole screen', []], ['decks are placed on', ['--overlay', '--keyboard']]]) {
        const alone = spawn(HELPER, ['--output', 'Virtual-0', ...args], { env: { ...desk, DISPLAY: `:${display}` }, stdio: ['pipe', 'pipe', 'inherit'] });
        const line = await firstWord(alone, '"ready"');
        const loaded = alone.exitCode === null && alone.signalCode === null ? readFileSync(`/proc/${alone.pid}/maps`, 'utf8') : '';
        check(`with X11 there, one ${what} is a layer surface all the same, and no X11 library is loaded`, /"surface":"layer-shell"/.test(line) && !/"pixels"/.test(line) && !/libX|libxcb/.test(loaded), line);
        alone.stdin.on('error', () => undefined);
        alone.stdin.end();
        if (alone.exitCode === null && alone.signalCode === null) await new Promise((resolve) => alone.once('exit', resolve));
      }
      server.kill();
    }
    {
      // A surface is always a whole number of the screen's pixels, or KWin stretches it: at 125%, of 5 to every 4 units.
      const sizes = [];
      for (const place of ['bottom-right,24,24,505,177,29,17,29,41,16,1', 'top-left,3,0,333,98,0,0,0,0,0,1', 'top-right,0,0,250,101,29,17,29,41,0,0']) {
        const alone = spawn(HELPER, ['--output', 'Virtual-0', '--place', place, '--dump', SHOT], { env: desk, stdio: ['pipe', 'pipe', 'inherit'] });
        const said = await firstWord(alone);
        if (!said.startsWith('{')) throw new Error(`the helper alone: ${said}`);
        alone.stdin.end();
        await new Promise((resolve) => alone.once('exit', resolve));
        sizes.push((await fs.readFile(SHOT)).subarray(0, 20).toString('latin1').match(/^P6\n(\d+) (\d+)/).slice(1).map(Number));
      }
      check('every size of deck is shown on a surface of whole pixels', sizes.flat().every((n) => n % 5 === 0) && sizes[1][0] >= 333 * 1.25, sizes);
      const bad = spawnSync(HELPER, ['--output', 'Virtual-0', '--place', 'bottom-right,24,24,505'], { env: desk });
      check('a place that is not one is refused', bad.status === 2 && /bad place/.test(bad.stderr.toString()), bad.status);
    }
    {
      // What decks are placed on (src/drivers/placing.ts), by itself: it has the keyboard while it is up, and its pictures are where they are put, at the screen's own pixels.
      const { arrangeFrame, dimFrame, quitFrame, spriteFrameParts } = await load('drivers/panel-frames.js');
      const over = spawn(HELPER, ['--output', 'Virtual-0', '--overlay', '--keyboard', '--dump', SHOT], { env: desk, stdio: ['pipe', 'pipe', 'inherit'] });
      const words = [];
      over.stdout.on('data', (chunk) => words.push(...chunk.toString().split('\n').filter(Boolean)));
      await until(() => words.some((w) => w.includes('"ready"')));
      over.stdin.write(dimFrame([6, 8, 18], 140));
      for (const part of spriteFrameParts(1, 40, 30, Buffer.alloc(40 * 30 * 4, Buffer.from([255, 0, 0, 255])))) over.stdin.write(part);
      over.stdin.write(arrangeFrame([{ id: 1, x: 101, y: 53, w: 40, h: 30 }]));
      await sleep(400);
      for (const pressed of [true, false]) await pointer.key(1, pressed);
      check('the overlay decks are placed on hears Esc', await until(() => words.some((w) => w.includes('"esc"')), 3000), words);
      over.stdin.write(quitFrame());
      await new Promise((resolve) => (over.exitCode !== null ? resolve() : over.once('exit', resolve)));
      const ppm = await fs.readFile(SHOT);
      const [head, width] = ppm.subarray(0, 40).toString('latin1').match(/^P6\n(\d+) \d+\n\d+\n/);
      const red = (x, y) => ppm.subarray(head.length + (y * width + x) * 3).subarray(0, 3).equals(Buffer.from([255, 0, 0]));
      check('…with a picture just where it is put', red(101, 53) && red(140, 82) && !red(100, 53) && !red(101, 52) && !red(141, 82) && !red(140, 83), [red(101, 53), red(140, 82), red(100, 53), red(101, 52), red(141, 82), red(140, 83)]);
    }
    config = validateConfig(configOf({}, {}));
    const red = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i + 1}`, { background: '#ff0000' }]));
    const green = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i + 1}`, { background: '#00ff00' }]));
    red.k1 = { background: '#ff0000', action: { type: 'hotkey', keys: 'a' } };
    config.profiles.p.layouts[KEY].pages = {
      red: { panel: grid(6, 2), background: { color: '#400000' }, buttons: red },
      green: { panel: grid(6, 2), background: { color: '#004000' }, buttons: green },
      clear: { panel: grid(6, 2), background: { opacity: 0 }, buttons: {} },
      faint: { panel: grid(6, 2), background: { opacity: 5 }, buttons: {} },
      // The red page's own background and grid, with green keys.
      alike: { panel: grid(6, 2), background: { color: '#400000' }, buttons: green },
      fingers: { panel: grid(6, 2), buttons: { k1: { action: { type: 'hotkey', keys: 'a' } }, k2: { action: { type: 'keyHold', keys: 'b', state: 'down' }, onRelease: { type: 'keyHold', keys: 'b', state: 'up' } } } },
      slider: { panel: { size: PLACE.size, preset: 'free', controls: [{ id: 's', x: 0, y: 0, w: 60, h: 154, kind: 'slider' }] }, buttons: { s: { action: { type: 'brightness' } } } },
    };
    config.profiles.p.layouts[KEY].startPage = 'red';
    check('attached', await attach());
    await sleep(600);
    const ready = (await said()).filter((e) => e.ev === 'ready');
    check('its picture at the screen\'s real pixels, right the first time', ready.length === 1 && ready[0].scale === 1.25 && ready[0].width === 705 && ready[0].height === 295, ready);
    // The screen is 1536 × 864 of its own units; the deck's outside is 24 in from the bottom right.
    const left = 1536 - 24 - 506;
    const top = 864 - 24 - 178;
    const contacts = async () => (await said()).filter((e) => e.ev === 'touch');
    const during = async (fn) => {
      const n = (await contacts()).length;
      await fn();
      await sleep(120);
      return (await contacts()).slice(n);
    };
    const key = { x: left + 12 + 36, y: top + 12 + 36 };
    presses = (await typed()).length;
    let got = await during(() => pointer.click(key.x, key.y));
    check('a click is told at the pixel it was on, down and up', got.length === 2 && got[0].edge === 'down' && Math.abs(got[0].x - (29 + 48) * 1.25) <= 1.5 && Math.abs(got[0].y - (17 + 48) * 1.25) <= 1.5 && got[1].edge === 'up', got);
    check('…and presses its key', (await typed()).length === presses + 1);
    got = await during(() => pointer.tap(key.x, key.y));
    check('a finger presses it too', got.map((e) => e.edge).join() === 'down,up' && (await typed()).length === presses + 2, got);
    got = await during(async () => {
      await pointer.click(key.x, key.y, 0x111);
      await pointer.click(key.x, key.y, 0x112);
    });
    check('the right and middle buttons are no press', got.length === 0, got);
    const menus = (await said()).filter((e) => e.ev === 'menu');
    check('…the right one told by itself, at its pixel', menus.length === 1 && Math.abs(menus[0].x - (29 + 48) * 1.25) <= 1.5 && Math.abs(menus[0].y - (17 + 48) * 1.25) <= 1.5, menus);
    await sleep(800);
    got = await during(async () => {
      await pointer.click(left + 1.5, top + 1.5);
      await pointer.click(left - 10, top + 90);
      await pointer.click(left + 250, top + 178 + 12);
    });
    check('a click on a clear corner or on the shadow is not the deck\'s', got.length === 0, got);
    got = await during(() => pointer.click(left + 12 + 77, key.y));
    check('one on the background between keys is, and stops there', got.length === 2, got);
    await session.goToPage('clear');
    await sleep(300);
    got = await during(() => pointer.click(left + 12 + 77, key.y));
    check('a background at 0%: a click between keys is not the deck\'s', got.length === 0, got);
    got = await during(async () => {
      await pointer.click(key.x, key.y);
      await pointer.click(left + 250, top + 0.3);
    });
    check('…one on an empty key, or on the border, is', got.length === 4, got);
    await session.goToPage('faint');
    await sleep(300);
    got = await during(() => pointer.click(left + 12 + 77, key.y));
    check('a background at 5% stops it', got.length === 2, got);

    {
      await session.goToPage('fingers');
      await sleep(300);
      const hold = { x: key.x + 82, y: key.y };
      const beside = { x: left - 60, y: top + 60 };
      const since = async (fn) => {
        const n = (await typed()).length;
        await fn();
        await sleep(150);
        return (await typed()).slice(n).map((e) => e.split(' ')[0]).join();
      };
      let held;
      const whole = await since(async () => {
        held = await since(() => pointer.touch(1, hold.x, hold.y));
        await sleep(300);
        await pointer.lift(1);
      });
      check('a key held by a finger is held until it lifts', held === 'DOWN' && whole === 'DOWN,UP', [held, whole]);
      const two = await since(async () => {
        await pointer.touch(1, hold.x, hold.y);
        await pointer.tap(key.x, key.y, 2);
        await pointer.lift(1);
      });
      check('two fingers at once: one key tapped while another is held', two === 'DOWN,TAP,UP', two);
      got = await during(() => pointer.tap(beside.x, beside.y));
      check('a finger beside the deck is not the deck\'s', got.length === 0, got);
      got = await during(async () => {
        await pointer.touch(1, hold.x, hold.y);
        await pointer.tap(beside.x, beside.y, 2);
        await pointer.lift(1);
      });
      check('…nor when another is down on it', got.length === 2 && got[0].contact === got[1].contact, got);
      const locked = await since(async () => {
        await pointer.touch(1, hold.x, hold.y);
        await sleep(100);
        logind.lock(true);
        await sleep(200);
        await pointer.lift(1);
        await pointer.tap(key.x, key.y);
      });
      check('a lock lets go of what a finger holds, and the next finger does nothing', locked === 'DOWN,UP', locked);
      logind.lock(false);
      await sleep(200);
      check('…until it is unlocked', (await since(() => pointer.tap(key.x, key.y))) === 'TAP');
    }

    await session.goToPage('slider');
    await sleep(300);
    await session.setBrightness(50);
    got = await during(async () => {
      await pointer.touch(1, left + 12 + 30, top + 100);
      for (let i = 1; i <= 20; i++) await pointer.drag(1, left + 12 + 30, top + 100 - i * 12);
      await pointer.lift(1);
      await sleep(200);
    });
    check('a slider follows a finger, off the deck\'s edge too', got.filter((e) => e.edge === 'move').length >= 15 && got.at(-1).edge === 'up' && session.currentBrightness() === 100, [got.length, session.currentBrightness()]);
    await session.setBrightness(50);
    got = await during(async () => {
      await pointer.move(left + 12 + 30, top + 100);
      await pointer.down();
      for (let i = 1; i <= 20; i++) await pointer.move(left + 12 + 30, top + 100 - i * 12);
      await pointer.up();
    });
    check('a slider dragged off the deck\'s edge follows the mouse until it is let go', got.filter((e) => e.edge === 'move').length >= 15 && got.at(-1).edge === 'up' && session.currentBrightness() === 100, [got.length, session.currentBrightness()]);

    {
      // Corners rounder than the deck is tall are drawn as round as they can be, and take clicks as they are drawn.
      const alone = spawn(HELPER, ['--output', 'Virtual-0', '--place', 'top-left,100,100,32,32,0,0,0,0,48,1'], { env: desk, stdio: ['pipe', 'pipe', 'inherit'] });
      let heard = '';
      alone.stdout.on('data', (chunk) => (heard += chunk));
      await until(() => /"ready"/.test(heard));
      const { canvasFrame, groundFrame } = await load('drivers/panel-frames.js');
      alone.stdin.write(canvasFrame(40, 40));
      alone.stdin.write(groundFrame([255, 255, 255], 255));
      await sleep(300);
      await pointer.click(116.5, 108.5);
      await pointer.click(101, 101);
      check('a small deck with large corners takes a click wherever it is drawn, and not outside', (heard.match(/"down"/g) ?? []).length === 1, heard);
      alone.stdin.end();
    }

    {
      await session.setBrightness(50);
      await pointer.move(left + 12 + 30, top + 100);
      const turned = async (...distances) => {
        for (const d of distances) await pointer.wheel(d);
        await sleep(150);
        return session.currentBrightness();
      };
      const up = await turned(-15);
      const small = [await turned(5), await turned(5), await turned(5)];
      const fast = await turned(-45);
      check('the wheel over a slider: a notch up is its step up', up === 55, up);
      check('…small movements of a touchpad add up to one', JSON.stringify(small) === '[55,55,50]', small);
      check('…and one movement is one step, however fast the desktop makes it', fast === 55, fast);
      await pointer.move(left + 12 + 77, top + 100);
      check('…off it, nothing', (await turned(-15)) === 55);
      await session.setBrightness(100);
    }

    {
      const power = await load('services/virtual-power.js');
      await session.goToPage('clear');
      await sleep(300);
      const gap = { x: left + 12 + 77, y: key.y };
      await pointer.click(key.x, key.y, 0x111);
      await sleep(250);
      // Where nothing was drawn, on a background at 0%, it is now: the click is the deck's.
      got = await during(() => pointer.click(gap.x, key.y + 20));
      check('Turn off takes the click over a clear background too, and the deck is off', got.length >= 2 && power.isOff(KEY), [got, power.isOff(KEY)]);
      power.setPower(KEY, true);
    }

    // A page change, frame by frame: the samples of the log are the surface's, 16 across and 6 down.
    // A page asked while the one before is still being drawn replaces it, by design: how many are shown when they
    // come quickly is the machine's speed, and a slower one draws a page in more than 90 ms. What is checked is that
    // whatever is shown is whole: each page shown when it is waited for, and when they come faster than they are
    // drawn, every frame still wholly one page, the last asked shown last.
    const COLOURS = { red: { key: 'ff0000', ground: '400000' }, green: { key: '00ff00', ground: '004000' }, alike: { key: '00ff00', ground: '400000' } };
    /** Which of two pages a frame is, wholly: 'mixed' with anything only the other has, 'blank' with fewer than 20 samples of its keys. */
    const pageOf = (samples, [a, b]) => {
      const only = (p, q) => [COLOURS[p].key, COLOURS[p].ground].filter((c) => c !== COLOURS[q].key && c !== COLOURS[q].ground);
      const isA = samples.some((s) => only(a, b).includes(s));
      const isB = samples.some((s) => only(b, a).includes(s));
      if (isA && isB) return 'mixed';
      const page = isA ? a : isB ? b : null;
      return page && samples.filter((s) => s === COLOURS[page].key).length >= 20 ? page : 'blank';
    };
    const shownOf = async (pair) => (await linesOf(PRESENTS)).map((l) => pageOf(l.split(' ').slice(2), pair));
    /** From the first of the pair, `count` changes to and fro; each waited for until it is shown, or `gap` ms apart. Returns the pages asked and every frame shown. */
    const pageChanges = async (pair, count, { waited = false, gap = 0 }) => {
      await session.goToPage(pair[0]);
      await until(async () => (await shownOf(pair)).at(-1) === pair[0], 3000);
      await sleep(150);
      await fs.writeFile(PRESENTS, '');
      const asked = Array.from({ length: count }, (_, i) => pair[(i + 1) % 2]);
      for (const page of asked) {
        const before = (await shownOf(pair)).length;
        await session.goToPage(page);
        if (waited) await until(async () => (await shownOf(pair)).slice(before).includes(page), 3000);
        else await sleep(gap);
      }
      await until(async () => (await shownOf(pair)).at(-1) === asked.at(-1), 3000);
      await sleep(150);
      return { asked, shown: await shownOf(pair) };
    };
    const wholly = (shown) => shown.every((p) => p !== 'mixed' && p !== 'blank');
    /** The pages in the order shown, a page shown in two frames running once. */
    const inTurn = (shown) => shown.filter((p, i) => p !== shown[i - 1]);
    for (const [pair, count, what] of [[['red', 'green'], 6, 'six page changes'], [['red', 'alike'], 4, '…four between two pages alike but for their keys']]) {
      const one = await pageChanges(pair, count, { waited: true });
      check(`${what}, each waited for: ${one.shown.length} frames, each wholly one page or the other, none without its keys, every page shown in turn`, wholly(one.shown) && JSON.stringify(inTurn(one.shown)) === JSON.stringify(one.asked), one.shown);
      const quick = await pageChanges(pair, count, { gap: 90 });
      const atOnce = await pageChanges(pair, count, { gap: 0 });
      check(`…asked 90 ms apart, and all at once: ${quick.shown.length} and ${atOnce.shown.length} frames, each wholly one page, the last asked shown last`, [quick, atOnce].every(({ asked, shown }) => shown.length > 0 && wholly(shown) && shown.at(-1) === asked.at(-1)), [quick.shown, atOnce.shown]);
    }

    const helperPid = Number((await fs.readFile(PID, 'utf8')).trim());
    const child = execFileSync('pgrep', ['-P', String(helperPid), '-f', 'deckhand-panel']).toString().trim().split('\n')[0];
    const ticks = async () => (await fs.readFile(`/proc/${child}/stat`, 'utf8')).split(') ')[1].split(' ').slice(11, 13).map(Number).reduce((x, y) => x + y);
    const t0 = await ticks();
    await sleep(3000);
    const t1 = await ticks();
    check(`at rest for 3 s: no CPU time used (${t1 - t0} ticks)`, t1 === t0);

    // Dimmed: what it draws, and nothing else. What the helper hands KWin, colour and alpha.
    await session.setBrightness(5);
    await sleep(200);
    await session.close();
    const ppm = await fs.readFile(SHOT);
    const alpha = await fs.readFile(`${SHOT}.alpha`);
    const [, w] = ppm.subarray(0, 20).toString('latin1').match(/^P6\n(\d+) (\d+)/).map(Number);
    const o = ppm.length - w * Math.round((ppm.length - 15) / w / 3) * 3;
    const ao = alpha.length - (ppm.length - o) / 3;
    const pixel = (x, y) => [...ppm.subarray(o + (y * w + x) * 3, o + (y * w + x) * 3 + 3), alpha[ao + y * w + x]];
    const edge = pixels(29, 1.25) + 1;
    check('at brightness 5: its page dim and opaque, its corner still clear', pixel(edge + 300, pixels(17, 1.25) + 8).join() === '16,0,0,255' && pixel(edge, pixels(17, 1.25))[3] < 60, [pixel(edge + 300, 29), pixel(edge, 21)]);
    pointer.close();
  } finally {
    await session?.close().catch(() => {});
    await stopKwin();
  }
}

input.stop();
await logind.stop();
await sleep(200);
await fs.rm(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failures === 0 ? '\nplaced: all checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
