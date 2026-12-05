import { createContext, useContext } from 'react';
import { matchedAt } from './cut-matches.js';

/** The cut cells a search or filter matched on their kept start, as `matchedAt` names them; empty while nothing narrows. */
export const CutMatchContext = createContext<ReadonlyMap<string, number>>(new Map());

/** The limit a cell matched within, when the narrowing matched its cut start. */
export function useMatchedLimit(row: string, column: string): number | undefined {
  return useContext(CutMatchContext).get(matchedAt(row, column));
}
