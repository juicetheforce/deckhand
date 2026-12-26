/**
 * The headless GNOME the tests press and record (scripts/test/headless-gnome.mjs),
 * checked by itself, on an ordinary window (smoke-placed-gnome has X11's):
 * - nothing of it reaches the desktop: its bus was started with its own
 *   directories, the desktop's settings are not written, and nothing is left when it stops;
 * - the screens are as asked, at 100, 125 and 150%, and one can go and come back;
 * - a click, a wheel's notch, a key and two fingers at once reach the window under them, where they were;
 * - it really locks, and what Deckhand follows the lock by says so;
 * - a recording has every frame a screen is given, one for one, in its own colours.
 *
 * On this machine's GNOME, or in the container; skipped, saying so, with neither.
 *
 *   npm run build:ts && node scripts/smoke-test-gnome.mjs           DECKHAND_GNOME=container for the container
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { inside, pixel, startGnome } from './test/headless-gnome.mjs';

const ran = await inside(import.meta.url);
if (ran?.skipped) {
  console.log(`test-gnome: skipped — ${ran.skipped}`);
  process.exit(0);
}
if (ran) process.exit(ran.code);

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail !== '' ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await pause(15);
  }
  return false;
}
const settings = path.join(os.homedir(), '.config/dconf/user');
/** Of what the test GNOME is set to, something no desktop is: whether it is in the desktop's own settings, which others there may write to meanwhile. */
const MARK = 'snapd-prompting@canonical.com';
const marked = () => fs.existsSync(settings) && fs.readFileSync(settings).includes(MARK);
const before = marked();
/** The processes whose environment names a directory. */
const usersOf = (dir) =>
  fs.readdirSync('/proc').filter((pid) => {
    try {
      return /^\d+$/.test(pid) && fs.readFileSync(`/proc/${pid}/environ`, 'latin1').includes(dir);
    } catch {
      return false;
    }
  });

