import { useEffect, useRef } from 'react';
import { FailureNotice, offersRetry } from '../failure-notice.js';
import { utcDateTime } from '../views/format.js';
import { READING_AGAIN } from '../waiting-copy.js';
import { TableShape, WaitingLine } from '../waiting.js';
import {
  COULD_NOT_READ_EVIDENCE,
  EVIDENCE_ASK_BOTH,
  EVIDENCE_ASK_ONE,
  EVIDENCE_COLUMN_CREATED,
  EVIDENCE_COLUMN_CREATED_BY,
  EVIDENCE_COLUMN_RETENTION,
  EVIDENCE_COLUMN_SIGNATURE,
  EVIDENCE_COLUMN_SIZE,
  EVIDENCE_DOWNLOAD,
  EVIDENCE_EMPTY_BODY,
  EVIDENCE_EMPTY_TITLE,
  EVIDENCE_FOOTNOTE,
  EVIDENCE_LOADING,
  EVIDENCE_NOT_AVAILABLE_ACTION,
  EVIDENCE_NO_EXPIRY,
  EVIDENCE_PACKS_LABEL,
  EVIDENCE_REASON_SENTENCES,
  EVIDENCE_ROLE_TEXT,
  EVIDENCE_ROLE_TITLE,
  EVIDENCE_ROLE_UNAFFECTED,
  EVIDENCE_SIGNED,
  EVIDENCE_STORED_COPY_CHANGED,
  EVIDENCE_UNAFFECTED,
  EVIDENCE_UNAVAILABLE_TITLE,
  LOADING_MORE,
  MORE_EVIDENCE_FAILED,
  SHOW_MORE,
  TRY_AGAIN,
  VIEW_INVESTIGATION,
  evidenceDownloadLabel,
  evidenceOpenLabel,
  evidenceRetentionUntil,
} from './copy.js';
import { madeOf } from '../access/gate.js';
import { bySource, useRows } from '../access/list-held.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { ClearedLine, HeldSource } from '../access/held-notice.js';
import { packSize, utcDate } from './evidence-format.js';
import type { EvidencePacks } from './use-evidence-packs.js';

function Lock() {
  return (
    <svg aria-hidden="true" className="evidence-packs-lock" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
      <rect x="2.5" y="5.5" width="7" height="5" rx="1" />
      <path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" />
    </svg>
  );
}

/** The lock of the role card, with a keyhole. */
function RoleLock() {
  return (
    <svg aria-hidden="true" className="evidence-packs-lock evidence-packs-role-lock" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="16" r="1" />
      <rect x="3" y="10" width="18" height="12" rx="2" />
      <path d="M7 10V7a5 5 0 0 1 10 0v3" />
    </svg>
  );
}

export function EvidencePacksRolePanel() {
  return (
    <div className="investigations-views">
      <div className="evidence-packs-role" role="status">
        <p className="evidence-packs-role-title">
          <RoleLock />
          {EVIDENCE_ROLE_TITLE}
        </p>
        <p className="evidence-packs-role-text">{EVIDENCE_ROLE_TEXT}</p>
        <p className="evidence-packs-role-note">{EVIDENCE_ROLE_UNAFFECTED}</p>
      </div>
      <p className="investigations-footnote evidence-packs-role-footnote">{EVIDENCE_FOOTNOTE}</p>
    </div>
  );
}

/** The panel of a tab that cannot be used: what is missing, whom to ask, and that nothing else is affected. */
function UnavailablePanel({ reason }: { readonly reason: string }) {
  const sentence = reason === 'key-not-configured' || reason === 'store-not-configured' || reason === 'not-configured' || reason === 'not-in-this-edition' ? EVIDENCE_REASON_SENTENCES[reason] : undefined;
  return (
    <div className="evidence-packs-unavailable" role="status">
      <Lock />
      <p className="evidence-packs-unavailable-title">{EVIDENCE_UNAVAILABLE_TITLE}</p>
      {sentence === undefined ? null : <p>{sentence}</p>}
      {sentence === undefined || reason === 'not-in-this-edition' ? null : <p>{reason === 'not-configured' ? EVIDENCE_ASK_BOTH : EVIDENCE_ASK_ONE}</p>}
      <p>{EVIDENCE_UNAFFECTED}</p>
    </div>
  );
}

