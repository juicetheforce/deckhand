import type { Config, PageBackgroundDef } from './types.js';

/**
 * Background textures (types.ts PageBackgroundDef.texture): a small image
 * repeated over a virtual deck's whole page, at the screen's own pixels.
 *
 * Three come with Deckhand, in assets/textures/, drawn by
 * scripts/make-textures.mjs. The rest are the person's own: paths to files
 * where they sit, as an icon's is, kept in the config's `textures` and offered on
 * every page of every virtual deck. Import-free, so the editor shares it.
 */

/** The built-in ones, as the editor offers them. Their names are never a built-in icon's (smoke-textures). */
export const BUILTIN_TEXTURES: ReadonlyArray<{ name: string; label: string }> = [
  { name: 'carbon-fibre', label: 'Carbon fibre' },
  { name: 'brushed-aluminium', label: 'Brushed aluminium' },
  { name: 'brushed-dark', label: 'Brushed dark' },
];

const PREFIX = 'builtin:';

/** A built-in texture as the config names it. */
export const textureRef = (name: string) => `${PREFIX}${name}`;

/** The built-in texture a config value names, or null: a path, or a name this version does not have. */
export function builtinTexture(texture: string): { name: string; label: string } | null {
  return (texture.startsWith(PREFIX) && BUILTIN_TEXTURES.find((t) => textureRef(t.name) === texture)) || null;
}

/** Every page with a background, whatever its profile and deck. */
function backgrounds(config: Config): PageBackgroundDef[] {
  return Object.values(config.profiles)
    .flatMap((profile) => Object.values(profile.layouts ?? {}))
    .flatMap((layout) => Object.values(layout.pages))
    .flatMap((page) => (page.background ? [page.background] : []));
}

/** How many pages have this texture, in every profile. */
export function pagesWithTexture(config: Config, texture: string): number {
  return backgrounds(config).filter((b) => b.texture === texture).length;
}
