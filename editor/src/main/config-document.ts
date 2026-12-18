import path from 'node:path';
import { BUILTIN_ICON_SIZE, CONTROL_ID, DEFAULTS, DIM_TO, LABEL_SIZE, resolvePage, resolveProfile, validFontName } from '../../../src/config-common.js';
import { ICON_SCALE, validIconScale } from '../../../src/icon-scale.js';

/** A colour as the pickers write it. */
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
import type { ActionDef, ButtonDef, Config, LayoutDef, PageDef, PanelDef, ProfileDef } from '../../../src/types.js';
import type { ButtonLocation, Edit, EditResult } from '../shared/edits.js';
import { BUILTIN_PREFIX, builtinName, pairIconFields } from '../shared/icons.js';
import { multiSteps, pageLinks, targetsPage, targetsProfile } from '../shared/links.js';
import { deleteProfile } from '../shared/profile-deletion.js';
import { remakeGrid } from '../../../src/placing.js';
import { defaultPanelOf, isCustomLayout, pagePanelOf } from '../../../src/panel-presets.js';
import { regridPage } from '../shared/panel-size.js';
import { renamedTemplate, withoutTemplate, withTemplate } from '../shared/templates.js';
import { controlKind, LAYERS, LAYERS_THAT_MAY_BE_NONE, NEEDS_VALUE, STEP, takesValue, validAngles, validStep } from '../../../src/value-controls.js';

export type { ButtonLocation, Edit, EditResult };

/**
 * The pure functions that apply the editor's edits (their types are in
 * src/shared/edits.ts) to a config. The renderer sends an Edit;
 * the main process applies it to a copy of the config, validates the result
 * with the daemon's own validateConfig, and autosaves (config-store.ts).
 *
 * Every edit changes only what it names. Nothing here reorders, normalises
 * or fills in defaults, because the config diff after an editing session must
 * show only what was changed.
 */

/** An edit that cannot apply: a location that does not exist, a clashing name. */
export class EditError extends Error {}

export interface EditEnvironment {
  /** Home directory, for storing icon paths as ~/... */
  homeDir: string;
  /** Random hex, for new page IDs. Injected so tests are repeatable. */
  randomHex: (length: number) => string;
}

/** Store an absolute path under the home directory as ~/..., so a config survives a new username. */
export function toConfigPath(filePath: string, homeDir: string): string {
  if (filePath === homeDir) return '~';
  const prefix = homeDir.endsWith(path.sep) ? homeDir : homeDir + path.sep;
  if (filePath.startsWith(prefix)) return `~/${filePath.slice(prefix.length)}`;
  return filePath;
}

function profileAt(config: Config, profile: string): ProfileDef {
  const profileDef = Object.prototype.hasOwnProperty.call(config.profiles, profile) ? config.profiles[profile] : undefined;
  if (!profileDef) throw new EditError(`no profile with ID "${profile}"`);
  return profileDef;
}

function layoutAt(config: Config, profile: string, serial: string): LayoutDef {
  const profileDef = profileAt(config, profile);
  const layout = Object.prototype.hasOwnProperty.call(profileDef.layouts, serial) ? profileDef.layouts[serial] : undefined;
  if (!layout) throw new EditError(`profile "${profile}" has no layout for deck "${serial}"`);
  return layout;
}

/**
 * An ID that is neither an existing ID nor an existing name — a name equal to
 * another entry's ID is refused by validateConfig, since the ID would always
 * win and the name could never be reached.
 */
function freshId(prefix: string, entries: Record<string, { name?: string }>, env: EditEnvironment): string {
  let id: string;
  do {
    id = `${prefix}${env.randomHex(4)}`;
  } while (Object.prototype.hasOwnProperty.call(entries, id) || Object.values(entries).some((e) => e.name === id));
  return id;
}

/** Refuse a name already in use as another entry's name or ID, before validateConfig has to. */
function rejectNameClash(entries: Record<string, { name?: string }>, name: string, complaint: (name: string) => string): void {
  for (const [id, entry] of Object.entries(entries)) {
    if (entry.name === name || id === name) throw new EditError(complaint(name));
  }
}

/**
 * A layout for a deck a profile has just started covering. validateLayout
 * refuses a layout with no pages, so it gets one, and `startPage` is written
 * rather than left implicit: which page a deck opens on should be visible in
 * the file, not a consequence of key order.
 */
function newLayout(pageName: string, env: EditEnvironment, panel?: PanelDef): LayoutDef {
  const name = pageName.trim();
  if (name === '') throw new EditError('a new layout needs a name for its first page');
  const pageId = `pg_${env.randomHex(4)}`;
  const page: PageDef = panel ? { name, buttons: {}, panel: structuredClone(panel) } : { name, buttons: {} };
  return { startPage: pageId, pages: { [pageId]: page } };
}

