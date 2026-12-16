/**
 * Reposition…: a deck put somewhere else by hand (src/drivers/placing.ts), on
 * stand-in helpers (scripts/test/fake-panel.mjs) that a test speaks for. The
 * rules themselves are smoke-placing-rules.mjs's.
 *
 * - an overlay on every screen but one that is a virtual deck itself, one of
 *   them with the keyboard; the deck's own surface taken down, the deck shown on
 *   its screen's overlay instead, and drawn there again when a key changes;
 * - a press on it picks it up and presses nothing; dragged past its screen's
 *   edge it is on the next, at that screen's scaling, "Where it was" behind it;
 * - a handle resizes it, the card says its size;
 * - Done: the reply, its surface made there above the others, the overlays gone,
 *   and it stays there until the config says so — or goes back when it never does;
 * - Esc, a lock, the one who asked gone, a screen unplugged, the deck taken out of
 *   the config: cancelled, and the deck back where it was;
 * - a deck whose screen is missing comes up on the main screen, and is gone again
 *   if it is not placed;
 * - one at a time; not while it is turned off; a desktop that cannot says so.
 *
 *   npm run build:ts && node scripts/smoke-placing.mjs
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
if (!process.env.DECKHAND_SMOKE_PRIVATE_BUS) {
  // A private bus nothing can be activated on, as scripts/smoke-unattached.mjs: the session's and, for the lock, the system's.
  const busConfig = path.join(os.tmpdir(), `deckhand-smoke-placing-bus-${process.pid}.conf`);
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

const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-placing-'));
const PANEL_LOG = path.join(TMP, 'panel.log');
const INPUT_LOG = path.join(TMP, 'input.log');
const SCALE_FILE = path.join(TMP, 'scale');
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
  DECKHAND_CONFIG_DIR: path.join(TMP, 'config'),
  DECKHAND_INPUT_BIN: path.join(REPO, 'scripts/test/fake-input-helper.mjs'),
  FAKE_INPUT_LOG: INPUT_LOG,
  DECKHAND_PANEL_BIN: path.join(TMP, 'panel.sh'),
  DECKHAND_PLACED_HOLD_MS: '1500',
  DBUS_SYSTEM_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
});
/** Which helper the driver starts: one script, rewritten, since the driver reads its path once. */
const useHelper = async (line) => {
  await fs.writeFile(`${process.env.DECKHAND_PANEL_BIN}.new`, `#!/bin/sh\n${line}\n`, { mode: 0o755 });
  await fs.rename(`${process.env.DECKHAND_PANEL_BIN}.new`, process.env.DECKHAND_PANEL_BIN);
};
const FAKE = `FAKE_PANEL_LOG='${PANEL_LOG}' FAKE_PANEL_INPUT_DIR='${TMP}' FAKE_PANEL_SCALE_FILE='${SCALE_FILE}' FAKE_PANEL_RGBA_MAX=200000 exec '${path.join(REPO, 'scripts/test/fake-panel.mjs')}' "$@"`;
await useHelper(FAKE);
await fs.writeFile(INPUT_LOG, '');
const logind = await startFakeLogind(process.env.DBUS_SYSTEM_BUS_ADDRESS);

const load = (file) => import(path.join(REPO, 'dist', file));
const { validateConfig } = await load('config.js');
const { frameOf } = await load('deck-place.js');
const { createVirtualDriver } = await load('drivers/virtual.js');
const { DeckSession } = await load('deck.js');
const { KeyFailures } = await load('key-failures.js');
const { input } = await load('input.js');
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
const { placeFrom } = await load('placing.js');
const power = await load('services/virtual-power.js');
const DESKS = {
  'Virtual-0': { screen: [0, 0, 1536, 864], room: [1536, 820], scale: 1.25, before: [{ ev: 'enter', dimmed: true, x: 300, y: 300 }] },
  'Virtual-1': { screen: [1536, 0, 1920, 1080], room: [1920, 1050], scale: 1 },
  'Virtual-2': { screen: [0, 864, 1920, 720], room: [1920, 720], scale: 1 },
};
await useHelper(FAKE.replace('exec ', `FAKE_PANEL_DESKS='${JSON.stringify(DESKS)}' exec `));
// A third screen is a touchscreen deck, turned off: nothing can be put on it.
await sysfs.plug('Virtual-2', 'connected', monitor('0003', 'Touch'), ['1920x720']);
power.setKnownDecks(() => new Set(['TST-0003', 'deck-test']));
power.setPower('TST-0003', false);

