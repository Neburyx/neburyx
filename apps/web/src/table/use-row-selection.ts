import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { replaceSelection } from '../canvas/apply-click.js';
import { modifierOf, selectionAfterClick, type Click } from '../canvas/selection-gestures.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { useKeyBindingRegistry } from '../workspace/key-binding-registry.js';
import { scrollShowing, UNMEASURED_HEIGHT } from './row-window.js';
import { useShowSelected } from './use-show-selected.js';

const sameMembers = (one: ReadonlySet<string>, other: ReadonlySet<string>): boolean => one.size === other.size && [...one].every((key) => other.has(key));

export interface RowMarks {
  readonly selection: ReadonlySet<string>;
  click(key: string, event: MouseEvent): void;
  /** Space selects the row alone, Shift+Space adds or removes it. */
  press(key: string, event: KeyboardEvent): void;
}

/**
 * The rows' view of the one selection. A selection the table did not make brings the first marked row into view, without moving the focus.
 */
export function useRowSelection(keys: readonly string[], scroller: RefObject<HTMLElement | null>): RowMarks {
  const state = useClientState();
  const platform = useKeyBindingRegistry().platform;
  const selection = useStoreSelector(state.presentation.view, (current) => current.selection);
  const listed = useRef(keys);
  useLayoutEffect(() => {
    listed.current = keys;
  });
  const seen = useRef<ReadonlySet<string>>(undefined);
  const filled = keys.length > 0;
  const show = useShowSelected();
  // an effect that runs after the commit: the scroller is the table's parent, whose ref is not set yet when a layout effect of the table runs
  useEffect(() => {
    if (!filled || (seen.current !== undefined && sameMembers(seen.current, selection))) return;
    seen.current = selection;
    const box = scroller.current;
    const first = listed.current.findIndex((key) => selection.has(key));
    if (box !== null && first >= 0) box.scrollTop = scrollShowing(first, box.scrollTop, box.clientHeight || UNMEASURED_HEIGHT);
  }, [selection, filled, scroller]);

  const choose = (click: Click): void => {
    // the pointer mode is the canvas's: in the table a click always selects
    const next = selectionAfterClick('select', state.presentation.view.getState().selection, click);
    if (next !== undefined) seen.current = new Set(next);
    replaceSelection(state, next);
    // a row clicked again stays selected and is shown again; a removal shows nothing
    if (click.target !== undefined && (next ?? [click.target]).includes(click.target)) show(click.target);
  };

  return {
    selection,
    click(key, event) {
      const modifier = modifierOf(event, platform);
      if (modifier !== 'menu') choose({ target: key, shift: event.shiftKey, toggle: modifier === 'toggle' });
    },
    press(key, event) {
      if (event.key !== ' ' || event.altKey || event.ctrlKey || event.metaKey || event.target instanceof HTMLButtonElement) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) choose({ target: key, shift: event.shiftKey });
    },
  };
}
