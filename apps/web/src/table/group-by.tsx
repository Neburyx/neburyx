import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { GROUP_COPY, groupByLabel } from './group-copy.js';
import { keyboardFocused, useCutTip } from './cut-tip.js';
import { useTextMeasure } from './group-wrap.js';

/** A tip's padding either side, from the frames, so its room beside the menu is known before it is drawn. */
const TIP_PADDING = 20;

/** One choice of the menu: None, the type, or a property, by the ID the grouping keeps. */
export interface GroupChoice {
  readonly id: string;
  readonly name: string;
  /** A property's unit, shown muted after its name and never cut. */
  readonly unit?: string | undefined;
  /** A property shown by its key, with no label: written in the mono face. */
  readonly key?: true;
}

export const NO_GROUPING = 'none';

interface Props {
  readonly choices: readonly GroupChoice[];
  /** The chosen choice's ID: `NO_GROUPING` while the rows are not grouped. */
  readonly chosen: string;
  readonly onChoose: (id: string) => void;
}

/** How far the menu stands above the control, and the most it may be high, from the frames. */
const GAP = 4;
const MAX_HEIGHT = 320;
const EDGE = 16;

interface Spot {
  readonly host: HTMLElement;
  readonly left: number;
  readonly bottom: number;
  readonly maxHeight: number;
}

/** Where the menu stands: over the canvas, its foot 4 px above the control, its left edge on the control's. */
function spotOf(control: HTMLElement): Spot | undefined {
  const host = control.closest<HTMLElement>('.canvas-column');
  if (host === null) return undefined;
  const frame = host.getBoundingClientRect();
  const box = control.getBoundingClientRect();
  const foot = box.top - GAP - frame.top;
  return { host, left: box.left - frame.left, bottom: frame.height - foot, maxHeight: Math.min(MAX_HEIGHT, Math.max(0, foot - EDGE)) };
}

/** A choice's full name: its name and its unit. */
export const choiceName = (choice: GroupChoice): string => (choice.unit === undefined ? choice.name : `${choice.name} (${choice.unit})`);

const nameOf = (choices: readonly GroupChoice[], id: string): string => {
  const choice = choices.find((candidate) => candidate.id === id);
  return choice === undefined ? GROUP_COPY.none : choiceName(choice);
};

/**
 * The table's **Group by**: a button naming the grouping, and its menu opening upward. Enter, Space or ↓ open it on the chosen option; ↑, ↓, Home and End move; Enter or Space
 * choose and close with the focus back on the button; Esc closes to the button; Tab closes and moves on; a press outside closes and leaves the focus where it was pressed.
 */
export function GroupBy({ choices, chosen, onChoose }: Props) {
  const [open, setOpen] = useState(false);
  const [spot, setSpot] = useState<Spot | undefined>(undefined);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const active = chosen !== NO_GROUPING;
  // a cut label shows in full in a tip: the control's above it, an option's beside the menu
  const tip = useCutTip();
  const measure = useTextMeasure();
  const label = groupByLabel(nameOf(choices, chosen));
  const showControlTip = (control: HTMLElement): void => {
    // the control's tip stands at the control's own left edge
    if (!open) tip.above(control, control.querySelector('.table-group-by-label'), label, control);
  };
  const showOptionTip = (row: HTMLElement, choice: GroupChoice): void => {
    const text = choiceName(choice);
    tip.beside(menu.current, row, row.querySelector('.table-group-option-name'), text, (measure?.(text) ?? 0) + TIP_PADDING);
  };
  const close = (back: boolean): void => {
    tip.hide();
    setOpen(false);
    if (back) button.current?.focus();
  };
  useLayoutEffect(() => {
    if (!open || button.current === null) return undefined;
    const control = button.current;
    const measure = (): void => setSpot(spotOf(control));
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open]);
  // the menu opens on the chosen option
  useEffect(() => {
    if (!open || spot === undefined) return undefined;
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    (items.find((item) => item.getAttribute('aria-checked') === 'true') ?? items[0])?.focus();
    const away = (event: PointerEvent): void => {
      if (event.target instanceof Node && (menu.current?.contains(event.target) === true || button.current?.contains(event.target) === true)) return;
      setOpen(false);
    };
    // a panel's frame closes on Escape with a listener of its own, which runs before React's, so the menu takes the key first on itself
    const escape = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    const node = menu.current;
    node?.addEventListener('keydown', escape);
    document.addEventListener('pointerdown', away);
    return () => {
      node?.removeEventListener('keydown', escape);
      document.removeEventListener('pointerdown', away);
    };
  }, [open, spot]);
  const onButtonKey = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'ArrowDown' || open) return;
    event.preventDefault();
    setOpen(true);
  };
  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    // the focus goes back to the button before Tab's own move, so Tab moves on from the control
    if (event.key === 'Tab') {
      setOpen(false);
      button.current?.focus();
      return;
    }
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const at = items.findIndex((item) => item === document.activeElement);
    const to = event.key === 'ArrowDown' ? Math.min(items.length - 1, at + 1) : event.key === 'ArrowUp' ? Math.max(0, at - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : undefined;
    if (to === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    items[to]?.focus();
  };
  const choose = (choice: string): void => {
    close(true);
    if (choice !== chosen) onChoose(choice);
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="table-group-by"
        data-active={active ? '' : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          tip.hide();
          setOpen((was) => !was);
        }}
        onKeyDown={onButtonKey}
        onMouseEnter={(event) => showControlTip(event.currentTarget)}
        onMouseLeave={tip.hide}
        onFocus={(event) => {
          if (keyboardFocused(event.currentTarget)) showControlTip(event.currentTarget);
        }}
        onBlur={tip.hide}
      >
        <span className="table-group-by-label">{label}</span>
        <span className="table-group-by-mark" aria-hidden="true">
          {GROUP_COPY.expandedMark}
        </span>
      </button>
      {open && spot !== undefined
        ? createPortal(
            <div id={id} ref={menu} role="menu" aria-label={GROUP_COPY.title} className="table-group-menu" style={{ left: spot.left, bottom: spot.bottom, maxHeight: spot.maxHeight }} onKeyDown={onMenuKey}>
              <p className="table-group-menu-title" aria-hidden="true">
                {GROUP_COPY.title}
              </p>
              <div className="table-group-menu-options">
                {choices.map((choice) => (
                  <div
                    key={choice.id}
                    role="menuitemradio"
                    aria-checked={choice.id === chosen}
                    tabIndex={-1}
                    className="table-group-option"
                    data-key={choice.key === true ? '' : undefined}
                    onClick={() => choose(choice.id)}
                    onMouseEnter={(event) => showOptionTip(event.currentTarget, choice)}
                    onMouseLeave={tip.hide}
                    onFocus={(event) => showOptionTip(event.currentTarget, choice)}
                    onBlur={tip.hide}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' && event.key !== ' ') return;
                      event.preventDefault();
                      event.stopPropagation();
                      choose(choice.id);
                    }}
                  >
                    <span className="table-group-option-name">{choice.name}</span>
                    {choice.unit === undefined ? null : <span className="table-group-option-unit">{` (${choice.unit})`}</span>}
                    {choice.id === chosen ? (
                      <span className="table-group-option-mark" aria-hidden="true">
                        ✓
                      </span>
                    ) : null}
                  </div>
                ))}
              </div>
              <p className="table-group-menu-note">{GROUP_COPY.maskedNote}</p>
            </div>,
            spot.host,
          )
        : null}
      {tip.tip}
    </>
  );
}
