import type { SlotRegistry } from '../workspace/slots.js';
import { TableDrawer } from './table-drawer.js';
import { TableToggle } from './table-toggle.js';

/** Fills the toggle's place at the bottom left and the drawer's under the canvas. */
export function registerTable(slots: SlotRegistry): void {
  slots.register('table-toggle', TableToggle);
  slots.register('table-drawer', TableDrawer);
}
