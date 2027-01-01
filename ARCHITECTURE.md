# Architecture

Why Deckhand is shaped the way it is. This is a page of decisions and their
reasons, not a tour of the code. Several of them look wrong until you know
what they were measured against, so read this before proposing a change to
one.

## Where it came from

Deckhand was built to replace StreamController, the closest thing to Elgato's
own software on Linux, after months of it being unreliable: severe UI lag,
failures that came and went, restarts that only sometimes helped. OpenDeck's
interface did not work for the maintainer either. The bar is **works
reliably**, not feature parity with Elgato.

Two hypotheses shaped the design. Neither was ever proven about
StreamController itself: much of that unreliability came from running
sandboxed (portals, D-Bus reach, USB access); and the rest came from one
process doing device I/O, rendering and UI on a single loop. Everything below
keeps those two things out of the path between a key press and a keystroke.

## The pieces

```
deckhand daemon (Node, systemd --user)  ──stdin/keycodes──▶  deckhand-input (C)
   │   │                                                        │
   │   │ USB HID                                                ▼
   │   ▼                                                uinput virtual kbd
   │  Stream Decks                                              │
   │                                                            ▼
   │ pipes: images ▶ ◀ touches                             evdev ──▶ games
   ▼
deckhand-panel (C), one per virtual deck ──▶ Wayland surface on its screen (GNOME: an X11 window)
   ▲
   └── touchscreen (evdev, grabbed)

unix socket ◀── deckhand CLI, editor
editor (Electron/React) — config producer only
```

- **The daemon** (`src/`) owns the decks. It reads the config, draws the keys,
  runs the actions, and keeps audio and media state. It runs as a
  `systemd --user` service, as **plain Node, not inside Electron**. The daemon
  depends on native modules (`node-hid`, `sharp`), which would have to be
  rebuilt against Electron's ABI on every Electron update. The component that
  has to just work does not take that risk. A release carries its own Node for
  the daemon, as it carries its own Electron for the editor.
- **The display helper** (`panel/`, C, linking only libc and
  `libwayland-client`; on GNOME it loads X11's libraries as it starts) shows a virtual deck: a touchscreen used as a deck, or
  a panel placed on any screen and pressed with the mouse (below).
  One runs for each virtual deck whose screen is connected, and one for each screen
  while decks are placed by hand, started by the daemon, and
  talks to it over its own pipes, never the socket. It composes the images
  the daemon renders onto a surface on that screen, and reads the paired
  touchscreen directly, grabbed, passing touches back — down and up, and,
  for a finger the daemon has found on a slider or dial and asked it to
  follow, its movement. It knows nothing of keys or shapes: the daemon
  decides which key a touch lands on.
- **The input helper** (`helper/deckhand-input.c`, about 250 lines, no
  dependencies beyond libc and the kernel headers) is a resident process that
  owns one `uinput` virtual keyboard. It receives **numeric keycodes only** on
  stdin. Every human-readable key name lives in `src/keymap.ts`, so the C file
  does not change as key coverage grows. Its timing constants are floors,
  measured against real applications, not tuning knobs.
- **The editor** (`editor/`) is **strictly a config producer**. It writes
  `config.json` and talks to the daemon over the socket to learn deck
  geometry and state, preview keys and switch pages. It cannot start, stop or
  restart the daemon. When a touchscreen is paired as a virtual deck, or one
  is removed, or, on GNOME, one is tapped for the decks placed on it, it also runs
  Deckhand's root helper through `pkexec`, which
  asks for the password (below) — the editor, because the polkit prompt
  belongs to the desktop session, and the daemon is outside it. **Once each time its window opens**, unless
  Settings › General's "Check for updates" is off, it asks GitHub for the latest
  release, to show an Update pill when a newer one exists, with that release's own
  update line to copy; it downloads and installs nothing, and the
  daemon never asks. A hung or crashed editor cannot stall a key press, and
  closing it changes nothing on the decks. **An editor left in the tray
  across an update restarts itself when it is next opened**, whenever the
  installed version has changed; one whose window stays open keeps its old
  code and shows **Relaunch** in the Update pill's place, restarting only when
  that is clicked, or when it is closed and opened again. Opening Settings does
  not restart it, so nothing its window holds unsaved goes with a restart it
  did not ask for.
- **The `deckhand` command** is a thin client over the same socket. It is how
  a game's launch script or a desktop keyboard shortcut switches profiles.

## Decisions

**Keys are injected at the evdev layer, through `uinput`.** To the rest of
the system the virtual keyboard simply *is* a keyboard: the compositor and
every application receive its keys exactly as they receive a physical
keyboard's. No compositor API or permission is involved, so there is nothing
to grant and nothing that a compositor update can break. It works in games,
including games under Wine.

- **Not ydotool.** It was ruled out from experience with it.
- **Not xdg-desktop-portal**, for hotkeys or anything else. A portal puts a
  permission prompt and a compositor API between a key press and the
  application.
  Its absence is the point of the architecture.

**No per-app automatic profile switching.** It is the one feature that would
need a compositor-specific backend (a KWin script, and something else for
every other desktop). Profiles switch when you ask: a key on a deck, the
editor, or `deckhand profile <name>` from a launch script. A script switching
profiles is not automatic switching.

**Not a Flatpak.** Every capability the daemon exists to provide is either
impossible inside the sandbox or needs a hole that removes the sandbox's
point:

- there is no known way for a Flatpak to install udev rules;
- `/dev/uinput` and the decks' `hidraw` nodes need `--device=all`, which
  exposes every device on the machine;
- audio needs a PulseAudio socket hole, and media control needs D-Bus holes;
- there is no known way for it to install a host `systemd --user` unit, and
  autostarting through the background portal would bring a portal back.

A sandboxed daemon would also bring back the variable Deckhand was built to
remove. The editor only produces config, so it could be sandboxed later.

**Config is keyed by device serial, never by USB path.** A USB path changes
when a deck moves to another port or hub; the serial follows the deck. The
cost: a replaced deck is a new deck, and its layouts have to be moved to the
new serial by hand (see the README). A virtual deck is keyed the same way by
its screen (below).

**The daemon owns all device knowledge, and hardcodes none of it.** Key count,
icon size and layout come from the Stream Deck library's control descriptions
at runtime. There is no per-model table and no guessed default. Only a key the library says has a screen is drawn, at that screen's own size — not every model's keys are square (a Studio's are 144×112), and some keys have none (a Neo's touch keys, every Pedal key); `smoke-models` drives every model the installed library knows through the library's own checks. The editor
learns each deck's geometry from the daemon, so a model it has never heard of
draws correctly.

**A virtual deck is Deckhand doing for a touchscreen what it does for a
Stream Deck.** Above one seam the daemon never asks which kind of deck it
has: each driver — the Stream Deck library, and virtual decks — hands it
devices with controls that have an ID, a position, a size and a shape, and a
Stream Deck's grid is one such layout. Keys are named by control ID, never
by index, so a moved or resized key keeps its button. **Every page of a
virtual deck has its own layout** — its panel of controls — so the daemon
lays the deck out again on a page change, **only when the new page's
controls differ** from those shown: a new set clears the screen before every
key is drawn, and two pages with the same grid switch as a Stream Deck's do.
The editor draws each page from the config at that page's grid, never the
grid the deck happens to show. The deck keeps a default size, chosen when it
is added, for every page made without a choice.

- **A grid's keys have rounded corners**, two ninths of a key's side, on
  every virtual deck: a Stream Deck's own keys are slightly rounded, and a grid
  stands for one. They are worked out where geometry is made
  (`src/geometry.ts`), not written to the config, so the deck and the editor
  draw the same; a custom page's controls keep the shape each was given.
- **The screen is drawn on a Wayland layer-shell surface on the `overlay`
  layer** that never takes keyboard focus, on the chosen output. **Where the
  compositor has no layer-shell (GNOME), it is an X11 window** through Xwayland
  ("On GNOME", below); and where there is no X11 either, a fullscreen Wayland
  window, which takes the keyboard whenever it appears and is in the window
  list. Which is decided as the helper starts, by what is there and never by the
  desktop's name; and there is no portal.
- **Touch is read from the touchscreen directly and grabbed**, below the
  compositor, so the desktop never sees it and nothing depends on which
  display the desktop thinks the touchscreen belongs to — which KDE Plasma
  got wrong on both machines tried, until it was set by hand.
- **Only a touchscreen paired as a virtual deck stays readable.** Wayland keeps
  programs from reading each other's
  input; a udev rule giving the user access to a touchscreen opts that device
  out of the protection, so any program the user runs could read its touches
  — on a touchscreen laptop, what is typed on its on-screen keyboard. So the
  install adds no touchscreen rule. Pairing asks for the password once, through
  `pkexec`: a small root helper, installed root-owned in `/usr/local/libexec`,
  gives temporary read access to the touchscreens while the daemon waits for
  the tap, then writes a rule for the touchscreen tapped alone (its vendor
  and product IDs, and its serial when it has one) and drops the temporary
  access. The tap for the decks placed on a touchscreen, on GNOME (below), has the same
  temporary access and no more: no rule is written, and the access goes as the tap is
  made. Removing the deck removes its entry and its access (the password
  again); uninstalling removes them all. A touchscreen with no serial is
  covered by model, so identical ones share an entry.
- **That access is a file ACL for the user who paired the touchscreen, not
  the `uaccess` tag**, so it belongs to that user rather than to whoever is
  at the seat. udev keeps a device's tags until it is unplugged or the
  machine restarts, and its seat rule re-grants `uaccess` access on every
  re-trigger of a device that ever had the tag — measured: a touchscreen
  granted that way got its access back the moment it was taken away. A
  rule that runs `setfacl` for one user on one device has nothing sticky:
  removing it is deleting the rule and the ACL, with no re-trigger, and
  neither change nor add events bring it back (measured on the panel and
  the laptop's own touchscreen). Read access only: writing to an input
  device can inject events into it. One rule file per user.
- **The daemon hit-tests**, not the helper, in a module the editor shares,
  so shapes never reach C. A touch belongs to the key it started on until it
  lifts, as a held Stream Deck key does. **A control is a rectangle with a
  corner radius, round, or a point-up hexagon**, and each shape answers three
  questions — is a point inside it, what is its outline, what is the largest
  rectangle inside it (`src/shapes.ts`) — and nothing else asks which shape it
  is: a touch is tested on the real shape, the face is cut to the outline, and
  the label and failed badge are laid out in the inner rectangle, so a new
  shape only has to answer the same three. **Where controls overlap, the later
  in the panel's list is on top**, for touch and on the screen alike.
- **Every key of a virtual deck carries a thin, light outline inside its
  shape's edge**, on every page, a grid's included, so a button reads as one on
  a dark screen. Drawn inside, the outline changes neither where a touch lands
  nor what an overlap covers. A Stream Deck's keys have none.
- **What the daemon sends the helper is transparent wherever nothing is
  drawn**: a control's face is its solid fill inside its shape and alpha 0
  outside, never flattened onto the background. The helper puts the background
  under every image before blending it, and the daemon sends a control whose
  box another overlaps as every control touching that box, combined in order
  and still clear where none is — **combined when it is sent**, from the faces
  as they are then, so a control queued behind a busy helper never carries a
  face that has since been replaced. So a shape's soft edge never builds up over
  its own last one, a redrawn control never paints over the one above it, and
  a see-through background needs only the helper to change what it puts under.
  An opaque square key is drawn exactly as before.
- **A screen is recognised by its EDID**: maker and product, and its text
  serial number when it has one — never the numeric serial field, which many
  screens fill with a placeholder. Identical screens are told apart by the
  connector each was set up on. **Nothing links a touch controller to its
  screen**, so setup asks for one tap; the pairing is remembered by the
  touch device's USB serial, or by its USB IDs and port when it has none.
  **So a pairing belongs to the computer it was made on**, and a
  configuration restored on another keeps every layout while the deck
  **needs pairing on this computer**: a pairing that has named no connected
  touchscreen since the config gave it, while one of its model is connected
  and no other deck's, is that — never "not connected", which is for one that
  was here and went. Tap again pairs it on the connector the deck is shown on
  now, which the daemon reports, and stores that connector with the new
  touchscreen; nothing else changes.
- **A connector is named as the kernel names it** (`HDMI-A-1`), in the config,
  the daemon and the socket. GNOME's mutter tells its clients other names for
  three kinds of connector (`HDMI-1` for `HDMI-A-1`, and likewise for
  `Unknown` and `Writeback`), so the helper looks its output up by the name it
  is given and then by mutter's spelling of it, a name as given always winning.
  Nothing above the helper learns a desktop's spelling, but the one thing that
  asks mutter in its own words: the mapping below.
- **On GNOME, pairing a touchscreen writes its mapping**: which screen its
  touches go to while its deck is off, and the desktop has them again. GNOME takes
  the screen of a touchscreen nobody has mapped to be the one whose maker the
  touchscreen is named after, or that is of its size; with none like it, the
  built-in one, or without one of those, all the screens as one. It has no
  settings page for it, so without this an off deck's touchscreen can work a screen
  it is not on. Removing the pairing puts back
  whatever was there before — unset stays unset, since mutter treats any
  value as set — and uninstalling does the same; a value someone has changed
  since is left as it is. **Nothing is written or put back unless mutter's
  `DisplayConfig` is on the session bus**, so no other desktop is touched,
  whatever schemas it has installed. The value is mutter's own vendor, product
  and serial for the screen, read from `DisplayConfig`, never made from
  Deckhand's EDID key, which is not mutter's; with mutter's connector name too
  only when another connected screen has the same three, which is the only
  time mutter reads it. **GNOME keeps one mapping per touchscreen model**, so
  two identical touchscreens go to one screen, whatever is written: the first
  paired is mapped, and a second is paired as before, the log saying so. With one
  connected the last tap is right, so one made on the wrong screen is mended by the next. A deck
  that fills its touchscreen grabs its own while it is on, so for those it matters
  only while they are off; a deck placed on the second one no finger reaches. What
  was written and what was there before are kept in the state directory
  (`gnome-touch-map.json`). **It follows the config on disk**: the editor
  changes it only once `config.json` has the pairing's edit, and the daemon,
  at start and after every reload, puts back any pairing the file no longer
  has, and what a screen was given for the decks placed on it once it has none,
  however it went — Remove, Reposition…, an import, a restore, a hand edit — but
  never one saved after the file it read was written: a pairing is dated by
  `config.json`'s time once it has it, not by when its mapping runs, so a
  late reload cannot undo it and a removal saved while it waits always does. Mutter is asked with a
  one-shot deadline, so one change that waits can never hold up the next.
  Nothing of it runs at rest.
- **A deck placed on a screen whose touches may go elsewhere is offered the same tap**
  (`astray`, `virtual.touchAstray`), since the desktop is what gives it its fingers. It
  pairs nothing and no deck reads that touchscreen: the tap only says whose it is, and the
  mapping is written as for a pairing. It is the *screen's*, not a deck's (`screenOwner`),
  so every deck placed there shares it. It is offered with mutter on the bus and a
  touchscreen connected that no deck is paired with, that is not the computer's own (which
  it is taken to be when it is not on USB and there is one built-in screen), and whose
  mapping names no screen that is there; and then on the screens its touches do not go to
  now, which mutter says itself (`GetDeviceMapping`), touchscreens or not, since which it is
  only the tap can tell. Mutter's own guess is not taken for right: it goes by the size a
  touchscreen says it has, which was wrong on both measured, one of them saying a 24-inch
  screen's. It is asked by reading alone, as Settings › Decks shows a placed deck, as one is
  added, and again when the screens connected, or the touchscreens no deck is paired with,
  are others, which the daemon says by a number in its status (`touchVersion`). **Once a tap
  is made it can be made again, from a deck on any other screen** (`again`), the computer's
  own among them, since a laptop's touchscreen is on USB on many: made while the wrong
  screen asked, it sends a touchscreen to a screen it is not on, and only the person can
  know. Adding a deck asks nothing more, and a mapping made by hand, or a pairing's, is left
  alone. The record keeps which touchscreen was tapped, by its serial or else its port, so
  of two of a model the one tapped again moves, and the other, for which GNOME has no
  setting of its own, is refused and told so, on a second panel of the same kind too. **Only
  the touchscreens it is about are read for the tap, and grabbed**: a finger on another says
  nothing, and the desktop, which would send this one to another screen, does not have it to
  press something there, nor by another node of the same device, a "mouse" that may click
  with it, where Deckhand may read that. The decks on the screen stay up, reading nothing
  themselves.
- **No touch runs an action while the session is locked or not the active
  one**, as logind's `LockedHint` and `Active` say, followed by their change
  signals; if they cannot be read, touches are refused. Reading the device
  directly bypasses the lock screen, so this rule is what stands in for it.
- **A touch that goes down while the deck's own screen is off does nothing**
  until it lifts, and does not wake the screen: a key nobody can see is not
  pressed. Off is blanked by the desktop, or turned off in its display settings
  and still plugged in. It is the kernel's to say (the connector's `dpms` in
  `/sys/class/drm`), so no desktop needs code of its own. It is **read once, as
  the touch goes down** (about 30 µs), and never kept: the kernel sends no event
  when it changes, nothing here watches for one, and nothing runs at rest. The
  lock is asked first. **A state that is missing or cannot be read counts as
  on**, the opposite of the lock's: better a key pressed in the dark than a lit
  deck that ignores its user. The kernel says on just before the screen is given
  a picture, and a monitor waking up can take several seconds to show it: a
  touch in between presses its key, since nothing marks the moment it can be seen.
  A monitor turned off by its own button can still count as on, too.
