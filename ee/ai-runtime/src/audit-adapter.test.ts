import { runInNewContext } from 'node:vm';
import type { AuditEvent } from '@neburyx/contracts';
import type { AuditEvent as NeutralAuditEvent, ModelCallRecord } from '@neburyx-kit/contracts';
import { AuditUnavailableError as LibraryAuditUnavailableError } from '@neburyx-kit/llm-runtime';
import { describe, expect, it } from 'vitest';
import { AuditDetailRefusedError, createProductAuditAdapter, isAuditUnavailable, productEventOf, type ProductAuditScope } from './audit-adapter.js';
import { AuditUnavailableError } from './audited-contract.js';

const SHA = 'a'.repeat(64);
const RUN_ID = '01939999-0000-7000-8000-0000000000cc';
const SCOPE: ProductAuditScope = { actorRole: 'investigator', sourceId: 'source-1', investigationId: 'inv-1', runId: RUN_ID };
const PROMPT = { id: 'test.prompt', version: 4, sha256: SHA };

type Usage = Extract<ModelCallRecord, { outcome: 'ok' }>['usage'];

function neutral(record: Partial<ModelCallRecord> & { outcome: ModelCallRecord['outcome'] }, eventId = '01939999-0000-7000-8000-000000000001'): NeutralAuditEvent {
  const usage: Usage = { state: 'known', inputTokens: 12, outputTokens: 34 };
  // a hand-built record may break the neutral parse on purpose, so the type cannot come from a parse
  const full = { model: 'model-a', prompt: PROMPT, usage, ...(record.outcome === 'failed' ? { failure: 'provider-error' } : {}), ...record } as ModelCallRecord;
  const result = full.outcome === 'ok' ? 'success' : full.outcome === 'refused' ? 'refused' : 'failed';
  return { eventId, at: '2026-12-03T10:00:00Z', action: 'test.call', actorId: 'actor-1', traceId: 'tr-1', result, detail: { kind: 'model-call', record: full } };
}

function rig(failure?: Error) {
  const events: AuditEvent[] = [];
  const skipped: string[] = [];
  const adapter = createProductAuditAdapter({
    sink: { record: (event) => (failure === undefined ? (events.push(event), Promise.resolve()) : Promise.reject(failure)) },
    onSkipped: (kind) => void skipped.push(kind),
  });
  return { adapter, events, skipped };
}

const SIGNAL = new AbortController().signal;

