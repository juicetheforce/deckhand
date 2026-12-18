/**
 * A placed deck's name on the deck itself (types.ts FrameDef `name`): a strip
 * above the page with the name in capitals, in the label font, and the Deckhand
 * logo beside it if chosen. Its sizes and colours, shared by the deck
 * (deck-frame.ts draws it) and the editor (PlacedDeck.tsx). Imports nothing.
 */

/** In the screen's own units. The strip's height, the gap from it to the page, and what is in it: its sides, the logo, the gap after it, the letters. */
export const STRIP = { height: 26, gap: 10, side: 4, logo: 24, logoGap: 7, text: 14, weight: 700, spacing: 0.05 } as const;

export type Tone = 'light' | 'dark';
/** The letters' colours: light on a dark background, dark on a light one. */
export const TONES: Record<Tone, string> = { light: '#e9ebf7', dark: '#1b1d26' };

/** The name as it is drawn on the background it is on. */
export interface NameLook {
  tone: Tone;
  /** A soft edge in the other tone behind the letters, where the background under them is light in places and dark in others, or shows what is behind the deck. */
  edge: boolean;
}

/** What is behind a see-through deck is not known; taken to be dark, as light letters with an edge are read on most things. */
const BEHIND = 0.05;
/** Light letters and dark ones have the same contrast on a background this light. */
const MIDDLE = 0.18;
/** This share of what is under the letters on the other side of the middle is enough for an edge. */
const MIXED = 0.06;

const linear = (v: number) => (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
/** How light a colour is to the eye, 0 to 1 (WCAG's relative luminance). */
export const lightness = (r: number, g: number, b: number): number => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

/** Light letters or dark, for the pixels under them: RGBA, not premultiplied. */
export function nameLook(rgba: Uint8Array): NameLook {
  const count = Math.floor(rgba.length / 4);
  let sum = 0;
  let above = 0;
  let clear = false;
  for (let at = 0; at < count * 4; at += 4) {
    const alpha = rgba[at + 3] / 255;
    if (alpha < 1) clear = true;
    const light = alpha * lightness(rgba[at], rgba[at + 1], rgba[at + 2]) + (1 - alpha) * BEHIND;
    sum += light;
    if (light > MIDDLE) above++;
  }
  const tone = count > 0 && sum / count > MIDDLE ? 'dark' : 'light';
  const other = count === 0 ? 0 : (tone === 'dark' ? count - above : above) / count;
  return { tone, edge: clear || other > MIXED };
}

/** The same for one colour at an opacity in percent: what the editor shows until the deck has said (control/protocol.ts DeckStatus.name). */
export function nameLookOf(color: string, opacity: number): NameLook {
  const n = parseInt(color.slice(1), 16);
  return nameLook(Uint8Array.of(n >> 16, (n >> 8) & 255, n & 255, Math.round((opacity / 100) * 255)));
}

/** The letters of a name on its strip. */
export const nameLetters = (name: string): string => name.trim().toLocaleUpperCase();
