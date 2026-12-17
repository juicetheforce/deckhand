import type { ReactNode } from 'react';
import { fontFamily } from '../../../src/config-common.js';
import { deckBox, SHADOW, stripOf, type Frame } from '../../../src/deck-place.js';
import { LOGO_SMALL } from '../../../src/logo.js';
import { nameLetters, STRIP, TONES, type NameLook } from '../../../src/name-strip.js';
import type { PageBackgroundDef, PlaceDef } from '../../../src/types.js';
import { PageGround } from './PageGround.js';

/**
 * A deck placed on a screen as it is there (31a): its page in its frame — the
 * padding round the keys, the border, the corners, the shadow, and the strip
 * with its name — at its own size, a unit of its screen to a pixel at 100%. The
 * deck draws the same from the same numbers (src/deck-frame.ts). The page's
 * background is under all of it, so it is drawn here and not by the grid.
 */
export function PlacedDeck({ place, frame, name, font, look, background, stamp, screenPixels, children }: {
  place: PlaceDef;
  frame: Frame;
  name: string;
  /** Settings' label font. */
  font: string | undefined;
  /** Its name's letters, light or dark: as the deck has chosen, or the editor's guess from the colour alone. */
  look: NameLook;
  background: PageBackgroundDef | undefined;
  stamp?: string;
  /** How many of its screen's pixels a unit is: a texture is drawn at those. */
  screenPixels: number;
  /** The page, in an area `place.size` large. */
  children: ReactNode;
}) {
  const box = deckBox(place, frame);
  const { padding, border, name: strip } = frame;
  const radius = Math.min(frame.radius, box.width / 2, box.height / 2);
  const edge = TONES[look.tone === 'light' ? 'dark' : 'light'];
  return (
    <div
      className={frame.hideEmpty ? 'placed-deck placed-deck-hides-empty' : 'placed-deck'}
      style={{ width: box.width, height: box.height, borderRadius: radius, boxShadow: frame.shadow ? `0 ${SHADOW.down}px ${SHADOW.blur}px rgba(0, 0, 0, ${SHADOW.opacity})` : undefined }}
      data-placed-deck=""
    >
      <div className="placed-deck-ground" style={{ borderRadius: radius }}>
        <PageGround background={background} stamp={stamp} pixel={1 / screenPixels} />
      </div>
      {border && <div className="placed-deck-border" style={{ borderRadius: radius, border: `${border.width}px solid ${border.color}` }} data-placed-border="" />}
      {strip && (
        <div
          className="placed-deck-name"
          style={{ left: padding + STRIP.side, right: padding + STRIP.side, top: padding, height: STRIP.height, gap: STRIP.logoGap, justifyContent: strip.align === 'center' ? 'center' : 'flex-start' }}
          data-placed-name={strip.align}
          data-name-tone={look.tone}
        >
          {strip.logo && <svg width={STRIP.logo} height={STRIP.logo} viewBox="0 0 128 128" aria-hidden="true" dangerouslySetInnerHTML={{ __html: LOGO_SMALL }} />}
          <span
            style={{
              color: TONES[look.tone],
              fontFamily: fontFamily(font),
              fontSize: STRIP.text,
              fontWeight: STRIP.weight,
              letterSpacing: `${STRIP.spacing}em`,
              textShadow: look.edge ? `0 0 3px ${edge}, 0 0 3px ${edge}` : undefined,
            }}
          >
            {nameLetters(name)}
          </span>
        </div>
      )}
      <div className="placed-deck-page" style={{ left: padding, top: padding + stripOf(frame), width: place.size.width, height: place.size.height }}>
        {children}
      </div>
    </div>
  );
}
