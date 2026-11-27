import { useContext, useEffect, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { replaceSelection } from '../canvas/apply-click.js';
import { modifierOf, selectionAfterClick, type Click } from '../canvas/selection-gestures.js';
import { useClientState } from '../state/context.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { useStoreSelector } from '../state/store.js';
import { useKeyBindingRegistry } from '../workspace/key-binding-registry.js';
import { TABLE_COPY } from './copy.js';
import { RowNoteContext, RowOpenersContext, ShowRowContext } from './row-openers.js';
import { scrollShowing, UNMEASURED_HEIGHT } from './row-window.js';
import { useShowSelected } from './use-show-selected.js';

const sameMembers = (one: ReadonlySet<string>, other: ReadonlySet<string>): boolean => one.size === other.size && [...one].every((key) => other.has(key));

export interface RowMarks {
  readonly selection: ReadonlySet<string>;
  /** A click on the row selects; on its Inspect control it inspects. */
  click(key: string, event: MouseEvent<HTMLElement>): void;
  /** Space selects the row alone, Shift+Space adds or removes it, Enter inspects it. */
  press(key: string, event: KeyboardEvent<HTMLElement>): void;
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
  const openers = useContext(RowOpenersContext);
  const note = useContext(RowNoteContext);
  const showRow = useContext(ShowRowContext);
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

  const inspect = (key: string, row: HTMLElement): void => {
    choose({ target: key, shift: false });
    if (openers === undefined) return;
    const drawer = row.closest('.table-drawer');
    // the row, drawn again if it was scrolled away, or the grid's start when it has left the list
    const back = (): HTMLElement | null => (row.isConnected ? row : (showRow.current?.(key) ?? drawer?.querySelector<HTMLElement>('[data-row="0"]') ?? null));
    const graph = state.visibleGraph();
    if (graph.nodes.some((node) => elementKey(node.ref) === key)) {
      openers.inspector.summon(key, back);
      return;
    }
    const edge = graph.edges.find((candidate) => edgeKey(candidate.ref) === key);
    if (edge === undefined || !openers.evidence.open(edge.ref, back)) note(TABLE_COPY.noEvidencePanel);
  };

  return {
    selection,
    click(key, event) {
      const modifier = modifierOf(event, platform);
      if (modifier === 'menu') return;
      if (event.target instanceof Element && event.target.closest('.table-inspect') !== null) inspect(key, event.currentTarget);
      else choose({ target: key, shift: event.shiftKey, toggle: modifier === 'toggle' });
    },
    press(key, event) {
      const enter = event.key === 'Enter' && !event.shiftKey;
      if ((event.key !== ' ' && !enter) || event.altKey || event.ctrlKey || event.metaKey || event.target instanceof HTMLButtonElement) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (enter) inspect(key, event.currentTarget);
      else choose({ target: key, shift: event.shiftKey });
    },
  };
}
