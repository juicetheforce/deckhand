/**
 * Offline test for virtual decks, stage 1 S3: what recognises a screen and its
 * touchscreen, touches pressing keys, the lock, and the pairing tap.
 *
 * - **screen keys** (src/screens.ts): maker-product plus the EDID's text
 *   serial, cleaned, never the numeric serial — **two identical monitors**
 *   with the same placeholder numeric serial and two text serials get two
 *   keys; two with no text serial share one, and the connector a deck was set
 *   up on tells them apart; neither on it is ambiguous, and shows nothing;
 * - **touchscreens** (src/touchscreens.ts) from a scratch /sys/class/input
 *   and udev database: which nodes are touchscreens, each one's identity (its
 *   USB serial, else IDs and ID_PATH), its siblings, and finding it again;
 * - **touch** through the driver and a session (fake helper): the paired
 *   touchscreen and its sibling sent to the helper; a touch presses the key
 *   it lands on, belongs to it until it lifts, two fingers on one key are one
 *   press, a touch off every key or a lift never seen down does nothing;
 * - **the lock**, with a fake logind on a private bus standing in for the
 *   system bus: locked → a touch does nothing; unlocked → it works; locked
 *   mid-hold → let go (its release runs, once); not the active session →
 *   nothing; logind gone → nothing (fails closed); back → works;
 * - **a dark screen**, from the scratch /sys/class/drm: blanked, or turned off in
 *   the display settings with the panel's window gone → a touch does nothing, for
 *   as long as it lasts; on → it works at once; **a power state that is not there
 *   or not known → works, as before there was one to read**; the lock first;
 * - the touchscreen unplugged and back; one that cannot be opened; none paired;
 * - **pairing**: "Tap this screen" on the whole screen, every touchscreen read
 *   without a grab, the one tapped named as the config keeps it; a deck on that
 *   screen closed meanwhile; cancelled; every touchscreen refused; and for the
 *   decks placed there, on GNOME.
 *
 *   npm run build:ts && node scripts/smoke-virtual-touch.mjs
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-vtouch-'));
const { edid, fakeSysfs, ILITEK, ILITEK_NODES } = await import('./test/fake-sysfs.mjs');
const sysfs = fakeSysfs(TMP);
const { drm: DRM, input: INPUT, udev: UDEV } = sysfs;
const { plug, usbDevice, inputNode, unplugNode } = sysfs;
const DEVI = sysfs.dev;
const LOG = path.join(TMP, 'panel.log');
const SOCKS = path.join(TMP, 'socks');
await fs.mkdir(SOCKS);

// A bus nothing can be started on, standing in for the system bus and for the session's.
await fs.writeFile(
  path.join(TMP, 'bus.conf'),
  `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:dir=${TMP}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n`,
);
const [busAddress, busPid] = execFileSync('dbus-daemon', ['--config-file', path.join(TMP, 'bus.conf'), '--fork', '--print-address=1', '--print-pid=1']).toString().trim().split('\n');

Object.assign(process.env, {
  DECKHAND_DRM_DIR: DRM,
  DECKHAND_INPUT_DIR: INPUT,
  DECKHAND_UDEV_DATA_DIR: UDEV,
  DECKHAND_DEV_INPUT_DIR: DEVI,
  DECKHAND_PANEL_BIN: path.join(REPO, 'scripts/test/fake-panel.mjs'),
  FAKE_PANEL_LOG: LOG,
  FAKE_PANEL_INPUT_DIR: SOCKS,
  DBUS_SYSTEM_BUS_ADDRESS: busAddress,
  DBUS_SESSION_BUS_ADDRESS: busAddress,
  DECKHAND_DCONF: path.join(REPO, 'scripts/test/fake-dconf.mjs'),
  FAKE_DCONF_DB: path.join(TMP, 'dconf.json'),
  FAKE_DCONF_LOG: path.join(TMP, 'dconf.log'),
  FAKE_UDEVADM_SAYS: path.join(TMP, 'udev-says'),
});

const { parseEdid, screenKey, listScreens, findScreen, isScreenOff } = await import(path.join(REPO, 'dist/screens.js'));
const { listInputNodes, touchIdentity, findTouch, pairedElsewhere } = await import(path.join(REPO, 'dist/touchscreens.js'));
const { controlAt } = await import(path.join(REPO, 'dist/hit-test.js'));
const { renderMessage } = await import(path.join(REPO, 'dist/render.js'));
const { createVirtualDriver } = await import(path.join(REPO, 'dist/drivers/virtual.js'));
const { validateConfig } = await import(path.join(REPO, 'dist/config.js'));
const { DeckSession } = await import(path.join(REPO, 'dist/deck.js'));
const { KeyFailures } = await import(path.join(REPO, 'dist/key-failures.js'));
const { sleep: decksAsleep } = await import(path.join(REPO, 'dist/sleep.js'));
const lock = await import(path.join(REPO, 'dist/services/session-lock.js'));
const { startFakeLogind } = await import('./test/fake-logind.mjs');
const { startFakeMutter } = await import('./test/fake-mutter.mjs');

let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// What the daemon's code logs, to check what it says and at what level.
const said = [];
const errors = [];
const realLog = console.log.bind(console);
const realError = console.error.bind(console);
console.log = (...a) => (said.push(a.join(' ')), realLog(...a));
console.error = (...a) => (errors.push(a.join(' ')), realError(...a));
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(20);
  }
  return false;
}
const settle = async (name, fn) => {
  try {
    await fn();
  } catch (err) {
    check(`${name} (threw)`, false, err.stack ?? String(err));
  }
};
/** The log's whole lines: the last may still be being written. */
const frames = async () => {
  const text = await fs.readFile(LOG, 'utf8').catch(() => '');
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map((l) => JSON.parse(l));
};

console.log('screen keys');
const panel = parseEdid(edid({ maker: 'GRA', product: '6e4e', numeric: 0x00000001, name: 'HD Display', widthMm: 243, heightMm: 91 }));
check('the 10.3" panel: GRA 6e4e, its name and size, no text serial', panel?.maker === 'GRA' && panel.product === '6e4e' && panel.name === 'HD Display' && panel.widthMm === 243 && panel.heightMm === 91 && panel.serial === undefined, JSON.stringify(panel));
check('…keyed GRA-6e4e: the numeric serial is never in the key', screenKey(panel, 'DP-4') === 'GRA-6e4e');
const xeneon = parseEdid(edid({ maker: 'CRX', product: 'ed00', serial: Buffer.from('062626215656\0', 'latin1'), name: 'XENEON EDGE', widthMm: 364, heightMm: 113 }));
check('the Xeneon Edge: its text serial cleaned of the NUL it carries', xeneon?.serial === '062626215656' && screenKey(xeneon, 'DP-2') === 'CRX-ed00-062626215656', JSON.stringify(xeneon));
const hpA = parseEdid(edid({ maker: 'HPN', product: '3469', serial: 'CNK8231CGN', name: 'HP E243', widthMm: 527, heightMm: 296 }));
const hpB = parseEdid(edid({ maker: 'HPN', product: '3469', serial: 'CNK8222BRP', name: 'HP E243', widthMm: 527, heightMm: 296 }));
check('two identical monitors, the same placeholder numeric serial, two text serials: two keys', screenKey(hpA, 'HDMI-A-1') === 'HPN-3469-CNK8231CGN' && screenKey(hpB, 'HDMI-A-2') === 'HPN-3469-CNK8222BRP');
check('no EDID: keyed by its connector', screenKey(null, 'DP-9') === 'output-DP-9');
check('not an EDID: none', parseEdid(Buffer.alloc(128)) === null && parseEdid(Buffer.alloc(10)) === null);
check('a text serial with characters a key cannot hold keeps only letters, digits, - and _', screenKey(parseEdid(edid({ maker: 'ABC', product: '0001', serial: 'A1 B2/C3' })), 'X') === 'ABC-0001-A1B2C3');

