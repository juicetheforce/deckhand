/*
 * What deckhand-panel's core needs from a windowing system: one surface on a
 * named output — the whole of it, or a deck placed on it — a pixel buffer to
 * draw into, a way to show what changed, and, for a placed deck, the mouse and
 * the fingers the desktop gives it. wayland.c implements it, with x11.c for the
 * window where the compositor has no layer-shell; a Windows or macOS file would
 * implement the same few functions, and panel.c would not change.
 */
#ifndef DECKHAND_PANEL_PLATFORM_H
#define DECKHAND_PANEL_PLATFORM_H

#include <stddef.h>
#include <stdint.h>

/*
 * Where a deck sits on a screen it does not fill, in the screen's own units
 * (logical pixels, whatever its scaling): a corner, how far in from that
 * corner's two edges the deck's outside is, its size, and the room around it
 * that its shadow is drawn in. Nothing here is any windowing system's.
 */
struct panel_place {
  int on; /* 0: no place, the whole screen */
  int right, bottom; /* which corner */
  int x, y; /* in from that corner's edges, which a taskbar moves in */
  int w, h; /* the deck's outside, shadow left out */
  int shadow_left, shadow_top, shadow_right, shadow_bottom;
  int radius; /* of the deck's corners */
  int above; /* stay above fullscreen apps */
  /*
   * The placing overlay, instead of a deck (on is 0): a clear surface over the
   * room other panels leave on the output, and behind it one that dims the
   * whole output (platform_dim), both taking the mouse and fingers. keyboard:
   * it takes the keyboard too, for Esc, while it is there. Through X11 it is one
   * picture of the whole output, the room starting at cut_x, cut_y in it (both
   * below 0), dimmed by the caller; and it never has the keyboard.
   */
  int overlay, keyboard;
};

struct panel_output {
  char name[64];
  /* The surface's size in buffer pixels: logical size × scale. */
  int width, height;
  /* Buffer pixels for each of the screen's own units: whole for a whole
   * screen, and the screen's real scaling (1.25) for a placed deck. */
  double scale;
  /* A placed deck through X11: its screen's own scaling, where what is drawn is
   * not at that (133%); else 0. */
  double screen_scale;
  /* A placed deck: the picture of it, its shadow's room included, is picture_w
   * × picture_h pixels, and the surface shows the part of it that starts at
   * cut_x, cut_y — a shadow is cut at the screen's edge, or it would be drawn
   * on the next screen; below 0, clear pixels come first. Otherwise the
   * surface's size, and 0. */
  int picture_w, picture_h, cut_x, cut_y;
  /* A whole screen: the pixels a deck is to be drawn at, where they are not
   * width × height — the screen's own, through X11; else 0. */
  int pixels_w, pixels_h;
  /* wl_output's transform: 0 normal, 1–3 rotated 90/180/270, 4–7 flipped. */
  int transform;
  /* "layer-shell", "x11-window" or "fullscreen-window". */
  const char *surface_kind;
};

/* Connect, find the output by name, make the surface on it — over the whole
 * output, or at a place (place->on) — and wait for its size. 0 on success;
 * otherwise an exit code (see panel.c) with the reason in err: 6 when this
 * desktop has no way to place one. */
int platform_open(const char *output, const struct panel_place *place, struct panel_output *info, char *err, size_t errlen);

/* The output's place and size on the desktop, and the size of the surface on it, in its own units. */
void platform_layout(int *x, int *y, int *w, int *h, int *surface_w, int *surface_h);

/* Where the room the overlay covers starts on the output, in its own units, as far as the desktop says: 0, 0 when it does not. Through X11 it does, exactly. */
void platform_room_start(int *x, int *y);

/* The overlay's dimming: a premultiplied colour over the whole output. Returns 0 where this desktop cannot
 * stretch one pixel over it, or through X11, and the caller has to draw the dimming itself. */
int platform_dim(uint32_t colour);

/* The pointer came onto the overlay (dimmed 0) or onto the dimming behind it (1), at x, y in the output's units
 * from that surface's corner; and Esc, where the overlay has the keyboard. Through X11 it is told once, as on the
 * dimming, a moment after the overlay is there; elsewhere before it is. */
