/**
 * Reposition…: the placed decks put somewhere else by hand, all in one go
 * (src/drivers/placing.ts), on stand-in helpers (scripts/test/fake-panel.mjs)
 * that a test speaks for. The rules themselves are smoke-placing-rules.mjs's.
 *
 * - an overlay on every screen but one filled by a virtual deck that is on, one
 *   of them with the keyboard; every deck's own surface taken down, each shown
 *   on its screen's overlay instead with its handles, and drawn there again when
 *   a key changes; the bar with Done on the main screen;
 * - a press on one picks it up and presses nothing; dragged past its screen's
 *   edge it is on the next, at that screen's scaling, "Where it was" behind it;
 *   the others stay where they are;
 * - a handle resizes it, its size said beside it, and nothing of how small it is;
 * - Done: the answer names the decks moved and no other; every deck's surface is
 *   made again, in the order they are listed, the overlays gone, and one that was
 *   moved stays there until the config says so — or goes back when it never does;
 * - Esc, a lock, the one who asked gone, a screen unplugged, a deck turned off or
 *   taken out of the config: cancelled, and every deck back where it was;
 * - a finger: picks up, moves and resizes on its own screen, with a reach of its
 *   own, and has the bar there;
 * - a deck whose screen is missing comes up on the main screen: left alone, or
 *   clicked and not dragged, it is still its own screen's; moved, it stays;
 * - a touchscreen: an ordinary screen while its own deck is off; filled by it
 *   while that is on, when nothing is placed on it and the decks placed there are
 *   not shown, and said to be so;
 * - a new deck (Add a virtual deck…): drawn out on the screen chosen alone, or a
 *   grid there at its size to be put on any; the answer says where, and how large
 *   in millimetres; no deck there is touched; a grid's picture stays until its
 *   deck is shown; given up as above, and by Cancel, nothing is left;
 * - on GNOME, whose overlays are windows through X11: the bar, and a deck whose
 *   screen is missing, on the screen the pointer is on, which is told of only a
 *   moment after they are there, and on the first when it is not told of at all;
 *   where a room starts exactly as said, whatever the pointer says after; GNOME's
 *   own words for what is past its edges;
 * - one at a time; a deck that cannot be shown holds up no other; with none turned
 *   on, or on a desktop that cannot, it says so.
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
const onDesks = (desks) => useHelper(FAKE.replace('exec ', `FAKE_PANEL_DESKS='${JSON.stringify(desks)}' exec `));
await onDesks(DESKS);
// A third screen is a touchscreen deck, on: it is filled, and nothing can be put on it.
const TOUCH = 'TST-0003';
await sysfs.plug('Virtual-2', 'connected', monitor('0003', 'Touch'), ['1920x720']);
power.setKnownDecks(() => new Set([TOUCH, 'deck-test', 'under', 'away', 'bare']));

const PLACE = { screen: A, screenName: 'Screen A', corner: 'bottom-right', offset: { x: 24, y: 24 }, size: { width: 482, height: 154 } };
const UNDER = { ...PLACE, screen: B, screenName: 'Screen B', corner: 'top-left', offset: { x: 700, y: 400 } };
const KEY = 'deck-test';
const pages = {
  one: { panel: grid(6, 2), buttons: { k1: { background: '#c00000', action: { type: 'hotkey', keys: 'a' } }, k2: { action: { type: 'keyHold', keys: 'b', state: 'down' }, onRelease: { type: 'keyHold', keys: 'b', state: 'up' } } } },
  free: { panel: { size: PLACE.size, preset: 'free', controls: [{ id: 'f', x: 0, y: 0, w: 100, h: 100 }] }, buttons: {} },
};
const layout = () => ({ startPage: 'one', pages: structuredClone(pages) });
/** `decks`: the placed decks, in the order listed, each { output, place } over where it starts. */
const configOf = (decks = { [KEY]: {}, under: {} }, layouts = Object.keys(decks)) => ({
  version: 2,
  decks: {
    [TOUCH]: { name: 'Touch', virtual: { output: 'Virtual-2', panel: grid(6, 2) } },
    ...Object.fromEntries(Object.entries(decks).map(([id, virtual]) => [id, { name: id, virtual: { output: id === 'under' ? 'Virtual-1' : 'Virtual-0', panel: grid(6, 2), place: id === 'under' ? UNDER : PLACE, ...virtual } }])),
  },
  profiles: { p: { layouts: Object.fromEntries(layouts.map((id) => [id, layout()])) } },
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
/** Why nothing was placed, each time, as the journal is told. The rest of what it is told is not shown here. */
const reasons = [];
for (const stream of ['log', 'error']) {
  const real = console[stream].bind(console);
  console[stream] = (...args) => {
    const line = args.join(' ');
    if (!line.startsWith('[')) return real(...args);
    const [, why] = /^\[virtual\] nothing was placed: (.*)$/.exec(line) ?? [];
    if (why) reasons.push(why);
  };
}

let config = validateConfig(configOf());
const driver = createVirtualDriver(() => config);
const sessions = new Map();
let scanning = Promise.resolve();
/** As src/index.ts scans: what is no longer listed is closed, what is new is opened. Only a placed deck with a layout. */
const scan = () =>
  (scanning = scanning.then(async () => {
    const found = (await driver.list()).filter((f) => config.decks[f.id].virtual.place && config.profiles.p.layouts[f.id]);
    for (const [id, session] of sessions) {
      if (found.some((f) => f.id === id)) continue;
      await session.close();
      sessions.delete(id);
    }
    for (const f of found) {
      if (sessions.has(f.id)) continue;
      const device = await f.open();
      if (!device) continue;
      const session = new DeckSession(device, { serial: f.id, hardware: config.decks[f.id], layout: config.profiles.p.layouts[f.id], defaults: {}, switchProfile: async () => {}, failures: new KeyFailures(), profileOf: () => 'p' });
      await session.start();
      sessions.set(f.id, session);
    }
  }));
driver.watch(() => void scan());
/** Another config, as a reload brings it: every deck shown. */
const become = async (decks, layouts) => {
  config = validateConfig(configOf(decks, layouts));
  await scan();
  await sleep(250);
};
const shownOn = (id) => sessions.get(id)?.outputName();
await scan();
check('both decks are shown', await until(() => sessions.size === 2));
await sleep(300);

/** What an overlay shows now: its last arrangement with something in it, by picture. A deck's own pictures by its place in the list. */
const ID = { edge: 0, handle: 1, was: 2, taskbar: 3, screenEdge: 4, across: 5, down: 6, bar: 7, topBar: 254 };
const own = (n) => ({ deck: 8 + 3 * n, ghost: 9 + 3 * n, size: 10 + 3 * n });
async function last(from, of = null) {
  const all = (await frames()).slice(from).filter((f) => f.type === 'A' && (of === null || f.of === of));
  return all.at(-1)?.entries ?? [];
}
/** Start placing; what came of it, in `over`. */
async function begin(decks = 1) {
  const from = (await frames()).length;
  const abort = new AbortController();
  const state = { from, abort, over: null };
  state.done = driver.place(abort.signal).then((ok) => (state.over = { ok }), (err) => (state.over = { code: err.code, message: err.message }));
  const up = async () => new Set((await frames()).slice(from).filter((f) => f.type === 'A').flatMap((f) => f.entries.filter((e) => e.id >= 8 && (e.id - 8) % 3 === 0).map((e) => e.id))).size;
  await until(async () => state.over !== null || (await up()) >= decks);
  await sleep(250);
  return state;
}
const shows = (entries, id) => entries.filter((e) => e.id === (typeof id === 'number' ? id : ID[id]));
/** A deck's outside on an overlay, in its screen's units, from the picture's place: 29 and 17 of shadow before it. */
const deckOn = (entries, scale, n = 0) => {
  const d = shows(entries, own(n).deck)[0];
  return d ? { x: Math.round((d.x + Math.round(29 * scale)) / scale), y: Math.round((d.y + Math.round(17 * scale)) / scale), w: Math.round(d.w / scale) - 58, h: Math.round(d.h / scale) - 58 } : null;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const MOUSE = 9000;
const FINGER = 9001;
const down = (o, x, y, contact = MOUSE) => tell(o, { ev: 'touch', contact, edge: 'down', x: x * DESKS[o].scale, y: y * DESKS[o].scale });
const move = (o, x, y, contact = MOUSE) => tell(o, { ev: 'touch', contact, edge: 'move', x: x * DESKS[o].scale, y: y * DESKS[o].scale });
const up = (o, contact = MOUSE) => tell(o, { ev: 'touch', contact, edge: 'up' });
/** The middle of Done on a screen: 8 from the bar's right, whose picture has 26 of shadow's room. */
const doneOn = async (from, o) => {
  const b = shows(await last(from, o), 'bar')[0];
  return b && { x: (b.x + b.w) / DESKS[o].scale - 26 - 8 - 26, y: b.y / DESKS[o].scale + 26 + 21 };
};
const pressDone = async (run, o = 'Virtual-0', contact = MOUSE) => {
  const p = await doneOn(run.from, o);
  await down(o, p.x, p.y, contact);
  await up(o, contact);
  await until(() => run.over !== null);
};
const giveUp = async (run) => {
  await tell('Virtual-0', { ev: 'esc' });
  await until(() => run.over !== null);
  await sleep(350);
};
const HOME = { x: 1536 - 24 - 506, y: 820 - 24 - 178, w: 506, h: 178 };
const THERE = { x: 700, y: 400, w: 506, h: 178 };

console.log('every deck, at once');
let run = await begin(2);
await tell('Virtual-0', { ev: 'enter', dimmed: false, x: 300, y: 300 });
let all = (await frames()).slice(run.from);
const overlays = all.filter((f) => f.type === 'start' && f.overlay);
check('an overlay on each screen, but not on one a virtual deck that is on fills', same(overlays.map((f) => f.output).sort(), ['Virtual-0', 'Virtual-1']), overlays);
check('one of them has the keyboard, for Esc', overlays.filter((f) => f.keyboard).length === 1);
check('both dimmed', all.filter((f) => f.type === 'D' && f.alpha === 140).length === 2);
check('both decks\' own surfaces are taken down', new Set(all.filter((f) => f.type === 'W' && f.output === '').map((f) => f.by)).size === 2);
let seen = await last(run.from, 'Virtual-0');
check('each is on its own screen\'s overlay, where it was, outlined, with eight handles', same(deckOn(seen, 1.25), HOME) && shows(seen, 'edge').length === 4 && shows(seen, 'handle').length === 8 && same(deckOn(await last(run.from, 'Virtual-1'), 1, 1), THERE) && shows(await last(run.from, 'Virtual-1'), 'handle').length === 8, seen);
check('the bar with Done is along the top of the main screen alone, in its middle', (() => { const [b] = shows(seen, 'bar'); return b && b.y === Math.round((12 - 26) * 1.25) && Math.abs(b.x + b.w / 2 - (1536 * 1.25) / 2) <= 2; })() && shows(await last(run.from, 'Virtual-1'), 'bar').length === 0, shows(seen, 'bar'));
check('no size is said until one is picked up', shows(seen, own(0).size).length === 0);
check('…drawn at that screen\'s pixels, its first key on it', all.some((f) => f.type === 'S' && f.of === 'Virtual-0' && f.id === own(0).deck && f.w === 705 && f.h === 295), all.filter((f) => f.type === 'S').map((f) => [f.of, f.id, f.w, f.h]));
check('"Where it was" is not shown while they are there', shows(seen, 'was').length === 0);
let at = all.length;
await sessions.get(KEY).setPreview('k1', { background: '#00ff00' });
await sleep(200);
check('they go on working: a key that changes is drawn on its deck', (await frames()).slice(run.from + at).some((f) => f.type === 'S' && f.id === own(0).deck));
await sessions.get(KEY).clearPreview('k1');

console.log('dragged');
let keys = (await typed()).length;
await down('Virtual-0', HOME.x + 48, HOME.y + 48);
await move('Virtual-0', HOME.x + 48 + 2, HOME.y + 48 + 2);
check('a press that has hardly moved is not a drag', same(deckOn(await last(run.from, 'Virtual-0'), 1.25), HOME));
check('…and its size is said', shows(await last(run.from, 'Virtual-0'), own(0).size).length === 1);
await move('Virtual-0', HOME.x + 48 - 300, HOME.y + 48 - 200);
seen = await last(run.from, 'Virtual-0');
check('a press on a key picks the deck up, and presses nothing', same(deckOn(seen, 1.25), { ...HOME, x: HOME.x - 300, y: HOME.y - 200 }) && (await typed()).length === keys, deckOn(seen, 1.25));
check('"Where it was" is left behind', shows(seen, own(0).ghost).length === 1 && shows(seen, 'was').length === 1);
at = (await frames()).length;
await move('Virtual-0', 1536 + 600, 400);
await sleep(250);
seen = await last(at, 'Virtual-1');
check('past its screen\'s edge it is on the next, held by the same part', same(deckOn(seen, 1), { x: 600 - 48, y: 400 - 48, w: 506, h: 178 }), deckOn(seen, 1));
check('…over the deck that is there, which has not moved', same(deckOn(seen, 1, 1), THERE) && seen.findIndex((e) => e.id === own(0).deck) > seen.findIndex((e) => e.id === own(1).deck) && shows(seen, 'handle').length === 16);
check('…and on no other', shows(await last(at, 'Virtual-0'), own(0).deck).length === 0 && shows(await last(at, 'Virtual-0'), own(0).ghost).length === 1);
check('…drawn again at that screen\'s own pixels', (await frames()).slice(at).some((f) => f.type === 'S' && f.of === 'Virtual-1' && f.id === own(0).deck && f.w === 564 && f.h === 236));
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
const key = (await frames()).slice(at).filter((f) => f.type === 'S' && f.id === own(0).deck).at(-1);
check('…drawn again at that size', key.w === large.w + 58 && key.h === large.h + 58, [key.w, large.w]);
await move('Virtual-1', 552 + 200, 352 + 60);
await sleep(200);
const tiny = deckOn(await last(at, 'Virtual-1'), 1);
// 78 tall with its shadow's room, at this screen's scaling or the one it was first drawn for.
const tags = (await frames()).slice(at).filter((f) => f.type === 'S' && f.id === own(0).size && f.of === 'Virtual-1');
check('made as small as it goes, its size is all that is said: one line, as for any other', tiny.w < 260 && tags.length > 1 && tags.every((t) => t.h === 78 || t.h === 98), [tiny, tags.map((c) => [c.w, c.h])]);
await move('Virtual-1', 552 + 900, 352 + 178);
await up('Virtual-1');
await sleep(200);

console.log('a second, meanwhile');
check('is refused: one at a time', await driver.place().then(() => false, (err) => err.code === 'busy'));
check('…and so is pairing a touchscreen', await driver.pair('Virtual-1').then(() => false, (err) => ['busy', 'not_found'].includes(err.code)));

console.log('Done');
at = (await frames()).length;
const done = await doneOn(run.from, 'Virtual-0');
await down('Virtual-0', done.x, done.y);
check('pressed and not let go: not yet', run.over === null);
await up('Virtual-0');
await until(() => run.over !== null);
const placed = run.over.ok?.[0];
check('answers with the deck moved, its screen and its place there, and names no other', run.over.ok?.length === 1 && placed.deck === KEY && placed.output === 'Virtual-1' && placed.place.screen === B && placed.place.screenName === 'Screen B' && same(placeFrom(large, frameOf(undefined), { w: 1920, h: 1050 }), { corner: placed.place.corner, offset: placed.place.offset, size: placed.place.size }), run.over);
check('it lies over a deck listed after it, and is said to', placed.onTop === true, placed);
await sleep(500);
all = (await frames()).slice(at);
const made = all.filter((f) => f.type === 'W');
const firstShown = all.findIndex((f) => f.type === 'H' && f.on === false && f.by === made[0]?.by);
check('both have surfaces of their own on that screen, the one on top made last, once the other is shown', firstShown >= 0 && firstShown < all.indexOf(made[1]) && made.length === 2 && made.every((f) => f.output === 'Virtual-1') && made[0].by !== made[1].by && all.filter((f) => f.type === 'H' && f.on === false).length === 2 && (await (async () => { const start = (await frames()).find((f) => f.type === 'start' && f.place?.startsWith('top-left,700')); return made[0].by === start.pid; })()), made);
/** Whether the overlays went only once every deck's own surface, or that of one helper, had its page: by the clock, since each helper writes what it is told when it comes to it. */
const wentAfter = (frames, by) => {
  const shown = frames.filter((f) => f.type === 'H' && f.on === false && (by === undefined || f.by === by)).at(-1);
  return shown !== undefined && frames.find((f) => f.type === 'Q')?.ms >= shown.ms - 50;
};
check('…and only then do the overlays go', wentAfter(all) && all.filter((f) => f.type === 'Q').length === 2, all.map((f) => `${f.type}${f.ms ? f.ms % 100000 : ''}`).join(' '));
check('…at once: a surface drawn is one that is seen, but through X11', all.find((f) => f.type === 'Q').ms - all.filter((f) => f.type === 'H' && !f.on).at(-1).ms < 100, all.find((f) => f.type === 'Q').ms - all.filter((f) => f.type === 'H' && !f.on).at(-1).ms);
await scan();
check('a scan before it is saved leaves it there', shownOn(KEY) === 'Virtual-1' && !(await frames()).slice(at + all.length).some((f) => f.type === 'W' || f.type === 'P'));
at = (await frames()).length;
await become({ under: {}, [KEY]: { output: placed.output, place: placed.place } });
check('saved: nothing moves', !(await frames()).slice(at).some((f) => ['W', 'P', 'Q'].includes(f.type)) && shownOn(KEY) === 'Virtual-1' && shownOn('under') === 'Virtual-1');
await sleep(Number(process.env.DECKHAND_PLACED_HOLD_MS) + 200);
check('…and it is not taken back later', shownOn(KEY) === 'Virtual-1');

console.log('placed, and never saved');
// This time the desktop says where the room of the screen it is on starts: 30 down.
await onDesks({ ...DESKS, 'Virtual-1': { ...DESKS['Virtual-1'], start: [0, 30] } });
run = await begin(2);
const here = deckOn(await last(run.from, 'Virtual-1'), 1, 1); // listed second now
await down('Virtual-1', here.x + 30, here.y + 30);
await move('Virtual-1', 30 - 1536, 400);
check('where a room starts, said by the desktop, is used at once: the first drag is exact', await until(async () => deckOn(await last(run.from, 'Virtual-0'), 1.25, 1)?.y === 400 + 30 - 30, 2000), deckOn(await last(run.from, 'Virtual-0'), 1.25, 1));
await up('Virtual-1');
await sleep(250);
await pressDone(run);
await until(() => shownOn(KEY) === 'Virtual-0');
check('it is where it was put at once, over no other', run.over.ok?.length === 1 && run.over.ok[0].output === 'Virtual-0' && run.over.ok[0].onTop === undefined && shownOn(KEY) === 'Virtual-0', run.over);
check('…and goes back to what the config has when that never changes', await until(() => shownOn(KEY) === 'Virtual-1', 4000), shownOn(KEY));
check('…the other never having left', shownOn('under') === 'Virtual-1');

console.log('a finger');
await onDesks(DESKS);
await become({ [KEY]: {}, under: {} });
run = await begin(2);
await down('Virtual-1', THERE.x + 48, THERE.y + 88, FINGER);
await sleep(100);
check('where a finger touches a screen, the bar with Done is there too: it cannot reach another screen', shows(await last(run.from, 'Virtual-1'), 'bar').length === 1);
await move('Virtual-1', THERE.x + 48 + 5, THERE.y + 88, FINGER);
check('a finger that has hardly moved drags nothing', same(deckOn(await last(run.from, 'Virtual-1'), 1, 1), THERE));
await down('Virtual-1', THERE.x + 250, THERE.y + 90, FINGER + 1);
await move('Virtual-1', THERE.x + 48 - 300, THERE.y + 88 - 100, FINGER);
check('one drags the deck, a second one meanwhile nothing', same(deckOn(await last(run.from, 'Virtual-1'), 1, 1), { ...THERE, x: 400, y: 300 }), deckOn(await last(run.from, 'Virtual-1'), 1, 1));
await up('Virtual-1', FINGER + 1);
await up('Virtual-1', FINGER);
// 16 units off its corner: past the mouse's reach, and about 4 mm on this screen.
await down('Virtual-1', 400 + 506 + 14, 300 + 178 + 14);
await move('Virtual-1', 400 + 506 + 214, 300 + 178 + 114);
check('the mouse takes nothing there', same(deckOn(await last(run.from, 'Virtual-1'), 1, 1), { ...THERE, x: 400, y: 300 }));
await up('Virtual-1');
await down('Virtual-1', 400 + 506 + 14, 300 + 178 + 14, FINGER);
await move('Virtual-1', 400 + 506 + 214, 300 + 178 + 114, FINGER);
await up('Virtual-1', FINGER);
await sleep(200);
const big = deckOn(await last(run.from, 'Virtual-1'), 1, 1);
check('a finger takes the corner, and makes it larger', big.x === 400 && big.y === 300 && big.w > 650, big);
// The other too, with the mouse, from its screen onto this one and over it.
await down('Virtual-0', HOME.x + 48, HOME.y + 48);
await move('Virtual-0', 1536 + 500, 420);
await up('Virtual-0');
await sleep(250);
{
  const p = await doneOn(run.from, 'Virtual-1');
  // 6 below Done: a finger still has it.
  await down('Virtual-1', p.x, p.y + 14 + 6, FINGER);
  await up('Virtual-1', FINGER);
  await until(() => run.over !== null);
}
check('Done with the finger, there: both decks, in the order they were put down, each where it is', same(run.over.ok?.map((d) => [d.deck, d.output, d.onTop ?? false]), [['under', 'Virtual-1', false], [KEY, 'Virtual-1', true]]), run.over);
await become({ under: { output: 'Virtual-1', place: run.over.ok[0].place }, [KEY]: { output: 'Virtual-1', place: run.over.ok[1].place } });

console.log('given up');
await become({ [KEY]: {}, under: {} });
await sleep(300);
const back = async (name, how, why, after = async () => {}) => {
  run = await begin(2);
  const on = deckOn(await last(run.from, 'Virtual-0'), 1.25);
  await down('Virtual-0', on.x + 30, on.y + 30);
  await move('Virtual-0', on.x + 130, on.y + 60);
  await up('Virtual-0');
  await down('Virtual-1', THERE.x + 30, THERE.y + 50);
  await move('Virtual-1', THERE.x - 100, THERE.y - 60);
  const from = (await frames()).length;
  await how(run);
  const ended = await until(() => run.over !== null);
  await sleep(400);
  const since = (await frames()).slice(from);
  // The overlays' last picture of them, before their own surfaces are there.
  const left = since.filter((f) => f.type === 'A' && f.entries.length > 0);
  const where = [deckOn(left.filter((f) => f.of === 'Virtual-0').at(-1)?.entries ?? [], 1.25), deckOn(left.filter((f) => f.of === 'Virtual-1').at(-1)?.entries ?? [], 1, 1)];
  const surfaces = since.filter((f) => f.type === 'W').map((f) => f.output).sort();
  const places = since.filter((f) => f.type === 'P').map((f) => f.place.split(',').slice(0, 3).join());
  check(`${name}: cancelled, both decks back where they were, the overlays gone`, ended && run.over.code === 'cancelled' && same(where, [HOME, THERE]) && same(surfaces, ['Virtual-0', 'Virtual-1']) && since.filter((f) => f.type === 'Q').length >= 2 && places.length > 0 && places.every((p) => ['bottom-right,24,24', 'top-left,700,400'].includes(p)), [run.over, where, places, since.map((f) => f.type + (f.output ?? '')).join(' ')]);
  check('…and the journal says why', reasons.at(-1) === why, reasons.at(-1));
  await after();
};
await back('Esc', () => tell('Virtual-0', { ev: 'esc' }), 'Esc');
await back('the one who asked gone', (r) => r.abort.abort(), 'the one who asked has gone');
await back('the session locked', () => logind.lock(true), 'the session is locked', async () => {
  logind.lock(false);
  await sleep(200);
});
await back('a screen gone, or another size', () => tell('Virtual-0', { ev: 'output-lost' }), 'the screen on Virtual-0 changed');
await sessions.get(KEY).goToPage('one');
check('their keys work again', await (async () => {
  keys = (await typed()).length;
  await new Promise((resolve) => {
    const c = net.connect(path.join(TMP, 'Virtual-0.sock'), () => c.end(`${JSON.stringify({ ev: 'touch', contact: 9000, edge: 'down', x: 29 + 12 + 40, y: 17 + 12 + 40 })}\n${JSON.stringify({ ev: 'touch', contact: 9000, edge: 'up' })}\n`, resolve));
  });
  return until(async () => (await typed()).length === keys + 1);
})());
run = await begin(2);
power.setPower(KEY, false);
await scan();
await until(() => run.over !== null);
check('one turned off while they are placed: cancelled, that one gone and the other back', run.over?.code === 'cancelled' && (await until(() => !sessions.has(KEY) && shownOn('under') === 'Virtual-1')), run.over);
await sleep(300);
run = await begin(1);
check('the next time it is left out', (await last(run.from, 'Virtual-0')).filter((e) => e.id >= 8).length === 0 && same(deckOn(await last(run.from, 'Virtual-1'), 1, 0), THERE), await last(run.from, 'Virtual-0'));
await giveUp(run);
power.setPower(KEY, true);
await scan();
await until(() => sessions.has(KEY));
await sleep(300);
run = await begin(2);
await become({ under: {} });
await until(() => run.over !== null);
check('one taken out of the config while they are placed: cancelled, and gone', run.over?.code === 'cancelled' && (await until(() => !sessions.has(KEY) && sessions.has('under'))), run.over);

console.log('given up before the decks are up');
await become({ [KEY]: {}, under: {} });
await sleep(300);
await onDesks({ ...DESKS, 'Virtual-0': { ...DESKS['Virtual-0'], dimmed: [{ ev: 'esc' }] } });
{
  const from = (await frames()).length;
  let over = null;
  void driver.place().then(() => (over = 'done'), (err) => (over = err.code));
  await until(() => over !== null);
  await sleep(600);
  // Each deck's surface, as last told: taken down and not made again, it would be listed and never seen.
  const told = new Map((await frames()).slice(from).filter((f) => f.type === 'W').map((f) => [f.by, f.output]));
  check('Esc as the screens dim: no deck is left without a surface', over === 'cancelled' && ![...told.values()].includes('') && sessions.size === 2, [over, [...told]]);
}
await onDesks(DESKS);

console.log('a deck whose helper had just stopped');
// It is not shown, though its screen is there, and is brought up to be placed.
await become({ [KEY]: {}, under: {} });
await sleep(300);
for (const how of ['given up', 'left alone']) {
  const helper = (await frames()).filter((f) => f.type === 'start' && f.place?.startsWith('bottom-right,24,24')).at(-1).pid;
  process.kill(helper, 'SIGKILL');
  await until(() => !sessions.has(KEY));
  run = await begin(2);
  const from = (await frames()).length;
  if (how === 'given up') await giveUp(run);
  else await pressDone(run);
  await sleep(400);
  check(`${how}: it is on its own screen, shown`, shownOn(KEY) === 'Virtual-0' && (await frames()).slice(from).some((f) => f.type === 'W' && f.output === 'Virtual-0'), [shownOn(KEY), (await frames()).slice(from).filter((f) => f.type === 'W')]);
}

console.log('the first screen turned off in the desktop\'s settings');
// A laptop's with its lid closed: still plugged in, and no overlay can be on it.
await become({ [KEY]: {}, under: {} });
await sysfs.plug('DP-0', 'connected', monitor('0000', 'Closed'), ['1920x1080']);
await onDesks({ ...DESKS, 'DP-0': { off: true } });
await sleep(300);
run = await begin(2);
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
await onDesks(DESKS);
await sleep(300);

console.log('a screen missing');
const AWAY = { output: 'Virtual-9', place: { ...PLACE, screen: 'TST-0009', screenName: 'Gone', corner: 'top-left', offset: { x: 5000, y: 100 } } };
await become({ away: AWAY, under: {} });
check('its deck is not shown, and not because the screen is in use', !sessions.has('away') && !driver.inUse('away'));
run = await begin(2);
const main = { x: 1536 - 506, y: 100, w: 506, h: 178 };
check('it comes up on the main screen, all of it, to be placed', same(deckOn(await last(run.from, 'Virtual-0'), 1.25), main) && shows(await last(run.from, 'Virtual-0'), 'was').length === 0, deckOn(await last(run.from, 'Virtual-0'), 1.25));
await giveUp(run);
check('given up, it is gone again', run.over.code === 'cancelled' && (await until(() => !sessions.has('away'))), run.over);
run = await begin(2);
await down('Virtual-0', main.x + 200, main.y + 80);
await move('Virtual-0', main.x + 202, main.y + 81);
await up('Virtual-0');
// The other is moved meanwhile.
await down('Virtual-1', THERE.x + 100, THERE.y + 80);
await move('Virtual-1', THERE.x, THERE.y + 80);
await up('Virtual-1');
await pressDone(run);
check('clicked and not dragged, Done leaves it its own screen\'s: not named, and gone again', same(run.over.ok?.map((d) => d.deck), ['under']) && (await until(() => !sessions.has('away'))), run.over);
await become({ away: AWAY, under: {} });
run = await begin(2);
await pressDone(run);
check('Done with none moved names none', same(run.over.ok, []) && (await until(() => !sessions.has('away'))) && shownOn('under') === 'Virtual-1', run.over);
await sleep(300);
run = await begin(2);
await down('Virtual-0', main.x + 200, main.y + 80);
await move('Virtual-0', main.x + 100, main.y + 80);
await up('Virtual-0');
await pressDone(run);
check('moved, it stays where it was put', run.over.ok?.length === 1 && run.over.ok[0].deck === 'away' && run.over.ok[0].output === 'Virtual-0' && run.over.ok[0].place.screen === A && (await until(() => shownOn('away') === 'Virtual-0')), run.over);
await become({ away: { output: 'Virtual-0', place: run.over.ok[0].place }, under: {} });
check('…saved, and still there', shownOn('away') === 'Virtual-0');

console.log('a touchscreen');
// Decks placed on it, as when its own deck was off; that one is on.
const ONTOUCH = { output: 'Virtual-2', place: { ...PLACE, screen: TOUCH, screenName: 'Touch', corner: 'top-left', offset: { x: 100, y: 100 } } };
await become({ [KEY]: ONTOUCH, under: {} });
check('its own deck on: a deck placed there is not shown, and is said to be on a screen in use', await until(() => !sessions.has(KEY)) && driver.inUse(KEY) && !driver.inUse('under') && sessions.has('under'));
run = await begin(2);
check('…nothing can be placed on it, and that deck comes up on the main screen', !(await frames()).slice(run.from).some((f) => f.type === 'start' && f.overlay && f.output === 'Virtual-2') && deckOn(await last(run.from, 'Virtual-0'), 1.25) !== null);
await pressDone(run);
check('…left alone, it stays assigned to it', same(run.over.ok, []) && (await until(() => !sessions.has(KEY))));
await sleep(300);
power.setPower(TOUCH, false);
await scan();
check('its own deck off: an ordinary screen, the deck placed there shown', (await until(() => shownOn(KEY) === 'Virtual-2')) && !driver.inUse(KEY));
check('…with nothing read from its touchscreen: the desktop gives it the fingers', !(await frames()).some((f) => f.type === 'T' && f.entries.length > 0));
await sleep(300);
run = await begin(2);
check('…and placed on like any other', same(deckOn(await last(run.from, 'Virtual-2'), 1), { x: 100, y: 100, w: 506, h: 178 }), await last(run.from, 'Virtual-2'));
await down('Virtual-1', THERE.x + 48, THERE.y + 80);
await move('Virtual-1', 900 - 1536, 864 + 400);
await up('Virtual-1');
await sleep(250);
check('…a deck dragged onto it from another screen', same(deckOn(await last(run.from, 'Virtual-2'), 1, 1), { x: 900 - 48, y: 400 - 80, w: 506, h: 178 }), deckOn(await last(run.from, 'Virtual-2'), 1, 1));
power.setPower(TOUCH, true);
await scan();
await until(() => run.over !== null);
check('its own deck turned on meanwhile: cancelled, the deck there gone once the rest are back', run.over?.code === 'cancelled' && (await until(() => !sessions.has(KEY) && shownOn('under') === 'Virtual-1')) && driver.inUse(KEY), run.over);
power.setPower(TOUCH, false);
await become({ [KEY]: ONTOUCH, under: { ...ONTOUCH, place: { ...ONTOUCH.place, offset: { x: 900, y: 300 } } } });
await until(() => sessions.size === 2);
await sleep(300);
run = await begin(2);
power.setPower(TOUCH, true);
await scan();
await until(() => run.over !== null);
check('…and several decks there, each put back after another: all gone', await until(() => sessions.size === 0), [...sessions.keys()]);

console.log('a deck that cannot be shown');
await become({ bare: {}, under: {} }, ['under']);
run = await begin(1);
await down('Virtual-1', THERE.x + 100, THERE.y + 80);
await move('Virtual-1', THERE.x, THERE.y + 80);
await up('Virtual-1');
check('holds up no other', same(deckOn(await last(run.from, 'Virtual-1'), 1, 1), { ...THERE, x: 600 }), deckOn(await last(run.from, 'Virtual-1'), 1, 1));
await sleep(5200);
check('…and is left out when it does not come', run.over === null);
await pressDone(run);
check('…Done as ever', same(run.over.ok?.map((d) => d.deck), ['under']), run.over);

console.log('a new deck');
power.setPower(TOUCH, true);
await become({ [KEY]: {}, under: {} });
await sleep(300);
const DRAWN = { tint: 20, across: 21, down: 22, name: 23 };
/** A new deck asked for, its overlay up; `over` is what came of it. */
async function beginNew(asked) {
  const from = (await frames()).length;
  const abort = new AbortController();
  const state = { from, abort, over: null };
  driver.placeNew({ name: 'New', output: 'Virtual-1', ...asked }, abort.signal).then((ok) => (state.over = { ok }), (err) => (state.over = { code: err.code, message: err.message }));
  const there = asked.grid ? own(0).deck : ID.bar;
  await until(async () => state.over !== null || shows(await last(from, asked.output ?? 'Virtual-1'), there).length > 0);
  await sleep(200);
  return state;
}
/** The middle of Place, or Cancel, on its own bar, whose picture has 26 of shadow's room. */
const buttonOn = async (from, o, which) => {
  const b = shows(await last(from, o), own(0).size)[0];
  return { x: (b.x + b.w) / DESKS[o].scale - 26 - 8 - (which === 'Place' ? 27 : 55 + 8 + 30), y: b.y / DESKS[o].scale + 26 + 21 };
};
const pressNew = async (run, which, o = 'Virtual-1', contact = MOUSE) => {
  await sleep(250);
  const p = await buttonOn(run.from, o, which);
  await down(o, p.x, p.y, contact);
  await up(o, contact);
  await until(() => run.over !== null);
};
const overlaysGone = (from) => until(async () => { const since = (await frames()).slice(from); return since.filter((f) => f.type === 'Q').length >= since.filter((f) => f.type === 'start' && f.overlay).length; });
const tintOn = (entries) => { const [t] = shows(entries, DRAWN.tint); return t && { x: t.x, y: t.y, w: t.w, h: t.h }; };

run = await beginNew({});
seen = await last(run.from, 'Virtual-1');
check('to be drawn out: an overlay on the screen chosen alone, dimmed, with the keyboard, and what to do along its top', same((await frames()).slice(run.from).filter((f) => f.type === 'start').map((f) => [f.output, f.overlay, f.keyboard]), [['Virtual-1', true, true]]) && (await frames()).slice(run.from).some((f) => f.type === 'D' && f.alpha === 140) && same(seen.map((e) => e.id), [ID.bar]) && seen[0].y === 12 - 26, seen);
check('one at a time: no other is placed or made meanwhile', (await Promise.all([driver.place(), driver.placeNew({ name: 'x', output: 'Virtual-0' }), driver.pair('Virtual-1')].map((p) => p.then(() => 'ok', (err) => err.code)))).every((code) => ['busy', 'not_found'].includes(code)));
await down('Virtual-1', 300, 300);
await move('Virtual-1', 302, 301);
await up('Virtual-1');
check('a click draws nothing', same((await last(run.from, 'Virtual-1')).map((e) => e.id), [ID.bar]));
await down('Virtual-1', THERE.x + 100, THERE.y + 50);
await move('Virtual-1', THERE.x - 300, THERE.y - 250);
await sleep(250);
seen = await last(run.from, 'Virtual-1');
check('dragged, from over a deck that is there and up to the left: the rectangle between, its edges dashed, its size said, no handles yet', same(tintOn(seen), { x: 400, y: 150, w: 400, h: 300 }) && shows(seen, DRAWN.across).length === 2 && shows(seen, DRAWN.down).length === 2 && shows(seen, own(0).size).length === 1 && shows(seen, 'handle').length === 0 && shows(seen, 'bar').length === 1, seen);
check('…that deck untouched, its surface still its own', !(await frames()).slice(run.from).some((f) => f.type === 'W' || f.type === 'P') && sessions.size === 2);
await move('Virtual-1', 5, 9);
check('near the screen\'s edges it goes to them, and they are named', same(tintOn(await last(run.from, 'Virtual-1')), { x: 0, y: 0, w: 800, h: 450 }) && shows(await last(run.from, 'Virtual-1'), 'across').length === 1 && shows(await last(run.from, 'Virtual-1'), 'screenEdge').length === 2 - (await last(run.from, 'Virtual-1')).filter((e) => e.id === ID.taskbar).length, await last(run.from, 'Virtual-1'));
await move('Virtual-1', 400, 150);
await up('Virtual-1');
await sleep(250);
seen = await last(run.from, 'Virtual-1');
check('let go: outlined with its eight handles, its name on it, and a bar of its own in place of what to do', shows(seen, 'handle').length === 8 && shows(seen, DRAWN.name).length === 1 && shows(seen, DRAWN.across).length === 0 && shows(seen, 'bar').length === 0 && shows(seen, own(0).size).length === 1, seen.map((e) => e.id));
await down('Virtual-1', 800, 450);
await move('Virtual-1', 1000, 500);
await up('Virtual-1');
check('a handle changes one side and the other freely', same(tintOn(await last(run.from, 'Virtual-1')), { x: 400, y: 150, w: 600, h: 350 }), tintOn(await last(run.from, 'Virtual-1')));
await down('Virtual-1', 700, 320);
await move('Virtual-1', 750, 3000);
await up('Virtual-1');
check('dragged by its middle it moves, clear of the taskbar', same(tintOn(await last(run.from, 'Virtual-1')), { x: 450, y: 700, w: 600, h: 350 }), tintOn(await last(run.from, 'Virtual-1')));
{
  const p = await buttonOn(run.from, 'Virtual-1', 'Place');
  await down('Virtual-1', p.x, p.y);
  await move('Virtual-1', p.x, p.y + 200);
  await up('Virtual-1');
  check('Place pressed and let go elsewhere is not Place, and a press on the bar beside it takes nothing', run.over === null && (await (async () => { await down('Virtual-1', p.x - 160, p.y); await move('Virtual-1', p.x - 60, p.y - 90); await up('Virtual-1'); return same(tintOn(await last(run.from, 'Virtual-1')), { x: 450, y: 700, w: 600, h: 350 }); })()));
}
await pressNew(run, 'Place');
check('Place answers with where it is, its page\'s area and how large that is', same(run.over.ok?.place, { screen: B, corner: 'bottom-left', offset: { x: 450, y: 0 }, size: { width: 576, height: 326 }, screenName: 'Screen B' }) && run.over.ok.output === 'Virtual-1' && Math.abs(run.over.ok.widthMm - 576 * (296 / 1080)) < 0.5 && Math.abs(run.over.ok.heightMm - 326 * (296 / 1080)) < 0.5, run.over);
check('…the overlay gone at once, with no surface made for any deck', (await overlaysGone(run.from)) && !(await frames()).slice(run.from).some((f) => f.type === 'W') && sessions.size === 2);

run = await beginNew({ name: 'A name far too long to be shown over a deck as small as this one is' });
await down('Virtual-1', 1900, 1045);
await move('Virtual-1', 1880, 1035);
await up('Virtual-1');
await sleep(200);
seen = await last(run.from, 'Virtual-1');
check('drawn very small, it is one key of 32 with its padding, on the screen; a name with no room is left out', same(tintOn(seen), { x: 1900 - 56, y: 1050 - 56, w: 56, h: 56 }) && shows(seen, DRAWN.name).length === 0, tintOn(seen));
await pressNew(run, 'Cancel');
check('Cancel: given up, the overlay gone', run.over.code === 'cancelled' && (await overlaysGone(run.from)), run.over);

console.log('…by finger');
run = await beginNew({});
await down('Virtual-1', 300, 300, FINGER);
await move('Virtual-1', 306, 300, FINGER);
check('a finger that has hardly moved draws nothing', tintOn(await last(run.from, 'Virtual-1')) === undefined);
await down('Virtual-1', 900, 900, FINGER + 1);
await move('Virtual-1', 700, 560, FINGER);
await up('Virtual-1', FINGER + 1);
await up('Virtual-1', FINGER);
await down('Virtual-1', 700 + 14, 560 + 14, FINGER);
await move('Virtual-1', 814, 614, FINGER);
await up('Virtual-1', FINGER);
check('it draws, a second one meanwhile does nothing, and it has its own reach of a handle', same(tintOn(await last(run.from, 'Virtual-1')), { x: 300, y: 300, w: 500, h: 300 }), tintOn(await last(run.from, 'Virtual-1')));
check('…and no bar with Done comes up for it', shows(await last(run.from, 'Virtual-1'), 'bar').length === 0);
await pressNew(run, 'Place', 'Virtual-1', FINGER);
check('…Place', run.over.ok?.place.size.width === 476, run.over);

console.log('…a grid');
const GRID = { columns: 6, rows: 2, key: 72 };
run = await beginNew({ output: 'Virtual-0', grid: GRID, background: { texture: 'builtin:brushed-aluminium' } });
seen = await last(run.from, 'Virtual-0');
check('there at its size, bottom right and clear of the taskbar, with its handles and its bar; every screen that is free has an overlay', same(deckOn(seen, 1.25), HOME) && shows(seen, 'handle').length === 8 && shows(seen, own(0).size).length === 1 && shows(seen, 'bar').length === 0 && same((await frames()).slice(run.from).filter((f) => f.type === 'start').map((f) => [f.output, f.keyboard]).sort(), [['Virtual-0', true], ['Virtual-1', false]]), seen);
check('…drawn at that screen\'s pixels, its background between the keys and the keys plain', (await frames()).slice(run.from).some((f) => f.type === 'S' && f.id === own(0).deck && f.w === 705 && f.h === 295 && f.middle[0] > 130 && f.middle[3] === 255), (await frames()).slice(run.from).filter((f) => f.type === 'S' && f.id === own(0).deck).map((f) => [f.w, f.h, f.middle]));
await down('Virtual-0', HOME.x + 48, HOME.y + 48);
await move('Virtual-0', 1536 + 600, 400);
await up('Virtual-0');
await sleep(250);
check('carried to another screen, its bar with it', same(deckOn(await last(run.from, 'Virtual-1'), 1), { x: 552, y: 352, w: 506, h: 178 }) && shows(await last(run.from, 'Virtual-1'), own(0).size).length === 1 && (await last(run.from, 'Virtual-0')).length === 0, await last(run.from, 'Virtual-0'));
await down('Virtual-1', 552 + 506, 352 + 178);
await move('Virtual-1', 552 + 506 + 180, 352 + 178 + 20);
await up('Virtual-1');
await sleep(250);
const larger = deckOn(await last(run.from, 'Virtual-1'), 1);
check('a handle changes the size of its keys, not how many: 6 × 2 of 99', larger.w === 6 * 99 + 5 * 13 + 24 && larger.h === 2 * 99 + 13 + 24, larger);
at = (await frames()).length;
await pressNew(run, 'Place');
const newPlace = run.over.ok?.place;
check('Place answers with where it is', newPlace?.screen === B && same(newPlace.size, { width: larger.w - 24, height: larger.h - 24 }), run.over);
await sleep(500);
let after = (await frames()).slice(at);
check('its picture stays, alone, until its deck is there', !after.some((f) => f.type === 'Q') && after.filter((f) => f.type === 'D').every((f) => f.alpha === 0) && same(after.filter((f) => f.type === 'A' && f.of === 'Virtual-1').at(-1).entries.map((e) => e.id), [own(0).deck]), after.map((f) => f.type).join(' '));
at = (await frames()).length;
void become({ [KEY]: {}, under: {}, made: { output: run.over.ok.output, place: newPlace } });
await until(async () => { const since = (await frames()).slice(at); const by = since.find((f) => f.type === 'start' && f.place)?.pid; return by !== undefined && since.some((f) => f.type === 'H' && f.on === false && f.by === by); });
const shownAt = Date.now();
await overlaysGone(run.from);
check('its deck there, they go at once, not when they would have anyway', Date.now() - shownAt < 600, Date.now() - shownAt);
after = (await frames()).slice(at);
const madeBy = after.find((f) => f.type === 'start' && f.place)?.pid;
check('…and only then do the overlays go', madeBy !== undefined && wentAfter(after, madeBy) && shownOn('made') === 'Virtual-1', after.map((f) => f.type).join(' '));
await become({ [KEY]: {}, under: {} });
run = await beginNew({ grid: GRID });
at = (await frames()).length;
await pressNew(run, 'Place');
const from0 = Date.now();
check('one never saved: the overlays go all the same', run.over.ok !== undefined && (await overlaysGone(run.from)) && Date.now() - from0 < 3500 && sessions.size === 2, Date.now() - from0);
await sleep(300);
run = await beginNew({ output: 'Virtual-0', grid: { columns: 24, rows: 12, key: 160 } });
seen = deckOn(await last(run.from, 'Virtual-0'), 1.25);
check('larger than its screen: the largest keys that fit, still in its corner', seen && seen.x >= 0 && seen.y >= 0 && seen.x + seen.w === 1536 - 24 && seen.y + seen.h === 820 - 24 && seen.w > 1300, seen);
{
  const p = await buttonOn(run.from, 'Virtual-0', 'Place');
  await down('Virtual-0', p.x - 190, p.y);
  await move('Virtual-0', p.x - 260, p.y + 20);
  await up('Virtual-0');
  check('…its bar over it, where a press is the bar\'s, and moves nothing', p.y > seen.y && p.y < seen.y + seen.h && same(deckOn(await last(run.from, 'Virtual-0'), 1.25), seen), [p, seen, deckOn(await last(run.from, 'Virtual-0'), 1.25)]);
}
await pressNew(run, 'Cancel', 'Virtual-0');
check('…Cancel', run.over.code === 'cancelled', run.over);

console.log('…with its name shown');
run = await beginNew({ output: 'Virtual-0', grid: GRID, showName: true });
seen = deckOn(await last(run.from, 'Virtual-0'), 1.25);
check('a grid: its keys as large, the deck a strip taller, and up from its corner', same(seen, { ...HOME, y: HOME.y - 36, h: HOME.h + 36 }), seen);
await pressNew(run, 'Place', 'Virtual-0');
check('…its page is its keys alone', same(run.over.ok?.place.size, { width: 482, height: 154 }), run.over);
await sleep(300);
await overlaysGone(run.from);
run = await beginNew({ showName: true });
await down('Virtual-1', 400, 150);
await move('Virtual-1', 1000, 450);
await up('Virtual-1');
await pressNew(run, 'Place');
check('drawn out: the strip is part of what was drawn', same(run.over.ok?.place.size, { width: 576, height: 300 - 24 - 36 }), run.over);

console.log('…given up');
reasons.length = 0;
for (const [name, how, then] of [
  ['Esc', () => tell('Virtual-1', { ev: 'esc' })],
  ['the one who asked gone', (r) => r.abort.abort()],
  ['the session locked', () => logind.lock(true), () => logind.lock(false)],
  ['the screen gone, or another size', () => tell('Virtual-1', { ev: 'output-lost' })],
]) {
  for (const grid of [undefined, GRID]) {
    run = await beginNew({ grid });
    await how(run);
    const ended = await until(() => run.over !== null);
    const gone = await overlaysGone(run.from);
    then?.();
    await sleep(250);
    const from1 = (await frames()).slice(run.from);
    check(`${name}, ${grid ? 'a grid' : 'one to be drawn out'}: cancelled, nothing left on any screen, no deck touched`, ended && run.over.code === 'cancelled' && gone && from1.filter((f) => f.type === 'A').at(-1).entries.length === 0 && !from1.some((f) => f.type === 'W') && sessions.size === 2, [run.over, from1.filter((f) => f.type === 'A').at(-1)]);
  }
}
check('…and the journal says why, each time', same(reasons, ['Esc', 'the one who asked has gone', 'the session is locked', 'the screen on Virtual-1 changed'].flatMap((why) => [why, why])), reasons);
check('a screen in use, or not there', same(await Promise.all(['Virtual-2', 'DP-7'].map((output) => driver.placeNew({ name: 'x', output }).then(() => 'ok', (err) => err.code))), ['not_found', 'not_found']));
await onDesks({ ...DESKS, 'Virtual-1': { off: true } });
{
  const from1 = (await frames()).length;
  const code = await driver.placeNew({ name: 'x', output: 'Virtual-1', grid: GRID }).then(() => 'ok', (err) => err.code);
  check('a screen turned off in the desktop\'s settings: it says so, and no other is left dimmed', code === 'action_failed' && (await until(async () => (await frames()).slice(from1).filter((f) => f.type === 'Q').length === 1)), [code, (await frames()).slice(from1).map((f) => f.type + (f.output ?? ''))]);
}
await onDesks(DESKS);

console.log('on GNOME');
{
  // Through X11: where the pointer is comes after "ready", always on the whole screen, and where the room starts is exact: here with a panel at the bottom too.
  const pointer = { ev: 'enter', dimmed: true, x: 300, y: 300 };
  const settles = (o, scale, n, want) => until(async () => same(deckOn(await last(run.from, o), scale, n), want), 2000);
  const GNOME = {
    'Virtual-0': { ...DESKS['Virtual-0'], before: undefined, surface: 'x11-window' },
    'Virtual-1': { ...DESKS['Virtual-1'], room: [1853, 1008], start: [67, 32], surface: 'x11-window', after: { ms: 350, events: [pointer] } },
  };
  await onDesks(GNOME);
  await become({ [KEY]: {}, away: AWAY });
  await sleep(300);
  run = await begin(2);
  let on = { 0: await last(run.from, 'Virtual-0'), 1: await last(run.from, 'Virtual-1') };
  check('the pointer told of a moment after the overlays are there: the bar is on its screen, and so is the deck whose own is missing', shows(on[1], 'bar').length === 1 && shows(on[0], 'bar').length === 0 && deckOn(on[1], 1, 1) !== null && same(deckOn(on[0], 1.25), HOME), on);
  all = (await frames()).slice(run.from);
  await tell('Virtual-0', pointer);
  await sleep(100);
  check('…and stays there as the pointer goes to another', shows(await last(run.from, 'Virtual-1'), 'bar').length === 1 && shows(await last(run.from, 'Virtual-0'), 'bar').length === 0);
  const [dims, known] = [all.filter((f) => f.type === 'D').map((f) => f.ms), all.find((f) => f.type === 'after')?.ms];
  check('…both dimmed at once, before it is known', dims.length === 2 && dims.every((ms) => ms < known), [dims, known]);
  // From the first screen onto that one's corner by the bar and the dock, and back.
  await down('Virtual-0', HOME.x + 48, HOME.y + 48);
  await move('Virtual-0', 1536 + 67 + 48 + 3, 32 + 48 + 4);
  const cornered = await settles('Virtual-1', 1, 0, { x: 0, y: 0, w: 506, h: 178 });
  seen = await last(run.from, 'Virtual-1');
  check('against the top bar and the dock: at the room\'s corner, each edge by its own name there', cornered && shows(seen, 'topBar').length === 1 && shows(seen, 'taskbar').length === 1 && shows(seen, 'screenEdge').length === 0 && shows(seen, 'taskbar')[0].w < shows(seen, 'topBar')[0].w, seen.map((e) => e.id));
  await move('Virtual-0', 1536 + 67 + 700, 32 + 400);
  await up('Virtual-0');
  // That screen's first word of the pointer comes now, a place on the whole of it: nothing to work out where its room starts from.
  await tell('Virtual-1', { ...pointer, x: 767, y: 432 });
  await down('Virtual-1', 700, 400);
  await move('Virtual-1', 700 - 1603, 400);
  check('let go over that screen, and dragged back: exact, by where its room was said to start', await settles('Virtual-0', 1.25, 0, { ...HOME, x: 700 - 48, y: 400 + 32 - 48 }), deckOn(await last(run.from, 'Virtual-0'), 1.25));
  await move('Virtual-1', 30, 20);
  await up('Virtual-1');
  await sleep(200);
  await pressDone(run, 'Virtual-1');
  const done2 = run.over.ok?.find((d) => d.deck === KEY);
  check('Done, near that corner: placed from the room\'s, not the screen\'s', done2?.output === 'Virtual-1' && done2.place.corner === 'top-left' && same(done2.place.offset, { x: 0, y: 0 }), run.over);
  await become({ [KEY]: {}, away: AWAY });
  await sleep(400);
  run = await begin(2);
  await down('Virtual-0', HOME.x + 48, HOME.y + 48);
  await move('Virtual-0', HOME.x - 252, HOME.y - 152);
  await up('Virtual-0');
  run.abort.abort();
  await until(() => run.over !== null);
  await sleep(400);
  // Each deck's own window is drawn a little before it is seen, through X11: the overlays with their pictures stay that much longer.
  const timed = async (since) => {
    const last = (await frames()).slice(since);
    return last.find((f) => f.type === 'Q' && f.of)?.ms - last.filter((f) => f.type === 'H' && !f.on).at(-1)?.ms;
  };
  const stayed = await timed(run.from);
  const put = (await frames()).slice(run.from).filter((f) => f.type === 'P').map((f) => f.place.split(',').slice(0, 3).join()).filter((p) => p !== 'top-left,5000,100').join();
  check('the overlays stay until the decks\' own windows can be seen', stayed >= 120 && stayed < 1000, stayed);
  check('no overlay says Esc there: the app that asked goes, and all is as it was', run.over.code === 'cancelled' && shownOn(KEY) === 'Virtual-0' && put === 'bottom-right,24,24' && (await until(() => !sessions.has('away'))), [run.over, put]);

  await onDesks({ ...GNOME, 'Virtual-1': { ...GNOME['Virtual-1'], after: undefined } });
  run = await begin(2);
  check('no pointer told of at all, as with none but a touchscreen: on the first screen', await until(async () => shows(await last(run.from, 'Virtual-0'), 'bar').length === 1, 2000), await last(run.from, 'Virtual-0'));
  run.abort.abort();
  await until(() => run.over !== null);
  await sleep(400);
  run = { from: (await frames()).length, over: null, abort: new AbortController() };
  void driver.place(run.abort.signal).then(() => (run.over = {}), (err) => (run.over = { code: err.code }));
  await until(async () => (await frames()).slice(run.from).filter((f) => f.type === 'D').length === 2);
  await sleep(300);
  const asked = Date.now();
  run.abort.abort();
  await until(() => run.over !== null);
  check('given up while that is waited for: at once', run.over?.code === 'cancelled' && Date.now() - asked < 300, [run.over, Date.now() - asked]);
  await sleep(400);
  // The room there is another, as when the dock goes: what was worked out for it is wrong.
  run = await begin(2);
  await tell('Virtual-1', { ev: 'ready', output: 'Virtual-1', scale: 1, surface: 'x11-window', screen: GNOME['Virtual-1'].screen, room: [1920, 1048], start: [0, 32] });
  check('its room another meanwhile: given up', await until(() => run.over?.code === 'cancelled', 2000), run.over);
  await sleep(400);

  // One plugged in and turned off in the desktop's settings, the first of them: no other is started in its place, since none has the keyboard.
  await sysfs.plug('DP-0', 'connected', monitor('0000', 'Closed'), ['1920x1080']);
  await onDesks({ ...GNOME, 'DP-0': { off: true } });
  await sleep(300);
  run = await begin(2);
  const helpers = (await frames()).slice(run.from).filter((f) => f.type === 'Q' || (f.type === 'start' && f.overlay && f.output !== 'DP-0'));
  check('a screen turned off in its settings: one overlay on each of the others, and the bar where the pointer is', helpers.map((f) => f.type).join() === 'start,start' && shows(await last(run.from, 'Virtual-1'), 'bar').length === 1, helpers);
  run.abort.abort();
  await until(() => run.over !== null);
  await sysfs.unplugConnector('DP-0');
  await sleep(400);

  // One screen: the bar can be on no other, so nothing is waited for.
  await sysfs.plug('Virtual-1', 'disconnected');
  await become({ [KEY]: {} });
  await sleep(300);
  await onDesks({ 'Virtual-0': GNOME['Virtual-0'] });
  const started = (await frames()).length;
  run = { from: started, over: null, abort: new AbortController() };
  void driver.place(run.abort.signal).then(() => (run.over = {}), (err) => (run.over = { code: err.code }));
  await until(async () => (await frames()).slice(started).some((f) => f.type === 'D'));
  check('one screen: its bar is there at once', await until(async () => shows(await last(started, 'Virtual-0'), 'bar').length === 1, 600), await last(started, 'Virtual-0'));
  run.abort.abort();
  await until(() => run.over !== null);
  await sleep(400);
  await sysfs.plug('Virtual-1', 'connected', monitor('0002', 'Screen B'), ['1920x1080']);
  await sleep(300);

  // At 150%, with room that starts between two of the screen's pixels: a deck is where its own window will be, whichever corner it is placed from.
  const { pixels } = await load('deck-place.js');
  const half = { screen: [0, 0, 1280, 720], room: [1213, 687], start: [67, 33], scale: 1.5, surface: 'x11-window' };
  await onDesks({ ...GNOME, 'Virtual-0': half });
  for (const [corner, x, y] of [['top-left', 11, 14], ['bottom-right', 20, 23]]) {
    await become({ [KEY]: { place: { ...PLACE, corner, offset: { x, y }, size: { width: 481, height: 153 } } } });
    await sleep(300);
    run = await begin(1);
    const [w, h] = [481 + 24, 153 + 24];
    const own1 = (start, room, at, size) => (corner === 'top-left' ? pixels(start + at, 1.5) : pixels(start + room - at, 1.5) - pixels(size, 1.5));
    const want = { x: own1(67, 1213, x, w) - pixels(67, 1.5) - pixels(29, 1.5), y: own1(33, 687, y, h) - pixels(33, 1.5) - pixels(17, 1.5) };
    const d = shows(await last(run.from, 'Virtual-0'), own(0).deck)[0];
    check(`at 150% beside a bar and a dock, ${corner}: its picture is at the very pixels of its own window`, d?.x === want.x && d.y === want.y, [d, want]);
    if (corner === 'bottom-right') {
      // Dragged to beside the other corner, it is placed from that one, and so drawn from it.
      const from = { x: 1213 - x - w, y: 687 - y - h };
      const px = (v) => v * (1.5 / DESKS['Virtual-0'].scale); // down() and move() count in that desk's pixels
      await down('Virtual-0', px(from.x + 48), px(from.y + 48));
      await move('Virtual-0', px(100 + 48), px(57 + 48));
      const there = { x: pixels(67 + 100, 1.5) - pixels(67, 1.5) - pixels(29, 1.5), y: pixels(33 + 57, 1.5) - pixels(33, 1.5) - pixels(17, 1.5) };
      const put = async () => shows(await last(run.from, 'Virtual-0'), own(0).deck)[0];
      check('…dragged to beside the other corner: as its window will be placed from that one', await until(async () => ((e) => e?.x === there.x && e.y === there.y)(await put()), 2000), [await put(), there]);
      await up('Virtual-0');
    }
    run.abort.abort();
    await until(() => run.over !== null);
    await sleep(400);
  }

  await become({ [KEY]: {}, away: AWAY });
  await onDesks({ ...GNOME, 'Virtual-0': { ...GNOME['Virtual-0'], after: { ms: 200, events: [pointer] } }, 'Virtual-1': { ...GNOME['Virtual-1'], after: undefined } });
  run = await beginNew({});
  await down('Virtual-1', -40, -20);
  await move('Virtual-1', 300, 200);
  await up('Virtual-1');
  check('drawn out from the bar\'s and the dock\'s own corner: from the room\'s', await until(async () => same(tintOn(await last(run.from, 'Virtual-1')), { x: 0, y: 0, w: 300, h: 200 }), 2000), tintOn(await last(run.from, 'Virtual-1')));
  await pressNew(run, 'Cancel');
  run = await beginNew({ grid: GRID });
  check('a new grid is on the screen chosen for it, wherever the pointer is', deckOn(await last(run.from, 'Virtual-1'), 1) !== null && (await last(run.from, 'Virtual-0')).length === 0, await last(run.from, 'Virtual-1'));
  await pressNew(run, 'Cancel');
  check('no stand-in said what GNOME\'s helper never does', !(await frames()).some((f) => f.type === 'never'), (await frames()).filter((f) => f.type === 'never'));
  await onDesks(DESKS);
}

console.log('the pointer on the second screen, on KDE');
{
  await become({ [KEY]: {}, under: {} });
  await onDesks({ ...DESKS, 'Virtual-0': { ...DESKS['Virtual-0'], before: undefined }, 'Virtual-1': { ...DESKS['Virtual-1'], before: [{ ev: 'enter', dimmed: true, x: 300, y: 330 }] } });
  run = await begin(2);
  check('told of before the overlay there is: the bar is on that screen', shows(await last(run.from, 'Virtual-1'), 'bar').length === 1 && shows(await last(run.from, 'Virtual-0'), 'bar').length === 0);
  // On a layer surface a deck is drawn where it is in the room, rounded once: its picture's place, in pixels.
  const plainly = shows(await last(run.from, 'Virtual-0'), own(0).deck)[0];
  check('…a deck\'s picture is at its place in the room, rounded to a pixel', plainly?.x === Math.round(HOME.x * 1.25) - Math.floor((29 * 150 + 60) / 120) && plainly.y === Math.round(HOME.y * 1.25) - Math.floor((17 * 150 + 60) / 120), plainly);
  // The same still pointer, told its place in the room: so that starts 30 down, below a taskbar along the top, and a deck dragged off it is that much lower.
  await tell('Virtual-1', { ev: 'enter', dimmed: false, x: 300, y: 300 });
  await down('Virtual-1', THERE.x + 48, THERE.y + 48);
  await move('Virtual-1', 400 + 48 - 1536, 200 + 48);
  await up('Virtual-1');
  check('…and where its room starts comes of the two places the pointer is told', await until(async () => same(deckOn(await last(run.from, 'Virtual-0'), 1.25, 1), { ...THERE, x: 400, y: 230 }), 2000), deckOn(await last(run.from, 'Virtual-0'), 1.25, 1));
  await giveUp(run);
}

console.log('no pointer told of, on KDE');
{
  // A layer surface has been told by the time it is there, or there is none on it: nothing is waited for.
  await become({ [KEY]: {}, under: {} });
  await onDesks({ ...DESKS, 'Virtual-0': { ...DESKS['Virtual-0'], before: undefined } });
  const from = (await frames()).length;
  run = { from, over: null, abort: new AbortController() };
  void driver.place(run.abort.signal).then(() => (run.over = {}), (err) => (run.over = { code: err.code }));
  await until(async () => (await frames()).slice(from).filter((f) => f.type === 'D').length === 2);
  check('the bar is on the first screen, at once', await until(async () => shows(await last(from, 'Virtual-0'), 'bar').length === 1, 600), await last(from, 'Virtual-0'));
  run.abort.abort();
  await until(() => run.over !== null);
  await sleep(400);
  await onDesks(DESKS);
}

console.log('refused');
await become({ [KEY]: {} });
power.setPower(KEY, false);
check('with none turned on', await driver.place().then(() => false, (err) => err.code === 'not_found'));
power.setPower(KEY, true);
await become({});
check('with none at all', await driver.place().then(() => false, (err) => err.code === 'not_found'));
check('this desktop can place one', (await driver.canPlace()) === true);
await useHelper(`FAKE_PANEL_FAIL=unplaceable ${FAKE}`);
config = validateConfig(configOf({ [KEY]: {} }));
check('a desktop that cannot', await createVirtualDriver(() => config).place().then(() => false, (err) => err.code === 'unplaceable'));
check('…nor make one', await createVirtualDriver(() => config).placeNew({ name: 'x', output: 'Virtual-1' }).then(() => false, (err) => err.code === 'unplaceable'));
check('…and it is said to be one', (await createVirtualDriver(() => config).canPlace()) === false);

for (const s of sessions.values()) await s.close();
input.stop();
await logind.stop();
await sleep(200);
await fs.rm(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failures === 0 ? '\nplacing: all checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
