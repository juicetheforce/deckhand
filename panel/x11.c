/*
 * A deck's window through X11 (x11.h): GNOME, whose compositor, mutter, has no
 * layer-shell and runs Xwayland for X11 programs.
 *
 * A Wayland window there cannot say where it goes, takes the keyboard as it
 * appears, and is an app of its own in the window list. An X11 window the
 * window manager is told to leave alone (override-redirect) is where it asks to
 * be, on every workspace and in no list, and is never given the keyboard. It is
 * above every other window, one a fullscreen app shows included, and nothing it
 * can ask for puts it under one. The desktop hides it with the rest of its
 * windows on the lock screen and in the overview.
 *
 * - **The X11 libraries are loaded, never linked**, and only once there is no
 *   layer-shell: a machine without them, or a desktop that needs none, is not
 *   asked for any. libXi, which gives more than one finger, may be missing: X11
 *   itself then gives one, as the mouse.
 * - **Sizes.** mutter gives X11 one scale for all the screens, the largest one's
 *   rounded up: with a screen at 150%, each is twice its own units, one at 100%
 *   too. So how many X11 pixels a unit is comes of X11's size for the screen and
 *   Wayland's, and is never assumed. mutter then shows the window at the
 *   screen's own pixels, making it smaller with a linear filter.
 * - **What is drawn is the screen's own pixels**, made into the picture that
 *   filter turns back into them (enlarge): exactly where each is one or two of
 *   X11's, as at 100% and 200%; as nearly as can be where 5 are 8, 3 are 4 or 1
 *   is 3, as at 125%, at 150%, and at 100% beside a screen above 200%. At any
 *   other scaling (133%, 167%) X11's pixels are drawn, and the desktop makes
 *   them smaller.
 * - **The window starts and ends on a whole pixel of the screen**, or everything
 *   in it would be shifted by part of one: every 2 units at 150%, every 4 at
 *   125%. What that adds around the deck is clear.
 * - **Nothing of a deck is past its screen's edge**, or it would be on the next
 *   screen. X11 says where every screen is, so the shadow is cut exactly there.
 * - **A window keeps its place on the desktop, not on its screen.** When the
 *   screens change it is moved after its own, and it is down while X11 does not
 *   have that screen, or it would be on whichever took the place.
 * - **The deck's whole picture is kept, and the window shows the part of it that
 *   is on the screen**, so moving one asks nothing of the daemon.
 * - **A placed deck is clear of the desktop's own panels** by the room they leave,
 *   which mutter says of every screen. It keeps the room it has while the session
 *   is locked, when there is no dock, and until all is back after (find_room).
 * - **A frame is seen whole.** X11 takes a large picture in several pieces, and
 *   the desktop can show the window between two of them; so what changed is put
 *   into a pixmap first and copied to the window in one request. The next frame
 *   waits until the server has taken the last one, which it says with an event,
 *   so a burst of changes is shown as the last of them.
 * - **Windows like this are stacked in the order they were shown**; mutter takes
 *   no notice of one raised, so one goes above the others by being shown again.
 * - **The placing overlay is two windows**, its picture's last rows in one of their
 *   own (struct fit's strip). mutter takes one exactly as large as its screen for a
 *   fullscreen app's, and GNOME then hides its top bar and its dock: just what a
 *   deck is being placed against.
 * - **Nothing is shown before the window manager has answered** (ask_manager).
 *   Xwayland starts with the first X11 program there is, which at a login can be
 *   this one, and a window shown before mutter has taken the windows over
 *   crashes it, and the person's whole session with it.
 */

#define _GNU_SOURCE
#include <X11/Xatom.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XInput2.h>
#include <X11/extensions/Xrandr.h>
#include <X11/extensions/shape.h>
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#include "output-name.h"
#include "x11.h"

/* ---- the libraries ---- */

/*
 * glibc 2.34 and later has dlopen in libc. Before that it was in a library of
 * its own, which the helper is not to be linked to for this, so it is asked for
 * weakly: on an older glibc it is not there, and nor is the X11 window. The
 * release is built on 2.28 and runs on newer ones, where the loader finds it
 * (the Makefile's -pie: without it that linker settles for "not there").
 */
#pragma weak dlopen
#pragma weak dlsym

#define LIBX11(F) \
  F(XCloseDisplay) F(XConvertSelection) F(XCopyArea) F(XCreateColormap) F(XCreateGC) F(XCreateImage) F(XCreatePixmap) F(XCreateWindow) F(XEventsQueued) \
  F(XFillRectangle) F(XFlush) F(XFree) F(XFreeEventData) F(XFreePixmap) F(XGetAtomName) F(XGetEventData) F(XGetWindowProperty) F(XInternAtom) F(XMapRaised) \
  F(XMatchVisualInfo) F(XMoveResizeWindow) F(XNextEvent) F(XOpenDisplay) F(XPutImage) F(XQueryExtension) F(XSelectInput) F(XSendEvent) \
  F(XSetClipRectangles) F(XSetErrorHandler) F(XSetForeground) F(XSetIOErrorHandler) F(XStoreName) F(XUnmapWindow)
#define LIBXEXT(F) F(XShapeCombineRectangles) F(XShapeQueryExtension)
#define LIBXRANDR(F) F(XRRFreeMonitors) F(XRRGetMonitors) F(XRRQueryExtension) F(XRRQueryVersion) F(XRRSelectInput)
#define LIBXI(F) F(XIAllowTouchEvents) F(XIQueryVersion) F(XISelectEvents)

/* Every function used, by its own name: x.XFlush(). A call without the "x." does not link. */
static struct {
#define MEMBER(name) __typeof__(&name) name;
  LIBX11(MEMBER) LIBXEXT(MEMBER) LIBXRANDR(MEMBER) LIBXI(MEMBER)
#undef MEMBER
} x;

