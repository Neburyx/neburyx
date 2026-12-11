import { PACK_CREATING, PACK_CREATING_TEXT } from './copy.js';

export interface PackNoticeContent {
  readonly tone: 'busy' | 'done' | 'warning' | 'error';
  readonly title: string;
  readonly body?: string;
  readonly rows?: readonly { readonly label: string; readonly text: string; readonly over: boolean }[];
  /** Whether the create button reads "Try again": the same request, or a new one after a refusal, goes out again. */
  readonly retry?: boolean;
}

export const CREATING_NOTICE: PackNoticeContent = { tone: 'busy', title: PACK_CREATING, body: PACK_CREATING_TEXT };

/** The coloured notice of a capture: its title, one line under it and, while it runs, a bar that shows no time and no percentage. */
export function PackNotice({ notice }: { readonly notice: PackNoticeContent }) {
  return (
    <div role="status" className="export-pack-notice" data-tone={notice.tone}>
      <p className="export-pack-notice-title">{notice.title}</p>
      {notice.body === undefined ? null : <p className="export-pack-notice-text">{notice.body}</p>}
      {notice.rows === undefined ? null : (
        <dl className="export-pack-rows">
          {notice.rows.map((row) => (
            <div key={row.label} data-over={row.over ? 'true' : undefined}>
              <dt>{row.label}</dt>
              <dd>{row.text}</dd>
            </div>
          ))}
        </dl>
      )}
      {notice.tone === 'busy' ? <div role="progressbar" aria-label={notice.title} className="export-pack-bar" /> : null}
    </div>
  );
}
