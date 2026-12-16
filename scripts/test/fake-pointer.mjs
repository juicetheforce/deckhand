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
 *   pointer.close();
 */
import net from 'node:net';

const LEFT = 0x110;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function fakePointer(socketPath) {
  const conn = net.connect(socketPath);
  await new Promise((resolve, reject) => conn.once('connect', resolve).once('error', reject));
  let nextId = 2;
  const u32 = (v) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0);
    return b;
  };
  const string = (s) => {
    const bytes = Buffer.from(s + '\0');
    return Buffer.concat([u32(bytes.length), bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
  };
  const send = (object, opcode, ...args) => {
    const body = Buffer.concat(args);
    conn.write(Buffer.concat([u32(object), u32(((8 + body.length) << 16) | opcode), body]));
  };
  // The registry names the globals; a callback done means all of them have been.
  const registry = nextId++;
  const synced = nextId++;
  const globals = [];
  let done;
  const listed = new Promise((resolve) => (done = resolve));
  let data = Buffer.alloc(0);
  conn.on('data', (chunk) => {
    data = Buffer.concat([data, chunk]);
    while (data.length >= 8) {
      const object = data.readUInt32LE(0);
      const size = data.readUInt32LE(4) >>> 16;
      if (data.length < size) break;
      const opcode = data.readUInt32LE(4) & 0xffff;
      const body = data.subarray(8, size);
      if (object === registry && opcode === 0) {
        const length = body.readUInt32LE(4);
        globals.push({ name: body.readUInt32LE(0), interface: body.subarray(8, 8 + length - 1).toString(), version: body.readUInt32LE(8 + Math.ceil(length / 4) * 4) });
      }
      if (object === synced) done();
      data = data.subarray(size);
    }
  });
  send(1, 1, u32(registry));
  send(1, 0, u32(synced));
  await listed;
  const found = globals.find((g) => g.interface === 'org_kde_kwin_fake_input');
  if (!found) throw new Error('this KWin offers no fake input');
  const input = nextId++;
  send(registry, 0, u32(found.name), string(found.interface), u32(Math.min(found.version, 4)), u32(input));
  send(input, 0, string('deckhand test'), string('a test of a deck on a screen'));
  const fixed = (v) => {
    const b = Buffer.alloc(4);
    b.writeInt32LE(Math.round(v * 256));
    return b;
  };
  const go = async (opcode, ...args) => {
    send(input, opcode, ...args);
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
    async tap(x, y) {
      await go(4, u32(1), fixed(x), fixed(y));
      await go(8);
      await pause(40);
      await go(6, u32(1));
      await go(8);
      await pause(60);
    },
    close: () => conn.destroy(),
  };
  return pointer;
}
