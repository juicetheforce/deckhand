import { useEffect, useState } from 'react';
import type { TouchState } from '../../../src/control/protocol.js';
import type { VirtualDeckRow, VirtualDecksView } from '../shared/bridge.js';
import { AddVirtualDeck, pairingError, RemoveDeck, touchError } from './AddVirtualDeck.js';
import { Banner, Divider, Group, Row, StatusDot } from './settings-ui.js';

/**
 * Settings › Decks › Virtual decks (board 34a): every one in one list, its
 * second line saying where it is. Over it, Reposition…, which puts the decks
 * placed on screens somewhere else by hand, all of them at once, on the screens
 * themselves, and Add a virtual deck… (AddVirtualDeck.tsx). A touchscreen used as
 * a deck has Tap again, after its USB cable moves, and its Remove… takes the
 * pairing only: its layouts stay, for the same screen set up again. A placed
 * deck's Remove… takes its pages too, once a copy of the configuration is kept.
 * On GNOME one on a screen touches may miss has Set up touch, the tap that says
 * which touchscreen it is; and once that is known, one on any other screen, where a
 * tap made for the wrong one is put right.
 * Sizes are not listed here: every page has its own layout, changed on the page
 * with Change layout… (2026-11-17).
 */

/** How a deck's touch is, in words, as `deckhand status` says it. */
const TOUCH_WORDS: Record<TouchState, string> = {
  ready: '',
  'not-paired': 'needs pairing with its touchscreen on this computer: Tap again',
  missing: 'its touchscreen is not connected',
  opening: 'opening its touchscreen',
  failed: 'touch is not available: Tap again restores access',
  locked: 'touch is off while the session is locked',
  inactive: 'touch is off while another session is active',
  unknown: 'touch is off: the lock state cannot be read',
};

type Notice = { kind: 'ok' | 'error'; text: string };
/** What to say of an edit: that it is done, why it was refused, or why it is not in config.json yet. */
const came = (result: { ok: true; notSaved?: string } | { ok: false; error: string }, done: string): Notice =>
  !result.ok ? { kind: 'error', text: result.error } : result.notSaved ? { kind: 'error', text: result.notSaved } : { kind: 'ok', text: done };

/** A deck's second line: what it is on and how large, or what keeps it from being there or being touched. */
function whereIs(deck: VirtualDeckRow): string {
  const size = deck.size ? `${deck.size.width} × ${deck.size.height}` : null;
  if (deck.inUse) return 'in use';
  if (!deck.connected && !deck.off) return 'not connected';
  if (deck.placed) return `${deck.screen} · ${size}`;
  const wrong = deck.connected && deck.touch !== 'ready' ? TOUCH_WORDS[deck.touch ?? 'unknown'] : null;
  return ['Touchscreen', wrong ?? size].filter(Boolean).join(' · ');
}

