import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { OpenedLink } from '@neburyx/contracts';
import { groupedKey, PASSWORD_PROBLEMS } from '../account-link/copy.js';
import { QrCode } from '../account-link/qr-code.js';
import { useAccountLink } from '../account-link/use-account-link.js';
import { AuthFailure, AuthField, AuthNotice, AuthPage, SyntheticBadge } from '../sign-in/auth-page.js';
import { CodeBoxes, NO_DIGITS } from '../sign-in/code-boxes.js';
import { SIGN_IN_COPY } from '../sign-in/copy.js';
import { RECOVERY_COPY } from './copy.js';

type Recovery = Exclude<OpenedLink, { readonly purpose: 'invite' }>;

interface Errors {
  readonly current?: string;
  readonly code?: string;
  readonly password?: string;
  readonly repeat?: string;
}

const recoveryOf = (opened: OpenedLink): Recovery | undefined => (opened.purpose === 'invite' ? undefined : opened);

/** The page a recovery link opens: a new password, or a new authenticator. What it reads and what is typed are dropped when the link is finished or dead. */
export function RecoveryPage({ load = (to) => window.location.assign(to) }: { /** Loads the application afresh, so nothing of this page stays. */ readonly load?: (to: string) => void }) {
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [digits, setDigits] = useState(NO_DIGITS);
  const [incomplete, setIncomplete] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const form = useRef<HTMLFormElement>(null);
  const currentBox = useRef<HTMLInputElement>(null);
  const signIn = useRef<HTMLButtonElement>(null);
  const noticeId = useId();

  const forget = useCallback(() => {
    setCurrent('');
    setPassword('');
    setRepeat('');
    setDigits(NO_DIGITS);
    setIncomplete(false);
    setErrors({});
  }, []);
  const clearCode = useCallback(() => setDigits(NO_DIGITS), []);
  const { view, facts, busy, failure: unanswered, finish, retry, clearFailure } = useAccountLink({ accept: recoveryOf, forget, clearCode, resendAfterRefusedProof: true });

  const opened = view.kind === 'form' ? view.form : undefined;
  const timedOut = view.kind === 'form' && view.timedOut;
  const firstBox = () => form.current?.querySelector<HTMLInputElement>('.auth-code-boxes input');
  useEffect(() => {
    if (opened?.purpose !== 'mfa_reset') return;
    // the first field for a first setup; the first box of the code after one that timed out. A new password begins with the code, which takes the focus itself.
    if (timedOut) firstBox()?.focus();
    else currentBox.current?.focus();
  }, [opened, timedOut]);
  useEffect(() => {
    if (view.kind === 'ready') signIn.current?.focus();
  }, [view.kind]);
  useEffect(() => {
    // the first field with something wrong, in the order the page shows them
    if (errors.current !== undefined) currentBox.current?.focus();
    else if (errors.code !== undefined) firstBox()?.focus();
    else if (errors.password !== undefined) form.current?.querySelector<HTMLInputElement>('input[name="new-password"]')?.focus();
    else if (errors.repeat !== undefined) form.current?.querySelector<HTMLInputElement>('input[name="repeat-password"]')?.focus();
  }, [errors]);

  const refused = (reason: string): boolean => {
    const problem = PASSWORD_PROBLEMS[reason];
    const found: Errors | undefined =
      problem !== undefined ? { password: problem } : reason === 'code-not-correct' ? { code: RECOVERY_COPY.codeNotCorrect } : reason === 'password-not-correct' ? { current: RECOVERY_COPY.currentPasswordNotCorrect } : undefined;
    if (found === undefined) return false;
    setDigits(NO_DIGITS);
    setErrors(found);
    return true;
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (busy || view.kind !== 'form' || view.stale) return;
    clearFailure();
    const link = view.form;
    if (link.purpose === 'password_reset' && password !== repeat) {
      setDigits(NO_DIGITS);
      setIncomplete(false);
      return setErrors({ repeat: RECOVERY_COPY.passwordsDiffer });
    }
    setErrors({});
    const whole = (link.purpose === 'mfa_reset' ? current : password) !== '' && !digits.includes('');
    setIncomplete(!whole);
    if (!whole) {
      [...event.currentTarget.querySelectorAll('input')].find((input) => input.value === '')?.focus();
      return;
    }
    const code = digits.join('');
    finish(link.purpose === 'mfa_reset' ? { currentPassword: current, code, ticket: link.ticket } : { password, code }, refused);
  };

  const unavailable = (again: 'open' | 'send') => (
    <>
      <AuthFailure text={SIGN_IN_COPY.unavailable} />
      {again === 'open' ? (
        <button type="button" className="primary auth-submit" aria-busy={busy} onClick={retry}>
          {RECOVERY_COPY.retry}
        </button>
      ) : (
        <button type="submit" className="primary auth-submit" aria-busy={busy}>
          {RECOVERY_COPY.retry}
        </button>
      )}
    </>
  );
  const title =
    view.kind === 'form'
      ? view.form.purpose === 'mfa_reset'
        ? RECOVERY_COPY.authenticatorTitle
        : RECOVERY_COPY.passwordTitle
      : view.kind === 'opening' || view.kind === 'reopen' || view.kind === 'failed'
        ? RECOVERY_COPY.title
        : undefined;
  const synthetic = facts?.syntheticData === true;
  const codeField = (label: string) => (
    <CodeBoxes label={label} digits={digits} onChange={setDigits} incomplete={incomplete} error={errors.code ?? (incomplete && digits.includes('') ? SIGN_IN_COPY.missingCode : undefined)} />
  );

  return (
    <AuthPage syntheticData={synthetic && title === undefined}>
      {title === undefined ? null : (
        <div className="auth-organization">
          <h1 className="auth-title recovery-title">{title}</h1>
          {synthetic ? <SyntheticBadge /> : null}
        </div>
      )}
      {view.kind === 'reopen' ? <p className="auth-step">{RECOVERY_COPY.reopen}</p> : null}
      {view.kind === 'failed' ? unavailable('open') : null}
      <div className="auth-live" role="alert">
        {view.kind === 'dead' ? <p className="invite-dead">{RECOVERY_COPY.dead}</p> : null}
      </div>
      {view.kind === 'form' ? (
        <>
          <p className="auth-step">{RECOVERY_COPY.sent}</p>
          <form ref={form} className="auth-form recovery-form" onSubmit={submit} noValidate>
            {view.form.purpose === 'password_reset' ? (
              <>
                {codeField(RECOVERY_COPY.currentCode)}
                <AuthField label={RECOVERY_COPY.newPassword} error={errors.password ?? (incomplete && password === '' ? SIGN_IN_COPY.missingPassword : undefined)} type="password" name="new-password" required autoComplete="new-password" placeholder={RECOVERY_COPY.passwordPlaceholder} value={password} onChange={(event) => setPassword(event.target.value)} />
                <AuthField label={RECOVERY_COPY.repeat} error={errors.repeat} type="password" name="repeat-password" required autoComplete="new-password" value={repeat} onChange={(event) => setRepeat(event.target.value)} />
              </>
            ) : (
              <>
                <AuthField ref={currentBox} label={RECOVERY_COPY.currentPassword} error={errors.current ?? (incomplete && current === '' ? SIGN_IN_COPY.missingPassword : undefined)} type="password" name="current-password" required autoComplete="current-password" placeholder={RECOVERY_COPY.currentPasswordPlaceholder} value={current} onChange={(event) => setCurrent(event.target.value)} />
                {view.timedOut ? <AuthNotice id={noticeId} title={RECOVERY_COPY.timedOutTitle} text={RECOVERY_COPY.timedOut} /> : null}
                <div className="invite-authenticator">
                  <div className="invite-qr-frame">
                    <QrCode value={view.form.authenticator.uri} label={RECOVERY_COPY.qrLabel} />
                  </div>
                  <div className="invite-authenticator-text">
                    <h2 className="invite-step">{RECOVERY_COPY.scanTitle}</h2>
                    <p className="invite-hint">{RECOVERY_COPY.typeKey}</p>
                    <p className="invite-key">{groupedKey(view.form.authenticator.key)}</p>
                  </div>
                </div>
                {codeField(RECOVERY_COPY.newCode)}
              </>
            )}
            {view.stale ? unavailable('open') : unanswered === 'proof' ? unavailable('send') : <AuthFailure text={unanswered === undefined ? undefined : SIGN_IN_COPY.unavailable} />}
            <button type="submit" className="primary auth-submit" aria-busy={busy} disabled={view.stale}>
              {view.form.purpose === 'mfa_reset' ? RECOVERY_COPY.save : RECOVERY_COPY.reset}
            </button>
          </form>
          <p className="auth-managed">{view.form.purpose === 'mfa_reset' ? RECOVERY_COPY.saveNote : RECOVERY_COPY.resetNote}</p>
        </>
      ) : null}
      {view.kind === 'ready' ? (
        <>
          <h1 className="auth-title">{view.purpose === 'mfa_reset' ? RECOVERY_COPY.authenticatorDoneTitle : RECOVERY_COPY.passwordDoneTitle}</h1>
          <p className="auth-step">{view.purpose === 'mfa_reset' ? RECOVERY_COPY.authenticatorDone : RECOVERY_COPY.passwordDone}</p>
          <button ref={signIn} type="button" className="primary auth-submit" onClick={() => load('/')}>
            {RECOVERY_COPY.signIn}
          </button>
        </>
      ) : null}
    </AuthPage>
  );
}
