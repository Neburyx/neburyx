import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { useLocation, useNavigate } from 'react-router';
import type { OpenedInvite, SignInFacts } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import type { ApiFailure } from '../api/client.js';
import { AuthFailure, AuthField, AuthNotice, AuthPage, SyntheticBadge } from '../sign-in/auth-page.js';
import { CodeBoxes, NO_DIGITS } from '../sign-in/code-boxes.js';
import { SIGN_IN_COPY } from '../sign-in/copy.js';
import { groupedKey, INVITE_COPY } from './copy.js';
import { readLinkFragment, type LinkFragment } from './link-token.js';
import { QrCode } from './qr-code.js';

type View =
  | { readonly kind: 'opening' | 'reopen' | 'dead' | 'failed' | 'ready' }
  /** `stale`: the setup timed out and no new one could be read yet, so the form cannot be finished. */
  | { readonly kind: 'form'; readonly invite: OpenedInvite; readonly timedOut: boolean; readonly stale: boolean };

interface Errors {
  readonly password?: string;
  readonly repeat?: string;
  readonly code?: string;
}

const PASSWORD_PROBLEMS: Readonly<Record<string, string>> = {
  'password-too-short': INVITE_COPY.passwordTooShort,
  'password-too-long': INVITE_COPY.passwordTooLong,
  'password-too-common': INVITE_COPY.passwordTooCommon,
};

const reasonOf = (failure: ApiFailure): string | undefined => (failure.code === 'INVALID_REQUEST' && 'details' in failure ? failure.details?.reason : undefined);

