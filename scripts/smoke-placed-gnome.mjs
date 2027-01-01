/**
 * Virtual decks on GNOME, whose compositor has no layer-shell: the real helper
 * (panel/x11.c) in a real gnome-shell with Xwayland, headless, on two screens,
 * at 100%, 125% and 150% (scripts/test/headless-gnome.mjs). What is checked is
 * what the screens show, by their own pixels, frame by frame. smoke-placed has
 * the same under KDE's KWin, and everything that no desktop changes.
 *
 * Five parts, each on a GNOME of its own:
 *
 * - window: the helper alone. A deck at its place to the pixel, clear of the top
 *   bar and the dock, its shadow over them and never on the next screen; the
 *   screen shows the pixels it was given, exactly at 100%, as near as can be at
 *   125% and 150%; it follows its screen, and is not on another while its own is
 *   away; the one shown last is on top; above a fullscreen window; not in the
 *   overview, on every workspace, in no list; never the keyboard, however it
 *   comes and goes; nothing shown before there is a window manager (a window
 *   there crashes Xwayland, and GNOME with it); one finger without libXi; no X11
 *   library linked;
 * - overlay: what a deck is placed on, the helper alone. The whole screen dimmed,
 *   the top bar and the dock with it, which GNOME goes on showing; each picture at
 *   its place in the room they leave, to the pixel, at each scaling; a press
 *   followed past its edge onto the next screen, exactly; its last row like the
 *   others; where the pointer is as it comes, and not where X11 thinks it is; never
 *   the keyboard; the room changed, or its screen gone, said so;
 * - placing: Reposition… and adding a deck, by the real driver on real overlays, with
 *   the mouse and a finger: between two screens at two scalings, against the bar and
 *   the dock, resized, Done and given up, a lock, the overview, a deck whose screen is
 *   missing, one drawn out and a grid; the deck there in every frame as its own window
 *   takes over;
 * - placed: the real driver and session. A click and a finger reach the key under
 *   them, and what is clear lets them through; two fingers; the lock; a slider by
 *   mouse and by finger, past the deck's edge; the wheel; Turn off; a page
 *   changed in one frame; dimmed; asleep, and woken; at rest, no CPU time;
 * - touchscreen: a deck that fills its screen, through the same window: drawn at
 *   the screen's own pixels whatever it was laid out at, touched through its own
 *   touchscreen with several fingers, see-through, dimmed, its screen gone and back.
 *
 * On this machine's GNOME, or in an Ubuntu container; skipped, saying so, with
 * neither, or without the helper's build.
 *
 *   make -C panel && npm run build:ts && node scripts/smoke-placed-gnome.mjs [window|placed|touchscreen|overlay|placing]
 *   DECKHAND_GNOME=container for the container
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { inside, startGnome } from './test/headless-gnome.mjs';
import { arrangedInABurst, LAST } from './test/arrangements.mjs';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const HELPER = path.join(REPO, 'panel/deckhand-panel');
const PARTS = ['window', 'placed', 'touchscreen', 'overlay', 'placing'];
const part = process.argv[2];

if (part && !PARTS.includes(part)) {
  console.error(`placed-gnome: no part "${part}": ${PARTS.join(', ')}`);
  process.exit(2);
}
if (!existsSync(HELPER)) {
  console.log('placed-gnome: skipped — no helper built (make -C panel)');
  process.exit(0);
}
const ran = await inside(import.meta.url);
if (ran?.skipped) {
  console.log(`placed-gnome: skipped — ${ran.skipped}`);
  process.exit(0);
}
if (ran) process.exit(ran.code);
if (!part) {
  // One after the other: two GNOMEs at once are a gigabyte and more of a small machine's memory.
  let failed = 0;
  for (const name of PARTS) {
    const child = spawn(process.execPath, [...process.execArgv, process.argv[1], name], { stdio: ['ignore', 'inherit', 'inherit'] });
    if ((await new Promise((resolve) => child.on('close', resolve))) !== 0) failed++;
  }
  console.log(failed === 0 ? '\nplaced-gnome: all checks passed' : `\nplaced-gnome: ${failed} of ${PARTS.length} parts failed`);
  process.exit(failed === 0 ? 0 : 1);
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

const TMP = await fs.mkdtemp(path.join(os.tmpdir(), `dh-gnome-${part}-`));
const began = Date.now();
const SCREENS = [{ width: 1920, height: 1080, scale: 1 }, { width: 1920, height: 720, scale: 1.5 }];
const cleared = () => rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
/** Off but where they are asked for: one like the first, and one that can be scaled above 200%, which only a larger one can. */
const MORE = { window: [SCREENS[0], { width: 2560, height: 1440, scale: 1 }], placed: [], touchscreen: [{ width: 2560, height: 1440, scale: 1 }], overlay: [], placing: [] }[part];
const starting = startGnome({ dir: TMP, screens: [...SCREENS, ...MORE] });
// However it ends, while GNOME is starting too; and after GNOME's own, which was asked for first.
process.on('exit', cleared);
const gnome = await starting;
const { pointer } = gnome;
/** The upper screen, with the top bar and the dock, and the lower, at a scaling of its own. */
const [MAIN, OTHER, ...more] = (await gnome.screens()).map((s) => s.connector);
const [TWIN, LARGE] = [more[0], more.at(-1)];
if (more.length > 0) await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.5 }]);
console.log(`${part} (GNOME${gnome.ubuntu ? ', Ubuntu\'s own session' : ''}, up in ${((Date.now() - began) / 1000).toFixed(1)} s)`);
Object.assign(process.env, gnome.env);

const load = (file) => import(path.join(REPO, 'dist', file));
const { arrangeFrame, brightnessFrame, canvasFrame, dimFrame, followFrame, groundFrame, imageFrame, lockFrame, placeFrame, quitFrame, spriteFrameParts, touchFrame, whereFrame } = await load('drivers/panel-frames.js');
const { pixels } = await load('deck-place.js');

/** The real helper by itself, everything it says kept. */
class Helper {
  events = [];
  errors = '';
  constructor(args, env = {}) {
    this.proc = spawn(HELPER, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    readline.createInterface({ input: this.proc.stdout }).on('line', (line) => this.events.push(JSON.parse(line)));
    this.proc.stderr.on('data', (chunk) => (this.errors += chunk));
    this.proc.stdin.on('error', () => undefined);
    this.gone = new Promise((resolve) => this.proc.on('exit', resolve));
  }
  said(ev) {
    return this.events.filter((e) => e.ev === ev);
  }
  ready(n = 1, ms = 6000) {
    return until(() => this.said('ready').length >= n || this.proc.exitCode !== null, ms).then(() => this.said('ready')[n - 1]);
  }
  send(...frames) {
    for (const frame of frames) this.proc.stdin.write(frame);
  }
  /** A picture of the whole deck, as the daemon sends one; `rgba` as made for its size. */
  show(rgba, ready = this.said('ready').at(-1)) {
    const [width, height] = ready.pixels ?? [ready.width, ready.height];
    this.send(canvasFrame(width, height), groundFrame([0, 0, 0], 255, { width, height, rgba: typeof rgba === 'function' ? rgba(width, height, ready.scale) : rgba }));
  }
  /** What it says while something is done. */
  async during(fn, wait = 150) {
    const n = this.events.length;
    await fn();
    await sleep(wait);
    return this.events.slice(n);
  }
  async quit() {
    this.send(quitFrame());
    this.proc.stdin.end();
    return this.gone;
  }
}
const filled = (color, alpha = 255) => (w, h) => Buffer.alloc(w * h * 4, Buffer.from([...color, alpha]));
const near = (frame, i, color, by = 1) => Math.abs(frame.data[i] - color[0]) <= by && Math.abs(frame.data[i + 1] - color[1]) <= by && Math.abs(frame.data[i + 2] - color[2]) <= by;
/** Where a colour is on a recorded frame: [left, top, right, bottom), or null. */
function boxOf(frame, color, by) {
  let box = null;
  for (let y = 0; y < frame.height; y++)
    for (let x = 0; x < frame.width; x++) {
      if (!near(frame, (y * frame.width + x) * 4, color, by)) continue;
      box ??= [x, y, x, y];
      box = [Math.min(box[0], x), box[1], Math.max(box[2], x + 1), y + 1];
    }
  return box;
}
/** Once a screen shows what is waited for; its frame, or false. */
async function shows(connector, test, ms = 4000, options) {
  const recorder = await gnome.record(connector, options);
  try {
    return await recorder.shows(test, ms);
  } finally {
    await recorder.close();
  }
}
async function nowOn(connector, options) {
  const recorder = await gnome.record(connector, options);
  const frame = await recorder.latest();
  await recorder.close();
  return frame;
}

/** An ordinary window, that says what it is given. GTK comes with GNOME Shell. */
async function openWindow(title, { fullscreen = false } = {}) {
  const proc = spawn('gjs', ['-c', `
    imports.gi.versions.Gtk = imports.gi.versions.Gdk = '4.0';
    const { Gdk, Gio, Gtk } = imports.gi;
    const app = new Gtk.Application({ application_id: 'deckhand.test.w' + ${JSON.stringify(title.replace(/\W/g, ''))}, flags: Gio.ApplicationFlags.NON_UNIQUE });
    app.connect('activate', () => {
      const w = new Gtk.ApplicationWindow({ application: app, title: ${JSON.stringify(title)}, default_width: 500, default_height: 300 });
      w.set_child(new Gtk.DrawingArea());
      const keys = new Gtk.EventControllerKey();
      keys.connect('key-pressed', (c, val, code) => { print('key ' + (code - 8)); return false; });
      w.add_controller(keys);
      const click = new Gtk.GestureClick({ button: 0 });
      click.connect('pressed', () => print('pressed'));
      w.add_controller(click);
      ${fullscreen ? 'w.fullscreen();' : ''}
      w.present();
    });
    app.run([]);`], { env: { ...process.env, GDK_BACKEND: 'wayland' }, stdio: ['ignore', 'pipe', 'ignore'] });
  const heard = [];
  readline.createInterface({ input: proc.stdout }).on('line', (line) => heard.push(line));
  if (!(await until(async () => (await gnome.focused()) === title, 15_000))) throw new Error(`the window "${title}" did not open`);
  return { heard, keys: () => heard.filter((l) => l.startsWith('key')).length, close: () => (proc.kill(), new Promise((resolve) => proc.on('exit', resolve))) };
}
/** What another X11 program there does or sees (gnome/x11-program.py). */
const x11Program = (...args) => execFileSync('python3', [path.join(REPO, 'scripts/test/gnome/x11-program.py'), ...args.map(String)]).toString().trim();
const type = async (code = 30) => {
  await pointer.key(code, true);
  await pointer.key(code, false);
  await sleep(120);
};

/** A tile of two stripes side by side, `stripe` pixels each; and how often a row of a frame goes from one to the other. */
async function stripedTile(name, stripe) {
  const sharp = createRequire(import.meta.url)('sharp');
  const file = path.join(TMP, name);
  await sharp(Buffer.from(Array.from({ length: stripe * 2 * 8 }, (_, i) => (i % (stripe * 2) < stripe ? [200, 40, 30] : [30, 60, 190])).flat()), { raw: { width: stripe * 2, height: 8, channels: 3 } }).png().toFile(file);
  return file;
}
const turnsIn = (frame, y, from, to) => Array.from({ length: to - from - 1 }, (_, i) => (y * frame.width + from + i) * 4).filter((at) => frame.data[at] > 115 !== frame.data[at + 4] > 115).length;
/** None of them in the desktop's own icons or background. */
const BLUE = [41, 91, 163];
const RED = [203, 43, 47];
const GREEN = [37, 171, 61];
/** How far a colour's edge is from it where the picture is not one to one: a sixth given up at most. */
const EDGE = 45;

async function windowPart() {
  const noise = (from, to) => (w, h) => {
    // The same every time: a run that fails can be looked into.
    let seed = 7;
    const data = Buffer.alloc(w * h * 4, 255);
    for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) data[i * 4 + c] = from + ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % (to - from + 1);
    return data;
  };
  /** How far a part of a screen is from a picture: the worst, and the share of it more than one of 255 off. `rim` pixels of its edge left out. */
  const offBy = (frame, left, top, rgba, w, h, rim) => {
    let worst = 0, more = 0, n = 0;
    for (let y = rim; y < h - rim; y++)
      for (let x = rim; x < w - rim; x++, n++) {
        let off = 0;
        for (let c = 0; c < 3; c++) off = Math.max(off, Math.abs(frame.data[((top + y) * frame.width + left + x) * 4 + c] - rgba[(y * w + x) * 4 + c]));
        worst = Math.max(worst, off);
        if (off > 1) more++;
      }
    return { worst, more: more / n };
  };

  console.log('nothing asked of a desktop that has no X11');
  {
    const without = { DISPLAY: '', WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY };
    const can = (env) => spawnSync(HELPER, ['--can-place'], { env: { ...process.env, ...env } }).stdout.toString().trim();
    check('this desktop can place a deck', can({}) === '{"ev":"can-place"}', can({}));
    check('…and could not without X11', can(without) === '{"ev":"unplaceable"}', can(without));
    const placed = spawnSync(HELPER, ['--output', OTHER, '--place', 'top-left,10,10,100,100,0,0,0,0,0,1'], { env: { ...process.env, ...without } });
    check('…a placed deck says so and exits 6', placed.status === 6 && /"unplaceable"/.test(placed.stdout.toString()), [placed.status, placed.stdout.toString()]);
    const over = spawnSync(HELPER, ['--output', OTHER, '--overlay', '--keyboard'], { env: { ...process.env, ...without } });
    check('…and so does what one is placed on', over.status === 6 && /"unplaceable"/.test(over.stdout.toString()), [over.status, over.stdout.toString()]);
    const whole = new Helper(['--output', OTHER], without);
    check('…and one that fills its screen has the window it had', (await whole.ready())?.surface === 'fullscreen-window', whole.events);
    await whole.quit();
    const linked = execFileSync('ldd', [HELPER]).toString();
    check('the helper is linked to no X11 library, nor to anything new', !/libX|libxcb|libdl/.test(linked) && /libwayland-client/.test(linked), linked);
  }

