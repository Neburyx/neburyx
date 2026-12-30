import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { MeResponse } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { leavePage } from '../session/leave-page.js';
import { sessionChannel } from '../session/session-channel.js';
import { isEmergencyAccount, signInPathOf } from '../session/sign-in-path.js';
import { signOutHere } from '../session/sign-out.js';
import { ADMIN_PATH } from '../shell/navigation.js';
import { ROLE_NAMES } from '../shell/person.js';
import { useClientState } from '../state/context.js';
import { AuthFailure, AuthPage } from './auth-page.js';
import { NO_ROLE_COPY, NO_SOURCE_COPY } from './copy.js';
import { SignInState } from './state-card.js';

interface DeniedProps {
  readonly copy: typeof NO_ROLE_COPY | typeof NO_SOURCE_COPY;
  readonly administrator?: boolean;
  readonly personId: string;
  /** Who is signed in, one line each. */
  readonly lines: readonly string[];
  /** The person signed in at an identity provider, whose session ends after ours. */
  readonly atProvider: boolean;
  /** Where a person whose session ended here signs in again. */
  readonly signInPath?: string;
}

function DeniedPage({ copy, personId, lines, atProvider, signInPath, administrator = false }: DeniedProps) {
  const client = useApiClient();
  const state = useClientState();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const overview = useRef<HTMLAnchorElement>(null);
  useEffect(() => (overview.current ?? button.current)?.focus(), []);

  const signOut = async (): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailed(false);
    const draft = draftSyncOf(state, client);
    const result = await signOutHere({ client, draft, principalId: personId, atProvider, ...(signInPath === undefined ? {} : { signInPath }), channel: sessionChannel(), leave: (to) => leavePage(to, draft) });
    if (result === 'left') return;
    sending.current = false;
    setBusy(false);
    setFailed(true);
  };

  return (
    <AuthPage organization={undefined}>
      <SignInState icon="shield-off" chip={copy.chip} title={copy.title} text={administrator ? 'You can open the admin console without a source grant.' : copy.text}>
        <p className="auth-person">
          {lines.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </p>
        <AuthFailure text={failed ? copy.signOutFailed : undefined} />
        <p className="auth-state-actions">
          {administrator ? (
            <Link
              ref={overview}
              to={ADMIN_PATH}
              aria-disabled={busy || undefined}
              tabIndex={busy ? -1 : undefined}
              onClick={(event) => {
                if (busy) event.preventDefault();
              }}
            >
              Open Overview
            </Link>
          ) : null}
          <button ref={button} type="button" className="secondary" aria-busy={busy} onClick={() => void signOut()}>
            {copy.signOut}
          </button>
        </p>
      </SignInState>
    </AuthPage>
  );
}

const linesOf = (name: string, organization: string | undefined): readonly string[] => (organization === undefined ? [name] : [name, organization]);

/** A person whose groups at the identity provider give no role. */
export function NoRolePage({ person, organization }: { readonly person: MeResponse['principal']; readonly organization: string | undefined }) {
  return <DeniedPage copy={NO_ROLE_COPY} personId={person.id} lines={linesOf(person.displayName, organization)} atProvider />;
}

/** A person with a role and no grant on any source. */
export function NoSourcePage({ me, organization, administrator }: { readonly me: MeResponse; readonly organization: string | undefined; readonly administrator: boolean }) {
  const { principal } = me;
  const name = principal.role === null ? principal.displayName : `${principal.displayName} · ${ROLE_NAMES[principal.role]}`;
  return <DeniedPage administrator={administrator} copy={NO_SOURCE_COPY} personId={principal.id} lines={linesOf(name, organization)} atProvider={me.identityMode === 'sso' && !isEmergencyAccount(me)} signInPath={signInPathOf(me)} />;
}