static int load(void) {
  if (!dlopen || !dlsym) return 0;
  void *lib;
#define FIND(name) if (!(x.name = (__typeof__(x.name))dlsym(lib, #name))) return 0;
  if (!(lib = dlopen("libX11.so.6", RTLD_NOW | RTLD_LOCAL))) return 0;
  LIBX11(FIND)
  if (!(lib = dlopen("libXext.so.6", RTLD_NOW | RTLD_LOCAL))) return 0;
  LIBXEXT(FIND)
  if (!(lib = dlopen("libXrandr.so.2", RTLD_NOW | RTLD_LOCAL))) return 0;
  LIBXRANDR(FIND)
#undef FIND
  /* Only for more than one finger. */
  if ((lib = dlopen("libXi.so.6", RTLD_NOW | RTLD_LOCAL))) {
#define FIND(name) x.name = (__typeof__(x.name))dlsym(lib, #name);
    LIBXI(FIND)
#undef FIND
  }
  return 1;
}

/* ---- the connection ---- */

static Display *dpy;
static Window root, win, strip; /* strip: the overlay's second window; else None */
static Visual *visual;
static Colormap colormap;
static Pixmap picture; /* what the window shows, whole */
static int pictured;   /* it has been drawn */
static GC gc, clipped;
static Atom work_areas, manager, new_manager, timestamp;
static Window asker; /* never shown: the window manager's answer is sent to it */
static int managed;  /* it has answered */
static int randr_event, xi_opcode;
static struct x11_input input;
static int pressable; /* a placed deck's window, or the overlay's: the mouse and the fingers are told of */

/* The connection was lost, Xwayland having stopped: Xlib ends the program after this, whatever is done here. */
static int lost(Display *d) {
  (void)d;
  fputs("{\"ev\":\"error\",\"message\":\"lost the windowing system\"}\n", stdout);
  fflush(stdout);
  _exit(4);
}

/* A request refused: Xlib would end the program over it. None is expected. */
static int refused(Display *d, XErrorEvent *e) {
  (void)d;
  static int said;
  if (said++ < 5) fprintf(stderr, "X11 refused request %d.%d: error %d\n", e->request_code, e->minor_code, e->error_code);
  return 0;
}

/*
 * Ask the window manager something only it can answer: when it became that, which
 * every one is to say of its selection, WM_S0 (ICCCM). mutter claims that, and
 * Xwayland then lets programs in, a moment before it has the windows of others
 * redirected to it; one shown in that moment has no surface, and the first thing
 * drawn in it crashes Xwayland (24.1.10, damage_report()), after which mutter goes
 * too. It does all of it before it answers anything, so an answer says it is done.
 */
static void ask_manager(void) { x.XConvertSelection(dpy, manager, timestamp, timestamp, asker, CurrentTime); }

int x11_open(const struct x11_input *to) {
  if (!load()) return 0;
  x.XSetErrorHandler(refused);
  x.XSetIOErrorHandler(lost);
  dpy = x.XOpenDisplay(NULL);
  if (!dpy) return 0;
  root = DefaultRootWindow(dpy);
  int error, major, minor;
  XVisualInfo with_alpha;
  if (!x.XRRQueryExtension(dpy, &randr_event, &error) || !x.XRRQueryVersion(dpy, &major, &minor) || major * 100 + minor < 105 || /* monitors */
      !x.XShapeQueryExtension(dpy, &major, &minor) || !x.XMatchVisualInfo(dpy, DefaultScreen(dpy), 32, TrueColor, &with_alpha)) {
    x11_close();
    return 0;
  }
  visual = with_alpha.visual;
  if (to) input = *to;
  pressable = to != NULL;
  x.XRRSelectInput(dpy, root, RRScreenChangeNotifyMask | RRCrtcChangeNotifyMask | RROutputChangeNotifyMask);
  /* The room other panels leave, for a deck placed clear of them. */
  work_areas = x.XInternAtom(dpy, "_GTK_WORKAREAS_D0", False);
  /* A window manager that comes later says so to the root window. */
  manager = x.XInternAtom(dpy, "WM_S0", False);
  new_manager = x.XInternAtom(dpy, "MANAGER", False);
  timestamp = x.XInternAtom(dpy, "TIMESTAMP", False);
  x.XSelectInput(dpy, root, StructureNotifyMask | (pressable ? PropertyChangeMask : 0));
  asker = x.XCreateWindow(dpy, root, -1, -1, 1, 1, 0, 0, InputOnly, CopyFromParent, 0, NULL);
  ask_manager();
  return 1;
}

void x11_close(void) {
  if (dpy) x.XCloseDisplay(dpy);
  dpy = NULL;
}

int x11_fd(void) { return ConnectionNumber(dpy); }

/* ---- where the window goes ---- */

struct fit {
  int x, y, w, h;           /* the window, in X11's pixels */
  int own, theirs;          /* `own` pixels drawn are `theirs` of X11's, across and down */
  int picture_w, picture_h; /* the deck's picture, which is the canvas, in pixels drawn */
  int left, top;            /* where in it the window starts: below 0 where that is a little before it */
  int shown_w, shown_h;     /* how much of it the window shows */
  int scale120;             /* pixels drawn to a unit of the screen, in 120ths */
  int strip;                /* the overlay: the last rows, in X11's pixels, that its second window has; else 0 */
};
static struct fit now;
static XRectangle screen_now; /* the screen it is on, in X11's pixels */
static struct { int x, y, w, h, strip; } window_at; /* the window as last put, an overlay's two as one */
static int up; /* it is shown */
static unsigned long down_since; /* the request that last took it down, an overlay's second */

static int gcd(int a, int b) {
  while (b) { int rest = a % b; a = b; b = rest; }
  return a;
}

/* Units as pixels, rounded as the daemon rounds them (src/deck-place.ts pixels()): down, below 0 too. */
static int to_pixels(int units, int scale120) {
  int n = units * scale120 + 60;
  return n >= 0 ? n / 120 : -((119 - n) / 120);
}

/*
 * The monitor X11 has for a screen: the one of its name; or, from an Xwayland
 * too old to know them (it says XWAYLAND0), the one at its place, X11's being
 * Wayland's times the pixels to a unit.
 */
