/*
 * deckhand-panel — shows a virtual deck on one screen.
 *
 * The daemon spawns one per virtual deck whose screen is connected, as it
 * spawns deckhand-input, and owns everything it shows: every key is rendered
 * by the daemon and arrives here as an image to place on a canvas. This
 * program only composes images into the screen's buffer and shows what
 * changed. It does nothing at rest: one poll() over its stdin and the
 * windowing system, no timer.
 *
 *   deckhand-panel --output DP-4 [--place PLACE] [--dump FILE]
 *
 * With --place, a deck on a screen it does not fill (struct panel_place): a
 * surface of its own size, above the desktop's windows, pressed with the mouse
 * or a finger the desktop gives it, never taking the keyboard. PLACE is
 *   corner,x,y,w,h,left,top,right,bottom,radius,above
 * — "top-left", "top-right", "bottom-left" or "bottom-right", then whole
 * numbers in the screen's own units: how far in from that corner, the deck's
 * outside, the shadow's room on each side, its corners' radius, and 1 to stay
 * above fullscreen apps or 0. What differs from a whole screen:
 *   - "ready" gives the size in pixels of the deck's whole picture, the
 *     shadow's room included, and the screen's real scaling ("scale":1.25). The
 *     daemon draws at those pixels, so the canvas ('K') is that picture.
 *   - Nothing is shown until its first background ('G'), and 'K' clears
 *     nothing: the page before stays until the new one's background replaces
 *     it, so a page change never flashes.
 *   - The background is a picture of the whole deck — shadow, frame and page,
 *     clear outside them — and is never declared opaque.
 *   - 'B' dims what the deck draws and nothing behind it: where it is clear it
 *     stays clear, at 0 too.
 *   - A click is the deck's where it is inside its rounded outline and
 *     something is drawn; anywhere else — its shadow, a corner, a background
 *     turned down to nothing — it goes to what is behind.
 *
 * With --overlay, the surface a deck is placed with, over a screen: everything
 * behind it dimmed ('D'), and pictures the daemon moves about on it ('S', 'A').
 * --keyboard: it has the keyboard while it is there, for Esc; through X11 (GNOME)
 * it never does, and the app that asked for it hears Esc. Positions are the
 * pixels of the room other panels leave, which is what a deck's offset is
 * measured in. Every press is followed. It exits 6 as --place does.
 *
 * deckhand-panel --can-place says {"ev":"can-place"} or {"ev":"unplaceable"},
 * whether this desktop can show a deck with --place, and exits.
 *
 * stdin, from the daemon — binary frames, little-endian:
 *   u32 length (of everything after it), u8 type, then the body
 *   'K' canvas   u32 width, u32 height, u8 r, g, b: the panel's size in its
 *                own units and its background. Clears it. The canvas is drawn
 *                scaled to fit the screen, centred.
 *   'I' image    i32 x, i32 y, u32 w, u32 h, then w × h RGBA pixels: one key,
 *                at its place on the canvas, straight alpha over the
 *                background — whatever was in its rectangle is replaced.
 *                Answered "drawn".
 *   'G' ground   u8 r, g, b, a, u32 w, u32 h, then w × h RGBA pixels: the
 *                page's background, covering the whole screen, not the canvas
 *                — a colour with its opacity (a, 255 opaque), and with w × h
 *                above 0 a picture of it at the screen's size, straight
 *                alpha, already the colour and image combined at that opacity
 *                (the daemon draws it). Replaces the canvas's colour until the
 *                next 'K'; repaints everything, so every key is sent after
 *                it. Below 255 the screen is shown see-through: whatever is
 *                behind the panel on that screen shows where the background
 *                does. Keys are drawn over it as they always are.
 *   'C' clear    the background everywhere.
 *   'B' brightness  u8 percent, 0-100: the whole screen gives off that share
 *                of its light (LIGHT, below), 0 being pure black — what is on it
 *                now included: nothing needs sending again. The screen is kept
 *                drawn at full brightness and dimmed as each frame is handed
 *                to the compositor (dim_out), so a change is one frame shown,
 *                never a clear and a redraw, and a burst of changes read at
 *                once is shown as the last of them.
 *                It dims the whole deck, a see-through background included: as
 *                if black were laid over it at 100 − percent, so whatever shows
 *                through darkens too, and at 0 the screen is opaque black.
 *   'T' touch    u8 mode, then entries of u8 role and a path ending in NUL.
 *                Closes the devices read before. Mode 1, a deck: every entry
 *                opened and grabbed; role 't' is the touchscreen, whose
 *                contacts are reported, 's' a sibling (another node of the
 *                same device, such as a touchscreen's mouse twin), grabbed only
 *                so the desktop does not see it. Mode 2, pairing: every 't'
 *                read without a grab, and the first to be touched is named.
 *                Mode 3: as 2, and grabbed, each 's' with them. Mode 0: none.
 *   'M' follow   u32 contact: report this contact's movement ("move") until it
 *                lifts — a slider's or dial's, which the daemon hit-tested on
 *                its way down. Ignored for a contact not down. Movement of any
 *                other contact is never reported, so a button's touch is
 *                exactly what it always was.
 *   'H' hold     u8 1: show nothing new until 0, so what is drawn between
 *                them — a page's background and every key — is seen at once.
 *   'W' where    an output's name: a placed deck's surface is made there, above
 *                what is shown; empty: it is taken down. "ready" once shown.
 *   'D' dim      u8 r, g, b, a: the overlay's dimming, over the whole screen.
 *   'S' sprite   u8 id (below MAX_SPRITES), u32 w, u32 h, then w × h RGBA
 *                pixels, straight alpha: a picture for the overlay, shown by the
 *                next 'A'. Answered "drawn".
 *   'A' arrange  entries of u8 id, i32 x, i32 y, u32 w, u32 h: the overlay's
 *                pictures, bottom first, each where and as large as it says (a
 *                picture of another size is stretched); any other is not shown.
 *                Seen at once. One picture may be shown in several places.
 *                Of several read at once only the last is drawn.
 *   'P' place    a PLACE as above: moves or resizes the deck. "ready" follows
 *                when its picture has a new size, or must be drawn again.
 *   'L' lock     u8 1 while the session is locked, 0 once it is not: a placed
 *                deck then keeps its place, through X11, whatever room the
 *                desktop's own panels leave meanwhile (x11.c).
 *   'Q' quit
 *
 * stdout, to the daemon — one JSON object per line:
 *   {"ev":"ready","output":…,"width":…,"height":…,"scale":…,"transform":…,"surface":…}
 *        once the surface is shown, and again after a resize or once the
 *        output is back: the canvas is then blank, and the daemon draws
 *        everything again. With "pixels":[w,h], the canvas is to be that size:
 *        a whole screen's own pixels, where width and height are others (X11).
 *        With "screenScale":s, a placed deck's screen is scaled by s, and what
 *        is drawn, at "scale", is made that size by the desktop (X11, at 133%).
 *   {"ev":"output-lost"}  the output went away with its screen still plugged
 *        in (KWin does so when a screen wakes): nothing is shown, touches are
 *        still read, and "ready" follows when an output of the same name is
 *        announced again. The daemon quits the helper if the screen is gone.
 *   {"ev":"drawn"}       one per image, once it is on the canvas
 *   {"ev":"touch-open","device":…}             a device is being read
 *   {"ev":"touch-failed","device":…,"message":…}  it could not be opened or grabbed
 *   {"ev":"touch-gone","device":…}             it went away (unplugged)
 *   {"ev":"touch","contact":…,"edge":"down","x":…,"y":…}  in canvas units
 *   {"ev":"touch","contact":…,"edge":"move","x":…,"y":…}  a followed contact
 *        moved, in canvas units: at most once per frame of the touchscreen
 *   {"ev":"touch","contact":…,"edge":"up"}
 *   {"ev":"menu","x":…,"y":…}  a placed deck: the right button pressed on it
 *   {"ev":"wheel","x":…,"y":…,"notches":…}  a placed deck: the wheel turned over
 *        it, up above 0, in canvas units
 *   --overlay: "ready" also has "screen":[x,y,w,h], the screen on the desktop,
 *        "room":[w,h], the size of what other panels leave of it, and
 *        "start":[x,y], where that is on the screen, or 0, 0 where the desktop
 *        does not say; all in the screen's own units. Again when any of it changes
 *   {"ev":"enter","dimmed":true|false,"x":…,"y":…}  the pointer came onto the
 *        dimming (the whole screen) or the overlay (the room), in those units.
 *        Through X11 once, as onto the dimming, up to about 0.3 s after "ready",
 *        or only as the mouse moves where the desktop hides it, a finger having been last
 *   {"ev":"esc"}
 *   {"ev":"tap","device":…}   pairing: the first touchscreen touched
 *   {"ev":"unplaceable"}  before exit 6: --place on a desktop that cannot
 *   {"ev":"error","message":…}  before any other non-zero exit
 *
 * A touch's position is mapped back through the output's transform (a
 * rotated screen's touchscreen still reports in its own orientation) and the
 * canvas's scale and origin, so the daemon gets canvas units and hit-tests
 * there. Where the canvas does not cover the screen, a touch can fall outside
 * it; the daemon finds no control there.
 *
 * Exit: 0 asked to (Q, or stdin closed), 2 bad arguments or no such output,
 * 3 the compositor would not show the panel, 4 the windowing system went away,
 * 5 a bad frame, 6 this desktop has no way to place a deck (--place). Losing the output is not an exit ("output-lost").
 *
 * deckhand-panel --idle DIM_MS SLEEP_MS, and --idle-probe: idle.c. Nothing is shown.
 *
 * --dump FILE writes the screen's buffer as a binary PPM on exit, for tests.
 * --present-log FILE logs every frame shown (log_present), for tests.
 * --touch-test-range MAX lets a touch path that is not an input device (a
 * FIFO of recorded events) be read, with both axes 0..MAX, for tests.
 */

