import { isServerFailure, type ApiFailure } from '../api/client.js';
import type { ExportState, Retry } from './csv-actions.js';
import { CSV_WORDS, sourceBusyText, sourceUnavailableText, timedOutText, tooLargeText, type TooLarge } from './csv-words.js';

const MS_PER_SECOND = 1000;
const NOW: Retry = { kind: 'now' };
const NONE: Retry = { kind: 'none' };

/** What the request held, so a refusal too large can say which part went over: the counts come from the request the browser sent, the limit from the server's answer. */
export interface SentTable {
  readonly tab: 'entities' | 'relationships';
  readonly entities: number;
  readonly relationships: number;
  readonly aggregated: number;
  readonly supportingRelationships: number;
  readonly supportingAggregates: number;
  /** The shown computed columns that need the supporting relationships, named as the refusal names them. */
  readonly computed: readonly string[];
}

type Limits = { readonly entities: number; readonly relationships: number; readonly aggregates: number };

function tooLarge(sent: SentTable, exceeded: string, limits: Limits): TooLarge | undefined {
  if (exceeded === 'entities') return sent.tab === 'entities' ? { kind: 'listed', listed: sent.entities, what: 'entities', limit: limits.entities } : { kind: 'ends', ends: sent.entities, limit: limits.entities };
  if (exceeded === 'relationships') return sent.tab === 'relationships' ? { kind: 'listed', listed: sent.relationships, what: 'relationships', limit: limits.relationships } : { kind: 'computed', columns: sent.computed, needed: sent.supportingRelationships, aggregated: false, limit: limits.relationships };
  if (exceeded === 'aggregates') return sent.tab === 'relationships' ? { kind: 'listed', listed: sent.aggregated, what: 'aggregated or derived relationships', limit: limits.aggregates } : { kind: 'computed', columns: sent.computed, needed: sent.supportingAggregates, aggregated: true, limit: limits.aggregates };
  return undefined;
}

const failed = (sentence: string, traceId: string | undefined, retry: Retry): ExportState => ({ kind: 'failed', sentence, ...(traceId === undefined ? {} : { traceId }), retry });

/** The message a failed table export shows (T8s): a refusal of what was asked says why, and a failure says what happened, with the trace and whether trying again can help. */
export function exportFailureOf(failure: ApiFailure, sent: SentTable, source: string): ExportState {
  if (!isServerFailure(failure)) return failure.code === 'NETWORK_UNAVAILABLE' ? failed(CSV_WORDS.notReached, undefined, NOW) : failed(CSV_WORDS.failed, undefined, NOW);
  const { details, traceId } = failure;
  switch (failure.code) {
    case 'INVALID_REQUEST': {
      if (details?.reason === 'export-view-changed') return { kind: 'refused', sentence: CSV_WORDS.viewChanged };
      const cause = details?.reason === 'export-too-large' && details.exceeded !== undefined && details.maxEntities !== undefined && details.maxRelationships !== undefined && details.maxAggregates !== undefined ? tooLarge(sent, details.exceeded, { entities: details.maxEntities, relationships: details.maxRelationships, aggregates: details.maxAggregates }) : undefined;
      return cause === undefined ? failed(CSV_WORDS.failed, traceId, NOW) : { kind: 'refused', sentence: tooLargeText(cause) };
    }
    case 'RETENTION_UNAVAILABLE':
      return failed(failure.message, traceId, NOW);
    case 'AUDIT_UNAVAILABLE':
      return failed(CSV_WORDS.auditFailed, traceId, NOW);
    case 'SOURCE_BUSY':
      return failed(sourceBusyText(source), traceId, NOW);
    case 'RATE_LIMITED':
      return failed(CSV_WORDS.rateLimited, traceId, details?.retryAfterMs === undefined || details.retryAfterMs === 0 ? NOW : { kind: 'in', seconds: Math.ceil(details.retryAfterMs / MS_PER_SECOND) });
    case 'QUERY_TIMEOUT':
      return details?.timeoutMs === undefined ? failed(CSV_WORDS.failed, traceId, NOW) : failed(timedOutText(source, details.timeoutMs / MS_PER_SECOND), traceId, NOW);
    case 'SOURCE_UNAVAILABLE':
      return failed(sourceUnavailableText(source), traceId, NOW);
    case 'CONFLICT':
      return details?.reason === 'source-changed' ? failed(CSV_WORDS.sourceChanged, traceId, NONE) : failed(CSV_WORDS.failed, traceId, NOW);
    case 'ACCESS_DENIED':
      return failed(CSV_WORDS.accessRefused, traceId, NONE);
    default:
      return failed(CSV_WORDS.failed, traceId, NOW);
  }
}
