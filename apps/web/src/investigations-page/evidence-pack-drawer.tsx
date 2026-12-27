import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { EvidencePackListItem, EvidencePackSummary } from '@neburyx/contracts';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { FailureNotice, offersRetry } from '../failure-notice.js';
import { DIALOG_BEHIND_ATTRIBUTE } from '../lifecycle/dialog-behind.js';
import { UiIcon } from '../shell/ui-icon.js';
import { utcDateTime } from '../views/format.js';
import { KEY_SCOPE_ATTRIBUTE } from '../workspace/key-binding-handler.js';
import { WaitingLine } from '../waiting.js';
import {
  COULD_NOT_DOWNLOAD_PACK,
  COULD_NOT_READ_PACK,
  EVIDENCE_ABSENT,
  EVIDENCE_ABSENT_CARDS,
  EVIDENCE_ABSENT_INTRO,
  EVIDENCE_AGGREGATES_NOTE,
  EVIDENCE_CANNOT_DOWNLOAD,
  EVIDENCE_CANNOT_DOWNLOAD_WHY,
  EVIDENCE_CAPTURED,
  EVIDENCE_DRAWER_CLOSE,
  EVIDENCE_DRAWER_DOWNLOAD,
  EVIDENCE_DRAWER_KIND,
  EVIDENCE_DRAWER_LOADING,
  EVIDENCE_HASH_LABEL,
  EVIDENCE_KEEPING,
  EVIDENCE_NO_EXPIRY,
  EVIDENCE_NOTHING_ABSENT,
  EVIDENCE_SIGNED,
  EVIDENCE_STORED_COPY_CHANGED,
  EVIDENCE_VERIFY,
  TRY_AGAIN,
  evidenceCapturedLine,
  evidenceCreatedLine,
  evidenceRetentionUntil,
  evidenceSigningLine,
  evidenceValuesNotShown,
} from './copy.js';
import { utcDate } from './evidence-format.js';
import type { Held } from '../access/gate.js';
import { useRows } from '../access/list-held.js';
import { readPackSummary, type PackRow } from '../access/packs-held.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { ClearedLine, HeldUnavailable } from '../access/held-notice.js';

const FOCUSABLE = 'button:not(:disabled), [href], [tabindex]:not([tabindex="-1"])';

type Count = EvidencePackSummary['detail']['absent'][number]['count'];

/** `10 · exact`, `~38 · estimated`, `≥ 120 · lower bound`; a count with no number says unknown. */
function countLabel(count: Count): string {
  if (count.value === undefined) return 'unknown';
  if (count.quality === 'exact') return `${count.value} · exact`;
  return count.quality === 'estimated' ? `~${count.value} · estimated` : `≥ ${count.value} · lower bound`;
}

type Read = { readonly state: 'loading' } | { readonly state: 'failed'; readonly failure: ApiFailure } | { readonly state: 'done'; readonly summary: Held<EvidencePackSummary> };

export interface EvidencePackDrawerProps {
  readonly client: ApiClient;
  readonly row: PackRow;
  /** A download or a read found the stored copy changed. */
  readonly found: boolean;
  readonly onClose: () => void;
  /** The stored copy was found changed by this read: the list marks the pack. */
  readonly onChanged: (packId: string) => void;
  readonly onDownload: (packId: string) => void;
  /** The pack is no longer there: the page closes the drawer and reads the list again. */
  readonly onGone: () => void;
  /** The pack whose download is out, if any. */
  readonly downloading: string | undefined;
  readonly downloadFailure: ApiFailure | undefined;
  /** The line of a download that arrived and was not saved. */
  readonly downloadRefused?: string | undefined;
}