const started = Date.now();
const gnome = await startGnome({ screens: [{ width: 1920, height: 1080, scale: 1.25 }, { width: 1920, height: 720, scale: 1.5 }] });
const run = gnome.env.XDG_RUNTIME_DIR;
const ownMark = await gnome.ask(`global.settings.get_strv('disabled-extensions').includes('${MARK}')`);
console.log(`a headless GNOME${gnome.ubuntu ? ', Ubuntu\'s own session' : ''}, up in ${((Date.now() - started) / 1000).toFixed(1)} s`);
try {
  const bus = usersOf(run).find((pid) => fs.readFileSync(`/proc/${pid}/cmdline`, 'latin1').startsWith('dbus-daemon'));
  const its = new Map(fs.readFileSync(`/proc/${bus}/environ`, 'latin1').split('\0').map((v) => [v.split('=')[0], v.slice(v.indexOf('=') + 1)]));
  const dir = path.dirname(run);
  check('its bus was started with directories of its own', ['HOME', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'XDG_DATA_HOME'].every((k) => its.get(k)?.startsWith(`${dir}/`)), [...its]);
  check('…and nothing of the desktop\'s', ['SESSION', 'SYSTEM'].every((bus) => its.get(`DBUS_${bus}_BUS_ADDRESS`) === `unix:path=${run}/bus` && gnome.env[`DBUS_${bus}_BUS_ADDRESS`] === `unix:path=${run}/bus`) && !its.has('DISPLAY') && !its.has('WAYLAND_DISPLAY'), [...its]);

  if (gnome.ubuntu) {
    const on = await gnome.ask('[...Main.extensionManager._extensions.values()].filter((e) => e.state === 1).map((e) => e.uuid)');
    check('of Ubuntu\'s extensions the dock alone: its desktop icons would end the desktop\'s own', on.join() === 'ubuntu-dock@ubuntu.com', on);
  }
  const at = (s) => `${s.connector} ${s.x},${s.y} ${s.width}x${s.height} ${s.scale.toFixed(2)}${s.primary ? ' primary' : ''}`;
  check('the screens as asked, one under the other', JSON.stringify((await gnome.screens()).map(at)) === JSON.stringify(['Meta-0 0,0 1920x1080 1.25 primary', 'Meta-1 0,864 1920x720 1.50']), await gnome.screens());
  await gnome.layout([{ connector: 'Meta-1', scale: 1.5 }]);
  check('one gone', JSON.stringify((await gnome.screens()).map(at)) === JSON.stringify(['Meta-1 0,0 1920x720 1.50 primary']), await gnome.screens());
  await gnome.layout([{ connector: 'Meta-0', scale: 1 }, { connector: 'Meta-1', scale: 1.5 }]);
  check('and back, at another scaling', JSON.stringify((await gnome.screens()).map(at)) === JSON.stringify(['Meta-0 0,0 1920x1080 1.00 primary', 'Meta-1 0,1080 1920x720 1.50']), await gnome.screens());

  // An ordinary window, full screen, saying what reaches it. GTK comes with GNOME Shell. It opens on the screen the pointer is on. Not through X11: a GTK
  // window there was now and then given nothing after the screens had changed, for no fault of the pointer's.
  await gnome.pointer.move(600, 400);
  const window = spawn('gjs', ['-c', `
    imports.gi.versions.Gtk = imports.gi.versions.Gdk = '4.0';
    const { Gdk, Gio, Gtk } = imports.gi;
    const say = (o) => print(JSON.stringify(o));
    const app = new Gtk.Application({ application_id: 'deckhand.test.window', flags: Gio.ApplicationFlags.NON_UNIQUE });
    app.connect('activate', () => {
      const w = new Gtk.ApplicationWindow({ application: app, title: 'a test window' });
      const area = new Gtk.DrawingArea();
      w.set_child(area);
      const legacy = new Gtk.EventControllerLegacy({ propagation_phase: Gtk.PropagationPhase.CAPTURE });
      legacy.connect('event', (c, e) => {
        const T = Gdk.EventType, kind = e.get_event_type(), [, x, y] = e.get_position();
        if (kind === T.BUTTON_PRESS || kind === T.BUTTON_RELEASE) say({ button: e.get_button(), down: kind === T.BUTTON_PRESS, x, y });
        else if (kind === T.TOUCH_BEGIN || kind === T.TOUCH_END) say({ finger: e.get_event_sequence().toString().replace(/.*native@/, ''), down: kind === T.TOUCH_BEGIN, x, y });
        else if (kind === T.SCROLL) say({ scroll: e.get_deltas() });
        else if (kind === T.KEY_PRESS) say({ key: e.get_keycode() - 8 });
        else if (kind === T.MOTION_NOTIFY) say({ moved: true });
        return false;
      });
      w.add_controller(legacy);
      w.connect('notify::is-active', () => say({ active: w.is_active }));
      w.fullscreen();
      w.present();
    });
    app.run([]);`], { env: { ...gnome.env, GDK_BACKEND: 'wayland' }, stdio: ['ignore', 'pipe', 'ignore'] });
  const heard = [];
  readline.createInterface({ input: window.stdout }).on('line', (line) => line.startsWith('{') && heard.push(JSON.parse(line)));
  check('a window has the keyboard', (await until(() => heard.some((e) => e.active), 15_000)) && (await gnome.focused()) === 'a test window', [heard, await gnome.focused()]);
  // Just shown, it hears nothing yet, and nothing of a pointer that has not moved since.
  let steps = 0;
  check('…and hears the pointer', await until(async () => {
    await gnome.pointer.move(600 + (++steps % 20), 380);
    return heard.some((e) => e.moved);
  }, 10_000));
  await pause(200);
  const during = async (fn) => {
    const n = heard.length;
    await fn();
    await pause(200);
    return heard.slice(n).filter((e) => !e.moved);
  };
  const { pointer } = gnome;
  const near = (e, x, y) => Math.abs(e.x - x) <= 1 && Math.abs(e.y - y) <= 1;
  let got = await during(() => pointer.click(600, 400));
  check('a click, where it was', got.length === 2 && got[0].button === 1 && got[0].down && near(got[0], 600, 400) && !got[1].down, got);
  got = await during(() => pointer.click(700, 420, 0x111));
  check('the right button', got.length === 2 && got[0].button === 3, got);
  got = await during(() => pointer.wheel(-1));
  check('one notch of the wheel is one', got.filter((e) => e.scroll).length === 1 && got[0].scroll.at(-1) < 0, got);
  got = await during(async () => {
    await pointer.key(30, true);
    await pointer.key(30, false);
  });
  check('a key', got.length === 1 && got[0].key === 30, got);
  got = await during(async () => {
    await pointer.touch(1, 500, 300);
    await pointer.touch(2, 900, 500);
    await pointer.lift(2);
    await pointer.lift(1);
  });
  check('two fingers at once, each its own', got.length === 4 && got.map((e) => e.down).join() === 'true,true,false,false' && near(got[0], 500, 300) && near(got[1], 900, 500) && got[1].finger === got[2].finger && got[0].finger === got[3].finger && got[0].finger !== got[1].finger, got);

  Object.assign(process.env, gnome.env);
  const lock = await import(path.join(REPO, 'dist/services/session-lock.js'));
  lock.acquire();
  check('the session is open, as Deckhand reads it', await until(() => lock.lockState() === 'open'), lock.lockState());
  check('it locks', await gnome.lock(true));
  check('…and Deckhand hears that', await until(() => lock.lockState() === 'locked'), lock.lockState());
  got = await during(() => pointer.click(600, 400));
  check('…a click reaches nothing', got.filter((e) => e.button).length === 0, got);
  check('it unlocks', (await gnome.lock(false)) && (await until(() => lock.lockState() === 'open')), lock.lockState());
  lock.release();
  window.kill();

  for (const [connector, scale, top] of [['Meta-0', 1, 0], ['Meta-1', 1.5, 1080]]) {
    // A square of GNOME Shell's own, another colour at every chance: more often than any screen is drawn.
    await gnome.ask(`(() => {
      const { St } = imports.gi;
      global.square = new St.Widget({ x: 200, y: ${top + 100}, width: 100, height: 100, style: 'background-color: rgb(0, 40, 90)' });
      Main.layoutManager.uiGroup.add_child(global.square);
      global.colour = 0;
      global.painted = [];
      global.square.watching = global.stage.connect('before-paint', (stage, view) => view.layout.y === ${top} && global.painted.push(global.colour));
    })()`);
    const record = await gnome.record(connector, { area: [200 * scale, 100 * scale, 30, 30] });
    await record.shows((frame) => pixel(frame, 15, 15).join() === '0,40,90');
    await record.clear();
    await gnome.ask('global.painted.length = 0');
    await gnome.ask(`(() => {
      const { GLib } = imports.gi;
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5, () => {
        global.square.set_style('background-color: rgb(' + ++global.colour + ', 40, 90)');
        return global.colour < 200;
      });
    })()`);
    await until(() => gnome.ask('global.colour === 200'), 10_000);
    const last = await record.latest();
    const colours = (await record.frames()).map((frame) => pixel(frame, 15, 15));
    const painted = await gnome.ask('global.painted');
    check(`${connector} at ${scale * 100}%: ${painted.length} frames, every one recorded, in its colour`, painted.length > 20 && JSON.stringify(colours.map(([red]) => red)) === JSON.stringify(painted) && colours.every(([, g, b]) => g === 40 && b === 90) && pixel(last, 15, 15)[0] === 200, [painted, colours.map(([red]) => red)]);
    await record.close();
    await gnome.ask('(() => { global.stage.disconnect(global.square.watching); global.square.destroy(); })()');
  }
} finally {
  await gnome.stop();
}
check('stopped, it leaves no process and no directory', usersOf(run).length === 0 && !fs.existsSync(path.dirname(run)), usersOf(run));
check('and none of its settings are in the desktop\'s', ownMark && marked() === before, [ownMark, before]);
console.log(failures === 0 ? '\ntest-gnome: all checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
