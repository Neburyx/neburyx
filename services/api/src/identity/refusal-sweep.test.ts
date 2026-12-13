import { rmSync } from 'node:fs';
import { AGENT_ENABLED_VARIABLE, ANONYMOUS_ACTOR_ID, errorResponseSchema, type PrincipalRequest, type PrincipalResolver } from '@neburyx/contracts';
import { createEvidenceExtension } from '@neburyx/ee-evidence';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { createAuditQueue } from '../audit/queue.js';
import { buildApp, registeredRoutesOf, type AppOptions } from '../app.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, AuditSink } from '../seams/seams.js';
import { appOf, boot, PROVIDER, removeAgentBootFolders, withSource } from '../testing/agent-boot.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeAskFolder } from '../testing/ask-folder.js';
import { TestExecutor } from '../testing/gate.js';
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
  return { seen, resolver: { resolve: async (request) => (seen.push(request), undefined) } };
}

async function coreApp(resolver: PrincipalResolver, audit: AuditSink, extension?: AppOptions['extension']) {
  const executor = new TestExecutor();
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: testSourceGate(mapping, { executor }).gate, seams: { ...communitySeams(), principals: resolver, audit }, ...(extension === undefined ? {} : { extension, previewOn: true }) });
  return { app, executor };
}

/** Every route that needs a person, asked once with a body that is not JSON, which only a refusal made before the body is read can answer. */
async function sweep(app: FastifyInstance): Promise<{ readonly label: string; readonly status: number; readonly code: string | undefined; readonly traced: boolean; readonly bodyLength: number }[]> {
  const routes = registeredRoutesOf(app).filter((route) => route.permission === 'principal');
  const answers = [];
  for (const { method, url } of routes) {
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST' && method !== 'PUT' && method !== 'DELETE') throw new Error(`the sweep cannot call ${method} ${url}`);
    const sent = method === 'GET' || method === 'HEAD' ? {} : { payload: '{', headers: { 'content-type': 'application/json' } };
    const response = await app.inject({ method, url: url.replace(/:[A-Za-z]+/g, 'x'), ...sent });
    const body = method === 'HEAD' || response.body === '' ? undefined : errorResponseSchema.parse(response.json());
    answers.push({ label: `${method} ${url}`, status: response.statusCode, code: body === undefined ? undefined : String(body.error.code), traced: response.headers['x-trace-id'] !== undefined, bodyLength: response.body.length });
  }
  return answers;
}

const openRoutes = (app: FastifyInstance): string[] => registeredRoutesOf(app).filter((route) => route.permission !== 'principal' && route.method === 'GET').map((route) => route.url).sort();

describe('a request that names nobody', () => {
  const variants: readonly (readonly [string, (resolver: PrincipalResolver, audit: AuditSink) => Promise<FastifyInstance>])[] = [
    ['with no extension', async (resolver, audit) => (await coreApp(resolver, audit)).app],
    ['with the evidence extension', async (resolver, audit) => (await coreApp(resolver, audit, createEvidenceExtension())).app],
    ['with the AI extension', async (resolver) => appOf(await boot({ ...PROVIDER, [AGENT_ENABLED_VARIABLE]: 'on', NEBURYX_CONFIG: withSource, NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo']) }, { principals: resolver }))],
  ];

  it.each(variants)('is refused by every route that needs a person, %s', async (_name, start) => {
    const { resolver, seen } = nobody();
    const events: AuditEvent[] = [];
    const app = await start(resolver, { record: async (event) => void events.push(event) });
    const answers = await sweep(app);
    expect(answers.length).toBeGreaterThan(40);
    for (const answer of answers) {
      expect(answer, answer.label).toMatchObject({ status: 401, traced: true });
      if (answer.label.startsWith('HEAD ')) expect(answer.bodyLength, answer.label).toBe(0);
      else expect(answer.code, answer.label).toBe('UNAUTHENTICATED');
    }
    expect(seen).toHaveLength(answers.length);
    expect(openRoutes(app)).toEqual(['/healthz', '/readyz']);
    await app.close();
  });

  it('reads no source, and hands the queue one event that holds nothing of the request', async () => {
    const events: AuditEvent[] = [];
    const { app, executor } = await coreApp(nobody().resolver, { record: async (event) => void events.push(event) });
    const response = await app.inject({ method: 'GET', url: '/v1/entities/demo/node_a/SECRET-VALUE?x=SECRET-VALUE', headers: { cookie: 'session=SECRET-VALUE' } });
    expect(response.statusCode).toBe(401);
    expect(events).toEqual([{ actorId: ANONYMOUS_ACTOR_ID, actorRole: null, action: 'access.denied', result: 'denied', traceId: response.headers['x-trace-id'] }]);
    expect(executor.calls).toHaveLength(0);
    await app.close();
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
