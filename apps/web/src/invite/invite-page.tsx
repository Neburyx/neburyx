import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { OpenedInvite, OpenedLink } from '@neburyx/contracts';
import { groupedKey, PASSWORD_PROBLEMS } from '../account-link/copy.js';
import { QrCode } from '../account-link/qr-code.js';
import { useAccountLink } from '../account-link/use-account-link.js';
import { AuthFailure, AuthField, AuthNotice, AuthPage, SyntheticBadge } from '../sign-in/auth-page.js';
import { CodeBoxes, NO_DIGITS } from '../sign-in/code-boxes.js';
import { SIGN_IN_COPY } from '../sign-in/copy.js';
import { INVITE_COPY } from './copy.js';

interface Errors {
  readonly password?: string;
  readonly repeat?: string;
  readonly code?: string;
}

const invitationOf = (opened: OpenedLink): OpenedInvite | undefined => (opened.purpose === 'invite' ? opened : undefined);

/** The page an invite link opens. The token, the key, the ticket and what is typed are held only here, and dropped when the link is finished or dead. */
export function InvitePage({ load = (to) => window.location.assign(to) }: { /** Loads the application afresh, so nothing of this page stays. */ readonly load?: (to: string) => void }) {
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [digits, setDigits] = useState(NO_DIGITS);
  const [incomplete, setIncomplete] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const form = useRef<HTMLFormElement>(null);
  const passwordBox = useRef<HTMLInputElement>(null);
  const signIn = useRef<HTMLButtonElement>(null);
  const ids = { rule: useId(), notice: useId(), confirm: useId() };

  const forget = useCallback(() => {
    setPassword('');
    setRepeat('');
    setDigits(NO_DIGITS);
    setIncomplete(false);
    setErrors({});
  }, []);
  const clearCode = useCallback(() => setDigits(NO_DIGITS), []);
  const { view, facts, busy, failure: unanswered, finish, retry, clearFailure } = useAccountLink({ accept: invitationOf, forget, clearCode });
  const organization = facts?.organization ?? null;

  const invite = view.kind === 'form' ? view.form : undefined;
  const timedOut = view.kind === 'form' && view.timedOut;
  useEffect(() => {
    if (invite === undefined) return;
    // the first field for a first setup; the first box of the code after one that timed out
    if (timedOut) form.current?.querySelector<HTMLInputElement>('.auth-code-boxes input')?.focus();
    else passwordBox.current?.focus();
  }, [invite, timedOut]);
  useEffect(() => {
    if (view.kind === 'ready') signIn.current?.focus();
  }, [view.kind]);
  useEffect(() => {
    if (errors.password !== undefined) passwordBox.current?.focus();
    else if (errors.repeat !== undefined) form.current?.querySelector<HTMLInputElement>('input[name="repeat-password"]')?.focus();
    else if (errors.code !== undefined) form.current?.querySelector<HTMLInputElement>('.auth-code-boxes input')?.focus();
  }, [errors]);

  const refused = (reason: string): boolean => {
    const problem = PASSWORD_PROBLEMS[reason];
    if (problem === undefined && reason !== 'code-not-correct') return false;
    setDigits(NO_DIGITS);
    setErrors(problem === undefined ? { code: INVITE_COPY.codeNotCorrect } : { password: problem });
    return true;
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (busy || view.kind !== 'form' || view.stale) return;
    clearFailure();
    if (password !== repeat) {
      setDigits(NO_DIGITS);
      setIncomplete(false);
      return setErrors({ repeat: INVITE_COPY.passwordsDiffer });
    }
    setErrors({});
    const whole = password !== '' && !digits.includes('');
    setIncomplete(!whole);
    if (!whole) {
      [...event.currentTarget.querySelectorAll('input')].find((input) => input.value === '')?.focus();
      return;
    }
    finish({ password, code: digits.join(''), ticket: view.form.ticket }, refused);
  };

  const failure = (
    <>
      <AuthFailure text={SIGN_IN_COPY.unavailable} />
      <button type="button" className="primary auth-submit" aria-busy={busy} onClick={retry}>
        {INVITE_COPY.retry}
      </button>
    </>
  );
  // the title names the organization, so it waits for the facts
  const titled = facts !== undefined && (view.kind === 'opening' || view.kind === 'reopen' || view.kind === 'failed' || view.kind === 'form');
  const synthetic = facts?.syntheticData === true;

  return (
    <AuthPage wide fromTop={view.kind === 'form'} syntheticData={synthetic && !titled}>
      {titled ? (
        <div className="auth-organization">
          <h1 className="auth-title">{INVITE_COPY.title(organization)}</h1>
          {synthetic ? <SyntheticBadge /> : null}
        </div>
      ) : null}
      {view.kind === 'reopen' ? <p className="auth-step">{INVITE_COPY.reopen}</p> : null}
      {view.kind === 'failed' ? failure : null}
      <div className="auth-live" role="alert">
        {view.kind === 'dead' ? <p className="invite-dead">{INVITE_COPY.dead}</p> : null}
      </div>
      {view.kind === 'form' ? (
        <>
          <p className="auth-step">{INVITE_COPY.invitedBy(view.form)}</p>
          <form ref={form} className="auth-form invite-form" onSubmit={submit} noValidate>
            <h2 className="invite-step">
              <span>1</span>
              {INVITE_COPY.passwordStep}
            </h2>
            <AuthField ref={passwordBox} label={INVITE_COPY.password} error={errors.password ?? (incomplete && password === '' ? SIGN_IN_COPY.missingPassword : undefined)} type="password" name="new-password" required autoComplete="new-password" placeholder={INVITE_COPY.passwordPlaceholder} aria-describedby={ids.rule} value={password} onChange={(event) => setPassword(event.target.value)} />
            <AuthField label={INVITE_COPY.repeat} error={errors.repeat} type="password" name="repeat-password" required autoComplete="new-password" value={repeat} onChange={(event) => setRepeat(event.target.value)} />
            <p className="invite-hint" id={ids.rule}>
              {INVITE_COPY.rule}
            </p>
            {view.timedOut ? <AuthNotice id={ids.notice} title={INVITE_COPY.timedOutTitle} text={INVITE_COPY.timedOut} /> : null}
            <div className="invite-authenticator">
              <div className="invite-qr-frame">
                <QrCode value={view.form.authenticator.uri} label={INVITE_COPY.qrLabel} />
              </div>
              <div className="invite-authenticator-text">
                <h2 className="invite-step">
                  <span>2</span>
                  {INVITE_COPY.authenticatorStep}
                </h2>
                <p className="invite-hint">{INVITE_COPY.scan}</p>
                <p className="invite-key">{groupedKey(view.form.authenticator.key)}</p>
              </div>
            </div>
            <h2 className="invite-step" id={ids.confirm}>
              <span>3</span>
              {INVITE_COPY.confirmStep}
            </h2>
            <CodeBoxes label={INVITE_COPY.codeLabel} digits={digits} onChange={setDigits} incomplete={incomplete} error={errors.code ?? (incomplete && digits.includes('') ? SIGN_IN_COPY.missingCode : undefined)} describedBy={ids.confirm} />
            {view.stale ? failure : <AuthFailure text={unanswered === undefined ? undefined : SIGN_IN_COPY.unavailable} />}
            <button type="submit" className="primary auth-submit" aria-busy={busy} disabled={view.stale}>
              {INVITE_COPY.finish}
            </button>
          </form>
        </>
      ) : null}
      {view.kind === 'ready' ? (
        <>
          <h1 className="auth-title">{INVITE_COPY.readyTitle}</h1>
          <p className="auth-step">{INVITE_COPY.ready}</p>
          <button ref={signIn} type="button" className="primary auth-submit" onClick={() => load('/')}>
            {INVITE_COPY.signIn}
          </button>
        </>
      ) : null}
    </AuthPage>
  );
}
