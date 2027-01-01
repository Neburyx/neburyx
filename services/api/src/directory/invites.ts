import { ADMIN_INVITES_DAYS, ADMIN_INVITES_PAGE, adminInviteCreatedSchema, adminInviteRequestSchema, adminInvitesQuerySchema, adminInvitesResponseSchema, adminRecoveryLinkSchema, adminRecoveryRequestSchema, type AdminInviteCreated, type AdminInvitesResponse, type AdminRecoveryLink, type RecoveryIssue, type UserInvitesStore } from '@neburyx/contracts';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { recordDelivery } from '../audit/delivery.js';
import { AppError } from '../errors.js';
import type { CursorBinding, CursorCodec } from '../gate/cursor/codec.js';
import type { AuditSink, Principal } from '../seams/seams.js';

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

interface ListDeps {
  readonly cursors: CursorCodec;
  /** The durable sink: a page is answered only once its event is stored. */
  readonly audit: AuditSink;
  readonly logger: { warn(fields: object, message: string): void };
}

/** One page of the invites, newest first. The caller is an Administrator already; no answer holds a link or anything it could be made from. */
export async function invitesPage(store: UserInvitesStore | undefined, deps: ListDeps, { principal, traceId, query }: { readonly principal: Principal; readonly traceId: string; readonly query: unknown }): Promise<AdminInvitesResponse> {
  if (store === undefined) throw new AppError('NOT_FOUND');
  const parsed = adminInvitesQuerySchema.safeParse(query);
  if (!parsed.success) throw new AppError('INVALID_REQUEST');
  const issuedBy = parsed.data.issuedBy?.toLowerCase();
  const binding: CursorBinding = {
    source: null,
    principal: principal.id,
    policyVersion: `${principal.role}.g${principal.grantsVersion}`,
    filterHash: createHash('sha256').update(issuedBy === undefined ? 'invites' : `invites issued by ${issuedBy}`).digest('hex'),
    sort: 'newest',
    target: '/v1/admin/invites',
    targetVersion: '1',
  };
  const position = parsed.data.cursor === undefined ? undefined : deps.cursors.verify(parsed.data.cursor, binding);
  const at = position?.['at'];
  const id = position?.['id'];
  if (position !== undefined && (typeof at !== 'string' || typeof id !== 'string')) throw new AppError('CURSOR_INVALIDATED');
  // one more than the page says whether there is a next one
  const read = await store.list({ after: typeof at === 'string' && typeof id === 'string' ? { at, id } : undefined, limit: ADMIN_INVITES_PAGE + 1, days: ADMIN_INVITES_DAYS, issuedBy });
  const shown = read.invites.slice(0, ADMIN_INVITES_PAGE);
  const last = shown.at(-1);
  const answer = adminInvitesResponseSchema.parse({
    items: shown.map(({ id: inviteId, email, signInName, role, issuerName, expiresAt, expired, usedAt }) => ({
      id: inviteId,
      email,
      signInName,
      role,
      issuer: issuerName === null ? { kind: 'host' } : { kind: 'person', name: issuerName },
      expiresAt: expiresAt.toISOString(),
      expired,
      usedAt: usedAt?.toISOString() ?? null,
    })),
    open: { value: read.open, quality: 'exact', scope: 'invites' },
    ...(issuedBy === undefined ? {} : { openRecoveryLinks: { value: read.openRecoveryLinks, quality: 'exact', scope: 'links' } }),
    olderNotShown: read.older,
    nextCursor: read.invites.length > ADMIN_INVITES_PAGE && last !== undefined ? deps.cursors.mint(binding, { at: last.at, id: last.id }) : null,
  });
  await recordDelivery(deps.audit, { actorId: principal.id, actorRole: principal.role, action: 'user.invite.list', result: 'success', traceId }, deps.logger);
  return answer;
}

/** Takes back one open invite; anything else leaves it as it is and writes no event. */
export async function revokeConsoleInvite(store: UserInvitesStore | undefined, { principal, traceId, id, confirm }: { readonly principal: Principal; readonly traceId: string; readonly id: string; readonly confirm: () => Promise<void> }): Promise<void> {
  if (store === undefined || !z.uuid().safeParse(id).success) throw new AppError('NOT_FOUND');
  const revoked = await store.revoke({ id, actorId: principal.id, traceId, confirm });
  if (revoked === 'revoked') return;
  if (revoked === 'unknown') throw new AppError('NOT_FOUND');
  if (revoked === 'not-allowed') throw new AppError('ACCESS_DENIED');
  if (revoked === 'not-recorded') throw new AppError('AUDIT_UNAVAILABLE');
  throw new AppError('CONFLICT', { reason: revoked === 'used' ? 'invite-used' : 'invite-closed' });
}

/** Issues one recovery link. The caller is an Administrator already; the answer holds the link and nothing keeps it. */
export async function recoveryLink(store: UserInvitesStore | undefined, purpose: RecoveryIssue['purpose'], { principal, traceId, personId, body, confirm }: Ask & { readonly personId: string }): Promise<AdminRecoveryLink> {
  const id = z.uuid().safeParse(personId);
  if (store === undefined || !id.success) throw new AppError('NOT_FOUND');
  if (!adminRecoveryRequestSchema.safeParse(body).success) throw new AppError('INVALID_REQUEST');
  const issued = await store.recover({ personId: id.data.toLowerCase(), purpose, actorId: principal.id, traceId, confirm });
  if (issued.outcome === 'created') return adminRecoveryLinkSchema.parse({ link: issued.link, expiresAt: issued.expiresAt.toISOString() });
  if (issued.refusal === 'unknown-person') throw new AppError('NOT_FOUND');
  if (issued.refusal === 'not-allowed') throw new AppError('ACCESS_DENIED');
  if (issued.refusal === 'not-recorded') throw new AppError('AUDIT_UNAVAILABLE');
  throw new AppError('CONFLICT', { reason: issued.refusal });
}
