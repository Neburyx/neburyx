import { createHash, randomUUID } from 'node:crypto';
import { AuditUnavailableError as ProductAuditUnavailableError, createProductAuditAdapter, isAuditUnavailable, type ProductAuditScope } from '@neburyx/ee-ai-runtime';
import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { AuditUnavailableError, createAuditedModelCall, promptRecordOf, type ModelRequest, type TextModel, type TokenUsage } from '@neburyx-kit/llm-runtime';
import { CONFORMANCE_CASES, createFixtureModel, replyKey, type ConformanceRig, type FixtureReply } from '@neburyx-kit/llm-runtime/testing';
import { describe, expect, it, vi } from 'vitest';

const SIGNAL = new AbortController().signal;
const CONFIGURED_MODEL = 'configured-model';
const BASE = { action: 'test.call', actorId: '01939999-0000-7000-8000-0000000000aa', traceId: 'tr-1' };
const SCOPE: ProductAuditScope = { actorRole: 'investigator' };
const REQUEST: ModelRequest = { promptId: 'test.prompt', version: 4, instructions: 'INSTRUCTIONS-MARKER Answer the question.', values: 'QUESTION-MARKER who is here?' };
const MARKERS = ['INSTRUCTIONS-MARKER', 'QUESTION-MARKER', 'ANSWER-MARKER'];
const sha256Of = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

function rig(reply: FixtureReply | ((request: ModelRequest) => FixtureReply) = { kind: 'ok', text: 'ANSWER-MARKER a plan', usage: { state: 'known', inputTokens: 12, outputTokens: 34 } }, options: { failure?: Error; model?: TextModel; modelRef?: string } = {}) {
  const events: AuditEvent[] = [];
  const sink: AuditSink = { record: (event) => (options.failure === undefined ? (events.push(event), Promise.resolve()) : Promise.reject(options.failure)) };
  const adapter = createProductAuditAdapter({ sink });
  const fixture = createFixtureModel({ replies: { [replyKey(REQUEST.promptId, REQUEST.version)]: reply } });
  const audited = createAuditedModelCall({ model: options.model ?? fixture, modelRef: options.modelRef ?? CONFIGURED_MODEL, sink: { record: () => Promise.reject(new Error('the context carries the sink')) }, now: () => '2026-12-03T10:00:00Z', newEventId: randomUUID });
  const call = (request: ModelRequest = REQUEST, context: Partial<typeof BASE> & { scope?: ProductAuditScope; action?: string } = {}) => {
    const { scope = SCOPE, ...rest } = context;
    return audited.call(request, { ...BASE, ...rest, sink: adapter.forCall(scope).sink }, SIGNAL);
  };
  return { audited, adapter, fixture, events, call };
}

const aiOf = (event: AuditEvent | undefined) => (event?.detail !== undefined && 'ai' in event.detail ? event.detail.ai : undefined);