/** The evidence packs of the caller, newest first, with the state of the capability: not available, empty, paged. */
export function EvidencePacksTab({ packs, onOpen, onDownload, downloading, sources = [], refused }: { /** Why the last press saved nothing, said under the table it was pressed in. */ readonly refused?: string | undefined; readonly sources?: readonly { readonly id: string; readonly alias: string }[] | undefined; readonly downloading?: string | undefined; readonly packs: EvidencePacks; readonly onOpen?: ((packId: string, opener: HTMLElement) => void) | undefined; readonly onDownload?: ((packId: string) => void) | undefined }) {
  const { state, showMore, retry, retryStatus, focusTaken } = packs;
  const table = useRef<HTMLTableElement>(null);
  const access = useRows(useClientStateWhenProvided());

  useEffect(() => {
    if (state.focusId === undefined) return;
    table.current?.querySelector<HTMLElement>(`button[data-pack-open="${CSS.escape(state.focusId)}"]`)?.focus();
    focusTaken();
  }, [state.focusId, focusTaken]);

  if (state.statusFailure !== undefined) {
    return (
      <div className="investigations-failure">
        <p>{COULD_NOT_READ_EVIDENCE}</p>
        <FailureNotice failure={state.statusFailure} />
        {offersRetry(state.statusFailure) ? (
          <button type="button" className="secondary" onClick={retryStatus}>
            {TRY_AGAIN}
          </button>
        ) : null}
      </div>
    );
  }
  if (state.status === undefined) return <WaitingLine word={EVIDENCE_LOADING} />;
  if (!state.status.available) return <UnavailablePanel reason={state.status.reason} />;

  const items = state.rows;
  return (
    <div className="investigations-views">
      {state.failure === undefined ? null : (
        <div className="investigations-failure">
          <p>{state.failure.where === 'more' ? MORE_EVIDENCE_FAILED : COULD_NOT_READ_EVIDENCE}</p>
          <FailureNotice failure={state.failure.failure} />
          {offersRetry(state.failure.failure) ? (
            <button type="button" className="secondary" onClick={state.failure.where === 'more' ? showMore : retry}>
              {TRY_AGAIN}
            </button>
          ) : null}
        </div>
      )}
      {items === undefined && state.failure === undefined ? (
        <div aria-busy="true">
          <div className="loading-shape" aria-hidden="true">
            <TableShape rows={4} />
          </div>
        </div>
      ) : null}
      {items !== undefined && state.loading ? <WaitingLine word={READING_AGAIN} /> : null}
      {items === undefined ? null : (
        <>
          <div className="investigations-table-wrap">
            <table ref={table} className="investigations-table evidence-packs-table" aria-busy={state.loading ? true : undefined}>
              <caption className="visually-hidden">{EVIDENCE_PACKS_LABEL}</caption>
              <colgroup>
                <col className="evidence-packs-col-investigation" />
                <col className="evidence-packs-col-created" />
                <col className="evidence-packs-col-created-by" />
                <col className="evidence-packs-col-size" />
                <col className="evidence-packs-col-signature" />
                <col className="evidence-packs-col-retention" />
                <col className="evidence-packs-col-action" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">{VIEW_INVESTIGATION}</th>
                  <th scope="col">{EVIDENCE_COLUMN_CREATED}</th>
                  <th scope="col">{EVIDENCE_COLUMN_CREATED_BY}</th>
                  <th scope="col">{EVIDENCE_COLUMN_SIZE}</th>
                  <th scope="col">{EVIDENCE_COLUMN_SIGNATURE}</th>
                  <th scope="col">{EVIDENCE_COLUMN_RETENTION}</th>
                  <th scope="col">
                    <span className="visually-hidden">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.length === 0 && state.nextCursor !== null ? null : items.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="evidence-packs-empty">
                      <p className="evidence-packs-empty-title">{EVIDENCE_EMPTY_TITLE}</p>
                      <p>{EVIDENCE_EMPTY_BODY}</p>
                    </td>
                  </tr>
                ) : (
                  // a row's words are its source's: while they may not be offered the source says only that, once
                  bySource(
                    items,
                    // sources with no known name would give lines that cannot be told apart: they share one
                    (row) => sources.find((source) => source.id === madeOf(row.held).sourceId)?.id ?? '',
                    (row) => access.content(row.held) !== undefined,
                  ).map(({ row, covered }) => {
                    if (covered !== undefined) {
                      return (
                        <tr key={`covered:${covered.sourceId}`}>
                          <td colSpan={7}>
                            <HeldSource
                              name={sources.find((source) => source.id === covered.sourceId)?.alias}
                              onRetry={() => {
                                access.reread();
                                // a row that came without tags can only be read again
                                if (covered.rows.some((hidden) => madeOf(hidden.held).under === undefined)) retry();
                              }}
                            />
                          </td>
                        </tr>
                      );
                    }
                    const pack = access.content(row.held);
                    if (pack === undefined) return null;
                    const changed = pack.signature === 'stored-copy-changed' || state.changed.has(row.id);
                    return (
                      <tr key={pack.packId}>
                        <td>
                          <button type="button" className="evidence-packs-open" data-pack-open={pack.packId} aria-label={evidenceOpenLabel(pack.title)} onClick={(event) => onOpen?.(pack.packId, event.currentTarget)}>
                            {pack.title}
                          </button>
                          {pack.ref === null ? null : <span className="evidence-packs-ref">{pack.ref}</span>}
                        </td>
                        <td>
                          <time dateTime={pack.createdAtUtc}>{utcDateTime(pack.createdAtUtc)} UTC</time>
                        </td>
                        <td>{pack.createdBy}</td>
                        <td>{packSize(pack.sizeBytes)}</td>
                        <td>
                          <span className={changed ? 'evidence-packs-chip evidence-packs-chip-changed' : 'evidence-packs-chip evidence-packs-chip-signed'}>{changed ? EVIDENCE_STORED_COPY_CHANGED : EVIDENCE_SIGNED}</span>
                        </td>
                        <td>{pack.retentionUntilUtc === undefined ? EVIDENCE_NO_EXPIRY : evidenceRetentionUntil(utcDate(pack.retentionUntilUtc))}</td>
                        <td className="investigations-actions">
                          {changed ? (
                            <span className="evidence-packs-unavailable-action">{EVIDENCE_NOT_AVAILABLE_ACTION}</span>
                          ) : (
                            <button type="button" className="evidence-packs-download" aria-label={evidenceDownloadLabel(pack.title)} disabled={downloading !== undefined} aria-busy={downloading === pack.packId ? true : undefined} onClick={() => onDownload?.(pack.packId)}>
                              {EVIDENCE_DOWNLOAD}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
      {refused === undefined ? null : <ClearedLine text={refused} />}
      {items === undefined || state.nextCursor === null ? null : (
        <button type="button" className="secondary investigations-more" aria-busy={state.loadingMore ? true : undefined} onClick={showMore}>
          {state.loadingMore ? LOADING_MORE : SHOW_MORE}
        </button>
      )}
      <p className="investigations-footnote">{EVIDENCE_FOOTNOTE}</p>
    </div>
  );
}
