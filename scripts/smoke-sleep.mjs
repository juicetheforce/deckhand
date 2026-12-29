/**
 * Deck sleep and the lock (src/sleep.ts): a locked session's Stream Decks are
 * dark and their keys do nothing, as logind says it through a fake on a private
 * bus standing in for the system bus; and the Sleep all decks action. Fake
 * decks; then the real daemon, for the wiring in src/index.ts, and that daemon
 * at KDE's own lock screen, under a headless KWin where there is one.
 *
 *   npm run build:ts && node scripts/smoke-sleep.mjs
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, promises as fs, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dbus from 'dbus-next';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-sleep-'));
process.env.FAKE_INPUT_LOG = path.join(TMP, 'input.log');
process.env.DECKHAND_INPUT_BIN = path.join(REPO, 'scripts/test/fake-input-helper.mjs');

/** Whatever way the suite ends, a check that throws or a runner's time limit included, no process or file of its own is left. */
const processes = new Set();
process.on('exit', () => {
  for (const pid of processes) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
  rmSync(TMP, { recursive: true, force: true });
});
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => process.exit(1));

/** A private bus with no services to start: one stands in for the system bus, and KWin gets one of its own. `at`: its socket's own path, for one that goes and comes back. */
async function privateBus(name, at) {
  const dir = path.join(TMP, name);
  await fs.mkdir(dir);
  await fs.writeFile(
    path.join(dir, 'bus.conf'),
    `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:${at ? `path=${at}` : `dir=${dir}`}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n`,
  );
  const [address, pid] = execFileSync('dbus-daemon', ['--config-file', path.join(dir, 'bus.conf'), '--fork', '--print-address=1', '--print-pid=1']).toString().trim().split('\n');
  processes.add(Number(pid));
  return { address, pid: Number(pid) };
}
const { address: busAddress, pid: busPid } = await privateBus('system');
process.env.DBUS_SYSTEM_BUS_ADDRESS = busAddress;

const { startDaemon, FakeDeck, connect, check, failureCount, sleep: wait } = await import('./test/control-harness.mjs');
const { startFakeLogind } = await import('./test/fake-logind.mjs');
const { startFakePowerdevil } = await import('./test/fake-powerdevil.mjs');
const lock = await import(path.join(REPO, 'dist/services/session-lock.js'));
const { sleep } = await import(path.join(REPO, 'dist/sleep.js'));
const { registry } = await import(path.join(REPO, 'dist/actions/index.js'));

const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await wait(20);
  }
  return false;
};

/**
 * KDE's own lock screen, under a headless KWin on a bus of its own: it locks
 * when asked as Meta+L asks it, unlocks when logind tells it to, and says both
 * to logind, here the fake one. Null where there is no KWin.
 *
 * The password window comes from a whole Plasma. Where that is not installed
 * its program aborts and KWin locks with a plain screen instead: as locked. A
 * core limit of 1 is the kernel's own word for handing such a crash to nobody.
 */
async function kdeLockScreen() {
  const found = (process.env.PATH ?? '').split(':').some((dir) => dir && existsSync(path.join(dir, 'kwin_wayland')));
  if (!found) return null;
  const bus = await privateBus('kwin');
  const scratch = (name) => path.join(TMP, 'kwin', name);
  await fs.mkdir(scratch('run'), { mode: 0o700 });
  const env = { ...process.env, DBUS_SESSION_BUS_ADDRESS: bus.address, XDG_RUNTIME_DIR: scratch('run'), XDG_CONFIG_HOME: scratch('config'), XDG_DATA_HOME: scratch('data'), XDG_STATE_HOME: scratch('state'), XDG_CACHE_HOME: scratch('cache'), XDG_CURRENT_DESKTOP: 'KDE', QT_QPA_PLATFORM: 'offscreen' };
  for (const name of ['WAYLAND_DISPLAY', 'DISPLAY', 'QT_QPA_PLATFORMTHEME']) delete env[name];
  const kwin = spawn('prlimit', ['--core=1:1', 'kwin_wayland', '--virtual', '--socket', 'lock', '--width', '640', '--height', '480'], { env, stdio: 'ignore', detached: true });
  // Its whole group: the lock screen's own program with it.
  processes.add(-kwin.pid);
  const gone = new Promise((resolve) => kwin.on('exit', resolve));
  const client = dbus.sessionBus({ busAddress: bus.address });
  const saver = async () => (await client.getProxyObject('org.freedesktop.ScreenSaver', '/ScreenSaver')).getInterface('org.freedesktop.ScreenSaver');
  const ready = await until(() => saver().then(() => true, () => false), 10_000);
  return {
    ready,
    lock: async () => void (await saver()).Lock().catch(() => undefined),
    locked: async () => (await saver()).GetActive(),
    async stop() {
      client.disconnect();
      for (const signal of ['SIGTERM', 'SIGKILL']) {
        try {
          process.kill(-kwin.pid, signal);
        } catch {}
        if (await Promise.race([gone.then(() => true), wait(3000)])) break;
      }
      processes.delete(-kwin.pid);
      process.kill(bus.pid);
    },
  };
}

/** What the daemon's own code says in the journal, as far as this suite runs it in its own process. */
const journal = [];
const { log } = console;
console.log = (...args) => {
  journal.push(args.join(' '));
  log(...args);
};
const stoppedByLock = () => journal.filter((line) => line.endsWith('this action presses no more keys')).length;

let presses = 0;
let releases = 0;
registry['test.press'] = { async execute() { presses++; } };
registry['test.release'] = { async execute() { releases++; } };
registry['test.slow'] = { execute: () => wait(1000) };
/** A press and a hold that mean different things, and what being let go without a lift means (ActionHandler.release, letGo). */
const held = [];
registry['test.held'] = { async release() { held.push('lifted'); return true; }, async letGo() { held.push('let go'); } };

