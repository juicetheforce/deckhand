/**
 * A fake mutter: org.gnome.Mutter.DisplayConfig on a private bus standing in
 * for the session bus, with what src/services/gnome-touch-map.ts asks —
 * GetCurrentState's monitors, each `(connector, vendor, product, serial)` as
 * mutter names them (measured on GNOME 50.1: `HDMI-1`, `GRA`, `HD Display`,
 * `0x00000000` for the 10.3" panel; `DP-2`, `ACR`, `KA272U`, its serial for
 * the Acer). Modes are left empty. A fifth value, { builtIn, widthMm, heightMm, off },
 * says more of a monitor, where mutter 50.1 does: whether it is the computer's own
 * among its properties, whether it is on by its being in a logical monitor, and its
 * size by GetResources alone, though the interface's own description promises it of
 * both (measured).
 *
 *   const mutter = await startFakeMutter(busAddress, [['HDMI-1', 'GRA', 'HD Display', '0x00000000']]);
 *   mutter.monitors = [...]      // what the next GetCurrentState says
 *   mutter.calls                 // ['GetCurrentState', …]
 *   mutter.hang = true           // GetCurrentState never answers
 *   mutter.delay = 500           // …answers 500 ms late
 *   await mutter.stop();         // the name goes away: not GNOME any more
 */
import dbus from 'dbus-next';

const { Interface } = dbus.interface;
const NAME = 'org.gnome.Mutter.DisplayConfig';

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
    const on = this.state.monitors.filter(([, , , , more]) => !more?.off).map(([connector, vendor, product, serial], i) => [i * 1920, 0, 1, 0, i === 0, [[connector, vendor, product, serial]], {}]);
    // `delay` ms: answers late, as a busy mutter does.
    if (this.state.delay) return new Promise((resolve) => setTimeout(() => resolve([1, monitors, on, {}]), this.state.delay));
    return [1, monitors, on, {}];
  }
  GetResources() {
    this.state.calls.push('GetResources');
    const outputs = this.state.monitors.map(([connector, , , , more], i) => [i, 0n, 0, [0], connector, [0], [], { 'width-mm': new dbus.Variant('i', more?.widthMm ?? 0), 'height-mm': new dbus.Variant('i', more?.heightMm ?? 0) }]);
    return [1, [], outputs, [], 16384, 16384];
  }
}
DisplayConfig.configureMembers({
  methods: {
    GetCurrentState: { inSignature: '', outSignature: 'ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv}' },
    GetResources: { inSignature: '', outSignature: 'ua(uxiiiiiuaua{sv})a(uxiausauaua{sv})a(uxuudu)ii' },
  },
});

export async function startFakeMutter(busAddress, monitors) {
  const bus = dbus.sessionBus({ busAddress });
  const state = { monitors, calls: [], hang: false, delay: 0 };
  bus.export('/org/gnome/Mutter/DisplayConfig', new DisplayConfig(state));
  await bus.requestName(NAME, 0);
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
    set hang(value) {
      state.hang = value;
    },
    set delay(ms) {
      state.delay = ms;
    },
    async stop() {
      await bus.releaseName(NAME);
      bus.disconnect();
    },
  };
}
