import { createRolePolicy } from '@neburyx/ee-policy';
import Fastify, { type FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { AppError, errorStatus } from '../errors.js';
import type { AuditEvent, AuditSink, PolicyProvider, Principal } from '../seams/seams.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { createReleaseCheck, type ReleaseCheck } from './release-check.js';
import { principalOf, resolvePrincipals } from './request-principal.js';
import { noteSourceOf } from './request-sources.js';

const STARTED: Principal = { ...LOCAL_PRINCIPAL, id: 'p1', role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
const WITHDRAWN: Principal = { ...STARTED, grantsVersion: 2, grants: [] };
const ROLE_CHANGED: Principal = { ...STARTED, role: 'viewer' };
const GRANTED_ELSE: Principal = { ...STARTED, grantsVersion: 2, grants: [...(STARTED.grants ?? []), { sourceId: 'other', viewSensitive: false }] };
const VALUE = 'Zed Marker';

interface Person {
  now: Principal | undefined | Error;
  reads: number;
}

/** A server with one route of each kind, whose person is `started` when the request arrives and `person.now` whenever they are read again. */
function served(options: { readonly withoutCurrent?: boolean; readonly policy?: PolicyProvider; readonly handled?: (check: ReleaseCheck, request: FastifyRequest) => Promise<void> } = {}) {
  const person: Person = { now: STARTED, reads: 0 };
  const events: AuditEvent[] = [];
  const sink: AuditSink = { record: (event) => (events.push(event), Promise.resolve()) };
  const current = options.withoutCurrent === true
    ? undefined
    : (): Promise<Principal | undefined> => {
        person.reads += 1;
        return person.now instanceof Error ? Promise.reject(person.now) : Promise.resolve(person.now);
      };
  const app = Fastify();
  resolvePrincipals(app, { resolve: () => Promise.resolve(STARTED) }, sink);
  const check = createReleaseCheck(app, { current, policy: options.policy ?? createRolePolicy(), audit: sink, durableAudit: sink });
  app.setErrorHandler(async (error, _request, reply) => {
    const code = error instanceof AppError ? error.code : 'INTERNAL_ERROR';
    return reply.code(errorStatus(code)).send({ code, ...(error instanceof AppError && error.details !== undefined ? { details: error.details } : {}) });
  });
  const config = { permission: 'principal' as const };
  const readSource = async (request: FastifyRequest): Promise<void> => {
    noteSourceOf(principalOf(request), 'demo', 'entity.search');
    await options.handled?.(check, request);
  };
  app.get('/read', { config }, async (request) => {
    await readSource(request);
    return { value: VALUE };
  });
  app.get('/file', { config }, async (request, reply) => {
    await readSource(request);
    return reply.header('content-disposition', 'attachment; filename="a.csv"').header('etag', '"1"').header('idempotent-replay', 'true').send(Buffer.from(VALUE));
  });
  app.get('/link', { config }, async (request, reply) => {
    await readSource(request);
    return reply.code(302).header('location', 'https://records.example/1').send();
  });
  app.get('/refused', { config }, async (request) => {
    await readSource(request);
    throw new AppError('INVALID_REQUEST');
  });
  app.get('/sign-out', { config: { ...config, signIn: true } }, async () => ({ done: true }));
  const get = (url = '/read') => app.inject({ method: 'GET', url });
  const actions = (): readonly string[] => events.map((event) => `${event.action}:${event.result}`);
  return { app, person, events, actions, get };
}

describe('the look at the person before an answer is released', () => {
  it('reads the person once and answers as before while nothing changed', async () => {
    const held = served();
    const answer = await held.get();
    expect([answer.statusCode, answer.json()]).toEqual([200, { value: VALUE }]);
    expect([held.person.reads, held.events]).toEqual([1, []]);
  });

  it.each([
    ['a role changed', ROLE_CHANGED],
    ['a person disabled', undefined],
    ['a grant on another source given', GRANTED_ELSE],
  ])('answers changed access and releases nothing for %s', async (_name, now) => {
    const held = served();
    held.person.now = now;
    const answer = await held.get();
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toEqual({ code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    expect(held.events).toEqual([expect.objectContaining({ actorId: 'p1', action: 'request.withheld', result: 'denied', sourceId: 'demo', resourceType: '/read' })]);
  });

  it('answers a source lost since as one that is not there, with one denied event under the action of the read', async () => {
    const held = served();
    held.person.now = WITHDRAWN;
    const answer = await held.get();
    expect([answer.statusCode, answer.json()]).toEqual([404, { code: 'NOT_FOUND' }]);
    expect(held.events).toEqual([expect.objectContaining({ actorId: 'p1', actorRole: 'investigator', action: 'entity.search', result: 'denied', sourceId: 'demo' })]);
  });

  it('does not call a source lost because the policy could not answer for it', async () => {
    const held = served({ policy: { ...createRolePolicy(), decideSource: () => Promise.resolve({ allowed: false, reason: 'policy-unavailable' }) } });
    held.person.now = ROLE_CHANGED;
    const answer = await held.get();
    expect([answer.statusCode, answer.json()]).toEqual([409, { code: 'CONFLICT', details: { reason: 'read-access-changed' } }]);
    expect(held.actions()).toEqual(['request.withheld:denied']);
  });

  it('releases nothing when the person cannot be read', async () => {
    const held = served();
    held.person.now = new Error('the store is down');
    const answer = await held.get();
    expect(answer.statusCode).toBe(500);
    expect(answer.body).not.toContain(VALUE);
  });

  it.each(['/file', '/link'])('takes what names the answer out of the refusal of %s', async (url) => {
    const held = served();
    held.person.now = ROLE_CHANGED;
    const answer = await held.get(url);
    expect(answer.statusCode).toBe(409);
    expect(answer.body).not.toContain(VALUE);
    expect([answer.headers['content-disposition'], answer.headers['etag'], answer.headers['location'], answer.headers['idempotent-replay']]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('gives the file and the redirect while nothing changed, so the refusals above can fail', async () => {
    const held = served();
    const file = await held.get('/file');
    expect([file.headers['content-disposition'], file.headers['idempotent-replay']]).toEqual(['attachment; filename="a.csv"', 'true']);
    expect((await held.get('/link')).headers['location']).toBe('https://records.example/1');
  });

  it.each(['/refused', '/sign-out'])('reads nobody for %s', async (url) => {
    const held = served();
    held.person.now = ROLE_CHANGED;
    await held.get(url);
    expect([held.person.reads, held.events]).toEqual([0, []]);
  });

  it('changes nothing where the person cannot be read again', async () => {
    const held = served({ withoutCurrent: true, handled: async (check, request) => {
      expect(check.of(request).applies()).toBe(false);
      await check.of(request).confirm();
    } });
    held.person.now = undefined;
    expect((await held.get()).statusCode).toBe(200);
  });

  it('reads the person once when the look was taken before something was kept', async () => {
    const held = served({ handled: (check, request) => check.of(request).confirmForRelease() });
    expect((await held.get()).statusCode).toBe(200);
    expect(held.person.reads).toBe(1);
  });

  it('reads the person again for each look before the release, and keeps a refusal standing with its one event', async () => {
    const seen: unknown[] = [];
    const held = served({ handled: async (check, request) => {
      await check.of(request).confirm();
      held.person.now = ROLE_CHANGED;
      for (const _again of [1, 2]) seen.push(await check.of(request).confirm().then(() => 'passed', (error: unknown) => error));
      held.person.now = STARTED;
    } });
    const answer = await held.get();
    expect(answer.statusCode).toBe(409);
    expect(seen).toEqual([expect.objectContaining({ code: 'CONFLICT' }), expect.objectContaining({ code: 'CONFLICT' })]);
    expect(held.person.reads).toBe(2);
    expect(held.actions()).toEqual(['request.withheld:denied']);
  });

  it('answers as access denied, a lost source included, where the route says so', async () => {
    const held = served({ handled: async (check, request) => check.of(request).answersDenied('pack-access-changed', 'demo') });
    held.person.now = WITHDRAWN;
    const answer = await held.get();
    expect([answer.statusCode, answer.json()]).toEqual([403, { code: 'ACCESS_DENIED', details: { reason: 'pack-access-changed' } }]);
    expect(held.actions()).toEqual(['request.withheld:denied']);
  });

  it('records a lost source under the action the request says it acts as', async () => {
    const held = served({ handled: async (check, request) => check.of(request).actsAs('lookup.send') });
    held.person.now = WITHDRAWN;
    await held.get();
    expect(held.actions()).toEqual(['lookup.send:denied']);
  });
});
