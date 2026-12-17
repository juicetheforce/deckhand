/**
 * The rules of placing a deck (src/placing.ts): where a point on one screen is
 * on the next, staying clear of the edges and going to them, the corner a deck
 * is kept from, what a resize keeps, and a grid made again for another size.
 * Pure: no helper and no compositor (scripts/smoke-placing.mjs has those).
 *
 *   npm run build:ts && node scripts/smoke-placing-rules.mjs
 */
import path from 'node:path';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const { against, areaFor, boxOf, deskAt, drawnOut, fingerReach, HANDLE_REACH, HANDLES, inRoomOf, keepsOf, kept, KEY_SIDE, MIN_AREA, moved, onDesktop, pick, placeFrom, relisted, remakeGrid, resized, roomStart, shrunk } = await import(path.join(REPO, 'dist/placing.js'));
const { frameOf } = await import(path.join(REPO, 'dist/deck-place.js'));
const { gridArea, gridFor, gridIn, makePanel } = await import(path.join(REPO, 'dist/panel-presets.js'));

let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail !== '' ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const grid = (columns, rows, key = 72) => {
  const gap = Math.round((key * 0.12) / 0.88);
  return { size: { width: columns * (key + gap) - gap, height: rows * (key + gap) - gap }, preset: 'custom', controls: Array.from({ length: columns * rows }, (_, i) => ({ id: `k${i + 1}`, x: (i % columns) * (key + gap), y: Math.floor(i / columns) * (key + gap), w: key, h: key })) };
};
// A laptop's own screen at 125% with a taskbar along its bottom, a monitor up and to the right of it with one along its top, and a gap between them.
const laptop = { connector: 'eDP-1', screen: { x: 0, y: 1080, w: 2048, h: 1280 }, room: { w: 2048, h: 1236 }, start: { x: 0, y: 0 } };
const monitor = { connector: 'DP-1', screen: { x: 2060, y: 560, w: 2560, h: 1080 }, room: { w: 2560, h: 1050 }, start: { x: 0, y: 30 } };
const frame = frameOf(undefined);

console.log('screens');
check('a point in one room is the same point of the desktop in the next', same(inRoomOf(monitor, onDesktop(laptop, { x: 2100, y: 100 })), { x: 40, y: 590 }), inRoomOf(monitor, onDesktop(laptop, { x: 2100, y: 100 })));
check('the screen a point is on; in a gap, or off them all, the nearest', deskAt([laptop, monitor], { x: 100, y: 1200 }) === laptop && deskAt([laptop, monitor], { x: 2300, y: 700 }) === monitor && deskAt([laptop, monitor], { x: 2050, y: 1300 }) === laptop && deskAt([laptop, monitor], { x: 2058, y: 1300 }) === monitor && deskAt([laptop, monitor], { x: 9999, y: 0 }) === monitor);
check('a taskbar at the top: the room starts below it, a hand\'s wobble forgiven', same(roomStart(monitor, { x: 300.4, y: 331.5 }, { x: 300, y: 300 }), { x: 0, y: 30 }));
check('…at the bottom: it starts at the screen\'s top', same(roomStart(laptop, { x: 300, y: 300 }, { x: 300, y: 301 }), { x: 0, y: 0 }));
check('…one at each: where it was seen', roomStart({ screen: { x: 0, y: 0, w: 100, h: 1000 }, room: { w: 100, h: 900 } }, { x: 0, y: 340 }, { x: 0, y: 300 }).y === 40);

console.log('a place and its box');
const place = { screen: 'A', corner: 'bottom-right', offset: { x: 24, y: 24 }, size: { width: 482, height: 154 } };
const box = boxOf(place, frame, laptop.room);
check('from the bottom right: its outside, 24 in from the room\'s edges', same(box, { x: 2048 - 24 - 506, y: 1236 - 24 - 178, w: 506, h: 178 }), box);
check('…and back to the same place', same(placeFrom(box, frame, laptop.room), { corner: place.corner, offset: place.offset, size: place.size }), placeFrom(box, frame, laptop.room));
for (const [corner, at] of [['top-left', { x: 10, y: 20 }], ['top-right', { x: 1400, y: 20 }], ['bottom-left', { x: 10, y: 900 }], ['bottom-right', { x: 1400, y: 900 }]]) {
  const p = placeFrom({ ...box, ...at }, frame, laptop.room);
  check(`kept from the corner its middle is nearest: ${corner}`, p.corner === corner && same(boxOf({ ...place, ...p }, frame, laptop.room), { ...box, ...at }), p);
}
check('a place past the room\'s edge is brought inside it', same(boxOf({ ...place, offset: { x: 4000, y: 0 } }, frame, laptop.room), { x: 0, y: 1236 - 178, w: 506, h: 178 }));

