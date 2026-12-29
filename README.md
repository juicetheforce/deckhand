<p align="center">
  <img src="assets/logo/png/apps/256.png" alt="Deckhand logo" width="128" height="128">
</p>

# Deckhand

Stream Deck software for Linux. A small background service drives the decks,
and an editor lets you set them up: hotkeys, opening apps, audio device
switching, a soundboard, media controls, OBS Studio, VTube Studio, Twitch,
Discord, pages and profiles.

I built it for my own decks, because the software I was using kept breaking.
It's one person's project, used every day.

![A touchscreen laid out by hand: sliders, dials, round and hexagonal buttons over a background image](assets/screenshots/touchscreen.png)

## New in 0.13

A touchscreen used as a deck can now be laid out however you like, and every
deck gets a few new ways to look the way you want.

- **Lay out a touchscreen by hand.** Each page of a virtual deck is either a
  fixed grid, like a Stream Deck, or a layout of your own: buttons anywhere, at
  any size, as rounded rectangles, circles or hexagons, overlapping if you
  like. **Edit layout** has a grid, snapping, and tools to align and space
  several buttons at once, and the touchscreen shows the layout as you build
  it. Save a layout as a template to start other pages from.
- **Sliders and dials.** Drag a finger to set the volume of any output or
  input, a deck's brightness, or one person's volume in a Discord call. The
  level is drawn in a colour you choose, and follows changes made anywhere
  else, such as your desktop's own volume control. Their art can be your own
  images, layer by layer.
- **A background for every page** of a virtual deck: a colour, a texture — carbon
  fibre, brushed aluminium, brushed dark or your own — or an image, and an opacity, so below 100% what is behind the deck on that screen shows
  through.
- **Every page of a virtual deck has its own layout**, so one page can be a
  big grid of small keys and the next a few large buttons.
- **For every deck, Stream Decks included**: a colour for each key and a
  default for all of them, the font of every label, and how large each key's
  icon is drawn. With nothing changed, keys look as they did.
- **Touch feedback**: a button on a touchscreen shows it was pressed, and a
  slider or dial lights up while you hold it. On by default; one switch turns
  it off.
- **The editor shows every deck in its own frame**, with its page and, for a
  virtual deck, its layout and background controls on the frame itself.

**Updating from 0.12 or earlier:** the editor converts your config to the new
format the first time it opens it. After that, an older Deckhand can't use it
properly, so going back means putting back the copy from before the update:
every change keeps the file it replaced in `~/.local/state/deckhand/backups/`,
the newest 20. Virtual decks' brightness levels below 100 now look
brighter than before, closer to how a Stream Deck dims.

![Edit layout on a touchscreen, with a hexagonal button selected](assets/screenshots/edit-layout.png)

## How it's different

- **The daemon and the editor are separate programs.** The daemon drives the
  decks and sends the keys. The editor only writes a config file. A slow,
  closed or crashed editor can't delay a key press.
- **It does nothing when nothing is happening.** It waits for key presses,
  devices, players, OBS, VTube Studio and Discord rather than checking on
  them. On my
  laptop, with music playing and live keys on screen, it idles at about 1% of
  one CPU core. The one exception is a linked Twitch account: Twitch requires
  apps to check their link once an hour, so Deckhand does, and only then.
- **It's native, not a Flatpak.** It needs a udev rule, `/dev/uinput` and your
  audio and media services, which is what a sandbox exists to withhold. Keys
  come from its own virtual keyboard at the kernel's input layer, so games see
  them like a real keyboard's, games under Wine included. No permission
  prompts, and no portal to break when the desktop updates.
- **One press switches every deck.** A profile covers all your decks at once:
  one key takes the whole desk from work to a game.
- **Icons are just files on disk.** Point a key at any image. Nothing is
  copied or imported; edit the file and the key updates. A key without an
  icon draws a built-in one for its action, as large as you like (Settings ›
  General › Icon size), and every key can scale its own icon. A key that shows a state — muted, live, playing —
  takes a default icon of yours and one for that state. A label can stack its words on more than
  one line, in any font you have installed, and any key can have its own colour.

## How it treats your hardware

- **Decks are known by serial number**, not by USB port. Move a deck to
  another port and its layouts go with it.
