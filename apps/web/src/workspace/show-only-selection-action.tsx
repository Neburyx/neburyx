import { useEffect } from 'react';
import { useClientState } from '../state/context.js';
import { showOnlyThese } from '../canvas/show-only.js';
import { SHOW_ONLY_THESE } from './scope-text.js';
import { SELECTION_ACTION_ORDER, useSelectionActionRegistryWhenProvided } from './selection-actions.js';

/** Puts *Show only these* on the selection bar, which the table's row menus read as well. Draws nothing. */
export function ShowOnlySelectionAction() {
  const registry = useSelectionActionRegistryWhenProvided();
  const state = useClientState();
  useEffect(() => {
    if (registry === undefined) return undefined;
    return registry.register({
      id: 'show-only',
      order: SELECTION_ACTION_ORDER.showOnly,
      label: SHOW_ONLY_THESE,
      icon: <span className="icon icon-show" aria-hidden="true" />,
      run: (selection) => showOnlyThese(state, selection),
    });
  }, [registry, state]);
  return null;
}