console.log('moving');
check('an edge within 12 goes to the room\'s', same(moved({ ...box, x: 11, y: 1236 - 178 - 12 }, laptop.room), { ...box, x: 0, y: 1236 - 178 }));
check('…one further away stays where it is', same(moved({ ...box, x: 13, y: 500 }, laptop.room), { ...box, x: 13, y: 500 }));
check('never past the edge, nor over the taskbar', same(moved({ ...box, x: -300, y: 5000 }, laptop.room), { ...box, x: 0, y: 1236 - 178 }));
check('which edges it is against', same(against({ ...box, x: 0, y: 1236 - 178 }, laptop.room), { left: true, top: false, right: false, bottom: true }));

console.log('resizing a grid');
const keeps = keepsOf(grid(6, 2));
check('a grid keeps its rows and its columns', keeps.columns === 6 && keeps.rows === 2 && keeps.key === 72 && same(areaFor(keeps, 72), { width: 482, height: 154 }), keeps);
const middle = { x: 700, y: 500, w: 506, h: 178 };
const right = (n) => resized(middle, { x: 1, y: 0 }, { x: middle.x + n, y: 0 }, keeps, frame, laptop.room);
check('its right edge dragged out: larger square keys, the left and top where they were', right(800).w > 506 && right(800).x === middle.x && right(800).y === middle.y && right(800).w <= 800, right(800));
check('…at any point its area is one the key gives exactly', [300, 420, 506, 611, 733, 900].every((n) => { const b = right(n); return Array.from({ length: 129 }, (_, i) => areaFor(keeps, 32 + i)).some((a) => a.width + 24 === b.w && a.height + 24 === b.h); }));
check('its top left corner dragged: the bottom right stays', (() => { const b = resized(middle, { x: -1, y: -1 }, { x: 500, y: 400 }, keeps, frame, laptop.room); return b.x + b.w === middle.x + middle.w && b.y + b.h === middle.y + middle.h && b.w > middle.w; })());
check('never smaller than a 32 px key, nor larger than 160', right(1).w === areaFor(keeps, KEY_SIDE.min).width + 24 && resized({ ...middle, x: 0, y: 0 }, { x: 1, y: 1 }, { x: 9999, y: 9999 }, keeps, frame, { w: 9999, h: 9999 }).w === areaFor(keeps, KEY_SIDE.max).width + 24);
check('never past the room: the key stops at what fits', HANDLES.every((h) => { const b = resized(middle, h, { x: h.x < 0 ? -500 : 5000, y: h.y < 0 ? -500 : 5000 }, keeps, frame, laptop.room); return b.x >= 0 && b.y >= 0 && b.x + b.w <= laptop.room.w && b.y + b.h <= laptop.room.h; }));

{
  // A grid whose keys are under 32 already (written by hand, or from a touchscreen deck): 24 × 2 of 20, in a room 884 would not fit.
  const small = { size: { width: 24 * 20 + 23 * 3, height: 43 }, preset: 'custom', controls: Array.from({ length: 48 }, (_, i) => ({ id: `k${i + 1}`, x: (i % 24) * 23, y: Math.floor(i / 24) * 23, w: 20, h: 20 })) };
  const was = { x: 10, y: 10, w: 573, h: 67 };
  const room = { w: 800, h: 600 };
  const every = [700, 2000, 583, 300].map((x) => resized(was, { x: 1, y: 1 }, { x, y: 77 }, keepsOf(small), frame, room));
  check('a grid of smaller keys than that is never made too large for the room by a resize', every.every((b) => b.x + b.w <= room.w && b.y + b.h <= room.h), every);
  check('…is left its size by a handle not moved, grows, and is not made smaller still', every[2].w === 573 && every[1].w > 573 && every[3].w === 573, every);
  const narrow = resized({ x: 0, y: 0, w: 300, h: 100 }, { x: 1, y: 0 }, { x: 320, y: 0 }, keepsOf(grid(12, 1)), frame, { w: 330, h: 600 });
  check('a screen too narrow for keys of 32: the largest that fit', narrow.w <= 330 && narrow.w > 290, narrow);
}

