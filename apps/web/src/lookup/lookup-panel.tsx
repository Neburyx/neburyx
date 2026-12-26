import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { LOOKUP_MAX_STRING_CHARACTERS, type LookupSendResponse } from '@neburyx/contracts';
import { UiIcon } from '../shell/ui-icon.js';
import { cutAt, itemHeading, itemsLabel, OUTCOME_NOTICES, PANEL_COPY, type NoticeText } from './copy.js';
import { bytesText, durationText } from './format-limit.js';
import { ClearedLine, HeldUnavailable, clearedLine } from '../access/held-notice.js';
import type { PanelState } from './lookup-flow.js';

type Item = NonNullable<LookupSendResponse['items']>[number];

/** The time of a moment as `HH:mm UTC`; what is not a moment is shown as it came. */
function utcTime(moment: string): string {
  const at = new Date(moment);
  return Number.isNaN(at.getTime()) ? moment : `${at.toISOString().slice(11, 16)} UTC`;
}

interface Entry {
  readonly label: string;
  readonly value: string;
  readonly nested: { readonly indent: number; readonly text: string }[];
}

/** A nested row as one line of text, key and value joined as the host's own flat form joins them. */
const nestedText = (row: Item['rows'][number]): string => (row.label === '' ? row.value : row.value === '' ? `${row.label}:` : `${row.label}: ${row.value}`);

/** The rows of an item as the frame draws them: a top-level key and its value in two columns, and what is nested under it as its own lines in the value column. The host sends each key and value apart, so nothing here splits a text. */
function entriesOf(rows: Item['rows']): Entry[] {
  const entries: Entry[] = [];
  for (const row of rows) {
    const last = entries[entries.length - 1];
    if (row.indent > 0 && last !== undefined) last.nested.push({ indent: row.indent - 1, text: nestedText(row) });
    else entries.push({ label: row.label, value: row.value, nested: [] });
  }
  return entries;
}

function ItemBlock({ item, checked }: { readonly item: Item; readonly checked: boolean }) {
  const heading = itemHeading(item.number, checked ? undefined : item.of);
  return (
    <section className="lookup-item" aria-label={heading}>
      <header className="lookup-item-head">
        <h3 className="lookup-item-title">{heading}</h3>
        <span className="lookup-marker">{PANEL_COPY.outsideMaterial}</span>
      </header>
      <dl className="lookup-rows">
        {entriesOf(item.rows).map((entry, index) => (
          <div key={index} className="lookup-row">
            <dt>{entry.label}</dt>
            <dd>
              {entry.value === '' ? null : <span className="lookup-line">{entry.value}</span>}
              {entry.nested.map((line, at) => (
                <span key={at} className="lookup-line" style={{ '--lookup-indent': line.indent } as React.CSSProperties}>
                  {line.text}
                </span>
              ))}
            </dd>
          </div>
        ))}
      </dl>
      {item.truncated.length === 0 ? null : (
        <p className="lookup-cut">
          <span className="lookup-chip">{PANEL_COPY.truncated}</span> {cutAt(LOOKUP_MAX_STRING_CHARACTERS)}
        </p>
      )}
    </section>
  );
}

function Notice({ notice }: { readonly notice: NoticeText }) {
  return (
    <div className={`lookup-notice lookup-notice-${notice.tone}`} role="status">
      <p className="lookup-notice-title">{notice.title}</p>
      {notice.text === '' ? null : <p>{notice.text}</p>}
    </div>
  );
}

/** What an outcome that holds no text says; the figures are the response's. */
function noticeOf(state: PanelState): NoticeText {
  const { outcome } = state;
  // a dropped result has its own line in place of the body
  if (outcome.kind === 'cleared') return OUTCOME_NOTICES.unavailable;
  if (outcome.kind === 'unconfirmed') return OUTCOME_NOTICES.unconfirmed;
  if (outcome.kind === 'withheld') return OUTCOME_NOTICES.withheld[outcome.dispatched];
  if (outcome.kind === 'cancelled-unknown') return OUTCOME_NOTICES.cancelledUnknown;
  if (outcome.kind === 'no-answer') return OUTCOME_NOTICES.notComplete;
  const { answer } = outcome;
  if (answer.outcome === 'not-found') return OUTCOME_NOTICES.notFound(answer.destination.host);
  if (answer.outcome === 'timed-out' && answer.timeoutMs !== undefined) return OUTCOME_NOTICES.timedOut(durationText(answer.timeoutMs));
  if (answer.outcome === 'too-large' && answer.maxResultBytes !== undefined) return OUTCOME_NOTICES.tooLarge(bytesText(answer.maxResultBytes));
  if (answer.outcome === 'cancelled') return answer.dispatched === 'yes' ? OUTCOME_NOTICES.cancelled : answer.dispatched === 'no' ? OUTCOME_NOTICES.cancelledBefore : OUTCOME_NOTICES.cancelledUnknown;
  return OUTCOME_NOTICES.unavailable;
}

interface Props {
  readonly state: PanelState;
  readonly onClose: () => void;
  /** Set while the result is kept and may not be offered: asks for the person's record again. */
  readonly onRetry?: (() => void) | undefined;
  /** Given where the result is kept and may not be drawn yet: what stands in its place. */
  readonly instead?: ReactNode;
  /** Shown again where a type is restricted: no figure of what was returned. */
  readonly checked?: boolean;
}

