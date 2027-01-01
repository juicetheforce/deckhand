#!/usr/bin/env node
/**
 * A stand-in for deckhand-panel (panel/panel.c): the same protocol, no
 * screen. Point the daemon at it with DECKHAND_PANEL_BIN.
 *
 *   FAKE_PANEL_LOG       file: one JSON line per frame received
 *                        ({ type, … }) and per start ({ type: 'start', output })
 *   FAKE_PANEL_SIZE      "1920x720" (default): the size it reports as ready
 *   FAKE_PANEL_ACK_MS    delay before each "drawn", so a test can pile up draws
 *   FAKE_PANEL_FAIL      "no-output": exits 2 at once, as the real one does for
 *                        an output it cannot find; "unplaceable": exits 6, as
 *                        the real one does for --place with neither layer-shell nor X11
 *   FAKE_PANEL_SCALE_FILE  file: read at each "ready" for the scaling a placed
 *                        deck (--place) is drawn at ("1.25"); absent or empty, 1
 *
 *   FAKE_PANEL_INPUT_DIR directory: the fake listens on <dir>/<output>.sock,
 *                        and every line a test writes there it says on
 *                        stdout, as the real helper reports touches
 *                        ({"ev":"touch",…}, {"ev":"tap",…}, {"ev":"touch-gone",…})
 *   FAKE_PANEL_TOUCH     "open" (default): answers a touch frame with
 *                        "touch-open" for each device; "fail": "touch-failed"
 *   FAKE_PANEL_SIZE_FILE file: read at each "ready" for the size it reports
 *                        ("1280x720"), as a screen changing resolution; absent
 *                        or empty, FAKE_PANEL_SIZE
 *   FAKE_PANEL_RGBA_MAX  bytes: an image this small or smaller is logged whole
 *                        (base64), 64 × 64 RGBA unless set
 *   FAKE_PANEL_SURFACE_FILE  file: read at each "ready" for the surface it
 *                        reports ("x11-window", or "fullscreen-window" without
 *                        X11, as on GNOME); absent or empty, "layer-shell"
 *   FAKE_PANEL_PIXELS_FILE  file: read at each "ready" for the pixels a deck
 *                        that fills its screen is to be drawn at ("1920x720"),
 *                        as through X11; absent or empty, none said
 *
 *   FAKE_PANEL_DESKS     JSON: for a placing overlay (--overlay), each output's
 *                        { screen: [x,y,w,h], room: [w,h], start: [x,y], scale,
 *                        before: […] }, or { off: true }: plugged in, and
 *                        turned off in the desktop's settings;
 *                        `before` said ahead of "ready", `dimmed` as soon as
 *                        it is dimmed; it listens on
 *                        <dir>/overlay-<output>.sock. With surface:
 *                        "x11-window", as on GNOME: `after`, { ms, events },
 *                        is said that long after "ready", which is when the
 *                        pointer's place is known there
 *
 * SIGUSR1: report a resize (ready again). SIGUSR2: the output goes away
 * ("output-lost"), as KWin does when a screen wakes; SIGHUP: it is back
 * (ready again). The real helper waits for its output rather than exiting.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const log = process.env.FAKE_PANEL_LOG;
const record = (entry) => {
  // An overlay's frames say which screen's: several helpers share one log.
  if (log) fs.appendFileSync(log, JSON.stringify(process.argv.includes('--overlay') ? { ...entry, of: output } : entry) + '\n');
};
let output = process.argv[process.argv.indexOf('--output') + 1];
const [width, height] = (process.env.FAKE_PANEL_SIZE ?? '1920x720').split('x').map(Number);
const ackMs = Number(process.env.FAKE_PANEL_ACK_MS ?? 0);
const say = (event) => process.stdout.write(JSON.stringify(event) + '\n');

if (process.argv.includes('--can-place')) {
  say({ ev: process.env.FAKE_PANEL_FAIL === 'unplaceable' ? 'unplaceable' : 'can-place' });
  process.exit(0);
}
const overlay = process.argv.includes('--overlay');
let place = process.argv.includes('--place') ? process.argv[process.argv.indexOf('--place') + 1] : null;
record({ type: 'start', output, pid: process.pid, ...(place ? { place } : {}), ...(overlay ? { overlay, keyboard: process.argv.includes('--keyboard') } : {}) });
if (process.env.FAKE_PANEL_FAIL === 'no-output') {
  say({ ev: 'error', message: `no output named ${output}` });
  process.exit(2);
}
if (overlay && JSON.parse(process.env.FAKE_PANEL_DESKS ?? '{}')[output]?.off) {
  say({ ev: 'error', message: `no output named ${output}` });
  process.exit(2);
}
if (process.env.FAKE_PANEL_FAIL === 'unplaceable' && (place || overlay)) {
  say({ ev: 'unplaceable' });
  process.exit(6);
}
const scaling = () => {
  const file = process.env.FAKE_PANEL_SCALE_FILE;
  return (file && (() => { try { return Number(fs.readFileSync(file, 'utf8')); } catch { return 0; } })()) || 1;
};
/** A placed deck's picture: its outside and its shadow's room, in pixels, as the real helper works it out. */
const pictureOf = (text) => {
  const [, , , w, h, left, top, right, bottom] = text.split(',').map(Number);
  const pixels = (units) => Math.floor((units * Math.round(scaling() * 120) + 60) / 120);
  return [pixels(left + w + right), pixels(top + h + bottom)];
};
const surface = () => {
  const file = process.env.FAKE_PANEL_SURFACE_FILE;
  const said = file ? (() => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; } })() : '';
  return said || 'layer-shell';
};
const sizeIn = (file) => {
  const said = file ? (() => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; } })() : '';
  return /^\d+x\d+$/.test(said) ? said.split('x').map(Number) : null;
};
const size = () => sizeIn(process.env.FAKE_PANEL_SIZE_FILE) ?? [width, height];
/** The placing overlay's screen: FAKE_PANEL_DESKS, as JSON, gives each output's { screen, room, scale }. */
const desk = () => JSON.parse(process.env.FAKE_PANEL_DESKS ?? '{}')[output] ?? { screen: [0, 0, 1920, 1080], room: [1920, 1080], scale: 1 };
/** What an overlay is made to say. Through X11 none hears Esc, says a place in the room for the pointer, or says anything of it before it is ready: a test that has it do so tests nothing. */
const saying = (event, early = false) => {
  const never = overlay && desk().surface === 'x11-window' && (early || event.ev === 'esc' || (event.ev === 'enter' && !event.dimmed));
  if (never) record({ type: 'never', said: event });
  else say(event);
};
const ready = () => {
  if (overlay) {
    const d = desk();
    // Through X11 its picture is the whole screen's.
    const [w, h] = d.surface === 'x11-window' ? d.screen.slice(2) : d.room;
    for (const event of d.before ?? []) saying(event, true);
    say({ ev: 'ready', output, width: Math.round(w * d.scale), height: Math.round(h * d.scale), scale: d.scale, transform: 0, surface: d.surface ?? 'layer-shell', screen: d.screen, room: d.room, start: d.start ?? [0, 0] });
    if (d.after) setTimeout(() => {
      record({ type: 'after', ms: Date.now() });
      d.after.events.forEach((event) => saying(event));
    }, d.after.ms);
    return;
  }
  const [w, h] = place ? pictureOf(place) : size();
  const pixels = place ? null : sizeIn(process.env.FAKE_PANEL_PIXELS_FILE);
  say({ ev: 'ready', output, width: w, height: h, scale: place ? scaling() : 1, transform: 0, surface: surface(), ...(pixels ? { pixels } : {}) });
};
ready();