const buttons = {
  0: { action: { type: 'test.press' }, onRelease: { type: 'test.release' } },
  1: { action: { type: 'sleep.all', mode: 'dim', level: 20 } },
  2: { action: { type: 'sleep.all', mode: 'off' } },
  3: { action: { type: 'brightness', value: 60 } },
  4: { action: { type: 'brightness', value: 33, deck: 'B' } },
  5: { action: { type: 'brightness', delta: -10, deck: 'B' } },
  6: { action: { type: 'brightness', value: 33, deck: 'GONE' } },
  7: { action: { type: 'brightness', delta: 10 } },
  8: { action: { type: 'toggle', keys: 'ctrl+shift' } },
  9: { action: { type: 'hotkey', keys: 'alt+f9', holdMs: 1500 } },
  10: { action: { type: 'keyHold', keys: 'f13' } },
  11: { action: { type: 'test.held' } },
  12: { action: { type: 'noop' }, onRelease: { type: 'test.slow' } },
  13: { action: { type: 'keyHold', keys: 'f14' }, onRelease: { type: 'keyHold', keys: 'f14', state: 'up' } },
  14: { action: { type: 'multi', steps: [{ type: 'noop', delayMs: 300 }, { type: 'keyHold', keys: 'shift' }] }, onRelease: { type: 'keyHold', keys: 'shift', state: 'up' } },
  15: { action: { type: 'multi', steps: [{ type: 'noop', delayMs: 300 }, { type: 'toggle', keys: 'ctrl' }] } },
  16: { action: { type: 'toggle', keys: 'alt' } },
  17: { action: { type: 'multi', steps: [{ type: 'text', text: 'a text long enough to be still on its way as the lock comes' }, { type: 'hotkey', keys: 'enter' }, { type: 'test.press' }] } },
  18: { action: { type: 'multi', steps: [{ type: 'noop', delayMs: 900 }, { type: 'text', text: 'x' }, { type: 'hotkey', keys: 'enter' }, { type: 'hotkey', keys: 'f9', holdMs: 20 }, { type: 'toggle', keys: 'ctrl' }, { type: 'keyHold', keys: 'shift' }, { type: 'test.press' }] } },
  19: { action: { type: 'noop' }, onRelease: { type: 'multi', steps: [{ type: 'text', text: 'let go' }, { type: 'noop', delayMs: 900 }, { type: 'hotkey', keys: 'enter' }, { type: 'test.release' }] } },
  20: { action: { type: 'text', text: 'x' } },
  21: { action: { type: 'page', to: 'other' } },
  22: { action: { type: 'keyHold', keys: 'f15' }, onRelease: { type: 'multi', steps: [{ type: 'noop', delayMs: 900 }, { type: 'keyHold', keys: 'f15', state: 'up' }] } },
  23: { action: { type: 'toggle', keys: 'ctrl' }, onRelease: { type: 'multi', steps: [{ type: 'noop', delayMs: 900 }, { type: 'toggle', keys: 'ctrl' }] } },
};
const CONFIG = {
  decks: { A: { brightness: 40 }, B: { brightness: 70 } },
  profiles: { home: { name: 'Home', layouts: { A: { startPage: 'main', pages: { main: { buttons }, other: { buttons: { 0: { action: { type: 'page', to: 'main' } } } } } }, B: { pages: { main: { buttons } } }, C: { pages: { main: { buttons } } } } } },
};

let logind = await startFakeLogind(busAddress);
lock.acquire();
await until(() => lock.lockState() === 'open');
const daemon = await startDaemon(TMP, CONFIG);
const a = new FakeDeck();
const b = new FakeDeck({ columns: 5, rows: 3, pixels: 72, model: 'originalv2', productName: 'Fake V2' });
await daemon.attach('A', a);
await daemon.attach('B', b);
const client = await connect(daemon.socket);
const status = async () => Object.fromEntries((await client.request('status')).result.decks.map((d) => [d.serial, d]));
const tap = async (deck, key) => {
  deck.press(key);
  await wait(40);
  deck.release(key);
  await wait(40);
};

console.log('awake');
check('each deck at its own brightness', a.brightness === 40 && b.brightness === 70);
check('status names no sleep', (await status()).A.sleep === undefined);

console.log('the screen locks');
logind.lock(true);
check('every deck at 0', await until(() => a.brightness === 0 && b.brightness === 0));
check('status says why, and keeps the brightness', (await status()).A.sleep === 'lock' && (await status()).A.brightness === 40);
await tap(a, 0);
await tap(a, 0);
await tap(b, 0);
check('a key pressed, and pressed again, runs nothing, its release neither', presses === 0 && releases === 0, `${presses} presses, ${releases} releases ran`);
check('…and wakes no deck', a.brightness === 0 && b.brightness === 0 && (await status()).A.sleep === 'lock', `${a.brightness}, ${b.brightness}`);
logind.lock(false);
check('unlocked: every deck back at its own brightness', await until(() => a.brightness === 40 && b.brightness === 70));
check('status names no sleep again', (await status()).B.sleep === undefined);
await tap(a, 0);
check('the first press runs its key, and its release', presses === 1 && releases === 1, `${presses} presses, ${releases} releases ran`);

console.log('a key held down as the lock comes');
{
  const before = [presses, releases];
  a.press(0);
  await wait(40);
  logind.lock(true);
  check('it is let go: its release runs then', await until(() => releases === before[1] + 1), `${releases - before[1]} ran`);
  a.release(0);
  await wait(40);
  check('…and once: the finger lifting in the lock runs nothing more', releases === before[1] + 1, `${releases - before[1]} ran`);
  a.press(0);
  await wait(40);
  logind.lock(false);
  await until(() => a.brightness === 40);
  a.release(0);
  await wait(40);
  check('a key pressed in the lock and let go after it runs nothing', presses === before[0] + 1 && releases === before[1] + 1, `${presses - before[0]} presses, ${releases - before[1]} releases ran`);
  a.press(11);
  await wait(40);
  logind.lock(true);
  await until(() => a.brightness === 0);
  a.release(11);
  await wait(40);
  logind.lock(false);
  await until(() => a.brightness === 40);
  check('a key that works for as long as it is held is told it was let go, once, and not that it was lifted', held.join() === 'let go', held.join());
}

console.log('a combo down as the lock comes');
{
  // The virtual keyboard's own word (scripts/test/fake-input-helper.mjs): what is down once it has done all it was told.
  const keyboard = async () => JSON.parse((await fs.readFile(process.env.FAKE_INPUT_LOG, 'utf8').catch(() => '')).trim().split('\n').at(-1) || '{"down":[]}');
  const down = async () => (await keyboard()).down.length;
  const told = async () => (await fs.readFile(process.env.FAKE_INPUT_LOG, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l).cmd);
  const nothingDown = () => until(async () => (await down()) === 0, 800);
  const unlock = async () => {
    logind.lock(false);
    await until(() => a.brightness === 40);
  };
  await tap(a, 8);
  check('held by its key until it is pressed again', (await until(async () => (await down()) === 2)) && (await status()).A.latched.join() === '8', JSON.stringify(await keyboard()));
  logind.lock(true);
  check('it is let go, before a password is typed', await nothingDown(), JSON.stringify(await keyboard()));
  check('…and its key says so', await until(async () => (await status()).A.latched.length === 0, 800));
  await wait(100);
  check('…once', (await told()).join() === 'DOWN,UP', (await told()).join());
  await unlock();

  const from = (await told()).length;
  a.press(13);
  await until(async () => (await down()) === 1);
  logind.lock(true);
  check('one held for as long as its key is: let go', await nothingDown(), JSON.stringify(await keyboard()));
  a.release(13);
  await wait(100);
  check('…once, by the key itself', (await told()).slice(from).join() === 'DOWN,UP', (await told()).slice(from).join());
  await unlock();

  a.press(12);
  await tap(a, 8);
  await until(async () => (await down()) === 2);
  logind.lock(true);
  check('…at once, whatever another key does as it is let go', await nothingDown(), JSON.stringify(await keyboard()));
  a.release(12);
  await until(async () => (await status()).A.latched.length === 0);
  await unlock();

  // The helper takes 30 ms a key to press a combo: the lock comes while it does.
  const said = stoppedByLock();
  a.press(8);
  logind.lock(true);
  a.release(8);
  await wait(300);
  check('one still on its way down as the lock comes does not stay', (await down()) === 0 && (await status()).A.latched.length === 0, `${JSON.stringify(await keyboard())}, latched: ${(await status()).A.latched}`);
  check('…and the journal says the lock ended it', stoppedByLock() === said + 1, `${stoppedByLock() - said} times`);
  await unlock();
  await tap(a, 8);
  check('…and the first press after it holds the combo down again', (await until(async () => (await down()) === 2, 800)) && (await status()).A.latched.join() === '8', JSON.stringify(await keyboard()));
  await tap(a, 8);
  await nothingDown();

  a.press(9);
  a.release(9);
  await until(async () => (await down()) === 2);
  logind.lock(true);
  check("a hotkey's own long hold is let go", await nothingDown(), JSON.stringify(await keyboard()));
  await unlock();
  await tap(a, 10);
  await until(async () => (await down()) === 1);
  logind.lock(true);
  check('…and a combo pressed with nothing to release it', await nothingDown(), JSON.stringify(await keyboard()));
  await unlock();

  // An action still running as the lock comes, a step of which would hold a key down after everything was let go.
  for (const [key, what] of [[14, 'held'], [15, 'latched']]) {
    a.press(key);
    logind.lock(true);
    a.release(key);
    await wait(600);
    check(`a key a later step would have ${what} is not put down in the lock`, (await down()) === 0 && (await status()).A.latched.length === 0, `${JSON.stringify(await keyboard())}, latched: ${(await status()).A.latched}`);
    await unlock();
  }
}

