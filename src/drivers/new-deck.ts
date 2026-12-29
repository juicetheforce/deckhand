import { DEFAULTS } from '../config-common.js';
import { deckBox, frameOf, pixels, placedGeometry, type Scaling } from '../deck-place.js';
import { renderFramed } from '../deck-frame.js';
import { geometryOfPanel } from '../geometry.js';
import { remakeGrid } from '../placing.js';
import type { Drawn } from '../placing-art.js';
import { renderFace } from '../render.js';
import type { Defaults, PageBackgroundDef, PanelDef, VirtualDeckDef } from '../types.js';
import { composeBox, type PlacedFace } from './panel-compose.js';
import type { PreviewDevice } from './placing.js';

/**
 * A deck that is not in the config yet, for placing it (drivers/placing.ts): a
 * grid of empty keys on its background, drawn as its session will draw it. One
 * still to be drawn out has no grid, and placing shows its rectangle alone.
 */
export class NewDeck implements PreviewDevice {
  /** Nothing to go away: no helper is behind it. */
  readonly gone = new Promise<void>(() => undefined);

  constructor(
    private readonly look: { panel?: PanelDef; background?: PageBackgroundDef; defaults?: Defaults; name: string },
    private readonly sink: (picture: Drawn, scale: number) => void,
  ) {}

  shownPanel(): PanelDef | undefined {
    return this.look.panel;
  }

  previewAt(virtual: VirtualDeckDef, scaling: Scaling): void {
    if (this.look.panel) void this.draw(this.look.panel, virtual, scaling).catch((err) => console.error(`[virtual] the new deck could not be drawn: ${(err as Error).message}`));
  }

  private async draw(panel: PanelDef, virtual: VirtualDeckDef, scaling: Scaling): Promise<void> {
    const { scale } = scaling;
    const place = virtual.place!;
    const frame = frameOf(virtual.frame);
    const { width, height, room } = deckBox(place, frame);
    const picture = { ...scaling, width: pixels(room.left + width + room.right, scale), height: pixels(room.top + height + room.bottom, scale) };
    const ground = await renderFramed(this.look.background, place, frame, picture, { text: this.look.name, font: this.look.defaults?.labelFont });
    const { keys } = placedGeometry(geometryOfPanel(remakeGrid(panel, place.size), ''), place, frame, picture);
    const { builtinIconSize, labelColor, labelSize, labelPosition, background } = { ...DEFAULTS, ...this.look.defaults };
    const blank = { builtinIconSize, labelColor, labelSize, labelPosition, background };
    const layers: PlacedFace[] = [{ x: 0, y: 0, w: picture.width, h: picture.height, rgba: ground.picture!.rgba }];
    for (const k of keys) layers.push({ x: k.x, y: k.y, w: k.w, h: k.h, rgba: await renderFace(blank, { width: k.w, height: k.h, shape: k.shape, radius: k.radius, outline: true, outlinePx: Math.max(1, Math.round(scale)) }) });
    this.sink({ width: picture.width, height: picture.height, rgba: composeBox({ x: 0, y: 0, w: picture.width, h: picture.height }, layers) }, scale);
  }
}
