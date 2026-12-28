import { investigationTitleSchema, MAX_TITLE_LENGTH, type Investigation } from '@neburyx/contracts';
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { KEY_SCOPE_ATTRIBUTE } from '../workspace/key-binding-handler.js';
import { useClientState } from '../state/context.js';
import { DIALOG_BEHIND_ATTRIBUTE } from './dialog-behind.js';
import { useStoreSelector } from '../state/store.js';
import { CANCEL, NAME_HINT, NAME_LABEL, RELOAD, RENAME, RENAME_DISABLED, RENAME_TITLE, RENAMING, TITLE_EMPTY, TITLE_INVALID, TITLE_TOO_LONG } from './copy.js';
import { begin, observe, refreshRecord, type Observed, type Ticket } from './refresh-record.js';
import { isReadOnlyRefusal, messageOf } from './status-flow.js';
import { UiIcon } from '../shell/ui-icon.js';
import { Coverable } from '../access/cover.js';

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select, textarea, [tabindex]:not([tabindex="-1"])';

/** Why a title cannot be sent, in words, or `undefined` when it can. The test is the one the server applies. */
export function titleProblemOf(title: string): string | undefined {
  if (investigationTitleSchema.safeParse(title).success) return undefined;
  if (title.trim().length === 0) return TITLE_EMPTY;
  return Array.from(title).length > MAX_TITLE_LENGTH ? TITLE_TOO_LONG : TITLE_INVALID;
}

type Outcome = { readonly kind: 'none' } | { readonly kind: 'failed'; readonly failure: ApiFailure };

interface RenameTarget {
  readonly id: string;
  readonly title: string;
  readonly version: number;
  readonly readOnly: boolean;
}

export interface RenameDialogViewProps {
  readonly client: ApiClient;
  /** The investigation as the caller holds it now: a change of its title or version while the dialog is open (a reload) is taken from here. */
  readonly target: RenameTarget;
  /** Called with what the server answered and the place of the request in the order requests were sent, so the caller can merge the answer into the record it holds. */
  readonly onRenamed: (renamed: Investigation, ticket: Ticket) => void;
  /** Takes the place of a request about the investigation in the order requests are sent; called as the rename is sent. */
  readonly begin: () => Ticket;
  /** Reads the investigation again and tells the caller what it holds: `failed` when that could not be done, `superseded` when the investigation shown is no longer the one and the dialog is left as it is. */
  readonly refresh: () => Promise<Observed>;
  /** Called when a rename is refused because the investigation is closed or archived, after the caller's copy was refreshed. */
  readonly onReadOnlyRefusal: () => void;
  readonly onClose: () => void;
  /** Keeps what is typed where the dialog can be taken down under it, so the next one starts with it. */
  readonly draft?: { readonly value: string | undefined; readonly keep: (value: string | undefined) => void; readonly saved: (title: string) => void };
}

/** The "Rename investigation" dialog of the investigation on screen. */
export function RenameDialog({ client, onClose }: { readonly client: ApiClient; readonly onClose: () => void }) {
  const state = useClientState();
  const record = useStoreSelector(state.investigation, (held) => held.record);
  const investigationId = useStoreSelector(state.investigation, (held) => held.id);
  if (record === null || investigationId === null) return null;
  return (
    <RenameDialogView
      client={client}
      target={{ id: investigationId, title: record.title, version: record.version, readOnly: record.readOnly }}
      onRenamed={(renamed, ticket) => void observe(state, ticket, investigationId, renamed)}
      begin={() => begin(state)}
      refresh={() => refreshRecord(client, state, investigationId)}
      onReadOnlyRefusal={() => void refreshRecord(client, state, investigationId)}
      onClose={onClose}
    />
  );
}

