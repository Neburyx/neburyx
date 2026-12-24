/** What a row of the oversight list hands to the page it opens, so that a refused open can name the investigation it was asked for. */
export interface OversightRow {
  readonly title: string;
  readonly caseRef: string | null;
  readonly sourceId: string;
  readonly sourceAlias: string;
}

export const oversightRowState = ({ title, caseRef, sourceId, sourceAlias }: OversightRow): { readonly oversightRow: OversightRow } => ({ oversightRow: { title, caseRef, sourceId, sourceAlias } });

/** The row in the state of an address; an address that was typed or followed from elsewhere holds none. */
export function oversightRowOf(state: unknown): OversightRow | undefined {
  const row = typeof state === 'object' && state !== null && 'oversightRow' in state ? state.oversightRow : undefined;
  if (typeof row !== 'object' || row === null || !('title' in row && 'caseRef' in row && 'sourceId' in row && 'sourceAlias' in row)) return undefined;
  const { title, caseRef, sourceId, sourceAlias } = row;
  if (typeof title !== 'string' || (caseRef !== null && typeof caseRef !== 'string') || typeof sourceId !== 'string' || typeof sourceAlias !== 'string') return undefined;
  return { title, caseRef, sourceId, sourceAlias };
}