console.log('what the lock let go, still ending after the unlock');
{
  const down = async () => JSON.parse((await fs.readFile(process.env.FAKE_INPUT_LOG, 'utf8')).trim().split('\n').at(-1)).down.length;
  const through = async () => {
    logind.lock(true);
    await until(() => a.brightness === 0);
    logind.lock(false);
    await until(() => a.brightness === 40);
  };
  // An On release that takes a second, under way as the session is unlocked again.
  a.press(12);
  await wait(40);
  a.press(13);
  await until(async () => (await down()) === 1);
  await through();
  a.release(12);
  a.release(13);
  await tap(a, 8);
  a.press(13);
  await until(async () => (await down()) === 3);
  await wait(1200);
  check('a slow On release does not undo what was pressed since', (await down()) === 3 && (await status()).A.latched.join() === '8', `${await down()} down, latched: ${(await status()).A.latched}`);
  a.release(13);
  await tap(a, 8);
  await until(async () => (await down()) === 0);

  await tap(a, 9);
  await until(async () => (await down()) === 2);
  await through();
  await tap(a, 16);
  await until(async () => (await down()) === 1);
  await wait(1700);
  check("nor does a hotkey's long hold, as its own time runs out", (await down()) === 1 && (await status()).A.latched.join() === '16', `${await down()} down, latched: ${(await status()).A.latched}`);
  await tap(a, 16);
  await until(async () => (await down()) === 0);
}

