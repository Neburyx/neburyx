import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { json, message, startLocalStub, type LocalStub } from '@neburyx-kit/llm-providers/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { configureProvider, type ProviderConfiguration } from './provider-configuration.js';
import { createTextModel } from './text-model.js';

const REQUEST = { promptId: 'test.prompt', version: 1, instructions: 'Summarise.', values: 'a synthetic view' };
const SIGNAL = new AbortController().signal;
const KEY_ONE = ['synthetic', 'key', 'one', '1111'].join('-');
const KEY_TWO = ['synthetic', 'key', 'two', '2222'].join('-');
const LIMITS = { timeoutMs: 2000, maxRetries: 0, maxTokens: 64, effort: 'low' } as const;
const CACHE = { enabled: false, ttl: '5m' } as const;

const folder = mkdtempSync(join(tmpdir(), 'ee-text-model-key-'));
let stub: LocalStub;
beforeAll(async () => {
  stub = await startLocalStub();
  stub.reply = json(200, message());
});
afterAll(async () => {
  await stub.close();
  rmSync(folder, { recursive: true, force: true });
});
afterEach(() => {
  stub.bodies.length = 0;
  stub.headers.length = 0;
});

const fileConfiguration = (path: string): Pick<ProviderConfiguration, 'model' | 'key' | 'limits' | 'cache'> => ({ model: 'm', key: { kind: 'file', path }, limits: LIMITS, cache: CACHE });
const envConfiguration = (name: string): Pick<ProviderConfiguration, 'model' | 'key' | 'limits' | 'cache'> => ({ model: 'm', key: { kind: 'env', name }, limits: LIMITS, cache: CACHE });
const keyFile = (name: string, text: string, mode: number): string => {
  const path = join(folder, name);
  writeFileSync(path, text);
  chmodSync(path, mode);
  return path;
};
const bearer = (index = 0): string | string[] | undefined => stub.headers[index]?.authorization;

describe('a key that cannot be used at a call, though it was valid at start-up', () => {
  it.each([
    ['a file readable by the group', () => keyFile('group-read', KEY_ONE, 0o640)],
    ['a file writable by the group', () => keyFile('group-write', KEY_ONE, 0o620)],
    ['a file readable by others', () => keyFile('other-read', KEY_ONE, 0o604)],
    ['an empty file', () => keyFile('empty', '', 0o600)],
    ['a file with two lines', () => keyFile('two-lines', `${KEY_ONE}\n${KEY_TWO}\n`, 0o600)],
    ['an assignment with no value', () => keyFile('no-value', 'NAME=\n', 0o600)],
    ['a file that does not exist', () => join(folder, 'missing')],
    [
      'a directory',
      () => {
        const path = join(folder, 'a-directory');
        mkdirSync(path);
        return path;
      },
    ],
  ])('answers rejected and sends no request for %s', async (_name, make) => {
    const model = createTextModel({ configuration: fileConfiguration(make()), env: {}, baseUrl: stub.baseUrl });
    const answer = await model.complete(REQUEST, SIGNAL);
    expect(answer).toMatchObject({ status: 'failed', code: 'rejected', usage: { state: 'unknown' }, prompt: { id: 'test.prompt', version: 1 } });
    expect(stub.bodies).toHaveLength(0);
  });

  it.each([
    ['unset', {}],
    ['empty', { TEST_KEY: '' }],
    ['blank', { TEST_KEY: '   ' }],
  ])('answers rejected and sends no request for a variable that is %s', async (_name, env) => {
    const model = createTextModel({ configuration: envConfiguration('TEST_KEY'), env, baseUrl: stub.baseUrl });
    expect(await model.complete(REQUEST, SIGNAL)).toMatchObject({ status: 'failed', code: 'rejected' });
    expect(stub.bodies).toHaveLength(0);
  });

  it('answers rejected with no request for an already aborted call with no key, as the old client does', async () => {
    const aborted = new AbortController();
    aborted.abort();
    const model = createTextModel({ configuration: envConfiguration('TEST_KEY'), env: {}, baseUrl: stub.baseUrl });
    expect(await model.complete(REQUEST, aborted.signal)).toMatchObject({ status: 'failed', code: 'rejected' });
    expect(stub.bodies).toHaveLength(0);
  });
});

