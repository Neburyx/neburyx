import type { SourceLinkRef } from '@neburyx/contracts';
import type { FastifyBaseLogger } from 'fastify';
import { recordDelivery } from '../audit/delivery.js';
import { AppError, RequestCancelled, HiddenTypeRefusal } from '../errors.js';
import type { EdgeReader } from '../edges/edge-reader.js';
import type { EntityReader } from '../entities/entity-reader.js';
import type { SourceAccess } from '../investigations/source-access.js';
import { buildLinkAddress } from '../mapping/link-address.js';
import { isKeyed, type MappingModel, type SourceModel } from '../mapping/model.js';
import type { ReferenceKeys } from '../reference/keys.js';
import { readToken } from '../reference/token.js';
import type { AuditEvent, AuditResult, AuditSink, Principal } from '../seams/seams.js';

const SOURCE_LINK_AUDIT_ACTION = 'source.link';

interface SourceLinkRequest {
  readonly traceId: string;
  readonly principal: Principal;
  readonly link: SourceLinkRef;
  /** Set for a stored edge: the record to open. */
  readonly record?: string | undefined;
  readonly mask: boolean;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly signal?: AbortSignal;
}

export interface SourceLinkService {
  /** The address to redirect to. The success audit event is written first; every refusal is the same `NOT_FOUND`. */
  open(request: SourceLinkRequest): Promise<string>;
  /** For a request that is not the application's own navigation: records `denied` and throws that same `NOT_FOUND`. */
  refuseNavigation(request: Pick<SourceLinkRequest, 'traceId' | 'principal' | 'link'>): Promise<never>;
}

interface Deps {
  readonly access: SourceAccess;
  readonly mapping: Pick<MappingModel, 'sources'>;
  readonly entities: EntityReader;
  readonly edges: EdgeReader;
  readonly audit: AuditSink;
  readonly references: ReferenceKeys;
  readonly logger: Pick<FastifyBaseLogger, 'warn'>;
}

const SAME_SITE = new Set(['same-origin', 'none']);

const headerText = (value: string | string[] | undefined): string => (Array.isArray(value) ? value.join(',') : (value ?? '')).toLowerCase();

/** A request a page of another site started, or a browser's prefetch: neither is a person choosing the link. */
function isNotAClick(headers: SourceLinkRequest['headers']): boolean {
  const site = headerText(headers['sec-fetch-site']);
  if (site !== '' && !SAME_SITE.has(site)) return true;
  return headerText(headers['sec-purpose']).includes('prefetch') || headerText(headers['purpose']).includes('prefetch');
}

const refused = (): AppError => new AppError('NOT_FOUND');

function resultOf(error: unknown): AuditResult | undefined {
  if (error instanceof RequestCancelled) return undefined;
  if (error instanceof HiddenTypeRefusal) return 'denied';
  if (error instanceof AppError && (error.code === 'NOT_FOUND' || error.code === 'INVALID_REQUEST')) return 'refused';
  return 'failed';
}

