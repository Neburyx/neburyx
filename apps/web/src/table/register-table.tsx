import type { MenuRegistry } from '../workspace/menu-registry.js';
import type { SlotRegistry } from '../workspace/slots.js';
import { RowOpenersContext, type RowOpeners } from './row-openers.js';
import { registerRowMenus } from './row-menu.js';
import { TableCommandsContext, type TableCommands } from './table-commands.js';
import { TableDrawer } from './table-drawer.js';
import { TableToggle } from './table-toggle.js';

/** The table drawer and its toggle. With `menus`, its names are links and its rows have menus. */
export function registerTable(slots: SlotRegistry, openers?: RowOpeners, menus?: MenuRegistry): void {
  const commands: TableCommands | undefined = menus === undefined ? undefined : { current: undefined };
  if (menus !== undefined && commands !== undefined) registerRowMenus(menus, commands);
  slots.register('table-toggle', TableToggle);
  slots.register('table-drawer', function Table() {
    return (
      <RowOpenersContext value={openers}>
        <TableCommandsContext value={commands}>
          <TableDrawer />
        </TableCommandsContext>
      </RowOpenersContext>
    );
  });
}