const PLACE = { screen: A, screenName: 'Screen A', corner: 'bottom-right', offset: { x: 24, y: 24 }, size: { width: 482, height: 154 } };
const KEY = 'deck-test';
const pages = {
  one: { panel: grid(6, 2), buttons: { k1: { background: '#c00000', action: { type: 'hotkey', keys: 'a' } }, k2: { action: { type: 'keyHold', keys: 'b', state: 'down' }, onRelease: { type: 'keyHold', keys: 'b', state: 'up' } } } },
  free: { panel: { size: PLACE.size, preset: 'free', controls: [{ id: 'f', x: 0, y: 0, w: 100, h: 100 }] }, buttons: {} },
};
const configOf = (virtual = {}) => ({
  version: 2,
  decks: {
    'TST-0003': { name: 'Touch', virtual: { output: 'Virtual-2', panel: grid(6, 2) } },
    [KEY]: { name: 'Media bar', virtual: { output: 'Virtual-0', panel: grid(6, 2), place: PLACE, ...virtual } },
    // Listed after it, and where the first run puts it.
    under: { name: 'Under', virtual: { output: 'Virtual-1', panel: grid(6, 2), place: { ...PLACE, screen: B, corner: 'top-left', offset: { x: 700, y: 400 } } } },
  },
  profiles: { p: { layouts: { [KEY]: { startPage: 'one', pages } } } },
});
const linesOf = async (file) => {
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean);
};
const frames = async () => (await linesOf(PANEL_LOG)).map((l) => JSON.parse(l));
const typed = async () => (await linesOf(INPUT_LOG)).map((l) => JSON.parse(l)).filter((e) => ['TAP', 'DOWN', 'UP', 'COMBO'].includes(e.cmd));
const tell = async (output, ...events) => {
  for (const event of events) {
    await new Promise((resolve, reject) => {
      const c = net.connect(path.join(TMP, `overlay-${output}.sock`), () => c.end(JSON.stringify(event) + '\n', resolve));
      c.on('error', reject);
    });
    await sleep(25);
  }
};
const logged = [];
for (const stream of ['log', 'error']) {
  const real = console[stream].bind(console);
  console[stream] = (...args) => (/^\[/.test(args.join(' ')) ? logged.push(args.join(' ')) : real(...args));
}

let config = validateConfig(configOf());
const driver = createVirtualDriver(() => config);
const sessions = new Map();
let scanning = Promise.resolve();
/** As src/index.ts scans: what is no longer listed is closed, what is new is opened. Only the deck under test has a layout. */
const scan = () =>
  (scanning = scanning.then(async () => {
    const found = (await driver.list()).filter((f) => f.id === KEY);
    if (found.length === 0 && sessions.has(KEY)) {
      await sessions.get(KEY).close();
      sessions.delete(KEY);
    }
    if (found.length === 1 && !sessions.has(KEY)) {
      const device = await found[0].open();
      if (!device) return;
      const session = new DeckSession(device, { serial: KEY, hardware: config.decks[KEY], layout: config.profiles.p.layouts[KEY], defaults: {}, switchProfile: async () => {}, failures: new KeyFailures(), profileOf: () => 'p' });
      await session.start();
      sessions.set(KEY, session);
    }
  }));
driver.watch(() => void scan());
await scan();
check('the deck is shown', await until(() => sessions.has(KEY)));
await sleep(300);

/** Start placing; what came of it, in `over`. */
async function begin() {
  const from = (await frames()).length;
  const abort = new AbortController();
  const state = { from, abort, over: null };
  state.done = driver.place(KEY, abort.signal).then((ok) => (state.over = { ok }), (err) => (state.over = { code: err.code, message: err.message }));
  await until(async () => state.over !== null || (await last(from)).length > 0);
  await sleep(250);
  return state;
}
/** What an overlay shows now: its last arrangement with something in it, by picture. */
const ID = { edge: 0, handle: 1, ghost: 2, was: 3, taskbar: 4, screenEdge: 5, across: 6, down: 7, deck: 8, card: 9 };
async function last(from, of = null) {
  const all = (await frames()).slice(from).filter((f) => f.type === 'A' && (of === null || f.of === of));
  return all.at(-1)?.entries ?? [];
}
const shows = (entries, id) => entries.filter((e) => e.id === ID[id]);
/** The deck's outside on an overlay, in its screen's units, from the picture's place: 29 and 17 of shadow before it. */
const deckOn = (entries, scale) => {
  const d = shows(entries, 'deck')[0];
  return d ? { x: Math.round((d.x + Math.round(29 * scale)) / scale), y: Math.round((d.y + Math.round(17 * scale)) / scale), w: Math.round(d.w / scale) - 58, h: Math.round(d.h / scale) - 58 } : null;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const down = (o, x, y) => tell(o, { ev: 'touch', contact: 9000, edge: 'down', x: x * DESKS[o].scale, y: y * DESKS[o].scale });
const move = (o, x, y) => tell(o, { ev: 'touch', contact: 9000, edge: 'move', x: x * DESKS[o].scale, y: y * DESKS[o].scale });
const up = (o) => tell(o, { ev: 'touch', contact: 9000, edge: 'up' });
const HOME = { x: 1536 - 24 - 506, y: 820 - 24 - 178, w: 506, h: 178 };

console.log('picked up');
let run = await begin();
await tell('Virtual-0', { ev: 'enter', dimmed: false, x: 300, y: 300 });
let all = (await frames()).slice(run.from);
const overlays = all.filter((f) => f.type === 'start' && f.overlay);
check('an overlay on each screen, but not on one that is a virtual deck itself, though it is turned off', same(overlays.map((f) => f.output).sort(), ['Virtual-0', 'Virtual-1']), overlays);
check('one of them has the keyboard, for Esc', overlays.filter((f) => f.keyboard).length === 1);
check('both dimmed', all.filter((f) => f.type === 'D' && f.alpha === 140).length === 2);
check('its own surface is taken down', all.some((f) => f.type === 'W' && f.output === ''));
let seen = await last(run.from, 'Virtual-0');
check('it is on its own screen\'s overlay, where it was, outlined, with eight handles and the card', same(deckOn(seen, 1.25), HOME) && shows(seen, 'edge').length === 4 && shows(seen, 'handle').length === 8 && shows(seen, 'card').length === 1, seen);
check('…drawn at that screen\'s pixels, its first key on it', all.some((f) => f.type === 'S' && f.of === 'Virtual-0' && f.id === ID.deck && f.w === 705 && f.h === 295), all.filter((f) => f.type === 'S').map((f) => [f.of, f.id, f.w, f.h]));
check('"Where it was" is not shown while it is there', shows(seen, 'ghost').length === 0);
let at = all.length;
await sessions.get(KEY).setPreview('k1', { background: '#00ff00' });
await sleep(200);
check('it goes on working: a key that changes is drawn on it', (await frames()).slice(run.from + at).some((f) => f.type === 'S' && f.id === ID.deck));
await sessions.get(KEY).clearPreview('k1');

console.log('dragged');
let keys = (await typed()).length;
await down('Virtual-0', HOME.x + 48, HOME.y + 48);
await move('Virtual-0', HOME.x + 48 - 300, HOME.y + 48 - 200);
seen = await last(run.from, 'Virtual-0');
check('a press on a key picks it up, and presses nothing', same(deckOn(seen, 1.25), { ...HOME, x: HOME.x - 300, y: HOME.y - 200 }) && (await typed()).length === keys, deckOn(seen, 1.25));
check('"Where it was" is left behind', shows(seen, 'ghost').length === 1 && shows(seen, 'was').length === 1);
at = (await frames()).length;
await move('Virtual-0', 1536 + 600, 400);
await sleep(250);
seen = await last(at, 'Virtual-1');
check('past its screen\'s edge it is on the next, held by the same part', same(deckOn(seen, 1), { x: 600 - 48, y: 400 - 48, w: 506, h: 178 }), deckOn(seen, 1));
check('…and only there', shows(await last(at, 'Virtual-0'), 'deck').length === 0 && shows(await last(at, 'Virtual-0'), 'ghost').length === 1);
check('…drawn again at that screen\'s own pixels', (await frames()).slice(at).some((f) => f.type === 'S' && f.of === 'Virtual-1' && f.id === ID.deck && f.w === 564 && f.h === 236));
await move('Virtual-0', 1536 + 5, 5000);
seen = await last(at, 'Virtual-1');
check('kept on the screen and clear of a taskbar, its edges named', same(deckOn(seen, 1), { x: 0, y: 1050 - 178, w: 506, h: 178 }) && shows(seen, 'taskbar').length === 1 && shows(seen, 'screenEdge').length === 1 && shows(seen, 'across').length === 1 && shows(seen, 'down').length === 1, [deckOn(seen, 1), seen.map((e) => e.id)]);
await move('Virtual-0', 1536 + 600, 400);
await up('Virtual-0');
// Let go over a screen whose taskbar is along its top: the pointer, still, is told its place in that room.
await tell('Virtual-1', { ev: 'enter', dimmed: false, x: 600, y: 370 });
seen = await last(at, 'Virtual-1');
check('let go, it stays where it was seen', same(deckOn(seen, 1), { x: 552, y: 352, w: 506, h: 178 }), deckOn(seen, 1));

// Back over the first screen from this one, whose room is known now to begin 30 down: 400 in it is 430 on the desktop.
await down('Virtual-1', 552 + 48, 352 + 48);
await move('Virtual-1', -600, 400);
check('where that screen\'s room begins is known from the drop: a drag back is exact', deckOn(await last(at, 'Virtual-0'), 1.25)?.y === 430 - 48, deckOn(await last(at, 'Virtual-0'), 1.25));
await move('Virtual-1', 552 + 48, 352 + 48);
await up('Virtual-1');
await sleep(200);

console.log('resized');
await down('Virtual-1', 552 + 506, 352 + 178);
await move('Virtual-1', 552 + 900, 352 + 178);
await sleep(250);
seen = await last(at, 'Virtual-1');
const large = deckOn(seen, 1);
check('by its corner handle: larger keys, the same grid, the opposite corner still', large.x === 552 && large.y === 352 && large.w > 860 && large.w <= 900 && Math.abs((large.w - 24) / (large.h - 24) - 482 / 154) < 0.05, large);
const key = (await frames()).slice(at).filter((f) => f.type === 'S' && f.id === ID.deck).at(-1);
check('…drawn again at that size', key.w === large.w + 58 && key.h === large.h + 58, [key.w, large.w]);
await move('Virtual-1', 552 + 200, 352 + 60);
await sleep(200);
const cards = (await frames()).slice(at).filter((f) => f.type === 'S' && f.id === ID.card && f.of === 'Virtual-1');
check('made very small, the card says so on a second line', cards.at(-1).h === Math.min(...cards.map((c) => c.h)) + 18, cards.map((c) => c.h));
await move('Virtual-1', 552 + 900, 352 + 178);
await up('Virtual-1');
await sleep(200);

console.log('a second, meanwhile');
check('is refused: one at a time', await driver.place(KEY).then(() => false, (err) => err.code === 'busy'));
check('…and so is pairing a touchscreen', await driver.pair('Virtual-1').then(() => false, (err) => ['busy', 'not_found'].includes(err.code)));

console.log('Done');
seen = await last(at, 'Virtual-1');
const card = shows(seen, 'card')[0];
// The card is its picture less 26 of shadow's room; Done is at its right, 8 in.
const done = { x: card.x + card.w - 26 - 8 - 20, y: card.y + 26 + 20 };
at = (await frames()).length;
await down('Virtual-1', done.x, done.y);
check('pressed and not let go: not yet', run.over === null);
await up('Virtual-1');
await until(() => run.over !== null);
const placed = run.over.ok;
check('answers with its screen and its place there', placed?.output === 'Virtual-1' && placed.place.screen === B && placed.place.screenName === 'Screen B' && same(placeFrom(large, frameOf(undefined), { w: 1920, h: 1050 }), { corner: placed.place.corner, offset: placed.place.offset, size: placed.place.size }), run.over);
check('it lies over a deck listed after it, and is said to', placed.onTop === true, placed);
await sleep(400);
all = (await frames()).slice(at);
check('its own surface is made on that screen, the whole page on it, and only then the overlays go', all.findIndex((f) => f.type === 'W' && f.output === 'Virtual-1') >= 0 && all.findIndex((f) => f.type === 'H' && f.on === false) < all.findIndex((f) => f.type === 'Q') && all.filter((f) => f.type === 'Q').length === 2, all.map((f) => f.type).join(' '));
await scan();
check('a scan before it is saved leaves it there', sessions.get(KEY).outputName() === 'Virtual-1' && !(await frames()).slice(at + all.length).some((f) => f.type === 'W' || f.type === 'P'));
config = validateConfig(configOf({ output: placed.output, place: placed.place }));
at = (await frames()).length;
await scan();
check('saved: nothing moves', !(await frames()).slice(at).some((f) => ['W', 'P', 'Q'].includes(f.type)) && sessions.get(KEY).outputName() === 'Virtual-1');
await sleep(Number(process.env.DECKHAND_PLACED_HOLD_MS) + 200);
check('…and it is not taken back later', sessions.get(KEY).outputName() === 'Virtual-1');

console.log('placed, and never saved');
// This time the desktop says where the room of the screen it is on starts: 30 down.
await useHelper(FAKE.replace('exec ', `FAKE_PANEL_DESKS='${JSON.stringify({ ...DESKS, 'Virtual-1': { ...DESKS['Virtual-1'], start: [0, 30] } })}' exec `));
run = await begin();
seen = await last(run.from, 'Virtual-1');
const here = deckOn(seen, 1);
await down('Virtual-1', here.x + 30, here.y + 30);
await move('Virtual-1', 30 - 1536, 400);
check('where a room starts, said by the desktop, is used at once: the first drag is exact', deckOn(await last(run.from, 'Virtual-0'), 1.25)?.y === 400 + 30 - 30, deckOn(await last(run.from, 'Virtual-0'), 1.25));
await up('Virtual-1');
await sleep(250);
const c2 = shows(await last(run.from, 'Virtual-0'), 'card')[0];
await down('Virtual-0', (c2.x + c2.w) / 1.25 - 26 - 8 - 20, c2.y / 1.25 + 26 + 20);
await up('Virtual-0');
await until(() => run.over !== null);
check('it is where it was put at once, over no other', run.over.ok?.output === 'Virtual-0' && run.over.ok.onTop === undefined && sessions.get(KEY).outputName() === 'Virtual-0', run.over);
check('…and goes back to what the config has when that never changes', await until(() => sessions.get(KEY).outputName() === 'Virtual-1', 4000), sessions.get(KEY)?.outputName());

console.log('given up');
const back = async (name, how, after = async () => {}) => {
  run = await begin();
  const where = sessions.get(KEY)?.outputName();
  const on = deckOn(await last(run.from, where), DESKS[where].scale);
  await down(where, on.x + 30, on.y + 30);
  await move(where, on.x + 130, on.y + 60);
  const from = (await frames()).length;
  await how(run);
  const ended = await until(() => run.over !== null);
  await sleep(350);
  const since = (await frames()).slice(from);
  const surface = since.filter((f) => f.type === 'W').at(-1);
  check(`${name}: cancelled, the deck back where it was, the overlays gone`, ended && run.over.code === 'cancelled' && surface?.output === where && since.filter((f) => f.type === 'Q').length >= 2 && !since.some((f) => f.type === 'P' && !f.place.startsWith(`${config.decks[KEY].virtual.place.corner},${config.decks[KEY].virtual.place.offset.x},`)), [run.over, since.map((f) => f.type + (f.output ?? '')).join(' ')]);
  await after();
};
await back('Esc', () => tell('Virtual-0', { ev: 'esc' }));
await back('the one who asked gone', (r) => r.abort.abort());
await back('the session locked', () => logind.lock(true), async () => {
  logind.lock(false);
  await sleep(200);
});
await back('a screen gone, or another size', () => tell('Virtual-0', { ev: 'output-lost' }));
await sessions.get(KEY).goToPage('one');
check('its keys work again', await (async () => {
  keys = (await typed()).length;
  await new Promise((resolve) => {
    // Its helper is the one that started on the first screen, wherever it shows the deck now.
    const c = net.connect(path.join(TMP, 'Virtual-0.sock'), () => c.end(`${JSON.stringify({ ev: 'touch', contact: 9000, edge: 'down', x: 29 + 12 + 40, y: 17 + 12 + 40 })}\n${JSON.stringify({ ev: 'touch', contact: 9000, edge: 'up' })}\n`, resolve));
  });
  return until(async () => (await typed()).length === keys + 1);
})());
run = await begin();
power.setPower(KEY, false);
await scan();
await until(() => run.over !== null);
check('turned off while it is placed: cancelled, and gone', run.over?.code === 'cancelled' && (await until(() => !sessions.has(KEY))), run.over);
power.setPower(KEY, true);
await scan();
await until(() => sessions.has(KEY));
await sleep(300);
run = await begin();
config = validateConfig({ ...configOf(), decks: { 'TST-0003': configOf().decks['TST-0003'] } });
await scan();
await until(() => run.over !== null);
await sleep(300);
check('taken out of the config while it is placed: cancelled, and gone', run.over?.code === 'cancelled' && (await until(() => !sessions.has(KEY))), run.over);

console.log('the first screen turned off in the desktop\'s settings');
// A laptop's with its lid closed: still plugged in, and no overlay can be on it.
config = validateConfig(configOf());
await sysfs.plug('DP-0', 'connected', monitor('0000', 'Closed'), ['1920x1080']);
await useHelper(FAKE.replace('exec ', `FAKE_PANEL_DESKS='${JSON.stringify({ ...DESKS, 'DP-0': { off: true } })}' exec `));
await scan();
await until(() => sessions.has(KEY));
await sleep(300);
run = await begin();
{
  // One that is still there: an overlay started again is the newer of two on its screen.
  const there = (await frames()).slice(run.from).filter((f) => ['start', 'Q'].includes(f.type) && (f.type === 'Q' || f.overlay));
  const open = new Map();
  for (const f of there) if (f.type === 'start' && f.output !== 'DP-0') open.set(f.output, f);
  check('the others are placed on, and one of them has the keyboard, for Esc', open.size === 2 && [...open.values()].filter((f) => f.keyboard).length === 1 && run.over === null, there);
  await tell([...open.values()].find((f) => f.keyboard)?.output ?? 'Virtual-0', { ev: 'esc' });
  await until(() => run.over !== null);
  check('…Esc ends it', run.over.code === 'cancelled');
}
await sysfs.unplugConnector('DP-0');
config = validateConfig({ ...configOf(), decks: { 'TST-0003': configOf().decks['TST-0003'] } });
await scan();
await until(() => !sessions.has(KEY));

console.log('its screen missing');
config = validateConfig(configOf({ output: 'Virtual-9', place: { ...PLACE, screen: 'TST-0009', screenName: 'Gone', corner: 'top-left', offset: { x: 5000, y: 100 } } }));
await scan();
check('not shown', !sessions.has(KEY));
run = await begin();
const main = deckOn(await last(run.from, 'Virtual-0'), 1.25);
check('it comes up on the screen the pointer is on, all of it, to be placed', main !== null && main.x === 1536 - 506 && main.y === 100 && shows(await last(run.from, 'Virtual-0'), 'ghost').length === 0, main);
await tell('Virtual-0', { ev: 'esc' });
await until(() => run.over !== null);
check('given up, it is gone again', run.over.code === 'cancelled' && (await until(() => !sessions.has(KEY))), run.over);
run = await begin();
await sleep(150);
const c3 = shows(await last(run.from, 'Virtual-0'), 'card')[0];
await down('Virtual-0', (c3.x + c3.w) / 1.25 - 26 - 8 - 20, c3.y / 1.25 + 26 + 20);
await up('Virtual-0');
await until(() => run.over !== null);
check('placed, it stays, on that screen', run.over.ok?.output === 'Virtual-0' && run.over.ok.place.screen === A && (await until(() => sessions.get(KEY)?.outputName() === 'Virtual-0')), run.over);
config = validateConfig(configOf({ output: run.over.ok.output, place: run.over.ok.place }));
await scan();
await sleep(200);

console.log('refused');
power.setPower(KEY, false);
check('a deck turned off', await driver.place(KEY).then(() => false, (err) => err.code === 'not_found'));
power.setPower(KEY, true);
check('a touchscreen deck, or none', (await driver.place('TST-0003').then(() => false, (err) => err.code === 'not_found')) && (await driver.place('nothing').then(() => false, (err) => err.code === 'not_found')));
check('this desktop can place one', (await driver.canPlace()) === true);
await useHelper(`FAKE_PANEL_FAIL=unplaceable ${FAKE}`);
check('a desktop that cannot', await createVirtualDriver(() => config).place(KEY).then(() => false, (err) => err.code === 'unplaceable'));
check('…and it is said to be one', (await createVirtualDriver(() => config).canPlace()) === false);

for (const s of sessions.values()) await s.close();
input.stop();
await logind.stop();
await sleep(200);
await fs.rm(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failures === 0 ? '\nplacing: all checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
