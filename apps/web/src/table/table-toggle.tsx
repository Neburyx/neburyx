import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { toggleText } from './copy.js';
import { useShownRows } from './use-shown-rows.js';
import { useTablePhase } from './use-table-phase.js';
import { IconLabel } from '../shell/ui-icon.js';
import { useNothingAnswered } from '../workspace/use-nothing-answered.js';

let toggleElement: HTMLElement | null = null;

/** Puts the focus on the table's toggle, where the control that closed the drawer from inside it sends it. */
export function focusTableToggle(): void {
  toggleElement?.focus();
}

export function TableToggle() {
  const state = useClientState();
  const open = useStoreSelector(state.presentation.view, (current) => current.tableOpen);
  const shown = useShownRows().nodes.length;
  const phase = useTablePhase().kind;
  const nothing = useNothingAnswered();
  const count = nothing ? 'unread' : phase === 'ready' ? shown : phase === 'reading' ? 'reading' : 'unread';
  return (
    <button
      ref={(element) => {
        toggleElement = element;
      }}
      type="button"
      className="table-toggle"
      aria-expanded={open}
      onClick={() => state.presentation.setTableOpen(!open)}
    >
      <IconLabel icon={open ? 'triangle-down' : 'triangle-up'}>{toggleText(count)}</IconLabel>
    </button>
  );
}
