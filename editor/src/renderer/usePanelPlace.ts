import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * A panel opened from an icon on a deck's header (BackgroundPanel, FramePanel):
 * under the icon, right edges together, kept inside the window, also as it gets
 * taller. Esc, or a press outside it and its icon, closes it, unless `held`.
 */
export function usePanelPlace(anchor: DOMRect, icon: string, held: boolean, onClose: () => void) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (held) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    const down = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (target && (panel.current?.contains(target) || target.closest(icon))) return;
      onClose();
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', down, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', down, true);
    };
  }, [held, icon, onClose]);

  const [place, setPlace] = useState<{ left: number; top: number }>({ left: anchor.right, top: anchor.bottom + 6 });
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, anchor.right - width));
    const below = anchor.bottom + 6;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, anchor.top - height - 6) : below;
    setPlace({ left, top });
  }, [anchor.left, anchor.top, anchor.right, anchor.bottom]);
  // Taller since: moved up only as far as it takes to stay in the window.
  useLayoutEffect(() => {
    const el = panel.current;
    if (el) setPlace((p) => (p.top + el.offsetHeight > window.innerHeight - 8 ? { ...p, top: Math.max(8, window.innerHeight - 8 - el.offsetHeight) } : p));
  });
  return { panel, place };
}
