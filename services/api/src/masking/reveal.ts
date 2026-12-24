import { parseEdgeRefSegment, parseSourceLinkSegment, REVEAL_MARKER_HEADER, type AuditSink } from '@neburyx/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppStore } from '../app-store.js';
import { recordDelivery } from '../audit/delivery.js';
import { principalOf } from '../identity/request-principal.js';
import { sourceViewOf } from '../gate/source-view.js';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import type { MappingModel } from '../mapping/model.js';
import { restrictionKeyOf, type Restriction } from '../mapping/narrow.js';
import type { SourceFrom } from './floor.js';
import { createRevealMarks } from './reveal-marks.js';

export const SENSITIVE_ACCESS_ACTION = 'sensitive.access';

/** The source a reveal is asked of, and what the decision on it says of the request's person. */
export interface RevealedSource {
  readonly sourceId: string;
  readonly policyVersion: string;
  readonly restriction: Restriction | undefined;
}

/** What the masking floor needs to permit a reveal: the source a request reads, and the event that must be stored first. */
export interface RevealRecorder {
  readonly declaredTypesOf: DeclaredTypesOf | undefined;
  /** The source the request reads, when it can be told before the handler runs. */
  sourceOf(from: SourceFrom, request: FastifyRequest): Promise<{ readonly sourceId: string; readonly configured: boolean } | undefined>;
  /** Stores the event of the reveal of this source, once for the turn of the switch the request names unless it is to have its own, or refuses the request with `AUDIT_UNAVAILABLE`. */
  record(request: FastifyRequest, source: RevealedSource, ownEvent: boolean): Promise<void>;
  /** Notes that a person asked for values of a source they may read and may not reveal. A loss of this event changes nothing: they are answered masked either way. */
  refused(request: FastifyRequest, source: RevealedSource): Promise<void>;
}

/** The records a request may name, each read only as the person who names it may: what they may not have, or what does not exist, answers `undefined`. */
export type RevealRecords = Pick<AppStore, 'readExport' | 'readInvestigation' | 'readRunnablePattern'> & {
  /** The lookup approval a token carries while it holds; anything else is `undefined`. */
  openApproval(token: string): { readonly actorId: string; readonly sourceId: string } | undefined;
};

const RECORD_ID = z.uuid();

const fieldOf = (value: unknown, name: string): unknown => (typeof value === 'object' && value !== null && name in value ? Reflect.get(value, name) : undefined);

/** Whether a `sourceId` anywhere in the value names another source. */
function namesAnother(value: unknown, sourceId: string): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null) continue;
    for (const [key, inner] of Object.entries(next)) {
      if (key === 'sourceId' && inner !== sourceId) return true;
      pending.push(inner);
    }
  }
  return false;
}

/** The `sourceId` of a body, when no `sourceId` deeper in it names another: a request that names two is left for its route to refuse. */
function sourceOfBody(body: unknown): string | undefined {
  const named = fieldOf(body, 'sourceId');
  return typeof named === 'string' && !namesAnother(body, named) ? named : undefined;
}

const textOf = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** The source of the lookup approval a request sends, when it is this person's own, unaltered and unexpired; any other is refused by its route as it is. */
function approvedSource(request: FastifyRequest, records: RevealRecords): string | undefined {
  const token = textOf(fieldOf(request.body, 'approvalToken'));
  const approval = token === undefined ? undefined : records.openApproval(token);
  return approval?.actorId === principalOf(request).id ? approval.sourceId : undefined;
}

/** The source of the export a download names, when it is this person's and its file was made with values; a masked file has nothing to reveal. */
async function valuedExportSource(request: FastifyRequest, records: RevealRecords): Promise<string | undefined> {
  const id = RECORD_ID.safeParse(fieldOf(request.params, 'id'));
  if (!id.success) return undefined;
  const found = await records.readExport(id.data, principalOf(request).id);
  return found === undefined || found.row.masked || found.row.status !== 'ready' ? undefined : found.investigation?.sourceId;
}

