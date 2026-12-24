import { useEffect, useLayoutEffect, useRef } from 'react';
import { useApiClient } from '../api/client-context.js';
import { useBanner } from '../banner/banner-context.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { useViewOnlyWhenProvided } from '../shell/shell-data.js';
import { useOversightShown } from '../workspace/oversight-lock.js';
import { CsvActions, type Blocked } from './csv-actions.js';
import type { ListedTable } from './table-csv.js';
import { closeMessages, tableCsvStore, useTableCsv, useTableCsvLifecycle } from './use-table-csv.js';

/** Whether the focus has nowhere to be: on the page itself, after the control that held it went away. */
const focusLost = (): boolean => document.activeElement === null || document.activeElement === document.body;

/** The copy and export actions in the Columns menu, under their own divider after Density (T8a): the table as listed now, and the messages kept while the menu was closed. */
export function TableCsvSection({ listed }: { readonly listed: ListedTable | undefined }) {
  const state = useClientState();
  const viewOnly = useViewOnlyWhenProvided();
  const oversight = useOversightShown();
  const rows = listed === undefined ? 0 : listed.tab === 'entities' ? listed.entityRows.length : listed.relationshipRows.length;
  const investigationId = useStoreSelector(state.investigation, (held) => held.id);
  const allCollapsed = rows === 0 && listed?.allCollapsed === true;
  const blocked: Blocked = { viewer: viewOnly, oversight, noRows: rows === 0 && !allCollapsed, allCollapsed, noInvestigation: investigationId === null };
  const csv = useTableCsv(listed, { state, client: useApiClient(), banner: useBanner(), sourceName: listed?.sourceName ?? '', blocked: blocked.viewer || oversight || blocked.noRows || blocked.allCollapsed || blocked.noInvestigation });
  const exportRef = useRef<HTMLButtonElement>(null);
  const divider = useRef<HTMLHRElement>(null);
  const before = useRef(csv.csv.exporting.kind);
  const shown = `${csv.csv.copy.kind}:${csv.csv.exporting.kind}`;
  // in a short window the menu's body scrolls: to its end, as T8c draws it, and then far enough back that the new message and the action that caused it are in view
  useEffect(() => {
    const actions = divider.current?.nextElementSibling;
    if (shown === 'idle:idle' || !(actions instanceof HTMLElement)) return;
    actions.parentElement?.lastElementChild?.scrollIntoView?.({ block: 'nearest' });
    actions.scrollIntoView?.({ block: 'nearest' });
  }, [shown]);
  // the menu closing ends its messages, except the ready file and the copy confirmation
  useEffect(() => () => closeMessages(tableCsvStore(state)), [state]);
  // a link that went away (Try again pressed, or the ready file expiring) leaves the focus on Export (T8s, rule 4)
  useLayoutEffect(() => {
    const was = before.current;
    before.current = csv.csv.exporting.kind;
    if ((was === 'failed' || was === 'ready') && was !== csv.csv.exporting.kind && focusLost()) exportRef.current?.focus();
  });
  return (
    <>
      <hr ref={divider} className="table-columns-divider" />
      <CsvActions copy={csv.csv.copy} exporting={csv.csv.exporting} blocked={blocked} onCopy={() => void csv.copy()} onExport={csv.startExport} onDownload={() => void csv.download()} onRetry={() => void csv.retry()} exportRef={exportRef} />
    </>
  );
}

/**
 * The one polite voice of the table's copy and export, mounted with the investigation: each message is said once and none takes the focus, a file that becomes ready while the menu is closed is
 * heard, and the ready file follows the mask and its expiry.
 */
export function TableCsvAnnouncer() {
  const state = useClientState();
  useTableCsvLifecycle(state);
  const said = useStoreSelector(tableCsvStore(state), (held) => held.said);
  return (
    <p className="visually-hidden" role="status" aria-live="polite">
      <span key={said.count}>{said.count === 0 ? '' : said.text}</span>
    </p>
  );
}
