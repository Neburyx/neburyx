import { useEffect, useRef, useState } from 'react';
import type { MeResponse } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { leavePage } from '../session/leave-page.js';
import { sessionChannel } from '../session/session-channel.js';
import { signOutHere } from '../session/sign-out.js';
import { useClientState } from '../state/context.js';
import { AuthFailure, AuthPage } from './auth-page.js';
import { NO_ROLE_COPY } from './copy.js';
import { SignInState } from './state-card.js';

/** A person who has signed in at the identity provider and whose groups give no role: they can see who they are and sign out. */
export function NoRolePage({ person, organization }: { readonly person: MeResponse['principal']; readonly organization: string | undefined }) {
  const client = useApiClient();
  const state = useClientState();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current?.focus(), []);

  const signOut = async (): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailed(false);
    const draft = draftSyncOf(state, client);
    const result = await signOutHere({ client, draft, principalId: person.id, atProvider: true, channel: sessionChannel(), leave: (to) => leavePage(to, draft) });
    if (result === 'left') return;
    sending.current = false;
    setBusy(false);
    setFailed(true);
  };

  return (
    <AuthPage organization={undefined}>
      <SignInState icon="shield-off" chip={NO_ROLE_COPY.chip} title={NO_ROLE_COPY.title} text={NO_ROLE_COPY.text}>
        <p className="auth-person">
          <span>{person.displayName}</span>
          {organization === undefined ? null : <span>{organization}</span>}
        </p>
        <AuthFailure text={failed ? NO_ROLE_COPY.signOutFailed : undefined} />
        <p className="auth-state-actions">
          <button ref={button} type="button" className="secondary" aria-busy={busy} onClick={() => void signOut()}>
            {NO_ROLE_COPY.signOut}
          </button>
        </p>
      </SignInState>
    </AuthPage>
  );
}
