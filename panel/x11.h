/*
 * A deck's window through X11, or the placing overlay's two, for a desktop whose
 * compositor has no layer-shell (GNOME). wayland.c uses it in place of a surface
 * of its own, and goes on following the screens and keeping the canvas; x11.c is
 * the window alone. Where there is a layer-shell nothing here is reached and no
 * X11 library is loaded.
 */
#ifndef DECKHAND_PANEL_X11_H
#define DECKHAND_PANEL_X11_H

#include "platform.h"

/* A screen as Wayland has it: its connector, where it is and its size in its
 * own units, and its size in its pixels, the way up it is shown. */
struct x11_screen {
  const char *name;
  int units_x, units_y, units_w, units_h, pixels_w, pixels_h;
};

/* What a placed deck, or the placing overlay, is told of the mouse and the fingers (platform_on_contact, platform_on_wheel,
 * platform_on_menu). Any but contact may be NULL. entered, told once: the pointer is on it, at x, y in the screen's units. */
struct x11_input {
  void (*contact)(int contact, int what, double x, double y);
  void (*wheel)(double x, double y, int notches);
  void (*menu)(double x, double y);
  void (*entered)(double x, double y);
};

/* Load the X11 libraries and connect: 0 where that cannot be done. input NULL:
 * the deck is not pressed through the desktop. */
int x11_open(const struct x11_input *input);

/* The fd to poll; and, before each poll, how long it may wait (platform_prepare). */
int x11_fd(void);
int x11_wait(void);

/* Handle what has come. Returns whether the deck may have to be put again: the
 * screens, or the room other panels leave on them, have changed. A lost
 * connection ends the program (exit 4). */
int x11_dispatch(void);

/* The session is locked, or no longer: a placed deck keeps its place meanwhile. */
void x11_locked(int on);

/*
 * Put the window where the deck goes on a screen — over all of it, as the placing
 * overlay goes too (place->overlay), or at a place (place->on) — and fill in what
 * is drawn: the size of the whole picture, which is the canvas, its scale, and
 * where an overlay's room starts in it.
 * X11_NOWHERE: X11 does not have that screen, or not yet as Wayland does, or has
 *   no window manager yet; the window is down, and is to be put again once
 *   something changes.
 * X11_THERE: what is drawn is what was drawn.
 * X11_NEW: it is another size: a new canvas. What was shown stays until the next
 *   x11_present(), unless its screen itself changed.
 */
enum x11_fit { X11_NOWHERE, X11_THERE, X11_NEW };
enum x11_fit x11_fit(const struct x11_screen *screen, const struct panel_place *place, struct panel_output *info);

/* The room other panels leave on the screen a placed deck or an overlay was last put on: where it starts, and its size, in the screen's units. */
void x11_room(int *x, int *y, int *w, int *h);

/* Take the window down; the next x11_present() shows it again, above the others. */
void x11_hide(void);

/* Where a placed deck takes clicks, in canvas pixels. With the next frame. */
void x11_clickable(const struct panel_rect *rects, int count);

/* A part of the canvas changed. */
void x11_damage(int x, int y, int w, int h);

/* Show what changed, all at once, if the last frame has been taken; otherwise
 * it is shown once it is, which is an event. canvas: as x11_fit() sized it. */
void x11_present(const uint32_t *canvas, void (*copy_out)(uint32_t *dst, const uint32_t *src, size_t count),
                 void (*shown)(const uint32_t *px, int width, int height, int stride));

void x11_close(void);

#endif
