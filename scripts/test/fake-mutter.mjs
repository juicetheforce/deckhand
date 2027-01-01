/**
 * A fake mutter: org.gnome.Mutter.DisplayConfig on a private bus standing in
 * for the session bus, with what src/services/gnome-touch-map.ts asks —
 * GetCurrentState's monitors, each `(connector, vendor, product, serial)` as
 * mutter names them (measured on GNOME 50.1: `HDMI-1`, `GRA`, `HD Display`,
 * `0x00000000` for the 10.3" panel; `DP-2`, `ACR`, `KA272U`, its serial for
 * the Acer). Modes are left empty. A fifth value, { builtIn, off, shows }, says more of a
 * monitor, where mutter does: whether it is the computer's own among its properties,
 * and whether it is on by its being in a logical monitor, one beside the other here, or
 * in that of the one whose picture it shows as well.
 * And org.gnome.Mutter.InputMapping's GetDeviceMapping, which says where a
 * touchscreen's touches go now: a screen's place, or an error for no one screen (both
 * measured, GNOME 50.1).
 *
 *   const mutter = await startFakeMutter(busAddress, [['HDMI-1', 'GRA', 'HD Display', '0x00000000']]);
 *   mutter.monitors = [...]      // what the next GetCurrentState says
 *   mutter.calls                 // ['GetCurrentState', …]
 *   await mutter.sends({ '/dev/input/event8': 'HDMI-1' })   // where touches go now; one not named: to no one screen
 *   await mutter.sends(null)     // it cannot say: no InputMapping on the bus
 *   mutter.hang = true           // GetCurrentState never answers
 *   mutter.delay = 500           // …answers 500 ms late
 *   await mutter.stop();         // the name goes away: not GNOME any more
 */
import dbus from 'dbus-next';

const { Interface } = dbus.interface;
const NAME = 'org.gnome.Mutter.DisplayConfig';
const MAPPING = 'org.gnome.Mutter.InputMapping';
/** The logical monitors: those that are on, one beside the other. */
const onNow = ({ monitors }) =>
  monitors
    .filter(([, , , , more]) => !more?.off && !more?.shows)
    .map(([connector, vendor, product, serial], i) => [i * 1920, 0, 1, 0, i === 0, [[connector, vendor, product, serial], ...monitors.filter(([, , , , more]) => more?.shows === connector).map((m) => m.slice(0, 4))], {}]);

class DisplayConfig extends Interface {
  constructor(state) {
    super(NAME);
    this.state = state;
  }
  GetCurrentState() {
    this.state.calls.push('GetCurrentState');
    // `hang`: never answers, as a mutter that is stuck, or a bus closed while it is asked.
    if (this.state.hang) return new Promise(() => undefined);
    const monitors = this.state.monitors.map(([connector, vendor, product, serial, more]) => [[connector, vendor, product, serial], [], { 'is-builtin': new dbus.Variant('b', more?.builtIn ?? false) }]);
    const on = onNow(this.state);
    // `delay` ms: answers late, as a busy mutter does.
    if (this.state.delay) return new Promise((resolve) => setTimeout(() => resolve([1, monitors, on, {}]), this.state.delay));
    return [1, monitors, on, {}];
  }
}
DisplayConfig.configureMembers({
  methods: {
    GetCurrentState: { inSignature: '', outSignature: 'ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv}' },
  },
});

class InputMapping extends Interface {
  constructor(state) {
    super(MAPPING);
    this.state = state;
  }
  GetDeviceMapping(node) {
    this.state.calls.push(`GetDeviceMapping ${node}`);
    const to = onNow(this.state).find(([, , , , , [[connector]]]) => connector === this.state.sends[node]);
    if (!to) throw new dbus.DBusError('org.gtk.GDBus.UnmappedGError.Quark._g_2dio_2derror_2dquark.Code1', 'Device is not mapped to any output');
    return [to[0], to[1], 1920, 1080];
  }
}
InputMapping.configureMembers({ methods: { GetDeviceMapping: { inSignature: 'o', outSignature: '(iiii)' } } });

export async function startFakeMutter(busAddress, monitors) {
  const bus = dbus.sessionBus({ busAddress });
  const state = { monitors, calls: [], hang: false, delay: 0, sends: {} };
  bus.export('/org/gnome/Mutter/DisplayConfig', new DisplayConfig(state));
  bus.export('/org/gnome/Mutter/InputMapping', new InputMapping(state));
  await bus.requestName(NAME, 0);
  await bus.requestName(MAPPING, 0);
  return {
    get calls() {
      return state.calls;
    },
    get monitors() {
      return state.monitors;
    },
    set monitors(next) {
      state.monitors = next;
    },
    async sends(to) {
      if ((to === null) !== (state.sends === null)) await (to === null ? bus.releaseName(MAPPING) : bus.requestName(MAPPING, 0));
      state.sends = to;
    },
    set hang(value) {
      state.hang = value;
    },
    set delay(ms) {
      state.delay = ms;
    },
    async stop() {
      await bus.releaseName(NAME);
      if (state.sends !== null) await bus.releaseName(MAPPING);
      bus.disconnect();
    },
  };
}
