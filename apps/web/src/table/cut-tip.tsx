import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

/** How far a tip stands from what it names, from the frames: 4 px above a control or a name, 8 px beside a menu. */
const ABOVE_GAP = 4;
const BESIDE_GAP = 8;

interface Spot {
  readonly host: HTMLElement;
  readonly left?: number | undefined;
  readonly right?: number | undefined;
  readonly top?: number | undefined;
  readonly bottom?: number | undefined;
}

const isCut = (text: HTMLElement | null): boolean => text !== null && text.scrollWidth > text.clientWidth;

/** Above `anchor`, at the left edge of `edge`, in the canvas column, since the drawer cuts off what reaches past its top. */
function aboveSpot(anchor: HTMLElement, edge: HTMLElement): Spot | undefined {
  const host = anchor.closest<HTMLElement>('.canvas-column');
  if (host === null) return undefined;
  const frame = host.getBoundingClientRect();
  return { host, left: edge.getBoundingClientRect().left - frame.left, bottom: frame.bottom - anchor.getBoundingClientRect().top + ABOVE_GAP };
}

/** Beside a menu, level with one of its rows: on its left, or on its right when the left has less room than the tip needs. */
function besideSpot(menu: HTMLElement, row: HTMLElement, need: number): Spot | undefined {
  const host = menu.closest<HTMLElement>('.canvas-column');
  if (host === null) return undefined;
  const frame = host.getBoundingClientRect();
  const box = menu.getBoundingClientRect();
  const top = row.getBoundingClientRect().top - frame.top;
  return box.left - frame.left >= need + BESIDE_GAP ? { host, right: frame.right - box.left + BESIDE_GAP, top } : { host, left: box.right - frame.left + BESIDE_GAP, top };
}

/**
 * The tip of a cut name, shown on hover and keyboard focus: the full name, one line up to the tip's width. The name stays whole in the page, so the tip is for the eye only.
 */
export function useCutTip() {
  const [shown, setShown] = useState<{ readonly spot: Spot; readonly text: string; readonly place: () => Spot | undefined } | undefined>(undefined);
  const show = (place: () => Spot | undefined, text: string): void => {
    const spot = place();
    setShown(spot === undefined ? undefined : { spot, text, place });
  };
  // a scroll moves what the tip names, so the tip follows it, and goes with it
  const open = shown !== undefined;
  useEffect(() => {
    if (!open) return undefined;
    const follow = (): void => setShown((held) => {
      const spot = held?.place();
      return held === undefined || spot === undefined ? undefined : { ...held, spot };
    });
    document.addEventListener('scroll', follow, true);
    return () => document.removeEventListener('scroll', follow, true);
  }, [open]);
  return {
    /** Shows `text` above `anchor`, at the left of `edge` (the cut name's own, unless given), when `name` is cut. */
    above(anchor: HTMLElement, name: HTMLElement | null, text: string, edge: HTMLElement | null = name): void {
      show(() => (name !== null && edge !== null && name.isConnected && isCut(name) ? aboveSpot(anchor, edge) : undefined), text);
    },
    /** Shows `text` beside the menu, level with `row`, when `name` is cut. */
    beside(menu: HTMLElement | null, row: HTMLElement, name: HTMLElement | null, text: string, need: number): void {
      show(() => (menu === null || !row.isConnected || !isCut(name) ? undefined : besideSpot(menu, row, need)), text);
    },
    hide(): void {
      setShown(undefined);
    },
    tip:
      shown === undefined
        ? null
        : createPortal(
            <span aria-hidden="true" className="table-heading-tip table-heading-tip-label table-cut-tip" style={{ left: shown.spot.left, right: shown.spot.right, top: shown.spot.top, bottom: shown.spot.bottom }}>
              {shown.text}
            </span>,
            shown.spot.host,
          ),
  };
}

/** Whether an element has the focus from the keyboard; where the browser cannot tell, it has not. */
export function keyboardFocused(element: Element): boolean {
  try {
    return element.matches(':focus-visible');
  } catch {
    return false;
  }
}
