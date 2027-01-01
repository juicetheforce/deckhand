/**
 * A GNOME that exists only for a test: a real gnome-shell, headless, with
 * screens of any size and scaling, Xwayland, a mouse, a keyboard and fingers of
 * its own, a lock that really locks, and every frame its screens are given. What
 * a headless KWin is for KDE, for the desktops that show a deck in an X11 window.
 *
 * Nothing of it reaches the desktop it is run on: its directories, its bus
 * (given as the system bus too, with a logind and a display manager of its own:
 * gnome/login.mjs) and its settings (a file, never dconf) are all its own, and
 * all go with it.
 *
 *   const gnome = await startGnome({ screens: [{ width: 1920, height: 1080, scale: 1 }] });   // and ubuntu: false, animations: true
 *   Object.assign(process.env, gnome.env);   // before anything that reads them is imported
 *   …
 *   await gnome.stop();
 *
 * The object it gives:
 *   env                      what a program needs to be on it: Wayland, X11, both buses, the runtime directory
 *   ubuntu                   whether it is Ubuntu's own session, with its dock; false where that is not installed
 *   screens()                [{ connector, x, y, width, height, scale, turned, primary }] as it has them now: x and y in the
 *                            desktop's own units, width and height the screen's real pixels
 *   layout(list)             the screens, first the primary: [{ connector, scale, x, y, turned }], one under the other
 *                            where no x and y are said; turned as Wayland counts it, 2 upside down. A screen left out
 *                            is turned off, as one unplugged is to a window
 *   pointer                  as fake-pointer.mjs's, positions in the desktop's own units: move(x, y), down(button),
 *                            up(button), click(x, y, button), touch(id, x, y), drag(id, x, y), lift(id), tap(x, y, id);
 *                            and wheel(notches), down above 0, each a real wheel's; key(code, down), Linux's own codes
 *   lock(on)                 GNOME locks or unlocks itself; true once it has said so to logind, and it throws if it does not
 *   logind                   lock(on) and activate(on): what logind says alone, no lock screen
 *   record(connector, opts)  every frame that screen, where it is now, is given from now on, pixel for pixel: await
 *                            frames() since last asked (the last 256 MB of them), shows(test, ms) once the screen shows what
 *                            test(frame) is true of, latest() once no more come; clear() and close(). opts: area, [x, y, w, h] of the screen's pixels, kept
 *                            small: each frame is a picture; cursor: true, the pointer drawn in. A frame is
 *                            { width, height, data, at }: data red, green, blue and alpha, at when it was painted
 *   overview(on)             its overview opened or closed; true once it is, and it throws if it does not
 *   focused()                the title of the window that has the keyboard, or null
 *   heldUp(fn)               fn done with Xwayland stopped: what the hand does and what programs ask of X11 meanwhile it then finds
 *                            together, and takes the hand's first
 *   ask(js)                  anything of GNOME Shell's own, from inside it: ask('Main.layoutManager.monitors.length')
 *   log()                    what it has written, its own words about X11 and windows included
 *   stop()                   and nothing is left: no process, no directory. Also run if the test ends any other way
 *
 * It runs on this machine's own gnome-shell, or, on a machine with none, the
 * whole test runs in an Ubuntu container that has one (gnome/Containerfile,
 * rootless podman): inside(import.meta.url) says which, and does the second.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dbus from 'dbus-next';
import sharp from 'sharp';
import { SESSION_ID, startLogin } from './gnome/login.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(ready, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const got = await ready();
    if (got) return got;
    await pause(20);
  }
  return false;
}

const onPath = (program) => (process.env.PATH ?? '').split(':').some((dir) => dir && fs.existsSync(path.join(dir, program)));

/** What this machine lacks to run it itself, or null. */
export function gnomeMissing() {
  const missing = ['gnome-shell', 'Xwayland', 'dbus-daemon', 'setpriv'].filter((p) => !onPath(p));
  return missing.length > 0 ? `no ${missing.join(', ')}` : null;
}

/* ---- the container ---- */

/** What this machine lacks to run a test in the container, or null. */
export function containerMissing() {
  return onPath('podman') ? null : 'no podman';
}

