// A placed deck's frame in the editor (boards 31a, 31b, 31e, 32a, 32e), in the
// real editor, with the real virtual driver and sessions on stand-in helpers:
// real Electron, a fake daemon on a scratch socket.
//
// - The deck is drawn in its card as it is on its screen — the padding, the
//   border, the corners, the strip with its name — at its own size, and the
//   picture is the one the deck draws: six frames compared pixel by pixel.
// - Frame, one icon on a placed deck's header and on no other, opens one panel with
//   its settings in order; the options of what is not shown go away.
// - Every change is saved at once, a slider's when it is let go, the deck in the
//   editor following it meanwhile; what a deck has anyway is not stored.
// - The name's letters are light or dark as the deck says they are on it.
// - Hide empty keys: undrawn on the deck, dashed in the editor.
// - A deck narrower than its header has the compact one, is centred under it,
//   and its card is as wide as that needs and no wider.
//
// Usage: npm run check:frame   (builds first)
//        DECKHAND_CHECK_SHOTS=<dir> keeps the pictures compared.

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { capture, inPage, onPrivateBus, startEditor as startEditorAt, until } from './lib/drive-editor.mjs';

await onPrivateBus('DECKHAND_FRAME_PRIVATE_BUS');

const editorRoot = path.join(import.meta.dirname, '..');
const repoRoot = path.join(editorRoot, '..');
const sharp = createRequire(path.join(repoRoot, 'package.json'))('sharp');
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'dh-frame-'));
const shots = process.env.DECKHAND_CHECK_SHOTS ?? scratch;
await fs.mkdir(shots, { recursive: true });
const configDir = path.join(scratch, 'config');
const panelLog = path.join(scratch, 'panel.log');
await fs.mkdir(configDir);

const { edid, fakeSysfs } = await import(pathToFileURL(path.join(repoRoot, 'scripts/test/fake-sysfs.mjs')).href);
const sysfs = fakeSysfs(scratch);
await sysfs.plug('eDP-1', 'connected', edid({ maker: 'BOE', product: '0d79', name: 'NE160', widthMm: 345, heightMm: 215 }), ['2560x1600']);

Object.assign(process.env, {
  DECKHAND_CONFIG_DIR: configDir,
  DECKHAND_INPUT_BIN: path.join(repoRoot, 'scripts/test/fake-input-helper.mjs'),
  DECKHAND_DRM_DIR: sysfs.drm,
  DECKHAND_INPUT_DIR: sysfs.input,
  DECKHAND_UDEV_DATA_DIR: sysfs.udev,
  DECKHAND_DEV_INPUT_DIR: sysfs.dev,
  DECKHAND_PANEL_BIN: path.join(repoRoot, 'scripts/test/fake-panel.mjs'),
  FAKE_PANEL_LOG: panelLog,
  FAKE_PANEL_RGBA_MAX: '200000',
  DBUS_SYSTEM_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
});
const { startFakeLogind } = await import(pathToFileURL(path.join(repoRoot, 'scripts/test/fake-logind.mjs')).href);
const logind = await startFakeLogind(process.env.DBUS_SESSION_BUS_ADDRESS);
const { startDaemon, reloadLikeTheDaemon, sleep } = await import(pathToFileURL(path.join(repoRoot, 'scripts/test/control-harness.mjs')).href);
const { createVirtualDriver } = await import(pathToFileURL(path.join(repoRoot, 'dist/drivers/virtual.js')).href);
const { composeBox } = await import(pathToFileURL(path.join(repoRoot, 'dist/drivers/panel-compose.js')).href);
const electronPath = (await import('electron')).default;

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (err) {
    failures++;
    console.log(`FAIL  ${name}\n      ${err.message.split('\n').join('\n      ')}`);
  }
}