static int find_monitor(const struct x11_screen *s, XRectangle *at) {
  int n = 0, found = -1;
  XRRMonitorInfo *monitors = x.XRRGetMonitors(dpy, root, True, &n);
  char **names = n > 0 ? calloc((size_t)n, sizeof *names) : NULL;
  if (monitors && names) {
    for (int i = 0; i < n; i++) names[i] = x.XGetAtomName(dpy, monitors[i].name);
    found = output_pick((const char *const *)names, n, s->name);
    for (int i = 0; i < n && found < 0; i++) {
      const XRRMonitorInfo *m = &monitors[i];
      int factor = s->units_w > 0 ? m->width / s->units_w : 0;
      if (names[i] && !strncmp(names[i], "XWAYLAND", 8) && factor > 0 && m->x == s->units_x * factor && m->y == s->units_y * factor &&
          m->width == s->units_w * factor && m->height == s->units_h * factor)
        found = i;
    }
    for (int i = 0; i < n; i++)
      if (names[i]) x.XFree(names[i]);
    if (found >= 0) {
      const XRRMonitorInfo *m = &monitors[found];
      *at = (XRectangle){ (short)m->x, (short)m->y, (unsigned short)m->width, (unsigned short)m->height };
    }
  }
  free(names);
  if (monitors) x.XRRFreeMonitors(monitors);
  return found >= 0;
}

/*
 * The room the top bar and a dock leave on that monitor, in the screen's units
 * from its corner; all of it where the desktop does not say. It is read when the
 * deck is first put on a screen, or on one of another size, and again (look_later)
 * once nothing more has come of it for SETTLE_MS: after a change of screens it is
 * said a moment later than they are, in two steps. **Not while the session is
 * locked**: Ubuntu's dock is not there then, and comes back in two steps after, 0.2 s
 * apart and up to half a second on a busy machine, so a deck beside it would be seen
 * to jump there and back at every unlock. After one, nothing is to have come for UNLOCKED_MS.
 */
#define SETTLE_MS 60
#define UNLOCKED_MS 1000
static struct { char on[64]; int full_w, full_h, left, top, w, h; } room;
static int locked, unlocked, look_again; /* unlocked: and not looked at since */
static long look_at; /* when to, by the clock; 0: not */

static long clock_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

static void look_later(void) {
  long at = clock_ms() + (unlocked ? UNLOCKED_MS : SETTLE_MS);
  if (!locked && look_at < at) look_at = at;
}

static void find_room(const char *name, const XRectangle *on, int factor) {
  int full_w = on->width / factor, full_h = on->height / factor;
  if (!strcmp(room.on, name) && room.full_w == full_w && room.full_h == full_h && !look_again) return;
  look_again = 0;
  snprintf(room.on, sizeof room.on, "%s", name);
  room.full_w = room.w = full_w;
  room.full_h = room.h = full_h;
  room.left = room.top = 0;
  Atom type;
  int format;
  unsigned long n = 0, more;
  unsigned char *data = NULL;
  if (x.XGetWindowProperty(dpy, root, work_areas, 0, 256, False, XA_CARDINAL, &type, &format, &n, &more, &data) != Success || !data) return;
  /* A rectangle for each monitor, in no order that is promised: the one that is inside this one. */
  const long *a = (const long *)data;
  for (unsigned long i = 0; format == 32 && i + 3 < n; i += 4, a += 4) {
    if (a[2] <= 0 || a[3] <= 0 || a[0] < on->x || a[1] < on->y || a[0] + a[2] > on->x + on->width || a[1] + a[3] > on->y + on->height) continue;
    room.left = (int)(a[0] - on->x) / factor;
    room.top = (int)(a[1] - on->y) / factor;
    room.w = (int)a[2] / factor;
    room.h = (int)a[3] / factor;
    break;
  }
  x.XFree(data);
}

/*
 * A placed deck along one axis, in pixels drawn from the screen's edge: where the
 * window starts and how long it is, whole steps of what of the picture is on the
 * screen; where in the picture that is; and the picture's length. The deck's own
 * edge at its corner is at the pixel its place is, as src/deck-place.ts counts from.
 */
static void fit_axis(int far_corner, int room_at, int room_size, int in, int size, int before, int after, int full, int step, int scale120,
                     int *start, int *length, int *within, int *picture_size) {
  int deck = far_corner ? to_pixels(room_at + room_size - in, scale120) - to_pixels(size, scale120) : to_pixels(room_at + in, scale120);
  int from = deck - to_pixels(before, scale120);
  *picture_size = to_pixels(before + size + after, scale120);
  int first = from > 0 ? from : 0, last = from + *picture_size < full ? from + *picture_size : full;
  first = first / step * step;
  last = (last + step - 1) / step * step;
  if (last <= first) {
    /* All of it is past an edge: a step of nothing there. */
    first = from > 0 ? full - step : 0;
    last = first + step;
  }
  *start = first;
  *length = last - first;
  *within = first - from;
}

/* Where a deck goes and what is drawn. 0 while X11 has the screen at another size than Wayland does: the two are told apart in time. */
static int work_out(const struct x11_screen *s, const struct panel_place *p, const XRectangle *on, struct fit *f) {
  if (s->units_w <= 0 || s->units_h <= 0) return 0;
  int factor = on->width / s->units_w;
  if (factor < 1 || on->width != factor * s->units_w || on->height != factor * s->units_h) return 0;
  /* The fewest units that are a whole number of the screen's pixels, and how many. */
  int same = gcd(s->pixels_w, s->units_w), step_units = 1, step_drawn = factor;
  f->own = f->theirs = 1;
  f->scale120 = factor * 120;
  if (same > 0 && (long)s->pixels_h * s->units_w == (long)s->units_h * s->pixels_w) {
    int units = s->units_w / same, pixels = s->pixels_w / same, both = gcd(pixels, units * factor);
    int own = pixels / both, theirs = units * factor / both;
    /* Repeated, or those enlarge() can make; else X11's own pixels are drawn. */
    if (own == 1 || (own == 3 && theirs == 4) || (own == 5 && theirs == 8)) {
      int by = theirs == 3 ? 2 : 1; /* one as three: two at a time */
      f->own = own * by;
      f->theirs = theirs * by;
      f->scale120 = pixels * 120 / units;
      step_units = units * by;
      step_drawn = pixels * by;
    }
  }
  int full_w = s->units_w / step_units * step_drawn, full_h = s->units_h / step_units * step_drawn, left = 0, top = 0;
  f->shown_w = f->picture_w = full_w;
  f->shown_h = f->picture_h = full_h;
  f->left = f->top = 0;
  if (p->on || p->overlay) find_room(s->name, on, factor);
  if (p->on) {
    fit_axis(p->right, room.left, room.w, p->x, p->w, p->shadow_left, p->shadow_right, full_w, step_drawn, f->scale120, &left, &f->shown_w, &f->left, &f->picture_w);
    fit_axis(p->bottom, room.top, room.h, p->y, p->h, p->shadow_top, p->shadow_bottom, full_h, step_drawn, f->scale120, &top, &f->shown_h, &f->top, &f->picture_h);
  }
  int step_x11 = step_units * factor;
  f->x = on->x + left / step_drawn * step_x11;
  f->y = on->y + top / step_drawn * step_x11;
  f->w = f->shown_w / step_drawn * step_x11;
  f->h = f->shown_h / step_drawn * step_x11;
  f->strip = p->overlay ? step_x11 : 0;
  return 1;
}

