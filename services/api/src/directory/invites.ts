import { adminInviteCreatedSchema, adminInviteRequestSchema, type AdminInviteCreated, type UserInvitesStore } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import type { Principal } from '../seams/seams.js';

interface Ask {
  readonly principal: Principal;
  readonly traceId: string;
  readonly body: unknown;
  /** The look at the caller, taken while their account is held. */
  readonly confirm: () => Promise<void>;
}

/** Invites one person. The caller is an Administrator already; the answer holds the link and nothing keeps it. */
export async function inviteUser(store: UserInvitesStore | undefined, { principal, traceId, body, confirm }: Ask): Promise<AdminInviteCreated> {
  if (store === undefined) throw new AppError('NOT_FOUND');
  const parsed = adminInviteRequestSchema.safeParse(body);
  if (!parsed.success) throw new AppError('INVALID_REQUEST');
  const issued = await store.issue({ ...parsed.data, actorId: principal.id, traceId, confirm });
  if (issued.outcome === 'created') return adminInviteCreatedSchema.parse({ id: issued.id, link: issued.link, expiresAt: issued.expiresAt.toISOString() });
  if (issued.refusal === 'not-allowed') throw new AppError('ACCESS_DENIED');
  if (issued.refusal === 'not-recorded') throw new AppError('AUDIT_UNAVAILABLE');
  throw new AppError('CONFLICT', { reason: issued.refusal === 'name-in-use' ? 'sign-in-name-in-use' : 'invite-open' });
}
