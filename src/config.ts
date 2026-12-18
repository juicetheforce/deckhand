import { promises as fs, watch } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_ICON_SIZE, CONTROL_ID, resolvePage, resolveProfile, validFontName } from './config-common.js';
import { CONFIG_VERSION, legacyIconFit } from './icon-fit.js';
import { ICON_SCALE, validIconScale } from './icon-scale.js';
import { Recovery } from './recovery.js';
import { migrateStateIcons } from './state-icons.js';
import { migratePagePanels } from './panel-presets.js';
import type { Config, LayoutDef } from './types.js';
import { FRAME_LIMITS } from './deck-place.js';
import { LAYERS, LAYERS_THAT_MAY_BE_NONE, migrateValueControls, STEP, validAngles, validStep, type LayerName } from './value-controls.js';

// Defaults and reference resolution live in config-common.ts, which needs no
// file system, so the editor's renderer can import them. Re-exported here so
// daemon code keeps importing from config.js.
export { BUILTIN_ICON_SIZE, CONTROL_ID, DEFAULTS, LABEL_FONT_DEFAULT, resolvePage, resolveProfile, startPageOf, startProfileOf, validFontName } from './config-common.js';

export const CONFIG_DIR =
  process.env.DECKHAND_CONFIG_DIR ??
  path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'deckhand');

export const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json');