/** The page an invite link opens. The token, the key, the ticket and what is typed are held only here, and dropped when the link is finished or dead. */
export function InvitePage({ load = (to) => window.location.assign(to) }: { /** Loads the application afresh, so nothing of this page stays. */ readonly load?: (to: string) => void }) {
  const client = useApiClient();
  const navigate = useNavigate();
  const { hash, pathname, search } = useLocation();
  const [link, setLink] = useState<LinkFragment>(() => readLinkFragment(hash));
  const [view, setView] = useState<View>({ kind: 'opening' });
  /** What the deployment says of itself to someone with no session. */
  const [facts, setFacts] = useState<SignInFacts>();
  const organization = facts?.organization ?? null;
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [digits, setDigits] = useState(NO_DIGITS);
  const [incomplete, setIncomplete] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The request under way; only its own answers are applied, and there is one at a time. */
  const attempt = useRef<AbortController | undefined>(undefined);
  const form = useRef<HTMLFormElement>(null);
  const passwordBox = useRef<HTMLInputElement>(null);
  const signIn = useRef<HTMLButtonElement>(null);
  const ids = { rule: useId(), notice: useId(), confirm: useId() };

  // the token leaves the address, and the history entry, as soon as it is read; the same link opened again in this tab arrives here too
  useLayoutEffect(() => {
    const found = readLinkFragment(hash);
    if (found.kind === 'none') return;
    setLink((held) => (held.kind === 'token' && found.kind === 'token' && held.token === found.token ? held : found));
    void navigate({ pathname, search }, { replace: true });
  }, [hash, pathname, search, navigate]);

  const forget = useCallback(() => {
    setPassword('');
    setRepeat('');
    setDigits(NO_DIGITS);
    setIncomplete(false);
    setErrors({});
  }, []);

  /**
   * Reads the sign-in facts, which give the current proof of the browser's cookie, and opens the link: a new key each time. A refused proof is read again,
   * once. After a setup that timed out, the passwords stay.
   */
  const open = useCallback(
    async (token: string, signal: AbortSignal, timedOut: boolean): Promise<void> => {
      // after a timed-out setup the form stays, so that what was typed is not lost
      const failed = (): void => setView((shown) => (timedOut && shown.kind === 'form' ? { ...shown, stale: true } : { kind: 'failed' }));
      for (let tries = 1; ; tries += 1) {
        const read = await client.openSignIn(signal);
        if (signal.aborted) return;
        if (!read.ok) return failed();
        setFacts(read.value);
        const opened = await client.openInvite({ token }, signal);
        if (signal.aborted) return;
        if (opened.ok) return setView({ kind: 'form', invite: opened.value, timedOut, stale: false });
        if (opened.failure.code === 'NOT_FOUND') {
          forget();
          setLink({ kind: 'none' });
          return setView({ kind: 'dead' });
        }
        if (opened.failure.code !== 'ACCESS_DENIED' || tries > 1) return failed();
      }
    },
    [client, forget],
  );

  /** One request at a time: a second press while one is under way sends nothing. */
  const run = useCallback((task: (signal: AbortSignal) => Promise<void>): void => {
    if (attempt.current !== undefined) return;
    const controller = new AbortController();
    attempt.current = controller;
    setBusy(true);
    void task(controller.signal).finally(() => {
      if (attempt.current !== controller) return;
      attempt.current = undefined;
      setBusy(false);
    });
  }, []);

  /** Whether the page has acted on a link: once one is used up or dead, holding none says nothing new. Not the link, which would keep its token. */
  const started = useRef(false);
  useEffect(() => {
    if (link.kind === 'none' && started.current) return;
    started.current = true;
    attempt.current?.abort();
    attempt.current = undefined;
    forget();
    setUnavailable(false);
    if (link.kind === 'malformed') {
      setView({ kind: 'dead' });
      return;
    }
    const controller = new AbortController();
    if (link.kind === 'none') {
      setView({ kind: 'reopen' });
      void client.openSignIn(controller.signal).then((read) => {
        if (read.ok && !controller.signal.aborted) setFacts(read.value);
      });
    } else {
      setView({ kind: 'opening' });
      run((signal) => open(link.token, signal, false));
    }
    return () => controller.abort();
  }, [link, client, forget, open, run]);

  useEffect(() => {
    // nothing typed or read stays in a page the browser keeps as it was left, and such a page is loaded again rather than shown
    const leave = (): void => {
      attempt.current?.abort();
      attempt.current = undefined;
      flushSync(() => {
        forget();
        setLink({ kind: 'none' });
        setView({ kind: 'reopen' });
        setBusy(false);
      });
    };
    const restored = (event: PageTransitionEvent): void => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', restored);
    return () => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', restored);
      attempt.current?.abort();
      attempt.current = undefined;
      started.current = false;
    };
  }, [forget]);

  const invite = view.kind === 'form' ? view.invite : undefined;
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

  const finish = async (token: string, ticket: string, signal: AbortSignal): Promise<void> => {
    const result = await client.finishInvite({ token, password, code: digits.join(''), ticket }, signal);
    if (signal.aborted) return;
    if (result.ok) {
      forget();
      setLink({ kind: 'none' });
      return setView({ kind: 'ready' });
    }
    const { failure } = result;
    if (failure.code === 'NOT_FOUND') {
      forget();
      setLink({ kind: 'none' });
      return setView({ kind: 'dead' });
    }
    const reason = reasonOf(failure);
    const problem = reason === undefined ? undefined : PASSWORD_PROBLEMS[reason];
    if (problem !== undefined || reason === 'code-not-correct') {
      setDigits(NO_DIGITS);
      return setErrors(problem === undefined ? { code: INVITE_COPY.codeNotCorrect } : { password: problem });
    }
    if (reason === 'enrolment-expired' || failure.code === 'ACCESS_DENIED') {
      setDigits(NO_DIGITS);
      return open(token, signal, true);
    }
    setUnavailable(true);
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (attempt.current !== undefined || view.kind !== 'form' || view.stale || link.kind !== 'token') return;
    setUnavailable(false);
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
    run((signal) => finish(link.token, view.invite.ticket, signal));
  };

  const retry = (): void => {
    if (link.kind !== 'token') return;
    if (view.kind === 'failed') setView({ kind: 'opening' });
    run((signal) => open(link.token, signal, view.kind === 'form'));
  };

  const failure = (
    <>
      <AuthFailure text={SIGN_IN_COPY.unavailable} />
      <button type="button" className="primary auth-submit" aria-busy={busy} onClick={retry}>
        {INVITE_COPY.retry}
      </button>
    </>
  );
  const titled = view.kind === 'opening' || view.kind === 'reopen' || view.kind === 'failed' || view.kind === 'form';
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
          <p className="auth-step">{INVITE_COPY.invitedBy(view.invite)}</p>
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
                <QrCode value={view.invite.authenticator.uri} label={INVITE_COPY.qrLabel} />
              </div>
              <div className="invite-authenticator-text">
                <h2 className="invite-step">
                  <span>2</span>
                  {INVITE_COPY.authenticatorStep}
                </h2>
                <p className="invite-hint">{INVITE_COPY.scan}</p>
                <p className="invite-key">{groupedKey(view.invite.authenticator.key)}</p>
              </div>
            </div>
            <h2 className="invite-step" id={ids.confirm}>
              <span>3</span>
              {INVITE_COPY.confirmStep}
            </h2>
            <CodeBoxes label={INVITE_COPY.codeLabel} digits={digits} onChange={setDigits} incomplete={incomplete} error={errors.code ?? (incomplete && digits.includes('') ? SIGN_IN_COPY.missingCode : undefined)} describedBy={ids.confirm} />
            {view.stale ? failure : <AuthFailure text={unavailable ? SIGN_IN_COPY.unavailable : undefined} />}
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