void x11_room(int *x_at, int *y_at, int *w, int *h) {
  *x_at = room.left;
  *y_at = room.top;
  *w = room.w;
  *h = room.h;
}

/* What the window does not have yet, in pixels drawn from its corner. */
#define MAX_DAMAGE 32
static struct panel_rect damage[MAX_DAMAGE];
static int damage_n;

/* A part of the canvas, which the window may show a part of. */
void x11_damage(int left, int top, int w, int h) {
  left -= now.left;
  top -= now.top;
  int right = left + w < now.shown_w ? left + w : now.shown_w, bottom = top + h < now.shown_h ? top + h : now.shown_h;
  if (left < 0) left = 0;
  if (top < 0) top = 0;
  if (right <= left || bottom <= top) return;
  struct panel_rect r = { left, top, right - left, bottom - top };
  int kept = 0;
  for (int i = 0; i < damage_n; i++) {
    struct panel_rect d = damage[i];
    if (r.x >= d.x && r.y >= d.y && r.x + r.w <= d.x + d.w && r.y + r.h <= d.y + d.h) return; /* within one there */
    if (d.x >= r.x && d.y >= r.y && d.x + d.w <= r.x + r.w && d.y + d.h <= r.y + r.h) continue; /* one within it */
    damage[kept++] = d;
  }
  damage_n = kept;
  if (damage_n == MAX_DAMAGE) {
    /* Too many to keep apart: all of them as one. */
    for (int i = 0; i < damage_n; i++) {
      struct panel_rect d = damage[i];
      int x1 = r.x + r.w > d.x + d.w ? r.x + r.w : d.x + d.w, y1 = r.y + r.h > d.y + d.h ? r.y + r.h : d.y + d.h;
      if (d.x < r.x) r.x = d.x;
      if (d.y < r.y) r.y = d.y;
      r.w = x1 - r.x;
      r.h = y1 - r.y;
    }
    damage_n = 0;
  }
  damage[damage_n++] = r;
}

/* What a window hears of. A pointer passing over it only until an overlay has been told where it is: then only what is held. */
static long events_for(int passing) {
  return ExposureMask | (pressable ? ButtonPressMask | ButtonReleaseMask | ButtonMotionMask : 0) | (passing ? PointerMotionMask : 0);
}

/* A window with `high` rows of X11's pixels of the picture, from the row `top` down. */
static Window make_window(int top, int high) {
  long events = events_for(input.entered != NULL);
  XSetWindowAttributes a = { .background_pixel = 0, .border_pixel = 0, .bit_gravity = NorthWestGravity, .override_redirect = True, .colormap = colormap, .event_mask = events };
  Window made = x.XCreateWindow(dpy, root, now.x, now.y + top, (unsigned)now.w, (unsigned)high, 0, 32, InputOutput, visual,
                                CWBackPixel | CWBorderPixel | CWBitGravity | CWOverrideRedirect | CWColormap | CWEventMask, &a);
  x.XStoreName(dpy, made, "Deckhand panel");
  if (xi_opcode) {
    /* On the devices the others come together in: on every device, each finger comes twice. */
    unsigned char bits[XIMaskLen(XI_LASTEVENT)] = { 0 };
    XIEventMask mask = { .deviceid = XIAllMasterDevices, .mask_len = sizeof bits, .mask = bits };
    XISetMask(bits, XI_TouchBegin);
    XISetMask(bits, XI_TouchUpdate);
    XISetMask(bits, XI_TouchEnd);
    x.XISelectEvents(dpy, made, &mask, 1);
  }
  return made;
}

static void make_windows(void) {
  int event, error, major = 2, minor = 2;
  if (!pressable || !x.XIQueryVersion || !x.XISelectEvents || !x.XIAllowTouchEvents || !x.XQueryExtension(dpy, "XInputExtension", &xi_opcode, &event, &error) ||
      x.XIQueryVersion(dpy, &major, &minor) != Success || major * 100 + minor < 202)
    xi_opcode = 0;
  colormap = x.XCreateColormap(dpy, root, visual, AllocNone);
  win = make_window(0, now.h - now.strip);
  if (now.strip) strip = make_window(now.h - now.strip, now.strip);
  window_at.x = now.x, window_at.y = now.y, window_at.w = now.w, window_at.h = now.h, window_at.strip = now.strip;
  /* No event for each copy that had nothing missing. */
  XGCValues quiet = { .graphics_exposures = False };
  gc = x.XCreateGC(dpy, win, GCGraphicsExposures, &quiet);
  clipped = x.XCreateGC(dpy, win, GCGraphicsExposures, &quiet);
}

