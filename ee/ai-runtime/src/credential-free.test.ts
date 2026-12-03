import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { json, message, startLocalStub, type LocalStub } from '@neburyx-kit/llm-providers/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuditEvent, ExtensionLogger } from '@neburyx/contracts';
import { createProductAuditAdapter } from './audit-adapter.js';
import { createAuditedTextModel } from './audited-text-model.js';
import { createFailureReporter } from './failure-line.js';
import type { ProviderConfiguration } from './provider-configuration.js';
import { createTextModel } from './text-model.js';

// letters only, so that the value also passes the validator of a short error type
const KEY = ['syntheticcredential', 'qqqq'].join('');
const FOLDER_NAME = 'distinctivefoldername';
const REQUEST = { promptId: 'test.prompt', version: 1, instructions: 'The fixed instructions.', values: 'the values' };
const CONTEXT = { action: 'ask.classify', actorId: 'person-1', actorRole: 'investigator', traceId: 'trace-1' } as const;
const base = { model: 'model-a', limits: { timeoutMs: 2000, maxRetries: 0, maxTokens: 100, effort: 'low' as const }, cache: { enabled: true, ttl: '5m' as const } };

let stub: LocalStub;
const folders: string[] = [];
beforeAll(async () => {
  stub = await startLocalStub();
});
afterAll(async () => {
  await stub.close();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});
afterEach(() => vi.restoreAllMocks());

/** Whether the text appears anywhere in what the product keeps or writes; the assertion never prints the text it searched. */
const holds = (value: unknown, text: string): boolean => JSON.stringify(value).includes(text);

function keyFile(readable: boolean): string {
  const folder = mkdtempSync(join(tmpdir(), `${FOLDER_NAME}-`));
  folders.push(folder);
  const path = join(folder, 'the-key');
  writeFileSync(path, KEY, { mode: 0o600 });
  if (!readable) chmodSync(path, 0o666);
  return path;
}

const SOURCES: ReadonlyArray<readonly [string, () => { configuration: Pick<ProviderConfiguration, 'model' | 'key' | 'limits' | 'cache'>; env: Record<string, string>; path?: string }]> = [
  ['an environment key', () => ({ configuration: { ...base, key: { kind: 'env', name: 'THE_KEY' } }, env: { THE_KEY: KEY } })],
  [
    'a key file',
    () => {
      const path = keyFile(true);
      return { configuration: { ...base, key: { kind: 'file', path } }, env: {}, path };
    },
  ],
];

const ECHOES = [
  ['as the error type of a failed call', json(500, { type: 'error', error: { type: KEY, message: KEY } })],
  ['as the model name of a successful reply', json(200, message({ model: KEY }))],
  ['in the text of a reply', json(200, message({ content: [{ type: 'text', text: KEY }] }))],
] as const;

describe('the credential in the outputs of the product, with a server that echoes it', () => {
  describe.each(SOURCES)('with %s', (_source, make) => {
    it.each(ECHOES)('is in no audit event, no report, no log line and no line written, %s', async (_name, reply) => {
      stub.reply = reply;
      const before = stub.headers.length;
      const { configuration, env, path } = make();
      const written = ['debug', 'info', 'log', 'warn', 'error'].map((level) => vi.spyOn(console, level as 'log').mockImplementation(() => undefined));
      const events: AuditEvent[] = [];
      const lines: unknown[] = [];
      const logger = { warn: (...given: unknown[]) => void lines.push(given), info: () => undefined, error: () => undefined, debug: () => undefined } as unknown as ExtensionLogger;
      const report = createFailureReporter(() => logger);
      const model = createTextModel({ configuration, env, baseUrl: stub.baseUrl, onFailure: report });
      const call = createAuditedTextModel({ model, modelRef: configuration.model, adapter: createProductAuditAdapter({ sink: { record: async (event) => void events.push(event) } }) });
      await call.call(REQUEST, CONTEXT, new AbortController().signal);
      const seen = [events, lines, written.flatMap((spy) => spy.mock.calls)];
      expect(events).toHaveLength(1);
      // the call went out with the key, so the echo checks below test something; a boolean, so a failure cannot print the header
      expect(stub.headers.length - before).toBe(1);
      expect(stub.headers.slice(before).every((headers) => String(headers['authorization']).includes(KEY))).toBe(true);
      for (const output of seen) {
        expect(holds(output, KEY)).toBe(false);
        if (path !== undefined) expect(holds(output, path) || holds(output, FOLDER_NAME)).toBe(false);
      }
    });
  });

  it('names no path of a key file that cannot be read: the call answers rejected, sends nothing and writes the path nowhere', async () => {
    const before = stub.bodies.length;
    const path = keyFile(false);
    const written = ['debug', 'info', 'log', 'warn', 'error'].map((level) => vi.spyOn(console, level as 'log').mockImplementation(() => undefined));
    const events: AuditEvent[] = [];
    const lines: unknown[] = [];
    const logger = { warn: (...given: unknown[]) => void lines.push(given), info: () => undefined, error: () => undefined, debug: () => undefined } as unknown as ExtensionLogger;
    const model = createTextModel({ configuration: { ...base, key: { kind: 'file', path } }, env: {}, baseUrl: stub.baseUrl, onFailure: createFailureReporter(() => logger) });
    const call = createAuditedTextModel({ model, modelRef: base.model, adapter: createProductAuditAdapter({ sink: { record: async (event) => void events.push(event) } }) });
    const answer = await call.call(REQUEST, CONTEXT, new AbortController().signal);
    expect(answer).toMatchObject({ status: 'failed', code: 'rejected' });
    expect(stub.bodies).toHaveLength(before);
    for (const output of [events, lines, answer, written.flatMap((spy) => spy.mock.calls)]) {
      expect(holds(output, path)).toBe(false);
      expect(holds(output, FOLDER_NAME)).toBe(false);
      expect(holds(output, KEY)).toBe(false);
    }
  });
});

describe('the failure line of the product', () => {
  it('says why a call that was refused a redirect failed, and never where the redirect pointed', async () => {
    stub.reply = (response) => {
      response.writeHead(307, { location: 'http://127.0.0.1:9/elsewhere?secret=1' });
      response.end();
    };
    const lines: unknown[] = [];
    const logger = { warn: (...given: unknown[]) => void lines.push(given), info: () => undefined, error: () => undefined, debug: () => undefined } as unknown as ExtensionLogger;
    const model = createTextModel({ configuration: { ...base, key: { kind: 'env', name: 'THE_KEY' } }, env: { THE_KEY: KEY }, baseUrl: stub.baseUrl, onFailure: createFailureReporter(() => logger) });
    await model.complete(REQUEST, new AbortController().signal);
    expect(lines).toEqual([[{ event: 'ai.provider_failure', code: 'unreachable', reason: 'redirect-refused' }, 'a model call failed']]);
    expect(holds(lines, 'secret')).toBe(false);
  });
});
