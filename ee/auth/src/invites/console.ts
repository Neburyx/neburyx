import type { AuditSink, UserInvitesStore } from '@neburyx/contracts';
import type pg from 'pg';
import { normalizeSignInName } from '../accounts/sign-in-name.js';
import { issueInvite } from './issue.js';
import { listInvites } from './list.js';

interface ConsoleInvites {
  /** Connections apart from those of the sessions: the caller is looked at again while a change holds one. */
  readonly pool: pg.Pool;
  readonly newId: () => string;
  readonly writer: AuditSink;
  readonly publicOrigin: string;
}

/** The invites as the console of a user-based deployment makes them: the same issue as the host command, with the Administrator as issuer. */
export function createConsoleInvites({ pool, newId, writer, publicOrigin }: ConsoleInvites): UserInvitesStore {
  return {
    list: (request) => listInvites(pool, request),
    issue: async ({ name, email, signInName, role, actorId, traceId, confirm }) => {
      const issued = await issueInvite(pool, { signInName: normalizeSignInName(signInName), displayName: name, email, role }, { writer, newId }, { id: actorId, traceId, confirm });
      if (!issued.ok) return { outcome: 'refused', refusal: issued.taken };
      return { outcome: 'created', id: issued.id, link: `${publicOrigin}/invite#t=${issued.token}`, expiresAt: issued.expiresAt };
    },
  };
}
