// Offline test of the editor's config store.
// Bundled by scripts/run-tests.mjs and run with plain Node — no Electron.
//
// Uses the daemon's real watchConfig() from the built dist/config.js to count
// reloads, so "one save is one daemon reload" is checked against the daemon's
// own code. Set DECKHAND_TEST_REAL_CONFIG to a copy of a real config.json to
// also run the exit-shaped edit against it.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Config } from '../../src/types.js';
import { serializeConfig, toConfigPath, type ButtonLocation, type Edit } from '../src/main/config-document.js';
import { ConfigStore, type StoreState } from '../src/main/config-store.js';
import { resolvePage, resolveProfile, startPageOf, startProfileOf } from '../../src/config-common.js';
import { pageDeletion } from '../src/renderer/model.js';
import { planProfileDeletion } from '../src/shared/profile-deletion.js';

const REPO = path.resolve(import.meta.dirname, '../../..');
const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'deckhand-editor-store-'));
const WATCHED_DIR = path.join(TMP, 'watched');
await fs.mkdir(WATCHED_DIR);
// Before importing the daemon's config module, which reads this when imported.
process.env.DECKHAND_CONFIG_DIR = WATCHED_DIR;
const daemonConfig = await import(pathToFileURL(path.join(REPO, 'dist/config.js')).href);
const watchConfig: (onChange: () => void) => () => void = daemonConfig.watchConfig;

const EXAMPLE = await fs.readFile(path.join(REPO, 'config.example.json'), 'utf8');
const HOME = os.homedir();
const XL: Omit<ButtonLocation, 'key'> = { profile: 'default', serial: 'REPLACE-WITH-XL-SERIAL', page: 'main' };
/** A Stream Deck's key by number: key 7 is "7". */
const at = (index: number): ButtonLocation => ({ ...XL, key: String(index) });

