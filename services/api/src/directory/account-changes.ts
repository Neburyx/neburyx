import { adminAccountSavedSchema, adminRoleRequestSchema, type AccountChangesStore, type AdminAccountSaved } from '@neburyx/contracts';
import { z } from 'zod';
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

/** Sets the role of one local account. The caller is an Administrator already; `changed` says whether anything was written. */
export async function saveRole(store: AccountChangesStore | undefined, { principal, traceId, personId, body, confirm }: Ask): Promise<{ readonly answer: AdminAccountSaved; readonly changed: boolean }> {
  const id = z.uuid().safeParse(personId);
  if (store === undefined || !id.success) throw new AppError('NOT_FOUND');
  const parsed = adminRoleRequestSchema.safeParse(body);
  if (!parsed.success) throw new AppError('INVALID_REQUEST');
  const saved = await store.setRole({ ...parsed.data, personId: id.data.toLowerCase(), actorId: principal.id, traceId, confirm });
  if (saved.outcome !== 'refused') return { answer: adminAccountSavedSchema.parse({ version: saved.version }), changed: saved.outcome === 'saved' };
  if (saved.refusal === 'unknown-person') throw new AppError('NOT_FOUND');
  if (saved.refusal === 'not-allowed') throw new AppError('ACCESS_DENIED');
  if (saved.refusal === 'not-recorded') throw new AppError('AUDIT_UNAVAILABLE');
  throw new AppError('CONFLICT', { reason: saved.refusal });
}