console.log('an action still running as the lock comes');
{
  const commands = async () => (await fs.readFile(process.env.FAKE_INPUT_LOG, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const told = async () => (await commands()).length;
  const down = async () => (await commands()).at(-1).down.length;
  const ENTER = 28;
  const goes = async (locked) => {
    logind.lock(locked);
    await until(() => a.brightness === (locked ? 0 : 40));
  };
  let from = await told();
  let before = [presses, releases];
  await tap(a, 17);
  await until(async () => (await told()) > from + 3);
  await goes(true);
  // Its last step has run, so it is over: every key it pressed is in the log.
  check('a step that sends no key still runs', await until(() => presses === before[0] + 1), `${presses - before[0]} ran`);
  const typed = (await commands()).slice(from);
  check('the text it was typing stops part-way, and its Enter is not pressed: both would land in the password box', typed.length < 59 && !typed.some((c) => c.codes.includes(ENTER)), `${typed.length} of 59 letters, Enter: ${typed.some((c) => c.codes.includes(ENTER))}`);
  await goes(false);

  // A lock come and gone before the steps that press keys are reached: Enter would still follow half a text.
  from = await told();
  before = [presses, releases];
  const said = stoppedByLock();
  await tap(a, 18);
  await goes(true);
  await goes(false);
  check('one the lock came and went under finishes too', presses === before[0] && (await until(() => presses === before[0] + 1)), `${presses - before[0]} ran`);
  check('…and presses no key either: none typed, tapped, held or latched', (await told()) === from && (await status()).A.latched.length === 0, `${(await told()) - from} more, latched: ${(await status()).A.latched}`);
  check('…and the journal says so once, not once a step', stoppedByLock() === said + 1, `${stoppedByLock() - said} times`);

  a.press(19);
  await wait(40);
  await goes(true);
  a.release(19);
  await wait(60);
  check('an On release, which the lock itself runs, types nothing', (await told()) === from, `${(await told()) - from} typed`);
  await goes(false);
  check('…nor after the unlock, though it finishes', releases === before[1] && (await until(() => releases === before[1] + 1)) && (await told()) === from, `${releases - before[1]} ran, ${(await told()) - from} typed`);

  // Two keys held as the page changes, let go one after the other: the lock comes and goes under the first's slow On release.
  from = await told();
  before = [presses, releases];
  a.press(12);
  a.press(19);
  await wait(40);
  a.press(21);
  await wait(100);
  await goes(true);
  await goes(false);
  check('one let go by a page change, still waiting its turn as the lock came, finishes', releases === before[1] && (await until(() => releases === before[1] + 1)), `${releases - before[1]} ran`);
  check('…and types nothing after the unlock', (await told()) === from, `${(await told()) - from} typed`);
  for (const key of [12, 19, 21]) a.release(key);
  await until(async () => (await status()).A.page === 'other');
  await tap(a, 0);
  await until(async () => (await status()).A.page === 'main');

  // One held and one latched as the lock comes, which runs their slow On releases; and both again before those have ended.
  const both = async (what) => {
    for (const key of [22, 23]) a[what](key);
    await until(async () => (await down()) === (what === 'press' ? 2 : 0));
  };
  await both('press');
  await goes(true);
  await until(async () => (await down()) === 0);
  await goes(false);
  for (const key of [22, 23]) a.release(key);
  await both('press');
  await wait(1000);
  check('an action a lock has ended lets go of nothing pressed since', (await down()) === 2 && (await status()).A.latched.join() === '23', `${JSON.stringify((await commands()).at(-1))}, latched: ${(await status()).A.latched}`);
  await both('release');
  check('…and the keys themselves still do', (await down()) === 0 && (await status()).A.latched.length === 0, `${JSON.stringify((await commands()).at(-1))}, latched: ${(await status()).A.latched}`);
  from = await told();

  // The virtual keyboard gone, and starting again for the press: the lock comes while the press waits for it.
  const helper = readFileSync(`/proc/self/task/${process.pid}/children`, 'utf8').trim().split(' ').find((pid) => readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('fake-input-helper'));
  process.env.FAKE_INPUT_READY_AFTER = '500';
  process.kill(Number(helper), 'SIGKILL');
  await until(() => !existsSync(`/proc/${helper}`));
  await tap(a, 20);
  await goes(true);
  await wait(700);
  check('a key that waited for the virtual keyboard to start types nothing, the lock having come meanwhile', (await told()) === from, `${(await told()) - from} typed`);
  await goes(false);
  delete process.env.FAKE_INPUT_READY_AFTER;

  await tap(a, 20);
  check('a key pressed after the unlock types', await until(async () => (await told()) === from + 1), `${(await told()) - from} typed`);
  await goes(true);
  await client.request('action.run', { serial: 'A', action: { type: 'text', text: 'x' } });
  check('an action run over the control socket is no key: it types in a lock too', (await told()) === from + 2, `${(await told()) - from - 1} typed`);
  await goes(false);
}

console.log('Sleep all decks, and a lock');
{
  await tap(a, 1);
  logind.lock(true);
  await until(() => a.brightness === 0 && b.brightness === 0);
  await tap(b, 0);
  check('a press in the lock does not end it', sleep.allActive() && a.brightness === 0 && b.brightness === 0, `${sleep.allActive()}, ${a.brightness}, ${b.brightness}`);
  logind.lock(false);
  check('unlocked: every deck dimmed as it was', await until(() => a.brightness === 20 && b.brightness === 20), `${a.brightness}, ${b.brightness}`);
  const before = presses;
  await tap(b, 0);
  check('…and a press ends it, as at any other time', presses === before + 1 && a.brightness === 40 && b.brightness === 70);
  await tap(a, 2);
  logind.lock(true);
  await until(() => lock.lockState() === 'locked');
  await tap(a, 0);
  logind.lock(false);
  await until(() => lock.lockState() === 'open');
  await wait(50);
  check('turned off before the lock: still off after it', sleep.allActive() && a.brightness === 0 && b.brightness === 0, `${a.brightness}, ${b.brightness}`);
  await tap(a, 0);
  check('…and the first press wakes them, as it would have without the lock', presses === before + 1 && a.brightness === 40 && b.brightness === 70);
}

console.log('not the active session');
const pressed = async () => JSON.parse((await fs.readFile(process.env.FAKE_INPUT_LOG, 'utf8')).trim().split('\n').at(-1)).down.length;
await tap(a, 8);
await until(async () => (await pressed()) === 2);
a.press(14);
logind.activate(false);
check('every deck at 0', await until(() => a.brightness === 0 && b.brightness === 0));
{
  await wait(600);
  a.release(14);
  check('what a key held down is let go, and a later step of another holds nothing', (await pressed()) === 0 && (await status()).A.latched.length === 0, `${await pressed()} down, latched: ${(await status()).A.latched}`);
  const before = [presses, releases];
  await tap(a, 0);
  await tap(a, 0);
  check('a key pressed, and pressed again, runs nothing and wakes nothing', presses === before[0] && releases === before[1] && a.brightness === 0, `${presses - before[0]} ran, at ${a.brightness}`);
}
logind.activate(true);
check('active again: awake', await until(() => a.brightness === 40 && b.brightness === 70));

console.log('a press while asleep, on a key that sets the brightness');
logind.lock(true);
await until(() => a.brightness === 0);
await daemon.sessions.get('A').setBrightness(55);
check('a level set while asleep changes nothing on the deck', a.brightness === 0);
logind.lock(false);
check('…and is what it wakes to', await until(() => a.brightness === 55));
await daemon.sessions.get('A').setBrightness(0);
check("a person's own brightness still cannot go below 5", a.brightness === 5);
await daemon.sessions.get('A').setBrightness(40);

console.log('the lock state cannot be read');
{
  logind.lock(true);
  await until(() => a.brightness === 0);
  const before = presses;
  await logind.stop();
  await until(() => lock.lockState() === 'unknown');
  await tap(a, 0);
  await tap(a, 0);
  check('logind gone in a lock: the decks stay as locked as they were', presses === before && a.brightness === 0 && b.brightness === 0, `${presses - before} ran, at ${a.brightness} and ${b.brightness}`);
  logind = await startFakeLogind(busAddress);
  check('…until it is back and says otherwise', await until(() => a.brightness === 40 && b.brightness === 70));
  await logind.stop();
  await until(() => lock.lockState() === 'unknown');
  await tap(a, 0);
  check('gone while unlocked: the keys go on working', presses === before + 1 && a.brightness === 40, `${presses - before} ran, at ${a.brightness}`);
  logind = await startFakeLogind(busAddress);
  await until(() => lock.lockState() === 'open');
}

console.log('the system bus goes away');
{
  lock.release();
  const at = path.join(TMP, 'other.sock');
  let other = await privateBus('other', at);
  process.env.DBUS_SYSTEM_BUS_ADDRESS = other.address;
  let theirs = await startFakeLogind(other.address);
  lock.acquire();
  await until(() => lock.lockState() === 'open');
  theirs.lock(true);
  check('locked, on a bus of its own', await until(() => a.brightness === 0));
  process.kill(other.pid);
  check('it closes: noticed', await until(() => lock.lockState() === 'unknown'), lock.lockState());
  check('…and the decks stay locked', a.brightness === 0 && b.brightness === 0, `${a.brightness}, ${b.brightness}`);
  other = await privateBus('another', at);
  theirs = await startFakeLogind(other.address);
  lock.retry();
  check('back, and unlocked: the decks wake, and are not dead for good', await until(() => a.brightness === 40 && b.brightness === 70), `${a.brightness}, ${b.brightness}`);
  process.kill(other.pid);
  await until(() => lock.lockState() === 'unknown');
  const before = presses;
  await tap(a, 0);
  check('it closes while the session is open: the keys go on working', presses === before + 1 && a.brightness === 40);
  other = await privateBus('a third', at);
  theirs = await startFakeLogind(other.address);
  theirs.lock(true);
  lock.retry();
  check('…and a lock is heard once it is back', await until(() => a.brightness === 0 && b.brightness === 0), `${a.brightness}, ${b.brightness}`);
  lock.release();
  await theirs.stop();
  process.kill(other.pid);
  process.env.DBUS_SYSTEM_BUS_ADDRESS = busAddress;
  lock.acquire();
  await until(() => a.brightness === 40 && b.brightness === 70);
}

console.log('the setting off');
sleep.setOnLock(false);
logind.lock(true);
await until(() => lock.lockState() === 'locked');
await wait(50);
check('locked: the decks stay lit', a.brightness === 40 && b.brightness === 70);
{
  const before = [presses, releases];
  await tap(a, 0);
  await tap(a, 0);
  check('…and their keys do nothing all the same', presses === before[0] && releases === before[1], `${presses - before[0]} ran`);
  // The desktop goes idle at its lock screen: that darkens a deck as at any time, and a press is still nothing.
  sleep.setIdle('sleep');
  check('…nor once the idle desktop has darkened them', a.brightness === 0 && (await status()).A.sleep === 'idle');
  await tap(a, 0);
  check('…when a press does not wake them either', presses === before[0] && a.brightness === 0, `${presses - before[0]} ran, at ${a.brightness}`);
  sleep.setIdle(null);
  check('…and the desktop in use again does', a.brightness === 40 && b.brightness === 70);
}
sleep.setOnLock(true);
check('turned on while locked: dark', await until(() => a.brightness === 0));
sleep.setOnLock(false);
check('turned off while locked: lit', await until(() => a.brightness === 40));
sleep.setOnLock(true);
logind.lock(false);
await until(() => a.brightness === 40 && lock.lockState() === 'open');

console.log('Sleep all decks: dim');
await tap(a, 1);
check('every deck dimmed to its level', a.brightness === 20 && b.brightness === 20);
check('status says why', (await status()).B.sleep === 'all');
const before = presses;
await tap(b, 0);
check('a press on any deck runs its key', presses === before + 1);
check('…and wakes them all', a.brightness === 40 && b.brightness === 70);
await tap(a, 1);
await tap(a, 1);
check("its own key, pressed while dimmed, wakes them and does not dim them again", a.brightness === 40 && b.brightness === 70 && !sleep.allActive());
await daemon.sessions.get('A').setBrightness(10);
await tap(b, 1);
check('a deck set lower than the level stays where it is', a.brightness === 10 && b.brightness === 20);
await tap(b, 1);
await daemon.sessions.get('A').setBrightness(40);

console.log('Sleep all decks: off');
await tap(a, 2);
check('every deck dark', a.brightness === 0 && b.brightness === 0);
const offBefore = [presses, releases];
b.press(0);
await wait(40);
check('a press wakes them all', a.brightness === 40 && b.brightness === 70);
b.release(0);
await wait(40);
check('…and is swallowed, its release too', presses === offBefore[0] && releases === offBefore[1]);
await tap(a, 2);
const late = new FakeDeck({ columns: 5, rows: 3, pixels: 72, model: 'originalv2', productName: 'Late' });
await daemon.attach('C', late);
check('a deck plugged in while they sleep starts dark', late.brightness === 0);
await tap(a, 0);
check('and wakes with them', late.brightness !== 0 && a.brightness === 40);

console.log('Brightness, on another deck');
await tap(a, 4);
check('it sets the deck it names, not its own', b.brightness === 33 && a.brightness === 40);
await tap(a, 5);
check('it nudges from that deck\'s own level', b.brightness === 23 && a.brightness === 40);
await tap(a, 7);
check('with none named, it is this deck', a.brightness === 50 && b.brightness === 23);
await tap(a, 6);
const gone = (await status()).A.failed ?? [];
check('a deck not connected: the press fails, and says so', gone.some((f) => f.key === '6' && /not connected/.test(f.error)), JSON.stringify(gone));
await daemon.sessions.get('A').setBrightness(40);
await daemon.sessions.get('B').setBrightness(70);

console.log('a virtual deck, dimmed in software');
{
  const levels = [];
  const panel = { serial: 'PANEL', canDim: () => true, followsDesktop: () => false, setBrightness: async () => {}, currentBrightness: () => 100, applySleep(level) { levels.push(level); }, invalidateByType() {} };
  sleep.add(panel);
  logind.lock(true);
  await until(() => a.brightness === 0);
  check('a lock leaves it alone: its screen has the lock screen and power saving', sleep.reason(panel) === null && levels.every((l) => l === null));
  logind.lock(false);
  await until(() => a.brightness === 40);
  await tap(a, 1);
  check('Sleep all decks dims it to the level', levels.at(-1) === 20 && sleep.reason(panel) === 'all');
  check('a touch brings every deck back, and runs its key', sleep.press(panel) === 'woke' && a.brightness === 40 && levels.at(-1) === null);
  await tap(a, 2);
  check('Sleep all decks off: pure black', levels.at(-1) === 0);
  check('a touch only wakes', sleep.press(panel) === 'swallow' && levels.at(-1) === null);
  sleep.remove(panel);
}

console.log('the desktop goes idle');
{
  const REDIM = 300;
  sleep.setIdleSettings(25, REDIM);
  const levels = [];
  const panel = { serial: 'PANEL2', canDim: () => true, followsDesktop: () => false, setBrightness: async () => {}, currentBrightness: () => 100, applySleep(level) { levels.push(level); }, invalidateByType() {} };
  sleep.add(panel);
  sleep.setIdle('dim');
  check('dim: every Stream Deck at "Dim to"', a.brightness === 25 && b.brightness === 25);
  check('status says why', (await status()).A.sleep === 'idle');
  check('a virtual deck is left out: its monitor has its own power saving', sleep.reason(panel) === null && levels.every((l) => l === null));
  await daemon.sessions.get('B').setBrightness(10);
  check('a deck set lower than "Dim to" stays where it is', b.brightness === 10);
  await daemon.sessions.get('B').setBrightness(70);
  let before = presses;
  await tap(a, 0);
  check('a press on a dimmed deck runs its key', presses === before + 1);
  check('…and wakes that deck, not the other', a.brightness === 40 && b.brightness === 25);
  await wait(REDIM + 150);
  check('the desktop still idle: the re-dim deadline puts it back', a.brightness === 25);
  await tap(a, 0);
  await wait(REDIM - 150);
  await tap(b, 0);
  await wait(REDIM - 150);
  check('another deck press restarts the deadline', a.brightness === 40 && b.brightness === 70);
  await wait(250);
  check('…and both go back when it ends', a.brightness === 25 && b.brightness === 25);
  await tap(a, 0);
  sleep.setIdle(null);
  check('resumed: every deck awake', a.brightness === 40 && b.brightness === 70);
  sleep.setIdle('dim');
  check('idle again', a.brightness === 25);
  await tap(a, 0);
  sleep.setIdle(null);
  await wait(REDIM + 100);
  check('resumed cancels the deadline: nothing dims later', a.brightness === 40 && b.brightness === 70);

  sleep.setIdle('sleep');
  check('sleep: every Stream Deck dark', a.brightness === 0 && b.brightness === 0);
  before = [presses, releases];
  await tap(a, 0);
  check('a press on a sleeping deck only wakes it, its release swallowed', presses === before[0] && releases === before[1] && a.brightness === 40 && b.brightness === 0);
  await wait(REDIM + 150);
  check('the deadline puts it back to sleep', a.brightness === 0);
  sleep.setIdle('dim');
  sleep.setIdle(null);
  check('resumed from sleep: awake', a.brightness === 40 && b.brightness === 70);

  sleep.setIdle('dim');
  await tap(a, 0);
  logind.lock(true);
  await until(() => a.brightness === 0 && b.brightness === 0);
  await wait(REDIM + 100);
  check('a lock overrides the deadline: dark, and nothing changes when it would have ended', a.brightness === 0 && b.brightness === 0);
  await tap(a, 0);
  logind.lock(false);
  check('unlocked, still idle: dimmed, the deck woken before the lock and pressed in it with the rest', await until(() => a.brightness === 25 && b.brightness === 25), `${a.brightness}, ${b.brightness}`);
  sleep.setIdle(null);
  await tap(a, 1);
  sleep.setIdle('sleep');
  check('Sleep all decks dimmed and idle asleep: the darker wins', a.brightness === 0 && (await status()).A.sleep === 'idle');
  sleep.setIdle(null);
  check('…and idle ending leaves Sleep all decks', a.brightness === 20 && sleep.allActive());
  await tap(a, 1);
  sleep.setIdleSettings(20, 0);
  sleep.remove(panel);
}

console.log('a deck with no backlight');
const letGo = [];
const virtual = { serial: 'V', canDim: () => false, followsDesktop: () => true, setBrightness: async () => {}, currentBrightness: () => 100, applySleep(level) { if (level !== null) throw new Error('must not be dimmed'); }, letGo: (why) => letGo.push(why), invalidateByType() {} };
sleep.add(virtual);
logind.lock(true);
await until(() => a.brightness === 0);
check('it is never asleep', sleep.reason(virtual) === null);
check('…but the lock has it all the same: what it held is let go, and a press does nothing', letGo.length === 1 && sleep.press(virtual) === 'swallow', `${letGo}`);
logind.lock(false);
await until(() => a.brightness === 40);
sleep.remove(virtual);

lock.release();
{
  const before = presses;
  await tap(a, 0);
  check('a lock state nobody can read, as on a machine without logind: the keys work', lock.lastLockState() === 'unknown' && presses === before + 1, `${lock.lastLockState()}, ${presses - before} ran`);
}
client.close();
await logind.stop();

console.log('the daemon');
logind = await startFakeLogind(busAddress);
const CONFIG_DIR = path.join(TMP, 'config');
const DECKS_FILE = path.join(TMP, 'decks.json');
const DECK_LOG = path.join(TMP, 'deck.log');
const SOCKET = path.join(TMP, 'real.sock');
const PRESS = path.join(TMP, 'press.json');
const TYPED = path.join(TMP, 'typed.log');
const RAN = path.join(TMP, 'ran.log');
await fs.mkdir(CONFIG_DIR);
await fs.writeFile(PRESS, '{}');
// A command key's program is started through systemd-run: the stand-in starts nothing and writes a line instead.
await fs.mkdir(path.join(TMP, 'bin'));
await fs.symlink(path.join(REPO, 'scripts/test/fake-systemd-run.mjs'), path.join(TMP, 'bin', 'systemd-run'));
const keys = {
  0: { action: { type: 'text', text: 'hi' } },
  1: { action: { type: 'command', command: 'a command' } },
  2: { action: { type: 'hotkey', keys: 'f13', holdMs: 50 } },
  3: { action: { type: 'multi', steps: [{ type: 'text', text: 'a long text '.repeat(25) }, { type: 'hotkey', keys: 'enter' }, { type: 'command', command: 'a command' }] } },
};
const realConfig = { decks: { XL1: { brightness: 50 } }, profiles: { home: { name: 'Home', layouts: { XL1: { pages: { main: { buttons: keys } } }, XL2: { pages: { main: { buttons: {} } } } } } } };
await fs.writeFile(path.join(CONFIG_DIR, 'config.json'), JSON.stringify(realConfig));
await fs.writeFile(DECKS_FILE, JSON.stringify([{ model: 'xl', path: '/fake/xl-0', serialNumber: 'XL1', productName: 'Fake XL' }]));
const startReal = (env = {}) => {
  const child = spawn(process.execPath, ['--import', path.join(REPO, 'scripts/test/fake-decks.mjs'), path.join(REPO, 'dist/index.js')], {
    env: {
      ...process.env,
      DECKHAND_CONFIG_DIR: CONFIG_DIR,
      DECKHAND_STATE_DIR: path.join(TMP, 'state'),
      DECKHAND_SOCKET: SOCKET,
      FAKE_DECKS_FILE: DECKS_FILE,
      FAKE_DECKS_LOG: DECK_LOG,
      FAKE_DECKS_PRESS: PRESS,
      FAKE_INPUT_LOG: TYPED,
      FAKE_SYSTEMD_RUN_LOG: RAN,
      PATH: `${path.join(TMP, 'bin')}:${process.env.PATH}`,
      ...env,
    },
    stdio: 'ignore',
  });
  processes.add(child.pid);
  const exited = new Promise((resolve) => child.on('exit', resolve)).then(() => processes.delete(child.pid));
  return Object.assign(() => (child.kill('SIGTERM'), exited), { pid: child.pid });
};
let stopReal = startReal();
const lines = async (file) => (await fs.readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean);
const lastLevel = async () => (await lines(DECK_LOG)).filter((l) => l.startsWith('brightness')).at(-1);
const reaches = (level, ms = 5000) => until(() => lastLevel().then((l) => l === `brightness XL1 ${level}`), ms);
let pressId = 0;
const press = async (index) => {
  await fs.writeFile(PRESS, JSON.stringify({ id: ++pressId, serial: 'XL1', index, holdMs: 30 }));
  await wait(200);
};
/** What the two keys have done so far: letters typed, and commands run. */
const done = async () => `${(await lines(TYPED)).length} typed, ${(await lines(RAN)).length} run`;
const comesTo = (what) => until(async () => (await done()) === what);
check('it attaches at its brightness', await reaches(50, 10_000));
await press(0);
await press(1);
check('a key that types, and one that runs a command', await comesTo('2 typed, 1 run'), await done());
/** Both keys pressed three times over at a lock screen: the first press alone would prove nothing, for a deck asleep swallows one anyway. The lock comes while a third is still typing. */
async function atTheLockScreen(lockIt, unlockIt) {
  const [typing, ran0] = [(await lines(TYPED)).length, (await lines(RAN)).length];
  await press(3);
  await until(async () => (await lines(TYPED)).length > typing + 3);
  await lockIt();
  check('it follows logind with no virtual deck: a lock darkens the deck', await reaches(0));
  check('a multi action still typing stops, and runs its command', await until(async () => (await lines(RAN)).length === ran0 + 1, 1000), `${(await lines(RAN)).length - ran0} run`);
  await wait(60);
  const before = await done();
  check('…with part of its text typed, and no Enter', (await lines(TYPED)).length < typing + 300 && !(await lines(TYPED)).some((l) => JSON.parse(l).codes.join() === '28'), `${(await lines(TYPED)).length - typing} of 300 letters`);
  for (let i = 0; i < 3; i++) for (const key of [0, 1]) await press(key);
  check('neither key does anything, however often it is pressed', (await done()) === before, `${before}, then ${await done()}`);
  check('…and the deck stays dark', (await lastLevel()) === 'brightness XL1 0', await lastLevel());
  await unlockIt();
  check('unlocking wakes it', await reaches(50));
  const [typed, ran] = before.match(/\d+/g).map(Number);
  await press(0);
  await press(1);
  check('…and the first press of each key works', await comesTo(`${typed + 2} typed, ${ran + 1} run`), `${before}, then ${await done()}`);
}
await atTheLockScreen(() => logind.lock(true), () => logind.lock(false));
const kde = await kdeLockScreen();
console.log(`the daemon, at KDE's own lock screen${kde ? '' : ': skipped — no kwin_wayland on this machine'}`);
if (kde) {
  try {
    check('KWin offers one', kde.ready);
    await atTheLockScreen(
      async () => {
        await kde.lock();
        check('KDE locks itself', await until(kde.locked, 10_000));
      },
      async () => {
        logind.unlock();
        check('KDE unlocks itself', await until(async () => !(await kde.locked()), 10_000));
      },
    );
  } finally {
    await kde.stop();
  }
}
realConfig.defaults = { sleep: { onLock: false } };
await fs.writeFile(path.join(CONFIG_DIR, 'config.json'), JSON.stringify(realConfig));
await wait(800);
logind.lock(true);
await wait(600);
check('"defaults.sleep.onLock": false, by a reload: a lock leaves it lit', (await lastLevel()) === 'brightness XL1 50');
{
  const before = await done();
  for (let i = 0; i < 2; i++) for (const key of [0, 1]) await press(key);
  check('…and its keys do nothing', (await done()) === before, `${before}, then ${await done()}`);
}
await stopReal();
await logind.stop();
delete realConfig.defaults;
await fs.writeFile(path.join(CONFIG_DIR, 'config.json'), JSON.stringify(realConfig));

console.log('the daemon, started in a lock');
{
  // logind takes a moment to answer; what the deck was told before that is what this is about.
  logind = await startFakeLogind(busAddress, { answersAfter: 300 });
  logind.lock(true);
  await fs.rm(DECK_LOG, { force: true });
  const before = await done();
  stopReal = startReal();
  check('the deck is dark from the first', (await until(async () => (await lastLevel()) !== undefined, 10_000)) && (await lines(DECK_LOG)).filter((l) => l.startsWith('brightness'))[0] === 'brightness XL1 0', (await lines(DECK_LOG)).join('; '));
  await press(0);
  await press(1);
  check('…and its keys do nothing', (await done()) === before, `${before}, then ${await done()}`);
  await wait(500);
  check('…nor is it ever lit', (await lines(DECK_LOG)).every((l) => l !== 'brightness XL1 50'), (await lines(DECK_LOG)).join('; '));
  logind.lock(false);
  check('unlocked: lit', await reaches(50));

  // The only deck unplugged and plugged in again: logind is given up with it, and asked afresh.
  logind.lock(true);
  await reaches(0);
  const plugged = await fs.readFile(DECKS_FILE, 'utf8');
  const count = async (what) => (await lines(DECK_LOG)).filter((l) => l.startsWith(what)).length;
  await fs.writeFile(DECKS_FILE, '[]');
  process.kill(stopReal.pid, 'SIGUSR2');
  await until(async () => (await count('close')) === 1, 5000);
  const from = (await lines(DECK_LOG)).length;
  await fs.writeFile(DECKS_FILE, plugged);
  process.kill(stopReal.pid, 'SIGUSR2');
  await until(async () => (await count('open')) === 2, 5000);
  await press(0);
  await press(1);
  await wait(500);
  check('the only deck unplugged and plugged in again in a lock: dark from the first', (await lines(DECK_LOG)).slice(from).filter((l) => l.startsWith('brightness')).join() === 'brightness XL1 0', (await lines(DECK_LOG)).slice(from).join('; '));
  check('…and its keys do nothing', (await done()) === before, `${before}, then ${await done()}`);

  // Plugged in again where logind can no longer be read: what it said to the last deck is no longer known to hold.
  await logind.stop();
  await wait(200);
  await fs.writeFile(DECKS_FILE, '[]');
  process.kill(stopReal.pid, 'SIGUSR2');
  await until(async () => (await count('close')) === 2, 5000);
  await fs.writeFile(DECKS_FILE, plugged);
  process.kill(stopReal.pid, 'SIGUSR2');
  check('plugged in again with no logind to ask: lit, for it would be dead otherwise', await reaches(50));
  await wait(300);
  const typed = (await lines(TYPED)).length;
  await press(2);
  check('…and a key of it can be held down', await until(async () => (await lines(TYPED)).length === typed + 2), `${(await lines(TYPED)).length - typed} commands to the keyboard`);
  await stopReal();
}

console.log('the daemon, its only deck unplugged while a key of it types');
{
  logind = await startFakeLogind(busAddress);
  await fs.rm(DECK_LOG, { force: true });
  stopReal = startReal();
  await reaches(50, 10_000);
  const plugged = await fs.readFile(DECKS_FILE, 'utf8');
  const count = async (what) => (await lines(DECK_LOG)).filter((l) => l.startsWith(what)).length;
  const [typing, ran] = [(await lines(TYPED)).length, (await lines(RAN)).length];
  await press(3);
  await until(async () => (await lines(TYPED)).length > typing + 3);
  await fs.writeFile(DECKS_FILE, '[]');
  process.kill(stopReal.pid, 'SIGUSR2');
  await until(async () => (await count('close')) === 1, 5000);
  const atUnplug = (await lines(TYPED)).length;
  check('it types on, its deck gone', await until(async () => (await lines(TYPED)).length > atUnplug + 5));
  logind.lock(true);
  check('a lock ends that too, and its command still runs', await until(async () => (await lines(RAN)).length === ran + 1, 1500), `${(await lines(RAN)).length - ran} run`);
  const typed = (await lines(TYPED)).slice(typing).map((l) => JSON.parse(l));
  check('…with part of its text typed, and no Enter', typed.length < 300 && !typed.some((c) => c.codes.includes(28)), `${typed.length} of 300 letters`);
  const from = (await lines(DECK_LOG)).length;
  const levels = async () => (await lines(DECK_LOG)).slice(from).filter((l) => l.startsWith('brightness'));
  await fs.writeFile(DECKS_FILE, plugged);
  process.kill(stopReal.pid, 'SIGUSR2');
  check('the deck plugged in again in the lock: dark from the first', (await until(async () => (await levels()).length > 0, 5000)) && (await levels())[0] === 'brightness XL1 0', (await levels()).join('; '));
  logind.lock(false);
  await reaches(50);
  await press(0);
  check('…and after the unlock its keys type', await until(async () => (await lines(TYPED)).length === typing + typed.length + 2), `${(await lines(TYPED)).length - typing - typed.length} typed`);
  await stopReal();
  await logind.stop();
}

console.log('the daemon, its config saved while it asks logind');
{
  logind = await startFakeLogind(busAddress, { answersAfter: 1500 });
  await fs.rm(DECK_LOG, { force: true });
  stopReal = startReal();
  await until(async () => (await lines(DECK_LOG)).includes('open XL1'), 10_000);
  keys[0].action.text = 'hey';
  await fs.writeFile(path.join(CONFIG_DIR, 'config.json'), JSON.stringify(realConfig));
  await reaches(50);
  await wait(200);
  const typed = (await lines(TYPED)).length;
  await press(0);
  check('the deck comes with what was saved', await until(async () => (await lines(TYPED)).length === typed + 3), `${(await lines(TYPED)).length - typed} typed`);
  keys[0].action.text = 'hi';
  await stopReal();
  await logind.stop();
  await fs.writeFile(path.join(CONFIG_DIR, 'config.json'), JSON.stringify(realConfig));
}

console.log('the daemon, with a logind that never answers');
{
  logind = await startFakeLogind(busAddress, { answersAfter: null });
  await fs.rm(DECK_LOG, { force: true });
  const [typed] = (await done()).match(/\d+/g).map(Number);
  const one = await fs.readFile(DECKS_FILE, 'utf8');
  await fs.writeFile(DECKS_FILE, JSON.stringify([...JSON.parse(one), { model: 'xl', path: '/fake/xl-1', serialNumber: 'XL2', productName: 'Fake XL' }]));
  stopReal = startReal();
  check('the deck comes all the same', await reaches(50, 10_000));
  const first = Date.now();
  check('…and a second one without waiting for it again', (await until(async () => (await lines(DECK_LOG)).some((l) => l.startsWith('brightness XL2')), 5000)) && Date.now() - first < 1500, `${Date.now() - first} ms after`);
  await fs.writeFile(DECKS_FILE, one);
  await wait(300);
  await press(0);
  check('…and its keys work', await until(async () => (await lines(TYPED)).length === typed + 2), await done());
  await stopReal();
  await logind.stop();
}

console.log('the daemon, started in a lock with a logind that answers too late');
{
  logind = await startFakeLogind(busAddress, { answersAfter: 2600 });
  logind.lock(true);
  await fs.rm(DECK_LOG, { force: true });
  stopReal = startReal();
  check('lit without its answer', await reaches(50, 10_000));
  check('…which still counts when it comes: dark', await reaches(0));
  const before = await done();
  await press(0);
  await press(1);
  check('…and its keys do nothing', (await done()) === before, `${before}, then ${await done()}`);
  await stopReal();
  await logind.stop();
}

console.log('the daemon, with no system bus at all');
{
  await fs.rm(DECK_LOG, { force: true });
  const [typed] = (await done()).match(/\d+/g).map(Number);
  stopReal = startReal({ DBUS_SYSTEM_BUS_ADDRESS: 'unix:path=/nonexistent/deckhand-no-system-bus' });
  await until(async () => (await lines(DECK_LOG)).includes('open XL1'), 10_000);
  const opened = Date.now();
  check('the deck comes without waiting for one', (await reaches(50)) && Date.now() - opened < 1000, `${Date.now() - opened} ms after it was opened`);
  await wait(300);
  await press(0);
  check('…and its keys work', await until(async () => (await lines(TYPED)).length === typed + 2), await done());
  await stopReal();
}

console.log('which of KDE\'s inhibitions keep its screens on');
{
  const { keepsScreensOn } = await import(path.join(REPO, 'dist/services/desktop-inhibit.js'));
  check('none: no', keepsScreensOn([]) === false);
  check('"idle" (org.freedesktop.ScreenSaver, as measured): yes', keepsScreensOn([['idle', 'firefox', 'video', 'block', 3]]) === true);
  check('"sleep" (org.freedesktop.PowerManagement, as measured): no', keepsScreensOn([['sleep', 'x', 'y', 'block', 3]]) === false);
  check('both named in one row: yes', keepsScreensOn([['sleep:idle', 'x', 'y', 'block', 3]]) === true);
  check('anything else: no', keepsScreensOn(null) === false && keepsScreensOn([['idleness', 'x', 'y', 'block', 3]]) === false);
}

console.log('the daemon, idle dimming');
{
  const IDLE_LOG = path.join(TMP, 'idle.log');
  const LOG2 = path.join(TMP, 'deck2.log');
  logind = await startFakeLogind(busAddress);
  const idleCalls = async () => (await fs.readFile(IDLE_LOG, 'utf8').catch(() => '')).split('\n').filter(Boolean);
  const write = (sleepSettings) => fs.writeFile(path.join(CONFIG_DIR, 'config.json'), JSON.stringify({ ...realConfig, defaults: sleepSettings ? { sleep: sleepSettings } : undefined }));
  await write({ dimAfter: 60, dimTo: 30, sleepAfter: 300 });
  const real = spawn(process.execPath, ['--import', path.join(REPO, 'scripts/test/fake-decks.mjs'), path.join(REPO, 'dist/index.js')], {
    env: { ...process.env, DECKHAND_CONFIG_DIR: CONFIG_DIR, DECKHAND_STATE_DIR: path.join(TMP, 'state'), DECKHAND_SOCKET: SOCKET, FAKE_DECKS_FILE: DECKS_FILE, FAKE_DECKS_LOG: LOG2, DECKHAND_PANEL_BIN: path.join(REPO, 'scripts/test/fake-idle-helper.mjs'), FAKE_IDLE_LOG: IDLE_LOG, DBUS_SESSION_BUS_ADDRESS: busAddress },
    stdio: 'ignore',
  });
  processes.add(real.pid);
  const level = async () => (await fs.readFile(LOG2, 'utf8').catch(() => '')).split('\n').filter((l) => l.startsWith('brightness')).at(-1);
  check('set: the helper is started with its timeouts, in ms', await until(async () => (await idleCalls()).some((l) => l.endsWith('--idle 60000 300000')), 10_000));
  await until(() => level().then((l) => l === 'brightness XL1 50'), 5000);
  const pid = () => idleCalls().then((calls) => Number(calls.filter((l) => l.includes('--idle ')).at(-1).split(' ')[0]));
  process.kill(await pid(), 'SIGUSR1');
  check('it says idle: the deck dims to "Dim to"', await until(() => level().then((l) => l === 'brightness XL1 30'), 3000));
  process.kill(await pid(), 'SIGUSR2');
  check('it says idle for longer: dark', await until(() => level().then((l) => l === 'brightness XL1 0'), 3000));
  process.kill(await pid(), 'SIGHUP');
  check('it says resumed: awake', await until(() => level().then((l) => l === 'brightness XL1 50'), 3000));

  // KDE keeping its screens on: a browser's video, as KDE lists it. The compositor's notification doesn't count that.
  const started = async () => (await idleCalls()).filter((l) => l.includes('--idle ')).length;
  const isRunning = (id) => { try { process.kill(id, 0); return true; } catch { return false; } };
  const IDLE_ROW = ['idle', 'firefox', 'Playing video', 'block', 3];
  const SLEEP_ROW = ['sleep', 'something', 'Copying files', 'block', 3];
  let kde = await startFakePowerdevil(busAddress);
  await wait(300);
  const first = await pid();
  process.kill(first, 'SIGUSR2');
  await until(() => level().then((l) => l === 'brightness XL1 0'), 3000);
  kde.set([SLEEP_ROW]);
  await wait(500);
  check('a "sleep" inhibition only blocks suspending: the helper goes on, the deck stays dark', isRunning(first) && (await level()) === 'brightness XL1 0');
  kde.set([SLEEP_ROW, IDLE_ROW]);
  check('KDE keeping its screens on: the deck wakes', await until(() => level().then((l) => l === 'brightness XL1 50'), 3000));
  check('…and the helper is stopped, so nothing says idle', await until(() => !isRunning(first), 3000));
  const countInhibited = await started();
  await wait(500);
  check('…and is not started while it lasts', (await started()) === countInhibited);
  kde.set([]);
  check('KDE lets go: the helper starts afresh, with its timeouts, so the count begins now', await until(async () => (await started()) === countInhibited + 1, 3000));
  check('…and the deck stays lit until it says idle again', (await level()) === 'brightness XL1 50');
  kde.set([IDLE_ROW]);
  await until(async () => !isRunning(await pid()), 3000);
  const whileGone = await started();
  await kde.stop();
  check('powerdevil going away counts as letting go', await until(async () => (await started()) === whileGone + 1, 3000));
  kde = await startFakePowerdevil(busAddress);
  await wait(300);
  kde.set([IDLE_ROW]);
  const afterBack = await pid();
  check('powerdevil coming back is noticed, and followed', await until(() => !isRunning(afterBack), 3000));
  kde.set([]);
  await until(async () => isRunning(await pid()), 3000);
  await kde.stop();

  const startedBefore = (await idleCalls()).length;
  const running = await pid();
  await write({ dimAfter: 60, dimTo: 40, sleepAfter: 300 });
  await wait(800);
  check('"Dim to" changed: the helper is left running', (await idleCalls()).length === startedBefore);
  await write(null);
  const gone = await until(() => { try { process.kill(running, 0); return false; } catch { return true; } }, 3000);
  check('dimming off: the helper is gone, nothing runs for it', gone);
  const socketClient = await connect(SOCKET);
  const asked = await socketClient.request('idle.available');
  check('idle.available asks the desktop', asked.ok && asked.result.available === true);
  socketClient.close();
  real.kill('SIGTERM');
  await new Promise((resolve) => real.on('exit', resolve));
  processes.delete(real.pid);
  await logind.stop();
}

process.kill(busPid);
await daemon.close?.();
await fs.rm(TMP, { recursive: true, force: true });
console.log(failureCount() === 0 ? '\nsleep: all checks passed' : `\nsleep: ${failureCount()} check(s) failed`);
process.exit(failureCount() === 0 ? 0 : 1);
