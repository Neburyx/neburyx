import { isServerFailure, type ApiFailure } from '../api/client.js';
import type { ViewCounts } from './export-attempt.js';
import { PACK_FAILED, PACK_NOT_RECORDED, PACK_NOT_RECORDED_TEXT, PACK_ROW_LABELS, PACK_STORE_UNAVAILABLE, PACK_TOO_LARGE, packRowText, packTooLargeText, SCHEMA_FAILURE, TRY_AGAIN_SENTENCE } from './copy.js';
import type { PackNoticeContent } from './pack-notice.js';

const unreadable = (): PackNoticeContent => ({ tone: 'error', title: PACK_FAILED, body: SCHEMA_FAILURE, retry: true });

function tooLarge(failure: ApiFailure, counts: ViewCounts): PackNoticeContent {
  const { maxEntities, maxRelationships, maxAggregates } = ('details' in failure ? failure.details : undefined) ?? {};
  if (maxEntities === undefined || maxRelationships === undefined || maxAggregates === undefined) return unreadable();
  const limits = { maxEntities, maxRelationships, maxAggregates };
  return {
    tone: 'warning',
    title: PACK_TOO_LARGE,
    body: packTooLargeText(limits),
    rows: [
      { label: PACK_ROW_LABELS.entities, text: packRowText(counts.entities, maxEntities), over: counts.entities > maxEntities },
      { label: PACK_ROW_LABELS.relationships, text: packRowText(counts.relationships, maxRelationships), over: counts.relationships > maxRelationships },
      { label: PACK_ROW_LABELS.aggregates, text: packRowText(counts.aggregates, maxAggregates), over: counts.aggregates > maxAggregates },
    ],
  };
}

/** What the dialog says of a capture that failed: a fixed sentence for the answers that have one, else the title and under it the server's sentence, or for an answer that did not arrive or could not be read a fixed line. */
export function packFailureNotice(failure: ApiFailure, counts: ViewCounts): PackNoticeContent {
  if (!isServerFailure(failure)) return failure.code === 'SCHEMA_MISMATCH' ? unreadable() : { tone: 'error', title: PACK_FAILED, body: TRY_AGAIN_SENTENCE, retry: true };
  const reason = failure.details?.reason;
  if (failure.code === 'INVALID_REQUEST' && reason === 'pack-too-large') return tooLarge(failure, counts);
  if (failure.code === 'INTERNAL_ERROR' && reason === undefined) return { tone: 'error', title: PACK_FAILED, body: PACK_STORE_UNAVAILABLE, retry: true };
  if (failure.code === 'AUDIT_UNAVAILABLE') return { tone: 'error', title: PACK_NOT_RECORDED, body: PACK_NOT_RECORDED_TEXT, retry: true };
  return { tone: 'error', title: PACK_FAILED, body: failure.message, retry: true };
}