/* Where a placed deck takes clicks, in canvas pixels. */
static struct panel_rect *takes;
static int takes_n;
static void shape_window(void) {
  XRectangle *r = malloc((size_t)(takes_n ? takes_n : 1) * sizeof *r);
  if (!r) return;
  for (int i = 0; i < takes_n; i++) {
    /* Past the window's edges is nowhere, whatever it says; but it says it in 16 bits. */
    int left = takes[i].x - now.left, top = takes[i].y - now.top, right = left + takes[i].w, bottom = top + takes[i].h;
    left = (left < 0 ? 0 : left > now.shown_w ? now.shown_w : left) * now.theirs / now.own;
    top = (top < 0 ? 0 : top > now.shown_h ? now.shown_h : top) * now.theirs / now.own;
    right = ((right < 0 ? 0 : right > now.shown_w ? now.shown_w : right) * now.theirs + now.own - 1) / now.own;
    bottom = ((bottom < 0 ? 0 : bottom > now.shown_h ? now.shown_h : bottom) * now.theirs + now.own - 1) / now.own;
    r[i] = (XRectangle){ (short)left, (short)top, (unsigned short)(right - left), (unsigned short)(bottom - top) };
  }
  x.XShapeCombineRectangles(dpy, win, ShapeInput, 0, 0, r, takes_n, ShapeSet, Unsorted);
  free(r);
}
void x11_clickable(const struct panel_rect *rects, int count) {
  struct panel_rect *kept = realloc(takes, (size_t)(count ? count : 1) * sizeof *kept);
  if (!kept) return;
  takes = kept;
  takes_n = count;
  if (count) memcpy(takes, rects, (size_t)count * sizeof *takes);
  shape_window();
}

static void put_window(void) {
  if (window_at.x == now.x && window_at.y == now.y && window_at.w == now.w && window_at.h == now.h && window_at.strip == now.strip) return;
  x.XMoveResizeWindow(dpy, win, now.x, now.y, (unsigned)now.w, (unsigned)(now.h - now.strip));
  if (strip) x.XMoveResizeWindow(dpy, strip, now.x, now.y + now.h - now.strip, (unsigned)now.w, (unsigned)now.strip);
  window_at.x = now.x, window_at.y = now.y, window_at.w = now.w, window_at.h = now.h, window_at.strip = now.strip;
}

/* All that a window has of the picture. */
static void show_all(Window in) {
  int high = window_at.h - window_at.strip;
  if (in == win) x.XCopyArea(dpy, picture, win, gc, 0, 0, (unsigned)window_at.w, (unsigned)high, 0, 0);
  else x.XCopyArea(dpy, picture, strip, gc, 0, high, (unsigned)window_at.w, (unsigned)window_at.strip, 0, 0);
}

enum x11_fit x11_fit(const struct x11_screen *screen, const struct panel_place *place, struct panel_output *info) {
  XRectangle on;
  struct fit next;
  if (!managed || !find_monitor(screen, &on) || !work_out(screen, place, &on, &next)) {
    x11_hide();
    return X11_NOWHERE;
  }
  int first = !win, screen_changed = !first && memcmp(&on, &screen_now, sizeof on) != 0;
  int same_picture = !first && next.picture_w == now.picture_w && next.picture_h == now.picture_h && next.scale120 == now.scale120;
  int same_part = same_picture && next.left == now.left && next.top == now.top && next.w == now.w && next.h == now.h && next.own == now.own && next.theirs == now.theirs;
  now = next;
  screen_now = on;
  if (first) make_windows();
  if (same_part) {
    /* What is still in it is another size's, where this one's picture has not come: they change together (x11_present). */
    if (pictured || !up) put_window();
    else if (screen_changed) x11_hide();
  } else {
    /* With another picture to come, one that is on another screen's place now, or at another size, is nothing to go on showing. */
    if (screen_changed && !same_picture) x11_hide();
    if (picture) x.XFreePixmap(dpy, picture);
    picture = x.XCreatePixmap(dpy, win, (unsigned)now.w, (unsigned)now.h, 32);
    pictured = 0;
    /* All of the window, the clear room beside the picture too. */
    damage_n = 1;
    damage[0] = (struct panel_rect){ 0, 0, now.shown_w, now.shown_h };
    if (takes) shape_window();
  }
  info->width = info->picture_w = now.picture_w;
  info->height = info->picture_h = now.picture_h;
  info->scale = now.scale120 / 120.0;
  /* An overlay's pictures are placed in the room, and its own is the whole screen. */
  info->cut_x = place->overlay ? -to_pixels(room.left, now.scale120) : 0;
  info->cut_y = place->overlay ? -to_pixels(room.top, now.scale120) : 0;
  return same_picture ? X11_THERE : X11_NEW;
}

/* ---- the picture ---- */

/*
 * One line of the screen's pixels as X11's, for mutter to make smaller again. It
 * samples between the two of X11's pixels nearest each of the screen's, by how
 * near each is: 3 pixels of 4 are
 *     5/6 a + 1/6 b,   1/2 b + 1/2 c,   1/6 c + 5/6 d
 * and 5 of 8
 *     .7 a + .3 b,   .1 b + .9 c,   .5 d + .5 e,   .9 f + .1 g,   .3 g + .7 h.
 * Asked backwards there is a choice: b and c need only be the middle pixel
 * between them, and of 8, b and g are free. It is made as near the pixel's own
 * value as leaves every one from 0 to 255, and the line then comes back exactly.
 * Where no choice does, the darkest beside the brightest, what is over is cut:
 * up to a sixth of that step is lost.
 */
static int least(int a, int b) { return a < b ? a : b; }
static int most(int a, int b) { return a > b ? a : b; }
/* a / b to the nearest, and as a colour's value. */
static int part(int a, int b) {
  int v = (a >= 0 ? a + b / 2 : a - b / 2) / b;
  return v < 0 ? 0 : v > 255 ? 255 : v;
}
/* The nearest to `want` from low to high; where there is none, the middle of the two, within its own range. */
static int nearest(int want, int low, int high, int own_low, int own_high) {
  int v = low > high ? (low + high) / 2 : want < low ? low : want > high ? high : want;
  return v < own_low ? own_low : v > own_high ? own_high : v;
}

