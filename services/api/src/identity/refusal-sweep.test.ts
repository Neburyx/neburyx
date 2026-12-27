import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_ENABLED_VARIABLE, ANONYMOUS_ACTOR_ID, errorResponseSchema, type PrincipalRequest, type PrincipalResolver } from '@neburyx/contracts';
import { createIdentityExtension } from '@neburyx/ee-auth';
import { createEvidenceExtension } from '@neburyx/ee-evidence';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { createAuditQueue } from '../audit/queue.js';
import { createStdoutSink } from '../audit/stdout-sink.js';
import { stopQueues, wireAudit } from '../audit/wiring.js';
import { createExportFileStore } from '../exports/store.js';
import { buildApp, registeredRoutesOf, type AppOptions } from '../app.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, AuditSink, Principal } from '../seams/seams.js';
import { appOf, boot, PROVIDER, removeAgentBootFolders, withSource } from '../testing/agent-boot.js';
import { memoryAppStore, type MemoryAppStore } from '../testing/app-store.js';
import { makeAskFolder } from '../testing/ask-folder.js';
import { TestExecutor } from '../testing/gate.js';
import { createMemoryAuditStore } from '../testing/memory-audit-store.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => {
  rmSync(webRoot, { recursive: true, force: true });
  removeAgentBootFolders();
});

const mapping = parseMapping(fileOf(baseSource({ id: 'demo' })), 'neburyx.yaml');

function nobody(): { readonly resolver: PrincipalResolver; readonly seen: PrincipalRequest[] } {
  const seen: PrincipalRequest[] = [];
  return { seen, resolver: { resolve: async (request) => (seen.push(request), undefined), current: async () => undefined, again: async () => undefined } };
}

const exportDirectory = mkdtempSync(join(tmpdir(), 'nbx-sweep-'));
afterAll(() => rmSync(exportDirectory, { recursive: true, force: true }));

/** The store with every call to it noted: a refused request makes none. */
function watched(): { readonly store: MemoryAppStore; readonly used: string[] } {
  const used: string[] = [];
  const store = new Proxy(memoryAppStore(), {
    get: (target, name, receiver) => {
      const value: unknown = Reflect.get(target, name, receiver);
      return typeof value !== 'function' ? value : (...given: unknown[]) => (used.push(String(name)), Reflect.apply(value, target, given) as unknown);
    },
  });
  return { store, used };
}

interface Started {
  readonly app: FastifyInstance;
  readonly used: string[];
  readonly gateCalls: () => number;
}

async function coreApp(resolver: PrincipalResolver, audit: AuditSink, extension?: AppOptions['extension'], more: Partial<AppOptions> = {}): Promise<Started> {
  const executor = new TestExecutor();
  const { store, used } = watched();
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, gate: testSourceGate(mapping, { executor }).gate, exportFiles: createExportFileStore(exportDirectory), seams: { ...communitySeams(), principals: resolver, audit }, ...(extension === undefined ? {} : { extension, previewOn: true }), ...more });
  return { app, used, gateCalls: () => executor.calls.length };
}

