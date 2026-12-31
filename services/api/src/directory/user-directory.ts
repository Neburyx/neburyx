import { createHash, createHmac } from 'node:crypto';
import { ADMIN_USERS_DEFAULT_LIMIT, ADMIN_USERS_MAX_LIMIT, adminUsersQuerySchema, adminUsersResponseSchema, type AdminUsersResponse, type ProfileExtension } from '@neburyx/contracts';
import { recordDelivery } from '../audit/delivery.js';
import { AppError } from '../errors.js';
import type { CursorBinding, CursorCodec } from '../gate/cursor/codec.js';
import type { AuditSink, Principal } from '../seams/seams.js';

interface Deps {
  readonly directory: ProfileExtension['userDirectory'];
  /** The sources the caller can read, by the names they see them under; only these are named or counted anywhere in an answer. */
  readonly sources: () => Promise<readonly { readonly id: string; readonly name: string }[]>;
  readonly cursors: CursorCodec;
  /** Keys the mark a cursor carries of its last account's name, so the name cannot be read or guessed from the cursor. */
  readonly markKey: Buffer;
  /** The durable sink: a page is answered only once its event is stored. */
  readonly audit: AuditSink;
  readonly logger: { warn(fields: object, message: string): void };
}

/** One page of the accounts of this identity mode. The caller is an Administrator already; this reads the application's database only. */
export async function userDirectoryPage(deps: Deps, { principal, traceId, query }: { readonly principal: Principal; readonly traceId: string; readonly query: unknown }): Promise<AdminUsersResponse> {
  const parsed = adminUsersQuerySchema.safeParse(query);
  if (!parsed.success) throw new AppError('INVALID_REQUEST');
  const limit = parsed.data.limit === undefined ? ADMIN_USERS_DEFAULT_LIMIT : Number(parsed.data.limit);
  if (limit > ADMIN_USERS_MAX_LIMIT) throw new AppError('QUERY_BUDGET_EXCEEDED', { maxPage: ADMIN_USERS_MAX_LIMIT });
  if (deps.directory === undefined) throw new AppError('INTERNAL_ERROR');
  const sources = [...(await deps.sources())].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const readable = sources.map((source) => source.id).sort();
  const binding: CursorBinding = {
    source: null,
    principal: principal.id,
    policyVersion: `${principal.role}.g${principal.grantsVersion}`,
    filterHash: createHash('sha256').update(JSON.stringify(readable)).digest('hex'),
    sort: 'name',
    target: '/v1/admin/users',
    targetVersion: '1',
  };
  const mark = (id: string, name: string): string => createHmac('sha256', deps.markKey).update(JSON.stringify(['user-directory', id, name])).digest('base64url');
  const position = parsed.data.cursor === undefined ? undefined : deps.cursors.verify(parsed.data.cursor, binding);
  const named = position?.['id'];
  const after = typeof named === 'string' ? named : undefined;
  if (position !== undefined && after === undefined) throw new AppError('CURSOR_INVALIDATED');
  // one more than the page says whether there is a next one
  const read = await deps.directory({ after, limit: limit + 1, readable });
  // a renamed or removed last account has moved in the order, so what follows it is no longer the rest of the list
  if (after !== undefined && (read.anchorName === undefined || mark(after, read.anchorName) !== position?.['mark'])) throw new AppError('CURSOR_INVALIDATED');
  // the sources of a row are taken from the caller's own list, so that a grant the store returned beyond it is in no answer
  const items = read.accounts.slice(0, limit).map(({ id, name, email, role, status, lastActiveAt, signInName, locked, breakGlass, version, grants }) => ({
    id,
    name,
    email,
    role,
    status,
    lastActiveAt,
    signInName,
    locked,
    breakGlass,
    version,
    sources: sources.flatMap((source) => grants.filter((grant) => grant.sourceId === source.id).map(({ viewSensitive }) => ({ sourceId: source.id, name: source.name, viewSensitive }))),
  }));
  const last = items.at(-1);
  const nextCursor = read.accounts.length > limit && last !== undefined ? deps.cursors.mint(binding, { id: last.id, mark: mark(last.id, last.name) }) : null;
  const answer = adminUsersResponseSchema.parse({ mode: read.mode, items, total: { value: read.total, quality: 'exact', scope: 'users' }, ...(read.openInvites === undefined ? {} : { openInvites: read.openInvites }), nextCursor });
  await recordDelivery(deps.audit, { actorId: principal.id, actorRole: principal.role, action: 'user.list', result: 'success', traceId }, deps.logger);
  return answer;
}
