import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AUDIT_RESULTS, type AdminAuditExportRequest, type ErrorDetails } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import type { AdminAuditFilters, ApiFailure, ApiResult, DownloadedFile } from '../api/client.js';
import { keyAfter, newExportKey } from '../exports/export-attempt.js';
import { saveFile } from '../exports/save-file.js';
import { FailureBox } from '../failure-box.js';
import { useShellData } from '../shell/shell-data.js';

interface Props {
  readonly heading: ReactNode;
  /** The filters of the list; the days are those of the list where none were chosen. */
  readonly narrowing: Omit<AdminAuditFilters, 'cursor'>;
  readonly shown: { readonly from: string; readonly to: string } | undefined;
}

type Outcome = { readonly kind: 'none' | 'sending' | 'saved' } | { readonly kind: 'failed'; readonly failure: ApiFailure };

const detailsOf = (failure: ApiFailure): ErrorDetails | undefined => ('details' in failure ? failure.details : undefined);
const accessChanged = (failure: ApiFailure): boolean => (failure.code === 'ACCESS_DENIED' && detailsOf(failure)?.reason === 'access-changed') || (failure.code === 'CONFLICT' && detailsOf(failure)?.reason === 'read-access-changed');

/** What is asked for: the filters in force and the days shown, or `undefined` while no day is known. */
function requestOf({ from, to, actorId, action, result }: Omit<AdminAuditFilters, 'cursor'>, shown: Props['shown']): AdminAuditExportRequest | undefined {
  const first = from ?? shown?.from;
  const last = to ?? shown?.to;
  if (first === undefined || last === undefined) return undefined;
  const status = AUDIT_RESULTS.find((each) => each === result);
  return { from: first, to: last, ...(actorId === undefined ? {} : { actorId }), ...(action === undefined ? {} : { action }), ...(status === undefined ? {} : { result: status }) };
}

/** The words of a failure this page can say more about than the server's own message. */
function ownWords(failure: ApiFailure): string | undefined {
  const { reason, maxEvents } = detailsOf(failure) ?? {};
  if (reason === 'export-too-large' && maxEvents !== undefined) return `More than ${maxEvents.toLocaleString('en-US')} events match, so no file was made. Choose a shorter range, or a user, action or status, and export again.`;
  return accessChanged(failure) ? 'Your access could not be confirmed as unchanged, so no file was handed out. Export again.' : undefined;
}

/** The heading of the Audit log page with its export: a CSV file of every event in the range and filters in force. */
export function AuditExport({ heading, narrowing, shown }: Props) {
  const client = useApiClient();
  const { refuseAdminRead } = useShellData();
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'none' });
  const request = requestOf(narrowing, shown);
  // the key of the last attempt, kept for as long as the same selection is asked and no answer said how it ended
  const attempt = useRef<{ readonly asked: string; readonly key: string } | undefined>(undefined);
  const sending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => sending.current?.abort(), []);

  const exported = async (asked: AdminAuditExportRequest, key: string, signal: AbortSignal): Promise<ApiResult<DownloadedFile>> => {
    const made = await client.createAuditExport(asked, key, signal);
    return made.ok ? client.downloadAuditExport(made.value.id, signal) : made;
  };

  const run = async (asked: AdminAuditExportRequest) => {
    if (sending.current !== undefined) return;
    const controller = new AbortController();
    sending.current = controller;
    const signature = JSON.stringify(asked);
    const key = attempt.current?.asked === signature ? attempt.current.key : newExportKey();
    attempt.current = { asked: signature, key };
    setOutcome({ kind: 'sending' });
    const file = await exported(asked, key, controller.signal);
    if (controller.signal.aborted) return;
    sending.current = undefined;
    if (file.ok) {
      saveFile(file.value);
      attempt.current = undefined;
      setOutcome({ kind: 'saved' });
      return;
    }
    attempt.current = { asked: signature, key: keyAfter(file.failure, key) };
    if (file.failure.code === 'UNAUTHENTICATED' || (file.failure.code === 'ACCESS_DENIED' && !accessChanged(file.failure))) refuseAdminRead?.(file.failure);
    setOutcome({ kind: 'failed', failure: file.failure });
  };

  const busy = outcome.kind === 'sending';
  const failure = outcome.kind === 'failed' ? outcome.failure : undefined;
  const words = failure === undefined ? undefined : ownWords(failure);
  return (
    <>
      <div className="audit-head">
        {heading}
        <button type="button" className="secondary" aria-disabled={busy || request === undefined} aria-busy={busy} onClick={() => request !== undefined && void run(request)}>
          Export audit CSV
        </button>
      </div>
      <div className="audit-export-message" aria-live="polite">
        {busy ? <p>Making the file</p> : null}
        {outcome.kind === 'saved' ? <p>Audit export saved.</p> : null}
        {words === undefined ? null : <p>{words}</p>}
        {failure === undefined || words !== undefined || request === undefined ? null : <FailureBox failure={failure} announced={false} retry={{ name: 'Retry audit export', run: () => void run(request) }} />}
      </div>
    </>
  );
}
