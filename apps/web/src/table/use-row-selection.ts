import { useContext, useEffect, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { replaceSelection } from '../canvas/apply-click.js';
import { modifierOf, selectionAfterClick, type Click } from '../canvas/selection-gestures.js';
import { useClientState } from '../state/context.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { useStoreSelector } from '../state/store.js';
import { useKeyBindingRegistry } from '../workspace/key-binding-registry.js';
import { TABLE_COPY } from './copy.js';
import { RowNoteContext, RowOpenersContext, ShowRowContext } from './row-openers.js';
import { scrollShowing, UNMEASURED_HEIGHT, type RowLayout } from './row-window.js';
import { sameMembers } from './selected-rows.js';
import { TableCommandsContext } from './table-commands.js';
import { useShowSelected } from './use-show-selected.js';

export interface RowMarks {
  readonly selection: ReadonlySet<string>;
  /** A click on the row selects; on its Inspect control it inspects. */
  click(key: string, event: MouseEvent<HTMLElement>): void;
  /** Space selects the row alone, Shift+Space adds or removes it, Enter follows the link of a focused link cell and otherwise inspects the row; Shift+F10 and the Menu key open the row menu. */
  press(key: string, event: KeyboardEvent<HTMLElement>): void;
  /** Opens the row menu at the pointer, selecting a row that is not selected. */
  menu(key: string, event: MouseEvent<HTMLElement>): void;
}

/**
 * The rows' view of the one selection. A selection the table did not make brings the first marked row into view, without moving the focus.
 */
export function useRowSelection(keys: readonly string[], scroller: RefObject<HTMLElement | null>, layout: RowLayout, order: readonly string[] = keys, reveal?: (item: string) => boolean): RowMarks {
  const state = useClientState();
  const platform = useKeyBindingRegistry().platform;
  const selection = useStoreSelector(state.presentation.view, (current) => current.selection);
  const listed = useRef(keys);
  const placed = useRef(layout);
  const ordered = useRef(order);
  const opening = useRef(reveal);
  useLayoutEffect(() => {
    listed.current = keys;
    placed.current = layout;
    ordered.current = order;
    opening.current = reveal;
  });
  // a row inside a folded group is shown once its group has opened for it
  const pending = useRef<string | undefined>(undefined);
  useEffect(() => {
    const item = pending.current;
    const at = item === undefined ? -1 : keys.indexOf(item);
    const box = scroller.current;
    if (at < 0 || box === null) return;
    pending.current = undefined;
    box.scrollTop = scrollShowing(layout, at, box.scrollTop, box.clientHeight || UNMEASURED_HEIGHT);
  });
  const seen = useRef<ReadonlySet<string>>(undefined);
  const filled = keys.length > 0;
  const show = useShowSelected();
  const openers = useContext(RowOpenersContext);
  const note = useContext(RowNoteContext);
  const showRow = useContext(ShowRowContext);
  const commands = useContext(TableCommandsContext);
  // an effect that runs after the commit: the scroller is the table's parent, whose ref is not set yet when a layout effect of the table runs
  useEffect(() => {
    if (!filled || (seen.current !== undefined && sameMembers(seen.current, selection))) return;
    seen.current = selection;
    const box = scroller.current;
    // the first marked row in the tab's order, which opens its group when that is folded
    const item = ordered.current.find((key) => selection.has(key));
    const first = item === undefined ? -1 : listed.current.indexOf(item);
    if (item !== undefined && first < 0 && opening.current?.(item) === true) pending.current = item;
    if (box !== null && first >= 0) box.scrollTop = scrollShowing(placed.current, first, box.scrollTop, box.clientHeight || UNMEASURED_HEIGHT);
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
    // the row, drawn again if it was scrolled away, or the grid's start when it has left the list
    const back = (): HTMLElement | null => (row.isConnected ? row : (showRow.current?.(key) ?? null));
    const graph = state.visibleGraph();
    if (graph.nodes.some((node) => elementKey(node.ref) === key)) {
      openers.inspector.summon(key, back);
      return;
    }
    const edge = graph.edges.find((candidate) => edgeKey(candidate.ref) === key);
    if (edge === undefined || !openers.evidence.open(edge.ref, back)) note(TABLE_COPY.noEvidencePanel);
  };

  const openMenu = (key: string, row: HTMLElement, at: { readonly x: number; readonly y: number }): void => {
    if (commands === undefined) return;
    // the menu gives the focus back to what had it
    row.focus({ preventScroll: true });
    if (!state.presentation.view.getState().selection.has(key)) choose({ target: key, shift: false });
    const kind = state.visibleGraph().nodes.some((node) => elementKey(node.ref) === key) ? 'table-entity' : 'table-relationship';
    state.presentation.setOpenMenu({ kind, key, ...at });
  };

  return {
    selection,
    menu(key, event) {
      if (commands === undefined) return;
      event.preventDefault();
      openMenu(key, event.currentTarget, { x: event.clientX, y: event.clientY });
    },
    click(key, event) {
      const modifier = modifierOf(event, platform);
      if (modifier === 'menu') return;
      const link = event.target instanceof Element ? event.target.closest<HTMLElement>('.table-link') : null;
      // a click that adds to the selection stays a selection, also on a name
      if (link !== null && modifier === 'none' && !event.shiftKey) {
        const item = link.dataset.link ?? '';
        if (link.dataset.step === 'drill') commands?.current?.drill(item);
        else commands?.current?.openEntity(item);
      } else if (event.target instanceof Element && event.target.closest('.table-inspect') !== null) inspect(key, event.currentTarget);
      else choose({ target: key, shift: event.shiftKey, toggle: modifier === 'toggle' });
    },
    press(key, event) {
      if (commands !== undefined && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
        event.preventDefault();
        event.stopPropagation();
        const row = event.currentTarget;
        const under = (row.querySelector('[data-column]') ?? row).getBoundingClientRect();
        openMenu(key, row, { x: under.left, y: under.bottom });
        return;
      }
      const enter = event.key === 'Enter' && !event.shiftKey;
      if ((event.key !== ' ' && !enter) || event.altKey || event.ctrlKey || event.metaKey || event.target instanceof HTMLButtonElement) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const target = event.target instanceof Element ? event.target : undefined;
      const link = target?.matches('.table-link') === true ? (target as HTMLElement) : target?.hasAttribute('data-column') === true ? target.querySelector<HTMLElement>('.table-link') : null;
      if (enter && link) link.click();
      else if (enter) inspect(key, event.currentTarget);
      else choose({ target: key, shift: event.shiftKey });
    },
  };
}
