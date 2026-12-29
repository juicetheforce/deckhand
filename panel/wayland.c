/*
 * deckhand-panel on Wayland (platform.h).
 *
 * The surface is a layer-shell surface on the overlay layer, anchored to every
 * edge of the chosen output, with keyboard interactivity "none": it never
 * takes the keyboard (confirmed by the stage 0 probe on KWin). Where the
 * compositor has no layer-shell (GNOME), the window is made through X11
 * (x11.c), and this file follows the outputs and keeps the canvas as it always
 * does. Where there is no X11 either, a deck that fills its output is a
 * fullscreen xdg_toplevel, which takes the keyboard whenever it appears, and one
 * that is placed is not shown.
 *
 * The output is found by the name xdg-output gives it, which every compositor
 * Deckhand has met sets to the DRM connector's ("DP-4"), or its own spelling
 * of it (output-name.h). Only libwayland-client is linked; the protocols' code
 * is generated and committed (protocol/).
 *
 * Buffers: two shared-memory buffers the size of the surface in pixels. The
 * canvas is drawn in memory of its own; presenting copies it into a buffer the
 * compositor has let go of, and commits only when the last frame was shown.
 * They are always ARGB8888, premultiplied, as Wayland's alpha formats are, and
 * a surface's buffers never change format: KWin 6.7 and earlier, drawing with
 * desktop OpenGL, give a surface's texture the format of its first buffer and
 * upload every later one into it, so a surface that began XRGB8888 stayed
 * opaque when its buffers turned ARGB8888 — a see-through page showed black.
 * While the page's background is opaque the whole surface is declared opaque
 * (its opaque region), so the compositor need not draw what is behind it, as
 * with an opaque format; while it is see-through (platform_translucent), no
 * part is. Measured on KDE Plasma with a GPU, an opaque panel declared so
 * costs the compositor the same as one with opaque buffers.
 *
 * A placed deck (struct panel_place) is a layer surface of its own size,
 * anchored to its corner:
 *
 * - **Real pixels**: where the compositor has wp_fractional_scale and
 *   wp_viewporter, the buffer is the screen's own pixels at any scaling, so
 *   nothing is stretched — **and the surface is always a whole number of them**,
 *   a little clear room added on the side away from its corner where it would
 *   not be: KWin rounds a surface to the screen's pixels, and one of 802.5
 *   given 803 was stretched, every key in it blurred.
 * - **Clear of a taskbar, its shadow over it**: exclusive zone 0 keeps the
 *   corner clear of other panels, and a margin may be negative, which takes the
 *   shadow's room past the edge. Past the *screen's* edge it would be drawn on
 *   the next screen, so it is cut there. Wayland does not say where a taskbar
 *   is, only — to a surface that asks for all the room there is — how much is
 *   left (measure(), never shown): with nothing taken, the corner's edges are
 *   the screen's, and the cut is exact; with something taken, it is assumed to
 *   be at the deck's own edge, and if the compositor then says the surface
 *   reaches another output (wl_surface.enter), the shadow is cut at the deck's
 *   edges instead.
 * - **The mouse and fingers are the compositor's**, given to a surface that
 *   never takes the keyboard. Its input region is what panel.c says
 *   (platform_clickable); a click anywhere else goes to what is behind. The
 *   compositor does not say a button was lifted when it takes the pointer away
 *   (a lock does), so the pointer leaving is a lift.
 *
 * The placing overlay (struct panel_place's overlay) is two surfaces: one pixel
 * stretched over the whole output, dimming it and stopping clicks, and above it
 * a clear one the size of the room other panels leave, where everything is
 * drawn. A position on that one is already what a placed deck's offset is
 * measured in. **The dimming is on the layer below**: two surfaces of one layer
 * are stacked as they came, but KWin now and then put the dimming over the
 * overlay while it gave another of these overlays the keyboard.
 *
 * Where the room starts Wayland does not say, so it is found in two ways. A
 * popup asked for at the screen's corner, to slide to where popups may be, is
 * told where that is (ask_start), and is never shown: KWin keeps popups off a
 * taskbar. A compositor that does not says the corner. And the same still
 * pointer is told its place on the first surface and then on the second: both
 * are passed on.
 *
 * The output can go away while its screen is still plugged in: KWin removes
 * a screen's output when it wakes from power saving, and adds it back a
 * moment later. So losing the output does not end the helper: the surface is
 * taken down, the canvas kept, and the surface made again when an output of
 * the same name is announced — an event, no timer. Whether the screen is
 * still plugged in is the daemon's to judge, from the kernel; it quits this
 * helper when it is not.
 */

#define _GNU_SOURCE
#include <errno.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>
#include <wayland-client.h>

#include "output-name.h"
#include "platform.h"
#include "protocol/cursor-shape-v1-client.h"
#include "protocol/fractional-scale-v1-client.h"
#include "protocol/viewporter-client.h"
#include "protocol/wlr-layer-shell-unstable-v1-client.h"
#include "protocol/xdg-output-unstable-v1-client.h"
#include "protocol/xdg-shell-client.h"
#include "x11.h"

#define MAX_OUTPUTS 16

struct output {
  struct wl_output *wl;
  struct zxdg_output_v1 *xdg;
  uint32_t global;
  char name[64];
  int scale;
  int transform;
  /* Its size in pixels as the mode gives it (before the transform), and in its own units. */
  int mode_w, mode_h, logical_w, logical_h;
  int logical_x, logical_y;
};

struct buffer {
  struct wl_buffer *wl;
  uint32_t *pixels;
  size_t size;
  int busy;
  /* What of the canvas has changed since this buffer last had it: only that is
   * copied when it is shown next. Two buffers take turns, so each keeps its own. */
  int stale, stale_x0, stale_y0, stale_x1, stale_y1;
};

static struct wl_display *display;
static struct wl_registry *registry;
static struct wl_compositor *compositor;
static uint32_t compositor_version;
static struct wl_shm *shm;
static struct zwlr_layer_shell_v1 *layer_shell;
static struct xdg_wm_base *wm_base;
static struct zxdg_output_manager_v1 *output_manager;
/* A slot is free when wl is NULL: outputs come and go with every wake. */
static struct output outputs[MAX_OUTPUTS];
static struct output *target;
static char target_name[64];
/* The output went away; waiting for one of the same name. */
static int waiting;
static struct output *announced;
/* The compositor closed the surface while the output stayed: made again, a few times. */
static int reopened;

static struct wl_surface *surface;
static struct zwlr_layer_surface_v1 *layer_surface;
static struct xdg_surface *xdg_surface;
static struct xdg_toplevel *toplevel;

static int logical_w, logical_h;
static int configured, size_changed, closed_by_compositor, target_removed, surface_new;
static struct buffer buffers[2];
static uint32_t *canvas;
static int canvas_w, canvas_h;
static int damage_x0, damage_y0, damage_x1, damage_y1, damaged;
static struct wl_callback *frame_pending;

/* ---- a placed deck ---- */

static int apply_place(void);

/* The dimming behind the placing overlay: one pixel, stretched. */
static struct wl_surface *dim_surface;
static struct zwlr_layer_surface_v1 *dim_layer;
static struct wp_viewport *dim_viewport;
static struct wl_buffer *dim_buffer;
static struct wl_callback *dim_frame;
static uint32_t *dim_pixel, dim_colour;
static int dim_w, dim_h, dim_shown;
/* The popup that is told where the room starts, and what it was told. */
static struct wl_surface *ask_surface;
static struct xdg_surface *ask_xdg;
static struct xdg_popup *ask_popup;
static int start_x, start_y;
/* The surface is taken down until platform_show() names an output. */
static int hidden;
/* The window is made through X11 instead of a surface here; and it is on the output now. */
static int on_x11, x11_there;

static void (*entered_fn)(int dimmed, double x, double y);
static void (*esc_fn)(void);
void platform_on_overlay(void (*entered)(int dimmed, double x, double y), void (*esc)(void)) {
  entered_fn = entered;
  esc_fn = esc;
}
static void (*wheel_fn)(double x, double y, int notches);
void platform_on_wheel(void (*fn)(double x, double y, int notches)) { wheel_fn = fn; }
static void (*menu_fn)(double x, double y);
void platform_on_menu(void (*fn)(double x, double y)) { menu_fn = fn; }

static struct panel_place place;
/* The room other panels leave on the output, in its own units (measure()); 0 until measured. */
static int free_w, free_h;
static struct wl_surface *measure_surface;
static struct zwlr_layer_surface_v1 *measure_layer;
static int measured;
/* The surface was seen on another output: its shadow is cut at the deck's own edges. */
static int spilled;
/* What is cut from the picture's left, top, right and bottom, in the output's units. */
static int cut_left, cut_top, cut_right, cut_bottom;
static int held_back; /* platform_hold */

static struct wp_viewporter *viewporter;
static struct wp_viewport *viewport;
static struct wp_fractional_scale_manager_v1 *fractional;
static struct wp_fractional_scale_v1 *fractional_surface;
/* The output's scaling in 120ths, as wp_fractional_scale counts it. */
static int scale120 = 120;

static struct wl_seat *seat;
static uint32_t seat_global;
static struct wl_pointer *pointer;
static struct wl_touch *touch;
static struct wl_keyboard *keyboard;
static struct wp_cursor_shape_manager_v1 *cursor_shapes;
static struct wp_cursor_shape_device_v1 *cursor_device;