await plug('HDMI-A-1', 'connected', edid({ maker: 'HPN', product: '3469', serial: 'CNK8231CGN' }));
await plug('HDMI-A-2', 'connected', edid({ maker: 'HPN', product: '3469', serial: 'CNK8222BRP' }));
await plug('DP-5', 'connected', edid({ maker: 'GRA', product: '6e4e' }));
await plug('DP-6', 'connected', edid({ maker: 'GRA', product: '6e4e' }));
await plug('DP-7', 'disconnected', edid({ maker: 'SAM', product: '0f9c' }));
await plug('DP-8', 'connected');
const screens = listScreens();
check('connected screens only, each with its key', screens.map((s) => `${s.connector}=${s.key}`).join() === 'DP-5=GRA-6e4e,DP-6=GRA-6e4e,DP-8=output-DP-8,HDMI-A-1=HPN-3469-CNK8231CGN,HDMI-A-2=HPN-3469-CNK8222BRP', screens.map((s) => `${s.connector}=${s.key}`).join());
check('a screen with a key of its own is found on any connector (moved to another port, still that screen)', findScreen(screens, 'HPN-3469-CNK8222BRP', 'DP-1')?.connector === 'HDMI-A-2');
check('two identical panels with no text serial: the one on the connector it was set up on', findScreen(screens, 'GRA-6e4e', 'DP-6')?.connector === 'DP-6' && findScreen(screens, 'GRA-6e4e', 'DP-5')?.connector === 'DP-5');
check('…neither on that connector: ambiguous, never a guess', findScreen(screens, 'GRA-6e4e', 'DP-4') === 'ambiguous');
check('not connected: none', findScreen(screens, 'SAM-0f9c', 'DP-7') === null);
for (const c of ['HDMI-A-1', 'HDMI-A-2', 'DP-5', 'DP-6', 'DP-7', 'DP-8']) await sysfs.unplugConnector(c);

// The Xeneon Edge's controller: a USB serial, its nodes past 255, a mouse twin.
await usbDevice('pci0/usb1/1-11.4', '27c0', '9LQ0172005164');
await inputNode({ event: 'event256', minor: 312, physical: 'pci0/usb1/1-11.4', parent: '1-11.4:1.0/0003:27C0:0859.0001', input: 'input300', name: 'wch.cn TouchScreen', vendor: '27c0', product: '0859', uniq: '9LQ0172005164', direct: true, udev: { ID_INPUT: 1, ID_INPUT_TOUCHSCREEN: 1, ID_PATH: 'pci-0000:68:00.0-usb-0:11.4:1.0' } });
await inputNode({ event: 'event257', minor: 313, physical: 'pci0/usb1/1-11.4', parent: '1-11.4:1.1/0003:27C0:0859.0002', input: 'input301', name: 'wch.cn TouchScreen Mouse', vendor: '27c0', product: '0859', udev: { ID_INPUT: 1, ID_INPUT_MOUSE: 1, ID_PATH: 'pci-0000:68:00.0-usb-0:11.4:1.1' } });
// The ILITEK on the 10.3" panel: no serial at any level; its mouse twin on another interface.
await usbDevice('pci0/usb3/3-2.3', '222a');
for (const node of ILITEK_NODES) await inputNode(node);
// A second, identical ILITEK panel on another port: told apart only by the port.
await usbDevice('pci0/usb3/3-4', '222a');
await inputNode({ event: 'event20', minor: 84, physical: 'pci0/usb3/3-4', parent: '3-4:1.0/0003:222A:0001.0020', input: 'input80', name: 'ILITEK Multi-Touch-V3000', vendor: '222a', product: '0001', direct: true, udev: { ID_INPUT: 1, ID_INPUT_TOUCHSCREEN: 1, ID_PATH: 'pci-0000:00:14.0-usb-0:4:1.0' } });
await inputNode({ event: 'event21', minor: 85, physical: 'pci0/usb3/3-4', parent: '3-4:1.1/0003:222A:0001.0021', input: 'input81', name: 'ILITEK Multi-Touch-V3000 Mouse', vendor: '222a', product: '0001', udev: { ID_INPUT: 1, ID_INPUT_MOUSE: 1, ID_PATH: 'pci-0000:00:14.0-usb-0:4:1.1' } });
// The XPS's own, on I²C: no USB device; its sibling shares the HID device.
await inputNode({ event: 'event7', minor: 71, physical: 'pci0/i2c-0/i2c-ELAN2097:00', parent: '0018:04F3:2A15.0001', input: 'input13', name: 'ELAN2097:00 04F3:2A15', vendor: '04f3', product: '2a15', direct: true, udev: { ID_INPUT: 1, ID_INPUT_TOUCHSCREEN: 1, ID_PATH: 'pci-0000:00:15.0-platform-i2c_designware.0' } });
await inputNode({ event: 'event8', minor: 72, physical: 'pci0/i2c-0/i2c-ELAN2097:00', parent: '0018:04F3:2A15.0001', input: 'input14', name: 'ELAN2097:00 04F3:2A15 UNKNOWN', vendor: '04f3', product: '2a15', udev: { ID_INPUT: 1 } });
// A keyboard: never a touchscreen, never anyone's sibling.
await usbDevice('pci0/usb1/1-5', '046d', 'KB1');
await inputNode({ event: 'event3', minor: 67, physical: 'pci0/usb1/1-5', parent: '1-5:1.0/0003:046D:C31C.0003', input: 'input5', name: 'Logitech Keyboard', vendor: '046d', product: 'c31c', udev: { ID_INPUT: 1, ID_INPUT_KEYBOARD: 1 } });

