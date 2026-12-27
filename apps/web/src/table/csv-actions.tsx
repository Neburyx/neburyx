import { useEffect, useId, useState, type Ref } from 'react';
import { ClearedLine, HeldUnavailable } from '../access/held-notice.js';
import { CSV_WORDS, copiedText, exportingText, readyText, traceText, tryAgainIn } from './csv-words.js';
import type { OutOfDate } from '../access/held-made.js';
import { clearedFileLine, type Unsaved } from '../exports/copy.js';

/** Where the copy stands: nothing yet, copied (shown for a few seconds), or refused by the browser. */
export type CopyState = { readonly kind: 'idle' } | { readonly kind: 'copied'; readonly rows: number; readonly of: number; readonly columns: number } | { readonly kind: 'refused' };

/** How a failed export may be tried again: at once, once the server's wait is over, or not at all. */
export type Retry = { readonly kind: 'now' } | { readonly kind: 'in'; readonly seconds: number } | { readonly kind: 'none' };

/** Where the export stands, each state with what its message says. */
export type ExportState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'exporting'; readonly rows: number }
  /** `downloadFailed`: the last download failed while the file is still kept, so the box says so under its first line and Download CSV tries again. */
  | { readonly kind: 'ready'; readonly rows: number; readonly loaded: number; readonly downloadFailed?: boolean }
  | { readonly kind: 'expired' }
  /** The file was dropped because the person's access changed, or its source did. */
  | { readonly kind: 'cleared'; readonly why: OutOfDate; readonly unsaved?: Unsaved | undefined }
  /** The file is kept and cannot be offered now. */
  | { readonly kind: 'held'; readonly reread: () => void }
  | { readonly kind: 'refused'; readonly sentence: string }
  | { readonly kind: 'failed'; readonly sentence: string; readonly traceId?: string; readonly retry: Retry };

/** Why the actions cannot be used: a Viewer may copy but not export; with no listed row, or with every group collapsed, there is nothing to carry. With both, the Viewer's reason is read. With no investigation yet there is nothing to export from, and Export is unusable without a reason, as the view's Export is. */
export interface Blocked {
  readonly viewer: boolean;
  /** Another person's investigation is shown, of which nothing is exported. */
  readonly oversight?: boolean;
  readonly noRows: boolean;
  /** The table is grouped and every group is collapsed: rows are listed, none is carried. */
  readonly allCollapsed: boolean;
  readonly noInvestigation: boolean;
}

interface CsvActionsProps {
  readonly copy: CopyState;
  readonly exporting: ExportState;
  readonly blocked: Blocked;
  readonly onCopy: () => void;
  readonly onExport: () => void;
  readonly onDownload: () => void;
  readonly onRetry: () => void;
  /** The export action, so focus can return to it after Try again or when the ready link goes. */
  readonly exportRef?: Ref<HTMLButtonElement>;
}

function ReadyMessage({ rows, loaded, downloadFailed, onDownload }: { readonly rows: number; readonly loaded: number; readonly downloadFailed: boolean; readonly onDownload: () => void }) {
  const [could, still] = CSV_WORDS.downloadFailed;
  return (
    <div className="table-csv-message" data-tone="success">
      <p>{readyText(rows, loaded)}</p>
      {downloadFailed ? (
        <p className="table-csv-download-failed">
          {could}
          <br />
          {still}
        </p>
      ) : null}
      <button type="button" className="table-csv-link" onClick={onDownload}>
        {CSV_WORDS.download}
      </button>
    </div>
  );
}

const SECOND_MS = 1000;

/** The seconds left of the server's wait, counted down once a second; 0 when trying again can help now. */
function useSecondsLeft(retry: Retry): number {
  const [left, setLeft] = useState(retry.kind === 'in' ? retry.seconds : 0);
  useEffect(() => setLeft(retry.kind === 'in' ? retry.seconds : 0), [retry]);
  useEffect(() => {
    if (left <= 0) return undefined;
    const tick = setTimeout(() => setLeft(left - 1), SECOND_MS);
    return () => clearTimeout(tick);
  }, [left]);
  return left;
}

function FailedMessage({ state, onRetry }: { readonly state: Extract<ExportState, { kind: 'failed' }>; readonly onRetry: () => void }) {
  const left = useSecondsLeft(state.retry);
  const retry: Retry = state.retry.kind === 'in' && left <= 0 ? { kind: 'now' } : state.retry.kind === 'in' ? { kind: 'in', seconds: left } : state.retry;
  return (
    <div className="table-csv-message" data-tone="failure">
      <p>{state.sentence}</p>
      {state.traceId === undefined ? null : <p className="table-csv-trace">{traceText(state.traceId)}</p>}
      {retry.kind === 'none' ? null : (
        <button type="button" className="table-csv-link" aria-disabled={retry.kind === 'in' ? true : undefined} onClick={retry.kind === 'now' ? onRetry : undefined}>
          {retry.kind === 'in' ? tryAgainIn(retry.seconds) : CSV_WORDS.tryAgain}
        </button>
      )}
    </div>
  );
}

