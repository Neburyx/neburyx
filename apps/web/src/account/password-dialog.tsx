import { changePasswordRequestSchema } from '@neburyx/contracts';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useApiClient } from '../api/client-context.js';
import type { ApiFailure } from '../api/client.js';
import { INVITE_COPY } from '../invite/copy.js';
import { sessionChannel } from '../session/session-channel.js';
import { AuthFailure, AuthField } from '../sign-in/auth-page.js';
import { CodeBoxes, NO_DIGITS } from '../sign-in/code-boxes.js';
import { SIGN_IN_COPY } from '../sign-in/copy.js';
import { Dialog } from '../views/dialog.js';
import { ACCOUNT_COPY } from './copy.js';

type Field = 'current' | 'code' | 'next' | 'repeat';
type Errors = Partial<Record<Field, string>>;

const FIELD_ORDER: readonly Field[] = ['current', 'code', 'next', 'repeat'];
const CURRENT_FIELD = 'input[name="current-password"]';
const FIELD_INPUTS: Readonly<Record<Field, string>> = { current: CURRENT_FIELD, code: '.auth-code-boxes input', next: 'input[name="new-password"]', repeat: 'input[name="repeat-password"]' };

/** The line a refusal puts under a field, by the reason the server gives. */
const FIELD_REFUSALS: Readonly<Record<string, readonly [Field, string]>> = {
  'password-not-correct': ['current', ACCOUNT_COPY.currentNotCorrect],
  'code-not-correct': ['code', INVITE_COPY.codeNotCorrect],
  'password-too-short': ['next', INVITE_COPY.passwordTooShort],
  'password-too-long': ['next', INVITE_COPY.passwordTooLong],
  'password-too-common': ['next', INVITE_COPY.passwordTooCommon],
};

/** The line above the fields for a refusal that asks the person to wait; any other answer says that sign-in is unavailable. */
const WAITS: Readonly<Record<string, string>> = { locked: ACCOUNT_COPY.locked, throttled: ACCOUNT_COPY.throttled };

const reasonOf = (failure: ApiFailure): string | undefined => ('details' in failure ? failure.details?.reason : undefined);

/** What is wrong with what was typed before anything is sent. */
function problemsOf(current: string, digits: readonly string[], next: string, repeat: string): Errors {
  return {
    // a password longer than any that can be set is not this person's, and the server would refuse its shape without saying so
    ...(current === '' ? { current: SIGN_IN_COPY.missingPassword } : changePasswordRequestSchema.shape.currentPassword.safeParse(current).success ? {} : { current: ACCOUNT_COPY.currentNotCorrect }),
    ...(digits.includes('') ? { code: SIGN_IN_COPY.missingCode } : {}),
    ...(next === repeat ? {} : { repeat: INVITE_COPY.passwordsDiffer }),
  };
}

/** Changes the password of the person signed in. What is typed is held here only, and goes with the dialog. */
export function PasswordDialog({ principalId, onClose }: { readonly principalId: string; readonly onClose: () => void }) {
  const client = useApiClient();
  const [current, setCurrent] = useState('');
  const [digits, setDigits] = useState(NO_DIGITS);
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const sending = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const introId = useId();

  useEffect(() => {
    const first = FIELD_ORDER.find((field) => errors[field] !== undefined);
    if (first !== undefined) form.current?.querySelector<HTMLInputElement>(FIELD_INPUTS[first])?.focus();
  }, [errors]);
  useEffect(() => {
    if (done) close.current?.focus();
  }, [done]);

  const send = async (): Promise<void> => {
    sending.current = true;
    setBusy(true);
    const result = await client.changePassword({ currentPassword: current, code: digits.join(''), newPassword: next });
    sending.current = false;
    setBusy(false);
    if (result.ok) {
      setCurrent('');
      setDigits(NO_DIGITS);
      setNext('');
      setRepeat('');
      setDone(true);
      sessionChannel().tell({ kind: 'renewed', principalId });
      return;
    }
    const reason = reasonOf(result.failure);
    const refusal = reason === undefined ? undefined : FIELD_REFUSALS[reason];
    setDigits(NO_DIGITS);
    if (refusal !== undefined) return setErrors({ [refusal[0]]: refusal[1] });
    // a session that has ended is told by the watch over it, which leaves this page
    setFailure((reason === undefined ? undefined : WAITS[reason]) ?? SIGN_IN_COPY.unavailable);
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (sending.current) return;
    setFailure(undefined);
    const problems = problemsOf(current, digits, next, repeat);
    if (Object.keys(problems).length > 0) {
      setDigits(NO_DIGITS);
      return setErrors(problems);
    }
    setErrors({});
    void send();
  };

  // while the change is on its way the dialog stays, so that what became of it is said
  const dismiss = busy ? undefined : onClose;

  return (
    <Dialog title={done ? ACCOUNT_COPY.doneTitle : ACCOUNT_COPY.title} onClose={dismiss} initialFocus={CURRENT_FIELD} className="password-dialog">
      {() =>
        done ? (
          <>
            <p className="password-intro" role="status">
              {ACCOUNT_COPY.done}
            </p>
            <div className="password-actions">
              <button ref={close} type="button" className="secondary" onClick={onClose}>
                {ACCOUNT_COPY.close}
              </button>
            </div>
          </>
        ) : (
          <form ref={form} className="auth-form password-form" onSubmit={submit} noValidate>
            <p className="password-intro" id={introId}>
              {ACCOUNT_COPY.intro}
            </p>
            <AuthFailure text={failure} />
            <AuthField label={ACCOUNT_COPY.current} error={errors.current} type="password" name="current-password" required autoComplete="current-password" placeholder={ACCOUNT_COPY.currentPlaceholder} value={current} onChange={(event) => setCurrent(event.target.value)} />
            <CodeBoxes label={ACCOUNT_COPY.code} digits={digits} onChange={setDigits} incomplete={false} error={errors.code} describedBy={introId} focusFirst={false} />
            <AuthField label={ACCOUNT_COPY.next} error={errors.next} type="password" name="new-password" required autoComplete="new-password" placeholder={ACCOUNT_COPY.nextPlaceholder} value={next} onChange={(event) => setNext(event.target.value)} />
            <AuthField label={ACCOUNT_COPY.repeat} error={errors.repeat} type="password" name="repeat-password" required autoComplete="new-password" value={repeat} onChange={(event) => setRepeat(event.target.value)} />
            <div className="password-actions">
              <button type="button" className="secondary" disabled={busy} onClick={onClose}>
                {ACCOUNT_COPY.cancel}
              </button>
              <button type="submit" className="primary" aria-busy={busy}>
                {ACCOUNT_COPY.change}
              </button>
            </div>
          </form>
        )
      }
    </Dialog>
  );
}
