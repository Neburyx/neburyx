import { createHash, createHmac } from 'node:crypto';
import { ADMIN_TEAMS_DEFAULT_LIMIT, ADMIN_TEAMS_MAX_LIMIT, adminTeamsQuerySchema, adminTeamsResponseSchema, type AdminTeamsResponse, type ProfileExtension } from '@neburyx/contracts';
import { recordDelivery } from '../audit/delivery.js';
import { AppError } from '../errors.js';
import type { CursorBinding, CursorCodec } from '../gate/cursor/codec.js';
import type { AuditSink, Principal } from '../seams/seams.js';

interface Deps {
  readonly teams: ProfileExtension['consoleTeams'];
  readonly cursors: CursorCodec;
  /** Keys the mark a cursor carries of its last team's name, so the name cannot be read or guessed from the cursor. */
  readonly markKey: Buffer;
  /** The durable sink: a page is answered only once its event is stored. */
  readonly audit: AuditSink;
  readonly logger: { warn(fields: object, message: string): void };
}

/** One page of the teams of this identity mode. The caller is an Administrator already; this reads the application's database only. */
export async function teamPage(deps: Deps, { principal, traceId, query }: { readonly principal: Principal; readonly traceId: string; readonly query: unknown }): Promise<AdminTeamsResponse> {
  const parsed = adminTeamsQuerySchema.safeParse(query);
  if (!parsed.success) throw new AppError('INVALID_REQUEST');
  const limit = parsed.data.limit === undefined ? ADMIN_TEAMS_DEFAULT_LIMIT : Number(parsed.data.limit);
  if (limit > ADMIN_TEAMS_MAX_LIMIT) throw new AppError('QUERY_BUDGET_EXCEEDED', { maxPage: ADMIN_TEAMS_MAX_LIMIT });
  const store = deps.teams?.();
  if (store === undefined) throw new AppError('INTERNAL_ERROR');
  const binding: CursorBinding = {
    source: null,
    principal: principal.id,
    policyVersion: `${principal.role}.g${principal.grantsVersion}`,
    filterHash: createHash('sha256').update('teams').digest('hex'),
    sort: 'name',
    target: '/v1/admin/teams',
    targetVersion: '1',
  };
  const mark = (id: string, name: string): string => createHmac('sha256', deps.markKey).update(JSON.stringify(['team-list', id, name])).digest('base64url');
  const position = parsed.data.cursor === undefined ? undefined : deps.cursors.verify(parsed.data.cursor, binding);
  const named = position?.['id'];
  const after = typeof named === 'string' ? named : undefined;
  if (position !== undefined && after === undefined) throw new AppError('CURSOR_INVALIDATED');
  // one more than the page says whether there is a next one
  const read = await store.list({ after, limit: limit + 1 });
  // a renamed or removed last team has moved in the order, so what follows it is no longer the rest of the list
  if (after !== undefined && (read.anchorName === undefined || mark(after, read.anchorName) !== position?.['mark'])) throw new AppError('CURSOR_INVALIDATED');
  const items = read.teams.slice(0, limit);
  const last = items.at(-1);
  const nextCursor = read.teams.length > limit && last !== undefined ? deps.cursors.mint(binding, { id: last.id, mark: mark(last.id, last.name) }) : null;
  const answer = adminTeamsResponseSchema.parse({ mode: read.mode, items, total: { value: read.total, quality: 'exact', scope: 'teams' }, nextCursor });
  await recordDelivery(deps.audit, { actorId: principal.id, actorRole: principal.role, action: 'team.list', result: 'success', traceId }, deps.logger);
  return answer;
}