- **Any Stream Deck should work.** The key count, layout and each key's
  screen size come from the device, not from a list in Deckhand, and keys
  without a screen (a Pedal's, a Neo's two touch keys) are treated as plain
  buttons. I use an XL and an Original V2 side by side. Every other model is
  checked only against the Stream Deck library's own description of it: the
  Studio, Neo and Pedal haven't been tested on real hardware.
- **They lock with your screen**, on a desktop that says when it is locked, as KDE
  Plasma and GNOME do. While it is, every Stream Deck is dark
  and its keys do nothing. Unlock, and they are back as they were. In Settings you
  can have them stay lit; their keys still do nothing. Your desktop may see a press
  on a deck all the same: at GNOME's lock screen,
  one on an Original V2 brings up the password prompt, with nothing typed.
  A **Sleep all decks** key dims them all, or turns them off, until
  the next press. They can also dim, then sleep, after your desktop has been idle
  for a while, if you set that up in Settings; a playing video or a game keeps
  them lit. That part needs a desktop that offers it, which KDE Plasma does.
- **Several decks in one editor.** With more than one plugged in, show them
  side by side and arrange them to match your desk. Drag a key onto another
  deck to copy it there.
- **Unplugging a deck loses nothing.** Its layouts stay in the config, and
  when you plug it back in it comes back on the active profile's start page.
  Any key it was holding down is released when it goes.

With one deck, the editor is just that deck:

![The editor with one Stream Deck XL, a key selected](assets/screenshots/one-deck.png)

![Two Stream Decks and a touchscreen shown together in the editor](assets/screenshots/multi-deck.png)

## Virtual decks

**On any screen**, a virtual deck is a panel you put where you like and press with the
mouse: **Settings › Decks › Add a virtual deck…**, then draw it on the screen or set its
rows, columns and key size. It floats over your windows without taking the keyboard from
them. Add as many as you want, and move them with **Reposition…**. Each can have its own
**frame**: a border, rounded corners, a shadow, its name along the top. One in the way goes
with a right-click on it, **Turn off**. It needs a desktop that
can place one: KDE Plasma and most others on Wayland, not GNOME yet.

**A touchscreen can be a deck too**: a small touch monitor beside your keyboard,
say. Deckhand fills the screen with a grid of keys that work like a Stream
Deck's: the same actions, pages and profiles, press and hold, several fingers
at once. No Elgato hardware is needed. It has been tested on my 10.3-inch USB
touch panel.

