import { createContext } from 'react';
import type { RelationshipRow } from './row-model.js';

/** What a link or a row menu of the table can ask the open drawer to do. */
export interface TableSteps {
  /** Shows the entity's row in the Entities tab, selected, and centres the canvas on it. */
  openEntity(entity: string): void;
  /** Narrows the Relationships tab to the entity's relationships. */
  drill(entity: string): void;
  /** Does what the row's Inspect control does. */
  inspect(item: string): void;
  relationship(item: string): RelationshipRow | undefined;
  /** What a listed item is called: an entity by its title, a relationship as its row is named. */
  name(item: string): string;
  /** Says a sentence about a step, politely. */
  say(sentence: string): void;
}

/** Where the open drawer puts its steps, for the row menus, which are drawn outside it. */
export interface TableCommands {
  current: TableSteps | undefined;
}

/** Absent where the table is drawn without links and row menus. */
export const TableCommandsContext = createContext<TableCommands | undefined>(undefined);
