/**
 * Keeps a test daemon off the desktop's own D-Bus buses. Imported by each way
 * a test starts a daemon — scripts/test/fake-decks.mjs and no-decks.mjs, given
 * to a child running `dist/index.js` with `--import`, and control-harness.mjs,
 * which runs one in its own process — before any of the daemon's code runs.
 *
 * What those buses say changes what a test sees. On the system bus, the
 * daemon follows logind's lock state (src/services/session-lock.ts): while the
 * session is locked, or is not the active one, a Stream Deck is dark and its
 * keys do nothing, and a virtual deck takes no touches. On the
 * session bus it finds the desktop's media players and its power
 * management's inhibitions, and sends notifications. A test daemon on either
 * would pass or fail by the state of the desktop it happens to run on.
 *
 * A suite that wants one of them gives its daemon a private bus — with a fake
 * logind (scripts/test/fake-logind.mjs), or under dbus-run-session — and that
 * address is kept. An address left unset, or naming the desktop's own bus, is
 * pointed at a socket that does not exist. With no system bus the lock state
 * has never been said, which leaves a Stream Deck awake with its keys working,
 * as most suites need, and refuses a virtual deck's
 * touches, as with no logind at all; with no session bus there are no players,
 * inhibitions or notifications.
 */
import { realpathSync } from 'node:fs';

export const NO_SYSTEM_BUS = 'unix:path=/nonexistent/deckhand-test-no-system-bus';
export const NO_SESSION_BUS = 'unix:path=/nonexistent/deckhand-test-no-session-bus';

const SYSTEM_SOCKETS = ['/run/dbus/system_bus_socket', '/var/run/dbus/system_bus_socket'];
/** The user's session bus, where systemd's user manager puts it. */
function sessionSockets() {
  const runtime = process.env.XDG_RUNTIME_DIR || (process.getuid ? `/run/user/${process.getuid()}` : '');
  return runtime ? [`${runtime}/bus`] : [];
}

function real(file) {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

/** Whether a D-Bus address (a `;`-separated list) is unset or reaches one of these sockets. */
export function reaches(address, sockets) {
  if (!address) return true;
  const own = new Set(sockets.flatMap((socket) => [socket, real(socket)]));
  return address.split(';').some((entry) => {
    const file = /(?:^|[:,])path=([^,]+)/.exec(entry)?.[1];
    return file !== undefined && (own.has(file) || own.has(real(file)));
  });
}

if (reaches(process.env.DBUS_SYSTEM_BUS_ADDRESS, SYSTEM_SOCKETS)) process.env.DBUS_SYSTEM_BUS_ADDRESS = NO_SYSTEM_BUS;
if (reaches(process.env.DBUS_SESSION_BUS_ADDRESS, sessionSockets())) process.env.DBUS_SESSION_BUS_ADDRESS = NO_SESSION_BUS;