static inline void line_3_as_4(const int *p, int *t) {
  int l = p[0], m = p[1], r = p[2], a = 6 * l - m, d = 6 * r - m;
  if (a >= 0 && a <= 1275 && d >= 0 && d <= 1275) {
    /* Nearly always: each side is its own to make, the middle one twice. */
    t[0] = (a + 2) / 5;
    t[1] = t[2] = m;
    t[3] = (d + 2) / 5;
    return;
  }
  int room = least(m, 255 - m);
  d = nearest(0, most(-room, most(6 * l - m - 1275, m - 6 * r)), least(room, least(6 * l - m, 1275 + m - 6 * r)), -room, room);
  t[1] = m + d;
  t[2] = m - d;
  t[0] = part(6 * l - t[1], 5);
  t[3] = part(6 * r - t[2], 5);
}
/* The outer three of 8, from the outer two pixels of 5; the other end is the same the other way round. */
static inline void end_5_as_8(int l, int m, int *a, int *b, int *c) {
  int rest = 10 * m - l;
  if (rest >= 0 && rest <= 2295) {
    /* Nearly always: the outer pixel twice. */
    *a = *b = l;
    *c = (rest + 4) / 9;
    return;
  }
  *b = nearest(l, most(0, most((10 * l - 1785 + 2) / 3, 10 * m - 2295)), least(255, least(10 * l / 3, 10 * m)), 0, 255);
  *a = part(10 * l - 3 * *b, 7);
  *c = part(10 * m - *b, 9);
}
static inline void line_5_as_8(const int *p, int *t) {
  end_5_as_8(p[0], p[1], &t[0], &t[1], &t[2]);
  t[3] = t[4] = p[2];
  end_5_as_8(p[4], p[3], &t[7], &t[6], &t[5]);
}

/*
 * Two pixels as six, beside a screen above 200%, for which X11 has three to a unit.
 * mutter makes a window less than half its size from a copy half as large, so what
 * it samples between are three, each of two of X11's: 3/4 a + 1/4 b, 1/4 b + 3/4 c.
 */
static inline void line_2_as_6(const int *p, int *t) {
  int l = p[0], r = p[1];
  int m = nearest((l + r) / 2, most(0, 4 * most(l, r) - 765), least(255, 4 * least(l, r)), 0, 255);
  t[0] = t[1] = part(4 * l - m, 3);
  t[2] = t[3] = m;
  t[4] = t[5] = part(4 * r - m, 3);
}

/* A block of the picture, `own` pixels square, at `at` in each of its rows, as X11's, `theirs` square. Made for each pair of sizes (enlarge). */
static inline __attribute__((always_inline)) void block(uint32_t *const *rows, int at, uint32_t *out, size_t stride, const int own, const int theirs,
                                                        void (*const line)(const int *, int *)) {
  uint32_t first = rows[0][at], differs = 0, all = first;
  for (int y = 0; y < own; y++)
    for (int i = 0; i < own; i++) {
      differs |= rows[y][at + i] ^ first;
      all &= rows[y][at + i];
    }
  /* One colour all over, as most of a deck is. */
  if (!differs) {
    for (int y = 0; y < theirs; y++)
      for (int i = 0; i < theirs; i++) out[(size_t)y * stride + i] = first;
    return;
  }
  int channels = all >> 24 == 255 ? 3 : 4;
  for (int y = 0; y < theirs; y++)
    for (int i = 0; i < theirs; i++) out[(size_t)y * stride + i] = channels == 3 ? 0xff000000u : 0;
  for (int c = 0; c < channels; c++) {
    int in[5], down[8], across[5][8];
    for (int y = 0; y < own; y++) {
      for (int i = 0; i < own; i++) in[i] = rows[y][at + i] >> (c * 8) & 0xff;
      line(in, across[y]);
    }
    for (int i = 0; i < theirs; i++) {
      for (int y = 0; y < own; y++) in[y] = across[y][i];
      line(in, down);
      for (int y = 0; y < theirs; y++) out[(size_t)y * stride + i] |= (uint32_t)down[y] << (c * 8);
    }
  }
}

static void enlarge(uint32_t *const *rows, int at, uint32_t *out, size_t stride) {
  if (now.own == 3) block(rows, at, out, stride, 3, 4, line_3_as_4);
  else if (now.own == 5) block(rows, at, out, stride, 5, 8, line_5_as_8);
  else block(rows, at, out, stride, 2, 6, line_2_as_6);
}

/* How many blocks high a part is made and sent at a time. */
#define BAND 16

/* A row of the window's pixels drawn, at the deck's brightness; clear beside the picture. */
static void take_row(uint32_t *to, const uint32_t *canvas, void (*copy_out)(uint32_t *dst, const uint32_t *src, size_t count), int left, int top, int w) {
  left += now.left;
  top += now.top;
  int first = left < 0 ? -left : 0, last = left + w > now.picture_w ? now.picture_w - left : w;
  if (top < 0 || top >= now.picture_h || last <= first) first = last = w;
  memset(to, 0, (size_t)first * 4);
  memset(to + last, 0, (size_t)(w - last) * 4);
  if (last <= first) return;
  const uint32_t *from = canvas + (size_t)top * now.picture_w + left + first;
  if (copy_out) copy_out(to + first, from, (size_t)(last - first));
  else memcpy(to + first, from, (size_t)(last - first) * 4);
}

/* Whether some rows of the window's pixels are all of one colour, row[0] then: nearly all of a dimmed screen is. */
static int one_colour(uint32_t *row, const uint32_t *canvas, void (*copy_out)(uint32_t *dst, const uint32_t *src, size_t count), int left, int top, int w, int high) {
  uint32_t first = 0;
  for (int y = 0; y < high; y++) {
    take_row(row, canvas, copy_out, left, top + y, w);
    if (y == 0) first = row[0];
    for (int i = 0; i < w; i++)
      if (row[i] != first) return 0;
  }
  return 1;
}

