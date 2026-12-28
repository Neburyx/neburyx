import { createRolePolicy } from '@neburyx/ee-policy';
import Fastify, { type FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { AppError, errorStatus } from '../errors.js';
import type { AuditEvent, AuditSink, PolicyProvider, Principal } from '../seams/seams.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { createReleaseCheck, type ReleaseCheck, type RequestRelease } from './release-check.js';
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
function served(options: { readonly withoutAgain?: boolean; readonly policy?: PolicyProvider; readonly durable?: AuditSink; readonly queued?: AuditSink; readonly handled?: (check: ReleaseCheck, request: FastifyRequest) => Promise<void> } = {}) {
  const person: Person = { now: STARTED, reads: 0 };
  const events: AuditEvent[] = [];
  const sink: AuditSink = { record: (event) => (events.push(event), Promise.resolve()) };
  const again = options.withoutAgain === true
    ? undefined
    : (): Promise<Principal | undefined> => {
        person.reads += 1;
        return person.now instanceof Error ? Promise.reject(person.now) : Promise.resolve(person.now);
      };
  const app = Fastify();
  resolvePrincipals(app, { resolve: () => Promise.resolve(STARTED) }, sink);
  const check = createReleaseCheck(app, { again, policy: options.policy ?? createRolePolicy(), audit: options.queued ?? sink, durableAudit: options.durable ?? sink });
  app.setErrorHandler(async (thrown, request, reply) => {
    const error = await check.of(request).refusedInPlaceOf(thrown);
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
  app.get('/stored', { config }, async (request) => {
    await readSource(request);
    throw new AppError('CONFLICT', { reason: 'run-in-progress', runId: VALUE });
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
    ['a grant on another source given', GRANTED_ELSE],
  ])('answers changed access and releases nothing for %s', async (_name, now) => {
    const held = served();
    held.person.now = now;
    const answer = await held.get();
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toEqual({ code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    expect(held.events).toEqual([expect.objectContaining({ actorId: 'p1', action: 'request.withheld', result: 'denied', sourceId: 'demo', resourceType: '/read' })]);
  });

  it('answers a person who was signed out or disabled since as nobody, ahead of anything else that changed', async () => {
    for (const handled of [undefined, async (check: ReleaseCheck, request: FastifyRequest) => check.of(request).answersDenied('pack-access-changed', 'demo')]) {
      const held = served(handled === undefined ? {} : { handled });
      held.person.now = undefined;
      const answer = await held.get();
      expect([answer.statusCode, answer.json()]).toEqual([401, { code: 'UNAUTHENTICATED' }]);
      expect(held.events).toEqual([expect.objectContaining({ actorId: 'p1', action: 'request.withheld', result: 'denied' })]);
    }
  });

  it('takes another person read under the same credentials as nobody', async () => {
    const held = served();
    held.person.now = { ...STARTED, id: 'p2' };
    expect((await held.get()).statusCode).toBe(401);
  });

  it('keeps the answer of a lost source when its event cannot be stored, and queues it', async () => {
    const held = served({ durable: { record: () => Promise.reject(new Error('the store is down')) } });
    held.person.now = WITHDRAWN;
    const answer = await held.get();
    expect([answer.statusCode, answer.json()]).toEqual([404, { code: 'NOT_FOUND' }]);
    expect(held.actions()).toEqual(['entity.search:denied']);
  });

  it('keeps that answer when the queue will not take the event either, after one attempt on each writer', async () => {
    const asked: string[] = [];
    const down = (writer: string): AuditSink => ({ record: (event) => (asked.push(`${writer}:${event.action}:${event.result}`), Promise.reject(new Error('down'))) });
    const held = served({ durable: down('durable'), queued: down('queued') });
    held.person.now = WITHDRAWN;
    const answer = await held.get();
    expect([answer.statusCode, answer.json()]).toEqual([404, { code: 'NOT_FOUND' }]);
    expect(asked).toEqual(['durable:entity.search:denied', 'queued:entity.search:denied']);
    expect(held.events).toEqual([]);
  });

  it('answers the conflict the request says is its own for a change, and still not for a lost source', async () => {
    const handled = async (check: ReleaseCheck, request: FastifyRequest): Promise<void> => check.of(request).answersChanged('pack-binding-changed');
    const changed = served({ handled });
    changed.person.now = ROLE_CHANGED;
    expect((await changed.get()).json()).toEqual({ code: 'CONFLICT', details: { reason: 'pack-binding-changed' } });
    const lost = served({ handled });
    lost.person.now = WITHDRAWN;
    expect((await lost.get()).statusCode).toBe(404);
  });

  it('checks an error that names something stored as it checks an answer', async () => {
    const same = served();
    expect((await same.get('/stored')).json()).toEqual({ code: 'CONFLICT', details: { reason: 'run-in-progress', runId: VALUE } });
    for (const [now, status] of [[ROLE_CHANGED, 409], [WITHDRAWN, 404], [undefined, 401]] as const) {
      const held = served();
      held.person.now = now;
      const answer = await held.get('/stored');
      expect(answer.statusCode, answer.body).toBe(status);
      expect(answer.body).not.toContain(VALUE);
    }
  });

  it('refuses a look taken for a route that records its own refusal as nobody once the person is gone', async () => {
    let seen: unknown;
    const held = served({ handled: async (check, request) => {
      seen = await check.of(request).unchangedForRelease().catch((error: unknown) => error);
    } });
    held.person.now = undefined;
    await held.get();
    expect(seen).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it.each([
    ['a role changed', ROLE_CHANGED, 'CONFLICT'],
    ['the grant withdrawn', WITHDRAWN, 'NOT_FOUND'],
    ['the person signed out', undefined, 'UNAUTHENTICATED'],
  ])('refuses a look made after the answer left, with no event of a refusal, for %s', async (_name, now, code) => {
    for (const url of ['/read', '/refused']) {
      let release: RequestRelease | undefined;
      const held = served({ handled: async (check, request) => void (release = check.of(request)) });
      expect((await held.get(url)).statusCode).toBe(url === '/read' ? 200 : 400);
      held.person.now = now;
      await expect(release?.confirm()).rejects.toMatchObject({ code });
      expect(held.events).toEqual([]);
    }
  });

  it('records nothing for a later look of a request whose answer left by another way, and records the refusal of one whose answer has not', async () => {
    for (const [left, expected] of [[true, []], [false, ['request.withheld:denied']]] as const) {
      const held = served({ handled: async (check, request) => {
        const release = check.of(request);
        if (left) release.answered();
        held.person.now = ROLE_CHANGED;
        await release.confirm().catch(() => undefined);
      } });
      await held.get();
      expect(held.actions()).toEqual(expected);
    }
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
    const held = served({ withoutAgain: true, handled: async (check, request) => {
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

  it('keeps a failed read of the person as the fault it was at every later look, and records no refusal', async () => {
    const fault = new Error('the store is down');
    const thrown: unknown[] = [];
    const held = served({ handled: async (check, request) => {
      held.person.now = fault;
      await check.of(request).confirm().catch((error: unknown) => thrown.push(error));
      held.person.now = STARTED;
      await check.of(request).confirm().catch((error: unknown) => thrown.push(error));
      await check.of(request).unchangedForRelease().catch((error: unknown) => thrown.push(error));
    } });
    const answer = await held.get();
    expect([answer.statusCode, answer.json()]).toEqual([500, { code: 'INTERNAL_ERROR' }]);
    expect(thrown).toEqual([fault, fault, fault]);
    expect([held.person.reads, held.events]).toEqual([1, []]);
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
