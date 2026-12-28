import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { ApiClient } from '../api/client.js';
import { DIALOG_BEHIND_ATTRIBUTE } from '../lifecycle/dialog-behind.js';
import { UiIcon } from '../shell/ui-icon.js';
import { KEY_SCOPE_ATTRIBUTE } from '../workspace/key-binding-handler.js';
import { expiredNotice, LOOKUP_COPY, NOTICES, sendLabel, type NoticeText } from './copy.js';
import type { LookupAccess } from './lookup-access.js';
import { HeldUnavailable, clearedLine } from '../access/held-notice.js';
import { useIsListed, type LookupList } from '../access/lookup-held.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { elapsedText, namesFor, rowsOf, type PanelState, type Step } from './lookup-flow.js';
import type { DialogOpening } from './lookup-store.js';
import { useLookupFlow } from './use-lookup-flow.js';
import type { LookupDestination } from '@neburyx/contracts';
import { AfterQuiet, WaitingLine } from '../waiting.js';
import { Coverable } from '../access/cover.js';

/** A group of radios is one stop of Tab: the checked one. */
const FOCUSABLE = 'button:not(:disabled):not([tabindex="-1"]), input:not(:disabled):not([type="radio"]), input[type="radio"]:checked:not(:disabled)';

function noticeOf(step: Step): NoticeText | undefined {
  switch (step.kind) {
    case 'prepare-failed':
      return step.sentence === undefined ? NOTICES.prepareFailed : { ...NOTICES.prepareFailed, text: step.sentence };
    case 'nothing-to-send':
      return NOTICES.nothingToSend;
    case 'running':
      return NOTICES.running;
    case 'not-allowed':
      return NOTICES.notAllowed;
    case 'not-recorded':
      return NOTICES.notRecorded;
    case 'expired':
      return expiredNotice(step.minutes);
    case 'used':
      return NOTICES.used;
    case 'changed':
      return NOTICES.changed;
    case 'cleared':
      return { tone: NOTICES.changed.tone, title: '', text: clearedLine(step.why) };
    default:
      return undefined;
  }
}

/** The states that show only the notice: there is no payload to show or the request is over. */
const BARE: ReadonlySet<Step['kind']> = new Set(['prepare-failed', 'running', 'not-recorded', 'expired', 'used', 'changed', 'cleared', 'not-allowed']);

function DestinationLine({ destination }: { readonly destination: LookupDestination | { readonly label: string; readonly host: string } }) {
  return (
    <div className="lookup-destination">
      <span className="lookup-destination-label">{destination.label}</span>
      <code className="lookup-chip lookup-host">{destination.host}</code>
      <span className="lookup-chip lookup-operator">{LOOKUP_COPY.setByOperator}</span>
    </div>
  );
}

interface Props {
  readonly client: ApiClient;
  readonly request: DialogOpening;
  readonly destinations: readonly LookupDestination[];
  /** The read the destinations came from: none of them is drawn once the record gives other access. */
  readonly listedAs?: LookupList | undefined;
  readonly access: LookupAccess;
  readonly finish: (panel: PanelState | undefined) => void;
  readonly now?: () => number;
}