console.log('touchscreens');
let nodes = listInputNodes();
const byNode = (n) => nodes.find((x) => x.node === n);
check('touchscreens are the nodes udev says are', nodes.filter((n) => n.touchscreen).map((n) => n.node).join() === 'event7,event15,event20,event256', nodes.filter((n) => n.touchscreen).map((n) => n.node).join());
check('the Xeneon\'s is remembered by its USB serial', JSON.stringify(touchIdentity(byNode('event256'))) === JSON.stringify({ vendor: '27c0', product: '0859', serial: '9LQ0172005164' }), JSON.stringify(touchIdentity(byNode('event256'))));
check('the ILITEK\'s, with no serial, by its IDs and the port it hangs from', JSON.stringify(touchIdentity(byNode('event15'))) === JSON.stringify({ vendor: '222a', product: '0001', path: 'pci-0000:00:14.0-usb-0:2.3:1.0' }));
const ilitek = findTouch(nodes, touchIdentity(byNode('event15')));
check('found again with its sibling, the mouse twin on another interface of the same USB device', ilitek?.touchscreen.node === 'event15' && ilitek.siblings.map((n) => n.node).join() === 'event16', JSON.stringify(ilitek?.siblings.map((n) => n.node)));
const second = findTouch(nodes, touchIdentity(byNode('event20')));
check('two identical panels with no serial: each found by its port, with its own twin only', second?.touchscreen.node === 'event20' && second.siblings.map((n) => n.node).join() === 'event21', JSON.stringify(second?.siblings.map((n) => n.node)));
check('the I²C one\'s sibling is its HID device\'s other node; the keyboard is nobody\'s', findTouch(nodes, touchIdentity(byNode('event7')))?.siblings.map((n) => n.node).join() === 'event8');
check('a serial finds it on any port', findTouch(nodes, { vendor: '27c0', product: '0859', serial: '9LQ0172005164', path: 'somewhere-else' })?.touchscreen.node === 'event256');
check('no serial and another port: not found — it needs a tap again', findTouch(nodes, { vendor: '222a', product: '0001', path: 'pci-0000:00:14.0-usb-0:9:1.0' }) === null);
check('another serial: not found', findTouch(nodes, { vendor: '27c0', product: '0859', serial: 'OTHER' }) === null);
// A pairing that names no connected touchscreen: one to pair again when one of its model is here and nobody else's.
const elsewhere = { vendor: '222a', product: '0001', path: 'pci-0000:00:14.0-usb-0:9:1.0' };
const devnode = (n) => byNode(n).devnode;
check('another port, its model here and unclaimed: paired elsewhere', pairedElsewhere(nodes, elsewhere, new Set()) === true);
check('…one of the two of its model claimed by another deck: still the other', pairedElsewhere(nodes, elsewhere, new Set([devnode('event15')])) === true);
check('…both claimed by other decks: not elsewhere — its own is gone', pairedElsewhere(nodes, elsewhere, new Set([devnode('event15'), devnode('event20')])) === false);
check('another serial, its model here: paired elsewhere (another unit)', pairedElsewhere(nodes, { vendor: '27c0', product: '0859', serial: 'OTHER' }, new Set()) === true);
check('a model not connected at all: not elsewhere — unplugged', pairedElsewhere(nodes, { vendor: '1111', product: '2222' }, new Set()) === false);
check('vendor and product in capitals, as a hand-written config may have them: the same model', pairedElsewhere(nodes, { vendor: '222A', product: '0001', path: 'x' }, new Set()) === true);
await fs.rename(UDEV, `${UDEV}.away`);
check('no udev database: the kernel\'s "direct" property says which are touchscreens', listInputNodes().filter((n) => n.touchscreen).map((n) => n.node).join() === 'event7,event15,event20,event256');
await fs.rename(`${UDEV}.away`, UDEV);

console.log('hit testing');
const squares = [{ id: 'a', x: 0, y: 0, w: 10, h: 10 }, { id: 'b', x: 20, y: 0, w: 10, h: 10 }, { id: 'top', x: 5, y: 5, w: 10, h: 10 }];
check('inside, on the left and top edges: hit; the right and bottom edges: not', controlAt(squares, 0, 0) === 'a' && controlAt(squares, 29.9, 9.9) === 'b' && controlAt(squares, 30, 0) === null && controlAt(squares, 25, 10) === null);
check('between controls: none; overlapping: the last is on top', controlAt(squares, 17, 2) === null && controlAt(squares, 7, 7) === 'top');

// ---- the driver, touch and the lock ----

/** A 2 × 3 grid of 240 px keys on a 1920 × 720 canvas. */
function grid(rows, columns, pitch) {
  const controls = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < columns; c++) controls.push({ id: `k${r * columns + c + 1}`, x: c * pitch + 12, y: r * pitch + 12, w: pitch - 24, h: pitch - 24 });
  return { size: { width: 1920, height: 720 }, controls, preset: 'test' };
}
const centre = (id) => {
  const c = grid(2, 3, 240).controls.find((k) => k.id === id);
  return { x: c.x + c.w / 2, y: c.y + c.h / 2 };
};
let config = validateConfig({
  decks: { 'GRA-6e4e': { name: 'Panel', virtual: { output: 'DP-4', touch: ILITEK } } },
  profiles: {
    p: {
      layouts: {
        'GRA-6e4e': {
          panel: grid(2, 3, 240),
          startPage: 'main',
          pages: {
            main: { buttons: { k1: { action: { type: 'page', to: 'two' } }, k5: { action: { type: 'noop' }, onRelease: { type: 'page', to: 'two' } } } },
            two: { buttons: { k1: { action: { type: 'page', to: 'main' } } } },
            // A page with its own panel: two 576 px keys across the top-left.
            wide: { panel: grid(1, 2, 600), buttons: {} },
            // A custom layout: a round control over a square one, and a hexagon.
            shaped: {
              panel: {
                size: { width: 1920, height: 720 },
                preset: 'free',
                controls: [
                  { id: 'sq', x: 100, y: 100, w: 300, h: 300 },
                  { id: 'ball', x: 300, y: 300, w: 300, h: 300, shape: 'round' },
                  { id: 'hex', x: 800, y: 100, w: 300, h: 346, shape: 'hexagon' },
                ],
              },
              buttons: {},
            },
          },
        },
      },
    },
  },
});
await plug('DP-4', 'connected', edid({ maker: 'GRA', product: '6e4e', name: 'HD Display', widthMm: 243, heightMm: 91 }));

const logind = { current: await startFakeLogind(busAddress) };
const asked = [];
const driver = createVirtualDriver(() => config);
let session = null;
/** The driver's touchVersion as it asked for each scan, before that scan. */
const versionAsAsked = [];
driver.watch(async (why) => {
  asked.push(why);
  versionAsAsked.push(driver.touchVersion());
  // As the daemon's scan does: a deck no longer listed is closed.
  if (session && !(await driver.list()).some((f) => f.id === 'GRA-6e4e')) {
    await session.close();
    session = null;
  }
});

/** Lines to the fake helper on a connector, said by it as the real one reports touches. */
async function helperSays(connector, ...events) {
  const sock = path.join(SOCKS, `${connector}.sock`);
  // A helper just started may not be listening yet, and the socket file
  // left by the one before refuses: try until one answers.
  const said = await until(
    () =>
      new Promise((resolve) => {
        const c = net.connect(sock, () => c.end(events.map((e) => JSON.stringify(e)).join('\n') + '\n', () => resolve(true)));
        c.on('error', () => resolve(false));
      }),
  );
  if (!said) throw new Error(`no fake helper listening on ${connector}`);
  await sleep(60);
}
const down = (contact, id, at = centre(id)) => ({ ev: 'touch', contact, edge: 'down', x: at.x, y: at.y });
const up = (contact) => ({ ev: 'touch', contact, edge: 'up' });