/** Expand a leading ~ so icon paths can be written the way you'd type them. */
export function expandPath(p: string): string {
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  if (p === '~') return os.homedir();
  return p;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Throw if a name could refer to two entries: two entries share a name, or an
 * entry's name is another entry's ID (the ID would always win, so that name
 * could never be reached).
 */
function rejectDuplicateNames(
  entries: Record<string, unknown>,
  kind: 'page' | 'profile',
  where: string,
): void {
  const seen = new Map<string, string>();
  for (const [id, entry] of Object.entries(entries)) {
    const name = isObject(entry) ? entry.name : undefined;
    if (name === undefined) continue;
    if (typeof name !== 'string') {
      throw new Error(`${kind} "${id}"${where} has a "name" that is not a string`);
    }
    if (name !== id && Object.prototype.hasOwnProperty.call(entries, name)) {
      throw new Error(`${kind} "${id}"${where} is named "${name}", which is another ${kind}'s ID`);
    }
    const other = seen.get(name);
    if (other !== undefined) {
      throw new Error(`${kind}s "${other}" and "${id}"${where} are both named "${name}" — names must be unique`);
    }
    seen.set(name, id);
  }
}


/** A panel's canvas may be at most this many pixels on a side. */
const MAX_PANEL_SIDE = 16384;
/** A control's shape (src/shapes.ts); "square" is what every control before custom layouts carries, a rectangle. */
const PANEL_SHAPES = new Set(['square', 'rectangle', 'round', 'hexagon']);

/** A virtual deck's controls (types.ts PanelDef): ids unique, every control on the canvas. */
function validatePanel(panel: unknown, where: string): void {
  if (!isObject(panel)) throw new Error(`${where}: "panel" must be an object`);
  const size = panel.size;
  const side = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= MAX_PANEL_SIDE;
  if (!isObject(size) || !side(size.width) || !side(size.height)) {
    throw new Error(`${where}: "panel.size" must be { "width", "height" }, whole numbers of pixels from 1 to ${MAX_PANEL_SIDE}`);
  }
  if (!Array.isArray(panel.controls)) throw new Error(`${where}: "panel.controls" must be a list`);
  const seen = new Set<string>();
  for (const control of panel.controls) {
    if (!isObject(control) || typeof control.id !== 'string' || !CONTROL_ID.test(control.id)) {
      throw new Error(`${where}: every panel control needs an "id": up to 32 letters, digits, "-" and "_"`);
    }
    if (seen.has(control.id)) throw new Error(`${where}: two panel controls have the id "${control.id}"`);
    seen.add(control.id);
    const n = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
    if (!n(control.x) || !n(control.y) || !n(control.w) || !n(control.h)) {
      throw new Error(`${where}: panel control "${control.id}" needs numbers "x", "y", "w" and "h"`);
    }
    const [x, y, w, h] = [control.x, control.y, control.w, control.h] as number[];
    if (w < 1 || h < 1 || x < 0 || y < 0 || x + w > (size.width as number) || y + h > (size.height as number)) {
      throw new Error(`${where}: panel control "${control.id}" must be at least 1 × 1 and lie on the canvas`);
    }
    if (control.shape !== undefined && !PANEL_SHAPES.has(control.shape as string)) {
      throw new Error(`${where}: panel control "${control.id}": "shape" must be "rectangle", "round" or "hexagon"`);
    }
    if (control.radius !== undefined && (!n(control.radius) || (control.radius as number) < 0)) {
      throw new Error(`${where}: panel control "${control.id}": "radius" must be a number of pixels, 0 or more`);
    }
    if (control.keepRatio !== undefined && typeof control.keepRatio !== 'boolean') {
      throw new Error(`${where}: panel control "${control.id}": "keepRatio" must be true or false`);
    }
    if (control.kind !== undefined && control.kind !== 'slider' && control.kind !== 'dial') {
      throw new Error(`${where}: panel control "${control.id}": "kind" must be "slider" or "dial", or absent for a button`);
    }
    if (control.direction !== undefined && (control.kind !== 'slider' || (control.direction !== 'vertical' && control.direction !== 'horizontal'))) {
      throw new Error(`${where}: panel control "${control.id}": "direction" is a slider's, "vertical" or "horizontal"`);
    }
    if (control.touch !== undefined && (control.kind !== 'slider' || (control.touch !== 'drag' && control.touch !== 'jump'))) {
      throw new Error(`${where}: panel control "${control.id}": "touch" is a slider's, "drag" or "jump"`);
    }
  }
  if (panel.preset !== undefined && typeof panel.preset !== 'string') throw new Error(`${where}: "panel.preset" must be a string`);
}

/** A slider's or dial's art and angles on its key (types.ts ButtonDef.layers, .angles). */
function validateValueArt(button: Record<string, unknown>, where: string): void {
  if (button.layers !== undefined) {
    if (!isObject(button.layers)) throw new Error(`${where}: "layers" must be an object`);
    const known = new Set<string>([...LAYERS.slider, ...LAYERS.dial]);
    for (const [name, value] of Object.entries(button.layers)) {
      // A fill or ring from before the level was drawn (never released): migrateValueControls turns it into "level".
      if (name === 'fill' || name === 'ring') {
        if (value === null || (typeof value === 'string' && value !== '')) continue;
        throw new Error(`${where}: "layers.${name}" must be an image's path, or null`);
      }
      if (!known.has(name)) throw new Error(`${where}: "layers.${name}" is not a layer: a slider has background, track and thumb, a dial background, base and knob`);
      if (value === null && LAYERS_THAT_MAY_BE_NONE.includes(name as LayerName)) continue;
      if (typeof value !== 'string' || value === '') {
        throw new Error(`${where}: "layers.${name}" must be an image's path${LAYERS_THAT_MAY_BE_NONE.includes(name as LayerName) ? ', or null for none' : ''}`);
      }
    }
  }
  if (button.level !== undefined) {
    const level = button.level;
    if (!isObject(level)) throw new Error(`${where}: "level" must be an object`);
    if (level.show !== undefined && typeof level.show !== 'boolean') throw new Error(`${where}: "level.show" must be true or false`);
    if (level.color !== undefined && (typeof level.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(level.color))) throw new Error(`${where}: "level.color" must be a colour like "#1a2b3c"`);
  }
  if (button.step !== undefined && !validStep(button.step)) {
    throw new Error(`${where}: "step" must be a whole number from ${STEP.min} to ${STEP.max}: how far a notch of the wheel moves a slider or dial`);
  }
  if (button.angles !== undefined && !validAngles(button.angles)) {
    throw new Error(`${where}: "angles" must be { "start", "end" }, degrees from straight up between −360 and 360, the end at least 10° and at most one turn after the start`);
  }
}

/** A page's background (types.ts PageBackgroundDef). */
function validateBackground(bg: unknown, where: string): void {
  if (!isObject(bg)) throw new Error(`${where}: "background" must be an object`);
  if (bg.color !== undefined && (typeof bg.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(bg.color))) {
    throw new Error(`${where}: "background.color" must be a colour like "#1a2b3c"`);
  }
  if (bg.image !== undefined && (typeof bg.image !== 'string' || bg.image === '')) throw new Error(`${where}: "background.image" must be a path`);
  if (bg.texture !== undefined && (typeof bg.texture !== 'string' || bg.texture === '')) throw new Error(`${where}: "background.texture" must be a path or a built-in texture's name`);
  if (bg.texture !== undefined && bg.image !== undefined) throw new Error(`${where}: "background" has a texture or an image, not both`);
  if (bg.fit !== undefined && bg.fit !== 'fill' && bg.fit !== 'fit' && bg.fit !== 'tile') throw new Error(`${where}: "background.fit" must be "fill", "fit" or "tile"`);
  if (bg.opacity !== undefined && (typeof bg.opacity !== 'number' || !Number.isInteger(bg.opacity) || bg.opacity < 0 || bg.opacity > 100)) {
    throw new Error(`${where}: "background.opacity" must be a whole number from 0 to 100`);
  }
}

/** At most this many templates: a guard against a runaway file, not a limit anyone meets. */
export const MAX_TEMPLATES = 200;
/** A template's name: at most this many characters. */
export const MAX_TEMPLATE_NAME = 64;

/** Edit layout's saved templates (types.ts TemplateDef): a name each, unique ignoring case, and a layout with controls. */
function validateTemplates(templates: unknown): void {
  if (!Array.isArray(templates)) throw new Error('"templates" must be a list');
  if (templates.length > MAX_TEMPLATES) throw new Error(`"templates" may hold at most ${MAX_TEMPLATES}`);
  const names = new Set<string>();
  for (const t of templates) {
    if (!isObject(t) || typeof t.name !== 'string' || t.name.trim() === '' || t.name.length > MAX_TEMPLATE_NAME) {
      throw new Error(`every template needs a "name" of 1 to ${MAX_TEMPLATE_NAME} characters`);
    }
    const key = t.name.trim().toLowerCase();
    if (names.has(key)) throw new Error(`two templates are called "${t.name.trim()}"`);
    names.add(key);
    validatePanel(t.panel, `template "${t.name}"`);
    if ((t.panel as { controls: unknown[] }).controls.length === 0) throw new Error(`template "${t.name}" has no controls`);
  }
}

const CORNERS = new Set(['top-left', 'top-right', 'bottom-left', 'bottom-right']);
/** A placed deck's page area is at least one very small key. */
const MIN_PLACED_SIDE = 32;

/** A placed deck's place and frame (types.ts PlaceDef, FrameDef). */
function validatePlace(virtual: Record<string, unknown>, where: string): void {
  const whole = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
  const { place, frame } = virtual;
  if (place !== undefined) {
    if (!isObject(place)) throw new Error(`${where}: "place" must be an object`);
    if (virtual.touch !== undefined) throw new Error(`${where}: a deck with a "place" is pressed with the mouse, and cannot have a "touch"`);
    if (typeof place.screen !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(place.screen)) throw new Error(`${where}: "place.screen" must be a screen's key, such as "GRA-6e4e"`);
    if (place.screenName !== undefined && typeof place.screenName !== 'string') throw new Error(`${where}: "place.screenName" must be a string`);
    if (!CORNERS.has(place.corner as string)) throw new Error(`${where}: "place.corner" must be "top-left", "top-right", "bottom-left" or "bottom-right"`);
    if (!isObject(place.offset) || !whole(place.offset.x, 0, 8191) || !whole(place.offset.y, 0, 8191)) {
      throw new Error(`${where}: "place.offset" must be { "x", "y" }, whole numbers from 0 to 8191`);
    }
    if (!isObject(place.size) || !whole(place.size.width, MIN_PLACED_SIDE, 8000) || !whole(place.size.height, MIN_PLACED_SIDE, 8000)) {
      throw new Error(`${where}: "place.size" must be { "width", "height" }, whole numbers from ${MIN_PLACED_SIDE} to 8000`);
    }
    if (place.aboveFullscreen !== undefined && typeof place.aboveFullscreen !== 'boolean') throw new Error(`${where}: "place.aboveFullscreen" must be true or false`);
  }
  if (frame === undefined) return;
  if (!isObject(frame)) throw new Error(`${where}: "frame" must be an object`);
  const { border, radius, padding, shadow, hideEmpty, name } = frame;
  const within = (name: 'radius' | 'padding', v: unknown) => {
    const { min, max } = FRAME_LIMITS[name];
    if (v !== undefined && !whole(v, min, max)) throw new Error(`${where}: "frame.${name}" must be a whole number from ${min} to ${max}`);
  };
  if (border !== undefined && border !== null) {
    const { min, max } = FRAME_LIMITS.border;
    if (!isObject(border) || !whole(border.width, min, max) || typeof border.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(border.color)) {
      throw new Error(`${where}: "frame.border" must be { "width", "color" }, ${min} to ${max} and a colour like "#1a2b3c", or null for none`);
    }
  }
  within('radius', radius);
  within('padding', padding);
  if (shadow !== undefined && typeof shadow !== 'boolean') throw new Error(`${where}: "frame.shadow" must be true or false`);
  if (hideEmpty !== undefined && typeof hideEmpty !== 'boolean') throw new Error(`${where}: "frame.hideEmpty" must be true or false`);
  if (name !== undefined) {
    const logo = isObject(name) ? name.logo : null;
    const align = isObject(name) ? name.align : null;
    if ((logo !== undefined && typeof logo !== 'boolean') || (align !== undefined && align !== 'left' && align !== 'center')) {
      throw new Error(`${where}: "frame.name" must be { "logo", "align" }: true or false, and "left" or "center"`);
    }
  }
}

function validateLayout(layout: unknown, where: string): void {
  if (!isObject(layout)) throw new Error(`${where} must be an object`);
  if (!isObject(layout.pages)) throw new Error(`${where} is missing a "pages" object`);
  if (Object.keys(layout.pages).length === 0) throw new Error(`${where} has no pages defined`);
  rejectDuplicateNames(layout.pages, 'page', ` in ${where}`);

  for (const [pageId, page] of Object.entries(layout.pages)) {
    if (!isObject(page) || !isObject(page.buttons)) {
      throw new Error(`page "${pageId}" in ${where} is missing "buttons"`);
    }
    for (const [key, button] of Object.entries(page.buttons)) {
      if (!CONTROL_ID.test(key)) {
        throw new Error(`button key "${key}" on page "${pageId}" in ${where} must be a key id: a Stream Deck's key index ("0", "1", …), or up to 32 letters, digits, "-" and "_"`);
      }
      if (isObject(button)) validateValueArt(button, `button "${key}" on page "${pageId}" in ${where}`);
      const scale = isObject(button) ? button.iconScale : undefined;
      if (scale !== undefined && !validIconScale(scale)) {
        throw new Error(`button "${key}" on page "${pageId}" in ${where}: "iconScale" must be a number from ${ICON_SCALE.min} to ${ICON_SCALE.max}, the icon's scale in percent of the key`);
      }
    }
    if (page.panel !== undefined) validatePanel(page.panel, `page "${pageId}" in ${where}`);
    if (page.background !== undefined) validateBackground(page.background, `page "${pageId}" in ${where}`);
  }

  if (layout.panel !== undefined) validatePanel(layout.panel, where);

  if (layout.startPage !== undefined) {
    if (typeof layout.startPage !== 'string' || resolvePage(layout as unknown as LayoutDef, layout.startPage) === null) {
      throw new Error(`${where} startPage "${String(layout.startPage)}" does not match a page ID or name`);
    }
  }
}

export function validateConfig(config: unknown): Config {
  if (!isObject(config)) throw new Error('config must be a JSON object');

  if (config.decks !== undefined) {
    if (!isObject(config.decks)) throw new Error('"decks" must be an object');
    for (const [serial, deck] of Object.entries(config.decks)) {
      if (!isObject(deck)) throw new Error(`deck "${serial}" must be an object`);
      if (deck.virtual !== undefined) {
        if (!isObject(deck.virtual) || typeof deck.virtual.output !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(deck.virtual.output)) {
          throw new Error(`deck "${serial}": "virtual.output" must name a screen's connector, such as "DP-4"`);
        }
        const touch = deck.virtual.touch;
        if (touch !== undefined) {
          const hex4 = (v: unknown) => typeof v === 'string' && /^[0-9a-fA-F]{4}$/.test(v);
          const text = (v: unknown) => v === undefined || (typeof v === 'string' && v.length > 0 && v.length <= 256);
          if (!isObject(touch) || !hex4(touch.vendor) || !hex4(touch.product) || !text(touch.serial) || !text(touch.path)) {
            throw new Error(`deck "${serial}": "virtual.touch" must be { "vendor", "product" } (four hex digits each) and a "serial" or "path"`);
          }
        }
        if (deck.virtual.panel !== undefined) validatePanel(deck.virtual.panel, `deck "${serial}": "virtual"`);
        validatePlace(deck.virtual, `deck "${serial}": "virtual"`);
      }
    }
  }

  if (!isObject(config.profiles)) throw new Error('config is missing a "profiles" object');
  if (Object.keys(config.profiles).length === 0) throw new Error('config has no profiles defined');
  rejectDuplicateNames(config.profiles, 'profile', '');

  for (const [profileId, profile] of Object.entries(config.profiles)) {
    if (!isObject(profile) || !isObject(profile.layouts)) {
      throw new Error(`profile "${profileId}" is missing a "layouts" object`);
    }
    for (const [serial, layout] of Object.entries(profile.layouts)) {
      validateLayout(layout, `profile "${profileId}" layout for deck "${serial}"`);
    }
  }

  if (config.defaults !== undefined && !isObject(config.defaults)) throw new Error('"defaults" must be an object');
  const sleep = isObject(config.defaults) ? config.defaults.sleep : undefined;
  if (sleep !== undefined && (!isObject(sleep) || (sleep.onLock !== undefined && typeof sleep.onLock !== 'boolean'))) {
    throw new Error('"defaults.sleep" must be an object, with "onLock" true or false');
  }
  if (isObject(sleep)) {
    for (const field of ['dimAfter', 'sleepAfter'] as const) {
      const value = sleep[field];
      if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 86400)) {
        throw new Error(`"defaults.sleep.${field}" must be a whole number of seconds, from 1 to 86400`);
      }
    }
    const dimTo = sleep.dimTo;
    if (dimTo !== undefined && (typeof dimTo !== 'number' || !(dimTo >= 1 && dimTo <= 100))) {
      throw new Error('"defaults.sleep.dimTo" must be a percent, from 1 to 100');
    }
  }
  const builtinIconSize = isObject(config.defaults) ? config.defaults.builtinIconSize : undefined;
  if (builtinIconSize !== undefined && (typeof builtinIconSize !== 'number' || !(builtinIconSize >= BUILTIN_ICON_SIZE.min && builtinIconSize <= BUILTIN_ICON_SIZE.max))) {
    throw new Error(`"defaults.builtinIconSize" must be a number from ${BUILTIN_ICON_SIZE.min} to ${BUILTIN_ICON_SIZE.max}: the percent of the key a built-in icon is drawn at (Settings › General › Icon size)`);
  }

  const labelFont = isObject(config.defaults) ? config.defaults.labelFont : undefined;
  if (labelFont !== undefined && !validFontName(labelFont)) {
    throw new Error('"defaults.labelFont" must be a font family\'s name, 1 to 100 characters, with no quotes, backslashes, < > & ; { } or control characters');
  }
  const touchFeedback = isObject(config.defaults) ? config.defaults.touchFeedback : undefined;
  if (touchFeedback !== undefined && typeof touchFeedback !== 'boolean') throw new Error('"defaults.touchFeedback" must be true or false');
  if (config.version !== undefined && config.version !== CONFIG_VERSION) {
    throw new Error(`"version" must be ${CONFIG_VERSION}, or absent in a config from before it: this Deckhand reads no other`);
  }

  if (config.notifications !== undefined && typeof config.notifications !== 'boolean') {
    throw new Error('"notifications" must be true or false');
  }

  if (config.twitch !== undefined) {
    if (!isObject(config.twitch)) throw new Error('"twitch" must be an object');
    const clientId = config.twitch.clientId;
    if (clientId !== undefined && (typeof clientId !== 'string' || !/^[a-z0-9]{1,64}$/.test(clientId))) {
      throw new Error('"twitch.clientId" must be a Twitch client ID: lowercase letters and digits');
    }
  }

  if (config.templates !== undefined) validateTemplates(config.templates);
  if (config.textures !== undefined && !(Array.isArray(config.textures) && config.textures.every((t) => typeof t === 'string' && t !== ''))) {
    throw new Error('"textures" must be a list of paths');
  }

  if (config.startProfile !== undefined) {
    const valid = config as unknown as Config;
    if (typeof config.startProfile !== 'string' || resolveProfile(valid, config.startProfile) === null) {
      throw new Error(`startProfile "${String(config.startProfile)}" does not match a profile ID or name`);
    }
  }

  return config as unknown as Config;
}

