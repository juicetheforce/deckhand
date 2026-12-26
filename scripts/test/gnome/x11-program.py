"""
Another X11 program on the same desktop, for what a deck shown through X11 is
checked against (smoke-placed-gnome.mjs):

  x11-program.py buttons            the mouse buttons X11 has held now, as every program there is told: a sum of 1, 2, 4…
  x11-program.py press TITLE X Y    a press and a release of the left button sent to the windows of that name, nobody touching anything
"""
import ctypes
import sys
import time

X = ctypes.CDLL('libX11.so.6')
Window = ctypes.c_ulong
X.XOpenDisplay.restype = ctypes.c_void_p
X.XDefaultRootWindow.restype = Window


class ButtonEvent(ctypes.Structure):
    _fields_ = [('type', ctypes.c_int), ('serial', ctypes.c_ulong), ('send_event', ctypes.c_int), ('display', ctypes.c_void_p),
                ('window', Window), ('root', Window), ('subwindow', Window), ('time', ctypes.c_ulong),
                ('x', ctypes.c_int), ('y', ctypes.c_int), ('x_root', ctypes.c_int), ('y_root', ctypes.c_int),
                ('state', ctypes.c_uint), ('button', ctypes.c_uint), ('same_screen', ctypes.c_int), ('room', ctypes.c_long * 24)]


display = ctypes.c_void_p(X.XOpenDisplay(None))
if not display.value:
    sys.exit('no X11 display')
root = Window(X.XDefaultRootWindow(display))
one, other = Window(), Window()

if sys.argv[1] == 'buttons':
    at = [ctypes.c_int() for _ in range(4)]
    state = ctypes.c_uint()
    X.XQueryPointer(display, root, ctypes.byref(one), ctypes.byref(other), *(ctypes.byref(n) for n in at), ctypes.byref(state))
    print(state.value >> 8 & 0x1f)
else:
    title, x, y = sys.argv[2].encode(), int(sys.argv[3]), int(sys.argv[4])
    windows, count = ctypes.POINTER(Window)(), ctypes.c_uint()
    X.XQueryTree(display, root, ctypes.byref(one), ctypes.byref(other), ctypes.byref(windows), ctypes.byref(count))
    sent = 0
    for window in windows[:count.value]:
        name = ctypes.c_char_p()
        if not X.XFetchName(display, Window(window), ctypes.byref(name)) or name.value != title:
            continue
        for kind, mask in ((4, 1 << 2), (5, 1 << 3)):  # ButtonPress, ButtonRelease
            event = ButtonEvent(type=kind, window=window, root=root, x=x, y=y, button=1, same_screen=1)
            X.XSendEvent(display, Window(window), 0, ctypes.c_long(mask), ctypes.byref(event))
            X.XSync(display, 0)
            time.sleep(0.05)
        sent += 1
    print(sent)