export function LookupPanel({ state, onClose, onRetry, instead, checked = false }: Props) {
  const close = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const closing = useRef(onClose);
  closing.current = onClose;
  useEffect(() => {
    // the resize handle and the toggle of the panel's frame are beside the content, so Escape from them is caught on the frame
    const frame = root.current?.closest('.panel-frame') ?? root.current;
    const onEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || !(event.target instanceof Node) || frame?.contains(event.target) !== true) return;
      event.stopPropagation();
      closing.current();
    };
    document.addEventListener('keydown', onEscape, true);
    return () => document.removeEventListener('keydown', onEscape, true);
  }, []);
  useEffect(() => {
    close.current?.focus();
    // the panel covers the inspector, so the inspector's controls are out of reach of Tab and of readers while it is open
    // the frame holds the resize handle and the collapse toggle as well as the panel, so the whole frame is made unreachable
    const inspector = document.querySelector('[data-panel="inspector"]');
    const covered = inspector?.closest('.panel-frame') ?? inspector;
    covered?.setAttribute('inert', '');
    return () => {
      covered?.removeAttribute('inert');
      const back = state.returnTo;
      queueMicrotask(() => {
        if (back?.isConnected === true && (document.activeElement === document.body || document.activeElement === null)) back.focus();
      });
    };
    // the panel of one result: a new result is a new panel
  }, []);
  const { outcome } = state;
  const answer = outcome.kind === 'answer' ? outcome.answer : undefined;
  const items = answer?.outcome === 'found' ? answer.items : undefined;
  // the Sent row is only for a request the host says had left; every other outcome says only what was confirmed
  const confirmedRow = (outcome.kind === 'withheld' && outcome.dispatched !== 'yes') || outcome.kind === 'no-answer' || outcome.kind === 'cancelled-unknown' || answer?.outcome === 'unavailable' || (answer !== undefined && answer.dispatched !== 'yes');
  const moment = utcTime(answer?.retrievedAt ?? state.confirmedAt);
  return (
    <div ref={root} className="lookup-panel" role="region" aria-label={PANEL_COPY.title}>
      <header className="lookup-panel-head">
        <div>
          <h2 className="lookup-panel-title">{PANEL_COPY.title}</h2>
          {state.subject === undefined || onRetry !== undefined || instead !== undefined ? null : <p className="lookup-panel-subject">{state.subject}</p>}
        </div>
        <button type="button" className="sheet-close" aria-label={PANEL_COPY.close} onClick={onClose}>
          <UiIcon name="close-large" />
        </button>
      </header>
      <div className="lookup-panel-body">
        {outcome.kind === 'cleared' ? (
          <ClearedLine text={clearedLine(outcome.why)} />
        ) : onRetry !== undefined ? (
          <HeldUnavailable onRetry={onRetry} />
        ) : instead !== undefined ? (
          instead
        ) : (
          <>
        {items === undefined ? null : (
          <div className="lookup-banner">
            <p className="lookup-banner-chips">
              <span className="lookup-marker">{PANEL_COPY.outsideMaterial}</span>
              <span className="lookup-untrusted">{PANEL_COPY.untrusted}</span>
            </p>
            <p>{PANEL_COPY.bannerText}</p>
          </div>
        )}
        <dl className="lookup-source">
          <div>
            <dt>{PANEL_COPY.from}</dt>
            <dd>
              <code className="lookup-chip lookup-host">{state.destination.host}</code>{' '}
              {outcome.kind === 'unconfirmed' ? `${moment} · ${PANEL_COPY.unconfirmed.toLowerCase()}` : checked || answer === undefined || (answer.outcome !== 'found' && answer.outcome !== 'not-found') ? moment : `${moment} · ${bytesText(answer.sizeBytes)}`}
            </dd>
          </div>
          <div>
            <dt>{confirmedRow ? PANEL_COPY.confirmed : PANEL_COPY.sent}</dt>
            <dd>{confirmedRow ? `${state.parameterNames.join(', ')} · ${utcTime(state.confirmedAt)}` : `${state.parameterNames.join(', ')} · confirmed ${utcTime(state.confirmedAt)}`}</dd>
          </div>
        </dl>
        {outcome.kind === 'unconfirmed' ? <span className="lookup-marker lookup-unconfirmed">{PANEL_COPY.unconfirmed}</span> : null}
        {items === undefined ? (
          <Notice notice={noticeOf(state)} />
        ) : (
          <>
            <p className="lookup-label">{checked ? PANEL_COPY.returnedLabel : itemsLabel(items.length)}</p>
            {items.map((item) => (
              <ItemBlock key={item.number} item={item} checked={checked} />
            ))}
            <p className="lookup-label">{PANEL_COPY.notFollowed}</p>
          </>
        )}
          </>
        )}
      </div>
      <footer className="lookup-panel-foot">
        {outcome.kind === 'cleared' ? null : <p className="lookup-label">{PANEL_COPY.footer}</p>}
        <button ref={close} type="button" className="lookup-close" onClick={onClose}>
          {PANEL_COPY.close}
        </button>
      </footer>
    </div>
  );
}