static void (*contact_fn)(int contact, int what, double x, double y);
void platform_on_contact(void (*fn)(int contact, int what, double x, double y)) { contact_fn = fn; }

static double pointer_x, pointer_y;
static int pointer_down, pointer_moved;
/* The surface the pointer is on is the one drawn on, not the dimming behind it. */
static int pointer_here;
static struct { int used; int32_t id; double x, y; int moved; } fingers[MAX_FINGERS];

/* A point on the surface, in the output's units, as a contact in buffer pixels. */
static void say_contact(int contact, int what, double x, double y) {
  if (!contact_fn) return;
  if (logical_w > 0 && logical_h > 0) {
    x = x * canvas_w / logical_w;
    y = y * canvas_h / logical_h;
  }
  contact_fn(contact, what, x, y);
}

static void lift_pointer(void) {
  if (pointer_down) say_contact(POINTER_CONTACT, 0, 0, 0);
  pointer_down = pointer_moved = 0;
}
static void lift_fingers(void) {
  for (int i = 0; i < MAX_FINGERS; i++) {
    if (fingers[i].used) say_contact(FINGER_CONTACT + i, 0, 0, 0);
    fingers[i].used = 0;
  }
}

/* The wheel, in 120ths of a notch, not yet a whole one. */
static int wheel_left;

static void pointer_enter(void *data, struct wl_pointer *p, uint32_t serial, struct wl_surface *s, wl_fixed_t x, wl_fixed_t y) {
  (void)data;
  pointer_x = wl_fixed_to_double(x);
  pointer_y = wl_fixed_to_double(y);
  pointer_here = s == surface;
  wheel_left = 0;
  if (place.overlay && entered_fn) entered_fn(!pointer_here, pointer_x, pointer_y);
  if (!cursor_shapes) return;
  if (!cursor_device) cursor_device = wp_cursor_shape_manager_v1_get_pointer(cursor_shapes, p);
  wp_cursor_shape_device_v1_set_shape(cursor_device, serial, WP_CURSOR_SHAPE_DEVICE_V1_SHAPE_DEFAULT);
}
static void pointer_leave(void *data, struct wl_pointer *p, uint32_t serial, struct wl_surface *s) {
  (void)data; (void)p; (void)serial; (void)s;
  lift_pointer();
}
static void pointer_motion(void *data, struct wl_pointer *p, uint32_t time, wl_fixed_t x, wl_fixed_t y) {
  (void)data; (void)p; (void)time;
  pointer_x = wl_fixed_to_double(x);
  pointer_y = wl_fixed_to_double(y);
  pointer_moved = pointer_down;
}
#define LEFT_BUTTON 0x110  /* BTN_LEFT */
#define RIGHT_BUTTON 0x111 /* BTN_RIGHT */
static void pointer_button(void *data, struct wl_pointer *p, uint32_t serial, uint32_t time, uint32_t button, uint32_t state) {
  (void)data; (void)p; (void)serial; (void)time;
  if (button == RIGHT_BUTTON && state && menu_fn && place.on && !place.overlay && pointer_here && logical_w > 0 && logical_h > 0)
    menu_fn(pointer_x * canvas_w / logical_w, pointer_y * canvas_h / logical_h);
  if (button != LEFT_BUTTON) return;
  if (!state) { lift_pointer(); return; }
  if (pointer_down || !pointer_here) return;
  pointer_down = 1;
  say_contact(POINTER_CONTACT, 1, pointer_x, pointer_y);
}
/*
 * The wheel, one frame at a time. A wheel says notches (120ths, or whole ones
 * before wl_pointer 8); a touchpad only a distance, 15 of which a notch is.
 * Small movements add up to notches. **A frame that is a notch or more is one
 * step**: desktops multiply a wheel's notches by the person's scroll speed, and
 * one click of the wheel has to stay one step.
 */
static int wheel_120, wheel_said;
static double wheel_distance;
static void pointer_axis(void *data, struct wl_pointer *p, uint32_t time, uint32_t axis, wl_fixed_t value) {
  (void)data; (void)p; (void)time;
  if (axis == WL_POINTER_AXIS_VERTICAL_SCROLL) wheel_distance += wl_fixed_to_double(value);
}
static void wheel_frame(void) {
  int moved = wheel_said ? wheel_120 : (int)(wheel_distance * 8);
  wheel_120 = wheel_said = 0;
  wheel_distance = 0;
  if (!moved || !place.on || !pointer_here) return;
  /* Turned back: what was left of the other way is nothing. */
  if ((moved > 0) != (wheel_left > 0)) wheel_left = 0;
  int notches;
  if (moved >= 120 || moved <= -120) {
    notches = moved > 0 ? 1 : -1;
    wheel_left = 0;
  } else {
    wheel_left += moved;
    notches = wheel_left / 120;
    wheel_left -= notches * 120;
  }
  if (!notches || !wheel_fn || logical_w <= 0 || logical_h <= 0) return;
  /* Wayland counts down as more; a level counts up. */
  wheel_fn(pointer_x * canvas_w / logical_w, pointer_y * canvas_h / logical_h, -notches);
}
static void pointer_frame(void *data, struct wl_pointer *p) {
  (void)data; (void)p;
  if (pointer_moved && pointer_down) say_contact(POINTER_CONTACT, 2, pointer_x, pointer_y);
  pointer_moved = 0;
  wheel_frame();
}
static void pointer_axis_source(void *data, struct wl_pointer *p, uint32_t source) { (void)data; (void)p; (void)source; }
static void pointer_axis_stop(void *data, struct wl_pointer *p, uint32_t time, uint32_t axis) {
  (void)data; (void)p; (void)time; (void)axis;
  wheel_left = 0;
}
static void pointer_axis_value120(void *data, struct wl_pointer *p, uint32_t axis, int32_t value) {
  (void)data; (void)p;
  if (axis != WL_POINTER_AXIS_VERTICAL_SCROLL) return;
  wheel_120 += value;
  wheel_said = 1;
}
static void pointer_axis_discrete(void *data, struct wl_pointer *p, uint32_t axis, int32_t steps) { pointer_axis_value120(data, p, axis, steps * 120); }
/* Designated, as the output listener: later versions of wl_pointer have more events, none asked for (bound at 8). */
static const struct wl_pointer_listener pointer_listener = {
  .enter = pointer_enter, .leave = pointer_leave, .motion = pointer_motion, .button = pointer_button, .axis = pointer_axis,
  .frame = pointer_frame, .axis_source = pointer_axis_source, .axis_stop = pointer_axis_stop, .axis_discrete = pointer_axis_discrete, .axis_value120 = pointer_axis_value120,
};

static int finger_slot(int32_t id) {
  for (int i = 0; i < MAX_FINGERS; i++)
    if (fingers[i].used && fingers[i].id == id) return i;
  return -1;
}
static void touch_down(void *data, struct wl_touch *t, uint32_t serial, uint32_t time, struct wl_surface *s, int32_t id, wl_fixed_t x, wl_fixed_t y) {
  (void)data; (void)t; (void)serial; (void)time;
  if (s != surface) return;
  for (int i = 0; i < MAX_FINGERS; i++) {
    if (fingers[i].used) continue;
    fingers[i].used = 1;
    fingers[i].id = id;
    fingers[i].moved = 0;
    say_contact(FINGER_CONTACT + i, 1, wl_fixed_to_double(x), wl_fixed_to_double(y));
    return;
  }
}
static void touch_up(void *data, struct wl_touch *t, uint32_t serial, uint32_t time, int32_t id) {
  (void)data; (void)t; (void)serial; (void)time;
  int i = finger_slot(id);
  if (i < 0) return;
  fingers[i].used = 0;
  say_contact(FINGER_CONTACT + i, 0, 0, 0);
}
static void touch_motion(void *data, struct wl_touch *t, uint32_t time, int32_t id, wl_fixed_t x, wl_fixed_t y) {
  (void)data; (void)t; (void)time;
  int i = finger_slot(id);
  if (i < 0) return;
  fingers[i].x = wl_fixed_to_double(x);
  fingers[i].y = wl_fixed_to_double(y);
  fingers[i].moved = 1;
}
static void touch_frame(void *data, struct wl_touch *t) {
  (void)data; (void)t;
  for (int i = 0; i < MAX_FINGERS; i++) {
    if (fingers[i].used && fingers[i].moved) say_contact(FINGER_CONTACT + i, 2, fingers[i].x, fingers[i].y);
    fingers[i].moved = 0;
  }
}
static void touch_cancel(void *data, struct wl_touch *t) {
  (void)data; (void)t;
  lift_fingers();
}
static void touch_shape(void *data, struct wl_touch *t, int32_t id, wl_fixed_t major, wl_fixed_t minor) { (void)data; (void)t; (void)id; (void)major; (void)minor; }
static void touch_orientation(void *data, struct wl_touch *t, int32_t id, wl_fixed_t angle) { (void)data; (void)t; (void)id; (void)angle; }
static const struct wl_touch_listener touch_listener = { .down = touch_down, .up = touch_up, .motion = touch_motion, .frame = touch_frame, .cancel = touch_cancel,
                                                         .shape = touch_shape, .orientation = touch_orientation };