let failures = 0;
let dirCounter = 0;
async function check(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL ${name}\n       ${String((err as Error).stack ?? err).split('\n').slice(0, 6).join('\n       ')}`);
  }
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A fresh config directory holding `text` as config.json. */
async function configFile(text: string, dir?: string): Promise<string> {
  const target = dir ?? path.join(TMP, `c${++dirCounter}`);
  await fs.mkdir(target, { recursive: true });
  const file = path.join(target, 'config.json');
  await fs.writeFile(file, text);
  return file;
}

async function openStore(file: string, debounceMs = 30, onChange?: (s: StoreState) => void, hex?: () => string) {
  return ConfigStore.open({
    configPath: file,
    debounceMs,
    onChange,
    env: { homeDir: HOME, randomHex: hex ?? (() => 'beef') },
  });
}

/** git diff --numstat between two texts: lines added and removed, and the removed lines themselves. */
async function diff(before: string, after: string): Promise<{ added: number; removed: number; removedLines: string[] }> {
  const a = path.join(TMP, `diff-a-${++dirCounter}`);
  const b = path.join(TMP, `diff-b-${dirCounter}`);
  await fs.writeFile(a, before);
  await fs.writeFile(b, after);
  const stat = spawnSync('git', ['diff', '--no-index', '--numstat', a, b], { encoding: 'utf8' }).stdout.trim();
  const patch = spawnSync('git', ['diff', '--no-index', '-U0', a, b], { encoding: 'utf8' }).stdout;
  const [added, removed] = stat === '' ? [0, 0] : stat.split('\t').map(Number);
  const removedLines = patch.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---'));
  return { added, removed, removedLines };
}

/** The example config with a change applied directly, for comparing against what the store wrote. */
function expected(mutate: (c: Config) => void, text = EXAMPLE): string {
  const c = JSON.parse(text) as Config;
  mutate(c);
  return serializeConfig(c);
}
const xlMain = (c: Config) => c.profiles.default.layouts['REPLACE-WITH-XL-SERIAL'].pages.main.buttons;

console.log('edits change only what they name');

await check('opening the example: in the editor format, nothing pending', async () => {
  const store = await openStore(await configFile(EXAMPLE));
  const s = store.state();
  assert.equal(s.reformatPending, false);
  assert.equal(s.dirty, false);
  assert.equal(s.conflict, null);
  store.close();
});

await check('setAction on an empty slot writes that button and nothing else', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  assert.deepEqual(store.apply({ kind: 'setAction', at: at(3), action: { type: 'hotkey', keys: 'ctrl+1' } }), { ok: true, result: {} });
  await store.flush();
  const after = await fs.readFile(file, 'utf8');
  assert.equal(after, expected((c) => (xlMain(c)['3'] = { action: { type: 'hotkey', keys: 'ctrl+1' } })));
  const d = await diff(EXAMPLE, after);
  assert.equal(d.removed, 0, `removed ${d.removedLines.join(' | ')}`);
  assert.equal(d.added, 6);
  store.close();
});

await check('setAction replaces only the action on a key with icon and label', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  store.apply({ kind: 'setAction', at: at(0), action: { type: 'hotkey', keys: 'f24' } });
  await store.flush();
  const after = await fs.readFile(file, 'utf8');
  const before = xlMain(JSON.parse(EXAMPLE))['0'];
  const now = xlMain(JSON.parse(after))['0'];
  assert.equal(now.label, before.label);
  assert.equal(now.icon, before.icon);
  assert.deepEqual(Object.keys(now), Object.keys(before), 'key order kept');
  assert.equal(after, expected((c) => (xlMain(c)['0'].action = { type: 'hotkey', keys: 'f24' })));
  store.close();
});

await check('removeAction ("Clear hotkey") keeps icon and label', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  store.apply({ kind: 'removeAction', at: at(0) });
  await store.flush();
  const now = xlMain(JSON.parse(await fs.readFile(file, 'utf8')))['0'];
  const before = xlMain(JSON.parse(EXAMPLE))['0'];
  assert.equal(now.action, undefined);
  assert.equal(now.label, before.label);
  assert.equal(now.icon, before.icon);
  store.close();
});

await check('removeAction on a key with only an action leaves an empty slot, not {}', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  // Key 2 has a Default icon too: take it off first, leaving only its action.
  store.apply({ kind: 'setIcon', at: at(2), icon: { kind: 'default' } });
  store.apply({ kind: 'removeAction', at: at(2) });
  await store.flush();
  assert.equal(await fs.readFile(file, 'utf8'), expected((c) => delete xlMain(c)['2']));
  store.close();
});

await check('clearButton ("Clear button") removes the whole key', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  store.apply({ kind: 'clearButton', at: at(24) });
  await store.flush();
  assert.equal(await fs.readFile(file, 'utf8'), expected((c) => delete xlMain(c)['24']));
  store.close();
});

await check('setLabel "" removes the label; setIcon null removes the icon', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  store.apply({ kind: 'setLabel', at: at(1), label: '' });
  store.apply({ kind: 'setIcon', at: at(1), icon: { kind: 'default' } });
  await store.flush();
  assert.equal(
    await fs.readFile(file, 'utf8'),
    expected((c) => {
      delete xlMain(c)['1'].label;
      delete xlMain(c)['1'].icon;
    }),
  );
  store.close();
});

await check('icon paths under $HOME are stored as ~/..., others as given', async () => {
  assert.equal(toConfigPath(`${HOME}/Pictures/icons/FFXIV/a b(c).png`, HOME), '~/Pictures/icons/FFXIV/a b(c).png');
  assert.equal(toConfigPath(`${HOME}2/icons/x.png`, HOME), `${HOME}2/icons/x.png`, 'a sibling directory sharing the prefix');
  assert.equal(toConfigPath('/usr/share/icons/x.png', HOME), '/usr/share/icons/x.png');
  assert.equal(toConfigPath(HOME, HOME), '~');
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  store.apply({ kind: 'setIcon', at: at(7), icon: { kind: 'file', path: `${HOME}/Pictures/icons/ffxiv.png` } });
  await store.flush();
  assert.equal(xlMain(JSON.parse(await fs.readFile(file, 'utf8')))['7'].icon, '~/Pictures/icons/ffxiv.png');
  store.close();
});

await check('a built-in is stored as builtin:<name>, as is; a name the checkout does not ship is refused and changes nothing', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  assert.equal(store.apply({ kind: 'setIcon', at: at(7), icon: { kind: 'file', path: 'builtin:speaker-out' } }).ok, true);
  const refused = store.apply({ kind: 'setIcon', at: at(7), icon: { kind: 'file', path: 'builtin:nope' } });
  assert.equal(refused.ok, false);
  assert.match(refused.ok ? '' : refused.error, /"builtin:nope" is not a built-in icon/);
  await store.flush();
  assert.equal(xlMain(JSON.parse(await fs.readFile(file, 'utf8')))['7'].icon, 'builtin:speaker-out');
  store.close();
});

await check('assignAction (a library drop) replaces the action and clears icon, label and release action; background and label style stay', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  const where = at(0); // { label, icon, action: audio.sink }
  const key = () => store.state().config.profiles.default.layouts[XL.serial].pages.main.buttons['0'];
  assert.equal(store.apply({ kind: 'setLabelStyle', at: where, field: 'labelColor', value: '#ff0000' }).ok, true);
  assert.ok(key().icon !== undefined && key().label !== undefined, 'the fixture starts with an icon and a label');
  const before = { ...key(), onRelease: { type: 'keyHold', keys: 'f24', state: 'up' }, background: '#223344' };
  assert.equal(store.apply({ kind: 'putButtons', profile: 'default', serial: XL.serial, page: 'main', writes: [{ key: '0', button: before }] }).ok, true);
  assert.equal(store.apply({ kind: 'assignAction', at: where, action: { type: 'page' } }).ok, true);
  assert.deepEqual(key(), { labelColor: '#ff0000', background: '#223344', action: { type: 'page' } });
  // Onto an empty slot: just the action.
  assert.equal(store.apply({ kind: 'assignAction', at: at(30), action: { type: 'hotkey' } }).ok, true);
  assert.deepEqual(store.state().config.profiles.default.layouts[XL.serial].pages.main.buttons['30'], { action: { type: 'hotkey' } });
  store.close();
});

await check("setActionIcon writes a key's active state icon on the action — a built-in by name, a file as ~/ — and default removes it; refused where the action has no states", async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  const action = (i: number) => store.state().config.profiles.default.layouts[XL.serial].pages.main.buttons[String(i)]?.action;
  assert.equal(store.apply({ kind: 'assignAction', at: at(30), action: { type: 'audio.micMute' } }).ok, true);
  assert.equal(store.apply({ kind: 'setActionIcon', at: at(30), field: 'iconActive', icon: { kind: 'file', path: 'builtin:mic-muted' } }).ok, true);
  assert.deepEqual(action(30), { type: 'audio.micMute', iconActive: 'builtin:mic-muted' });
  assert.equal(store.apply({ kind: 'setActionIcon', at: at(30), field: 'iconActive', icon: { kind: 'file', path: `${HOME}/Pictures/on.png` } }).ok, true);
  assert.deepEqual(action(30), { type: 'audio.micMute', iconActive: '~/Pictures/on.png' });
  assert.equal(store.apply({ kind: 'setActionIcon', at: at(30), field: 'iconActive', icon: { kind: 'default' } }).ok, true);
  assert.deepEqual(action(30), { type: 'audio.micMute' });
  for (const refused of [
    { field: 'iconActive', icon: { kind: 'none' } },
    { field: 'iconActive', icon: { kind: 'file', path: 'builtin:nope' } },
  ] as const) {
    assert.equal(store.apply({ kind: 'setActionIcon', at: at(30), ...refused }).ok, false, JSON.stringify(refused));
  }
  assert.equal(store.apply({ kind: 'assignAction', at: at(31), action: { type: 'media.control', method: 'next' } }).ok, true);
  assert.equal(store.apply({ kind: 'setActionIcon', at: at(31), field: 'iconActive', icon: { kind: 'file', path: 'builtin:stop' } }).ok, false, 'next has one face');
  store.close();
});

await check('a virtual deck\'s panel per profile is moved onto each of its pages when the editor opens config.json, every page keeping its grid and keys, and saved once', async () => {
  const old = JSON.parse(EXAMPLE) as { decks?: Record<string, unknown>; profiles: Record<string, { layouts: Record<string, unknown> }> };
  const panel = (preset: string, n: number) => ({ size: { width: 1920, height: 720 }, controls: Array.from({ length: n }, (_, i) => ({ id: `k${i + 1}`, x: 10 + i * 200, y: 10, w: 180, h: 180 })), preset });
  old.decks = { ...old.decks, 'GRA-6e4e': { virtual: { output: 'DP-4', panel: panel('medium', 3) } } };
  old.profiles.default.layouts['GRA-6e4e'] = { panel: panel('small', 4), startPage: 'a', pages: { a: { name: 'A', buttons: { k2: { label: 'Two' } } }, b: { name: 'B', buttons: {} } } };
  old.profiles.prof_game.layouts['GRA-6e4e'] = { startPage: 'g', pages: { g: { name: 'G', buttons: { k1: { label: 'One' } } } } };
  const file = await configFile(JSON.stringify(old, null, 2) + '\n');
  const store = await openStore(file);
  const layouts = (c: Config) => [c.profiles.default.layouts['GRA-6e4e'], c.profiles.prof_game.layouts['GRA-6e4e']];
  const [own, follows] = layouts(store.state().config);
  assert.deepEqual([own.panel, follows.panel], [undefined, undefined], 'no layout keeps a panel');
  assert.deepEqual(Object.values(own.pages).map((p) => p.panel?.controls.length), [4, 4], 'the profile\'s own on each of its pages');
  assert.deepEqual(follows.pages.g.panel?.controls.length, 3, 'the deck\'s default where the profile followed it');
  assert.deepEqual(own.pages.a.buttons, { k2: { label: 'Two' } });
  let saved: Config | null = null;
  for (let i = 0; i < 100 && saved === null; i++) {
    const text = JSON.parse(await fs.readFile(file, 'utf8')) as Config;
    if (text.profiles.default.layouts['GRA-6e4e'].panel === undefined) saved = text;
    else await sleep(20);
  }
  assert.ok(saved, 'the file was not migrated on disk');
  assert.deepEqual(layouts(saved!), layouts(store.state().config), 'saved as shown');
  store.close();
  const again = await openStore(file);
  assert.equal(again.state().dirty, false, 'a migrated file migrated again');
  again.close();
});

await check("a slider's fill image and a dial's ring set to None become the drawn level, and a round dial a rectangle, when the editor opens config.json, and saved", async () => {
  const old = JSON.parse(EXAMPLE) as { decks?: Record<string, unknown>; profiles: Record<string, { layouts: Record<string, unknown> }> };
  old.decks = { ...old.decks, 'GRA-6e4e': { virtual: { output: 'DP-4' } } };
  const controls = [
    { id: 's', x: 10, y: 10, w: 60, h: 240, kind: 'slider' },
    { id: 'd', x: 100, y: 10, w: 120, h: 120, kind: 'dial', shape: 'round', keepRatio: true },
  ];
  old.profiles.default.layouts['GRA-6e4e'] = { startPage: 'a', pages: { a: { panel: { size: { width: 1920, height: 720 }, controls, preset: 'free' }, buttons: { s: { layers: { fill: '~/fill.png' } }, d: { layers: { ring: null, knob: '~/k.png' } } } } } };
  const file = await configFile(JSON.stringify(old, null, 2) + '\n');
  const store = await openStore(file);
  const page = (c: Config) => c.profiles.default.layouts['GRA-6e4e'].pages.a;
  assert.deepEqual(page(store.state().config).buttons, { d: { layers: { knob: '~/k.png' }, level: { show: false } } }, 'the fill image dropped (the drawn fill shown), the ring None as the level off');
  assert.equal(page(store.state().config).panel?.controls[1].shape, undefined, 'the dial a rectangle');
  let saved: Config | null = null;
  for (let i = 0; i < 100 && saved === null; i++) {
    const text = JSON.parse(await fs.readFile(file, 'utf8')) as Config;
    if (page(text).buttons.s === undefined) saved = text;
    else await sleep(20);
  }
  assert.ok(saved, 'the file was not migrated on disk');
  store.close();
});

await check('an imported config from before pages had their own panels is migrated as it is adopted (Codex, PR #6)', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  const old = JSON.parse(EXAMPLE) as Config;
  const panel = { size: { width: 1920, height: 720 }, controls: [{ id: 'k1', x: 10, y: 10, w: 180, h: 180 }, { id: 'k2', x: 210, y: 10, w: 180, h: 180 }], preset: 'small' };
  old.decks = { ...old.decks, 'GRA-6e4e': { virtual: { output: 'DP-4' } } };
  old.profiles.default.layouts['GRA-6e4e'] = { panel, startPage: 'a', pages: { a: { name: 'A', buttons: { k2: { label: 'Two' } } } } };
  await store.replace(old, async () => {});
  const layout = store.state().config.profiles.default.layouts['GRA-6e4e'];
  assert.equal(layout.panel, undefined, 'no layout keeps a panel');
  assert.deepEqual(layout.pages.a.panel, panel, 'its page shows what it showed');
  assert.deepEqual(store.state().config.decks?.['GRA-6e4e']?.virtual?.panel, panel, 'and the deck has the default it fell back to');
  const saved = JSON.parse(await fs.readFile(file, 'utf8')) as Config;
  assert.equal(saved.profiles.default.layouts['GRA-6e4e'].panel, undefined, 'saved migrated');
  assert.deepEqual(saved.profiles.default.layouts['GRA-6e4e'].pages.a.panel, panel);
  store.close();
});

await check('icons in the old shape — one field per state — are moved to the Default icon and the active icon when the editor opens config.json, drawing what they drew, and saved', async () => {
  const old = JSON.parse(EXAMPLE) as { profiles: { default: { layouts: Record<string, { pages: { main: { buttons: Record<string, unknown> } } }> } } };
  const buttons = old.profiles.default.layouts[XL.serial].pages.main.buttons;
  // Both states set: the resting one becomes the default, the active one stays active.
  buttons['20'] = { action: { type: 'audio.micMute', iconMuted: '~/m.png', iconUnmuted: '~/u.png' } };
  // Only the resting one, and the key's own icon (which showed while muted): own → active.
  buttons['21'] = { icon: '~/own.png', action: { type: 'audio.mute', iconUnmuted: '~/u.png' } };
  // Only the active one: nothing moves but its field.
  buttons['22'] = { action: { type: 'toggle', keys: 'shift', iconOn: '~/down.png' } };
  // Play/pause; and next, which has one face, left alone.
  buttons['23'] = { action: { type: 'media.control', iconPlaying: '~/pl.png', iconPaused: '~/pa.png' } };
  buttons['24'] = { action: { type: 'media.control', method: 'next', iconPlaying: '~/pl.png' } };
  // v0.10.0's builds: Input mode's iconOn was voice activity, now its default; Stream's iconOn was live.
  buttons['25'] = { action: { type: 'discord.inputMode', iconOn: '~/va.png', iconOff: '~/ptt.png' } };
  buttons['26'] = { action: { type: 'obs.stream', iconOn: '~/live.png' } };
  // Both states had icons of their own, so the key's own never showed: dropped.
  buttons['27'] = { icon: '~/never.png', action: { type: 'obs.scene', scene: 'A', iconOn: '~/air.png', iconOff: '~/off.png' } };
  // In the editor's own format, so nothing but the migration has to be saved.
  const file = await configFile(JSON.stringify(old, null, 2) + '\n');
  const store = await openStore(file);
  const key = (i: number) => store.state().config.profiles.default.layouts[XL.serial].pages.main.buttons[String(i)];
  assert.deepEqual(key(20), { icon: '~/u.png', action: { type: 'audio.micMute', iconActive: '~/m.png' } });
  assert.deepEqual(key(21), { icon: '~/u.png', action: { type: 'audio.mute', iconActive: '~/own.png' } });
  assert.deepEqual(key(22), { action: { type: 'toggle', keys: 'shift', iconActive: '~/down.png' } });
  assert.deepEqual(key(23), { icon: '~/pa.png', action: { type: 'media.control', iconActive: '~/pl.png' } });
  assert.deepEqual(key(24), { action: { type: 'media.control', method: 'next', iconPlaying: '~/pl.png' } }, 'a one-face key is left as it is');
  assert.deepEqual(key(25), { icon: '~/va.png', action: { type: 'discord.inputMode', iconActive: '~/ptt.png' } });
  assert.deepEqual(key(26), { action: { type: 'obs.stream', iconActive: '~/live.png' } });
  assert.deepEqual(key(27), { icon: '~/off.png', action: { type: 'obs.scene', scene: 'A', iconActive: '~/air.png' } });
  // Saved, and saved once: opening the saved file again changes nothing.
  let saved: string | null = null;
  for (let i = 0; i < 100 && saved === null; i++) {
    const text = await fs.readFile(file, 'utf8');
    // The example has iconActive already: the old fields gone is what says it was saved.
    if (!text.includes('"iconUnmuted"')) saved = text;
    else await sleep(20);
  }
  assert.ok(saved && !/"icon(Muted|Unmuted|Paused|Off)"/.test(saved) && saved.includes('"iconPlaying": "~/pl.png"'), 'the file was not migrated on disk');
  store.close();
  const again = await openStore(file);
  assert.equal(again.state().dirty, false, 'a migrated file migrated again');
  again.close();
});

await check('setPressRelease writes keyHold down and up as a pair, keeping icon and label; null removes both; an empty key is refused', async () => {
  const store = await openStore(await configFile(EXAMPLE));
  const key = () => store.state().config.profiles.default.layouts[XL.serial].pages.main.buttons['0'];
  const { label, icon } = key();
  assert.equal(store.apply({ kind: 'setPressRelease', at: at(0), keys: 'f24' }).ok, true);
  assert.deepEqual(key(), { label, icon, action: { type: 'keyHold', keys: 'f24', state: 'down' }, onRelease: { type: 'keyHold', keys: 'f24', state: 'up' } });
  assert.equal(store.apply({ kind: 'setPressRelease', at: at(0), keys: ' ' }).ok, false);
  assert.equal(store.apply({ kind: 'setPressRelease', at: at(0), keys: null }).ok, true);
  assert.deepEqual(key(), { label, icon });
  store.close();
});

await check('an edit that changes nothing writes nothing', async () => {
  const file = await configFile(EXAMPLE);
  const inode = (await fs.stat(file)).ino;
  const store = await openStore(file);
  const label = xlMain(JSON.parse(EXAMPLE))['0'].label ?? null;
  assert.equal(store.apply({ kind: 'setLabel', at: at(0), label }).ok, true);
  assert.equal(store.state().dirty, false);
  await store.flush();
  await sleep(80);
  assert.equal((await fs.stat(file)).ino, inode, 'file was replaced');
  store.close();
});

await check('an edit at a location that does not exist is refused and changes nothing', async () => {
  const store = await openStore(await configFile(EXAMPLE));
  const before = serializeConfig(store.state().config);
  for (const bad of [
    { kind: 'setAction', at: { ...at(0), page: 'nope' }, action: { type: 'noop' } },
    { kind: 'setAction', at: { ...at(0), profile: 'nope' }, action: { type: 'noop' } },
    { kind: 'setAction', at: { ...at(0), serial: 'nope' }, action: { type: 'noop' } },
    // Not a key at all: no control id has a ":".
    { kind: 'setAction', at: { ...XL, key: 'a:b' }, action: { type: 'noop' } },
    { kind: 'setAction', at: at(1.5), action: { type: 'noop' } },
    { kind: 'setAction', at: { ...at(0), page: '__proto__' }, action: { type: 'noop' } },
  ] as const) {
    const r = store.apply(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    // Refused by the location checks, not by a TypeError that happens to be caught.
    assert.match((r as { error: string }).error, /^(no page with ID|no profile with ID|profile "default" has no layout|"[^"]*" is not a key)/, JSON.stringify(bad));
  }
  assert.equal(serializeConfig(store.state().config), before);
  assert.equal(store.state().dirty, false);
  store.close();
});

console.log('add page');

await check('addPage adds an empty named page with a new ID and touches nothing else', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  const r = store.apply({ kind: 'addPage', profile: 'default', serial: 'REPLACE-WITH-XL-SERIAL', name: 'Combat' });
  assert.deepEqual(r, { ok: true, result: { pageId: 'pg_beef' } });
  await store.flush();
  const after = await fs.readFile(file, 'utf8');
  assert.equal(
    after,
    expected((c) => (c.profiles.default.layouts['REPLACE-WITH-XL-SERIAL'].pages.pg_beef = { name: 'Combat', buttons: {} })),
  );
  const d = await diff(EXAMPLE, after);
  assert.ok(d.removed <= 1, `removed ${d.removed}`);
  store.close();
});

await check('addPage refuses a duplicate name, a name equal to a page ID, and an empty name', async () => {
  const store = await openStore(await configFile(EXAMPLE));
  const deck = { kind: 'addPage', profile: 'default', serial: 'REPLACE-WITH-XL-SERIAL' } as const;
  assert.equal(store.apply({ ...deck, name: 'Games' }).ok, false, 'existing name');
  assert.equal(store.apply({ ...deck, name: 'games' }).ok, false, 'existing ID');
  assert.equal(store.apply({ ...deck, name: '   ' }).ok, false, 'blank');
  assert.equal(store.state().dirty, false);
  store.close();
});

await check('addPage never reuses an existing page ID', async () => {
  const ids = ['beef', 'beef', 'cafe'];
  const store = await openStore(await configFile(EXAMPLE), 30, undefined, () => ids.shift() ?? 'ffff');
  assert.deepEqual(store.apply({ kind: 'addPage', profile: 'default', serial: 'REPLACE-WITH-XL-SERIAL', name: 'One' }), { ok: true, result: { pageId: 'pg_beef' } });
  assert.deepEqual(store.apply({ kind: 'addPage', profile: 'default', serial: 'REPLACE-WITH-XL-SERIAL', name: 'Two' }), { ok: true, result: { pageId: 'pg_cafe' } });
  store.close();
});

console.log('label appearance');

await check('setLabelStyle writes position, colour and size, and null removes each again', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  const where = at(6); // XL main key 6, { label: "Prev", action: media.control }
  assert.equal(store.apply({ kind: 'setLabelStyle', at: where, field: 'labelPosition', value: 'top' }).ok, true);
  assert.equal(store.apply({ kind: 'setLabelStyle', at: where, field: 'labelColor', value: '#ff8800' }).ok, true);
  assert.equal(store.apply({ kind: 'setLabelStyle', at: where, field: 'labelSize', value: 20 }).ok, true);
  await store.flush();
  assert.equal(
    await fs.readFile(file, 'utf8'),
    expected((c) => {
      const b = xlMain(c)['6'];
      b.labelPosition = 'top';
      b.labelColor = '#ff8800';
      b.labelSize = 20;
    }),
  );
  // Removing them leaves the button, and its action, exactly as it was.
  for (const field of ['labelPosition', 'labelColor', 'labelSize'] as const) {
    assert.equal(store.apply({ kind: 'setLabelStyle', at: where, field, value: null }).ok, true);
  }
  await store.flush();
  assert.equal(await fs.readFile(file, 'utf8'), EXAMPLE, 'back to exactly the original file');
  store.close();
});

await check('setLabelStyle refuses values the renderer could not use', async () => {
  const store = await openStore(await configFile(EXAMPLE));
  const where = at(6);
  assert.equal(store.apply({ kind: 'setLabelStyle', at: where, field: 'labelPosition', value: 'middle' }).ok, false);
  assert.equal(store.apply({ kind: 'setLabelStyle', at: where, field: 'labelSize', value: 0 }).ok, false);
  assert.equal(store.apply({ kind: 'setLabelStyle', at: where, field: 'labelSize', value: -4 }).ok, false);
  assert.equal(store.apply({ kind: 'setLabelStyle', at: where, field: 'labelSize', value: 'big' }).ok, false);
  assert.equal(store.apply({ kind: 'setLabelStyle', at: where, field: 'labelColor', value: '  ' }).ok, false);
  assert.equal(store.state().dirty, false, 'nothing was accepted');
  store.close();
});

await check("the icon's three states are distinct in the file, and each is reachable in one edit", async () => {
  // Absent = use the action's default; null = deliberately none;
  // a string = that file. One field, three readings.
  const store = await openStore(await configFile(EXAMPLE));
  const where = at(0); // starts with an icon path
  const icon = () => {
    const b = store.state().config.profiles.default.layouts[XL.serial].pages.main.buttons['0'];
    return 'icon' in b ? b.icon : '(absent)';
  };
  assert.equal(typeof icon(), 'string', 'starts as a file');

  // One step from a file straight to "deliberately none" — not clear-then-tick.
  assert.equal(store.apply({ kind: 'setIcon', at: where, icon: { kind: 'none' } }).ok, true);
  assert.equal(icon(), null, 'explicit null, not removed');

  assert.equal(store.apply({ kind: 'setIcon', at: where, icon: { kind: 'default' } }).ok, true);
  assert.equal(icon(), '(absent)', 'the key is gone, so the default will render');

  assert.equal(store.apply({ kind: 'setIcon', at: where, icon: { kind: 'file', path: '~/Pictures/x.png' } }).ok, true);
  assert.equal(icon(), '~/Pictures/x.png');
  store.close();
});

await check('a null icon survives a save and reload as null, not as an absent key', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  assert.equal(store.apply({ kind: 'setIcon', at: at(0), icon: { kind: 'none' } }).ok, true);
  await store.flush();
  const text = await fs.readFile(file, 'utf8');
  assert.match(text, /"icon": null/, 'written as null in the file');
  // And the daemon's own validator accepts it.
  const reparsed = JSON.parse(text) as Config;
  assert.equal(reparsed.profiles.default.layouts[XL.serial].pages.main.buttons['0'].icon, null);
  store.close();
});

await check('a label-only button is expressible: removing the icon keeps the label and the action', async () => {
  // A label with no icon is a finished button, not a placeholder.
  const store = await openStore(await configFile(EXAMPLE));
  const where = at(0); // { label: "Output A", icon: "~/...", action: audio.sink }
  assert.equal(store.apply({ kind: 'setIcon', at: where, icon: { kind: 'default' } }).ok, true);
  const button = store.state().config.profiles.default.layouts[XL.serial].pages.main.buttons['0'];
  assert.equal(button.icon, undefined, 'the icon is gone');
  assert.equal(button.label, 'Output A', 'the label stays');
  assert.ok(button.action, 'the action stays');
  store.close();
});

console.log('renaming a deck');

await check('renameDeck writes decks.<serial>.name, and clearing it removes the field', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  assert.equal(store.apply({ kind: 'renameDeck', serial: XL.serial, name: '  Left XL  ' }).ok, true);
  assert.equal(store.state().config.decks![XL.serial].name, 'Left XL', 'trimmed');
  await store.flush();
  assert.equal(await fs.readFile(file, 'utf8'), expected((c) => (c.decks![XL.serial].name = 'Left XL')));

  // Clearing it leaves brightness alone — the entry is not wiped.
  assert.equal(store.apply({ kind: 'renameDeck', serial: XL.serial, name: null }).ok, true);
  assert.equal(store.state().config.decks![XL.serial].name, undefined);
  assert.equal(store.state().config.decks![XL.serial].brightness, 70, 'the rest of the deck entry survives');
  store.close();
});

await check('a deck with nothing left on it is removed, rather than leaving an empty entry', async () => {
  // A deck named but never given a brightness: clearing the name should take
  // the whole entry, not leave `"<serial>": {}` behind in the diff.
  const bare: Config = {
    decks: { 'DECK-1': { name: 'Temporary' } },
    profiles: { p1: { layouts: { 'DECK-1': { startPage: 'main', pages: { main: { buttons: {} } } } } } },
  };
  const store = await openStore(await configFile(serializeConfig(bare)));
  assert.equal(store.apply({ kind: 'renameDeck', serial: 'DECK-1', name: '' }).ok, true);
  assert.equal(store.state().config.decks, undefined, '"decks" itself goes when it is empty');
  store.close();
});

await check('a deck the config has never mentioned can be named', async () => {
  const noDecks: Config = {
    profiles: { p1: { layouts: { 'DECK-9': { startPage: 'main', pages: { main: { buttons: {} } } } } } },
  };
  const store = await openStore(await configFile(serializeConfig(noDecks)));
  assert.equal(store.state().config.decks, undefined);
  assert.equal(store.apply({ kind: 'renameDeck', serial: 'DECK-9', name: 'Right XL' }).ok, true);
  assert.equal(store.state().config.decks!['DECK-9'].name, 'Right XL');
  store.close();
});

console.log('add profile and add layout');

const XL_SERIAL = 'REPLACE-WITH-XL-SERIAL';
const V2_SERIAL = 'REPLACE-WITH-ORIGINAL-V2-SERIAL';

await check('addProfile covers every deck it names, each with one empty start page', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  const r = store.apply({ kind: 'addProfile', name: 'FFXIV', serials: [XL_SERIAL, V2_SERIAL], pageName: 'Main' });
  assert.deepEqual(r, { ok: true, result: { profileId: 'prof_beef' } });
  await store.flush();
  const after = await fs.readFile(file, 'utf8');
  const layout = () => ({ startPage: 'pg_beef', pages: { pg_beef: { name: 'Main', buttons: {} } } });
  assert.equal(
    after,
    expected((c) => {
      c.profiles.prof_beef = { name: 'FFXIV', layouts: { [XL_SERIAL]: layout(), [V2_SERIAL]: layout() } };
    }),
  );
  // Nothing outside the new profile moved: the whole edit is added lines.
  const d = await diff(EXAMPLE, after);
  assert.equal(d.removed, 0, `removed ${d.removed}: ${d.removedLines.join(' | ')}`);
  assert.equal(d.added, 23, 'the new profile and its two layouts, and nothing else');
  store.close();
});

await check('addProfile writes startPage explicitly, and the daemon starts the deck there', async () => {
  const store = await openStore(await configFile(EXAMPLE));
  assert.equal(store.apply({ kind: 'addProfile', name: 'FFXIV', serials: [XL_SERIAL], pageName: 'Main' }).ok, true);
  const layout = store.state().config.profiles.prof_beef.layouts[XL_SERIAL];
  assert.equal(layout.startPage, 'pg_beef');
  assert.equal(startPageOf(layout), 'pg_beef', "the daemon's own startPageOf");
  store.close();
});

await check('addProfile refuses a duplicate name, a name equal to a profile ID, a blank name and no decks', async () => {
  const store = await openStore(await configFile(EXAMPLE));
  const base = { kind: 'addProfile' as const, serials: [XL_SERIAL], pageName: 'Main' };
  // validateConfig would refuse both of these anyway, so assert the editor's
  // own message: without it these passed with the clash check deleted.
  const refusal = (name: string) => {
    const r = store.apply({ ...base, name });
    assert.equal(r.ok, false, name);
    return r.ok ? '' : r.error;
  };
  assert.match(refusal('Game'), /already a profile called "Game"/, 'existing name');
  assert.match(refusal('prof_game'), /already a profile called "prof_game"/, 'existing ID');
  assert.equal(store.apply({ ...base, name: '  ' }).ok, false, 'blank name');
  assert.equal(store.apply({ kind: 'addProfile', name: 'FFXIV', serials: [], pageName: 'Main' }).ok, false, 'no decks');
  assert.equal(store.apply({ kind: 'addProfile', name: 'FFXIV', serials: [XL_SERIAL], pageName: ' ' }).ok, false, 'blank page name');
  assert.equal(store.state().dirty, false);
  store.close();
});

await check('addProfile never reuses a profile ID, and a repeated deck makes one layout', async () => {
  const ids = ['beef', 'beef', 'cafe'];
  const store = await openStore(await configFile(EXAMPLE), 30, undefined, () => ids.shift() ?? 'ffff');
  // 'beef' is consumed by the first profile's own ID, so its page is 'pg_beef' too.
  assert.deepEqual(store.apply({ kind: 'addProfile', name: 'One', serials: [XL_SERIAL, XL_SERIAL], pageName: 'Main' }), {
    ok: true,
    result: { profileId: 'prof_beef' },
  });
  assert.deepEqual(Object.keys(store.state().config.profiles.prof_beef.layouts), [XL_SERIAL], 'a repeated serial is one layout');
  assert.deepEqual(store.apply({ kind: 'addProfile', name: 'Two', serials: [V2_SERIAL], pageName: 'Main' }), {
    ok: true,
    result: { profileId: 'prof_cafe' },
  });
  store.close();
});

await check('addLayout gives an uncovered deck a layout, and refuses one it already has', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  // prof_game covers the XL only.
  assert.equal(store.apply({ kind: 'addLayout', profile: 'prof_game', serial: XL_SERIAL, pageName: 'Main' }).ok, false, 'already covered');
  assert.deepEqual(store.apply({ kind: 'addLayout', profile: 'prof_game', serial: V2_SERIAL, pageName: 'Emotes' }), { ok: true, result: {} });
  assert.equal(store.apply({ kind: 'addLayout', profile: 'no-such-profile', serial: V2_SERIAL, pageName: 'Main' }).ok, false, 'unknown profile');
  await store.flush();
  const after = await fs.readFile(file, 'utf8');
  assert.equal(
    after,
    expected((c) => {
      c.profiles.prof_game.layouts[V2_SERIAL] = { startPage: 'pg_beef', pages: { pg_beef: { name: 'Emotes', buttons: {} } } };
    }),
  );
  store.close();
});

await check('a profile added in the editor is one the daemon accepts and can be switched to by name', async () => {
  const store = await openStore(await configFile(EXAMPLE));
  assert.equal(store.apply({ kind: 'addProfile', name: 'FFXIV', serials: [XL_SERIAL, V2_SERIAL], pageName: 'Main' }).ok, true);
  const config = store.state().config;
  // The store only accepts an edit validateConfig passes, but check the two
  // resolutions a `profile` key depends on, by the daemon's own functions.
  assert.equal(resolveProfile(config, 'FFXIV'), 'prof_beef', 'by name');
  assert.equal(resolveProfile(config, 'prof_beef'), 'prof_beef', 'by ID');
  store.close();
});

console.log('rename page');

await check('renaming a page takes links that reached it by name to the new name, and leaves ID links alone', async () => {
  // The editor writes IDs, but a hand-written link uses the name — and a
  // startPage may too. They follow the page in the form they were written: a
  // name stays a name, so the file stays readable.
  const byName: Config = {
    profiles: {
      p1: {
        layouts: {
          [XL.serial]: {
            startPage: 'Combat',
            pages: {
              home: {
                name: 'Home',
                buttons: {
                  '0': { action: { type: 'page', to: 'Combat' } },
                  '1': { action: { type: 'page', to: 'combat' } },
                },
              },
              combat: {
                name: 'Combat',
                buttons: {
                  '0': { onRelease: { type: 'page', to: 'Home' } },
                  '1': { action: { type: 'multi', steps: [{ type: 'page', to: 'Combat' }] } },
                },
              },
            },
          },
        },
      },
    },
  };
  const store = await openStore(await configFile(serializeConfig(byName)));
  assert.equal(store.apply({ kind: 'renamePage', profile: 'p1', serial: XL.serial, page: 'combat', name: 'Battle' }).ok, true);
  const layout = store.state().config.profiles.p1.layouts[XL.serial];
  assert.equal(layout.pages.combat.name, 'Battle');
  assert.equal(layout.startPage, 'Battle', 'startPage follows the name');
  assert.deepEqual(layout.pages.home.buttons['0'].action, { type: 'page', to: 'Battle' }, 'a name link follows the name');
  assert.deepEqual(layout.pages.home.buttons['1'].action, { type: 'page', to: 'combat' }, 'an ID link is left as it was');
  assert.deepEqual(layout.pages.combat.buttons['1'].action, { type: 'multi', steps: [{ type: 'page', to: 'Battle' }] }, 'inside a multi too');
  // A link to a *different* page is untouched.
  assert.deepEqual(layout.pages.combat.buttons['0'].onRelease, { type: 'page', to: 'Home' });
  // And the daemon still resolves everything to the same page.
  assert.equal(startPageOf(layout), 'combat');
  assert.equal(resolvePage(layout, 'Battle'), 'combat');
  store.close();
});

await check('a rename that changes nothing writes nothing, and a config using IDs is untouched', async () => {
  const store = await openStore(await configFile(EXAMPLE));
  // Same name again.
  assert.equal(store.apply({ kind: 'renamePage', profile: 'default', serial: XL.serial, page: 'main', name: 'Main' }).ok, true);
  assert.equal(store.state().dirty, false, 'no write for a no-op rename');
  // A real rename of a page nothing links to by name leaves other keys alone.
  assert.equal(store.apply({ kind: 'renamePage', profile: 'default', serial: XL.serial, page: 'main', name: 'Home' }).ok, true);
  const layout = store.state().config.profiles.default.layouts[XL.serial];
  assert.equal(layout.pages.main.name, 'Home');
  // Only links to the *renamed* page are pinned; this one points at Games, so
  // renaming Main must leave it exactly as it was.
  assert.deepEqual(layout.pages.main.buttons['24'].action, { type: 'page', to: 'Games' }, 'a link to another page is untouched');
  store.close();
});

await check('renaming refuses a clash, a blank name, and an unknown page', async () => {
  const store = await openStore(await configFile(EXAMPLE));
  const where = { kind: 'renamePage' as const, profile: 'default', serial: XL.serial };
  assert.equal(store.apply({ ...where, page: 'main', name: 'Games' }).ok, false, "another page's name");
  assert.equal(store.apply({ ...where, page: 'main', name: 'games' }).ok, false, "another page's ID");
  assert.equal(store.apply({ ...where, page: 'main', name: '   ' }).ok, false, 'blank');
  assert.equal(store.apply({ ...where, page: 'nope', name: 'X' }).ok, false, 'unknown page');
  // Its own ID is allowed — validateConfig only refuses a name that is *another* entry's ID.
  assert.equal(store.apply({ ...where, page: 'main', name: 'main' }).ok, true);
  store.close();
});

console.log('rename profile');

/** Two profiles on two decks, linked to each other by name and by ID, in keys, a multi and startProfile. */
function profileLinkConfig(): Config {
  return {
    version: 2,
    startProfile: 'Raid',
    profiles: {
      home: {
        name: 'Home',
        layouts: {
          [XL.serial]: {
            pages: {
              main: {
                name: 'Main',
                buttons: {
                  '0': { label: 'Raid', action: { type: 'profile', to: 'Raid' } },
                  '1': { action: { type: 'profile', to: 'prof_raid' } },
                  '2': { action: { type: 'multi', steps: [{ type: 'hotkey', keys: 'f1' }, { type: 'profile', to: 'Raid' }] } },
                },
              },
            },
          },
        },
      },
      prof_raid: {
        name: 'Raid',
        layouts: {
          [V2_SERIAL]: {
            pages: { main: { name: 'Main', buttons: { '4': { onRelease: { type: 'profile', to: 'Home' } } } } },
          },
        },
      },
    },
  };
}

await check('renaming a profile takes name links everywhere in the config to the new name, and leaves ID links alone', async () => {
  const store = await openStore(await configFile(serializeConfig(profileLinkConfig())));
  assert.equal(store.apply({ kind: 'renameProfile', profile: 'prof_raid', name: 'Savage' }).ok, true);
  const config = store.state().config;
  assert.equal(config.profiles.prof_raid.name, 'Savage');
  assert.equal(config.startProfile, 'Savage', 'startProfile follows the name');
  const main = config.profiles.home.layouts[XL.serial].pages.main.buttons;
  assert.deepEqual(main['0'], { label: 'Raid', action: { type: 'profile', to: 'Savage' } }, 'a name link in another profile follows; the label is not touched');
  assert.deepEqual(main['1'].action, { type: 'profile', to: 'prof_raid' }, 'an ID link is left as it was');
  assert.deepEqual(main['2'].action, { type: 'multi', steps: [{ type: 'hotkey', keys: 'f1' }, { type: 'profile', to: 'Savage' }] }, 'inside a multi too');
  // A link to the *other* profile is untouched.
  assert.deepEqual(config.profiles.prof_raid.layouts[V2_SERIAL].pages.main.buttons['4'].onRelease, { type: 'profile', to: 'Home' });
  // The daemon resolves every one of them to the same profile as before.
  assert.equal(startProfileOf(config), 'prof_raid');
  assert.equal(resolveProfile(config, 'Savage'), 'prof_raid');
  assert.equal(resolveProfile(config, 'Raid'), null, 'the old name no longer resolves, so nothing may still use it');
  store.close();
});

await check('renaming a profile nothing links to by name changes only its name; the same name again writes nothing', async () => {
  const store = await openStore(await configFile(serializeConfig(profileLinkConfig())));
  assert.equal(store.apply({ kind: 'renameProfile', profile: 'prof_raid', name: 'Raid' }).ok, true);
  assert.equal(store.state().dirty, false, 'no write for a no-op rename');
  // With only an ID link left pointing at Raid, a rename is exactly one changed field.
  const idOnly = profileLinkConfig();
  delete idOnly.startProfile;
  idOnly.profiles.home.layouts[XL.serial].pages.main.buttons = { '1': { action: { type: 'profile', to: 'prof_raid' } } };
  const second = await openStore(await configFile(serializeConfig(idOnly)));
  assert.equal(second.apply({ kind: 'renameProfile', profile: 'prof_raid', name: 'Savage' }).ok, true);
  const after = structuredClone(idOnly);
  after.profiles.prof_raid.name = 'Savage';
  assert.deepEqual(second.state().config, after, 'anything beyond the name changed');
  store.close();
  second.close();
});

await check('renaming a profile refuses a clash, a blank name, and an unknown profile', async () => {
  const store = await openStore(await configFile(serializeConfig(profileLinkConfig())));
  const rename = (profile: string, name: string) => store.apply({ kind: 'renameProfile', profile, name });
  assert.equal(rename('prof_raid', 'Home').ok, false, "another profile's name");
  assert.equal(rename('prof_raid', 'home').ok, false, "another profile's ID");
  assert.equal(rename('prof_raid', '  ').ok, false, 'blank');
  assert.equal(rename('nope', 'X').ok, false, 'unknown profile');
  const clash = rename('prof_raid', 'Home');
  assert.equal(clash.ok === false && clash.error, 'there is already a profile called "Home"', "the editor's own message, not validateConfig's");
  // Its own ID is allowed — validateConfig only refuses a name that is *another* entry's ID.
  assert.equal(rename('prof_raid', 'prof_raid').ok, true);
  assert.equal(resolveProfile(store.state().config, store.state().config.startProfile!), 'prof_raid');
  store.close();
});

await check('an edit this editor does not know is refused with why, never reported as done', async () => {
  // A window newer than the main process sends edits the main process has no
  // case for (the editor survives an install in the tray). Falling through
  // the switch would change nothing and report success.
  const store = await openStore(await configFile(serializeConfig(profileLinkConfig())));
  const result = store.apply({ kind: 'somethingNewer', profile: 'prof_raid' } as unknown as Edit);
  assert.equal(result.ok, false, 'an unknown edit was reported as done');
  assert.match(result.ok === false ? result.error : '', /quit it from the tray menu and start it again/);
  assert.equal(store.state().dirty, false);
  store.close();
});

console.log('delete profile');

const DA = 'DECK-A';
const DB = 'DECK-B';

/**
 * Two decks, three profiles. "Raid" is linked to by name, by ID, inside a
 * multi and from an onRelease, across two other profiles; deck B is covered by
 * Raid alone; startProfile names Raid by name; and home's "second" page can
 * only be left by a key that switches to Raid.
 */
function deleteFixture(): Config {
  return {
    version: 2,
    startProfile: 'Raid',
    profiles: {
      home: {
        name: 'Home',
        layouts: {
          [DA]: {
            startPage: 'main',
            pages: {
              main: {
                name: 'Main',
                buttons: {
                  '0': { label: 'Raid', action: { type: 'profile', to: 'Raid' } },
                  '1': { action: { type: 'profile', to: 'prof_raid' } },
                  '2': { icon: '~/icons/both.png', label: 'Both', action: { type: 'multi', steps: [{ type: 'hotkey', keys: 'f1' }, { type: 'profile', to: 'Raid' }] } },
                  '3': { action: { type: 'multi', steps: [{ type: 'profile', to: 'Raid' }] } },
                  '5': { action: { type: 'page', to: 'second' } },
                },
              },
              second: { name: 'Second', buttons: { '4': { label: 'To Raid', action: { type: 'profile', to: 'Raid' } } } },
            },
          },
        },
      },
      prof_raid: {
        name: 'Raid',
        layouts: {
          [DA]: { pages: { pg_a: { name: 'Main', buttons: {} } } },
          [DB]: { pages: { pg_b: { name: 'Main', buttons: {} } } },
        },
      },
      prof_alt: {
        name: 'Alt',
        layouts: { [DA]: { pages: { alt: { name: 'Alt', buttons: { '6': { onRelease: { type: 'profile', to: 'Raid' } } } } } } },
      },
    },
  };
}

const deleteRaid = { kind: 'deleteProfile' as const, profile: 'prof_raid', pageName: 'Main' };

await check('deleting a profile takes the switch off keys everywhere, keeping icon and label, and leaves the rest alone', async () => {
  const store = await openStore(await configFile(serializeConfig(deleteFixture())));
  assert.equal(store.apply(deleteRaid).ok, true);
  const config = store.state().config;
  assert.equal(config.profiles.prof_raid, undefined, 'the profile is still there');
  const main = config.profiles.home.layouts[DA].pages.main.buttons;
  assert.deepEqual(main['0'], { label: 'Raid' }, 'the key keeps its label and loses the switch');
  assert.equal(main['1'], undefined, 'an ID link with nothing else on the key should go entirely');
  assert.deepEqual(main['2'], { icon: '~/icons/both.png', label: 'Both', action: { type: 'multi', steps: [{ type: 'hotkey', keys: 'f1' }] } }, 'a multi should lose only the step, keeping icon and label');
  assert.equal(main['3'], undefined, 'a multi with nothing left should go');
  assert.deepEqual(main['5'], { action: { type: 'page', to: 'second' } }, 'an unrelated key was touched');
  assert.deepEqual(config.profiles.home.layouts[DA].pages.second.buttons['4'], { label: 'To Raid' }, 'the key keeps its label and loses the switch');
  assert.deepEqual(config.profiles.prof_alt.layouts[DA].pages.alt.buttons, {}, 'an onRelease switch should go, and an empty key with it');
});

await check('a deck the deleted profile alone covered gets a fresh named page in the start profile, and startProfile moves', async () => {
  const store = await openStore(await configFile(serializeConfig(deleteFixture())));
  assert.equal(store.apply(deleteRaid).ok, true);
  const config = store.state().config;
  assert.equal(config.startProfile, 'home', 'startProfile named Raid and should have moved');
  const fresh = config.profiles.home.layouts[DB];
  assert.ok(fresh, 'deck B is covered by no profile: it would go dark');
  assert.deepEqual(Object.values(fresh.pages), [{ name: 'Main', buttons: {} }]);
  assert.equal(fresh.startPage, Object.keys(fresh.pages)[0], 'the fresh layout should start on its page');
  // Deck A was covered by two other profiles, so it needs nothing.
  assert.deepEqual(Object.keys(config.profiles.home.layouts).sort(), [DA, DB].sort());
  // What the daemon does with it: both decks resolve to a layout on a restart.
  assert.equal(startProfileOf(config), 'home');
  for (const serial of [DA, DB]) assert.ok(config.profiles[startProfileOf(config)].layouts[serial], `${serial} has no layout in the start profile`);
});

await check('the plan says exactly what the delete does, and changes nothing itself', async () => {
  const config = deleteFixture();
  const before = structuredClone(config);
  const plan = planProfileDeletion(config, 'prof_raid');
  assert.deepEqual(config, before, 'planning changed the config');
  assert.deepEqual(plan.freshLayouts, [DB]);
  assert.equal(plan.freshLayoutsIn, 'home');
  assert.equal(plan.startProfileMovesTo, 'home');
  assert.deepEqual(
    plan.links.map((l) => `${l.profile}/${l.serial}/${l.page}/${l.key}/${l.where}${l.inMulti ? '/multi' : ''}`),
    ['home/DECK-A/main/0/action', 'home/DECK-A/main/1/action', 'home/DECK-A/main/2/action/multi', 'home/DECK-A/main/3/action/multi', 'home/DECK-A/second/4/action', 'prof_alt/DECK-A/alt/6/onRelease'],
  );
  // The page whose only way off was a switch to Raid; main keeps its page key.
  assert.deepEqual(plan.stranded, [{ profile: 'home', serial: DA, page: 'second' }]);
  // And the same delete through the store leaves the config the plan described.
  const store = await openStore(await configFile(serializeConfig(deleteFixture())));
  assert.equal(store.apply(deleteRaid).ok, true);
  const after = store.state().config;
  assert.deepEqual(Object.keys(after.profiles.home.layouts), [DA, DB]);
  assert.equal(after.startProfile, plan.startProfileMovesTo);
});

await check('a page already with no way off is not reported as newly stranded', async () => {
  const config = deleteFixture();
  // "second" loses its only exit either way: take it out first.
  delete config.profiles.home.layouts[DA].pages.second.buttons['4'];
  const plan = planProfileDeletion(config, 'prof_raid');
  assert.deepEqual(plan.stranded, [], `reported ${JSON.stringify(plan.stranded)}`);
});

await check('nothing moves that does not have to: startProfile by ID elsewhere, and a deck covered by another profile', async () => {
  const config = deleteFixture();
  config.startProfile = 'home';
  config.profiles.prof_alt.layouts[DB] = { pages: { altb: { name: 'Alt', buttons: {} } } };
  const store = await openStore(await configFile(serializeConfig(config)));
  assert.equal(store.apply(deleteRaid).ok, true);
  const after = store.state().config;
  assert.equal(after.startProfile, 'home', 'startProfile moved when it did not have to');
  assert.equal(after.profiles.home.layouts[DB], undefined, 'deck B is covered by Alt: it needs no fresh layout');
  const plan = planProfileDeletion(config, 'prof_raid');
  assert.deepEqual(plan.freshLayouts, []);
  assert.equal(plan.startProfileMovesTo, null);
});

await check('the last profile cannot be deleted, and an unknown one is refused', async () => {
  const one = deleteFixture();
  delete one.profiles.home;
  delete one.profiles.prof_alt;
  one.startProfile = 'prof_raid';
  const store = await openStore(await configFile(serializeConfig(one)));
  const only = Object.keys(store.state().config.profiles);
  assert.deepEqual(only, ['prof_raid'], 'this check needs a config with exactly one profile');
  const refused = store.apply({ kind: 'deleteProfile', profile: only[0], pageName: 'Main' });
  assert.equal(refused.ok, false);
  assert.match(refused.ok === false ? refused.error : '', /at least one/);
  assert.equal(store.apply({ kind: 'deleteProfile', profile: 'nope', pageName: 'Main' }).ok, false, 'unknown profile');
  assert.equal(store.state().dirty, false, 'a refused delete wrote something');
});

console.log('delete page');

await check('deleting a page takes the navigation off keys that pointed at it, keeping icon and label', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  // XL "main" key 24 is { label: "Games", background, action: page -> "Games" },
  // linked by the page's *name*, not its ID.
  assert.deepEqual(store.apply({ kind: 'deletePage', profile: 'default', serial: XL_SERIAL, page: 'games' }), { ok: true, result: {} });
  await store.flush();
  assert.equal(
    await fs.readFile(file, 'utf8'),
    expected((c) => {
      const layout = c.profiles.default.layouts[XL_SERIAL];
      delete layout.pages.games;
      delete layout.pages.main.buttons['24'].action;
    }),
  );
  const key24 = store.state().config.profiles.default.layouts[XL_SERIAL].pages.main.buttons['24'];
  assert.deepEqual(key24, { label: 'Games', background: '#2a1f3d' }, 'the key still looks placed');
  store.close();
});

await check('a startPage naming the deleted page moves, and "back" keys are not links', async () => {
  const store = await openStore(await configFile(EXAMPLE));
  assert.equal(store.apply({ kind: 'deletePage', profile: 'default', serial: XL_SERIAL, page: 'main' }).ok, true);
  const layout = store.state().config.profiles.default.layouts[XL_SERIAL];
  assert.equal(layout.startPage, 'games', 'startPage moved to the page that is left');
  assert.equal(startPageOf(layout), 'games', "the daemon's own startPageOf agrees");
  // { type: "page", back: true } names no page, so it is not a link to anything.
  assert.deepEqual(layout.pages.games.buttons['0'].action, { type: 'page', back: true });
  store.close();
});

await check("a layout's last page cannot be deleted, and an unknown page is refused", async () => {
  const store = await openStore(await configFile(EXAMPLE));
  // prof_game covers the XL with one page, and its startPage names it ("Hotbar").
  const last = store.apply({ kind: 'deletePage', profile: 'prof_game', serial: XL_SERIAL, page: 'pg_hotbar' });
  assert.equal(last.ok, false);
  assert.match(last.ok ? '' : last.error, /at least one page/);
  assert.equal(store.apply({ kind: 'deletePage', profile: 'default', serial: XL_SERIAL, page: 'nope' }).ok, false, 'unknown page');
  assert.equal(store.state().dirty, false, 'a refused delete changes nothing');
  store.close();
});

await check('only the layout that owns the page is scanned, and a multi loses just the step that pointed there', async () => {
  const OTHER = 'SERIAL-B';
  const linked: Config = {
    profiles: {
      p1: {
        layouts: {
          [XL_SERIAL]: {
            startPage: 'home',
            pages: {
              home: {
                name: 'Home',
                buttons: {
                  // by ID, by name, on release, and one step of a macro
                  '0': { label: 'A', action: { type: 'page', to: 'combat' } },
                  '1': { label: 'B', action: { type: 'page', to: 'Combat' } },
                  '2': { label: 'C', onRelease: { type: 'page', to: 'combat' } },
                  '3': {
                    label: 'D',
                    action: { type: 'multi', steps: [{ type: 'audio.micMute' }, { type: 'page', to: 'Combat' }] },
                  },
                  '4': { label: 'E', action: { type: 'page', to: 'home' } },
                },
              },
              combat: { name: 'Combat', buttons: { '0': { action: { type: 'page', back: true } } } },
            },
          },
          // Another deck with a page of the same ID *and* name — normal: "main"
          // on every deck is common. Its key resolves inside
          // its own layout, so deleting this one must not touch it.
          [OTHER]: {
            startPage: 'own',
            pages: {
              own: { name: 'Own', buttons: { '0': { label: 'Mine', action: { type: 'page', to: 'Combat' } } } },
              combat: { name: 'Combat', buttons: {} },
            },
          },
        },
      },
    },
  };
  const store = await openStore(await configFile(serializeConfig(linked)));
  assert.equal(store.apply({ kind: 'deletePage', profile: 'p1', serial: XL_SERIAL, page: 'combat' }).ok, true);
  const after = store.state().config.profiles.p1;
  const home = after.layouts[XL_SERIAL].pages.home.buttons;
  assert.deepEqual(home['0'], { label: 'A' }, 'linked by ID');
  assert.deepEqual(home['1'], { label: 'B' }, 'linked by name');
  assert.deepEqual(home['2'], { label: 'C' }, 'linked on release');
  assert.deepEqual(home['3'], { label: 'D', action: { type: 'multi', steps: [{ type: 'audio.micMute' }] } }, 'the macro keeps its other step');
  assert.deepEqual(home['4'], { label: 'E', action: { type: 'page', to: 'home' } }, 'a link to another page is untouched');
  assert.deepEqual(
    after.layouts[OTHER].pages.own.buttons['0'],
    { label: 'Mine', action: { type: 'page', to: 'Combat' } },
    "another deck's layout, with a page of the same ID and name, is not scanned",
  );
  assert.ok(after.layouts[OTHER].pages.combat, "and its own page of that ID is still there");
  store.close();
});

await check('a multi whose only step pointed at the page loses the action, not an empty macro', async () => {
  const one: Config = {
    profiles: {
      p1: {
        layouts: {
          [XL_SERIAL]: {
            startPage: 'home',
            pages: {
              home: { buttons: { '0': { icon: '~/x.png', action: { type: 'multi', steps: [{ type: 'page', to: 'combat' }] } } } },
              combat: { buttons: {} },
            },
          },
        },
      },
    },
  };
  const store = await openStore(await configFile(serializeConfig(one)));
  assert.equal(store.apply({ kind: 'deletePage', profile: 'p1', serial: XL_SERIAL, page: 'combat' }).ok, true);
  assert.deepEqual(store.state().config.profiles.p1.layouts[XL_SERIAL].pages.home.buttons['0'], { icon: '~/x.png' });
  store.close();
});

await check("the confirmation's preview matches what the delete actually does", async () => {
  // pageDeletion (renderer, for the dialog) and applyEdit (main, authoritative)
  // each decide where the start page lands. This is what stops them drifting.
  // Three pages, so "the first page that is left" is a different answer from
  // "the last one": with two, every choice of remaining page coincides.
  const three: Config = {
    profiles: {
      p1: {
        layouts: {
          [XL_SERIAL]: {
            startPage: 'a',
            pages: {
              a: { name: 'A', buttons: { '0': { action: { type: 'page', to: 'b' } } } },
              b: { name: 'B', buttons: { '0': { action: { type: 'page', to: 'A' } } } },
              c: { name: 'C', buttons: {} },
            },
          },
        },
      },
    },
  };
  const cases: Array<[string, string, string, string]> = [
    [EXAMPLE, 'default', XL_SERIAL, 'games'],
    [EXAMPLE, 'default', XL_SERIAL, 'main'],
    [EXAMPLE, 'prof_game', XL_SERIAL, 'pg_hotbar'],
    [serializeConfig(three), 'p1', XL_SERIAL, 'a'],
  ];
  for (const [text, profile, serial, page] of cases) {
    const store = await openStore(await configFile(text));
    const before = store.state().config;
    const preview = pageDeletion(before, profile, serial, page)!;
    const layoutBefore = before.profiles[profile].layouts[serial];
    const startedOn = startPageOf(layoutBefore);
    const result = store.apply({ kind: 'deletePage', profile, serial, page });

    if (preview.refusal !== null) {
      assert.equal(result.ok, false, `${page}: preview refused but the edit went through`);
      store.close();
      continue;
    }
    assert.equal(result.ok, true, `${page}: preview allowed it but the edit failed`);
    const layoutAfter = store.state().config.profiles[profile].layouts[serial];
    assert.equal(startPageOf(layoutAfter), preview.startPageAfter ?? startedOn, `${page}: start page`);
    for (const link of preview.links) {
      const button = layoutAfter.pages[link.page].buttons[link.key];
      const action = button?.[link.where];
      const stillThere = action?.type === 'page' || (action?.type === 'multi' && JSON.stringify(action.steps).includes('"page"'));
      assert.equal(stillThere, false, `${page}: ${link.page} key ${link.key} kept its navigation`);
    }
    store.close();
  }
});

async function exitShapedEdit(label: string, text: string): Promise<void> {
  await check(`${label}: a new page with hotkeys and icons diffs only inside the new page`, async () => {
    const parsed = JSON.parse(text) as Config;
    const profile = Object.keys(parsed.profiles)[0];
    const serial = Object.keys(parsed.profiles[profile].layouts)[0];
    const file = await configFile(text);
    const store = await openStore(file);
    const r = store.apply({ kind: 'addPage', profile, serial, name: 'Store test page' });
    assert.equal(r.ok, true, JSON.stringify(r));
    const page = (r as { result: { pageId: string } }).result.pageId;
    for (let i = 0; i < 9; i++) {
      const loc = { profile, serial, page, key: String(i) };
      store.apply({ kind: 'setAction', at: loc, action: { type: 'hotkey', keys: `ctrl+${i + 1}` } });
      store.apply({ kind: 'setIcon', at: loc, icon: { kind: 'file', path: `${HOME}/Pictures/icons/FFXIV/IconKit Battle(Set)/14_BEAR/Bolt_${i}.png` } });
      store.apply({ kind: 'setLabel', at: loc, label: `B${i}` });
    }
    await store.flush();
    const after = await fs.readFile(file, 'utf8');
    const d = await diff(text, after);
    // The only line that may change outside the new page is the closing
    // brace before it, which gains a comma.
    assert.ok(d.removed <= 1, `removed ${d.removed}: ${d.removedLines.join(' | ')}`);
    for (const line of d.removedLines) assert.match(line, /^-\s*}$/);
    const afterParsed = JSON.parse(after) as Config;
    delete afterParsed.profiles[profile].layouts[serial].pages[page];
    assert.equal(serializeConfig(afterParsed), text, 'everything outside the new page is byte-identical');
    console.log(`       (${d.added} lines added, ${d.removed} removed)`);
    store.close();
  });
}

/**
 * Every key whose action is not a hotkey (or that has onRelease): set a new
 * icon and label, then remove both — the action, onRelease and every other
 * field must come through untouched.
 */
async function iconAndLabelOnOtherActions(label: string, text: string): Promise<void> {
  await check(`${label}: icon and label edits on non-hotkey keys leave their actions and other fields untouched`, async () => {
    const parsed = JSON.parse(text) as Config;
    const keys: ButtonLocation[] = [];
    for (const [profile, p] of Object.entries(parsed.profiles)) {
      for (const [serial, layout] of Object.entries(p.layouts)) {
        for (const [page, pageDef] of Object.entries(layout.pages)) {
          for (const [index, button] of Object.entries(pageDef.buttons)) {
            if ((button.action && button.action.type !== 'hotkey') || button.onRelease) {
              keys.push({ profile, serial, page, key: index });
            }
          }
        }
      }
    }
    assert.ok(keys.length > 0, 'the config has no non-hotkey keys, so this checks nothing');
    const types = new Set(keys.map((k) => parsed.profiles[k.profile].layouts[k.serial].pages[k.page].buttons[k.key].action?.type));
    console.log(`       (${keys.length} keys: ${[...types].join(', ')})`);

    const buttonOf = (c: Config, k: ButtonLocation) => c.profiles[k.profile].layouts[k.serial].pages[k.page].buttons[k.key];
    const file = await configFile(text);
    const store = await openStore(file);

    // 1. New icon and label on every one of them.
    for (const k of keys) {
      assert.equal(store.apply({ kind: 'setIcon', at: k, icon: { kind: 'file', path: `${HOME}/Pictures/icons/new ${k.key}.png` } }).ok, true);
      assert.equal(store.apply({ kind: 'setLabel', at: k, label: `new ${k.key}` }).ok, true);
    }
    await store.flush();
    const afterSet = await fs.readFile(file, 'utf8');
    const expectedSet = JSON.parse(text) as Config;
    for (const k of keys) {
      const b = buttonOf(expectedSet, k);
      b.icon = `~/Pictures/icons/new ${k.key}.png`;
      b.label = `new ${k.key}`;
    }
    assert.equal(afterSet, serializeConfig(expectedSet), 'set: file differs from the same change applied directly');
    const setParsed = JSON.parse(afterSet) as Config;
    for (const k of keys) {
      const before = buttonOf(parsed, k);
      const now = buttonOf(setParsed, k);
      assert.deepEqual(now.action, before.action, `action changed on ${JSON.stringify(k)}`);
      assert.deepEqual(now.onRelease, before.onRelease, `onRelease changed on ${JSON.stringify(k)}`);
      const { icon: _i1, label: _l1, ...restNow } = now;
      const { icon: _i2, label: _l2, ...restBefore } = before;
      assert.deepEqual(restNow, restBefore, `another field changed on ${JSON.stringify(k)}`);
    }

    // 2. Remove both again: every key keeps its action, so none disappears.
    for (const k of keys) {
      assert.equal(store.apply({ kind: 'setIcon', at: k, icon: { kind: 'default' } }).ok, true);
      assert.equal(store.apply({ kind: 'setLabel', at: k, label: null }).ok, true);
    }
    await store.flush();
    const cleared = JSON.parse(await fs.readFile(file, 'utf8')) as Config;
    for (const k of keys) {
      const before = buttonOf(parsed, k);
      const now = buttonOf(cleared, k);
      assert.ok(now, `key removed entirely: ${JSON.stringify(k)}`);
      assert.deepEqual(now.action, before.action);
      assert.deepEqual(now.onRelease, before.onRelease);
      assert.equal(now.icon, undefined);
      assert.equal(now.label, undefined);
    }
    store.close();
  });
}

await exitShapedEdit('example config', EXAMPLE);
await iconAndLabelOnOtherActions('example config', EXAMPLE);
if (process.env.DECKHAND_TEST_REAL_CONFIG) {
  const real = await fs.readFile(process.env.DECKHAND_TEST_REAL_CONFIG, 'utf8');
  await exitShapedEdit('copy of a real config', real);
  await iconAndLabelOnOtherActions('copy of a real config', real);
}

console.log('saving');

await check('a burst of edits is written once, after the debounce', async () => {
  const file = await configFile(EXAMPLE);
  let saves = 0;
  let wasDirty = false;
  const store = await openStore(file, 60, (s) => {
    if (wasDirty && !s.dirty) saves++;
    wasDirty = s.dirty;
  });
  for (let i = 0; i < 20; i++) {
    store.apply({ kind: 'setLabel', at: at(3), label: `L${i}` });
    await sleep(5);
  }
  assert.equal(saves, 0, 'saved during the burst');
  await sleep(250);
  assert.equal(saves, 1);
  assert.equal(xlMain(JSON.parse(await fs.readFile(file, 'utf8')))['3'].label, 'L19');
  store.close();
});

await check('one save is exactly one daemon reload, and no temporary file is left', async () => {
  const file = await configFile(EXAMPLE, WATCHED_DIR);
  let reloads = 0;
  const stop = watchConfig(() => reloads++);
  await sleep(100);
  const store = await openStore(file);
  for (let n = 0; n < 3; n++) {
    const inode = (await fs.stat(file)).ino;
    store.apply({ kind: 'setLabel', at: at(3), label: `reload ${n}` });
    await store.flush();
    // A new inode means the file was replaced by rename, not rewritten in place.
    assert.notEqual((await fs.stat(file)).ino, inode, 'written in place, not by temp file and rename');
    await sleep(600); // past the daemon watcher's 250 ms debounce
  }
  assert.equal(reloads, 3);
  assert.deepEqual(await fs.readdir(WATCHED_DIR), ['config.json']);
  store.close();
  stop();
});

await check('the file keeps its permissions', async () => {
  const file = await configFile(EXAMPLE);
  await fs.chmod(file, 0o600);
  const store = await openStore(file);
  store.apply({ kind: 'setLabel', at: at(3), label: 'mode' });
  await store.flush();
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  store.close();
});

await check("the editor's own write is not seen as an outside change", async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  store.apply({ kind: 'setLabel', at: at(3), label: 'own write' });
  await store.flush();
  await sleep(300);
  const s = store.state();
  assert.equal(s.conflict, null);
  assert.equal(s.fileError, null);
  assert.equal(s.dirty, false);
  store.close();
});

console.log('changes made outside the editor');

const outside = expected((c) => (xlMain(c)['3'] = { label: 'from outside' }));

await check('with nothing unsaved, an outside change is reloaded silently', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  await fs.writeFile(file, outside);
  await sleep(300);
  assert.equal(xlMain(store.state().config)['3'].label, 'from outside');
  assert.equal(store.state().conflict, null);
  assert.equal(await fs.readFile(file, 'utf8'), outside, 'the editor wrote back');
  store.close();
});

await check('with unsaved edits, an outside change is a conflict and the file is not overwritten', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 5000);
  store.apply({ kind: 'setLabel', at: at(4), label: 'mine' });
  await fs.writeFile(file, outside);
  await sleep(300);
  assert.notEqual(store.state().conflict, null);
  assert.equal(store.apply({ kind: 'setLabel', at: at(5), label: 'blocked' }).ok, false, 'edits blocked');
  await store.flush();
  assert.equal(await fs.readFile(file, 'utf8'), outside);
  store.close();
});

await check('resolving a conflict with "file" takes the outside version and discards unsaved edits', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 5000);
  store.apply({ kind: 'setLabel', at: at(4), label: 'mine' });
  await fs.writeFile(file, outside);
  await sleep(300);
  await store.resolveConflict('file');
  const s = store.state();
  assert.equal(s.conflict, null);
  assert.equal(s.dirty, false);
  assert.equal(xlMain(s.config)['3'].label, 'from outside');
  assert.equal(xlMain(s.config)['4'], undefined);
  assert.equal(await fs.readFile(file, 'utf8'), outside);
  store.close();
});

await check('resolving a conflict with "mine" writes the editor version', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 5000);
  store.apply({ kind: 'setLabel', at: at(4), label: 'mine' });
  await fs.writeFile(file, outside);
  await sleep(300);
  await store.resolveConflict('mine');
  assert.equal(await fs.readFile(file, 'utf8'), expected((c) => (xlMain(c)['4'] = { label: 'mine' })));
  assert.equal(store.state().dirty, false);
  store.close();
});

await check('an outside write landing just before a save is caught as a conflict, not overwritten', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 5000);
  store.apply({ kind: 'setLabel', at: at(4), label: 'mine' });
  await fs.writeFile(file, outside);
  await store.flush(); // before the watcher has reported anything
  assert.notEqual(store.state().conflict, null);
  assert.equal(await fs.readFile(file, 'utf8'), outside);
  store.close();
});

await check('an invalid file on disk blocks editing and is never overwritten; fixing it recovers', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  const broken = EXAMPLE.slice(0, 200);
  await fs.writeFile(file, broken);
  await sleep(300);
  assert.match(store.state().fileError ?? '', /not valid JSON/);
  assert.equal(store.apply({ kind: 'setLabel', at: at(3), label: 'x' }).ok, false);
  await store.flush();
  assert.equal(await fs.readFile(file, 'utf8'), broken);
  await fs.writeFile(file, outside);
  await sleep(300);
  assert.equal(store.state().fileError, null);
  assert.equal(xlMain(store.state().config)['3'].label, 'from outside');
  store.close();
});

console.log('an edit made while a save is being written');

/**
 * Run `edit` once, inside the next write of `file`: after the store has serialised what it writes and before the
 * rename lands — where a person's next edit arrives while a save is under way (about 44 ms on an idle NVMe, measured).
 */
function duringNextWrite(file: string, edit: () => void): { ran: () => boolean; restore: () => void } {
  const realRename = fs.rename;
  let ran = false;
  fs.rename = (async (...args: Parameters<typeof realRename>) => {
    if (!ran && String(args[1]) === file) {
      ran = true;
      edit();
    }
    return realRename(...args);
  }) as typeof realRename;
  return { ran: () => ran, restore: () => (fs.rename = realRename) };
}
const labelsOnDisk = async (file: string) => xlMain(JSON.parse(await fs.readFile(file, 'utf8')) as Config);

await check('an edit made while the autosave is being written is written too, never marked saved without it', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 30);
  await store.flush();
  const hook = duringNextWrite(file, () => store.apply({ kind: 'setLabel', at: at(4), label: 'B, mid-write' }));
  try {
    store.apply({ kind: 'setLabel', at: at(3), label: 'A' });
    for (let i = 0; i < 100 && !hook.ran(); i++) await sleep(10);
    assert.ok(hook.ran(), 'the autosave never wrote');
    await sleep(300); // long past B's own autosave
    const disk = await labelsOnDisk(file);
    assert.equal(disk['3']?.label, 'A');
    assert.equal(disk['4']?.label, 'B, mid-write', 'the edit made during the write was never written');
    assert.equal(store.state().dirty, false);
  } finally {
    hook.restore();
    store.close();
  }
});

await check('an edit made while flush() is writing is on disk when it resolves, so closing the store after it loses nothing', async () => {
  // What quitting (before-quit) and closing to the tray (release) do: flush, then close, which cancels any save to come.
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 60_000);
  await store.flush();
  const hook = duringNextWrite(file, () => store.apply({ kind: 'setLabel', at: at(4), label: 'B, mid-flush' }));
  try {
    store.apply({ kind: 'setLabel', at: at(3), label: 'A' });
    assert.equal(await store.flush(), true);
    assert.ok(hook.ran(), 'the flush never wrote');
    store.close();
    const disk = await labelsOnDisk(file);
    assert.equal(disk['3']?.label, 'A');
    assert.equal(disk['4']?.label, 'B, mid-flush', 'closing after the flush lost the edit made during its write');
  } finally {
    hook.restore();
    store.close();
  }
});

await check('an edit made while Keep my edits is writing is written too', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 60_000);
  await store.flush();
  store.apply({ kind: 'setLabel', at: at(3), label: 'mine' });
  await fs.writeFile(file, outside);
  await sleep(300);
  assert.notEqual(store.state().conflict, null, 'no conflict to resolve');
  const hook = duringNextWrite(file, () => store.apply({ kind: 'setLabel', at: at(4), label: 'B, mid-resolve' }));
  try {
    await store.resolveConflict('mine');
    assert.ok(hook.ran(), 'Keep my edits never wrote');
    store.close();
    const disk = await labelsOnDisk(file);
    assert.equal(disk['3']?.label, 'mine');
    assert.equal(disk['4']?.label, 'B, mid-resolve', 'the edit made during the write was never written');
  } finally {
    hook.restore();
    store.close();
  }
});

await check("an edit made while an import is being written is written too, and the import still succeeds", async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 60_000);
  await store.flush();
  const imported = JSON.parse(EXAMPLE) as Config;
  xlMain(imported)['3'] = { label: 'imported' };
  const hook = duringNextWrite(file, () => store.apply({ kind: 'setLabel', at: at(4), label: 'B, mid-import' }));
  try {
    await store.replace(imported, async () => {});
    assert.ok(hook.ran(), 'the import never wrote');
    store.close();
    const disk = await labelsOnDisk(file);
    assert.equal(disk['3']?.label, 'imported');
    assert.equal(disk['4']?.label, 'B, mid-import', "the edit made during the import's write was never written");
  } finally {
    hook.restore();
    store.close();
  }
});

await check('an import whose follow-up write fails still reports the import written, and keeps the edit unsaved', async () => {
  // A write that succeeded, then failed to write an edit made meanwhile, has still written: the import is on disk, so
  // replace() must not report it failed (the import's confirmation would say it failed), and a flush in the same case
  // resolves true, so showing a page still waits for the daemon's reload. The edit stays unsaved, the failure said.
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 60_000);
  await store.flush();
  const imported = JSON.parse(EXAMPLE) as Config;
  xlMain(imported)['3'] = { label: 'imported' };
  const realRename = fs.rename;
  let renames = 0;
  fs.rename = (async (...args: Parameters<typeof realRename>) => {
    if (String(args[1]) === file && ++renames === 1) store.apply({ kind: 'setLabel', at: at(4), label: 'B, mid-import' });
    else if (String(args[1]) === file) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return realRename(...args);
  }) as typeof realRename;
  try {
    await store.replace(imported, async () => {});
    const disk = await labelsOnDisk(file);
    assert.equal(disk['3']?.label, 'imported');
    assert.equal(disk['4']?.label, undefined, 'the follow-up write was not refused, so this proves nothing');
    assert.equal(store.state().dirty, true, 'the edit made during the import is not shown as unsaved');
    assert.match(store.state().saveError ?? '', /could not save config\.json/);
  } finally {
    fs.rename = realRename;
    store.close();
  }
});

await check('an edit made during the follow-up write is written too, and so on, before flush() resolves', async () => {
  // Not one retry: each write that saw an edit arrive writes again, until one sees none.
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 60_000);
  await store.flush();
  const realRename = fs.rename;
  let renames = 0;
  fs.rename = (async (...args: Parameters<typeof realRename>) => {
    if (String(args[1]) === file) {
      renames++;
      if (renames === 1) store.apply({ kind: 'setLabel', at: at(4), label: 'B, during the first write' });
      if (renames === 2) store.apply({ kind: 'setLabel', at: at(5), label: 'C, during the second' });
    }
    return realRename(...args);
  }) as typeof realRename;
  try {
    store.apply({ kind: 'setLabel', at: at(3), label: 'A' });
    assert.equal(await store.flush(), true);
    store.close();
    const disk = await labelsOnDisk(file);
    assert.deepEqual([disk['3']?.label, disk['4']?.label, disk['5']?.label], ['A', 'B, during the first write', 'C, during the second']);
    assert.equal(renames, 3, `${renames} writes, not one for A and one each for the edits made during the writes before`);
  } finally {
    fs.rename = realRename;
    store.close();
  }
});

await check('an outside write landing between two writes of one flush is a conflict, and is not overwritten', async () => {
  // The write after an edit made mid-write checks the file as the first did: another program's text is never written over.
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 60_000);
  await store.flush();
  const realRename = fs.rename;
  let first = true;
  fs.rename = (async (...args: Parameters<typeof realRename>) => {
    const result = await realRename(...args);
    if (first && String(args[1]) === file) {
      first = false;
      store.apply({ kind: 'setLabel', at: at(4), label: 'B, during the first write' });
      await fs.writeFile(file, outside); // another program, before the second write looks
    }
    return result;
  }) as typeof realRename;
  try {
    store.apply({ kind: 'setLabel', at: at(3), label: 'A' });
    assert.equal(await store.flush(), true, 'the first write is still reported');
    assert.notEqual(store.state().conflict, null, 'the outside write was not seen as a conflict');
    assert.equal(store.state().dirty, true, 'the edit made during the first write is not shown as unsaved');
    assert.equal(await fs.readFile(file, 'utf8'), outside, 'the outside write was written over');
  } finally {
    fs.rename = realRename;
    store.close();
  }
});

console.log('files the editor must not rewrite blindly');

await check('a file in another format is not saved until the reformat is acknowledged', async () => {
  const fourSpaces = JSON.stringify(JSON.parse(EXAMPLE), null, 4) + '\n';
  const file = await configFile(fourSpaces);
  const store = await openStore(file);
  assert.equal(store.state().reformatPending, true);
  store.apply({ kind: 'setLabel', at: at(3), label: 'reformat' });
  await store.flush();
  assert.equal(await fs.readFile(file, 'utf8'), fourSpaces);
  store.acknowledgeReformat();
  await store.flush();
  assert.equal(await fs.readFile(file, 'utf8'), expected((c) => (xlMain(c)['3'] = { label: 'reformat' })));
  store.close();
});

await check('an invalid config is refused at open — one with no profiles, not JSON, or absent', async () => {
  const noProfiles = await configFile(JSON.stringify({ decks: { X: { pages: { main: { buttons: {} } } } } }));
  await assert.rejects(openStore(noProfiles), /missing a "profiles" object/);
  await assert.rejects(openStore(await configFile('{')), /not valid JSON/);
  await assert.rejects(openStore(path.join(TMP, 'absent', 'config.json')), /ENOENT/);
});

await check('a symlinked config.json is refused — and the daemon really does not see writes through one', async () => {
  const real = await configFile(EXAMPLE);
  const link = path.join(WATCHED_DIR, 'config.json');
  await fs.rm(link, { force: true });
  await fs.symlink(real, link);
  await assert.rejects(openStore(link), /symlink/);
  let reloads = 0;
  const stop = watchConfig(() => reloads++);
  await sleep(100);
  await fs.writeFile(real, outside);
  await sleep(600);
  stop();
  assert.equal(reloads, 0, 'the daemon saw a write through the symlink, so the refusal is unnecessary');
});

console.log('why an edit would not be saved, said before something is done by hand');

const runningAsRoot = process.getuid?.() === 0;

/** Waits for what the store's watcher tells it, 5 s at most. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !done(); i++) await sleep(50);
  assert.ok(done(), `never came true: ${done}`);
}
/** What is in the folder but config.json: the trial write must leave nothing. */
const strays = async (file: string) => (await fs.readdir(path.dirname(file))).filter((name) => name !== 'config.json');

await check('nothing in the way: no reason, config.json not written, and nothing left beside it', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 60_000);
  await store.flush();
  const before = await fs.stat(file);
  assert.equal(await store.whyNotSaved(), null);
  assert.equal((await fs.stat(file)).ino, before.ino, 'config.json was written for nothing');
  assert.deepEqual(await strays(file), []);
  store.close();
});

await check("a file not in the editor's format: that, until the reformat is acknowledged", async () => {
  const store = await openStore(await configFile(EXAMPLE.trimEnd()), 60_000);
  assert.equal(await store.whyNotSaved(), "config.json is not in the editor's format. Allow reformatting in the editor's main window first.");
  store.acknowledgeReformat();
  assert.equal(await store.whyNotSaved(), null);
  store.close();
});

await check('a folder that cannot be written to: that, before an edit and after; once it can be, the edit is written', async () => {
  if (runningAsRoot) return console.log('       (skipped as root)');
  const file = await configFile(EXAMPLE);
  const dir = path.dirname(file);
  const store = await openStore(file, 60_000);
  await store.flush();
  const why = `the folder config.json is in, ${dir}, cannot be written to. Change its permissions first.`;
  await fs.chmod(dir, 0o555);
  try {
    assert.equal(await store.whyNotSaved(), why);
    store.apply({ kind: 'setLabel', at: at(3), label: 'kept' });
    assert.equal(await store.whyNotSaved(), why);
    assert.equal(store.state().dirty, true);
  } finally {
    await fs.chmod(dir, 0o755);
  }
  // The save that failed is tried again first, so a reason that is gone is not given.
  assert.equal(await store.whyNotSaved(), null);
  assert.equal(store.state().saveError, null);
  assert.equal(xlMain(JSON.parse(await fs.readFile(file, 'utf8')))['3'].label, 'kept');
  assert.deepEqual(await strays(file), []);
  store.close();
});

await check('that folder and another format at once: the folder, since allowing the reformat would not be enough', async () => {
  if (runningAsRoot) return console.log('       (skipped as root)');
  const file = await configFile(EXAMPLE.trimEnd());
  const store = await openStore(file, 60_000);
  await fs.chmod(path.dirname(file), 0o555);
  try {
    assert.match((await store.whyNotSaved()) ?? '', /cannot be written to/);
  } finally {
    await fs.chmod(path.dirname(file), 0o755);
  }
  assert.match((await store.whyNotSaved()) ?? '', /not in the editor's format/);
  store.close();
});

await check('a config.json that cannot be read: that, before an edit and after, though a file could be written beside it', async () => {
  if (runningAsRoot) return console.log('       (skipped as root)');
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 60_000);
  await store.flush();
  const why = /^config\.json cannot be read \(EACCES: permission denied, open '.*config\.json'\)\.$/;
  await fs.chmod(file, 0o000);
  try {
    assert.match((await store.whyNotSaved()) ?? '', why);
    store.apply({ kind: 'setLabel', at: at(3), label: 'kept' });
    assert.match((await store.whyNotSaved()) ?? '', why);
  } finally {
    await fs.chmod(file, 0o644);
  }
  assert.equal(await store.whyNotSaved(), null);
  assert.equal(xlMain(JSON.parse(await fs.readFile(file, 'utf8')))['3'].label, 'kept');
  store.close();
});

await check('a file that cannot be replaced, which only a save finds out: said of an edit it kept from being saved', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 60_000);
  await store.flush();
  const realRename = fs.rename;
  fs.rename = (async () => {
    throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
  }) as typeof realRename;
  try {
    store.apply({ kind: 'setLabel', at: at(3), label: 'kept' });
    assert.equal(await store.whyNotSaved(), 'could not save config.json: EPERM: operation not permitted, rename');
  } finally {
    fs.rename = realRename;
  }
  assert.deepEqual(await strays(file), []);
  assert.equal(await store.whyNotSaved(), null);
  store.close();
});

await check('a save that failed is over once its edits are given up for the file: nothing goes on saying so', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 60_000);
  await store.flush();
  const realRename = fs.rename;
  fs.rename = (async () => {
    throw new Error('EPERM: operation not permitted, rename');
  }) as typeof realRename;
  try {
    store.apply({ kind: 'setLabel', at: at(3), label: 'mine' });
    await store.flush();
  } finally {
    fs.rename = realRename;
  }
  assert.match(store.state().saveError ?? '', /could not save/);
  await fs.writeFile(file, outside);
  await until(() => store.state().conflict !== null);
  await store.resolveConflict('file');
  assert.deepEqual([store.state().dirty, store.state().saveError], [false, null]);
  store.close();
});

await check('a read-only disk, a full one, and anything else: each by its own name, and nothing left beside the file', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 60_000);
  await store.flush();
  const realOpen = fs.open;
  const failing = async (code: string, message: string) => {
    fs.open = (async (...args: Parameters<typeof realOpen>) => {
      const handle = await realOpen(...args);
      handle.writeFile = async () => {
        throw Object.assign(new Error(message), { code });
      };
      return handle;
    }) as typeof realOpen;
    try {
      return await store.whyNotSaved();
    } finally {
      fs.open = realOpen;
    }
  };
  assert.equal(await failing('EROFS', 'EROFS: read-only file system'), 'the disk config.json is on is read-only.');
  assert.equal(await failing('ENOSPC', 'ENOSPC: no space left on device, write'), 'the disk config.json is on is full. Make room on it first.');
  assert.equal(await failing('EIO', 'EIO: i/o error, write'), 'config.json could not be written (EIO: i/o error, write).');
  assert.deepEqual(await strays(file), []);
  store.close();
});

await check('changed outside the editor under unsaved edits, and broken on disk: each said, and the choice or the fix ends it', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file, 60_000);
  await store.flush();
  store.apply({ kind: 'setLabel', at: at(3), label: 'mine' });
  await fs.writeFile(file, outside);
  await until(() => store.state().conflict !== null);
  assert.equal(await store.whyNotSaved(), "config.json was changed outside the editor. Choose which version to keep in the editor's main window first.");
  await store.resolveConflict('file');
  assert.equal(await store.whyNotSaved(), null);
  await fs.writeFile(file, '{');
  await until(() => store.state().fileError !== null);
  assert.match((await store.whyNotSaved()) ?? '', /^config\.json on disk is not usable: config\.json is not valid JSON/);
  await fs.writeFile(file, outside);
  await until(() => store.state().fileError === null);
  assert.equal(await store.whyNotSaved(), null);
  store.close();
});

console.log('putButtons — every bulk operation');

await check('putButtons writes and empties exactly the slots it names, and the diff shows only those', async () => {
  const file = await configFile(EXAMPLE);
  const store = await openStore(file);
  const before = await fs.readFile(file, 'utf8');
  const copied = structuredClone(xlMain(JSON.parse(EXAMPLE))['0']);
  const result = store.apply({
    kind: 'putButtons',
    profile: 'default',
    serial: XL_SERIAL,
    page: 'main',
    writes: [
      { key: '3', button: copied }, // an empty slot gets a copy of key 0
      { key: '1', button: null }, // an occupied slot is emptied
      { key: '4', button: {} }, // {} is an empty slot, and 4 was already empty
    ],
  });
  assert.deepEqual(result, { ok: true, result: {} });
  await store.flush();
  const after = await fs.readFile(file, 'utf8');
  assert.equal(
    after,
    expected((c) => {
      xlMain(c)['3'] = structuredClone(xlMain(c)['0']);
      delete xlMain(c)['1'];
    }),
  );
  const changed = await diff(before, after);
  assert.equal(changed.removedLines.length, changed.removed);
  store.close();
});

await check('a refused putButtons changes nothing — not even the writes before the bad one', async () => {
  const store = await openStore(await configFile(EXAMPLE));
  const where = { kind: 'putButtons' as const, profile: 'default', serial: XL_SERIAL, page: 'main' };
  const twice = store.apply({ ...where, writes: [{ key: '3', button: { label: 'a' } }, { key: '3', button: { label: 'b' } }] });
  assert.equal(twice.ok, false, 'one slot written twice');
  assert.equal(store.apply({ ...where, writes: [{ key: '3', button: { label: 'a' } }, { key: 'a:b', button: null }] }).ok, false, 'a key that is not a control id');
  assert.equal(store.apply({ ...where, page: 'nope', writes: [{ key: '3', button: { label: 'a' } }] }).ok, false, 'an unknown page');
  assert.equal(store.state().dirty, false);
  assert.equal(xlMain(store.state().config)['3'], undefined, 'key 3 was not written by the refused edits');
  store.close();
});

await check('the button written is a copy: changing the edit object afterwards does not reach the config', async () => {
  const store = await openStore(await configFile(EXAMPLE));
  const button = { label: 'mine' };
  store.apply({ kind: 'putButtons', profile: 'default', serial: XL_SERIAL, page: 'main', writes: [{ key: '3', button }] });
  button.label = 'changed';
  assert.equal(xlMain(store.state().config)['3'].label, 'mine');
  store.close();
});

await fs.rm(TMP, { recursive: true, force: true });
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