#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#include "idle.h"
#include "platform.h"
#include "touch.h"

/* An image larger than this (bytes of frame) is refused: 8192 × 8192 RGBA. */
#define MAX_FRAME (8192u * 8192u * 4u + 64u)

static struct panel_output out;
/* Where the deck is on its screen; place.on is 0 when it is the whole screen. */
static struct panel_place place;

/* The canvas, in the daemon's units, and where it lands on the screen. */
static unsigned canvas_w, canvas_h;
/*
 * The background ('K' sets an opaque colour, 'G' a page's): one premultiplied
 * ARGB pixel, or a picture of it at ground_w × ground_h (also premultiplied),
 * stretched to the screen if the screen has since changed size. Below opaque,
 * the surface is no longer declared opaque (platform_translucent).
 */
static uint32_t ground = 0xff000000;
static uint32_t *ground_px;
static unsigned ground_w, ground_h;
/* The deck's brightness, a percent: 'B'. The canvas is always drawn at 100; this is applied as it is shown. */
static unsigned brightness = 100;

/*
 * What a level does to a stored value, in thousandths: a level is light given
 * off, as a Stream Deck's backlight gives it, so a value is scaled by
 * (level / 100)^(1 / 2.2) — a screen's values are gamma-encoded, and scaling
 * them by the level itself gave off far less: at 5, white was drawn at 12 of
 * 255 and the screen looked off. At 5 it is 65; 0 is still pure black.
 * round(1000 * (p / 100)^(1 / 2.2)), p = 0..100: a table, so no libm.
 */
static const unsigned short LIGHT[101] = {
  0, 123, 169, 203, 232, 256, 278, 299, 317, 335,
  351, 367, 381, 396, 409, 422, 435, 447, 459, 470,
  481, 492, 502, 513, 523, 533, 542, 551, 561, 570,
  579, 587, 596, 604, 612, 621, 629, 636, 644, 652,
  659, 667, 674, 681, 689, 696, 703, 710, 716, 723,
  730, 736, 743, 749, 756, 762, 768, 775, 781, 787,
  793, 799, 805, 811, 816, 822, 828, 834, 839, 845,
  850, 856, 861, 867, 872, 877, 883, 888, 893, 898,
  904, 909, 914, 919, 924, 929, 934, 939, 944, 948,
  953, 958, 963, 968, 972, 977, 982, 986, 991, 995,
  1000
};
static double scale = 1.0;
static int origin_x, origin_y;

/* ---- the placing overlay's pictures ---- */

#define MAX_SPRITES 255
#define MAX_SHOWN 1400 /* room for every deck src/drivers/placing.ts places at once, with its handles */
static struct sprite {
  uint32_t *px; /* premultiplied */
  unsigned w, h;
  int fresh; /* another picture since the last arrangement */
} sprites[MAX_SPRITES];
/* What is shown, bottom first: a picture, where, and how large. One picture may be in several places. */
struct shown {
  unsigned char id;
  int x, y;
  unsigned w, h;
};
static struct shown shown[MAX_SHOWN];
static int shown_n;

static unsigned char *inbuf;
static size_t in_len, in_cap;

static void emit(const char *line) {
  fputs(line, stdout);
  fputc('\n', stdout);
  fflush(stdout);
}

/* A string as JSON, quotes included; anything not printable ASCII becomes "?". */
static void json_string(char *dst, size_t len, const char *src) {
  size_t j = 0;
  if (len < 3) { if (len) dst[0] = 0; return; }
  dst[j++] = '"';
  for (size_t i = 0; src[i] && j < len - 3; i++) {
    char c = src[i];
    if (c == '"' || c == '\\') dst[j++] = '\\';
    dst[j++] = (c >= 0x20 && c < 0x7f) ? c : '?';
  }
  dst[j++] = '"';
  dst[j] = 0;
}