/**
 * The grid a page made automatically gets: a virtual deck's default size
 * (decided 2026-11-18) — nothing copied from another page or profile — and
 * none for a Stream Deck, whose keys are its own.
 */
function automaticPanel(config: Config, serial: string): PanelDef | undefined {
  return config.decks?.[serial]?.virtual ? defaultPanelOf(config, serial) : undefined;
}

function pageAt(config: Config, at: ButtonLocation): PageDef {
  const layout = layoutAt(config, at.profile, at.serial);
  const page = Object.prototype.hasOwnProperty.call(layout.pages, at.page) ? layout.pages[at.page] : undefined;
  if (!page) throw new EditError(`no page with ID "${at.page}" in profile "${at.profile}" for deck "${at.serial}"`);
  if (!CONTROL_ID.test(at.key)) throw new EditError(`"${at.key}" is not a key`);
  return page;
}

/** Remove a key from a button; a button left with nothing on it is removed, since {} is an empty slot anyway. */
function removeField(page: PageDef, key: string, field: keyof ButtonDef): void {
  const button = page.buttons[key];
  if (!button || !(field in button)) return;
  delete button[field];
  if (Object.keys(button).length === 0) delete page.buttons[key];
}

/**
 * An icon as it is written: a built-in as its name, never a path into the app
 * directory, so it survives updates — refused if this version does not ship
 * it — and a file under the home directory as ~/...
 */
function storedIcon(iconPath: string, env: EditEnvironment): string {
  if (!iconPath.startsWith(BUILTIN_PREFIX)) return toConfigPath(iconPath, env.homeDir);
  if (builtinName(iconPath) === null) throw new EditError(`"${iconPath}" is not a built-in icon`);
  return iconPath;
}

/** The button at a location, created empty if the slot is empty. */
/** A slider or dial takes only an action that carries a value (src/value-controls.ts): any other is refused, here as in the editor's drop. */
function refuseButtonOnly(page: PageDef, key: string, type: string): void {
  const kind = controlKind(page.panel?.controls.find((c) => c.id === key));
  if (kind !== 'button' && !takesValue(type)) throw new EditError(`${NEEDS_VALUE}: a ${kind} takes Volume, Brightness or User volume`);
}

function buttonFor(page: PageDef, key: string): ButtonDef {
  page.buttons[key] ??= {};
  return page.buttons[key];
}

/**
 * Take the navigation to `pageId` off every key in this layout that has it,
 * keeping icon and label — the same shape as "Clear hotkey", so the key still
 * looks placed and the grid's "no action" mark shows on it. A multi action
 * loses only the step that pointed there, not the rest of the macro.
 */
function clearPageLinks(layout: LayoutDef, pageId: string): void {
  for (const link of pageLinks(layout, pageId)) {
    const page = layout.pages[link.page];
    const button = page.buttons[link.key];
    const action = button?.[link.where];
    if (!action) continue;
    const steps = link.inMulti ? multiSteps(action) : null;
    if (steps) {
      const kept = steps.filter((step) => !targetsPage(step, layout, pageId));
      if (kept.length === 0) removeField(page, link.key, link.where);
      else action.steps = kept;
    } else {
      removeField(page, link.key, link.where);
    }
  }
}

/**
 * Call `visit` on every action on every key of a layout — press and release,
 * and each step inside a multi.
 */
function forEachAction(layout: LayoutDef, visit: (action: ActionDef) => void): void {
  const walk = (action: ActionDef | undefined): void => {
    if (!action) return;
    visit(action);
    for (const step of multiSteps(action) ?? []) walk(step);
  };
  for (const page of Object.values(layout.pages)) {
    for (const button of Object.values(page.buttons)) {
      walk(button.action);
      walk(button.onRelease);
    }
  }
}

/**
 * A rename keeps every link in the form its author wrote it: a link that
 * reached the page **by name** gets the new name; a link by ID is left alone.
 * Pinning name links to the ID would keep them working but make a
 * hand-written config unreadable, and readability is the one reason names
 * resolve at all.
 *
 * Call before the name changes, while the old one still resolves. The new
 * name resolves to the same page because the rename has already refused a
 * name that is another page's name or ID.
 */
function followPageName(layout: LayoutDef, pageId: string, name: string): void {
  forEachAction(layout, (action) => {
    if (targetsPage(action, layout, pageId) && action.to !== pageId) action.to = name;
  });
  // startPage takes an ID or a name too, and an unresolvable one is refused.
  if (layout.startPage !== undefined && layout.startPage !== pageId && resolvePage(layout, layout.startPage) === pageId) {
    layout.startPage = name;
  }
}

