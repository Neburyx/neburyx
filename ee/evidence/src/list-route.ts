import { createHash } from 'node:crypto';
import {
  EVIDENCE_PACK_INVESTIGATION_LIST_URL,
  EVIDENCE_PACK_LIST_DEFAULT_LIMIT,
  EVIDENCE_PACK_LIST_MAX_LIMIT,
  EVIDENCE_PACK_LIST_URL,
  ExtensionRefusal,
  evidencePackCaptureParamsSchema,
  evidencePackListQuerySchema,
  evidencePackListSchema,
  sourceVersionNow,
  type EvidencePackList,
  type EvidencePackListItem,
  type EvidencePackRecord,
  type EvidencePackStore,
  type EvidenceUnavailableReason,
  type ExtensionRequest,
  type ExtensionRoute,
} from '@neburyx/contracts';

/** The most pages of the store one request reads while it fills a page of the list. */
export const LIST_STORE_PAGES_MAX = 5;

const SORT = 'created-newest';

type ListHeld = { readonly ready: true; readonly store: EvidencePackStore } | { readonly ready: false; readonly reason: Exclude<EvidenceUnavailableReason, 'not-in-this-edition'> };

export interface ListDeps {
  readonly current: () => ListHeld;
  /** The retention period in days, or undefined when none is set. */
  readonly retentionDays: () => number | undefined;
}

const DAY_MS = 86_400_000;

function limitOf(raw: string | undefined): number {
  if (raw === undefined) return EVIDENCE_PACK_LIST_DEFAULT_LIMIT;
  if (!/^[0-9]+$/.test(raw)) throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: 'limit' });
  const limit = Number(raw);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: 'limit' });
  if (limit > EVIDENCE_PACK_LIST_MAX_LIMIT) throw new ExtensionRefusal({ code: 'QUERY_BUDGET_EXCEEDED', maxPage: EVIDENCE_PACK_LIST_MAX_LIMIT });
  return limit;
}

function listOf(url: string, deps: ListDeps, scoped: boolean): ExtensionRoute {
  return {
    method: 'GET',
    url,
    permission: 'principal',
    ...(scoped ? { params: evidencePackCaptureParamsSchema, investigation: { param: 'id', missing: 'NOT_FOUND' as const } } : {}),
    query: evidencePackListQuerySchema,
    responseSchema: evidencePackListSchema,
    answerTags: 'items',
    async handler(request: ExtensionRequest): Promise<EvidencePackList> {
      const query = evidencePackListQuerySchema.parse(request.query ?? {});
      const limit = limitOf(query.limit);
      const held = deps.current();
      if (!held.ready) throw new ExtensionRefusal({ code: 'EVIDENCE_UNAVAILABLE', reason: held.reason });
      const { cursors, investigationLabels } = request;
      if (cursors === undefined || investigationLabels === undefined) throw new Error('the list route is not wired');
      const first = query.cursor === undefined;
      const empty: EvidencePackList = { items: [], nextCursor: null, ...(first ? { count: { value: 0, quality: 'exact', scope: 'evidence-packs' } } : {}) };
      // a person who can no longer capture cannot read a pack either (a role changed after a capture): no record is read for them
      if (request.principalRole !== 'administrator' && request.principalRole !== 'investigator') return empty;
      const investigationId = request.investigation?.id;
      // the investigation of a per-investigation list must still be one the caller may see, of the source the route was resolved for: otherwise the list is not there, not empty
      if (investigationId !== undefined) {
        const [own] = await investigationLabels([investigationId]);
        if (own === undefined || own.sourceId !== request.investigation?.sourceId) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      }
      // a list of one investigation is bound to its source's version, the list of all to the digest over every source
      const version = request.investigation === undefined ? await request.listVersion?.() : await sourceVersionNow(request, request.investigation.sourceId);
      if (version === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      const binding = { version, source: request.investigation?.sourceId ?? null, sort: SORT, filterHash: createHash('sha256').update(JSON.stringify([investigationId ?? null])).digest('hex'), target: url };
      let storeCursor: string | undefined;
      if (query.cursor !== undefined) {
        const position = cursors.verify(query.cursor, binding);
        if (typeof position['after'] !== 'string') throw new ExtensionRefusal({ code: 'CURSOR_INVALIDATED' });
        storeCursor = position['after'];
      }
      // Only the owner of an investigation can capture in it, so what the person made is what they own: the name shown is their own.
      const name = request.principalName ?? '';
      const days = deps.retentionDays();
      const items: EvidencePackListItem[] = [];
      let more = false;
      let rounds = 0;
      while (rounds < LIST_STORE_PAGES_MAX && items.length < limit) {
        rounds += 1;
        const page = await held.store.list({ createdBy: request.principalId, ...(investigationId === undefined ? {} : { investigationId }), limit: limit - items.length, ...(storeCursor === undefined ? {} : { cursor: storeCursor }) });
        const labels = new Map((await investigationLabels([...new Set(page.packs.map((record) => record.investigationId))])).map((label) => [label.id, label]));
        const changed = await held.store.findings(page.packs.map((record) => record.packId));
        for (const record of page.packs) {
          const label = labels.get(record.investigationId);
          if (label === undefined || label.sourceId !== record.sourceId) continue;
          items.push(itemOf(record, label.title, label.caseRef, name, days, changed.has(record.packId)));
        }
        storeCursor = page.nextCursor;
        more = storeCursor !== undefined;
        if (!more) break;
      }
      return {
        items,
        nextCursor: more && storeCursor !== undefined ? cursors.mint(binding, { after: storeCursor }) : null,
        ...(first ? { count: { value: items.length, quality: more ? ('lowerBound' as const) : ('exact' as const), scope: 'evidence-packs' } } : {}),
      };
    },
  };
}

function itemOf(record: EvidencePackRecord, title: string, ref: string | null, name: string, days: number | undefined, changed: boolean): EvidencePackListItem {
  return {
    packId: record.packId,
    investigationId: record.investigationId,
    title,
    ref,
    sourceId: record.sourceId,
    createdAtUtc: record.createdAtUtc,
    createdBy: name,
    sizeBytes: record.sizeBytes,
    ...(days === undefined ? {} : { retentionUntilUtc: new Date(Date.parse(record.createdAtUtc) + days * DAY_MS).toISOString() }),
    signature: changed ? 'stored-copy-changed' : 'signed',
  };
}

/** The two lists: the caller's packs, and the caller's packs of one investigation. */
export function createListRoutes(deps: ListDeps): ExtensionRoute[] {
  return [listOf(EVIDENCE_PACK_LIST_URL, deps, false), listOf(EVIDENCE_PACK_INVESTIGATION_LIST_URL, deps, true)];
}
