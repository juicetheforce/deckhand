import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { NEW_GRID, type PairReply, type PlaceNewReply, type ScreensReply } from '../../../src/control/protocol.js';
import { around, frameOf, stripOf, type Frame } from '../../../src/deck-place.js';
import { nameLetters, STRIP, TONES } from '../../../src/name-strip.js';
import { KEY_CORNER } from '../../../src/geometry.js';
import { gridArea, gridIn, makePanel, type ScreenSize } from '../../../src/panel-presets.js';
import { screenName } from '../../../src/screen-name.js';
import { BUILTIN_TEXTURES, builtinTexture, textureRef } from '../../../src/textures.js';
import type { PanelDef } from '../../../src/types.js';
import type { VirtualDecksView } from '../shared/bridge.js';
import { iconUrl } from '../shared/icons.js';
import { pagePanelFromTemplate, templateNamed } from '../shared/templates.js';
import { GridPicker, gridStateOf, panelOf, type GridState } from './GridPicker.js';
import { useImageCheck } from './image-check.js';
import { Banner, Slider, Switch } from './settings-ui.js';

/**
 * Add a virtual deck… (boards 30a to 30f): where, then what. A touchscreen goes
 * on to being paired — the password, the tap, its grid — as it always was, in
 * this dialog. Any screen asks for a name, a size and a background, and is then
 * drawn out, or put down as a grid, on the screens themselves
 * (src/drivers/placing.ts); one drawn out is given its first page after that.
 *
 * **Nothing is saved until the end**, so Cancel and Esc add nothing, at any step.
 *
 * On GNOME one step may follow, with the deck made: a touchscreen GNOME cannot tell
 * the screen of sends its touches to another, so the tap is offered that says which
 * it is. A deck's row offers it as well, and again once it is made (VirtualDecksSettings.tsx).
 */

type Step =
  | { at: 'where' }
  | { at: 'what' }
  /** A touchscreen: waiting for the tap, then its grid. */
  | { at: 'tap' }
  | { at: 'size'; pairing: PairReply; grid: GridState }
  /** Drawn out: its first page. */
  | { at: 'page'; placed: PlaceNewReply; grid: GridState; blank: boolean; template: string | null }
  /** Made, on a screen touches may miss: the tap offered, or waited for. Its editing waits behind Settings, with `blank`. */
  | { at: 'touch'; deck: string; screen: string; blank: boolean; tapping: boolean };

/** The daemon's "nothing was tapped", in words that say what to do. */
export function pairingError(error: string, screen: string): string {
  return /nothing was tapped/.test(error) ? `No touch was detected on ${screen}. It may not be the screen with the touchscreen: choose another.` : error;
}

/** The same for a deck placed there, which stays where it is. */
export const touchError = (error: string, screen: string): string => (/nothing was tapped/.test(error) ? `No touch was detected on ${screen}.` : error);

/** A name for it until the person gives one: "Deck 2", numbered from how many virtual decks there are, and no deck's already. */
export function suggestedName(labels: ReadonlyArray<string>): string {
  let n = labels.length + 1;
  while (labels.includes(`Deck ${n}`)) n++;
  return `Deck ${n}`;
}

/** What a built-in texture is called here, where there is room for a word. */
const SHORT: Record<string, string> = { 'brushed-aluminium': 'Aluminium', 'brushed-dark': 'Dark' };

const noActiveProfile = 'The daemon is not reporting which profile is active, so there is nowhere to put the new layout. Is it running?';