- **Set it up in the editor**, in **Settings › Decks › Add a virtual
  deck…**: choose A touchscreen and its screen, tap it so Deckhand knows which touchscreen is
  its own, and choose a grid size for its pages: Small, Medium, Large, or your
  own rows and columns. Pairing asks for your password once, and leaves Deckhand access to
  that one touchscreen and no other ([why](SECURITY.md#device-access)). Edit its keys like any deck's. Nothing is ever edited on the
  touchscreen itself, so a stray touch can't change anything.
- **Its touches go only to Deckhand.** Deckhand reads the touchscreen
  directly, so a touch on the panel never moves the pointer or clicks a
  window, and on KDE Plasma and GNOME the panel never takes keyboard focus from
  the window you're typing in.
- **Touches do nothing while your screen is locked**, or while another
  user's session is the active one. Anything held is let go when the lock
  comes on. If Deckhand can't tell whether the session is locked, it ignores
  touches.
- **Touches do nothing while the deck's screen is off**, whether it blanked by
  itself or you turned it off in your display settings. A touch doesn't wake a
  blanked screen either: the mouse and the keyboard do. When the screen comes back,
  wait until you can see the keys: some screens take several seconds, and a touch
  before then presses the key under it.
- **A screen is known by its own identity**, not the port it's plugged into,
  and its touchscreen by its serial number. Two identical screens are told
  apart by their ports. A touchscreen with no serial number is remembered by
  its USB port, so if you move its USB cable, tap it again (**Tap again** in
  Settings). The same after importing a configuration made on another
  computer: the layouts come across, and the deck asks to be paired here.
- **Each page can have its own grid.** New pages start at the size you chose
  for the screen, or at the grid you pick, and **Change layout…**, in the
  deck's top bar, gives one page a different grid.
- **Or lay a page out by hand.** A page started from **Blank**, or from a
  template you saved, is a custom layout: **Edit layout**, in the deck's top
  bar, lets you place buttons anywhere on the screen at any size, as rectangles
  with square to fully rounded corners, circles or hexagons, overlapping if you
  like, with a grid, snapping, and tools to align and space several at once.
  The touchscreen shows the layout as you build it, and a touch goes to the
  button's real shape. A layout can be saved as a template, offered for new
  pages on any touchscreen and scaled to fit it.
- **Sliders and dials** go on a laid-out page beside its buttons. A slider is
  upright or sideways, moved by dragging, or by jumping to where you touch; a
  dial turns as you drag around it. They set the volume of any output or
  input (or whichever is the default), a deck's brightness, or one person's
  volume in a Discord call, and show the level as it is, whoever changed it.
  Each is built from layers you can replace with your own images
  ([how](REFERENCE.md#sliders-and-dials-their-layers)); the level itself is
  always drawn by Deckhand, in a colour you pick, so your art can't hide it.

![A dial selected in the editor, set to a headset's volume](assets/screenshots/dial.png)

- **Touch feedback**: a pressed button is drawn pressed, and a slider or dial
  lights up while held. One switch in Settings › General turns it off.
- **Every page has its own background**: a colour, a texture or an image filling the screen,
  fitted inside it or repeated, and an opacity. Carbon fibre, brushed aluminium and
  brushed dark are built in, and you can add textures of your own. Below 100% the screen is see-through,
  so whatever is behind the deck on that screen shows between the buttons, and
  can't be touched there; the buttons themselves always stay solid. A new page
  starts black.
- **Brightness keys and sliders work on it.** Its keys are drawn darker, so
  your monitor's own backlight stays where it is. A Brightness key can adjust this deck or any
  other, and Sleep all decks dims it too, background included, so a
  see-through deck goes dark rather than clear. Turned off, it draws pure black, but
  an LCD's backlight still shows faintly. It doesn't sleep on a lock, since the
  lock screen and your monitor's power saving already cover it.
- **Turn it off when you want the screen back**, for a screen that also
  shows widgets. A **Virtual deck on/off** key, on a Stream Deck or another
  virtual deck, hides the panel and gives its screen and touchscreen back to
  the desktop; pressed again, the panel comes back where it was. Settings ›
  Decks has the same, and so does `deckhand virtual off` and `on`. It stays
  off until you turn it on, restarts included, and turning it on asks for
  no password. While it's off, your desktop decides where the touchscreen's
  touches go: on KDE Plasma, set **System Settings › Touchscreen › Target
  display** to that screen, or they may land on another. GNOME has no such
  page, so there Deckhand sets it when you pair the touchscreen.

A touch monitor is a real monitor, so it uses one of the few displays your
graphics card can drive at once, and as a deck it is covered whole.

## Soundboard

**Play sound** keys play a sound file (WAV, MP3, Ogg or FLAC) from wherever
it is on disk, through any output Deckhand lists or the system default, at
the key's own volume. Each key chooses what a press does, as Elgato's
soundboard does: **Play/Stop**, **Play/Restart**, **Play/Overlap**,
**Loop/Stop**, or **Hold to play**, which plays only while the key is held.
The key shows when its sound is playing or looping. **Stop all sounds**
stops everything Deckhand is playing.

You choose the file the way you choose an icon: browse your folders, use the
same bookmarks, filter, and press ▶ to hear a clip before choosing it. The
key keeps the file's path; nothing is copied, and if the file is moved or
deleted, the key is marked when you press it.

It plays through `pw-play`, or `paplay` where that is missing, which
comes with the `pactl` Deckhand already needs. Playing into your
microphone or your stream is not built in; a virtual output you have made
yourself is listed with the others.

## OBS Studio

Keys for OBS: go live, record, pause a recording, switch scenes, mute one of
OBS's audio inputs, and show or hide a source. Each key shows what OBS is
doing, whoever did it: start a recording from OBS's own window and the Record
key turns red.

- **Stream starts on a press and stops only on a one-second hold.** A quick
  press while you're live does nothing but mark the key, so a stray tap can't
  end a stream.
- **Scenes, inputs and sources are picked from OBS's own lists**, never
  typed, so OBS needs to be running while you set those keys up.
- **Your own icons, for each state.** In the Icon tab, a Stream key has a
  default icon and one for while live; Record, Pause, Scene, Mute and
  Show/hide source keys have theirs. Set only the live one and the default
  stays the built-in, so you can always tell whether you're live.
  Reconnecting and paused always show their built-in warning.
- **Deckhand talks to OBS only while a deck shows an OBS key.** Start OBS
  after Deckhand and the keys catch up within a minute, or at once when you
  press one.
- **When the fix is yours to make**, such as starting OBS, or holding Stream
  to stop it, a desktop notification says so, each time you press the key;
  pressing it again within a few seconds counts on the same notification
  instead of adding another. They can be turned off in Settings.

![A page of OBS keys on two decks](assets/screenshots/obs.png)

To set it up:

1. In OBS, open **Tools › WebSocket Server Settings** and tick **Enable
   WebSocket server**. It's off by default, and that's the most common
   reason OBS keys do nothing. **Show Connect Info** there has the port and
   password.
2. In Deckhand's editor, open **Settings › Integrations › OBS Studio**, enter
   the password, and press **Test connection**. It says what's wrong if
   anything is: OBS not running, its server off, or the password. Then
   **Save**.

**Use a strong password for OBS.** Its WebSocket server listens on every
network interface, not just this computer, and the password is the only thing
protecting it. Deckhand keeps the password in a file only you can read, never
in its configuration, exports or backups ([SECURITY.md](SECURITY.md)).

OBS can't pause a recording that shares the stream's encoder, which is OBS's
default (Settings › Output › Recording Quality "Same as stream"). Choose any
other quality there to use the Pause recording key.

## VTube Studio

Keys for VTube Studio: trigger one of a model's hotkeys, turn an expression
on or off, and load a model. The Model key is lit while its model is
loaded, and a Toggle expression key while its expression is on, whether
you changed it from the deck or from VTube Studio. VTube Studio runs on
Linux through Steam's Proton, which is how it was tested.

- **Built around the model you're using.** Most VTubers have one main
  model, sometimes a second, and Deckhand plans for that. Keys for another
  model work once that model is loaded; until then a press is marked and
  says which model it needs. The expression picker lists the loaded model's
  expressions, so load a model to set up its expression keys.
- **Trigger hotkey or Toggle expression.** Trigger hotkey runs a hotkey
  exactly as it's set up in VTube Studio: its fade, its sounds, an auto-off.
  Toggle expression just turns an expression on or off, and the key shows
  whether it's on. For a plain on/off with the state on the key, use Toggle
  expression; to keep what the hotkey adds, use Trigger hotkey.
- **Models, hotkeys and expressions are picked from VTube Studio's own
  lists**, so it needs to be running while you set those keys up.
  Expressions are listed by file and by the hotkey that uses them:
  "EyesLove (Heart Eyes)".
- **Deckhand talks to VTube Studio only while a deck shows one of its
  keys**, as with OBS.
- **Pressing a Model key for the model already loaded does nothing.** VTube
  Studio would reload it, and your avatar would vanish from the stream for a
  moment.

To set it up:

1. In VTube Studio's settings, turn on **Allow Plugin API access**. The port
   it shows is 8001 unless you changed it.
2. In Deckhand's editor, open **Settings › Integrations › VTube Studio** and
   press **Connect**. VTube Studio shows a window asking whether to allow
   Deckhand; it may open behind other windows. Allow it. Deckhand asks only
   when you press Connect, never by itself, so that window can't appear in
   the middle of a stream.

VTube Studio's API listens on every IPv4 network interface, not just this
computer, and the access it gave Deckhand is the only thing protecting it.
Deckhand keeps that in the same file only you can read as the OBS password
([SECURITY.md](SECURITY.md)).

## Twitch

Keys for your Twitch channel: add a stream marker, make a clip, send a chat
message, and set your title and category. They act as your own account, on
your own channel, only when you press them.

- **Linking takes a code, not a developer account.** Deckhand is registered
  with Twitch once, for everyone, so there's no app to create and no secret
  to paste in.
- **Markers and clips need you to be live.** Press one while you're offline
  and the key is marked, with a notification saying to go live.
- **Stream info sets the title, the category, or both**, leaving the other
  as it is: what you change when you switch games. The category is picked
  from Twitch's own search, never typed.
- **Chat messages work live or not**, up to Twitch's 500 characters.

To set it up, open **Settings › Integrations › Twitch** in the editor and
press **Link Twitch account**. It shows a code; enter it at
twitch.tv/activate, in any browser, and approve "Deckhand App". The link
asks only for what the keys need: your title, category and markers, clips,
and chat messages.

The link renews itself while Deckhand runs. If Deckhand doesn't run for 30
days, Twitch ends it, and you link again. The tokens stay on your computer,
in the same file only you can read as the OBS password, and go only to
Twitch ([SECURITY.md](SECURITY.md), [PRIVACY.md](PRIVACY.md)). **Remove** in
Settings ends the link at Twitch too.

## Discord

Keys for the Discord app: mute, deafen, switch between push-to-talk and
voice activity, join and leave a voice channel, and make one person louder or
quieter for you. Mute, Deafen and Input mode show Discord's own state.

- **You make your own Discord application, once.** Discord doesn't let one
  registration serve everyone, so setup is three steps in Discord's
  Developer Portal, then **Connect** in **Settings › Integrations › Discord**
  ([how](REFERENCE.md#discord)). No secret anywhere.
- **Channels and people are picked from Discord's own lists**, never typed.
- **Discord can be slow to answer.** Starting Discord, or switching to a
  profile with Discord keys, can take a few seconds before the keys respond;
  until then they show they're connecting.
- **The official app only**: the Flathub Flatpak, or a package of Discord
  itself. Not Vesktop, and not the Snap, which Ubuntu's App Center
  installs: on Ubuntu, use the Flathub Flatpak.

The tokens stay on your computer, in the same file only you can read as the
OBS password ([SECURITY.md](SECURITY.md), [PRIVACY.md](PRIVACY.md)).
**Remove** in Settings revokes them at Discord too.

## Screenshots

Setting up a hotkey:

![The key inspector, recording a hotkey](assets/screenshots/hotkey.png)

Choosing an icon from a folder of your own:

![The icon picker, open on a bookmarked folder](assets/screenshots/icon-picker.png)

Settings, with each integration's status in the sidebar:

![The settings window](assets/screenshots/settings.png)

## Install

One line, as your normal user:

```bash
curl -fsSL https://github.com/juicetheforce/deckhand/releases/latest/download/install.sh | bash
```

It downloads a prebuilt release (about 130 MB) and installs it for your user
only. Nothing is compiled on your machine, and it brings its own Node.js. You
need an x86_64 machine with glibc 2.28 or newer, a desktop session with
systemd, `pactl` for the audio keys, and GLib's `gio` for keys that open an
app. The installer checks first, names anything missing, and offers the
command to install it.

The download is checked against the release's `SHA256SUMS`. That catches a
corrupted or cut-short download, and that is all it does: the checksums come
from the same GitHub release as the download, so they don't prove who made it.

`sudo` is asked for once, to add a udev rule that gives you access to the
decks and the small helper that pairs a touchscreen, and on Ubuntu once more
for an AppArmor profile the editor needs. Then open **Deckhand** from your application menu.

To update, run the same line again; an **Update** pill appears in the editor
when a newer release is out, with the line to copy. From v0.14.0 on, an editor
left open shows **Relaunch** once the update is in; one left in the tray
restarts itself the next time you open it. To remove it: `deckhand-uninstall`.

I use it every day on Fedora 44 and 45 (KDE Plasma), and it has run on Ubuntu
26.04 (GNOME). Each release is checked to load on AlmaLinux 8, Debian 11 and
12, Ubuntu 22.04 to 26.04, Fedora 44 and 45, and Arch before it is published. To build it
from source instead, see [the developer install](REFERENCE.md#developer-install).

## What it doesn't do, and why

- **Switch profiles by itself when you change windows.** That needs a
  different backend for every desktop. Switch with a key, from the editor,
  or with `deckhand profile <name>` in a game's launch script.
- **Run as a Flatpak**, for the reasons above.
- **Use ydotool or the desktop portals.** It has its own virtual keyboard.
- **Plugins, a store, telemetry, or an account with Deckhand.** None of them.
  Twitch keys sign in to your own Twitch account, only if you link it, and
  Discord keys to the Discord app on your computer, only if you connect
  it; the tokens stay on your computer.

And what it doesn't do well yet:

- **Replacing a deck.** A new deck starts blank, even the same model, because
  layouts belong to a serial number. Moving them over means editing the
  serial in the config file ([how](REFERENCE.md#using-it)).
- **A Stream Deck+'s dials and touch strip, and the Neo's info bar** are
  ignored. (Sliders and dials exist only on virtual decks.)
- **x86_64 only.** On other machines, install from source.
- **Typed text assumes a US keyboard layout.**
- **Audio devices with non-English names** show their system name instead,
  because `pactl` doesn't report the description. They still work.
- **A Run command key never shows that it failed.** It starts the program
  and moves on, so a mistyped command just does nothing.
- **OBS's studio mode is ignored.** A Scene key switches what's on air
  directly, not the preview.
- **OBS sources inside a group** can't be chosen for a Show/hide source key.
- **Renaming a scene, input or source in OBS** breaks the keys that use it
  until you choose it again in the editor. The key is marked, and says which
  name is missing.
- **On VTube Studio's stable version, an expression changed without a
  hotkey** (by another plugin, say) isn't seen until the next model load or
  expression hotkey, so a Toggle expression key can show the wrong state
  until then. Changes made from VTube Studio's own window go through the
  model's hotkeys and are seen. Its beta has an event for every expression
  change, which Deckhand uses when it's there.
- **Virtual decks need Wayland**, and have been tried on KDE Plasma and on
  Ubuntu's GNOME. On GNOME they are shown through Xwayland, which it brings.
  Without that, a touchscreen deck is a fullscreen window, which takes the
  keyboard each time it appears and shows in the window list, and no deck can
  be placed on a screen. An X11 desktop isn't supported.
- **A touch on a virtual deck just after its screen wakes**, before you can see
  the keys, presses the key under it.
- **A rotated touchscreen** hasn't been tried.
- **Twitch keys act on your own channel only**, not one you moderate.
- **Discord keys need the official Discord app.** Vesktop and other
  third-party clients aren't supported.
- **Discord installed as a Snap isn't found.** It's what Ubuntu's App
  Center installs; Deckhand says Discord isn't running. Use the Flathub
  Flatpak instead.
- **A Twitch clip that fails after the press** isn't reported. Twitch
  accepts the press and makes the clip in the background; Deckhand doesn't
  keep asking whether it worked.

## Things I'd like to add

I build what I use, so this list changes, and nothing on it is a promise. If
you use Deckhand and something here matters to you, say so in an issue.
That's what shapes it.

- Timer keys.
- Volume keys for individual devices. Sliders and dials can already set any
  device's volume; a Volume key still nudges the default output.
- Window actions on KDE Plasma.
- A Stream Deck+'s dials and touch strip, if I ever have one to test on.
- A live level meter inside a slider.
- Sharing a virtual deck's panel: exporting one, and importing it on another
  screen.
- More OBS keys (replay buffer, virtual camera, studio mode) when someone
  asks for them.
- More Twitch keys (raids, ads, chat modes) when someone asks for them.

## More

- [REFERENCE.md](REFERENCE.md): the config format, every action, the
  `deckhand` command, the control socket, troubleshooting and development.
- [ARCHITECTURE.md](ARCHITECTURE.md): why it's built the way it is.
- [SECURITY.md](SECURITY.md): reporting a security problem privately, and
  where the OBS password, VTube Studio's access and the Twitch link are kept.
- [PRIVACY.md](PRIVACY.md): what Deckhand sends, to whom, and when — nothing
  to its developers.

Bug reports are welcome as issues: include the version from the editor's
**Settings › About**. I answer them when I can; feature requests are weighed
against what I use.

Licensed under the GNU General Public License, version 3 or later:
[LICENSE](LICENSE).
