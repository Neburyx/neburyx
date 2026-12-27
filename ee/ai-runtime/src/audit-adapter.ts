import { aiAuditDetailSchema, isTokenCount, parseAiAuditDetail, tokenCount, type AiAuditDetail, type AuditEvent, type AuditResult, type AuditSink } from '@neburyx/contracts';
import type { AuditEvent as NeutralAuditEvent, AuditSink as NeutralAuditSink } from '@neburyx-kit/contracts';
import { AuditUnavailableError } from './audited-contract.js';

export interface ProductAuditScope {
  readonly actorRole: AuditEvent['actorRole'];
  readonly sourceId?: string;
  readonly investigationId?: string;
  readonly runId?: string;
  readonly patternCatalog?: { readonly count: number; readonly sha256: string };
}

/** The class and the codes of the error a failed call threw, as short codes; never its message. */
interface FailureDetail {
  readonly errorClass: string;
  readonly errorCode?: string;
  readonly errorType?: string;
}

/**
 * What one model call is given. Make one `forCall(scope)` for each model call and take both `sink` and `onFailure` from that one result: the failure detail kept by `onFailure` is read by the `sink` of the same result,
 * so two results split their state and the stored event loses its failure detail.
 */
export interface ProductCallAudit {
  /** The library's sink for the events of this call: pass it as the call context's `sink`. */
  readonly sink: NeutralAuditSink;
  /** Keeps the failure detail of a failed or cancelled call by event ID: pass it as the hook's `onFailure`. */
  readonly onFailure: (failure: FailureDetail & { readonly eventId: string }) => void;
}

type SkippedEventKind = 'tool-call' | 'operation-call';

export interface ProductAuditAdapter {
  /** A sink and a failure hook for one model call. An invalid scope rejects here, before the model is called, with `AuditUnavailableError`. */
  readonly forCall: (scope: ProductAuditScope) => ProductCallAudit;
  readonly skipped: () => Readonly<Record<SkippedEventKind, number>>;
}

interface ProductAuditAdapterOptions {
  readonly sink: AuditSink;
  /** False while the sink has no writer behind it: a call is then refused with `AuditUnavailableError` before the model is called. */
  readonly ready?: () => boolean;
  /** Called once for each skipped event; an error it throws, or a promise it rejects, does not change the count or the outcome. */
  readonly onSkipped?: (kind: SkippedEventKind) => void | Promise<void>;
}

/** Thrown when a neutral event holds a value the product's audit detail does not allow; the event is never stored and the message never holds a part of it. */
export class AuditDetailRefusedError extends Error {
  readonly code = 'AUDIT_DETAIL_REFUSED';

  constructor() {
    super('the audit event detail is not one of the known shapes');
  }
}

const scopeFieldsSchema = aiAuditDetailSchema.pick({ runId: true, patternCatalog: true });

const RESULTS = { ok: 'success', refused: 'refused', cancelled: 'failed', failed: 'failed' } as const satisfies Record<string, AuditResult>;

const countOf = (value: number): AiAuditDetail['tokensIn'] => (isTokenCount(value) ? tokenCount(value) : 'unknown');

/** The library's `AuditUnavailableError` and the product's carry the same code and share no class, and the library's package is not imported here (it loads the model stack); so this holds for any `Error` with the code `AUDIT_UNAVAILABLE`. */
export function isAuditUnavailable(error: unknown): boolean {
  try {
    return error instanceof AuditUnavailableError || (error instanceof Error && Reflect.get(error, 'code') === 'AUDIT_UNAVAILABLE');
  } catch {
    return false;
  }
}

/** The product event of a neutral model-call event, as the audited call builds it; a detail the product does not allow throws `AuditDetailRefusedError`. */
/** The error types the model services document, with the mark for any other. The server of a call chooses this word, so no other one is stored. */
const DOCUMENTED_ERROR_TYPES: ReadonlySet<string> = new Set(['invalid_request_error', 'authentication_error', 'billing_error', 'permission_error', 'not_found_error', 'request_too_large', 'rate_limit_error', 'api_error', 'timeout_error', 'overloaded_error', 'server_error', 'unrecognized']);

