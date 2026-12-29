#!/usr/bin/env node
/**
 * A stand-in for `dconf` (DECKHAND_DCONF), for src/services/gnome-touch-map.ts:
 * `read KEY`, `write KEY VALUE` and `reset KEY`, against a JSON file
 * (FAKE_DCONF_DB) instead of the desktop's database. Every call is logged, one
 * line each, to FAKE_DCONF_LOG, so a test can tell that nothing was asked at
 * all. As the real one: `read` prints nothing for an unset key, a value as
 * GVariant text otherwise; `write` takes GVariant text. FAKE_DCONF_FAIL names a
 * command that fails, as a dconf with no session bus does.
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const [command, key, value] = process.argv.slice(2);
const DB = process.env.FAKE_DCONF_DB;
if (!DB) {
  console.error('fake-dconf: FAKE_DCONF_DB is not set');
  process.exit(2);
}
if (process.env.FAKE_DCONF_LOG) appendFileSync(process.env.FAKE_DCONF_LOG, `${[command, key, value].filter((x) => x !== undefined).join(' ')}\n`);
if (process.env.FAKE_DCONF_FAIL === command) {
  console.error('error: Cannot autolaunch D-Bus without X11 $DISPLAY');
  process.exit(1);
}
let db = {};
try {
  db = JSON.parse(readFileSync(DB, 'utf8'));
} catch {
  db = {};
}
if (command === 'read') {
  if (key in db) console.log(db[key]);
} else if (command === 'write' && key && value !== undefined) {
  // As dconf prints an array of strings back: the same text for these values.
  db[key] = value;
  writeFileSync(DB, JSON.stringify(db));
} else if (command === 'reset' && key) {
  delete db[key];
  writeFileSync(DB, JSON.stringify(db));
} else {
  console.error(`fake-dconf: cannot ${command}`);
  process.exit(2);
}