- **Discovery costs nothing at rest**: screens from `/sys/class/drm`,
  touchscreens from udev's database, changes from the `udevadm monitor` the
  daemon already runs. A display change that alters no screen Deckhand
  cares about does not rescan. A helper runs only while a virtual deck's
  screen is connected, and does nothing until the daemon sends it an image.
- **Turning a virtual deck off is unplugging its screen, as far as the
  daemon is concerned**: the driver leaves it out of every scan, so its
  session closes, its helper quits, the grab ends and every held key is let
  go — nothing runs for it at rest. Its pairing, layouts and touchscreen
  access are kept, so on is instant, with no password, and returns to the
  page it was on. **Off lasts until it is turned on, across restarts** —
  the person's intent — kept in the state directory (`virtual-off.json`),
  never `config.json`, which the daemon does not write.
- **Whether the screen is plugged in is the kernel's to say; whether the
  panel can be shown is the compositor's.** KWin removes a screen's output
  when it wakes from power saving and adds it back a moment later, the
  kernel calling it connected throughout. So the helper outlives its output:
  it waits for an output of the same name to be announced, then shows the
  panel again, and the daemon quits it only when the kernel says the screen
  is gone. A helper that stops by itself closes its deck.

**A virtual deck can be placed on a screen it does not fill**, pressed with
the mouse or a finger (`virtual.place` in the config, `src/deck-place.ts`). It is the same
driver, session, pages and hit test; what differs is below them.

- **Its key under `decks` is its own, not its screen's**, so a screen can hold
  several and a deck can move to another screen with its pages. It has no
  touchscreen of its own: no pairing, no udev rule, and no password but for the one tap
  GNOME may need (above).
- **A touchscreen is a screen like any other to it.** Its fingers are the
  desktop's to hand out, as they are for every program: nothing is read, grabbed or
  paired, so a touch beside the deck goes to whatever is there, and a
  touchscreen need not be Deckhand's. The desktop must know which screen the
  touchscreen is; Deckhand changes no such setting but GNOME's (above). **A deck that fills a
  touchscreen takes it whole**, as before, so while one is on, its screen is in
  use: the placed decks there are not shown and nothing can be put there. Off, it
  is an ordinary screen. The two never share a grabbed touchscreen.
- **The config says where it is in no desktop's terms**: a corner, an offset
  from it, a size, whether it stays above fullscreen apps. The helper turns
  that into a layer-shell surface of its own, anchored to the corner, on the
  `overlay` layer or `top`; another platform's helper would make its own kind
  of window from the same words, as GNOME's does (below). On a desktop with neither
  layer-shell nor X11 it exits saying so, and the daemon does not try again: an
  ordinary Wayland window cannot be placed, and takes the keyboard.
- **The stored size is the page's area.** The frame's padding, the border inside
  it, the strip with the deck's name and the shadow around it are added, so changing
  the frame never touches a page.
- **Everything is drawn by the daemon at the screen's real pixels.** The helper
  says how many pixels the deck's picture is at the screen's scaling
  (`wp_fractional_scale`); controls, labels, outlines and the frame are drawn at
  that size, and nothing is stretched. **The surface is always a whole number of
  pixels**, a little clear room added on the side away from its corner where it
  would not be: KWin rounds a surface to the screen's pixels, and one of 802.5
  given 803 was resampled, every key in it blurred.
- **The frame and the page's background are one picture** (`src/deck-frame.ts`)
  under the controls: shadow, the background inside the rounded outline, border, name.
  The shadow is only outside the outline, so a see-through page shows the desktop
  and not a shadow.
- **A page is shown whole, or not yet.** The page before stays until the next
  one's background and every one of its keys are drawn; the helper is told to show
  nothing new (`H`) while they arrive, and then shows them in one frame.
- **The desktop's pointer is its touchscreen.** The left button is one contact,
  each finger another, in the lines a grabbed touchscreen's contacts make, so the
  hit test, the sliders and the lock rule are the same. The helper says nothing of
  a pointer passing over it. The pointer being taken away is a lift: the compositor
  does not say the button was let go when the screen locks.
- **It takes a click where something is drawn inside its outline**; its shadow,
  its clear corners and a background turned down to nothing let it through (an
  input region, worked out by the helper from the pixels it shows). A
  background that shows at all stops it, so a miss between keys never lands on
  what is behind.
- **Brightness scales what the deck draws, and nothing is laid over the rest**:
  the desktop around and behind it is never darkened, unlike a deck that is the whole
  screen. Asleep it is drawn once as a dark shape with its outline and empty keys, so
  there is something to click, and any click on it wakes it, unless its monitor is off.
- **Its shadow is cut at the screen's edge**, or it would be drawn on the next
  screen, and falls over a taskbar. Wayland does not say where a taskbar is, only
  how much room is left; the helper asks that of a surface it never shows, takes it
  to be at the deck's own edge, and cuts the shadow there if the compositor then says
  the deck reaches another screen.

- **Where decks overlap, the one shown last is on top**, which is how the
  compositor stacks them. At start they are shown in the order of `decks`, each
  opened once the one before it on that screen is there; one turned back on, or
  whose screen comes back, comes up on top. Putting it back under the others would
  mean showing each of those again.

**On GNOME a deck is an X11 window the window manager is told to leave alone**
(override-redirect; `panel/x11.c`), a placed one and one that fills its screen
alike. mutter has no layer-shell, and an ordinary Wayland window there cannot say
where it goes, takes the keyboard each time it appears, letters typed meanwhile
going nowhere, and is an app of its own in the dock. This one is where it asks to
be, never has the keyboard, is above every other window, a fullscreen app's too (so
"Above fullscreen apps" cannot be turned off there), on every workspace and in no
list. GNOME hides it with all windows in the overview and on the lock screen.

- **`wayland.c` goes on following the screens and keeping the canvas**; `x11.c` is the
  window alone, or the two that decks are placed on (below). X11 knows a screen's place in
  its own pixels and Wayland its size in units and its real pixels, and it takes both to
  draw sharply.
- **The X11 libraries are loaded, never linked** (`dlopen`), and only once there is
  no layer-shell, so no other desktop needs them, the helper's linked libraries are
  what they were, and a release still runs where glibc is 2.28. `libXi` alone may be
  missing: a placed deck then takes one finger.
- **Nothing is shown before the window manager has answered.** Xwayland starts with
  the first X11 program there is, which at a login can be the deck, and lets
  programs in a moment before mutter has their windows redirected to it. A window
  shown in that moment has no surface behind it, and the first thing drawn there
  crashes Xwayland, and GNOME with it: the whole session. mutter answers a question
  put to its selection only from its main loop, by when all that is done.
- **Drawn from the screen's own pixels.** mutter gives X11 one scale for all the
  screens, the largest rounded up, and makes each window smaller to fit its screen,
  with a linear filter. So the screen's own pixels are drawn, and given to X11 as the
  picture that filter turns back into them: exact at 100% and 200%, and at 125% and
  150% but for the darkest beside the brightest, where a sixth of the step is lost.
  Beside a screen above 200% X11 has three of its pixels to a unit, and a window at a
  third of its size is sampled from a half-size copy, so there a screen at 100% has
  its pixels made ready two at a time.
  At any other scaling (133%, 167%) X11's own pixels are drawn, and the helper says
  the screen's own scaling beside the one it draws at: the app sizes keys by it, and
  a repeated image is drawn for it. The pixels to a unit are worked
  out from the two sizes of the screen, never assumed. A deck that fills its screen
  is drawn so too, whatever size it is laid out at, while the size the editor is told
  stays what it was, so no layout comes to be one made for another screen.
- **A frame is seen whole**: what changed goes into a pixmap, however many requests
  that takes, and from there to the window in one. The next waits until the server
  has taken the last, so a burst of changes is shown as the last of them.
- **It follows its screen.** Such a window keeps its place on the desktop, not on its
  screen, so when the screens change it is moved after its own, and it is down while that is
  away, or it would be on whichever took the place. (For one frame it is: mutter paints
  before it can be told.) The window holds the deck's whole picture, so a move draws nothing
  again.
- **It keeps clear of the top bar and a dock** by the room mutter says they leave on each
  screen. **Through a lock it keeps the room it had**, which is why the daemon tells
  the helper of one: Ubuntu's dock is not there on the lock screen and comes back in
  steps after, and a deck beside it would be seen to jump aside at every unlock.
- **Only the person's own hand presses a key.** Any X11 program can send a window a
  press nobody made; the server marks it as sent, and it is not heard. And a deck
  taken down with a finger on it gives the finger up first: Xwayland never ends a
  touch whose window went, and every X11 program is then told the left button is held.
  A press still on its way as the window went is not heard after it: everything held was
  let go of then, and no lift would come for that one.
- **An X11 program that holds the mouse (a pointer grab, as many games take) gets the
  first finger on a placed deck, as a click.** X11 gives it to the holder before it
  looks at any window; only a second one reaches the deck. Reading X11's raw touches
  would give the deck its finger and the game the click as well. A deck that fills
  its own touchscreen reads that itself, so no other program is in it.
- **A finger GNOME takes away is lifted at once; a mouse button held is not told of** until
  the pointer is over an X11 window again. The lock does not depend on it, the daemon
  letting go of everything itself; a key held with the mouse as the overview opens stays
  held until the pointer is back, and a deck being dragged goes to where that is and is let
  go there.

**Decks are moved and resized on the screens themselves**, never by dragging one in
normal use: Reposition… in the editor, the one way in, starts it, over the socket
(`virtual.place`), for every placed deck that is on, and the daemon does it (`src/drivers/placing.ts`), because a
Wayland window of the editor's could not choose a place, nor be dragged to
another screen.

- **All of them in one go**: every screen is dimmed whichever is moved, so
  going in again for each would be needless. Done answers with the decks moved or
  resized and no other; given up, all go back.
- **An overlay on every screen, one display helper each** (`--overlay`), and the
  decks shown on them while their own surfaces are taken down. A layer surface belongs
  to one screen, and making it again on another would end the press that is
  dragging it. The compositor leaves a press with the overlay it began on and goes
  on telling it positions past its edge, so that overlay says where the pointer is
  on any screen (checked between four real monitors at two scalings, every way; and X11
  does the same, on a headless GNOME between two, at 100% and 150%). The overlay a deck
  was dragged onto is then told of a place for every movement, more than it can draw, and
  draws only the last of those waiting.
- **With a layer-shell the overlay covers the room other panels leave, not the screen.** A
  position
  on it is already what a deck's offset is measured in, so a taskbar needs no
  working out to be stayed clear of. Behind it one stretched pixel dims the whole
  screen, on the layer below: KWin now and then stacked two surfaces of one
  layer the wrong way round. Where the room begins on its screen matters to a
  drag from another one, and Wayland has no request for it. So the helper asks for a
  popup at the screen's corner, free to slide to where popups may be, reads where it
  would go and never shows it: KWin keeps popups clear of a taskbar. Where a
  compositor does not, a still pointer told its place on both surfaces says it; until
  that, the deck is held a taskbar's height off, and what is seen is still what is
  stored.
- **A deck stays live.** Its session goes on drawing, and the driver hands the
  picture to the overlay instead of the helper (`PreviewDevice`), so a key that
  changes is seen to; a press picks the deck up and is never a key's. The picture is
  stretched by the helper at once and drawn again at the size, and the screen's real
  pixels, as soon as the last one is done: one in flight, the newest waiting.
- **The helper still only places pictures**: each is sent once (`S`) and moved by
  a short list of where each one is (`A`), so a step of a drag is a few hundred bytes.
- **A finger places as the mouse does, on the touchscreen it is on**, with a reach
  of about 5 mm to a handle, and Done shown on any screen it touches. It cannot
  leave its screen, so taking a deck to another one is the mouse's, and Esc the
  keyboard's. A press has to move a little before it is a drag, for both.
- **The daemon writes nothing.** It answers with the places, shows the decks there,
  made again one after another in the order they are listed, since the compositor
  puts the last on top, and keeps them there until a reload — the editor saves at once —
  or, when none comes, for ten seconds, after which what the config says is what
  is shown: one-shot.
- **A resize keeps what the page is.** A fixed grid keeps its rows, columns and
  square keys, so its handle changes the key's size; every grid page of the deck is
  made again for the new size, as large as fits and from the size alone — by its own
  last measurements, which were rounded, a page shrank at every resize — and custom pages are left as they are and scaled to
  fit, as on a screen of another size.