// ---- an invented setup: a bar and a small deck, and six more to be looked at side by side ----
const BAR = 'deck-bar';
const SMALL = 'deck-small';
const grid = (columns, rows) => ({ size: { width: columns * 82 - 10, height: rows * 82 - 10 }, preset: 'custom', controls: Array.from({ length: columns * rows }, (_, i) => ({ id: `k${i + 1}`, x: (i % columns) * 82, y: Math.floor(i / columns) * 82, w: 72, h: 72 })) });
// Bright at the left and dark at the right, so a wrong place or size shows.
const photo = path.join(scratch, 'photo.png');
await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="260"><defs><linearGradient id="a"><stop offset="0" stop-color="#ffe9c0"/><stop offset="1" stop-color="#20304a"/></linearGradient></defs><rect width="600" height="260" fill="url(#a)"/><circle cx="300" cy="130" r="90" fill="#c05040"/></svg>')).png().toFile(photo);
const deckOf = (name, panel, corner, frame) => ({ name, virtual: { output: 'eDP-1', panel, place: { screen: 'BOE-0d79', screenName: 'Built-in screen', corner, offset: { x: 24, y: 24 }, size: panel.size }, ...(frame ? { frame } : {}) } });
const layoutOf = (panel, buttons, background) => ({ startPage: 'one', pages: { one: { name: 'One', panel, buttons, ...(background ? { background } : {}) }, two: { name: 'Two', panel: { size: panel.size, preset: 'free', controls: [{ id: 'c1', x: 4, y: 4, w: 60, h: 60, shape: 'round' }] }, buttons: {} } } });
/** Each with its first key filled, its second with nothing on it and its third filled. */
const KEYS = { k1: { background: '#7a2030', action: { type: 'hotkey', keys: 'a' } }, k3: { background: '#205a40', label: 'Three', action: { type: 'page', to: 'two' } } };
const LOOKS = {
  plain: [undefined, undefined],
  named: [{ name: { logo: true } }, undefined],
  metal: [{ border: { width: 5, color: '#5b6ee8' }, radius: 26, padding: 16, name: { align: 'center' } }, { texture: 'builtin:brushed-aluminium' }],
  photo: [{ border: null, radius: 0, name: { logo: true } }, { image: photo }],
  hidden: [{ hideEmpty: true, shadow: false }, { color: '#203040' }],
  wide: [{ padding: 36, radius: 48, shadow: false }, { texture: 'builtin:carbon-fibre' }],
};
const looks = Object.entries(LOOKS);
const CONFIG = {
  version: 2,
  decks: { [BAR]: deckOf('Media bar', grid(7, 2), 'bottom-right'), [SMALL]: deckOf('Transport', grid(3, 1), 'top-left'), ...Object.fromEntries(looks.map(([key, [frame]]) => [key, deckOf(key, grid(3, 1), 'top-right', frame)])) },
  profiles: { default: { name: 'Default', layouts: { [BAR]: layoutOf(grid(7, 2), { ...KEYS, k12: { background: '#3050a0', action: { type: 'hotkey', keys: 'b' } } }), [SMALL]: layoutOf(grid(3, 1), KEYS), ...Object.fromEntries(looks.map(([key, [, background]]) => [key, layoutOf(grid(3, 1), KEYS, background)])) } } },
  startProfile: 'default',
};
const configFile = path.join(configDir, 'config.json');
await fs.writeFile(configFile, JSON.stringify(CONFIG, null, 2) + '\n');
const onDisk = async () => JSON.parse(await fs.readFile(configFile, 'utf8'));
const virtualOf = async (key) => (await onDisk()).decks[key].virtual;

const daemon = await startDaemon(scratch, CONFIG, {});
const driver = createVirtualDriver(() => daemon.state.config);
daemon.deps.virtual = driver;
const devices = new Map();
let scanning = Promise.resolve();
const scan = () =>
  (scanning = scanning.then(async () => {
    for (const entry of await driver.list()) {
      if (daemon.sessions.has(entry.id)) continue;
      const device = await entry.open();
      if (!device) continue;
      devices.set(entry.id, device);
      await daemon.attachDevice(entry.id, device);
    }
    daemon.events.state();
  }));
const stopWatching = await reloadLikeTheDaemon(daemon, { onReload: () => void scan() });
await scan();