static void emit_error(const char *message) {
  char line[600], safe[520];
  json_string(safe, sizeof safe, message);
  snprintf(line, sizeof line, "{\"ev\":\"error\",\"message\":%s}", safe);
  emit(line);
}

/* {"ev":<ev>,"device":<path>[,"message":<message>]} */
static void emit_device(const char *ev, const char *path, const char *message) {
  char line[900], dev[300], msg[520];
  json_string(dev, sizeof dev, path);
  if (message) {
    json_string(msg, sizeof msg, message);
    snprintf(line, sizeof line, "{\"ev\":\"%s\",\"device\":%s,\"message\":%s}", ev, dev, msg);
  } else {
    snprintf(line, sizeof line, "{\"ev\":\"%s\",\"device\":%s}", ev, dev);
  }
  emit(line);
}

static void emit_ready(void) {
  char line[500];
  size_t n = (size_t)snprintf(line, sizeof line, "{\"ev\":\"ready\",\"output\":\"%s\",\"width\":%d,\"height\":%d,\"scale\":%.10g,\"transform\":%d,\"surface\":\"%s\"",
                              out.name, place.on ? out.picture_w : out.width, place.on ? out.picture_h : out.height, out.scale, out.transform, out.surface_kind);
  if (place.overlay) {
    int x, y, w, h, room_w, room_h, start_x, start_y;
    platform_layout(&x, &y, &w, &h, &room_w, &room_h);
    platform_room_start(&start_x, &start_y);
    n += (size_t)snprintf(line + n, sizeof line - n, ",\"screen\":[%d,%d,%d,%d],\"room\":[%d,%d],\"start\":[%d,%d]", x, y, w, h, room_w, room_h, start_x, start_y);
  } else if (out.pixels_w > 0) {
    n += (size_t)snprintf(line + n, sizeof line - n, ",\"pixels\":[%d,%d]", out.pixels_w, out.pixels_h);
  }
  if ((place.on || place.overlay) && out.screen_scale > 0) n += (size_t)snprintf(line + n, sizeof line - n, ",\"screenScale\":%.10g", out.screen_scale);
  snprintf(line + n, sizeof line - n, "}");
  emit(line);
}

/* Larger than any screen; no frame the daemon sends comes near it. */
#define MAX_IMAGE_COORD 32767

static uint32_t u32_at(const unsigned char *p) {
  return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

/* Work out where the canvas lands on the screen: as large as fits, centred. A
 * placed deck's is its whole picture, of which the surface shows a part. */
static void place_canvas(void) {
  int w, h, stride;
  platform_canvas(&w, &h, &stride);
  if (place.on || place.overlay) {
    scale = canvas_w > 0 ? (double)out.picture_w / canvas_w : 1.0;
    origin_x = -out.cut_x;
    origin_y = -out.cut_y;
    return;
  }
  if (canvas_w == 0 || canvas_h == 0) {
    scale = 1.0;
    origin_x = origin_y = 0;
    return;
  }
  double sx = (double)w / canvas_w, sy = (double)h / canvas_h;
  scale = sx < sy ? sx : sy;
  origin_x = (int)((w - canvas_w * scale) / 2);
  origin_y = (int)((h - canvas_h * scale) / 2);
}

static uint32_t argb(unsigned a, unsigned r, unsigned g, unsigned b) {
  return (uint32_t)a << 24 | (uint32_t)r << 16 | (uint32_t)g << 8 | b;
}

/* The current brightness as a factor of 256 (light given off, LIGHT), and what
 * the black laid over a see-through screen adds to a pixel's alpha. Made once
 * per change. */
static uint32_t light256 = 256, veil_add;

/* The canvas copied into a buffer being shown, at the deck's brightness. Black
 * laid over premultiplied pixels is the same whether it is laid over each layer
 * or over what they make together, so dimming here is dimming every layer.
 * Two channels at a time in one 32-bit multiply each (255 × 256 fits in the 16
 * bits between them): a loop the compiler can run over many pixels at once, as
 * a whole screen is copied after every change of level. */
static void dim_out(uint32_t *dst, const uint32_t *src, size_t count) {
  const uint32_t f = light256, add = veil_add;
  for (size_t i = 0; i < count; i++) {
    uint32_t p = src[i];
    uint32_t rb = ((p & 0x00ff00ffu) * f >> 8) & 0x00ff00ffu;
    uint32_t ag = ((p >> 8 & 0x00ff00ffu) * f) & 0xff00ff00u;
    dst[i] = ((rb | ag) & 0x00ffffffu) | (((ag >> 24) + add) << 24);
  }
}

/* dim_out for a placed deck: the colours alone, so it covers exactly what it covered. */
static void dim_drawn(uint32_t *dst, const uint32_t *src, size_t count) {
  const uint32_t f = light256;
  for (size_t i = 0; i < count; i++) {
    uint32_t p = src[i];
    uint32_t rb = ((p & 0x00ff00ffu) * f >> 8) & 0x00ff00ffu;
    uint32_t g = ((p & 0x0000ff00u) * f >> 8) & 0x0000ff00u;
    dst[i] = (p & 0xff000000u) | rb | g;
  }
}

/* What is handed to the compositor below full brightness, and to a test's dump. */
static void dim(uint32_t *dst, const uint32_t *src, size_t count) {
  if (place.on) dim_drawn(dst, src, count);
  else dim_out(dst, src, count);
}

/* A new brightness: the whole screen shown at it with the next frame, nothing redrawn. */
static void set_brightness(unsigned level) {
  if (level == brightness) return;
  brightness = level;
  light256 = (LIGHT[level] * 256 + 500) / 1000;
  veil_add = 255 - (255 * light256 >> 8);
  platform_set_copy(brightness == 100 ? NULL : dim);
  int w, h, stride;
  platform_canvas(&w, &h, &stride);
  platform_damage(0, 0, w, h);
}

/* A placed deck: something has become clear or stopped being, so where it takes clicks is worked out again. */
static int clickable_stale;
/* It has been given a background since its surface was made: until then nothing is shown. */
static int ground_given;
/* The daemon's 'H'. */
static int held;

/* The background under a screen pixel, premultiplied. */
static uint32_t ground_at(int x, int y, int sw, int sh) {
  if (!ground_px) return ground;
  if (place.on) {
    x += out.cut_x;
    y += out.cut_y;
    sw = out.picture_w;
    sh = out.picture_h;
    if (x < 0 || y < 0 || x >= sw || y >= sh) return 0;
  }
  unsigned gx = (unsigned)((uint64_t)x * ground_w / (unsigned)sw), gy = (unsigned)((uint64_t)y * ground_h / (unsigned)sh);
  if (gx >= ground_w) gx = ground_w - 1;
  if (gy >= ground_h) gy = ground_h - 1;
  return ground_px[(size_t)gy * ground_w + gx];
}

/* Whether any of the background lets what is behind the screen through. */
static int ground_see_through(void) {
  return (ground >> 24) < 255;
}

/* A new background, replacing the last; its picture (or NULL) is now owned here. */
static void set_ground(uint32_t colour, uint32_t *picture, unsigned w, unsigned h) {
  free(ground_px);
  ground = colour;
  ground_px = picture;
  ground_w = picture ? w : 0;
  ground_h = picture ? h : 0;
  if (place.on) clickable_stale = 1;
  else if (!place.overlay) platform_translucent(ground_see_through());
}

static void fill_background(void) {
  int w, h, stride;
  uint32_t *px = platform_canvas(&w, &h, &stride);
  if (!px) return;
  if (!ground_px) {
    uint32_t fill = ground;
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) px[y * stride + x] = fill;
  } else {
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) px[y * stride + x] = ground_at(x, y, w, h);
  }
  platform_damage(0, 0, w, h);
}