  console.log('nothing shown before there is a window manager');
  {
    // A server of its own with none, on this GNOME: the window shown there crashes it, as it would GNOME's own Xwayland at a login, and then GNOME.
    const display = 90 + (process.pid % 100);
    const socket = `/tmp/.X11-unix/X${display}`;
    for (const [what, args] of [['one that fills its screen', []], ['a placed one', ['--place', 'top-left,10,10,100,100,0,0,0,0,0,1']], ['the placing overlay', ['--overlay', '--keyboard']]]) {
      const server = spawn('Xwayland', [`:${display}`, '-rootless', '-noreset', '-ac'], { stdio: 'ignore' });
      const crashed = () => server.exitCode !== null || server.signalCode !== null;
      await until(() => existsSync(socket) || crashed());
      await sleep(200);
      const helper = new Helper(['--output', OTHER, ...args], { DISPLAY: `:${display}`, XAUTHORITY: '' });
      const ready = await helper.ready();
      if (args.length > 0) check(`${what} says why it is not shown`, helper.proc.exitCode === 3 && /no window manager/.test(helper.events[0]?.message ?? ''), [helper.proc.exitCode, helper.events]);
      else check(`${what} is shown the other way`, ready?.surface === 'fullscreen-window', helper.events);
      await helper.quit();
      await sleep(150);
      check('…and the server lives', !crashed());
      if (args.length === 0) {
        // Its screen unplugged while it still waits for one: it ends, and says why, as when there is none to begin with.
        const unplugged = new Helper(['--output', OTHER], { DISPLAY: `:${display}`, XAUTHORITY: '' });
        await sleep(600);
        await gnome.layout([{ connector: MAIN, scale: 1 }]);
        const code = await Promise.race([unplugged.gone, sleep(6000)]);
        check('…and its screen unplugged meanwhile: it says there is no such screen', code === 2 && /no output named/.test(unplugged.events[0]?.message ?? ''), [code, unplugged.proc.signalCode, unplugged.events]);
        await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.5 }]);
      }
      server.kill();
      await until(crashed);
    }
  }

  console.log('its place and its pixels');
  const bar = JSON.parse(JSON.stringify(await gnome.ask('(() => { const a = Main.layoutManager.getWorkAreaForMonitor(0); return [a.x, a.y, a.width, a.height]; })()')));
  if (gnome.ubuntu) check('the main screen has a top bar, and a dock at its left', bar[0] > 0 && bar[1] > 0, bar);
  for (const scale of [1, 1.25, 1.5]) {
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale }]);
    const [w, h] = [1920 / scale, 720 / scale];
    const percent = `${scale * 100}%`;
    for (const [corner, x, y] of [['top-left', 25, 31], ['bottom-right', 31, 17]]) {
      const deck = new Helper(['--output', OTHER, '--place', `${corner},${x},${y},201,101,0,0,0,0,0,1`]);
      const ready = await deck.ready();
      const size = [pixels(201, scale), pixels(101, scale)];
      const left = corner === 'top-left' ? pixels(x, scale) : pixels(w - x, scale) - size[0];
      const top = corner === 'top-left' ? pixels(y, scale) : pixels(h - y, scale) - size[1];
      if (corner === 'top-left') check(`${percent}: drawn at the screen's own pixels`, ready.surface === 'x11-window' && ready.scale === scale && ready.width === size[0] && ready.height === size[1], ready);
      deck.show(filled(BLUE));
      const at = JSON.stringify([left, top, left + size[0], top + size[1]]);
      const frame = await shows(OTHER, (f) => JSON.stringify(boxOf(f, BLUE, EDGE)) === at);
      check(`${percent}, ${corner}: at its place, to the pixel`, frame !== false, frame || [at, boxOf(await nowOn(OTHER), BLUE, EDGE)]);
      for (const [what, from, to, most] of [['middling colours come out as they went in', 90, 165, 0.001], ['any colours at all', 0, 255, 1]]) {
        const rgba = noise(from, to)(...size);
        deck.show(rgba);
        let off;
        await shows(OTHER, (f) => (off = offBy(f, 0, 0, rgba, ...size, 3)).worst <= (from === 0 && scale !== 1 ? 90 : 2), 4000, { area: [left, top, ...size] });
        if (scale === 1) check(`${percent}, ${corner}: ${what === 'any colours at all' ? 'any colours at all come out' : what}, exactly`, off.worst === 0, off);
        else if (from !== 0) check(`${percent}, ${corner}: ${what}`, off.worst <= 2 && off.more <= most, off);
        else check(`${percent}, ${corner}: any colours at all, the worst within what the filter must lose`, off.worst <= 90 && off.more < 0.6, off);
      }
      await deck.quit();
    }
  }

  console.log('beside a screen at 250%, for which X11 has three of its pixels to a unit; and at 133%');
  for (const [scale, what, from, to, most] of [[1, 'middling colours come out as they went in', 90, 165, 2], [1, 'any colours at all, the worst within what the filter must lose', 0, 255, 64], [1.5, 'any colours at all, exactly', 0, 255, 0]]) {
    await gnome.layout([{ connector: LARGE, scale: 2.5 }, { connector: OTHER, scale }]);
    const deck = new Helper(['--output', OTHER, '--place', 'top-left,24,30,200,100,0,0,0,0,0,1']);
    const ready = await deck.ready();
    const size = [200 * scale, 100 * scale];
    const rgba = noise(from, to)(ready.width, ready.height);
    deck.show(rgba);
    let off = null;
    const area = [24 * scale, 30 * scale, ...size];
    await shows(OTHER, (f) => (off = offBy(f, 0, 0, rgba, ...size, 2)).worst <= most, 4000, { area });
    check(`${scale * 100}%: drawn at the screen's own pixels: ${what}`, ready.scale === scale && ready.width === size[0] && off.worst <= most, [ready, off]);
    await deck.quit();
  }
  {
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 4 / 3 }]);
    const deck = new Helper(['--output', OTHER, '--place', 'top-left,24,30,201,102,0,0,0,0,0,1']);
    const ready = await deck.ready();
    deck.show(filled(BLUE));
    const box = await shows(OTHER, (f) => boxOf(f, BLUE, EDGE) !== null) && boxOf(await nowOn(OTHER), BLUE, EDGE);
    check('133%: drawn at X11\'s own, told as such, and at its place', ready.scale === 2 && Math.abs(ready.screenScale - 4 / 3) < 0.001 && box && [32, 40, 300, 176].every((n, i) => Math.abs(box[i] - n) <= 1), [ready, box]);
    const n = deck.said('ready').length;
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 5 / 3 }]);
    check('…and at 167%, its picture the same size: told of that', Math.abs(((await deck.ready(n + 1))?.screenScale ?? 0) - 5 / 3) < 0.001, deck.said('ready'));
    await deck.quit();
  }

  console.log('beside the top bar, the dock and the next screen');
  {
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.5 }]);
    const MAGENTA = [220, 0, 220];
    /** A deck in blue with all the room of its shadow in another colour, so that any of it can be seen. */
    const shadowed = (room) => (w, h) => {
      const data = filled(MAGENTA)(w, h);
      for (let y = room.top; y < h - room.bottom; y++) for (let x = room.left; x < w - room.right; x++) data.set(BLUE, (y * w + x) * 4);
      return data;
    };
    const deck = new Helper(['--output', MAIN, '--place', 'top-left,10,12,200,100,29,17,29,41,0,1']);
    await deck.ready();
    deck.show(shadowed({ left: 29, top: 17, right: 29, bottom: 41 }));
    const at = [bar[0] + 10, bar[1] + 12];
    let frame = await shows(MAIN, (f) => boxOf(f, BLUE)?.join() === [...at, at[0] + 200, at[1] + 100].join());
    check('clear of the bar and the dock by its offset', frame !== false, boxOf(await nowOn(MAIN), BLUE));
    if (gnome.ubuntu && frame) check('…its shadow over them', boxOf(frame, MAGENTA)[0] === Math.max(0, at[0] - 29) && boxOf(frame, MAGENTA)[1] === Math.max(0, at[1] - 17) && at[0] - 29 < bar[0], [boxOf(frame, MAGENTA), bar]);
    // At the lower edge, which the other screen is under.
    deck.send(placeFrame('bottom-right,0,0,200,100,29,17,29,41,0,1'));
    frame = await shows(MAIN, (f) => boxOf(f, BLUE)?.join() === '1720,980,1920,1080');
    check('moved to a corner of the screen, with nothing to draw again', frame !== false && deck.said('ready').length === 1, [boxOf(await nowOn(MAIN), BLUE), deck.said('ready').length]);
    check('…its shadow above it and beside it, and none of it on the screen below', frame && boxOf(frame, MAGENTA)[0] === 1691 && boxOf(await nowOn(OTHER), MAGENTA) === null, frame && [boxOf(frame, MAGENTA), boxOf(await nowOn(OTHER), MAGENTA)]);
    // A deck that hangs over the edge, as one given a name strip can, is cut there too.
    deck.send(placeFrame('top-left,0,970,200,100,0,0,0,0,0,1'));
    await deck.ready(2);
    deck.show(filled(BLUE));
    check('one that hangs over the edge of its screen is cut there', (await shows(MAIN, (f) => boxOf(f, BLUE)?.[3] === 1080)) !== false, boxOf(await nowOn(MAIN), BLUE));
    check('…and not on the next', boxOf(await nowOn(OTHER), BLUE) === null);

    // As large again as it was with its shadow, and none now: the picture is the same size, and another one all the same.
    let asked = deck.said('ready').length + 1;
    deck.send(placeFrame('top-left,300,200,200,100,29,17,29,41,0,1'));
    await deck.ready(asked);
    deck.show(filled(BLUE));
    deck.send(placeFrame('top-left,300,200,258,158,0,0,0,0,0,1'));
    check('its shadow gone and as much larger: it asks for its picture again', (await deck.ready(++asked, 2000)) !== undefined, deck.said('ready').length);

    // Told of one size, and before that is drawn of another place: what is there stays as it is until its picture comes.
    deck.send(placeFrame('top-left,300,200,200,100,0,0,0,0,0,1'));
    await deck.ready(++asked);
    deck.show(filled(GREEN));
    const [gx, gy] = [bar[0] + 300, bar[1] + 200];
    await shows(MAIN, (f) => boxOf(f, GREEN)?.join() === [gx, gy, gx + 200, gy + 100].join());
    deck.send(placeFrame('top-left,300,200,100,60,0,0,0,0,0,1'));
    await deck.ready(++asked);
    deck.send(placeFrame('top-left,500,200,100,60,0,0,0,0,0,1'));
    await sleep(300);
    check('moved before its new size is drawn: the old picture is not seen cut, nor elsewhere', boxOf(await nowOn(MAIN), GREEN)?.join() === [gx, gy, gx + 200, gy + 100].join(), boxOf(await nowOn(MAIN), GREEN));
    deck.show(filled(GREEN));
    check('…and it is there once it is', (await shows(MAIN, (f) => boxOf(f, GREEN)?.join() === [gx + 200, gy, gx + 300, gy + 60].join())) !== false, boxOf(await nowOn(MAIN), GREEN));

    // Cut at its left and its top, by a part of a step: one key drawn again, and a click, are where they should be all the same.
    deck.send(whereFrame(OTHER));
    deck.send(placeFrame('top-left,5,3,200,100,29,17,29,41,0,1'));
    const cut = await until(() => deck.said('ready').at(-1).output === OTHER) && deck.said('ready').at(-1);
    deck.show(shadowed({ left: pixels(29, 1.5), top: pixels(17, 1.5), right: cut.width - pixels(29, 1.5) - pixels(200, 1.5), bottom: cut.height - pixels(17, 1.5) - pixels(100, 1.5) }), cut);
    const [x0, y0] = [pixels(5, 1.5), pixels(3, 1.5)];
    check('at a corner of the other screen, its shadow cut at both edges', (await shows(OTHER, (f) => boxOf(f, BLUE, EDGE)?.join() === [x0, y0, x0 + 300, y0 + 150].join())) !== false, boxOf(await nowOn(OTHER), BLUE, EDGE));
    deck.send(imageFrame(pixels(29, 1.5) + 31, pixels(17, 1.5) + 40, 50, 30, filled(GREEN)(50, 30)));
    check('…a key drawn on it is where it was put', (await shows(OTHER, (f) => boxOf(f, GREEN, EDGE)?.join() === [x0 + 31, y0 + 40, x0 + 81, y0 + 70].join())) !== false, boxOf(await nowOn(OTHER), GREEN, EDGE));
    const hit = (await deck.during(() => pointer.click((x0 + 40.5) / 1.5, 1080 + (y0 + 50.5) / 1.5))).find((e) => e.edge === 'down');
    check('…and a click on that is told at it', hit && Math.abs(hit.x - (pixels(29, 1.5) + 40)) <= 1.5 && Math.abs(hit.y - (pixels(17, 1.5) + 50)) <= 1.5, hit);
    deck.send(whereFrame(MAIN));
    await until(() => deck.said('ready').at(-1).output === MAIN);
    deck.show(filled(BLUE));

    // On the lock screen there is no dock, and it comes back in steps after: a deck beside it is not to be seen to move.
    const readies = deck.said('ready').length + 1;
    deck.send(placeFrame('top-left,24,24,200,100,0,0,0,0,0,1'));
    await deck.ready(readies);
    deck.show(filled(BLUE));
    await shows(MAIN, (f) => boxOf(f, BLUE)?.join() === [bar[0] + 24, bar[1] + 24, bar[0] + 224, bar[1] + 124].join());
    await gnome.ask(`(() => {
      global.test.seen = [];
      global.test.watch = global.stage.connect('after-paint', () => {
        const at = global.get_window_actors().find((a) => a.meta_window.title === 'Deckhand panel')?.meta_window.get_frame_rect();
        global.test.seen.push([global.top_window_group.visible, at ? at.x + ',' + at.y : null, Main.layoutManager.getWorkAreaForMonitor(0).x]);
      });
    })()`);
    deck.send(lockFrame(true));
    await gnome.lock(true);
    await sleep(300);
    // GNOME says it is unlocked once its own part is done, the dock on its way back by then.
    await gnome.lock(false);
    deck.send(lockFrame(false));
    await sleep(2000);
    const seen = await gnome.ask('(() => { global.stage.disconnect(global.test.watch); return global.test.seen; })()');
    const places = [...new Set(seen.map(([, at]) => at))];
    if (gnome.ubuntu) check('the dock goes for the lock screen, and comes back', new Set(seen.map(([, , room]) => room)).size > 1, seen.map(([, , room]) => room));
    check('…and the deck beside it is at its place in every frame', places.length === 1 && places[0] === `${bar[0] + 24},${bar[1] + 24}`, places);
    // A busy machine takes its time over those steps: here one bar goes, and comes back in two, the last late.
    const barAt = async (height) => gnome.ask(`(() => {
      const { St } = imports.gi;
      if (!global.test.bar) Main.layoutManager.addChrome(global.test.bar = new St.Widget({ x: 0, y: 0, width: 1920, height: 1, opacity: 0 }), { affectsStruts: true });
      global.test.bar.height = ${height};
    })()`);
    const placeNow = () => gnome.ask(`(() => { const at = global.get_window_actors().find((a) => a.meta_window.title === 'Deckhand panel')?.meta_window.get_frame_rect(); return at ? at.x + ',' + at.y : null; })()`);
    await barAt(90);
    check('a bar that is taller than the top bar: clear of it', await until(async () => (await placeNow()) === `${bar[0] + 24},114`), await placeNow());
    deck.send(lockFrame(true));
    await barAt(1);
    await sleep(200);
    deck.send(lockFrame(false));
    const late = new Set();
    const watched = (async () => {
      for (const end = Date.now() + 2800; Date.now() < end; await sleep(20)) late.add(await placeNow());
    })();
    await sleep(400);
    await barAt(60);
    await sleep(800);
    await barAt(90);
    await watched;
    check('…back in two steps after a lock, the last of them late: the deck has not moved', [...late].join(' ') === `${bar[0] + 24},114`, [...late]);
    await gnome.ask('(() => { Main.layoutManager.removeChrome(global.test.bar); global.test.bar.destroy(); global.test.bar = null; })()');
    check('…and has that room when it is gone for good', await until(async () => (await placeNow()) === `${bar[0] + 24},${bar[1] + 24}`), await placeNow());
    // The dock put away for good is another matter: the deck has that room.
    if (gnome.ubuntu) {
      await gnome.ask(`(() => { const e = Main.extensionManager.lookup('ubuntu-dock@ubuntu.com'); return Main.extensionManager.disableExtension(e.uuid); })()`);
      check('a dock that goes while it is not locked: the deck moves to its room', (await shows(MAIN, (f) => boxOf(f, BLUE)?.join() === [24, bar[1] + 24, 224, bar[1] + 124].join())) !== false && deck.said('ready').length === readies, [boxOf(await nowOn(MAIN), BLUE), deck.said('ready').length]);
      await gnome.ask(`Main.extensionManager.enableExtension('ubuntu-dock@ubuntu.com')`);
      check('…and back out of its way', (await shows(MAIN, (f) => boxOf(f, BLUE)?.join() === [bar[0] + 24, bar[1] + 24, bar[0] + 224, bar[1] + 124].join())) !== false, boxOf(await nowOn(MAIN), BLUE));
    }
    await deck.quit();

    // Two screens of one size, one of them with the bar and the dock: the room is each one's own.
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: TWIN, scale: 1 }]);
    const moved = new Helper(['--output', TWIN, '--place', 'top-left,10,12,200,100,0,0,0,0,0,1']);
    for (const [n, what, screen, x, y] of [[1, 'on a screen with neither: at its offset', TWIN, 10, 12], [2, '…moved to one of the same size that has both: clear of them', MAIN, bar[0] + 10, bar[1] + 12], [3, '…and back', TWIN, 10, 12]]) {
      if (n > 1) moved.send(whereFrame(screen));
      await moved.ready(n);
      moved.show(filled(BLUE));
      check(what, (await shows(screen, (f) => boxOf(f, BLUE)?.join() === [x, y, x + 200, y + 100].join(), 2000)) !== false, boxOf(await nowOn(screen), BLUE));
    }
    await moved.quit();
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.5 }]);
  }

  console.log('it follows its screen');
  {
    const deck = new Helper(['--output', OTHER, '--place', 'bottom-right,30,20,300,200,0,0,0,0,0,1']);
    const again = () => deck.show(filled(BLUE));
    let readies = 1;
    await deck.ready();
    again();
    const expect = async (what, box, { ready = false, lost = false } = {}) => {
      if (lost) check(`${what}: it says its screen went, and stays`, (await until(() => deck.said('output-lost').length === 1)) && deck.proc.exitCode === null, deck.events);
      if (ready) {
        check(`${what}: it asks for its picture again`, (await deck.ready(++readies)) !== undefined, deck.events);
        again();
      }
      // Without its left and its top: the dock and the bar are there while it is the only one.
      const right = { area: [600, 100, 1320, 620] };
      const want = [box[0] - 600, box[1] - 100, box[2] - 600, box[3] - 100].join();
      const frame = await shows(OTHER, (f) => boxOf(f, BLUE, EDGE)?.join() === want, 4000, right);
      check(`${what}: at its place`, frame !== false, [want, boxOf(await nowOn(OTHER, right), BLUE, EDGE)]);
    };
    await expect('as it appears', [1425, 390, 1875, 690]);
    await gnome.layout([{ connector: MAIN, scale: 1.25 }, { connector: OTHER, scale: 1.5 }]);
    await expect('the other screen scaled', [1425, 390, 1875, 690]);
    await gnome.layout([{ connector: OTHER, scale: 1.5 }]);
    await expect('the other screen gone', [1425, 390, 1875, 690]);
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.5 }]);
    await expect('and back', [1425, 390, 1875, 690]);
    check('…with nothing to draw again', deck.said('ready').length === readies, deck.events);
    await gnome.layout([{ connector: MAIN, scale: 1 }]);
    await until(() => deck.said('output-lost').length === 1);
    await sleep(300);
    check('its own screen gone: on no other', boxOf(await nowOn(MAIN), BLUE) === null);
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.5 }]);
    await expect('its own screen gone and back', [1425, 390, 1875, 690], { ready: true, lost: true });
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.25 }]);
    await expect('its screen at another scaling', [1508, 445, 1883, 695], { ready: true });
    check('nothing X11 refused', deck.errors === '', deck.errors);
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.5 }]);
    await deck.quit();

    // The main screen going moves the other to where it was, and with it what is seen at a window's place.
    const main = new Helper(['--output', MAIN, '--place', 'top-left,300,200,300,200,0,0,0,0,0,1']);
    await main.ready();
    main.show(filled(BLUE));
    await shows(MAIN, (f) => boxOf(f, BLUE) !== null);
    await gnome.layout([{ connector: OTHER, scale: 1.5 }]);
    await until(() => main.said('output-lost').length === 1);
    await sleep(300);
    check('a deck on the main screen as that goes: not on the other, which has its place', boxOf(await nowOn(OTHER, { area: [450, 300, 600, 400] }), BLUE, EDGE) === null);
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.5 }]);
    await main.ready(2);
    main.show(filled(BLUE));
    check('…and back with it', (await shows(MAIN, (f) => boxOf(f, BLUE)?.join() === [bar[0] + 300, bar[1] + 200, bar[0] + 600, bar[1] + 400].join())) !== false, boxOf(await nowOn(MAIN), BLUE));
    await main.quit();
  }

  console.log('among other windows');
  {
    const place = (x) => ['--output', MAIN, '--place', `top-left,${x},300,300,200,0,0,0,0,0,1`];
    const below = new Helper(place(300));
    await below.ready();
    below.show(filled(BLUE));
    const left = bar[0] + 300, top = bar[1] + 300;
    const at = (f, x, y, color) => near(f, (y * f.width + x) * 4, color);
    await shows(MAIN, (f) => at(f, left + 200, top + 50, BLUE));
    const above = new Helper(place(450));
    await above.ready();
    above.show(filled(RED));
    check('the deck shown last is on top', (await shows(MAIN, (f) => at(f, left + 200, top + 50, RED) && at(f, left + 50, top + 50, BLUE))) !== false);
    const over = async () => [(await below.during(() => pointer.click(left + 200, top + 50))).length, (await above.during(() => pointer.click(left + 200, top + 50))).length].map((n) => n > 0);
    check('…and takes the click where they overlap', (await over()).join() === 'false,true');
    below.send(whereFrame(''));
    check('one taken down is not there', (await shows(MAIN, (f) => boxOf(f, BLUE) === null)) !== false);
    below.send(whereFrame(MAIN));
    await below.ready(2);
    below.show(filled(BLUE));
    check('shown again, it is on top, and takes the click', (await shows(MAIN, (f) => at(f, left + 200, top + 50, BLUE))) !== false && (await over()).join() === 'true,false');
    // Another program's word for a press is not one: any program can send that, one shut in with nothing but X11 too.
    const faked = await below.during(() => check('another program finds the decks by their name', x11Program('press', 'Deckhand panel', 100, 100) === '2'));
    check('…and a press it makes up is not heard', faked.length === 0, faked);
    // A window taken from under a finger, by the deck being moved or by its screen going: X11 is not left with that finger
    // down, which is the left button held to every program there.
    await pointer.touch(1, left + 50, top + 50);
    await until(() => below.said('touch').at(-1)?.edge === 'down');
    const held = x11Program('buttons');
    below.send(whereFrame(''));
    await until(() => below.said('touch').at(-1)?.edge === 'up');
    await sleep(100);
    check('taken down with a finger on it: it is told as lifted, and no button is left held', held === '1' && x11Program('buttons') === '0' && below.said('touch').at(-1)?.edge === 'up', [held, x11Program('buttons')]);
    await pointer.lift(1);
    await sleep(100);
    check('…nor once it is lifted', x11Program('buttons') === '0', x11Program('buttons'));
    // One that comes down just as the window goes: Xwayland has it before it takes the window down, and the helper reads of it only after.
    let shownNow = 2;
    const shownAgain = async () => {
      below.send(whereFrame(MAIN));
      await below.ready(++shownNow);
      below.show(filled(BLUE));
      await shows(MAIN, (f) => at(f, left + 50, top + 50, BLUE));
    };
    const asItGoes = (press) => below.during(() => gnome.heldUp(async () => {
      await press();
      await sleep(50);
      below.send(whereFrame(''));
      await sleep(50);
    }), 300);
    await shownAgain();
    let late = await asItGoes(() => pointer.touch(1, left + 50, top + 50));
    check('a finger that comes down as it goes is not told of, and no button is left held', late.length === 0 && x11Program('buttons') === '0', [late, x11Program('buttons')]);
    await pointer.lift(1);
    await pointer.move(left + 50, top + 50);
    await shownAgain();
    late = await asItGoes(() => pointer.down());
    check('…nor is the mouse\'s, which nothing would tell the end of', late.length === 0, late);
    await pointer.up();
    below.send(whereFrame(OTHER));
    const there = await below.ready(++shownNow);
    below.show(filled(BLUE));
    check('shown on another screen, by the same helper, at that one\'s pixels', there?.output === OTHER && there.scale === 1.5 && (await shows(OTHER, (f) => boxOf(f, BLUE, EDGE) !== null)) !== false && boxOf(await nowOn(MAIN), BLUE) === null, there);
    await below.quit();

    const wide = await openWindow('a fullscreen window', { fullscreen: true });
    const full = await until(() => gnome.ask(`global.display.focus_window?.title === 'a fullscreen window' && global.display.focus_window.is_fullscreen() && global.display.focus_window.get_monitor() === 0`));
    check('it is above a fullscreen window', full && at(await nowOn(MAIN), left + 200, top + 50, RED), full);
    await wide.close();
    // Nothing else is open now; GNOME would call an app made of it "Unknown".
    const lists = () => gnome.ask(`(() => { const { Meta, Shell } = imports.gi; return [...global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null).map((w) => w.title), ...Shell.AppSystem.get_default().get_running().map((a) => a.get_name())]; })()`);
    check('it is in no list of windows, and no app', await until(async () => (await lists()).length === 0), await lists());
    check('it is not in the overview', (await gnome.overview(true)) && (await shows(MAIN, (f) => boxOf(f, RED) === null)) !== false);
    check('…and is back after', (await gnome.overview(false)) && (await shows(MAIN, (f) => at(f, left + 200, top + 50, RED))) !== false);
    await gnome.ask('global.workspace_manager.append_new_workspace(true, global.get_current_time()) && null');
    check('it is on every workspace', (await shows(MAIN, (f) => at(f, left + 200, top + 50, RED))) !== false && (await gnome.ask('global.workspace_manager.get_active_workspace_index()')) > 0);
    await gnome.ask('global.workspace_manager.get_workspace_by_index(0).activate(global.get_current_time()) && null');
    await above.quit();
  }

  console.log('never the keyboard');
  {
    const behind = await openWindow('the window behind');
    const front = await openWindow('the window in front');
    /** After something done with a deck: the letters typed go where they went. */
    const lands = async (what, fn, where = front) => {
      await fn();
      const before = where.keys();
      await type();
      await until(() => where.keys() > before, 1500);
      check(what, where.keys() === before + 1 && (await gnome.focused())?.startsWith('the window') === true, [where.keys() - before, await gnome.focused()]);
    };
    const args = ['--output', OTHER];
    let deck;
    const appear = async (more = []) => {
      deck = new Helper([...args, ...more]);
      await deck.ready();
      deck.show(filled(BLUE));
      if (!(await shows(OTHER, (f) => boxOf(f, BLUE, EDGE) !== null))) throw new Error('the deck was not shown');
    };
    await lands('as a deck that fills its screen appears', () => appear());
    await lands('…as it goes', () => deck.quit());
    await lands('…and as it comes back', () => appear());
    await lands('…at a click on it', () => pointer.click(500, 1300));
    await lands('…as its screen goes and comes back', async () => {
      await gnome.layout([{ connector: MAIN, scale: 1 }]);
      await until(() => deck.said('output-lost').length === 1);
      await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.5 }]);
      await deck.ready(2);
      deck.show(filled(BLUE));
      if (!(await shows(OTHER, (f) => boxOf(f, BLUE, EDGE) !== null))) throw new Error('the deck did not come back');
    });
    await deck.quit();
    await lands('…as one appears in the overview, and that closes', async () => {
      await gnome.overview(true);
      deck = new Helper(args);
      await deck.ready();
      deck.show(filled(BLUE));
      await sleep(200);
      await gnome.overview(false);
    });
    await deck.quit();
    await lands('…as one appears while the session is locked, and that is unlocked', async () => {
      await gnome.lock(true);
      deck = new Helper(args);
      await deck.ready();
      deck.show(filled(BLUE));
      await sleep(200);
      await gnome.lock(false);
      await sleep(300);
    });
    await lands('…at a click and a finger on a placed one', async () => {
      await deck.quit();
      await appear(['--place', 'top-left,100,100,300,200,0,0,0,0,0,1']);
      const got = await deck.during(async () => {
        await pointer.click(200, 1080 + 200);
        await pointer.tap(200, 1080 + 200);
      });
      check('  (which reached it)', got.length === 4, got);
    });
    await lands('the window in front closed: it goes to the one behind', async () => {
      await front.close();
      // GNOME gives it on a moment after.
      await until(async () => (await gnome.focused()) === 'the window behind', 2000);
    }, behind);
    await behind.close();
    await until(async () => !(await gnome.focused())?.startsWith('the window'));
    await pointer.click(200, 1080 + 200);
    await sleep(150);
    check('with no window at all, nor a click on it: still not the deck\'s', !(await gnome.focused())?.includes('Deckhand'), await gnome.focused());
    await deck.quit();
  }

  console.log('without libXi');
  {
    // One that is no library is found first, and cannot be loaded.
    const dir = path.join(TMP, 'no-xi');
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'libXi.so.6'), 'not a library\n');
    const deck = new Helper(['--output', OTHER, '--place', 'top-left,100,100,300,200,0,0,0,0,0,1'], { LD_LIBRARY_PATH: dir });
    await deck.ready();
    deck.show(filled(GREEN));
    check('it is shown, and libXi was not loaded', (await shows(OTHER, (f) => boxOf(f, GREEN, EDGE) !== null)) !== false && !readFileSync(`/proc/${deck.proc.pid}/maps`, 'utf8').includes('libXi.so'));
    let got = await deck.during(() => pointer.tap(200, 1080 + 200));
    check('one finger works', got.map((e) => e.edge).join() === 'down,up' && Math.abs(got[0].x - 150) <= 2 && Math.abs(got[0].y - 150) <= 2, got);
    got = await deck.during(async () => {
      await pointer.touch(1, 150, 1080 + 150);
      deck.send(followFrame(got[0]?.contact ?? 0));
      await sleep(60);
      await pointer.touch(2, 250, 1080 + 250);
      await pointer.drag(1, 170, 1080 + 150);
      await sleep(60);
      await pointer.lift(2);
      await pointer.lift(1);
    });
    check('…drags, and a second is nothing', got.filter((e) => e.edge === 'down').length === 1 && got.some((e) => e.edge === 'move') && got.at(-1)?.edge === 'up', got);
    await deck.quit();
  }
}