describe('an answered model call', () => {
  it('returns the answer unchanged and passes the request and the signal to the model', async () => {
    const seen: { request?: ModelRequest; signal?: AbortSignal } = {};
    const fixture = createFixtureModel({ replies: { [replyKey(REQUEST.promptId, REQUEST.version)]: { kind: 'ok', text: 'a plan' } } });
    const model: TextModel = { complete: (request, signal) => ((seen.request = request), (seen.signal = signal), fixture.complete(request, signal)) };
    const { call } = rig(undefined, { model });
    expect(await call()).toMatchObject({ status: 'ok', text: 'a plan' });
    expect(seen).toEqual({ request: REQUEST, signal: SIGNAL });
  });

  it('records one success event with the action of the context, the model, the prompt and the counts', async () => {
    const { call, events } = rig();
    await call(REQUEST, { scope: { actorRole: 'investigator', investigationId: 'inv-1', sourceId: 'src-1' } });
    expect(events).toEqual([
      {
        actorId: BASE.actorId,
        actorRole: 'investigator',
        action: 'test.call',
        result: 'success',
        sourceId: 'src-1',
        investigationId: 'inv-1',
        traceId: 'tr-1',
        detail: { ai: { modelRef: 'fixture-model', promptId: 'test.prompt', promptVersion: '4', promptSha256: promptRecordOf(REQUEST).sha256, tokensIn: 12, tokensOut: 34, cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' } },
      },
    ]);
  });

  it('adds the run id of the context to the ai detail, and none where the context has none', async () => {
    const { call, events } = rig();
    await call(REQUEST, { scope: { ...SCOPE, runId: '0192f000-0000-7000-8000-000000000042' } });
    await call();
    expect(aiOf(events[0])).toMatchObject({ runId: '0192f000-0000-7000-8000-000000000042' });
    expect(aiOf(events[1])).not.toHaveProperty('runId');
  });

  it('takes the action from the context of each call', async () => {
    const { call, events } = rig();
    await call(REQUEST, { action: 'ai.first' });
    await call(REQUEST, { action: 'ai.second' });
    expect(events.map((event) => event.action)).toEqual(['ai.first', 'ai.second']);
  });

  it('records the pattern catalog of the context, and leaves it out when the context has none', async () => {
    const { call, events } = rig();
    await call(REQUEST, { scope: { ...SCOPE, patternCatalog: { count: 2, sha256: 'b'.repeat(64) } } });
    await call();
    expect(aiOf(events[0])).toMatchObject({ patternCatalog: { count: 2, sha256: 'b'.repeat(64) } });
    expect(Object.keys(aiOf(events[1]) ?? {})).not.toContain('patternCatalog');
  });

  it('records the model the answer names when another model than the configured one answered', async () => {
    const { call, events } = rig({ kind: 'ok', text: 'a plan', model: 'fallback-model' });
    await call();
    expect(aiOf(events[0])).toMatchObject({ modelRef: 'fallback-model' });
  });

  it('records the hash of the fixed instructions only: the same whatever the values, another for other instructions, and never the hash of the values', async () => {
    const { call, events } = rig({ kind: 'ok', text: 'a plan' });
    await call();
    await call({ ...REQUEST, values: 'another question entirely' });
    await call({ ...REQUEST, instructions: 'Other instructions.' });
    const hashes = events.map((event) => aiOf(event)?.promptSha256);
    expect(hashes[0]).toBe(sha256Of(REQUEST.instructions ?? ''));
    expect(hashes[1]).toBe(hashes[0]);
    expect(hashes[2]).toBe(sha256Of('Other instructions.'));
    expect(JSON.stringify(events)).not.toContain(sha256Of(REQUEST.values));
    expect(JSON.stringify(events)).not.toContain(sha256Of('another question entirely'));
  });

  it('writes no member that carries the instructions, the values or the answer, and nothing to the process output', async () => {
    const { call, events } = rig();
    const written: string[] = [];
    const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => (written.push(String(chunk)), true));
    const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => (written.push(String(chunk)), true));
    try {
      await call();
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
    expect(written).toEqual([]);
    for (const marker of MARKERS) expect(JSON.stringify(events)).not.toContain(marker);
  });

  it('is a model for one context through asProvider, and passes the conformance cases of a model', async () => {
    let next: FixtureReply = { kind: 'ok', text: 'a plan', usage: { state: 'known', inputTokens: 1, outputTokens: 2 } };
    const replying = createFixtureModel({ replies: { [replyKey('conformance', 1)]: () => next } });
    const { adapter } = rig();
    const wrapped = createAuditedModelCall({ model: replying, modelRef: CONFIGURED_MODEL, sink: { record: () => Promise.resolve() }, now: () => '2026-12-03T10:00:00Z', newEventId: randomUUID });
    const conformanceRig: ConformanceRig = {
      model: wrapped.asProvider({ ...BASE, sink: adapter.forCall(SCOPE).sink }),
      arrange(scenario) {
        const failures = ['timeout', 'rate-limited', 'rejected', 'provider-error', 'unreachable', 'truncated', 'bad-reply'] as const;
        const failure = scenario === 'model-asks-for-a-tool' ? 'bad-reply' : failures.find((code) => code === scenario);
        next = scenario === 'refused' ? { kind: 'refused' } : scenario === 'ok-unknown-usage' ? { kind: 'ok', text: 'a plan' } : scenario === 'ok-known-usage' ? { kind: 'ok', text: 'a plan', usage: { state: 'known', inputTokens: 12, outputTokens: 34 } } : failure !== undefined ? { kind: 'failed', code: failure } : { kind: 'ok', text: 'a plan' };
      },
    };
    const failed: string[] = [];
    for (const conformanceCase of CONFORMANCE_CASES) {
      try {
        await conformanceCase.run(conformanceRig);
      } catch {
        failed.push(conformanceCase.name);
      }
    }
    expect(failed).toEqual([]);
  });
});

describe('a refused, failed or thrown call', () => {
  it('returns a refusal unchanged and records a refused event under the configured model with the answer\'s counts', async () => {
    const { call, events } = rig({ kind: 'refused', usage: { state: 'known', inputTokens: 5, outputTokens: 0 } });
    expect((await call()).status).toBe('refused');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: 'refused', detail: { ai: { modelRef: CONFIGURED_MODEL, tokensIn: 5, tokensOut: 0 } } });
  });

  it.each(['timeout', 'unreachable', 'rejected', 'rate-limited', 'provider-error', 'bad-reply', 'truncated'] as const)('returns the failure %s unchanged and records a failed event with both counts unknown', async (code) => {
    const { call, events } = rig({ kind: 'failed', code });
    expect(await call()).toMatchObject({ status: 'failed', code });
    expect(events[0]).toMatchObject({ result: 'failed', detail: { ai: { modelRef: CONFIGURED_MODEL, tokensIn: 'unknown', tokensOut: 'unknown' } } });
  });

  it.each(['timeout', 'unreachable', 'rejected', 'rate-limited', 'provider-error', 'bad-reply', 'truncated'] as const)('records the usage of the failure %s when the answer carries it', async (code) => {
    const { call, events } = rig({ kind: 'failed', code, usage: { state: 'known', inputTokens: 12, outputTokens: 256 } });
    expect(await call()).toMatchObject({ status: 'failed', code, usage: { state: 'known', inputTokens: 12, outputTokens: 256 } });
    expect(events[0]).toMatchObject({ result: 'failed', detail: { ai: { modelRef: CONFIGURED_MODEL, tokensIn: 12, tokensOut: 256 } } });
  });

  describe('a failed answer whose usage is not known', () => {
    async function eventFor(usage: unknown): Promise<AuditEvent | undefined> {
      const inner = createFixtureModel({ replies: { [replyKey(REQUEST.promptId, REQUEST.version)]: { kind: 'failed', code: 'truncated' } } });
      const model: TextModel = {
        complete: async (request, signal) => {
          const answer = await inner.complete(request, signal);
          const { usage: _usage, ...rest } = answer;
          return usage === undefined ? Object.assign(rest) : Object.assign(rest, { usage });
        },
      };
      const { call, events } = rig(undefined, { model });
      await call();
      return events[0];
    }

    it.each([
      ['unknown usage', { state: 'unknown' }],
      ['no usage at all', undefined],
    ])('records unknown for both counts for %s', async (_name, usage) => {
      expect(await eventFor(usage)).toMatchObject({ result: 'failed', detail: { ai: { tokensIn: 'unknown', tokensOut: 'unknown' } } });
    });

    it('records unknown for all four counts when one primary count is not a whole non-negative number (the library\'s rule: a documented difference from the product, which kept the other count)', async () => {
      expect(await eventFor({ state: 'known', inputTokens: -1, outputTokens: 2 })).toMatchObject({ detail: { ai: { tokensIn: 'unknown', tokensOut: 'unknown', cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' } } });
      expect(await eventFor({ state: 'known', inputTokens: 3, outputTokens: 1.5 })).toMatchObject({ detail: { ai: { tokensIn: 'unknown', tokensOut: 'unknown', cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' } } });
    });
  });

  describe('the cache counts of the usage', () => {
    const usage = (extra: Record<string, number>): TokenUsage => ({ state: 'known', inputTokens: 12, outputTokens: 5, ...extra });

    it.each(['ok', 'refused', 'failed'] as const)('are recorded in the event of a %s answer next to the other counts', async (kind) => {
      const counts = usage({ cacheReadTokens: 300, cacheWriteTokens: 40 });
      const reply: FixtureReply = kind === 'ok' ? { kind, text: 'a plan', usage: counts } : kind === 'refused' ? { kind, usage: counts } : { kind, code: 'truncated', usage: counts };
      const { call, events } = rig(reply);
      await call();
      expect(aiOf(events[0])).toMatchObject({ tokensIn: 12, tokensOut: 5, cacheReadTokens: 300, cacheWriteTokens: 40 });
    });

    it('are unknown when the usage does not state them, zero when it states zero, and each is kept when the other is missing', async () => {
      const eventFor = async (given: TokenUsage): Promise<AuditEvent | undefined> => {
        const { call, events } = rig({ kind: 'ok', text: 't', usage: given });
        await call();
        return events[0];
      };
      expect(aiOf(await eventFor(usage({})))).toMatchObject({ cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' });
      expect(aiOf(await eventFor(usage({ cacheReadTokens: 0, cacheWriteTokens: 0 })))).toMatchObject({ cacheReadTokens: 0, cacheWriteTokens: 0 });
      expect(aiOf(await eventFor(usage({ cacheReadTokens: 7 })))).toMatchObject({ cacheReadTokens: 7, cacheWriteTokens: 'unknown' });
      expect(aiOf(await eventFor({ state: 'unknown' }))).toMatchObject({ tokensIn: 'unknown', cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' });
    });

    it('are left out by the library for a count that is not a whole non-negative number, and so unknown in the event, while the others stay', async () => {
      const { call, events } = rig({ kind: 'ok', text: 't', usage: usage({ cacheReadTokens: -1, cacheWriteTokens: 1.5 }) });
      await call();
      expect(aiOf(events[0])).toMatchObject({ tokensIn: 12, cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' });
    });
  });

  it('records a failed event and throws the original error when the model throws', async () => {
    const boom = new Error('the model broke');
    const { call, events } = rig(undefined, { model: { complete: () => Promise.reject(boom) } });
    await expect(call()).rejects.toBe(boom);
    expect(events[0]).toMatchObject({ result: 'failed', detail: { ai: { tokensIn: 'unknown' } } });
  });
});

describe('an answer or a call the audit cannot hold', () => {
  it('refuses an answer whose prompt record differs from the one sent: a failed event for the prompt sent, no answer and the audit error', async () => {
    const fixture = createFixtureModel({ replies: { [replyKey(REQUEST.promptId, REQUEST.version)]: { kind: 'ok', text: 'a plan' } } });
    const model: TextModel = { complete: async (request, signal) => ({ ...(await fixture.complete(request, signal)), prompt: { ...promptRecordOf(request), sha256: 'c'.repeat(64) } }) };
    const { call, events } = rig(undefined, { model });
    const outcome = await call().catch((error: unknown) => error);
    expect(outcome).toBeInstanceOf(AuditUnavailableError);
    expect(isAuditUnavailable(outcome)).toBe(true);
    expect(outcome).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: 'failed', detail: { ai: { modelRef: CONFIGURED_MODEL, promptSha256: promptRecordOf(REQUEST).sha256, tokensIn: 'unknown', tokensOut: 'unknown' } } });
  });

  it.each([['a space', 'a model name'], ['201 characters', 'm'.repeat(201)]])('rejects with the audit error, and no text, when the answering model name has %s', async (_name, model) => {
    const { call, events } = rig({ kind: 'ok', text: 'ANSWER-MARKER', model });
    const outcome = await call().catch((error: unknown) => error);
    expect(isAuditUnavailable(outcome)).toBe(true);
    expect(events).toEqual([]);
  });

  it.each([['a space', 'a model name'], ['201 characters', 'm'.repeat(201)]])('rejects with the audit error, and no answer, when the configured model of a refusal has %s', async (_name, modelRef) => {
    const { call, events } = rig({ kind: 'refused' }, { modelRef });
    const outcome = await call().catch((error: unknown) => error);
    expect(isAuditUnavailable(outcome)).toBe(true);
    expect(events).toEqual([]);
  });

  it.each([
    ['an id with a space', { ...REQUEST, promptId: 'a prompt' }],
    ['an empty id', { ...REQUEST, promptId: '' }],
    ['an id that is too long', { ...REQUEST, promptId: 'p'.repeat(201) }],
    ['a version that is not a whole number', { ...REQUEST, version: 1.5 }],
    ['a negative version', { ...REQUEST, version: -1 }],
  ])('is refused with a RangeError before anything is sent, and isAuditUnavailable does not hold for it: %s', async (_name, request) => {
    const { call, fixture, events } = rig();
    const outcome = await call(request).catch((error: unknown) => error);
    expect(outcome).toBeInstanceOf(RangeError);
    expect(isAuditUnavailable(outcome)).toBe(false);
    expect(fixture.calls).toEqual([]);
    expect(events).toEqual([]);
  });

  it('refuses a scope the event cannot hold at forCall: no model call is made and nothing is written', () => {
    const { adapter, fixture, events } = rig();
    let outcome: unknown;
    try {
      adapter.forCall({ ...SCOPE, runId: 'not-a-uuid' });
    } catch (error) {
      outcome = error;
    }
    expect(outcome).toBeInstanceOf(ProductAuditUnavailableError);
    expect(fixture.calls).toEqual([]);
    expect(events).toEqual([]);
  });
});

describe('a call whose audit cannot be written', () => {
  const SINK_FAILURE = new Error('the sink broke: SINK-TEXT-MARKER');

  it('throws the AuditUnavailableError of the library and no answer, though the event was handed to the sink', async () => {
    const attempts: unknown[] = [];
    const { audited } = rig(undefined, { failure: SINK_FAILURE });
    const sink: AuditSink = { record: (event) => (attempts.push(event), Promise.reject(SINK_FAILURE)) };
    const outcome = await audited.call(REQUEST, { ...BASE, sink: createProductAuditAdapter({ sink }).forCall(SCOPE).sink }, SIGNAL).catch((error: unknown) => error);
    expect(outcome).toBeInstanceOf(AuditUnavailableError);
    expect(isAuditUnavailable(outcome)).toBe(true);
    expect(JSON.stringify(outcome)).not.toMatch(/ANSWER-MARKER|SINK-TEXT-MARKER/);
    expect(attempts).toHaveLength(1);
  });

  it.each<[string, FixtureReply]>([
    ['a refusal', { kind: 'refused' }],
    ['a failure', { kind: 'failed', code: 'timeout' }],
  ])('throws the AuditUnavailableError for %s as well', async (_name, reply) => {
    const { call } = rig(reply, { failure: SINK_FAILURE });
    await expect(call()).rejects.toBeInstanceOf(AuditUnavailableError);
  });

  it('throws the AuditUnavailableError when the failed event of a model that threw cannot be written either', async () => {
    const broke = new Error('broke');
    const { call } = rig(undefined, { failure: SINK_FAILURE, model: { complete: () => Promise.reject(broke) } });
    await expect(call()).rejects.toBeInstanceOf(AuditUnavailableError);
  });

  it('does not return an answer before a sink that has not settled does', async () => {
    let release: (() => void) | undefined;
    let started: () => void = () => undefined;
    const recordingStarted = new Promise<void>((resolve) => (started = resolve));
    const sink: AuditSink = { record: () => new Promise<void>((resolve) => ((release = resolve), started())) };
    const fixture = createFixtureModel({ replies: { [replyKey(REQUEST.promptId, REQUEST.version)]: { kind: 'ok', text: 'ANSWER-MARKER' } } });
    const audited = createAuditedModelCall({ model: fixture, modelRef: CONFIGURED_MODEL, sink: { record: () => Promise.resolve() }, now: () => '2026-12-03T10:00:00Z', newEventId: randomUUID });
    let answered = false;
    const pending = audited.call(REQUEST, { ...BASE, sink: createProductAuditAdapter({ sink }).forCall(SCOPE).sink }, SIGNAL).then((answer) => ((answered = true), answer));
    await recordingStarted;
    await new Promise((resolve) => setImmediate(resolve));
    expect(answered).toBe(false);
    release?.();
    expect(await pending).toMatchObject({ status: 'ok' });
  });
});