const env = { ...process.env, DECKHAND_EDITOR_CHECK: 'tray', DECKHAND_STATE_DIR: path.join(scratch, 'state'), DECKHAND_SOCKET: daemon.socket, DECKHAND_BUILTIN_ICONS: path.join(repoRoot, 'assets', 'icons') };
delete env.ELECTRON_RUN_AS_NODE;
/** The editor, opened on these decks, each where it is said to be. */
async function open(shown, positions = {}) {
  const userData = path.join(env.DECKHAND_STATE_DIR, 'editor');
  await fs.rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await fs.mkdir(userData, { recursive: true });
  await fs.writeFile(path.join(userData, 'preferences.json'), JSON.stringify({ defaultDeck: shown[0], shownDecks: shown, deckPositions: positions }));
  const editor = startEditorAt(electronPath, editorRoot, env);
  await until(() => editor.reports.some((x) => x.event === 'ready'), 30_000);
  await until(() => inPage(editor, 'editor', `document.querySelector('.toolbar .pill-connected') !== null && document.querySelectorAll('[data-placed-deck]').length === ${shown.length}`));
  await sleep(400);
  return editor;
}
const closeEditor = async (editor) => {
  editor.child.kill();
  if (!(await until(() => editor.exited, 5000))) editor.child.kill('SIGKILL');
  await until(() => editor.exited, 5000);
};
/** Where everything of a deck is, in its own units, from the deck's corner: the canvas's zoom taken out. */
const drawn = (editor, key) =>
  inPage(editor, 'editor', `(() => {
    const card = document.querySelector('[data-deck-panel="${key}"]');
    const deck = card.querySelector('[data-placed-deck]');
    const zoom = Number(document.querySelector('.canvas').dataset.zoom);
    const o = deck.getBoundingClientRect();
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return [r.left - o.left, r.top - o.top, r.width, r.height].map((v) => Math.round((v / zoom) * 10) / 10); };
    const c = card.getBoundingClientRect();
    const head = card.querySelector('.deck-panel-header');
    const border = deck.querySelector('[data-placed-border]');
    const name = deck.querySelector('[data-placed-name]');
    const seen = (e) => getComputedStyle(e).visibility !== 'hidden';
    return {
      zoom,
      at: [o.left, o.top],
      size: box(deck).slice(2),
      key1: box(deck.querySelector('[data-key=k1]')),
      ground: box(deck.querySelector('[data-page-ground]')),
      grounds: deck.querySelectorAll('[data-page-ground]').length,
      border: border ? [border.style.borderWidth, border.style.borderColor] : null,
      radius: parseFloat(deck.style.borderRadius),
      shadow: deck.style.boxShadow !== '',
      name: name ? { text: name.textContent, at: box(name), align: name.dataset.placedName, tone: name.dataset.nameTone, colour: getComputedStyle(name.querySelector('span')).color, logo: name.querySelector('svg') !== null } : null,
      dashed: [...deck.querySelectorAll('.key-empty .key-outline path')].map((p) => getComputedStyle(p).strokeDasharray !== 'none'),
      card: Math.round(c.width / zoom),
      off: Math.round((((o.left + o.right) / 2 - (c.left + c.right) / 2) / zoom) * 10) / 10,
      spills: head.scrollWidth > head.clientWidth,
      cut: (() => { const n = card.querySelector('.deck-panel-name'); return n.scrollWidth > n.clientWidth; })(),
      compact: card.classList.contains('deck-panel-compact'),
      size_text: (() => { const s = card.querySelector('.deck-panel-size'); return s && seen(s) ? s.textContent : null; })(),
      words: [...card.querySelectorAll('.deck-panel-header .deck-panel-wide')].filter(seen).map((e) => e.textContent),
      icons: [...card.querySelectorAll('.deck-panel-header button[aria-label]')].map((b) => b.getAttribute('aria-label')),
    };
  })()`);

