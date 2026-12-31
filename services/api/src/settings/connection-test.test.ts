import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adminAiConnectionTestResponseSchema, type ProfileExtension, type ResolvedPrincipal } from '@neburyx/contracts';
import { createEnterpriseExtension } from '@neburyx/ee-ask';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { stringify } from 'yaml';
import { buildApp } from '../app.js';
import { parseServerSettings } from '../identity/server-settings.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent } from '../seams/seams.js';
import { startModelStub } from '../testing/ai-delivery-rig.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeAskFolder, removeAskFolders } from '../testing/ask-folder.js';
import { baseSource } from '../testing/mapping.js';
import { USER_BASED } from '../testing/totp-key.js';
import { makeWebRoot } from '../testing/web-root.js';
import { CONNECTION_TEST_WAIT_MS, createConnectionTestSlot } from './connection-test.js';

const URL = '/v1/admin/ai-data/connection-test';
const webRoot = makeWebRoot();
const folder = makeAskFolder(['demo']);
const keys = mkdtempSync(join(tmpdir(), 'connection-test-'));
const keyPath = join(keys, 'MARK-KEY-PATH');
writeFileSync(keyPath, 'MARK-PROVIDER-KEY');
chmodSync(keyPath, 0o600);

function serverSettings() {
  const parsed = parseServerSettings({ public_url: 'http://localhost:8080' });
  if (!parsed.ok) throw new Error('the server settings of the test are refused');
  return parsed.settings;
}
const mapping = parseMapping(stringify({ auth: USER_BASED, server: { public_url: 'http://localhost:8080' }, sources: [baseSource()] }, { aliasDuplicateObjects: false }), 'neburyx.yaml');

let stub: Awaited<ReturnType<typeof startModelStub>>;
beforeAll(async () => {
  stub = await startModelStub();
});
afterAll(async () => {
  await stub.close();
  removeAskFolders();
  rmSync(webRoot, { recursive: true, force: true });
  rmSync(keys, { recursive: true, force: true });
});
beforeEach(() => {
  stub.bodies.length = 0;
  stub.script('MARK-REPLY');
});

/** The extension's own probes, against the stub. */
async function realProbes(env: Readonly<Record<string, string>> = {}) {
  const extension = createEnterpriseExtension({ modelBaseUrl: stub.url });
  const outcome = await extension.configure?.({ preview: true }, { NEBURYX_ASK_API_KEY_FILE: keyPath, NEBURYX_ASK_MAPPING_FOLDER: folder, NEBURYX_ASK_CLASSIFICATION_MODEL: 'model-of-ask', NEBURYX_SUMMARY_MODEL: 'model-shared', NEBURYX_ASSISTANT_MODEL: 'model-shared', ...env }, { sourceIds: ['demo'] });
  expect(outcome).toMatchObject({ ok: true });
  return extension;
}

interface Options {
  readonly role?: ResolvedPrincipal['role'];
  readonly signedOut?: boolean;
  readonly proof?: boolean;
  readonly available?: boolean;
  readonly extension?: boolean;
  /** Which stored event cannot be written, counted from 1. */
  readonly refusedEvent?: number;
  /** Called as each model is about to be sent to. */
  readonly sending?: (person: { role: ResolvedPrincipal['role'] }) => void;
  /** Called as each event is stored. */
  readonly stored?: (person: { role: ResolvedPrincipal['role'] }) => void;
  readonly env?: Readonly<Record<string, string>>;
  /** Called each time the person is looked up. */
  readonly signedIn?: (person: { role: ResolvedPrincipal['role'] }) => void;
}