export function AddVirtualDeck({ view, onClose }: { view: VirtualDecksView; onClose: (added?: string, notSaved?: string) => void }) {
  const [screens, setScreens] = useState<ScreensReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>({ at: 'where' });
  const [touch, setTouch] = useState(false);
  const [connector, setConnector] = useState<string | null>(null);
  const [name, setName] = useState(() => suggestedName(view.decks.map((d) => d.label)));
  const [suggested] = useState(name);
  const [showName, setShowName] = useState(false);
  const [drawOut, setDrawOut] = useState(true);
  const [grid, setGrid] = useState({ columns: 6, rows: 2, key: 72 });
  const [texture, setTexture] = useState<string | null>(null);
  /** Out on the screens, or saving. */
  const [busy, setBusy] = useState(false);
  /** The screens touches may miss (GNOME). */
  const [astray, setAstray] = useState<string[]>([]);
  /** Closed while something was still on its way: what comes of it is dropped. */
  const closed = useRef(false);

  useEffect(() => {
    void window.deckhand.virtualScreens().then((reply) => {
      if (!reply.ok) return setError(reply.error);
      setScreens(reply.result);
      if (reply.result.canPlace === false) setTouch(reply.result.touchscreens.length > 0);
    });
    void window.deckhand.touchAstray().then(({ screens }) => setAstray(screens));
  }, []);

  const cancel = () => {
    if (closed.current) return;
    closed.current = true;
    if (step.at === 'tap' || step.at === 'size' || (step.at === 'touch' && step.tapping)) void window.deckhand.cancelPairing();
    if (busy) void window.deckhand.cancelPlacing();
    onClose();
    if (step.at === 'touch' && step.blank) window.close();
  };

  // A laptop's own first, where a missing deck comes up too.
  const list = [...(screens?.screens ?? [])].sort((a, b) => Number(b.builtIn) - Number(a.builtIn));
  const nameOf = (s: ScreensReply['screens'][number]) => screenName(s, list);
  // Judged from the editor's own list: the daemon learns of a Remove a moment later, after the save and its reload.
  // A touchscreen set up is taken for another, on or off; any other deck can go on it while it is off.
  const inUse = (key: string) => view.decks.some((d) => d.key === key && !d.placed && (touch || !d.off));
  const touchFound = (screens?.touchscreens.length ?? 0) > 0;
  const possible = screens !== null && (touch ? touchFound : screens.canPlace !== false);
  const free = possible ? list.filter((s) => !inUse(s.key)) : [];
  const chosen = free.find((s) => s.connector === connector) ?? free[0] ?? null;

  const next = async () => {
    setError(null);
    if (!chosen) return;
    if (!touch) return setStep({ at: 'what' });
    setStep({ at: 'tap' });
    const reply = await window.deckhand.pairScreen(chosen.connector);
    if (closed.current) return;
    if (!reply.ok) {
      if (reply.code === 'cancelled') return cancel();
      setStep({ at: 'where' });
      return setError(pairingError(reply.error, nameOf(chosen)));
    }
    const size = { at: 'size' as const, pairing: reply.result, grid: { size: 'medium' as const, rows: '3', columns: '8' } };
    // Set up before and removed: its layout is kept and used as it is, so no size is asked.
    if (view.keptLayouts.includes(reply.result.screen)) void addTouchscreen(size, true);
    else setStep(size);
  };

  const addTouchscreen = async ({ pairing: p, grid: size }: Extract<Step, { at: 'size' }>, kept = false) => {
    const profile = view.activeProfile;
    if (!profile) return setError(noActiveProfile);
    setBusy(true);
    const result = await window.deckhand.virtualDeckEdit({ kind: 'addVirtualDeck', key: p.screen, output: p.connector, touch: p.touch, profile: profile.id, panel: panelOf(sizeOf(p), size), pageName: 'Main' });
    setBusy(false);
    if (!result.ok) {
      // Its access is kept for a second Add; but a kept layout has no size to choose, so that is tapped for again.
      if (kept) void window.deckhand.cancelPairing();
      setStep(kept ? { at: 'where' } : { at: 'size', pairing: p, grid: size });
      return setError(result.error);
    }
    closed.current = true;
    onClose(
      kept
        ? `${p.name ?? p.screen} is a virtual deck again, paired with ${p.touchName}. Its pages are kept, each with its own layout, and new pages start from the default grid it had.`
        : `${p.name ?? p.screen} is a virtual deck, paired with ${p.touchName}. Its keys are in the editor, in “${profile.name}”.`,
      result.notSaved,
    );
  };

  const place = async () => {
    if (!chosen) return;
    setError(null);
    setBusy(true);
    const reply = await window.deckhand.placeNewDeck({ output: chosen.connector, name: name.trim() || suggested, ...(drawOut ? {} : { grid }), ...(texture !== null ? { texture } : {}), ...(showName ? { showName } : {}) });
    if (closed.current) return;
    if (!reply.ok) {
      setBusy(false);
      // Given up on the screen itself: nothing is added, so there is nothing to come back to.
      if (reply.code === 'cancelled') return cancel();
      return setError(reply.code === 'unplaceable' ? 'Not on this desktop' : reply.error);
    }
    if (!drawOut) return add(reply.result, gridIn(grid.columns, grid.rows, reply.result.place.size));
    setBusy(false);
    setStep({ at: 'page', placed: reply.result, grid: gridStateOf(undefined), blank: false, template: null });
  };

  const add = async (placed: PlaceNewReply, panel: PanelDef, page?: PanelDef, blank = false) => {
    const profile = view.activeProfile;
    if (!profile) {
      setBusy(false);
      return setError(noActiveProfile);
    }
    setError(null);
    setBusy(true);
    const offer = astray.includes(placed.output);
    const result = await window.deckhand.addPlacedDeck(
      { kind: 'addPlacedDeck', name: name.trim() || suggested, output: placed.output, place: placed.place, panel, ...(page ? { page } : {}), background: texture !== null ? { texture } : null, profile: profile.id, pageName: 'Main', ...(showName ? { showName } : {}) },
      blank,
      offer,
    );
    setBusy(false);
    if (!result.ok) return setError(result.error);
    // It is made, in the editor: closed, or a second click would make another.
    if (offer && result.deck !== null && result.notSaved === undefined) return setStep({ at: 'touch', deck: result.deck, screen: placed.place.screenName ?? placed.output, blank, tapping: false });
    closed.current = true;
    onClose(undefined, result.notSaved);
  };

  const setUpTouch = async (at: Extract<Step, { at: 'touch' }>) => {
    setError(null);
    setStep({ ...at, tapping: true });
    const reply = await window.deckhand.setUpTouch(at.deck);
    if (closed.current) return;
    if (!reply.ok && reply.code !== 'cancelled') {
      setStep({ ...at, tapping: false });
      return setError(touchError(reply.error, at.screen));
    }
    closed.current = true;
    onClose();
    if (at.blank) window.close();
  };

  const addDrawn = ({ placed, grid: size, blank, template }: Extract<Step, { at: 'page' }>) => {
    const area = areaOf(placed);
    const made = template === null ? undefined : templateNamed(view.templates, template);
    // Blank and a template leave later pages a Medium grid (and Blank this one, until it has a control: an empty layout is never saved).
    const custom = blank || made !== undefined;
    void add(placed, custom ? makePanel(area, 'medium') : panelOf(area, size), made && pagePanelFromTemplate(made), blank);
  };

  const cancelButton = (
    <button className="vd-button" onClick={cancel} data-vd={step.at === 'tap' ? 'cancel-tap' : step.at === 'size' ? 'cancel-size' : 'cancel-add'}>
      Cancel
    </button>
  );
  const back = (to: Step) => (
    <button className="vd-button" disabled={busy} onClick={() => (setError(null), setStep(to))} data-vd="back">
      Back
    </button>
  );

  return (
    <Modal label="Add a virtual deck" count={step.at === 'where' ? '1 of 2' : step.at === 'touch' ? undefined : '2 of 2'} onCancel={cancel} data-vd-step={step.at}
      footer={
        step.at === 'where' ? (
          <>
            <span className="vd-space" />
            {cancelButton}
            <button className="vd-button vd-button-go" disabled={!chosen} onClick={() => void next()} data-vd="next">Next</button>
          </>
        ) : step.at === 'what' ? (
          <>
            {back({ at: 'where' })}
            <span className="vd-space" />
            {cancelButton}
            <button className="vd-button vd-button-go" disabled={busy} onClick={() => void place()} data-vd="place">{drawOut ? 'Draw' : 'Place'}</button>
          </>
        ) : step.at === 'page' ? (
          <>
            {back({ at: 'what' })}
            <span className="vd-space" />
            {cancelButton}
            <button className="vd-button vd-button-go" disabled={busy} onClick={() => addDrawn(step)} data-vd="finish-add">Add</button>
          </>
        ) : step.at === 'touch' ? (
          <>
            <span className="vd-space" />
            <button className="vd-button" onClick={cancel} data-vd={step.tapping ? 'cancel-tap' : 'skip-touch'}>{step.tapping ? 'Cancel' : 'Skip'}</button>
            {/* It stays, or a second click of a double one would be on Cancel, come into its place. */}
            <button className="vd-button vd-button-go" disabled={step.tapping} onClick={() => void setUpTouch(step)} data-vd="set-up-touch">Set up touch</button>
          </>
        ) : (
          <>
            <span className="vd-space" />
            {cancelButton}
            {step.at === 'size' && <button className="vd-button vd-button-go" disabled={busy} onClick={() => void addTouchscreen(step)} data-vd="finish-add">Add</button>}
          </>
        )
      }
    >
      {error && <Banner kind="error" data-vd-error="">{error}</Banner>}
      {step.at === 'where' && (
        <>
          <Field label="Type">
            <div className="vd-types" role="radiogroup" aria-label="Type">
              <TypeCard kind="touch" name="A touchscreen" detail={screens && !touchFound ? 'None connected' : 'Fills the screen'} chosen={touch} disabled={!touchFound} onChoose={() => setTouch(true)} />
              <TypeCard kind="any" name="Any screen" detail={screens?.canPlace === false ? 'Not on this desktop' : 'A panel you place'} chosen={!touch} disabled={screens?.canPlace === false} onChoose={() => setTouch(false)} />
            </div>
          </Field>
          <Field label="Screen">
            <div className="vd-screens" role="radiogroup" aria-label="Screen">
              {list.map((s) => {
                const off = !possible || inUse(s.key);
                return (
                  <button key={s.connector} className="vd-screen" role="radio" aria-checked={s === chosen} disabled={off} onClick={() => setConnector(s.connector)} data-vd-screen={s.connector}>
                    <span className="vd-radio" aria-hidden="true" />
                    <span className="vd-screen-name">{nameOf(s)}</span>
                    <span className="vd-mono">{possible && inUse(s.key) ? 'in use' : s.width && s.height ? `${s.width} × ${s.height}` : ''}</span>
                  </button>
                );
              })}
            </div>
          </Field>
        </>
      )}
      {step.at === 'what' && (
        <>
          <Field label="Name">
            <input className="sp-input" aria-label="Name" value={name} maxLength={200} disabled={busy} onChange={(e) => setName(e.target.value)} data-vd-field="name" />
          </Field>
          <div className="vd-switch">
            <label htmlFor="vd-show-name">Show name</label>
            <Switch id="vd-show-name" checked={showName} disabled={busy} onChange={setShowName} />
          </div>
          <Field label="Size">
            <div className="vd-either" role="radiogroup" aria-label="Size">
              <button role="radio" aria-checked={drawOut} disabled={busy} onClick={() => setDrawOut(true)} data-vd-how="draw">Draw on screen</button>
              <button role="radio" aria-checked={!drawOut} disabled={busy} onClick={() => setDrawOut(false)} data-vd-how="grid">Grid</button>
            </div>
          </Field>
          {drawOut ? (
            <div className="vd-draw-picture" aria-hidden="true">
              <svg width="150" height="86" viewBox="0 0 150 86" fill="none">
                <rect x="0.5" y="0.5" width="149" height="85" rx="6" fill="#1c3049" stroke="rgba(255,255,255,.35)" />
                <rect x="77" y="39" width="62" height="34" rx="3" fill="rgba(91,110,232,.3)" stroke="#8f9cf0" strokeWidth="1.5" strokeDasharray="4 3" />
              </svg>
            </div>
          ) : (
            <div className="vd-numbers">
              <Field label="Columns"><Stepper name="columns" value={grid.columns} disabled={busy} onChange={(columns) => setGrid({ ...grid, columns })} /></Field>
              <Field label="Rows"><Stepper name="rows" value={grid.rows} disabled={busy} onChange={(rows) => setGrid({ ...grid, rows })} /></Field>
              <div className="vd-key-size">
                <Field label="Key size">
                  <Slider label="Key size" value={grid.key} min={NEW_GRID.key.min} max={NEW_GRID.key.max} step={1} unit=" px" disabled={busy} onPreview={(key) => setGrid((g) => ({ ...g, key }))} onCommit={(key) => setGrid((g) => ({ ...g, key }))} />
                </Field>
              </div>
            </div>
          )}
          <Field label="Background">
            <div className="vd-backgrounds" role="radiogroup" aria-label="Background">
              <Background texture={null} label="Black" chosen={texture === null} disabled={busy} onChoose={() => setTexture(null)} />
              {[...BUILTIN_TEXTURES.map((t) => textureRef(t.name)), ...view.textures].map((t) => (
                <Background key={t} texture={t} label={labelOf(t)} chosen={texture === t} disabled={busy} onChoose={() => setTexture(t)} />
              ))}
            </div>
          </Field>
          {!drawOut && <GridPreview columns={grid.columns} rows={grid.rows} side={grid.key} texture={texture} name={showName ? name.trim() || suggested : null} />}
        </>
      )}
      {(step.at === 'tap' || (step.at === 'touch' && step.tapping)) && (
        <>
          <span className="sp-row-title">Tap the screen that says “Tap this screen”</span>
          <p className="muted small">
            Enter your password first if asked: until you tap, Deckhand can read every touchscreen; after, {step.at === 'tap' ? 'only the one you tapped' : 'only those paired as decks'}. You have
            30 seconds from when the screen says to tap.
          </p>
        </>
      )}
      {step.at === 'touch' && !step.tapping && (
        <>
          <span className="sp-row-title">Is {step.screen} a touchscreen?</span>
          <p className="muted small">GNOME may send its touches to another screen until you tap it once.</p>
        </>
      )}
      {step.at === 'size' && (
        <>
          <span className="sp-row-title">
            {step.pairing.name ?? step.pairing.screen}, paired with {step.pairing.touchName}. Grid size?
          </span>
          <GridPicker screen={sizeOf(step.pairing)} {...step.grid} onChange={(next) => setStep({ ...step, grid: { ...step.grid, ...next } })} />
          <p className="muted small">
            This is the deck's default: its first page in “{view.activeProfile?.name ?? '…'}” has it, as does every page made for it automatically. Each page can be changed later, in the editor.
          </p>
        </>
      )}
      {step.at === 'page' && (
        <GridPicker
          screen={areaOf(step.placed)}
          {...step.grid}
          onChange={(next) => setStep({ ...step, blank: false, template: null, grid: { ...step.grid, ...next } })}
          blank={{ chosen: step.blank, onChoose: () => setStep({ ...step, blank: true, template: null }) }}
          templates={{ list: view.templates, chosen: step.template, onChoose: (template) => setStep({ ...step, blank: false, template }) }}
        />
      )}
    </Modal>
  );
}

