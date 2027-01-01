import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { adminInviteRequestSchema, type AdminInviteCreated } from '@neburyx/contracts';
import type { ApiFailure } from '../api/client.js';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { messageOf } from '../lifecycle/status-flow.js';
import { useShellData } from '../shell/shell-data.js';
import { formatUtcUnzoned } from '../sources/health-facts.js';
import { Dialog } from '../views/dialog.js';
import { CopyButton } from '../workspace/copy-button.js';
import { COPY_BY_HAND, FIELD_PROBLEMS, INVITE_COPY, MAYBE_INVITED, linkWarning, sendIt } from './invites-copy.js';
import { roleName } from './users-copy.js';
import './invite-user.css';

const ROLES = ['administrator', 'investigator', 'viewer'] as const;
/** The answers that say no invite was stored; after any other failure one may have been. */
const NOTHING_STORED: ReadonlySet<ApiFailure['code']> = new Set<ApiFailure['code']>(['INVALID_REQUEST', 'CONFLICT', 'NOT_FOUND', 'AUDIT_UNAVAILABLE', 'RATE_LIMITED']);
// the answer is checked again after the commit, so this one conflict may follow a stored invite
const nothingStored = (failure: ApiFailure): boolean => NOTHING_STORED.has(failure.code) && !('details' in failure && failure.details?.reason === 'read-access-changed');
const UNEXPECTED = { ok: false, failure: { code: 'UNEXPECTED_FAILURE' } } as const;
const EMPTY = { name: '', email: '', signInName: '', role: 'investigator' };

type Field = keyof typeof FIELD_PROBLEMS;

/** 31 Oct 2026 10:30 */
export const moment = (at: string): string => {
  const [date, time] = formatUtcUnzoned(Date.parse(at)).split(', ');
  return `${date} ${time?.slice(0, 5)}`;
};

/** A link that is shown here and nowhere again, with Copy and what whoever holds it can do. */
export function LinkOnce({ name, value, warning, recorded, done, onDone }: { readonly name: string; readonly value: string; readonly warning: string; readonly recorded: string; readonly done: string; readonly onDone: () => void }) {
  const [byHand, setByHand] = useState(false);
  const link = useRef<HTMLInputElement>(null);
  // the form that had the focus is gone
  useEffect(() => link.current?.focus(), []);
  return (
    <div className="view-form">
      <p className="view-scope">{sendIt(name)}</p>
      <div className="invite-link">
        <input ref={link} type="text" readOnly aria-label={INVITE_COPY.link} value={value} onFocus={(event) => {
          // selected from the end to the start, so that the box shows where the link begins
          event.target.setSelectionRange(0, event.target.value.length, 'backward');
          event.target.scrollLeft = 0;
        }} />
        <CopyButton label={INVITE_COPY.copyLabel} text={value} caption={INVITE_COPY.copy} onRefused={() => setByHand(true)} />
      </div>
      {byHand ? <p className="view-hint">{COPY_BY_HAND}</p> : null}
      <p className="invite-warning">{warning}</p>
      <p className="view-hint">{recorded}</p>
      <div className="rename-actions">
        <button type="button" className="primary" onClick={onDone}>
          {done}
        </button>
      </div>
    </div>
  );
}

/** The dialog that makes one invite and shows its link: the answer is held here alone, so closing it is the end of the link. */
export function InviteUserDialog({ onClose, onCreated }: { readonly onClose: () => void; readonly onCreated: () => void }) {
  const client = useApiClient();
  const { refuseAdminRead } = useShellData();
  const [fields, setFields] = useState(EMPTY);
  const [problem, setProblem] = useState<Field>();
  const [failure, setFailure] = useState<ApiFailure>();
  const [sending, setSending] = useState(false);
  const [created, setCreated] = useState<{ readonly name: string; readonly invite: AdminInviteCreated }>();
  const id = useId();

  const send = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (sending) return;
    setFailure(undefined);
    const parsed = adminInviteRequestSchema.safeParse(fields);
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.path[0] as Field);
      return;
    }
    setProblem(undefined);
    setSending(true);
    const result = await boundedRead((own) => client.postAdminInvite(parsed.data, own)).catch(() => UNEXPECTED);
    setSending(false);
    if (result.ok) {
      setCreated({ name: parsed.data.name, invite: result.value });
      onCreated();
      return;
    }
    if (result.failure.code === 'ACCESS_DENIED' || result.failure.code === 'UNAUTHENTICATED') refuseAdminRead?.(result.failure);
    else setFailure(result.failure);
  };

  const field = (key: Exclude<Field, 'role'>, type: 'text' | 'email') => (
    <div className="view-field">
      <label htmlFor={`${id}-${key}`}>{INVITE_COPY[key]}</label>
      <input
        id={`${id}-${key}`}
        type={type}
        autoComplete="off"
        spellCheck={false}
        value={fields[key]}
        readOnly={sending}
        aria-invalid={problem === key ? true : undefined}
        aria-describedby={problem === key ? `${id}-problem` : undefined}
        onChange={(event) => setFields({ ...fields, [key]: event.target.value })}
      />
      {problem === key ? (
        <p id={`${id}-problem`} role="alert" className="view-error">
          {FIELD_PROBLEMS[key]}
        </p>
      ) : null}
    </div>
  );

  return (
    <Dialog title={created === undefined ? INVITE_COPY.title : INVITE_COPY.createdTitle} onClose={sending ? undefined : onClose} closeOnEscape={created === undefined} className={created === undefined ? 'invite-dialog invite-form-dialog' : 'invite-dialog'}>
      {() =>
        created === undefined ? (
          <form className="view-form" noValidate onSubmit={(event) => void send(event)}>
            <p className="view-scope">{INVITE_COPY.intro}</p>
            {field('name', 'text')}
            {field('email', 'email')}
            {field('signInName', 'text')}
            <div className="view-field">
              <label htmlFor={`${id}-role`}>{INVITE_COPY.role}</label>
              <select className="select-control" id={`${id}-role`} value={fields.role} disabled={sending} onChange={(event) => setFields({ ...fields, role: event.target.value })}>
                {ROLES.map((role) => (
                  <option key={role} value={role}>
                    {roleName(role)}
                  </option>
                ))}
              </select>
            </div>
            <p className="view-hint">{INVITE_COPY.unique}</p>
            {failure === undefined ? null : (
              <p role="alert" className="view-error">
                {nothingStored(failure) ? messageOf(failure) : MAYBE_INVITED}
              </p>
            )}
            <div className="rename-actions">
              <button type="button" className="secondary" disabled={sending} onClick={onClose}>
                {INVITE_COPY.cancel}
              </button>
              <button type="submit" className="primary" aria-busy={sending ? true : undefined} disabled={sending}>
                {sending ? INVITE_COPY.creating : INVITE_COPY.create}
              </button>
            </div>
          </form>
        ) : (
          <LinkOnce name={created.name} value={created.invite.link} warning={linkWarning(moment(created.invite.expiresAt))} recorded={INVITE_COPY.recorded} done={INVITE_COPY.done} onDone={onClose} />
        )
      }
    </Dialog>
  );
}