async function started(options: Options = {}) {
  const real = await realProbes(options.env);
  const person: { role: ResolvedPrincipal['role'] } = { role: options.role === undefined ? 'administrator' : options.role };
  const resolve = () => {
    options.signedIn?.(person);
    return Promise.resolve(options.signedOut === true ? undefined : { id: '0192f000-0000-7000-8000-0000000000a1', displayName: 'Person One', role: person.role, grantsVersion: 1, grants: [] });
  };
  const principals = { resolve, current: resolve, again: resolve };
  const identity: ProfileExtension = {
    name: 'stand-in-identity',
    routeGroups: [],
    principalResolver: () => principals,
    requestGuard: () => ({ allows: () => options.proof !== false, allowsNavigation: () => true, accepted: async () => {}, sessionProof: () => undefined, preSession: () => ({ cookie: undefined, proof: '' }) }),
  };
  const answer = options.available === false ? { available: false as const } : { available: true as const };
  const extension: ProfileExtension = {
    name: 'stand-in',
    routeGroups: [],
    aiDataFacts: () => real.aiDataFacts?.() ?? { provider: { name: 'anthropic', host: 'api.anthropic.com' }, models: {}, examples: [] },
    aiAvailability: () => ({ ask: answer, summary: answer, assistant: options.available === false ? { available: false } : { available: true, messageWords: 10, model: 'model-shared' } }),
    aiConnectionProbes: (features) =>
      (real.aiConnectionProbes?.(features) ?? []).map((probe) => ({
        ...probe,
        send: (signal) => {
          options.sending?.(person);
          const call = probe.send(signal);
          void call.then(() => (ended += 1));
          return call;
        },
      })),
  };
  const events: AuditEvent[] = [];
  const lines: string[] = [];
  let writes = 0;
  /** How many calls have ended. */
  let ended = 0;
  /** How many requests the model had when each event was stored. */
  const sentAtStore: number[] = [];
  const readAudit = {
    record: async (event: AuditEvent) => {
      writes += 1;
      if (writes === options.refusedEvent) throw new Error('the store is down');
      events.push(event);
      sentAtStore.push(stub.bodies.length);
      options.stored?.(person);
    },
  };
  const app = await buildApp({
    webRoot,
    logger: createLogger({ write: (line: string) => void lines.push(line) }),
    store: memoryAppStore(),
    mapping,
    seams: { ...communitySeams(), policy: createRolePolicy(), principals, audit: { record: async () => {} }, readAudit },
    identity,
    server: serverSettings(),
    ...(options.extension === false ? {} : { extension }),
  });
  const test = (request: { readonly url?: string; readonly payload?: object } = {}) => app.inject({ method: 'POST', url: request.url ?? URL, headers: { host: 'localhost:8080' }, ...(request.payload === undefined ? {} : { payload: request.payload }) });
  return { app, test, events, lines, sentAtStore, ended: () => ended };
}

const tests = (events: readonly AuditEvent[], action: string) => events.filter((event) => event.action === action);

