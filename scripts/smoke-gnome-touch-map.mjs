/**
 * On GNOME, a paired touchscreen's mapping (src/services/gnome-touch-map.ts):
 * written at pairing, put back at removal and at uninstall, as it was before —
 * unset, or a value — and never written without mutter on the session bus. And one
 * written for a screen with decks placed on it, which they share: put back with the
 * last of them. And which screens a touch may miss: only with a touchscreen nobody
 * has mapped and mutter cannot place; and those a tap can be made for again, another
 * having been tapped for.
 * A fake mutter on a private bus standing in for the session bus
 * (scripts/test/fake-mutter.mjs), and a stand-in dconf on a scratch database
 * that logs every call (scripts/test/fake-dconf.mjs), so "nothing written" is
 * "dconf never run". The same with the real dconf, on a scratch database:
 * scripts/test/gnome-touch-map-dconf.test.sh.
 *
 *   npm run build:ts && node scripts/smoke-gnome-touch-map.mjs
 */
import { execFile, execFileSync, spawn } from 'node:child_process';
import net from 'node:net';
import { existsSync, promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-touchmap-'));
const DB = path.join(TMP, 'dconf.json');
const LOG = path.join(TMP, 'dconf.log');
process.env.DECKHAND_STATE_DIR = path.join(TMP, 'state');
process.env.DECKHAND_DCONF = path.join(REPO, 'scripts/test/fake-dconf.mjs');
process.env.FAKE_DCONF_DB = DB;
process.env.FAKE_DCONF_LOG = LOG;

await fs.writeFile(
  path.join(TMP, 'bus.conf'),
  `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:dir=${TMP}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n`,
);
const [busAddress, busPid] = execFileSync('dbus-daemon', ['--config-file', path.join(TMP, 'bus.conf'), '--fork', '--print-address=1', '--print-pid=1']).toString().trim().split('\n');
process.env.DBUS_SESSION_BUS_ADDRESS = busAddress;

const map = await import(path.join(REPO, 'dist/services/gnome-touch-map.js'));
const { startFakeMutter } = await import('./test/fake-mutter.mjs');

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : ` — ${detail}`}`);
  if (!ok) failures++;
}

const PANEL = ['HDMI-1', 'GRA', 'HD Display', '0x00000000'];
const ACER = ['DP-2', 'ACR', 'KA272U', '1312158E04202'];
const TOUCH = { vendor: '222A', product: '0001' };
const KEY = '/org/gnome/desktop/peripherals/touchscreens/222a:0001/output';
const PANEL_VALUE = "['GRA', 'HD Display', '0x00000000']";

const db = () => (existsSync(DB) ? JSON.parse(readFileSync(DB, 'utf8')) : {});
const setDb = (values) => fs.writeFile(DB, JSON.stringify(values));
/** A program run to its end without blocking: the fake mutter it may ask is served by this process. */
const runNode = (args) =>
  new Promise((resolve) => execFile(process.execPath, args, { encoding: 'utf8', env: process.env }, (err, stdout, stderr) => resolve({ status: err ? (err.code ?? 1) : 0, stdout, stderr })));
const calls = () => (existsSync(LOG) ? readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean) : []);
const record = () => (existsSync(map.MAP_PATH) ? JSON.parse(readFileSync(map.MAP_PATH, 'utf8')) : null);
async function fresh(values = {}) {
  await setDb(values);
  await fs.rm(LOG, { force: true });
  await fs.rm(map.MAP_PATH, { force: true });
}

try {
  // ---- the pure parts ----
  check('a model is mutter\'s %.4x:%.4x, lower case', map.modelOf(TOUCH) === '222a:0001');
  check('IDs that are not four hex digits are no model', map.modelOf({ vendor: '222a', product: '1' }) === null && map.modelOf({ vendor: '../x', product: '0001' }) === null);
  check('the key is under mutter\'s relocated path', map.settingKey('222a:0001') === KEY);
  check('GVariant text quotes and escapes', map.gvariantStrings(['GRA', "it's", 'a\\b']) === "['GRA', 'it\\'s', 'a\\\\b']", map.gvariantStrings(['GRA', "it's", 'a\\b']));
  check('the config\'s paired touchscreens, by deck', JSON.stringify([...map.pairedTouchscreens({ decks: { 'GRA-544b': { virtual: { touch: { vendor: '222a', product: '0001' } } }, 'deck-1': { virtual: {} }, ABC: {} } })]) === JSON.stringify([['GRA-544b', '222a:0001']]));

  // ---- without mutter on the bus: nothing at all ----
  await fresh({ [KEY]: "['X', 'Y', 'Z']" });
  let result = await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
  check('not GNOME: pairing writes nothing', result.mapped === false && /not GNOME/.test(result.says), JSON.stringify(result));
  check('not GNOME: dconf is never run, not even to read', calls().length === 0, calls().join(' | '));
  check('not GNOME: no record is kept', record() === null);
  // A record from GNOME, met away from it.
  await fs.mkdir(path.dirname(map.MAP_PATH), { recursive: true });
  await fs.writeFile(map.MAP_PATH, JSON.stringify({ touchscreens: { '222a:0001': { before: null, wrote: PANEL_VALUE, writer: 'GRA-544b', decks: { 'GRA-544b': PANEL_VALUE } } } }));
  await setDb({ [KEY]: PANEL_VALUE });
  await map.releasePairing('GRA-544b');
  await map.settle(new Map(), Date.now());
  check('not GNOME: removing a pairing or starting changes nothing, and runs no dconf', calls().length === 0 && db()[KEY] === PANEL_VALUE && record() !== null, calls().join(' | '));
  const away = await map.restoreAll();
  check('not GNOME: no screen is said to be missed, and dconf is not run', JSON.stringify(await map.astray(['DP-2', 'HDMI-A-1'], [{ ...TOUCH, devnode: '/dev/input/event8', usb: true }])) === '{"screens":[],"again":[]}' && calls().length === 0, calls().join(' | '));
  check('not GNOME: uninstalling leaves it, and says what to run on GNOME', calls().length === 0 && db()[KEY] === PANEL_VALUE && away.length === 1 && away[0].includes(`dconf reset ${KEY}`), away.join(' | '));

  const mutter = await startFakeMutter(busAddress, [ACER, PANEL]);
  try {
    // ---- unset before ----
    await fresh();
    result = await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    check('pairing on the kernel\'s HDMI-A-1 writes mutter\'s HDMI-1 screen', result.mapped && db()[KEY] === PANEL_VALUE, `${JSON.stringify(result)} ${JSON.stringify(db())}`);
    check('…its three strings only: no twin, so no connector', !db()[KEY].includes('HDMI-1'));
    check('…and keeps that it was unset before', record()?.touchscreens['222a:0001']?.before === null, JSON.stringify(record()));
    await map.releasePairing('GRA-544b');
    check('removing the pairing puts an unset key back unset: dconf reset, not a value', !(KEY in db()) && calls().includes(`reset ${KEY}`), calls().join(' | '));
    check('…and the record goes', record() === null && !existsSync(map.MAP_PATH));

    // ---- a value before ----
    await fresh({ [KEY]: "['ACR', 'KA272U', '1312158E04202']" });
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    check('a value before: the pairing\'s is written over it', db()[KEY] === PANEL_VALUE);
    await map.releasePairing('GRA-544b');
    check('…and removing the pairing puts that value back, exactly', db()[KEY] === "['ACR', 'KA272U', '1312158E04202']", JSON.stringify(db()));

    // ---- the same value before: what this desktop has ----
    await fresh({ [KEY]: PANEL_VALUE });
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    check('the same value before: kept as before', record()?.touchscreens['222a:0001']?.before === PANEL_VALUE);
    await map.releasePairing('GRA-544b');
    check('…and put back as it was, not unset', db()[KEY] === PANEL_VALUE && !calls().includes(`reset ${KEY}`), calls().join(' | '));

    // ---- changed since ----
    await fresh();
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    await setDb({ [KEY]: "['ACR', 'KA272U', '1312158E04202']" });
    await map.releasePairing('GRA-544b');
    check('changed since Deckhand wrote it: removing the pairing leaves it theirs', db()[KEY] === "['ACR', 'KA272U', '1312158E04202']" && !calls().includes(`reset ${KEY}`), JSON.stringify(db()));
    check('…and forgets it', record() === null);

    // ---- removing a deck that was never mapped ----
    await fresh({ [KEY]: PANEL_VALUE });
    await map.releasePairing('HPN-1');
    check('a pairing never mapped: removing it touches nothing', db()[KEY] === PANEL_VALUE && !calls().some((c) => c.startsWith('write') || c.startsWith('reset')), calls().join(' | '));

    // ---- no screen on that connector ----
    await fresh();
    result = await map.mapPairing('GRA-544b', 'DP-9', TOUCH);
    check('mutter has no screen on the connector: nothing written', !result.mapped && !(KEY in db()) && record() === null, JSON.stringify(result));

    // ---- a name as given wins ----
    await fresh();
    mutter.monitors = [['HDMI-1', 'ACR', 'KA272U', 'S1'], ['HDMI-A-1', 'GRA', 'HD Display', '0x00000000']];
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    check('a screen named exactly wins over mutter\'s spelling of it', db()[KEY] === PANEL_VALUE, db()[KEY]);
    await map.releasePairing('GRA-544b');

    // ---- one touchscreen, two identical screens: the connector disambiguates ----
    await fresh();
    mutter.monitors = [PANEL, ['HDMI-2', 'GRA', 'HD Display', '0x00000000']];
    await map.mapPairing('GRA-544b', 'HDMI-A-2', TOUCH);
    check('a twin screen connected: the fourth value names mutter\'s connector', db()[KEY] === "['GRA', 'HD Display', '0x00000000', 'HDMI-2']", db()[KEY]);
    await map.releasePairing('GRA-544b');
    check('…and is put back unset', !(KEY in db()));

    // ---- two touchscreens of one model: GNOME keeps one mapping ----
    await fresh();
    const said = [];
    const was = console.log;
    console.log = (line, ...rest) => (String(line).startsWith('[touch-map]') ? said.push(String(line)) : was(line, ...rest));
    try {
      await map.mapPairing('deck-a', 'HDMI-A-1', TOUCH, Date.now(), true);
      result = await map.mapPairing('deck-b', 'HDMI-A-2', TOUCH, Date.now(), true);
    } finally {
      console.log = was;
    }
    const first = "['GRA', 'HD Display', '0x00000000', 'HDMI-1']";
    check('a second touchscreen of the same model: the first deck\'s screen stays written', db()[KEY] === first && !result.mapped, `${db()[KEY]} ${JSON.stringify(result)}`);
    check('…and the journal says GNOME sends both to one screen', said.some((l) => l.includes('one mapping per touchscreen model') && l.includes('deck-a')), said.join(' | '));
    // The first one's screen away: its mapping can be nobody's, so another tapped now is that one.
    mutter.monitors = [ACER, ['HDMI-2', 'GRA', 'HD Display 2', '0x00000000']];
    result = await map.mapPairing('deck-c', 'HDMI-A-2', TOUCH, Date.now(), true);
    check('the screen the mapping names not there: one tapped then is written', result.mapped && db()[KEY] === "['GRA', 'HD Display 2', '0x00000000']", `${db()[KEY]} ${JSON.stringify(result)}`);
    await map.releasePairing('deck-c');
    mutter.monitors = [PANEL, ['HDMI-2', 'GRA', 'HD Display', '0x00000000']];
    await map.releasePairing('deck-a');
    check('the first removed: the other deck\'s screen is written', db()[KEY] === "['GRA', 'HD Display', '0x00000000', 'HDMI-2']", db()[KEY]);
    await map.releasePairing('deck-b');
    check('both removed: unset again', !(KEY in db()) && record() === null);

    // ---- one touchscreen, tapped while the wrong screen asked: the next tap puts it right ----
    mutter.monitors = [ACER, PANEL];
    const ACER_VALUE = "['ACR', 'KA272U', '1312158E04202']";
    await fresh();
    await map.mapPairing(map.screenOwner('ACR-0afd'), 'DP-2', TOUCH);
    check('tapped while the other screen asked: said to be that one\'s', db()[KEY] === ACER_VALUE, db()[KEY]);
    process.env.FAKE_DCONF_FAIL = 'write';
    const wrong = JSON.stringify(record());
    const failed = await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH).then(() => false, () => true);
    delete process.env.FAKE_DCONF_FAIL;
    check('…a second tap that dconf refuses changes nothing of that', failed && JSON.stringify(record()) === wrong && db()[KEY] === ACER_VALUE, JSON.stringify(record()));
    result = await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    check('…and one it takes: the screen of the last tap, the only one there is being on one', result.mapped && db()[KEY] === PANEL_VALUE && Object.keys(record().touchscreens['222a:0001'].decks).join() === 'GRA-544b', `${JSON.stringify(result)} ${JSON.stringify(record())}`);
    await map.releasePairing('GRA-544b');
    check('…removed: as it was before the first, unset', !(KEY in db()) && record() === null, JSON.stringify(db()));

    // ---- two of a model, by which was tapped: the one tapped again is where it was tapped last, and the other has no mapping of its own ----
    {
      const [ONE, TWO] = ['pci-usb-0:1:1.0', 'pci-usb-0:2:1.0'].map((port) => ({ ...TOUCH, path: port }));
      const [ACR, GRA] = ['ACR-0afd', 'GRA-544b'].map(map.screenOwner);
      const said = () => JSON.stringify(Object.keys(record()?.touchscreens['222a:0001']?.decks ?? {}).sort());
      await fresh();
      await map.mapPairing(ACR, 'DP-2', ONE, Date.now(), true);
      result = await map.mapPairing(GRA, 'HDMI-A-1', TWO, Date.now(), true);
      check('the other of the two: the first one\'s screen stays', !result.mapped && db()[KEY] === ACER_VALUE && said() === JSON.stringify([ACR, GRA]), `${db()[KEY]} ${said()}`);
      result = await map.mapPairing(GRA, 'HDMI-A-1', ONE, Date.now(), true);
      check('…the first tapped for that screen too: it is on that one, and was never on the other', result.mapped && db()[KEY] === PANEL_VALUE && said() === JSON.stringify([GRA]), `${db()[KEY]} ${said()}`);
      await map.releasePairing(GRA);
      check('…and gone: unset, as it was before the first', !(KEY in db()) && record() === null, JSON.stringify(record()));
      // A touchscreen that is a deck's of its own, unplugged while another of the model is paired and removed.
      await map.mapPairing('ACR-0afd', 'DP-2', { ...TOUCH, serial: 'A' });
      await map.mapPairing('GRA-544b', 'HDMI-A-1', { ...TOUCH, serial: 'B' });
      check('another of a model paired, the first unplugged: written, the first deck\'s kept', db()[KEY] === PANEL_VALUE && said() === '["ACR-0afd","GRA-544b"]', `${db()[KEY]} ${said()}`);
      await map.releasePairing('GRA-544b');
      check('…and removed again: the first deck\'s screen, which is paired still', db()[KEY] === ACER_VALUE, `${db()[KEY]} ${said()}`);
      await map.releasePairing('ACR-0afd');
      check('…and unset with that', !(KEY in db()) && record() === null, JSON.stringify(record()));
      // The same touchscreen a second deck's, its twin there as well.
      await map.mapPairing('ACR-0afd', 'DP-2', ONE, Date.now(), true);
      result = await map.mapPairing('GRA-544b', 'HDMI-A-1', ONE, Date.now(), true);
      check('one of the two paired for a second deck: the screen of the last, the first deck\'s kept', result.mapped && db()[KEY] === PANEL_VALUE && said() === '["ACR-0afd","GRA-544b"]', `${db()[KEY]} ${said()}`);
      await map.releasePairing('GRA-544b');
      await map.releasePairing('ACR-0afd');
      // Two panels alike, which share a key as they share all they say of themselves, with decks placed on each.
      mutter.monitors = [PANEL, ['HDMI-2', ...PANEL.slice(1)]];
      const [FIRST, SECOND] = ['HDMI-1', 'HDMI-2'].map((at) => `['GRA', 'HD Display', '0x00000000', '${at}']`);
      await map.mapPairing(GRA, 'HDMI-A-1', ONE, Date.now(), true);
      const kept = JSON.stringify(record());
      result = await map.mapPairing(GRA, 'HDMI-A-2', TWO, Date.now(), true);
      check('two panels alike, each tapped for its own: the first one\'s stays, and the second is told so', !result.mapped && /one screen, that of the decks placed on GRA-544b at HDMI-1$/.test(result.says) && db()[KEY] === FIRST && JSON.stringify(record()) === kept, `${JSON.stringify(result)} ${db()[KEY]} ${JSON.stringify(record())}`);
      result = await map.mapPairing(GRA, 'HDMI-A-1', ONE, Date.now(), true);
      check('…the first tapped there again: as it was', result.mapped && db()[KEY] === FIRST, `${JSON.stringify(result)} ${db()[KEY]}`);
      result = await map.mapPairing(GRA, 'HDMI-A-2', ONE, Date.now(), true);
      check('…and tapped for the second: it is on that one', result.mapped && db()[KEY] === SECOND, `${JSON.stringify(result)} ${db()[KEY]}`);
      await map.releasePairing(GRA);
      check('…unset with the last deck on either', !(KEY in db()) && record() === null, JSON.stringify(record()));
      mutter.monitors = [ACER, PANEL];
      // One said of neither, as a build before kept it: nothing is taken for the same as nothing.
      const { path: _, ...unnamed } = ONE;
      await map.mapPairing(ACR, 'DP-2', unnamed, Date.now(), true);
      result = await map.mapPairing(GRA, 'HDMI-A-1', unnamed, Date.now(), true);
      check('two that nothing tells apart: the first one\'s screen stays', !result.mapped && db()[KEY] === ACER_VALUE, `${db()[KEY]} ${said()}`);
      await map.releasePairing(ACR);
      await map.releasePairing(GRA);
    }

    // ---- a value that is no longer Deckhand's, as another deck is paired ----
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    await setDb({});
    result = await map.mapPairing(map.screenOwner('GRA-544b'), 'HDMI-A-1', TOUCH);
    check('cleared by someone since, and set up for the same screen again: written, not taken to be there', result.mapped && db()[KEY] === PANEL_VALUE, `${JSON.stringify(result)} ${JSON.stringify(db())}`);
    await setDb({ [KEY]: "['X', 'Y', 'Z']" });
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    await map.releasePairing('GRA-544b');
    await map.releasePairing(map.screenOwner('GRA-544b'));
    check('…set by someone since: theirs is what is put back', db()[KEY] === "['X', 'Y', 'Z']" && record() === null, `${JSON.stringify(db())} ${JSON.stringify(record())}`);

    // ---- a screen that says nothing of itself, as one behind an adapter may ----
    await fresh();
    mutter.monitors = [ACER, ['HDMI-1', 'unknown', 'unknown', 'unknown']];
    result = await map.mapPairing('HDMI-A-1', 'HDMI-A-1', TOUCH);
    check('a screen mutter has no name for: no mapping can name it, so none is written, and it is said', !result.mapped && !(KEY in db()) && record() === null && /says nothing of itself/.test(result.says), `${JSON.stringify(result)} ${JSON.stringify(db())}`);

    // ---- Tap again onto another touchscreen model ----
    mutter.monitors = [ACER, PANEL];
    const OTHER = '/org/gnome/desktop/peripherals/touchscreens/0eef:c000/output';
    await fresh({ [OTHER]: "['', '', '']" });
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    await map.mapPairing('GRA-544b', 'HDMI-A-1', { vendor: '0eef', product: 'c000' });
    check('paired again with another model: the first model\'s mapping is put back', !(KEY in db()), JSON.stringify(db()));
    check('…and the new one written, its own before kept (an explicit [\'\', \'\', \'\'] is not unset)', db()[OTHER] === PANEL_VALUE && record()?.touchscreens['0eef:c000']?.before === "['', '', '']", JSON.stringify(record()));
    await map.releasePairing('GRA-544b');
    check('…removed: [\'\', \'\', \'\'] put back, not reset', db()[OTHER] === "['', '', '']", JSON.stringify(db()));

    // ---- Tap again on the same touchscreen, from another connector ----
    await fresh({ [KEY]: "['X', 'Y', 'Z']" });
    mutter.monitors = [PANEL, ['HDMI-2', 'GRA', 'HD Display', '0x00000000']];
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    await map.mapPairing('GRA-544b', 'HDMI-A-2', TOUCH);
    check('paired again on another connector: written afresh, the first before kept', db()[KEY].endsWith("'HDMI-2']") && record()?.touchscreens['222a:0001']?.before === "['X', 'Y', 'Z']", JSON.stringify(record()));
    await map.releasePairing('GRA-544b');
    check('…removed: the value from before the first pairing', db()[KEY] === "['X', 'Y', 'Z']", db()[KEY]);

    // ---- decks placed on a screen: the mapping is the screen's, and they share it ----
    {
      const on = (screen, more = {}) => ({ virtual: { output: 'HDMI-A-1', place: { screen, corner: 'top-left', offset: { x: 0, y: 0 }, size: { width: 100, height: 100 } }, ...more } });
      const owners = (decks) => map.pairedTouchscreens({ decks });
      const SCREEN = map.screenOwner('GRA-544b');
      mutter.monitors = [ACER, PANEL];
      await fresh({ [KEY]: "['X', 'Y', 'Z']" });
      // Each a millisecond after the last: newer than anything before it, and over before the next section's.
      const at = Date.now();
      await map.settle(owners({ one: on('GRA-544b'), two: on('GRA-544b') }), at);
      result = await map.mapPairing(SCREEN, 'HDMI-A-1', TOUCH, at);
      check('a screen with decks placed on it: mapped as a pairing is, what was there before kept', result.mapped && db()[KEY] === PANEL_VALUE && record()?.touchscreens['222a:0001']?.before === "['X', 'Y', 'Z']", `${JSON.stringify(result)} ${JSON.stringify(record())}`);
      await map.settle(owners({ two: on('GRA-544b') }), at + 1);
      check('…one of the two removed: kept', db()[KEY] === PANEL_VALUE && record() !== null, JSON.stringify(record()));
      await map.settle(owners({ two: on('ACR-0afd'), 'GRA-544b': { virtual: { output: 'HDMI-A-1' } } }), at + 2);
      check('…the last moved to another screen: put back as it was', db()[KEY] === "['X', 'Y', 'Z']" && record() === null, `${db()[KEY]} ${JSON.stringify(record())}`);

      // The touchscreen paired as a deck of its own as well, and each let go in turn.
      await fresh();
      await map.settle(owners({ one: on('GRA-544b') }), at + 3);
      await map.mapPairing(SCREEN, 'HDMI-A-1', TOUCH, at + 3);
      result = await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH, at + 4);
      check('its touchscreen paired as a deck too: one mapping for both', result.mapped && db()[KEY] === PANEL_VALUE && Object.keys(record().touchscreens['222a:0001'].decks).length === 2, JSON.stringify(record()));
      await map.settle(owners({ 'GRA-544b': { virtual: { output: 'HDMI-A-1', touch: { vendor: '222a', product: '0001' } } } }), at + 5);
      check('…the decks placed there gone: kept for the pairing', db()[KEY] === PANEL_VALUE, JSON.stringify(db()));
      await map.releasePairing('GRA-544b');
      check('…and unset with that', !(KEY in db()) && record() === null, JSON.stringify(record()));

      // Another touchscreen tapped for the same screen: the first one's is put back.
      await fresh();
      await map.settle(owners({ one: on('GRA-544b') }), at + 6);
      await map.mapPairing(SCREEN, 'HDMI-A-1', TOUCH, at + 6);
      await map.mapPairing(SCREEN, 'HDMI-A-1', { vendor: '0eef', product: 'c000' }, at + 6);
      check('another touchscreen for that screen: the first one\'s mapping is put back', !(KEY in db()) && Object.keys(db()).length === 1, JSON.stringify(db()));

      // Set up while the last deck there is being removed: the newer configuration wins.
      await fresh();
      await map.settle(owners({}), at + 8);
      result = await map.mapPairing(SCREEN, 'HDMI-A-1', TOUCH, at + 7);
      check('no deck is placed there any more by the time it is written: nothing written', !result.mapped && !(KEY in db()) && record() === null, `${JSON.stringify(result)} ${JSON.stringify(db())}`);
    }

    // ---- which screens a touch may miss: asked before the tap is offered ----
    {
      const ILITEK = { vendor: '222a', product: '0001', devnode: '/dev/input/event8', usb: true };
      const ELAN = { vendor: '04f3', product: '2a15', devnode: '/dev/input/event7', usb: false };
      const EGALAX = { vendor: '0eef', product: 'c000', devnode: '/dev/input/event9', usb: true };
      const LAPTOP = ['eDP-1', 'BOE', '0x0d79', '0x00000000', { builtIn: true }];
      const CLOSED = [...LAPTOP.slice(0, 4), { builtIn: true, off: true }];
      const BOTH = ['DP-2', 'HDMI-A-1'];
      const asks = async (connectors, attached) => JSON.stringify((await map.astray(connectors, attached)).screens);
      /** The screens it can be made for again, another having been tapped for. */
      const again = async (connectors, attached) => JSON.stringify((await map.astray(connectors, attached)).again);
      const taps = async (attached) => (await map.tappable(attached)).map((t) => t.devnode).join();
      mutter.monitors = [ACER, PANEL];
      await fresh();
      let got = await asks(BOTH, [ILITEK]);
      check('a touchscreen nobody has mapped, its touches spread over both screens: a touch may miss either', got === JSON.stringify(BOTH), got);
      check('…found by reading alone', calls().join() === `read ${KEY}` && record() === null, calls().join(' | '));
      // The 10.3" panel's controller says it is as large as a 24" screen, and mutter believes it (measured, and read).
      await mutter.sends({ '/dev/input/event8': 'DP-2' });
      got = await asks(BOTH, [ILITEK]);
      check('mutter sends its touches to one of them: a touch may miss the other', got === JSON.stringify(['HDMI-A-1']), got);
      await mutter.sends({ '/dev/input/event8': 'HDMI-1' });
      got = await asks(BOTH, [ILITEK]);
      check('…and to its own, if it does: a deck there is touched, and only a deck on the other is asked about', got === JSON.stringify(['DP-2']), got);
      await mutter.sends(null);
      got = await asks(BOTH, [ILITEK]);
      check('a mutter that cannot say where: either', got === JSON.stringify(BOTH), got);
      await mutter.sends({});
      await fresh({ [KEY]: PANEL_VALUE });
      const before = mutter.calls.length;
      got = await asks(BOTH, [ILITEK]);
      check('mapped already, by hand or by Deckhand: none, and mutter is not asked where', got === '[]' && !mutter.calls.slice(before).some((c) => c.startsWith('GetDeviceMapping')), got);
      got = await again(BOTH, [ILITEK]);
      check('…by hand: nor is there a tap to make again', got === '[]' && (await taps([ILITEK])) === '', got);
      // A tap, right or wrong: only the person knows which.
      await fresh();
      await map.mapPairing(map.screenOwner('ACR-0afd'), 'DP-2', TOUCH);
      got = `${await asks(BOTH, [ILITEK])} ${await again(BOTH, [ILITEK])} ${await taps([ILITEK])}`;
      check('tapped for one screen: nobody is asked about the other, and it can be tapped for there', got === '[] ["HDMI-A-1"] /dev/input/event8', got);
      await map.mapPairing(map.screenOwner('GRA-544b'), 'HDMI-A-1', TOUCH);
      got = `${await asks(BOTH, [ILITEK])} ${await again(BOTH, [ILITEK])} ${await taps([ILITEK])}`;
      check('…tapped for there: the same the other way round', got === '[] ["DP-2"] /dev/input/event8', got);
      await setDb({ [KEY]: ACER_VALUE });
      got = `${await asks(BOTH, [ILITEK])} ${await again(BOTH, [ILITEK])} ${await taps([ILITEK])}`;
      check('…set otherwise by hand since: theirs, and left alone', got === '[] [] ', got);
      await fresh();
      await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
      got = `${await asks(BOTH, [ILITEK])} ${await again(BOTH, [ILITEK])} ${await taps([ILITEK])}`;
      check('…or written for a pairing: that deck has a Tap again of its own', got === '[] [] ', got);
      // Two of different makes, each tapped for the other one's screen.
      const EGALAX_KEY = '/org/gnome/desktop/peripherals/touchscreens/0eef:c000/output';
      mutter.monitors = [ACER, PANEL, ['DP-3', 'TST', 'Third', '1']];
      await fresh();
      await map.mapPairing(map.screenOwner('ACR-0afd'), 'DP-2', TOUCH);
      got = `${await asks([...BOTH, 'DP-3'], [ILITEK, EGALAX])} ${await again([...BOTH, 'DP-3'], [ILITEK, EGALAX])}`;
      check('one of two tapped for: the other is asked about on the rest, and that one can be made again there', got === '["HDMI-A-1","DP-3"] ["HDMI-A-1","DP-3"]', got);
      await map.mapPairing(map.screenOwner('GRA-544b'), 'HDMI-A-1', EGALAX);
      got = `${await asks(BOTH, [ILITEK, EGALAX])} ${await again(BOTH, [ILITEK, EGALAX])} ${await taps([ILITEK, EGALAX])}`;
      check('each tapped for the other\'s screen: both can be made again', got === '[] ["DP-2","HDMI-A-1"] /dev/input/event8,/dev/input/event9', got);
      await fresh({ [EGALAX_KEY]: PANEL_VALUE });
      await map.mapPairing(map.screenOwner('ACR-0afd'), 'DP-2', TOUCH);
      got = await again([...BOTH, 'DP-3'], [ILITEK, EGALAX]);
      check('…never for the screen that is another\'s by hand', got === '["DP-3"]', got);
      mutter.monitors = [ACER, PANEL];
      // What was written cannot be read: nothing is said to be ours, and one nobody has mapped is asked about as ever.
      await fresh();
      await fs.mkdir(path.dirname(map.MAP_PATH), { recursive: true });
      await fs.writeFile(map.MAP_PATH, 'not json');
      got = `${await asks(BOTH, [ILITEK])} ${await again(BOTH, [ILITEK])}`;
      check('a record that cannot be read: asked about all the same', got === `${JSON.stringify(BOTH)} []`, got);
      await fs.rm(map.MAP_PATH, { force: true });
      for (const [what, value] of [['to nothing, which mutter takes as set', "['', '', '']"], ['to a screen that is not there', "['X', 'Y', 'Z']"], ['to what is no mapping', '@as []']]) {
        await fresh({ [KEY]: value });
        got = await asks(BOTH, [ILITEK]);
        check(`set ${what}: a touch may miss either, as with none`, got === JSON.stringify(BOTH) && (await taps([ILITEK])) === '/dev/input/event8', got);
      }
      await fresh();
      mutter.monitors = [LAPTOP, ACER, PANEL];
      await mutter.sends({ '/dev/input/event7': 'eDP-1', '/dev/input/event8': 'eDP-1' });
      got = await asks(['eDP-1', ...BOTH], [ELAN, ILITEK]);
      check('a laptop: mutter sends it to the laptop\'s own screen, so a touch may miss the others', got === JSON.stringify(BOTH), got);
      await mutter.sends({ '/dev/input/event7': 'eDP-1', '/dev/input/event8': 'DP-2' });
      got = await asks(['eDP-1', ...BOTH], [ELAN, ILITEK]);
      check('…or to another: never the laptop\'s own screen', got === JSON.stringify(['HDMI-A-1']), got);
      await mutter.sends({ '/dev/input/event7': 'eDP-1', '/dev/input/event8': 'eDP-1' });
      got = await asks(['eDP-1', ...BOTH], [ELAN]);
      check('…its own touchscreen, not on USB: none, on the others either', got === '[]', got);
      // On USB, as many are, a laptop's own is any other's like: tapped for the screen beside it, the way back is on the laptop's.
      await map.mapPairing(map.screenOwner('ACR-0afd'), 'DP-2', TOUCH);
      got = `${await asks(['eDP-1', 'DP-2'], [ILITEK])} ${await again(['eDP-1', 'DP-2'], [ILITEK])}`;
      check('…on USB, and tapped for the screen beside it: it can be tapped for on its own', got === '[] ["eDP-1"]', got);
      await fresh();
      got = await taps([ELAN, ILITEK]);
      check('…and that one is not what a tap is waited for on', got === '/dev/input/event8', got);
      mutter.monitors = [[...ACER, { off: true }], PANEL, ['DP-3', 'TST', 'Third', '1']];
      await mutter.sends({ '/dev/input/event8': 'HDMI-1' });
      got = await asks([...BOTH, 'DP-3'], [ILITEK]);
      check('a screen turned off in the desktop\'s settings: not that one', got === JSON.stringify(['DP-3']), got);
      await mutter.sends({ '/dev/input/event8': 'eDP-1' });
      mutter.monitors = [CLOSED, PANEL];
      got = await asks(['eDP-1', 'HDMI-A-1'], [ILITEK]);
      check('a laptop closed, one screen on beside it: a touch cannot miss that', got === '[]', got);
      mutter.monitors = [CLOSED, ACER, PANEL];
      got = await asks(['eDP-1', ...BOTH], [ILITEK]);
      check('…and two: either of them, not the one that is off', got === JSON.stringify(BOTH), got);
      got = await asks(['eDP-1', ...BOTH], [ELAN]);
      check('…its own touchscreen, under the lid: none', got === '[]' && (await taps([ELAN])) === '', got);
      // Two of its own, and a touchscreen in each: mutter sends both to the first.
      mutter.monitors = [LAPTOP, ['eDP-2', 'BOE', '0x0d7a', '0x00000000', { builtIn: true }], ACER];
      await mutter.sends({ '/dev/input/event7': 'eDP-1', '/dev/input/event10': 'eDP-1' });
      got = await asks(['eDP-1', 'eDP-2', 'DP-2'], [ELAN, { ...ELAN, product: '2a16', devnode: '/dev/input/event10' }]);
      check('a laptop with two screens of its own: a touch may miss the second', got === JSON.stringify(['eDP-2', 'DP-2']), got);
      await mutter.sends({ '/dev/input/event8': 'eDP-1' });
      mutter.monitors = [ACER, PANEL];
      got = await asks(BOTH, [ELAN]);
      check('one not on USB, and no screen of the computer\'s own: either', got === JSON.stringify(BOTH), got);
      await mutter.sends({ '/dev/input/event8': 'DP-2', '/dev/input/event9': 'HDMI-1' });
      got = await asks(BOTH, [ILITEK, EGALAX]);
      check('two, each sent to a screen: a touch may miss either, one or the other\'s', got === JSON.stringify(BOTH), got);
      await fresh({ [KEY]: PANEL_VALUE });
      got = await asks(BOTH, [ILITEK, EGALAX]);
      check('…the one mapped: the other\'s alone, and only that one is waited for', got === JSON.stringify(['DP-2']) && (await taps([ILITEK, EGALAX])) === '/dev/input/event9', got);
      await mutter.sends({});
      got = await asks(BOTH, [ILITEK, EGALAX]);
      check('…and never the screen the mapped one is on, wherever the other\'s touches go', got === JSON.stringify(['DP-2']), got);
      await fresh();
      mutter.monitors = [ACER, ['HDMI-1', 'unknown', 'unknown', 'unknown']];
      got = await asks(BOTH, [ILITEK]);
      check('a screen no mapping can name: not that one', got === JSON.stringify(['DP-2']), got);
      mutter.monitors = [ACER, [...PANEL, { shows: 'DP-2' }]];
      got = await asks(BOTH, [ILITEK]);
      check('two screens that show one picture: a touch cannot miss it', got === '[]', got);
      mutter.monitors = [ACER, PANEL];
      const ran = calls().length;
      got = await asks(BOTH, []);
      check('none attached that no deck is paired with: none', got === '[]' && calls().length === ran, got);
      mutter.monitors = [PANEL];
      got = await asks(['HDMI-A-1'], [ILITEK]);
      check('a computer with one screen: a touch cannot miss it', got === '[]', got);
      mutter.monitors = [ACER, PANEL];
    }

    // ---- over the socket: what is refused, and how many of the model there are ----
    {
      const { createHandlers } = await import(path.join(REPO, 'dist/control/commands.js'));
      const attached = [];
      const asked = [];
      const handlers = createHandlers({ virtual: { screens: () => ({ screens: [], touchscreens: attached }), pair: async (...args) => (asked.push(args[2]), {}) } });
      const refusal = (cmd, args) => handlers[cmd](args, { onClose: () => undefined }).then(() => 'taken', (err) => err.code);
      const codes = [];
      for (const [cmd, args] of [
        ['virtual.pair', { output: 'DP-1', forPlaced: 'yes' }],
        ['virtual.mapTouch', { output: 'HDMI-A-1', touch: TOUCH }],
        ['virtual.mapTouch', { screen: '', output: 'HDMI-A-1', touch: TOUCH }],
        ['virtual.mapTouch', { screen: 'GRA-544b', output: 'HDMI-A-1', touch: { vendor: '222a' } }],
      ]) codes.push(await refusal(cmd, args));
      check('asked for the wrong way: refused, and nothing done', codes.every((c) => c === 'bad_request') && asked.length === 0, codes.join());
      await handlers['virtual.pair']({ output: 'DP-1', forPlaced: true }, { onClose: () => undefined });
      check('…for the decks placed there: said to be so', asked.join() === 'true', asked.join());
      const one = { ...TOUCH, physical: 'usb1' };
      const two = [one, { ...one, physical: 'usb2' }];
      for (const [what, there, want, first, last] of [
        ['two of the model attached: the first one\'s screen stays', two, ACER_VALUE, { path: 'usb1' }, { path: 'usb2' }],
        ['…the same one tapped again, by its port: the last tap says whose it is', two, PANEL_VALUE, { path: 'usb1' }, { path: 'usb1' }],
        ['…and by its serial, on whichever port', [{ ...one, serial: 'A' }, { ...two[1], serial: 'B' }], PANEL_VALUE, { serial: 'A', path: 'usb1' }, { serial: 'A', path: 'usb2' }],
        ['…a serial both of them say, as some makers write the same in each: the first one\'s stays', two.map((t) => ({ ...t, serial: 'A' })), ACER_VALUE, { serial: 'A' }, { serial: 'A' }],
        ['one, with two nodes of its own: the last tap says whose it is', [one, { ...one }], PANEL_VALUE, {}, {}],
      ]) {
        await fresh();
        attached.splice(0, Infinity, ...there);
        await handlers['virtual.mapTouch']({ screen: 'ACR-0afd', output: 'DP-2', touch: { ...TOUCH, ...first } });
        await handlers['virtual.mapTouch']({ screen: 'GRA-544b', output: 'HDMI-A-1', touch: { ...TOUCH, ...last } });
        check(what, db()[KEY] === want, `${db()[KEY]} ${JSON.stringify(record())}`);
        await map.releasePairing(map.screenOwner('ACR-0afd'));
        await map.releasePairing(map.screenOwner('GRA-544b'));
      }
    }

    // ---- a write that fails keeps nothing ----
    mutter.monitors = [ACER, PANEL];
    await fresh();
    process.env.FAKE_DCONF_FAIL = 'write';
    let threw = false;
    try {
      await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    } catch {
      threw = true;
    }
    delete process.env.FAKE_DCONF_FAIL;
    check('dconf refusing the write: an error, and no record of a write that never landed', threw && record() === null && !(KEY in db()));

    // ---- at start: a pairing that went while the daemon was not running ----
    await fresh({ [KEY]: "['X', 'Y', 'Z']" });
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH, Date.now());
    await new Promise((r) => setTimeout(r, 5));
    await map.settle(new Map([['GRA-544b', '222a:0001']]), Date.now());
    check('at start, a pairing still in the config is kept', db()[KEY] === PANEL_VALUE && record() !== null);
    await map.settle(new Map([['GRA-544b', '0eef:c000']]), Date.now());
    check('at start, a deck now paired with another model lets this one go', db()[KEY] === "['X', 'Y', 'Z']" && record() === null, JSON.stringify(db()));
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH, Date.now());
    check('…paired with this one again', db()[KEY] === PANEL_VALUE && record() !== null, JSON.stringify(db()));
    await new Promise((r) => setTimeout(r, 5));
    await map.settle(new Map(), Date.now());
    check('at start, a pairing gone from the config is put back', db()[KEY] === "['X', 'Y', 'Z']" && record() === null);

    // ---- uninstalling ----
    const OTHER2 = '/org/gnome/desktop/peripherals/touchscreens/0eef:c000/output';
    await fresh({ [KEY]: "['X', 'Y', 'Z']" });
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    await map.mapPairing(map.screenOwner('ACR-0afd'), 'DP-2', { vendor: '0eef', product: 'c000' });
    const lines = await map.restoreAll();
    check('uninstalling puts every mapping back as it was', db()[KEY] === "['X', 'Y', 'Z']" && !(OTHER2 in db()) && lines.length === 2, `${JSON.stringify(db())} ${lines.join(' | ')}`);
    check('…and the record is gone', record() === null && !existsSync(map.MAP_PATH));

    // ---- the uninstaller's way: the module run as a program ----
    await fresh();
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    const run = await runNode([path.join(REPO, 'dist/services/gnome-touch-map.js'), 'restore']);
    check('`node dist/services/gnome-touch-map.js restore` puts it back and says so', run.status === 0 && !(KEY in db()) && run.stdout.includes('put back as it was, unset'), `${run.status} ${run.stdout} ${run.stderr}`);
    const quiet = await runNode([path.join(REPO, 'dist/services/gnome-touch-map.js')]);
    check('…and does nothing without "restore"', quiet.status === 0 && quiet.stdout === '');

    // ---- a record that cannot be read is kept, and nothing changes ----
    await fresh({ [KEY]: PANEL_VALUE });
    await fs.mkdir(path.dirname(map.MAP_PATH), { recursive: true });
    await fs.writeFile(map.MAP_PATH, 'not json');
    let refused = false;
    try {
      await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    } catch {
      refused = true;
    }
    await map.settle(new Map(), Date.now());
    check('an unreadable record: pairing refuses to map, start changes nothing, and the file is kept', refused && readFileSync(map.MAP_PATH, 'utf8') === 'not json' && !calls().some((c) => c.startsWith('write') || c.startsWith('reset')), calls().join(' | '));
    await fs.rm(map.MAP_PATH, { force: true });

    // ---- a configuration read before a pairing was saved never undoes it ----
    await fresh({ [KEY]: "['X', 'Y', 'Z']" });
    // Saved now, after every config this suite has read so far; a config written half a second before it.
    const pairingSaved = Date.now();
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH, pairingSaved);
    await map.settle(new Map(), pairingSaved - 500);
    check('a configuration older than the pairing, without it: the pairing is kept', db()[KEY] === PANEL_VALUE && record() !== null, JSON.stringify(db()));
    await map.settle(new Map(), pairingSaved + 1);
    await new Promise((r) => setTimeout(r, 5));
    check('…one newer than the pairing, without it: put back', db()[KEY] === "['X', 'Y', 'Z']" && record() === null);

    // ---- a removal saved while the pairing's mapping waits (Codex, PR #27) ----
    // The pairing saved at savedAt; mutter slow to answer; meanwhile a config without it, written after, is read.
    await fresh({ [KEY]: "['X', 'Y', 'Z']" });
    mutter.delay = 600;
    let savedAt = Date.now() - 200;
    const pending = map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH, savedAt);
    await new Promise((r) => setTimeout(r, 100));
    await map.settle(new Map(), savedAt + 50);
    await pending;
    check('a removal saved while its pairing\'s mapping waits on mutter: put back, not left mapped', db()[KEY] === "['X', 'Y', 'Z']" && record() === null, `${db()[KEY]} ${JSON.stringify(record())}`);
    // The other order: the newer config is read before the mapping's turn comes at all.
    await fresh({ [KEY]: "['X', 'Y', 'Z']" });
    savedAt = Date.now() - 200;
    void map.settle(new Map(), savedAt + 50);
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH, savedAt);
    await map.settled();
    check('…and one read before the mapping\'s turn came: nothing written', db()[KEY] === "['X', 'Y', 'Z']" && record() === null, `${db()[KEY]} ${JSON.stringify(record())}`);
    mutter.delay = 0;

    // ---- the daemon itself, at start: a pairing removed while it was not running ----
    // On a scratch sysfs with nothing in it, and keys no real screen has: a test never hears this machine's devices.
    const { edid, fakeSysfs } = await import('./test/fake-sysfs.mjs');
    const sysfs = fakeSysfs(path.join(TMP, 'sys'));
    // A screen only the scratch sysfs has: the daemon finding it says which it read.
    await sysfs.plug('DP-7', 'connected', edid({ maker: 'TST', product: '0abc', numeric: 1, name: 'Scratch screen', widthMm: 200, heightMm: 100 }), ['800x480']);
    await fresh({ [KEY]: "['X', 'Y', 'Z']" });
    await map.mapPairing('TEST-1', 'HDMI-A-1', TOUCH);
    await map.mapPairing('HPN-9', 'DP-2', { vendor: '0eef', product: 'c000' });
    // A screen that had a deck placed on it, and one that still has.
    await map.mapPairing(map.screenOwner('TST-gone'), 'DP-2', { vendor: '0eef', product: 'c001' });
    await map.mapPairing(map.screenOwner('TST-still'), 'DP-2', { vendor: '0eef', product: 'c002' });
    const CONFIG_DIR = path.join(TMP, 'config');
    await fs.mkdir(CONFIG_DIR, { recursive: true });
    // TEST-1 still paired with its touchscreen; HPN-9's pairing is gone.
    await fs.writeFile(path.join(CONFIG_DIR, 'config.json'), JSON.stringify({ version: 2, profiles: { main: { layouts: {} } }, decks: { 'TEST-1': { virtual: { output: 'HDMI-A-1', touch: { vendor: '222a', product: '0001' } } }, 'deck-1': { virtual: { output: 'DP-2', place: { screen: 'TST-still', corner: 'top-left', offset: { x: 0, y: 0 }, size: { width: 100, height: 100 } } } } } }));
    const daemon = spawn(process.execPath, ['--import', path.join(REPO, 'scripts/test/no-decks.mjs'), path.join(REPO, 'dist/index.js')], {
      env: { ...process.env, DECKHAND_CONFIG_DIR: CONFIG_DIR, DECKHAND_SOCKET: path.join(TMP, 'deckhand.sock'), DECKHAND_INPUT_BIN: path.join(REPO, 'scripts/test/fake-input-helper.mjs'), DECKHAND_UDEVADM: path.join(REPO, 'scripts/test/fake-udevadm.mjs'), DECKHAND_PANEL_BIN: path.join(REPO, 'scripts/test/fake-panel.mjs'), DECKHAND_DRM_DIR: sysfs.drm, DECKHAND_INPUT_DIR: sysfs.input, DECKHAND_UDEV_DATA_DIR: sysfs.udev, DECKHAND_DEV_INPUT_DIR: sysfs.dev },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let daemonLog = '';
    daemon.stdout.on('data', (d) => (daemonLog += d));
    daemon.stderr.on('data', (d) => (daemonLog += d));
    const OTHER3 = '/org/gnome/desktop/peripherals/touchscreens/0eef:c000/output';
    const end = Date.now() + 15000;
    // Put back, and said: the line comes after the write, so both are waited for before the daemon is stopped.
    while (Date.now() < end && (OTHER3 in db() || !/put back as it was before pairing/.test(daemonLog))) await new Promise((r) => setTimeout(r, 50));
    const stopDaemon = async () => {
      daemon.kill('SIGTERM');
      await new Promise((r) => (daemon.exitCode !== null ? r() : daemon.once('exit', r)));
    };
    check('the daemon at start puts back a mapping whose pairing went while it was not running', !(OTHER3 in db()) && /put back as it was before pairing/.test(daemonLog), `exit ${daemon.exitCode} ${daemon.signalCode}; its log: ${daemonLog.trim().split('\n').slice(-12).join(' | ')}`);
    const [GONE, STILL] = ['c001', 'c002'].map((m) => `/org/gnome/desktop/peripherals/touchscreens/0eef:${m}/output`);
    const goneEnd = Date.now() + 5000;
    while (Date.now() < goneEnd && GONE in db()) await new Promise((r) => setTimeout(r, 50));
    check('…and that of a screen with no deck placed on it any more, and not of one that has', !(GONE in db()) && STILL in db(), JSON.stringify(db()));
    check('…and keeps the one still paired', db()[KEY] === PANEL_VALUE && record()?.touchscreens['222a:0001']?.writer === 'TEST-1', JSON.stringify(record()));
    const seen = await new Promise((resolve) => {
      const client = net.connect(path.join(TMP, 'deckhand.sock'), () => client.write(JSON.stringify({ id: 1, cmd: 'screens' }) + '\n'));
      let text = '';
      client.on('data', (d) => (text += d));
      client.on('error', () => resolve(null));
      setTimeout(() => { client.destroy(); try { resolve(JSON.parse(text.split('\n')[0]).result.screens.map((x) => x.connector)); } catch { resolve(null); } }, 1500);
    });
    check('…and read the scratch sysfs, not this machine\'s screens', JSON.stringify(seen) === JSON.stringify(['DP-7']), JSON.stringify(seen));
    // A configuration replaced while it runs (an import, a restore, a hand edit) without TEST-1: put back at the reload.
    await fs.writeFile(path.join(CONFIG_DIR, 'config.json.tmp'), JSON.stringify({ version: 2, profiles: { main: { layouts: {} } } }));
    await fs.rename(path.join(CONFIG_DIR, 'config.json.tmp'), path.join(CONFIG_DIR, 'config.json'));
    const reloadEnd = Date.now() + 10000;
    while (Date.now() < reloadEnd && (db()[KEY] !== "['X', 'Y', 'Z']" || record() !== null)) await new Promise((r) => setTimeout(r, 50));
    check('a configuration replaced without the pairing, while the daemon runs: put back at the reload', db()[KEY] === "['X', 'Y', 'Z']" && record() === null, `${db()[KEY]} ${JSON.stringify(record())}`);
    await stopDaemon();
    await map.releasePairing('TEST-1');

    // ---- the bus closes while mutter is being asked, and a mutter that never answers ----
    {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-touchmap-close-'));
      await fs.writeFile(path.join(dir, 'bus.conf'), readFileSync(path.join(TMP, 'bus.conf'), 'utf8').replace(`unix:dir=${TMP}`, `unix:dir=${dir}`));
      const [closingAddress, closingPid] = execFileSync('dbus-daemon', ['--config-file', path.join(dir, 'bus.conf'), '--fork', '--print-address=1', '--print-pid=1']).toString().trim().split('\n');
      const stuck = await startFakeMutter(closingAddress, [ACER, PANEL]);
      stuck.hang = true;
      await fresh();
      process.env.DBUS_SESSION_BUS_ADDRESS = closingAddress;
      const asked = map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
      const within = (promise, ms) => Promise.race([promise.then((r) => ({ done: r }), (e) => ({ done: e })), new Promise((r) => setTimeout(() => r(null), ms))]);
      await new Promise((r) => setTimeout(r, 300));
      // The broker shuts every socket: a clean close, not an error.
      process.kill(Number(closingPid));
      const ended = await within(asked, 3000);
      check('the bus closing while mutter is asked ends the ask: nothing written, and the queue goes on', ended !== null && ended.done?.mapped === false && !(KEY in db()), JSON.stringify(ended));
      process.env.DBUS_SESSION_BUS_ADDRESS = busAddress;
      const next = await within(map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH), 3000);
      check('…and the next pairing is not stuck behind it', next !== null && next.done?.mapped === true, JSON.stringify(next));
      await map.releasePairing('GRA-544b');
      await stuck.stop().catch(() => undefined);
      await fs.rm(dir, { recursive: true, force: true });
      // A mutter that never answers, on a bus that stays: the ask has a deadline of its own.
      mutter.hang = true;
      await fresh();
      const started = Date.now();
      const late = await within(map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH), 15000);
      check('a mutter that never answers: the ask gives up by its deadline, writing nothing', late !== null && late.done?.mapped === false && !(KEY in db()) && Date.now() - started < 12000, `${JSON.stringify(late)} after ${Date.now() - started} ms`);
      mutter.hang = false;
    }

    // ---- mutter goes away ----    // ---- mutter goes away ----
    await fresh();
    await map.mapPairing('GRA-544b', 'HDMI-A-1', TOUCH);
    await mutter.stop();
    await fs.rm(LOG, { force: true });
    await map.releasePairing('GRA-544b');
    check('mutter gone: removing the pairing changes nothing and runs no dconf', calls().length === 0 && db()[KEY] === PANEL_VALUE && record() !== null);
  } finally {
    await mutter.stop().catch(() => undefined);
  }
} finally {
  try {
    process.kill(Number(busPid));
  } catch {
    /* gone */
  }
  await fs.rm(TMP, { recursive: true, force: true });
}

console.log(failures ? `gnome-touch-map: ${failures} FAILED` : 'gnome-touch-map: all passed');
process.exit(failures ? 1 : 0);
