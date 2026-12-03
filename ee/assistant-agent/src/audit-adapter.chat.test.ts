import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { ChatAnthropic } from '@langchain/anthropic';
import { AIMessage, HumanMessage, SystemMessage } from '@langchain/core/messages';
import { FakeListChatModel } from '@langchain/core/utils/testing';
import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { createCallRecorder as createLegacyCallRecorder, createProductAuditAdapter, isAuditUnavailable, type ProductAuditAdapter, type ProductAuditScope, type ProductCallAudit } from '@neburyx/ee-ai-runtime';
import { auditChatModel, createCallRecorder, AuditedModelFailure } from '@neburyx-kit/llm-runtime';
import { describe, expect, it } from 'vitest';
import { auditChatModel as createLegacyAuditChatModel } from './audited-model.js';
import { createAnthropicChatModel } from './chat-model.js';

const SCOPE = { actorRole: 'investigator' as const, sourceId: 'source-1', investigationId: 'investigation-1' };
const BASE = { action: 'assistant.agent', actorId: 'person-1', traceId: 'trace-1' };

/**
 * The wrapper calls `trace` before the inner model and `context` after it, and passes no call identity to the second: the call is bound in `trace`, so an invalid scope is refused before the model is called, and the binding is kept in the async context
 * of that call, so that calls in flight together each read their own `forCall` result for the sink and for `onFailure`.
 */
function hookOf(adapter: ProductAuditAdapter, overrides: Partial<{ promptId: string; promptVersion: number; scope: ProductAuditScope | (() => ProductAuditScope) }> = {}) {
  const bound = new AsyncLocalStorage<ProductCallAudit>();
  const { scope = SCOPE, ...rest } = overrides;
  return {
    recorder: createCallRecorder({ sink: { record: () => Promise.reject(new Error('the call context carries the sink')) }, now: () => '2026-12-03T10:00:00Z', newEventId: randomUUID }),
    context: () => {
      const current = bound.getStore();
      if (current === undefined) throw new Error('the call was not bound before the model was called');
      return { ...BASE, sink: current.sink };
    },
    onFailure: (failure: Parameters<ProductCallAudit['onFailure']>[0]) => bound.getStore()?.onFailure(failure),
    trace: () => {
      bound.enterWith(adapter.forCall(typeof scope === 'function' ? scope() : scope));
      return { received: () => undefined, end: () => undefined };
    },
    promptId: 'assistant.agent',
    promptVersion: 1,
    modelRef: 'model-a',
    ...rest,
  };
}

function rig(failure?: Error) {
  const events: AuditEvent[] = [];
  const sink: AuditSink = { record: (event) => (failure === undefined ? (events.push(event), Promise.resolve()) : Promise.reject(failure)) };
  const adapter = createProductAuditAdapter({ sink });
  return { events, adapter, hook: (overrides?: Partial<{ promptId: string; promptVersion: number; scope: ProductAuditScope | (() => ProductAuditScope) }>) => hookOf(adapter, overrides) };
}

class UsageModel extends FakeListChatModel {
  override async _generate(): Promise<{ generations: { text: string; message: AIMessage }[] }> {
    const message = new AIMessage({ content: 'ok', usage_metadata: { input_tokens: 120, output_tokens: 7, total_tokens: 127, input_token_details: { cache_read: 100, cache_creation: 10 } } });
    return { generations: [{ text: 'ok', message }] };
  }
}

class OrderedModel extends FakeListChatModel {
  readonly entered: Promise<void>;
  private markEntered: () => void = () => undefined;
  private rejectFirst: (error: unknown) => void = () => undefined;
  private readonly first = new Promise<never>((_resolve, reject) => {
    this.rejectFirst = reject;
  });
  private calls = 0;
  constructor() {
    super({ responses: ['x'] });
    this.entered = new Promise<void>((resolve) => {
      this.markEntered = resolve;
    });
  }
  failFirst(error: unknown): void {
    this.rejectFirst(error);
  }
  override async _generate(): Promise<{ generations: { text: string; message: AIMessage }[] }> {
    this.calls += 1;
    if (this.calls > 1) return { generations: [{ text: 'ok', message: new AIMessage({ content: 'ok' }) }] };
    this.markEntered();
    return this.first;
  }
}