console.log('resizing a custom page');
const free = resized(middle, { x: 1, y: 1 }, { x: 1300.4, y: 900 }, null, frame, laptop.room);
check('it goes where the handle goes, freely', same(free, { x: 700, y: 500, w: 600, h: 400 }), free);
check('…its edge to the room\'s when near', resized(middle, { x: 0, y: 1 }, { x: 0, y: 1236 - 9 }, null, frame, laptop.room).h === 736);
{
  // Its name shown: a strip of the deck's own height, never of its page's.
  const named = frameOf({ name: {} });
  const tall = { ...middle, h: middle.h + 36 };
  const grown = resized(tall, { x: 1, y: 1 }, { x: tall.x + 900, y: 0 }, keeps, named, laptop.room);
  const plain = resized(middle, { x: 1, y: 1 }, { x: middle.x + 900, y: 0 }, keeps, frame, laptop.room);
  check('with its name shown, a resize gives the same keys and the strip over them', grown.w === plain.w && grown.h === plain.h + 36, [grown, plain]);
  check('…its place keeps the page\'s area, and gives the deck back', same(placeFrom(tall, named, laptop.room).size, placeFrom(middle, frame, laptop.room).size) && same(boxOf({ ...place, ...placeFrom(tall, named, laptop.room) }, named, laptop.room), tall));
}
check('…never under one very small key', same(resized(middle, { x: 1, y: 1 }, { x: 0, y: 0 }, null, frame, laptop.room), { x: 700, y: 500, w: MIN_AREA + 24, h: MIN_AREA + 24 }));

console.log('a screen too small for it');
const tiny = { w: 400, h: 300 };
const less = shrunk({ w: 506, h: 178 }, keeps, frame, tiny);
check('a grid is made to fit by its key, the largest that does', less.w <= 400 && [58, 57, 56, 55, 54].some((k) => same(areaFor(keeps, k), { width: less.w - 24, height: less.h - 24 }) && areaFor(keeps, k + 1).width + 24 > 400), less);
check('a custom page by its proportions', (() => { const s = shrunk({ w: 824, h: 224 }, null, frame, tiny); return s.w <= 400 && s.h <= 300 && Math.abs((s.w - 24) / (s.h - 24) - 4) < 0.1; })());
check('one that fits is left alone', same(shrunk({ w: 300, h: 178 }, keeps, frame, tiny), { w: 300, h: 178 }));

