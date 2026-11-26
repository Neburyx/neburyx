import type { SlotRegistry } from '../workspace/slots.js';
import { RowOpenersContext, type RowOpeners } from './row-openers.js';
import { TableDrawer } from './table-drawer.js';
import { TableToggle } from './table-toggle.js';

export function registerTable(slots: SlotRegistry, openers?: RowOpeners): void {
  slots.register('table-toggle', TableToggle);
  slots.register('table-drawer', function Table() {
    return (
      <RowOpenersContext value={openers}>
        <TableDrawer />
      </RowOpenersContext>
    );
  });
}
