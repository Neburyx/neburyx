import { adminUserGrantsRequestSchema, adminUserGrantsResponseSchema, adminUserGrantsSavedSchema, type AdminUserGrantsResponse, type AdminUserGrantsSaved, type ConflictReason, type ProfileExtension } from '@neburyx/contracts';
import { z } from 'zod';
import { recordDelivery } from '../audit/delivery.js';
import { AppError } from '../errors.js';
import { maskValue } from '../gate/redact/mask.js';
import type { AuditSink, Principal } from '../seams/seams.js';

interface Deps {
  readonly accountKind: ProfileExtension['directoryAccountKind'];
  readonly store: ProfileExtension['personGrants'];
  /** Every configured source by id and alias, whether or not the caller may read it: what an Administrator may assign. */
  readonly sources: () => Promise<readonly { readonly id: string; readonly name: string }[]>;
  /** The durable sink: the grants are answered only once their event is stored. */
  readonly audit: AuditSink;
  readonly logger: { warn(fields: object, message: string): void };
}

interface Ask {
  readonly principal: Principal;
  readonly traceId: string;
  readonly personId: string;
}

/** Two values nobody has, which show a Viewer's administrator what a masked answer looks like. */
const PREVIEW = { email: 'jordan.example@example.com', phone: '+1 555 010 0142' } as const;

const REASONS = { 'grants-changed': 'grants-changed', 'source-not-configured': 'source-not-configured', 'person-disabled': 'person-disabled', 'sensitive-not-allowed': 'sensitive-not-allowed' } as const satisfies Record<string, ConflictReason>;

/** The person as one the editor may open: an account of this mode's directory other than the emergency one, which is refused the same whatever is sent. */
async function editable(deps: Deps, personId: string): Promise<{ readonly store: NonNullable<Deps['store']>; readonly id: string }> {
  if (deps.accountKind === undefined || deps.store === undefined) throw new AppError('INTERNAL_ERROR');
  const parsed = z.uuid().safeParse(personId);
  if (!parsed.success) throw new AppError('NOT_FOUND');
  const id = parsed.data.toLowerCase();
  const kind = await deps.accountKind(id);
  if (kind === undefined) throw new AppError('NOT_FOUND');
  if (kind === 'emergency') throw new AppError('CONFLICT', { reason: 'not-editable' });
  return { store: deps.store, id };
}

/** What a person holds on each configured source. The caller is an Administrator already; this reads the application's database only. */
export async function personGrants(deps: Deps, { principal, traceId, personId }: Ask): Promise<AdminUserGrantsResponse> {
  const { store, id } = await editable(deps, personId);
  const sources = [...(await deps.sources())].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const read = await store.read(id);
  if (read === undefined) throw new AppError('NOT_FOUND');
  const held = new Map(read.grants.map((grant) => [grant.sourceId, grant.viewSensitive]));
  const configured = new Set(sources.map((source) => source.id));
  const answer = adminUserGrantsResponseSchema.parse({
    userId: id,
    role: read.role,
    disabled: read.disabled,
    version: read.version,
    sources: sources.map((source) => ({ sourceId: source.id, name: source.name, held: held.has(source.id), sensitive: held.get(source.id) ?? false })),
    keptElsewhere: read.grants.some((grant) => !configured.has(grant.sourceId)),
    ...(read.role === 'viewer' ? { preview: { email: maskValue(PREVIEW.email, 'email'), phone: maskValue(PREVIEW.phone, 'phone') } } : {}),
  });
  // the event names the person and no source: how many are configured is not in it either
  await recordDelivery(deps.audit, { actorId: principal.id, actorRole: principal.role, action: 'user.grants.read', result: 'success', resourceType: 'user', resourceRef: id, traceId }, deps.logger);
  return answer;
}

/** Changes the sources a person may read. `confirm` is the look at the caller, taken under the lock of the change. */
export async function savePersonGrants(deps: Deps, { principal, traceId, personId, body, confirm }: Ask & { readonly body: unknown; readonly confirm: () => Promise<void> }): Promise<AdminUserGrantsSaved> {
  const { store, id } = await editable(deps, personId);
  const parsed = adminUserGrantsRequestSchema.safeParse(body);
  if (!parsed.success) throw new AppError('INVALID_REQUEST');
  const configured = (await deps.sources()).map((source) => source.id);
  const saved = await store.save({ personId: id, actorId: principal.id, traceId, expectedVersion: parsed.data.expectedVersion, changes: parsed.data.changes, configured, confirm });
  if (saved.outcome === 'saved') return adminUserGrantsSavedSchema.parse({ version: saved.version });
  if (saved.refusal === 'unknown-person') throw new AppError('NOT_FOUND');
  if (saved.refusal === 'not-allowed') throw new AppError('ACCESS_DENIED');
  if (saved.refusal === 'not-recorded') throw new AppError('AUDIT_UNAVAILABLE');
  throw new AppError('CONFLICT', { reason: REASONS[saved.refusal] });
}
