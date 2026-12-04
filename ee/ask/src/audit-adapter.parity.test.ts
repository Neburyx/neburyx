import { createHash, randomUUID } from 'node:crypto';
import { createProductAuditAdapter, isAuditUnavailable, type AuditedCallContext, type ProductAuditScope } from '@neburyx/ee-ai-runtime';
import { createAuditSink, type AuditPool } from '@neburyx/ee-audit';
import type { StoreContext } from '@neburyx/contracts';
import { createAuditedModelCall as createLibraryCall, promptRecordOf as libraryPromptRecordOf, type ModelAnswer as LibraryAnswer, type TextModel } from '@neburyx-kit/llm-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';

const SIGNAL = new AbortController().signal;
const NEW_ID = '01939999-0000-7000-8000-000000000001';
const RUN_ID = '01939999-0000-7000-8000-0000000000cc';
const CATALOG = { count: 2, sha256: 'b'.repeat(64) };
const MODEL = 'configured-model';
const REQUEST = { promptId: 'test.prompt', version: 4, instructions: 'INSTRUCTIONS-MARKER Answer the question.', values: 'VALUES-MARKER who is here?' };
const CONTEXT: AuditedCallContext = { action: 'test.call', actorId: '01939999-0000-7000-8000-0000000000aa', actorRole: 'investigator', traceId: 'tr-1', sourceId: 'source-1', investigationId: 'inv-1', runId: RUN_ID, patternCatalog: CATALOG };
const SCOPE = { actorRole: CONTEXT.actorRole, sourceId: 'source-1', investigationId: 'inv-1', runId: RUN_ID, patternCatalog: CATALOG };

function recordingStore(failure?: Error) {
  const inserts: (readonly unknown[])[] = [];
  const pool: AuditPool = { query: (_text, values) => (failure === undefined ? (inserts.push(values), Promise.resolve()) : Promise.reject(failure)), end: () => Promise.resolve(), on: () => undefined };
  const context: StoreContext = { databaseUrl: 'postgres://app.example.test/neburyx', poolSize: 1, connectionTimeoutMs: 1, statementTimeoutMs: 1, queryTimeoutMs: 1, newId: () => NEW_ID, onConnectionError: () => undefined };
  return { inserts, mounted: createAuditSink(context, { createPool: () => pool }) };
}

const SHA = createHash('sha256').update(REQUEST.instructions, 'utf8').digest('hex');

