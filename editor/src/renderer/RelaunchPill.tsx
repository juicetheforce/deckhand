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

/** Why it did not relaunch. The notice on screen says more (Notices.tsx): what to do about a conflict or a reformat, the error of a failed save. */
const WHY: Record<RelaunchHeld, string> = {
  conflict: 'Not saved: config.json conflict',
  reformat: 'Not saved: allow reformatting first',
  save: 'Not saved: writing failed',
};

/** How long the window must have had focus, and the button been there, for a press on it to be taken as meant for it. */
const SETTLE_MS = 500;

/**
 * When the window last gained focus, in event time; null while it has none, as
 * far as the page knows. Followed from the page's start, never by the button:
 * main shows the button on the same activation that gives the page its focus,
 * so the two come in either order, and a button that began to listen as it was
 * drawn missed the focus now and then, and then ignored every click until the
 * window was left and come back to (a real pointer: 4 times in 48 on KWin
 * 6.6.7, 2 in 47 on GNOME 50.1).
 */
let focusedAt: number | null = document.hasFocus() ? performance.now() : null;
window.addEventListener('focus', (e) => (focusedAt = e.timeStamp));
window.addEventListener('blur', () => (focusedAt = null));

/**
 * What opens under the pill's place — this reason, the Update panel — hangs from the button's right edge; where that would
 * run off the window (the toolbar wrapped, the button first on its second line), from its left. Given as its `ref`.
 */
export function keepOnScreen(opened: HTMLElement | null): void {
  if (opened && opened.getBoundingClientRect().left < 0) Object.assign(opened.style, { right: 'auto', left: '0' });
}

/**
 * Relaunch, in the Update pill's place and look, once another version is
 * installed over the running editor. A button of its own, never the pill
 * changing under the pointer — but that alone is not enough: the click that
 * brings the window forward can land on it, already there while the window was
 * behind the terminal, or put there by that same click's focus before the press
 * arrives (a real pointer's press came within 5 ms of the focus on both, and a
 * button already there got the whole click). So a mouse or
 * touch press counts only if the window had focus, and the button had been
 * there, for a moment before it: timestamps compared, no timer. At most one is
 * lost to a focus the page never heard of. The keyboard's click has no pointer
 * (`detail` 0) and always counts, so a press that does not must not leave the
 * keyboard focus on the button either: the next Space would relaunch.
 */
export function RelaunchPill({ version }: { version: string | null }) {
  const [why, setWhy] = useState<RelaunchHeld | null>(null);
  const holder = useRef<HTMLDivElement>(null);
  const shownAt = useRef(performance.now());
  const meant = useRef(false);

  // A press anywhere else puts the reason away — one from the keyboard too, a click with no pointer: it may be on the notice's button that settles it. So does Esc.
  useEffect(() => {
    if (why === null) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setWhy(null);
    const onPress = (e: Event) => !holder.current?.contains(e.target as Node) && setWhy(null);
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPress);
    document.addEventListener('click', onPress);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPress);
      document.removeEventListener('click', onPress);
    };
  }, [why]);

  return (
    <div className="update-holder" ref={holder}>
      <button
        className="update-pill"
        title={`${version ? `Deckhand ${version}` : 'A new build'} is installed. Relaunch the editor to use it; your decks keep running.`}
        data-relaunch
        onPointerDown={(e) => {
          meant.current = focusedAt !== null && e.timeStamp - Math.max(focusedAt, shownAt.current) >= SETTLE_MS;
          focusedAt ??= e.timeStamp; // This press gives the window its focus, whether or not the page is told.
        }}
        onMouseDown={(e) => {
          if (!meant.current) e.preventDefault(); // The keyboard focus stays where it was.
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
        <span key={why} className="relaunch-why" role="alert" data-relaunch-why ref={keepOnScreen}>
          {WHY[why]}
        </span>
      )}
    </div>
  );
}
