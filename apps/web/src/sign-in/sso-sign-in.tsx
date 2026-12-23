import { useCallback, useEffect, useRef, useState } from 'react';
import { ssoLoginRequestSchema, type SsoLoginResponse } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import type { ApiFailure } from '../api/client.js';
import { UiIcon } from '../shell/ui-icon.js';
import { AuthFailure } from './auth-page.js';
import { SIGN_IN_COPY, SSO_COPY } from './copy.js';
import { forgetSessionEnded, returnToAsk } from './return-address.js';
import { SignInState } from './state-card.js';

export type SsoProblem = Exclude<SsoLoginResponse, { outcome: 'redirect' }>;

/** The form the server gives a trace ID; an address that holds anything else was not written by it. */
const REFERENCE = /^tr-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What the provider's return to the sign-in page says of a sign-in that did not complete; anything else in the address is not shown. */
export function ssoProblemOf(search: string): SsoProblem | undefined {
  const query = new URLSearchParams(search);
  const outcome = query.get('outcome');
  const traceId = query.get('traceId');
  if ((outcome !== 'failed' && outcome !== 'timeout' && outcome !== 'busy') || traceId === null || !REFERENCE.test(traceId)) return undefined;
  return { outcome, traceId };
}

const messageOf = (failure: ApiFailure): string => (failure.code === 'RATE_LIMITED' && !('details' in failure && failure.details !== undefined && 'reason' in failure.details) ? SIGN_IN_COPY.tooMany : SIGN_IN_COPY.unavailable);

export interface SsoSignInProps {
  readonly problem: SsoProblem | undefined;
  readonly onProblem: (problem: SsoProblem | undefined) => void;
  /** Reads the sign-in facts again, and with them the proof a start sends; false when that did not work. */
  readonly open: () => Promise<boolean>;
  /** Leaves for the identity provider. */
  readonly leave: (to: string) => void;
}

/** The one action of a sign-in at the identity provider, and what is shown where the last one did not complete. */
export function SsoSignIn({ problem, onProblem, open, leave }: SsoSignInProps) {
  const client = useApiClient();
  const [message, setMessage] = useState<string>();
  const [busy, setBusy] = useState(false);
  const attempt = useRef<AbortController | undefined>(undefined);
  const action = useRef<HTMLButtonElement>(null);

  useEffect(() => action.current?.focus(), [problem]);
  useEffect(() => () => attempt.current?.abort(), []);

  /** True where the page is leaving for the provider. */
  const start = useCallback(async (signal: AbortSignal): Promise<boolean> => {
    const returnPath = returnToAsk();
    // an address longer than the request takes is left out, and the person arrives at the start page
    const asked = ssoLoginRequestSchema.safeParse(returnPath === undefined ? {} : { returnPath });
    const body = asked.success ? asked.data : {};
    let result = await client.startSingleSignOn(body, signal);
    if (!signal.aborted && !result.ok && result.failure.code === 'ACCESS_DENIED' && (await open())) {
      // the proof of the browser's cookie had lapsed
      result = await client.startSingleSignOn(body, signal);
    }
    if (signal.aborted) return false;
    if (!result.ok) {
      setMessage(messageOf(result.failure));
    } else if (result.value.outcome === 'redirect') {
      forgetSessionEnded();
      leave(result.value.authorizationUrl);
      return true;
    } else {
      onProblem(result.value);
    }
    return false;
  }, [client, open, leave, onProblem]);

  const press = (): void => {
    if (attempt.current !== undefined) return;
    const controller = new AbortController();
    attempt.current = controller;
    setBusy(true);
    setMessage(undefined);
    const release = (): void => {
      if (attempt.current !== controller) return;
      attempt.current = undefined;
      setBusy(false);
    };
    // once the page is leaving, a second press would start a second sign-in over the first
    void start(controller.signal).then((left) => {
      if (!left) release();
    }, release);
  };

  if (problem !== undefined) {
    const words = SSO_COPY[problem.outcome];
    return (
      <SignInState icon="timer-off" chip={words.chip} title={words.title} text={words.text}>
        <p className="auth-reference">
          <span>{SSO_COPY.reference}</span>
          <code>{problem.traceId}</code>
        </p>
        <AuthFailure text={message} />
        <p className="auth-state-actions">
          <button ref={action} type="button" className="primary" aria-busy={busy} onClick={press}>
            {SSO_COPY.retry}
          </button>
          <span>{SSO_COPY.notSignedIn}</span>
        </p>
      </SignInState>
    );
  }
  return (
    <>
      <h1 className="visually-hidden">{SIGN_IN_COPY.title}</h1>
      <AuthFailure text={message} />
      <button ref={action} type="button" className="primary auth-submit auth-provider" aria-busy={busy} onClick={press}>
        <UiIcon name="shield-check" />
        {SSO_COPY.continue}
      </button>
      <p className="auth-managed">{SIGN_IN_COPY.managed}</p>
    </>
  );
}