class FailingModel extends FakeListChatModel {
  constructor(private readonly failure: unknown) {
    super({ responses: ['x'] });
  }
  override async _generate(): Promise<never> {
    throw this.failure;
  }
}

describe('the audited chat model through the library wrapper and the adapter', () => {
  it('records one event for a call, with the counts the provider stated and no text', async () => {
    const { events, hook } = rig();
    const model = auditChatModel(new UsageModel({ responses: ['x'] }), hook());
    await model.invoke([new SystemMessage('the fixed instructions'), new HumanMessage('a question with a value')]);
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event?.action).toBe('assistant.agent');
    expect(event?.result).toBe('success');
    expect(JSON.stringify(event)).not.toContain('a question with a value');
    expect(JSON.stringify(event)).not.toContain('the fixed instructions');
    expect(event?.detail).toMatchObject({ ai: { modelRef: 'model-a', promptId: 'assistant.agent', promptVersion: '1', tokensIn: 10, tokensOut: 7, cacheReadTokens: 100, cacheWriteTokens: 10 } });
  });

  it('copies the input count the wrapper already adjusted for cached tokens, and does not adjust it again', async () => {
    const { events, hook } = rig();
    await auditChatModel(new UsageModel({ responses: ['x'] }), hook()).invoke([new HumanMessage('q')]);
    expect(events[0]?.detail).toMatchObject({ ai: { tokensIn: 120 - 100 - 10 } });
  });

  it('records a count the provider did not state as unknown, never zero', async () => {
    const { events, hook } = rig();
    await auditChatModel(new FakeListChatModel({ responses: ['hello'] }), hook()).invoke([new HumanMessage('q')]);
    expect(events[0]?.detail).toMatchObject({ ai: { tokensIn: 'unknown', tokensOut: 'unknown', cacheReadTokens: 'unknown', cacheWriteTokens: 'unknown' } });
  });

  it('records a failed call and rethrows it with a failure code', async () => {
    const { events, hook } = rig();
    const model = auditChatModel(new FailingModel(Object.assign(new Error('nope'), { status: 429 })), hook());
    await expect(model.invoke([new HumanMessage('q')])).rejects.toMatchObject({ code: 'rate-limited' });
    expect(events).toHaveLength(1);
    expect(events[0]?.result).toBe('failed');
  });

  it('records the class and the code of the error of a failed call in the event, and no word of its message', async () => {
    const { events, hook } = rig();
    class APIConnectionError extends Error {}
    const dropped = Object.assign(new APIConnectionError('Connection error: key sk-SECRET-VALUE'), { cause: Object.assign(new Error('read'), { code: 'ECONNRESET' }) });
    await expect(auditChatModel(new FailingModel(dropped), hook()).invoke([new HumanMessage('q')])).rejects.toMatchObject({ code: 'unreachable' });
    expect(events[0]?.detail).toMatchObject({ ai: { failure: { errorClass: 'APIConnectionError', errorCode: 'ECONNRESET' } } });
    expect(JSON.stringify(events)).not.toContain('SECRET');
  });

  it('records a cancelled call as the legacy wrapper does: one failed event with the class, the code and the type of the error', async () => {
    const thrown = Object.assign(new Error('aborted'), { status: 529, error: { type: 'error', error: { type: 'overloaded_error' } } });
    const controller = new AbortController();
    controller.abort();

    const legacyEvents: AuditEvent[] = [];
    const legacyHook = { recorder: createLegacyCallRecorder({ sink: { record: (event: AuditEvent) => (legacyEvents.push(event), Promise.resolve()) } }), context: () => ({ ...BASE, ...SCOPE }), promptId: 'assistant.agent', promptVersion: 1, modelRef: 'model-a' };
    await expect(createLegacyAuditChatModel(new FailingModel(thrown), legacyHook).invoke([new HumanMessage('q')], { signal: controller.signal })).rejects.toBeDefined();

    const { events, hook } = rig();
    await expect(auditChatModel(new FailingModel(thrown), hook()).invoke([new HumanMessage('q')], { signal: controller.signal })).rejects.toBeInstanceOf(AuditedModelFailure);
    expect(events.map((event) => event.result)).toEqual(['failed']);
    expect(events[0]?.detail).toEqual(legacyEvents[0]?.detail);
    expect(events[0]?.detail).toMatchObject({ ai: { failure: { errorClass: 'Error', errorCode: '529', errorType: 'overloaded_error' } } });
  });

  it('refuses a call whose scope cannot be held before the inner model is called, and stores nothing', async () => {
    const { events, hook } = rig();
    let sent = 0;
    class Counting extends FakeListChatModel {
      override async _generate(...args: Parameters<FakeListChatModel['_generate']>): ReturnType<FakeListChatModel['_generate']> {
        sent += 1;
        return super._generate(...args);
      }
    }
    const outcome = await auditChatModel(new Counting({ responses: ['hello'] }), hook({ scope: { ...SCOPE, runId: 'not-a-uuid' } })).invoke([new HumanMessage('q')]).catch((error: unknown) => error);
    expect(isAuditUnavailable(outcome)).toBe(true);
    expect(sent).toBe(0);
    expect(events).toEqual([]);
  });

  it.each([
    ['an id with a space', { promptId: 'not a valid prompt id !' }],
    ['a negative version', { promptVersion: -1 }],
    ['a version that is not a whole number', { promptVersion: 1.5 }],
  ])('withholds the answer, with an error isAuditUnavailable holds for, when the prompt has %s: no call is made to the inner model', async (_name, overrides) => {
    const { events, hook } = rig();
    let sent = 0;
    class Counting extends FakeListChatModel {
      override async _generate(...args: Parameters<FakeListChatModel['_generate']>): ReturnType<FakeListChatModel['_generate']> {
        sent += 1;
        return super._generate(...args);
      }
    }
    const model = auditChatModel(new Counting({ responses: ['hello'] }), hook(overrides));
    const outcome = await model.invoke([new HumanMessage('q')]).catch((error: unknown) => error);
    expect(isAuditUnavailable(outcome)).toBe(true);
    expect(outcome).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(sent).toBe(0);
    expect(events).toEqual([]);
  });

  it('does not discard the answer when the sink fails to write', async () => {
    const { hook } = rig(new Error('store down'));
    await expect(auditChatModel(new FakeListChatModel({ responses: ['hello'] }), hook()).invoke([new HumanMessage('q')])).resolves.toBeDefined();
  });

  it('makes one forCall for each call, and a failure given to the hook of one call is not stored on the event of another', async () => {
    const { events, hook } = rig();
    const failing = auditChatModel(new FailingModel(Object.assign(new Error('x'), { status: 429 })), hook());
    const fine = auditChatModel(new FakeListChatModel({ responses: ['hello'] }), hook());
    await expect(failing.invoke([new HumanMessage('q')])).rejects.toBeDefined();
    await fine.invoke([new HumanMessage('q')]);
    expect(events.map((event) => [event.result, event.detail?.ai?.failure !== undefined])).toEqual([['failed', true], ['success', false]]);
  });
});

