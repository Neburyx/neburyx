import { createHash } from 'node:crypto';
import { ADMIN_AUDIT_DEFAULT_LIMIT, ADMIN_AUDIT_MAX_CHOICES, ADMIN_AUDIT_MAX_DAYS, ADMIN_AUDIT_MAX_LIMIT, ANONYMOUS_ACTOR_ID, SYSTEM_ACTOR_ID, type AdminAuditEvent, type AdminAuditResponse } from '@neburyx/contracts';
import type { AuditViewChoices, AuditViewFilters, AuditViewPosition, AuditViewStore, StoredAuditView } from '../db/audit-view-repository.js';
import { AppError } from '../errors.js';
import type { CursorBinding, CursorCodec } from '../gate/cursor/codec.js';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import type { MappingModel } from '../mapping/model.js';
import { listableViews } from '../registry/readable-sources.js';
import type { AuditSink, PolicyProvider, Principal } from '../seams/seams.js';
import { recordDelivery } from './delivery.js';
import { CHECKED_ACTIONS, CHECKED_ON_EVERY_RESULT, resourceShown, SOURCELESS_ACTIONS, KEPT_REFUSALS } from './view-rules.js';
import { releasedDetails } from './view-details.js';

const TARGET = '/v1/admin/audit';
const DAY_MS = 86_400_000;
// years the database reads as a date, with the day after the last one of them
const DAY = /^(19[7-9]\d|[2-9]\d{3})-\d{2}-\d{2}$/;

interface AuditRange {
  readonly from: string;
  readonly to: string;
  /** The first instant of `from`, and the first one after `to`. */
  readonly since: string;
  readonly before: string;
}

/** The UTC day, or nothing for text that is not one: `2026-02-30` is not a day. */
function dayOf(text: string): number | undefined {
  if (!DAY.test(text)) return undefined;
  const at = Date.parse(`${text}T00:00:00.000Z`);
  return Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== text || text === '9999-12-31' ? undefined : at;
}

/** The days asked for, both included: today where none is named. A range that cannot be read, ends before it starts or is too long is refused and never cut. */
export function auditRangeOf(from: string | undefined, to: string | undefined, now: number): AuditRange {
  const today = new Date(now).toISOString().slice(0, 10);
  const first = dayOf(from ?? to ?? today);
  const last = dayOf(to ?? today);
  if (first === undefined || last === undefined || last < first || (last - first) / DAY_MS >= ADMIN_AUDIT_MAX_DAYS) throw new AppError('INVALID_REQUEST');
  return { from: from ?? to ?? today, to: to ?? today, since: new Date(first).toISOString(), before: new Date(last + DAY_MS).toISOString() };
}

function limitOf(text: string | undefined): number {
  if (text === undefined) return ADMIN_AUDIT_DEFAULT_LIMIT;
  if (!/^[1-9]\d*$/.test(text)) throw new AppError('INVALID_REQUEST');
  const limit = Number(text);
  if (limit > ADMIN_AUDIT_MAX_LIMIT) throw new AppError('QUERY_BUDGET_EXCEEDED', { maxPage: ADMIN_AUDIT_MAX_LIMIT });
  return limit;
}

export interface AuditScope {
  /** The sources whose events the person may see, in order. */
  readonly sourceIds: readonly string[];
  /** Those of them of which something is hidden from the person, or which cannot be decided on. */
  readonly restricted: ReadonlySet<string>;
}

/** What a person may see of the trail now. */
export async function auditScopeOf(deps: Pick<AuditViewDeps, 'policy' | 'mapping' | 'declaredTypesOf'>, principal: Principal): Promise<AuditScope> {
  const { views, unserved } = await listableViews(deps.policy, deps.mapping, principal, deps.declaredTypesOf);
  const granted = new Set(principal.grants?.map((grant) => grant.sourceId));
  const sourceIds = [...views.keys(), ...unserved].filter((id) => granted.has(id)).sort();
  return { sourceIds, restricted: new Set(sourceIds.filter((id) => unserved.has(id) || views.get(id)?.allowlist.hidden !== undefined)) };
}

/** Changes exactly when what a person may see of the trail does. */
export const stampOf = (scope: AuditScope): string => JSON.stringify([scope.sourceIds, [...scope.restricted].sort()]);

/** What the queries of the trail take to leave out what the person may not see. */
export const seenUnder = (scope: AuditScope) => ({ sourceIds: scope.sourceIds, restrictedSourceIds: [...scope.restricted], keptRefusals: Object.entries(KEPT_REFUSALS).map(([action, detail]) => ({ action, detail })), checkedActions: CHECKED_ACTIONS, checkedOnEveryResult: CHECKED_ON_EVERY_RESULT, sourcelessActions: SOURCELESS_ACTIONS });

function actorName(id: string, name: string | null): string {
  if (id === SYSTEM_ACTOR_ID) return 'System';
  if (id === ANONYMOUS_ACTOR_ID) return 'Not signed in';
  return name ?? 'Unknown account';
}