/** The image, built if there is none for this Containerfile: a changed one is another image. */
function image() {
  const dir = path.join(HERE, 'gnome');
  const file = fs.readFileSync(path.join(dir, 'Containerfile'));
  const all = 'localhost/deckhand-test-gnome';
  const name = `${all}:${createHash('sha256').update(file).digest('hex').slice(0, 12)}`;
  if (spawnSync('podman', ['image', 'exists', name]).status === 0) return name;
  console.log(`building ${name}, once: an Ubuntu with GNOME Shell (a few minutes)`);
  // Its file alone is the context: nothing of the repository goes into the image.
  const built = spawnSync('podman', ['build', '-q', '-t', name, '-'], { input: file, stdio: ['pipe', 'ignore', 'inherit'] });
  if (built.status !== 0) throw new Error('the GNOME test image could not be built');
  // Over a gigabyte each: the ones made from an older file go.
  const tags = spawnSync('podman', ['images', '--filter', `reference=${all}`, '--format', '{{.Repository}}:{{.Tag}}'], { encoding: 'utf8' }).stdout.split('\n');
  for (const old of tags) if (old.startsWith(`${all}:`) && old !== name) spawnSync('podman', ['rmi', old], { stdio: 'ignore' });
  return name;
}

/**
 * Run a script of this repository in the container, whole: Node, dist/, the
 * helper, everything it starts. The tree the script is in is there at its own
 * path, read-only, and so is whatever it links to outside itself (the ship
 * test's node_modules). Resolves with its exit code.
 */
