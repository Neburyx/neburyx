import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** The parts of a row menu whose text can be cut. */
const CUTTABLE = '.menu-header-title, .menu-label-head, .menu-label:not(.menu-label-split)';
const GAP = 8;

interface Shown {
  /** The part that is cut. */
  readonly part: HTMLElement;
  readonly text: string;
}

const cutOf = (part: Element | null | undefined): Shown | undefined => {
  if (!(part instanceof HTMLElement) || part.scrollWidth <= part.clientWidth) return undefined;
  // a split label is cut in its head, and told whole
  const whole = part.closest('.menu-label-split') ?? part;
  return { part, text: whole.textContent ?? '' };
};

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
    const focused = (event: Event): void => {
      const item = event.target instanceof Element ? event.target.closest('[role="menuitem"]') : null;
      const first = holder.querySelector('[role="menuitem"]');
      if (item === null) return;
      setShown(keyboard && item === first ? (cutOf(item.querySelector(CUTTABLE)) ?? cutOf(holder.querySelector('.menu-header-title'))) : undefined);
    };
    const away = (): void => setShown(undefined);
    holder.addEventListener('mouseover', over);
    holder.addEventListener('mouseleave', away);
    holder.addEventListener('focusin', focused);
    // the first item may hold the focus already
    if (document.activeElement !== null && holder.contains(document.activeElement)) focused({ target: document.activeElement } as unknown as Event);
    return () => {
      holder.removeEventListener('mouseover', over);
      holder.removeEventListener('mouseleave', away);
      holder.removeEventListener('focusin', focused);
    };
  }, [menu, keyboard]);
  useLayoutEffect(() => {
    const [holder, box] = [menu.current, tip.current];
    if (holder === null || box === null || shown === undefined) return;
    const frame = holder.getBoundingClientRect();
    const width = box.getBoundingClientRect().width;
    box.style.left = frame.left - GAP - width >= 0 ? `${-GAP - width}px` : `${frame.width + GAP}px`;
    // the header's tip stands at the menu's top, an item's at the item's
    const row = shown.part.closest('[role="menuitem"]');
    box.style.top = row === null ? '0px' : `${row.getBoundingClientRect().top - frame.top}px`;
  }, [menu, shown]);
  if (shown === undefined) return null;
  return (
    <span ref={tip} role="tooltip" className="menu-name-tip">
      {shown.text}
    </span>
  );
}
