import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

const CUTTABLE = '.menu-header-title, .menu-label-head, .menu-label:not(.menu-label-split)';
const GAP = 8;

interface Shown {
  readonly part: HTMLElement;
  readonly text: string;
}

const cutOf = (part: Element | null | undefined): Shown | undefined => {
  if (!(part instanceof HTMLElement) || part.scrollWidth <= part.clientWidth) return undefined;
  // a split label is cut in its head, and told whole
  const whole = part.closest('.menu-label-split') ?? part;
  return { part, text: whole.textContent ?? '' };
};

/**
 * Where the tip stands in the window: left of the menu, or right of it where only that side takes it whole. Where neither does, it takes the wider side and wraps in it. It is moved up when it would pass the window's foot.
 */
export function tipPlace(menu: DOMRect, tip: HTMLElement, top: number, window: { readonly width: number; readonly height: number }): { readonly left: number; readonly top: number } {
  const [before, after] = [menu.left - GAP * 2, window.width - menu.right - GAP * 2];
  tip.style.maxWidth = '';
  const whole = tip.getBoundingClientRect().width;
  const left = whole <= before || (whole > after && before >= after);
  tip.style.maxWidth = `${Math.max(0, left ? before : after)}px`;
  const { width, height } = tip.getBoundingClientRect();
  return { left: left ? menu.left - GAP - width : menu.right + GAP, top: Math.max(GAP, Math.min(top, window.height - GAP - height)) };
}

/** Whether the last thing the person did was press a key, so that a menu that opens now was opened with the keyboard. */
export function useKeyboardLast(): RefObject<boolean> {
  const last = useRef(false);
  useEffect(() => {
    const key = (): void => void (last.current = true);
    const pointer = (): void => void (last.current = false);
    document.addEventListener('keydown', key, true);
    document.addEventListener('pointerdown', pointer, true);
    return () => {
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('pointerdown', pointer, true);
    };
  }, []);
  return last;
}

/**
 * The full text of a cut name of a row menu, beside the menu: on hover of the cut part, and, after a menu opened with the keyboard, while its first item holds the focus. It stands left of the menu, or right of it where there is no room.
 */
export function MenuNameTip({ menu, keyboard }: { readonly menu: RefObject<HTMLElement | null>; readonly keyboard: boolean }) {
  const [shown, setShown] = useState<Shown | undefined>(undefined);
  const tip = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const holder = menu.current;
    if (holder === null) return undefined;
    const over = (event: Event): void => {
      const target = event.target instanceof Element ? event.target : null;
      const part = target?.closest(CUTTABLE) ?? target?.closest('[role="menuitem"]')?.querySelector(CUTTABLE);
      setShown(cutOf(part));
    };
    const focused = (target: EventTarget | null): void => {
      const item = target instanceof Element ? target.closest('[role="menuitem"]') : null;
      const first = holder.querySelector('[role="menuitem"]');
      if (item === null) return;
      setShown(keyboard && item === first ? (cutOf(item.querySelector(CUTTABLE)) ?? cutOf(holder.querySelector('.menu-header-title'))) : undefined);
    };
    const away = (): void => setShown(undefined);
    holder.addEventListener('mouseover', over);
    holder.addEventListener('mouseleave', away);
    const focusIn = (event: Event): void => focused(event.target);
    holder.addEventListener('focusin', focusIn);
    // the first item may hold the focus before this listens
    if (holder.contains(document.activeElement)) focused(document.activeElement);
    return () => {
      holder.removeEventListener('mouseover', over);
      holder.removeEventListener('mouseleave', away);
      holder.removeEventListener('focusin', focusIn);
    };
  }, [menu, keyboard]);
  useLayoutEffect(() => {
    const [holder, box] = [menu.current, tip.current];
    if (holder === null || box === null || shown === undefined) return;
    const frame = holder.getBoundingClientRect();
    const row = shown.part.closest('[role="menuitem"]');
    const top = row === null ? frame.top : row.getBoundingClientRect().top;
    const place = tipPlace(frame, box, top, { width: window.innerWidth, height: window.innerHeight });
    box.style.left = `${place.left - frame.left}px`;
    box.style.top = `${place.top - frame.top}px`;
  }, [menu, shown]);
  if (shown === undefined) return null;
  return (
    <span ref={tip} role="tooltip" className="menu-name-tip">
      {shown.text}
    </span>
  );
}