let device;
const inputs = [];
const startDeck = async () => {
  const found = (await driver.list()).find((f) => f.id === 'GRA-6e4e');
  device = await found.open();
  device.onInput((e) => inputs.push(`${e.control} ${e.edge}`));
  session = new DeckSession(device, {
    serial: 'GRA-6e4e',
    hardware: config.decks['GRA-6e4e'],
    layout: config.profiles.p.layouts['GRA-6e4e'],
    defaults: {},
    switchProfile: async () => {},
    failures: new KeyFailures(),
    profileOf: () => 'p',
  });
  await session.start();
};

console.log('touch');
await settle('touch', async () => {
  check('a screen keyed by its EDID is listed as that deck', (await driver.list()).map((f) => f.id).join() === 'GRA-6e4e');
  await startDeck();
  const t = (await frames()).find((f) => f.type === 'T');
  check('the helper is given the paired touchscreen to grab, and not the sibling it may not read', t?.mode === 1 && JSON.stringify(t.entries) === JSON.stringify([['t', `${DEVI}/event15`]]), JSON.stringify(t));
  check('…which is said once, not as an error, saying it can report positions', said.filter((l) => /not grabbing event16 .*can report positions/.test(l)).length === 1 && !errors.some((l) => /event16/.test(l)), JSON.stringify([said, errors]));
  check('touch ready once the helper has it open and logind says unlocked', await until(() => device.touchState() === 'ready'), device.touchState());
  await helperSays('DP-4', down(0, 'k1'));
  check('a touch on a key presses it, and runs its action', inputs.join() === 'k1 down' && session.currentPage() === 'two', `${inputs} / ${session.currentPage()}`);
  await helperSays('DP-4', up(0));
  check('…and lifting lets it go', inputs.join() === 'k1 down,k1 up');
  await session.goToPage('main');
  inputs.length = 0;
  await helperSays('DP-4', down(3, 'k2'), down(104, 'k2'), up(3));
  check('two fingers on one key are one press, still down while either is', inputs.join() === 'k2 down');
  await helperSays('DP-4', up(104));
  check('…let go when the last lifts', inputs.join() === 'k2 down,k2 up');
  inputs.length = 0;
  await helperSays('DP-4', down(5, 'k3', { x: 240, y: 5 }), up(5), up(77));
  check('a touch between keys, and a lift never seen down, do nothing', inputs.length === 0, inputs.join());
  await helperSays('DP-4', down(6, 'k4'), down(7, 'k6'), up(6), up(7));
  check('a touch belongs to the key it started on; two keys at once are two presses', inputs.join() === 'k4 down,k6 down,k4 up,k6 up', inputs.join());

  // Every page has its own layout: after a page change to another grid, a touch is hit-tested on the new keys.
  inputs.length = 0;
  await helperSays('DP-4', down(8, 'k2'));
  check('a finger on a key…', inputs.join() === 'k2 down', inputs.join());
  await session.goToPage('wide');
  await helperSays('DP-4', up(8));
  check('…held across a page change to another grid belongs to no key: its lift does nothing', inputs.join() === 'k2 down', inputs.join());
  await helperSays('DP-4', down(9, 'k2', { x: 900, y: 300 }), up(9));
  check('a touch where the old grid had no key lands on the new page\'s key there', inputs.join() === 'k2 down,k2 down,k2 up', inputs.join());
  inputs.length = 0;
  await helperSays('DP-4', down(10, 'k2', centre('k2')), up(10));
  check('…and where the old grid had k2, the new page\'s k1 is pressed', inputs.join() === 'k1 down,k1 up', inputs.join());

  // Custom layouts: a touch is tested on the real shape, the later control on top.
  await session.goToPage('shaped');
  inputs.length = 0;
  await helperSays('DP-4', down(11, 'sq', { x: 320, y: 320 }), up(11));
  check('a touch in the round control\'s corner, over the square, presses the square', inputs.join() === 'sq down,sq up', inputs.join());
  inputs.length = 0;
  await helperSays('DP-4', down(12, 'ball', { x: 380, y: 380 }), up(12));
  check('where both are, the later in the panel is on top', inputs.join() === 'ball down,ball up', inputs.join());
  inputs.length = 0;
  await helperSays('DP-4', down(13, 'hex', { x: 805, y: 105 }), up(13), down(14, 'hex', { x: 950, y: 273 }), up(14));
  check('a hexagon\'s box corner is nothing; its middle is the hexagon', inputs.join() === 'hex down,hex up', inputs.join());
  await session.goToPage('main');
});

console.log('the lock');
await settle('lock', async () => {
  inputs.length = 0;
  logind.current.lock(true);
  check('locked: the touch state says so', await until(() => device.touchState() === 'locked'), device.touchState());
  await helperSays('DP-4', down(0, 'k1'), up(0));
  check('locked: a touch does nothing', inputs.length === 0 && session.currentPage() === 'main', `${inputs} / ${session.currentPage()}`);
  logind.current.lock(false);
  check('unlocked: ready again', await until(() => device.touchState() === 'ready'));
  await helperSays('DP-4', down(0, 'k1'), up(0));
  check('unlocked: a touch works', session.currentPage() === 'two');
  await session.goToPage('main');

  inputs.length = 0;
  await helperSays('DP-4', down(1, 'k5'));
  check('a key held (its release waiting)', inputs.join() === 'k5 down' && session.currentPage() === 'main');
  logind.current.lock(true);
  check('locked mid-hold: the key is let go — its release runs', await until(() => session.currentPage() === 'two'), session.currentPage());
  await session.goToPage('main');
  await helperSays('DP-4', up(1));
  check('…once: the finger lifting afterwards does nothing more', session.currentPage() === 'main' && inputs.join() === 'k5 down', `${inputs} / ${session.currentPage()}`);
  logind.current.lock(false);
  await until(() => device.touchState() === 'ready');

  const refused = () => said.filter((l) => /a touch while the session is locked: ignored/.test(l)).length;
  const refusedBefore = refused();
  for (const lock of [1, 2]) {
    logind.current.lock(true);
    await until(() => device.touchState() === 'locked');
    await helperSays('DP-4', down(0, 'k1'), up(0), down(0, 'k1'), up(0));
    check(lock === 1 ? 'two touches in one lock: said once' : '…and once more in the next, though nothing was touched between them', refused() === refusedBefore + lock, String(refused() - refusedBefore));
    logind.current.lock(false);
    await until(() => device.touchState() === 'ready');
  }

  inputs.length = 0;
  logind.current.activate(false);
  check('another user\'s session active: the touch state says inactive', await until(() => device.touchState() === 'inactive'), device.touchState());
  await helperSays('DP-4', down(0, 'k1'), up(0));
  check('…and a touch does nothing', inputs.length === 0);
  logind.current.activate(true);
  check('active again: ready', await until(() => device.touchState() === 'ready'));

  await logind.current.stop();
  check('logind gone: unknown — fails closed', await until(() => device.touchState() === 'unknown'), device.touchState());
  await helperSays('DP-4', down(0, 'k1'), up(0));
  check('…and a touch does nothing', inputs.length === 0 && session.currentPage() === 'main');
  logind.current = await startFakeLogind(busAddress);
  check('logind back: read again, and ready', await until(() => device.touchState() === 'ready', 4000), device.touchState());
  await helperSays('DP-4', down(0, 'k1'), up(0));
  check('…and a touch works', session.currentPage() === 'two');
  await session.goToPage('main');
});

