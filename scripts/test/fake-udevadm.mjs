#!/usr/bin/env node
/**
 * udevadm for tests (DECKHAND_UDEVADM; src/services/hotplug.ts): `monitor`
 * stays up and says nothing, so a test never hears this machine's real device
 * events — a USB device plugged or unplugged during a run, or the GPU's drm
 * change events every few seconds, made checks counting rescans fail by
 * timing alone. FAKE_UDEVADM_LOG, if set, gets one line per start: the
 * arguments. FAKE_UDEVADM_SAYS, if set, is a file a test adds events to, which
 * `monitor` then says: "add /devices/…/event15 (input)", a line each. Anything
 * but `monitor` exits 0 and prints nothing.
 */
import fs from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FAKE_UDEVADM_LOG) fs.appendFileSync(process.env.FAKE_UDEVADM_LOG, args.join(' ') + '\n');
if (args[0] !== 'monitor') process.exit(0);
// Up until stopped, as the real monitor is; silent. A test that just exits
// leaves it behind, so it goes when the one that started it has gone.
const parent = process.ppid;
setInterval(() => { if (process.ppid !== parent) process.exit(0); }, 500);
const says = process.env.FAKE_UDEVADM_SAYS;
if (says) {
  const added = () => (fs.existsSync(says) ? fs.readFileSync(says, 'utf8') : '');
  let said = added().length;
  setInterval(() => {
    const text = added();
    const whole = text.slice(said, text.lastIndexOf('\n') + 1);
    said += whole.length;
    for (const line of whole.split('\n').filter(Boolean)) console.log(`UDEV  [1.0] ${line}`);
  }, 50);
}