describe('POST /v1/admin/ai-data/connection-test', () => {
  it('calls each distinct model once with the fixed text alone, and answers how each ended', async () => {
    const { app, test, events, sentAtStore } = await started();
    const response = await test();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(adminAiConnectionTestResponseSchema.parse(response.json())).toMatchObject({
      testedAt: expect.any(String),
      outcomes: [{ model: 'model-of-ask', features: ['ask'], outcome: 'ok' }, { model: 'model-shared', features: ['summary', 'assistant'], outcome: 'ok' }],
    });
    expect(stub.bodies).toHaveLength(2);
    for (const body of stub.bodies) {
      const sent: unknown = JSON.parse(body);
      expect(sent).toMatchObject({ messages: [{ role: 'user', content: 'Reply OK' }] });
      expect(sent).not.toHaveProperty('system');
      expect(sent).not.toHaveProperty('tools');
    }
    expect(events.map(({ action }) => action)).toEqual(['ai.connection.test_attempted', 'ai.connection.test_attempted', 'ai.connection.test', 'ai.connection.test']);
    expect(sentAtStore.slice(0, 2)).toEqual([0, 0]);
    const [attempt] = events;
    const results = tests(events, 'ai.connection.test');
    for (const result of results) {
      expect(result).toMatchObject({ result: 'success', traceId: attempt?.traceId, actorId: attempt?.actorId, actorRole: 'administrator' });
      expect(result.detail).toEqual({ connectionTest: { modelRef: expect.stringMatching(/^model-/u), outcome: 'ok', durationMs: expect.any(Number), tokensIn: expect.any(Number), tokensOut: expect.any(Number) } });
    }
    await app.close();
  });

  it('keeps nothing of the reply or the key, in the answer, the events or the log', async () => {
    const { app, test, events, lines } = await started();
    const response = await test();
    expect(response.statusCode).toBe(200);
    expect(stub.bodies).toHaveLength(2);
    // the stub names its own model in the reply, which is no more kept than its text
    expect(`${response.body}${JSON.stringify(events)}${lines.join('')}`).not.toMatch(/MARK-|claude-/u);
    await app.close();
  });

  it('answers no outcome and calls nothing where no feature is configured, or none is part of the deployment', async () => {
    for (const options of [{ available: false }, { extension: false }] as const) {
      const { app, test, events } = await started(options);
      const response = await test();
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({ testedAt: null, outcomes: [] });
      expect(events).toEqual([]);
      await app.close();
    }
    expect(stub.bodies).toEqual([]);
  });

  it.each([1, 2])('sends nothing where attempt %i cannot be stored', async (refusedEvent) => {
    const { app, test } = await started({ refusedEvent });
    const response = await test();
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('AUDIT_UNAVAILABLE');
    expect(stub.bodies).toEqual([]);
    await app.close();
  });

  it.each([3, 4])('answers no outcome where result %i cannot be stored, and still stores the other', async (refusedEvent) => {
    const { app, test, events } = await started({ refusedEvent });
    const response = await test();
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('AUDIT_UNAVAILABLE');
    expect(response.body).not.toContain('model-');
    expect(tests(events, 'ai.connection.test')).toHaveLength(1);
    await app.close();
  });

  it.each([
    ['nobody signed in', { signedOut: true }, 401],
    ['a viewer', { role: 'viewer' }, 403],
    ['an investigator', { role: 'investigator' }, 403],
    ['a person with no role', { role: null }, 403],
    ['a request without its proof', { proof: false }, 403],
  ] as const)('refuses %s and sends nothing', async (_who, options, status) => {
    const { app, test, events } = await started(options);
    const response = await test();
    expect(response.statusCode, response.body).toBe(status);
    expect(stub.bodies).toEqual([]);
    expect(events).toEqual([]);
    await app.close();
  });

  it('calls no model whose name an event cannot carry, says so of its features, and tests the others', async () => {
    const { app, test, events } = await started({ env: { NEBURYX_ASK_CLASSIFICATION_MODEL: 'model of ask' } });
    const response = await test();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().outcomes).toEqual([{ model: 'model of ask', features: ['ask'], outcome: 'name-not-recordable' }, { model: 'model-shared', features: ['summary', 'assistant'], outcome: 'ok' }]);
    expect(stub.bodies).toHaveLength(1);
    expect(events.map(({ action }) => action)).toEqual(['ai.connection.test_attempted', 'ai.connection.test']);
    await app.close();
  });

  it('names no time of a test where no model could be called', async () => {
    const { app, test, events } = await started({ env: { NEBURYX_ASK_CLASSIFICATION_MODEL: 'model of ask', NEBURYX_SUMMARY_MODEL: 'model of summary', NEBURYX_ASSISTANT_MODEL: 'model of assistant' } });
    const response = await test();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ testedAt: null });
    expect(events).toEqual([]);
    expect(stub.bodies).toEqual([]);
    await app.close();
  });

  it('refuses a query or a body', async () => {
    const { app, test } = await started();
    for (const request of [{ url: `${URL}?feature=ask` }, { payload: {} }]) {
      const response = await test(request);
      expect(response.statusCode, response.body).toBe(400);
    }
    expect(stub.bodies).toEqual([]);
    await app.close();
  });

  it('stores the results and withholds the answer from a person who lost access during the call', async () => {
    const { app, test, events } = await started({ sending: (person) => (person.role = 'viewer') });
    const response = await test();
    expect(response.statusCode, response.body).toBeGreaterThanOrEqual(400);
    expect(response.body).not.toContain('model-');
    expect(tests(events, 'ai.connection.test')).toHaveLength(2);
    await app.close();
  });

  it('looks at the person again before anything is sent, and leaves the attempts without a result', async () => {
    const { app, test, events } = await started({ stored: (person) => (person.role = 'viewer') });
    const response = await test();
    expect(response.statusCode, response.body).toBeGreaterThanOrEqual(400);
    expect(stub.bodies).toEqual([]);
    expect(events.filter(({ action }) => action.startsWith('ai.')).map(({ action }) => action)).toEqual(['ai.connection.test_attempted', 'ai.connection.test_attempted']);
    await app.close();
  });
});

/** Holds the next request at the model until it is let go. */
function heldModel() {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  stub.duringNext(() => held);
  return release;
}

/** Moves the clock the wait is measured on, by as much as is added to it. */
function movableClock() {
  const real = performance.now.bind(performance);
  let added = 0;
  const spy = vi.spyOn(performance, 'now').mockImplementation(() => real() + added);
  onTestFinished(() => spy.mockRestore());
  return { pass: (ms: number) => void (added += ms) };
}

