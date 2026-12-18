import { useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { FRAME_DEFAULTS, FRAME_LIMITS, type Frame } from '../../../src/deck-place.js';
import { LEVEL_COLOURS } from '../../../src/value-controls.js';
import { ColourPicker } from './ColourPicker.js';
import { Slider, Switch } from './settings-ui.js';
import { usePanelPlace } from './usePanelPlace.js';

interface Props {
  /** Where it opens: under the header's icon, in window coordinates. */
  anchor: DOMRect;
  name: string;
  /** As saved, never as previewed. */
  frame: Frame;
  aboveFullscreen: boolean;
  disabled: boolean;
  /** Drawn on the deck in the editor while something is being changed, until what is saved comes back. */
  onPreview: (preview: { frame: Frame; name?: string } | null) => void;
  onChange: (frame: Frame, aboveFullscreen: boolean) => void;
  onRename: (name: string) => void;
  onClose: () => void;
}

/**
 * A placed deck's Frame (32a): opened from its own icon on the deck's header, for
 * the deck, so it is the same on every page. The options of what is not shown go
 * away, and are there again as they were if it is shown once more while the panel
 * is open. Every change is saved at once; a slider when it is let go, the deck in
 * the editor following it meanwhile; the name when the field is left.
 */
export function FramePanel({ anchor, name, frame, aboveFullscreen, disabled, onPreview, onChange, onRename, onClose }: Props) {
  const [typed, setTyped] = useState(name);
  const rename = () => {
    const next = typed.trim();
    if (next !== '' && next !== name) onRename(next);
    else {
      setTyped(name);
      onPreview(null);
    }
  };
  const close = () => {
    rename();
    onClose();
  };
  const { panel, place } = usePanelPlace(anchor, '[data-frame-icon]', false, close);
  const lastName = useRef(frame.name ?? { logo: false, align: 'left' as const });
  const lastBorder = useRef(frame.border ?? FRAME_DEFAULTS.border!);
  if (frame.name) lastName.current = frame.name;
  if (frame.border) lastBorder.current = frame.border;
  const save = (patch: Partial<Frame>) => onChange({ ...frame, ...patch }, aboveFullscreen);
  const { name: shown, border } = frame;

  /** One of the sliders, for a part of the frame. */
  const slider = (label: string, value: number, { min, max }: { min: number; max: number }, patch: (value: number) => Partial<Frame>, key: string) => (
    <div className="background-part" data-frame={key}>
      <span className="background-label">{label}</span>
      <Slider label={label} value={value} min={min} max={max} step={1} unit=" px" disabled={disabled} onPreview={(v) => onPreview({ frame: { ...frame, ...patch(v) } })} onCommit={(v) => save(patch(v))} />
    </div>
  );

  return createPortal(
    <div ref={panel} className="background-panel frame-panel glass" role="dialog" aria-label={`Frame of ${name}`} data-frame-panel="" style={{ left: place.left, top: place.top }}>
      <div className="background-panel-head">
        <span className="background-panel-title">Frame</span>
        <span className="background-panel-page">{name}</span>
      </div>
      <div className="background-part">
        <span className="background-label">Name</span>
        <input
          className="frame-name"
          aria-label="Name"
          value={typed}
          maxLength={200}
          spellCheck={false}
          disabled={disabled}
          onChange={(e) => {
            setTyped(e.target.value);
            onPreview({ frame, name: e.target.value.trim() || name });
          }}
          onBlur={rename}
          onKeyDown={(e) => e.key === 'Enter' && rename()}
          data-frame-name=""
        />
      </div>
      <Toggle name="showName" label="Show name" checked={shown !== null} disabled={disabled} onChange={(on) => save({ name: on ? lastName.current : null })} />
      {shown && (
        <>
          <Toggle name="logo" label="Logo" checked={shown.logo} disabled={disabled} onChange={(logo) => save({ name: { ...shown, logo } })} />
          <Either label="Align" name="align" options={[['left', 'Left'], ['center', 'Centre']]} value={shown.align} disabled={disabled} onChange={(align) => save({ name: { ...shown, align } })} />
        </>
      )}
      <div className="frame-line" />
      <Either label="Border" name="border" options={[['none', 'None'], ['line', 'Line']]} value={border ? 'line' : 'none'} disabled={disabled} onChange={(to) => save({ border: to === 'line' ? lastBorder.current : null })} />
      {border && (
        <>
          <div className="background-part">
            <span className="background-label">Border colour</span>
            <ColourPicker
              value={border.color}
              defaultColor={FRAME_DEFAULTS.border!.color}
              defaultTitle={FRAME_DEFAULTS.border!.color}
              label="Border colour"
              disabled={disabled}
              onChange={(color) => save({ border: { ...border, color: color ?? FRAME_DEFAULTS.border!.color } })}
              name="border"
              swatches={LEVEL_COLOURS}
            />
          </div>
          {slider('Thickness', border.width, FRAME_LIMITS.border, (width) => ({ border: { ...border, width } }), 'thickness')}
        </>
      )}
      {slider('Corners', frame.radius, FRAME_LIMITS.radius, (radius) => ({ radius }), 'corners')}
      {slider('Padding', frame.padding, FRAME_LIMITS.padding, (padding) => ({ padding }), 'padding')}
      <Toggle name="shadow" label="Shadow" checked={frame.shadow} disabled={disabled} onChange={(shadow) => save({ shadow })} />
      <Toggle name="hideEmpty" label="Hide empty keys" checked={frame.hideEmpty} disabled={disabled} onChange={(hideEmpty) => save({ hideEmpty })} />
      <div className="frame-line" />
      <span className="background-panel-title">On screen</span>
      <Toggle name="aboveFullscreen" label="Above fullscreen apps" checked={aboveFullscreen} disabled={disabled} onChange={(on) => onChange(frame, on)} />
    </div>,
    document.body,
  );
}

function Toggle({ name, label, checked, disabled, onChange }: { name: string; label: string; checked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  const id = useId();
  return (
    <div className="frame-toggle" data-frame={name}>
      <label htmlFor={id}>{label}</label>
      <Switch id={id} checked={checked} disabled={disabled} onChange={onChange} />
    </div>
  );
}

function Either<T extends string>({ label, name, options, value, disabled, onChange }: { label: string; name: string; options: ReadonlyArray<readonly [T, ReactNode]>; value: T; disabled: boolean; onChange: (value: T) => void }) {
  return (
    <div className="background-part" data-frame={name}>
      <span className="background-label">{label}</span>
      <div className="background-fit" role="radiogroup" aria-label={label}>
        {options.map(([option, text]) => (
          <button key={option} role="radio" aria-checked={value === option} className={value === option ? 'background-fit-on' : undefined} disabled={disabled} onClick={() => value !== option && onChange(option)} data-frame-choice={option}>
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}