/* The keyboard, only for Esc while the placing overlay has it. */
static void key_keymap(void *data, struct wl_keyboard *k, uint32_t format, int32_t fd, uint32_t size) {
  (void)data; (void)k; (void)format; (void)size;
  close(fd);
}
static void key_enter(void *data, struct wl_keyboard *k, uint32_t serial, struct wl_surface *s, struct wl_array *keys) { (void)data; (void)k; (void)serial; (void)s; (void)keys; }
static void key_leave(void *data, struct wl_keyboard *k, uint32_t serial, struct wl_surface *s) { (void)data; (void)k; (void)serial; (void)s; }
static void key_key(void *data, struct wl_keyboard *k, uint32_t serial, uint32_t time, uint32_t key, uint32_t state) {
  (void)data; (void)k; (void)serial; (void)time;
  if (key == 1 /* KEY_ESC */ && state && esc_fn) esc_fn();
}
static void key_modifiers(void *data, struct wl_keyboard *k, uint32_t serial, uint32_t a, uint32_t b, uint32_t c, uint32_t d) {
  (void)data; (void)k; (void)serial; (void)a; (void)b; (void)c; (void)d;
}
static void key_repeat(void *data, struct wl_keyboard *k, int32_t rate, int32_t delay) { (void)data; (void)k; (void)rate; (void)delay; }
static const struct wl_keyboard_listener keyboard_listener = { .keymap = key_keymap, .enter = key_enter, .leave = key_leave, .key = key_key,
                                                               .modifiers = key_modifiers, .repeat_info = key_repeat };

static void drop_pointer(void) {
  lift_pointer();
  if (cursor_device) wp_cursor_shape_device_v1_destroy(cursor_device);
  if (pointer) wl_pointer_release(pointer);
  cursor_device = NULL;
  pointer = NULL;
}
static void drop_touch(void) {
  lift_fingers();
  if (touch) wl_touch_release(touch);
  touch = NULL;
}
/* A mouse or touchscreen plugged in or gone. */
static void seat_capabilities(void *data, struct wl_seat *s, uint32_t has) {
  (void)data;
  if (!(has & WL_SEAT_CAPABILITY_POINTER)) drop_pointer();
  else if (!pointer) {
    pointer = wl_seat_get_pointer(s);
    wl_pointer_add_listener(pointer, &pointer_listener, NULL);
  }
  if (place.keyboard && (has & WL_SEAT_CAPABILITY_KEYBOARD) && !keyboard) {
    keyboard = wl_seat_get_keyboard(s);
    wl_keyboard_add_listener(keyboard, &keyboard_listener, NULL);
  }
  if (!(has & WL_SEAT_CAPABILITY_TOUCH)) drop_touch();
  else if (!touch) {
    touch = wl_seat_get_touch(s);
    wl_touch_add_listener(touch, &touch_listener, NULL);
  }
}
static void seat_name(void *data, struct wl_seat *s, const char *name) { (void)data; (void)s; (void)name; }
static const struct wl_seat_listener seat_listener = { .capabilities = seat_capabilities, .name = seat_name };

static void preferred_scale(void *data, struct wp_fractional_scale_v1 *f, uint32_t scale) {
  (void)data; (void)f;
  if (scale == 0 || (int)scale == scale120) return;
  scale120 = (int)scale;
  size_changed = 1;
  /* Whole pixels at the new scaling are another size. */
  if (place.on && layer_surface && surface && target) {
    apply_place();
    wl_surface_commit(surface);
  }
}
static const struct wp_fractional_scale_v1_listener fractional_listener = { preferred_scale };

/* A placed deck or the placing overlay: pressed through the desktop, and drawn at the screen's real pixels. */
static int on_desktop(void) { return place.on || place.overlay; }

/* Whether it can be drawn at the screen's real pixels; else at a whole scale, as a whole screen is. */
static int real_pixels(void) { return on_desktop() && viewporter && fractional; }

/* ---- outputs ---- */

/* The target is another size, or, for a window through X11, has another mode or is turned: a surface is told that by events of its own. */
static int output_resized;

static void output_geometry(void *data, struct wl_output *o, int32_t x, int32_t y, int32_t pw, int32_t ph, int32_t subpixel,
                            const char *make, const char *model, int32_t transform) {
  (void)x; (void)y; (void)pw; (void)ph; (void)subpixel; (void)make; (void)model; (void)o;
  struct output *out = data;
  if (on_x11 && out == target && out->transform != transform) output_resized = 1;
  out->transform = transform;
}
static void output_mode(void *data, struct wl_output *o, uint32_t flags, int32_t w, int32_t h, int32_t refresh) {
  (void)o; (void)refresh;
  if (!(flags & WL_OUTPUT_MODE_CURRENT)) return;
  struct output *out = data;
  if (on_x11 && out == target && (out->mode_w != w || out->mode_h != h)) output_resized = 1;
  out->mode_w = w;
  out->mode_h = h;
}
static void output_done(void *data, struct wl_output *o) { (void)data; (void)o; }
static void output_scale(void *data, struct wl_output *o, int32_t factor) {
  (void)o;
  ((struct output *)data)->scale = factor > 0 ? factor : 1;
}
/* Designated, so headers with or without wl_output's later events (name, description) build alike. */
static const struct wl_output_listener output_listener = { .geometry = output_geometry, .mode = output_mode, .done = output_done, .scale = output_scale };

static void xdg_output_position(void *data, struct zxdg_output_v1 *x, int32_t at_x, int32_t at_y) {
  (void)x;
  struct output *o = data;
  /* A layer surface goes with its screen; a window through X11 is put where that is. */
  if (on_x11 && o == target && (o->logical_x != at_x || o->logical_y != at_y)) output_resized = 1;
  o->logical_x = at_x;
  o->logical_y = at_y;
}
static void xdg_output_size(void *data, struct zxdg_output_v1 *x, int32_t w, int32_t h) {
  (void)x;
  struct output *o = data;
  if (o == target && (o->logical_w != w || o->logical_h != h)) output_resized = 1;
  o->logical_w = w;
  o->logical_h = h;
}
static void xdg_output_done(void *data, struct zxdg_output_v1 *x) { (void)data; (void)x; }
static void xdg_output_name(void *data, struct zxdg_output_v1 *x, const char *name) {
  (void)x;
  struct output *o = data;
  snprintf(o->name, sizeof o->name, "%s", name);
  /* The name as given wins over mutter's spelling of it, should both be announced while waiting. */
  if (waiting) {
    int rank = output_name_rank(o->name, target_name);
    if (rank && (!announced || rank > output_name_rank(announced->name, target_name))) announced = o;
  }
}
static void xdg_output_description(void *data, struct zxdg_output_v1 *x, const char *d) { (void)data; (void)x; (void)d; }
static const struct zxdg_output_v1_listener xdg_output_listener = {
  xdg_output_position, xdg_output_size, xdg_output_done, xdg_output_name, xdg_output_description,
};

/* ---- registry ---- */

static uint32_t min_u32(uint32_t a, uint32_t b) { return a < b ? a : b; }

static void registry_global(void *data, struct wl_registry *r, uint32_t name, const char *interface, uint32_t version) {
  (void)data;
  if (!strcmp(interface, wl_compositor_interface.name)) {
    compositor_version = min_u32(version, 4);
    compositor = wl_registry_bind(r, name, &wl_compositor_interface, compositor_version);
  } else if (!strcmp(interface, wl_shm_interface.name)) {
    shm = wl_registry_bind(r, name, &wl_shm_interface, 1);
  } else if (!strcmp(interface, zwlr_layer_shell_v1_interface.name)) {
    layer_shell = wl_registry_bind(r, name, &zwlr_layer_shell_v1_interface, min_u32(version, 4));
  } else if (!strcmp(interface, xdg_wm_base_interface.name)) {
    wm_base = wl_registry_bind(r, name, &xdg_wm_base_interface, 1);
  } else if (!strcmp(interface, zxdg_output_manager_v1_interface.name)) {
    output_manager = wl_registry_bind(r, name, &zxdg_output_manager_v1_interface, min_u32(version, 3));
  } else if (on_desktop() && !on_x11 && !strcmp(interface, wl_seat_interface.name) && !seat) {
    seat = wl_registry_bind(r, name, &wl_seat_interface, min_u32(version, 8));
    seat_global = name;
    wl_seat_add_listener(seat, &seat_listener, NULL);
  } else if (on_desktop() && !strcmp(interface, wp_viewporter_interface.name)) {
    viewporter = wl_registry_bind(r, name, &wp_viewporter_interface, 1);
  } else if (on_desktop() && !strcmp(interface, wp_fractional_scale_manager_v1_interface.name)) {
    fractional = wl_registry_bind(r, name, &wp_fractional_scale_manager_v1_interface, 1);
  } else if (on_desktop() && !strcmp(interface, wp_cursor_shape_manager_v1_interface.name)) {
    cursor_shapes = wl_registry_bind(r, name, &wp_cursor_shape_manager_v1_interface, 1);
  } else if (!strcmp(interface, wl_output_interface.name)) {
    struct output *o = NULL;
    for (int i = 0; i < MAX_OUTPUTS && !o; i++)
      if (!outputs[i].wl) o = &outputs[i];
    if (!o) return;
    o->global = name;
    o->scale = 1;
    o->name[0] = 0;
    o->wl = wl_registry_bind(r, name, &wl_output_interface, min_u32(version, 2));
    wl_output_add_listener(o->wl, &output_listener, o);
    /* After start-up, its name is asked for at once (at start-up, platform_open asks for all). */
    if (output_manager && target_name[0]) {
      o->xdg = zxdg_output_manager_v1_get_xdg_output(output_manager, o->wl);
      zxdg_output_v1_add_listener(o->xdg, &xdg_output_listener, o);
    }
  }
}