describe('how a test that goes wrong is told', () => {
  it('stores and answers the code of each failed call, with nothing the provider said', async () => {
    stub.failNext(2);
    const { app, test, events, lines } = await started();
    const response = await test();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().outcomes.map(({ outcome }: { outcome: string }) => outcome)).toEqual(['provider-error', 'provider-error']);
    for (const result of tests(events, 'ai.connection.test')) expect(result).toMatchObject({ result: 'failed', detail: { connectionTest: { outcome: 'provider-error', tokensIn: 'unknown', tokensOut: 'unknown' } } });
    expect(`${response.body}${JSON.stringify(events)}${lines.join('')}`).not.toContain('told to fail');
    await app.close();
  });

  it('says rejected and sends nothing where the key cannot be read, and lets the next test run at once', async () => {
    const removed = join(keys, 'removed');
    writeFileSync(removed, 'MARK-PROVIDER-KEY');
    chmodSync(removed, 0o600);
    const { app, test } = await started({ env: { NEBURYX_ASK_API_KEY_FILE: removed } });
    rmSync(removed);
    for (let press = 0; press < 2; press += 1) {
      const response = await test();
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().outcomes.map(({ outcome }: { outcome: string }) => outcome)).toEqual(['rejected', 'rejected']);
    }
    expect(stub.bodies).toEqual([]);
    await app.close();
  });

  it('refuses a second test while one runs, and calls nothing for it', async () => {
    const release = heldModel();
    const { app, test, events } = await started();
    const first = test();
    await vi.waitFor(() => expect(stub.bodies).toHaveLength(2));
    const second = await test();
    expect(second.statusCode, second.body).toBe(409);
    expect(second.json().error).toMatchObject({ code: 'CONFLICT', retryable: true, details: { reason: 'connection-test-running' } });
    expect(stub.bodies).toHaveLength(2);
    release();
    expect((await first).statusCode).toBe(200);
    expect(events).toHaveLength(4);
    await app.close();
  });

  it('refuses a test within 30 seconds of one that sent something, naming the whole seconds left, and allows one after', async () => {
    const clock = movableClock();
    const { app, test, events } = await started();
    expect((await test()).statusCode).toBe(200);
    clock.pass(10_500);
    const soon = await test();
    expect(soon.statusCode, soon.body).toBe(409);
    expect(soon.json().error.details).toEqual({ reason: 'connection-test-too-soon', retryAfterMs: 20_000 });
    expect(stub.bodies).toHaveLength(2);
    expect(events).toHaveLength(4);
    clock.pass(20_000);
    expect((await test()).statusCode).toBe(200);
    expect(stub.bodies).toHaveLength(4);
    await app.close();
  });

  it.each([1, 3])('frees the slot after a test whose event %i cannot be stored, and waits only if something was sent', async (refusedEvent) => {
    const { app, test } = await started({ refusedEvent });
    expect((await test()).statusCode).toBe(503);
    const next = await test();
    if (refusedEvent === 1) expect(next.statusCode, next.body).toBe(200);
    else expect(next.json().error.details.reason).toBe('connection-test-too-soon');
    await app.close();
  });

  it('frees the slot after a test refused at the look before sending', async () => {
    let demote = true;
    const { app, test } = await started({ stored: (person) => void (demote && (person.role = 'viewer')), signedIn: (person) => void (demote || (person.role = 'administrator')) });
    expect((await test()).statusCode).toBeGreaterThanOrEqual(400);
    expect(stub.bodies).toEqual([]);
    demote = false;
    const next = await test();
    expect(next.statusCode, next.body).toBe(200);
    await app.close();
  });

  it('ends the calls when the client goes away, and stores those still running as cancelled', async () => {
    const release = heldModel();
    const { app, events, ended } = await started();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    if (address === null || typeof address === 'string') throw new Error('the application has no port');
    const client = httpRequest({ host: '127.0.0.1', port: address.port, path: URL, method: 'POST', headers: { host: 'localhost:8080' } });
    client.on('error', () => undefined);
    client.end();
    // one model has answered and one is held: the finished one keeps its own outcome
    await vi.waitFor(() => expect(stub.bodies).toHaveLength(2));
    await vi.waitFor(() => expect(ended()).toBe(1));
    client.destroy();
    await vi.waitFor(() => expect(tests(events, 'ai.connection.test')).toHaveLength(2));
    expect(tests(events, 'ai.connection.test').map(({ detail }) => (detail && 'connectionTest' in detail ? detail.connectionTest.outcome : undefined)).sort()).toEqual(['cancelled', 'ok']);
    release();
    await app.close();
  });
});

describe('the slot of the connection test', () => {
  it('counts the wait from the end of a test that sent something, in whole seconds rounded up', () => {
    let now = 1_000;
    const slot = createConnectionTestSlot(() => now);
    slot.claim();
    expect(() => slot.claim()).toThrow('CONFLICT');
    now += 5_000;
    slot.release(true);
    now += CONNECTION_TEST_WAIT_MS - 1;
    expect(() => slot.claim()).toThrow(expect.objectContaining({ details: { reason: 'connection-test-too-soon', retryAfterMs: 1_000 } }));
    now += 1;
    slot.claim();
    slot.release(false);
    expect(() => slot.claim()).not.toThrow();
  });
});