process.on('SIGUSR1', ready);

let server = null;
if (process.env.FAKE_PANEL_INPUT_DIR) {
  // A screen's overlay and a deck on it are two helpers on one output, each spoken to by itself.
  const sock = path.join(process.env.FAKE_PANEL_INPUT_DIR, `${overlay ? 'overlay-' : ''}${output}.sock`);
  fs.rmSync(sock, { force: true });
  server = net.createServer((conn) => {
    let text = '';
    conn.on('data', (chunk) => {
      text += chunk;
      let nl;
      while ((nl = text.indexOf('\n')) >= 0) {
        saying(JSON.parse(text.slice(0, nl)));
        text = text.slice(nl + 1);
      }
    });
  });
  server.listen(sock);
  server.unref();
}
process.on('SIGUSR2', () => say({ ev: 'output-lost' }));
process.on('SIGHUP', () => ready());

let buffer = Buffer.alloc(0);
let acks = Promise.resolve();
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 5) {
    const length = buffer.readUInt32LE(0);
    if (buffer.length < 4 + length) break;
    const type = String.fromCharCode(buffer[4]);
    const body = buffer.subarray(5, 4 + length);
    buffer = buffer.subarray(4 + length);
    if (type === 'K') {
      record({ type, width: body.readUInt32LE(0), height: body.readUInt32LE(4), background: [body[8], body[9], body[10]] });
    } else if (type === 'G') {
      // A page's background: its colour and opacity, and of a picture its size and a few pixels
      // (corners, and along the middle row: near each end, the quarters and the centre), not the megabytes themselves.
      const w = body.readUInt32LE(4);
      const h = body.readUInt32LE(8);
      const pixels = body.subarray(12);
      const at = (x, y) => [...pixels.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];
      const samples = w > 0 && h > 0
        ? Object.fromEntries([[0, 0], [w - 1, h - 1], [10, Math.floor(h / 2)], [Math.floor(w / 4), Math.floor(h / 2)], [Math.floor(w / 2), Math.floor(h / 2)], [Math.floor((3 * w) / 4), Math.floor(h / 2)], [w - 11, Math.floor(h / 2)]].map(([x, y]) => [`${x},${y}`, at(x, y)]))
        : {};
      record({ type, color: [body[0], body[1], body[2]], alpha: body[3], w, h, bytes: pixels.length, samples, ...(place ? { rgba: pixels.toString('base64') } : {}) });
    } else if (type === 'I') {
      const w = body.readUInt32LE(8);
      const h = body.readUInt32LE(12);
      const px = body.subarray(16);
      // The first pixel, for checking what was drawn without logging megabytes.
      // A small image whole (base64), so a test can read any of its pixels; `sum` tells any two apart.
      record({ type, sum: createHash('sha1').update(px).digest('hex'), x: body.readInt32LE(0), y: body.readInt32LE(4), w, h, bytes: px.length, first: [...px.subarray(0, 4)], ...(px.length <= Number(process.env.FAKE_PANEL_RGBA_MAX ?? 64 * 64 * 4) ? { rgba: px.toString('base64') } : {}) });
      acks = acks.then(() => new Promise((resolve) => setTimeout(resolve, ackMs))).then(() => say({ ev: 'drawn' }));
    } else if (type === 'B') {
      record({ type, percent: body[0] });
    } else if (type === 'T') {
      const entries = [];
      let at = 1;
      while (at < body.length) {
        const role = String.fromCharCode(body[at]);
        const end = body.indexOf(0, at + 1);
        entries.push([role, body.subarray(at + 1, end).toString()]);
        at = end + 1;
      }
      record({ type, mode: body[0], entries });
      for (const [role, device] of entries) {
        if (body[0] === 2 && role !== 't') continue;
        if (process.env.FAKE_PANEL_TOUCH === 'fail') say({ ev: 'touch-failed', device, message: `cannot open ${device}: Permission denied` });
        else say({ ev: 'touch-open', device });
      }
    } else if (type === 'M') {
      // Follow a contact: the real helper reports its moves from then on; a test says them itself.
      record({ type, contact: body.readUInt32LE(0) });
    } else if (type === 'H') {
      record({ type, on: body[0] === 1, by: process.pid, ms: Date.now() });
    } else if (type === 'L') {
      record({ type, on: body[0] === 1 });
    } else if (type === 'W') {
      // Taken down, or shown on an output: "ready" again there, as the real one.
      const where = body.toString('latin1');
      record({ type, output: where, by: process.pid });
      if (where) {
        output = where;
        ready();
      }
    } else if (type === 'D') {
      record({ type, color: [body[0], body[1], body[2]], alpha: body[3], ms: Date.now() });
      if (body[3] > 0) for (const event of JSON.parse(process.env.FAKE_PANEL_DESKS ?? '{}')[output]?.dimmed ?? []) saying(event);
    } else if (type === 'S') {
      record({ type, id: body[0], w: body.readUInt32LE(1), h: body.readUInt32LE(5), bytes: body.length - 9, middle: [...body.subarray(9 + (Math.floor(body.readUInt32LE(5) / 2) * body.readUInt32LE(1) + Math.floor(body.readUInt32LE(1) / 2)) * 4).subarray(0, 4)] });
      say({ ev: 'drawn' });
    } else if (type === 'A') {
      const entries = [];
      for (let at = 0; at < body.length; at += 17) entries.push({ id: body[at], x: body.readInt32LE(at + 1), y: body.readInt32LE(at + 5), w: body.readUInt32LE(at + 9), h: body.readUInt32LE(at + 13) });
      record({ type, entries });
    } else if (type === 'P') {
      const before = place;
      place = body.toString('latin1');
      record({ type, place });
      // As the real one: a picture of another size is "ready" again; a move is not.
      if (String(pictureOf(before)) !== String(pictureOf(place))) ready();
    } else if (type === 'C') {
      record({ type });
    } else if (type === 'Q') {
      record({ type, ms: Date.now() });
      acks.then(() => process.exit(0));
    }
  }
});
process.stdin.on('end', () => acks.then(() => process.exit(0)));