console.log('a grid made again');
for (const key of [32, 57, 89, 100, 133, 160]) {
  const area = areaFor(keeps, key);
  const again = remakeGrid(grid(6, 2), area);
  const b = again.controls;
  check(`at ${key} px: its keys exactly that, edge to edge, its buttons' ids as they were`, b.every((c) => c.w === key && c.h === key) && b[0].x === 0 && b[11].x + key === area.width && b[11].y + key === area.height && b.map((c) => c.id).join() === grid(6, 2).controls.map((c) => c.id).join(), { area, last: b[11], first: b[0] });
}
check('resized down and back up, it is what it was', same(remakeGrid(remakeGrid(grid(6, 2), areaFor(keeps, 33)), areaFor(keepsOf(remakeGrid(grid(6, 2), areaFor(keeps, 33))), 72)), grid(6, 2)));
check('another page\'s grid on the same deck: as large as fits, square, centred', (() => { const p = remakeGrid(grid(3, 3), { width: 670, height: 214 }); const [a, z] = [p.controls[0], p.controls[8]]; return a.w === a.h && z.y + z.h <= 214 && Math.abs(a.x - (670 - z.x - z.w)) <= 1 && a.w > 60; })());
{
  // Every other page of a deck is made again at each resize: however often, what comes of it depends on the size alone.
  const other = { width: 701, height: 227 };
  const sizes = [];
  let seed = 7;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 300; i++) sizes.push({ width: 60 + next(1300), height: 40 + next(700) });
  const kinds = {
    'made by Change layout…, 6 × 2': makePanel({ width: 482, height: 154 }, 'custom', { rows: 2, columns: 6 }),
    '…4 × 3': makePanel({ width: 482, height: 154 }, 'custom', { rows: 3, columns: 4 }),
    '…a preset': makePanel({ width: 670, height: 214 }, 'medium'),
    'keys edge to edge, 6 × 2': grid(6, 2),
    'keys edge to edge one way, 3 × 3': remakeGrid(grid(3, 3), { width: 670, height: 214 }),
    'a row': grid(5, 1),
    'no gaps': { size: { width: 240, height: 80 }, preset: 'custom', controls: Array.from({ length: 12 }, (_, i) => ({ id: `k${i + 1}`, x: (i % 6) * 40, y: Math.floor(i / 6) * 40, w: 40, h: 40 })) },
  };
  for (const [name, first] of Object.entries(kinds)) {
    const once = remakeGrid(first, other);
    let p = first;
    for (const size of sizes) p = remakeGrid(p, size);
    check(`${name}: after 300 resizes it is what one makes it`, same(remakeGrid(p, other), once), [remakeGrid(p, other).controls[0], once.controls[0]]);
    check('…its keys to the edge one way, inside the other, square', (() => { const z = once.controls.at(-1); const a = once.controls[0]; return a.w === a.h && a.x >= 0 && a.y >= 0 && z.x + z.w <= other.width && z.y + z.h <= other.height; })());
    const k = keepsOf(once);
    const wrong = Array.from({ length: 129 }, (_, i) => 32 + i).filter((key) => remakeGrid(first, areaFor(k, key)).controls[0].w !== key);
    check('…and by its handle, the area for a key of 32 to 160 gives that key', wrong.length === 0, wrong.slice(0, 5));
  }
}
const custom = { size: { width: 482, height: 154 }, preset: 'free', controls: [{ id: 'a', x: 0, y: 0, w: 60, h: 60, shape: 'round' }] };
check('a custom page is left as it is', remakeGrid(custom, { width: 964, height: 308 }) === custom);

console.log('what a press takes');
{
  const top = { x: 100, y: 100, w: 506, h: 178 };
  const under = { x: 300, y: 200, w: 506, h: 178 };
  const at = (x, y, reach = HANDLE_REACH, boxes = [top, under]) => pick(boxes, { x, y }, reach);
  const handle = (x, y) => ({ x, y });
  check('a deck by its body, the one on top where two lie over each other', same(at(250, 150), { at: 0, handle: null }) && same(at(450, 240), { at: 0, handle: null }) && same(at(700, 300), { at: 1, handle: null }));
  check('a handle within reach, inside the deck and out', same(at(109, 109), { at: 0, handle: handle(-1, -1) }) && same(at(91, 91), { at: 0, handle: handle(-1, -1) }) && at(88, 88) === null && same(at(353, 92), { at: 0, handle: handle(0, -1) }));
  check('a handle of the one beneath, where the one on top is not', same(at(806, 378), { at: 1, handle: handle(1, 1) }));
  const beside = { x: 606, y: 100, w: 200, h: 178 };
  check('two side by side: each one\'s own, unless the handle itself is pressed', same(at(614, 150, HANDLE_REACH, [top, beside]), { at: 1, handle: null }) && same(at(609, 189, HANDLE_REACH, [top, beside]), { at: 0, handle: handle(1, 0) }));
  const mm = 0.127; // the 10.3" panel's
  check('a finger reaches 5 mm, and 19 units where the screen\'s size is not known; never less than the mouse', fingerReach(mm) === 39 && fingerReach(null) === 19 && fingerReach(2) === HANDLE_REACH);
  check('…so a corner is taken 5 mm off it, and a small deck still by its middle', same(at(100 - 30, 100 - 30, 39), { at: 0, handle: handle(-1, -1) }) && same(at(28, 28, 39, [{ x: 0, y: 0, w: 56, h: 56 }]), { at: 0, handle: null }) && same(at(3, 28, 39, [{ x: 0, y: 0, w: 56, h: 56 }]), { at: 0, handle: handle(-1, 0) }));
}

console.log('the order they are listed in');
{
  const over = (...pairs) => (a, b) => pairs.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  const order = (put, ...pairs) => { const r = relisted(['a', 'b', 'c'], put, over(...pairs)); return [r.order.join(''), [...r.last].join('')]; };
  check('put down over none, or over one listed before: as it was', same(order(['a']), ['abc', '']) && same(order(['c'], ['a', 'c']), ['abc', '']));
  check('over one listed after: last', same(order(['a'], ['a', 'b']), ['bca', 'a']));
  check('two over each other: the one put down last is on top, whichever it is', same(order(['a', 'b'], ['a', 'b']), ['cab', 'ab']) && same(order(['b', 'a'], ['a', 'b']), ['bca', 'a']));
}