/**
 * The same for a profile. A `profile` action resolves across the whole config,
 * not one layout, so every key in every profile is looked at, and so is
 * `startProfile`. Scripts running `deckhand profile <old name>` are outside
 * the config and cannot be followed; the rename field says so.
 */
function followProfileName(config: Config, profileId: string, name: string): void {
  for (const profile of Object.values(config.profiles)) {
    for (const layout of Object.values(profile.layouts)) {
      forEachAction(layout, (action) => {
        if (targetsProfile(action, config, profileId) && action.to !== profileId) action.to = name;
      });
    }
  }
  if (config.startProfile !== undefined && config.startProfile !== profileId && resolveProfile(config, config.startProfile) === profileId) {
    config.startProfile = name;
  }
}

/**
 * Apply one edit to a config, in place. The caller passes a copy and validates
 * the result. Throws EditError when the edit cannot apply.
 */
export function applyEdit(config: Config, edit: Edit, env: EditEnvironment): EditResult {
  switch (edit.kind) {
    case 'setAction': {
      refuseButtonOnly(pageAt(config, edit.at), edit.at.key, edit.action.type);
      buttonFor(pageAt(config, edit.at), edit.at.key).action = edit.action;
      return {};
    }
    case 'assignAction': {
      const page = pageAt(config, edit.at);
      refuseButtonOnly(page, edit.at.key, edit.action.type);
      const button = buttonFor(page, edit.at.key);
      button.action = edit.action;
      delete button.onRelease;
      delete button.icon;
      delete button.label;
      return {};
    }
    case 'setPressRelease': {
      const page = pageAt(config, edit.at);
      if (edit.keys === null) {
        removeField(page, edit.at.key, 'action');
        removeField(page, edit.at.key, 'onRelease');
        return {};
      }
      if (edit.keys.trim() === '') throw new EditError('Press/Release needs a key');
      const button = buttonFor(page, edit.at.key);
      button.action = { type: 'keyHold', keys: edit.keys, state: 'down' };
      button.onRelease = { type: 'keyHold', keys: edit.keys, state: 'up' };
      return {};
    }
    case 'removeAction': {
      removeField(pageAt(config, edit.at), edit.at.key, 'action');
      return {};
    }
    case 'setIcon': {
      const page = pageAt(config, edit.at);
      switch (edit.icon.kind) {
        // Removing the key is what makes the action's default render.
        case 'default':
          removeField(page, edit.at.key, 'icon');
          break;
        // An explicit null, which the default resolution must not override.
        case 'none':
          buttonFor(page, edit.at.key).icon = null;
          break;
        case 'file':
          buttonFor(page, edit.at.key).icon = storedIcon(edit.icon.path, env);
          break;
      }
      // A new icon starts afresh: an image at 100%, a built-in following Icon size (board 25b).
      // So Clear icon (the default) returns a key to following.
      removeField(page, edit.at.key, 'iconScale');
      return {};
    }
    case 'setIconScale': {
      const page = pageAt(config, edit.at);
      if (edit.percent === null) {
        removeField(page, edit.at.key, 'iconScale');
        return {};
      }
      if (!validIconScale(edit.percent)) throw new EditError(`icon scale must be from ${ICON_SCALE.min} to ${ICON_SCALE.max}%`);
      buttonFor(page, edit.at.key).iconScale = edit.percent;
      return {};
    }
    case 'setKeyBackground': {
      const page = pageAt(config, edit.at);
      if (edit.color === null) {
        removeField(page, edit.at.key, 'background');
        return {};
      }
      if (!HEX_COLOR.test(edit.color)) throw new EditError(`"${edit.color}" is not a colour like #1d2a4a`);
      buttonFor(page, edit.at.key).background = edit.color.toLowerCase();
      return {};
    }
    case 'setActionIcon': {
      const action = pageAt(config, edit.at).buttons[edit.at.key]?.action;
      if (!action || !pairIconFields(action).includes(edit.field)) throw new EditError(`this key's action has no ${edit.field}`);
      if (edit.icon.kind === 'none') throw new EditError('a state icon is a file, a built-in, or the default — not "none"');
      if (edit.icon.kind === 'default') delete action[edit.field];
      else action[edit.field] = storedIcon(edit.icon.path, env);
      return {};
    }
    case 'setLayer': {
      const page = pageAt(config, edit.at);
      const kind = controlKind(page.panel?.controls.find((c) => c.id === edit.at.key));
      if (kind === 'button' || !(LAYERS[kind] as readonly string[]).includes(edit.layer)) throw new EditError(`this control has no ${edit.layer} layer`);
      const button = buttonFor(page, edit.at.key);
      const layers = { ...(button.layers ?? {}) };
      if (edit.icon.kind === 'default') {
        delete layers[edit.layer];
        // Where a knob's pointer rests depends on its art: the built-in knob turns from the default angles.
        if (edit.layer === 'knob') delete button.angles;
      } else if (edit.icon.kind === 'none') {
        if (!LAYERS_THAT_MAY_BE_NONE.includes(edit.layer)) throw new EditError(`the ${edit.layer} cannot be none`);
        (layers as Record<string, string | null>)[edit.layer] = null;
      } else {
        (layers as Record<string, string | null>)[edit.layer] = storedIcon(edit.icon.path, env);
      }
      if (Object.keys(layers).length === 0) delete button.layers;
      else button.layers = layers;
      if (Object.keys(button).length === 0) delete page.buttons[edit.at.key];
      return {};
    }
    case 'setAngles': {
      const page = pageAt(config, edit.at);
      if (controlKind(page.panel?.controls.find((c) => c.id === edit.at.key)) !== 'dial') throw new EditError('only a dial has angles');
      if (edit.angles === null) {
        removeField(page, edit.at.key, 'angles');
        return {};
      }
      if (!validAngles(edit.angles)) throw new EditError('the knob turns from −360° to 360°, at least 10° and at most one turn');
      buttonFor(page, edit.at.key).angles = { start: Math.round(edit.angles.start), end: Math.round(edit.angles.end) };
      return {};
    }
    case 'setStep': {
      const page = pageAt(config, edit.at);
      if (controlKind(page.panel?.controls.find((c) => c.id === edit.at.key)) === 'button') throw new EditError('only a slider or dial has a step');
      if (!validStep(edit.step)) throw new EditError(`a step is a whole number from ${STEP.min} to ${STEP.max}`);
      if (edit.step === STEP.default) removeField(page, edit.at.key, 'step');
      else buttonFor(page, edit.at.key).step = edit.step;
      return {};
    }
    case 'setLevel': {
      const page = pageAt(config, edit.at);
      if (controlKind(page.panel?.controls.find((c) => c.id === edit.at.key)) === 'button') throw new EditError('only a slider or dial shows a level');
      if (edit.color !== null && !/^#[0-9a-fA-F]{6}$/.test(edit.color)) throw new EditError('a colour is "#rrggbb"');
      // Shown in the action's colour is the default, and stored as nothing.
      if (edit.show && edit.color === null) {
        removeField(page, edit.at.key, 'level');
        return {};
      }
      buttonFor(page, edit.at.key).level = { ...(edit.show ? {} : { show: false }), ...(edit.color !== null ? { color: edit.color.toLowerCase() } : {}) };
      return {};
    }
    case 'setLabel': {
      const page = pageAt(config, edit.at);
      if (edit.label === null || edit.label === '') removeField(page, edit.at.key, 'label');
      else buttonFor(page, edit.at.key).label = edit.label;
      return {};
    }
    case 'setLabelStyle': {
      const page = pageAt(config, edit.at);
      if (edit.value === null) {
        removeField(page, edit.at.key, edit.field);
        return {};
      }
      const button = buttonFor(page, edit.at.key);
      if (edit.field === 'labelSize') {
        if (typeof edit.value !== 'number' || !Number.isFinite(edit.value) || edit.value <= 0) {
          throw new EditError('label size must be a positive number of pixels');
        }
        button.labelSize = edit.value;
      } else if (edit.field === 'labelPosition') {
        if (edit.value !== 'top' && edit.value !== 'center' && edit.value !== 'bottom') {
          throw new EditError(`"${String(edit.value)}" is not a label position`);
        }
        button.labelPosition = edit.value;
      } else {
        if (typeof edit.value !== 'string' || edit.value.trim() === '') throw new EditError('label colour must be a colour');
        button.labelColor = edit.value;
      }
      return {};
    }
    case 'clearButton': {
      delete pageAt(config, edit.at).buttons[edit.at.key];
      return {};
    }
    case 'putButtons': {
      const page = pageAt(config, { profile: edit.profile, serial: edit.serial, page: edit.page, key: '0' });
      const seen = new Set<string>();
      for (const { key, button } of edit.writes) {
        if (typeof key !== 'string' || !CONTROL_ID.test(key)) throw new EditError(`"${String(key)}" is not a key`);
        // Two writes to one slot would make the result depend on their order.
        if (seen.has(key)) throw new EditError(`key "${key}" is written twice in one edit`);
        seen.add(key);
        // {} is an empty slot anyway, so it is written as one — as removeField does.
        if (button === null || Object.keys(button).length === 0) delete page.buttons[key];
        else page.buttons[key] = structuredClone(button);
      }
      return {};
    }
    case 'addPage': {
      const layout = layoutAt(config, edit.profile, edit.serial);
      const name = edit.name.trim();
      if (name === '') throw new EditError('a new page needs a name');
      rejectNameClash(layout.pages, name, (n) => `this deck already has a page called "${n}"`);
      const pageId = freshId('pg_', layout.pages, env);
      // A virtual deck's page has its own layout: the one picked, else the deck's default.
      const isVirtual = config.decks?.[edit.serial]?.virtual !== undefined;
      if (edit.panel && !isVirtual) throw new EditError('only a virtual deck\'s page has a layout of its own');
      const panel = edit.panel ?? automaticPanel(config, edit.serial);
      layout.pages[pageId] = panel ? { name, buttons: {}, panel: structuredClone(panel) } : { name, buttons: {} };
      return { pageId };
    }
    case 'addProfile': {
      const name = edit.name.trim();
      if (name === '') throw new EditError('a new profile needs a name');
      rejectNameClash(config.profiles, name, (n) => `there is already a profile called "${n}"`);
      // A profile covering no deck would show nothing and could never be seen.
      const serials = [...new Set(edit.serials)];
      if (serials.length === 0) throw new EditError('a new profile needs at least one deck');
      const profileId = freshId('prof_', config.profiles, env);
      const layouts: Record<string, LayoutDef> = {};
      for (const serial of serials) layouts[serial] = newLayout(edit.pageName, env, automaticPanel(config, serial));
      config.profiles[profileId] = { name, layouts };
      return { profileId };
    }
    case 'renamePage': {
      const layout = layoutAt(config, edit.profile, edit.serial);
      const page = Object.prototype.hasOwnProperty.call(layout.pages, edit.page) ? layout.pages[edit.page] : undefined;
      if (!page) throw new EditError(`no page with ID "${edit.page}" in profile "${edit.profile}" for deck "${edit.serial}"`);
      const name = edit.name.trim();
      if (name === '') throw new EditError('a page needs a name');
      for (const [id, other] of Object.entries(layout.pages)) {
        if (id === edit.page) continue;
        if (other.name === name || id === name) throw new EditError(`this deck already has a page called "${name}"`);
      }
      if (page.name === name) return {};
      // Before the name changes, while the old one still resolves.
      followPageName(layout, edit.page, name);
      page.name = name;
      return {};
    }
    case 'renameProfile': {
      const profile = profileAt(config, edit.profile);
      const name = edit.name.trim();
      if (name === '') throw new EditError('a profile needs a name');
      // The same rule validateConfig applies: another profile's name, or its
      // ID, would make one of the two unreachable. Its own ID is fine.
      for (const [id, other] of Object.entries(config.profiles)) {
        if (id === edit.profile) continue;
        if (other.name === name || id === name) throw new EditError(`there is already a profile called "${name}"`);
      }
      if (profile.name === name) return {};
      // Before the name changes, while the old one still resolves.
      followProfileName(config, edit.profile, name);
      profile.name = name;
      return {};
    }
    case 'deleteProfile': {
      // The rules live in shared/profile-deletion.ts, so the confirmation can
      // run the same code on a copy and cannot describe a different delete.
      deleteProfile(config, edit.profile, () => newLayout(edit.pageName, env));
      return {};
    }
    case 'deletePage': {
      const layout = layoutAt(config, edit.profile, edit.serial);
      if (!Object.prototype.hasOwnProperty.call(layout.pages, edit.page)) {
        throw new EditError(`no page with ID "${edit.page}" in profile "${edit.profile}" for deck "${edit.serial}"`);
      }
      const remaining = Object.keys(layout.pages).filter((id) => id !== edit.page);
      if (remaining.length === 0) {
        throw new EditError("a deck's layout must keep at least one page, so this one cannot be deleted");
      }
      // Before the delete: a link written as the page's name stops resolving once it is gone.
      clearPageLinks(layout, edit.page);
      delete layout.pages[edit.page];
      // An explicit startPage that no longer resolves makes the daemon refuse
      // the whole config, so it moves rather than the delete failing.
      if (layout.startPage !== undefined && resolvePage(layout, layout.startPage) === null) {
        layout.startPage = remaining[0];
      }
      return {};
    }
    case 'setBuiltinIconSize': {
      const { min, max } = BUILTIN_ICON_SIZE;
      if (edit.percent !== null && (typeof edit.percent !== 'number' || !(edit.percent >= min && edit.percent <= max))) {
        throw new EditError(`icon size must be from ${min} to ${max}%`);
      }
      if (edit.percent === null || edit.percent === DEFAULTS.builtinIconSize) {
        if (config.defaults) {
          delete config.defaults.builtinIconSize;
          if (Object.keys(config.defaults).length === 0) delete config.defaults;
        }
      } else {
        config.defaults = { ...config.defaults, builtinIconSize: edit.percent };
      }
      return {};
    }
    case 'setAppearance': {
      const { labelFont, touchFeedback, keyColor } = edit.patch;
      const next: NonNullable<Config['defaults']> = { ...config.defaults };
      if (labelFont !== undefined) {
        if (labelFont === null) delete next.labelFont;
        else if (!validFontName(labelFont)) throw new EditError(`"${String(labelFont)}" is not a font name Deckhand can use`);
        else next.labelFont = labelFont;
      }
      if (touchFeedback !== undefined) {
        if (typeof touchFeedback !== 'boolean') throw new EditError('Touch feedback must be on or off');
        if (touchFeedback) delete next.touchFeedback;
        else next.touchFeedback = false;
      }
      if (keyColor !== undefined) {
        if (keyColor === null || keyColor.toLowerCase() === DEFAULTS.background) delete next.background;
        else if (!HEX_COLOR.test(keyColor)) throw new EditError(`"${keyColor}" is not a colour like #1d2a4a`);
        else next.background = keyColor.toLowerCase();
      }
      if (Object.keys(next).length === 0) delete config.defaults;
      else config.defaults = next;
      return {};
    }
    case 'setLabelSize': {
      const { min, max } = LABEL_SIZE;
      if (edit.size !== null && (typeof edit.size !== 'number' || !(edit.size >= min && edit.size <= max))) {
        throw new EditError(`label size must be from ${min} to ${max}`);
      }
      if (edit.size === null || edit.size === DEFAULTS.labelSize) {
        if (config.defaults) {
          delete config.defaults.labelSize;
          if (Object.keys(config.defaults).length === 0) delete config.defaults;
        }
      } else {
        config.defaults = { ...config.defaults, labelSize: edit.size };
      }
      return {};
    }
    case 'setSleep': {
      const { onLock, dimAfter, dimTo, sleepAfter } = edit.patch;
      const next: NonNullable<NonNullable<Config['defaults']>['sleep']> = { ...config.defaults?.sleep };
      if (onLock !== undefined) {
        if (typeof onLock !== 'boolean') throw new EditError('"Sleep when the screen locks" must be on or off');
        if (onLock) delete next.onLock;
        else next.onLock = false;
      }
      for (const [field, value] of [['dimAfter', dimAfter], ['sleepAfter', sleepAfter]] as const) {
        if (value === undefined) continue;
        if (value !== null && (!Number.isInteger(value) || value < 1 || value > 86400)) throw new EditError('an idle time must be from 1 second to a day');
        if (value === null) delete next[field];
        else next[field] = value;
      }
      if (dimTo !== undefined) {
        if (dimTo !== null && (typeof dimTo !== 'number' || !(dimTo >= 1 && dimTo <= 100))) throw new EditError('"Dim to" must be from 1 to 100%');
        if (dimTo === null || dimTo === DIM_TO.default) delete next.dimTo;
        else next.dimTo = dimTo;
      }
      if (Object.keys(next).length > 0) config.defaults = { ...config.defaults, sleep: next };
      else if (config.defaults) {
        delete config.defaults.sleep;
        if (Object.keys(config.defaults).length === 0) delete config.defaults;
      }
      return {};
    }
    case 'setNotifications': {
      if (edit.on) delete config.notifications;
      else config.notifications = false;
      return {};
    }
    case 'renameDeck': {
      const name = edit.name === null ? '' : edit.name.trim();
      config.decks ??= {};
      if (name === '') {
        // Back to the model name. An entry left with nothing on it goes too, so
        // clearing a name does not leave `"<serial>": {}` behind.
        const deck = config.decks[edit.serial];
        if (deck) {
          delete deck.name;
          if (Object.keys(deck).length === 0) delete config.decks[edit.serial];
        }
        if (Object.keys(config.decks).length === 0) delete config.decks;
        return {};
      }
      (config.decks[edit.serial] ??= {}).name = name;
      return {};
    }
    case 'addLayout': {
      const profile = profileAt(config, edit.profile);
      if (Object.prototype.hasOwnProperty.call(profile.layouts, edit.serial)) {
        throw new EditError(`this profile already has a layout for deck "${edit.serial}"`);
      }
      profile.layouts[edit.serial] = newLayout(edit.pageName, env, automaticPanel(config, edit.serial));
      return {};
    }
    case 'addVirtualDeck': {
      const profile = profileAt(config, edit.profile);
      config.decks ??= {};
      // Set up before and removed: its kept layouts keep their own panels,
      // and the default is the one it had (the first kept), else the size chosen.
      const kept = defaultPanelOf(config, edit.key);
      // A name kept from an earlier pairing stays.
      config.decks[edit.key] = {
        ...config.decks[edit.key],
        virtual: { output: edit.output, touch: structuredClone(edit.touch), panel: structuredClone(kept ?? edit.panel) },
      };
      // Its first page gets the deck's default size, as every page made for it
      // automatically does (2026-11-18). A layout kept from an earlier pairing
      // is used as it is, each page with its own.
      if (!Object.prototype.hasOwnProperty.call(profile.layouts, edit.key)) profile.layouts[edit.key] = newLayout(edit.pageName, env, config.decks[edit.key].virtual!.panel);
      return {};
    }
    case 'addPlacedDeck': {
      const profile = profileAt(config, edit.profile);
      const name = edit.name.trim();
      if (name === '') throw new EditError('a new deck needs a name');
      config.decks ??= {};
      const deckKey = freshId('deck-', config.decks, env);
      config.decks[deckKey] = { name, virtual: { output: edit.output, place: structuredClone(edit.place), ...(edit.showName ? { frame: { name: {} } } : {}), panel: structuredClone(edit.panel) } };
      const layout = newLayout(edit.pageName, env, edit.page ?? edit.panel);
      const pageId = layout.startPage!;
      if (edit.background) layout.pages[pageId].background = structuredClone(edit.background);
      profile.layouts[deckKey] = layout;
      return { deckKey, pageId };
    }
    case 'setFrame': {
      const virtual = config.decks?.[edit.serial]?.virtual;
      if (!virtual?.place) throw new EditError(`"${edit.serial}" is not a deck placed on a screen`);
      if (edit.frame) virtual.frame = structuredClone(edit.frame);
      else delete virtual.frame;
      // On is the field's absence.
      if (edit.aboveFullscreen) delete virtual.place.aboveFullscreen;
      else virtual.place.aboveFullscreen = false;
      return {};
    }
    case 'removePlacedDeck': {
      if (!config.decks?.[edit.key]?.virtual?.place) throw new EditError(`"${edit.key}" is not a deck placed on a screen`);
      delete config.decks[edit.key];
      for (const profile of Object.values(config.profiles)) delete profile.layouts[edit.key];
      return {};
    }
    case 'repairVirtualDeck': {
      const deck = config.decks?.[edit.key];
      if (!deck?.virtual) throw new EditError(`"${edit.key}" is not a virtual deck`);
      // A new touchscreen; its default panel stays.
      deck.virtual = { ...deck.virtual, output: edit.output, touch: structuredClone(edit.touch) };
      return {};
    }
    case 'removeVirtualDeck': {
      const deck = config.decks?.[edit.key];
      if (!deck?.virtual || deck.virtual.place) throw new EditError(`"${edit.key}" is not a touchscreen deck`);
      // Its layouts are kept for the same screen set up again: a page without
      // a panel of its own takes the default first, so none is left without a
      // size once the deck's default goes with it.
      const fallback = defaultPanelOf(config, edit.key);
      if (fallback) {
        for (const profile of Object.values(config.profiles)) {
          for (const page of Object.values(profile.layouts[edit.key]?.pages ?? {})) page.panel ??= structuredClone(fallback);
        }
      }
      delete deck.virtual;
      return {};
    }
    case 'placeVirtualDecks': {
      const decks = config.decks ?? {};
      const missing = edit.decks.find((put) => !decks[put.deck]?.virtual?.place);
      if (missing) throw new EditError(`"${missing.deck}" is not a deck placed on a screen`);
      for (const { deck: key, output, place, onTop } of edit.decks) {
        const deck = decks[key];
        const virtual = deck.virtual!;
        const { size: was, aboveFullscreen } = virtual.place!;
        const { size } = place;
        deck.virtual = { ...virtual, output, place: { ...structuredClone(place), ...(aboveFullscreen !== undefined ? { aboveFullscreen } : {}) } };
        if (size.width !== was.width || size.height !== was.height) {
          if (deck.virtual.panel) deck.virtual.panel = remakeGrid(deck.virtual.panel, size);
          for (const profile of Object.values(config.profiles)) {
            for (const page of Object.values(profile.layouts[key]?.pages ?? {})) if (page.panel) page.panel = remakeGrid(page.panel, size);
          }
        }
        if (onTop) {
          // Listed last: decks are shown in this order, and the one shown last is on top.
          delete decks[key];
          decks[key] = deck;
        }
      }
      return {};
    }
    case 'setPagePanel': {
      // "Change layout…": one page of a virtual deck at another fixed grid,
      // its keys kept by row and column; only that page changes.
      if (!config.decks?.[edit.serial]?.virtual) throw new EditError(`"${edit.serial}" is not a virtual deck`);
      const layout = layoutAt(config, edit.profile, edit.serial);
      const page = Object.prototype.hasOwnProperty.call(layout.pages, edit.page) ? layout.pages[edit.page] : undefined;
      if (!page) throw new EditError(`no page with ID "${edit.page}" in profile "${edit.profile}" for deck "${edit.serial}"`);
      // From what the page shows, by the editor's own lookup: a config not yet
      // migrated still has its panel on the layout (Codex, PR #6).
      const shows = pagePanelOf(layout, edit.page, defaultPanelOf(config, edit.serial));
      // A page is a grid or custom for its whole life (Ryan, 2026-11-20): this changes one grid to another only.
      if (isCustomLayout(shows)) throw new EditError('a custom page is changed in Edit layout, not by Change layout…');
      if (isCustomLayout(edit.panel)) throw new EditError('Change layout… gives a page another fixed grid, never a custom layout');
      layout.pages[edit.page] = regridPage(page, shows, edit.panel).page;
      return {};
    }
    case 'setLayout':
    case 'restorePage': {
      if (!config.decks?.[edit.serial]?.virtual) throw new EditError(`"${edit.serial}" is not a virtual deck`);
      const layout = layoutAt(config, edit.profile, edit.serial);
      const page = Object.prototype.hasOwnProperty.call(layout.pages, edit.page) ? layout.pages[edit.page] : undefined;
      if (!page) throw new EditError(`no page with ID "${edit.page}" in profile "${edit.profile}" for deck "${edit.serial}"`);
      if (edit.kind === 'setLayout' && !isCustomLayout(edit.panel)) throw new EditError('only a custom layout is edited in Edit layout');
      // Never saved empty: the editor keeps an empty layout to itself (answer 2, 2026-11-18).
      if (!Array.isArray(edit.panel.controls) || edit.panel.controls.length === 0) throw new EditError('a layout with no controls is never saved');
      const ids = new Set(edit.panel.controls.map((c) => c.id));
      for (const key of Object.keys(edit.buttons)) {
        if (!ids.has(key)) throw new EditError(`key "${key}" is not a control on that layout`);
      }
      // A page's kind is for its whole life (Ryan, 2026-11-20). A grid page becomes custom only while it holds no
      // key: a new page started from Blank, which waits on disk as the deck's default grid until its first control.
      if (edit.kind === 'setLayout' && !isCustomLayout(page.panel) && Object.values(page.buttons).some((b) => Object.keys(b).length > 0)) {
        throw new EditError('a grid page is not made custom: make a new page from Blank or a template');
      }
      layout.pages[edit.page] = { ...page, panel: structuredClone(edit.panel), buttons: structuredClone(edit.buttons) };
      return {};
    }
    case 'addTexture':
    case 'setPageBackground': {
      if (!config.decks?.[edit.serial]?.virtual) throw new EditError(`"${edit.serial}" is not a virtual deck: only a virtual deck's page has a background`);
      const layout = layoutAt(config, edit.profile, edit.serial);
      const page = Object.prototype.hasOwnProperty.call(layout.pages, edit.page) ? layout.pages[edit.page] : undefined;
      if (!page) throw new EditError(`no page with ID "${edit.page}" in profile "${edit.profile}" for deck "${edit.serial}"`);
      if (edit.background === null) delete page.background;
      else page.background = structuredClone(edit.background);
      if (edit.kind === 'addTexture' && !config.textures?.includes(edit.texture)) config.textures = [...(config.textures ?? []), edit.texture];
      return {};
    }
    case 'removeTexture': {
      const left = (config.textures ?? []).filter((t) => t !== edit.texture);
      if (left.length > 0) config.textures = left;
      else delete config.textures;
      for (const profile of Object.values(config.profiles)) {
        for (const layout of Object.values(profile.layouts ?? {})) {
          for (const page of Object.values(layout.pages)) {
            if (page.background?.texture !== edit.texture) continue;
            delete page.background.texture;
            if (Object.keys(page.background).length === 0) delete page.background;
          }
        }
      }
      return {};
    }
    case 'saveTemplate':
    case 'renameTemplate':
    case 'deleteTemplate': {
      try {
        config.templates =
          edit.kind === 'saveTemplate'
            ? withTemplate(config.templates, edit.name, edit.panel, edit.replace)
            : edit.kind === 'renameTemplate'
              ? renamedTemplate(config.templates, edit.name, edit.to)
              : withoutTemplate(config.templates, edit.name);
      } catch (err) {
        throw new EditError((err as Error).message);
      }
      return {};
    }
    default: {
      // An edit this main process does not know. It happens when the window
      // is newer than the main process: the editor stays running in the tray
      // across `scripts/install.sh update`, and reopening its window loads the
      // new renderer from disk. Without this, an unknown edit would change
      // nothing and report success. `never` makes a kind added to Edit without a case
      // here a type error.
      const unknown: never = edit;
      throw new EditError(
        `this editor does not know how to "${(unknown as { kind?: unknown }).kind}". ` +
          'It was probably updated while running: quit it from the tray menu and start it again.',
      );
    }
  }
}

/** The config file's text as the editor writes it: two-space JSON and a final newline, like the daemon's bootstrap. */
export function serializeConfig(config: Config): string {
  return JSON.stringify(config, null, 2) + '\n';
}
