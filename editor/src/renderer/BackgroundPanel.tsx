import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { backgroundOf, pictureOf, type ShownBackground } from '../../../src/background-def.js';
import { BUILTIN_TEXTURES, builtinTexture, textureRef } from '../../../src/textures.js';
import type { PageBackgroundDef } from '../../../src/types.js';
import type { IconFolderEntry, IconSearchMatch } from '../shared/bridge.js';
import { iconUrl } from '../shared/icons.js';
import { EMPTY_PLACE, FolderBar, useFolderBrowser, type PickerPlace } from './FolderBrowser.js';
import { checkImage, useImageCheck } from './image-check.js';
import { Slider } from './settings-ui.js';

/** Board 27a's colours, black first: the background starts black (Ryan, 2026-11-17). */
export const BACKGROUND_SWATCHES = ['#000000', '#1d2a4a', '#131628', '#2b2350', '#3b1f3a', '#4a1f2b', '#4a2f17', '#3d3a16', '#17382c', '#103840', '#0b0c12', '#2a2d3e'];

/** The one line below 100%, for every virtual deck (35b). */
export const SEE_THROUGH_LINE = 'Shows what’s behind it.';

interface Props {
  /** Where it opens: under the header's background icon, in window coordinates. */
  anchor: DOMRect;
  /** The page it belongs to, named at its top right (24b). */
  pageName: string;
  background: PageBackgroundDef | undefined;
  /** The person's own textures (Config.textures), offered after the built-in ones. */
  textures: readonly string[];
  /** How many pages have the texture chosen here, this one among them. */
  pagesWithIt: number;
  iconStamps: Record<string, string>;
  /** The deck's screen is GNOME's full-screen window, not a layer-shell surface (control/protocol.ts `surface`). */
  fullscreenWindow: boolean;
  disabled: boolean;
  /** Drawn on the page while the opacity is moved, until the saved change comes back as a new config (App). */
  onPreview: (background: PageBackgroundDef | null) => void;
  /** Saved: the whole background, or null for plain black and opaque, as the page had before. */
  onChange: (background: PageBackgroundDef | null) => void;
  /** A texture added to the list and chosen here, in one go. */
  onAddTexture: (texture: string, background: PageBackgroundDef) => void;
  onRemoveTexture: (texture: string) => void;
  onClose: () => void;
}

/** The background as stored: only what differs from black, Fill and 100%; null when nothing does. */
function stored(b: ShownBackground): PageBackgroundDef | null {
  const out: PageBackgroundDef = {};
  if (b.color.toLowerCase() !== '#000000') out.color = b.color.toLowerCase();
  // One layer: a texture or an image, never both.
  if (b.texture !== null) out.texture = b.texture;
  else if (b.image !== null) {
    out.image = b.image;
    if (b.fit !== 'fill') out.fit = b.fit;
  }
  if (b.opacity !== 100) out.opacity = b.opacity;
  return Object.keys(out).length === 0 ? null : out;
}

/**
 * A page's background (24a, 32d): opened from the background icon on a virtual
 * deck's header, for the page that is showing, which it names. A colour; a
 * texture, built in or the person's own, or an image as Fill, Fit or Tile, one
 * layer, so choosing either clears the other; and one opacity for the whole,
 * 0–100% in steps of 5. Below 100%, one line says what that does. Esc, or a
 * click outside it, closes it. Every change is saved at once, as every other
 * edit is.
 */
