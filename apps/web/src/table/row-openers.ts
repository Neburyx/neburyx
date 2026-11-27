import { createContext, type RefObject } from 'react';
import type { Evidence } from '../evidence/evidence.js';
import type { Inspector } from '../inspector/inspector.js';

/** The panels a row can be opened in. */
export interface RowOpeners {
  readonly inspector: Inspector;
  readonly evidence: Evidence;
}

export const RowOpenersContext = createContext<RowOpeners | undefined>(undefined);

/** Says something once about a row, politely. */
export const RowNoteContext = createContext<(note: string) => void>(() => undefined);

/** Draws the row of an item and gives its element; null when the table that is open has no row for it. */
export type ShowRow = (key: string) => HTMLElement | null;

/** Where the open table puts its way to a row, for a panel that closes after the row was scrolled away. */
export const ShowRowContext = createContext<RefObject<ShowRow | undefined>>({ current: undefined });
