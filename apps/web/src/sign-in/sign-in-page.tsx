import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import type { SignInFacts } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import type { ApiFailure } from '../api/client.js';
import { peopleSignIn } from '../session/identity-mode.js';
import { AuthFailure, AuthField, AuthNotice, AuthPage, PlainPage } from './auth-page.js';
import { CodeBoxes, NO_DIGITS } from './code-boxes.js';
import { EMERGENCY_COPY, SIGN_IN_COPY } from './copy.js';
import { SsoSignIn, type SsoProblem } from './sso-sign-in.js';

/** What a failed step says. A limit on one name or address has no reason; the limit on everyone's attempts is `busy`, and is not the person's to wait out. */
const isLimit = (failure: ApiFailure): boolean => failure.code === 'RATE_LIMITED' && !('details' in failure && failure.details !== undefined && 'reason' in failure.details);

/** What a failed step says on the emergency page, where an address the account does not allow is refused like a wrong password. */
function emergencyMessageOf(failure: ApiFailure): string {
  if (isLimit(failure)) return EMERGENCY_COPY.tooMany;
  const refused = failure.code === 'ACCESS_DENIED' || (failure.code === 'INVALID_REQUEST' && 'details' in failure && failure.details?.reason === 'sign-in-failed');
  return refused ? SIGN_IN_COPY.failed : SIGN_IN_COPY.unavailable;
}

function messageOf(failure: ApiFailure): string {
  if (isLimit(failure)) return SIGN_IN_COPY.tooMany;
  const refusedSignIn = failure.code === 'INVALID_REQUEST' && 'details' in failure && failure.details?.reason === 'sign-in-failed';
  return refusedSignIn ? SIGN_IN_COPY.failed : SIGN_IN_COPY.unavailable;
}

export interface SignInPageProps {
  /** The person was sent here because their session ended. */
  readonly ended: boolean;
  /** The person was sent here by following a deep link. */
  readonly linked?: boolean;
  /** Signed in: the caller loads the application. */
  readonly onSignedIn: () => void;
  /** What the return from the identity provider said of a sign-in that did not complete. */
  readonly returned?: SsoProblem | undefined;
  /** Leaves for the identity provider. */
  readonly leave?: (to: string) => void;
  /** The page of the emergency account, which asks for a name, a password and a code where everyone else signs in at a provider. */
  readonly emergency?: boolean;
  /** The server does not name single sign-on, so this is no page of the emergency account. */
  readonly onNotHere?: () => void;
}

const goTo = (to: string): void => window.location.assign(to);

