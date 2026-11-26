import { createContext } from 'react';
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