const sizeOf = (p: PairReply): ScreenSize => ({ width: p.width, height: p.height, widthMm: p.widthMm, heightMm: p.heightMm });
/** Where a deck was drawn out, as its pages' grids are sized for it. */
const areaOf = (p: PlaceNewReply): ScreenSize => ({ ...p.place.size, widthMm: p.widthMm, heightMm: p.heightMm, tight: true });

function labelOf(texture: string): string {
  const own = builtinTexture(texture);
  return own ? (SHORT[own.name] ?? own.label) : (texture.split('/').pop() ?? texture);
}

/** Remove… on a deck placed on a screen (34b): one line with what goes with it. */
export function RemoveDeck({ name, pages, keys, onRemove, onCancel }: { name: string; pages: number; keys: number; onRemove: () => void; onCancel: () => void }) {
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  return (
    <Modal label={`Remove ${name}?`} onCancel={onCancel} narrow data-vd-confirm="remove"
      footer={
        <>
          <span className="vd-space" />
          <button className="vd-button" onClick={onCancel} data-vd="cancel-remove">Cancel</button>
          <button className="vd-button sp-button-danger-solid" onClick={onRemove} data-vd="confirm-remove">Remove</button>
        </>
      }
    >
      <p className="vd-says">Removes its {count(pages, 'page')}{keys > 0 ? ` and ${count(keys, 'key')}` : ''}. A backup is kept.</p>
    </Modal>
  );
}

