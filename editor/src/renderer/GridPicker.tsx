import { useEffect, useId, useState } from 'react';
import { gridFor, MAX_CUSTOM_COLUMNS, MAX_CUSTOM_ROWS, PRESET_SIZES, type Grid, type PanelSize, type ScreenSize } from '../../../src/panel-presets.js';
import { customOf, SIZE_NAMES } from '../shared/grid-choice.js';
import { newestFirst } from '../shared/templates.js';
import type { TemplateDef } from '../../../src/types.js';
import { TemplateRows } from './Templates.js';

// The grid picker, shared by Settings › Decks' Add (the deck's default size) and the
// main window's New page and Change layout…. Its state and the panels it makes are pure, in shared/grid-choice.ts, so they are tested without a DOM.
export { choiceOf, customOf, gridStateOf, gridStateOfChoice, panelOf, SIZE_NAMES, type GridState } from '../shared/grid-choice.js';

/** A stored preset's display name; anything else (a hand-edited value) reads as Grid Size. */
export function sizeName(preset: string | undefined): string {
  return preset && preset in SIZE_NAMES ? SIZE_NAMES[preset as PanelSize] : SIZE_NAMES.custom;
}

/** "3 × 8 keys, about 26 mm" — a size as the picker offers it. */
export function describeGrid(grid: Grid): string {
  const keys = `${grid.rows} × ${grid.columns} keys`;
  return grid.keyMm !== null ? `${keys}, about ${Math.round(grid.keyMm)} mm` : `${keys}, ${grid.keyPx} px`;
}

/**
 * The sizes offered: in a deck's own area, a small one gives the same grid for
 * several, and each grid is offered once, Medium before the others, as it is
 * what is chosen to begin with.
 */
function sizesFor(screen: ScreenSize): ReadonlyArray<Exclude<PanelSize, 'custom'>> {
  if (!screen.tight) return PRESET_SIZES;
  const of = (size: PanelSize) => ((g) => `${g.rows} × ${g.columns}`)(gridFor(screen, size));
  const offered = new Map<string, Exclude<PanelSize, 'custom'>>();
  for (const size of ['medium', 'small', 'large'] as const) if (!offered.has(of(size))) offered.set(of(size), size);
  return PRESET_SIZES.filter((size) => [...offered.values()].includes(size));
}

/** The picker: Small, Medium, Large with what each gives on this screen, or Grid Size's rows and columns. */
export function GridPicker({ screen, size, rows, columns, onChange, blank, templates }: {
  screen: ScreenSize;
  size: PanelSize;
  rows: string;
  columns: string;
  onChange: (next: { size?: PanelSize; rows?: string; columns?: string }) => void;
  /**
   * New page and Change layout… only (round 2a): Blank, an empty custom
   * layout, after the fixed grids; and a deck drawn out on a screen. Never for
   * a touchscreen in Settings › Decks' Add, which offers only the fixed grids
   * (Ryan, 2026-11-18).
   */
  blank?: { chosen: boolean; onChoose: () => void };
  /**
   * New page (round 2b): the saved templates after Blank, newest first,
   * in the same radio group, renamed and deleted from here (20a–20g). A deck
   * drawn out is offered them too, to choose from only.
   */
  templates?: { list: TemplateDef[]; chosen: string | null; onChoose: (name: string) => void; onRename?: (name: string, to: string) => Promise<string | null>; onDelete?: (name: string) => Promise<string | null> };
}) {
  // Two pickers in one window must not share a radio group.
  const group = useId();
  const custom = customOf(rows, columns);
  const grid = gridFor(screen, size, custom);
  return (
    <div className="vd-sizes" role="radiogroup" aria-label="Grid size">
      {[...sizesFor(screen), 'custom' as const].map((s) => (
        <label key={s} className="vd-size" data-vd-size={s}>
          <input
            type="radio"
            name={group}
            checked={size === s && !blank?.chosen && !templates?.chosen}
            // Grid Size starts from the size picked before it, so its fields are never empty.
            onChange={() => onChange(s === 'custom' ? { size: s, rows: String(grid.rows), columns: String(grid.columns) } : { size: s })}
          />
          <span className="vd-size-name">{SIZE_NAMES[s]}</span>
          <span className="muted small">{s === 'custom' ? 'set the rows and columns' : describeGrid(gridFor(screen, s))}</span>
        </label>
      ))}
      {blank && (
        <label className="vd-size" data-vd-size="blank">
          <input type="radio" name={group} checked={blank.chosen} onChange={blank.onChoose} />
          <span className="vd-size-name">Blank</span>
          <span className="muted small">Custom layout, empty</span>
        </label>
      )}
      {templates && <TemplateRows group={group} templates={newestFirst(templates.list)} screen={screen} chosen={templates.chosen} onChoose={templates.onChoose} onRename={templates.onRename} onDelete={templates.onDelete} />}
      {size === 'custom' && !blank?.chosen && !templates?.chosen && (
        <div className="sp-fields">
          <label className="sp-field sp-field-port">
            <span className="sp-field-label">Rows</span>
            <input className="sp-input" type="number" min={1} max={MAX_CUSTOM_ROWS} value={rows} onChange={(e) => onChange({ rows: e.target.value })} data-vd-field="rows" />
          </label>
          <label className="sp-field sp-field-port">
            <span className="sp-field-label">Columns</span>
            <input className="sp-input" type="number" min={1} max={MAX_CUSTOM_COLUMNS} value={columns} onChange={(e) => onChange({ columns: e.target.value })} data-vd-field="columns" />
          </label>
          <span className="muted small vd-custom-result">
            {describeGrid(grid)} · at most {MAX_CUSTOM_ROWS} × {MAX_CUSTOM_COLUMNS}
          </span>
        </div>
      )}
    </div>
  );
}

/** A virtual deck's screen, to size a grid for it: its pixels and, when the daemon knows them, millimetres. Null until known. */
export function useVirtualScreen(key: string | null): ScreenSize | null {
  const [screen, setScreen] = useState<{ key: string; size: ScreenSize | null } | null>(null);
  useEffect(() => {
    if (key === null) return;
    let alive = true;
    void window.deckhand.virtualScreenSize(key).then((size) => alive && setScreen({ key, size }));
    return () => {
      alive = false;
    };
  }, [key]);
  return screen && screen.key === key ? screen.size : null;
}