- **Anything that makes the picture wrong ends it, every deck back where it was**:
  Esc (an overlay has the keyboard, the one time a deck's window or anything else of the
  daemon's does; on GNOME none can, below), a
  lock, a screen gone or come, another room on one as a panel comes or goes, one filled by
  a deck turned on, a deck turned off or
  removed, the editor gone. A deck that cannot be drawn is left out, and the others
  go on.
- **A deck whose screen is missing is brought up only while it is placed**, on a
  laptop's own screen, else where the pointer is, **and is moved there only by being
  dragged or resized**: left alone, it is not named in the answer, so it is still its
  own screen's when that comes back. KDE says which screen is
  its main one, over a protocol whose own text says no ordinary program may use
  it, so Deckhand does not.

**On GNOME decks are placed on X11 windows**, for the reasons a deck is one: they go where
they are told, are above everything, never have the keyboard, and are not shown before the
window manager has answered. What that changes:

- **Two windows to a screen, tiling it.** mutter takes an X11 window exactly as large as
  its monitor for a fullscreen app's, and GNOME then hides its top bar and dock, which a
  deck is being placed against. The second is a strip along the bottom, the screen's last
  few pixels at most.
- **One picture of the whole screen, its dimming in it.** The room other panels leave, and
  where on the screen it begins, are mutter's own figures, the ones a deck's window keeps
  clear by, so nothing has to be worked out from a popup or from the pointer. Its rows of
  one colour, most of a dimmed screen, are filled by the X server: a large screen's picture
  is 59 MB to send.
- **Esc is Settings' to hear.** The keyboard stays with the window that had it, and that is
  the editor's Settings window, where placing is started. Its main process takes every key
  there before the page does, while something is being placed and no longer, and Esc closes
  the connection: to the daemon, the one who asked has gone. So Esc does nothing once
  another window has the keyboard.
- **Where the pointer is, its first movement says.** Until then X11's own idea of it can be
  one from before, the middle of the desktop at first; mutter has it said about 0.3 s after
  a window is under it. The daemon waits for that only where it decides which screen the bar
  is on, several being there and none a laptop's own, and a second at most: one-shot.
- **A deck is drawn at the very pixel its own window will have**, and the overlays stay
  0.15 s after those windows are drawn, one-shot, because through X11 a window is seen a
  frame or two after its program has drawn it. Without the one it was seen to step aside by
  a pixel, and without the other a frame had neither.

**A deck's name on it picks its own colour** (`src/name-strip.ts`), from the pixels of
the background under its letters: light or dark, whichever stands out more, and a soft edge
in the other where some of them are on the wrong side, or the page shows what is
behind, which nobody can know. There is no colour to choose. The deck says which
it took, in its status, so the editor draws the same without reading the
picture again; until it has, the editor goes by the page's colour.

**The way out of a placed deck is on the deck.** One may cover the whole of a
computer's only screen, and nothing else there can be counted on then (checked
with a real KDE Plasma panel and tray in a headless KWin): a deck above fullscreen
apps is above the taskbar's menus, so a tray's opens under it; an auto-hidden
taskbar comes up under it whatever its layer; there may be no taskbar; and the tray icon
is the editor's, which may not be running. What covers the rest can always be
clicked. So a right-click, which is never a key's, puts Turn off on it, drawn
and answered by the daemon alone. It goes on a click elsewhere, which does nothing
more, or after a few seconds: one-shot. The tray's menu turns off every virtual
deck too, for when it can be reached.

**A new deck is placed before it exists.** Add a virtual deck… runs the same overlays
(`virtual.placeNew`, `src/drivers/new-deck.ts`), and what comes back is a place; the
editor then makes the deck, with its first page, in one edit.

- **Nothing is written until the end**, so giving up at any step, on the screen or in the
  dialog, leaves nothing to undo. On GNOME one step can follow the end: the tap a
  touchscreen may need (above), offered with the deck made, and left by Skip with it there.
- **Drawn out, only the chosen screen is dimmed**, since a rectangle belongs to the
  screen it is drawn on; a grid has a size already, so every screen is dimmed and it can be
  put on any, as a deck being moved can.
- **The decks that are there are not touched**: their surfaces stay, under the overlay, so a
  press over one draws. Only moving them needs them taken down.
- **A grid's picture stays on the overlay until the deck made from it is shown** there,
  found by its place, or for two seconds when none comes: one-shot. Without it
  the deck was gone while the config was saved and read.
- **A drawn deck is asked for its first page after it is placed**, because the sizes offered are
  millimetres worked out for the rectangle. The daemon says how large it is: only its
  overlay knows the screen's own units.
- **A grid in a placed deck's area goes edge to edge** (`ScreenSize.tight`): the deck's
  padding is round it already. A screen that a deck fills keeps its margin.

**Removing a placed deck removes its pages**, unlike a touchscreen's, whose screen would be
known again: nothing would ever find these. So the configuration is kept first, as before
deleting a profile, and nothing goes without that copy.

**The wheel moves a slider or dial by the control's own step**, never a drag by
it. One movement the compositor reports is at most one step: desktops multiply a
wheel by the person's scroll speed, and a notch has to stay a notch. A
touchpad's small movements add up to one.

At rest it costs what any virtual deck does: the helper blocks in `poll()` (two
decks shown for ten minutes under a headless KWin: no CPU time at all, and KWin's
own no higher than without them).

**Config reaches the daemon one way: `config.json` and its hot reload.** The
daemon never writes that file, except once to create a starter config on a
machine that has none. The editor is its only other writer, by temp file and
rename. A config that fails validation is refused, and the last good one stays
in use. Rolling backups (the newest 20) live in the state directory,
`~/.local/state/deckhand/backups/`, not next to the config, which people sync
or keep in dotfiles.

**Cost scales with what is on screen, not with what is in the config.** A page
of static hotkeys costs nothing at rest: no timers, no subprocesses, no USB
traffic. A live key (clock, now-playing, mic state) costs something only
while it is visible. Identical images are never rewritten to USB. **A key whose face changes only on events is redrawn only then** (`redraw: 'events'` on its action): OBS, VTube Studio, Twitch and Discord keys are drawn when shown and again when their service announces a change or the key's own state does, never on the 500 ms tick's clock — before, each was redrawn every second for nothing. The tick's clock is for faces that depend on time, like a clock. **A slider's or dial's level is read from the same event-fed caches** — `pactl subscribe`'s, a deck's own brightness, Discord's events — and drawn when they change, never polled; dragging one costs only while a finger moves. "No timers
at rest" is a structural rule, not "no measurable cost", which would weaken as
hardware gets faster. Three recurring timers are accepted exceptions:

- a 60-second device scan (`SAFETY_SCAN_INTERVAL_MS`, `src/index.ts`), as
  insurance against a missed udev event;
- a 500 ms render tick per deck (`TICK_MS`, `src/deck.ts`), which has no
  measurable cost;
- **an hourly Twitch check, only while a Twitch account is linked**
  (`CHECK_EVERY_MS`, `src/services/twitch.ts`). Twitch requires every app
  that keeps a session to validate its token at start and hourly, so the
  integration cannot work without it: a requirement, not a feature's
  convenience. It also refreshes the access token before it lapses, which
  keeps the link alive. It stops when the link is removed.

Everything else is started by an event. Those three are the only `setInterval` calls in
`src/`; check with grep before adding one, and a new recurring timer needs a reason good
enough to join this list. Media players are discovered from D-Bus's `NameOwnerChanged`, not
by rescanning. The `setTimeout`s a grep will find are one-shot deadlines and debounces, not
recurring timers. One of them: after the session bus is lost, `src/services/mpris.ts`
retries once, 2 s later, and further retries ride the 60-second scan. **The input helper,
`pactl subscribe`, `udevadm monitor` and the config watch do the same** (`src/recovery.ts`):
one quick retry, then the scan, and staying up 10 seconds earns the quick retry back, so a
dependency that stays gone costs nothing between scans. A press also tries to start a
missing input helper. **OBS is connected only while a page a deck shows has an OBS key**, or
a press is waiting on it; if OBS is not running, the next try rides the same 60-second scan
— it has no timer of its own. The `setTimeout`s in `src/services/obs-client.ts` are one-shot
deadlines for a handshake or a request, not recurring timers. **Pairing a virtual deck's
touchscreen**, or the tap for the decks placed on one, waits with a one-shot 30-second
deadline, and the root helper drops its temporary access after at most 5 minutes, only while
someone is at it. **A deck woken by a press while the desktop is idle** gets a one-shot
deadline to go back (`src/sleep.ts`), never at rest. **While a Twitch account is being
linked**, the daemon asks Twitch every few seconds whether the person has approved — the
only way to learn it — until they do, the code expires, they cancel, or the client that
started it closes; never at rest. **VTube Studio is connected the same way** — only while a
shown page has a VTS key, retries riding the 60-second scan. VTS also announces itself over
UDP every few seconds; **that broadcast is listened to only inside Settings' Connect**, for
a few seconds when the connection fails, to say why — never at rest. What an expression key
shows is asked of VTS when the key comes into view, on a model load and after an expression
hotkey, never polled; a Model key's press waits for VTS to say the model has loaded, a
one-shot deadline like OBS's. **Discord is the one exception: connected while Discord is
running and the active profile has a Discord key on any page**, shown or not, because its
handshake has taken up to 20 s, on both its clients, and would otherwise fall on the first
press after a page switch. It is not a precedent: a future integration earns it only with a
measured reason of its own. An idle connection costs nothing, since Discord sends events
only on change; when Discord is not running, the next try rides the same 60-second scan, and
its tokens are renewed only when connecting — no timer of its own. The `setTimeout`s in
`src/services/discord-client.ts` are one-shot deadlines: the handshake's is 45 s.

**Secrets live in one owner-only file, never in the config.** Credentials for
the services Deckhand is a client of — OBS's WebSocket password, VTube
Studio's token, Twitch's and Discord's tokens — are kept in
`~/.local/state/deckhand/credentials.json`, mode 0600, outside the config
directory people sync, and outside everything that copies the config: an
export bundles `config.json` and its icons, and the rolling backups copy
`config.json`. The control socket sets them and reports only whether one is
set. Not the desktop keyring: that is a different backend on every desktop,
can be locked when the daemon starts at login, and does not separate one
user's programs from each other — Deckhand's udev rule already lets any of
them type keystrokes. OBS's WebSocket server listens on every network
interface with its password as the only protection, so that password should
be a strong one. Twitch's tokens are the first credential for a service on
the internet: anything that can read the file can act as the linked
account on Twitch, within what the link allows, from anywhere, until the
link is removed.

**Twitch is actions only.** A Twitch key's press is one request to
Twitch's API as the linked account, on its own channel; no face shows
anything live from Twitch, and nothing is connected. Stream state comes
from OBS.

**Twitch is linked by device code, with one public client ID for
everyone.** Deckhand is registered with Twitch as a *public* client, so it
needs no secret — which an open-source app cannot keep — and nobody has to
register a developer app of their own. The person approves Deckhand at
twitch.tv/activate with the code Settings shows; the daemon asks Twitch
whether they have, at the interval Twitch gives, until they do, the code
expires, or they cancel. Twitch lists the app as "Deckhand App". The client
ID is the project's, owned by an account that exists only to own it; if it
were ever revoked, every link would stop at once, so `config.json`'s
`twitch.clientId` lets someone link with their own public app without
waiting for a release. A saved link keeps the client ID it was made with.

**A Twitch refresh token is used once, and never twice.** Twitch replaces
the refresh token on every refresh, and **ends the whole link if a
replaced one is ever sent** (measured). So one refresh runs at a time,
shared by the hourly check and every press, and the new pair is written —
in one write — before anything uses it. Public clients' refresh tokens
lapse 30 days after they were issued; the hourly check refreshes ahead of
the access token's expiry, so a link stays alive while Deckhand runs, and
lapses only after 30 days without it. **A refused refresh keeps the link**:
a fault on Twitch's side has looked exactly like a dead link, so the keys
are marked and the person told, but the tokens are kept and the hourly
check keeps trying; only Remove or a new link clears them. Remove revokes
the refresh token, which ends the link at Twitch too.

**VTube Studio is asked for access only when you click Connect.** VTS gives
a plugin a token when the person allows it in a window inside VTS; Deckhand
asks for one from Settings' Connect and nowhere else — no key, scan or
reconnect does — so that window never appears by itself in the middle of
someone's stream. A token VTS has since revoked is refused, as a wrong OBS
password is, and never retried until Connect. **The name and developer
Deckhand gives VTS — "Deckhand" and "Open-source contributors" — are
permanent**: VTS refuses a saved token if either changes, so changing them
would silently disconnect everyone. Its window shows them as a title over a
subtitle, naming no person.

**Discord is reached through the official app's local RPC, with each
person's own application.** Discord approves no shared application for
RPC, so each person makes one in Discord's Developer Portal, as a public
client, and gives Deckhand its ID; there is no client secret anywhere. The
code Discord's Authorize window gives is exchanged with PKCE. Only Settings'
Connect asks Discord to authorize. The refresh token rotates on every
refresh, but a replaced one sent again is refused without ending the link
(measured), unlike Twitch's; one refresh still runs at a time, saved before
use. The RPM's Discord listens at `$XDG_RUNTIME_DIR/discord-ipc-0`, the
Flathub Flatpak's at two paths under `$XDG_RUNTIME_DIR` (both measured);
Vesktop is not supported. **A press never waits on Discord's handshake**:
until it answers, Discord keys show a connecting badge, and a press is
refused at once, notified and never marked.

**VTube Studio is reached by a WebSocket client of Deckhand's own**
(`src/services/text-socket.ts`), not Node's built-in one. VTS's server
compresses its messages, and Node's client (undici, as Node 24.18 bundles it)
decodes the first compressed message and gives every later one as an empty
string; it cannot be told not to ask for compression. Deckhand's client asks
for none. OBS still uses Node's client, which works only because
obs-websocket does not compress — if a future OBS does, its keys would fail
the same way, and the fix is this client.