/** One name, validated as the server does, with the server's own message when the change is refused. */
export function RenameDialogView({ client, target, onRenamed, begin: beginRequest, refresh, onReadOnlyRefusal, onClose, draft }: RenameDialogViewProps) {
  const record = target;
  const investigationId = target.id;
  const [title, setTitle] = useState(draft?.value ?? record.title);
  const close = (): void => {
    draft?.keep(undefined);
    onClose();
  };
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'none' });
  const dialog = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const hintId = useId();
  const problemId = useId();
  const problem = titleProblemOf(title);
  const changed = title !== record.title;
  const canSend = problem === undefined && changed && !sending && !record.readOnly;

  useEffect(() => {
    const behind = document.querySelectorAll(`[${KEY_SCOPE_ATTRIBUTE}="workspace"], [${DIALOG_BEHIND_ATTRIBUTE}]`);
    for (const element of behind) element.setAttribute('inert', '');
    input.current?.focus();
    input.current?.select();
    return () => {
      for (const element of behind) element.removeAttribute('inert');
    };
  }, []);

  const send = async (): Promise<void> => {
    if (!canSend) return;
    setSending(true);
    setOutcome({ kind: 'none' });
    const ticket = beginRequest();
    const result = await client.renameInvestigation(investigationId, title, record.version);
    setSending(false);
    if (result.ok) {
      onRenamed(result.value.investigation, ticket);
      // a title typed since, in a dialog that took this one's place, stays
      draft?.saved(title);
      onClose();
      return;
    }
    if (isReadOnlyRefusal(result.failure)) onReadOnlyRefusal();
    setOutcome({ kind: 'failed', failure: result.failure });
  };

  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    void send();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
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

  const failure = outcome.kind === 'failed' ? outcome.failure : undefined;
  const readOnly = failure !== undefined && isReadOnlyRefusal(failure);
  const reload = failure !== undefined && failure.code === 'CONFLICT' && !readOnly;
  const failureText = failure === undefined ? undefined : readOnly ? RENAME_DISABLED : messageOf(failure);
  const shownProblem = changed || title.length === 0 ? problem : undefined;

  return createPortal(
    <div className="sheet-scrim rename-scrim">
      <div ref={dialog} className="sheet rename-dialog" role="dialog" aria-modal="true" aria-labelledby={headingId} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className="rename-title">
          <h2 id={headingId} className="sheet-heading">
            {RENAME_TITLE}
          </h2>
          <button type="button" className="sheet-close" aria-label="Close" onClick={close}>
            <UiIcon name="close" />
          </button>
        </div>
        <Coverable>
          <form className="rename-form" onSubmit={onSubmit}>
            <label htmlFor={`${headingId}-name`}>{NAME_LABEL}</label>
            <input
              ref={input}
              id={`${headingId}-name`}
              type="text"
              value={title}
              readOnly={sending}
              aria-describedby={`${hintId}${shownProblem === undefined ? '' : ` ${problemId}`}`}
              aria-invalid={shownProblem === undefined ? undefined : true}
              onChange={(event) => {
                setTitle(event.target.value);
                draft?.keep(event.target.value === record.title ? undefined : event.target.value);
                setOutcome({ kind: 'none' });
              }}
            />
            <p id={hintId} className="rename-hint">
              {NAME_HINT}
            </p>
            {shownProblem === undefined ? null : (
              <p id={problemId} className="rename-problem">
                {shownProblem}
              </p>
            )}
            {failureText === undefined ? null : (
              <p role="alert" className="rename-problem">
                {failureText}
                {reload ? (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        void refresh().then((observed) => {
                          if (observed !== 'superseded') setOutcome(observed === 'failed' ? { kind: 'failed', failure: { code: 'NETWORK_UNAVAILABLE' } } : { kind: 'none' });
                        });
                      }}
                    >
                      {RELOAD}
                    </button>
                  </>
                ) : null}
              </p>
            )}
            <div className="rename-actions">
              <button type="button" className="secondary" onClick={close}>
                {CANCEL}
              </button>
              <button type="submit" className="primary" disabled={!canSend}>
                {sending ? RENAMING : RENAME}
              </button>
            </div>
          </form>
        </Coverable>
      </div>
    </div>,
    document.body,
  );
}
