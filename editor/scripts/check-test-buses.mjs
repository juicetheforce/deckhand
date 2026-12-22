// The editor's half of keeping the checks off the desktop's own D-Bus buses
// (scripts/smoke-test-buses.mjs is the daemon's). On the desktop's session
// bus the editor asks for the desktop's own shortcuts and GTK starts
// services; the daemon a check runs follows the desktop's lock state on its
// system bus, and a locked session puts a Stream Deck to sleep. So:
//
// 1. A check that runs the editor (lib/run-electron-check.mjs) runs again on
//    a private session bus before any of its own code.
// 2. Every check that starts the daemon, or loads the code that reads the
//    lock state, does so through the test plumbing (control-harness.mjs) or
//    names a bus of its own.
//
//   node scripts/check-test-buses.mjs

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const scripts = import.meta.dirname;
const TMP = mkdtempSync(path.join(os.tmpdir(), 'deckhand-check-test-buses-'));
process.on('exit', () => rmSync(TMP, { recursive: true, force: true }));

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `\n      ${detail}` : ''}`);
}

const RUNTIME = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`;
const DESKTOP_SESSION = `unix:path=${RUNTIME}/bus`;

{
  const probe = path.join(TMP, 'probe.mjs');
  const runner = pathToFileURL(path.join(scripts, 'lib', 'run-electron-check.mjs')).href;
  writeFileSync(probe, `await import(${JSON.stringify(runner)});\nprocess.stdout.write('session ' + process.env.DBUS_SESSION_BUS_ADDRESS);\n`);
  const run = spawnSync(process.execPath, [probe], {
    env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: DESKTOP_SESSION, DECKHAND_CHECK_PRIVATE_BUS: '' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  const address = /session (\S+)/.exec(run.stdout)?.[1] ?? '';
  check('a check that runs the editor ran', run.status === 0, `exit ${run.status}: ${run.stderr.trim().split('\n').slice(-3).join(' / ')}`);
  check('it runs on a session bus of its own, not the desktop’s', address !== '' && !address.includes(`path=${RUNTIME}/bus`), address || '(no address)');
}

const THROUGH = /control-harness\.mjs|scripts\/test\/(fake-decks|no-decks)\.mjs|DBUS_SYSTEM_BUS_ADDRESS/;
const STARTS = /'dist\/index\.js'|drivers\/virtual\.js|services\/session-lock\.js/;
let seen = 0;
for (const name of readdirSync(scripts)) {
  if (!name.endsWith('.mjs')) continue;
  const text = readFileSync(path.join(scripts, name), 'utf8');
  if (!STARTS.test(text)) continue;
  seen++;
  check(`${name}: through the test plumbing, or a bus of its own`, THROUGH.test(text));
}
check('the checks that start a daemon were found', seen >= 5, `${seen} found`);

console.log(failures === 0 ? 'all checks passed' : `${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