/* A part of the window into the pixmap, as X11's pixels: the whole blocks it touches. Returns which part of the window that is. */
static XRectangle draw_part(const uint32_t *canvas, void (*copy_out)(uint32_t *dst, const uint32_t *src, size_t count), struct panel_rect r) {
  static uint32_t *pixels, *band;
  static size_t pixels_room, band_room;
  int own = now.own, theirs = now.theirs;
  int left = r.x / own, right = (r.x + r.w + own - 1) / own, top = r.y / own, bottom = (r.y + r.h + own - 1) / own; /* in blocks */
  int w = (right - left) * own;
  size_t stride = (size_t)(right - left) * theirs, need = (size_t)w * own, band_need = stride * theirs * BAND;
  XRectangle put = { (short)(left * theirs), (short)(top * theirs), (unsigned short)stride, (unsigned short)((bottom - top) * theirs) };
  if (need > pixels_room) {
    free(pixels);
    pixels = malloc(need * 4);
    pixels_room = pixels ? need : 0;
  }
  if (band_need > band_room) {
    free(band);
    band = malloc(band_need * 4);
    band_room = band ? band_need : 0;
  }
  if (!pixels || !band) return put;
  for (int y = top; y < bottom; y += BAND) {
    int blocks = least(BAND, bottom - y);
    if (one_colour(pixels, canvas, copy_out, left * own, y * own, w, blocks * own)) {
      /* The server's to fill: the whole of a large screen is 59 MB to send it. */
      x.XSetForeground(dpy, gc, pixels[0]);
      x.XFillRectangle(dpy, picture, gc, left * theirs, y * theirs, (unsigned)stride, (unsigned)(blocks * theirs));
      continue;
    }
    for (int b = 0; b < blocks; b++) {
      uint32_t *rows[5], *out = band + stride * (size_t)(b * theirs);
      for (int i = 0; i < own; i++) {
        rows[i] = pixels + (size_t)i * w;
        take_row(rows[i], canvas, copy_out, left * own, (y + b) * own + i, w);
      }
      if (own > 1) {
        for (int i = 0; i < right - left; i++) enlarge(rows, i * own, out + i * theirs, stride);
        continue;
      }
      for (int i = 0; i < w; i++)
        for (int k = 0; k < theirs; k++) out[i * theirs + k] = rows[0][i];
      for (int k = 1; k < theirs; k++) memcpy(out + stride * k, out, stride * 4);
    }
    XImage *image = x.XCreateImage(dpy, visual, 32, ZPixmap, 0, (char *)band, (unsigned)stride, (unsigned)(blocks * theirs), 32, (int)stride * 4);
    if (!image) return put;
    x.XPutImage(dpy, picture, gc, image, 0, 0, left * theirs, y * theirs, (unsigned)stride, (unsigned)(blocks * theirs));
    image->data = NULL; /* not Xlib's to free */
    XDestroyImage(image);
  }
  return put;
}

/* The last frame has not been taken by the server yet. */
static int busy;

void x11_present(const uint32_t *canvas, void (*copy_out)(uint32_t *dst, const uint32_t *src, size_t count),
                 void (*shown)(const uint32_t *px, int width, int height, int stride)) {
  if (busy || (up && !damage_n)) return;
  XRectangle changed[MAX_DAMAGE];
  int n = damage_n, left = now.w, top = now.h, right = 0, bottom = 0;
  for (int i = 0; i < n; i++) {
    changed[i] = draw_part(canvas, copy_out, damage[i]);
    left = least(left, changed[i].x);
    top = least(top, changed[i].y);
    right = most(right, changed[i].x + changed[i].width);
    bottom = most(bottom, changed[i].y + changed[i].height);
  }
  damage_n = 0;
  pictured = 1;
  if (shown) {
    size_t n_all = (size_t)now.picture_w * now.picture_h;
    uint32_t *all = malloc(n_all * 4);
    if (all && copy_out) copy_out(all, canvas, n_all);
    else if (all) memcpy(all, canvas, n_all * 4);
    if (all) shown(all, now.picture_w, now.picture_h, now.picture_w);
    free(all);
  }
  int whole = !up || window_at.w != now.w || window_at.h != now.h || window_at.strip != now.strip;
  put_window();
  if (!up) {
    /* Raised, for the server gives a press to the highest window at that place: the order it was shown in, as mutter draws them. */
    if (strip) x.XMapRaised(dpy, strip);
    x.XMapRaised(dpy, win);
    up = 1;
  }
  if (whole) {
    show_all(win);
  } else {
    x.XSetClipRectangles(dpy, clipped, 0, 0, changed, n, Unsorted);
    x.XCopyArea(dpy, picture, win, clipped, left, top, (unsigned)(right - left), (unsigned)(bottom - top), left, top);
  }
  /* A few rows: all of them, whatever changed there. */
  if (strip && (whole || bottom > now.h - now.strip)) show_all(strip);
  /* Back to this program once the server has come to it, everything before it done. */
  XEvent taken = { .xclient = { .type = ClientMessage, .window = win, .message_type = XA_INTEGER, .format = 32 } };
  x.XSendEvent(dpy, win, False, NoEventMask, &taken);
  busy = 1;
}

/* ---- the mouse and the fingers ---- */

/*
 * The desktop takes both away for its lock screen, its overview or an open menu.
 * A finger is then lifted, which is told at once. Of a button held on the deck
 * X11 says nothing until the pointer is over one of its windows again, and then
 * that it was let go; the lock is not left to that (the daemon lets go of
 * everything as the session locks). A button held as the pointer is dragged off
 * the deck is followed there, until it is let go.
 */
static int held, moved; /* the left button is down on it; it has moved since that was last told */
static double held_x, held_y;
static struct { int used, id, device, moved; Window on; double x, y; } fingers[MAX_FINGERS];

/* A place in a window as one on the canvas: the middle of X11's pixel. The overlay's second window has the last rows. */
static double across(double at) { return (at + 0.5) * now.own / now.theirs + now.left; }
static double down(Window on, double at) { return ((on == strip ? now.h - now.strip : 0) + at + 0.5) * now.own / now.theirs + now.top; }

/* Movement is told once for all that has come, and before anything that comes after it. */
static void tell_moves(void) {
  if (held && moved) input.contact(POINTER_CONTACT, 2, held_x, held_y);
  moved = 0;
  for (int i = 0; i < MAX_FINGERS; i++) {
    if (fingers[i].used && fingers[i].moved) input.contact(FINGER_CONTACT + i, 2, fingers[i].x, fingers[i].y);
    fingers[i].moved = 0;
  }
}
static void lift(void) {
  if (held) input.contact(POINTER_CONTACT, 0, 0, 0);
  held = moved = 0;
}