console.log('a dark screen');
await settle('dark', async () => {
  // Everything above ran with no power state to read, as on a machine that gives none.
  const dark = /a touch while its screen is off: ignored/;
  const saidDark = () => said.filter((l) => dark.test(l)).length;
  const tap = async (contact, key = 'k1') => {
    inputs.length = 0;
    await session.goToPage('main');
    await helperSays('DP-4', down(contact, key), up(contact));
    return inputs.join();
  };
  await sysfs.power('DP-4', 'On');
  check('the screen on: a touch works', (await tap(20)) === 'k1 down,k1 up' && session.currentPage() === 'two', inputs.join());

  await sysfs.power('DP-4', 'Off');
  check('off: a touch on a key does nothing, and nothing when it lifts', (await tap(21)) === '' && session.currentPage() === 'main', `${inputs} / ${session.currentPage()}`);
  check('…nor does the next', (await tap(22, 'k5')) === '' && session.currentPage() === 'main', inputs.join());
  check('…said once, not on every touch', saidDark() === 1, String(saidDark()));
  check('…and the deck is still said to take touches: nothing is wrong with it', device.touchState() === 'ready', device.touchState());
  decksAsleep.toggleAll({ mode: 'off' });
  check('off, with every deck put to sleep: a touch wakes none', (await tap(31)) === '' && decksAsleep.allActive(), inputs.join());
  decksAsleep.toggleAll({ mode: 'off' });

  inputs.length = 0;
  await helperSays('DP-4', down(23, 'k5'));
  await sysfs.power('DP-4', 'On');
  await helperSays('DP-4', up(23));
  check('a touch begun in the dark and lifted with the screen back on is still nothing', inputs.length === 0 && session.currentPage() === 'main', `${inputs} / ${session.currentPage()}`);
  check('…and the next touch works at once', (await tap(24)) === 'k1 down,k1 up' && session.currentPage() === 'two', inputs.join());

  await sysfs.power('DP-4', 'Off');
  await session.goToPage('main');
  inputs.length = 0;
  await helperSays('DP-4', down(25, 'k5'));
  await sysfs.power('DP-4', 'On');
  await helperSays('DP-4', down(26, 'k5'), up(26));
  check('another finger, put down with the screen on while the first is still there, is a touch of its own', inputs.join() === 'k5 down,k5 up' && session.currentPage() === 'two', `${inputs} / ${session.currentPage()}`);
  await session.goToPage('main');
  await helperSays('DP-4', up(25));
  check('…and the first, lifting last, is still nothing', inputs.join() === 'k5 down,k5 up' && session.currentPage() === 'main', `${inputs} / ${session.currentPage()}`);
  check('…said again, a touch having counted since it was last said', saidDark() === 2, String(saidDark()));

  inputs.length = 0;
  await helperSays('DP-4', down(27, 'k5'));
  await sysfs.power('DP-4', 'Off');
  await helperSays('DP-4', down(30, 'k1'), up(30));
  check('a finger down since before the screen went off keeps its key, whatever another does in the dark', inputs.join() === 'k5 down' && session.currentPage() === 'main', `${inputs} / ${session.currentPage()}`);
  await helperSays('DP-4', up(27));
  check('…and lifts as it always did', inputs.join() === 'k5 down,k5 up' && session.currentPage() === 'two', `${inputs} / ${session.currentPage()}`);

  // The kernel's other two words for a screen with no picture, which an older graphics driver can give.
  for (const word of ['Standby', 'Suspend']) {
    await sysfs.power('DP-4', word);
    check(`"${word}": nothing`, (await tap(39)) === '' && session.currentPage() === 'main', inputs.join());
  }

  // No power state, or one not known: as before there was one to read.
  check('no connectors at all: not off', isScreenOff('DP-4', path.join(TMP, 'nowhere')) === false);
  for (const like of ['eDP-9', 'DP-91']) await sysfs.power(like, 'Off');
  check('none of that name: not off, whatever one named much like it says', isScreenOff('DP-9') === false && isScreenOff('eDP-9') === true && isScreenOff('DP-91') === true);
  for (const like of ['eDP-9', 'DP-91']) await sysfs.unplugConnector(like);
  // Names of every shape, on any graphics card: the fake's are all on card1.
  for (const dir of ['card0-HDMI-A-9', 'card12-DP-1-9']) {
    await fs.mkdir(path.join(DRM, dir));
    await fs.writeFile(path.join(DRM, dir, 'dpms'), 'Off\n');
  }
  check('a name of three parts, a second graphics card, a card of two digits: found', isScreenOff('HDMI-A-9') === true && isScreenOff('DP-1-9') === true && isScreenOff('A-9') === false && isScreenOff('1-9') === false);
  for (const dir of ['card0-HDMI-A-9', 'card12-DP-1-9']) await fs.rm(path.join(DRM, dir), { recursive: true });
  for (const [what, word] of [['no power state at all', null], ['an empty one', ''], ['a word not known', 'Dimmed']]) {
    await sysfs.power('DP-4', word);
    check(`${what}: a touch works`, (await tap(28)) === 'k1 down,k1 up' && session.currentPage() === 'two', inputs.join());
  }
  await sysfs.power('DP-4', 'Off');
  const file = path.join(DRM, 'card1-DP-4/dpms');
  await fs.chmod(file, 0o000);
  check('one that cannot be read: a touch works', (await tap(29)) === 'k1 down,k1 up' && session.currentPage() === 'two', inputs.join());
  await fs.chmod(file, 0o600);

  // Turned off in the display settings, still plugged in: the desktop takes the panel's window away, and the helper waits.
  const helper = (await frames()).filter((f) => f.type === 'start' && f.output === 'DP-4').at(-1).pid;
  process.kill(helper, 'SIGUSR2');
  const gone = await until(() => said.some((l) => /its output went away, the screen still plugged in/.test(l)));
  check('turned off in the display settings: a touch does nothing', gone && (await tap(33)) === '' && session.currentPage() === 'main', `${gone} ${inputs}`);
  await sysfs.power('DP-4', 'On');
  // KWin takes the window away for a moment as it wakes a screen, too: no reason of its own to refuse.
  check('on, its window not back yet: it works, as before', (await tap(40)) === 'k1 down,k1 up', inputs.join());
  await sysfs.power('DP-4', null);
  check('…and with no power state to read, too', (await tap(41)) === 'k1 down,k1 up', inputs.join());
  await sysfs.power('DP-4', 'On');
  process.kill(helper, 'SIGHUP');
  const back = await until(() => said.some((l) => /its output is back/.test(l)));
  check('…and turned on again: it works', back && (await tap(34)) === 'k1 down,k1 up', `${back} ${inputs}`);

  // The lock comes first: what it refuses, it refuses with the screen on or off, and says so, after a touch the dark refused too.
  await sysfs.power('DP-4', 'Off');
  await tap(42);
  const locked = () => said.filter((l) => /a touch while the session is locked: ignored/.test(l)).length;
  const [lockedBefore, darkBefore] = [locked(), saidDark()];
  logind.current.lock(true);
  await until(() => device.touchState() === 'locked');
  check('locked and dark: nothing', (await tap(35)) === '' && session.currentPage() === 'main', inputs.join());
  check('…refused by the lock, which is asked first', locked() === lockedBefore + 1 && saidDark() === darkBefore, [locked() - lockedBefore, saidDark() - darkBefore].join());
  await sysfs.power('DP-4', 'On');
  check('locked with the screen on, as at the password box: nothing', (await tap(36)) === '' && session.currentPage() === 'main', inputs.join());
  await sysfs.power('DP-4', 'Off');
  const saidFrom = said.length;
  logind.current.lock(false);
  await until(() => device.touchState() === 'ready');
  check('unlocked with the screen still dark: nothing', (await tap(37)) === '' && session.currentPage() === 'main', inputs.join());
  check('…and the log promised no more: touches work while its screen is on', said.slice(saidFrom).some((l) => /the session is unlocked; touches work while its screen is on$/.test(l)), JSON.stringify(said.slice(saidFrom)));
  await sysfs.power('DP-4', 'On');
  check('…and on: a touch works', (await tap(38)) === 'k1 down,k1 up', inputs.join());
  await session.goToPage('main');
  await sysfs.power('DP-4', null);
});