export function BackgroundPanel({ anchor, pageName, background, textures, pagesWithIt, iconStamps, fullscreenWindow, disabled, onPreview, onChange, onAddTexture, onRemoveTexture, onClose }: Props) {
  const b = backgroundOf(background);
  const panel = useRef<HTMLDivElement>(null);
  /** The image chooser, open over the panel: for this page's image, or for a texture to add. */
  const [choosing, setChoosing] = useState<'image' | 'texture' | null>(null);
  /** Remove… was clicked on a texture other pages have too: this one, waiting for a yes. */
  const [removing, setRemoving] = useState<string | null>(null);
  const [hex, setHex] = useState(b.color);
  const [swatches, setSwatches] = useState(false);
  const picture = pictureOf(b)?.source ?? null;
  const verdict = useImageCheck(picture, picture ? iconStamps[picture] : undefined);
  useEffect(() => setHex(b.color), [b.color]);

  // Esc or a click outside closes it — not while the image chooser is open over it.
  useEffect(() => {
    if (choosing) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    const down = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (target && (panel.current?.contains(target) || target.closest('[data-background-icon]'))) return;
      onClose();
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', down, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', down, true);
    };
  }, [choosing, onClose]);

  // Under the icon, right edges together; kept inside the window.
  const [place, setPlace] = useState<{ left: number; top: number }>({ left: anchor.right, top: anchor.bottom + 6 });
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, anchor.right - width));
    const below = anchor.bottom + 6;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, anchor.top - height - 6) : below;
    setPlace({ left, top });
  }, [anchor.left, anchor.top, anchor.right, anchor.bottom]);
  // Taller since — the colours opened, a texture added: moved up only as far as it takes to stay in the window.
  useLayoutEffect(() => {
    const el = panel.current;
    if (el) setPlace((p) => (p.top + el.offsetHeight > window.innerHeight - 8 ? { ...p, top: Math.max(8, window.innerHeight - 8 - el.offsetHeight) } : p));
  });

  const save = (patch: Partial<typeof b>) => onChange(stored({ ...b, ...patch }));
  const ofTexture = (texture: string | null) => ({ ...b, texture, image: null, fit: 'fill' as const });
  // One named by hand and not on the list is shown all the same, or the row would say None.
  const own = b.texture !== null && !builtinTexture(b.texture) && !textures.includes(b.texture) ? [...textures, b.texture] : textures;
  const addTexture = (texture: string) => {
    const next = stored(ofTexture(texture));
    if (next) onAddTexture(texture, next);
  };
  const removeTexture = (texture: string) => {
    setRemoving(null);
    onRemoveTexture(texture);
  };
  const refused = verdict?.state === 'refused' && (
    <p className="background-refused" data-background-refused="">
      {verdict.message} The colour is shown instead.
    </p>
  );
  const typedHex = (text: string) => {
    setHex(text);
    const value = text.startsWith('#') ? text : `#${text}`;
    if (/^#[0-9a-fA-F]{6}$/.test(value)) save({ color: value.toLowerCase() });
  };

  return createPortal(
    <>
      <div
        ref={panel}
        className="background-panel glass"
        role="dialog"
        aria-label={`Background of ${pageName}`}
        data-background-panel={pageName}
        style={{ left: place.left, top: place.top }}
      >
        <div className="background-panel-head">
          <span className="background-panel-title">Background</span>
          <span className="background-panel-page" title="Every page has its own background">
            {pageName}
          </span>
        </div>

        <div className="background-part">
          <span className="background-label">Colour</span>
          <div className="background-field">
            <button
              className="background-swatch"
              style={{ background: b.color }}
              aria-label="Choose a colour"
              aria-expanded={swatches}
              disabled={disabled}
              onClick={() => setSwatches((open) => !open)}
              data-background-swatch=""
            />
            <input
              className="background-hex"
              aria-label="Hex"
              value={hex}
              spellCheck={false}
              maxLength={7}
              disabled={disabled}
              onChange={(e) => typedHex(e.target.value.trim())}
              onBlur={() => setHex(b.color)}
              data-background-hex=""
            />
          </div>
        </div>
        {swatches && (
          <div className="background-swatches" role="listbox" aria-label="Colours">
            {BACKGROUND_SWATCHES.map((c) => (
              <button
                key={c}
                role="option"
                aria-selected={c === b.color.toLowerCase()}
                className={c === b.color.toLowerCase() ? 'background-chip background-chip-current' : 'background-chip'}
                style={{ background: c }}
                title={c}
                disabled={disabled}
                onClick={() => save({ color: c })}
                data-background-chip={c}
              />
            ))}
          </div>
        )}

        <div className="background-part">
          <span className="background-label">Texture</span>
          <div className="background-textures" role="radiogroup" aria-label="Texture">
            <button
              role="radio"
              aria-checked={b.texture === null}
              className="background-texture background-texture-none"
              aria-label="None"
              title="None"
              disabled={disabled}
              // With an image chosen None is already lit: pressing it leaves the image alone.
              onClick={() => b.texture !== null && save(ofTexture(null))}
              data-background-texture=""
            />
            {BUILTIN_TEXTURES.map(({ name, label }) => (
              <TextureTile key={name} texture={textureRef(name)} label={label} stamp={iconStamps[textureRef(name)]} chosen={b.texture === textureRef(name)} disabled={disabled} onChoose={() => save(ofTexture(textureRef(name)))} />
            ))}
            {own.map((texture) => (
              <TextureTile key={texture} texture={texture} label={fileName(texture)} stamp={iconStamps[texture]} chosen={b.texture === texture} disabled={disabled} onChoose={() => save(ofTexture(texture))} />
            ))}
            <button className="background-texture background-texture-add" aria-label="Add a texture" title="Add a texture" disabled={disabled} onClick={() => setChoosing('texture')} data-background-add-texture="">
              +
            </button>
          </div>
          <div className="background-chosen">
            {removing !== null && removing === b.texture ? (
              <>
                <span className="background-name" data-background-used="">
                  Used on {pagesWithIt} pages.
                </span>
                <button className="background-small background-small-danger" disabled={disabled} onClick={() => removeTexture(removing)} data-background-confirm-remove="">
                  Remove
                </button>
                <button className="background-small" onClick={() => setRemoving(null)} data-background-cancel-remove="">
                  Cancel
                </button>
              </>
            ) : (
              <>
                <span className="background-name" title={b.texture && !builtinTexture(b.texture) ? b.texture : undefined} data-background-texture-name="">
                  {b.texture === null ? 'None' : (builtinTexture(b.texture)?.label ?? fileName(b.texture))}
                </span>
                {b.texture !== null && !builtinTexture(b.texture) && (
                  <button
                    className="background-small"
                    disabled={disabled}
                    onClick={() => (pagesWithIt > 1 ? setRemoving(b.texture) : removeTexture(b.texture!))}
                    data-background-remove-texture=""
                  >
                    Remove…
                  </button>
                )}
              </>
            )}
          </div>
          {b.texture !== null && refused}
        </div>

        <div className="background-part">
          <span className="background-label">Image</span>
          {b.image === null ? (
            <button className="background-choose" disabled={disabled} onClick={() => setChoosing('image')} data-background-choose="">
              Choose image…
            </button>
          ) : (
            <div className="background-field">
              <button className="background-file" disabled={disabled} onClick={() => setChoosing('image')} title={b.image} data-background-file="">
                <span className="background-thumb" style={verdict?.state === 'ok' ? { backgroundImage: `url("${iconUrl(b.image, iconStamps[b.image])}")` } : undefined} />
                <span className="background-name">{fileName(b.image)}</span>
              </button>
              <button className="background-remove" aria-label="Remove the image" title="Remove the image" disabled={disabled} onClick={() => save({ image: null, fit: 'fill' })} data-background-remove="">
                ✕
              </button>
            </div>
          )}
          {b.image !== null && refused}
          {b.image !== null && (
            <div className="background-fit" role="radiogroup" aria-label="Image fit">
              {FITS.map(({ fit, label, title }) => (
                <button
                  key={fit}
                  role="radio"
                  aria-checked={b.fit === fit}
                  className={b.fit === fit ? 'background-fit-on' : undefined}
                  disabled={disabled}
                  title={title}
                  onClick={() => save({ fit })}
                  data-background-fit={fit}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="background-part background-opacity" data-background-opacity={b.opacity}>
          <span className="background-label">Opacity</span>
          <Slider
            label="Opacity"
            value={b.opacity}
            min={0}
            max={100}
            step={5}
            unit="%"
            disabled={disabled}
            onPreview={(opacity) => onPreview(stored({ ...b, opacity }) ?? {})}
            onCommit={(opacity) => save({ opacity })}
          />
        </div>
        {b.opacity < 100 && (
          <p className="background-see-through muted small" data-background-line="">
            {SEE_THROUGH_LINE}
            {fullscreenWindow && (
              <span className="background-gnome" data-background-gnome="">
                {' '}
                This desktop shows the deck as a full-screen window, which may not let anything show through.
              </span>
            )}
          </p>
        )}
      </div>
      {choosing && (
        <ImageChooser
          label={choosing === 'texture' ? 'Add a texture' : 'Choose a background image'}
          // Opens beside the one chosen; a built-in has no folder of the person's to open.
          current={choosing === 'image' ? b.image : b.texture && !builtinTexture(b.texture) ? b.texture : null}
          iconStamps={iconStamps}
          onChoose={(path) => {
            setChoosing(null);
            if (choosing === 'texture') addTexture(path);
            else save({ image: path, texture: null });
          }}
          onCancel={() => setChoosing(null)}
        />
      )}
    </>,
    document.body,
  );
}

const FITS = [
  { fit: 'fill', label: 'Fill', title: 'Covers the screen; the image is cropped' },
  { fit: 'fit', label: 'Fit', title: 'The whole image; the colour fills what is left' },
  { fit: 'tile', label: 'Tile', title: 'Repeated at its own size' },
] as const;

const fileName = (path: string) => path.split('/').pop() ?? path;

/** The widest a texture is shown in its tile in the row, so a large one is recognised and a small one is at its own size. */
const TILE_SHOWN_PX = 92;

/** One texture in the row, showing itself; one that cannot be shown is left blank, its name on the line under the row once chosen. */
function TextureTile({ texture, label, stamp, chosen, disabled, onChoose }: { texture: string; label: string; stamp: string | undefined; chosen: boolean; disabled: boolean; onChoose: () => void }) {
  const verdict = useImageCheck(texture, stamp);
  const style: CSSProperties =
    verdict?.state === 'ok' ? { backgroundImage: `url("${iconUrl(texture, stamp)}")`, backgroundSize: !builtinTexture(texture) && verdict.width > TILE_SHOWN_PX ? `${TILE_SHOWN_PX}px` : 'auto' } : {};
  return <button role="radio" aria-checked={chosen} className="background-texture" aria-label={label} title={label} style={style} disabled={disabled} onClick={onChoose} data-background-texture={texture} />;
}

type Item = { kind: 'folder'; entry: IconFolderEntry } | { kind: 'image'; entry: IconFolderEntry | IconSearchMatch };

/**
 * Choosing a background image, or a texture to add, picked like an icon (24b): the icon picker's
 * folder browser — path, bookmarks, filter — and a grid of images. An image
 * the limits refuse is dimmed, its reason on one line under the grid, and
 * cannot be chosen (25c); built-in icons are not offered. A path is stored as
 * an icon's is, the file never copied.
 */
function ImageChooser({ label, current, iconStamps, onChoose, onCancel }: { label: string; current: string | null; iconStamps: Record<string, string>; onChoose: (path: string) => void; onCancel: () => void }) {
  const [place, setPlace] = useState<PickerPlace>(EMPTY_PLACE);
  const browser = useFolderBrowser('icon', current, place, setPlace, () => setMessage(null));
  const { listing, search, listError, searching } = browser;
  const [message, setMessage] = useState<string | null>(null);
  const [refused, setRefused] = useState<ReadonlySet<string>>(new Set());
  const [checking, setChecking] = useState<string | null>(null);
  /** Bumped by every pick and by closing: a check that comes back after either chooses nothing (Codex, PR #10). */
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const cancel = () => {
    generation.current++;
    onCancel();
  };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      cancel();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onCancel]);

  const items: Item[] = (
    search
      ? search.matches.map((entry): Item => ({ kind: 'image', entry }))
      : [...(listing?.folders ?? []).map((entry): Item => ({ kind: 'folder', entry })), ...(listing?.images ?? []).map((entry): Item => ({ kind: 'image', entry }))]
  ).filter((item) => !item.entry.configPath.startsWith('builtin:'));

  const pick = async (entry: IconFolderEntry | IconSearchMatch) => {
    if (refused.has(entry.path)) return;
    const mine = ++generation.current;
    setChecking(entry.path);
    // The listing's own stamp: a file changed since it was last checked is checked again.
    const verdict = await checkImage(entry.configPath, entry.stamp ?? iconStamps[entry.configPath]);
    if (mine !== generation.current) return;
    setChecking(null);
    if (verdict.state === 'refused') {
      setRefused((s) => new Set(s).add(entry.path));
      setMessage(verdict.message);
      return;
    }
    onChoose(entry.configPath);
  };

  return createPortal(
    <div className="image-chooser-scrim" onPointerDown={(e) => e.target === e.currentTarget && cancel()}>
      <div className="image-chooser glass" role="dialog" aria-label={label} data-image-chooser="">
        <div className="picker">
          <FolderBar browser={browser} filterLabel="Filter images" />
          <div className="picker-grid" role="listbox" aria-label="Images">
            {items.map((item) => {
              const { entry } = item;
              const classes = ['picker-item', `picker-${item.kind}`];
              if (refused.has(entry.path)) classes.push('picker-item-refused');
              if (current !== null && entry.configPath === current) classes.push('picker-item-current');
              return (
                <button
                  key={entry.path}
                  className={classes.join(' ')}
                  role="option"
                  aria-selected={false}
                  aria-busy={checking === entry.path}
                  title={entry.configPath}
                  data-path={entry.path}
                  onClick={() => (item.kind === 'folder' ? browser.openFolder(entry.path) : void pick(entry))}
                >
                  {item.kind === 'folder' ? (
                    <span className="picker-folder-glyph" aria-hidden>
                      ▸
                    </span>
                  ) : (
                    <img className="picker-thumb" src={iconUrl(entry.path, entry.stamp)} alt="" loading="lazy" decoding="async" draggable={false} />
                  )}
                  <span className="picker-name">{entry.name}</span>
                </button>
              );
            })}
          </div>
          <div className="picker-bottom">
            <p className={message ? 'small picker-status image-chooser-refused' : 'muted small picker-status'} data-image-chooser-message="">
              {message ??
                (listError
                  ? `Cannot open this folder: ${listError}`
                  : searching
                    ? 'Searching…'
                    : 'PNG, JPEG, WebP, GIF or SVG, up to 10 MB and 4096 px on the longer side.')}
            </p>
            <div className="picker-actions">
              <button onClick={cancel}>Cancel</button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