static void drop_seat(void) {
  drop_pointer();
  drop_touch();
  if (keyboard) wl_keyboard_release(keyboard);
  keyboard = NULL;
  wl_seat_destroy(seat);
  seat = NULL;
}

static void registry_global_remove(void *data, struct wl_registry *r, uint32_t name) {
  (void)data; (void)r;
  if (seat && name == seat_global) drop_seat();
  for (int i = 0; i < MAX_OUTPUTS; i++) {
    struct output *o = &outputs[i];
    if (!o->wl || o->global != name) continue;
    if (o == target) {
      target_removed = 1;
      target = NULL;
    }
    if (o == announced) announced = NULL;
    if (o->xdg) zxdg_output_v1_destroy(o->xdg);
    wl_output_destroy(o->wl);
    memset(o, 0, sizeof *o);
  }
}
static const struct wl_registry_listener registry_listener = { registry_global, registry_global_remove };

/* ---- surfaces ---- */

static void layer_configure(void *data, struct zwlr_layer_surface_v1 *s, uint32_t serial, uint32_t w, uint32_t h) {
  (void)data;
  zwlr_layer_surface_v1_ack_configure(s, serial);
  if ((int)w != logical_w || (int)h != logical_h) size_changed = 1;
  logical_w = (int)w;
  logical_h = (int)h;
  configured = 1;
}
static void layer_closed(void *data, struct zwlr_layer_surface_v1 *s) {
  (void)data; (void)s;
  closed_by_compositor = 1;
}
static const struct zwlr_layer_surface_v1_listener layer_listener = { layer_configure, layer_closed };

static void wm_ping(void *data, struct xdg_wm_base *b, uint32_t serial) {
  (void)data;
  xdg_wm_base_pong(b, serial);
}
static const struct xdg_wm_base_listener wm_listener = { wm_ping };

static int pending_w, pending_h;
static void toplevel_configure(void *data, struct xdg_toplevel *t, int32_t w, int32_t h, struct wl_array *states) {
  (void)data; (void)t; (void)states;
  pending_w = w;
  pending_h = h;
}
static void toplevel_close(void *data, struct xdg_toplevel *t) {
  (void)data; (void)t;
  closed_by_compositor = 1;
}
static const struct xdg_toplevel_listener toplevel_listener = { .configure = toplevel_configure, .close = toplevel_close };

static void xdg_surface_configure(void *data, struct xdg_surface *s, uint32_t serial) {
  (void)data;
  xdg_surface_ack_configure(s, serial);
  if (pending_w > 0 && pending_h > 0) {
    if (pending_w != logical_w || pending_h != logical_h) size_changed = 1;
    logical_w = pending_w;
    logical_h = pending_h;
    configured = 1;
  }
}
static const struct xdg_surface_listener xdg_surface_listener = { xdg_surface_configure };

/* ---- buffers ---- */

static void buffer_release(void *data, struct wl_buffer *b) {
  (void)b;
  ((struct buffer *)data)->busy = 0;
}
static const struct wl_buffer_listener buffer_listener = { buffer_release };

static void free_shm_buffers(void) {
  for (int i = 0; i < 2; i++) {
    if (buffers[i].wl) wl_buffer_destroy(buffers[i].wl);
    if (buffers[i].pixels) munmap(buffers[i].pixels, buffers[i].size);
    memset(&buffers[i], 0, sizeof buffers[i]);
  }
}

static void free_buffers(void) {
  free_shm_buffers();
  free(canvas);
  canvas = NULL;
}

/* Whether the page's background lets what is behind the screen through: then
 * no part of the surface is declared opaque. */
static int translucent;

/* The surface's opaque region, as the background is: all of it, or none.
 * Double-buffered: it takes effect with the next commit. */
static void set_opaque_region(void) {
  if (!surface) return;
  if (translucent || on_desktop() || logical_w <= 0 || logical_h <= 0) {
    wl_surface_set_opaque_region(surface, NULL);
    return;
  }
  struct wl_region *region = wl_compositor_create_region(compositor);
  wl_region_add(region, 0, 0, logical_w, logical_h);
  wl_surface_set_opaque_region(surface, region);
  wl_region_destroy(region);
}

/* The two buffers handed to the compositor, for the canvas as it is. */
static int make_shm_buffers(int w, int h, char *err, size_t errlen) {
  free_shm_buffers();
  size_t stride = (size_t)w * 4, size = stride * (size_t)h;
  for (int i = 0; i < 2; i++) {
    int fd = memfd_create("deckhand-panel", MFD_CLOEXEC);
    if (fd < 0 || ftruncate(fd, (off_t)size) < 0) {
      snprintf(err, errlen, "cannot make a shared-memory buffer: %s", strerror(errno));
      if (fd >= 0) close(fd);
      return 4;
    }
    void *px = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (px == MAP_FAILED) { close(fd); snprintf(err, errlen, "cannot map a buffer"); return 4; }
    struct wl_shm_pool *pool = wl_shm_create_pool(shm, fd, (int32_t)size);
    buffers[i].wl = wl_shm_pool_create_buffer(pool, 0, w, h, (int32_t)stride, WL_SHM_FORMAT_ARGB8888);
    wl_buffer_add_listener(buffers[i].wl, &buffer_listener, &buffers[i]);
    wl_shm_pool_destroy(pool);
    close(fd);
    buffers[i].pixels = px;
    buffers[i].size = size;
    buffers[i].stale = 1;
    buffers[i].stale_x0 = buffers[i].stale_y0 = 0;
    buffers[i].stale_x1 = w;
    buffers[i].stale_y1 = h;
  }
  return 0;
}

static int make_buffers(int w, int h, char *err, size_t errlen) {
  free_buffers();
  /* Zeroes would be clear in an ARGB8888 buffer; panel.c fills the background
   * after every open and resize, before anything is shown. */
  canvas = calloc((size_t)w * h, 4);
  if (!canvas) { snprintf(err, errlen, "out of memory"); return 5; }
  canvas_w = w;
  canvas_h = h;
  return on_x11 ? 0 : make_shm_buffers(w, h, err, errlen);
}

/* The output's units as its pixels, at its scaling. */
static int pixels(int units) { return (units * scale120 + 60) / 120; }

static int fit_surface(struct panel_output *info, char *err, size_t errlen) {
  int scale = target->scale > 0 ? target->scale : 1;
  info->transform = target->transform;
  if (real_pixels()) {
    /* The buffer in the screen's own pixels, shown at the surface's size: the compositor has nothing to scale. */
    if (!viewport) viewport = wp_viewporter_get_viewport(viewporter, surface);
    wp_viewport_set_destination(viewport, logical_w, logical_h);
    info->width = pixels(logical_w);
    info->height = pixels(logical_h);
    info->scale = scale120 / 120.0;
    scale = 1;
  } else {
    if (on_desktop()) scale120 = scale * 120;
    info->width = logical_w * scale;
    info->height = logical_h * scale;
    info->scale = scale;
  }
  info->picture_w = info->width;
  info->picture_h = info->height;
  info->cut_x = info->cut_y = 0;
  if (place.on) {
    info->picture_w = pixels(place.shadow_left + place.w + place.shadow_right);
    info->picture_h = pixels(place.shadow_top + place.h + place.shadow_bottom);
    /* From the deck's own edge at its corner, which is where it is drawn to the pixel (src/deck-place.ts rounds alike). */
    int x = pixels(place.shadow_left), y = pixels(place.shadow_top);
    info->cut_x = place.right ? x + pixels(place.w) + pixels(place.shadow_right - cut_right) - info->width : x - pixels(place.shadow_left - cut_left);
    info->cut_y = place.bottom ? y + pixels(place.h) + pixels(place.shadow_bottom - cut_bottom) - info->height : y - pixels(place.shadow_top - cut_top);
  }
  if (compositor_version >= 3) wl_surface_set_buffer_scale(surface, scale);
  set_opaque_region();
  return make_buffers(info->width, info->height, err, errlen);
}

/* The output `name` names: as given, else as mutter spells it (output-name.h). */
static struct output *find_output(const char *name) {
  const char *names[MAX_OUTPUTS];
  for (int i = 0; i < MAX_OUTPUTS; i++) names[i] = outputs[i].wl ? outputs[i].name : NULL;
  int at = output_pick(names, MAX_OUTPUTS, name);
  return at < 0 ? NULL : &outputs[at];
}

/* ---- platform.h ---- */

static struct panel_output *current;
static void make_surface(struct panel_output *info);
static void start_surface(struct panel_output *info);
static void end_measure(void);
static int open_x11(struct panel_output *info, char *err, size_t errlen);
static void x11_entered(double x, double y);