console.log('the touchscreen coming and going');
await settle('touchscreen', async () => {
  await helperSays('DP-4', { ev: 'touch-gone', device: `${DEVI}/event15` });
  check('unplugged: the panel stays, touch missing', device.touchState() === 'missing');
  const before = (await frames()).filter((f) => f.type === 'T').length;
  await driver.list();
  check('a scan while it is still listed sends it again', await until(async () => (await frames()).filter((f) => f.type === 'T').length === before + 1));
  await unplugNode('event15');
  await driver.list();
  check('gone from sysfs: none sent, touch missing', await until(async () => (await frames()).filter((f) => f.type === 'T').at(-1)?.mode === 0) && device.touchState() === 'missing');
  await inputNode(ILITEK_NODES[0]);
  await driver.list();
  check('plugged back in: given to the helper again, and ready', await until(() => device.touchState() === 'ready') && (await frames()).filter((f) => f.type === 'T').at(-1)?.mode === 1);
  check('…and said so, for while its screen is on', /reading touches from .*event15; touches work while its screen is on$/.test(said.filter((l) => /reading touches from/.test(l)).at(-1)), said.filter((l) => /reading touches from/.test(l)).at(-1));
  const sent = (await frames()).filter((f) => f.type === 'T').length;
  await driver.list();
  await sleep(50);
  check('a scan with nothing changed sends nothing', (await frames()).filter((f) => f.type === 'T').length === sent);
  check('…and says nothing again about the sibling', said.filter((l) => /not grabbing event16/.test(l)).length === 1);
  await fs.chmod(path.join(DEVI, 'event16'), 0o600);
  await driver.list();
  check('a sibling it may read (another rule granted it) is grabbed with the touchscreen', await until(async () => JSON.stringify((await frames()).filter((f) => f.type === 'T').at(-1)?.entries) === JSON.stringify([['t', `${DEVI}/event15`], ['s', `${DEVI}/event16`]])));
  await fs.chmod(path.join(DEVI, 'event16'), 0o000);
  await driver.list();
});