/** A card over Settings, which can't be used meanwhile; Esc cancels it. */
function Modal({ label, count, footer, narrow, onCancel, children, ...data }: { label: string; count?: string; footer: ReactNode; narrow?: boolean; onCancel: () => void; children: ReactNode } & Record<`data-${string}`, string | undefined>) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog
      ref={dialog}
      className={`vd-dialog${narrow ? ' vd-dialog-narrow' : ''}`}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      // Closed by the browser itself, as a second Esc does whatever the first was told.
      onClose={onCancel}
      {...data}
    >
      <div className="vd-dialog-head">
        <span className="vd-dialog-title">{label}</span>
        {count && <span className="vd-dialog-count">{count}</span>}
      </div>
      <div className="vd-dialog-body">{children}</div>
      <div className="vd-dialog-foot">{footer}</div>
    </dialog>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="vd-field">
      <span className="vd-label">{label}</span>
      {children}
    </div>
  );
}

function TypeCard({ kind, name, detail, chosen, disabled, onChoose }: { kind: 'touch' | 'any'; name: string; detail: string; chosen: boolean; disabled: boolean; onChoose: () => void }) {
  return (
    <button className="vd-type" role="radio" aria-checked={chosen} disabled={disabled} onClick={onChoose} data-vd-type={kind}>
      <svg aria-hidden="true" width="64" height="36" viewBox="0 0 64 36" fill="none">
        <rect x="1" y="1" width="62" height="34" rx="4" fill={kind === 'touch' ? '#0b0c14' : 'rgba(63,119,173,.35)'} stroke="rgba(255,255,255,.3)" />
        {kind === 'touch' ? (
          [6, 18].flatMap((y) => [6, 17, 28, 39, 50].map((x) => <rect key={`${x},${y}`} x={x} y={y} width="8" height="8" rx="2" fill="rgba(143,156,240,.5)" />))
        ) : (
          <>
            <rect x="6" y="6" width="26" height="16" rx="2" fill="rgba(255,255,255,.18)" />
            <rect x="36" y="21" width="23" height="10" rx="2.5" fill="#0b0c14" stroke="#8f9cf0" />
            {[39, 44, 49, 54].map((x) => <rect key={x} x={x} y="24" width="4" height="4" rx="1" fill="rgba(143,156,240,.8)" />)}
          </>
        )}
      </svg>
      <span className="vd-type-name">{name}</span>
      <span className="vd-type-detail">{detail}</span>
    </button>
  );
}

