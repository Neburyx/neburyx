import { randomUUID } from 'node:crypto';
import type { AuditSinkContext } from '@neburyx/contracts';
import { createProductAuditAdapter } from '@neburyx/ee-ai-runtime';
import { createAuditSink, type AuditPool } from '@neburyx/ee-audit';
import { createAuditedModelCall, promptRecordOf, type TextModel } from '@neburyx-kit/llm-runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuditQueue } from './queue.js';
import type { AuditSettings } from './settings.js';

const SETTINGS: AuditSettings = { queueSize: 3, retryLimit: 2, retryWaitMs: 100, writeTimeoutMs: 1000 };
const SIGNAL = new AbortController().signal;
const REQUEST = { promptId: 'test.prompt', version: 1, instructions: 'INSTRUCTIONS-MARKER fixed text', values: 'VALUES-MARKER what changes' };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('a model call recorded through the library wrapper, the adapter, the application\'s audit queue and the real audit sink over a pool that always fails', () => {
  it('returns the answer when the queue acknowledges, and the queue counts one terminal failure and logs the id fields and no detail after the writer settles', async () => {
    const lines: Record<string, unknown>[] = [];
    const attempts: number[] = [];
    const pool: AuditPool = { query: () => (attempts.push(attempts.length), Promise.reject(new Error('connection reset DRIVER-MARKER'))), end: () => Promise.resolve(), on: () => undefined };
    const context: AuditSinkContext = { databaseUrl: 'postgres://app.example.test/neburyx', poolSize: 1, connectionTimeoutMs: 1, statementTimeoutMs: 1, queryTimeoutMs: 1, newId: randomUUID, onConnectionError: () => undefined };
    const mounted = createAuditSink(context, { createPool: () => pool });
    const queue = createAuditQueue({ sinks: [{ name: 'postgres', sink: mounted.sink }], settings: SETTINGS, logger: { warn: (fields) => void lines.push(fields) } });
    const model: TextModel = { complete: (request) => Promise.resolve({ status: 'ok', text: 'ANSWER-MARKER', usage: { state: 'unknown' }, model: 'm', prompt: promptRecordOf(request) }) };
    const adapter = createProductAuditAdapter({ sink: queue.sink });
    const audited = createAuditedModelCall({ model, modelRef: 'm', sink: { record: () => Promise.resolve() }, now: () => '2026-12-03T10:00:00Z', newEventId: randomUUID });
    const answer = await audited.call(REQUEST, { action: 'test.call', actorId: 'actor-1', traceId: 'tr-1', sink: adapter.forCall({ actorRole: 'investigator', sourceId: 'source-1', investigationId: 'inv-1' }).sink }, SIGNAL);
    expect(answer).toMatchObject({ status: 'ok', text: 'ANSWER-MARKER' });
    expect(queue.counts()).toMatchObject({ written: 0, failed: 0 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(attempts).toHaveLength(3);
    expect(queue.counts()).toMatchObject({ written: 0, failed: 1, dropped: 0, queued: 0 });
    expect(lines).toEqual([{ event: 'audit.event_failed', sink: 'postgres', action: 'test.call', result: 'success', traceId: 'tr-1', actorId: 'actor-1', sourceId: 'source-1', investigationId: 'inv-1' }]);
    expect(JSON.stringify(lines)).not.toMatch(/MARKER/);
  });
});