const UNKNOWN_COUNTS = { tokensIn: 'unknown', tokensOut: 'unknown', cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' };

interface Scenario {
  readonly name: string;
  /** The row the ai detail holds: the model, the result and the counts the contract states for the scenario. */
  readonly row: { readonly result: string; readonly modelRef: string; readonly counts: Record<string, unknown> };
  readonly library: (prompt: LibraryAnswer['prompt']) => LibraryAnswer | Error;
}

const SCENARIOS: readonly [Scenario, ...Scenario[]] = [
  {
    name: 'an answered call with cache counts',
    row: { result: 'success', modelRef: 'answering-model', counts: { tokensIn: 12, tokensOut: 34, cacheReadTokens: 5, cacheWriteTokens: 0 } },
    library: (prompt) => ({ status: 'ok', text: 'ANSWER-MARKER a plan', usage: { state: 'known', inputTokens: 12, outputTokens: 34, cacheReadTokens: 5, cacheWriteTokens: 0 }, model: 'answering-model', prompt }),
  },
  {
    name: 'an answered call with no cache counts',
    row: { result: 'success', modelRef: 'answering-model', counts: { tokensIn: 1, tokensOut: 2, cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' } },
    library: (prompt) => ({ status: 'ok', text: 'a plan', usage: { state: 'known', inputTokens: 1, outputTokens: 2 }, model: 'answering-model', prompt }),
  },
  {
    name: 'a refusal',
    row: { result: 'refused', modelRef: MODEL, counts: { tokensIn: 7, tokensOut: 8, cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' } },
    library: (prompt) => ({ status: 'refused', usage: { state: 'known', inputTokens: 7, outputTokens: 8 }, prompt }),
  },
  {
    name: 'a failed answer with a known usage',
    row: { result: 'failed', modelRef: MODEL, counts: { tokensIn: 3, tokensOut: 0, cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' } },
    library: (prompt) => ({ status: 'failed', code: 'rate-limited', usage: { state: 'known', inputTokens: 3, outputTokens: 0 }, prompt }),
  },
  {
    name: 'a failed answer with no usage',
    row: { result: 'failed', modelRef: MODEL, counts: UNKNOWN_COUNTS },
    library: (prompt) => ({ status: 'failed', code: 'timeout', prompt }),
  },
  { name: 'a model that throws', row: { result: 'failed', modelRef: MODEL, counts: UNKNOWN_COUNTS }, library: () => new Error('provider down MESSAGE-MARKER') },
];

async function throughLibrary(scenario: Scenario, options: { failure?: Error; scope?: ProductAuditScope } = {}) {
  const store = recordingStore(options.failure);
  const model: TextModel = { complete: (request) => { const answer = scenario.library(libraryPromptRecordOf(request)); return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer); } };
  const adapter = createProductAuditAdapter({ sink: store.mounted.sink });
  const audited = createLibraryCall({ model, modelRef: MODEL, sink: { record: () => Promise.reject(new Error('the call context carries the sink')) }, now: () => '2026-12-03T10:00:00Z', newEventId: randomUUID });
  const { sink } = adapter.forCall(options.scope ?? SCOPE);
  const outcome = await audited.call(REQUEST, { action: CONTEXT.action, actorId: CONTEXT.actorId, traceId: CONTEXT.traceId, sink }, SIGNAL).then((answer) => ({ answer }), (error: unknown) => ({ error }));
  return { inserts: store.inserts, outcome, adapter };
}

afterEach(() => vi.restoreAllMocks());

describe('a model call recorded through the library wrapper and the adapter', () => {
  it.each(SCENARIOS)('inserts the row values the contract states for $name', async (scenario) => {
    const library = await throughLibrary(scenario);
    expect(library.inserts).toHaveLength(1);
    const [, actorId, role, action, result, sourceId, investigationId, , , traceId, detail] = library.inserts[0] ?? [];
    expect([actorId, role, action, result, sourceId, investigationId, traceId]).toEqual([CONTEXT.actorId, 'investigator', 'test.call', scenario.row.result, 'source-1', 'inv-1', 'tr-1']);
    expect(JSON.parse(String(detail))).toEqual({
      ai: { modelRef: scenario.row.modelRef, promptId: 'test.prompt', promptVersion: '4', promptSha256: SHA, runId: RUN_ID, patternCatalog: CATALOG, ...scenario.row.counts },
    });
    // a call that throws is rethrown, every other call returns its answer
    expect('error' in library.outcome).toBe(scenario.name === 'a model that throws');
  });

  it('inserts the actor, role, action, result, source, investigation, trace and an ai detail with exactly the expected members, and null resource columns', async () => {
    const { inserts } = await throughLibrary(SCENARIOS[0], { scope: { actorRole: SCOPE.actorRole, sourceId: SCOPE.sourceId, investigationId: SCOPE.investigationId, runId: RUN_ID } });
    const [id, actorId, role, action, result, sourceId, investigationId, resourceType, resourceRef, traceId, detail] = inserts[0] ?? [];
    expect([id, actorId, role, action, result, sourceId, investigationId, resourceType, resourceRef, traceId]).toEqual([NEW_ID, CONTEXT.actorId, 'investigator', 'test.call', 'success', 'source-1', 'inv-1', null, null, 'tr-1']);
    expect(JSON.parse(String(detail))).toEqual({
      ai: { modelRef: 'answering-model', promptId: 'test.prompt', promptVersion: '4', promptSha256: SHA, runId: RUN_ID, tokensIn: 12, tokensOut: 34, cacheReadTokens: 5, cacheWriteTokens: 0 },
    });
  });

  it('adds the pattern catalog of the scope to the ai detail', async () => {
    const { inserts } = await throughLibrary(SCENARIOS[0]);
    expect(JSON.parse(String(inserts[0]?.[10]))).toMatchObject({ ai: { patternCatalog: CATALOG } });
  });

  it('holds no prompt, no reply, no value and no error message: not in the insert, not in the output of the process', async () => {
    const out = vi.spyOn(process.stdout, 'write');
    const err = vi.spyOn(process.stderr, 'write');
    for (const scenario of SCENARIOS) {
      const { inserts } = await throughLibrary(scenario);
      const text = JSON.stringify(inserts);
      for (const marker of ['INSTRUCTIONS-MARKER', 'VALUES-MARKER', 'ANSWER-MARKER', 'MESSAGE-MARKER']) expect(text).not.toContain(marker);
    }
    expect([...out.mock.calls, ...err.mock.calls].flat().join('')).not.toMatch(/MARKER/);
  });

  it('keeps the hash of the instructions apart from the values: a request whose values alone differ stores the same hash, and other instructions another', async () => {
    for (const request of [REQUEST, { ...REQUEST, values: 'other values' }, { ...REQUEST, instructions: 'other instructions' }]) {
      const store = recordingStore();
      const adapter = createProductAuditAdapter({ sink: store.mounted.sink });
      const model: TextModel = { complete: (asked) => Promise.resolve({ status: 'ok', text: 't', usage: { state: 'unknown' }, model: 'm', prompt: libraryPromptRecordOf(asked) }) };
      const audited = createLibraryCall({ model, modelRef: MODEL, sink: adapter.forCall(SCOPE).sink, now: () => '2026-12-03T10:00:00Z', newEventId: randomUUID });
      await audited.call(request, { action: 'a', actorId: 'x', traceId: 't' }, SIGNAL);
      expect(JSON.parse(String(store.inserts[0]?.[10]))).toMatchObject({ ai: { promptSha256: createHash('sha256').update(request.instructions, 'utf8').digest('hex') } });
    }
  });
});

describe('a call whose event cannot be written', () => {
  it('refuses the call, and returns no answer, when the real audit sink rejects the write', async () => {
    const { outcome, inserts } = await throughLibrary(SCENARIOS[0], { failure: new Error('connection reset DRIVER-MARKER') });
    expect(inserts).toEqual([]);
    expect(outcome).toHaveProperty('error');
    expect(outcome).not.toHaveProperty('answer');
    expect(outcome).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(JSON.stringify(outcome)).not.toContain('DRIVER-MARKER');
  });

  it('shows the code AUDIT_WRITE_FAILED and no driver text when the real sink is called through the adapter directly', async () => {
    const store = recordingStore(new Error('connection reset DRIVER-MARKER'));
    const { sink } = createProductAuditAdapter({ sink: store.mounted.sink }).forCall(SCOPE);
    const event = { eventId: NEW_ID, at: '2026-12-03T10:00:00Z', action: 'a', actorId: 'x', traceId: 't', result: 'success' as const, detail: { kind: 'model-call' as const, record: { outcome: 'ok' as const, model: 'm', prompt: { id: 'p', version: 1, sha256: SHA }, usage: { state: 'unknown' as const } } } };
    const error = await sink.record(event, SIGNAL).catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ code: 'AUDIT_WRITE_FAILED' });
    expect(error).toMatchObject({ message: 'the audit event could not be written' });
    expect(JSON.stringify(error)).not.toContain('DRIVER-MARKER');
  });

  it('stores no row for a tool-call event even over the real sink, and counts the skip', async () => {
    const store = recordingStore();
    const adapter = createProductAuditAdapter({ sink: store.mounted.sink });
    const base = { eventId: NEW_ID, at: '2026-12-03T10:00:00Z', action: 'a', actorId: 'x', traceId: 't', result: 'success' as const };
    await adapter.forCall(SCOPE).sink.record({ ...base, detail: { kind: 'tool-call', name: 'get_elements', version: '1.0.0', outcome: 'ok' } }, SIGNAL);
    expect(store.inserts).toEqual([]);
    expect(adapter.skipped()['tool-call']).toBe(1);
  });
});

describe('an invalid scope', () => {
  it('is refused at forCall before the model is called, with an error isAuditUnavailable holds for', () => {
    const adapter = createProductAuditAdapter({ sink: { record: () => Promise.resolve() } });
    let error: unknown;
    try {
      adapter.forCall({ ...SCOPE, runId: 'not-a-uuid' });
    } catch (thrown) {
      error = thrown;
    }
    expect(isAuditUnavailable(error)).toBe(true);
    expect(error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });
});
