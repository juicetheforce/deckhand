/**
 * A mouse and a finger that exist only in a headless KWin: its own
 * fake-input protocol (org_kde_kwin_fake_input), spoken over its Wayland
 * socket in a few requests, so a test presses a placed deck as the desktop
 * does. KWin allows it with KWIN_WAYLAND_NO_PERMISSION_CHECKS=1, which only
 * the tests set. Positions are the desktop's own units.
 *
 *   const pointer = await fakePointer(path.join(XDG_RUNTIME_DIR, socket));
 *   await pointer.move(x, y); await pointer.down(); await pointer.up();
 *   await pointer.click(x, y); await pointer.tap(x, y); await pointer.wheel(15);
 *   await pointer.touch(1, x, y); await pointer.drag(1, x, y); await pointer.lift(1);   several fingers, by id
 *   await pointer.key(code, true); await pointer.key(code, false);
 *   pointer.close();
 */
import { fixed, string, u32, waylandWire } from './wayland-wire.mjs';

const LEFT = 0x110;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function fakePointer(socketPath) {
  const wire = await waylandWire(socketPath);
  const input = wire.bind('org_kde_kwin_fake_input', 4);
  if (!input) throw new Error('this KWin offers no fake input');
  wire.send(input, 0, string('deckhand test'), string('a test of a deck on a screen'));
  const go = async (opcode, ...args) => {
    wire.send(input, opcode, ...args);
    await pause(15);
  };
  const pointer = {
    move: (x, y) => go(9, fixed(x), fixed(y)),
    down: (button = LEFT) => go(2, u32(button), u32(1)),
    up: (button = LEFT) => go(2, u32(button), u32(0)),
    async click(x, y, button = LEFT) {
      await pointer.move(x, y);
      await pointer.down(button);
      await pointer.up(button);
      await pause(60);
    },
    /** The wheel, as a touchpad's distance: 15 is a notch, down above 0. */
    wheel: (distance) => go(3, u32(0), fixed(distance)),
    async touch(id, x, y) {
      await go(4, u32(id), fixed(x), fixed(y));
      await go(8);
    },
    async drag(id, x, y) {
      await go(5, u32(id), fixed(x), fixed(y));
      await go(8);
    },
    async lift(id) {
      await go(6, u32(id));
      await go(8);
    },
    async tap(x, y, id = 1) {
      await pointer.touch(id, x, y);
      await pause(40);
      await pointer.lift(id);
      await pause(60);
    },
    /** A key by Linux's own number for it: KEY_ESC is 1. */
    key: (code, down) => go(10, u32(code), u32(down ? 1 : 0)),
    close: () => wire.close(),
  };
  return pointer;
}