/** The detail of one pack in a drawer from the right: what it captured, what it does not hold and how to check it; a pack whose stored copy changed shows the record only. */
export function EvidencePackDrawer({ client, row, found, onClose, onChanged, onGone, onDownload, downloading, downloadFailure, downloadRefused }: EvidencePackDrawerProps) {
  const drawer = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const [read, setRead] = useState<Read>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const access = useRows(useClientStateWhenProvided());
  const pack = access.content(row.held);
  const offered = pack !== undefined;
  const changed = found || pack?.signature === 'stored-copy-changed';
  const { id: packId, held } = row;

  useEffect(() => {
    const behind = document.querySelectorAll(`[${KEY_SCOPE_ATTRIBUTE}="workspace"], [${DIALOG_BEHIND_ATTRIBUTE}]`);
    for (const element of behind) element.setAttribute('inert', '');
    drawer.current?.querySelector<HTMLElement>('button.evidence-drawer-close')?.focus();
    return () => {
      for (const element of behind) element.removeAttribute('inert');
    };
  }, []);

  useEffect(() => {
    // only the record made at capture is left to trust for a changed pack: nothing of the file is read again
    if (changed) return undefined;
    // what the pack holds is not asked for while it may not be offered; once it may, it is read again
    if (!offered) {
      setRead({ state: 'loading' });
      return undefined;
    }
    const controller = new AbortController();
    setRead({ state: 'loading' });
    void readPackSummary(client, packId, controller.signal, held.sourceId ?? undefined).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setRead({ state: 'done', summary: result.value });
      else if (result.failure.code === 'EVIDENCE_PACK_DAMAGED') onChanged(packId);
      else if (result.failure.code === 'NOT_FOUND') onGone();
      else setRead({ state: 'failed', failure: result.failure });
    });
    return () => controller.abort();
  }, [client, packId, held, changed, offered, onChanged, onGone, attempt]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...(drawer.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (first === undefined || last === undefined) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const summary = read.state === 'done' && offered ? access.content(read.summary) : undefined;
  return createPortal(
    <div className="evidence-drawer-scrim" onClick={(event) => (event.target === event.currentTarget ? onClose() : undefined)}>
      <div ref={drawer} className="evidence-drawer" role="dialog" aria-modal="true" aria-labelledby={headingId} tabIndex={-1} onKeyDown={onKeyDown}>
        <header className="evidence-drawer-head">
          <div>
            <p className="evidence-drawer-kind">{EVIDENCE_DRAWER_KIND}</p>
            <h2 id={headingId} className="evidence-drawer-title">
              {pack?.title}
            </h2>
            {pack === undefined ? null : <p className="evidence-drawer-sub">{evidenceCreatedLine(pack.ref, utcDateTime(pack.createdAtUtc), pack.createdBy)}</p>}
          </div>
          <button type="button" className="sheet-close evidence-drawer-close" aria-label={EVIDENCE_DRAWER_CLOSE} onClick={onClose}>
            <UiIcon name="close" />
          </button>
        </header>
        <div className="evidence-drawer-body">
          {offered ? null : <HeldUnavailable onRetry={access.reread} />}
          {changed && offered ? (
            <>
              <p className="evidence-packs-chip evidence-packs-chip-changed">{EVIDENCE_STORED_COPY_CHANGED}</p>
              <div className="evidence-drawer-banner" role="status">
                <p className="evidence-drawer-banner-title">{EVIDENCE_CANNOT_DOWNLOAD}</p>
                <p>{EVIDENCE_CANNOT_DOWNLOAD_WHY}</p>
              </div>
            </>
          ) : null}
          {read.state === 'loading' && !changed && offered ? <WaitingLine word={EVIDENCE_DRAWER_LOADING} /> : null}
          {read.state === 'failed' ? (
            <div className="investigations-failure">
              <p>{COULD_NOT_READ_PACK}</p>
              <FailureNotice failure={read.failure} />
              {offersRetry(read.failure) ? (
                <button type="button" className="secondary" onClick={() => setAttempt((count) => count + 1)}>
                  {TRY_AGAIN}
                </button>
              ) : null}
            </div>
          ) : null}
          {summary === undefined || pack === undefined ? null : (
            <>
              <p className="evidence-drawer-signing">
                <span className="evidence-packs-chip evidence-packs-chip-signed">{EVIDENCE_SIGNED}</span> {evidenceSigningLine(summary.manifest.signingKeyId, summary.sourceId, summary.detail.serverVersion)}
              </p>
              <h3 className="evidence-drawer-section">{EVIDENCE_CAPTURED}</h3>
              <p className="evidence-drawer-note">{evidenceCapturedLine(summary.detail.captured.maskedFields)}</p>
              <dl className="evidence-drawer-rows">
                <Row label="Entities" value={`${summary.detail.captured.entities} · exact`} />
                <Row label="Relationships" value={`${summary.detail.captured.relationships} · exact`} />
                <Row label="Aggregate relationships" value={`${summary.detail.captured.aggregateRelationships} · exact`} />
                <Row label="Evidence records" value={`${summary.detail.captured.evidenceRecords} · exact`} />
                <Row label="Queries recorded" value={countLabel(summary.detail.captured.queries)} />
                <Row label="View image" value={summary.detail.captured.viewImage === 'included' ? 'Included' : 'Absent'} />
              </dl>
              {summary.detail.captured.aggregateRelationships > 0 ? <p className="evidence-drawer-note">{EVIDENCE_AGGREGATES_NOTE}</p> : null}
              {summary.detail.evidenceValuesNotShown.length === 0 ? null : <p className="evidence-drawer-note">{evidenceValuesNotShown(summary.detail.evidenceValuesNotShown)}</p>}
              <h3 className="evidence-drawer-section">{EVIDENCE_ABSENT}</h3>
              {summary.detail.absent.length === 0 ? (
                <p className="evidence-drawer-note">{EVIDENCE_NOTHING_ABSENT}</p>
              ) : (
                <>
                  <p className="evidence-drawer-note">{EVIDENCE_ABSENT_INTRO}</p>
                  <ul className="evidence-drawer-cards">
                    {summary.detail.absent.map((item) => (
                      <li key={item.kind} className="evidence-drawer-card">
                        <p className="evidence-drawer-card-head">
                          <span>{EVIDENCE_ABSENT_CARDS[item.kind].title}</span>
                          <span>{item.kind === 'view-image' ? '1 file · exact' : countLabel(item.count)}</span>
                        </p>
                        {EVIDENCE_ABSENT_CARDS[item.kind].reason === undefined ? null : <p className="evidence-drawer-card-reason">{EVIDENCE_ABSENT_CARDS[item.kind].reason}</p>}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <h3 className="evidence-drawer-section">{EVIDENCE_KEEPING}</h3>
              <dl className="evidence-drawer-rows">
                <Row label="Retention" value={pack.retentionUntilUtc === undefined ? EVIDENCE_NO_EXPIRY : evidenceRetentionUntil(utcDate(pack.retentionUntilUtc))} />
                <Row label={EVIDENCE_HASH_LABEL} value={summary.sha256} mono />
              </dl>
              <p className="evidence-drawer-note">{EVIDENCE_VERIFY}</p>
            </>
          )}
        </div>
        <footer className="evidence-drawer-foot">
          {downloadFailure === undefined ? null : (
            <div className="evidence-drawer-failure">
              <p>{COULD_NOT_DOWNLOAD_PACK}</p>
              <FailureNotice failure={downloadFailure} />
            </div>
          )}
          {downloadRefused === undefined ? null : <ClearedLine text={downloadRefused} />}
          <div className="evidence-drawer-actions">
            <button type="button" className="secondary" onClick={onClose}>
              {EVIDENCE_DRAWER_CLOSE}
            </button>
            <button type="button" className="primary" disabled={changed || !offered || read.state !== 'done' || downloading !== undefined} aria-busy={downloading === packId ? true : undefined} onClick={() => onDownload(packId)}>
              {EVIDENCE_DRAWER_DOWNLOAD}
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

function Row({ label, value, mono = false }: { readonly label: string; readonly value: string; readonly mono?: boolean }) {
  return (
    <div className="evidence-drawer-row">
      <dt>{label}</dt>
      <dd className={mono ? 'evidence-drawer-mono' : undefined}>{value}</dd>
    </div>
  );
}