console.log('pairing');
await settle('pairing', async () => {
  await plug('DP-6', 'connected', edid({ maker: 'MSI', product: '3ba7', serial: 'BA7T162501350' }));
  const pairing = driver.pair('DP-6');
  await helperSays('DP-6', { ev: 'tap', device: `${DEVI}/event256` });
  const result = await pairing;
  check('the screen tapped is named with its key, its touchscreen as the config keeps it', result.screen === 'MSI-3ba7-BA7T162501350' && JSON.stringify(result.touch) === JSON.stringify({ vendor: '27c0', product: '0859', serial: '9LQ0172005164' }) && result.touchName === 'wch.cn TouchScreen', JSON.stringify(result));
  const all = await frames();
  const start = all.findLastIndex((f) => f.type === 'start' && f.output === 'DP-6');
  const shown = all.slice(start);
  const t = shown.find((f) => f.type === 'T');
  check('"Tap this screen" on the whole screen', shown.some((f) => f.type === 'I' && f.x === 0 && f.y === 0 && f.w === 1920 && f.h === 720));
  check('every touchscreen read without a grab (pairing mode), nothing else', t?.mode === 2 && t.entries.map((e) => e.join(':')).join() === `t:${DEVI}/event7,t:${DEVI}/event15,t:${DEVI}/event20,t:${DEVI}/event256`, JSON.stringify(t));
  check('the helper is quit after', shown.some((f) => f.type === 'Q'));

  // The same tap for the decks placed on it, on GNOME, which make no deck of it: the screen says what it is for, and only a touchscreen whose
  // screen nobody has said is read, held so that the desktop does not send the tap to another screen, and with it the "mouse" of the same
  // device, where that may be read. Not the laptop's own, nor one that is a deck's; and here one is mapped.
  const refusedThere = await driver.pair('DP-6', undefined, true).then(() => 'paired', (err) => `${err.code}: ${err.message}`);
  check('for the decks placed there, with no GNOME: nothing to tap', refusedThere === 'not_found: no touchscreen is connected that needs it', refusedThere);
  const mutter = await startFakeMutter(busAddress, [['eDP-1', 'SHP', '0x1517', '0x00000000', { builtIn: true }], ['DP-4', 'GRA', 'HD Display', '0x00000000'], ['DP-6', 'MSI', 'MSI G241V E2', '0x00000546']]);
  // With none mapped, another like the paired one being there.
  const missed = await driver.touchAstray();
  check('…on GNOME: a touch may miss the screens but the laptop\'s own, and not one that is a touchscreen deck\'s', JSON.stringify(missed) === '{"screens":["DP-6"],"again":[]}', JSON.stringify(missed));
  await fs.writeFile(process.env.FAKE_DCONF_DB, JSON.stringify({ '/org/gnome/desktop/peripherals/touchscreens/222a:0001/output': "['GRA', 'HD Display', '0x00000000']" }));
  const placed = driver.pair('DP-6', undefined, true);
  await helperSays('DP-6', { ev: 'tap', device: `${DEVI}/event256` });
  const forPlaced = await placed;
  const said2 = (await frames()).slice(all.length);
  const t2 = said2.find((f) => f.type === 'T');
  check('…and the same tap, in other words, on the one touchscreen it can be about, held from the desktop', forPlaced.touch.serial === '9LQ0172005164' && t2?.mode === 3 && t2.entries.map((e) => e.join(':')).join() === `t:${DEVI}/event256,s:${DEVI}/event257` && said2.some((f) => f.type === 'Q'), JSON.stringify(said2.map((f) => [f.type, f.entries])));
  const sumOf = async (...words) => createHash('sha1').update(await renderMessage(words, 1920, 720)).digest('hex');
  check('…each saying what it is for', shown.find((f) => f.type === 'I').sum === (await sumOf('Tap this screen', 'to use it as a deck')) && said2.find((f) => f.type === 'I').sum === (await sumOf('Tap this screen', 'to set up its touch')));
  // Made while the wrong screen asked: nothing tells but the person, who can make it again for the right one.
  const { mapPairing, screenOwner, releasePairing } = await import(path.join(REPO, 'dist/services/gnome-touch-map.js'));
  await plug('DP-3', 'connected', edid({ maker: 'TST', product: '0003', name: 'Third' }));
  mutter.monitors = [...mutter.monitors, ['DP-3', 'TST', 'Third', '0x00000001']];
  await mapPairing(screenOwner(forPlaced.screen), 'DP-6', forPlaced.touch);
  const toTap = await driver.touchAstray();
  check('tapped for one screen: nobody is asked about the other, and the tap can be made for that one', JSON.stringify(toTap) === '{"screens":[],"again":["DP-3"]}', JSON.stringify(toTap));
  const since3 = (await frames()).length;
  const right = driver.pair('DP-3', undefined, true).catch((err) => err.message);
  await helperSays('DP-3', { ev: 'touch-failed', device: `${DEVI}/event257`, message: 'grabbed by another program' }, { ev: 'tap', device: `${DEVI}/event256` });
  const t3 = (await right.then(frames)).slice(since3).find((f) => f.type === 'T');
  check('…on the same touchscreen, held as before; its mouse refused does not end it', t3?.mode === 3 && t3.entries.map((e) => e.join(':')).join() === `t:${DEVI}/event256,s:${DEVI}/event257` && (await right).touch?.serial === '9LQ0172005164', JSON.stringify([t3, await right]));
  await fs.chmod(path.join(DEVI, 'event257'), 0o000);
  const since4 = (await frames()).length;
  const alone = driver.pair('DP-3', undefined, true).catch((err) => err.message);
  await helperSays('DP-3', { ev: 'tap', device: `${DEVI}/event256` });
  const t4 = (await alone.then(frames)).slice(since4).find((f) => f.type === 'T');
  check('…a mouse Deckhand may not read, as access is given to touchscreens alone: not tried', t4?.entries.map((e) => e.join(':')).join() === `t:${DEVI}/event256`, JSON.stringify(t4));
  await fs.chmod(path.join(DEVI, 'event257'), 0o600);
  await releasePairing(screenOwner(forPlaced.screen));
  await plug('DP-3', 'disconnected');
  await mutter.stop();

  const abort = new AbortController();
  const cancelled = driver.pair('DP-6', abort.signal).then(() => 'paired', (err) => err.message);
  await until(async () => (await frames()).filter((f) => f.type === 'start' && f.output === 'DP-6').length === 3);
  abort.abort();
  check('cancelled (the client went away): rejected, helper quit', /cancelled/.test(await cancelled));

  process.env.FAKE_PANEL_TOUCH = 'fail';
  const refused = await driver.pair('DP-6').then(() => 'paired', (err) => err.message);
  delete process.env.FAKE_PANEL_TOUCH;
  check('every touchscreen refused: says why, at once', /Permission denied/.test(refused), refused);
  check('a connector with no screen: not found', (await driver.pair('DP-9').catch((err) => err.code)) === 'not_found');

  // GNOME, through X11: drawn at the screen's own pixels, and the deck still made for the size it is laid out at.
  const PIXELS = path.join(TMP, 'pixels'), SIZE = path.join(TMP, 'size');
  Object.assign(process.env, { FAKE_PANEL_PIXELS_FILE: PIXELS, FAKE_PANEL_SIZE_FILE: SIZE });
  await fs.writeFile(PIXELS, '1920x720');
  await fs.writeFile(SIZE, '2560x960');
  const before = (await frames()).length;
  const own = driver.pair('DP-6');
  await helperSays('DP-6', { ev: 'tap', device: `${DEVI}/event256` });
  const made = await own;
  const words = (await frames()).slice(before).find((f) => f.type === 'I');
  check('a helper that gives the screen\'s own pixels: the words drawn at those, the deck to be laid out at the size it says', words?.w === 1920 && words?.h === 720 && made.width === 2560 && made.height === 960, JSON.stringify([words?.w, words?.h, made.width, made.height]));
  delete process.env.FAKE_PANEL_PIXELS_FILE;
  delete process.env.FAKE_PANEL_SIZE_FILE;

  // The deck's own screen: its session closes for the tap and comes back.
  const pairDeck = driver.pair('DP-4');
  check('pairing the deck\'s own screen closes the deck first (its grab would hide the tap)', await until(() => session === null), String(session));
  await helperSays('DP-4', { ev: 'tap', device: `${DEVI}/event15` });
  check('…and pairs', JSON.stringify((await pairDeck).touch) === JSON.stringify(ILITEK));
  check('…and asks for a scan after, which lists the deck again', asked.at(-1)?.includes('finished') && (await driver.list()).some((f) => f.id === 'GRA-6e4e'));
});

console.log('on another connector than the config names');
await settle('moved', async () => {
  // Set up on DP-3, plugged into DP-4 since: found there by its EDID, and DP-4's power is the one that counts.
  config = validateConfig({ decks: { 'GRA-6e4e': { virtual: { output: 'DP-3', touch: ILITEK } } }, profiles: config.profiles });
  await startDeck();
  await until(() => device.touchState() === 'ready');
  const tap = async (contact) => {
    inputs.length = 0;
    await session.goToPage('main');
    await helperSays('DP-4', down(contact, 'k1'), up(contact));
    return inputs.join();
  };
  await sysfs.power('DP-3', 'Off');
  await sysfs.power('DP-4', 'On');
  check('the one the config names off, its own on: a touch works', (await tap(50)) === 'k1 down,k1 up', inputs.join());
  await sysfs.power('DP-3', 'On');
  await sysfs.power('DP-4', 'Off');
  check('its own off, the one the config names on: nothing', (await tap(51)) === '', inputs.join());
  await sysfs.power('DP-4', null);
  await sysfs.unplugConnector('DP-3');
  await session.close();
  session = null;
});

