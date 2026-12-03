import { json, message, startLocalStub, type LocalStub } from '@neburyx-kit/llm-providers/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuditEvent } from '@neburyx/contracts';
import { createProductAuditAdapter } from './audit-adapter.js';
import { createAuditedTextModel } from './audited-text-model.js';
import { createTextModel } from './text-model.js';

// letters only, so that the value also passes the validator of a short error type
const KEY = ['syntheticcredential', 'qqqq'].join('');
const REQUEST = { promptId: 'test.prompt', version: 1, instructions: 'The fixed instructions.', values: 'the values' };
const CONTEXT = { action: 'ask.classify', actorId: 'person-1', actorRole: 'investigator', traceId: 'trace-1' } as const;
const configuration = { model: 'model-a', key: { kind: 'env' as const, name: 'THE_KEY' }, limits: { timeoutMs: 2000, maxRetries: 0, maxTokens: 100, effort: 'low' as const }, cache: { enabled: true, ttl: '5m' as const } };

let stub: LocalStub;
beforeAll(async () => {
  stub = await startLocalStub();
});
afterAll(() => stub.close());
afterEach(() => vi.restoreAllMocks());

/** Whether the credential appears anywhere in what the product keeps or writes; the assertion never prints the text it searched. */
const holdsKey = (value: unknown): boolean => JSON.stringify(value).includes(KEY);

describe('the credential in the outputs of the product, with a server that echoes it', () => {
  it.each([
    ['as the error type of a failed call', json(500, { type: 'error', error: { type: KEY, message: KEY } })],
    ['as the model name of a successful reply', json(200, message({ model: KEY }))],
    ['in the text of a reply', json(200, message({ content: [{ type: 'text', text: KEY }] }))],
  ] as const)('is in no audit event, no report and no line written, %s', async (_name, reply) => {
    stub.reply = reply;
    const written = ['debug', 'info', 'log', 'warn', 'error'].map((level) => vi.spyOn(console, level as 'log').mockImplementation(() => undefined));
    const events: AuditEvent[] = [];
    const reports: unknown[] = [];
    const model = createTextModel({ configuration, env: { THE_KEY: KEY }, baseUrl: stub.baseUrl, onFailure: (failure) => reports.push(failure) });
    const call = createAuditedTextModel({ model, modelRef: configuration.model, adapter: createProductAuditAdapter({ sink: { record: async (event) => void events.push(event) } }) });
    await call.call(REQUEST, CONTEXT, new AbortController().signal);
    expect(events).toHaveLength(1);
    expect(holdsKey(events)).toBe(false);
    expect(holdsKey(reports)).toBe(false);
    expect(holdsKey(written.flatMap((spy) => spy.mock.calls))).toBe(false);
    expect(stub.headers.some((headers) => String(headers['authorization']).includes(KEY))).toBe(true);
  });
});
