import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Navigate, useLocation, useMatch, useNavigate } from 'react-router';
import { ADMIN_AI_PRIVACY_PATH, ADMIN_BUDGETS_PATH, ADMIN_PATH, ADMIN_AUDIT_PATH, ADMIN_SOURCES_PATH, ADMIN_USERS_PATH } from '../shell/navigation.js';
import { answeredData, retainedFailure, useAdministrationWhenProvided, useShellData } from '../shell/shell-data.js';
import { peopleSignIn } from '../session/identity-mode.js';
import { LOCAL_SIGN_IN_PATH, SIGN_IN_PATH } from '../session/sign-in-path.js';
import { SessionWatch } from '../session/session-watch.js';
import { AuthFailure, AuthPage } from './auth-page.js';
import { SIGN_IN_COPY } from './copy.js';
import { forgetSessionEnded, keepReturn, keptIsLink, referralOf, sessionEndedMark, staysSignedOut, takeReferred, takeReturn } from './return-address.js';
import { NoRolePage, NoSourcePage } from './denied-pages.js';
import { SignInPage } from './sign-in-page.js';
import { ssoProblemOf } from './sso-sign-in.js';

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
  const { me, organization } = useShellData();
  const location = useLocation();
  const navigate = useNavigate();
  const confirmedAdministrator = useAdministrationWhenProvided();
  const onOverview = useMatch(ADMIN_PATH) !== null;
  const onAdminSources = useMatch(ADMIN_SOURCES_PATH) !== null;
  const onAdminAudit = useMatch(ADMIN_AUDIT_PATH) !== null;
  const onAdminUsers = useMatch(ADMIN_USERS_PATH) !== null;
  const onAdminBudgets = useMatch(ADMIN_BUDGETS_PATH) !== null;
  const onAiPrivacy = useMatch(ADMIN_AI_PRIVACY_PATH) !== null;
  const answered = answeredData(me);
  const failure = retainedFailure(me);
  // while who they are is read again the last answer stands, or an admin page would be unmounted and lose what it says
  const administrator = confirmedAdministrator || (me.phase === 'loading' && answered?.principal.role === 'administrator');
  const emergency = location.pathname === LOCAL_SIGN_IN_PATH;
  const onSignInPage = emergency || location.pathname === SIGN_IN_PATH;
  // a sign-in at the provider comes back to the page itself, so what was kept for afterwards is forgotten once the person is there
  const arrived = answered?.identityMode === 'sso' && !onSignInPage;
  // a sign-in asked for by a deep link comes back to the start page with the value of its attempt, and goes on to the link from here
  const referral = referralOf(location.pathname, location.search);
  const referred = useRef<{ readonly referral: string; readonly to: string } | undefined>(undefined);
  useEffect(() => {
    if (!arrived) return;
    if (referral === null) {
      // the return is over: the same value met again gives nothing back
      referred.current = undefined;
      takeReturn();
      return;
    }
    // the kept address is given once, so what it gave is held for an effect that runs again
    if (referred.current?.referral !== referral) referred.current = { referral, to: takeReferred(referral) };
    void navigate(referred.current.to, { replace: true });
  }, [arrived, referral, navigate]);
  // the sign-in address waits for the answer, so it never flashes another page
  const signedOut = answered === undefined && failure?.code === 'UNAUTHENTICATED';
  const showsSignIn = onSignInPage && (answered !== undefined || failure !== undefined) && (signedOut || staysSignedOut());
  // the sign-in page has read what the provider's return said; a reload or Back must not say it again
  const outcomeShown = showsSignIn && !emergency && ssoProblemOf(location.search) !== undefined;
  useEffect(() => {
    if (outcomeShown) void navigate({ pathname: SIGN_IN_PATH, hash: location.hash }, { replace: true });
  }, [outcomeShown, location.hash, navigate]);

  // as the client's admission has it: once a person has been seen with a source, a grant that goes is the server's to say until the page is loaded again
  const [atWork, setAtWork] = useState(false);
  if (!atWork && answered !== undefined && answered.principal.role !== null && answered.sources.length > 0) setAtWork(true);

  // nothing is drawn before the kept address is back
  if (answered === undefined && failure === undefined) return onSignInPage || referral !== null ? null : children;
  if (signedOut && !onSignInPage) return <ToSignIn from={`${location.pathname}${location.search}${location.hash}`} />;
  // a session the page gave up stays given up, though its sign-out may not have reached the server
  if (showsSignIn)
    return (
      <SignInPage
        ended={sessionEndedMark()}
        linked={!emergency && !sessionEndedMark() && keptIsLink()}
        returned={emergency ? undefined : ssoProblemOf(location.search)}
        onSignedIn={() => load(takeReturn())}
        emergency={emergency}
        onNotHere={() => void navigate(SIGN_IN_PATH, { replace: true })}
      />
    );
  if (onSignInPage && peopleSignIn(answered?.identityMode)) return <ToStart />;
  // who is there could not be told: sign-in says so, rather than that the page does not exist
  if (onSignInPage && answered === undefined) return <SignInUnavailable onRetry={() => load(location.pathname)} />;
  if (answered?.identityMode === 'sso' && answered.principal.role === null)
    return (
      <>
        <SessionWatch />
        <NoRolePage person={answered.principal} organization={organization} />
      </>
    );
  if (!atWork && peopleSignIn(answered?.identityMode) && answered?.principal.role != null && answered.sources.length === 0 && !(administrator && (onOverview || onAdminSources || onAdminAudit || onAdminUsers || onAdminBudgets || onAiPrivacy)))
    return (
      <>
        <SessionWatch />
        <NoSourcePage me={answered} organization={organization} administrator={administrator} />
      </>
    );
  return referral !== null && answered?.identityMode === 'sso' ? null : children;
}