console.log('not paired, or not readable');
await settle('states', async () => {
  config = validateConfig({ decks: { 'GRA-6e4e': { virtual: { output: 'DP-4' } } }, profiles: config.profiles });
  await startDeck();
  check('no touchscreen in the config: not paired, nothing sent to read', device.touchState() === 'not-paired' && (await until(async () => (await frames()).filter((f) => f.type === 'T').at(-1)?.mode === 0)));
  await session.close();

  // A pairing from another computer, or a cable moved: its port has no
  // touchscreen, but one of its model is here. Needs pairing here, never
  // "not connected" — and nothing read until Tap again pairs it.
  const otherPort = { vendor: '222a', product: '0001', path: 'pci-0000:00:14.0-usb-0:9:1.0' };
  const saidBeforeElsewhere = said.length;
  config = validateConfig({ decks: { 'GRA-6e4e': { virtual: { output: 'DP-4', touch: otherPort } } }, profiles: config.profiles });
  await startDeck();
  check('paired on another port or computer, its model here: needs pairing, nothing sent to read', device.touchState() === 'not-paired' && (await until(async () => (await frames()).filter((f) => f.type === 'T').at(-1)?.mode === 0)), device.touchState());
  check('…said as needing a pairing on this computer, with Tap again', said.slice(saidBeforeElsewhere).some((l) => /GRA-6e4e: its pairing names a touchscreen on another USB port or another computer; .*Tap again/.test(l)), JSON.stringify(said.slice(saidBeforeElsewhere)));
  let touchTold = 0;
  device.onTouchState(() => touchTold++);
  // Both touchscreens of its model are other decks' (screens not connected): its own is gone.
  config = validateConfig({
    decks: {
      'GRA-6e4e': { virtual: { output: 'DP-4', touch: otherPort } },
      'GRA-6e4e-A': { virtual: { output: 'DP-5', touch: touchIdentity(byNode('event15')) } },
      'GRA-6e4e-B': { virtual: { output: 'DP-8', touch: touchIdentity(byNode('event20')) } },
    },
    profiles: config.profiles,
  });
  await driver.list();
  check('…both of its model other decks\' pairings: not connected, never told to take another deck\'s', device.touchState() === 'missing', device.touchState());
  check('…and the change told to whoever shows it, once', touchTold === 1, String(touchTold));
  await session.close();
  config = validateConfig({ decks: { 'GRA-6e4e': { virtual: { output: 'DP-4', touch: ILITEK } } }, profiles: config.profiles });
  const saidBefore = said.length;
  const errorsBefore = errors.length;
  process.env.FAKE_PANEL_TOUCH = 'fail';
  await startDeck();
  delete process.env.FAKE_PANEL_TOUCH;
  check('one that cannot be opened: failed', await until(() => device.touchState() === 'failed'), device.touchState());
  check('…said as touch not available, with the way back (Tap again)',
    await until(() => errors.slice(errorsBefore).some((l) => /GRA-6e4e: touch is not available: cannot open .*Permission denied\. Tap again in Settings › Decks/.test(l))), JSON.stringify(errors.slice(errorsBefore)));
  // The order seen on the laptop after a reboot: the open fails, then logind
  // says the session is unlocked.
  logind.current.lock(true);
  await until(() => said.slice(saidBefore).some((l) => /GRA-6e4e: the session is locked/.test(l)));
  logind.current.lock(false);
  check('…and an unlock after it says touch is not available, with the way back',
    await until(() => said.slice(saidBefore).some((l) => /GRA-6e4e: the session is unlocked; touch is not available: its touchscreen could not be opened\. Tap again/.test(l))), JSON.stringify(said.slice(saidBefore)));
  check('…never "touches work"', !said.slice(saidBefore).some((l) => /touches work/.test(l)), JSON.stringify(said.slice(saidBefore)));
  await session.close();
  session = null;
});

console.log('when to ask again whose touchscreen it is');
await settle('asked again', async () => {
  const cell = { size: { width: 480, height: 240 }, preset: 'custom', controls: [{ id: 'k1', x: 0, y: 0, w: 240, h: 240 }] };
  const place = { screen: 'GRA-6e4e', corner: 'top-left', offset: { x: 10, y: 10 }, size: cell.size };
  const versions = [];
  /** Whether a scan now finds it another than all before. */
  const isNew = async () => {
    await driver.list();
    const now = driver.touchVersion();
    return now > 0 && !versions.includes(now) && versions.push(now) > 0;
  };
  config = validateConfig({ decks: { 'GRA-6e4e': { virtual: { output: 'DP-4', touch: ILITEK } } }, profiles: config.profiles });
  await driver.list();
  check('no deck is placed on a screen: nothing to ask', driver.touchVersion() === 0, String(driver.touchVersion()));
  config = validateConfig({ ...config, decks: { ...config.decks, 'deck-1': { virtual: { output: 'DP-4', panel: cell, place } } } });
  check('one is, and touchscreens there are that no deck is paired with: a number', await isNew(), String(driver.touchVersion()));
  check('…the same the next time', !(await isNew()) && driver.touchVersion() === versions[0], String(driver.touchVersion()));
  const n = asked.length;
  await fs.writeFile(process.env.FAKE_UDEVADM_SAYS, 'add /devices/pci0/usb3/3-9/input/input90/event90 (input)\n');
  check('any input device plugged in: a scan asked for, and until then the number is what it was', (await until(() => asked.length > n)) && asked.at(-1) === 'add event90' && versionAsAsked.at(-1) === versions[0], JSON.stringify([asked.slice(n), versionAsAsked.slice(n)]));
  check('…and after it, that being no touchscreen', !(await isNew()) && driver.touchVersion() === versions[0], String(driver.touchVersion()));
  await plug('DP-3', 'connected', edid({ maker: 'TST', product: '0003', name: 'Third' }));
  check('another screen connected: another', await isNew(), JSON.stringify([versions, driver.touchVersion()]));
  await plug('DP-3', 'connected', edid({ maker: 'TST', product: '0004', name: 'Fourth' }));
  check('…and one in its place', await isNew(), JSON.stringify([versions, driver.touchVersion()]));
  // As the 60 s scan is for: udev's word missed, or no udevadm to hear it from.
  await unplugNode('event20');
  check('a touchscreen gone, and udev not heard: another, by the next scan', await isNew(), JSON.stringify([versions, driver.touchVersion()]));
  // All the rest paired: the screens may change as they will.
  const paired = listInputNodes().filter((t) => t.touchscreen).map((t, i) => [`TST-${i}`, { virtual: { output: `DP-${20 + i}`, touch: touchIdentity(t) } }]);
  config = validateConfig({ ...config, decks: { ...Object.fromEntries(paired), 'deck-1': config.decks['deck-1'] } });
  await driver.list();
  check('every touchscreen paired with a deck: nothing to ask', driver.touchVersion() === 0, String(driver.touchVersion()));
  await plug('DP-3', 'disconnected');
  await driver.list();
  check('…whatever the screens do', driver.touchVersion() === 0, String(driver.touchVersion()));
});

check('a touch config needs vendor and product, four hex digits each', (() => {
  try {
    validateConfig({ decks: { X: { virtual: { output: 'DP-4', touch: { vendor: '222', product: '0001' } } } }, profiles: { p: { layouts: {} } } });
    return false;
  } catch {
    return true;
  }
})());

await logind.current.stop().catch(() => undefined);
lock.release();
try {
  process.kill(Number(busPid), 'SIGTERM');
} catch {}
await fs.rm(TMP, { recursive: true, force: true });
console.log(failures === 0 ? '\nvirtual touch: all checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