describe('the key read at each call', () => {
  it('reads a bare key and a NAME=value line from the file', async () => {
    for (const [name, text] of [['bare', `${KEY_ONE}\n`], ['assignment', `export TEST_KEY="${KEY_TWO}"\n`]] as const) {
      const model = createTextModel({ configuration: fileConfiguration(keyFile(name, text, 0o600)), env: {}, baseUrl: stub.baseUrl });
      expect(await model.complete(REQUEST, SIGNAL)).toMatchObject({ status: 'ok' });
    }
    expect([bearer(0), bearer(1)]).toEqual([`Bearer ${KEY_ONE}`, `Bearer ${KEY_TWO}`]);
  });

  it('takes a changed file and a changed variable at the next call, and a removed one is rejected with no request', async () => {
    const path = keyFile('rotating', KEY_ONE, 0o600);
    const fromFile = createTextModel({ configuration: fileConfiguration(path), env: {}, baseUrl: stub.baseUrl });
    await fromFile.complete(REQUEST, SIGNAL);
    writeFileSync(path, KEY_TWO);
    await fromFile.complete(REQUEST, SIGNAL);
    expect([bearer(0), bearer(1)]).toEqual([`Bearer ${KEY_ONE}`, `Bearer ${KEY_TWO}`]);
    rmSync(path);
    expect(await fromFile.complete(REQUEST, SIGNAL)).toMatchObject({ status: 'failed', code: 'rejected' });

    const env: Record<string, string | undefined> = { TEST_KEY: KEY_ONE };
    const fromEnv = createTextModel({ configuration: envConfiguration('TEST_KEY'), env, baseUrl: stub.baseUrl });
    await fromEnv.complete(REQUEST, SIGNAL);
    env.TEST_KEY = KEY_TWO;
    await fromEnv.complete(REQUEST, SIGNAL);
    delete env.TEST_KEY;
    expect(await fromEnv.complete(REQUEST, SIGNAL)).toMatchObject({ status: 'failed', code: 'rejected' });
    expect([bearer(2), bearer(3)]).toEqual([`Bearer ${KEY_ONE}`, `Bearer ${KEY_TWO}`]);
    expect(stub.bodies).toHaveLength(4);
  });

  it('gives each of two calls in flight together its own key', async () => {
    const first = createTextModel({ configuration: envConfiguration('TEST_KEY'), env: { TEST_KEY: KEY_ONE }, baseUrl: stub.baseUrl });
    const second = createTextModel({ configuration: envConfiguration('TEST_KEY'), env: { TEST_KEY: KEY_TWO }, baseUrl: stub.baseUrl });
    await Promise.all([first.complete(REQUEST, SIGNAL), second.complete(REQUEST, SIGNAL)]);
    expect(stub.headers.map((headers) => headers.authorization).sort()).toEqual([`Bearer ${KEY_ONE}`, `Bearer ${KEY_TWO}`]);
  });
});

describe('the start-up validation of the key, which is unchanged', () => {
  it('refuses a missing reference, both references and an invalid key file with the messages of today', async () => {
    const none = await configureProvider({});
    const both = await configureProvider({ NEBURYX_ASK_API_KEY: KEY_ONE, NEBURYX_ASK_API_KEY_FILE: '/tmp/x' });
    const loose = await configureProvider({ NEBURYX_ASK_API_KEY_FILE: keyFile('start-up-loose', KEY_ONE, 0o640) });
    for (const result of [none, both, loose]) expect(result.outcome.ok).toBe(false);
    expect(JSON.stringify([none.outcome, both.outcome])).toContain('is required when the AI preview is on');
    expect(JSON.stringify(both.outcome)).toContain('are both set; set one');
    expect(JSON.stringify(loose.outcome)).toContain('owner-only access is required');
    expect(JSON.stringify([none, both, loose])).not.toContain(KEY_ONE);
  });
});