describe('chat calls in flight together through one wrapper and one hook', () => {
  it('stores each event under the scope of its own call when the calls end out of order, and the failure detail on the failed call only', async () => {
    const { events, adapter } = rig();
    const sources = ['source-slow', 'source-fine'];
    let started = 0;
    const model = new OrderedModel();
    const wrapped = auditChatModel(model, hookOf(adapter, { scope: () => ({ ...SCOPE, sourceId: sources[started++] }) }));
    const slow = wrapped.invoke([new HumanMessage('q')]).catch((error: unknown) => error);
    await model.entered;
    await wrapped.invoke([new HumanMessage('q')]);
    model.failFirst(Object.assign(new Error('x'), { status: 429 }));
    await slow;
    expect(events.map((event) => [event.sourceId, event.result, event.detail?.ai?.failure !== undefined])).toEqual([
      ['source-fine', 'success', false],
      ['source-slow', 'failed', true],
    ]);
  });
});

describe('chat calls started together from one parent', () => {
  it('keep their own scopes and failure detail through the same wrapper and hook, whatever order they end in', async () => {
    const { events, adapter } = rig();
    const sources = ['source-first', 'source-second'];
    let started = 0;
    const model = new OrderedModel();
    const wrapped = auditChatModel(model, hookOf(adapter, { scope: () => ({ ...SCOPE, sourceId: sources[started++] }) }));
    const both = Promise.all([wrapped.invoke([new HumanMessage('q')]).catch((error: unknown) => error), wrapped.invoke([new HumanMessage('q')])]);
    await model.entered;
    model.failFirst(Object.assign(new Error('x'), { status: 429 }));
    await both;
    expect(events.map((event) => [event.sourceId, event.result, event.detail?.ai?.failure !== undefined]).sort()).toEqual([
      ['source-first', 'failed', true],
      ['source-second', 'success', false],
    ]);
  });
});

