#!/bin/bash
# A paired touchscreen's GNOME mapping (src/services/gnome-touch-map.ts) with the
# real dconf and GSettings, as mutter reads them, on a scratch database: written,
# put back unset, put back as a value. The fake mutter stands in for GNOME's
# (scripts/test/fake-mutter.mjs). The desktop's own database is never reached: a
# private bus that can start only dconf's service, and a scratch config and runtime
# directory; the desktop's database file is compared before and after. The
# stand-in's version of the same, and much more, is scripts/smoke-gnome-touch-map.mjs.
# Usage: bash scripts/test/gnome-touch-map-dconf.test.sh   (after npm run build:ts)
set -uo pipefail
R="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SERVICE=/usr/libexec/dconf-service
schemas="$(gsettings list-relocatable-schemas 2>/dev/null || true)"
if ! command -v dconf >/dev/null || ! command -v gsettings >/dev/null || [ ! -x "$SERVICE" ] \
  || ! grep -qx org.gnome.desktop.peripherals.touchscreen <<<"$schemas"; then
  echo "gnome-touch-map-dconf: skipped — needs dconf, $SERVICE, gsettings and GNOME's touchscreen schema"
  exit 0
fi
[ -f "$R/dist/services/gnome-touch-map.js" ] || { echo "FAIL dist/ is not built: npm run build:ts first"; exit 1; }
T="$(mktemp -d)"
REAL_DB="${XDG_CONFIG_HOME:-$HOME/.config}/dconf/user"
# Its content and its time: a write that ends where it began leaves the same bytes.
real_db_state() { { sha256sum "$REAL_DB" 2>/dev/null | cut -d' ' -f1; stat -c %y "$REAL_DB" 2>/dev/null; } | tr '\n' ' '; }
before_state="$(real_db_state)"
mkdir -p "$T/services" "$T/config" "$T/runtime" "$T/state" && chmod 700 "$T/runtime"
# Set before the bus starts: a service it starts takes the bus's environment, not
# the caller's. Exported after it once (2026-12-22), dconf's service wrote to the
# desktop's own database while the test read the scratch one.
export XDG_CONFIG_HOME="$T/config" XDG_RUNTIME_DIR="$T/runtime" DECKHAND_STATE_DIR="$T/state" GSETTINGS_BACKEND=dconf
unset DECKHAND_DCONF DCONF_PROFILE
# dconf's own service, and nothing else, can be started on this bus.
printf '[D-BUS Service]\nName=ca.desrt.dconf\nExec=%s\n' "$SERVICE" > "$T/services/ca.desrt.dconf.service"
cat > "$T/bus.conf" <<CONF
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:dir=$T</listen><auth>EXTERNAL</auth><servicedir>$T/services</servicedir>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>
CONF
mapfile -t bus < <(dbus-daemon --config-file "$T/bus.conf" --fork --print-address=1 --print-pid=1)
# Only what this test's own bus started (dconf's service is its child, and exits with its bus), and the bus.
cleanup() { pkill -P "${bus[1]}" 2>/dev/null; kill "${bus[1]}" 2>/dev/null; rm -rf "$T"; }
trap cleanup EXIT
export DBUS_SESSION_BUS_ADDRESS="${bus[0]}"
# Read-only first: the bus, whose environment the service it starts inherits, has the scratch config directory.
if ! tr '\0' '\n' < "/proc/${bus[1]}/environ" | grep -qxF "XDG_CONFIG_HOME=$T/config"; then
  echo "FAIL  the test's bus does not have the scratch config directory: stopped before writing anything"
  exit 1
fi
# Then: a write lands in the scratch database, and not the desktop's.
dconf write /org/deckhand/test/canary "'here'" 2>/dev/null
if [ ! -s "$T/config/dconf/user" ] || [ "$(real_db_state)" != "$before_state" ]; then
  echo "FAIL  a write on the test's bus did not land in the scratch database: stopped before writing anything else"
  exit 1
fi
echo "PASS  writes land in the scratch database, not the desktop's"
node --input-type=module - "$R" <<'JS'
import { execFile } from 'node:child_process';
const R = process.argv[2];
const map = await import(`${R}/dist/services/gnome-touch-map.js`);
const { startFakeMutter } = await import(`${R}/scripts/test/fake-mutter.mjs`);
const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { encoding: 'utf8' }, (err, stdout, stderr) => resolve(err ? `ERROR ${stderr.trim()}` : stdout.trim())));
const KEY = '/org/gnome/desktop/peripherals/touchscreens/222a:0001/output';
const SCHEMA = 'org.gnome.desktop.peripherals.touchscreen:/org/gnome/desktop/peripherals/touchscreens/222a:0001/';
const PANEL = "['GRA', 'HD Display', '0x00000000']";
let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` — ${detail}`}`);
  if (!ok) failures++;
};
const mutter = await startFakeMutter(process.env.DBUS_SESSION_BUS_ADDRESS, [['DP-2', 'ACR', 'KA272U', 'S1'], ['HDMI-1', 'GRA', 'HD Display', '0x00000000']]);
const TOUCH = { vendor: '222a', product: '0001' };
try {
  check('the scratch database starts with the key unset', (await run('dconf', ['read', KEY])) === '');
  await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
  const got = await run('gsettings', ['get', SCHEMA, 'output']);
  check('pairing writes the mapping: GSettings reads it as mutter does', got === PANEL, got);
  await map.releasePairing('GRA-544b');
  check("removing the pairing leaves the key unset, not ['', '', '']", (await run('dconf', ['read', KEY])) === '', await run('dconf', ['read', KEY]));
  check('…so GSettings is back to its default, which mutter treats as automatic', (await run('gsettings', ['get', SCHEMA, 'output'])) === "['', '', '']");
  await run('gsettings', ['set', SCHEMA, 'output', "['ACR', 'KA272U', 'S1']"]);
  await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
  check('a mapping there before: the pairing writes over it', (await run('dconf', ['read', KEY])) === PANEL);
  await map.releasePairing('GRA-544b');
  const back = await run('gsettings', ['get', SCHEMA, 'output']);
  check('…and removing the pairing puts it back', back === "['ACR', 'KA272U', 'S1']", back);
  await run('dconf', ['reset', KEY]);
  await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
  const said = await map.restoreAll();
  check('uninstalling puts it back unset', (await run('dconf', ['read', KEY])) === '' && said.length === 1, said.join(' | '));
} finally {
  await mutter.stop();
}
console.log(failures ? `gnome-touch-map-dconf: ${failures} FAILED` : 'gnome-touch-map-dconf: all passed');
process.exit(failures ? 1 : 0);
JS
status=$?
if [ "$(real_db_state)" = "$before_state" ]; then echo "PASS  the desktop's own dconf database is untouched: the same bytes and the same time"; else echo "FAIL  the desktop's own dconf database was written"; status=1; fi
exit $status