function Stepper({ name, value, disabled, onChange }: { name: 'columns' | 'rows'; value: number; disabled: boolean; onChange: (value: number) => void }) {
  const { min, max } = NEW_GRID[name];
  return (
    <div className="vd-stepper" role="group" aria-label={name === 'columns' ? 'Columns' : 'Rows'} data-vd-stepper={name}>
      <button aria-label="Fewer" disabled={disabled || value <= min} onClick={() => onChange(value - 1)}>−</button>
      <span className="vd-mono">{value}</span>
      <button aria-label="More" disabled={disabled || value >= max} onClick={() => onChange(value + 1)}>+</button>
    </div>
  );
}

/** What a texture looks like, repeated; nothing while it is looked at, or when it can't be shown. */
function useTexture(texture: string | null, pixel = 1): CSSProperties {
  const verdict = useImageCheck(texture, undefined);
  if (texture === null || verdict?.state !== 'ok') return { backgroundColor: '#000' };
  return { backgroundColor: '#000', backgroundImage: `url("${iconUrl(texture, undefined)}")`, backgroundSize: `${verdict.width * pixel}px ${verdict.height * pixel}px` };
}

function Background({ texture, label, chosen, disabled, onChoose }: { texture: string | null; label: string; chosen: boolean; disabled: boolean; onChoose: () => void }) {
  const look = useTexture(texture);
  return (
    <span className="vd-background">
      <button role="radio" aria-checked={chosen} aria-label={label} title={label} style={look} disabled={disabled} onClick={onChoose} data-vd-background={texture ?? ''} />
      <span>{label}</span>
    </span>
  );
}