export function createSourceLinkService(deps: Deps): SourceLinkService {
  const event = (request: SourceLinkRequest, result: AuditResult, sourceId: string, detail: AuditEvent['detail']): AuditEvent => ({
    actorId: request.principal.id,
    actorRole: request.principal.role,
    action: SOURCE_LINK_AUDIT_ACTION,
    result,
    sourceId,
    traceId: request.traceId,
    ...(detail === undefined ? {} : { detail }),
  });

  /** What the event says was asked for. A type the mapping does not declare is whatever the link holds, so it is not kept. */
  function detailOf(link: SourceLinkRef): AuditEvent['detail'] {
    const source = deps.mapping.sources.find((candidate) => candidate.id === link.ref.sourceId);
    const [target, type, declared] = link.form === 'entity' ? (['entity', link.ref.entityType, source?.entities] as const) : (['evidence', link.ref.type, source?.relationships] as const);
    return declared?.some((candidate) => candidate.type === type) === true ? { target, type } : { target };
  }

  async function recordFailure(request: SourceLinkRequest, error: unknown, sourceId: string, detail: AuditEvent['detail']): Promise<void> {
    const result = resultOf(error);
    if (result === undefined) return;
    // a refusal keeps its own answer and the loss of its event is logged, `NOT_FOUND` excepted: a record that is not there answers that the audit is unavailable, so every "not found" here does
    try {
      await deps.audit.record(event(request, result, sourceId, detail));
    } catch {
      deps.logger.warn({ event: 'source_link.audit_failed', traceId: request.traceId }, 'the event of a refused source link could not be stored');
      if (error instanceof AppError && error.code === 'NOT_FOUND') throw new AppError('AUDIT_UNAVAILABLE');
    }
  }

  /** `source` is what the person sees of it, so for a person something is hidden from a type that is not there may be a hidden one. */
  async function entityAddress(request: SourceLinkRequest, source: SourceModel, ref: Extract<SourceLinkRef, { form: 'entity' }>['ref'], restricted: boolean): Promise<string> {
    const entity = source.entities.find((candidate) => candidate.type === ref.entityType);
    if (entity === undefined && restricted) throw new HiddenTypeRefusal();
    if (entity?.link === undefined) throw refused();
    const keyed = isKeyed(entity);
    if (keyed && (request.mask || entity.link.carriesValue !== true)) throw refused();
    const node = await deps.entities.read({ traceId: request.traceId, principal: request.principal, sourceId: ref.sourceId, entityType: ref.entityType, stableId: ref.stableId, mask: request.mask, ...(request.signal === undefined ? {} : { signal: request.signal }) });
    if (keyed && node.properties.some((property) => property.key === entity.stableId && property.masked)) throw refused();
    const value = keyed ? readToken(deps.references, { sourceId: ref.sourceId, entityType: ref.entityType }, ref.stableId) : node.ref.stableId;
    const address = buildLinkAddress(entity.link, value);
    if (address === undefined) throw refused();
    return address;
  }

  async function recordAddress(request: SourceLinkRequest, source: SourceModel, ref: Extract<SourceLinkRef, { form: 'stored' }>['ref'], record: string, restricted: boolean): Promise<string> {
    const row = source.relationships.find((candidate) => candidate.type === ref.type && candidate.from === ref.from && candidate.to === ref.to);
    if (row === undefined && restricted) throw new HiddenTypeRefusal();
    if (row?.evidenceLink === undefined) throw refused();
    const detail = await deps.edges.read({ traceId: request.traceId, principal: request.principal, ref, mask: request.mask, ...(request.signal === undefined ? {} : { signal: request.signal }) });
    if (detail.evidence.status !== 'available') throw refused();
    const carried = detail.evidence.records.some((candidate) => !('unreadable' in candidate) && candidate.sourceRecordId === record && candidate.linkable);
    const address = carried ? buildLinkAddress(row.evidenceLink, record) : undefined;
    if (address === undefined) throw refused();
    return address;
  }

  return {
    refuseNavigation: ({ traceId, principal, link }) => deps.access.refuseUnreadable({ traceId, principal, sourceId: link.ref.sourceId, auditAction: SOURCE_LINK_AUDIT_ACTION }),
    async open(request) {
      const { link } = request;
      const sourceId = link.ref.sourceId;
      const detail = detailOf(link);
      const { view } = await deps.access.requireView({ traceId: request.traceId, principal: request.principal, sourceId, auditAction: SOURCE_LINK_AUDIT_ACTION, rate: 'count' });
      let address: string;
      try {
        if (isNotAClick(request.headers)) throw refused();
        const restricted = view.allowlist.hidden !== undefined;
        address = link.form === 'entity' ? await entityAddress(request, view.source, link.ref, restricted) : await recordAddress(request, view.source, link.ref, request.record ?? '', restricted);
      } catch (error) {
        await recordFailure(request, error, sourceId, detail);
        throw error;
      }
      // the address leaves only with a stored event: a click that cannot be recorded is refused, and no redirect is sent
      await recordDelivery(deps.audit, event(request, 'success', sourceId, detail), deps.logger);
      return address;
    },
  };
}