/** The real driver, the helper started by it, and a session that types into a log and never into this desktop. */
async function daemonSide(configOf, { key }) {
  const { edid, fakeSysfs } = await import('./test/fake-sysfs.mjs');
  const sysfs = fakeSysfs(TMP);
  const [INPUT_LOG, SAID, PID] = ['input.log', 'said.log', 'helper.pid'].map((name) => path.join(TMP, name));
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
  });
  await fs.writeFile(process.env.DECKHAND_PANEL_BIN, `#!/bin/sh\necho $$ > '${PID}'\n'${HELPER}' "$@" | tee -a '${SAID}'\n`, { mode: 0o755 });
  for (const file of [INPUT_LOG, SAID]) await fs.writeFile(file, '');
  for (const [connector, product, mode] of [[MAIN, '0001', '1920x1080'], [OTHER, '0002', '1920x720']]) await sysfs.plug(connector, 'connected', edid({ maker: 'TST', product, name: connector, widthMm: 527, heightMm: 296 }), [mode]);
  const { validateConfig } = await load('config.js');
  const { createVirtualDriver } = await load('drivers/virtual.js');
  const { DeckSession } = await load('deck.js');
  const { KeyFailures } = await load('key-failures.js');
  const { input } = await load('input.js');
  input.start();
  (await load('services/virtual-power.js')).setKnownDecks(() => new Set(Object.keys(config.decks)));
  const logged = [];
  for (const stream of ['log', 'error']) {
    const was = console[stream].bind(console);
    console[stream] = (...args) => (/^\[/.test(args.join(' ')) ? logged.push(args.join(' ')) : was(...args));
  }
  let config = validateConfig(configOf());
  const driver = createVirtualDriver(() => config);
  driver.watch((why) => void side.scan?.(why));
  const linesOf = async (file) => {
    const text = await fs.readFile(file, 'utf8');
    return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map((line) => JSON.parse(line));
  };
  const side = {
    logged,
    driver,
    device: null,
    session: null,
    said: () => linesOf(SAID),
    contacts: async () => (await linesOf(SAID)).filter((e) => e.ev === 'touch'),
    typed: async () => (await linesOf(INPUT_LOG)).filter((e) => ['TAP', 'DOWN', 'UP'].includes(e.cmd)).map((e) => e.cmd),
    helperPid: async () => Number(execFileSync('pgrep', ['-P', (await fs.readFile(PID, 'utf8')).trim(), '-f', 'deckhand-panel']).toString().trim().split('\n')[0]),
    /** A deck of the config's shown: its device and its session, or null. */
    async start(id) {
      const found = (await driver.list()).find((d) => d.id === id);
      const device = found ? await found.open() : null;
      return device ? { device, session: await side.session0(id, device) } : null;
    },
    /** Its screens and decks followed from now on, as src/index.ts follows them: a deck no longer listed is closed, a new one shown. */
    sessions: new Map(),
    follow() {
      let scanning = Promise.resolve();
      side.scan = () => (scanning = scanning.then(async () => {
        const found = await driver.list();
        for (const [id, session] of side.sessions) {
          if (found.some((f) => f.id === id)) continue;
          await session.close();
          side.sessions.delete(id);
        }
        for (const f of found) {
          if (side.sessions.has(f.id) || !config.profiles.p.layouts[f.id]) continue;
          const started = await f.open().then((device) => device && side.session0(f.id, device));
          if (started) side.sessions.set(f.id, started);
        }
      }));
      return side.scan();
    },
    /** Another configuration, as a reload brings it: a deck that is there is given its layout, if that is another. */
    async become(next) {
      const was = config;
      config = validateConfig(next);
      for (const [id, session] of side.sessions) {
        const layout = config.profiles.p.layouts[id];
        if (layout && JSON.stringify(layout) !== JSON.stringify(was.profiles.p.layouts[id])) await session.reconfigure(config.decks[id], layout, {}, true);
      }
      return side.scan();
    },
    async session0(id, device) {
      const session = new DeckSession(device, { serial: id, hardware: config.decks[id], layout: config.profiles.p.layouts[id], defaults: {}, switchProfile: async () => {}, failures: new KeyFailures(), profileOf: () => 'p' });
      await session.start();
      return session;
    },
    async attach() {
      const started = await side.start(key);
      Object.assign(side, started ?? {});
      return started !== null;
    },
    async close() {
      side.scan = undefined;
      for (const session of side.sessions.values()) await session.close().catch(() => undefined);
      await side.session?.close().catch(() => undefined);
      side.session = null;
      await driver.list();
      input.stop();
    },
  };
  return side;
}
const ticks = (pid) => readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ').slice(11, 13).map(Number).reduce((x, y) => x + y);
const grid = (columns, rows) => ({
  size: { width: columns * 82 - 10, height: rows * 82 - 10 },
  preset: 'custom',
  controls: Array.from({ length: columns * rows }, (_, i) => ({ id: `k${i + 1}`, x: (i % columns) * 82, y: Math.floor(i / columns) * 82, w: 72, h: 72 })),
});

