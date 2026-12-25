import { useEffect, useRef, useState } from 'react';
import type { InstalledOver, RelaunchHeld } from '../shared/updates.js';

/** Whether another version was installed over the running editor (main.ts lookForInstall): asked on mounting, then told each change. */
export function useInstalledOver(): InstalledOver {
  const [state, setState] = useState<InstalledOver>(null);
  useEffect(() => {
    // The answer asked for on mounting never overwrites a change that arrived first.
    let told = false;
    void window.deckhand.installedOver().then((s) => !told && setState(s));
    const stop = window.deckhand.onInstalledOver((s) => {
      told = true;
      setState(s);
    });
    return () => {
      told = true;
      stop();
    };
  }, []);
  return state;
}

/** Why it did not relaunch. What to do about each is in the notice already on screen (Notices.tsx). */
const WHY: Record<RelaunchHeld, string> = {
  conflict: 'Not saved: config.json conflict',
  reformat: 'Not saved: allow reformatting first',
  save: 'Not saved: writing failed',
};

/** How long after the window gains focus, or the button appears in one that has it, a press on it is not taken to be meant for it. */
const SETTLE_MS = 500;

/**
 * Relaunch, in the Update pill's place and look, once another version is
 * installed over the running editor. A button of its own, never the pill
 * changing under the pointer — but that alone is not enough: the click that
 * brings the window forward can land on it, already there while the window was
 * behind the terminal, or put there by that same click's focus before the press
 * arrives. On GNOME 50.1 the two came within 1 to 2 ms, in either order
 * (measured, a real pointer), and a button already there got the whole click.
 * So a mouse or touch press counts only if the window had focus, and
 * the button had been there, for a moment before it: a timestamp compared, no
 * timer. The keyboard's click has no pointer (`detail` 0) and always counts.
 */
export function RelaunchPill({ version }: { version: string | null }) {
  const [why, setWhy] = useState<RelaunchHeld | null>(null);
  const holder = useRef<HTMLDivElement>(null);
  /** When the window last gained focus, or this appeared in one that had it, in event time; null while it has none. */
  const focusedAt = useRef<number | null>(document.hasFocus() ? performance.now() : null);
  const meant = useRef(false);

  useEffect(() => {
    const onFocus = (e: FocusEvent) => (focusedAt.current = e.timeStamp);
    const onBlur = () => (focusedAt.current = null);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // A click anywhere else, or Esc, puts the reason away.
  useEffect(() => {
    if (why === null) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setWhy(null);
    const onPointer = (e: PointerEvent) => !holder.current?.contains(e.target as Node) && setWhy(null);
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [why]);

  return (
    <div className="update-holder" ref={holder}>
      <button
        className="update-pill"
        title={`${version ? `Deckhand ${version}` : 'A new build'} is installed. Relaunch the editor to use it; your decks keep running.`}
        data-relaunch
        onPointerDown={(e) => {
          meant.current = focusedAt.current !== null && e.timeStamp - focusedAt.current >= SETTLE_MS;
        }}
        onClick={(e) => {
          if (e.detail > 0 && !meant.current) return;
          void window.deckhand.relaunch().then(setWhy);
        }}
      >
        <span className="update-pill-dot" aria-hidden="true" />
        Relaunch
      </button>
      {why && (
        <span className="relaunch-why" role="alert" data-relaunch-why>
          {WHY[why]}
        </span>
      )}
    </div>
  );
}