/**
 * Load and validate config.json. The file text comes back too, because a
 * rolling backup (src/backups.ts) saves the config exactly as it was written.
 */
export async function loadConfig(): Promise<{ config: Config; text: string }> {
  const text = await fs.readFile(CONFIG_PATH, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`config.json is not valid JSON: ${(err as Error).message}`);
  }
  const config = validateConfig(parsed);
  // A key's icons in the old shape, one field per state, drawn as before (state-icons.ts).
  // In memory only: the daemon never writes config.json; the editor saves it.
  migrateStateIcons(config);
  // Sliders and dials before Ryan's 2026-11-22 decisions: a fill or ring image is the drawn level, and no round or hexagon one.
  migrateValueControls(config);
  // A virtual deck's panel moved from each profile onto each page (panel-presets.ts), the same way.
  migratePagePanels(config);
  // An older config's icons drawn as they were, until the editor converts it (icon-fit.ts), the same way.
  legacyIconFit(config);
  return { config, text };
}

export async function ensureConfigDir(): Promise<void> {
  await fs.mkdir(CONFIG_DIR, { recursive: true });
}

/** True only when config.json is absent — not when it exists but is broken. */
export async function configMissing(): Promise<boolean> {
  try {
    await fs.access(CONFIG_PATH);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/**
 * Write a first config. The 'wx' flag refuses to overwrite, so a config that
 * appeared in the meantime is never clobbered.
 */
export async function writeNewConfig(config: Config): Promise<void> {
  await ensureConfigDir();
  await fs.writeFile(CONFIG_PATH, JSON.stringify(config, null, 2) + '\n', { flag: 'wx' });
}

/**
 * Watch the config file and call back on change. Watches the config
 * directory, not the file, so a write by rename (as the editor does) is still
 * seen. Deliberately non-recursive and filtered on the file name: nothing
 * else written in or below this directory may trigger a reload. Bursts are
 * debounced to one reload, and a watch that errors is re-established as
 * src/recovery.ts says.
 */
export function watchConfig(onChange: () => void): () => void {
  let timer: NodeJS.Timeout | null = null;
  let watcher: ReturnType<typeof watch> | null = null;
  let stopped = false;
  const recovery = new Recovery(() => attach());
  retryWatch = () => recovery.retry();

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(onChange, 250);
  };

  const attach = () => {
    if (stopped) return;
    recovery.started();
    try {
      watcher = watch(CONFIG_DIR, (_event, filename) => {
        if (!filename || filename.toString() === 'config.json') schedule();
      });
      watcher.on('error', () => {
        watcher?.close();
        recovery.lost();
      });
    } catch {
      recovery.lost();
    }
  };

  attach();

  return () => {
    stopped = true;
    recovery.cancel();
    retryWatch = null;
    if (timer) clearTimeout(timer);
    watcher?.close();
  };
}

let retryWatch: (() => void) | null = null;

/** The 60-second scan: watch the config directory again if the watch is gone. */
export function retryConfigWatch(): void {
  retryWatch?.();
}