void platform_on_overlay(void (*entered)(int dimmed, double x, double y), void (*esc)(void));

/* A placed deck's wheel: whole notches, up above 0, with the pointer at x, y in buffer pixels. */
void platform_on_wheel(void (*fn)(double x, double y, int notches));

/* A placed deck: the right button pressed on it, at x, y in buffer pixels. */
void platform_on_menu(void (*fn)(double x, double y));

/* Take the surface down (NULL), or put it on an output by name, above what is there: *resized as when an output
 * comes back, once it is shown. */
void platform_show(const char *output);

/* Whether a deck can be placed on this desktop: 1, 0, or -1 when there is no compositor to ask. */
int platform_can_place(void);

/* Move or resize a placed deck. Returns 1 when its canvas is new and blank at
 * once; where the surface's size changes, platform_dispatch says *resized when
 * the compositor has agreed to it. */
int platform_move(const struct panel_place *place);

/* A placed deck's contacts, as a touchscreen's: the left mouse button held is
 * one, each finger another. what: 1 down, 2 moved, 0 lifted; x, y in buffer
 * pixels. One the desktop takes away without saying it lifted (the session
 * locked, the surface gone) is lifted. No other button does anything. */
void platform_on_contact(void (*fn)(int contact, int what, double x, double y));
/* The mouse's, and then each finger's: ids of their own, apart from a grabbed touchscreen's. */
#define POINTER_CONTACT 9000
#define FINGER_CONTACT 9001
#define MAX_FINGERS 16

/* The rectangles of a placed deck that take clicks, in buffer pixels; a click
 * anywhere else on the surface goes to what is behind it. With the next frame. */
struct panel_rect { int x, y, w, h; };
void platform_clickable(const struct panel_rect *rects, int count);

/* 1: show nothing new until 0 — a placed deck with nothing drawn yet. */
void platform_hold(int on);

/* The fds to poll for the windowing system's events: one, or two (the other -1). */
void platform_fds(int fds[2]);

/* Read and handle pending events. Returns 0, or an exit code when the
 * surface cannot be shown (3) or the connection was lost (4). Sets *resized
 * when the surface's size changed, or it was shown again: the canvas is then
 * new and blank. Sets *lost when the output went away: nothing is shown until
 * an output of the same name comes back, and *resized says when it has. */
int platform_dispatch(int *resized, int *lost);

/* Flush outgoing requests; call before poll(). Returns how long that may wait,
 * in ms: -1 until there is an event, 0 when there is something for
 * platform_dispatch() already, and past any other to call it with none. */
int platform_prepare(void);

/* The session is locked, or no longer. */
void platform_locked(int on);

/* The pixel buffer to draw into, 0xAARRGGBB premultiplied, width × height,
 * stride in pixels. Valid until the next resize. Shown as ARGB8888, always:
 * its alpha is 255 wherever the background is opaque. Zeroes (clear) when made:
 * fill it before it is first shown. */
uint32_t *platform_canvas(int *width, int *height, int *stride);

/* Whether the background lets what is behind the screen through (1) or not
 * (0): the surface is declared opaque only while it does not. The buffers'
 * format never changes (wayland.c). Marks everything changed. */
void platform_translucent(int on);

/* Mark a rectangle as changed. Shown by the next platform_present(). */
void platform_damage(int x, int y, int w, int h);

/* Show what changed, if the compositor is ready for a frame; otherwise it is
 * shown when it is. */
void platform_present(void);

/* How the canvas is copied into the buffer shown: NULL as it is, or through
 * fn (panel.c's brightness). The caller marks everything changed when it
 * changes how, so the whole screen is shown the new way. */
void platform_set_copy(void (*fn)(uint32_t *dst, const uint32_t *src, size_t count));

void platform_close(void);

/* Tests only (--present-log): called at each present with the pixels handed to
 * the compositor, so a test sees every frame the screen is shown. */
void platform_on_present(void (*fn)(const uint32_t *px, int width, int height, int stride));

#endif
