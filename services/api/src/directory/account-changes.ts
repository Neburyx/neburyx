import { adminAccountSavedSchema, adminRoleRequestSchema, adminStatusRequestSchema, adminTransferRequestSchema, type AccountChangesStore, type AdminAccountSaved, type OwnerTransferred, type RoleChanged, type StatusChanged } from '@neburyx/contracts';
import { z } from 'zod';
import { investigationMove } from '../db/owner-transfer.js';
import { AppError } from '../errors.js';
import type { Principal } from '../seams/seams.js';

interface Ask {
  readonly principal: Principal;
  readonly traceId: string;
  readonly personId: string;
  readonly body: unknown;
  /** The look at the caller, taken under the lock of the change. */
  readonly confirm: () => Promise<void>;
}

type Refusal = Extract<RoleChanged | StatusChanged | OwnerTransferred, { outcome: 'refused' }>['refusal'];
interface Saved {
  readonly answer: AdminAccountSaved;
  /** Says whether anything was written. */
  readonly changed: boolean;
}

function answered(saved: RoleChanged | StatusChanged | OwnerTransferred): Saved {
  if (saved.outcome !== 'refused') return { answer: adminAccountSavedSchema.parse({ version: saved.version }), changed: saved.outcome === 'saved' };
  const refusal: Refusal = saved.refusal;
  if (refusal === 'unknown-person') throw new AppError('NOT_FOUND');
  if (refusal === 'not-allowed') throw new AppError('ACCESS_DENIED');
  if (refusal === 'not-recorded') throw new AppError('AUDIT_UNAVAILABLE');
  throw new AppError('CONFLICT', { reason: refusal });
}

function asked<Body>(store: AccountChangesStore | undefined, personId: string, schema: z.ZodType<Body>, body: unknown): { readonly store: AccountChangesStore; readonly id: string; readonly body: Body } {
  const id = z.uuid().safeParse(personId);
  if (store === undefined || !id.success) throw new AppError('NOT_FOUND');
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new AppError('INVALID_REQUEST');
  return { store, id: id.data.toLowerCase(), body: parsed.data };
}

/** Sets the role of one local account. The caller is an Administrator already. */
export async function saveRole(store: AccountChangesStore | undefined, { principal, traceId, personId, body, confirm }: Ask): Promise<Saved> {
  const request = asked(store, personId, adminRoleRequestSchema, body);
  return answered(await request.store.setRole({ ...request.body, personId: request.id, actorId: principal.id, traceId, confirm }));
}

/** Disables or enables one local account. The caller is an Administrator already. */
export async function saveStatus(store: AccountChangesStore | undefined, status: 'active' | 'disabled', { principal, traceId, personId, body, confirm }: Ask): Promise<Saved> {
  const request = asked(store, personId, adminStatusRequestSchema, body);
  return answered(await request.store.setStatus({ ...request.body, status, personId: request.id, actorId: principal.id, traceId, confirm }));
}

/** Moves the investigations of one disabled account to another. The caller is an Administrator already; the answer says nothing of what was moved. */
export async function transferInvestigations(store: AccountChangesStore | undefined, { principal, traceId, personId, body, confirm }: Ask): Promise<AdminAccountSaved> {
  const request = asked(store, personId, adminTransferRequestSchema, body);
  const toUserId = request.body.toUserId.toLowerCase();
  const change = { personId: request.id, toUserId, expectedVersion: request.body.expectedVersion, actorId: principal.id, traceId, confirm, move: investigationMove(request.id, toUserId) };
  return answered(await request.store.transferInvestigations(change)).answer;
}