**A key that needs you to do something says so on the desktop.** Every
failed press is badged on its key. A failure whose message tells the person
what to do — hold Stream to stop it, start OBS, nothing is recording — is
also sent as a desktop notification through `org.freedesktop.Notifications`
on the session bus: the ordinary notification service, not a portal.
**Every failed press notifies, and each key keeps one notification**: a
repeat within 10 seconds says how many times on that one — updated in place
while its popup is still up, and closed and shown anew once the popup has
gone, because KDE Plasma updates a notification whose popup has timed out
without showing anything (its popups last about 5 seconds; it says when one
closes, and Deckhand listens). Clearing a key's mark starts the count again.
So the desktop's history keeps one per key, the latest. Each names Deckhand's desktop entry, so
the desktop files it under Deckhand, history included. Every notification
shown is logged. Nothing is connected until the first one. Turned off with
`"notifications": false` in `config.json` (the editor's Settings), because the
daemon is what sends them.

**A deck sleeps at brightness 0, its images kept**, so waking is one brightness
write and no redraw. The first press on a dark deck only wakes it, and its release
is swallowed too. Sleep all decks dims every deck to a level, or turns them off, until
a press on any deck. Nothing here runs at rest: logind's signals, the desktop's word that
it is idle and presses are the events, and the two deadlines are one-shot.

**A locked session locks its Stream Decks.** While logind says the session is locked or
not active, every Stream Deck is dark and **a press does nothing at all**: Deckhand runs
nothing, wakes nothing, and ends neither Sleep all decks nor the desktop's idle for the
decks. Locking the computer is meant for all of it: a key could otherwise type into the
password box or run a command for whoever walks past. What was held as the lock came is
let go, by the same call as a virtual deck's, and the virtual keyboard then releases
whatever the decks still hold down. **Until the unlock no deck's action presses a key, a
virtual deck's neither, and one begun before the unlock presses none after it**: a text
still being typed would go into the password box, an Enter must never follow half of a
text, and no press could release a key held down in the lock. So an action carries the
count of locks and unlocks it began at, its steps share it, and each key press is checked
against it; what the action does besides keys goes on. An action outlives its deck: the
only one unplugged as it types, a laptop taken off its dock say, and the lock is followed
until the action has ended. The setting that keeps the decks
lit in a lock changes their light alone. **Where the state can't be read, a Stream Deck goes by
the last thing logind said**, unlike a virtual deck, which then takes no touches: a lock
stays one until logind says otherwise or no deck is attached, and where logind has never
said anything the keys work, or a deck would be dead on a machine without it. So the first answer is waited for
before a Stream Deck is lit or can be pressed, two seconds at most: once logind has said
"locked", a deck plugged in during a lock, or one there as the daemon starts in one, runs no
key, and is not lit unless the setting keeps decks lit.

**The compositor counts idle time, not Deckhand.** Dimming after idle is an idle
mode of the display helper (`deckhand-panel --idle`, `panel/idle.c`), asking for
`ext-idle-notify-v1`'s plain notification, which respects the compositor's own idle
inhibitors. **That isn't all that keeps a screen on**: a browser playing a video asks
KDE's power management over D-Bus, which the notification doesn't count (measured:
it said idle while KDE listed an active inhibition). So Deckhand also follows
powerdevil's `ActiveInhibitions`, by its change signal: while one names `idle`, the
helper doesn't run and the decks stay lit, and when it ends the helper starts afresh,
so the count begins then. `sleep` only blocks suspending, and doesn't count. Deckhand can't count for itself: it can't see
keyboard or mouse input without reading every input device, which Wayland
deliberately prevents. The helper runs only while dimming is set and a Stream Deck
is attached, and blocks in `poll()`. logind's `IdleHint` isn't used: KDE never sets
it. Where the compositor lacks the protocol the helper says so, and Settings greys
the controls out. **A Stream Deck's press can be input to the compositor as well**:
the kernel also presents some decks, the Original V2 among them, as a keyboard with
one key that types nothing, and GNOME counts that key as activity, as it counts any
key; KDE Plasma's KWin is written to do the same, though that is not yet tried. So a
press on such a deck ends the desktop's idle, and with it the idle dimming of every
Stream Deck, not only the pressed one; it wakes the screens, and at GNOME's lock
screen it brings up the password prompt, typing nothing. That is left as it is:
someone pressing deck keys wants the desktop awake. Where the desktop doesn't see the
press, a deck the press wakes would stay lit until the next idle, so a press while
the desktop is idle starts a one-shot deadline, cancelled when the desktop reports
resumed, restarted by another deck press, and overridden by a lock. Virtual decks are
left out: their monitor's power saving covers them.

**A virtual deck dims in its display helper, not on the screen.** The helper keeps the
screen drawn at full brightness and dims each frame as it hands it to the compositor,
and 0 is pure black; **a change is the level alone** — nothing cleared, nothing sent
again, one frame shown at the new level. A slider dragged quickly sends a few bytes a
step, and a burst the helper reads at once is shown as the last of it. Before, a change
cleared the screen and redrew the page: a quick drag blacked the panel out and flashed
its background, and the helper fell about two and a half seconds behind the finger
(measured with the real helper: about 32 ms of CPU a step against about 6 for a
Volume slider's; now about 8–10, since a level changes every pixel and each frame shown
dims the whole screen, 3–5 ms at 1920 × 720). Each of the helper's two buffers copies
only what changed since it was last shown, so no extra memory, and a key's redraw on a
dimmed deck copies the key alone. **A level is light given off, as a backlight's**: a
screen's values are gamma-encoded, so the helper scales them by
(level / 100)^(1 / 2.2), not by the level itself. Scaling by the level drew white at 12
of 255 at 5, the lowest a key or slider sets, and the panel looked switched off; now
it is 65, dim and plainly lit, as a Stream Deck's backlight is at 5. The curve is a
101-entry table, so the helper still needs nothing but libc. Plasma's `org.kde.ScreenBrightness` reached every
screen tried, but only a laptop's own panel really dimmed: monitors barely changed,
and at 0 looked about half as bright (measured on three), which is too weak and too
monitor-dependent to build on. The limit of drawing it: a panel at 0 is black pixels
over a lit backlight, so an LCD still glows faintly. A lock doesn't darken a virtual deck: the lock screen
and the monitor's power saving already cover its screen.

**A virtual deck's page background is drawn by the helper, under everything,
and is see-through only when asked.** Each page has its own: a colour, an
optional texture or image over the whole screen, and one opacity for the
layer. The daemon draws the picture at the screen's size and sends the whole
layer once; the helper puts it under every image it places, so controls stay
opaque and only the space around them shows the page. **A page with no
background sends nothing new**. **The helper's buffers are always
premultiplied `ARGB8888`, and never change format**: while the background is
opaque the whole surface is declared opaque, so the compositor need not draw
what is behind it; below 100% no part is, and what is on that screen behind
the deck shows through — and cannot be touched, since the touchscreen stays
grabbed. A format that changed would not be seen everywhere: KWin 6.7 and
earlier, drawing with desktop OpenGL, keep a surface's texture in its first
buffer's format, so a panel that began with opaque `XRGB8888` buffers stayed
solid — black at 0%, darkened between — when its buffers turned `ARGB8888`
(found on NVIDIA, KWin 6.7.5). An opaque panel declared so costs KWin the same
as one with opaque buffers (measured on KDE Plasma with a GPU: 4.3–4.4 ms of
KWin's CPU a frame either way, a slider-sized area redrawn every frame; the
same at rest). Brightness is black laid over the whole deck,
so a sleeping see-through deck is black, not clear (a placed deck's is not: above). **What it costs is the
compositor's** (cgroup CPU over 600 s). **At rest, nothing**: on KDE Plasma with
a GPU, KWin spent the same at 50% as opaque (16.3% and 16.2% of a core on a
busy desktop); on a headless KWin, 0.023% and 0.024%. **With something moving
behind the deck, it depends on how the compositor draws**: on the GPU desktop a
30 fps video behind the panel cost KWin about the same see-through or opaque
(22.6% and 24.2%) — it went on drawing the covered video either way — while a
headless, software-rendered KWin skipped it behind an opaque deck and spent
29–30% against 3–5% with a see-through one. So on a desktop drawing without a
GPU, see-through belongs on screens where nothing moves behind the deck.
Deckhand itself spends the same in every case, and nothing of it runs on a
clock. On GNOME it shows through as well.

**A texture is a small image repeated at the screen's own pixels**, from the deck's top left
corner, never scaled with the deck or the desktop's scaling: a weave is the same on a small
deck and a large one, and never blurred. A deck that fills a touchscreen at a fractional
scaling is the one exception, since the desktop resizes that whole deck (on GNOME not at
125% or 150%). It is one layer with the image, so a page has one or the other. **The three
built-in ones are drawn by a script** (`scripts/make-textures.mjs`) from a description of
the material — a twill of tows that catch the light, thousands of single scratches all one
way — that is periodic by construction: no photograph, and no noise standing in for a
surface. Whatever is broader than a few scratches is taken out of the brushed ones, and the
deepest scratches are held back, because a soft patch or one strong line is what is seen
coming round again across a large deck, not a seam. **The person's own are paths**, kept in
`config.json`'s `textures` for the editor to offer on every page; a page names its own, so
the daemon never reads the list.

**A slider or dial is a touch zone that sets a level, and takes only an
action that carries one** — Volume (any local output or input, or the default
output or input), Brightness (any deck, 5–100, as a key's) and Discord's User
volume (0–200 %). A button keeps every action it has, these included, as
before. **A slider or dial is always a rectangle**: a round or hexagon one
would cut off a dial's ring and its label, so a dial draws its round art
inside its box. Its value is read
from an event-fed cache and written outright (`ActionHandler.value`): a change
made outside Deckhand moves the level shown, and nothing polls.

- **The helper reports a finger's movement only when asked.** The daemon
  hit-tests a touch on its way down, as always; on a slider or dial it asks the
  helper to follow that contact (`M`), which then reports where it moved at
  most once per frame of the touchscreen, until it lifts. A button's touch is
  down and up, exactly as before, and the helper still knows nothing of
  controls.
- **Writes go one at a time, the newest waiting.** A slider dragged faster
  than its service answers sends what the finger has reached when the last
  write lands — no queue, and no timer: the next write starts when the last
  ends. While a finger drags a volume, the cache is not re-read after each
  write; the last write of the drag re-reads it, and `pactl subscribe`'s event
  does once the drag pauses. **A pactl call costs about 22 ms of CPU — 8 ms in
  `pactl` itself, 7 in pipewire-pulse, 6 in pipewire — and as long in wall
  time** (100 calls, measured with a read-only call so no volume changed), so
  each step that writes costs one call instead of the seven a button's press
  spends (the change, its re-read, and the event's re-read), and a fast drag
  writes at most about fifty times a second, bounded by pactl's own round
  trip. Nothing of it runs at rest.
- **The face is drawn in the daemon, its layers once and its level each
  step.** Each layer — the built-in art or an image, in its own area, and the
  level — is rasterised once per change of art, label or badge; each step puts
  them together in plain JavaScript (the fill or ring up to the level, the
  thumb moved or the knob turned) and sends the image as any key's is sent.
  Measured against two alternatives with the real helper under a headless KWin,
  600 steps at 60 a second, CPU per step (ms; daemon / helper / KWin): this
  way, a slider 1.9 / 2.6 / 1.3 and a dial 3.1 / 2.2 / 1.2; **the helper
  composing from values**, its layers sent once, 0.3 / 3.1 / 1.5 and
  0.3 / 4.4 / 1.4; **the whole control redrawn by sharp** each step,
  23.5 / 1.9 / 1.1. Most of a step is the helper placing the image and the
  compositor showing it, which both of the first two pay; the second saved
  about a millisecond a step for a new protocol and compositing in C, so the
  helper stays a placer of images, and a slider overlapped by another control
  is combined as any key is. At rest the helper and KWin spent nothing.
- **Every way off a page ends a drag with the value where it is**: a lock (no
  touch runs while the session is locked or inactive), a page change — to a
  page with the same controls too, where the finger is still on the screen —
  a panel change, the deck closing. What was written stays; a write not yet
  started is dropped; the face goes back to the real value. A write that fails
  marks the control, as a failed press does, and the rest of that drag writes
  nothing, so one drag is one failure.
- **A brightness slider or dial stops at 5**, as a Brightness key does. It
  once went to 0, and a panel dimmed that way came back only when its slider
  was found by touch on a black screen.
- **The level is drawn by Deckhand, never an image** — a slider's fill, a
  dial's ring — shown or switched off, in a colour of the person's choosing or
  the action's (its own bright set, never the background swatches, which are
  dull on purpose), so no art can take the level away: the fill lies under the
  thumb, and **the ring is drawn over the knob**, whose area is inside it.
  **It glows**: a blurred copy under it, in its colour, about as far as the
  touch halo reaches. The glow is drawn once with the art, so a step pays only
  for the pixels it adds — measured in-process over 600 steps, a slider
  (115 × 490) 0.53 → 0.73–0.79 ms of composing a step, a dial (205 × 205)
  1.55 → 1.66–1.75 ms, against 5.8–6.5 ms a step in all; the art's one drawing
  takes 15–20 ms longer. Nothing of it runs at rest.
- **The editor draws a slider or dial as the deck does, from the same code**:
  the same art and areas (`value-controls.ts`), over the control's whole box —
  its selection outline drawn inside the box, taking no room — and a slider's
  travel by one rule on both (`sliderTravel`): the track's ends, the built-in
  one's or the whole length, and a chosen thumb's length from its image's own
  size fitted in its area, never measured from its pixels.
- **Every other layer is Deckhand's own art until an image is chosen**, drawn
  for the box in its action's colour: a slider's track running its length and
  its thumb scaled by its width; a dial's base from its start to its end angle,
  and its knob. **An image keeps its proportions where it is a thing on the
  control** — the thumb, fitted across the slider; the knob, inside the ring;
  the base, in the dial's square — so a round knob never becomes an oval, and
  **fills its area where it is a surface**: the track, stretched to the art, and
  a background image, which has no built-in art, stretched to the whole box
  behind everything (a scale along a slider, say). Every image is held to the
  image limits; one refused is drawn as the built-in layer, the reason logged
  once.

**Nothing may leave a key held.** A latched key or a pending release is let go
by every way off a page: a page switch, a profile switch, a layout change, an
unplugged deck, or a restarted helper. A key held down at the evdev layer with
nobody pressing it is the worst failure a keyboard can have.

**Icons are file paths.** The config holds a path to an image wherever it
already is, and nothing is ever copied or imported. Built-in icons are
referred to by name (`builtin:<name>`), never by a path into the install
directory, which is replaced on every update. An action with no icon set
draws its built-in default. That default is never written to the config.
An app key with no icon draws its app's own icon, found through the
desktop's icon theme when the key is drawn — the daemon does that lookup
itself, having neither GTK nor Qt — and never written to the config either.
**An icon's size is one rule for every image and every shape: at 100% the
whole image fits the key's box, centred**; above, it zooms in and the key's
shape cuts it; below, it shrinks. The scale is relative to the key, never to
the image, so a built-in is never cropped at its default size. Each key may
have its own (`iconScale`, 20–200); without one an image file is at 100 and
a **built-in at `defaults.builtinIconSize`** (45.5 unless set, 25–100:
Settings › General › Icon size, showing the same figure), so the glyphs sit
as the editor's design draws them. **The old crop (`iconFit`) is converted,
not kept alongside**: a config without `"version": 2` is drawn as it was by
the daemon, in memory, and converted by the editor when it opens it — each
image's crop becomes the scale that keeps its look. A number is needed
because a config cannot tell "100%" from "the old default crop" without one.

**Audio follows one rule: you pick from the devices the system reports, and
Deckhand applies no logic to the list.** It does not categorise, rank or guess.
Network sinks are the one category left out, identified by the flag `pactl`
reports rather than by name.

**Nothing launched from a deck is the daemon's child.** The service runs
under systemd's default `KillMode=control-group`, which kills everything left
in the service's cgroup when it stops — every update, a crash restart,
logging out. A program started as the daemon's child, even detached, stays in
that cgroup, so an update would close every app launched from a deck. Programs
are started through `launch()` (`src/actions/system.ts`), which runs them with
`systemd-run --user --scope`, each in a scope of its own; an app key hands
its desktop entry to `gio launch` the same way. `KillMode=process`
on the unit would also fix it, and would leave the input helper,
`pactl subscribe` and `udevadm monitor` running after every stop.
**The one deliberate exception is a soundboard sound**: its player
(`pw-play`, or `paplay`) is the daemon's own child, as `pactl` is, because
its life is the key's state — the key shows playing from the moment it
starts to the moment it exits — and a stopped daemon should stop its sounds.

**A sound key's face follows its player, never a clock.** A player starting
or ending marks the sound keys to be drawn; a loop is the next player
started when the last one ends, and a sound that ends within 250 ms is not
started again, so a file that plays nothing cannot loop. The one
`setTimeout` in `src/services/sounds.ts` is a one-shot wait, up to 250 ms
after a press, for a player that fails at once.

## Invariants — before changing the code

Each of these looks arbitrary and is not. Most are held by a test; the reason
is here so the test is not "fixed" instead.

| Before touching | The invariant |
| --- | --- |
| `helper/deckhand-input.c` | combo timing (`TAP_DELAY_US`, `COMBO_GAP_US`, …) is a tested floor, not a tuning knob |
| `src/control/` | nothing may block or await a client; socket actions are serialised daemon-wide |
| `editor/src/main/main.ts`'s `installChanged` / `restartForNewInstall` / `openSettings`, `editor/src/main/launcher.ts` | **the editor restarts whenever the installed version — the app directory's `VERSION` — differs from the one it started from**, checked before a new editor window, never by comparing particular files: an install that changed only the main process left the page as it was, and an editor that compared the page kept its old main process, talking to the new daemon, until it was quit. One version installed twice restarts nothing, and an unreadable `VERSION` (mid-install) is not a change; two developer installs of one commit with `--dirty`, or two from a tree outside git, look the same. A checkout has no `VERSION`, so there the build is compared: the main bundle, the preload and the page, under the names the editor loads them by. **About and the update check answer with the version the editor started from**, never what is on disk since. **It restarts by itself only when it is opened with no window up** — the tray, a second launch — after closing the last window has written its edits and handed everything back, so that restart takes nothing the person has open. **With its window open it restarts only when Relaunch is clicked (the next row): opening Settings there does not restart it**, however it is asked for — the gear, a link to a section, a key's failure — and Settings runs the new install's page against the old main process, the one mismatch accepted; a restart from Settings once took the window's unsaved state with it (a pick waiting for its second choice, a hotkey not yet saved, Edit layout's Discard, the key clipboard). Held by `check:tray` and `check:settings` |
| `editor/src/main/main.ts`'s `lookForInstall` / `saveForRelaunch`, `Launcher.relaunch()`, `editor/src/renderer/RelaunchPill.tsx` | **an editor whose window is open across an update shows Relaunch, and never restarts by itself.** It looks **when its window gains focus and when the daemon comes back**, never on a timer: every install restarts the daemon, and an update can finish with the editor in front, when no focus follows; a rolled-back install restarts it too, and the same look takes the prompt away. Its state is its own, not the update check's, which may be off and still names the release just installed; so it replaces the Update pill, and About's Update available row goes with it. **The click writes, then looks, then restarts**: a save fails only as it is tried, and a restart cannot be taken back. **Edits that cannot be written — a conflict, a reformat not allowed, a failed save — hold it**, and it says "Not saved", no more: the notice on screen says why. **A quit, however begun, or the window closed while it writes is what happens instead**; a second click finds the first's restart under way. **The click that gives the window its focus never counts, even on the button** (with focus on hover the window has it before any click): a button of its own is not enough, since it can be there already, or appear on that click's focus before its press arrives, so a press counts only once the window has had focus, with the button there, for half a second — timestamps, no timer. One that does not count takes no keyboard focus either, or the next Space would relaunch. **The page follows its focus from its start, never from the button**: the button and the page's focus both follow from the same activation, in either order, and a button that began to listen as it was drawn missed the focus now and then, and then ignored every click (a real pointer: 4 times in 48 on KWin 6.6.7, 2 in 47 on GNOME 50.1). A press not counted makes the next one count. **Every quit begun is finished**, since Relaunch starts nothing once one has begun: `before-quit` asks for the held quit again in a turn of its own, or one that came from a signal with nothing to write is dropped and the editor goes to the tray instead. Held by `check:relaunch`, `check:tray` (the signal), `launcher.test.ts` and `check:settings` |
| `editor/src/main/one-at-a-time.ts`, `main.ts`'s `deckAction` | **the editor's own deck actions — a page shown, a profile made active, a Test Run — run one at a time**, each whole. The daemon refuses a second socket action with `busy` rather than queue it, so two page tabs clicked quickly lost the second click, and the first's success hid the error |
| `src/recovery.ts`, anything restarting a helper or a watch | **one quick retry, then the 60-second scan**, never a loop of its own: a dependency that stays gone must not add work at rest. Held by `smoke-recovery` |
| `src/services/audio.ts`, any audio `describe()` | key faces read a cache; spawning `pactl` from a render feeds itself |
| `src/render.ts`, `src/builtin-icons.ts` | built-ins are resolved by name; a default is never written to `config.json`, and a chosen built-in is written as `builtin:<name>`, never as a path into the app directory |
| `src/icon-file.ts`, anything that reads an icon path (the renderer, the editor's icon protocol, the export) | **an icon path is checked before it is read**: a regular file (a device or FIFO never finishes reading), at most 10 MB, **never in Deckhand's state directory, links followed** — an icon naming `credentials.json` was exported with its tokens inside. The editor and the export also require an image, by extension or by first bytes. **An icon someone set is also held to the image limits** (`src/image-limits.ts`: PNG, JPEG, WebP, GIF or SVG, 4096 px on the longer side) **by the daemon as well as the editor**: refused, it is drawn as the missing icon, never blank, and the log, the grid and the Icon tab say why in the same words. Held by `smoke-icon-files`, `smoke-appearance`, `check:appearance` and `export-bundle.test.ts` |
| `src/default-icons.ts` | pure so the editor can import it; an icon not drawn yet maps to no default, never to `missing`. `BUILTIN_ICONS` = `assets/icons/`, held by `scripts/smoke-defaults.mjs` |
| `src/deck.ts`'s `heldRelease` / `latched`, or anything that changes the page, profile, layout or connection | **nothing may leave a key held at the evdev layer** — every path off a page fires pending releases and releases latches |
| `src/key-failures.ts`, `DeckSession.dispatch()` | a failed key clears only on a successful press, an edit, or the person's **Clear** in the editor (`failure.clear`) — never a timer or a page switch; a cleared key that fails again is marked again; marks cost nothing at rest and notify only on change |
| `src/failed-badge.ts` | the one drawing of the failed-key badge, shared by the deck and the editor's grid; import-free so the editor can import it |
| `src/services/mpris.ts`, any media `describe()` / `iconState()` | key faces read the player state cache; no D-Bus call in a render |
| `src/index.ts`'s `scan()` / `unattached` / `reevaluateUnattached` | a deck with no layout is left alone until a **reload** re-evaluates it; skipping `unattached` unconditionally strands a deck that has just been given one, until it is replugged |
| `editor/src/renderer/model.ts`'s `emptyState()` / `connectionPill()` | the **order** is the content: "nothing is connected at all" is tested before anything per-deck, and before the layout, or one deck gets named while every deck is missing; both use the same order so the card and the pill cannot disagree |
| `followDeck()` | it must **reconcile first, then follow the deck it settled on** — following the previous serial misses the deck's real page whenever the selection named no deck, which is every time the window opens before the daemon has reported. With several decks shown, each other deck then follows its own page, only while it shows the selection's profile — a page id can exist in two profiles. **It follows a deck into another profile only when that profile is the active one** (a key on the deck switched it): a deck the profile has no keys for still shows an older profile, and **choosing a deck never changes the profile** — App.tsx gives such a deck a blank page there instead |
| `Selection.others`, `keyUnder()`, `DeckPanel.tsx`, anything drawing several decks | **every deck is drawn in its frame with its header — name, size, Page ▾, and a virtual deck's Change layout… and background icon — one deck or several, so a deck's controls are in the same place whatever the number of decks, and the zoom bar is shown with one or several; what arranges decks (dragging, the lock, snapping, Show in editor) appears only with two or more** — held by `check:one-deck`, run before every commit by `scripts/hooks/pre-commit`, which also counts `[data-multideck]`, the mark on everything that exists only with several. **Any click on a deck's frame that is not a drag focuses that deck** — its header, its size, any empty part of the frame — while a control of the frame's own (a button, the Page ▾) does only its own job; a press that moved is a drag, and its click focuses nothing. Held by `check:multi-deck`. Each shown deck's page is held once: the focused deck's in `page`, every other's in `others`. A key is found by deck **and** index — an index alone names a key on every grid, and a key drag would swap on the wrong deck |
| `editor/src/renderer/canvas.ts`, `DeckCanvas.tsx` | **positions are key units at each grid's top-left**, in the editor preferences by serial, never `config.json`, so they mean the same at any zoom or window size. **A drop saves every shown deck as drawn**, not only the one moved — a deck never dragged would otherwise be placed afresh below the lowest on the next opening. Decks never overlap: a drop onto one is butted against the edge of it the pointer is nearest, not the side it came from, so a held deck follows the pointer. **One set of zoom rules, one deck or several, in normal use and in Edit layout**: the view opens at Fit, never above 100%; **a zoom the person sets holds through window resizes** until Fit, and while at Fit a resize fits again; a change of the shown decks fits again; a deck changing size (another page's grid) fits again only while nobody has set a zoom; Edit layout fits the deck being edited on entering, and **leaving puts back the zoom from before entering**; zoomed in, the canvas scrolls to every part of a deck. Held by `check:one-deck` (a set zoom through a resize, scrolling both ways, Fit) and `check:layout` (the zoom across the mode). **A virtual deck's custom page is drawn at the height its deck's default grid takes**, so its frame does not jump from page to page, and **a virtual deck's frame is never narrower than its header**, measured as drawn |
| `deckChoices()` / `knownDecks()` / `deckOptions()` | **a deck that is not plugged in is not listed, anywhere.** The editor's device lists derive from the first two, and Settings' Default deck list (`deckOptions()`, `editor/src/shared/settings.ts`) follows the same rule separately. The *stored* default may still name an absent deck. Accepted cost: unplugging the deck being edited moves the editor off it |
| `editor/src/renderer/Dropdown.tsx` | **every dropdown is this, never a native `<select>`**: a native popup is the system's to draw, so it can't match the rest. Its look is Show in editor's trigger and panel. **Keys pressed in one, open or closed, never reach the grid's shortcuts**: Delete there would clear the selected keys. Held by `check:settings`, comparing their computed styles, `check:bulk` and the editor's unit tests |
| `src/services/apps.ts`, `src/services/icon-theme.ts`, an action's `defaultIcon()` | an app's icon is resolved when drawn and **never written to `config.json`**; every answer is cached, and nothing watches the disk — the socket's `apps` command, which the editor's app list asks, is the one thing that forgets and re-reads |
| the config watcher, or anything written near `config.json` | it is safe only because it is non-recursive and filters on the file name |
| `editor/src/main/config-store.ts`'s `writeNow` | **a write marks the store saved only if what it holds is what it wrote**: `apply()` does not wait on the store's queue, so an edit can arrive while a write is under way — about 44 ms on an NVMe drive left idle 200 ms or more, most likely waking for the fsync, and that is how the autosave finds it 400 ms after an edit (measured; about 1.5 ms when the disk is busy). Such an edit is written again before the write resolves, so a flush followed by closing the store — quitting, closing to the tray — loses nothing. Before, the store marked itself saved after any write, and the edit was kept in memory, never written, and lost at the close. A follow-up write that fails leaves the edit unsaved, said, and the earlier write still reported. Held by `config-store.test.ts` (`editor-test`) |
| `editor/src/main/config-store.ts`'s `whyNotSaved`, `editor/src/main/main.ts`'s `unsaveable` / `unsaved` | **nothing about a virtual deck is begun that could not then be saved**: Reposition…, Add, Tap again and Remove… are refused before anything comes up, a password is asked for or an access rule changes, with the reason that applies — the folder before the format, as allowing the reformat would not be enough. It is found by trying: what is unsaved is written again, then `config.json` is read and a file written beside it and removed, all of a save but the rename. Before, the drag went on, nothing was said, and the daemon, which keeps a deck where it was put for ten seconds while the config catches up, put it back. Add asks as its button is clicked, since Settings closes when the person goes to the main window to allow the reformat, and its dialog with it. Come true only later: "Not saved yet", and the editor keeps the edit; a deck that was made closes the dialog all the same, or a second click would make another. What Reposition… saves first the daemon has read before the decks come up, or one would be drawn where it no longer is. Set up touch saves nothing in `config.json`, and is not refused for it. Held by `config-store.test.ts` (`editor-test`), `check:placing`, `check:add-deck`, `check:virtual`, `check:repair` and `check:placed-touch` |
| a toggle's or any other key with states, `src/state-icons.ts` | **two icons: the key's own `icon` (its default) and the action's `iconActive`** — a default and no active icon is that icon in both states, never switching; a warning state (OBS reconnecting, paused) draws its built-in over both. **Old configs, one field per state, are migrated by one function**: in memory by the daemon on every load, never writing `config.json`, and saved by the editor when it opens the file — so a config nobody opens in the editor draws as it did. Held by `smoke-defaults`, `config-store.test.ts` and `pair-icons.test.ts` |
| `src/credentials.ts`, or anything that stores a password or token | **a secret is never in `config.json`, an export or a backup**, and the control socket never returns one — only whether it is set. The file is written 0600 by temp file and rename, **one change at a time** — every read-change-write waits for the one before, and each has its own temp file: two at once lost a change or left a file that was not JSON, and a lost Twitch refresh ends the link (held by `smoke-credentials`) |
| `src/services/obs.ts`, any OBS `describe()` / `iconState()` | **connected only while a shown page has an OBS key or a press is waiting**; no timer of its own — retries ride the 60-second scan; a refused password is never retried until the credentials change — not by the scan, a key coming into view, or a press, which is refused at once pointing to Settings, as VTS's is; **not set up — no saved connection — never connects at all**, and set up means saved, not "has a password" or "has connected once"; key faces read the state cache, fed by OBS's events, never a request in a render. **What shown keys name — Mute keys' inputs, Source keys' scene items — is asked once, when first shown, then kept by events; never polled**, and forgotten when no shown key names it |
| `src/actions/obs.ts`'s Stream key, `DeckSession`'s `holds` | **Stream starts on a press and stops only on a hold** — accidentally ending a stream is the worst thing it can do. A hold is two timestamps, not a timer; a press that started the stream cannot stop it, and a hold is dropped on every way off the page. **The release decides a hold's mark when the press armed one** (`execute` resolved `'armed'`): that press succeeding does not clear it (or every short press would flicker the badge and notify again), and a release with nothing to do leaves the press's own failure in place. A press that started the stream is judged by itself. **A start is shown, and succeeds, only once OBS says STARTED**: OBS sends STARTING and then nothing for a start that fails at once, so Stream and Record wait for STARTED or STOPPED (one-shot, `START_CONFIRM_MS`), mark the key otherwise, and correct the cached state |
| `src/action-error.ts`, `DeckSession.settle()`, `src/services/notifications.ts` | **only a failure whose message tells the person what to do (`ActionNeeded`) is notified — on every failed press**, each key keeping one notification: a repeat within 10 s is counted on it, **in place only while its popup is up** (Plasma shows no update to a timed-out one) and otherwise closed and shown anew; clearing the mark (Clear, a press that works) restarts the count; `"notifications": false` is read at the moment of the failure, so a reload counts. **A press of a key whose integration is not set up (`NotSetUp`) is never marked** — its face says so, and a mark would outlast the setup — and is notified like any failed press, per key |
| `src/services/vts.ts`, any VTS `describe()` / `iconState()` | **connected only while a shown page has a VTS key or a press is waiting**; no timer of its own — retries ride the 60-second scan; **only `requestAccess` (Settings' Connect) ever asks VTS for a token**; a revoked token is refused and never retried until Connect; **not set up — no saved token — never connects at all**; the broadcast is listened to only inside Connect, never at rest; key faces read the state cache, fed by VTS's events, never a request in a render. **Expression state is the loaded model's only, asked when an expression key comes into view, on a model load and after an expression hotkey — never polled** — and an answer is kept only for the model it names: `ExpressionStateRequest` answers for whichever model is loaded, whatever model is asked, so the picker and the cache check. **A Model key never asks for the model already loaded**: VTS reloads it, and the avatar drops out |
| `src/services/twitch.ts`, `src/credentials.ts`'s Twitch section | **a refresh token is single-use, and Twitch ends the whole link when a replaced one is sent** (measured): one refresh at a time, shared by the hourly check and every press, and the new pair saved — in one write — before anything uses it. **A refused refresh keeps the link**: Twitch's own faults look the same as a dead link, so the keys are marked, the tokens kept, and the hourly check keeps trying; only Remove or a new link clears it. The link keeps the client ID it was made with. The hourly check runs only while linked, and polling only while linking |
| `src/services/discord.ts`, any Discord `describe()` / `iconState()` | **Discord is the one exception: connected while Discord is running and the active profile has a Discord key on any page**, shown or not, because its handshake has taken up to 20 s, on both its clients, and would otherwise fall on the first press after a page switch. It is not a precedent: not shown-page demand, and no other integration's; **no timer of its own** — retries ride the 60-second scan, and tokens are refreshed only when connecting, one refresh at a time, the new pair saved before use. **A press never waits on the handshake**: not connected, it starts connecting and is refused at once (`StillConnecting`, never marked); keys show the connecting badge meanwhile. **Only `requestAccess` (Settings' Connect) ever asks Discord to authorize**; refused — the authorization revoked and its refresh refused, or the application ID unknown — is never retried until Connect. Key faces read the state cache, fed by `VOICE_SETTINGS_UPDATE` and `VOICE_STATE_*`, never a request in a render; a channel's people are subscribed only while the profile has a User volume key. **A join brings no `VOICE_CHANNEL_SELECT`** (measured), so the cache follows the join's reply. Held by `smoke-discord` |
| `src/services/discord-client.ts` | **no client secret, ever**: each person's application is a public client, and the exchange is proved with PKCE. The handshake's deadline is long (45 s) because READY has taken 20 s (measured) |
| `src/services/vts-client.ts`'s `PLUGIN_NAME` / `PLUGIN_DEVELOPER` | **permanent**: VTS refuses a saved token given for another name or developer, so a change disconnects every user without a word |
| `src/services/text-socket.ts` | offers **no WebSocket extension**: VTS's server compresses whatever a client accepts, and Node's own client misreads it. Messages arrive in 1016-byte fragments and are put back together |
| `src/services/sounds.ts`, `src/actions/sound.ts` | **a sound's player is the daemon's child on purpose** — the one exception to the row below; **its key's face changes only when a player starts or ends**, never on a clock; a loop restarts on the exit, never under 250 ms of play; **a player Deckhand stopped is not a failure** — pw-play exits 1 on SIGTERM, paplay 0 (measured), so it is known by being stopped, not by its code; **a chosen output that is not there fails the press** — pw-play silently plays an unknown target on the default output (measured). Held by `smoke-sounds` |
| `src/services/virtual-power.ts`, the virtual driver's `list()` | **a virtual deck turned off is left out of every scan**, so it closes as an unplugged screen does: helper quit, grab ended, keys let go, nothing at rest; its touchscreen's access kept; **kept off across restarts** in the state directory's `virtual-off.json` — an unreadable file is ignored, never a deck left dark for good. Held by `smoke-virtual-daemon` |
| `src/icon-scale.ts`, `src/render.ts`'s icon layer, `editor/src/renderer/model.ts`'s `iconScale` | **one rule: at 100% the whole image fits the key's box, centred**, the shape cutting what is above it; relative to the key, never the image. A key's own `iconScale` wins; without one **only built-ins** — an action's default, one chosen by name, the missing icon — are drawn at `builtinIconSize`, an image file at 100. The editor's grid draws the same from the same numbers; the slider's mark is the largest scale at which the whole image is inside the shape. Held by `smoke-appearance`, `smoke-defaults`, `check:appearance` and the editor's unit tests |
| `src/icon-fit.ts`, the config's `version` | **a config without `"version": 2` is from before the icon scale**, when a file icon with nothing set was cropped (`iconFit: cover`): the daemon draws it so, in memory, never writing it; the editor converts it when it opens, imports or adopts one — state icons put in today's shape first, so a resting icon kept in its action's old field is sized too; an edit made while an outside file's icons are being read makes that file a conflict, never lost — the crop becomes the scale that keeps the look (`coverScale`, up to 200), `contain` becomes nothing — and writes the version. Without the version, "no `iconScale`" would mean two things. Held by `smoke-appearance` and `appearance.test.ts` |
| `src/deck.ts`'s `pressed`, `src/render.ts`'s `pressedLook` | **Touch feedback is drawn on the touch and on its lift, never on a clock**, a virtual deck's only, while `defaults.touchFeedback` is not false: the face lightened and drawn at 95%, inside its own shape. Every way a touch ends without a lift — a lock, a page or panel change — draws the control at rest. **A face rendered for a touch state that has since changed is never sent**: a quick tap's lift can finish before the press's face, and the pressed face landing after it would stay. A Stream Deck key is never drawn pressed. Held by `smoke-appearance` |
| `src/label-fit.ts`, Settings' Label font (`editor/src/main/fonts.ts`) | **measured label widths are kept per font**, or a font change would cut labels by another face's widths; a font that is not installed falls back to the default in the style itself. **The installed fonts are asked of fontconfig only when Settings opens**, never kept, watched or polled. A font or key colour change is a config reload: each key drawn once. Held by `smoke-appearance`, `appearance.test.ts` and `check:settings` |
| an action's `active()`, `DeckSession.liveFaces()`, `editor/src/renderer/model.ts`'s `faceIcon` | **the editor's grid draws a key with states as the deck draws it**: the daemon's status reports each shown key's state — its built-in's, and whether its active icon applies, two answers because they can differ (Input mode's built-in calls voice activity active; the key calls push-to-talk its active state) — and the grid draws by the deck's rules, only while it shows the page the deck is on. `active()` is the one definition: `describe()` draws by it. A redraw in another state tells the editor — no timer of its own. Before, every such key showed its default state in the grid whatever the deck showed. Held by `smoke-live-faces` and the editor's unit tests |
| `src/deck-place.ts`, `src/deck-frame.ts`, `panel/wayland.c`'s placed surface | **the size in the config is the page's area, and lengths become pixels by one rounding in both languages** (`pixels()`), so the deck's edge is at the same pixel for both; **the surface is always a whole number of pixels** (`whole_pixels`), or KWin stretches it and every key blurs; the shadow is only outside the outline, and cut at the screen's edge. Held by `smoke-placed` |
| `panel/x11.c`'s `ask_manager`, `managed` | **no window is shown through X11 before the window manager has answered**, a deck's or one that decks are placed on: one shown before mutter has the root's windows redirected crashes Xwayland, and GNOME's session with it, and at a login the deck can be what starts Xwayland. Its name, its properties and its selection are all there too early; only an answer comes after. Held by `smoke-placed-gnome`, on an X server with no window manager |
| `panel/x11.c`'s `work_out`, `enlarge` | **the window starts and ends on a whole pixel of its screen** (every 2 units at 150%, every 4 at 125%), or everything in it is shifted by part of one; the clear room that adds is outside the deck, which is at the pixel its place says; **the pixels to a unit come of X11's size for the screen and Wayland's, both, and while they disagree the window is down**. `enlarge`'s answers are mutter's filter undone: 3 pixels as 4, 5 as 8. Held by `smoke-placed-gnome`, by the screens' own pixels |
| `panel/x11.c`'s `find_room`, the `L` frame, `PanelDevice.tellLock()` | **a placed deck keeps the room it has while the session is locked, and until a second has passed after with no word of it**; otherwise it reads it again once it has been still for a moment, mutter saying it in two steps after a change of screens, and at once on another screen, of the same size too. Only a helper that shows an X11 window is told of the lock. What decks are placed on reads the same room, and another one there ends placing. Held by `smoke-placed-gnome`, by the window's place in every frame of an unlock, and `smoke-placed` |
| `panel/x11.c`'s `load`, `panel/Makefile`'s `-pie` | **no X11 library is linked, and none is loaded where there is a layer-shell**. `dlopen` is asked for weakly, since before glibc 2.34 it was in a library of its own, and `-pie` is what leaves that to the loader: without it the release's linker answers "not there" for good. Held by `smoke-placed`, `smoke-placed-gnome` and the release's `check_links` |
| `src/geometry.ts`'s `geometryAt`, the helper's `"pixels"` | **a deck that fills its screen is drawn at the pixels the helper gives, and laid out, paired and reported at the size it gives beside them**: the first is what is sharp, the second what every layout on that screen was made for. A repeated image goes by the second too, or it is not as large against the keys as the app shows it. Where the helper gives none, on every desktop with a layer-shell, nothing is scaled. Held by `smoke-virtual`, `smoke-virtual-touch` and `smoke-placed-gnome` |
| the helper's `"screenScale"`, `PanelDevice.pixelScale()` | **what the app is told of a placed deck's scaling is its screen's own, never what it is drawn at**, which through X11 is another at 133% and 167%: the app sizes keys in millimetres by it. Held by `smoke-placed-gnome` |
| `panel/x11.c`'s `x11_dispatch`, `send_event`; `x11_hide`, `give_up`, `from_before` | **a press another program sends is not one**, since any program with X11 can send it and a press here runs a key; **a finger is given up before its window goes**, and one that came down as it went, read of only after, then; **and a press read of after its window went is not told of**, since no lift would come for it. Held by `smoke-placed-gnome`, with another X11 program on its desktop, and with Xwayland held up while a press and a window's going cross |
| `panel/x11.c`'s `strip`, `make_windows` | **what decks are placed on is two windows that tile the screen, never one as large as it**, which mutter takes for a fullscreen app's, GNOME then hiding its top bar and dock. A finger is let go through the window it began on, and a place in the second is the screen's, not its own. Held by `smoke-placed-gnome`'s `overlay` |
| `panel/panel.c`'s `arranged_again` | **of the arrangements an overlay has waiting, only the last is drawn**: a mouse that began its drag on another screen sends one for every movement, up to a thousand a second, and a large deck takes several milliseconds to draw, so drawn each they left it 2 s behind the hand. None but the last was ever shown. Held by `smoke-panel` and `smoke-placed-gnome`'s `overlay` |
| `panel/x11.c`'s `entered`, `src/drivers/placing.ts`'s `pointedAt` | **where the pointer is is said by its first movement, once, and never by X11's "enter"**, which at first gives the middle of the desktop. The daemon waits for it a second at most, only through X11 and only where it decides which screen is the main one. Held by `smoke-placed-gnome`'s `overlay` and `smoke-placing` |
| `src/drivers/placing.ts`'s `asItsWindow`, `SEEN_MS` | **a deck on a screen it is being placed on is at the pixel its own X11 window will have**, worked out from the corner it is placed from over the whole screen, as `panel/x11.c`'s `fit_axis` does, for beside a dock at 150% the room starts between two pixels; **looks as it will there**, an overlay saying its screen's own scaling (`screenScale`) as a deck's window does; **and is seen in every frame till that window is**. Held by `smoke-placing`, and `smoke-placed-gnome`'s `placing`, frame by frame |
| `editor/src/main/main.ts`'s `byHand` | **while something is being placed every key in Settings is the main process's, before the page, and Esc ends it**, since on GNOME the screens cannot have the keyboard, and a Tab and an Enter pressed what the dimming hid; on every desktop, and whatever ends it, the page has its keys again. Held by `check:placing` and `check:add-deck` |
| `src/drivers/virtual.ts`'s `drawPlaced` / `sendPlaced`, `DeckSession.renderPage()`'s `pageDrawn` | **a placed deck's page is sent whole**: nothing until its background and every key are drawn, then all of it between "hold" and "let go"; the canvas frame clears nothing. A page, a resize, a wake or a sleep that comes meanwhile starts it again, and the older one is dropped. Held by `smoke-placed`, frame by frame with the real helper |
| `panel/panel.c`'s `update_clickable`, `dim_drawn`, `panel/wayland.c`'s pointer | **a placed deck takes clicks only where something is drawn inside its outline**, so a background at 0% lets them through and one at 1% does not; **it dims its own pixels and never its alpha**; **the pointer leaving is a lift**, as no button-up comes after a lock; only the left button is a touch, and a move is told only for a contact the daemon follows. Held by `smoke-placed` |
| `src/deck-place.ts`'s `around()`, `src/name-strip.ts` | **what a frame adds to a page is worked out in one place**, the strip's height with it: the daemon, placing's rules, the editor's picture, the dialog's and Settings' sizes all ask it. A deck's height is never its page's and twice the padding. **The editor and the deck draw the strip from the same numbers**, and the letters' tone is the deck's to say. Held by `smoke-placed`, `smoke-placing-rules` and `check:frame` |
| `editor/src/renderer/PlacedDeck.tsx`, `DeckGrid`'s `framed` | **a placed deck in the editor is the deck's own picture, at its own size**: compared pixel by pixel with what the helper is sent, for six frames. The background is drawn by the frame, under its padding too, never by the grid as well. **The Frame panel shows what is saved, never what is previewed**, as the background's does. A deck narrower than its whole header gets the compact one, decided from what the whole one would need, which is why what it leaves out is hidden and still measured; the Editing marker is not counted, or a click would change the header. Held by `check:frame` |
| `PanelDevice`'s `offer`, `panel/wayland.c`'s right button | **Turn off is over every key, in every picture sent while it is shown**: a key redrawn meanwhile is combined with it. It is refused while the session is locked, as any touch is; any page shown, a resize, sleep, being placed and closing put it away, and **every place it has been is drawn without it**, however busy the helper was. It must never need the editor, a panel or a tray. Held by `smoke-placed`, with the real helper too |
| `PanelDevice.draw()`'s `empty` | **an empty key that is hidden is sent clear, not left out**, so whatever was there is gone and clicks pass through it where the background is at 0%; **nor is it ever what a click or the wheel lands on**, or it would take one from a key seen through it. Asleep, its shape is left out too, which is known only once the page's keys are drawn. Held by `smoke-placed` |
| `src/drivers/placing.ts`, `PanelDevice`'s `sink` | **while decks are placed their helpers have no surface and are sent nothing**: their pictures go to the overlays, whole. Every end — Done, Esc, a lock, the one who asked gone, the screens changed, a deck out of the config — gives each its surface back or closes it, and quits every overlay; **the overlays go only once every deck's own surface has its page**, and through X11 a moment after. **The answer names only decks dragged or resized**: naming one whose screen is missing would take it from that screen. The daemon never writes a place. Held by `smoke-placing`, `smoke-placed-gnome` and `check:placing` |
| `src/drivers/placing.ts`'s `create`, `src/drivers/new-deck.ts`, `VirtualDriver.placeNew` | **a new deck is placed without touching one that is there, and nothing is made until Place**: every other end — Esc, Cancel, a lock, the one who asked gone, the screens changed — leaves nothing on any screen and answers `cancelled`. **The overlays of a grid that was placed go only once its deck's page is shown**, or after two seconds. Held by `smoke-placing` and `smoke-placed-gnome` |
| `editor/src/renderer/AddVirtualDeck.tsx`, the `addPlacedDeck` edit | **the dialog saves once, at its end, in one edit**, listed last so it is on top; closed while something is on its way, what comes back is dropped and the screens are given up. A layout with no controls is never saved, so Blank is a Medium grid on disk until its first control, as a new page's is. The tap that can follow on GNOME changes nothing in the configuration, and Settings, which Blank closes, waits for it. Held by `check:add-deck` and `check:placed-touch` |
| `editor/src/main/profile-delete.ts`'s `removeDeckKeepingACopy`, the `removePlacedDeck` edit | **a placed deck and its pages, in every profile, go only once a copy of the configuration is kept**; refused otherwise. `removeVirtualDeck` takes a touchscreen's pairing and refuses a placed deck, whose pages it would leave behind. Held by `profile-delete.test.ts` and `check:add-deck` |
| `src/drivers/virtual.ts`'s `filledOf` / `hidden` | **a screen is in use while the deck that fills it is on, and only then**: no placed deck is shown on it or put on it. **Nothing grabs or pairs a touchscreen for a placed deck, and nothing reads one but the tap GNOME may need, until it is made**: its fingers are the desktop's to give, or every other program on that screen would lose them. Held by `smoke-placing` and, with the real helper's fingers, `smoke-placed` |
| `src/placing.ts` | **a deck is kept in its screen's room**, so never over a taskbar or past an edge; **a resized grid's area is one its key gives exactly**, and `remakeGrid()` gives that key back, so resizing up and down again changes nothing. It comes of the deck's size alone, never of measuring the last grid. Held by `smoke-placing-rules` |
| `DeckSession.onWheel()`, `panel/wayland.c`'s `wheel_frame` | **the step is the wheel's alone**; never past the range, nothing while a finger has the control, nor locked or asleep; one reported movement is one step at most. Held by `smoke-placed` |
| `editor/src/renderer/App.tsx`'s empty layouts | **a connected deck with no keys in the profile is given a blank page, but not a virtual deck the config no longer has**: the daemon lists one for a moment after it is removed, and the editor wrote it back. Held by `check:placing` |
| `src/geometry.ts`'s `KEY_CORNER` / `gridKey` | **every virtual deck's grid keys have rounded corners, in geometry, never in the config**; a custom page (`preset: "free"`), and a control with a shape or radius of its own, are left alone. Held by `smoke-virtual` and the editor's `virtual-panel.test.ts` |
| `src/drivers/panel-frames.ts`'s `imageFrameParts`, the virtual driver's `draw()` | a key's pixels go to the helper **without a copy**, its header and the cached render in two writes — the copies were ~8.5 MB of garbage on each output return; so a render handed to `draw()` must never be changed afterwards. Held by `smoke-virtual` and `smoke-panel` (the real helper, a frame in two writes) |
| `src/actions/system.ts`'s `launch()`, or anything that starts a program from a deck | **nothing launched from a deck may be the daemon's child.** It goes through `launch()` (`systemd-run --user --scope`); a plain or detached spawn stays in `deckhand.service`'s cgroup, and every stop of the service — each update, a crash restart, logging out — kills it. Not `KillMode=process`: that leaves the helper, `pactl subscribe` and `udevadm monitor` behind |
| `panel/idle.c`, `src/services/idle.ts`, `src/services/desktop-inhibit.ts`, `udev/60-deckhand.rules`'s Stream Deck lines | **the compositor counts, never Deckhand**; the plain notification, so its inhibitors keep the decks lit; **and KDE's own inhibitions, which it doesn't count: while powerdevil lists one naming `idle` the helper doesn't run**, followed by the signal, which names the property as invalidated with no value, so each is followed by a read; `sleep` rows don't count; **the helper runs only while dimming is set and a Stream Deck is attached**; a helper that stops rides `recovery.ts`; one that says the protocol is absent is not retried until the settings change. **The re-dim deadline is one-shot, armed only by a press while idle**: cancelled by resumed, restarted by another press, overridden by a lock. **A Stream Deck's own keyboard device, where the kernel makes one, is left to the desktop**, never hidden from its input: its presses are what keep the desktop awake while someone uses only the deck. Virtual decks are never idle-dimmed. Held by `smoke-sleep` and `smoke-panel` |
| `src/sleep.ts`, `DeckSession.applySleep()`, `src/input.ts`'s `lockDecks()` and `mayPress()` | **only this sets a deck below `clampBrightness`'s 5** — a Brightness key, slider or dial stays 5–100; a level set while asleep is kept and woken to; **a press that only wakes a deck swallows its release too, but a key held down before the sleep is still released**, so nothing stays held. **In a lock a press on a Stream Deck does nothing whatever**, asked before anything else: no key, no wake, Sleep all decks and idle left as they are, and not by the setting, which is the light's alone; what was held is let go as the lock comes, each deck's own first and then whatever is left (`input.releaseAllHeldBy('deck')`, in a microtask, or a key would be released twice), all at once and never in turn, so a slow On release undoes nothing after the unlock; **and no deck's action, of either kind, presses a key until the lock ends, nor one begun by then after it** (`input.lockDecks()`, `mayPress()`; `ActionContext.lockChanges` is taken once an action, as it begins, and never once a step: a fresh one would let Enter follow half a text; an action a lock has ended releases nothing either, for the lock has let go of all it held, and a key it would lift is one pressed since). A press while the desktop is idle wakes one deck, one while Sleep all decks is on all of them. A virtual deck never sleeps on a lock. Held by `smoke-sleep`, on the real daemon and at KDE's own lock screen under a headless KWin too, and by `smoke-placed` for a virtual deck's actions |
| `panel/panel.c`'s `brightness`, `PanelDevice.setBrightness()`, `panel/wayland.c`'s copy | **the canvas is always drawn at full brightness and dimmed as it is shown** (`dim_out`), so **a change is the level alone**, never a clear and a redraw: a quick drag of a Brightness slider blacked the panel out and fell seconds behind when it was; **each buffer copies only what changed since it was last shown**; **a level is light given off: values are scaled by (level / 100)^(1 / 2.2)** (`LIGHT`, a table), so 5 is dim and lit, never black; **it dims the whole deck, a see-through background included, as black laid over it** — colour and alpha alike move toward opaque black, so what shows through darkens too, and at 0 the screen is opaque black, never clear; a virtual deck is at 100 unless set, never `defaults.brightness`, or every panel would darken on update. Held by `smoke-panel` (real pixels), `smoke-virtual` and `smoke-brightness-drag` (the real helper under a headless KWin: a fast drag, every frame shown checked for black, a missing key or an old level after the lift) |
| `src/services/session-lock.ts`, `src/drivers/virtual.ts`'s touch path, `attach()` in `src/index.ts` | **no touch from a virtual deck runs an action unless logind says the session is unlocked and active**; a state that cannot be read counts as locked; every key held when the lock comes is let go. Reading the device directly bypasses the lock screen, so this is the lock. **A Stream Deck asks `lastLockState()` instead: what logind last said**, so a lock outlives logind, and a machine without one still has working decks; forgotten once no deck is attached and no action one started still runs: **every action of a deck's runs inside `followedDuring()`**, or the only deck unplugged takes the lock's word with it and the action types on into the password box. **`attach()` waits for the first answer before a Stream Deck is started**, two seconds at most, so one plugged in during a lock runs no key, and is not lit unless `onLock` is off. **A bus that closes cleanly is an 'end' on dbus-next's own connection and nothing else**: missed, the state stands for good, and a locked deck is dead until the daemon restarts. Held by `smoke-virtual-touch`'s and `smoke-sleep`'s fake logind |
| `src/screens.ts`'s `isScreenOff`, `src/drivers/virtual.ts`'s `refusal()` | **a touch, a click, a turn of the wheel or a right-click on a virtual deck whose own screen is off does nothing: Deckhand wakes neither the screen nor a deck asleep**; a touch begun in the dark is nothing until it lifts, and one begun with the screen on lifts as usual. The screen is the one the deck is on now, and its power the kernel's word, **read as each begins and never kept, polled or watched** — by itself, never through `listScreens()`, whose `edid` and `modes` wait while the kernel is probing a screen; **the lock is asked first**; **a state that is missing, unreadable or unknown counts as on**, the opposite of the lock's, so a machine that gives none is as it was. Held by `smoke-virtual-touch`, `smoke-placed` and `smoke-values` |
| `src/drivers/virtual.ts`, `src/hit-test.ts` | **the daemon hit-tests, never the helper**; a touch owns the control it started on until it lifts, wherever it lifts; every touch is let go on a lock, a panel change, or the touchscreen or screen going. **A touch is tested on the control's real shape, and the later of two overlapping controls in the panel's list is on top** — geometry carries that order (`z`) because keys are in reading order, which is not it. Held by `smoke-shapes` and `smoke-virtual-touch` |
| `src/touchscreens.ts`'s `pairedElsewhere`, `PanelDevice.syncTouch`, Settings' Tap again | **a pairing from another port or computer needs pairing here, and Tap again repairs it in place**: `not-paired` when the pairing has named no connected touchscreen since the config gave it, one of its model is connected, and no other virtual deck's pairing names that one; `missing` when the one it named went away, whatever else is connected. Nothing is read until the tap. **Tap again pairs on the connector the deck is shown on (`status`'s `output`), never the config's**, which is where it was set up and may not exist here; the repair stores both. **Every change of touch tells the session**, so the editor's row follows it. Held by `check:repair` and `smoke-virtual-touch` |
| `src/value-controls.ts`, `DeckSession`'s value path (`onValue`, `pumpWrites`, `endDrags`) | **a slider or dial takes only an action with a `value`** (Volume, Brightness, User volume), refused by the editor's drop and its main process alike; **its level is read from an event-fed cache and never polled**; **one write in flight, the newest waiting** — never a queue, never a timer; a volume drag skips the cache's re-read until its last write; **every way off a page ends a drag with the value where it is** — a lock, a page change (a page with the same controls too), a panel change, the deck closing; a failed write marks the control and stops that drag's writes. Held by `smoke-values` |
| `panel/panel.c`'s `M`, `panel/evdev.c`'s moves, the virtual driver's `driving` | **the helper reports a finger's movement only for a contact the daemon asked it to follow**, at most once per frame, until it lifts; a follow for a contact not down is ignored, and a new contact in the same slot is not followed. Only the first finger on a slider or dial moves it. A button's touch is down and up only. Held by `smoke-panel` (the real helper) and `smoke-values` |
| `src/value-face.ts`, `src/value-controls.ts`'s built-in art | **layers are drawn once per change of art, label or badge, and put together per value in plain JavaScript** — never a rasterisation per step (measured: ~24 ms a step with sharp against ~2–3 ms); the same value again is the same Buffer, kept per art for a few values, since two controls drawn alike share one art. **`assets/art/` is the generator's output at the design's reference sizes (46 × 130, 76 × 76)**, held equal by `smoke-values`; a built-in is drawn for its box, never stretched; **an image chosen is drawn in its area (`layerArea`): the thumb, knob and base keeping their proportions, the track and background stretched. The level is never an image** — Deckhand draws the fill under the thumb and **the ring over the knob**, so no art hides it. **A slider or dial is a rectangle**; an older round one is made one on load (`migrateValueControls`), as a fill or ring image becomes the drawn level. **A slider's travel is one rule, `sliderTravel`, on the deck and in the editor** — never measured from pixels — and the editor draws every layer over the control's whole box, as the deck does. **A stretched SVG is stretched in the editor too**: an SVG in an `<img>` keeps its own proportions inside whatever box `object-fit` gives it, so the editor's icon protocol serves a stretched layer's SVG inside an outer SVG of its own size that stretches (`stretchedSvg`) — drawn at its size first, as sharp draws it, a viewBox of other proportions keeping its own fit inside, then stretched. Held by `smoke-values`, `check:values` and `check:value-art`, which compares the editor's pixels with the deck's |
| `src/shapes.ts`, `src/render.ts`'s `renderFace` | **each shape answers three questions — inside, outline, largest inner rectangle — and nothing else branches on the shape**: the label, a level and the failed badge go in the inner rectangle, the icon is the square at the shorter side, the fill covers the shape, **and everything outside it is alpha 0**. **A virtual deck's face has its outline (`OUTLINE_PX`) inside the shape's edge**, drawn twice as wide on the edge so the shape's cut leaves the inner half; a Stream Deck's key never has one. Without it, a square key with square corners is `renderButton`'s byte for byte; a Stream Deck's keys never take this path. Held by `smoke-shapes`, `smoke-virtual` and `smoke-panel` (real pixels) |
| `panel/panel.c`'s `draw_image`, `src/drivers/panel-compose.ts` | **the helper puts the background under every image, and an image is clear wherever nothing is drawn**: never blend over the old pixels (a soft edge builds up over itself, a lower control redrawn paints over the upper), and never fill a gap in the daemon (the page's see-through background shows there). The background under an image is the page's, pixel for pixel — its colour, or its picture — at the deck's brightness. A control whose box another overlaps is sent as every control touching it, combined in the panel's order **at the moment it is sent, never when it is queued**: the queue holds controls, not images, or a control queued behind a busy helper carries a face since replaced over the newer one, and nothing redraws it. Held by `smoke-panel` (real pixels), `smoke-shapes` and `smoke-virtual` |
| `src/page-background.ts`, `PanelDevice.setBackground()`, `panel/panel.c`'s ground (`'G'`) | **a page's background is the whole screen's, under every control, and controls never fade**. **Plain black and opaque — every page before backgrounds, and a new page — sends nothing but the canvas frame**. **The helper's buffers are always `ARGB8888`, premultiplied, and a surface's buffers never change format** — KWin 6.7 and earlier keep a surface's texture in its first buffer's format, so a change from `XRGB8888` left a see-through page solid; **the surface is declared opaque (its whole opaque region) exactly while the background is opaque**, before its first frame, and its alpha is then 255 everywhere. The background is sent after every canvas frame (which resets it), before the keys; the same background again sends nothing. Its picture is drawn by the daemon at the screen's size on a page change, an edit or the screen coming back — **never on a clock**; a picture drawn for an older background is dropped. **A texture, and an image as Tile, is repeated pixel for pixel from the top left, never scaled** (`tiled()`), in a placed deck's frame at any scaling too. It is done on the daemon's own thread, so a row is filled by doubling, never by a copy for each repeat: a tile a pixel wide on a 4K screen held every key for a quarter of a second. **A texture or an image is held to PNG, JPEG, WebP, GIF or SVG, 10 MB and 4096 px on its longer side** (`src/image-limits.ts`, one wording for the log and the editor): refused, the colour is shown alone and the log says why, once. Held by `smoke-panel` (real pixels, alpha and buffer formats under a headless KWin), `smoke-virtual` and `smoke-textures` |
| `src/textures.ts`, `assets/textures/`, `Config.textures`, the `addTexture` and `removeTexture` edits | **a built-in texture is named `builtin:<name>`, never a path, and no name is also a built-in icon's** (both are found by it, in `textures/` beside `icons/`); the files are the generator's output, held equal; **an added one is a path, never copied**, and an export and import carry the list's and the pages' alike (`holdsIcon`, `holdsIconList`); **removing one takes it off every page that has it, in every profile**, each left with its colour and opacity, so no page names one nobody can see. Held by `smoke-textures`, `textures.test.ts`, `export-bundle.test.ts`, `import-bundle.test.ts` and `check:background` |
| `editor/src/renderer/BackgroundPanel.tsx`, `PageGround.tsx`, `DeckGrid.tsx`'s key fill | **the editor draws a page's background as the deck does**: behind the keys over the whole screen, a picture the limits refuse left out, **a repeated one as large against the deck as the screen shows it** (`DeckStatus.scale`: a tile is the screen's pixels, the layout the deck's units), and **every control on a virtual deck opaque over it, an empty one the plain key face** — the background never shows through a button; a checker stands for what the real screen would show through. **The panel shows the saved background, never the preview**: the opacity is previewed on the page while it moves and saved when let go, and the next change made there must not carry an unsaved one. **Texture and image are one layer**: choosing either clears the other. Black, Fill and 100% store nothing. A Stream Deck has no background icon and draws none. Held by `check:background` and `check:one-deck` |
| `editor/src/renderer/App.tsx`'s Edit layout, `editor/src/main/config-document.ts`'s `setLayout` / `restorePage` | **a layout with no controls is never saved and never shown**: emptied, the page goes back as Edit layout found it and the editor alone shows it empty; Blank saves nothing until its first control; the daemon passes over a hand-written empty panel. **Done sits on the header of the deck being edited, beside the lit Edit layout, in the accent colour** — `check:layout` holds that it is seen at the window's normal size, not merely present. **Every way out of the mode is Done** — Done, the lit button, closing the window, another profile, a deck key changing page or profile — because every change is already saved; the mode ends only when its page or deck is gone, never on a save still on its way. Held by `check:layout` and `layout-edit.test.ts` |
| `editor/src/renderer/useBulk.ts`, `editor/src/shared/bulk.ts`'s `placeOnControls` | **on a custom page a key lands only on a control that exists**: rows and columns mean nothing there, and two controls can share them. A paste goes onto the selected controls, one each, and with none selected pastes nothing; a key dragged from another deck goes onto the control dropped on; Copy to page and Copy to device, which copy to the same places, are refused **whenever either page is custom**. Held by `check:layout` and `bulk.test.ts` |
| `editor/src/main/config-document.ts`'s `setPagePanel` / `setLayout`, `DeckPanel.tsx`'s header | **a page is a grid or custom for its whole life**: Edit layout is offered on a custom page only, Change layout… on a grid page only and only to another grid, and the main process refuses the rest — Change layout…'s edit on a custom page or to a custom panel, and Edit layout's save over a grid page that has keys. A new page started from Blank waits on disk as the deck's default grid, with no keys, until its first control. Held by `layout-edit.test.ts` and `check:layout` |
| `editor/src/shared/layout-arrange.ts` | **the grid and snapping are separate, and Shift ignores both**; snapping, when within reach (6 screen pixels), wins over the grid; **several controls move as one**, stopped where the first meets the canvas's edge, so their places relative to each other never change; align is against the selection's own bounds, match is to the first one selected. Grid, pitch and Snap are editor preferences, never `config.json`. Held by `layout-arrange.test.ts` and `check:layout` |
| `editor/src/shared/templates.ts`, `src/config.ts`'s `validateTemplates` | **a template is a layout and nothing more** — each control's place, size, shape and Lock proportions, at the size of the screen it was saved on; never an action, art or label. Names are unique ignoring case; a name in use is replaced only when asked. **A page from a template is a copy**, not linked, its own canvas kept, scaled to fit another screen, centred. **The editor draws it as the deck does, in the grid and in Edit layout alike** (`layoutScale`): the screen fitted to the frame, then the layout inside the screen — never the layout straight into a frame its header widened. Kept in `config.json` so a backup and an export carry them; the daemon validates them and never reads them otherwise. Held by `templates.test.ts` and `check:layout` |
| `editor/src/shared/layout-edit.ts`'s `resizeBox` / `typedSize` | **Lock proportions holds at a limit**: both sides are scaled by one factor to fit the canvas and the smallest size, never clamped one at a time — a box distorted once becomes the ratio every later edit keeps. Held by `layout-edit.test.ts` |
| `editor/src/renderer/DeckGrid.tsx`'s `placeOf`, `LayoutEditor.tsx` | **a virtual deck's page is drawn where its panel places each key, at its shape, on every page, preset or custom**; a Stream Deck keeps its grid and gets no Edit layout. **Only a custom page (`preset: "free"`) is edited**, and outside the mode nothing changes a layout. Held by `check:layout` and `check:one-deck` |
| `src/panel-presets.ts`'s `pagePanelOf` / `defaultPanelOf` / `migratePagePanels`, `src/drivers/virtual.ts`'s `layoutFrom` | **a virtual deck never attaches with zero keys**: the page's own panel (one with no controls passed over, as if absent), else (a config not yet migrated) its layout's, else the deck's default (`decks[key].virtual.panel`), else a Medium grid for the screen. **Every page made without a choice gets the deck's default**, copied from no other page or profile — a profile made after the deck showed nothing in `v0.8.0`. **The migration keeps every page's grid and keys**: each page takes the panel its profile showed, and a deck without a default is given the one it fell back to; the daemon reads it in memory, the editor saves it once. Held by `virtual-panel.test.ts`, `config-store.test.ts`, `check:virtual` and `smoke-virtual` |
| `src/deck.ts`'s `relayoutFor` / `goToPage` / `goBack` / `reconfigure` | **a page change re-lays out a virtual deck only when the page's controls differ**: a new set is a canvas frame, which clears the screen, then every key; the same set draws only the keys that changed, as before. What was held is let go first, as on any way off a page. Held by `smoke-virtual` and `check:virtual` (the helper's frames) |
| `editor/src/renderer/model.ts`'s `pageGeometry` | **the editor draws a virtual deck's page at that page's grid, from the config**, never the deck's live geometry, which is whatever page the deck shows — Copy to device, a link's key number and the canvas all name pages not shown. A Stream Deck's keys are the daemon's. Held by `virtual-panel.test.ts` |
| `editor/src/renderer/Toolbar.tsx`'s `PageTab` / `AddPage`, `DeckPanel.tsx`'s header | **a Stream Deck's page menu, header and New page are as they were**: Change layout… — in the page tab's menu and as a button in the deck's header — and the grid picker are a virtual deck's only. Held by `check:one-deck` and `check:virtual` |
| `panel/output-name.c`, `src/connector-names.ts` | **an output is found by the kernel's connector name as given first, then by mutter's spelling of it, and a name as given always wins**, so KDE, which gives the kernel's names, is unchanged; every lookup in `panel/wayland.c` goes through `output_pick`. The two tables are the same, read from mutter's and the kernel's own sources: only `HDMI-A`, `Unknown` and `Writeback` differ. Held by `panel-output-names.test.sh` |
| `src/services/gnome-touch-map.ts`, the editor's `followTouchMapping` and `setUpTouch` | **nothing is written or put back unless mutter's `DisplayConfig` is on the session bus** — never `dconf` run at all otherwise, which also keeps a test daemon, held off the desktop's buses, from acting on a real record. **What was there before is put back as it was: unset with `dconf reset`, never `['', '', '']`**, which mutter takes as set; a value changed since Deckhand wrote it is left alone. The mapping follows the config on disk — written once a pairing's edit is in `config.json`, put back when one is removed and at uninstall, and settled at start and after every reload, which releases only pairings saved before the file read was written — **a pairing dated by `config.json`'s time once it has it, never by when its mapping ran**, and a mapping whose turn comes after a newer config without it is not written — and one model's entry is shared by every deck of that model. **What a tap for placed decks writes is their screen's** (`screenOwner`), kept while the configuration has a deck placed there, one that is off too; it is written only for a deck the file on disk has, and dated by that file as it was when the tap was asked for. **The tap is offered by reading alone** (`astray`), only for a touchscreen no deck is paired with, not the computer's own unless it has two screens of its own, whose mapping names no connected screen, and only on the screens mutter says its touches do not go to; **never by the size it says it has**, which mutter goes by and a controller can have wrong. **Once made it is offered on every other screen's decks** (`again`), the computer's own screen's too, or one made for the wrong screen could not be put right. **It hears only such a touchscreen, and holds it from the desktop.** While one of a model is connected the last tap says whose it is; while two are, the first, for as long as its screen is there, unless it is the same one tapped again (`tapped`: its serial, where no other connected says the same, or its port); two panels alike share a key, and are held to it as well. **A later tap drops only what a tap for placed decks said**: a deck's pairing goes with the deck, since its own touchscreen may only be unplugged. A screen mutter has no name for ("unknown") is never written, since no mapping can match it. **Every ask of mutter ends**: on an error, on the connection's clean close (dbus-next gives it only as an `end` on its private connection) and on a one-shot deadline, since every change waits in one queue. Held by `smoke-gnome-touch-map`, `gnome-touch-map-dconf.test.sh` (the real dconf, on a scratch database), `check:virtual`, `check:repair`, `check:placed-touch` and `uninstaller.test.sh` |
| `src/screens.ts` | **a screen's key never contains the EDID's numeric serial**: the Xeneon Edge and two identical HP monitors all report the same placeholder there; only the text serial, cleaned of unprintable bytes (one carries a NUL), tells screens apart |
| `panel/wayland.c`, `src/drivers/virtual.ts`'s helper exit | **losing the output is not losing the screen**: the helper waits for its output to be announced again (no timer) and the daemon draws everything on its next `ready`; only the kernel's connector state ends a virtual deck. **A helper that stops unasked closes its deck's session** — listed again with its screen still connected, the session would stay open around a helper that is gone, showing nothing and reported connected. Held by `smoke-panel` (a headless KWin's output disabled and enabled) and `smoke-virtual` |
| `panel/evdev.c` | **the paired touchscreen is grabbed, and a failed grab is an error**, never a silent read the desktop also sees; a path that is not an input device is refused unless `--touch-test-range` is given, which only tests pass |
| `src/services/hotplug.ts` | **a display event rescans only when the connected screens or their keys changed**, and is ignored with no virtual deck configured: `drm` change events have arrived every few seconds at rest with nothing plugged in. **Screens and touchscreens are waited for apart** (`watchScreens`, `watchTouchscreens`, on the one `udevadm`), since a watch hands on only the last event of a burst: a card's, half a second or less after a touchscreen's own, was all that was heard. Held by `smoke-virtual-daemon` |
| `udev/60-deckhand.rules`, `udev/deckhand-touch-access`, `editor/src/main/touch-access.ts` | **no touchscreen stays readable unless it is paired as a virtual deck, and only from its pairing** (the maintainer's decision, 2026-10-17). A rule granting a touchscreen opts it out of Wayland's separation of programs' input: any program the user runs could read it, a laptop's on-screen keyboard included. So no rule at install, no rule for every touchscreen, and one entry per paired touchscreen — its IDs, and its serial when it has one — written by the root helper at pairing, removed with its deck and at uninstall. **The grant is a file ACL for the user who paired it, read only, never `TAG+="uaccess"`**: udev's tags are sticky until the device goes, and its seat rule re-grants on every re-trigger, so a uaccess grant cannot be taken back (measured). **Nothing re-triggers a touchscreen**: access is set and taken off directly. The temporary access for the tap is dropped on every path: a deck added, a cancel, no tap, the editor gone, a kill, 5 minutes; for the tap of a placed deck on GNOME as soon as it is made, and it is never made a rule. The helper takes no paths or user from its caller and refuses any serial udev would read as a pattern. Never the "mouse" twin either, a plain mouse to udev. Held by `touch-access.test.sh`, `udev-trigger.test.sh`, `check:virtual` and `check:placed-touch` |

## The control socket

Newline-delimited JSON over a stream socket at
`$XDG_RUNTIME_DIR/deckhand.sock`, mode `0600`. Clients send requests and get
replies, and can subscribe to `state`, `config` and `audio` events.

- **Nothing in the daemon waits on a client.** A slow reader is disconnected
  rather than buffered without limit.
- **Keystrokes sent over the socket run one at a time, daemon-wide.** They
  share the helper's queue with physical key presses, so a script flooding
  the socket cannot delay a press on the deck.
- **Keys held by a socket action are released when it finishes.**
- **The editor's previews are cleared when its connection closes**, so a
  crashed editor cannot leave a key showing something unsaved.

## Installation

Per user, under the XDG directories: the app in `~/.local/share/deckhand`, a `systemd
--user` unit, and the `deckhand` and `deckhand-editor` commands in `~/.local/bin`. The
pieces that need root are a udev rule granting the logged-in user access to the decks and to
`/dev/uinput`, and the touchscreen pairing helper, installed root-owned so that nothing the
user can write runs as root; touchscreens are granted for good only one at a time, as they
are paired (above). Uninstalling always removes the rule, every paired touchscreen's rule
and the helper, because they let any of the user's processes synthesise keystrokes and read
those touchscreens. On GNOME it also puts back each touchscreen mapping Deckhand wrote, as
it was before.

**One install script, not a package per distribution.** `scripts/install.sh`
checks what a machine needs and names everything missing at once, and rolls
back if the new copy does not stay up. It installs two ways, sharing
everything after the app directory is staged:

- **A release** (what end users get): the script attached to a GitHub release
  downloads that release's prebuilt package, checks it against the release's
  `SHA256SUMS`, and proves its binaries load on the machine before touching
  anything installed. Nothing is compiled there, so a user needs no Node,
  npm or compiler. `scripts/release.sh` builds releases only from a clean,
  annotated tag, from `git archive` of it, so a release contains nothing that
  is not in a commit. The two binaries Deckhand compiles, the input and
  display helpers, are compiled on AlmaLinux 8 (glibc 2.28); every other
  native file is an upstream prebuild. Then every binary in the package is read, and the release is
  refused if any needs a newer glibc or libstdc++ than the floor, or if either of those two is linked to
  anything beyond what it should be — a failure on
  the maintainer's machine instead of a stranger's. Before publishing, the
  package is loaded in containers of the distributions it claims, installed
  the way a user installs it, and the tests are run against that install.
- **A developer install**: from a clean git checkout, built on the machine,
  so what runs can always be traced to a commit. Where the kernel
restricts unprivileged user namespaces (Ubuntu 24.04 and later), it adds an
AppArmor profile for the editor's own Electron rather than a setuid sandbox
helper. A setuid binary under a home directory silently does nothing on a
`nosuid` mount.
