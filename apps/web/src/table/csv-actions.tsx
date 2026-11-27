import { useId } from 'react';
import { CSV_WORDS, copiedText, exportingText, readyText } from './csv-words.js';

/** Where the copy stands: nothing yet, copied (shown for a few seconds), or refused by the browser. */
export type CopyState = { readonly kind: 'idle' } | { readonly kind: 'copied'; readonly rows: number; readonly columns: number } | { readonly kind: 'refused' };

/** Where the export stands, each state with what its message says. */
export type ExportState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'exporting'; readonly rows: number }
  | { readonly kind: 'ready'; readonly rows: number; readonly loaded: number }
  | { readonly kind: 'refused'; readonly sentence: string }
  | { readonly kind: 'failed' };

interface CsvActionsProps {
  readonly copy: CopyState;
  readonly exporting: ExportState;
  /** A Viewer may copy but not export. */
  readonly viewer: boolean;
  readonly onCopy: () => void;
  readonly onExport: () => void;
  readonly onDownload: () => void;
  readonly onRetry: () => void;
}

function CopyAction({ copy, onCopy }: Pick<CsvActionsProps, 'copy' | 'onCopy'>) {
  if (copy.kind === 'copied') {
    return (
      <p className="table-csv-action" data-done="">
        <span className="icon icon-check" aria-hidden="true" />
        <span role="status">{copiedText(copy.rows, copy.columns)}</span>
      </p>
    );
  }
  return (
    <button type="button" className="table-csv-action" onClick={onCopy}>
      <span className="icon icon-copy" aria-hidden="true" />
      {CSV_WORDS.copy}
    </button>
  );
}

function ExportAction({ exporting, viewer, onExport }: Pick<CsvActionsProps, 'exporting' | 'viewer' | 'onExport'>) {
  const noteId = useId();
  if (exporting.kind === 'exporting') {
    return (
      <p className="table-csv-action" data-busy="">
        <span className="table-csv-spinner" aria-hidden="true" />
        <span role="status">{exportingText(exporting.rows)}</span>
      </p>
    );
  }
  return (
    <>
      <button type="button" className="table-csv-action" disabled={viewer} aria-describedby={viewer ? noteId : undefined} onClick={onExport}>
        <span className="icon icon-download" aria-hidden="true" />
        {CSV_WORDS.export}
      </button>
      {viewer ? (
        <p id={noteId} className="table-csv-note">
          {CSV_WORDS.viewer}
        </p>
      ) : null}
    </>
  );
}

function ExportMessage({ exporting, onDownload, onRetry }: Pick<CsvActionsProps, 'exporting' | 'onDownload' | 'onRetry'>) {
  switch (exporting.kind) {
    case 'ready':
      return (
        <div className="table-csv-message" data-tone="success">
          <p>{readyText(exporting.rows, exporting.loaded)}</p>
          <button type="button" className="table-csv-link" onClick={onDownload}>
            {CSV_WORDS.download}
          </button>
        </div>
      );
    case 'refused':
      return (
        <div className="table-csv-message" data-tone="caution" role="alert">
          <p>{exporting.sentence}</p>
        </div>
      );
    case 'failed':
      return (
        <div className="table-csv-message" data-tone="failure" role="alert">
          <p>{CSV_WORDS.failed}</p>
          <button type="button" className="table-csv-link" onClick={onRetry}>
            {CSV_WORDS.tryAgain}
          </button>
        </div>
      );
    case 'idle':
    case 'exporting':
      return null;
    default: {
      const unreachable: never = exporting;
      return unreachable;
    }
  }
}

/** The copy and export actions of the Columns menu, each message directly under the action that caused it (T8). */
export function CsvActions(props: CsvActionsProps) {
  return (
    <div className="table-csv-actions">
      <CopyAction copy={props.copy} onCopy={props.onCopy} />
      {props.copy.kind === 'refused' ? (
        <div className="table-csv-message" data-tone="failure" data-after="copy" role="alert">
          <p>{CSV_WORDS.copyRefused}</p>
        </div>
      ) : null}
      <ExportAction exporting={props.exporting} viewer={props.viewer} onExport={props.onExport} />
      <ExportMessage exporting={props.exporting} onDownload={props.onDownload} onRetry={props.onRetry} />
    </div>
  );
}