/** Sign-in in the mode the server names: one action for single sign-on, or two steps with a name, a password and a code. What is typed, and the challenge, are held only here. */
export function SignInPage({ ended, linked = false, onSignedIn, returned, leave = goTo, emergency = false, onNotHere }: SignInPageProps) {
  const [problem, setProblem] = useState(returned);
  const client = useApiClient();
  const [facts, setFacts] = useState<SignInFacts>();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [digits, setDigits] = useState(NO_DIGITS);
  const [challenge, setChallenge] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [incomplete, setIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unread, setUnread] = useState(false);
  const nameBox = useRef<HTMLInputElement>(null);
  /** The attempt under way; only its own answers are applied, and there is one at a time. */
  const attempt = useRef<AbortController | undefined>(undefined);
  /** Whether the facts, and with them the proof the steps send, have been read. */
  const opened = useRef<Promise<boolean> | undefined>(undefined);
  const stepText = useId();
  const noticeId = useId();
  const onCodeStep = challenge !== undefined;

  const open = useCallback(
    (signal?: AbortSignal): Promise<boolean> =>
      (opened.current = client.openSignIn(signal).then((result) => {
        if (signal?.aborted !== true) {
          if (result.ok) setFacts(result.value);
          else setUnread(true);
        }
        // nothing is sent before the server has said how people sign in here
        return result.ok && peopleSignIn(result.value.identityMode);
      })),
    [client],
  );

  useEffect(() => {
    const controller = new AbortController();
    void open(controller.signal).then((read) => {
      if (!read && !controller.signal.aborted) setMessage(SIGN_IN_COPY.unavailable);
    });
    return () => {
      controller.abort();
      attempt.current?.abort();
    };
  }, [open]);
  const here = facts?.identityMode === 'sso';
  useEffect(() => {
    // nothing is sent from an address that is no page of this deployment
    if (emergency && facts !== undefined && !here) onNotHere?.();
  }, [emergency, facts, here, onNotHere]);
  // no field is shown before the facts say that people have a password here
  const asks = emergency ? here : facts?.identityMode === 'user_based';
  useEffect(() => {
    if (!onCodeStep && asks) nameBox.current?.focus();
  }, [onCodeStep, asks]);
  useEffect(() => {
    // nothing typed stays in a page the browser keeps as it was left, and such a page is loaded again rather than shown
    const forget = (): void => {
      attempt.current?.abort();
      attempt.current = undefined;
      flushSync(() => {
        setName('');
        setPassword('');
        setDigits(NO_DIGITS);
        setChallenge(undefined);
        setBusy(false);
      });
    };
    const restored = (event: PageTransitionEvent): void => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('pagehide', forget);
    window.addEventListener('pageshow', restored);
    return () => {
      window.removeEventListener('pagehide', forget);
      window.removeEventListener('pageshow', restored);
    };
  }, []);

  const startAgain = (text: string | undefined): void => {
    setChallenge(undefined);
    setDigits(NO_DIGITS);
    setName('');
    setPassword('');
    setIncomplete(false);
    setMessage(text);
  };

  const passwordStep = async (signal: AbortSignal): Promise<void> => {
    const body = { name, password };
    let read = (await opened.current) === true || (await open(signal));
    if (signal.aborted) return;
    let result = read ? await client.signInWithPassword(body, signal) : undefined;
    if (result !== undefined && !result.ok && result.failure.code === 'ACCESS_DENIED') {
      // the proof of the browser's cookie had lapsed; the facts give the current one, and the step is tried once more
      read = await open(signal);
      if (read && !signal.aborted) result = await client.signInWithPassword(body, signal);
    }
    if (signal.aborted) return;
    // an address the account does not allow is refused like a wrong password: what was typed goes
    if (emergency && result !== undefined && !result.ok && result.failure.code === 'ACCESS_DENIED') return startAgain(SIGN_IN_COPY.failed);
    setPassword('');
    if (result?.ok === true) setChallenge(result.value.challenge);
    else setMessage(result === undefined ? SIGN_IN_COPY.unavailable : (emergency ? emergencyMessageOf : messageOf)(result.failure));
  };

  const codeStep = async (given: string, signal: AbortSignal): Promise<void> => {
    const result = await client.signInWithCode({ challenge: given, code: digits.join('') }, signal);
    if (signal.aborted) return;
    if (result.ok) {
      onSignedIn();
      return;
    }
    if (emergency && isLimit(result.failure)) {
      // the code was not judged, so it is asked for again here
      setDigits(NO_DIGITS);
      setMessage(EMERGENCY_COPY.tooMany);
      return;
    }
    // the next try starts at the password step, with a proof read again
    void open();
    startAgain(result.failure.code === 'ACCESS_DENIED' ? SIGN_IN_COPY.failed : (emergency ? emergencyMessageOf : messageOf)(result.failure));
  };

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (attempt.current !== undefined) return;
    const ready = challenge === undefined ? name !== '' && password !== '' : !digits.includes('');
    setIncomplete(!ready);
    if (!ready) {
      [...event.currentTarget.querySelectorAll('input')].find((input) => input.value === '')?.focus();
      return;
    }
    const controller = new AbortController();
    attempt.current = controller;
    setBusy(true);
    setMessage(undefined);
    void (challenge === undefined ? passwordStep(controller.signal) : codeStep(challenge, controller.signal)).finally(() => {
      if (attempt.current !== controller) return;
      attempt.current = undefined;
      setBusy(false);
    });
  };

  const retry = (): void => {
    setUnread(false);
    setMessage(undefined);
    void open().then((read) => {
      if (!read) setMessage(SIGN_IN_COPY.unavailable);
    });
  };

  const single = here && !emergency;
  // a state that takes the form's place stands alone, as its card does
  const inState = single && problem !== undefined;
  const described = ended || linked ? `${noticeId} ${stepText}` : stepText;
  const otherMode = facts !== undefined && !peopleSignIn(facts.identityMode);

  const fields = (
    <form className="auth-form" method="post" onSubmit={submit} noValidate>
      {onCodeStep ? (
        <CodeBoxes digits={digits} onChange={setDigits} incomplete={incomplete} describedBy={stepText} error={incomplete && digits.includes('') ? SIGN_IN_COPY.missingCode : undefined} />
      ) : (
        <>
          <AuthField ref={nameBox} label={SIGN_IN_COPY.name} name="username" required autoComplete="username" autoCapitalize="none" spellCheck={false} aria-describedby={described} error={incomplete && name === '' ? SIGN_IN_COPY.missingName : undefined} value={name} onChange={(event) => setName(event.target.value)} placeholder={emergency ? undefined : SIGN_IN_COPY.namePlaceholder} />
          <AuthField label={SIGN_IN_COPY.password} type="password" name="password" required autoComplete="current-password" error={incomplete && password === '' ? SIGN_IN_COPY.missingPassword : undefined} placeholder={SIGN_IN_COPY.passwordPlaceholder} value={password} onChange={(event) => setPassword(event.target.value)} />
        </>
      )}
      <AuthFailure text={message} />
      <button type="submit" className="primary auth-submit" aria-busy={busy}>
        {onCodeStep ? SIGN_IN_COPY.signIn : SIGN_IN_COPY.continue}
      </button>
    </form>
  );

  if (emergency)
    return (
      <PlainPage>
        <h1 className="auth-title">{EMERGENCY_COPY.title}</h1>
        <p className="auth-step">{EMERGENCY_COPY.intro}</p>
        <p className="auth-warning">{EMERGENCY_COPY.warning}</p>
        {ended ? <AuthNotice id={noticeId} title={SIGN_IN_COPY.endedTitle} text={SIGN_IN_COPY.ended} /> : null}
        {facts === undefined ? (
          <>
            <AuthFailure text={message} />
            {unread ? (
              <button type="button" className="primary auth-submit" onClick={retry}>
                {SIGN_IN_COPY.retry}
              </button>
            ) : null}
          </>
        ) : null}
        {asks ? (
          <>
            {fields}
            <p className="auth-step auth-fine" id={stepText}>
              {onCodeStep ? SIGN_IN_COPY.codeStep : EMERGENCY_COPY.passwordStep}
            </p>
            {onCodeStep ? (
              <button type="button" className="auth-back" disabled={busy} onClick={() => startAgain(undefined)}>
                {SIGN_IN_COPY.back}
              </button>
            ) : null}
          </>
        ) : null}
      </PlainPage>
    );

  return (
    <AuthPage organization={inState ? undefined : (facts?.organization ?? undefined)} syntheticData={inState ? false : facts?.syntheticData}>
      {ended && !inState ? <AuthNotice id={noticeId} title={SIGN_IN_COPY.endedTitle} text={SIGN_IN_COPY.ended} /> : null}
      {linked && !ended && !inState ? <AuthNotice id={noticeId} title={SIGN_IN_COPY.linkTitle} text={SIGN_IN_COPY.link} /> : null}
      {single ? <SsoSignIn problem={problem} onProblem={setProblem} open={open} leave={leave} /> : <h1 className="auth-title">{onCodeStep ? SIGN_IN_COPY.codeTitle : SIGN_IN_COPY.title}</h1>}
      {otherMode ? <AuthFailure text={SIGN_IN_COPY.unavailable} /> : null}
      {facts === undefined ? (
        <>
          <AuthFailure text={message} />
          {unread ? (
            <button type="button" className="primary auth-submit" onClick={retry}>
              {SIGN_IN_COPY.retry}
            </button>
          ) : null}
        </>
      ) : null}
      {asks ? (
        <>
          <p className="auth-step" id={stepText}>
            {onCodeStep ? SIGN_IN_COPY.codeStep : SIGN_IN_COPY.passwordStep}
          </p>
          {fields}
          {onCodeStep ? (
            // while the code is being checked the session may already be made, so there is no way back until the answer is in
            <button type="button" className="auth-back" disabled={busy} onClick={() => startAgain(undefined)}>
              {SIGN_IN_COPY.back}
            </button>
          ) : (
            <p className="auth-managed">{SIGN_IN_COPY.managed}</p>
          )}
        </>
      ) : null}
    </AuthPage>
  );
}
