import { EXPORT_HIDDEN_NOTE, EXPORT_SCOPE, exportedTimeLine, notRetrievedText, type Count, type ExportHeader } from '@neburyx/contracts';

export interface HeaderFacts {
  readonly source: string;
  readonly exportedAt: Date;
  readonly shown: number;
  readonly notRetrieved: Count;
  readonly uncounted: number;
  readonly maskedFields: number;
  /** Whether the file was read with masking on. */
  readonly requested: boolean;
  readonly omitted: boolean;
  /** The line a table export adds: the tab and how many rows the file lists. */
  readonly table?: string;
}

function maskingLine(maskedFields: number, requested: boolean): string {
  if (maskedFields > 0) return `masking: ${maskedFields} critical fields masked`;
  return requested ? 'masking: on · 0 fields masked' : 'masking: off';
}

/** The header's lines of text. A table file holds these alone, so it may say that how many it shows is not known. */
export function exportHeaderLinesOf(facts: Omit<HeaderFacts, 'shown'> & { readonly shown: number | 'unknown' }): string[] {
  return [
    `source: ${facts.source}`,
    exportedTimeLine(facts.exportedAt),
    `scope: ${EXPORT_SCOPE}`,
    `coverage: ${facts.shown.toLocaleString('en-US')} shown · ${notRetrievedText(facts.notRetrieved, facts.shown === 'unknown' ? 0 : facts.uncounted)}`,
    maskingLine(facts.maskedFields, facts.requested),
    ...(facts.table === undefined ? [] : [facts.table]),
    ...(facts.omitted ? [EXPORT_HIDDEN_NOTE] : []),
  ];
}

/** The header every export file begins with, as data and as the lines of text the dialog previews. */
export function exportHeaderOf(facts: HeaderFacts): ExportHeader {
  return {
    source: facts.source,
    exported: facts.exportedAt.toISOString(),
    scope: EXPORT_SCOPE,
    coverage: { shown: facts.shown, notRetrieved: facts.notRetrieved, uncounted: facts.uncounted },
    masking: facts.maskedFields === 0 && !facts.requested ? 'off' : { maskedFields: facts.maskedFields },
    lines: exportHeaderLinesOf(facts),
  };
}