function resourceOf(row: StoredAuditView, restricted: boolean): AdminAuditEvent['resource'] {
  const resource = resourceShown({ type: row.resourceType, ref: row.resourceRef, live: row.resourceIsLive, restricted });
  return resource?.type === 'user' && resource.ref !== null ? { ...resource, name: actorName(resource.ref, row.resourceName) } : resource;
}

/** A stored event as the person may be told of it. */
export function auditEventOf(mapping: MappingModel, row: StoredAuditView, scope: AuditScope): AdminAuditEvent {
  const source = mapping.sources.find((candidate) => candidate.id === row.sourceId);
  const restricted = source === undefined || scope.restricted.has(source.id);
  const role = row.actorRole === 'administrator' || row.actorRole === 'investigator' || row.actorRole === 'viewer' || row.actorRole === 'system' ? row.actorRole : null;
  return {
    id: row.id,
    at: row.at,
    actor: { id: row.actorId, name: actorName(row.actorId, row.actorName) },
    role,
    action: row.action,
    result: row.result,
    caseRef: row.caseRef,
    source: source === undefined ? null : { id: source.id, name: source.id },
    resource: resourceOf(row, restricted),
    ...releasedDetails(row.action, row.detail, restricted, row.transfer),
  };
}

export interface AuditViewDeps {
  readonly cursors: CursorCodec;
  readonly store: AuditViewStore;
  readonly mapping: MappingModel;
  readonly policy: PolicyProvider;
  readonly declaredTypesOf?: DeclaredTypesOf | undefined;
  /** The durable sink: a page is answered only once its event is stored. */
  readonly audit: AuditSink;
  readonly logger: { warn(fields: object, message: string): void };
  readonly clock: () => number;
}

export interface AuditViewCall extends AuditViewFilters {
  readonly principal: Principal;
  readonly traceId: string;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly limit?: string | undefined;
  readonly cursor?: string | undefined;
  /** Refuses the request where the person is no longer who the page was read for. */
  readonly confirm: () => Promise<void>;
}

/** The events a signed-in Administrator may see, newest first. The caller has already decided that the person is one. */
export function createAuditView(deps: AuditViewDeps): (call: AuditViewCall) => Promise<AdminAuditResponse> {
  function choicesOf({ actors, actions }: AuditViewChoices): AdminAuditResponse['choices'] {
    const named = actors.slice(0, ADMIN_AUDIT_MAX_CHOICES).map(({ id, name }) => ({ id, name: actorName(id, name) }));
    return {
      actors: { items: named.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)), complete: actors.length <= ADMIN_AUDIT_MAX_CHOICES },
      actions: { items: actions.slice(0, ADMIN_AUDIT_MAX_CHOICES), complete: actions.length <= ADMIN_AUDIT_MAX_CHOICES },
    };
  }

  return async (call) => {
    const { principal, traceId, cursor, actorId, action, result } = call;
    const range = auditRangeOf(call.from, call.to, deps.clock());
    const limit = limitOf(call.limit);
    const scope = await auditScopeOf(deps, principal);
    const binding: CursorBinding = {
      source: null,
      principal: principal.id,
      policyVersion: `${principal.role}.g${principal.grantsVersion}`,
      filterHash: createHash('sha256').update(JSON.stringify([range.from, range.to, limit, actorId ?? null, action ?? null, result ?? null, stampOf(scope)])).digest('hex'),
      sort: 'at-desc,id-desc',
      target: TARGET,
      targetVersion: '1',
    };
    const after = cursor === undefined ? undefined : positionOf(deps.cursors.verify(cursor, binding));
    const seen = { ...seenUnder(scope), since: range.since, before: range.before };
    const found = await deps.store.listTrailEvents({ ...seen, actorId, action, result, after, limit: limit + 1 });
    const choices = choicesOf(await deps.store.listTrailChoices(seen, ADMIN_AUDIT_MAX_CHOICES + 1));
    const rows = found.slice(0, limit);
    const last = rows.at(-1);
    const page: AdminAuditResponse = {
      from: range.from,
      to: range.to,
      items: rows.map((row) => auditEventOf(deps.mapping, row, scope)),
      nextCursor: found.length > limit && last !== undefined ? deps.cursors.mint(binding, { at: last.at, id: last.id }) : null,
      choices,
    };
    await call.confirm();
    if (stampOf(await auditScopeOf(deps, principal)) !== stampOf(scope)) throw new AppError('CURSOR_INVALIDATED');
    await recordDelivery(deps.audit, { actorId: principal.id, actorRole: principal.role, action: 'audit.list', result: 'success', traceId }, deps.logger);
    return page;
  };
}

function positionOf(position: Readonly<Record<string, unknown>>): AuditViewPosition {
  const { at, id } = position;
  if (typeof at !== 'string' || typeof id !== 'string') throw new AppError('CURSOR_INVALIDATED');
  return { at, id };
}