async function placedPart() {
  const KEY = 'deck-test';
  const PLACE = { screen: 'TST-0002', screenName: OTHER, corner: 'bottom-right', offset: { x: 24, y: 24 }, size: { width: 482, height: 154 } };
  const all = (background) => Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i + 1}`, { background }]));
  const pages = {
    red: { panel: grid(6, 2), background: { color: '#400000' }, buttons: { ...all('#ff0000'), k1: { background: '#ff0000', action: { type: 'hotkey', keys: 'a' } } } },
    green: { panel: grid(6, 2), background: { color: '#004000' }, buttons: all('#00ff00') },
    clear: { panel: grid(6, 2), background: { opacity: 0 }, buttons: {} },
    faint: { panel: grid(6, 2), background: { opacity: 5 }, buttons: {} },
    striped: { panel: grid(6, 2), background: { image: await stripedTile('stripes.png', 64), fit: 'tile' }, buttons: {} },
    fingers: { panel: grid(6, 2), buttons: { k1: { action: { type: 'hotkey', keys: 'a' } }, k2: { action: { type: 'keyHold', keys: 'b', state: 'down' }, onRelease: { type: 'keyHold', keys: 'b', state: 'up' } } } },
    slider: { panel: { size: PLACE.size, preset: 'free', controls: [{ id: 's', x: 0, y: 0, w: 60, h: 154, kind: 'slider' }] }, buttons: { s: { action: { type: 'brightness' } } } },
  };
  const BESIDE = 'deck-beside-the-dock';
  const small = { screen: 'TST-0001', screenName: MAIN, corner: 'top-left', offset: { x: 24, y: 24 }, size: { width: 236, height: 72 } };
  const deck = await daemonSide(() => ({
    version: 2,
    decks: { [KEY]: { name: 'Media bar', virtual: { output: OTHER, panel: grid(6, 2), place: PLACE } }, [BESIDE]: { name: 'Beside the dock', virtual: { output: MAIN, panel: grid(3, 1), place: small } } },
    profiles: { p: { layouts: { [KEY]: { startPage: 'red', pages }, [BESIDE]: { startPage: 'one', pages: { one: { panel: grid(3, 1), buttons: {} } } } } } },
  }), { key: KEY });
  try {
    // The lower screen starts at 1080 down, 1280 × 480 of its own units; the deck's outside is 506 × 178, 24 in from its bottom right.
    let left = 1280 - 24 - 506, top = 1080 + 480 - 24 - 178;
    /** The deck and its shadow's room on the screen, in its pixels. */
    const areaAt = (scale, w, h) => [pixels(w - 24, scale) - pixels(506, scale) - pixels(29, scale), pixels(h - 24, scale) - pixels(178, scale) - pixels(17, scale), pixels(564, scale), pixels(h, scale) - (pixels(h - 24, scale) - pixels(178, scale) - pixels(17, scale))];
    let area = areaAt(1.5, 1280, 480);

    // What each frame shows of a page: the colours at 16 × 6 places over the deck.
    const COLOURS = { red: { key: 'ff0000', ground: '400000' }, green: { key: '00ff00', ground: '004000' } };
    const samples = (f) => Array.from({ length: 96 }, (_, i) => {
      const at = (Math.floor(((2 * Math.floor(i / 16) + 1) * f.height) / 12) * f.width + Math.floor(((2 * (i % 16) + 1) * f.width) / 32)) * 4;
      return f.data.subarray(at, at + 3).toString('hex');
    });
    /** Which page a frame is, wholly; 'mixed' with anything only another has, 'part' with too few of its keys, null with none of any. */
    const pageOf = (f) => {
      const seen = samples(f);
      const on = Object.keys(COLOURS).filter((p) => seen.some((s) => s === COLOURS[p].key || s === COLOURS[p].ground));
      if (on.length === 0) return null;
      return on.length > 1 ? 'mixed' : seen.filter((s) => s === COLOURS[on[0]].key).length >= 20 ? on[0] : 'part';
    };
    const before = await gnome.record(OTHER, { area });
    check('attached', await deck.attach());
    check('its first page', (await before.shows((f) => pageOf(f) === 'red')) !== false);
    const first = (await before.frames()).map(pageOf).filter(Boolean);
    await before.close();
    check(`…is whole from its first frame (${first.length})`, first.length > 0 && first.every((p) => p === 'red'), first);
    const ready = (await deck.said()).filter((e) => e.ev === 'ready');
    check('its picture at the screen\'s real pixels, right the first time', ready.length === 1 && ready[0].surface === 'x11-window' && ready[0].scale === 1.5 && ready[0].width === 846 && ready[0].height === 354, ready);

    const during = async (fn) => {
      const n = (await deck.contacts()).length;
      await fn();
      await sleep(150);
      return (await deck.contacts()).slice(n);
    };
    const since = async (fn) => {
      const n = (await deck.typed()).length;
      await fn();
      await sleep(200);
      return (await deck.typed()).slice(n).join();
    };
    const key = () => ({ x: left + 12 + 36, y: top + 12 + 36 });
    const go = async (page) => {
      await deck.session.goToPage(page);
      await sleep(350);
    };
    let got;
    const pressed = async (scale) => {
      check('a click presses the key under it', (await since(async () => (got = await during(() => pointer.click(key().x, key().y))))) === 'TAP' && got.length === 2, got);
      check('…told at the pixel it was on', got.length === 2 && Math.abs(got[0].x - (29 + 48) * scale) <= 1.5 && Math.abs(got[0].y - (17 + 48) * scale) <= 1.5, got);
      check('a finger presses it too', (await since(() => pointer.tap(key().x, key().y))) === 'TAP');
    };
    await pressed(1.5);
    got = await during(async () => {
      await pointer.click(key().x, key().y, 0x111);
      await pointer.click(key().x, key().y, 0x112);
    });
    check('the right and middle buttons are no press', got.length === 0, got);
    const power = await load('services/virtual-power.js');
    // The right one shows Turn off, for a moment.
    await sleep(900);

    // What is behind it is an ordinary window, which hears what the deck lets through.
    await pointer.move(400, 1080 + 100);
    const behind = await openWindow('behind the deck', { fullscreen: true });
    const through = async (...at) => {
      const n = behind.heard.filter((l) => l === 'pressed').length;
      got = await during(async () => {
        for (const [x, y] of at) await pointer.click(x, y);
      });
      return [got.length / 2, behind.heard.filter((l) => l === 'pressed').length - n].join();
    };
    check('a click on a clear corner or the shadow goes to what is behind', (await through([left + 1.5, top + 1.5], [left - 10, top + 90], [left + 250, top + 178 + 12])) === '0,3', got);
    check('one on the background between keys stops there', (await through([left + 12 + 77, key().y])) === '1,0', got);
    await go('clear');
    check('a background at 0%: one between keys goes to what is behind', (await through([left + 12 + 77, key().y])) === '0,1', got);
    check('…and one on an empty key, or on the border, does not', (await through([key().x, key().y], [left + 250, top + 0.6])) === '2,0', got);
    await go('faint');
    check('a background at 5% stops it', (await through([left + 12 + 77, key().y])) === '1,0', got);
    await go('fingers');
    const taps = behind.heard.filter((l) => l === 'pressed').length;
    got = await during(() => pointer.tap(left - 10, top + 90));
    check('a finger on the shadow goes to what is behind', got.length === 0 && (await until(() => behind.heard.filter((l) => l === 'pressed').length === taps + 1, 1000)), [got, behind.heard.length]);
    const hold = { x: key().x + 82, y: key().y };
    check('two fingers at once: one key tapped while another is held', (got = await since(async () => {
      await pointer.touch(1, hold.x, hold.y);
      await sleep(100);
      await pointer.tap(key().x, key().y, 2);
      await pointer.lift(1);
    })) === 'DOWN,TAP,UP', got);
    await behind.close();

    // The lock is GNOME's own, and so is the word of it.
    const atLock = async (press, let_go) => since(async () => {
      await press();
      await sleep(150);
      await gnome.lock(true);
      await sleep(300);
      await let_go();
      await pointer.tap(key().x, key().y, 3);
      await pointer.click(key().x, key().y);
    });
    check('a lock lets go of what a finger holds, and the next does nothing', (got = await atLock(() => pointer.touch(1, hold.x, hold.y), () => pointer.lift(1))) === 'DOWN,UP', got);
    await gnome.lock(false);
    check('…until it is unlocked', await until(async () => (await since(() => pointer.tap(key().x, key().y))) === 'TAP'));
    check('…and of what the mouse holds', (got = await atLock(async () => {
      await pointer.move(hold.x, hold.y);
      await pointer.down();
    }, () => pointer.up())) === 'DOWN,UP', got);
    await gnome.lock(false);
    await sleep(300);
    check('…and works after', (await since(() => pointer.click(key().x, key().y))) === 'TAP');
    await go('red');
    const seenBefore = pageOf(await nowOn(OTHER, { area }));
    await gnome.lock(true);
    check('nor is the deck on the lock screen', seenBefore === 'red' && (await shows(OTHER, (f) => samples(f).every((s) => s !== COLOURS.red.key && s !== COLOURS.red.ground), 3000, { area })) !== false, [seenBefore, pageOf(await nowOn(OTHER, { area }))]);
    await gnome.lock(false);
    check('…and is after', (await shows(OTHER, (f) => pageOf(f) === 'red', 4000, { area })) !== false);

    await go('slider');
    const slide = async (down, move, up) => {
      await deck.session.setBrightness(50);
      got = await during(async () => {
        await down();
        for (let i = 1; i <= 16; i++) await move(top + 100 - i * 15);
        await up();
        await sleep(200);
      });
      return got.filter((e) => e.edge === 'move').length >= 10 && got.at(-1)?.edge === 'up' && deck.session.currentBrightness() === 100;
    };
    const x = left + 12 + 30;
    check('a slider follows a finger, off the deck\'s edge too', await slide(() => pointer.touch(1, x, top + 100), (y) => pointer.drag(1, x, y), () => pointer.lift(1)), [got.length, deck.session.currentBrightness()]);
    check('…and the mouse', await slide(async () => (await pointer.move(x, top + 100), await pointer.down()), (y) => pointer.move(x, y), () => pointer.up()), [got.length, deck.session.currentBrightness()]);
    await deck.session.setBrightness(50);
    await pointer.move(x, top + 100);
    await pointer.wheel(-1);
    await sleep(150);
    check('the wheel over it: a notch up is its step up', deck.session.currentBrightness() === 55, deck.session.currentBrightness());
    // Three in one movement, as a wheel turned fast or a touchpad's flick gives them: 10 to a notch.
    await gnome.ask(`(() => { const { Clutter } = imports.gi; global.test.mouse.notify_scroll_continuous(0, 0, -30, Clutter.ScrollSource.WHEEL, Clutter.ScrollFinishFlags.NONE); })()`);
    await sleep(150);
    check('…and one movement is one step, however many it counts', deck.session.currentBrightness() === 60, deck.session.currentBrightness());
    await deck.session.setBrightness(100);

    /** From the first page of two, changes to and fro: what was asked, and every frame the screen was given. */
    const pageChanges = async (count, { waited = false, gap = 0 }) => {
      await deck.session.goToPage('red');
      const recorder = await gnome.record(OTHER, { area });
      await recorder.shows((f) => pageOf(f) === 'red');
      recorder.clear();
      const asked = Array.from({ length: count }, (_, i) => ['green', 'red'][i % 2]);
      for (const page of asked) {
        await deck.session.goToPage(page);
        if (waited) await recorder.shows((f) => pageOf(f) === page);
        else await sleep(gap);
      }
      await recorder.shows((f) => pageOf(f) === asked.at(-1));
      await sleep(200);
      const shown = (await recorder.frames()).map(pageOf);
      await recorder.close();
      return { asked, shown };
    };
    const wholly = (shown) => shown.length > 0 && shown.every((p) => p === 'red' || p === 'green');
    const inTurn = (shown) => shown.filter((p, i) => p !== (i === 0 ? 'red' : shown[i - 1]));
    const changes = async () => {
      const one = await pageChanges(4, { waited: true });
      check(`four page changes, each waited for: ${one.shown.length} frames on the screen, each wholly one page, every page in turn`, wholly(one.shown) && inTurn(one.shown).join() === one.asked.join(), one);
      const quick = await pageChanges(6, { gap: 0 });
      check(`…six asked at once: ${quick.shown.length} frames, each wholly one page, the last asked shown last`, wholly(quick.shown) && quick.shown.at(-1) === quick.asked.at(-1), quick);
    };
    await changes();

    // At another scaling, by the same helper.
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.25 }]);
    left = 1536 - 24 - 506;
    top = 1080 + 576 - 24 - 178;
    area = areaAt(1.25, 1536, 576);
    console.log('its screen at 125%');
    check('its page, whole, at the new pixels', (await shows(OTHER, (f) => pageOf(f) === 'red', 5000, { area })) !== false && (await deck.said()).filter((e) => e.ev === 'ready').at(-1).scale === 1.25);
    await pressed(1.25);
    await changes();

    // At one it is not drawn at the pixels of: what the app sizes keys by is the screen's, and a repeated image is drawn at its pixels.
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 4 / 3 }]);
    check('its screen at 133%: the app is told that, and not what it is drawn at', await until(() => Math.abs((deck.device.pixelScale() ?? 0) - 4 / 3) < 0.001), deck.device.pixelScale());
    await go('striped');
    const [stripedLeft, betweenRows] = [Math.round(((1440 - 24 - 506) * 4) / 3), Math.round(((540 - 24 - 178 + 12 + 77) * 4) / 3)];
    const stripedWide = Math.round((506 * 4) / 3);
    let turned = null;
    await shows(OTHER, (f) => (turned = turnsIn(f, 0, 14, stripedWide - 14)) === 10, 3000, { area: [stripedLeft, betweenRows, stripedWide, 1] });
    check('…and a repeated image is there pixel for pixel, 64 to a stripe', turned === 10, turned);
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.25 }]);
    await until(() => deck.device.pixelScale() === 1.25);

    // Dimmed: what it draws, and nothing round it.
    await go('red');
    const beside = async () => (await nowOn(OTHER, { area: [area[0] - 40, area[1], 20, 20] })).data.toString('hex');
    const was = await beside();
    await deck.session.setBrightness(5);
    const dim = await shows(OTHER, (f) => samples(f).includes('100000') && !samples(f).includes('400000'), 3000, { area });
    check('at brightness 5 its page is dim', dim !== false, [...new Set(samples(await nowOn(OTHER, { area })))]);
    check('…and the desktop beside it is not', (await beside()) === was);
    await deck.session.setBrightness(100);
    await sleep(300);

    // Asleep it is a dark shape with nothing drawn on it, and what wakes it presses nothing.
    const { sleep: decksAsleep } = await load('sleep.js');
    // Of the 96 places, those on the deck and not on a corner of it: its ground and its keys, told apart by next to nothing.
    const dark = (f) => pageOf(f) === null && samples(f).filter((s) => ['05', '06', '0a', '0b'].includes(s.slice(0, 2)) && parseInt(s.slice(4), 16) <= 24).length >= 60;
    for (const [what, touch] of [['a click', () => pointer.click(key().x, key().y)], ['a finger', () => pointer.tap(key().x, key().y)]]) {
      const recorder = await gnome.record(OTHER, { area });
      decksAsleep.toggleAll({ mode: 'off' });
      check(`put to sleep: dark all over, the desktop beside it as it was`, (await recorder.shows(dark)) !== false && (await beside()) === was, [...new Set(samples(await recorder.latest()))]);
      await sleep(200);
      const typed = await since(touch);
      check(`${what} on a key wakes it, and does not press the key`, typed === '' && !decksAsleep.allActive() && (await recorder.shows((f) => pageOf(f) === 'red')) !== false, [typed, decksAsleep.allActive()]);
      const passed = (await recorder.frames()).map((f) => (dark(f) ? 'dark' : pageOf(f)));
      check(`…and in every frame it is dark, or its whole page (${passed.length})`, passed.every((p) => p === 'dark' || p === 'red'), passed);
      await recorder.close();
      check('…the next one does', (await since(touch)) === 'TAP');
    }

    const helper = await deck.helperPid();
    const server = Number(execFileSync('pgrep', ['-P', String(gnome.pid), 'Xwayland']).toString().trim().split('\n')[0]);
    const [h0, s0] = [ticks(helper), ticks(server)];
    await sleep(3000);
    check(`at rest for 3 s: no CPU time used by the helper (${ticks(helper) - h0} ticks), nor by Xwayland for it (${ticks(server) - s0})`, ticks(helper) === h0 && ticks(server) - s0 <= 1);

    check('the driver says a deck can be placed on this desktop', (await deck.driver.canPlace()) === true);

    await pointer.click(key().x, key().y, 0x111);
    await sleep(250);
    got = await during(() => pointer.click(key().x + 41, key().y + 20));
    check('a right-click shows Turn off, and a click on that turns the deck off', await until(() => power.isOff(KEY), 1500), [got, deck.logged.slice(-6)]);

    // Beside the dock, which is not there while GNOME is locked: GNOME, logind, the daemon and the helper, each in its own time.
    const byTheDock = await deck.start(BESIDE);
    await gnome.ask(`(() => {
      global.test.seen = [];
      global.test.watch = global.stage.connect('after-paint', () => {
        const at = global.get_window_actors().map((a) => a.meta_window).find((w) => w.title === 'Deckhand panel' && w.get_frame_rect().y < 1080)?.get_frame_rect();
        if (at) global.test.seen.push([at.x + ',' + at.y, Main.layoutManager.getWorkAreaForMonitor(0).x, Date.now()]);
      });
    })()`);
    await until(async () => (await gnome.ask('global.test.seen.length')) > 0);
    await sleep(300);
    await gnome.ask('(global.test.seen = []) && null');
    for (let i = 0; i < 2; i++) {
      await gnome.lock(true);
      await sleep(400);
      await gnome.lock(false);
      await sleep(1800);
    }
    const seen = await gnome.ask('(() => { global.stage.disconnect(global.test.watch); return global.test.seen; })()');
    const steps = seen.filter(([at, room], i) => i === 0 || at !== seen[i - 1][0] || room !== seen[i - 1][1]);
    if (gnome.ubuntu) check('locked and unlocked twice, the dock gone meanwhile', new Set(seen.map(([, room]) => room)).size > 1, steps);
    check('…and the deck beside it at one place in every frame', new Set(seen.map(([at]) => at)).size === 1, steps);
    await byTheDock?.session.close();
    check('nothing X11 refused', !deck.logged.some((l) => /X11 refused/.test(l)), deck.logged);
  } finally {
    await deck.close();
  }
}

async function touchscreenPart() {
  console.log('the helper by itself');
  {
    const desktop = await nowOn(OTHER);
    const deck = new Helper(['--output', OTHER, '--touch-test-range', '1000']);
    const ready = await deck.ready();
    check('through X11, drawn at the screen\'s own pixels, its size the one a deck there is laid out for', ready.surface === 'x11-window' && ready.pixels?.join() === '1920,720' && ready.width === 2560 && ready.height === 960 && ready.scale === 2, ready);
    // Everything that is not flat: a line a pixel wide every 7 down and every 5 across, in middling colours.
    const lined = (w, h) => {
      const data = filled([100, 110, 130])(w, h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (y % 7 === 0 || x % 5 === 0) data.set([150, 140, 120, 255], (y * w + x) * 4);
      return data;
    };
    const picture = lined(1920, 720);
    deck.show(picture);
    const same = (f) => {
      let worst = 0;
      for (let i = 0; i < f.data.length; i++) if (i % 4 !== 3) worst = Math.max(worst, Math.abs(f.data[i] - picture[i]));
      return worst;
    };
    const frame = await shows(OTHER, (f) => same(f) <= 2);
    check('it covers its screen, every pixel as it was given', frame !== false, same(await nowOn(OTHER)));
    for (const [scale, size, beside = { connector: MAIN, scale: 1 }] of [[1.25, '3072,1152'], [1, '1920,720', { connector: LARGE, scale: 2.5 }], [1.5, '2560,960']]) {
      const n = deck.said('ready').length;
      await gnome.layout([beside, { connector: OTHER, scale }]);
      const again = await deck.ready(n + 1);
      deck.show(picture);
      check(`its screen at ${scale * 100}%${beside.scale > 2 ? ', beside one at 250%' : ''}: the same pixels`, again?.pixels.join() === '1920,720' && [again.width, again.height].join() === size && (await shows(OTHER, (f) => same(f) <= 2)) !== false, [again, same(await nowOn(OTHER))]);
    }

    // Its own touchscreen, read by the helper itself: struct input_event on x86_64 is two longs of time, u16 type, u16 code, s32 value.
    const fifo = path.join(TMP, 'touch');
    execFileSync('mkfifo', [fifo]);
    const fd = openSync(fifo, 'r+');
    const ev = (type, code, value) => {
      const b = Buffer.alloc(24);
      b.writeUInt16LE(type, 16);
      b.writeUInt16LE(code, 18);
      b.writeInt32LE(value, 20);
      return b;
    };
    const [SLOT, X, Y, TRACKING] = [0x2f, 0x35, 0x36, 0x39];
    const send = (...events) => writeSync(fd, Buffer.concat([...events, ev(0, 0, 0)]));
    deck.send(touchFrame(1, [['t', fifo]]));
    check('its touchscreen opened', await until(() => deck.said('touch-open').length === 1), deck.events);
    let got = await deck.during(async () => {
      for (const [slot, x, y] of [[0, 100, 100], [1, 500, 500], [2, 900, 900]]) send(ev(3, SLOT, slot), ev(3, TRACKING, slot + 10), ev(3, X, x), ev(3, Y, y));
      await sleep(50);
      deck.send(followFrame(1));
      await sleep(50);
      send(ev(3, SLOT, 1), ev(3, X, 520), ev(3, Y, 400));
      await sleep(50);
      for (const slot of [2, 0, 1]) send(ev(3, SLOT, slot), ev(3, TRACKING, -1));
    });
    check('three fingers at once, each its own, at the pixels under them', got.map((e) => `${e.contact} ${e.edge} ${e.x ?? ''},${e.y ?? ''}`).join('; ') === '0 down 192,72; 1 down 960,360; 2 down 1728,648; 1 move 998.4,288; 2 up ,; 0 up ,; 1 up ,', got);
    got = await deck.during(() => pointer.click(600, 1080 + 200));
    check('the mouse on it does nothing', got.length === 0, got);
    // Turned upside down it is the size it was, and the touchscreen on it is turned with it.
    for (const [what, turned, at] of [['its screen turned upside down: a finger is where it is seen to be', 2, '1728,648'], ['…and turned back', 0, '192,72']]) {
      await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.5, turned }]);
      await sleep(300);
      got = await deck.during(async () => {
        send(ev(3, SLOT, 0), ev(3, TRACKING, 60 + turned), ev(3, X, 100), ev(3, Y, 100));
        await sleep(30);
        send(ev(3, SLOT, 0), ev(3, TRACKING, -1));
      });
      const down = got.find((e) => e.edge === 'down');
      check(what, down && `${Math.round(down.x)},${Math.round(down.y)}` === at, got);
    }

    // See-through, dimmed, and dark: against the desktop as it was with no deck on it.
    const like = (f, wanted, by) => {
      for (let i = 0; i < f.data.length; i += 4 * 131) for (let c = 0; c < 3; c++) if (Math.abs(f.data[i + c] - wanted(desktop.data[i + c], c)) > by) return false;
      return true;
    };
    deck.send(canvasFrame(1920, 720), groundFrame([0, 0, 0], 0));
    check('a background at 0%: the desktop behind it, as it is', (await shows(OTHER, (f) => like(f, (v) => v, 0))) !== false);
    deck.send(canvasFrame(1920, 720), groundFrame([255, 0, 0], 128));
    const tinted = (v, c) => v * (127 / 255) + (c === 0 ? 128 : 0);
    check('…at 50%, half of it, through the colour', (await shows(OTHER, (f) => like(f, tinted, 3))) !== false);
    deck.send(brightnessFrame(50));
    check('dimmed: what shows through it too', (await shows(OTHER, (f) => like(f, (v, c) => tinted(v, c) * 0.73, 4))) !== false);
    deck.send(brightnessFrame(0));
    check('at 0: black all over', (await shows(OTHER, (f) => like(f, () => 0, 0))) !== false);
    deck.send(brightnessFrame(100));
    deck.show(filled(BLUE));
    await shows(OTHER, (f) => near(f, 0, BLUE));
    const n = deck.said('ready').length;
    await gnome.layout([{ connector: MAIN, scale: 1 }]);
    check('its screen gone: it says so, stays, and is on no other', (await until(() => deck.said('output-lost').length === 1)) && deck.proc.exitCode === null && !near(await nowOn(MAIN), (500 * 1920 + 900) * 4, BLUE));
    send(ev(3, SLOT, 0), ev(3, TRACKING, 50), ev(3, X, 500), ev(3, Y, 500));
    send(ev(3, SLOT, 0), ev(3, TRACKING, -1));
    check('…its touchscreen still read', await until(() => deck.said('touch').filter((e) => e.edge === 'down').length === 6), deck.said('touch'));
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.5 }]);
    await deck.ready(n + 1);
    deck.show(filled(BLUE));
    check('…and back over all of it', (await shows(OTHER, (f) => near(f, 0, BLUE) && near(f, f.data.length - 4, BLUE))) !== false);
    check('nothing X11 refused', deck.errors === '', deck.errors);
    await deck.quit();
  }

  console.log('through the daemon');
  const KEY = 'TST-0002';
  /** A page of labelled keys, a dial and a slider: laid out at a size, all of it that much larger. */
  const page = (k) => {
    const at = (id, x, y, w, h, more = {}) => ({ id, x: x * k, y: y * k, w: w * k, h: h * k, shape: 'rectangle', radius: 47 * k, ...more });
    const panel = { size: { width: 1920 * k, height: 720 * k }, preset: 'free', controls: [...'abcdef'].map((id, i) => at(id, 15 + i * 240, 15, 210, 210)).concat(at('dial', 15, 255, 210, 210, { kind: 'dial' }), at('slider', 1755, 15, 105, 690, { kind: 'slider' })) };
    const label = (text, more = {}) => ({ label: text, labelSize: 21 * k, ...more });
    return { panel, buttons: { a: label('Mic', { icon: 'builtin:mic' }), b: label('Play / Pause', { icon: 'builtin:play' }), c: label('Next track', { background: '#1f4f8a' }), d: label('Deafen', { icon: 'builtin:discord-deafen' }), e: label('SAVE', { background: '#2f6b46' }), f: label('Page 2') } };
  };
  const pages = { own: page(1), made: page(4 / 3), texture: { ...page(4 / 3), background: { image: await stripedTile('stripes.png', 64), fit: 'tile' } } };
  const deck = await daemonSide(() => ({ version: 2, decks: { [KEY]: { name: 'Panel', virtual: { output: OTHER, panel: pages.made.panel } } }, profiles: { p: { layouts: { [KEY]: { startPage: 'made', pages } } } } }), { key: KEY });
  try {
    check('attached', await deck.attach());
    /** How much of a picture's edges another has: the squared steps between neighbouring pixels. */
    const kept = (f, own) => {
      let [on, given] = [0, 0];
      const step = (g, i, c) => (g.data[i + c] - g.data[i - 4 + c]) ** 2;
      for (let i = 4; i < f.data.length; i += 4) for (let c = 0; c < 3; c++) [on, given] = [on + step(f, i, c), given + step(own, i, c)];
      return Math.round((on / given) * 100);
    };
    /** A page as its screen shows it at a scaling, once every key of it is there. */
    const pageAt = async (which, scale) => {
      await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale }]);
      await deck.session.goToPage(which);
      await sleep(700);
      return nowOn(OTHER);
    };
    const said = [];
    for (const which of ['made', 'own']) {
      // At 100% the screen shows the very pixels it is given, and they are the same at any scaling.
      const own = await pageAt(which, 1);
      const [at125, at150] = [kept(await pageAt(which, 1.25), own), kept(await pageAt(which, 1.5), own)];
      said.push(deck.session.geometry.canvas);
      check(`${{ made: 'a page laid out at the size the app is told, 2560 × 960', own: 'one laid out at the screen\'s own pixels' }[which]}: ${at125}% of its edges on the screen at 125%, ${at150}% at 150%`, [at125, at150].every((k) => k >= 88 && k <= 105), [at125, at150]);
    }
    // Below the keys, and left of the slider: 64 of the page's pixels to a stripe, of which it has 2560 to the screen's 1920.
    const striped = turnsIn(await pageAt('texture', 1.5), 600, 0, 1728);
    check('a repeated image is as large against the keys as on its page', striped === 35, striped);
    check('…each drawn at 1920 × 720, whatever it was laid out at', said.every((c) => c.width === 1920 && c.height === 720), said);
    check('the app is told the size it was laid out for', deck.device.screen().width === 2560 && deck.device.screen().height === 960, deck.device.screen());
  } finally {
    await deck.close();
  }
}

/** What a deck is placed on (src/drivers/placing.ts): a screen dimmed, pictures moved about on it, every press followed. The helper alone. */
async function overlayPart() {
  const DIM = [[6, 8, 18], 140];
  const overlay = (connector) => new Helper(['--output', connector, '--overlay', '--keyboard']);
  /** The room other windows have on a screen: [x, y, w, h] on the desktop, as GNOME has it. */
  const roomOf = (monitor) => gnome.ask(`(() => { const a = Main.layoutManager.getWorkAreaForMonitor(${monitor}); return [a.x, a.y, a.width, a.height]; })()`);
  const bars = () => gnome.ask(`({ bar: Main.layoutManager.panelBox.visible, full: Main.layoutManager.monitors.some((m) => m.inFullscreen) })`);
  const [barX, barY, ...barRoom] = await roomOf(0);
  if (gnome.ubuntu) check('the main screen has a top bar, and a dock at its left', barX > 0 && barY > 0, [barX, barY]);
  /** How much of a screen is what it was with a colour laid over it: the share of its pixels further off than the rounding; and `where`, the box round those. */
  const dimmedBy = (now, was, [color, alpha], where = [Infinity, Infinity, 0, 0]) => {
    let off = 0;
    for (let i = 0; i < now.data.length; i += 4) for (let c = 0; c < 3; c++) if (Math.abs(now.data[i + c] - (was.data[i + c] * (255 - alpha)) / 255 - (color[c] * alpha) / 255) > 2) {
      off++;
      const [x, y] = [(i / 4) % now.width, Math.floor(i / 4 / now.width)];
      where.splice(0, 4, Math.min(where[0], x), Math.min(where[1], y), Math.max(where[2], x), Math.max(where[3], y));
      break;
    }
    return off / (now.data.length / 4);
  };

  /** Once an overlay has said the room there is, and says no other: after a change of screens the desktop says it in two steps, the dock a pixel narrower for a moment. */
  const settled = async (helper, monitor) => {
    const right = async () => {
      const { screen, start, room } = helper.said('ready').at(-1);
      return [screen[0] + start[0], screen[1] + start[1], ...room].join() === (await roomOf(monitor)).join();
    };
    return until(async () => {
      const n = helper.events.length;
      if (!(await right())) return false;
      await sleep(400);
      return helper.events.length === n && (await right());
    }, 8000);
  };

  console.log('a screen dimmed');
  const before = { [MAIN]: await nowOn(MAIN), [OTHER]: await nowOn(OTHER) };
  await pointer.move(400, 1080 + 200);
  const a = overlay(MAIN);
  const b = overlay(OTHER);
  const [onMain, onOther] = [await a.ready(), await b.ready()];
  check('on the main screen: its place and its size, and the room the bar and the dock leave, exactly', onMain?.surface === 'x11-window' && onMain.scale === 1 && onMain.screen.join() === '0,0,1920,1080' && onMain.room.join() === barRoom.join() && onMain.start.join() === [barX, barY].join(), a.events);
  check('…and on the other, at 150%, all of it', onOther?.surface === 'x11-window' && onOther.scale === 1.5 && onOther.screen.join() === '0,1080,1280,480' && onOther.room.join() === '1280,480' && onOther.start.join() === '0,0', b.events);
  if (!onMain || !onOther) return;
  check('the one the pointer is on says where', await until(() => b.said('enter').length > 0, 2000), b.events);
  // X11's own idea of it is the middle of the desktop, where no program's window has been under it yet: on the main screen.
  const came = b.said('enter')[0];
  check('…on the whole screen, in its own units, and the other says nothing', came?.dimmed === true && Math.abs(came.x - 400) <= 1 && Math.abs(came.y - 200) <= 1 && a.said('enter').length === 0, [came, a.said('enter')]);
  a.send(dimFrame(...DIM));
  b.send(dimFrame(...DIM));
  for (const screen of [MAIN, OTHER]) {
    const dimmed = await shows(screen, (f) => dimmedBy(f, before[screen], DIM) < 0.002);
    const lastOf = (f) => ({ ...f, data: f.data.subarray(-f.width * 4 * 5) });
    const all = dimmed !== false && dimmedBy(lastOf(dimmed), lastOf(before[screen]), DIM) === 0;
    const where = [Infinity, Infinity, 0, 0];
    check(`all of ${screen === MAIN ? 'the main screen, its top bar and its dock too' : 'the other one'}, to its last row`, all, all ? '' : [dimmedBy(await nowOn(screen), before[screen], DIM, where), where]);
  }

  console.log('pictures on it');
  const sprite = (helper, id, w, h, color, alpha = 255) => helper.send(...spriteFrameParts(id, w, h, filled(color, alpha)(w, h)));
  sprite(a, 0, 1, 1, BLUE);
  sprite(a, 1, 40, 30, RED);
  sprite(a, 2, 60, 20, GREEN);
  const last = { x: barRoom[0] - 200, y: barRoom[1] - 100 };
  a.send(arrangeFrame([{ id: 0, x: 100, y: 50, w: 300, h: 200 }, { id: 1, x: 120, y: 70, w: 40, h: 30 }, { id: 0, ...last, w: 200, h: 100 }]));
  let frame = await shows(MAIN, (f) => boxOf(f, RED)?.join() === [barX + 120, barY + 70, barX + 160, barY + 100].join());
  check('each where it is put in the room, to the pixel', frame !== false, boxOf(await nowOn(MAIN), RED));
  check('…one stretched, and one that ends in the corner of the screen, whole to its last row', frame && boxOf(frame, BLUE).join() === [barX + 100, barY + 50, 1920, 1080].join() && near(frame, (1079 * 1920 + 1919) * 4, BLUE) && near(frame, (1079 * 1920 + barX + last.x) * 4, BLUE) && !near(frame, (1079 * 1920 + barX + last.x - 1) * 4, BLUE), frame && boxOf(frame, BLUE));
  a.send(arrangeFrame([{ id: 2, x: -30, y: -10, w: 60, h: 20 }]));
  frame = await shows(MAIN, (f) => boxOf(f, GREEN)?.join() === [barX - 30, barY - 10, barX + 30, barY + 10].join());
  check('one that begins outside the room is seen there too, over the bar and the dock, as a deck\'s shadow is', frame !== false && boxOf(frame, RED) === null, boxOf(await nowOn(MAIN), GREEN));
  sprite(b, 1, 45, 30, RED);
  for (const scale of [1.5, 1.25]) {
    const asked = b.said('ready').length + 1;
    if (scale !== 1.5) {
      await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale }]);
      // The room there is said by the desktop a moment after the screen's size.
      await until(() => b.said('ready').length >= asked && b.said('ready').at(-1).room.join() === '1536,576', 3000);
      const again = b.said('ready').at(-1);
      check('its screen at another scaling: it says so, and is at that one\'s pixels', again.scale === scale && again.screen.join() === '0,1080,1536,576' && again.room.join() === '1536,576', b.said('ready'));
      b.send(dimFrame(...DIM));
    }
    b.send(arrangeFrame([{ id: 1, x: 301, y: 203, w: 45, h: 30 }, { id: 1, x: 1875, y: 690, w: 45, h: 30 }]));
    frame = await shows(OTHER, (f) => boxOf(f, RED, EDGE)?.join() === '301,203,1920,720');
    check(`at ${scale * 100}%: to the pixel, and to the corner of the screen`, frame !== false && [[301, 203], [345, 232], [1875, 690], [1919, 719]].every(([x, y]) => near(frame, (y * 1920 + x) * 4, RED, EDGE)) && !near(frame, (702 * 1920 + 1874) * 4, RED, EDGE), boxOf(await nowOn(OTHER), RED, EDGE));
  }
  await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.5 }]);
  await until(() => b.said('ready').at(-1).scale === 1.5 && b.said('ready').at(-1).room.join() === '1280,480');
  await settled(a, 0);
  b.send(dimFrame(...DIM));

  console.log('a press');
  /** Where on the desktop an overlay says a press is: its events are in the pixels of its room. */
  const onDesktop = (helper, e) => {
    const { screen, start, scale } = helper.said('ready').at(-1);
    return [screen[0] + start[0] + e.x / scale, screen[1] + start[1] + e.y / scale];
  };
  const wrong = (helper, events, at) => events.map((e, i) => [e, at[i]]).filter(([e, want]) => !want || !onDesktop(helper, e).every((v, k) => Math.abs(v - want[k]) <= 0.6));
  /** A press dragged by the mouse along some points, and what each overlay is told of it. */
  const drag = async (points) => {
    const from = [a.events.length, b.events.length];
    await pointer.move(...points[0]);
    await sleep(60);
    await pointer.down();
    for (const p of points.slice(1)) {
      await pointer.move(...p);
      await sleep(40);
    }
    await pointer.up();
    await sleep(150);
    return [a, b].map((h, i) => h.events.slice(from[i]).filter((e) => e.ev === 'touch'));
  };
  const down = [[300, 400], [305, 700], [310.5, 1078], [320, 1100], [400.5, 1300.5], [1279, 1559]];
  let [toMain, toOther] = await drag(down);
  check('begun on the main screen and dragged onto the other: the one it began on goes on saying where it is, exactly', toMain.map((e) => e.edge).join() === `down,${down.slice(1).map(() => 'move').join()},up` && wrong(a, toMain.slice(0, -1), down).length === 0, [toMain, wrong(a, toMain.slice(0, -1), down)]);
  check('…and the other nothing', toOther.length === 0, toOther);
  const up = [[640, 1400], [640.5, 1200], [900, 1079], [1700, 300], [3, 2]];
  [toMain, toOther] = await drag(up);
  check('begun on the other, at 150%, and dragged onto the main one: the same', toOther.map((e) => e.edge).join() === `down,${up.slice(1).map(() => 'move').join()},up` && wrong(b, toOther.slice(0, -1), up).length === 0 && toMain.length === 0, [toOther, wrong(b, toOther.slice(0, -1), up), toMain]);
  const low = [[900, 1079.5], [900, 900], [960, 1079.5]];
  [toMain] = await drag(low);
  check('one that begins in the last row of the screen is where it is, and so is one that ends there', toMain.map((e) => e.edge).join() === 'down,move,move,up' && wrong(a, toMain.slice(0, -1), low).length === 0, toMain);
  const count = a.events.length;
  await pointer.click(500, 500, 0x111);
  await pointer.click(500, 500, 0x112);
  await pointer.wheel(1);
  await sleep(150);
  check('the right and middle buttons, and the wheel, are nothing', a.events.length === count, a.events.slice(count));
  const touched = b.events.length;
  await pointer.touch(1, 200, 1080 + 100);
  await pointer.drag(1, 260, 1080 + 140);
  await pointer.drag(1, 300, 1080 + 479.5);
  await pointer.lift(1);
  await sleep(150);
  const finger = b.events.slice(touched).filter((e) => e.ev === 'touch');
  check('a finger: down, moved, up, where it is', finger.map((e) => e.edge).join() === 'down,move,move,up' && finger[0].contact !== 9000 && wrong(b, finger.slice(0, -1), [[200, 1180], [260, 1220], [300, 1559.5]]).length === 0, finger);
  const low2 = b.events.length;
  await pointer.tap(640, 1080 + 479.5);
  await sleep(100);
  const lowFinger = b.events.slice(low2).filter((e) => e.ev === 'touch');
  check('…in the last row too', lowFinger.map((e) => e.edge).join() === 'down,up' && wrong(b, lowFinger.slice(0, 1), [[640, 1559.5]]).length === 0, lowFinger);

  console.log('more places than it can draw');
  {
    const { one, together, between, says } = await arrangedInABurst(b.proc, RED);
    check('a deck dragged from another screen is not behind the hand: of the places waiting only the last is drawn', together < one / 2, says);
    check('…nor while its size is said too', between < one / 2, says);
    const box = [LAST.x, LAST.y, LAST.x + LAST.w, LAST.y + LAST.h];
    const frame = await shows(OTHER, (f) => boxOf(f, RED, EDGE)?.join() === box.join());
    const [left, top, right, bottom] = box;
    check('…it is at the last of them, whole, and nowhere else', frame !== false && [[left, top], [right - 1, top], [500, 300], [left, bottom - 1], [right - 1, bottom - 1]].every(([x, y]) => near(frame, (y * 1920 + x) * 4, RED, EDGE)), boxOf(await nowOn(OTHER), RED, EDGE));
  }

  console.log('among other windows');
  // The last X11 knew was a finger on this screen, and the mouse is on the other now, over nothing of X11's: that is where the pointer is.
  await pointer.tap(700, 500, 1);
  await sleep(100);
  await a.quit();
  await b.quit();
  await pointer.move(400, 1080 + 200);
  await sleep(100);
  {
    const [here, there] = [overlay(MAIN), overlay(OTHER)];
    await Promise.all([here.ready(), there.ready()]);
    const came = (await until(() => there.said('enter').length > 0, 2000)) && there.said('enter')[0];
    check('come after a finger, the pointer elsewhere since: only the one it is on says so', came && Math.abs(came.x - 400) <= 1 && Math.abs(came.y - 200) <= 1 && here.said('enter').length === 0, [came, here.said('enter')]);
    await here.quit();
    await there.quit();
  }
  {
    // The pointer over the top bar as it comes: that is GNOME Shell's own, and the overlay is over it.
    await pointer.move(960, 10);
    await sleep(100);
    const c = overlay(MAIN);
    await c.ready();
    check('come over the top bar, the pointer on that: it says where', (await until(() => c.said('enter').length > 0, 2000)) && Math.abs(c.said('enter')[0].x - 960) <= 1 && Math.abs(c.said('enter')[0].y - 10) <= 1, c.events);
    const pressed = await c.during(() => pointer.click(960, 10));
    check('…and a press there is its own, above the room it says', pressed.filter((e) => e.ev === 'touch').length === 2 && wrong(c, pressed.filter((e) => e.edge === 'down'), [[960, 10]]).length === 0, pressed);
    // GNOME goes by the topmost window alone, so this is asked with none over the other screen.
    await sleep(500);
    const kept = await bars();
    check('GNOME does not take it for a fullscreen app\'s, and hides nothing', kept.bar && !kept.full && (await roomOf(0)).join() === [barX, barY, ...barRoom].join(), kept);
    await c.quit();
  }
  {
    const front = await openWindow('the window in front', { fullscreen: true });
    const deck = new Helper(['--output', MAIN, '--place', 'top-left,300,300,300,200,0,0,0,0,0,1']);
    await deck.ready();
    deck.show(filled(BLUE));
    await shows(MAIN, (f) => boxOf(f, BLUE) !== null);
    const keysBefore = front.keys();
    const c = overlay(MAIN);
    await c.ready();
    c.send(dimFrame([255, 255, 255], 255));
    check('over a deck that is there and a fullscreen window', (await shows(MAIN, (f) => near(f, (450 * 1920 + 450) * 4, [255, 255, 255]) && near(f, (900 * 1920 + 1700) * 4, [255, 255, 255]))) !== false);
    const heard = await deck.during(() => pointer.click(450, 450));
    check('…and takes the presses of both', heard.length === 0 && front.heard.every((l) => l !== 'pressed') && c.said('touch').length === 2, [heard, front.heard, c.events]);
    await pointer.tap(1500, 700);
    await type();
    check('the keyboard stays with the window that had it, through its coming, a click and a finger', (await until(() => front.keys() === keysBefore + 1, 1500)) && (await gnome.focused()) === 'the window in front', [front.keys(), keysBefore, await gnome.focused()]);
    deck.send(whereFrame(MAIN));
    await deck.ready(2);
    deck.show(filled(BLUE));
    check('a deck shown after it is over it', (await shows(MAIN, (f) => boxOf(f, BLUE)?.join() === [barX + 300, barY + 300, barX + 600, barY + 500].join())) !== false, boxOf(await nowOn(MAIN), BLUE));
    c.send(dimFrame([0, 0, 0], 0));
    await c.quit();
    await type();
    check('…and as it goes', await until(() => front.keys() === keysBefore + 2, 1500), front.keys());
    await deck.quit();
    await front.close();
  }

  console.log('what changes under it');
  {
    const c = overlay(MAIN);
    await c.ready();
    await gnome.ask(`(() => { const { St } = imports.gi; Main.layoutManager.addChrome(global.test.bar = new St.Widget({ x: 0, y: 0, width: 1920, height: 90, opacity: 0 }), { affectsStruts: true }); })()`);
    const again = await c.ready(2, 3000);
    check('another panel on its screen: it says the room there is now', again?.room[1] === 990 && again.start[1] === 90, c.events);
    await gnome.ask('(() => { Main.layoutManager.removeChrome(global.test.bar); global.test.bar.destroy(); global.test.bar = null; })()');
    await c.ready(3, 3000);
    await gnome.layout([{ connector: MAIN, scale: 1 }]);
    check('the other screen gone: it is as it was, and what it says is so', (await settled(c, 0)) && c.said('output-lost').length === 0, c.events.slice(-3));
    const said = c.said('ready').length;
    await gnome.layout([{ connector: OTHER, scale: 1.5 }]);
    // Neither of its windows is, as GNOME has them.
    const left = () => gnome.ask(`global.get_window_actors().filter((a) => a.visible && a.meta_window.title === 'Deckhand panel').map((a) => { const r = a.meta_window.get_frame_rect(); return [r.x, r.y, r.width, r.height]; })`);
    check('its own screen gone: it says so, and is on no other', (await until(() => c.said('output-lost').length === 1)) && (await until(async () => (await left()).length === 0, 2000)), [c.events.slice(-3), await left()]);
    await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.5 }]);
    check('…and is back with it, both of them', (await c.ready(said + 1)) !== undefined && (await until(async () => (await left()).length === 2, 2000)), [c.events.slice(-3), await left()]);
    // Its screen can go under a finger, on either of its windows.
    for (const [where, y] of [['on it', 500], ['in its last row', 1079]]) {
      await settled(c, 0);
      await pointer.touch(1, 700, y);
      await until(() => c.said('touch').at(-1)?.edge === 'down');
      const [down, n] = [x11Program('buttons'), c.said('ready').length];
      await gnome.layout([{ connector: OTHER, scale: 1.5 }]);
      await until(() => c.said('touch').at(-1)?.edge === 'up');
      await sleep(100);
      check(`its screen gone with a finger ${where}: no program is left with the button held`, down === '1' && x11Program('buttons') === '0', [down, x11Program('buttons')]);
      await pointer.lift(1);
      await gnome.layout([{ connector: MAIN, scale: 1 }, { connector: OTHER, scale: 1.5 }]);
      await c.ready(n + 1);
    }
    // Placing can be over at any moment, with a finger down on the screen.
    c.send(dimFrame(...DIM));
    await shows(MAIN, (f) => dimmedBy(f, before[MAIN], DIM) < 0.002);
    await pointer.touch(1, 700, 500);
    await until(() => c.said('touch').at(-1)?.edge === 'down');
    const held = x11Program('buttons');
    const other = overlay(OTHER);
    await other.ready();
    await c.quit();
    await sleep(150);
    check('it goes with a finger on it: no program is left with the button held', held === '1' && x11Program('buttons') === '0', [held, x11Program('buttons')]);
    await pointer.lift(1);
    const pid = other.proc.pid;
    await sleep(500);
    const at = ticks(pid);
    await sleep(3000);
    check('at rest it costs nothing', ticks(pid) - at === 0, ticks(pid) - at);
    check('nothing X11 refused', [a, b, c, other].every((h) => h.errors === ''), [a, b, c, other].map((h) => h.errors));
    await other.quit();
  }
}

/** Reposition… and adding a deck (src/drivers/placing.ts): the real driver, the real overlays, the mouse and a finger. */
async function placingPart() {
  const { bar, newBar } = await load('placing-art.js');
  const { frameOf, deckBox } = await load('deck-place.js');
  const KEYS = { bar: [255, 0, 0], pads: [0, 255, 0], away: [0, 0, 255], made: [255, 0, 255] };
  const hex = (c) => `#${Buffer.from(c).toString('hex')}`;
  const page = (panel, color, key = {}, background = { color: '#202020' }) => ({ startPage: 'one', pages: { one: { panel, background, buttons: Object.fromEntries(panel.controls.map(({ id }, i) => [id, { background: hex(color), ...(i === 0 ? key : {}) }])) } } });
  const at = (screen, corner, x, y, panel) => ({ screen, screenName: screen, corner, offset: { x, y }, size: panel.size });
  const [BAR, PADS] = [grid(6, 2), grid(2, 2)];
  const HOME = { bar: { output: OTHER, panel: BAR, place: at('TST-0002', 'bottom-right', 24, 24, BAR) }, pads: { output: MAIN, panel: PADS, place: at('TST-0001', 'top-left', 300, 200, PADS) } };
  const AWAY = { output: 'DP-9', panel: PADS, place: at('TST-0009', 'top-left', 40, 40, PADS) };
  const configWith = (decks, background) => ({
    version: 2,
    decks: Object.fromEntries(Object.entries(decks).map(([id, virtual]) => [id, { name: id, virtual }])),
    profiles: { p: { layouts: Object.fromEntries(Object.entries(decks).map(([id, { panel }]) => [id, page(panel, KEYS[id], { action: { type: 'hotkey', keys: 'a' } }, background)])) } },
  });
  const deck = await daemonSide(() => configWith(HOME), { key: 'bar' });
  const { driver } = deck;
  const [barX, barY, roomW, roomH] = await gnome.ask('(() => { const a = Main.layoutManager.getWorkAreaForMonitor(0); return [a.x, a.y, a.width, a.height]; })()');
  /** Each screen: where it is on the desktop, where its room starts there, how large that is, and its scaling. */
  const DESK = { [MAIN]: { y: 0, start: [barX, barY], room: [roomW, roomH], scale: 1 }, [OTHER]: { y: 1080, start: [0, 0], room: [1280, 480], scale: 1.5 } };
  /** Where a deck's keys are to be on its screen, in its pixels, with its outside at a place in the room. */
  const keysAt = (connector, [x, y], panel) => {
    const { start, scale } = DESK[connector];
    const px = (v) => pixels(v, scale);
    return [px(start[0] + x) + px(12), px(start[1] + y) + px(12), px(start[0] + x) + px(12 + panel.size.width), px(start[1] + y) + px(12 + panel.size.height)];
  };
  const SOFT = 70;
  const alike = (box, want, by = 1) => box !== null && box.every((v, i) => Math.abs(v - want[i]) <= by);
  const sees = (connector, id, want, ms = 4000) => shows(connector, (f) => (want === null ? boxOf(f, KEYS[id], SOFT) === null : alike(boxOf(f, KEYS[id], SOFT), want, 0)), ms);
  const seen = async (connector, id) => boxOf(await nowOn(connector), KEYS[id], SOFT);
  /** Where on the desktop a point of a screen's room is. */
  const inRoom = (connector, x, y) => [DESK[connector].start[0] + x, DESK[connector].y + DESK[connector].start[1] + y];
  const drag = async (from, ...to) => {
    await pointer.move(...from);
    await sleep(40);
    await pointer.down();
    for (const p of to) {
      await pointer.move(...p);
      await sleep(60);
    }
    await pointer.up();
    await sleep(120);
  };
  const placing = (how) => {
    const abort = new AbortController();
    const state = { abort, over: null };
    state.done = how(abort.signal).then((ok) => (state.over = { ok }), (err) => (state.over = { code: err.code, message: err.message }));
    return state;
  };
  /** Dimmed: a place on the screen with nothing but the desktop's background is darker than it was. */
  const bright = (f, x, y) => f.data[(y * f.width + x) * 4] + f.data[(y * f.width + x) * 4 + 1] + f.data[(y * f.width + x) * 4 + 2];
  const plain = { [MAIN]: [1700, 900], [OTHER]: [200, 650] };
  const undimmed = {};
  const isDimmed = (connector, yes = true) => shows(connector, (f) => (bright(f, ...plain[connector]) < undimmed[connector] * 0.75) === yes);
  /** Done, on the bar along the top of a screen: pressed with the mouse, or a finger. */
  const pressDone = async (connector, press = pointer.click) => {
    const b = await bar(DESK[connector].scale);
    await press(...inRoom(connector, Math.max(0, Math.round((DESK[connector].room[0] - b.width) / 2)) + b.done.x + b.done.w / 2, 12 + b.done.y + b.done.h / 2));
  };
  try {
    await deck.follow();
    const own = { bar: keysAt(OTHER, [1280 - 24 - 506, 480 - 24 - 178], BAR), pads: keysAt(MAIN, [300, 200], PADS) };
    check('both decks are shown', (await sees(OTHER, 'bar', own.bar)) !== false && (await sees(MAIN, 'pads', own.pads)) !== false, [await seen(OTHER, 'bar'), own.bar, await seen(MAIN, 'pads'), own.pads]);
    for (const connector of [MAIN, OTHER]) undimmed[connector] = bright(await nowOn(connector), ...plain[connector]);

    console.log('repositioned by the mouse');
    // The pointer on the lower screen, which is not the first of them.
    await pointer.move(300, 1080 + 100);
    let run = placing((signal) => driver.place(signal));
    check('both screens dim', (await isDimmed(MAIN)) !== false && (await isDimmed(OTHER)) !== false && run.over === null, run.over);
    check('each deck is where it was, to the pixel', (await sees(OTHER, 'bar', own.bar)) !== false && (await sees(MAIN, 'pads', own.pads)) !== false, [await seen(OTHER, 'bar'), own.bar, await seen(MAIN, 'pads'), own.pads]);
    const DONE = [0x52, 0x65, 0xe0];
    check('the bar with Done is on the screen the pointer is on', (await shows(OTHER, (f) => boxOf(f, DONE, 6) !== null)) !== false && boxOf(await nowOn(MAIN), DONE, 6) === null);
    const [ox, oy] = inRoom(OTHER, 1280 - 24 - 506, 480 - 24 - 178);
    const typed = (await deck.typed()).length;
    // By the middle of its first key, up over the edge between the screens and into the corner by the bar and the dock.
    await drag([ox + 48, oy + 48], [ox - 100, oy - 60], [900, 1100], [700, 900], [barX + 60, barY + 58]);
    const corner = keysAt(MAIN, [0, 0], BAR);
    check('dragged to the main screen, whose scaling is another, and to the corner by the top bar and the dock: it goes to it, at that screen\'s pixels', alike((await sees(MAIN, 'bar', corner)) && (await seen(MAIN, 'bar')), corner, 0) && (await sees(OTHER, 'bar', null)) !== false, [await seen(MAIN, 'bar'), corner]);
    check('…a press on its key having pressed nothing', (await deck.typed()).length === typed);
    // By its lower right handle.
    await drag(inRoom(MAIN, 506, 178), inRoom(MAIN, 600, 200), inRoom(MAIN, 800, 260));
    const large = (await shows(MAIN, (f) => (boxOf(f, KEYS.bar, SOFT)?.[2] ?? 0) > corner[2] + 200)) && (await seen(MAIN, 'bar'));
    check('its handle makes it larger, its keys with it, the other corner still', large && large[0] === corner[0] && large[1] === corner[1] && Math.abs((large[2] - large[0]) / (large[3] - large[1]) - 482 / 154) < 0.05, large);
    // Every frame of the main screen from Done to the end: the deck is in each, first on the overlay, then its own window.
    const area = [large[0] - 4, large[1] - 4, 400, 100];
    const film = await gnome.record(MAIN, { area });
    await sleep(150);
    await film.frames();
    await pressDone(OTHER);
    await until(() => run.over !== null);
    const placed = run.over.ok?.[0];
    check('Done: it answers with that screen, that corner and that size, and names no other deck', run.over.ok?.length === 1 && placed.deck === 'bar' && placed.output === MAIN && placed.place.screen === 'TST-0001' && placed.place.corner === 'top-left' && placed.place.offset.x === 0 && placed.place.offset.y === 0 && placed.place.size.width === large[2] - large[0], [run.over, large]);
    const moved = { ...HOME, bar: { ...HOME.bar, output: placed.output, place: placed.place } };
    await deck.become(configWith({ ...moved, bar: { ...moved.bar, panel: (await load('placing.js')).remakeGrid(BAR, placed.place.size) } }));
    check('the screens are as they were', (await isDimmed(MAIN, false)) !== false && (await isDimmed(OTHER, false)) !== false);
    await sleep(700);
    const frames = await film.frames();
    await film.close();
    const without = frames.filter((f) => boxOf(f, KEYS.bar, SOFT) === null).length;
    check(`…and it is there in every one of the ${frames.length} frames till then, its own window where its picture was`, frames.length > 0 && without === 0 && alike(await seen(MAIN, 'bar'), large, 0), [without, await seen(MAIN, 'bar'), large]);
    check('…its key working there', await (async () => {
      const n = (await deck.typed()).length;
      await pointer.click(large[0] + 20, large[1] + 20);
      return until(async () => (await deck.typed()).length > n);
    })());

    console.log('and given up');
    run = placing((signal) => driver.place(signal));
    await isDimmed(OTHER);
    await sees(MAIN, 'pads', own.pads);
    await drag([own.pads[0] + 20, own.pads[1] + 20], [900, 500], [1000, 1080 + 200]);
    check('the other deck, taken down to the lower screen', (await shows(OTHER, (f) => boxOf(f, KEYS.pads, SOFT) !== null)) !== false && (await sees(MAIN, 'pads', null)) !== false);
    run.abort.abort();
    await until(() => run.over !== null);
    check('the one who asked goes: both are back where they were, and nothing is dimmed', run.over.code === 'cancelled' && (await sees(MAIN, 'pads', own.pads)) !== false && (await sees(OTHER, 'pads', null)) !== false && alike(await seen(MAIN, 'bar'), large, 0) && (await isDimmed(OTHER, false)) !== false, [run.over, await seen(MAIN, 'pads'), own.pads]);

    console.log('a lock, and the overview');
    run = placing((signal) => driver.place(signal));
    await isDimmed(OTHER);
    await gnome.overview(true);
    check('nothing of it is in the overview', (await sees(MAIN, 'pads', null)) !== false);
    await gnome.overview(false);
    check('…and it is there after, as it was', (await sees(MAIN, 'pads', own.pads)) !== false && (await isDimmed(OTHER)) !== false && run.over === null, run.over);
    // Opened with a deck in hand, it takes the pointer, and nobody is told that the button is let go in it.
    await pointer.move(own.pads[0] + 20, own.pads[1] + 20);
    await pointer.down();
    await pointer.move(own.pads[0] + 120, own.pads[1] + 60);
    await gnome.overview(true);
    await pointer.up();
    await gnome.overview(false);
    await pointer.move(900, 700);
    await sleep(150);
    await pointer.move(1300, 800);
    const dropped = await seen(MAIN, 'pads');
    await pointer.move(500, 900);
    await sleep(200);
    check('…opened in the middle of a drag: the deck is let go once the pointer is back, and follows it no more', run.over === null && dropped !== null && alike(await seen(MAIN, 'pads'), dropped, 0), [run.over, dropped, await seen(MAIN, 'pads')]);
    await drag([dropped[0] + 20, dropped[1] + 20], [dropped[0] - 40, dropped[1] - 30], [dropped[0] - 80, dropped[1] - 80]);
    check('…and is picked up as any other', (await sees(MAIN, 'pads', dropped.map((v) => v - 100))) !== false, [dropped, await seen(MAIN, 'pads')]);
    await gnome.lock(true);
    await until(() => run.over !== null);
    check('a lock ends it', run.over.code === 'cancelled', run.over);
    await gnome.lock(false);
    check('…and the decks are where they were after it', (await sees(MAIN, 'pads', own.pads)) !== false && (await isDimmed(MAIN, false)) !== false && (await isDimmed(OTHER, false)) !== false, await seen(MAIN, 'pads'));

    console.log('by a finger, and a deck whose screen is missing');
    await deck.become(configWith({ ...HOME, away: AWAY }));
    await sees(OTHER, 'bar', own.bar);
    await pointer.move(300, 1080 + 60);
    run = placing((signal) => driver.place(signal));
    const awayAt = keysAt(OTHER, [40, 40], PADS);
    check('its deck comes up on the screen the pointer is on', (await sees(OTHER, 'away', awayAt)) !== false, [await seen(OTHER, 'away'), awayAt]);
    await sees(OTHER, 'bar', own.bar);
    await pointer.touch(1, ox + 250, oy + 90);
    for (const [x, y] of [[ox + 200, oy + 60], [ox + 100, oy], [ox + 50, oy - 40]]) {
      await pointer.drag(1, x, y);
      await sleep(60);
    }
    await pointer.lift(1);
    const touched = keysAt(OTHER, [1280 - 24 - 506 - 200, 480 - 24 - 178 - 130], BAR);
    check('a finger drags a deck on its screen', (await sees(OTHER, 'bar', touched)) !== false, [await seen(OTHER, 'bar'), touched]);
    await pressDone(OTHER, pointer.tap);
    await until(() => run.over !== null);
    check('…and presses Done: that deck alone is named, not the one left on another\'s screen', run.over.ok?.map((d) => d.deck).join() === 'bar', run.over);
    await deck.become(configWith({ ...HOME, bar: { ...HOME.bar, place: run.over.ok?.[0]?.place ?? HOME.bar.place }, away: AWAY }));
    check('…which is gone again', (await sees(OTHER, 'away', null)) !== false && alike(await seen(OTHER, 'bar'), touched, 0), await seen(OTHER, 'away'));

    console.log('a new deck, drawn out');
    await deck.become(configWith(HOME));
    await sees(OTHER, 'bar', own.bar);
    run = placing((signal) => driver.placeNew({ name: 'New', output: MAIN }, signal));
    check('only the screen chosen dims', (await isDimmed(MAIN)) !== false && bright(await nowOn(OTHER), ...plain[OTHER]) === undimmed[OTHER]);
    await sleep(400);
    // Begun over the deck that is there, which stays where it is and presses nothing.
    const pressed = (await deck.typed()).length;
    await drag([own.pads[0] + 20, own.pads[1] + 20], [800, 500], [1100, 640]);
    const about = await newBar('0'.repeat(`${1100 - own.pads[0] - 20} × ${640 - own.pads[1] - 20} px`.length), 1);
    const drawn = { x: own.pads[0] + 20 - barX, y: own.pads[1] + 20 - barY, w: 1100 - own.pads[0] - 20, h: 640 - own.pads[1] - 20 };
    await sleep(300);
    const place = { x: drawn.x + (drawn.w - about.width) / 2 + about.done.x + about.done.w / 2, y: drawn.y - 12 - about.height + about.done.y + about.done.h / 2 };
    await pointer.click(...inRoom(MAIN, place.x, place.y));
    await until(() => run.over !== null, 3000);
    const made = run.over?.ok?.place;
    const { width, height } = made ? deckBox(made, frameOf(undefined)) : {};
    check('drawn from over a deck that is there, and Place: where it was drawn, that deck untouched', made && made.screen === 'TST-0001' && made.corner === 'top-left' && made.offset.x === drawn.x && made.offset.y === drawn.y && width === drawn.w && height === drawn.h && (await deck.typed()).length === pressed && alike(await seen(MAIN, 'pads'), own.pads, 0), [run.over, drawn, await seen(MAIN, 'pads')]);

    console.log('…and a grid');
    const NEW = { columns: 4, rows: 2, key: 72 };
    run = placing((signal) => driver.placeNew({ name: 'made', output: OTHER, grid: NEW }, signal));
    await isDimmed(OTHER);
    await isDimmed(MAIN);
    await sleep(500);
    const four = { width: 4 * 72 + 3 * 10 + 24, height: 2 * 72 + 10 + 24 };
    const from = inRoom(OTHER, 1280 - 24 - four.width + 48, 480 - 24 - four.height + 48);
    await drag(from, [1200, 1200], [1100, 900], inRoom(MAIN, 900 + 48, 600 + 48));
    await sleep(400);
    const note = await newBar(`4 × 2 · 72 px keys · ${four.width} × ${four.height}`, 1);
    await pointer.click(...inRoom(MAIN, 900 + (four.width - note.width) / 2 + note.done.x + note.done.w / 2, 600 - 12 - note.height + note.done.y + note.done.h / 2));
    await until(() => run.over !== null, 3000);
    const grided = run.over?.ok;
    check('carried from the lower screen to the main one, and Place: where it was put', grided?.output === MAIN && grided.place.screen === 'TST-0001' && Math.abs(grided.place.offset.x - (grided.place.corner.endsWith('right') ? roomW - 900 - four.width : 900)) <= 1 && grided.place.size.width === four.width - 24, [run.over, four]);
    if (grided) {
      const panel = (await load('panel-presets.js')).gridIn(4, 2, grided.place.size);
      await deck.become(configWith({ ...HOME, made: { output: MAIN, panel, place: grided.place } }));
      const there = keysAt(MAIN, [900, 600], panel);
      check('the deck made from it is there', alike((await sees(MAIN, 'made', there)) && (await seen(MAIN, 'made')), there, 0) && (await isDimmed(MAIN, false)) !== false, [await seen(MAIN, 'made'), there]);
    }

    // A background that is repeated is as large on the overlay as on the deck, at a scaling GNOME draws at another too (133%).
    const TEXTURE = { texture: 'builtin:carbon-fibre' };
    // Another graphics driver, a container's say, rounds one or two of them otherwise.
    const ROUNDED = 20;
    /** How many of a box's pixels are not the same in two frames. */
    const unlike = (a, b, [x0, y0, x1, y1]) => {
      let n = 0;
      for (let y = y0; y < y1; y++) for (let i = (y * a.width + x0) * 4; i < (y * a.width + x1) * 4; i++) if (Math.abs(a.data[i] - b.data[i]) > 3) n++;
      return n;
    };
    for (const [scale, corners] of [[1.5, [['top-left', 11, 13], ['bottom-right', 31, 17]]], [4 / 3, [['top-left', 40, 40]]]]) {
      console.log(`on a main screen at ${Math.round(scale * 100)}%${scale === 1.5 ? ', whose bar and dock end between two of its pixels' : ''}`);
      await gnome.layout([{ connector: MAIN, scale }, { connector: OTHER, scale: 1.5 }]);
      for (const [corner, x, y] of corners) {
        await deck.become(configWith({ pads: { ...HOME.pads, place: at('TST-0001', corner, x, y, PADS) } }, TEXTURE));
        const film = await gnome.record(MAIN);
        await film.shows((f) => boxOf(f, KEYS.pads, SOFT) !== null);
        const own = await film.latest();
        const itself = boxOf(own, KEYS.pads, SOFT);
        const before = bright(own, 1300, 700);
        run = placing((signal) => driver.place(signal));
        const dimmed = await film.shows((f) => bright(f, 1300, 700) < before * 0.75 && boxOf(f, KEYS.pads, SOFT) !== null);
        const over = await film.latest();
        check(`${corner}: on the overlay it is where its own window was, to the pixel`, dimmed && itself && boxOf(over, KEYS.pads, SOFT)?.join() === itself.join(), [itself, boxOf(over, KEYS.pads, SOFT)]);
        // Its keys, and the padding round them as far as the handles.
        const around = Math.floor(4 * scale);
        const box = itself && itself.map((v, i) => (i < 2 ? v - around : v + around));
        check('…and looks the same, its repeated background too', dimmed && itself && unlike(own, over, box) < ROUNDED, itself && unlike(own, over, box));
        run.abort.abort();
        await until(() => run.over !== null);
        await film.shows((f) => bright(f, 1300, 700) === before);
        await sleep(300);
        await film.close();
      }
    }

    // From here the overlays go and the decks' own windows come, and nobody is to see it: each deck the same in every frame.
    const scale = 4 / 3;
    const size = await gnome.ask('(() => { const a = Main.layoutManager.getWorkAreaForMonitor(0); return [a.width, a.height]; })()');
    Object.assign(DESK[MAIN], { room: size, scale });
    DESK[OTHER].y = 810;
    /** Placing ended by a press, and the config that comes of it taken in: every frame of a screen meanwhile that shows what is in a deck's outline otherwise than it was. */
    const unseen = async (connector, outside, press, configOf) => {
      const film = await gnome.record(connector);
      const put = await film.latest();
      film.clear();
      await press();
      await until(() => run.over !== null, 3000);
      if (!run.over?.ok) return run.over;
      await deck.become(configOf(run.over.ok));
      const [x, y] = plain[connector];
      const over = await film.shows((f) => bright(f, x, y) > bright(put, x, y) * 1.2);
      await film.latest();
      const px = (v) => pixels(v, DESK[connector].scale);
      const [left, top] = [DESK[connector].start[0] + outside.x, DESK[connector].start[1] + outside.y].map(px);
      const box = [left + px(8), top + px(8), left + px(outside.width - 8), top + px(outside.height - 8)];
      const off = (await film.frames()).map((f) => unlike(f, put, box));
      await film.close();
      return over !== false && off.length > 1 && off.every((n) => n < ROUNDED) ? 'unseen' : off;
    };

    console.log('…from there to the other, and a new grid there');
    {
      await pointer.move(...inRoom(MAIN, 700, 400));
      run = placing((signal) => driver.place(signal));
      await isDimmed(OTHER);
      await sleep(400);
      await drag(inRoom(MAIN, 40 + 48, 40 + 48), inRoom(OTHER, 340, 60), inRoom(OTHER, 300 + 48, 100 + 48));
      await sleep(500);
      const outside = { x: 300, y: 100, width: PADS.size.width + 24, height: PADS.size.height + 24 };
      const seen = await unseen(OTHER, outside, () => pressDone(MAIN), ([{ output, place }]) => configWith({ pads: { ...HOME.pads, output, place } }, TEXTURE));
      check('a deck taken to a screen at another scaling: its own window takes its place unseen, its repeated background too', seen === 'unseen', seen);
    }
    {
      run = placing((signal) => driver.placeNew({ name: 'made', output: MAIN, grid: NEW, background: TEXTURE }, signal));
      await isDimmed(MAIN);
      await sleep(500);
      await drag(inRoom(MAIN, size[0] - 24 - four.width + 48, size[1] - 24 - four.height + 48), inRoom(MAIN, 700, 400), inRoom(MAIN, 500 + 48, 300 + 48));
      await sleep(500);
      const said = await newBar(`4 × 2 · 72 px keys · ${four.width} × ${four.height}`, scale);
      const place = inRoom(MAIN, 500 + (four.width - said.width) / 2 + said.done.x + said.done.w / 2, 300 - 12 - said.height + said.done.y + said.done.h / 2);
      const { gridIn } = await load('panel-presets.js');
      const seen = await unseen(MAIN, { x: 500, y: 300, ...four }, () => pointer.click(...place), ({ output, place: at }) => {
        const config = configWith({ made: { output, panel: gridIn(4, 2, at.size), place: at } }, TEXTURE);
        config.profiles.p.layouts.made.pages.one.buttons = {};
        return config;
      });
      check('a new grid: the deck made from it takes its place unseen', seen === 'unseen', seen);
    }
    check('nothing X11 refused', !deck.logged.some((l) => /X11 refused/.test(l)), deck.logged.filter((l) => /X11|placing on/.test(l)));
  } finally {
    await deck.close();
  }
}

const run = { window: windowPart, placed: placedPart, touchscreen: touchscreenPart, overlay: overlayPart, placing: placingPart }[part];
try {
  await run();
} catch (err) {
  check(`${part} (threw)`, false, err.stack ?? String(err));
} finally {
  await gnome.stop();
}
console.log(failures === 0 ? `${part}: passed in ${((Date.now() - began) / 1000).toFixed(0)} s` : `${part}: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