export async function runInContainer(script, args = [], { env = {} } = {}) {
  const file = script.startsWith('file:') ? fileURLToPath(script) : path.resolve(script);
  const root = path.resolve(path.dirname(file), '..');
  const mounts = new Set([root]);
  for (const entry of fs.readdirSync(root)) {
    const real = fs.realpathSync(path.join(root, entry));
    if (real !== root && !real.startsWith(`${root}/`)) mounts.add(real);
  }
  // A release's own Node runs anywhere, so it is the one used; a distribution's needs its libraries, and the image has a Node.
  const node = fs.realpathSync(process.execPath);
  if (!node.startsWith('/usr/')) mounts.add(node);
  const vars = Object.entries({ DECKHAND_GNOME: 'here', ...env }).flatMap(([name, value]) => ['--env', `${name}=${value}`]);
  const volumes = [...mounts].flatMap((at) => ['--volume', `${at}:${at}:ro`]);
  const child = spawn(
    'setpriv',
    // --init: something to end what the test leaves. No network. SELinux would otherwise keep the mounts unread, or relabel the repository.
    ['--pdeathsig', 'TERM', 'podman', 'run', '--rm', '--init', '--network', 'none', '--security-opt', 'label=disable', ...volumes, ...vars, '--workdir', root, image(),
      'sh', '-c', 'node="$1"; shift; "$node" -e 0 2>/dev/null || node=node; exec "$node" "$@"', 'sh', node, file, ...args],
    { stdio: 'inherit' },
  );
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

/**
 * Where a test that needs a GNOME runs. Null: here, so go on. Otherwise it has
 * been run in the container, and `code` is how it ended; or it cannot be, and
 * `skipped` says why. DECKHAND_GNOME=container asks for the container, `here`
 * for this machine alone.
 */
export async function inside(script, args = process.argv.slice(2)) {
  const wanted = process.env.DECKHAND_GNOME;
  const missing = gnomeMissing();
  if (!missing && wanted !== 'container') return null;
  const why = wanted === 'here' ? 'and no container was wanted' : containerMissing();
  if (why) return { skipped: missing ? `${missing}, ${why}` : why };
  return { code: await runInContainer(script, args) };
}

/* ---- GNOME ---- */

/** Ubuntu's, as its session starts with them, and what keeps a new user's GNOME out of a test's way. */
const SETTINGS = {
  'org/gnome/mutter': { 'experimental-features': "['scale-monitor-framebuffer', 'xwayland-native-scaling']", 'workspaces-only-on-primary': 'true', 'dynamic-workspaces': 'true' },
  // The top left corner opens the overview, and a pointer passes it.
  'org/gnome/desktop/interface': { 'enable-hot-corners': 'false', 'enable-animations': 'false' },
  'org/gnome/shell': {
    // A new user is given a welcome that takes every click.
    'welcome-dialog-last-shown-version': "'99'",
    // Of what Ubuntu adds, the dock alone. Its desktop icons kill every other such program there is as they start, the desktop's own too, which then
    // takes the keyboard for a moment as it is started again; and snapd's ask the machine's own snapd.
    'disabled-extensions': "['ding@rastersoft.com', 'tiling-assistant@ubuntu.com', 'ubuntu-appindicators@ubuntu.com', 'snapd-prompting@canonical.com', 'snapd-search-provider@canonical.com', 'web-search-provider@ubuntu.com']",
  },
  'org/gnome/desktop/session': { 'idle-delay': 'uint32 0' },
  'org/gnome/desktop/screensaver': { 'lock-enabled': 'false' },
  // Nothing comes up over a screen by itself.
  'org/gnome/desktop/notifications': { 'show-banners': 'false' },
};

const BUS = (socket) => `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:path=${socket}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n`;

/** What is running, for a test that ends without stop(): its processes are killed, its directory removed. */
const running = new Set();
let watching = false;
function endWithTheTest() {
  if (watching) return;
  watching = true;
  process.on('exit', () => {
    for (const end of running) end();
  });
  // By themselves these end a process with no 'exit'.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, () => process.exit(1));
}

export async function startGnome({ dir = os.tmpdir(), screens = [{ width: 1920, height: 1080, scale: 1 }], ubuntu = true, animations = false } = {}) {
  const S = fs.mkdtempSync(path.join(dir, 'dh-gnome-'));
  for (const name of ['home', 'config', 'data', 'cache', 'state']) fs.mkdirSync(path.join(S, name));
  const run = path.join(S, 'run');
  fs.mkdirSync(run, { mode: 0o700 });
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const settings = structuredClone(SETTINGS);
  if (animations) settings['org/gnome/desktop/interface']['enable-animations'] = 'true';
  write(path.join(S, 'config/glib-2.0/settings/keyfile'), Object.entries(settings).map(([at, keys]) => `[${at}]\n${Object.entries(keys).map(([k, v]) => `${k}=${v}\n`).join('')}`).join('\n'));
  write(path.join(S, 'bus.conf'), BUS(path.join(run, 'bus')));

  const asUbuntu = ubuntu && fs.existsSync('/usr/share/gnome-shell/modes/ubuntu.json');
  // Made from nothing, so that nothing of the desktop's is in it: not its display, its bus, its session or its runtime directory.
  const env = {
    PATH: process.env.PATH,
    LANG: 'C.UTF-8',
    USER: 'test',
    LOGNAME: 'test',
    SHELL: '/bin/sh',
    HOME: path.join(S, 'home'),
    XDG_RUNTIME_DIR: run,
    ...Object.fromEntries(['CONFIG', 'DATA', 'CACHE', 'STATE'].map((k) => [`XDG_${k}_HOME`, path.join(S, k.toLowerCase())])),
    XDG_SESSION_TYPE: 'wayland',
    XDG_SESSION_ID: SESSION_ID,
    XDG_CURRENT_DESKTOP: asUbuntu ? 'ubuntu:GNOME' : 'GNOME',
    GSETTINGS_BACKEND: 'keyfile',
    NO_AT_BRIDGE: '1',
    GTK_A11Y: 'none',
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${path.join(run, 'bus')}`,
    DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${path.join(run, 'bus')}`,
  };

  /* Each in a group of its own, to be ended with what it starts, and by the kernel if this process is killed. */
  const processes = [];
  const start = (name, command, args, stdout) => {
    const out = fs.openSync(path.join(S, `${name}.log`), 'a');
    const child = spawn('setpriv', ['--pdeathsig', 'KILL', command, ...args], { env, detached: true, stdio: ['ignore', stdout ?? out, out] });
    fs.closeSync(out);
    child.on('error', () => undefined);
    const entry = { name, child, gone: new Promise((resolve) => child.once('close', resolve)) };
    processes.push(entry);
    return entry;
  };
  const signal = (entry, name) => {
    try {
      process.kill(-entry.child.pid, name);
    } catch {
      // already gone
    }
  };
  const log = () => {
    try {
      return fs.readFileSync(path.join(S, 'shell.log'), 'utf8');
    } catch {
      return '';
    }
  };
  /** The numbers of its two X11 displays: its programs', and its own services'. */
  const displays = () => /Using public X11 display :(\d+), \(using \D*(?:\/tmp\/\.X11-unix\/X)?(\d+) for/.exec(log())?.slice(1) ?? [];
  let bus = null;
  let ended = false;
  /** At once, and with nothing awaited: what is left is what a killed GNOME leaves, its X11 sockets with it. */
  const kill = () => {
    running.delete(kill);
    const shell = processes.find((p) => p.name === 'shell');
    for (const entry of [...processes].reverse()) signal(entry, 'SIGKILL');
    // And what GNOME starts in a session of its own, as ibus is, which would write its files again after they are gone.
    for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
      try {
        if (Number(pid) !== process.pid && fs.readFileSync(`/proc/${pid}/environ`, 'latin1').includes(`${S}/`)) process.kill(Number(pid), 'SIGKILL');
      } catch {
        // gone, or another's
      }
    }
    for (const display of displays()) {
      const lock = `/tmp/.X${display}-lock`;
      try {
        // Its own alone: the number may be another's by now.
        if (Number(fs.readFileSync(lock, 'utf8')) !== shell?.child.pid) continue;
        fs.rmSync(lock, { force: true });
        fs.rmSync(`/tmp/.X11-unix/X${display}`, { force: true });
      } catch {
        // it removed them itself
      }
    }
    fs.rmSync(S, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  running.add(kill);
  endWithTheTest();

  const stop = async () => {
    if (ended) return;
    ended = true;
    bus?.disconnect();
    // GNOME first, while its bus is there; each asked, then made to.
    for (const entry of [...processes].reverse()) {
      for (const name of ['SIGTERM', 'SIGKILL']) {
        signal(entry, name);
        if (await Promise.race([entry.gone.then(() => true), pause(5000)])) break;
      }
    }
    kill();
  };

  try {
    const daemon = start('bus', 'dbus-daemon', [`--config-file=${path.join(S, 'bus.conf')}`, '--nofork', '--nopidfile', '--print-address=1'], 'pipe');
    // Its address comes once it listens; its socket is there a moment before that.
    let heard = '';
    daemon.child.stdout.on('data', (chunk) => (heard += chunk));
    if (!(await until(() => heard.includes('\n'), 5000))) throw new Error('its bus did not start');
    bus = dbus.sessionBus({ busAddress: env.DBUS_SESSION_BUS_ADDRESS });
    bus.on('error', () => undefined);
    /** An interface on the bus, once it is there: a name is taken before what it stands for is. */
    const face = async (name, at, what) => {
      let why;
      const got = await until(async () => {
        try {
          return (await bus.getProxyObject(name, at)).getInterface(what);
        } catch (err) {
          why = err;
          return null;
        }
      }, 15_000);
      if (!got) throw why;
      return got;
    };
    const login = await startLogin(bus);

    const shell = start('shell', 'gnome-shell', [
      '--headless', '--wayland', '--wayland-display', 'wayland-test',
      // So that it answers ask(): what it otherwise keeps for its own tools.
      '--unsafe-mode',
      ...(asUbuntu ? ['--mode=ubuntu'] : []),
      ...screens.flatMap((s) => ['--virtual-monitor', `${s.width}x${s.height}`]),
    ]);
    const names = await face('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus');
    const alive = () => shell.child.exitCode === null && shell.child.signalCode === null;
    const failed = (what) => new Error(`${what}\n${log().split('\n').slice(-15).join('\n')}`);
    if (!(await until(async () => !alive() || ((await names.NameHasOwner('org.gnome.Shell')) && displays().length === 2), 30_000)) || !alive()) throw failed('gnome-shell did not start');
    const shellFace = await face('org.gnome.Shell', '/org/gnome/Shell', 'org.gnome.Shell');
    const ask = async (js) => {
      const [ok, said] = await shellFace.Eval(js);
      if (!ok) throw new Error(`GNOME Shell: ${said}: ${js}`);
      return said === '' ? undefined : JSON.parse(said);
    };
    if (!(await until(() => ask('!Main.layoutManager._startingUp').catch(() => false), 20_000))) throw failed('gnome-shell did not get past its start');
    const [display] = displays();
    const auth = fs.readdirSync(run).find((name) => name.startsWith('.mutter-Xwaylandauth'));
    Object.assign(env, { WAYLAND_DISPLAY: 'wayland-test', DISPLAY: `:${display}`, XAUTHORITY: path.join(run, auth) });

    /* ---- screens ---- */
    const config = await face('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig', 'org.gnome.Mutter.DisplayConfig');
    const is = (mode, what) => mode[6][what]?.value === true;
    const screensNow = async () => {
      const [, monitors, logical] = await config.GetCurrentState();
      const size = new Map(monitors.map(([[connector], modes]) => [connector, modes.find((m) => is(m, 'is-current'))]));
      return logical.map(([x, y, scale, turned, primary, [[connector]]]) => ({ connector, x, y, scale, turned, primary, width: size.get(connector)[1], height: size.get(connector)[2] }));
    };
    const layout = async (list) => {
      const [serial, monitors] = await config.GetCurrentState();
      let below = 0;
      const wanted = list.map((want, i) => {
        const [, modes] = monitors.find(([[connector]]) => connector === want.connector) ?? [];
        if (!modes) throw new Error(`no screen ${want.connector}`);
        const mode = modes.find((m) => is(m, 'is-current')) ?? modes.find((m) => is(m, 'is-preferred')) ?? modes[0];
        // Mutter's own number for a scaling: 1.25 may be 1.2500000298.
        const scale = mode[5].reduce((best, s) => (Math.abs(s - (want.scale ?? 1)) < Math.abs(best - (want.scale ?? 1)) ? s : best));
        const at = { x: want.x ?? 0, y: want.y ?? below };
        const turned = want.turned ?? 0;
        below = Math.max(below, at.y + Math.round(mode[turned % 2 ? 1 : 2] / scale));
        return [at.x, at.y, scale, turned, i === 0, [[want.connector, mode[0], {}]]];
      });
      await config.ApplyMonitorsConfig(serial, 1, wanted, {});
      const same = async () => {
        const now = await screensNow();
        return now.length === wanted.length && wanted.every(([x, y, scale, turned, , [[connector]]]) => now.some((s) => s.connector === connector && s.x === x && s.y === y && s.turned === turned && Math.abs(s.scale - scale) < 0.001));
      };
      if (!(await until(same, 5000)) || !(await until(() => ask(`Main.layoutManager.monitors.length === ${wanted.length}`), 5000))) throw new Error('the screens did not come to be as asked');
      return screensNow();
    };
    const connectors = (await config.GetCurrentState())[1].map(([[connector]]) => connector).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    await layout(screens.map((s, i) => ({ connector: connectors[i], scale: s.scale ?? 1, ...(s.x === undefined ? {} : { x: s.x }), ...(s.y === undefined ? {} : { y: s.y }) })));

    /* ---- the mouse, the keyboard and the fingers: GNOME Shell's own, held inside it ---- */
    const LEFT = 0x110;
    /** Linux's numbers for the left, right and middle buttons as GNOME Shell counts them. */
    const BUTTON = { 0x110: 1, 0x111: 3, 0x112: 2 };
    await ask(`(() => {
      const { Clutter } = imports.gi;
      const seat = Clutter.get_default_backend().get_default_seat();
      const { POINTER_DEVICE, KEYBOARD_DEVICE, TOUCHSCREEN_DEVICE } = Clutter.InputDeviceType;
      global.test = { mouse: seat.create_virtual_device(POINTER_DEVICE), keyboard: seat.create_virtual_device(KEYBOARD_DEVICE), fingers: seat.create_virtual_device(TOUCHSCREEN_DEVICE), records: {} };
    })()`);
    const go = async (device, call) => {
      await ask(`(() => { const { Clutter } = imports.gi; global.test.${device}.${call}; })()`);
      await pause(15);
    };
    const state = (name, on) => `Clutter.${name}State.${on ? 'PRESSED' : 'RELEASED'}`;
    const pointer = {
      move: (x, y) => go('mouse', `notify_absolute_motion(0, ${x}, ${y})`),
      down: (button = LEFT) => go('mouse', `notify_button(0, ${BUTTON[button]}, ${state('Button', true)})`),
      up: (button = LEFT) => go('mouse', `notify_button(0, ${BUTTON[button]}, ${state('Button', false)})`),
      async click(x, y, button = LEFT) {
        await pointer.move(x, y);
        await pointer.down(button);
        await pointer.up(button);
        await pause(60);
      },
      /** Each its own click of a real wheel, down above 0. */
      async wheel(notches) {
        for (let i = 0; i < Math.abs(notches); i++) await go('mouse', `notify_discrete_scroll(0, Clutter.ScrollDirection.${notches > 0 ? 'DOWN' : 'UP'}, Clutter.ScrollSource.WHEEL)`);
      },
      touch: (finger, x, y) => go('fingers', `notify_touch_down(0, ${finger}, ${x}, ${y})`),
      drag: (finger, x, y) => go('fingers', `notify_touch_motion(0, ${finger}, ${x}, ${y})`),
      lift: (finger) => go('fingers', `notify_touch_up(0, ${finger})`),
      async tap(x, y, finger = 1) {
        await pointer.touch(finger, x, y);
        await pause(40);
        await pointer.lift(finger);
        await pause(60);
      },
      /** A key by Linux's own number for it: KEY_A is 30. */
      key: (code, down) => go('keyboard', `notify_key(0, ${code}, ${state('Key', down)})`),
    };

    /* Xwayland is started by the first program that connects; so it is there, and has seen every kind of device, before a test's first.
     * A greeting with no key to it is refused, which is an answer all the same. */
    const answered = await new Promise((resolve) => {
      const hello = net.connect(`/tmp/.X11-unix/X${display}`, () => hello.write(Buffer.from([0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0])));
      const end = (value) => {
        clearTimeout(deadline);
        hello.destroy();
        resolve(value);
      };
      const deadline = setTimeout(() => end(false), 15_000);
      hello.once('data', () => end(true)).once('error', () => end(false));
    });
    if (!answered) throw failed('Xwayland did not start');
    // The first of each is what makes the device, and is lost on the programs there: a key that types nothing, and a finger on the background.
    const [first] = await screensNow();
    await pointer.move(first.x + first.width / first.scale / 2, first.y + first.height / first.scale / 2);
    await pointer.key(240, true);
    await pointer.key(240, false);
    await pointer.tap(first.x + first.width / first.scale / 2, first.y + first.height / first.scale / 2);
    await pause(200);

    /* ---- what the screens show ---- */
    /*
     * Each frame is kept by GNOME Shell as it paints it: the same picture painted once more, into one of its own, before anything can change.
     * Not mutter's own recorder (org.gnome.Mutter.ScreenCast), which drops a frame that comes less than a sixtieth of a second after the
     * last and does not make it good: every other one of an animation, and now and then the only one that had the picture.
     */
    let records = 0;
    const record = async (connector, { area, cursor = false } = {}) => {
      const screen = (await screensNow()).find((s) => s.connector === connector);
      if (!screen) throw new Error(`no screen ${connector} to record`);
      const [x, y, width, height] = area ?? [0, 0, screen.width, screen.height];
      // A place is said to it in the desktop's units, so out to where those are whole pixels, or it would paint between the screen's own; the rest is cut off again.
      let step = 1;
      while (step < 64 && Math.abs(step * screen.scale - Math.round(step * screen.scale)) > 0.001) step++;
      const pixels = Math.round(step * screen.scale);
      const left = Math.floor(x / pixels);
      const top = Math.floor(y / pixels);
      const units = [screen.x + left * step, screen.y + top * step, (Math.ceil((x + width) / pixels) - left) * step, (Math.ceil((y + height) / pixels) - top) * step];
      const name = `r${++records}`;
      const file = path.join(S, name);
      const at = `global.test.records.${name}`;
      await ask(`(() => {
        const { Clutter, GLib, Mtk } = imports.gi;
        const [x, y, width, height] = ${JSON.stringify(units)};
        const flags = ${cursor ? 'Clutter.PaintFlag.FORCE_CURSORS' : 'Clutter.PaintFlag.NO_CURSORS'};
        const record = { frames: [], last: 0 };
        // A whole screen is 8 MB a frame, and a test that waits for one does not ask for the rest: the machine would be out of memory before the test is over.
        // They are let go of when what is not used is collected, and that is told of none of it: a picture is the graphics', and small to GNOME Shell's JavaScript.
        const most = ${Math.max(4, Math.min(1000, Math.floor(256e6 / (units[2] * units[3] * screen.scale ** 2 * 4))))};
        record.painted = global.stage.connect('after-paint', (stage, view) => {
          if (view.layout.x !== ${screen.x} || view.layout.y !== ${screen.y}) return;
          record.last = GLib.get_real_time() / 1000;
          record.frames.push([record.last, stage.paint_to_content(new Mtk.Rectangle({ x, y, width, height }), ${screen.scale}, null, flags)]);
          if (record.frames.length <= most) return;
          record.frames.splice(0, Math.ceil(most / 2));
          imports.system.gc();
        });
        ${at} = record;
        global.stage.queue_redraw();
      })()`);
      let last = null;
      /* As PNG through a file, the one way out of GNOME Shell it has itself. */
      const fetch = async (keep) => {
        const times = await ask(`(async () => {
          const { Gio, Shell } = imports.gi;
          const kept = ${at}.frames;
          const from = ${keep ? '0' : 'Math.max(0, kept.length - 1)'};
          const taken = ${keep ? 'kept.splice(0)' : 'kept.slice(from)'};
          let i = 0;
          for (const [, content] of taken) {
            const texture = content.get_texture();
            const out = Gio.File.new_for_path('${file}-' + i++ + '.png').replace(null, false, Gio.FileCreateFlags.NONE, null);
            await new Promise((resolve, reject) => Shell.Screenshot.composite_to_stream(texture, 0, 0, texture.get_width(), texture.get_height(), 1, null, 0, 0, 1, out, (o, result) => {
              try { Shell.Screenshot.composite_to_stream_finish(result); out.close(null); resolve(); } catch (err) { reject(err); }
            }));
          }
          return taken.map(([when]) => when);
        })()`);
        const frames = [];
        for (const [i, when] of times.entries()) {
          const png = `${file}-${i}.png`;
          const data = await sharp(png).ensureAlpha().extract({ left: x - left * pixels, top: y - top * pixels, width, height }).raw().toBuffer();
          fs.rmSync(png);
          frames.push({ width, height, data, at: when });
        }
        if (frames.length > 0) last = frames.at(-1);
        return frames;
      };
      const recorder = {
        /** Every one since last asked, in order. */
        frames: () => fetch(true),
        /** The newest, once none has come for `still` ms, or after two seconds where something always moves. */
        async latest(still = 120) {
          const end = Date.now() + 2000;
          while (Date.now() < end && Date.now() - (await ask(`${at}.last`)) < still) await pause(15);
          await fetch(false);
          return last;
        },
        /** The screen as it is once it is what is waited for, or false: a change asked for is there a moment later, more on a busy machine. */
        async shows(test, ms = 5000) {
          const end = Date.now() + ms;
          let seen = -1;
          do {
            const now = await ask(`${at}.last`);
            if (now !== seen) {
              seen = now;
              await fetch(false);
              if (last && test(last)) return last;
            } else await pause(10);
          } while (Date.now() < end);
          return false;
        },
        clear: () => ask(`(() => { ${at}.frames.length = 0; })()`),
        close: () => ask(`(() => { global.stage.disconnect(${at}.painted); ${at}.frames.length = 0; delete ${at}; imports.system.gc(); })()`),
      };
      if (!(await until(() => ask(`${at}.last > 0`), 5000))) throw new Error(`${connector} was not painted to be recorded`);
      return recorder;
    };

    const overviewShown = () => ask('({ shown: Main.overview.visible, moving: Main.overview.animationInProgress })');
    const gnome = {
      env,
      ubuntu: asUbuntu,
      screens: screensNow,
      layout,
      pointer,
      logind: login,
      async lock(on) {
        if ((await login.ask(on)) && (await until(() => ask(`Main.screenShield.locked === ${on} && Main.screenShield.active === ${on}`), 5000))) return true;
        throw new Error(`GNOME did not ${on ? 'lock' : 'unlock'}`);
      },
      record,
      async overview(on) {
        await ask(`Main.overview.${on ? 'show' : 'hide'}()`);
        const done = await until(async () => {
          const { shown, moving } = await overviewShown();
          return shown === on && !moving;
        }, 5000);
        if (done) return true;
        throw new Error(`the overview did not ${on ? 'open' : 'close'}`);
      },
      focused: () => ask('global.display.focus_window?.title ?? null'),
      async heldUp(fn) {
        const xwayland = Number(spawnSync('pgrep', ['-P', String(shell.child.pid), 'Xwayland']).stdout);
        if (!xwayland) throw new Error('no Xwayland to hold up');
        process.kill(xwayland, 'SIGSTOP');
        try {
          return await fn();
        } finally {
          process.kill(xwayland, 'SIGCONT');
        }
      },
      ask,
      log,
      pid: shell.child.pid,
      stop,
    };
    // Ubuntu's session starts on the desktop; upstream's starts in the overview.
    await gnome.overview(false);
    return gnome;
  } catch (err) {
    await stop();
    throw err;
  }
}

/** A pixel of a recorded frame, as [red, green, blue]. */
export function pixel(frame, x, y) {
  const at = (y * frame.width + x) * 4;
  return [frame.data[at], frame.data[at + 1], frame.data[at + 2]];
}
