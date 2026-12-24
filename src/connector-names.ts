/**
 * A screen's connector as GNOME's mutter names it, from the kernel's name.
 *
 * Deckhand names a connector as the kernel does (`/sys/class/drm`:
 * `card1-HDMI-A-1` is `HDMI-A-1`), in the config, the daemon and the socket.
 * KWin tells its clients the same names. Mutter does not for three kinds of
 * connector, to Wayland and X11 clients and on D-Bus alike: `HDMI-A-1` is
 * `HDMI-1`, `Unknown-1` is `None-1`, `Writeback-1` is `WRITEBACK-1`
 * (mutter 50.1's `meta_connector_type_get_name` against the kernel's
 * `drm_connector_enum_list`, both read; `HDMI-1` measured on GNOME 50.1).
 *
 * Only what talks to mutter in its own words uses this: the display helper,
 * which looks its output up by name (`panel/output-name.c`, the same table),
 * and the touchscreen mapping written on GNOME
 * (`src/services/gnome-touch-map.ts`). Nothing above them learns a desktop's
 * spelling. Import-free, so a test can read it.
 */

/** The kernel's prefix, and mutter's for the same kind of connector: only those that differ. */
export const MUTTER_PREFIXES: ReadonlyArray<readonly [kernel: string, mutter: string]> = [
  ['HDMI-A-', 'HDMI-'],
  ['Unknown-', 'None-'],
  ['Writeback-', 'WRITEBACK-'],
];

/** Mutter's name for the kernel's connector `kernel`, or the same name where they agree. */
export function mutterConnector(kernel: string): string {
  for (const [from, to] of MUTTER_PREFIXES) {
    if (kernel.startsWith(from) && kernel.length > from.length) return to + kernel.slice(from.length);
  }
  return kernel;
}