export function LookupDialog({ client, request, destinations, listedAs, access, finish, now = Date.now }: Props) {
  const listed = useIsListed(useClientStateWhenProvided(), listedAs);
  const flow = useLookupFlow({ client, request, destinations, access, finish, now });
  const { step, chosen } = flow;
  const dialog = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const introId = useId();
  const destinationId = useId();
  const [tick, setTick] = useState(0);
  const severalDestinations = destinations.length > 1;
  const prepared = flow.prepared;
  const label = prepared?.subject.label ?? request.subject.title;

  useEffect(() => {
    const behind = document.querySelectorAll(`[${KEY_SCOPE_ATTRIBUTE}="workspace"], [${DIALOG_BEHIND_ATTRIBUTE}]`);
    for (const element of behind) element.setAttribute('inert', '');
    (dialog.current?.querySelector<HTMLElement>('input[type="radio"]:checked') ?? dialog.current)?.focus();
    return () => {
      for (const element of behind) element.removeAttribute('inert');
      queueMicrotask(() => {
        if (request.returnTo?.isConnected === true) request.returnTo.focus();
      });
    };
  }, [request.returnTo]);

  useEffect(() => {
    // a control that goes (Send while it prepares, a Try again that is answered) must not leave the focus on the page behind
    if (dialog.current !== null && !dialog.current.contains(document.activeElement)) dialog.current.focus();
  }, [step.kind, chosen?.id]);

  useEffect(() => {
    if (step.kind !== 'sending') return undefined;
    const timer = setInterval(() => setTick((held) => held + 1), 1000);
    return () => clearInterval(timer);
  }, [step.kind]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      flow.cancel();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (first === undefined || last === undefined) return;
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const sending = step.kind === 'sending';
  // a role that stopped allowing lookups while a request is out leaves nothing of the lookup on screen but the way to close it
  const withdrawn = flow.lost && sending;
  const ended = flow.lost || step.kind === 'not-allowed' || step.kind === 'cleared' || flow.unchecked || flow.waiting;
  const notice = withdrawn ? NOTICES.notAllowedWhileSending : noticeOf(step);
  const bare = BARE.has(step.kind) || withdrawn || flow.unchecked || flow.waiting || !listed;
  const names = namesFor(chosen, request.ref.entityType);
  const rows = bare ? [] : rowsOf(names, prepared);
  const showsTable = !bare && (prepared !== undefined || names.length > 0);
  const someNotSent = step.kind === 'ready' && rows.some((row) => row.value === undefined);
  const lead = step.kind === 'preparing' ? LOOKUP_COPY.reading : sending ? LOOKUP_COPY.sendingLine : bare ? '' : LOOKUP_COPY.introRest;
  const closeLabel = withdrawn || step.kind === 'running' || step.kind === 'not-recorded' || step.kind === 'expired' || step.kind === 'used' || step.kind === 'changed' || step.kind === 'cleared' || step.kind === 'not-allowed' ? LOOKUP_COPY.close : LOOKUP_COPY.cancel;
  const elapsed = sending ? Math.max(0, Math.floor((now() - step.startedAt) / 1000)) : 0;
  void tick;
  const retries = step.kind === 'prepare-failed' ? LOOKUP_COPY.tryAgain : step.kind === 'expired' || step.kind === 'used' || step.kind === 'changed' || step.kind === 'cleared' ? LOOKUP_COPY.prepareAgain : undefined;

  return createPortal(
    <div className="sheet-scrim lookup-scrim" onMouseDown={(event) => event.target === event.currentTarget && !sending && flow.cancel()}>
      <div ref={dialog} className="sheet lookup-dialog" role="dialog" aria-modal="true" aria-labelledby={headingId} aria-describedby={ended ? destinationId : `${introId} ${destinationId}`} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className="lookup-title">
          <h2 id={headingId} className="sheet-heading">
            {LOOKUP_COPY.title}
          </h2>
          <button type="button" className="sheet-close" aria-label="Close" tabIndex={-1} onClick={flow.cancel}>
            <UiIcon name="close-large" />
          </button>
        </div>
        <Coverable>
          {ended ? null : (
            <p id={introId} className="lookup-intro">
              {`${label} · ${request.subject.kind}.${lead === '' ? '' : ` ${lead}`}`}
            </p>
          )}
          <div id={destinationId}>
            {bare ? null : severalDestinations && !sending ? (
              <fieldset className="lookup-chooser">
                <legend>{LOOKUP_COPY.chooserLabel}</legend>
                {destinations.map((destination) => (
                  <label key={destination.id} className={`lookup-choice${destination.id === chosen?.id ? ' lookup-choice-on' : ''}`}>
                    <input type="radio" name={`${headingId}-destination`} value={destination.id} checked={destination.id === chosen?.id} onChange={() => void flow.choose(destination.id)} />
                    <span className="lookup-destination-label">{destination.label}</span>
                    <code className="lookup-chip lookup-host">{destination.host}</code>
                    {destination.internalNetwork ? <span className="lookup-chip">{LOOKUP_COPY.internalNetwork}</span> : null}
                  </label>
                ))}
              </fieldset>
            ) : (
              <div className="lookup-block">
                <p className="lookup-label">{LOOKUP_COPY.destination}</p>
                {step.kind === 'preparing' ? <div className="lookup-skeleton lookup-skeleton-destination" aria-hidden="true" /> : <DestinationLine destination={prepared?.destination ?? chosen ?? { label: '', host: '' }} />}
              </div>
            )}
          </div>
          {severalDestinations && !bare && !sending ? <p className="lookup-note">{LOOKUP_COPY.chooserNote}</p> : null}
          {showsTable ? (
            <div className="lookup-block">
              <p className="lookup-label">{sending ? LOOKUP_COPY.sendingLabel : LOOKUP_COPY.exactlySent}</p>
              <table className="lookup-table">
                <thead>
                  <tr>
                    <th scope="col">{LOOKUP_COPY.field}</th>
                    <th scope="col">{LOOKUP_COPY.valueSent}</th>
                  </tr>
                </thead>
                <tbody>
                  {step.kind === 'preparing'
                    ? [0, 1, 2].map((at) => (
                        <tr key={at} aria-hidden="true">
                          <td>
                            <span className="lookup-skeleton lookup-skeleton-field" />
                          </td>
                          <td>
                            <span className="lookup-skeleton lookup-skeleton-value" />
                          </td>
                        </tr>
                      ))
                    : rows.map((row) => (
                        <tr key={row.parameter}>
                          <th scope="row">
                            <code>{row.parameter}</code>
                          </th>
                          <td className={row.value === undefined ? 'lookup-not-sent' : undefined}>{row.value ?? LOOKUP_COPY.notSent}</td>
                        </tr>
                      ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {step.kind === 'sending' && prepared !== undefined && !withdrawn ? (
            <div className="lookup-progress" role="status">
              <p className="lookup-progress-title">{`Sending to ${prepared.destination.host}…`}</p>
              <div className="lookup-bar" aria-hidden="true" />
              <p className="lookup-progress-wait">{`${LOOKUP_COPY.waiting} · ${elapsedText(elapsed)}`}</p>
            </div>
          ) : null}
          {notice === undefined ? null : (
            <div className={`lookup-notice lookup-notice-${notice.tone}`} role="alert">
              {notice.title === '' ? null : <p className="lookup-notice-title">{notice.title}</p>}
              <p>{notice.text}</p>
            </div>
          )}
          {flow.waiting ? (
            <AfterQuiet>
              <WaitingLine word={LOOKUP_COPY.reading} />
            </AfterQuiet>
          ) : null}
          {flow.unchecked ? <HeldUnavailable onRetry={flow.retry} /> : null}
          {someNotSent && !flow.unchecked ? <p className="lookup-note">{LOOKUP_COPY.someNotSent}</p> : null}
          {sending && !withdrawn ? <p className="lookup-note">{LOOKUP_COPY.cancelNote}</p> : bare ? null : LOOKUP_COPY.notes.map((note) => <p key={note} className="lookup-note">{note}</p>)}
          <div className="lookup-actions">
            <button type="button" className="secondary" onClick={flow.cancel}>
              {closeLabel}
            </button>
            {retries === undefined ? null : (
              <button type="button" className="primary" onClick={() => void flow.again()}>
                {retries}
              </button>
            )}
            {bare ? null : (
              <button type="button" className="primary" disabled={step.kind !== 'ready'} aria-busy={sending || step.kind === 'preparing'} onClick={() => void flow.send()}>
                {sending ? LOOKUP_COPY.sendingButton : step.kind === 'preparing' ? 'Send' : sendLabel(prepared?.destination.host ?? chosen?.host ?? '')}
              </button>
            )}
          </div>
        </Coverable>
      </div>
    </div>,
    document.body,
  );
}
