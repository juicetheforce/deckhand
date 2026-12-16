/**
 * A Wayland client in a few lines, for tests: what a compositor offers, bound
 * by name, requests sent and events heard as bytes. No file descriptors, which
 * Node cannot pass.
 */
import net from 'node:net';

export const u32 = (v) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0);
  return b;
};
export const i32 = (v) => {
  const b = Buffer.alloc(4);
  b.writeInt32LE(v);
  return b;
};
export const fixed = (v) => i32(Math.round(v * 256));
export const string = (s) => {
  const bytes = Buffer.from(s + '\0');
  return Buffer.concat([u32(bytes.length), bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
};

export async function waylandWire(socketPath) {
  const conn = net.connect(socketPath);
  await new Promise((resolve, reject) => conn.once('connect', resolve).once('error', reject));
  let nextId = 2;
  const heard = new Map();
  const wire = {
    id: () => nextId++,
    send(object, opcode, ...args) {
      const body = Buffer.concat(args);
      conn.write(Buffer.concat([u32(object), u32(((8 + body.length) << 16) | opcode), body]));
    },
    /** What an object says: (opcode, its arguments). */
    on: (object, fn) => void heard.set(object, fn),
    /** Everything sent so far has been dealt with. */
    async settled() {
      const callback = wire.id();
      const done = new Promise((resolve) => wire.on(callback, resolve));
      wire.send(1, 0, u32(callback));
      await done;
    },
    /** One of what the compositor offers, at most at this version; null when it is not offered. */
    bind(name, version) {
      const found = globals.find((g) => g.interface === name);
      if (!found) return null;
      const id = wire.id();
      wire.send(registry, 0, u32(found.name), string(name), u32(Math.min(found.version, version)), u32(id));
      return id;
    },
    close: () => conn.destroy(),
  };
  const globals = [];
  const registry = wire.id();
  wire.on(registry, (opcode, body) => {
    if (opcode !== 0) return;
    const length = body.readUInt32LE(4);
    globals.push({ name: body.readUInt32LE(0), interface: body.subarray(8, 8 + length - 1).toString(), version: body.readUInt32LE(8 + Math.ceil(length / 4) * 4) });
  });
  let data = Buffer.alloc(0);
  conn.on('data', (chunk) => {
    data = Buffer.concat([data, chunk]);
    while (data.length >= 8) {
      const size = data.readUInt32LE(4) >>> 16;
      if (data.length < size) break;
      heard.get(data.readUInt32LE(0))?.(data.readUInt32LE(4) & 0xffff, data.subarray(8, size));
      data = data.subarray(size);
    }
  });
  wire.send(1, 1, u32(registry));
  await wire.settled();
  return wire;
}