export function productEventOf(event: NeutralAuditEvent, scope: ProductAuditScope, failure?: FailureDetail): AuditEvent {
  if (event.detail.kind !== 'model-call') throw new AuditDetailRefusedError();
  const { record } = event.detail;
  if (RESULTS[record.outcome] !== event.result) throw new AuditDetailRefusedError();
  const counts =
    record.usage.state === 'known'
      ? {
          tokensIn: countOf(record.usage.inputTokens),
          tokensOut: countOf(record.usage.outputTokens),
          cacheReadTokens: record.usage.cacheReadTokens === undefined ? ('unknown' as const) : countOf(record.usage.cacheReadTokens),
          cacheWriteTokens: record.usage.cacheWriteTokens === undefined ? ('unknown' as const) : countOf(record.usage.cacheWriteTokens),
        }
      : { tokensIn: 'unknown' as const, tokensOut: 'unknown' as const, cacheReadTokens: 'unknown' as const, cacheWriteTokens: 'unknown' as const };
  let ai: AiAuditDetail;
  const stored = failure?.errorType === undefined || DOCUMENTED_ERROR_TYPES.has(failure.errorType) ? failure : { ...failure, errorType: 'unrecognized' };
  try {
    ai = parseAiAuditDetail({
      modelRef: record.model,
      promptId: record.prompt.id,
      promptVersion: String(record.prompt.version),
      promptSha256: record.prompt.sha256,
      ...(scope.runId === undefined ? {} : { runId: scope.runId }),
      ...(scope.patternCatalog === undefined ? {} : { patternCatalog: scope.patternCatalog }),
      ...counts,
      ...(failure === undefined || (record.outcome !== 'failed' && record.outcome !== 'cancelled') ? {} : { failure: stored }),
    });
  } catch {
    throw new AuditDetailRefusedError();
  }
  return {
    actorId: event.actorId,
    actorRole: scope.actorRole,
    action: event.action,
    result: RESULTS[record.outcome],
    ...(scope.sourceId === undefined ? {} : { sourceId: scope.sourceId }),
    ...(scope.investigationId === undefined ? {} : { investigationId: scope.investigationId }),
    traceId: event.traceId,
    detail: { ai },
  };
}

export function createProductAuditAdapter(options: ProductAuditAdapterOptions): ProductAuditAdapter {
  const skippedCounts: Record<SkippedEventKind, number> = { 'tool-call': 0, 'operation-call': 0 };

  function forCall(scope: ProductAuditScope): ProductCallAudit {
    if (options.ready?.() === false) throw new AuditUnavailableError();
    const bound: ProductAuditScope = {
      actorRole: scope.actorRole,
      ...(scope.sourceId === undefined ? {} : { sourceId: scope.sourceId }),
      ...(scope.investigationId === undefined ? {} : { investigationId: scope.investigationId }),
      ...(scope.runId === undefined ? {} : { runId: scope.runId }),
      ...(scope.patternCatalog === undefined ? {} : { patternCatalog: { count: scope.patternCatalog.count, sha256: scope.patternCatalog.sha256 } }),
    };
    const fields = { ...(bound.runId === undefined ? {} : { runId: bound.runId }), ...(bound.patternCatalog === undefined ? {} : { patternCatalog: bound.patternCatalog }) };
    if (!scopeFieldsSchema.safeParse(fields).success) throw new AuditUnavailableError();
    const failures = new Map<string, FailureDetail>();

    const sink: NeutralAuditSink = {
      async record(event) {
        if (event.detail.kind !== 'model-call') {
          const kind = event.detail.kind;
          skippedCounts[kind] += 1;
          try {
            Promise.resolve(options.onSkipped?.(kind)).catch(() => undefined);
          } catch {
            // the count is kept whatever the observer does
          }
          return;
        }
        const failure = failures.get(event.eventId);
        failures.delete(event.eventId);
        await options.sink.record(productEventOf(event, bound, failure));
      },
    };

    return { sink, onFailure: ({ eventId, ...detail }) => void failures.set(eventId, detail) };
  }

  return { forCall, skipped: () => ({ ...skippedCounts }) };
}
