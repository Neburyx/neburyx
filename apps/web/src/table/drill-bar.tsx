import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { barLayout, type BarText } from './bar-names.js';
import { backName, drillBar, goneBar, TABLE_COPY } from './copy.js';
import { tipPlaceUnder, type TipPlace } from './tip-place.js';

/** How far the full name's tip stands below a cut name, and below a control, clear of its focus ring. */
const BELOW_NAME = 2;
const BELOW_CONTROL = 4;

const px = (value: string): number => Number.parseFloat(value) || 0;
const widthOf = (element: Element): number => element.getBoundingClientRect().width;

/** A text of a bar as drawn: the words around its name keep their width, and the name is as wide as its words ask for. */
function measured(text: Element): BarText {
  let fixed = 0;
  let name = 0;
  for (const part of text.children) {
    if (part.classList.contains('table-bar-name')) name = Math.ceil(part.scrollWidth);
    else fixed += Math.ceil(widthOf(part));
  }
  return { fixed, name };
}

/** Sets each name's room and the number of lines from the bar's own width, again whenever the bar or its words change. */
function useBarNames(bar: RefObject<HTMLElement | null>, words: string): { readonly lines: 1 | 2; readonly cut: boolean } {
  const [held, setHeld] = useState<{ readonly lines: 1 | 2; readonly cut: boolean }>({ lines: 1, cut: false });
  useLayoutEffect(() => {
    const element = bar.current;
    if (element === null) return undefined;
    const fit = (): void => {
      const style = getComputedStyle(element);
      const texts = [...element.querySelectorAll('[data-bar-text]')];
      const [sentence, ...ways] = texts.map(measured);
      if (sentence === undefined) return;
      const controls = [...element.querySelectorAll('[data-bar-rest]')].map((control) => Math.ceil(widthOf(control)));
      const layout = barLayout(element.clientWidth - px(style.paddingLeft) - px(style.paddingRight), sentence, ways, controls, px(style.columnGap));
      let cut = false;
      texts.forEach((text, at) => {
        const name = text.querySelector<HTMLElement>('.table-bar-name');
        if (name === null) return;
        const room = layout.names[at] ?? 0;
        const short = room < Math.ceil(name.scrollWidth);
        name.style.maxWidth = short ? `${room}px` : '';
        name.toggleAttribute('data-cut', short);
        cut ||= short;
      });
      setHeld((before) => (before.lines === layout.lines && before.cut === cut ? before : { lines: layout.lines, cut }));
    };
    fit();
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(fit);
    sizes?.observe(element);
    return () => sizes?.disconnect();
  }, [bar, words]);
  return held;
}

/** The full name in a tip: on hover of a cut name, and on focus of the control the bar names for it while any name is cut. */
function useNameTip(name: string) {
  const [place, setPlace] = useState<TipPlace | undefined>(undefined);
  const id = useId();
  const hide = (): void => setPlace(undefined);
  useEffect(() => {
    if (place === undefined) return undefined;
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPlace(undefined);
    };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [place]);
  return {
    hide,
    show: (from: HTMLElement, gap: number): void => setPlace(tipPlaceUnder(from, from, gap)),
    tip:
      place === undefined
        ? null
        : createPortal(
            <span id={id} role="tooltip" className="table-link-tip table-bar-tip" style={{ left: place.left, top: place.top }}>
              {name}
            </span>,
            place.host,
          ),
  };
}

function BarName({ name, onShow, onHide }: { readonly name: string; readonly onShow: (from: HTMLElement, gap: number) => void; readonly onHide: () => void }) {
  return (
    <span
      className="table-bar-name"
      onMouseEnter={(event) => {
        if (event.currentTarget.hasAttribute('data-cut')) onShow(event.currentTarget, BELOW_NAME);
      }}
      onMouseLeave={onHide}
    >
      {name}
    </span>
  );
}

interface DrillProps {
  readonly name: string;
  readonly listed: number;
  readonly total: number;
  readonly onBack: () => void;
  readonly onShowAll: () => void;
}

/** The bar over the relationships of one entity, with the two ways out of the narrowing. */
export function DrillBar({ name, listed, total, onBack, onShowAll }: DrillProps) {
  const words = drillBar(listed, total);
  const bar = useRef<HTMLDivElement>(null);
  const { lines, cut } = useBarNames(bar, `${name}\n${words.title.after}`);
  const { show, hide, tip } = useNameTip(name);
  return (
    <div className="table-bar table-drill-bar" data-lines={lines} ref={bar}>
      <p className="table-bar-sentence" data-bar-text="">
        <span>{words.title.before}</span>
        <BarName name={name} onShow={show} onHide={hide} />
        <span>{words.title.after}</span>
      </p>
      <div className="table-bar-ways">
        <button type="button" className="table-bar-link table-drill-back" data-bar-text="" aria-label={backName(name)} onClick={onBack} onFocus={(event) => (cut ? show(event.currentTarget, BELOW_CONTROL) : undefined)} onBlur={hide}>
          <span>{words.back.before}</span>
          <BarName name={name} onShow={show} onHide={hide} />
          <span>{words.back.after}</span>
        </button>
        <button type="button" className="table-bar-link table-drill-all" data-bar-rest="" aria-label={TABLE_COPY.showAllName} onClick={onShowAll}>
          {TABLE_COPY.showAll}
        </button>
      </div>
      {tip}
    </div>
  );
}

/** The bar after the entity of a narrowing stopped being shown. */
export function GoneBar({ name, total, onDismiss }: { readonly name: string; readonly total: number; readonly onDismiss: () => void }) {
  const words = goneBar(total);
  const bar = useRef<HTMLDivElement>(null);
  const { lines, cut } = useBarNames(bar, `${name}\n${words.after}`);
  const { show, hide, tip } = useNameTip(name);
  return (
    <div className="table-bar table-gone-bar" data-lines={lines} ref={bar}>
      <p className="table-bar-sentence" data-bar-text="">
        <BarName name={name} onShow={show} onHide={hide} />
        <span>{words.after}</span>
      </p>
      <div className="table-bar-ways">
        <button
          type="button"
          className="table-bar-link"
          data-bar-rest=""
          aria-label={TABLE_COPY.dismissGoneName}
          onClick={onDismiss}
          onFocus={(event) => (cut ? show(event.currentTarget, BELOW_CONTROL) : undefined)}
          onBlur={hide}
        >
          <span aria-hidden="true">{TABLE_COPY.dismiss}</span>
        </button>
      </div>
      {tip}
    </div>
  );
}