/* A 'G' frame's body: the colour, then the picture, straight alpha, made premultiplied. */
static int take_ground(const unsigned char *body, size_t len) {
  if (len < 12) { emit_error("bad background frame"); return 5; }
  unsigned a = body[3];
  uint32_t colour = argb(a, body[0] * a / 255, body[1] * a / 255, body[2] * a / 255);
  uint32_t w = u32_at(body + 4), h = u32_at(body + 8);
  if (w > MAX_IMAGE_COORD || h > MAX_IMAGE_COORD || (size_t)w * h * 4 != len - 12) { emit_error("bad background frame"); return 5; }
  uint32_t *picture = NULL;
  if (w > 0 && h > 0) {
    picture = malloc((size_t)w * h * 4);
    if (!picture) { emit_error("out of memory"); return 5; }
    const unsigned char *p = body + 12;
    for (size_t i = 0; i < (size_t)w * h; i++, p += 4) picture[i] = argb(p[3], p[0] * p[3] / 255, p[1] * p[3] / 255, p[2] * p[3] / 255);
  }
  set_ground(colour, picture, w, h);
  fill_background();
  if (place.on && !ground_given) {
    ground_given = 1;
    platform_hold(held);
  }
  return 0;
}

/* One key: RGBA, straight alpha, over the background. Scaled nearest-neighbour
 * when the canvas is not the screen's size.
 *
 * Its rectangle is put back to the background first, then the image blended
 * over it: what was there before never shows through. An image is
 * transparent wherever nothing is drawn — the corners around a round
 * control — and the daemon combines overlapping controls into one image
 * (src/drivers/panel-compose.ts), so blending over the old pixels would build
 * a shape's soft edge up over its own last one. An opaque image is the same
 * either way, and covers whatever the background lets through. */
static void draw_image(int x, int y, unsigned w, unsigned h, const unsigned char *rgba) {
  int sw, sh, stride;
  uint32_t *px = platform_canvas(&sw, &sh, &stride);
  if (!px) return;
  int x0 = origin_x + (int)(x * scale), y0 = origin_y + (int)(y * scale);
  int x1 = origin_x + (int)((x + (int)w) * scale), y1 = origin_y + (int)((y + (int)h) * scale);
  if (x0 < 0) x0 = 0;
  if (y0 < 0) y0 = 0;
  if (x1 > sw) x1 = sw;
  if (y1 > sh) y1 = sh;
  if (x1 <= x0 || y1 <= y0) return;
  for (int ty = y0; ty < y1; ty++) {
    int sy = (int)((ty - origin_y) / scale) - y;
    if (sy < 0) sy = 0;
    if (sy >= (int)h) sy = (int)h - 1;
    for (int tx = x0; tx < x1; tx++) {
      int sx = (int)((tx - origin_x) / scale) - x;
      if (sx < 0) sx = 0;
      if (sx >= (int)w) sx = (int)w - 1;
      const unsigned char *s = rgba + ((size_t)sy * w + (size_t)sx) * 4;
      uint32_t *d = &px[ty * stride + tx];
      unsigned a = s[3];
      if (place.on && !(*d >> 24)) clickable_stale = 1;
      if (a == 255) {
        *d = 0xff000000u | (uint32_t)s[0] << 16 | (uint32_t)s[1] << 8 | s[2];
        continue;
      }
      /* The background, premultiplied: the image over it. */
      uint32_t under = ground_at(tx, ty, sw, sh);
      if (a == 0) {
        *d = under;
        if (place.on && !(under >> 24)) clickable_stale = 1;
        continue;
      }
      unsigned ua = under >> 24, ur = (under >> 16) & 0xff, ug = (under >> 8) & 0xff, ub = under & 0xff;
      unsigned r = (s[0] * a + ur * (255 - a)) / 255;
      unsigned g = (s[1] * a + ug * (255 - a)) / 255;
      unsigned b = (s[2] * a + ub * (255 - a)) / 255;
      *d = argb(a + ua * (255 - a) / 255, r, g, b);
    }
  }
  platform_damage(x0, y0, x1 - x0, y1 - y0);
}

