import type { CSSProperties } from 'react';
import { backgroundOf, pictureOf } from '../../../src/background-def.js';
import type { PageBackgroundDef } from '../../../src/types.js';
import { iconUrl } from '../shared/icons.js';
import { useImageCheck } from './image-check.js';

/**
 * A virtual deck page's background as the editor draws it, behind its keys,
 * over the whole screen (24a, 32d): the colour, the texture or image — Fill,
 * Fit or repeated — at the page's opacity. Below 100%, a checker shows through where the real
 * screen would show what is behind it — the checker is the editor's only,
 * never drawn on the deck. An image the limits refuse is left out, as the
 * deck leaves it out.
 *
 * `inset`: how far the screen reaches beyond the box this is drawn in, in
 * pixels either side — a layout made for another screen size sits centred in
 * a screen larger than itself.
 * `pixel`: how large one pixel of the deck's screen is drawn here, in pixels.
 * A repeated picture is drawn at the screen's own pixels on the deck, so here
 * it shrinks and grows with the zoom, as the rest of the deck does.
 */
export function PageGround({ background, stamp, inset, pixel = 1 }: { background: PageBackgroundDef | undefined; stamp?: string; inset?: { x: number; y: number }; pixel?: number }) {
  const b = backgroundOf(background);
  const picture = pictureOf(b);
  const verdict = useImageCheck(picture?.source ?? null, stamp);
  const shown = picture && verdict?.state === 'ok' ? { ...picture, width: verdict.width, height: verdict.height } : null;
  const style: CSSProperties = inset && (inset.x > 0 || inset.y > 0) ? { inset: `${-inset.y}px ${-inset.x}px` } : {};
  return (
    <div
      className="page-ground"
      aria-hidden="true"
      style={style}
      data-page-ground=""
      data-ground-color={b.color.toLowerCase()}
      data-ground-opacity={b.opacity}
      data-ground-fit={b.texture !== null ? 'tile' : b.fit}
      data-ground-image={shown?.source ?? ''}
    >
      {b.opacity < 100 && <div className="page-ground-checker" />}
      <div
        className="page-ground-layer"
        style={{
          backgroundColor: b.color,
          backgroundImage: shown ? `url("${iconUrl(shown.source, stamp)}")` : undefined,
          ...(shown?.tiled
            ? { backgroundSize: `${shown.width * pixel}px ${shown.height * pixel}px`, backgroundRepeat: 'repeat', backgroundPosition: '0 0' }
            : { backgroundSize: b.fit === 'fit' ? 'contain' : 'cover' }),
          opacity: b.opacity / 100,
        }}
      />
    </div>
  );
}
