import { json, message, startLocalStub, type LocalStub } from '@neburyx-kit/llm-providers/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ProviderConfiguration } from './provider-configuration.js';
import { createTextModel } from './text-model.js';
import { productProviderOf } from './reply-contract.js';

const KEY = ['synthetic', 'credential', '5555'].join('-');
const SIGNAL = new AbortController().signal;
const WITH_INSTRUCTIONS = { promptId: 'test.prompt', version: 1, instructions: 'The fixed instructions.', values: 'the values of this call' };
const NO_INSTRUCTIONS = { promptId: 'test.prompt', version: 1, values: 'the values of this call' };

let stub: LocalStub;
beforeAll(async () => {
  stub = await startLocalStub();
  stub.reply = json(200, message());
});
afterAll(() => stub.close());
afterEach(() => {
  stub.bodies.length = 0;
  stub.reply = json(200, message());
});

const modelWith = (cache: ProviderConfiguration['cache']) =>
  createTextModel({ configuration: { model: 'm', key: { kind: 'env', name: 'TEST_KEY' }, limits: { timeoutMs: 2000, maxRetries: 0, maxTokens: 64, effort: 'low' }, cache }, env: { TEST_KEY: KEY }, baseUrl: stub.baseUrl });
const sentBody = (): { system?: unknown; messages: { role: string; content: unknown }[] } => JSON.parse(stub.bodies[0] ?? '{}') as { system?: unknown; messages: { role: string; content: unknown }[] };

describe('what the wire shows for each caching setting', () => {
  it('sends, with caching on and a lifetime of 5m, a cached system block of the instructions alone with no ttl field, and the values as the user message', async () => {
    await modelWith({ enabled: true, ttl: '5m' }).complete(WITH_INSTRUCTIONS, SIGNAL);
    expect(sentBody()).toMatchObject({ system: [{ type: 'text', text: 'The fixed instructions.', cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: 'the values of this call' }] });
    expect(JSON.stringify(sentBody().system)).not.toContain('"ttl"');
  });

  it('names the lifetime of 1h in the cache breakpoint', async () => {
    await modelWith({ enabled: true, ttl: '1h' }).complete(WITH_INSTRUCTIONS, SIGNAL);
    expect(sentBody()).toMatchObject({ system: [{ text: 'The fixed instructions.', cache_control: { type: 'ephemeral', ttl: '1h' } }], messages: [{ role: 'user', content: 'the values of this call' }] });
  });

  it('sends, with caching off, one user message of the instructions, a blank line and the values, and no system block', async () => {
    await modelWith({ enabled: false, ttl: '5m' }).complete(WITH_INSTRUCTIONS, SIGNAL);
    const body = sentBody();
    expect(body.system).toBeUndefined();
    expect(body.messages).toEqual([{ role: 'user', content: 'The fixed instructions.\n\nthe values of this call' }]);
  });

  it.each([true, false])('sends one user message of the values when there are no instructions (caching %s)', async (enabled) => {
    await modelWith({ enabled, ttl: '5m' }).complete(NO_INSTRUCTIONS, SIGNAL);
    const body = sentBody();
    expect(body.system).toBeUndefined();
    expect(body.messages).toEqual([{ role: 'user', content: 'the values of this call' }]);
  });
});

describe('the cache counts of an answer', () => {
  it('keeps a stated zero as zero and leaves a count the service did not state out, never zero', async () => {
    stub.reply = json(200, message({ usage: { input_tokens: 5, output_tokens: 6, cache_read_input_tokens: 0 } }));
    const answer = await productProviderOf(modelWith({ enabled: true, ttl: '5m' })).complete(WITH_INSTRUCTIONS, SIGNAL);
    expect(answer.status === 'ok' ? answer.usage : undefined).toEqual({ kind: 'known', inputTokens: 5, outputTokens: 6, cacheReadTokens: 0 });
  });
});
