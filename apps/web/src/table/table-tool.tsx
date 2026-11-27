import type { ClientState } from '../state/client-state.js';
import { TOOL_ORDER, type ToolRegistry } from '../workspace/tool-registry.js';
import { COLUMN_COPY } from './column-copy.js';

const TABLE_TOOL_ID = 'table';

/** The Table tool: it opens and closes the table's Columns menu, opening the drawer with it when the drawer is closed. */
export function registerTableTool(registry: ToolRegistry, state: ClientState): () => void {
  return registry.register({
    id: TABLE_TOOL_ID,
    label: COLUMN_COPY.tool,
    icon: <span className="icon icon-table" aria-hidden="true" />,
    order: TOOL_ORDER.table,
    kind: {
      type: 'action',
      activate: () => {
        const open = state.presentation.view.getState().tableColumnsOpen;
        if (!open) state.presentation.setTableOpen(true);
        state.presentation.setTableColumnsOpen(!open);
      },
      isActive: (presentation) => presentation.tableColumnsOpen,
    },
  });
}