/* Whether a pixel's centre is inside a box with rounded corners. */
static int in_rounded(double x, double y, double w, double h, double r) {
  if (x < 0 || y < 0 || x >= w || y >= h) return 0;
  double cx = x < r ? r : x > w - r ? w - r : x, cy = y < r ? r : y > h - r ? h - r : y;
  return (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r;
}

/* Where a placed deck takes clicks: inside its rounded outline, wherever
 * something is drawn. Runs of pixels, equal neighbouring rows as one. */
static void update_clickable(void) {
  static struct panel_rect *rects;
  static int room;
  clickable_stale = 0;
  int w, h, stride, count = 0, open = 0; /* open: the first rectangle of the row before, which this row may extend */
  const uint32_t *px = platform_canvas(&w, &h, &stride);
  if (!px) return;
  double unit = out.scale, left = (int)(place.shadow_left * unit + 0.5) - out.cut_x, top = (int)(place.shadow_top * unit + 0.5) - out.cut_y;
  double dw = place.w * unit, dh = place.h * unit, r = place.radius * unit;
  /* No rounder than it is drawn (src/shapes.ts cornerRadius): half the shorter side. */
  if (r > dw / 2) r = dw / 2;
  if (r > dh / 2) r = dh / 2;
  for (int y = 0; y < h; y++) {
    int first = count;
    for (int x = 0; x < w;) {
#define TAKES(x) ((px[(size_t)y * stride + (x)] >> 24) && in_rounded((x) + 0.5 - left, y + 0.5 - top, dw, dh, r))
      if (!TAKES(x)) { x++; continue; }
      int x1 = x + 1;
      while (x1 < w && TAKES(x1)) x1++;
#undef TAKES
      if (count == room) {
        int more = room ? room * 2 : 256;
        struct panel_rect *grown = realloc(rects, (size_t)more * sizeof *rects);
        if (!grown) return;
        rects = grown;
        room = more;
      }
      rects[count++] = (struct panel_rect){ x, y, x1 - x, 1 };
      x = x1;
    }
    int same = count - first == first - open && first > open;
    for (int i = 0; same && i < count - first; i++)
      same = rects[open + i].x == rects[first + i].x && rects[open + i].w == rects[first + i].w && rects[open + i].y + rects[open + i].h == y;
    if (same) {
      for (int i = open; i < first; i++) rects[i].h++;
      count = first;
    } else {
      open = first;
    }
  }
  platform_clickable(rects, count);
}

/* Show what changed; a placed deck's clicks go with what is shown. */
static void present(void) {
  if (place.on && clickable_stale && ground_given) update_clickable();
  platform_present();
}

/* The surface's canvas is new and blank: a placed deck shows nothing until its background is sent again. */
static void blank_canvas(void) {
  place_canvas();
  if (place.on) {
    free(ground_px);
    ground_px = NULL;
    ground = 0;
    ground_given = 0;
    platform_hold(1);
    return;
  }
  if (place.overlay) {
    /* Clear; the daemon arranges its pictures again for the new size. */
    ground = 0;
    shown_n = 0;
  }
  fill_background();
}

/* A PLACE (see the top). Returns 0, or -1 when it is not one. */
static int parse_place(const char *text, struct panel_place *p) {
  char corner[16];
  int end = 0;
  memset(p, 0, sizeof *p);
  if (sscanf(text, "%15[a-z-],%d,%d,%d,%d,%d,%d,%d,%d,%d,%d%n", corner, &p->x, &p->y, &p->w, &p->h, &p->shadow_left, &p->shadow_top, &p->shadow_right,
             &p->shadow_bottom, &p->radius, &p->above, &end) != 11 || text[end])
    return -1;
  if (!strcmp(corner, "top-left")) p->right = 0, p->bottom = 0;
  else if (!strcmp(corner, "top-right")) p->right = 1, p->bottom = 0;
  else if (!strcmp(corner, "bottom-left")) p->right = 0, p->bottom = 1;
  else if (!strcmp(corner, "bottom-right")) p->right = 1, p->bottom = 1;
  else return -1;
  const int numbers[] = { p->x, p->y, p->w, p->h, p->shadow_left, p->shadow_top, p->shadow_right, p->shadow_bottom, p->radius, p->above };
  for (size_t i = 0; i < sizeof numbers / sizeof *numbers; i++)
    if (numbers[i] < 0 || numbers[i] > MAX_IMAGE_COORD / 4) return -1;
  if (p->w < 1 || p->h < 1 || p->above > 1) return -1;
  p->on = 1;
  return 0;
}


/* ---- touch ---- */

/* 0 none, 1 a deck (grabbed, contacts reported), 2 pairing (not grabbed, the first touched named), 3 as 2 and grabbed. */
static int touch_mode;
/* Per source: whether its contacts are reported ('t'), or it is a sibling only grabbed ('s'). */
static char touch_role[MAX_TOUCH_SOURCES];
static int touch_test_max;
static int tapped;

/* The contacts down (as reported: source × 100 + contact), and whether the daemon follows each ('M'). */
#define MAX_CONTACTS (MAX_TOUCH_SOURCES * 16)
static struct { int id; int followed; } contacts_down[MAX_CONTACTS];
static int contacts_down_n;

static int contact_slot(int id) {
  for (int i = 0; i < contacts_down_n; i++)
    if (contacts_down[i].id == id) return i;
  return -1;
}

/*
 * A point on the device, 0..1 in its own orientation, to the surface's
 * orientation: the inverse of the output's transform (wl_output: 1–3 rotated
 * 90, 180, 270 degrees counter-clockwise; 4–7 flipped around the vertical
 * axis, then rotated). Only transform 0 has been seen on a real touchscreen.
 */
static void untransform(double u, double v, double *lu, double *lv) {
  switch (out.transform) {
    case 1: *lu = 1 - v; *lv = u; break;
    case 2: *lu = 1 - u; *lv = 1 - v; break;
    case 3: *lu = v; *lv = 1 - u; break;
    case 4: *lu = 1 - u; *lv = v; break;
    case 5: *lu = v; *lv = u; break;
    case 6: *lu = u; *lv = 1 - v; break;
    case 7: *lu = 1 - v; *lv = 1 - u; break;
    default: *lu = u; *lv = v; break;
  }
}

/* Tell the daemon of a contact, at a point of the surface in its pixels: down 1, moved 2 — only one it follows — or lifted 0. */
static void say_contact(int id, int down, double px, double py) {
  char line[200];
  int at = contact_slot(id);
  if (!down) {
    if (at >= 0) contacts_down[at] = contacts_down[--contacts_down_n];
    snprintf(line, sizeof line, "{\"ev\":\"touch\",\"contact\":%d,\"edge\":\"up\"}", id);
    emit(line);
    return;
  }
  /* A move is reported only for a contact the daemon follows. */
  if (down == 2 && (at < 0 || !(contacts_down[at].followed || place.overlay))) return;
  if (down == 1) {
    if (at < 0 && contacts_down_n < MAX_CONTACTS) at = contacts_down_n++;
    if (at >= 0) contacts_down[at].id = id, contacts_down[at].followed = 0;
  }
  double x = (px - origin_x) / scale, y = (py - origin_y) / scale;
  snprintf(line, sizeof line, "{\"ev\":\"touch\",\"contact\":%d,\"edge\":\"%s\",\"x\":%.1f,\"y\":%.1f}", id, down == 2 ? "move" : "down", x, y);
  emit(line);
}

static void say_wheel(double px, double py, int notches) {
  char line[120];
  snprintf(line, sizeof line, "{\"ev\":\"wheel\",\"x\":%.1f,\"y\":%.1f,\"notches\":%d}", (px - origin_x) / scale, (py - origin_y) / scale, notches);
  emit(line);
}
static void say_menu(double px, double py) {
  char line[100];
  snprintf(line, sizeof line, "{\"ev\":\"menu\",\"x\":%.1f,\"y\":%.1f}", (px - origin_x) / scale, (py - origin_y) / scale);
  emit(line);
}
static void say_entered(int dimmed, double x, double y) {
  char line[120];
  snprintf(line, sizeof line, "{\"ev\":\"enter\",\"dimmed\":%s,\"x\":%.2f,\"y\":%.2f}", dimmed ? "true" : "false", x, y);
  emit(line);
}
static void say_esc(void) { emit("{\"ev\":\"esc\"}"); }

/* ---- the placing overlay's pictures, drawn ---- */

/* A part of the overlay again: clear, then every picture on it, in order. */
static void draw_sprites(int x0, int y0, int x1, int y1) {
  int sw, sh, stride;
  uint32_t *px = platform_canvas(&sw, &sh, &stride);
  if (!px) return;
  if (x0 < 0) x0 = 0;
  if (y0 < 0) y0 = 0;
  if (x1 > sw) x1 = sw;
  if (y1 > sh) y1 = sh;
  if (x1 <= x0 || y1 <= y0) return;
  for (int y = y0; y < y1; y++)
    for (int x = x0; x < x1; x++) px[(size_t)y * stride + x] = ground;
  for (int i = 0; i < shown_n; i++) {
    const struct shown *at = &shown[i];
    const struct sprite *s = &sprites[at->id];
    int from_x = at->x + origin_x, from_y = at->y + origin_y;
    int left = from_x > x0 ? from_x : x0, right = from_x + (int)at->w < x1 ? from_x + (int)at->w : x1;
    int top = from_y > y0 ? from_y : y0, bottom = from_y + (int)at->h < y1 ? from_y + (int)at->h : y1;
    for (int y = top; y < bottom; y++) {
      const uint32_t *row = s->px + (size_t)((uint64_t)(y - from_y) * s->h / at->h) * s->w;
      for (int x = left; x < right; x++) {
        uint32_t p = row[at->w == s->w ? (unsigned)(x - from_x) : (unsigned)((uint64_t)(x - from_x) * s->w / at->w)];
        uint32_t *d = &px[(size_t)y * stride + x];
        unsigned a = p >> 24, rest = 255 - a;
        if (a == 0) continue;
        if (rest == 0) { *d = p; continue; }
        uint32_t u = *d;
        *d = argb(a + (u >> 24) * rest / 255, (p >> 16 & 0xff) + (u >> 16 & 0xff) * rest / 255, (p >> 8 & 0xff) + (u >> 8 & 0xff) * rest / 255,
                  (p & 0xff) + (u & 0xff) * rest / 255);
      }
    }
  }
  platform_damage(x0, y0, x1 - x0, y1 - y0);
}

/* An 'S' frame: a picture, not shown until it is arranged. */
static int take_sprite(const unsigned char *body, size_t len) {
  uint32_t w = len >= 9 ? u32_at(body + 1) : 0, h = len >= 9 ? u32_at(body + 5) : 0;
  if (!place.overlay || len < 9 || body[0] >= MAX_SPRITES || w < 1 || h < 1 || w > MAX_IMAGE_COORD || h > MAX_IMAGE_COORD || (size_t)w * h * 4 != len - 9) {
    emit_error("bad sprite frame");
    return 5;
  }
  uint32_t *px = malloc((size_t)w * h * 4);
  if (!px) { emit_error("out of memory"); return 5; }
  const unsigned char *p = body + 9;
  for (size_t i = 0; i < (size_t)w * h; i++, p += 4) px[i] = argb(p[3], p[0] * p[3] / 255, p[1] * p[3] / 255, p[2] * p[3] / 255);
  struct sprite *s = &sprites[body[0]];
  free(s->px);
  s->px = px;
  s->w = w;
  s->h = h;
  s->fresh = 1;
  emit("{\"ev\":\"drawn\"}");
  return 0;
}

static void draw_where(const struct shown *at) {
  int x = at->x + origin_x, y = at->y + origin_y;
  draw_sprites(x, y, x + (int)at->w, y + (int)at->h);
}

/* Whether another arrangement waits, whole, in the input from `at` on. */
static int arranged_again(size_t at) {
  while (in_len - at >= 5) {
    uint32_t len = u32_at(inbuf + at);
    if (len < 1 || len > MAX_FRAME || in_len - at - 4 < len) return 0;
    if (inbuf[at + 4] == 'A') return 1;
    at += 4 + len;
  }
  return 0;
}

/* An 'A' frame: which pictures are shown, where, in what order. Only what changed is drawn. `passed`, another waits:
 * nothing is shown until all that waits is handled, so this one is not drawn. A mouse that began its drag on another
 * screen sends one for every movement, faster than a large deck is drawn: drawn each, they left it seconds behind. */
static int arrange(const unsigned char *body, size_t len, int passed) {
  if (!place.overlay || len % 17 || len / 17 > MAX_SHOWN) { emit_error("bad arrange frame"); return 5; }
  struct shown next[MAX_SHOWN], was[MAX_SHOWN];
  int n = (int)(len / 17), was_n = shown_n;
  for (int i = 0; i < n; i++) {
    const unsigned char *e = body + i * 17;
    struct shown *to = &next[i];
    *to = (struct shown){ .id = e[0], .x = (int)u32_at(e + 1), .y = (int)u32_at(e + 5), .w = u32_at(e + 9), .h = u32_at(e + 13) };
    if (to->id >= MAX_SPRITES || !sprites[to->id].px || to->w < 1 || to->h < 1 || to->w > MAX_IMAGE_COORD || to->h > MAX_IMAGE_COORD ||
        to->x > MAX_IMAGE_COORD || to->x < -MAX_IMAGE_COORD || to->y > MAX_IMAGE_COORD || to->y < -MAX_IMAGE_COORD) {
      emit_error("bad arrange frame");
      return 5;
    }
  }
  if (passed) return 0;
  memcpy(was, shown, sizeof was);
  memcpy(shown, next, (size_t)n * sizeof *next);
  shown_n = n;
  for (int i = 0; i < (n > was_n ? n : was_n); i++) {
    const struct shown *a = i < was_n ? &was[i] : NULL, *b = i < n ? &next[i] : NULL;
    if (a && b && a->id == b->id && a->x == b->x && a->y == b->y && a->w == b->w && a->h == b->h && !sprites[b->id].fresh) continue;
    if (a) draw_where(a);
    if (b) draw_where(b);
  }
  for (int i = 0; i < n; i++) sprites[next[i].id].fresh = 0;
  return 0;
}

/* A touchscreen Deckhand reads itself. */
static void on_contact(int source, int contact, int down, double u, double v) {
  if (touch_role[source] != 't') return;
  if (touch_mode >= 2) {
    if (down && !tapped) {
      tapped = 1;
      emit_device("tap", touch_path(source), NULL);
    }
    return;
  }
  double lu = 0, lv = 0;
  if (down) untransform(u, v, &lu, &lv);
  int w, h, stride;
  platform_canvas(&w, &h, &stride);
  /* Unique across sources: the daemon tracks contacts by this alone. */
  say_contact(source * 100 + contact, down, lu * w, lv * h);
}

/* A 'T' frame: close what was read, open what it names. */
static int set_touch(const unsigned char *body, size_t len) {
  if (len < 1 || body[0] > 3) { emit_error("bad touch frame"); return 5; }
  touch_close_all();
  contacts_down_n = 0;
  touch_mode = body[0];
  tapped = 0;
  size_t at = 1;
  while (at < len) {
    char role = (char)body[at++];
    const unsigned char *end = memchr(body + at, 0, len - at);
    if (!end || (role != 't' && role != 's')) { emit_error("bad touch frame"); return 5; }
    const char *path = (const char *)body + at;
    at = (size_t)(end - body) + 1;
    if (touch_mode == 0 || (touch_mode == 2 && role != 't')) continue;
    char err[400];
    int source = touch_open(path, touch_mode == 1 || touch_mode == 3, touch_test_max, err, sizeof err);
    if (source < 0) {
      emit_device("touch-failed", path, err);
      continue;
    }
    touch_role[source] = role;
    emit_device("touch-open", path, NULL);
  }
  return 0;
}

/* Handle every whole frame in the input buffer. Returns 0, -1 to quit, or an exit code. */
static int handle_frames(void) {
  size_t at = 0;
  int result = 0;
  while (in_len - at >= 5) {
    uint32_t len = u32_at(inbuf + at);
    if (len < 1 || len > MAX_FRAME) {
      emit_error("bad frame length");
      return 5;
    }
    if (in_len - at - 4 < len) break;
    const unsigned char *body = inbuf + at + 5;
    size_t body_len = len - 1;
    switch (inbuf[at + 4]) {
      case 'K':
        if (body_len != 11) { emit_error("bad canvas frame"); return 5; }
        canvas_w = u32_at(body);
        canvas_h = u32_at(body + 4);
        if (place.on) {
          /* What is shown stays until the page's background replaces it. */
          place_canvas();
          break;
        }
        /* An opaque colour: the page's own background, if it has one, follows ('G'). */
        set_ground(0xff000000u | (uint32_t)body[8] << 16 | (uint32_t)body[9] << 8 | body[10], NULL, 0, 0);
        place_canvas();
        fill_background();
        break;
      case 'G': {
        int c = take_ground(body, body_len);
        if (c) return c;
        break;
      }
      case 'I': {
        if (body_len < 16) { emit_error("bad image frame"); return 5; }
        int x = (int)u32_at(body), y = (int)u32_at(body + 4);
        unsigned w = u32_at(body + 8), h = u32_at(body + 12);
        /* Before any arithmetic on them: within these, neither the size below
         * nor draw_image's coordinates can overflow. */
        if (w > MAX_IMAGE_COORD || h > MAX_IMAGE_COORD || x > MAX_IMAGE_COORD || x < -MAX_IMAGE_COORD || y > MAX_IMAGE_COORD || y < -MAX_IMAGE_COORD) {
          emit_error("bad image frame");
          return 5;
        }
        if ((size_t)w * h * 4 != body_len - 16) { emit_error("image size does not match its pixels"); return 5; }
        if (w > 0 && h > 0) draw_image(x, y, w, h, body + 16);
        emit("{\"ev\":\"drawn\"}");
        break;
      }
      case 'C':
        if (!place.on || ground_given) fill_background();
        break;
      case 'B':
        if (body_len != 1 || body[0] > 100) { emit_error("bad brightness frame"); return 5; }
        set_brightness(body[0]);
        break;
      case 'T': {
        int c = set_touch(body, body_len);
        if (c) return c;
        break;
      }
      case 'M': {
        if (body_len != 4) { emit_error("bad follow frame"); return 5; }
        int at = contact_slot((int)u32_at(body));
        if (at >= 0) contacts_down[at].followed = 1;
        break;
      }
      case 'W': {
        char name[64];
        if (!place.on || body_len >= sizeof name) { emit_error("bad where frame"); return 5; }
        memcpy(name, body, body_len);
        name[body_len] = 0;
        platform_show(body_len ? name : NULL);
        break;
      }
      case 'D': {
        if (!place.overlay || body_len != 4) { emit_error("bad dim frame"); return 5; }
        unsigned a = body[3];
        uint32_t colour = argb(a, body[0] * a / 255, body[1] * a / 255, body[2] * a / 255);
        if (!platform_dim(colour)) {
          int w, h, stride;
          platform_canvas(&w, &h, &stride);
          ground = colour;
          draw_sprites(0, 0, w, h);
        }
        break;
      }
      case 'S': {
        int c = take_sprite(body, body_len);
        if (c) return c;
        break;
      }
      case 'A': {
        int c = arrange(body, body_len, arranged_again(at + 4 + len));
        if (c) return c;
        break;
      }
      case 'H':
        if (body_len != 1) { emit_error("bad hold frame"); return 5; }
        held = body[0] != 0;
        platform_hold(held || (place.on && !ground_given));
        break;
      case 'L':
        if (body_len != 1) { emit_error("bad lock frame"); return 5; }
        platform_locked(body[0] != 0);
        break;
      case 'P': {
        char text[256];
        struct panel_place next;
        if (!place.on || body_len >= sizeof text) { emit_error("bad place frame"); return 5; }
        memcpy(text, body, body_len);
        text[body_len] = 0;
        if (parse_place(text, &next)) { emit_error("bad place frame"); return 5; }
        place = next;
        clickable_stale = 1;
        if (platform_move(&place)) {
          blank_canvas();
          emit_ready();
        }
        break;
      }
      case 'Q':
        result = -1;
        break;
      default:
        emit_error("unknown frame type");
        return 5;
    }
    at += 4 + len;
    if (result) break;
  }
  memmove(inbuf, inbuf + at, in_len - at);
  in_len -= at;
  return result;
}

/* Read what stdin has. Returns 0, 1 at end of input, or an exit code. */
static int read_input(void) {
  for (;;) {
    if (in_cap - in_len < 65536) {
      size_t cap = in_cap ? in_cap * 2 : 1 << 20;
      if (cap > MAX_FRAME + (1u << 20)) cap = MAX_FRAME + (1u << 20);
      if (cap <= in_cap) { emit_error("input frame too large"); return 5; }
      unsigned char *grown = realloc(inbuf, cap);
      if (!grown) { emit_error("out of memory"); return 5; }
      inbuf = grown;
      in_cap = cap;
    }
    ssize_t n = read(0, inbuf + in_len, in_cap - in_len);
    if (n > 0) {
      in_len += (size_t)n;
      continue;
    }
    if (n == 0) return 1;
    if (errno == EAGAIN || errno == EWOULDBLOCK) return 0;
    if (errno == EINTR) continue;
    return 1;
  }
}

/* The screen as shown — the canvas at the deck's brightness — as a binary PPM (premultiplied colour), and
 * its alpha beside it as FILE.alpha, a binary PGM: the alpha the compositor is
 * given, which is 255 everywhere while the background is opaque. */
static void write_dump(const char *path) {
  int w, h, stride;
  uint32_t *px = platform_canvas(&w, &h, &stride);
  if (!px) return;
  FILE *f = fopen(path, "wb");
  if (!f) return;
  fprintf(f, "P6\n%d %d\n255\n", w, h);
  for (int y = 0; y < h; y++)
    for (int x = 0; x < w; x++) {
      uint32_t p;
      dim(&p, &px[y * stride + x], 1);
      unsigned char rgb[3] = { (p >> 16) & 0xff, (p >> 8) & 0xff, p & 0xff };
      fwrite(rgb, 1, 3, f);
    }
  fclose(f);
  char alpha_path[4096];
  snprintf(alpha_path, sizeof alpha_path, "%s.alpha", path);
  f = fopen(alpha_path, "wb");
  if (!f) return;
  fprintf(f, "P5\n%d %d\n255\n", w, h);
  for (int y = 0; y < h; y++)
    for (int x = 0; x < w; x++) {
      uint32_t p;
      dim(&p, &px[y * stride + x], 1);
      fputc((int)(p >> 24), f);
    }
  fclose(f);
}

/* Tests only, --present-log FILE: one line per frame shown — the time in ms
 * (wall clock), the brightness, and the colour at the centre of each cell of a
 * 16 × 6 grid over the screen, as handed to the compositor. A test sees every
 * frame a person would, a black or half-drawn one included. */
static FILE *present_log;
static void log_present(const uint32_t *px, int w, int h, int stride) {
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);
  fprintf(present_log, "%lld %u", (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000, brightness);
  for (int j = 0; j < 6; j++)
    for (int i = 0; i < 16; i++) fprintf(present_log, " %06x", px[(size_t)((2 * j + 1) * h / 12) * stride + (2 * i + 1) * w / 32] & 0xffffff);
  fputc('\n', present_log);
  fflush(present_log);
}

int main(int argc, char **argv) {
  const char *output = NULL, *dump = NULL;
  /* The idle mode shows nothing: idle.c has all of it. */
  if (argc > 1 && !strncmp(argv[1], "--idle", 6)) return idle_main(argc, argv);
  if (argc > 1 && !strcmp(argv[1], "--can-place")) {
    int can = platform_can_place();
    if (can < 0) emit_error("no Wayland display");
    else emit(can ? "{\"ev\":\"can-place\"}" : "{\"ev\":\"unplaceable\"}");
    return can < 0 ? 4 : 0;
  }
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--output") && i + 1 < argc) output = argv[++i];
    else if (!strcmp(argv[i], "--place") && i + 1 < argc) {
      if (parse_place(argv[++i], &place)) { fprintf(stderr, "bad place: %s\n", argv[i]); return 2; }
    }
    else if (!strcmp(argv[i], "--overlay")) place.overlay = 1;
    else if (!strcmp(argv[i], "--keyboard")) place.keyboard = 1;
    else if (!strcmp(argv[i], "--dump") && i + 1 < argc) dump = argv[++i];
    else if (!strcmp(argv[i], "--present-log") && i + 1 < argc) {
      present_log = fopen(argv[++i], "a");
      if (!present_log) { fprintf(stderr, "cannot open %s\n", argv[i]); return 2; }
      platform_on_present(log_present);
    }
    else if (!strcmp(argv[i], "--touch-test-range") && i + 1 < argc) touch_test_max = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--version")) { puts("deckhand-panel 1"); return 0; }
    else { fprintf(stderr, "usage: deckhand-panel --output NAME [--place PLACE | --overlay [--keyboard]] [--dump FILE] [--touch-test-range MAX]\n"); return 2; }
  }
  if (!output) { fprintf(stderr, "usage: deckhand-panel --output NAME [--place PLACE | --overlay [--keyboard]] [--dump FILE] [--touch-test-range MAX]\n"); return 2; }

  signal(SIGPIPE, SIG_IGN);
  char err[256] = "";
  if (place.on && place.overlay) { fprintf(stderr, "--place and --overlay are two things\n"); return 2; }
  platform_on_contact(say_contact);
  platform_on_wheel(say_wheel);
  platform_on_menu(say_menu);
  platform_on_overlay(say_entered, say_esc);
  int code = platform_open(output, &place, &out, err, sizeof err);
  if (code == 6) emit("{\"ev\":\"unplaceable\"}");
  else if (code) emit_error(err);
  if (code) {
    return code;
  }
  fcntl(0, F_SETFL, fcntl(0, F_GETFL) | O_NONBLOCK);
  blank_canvas();
  present();
  emit_ready();

  int exit_code = 0;
  for (;;) {
    int wait = platform_prepare(), desktop[2];
    platform_fds(desktop);
    struct pollfd fds[3 + MAX_TOUCH_SOURCES] = { { .fd = 0, .events = POLLIN }, { .fd = desktop[0], .events = POLLIN }, { .fd = desktop[1], .events = POLLIN } };
    for (int i = 0; i < MAX_TOUCH_SOURCES; i++) fds[3 + i] = (struct pollfd){ .fd = touch_fd(i), .events = POLLIN };
    int came = poll(fds, 3 + MAX_TOUCH_SOURCES, wait);
    if (came < 0) {
      if (errno == EINTR) continue;
      exit_code = 4;
      break;
    }
    if (wait == 0 || came == 0 || fds[1].revents || fds[2].revents) {
      int resized = 0, lost = 0;
      int c = platform_dispatch(&resized, &lost);
      if (c) { exit_code = c; emit_error(c == 3 ? "the compositor would not show the panel" : "lost the windowing system"); break; }
      if (lost) emit("{\"ev\":\"output-lost\"}");
      if (resized) {
        blank_canvas();
        emit_ready();
      }
    }
    for (int i = 0; i < MAX_TOUCH_SOURCES; i++) {
      if (fds[3 + i].fd < 0 || !fds[3 + i].revents) continue;
      char path[256];
      snprintf(path, sizeof path, "%s", touch_path(i));
      if (touch_read(i, on_contact) < 0) emit_device("touch-gone", path, NULL);
    }
    if (fds[0].revents) {
      int r = read_input();
      int handled = handle_frames();
      if (handled == -1) break;
      if (handled > 0) { exit_code = handled; break; }
      if (r == 1) break;
      if (r > 1) { exit_code = r; break; }
    }
    present();
  }
  if (dump) write_dump(dump);
  touch_close_all();
  platform_close();
  return exit_code;
}
