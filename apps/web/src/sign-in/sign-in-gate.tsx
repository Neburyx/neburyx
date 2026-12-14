import { useEffect, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { answeredData, retainedFailure, useShellData } from '../shell/shell-data.js';
import { peopleSignIn } from '../session/identity-mode.js';
import { AuthFailure, AuthPage } from './auth-page.js';
import { SIGN_IN_COPY } from './copy.js';
import { forgetSessionEnded, keepReturn, sessionEndedMark, staysSignedOut, takeReturn } from './return-address.js';
import { SignInPage } from './sign-in-page.js';

const SIGN_IN_PATH = '/signin';

/** Loads the application afresh, so nothing read before there was a session is kept. */
const loadAfresh = (to: string): void => window.location.replace(to);

function ToSignIn({ from }: { readonly from: string }) {
  const navigate = useNavigate();
  useEffect(() => {
    keepReturn(from);
    void navigate(SIGN_IN_PATH, { replace: true });
  }, [from, navigate]);
  return null;
}

function SignInUnavailable({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <AuthPage organization={undefined}>
      <h1 className="auth-title">{SIGN_IN_COPY.title}</h1>
      <AuthFailure text={SIGN_IN_COPY.unavailable} />
      <button type="button" className="primary auth-submit" onClick={onRetry}>
        {SIGN_IN_COPY.retry}
      </button>
    </AuthPage>
  );
}

function ToStart() {
  useEffect(forgetSessionEnded, []);
  return <Navigate to="/" replace />;
}

/**
 * Where people sign in: signed out, every address leads to sign-in and is kept for afterwards; signed in, sign-in leads to the start page. Where nobody
 * signs in, it changes nothing. The application draws while `/v1/me` is on its way, and the client sends nothing else until it has answered.
 */
export function SignInGate({ children, load = loadAfresh }: { readonly children: ReactNode; readonly load?: (to: string) => void }) {
  const { me } = useShellData();
  const location = useLocation();
  const answered = answeredData(me);
  const failure = retainedFailure(me);
  const onSignInPage = location.pathname === SIGN_IN_PATH;
  // the sign-in address waits for the answer, so it never flashes another page
  if (answered === undefined && failure === undefined) return onSignInPage ? null : children;
  const signedOut = answered === undefined && failure?.code === 'UNAUTHENTICATED';
  if (signedOut && !onSignInPage) return <ToSignIn from={`${location.pathname}${location.search}${location.hash}`} />;
  // a session the page gave up stays given up, though its sign-out may not have reached the server
  if (onSignInPage && (signedOut || staysSignedOut())) return <SignInPage ended={sessionEndedMark()} onSignedIn={() => load(takeReturn())} />;
  if (onSignInPage && peopleSignIn(answered?.identityMode)) return <ToStart />;
  // who is there could not be told: sign-in says so, rather than that the page does not exist
  if (onSignInPage && answered === undefined) return <SignInUnavailable onRetry={() => load(SIGN_IN_PATH)} />;
  return children;
}