describe('a service that answers 529, audited through the library wrapper and the adapter', () => {
  it('stores the same failure detail as the legacy chat model for the same fixture: one failed event with the error class and the status the client threw, while the thrown wrapper code is provider-error', async () => {
    let hits = 0;
    const busy = createServer((request, response) => {
      hits += 1;
      request.resume();
      response.writeHead(529, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } }));
    });
    await new Promise<void>((resolve) => busy.listen(0, '127.0.0.1', resolve));
    const address = busy.address();
    if (address === null || typeof address === 'string') throw new Error('the stand-in service has no port');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    try {
      const legacyEvents: AuditEvent[] = [];
      const legacyHook = { recorder: createLegacyCallRecorder({ sink: { record: (event: AuditEvent) => (legacyEvents.push(event), Promise.resolve()) } }), context: () => ({ action: 'assistant.agent', actorId: 'person-1', actorRole: 'investigator' as const, traceId: 'trace-1', sourceId: 'source-1', investigationId: 'investigation-1' }), promptId: 'assistant.agent', promptVersion: 1, modelRef: 'model-a' };
      const legacy = await createAnthropicChatModel({ configuration: { model: 'model-a', key: { kind: 'env', name: 'THE_KEY' }, cache: { enabled: false, ttl: '1h' }, limits: { timeoutMs: 5000, maxRetries: 0, maxTokens: 321, effort: 'low' } }, env: { THE_KEY: 'k-1' }, baseUrl, hook: legacyHook });
      await expect(legacy?.invoke([new HumanMessage('q')])).rejects.toMatchObject({ code: 'provider-error' });

      const { events, hook } = rig();
      const inner = new ChatAnthropic({ model: 'model-a', apiKey: 'k-1', maxTokens: 321, maxRetries: 0, anthropicApiUrl: baseUrl, clientOptions: { timeout: 5000 } });
      await expect(auditChatModel(inner, hook()).invoke([new HumanMessage('q')])).rejects.toMatchObject({ code: 'provider-error' });

      expect(hits).toBe(2);
      expect(events.map((event) => event.result)).toEqual(['failed']);
      expect(legacyEvents).toHaveLength(1);
      expect(events[0]?.detail).toEqual(legacyEvents[0]?.detail);
      expect(events[0]?.detail).toMatchObject({ ai: { failure: { errorClass: expect.any(String), errorCode: '529' } } });
    } finally {
      await new Promise<void>((resolve) => busy.close(() => resolve()));
    }
  });
});
