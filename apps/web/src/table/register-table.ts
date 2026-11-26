import type { SlotRegistry } from '../workspace/slots.js';
import { TableDrawer } from './table-drawer.js';
import { TableToggle } from './table-toggle.js';

export function registerTable(slots: SlotRegistry): void {
  slots.register('table-toggle', TableToggle);
  slots.register('table-drawer', TableDrawer);
}