int platform_open(const char *name, const struct panel_place *at, struct panel_output *info, char *err, size_t errlen) {
  place = *at;
  display = wl_display_connect(NULL);
  if (!display) { snprintf(err, errlen, "no Wayland display"); return 4; }
  registry = wl_display_get_registry(display);
  wl_registry_add_listener(registry, &registry_listener, NULL);
  wl_display_roundtrip(display);
  if (!compositor || !shm) { snprintf(err, errlen, "the compositor lacks wl_compositor or wl_shm"); return 4; }
  if (!output_manager) { snprintf(err, errlen, "the compositor has no xdg-output, so outputs cannot be found by name"); return 4; }
  snprintf(target_name, sizeof target_name, "%s", name);
  for (int i = 0; i < MAX_OUTPUTS; i++) {
    if (!outputs[i].wl) continue;
    outputs[i].xdg = zxdg_output_manager_v1_get_xdg_output(output_manager, outputs[i].wl);
    zxdg_output_v1_add_listener(outputs[i].xdg, &xdg_output_listener, &outputs[i]);
  }
  wl_display_roundtrip(display);
  target = find_output(name);
  if (!target) { snprintf(err, errlen, "no output named %s", name); return 2; }

  if (!layer_shell) {
    const struct x11_input pressed = { contact_fn, place.on ? wheel_fn : NULL, place.on ? menu_fn : NULL, place.overlay ? x11_entered : NULL };
    if (x11_open(on_desktop() ? &pressed : NULL)) {
      int code = open_x11(info, err, errlen);
      if (code != 3 || on_desktop()) return code;
      /* X11 is there and cannot show it. A deck that fills its output has another way, if that has not gone meanwhile. */
      x11_close();
      on_x11 = 0;
      info->pixels_w = info->pixels_h = 0;
      if (!target) { snprintf(err, errlen, "no output named %s", name); return 2; }
    }
  }
  if (!layer_shell && !wm_base) { snprintf(err, errlen, "the compositor has neither layer-shell nor xdg-shell"); return 4; }
  if (on_desktop() && !layer_shell) { snprintf(err, errlen, "this desktop has no way to place a deck on a screen (neither layer-shell nor X11)"); return 6; }
  if (wm_base) xdg_wm_base_add_listener(wm_base, &wm_listener, NULL);
  start_surface(info);
  while (!configured && !closed_by_compositor) {
    if (wl_display_dispatch(display) < 0) { snprintf(err, errlen, "lost the Wayland connection"); return 4; }
    if (measured || dim_shown) {
      end_measure();
      dim_shown = 0;
      make_surface(info);
    }
  }
  if (closed_by_compositor || logical_w <= 0 || logical_h <= 0) { snprintf(err, errlen, "the compositor would not show the surface"); return 3; }
  size_changed = 0;
  surface_new = 0;
  snprintf(info->name, sizeof info->name, "%s", name);
  current = info;
  return fit_surface(info, err, errlen);
}

static void measure_configure(void *data, struct zwlr_layer_surface_v1 *s, uint32_t serial, uint32_t w, uint32_t h) {
  (void)data;
  zwlr_layer_surface_v1_ack_configure(s, serial);
  free_w = (int)w;
  free_h = (int)h;
  measured = 1;
}
static void measure_closed(void *data, struct zwlr_layer_surface_v1 *s) {
  (void)data; (void)s;
  measured = 1;
}
static const struct zwlr_layer_surface_v1_listener measure_listener = { measure_configure, measure_closed };

/* Ask how much room other panels leave on the output: a surface that wants all of it is told its
 * size before it is ever shown, and it never is. */
static void measure(void) {
  measured = 0;
  free_w = free_h = 0;
  measure_surface = wl_compositor_create_surface(compositor);
  measure_layer = zwlr_layer_shell_v1_get_layer_surface(layer_shell, measure_surface, target->wl, ZWLR_LAYER_SHELL_V1_LAYER_OVERLAY, "deckhand-panel");
  zwlr_layer_surface_v1_add_listener(measure_layer, &measure_listener, NULL);
  zwlr_layer_surface_v1_set_anchor(measure_layer, ZWLR_LAYER_SURFACE_V1_ANCHOR_TOP | ZWLR_LAYER_SURFACE_V1_ANCHOR_BOTTOM |
                                                      ZWLR_LAYER_SURFACE_V1_ANCHOR_LEFT | ZWLR_LAYER_SURFACE_V1_ANCHOR_RIGHT);
  zwlr_layer_surface_v1_set_exclusive_zone(measure_layer, 0);
  zwlr_layer_surface_v1_set_keyboard_interactivity(measure_layer, ZWLR_LAYER_SURFACE_V1_KEYBOARD_INTERACTIVITY_NONE);
  zwlr_layer_surface_v1_set_size(measure_layer, 0, 0);
  wl_surface_commit(measure_surface);
}
static void end_measure(void) {
  measured = 0;
  if (measure_layer) zwlr_layer_surface_v1_destroy(measure_layer);
  if (measure_surface) wl_surface_destroy(measure_surface);
  measure_layer = NULL;
  measure_surface = NULL;
}

/* The dimming has been on the screen for a frame, so a pointer that was there has been told where on it: the
 * overlay can go over it. */
static void dim_frame_done(void *data, struct wl_callback *cb, uint32_t time) {
  (void)data; (void)time;
  wl_callback_destroy(cb);
  dim_frame = NULL;
  dim_shown = 1;
}
static const struct wl_callback_listener dim_frame_listener = { dim_frame_done };

static void end_ask(void) {
  if (ask_popup) xdg_popup_destroy(ask_popup);
  if (ask_xdg) xdg_surface_destroy(ask_xdg);
  if (ask_surface) wl_surface_destroy(ask_surface);
  ask_popup = NULL;
  ask_xdg = NULL;
  ask_surface = NULL;
}
static void ask_configure(void *data, struct xdg_popup *p, int32_t x, int32_t y, int32_t w, int32_t h) {
  (void)data; (void)p; (void)w; (void)h;
  start_x = x > 0 ? x : 0;
  start_y = y > 0 ? y : 0;
}
static void ask_done(void *data, struct xdg_popup *p) { (void)data; (void)p; }
/* Designated: later versions have one more event, not asked for (bound at 1). */
static const struct xdg_popup_listener ask_listener = { .configure = ask_configure, .popup_done = ask_done };
/* After where it would be: all that was wanted. It never had a picture, so it was never there. */
static void ask_told(void *data, struct xdg_surface *x, uint32_t serial) {
  (void)data;
  xdg_surface_ack_configure(x, serial);
  end_ask();
}
static const struct xdg_surface_listener ask_xdg_listener = { ask_told };

/* Where the room starts on the output: a popup of one unit at the dimming's corner, which is the screen's, free to slide. */
static void ask_start(void) {
  if (!wm_base) return;
  struct xdg_positioner *at = xdg_wm_base_create_positioner(wm_base);
  xdg_positioner_set_size(at, 1, 1);
  xdg_positioner_set_anchor_rect(at, 0, 0, 1, 1);
  xdg_positioner_set_anchor(at, XDG_POSITIONER_ANCHOR_TOP_LEFT);
  xdg_positioner_set_gravity(at, XDG_POSITIONER_GRAVITY_BOTTOM_RIGHT);
  xdg_positioner_set_constraint_adjustment(at, XDG_POSITIONER_CONSTRAINT_ADJUSTMENT_SLIDE_X | XDG_POSITIONER_CONSTRAINT_ADJUSTMENT_SLIDE_Y);
  ask_surface = wl_compositor_create_surface(compositor);
  ask_xdg = xdg_wm_base_get_xdg_surface(wm_base, ask_surface);
  xdg_surface_add_listener(ask_xdg, &ask_xdg_listener, NULL);
  ask_popup = xdg_surface_get_popup(ask_xdg, NULL, at);
  xdg_popup_add_listener(ask_popup, &ask_listener, NULL);
  zwlr_layer_surface_v1_get_popup(dim_layer, ask_popup);
  xdg_positioner_destroy(at);
  wl_surface_commit(ask_surface);
}

static void dim_configure(void *data, struct zwlr_layer_surface_v1 *s, uint32_t serial, uint32_t w, uint32_t h) {
  (void)data;
  zwlr_layer_surface_v1_ack_configure(s, serial);
  if ((int)w == dim_w && (int)h == dim_h) return;
  int first = dim_w == 0;
  dim_w = (int)w;
  dim_h = (int)h;
  wp_viewport_set_destination(dim_viewport, dim_w, dim_h);
  wl_surface_attach(dim_surface, dim_buffer, 0, 0);
  wl_surface_damage(dim_surface, 0, 0, INT32_MAX, INT32_MAX);
  if (first) {
    dim_frame = wl_surface_frame(dim_surface);
    wl_callback_add_listener(dim_frame, &dim_frame_listener, NULL);
  }
  wl_surface_commit(dim_surface);
  if (first) ask_start();
}
/* Its output went, which is heard of by itself. */
static void dim_closed(void *data, struct zwlr_layer_surface_v1 *s) { (void)data; (void)s; }
static const struct zwlr_layer_surface_v1_listener dim_listener = { dim_configure, dim_closed };