function ExportMessage({ exporting, onDownload, onRetry }: Pick<CsvActionsProps, 'exporting' | 'onDownload' | 'onRetry'>) {
  switch (exporting.kind) {
    case 'ready':
      return <ReadyMessage rows={exporting.rows} loaded={exporting.loaded} downloadFailed={exporting.downloadFailed === true} onDownload={onDownload} />;
    case 'expired':
      return (
        <div className="table-csv-message" data-tone="old">
          <p>{CSV_WORDS.expired}</p>
        </div>
      );
    case 'cleared':
      return (
        <div className="table-csv-message" data-tone="caution">
          <ClearedLine text={clearedFileLine(exporting.why, exporting.unsaved)} announced={false} />
        </div>
      );
    case 'held':
      return <HeldUnavailable onRetry={exporting.reread} />;
    case 'refused':
      return (
        <div className="table-csv-message" data-tone="caution">
          <p>{exporting.sentence}</p>
        </div>
      );
    case 'failed':
      return <FailedMessage state={exporting} onRetry={onRetry} />;
    case 'idle':
    case 'exporting':
      return null;
    default: {
      const unreachable: never = exporting;
      return unreachable;
    }
  }
}

/** The copy and export actions of the Columns menu, each message directly under the action that caused it (T8, T8s). Messages are announced by the menu's live region, not here, so none takes focus. */
export function CsvActions(props: CsvActionsProps) {
  const reasonId = useId();
  const { copy, exporting, blocked } = props;
  const nothingCarried = blocked.noRows || blocked.allCollapsed;
  const notTheirs = blocked.viewer || blocked.oversight === true;
  const reason = blocked.oversight === true ? CSV_WORDS.oversight : blocked.viewer ? CSV_WORDS.viewer : blocked.noRows ? CSV_WORDS.noRows : blocked.allCollapsed ? CSV_WORDS.allCollapsed : undefined;
  return (
    <div className="table-csv-actions">
      {/* one button through the confirmation too, so the focus it holds stays when the copy is confirmed and when it goes back; an action that cannot be used stays in the Tab order and reads its reason, so it is marked rather than disabled (T8s, rule 3) */}
      <button
        type="button"
        className="table-csv-action"
        data-done={copy.kind === 'copied' ? '' : undefined}
        aria-disabled={nothingCarried ? true : undefined}
        aria-describedby={nothingCarried ? reasonId : undefined}
        onClick={nothingCarried || copy.kind === 'copied' ? undefined : props.onCopy}
      >
        <span className={`icon icon-${copy.kind === 'copied' ? 'check' : 'copy'}`} aria-hidden="true" />
        {copy.kind === 'copied' ? copiedText(copy.rows, copy.of, copy.columns) : CSV_WORDS.copy}
      </button>
      {copy.kind === 'refused' ? (
        <div className="table-csv-message" data-tone="failure" data-after="copy">
          <p>{CSV_WORDS.copyRefused}</p>
        </div>
      ) : null}
      {/* one button through every state, so the focus it holds stays when an export starts or ends */}
      <button
        type="button"
        ref={props.exportRef}
        className="table-csv-action"
        data-busy={exporting.kind === 'exporting' ? '' : undefined}
        aria-disabled={exporting.kind === 'exporting' || notTheirs || nothingCarried || blocked.noInvestigation ? true : undefined}
        aria-describedby={reason === undefined || exporting.kind === 'exporting' ? undefined : reasonId}
        onClick={exporting.kind === 'exporting' || notTheirs || nothingCarried || blocked.noInvestigation ? undefined : props.onExport}
      >
        {exporting.kind === 'exporting' ? <span className="table-csv-spinner" aria-hidden="true" /> : <span className="icon icon-download" aria-hidden="true" />}
        {exporting.kind === 'exporting' ? exportingText(exporting.rows) : CSV_WORDS.export}
      </button>
      {reason === undefined ? null : (
        <p id={reasonId} className="table-csv-note">
          {typeof reason === 'string'
            ? reason
            : reason.map((sentence, at) => (
                <span key={sentence}>
                  {at === 0 ? null : <br />}
                  {sentence}
                </span>
              ))}
        </p>
      )}
      <ExportMessage exporting={exporting} onDownload={props.onDownload} onRetry={props.onRetry} />
    </div>
  );
}