console.log('drawn out');
{
  const room = { w: 1920, h: 1050 };
  const drawn = (x0, y0, x1, y1) => drawnOut({ x: x0, y: y0 }, { x: x1, y: y1 }, frame, room);
  const box = (x, y, w, h) => ({ x, y, w, h });
  check('the rectangle between two points, whichever way it is drawn', [[200, 300, 700, 600], [700, 600, 200, 300], [700, 300, 200, 600]].every((p) => same(drawn(...p), box(200, 300, 500, 300))));
  check('near an edge, or past it, it ends there', same(drawn(10, 400, 1911, 900), box(0, 400, 1920, 500)) && same(drawn(500, 500, 4000, -300), box(500, 0, 1420, 500)) && same(drawn(13, 13, 500, 500), box(13, 13, 487, 487)));
  check('never under one key of 32 with its padding, growing the way it was drawn', same(drawn(500, 500, 510, 490), box(500, 500 - 56, 56, 56)) && same(drawn(1915, 1048, 1918, 1049), box(1864, 994, 56, 56)));
}

console.log('a grid in a deck\'s own area');
{
  check('6 × 2 of 72 takes 482 × 154, edge to edge', same(gridArea(6, 2, 72), { width: 482, height: 154 }) && same(gridIn(6, 2, gridArea(6, 2, 72)).controls, grid(6, 2).controls));
  const area = (width, height, mm) => ({ width, height, widthMm: width * mm, heightMm: height * mm, tight: true });
  const edges = (panel) => { const far = (at, size) => Math.max(...panel.controls.map((c) => c[at] + c[size])); const near = (at) => Math.min(...panel.controls.map((c) => c[at])); return [near('x'), near('y'), panel.size.width - far('x', 'w'), panel.size.height - far('y', 'h')]; };
  const wrong = [];
  for (const [w, h] of [[482, 154], [600, 300], [154, 482], [1412, 666], [32, 32], [900, 70], [333, 777]])
    for (const mm of [0.27, 0.127, 0.17])
      for (const size of ['small', 'medium', 'large']) {
        const a = area(w, h, mm);
        const panel = makePanel(a, size);
        const g = gridFor(a, size);
        const [left, top, right, bottom] = edges(panel);
        // Against its edges one way at least, to what one more pixel of key would take; centred the other; square, inside, and as many as it says.
        const slack = Math.max(g.rows, g.columns) * 1.2;
        if (Math.min(left + right, top + bottom) > slack || Math.abs(left - right) > 1 || Math.abs(top - bottom) > 1 || [left, top, right, bottom].some((v) => v < 0) || panel.controls.length !== g.rows * g.columns || panel.controls.some((c) => c.w !== c.h || c.w !== g.keyPx)) wrong.push([w, h, mm, size, edges(panel), g]);
        if (!same(remakeGrid(remakeGrid(panel, { width: w * 2, height: h * 2 }), panel.size).controls, panel.controls)) wrong.push(['resized and back', w, h, mm, size]);
      }
  check('as many columns as fit: 482 × 154 at 30 mm is 6 × 2', same([gridFor(area(482, 154, 0.27), 'medium').columns, gridFor(area(482, 154, 0.27), 'medium').rows], [6, 2]), gridFor(area(482, 154, 0.27), 'medium'));
  check('every size, in areas of every shape: edge to edge the tighter way, square keys, and a resize and back changes nothing', wrong.length === 0, wrong.slice(0, 3));
  check('a screen a deck fills is laid out as it always was, with its margin', same(makePanel({ width: 1920, height: 720, widthMm: 243, heightMm: 91 }, 'medium').controls[0], { id: 'k1', x: 15, y: 15, w: 211, h: 211 }), makePanel({ width: 1920, height: 720, widthMm: 243, heightMm: 91 }, 'medium').controls[0]);
}

console.log('kept on the screen');
check('kept() moves, and never resizes', same(kept({ x: -5, y: 2000, w: 506, h: 178 }, laptop.room), { x: 0, y: 1058, w: 506, h: 178 }));

console.log(failures === 0 ? '\nplacing rules: all checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
