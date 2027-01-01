import { createHash, createHmac } from 'node:crypto';
import { ADMIN_TEAMS_DEFAULT_LIMIT, ADMIN_TEAMS_MAX_LIMIT, adminTeamMembersResponseSchema, adminTeamsQuerySchema, adminTeamsResponseSchema, type AdminTeamMembersResponse, type AdminTeamsResponse, type ProfileExtension } from '@neburyx/contracts';
import { z } from 'zod';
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

interface Ask {
  readonly principal: Principal;
  readonly traceId: string;
  readonly query: unknown;
}

/** The query of a list of this module, its page size checked against the most a page holds. */
function pageQuery(query: unknown): { readonly limit: number; readonly cursor: string | undefined } {
  const parsed = adminTeamsQuerySchema.safeParse(query);
  if (!parsed.success) throw new AppError('INVALID_REQUEST');
  const limit = parsed.data.limit === undefined ? ADMIN_TEAMS_DEFAULT_LIMIT : Number(parsed.data.limit);
  if (limit > ADMIN_TEAMS_MAX_LIMIT) throw new AppError('QUERY_BUDGET_EXCEEDED', { maxPage: ADMIN_TEAMS_MAX_LIMIT });
  return { limit, cursor: parsed.data.cursor };
}

function storeOf(deps: Deps): NonNullable<ReturnType<NonNullable<ProfileExtension['consoleTeams']>>> {
  const store = deps.teams?.();
  if (store === undefined) throw new AppError('INTERNAL_ERROR');
  return store;
}

/** The cursor of one list: the caller's, for this list alone, holding its last row's id and a keyed mark of its name. */
function positions(deps: Deps, principal: Principal, list: string, target: string) {
  const binding: CursorBinding = {
    source: null,
    principal: principal.id,
    policyVersion: `${principal.role}.g${principal.grantsVersion}`,
    filterHash: createHash('sha256').update(list).digest('hex'),
    sort: 'name',
    target,
    targetVersion: '1',
  };
  const mark = (id: string, name: string): string => createHmac('sha256', deps.markKey).update(JSON.stringify([list, id, name])).digest('base64url');
  return {
    read(cursor: string | undefined): { readonly after: string | undefined; unmoved(name: string | undefined): void } {
      const position = cursor === undefined ? undefined : deps.cursors.verify(cursor, binding);
      const named = position?.['id'];
      const after = typeof named === 'string' ? named : undefined;
      if (position !== undefined && after === undefined) throw new AppError('CURSOR_INVALIDATED');
      return {
        after,
        // a renamed or removed last row has moved in the order, so what follows it is no longer the rest of the list
        unmoved(name) {
          if (after !== undefined && (name === undefined || mark(after, name) !== position?.['mark'])) throw new AppError('CURSOR_INVALIDATED');
        },
      };
    },
    next: <T extends { readonly id: string; readonly name: string }>(read: readonly T[], limit: number): string | null => {
      const last = read.slice(0, limit).at(-1);
      return read.length > limit && last !== undefined ? deps.cursors.mint(binding, { id: last.id, mark: mark(last.id, last.name) }) : null;
    },
  };
}

/** One page of the teams of this identity mode. The caller is an Administrator already; this reads the application's database only. */
export async function teamPage(deps: Deps, { principal, traceId, query }: Ask): Promise<AdminTeamsResponse> {
  const { limit, cursor } = pageQuery(query);
  const store = storeOf(deps);
  const pages = positions(deps, principal, 'team-list', '/v1/admin/teams');
  const position = pages.read(cursor);
  // one more than the page says whether there is a next one
  const read = await store.list({ after: position.after, limit: limit + 1 });
  position.unmoved(read.anchorName);
  const answer = adminTeamsResponseSchema.parse({ mode: read.mode, items: read.teams.slice(0, limit), total: { value: read.total, quality: 'exact', scope: 'teams' }, nextCursor: pages.next(read.teams, limit) });
  await recordDelivery(deps.audit, { actorId: principal.id, actorRole: principal.role, action: 'team.list', result: 'success', traceId }, deps.logger);
  return answer;
}

/** One page of the people in one team of this identity mode, for an Administrator already checked. */
export async function teamMembersPage(deps: Deps, { principal, traceId, query, teamId }: Ask & { readonly teamId: string }): Promise<AdminTeamMembersResponse> {
  const parsed = z.uuid().safeParse(teamId);
  if (!parsed.success) throw new AppError('NOT_FOUND');
  const id = parsed.data.toLowerCase();
  const { limit, cursor } = pageQuery(query);
  const store = storeOf(deps);
  const pages = positions(deps, principal, `team-members:${id}`, '/v1/admin/teams/{id}/members');
  const position = pages.read(cursor);
  const read = await store.members({ teamId: id, after: position.after, limit: limit + 1 });
  if (read === undefined) throw new AppError('NOT_FOUND');
  position.unmoved(read.anchorName);
  const answer = adminTeamMembersResponseSchema.parse({ mode: read.mode, version: read.version, items: read.members.slice(0, limit), total: { value: read.total, quality: 'exact', scope: 'members' }, nextCursor: pages.next(read.members, limit) });
  // the event names the team by id: no name and no count of its people is in it
  await recordDelivery(deps.audit, { actorId: principal.id, actorRole: principal.role, action: 'team.members.read', result: 'success', resourceType: 'team', resourceRef: id, traceId }, deps.logger);
  return answer;
}
