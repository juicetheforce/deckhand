/**
 * A fake mutter: org.gnome.Mutter.DisplayConfig on a private bus standing in
 * for the session bus, with what src/services/gnome-touch-map.ts asks —
 * GetCurrentState's monitors, each `(connector, vendor, product, serial)` as
 * mutter names them (measured on GNOME 50.1: `HDMI-1`, `GRA`, `HD Display`,
 * `0x00000000` for the 10.3" panel; `DP-2`, `ACR`, `KA272U`, its serial for
 * the Acer). Modes and logical monitors are left empty, and so are properties
 * but for those a monitor is given a fifth value of: { builtIn, widthMm, heightMm }.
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
    const monitors = this.state.monitors.map(([connector, vendor, product, serial, more]) => [
      [connector, vendor, product, serial],
      [],
      more ? { 'is-builtin': new dbus.Variant('b', more.builtIn ?? false), 'width-mm': new dbus.Variant('i', more.widthMm ?? 0), 'height-mm': new dbus.Variant('i', more.heightMm ?? 0) } : {},
    ]);
    // `delay` ms: answers late, as a busy mutter does.
    if (this.state.delay) return new Promise((resolve) => setTimeout(() => resolve([1, monitors, [], {}]), this.state.delay));
    return [1, monitors, [], {}];
  }
}
DisplayConfig.configureMembers({
  methods: { GetCurrentState: { inSignature: '', outSignature: 'ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv}' } },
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
