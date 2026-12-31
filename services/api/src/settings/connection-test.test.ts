import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adminAiConnectionTestResponseSchema, type ProfileExtension, type ResolvedPrincipal } from '@neburyx/contracts';
import { createEnterpriseExtension } from '@neburyx/ee-ask';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
}

async function started(options: Options = {}) {
  const real = await realProbes(options.env);
  const person: { role: ResolvedPrincipal['role'] } = { role: options.role === undefined ? 'administrator' : options.role };
  const resolve = () => Promise.resolve(options.signedOut === true ? undefined : { id: '0192f000-0000-7000-8000-0000000000a1', displayName: 'Person One', role: person.role, grantsVersion: 1, grants: [] });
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
      (real.aiConnectionProbes?.(features) ?? []).map((probe) => ({ ...probe, send: (signal) => (options.sending?.(person), probe.send(signal)) })),
  };
  const events: AuditEvent[] = [];
  const lines: string[] = [];
  let writes = 0;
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
  return { app, test, events, lines, sentAtStore };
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
