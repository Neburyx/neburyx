import type { ClientState } from '../state/client-state.js';

/** What a row of the oversight list hands to the page it opens, so that a refused open can name the investigation it was asked for. */
export interface OversightRow {
  readonly title: string;
  readonly caseRef: string | null;
  readonly sourceId: string;
  readonly sourceAlias: string;
}

/** The row chosen for one open: of which investigation, and by whom. */
export interface HandedRow {
  readonly investigationId: string;
  readonly personId: string;
  readonly row: OversightRow;
}

/** Held in memory and taken once: what the browser keeps with an address would name the row again after the access to it is gone. */
const handed = new WeakMap<ClientState, HandedRow>();

export function handOverRow(state: ClientState, investigationId: string, personId: string, { title, caseRef, sourceId, sourceAlias }: OversightRow): void {
  handed.set(state, { investigationId, personId, row: { title, caseRef, sourceId, sourceAlias } });
}

export const handedRow = (state: ClientState): HandedRow | undefined => handed.get(state);

export const forgetHandedRow = (state: ClientState): void => void handed.delete(state);
