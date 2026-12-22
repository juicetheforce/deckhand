/**
 * Offline test that no suite runs on the desktop's own D-Bus buses
 * (scripts/test/no-live-buses.mjs). The daemon follows logind's lock state on
 * the system bus, and a locked or inactive session puts a Stream Deck to
 * sleep — its first press only wakes it — and refuses a virtual deck's
 * touches; on the session bus it finds the desktop's players and inhibitions,
 * and the editor its shortcuts. A suite on either passes or fails by the
 * state of the desktop it runs on. A test cannot lock the desktop, so this
 * checks what keeps every suite off it:
 *
 * 1. Each way a test starts a daemon — `--import` of scripts/test/fake-decks.mjs
 *    or no-decks.mjs for a child running `dist/index.js`, and
 *    scripts/test/control-harness.mjs in-process — leaves it with neither of
 *    the desktop's buses, and keeps a suite's own private bus.
 * 2. Every script that starts `dist/index.js`, or loads the code that reads
 *    the lock state, does so through one of those or names a bus of its own.
 * 3. A check that runs the editor (editor/scripts/lib/run-electron-check.mjs)
 *    runs again on a private session bus before any of its own code.
 *
 *   npm run build:ts && node scripts/smoke-test-buses.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { NO_SYSTEM_BUS, NO_SESSION_BUS } = await import(pathToFileURL(path.join(REPO, 'scripts/test/no-live-buses.mjs')).href);
const TMP = mkdtempSync(path.join(os.tmpdir(), 'deckhand-smoke-test-buses-'));
process.on('exit', () => rmSync(TMP, { recursive: true, force: true }));

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `\n         ${detail}` : ''}`);
}

const RUNTIME = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`;
const DESKTOP_SESSION = `unix:path=${RUNTIME}/bus`;
const OWN_SYSTEM = `unix:path=${path.join(TMP, 'fake-logind-bus')}`;
const OWN_SESSION = `unix:path=${path.join(TMP, 'private-session-bus')},guid=0123456789abcdef0123456789abcdef`;

/** Both bus addresses a process started this way ends up with, as "system | session". */
function addressesAfter(how, system, session) {
  const env = { ...process.env, XDG_RUNTIME_DIR: RUNTIME };
  for (const [name, value] of [['DBUS_SYSTEM_BUS_ADDRESS', system], ['DBUS_SESSION_BUS_ADDRESS', session]]) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  const print = "process.stdout.write(process.env.DBUS_SYSTEM_BUS_ADDRESS + ' | ' + process.env.DBUS_SESSION_BUS_ADDRESS)";
  const args =
    how === 'control-harness.mjs'
      ? ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(path.join(REPO, 'scripts/test/control-harness.mjs')).href)}); ${print}; process.exit(0)`]
      : ['--import', path.join(REPO, 'scripts/test', how), '-e', print];
  const run = spawnSync(process.execPath, args, { env, encoding: 'utf8', timeout: 30_000 });
  return run.status === 0 ? run.stdout : `(exit ${run.status}: ${run.stderr.trim().split('\n').pop()})`;
}

const NEITHER = `${NO_SYSTEM_BUS} | ${NO_SESSION_BUS}`;
for (const how of ['fake-decks.mjs', 'no-decks.mjs', 'control-harness.mjs']) {
  console.log(how);
  let got = addressesAfter(how, undefined, undefined);
  check('no address given: neither of the desktop’s buses', got === NEITHER, got);
  got = addressesAfter(how, 'unix:path=/run/dbus/system_bus_socket', DESKTOP_SESSION);
  check('the desktop’s buses named: both replaced', got === NEITHER, got);
  got = addressesAfter(how, 'unix:path=/var/run/dbus/system_bus_socket', `${DESKTOP_SESSION},guid=0123456789abcdef0123456789abcdef`);
  check('named by another path, or with a guid: both replaced', got === NEITHER, got);
  got = addressesAfter(how, OWN_SYSTEM, OWN_SESSION);
  check('a suite’s own buses: kept', got === `${OWN_SYSTEM} | ${OWN_SESSION}`, got);
}

console.log('every script that starts a daemon');
const THROUGH = /scripts\/test\/(fake-decks|no-decks)\.mjs|control-harness\.mjs|DBUS_SYSTEM_BUS_ADDRESS/;
const STARTS = /'dist\/index\.js'|drivers\/virtual\.js|services\/session-lock\.js/;
let seen = 0;
for (const dir of ['scripts', 'editor/scripts']) {
  for (const name of readdirSync(path.join(REPO, dir))) {
    if (!name.endsWith('.mjs')) continue;
    const text = readFileSync(path.join(REPO, dir, name), 'utf8');
    if (!STARTS.test(text)) continue;
    seen++;
    check(`${dir}/${name}: through the test plumbing, or a bus of its own`, THROUGH.test(text));
  }
}
check('the scripts that start one were found', seen >= 20, `${seen} found`);

console.log('a check that runs the editor');
{
  const probe = path.join(TMP, 'probe.mjs');
  const runner = pathToFileURL(path.join(REPO, 'editor/scripts/lib/run-electron-check.mjs')).href;
  writeFileSync(probe, `await import(${JSON.stringify(runner)});\nprocess.stdout.write('session ' + process.env.DBUS_SESSION_BUS_ADDRESS);\n`);
  const run = spawnSync(process.execPath, [probe], {
    env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: DESKTOP_SESSION, DECKHAND_CHECK_PRIVATE_BUS: '' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  const address = /session (\S+)/.exec(run.stdout)?.[1] ?? '';
  check('it ran', run.status === 0, `exit ${run.status}: ${run.stderr.trim().split('\n').pop()}`);
  check('it runs on a bus of its own, not the desktop’s', address !== '' && address !== DESKTOP_SESSION && !reachesDesktop(address), address || '(no address)');
}
function reachesDesktop(address) {
  return address.includes(`path=${RUNTIME}/bus`);
}

console.log(failures === 0 ? 'test-buses: all checks passed' : `test-buses: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