describe('a neutral model-call event mapped to the product event', () => {
  it('has the actor, role, action, source, investigation, trace and the ai detail of the scope and the event', () => {
    const event = productEventOf(neutral({ outcome: 'ok' }), SCOPE);
    expect(event).toEqual({
      actorId: 'actor-1',
      actorRole: 'investigator',
      action: 'test.call',
      result: 'success',
      sourceId: 'source-1',
      investigationId: 'inv-1',
      traceId: 'tr-1',
      detail: { ai: { modelRef: 'model-a', promptId: 'test.prompt', promptVersion: '4', promptSha256: SHA, runId: RUN_ID, tokensIn: 12, tokensOut: 34, cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' } },
    });
  });

  it.each([
    ['ok', 'success'],
    ['refused', 'refused'],
    ['failed', 'failed'],
    ['cancelled', 'failed'],
  ] as const)('maps the outcome %s to the result %s', (outcome, result) => {
    expect(productEventOf(neutral({ outcome }), SCOPE).result).toBe(result);
  });

  it('keeps each cache count that is stated, zero as zero, and an absent one as unknown', () => {
    const detail = (usage: Usage) => productEventOf(neutral({ outcome: 'ok', usage }), SCOPE).detail?.ai;
    expect(detail({ state: 'known', inputTokens: 1, outputTokens: 2, cacheReadTokens: 5, cacheWriteTokens: 6 })).toMatchObject({ cacheReadTokens: 5, cacheWriteTokens: 6 });
    expect(detail({ state: 'known', inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 })).toMatchObject({ cacheReadTokens: 0, cacheWriteTokens: 0 });
    expect(detail({ state: 'known', inputTokens: 1, outputTokens: 2, cacheReadTokens: 5 })).toMatchObject({ cacheReadTokens: 5, cacheWriteTokens: 'unknown' });
    expect(detail({ state: 'known', inputTokens: 1, outputTokens: 2, cacheWriteTokens: 6 })).toMatchObject({ cacheReadTokens: 'unknown', cacheWriteTokens: 6 });
    expect(detail({ state: 'unknown' })).toMatchObject({ tokensIn: 'unknown', tokensOut: 'unknown', cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' });
  });

  it('leaves a count that is not a whole number as unknown, in a hand-built event that bypasses the neutral parse', () => {
    const event = neutral({ outcome: 'ok', usage: { state: 'known', inputTokens: -1, outputTokens: 2.5, cacheReadTokens: -3 } });
    expect(productEventOf(event, SCOPE).detail?.ai).toMatchObject({ tokensIn: 'unknown', tokensOut: 'unknown', cacheReadTokens: 'unknown' });
  });

  it('holds the pattern catalog of the scope and nothing else of it, and leaves it out when the scope has none', () => {
    const catalog = { count: 3, sha256: SHA };
    expect(productEventOf(neutral({ outcome: 'ok' }), { ...SCOPE, patternCatalog: catalog }).detail?.ai).toMatchObject({ patternCatalog: catalog });
    expect(productEventOf(neutral({ outcome: 'ok' }), SCOPE).detail?.ai).not.toHaveProperty('patternCatalog');
  });

  it.each([
    ['ok', 'failed'],
    ['failed', 'success'],
    ['refused', 'success'],
    ['cancelled', 'success'],
  ] as const)('refuses an event with the outcome %s and the result %s', (outcome, result) => {
    const event: NeutralAuditEvent = { ...neutral({ outcome }), result };
    expect(() => productEventOf(event, SCOPE)).toThrow(AuditDetailRefusedError);
  });

  it('adds no member for the subjects of the neutral event, and none for its ID or time', () => {
    const base = neutral({ outcome: 'ok' });
    const withSubjects: NeutralAuditEvent = { ...base, subjects: [{ sourceId: 's', entityType: 'node', stableId: 'n-1' }] };
    expect(productEventOf(withSubjects, SCOPE)).toEqual(productEventOf(base, SCOPE));
  });

  it('stores no failure detail on an ok event, and the failure detail given on a failed or cancelled one', () => {
    const failure = { errorClass: 'APIError', errorCode: '529', errorType: 'overloaded_error' };
    expect(productEventOf(neutral({ outcome: 'ok' }), SCOPE, failure).detail?.ai).not.toHaveProperty('failure');
    expect(productEventOf(neutral({ outcome: 'failed' }), SCOPE, failure).detail?.ai?.failure).toEqual(failure);
    expect(productEventOf(neutral({ outcome: 'cancelled' }), SCOPE, failure).detail?.ai?.failure).toEqual(failure);
    expect(productEventOf(neutral({ outcome: 'failed' }), SCOPE).detail?.ai).not.toHaveProperty('failure');
  });

  it('refuses a model-call detail the product does not allow, with a fixed message that holds no part of the event', () => {
    const event = neutral({ outcome: 'ok', model: 'has space SECRET-MARKER' });
    expect(() => productEventOf(event, SCOPE)).toThrow(AuditDetailRefusedError);
    try {
      productEventOf(event, SCOPE);
    } catch (error) {
      expect(error).toMatchObject({ code: 'AUDIT_DETAIL_REFUSED' });
      expect(error).toMatchObject({ message: 'the audit event detail is not one of the known shapes' });
    }
  });
});

describe('the error type of a failed call', () => {
  it('stores a documented error type, and any other word as unrecognized: a server chooses it', () => {
    const stored = (errorType: string) => productEventOf(neutral({ outcome: 'failed' }), SCOPE, { errorClass: 'APIError', errorCode: '400', errorType }).detail?.ai?.failure;
    for (const type of ['invalid_request_error', 'authentication_error', 'rate_limit_error', 'api_error', 'overloaded_error', 'unrecognized']) expect(stored(type)).toEqual({ errorClass: 'APIError', errorCode: '400', errorType: type });
    expect(stored('QuietHarbour')).toEqual({ errorClass: 'APIError', errorCode: '400', errorType: 'unrecognized' });
  });
});

describe('the sink of one call', () => {
  it('hands one mapped event to the product sink and resolves only after it accepts it', async () => {
    const events: AuditEvent[] = [];
    let accept: () => void = () => undefined;
    const adapter = createProductAuditAdapter({ sink: { record: (event) => new Promise<void>((resolve) => { events.push(event); accept = resolve; }) } });
    let settled = false;
    const recording = adapter.forCall(SCOPE).sink.record(neutral({ outcome: 'ok' }), SIGNAL).then(() => { settled = true; });
    await Promise.resolve();
    expect(events).toHaveLength(1);
    expect(settled).toBe(false);
    accept();
    await recording;
    expect(settled).toBe(true);
    expect(events[0]?.detail?.ai?.runId).toBe(RUN_ID);
  });

  it('refuses a hand-built event with a disallowed model label: nothing reaches the sink', async () => {
    const { adapter, events } = rig();
    await expect(adapter.forCall(SCOPE).sink.record(neutral({ outcome: 'ok', model: 'has space' }), SIGNAL)).rejects.toMatchObject({ code: 'AUDIT_DETAIL_REFUSED' });
    expect(events).toEqual([]);
  });

  it('skips a tool-call and an operation-call event on purpose: resolved, stored nowhere, counted by kind, reported once', async () => {
    const { adapter, events, skipped } = rig();
    const { sink } = adapter.forCall(SCOPE);
    const base = neutral({ outcome: 'ok' });
    await sink.record({ ...base, detail: { kind: 'tool-call', name: 'get_elements', version: '1.0.0', outcome: 'ok' } }, SIGNAL);
    await sink.record({ ...base, detail: { kind: 'operation-call', name: 'op', version: '1.0.0', outcome: 'ok' } }, SIGNAL);
    expect(events).toEqual([]);
    expect(adapter.skipped()).toEqual({ 'tool-call': 1, 'operation-call': 1 });
    expect(skipped).toEqual(['tool-call', 'operation-call']);
  });

  it('counts a skip once and resolves even when the observer of skips throws', async () => {
    const events: AuditEvent[] = [];
    const adapter = createProductAuditAdapter({
      sink: { record: (event) => (events.push(event), Promise.resolve()) },
      onSkipped: () => {
        throw new Error('observer failed');
      },
    });
    const base = neutral({ outcome: 'ok' });
    await expect(adapter.forCall(SCOPE).sink.record({ ...base, detail: { kind: 'tool-call', name: 'get_elements', version: '1.0.0', outcome: 'ok' } }, SIGNAL)).resolves.toBeUndefined();
    expect(adapter.skipped()).toEqual({ 'tool-call': 1, 'operation-call': 0 });
    expect(events).toEqual([]);
  });

  it('counts a skip and resolves when the observer of skips returns a rejected promise, with no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', listener);
    try {
      const rejections: (() => Promise<void>)[] = [() => Promise.reject(new Error('observer failed')), () => runInNewContext('Promise.reject(new Error("observer failed"))')];
      const adapters = rejections.map((rejection) => createProductAuditAdapter({ sink: { record: () => Promise.resolve() }, onSkipped: rejection }));
      const base = neutral({ outcome: 'ok' });
      for (const adapter of adapters) {
        await expect(adapter.forCall(SCOPE).sink.record({ ...base, detail: { kind: 'tool-call', name: 'get_elements', version: '1.0.0', outcome: 'ok' } }, SIGNAL)).resolves.toBeUndefined();
        expect(adapter.skipped()).toEqual({ 'tool-call': 1, 'operation-call': 0 });
      }
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  it('rejects when the product sink rejects, and the rejection is the sink\'s own', async () => {
    const failure = new Error('sink down');
    const { adapter } = rig(failure);
    await expect(adapter.forCall(SCOPE).sink.record(neutral({ outcome: 'ok' }), SIGNAL)).rejects.toBe(failure);
  });

  it('still hands over an event recorded with an aborted signal', async () => {
    const { adapter, events } = rig();
    const controller = new AbortController();
    controller.abort();
    await adapter.forCall(SCOPE).sink.record(neutral({ outcome: 'cancelled' }), controller.signal);
    expect(events).toHaveLength(1);
  });
});

describe('the scope of a call', () => {
  it.each([
    ['a run id that is not a UUID', { runId: 'not-a-uuid' }],
    ['a pattern catalog count of 0', { patternCatalog: { count: 0, sha256: SHA } }],
    ['a pattern catalog count of 1.5', { patternCatalog: { count: 1.5, sha256: SHA } }],
    ['a pattern catalog hash in upper case', { patternCatalog: { count: 1, sha256: 'A'.repeat(64) } }],
    ['a pattern catalog hash of 63 digits', { patternCatalog: { count: 1, sha256: 'a'.repeat(63) } }],
  ] as const)('is rejected at forCall with the product audit error for %s, and no event is handed over', (_name, bad) => {
    const { adapter, events } = rig();
    expect(() => adapter.forCall({ ...SCOPE, ...bad })).toThrow(AuditUnavailableError);
    expect(events).toEqual([]);
  });
});

describe('the scope of a call, once bound', () => {
  it('is held by value: a change of the original scope after forCall changes no stored event', async () => {
    const { adapter, events } = rig();
    const scope = { actorRole: 'investigator' as const, sourceId: 'source-1', runId: RUN_ID, patternCatalog: { count: 2, sha256: SHA } };
    const call = adapter.forCall(scope);
    scope.runId = 'not-a-uuid';
    scope.sourceId = 'source-other';
    scope.patternCatalog.count = 0;
    await call.sink.record(neutral({ outcome: 'ok' }), SIGNAL);
    expect(events[0]?.sourceId).toBe('source-1');
    expect(events[0]?.detail?.ai).toMatchObject({ runId: RUN_ID, patternCatalog: { count: 2, sha256: SHA } });
  });
});

describe('the failure detail of a call', () => {
  const failure = { errorClass: 'APIError', errorCode: '529', errorType: 'overloaded_error' };
  const eventId = '01939999-0000-7000-8000-000000000002';

  it('is stored on the event with the ID it was given for, from the one result that supplied both the sink and the hook', async () => {
    const { adapter, events } = rig();
    const call = adapter.forCall(SCOPE);
    call.onFailure({ eventId, ...failure });
    await call.sink.record(neutral({ outcome: 'failed' }, eventId), SIGNAL);
    expect(events[0]?.detail?.ai?.failure).toEqual(failure);
  });

  it('is used up: the same event recorded again, with no new hook call, has none', async () => {
    const { adapter, events } = rig();
    const call = adapter.forCall(SCOPE);
    call.onFailure({ eventId, ...failure });
    await call.sink.record(neutral({ outcome: 'failed' }, eventId), SIGNAL);
    await call.sink.record(neutral({ outcome: 'failed' }, eventId), SIGNAL);
    expect(events[1]?.detail?.ai).not.toHaveProperty('failure');
  });

  it('is forgotten also when the write is rejected', async () => {
    let rejectNext = true;
    const events: AuditEvent[] = [];
    const adapter = createProductAuditAdapter({ sink: { record: (event) => (rejectNext ? Promise.reject(new Error('down')) : (events.push(event), Promise.resolve())) } });
    const call = adapter.forCall(SCOPE);
    call.onFailure({ eventId, ...failure });
    await expect(call.sink.record(neutral({ outcome: 'failed' }, eventId), SIGNAL)).rejects.toThrow('down');
    rejectNext = false;
    await call.sink.record(neutral({ outcome: 'failed' }, eventId), SIGNAL);
    expect(events[0]?.detail?.ai).not.toHaveProperty('failure');
  });

  it('is not given to an event with another ID, and a failed event the hook never saw has none', async () => {
    const { adapter, events } = rig();
    const call = adapter.forCall(SCOPE);
    call.onFailure({ eventId, ...failure });
    await call.sink.record(neutral({ outcome: 'failed' }, '01939999-0000-7000-8000-000000000003'), SIGNAL);
    expect(events[0]?.detail?.ai).not.toHaveProperty('failure');
  });

  it('is kept apart for two calls that run at once with different scopes', async () => {
    const { adapter, events } = rig();
    const one = adapter.forCall({ ...SCOPE, investigationId: 'inv-one' });
    const two = adapter.forCall({ ...SCOPE, investigationId: 'inv-two' });
    one.onFailure({ eventId, errorClass: 'ErrorOne' });
    two.onFailure({ eventId, errorClass: 'ErrorTwo' });
    await Promise.all([one.sink.record(neutral({ outcome: 'failed' }, eventId), SIGNAL), two.sink.record(neutral({ outcome: 'failed' }, eventId), SIGNAL)]);
    expect(events.map((event) => [event.investigationId, event.detail?.ai?.failure?.errorClass])).toEqual([
      ['inv-one', 'ErrorOne'],
      ['inv-two', 'ErrorTwo'],
    ]);
  });

  it('is split when the sink and the hook come from two forCall results: the sink of the second never sees the hook of the first', async () => {
    const { adapter, events } = rig();
    adapter.forCall(SCOPE).onFailure({ eventId, ...failure });
    await adapter.forCall(SCOPE).sink.record(neutral({ outcome: 'failed' }, eventId), SIGNAL);
    expect(events[0]?.detail?.ai).not.toHaveProperty('failure');
  });
});

describe('isAuditUnavailable', () => {
  it('holds for the audit error of the library and of the product and for an error with that code, and for no other value', () => {
    expect(isAuditUnavailable(new LibraryAuditUnavailableError())).toBe(true);
    expect(isAuditUnavailable(new AuditUnavailableError())).toBe(true);
    expect(isAuditUnavailable(Object.assign(new Error('x'), { code: 'AUDIT_UNAVAILABLE' }))).toBe(true);
    expect(isAuditUnavailable(Object.assign(Object.create(null), { code: 'AUDIT_UNAVAILABLE' }))).toBe(false);
    expect(isAuditUnavailable(Object.assign(new Error('x'), { code: 'OTHER' }))).toBe(false);
    expect(isAuditUnavailable(null)).toBe(false);
    expect(isAuditUnavailable(Object.defineProperty(new Error('x'), 'code', { get: () => { throw new Error('getter'); } }))).toBe(false);
    expect(isAuditUnavailable(new RangeError('the prompt id or version cannot be recorded in the audit'))).toBe(false);
    expect(isAuditUnavailable(new Error('AUDIT_UNAVAILABLE'))).toBe(false);
    expect(isAuditUnavailable(undefined)).toBe(false);
  });
});

describe('a call asked for while the sink has no writer behind it', () => {
  it('is refused with the product error before the model is called, and is allowed once the writer is there', () => {
    let ready = false;
    const adapter = createProductAuditAdapter({ sink: { record: () => Promise.resolve() }, ready: () => ready });
    expect(() => adapter.forCall({ actorRole: 'investigator' })).toThrow(AuditUnavailableError);
    ready = true;
    expect(() => adapter.forCall({ actorRole: 'investigator' })).not.toThrow();
  });
});