const r = {};
// ---------------------------------------------------------------------------
// The editor's picture against the deck's. One capture a run, so all six at once.
{
  const x = (column) => column * 3.45;
  const y = (row) => row * 2.2;
  const file = path.join(shots, 'frames-window.png');
  // A hidden window is now and then not captured at all (check:value-art too): another one is opened then.
  for (let tries = 0; tries < 5 && !r.captured; tries++) {
    const editor = await open(looks.map(([key]) => key), Object.fromEntries(looks.map(([key], i) => [key, { x: x(i % 2), y: y(Math.floor(i / 2)) }])));
    // One at a time: the editor answers one question after another.
    r.at = {};
    for (const [key] of looks) r.at[key] = await drawn(editor, key);
    const shot = await capture(editor, file);
    r.captured = shot !== null;
    r.drawn = shot?.drawn;
    await closeEditor(editor);
  }
  check('six decks side by side fit the window at 100%, so a unit is a pixel', () => assert.ok(Object.values(r.at).every((d) => d.zoom === 1), String(r.at.plain.zoom)));
  const frames = (await fs.readFile(panelLog, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  r.far = {};
  if (r.captured) for (const [key, [frame]] of looks) {
    // What its helper was sent: its background, and its controls after it, up to the next deck's. Put together, without the shadow's room.
    const { width, height } = devices.get(key).screen();
    const from = frames.findIndex((f, i) => f.type === 'G' && f.by === undefined && i >= starts(frames, key));
    const layers = [{ x: 0, y: 0, w: width, h: height, rgba: Buffer.from(frames[from].rgba, 'base64') }];
    for (const f of frames.slice(from + 1, from + 4)) layers.push({ x: f.x, y: f.y, w: f.w, h: f.h, rgba: Buffer.from(f.rgba, 'base64') });
    const { at, size } = r.at[key];
    const box = { left: Math.round(at[0]), top: Math.round(at[1]), width: Math.round(size[0]), height: Math.round(size[1]) };
    const room = frame?.shadow === false ? [0, 0] : [29, 17];
    const own = await sharp(composeBox({ x: 0, y: 0, w: width, h: height }, layers), { raw: { width, height, channels: 4 } }).extract({ ...box, left: room[0], top: room[1] }).raw().toBuffer();
    const seen = await sharp(file).extract(box).removeAlpha().raw().toBuffer();
    await sharp(own, { raw: { width: box.width, height: box.height, channels: 4 } }).png().toFile(path.join(shots, `${key}-deck.png`));
    await sharp(seen, { raw: { width: box.width, height: box.height, channels: 3 } }).png().toFile(path.join(shots, `${key}-editor.png`));
    let far = 0;
    let count = 0;
    for (let i = 0; i < box.width * box.height; i++) {
      // Where the deck is clear, at its corners, the editor has the card; and a key that is not drawn has its place, dashed.
      if (own[i * 4 + 3] < 255) continue;
      count++;
      if (Math.max(...[0, 1, 2].map((c) => Math.abs(own[i * 4 + c] - seen[i * 3 + c]))) > 40) far++;
    }
    r.far[key] = Math.round((far / count) * 10000) / 100;
  }
}
/** The line of the log where a deck's helper started: they are opened one after another, in the config's order. */
function starts(frames, key) {
  const n = Object.keys(CONFIG.decks).indexOf(key);
  return frames.findIndex((f, i) => f.type === 'start' && frames.slice(0, i + 1).filter((g) => g.type === 'start' && !g.output.startsWith('/')).length === n + 1);
}

// ---------------------------------------------------------------------------
const editor = await open([BAR, SMALL]);
const page = (expression) => inPage(editor, 'editor', expression);
const click = (selector) => page(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('no ' + ${JSON.stringify(selector)}); el.click(); return true; })()`);
const PANEL = '[data-frame-panel]';
const part = (name) => `${PANEL} [data-frame=${name}]`;
const settled = async (key, test) => {
  let last = null;
  const ok = await until(async () => test((last = await drawn(editor, key))), 5000);
  return { ok, ...last };
};
const toggle = (name) => click(`${part(name)} input`);
const choose = (name, option) => click(`${part(name)} [data-frame-choice=${option}]`);
const frameOn = async (key) => (await virtualOf(key)).frame;
const saved = (key, frame) => until(async () => JSON.stringify(await frameOn(key)) === JSON.stringify(frame));

r.bar = await settled(BAR, (d) => d.size[0] === 588);
r.small = await drawn(editor, SMALL);
const icon = (key) => `[data-deck-panel="${key}"] [data-frame-icon]`;
await click(icon(BAR));
await until(() => page(`document.querySelector('${PANEL}') !== null`));
const rows = () => page(`[...document.querySelectorAll('${PANEL} .background-label, ${PANEL} .frame-toggle label, ${PANEL} .background-panel-title')].map((e) => e.textContent)`);
r.lit = await page(`document.querySelector('${icon(BAR)}').getAttribute('aria-pressed')`);
r.rows = await rows();
r.fits = await page(`(() => { const p = document.querySelector('${PANEL}'); const b = p.getBoundingClientRect(); return [p.scrollHeight - p.clientHeight, b.top >= 0 && b.bottom <= innerHeight]; })()`);

// THE NAME: shown, its strip over the page; the panel gains Logo and Align.
await toggle('showName');
r.named = [await saved(BAR, { name: {} }), await settled(BAR, (d) => d.name !== null && d.size[1] === 214)];
r.rowsNamed = await rows();
await toggle('logo');
await choose('align', 'center');
r.centred = [await saved(BAR, { name: { logo: true, align: 'center' } }), await settled(BAR, (d) => d.name?.align === 'center' && d.name.logo)];
await page(`window.deckhand.apply({ kind: 'setPageBackground', profile: 'default', serial: '${BAR}', page: 'one', background: { texture: 'builtin:brushed-aluminium' } }).then(() => true)`);
r.dark = (await settled(BAR, (d) => d.name?.tone === 'dark' && d.name.colour === 'rgb(27, 29, 38)')).ok;
r.saysDark = daemon.sessions.get(BAR).nameLook();
await page(`window.deckhand.apply({ kind: 'setPageBackground', profile: 'default', serial: '${BAR}', page: 'one', background: null }).then(() => true)`);
r.light = (await settled(BAR, (d) => d.name?.tone === 'light')).ok;
// Typed: on the deck in the editor as it is, saved when the field is left.
const typeName = (text) => page(`(() => { const i = document.querySelector('[data-frame-name]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
await typeName('Studio');
r.typed = [(await settled(BAR, (d) => d.name?.text === 'STUDIO')).ok, (await onDisk()).decks[BAR].name];
await page("(() => { document.querySelector('[data-frame-name]').dispatchEvent(new FocusEvent('focusout', { bubbles: true })); return true; })()");
r.renamed = await until(async () => (await onDisk()).decks[BAR].name === 'Studio');
await typeName('  ');
await page("(() => { document.querySelector('[data-frame-name]').dispatchEvent(new FocusEvent('focusout', { bubbles: true })); return true; })()");
await sleep(1200);
r.blank = (await onDisk()).decks[BAR].name;
// Not shown, and shown again: as it was.
await toggle('showName');
r.unnamed = [await saved(BAR, undefined), await settled(BAR, (d) => d.name === null && d.size[1] === 178)];
await toggle('showName');
r.asItWas = await saved(BAR, { name: { logo: true, align: 'center' } });
await toggle('showName');
await saved(BAR, undefined);

// A SLIDER followed while it moves, and saved when it is let go.
/** A slider's thumb taken, moved to a share of its track, and, with `let_go`, let go: each a moment after the last, as a hand does. */
async function slide(name, share, letGo) {
  const say = (type, at) => page(`(() => { const s = document.querySelector('${part(name)} [role=slider]'); const b = s.getBoundingClientRect(); s.dispatchEvent(new PointerEvent('${type}', { bubbles: true, button: 0, pointerId: 7, clientX: b.left + b.width * ${at}, clientY: b.top + b.height / 2 })); return true; })()`);
  if (letGo) return say('pointerup', share);
  await say('pointerdown', 0.25);
  await sleep(60);
  await say('pointermove', share);
  await sleep(60);
}
await slide('padding', 0.75, false);
r.following = [await settled(BAR, (d) => d.size[0] === 564 + 72), await frameOn(BAR)];
await slide('padding', 0.75, true);
r.letGo = [await saved(BAR, { padding: 36 }), (await settled(BAR, (d) => d.key1[0] === 36)).ok];
await slide('corners', 1, false);
await slide('corners', 1, true);
r.corners = [await saved(BAR, { radius: 48, padding: 36 }), (await settled(BAR, (d) => d.radius === 48)).ok];

// THE BORDER: none, its options gone; a line again, as it was; another colour and thickness.
await slide('thickness', 1, false);
await slide('thickness', 1, true);
r.thick = [await saved(BAR, { border: { width: 8, color: '#3a4066' }, radius: 48, padding: 36 }), (await settled(BAR, (d) => d.border?.[0] === '8px')).ok];
await choose('border', 'none');
r.none = [await saved(BAR, { border: null, radius: 48, padding: 36 }), (await settled(BAR, (d) => d.border === null)).ok, await rows()];
await choose('border', 'line');
r.lineAgain = await saved(BAR, { border: { width: 8, color: '#3a4066' }, radius: 48, padding: 36 });
await click(`${PANEL} [data-colour-swatch]`);
await click(`${PANEL} [data-colour-chip="#2f8bff"]`);
r.coloured = [await saved(BAR, { border: { width: 8, color: '#2f8bff' }, radius: 48, padding: 36 }), (await settled(BAR, (d) => d.border?.[1] === 'rgb(47, 139, 255)')).ok];

// THE SWITCHES.
await toggle('shadow');
r.flat = (await settled(BAR, (d) => !d.shadow)).ok && (await until(async () => (await frameOn(BAR)).shadow === false));
const clearKeys = async () => {
  const images = (await fs.readFile(panelLog, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((f) => f.type === 'I').slice(-14);
  return images.filter((f) => Buffer.from(f.rgba, 'base64').every((v) => v === 0)).length;
};
r.allDrawn = await clearKeys();
await toggle('hideEmpty');
r.hidden = [(await settled(BAR, (d) => d.dashed.length === 11 && d.dashed.every(Boolean))).ok, await until(async () => (await clearKeys()) === 11)];
await toggle('hideEmpty');
r.shown = [(await settled(BAR, (d) => d.dashed.length === 11 && !d.dashed.some(Boolean))).ok, await until(async () => (await clearKeys()) === 0)];
await toggle('aboveFullscreen');
r.below = await until(async () => (await virtualOf(BAR)).place.aboveFullscreen === false);
await toggle('aboveFullscreen');
r.above = await until(async () => !('aboveFullscreen' in (await virtualOf(BAR)).place));
// Esc closes it; its icon is lit no more. In Edit layout it is dimmed, and the deck keeps its frame.
await page("(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()");
r.closed = await until(() => page(`document.querySelector('${PANEL}') === null && document.querySelector('${icon(BAR)}').getAttribute('aria-pressed') === 'false'`));
r.untouched = (await onDisk()).profiles.default.layouts[BAR].pages.one;
await page(`(() => { const t = [...document.querySelectorAll('[data-page-tab], .page-tab, .tab')].find((e) => /Two/.test(e.textContent)); (t.querySelector('button') ?? t).click(); return true; })()`);
await until(() => page(`document.querySelector('[data-deck-panel="${BAR}"] [data-edit-layout]') !== null`));
r.custom = await drawn(editor, BAR);
await click(`[data-deck-panel="${BAR}"] [data-edit-layout]`);
r.editing = await until(() => page(`document.querySelector('[data-deck-panel="${BAR}"] [data-placed-deck] [data-layout-box]') !== null`));
r.editingDrawn = await drawn(editor, BAR).catch(() => null);
r.editingIcon = await page(`document.querySelector('${icon(BAR)}').disabled`);

// ---------------------------------------------------------------------------
check('the picture of a deck in the editor is the deck\'s own: six frames, pixel by pixel', () => {
  assert.equal(r.captured, true, 'the window was not captured');
  for (const [key, far] of Object.entries(r.far)) assert.ok(far < 3, `${key}: ${far}% of its pixels are another colour (${JSON.stringify(r.far)}; drawn before the capture: ${r.drawn})`);
});
check('at its own size, the keys in from its edge by the padding, its background under all of it', () => {
  assert.deepEqual([r.bar.size, r.bar.key1, r.bar.ground, r.bar.grounds], [[588, 178], [12, 12, 72, 72], [0, 0, 588, 178], 1]);
  assert.deepEqual([r.bar.border, r.bar.radius, r.bar.shadow, r.bar.name], [['1px', 'rgb(58, 64, 102)'], 16, true, null]);
});
check('Frame on its header, beside the background\'s, lit while its panel is open', () => {
  assert.deepEqual(r.bar.icons.filter((l) => /Background|Frame|layout/.test(l)), ['Background of this page on Media bar', 'Frame of Media bar', 'Change layout…']);
  assert.equal(r.lit, 'true');
});
check('its panel: every setting in the board\'s order, no more, and all of it in the window', () => {
  assert.deepEqual(r.rows, ['Frame', 'Name', 'Show name', 'Border', 'Border colour', 'Thickness', 'Corners', 'Padding', 'Shadow', 'Hide empty keys', 'On screen', 'Above fullscreen apps']);
  assert.deepEqual(r.fits, [0, true]);
});
check('Show name: a strip over the keys, which keep their size; Logo and Align come with it', () => {
  const [onDiskToo, d] = r.named;
  assert.equal(onDiskToo, true);
  assert.deepEqual([d.size, d.key1, d.name], [[588, 214], [12, 48, 72, 72], { text: 'MEDIA BAR', at: [16, 12, 556, 26], align: 'left', tone: 'light', colour: 'rgb(233, 235, 247)', logo: false }]);
  assert.deepEqual(r.rowsNamed.slice(2, 5), ['Show name', 'Logo', 'Align']);
  assert.deepEqual([r.centred[0], r.centred[1].ok], [true, true]);
});
check('its letters dark on aluminium and light on black, as the deck says', () => assert.deepEqual([r.dark, r.saysDark, r.light], [true, { tone: 'dark', edge: false }, true]));
check('the name changed: on the deck here as it is typed, saved when the field is left; never blank', () => assert.deepEqual([r.typed, r.renamed, r.blank], [[true, 'Media bar'], true, 'Studio']));
check('not shown, nothing of it is stored; shown again, it is as it was', () => assert.deepEqual([r.unnamed[0], r.unnamed[1].ok, r.asItWas], [true, true, true]));
check('a slider: the deck here follows it, and it is saved when let go', () => {
  assert.deepEqual([r.following[0].ok, r.following[1]], [true, undefined]);
  assert.deepEqual([r.letGo, r.corners], [[true, true], [true, true]]);
});
check('the border: thickness, none with its options gone, a line again as it was, a colour', () => {
  assert.deepEqual([r.thick, r.none.slice(0, 2), r.lineAgain, r.coloured], [[true, true], [true, true], true, [true, true]]);
  assert.ok(!r.none[2].includes('Thickness') && !r.none[2].includes('Border colour'), String(r.none[2]));
});
check('Shadow, and Hide empty keys: clear on the deck, dashed here; drawn again when off', () => assert.deepEqual([r.flat, r.allDrawn, r.hidden, r.shown], [true, 0, [true, true], [true, true]]));
check('Above fullscreen apps: off is stored, on is not', () => assert.deepEqual([r.below, r.above], [true, true]));
check('closed by Esc, and no page was touched by any of it', () => {
  assert.equal(r.closed, true);
  assert.deepEqual(r.untouched, CONFIG.profiles.default.layouts[BAR].pages.one);
});
check('a custom page has the frame too, and keeps it in Edit layout, the icon dimmed', () => {
  assert.deepEqual([r.custom.key1, r.custom.size], [null, [636, 226]]);
  assert.deepEqual([r.editing, r.editingIcon, r.editingDrawn?.size], [true, true, [636, 226]]);
});
check('the whole header on a deck wide enough: its size and screen, and the words', () => {
  assert.equal(r.bar.compact, false);
  assert.equal(r.bar.size_text, '588 × 178 · on Built-in screen');
  assert.deepEqual(r.bar.words, ['588 × 178 · on Built-in screen', 'Change layout…', 'Page']);
});
check('the compact one on a 3 × 1: no size, icons for words, nothing lost or spilling; the deck centred in a card no wider than that needs', () => {
  assert.equal(r.small.compact, true);
  assert.deepEqual([r.small.size_text, r.small.words], [null, []]);
  assert.deepEqual(r.small.icons.filter((l) => /Background|Frame|layout|Page/.test(l)).length >= 3, true, String(r.small.icons));
  assert.deepEqual([r.small.spills, r.small.cut, r.bar.cut], [false, false, false]);
  assert.equal(r.small.off, 0);
  assert.ok(r.small.size[0] === 260 && r.small.card >= 260 + 28 && r.small.card < 400, JSON.stringify([r.small.size, r.small.card]));
});

await closeEditor(editor);
stopWatching();
await daemon.stop();
await logind.stop();
if (process.env.DECKHAND_CHECK_SHOTS) console.log(`\npictures in ${shots}; far apart, %: ${JSON.stringify(r.far)}`);
await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