export function VirtualDecks() {
  const [view, setView] = useState<VirtualDecksView>({ decks: [], textures: [], templates: [], keptLayouts: [], activeProfile: null, touchVersion: 0 });
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [tapping, setTapping] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [placing, setPlacing] = useState(false);
  /** The screens Set up touch is offered for (GNOME). */
  const [toTap, setToTap] = useState<string[]>([]);
  useEffect(() => {
    void window.deckhand.virtualDecks().then(setView);
    return window.deckhand.onVirtualDecks(setView);
  }, []);
  // Asked as the page opens and as what it hangs on may have changed: the decks' screens, one added, a tap, a screen or a touchscreen that comes or goes, or is a deck's no more.
  const placedOn = view.decks.flatMap((d) => (d.placed && d.connected ? [d.output] : [])).sort().join(' ');
  useEffect(() => {
    let current = true;
    if (placedOn === '') setToTap([]);
    else if (!adding && tapping === null) void window.deckhand.touchAstray().then(({ screens, again }) => current && setToTap([...screens, ...again]));
    return () => void (current = false);
  }, [placedOn, adding, tapping, view.touchVersion]);

  const tapAgain = async (deck: VirtualDeckRow) => {
    setNotice(null);
    setTapping(deck.key);
    const reply = await window.deckhand.pairScreen(deck.output);
    setTapping(null);
    if (!reply.ok) {
      if (reply.code !== 'cancelled') setNotice({ kind: 'error', text: pairingError(reply.error, deck.label) });
      return;
    }
    if (reply.result.screen !== deck.key) {
      void window.deckhand.cancelPairing();
      setNotice({ kind: 'error', text: `The screen on ${deck.output} is another screen now (${reply.result.name ?? reply.result.screen}). Add it as a virtual deck of its own instead.` });
      return;
    }
    const result = await window.deckhand.virtualDeckEdit({ kind: 'repairVirtualDeck', key: deck.key, output: reply.result.connector, touch: reply.result.touch });
    // Refused before it used the touchscreens' access, which nothing else here gives back.
    if (!result.ok) void window.deckhand.cancelPairing();
    setNotice(came(result, `${deck.label} is paired with ${reply.result.touchName}.`));
  };

  const setUpTouch = async (deck: VirtualDeckRow) => {
    setNotice(null);
    setTapping(deck.key);
    const reply = await window.deckhand.setUpTouch(deck.key);
    setTapping(null);
    if (!reply.ok && reply.code !== 'cancelled') setNotice({ kind: 'error', text: touchError(reply.error, deck.screen ?? deck.output) });
  };

  const remove = async (deck: VirtualDeckRow) => {
    setRemoving(null);
    setNotice(null);
    if (deck.placed) {
      const result = await window.deckhand.removePlacedDeck(deck.key);
      if (!result.ok || result.notSaved) setNotice(came(result, ''));
      return;
    }
    const result = await window.deckhand.virtualDeckEdit({ kind: 'removeVirtualDeck', key: deck.key });
    setNotice(came(result, `${deck.label} is no longer a virtual deck. Its layouts are kept: set the same screen up again and they are used.`));
  };

  const add = async () => {
    setNotice(null);
    const why = await window.deckhand.whyNotSaved();
    if (why === null) setAdding(true);
    else setNotice({ kind: 'error', text: why });
  };

  const reposition = async () => {
    setNotice(null);
    setPlacing(true);
    const reply = await window.deckhand.placeDecks();
    setPlacing(false);
    if (!reply.ok && reply.code !== 'cancelled') setNotice({ kind: 'error', text: reply.code === 'unplaceable' ? 'Not on this desktop' : reply.error });
  };

  const power = async (deck: VirtualDeckRow, on: boolean) => {
    const result = await window.deckhand.virtualPower(deck.key, on);
    if (!result.ok) setNotice({ kind: 'error', text: result.error });
  };

  /** The placed deck being removed, asked about in a dialog of its own. */
  const gone = view.decks.find((d) => d.placed && d.key === removing);

  return (
    <Group
      heading="Virtual decks"
      data-settings-group="virtual-decks"
      extra={
        <span className="vd-actions">
          <button className="sp-button" disabled={placing || tapping !== null || !view.decks.some((d) => d.placed && !d.off)} onClick={() => void reposition()} data-vd="reposition">
            Reposition…
          </button>
          <button
            className="sp-button"
            disabled={placing || tapping !== null}
            onClick={() => void add()}
            data-vd="add"
          >
            Add a virtual deck…
          </button>
        </span>
      }
    >
      {notice && (
        <Banner kind={notice.kind} data-vd-notice={notice.kind}>
          {notice.text}
        </Banner>
      )}
      {view.decks.map((deck, i) => (
        <div key={deck.key} data-vd-deck={deck.key}>
          {i > 0 && <Divider />}
          <Row
            title={
              <>
                <StatusDot dot={deck.connected ? (deck.placed || deck.touch === 'ready' ? 'ok' : 'waiting') : 'unset'} /> {deck.label}
              </>
            }
            detail={whereIs(deck)}
          >
            {removing === deck.key && !deck.placed ? (
              <span className="vd-confirm" data-vd-confirm="remove">
                <span className="settings-note settings-note-ask">Remove it? Its layouts stay.</span>
                <button className="sp-button sp-button-danger-solid" onClick={() => void remove(deck)} data-vd="confirm-remove">
                  Remove
                </button>
                <button className="sp-button sp-button-quiet" onClick={() => setRemoving(null)}>
                  Cancel
                </button>
              </span>
            ) : tapping === deck.key ? (
              <span className="vd-confirm">
                <span className="settings-note">Tap the screen that says “Tap this screen”…</span>
                <button className="sp-button sp-button-quiet" onClick={() => void window.deckhand.cancelPairing()} data-vd="cancel-tap">
                  Cancel
                </button>
              </span>
            ) : (
              <span className="vd-actions">
                {!deck.placed && <button className="sp-button" disabled={!deck.connected || tapping !== null || placing} title={deck.connected ? 'Pair it with its touchscreen again: after its USB cable moves to another port, say' : 'Its screen is not connected'} onClick={() => void tapAgain(deck)} data-vd="tap-again">
                  Tap again
                </button>}
                {deck.placed && deck.connected && toTap.includes(deck.output) && (
                  <button className="sp-button" disabled={tapping !== null || placing} onClick={() => void setUpTouch(deck)} data-vd="set-up-touch">
                    Set up touch
                  </button>
                )}
                {(deck.connected || deck.off || !deck.placed) && (
                  <button
                    className="sp-button"
                    disabled={(!deck.connected && !deck.off) || tapping !== null || placing}
                    title={deck.placed ? undefined : deck.off ? 'Show its panel again, where it was' : 'Hide its panel and give its screen and touchscreen back to the desktop, until it is turned on'}
                    onClick={() => void power(deck, deck.off)}
                    data-vd="power"
                  >
                    {deck.off ? 'Turn on' : 'Turn off'}
                  </button>
                )}
                <button className="sp-button sp-button-danger" disabled={placing} onClick={() => setRemoving(deck.key)} data-vd="remove">
                  Remove…
                </button>
              </span>
            )}
          </Row>
        </div>
      ))}
      {adding && (
        <AddVirtualDeck
          view={view}
          onClose={(added, notSaved) => {
            setAdding(false);
            if (notSaved) setNotice({ kind: 'error', text: notSaved });
            else if (added) setNotice({ kind: 'ok', text: added });
          }}
        />
      )}
      {gone && <RemoveDeck name={gone.label} pages={gone.pages} keys={gone.keys} onRemove={() => void remove(gone)} onCancel={() => setRemoving(null)} />}
    </Group>
  );
}
