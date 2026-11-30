import { useId, type Ref } from 'react';
import { CSV_WORDS, copiedText, exportingText, readyText, traceText, tryAgainIn } from './csv-words.js';

/** Where the copy stands: nothing yet, copied (shown for a few seconds), or refused by the browser. */
export type CopyState = { readonly kind: 'idle' } | { readonly kind: 'copied'; readonly rows: number; readonly of: number; readonly columns: number } | { readonly kind: 'refused' };

/** How a failed export may be tried again: at once, once the server's wait is over, or not at all. */
export type Retry = { readonly kind: 'now' } | { readonly kind: 'in'; readonly seconds: number } | { readonly kind: 'none' };

/** Where the export stands, each state with what its message says. */
export type ExportState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'exporting'; readonly rows: number }
  | { readonly kind: 'ready'; readonly rows: number; readonly loaded: number }
  | { readonly kind: 'expired' }
  | { readonly kind: 'refused'; readonly sentence: string }
  | { readonly kind: 'failed'; readonly sentence: string; readonly traceId?: string; readonly retry: Retry };

/** Why the actions cannot be used: a Viewer may copy but not export; with no listed row there is nothing to carry. With both, the Viewer's reason is read (designer's choice c). With no investigation yet there is nothing to export from, and Export is unusable without a reason, as the view's Export is. */
export interface Blocked {
  readonly viewer: boolean;
  readonly noRows: boolean;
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

/** An action that cannot be used stays in the Tab order and reads its reason, so it is marked rather than disabled (T8s, rule 3). */
function ActionButton({ label, icon, unusable, describedBy, onPress }: { readonly label: string; readonly icon: 'copy' | 'download'; readonly unusable: boolean; readonly describedBy?: string; readonly onPress: () => void }) {
  return (
    <button type="button" className="table-csv-action" aria-disabled={unusable ? true : undefined} aria-describedby={describedBy} onClick={unusable ? undefined : onPress}>
      <span className={`icon icon-${icon}`} aria-hidden="true" />
      {label}
    </button>
  );
}

function ReadyMessage({ rows, loaded, onDownload }: { readonly rows: number; readonly loaded: number; readonly onDownload: () => void }) {
  return (
    <div className="table-csv-message" data-tone="success">
      <p>{readyText(rows, loaded)}</p>
      <button type="button" className="table-csv-link" onClick={onDownload}>
        {CSV_WORDS.download}
      </button>
    </div>
  );
}

function FailedMessage({ state, onRetry }: { readonly state: Extract<ExportState, { kind: 'failed' }>; readonly onRetry: () => void }) {
  const { retry } = state;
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
      return <ReadyMessage rows={exporting.rows} loaded={exporting.loaded} onDownload={onDownload} />;
    case 'expired':
      return (
        <div className="table-csv-message" data-tone="old">
          <p>{CSV_WORDS.expired}</p>
        </div>
      );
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
  const reason = blocked.viewer ? CSV_WORDS.viewer : blocked.noRows ? CSV_WORDS.noRows : undefined;
  return (
    <div className="table-csv-actions">
      {copy.kind === 'copied' ? (
        <p className="table-csv-action" data-done="">
          <span className="icon icon-check" aria-hidden="true" />
          {copiedText(copy.rows, copy.of, copy.columns)}
        </p>
      ) : (
        <ActionButton label={CSV_WORDS.copy} icon="copy" unusable={blocked.noRows} {...(blocked.noRows ? { describedBy: reasonId } : {})} onPress={props.onCopy} />
      )}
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
        aria-disabled={exporting.kind === 'exporting' || blocked.viewer || blocked.noRows || blocked.noInvestigation ? true : undefined}
        aria-describedby={reason === undefined || exporting.kind === 'exporting' ? undefined : reasonId}
        onClick={exporting.kind === 'exporting' || blocked.viewer || blocked.noRows || blocked.noInvestigation ? undefined : props.onExport}
      >
        {exporting.kind === 'exporting' ? <span className="table-csv-spinner" aria-hidden="true" /> : <span className="icon icon-download" aria-hidden="true" />}
        {exporting.kind === 'exporting' ? exportingText(exporting.rows) : CSV_WORDS.export}
      </button>
      {reason === undefined ? null : (
        <p id={reasonId} className="table-csv-note">
          {reason}
        </p>
      )}
      <ExportMessage exporting={exporting} onDownload={props.onDownload} onRetry={props.onRetry} />
    </div>
  );
}
