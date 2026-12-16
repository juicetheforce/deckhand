// Background textures (src/textures.ts): the two edits that change the person's
// own list, and where the editor finds a built-in one's file.

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Config } from '../../src/types.js';
import { validateConfig } from '../../src/config.js';
import { makePanel } from '../../src/panel-presets.js';
import { BUILTIN_TEXTURES, textureRef } from '../../src/textures.js';
import { CHECKOUT_BUILTIN_ICON_DIR, iconFilePath } from '../src/main/builtin-icons.js';
import { applyEdit } from '../src/main/config-document.js';
import { watchedImages } from '../src/renderer/model.js';
import type { Edit } from '../src/shared/edits.js';

let failures = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL ${name}\n       ${String((err as Error).stack ?? err).split('\n').slice(0, 6).join('\n       ')}`);
  }
}

const KEY = 'GRA-6e4e';
const WEAVE = '~/Pictures/weave.png';
const env = { homeDir: '/home/test', randomHex: () => '0001' };
const panel = makePanel({ width: 1920, height: 720, widthMm: 243, heightMm: 91 }, 'medium');
const page = (background?: object) => ({ panel: structuredClone(panel), buttons: {}, ...(background ? { background } : {}) });
const base = (textures?: string[]): Config =>
  validateConfig({
    ...(textures ? { textures } : {}),
    decks: { [KEY]: { virtual: { output: 'DP-4', panel } } },
    profiles: {
      p: { layouts: { [KEY]: { pages: { main: page({ color: '#102030', image: '~/dusk.png', fit: 'fit' }), two: page({ texture: WEAVE }), three: page({ texture: 'builtin:carbon-fibre' }) } } } },
      q: { layouts: { [KEY]: { pages: { main: page({ texture: WEAVE, color: '#204060', opacity: 40 }) } } } },
    },
  });
const apply = (config: Config, edit: Edit) => {
  applyEdit(config, edit, env);
  return validateConfig(config);
};
const ground = (c: Config, profile: string, id: string) => c.profiles[profile].layouts[KEY].pages[id].background;
const add = (texture: string): Edit => ({ kind: 'addTexture', texture, profile: 'p', serial: KEY, page: 'main', background: { texture, color: '#102030' } });

await check('added: last on the list, and the page it was added from has it in place of its image', () => {
  const c = apply(base(['~/old.png']), add('~/new.png'));
  assert.deepEqual(c.textures, ['~/old.png', '~/new.png']);
  assert.deepEqual(ground(c, 'p', 'main'), { texture: '~/new.png', color: '#102030' });
  assert.deepEqual(ground(c, 'p', 'two'), { texture: WEAVE });
});
await check('one already there is chosen, not listed twice', () => assert.deepEqual(apply(base([WEAVE]), add(WEAVE)).textures, [WEAVE]));
await check('added only from a page of a virtual deck', () => {
  const c = base();
  assert.throws(() => apply(c, { ...add(WEAVE), page: 'gone' } as Edit), /no page/);
  assert.throws(() => apply(c, { ...add(WEAVE), serial: 'XL' } as Edit), /not a virtual deck/);
  assert.equal(c.textures, undefined);
});
await check('removed: off the list, and off every page with it in every profile, each left with its colour and opacity', () => {
  const c = apply(base(['~/old.png', WEAVE]), { kind: 'removeTexture', texture: WEAVE });
  assert.deepEqual(c.textures, ['~/old.png']);
  assert.equal(ground(c, 'p', 'two'), undefined, 'a page with nothing else is plain black, nothing stored');
  assert.deepEqual(ground(c, 'q', 'main'), { color: '#204060', opacity: 40 });
  assert.deepEqual(ground(c, 'p', 'three'), { texture: 'builtin:carbon-fibre' });
  assert.deepEqual(ground(c, 'p', 'main'), { color: '#102030', image: '~/dusk.png', fit: 'fit' });
});
await check('the last one removed: no empty list left', () => assert.equal('textures' in apply(base([WEAVE]), { kind: 'removeTexture', texture: WEAVE }), false));

await check("a built-in one's file is found beside the built-in icons; one this version does not have is none", async () => {
  for (const { name } of BUILTIN_TEXTURES) {
    const file = iconFilePath(textureRef(name), CHECKOUT_BUILTIN_ICON_DIR);
    assert.equal(file, path.join(CHECKOUT_BUILTIN_ICON_DIR, '..', 'textures', `${name}.png`));
    assert.ok((await fs.stat(file as string)).size > 0);
  }
  assert.equal(iconFilePath('builtin:leather', CHECKOUT_BUILTIN_ICON_DIR), null);
});
await check("a shown page's texture is watched, so a file put back is drawn again", () =>
  assert.deepEqual(watchedImages([{ buttons: {}, background: { texture: WEAVE } }, { buttons: {}, background: { image: '~/dusk.png' } }, { buttons: {} }]), [WEAVE, '~/dusk.png']));

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