/** The source this request names, before its handler runs; `undefined` when it names none that can be told, and the route then answers as it would anyway. */
async function namedSource(from: SourceFrom, request: FastifyRequest, records: RevealRecords): Promise<unknown> {
  if (from === 'path') return fieldOf(request.params, 'sourceId');
  if (from === 'body') return sourceOfBody(request.body);
  if (from === 'edge-ref') return parseEdgeRefSegment(textOf(fieldOf(request.params, 'ref')) ?? '')?.sourceId;
  if (from === 'link-ref') return parseSourceLinkSegment(textOf(fieldOf(request.params, 'ref')) ?? '')?.ref.sourceId;
  if (from === 'approval') return approvedSource(request, records);
  if (from === 'export-file') return valuedExportSource(request, records);
  if (from !== 'investigation' && from !== 'body-investigation' && from !== 'pattern') return undefined;
  const id = RECORD_ID.safeParse(from === 'body-investigation' ? fieldOf(request.body, 'investigationId') : fieldOf(request.params, 'id'));
  if (!id.success) return undefined;
  const principal = principalOf(request);
  if (from !== 'pattern') {
    const sourceId = (await records.readInvestigation(id.data, principal.id))?.investigation.sourceId;
    // a body that names another source than the record's is left for the route to refuse
    return sourceId !== undefined && namesAnother(request.body, sourceId) ? undefined : sourceId;
  }
  return (await records.readRunnablePattern(id.data, principal.id))?.sourceId;
}

/** The keys the mapping marks `pii` on a source, as `<entity type>.<property>`: what a reveal of the source uncovers for this person, so nothing of what is hidden from them. */
function revealedFieldsOf(mapping: MappingModel, { sourceId, restriction }: RevealedSource): string[] {
  const source = mapping.sources.find((each) => each.id === sourceId);
  return (source === undefined ? [] : sourceViewOf(source, restriction).source.entities).flatMap((entity) => entity.pii.map((property) => `${entity.type}.${property}`)).sort();
}

const MARKER = z.uuid();

/** The turn of the switch a request says it belongs to; `undefined`, so that it is recorded on its own, when it says none that can be used. */
function markerOf(request: FastifyRequest): string | undefined {
  const marker = MARKER.safeParse(request.headers[REVEAL_MARKER_HEADER]);
  return marker.success ? marker.data : undefined;
}

export function createRevealRecorder(deps: {
  readonly mapping: MappingModel;
  /** The durable writer of the events of reads; never the queued sink. */
  readonly audit: AuditSink;
  /** The writer of the events that hold no answer back. */
  readonly refusals: AuditSink;
  readonly logger: { warn(fields: object, message: string): void };
  readonly records: RevealRecords;
  readonly declaredTypesOf: DeclaredTypesOf | undefined;
}): RevealRecorder {
  const marks = createRevealMarks();
  const eventOf = (request: FastifyRequest, source: RevealedSource, result: 'success' | 'denied') => {
    const principal = principalOf(request);
    return { actorId: principal.id, actorRole: principal.role, action: SENSITIVE_ACCESS_ACTION, result, sourceId: source.sourceId, traceId: request.id, detail: { sensitiveAccess: { fields: revealedFieldsOf(deps.mapping, source) } } };
  };
  return {
    declaredTypesOf: deps.declaredTypesOf,
    async sourceOf(from, request) {
      const named = await namedSource(from, request, deps.records);
      return typeof named === 'string' ? { sourceId: named, configured: deps.mapping.sources.some((source) => source.id === named) } : undefined;
    },
    async record(request, source, ownEvent) {
      const marker = ownEvent ? undefined : markerOf(request);
      const key = marker === undefined ? undefined : JSON.stringify([principalOf(request).id, source.sourceId, source.policyVersion, restrictionKeyOf(source.restriction), marker]);
      await marks.once(key, () => recordDelivery(deps.audit, eventOf(request, source, 'success'), deps.logger));
    },
    async refused(request, source) {
      await deps.refusals.record(eventOf(request, source, 'denied')).catch(() => deps.logger.warn({ event: 'reveal.audit_failed', traceId: request.id }, 'the refusal of a reveal could not be stored'));
    },
  };
}
