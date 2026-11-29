import { MENU_GROUP, MENU_ORDER, type MenuContext, type MenuRegistry } from '../workspace/menu-registry.js';
import { endMark, inspectName, openEnd, TABLE_COPY } from './copy.js';
import type { TableCommands, TableSteps } from './table-commands.js';

/** The items of the two row menus of the table. Each acts on the row the menu was opened on. */
export function registerRowMenus(menus: MenuRegistry, commands: TableCommands): void {
  const on = (run: (steps: TableSteps, item: string) => void) => ({ key }: MenuContext): void => {
    if (commands.current !== undefined && key !== undefined) run(commands.current, key);
  };
  // in a menu about several items, the one row it inspects is named
  const label = ({ key, selection }: MenuContext): string => (selection.length > 1 ? inspectName(commands.current?.name(key ?? '') ?? '') : TABLE_COPY.inspectItem);
  const inspect = { id: 'inspect', label, icon: null, hint: TABLE_COPY.enterHint, run: on((steps, item) => steps.inspect(item)) };
  menus.register('table-entity', { id: 'show-relationships', label: TABLE_COPY.showRelationships, icon: null, group: MENU_GROUP['table-entity'].open, order: MENU_ORDER['table-entity'].showRelationships, run: on((steps, item) => steps.drill(item)) });
  menus.register('table-entity', { ...inspect, group: MENU_GROUP['table-entity'].inspect, order: MENU_ORDER['table-entity'].inspect });
  for (const [id, side, end, order] of [['open-from', 'From', 'from', MENU_ORDER['table-relationship'].openFrom], ['open-to', 'To', 'to', MENU_ORDER['table-relationship'].openTo]] as const) {
    menus.register('table-relationship', {
      id,
      label: ({ key }) => openEnd(commands.current?.relationship(key ?? '')?.[end].text ?? '', side),
      kept: endMark(side),
      icon: null,
      group: MENU_GROUP['table-relationship'].open,
      order,
      run: on((steps, item) => {
        const row = steps.relationship(item);
        if (row !== undefined) steps.openEntity(row[`${end}Key`]);
      }),
    });
  }
  menus.register('table-relationship', { ...inspect, group: MENU_GROUP['table-relationship'].inspect, order: MENU_ORDER['table-relationship'].inspect });
}