static void finger(const XIDeviceEvent *e) {
  int at = -1;
  for (int i = 0; i < MAX_FINGERS; i++)
    if (fingers[i].used && fingers[i].id == e->detail) at = i;
  if (e->evtype == XI_TouchUpdate) {
    if (at < 0) return;
    fingers[at].x = across(e->event_x);
    fingers[at].y = down(e->event, e->event_y);
    fingers[at].moved = 1;
    return;
  }
  tell_moves();
  if (e->evtype == XI_TouchEnd) {
    if (at < 0) return;
    fingers[at].used = 0;
    input.contact(FINGER_CONTACT + at, 0, 0, 0);
    return;
  }
  for (at = 0; at < MAX_FINGERS && fingers[at].used; at++) ;
  if (at == MAX_FINGERS) return;
  fingers[at].used = 1;
  fingers[at].id = e->detail;
  fingers[at].device = e->deviceid;
  fingers[at].on = e->event;
  fingers[at].moved = 0;
  input.contact(FINGER_CONTACT + at, 1, across(e->event_x), down(e->event, e->event_y));
}

static void button(const XButtonEvent *e) {
  static Time wheel_at;
  tell_moves();
  if (e->type == ButtonRelease) {
    if (e->button == Button1) lift();
    return;
  }
  double to_x = across(e->x), to_y = down(e->window, e->y);
  if (e->button == Button1 && !held) {
    held = 1;
    input.contact(POINTER_CONTACT, 1, to_x, to_y);
  } else if (e->button == Button3 && input.menu) {
    input.menu(to_x, to_y);
  } else if ((e->button == Button4 || e->button == Button5) && input.wheel && e->time != wheel_at) {
    /* A notch is a press; several at the same moment are one movement of the wheel, and one step (platform.h). */
    wheel_at = e->time;
    input.wheel(to_x, to_y, e->button == Button4 ? 1 : -1);
  }
}

/* Of the mouse or a finger from before the window was last taken down, and only read now: that lifted them all, and for a press
 * told of after it no lift would come. */
static int from_before(const XEvent *e) { return (long)(e->xany.serial - down_since) < 0; }

/* A finger let go of by this side. Xwayland never ends one whose window went, and every X11 program is then told the left button is held. */
static void give_up(int device, int id, Window on) { x.XIAllowTouchEvents(dpy, device, (unsigned)id, on, XIRejectTouch); }

int x11_dispatch(void) {
  int changed = 0;
  while (x.XEventsQueued(dpy, QueuedAfterReading) > 0) {
    XEvent e;
    x.XNextEvent(dpy, &e);
    if (e.type == randr_event + RRScreenChangeNotify || e.type == randr_event + RRNotify) {
      changed = 1;
      if (pressable) look_later();
    } else if (e.type == PropertyNotify) {
      if (e.xproperty.atom == work_areas) look_later();
    } else if (e.type == SelectionNotify) {
      /* With no property, there is none, or it was asked before there was: told of the next (below). */
      if (e.xselection.property != None && !managed) managed = changed = 1;
    } else if (e.type == ClientMessage && e.xclient.window == win) {
      busy = 0;
    } else if (e.type == Expose) {
      /* What it showed is gone, as when the size of the whole X11 desktop changes with the screens. */
      if (e.xexpose.count == 0 && up && pictured) show_all(e.xexpose.window);
    } else if (e.type == ClientMessage) {
      if (e.xclient.message_type == new_manager && (Atom)e.xclient.data.l[1] == manager && !managed) ask_manager();
    } else if (!pressable) {
      continue;
    } else if (e.type == GenericEvent && xi_opcode && e.xcookie.extension == xi_opcode) {
      if (!x.XGetEventData(dpy, &e.xcookie)) continue;
      const XIDeviceEvent *touch = e.xcookie.data;
      if (!from_before(&e)) finger(touch);
      else if (touch->evtype == XI_TouchBegin) give_up(touch->deviceid, touch->detail, touch->event);
      x.XFreeEventData(dpy, &e.xcookie);
    } else if (from_before(&e)) {
      continue;
    } else if (e.xany.send_event) {
      continue; /* a program's word for the mouse, which any with X11 can send, and a press here runs a key */
    } else if (e.type == ButtonPress || e.type == ButtonRelease) {
      button(&e.xbutton);
    } else if (e.type == MotionNotify && held) {
      held_x = across(e.xmotion.x);
      held_y = down(e.xmotion.window, e.xmotion.y);
      moved = 1;
    } else if (e.type == MotionNotify && input.entered) {
      /* By its moving, which Xwayland has from the desktop as the pointer comes. That it entered, Xwayland also says of a window that
       * appears where the pointer was when it last knew. */
      input.entered(across(e.xmotion.x) * 120 / now.scale120, down(e.xmotion.window, e.xmotion.y) * 120 / now.scale120);
      input.entered = NULL;
      x.XSelectInput(dpy, win, events_for(0));
      if (strip) x.XSelectInput(dpy, strip, events_for(0));
    }
  }
  if (pressable) tell_moves();
  if (look_at && clock_ms() >= look_at) {
    look_at = unlocked = 0;
    look_again = changed = 1;
  }
  return changed;
}

int x11_wait(void) {
  x.XFlush(dpy);
  if (x.XEventsQueued(dpy, QueuedAlready) > 0) return 0;
  if (!look_at) return -1;
  long left = look_at - clock_ms();
  return left > 0 ? (int)left : 0;
}

void x11_locked(int on) {
  locked = on;
  unlocked = !on;
  look_at = 0;
  look_later();
}

void x11_hide(void) {
  if (pressable) {
    lift();
    for (int i = 0; i < MAX_FINGERS; i++) {
      if (!fingers[i].used) continue;
      input.contact(FINGER_CONTACT + i, 0, 0, 0);
      if (up) give_up(fingers[i].device, fingers[i].id, fingers[i].on);
      fingers[i].used = 0;
    }
  }
  if (up) {
    if (strip) x.XUnmapWindow(dpy, strip);
    down_since = NextRequest(dpy);
    x.XUnmapWindow(dpy, win);
  }
  up = 0;
}