async function aiApp(resolver: PrincipalResolver): Promise<Started> {
  const { store, used } = watched();
  const booted = await boot({ ...PROVIDER, [AGENT_ENABLED_VARIABLE]: 'on', NEBURYX_CONFIG: withSource, NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo']) }, { principals: resolver, appStore: store });
  const app = appOf(booted);
  // the start itself may read a source; only what a request does is counted
  const before = booted.gateCalls.length;
  return { app, used, gateCalls: () => booted.gateCalls.length - before };
}

/** An installation with a mode and the sign-in code mounted; who a request names is the test's to say (the code's own resolver names nobody, which its unit tests show). */
function signInApp(mode: 'sso' | 'user_based', resolver: PrincipalResolver, audit: AuditSink, extension?: AppOptions['extension']): Promise<Started> {
  return coreApp(resolver, audit, extension, { identity: createIdentityExtension(), mapping: { ...mapping, auth: mode === 'sso' ? { mode, sso: { issuer: 'https://id.example.test', clientId: 'neburyx', clientSecretEnv: 'OIDC_CLIENT_SECRET' } } : { mode } } });
}

interface Answer {
  readonly label: string;
  readonly status: number;
  readonly code: string | undefined;
  readonly traced: boolean;
  readonly bodyLength: number;
  readonly used: readonly string[];
}

/** Every route that needs a person, asked once with a body that is not JSON, which only a refusal made before the body is read can answer. */
async function sweep({ app, used }: Started, seen: readonly PrincipalRequest[]): Promise<Answer[]> {
  const routes = registeredRoutesOf(app).filter((route) => route.permission === 'principal');
  const answers: Answer[] = [];
  used.length = 0;
  for (const { method, url } of routes) {
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST' && method !== 'PUT' && method !== 'DELETE') throw new Error(`the sweep cannot call ${method} ${url}`);
    const sent = method === 'GET' || method === 'HEAD' ? {} : { payload: '{', headers: { 'content-type': 'application/json' } };
    const before = seen.length;
    const response = await app.inject({ method, url: url.replace(/:[A-Za-z]+/g, 'x'), ...sent });
    const label = `${method} ${url}`;
    expect(seen.length - before, label).toBe(1);
    const body = method === 'HEAD' || response.statusCode < 400 ? undefined : errorResponseSchema.parse(response.json());
    if (body !== undefined) expect(body.error.traceId, label).toBe(response.headers['x-trace-id']);
    answers.push({ label, status: response.statusCode, code: body === undefined ? undefined : String(body.error.code), traced: response.headers['x-trace-id'] !== undefined, bodyLength: response.body.length, used: [...used] });
    used.length = 0;
  }
  return answers;
}

/** Each route that was not answered as it should have been or that reached the store, with what it answered and what it reached, so that a route which crashed is not told as one which let a person in. */
const letThrough = (answers: readonly Answer[], status: (label: string) => number, allowed?: string): string[] =>
  answers
    .filter((answer) => answer.status !== status(answer.label) || (answer.label === allowed ? answer.used.includes('listSources') : answer.used.length > 0))
    .map(({ label, status: answered, code, used }) => `[${[`${label} answered ${answered}`, code, used.length === 0 ? undefined : `after ${[...new Set(used)].sort().join(' and ')}`].filter((part) => part !== undefined).join(' ')}]`);

const openRoutes = (app: FastifyInstance): string[] => registeredRoutesOf(app).filter((route) => route.permission !== 'principal' && route.method === 'GET').map((route) => route.url).sort();

const EVERY_VARIANT_HAS = ['POST /v1/investigations/:id/exports', 'GET /v1/exports/:id/download', 'POST /v1/investigations/:id/evidence-packs', 'GET /v1/evidence-packs/:id/download', 'GET /v1/entities/:sourceId/:entityType/:stableId', 'POST /v1/investigations'];

const variants: readonly (readonly [string, (resolver: PrincipalResolver, audit: AuditSink) => Promise<Started>, readonly string[]])[] = [
  ['with no extension', (resolver, audit) => coreApp(resolver, audit), []],
  ['with the evidence extension', (resolver, audit) => coreApp(resolver, audit, createEvidenceExtension()), ['GET /v1/investigations/:id/evidence-packs']],
  ['with the AI extension', (resolver) => aiApp(resolver), ['POST /v1/ask', 'POST /v1/assistant/turns', 'GET /v1/agent/plan']],
  ['in sso with the sign-in code', (resolver, audit) => signInApp('sso', resolver, audit), ['POST /v1/assistant/turns', 'POST /v1/me/password']],
  ['in user_based with the sign-in code and evidence', (resolver, audit) => signInApp('user_based', resolver, audit, createEvidenceExtension()), ['GET /v1/investigations/:id/evidence-packs', 'POST /v1/me/password']],
];

/** The committed contract must say of each route what the running application does. */
function declaredRefusals(): ReadonlyMap<string, readonly string[]> {
  const document = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../packages/contracts/openapi.json', import.meta.url)), 'utf8')) as { paths: Record<string, Record<string, { responses: Record<string, { description?: string }> }>> };
  return new Map(Object.entries(document.paths).flatMap(([path, operations]) => Object.entries(operations).map(([method, operation]) => [`${method.toUpperCase()} ${path.replace(/\{([A-Za-z]+)\}/g, ':$1')}`, [...('401' in operation.responses ? ['nobody'] : []), ...(/no role \(ACCESS_DENIED\)/.test(operation.responses['403']?.description ?? '') ? ['no role'] : [])]] as const)));
}

describe('what the sweep says of a route', () => {
  const answer = { label: 'GET /v1/thing', traced: true, bodyLength: 2, used: [] as const };

  it.each([
    ['answered with an internal error', { ...answer, status: 500, code: 'INTERNAL_ERROR' }, ['[GET /v1/thing answered 500 INTERNAL_ERROR]']],
    ['let past the refusal', { ...answer, status: 400, code: 'INVALID_REQUEST' }, ['[GET /v1/thing answered 400 INVALID_REQUEST]']],
    ['refused only after the store was read', { ...answer, status: 401, code: 'UNAUTHENTICATED', used: ['listSources'] }, ['[GET /v1/thing answered 401 UNAUTHENTICATED after listSources]']],
    ['refused with nothing read', { ...answer, status: 401, code: 'UNAUTHENTICATED' }, []],
  ])('tells a route %s', (_name, given, said) => {
    expect(letThrough([given], () => 401)).toEqual(said);
  });
});

describe('a request that names nobody', () => {
  it.each(variants)('is refused by every route that needs a person, %s', async (_name, start, own) => {
    const { resolver, seen } = nobody();
    const events: AuditEvent[] = [];
    const started = await start(resolver, { record: async (event) => void events.push(event) });
    const { app } = started;
    const answers = await sweep(started, seen);
    const through = letThrough(answers, () => 401);
    expect(through, through.join(' ')).toEqual([]);
    expect(started.gateCalls()).toBe(0);
    expect(answers.map((answer) => answer.label)).toEqual(expect.arrayContaining([...EVERY_VARIANT_HAS, ...own]));
    for (const answer of answers) {
      expect(answer, answer.label).toMatchObject({ traced: true });
      if (answer.label.startsWith('HEAD ')) expect(answer.bodyLength, answer.label).toBe(0);
      else expect(answer.code, answer.label).toBe('UNAUTHENTICATED');
    }
    expect(openRoutes(app)).toEqual(['/healthz', '/readyz', '/v1/auth/sign-in']);
    expect((await app.inject({ url: '/healthz' })).statusCode).toBe(200);
    await app.close();
  });

  it('reads no source, and hands the queue one event that holds nothing of the request', async () => {
    const events: AuditEvent[] = [];
    const { app, gateCalls } = await coreApp(nobody().resolver, { record: async (event) => void events.push(event) });
    const response = await app.inject({ method: 'GET', url: '/v1/entities/demo/node_a/SECRET-VALUE?x=SECRET-VALUE', headers: { cookie: 'session=SECRET-VALUE' } });
    expect(response.statusCode).toBe(401);
    expect(events).toEqual([{ actorId: ANONYMOUS_ACTOR_ID, actorRole: null, action: 'access.denied', result: 'denied', traceId: response.headers['x-trace-id'] }]);
    expect(gateCalls()).toBe(0);
    await app.close();
  });

  it('is declared by the contract on every operation the application registers', async () => {
    const declared = declaredRefusals();
    const started = await aiApp(nobody().resolver);
    const registered = registeredRoutesOf(started.app).filter((route) => route.method !== 'HEAD');
    // the sign-in routes, the password change among them, are registered only with the sign-in code, which this application does not load
    expect(registered.map((route) => `${route.method} ${route.url}`).sort()).toEqual([...declared.keys()].filter((label) => !/^[A-Z]+ \/v1\/auth\/(?!sign-in$)/.test(label) && label !== 'POST /v1/me/password').sort());
    for (const route of registered) {
      const label = `${route.method} ${route.url}`;
      expect(declared.get(label), label).toEqual(route.permission !== 'principal' ? [] : route.url === '/v1/me' ? ['nobody'] : ['nobody', 'no role']);
    }
    await started.app.close();
  });

  it('is still refused when the event cannot be written, and the loss is counted', async () => {
    const queue = createAuditQueue({ sinks: [{ name: 'broken', sink: { record: () => Promise.reject(new Error('the store is down')) } }], settings: { queueSize: 10, retryLimit: 0, retryWaitMs: 1, writeTimeoutMs: 100 }, logger: { warn: () => undefined } });
    const { app } = await coreApp(nobody().resolver, queue.sink);
    expect((await app.inject({ url: '/v1/me' })).statusCode).toBe(401);
    await expect.poll(() => queue.counts().failed).toBe(1);
    await queue.stop(100);
    await app.close();
  });

  it('gets the probes, the web files and the not-found answers as before', async () => {
    const { resolver, seen } = nobody();
    const { app } = await coreApp(resolver, { record: async () => undefined });
    expect((await app.inject({ url: '/healthz' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/assets/app.js' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/v1/nothing' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'HEAD', url: '/v1/me' })).statusCode).toBe(404);
    expect(seen).toHaveLength(0);
    await app.close();
  });
});

describe('a person with no role', () => {
  const ROLELESS: Principal = { id: '0192f000-0000-7000-8000-0000000000c3', displayName: 'Person With No Role', role: null };
  const roleless: PrincipalResolver = { resolve: async () => ROLELESS };
  const ALLOWED = 'GET /v1/me';

  it.each(variants)('is refused by every route but their own facts, %s', async (_name, start, own) => {
    const events: AuditEvent[] = [];
    const seen: PrincipalRequest[] = [];
    const started = await start({ resolve: async (request) => (seen.push(request), ROLELESS) }, { record: async (event) => void events.push(event) });
    const { app } = started;
    const answers = await sweep(started, seen);
    // sign-out needs no role: it gets as far as its body, which the sweep sends malformed
    const through = letThrough(answers, (label) => (label === ALLOWED ? 200 : label === 'POST /v1/auth/logout' ? 400 : 403), ALLOWED);
    expect(through, through.join(' ')).toEqual([]);
    expect(started.gateCalls()).toBe(0);
    expect(answers.map((answer) => answer.label)).toEqual(expect.arrayContaining([...EVERY_VARIANT_HAS, ...own]));
    for (const answer of answers) {
      if (answer.label !== ALLOWED && answer.label !== 'POST /v1/auth/logout' && !answer.label.startsWith('HEAD ')) expect(answer.code, answer.label).toBe('ACCESS_DENIED');
    }
    await app.close();
  });

  it('reads their own facts with no source, and one event for each refusal holds nothing of the request', async () => {
    const events: AuditEvent[] = [];
    const { app, gateCalls } = await coreApp(roleless, { record: async (event) => void events.push(event) });
    expect((await app.inject({ url: '/v1/me' })).json()).toMatchObject({ principal: ROLELESS, sources: [] });
    const preferences = await app.inject({ url: '/v1/me/preferences?x=SECRET-VALUE', headers: { cookie: 'session=SECRET-VALUE' } });
    expect(preferences.statusCode).toBe(403);
    expect(events).toEqual([{ actorId: ROLELESS.id, actorRole: null, action: 'access.denied', result: 'denied', traceId: preferences.headers['x-trace-id'] }]);
    expect(gateCalls()).toBe(0);
    await app.close();
  });

  it('may call a route that needs no role, such as sign-out, and nobody may not', async () => {
    for (const [resolver, status] of [[roleless, 200], [nobody().resolver, 401]] as const) {
      const { app } = await coreApp(resolver, { record: async () => undefined });
      app.post('/v1/test/sign-out', { config: { permission: 'principal', withoutRole: true } }, async () => ({ ok: true }));
      expect((await app.inject({ method: 'POST', url: '/v1/test/sign-out' })).statusCode).toBe(status);
      await app.close();
    }
  });

  it('is still refused when the event cannot be written', async () => {
    const queue = createAuditQueue({ sinks: [{ name: 'broken', sink: { record: () => Promise.reject(new Error('the store is down')) } }], settings: { queueSize: 10, retryLimit: 0, retryWaitMs: 1, writeTimeoutMs: 100 }, logger: { warn: () => undefined } });
    const { app } = await coreApp(roleless, queue.sink);
    expect((await app.inject({ url: '/v1/me/preferences' })).statusCode).toBe(403);
    await expect.poll(() => queue.counts().failed).toBe(1);
    await queue.stop(100);
    await app.close();
  });
});

describe('the record of a refusal, as the writer emits it', () => {
  it.each([
    ['a request that names nobody', undefined, ANONYMOUS_ACTOR_ID, 401],
    ['a person with no role', { id: '0192f000-0000-7000-8000-0000000000c3', displayName: 'Person With No Role', role: null }, '0192f000-0000-7000-8000-0000000000c3', 403],
  ] as const)('carries the time, the actor and the trace ID and no source or request value, for %s', async (_name, person, actorId, status) => {
    const lines: string[] = [];
    const stdout = createStdoutSink({ write: (text, done) => (lines.push(text), done()), clock: () => new Date('2026-12-01T10:00:00.000Z') });
    const wiring = wireAudit({ sinkNames: ['stdout'], store: createMemoryAuditStore(), stdout, settings: { queueSize: 10, retryLimit: 0, retryWaitMs: 1, writeTimeoutMs: 100 }, logger: { warn: () => undefined } });
    const { app } = await coreApp({ resolve: async () => person }, wiring.audit);
    const response = await app.inject({ url: '/v1/entities/demo/node_a/SECRET-VALUE?x=SECRET-VALUE', headers: { cookie: 'session=SECRET-VALUE' } });
    expect(response.statusCode).toBe(status);
    await expect.poll(() => lines.length).toBe(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual({ at: '2026-12-01T10:00:00.000Z', actorId, actorRole: null, action: 'access.denied', result: 'denied', traceId: response.headers['x-trace-id'] });
    await stopQueues([wiring.queue, wiring.copyQueue], 100);
    await app.close();
  });
});
