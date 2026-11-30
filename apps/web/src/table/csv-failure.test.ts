import { describe, expect, it } from 'vitest';
import type { ErrorCode, ErrorDetails } from '@neburyx/contracts';
import type { ApiFailure } from '../api/client.js';
import { exportFailureOf, type SentTable } from './csv-failure.js';

const ENTITIES: SentTable = { tab: 'entities', entities: 7, relationships: 0, aggregated: 0, supportingRelationships: 412, supportingAggregates: 124, computed: ['Neighbors (loaded)', 'Last observed'] };
const RELATIONSHIPS: SentTable = { tab: 'relationships', entities: 30, relationships: 412, aggregated: 124, supportingRelationships: 0, supportingAggregates: 0, computed: [] };
const server = (code: ErrorCode, details?: ErrorDetails): ApiFailure => ({ code, message: 'm', retryable: true, traceId: 'tr-9', ...(details === undefined ? {} : { details }) });
const limits = (exceeded: 'entities' | 'relationships' | 'aggregates'): ErrorDetails => ({ reason: 'export-too-large', maxEntities: 300, maxRelationships: 300, maxAggregates: 100, exceeded });

describe('the message of a failed table export', () => {
  it.each([
    [RELATIONSHIPS, 'relationships', 'Too large to export: 412 relationships listed, the limit is 300. Filter the table or hide items, then export again.'],
    [RELATIONSHIPS, 'aggregates', 'Too large to export: 124 aggregated or derived relationships listed, the limit is 100. Filter the table or hide items, then export again.'],
    [RELATIONSHIPS, 'entities', 'Too large to export: the listed relationships have 30 entities at their ends, and the limit is 300. Filter the table or hide items, then export again.'],
    [ENTITIES, 'entities', 'Too large to export: 7 entities listed, the limit is 300. Filter the table or hide items, then export again.'],
    [ENTITIES, 'relationships', 'Too large to export: Neighbors (loaded) and Last observed need 412 relationships, and the limit is 300. Turn off those columns or hide items, then export again.'],
    [ENTITIES, 'aggregates', 'Too large to export: Neighbors (loaded) and Last observed need 124 aggregated or derived relationships, and the limit is 100. Turn off those columns or hide items, then export again.'],
  ] as const)('says listed only when the listed rows went over (%#)', (sent, exceeded, sentence) => {
    expect(exportFailureOf(server('INVALID_REQUEST', limits(exceeded)), sent, 'Source A')).toEqual({ kind: 'refused', sentence });
  });

  it('says listed items are no longer available when the view changed', () => {
    expect(exportFailureOf(server('INVALID_REQUEST', { reason: 'export-view-changed' }), ENTITIES, 's')).toEqual({ kind: 'refused', sentence: 'Some listed items are no longer available to you. No file was made. Reload the view, then export again.' });
  });

  it.each([
    ['AUDIT_UNAVAILABLE', undefined, 'The record of this export could not be kept, so no file was made.', { kind: 'now' }],
    ['SOURCE_BUSY', undefined, 'Source A is busy. No file was made.', { kind: 'now' }],
    ['RATE_LIMITED', { retryAfterMs: 11_200 }, 'Too many requests. No file was made.', { kind: 'in', seconds: 12 }],
    ['QUERY_TIMEOUT', { timeoutMs: 30_000 }, 'Source A did not answer within 30 s. No file was made.', { kind: 'now' }],
    ['SOURCE_UNAVAILABLE', undefined, 'Source A is unavailable. No file was made.', { kind: 'now' }],
    ['CONFLICT', { reason: 'source-changed' }, 'This source now points to a different database or is no longer configured. No file was made.', { kind: 'none' }],
    ['ACCESS_DENIED', { reason: 'export-not-allowed' }, 'You may not export from this source. No file was made.', { kind: 'none' }],
    ['INTERNAL_ERROR', undefined, 'Export failed. No file was made.', { kind: 'now' }],
    ['EXPORT_FAILED', undefined, 'Export failed. No file was made.', { kind: 'now' }],
  ] as const)('words %s as T8s draws it, with the trace and whether trying again can help', (code, details, sentence, retry) => {
    expect(exportFailureOf(server(code, details), ENTITIES, 'Source A')).toEqual({ kind: 'failed', sentence, traceId: 'tr-9', retry });
  });

  it('says the server could not be reached, with no trace, when the network failed', () => {
    expect(exportFailureOf({ code: 'NETWORK_UNAVAILABLE' }, ENTITIES, 's')).toEqual({ kind: 'failed', sentence: 'The server could not be reached. No file was made.', retry: { kind: 'now' } });
  });
});