/** The room the preview of a grid has. */
const PREVIEW = { width: 440, height: 84 };

/** The deck the numbers make, on the background chosen, as large as there is room for; its real size under it. */
function GridPreview({ columns, rows, side, texture, name }: { columns: number; rows: number; side: number; texture: string | null; name: string | null }) {
  const frame: Frame = frameOf(name === null ? undefined : { name: {} });
  const { padding, radius, border } = frame;
  const area = gridArea(columns, rows, side);
  const [width, height] = [area.width + around(frame).width, area.height + around(frame).height];
  const scale = Math.min(1, PREVIEW.width / width, PREVIEW.height / height);
  const look = useTexture(texture, scale);
  return (
    <>
      <div className="vd-preview">
        <div className="vd-preview-deck" style={{ ...look, width: width * scale, height: height * scale, borderRadius: radius * scale, boxShadow: border ? `inset 0 0 0 1px ${border.color}` : undefined }} data-vd-preview={`${columns}x${rows}`}>
          {name !== null && (
            <em data-vd-preview-name="" style={{ left: (padding + STRIP.side) * scale, right: (padding + STRIP.side) * scale, top: padding * scale, height: STRIP.height * scale, fontSize: STRIP.text * scale, color: TONES[texture === textureRef('brushed-aluminium') ? 'dark' : 'light'] }}>{nameLetters(name)}</em>
          )}
          {gridIn(columns, rows, area).controls.map((c) => (
            <span key={c.id} style={{ left: (padding + c.x) * scale, top: (padding + stripOf(frame) + c.y) * scale, width: c.w * scale, height: c.h * scale, borderRadius: c.w * scale * KEY_CORNER }} />
          ))}
        </div>
      </div>
      <span className="vd-real-size vd-mono" data-vd-real-size="">{width} × {height} px</span>
    </>
  );
}
