import type { ApiClient } from '../api/client.js';
import type { DraftSync } from '../draft/draft-sync.js';
import type { SessionChannel } from './session-channel.js';
import { SIGN_IN_PATH } from './sign-in-path.js';

/** `other-person`: the browser's session is another person's by now, which was left alone. */
type ServerOutcome = 'out' | 'stayed' | 'other-person';

/** Ends the session on the server. A sign-out that is turned away is sent once more when `/v1/me` still names the same person: their session token was replaced. */
export async function endSession(client: Pick<ApiClient, 'signOut' | 'getMe'>, principalId: string): Promise<ServerOutcome> {
  const first = await client.signOut();
  if (first === 'ended') return 'out';
  if (first === 'failed') return 'stayed';
  const me = await client.getMe();
  if (!me.ok) return me.failure.code === 'UNAUTHENTICATED' ? 'out' : 'stayed';
  if (me.value.principal.id !== principalId) return 'other-person';
  const second = await client.signOut();
  return second === 'ended' || second === 'no-session' ? 'out' : 'stayed';
}

/** `unsaved`: changes could not be written, so nothing was ended; `failed`: the session lives. */
export type SignOutResult = 'left' | 'unsaved' | 'failed';

/** A route of the server that goes on to the identity provider and comes back to sign-in. */
const PROVIDER_SIGN_OUT = '/v1/auth/oidc/logout';

export interface SignOutDeps {
  readonly client: Pick<ApiClient, 'signOut' | 'getMe'>;
  readonly draft: DraftSync;
  readonly principalId: string;
  /** The person signed in at an identity provider, whose session ends after ours. */
  readonly atProvider: boolean;
  /** Where a person whose session ended here signs in again. */
  readonly signInPath?: string;
  readonly channel: Pick<SessionChannel, 'tell'>;
  readonly leave: (to: string) => void;
}

/** The drafts whose person has been told once that changes could not be saved: signing out again drops them. */
const told = new WeakSet<DraftSync>();

/** Remembers that the person was told, until a write is taken, what was held is dropped, or nothing is wrong any more. */
function remember(draft: DraftSync): void {
  if (told.has(draft)) return;
  told.add(draft);
  const forget = (): void => {
    told.delete(draft);
    for (const stop of stops) stop();
  };
  const stops = [
    draft.status.subscribe(() => {
      if (draft.status.getState().kind === 'idle') forget();
    }),
    draft.cleared.subscribe(forget),
  ];
}

export async function signOutHere({ client, draft, principalId, atProvider, signInPath = SIGN_IN_PATH, channel, leave }: SignOutDeps): Promise<SignOutResult> {
  const discard = told.has(draft);
  // what can still be written is written also after a warning: only what a write does not take is dropped
  let held = await draft.hold({ discardPending: false });
  if (discard && held.kind === 'failed') held = await draft.hold({ discardPending: true });
  const release = (): void => {
    if (held.kind === 'held') held.hold.release();
  };
  const { kind } = draft.status.getState();
  if (!discard && (held.kind === 'failed' || held.kind === 'conflict' || kind === 'failing' || kind === 'rejected' || kind === 'conflict' || draft.holdsUnsaved())) {
    remember(draft);
    release();
    return 'unsaved';
  }
  const outcome = await endSession(client, principalId);
  if (outcome === 'stayed') {
    release();
    return 'failed';
  }
  if (outcome === 'out') channel.tell({ kind: 'signed-out' });
  // told once already, or nothing to tell: leaving asks nothing more
  draft.dropUnsaved();
  leave(outcome === 'out' ? (atProvider ? PROVIDER_SIGN_OUT : signInPath) : '/');
  return 'left';
}
