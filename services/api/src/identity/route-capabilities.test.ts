import { rmSync } from 'node:fs';
import { communityDecision, type AuditEvent, type Capability, type PolicyDecision, type PolicyProvider } from '@neburyx/contracts';
import pino from 'pino';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { buildApp, registeredRoutesOf } from '../app.js';
import { AppError } from '../errors.js';
import type { RouteCapability } from '../permissions.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));
const started: Awaited<ReturnType<typeof buildApp>>[] = [];
afterEach(async () => void (await Promise.all(started.splice(0).map((app) => app.close()))));

const URL = '/v1/capability-probe';

const holding = (...capabilities: Capability[]): PolicyDecision => ({ ...communityDecision(), capabilities });

async function server(capability: RouteCapability | undefined, decidePerson: () => Promise<PolicyDecision>, record?: () => Promise<void>) {
  const events: AuditEvent[] = [];
  const ran: string[] = [];
  const asked: string[] = [];
  const policy: PolicyProvider = { authorizeSource: async () => ({ allowed: true }), decidePerson: () => (asked.push('person'), decidePerson()) };
  const app = await buildApp({
    webRoot,
    logger: pino({ level: 'silent' }),
    store: memoryAppStore(),
    seams: { ...communitySeams(), policy, audit: { record: async (event) => (events.push(event), record?.()) } },
  });
  started.push(app);
  app.post(URL, { config: { permission: 'principal', ...(capability === undefined ? {} : { capability }) } }, async () => (ran.push('handler'), { done: true }));
  return { app, events, ran, asked, call: () => app.inject({ method: 'POST', url: URL, payload: {} }) };
}

describe('the capability a route needs', () => {
  it('refuses a person who does not hold it, before the handler, and records it as denied', async () => {
    const { call, events, ran } = await server({ needs: 'ai' }, async () => holding('explore'));
    const response = await call();
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toMatchObject({ code: 'ACCESS_DENIED' });
    expect(response.json().error.details).toBeUndefined();
    expect(ran).toEqual([]);
    expect(events).toEqual([{ actorId: expect.any(String), actorRole: 'administrator', action: 'access.denied', result: 'denied', traceId: response.headers['x-trace-id'] }]);
  });

  it('gives its own reason, action and words about the request', async () => {
    const capability: RouteCapability = { needs: 'export', refusal: 'export-not-allowed', auditAction: 'export.create', about: async () => ({ sourceId: 'demo', detail: { reason: 'cancelled' } }) };
    const { call, events } = await server(capability, async () => holding('explore'));
    const response = await call();
    expect(response.json().error.details).toEqual({ reason: 'export-not-allowed' });
    expect(events[0]).toMatchObject({ action: 'export.create', result: 'denied', sourceId: 'demo', detail: { reason: 'cancelled' } });
  });

  it('refuses a person the policy does not allow at all', async () => {
    const { call, ran } = await server({ needs: 'explore' }, async () => ({ allowed: false, reason: 'policy-unavailable' }));
    expect((await call()).statusCode).toBe(403);
    expect(ran).toEqual([]);
  });

  it('still refuses when the words about the request cannot be made', async () => {
    const { call, events } = await server({ needs: 'ai', about: () => Promise.reject(new Error('no record')) }, async () => holding('explore'));
    expect((await call()).statusCode).toBe(403);
    expect(events).toHaveLength(1);
    expect(events[0]).not.toHaveProperty('sourceId');
    expect(events[0]).not.toHaveProperty('detail');
  });

  it('still refuses when the event cannot be recorded', async () => {
    const { call, ran } = await server({ needs: 'ai' }, async () => holding('explore'), () => Promise.reject(new Error('store down')));
    expect((await call()).statusCode).toBe(403);
    expect(ran).toEqual([]);
  });

  const failures = [
    ['an ordinary error', new Error('lookup failed')],
    ['an error of the application, which would choose its own answer', new AppError('ACCESS_DENIED', { reason: 'role-not-allowed' })],
    ['an error that carries a status', Object.assign(new Error('lookup failed'), { statusCode: 404 })],
  ] as const;
  const ways: ReadonlyArray<readonly [string, (failure: Error) => Promise<PolicyDecision>]> = [
    ['rejects with', (failure) => Promise.reject(failure)],
    [
      'throws',
      (failure) => {
        throw failure;
      },
    ],
  ];

  it.each(ways.flatMap(([way, fail]) => failures.map(([label, failure]) => [way, label, () => fail(failure)] as const)))('runs nothing and answers one fault when the policy %s %s', async (_way, _label, decide) => {
    const { call, ran, events } = await server({ needs: 'ai' }, decide);
    const response = await call();
    expect(response.statusCode).toBe(500);
    expect(response.json().error).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(response.json().error.details).toBeUndefined();
    expect(response.body).not.toContain('lookup failed');
    expect(ran).toEqual([]);
    expect(events).toEqual([]);
  });

  it('lets a person who holds it through, with no event', async () => {
    const { call, events, ran } = await server({ needs: 'ai' }, async () => holding('explore', 'ai'));
    expect((await call()).statusCode).toBe(200);
    expect(ran).toEqual(['handler']);
    expect(events).toEqual([]);
  });

  it('asks nothing of a route that declares none', async () => {
    const { call, asked, ran } = await server(undefined, async () => holding());
    expect((await call()).statusCode).toBe(200);
    expect(asked).toEqual([]);
    expect(ran).toEqual(['handler']);
  });

  it('is listed with the route, so a test can read it', async () => {
    const { app } = await server({ needs: 'ai' }, async () => holding('ai'));
    expect(registeredRoutesOf(app).find((route) => route.url === URL && route.method === 'POST')?.capability).toEqual({ needs: 'ai' });
  });
});
