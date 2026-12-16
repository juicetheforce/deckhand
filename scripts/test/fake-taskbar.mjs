/**
 * A taskbar in a headless compositor: a plain strip along one edge of its
 * first screen that other windows have to leave free. Its colour needs no
 * memory shared (wp_single_pixel_buffer), so it is a few requests.
 *
 *   const bar = await fakeTaskbar(path.join(XDG_RUNTIME_DIR, socket), 'top', 40);
 *   bar.close();
 */
import { i32, string, u32, waylandWire } from './wayland-wire.mjs';

const EDGES = { top: 1, bottom: 2, left: 4, right: 8 };

export async function fakeTaskbar(socketPath, edge, thick) {
  const wire = await waylandWire(socketPath);
  const compositor = wire.bind('wl_compositor', 4);
  const shell = wire.bind('zwlr_layer_shell_v1', 1);
  const pixels = wire.bind('wp_single_pixel_buffer_manager_v1', 1);
  const viewporter = wire.bind('wp_viewporter', 1);
  if (!shell || !pixels || !viewporter) throw new Error('this compositor cannot show a taskbar of a test');
  const [surface, layer, buffer, viewport] = [wire.id(), wire.id(), wire.id(), wire.id()];
  wire.send(compositor, 0, u32(surface));
  wire.send(shell, 0, u32(layer), u32(surface), u32(0), u32(2), string('test-taskbar'));
  const upright = edge === 'left' || edge === 'right';
  // Along its edge, from corner to corner.
  wire.send(layer, 1, u32(upright ? 1 | 2 | EDGES[edge] : 4 | 8 | EDGES[edge]));
  wire.send(layer, 0, u32(upright ? thick : 0), u32(upright ? 0 : thick));
  wire.send(layer, 2, i32(thick));
  const size = new Promise((resolve) =>
    wire.on(layer, (opcode, body) => {
      if (opcode !== 0) return;
      wire.send(layer, 6, u32(body.readUInt32LE(0)));
      resolve([body.readUInt32LE(4), body.readUInt32LE(8)]);
    }),
  );
  wire.send(surface, 6);
  const [w, h] = await size;
  const full = 0xffffffff;
  wire.send(pixels, 1, u32(buffer), u32(0x40404040), u32(0x40404040), u32(0x40404040), u32(full));
  wire.send(viewporter, 1, u32(viewport), u32(surface));
  wire.send(viewport, 2, i32(w), i32(h));
  wire.send(surface, 1, u32(buffer), i32(0), i32(0));
  wire.send(surface, 2, i32(0), i32(0), i32(w), i32(h));
  wire.send(surface, 6);
  await wire.settled();
  return wire;
}
