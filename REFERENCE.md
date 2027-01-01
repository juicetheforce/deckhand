# Deckhand reference

The details behind the [README](README.md): installing, the configuration
format, every action, the `deckhand` command, the control socket, and working
on the code. Why things are the way they are is in
[ARCHITECTURE.md](ARCHITECTURE.md).

- [Installing](#installing): [the release install](#the-release-install),
  [the developer install](#developer-install), [building a release](#building-a-release)
- [Updating and uninstalling](#updating-and-uninstalling)
- [Using it](#using-it)
- [The deckhand command](#the-deckhand-command)
- [Configuration](#configuration)
- [Actions](#actions)
- [OBS Studio](#obs-studio), [VTube Studio](#vtube-studio), [Twitch](#twitch)
- [Home Assistant and webhooks](#home-assistant-and-webhooks)
- [The control socket](#the-control-socket)
- [Troubleshooting](#troubleshooting)
- [Developing](#developing): [running it](#running-it-while-developing),
  [testing](#testing), [traps in the checks](#traps-in-the-checks),
  [environment traps](#environment-traps)

## Installing

### The release install

This is what the README's line does:

```bash
curl -fsSL https://github.com/juicetheforce/deckhand/releases/latest/download/install.sh | bash
```

The script is the one attached to the newest release, and it installs that
release. In order, stopping at the first thing that fails, with nothing
changed:

1. **Checks the machine** and names everything missing at once. If a package
   can supply what is missing, it offers one command to install it for your
   distribution — shown in full, run only if you say yes:

   ```
   Some of that can come from this machine's own packages:
     sudo dnf install -y libusb1 pulseaudio-utils
   Run this now? [y/N]
   ```

   It knows apt, dnf and pacman; elsewhere it names what is missing and leaves
   the installing to you. Piped from `curl`, it asks at your terminal; with no
   terminal at all it prints the command and stops.
2. **Downloads** the release's package (about 130 MB) and `SHA256SUMS`.
3. **Checks the download** against `SHA256SUMS`. That catches a corrupted,
   cut-short or wrong file, and that is all it does: the checksums come from
   the same GitHub release as the package, so they do not prove who made it.
4. **Unpacks it and proves it runs here**: the bundled Node starts, the
   device and image libraries load, and the editor's Electron finds its
   libraries.
5. **Installs it**, starts the service, and puts back the previous version
   if the new one does not stay up. An update ends by reminding you to close and
   reopen the editor if it is open.

`curl -fsSL …/install.sh | bash -s -- check` runs only step 1 and changes
nothing. Running the line again on the version already installed says so, with
the same reminder, and stops; `bash -s -- install --reinstall` installs it again.

It installs for your user only:

| What | Where |
| --- | --- |
| The daemon, its Node, the key-injection and display helpers and the editor | `~/.local/share/deckhand/` |
| The systemd user service | `~/.local/share/systemd/user/deckhand.service` |
| The `deckhand`, `deckhand-editor` and `deckhand-uninstall` commands | `~/.local/bin/` |
| The editor's desktop entry and icon | `~/.local/share/applications/`, `~/.local/share/icons/` |
| A udev rule giving your user the decks and `/dev/uinput` | `/etc/udev/rules.d/60-deckhand.rules` |
| The touchscreen pairing helper, root-owned, used only to pair a touchscreen, to take that away, and for the one tap a deck placed on a touchscreen may need on GNOME | `/usr/local/libexec/deckhand-touch-access` |

**`sudo` is asked for only to write the udev rule and the pairing helper**, and
only when either is missing or has changed — and, on distributions that restrict unprivileged user
namespaces (Ubuntu 24.04 and later), once to add an AppArmor profile that
lets the editor start. The installer reports whether your user can open
`/dev/uinput` and each connected deck.

#### Requirements

The installer checks all of these.

- An x86_64 machine with glibc 2.28 or newer: any current Fedora, Ubuntu,
  Debian, Arch or RHEL-family distribution. Each release is checked to load on
  AlmaLinux 8, Debian 11 and 12, Ubuntu 22.04 to 26.04, Fedora 44 and 45, and
  Arch before it is published.
- libusb 1.0, which the Stream Deck library links against (`libusb1` on
  Fedora, `libusb-1.0-0` on Debian and Ubuntu).
- For virtual decks only: libwayland-client (`libwayland-client` on Fedora,
  `libwayland-client0` on Debian and Ubuntu, `wayland` on Arch), which every
  Wayland desktop has; and polkit's `pkexec` and `setfacl` (the `acl`
  package), with which pairing a touchscreen asks for your password and
  gives Deckhand access to it. Without them the installer warns, and Stream
  Decks still work. On GNOME they are shown through Xwayland and X11's
  libraries (libX11, libXext, libXrandr and libXi), which GNOME itself needs.
- `pactl`, for the audio keys. That is **pulseaudio-utils** on Fedora, Debian
  and Ubuntu — a machine running PipeWire may still not have the command.
- A desktop session with a systemd user manager and a session D-Bus.
- `curl`, `tar`, `xz` and `sha256sum`, to download and check the package.
- For the editor's tray icon, a panel that hosts StatusNotifierItem icons.
  KDE Plasma does, and so does Ubuntu's GNOME; plain GNOME needs the
  AppIndicator extension. The installer warns when there is none.

It will not fix what no package fixes: `/dev/uinput` missing (`sudo modprobe
uinput`), a desktop that never reaches `graphical-session.target`, a session
with no seat.

### Developer install

Building from source, for working on Deckhand or for a machine a release does
not cover (anything but x86_64):

```bash
git clone https://github.com/juicetheforce/deckhand ~/src/deckhand
~/src/deckhand/scripts/install.sh install
```

It builds from the checkout and installs to the same places as a release. It
refuses a checkout with uncommitted changes, so what runs can always be traced
to a commit. `scripts/install.sh check` prints its preflight and changes
nothing. On top of the release's requirements (bar curl and xz), it needs:

- Node.js 22.12 or newer, from your distribution's packages, at
  `/usr/bin/node` — the service runs the Node the install was built with —
  plus `npm`. If your distribution's Node is older, you need nvm or a
  third-party repository; the installer will not replace it.
- `gcc` and `make`, your distribution's kernel headers, Wayland's
  client development files (`wayland-devel` on Fedora, `libwayland-dev` on
  Debian and Ubuntu, `wayland` on Arch) and four of X11's (`libX11-devel`,
  `libXext-devel`, `libXrandr-devel` and `libXi-devel` on Fedora; `libx11-dev`,
  `libxext-dev`, `libxrandr-dev` and `libxi-dev` on Debian and Ubuntu; `libx11`,
  `libxext`, `libxrandr` and `libxi` on Arch), to build the two helpers: key
  injection, and the virtual decks' display. X11 is for GNOME; its libraries
  are loaded there and nowhere else, so a desktop that needs none only has to
  build against the headers.
- Network access during the install, for `npm ci` and the editor's Electron.

To follow releases from source, clone a tag instead
(`git -c advice.detachedHead=false clone --depth 1 --branch <tag> …`; git
may print `warning: refs/tags/<tag> … is not a commit!`, which is harmless)
and update with `scripts/install.sh upgrade`, which moves the clone to the
newest release tag and installs it.

### Building a release

For maintainers. `scripts/release.sh build <vX.Y.Z>` builds only from a clean
checkout at that annotated tag, from `git archive` of the tag. It uses the
official Node, compiles the two helpers on AlmaLinux 8 (glibc 2.28),
and refuses the release if any binary in the package needs a newer glibc or
libstdc++, if either helper is linked to a library it should not need, or if a
shipped package carries no licence.
`bash scripts/test/release-ships.sh <vX.Y.Z>` then tests what ships: it loads
the package in containers of the distributions above, pipes its installer,
installs it on the machine, and runs the tests against that install.
`scripts/release.sh publish <vX.Y.Z> notes.md` uploads it with `gh`, with
`notes.md` (what is new) as its notes, always followed by the install-or-update
line; `scripts/release.sh notes notes.md` prints them first.

## Updating and uninstalling

**Update a release install by running the install line again.** It installs
the newest release, or says the one installed is already the newest.

**Uninstall**, with no network needed:

```bash
deckhand-uninstall          # asks whether to also remove your config
deckhand-uninstall --purge  # removes your config without asking
```

Uninstall removes the service, the installed copy, the commands, the desktop
entry and Deckhand's udev rule. The rule always goes, because it gives every
program you run access to `/dev/uinput`; with it go every paired
touchscreen's rule and the pairing helper in `/usr/local/libexec`, and the
editor's AppArmor profile where one was added. On GNOME it puts back each
touchscreen mapping that Deckhand set, as it was before. It also removes
`~/.local/state/deckhand/`, backups included — that is the app's state, not
your config. A developer install is removed the same way; the checkout is
yours to delete.

Day to day:

```bash
systemctl --user status deckhand
systemctl --user restart deckhand
journalctl --user -u deckhand -f      # follow the log
```

## Using it

The first time the daemon starts, it writes a starter configuration for the
decks that are plugged in: one profile, with the Deckhand logo on each deck's
first key. Pressing it opens the editor.

Open the editor from your desktop's application menu (**Deckhand**) or with
`deckhand-editor`. Selecting a profile or page in the editor switches the
decks to it; every change is saved as you make it and shows on the deck at
once. Each deck is drawn in a frame, its top bar showing its name, its size
and a **Page** menu; a deck shown alone sits in the middle, fitted to the
window and never larger than full size. The zoom bar, at the canvas's foot, is
there with one deck or several, and in Edit layout: −, +, **Fit** (or **Fit
all**) and **Reset** (100%). A zoom you set stays as the window changes size,
until Fit; at Fit, the view fits the window again as it changes. Leaving Edit
layout goes back to the zoom from before it. Zoomed in, the canvas scrolls to
every part of a deck. Closing the editor's window leaves it in the tray (a setting, on by
default); quit it from the tray menu, which can also turn off every virtual deck. Closing it changes nothing on the
decks.

**Several decks.** With two or more decks plugged in, the editor still opens
showing one. The device menu becomes a list headed **Show in editor**: tick a
deck to show it alongside the others, or click its name to show it alone.
Hidden decks keep working; they just aren't drawn. Shown decks sit on a
canvas: drag one by its top bar to match your desk. It snaps to the other
decks' edges and key columns and rows, and a deck dropped onto another is
placed against the edge nearest the pointer. The padlock in a deck's top bar
fixes it in place. Which decks are shown, where they are and which are locked are
remembered, by serial number, in
`~/.local/state/deckhand/editor/preferences.json`, not in the config. Click a
deck to edit it — a key, its top bar, or any empty part of its frame; a drag
of its top bar moves it instead. The page tabs are for that deck, and every deck,
that one included, has its own Page menu in its top bar. Drag a key onto another key of the same deck to
move it (the two swap), or onto another deck to copy it there, replacing
whatever that key held. A copied Go to page key whose page isn't on the other
deck keeps its icon and label and loses the link, and the editor says so.

**Virtual decks.** **Settings › Decks › Add a virtual deck…** makes a deck of **a
touchscreen**, which it fills, or puts one on **any screen**, as a panel you place, and
press with the mouse or, on a touchscreen, a finger (below, "A deck on any screen"). Screens
go by the monitor's name, with the connector after it when two are alike; one that is a
touchscreen deck already is in use. Cancel or Esc, at any step until the deck is made, adds
nothing.

**A touchscreen.** Choose the screen, enter your password when asked, tap the
screen when it shows "Tap this screen" (within 30 seconds; with no touch it says
so, and you can choose another screen), and choose a grid size. **Only a touchscreen
you pair stays readable by Deckhand, or by any program you run**
([SECURITY.md](SECURITY.md#device-access)): the password lets a small root helper
give access to every connected touchscreen until you tap, so that Deckhand can see
which one it is, and from then on to that one alone, and to your user alone — not to
whoever else logs in on the computer. Small, Medium and Large aim at keys
about 23, 30 and 45 mm apart, from the screen's own reported size, or from
its pixels when that size is implausible; **Grid Size** sets the rows and
columns, up to 12 × 24. **Every page
of a virtual deck has its own layout**, and the deck switches to it with the
page. **A page is a grid or a custom layout for its whole life**: to change
which, delete the page and make a new one. **The size chosen at Add is the
deck's default**: its first page has it, and so does every page made for it
without asking — a profile's first page for the deck included. **New page**
on a virtual deck offers the grids, **Blank** (an empty custom layout, opened
straight in Edit layout) and your saved **templates**, whatever you last
picked on that deck already chosen. **Change layout…**, on a grid page only —
a button in the deck's top bar beside its Page menu, or in a page tab's
right-click menu — gives that page another grid: keys keep their row and
column, and any with no place in the new grid are named before anything
changes, and removed only when you confirm. Only that page changes.

**A deck on any screen.** Give it a name, or keep the one filled in, a size and
its first page's background: black, a built-in texture or one you have added. There
are two ways to size it:

- **Draw on screen.** The screen you chose dims: drag out a rectangle. Its edges go
  to the screen's and the taskbar's when they come near, or, on GNOME, to the top bar's
  and the dock's. Then move it, pull its
  handles, and click **Place**. Its first page can be Small, Medium, Large or your
  own rows and columns, worked out for that rectangle (two sizes that come to the
  same grid are offered once), **Blank**, or a template. Blank closes Settings and
  opens Edit layout.
- **Grid.** Set the columns (up to 24), rows (up to 12) and the size of a key (32 to
  160); the deck's real size is shown. **Place** brings it up at that size at the
  bottom right of the screen, its keys made smaller if it wouldn't fit. Drag it
  anywhere, on any screen; its handles change the size of its keys, not how many
  there are. **Place**, beside it, finishes.

**Cancel** beside the deck, or Esc, adds nothing. On GNOME it is Settings that hears Esc:
it has the keyboard as you start, so if you go to another window meanwhile, go back to it
first. **By finger, on a touchscreen**, you
can draw, move, resize, Place and Cancel there; taking a grid to another screen needs
the mouse. Decks you already have are left alone meanwhile. The deck goes into the
profile in use, on top of any it overlaps, and the editor shows it. Where the desktop
can't place one, it says "Not on this desktop".

**On GNOME, a touchscreen may need one tap.** GNOME sends a touchscreen's touches to the
screen it takes it for, which may be another, and a deck placed on the right one is then not
touched. So when a touchscreen is connected whose screen nobody has said, and you put a deck
on a screen its touches don't go to, Deckhand asks, once the deck is made, whether that
screen is a touchscreen. If it is, **Set up touch** asks for your password, shows "Tap this
screen" on it for up to 30 seconds, and has GNOME send that touchscreen's touches there from
then on. If not, **Skip**. The deck is there either way, and the button is on its row in
Settings › Decks for as long as such a touchscreen is connected; until the tap, place decks
there with the mouse. **Tapped for the wrong screen?** Decks on your other screens keep the
button: press it on the row of one on the right screen, and tap that (put a deck there first
if there is none). GNOME has one setting for each model of touchscreen, so with two alike
connected the touches of both go to the screen of the first one tapped. Deckhand doesn't ask
about a laptop's own screen or touchscreen (unless it has two), or with only one screen on.
Nothing is paired: until you tap, Deckhand can read every touchscreen, and after, only those
paired as decks. When no deck is placed on that screen any more, GNOME's setting goes back
to what it was.

**Its frame.** A deck placed on a screen is drawn in the editor as it is there, at its
own size, with the space round its keys. **Frame**, the second icon in its top bar, opens
what that looks like, for the deck, so the same on every page:

- **Name**, and **Show name**: the name in capitals in a strip above the keys, in the
  label font, with the Deckhand **Logo** beside it if you like, at the left or the
  centre. The strip makes the deck taller; the keys keep their size. Its letters are light on a
  dark background and dark on a light one, chosen for you, with a soft edge where the
  background is both. Add a virtual deck… has Show name too.
- **Border**: none, or a line, with its colour and thickness; **Corners**;
  **Padding**, the space round the keys; and **Shadow**.
- **Hide empty keys**: a key with nothing on it isn't drawn on the deck. The editor
  still shows its place, dashed.
- **Above fullscreen apps**: on unless you turn it off. On GNOME a deck is always above
  them.

What fills the frame is the page's background, as on any virtual deck. A deck narrower than
its top bar has a shorter one: no size, and icons in place of words.

**Turning one off from the deck itself.** Right-click anywhere on a deck placed on a
screen: **Turn off** appears on it for a few seconds. It is there for a deck that covers the
whole of your only screen. Such a deck is above your other windows, and, with
Above fullscreen apps on, above the taskbar's menus and a taskbar that hides itself. The
tray icon's menu has **Turn off virtual decks**, for all of them at once, for when you can
reach it. Turn on, in Settings › Decks, brings each back.

**Remove…** on a touchscreen deck takes the pairing only: its pages are kept for the
same screen set up again. On a deck placed on a screen it takes the deck **and its
pages, in every profile**, and says how many pages and keys that is; the configuration
from before is kept first, in **Settings › Backups**, and if it can't be, nothing is
removed. A key elsewhere that acted on that deck stays, and fails when it is pressed.

**Custom layouts.** **Edit layout**, in a virtual deck's top bar on a custom
page, opens it for laying out by hand. While it is open the button stays lit,
with **Discard changes** and **Done** beside it, a bar names the deck, profile
and page in place of the page tabs, only that deck is shown, and the action
library becomes **Controls**: drag a **Button** onto the panel, or click it to add one
in the middle, the size of a Medium key (about 26 mm across) on any screen. Drag a control to move it, or
one of its eight handles to resize it, or type its X, Y, width and height, in
the screen's pixels; nothing leaves the panel. Each control is a
**rectangle**, with corners from square to a full pill, **round** or a
**hexagon**, point up; round and hexagon stretch with their box, and **Lock
proportions** keeps a box's shape. Controls may overlap: the later is on top, a touch goes to the control
on top on its real shape, a control with something on top of it is marked,
and **Bring to front** and **Send to back** change the order. **Duplicate**
(Ctrl+D) adds a copy with its key, one grid step on — with several selected, a copy of each, stacked as the originals are; **Delete** names the
keys that go with it, and deletes empty controls without asking. **Grid** and
**Snap**, at the foot of the canvas, are separate switches: the grid's lines
are drawn at the pitch you choose (10 to 120 pixels, or any other), and moving
and resizing land on them; snapping catches the other controls' edges and
centres and the panel's, showing a dashed guide. Hold **Shift** while
dragging to ignore both. The arrow keys move the selection a pixel, or one
grid step with the grid on. A **marquee** dragged over empty canvas selects
every control it touches; **Ctrl-click** adds or removes one, Ctrl+A selects
all. Several selected move together and can be **aligned** (six ways, against
their own bounds), **distributed** across or down, and **matched** in width or
height to the first one selected. Every change is saved as it is made, so the
touchscreen shows the layout as it is built. **Done**, or the lit Edit layout,
leaves; so do closing the window, changing profile and a deck key that changes
page or profile.
**Discard changes** (dimmed until something has changed) says what will be
undone and asks first, then puts the layout back as it was when Edit layout was
opened, deleted controls with their keys. **Esc** clears the selection. Outside Edit layout a layout cannot
be changed, only filled with actions, icons and labels. On a custom layout a
key lands only on a control: **paste** puts the copied keys on the selected
controls, one each, and pastes nothing with none selected; a key **dragged**
from another deck goes on the control it is dropped on, and nowhere if there
is none; **Copy to page** and **Copy to device**, which copy to the same
places, are refused whenever either page is a custom layout. Every button on a
virtual deck is drawn with a thin, light outline inside its edge. A layout with
no controls is never saved, so a new Blank page left empty keeps the deck's
default grid. **Save as template**, in Edit layout's bar, keeps the layout —
each control's place, size and shape, nothing it shows — under a name; a name
already in use offers to replace that template, and Discard changes does not
undo it. Templates are offered in New page on every touchscreen, newest first,
and are renamed or deleted from there (… beside each); a page made from one is
not linked to it. A template saved on a screen of another size keeps its own
size, shown scaled to fit and centred, as Edit layout's "Made for" chip says.
Templates are kept in `config.json` (`templates`), so a backup and an export
carry them. A virtual deck's top bar shows the
grid's columns and rows on a grid page, and the screen's resolution on a custom
one.

**Sliders and dials.** Controls also has a **Slider**, added at about 14 × 60
mm (its long side never more than three-quarters of the panel's shorter side),
and a **Dial**, about 25 mm across. Both are rectangles — a dial draws its
round art inside its box — with no shape to choose, only their **Corners**.
A slider is **vertical** (lowest
at the bottom) or **horizontal** (lowest at the left) — turning it turns its
box — and its touch is **Drag only**, the default, where a tap changes nothing
and the level moves by how far your finger moves, or **Jump to touch**, where
the level goes to your finger at once and then follows it. A dial turns with
your finger round its centre, following its angle, not its distance; a tap
changes nothing. Both are set in Edit layout, and a template keeps them. They
take only an action that sets a level: **Volume** — Default output or Default
input (whichever it is) or any output or input — **Brightness** — this deck or
any connected deck, from 5 to 100, as a Brightness key's — and Discord's **User
volume**, 0–200 %. With one selected, the library dims
every other action, and dragging one over it says **Needs an action with a
value** and drops nothing; a slider's key moves onto another slider or dial,
and never onto a button, nor a button's onto them. The level shown is the
real one, kept up to date by the same events as the keys: a volume changed in
the desktop's own volume control moves the slider too, and nothing is polled.
Each is built from **layers** — a slider from a background, a track, a fill
and a thumb; a dial from a background, a base, a knob and a level ring — with
a chip for each on the Icon tab: every one Deckhand's own art until an image
is chosen, except the fill and the level ring, which Deckhand always draws, in
a colour of your choosing, with a soft glow. Which layer goes where, how each
is sized, and what makes good art for it: [Sliders and dials: their
layers](#sliders-and-dials-their-layers). Both can have a label, under the
track or the dial, and a background colour, none unless set. **Clear slider** (or dial) empties it. While your
finger is on one, its thumb or knob is drawn brighter, unless Touch feedback
is off. A lock, a page change or any other way off the page ends a drag with
the value where it is. **A page's background.** The picture icon in a virtual deck's top bar, on any
page, opens the background of the page it shows, named in the panel: a
**colour** (a swatch or its hex); a **texture** or an **image** over it, one
or the other, so choosing either clears the other; and one **opacity** for the
whole background, colour and picture together, from 100% down to fully clear.
A texture is a small image repeated over the whole page at the screen's own
pixels, so it looks the same on a small deck and a large one: **Carbon fibre**,
**Brushed aluminium** or **Brushed dark**, or one of your own, added with **+**
and from then on offered on every page of every virtual deck. Yours stays where
it is on your disk, as an icon does; if the file goes away, the page shows its colour.
**Remove…** takes it off the list, and pages that have it go back to their
colour; when other pages do, it first says how many. An image is chosen from the same
browser as icons and shown as
**Fill** (covering the screen, cropped), **Fit** (all of it, the colour
around it) or **Tile** (repeated, on this page alone). Either is a PNG, JPEG,
WebP, GIF or SVG of at most 10 MB and 4096 px
on its longer side; one that isn't is dimmed in the browser with the reason.
Below 100% opacity, whatever is on that screen
behind the deck shows through. On a deck that fills a touchscreen it can't be
touched: a touch there does nothing. The buttons never fade, and the background never shows through one.
The background covers the whole screen, also when a layout is shown scaled on
a screen of another size. A new page starts black; Change layout… keeps a
page's background. Brightness and Sleep all decks dim the background with
everything else, so a sleeping see-through deck is black, not clear. The
editor draws it behind the keys, with a checker where the real screen would
show through, and in Edit layout behind the controls, where its icon is
dimmed. Esc, or a click outside it, closes the panel. **What see-through costs** is the desktop's,
not Deckhand's: at rest it costs nothing (measured on KDE Plasma with a GPU,
KWin's CPU the same at 50% as opaque, 16.3% and 16.2% of a core on a busy
desktop). Whatever moves behind the panel is redrawn by the desktop: there, a
video playing behind it cost KWin about 6–8% of a core whether the deck was
see-through or opaque (22.6% and 24.2%). A desktop that draws without a GPU is
different — there see-through made a video behind it about ten times dearer
for the compositor than an opaque deck — so on such a machine, keep
see-through backgrounds to screens where nothing moves behind the deck.
Deckhand's own share is the same either way.
**Tap again** pairs the
screen with its touchscreen again, on the screen the deck is shown on now,
and keeps everything else: needed when a touchscreen without a serial number
moves to another USB port, and after importing a configuration made on
another computer, where the deck says it **needs pairing with its
touchscreen on this computer**. **Remove** stops using the screen
as a deck and takes away its touchscreen's access (your password again), and
keeps its layouts, which come back if you set the same screen up again.
**Tap again** asks for the password too. While the session is locked, or another user's is active, touches
do nothing; `deckhand status` says why under the deck (`touch: …`). Nor do they
while the deck's own screen is off, blanked by the desktop or turned off in its
display settings: a touch there is nothing until it lifts, and doesn't wake the
screen; `status` still says `ready`, and the log says once that touches are being
ignored. A touch just after the screen comes back, before the monitor shows its
picture (some take several seconds), presses the key under it. So can one on a monitor turned off by its own
button, which the computer may still count as on. NVIDIA's driver tells the kernel its screens are
off from 580.82 (535.274 and 570.190 in those two series); before that, a touch on a
dark one presses its key.

**Profiles** switch every deck at once. A deck the active profile has no
layout for keeps showing what it was showing, so a small deck can hold a
permanent row of profile keys while a big one changes. Show such a deck in
the editor while that profile is selected and it gets a blank page there,
ready to fill; choosing a deck never changes the profile. Switch with a key on a
deck, in the editor, or from a script: `deckhand profile <name>`.

**Icons** are image files wherever you keep them (PNG, JPEG, WebP, GIF, SVG).
Nothing is copied or imported: the config holds the path, and editing the
file updates the key. A key with an action and no icon draws that action's
built-in icon. An icon file must be a regular file, a PNG, JPEG, WebP, GIF or
SVG of at most 10 MB and 4096 px on its longer side, and nothing in
`~/.local/state/deckhand/` is ever read as one — that is where the OBS
password and the Twitch link are kept, so they can't reach an export. An icon
outside those limits is dimmed in the editor's icon picker with the reason and
can't be chosen; one already in the config is drawn as the "missing" icon, on
the deck and in the editor's grid, and the editor's Icon tab and the log say
why.

**Icon scale.** Every key, on every deck, has its own scale in the Icon tab,
from 20 to 200% in steps of 5. At 100% the whole image fits inside the key,
centred — a square image on a wide button is as tall as the button, with
space either side; above 100% it zooms in and is cut to the key's shape;
below, it shrinks. The scale is relative to the key, never to the image. A
green mark on the slider shows where the whole image becomes visible: 100 on
a square key, lower on a round or hexagonal control, which can cut the
corners of an image that fits its box. A built-in icon follows **Settings ›
General › Icon size** until its key's slider is moved; **Clear icon** returns
it to following.

**Appearance** (Settings › General): **Icon size**, the size of built-in
icons on every key that doesn't set its own; **Touch feedback**, on unless
turned off, draws a touched button on a virtual deck pressed — a lighter face
at 95% of its size, inside its own shape — until the finger lifts (Stream
Decks are never affected); **Label font**, one font for every label on every
deck, from the fonts installed on the machine, each listed in its own face —
a font that is no longer installed keeps its name there, says "Not installed.
Using the default." and labels use the default until it is back; and **Key
colour**, the default colour of every button on every deck. A key's own
colour is the Key tab's **Background**: Default (following Key colour), a
swatch, or a colour typed as hex. Every button has a solid colour, with its
icon drawn on top.

**Your configuration** is `~/.config/deckhand/config.json`. The editor writes
it, and it is plain JSON you can edit by hand ([Configuration](#configuration)).
Save it and the decks update, with no restart. A file that doesn't validate is
refused, and the decks keep the last good one. **Keep it a real file, not a
symbolic link** (into a dotfiles repository, say): the daemon doesn't see
changes made through a link, and the editor won't open one. Every accepted change keeps the
one it replaced in `~/.local/state/deckhand/backups/` — the newest 20, at most
one every five minutes. The editor's **Settings › Backups** exports the whole
configuration, icons included, and imports it on another machine. Every
layout comes across; a virtual deck's pairing with its touchscreen belongs to
the computer it was made on, so there the deck shows, says it needs pairing on
this computer, and **Tap again** in Settings › Decks pairs it. What GNOME was told of a
touchscreen isn't in the export either: **Set up touch** is offered there if it is needed.

**Replacing a deck.** Layouts are keyed by the deck's serial number, so a new
deck — even the same model — starts blank, and the old deck's layouts stay in
the config, out of sight. To move them to the new deck: quit the editor from
its tray menu, find the new serial with `deckhand decks`, and in
`~/.config/deckhand/config.json` replace the old serial with the new one
everywhere it appears (under `decks` and in each profile's `layouts`). Save;
the deck picks it up at once.

## Sliders and dials: their layers

A slider or dial on a virtual deck is a stack of layers, drawn from the back
to the front. Each is picked on the Icon tab's chip of the same name, from the
same browser as icons — a PNG, JPEG, WebP, GIF or SVG of at most 10 MB and
4096 px on its longer side — or left as Deckhand's own art, drawn in the
action's colour. **Use built-in** goes back to that art.

| Slider, back to front | Dial, back to front | What it is | How it is sized |
| --- | --- | --- | --- |
| Background colour | Background colour | The Key tab's **Background**: a colour, or **None** (the default), where the page shows through | The whole control |
| Background | Background | An image behind everything: a scale, a panel texture. None until one is chosen | **Stretched** to the whole control, the label's band included |
| Track | Base | What stays still: the slot the thumb runs in; the dial's face or scale. A dial's Base can be **None** | Track: **stretched** to the control above the label. Base: **keeps its proportions**, fitted in the square of the dial's shorter side, centred |
| Fill | — | **Drawn by Deckhand, never an image**: a bar along the middle of the slider, shown from the lowest end up to the level, with a soft glow | The slider's length; its width is the built-in track's |
| Thumb | Knob | What moves: the thumb slides along the slider; the knob turns about the dial's centre | Thumb: **keeps its proportions**, fitted in an area as wide as the slider and as long as it is wide (never more than a third of its length). Knob: **keeps its proportions**, fitted in the square inside the level ring (about four-fifths of the dial's shorter side), centred |
| — | Level ring | **Drawn by Deckhand, never an image**: an arc from the knob's start angle round to the level, with a soft glow, drawn over the knob so no knob can hide it | Just inside the dial's square |
| Label | Label | The key's label, in its own band at the foot of the control | As many lines as it has |

The fill's and the ring's chip has **Show** and a colour: the action's own
unless one is chosen, from a set of bright colours made to stand out, or typed
as hex. The control's **Corners** (Edit layout) round every layer alike. While a
finger is on it, the thumb or knob is drawn brighter, unless Touch feedback is
off.

**How the level lines up.** The thumb's centre is the level. It runs from half
the thumb's length above the track's lowest end to half its length below its
highest end: with Deckhand's track a few pixels in from each end of the
control, with an image as the track the whole length. A scale on a background
image lines up with the levels if its marks span that same distance.

**What makes good art:**

- **A transparent background on every layer but the Background.** Each layer is
  drawn over the ones behind it; anything opaque around a thumb or knob covers
  the track or base. A PNG with transparency, or an SVG, works best; an SVG
  stays sharp at any size.
- **Knobs drawn straight on, from directly above, with the pointer straight
  up.** The knob turns about the centre of its image, and Deckhand points it at
  the level by turning it from straight up. Keep everything inside a circle
  centred in the image: corners sweep outside it as it turns. A pointer drawn
  elsewhere can be lined up with **Start** and **End** (Icon tab, Knob), the
  angles it turns between, degrees from straight up, clockwise — −135° and
  135° unless set.
- **A base the same shape as the knob's world**: square, centred, its scale
  marks between the same start and end angles as the knob. It is not
  stretched, so a round base stays round.
- **Tracks that stretch well.** A track is stretched to the slider in both
  directions, so draw it for the slider's own proportions, or keep it simple —
  a plain or rounded bar, a gradient along its length — so stretching does not
  show. Keep detail away from its ends, which stretch the most visibly on a
  long slider. The fill is drawn along the middle, so a slot down the centre
  suits it.
- **A thumb drawn the way it lies**: wider than tall on a vertical slider,
  taller than wide on a horizontal one — an image is never turned, so a
  horizontal slider wants its own thumb. Its middle is where the level reads.
- **A background drawn at the control's proportions**, since it is stretched:
  for a scale, mark it over the thumb's run (above), and leave the middle clear
  if the fill should stand out.
- **An SVG track or background is stretched like any other image**, whatever
  its own `preserveAspectRatio` says, in the editor as on the deck.

## The deckhand command

`deckhand` talks to the running daemon over its control socket. It never
touches the decks or the config file itself.

```bash
deckhand status                     # active profile, decks, whether the last config reload was accepted, where backups are
deckhand decks                      # connected decks: serial, model, keys
deckhand profile Gaming             # switch every deck to a profile, by ID or name
deckhand repaint                    # repaint all decks (or: deckhand repaint <serial>)
deckhand virtual off <screen key>   # turn a virtual deck off, giving its screen and touchscreen to the desktop (on, toggle)
deckhand virtual off                # turn every virtual deck off
deckhand run --deck <serial> '{"type":"hotkey","keys":"ctrl+1"}'   # run an action without saving it
deckhand sinks                      # audio outputs you can pick (* = current default)
deckhand sources                    # audio inputs you can pick
deckhand apps                       # installed applications an app key can open, with their IDs
deckhand obs                        # OBS: connected or not, streaming, recording, which settings are saved
deckhand obs password               # set OBS's WebSocket password, typed or piped in, never an argument
deckhand obs port 4456              # set OBS's WebSocket port, if it isn't 4455
deckhand vts                        # VTube Studio: connected or not, set up or not, the model loaded
deckhand vts connect                # ask VTube Studio for access, and wait for the answer in its window (a port after it, if not 8001)
deckhand vts hotkeys                # every model's hotkeys, each as a vts.hotkey action to paste into the config
deckhand vts remove                 # forget VTube Studio's access
deckhand twitch                     # Twitch: linked or not, as whom, what the link allows
deckhand twitch link                # link a Twitch account: prints a code to approve at twitch.tv/activate, and waits (Ctrl+C cancels)
deckhand twitch remove              # forget the Twitch link, and end it at Twitch
deckhand discord                    # Discord: set up or not, connected or not, as whom
deckhand discord remove             # forget Discord's authorization, and revoke it at Discord
deckhand watch                      # print changes as they happen, until Ctrl+C
deckhand raw '<request>'            # send one request as JSON and print the reply
```

Add `--json` to any of them for the daemon's raw reply. `deckhand profile …`
is what a game's launch script or a desktop keyboard shortcut should call.
Exit codes: 0 success, 1 the daemon refused the request, 2 wrong usage, 3 the
daemon isn't running or didn't answer.

`deckhand run` sends real keystrokes to whatever window has focus. Anything it
holds down is released when the action finishes, and only one such action runs
at a time, so a script flooding it can't hold up a key press on a deck. It is no key
press on a deck, so it runs while the session is locked too, keystrokes and all.

## Configuration

The editor covers all of this; the format is here for hand-editing and
scripts. `config.example.json` shows a small complete file for Stream Decks — its
serials and audio `node` names are placeholders; a virtual deck's pages,
backgrounds and sliders are described below.

```jsonc
{
  "version": 2,                                // the format: see "Icon scale" below
  "defaults": { /* background, labelColor, labelSize, labelPosition, labelFont,
                   builtinIconSize, touchFeedback, brightness, refreshMs, sleep */ },

  "decks": {                                   // per deck, optional for a Stream Deck
    "<serial>": { "name": "XL", "brightness": 70 },
    "<screen key>": {                          // a virtual deck: what makes that screen one
      "name": "Side panel",
      "virtual": {
        "output": "DP-4",                      // the connector it was set up on
        "touch": { "vendor": "222a", "product": "0001", "path": "pci-0000:00:14.0-usb-0:2.3:1.0" }
      }
    }
  },

  "profiles": {
    "<profile ID>": {
      "name": "Gaming",                        // optional
      "layouts": {                             // what each deck shows in this profile
        "<serial or screen key>": {
          "startPage": "Combat",               // page ID or name, optional
          "pages": {
            "<page ID>": {
              "name": "Combat",                // optional
              "panel": { /* a virtual deck only: this page's keys, below */ },
              "buttons": { "0": { /* button */ } }
            }
          }
        }
      }
    }
  },

  "startProfile": "Gaming",                    // profile ID or name, optional
  "notifications": false,                      // desktop notifications for failed keys; on unless false
  "twitch": { "clientId": "<client ID>" }      // optional: link Twitch with your own app (see Twitch)
}
```

**IDs and names.** Profiles and pages are keyed by ID. Anything that points at
one — `startProfile`, `startPage`, and the `profile` and `page` actions —
matches the ID first, then the `name`. Two pages in one layout, or two
profiles, can't share a name, and a name can't be another entry's ID. A deck
with no layout in any profile is not used. The daemon always starts on
`startProfile` (or the first profile), and a profile switch sends each deck to
its layout's start page.

**Buttons** are keyed by control ID. On a Stream Deck that is the key's
index as a string: 0 is top-left, counting across rows. On a virtual deck it
is the ID of one of its panel's controls (below). A button takes `icon`, `iconScale` (20–200), `label`,
`labelColor`, `labelSize`, `labelPosition`, `background`, `action`,
`onRelease` and `refreshMs`. `\n` in a label starts a new line (Enter, in
the editor's label field); blank lines are dropped. A line
too wide for the key is cut and ends in `…`, each line on its own, so a
short second line stays whole under a long first one. A button
index past the deck's last key is accepted and never shown; the editor never
writes one.

**A virtual deck** is keyed by its screen: `<maker>-<product>` from the
screen's EDID, plus its text serial number when it has one (`GRA-6e4e`,
`HPN-3469-CNK8231CGN`), or `output-<connector>` for a screen with no EDID.
`virtual.output` is the connector it was set up on, which tells identical
screens apart; `virtual.touch` is its touchscreen, by USB vendor and product
and either its USB `serial` or, without one, its port (`path`, udev's
`ID_PATH`). The editor writes both when you tap the screen. Each page of a
virtual deck has a `panel`: its keys. `virtual.panel` is the deck's default
panel, the size chosen when it was added, given to every page made for it
without a choice. A panel:

```jsonc
"panel": {
  "size": { "width": 1920, "height": 720 },  // the canvas, in the screen's pixels
  "preset": "medium",                        // small, medium, large, custom (Grid Size), or free (a custom layout)
  "controls": [                              // each key, in pixels of the canvas; the later is on top
    { "id": "k1", "x": 42, "y": 42, "w": 211, "h": 211 },
    { "id": "c1", "x": 300, "y": 42, "w": 300, "h": 120, "shape": "rectangle", "radius": 60 },
    { "id": "c2", "x": 700, "y": 42, "w": 211, "h": 211, "shape": "round", "keepRatio": true }
  ]
}
```

A control's `id` is up to 32 letters, digits, `-` and `_`, unique in the
panel and never derived from its position, so moving a key keeps its
button. Every control must lie on the canvas. `shape` is `rectangle` (the
default; `square`, which older configs carry, is the same), `round` or
`hexagon`; `radius` rounds a rectangle's corners, up to half its shorter side;
`keepRatio` is Edit layout's Lock proportions. `kind` is `slider` or `dial`
(absent: a button); a slider's `direction` is `vertical` (the default) or
`horizontal`, and its `touch` `drag` (the default) or `jump`. A slider's or
dial's key may carry `layers` — `background`, `track` and `thumb`, or
`background`, `base` and `knob`, each an image path or `builtin:<name>`,
absent for Deckhand's own art (a background: none), and `null` for none (`base`
only) — its `level`, `{ "show": false }` to switch the fill or ring off and
`"color": "#rrggbb"` for its colour, and a dial's `angles`,
`{ "start": -135, "end": 135 }`, degrees from straight up. Its `step`, a whole
number from 1 to 50 (5 unless set; **Step** in the Key tab), is how far one
notch of the mouse wheel moves it, in its action's own points — the wheel's
alone: a drag goes wherever the finger or the mouse does. A slider or dial is
always a rectangle: an older config's round one is drawn as one, and its
`fill` or `ring` image as the drawn level. A key's background fills its
whole shape and its icon is the square at the shorter side, centred; its label
and failed mark sit in the largest rectangle inside the shape; nothing is drawn
outside it. Where controls overlap, the later in `controls` is on top, on the
screen and for touch. **Only a page whose `preset` is `free` is edited in Edit
layout**; a page's `preset` never changes between a grid and `free`.
**A grid's keys have rounded corners**, two ninths of a key's side: a key of
a page whose `preset` is anything but `free`, with no `shape` or `radius` of its
own. A touch on the very corner is not the key's.
A virtual deck's page can have a `background`:

```jsonc
"background": {
  "color": "#102030",           // black unless set
  "texture": "builtin:carbon-fibre", // optional: repeated over the page; or a path as an icon's, never copied
  "image": "~/Pictures/dusk.png", // instead of a texture, never with one; a path as an icon's
  "fit": "fill",                // the image: fill (the default: covers the screen, cropped), fit or tile
  "opacity": 60                 // 0–100, of the whole background; 100 unless set
}
```

The built-in textures are `builtin:carbon-fibre`, `builtin:brushed-aluminium`
and `builtin:brushed-dark`. Your own, offered on every page, are the top-level
`"textures"`, a list of paths; a page may name one that isn't on it. A texture,
and an image as `tile`, starts at the deck's top left corner and is drawn pixel
for pixel — except on a deck that fills a touchscreen whose scaling isn't a whole
number (125%, say), where the desktop resizes the whole deck (on GNOME not at 125% or 150%).

With none — black, opaque — the screen is drawn as it always was. A texture or an image
beyond the limits (PNG, JPEG, WebP, GIF or SVG, 10 MB, 4096 px on its longer
side), or not there, is left out, the colour shown alone, and the log says why. An export
carries background images and textures, the list's too, as it carries icons. On a screen of another size the canvas
is scaled to fit, centred. A page with no `panel`, or a `panel` with no
controls, uses the deck's default; with none at all, a Medium grid for the
screen, so a virtual deck never shows no keys. **Configs from
before every page had its own** — a `panel` on a profile's layout, shared by
its pages — are read as they were: each page shows the layout's panel, else
the deck's default (else, before `v0.8.1`'s defaults, the first profile's).
The daemon reads them that way without writing anything; the editor moves
each panel onto its pages, and saves, when it opens the file.

**A virtual deck can be placed on any screen**, as a panel with a frame of its own, pressed
with the mouse, or with a finger on a touchscreen. **Reposition…** in **Settings › Decks**,
beside Add a virtual deck…, moves and resizes them by hand, every one that is turned on at
once: every screen dims, and each deck can be dragged to any place on any of them and
resized by its handles. A deck's edges go to the screen's and the taskbar's when they come
near (on GNOME, the top bar's and the dock's), and never past them. A page that is a fixed
grid keeps its rows and columns, and its keys grow or shrink, from 32 to 160; with a custom
page showing it takes any size, and its controls are scaled to fit. **Done** keeps them all,
**Esc** puts them all back (on GNOME, while Settings has the keyboard, as it has when you
start). A deck whose screen is not connected comes up on a laptop's own screen, or else the
one the pointer is on: moved, it stays where you put it; left alone, it is still its own
screen's. **A finger works too**, on the touchscreen it is on: it moves and resizes a deck
there, and Done is at the top of any screen you touch. Taking a deck to another screen needs
the mouse, and cancelling needs the Esc key. **If `config.json` can't be saved**, Reposition…
and Add a virtual deck… say why instead of starting: it isn't in the editor's format (allow
reformatting in the editor's main window), its folder can't be written to, its disk is full or
read-only, or it was changed or broken outside the editor.

**A touchscreen is a screen like any other for these decks.** You tap one through the
desktop, as you tap any program: Deckhand neither pairs nor takes over that touchscreen, and
a touch anywhere else on it goes to whatever is there. **Your desktop has to know which
screen the touchscreen belongs to**, or the touches land on another one, whatever the
program: on KDE Plasma, **System Settings › Touchscreen › Target display**. GNOME has no
such page. It takes a touchscreen to be the screen its name or its size fits, and can be
wrong; Deckhand sets it right, with **Set up touch** (above) for the decks placed on it, and
by itself for a touchscreen you pair (below). A touchscreen you added as a deck of its own
(Add a virtual deck…) is another thing: that deck fills the screen and takes every touch on
it. While it is on, the screen is **in use**: decks placed there are not shown, and none can
be put there. Turn it off and they are back.

In `config.json`, a placed deck's key under `decks` is one of its own,
never a screen's, so a screen can hold several, and it has no touchscreen:

```jsonc
"deck-7f3a9c": {
  "name": "Media bar",
  "virtual": {
    "output": "DP-11",                         // tells identical screens apart
    "place": {
      "screen": "HPN-3469-CNK8231CGN",         // the screen's key, as for a virtual deck that fills it
      "screenName": "HP E243",                 // optional: to name it by while it is not connected
      "corner": "bottom-right",                // top-left, top-right, bottom-left or bottom-right
      "offset": { "x": 24, "y": 24 },          // in from that corner's two edges; a taskbar moves them in
      "size": { "width": 482, "height": 154 }, // the page's area: the frame's padding, and its name's strip, are added to it
      "aboveFullscreen": true                  // on unless false; best effort, and always on GNOME
    },
    "frame": {                                 // each optional; these are what you get without it
      "border": { "width": 1, "color": "#3a4066" }, // 1 to 8, inside the padding; null for none
      "radius": 16,                            // 0 to 48
      "padding": 12,                           // 0 to 48
      "shadow": true,
      "hideEmpty": false,                      // true: a key with nothing on it is not drawn
      "name": { "logo": true, "align": "left" } // the deck's name above its page; "left" or "center". Left out: not shown
    },
    "panel": { /* the deck's default panel, its size the place's */ }
  }
}
```

Everything is in the screen's own units, whatever its scaling, and is drawn at
the screen's real pixels, so it is as sharp at 125% as at 100% (on GNOME nearly:
below). A page whose
`panel` has another size is scaled to fit the deck's area, centred. A left click
is a touch, and so is each finger; a right click shows **Turn off** on the deck for a few
seconds, and does nothing else; a click never takes the keyboard from the window you are in. A click between the keys does nothing and
goes no further, **except where the page's background is at `"opacity": 0`**:
there, and on the clear corners and the shadow, it reaches what is behind.
Brightness dims the deck and nothing around it. Asleep, it stays as a dark
shape, and any click on it wakes it without pressing a key, unless its monitor is off. **The wheel** over a
slider or dial moves it by its step, up for more; over a key it does nothing. Where
decks overlap, the one shown last is on top: they are shown in the order of
`decks` when Deckhand starts, and one turned back on, or whose screen comes
back, comes up on top. A deck whose screen is
not connected is not shown, and comes back with it. It needs a desktop with
the layer-shell protocol (KDE Plasma and most others on Wayland), or GNOME;
elsewhere it is not shown, and the log says so once. Adding one in the editor
writes all of this for you.

**On GNOME** virtual decks, these and the ones that fill a touchscreen, are shown
through Xwayland, which GNOME starts by itself, and so are the dimmed screens they are
placed on. What is different there:

- **Sharpness at a fractional scaling.** GNOME makes such a window smaller to fit the
  screen's scaling. Deckhand allows for that, so at 100% and 200% every pixel is
  exact, and at 125% and 150% nearly, as at 100% beside a screen above 200%: the edge
  of a very light letter on a very dark key is a little softer than on KDE Plasma. At
  any other scaling (133%, 167%) a deck is as sharp as other programs shown this way.
- **Fingers.** Several at once work on a deck, but not on two decks placed on a screen
  at the same time: the second hears nothing until every finger is off the first. A
  touchscreen deck reads its own touchscreen and has no such limit. More than one
  finger on a placed deck needs `libXi` (`libxi6` on Ubuntu), which every GNOME
  desktop has; without it one works.
- **A game that holds the mouse.** Many games there run through X11. While one holds the
  mouse, as for looking around, it is given the finger on a placed deck too: the finger
  clicks in the game, and the deck does nothing. Nor can a deck be placed then. A
  touchscreen paired as a deck of its own works all the same, and so does a Stream Deck.
- **GNOME's own screens.** A deck is not shown in the Activities overview or on the lock
  screen, and is back after. It is on every workspace. Opening the overview while you place
  decks hides the dimmed screens in the same way, and you go on after it; locking the
  screen puts every deck back, as on any desktop.
- **The top bar and the dock stay in sight while you place a deck**, dimmed like the rest,
  since they are what its edges go to.

**`icon`** is left out for the action's built-in icon (a key with no action
stays blank), `null` for no icon, a path to an image file, or
`"builtin:<name>"` for one of the icons in `assets/icons/`. An icon that
can't be drawn shows a dashed "missing" icon.

**`iconScale`** is the key's icon scale in percent, 20–200 (Icon scale,
above): at 100 the whole image fits the key's box, centred. Without one, an
image file is drawn at 100 and a built-in at `defaults.builtinIconSize`.

**Built-in icons are drawn smaller than the key**, centred, at
`defaults.builtinIconSize` percent of it, on the same rule: 45.5 unless set,
from 25 to 100 — what **Settings › General › Icon size** sets, showing the
same figure (45.5 as 46%); at 100 a built-in fills the key, and a label
over it stays as readable as over a smaller one, drawn over the icon with its
dark outline. It applies to every built-in — an action's own,
one chosen by name, the "missing" icon — on a key without an `iconScale` of
its own, and never to an image file. The decks and the editor redraw when the
slider is let go, or when `config.json` is saved.

**`defaults.labelFont`** names an installed font family for every label
(Deckhand's own, `sans-serif`, unless set); a family that isn't installed
falls back to it. **`defaults.touchFeedback: false`** turns Touch feedback
off. **`defaults.background`** is Key colour, every button's colour unless it
sets its own `background` (`#101014` unless set). A font or colour change
redraws each key once.

**`"version": 2`** marks a config written since icons had a scale. A config
without it is from before, when an image file was cropped to fill the key
(`iconFit: "cover"`, the default) or fitted whole (`"contain"`). The daemon
draws such a config as it was, without writing anything; the editor converts
it when it opens the file, and saves: where the crop applied to an image that
isn't square, the key gets the `iconScale` that keeps its look (up to 200),
`contain` becomes 100 — written as nothing — and `iconFit` is dropped.
Now playing's album art is always drawn as the crop was.

## Actions

| type | what it does |
| --- | --- |
| `hotkey` | `keys: "ctrl+alt+3"`, or an array for a sequence. Also `holdMs`, `repeat`, `gapMs` |
| `toggle` | `keys` — latches: one press holds the keys down, the next releases them. `iconActive` (held down) |
| `keyHold` | `keys`, `state: "down"` / `"up"` — pair with `onRelease` for push-to-talk |
| `text` | Types a literal string (US layout) |
| `command` | `command: "sh string"` or `exec: ["bin", "arg"]`. Started in its own systemd scope, so it outlives the daemon; with `wait: true` it runs as the daemon's child for up to 15 s, and a failure marks the key |
| `app` | `app: "<desktop file ID>"` (from `deckhand apps`, e.g. `org.gimp.GIMP.desktop`) — opens an installed application through its desktop entry, with `gio launch`, in its own systemd scope. With no icon of its own, the key shows the app's icon from your icon theme; a dimmed grid means no app is chosen yet |
| `editor` | Opens Deckhand's editor, or brings it to the front if it is already open. Its default icon is the Deckhand logo; every deck starts with one on its first key |
| `multi` | `steps: [...]`, each optionally with `delayMs` — a pause after that step |
| `page` | `to: "<page ID or name>"` or `back: true`. Pages on the same deck and profile |
| `profile` | `to: "<profile ID or name>"` — switches every deck |
| `brightness` | `value` or `delta`; `deck`: a deck's key under `decks`, this deck if left out; `showLevel: true` shows the level, at the top of the key. A Stream Deck's backlight, or a virtual deck's keys drawn darker, 5–100. On a slider or dial, `deck` alone: 5–100 |
| `sleep.all` | `mode`: `dim` (`level`, 1–100, 20 unless set) or `off` — every deck, virtual ones too, until a press on any deck brings them all back. Dimmed, that press also runs its key; off, it only wakes them. Draws `decks-sleep`, and `decks-asleep` while they are |
| `clock` | Shows the time |
| `noop` | Deliberately blank |
| `virtual.power` | `deck`: a virtual deck's screen key — turns it off (its panel hidden, its screen and touchscreen the desktop's) and on again, each press the other way. Shows which. Off lasts until it is turned on, across restarts: kept in the state directory's `virtual-off.json`, not the config. `iconActive` (off) |
| `audio.sink` | `node` (from `deckhand sinks`), `label` — sets the default output and moves playing streams to it. Highlights when active |
| `audio.cycle` | `devices: [{ node, label }, …]` — steps through outputs from one key |
| `audio.source` | `node` (from `deckhand sources`), `label` — sets the default input and moves recording streams to it. Highlights when active |
| `audio.cycleSource` | `devices: [{ node, label }, …]` — steps through inputs from one key |
| `audio.micMute` | Toggles the default input's mute; `iconActive` (muted) |
| `audio.volume` | `delta: 5` (or `-5`); `showLevel: true` shows the level, at the top of the key. On a slider or dial: `node` and `label` (from `deckhand sinks` or `deckhand sources`), with `input: true` for an input — the device's volume, 0–100 %; no `node`, the default output, or with `input: true` the default input |
| `audio.mute` | Toggles output mute; `iconActive` (muted) |
| `sound.play` | `file` (WAV, MP3, Ogg or FLAC; `~/` allowed); optional `node` (from `deckhand sinks`) and `label` — none plays on the default output; `volume` 0–100 (default 100); `mode`: `playStop` (default), `playRestart`, `playOverlap`, `loopStop`, `hold`. Shows when it is playing or looping. `iconActive` (playing) |
| `sound.stopAll` | Stops every sound Deckhand is playing |
| `media.control` | `method: playpause \| next \| previous \| stop \| play \| pause`; `iconActive` (playing; play/pause only) |
| `media.info` | Live now-playing key, with album art via `showArt`. `maxChars` cuts the title and artist at a number of characters instead of at the key's width |
| `obs.stream` | Goes live in OBS on a press; stops only when held for a second. Red while live, amber with broken arcs while OBS reconnects. `iconActive` (live) |
| `obs.record` | Starts and stops recording in OBS. Red while recording, amber while paused. `iconActive` (recording) |
| `obs.recordPause` | Pauses and resumes OBS's recording. `iconActive` (paused) |
| `obs.scene` | `scene: "<name>"` — switches OBS's program scene. Lit while that scene is on air. `iconActive` (on air) |
| `obs.mute` | `input: "<name>"` — mutes and unmutes one of OBS's audio inputs: OBS's own mute, not the system's (that is `audio.micMute`). `iconActive` (muted) |
| `obs.source` | `scene`, `source` — shows and hides a source in one scene. A source in the scene twice: the first. `iconActive` (hidden) |
| `vts.hotkey` | `model`, `hotkey` (IDs) — runs one of a model's hotkeys in VTube Studio, as set up there. Dashed while another model is loaded |
| `vts.expression` | `model` (ID), `expression` (its file, e.g. `EyesLove.exp3.json`) — turns an expression on and off. Lit while it is on. `iconActive` (on) |
| `vts.model` | `model` (ID) — loads a model in VTube Studio. Lit while it is loaded. `iconActive` (loaded) |
| `twitch.marker` | optional `description` (up to 140 characters) — adds a stream marker to your live stream |
| `twitch.clip` | optional `title`, `duration` (5–60 seconds; Twitch's default is 30) — clips your live stream |
| `twitch.chat` | `message` (up to 500 characters) — sends it to your own channel's chat, as you |
| `twitch.streamInfo` | `title` (up to 140 characters) and/or `category` (Twitch's ID, with `categoryName` to show) — sets your channel's title and category; one left out stays as it is |
| `discord.mute` | Mutes and unmutes your microphone in Discord. Red while muted. `iconActive` (muted) |
| `discord.deafen` | Deafens and undeafens you in Discord. Red while deafened. `iconActive` (deafened) |
| `discord.inputMode` | Switches Discord between push-to-talk and voice activity. Solid on voice activity. `iconActive` (push-to-talk) |
| `discord.join` | `guild`, `channel` (Discord's IDs, with `guildName` and `channelName` to show) — joins that voice channel |
| `discord.leave` | Leaves the voice channel you are in |
| `discord.userVolume` | `user` (Discord's ID, with `userName` to show), `delta: 5` (or `-5`); `showLevel: true` shows the level, at the top of the key — the volume you hear one person at, 0–200 %. On a slider or dial, `user` alone: the level outright |

**Sleep.** Dimming after idle is off until you set it: **Settings › General ›
Sleep** has **Dim after**, **Dim to** and **Sleep after**, global, for Stream Decks
(`"defaults": { "sleep": { "dimAfter": 300, "dimTo": 20, "sleepAfter": 900 } }`, the
times in seconds). The desktop does the counting, through the Wayland protocol
`ext-idle-notify-v1`, and on KDE Deckhand also follows what Plasma's power management
is holding, so whatever keeps KDE's screens on, such as a video in a browser, keeps
the decks lit too, and the count starts again when it ends. A press on a dimmed deck runs its key as it wakes that deck; a press on
a sleeping deck only wakes it. From a deck such as the Original V2 the desktop may
see the press too, as a key that types nothing, and count it as activity, which ends
its idle and wakes every Stream Deck; if the desktop stays idle, the deck goes back
after the shorter of those two times. KDE
Plasma offers the protocol; where a desktop doesn't, those controls are greyed out,
and decks still go dark when the screen locks. A virtual deck is left out, since its
monitor has its own power saving.

**A locked session locks the decks.** While the session is locked or not the active
one, as logind says, every Stream Deck is dark (brightness 0) and its keys do
nothing: a press runs nothing and wakes nothing, however often, until the session is
unlocked. Then each deck is as it was, and the first press works. What was held as the
lock came is let go: a held key's **On release** runs then, once, and a combo a Toggle
key holds down is released. From a deck such as the Original V2 the desktop sees a press
too, so at GNOME's lock screen it brings up the password prompt, with nothing typed,
while the deck stays dark.

**An action still running when the lock comes types nothing more**, whichever kind of
deck it was started from, even one unplugged meanwhile. A text stops at the letter it had
reached, and every key press after it in the same action is left out, after the unlock
too, so half a text is never followed by its Enter. An On release run by the lock types
nothing either. Steps that press no keys, such as a command or a page change, still run.
Deckhand hears of a lock a moment after the desktop begins it, about a tenth of a second
where it was measured: the last few key presses of a text being typed at that instant,
even an Enter, can still get through.

**Settings › General › Sleep when the screen locks**, turned off, leaves the decks lit
by a lock (`"defaults": { "sleep": { "onLock": false } }`), though idle dimming still dims
them, until the desktop counts something as activity; their keys do nothing all the same. A deck put to sleep before the lock is still
asleep after it, and its first press wakes it as ever.

This needs a desktop that tells logind its session is locked, as KDE Plasma and
GNOME do; `swaylock`, for one, doesn't, and the decks work through it. And a screen that
has only blanked is not locked: on GNOME with **Automatic Screen Lock** off, or before its
delay has passed, nothing asks for a password and the decks work. Locking it yourself
always counts. Where the lock
state can't be read, a Stream Deck goes by the last thing logind said: locked, it stays
so until logind says otherwise or no deck is plugged in, and on a machine where it has
never said anything, one without logind say, the keys work. Virtual decks don't go
dark on a lock, since the lock screen and the monitor's power saving already cover their
screens; their touches do nothing, as above, and nothing while the state can't be read.

**A virtual deck's brightness is drawn, not set on the screen**: its keys and
background are drawn darker, and level 0 is pure black, so the monitor's backlight
stays where it is. That is also its limit: turned off by Sleep all decks, the panel
draws black, but an LCD's backlight still shows faintly. It is at 100 unless `decks.<key>.brightness` says otherwise;
`defaults.brightness` is for Stream Decks. Plasma has a brightness service, but on
the monitors tried it changed little, so Deckhand doesn't use it.

**Label size.** `defaults.labelSize`, 14 unless set, is what **Settings › General ›
Label size** sets, from 8 to 28. A key's own size overrides it.

**A level never takes the label's place.** Volume, Brightness and User
volume keys draw their level (`showLevel`) at the top of the key, in the
label's style, and the label stays where it is: several such keys can share
an icon, and the label is what tells them apart. A label moved to the top
puts the level at the bottom instead.

**A key that shows a state has two icons**: its **default icon**, the
key's own `icon`, and one for its **active state**, the action's
`iconActive` (muted, live, playing… — the table says which), both chosen in
the editor's Icon tab. With neither set the built-in pair switches; with a
default icon and no active one, that icon stays in both states; with an
active icon and no default, the built-in default, then your active icon;
with both, they switch. A stream reconnecting and a recording paused always
draw their built-in warning, over any icon of yours. The editor's grid
draws each such key in the state the deck shows it in, while it shows the
page the deck is on; on any other page, in its default state. A config written
before `v0.10.0`, with one field per state (`iconMuted`/`iconUnmuted`,
`iconPlaying`/`iconPaused`, `iconOn`/`iconOff`), draws as it did: the
daemon reads it as the new shape, and the editor saves it so when it opens
the file.

**Play sound** plays through `pw-play`, or `paplay` where that is missing
(it comes with `pactl`). Two keys with the same file, output, volume and
`mode` are one sound: either stops what the other started. A chosen output
that isn't there fails the press rather than play somewhere else. A file
the player can't read marks the key, with the player's own words. A loop is
the file played again each time it ends; one shorter than a quarter of a
second is not looped. Hold to play in a `multi` step plays to the end.
Sounds stop when the daemon stops. An export doesn't include sound files.

Audio keys name the exact device: `node` is its system name, and `label` is
only for showing. If that device isn't present, a press logs it and does
nothing — Deckhand never guesses at a similar device. Network audio outputs
are not offered.

Media actions control whichever player is playing, unless you pin one with
`player: "<name>"`.

**Open an app, then switch to its profile** is a `multi` key with a pause
after the app step:

```json
{ "type": "multi", "steps": [
  { "type": "app", "app": "org.gimp.GIMP.desktop", "delayMs": 4000 },
  { "type": "profile", "to": "GIMP" }
]}
```

The pause is a fixed guess at how long the app takes to appear; tune it by
using it. Deckhand does not watch for the window, which would need
something specific to each desktop. The profile switches even if the app
failed to start, and nothing on the deck shows the wait: a second press
during it opens a second copy. Other keys work during the pause.

A key whose press fails wears a red badge, on the deck and in the editor,
until a press of it succeeds, it is edited, or you clear it: select it in the
editor, which says why its last press failed, and press **Clear**. A
`command` key without `wait` is never badged: the press returns before the
program could fail.

When the failure's message says what to do (hold Stream to stop it, start
OBS, nothing is recording, connect VTube Studio again, go live on Twitch first), a desktop notification says it too, through your
desktop's notification service, on every press that fails. Each key keeps
one notification: pressing it again within 10 seconds counts on it ("failed
3 times") instead of adding another, and clearing the key's badge starts the
count again. Turn them off in the editor's **Settings › General**, or with
`"notifications": false` in the config.

## OBS Studio

Deckhand is a client of OBS's WebSocket server (obs-websocket 5, built into
OBS since version 28). It works with OBS from your distribution or from
Flathub: both listen on this computer's network, which Deckhand reaches at
`127.0.0.1`.

**Setting it up.** In OBS, **Tools › WebSocket Server Settings**: tick
**Enable WebSocket server**, which is off by default. **Show Connect Info**
has the port (4455 unless you changed it) and the password. Then, in
Deckhand's editor, **Settings › Integrations › OBS Studio**: the host
(`127.0.0.1` for this computer), the port and the password. **Test
connection** tries them without saving and says which thing is wrong: OBS
not running, its WebSocket server off (told apart by whether an OBS process
is running on this computer; for another host it can't tell the two apart),
the password, or no password where OBS asks for one. **Save** sets OBS up and
connects once. If OBS isn't running, that's fine: the keys connect when it
is. For an OBS with authentication turned off, leave the password empty
(**Remove the saved password** clears one saved before).
`deckhand obs password` and `deckhand obs port` set the same things from a
terminal.

**Use a strong password.** OBS's WebSocket server listens on every network
interface, IPv4 and IPv6, with no option to listen on this computer alone, so
the password is the only thing between your network and OBS.

**Where it's kept.** `~/.local/state/deckhand/credentials.json`, readable
only by you (mode `0600`), outside the config directory. It is never in
`config.json`, an export or a backup, and the control socket never returns
it, only whether one is set. An export restored on another machine brings its
OBS keys without the password: they show that OBS isn't set up until it is.

**When it's connected.** Only while a deck shows a page with an OBS key on
it, or a press is waiting on OBS. Once connected, the keys follow OBS's own
events, so a change made in OBS's window shows on the deck. If OBS isn't
running, the next try is within a minute, or straight away when an OBS key is
pressed. A password OBS refused is not retried until it is changed — not
even by pressing a key, which says to set it in Settings.

**Not set up.** With no saved connection, OBS keys are drawn dimmed with a
grey plug badge, and the editor's OBS actions can't be placed: hovering says
why, and clicking opens Settings at OBS. Pressing such a key says so in a
notification, as any failed press does.
**Remove** in Settings disconnects and deletes the saved connection; it
removes no keys, which come back as soon as OBS is set up again.

**The keys.** Stream starts on a press and stops only on a hold of one
second: a quick press while live fails, marks the key and says to hold it,
so a stray tap can't end a stream. Stream and Record turn red only once OBS
says the output started. If it doesn't within 5 seconds (no stream service
set up in OBS, say: OBS shows its own error and tells Deckhand nothing), the
key stays off and is marked, saying OBS's window has the reason. A
connection slower than that is marked too, and still turns red when OBS
goes live. From `deckhand run` or the control socket,
which have no hold, Stream only starts. Pause recording is for recordings,
not streams, and OBS can't pause a recording that shares the stream's encoder
(**Settings › Output › Recording Quality** "Same as stream", OBS's default in
Simple mode); the key is marked and says so rather than doing nothing. Scene,
Mute input and Show/hide source name what they act on, and the editor offers
only what OBS lists, so OBS must be running to choose. Their icons are the
same for every key of a type, so give each a label.

**Known gaps.**

- **Studio mode.** A Scene key switches the program scene directly, skipping
  the preview.
- **Sources inside a group** aren't offered for Show/hide source.
- **Renames.** Keys name scenes, inputs and sources, so renaming one in OBS
  breaks the keys that use it. A press is marked with the missing name, and
  the editor shows the saved name as "not in OBS now" until you choose again.
  Deckhand never rewrites your config to follow a rename.

## VTube Studio

Deckhand is a plugin client of VTube Studio's API, at `127.0.0.1`, port 8001
unless you changed it. VTube Studio is a Windows program; it was tested from
Steam under Proton, version 1.35.

**Setting it up.** In VTube Studio's settings, turn on **Allow Plugin API
access**. Then, in Deckhand's editor, **Settings › Integrations › VTube
Studio**: **Connect**. VTube Studio shows a window asking whether to allow
"Deckhand" (by "Open-source contributors"); it may open behind other
windows. Allow it, and VTube Studio gives Deckhand a token, which is what
"set up" means. If Connect can't reach VTube Studio, it listens for a few
seconds for the announcement VTube Studio broadcasts on this computer's
network, to say whether it isn't running, its API is off, or it is on
another port, and fills in that port. `deckhand vts connect` does the same
from a terminal.

**Only Connect asks.** No key, reconnect or restart ever asks VTube Studio
for access, so its window can't appear by itself in the middle of a stream.
There is no Cancel: closing the request doesn't take VTube Studio's window
back, so answer it there. Deny it, and Connect asks again next time.

**Revoked access.** If you remove Deckhand in VTube Studio's plugin list,
its keys are marked and a notification says to connect again; Deckhand
doesn't ask again until you press Connect. **Remove** in Settings forgets
the token and removes no keys; Deckhand stays in VTube Studio's plugin list
until you remove it there.

**Where it's kept.** The token is in the same file as the OBS password,
`~/.local/state/deckhand/credentials.json`, readable only by you, and never
in `config.json`, an export or a backup. VTube Studio's API listens on every IPv4
network interface, and the token is the only thing protecting it.

**When it's connected.** As for OBS: only while a deck shows a page with a
VTube Studio key on it, or a press is waiting. The keys follow VTube Studio's
own events. If it isn't running, the next try is within a minute, or straight
away when a key is pressed. With no token saved, its keys are dimmed with a
grey plug badge and never connect, and the editor's VTube Studio actions
can't be placed: clicking one opens Settings at VTube Studio.

**Built around the model you're using.** Most VTubers use one main model,
sometimes a second; Deckhand plans for that, and does the simplest honest
thing beyond it:

- A key for another model works once that model is loaded. A Trigger hotkey
  key for it is drawn dashed until then; a Toggle expression key keeps its
  usual face. A press of either is marked and says which model it needs.
  Neither ever falls back to a hotkey or expression of the same name in the
  model that is loaded.
- The expression picker lists the loaded model's expressions only. Choose
  another model and it says to load it in VTube Studio first.

**Trigger hotkey or Toggle expression.** Both can turn an expression on and
off, and they are not the same:

- **Trigger hotkey** runs one of the model's hotkeys as it is set up in VTube
  Studio: its fade time, its sounds, an auto-off after some seconds. It
  doesn't show any state: VTube Studio doesn't say what a hotkey did.
- **Toggle expression** turns the expression on or off directly, with VTube
  Studio's default fade, and lights the key while the expression is on. It
  reads the expression's state before a press, so the press always flips it.

For plain on and off with the state on the key, use Toggle expression; to
keep what the hotkey adds, use Trigger hotkey. Expressions are picked by
file, shown with the hotkey that uses them: "EyesLove (Heart Eyes)".
Hotkeys and models are stored by VTube Studio's IDs, never by name, so a key
never runs the wrong thing.

**The Model key** waits for VTube Studio to say the model has loaded, a
second or two, before lighting, and is marked if it doesn't. VTube Studio
loads at most one model every two seconds; a press inside that is marked.
A press for the model already loaded does nothing, because VTube Studio
would reload it and the avatar would drop out of the stream.

**Known gaps.**

- **An expression changed without a hotkey, on VTube Studio's stable
  version.** Only its beta reports expression changes as events. On stable,
  Deckhand re-reads the expressions when a key comes into view, when a
  model loads, and after any expression hotkey, which covers VTube Studio's
  own window and keyboard shortcuts, since those go through the model's
  hotkeys. A change made another way, by another plugin say, isn't seen
  until one of those happens, and a Toggle expression key shows the old
  state until then. Deckhand doesn't poll to catch it.
- **Deleted in VTube Studio.** Keys name models and hotkeys by VTube
  Studio's IDs, and expressions by file. One deleted, or an expression's
  file renamed, marks the keys that use it, saying to choose it again in the
  editor.

## Twitch

Deckhand links your Twitch account and acts as it, on your own channel,
only when a key is pressed. No key shows anything live from Twitch;
whether you're streaming comes from OBS.

**Linking.** In the editor, **Settings › Integrations › Twitch**: **Link
Twitch account**. Settings shows a code. Press **Open twitch.tv/activate**,
or go to twitch.tv/activate in any browser, your phone's included, and
enter it. Twitch asks whether to allow "Deckhand App" the three permissions
below; approve, and Settings says "Linked as …". The code lasts 30 minutes.
**Cancel** stops waiting. Cancelling on Twitch's page doesn't reach
Deckhand, so cancel in Settings too, or let the code expire.
`deckhand twitch link` does the same from a terminal, and Ctrl+C cancels
it. No developer account or app registration is needed: Deckhand is
registered with Twitch once, for everyone.

**What the link allows.** Only what the keys need:

| Twitch permission | Lets Deckhand |
| --- | --- |
| `channel:manage:broadcast` | set your stream's title and category, and add stream markers |
| `clips:edit` | make clips of your stream |
| `user:write:chat` | send chat messages as you |

A later key that needs another permission will need you to link again.

**Staying linked.** Twitch requires an app like Deckhand to check its link
once an hour; Deckhand does, while an account is linked, and renews the
link before it runs out. If Deckhand doesn't run for 30 days, Twitch ends
the link, and you link again. If you disconnect it at
twitch.tv/settings/connections, or change your password, the keys are
marked and a notification says to link again. Deckhand keeps the link and
keeps trying it hourly, because a problem on Twitch's side looks the same,
and a link that was fine comes back by itself.

**Remove** in Settings forgets the link and ends it at Twitch. The keys
stay where they are, dimmed, and work again once an account is linked.

**Where it's kept.** The tokens are in the same file as the OBS password,
`~/.local/state/deckhand/credentials.json`, readable only by you, and never
in `config.json`, an export or a backup. Anyone who can read that file can
act as you on Twitch, within the permissions above, from anywhere, until
you remove the link ([SECURITY.md](SECURITY.md)).

**When Deckhand talks to Twitch.** On a key press; once an hour while an
account is linked; every few seconds while a code waits to be approved.
Only `id.twitch.tv` and `api.twitch.tv`. See [PRIVACY.md](PRIVACY.md).

**The keys.**

- **Stream marker** marks the moment in your live stream, to find it again
  in the VOD. It needs a live stream and **Store past broadcasts** on (in
  Twitch's Creator Dashboard, Settings › Stream). Pressed while you're
  offline, it's marked and a notification says to go live.
- **Clip** clips the last seconds of your live stream: 30 unless you choose
  5 to 60, with a title if you give one. It needs a live stream. Twitch
  makes the clip in the background after accepting the press, so a clip it
  fails to make later isn't reported.
- **Chat message** sends its text to your own channel's chat as you, live
  or not, up to 500 characters.
- **Stream info** sets your title, your category, or both; whichever you
  leave out stays as it is. The category is picked from Twitch's own search
  in the editor, never typed.

**Your own client ID.** If Deckhand's registration with Twitch ever stops
working, you can register your own app at dev.twitch.tv/console, with
**Client Type: Public**, and put its client ID in the config as
`"twitch": { "clientId": "<client ID>" }`. Then link again. It affects only
the next link; a link you already have keeps working as it is. **A fork of
Deckhand must register its own client ID**: Twitch requires every
application to have its own.

**Known gaps.**

- **Your own channel only.** Acting as an editor or moderator of someone
  else's channel isn't supported.
- **No ads, raids or chat modes yet.**
- **A clip Twitch accepts and then fails to make** isn't reported, as above.

## Discord

Deckhand works with the Discord app on your computer, through the local
connection Discord offers other programs. Its keys mute and deafen you,
switch between push-to-talk and voice activity, join and leave voice
channels, and make one person louder or quieter for you. Mute, Deafen and
Input mode show Discord's own state, including changes you make in Discord.

**Which Discord.** The Discord app: the Flathub Flatpak
(`com.discordapp.Discord`), or a package that installs Discord itself, such
as Fedora's from the Terra repository; both are supported. Discord's own
`.deb` and `.tar.gz` put their connection in the same place as Terra's
package, but haven't been tried. **The Snap isn't found**, the Discord
that Ubuntu's App Center installs: it keeps its connection where Deckhand
doesn't look, so Deckhand says Discord isn't running. On Ubuntu, install
the Flathub Flatpak instead. **Vesktop isn't supported**,
and neither are other third-party Discord apps or Discord in a browser:
Deckhand needs the official app's connection. If Vesktop is the Discord you
run, Deckhand's Discord keys won't work with it.

**Setting it up.** Discord doesn't let one registration serve everyone's
copy of an app like Deckhand, so you make your own. It takes a couple of
minutes and costs nothing:

1. At discord.com/developers/applications, choose **New Application**. Any
   name will do: it's what Discord's Authorize window will show.
2. Under **OAuth2**, turn on **Public Client**, add `http://127.0.0.1`
   under **Redirects**, and **Save Changes**. Nothing is ever sent to that
   address, but Discord won't authorize without one.
3. Under **General Information**, copy the **Application ID**.

Then, in Deckhand's editor, open **Settings › Integrations › Discord**,
paste the ID into **Application ID**, and press **Connect**. Discord shows
an Authorize window naming your application; choose **Authorize**, and
Settings says "Connected as …". **Cancel** stops waiting. There's no client
secret anywhere: Deckhand never needs one, and never asks for one. Because
the application is yours, your own account needs nothing more; anyone else
makes their own.

Deckhand asks Discord for `rpc`, which Discord requires for any of this,
and `rpc.voice.read` and `rpc.voice.write`, which name what the keys do.
`rpc` is the broad one: it lets the application use the Discord app's local
connection, not only its voice controls. Deckhand uses it only for what its
keys do.

**The keys.**

- **Mute** mutes and unmutes your microphone. The key turns into a solid
  red disc while you're muted.
- **Deafen** deafens and undeafens you; Discord mutes you with it. Red
  while you're deafened.
- **Input mode** switches between push-to-talk and voice activity. The rest
  of your voice settings, like the push-to-talk shortcut and the
  sensitivity, stay as they are in Discord. The key is a solid disc on voice
  activity and a ring on push-to-talk.
- **Join channel** joins a voice channel, picked in the editor from your
  servers and their voice channels. It moves you from the channel you're in;
  already in that one, it does nothing.
- **Leave channel** leaves the voice channel you're in. In none, it does
  nothing.
- **User volume** makes one person louder or quieter, only for you, as the
  volume slider in Discord's menu for them does: 5 % a press unless you
  choose another step, between 0 and 200 %. Pick the person in the editor
  from the voice channel you're in; they have to be in your voice channel
  when you press it. **Show the level on the key** shows their level, as
  Discord reports it.

**When it's connected.** While Discord is running and the profile on your
decks has a Discord key on any page. Keys are ready as soon as the profile
is, but starting Discord or switching to a profile with Discord keys can
take a few seconds, occasionally longer, before they respond, because
Discord itself is slow to accept connections. Until it answers, the keys
show a grey badge with three dots: they're connecting, not broken. A key
pressed then does nothing and a notification says Discord is still
connecting. If Discord isn't running, Deckhand tries again within a
minute, or as soon as a Discord key is pressed. Connected, it waits for
Discord's events and asks nothing until a key is pressed.

**Staying connected.** Discord's authorization lasts a week at a time.
Deckhand renews it when it connects to Discord with less than two days
left, so it stays authorized while you use it. If it's removed in Discord
(**User Settings › Authorized Apps**), the keys are marked and a
notification says to connect again; Deckhand doesn't ask again until you
press **Connect**.

**Remove** in Settings forgets the authorization and revokes it at Discord.
The keys stay where they are, dimmed, and work again once Discord is
connected. Uninstalling Deckhand revokes it too.

**Where it's kept.** The tokens are in the same file as the OBS password,
`~/.local/state/deckhand/credentials.json`, readable only by you, and never
in `config.json`, an export or a backup ([SECURITY.md](SECURITY.md)).
Deckhand talks to `discord.com` only to authorize, to renew, and to revoke
([PRIVACY.md](PRIVACY.md)); everything else goes to the Discord app on your
computer.

**Known gaps.**

- **Vesktop and other third-party clients**, as above.
- **Discord as a Snap**, as above: use the Flathub Flatpak.
- **Voice channels in servers only**: Join channel can't call a direct
  message or a group.
- **User volume works only on someone in your voice channel.**

## Home Assistant and webhooks

Deckhand has no Home Assistant integration. A `command` key running `curl`
drives it, and anything else that takes a web request, the same way.

**A webhook, which needs no token.** In Home Assistant, make an automation
whose trigger is **Webhook**, and note its webhook ID. Then:

```json
{ "type": "command",
  "command": "curl -fsS -X POST http://homeassistant.local:8123/api/webhook/<id>" }
```

The webhook ID is all that protects it, so make it long and random. Home
Assistant accepts it only from your local network unless you change that.

**A direct service call, with a token.** For a service the automation would
only wrap, call it directly with a long-lived access token (your Home
Assistant profile › Security):

```json
{ "type": "command",
  "command": "curl -fsS -X POST -H 'Authorization: Bearer <token>' -H 'Content-Type: application/json' -d '{\"entity_id\": \"light.desk\"}' http://homeassistant.local:8123/api/services/light/toggle" }
```

That token is in `config.json`, in every backup, and in every export, and
it can do anything you can in Home Assistant. That is why the webhook comes
first. To keep it out, put the `curl` in a script of your own and point the
key at the script.

**How it went.** The command runs on its own, so it never takes focus and
the key returns at once — but the key never learns whether the request
worked, and a failed one shows no badge. With `"wait": true` it runs for up
to 15 seconds and a failure marks the key; `-f` is what makes an HTTP error
count as one. A failure's message names the whole command, so with a token
in it, the token shows in the editor and the log.

**A Discord channel's webhook** posts a message the same way (the channel's
settings › Integrations › Webhooks; its URL is as good as a password):

```json
{ "type": "command",
  "command": "curl -fsS -H 'Content-Type: application/json' -d '{\"content\": \"Going live\"}' https://discord.com/api/webhooks/<id>/<token>" }
```

## The control socket

`$XDG_RUNTIME_DIR/deckhand.sock`, mode `0600`: only your user can connect.
Newline-delimited JSON over a stream socket. Protocol version 2, reported by
`status`. A key is named by its control ID, a string (`"7"` on a Stream
Deck); version 2 still accepts a Stream Deck's key as a whole number.

A request is one line:

```json
{"id": 1, "cmd": "profile.switch", "args": {"to": "Gaming"}}
```

`id` is a string or a number, echoed in the reply; requests on one connection
run concurrently and replies are matched by it. `args` is optional. A reply is
`{"id": 1, "ok": true, "result": {…}}` or
`{"id": 1, "ok": false, "error": {"code": "…", "message": "…"}}`. A request
over the limit on what may run at once, 128 on a connection and 512 in all, is
answered with the code `busy`.

| cmd | args | does |
| --- | --- | --- |
| `status` | | active profile, every deck, the config's last reload, backups; a virtual deck's `touch`: `ready` (its screen may still be off), or why not (`not-paired`, `missing`, `opening`, `failed`, `locked`, `inactive`, `unknown`; one placed on a screen is touched through the desktop, and this does not say where that sends a touchscreen's touches), and the connector it is shown on (`output`); `off: true` on a virtual deck turned off, `inUse: true` on a placed one whose screen another virtual deck fills; `nameLook` on a placed one whose name is shown, light or dark letters (`tone`) and whether they have an edge; `previewingSound`, the clip `sound.preview` is playing; `touchVersion`, where a deck is placed on a screen and a touchscreen is connected that no deck is paired with: another number, and `virtual.touchAstray` may answer otherwise |
| `decks` | | connected decks: serial, model, geometry (each key's ID, place and size: grid cells on a Stream Deck, pixels of the canvas on a virtual deck), unsupported controls |
| `screens` | | connected screens, each with its key, EDID details, native resolution, whether it is built in (`eDP`, `LVDS`, `DSI`) and the virtual deck on it if any; the touchscreens; and `canPlace`, whether this desktop can place a deck on a screen (null when it could not be asked) |
| `virtual.place` | | Reposition…: lets the person put the placed decks that are on somewhere, on the screens themselves. Replies when Done is clicked, with `decks`: for each one moved or resized, in the order they were put down, its key (`deck`), its `output` and `place` as the config keeps them, and `onTop: true` when it now lies over a deck listed after it. The caller saves them, and the decks stay there for 10 seconds without. One left alone is not named. `cancelled` on Esc, a lock or a change of screens or of the room a panel leaves on one, and, with no reply to give, when the connection closes: they all go back. On GNOME the screens can't have the keyboard, so there the caller takes Esc in its own window and closes the connection. `not_found` when none is on, `busy` while they are being placed or a screen is paired, `unplaceable` where the desktop cannot |
| `virtual.placeNew` | `output` (a connector), `name`, optional `grid` (`columns` 1–24, `rows` 1–12, `key` 32–160), optional `texture` (as a page's background has it), optional `showName` (true: with its name on it) | Add a virtual deck…: lets the person put a deck that does not exist yet on that screen, drawn out, or as a grid, to be put on any. Replies when Place is clicked with its `output` and `place`, as the config is to have them, and its page's area in millimetres (`widthMm`, `heightMm`). Makes nothing: the caller does; a grid's picture stays up to 2 seconds for it. `cancelled` on Cancel, and as `virtual.place`, Esc on GNOME included; `not_found` for a screen not there or in use; `busy` and `unplaceable` as `virtual.place` |
| `virtual.pair` | `output` (a connector), optional `forPlaced` (true: only to learn which touchscreen the screen has, for the decks placed on it, on GNOME) | shows "Tap this screen" on that screen and waits up to 30 s for a tap — the touchscreens must already be readable, which the editor arranges. With `forPlaced` the screen says so, the decks there stay, and only the touchscreens `virtual.touchAstray` is about are read, and held from the desktop meanwhile; `not_found` when there is none. Replies with the screen's key, the touchscreen tapped and the screen's size. Writes nothing. Cancelled if this connection closes |
| `virtual.touchAstray` | | on GNOME, `screens`: the connectors of the screens touches may miss, because a touchscreen is connected whose screen nobody has said and whose touches GNOME sends elsewhere; and `again`, those that a tap made for another screen may have been meant for, so that it can be made again there. Both are empty when there is none, and on any other desktop |
| `virtual.mapTouch` | `deck` (its key under `decks`), or `screen` (a screen's key) for the decks placed on it; `output` (a connector); `touch`, as `virtual.pair` gave it (`vendor` and `product`, and its `serial` or `path`, which tells two of a model apart); optional `savedAt` (when `config.json` was written with it, in milliseconds) | on GNOME, sends that touchscreen's touches to that screen while the deck is off, or, with `screen`, for as long as the config has a deck placed there. Replies `mapped` and `says`, what was done, in a few words: false when, among others, another touchscreen of that model is connected and GNOME's one setting for them has another screen. Writes nothing on any other desktop |
| `virtual.unmapTouch` | `deck` | puts back what that touchscreen's setting was before; nothing where nothing was written |
| `sound.preview` | `file`, optional `node`, `label`, `volume`; or `stop: true` | plays a clip once, as a Play sound key with those settings would — the editor's ▶ — replacing any clip it was playing; replies when it has started. `status` and the `state` event carry `previewingSound` while it plays |
| `virtual.power` | `deck` (its key under `decks`), optional `on` (true or false; absent: the other way) | turns a virtual deck on or off, as its key does; replies `{ deck, on }`. `not_found` for one that is not a virtual deck. With `on: false` and no `deck`, every one that is on; replies `{ decks }`, those it turned off |
| `repaint` | `serial` (optional) | redraws one deck, or all |
| `profile.switch` | `to` | switches every deck to a profile, by ID or name |
| `action.run` | `serial`, `action`, optional `onRelease` and `holdMs` | runs an action on that deck without saving it; while the session is locked too, when a press does nothing |
| `audio.sinks`, `audio.sources` | | the devices an audio key can name, and the current default |
| `apps` | | the installed applications an app key can open: ID, name, and icon file (null when the theme has none). Reads the disk afresh |
| `failure.clear` | `serial`, `profile`, `page`, `key` | clears one key's failed badge |
| `obs.status` | | OBS: whether it is set up, the connection, stream and recording, host and port, and whether a password is set — never the password |
| `obs.credentials` | any of `host`, `port`, `password`; `null` removes one | saves them (which sets OBS up), then tries once to connect; replies as `obs.status`, with `attempt` |
| `obs.test` | optional `host`, `port`, `password` (missing ones: the saved) | tries to connect and lets go; says which thing is wrong. Saves nothing |
| `obs.list` | `kind`: `scenes`, `inputs` or `sources`; `scene` for sources | what OBS lists, in its own order; audio inputs only |
| `obs.remove` | | deletes OBS's saved connection and disconnects. Keys are untouched |
| `vts.status` | | VTube Studio: whether it is set up, the connection, the model loaded, the port, and how the last Connect went — never the token |
| `vts.connect` | optional `port` | asks VTube Studio for access and replies at once; how it goes arrives as `vts` events, since it waits for someone to answer VTube Studio's window |
| `vts.list` | `kind`: `models`, `hotkeys` or `expressions`; `model` (ID) for the last two | what VTube Studio lists; expressions for the loaded model only |
| `vts.remove` | | forgets the token and disconnects. Keys are untouched |
| `twitch.status` | | Twitch: whether it is linked, as whom, what the link allows, and how linking is going — never a token |
| `twitch.link` | | asks Twitch for a code and replies at once; the code to approve, and how it goes, arrive as `twitch` events. Cancelled if this connection closes |
| `twitch.cancel` | | stops linking |
| `twitch.categories` | `query` | Twitch's categories matching a search, by ID and name |
| `twitch.remove` | | forgets the link and ends it at Twitch; `revoked` says whether Twitch confirmed it (null: nothing was linked). Keys are untouched |
| `subscribe` | `events`: any of `state`, `config`, `audio`, `obs`, `vts`, `twitch` | replaces this connection's subscriptions |
| `preview.set`, `preview.clear` | | the editor's unsaved previews on a deck; cleared when its connection closes |

After `subscribe`, events arrive as `{"event": "state", "data": {…}}`. No
snapshot is sent on subscribing: subscribe first, then ask for `status`, and
no change can fall between the two.

Error codes: `bad_json`, `bad_request`, `unknown_command`, `not_found`,
`deck_not_connected`, `busy`, `action_failed`, `cancelled`, `unplaceable`, `render_failed`,
`line_too_long`, `too_many_connections`, `internal`. A line may be at most
64 KiB, and at most 16 clients may be connected at once. Nothing in the daemon
waits on a client: one that stops reading is disconnected.

## Troubleshooting

**Which version is installed.** The editor's **Settings › About** shows the
version the editor started from: a release's tag, or `git describe` for a
developer install. That is the installed one unless the editor was left open
across an update: then **Relaunch** stands where the Update pill does, and
clicking it saves your edits and restarts the editor into the new version; the
decks keep running. If another window was in front, the first click only
brings the editor forward: click again. If something cannot be saved, it does
not restart and says **Not saved**; the notice in the window says why. Closing
the window and opening it again restarts it too, but drops edits that could not
be saved. An editor from before v0.14.0 has no Relaunch: close it and open it
again. The version can be selected and copied into an issue. **Releases on
GitHub** there opens the releases page, where every release and its installer
are listed. Each time the editor opens
it asks GitHub whether a newer release is out. If so, an **Update** pill
appears left of the settings icon: its panel shows the start of the release's
notes and its install line to copy, and **Not now** hides the pill until a
newer version than that one. About says **Update available** too. **Settings ›
General › Check for updates** turns the check off. Nothing is downloaded or
installed: to update, run the install line.

**Deck not found.** `deckhand decks` lists what the daemon can see. If a deck
is missing, run the install line again with `bash -s -- install --reinstall`
(or `scripts/install.sh update` in a developer install), which reinstalls the
udev rule if needed and reports access per device, then replug the deck.

**Keys do nothing.** Look for `[input] virtual keyboard ready` in
`journalctl --user -u deckhand`. If it's missing, `/dev/uinput` isn't
accessible; the install script's access report says so directly. If the
device doesn't exist at all, `sudo modprobe uinput`.

**An audio key doesn't change anything.** `journalctl --user -u deckhand` says
why: a device that is not present, or a switch the audio server refused.
Compare the key's device with `deckhand sinks` or `deckhand sources`.

**Media keys do nothing.** `busctl --user list | grep mpris` — if nothing is
listed, your player isn't exposing MPRIS.

**OBS keys do nothing.** `deckhand obs` shows whether OBS is set up and
connected. **Settings › Integrations › OBS Studio › Test connection** says
which thing is wrong. The most common one: OBS's WebSocket server is off by
default (**Tools › WebSocket Server Settings › Enable WebSocket server**). A
key badged after a rename in OBS needs its scene, input or source chosen
again in the editor.

**VTube Studio keys do nothing.** `deckhand vts` shows whether it is set up
and connected. **Settings › Integrations › VTube Studio › Connect** says
which thing is wrong: VTube Studio not running, **Allow Plugin API access**
off in its settings, or another port. A key for a model that isn't loaded
is marked and says which model it needs; load that model in VTube Studio.

**A virtual deck ignores touches.** `deckhand status` says why under the
deck. `locked` or `inactive`: unlock the session, or switch back to it.
`missing`: its touchscreen isn't connected. `not-paired`: it needs pairing
with its touchscreen on this computer — its pairing names one on another USB
port or another computer, from an imported configuration, say — **Tap again**
in Settings › Decks. `failed`: Deckhand could not
open it; the journal says why, usually access: **Tap again** writes its
touchscreen's rule afresh. The install line reports, per touchscreen,
whether it is readable; only paired ones should be. `unknown`: Deckhand can't read whether the
session is locked from logind, so it ignores touches. `ready`, with `a touch while its
screen is off: ignored` in the journal: the deck's screen is off, or, if you can see it
lit, its graphics driver is telling the kernel that it is. A deck placed on a touchscreen
is touched through the desktop, which `ready` says nothing of: see **Touches land on the
wrong screen**.

**A deck placed on a screen does not appear.** `deckhand status` says whether
its screen is connected. On a desktop with neither layer-shell nor X11 it
cannot be placed, and the log has `this desktop cannot place a deck on a
screen`. On GNOME, `X11 has no window manager, or no screen named …` means
Xwayland did not answer in time: turn the deck off and on, or restart Deckhand. After
`placing on …` it is a screen that could not be dimmed: start again.

**A virtual deck shows nothing.** `deckhand status` says `turned off` if a
Virtual deck on/off key (or Settings, the tray, a right-click on the deck, or `deckhand virtual off`) turned it
off — which lasts across restarts: turn it on again. `deckhand decks` lists it only while its
screen is connected. The journal says whether its display helper started;
virtual decks need a Wayland session.

**Touches land on the wrong screen** — on a touchscreen whose own deck is off, or on a deck
placed there. They belong to the desktop then, which sends them where its own setting says:
on KDE Plasma, **System Settings › Touchscreen › Target display**. Unset, they may land on
another screen. **On GNOME**, which has no page for it, pairing a touchscreen (Add a virtual
deck…, or Tap again) sets it to that deck's screen, and for a deck placed on one **Set up
touch** does, as it is added or on its row in Settings › Decks: the button is there while a
touchscreen is connected whose screen nobody has said and whose touches go elsewhere, and
after a tap on the rows of decks on the other screens, so that one made for the wrong screen
can be put right. Removing the deck (of those placed on a screen, the last), or
uninstalling, puts back what was there before; the log says what it wrote (`[touch-map]`).
GNOME keeps one such setting for every touchscreen of a model, so the touches of two
identical touchscreens go to the same screen, whatever is set, except on one whose own deck
is on; the log says so when the second is set. It is the `output` key under
`/org/gnome/desktop/peripherals/touchscreens/<vendor>:<product>/` (`dconf read` it), as
GNOME's own `[vendor, product, serial]` for the screen.

**A deck covers the whole screen, and everything else with it.** Right-click it, then
**Turn off**. From a terminal, `deckhand virtual off`.

**A Play sound key is silent.** The journal says why the press failed: the
file not there, an output not present (compare `deckhand sinks`), or what
`pw-play` said. A key that plays but you can't hear: check the output it
names, and its volume.

**`deckhand` says the daemon isn't running.** `systemctl --user status
deckhand`. If the service is up, look for `[control] listening on …` in its
log; if the socket could not be created, the log says why, and the decks keep
working without it.

**The editor doesn't open on Ubuntu.** It needs the AppArmor profile the
installer adds; run the install line again with `bash -s -- install
--reinstall` and read what it reports.

## Developing

Read [ARCHITECTURE.md](ARCHITECTURE.md) first, including its invariants: several
decisions look wrong until you know what they were measured against.

### Running it while developing

The daemon runs from the installed copy in `~/.local/share/deckhand`, not from
the checkout; code changes reach it through `scripts/install.sh update`,
which refuses a dirty checkout and rolls back if the new copy does not stay
up. To run it in the foreground from a checkout, stop the service first —
two daemons would fight over the decks:

```bash
systemctl --user stop deckhand
npm ci
npm start                             # builds, then runs; Ctrl+C to stop
systemctl --user start deckhand       # back to the installed copy
```

The editor is its own package in `editor/` and develops from there with
`npm start`. Quit the installed editor from its tray menu first: both use the
same state directory, and so the same single-instance lock.

### Testing

Everything runs offline, and should be preferred over guessing. `npm run smoke` at the root
drives fake decks; `scripts/smoke-socket.mjs` (part of it) drives the control socket over a
real socket, with `scripts/test/fake-input-helper.mjs` (the helper's protocol and timing, no
uinput) and `scripts/test/fake-pactl.mjs` on `PATH` (with `FAKE_PACTL_STATE` it remembers
presses, mutes, volumes and absent devices, and its `subscribe` announces a change whenever
that file changes, as the desktop's own volume control would).
`scripts/test/fake-mpris-player.mjs` puts a fake player on a private bus
(`scripts/smoke-mpris.mjs` re-runs itself under `dbus-run-session`).
`scripts/test/fake-gio.mjs`, `fake-gsettings.mjs` and `fake-systemd-run.mjs` stand in for
the programs an app key uses (`scripts/smoke-apps.mjs`). `scripts/test/no-decks.mjs` and
`scripts/test/fake-decks.mjs` give a child process no decks, or decks a test can plug and
unplug while the daemon runs, and keep it off the desktop's own D-Bus buses, as
`control-harness.mjs` does for a daemon run in-process (`no-live-buses.mjs`; Traps in the
checks, below). For virtual decks, `scripts/test/fake-panel.mjs` stands in for the display
helper (`DECKHAND_PANEL_BIN`), `fake-sysfs.mjs` builds a scratch `/sys/class/drm`,
`/sys/class/input` and udev database of screens and touchscreens (a connector gives no power
state until a test gives it one, with `power()`), and `fake-logind.mjs` puts a session that
can be locked on a private bus standing in for the system bus, and `fake-mutter.mjs` GNOME's
`DisplayConfig` on one standing in for the session bus, naming screens as mutter does,
whether each is the computer's own, and where a touchscreen's touches go now;
`fake-dconf.mjs` stands in for `dconf` (`DECKHAND_DCONF`) on a scratch file, logging every
call, so "nothing written" is "dconf never run" (`scripts/smoke-gnome-touch-map.mjs`, the
touchscreen mapping on GNOME, for a pairing and for the decks placed on a screen, and which
screens a touch may miss). `scripts/test/gnome-touch-map-dconf.test.sh` runs a pairing's
with the real `dconf` and GSettings on a scratch database, and skips where they are not
installed. `scripts/test/panel-output-names.test.sh` builds the helper's output lookup alone
and holds its table to the daemon's. The fake panel logs a follow frame (`M`) by its
contact, and a test says the moves itself, as it says the touches; with
`FAKE_PANEL_RGBA_MAX` it logs larger images whole. The fake panel logs a background frame by
its colour, opacity, size and a few pixels, and with `FAKE_PANEL_SURFACE_FILE` reports the
surface that file names when it says it is ready (an X11 window, as on GNOME), and with
`FAKE_PANEL_PIXELS_FILE` the screen's own pixels beside its size. Started with `--place`, it
reports the picture's size for that place, at the scaling `FAKE_PANEL_SCALE_FILE` names, and
logs holds (`H`) and moves (`P`, `W`). Started with `--overlay`, it stands for a screen's
placing overlay: `FAKE_PANEL_DESKS` says where each screen is, whether it is a layer surface
or an X11 window, and what it says a moment after it is ready; its frames are logged with
`of`, the screen, and it listens on a socket of its own. `scripts/test/fake-sound-player.sh`
stands in for `pw-play` and `paplay` (`scripts/smoke-sounds.mjs`): it plays nothing, for as
many milliseconds as the file's text says, and exits on SIGTERM as each real one does.
`scripts/smoke-panel.mjs` runs the real helper, `panel/deckhand-panel`, under a headless
KWin (`kwin_wayland --virtual`) on a sealed bus, feeds it recorded touches, and compares
what it drew pixel by pixel; without `kwin_wayland` or a built helper it says "skipped" and
passes, so read its output. `scripts/smoke-placed.mjs` is a virtual deck placed on a screen:
the driver and session against the stand-in helper, then against the real one under a
headless KWin at 125%, pressed with a mouse and a finger that exist only there
(`scripts/test/fake-pointer.mjs`, KWin's fake-input protocol, which KWin allows with
`KWIN_WAYLAND_NO_PERMISSION_CHECKS=1`); `scripts/test/fake-taskbar.mjs` puts a taskbar
there. **`scripts/smoke-placed-gnome.mjs` is the same on a real GNOME**, for a placed deck
and one that fills its screen: the helper alone, then the driver and session, at 100%, 125%
and 150%, judged by what the screens show, frame by frame; and for placing by hand, the
overlays by themselves and then the driver, a deck dragged between two screens of different
scalings, against the top bar and a dock. It has five parts, each run by itself by naming
it: `window`, `placed`, `touchscreen`, `overlay`, `placing`.
`scripts/test/headless-gnome.mjs` gives it that GNOME: `gnome-shell --headless` with
Xwayland, screens of any size and scaling that can go and come back, a mouse and fingers, a
lock that really locks, and every frame its screens are given; its directories, buses and
settings are its own, and nothing of it reaches your desktop. It runs on the machine's own
GNOME, or, on one without, whole in an Ubuntu container (`scripts/test/gnome/Containerfile`,
built once, rootless `podman`): `DECKHAND_GNOME=container` asks for that, and with neither
it says "skipped". `scripts/smoke-test-gnome.mjs` checks that GNOME itself. Placing one by
hand is `scripts/smoke-placing-rules.mjs`, the rules alone, and `scripts/smoke-placing.mjs`,
the driver on stand-in overlays, KDE's and GNOME's, adding one included; the editor's side
is `check:placing`, of adding and removing one `check:add-deck`, and of the tap a deck
placed on a touchscreen may need on GNOME `check:placed-touch`, with the real root helper in
its test mode. `scripts/smoke-brightness-drag.mjs` runs the real daemon session and virtual
driver against the real helper under a headless KWin, through `scripts/test/panel-shim.mjs`
(it stands in for the touchscreen and says a test's touches); the helper's `--present-log`
logs every frame it shows, so a fast drag of a Brightness slider is checked frame by frame
for black, a missing key, or an old level after the finger lifts, and its CPU per step
measured against a Volume slider's. It skips as `smoke-panel` does.
`scripts/test/fake-udevadm.mjs` is a `udevadm monitor` that says nothing but what a test
adds to the file `FAKE_UDEVADM_SAYS` names (Traps in the checks, below).
`scripts/test/fake-discord.mjs` is the Discord app's local socket and Discord's token
endpoint (`DECKHAND_DISCORD_API_URL`), behaving as real Discord was measured to;
`scripts/smoke-discord.mjs` and `check:discord` point `XDG_RUNTIME_DIR` at a scratch
directory, so a Discord running on the machine is never found.

The checks:

- Root: `npm run smoke`, which includes `smoke-first-run.mjs`: the daemon
  started with no config and two decks, and the starter key it writes.
  Its `smoke-appearance.mjs` drives a session on a device of its own with
  the fake input helper set before anything is imported: a key there sends
  its hotkey, and the real helper would type it into the desktop.
  `smoke-textures.mjs` holds the files in `assets/textures/` to what
  `scripts/make-textures.mjs` draws — to change one, change its numbers there and
  run it — and to having no seam.
  `smoke-values.mjs` does the same as `smoke-appearance.mjs` for sliders and dials, with the fake pactl
  and a fake logind: no test sends a volume or brightness change to the
  machine's own devices.
- `editor/`: `npm test`, and `npm run check:shared`, `check:bridge`, `check:live`,
  `check:hotkey`, `check:icons`, `check:panes`, `check:structure`, `check:navigate`,
  `check:bulk`, `check:forms`, `check:tray`, `check:relaunch`, `check:settings`,
  `check:virtual`, `check:repair`, `check:placing`, `check:add-deck`, `check:placed-touch`,
  `check:frame`, `check:layout`, `check:background`, `check:appearance`, `check:values`,
  `check:value-art`, `check:titlebar`, `check:failures`, `check:backup`, `check:empty`,
  `check:one-deck`, `check:multi-deck`, `check:obs`, `check:vts`, `check:twitch`,
  `check:discord` — real Electron against a test harness for the control socket — and
  `check:test-buses`, which holds that they stay off the desktop's own D-Bus buses.
- **`check:one-deck` runs before every commit touching `editor/` or `src/`**,
  through `scripts/hooks/pre-commit`, once a clone has run `git config
  core.hooksPath scripts/hooks`. With one deck connected the editor must
  show that deck in its frame, with its top bar and Page menu, centred and
  fitted, the zoom bar (a zoom set holding through a resize, scrolling, Fit),
  the plain Device dropdown, and nothing for arranging decks — no padlock,
  dragging or Show in editor, and for a Stream Deck no background — and most
  people have one deck. It checks the working
  tree, so stage everything a change needs. However many files are staged
  with them, a staged `editor/` or `src/` file runs it
  (`scripts/test/pre-commit.test.sh`).
- The installer, each with `bash`: `scripts/test/desktop-entry.test.sh` (the
  desktop entry and icon, against a scratch HOME), `preflight.test.sh`
  (against stub commands), `apparmor-profile.test.sh`, `upgrade.test.sh`
  (against a local origin), `uninstaller.test.sh`, `pipe.test.sh` (the script
  piped into bash, as `curl … | bash` runs it, at a terminal and without one),
  `release-install.test.sh` (a release's download, checksum and unpack, every
  way it can be wrong), `release-glibc.test.sh` (the release build's checks of what
  its binaries need: glibc, and the libraries the helpers are linked to), `release-notes.test.sh` (a release's notes always end with the
  install-or-update line), `install-finish.test.sh` (the last line an install
  prints: about an open editor after an update, not after a first install),
  `udev-trigger.test.sh` (re-applying the rule,
  with uinput loaded and not) and `touch-access.test.sh` (the root pairing
  helper in its test mode: the temporary access granted and dropped on every
  path, the rule it writes, the entries it refuses), and `pre-commit.test.sh`
  (the hook runs the one-deck check whenever `editor/` or `src/` is staged,
  through a stand-in `npm`). `scripts/install.sh check` runs the preflight for real and changes
  nothing.
- A built release: `scripts/test/release-ships.sh <version>` loads it in
  containers of the target distributions, pipes its installer, **installs it
  on this machine**, and runs the suites against that install. The tests come
  from the checkout, with `assets/art/` — reference art `smoke-values` compares
  the generator with, which the package does not carry.

**When a test passes first time, break the code on purpose and check it
fails.** That has caught weak checks many times. **Before a break runner's
failures mean anything, run it on unbroken source and see it pass.** A runner
that cannot resolve the test's imports, or builds the wrong file, prints
nothing and exits non-zero, and "no failures" then reads exactly like a
passing break. A break runner is untested code too: **restore from a copy
of the file and compare checksums**, never by reversing the replacement — a
short replacement reversed lands on its first match anywhere in the file.

For looking rather than checking: `node editor/scripts/screenshot.mjs --out
x.png` renders the editor to a PNG; `node editor/scripts/empty-state.mjs
--state <name>` opens a real editor window in any of the states of "nothing to
show" (`daemon-down`, `never-configured`, `all-unplugged`, `no-layout`,
`deck-unplugged`, and `normal` as the control), against a scratch config,
state directory and socket; `node editor/scripts/demo.mjs` opens it on an
invented setup under its own `HOME` and a private session bus, with a fake OBS
— the README's screenshots come from it: `--view multi` (both decks on the
canvas), `--view obs` (a page of OBS keys) and `--view settings`. Closing the demo's window reopens the editor on the
same state, to see what it remembers across a restart. Ctrl-C to finish either
window.

### Traps in the checks

Each has been hit more than once.

- **A test must never hear this machine's own devices.** The hotplug watch
  runs `udevadm monitor`; on a real one, a laptop's GPU sends `drm` change
  events every few seconds at rest, and a USB device plugged or unplugged
  during a run is an event too — each asked a scan, and failed a check about
  scans by timing alone. `DECKHAND_UDEVADM` names the command, and
  `scripts/test/control-harness.mjs` and `scripts/test/fake-sysfs.mjs` set it
  to `scripts/test/fake-udevadm.mjs`, a monitor that says nothing; a test that
  imports neither and starts the watch sets it itself (`smoke-virtual` does,
  and checks it). `smoke-recovery` alone puts its own `udevadm` on `PATH`, to
  test the monitor's restarts.
- **A slider's key needs its release a moment later.** The settings slider
  saves on key-up, from what the key-down moved it to; both sent in one go,
  the key-up comes before React has drawn the move, and nothing is saved.
  Send them apart, as a hand does (`check:background`'s `pressKey`).
- **Judge a run by its exit code, never by the tail of its output.** Editor
  `npm test` runs several files; the last one printing "all checks passed" can
  hide failures in an earlier one. And **run `tsc` first**: it emits output
  despite type errors, so a green smoke run after a failed `tsc` proves
  nothing.
- **The editor's checks run the daemon from the root `dist/`.** An
  `npm run check:*` in `editor/` builds the editor, not the daemon: after
  changing `src/`, run `npm run build:ts` at the root first, or the check
  drives the old daemon and fails for a reason that is not the code.
- **After a deliberate break, rebuild before the next clean run.** A break
  runner that restores the source leaves `dist/` built from the break. A break
  that fails to build is not a pass either.
- **An `async` function passed to a synchronous `check()` can never fail the
  run.** The helper gets a Promise back and prints PASS; the assertions run
  later, detached. Make the helper `async` and `await` the function, or keep
  the check body synchronous.
- **A hidden check window has no focus, and React listens for `focusout`.**
  `focus()` and `blur()` dispatch nothing there, so a check driving a field's
  "saves when you leave it" path with them tests nothing. Dispatch `focusin`
  and `focusout` instead.
- **Hidden windows deliver no `ResizeObserver` callbacks, never finish lazy
  `<img>` loads, and cache icon URLs.** A check that depends on any of them
  passes or fails for the wrong reason.
- **A window never shown may draw as rarely as once a second, and
  `capturePage()` returns the last frame it drew**, not the page as it is
  now. A picture that loaded after that frame is missing from the capture,
  though the page holds it and its `<img>` reports it complete; whether a
  frame happened to fall between the load and the capture decides the
  result, so the same check can pass one run and fail the next.
  `capture()` in `editor/scripts/lib/drive-editor.mjs` waits for every
  image in the page to be decoded and then two animation frames; capture
  only through it.
- **Editor checks must never touch an installed daemon or the real session
  bus.** They point `DECKHAND_SOCKET`, `DECKHAND_CONFIG_DIR` and
  `DECKHAND_STATE_DIR` at scratch paths. The daemon the control harness
  runs in-process takes its own `DECKHAND_STATE_DIR` — where
  `credentials.json` lives — and gets a scratch one unless the script set
  it. A check window is never shown, on every path that opens one, or it
  takes the desktop's keyboard mid-run. Electron's startup asks the session
  bus for the desktop portal, starting services that outlive the run, and
  the editor asks it for the desktop's own shortcuts — so every check that
  starts the editor runs again on a private bus with no service directories
  before any of its own code (`onPrivateBus` in
  `editor/scripts/lib/drive-editor.mjs`, which `run-electron-check.mjs`
  calls on import).
- **A test daemon on the desktop's own D-Bus buses sees the desktop's
  state.** The daemon follows logind's lock state on the system bus: while
  the session is locked, or is not the active one, a Stream Deck is dark and
  its keys do nothing, and a virtual deck takes no touches. A
  suite that presses a key then passes with the screen unlocked and fails
  if the screen locks during the run. On the session bus the daemon finds
  the desktop's media players and its power management's inhibitions.
  `scripts/test/no-live-buses.mjs`, imported by `fake-decks.mjs`,
  `no-decks.mjs` and `control-harness.mjs`, points an address left unset, or
  naming the desktop's own bus, at a socket that does not exist, and keeps a
  suite's private one; a suite that tests locking gives its daemon a private
  bus with `fake-logind.mjs`. Start a test daemon only through those.
  `smoke-test-buses` holds this for the daemon's suites, `check:test-buses`
  for the editor's.
- **No test connects to OBS's default port, 4455.** A real OBS on the
  machine may be listening there, and the test then talks to it — and
  passes or fails on what that OBS says. Tests use the fake's own port, or
  one taken and let go (`freePort`) for "nothing listening".
- **`inPage` sends a page script as one line**, so a `//` comment in it
  swallows everything after it; the script then "failed to execute" with no
  message. Use `/* */`, or keep comments outside the string. An exception
  thrown by a script that runs is reported with its own message (`no
  <selector>` from a click on nothing); Electron's `executeJavaScript` alone
  gives every one as "Script failed to execute", so the check mode catches it
  in the page first.
- **`until` returns `false` when it times out; it does not throw.** A step
  whose wait timed out goes on, and the run stops at a later step, on its
  consequence. Record what each wait returns, and read the record ("recorded
  so far") from the first `false`, not the step named.
- **`elementFromPoint` finds nothing off-screen.** A pointer drag from a
  library row below the fold of its pane never starts, so "the drop placed
  nothing" passes whether or not the code blocked it. Scroll the row into
  view, and check the press lands on it before trusting the result.
- **Electron's helpers write to its user-data directory for a moment after it
  exits**, so removing a check's scratch directory can meet `ENOTEMPTY`; the
  checks retry the removal.

### Environment traps

- **Never run `npx <tool>` for a tool that should come from the project.**
  Outside a project, or with a typo, `npx` does not fail: it fetches
  whatever package on the registry has that name and runs it. `npx tsc`
  outside the repository fetches the package called `tsc` — not TypeScript
  — and executes its code. Use the project's own binary:
  `./node_modules/.bin/tsc` (or the `npm run` script that wraps it). If
  `npx` is unavoidable, `npx --no-install <tool>` fails rather than fetch
  (`[confirmed]` on npm 11.16.0) — **but only if `~/.npm/_npx` does not
  already hold a package of that name**: one fetched before runs without
  asking. Clear `~/.npm/_npx` after any accidental fetch. `npx --no tool
  --flag` is no substitute: on npm 11 it answered `--version` with npm's own.

- **A shell inside VS Code has `ELECTRON_RUN_AS_NODE=1`**, which makes the
  Electron binary plain Node with no `BrowserWindow`. `npm start` and
  `editor/scripts/lib/run-electron-check.mjs` clear it; any new way of
  launching Electron must too.
- **On a machine that restricts user namespaces, a green editor check says
  nothing about whether the editor starts there.** Ubuntu 24.04 and later set
  `kernel.apparmor_restrict_unprivileged_userns = 1`, and Electron aborts
  without a namespace (`FATAL:setuid_sandbox_host.cc:166`). **But a shell
  inside VS Code carries VS Code's AppArmor profile, which grants one** — so
  `npm start` and every `check:*` pass there while the same command from a
  plain terminal, or from the user manager, fails. Check
  `/proc/<pid>/attr/current` before believing any Electron launch on such a
  machine, or run it through `systemd-run --user --wait --collect --pipe` for
  an unconfined one. The installed editor is covered by
  `apparmor/deckhand-editor`; the checkout's `editor/node_modules/electron`
  deliberately is not, so development on such a machine does not work and is
  not meant to.
- **Never pipe the daemon's output into `head`** (or anything that exits
  early). When the reader goes away, the next `console.log` throws `EPIPE`,
  the `uncaughtException` handler in `src/index.ts` logs it to the same broken
  pipe, and it recurses: 100% of a core, and `SIGTERM` will not stop it
  because `shutdown()` starts with a `console.log`. It looks exactly like a
  spin bug in the daemon and is not one. Redirect to a file and read that.
  Under systemd stdout is the journal, so the installed service cannot hit it.
- **`grep -q` at the end of a pipe under `pipefail` can read as "not found".**
  `grep` exits at its first match, the writer dies of SIGPIPE, and the
  pipeline fails. Capture the output first, then search it (the install
  script's libusb check was bitten by exactly this).
- **A service a private bus starts takes the bus's environment, not its
  caller's.** Start `dbus-daemon` after setting a scratch `XDG_CONFIG_HOME`
  and `XDG_RUNTIME_DIR`, never before: set after, `dconf`'s service, started
  by the test's own bus, wrote to the desktop's real database while the test
  read the scratch one. Read the bus's `/proc/<pid>/environ` before the first
  write, and compare the real file's time as well as its bytes: a write that
  ends where it began leaves the same bytes.
- **A headless KWin on your normal session bus, or under
  `dbus-run-session`, starts the desktop's portals, and they attach to the
  real display.** Run it on a `dbus-daemon` with no service directories, as
  `scripts/smoke-panel.mjs` does, and wait for KWin's process group to exit
  before cleaning up. **A `dbus-daemon` socket path has a length limit**: a
  `unix:dir=` deep in a scratch directory can be too long; use `mktemp -d`
  under `/tmp`.
- **A log a test reads while it is written can end in half a line.** One
  with pictures in it is long enough for that to happen every few runs: read up
  to the last newline.
- **`tsc --noEmit` builds nothing.** A test run after it drives the old
  `dist/`; run `npm run build:ts`, then the test.
- **The editor's renderer compiles `src/control/protocol.ts`**, so that file
  must import nothing that uses Node's types.
- **The developer install copies what it builds into a staging directory**,
  and every suite runs from the checkout, so a new source file the install
  leaves behind passes every test. After adding a file the install builds,
  run `scripts/install.sh update` (committed first).

### Style

Boring and legible beats clever: one person maintains this, long after the
change that wrote it. Prefer explicit over concise. Keep human-readable key
names in `src/keymap.ts`, so the C helper never has to change.

**Adding an action type:** write an object with `execute` and/or `describe`,
add it to the registry in `src/actions/index.ts`, and give it a form in the
editor. `describe` is what makes a key refresh while it is visible — the
clock, now-playing and the active-output highlight all use it — and identical
output is never written to the device. A face that changes only when
something announces it (its service's state, the key's own) sets
`redraw: 'events'` and is redrawn only then, never on the clock; its service
must invalidate its type in `src/index.ts` when it changes.