static void make_dim(void) {
  if (!dim_pixel) {
    int fd = memfd_create("deckhand-panel", MFD_CLOEXEC);
    void *px = fd < 0 || ftruncate(fd, 4) < 0 ? MAP_FAILED : mmap(NULL, 4, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (px == MAP_FAILED) {
      if (fd >= 0) close(fd);
      dim_shown = 1; /* no dimming is no reason for no overlay */
      return;
    }
    struct wl_shm_pool *pool = wl_shm_create_pool(shm, fd, 4);
    dim_buffer = wl_shm_pool_create_buffer(pool, 0, 1, 1, 4, WL_SHM_FORMAT_ARGB8888);
    wl_shm_pool_destroy(pool);
    close(fd);
    dim_pixel = px;
    *dim_pixel = dim_colour;
  }
  dim_w = dim_h = dim_shown = start_x = start_y = 0;
  dim_surface = wl_compositor_create_surface(compositor);
  dim_viewport = wp_viewporter_get_viewport(viewporter, dim_surface);
  dim_layer = zwlr_layer_shell_v1_get_layer_surface(layer_shell, dim_surface, target->wl, ZWLR_LAYER_SHELL_V1_LAYER_TOP, "deckhand-panel");
  zwlr_layer_surface_v1_add_listener(dim_layer, &dim_listener, NULL);
  zwlr_layer_surface_v1_set_anchor(dim_layer, ZWLR_LAYER_SURFACE_V1_ANCHOR_TOP | ZWLR_LAYER_SURFACE_V1_ANCHOR_BOTTOM |
                                                  ZWLR_LAYER_SURFACE_V1_ANCHOR_LEFT | ZWLR_LAYER_SURFACE_V1_ANCHOR_RIGHT);
  zwlr_layer_surface_v1_set_exclusive_zone(dim_layer, -1);
  zwlr_layer_surface_v1_set_keyboard_interactivity(dim_layer, ZWLR_LAYER_SURFACE_V1_KEYBOARD_INTERACTIVITY_NONE);
  zwlr_layer_surface_v1_set_size(dim_layer, 0, 0);
  wl_surface_commit(dim_surface);
}
static void drop_dim(void) {
  end_ask();
  if (dim_frame) wl_callback_destroy(dim_frame);
  if (dim_viewport) wp_viewport_destroy(dim_viewport);
  if (dim_layer) zwlr_layer_surface_v1_destroy(dim_layer);
  if (dim_surface) wl_surface_destroy(dim_surface);
  dim_frame = NULL;
  dim_viewport = NULL;
  dim_layer = NULL;
  dim_surface = NULL;
  dim_shown = 0;
}
int platform_dim(uint32_t colour) {
  if (!viewporter || on_x11) return 0;
  dim_colour = colour;
  if (!dim_pixel || *dim_pixel == colour) return 1;
  *dim_pixel = colour;
  if (dim_surface && dim_w) {
    wl_surface_attach(dim_surface, dim_buffer, 0, 0);
    wl_surface_damage(dim_surface, 0, 0, INT32_MAX, INT32_MAX);
    wl_surface_commit(dim_surface);
  }
  return 1;
}

/* The surface on the target output, a placed deck's once the room there is known. */
static void start_surface(struct panel_output *info) {
  spilled = 0;
  if (place.on) measure();
  else if (place.overlay && viewporter) make_dim();
  else make_surface(info);
}

/*
 * What to cut from the shadow along one axis, so that none of it is past the
 * screen's edges: "near" is the deck's corner's side, "far" the other.
 * full: the output's size; room: what panels leave of it.
 */
static void cut_axis(int at, int size, int shadow_near, int shadow_far, int full, int room, int *near, int *far) {
  if (room <= 0 || room > full) room = full;
  /* Something is taken along this axis: at the deck's edge, unless the surface was seen on another output. */
  int to_near = at + (room < full && !spilled ? full - room : 0);
  int to_far = (spilled ? room : full) - at - size;
  *near = shadow_near > to_near ? shadow_near - to_near : 0;
  *far = shadow_far > to_far ? shadow_far - to_far : 0;
  if (*near > shadow_near) *near = shadow_near;
  if (*far > shadow_far) *far = shadow_far;
}

/* A length of at least this many units that is a whole number of the screen's pixels. */
static int whole_pixels(int units) {
  if (!real_pixels()) return units;
  int a = 120, b = scale120;
  while (b) { int rest = a % b; a = b; b = rest; }
  int step = 120 / a;
  return (units + step - 1) / step * step;
}

/* The surface's size as last asked for. */
static int asked_w, asked_h;

/* Put the layer surface where the place says: takes effect with the next commit. Returns whether what is cut changed. */
static int apply_place(void) {
  int l = cut_left, t = cut_top, r = cut_right, b = cut_bottom;
  int full_w = target && target->logical_w > 0 ? target->logical_w : free_w;
  int full_h = target && target->logical_h > 0 ? target->logical_h : free_h;
  if (place.right) cut_axis(place.x, place.w, place.shadow_right, place.shadow_left, full_w, free_w, &cut_right, &cut_left);
  else cut_axis(place.x, place.w, place.shadow_left, place.shadow_right, full_w, free_w, &cut_left, &cut_right);
  if (place.bottom) cut_axis(place.y, place.h, place.shadow_bottom, place.shadow_top, full_h, free_h, &cut_bottom, &cut_top);
  else cut_axis(place.y, place.h, place.shadow_top, place.shadow_bottom, full_h, free_h, &cut_top, &cut_bottom);
  int left = place.shadow_left - cut_left, right = place.shadow_right - cut_right;
  int top = place.shadow_top - cut_top, bottom = place.shadow_bottom - cut_bottom;
  zwlr_layer_surface_v1_set_anchor(layer_surface, (place.right ? ZWLR_LAYER_SURFACE_V1_ANCHOR_RIGHT : ZWLR_LAYER_SURFACE_V1_ANCHOR_LEFT) |
                                                      (place.bottom ? ZWLR_LAYER_SURFACE_V1_ANCHOR_BOTTOM : ZWLR_LAYER_SURFACE_V1_ANCHOR_TOP));
  zwlr_layer_surface_v1_set_margin(layer_surface, place.y - top, place.x - right, place.y - bottom, place.x - left);
  asked_w = whole_pixels(left + place.w + right);
  asked_h = whole_pixels(top + place.h + bottom);
  zwlr_layer_surface_v1_set_size(layer_surface, (uint32_t)asked_w, (uint32_t)asked_h);
  return l != cut_left || t != cut_top || r != cut_right || b != cut_bottom;
}

static void surface_enter(void *data, struct wl_surface *s, struct wl_output *o) {
  (void)data;
  if (s != surface || !place.on || !target || o == target->wl || spilled) return;
  spilled = 1;
  apply_place();
  wl_surface_commit(surface);
}
static void surface_leave(void *data, struct wl_surface *s, struct wl_output *o) { (void)data; (void)s; (void)o; }
/* Designated: later versions of wl_surface have more events, none asked for (bound at 4 at most). */
static const struct wl_surface_listener surface_listener = { .enter = surface_enter, .leave = surface_leave };

/* The output's scaling worked out from its sizes, so the first picture is the right size before the compositor says it. */
static void guess_scale(void) {
  int long_px = target->mode_w > target->mode_h ? target->mode_w : target->mode_h;
  int long_units = target->logical_w > target->logical_h ? target->logical_w : target->logical_h;
  if (long_px > 0 && long_units > 0) scale120 = (long_px * 120 + long_units / 2) / long_units;
}

/* The surface on the target output, committed with no buffer: its size comes
 * with the compositor's configure. */
static void make_surface(struct panel_output *info) {
  configured = 0;
  surface_new = 1;
  surface = wl_compositor_create_surface(compositor);
  if (place.on) {
    wl_surface_add_listener(surface, &surface_listener, NULL);
    if (real_pixels()) {
      guess_scale();
      fractional_surface = wp_fractional_scale_manager_v1_get_fractional_scale(fractional, surface);
      wp_fractional_scale_v1_add_listener(fractional_surface, &fractional_listener, NULL);
    }
    layer_surface = zwlr_layer_shell_v1_get_layer_surface(layer_shell, surface, target->wl,
                                                          place.above ? ZWLR_LAYER_SHELL_V1_LAYER_OVERLAY : ZWLR_LAYER_SHELL_V1_LAYER_TOP, "deckhand-panel");
    zwlr_layer_surface_v1_add_listener(layer_surface, &layer_listener, NULL);
    zwlr_layer_surface_v1_set_exclusive_zone(layer_surface, 0);
    zwlr_layer_surface_v1_set_keyboard_interactivity(layer_surface, ZWLR_LAYER_SURFACE_V1_KEYBOARD_INTERACTIVITY_NONE);
    apply_place();
    info->surface_kind = "layer-shell";
  } else if (place.overlay) {
    if (real_pixels()) {
      guess_scale();
      fractional_surface = wp_fractional_scale_manager_v1_get_fractional_scale(fractional, surface);
      wp_fractional_scale_v1_add_listener(fractional_surface, &fractional_listener, NULL);
    }
    layer_surface = zwlr_layer_shell_v1_get_layer_surface(layer_shell, surface, target->wl, ZWLR_LAYER_SHELL_V1_LAYER_OVERLAY, "deckhand-panel");
    zwlr_layer_surface_v1_add_listener(layer_surface, &layer_listener, NULL);
    zwlr_layer_surface_v1_set_anchor(layer_surface, ZWLR_LAYER_SURFACE_V1_ANCHOR_TOP | ZWLR_LAYER_SURFACE_V1_ANCHOR_BOTTOM |
                                                        ZWLR_LAYER_SURFACE_V1_ANCHOR_LEFT | ZWLR_LAYER_SURFACE_V1_ANCHOR_RIGHT);
    zwlr_layer_surface_v1_set_exclusive_zone(layer_surface, 0);
    zwlr_layer_surface_v1_set_keyboard_interactivity(layer_surface, place.keyboard ? ZWLR_LAYER_SURFACE_V1_KEYBOARD_INTERACTIVITY_EXCLUSIVE
                                                                                  : ZWLR_LAYER_SURFACE_V1_KEYBOARD_INTERACTIVITY_NONE);
    zwlr_layer_surface_v1_set_size(layer_surface, 0, 0);
    info->surface_kind = "layer-shell";
  } else if (layer_shell) {
    layer_surface = zwlr_layer_shell_v1_get_layer_surface(layer_shell, surface, target->wl, ZWLR_LAYER_SHELL_V1_LAYER_OVERLAY, "deckhand-panel");
    zwlr_layer_surface_v1_add_listener(layer_surface, &layer_listener, NULL);
    zwlr_layer_surface_v1_set_anchor(layer_surface, ZWLR_LAYER_SURFACE_V1_ANCHOR_TOP | ZWLR_LAYER_SURFACE_V1_ANCHOR_BOTTOM |
                                                        ZWLR_LAYER_SURFACE_V1_ANCHOR_LEFT | ZWLR_LAYER_SURFACE_V1_ANCHOR_RIGHT);
    zwlr_layer_surface_v1_set_exclusive_zone(layer_surface, -1);
    zwlr_layer_surface_v1_set_keyboard_interactivity(layer_surface, ZWLR_LAYER_SURFACE_V1_KEYBOARD_INTERACTIVITY_NONE);
    zwlr_layer_surface_v1_set_size(layer_surface, 0, 0);
    info->surface_kind = "layer-shell";
  } else {
    xdg_surface = xdg_wm_base_get_xdg_surface(wm_base, surface);
    xdg_surface_add_listener(xdg_surface, &xdg_surface_listener, NULL);
    toplevel = xdg_surface_get_toplevel(xdg_surface);
    xdg_toplevel_add_listener(toplevel, &toplevel_listener, NULL);
    xdg_toplevel_set_title(toplevel, "Deckhand panel");
    xdg_toplevel_set_app_id(toplevel, "io.github.juicetheforce.Deckhand.panel");
    xdg_toplevel_set_fullscreen(toplevel, target->wl);
    info->surface_kind = "fullscreen-window";
  }
  wl_surface_commit(surface);
}

/* Takes the surface down; the canvas stays, so drawing goes on meanwhile. */
static void drop_surface(void) {
  if (frame_pending) wl_callback_destroy(frame_pending);
  frame_pending = NULL;
  lift_pointer();
  lift_fingers();
  end_measure();
  drop_dim();
  free_shm_buffers();
  if (layer_surface) zwlr_layer_surface_v1_destroy(layer_surface);
  if (toplevel) xdg_toplevel_destroy(toplevel);
  if (xdg_surface) xdg_surface_destroy(xdg_surface);
  if (viewport) wp_viewport_destroy(viewport);
  if (fractional_surface) wp_fractional_scale_v1_destroy(fractional_surface);
  viewport = NULL;
  fractional_surface = NULL;
  if (surface) wl_surface_destroy(surface);
  layer_surface = NULL;
  toplevel = NULL;
  xdg_surface = NULL;
  surface = NULL;
  configured = 0;
  surface_new = 0;
}

/* ---- the window through X11 (x11.c) ---- */

/* "ready" is owed whatever is drawn: the window is new, or is back. */
static int x11_owed = 1;
/* platform_show() named an output: it is for the next dispatch, which nothing else may bring. */
static int x11_shown;

/* Put the window on the output as it is now. Returns 1 when the canvas is new and blank, or an exit code below 0. */
static int put_x11(void) {
  int turned = target->transform & 1;
  const struct x11_screen screen = { target_name, target->logical_x, target->logical_y, target->logical_w, target->logical_h,
                                     turned ? target->mode_h : target->mode_w, turned ? target->mode_w : target->mode_h };
  enum x11_fit fit = x11_fit(&screen, &place, current);
  x11_there = fit != X11_NOWHERE;
  if (!x11_there) return 0;
  int w = current->width, h = current->height;
  current->transform = target->transform;
  if (!on_desktop()) {
    /* The size a deck here is laid out for stays what the full-screen window gives it; what it is drawn at is the screen's own. */
    int scale = target->scale > 0 ? target->scale : 1;
    current->pixels_w = w;
    current->pixels_h = h;
    current->width = target->logical_w * scale;
    current->height = target->logical_h * scale;
    current->scale = scale;
  } else {
    double own = (double)screen.pixels_w / screen.units_w, was = current->screen_scale;
    current->screen_scale = own - current->scale > 0.001 || current->scale - own > 0.001 ? own : 0;
    /* From 133% to 167% the picture is the same size, and what the daemon is told of the screen is not. */
    x11_owed |= current->screen_scale != was;
  }
  if (place.overlay) {
    /* Where things are put on it is measured in the room, and between screens by where each is, so either another is another overlay. */
    static int was[6];
    int is[6] = { target->logical_x, target->logical_y };
    x11_room(&is[2], &is[3], &is[4], &is[5]);
    x11_owed |= memcmp(was, is, sizeof was) != 0;
    memcpy(was, is, sizeof was);
  }
  if (fit != X11_NEW && !x11_owed) return 0;
  x11_owed = 0;
  char err[128];
  int code = make_buffers(w, h, err, sizeof err);
  return code ? -code : 1;
}

/* The pointer came onto the overlay, which through X11 is the dimming too: a place on the whole screen. */
static void x11_entered(double x, double y) {
  if (entered_fn) entered_fn(1, x, y);
}

/* What Wayland has, without waiting for any: the outputs alone, here. */
static int read_wayland(void) {
  while (wl_display_prepare_read(display) != 0)
    if (wl_display_dispatch_pending(display) < 0) return -1;
  struct pollfd there = { .fd = wl_display_get_fd(display), .events = POLLIN };
  if (poll(&there, 1, 0) > 0) {
    if (wl_display_read_events(display) < 0) return -1;
  } else {
    wl_display_cancel_read(display);
  }
  return wl_display_dispatch_pending(display);
}

static int dispatch_x11(int *resized, int *lost) {
  x11_shown = 0;
  if (read_wayland() < 0) return 4;
  int changed = x11_dispatch();
  if (target_removed) {
    target_removed = 0;
    x11_hide();
    x11_there = 0;
    waiting = x11_owed = 1;
    *lost = 1;
  }
  if (waiting && announced) {
    target = announced;
    announced = NULL;
    waiting = 0;
  }
  if (waiting || hidden || !(changed || output_resized || !x11_there)) return 0;
  output_resized = 0;
  int put = put_x11();
  if (put < 0) return -put;
  if (put) *resized = 1;
  return 0;
}

/* How long X11 may take to have a window manager, and to agree with Wayland on the output, as the helper starts: less than the daemon waits. */
#define X11_READY_MS 3000

/* The first window through X11. All of it is there at once, but at a login, or while the screens are changing. */
static int open_x11(struct panel_output *info, char *err, size_t errlen) {
  on_x11 = 1;
  current = info;
  snprintf(info->name, sizeof info->name, "%s", target_name);
  info->surface_kind = "x11-window";
  /* The mouse and the fingers come through X11 too, and no keys come at all. */
  if (seat) drop_seat();
  struct timespec from, at;
  clock_gettime(CLOCK_MONOTONIC, &from);
  for (;;) {
    int resized = 0, lost = 0, code = dispatch_x11(&resized, &lost);
    if (code) { snprintf(err, errlen, "the window could not be made"); return code; }
    if (resized) return 0;
    clock_gettime(CLOCK_MONOTONIC, &at);
    long left = X11_READY_MS - (at.tv_sec - from.tv_sec) * 1000 - (at.tv_nsec - from.tv_nsec) / 1000000;
    if (left <= 0) { snprintf(err, errlen, "X11 has no window manager, or no screen named %s", info->name); return 3; }
    wl_display_flush(display);
    struct pollfd fds[2] = { { .fd = wl_display_get_fd(display), .events = POLLIN }, { .fd = x11_fd(), .events = POLLIN } };
    int wait = x11_wait();
    if (wait) poll(fds, 2, wait < 0 || wait > left ? (int)left : wait);
  }
}

/* ---- events ---- */

void platform_fds(int fds[2]) {
  fds[0] = wl_display_get_fd(display);
  fds[1] = on_x11 ? x11_fd() : -1;
}

int platform_prepare(void) {
  wl_display_flush(display);
  if (!on_x11) return -1;
  int wait = x11_wait();
  return x11_shown ? 0 : wait;
}

void platform_locked(int on) {
  if (on_x11) x11_locked(on);
}

int platform_dispatch(int *resized, int *lost) {
  if (on_x11) return dispatch_x11(resized, lost);
  if (wl_display_dispatch(display) < 0) return 4;
  if (target_removed) {
    /* The output went away: wait for it to be announced again. */
    target_removed = closed_by_compositor = 0;
    drop_surface();
    reopened = 0;
    waiting = 1;
    *lost = 1;
  } else if (closed_by_compositor) {
    /* Closed with the output still there: made again, but not forever. */
    closed_by_compositor = 0;
    drop_surface();
    if (++reopened > 3) return 3;
    start_surface(current);
  }
  if (waiting && announced) {
    target = announced;
    announced = NULL;
    waiting = 0;
    output_resized = 0;
    if (!hidden) start_surface(current);
  }
  if (measured || dim_shown) {
    /* The room on the output is known, or the dimming is there: make the surface, or put the one there right. */
    end_measure();
    dim_shown = 0;
    if (surface) {
      if (apply_place()) size_changed = 1;
      wl_surface_commit(surface);
    } else {
      make_surface(current);
    }
  }
  if (output_resized) {
    /* The screen's resolution or scaling changed: measure it again. */
    output_resized = 0;
    if (place.on && surface && target && !measure_surface) {
      spilled = 0;
      measure();
    }
  }
  if (surface_new && configured) {
    char err[128];
    surface_new = 0;
    size_changed = 0;
    if (logical_w <= 0 || logical_h <= 0) return 3;
    if (fit_surface(current, err, sizeof err)) return 4;
    *resized = 1;
    return 0;
  }
  if (size_changed && surface) {
    char err[128];
    size_changed = 0;
    if (fit_surface(current, err, sizeof err)) return 4;
    *resized = 1;
  }
  return 0;
}

void platform_show(const char *output) {
  drop_surface();
  if (on_x11) x11_hide();
  x11_there = 0;
  x11_owed = 1;
  hidden = !output;
  if (hidden) return;
  snprintf(target_name, sizeof target_name, "%s", output);
  snprintf(current->name, sizeof current->name, "%s", output);
  target = NULL;
  announced = NULL;
  target = find_output(output);
  waiting = !target;
  output_resized = 0;
  if (on_x11) x11_shown = 1;
  else if (target) start_surface(current);
}

void platform_room_start(int *x, int *y) {
  int w, h;
  *x = start_x;
  *y = start_y;
  if (on_x11) x11_room(x, y, &w, &h);
}

void platform_layout(int *x, int *y, int *w, int *h, int *surface_w, int *surface_h) {
  *x = target ? target->logical_x : 0;
  *y = target ? target->logical_y : 0;
  *w = target ? target->logical_w : 0;
  *h = target ? target->logical_h : 0;
  *surface_w = logical_w;
  *surface_h = logical_h;
  int left, top;
  if (on_x11) x11_room(&left, &top, surface_w, surface_h);
}

int platform_can_place(void) {
  display = wl_display_connect(NULL);
  if (!display) return -1;
  registry = wl_display_get_registry(display);
  wl_registry_add_listener(registry, &registry_listener, NULL);
  wl_display_roundtrip(display);
  return layer_shell != NULL || x11_open(NULL);
}

int platform_move(const struct panel_place *at) {
  int above = place.above;
  struct panel_place was = place;
  place = *at;
  int other_size = was.w != place.w || was.h != place.h || was.shadow_left != place.shadow_left || was.shadow_top != place.shadow_top ||
                   was.shadow_right != place.shadow_right || was.shadow_bottom != place.shadow_bottom;
  if (on_x11) {
    x11_owed |= other_size;
    return x11_there && put_x11() == 1;
  }
  /* No surface yet, or no output: it is made at the new place. */
  if (!surface || !layer_surface || !place.on) return 0;
  spilled = 0;
  if (above != place.above && zwlr_layer_surface_v1_get_version(layer_surface) >= ZWLR_LAYER_SURFACE_V1_SET_LAYER_SINCE_VERSION)
    zwlr_layer_surface_v1_set_layer(layer_surface, place.above ? ZWLR_LAYER_SHELL_V1_LAYER_OVERLAY : ZWLR_LAYER_SHELL_V1_LAYER_TOP);
  int changed = apply_place() || other_size;
  wl_surface_commit(surface);
  /* Another size comes with the compositor's configure; the same size showing another part of the picture does not. */
  char err[128];
  if (!changed || !configured || surface_new || asked_w != logical_w || asked_h != logical_h) return 0;
  return fit_surface(current, err, sizeof err) == 0;
}

void platform_clickable(const struct panel_rect *rects, int count) {
  if (on_x11) {
    x11_clickable(rects, count);
    return;
  }
  if (!surface || canvas_w <= 0 || canvas_h <= 0) return;
  struct wl_region *region = wl_compositor_create_region(compositor);
  double kx = (double)logical_w / canvas_w, ky = (double)logical_h / canvas_h;
  for (int i = 0; i < count; i++) {
    int x0 = (int)(rects[i].x * kx), y0 = (int)(rects[i].y * ky);
    int x1 = (int)((rects[i].x + rects[i].w) * kx + 0.999), y1 = (int)((rects[i].y + rects[i].h) * ky + 0.999);
    wl_region_add(region, x0, y0, x1 - x0, y1 - y0);
  }
  wl_surface_set_input_region(surface, region);
  wl_region_destroy(region);
}

void platform_hold(int on) { held_back = on; }

uint32_t *platform_canvas(int *width, int *height, int *stride) {
  *width = canvas_w;
  *height = canvas_h;
  *stride = canvas_w;
  return canvas;
}

void platform_translucent(int on) {
  on = on ? 1 : 0;
  if (on == translucent) return;
  translucent = on;
  /* No surface (its output gone): set when it is back (fit_surface). */
  set_opaque_region();
  if (canvas) platform_damage(0, 0, canvas_w, canvas_h);
}

void platform_damage(int x, int y, int w, int h) {
  if (w <= 0 || h <= 0) return;
  if (on_x11) {
    x11_damage(x, y, w, h);
    return;
  }
  for (int i = 0; i < 2; i++) {
    struct buffer *b = &buffers[i];
    if (!b->stale) {
      b->stale = 1;
      b->stale_x0 = x; b->stale_y0 = y; b->stale_x1 = x + w; b->stale_y1 = y + h;
      continue;
    }
    if (x < b->stale_x0) b->stale_x0 = x;
    if (y < b->stale_y0) b->stale_y0 = y;
    if (x + w > b->stale_x1) b->stale_x1 = x + w;
    if (y + h > b->stale_y1) b->stale_y1 = y + h;
  }
  if (!damaged) {
    damage_x0 = x; damage_y0 = y; damage_x1 = x + w; damage_y1 = y + h;
    damaged = 1;
    return;
  }
  if (x < damage_x0) damage_x0 = x;
  if (y < damage_y0) damage_y0 = y;
  if (x + w > damage_x1) damage_x1 = x + w;
  if (y + h > damage_y1) damage_y1 = y + h;
}

static void frame_done(void *data, struct wl_callback *cb, uint32_t time) {
  (void)data; (void)time;
  wl_callback_destroy(cb);
  frame_pending = NULL;
  platform_present();
}
static const struct wl_callback_listener frame_listener = { frame_done };

static void (*present_hook)(const uint32_t *px, int width, int height, int stride);
/* How the canvas is copied into a buffer being shown: as it is, or through panel.c's filter (its brightness). */
static void (*copy_out)(uint32_t *dst, const uint32_t *src, size_t count);
void platform_set_copy(void (*fn)(uint32_t *dst, const uint32_t *src, size_t count)) { copy_out = fn; }
void platform_on_present(void (*fn)(const uint32_t *px, int width, int height, int stride)) { present_hook = fn; }

void platform_present(void) {
  if (on_x11) {
    if (x11_there && canvas && !held_back) x11_present(canvas, copy_out, present_hook);
    return;
  }
  if (!damaged || frame_pending || !surface || surface_new || held_back) return;
  struct buffer *b = !buffers[0].busy ? &buffers[0] : !buffers[1].busy ? &buffers[1] : NULL;
  if (!b) return; /* shown when a buffer comes back: its release is an event, and dispatch presents again */
  /* Only what changed since this buffer was last shown: a key's redraw copies the key, not the screen. */
  if (b->stale) {
    int x0 = b->stale_x0 < 0 ? 0 : b->stale_x0, y0 = b->stale_y0 < 0 ? 0 : b->stale_y0;
    int x1 = b->stale_x1 > canvas_w ? canvas_w : b->stale_x1, y1 = b->stale_y1 > canvas_h ? canvas_h : b->stale_y1;
    for (int y = y0; y < y1 && x1 > x0; y++) {
      size_t at = (size_t)y * canvas_w + x0;
      if (copy_out) copy_out(b->pixels + at, canvas + at, (size_t)(x1 - x0));
      else memcpy(b->pixels + at, canvas + at, (size_t)(x1 - x0) * 4);
    }
    b->stale = 0;
  }
  if (present_hook) present_hook(b->pixels, canvas_w, canvas_h, canvas_w);
  wl_surface_attach(surface, b->wl, 0, 0);
  if (compositor_version >= 4)
    wl_surface_damage_buffer(surface, damage_x0, damage_y0, damage_x1 - damage_x0, damage_y1 - damage_y0);
  else
    wl_surface_damage(surface, 0, 0, INT32_MAX, INT32_MAX);
  frame_pending = wl_surface_frame(surface);
  wl_callback_add_listener(frame_pending, &frame_listener, NULL);
  wl_surface_commit(surface);
  b->busy = 1;
  damaged = 0;
}

void platform_close(void) {
  if (on_x11) x11_close();
  end_measure();
  drop_dim();
  free_buffers();
  if (layer_surface) zwlr_layer_surface_v1_destroy(layer_surface);
  if (toplevel) xdg_toplevel_destroy(toplevel);
  if (xdg_surface) xdg_surface_destroy(xdg_surface);
  if (surface) wl_surface_destroy(surface);
  if (display) {
    wl_display_flush(display);
    wl_display_disconnect(display);
  }
}
