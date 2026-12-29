import type { Principal } from '../seams/seams.js';
import { loadProfileExtension } from './extension.js';
import { resolvePrincipals } from '../identity/request-principal.js';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { ACCESS_DENIED_ENTRIES, EXTENSION_STREAM_MEDIA_TYPE, evidencePackFileSchema, ExtensionRefusal, assistantThreadClearRequestSchema, SYSTEM_ACTOR_ID, type AuditEvent, type ExtensionRequest, type ProfileExtension } from '@neburyx/contracts';
import Fastify from 'fastify';
import { z } from 'zod';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { AppError } from '../errors.js';
import { mountExtensionRoutes } from './mount.js';
import { createLogger } from '../logger.js';
import { permittedToReveal } from '../masking/reveal-permit.js';
import { grantedOn, revealingPolicy } from '../testing/masking-policy.js';
import { communityAskClassifier, communityCaseSummarizer, communitySeams } from '../seams/community-seams.js';
import type { Seams } from '../seams/seams.js';
import { parseMapping } from '../mapping/load.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { TestExecutor } from '../testing/gate.js';
import { testSourceGate } from '../testing/source-gate.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const URL_OF_ROUTE = '/v1/probe';

function extensionOf(handler: (request: ExtensionRequest) => Promise<unknown>): ProfileExtension {
  return { name: 'probe', routeGroups: [{ routes: [{ method: 'GET', url: URL_OF_ROUTE, permission: 'principal', responseSchema: z.unknown(), handler }] }] };
}

async function started(extension: ProfileExtension, options: { readonly previewOn?: boolean; readonly record?: (event: AuditEvent) => Promise<void>; readonly app?: Partial<Parameters<typeof buildApp>[0]> } = {}) {
  const lines: string[] = [];
  const events: AuditEvent[] = [];
  const community = communitySeams();
  const seams: Seams = { ...community, audit: { record: options.record ?? (async (event) => void events.push(event)) }, readAudit: { record: options.record ?? (async (event) => void events.push(event)) } };
  const app = await buildApp({
    webRoot,
    logger: createLogger({ write: (line) => void lines.push(line) }),
    store: memoryAppStore(),
    seams,
    extension,
    ...(options.previewOn === undefined ? {} : { previewOn: options.previewOn }),
    ...options.app,
  });
  return { app, lines, events };
}

const REFUSAL = { code: 'ACCESS_DENIED', reason: 'ai-off', audited: true } as const;

describe('the person an extension route acts for', () => {
  const mapping = parseMapping(fileOf(baseSource({ id: 'demo' })), 'neburyx.yaml');
  const personOf = (suffix: string): Principal => ({ id: `0192f000-0000-7000-8000-0000000000${suffix}`, displayName: `Person ${suffix}`, role: 'investigator' });
  const seen: string[] = [];
  const principals = { resolve: async ({ cookie }: { readonly cookie: string | undefined }) => (seen.push(cookie ?? ''), personOf(cookie === 'who=second' ? 'b2' : 'a1')) };

  it('is the one of the request, for the handler and for the work that outlives it, resolved once per request', async () => {
    seen.length = 0;
    const requests: ExtensionRequest[] = [];
    const checked: string[] = [];
    const { app } = await started(
      extensionOf(async (request) => ((requests.push(request)), 'ok')),
      { previewOn: true, app: { mapping, gate: testSourceGate(mapping).gate, seams: { ...communitySeams(), principals, policy: { authorizeSource: async ({ principal }) => (checked.push(principal.id), { allowed: true }) } } } },
    );
    await app.inject({ url: URL_OF_ROUTE, headers: { cookie: 'who=first' } });
    await app.inject({ url: URL_OF_ROUTE, headers: { cookie: 'who=second' } });
    const [first, second] = requests;
    expect(first).toMatchObject({ principalId: personOf('a1').id, principalName: 'Person a1', principalRole: 'investigator' });
    expect(second).toMatchObject({ principalId: personOf('b2').id });
    await first?.gateFor?.({ traceId: 'tr-later', signal: new AbortController().signal }).askSourceReadable?.('demo');
    expect(checked.at(-1)).toBe(personOf('a1').id);
    expect(seen).toEqual(['who=first', 'who=second']);
    await app.close();
  });

  it('is lost to all the work of a request once it is lost to any of it, also when their access is put back', async () => {
    const requests: ExtensionRequest[] = [];
    let now = personOf('a1');
    const { app } = await started(
      extensionOf(async (request) => (requests.push(request), 'ok')),
      { previewOn: true, app: { mapping, gate: testSourceGate(mapping).gate, seams: { ...communitySeams(), principals: { resolve: async () => personOf('a1'), current: async () => now, again: async () => now } } } },
    );
    await app.inject({ url: URL_OF_ROUTE });
    const work = () => requests[0]?.gateFor?.({ traceId: 'tr-later', signal: new AbortController().signal });
    const [first, second] = [work(), work()];
    await expect(first?.askSourceReadable?.('demo')).resolves.not.toBeInstanceOf(Error);

    now = { ...personOf('a1'), role: 'viewer' };
    await expect(first?.askSourceReadable?.('demo')).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    now = personOf('a1');

    await expect(second?.askSourceReadable?.('demo')).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    await expect(work()?.askSourceReadable?.('demo')).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    await app.close();
  });

  it('stays the one of the accepted request for its later work, with the trace and signal that work is given, while another request is in flight', async () => {
    seen.length = 0;
    const events: AuditEvent[] = [];
    const sink = { record: async (event: AuditEvent) => void events.push(event) };
    const run = new AbortController();
    const signals: boolean[] = [];
    const executor = new TestExecutor(async (call) => {
      run.abort();
      signals.push(call.signal?.aborted === true);
      return { status: 'rows', rows: [] };
    });
    const parts = testSourceGate(mapping, { executor, seams: { ...communitySeams(), audit: sink, readAudit: sink } });
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let entered = (): void => undefined;
    const secondEntered = new Promise<void>((resolve) => (entered = resolve));
    let gateFor: ExtensionRequest['gateFor'];
    const handler = async (request: ExtensionRequest): Promise<string> => {
      if (request.principalId === personOf('a1').id) gateFor = request.gateFor;
      else {
        entered();
        await held;
      }
      return 'accepted';
    };
    const extension: ProfileExtension = { name: 'probe', routeGroups: [{ routes: [{ method: 'GET', url: URL_OF_ROUTE, permission: 'principal', successStatus: 202, responseSchema: z.unknown(), handler }] }] };
    const { app } = await started(extension, { previewOn: true, app: { mapping, gate: parts.gate, seams: { ...communitySeams(), principals } } });
    let second: Promise<unknown> | undefined;
    try {
      expect((await app.inject({ url: URL_OF_ROUTE, headers: { cookie: 'who=first' } })).statusCode).toBe(202);
      second = app.inject({ url: URL_OF_ROUTE, headers: { cookie: 'who=second' } }).then((response) => response.statusCode);
      await secondEntered;
      const entityType = mapping.sources[0]?.entities[0]?.type ?? '';
      const read = gateFor?.({ traceId: 'tr-run', signal: run.signal }).readSourceElements?.({ sourceId: 'demo', mask: false }, { entities: [{ sourceId: 'demo', entityType, stableId: 'a-1' }], edges: [], aggregates: [], derived: [] });
      await expect(read).rejects.toThrow();
      expect(executor.calls.length).toBeGreaterThan(0);
      expect(signals[0]).toBe(true);
      const ofAPerson = events.filter((event) => event.actorId !== SYSTEM_ACTOR_ID);
      expect(ofAPerson.length).toBeGreaterThan(0);
      for (const event of ofAPerson) expect(event).toMatchObject({ actorId: personOf('a1').id, traceId: 'tr-run' });
      expect(seen).toEqual(['who=first', 'who=second']);
    } finally {
      release();
      expect(await second).toBe(202);
      await app.close();
    }
  });

  it('cannot be nobody: a route declared public is refused', async () => {
    const route = { method: 'GET', url: URL_OF_ROUTE, responseSchema: z.unknown(), handler: async () => 'ok' } as const;
    // @ts-expect-error an extension route acts for a person; the start must refuse one that gets past the type
    const extension: ProfileExtension = { name: 'probe', routeGroups: [{ routes: [{ ...route, permission: 'public' }] }] };
    await expect(started(extension)).rejects.toThrow('must declare the principal permission');
    expect(await loadProfileExtension({ load: async () => extension })).toEqual({ ok: false, message: `the enterprise route GET ${URL_OF_ROUTE} does not declare the principal permission` });
  });
});

describe('an answer whose reader loses their access while it is made', () => {
  const mapping = parseMapping(fileOf(baseSource({ id: 'demo' })), 'neburyx.yaml');
  const reader: Principal = { id: '0192f000-0000-7000-8000-0000000000a1', displayName: 'Person a1', role: 'investigator' };
  const route = { method: 'GET', url: URL_OF_ROUTE, permission: 'principal', responseSchema: z.unknown() } as const;

  async function revealing({ auditFails = false, stream = false, changesAfterALook = false } = {}) {
    let now: Principal = reader;
    const events: AuditEvent[] = [];
    const audit = { record: async (event: AuditEvent) => (auditFails ? Promise.reject(new Error('down')) : void events.push(event)) };
    const handler = async (request: ExtensionRequest): Promise<string> => {
      if (changesAfterALook) {
        request.emit?.('part', { text: 'sent while unchanged' });
        // returns once that part is delivered and the person has been looked at; nothing the handler does after this looks again
        await request.confirmBeforeKeeping?.();
        now = { ...reader, role: 'viewer' };
        return 'the whole of it';
      }
      now = { ...reader, role: 'viewer' };
      if (stream) {
        request.emit?.('part', { text: 'a value' });
        request.emit?.('part', { text: 'a value' });
      }
      return 'a value';
    };
    const extension: ProfileExtension = { name: 'probe', routeGroups: [{ routes: [{ ...route, handler, ...(stream ? { stream: { events: { part: z.object({ text: z.string() }) }, maxMs: 5_000 } } : {}) }] }] };
    const principals = { resolve: async () => permittedToReveal(reader, 'demo', 'p1'), current: async () => now, again: async () => now };
    const { app } = await started(extension, { previewOn: true, app: { mapping, gate: testSourceGate(mapping).gate, seams: { ...communitySeams(), principals, audit, readAudit: audit } } });
    return { app, events };
  }

  const WITHHELD = { actorId: reader.id, actorRole: 'investigator', action: 'request.withheld', result: 'denied', sourceId: 'demo', resourceType: URL_OF_ROUTE };

  it.each([false, true])('is refused with one denied event, the same with the event writer failing: %s', async (auditFails) => {
    const { app, events } = await revealing({ auditFails });
    const response = await app.inject({ url: URL_OF_ROUTE });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('ACCESS_DENIED');
    expect(response.body).not.toContain('a value');
    expect(events).toEqual(auditFails ? [] : [{ ...WITHHELD, traceId: response.headers['x-trace-id'] }]);
    await app.close();
  });

  it('writes one event for a stream, however many of its parts are refused', async () => {
    const { app, events } = await revealing({ stream: true });
    const response = await app.inject({ url: URL_OF_ROUTE, headers: { accept: EXTENSION_STREAM_MEDIA_TYPE } });
    expect(response.body).not.toContain('a value');
    expect(events.filter((event) => event.action === 'request.withheld')).toHaveLength(1);
    await app.close();
  });

  it('closes a stream with the refusal, and no answer, for a reader who changed after the last look the handler made', async () => {
    const { app, events } = await revealing({ stream: true, changesAfterALook: true });
    const response = await app.inject({ url: URL_OF_ROUTE, headers: { accept: EXTENSION_STREAM_MEDIA_TYPE } });
    expect(response.body).toContain('sent while unchanged');
    expect(response.body).not.toContain('the whole of it');
    expect(response.body).toContain('ACCESS_DENIED');
    expect(events.filter((event) => event.action === 'request.withheld')).toHaveLength(1);
    await app.close();
  });
});

describe('whether a handler is told the person may read without the mask', () => {
  const mapping = parseMapping(fileOf(baseSource({ id: 'demo' })), 'neburyx.yaml');
  const reader: Principal = { id: '0192f000-0000-7000-8000-0000000000a1', displayName: 'Person a1', role: 'investigator' };

  it.each([
    ['yes of a person nothing masks, who has no grant to turn a mask off', communitySeams().policy, reader, true],
    ['yes of a masked person who may turn the mask off', revealingPolicy(), { ...reader, ...grantedOn(true) }, true],
    ['no of a masked person who may not', revealingPolicy(), { ...reader, ...grantedOn(false) }, false],
  ])('says %s', async (_case, policy, person, expected) => {
    let told: boolean | undefined;
    const { app } = await started(extensionOf(async (request) => ((told = await request.mayReveal?.('demo')), 'ok')), {
      previewOn: true,
      app: { mapping, gate: testSourceGate(mapping).gate, seams: { ...communitySeams(), policy, principals: { resolve: async () => person, current: async () => person, again: async () => person } } },
    });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect(answer.statusCode, answer.body).toBe(200);
    expect(told).toBe(expected);
    await app.close();
  });
});

describe('what the mount gives an extension handler', () => {
  it('gives the five fields: the principal, its role, the switch, the trace ID and the application sink', async () => {
    let seen: ExtensionRequest | undefined;
    const { app, events } = await started(extensionOf(async (request) => ((seen = request), 'ok')), { previewOn: true });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect(answer.statusCode).toBe(200);
    const principal = await memoryAppStore().localPrincipal();
    expect(seen).toMatchObject({ previewOn: true, traceId: answer.headers['x-trace-id'], principalId: principal.id, principalRole: principal.role });
    const event: AuditEvent = { actorId: 'a', actorRole: null, action: 'x', result: 'success', traceId: 't' };
    await seen?.audit.record(event);
    expect(events).toEqual([event]);
    await app.close();
  });

  it('gives no runner of Ask when the application has no gate to read through, and no search tools either', async () => {
    let seen: ExtensionRequest | undefined;
    let abortedWhileHandling: boolean | undefined;
    const { app } = await started(extensionOf(async (request) => ((seen = request), (abortedWhileHandling = request.signal.aborted), 'ok')), { previewOn: true });
    await app.inject({ url: URL_OF_ROUTE });
    expect(seen).toBeDefined();
    expect(seen).not.toHaveProperty('askRunner');
    expect(abortedWhileHandling).toBe(false);
    expect(seen).not.toHaveProperty('askEntityTools');
    expect(seen).not.toHaveProperty('askPatterns');
    await app.close();
  });

  it('gives the handler the analysis roles of a source from the live mapping, and empty lists for a source the mapping does not hold', async () => {
    let seen: ExtensionRequest | undefined;
    const { app } = await started(extensionOf(async (request) => ((seen = request), 'ok')));
    await app.inject({ url: URL_OF_ROUTE });
    expect(seen?.analysisRoles?.('no-such-source')).toEqual({ actors: [], identifiers: [], relationships: [], intermediaries: [] });
    await app.close();
  });

  it('tells the handler the switch is off when the app is told it is off, and when it is told nothing', async () => {
    for (const options of [{ previewOn: false }, {}]) {
      const seen: boolean[] = [];
      const { app } = await started(extensionOf(async (request) => (seen.push(request.previewOn), 'ok')), options);
      await app.inject({ url: URL_OF_ROUTE });
      expect(seen).toEqual([false]);
      await app.close();
    }
  });

  it('hands a failed audit write to the handler as a rejection, unchanged', async () => {
    const failure = new Error('write failed');
    let caught: unknown;
    const { app } = await started(
      extensionOf(async (request) => {
        try {
          await request.audit.record({ actorId: 'a', actorRole: null, action: 'x', result: 'success', traceId: 't' });
        } catch (error) {
          caught = error;
        }
        return 'ok';
      }),
      { previewOn: true, record: async () => Promise.reject(failure) },
    );
    expect((await app.inject({ url: URL_OF_ROUTE })).statusCode).toBe(200);
    expect(caught).toBe(failure);
    await app.close();
  });
});

describe('what the mount answers to a refusal', () => {
  const asRefusal = [
    ['a refusal of this copy of the contracts', () => new ExtensionRefusal(REFUSAL)],
    ['a plain object of the same shape, as another copy of the contracts makes it', () => ({ name: 'ExtensionRefusal', ...REFUSAL })],
    ['an error of the same shape from another copy', () => Object.assign(new Error(), { name: 'ExtensionRefusal', ...REFUSAL })],
  ] as const;

  it.each(asRefusal)('answers 403 ACCESS_DENIED with the reason, its sentence and the trace ID for %s', async (_name, make) => {
    const { app } = await started(extensionOf(async () => Promise.reject(make())), { previewOn: false });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect(answer.statusCode).toBe(403);
    expect(answer.json()).toEqual({
      error: {
        code: 'ACCESS_DENIED',
        message: 'This AI feature is not available in this release yet: it is switched off, or no AI provider is configured.',
        retryable: false,
        traceId: answer.headers['x-trace-id'],
        details: { reason: 'ai-off' },
      },
    });
    await app.close();
  });

  it.each([
    ['an ordinary error', () => new Error('secret detail of the failure')],
    ['a refusal with another code', () => ({ name: 'ExtensionRefusal', ...REFUSAL, code: 'CONFLICT' })],
    ['a refusal with another reason', () => ({ name: 'ExtensionRefusal', ...REFUSAL, reason: 'access-changed' })],
    ['a refusal without the audited mark', () => ({ name: 'ExtensionRefusal', code: 'ACCESS_DENIED', reason: 'ai-off' })],
    ['an unknown code', () => ({ name: 'ExtensionRefusal', code: 'TEAPOT' })],
    ['a reason of another code', () => ({ name: 'ExtensionRefusal', code: 'SOURCE_UNAVAILABLE', reason: 'unknown-reason' })],
    ['a conflict with a reason that is not a plan one', () => ({ name: 'ExtensionRefusal', code: 'CONFLICT', reason: 'source-changed' })],
    ['a reason on a code that has none', () => ({ name: 'ExtensionRefusal', code: 'ASK_INTENT_INVALID', reason: 'unknown-reason' })],
  ] as const)('answers INTERNAL_ERROR and logs the event name only for %s', async (_name, make) => {
    const { app, lines } = await started(extensionOf(async () => Promise.reject(make())), { previewOn: true });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect(answer.statusCode).toBe(500);
    expect(answer.json().error.code).toBe('INTERNAL_ERROR');
    const logged = lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((line) => line['event'] === 'extension.handler_failed');
    expect(logged).toMatchObject({ event: 'extension.handler_failed', extension: 'probe' });
    expect(lines.join('\n')).not.toContain('secret detail');
    await app.close();
  });

  it('answers the 403 and logs one line without event data for a refusal whose own audit event was not written', async () => {
    const { app, lines } = await started(extensionOf(async () => Promise.reject(new ExtensionRefusal({ ...REFUSAL, audited: false }))), { previewOn: false });
    expect((await app.inject({ url: URL_OF_ROUTE })).statusCode).toBe(403);
    const logged = lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line['event'] === 'extension.audit_failed');
    expect(logged).toHaveLength(1);
    expect(Object.keys(logged[0] ?? {}).sort()).toEqual(['event', 'extension', 'hostname', 'level', 'msg', 'pid', 'time', 'traceId'].sort());
    await app.close();
  });

  it('logs no audit failure for a refusal that was audited', async () => {
    const { app, lines } = await started(extensionOf(async () => Promise.reject(new ExtensionRefusal(REFUSAL))), { previewOn: false });
    await app.inject({ url: URL_OF_ROUTE });
    expect(lines.join('\n')).not.toContain('extension.audit_failed');
    await app.close();
  });
});

describe('a POST route of an extension', () => {
  const BODY_SCHEMA = z.strictObject({ message: z.string().min(1) });
  const postExtension = (handler: (request: ExtensionRequest) => Promise<unknown>): ProfileExtension => ({
    name: 'probe',
    routeGroups: [{ routes: [{ method: 'POST', url: URL_OF_ROUTE, permission: 'principal', requestSchema: BODY_SCHEMA, responseSchema: z.unknown(), handler }] }],
  });

  it('gives the handler the parsed body and the application classifier', async () => {
    let seen: ExtensionRequest | undefined;
    const { app } = await started(postExtension(async (request) => ((seen = request), 'ok')), { previewOn: true });
    const answer = await app.inject({ method: 'POST', url: URL_OF_ROUTE, payload: { message: 'hello' } });
    expect(answer.statusCode).toBe(200);
    expect(seen).toMatchObject({ body: { message: 'hello' } });
    expect(seen?.askClassifier.availability()).toEqual({ available: false, reason: 'not_in_this_edition' });
    await app.close();
  });

  it('answers with the route\'s own success status when it names one, and with 200 otherwise', async () => {
    const accepted: ProfileExtension = { name: 'probe', routeGroups: [{ routes: [{ method: 'POST', url: URL_OF_ROUTE, permission: 'principal', requestSchema: BODY_SCHEMA, responseSchema: z.strictObject({ accepted: z.literal(true) }), successStatus: 202, handler: async () => ({ accepted: true }) }] }] };
    const { app } = await started(accepted, { previewOn: true });
    const answer = await app.inject({ method: 'POST', url: URL_OF_ROUTE, payload: { message: 'hello' } });
    expect([answer.statusCode, answer.json()]).toEqual([202, { accepted: true }]);
    const refused = await app.inject({ method: 'POST', url: URL_OF_ROUTE, payload: { message: '' } });
    expect(refused.statusCode).toBe(400);
    await app.close();
  });

  it('reads nothing of the request of a route whose feature is off: an invalid body reaches the handler as it is, and the handler is told the route is off', async () => {
    const seen: { readonly previewOn: boolean; readonly hasBody: boolean }[] = [];
    const extension: ProfileExtension = {
      name: 'probe',
      routeGroups: [{ routes: [{ method: 'POST', url: URL_OF_ROUTE, permission: 'principal', requestSchema: BODY_SCHEMA, responseSchema: z.unknown(), active: () => false, handler: async (request) => (seen.push({ previewOn: request.previewOn, hasBody: 'body' in request }), 'ok') }] }],
    };
    const { app } = await started(extension, { previewOn: true });
    const answer = await app.inject({ method: 'POST', url: URL_OF_ROUTE, payload: { message: 42, secret: 'SENTINEL-VALUE' } });
    expect(answer.statusCode).toBe(200);
    expect(seen).toEqual([{ previewOn: false, hasBody: false }]);
    await app.close();
  });

  describe('with the strict empty body of the clearing route', () => {
    const emptyExtension = (handler: () => Promise<unknown>): ProfileExtension => ({ name: 'probe', routeGroups: [{ routes: [{ method: 'POST', url: URL_OF_ROUTE, permission: 'principal', requestSchema: assistantThreadClearRequestSchema, responseSchema: z.unknown(), handler }] }] });

    it('runs the handler for {} and for nothing else', async () => {
      let ran = 0;
      const { app } = await started(emptyExtension(async () => (ran++, { cleared: false })), { previewOn: true });
      expect((await app.inject({ method: 'POST', url: URL_OF_ROUTE, payload: {} })).statusCode).toBe(200);
      expect(ran).toBe(1);
      await app.close();
    });

    it.each([['no body', undefined], ['a body that is an array', []], ['a body that is a string', JSON.stringify('x')], ['a body that is null', 'null'], ['an object with a member', { cleared: true }]])('answers INVALID_REQUEST for %s and runs nothing', async (_name, payload) => {
      let ran = 0;
      const { app } = await started(emptyExtension(async () => (ran++, { cleared: false })), { previewOn: true });
      const answer = await app.inject({ method: 'POST', url: URL_OF_ROUTE, ...(payload === undefined ? {} : { payload, headers: { 'content-type': 'application/json' } }) });
      expect([answer.statusCode, answer.json().error.code]).toEqual([400, 'INVALID_REQUEST']);
      expect(ran).toBe(0);
      await app.close();
    });
  });

  it.each([['a body that is missing', undefined], ['a field of another name', { message: 'x', secret: 'SENTINEL-VALUE' }], ['an empty message', { message: '' }], ['a message that is not text', { message: 'SENTINEL-VALUE'.length }]])('answers INVALID_REQUEST for %s without running the handler or writing a value to the answer or the log', async (_name, payload) => {
    let ran = 0;
    const { app, lines } = await started(postExtension(async () => (ran++, 'ok')), { previewOn: true });
    const answer = await app.inject({ method: 'POST', url: URL_OF_ROUTE, ...(payload === undefined ? {} : { payload }) });
    expect(answer.statusCode).toBe(400);
    expect(answer.json().error.code).toBe('INVALID_REQUEST');
    expect(ran).toBe(0);
    expect(answer.body + lines.join('')).not.toContain('SENTINEL');
    await app.close();
  });
});

describe('a refusal that cannot be answered here', () => {
  it('answers 422 ASK_UNSUPPORTED with its reason and sentence, writes no audit event and logs no failed audit', async () => {
    const { app, lines, events } = await started(extensionOf(async () => Promise.reject(new ExtensionRefusal({ code: 'ASK_UNSUPPORTED', reason: 'not-in-this-edition' }))), { previewOn: true });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect(answer.statusCode).toBe(422);
    expect(answer.json().error).toMatchObject({ code: 'ASK_UNSUPPORTED', message: 'Ask is not available in this edition.', retryable: false, details: { reason: 'not-in-this-edition' } });
    expect(events).toEqual([]);
    expect(lines.filter((line) => line.includes('extension.audit_failed'))).toEqual([]);
    await app.close();
  });
});

describe('a refusal that names a thing that is not there', () => {
  it('answers 404 NOT_FOUND, writes no audit event and logs no failed audit', async () => {
    const { app, lines, events } = await started(extensionOf(async () => Promise.reject(new ExtensionRefusal({ code: 'NOT_FOUND' }))), { previewOn: true });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect([answer.statusCode, answer.json().error.code]).toEqual([404, 'NOT_FOUND']);
    expect(events).toEqual([]);
    expect(lines.filter((line) => line.includes('extension.audit_failed'))).toEqual([]);
    await app.close();
  });
});


describe('what the mount gives an extension to sign with', () => {
  it('gives a signing function and no key bytes', async () => {
    let seen: ExtensionRequest | undefined;
    const { app } = await started(extensionOf(async (request) => ((seen = request), 'ok')), { previewOn: true });
    await app.inject({ url: URL_OF_ROUTE });
    expect(seen?.signText?.('a text')).toMatch(/^[0-9a-f]{64}$/);
    const values = Object.values(seen ?? {});
    expect(values.some((value) => value instanceof Uint8Array)).toBe(false);
    await app.close();
  });

  it('signs the same text the same way with the same key and differently with another key', async () => {
    const macOf = async (signingKey: Buffer) => {
      let seen: ExtensionRequest | undefined;
      const { app } = await started(extensionOf(async (request) => ((seen = request), 'ok')), { previewOn: true, app: { signingKey } });
      await app.inject({ url: URL_OF_ROUTE });
      await app.close();
      return seen?.signText?.('a text');
    };
    const first = await macOf(Buffer.alloc(32, 1));
    expect(await macOf(Buffer.alloc(32, 1))).toBe(first);
    expect(await macOf(Buffer.alloc(32, 2))).not.toBe(first);
  });

  it('keeps the code of an error of the application that an extension lets through', async () => {
    const { app } = await started(extensionOf(async () => Promise.reject(new AppError('RATE_LIMITED'))), { previewOn: true });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect([answer.statusCode, answer.json().error.code]).toEqual([429, 'RATE_LIMITED']);
    await app.close();
  });

  it('answers QUERY_TIMEOUT with the limit for the refusal of a call that ran out of time', async () => {
    const { app } = await started(extensionOf(async () => Promise.reject(new ExtensionRefusal({ code: 'QUERY_TIMEOUT', timeoutMs: 20_000 }))), { previewOn: true });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect([answer.json().error.code, answer.json().error.details]).toEqual(['QUERY_TIMEOUT', { timeoutMs: 20_000 }]);
    await app.close();
  });
});

describe('which classifier an extension route is given', () => {
  const stubClassifier = { availability: () => ({ available: true as const }), classify: () => Promise.reject(new Error('not used')) };

  function withClassifier(extensionClassifier: (() => typeof stubClassifier | undefined) | undefined): ProfileExtension {
    return { ...extensionOf(async (request) => request.askClassifier.availability()), ...(extensionClassifier === undefined ? {} : { askClassifier: extensionClassifier }) };
  }

  async function availabilityWith(extension: ProfileExtension, seamsClassifier?: typeof stubClassifier): Promise<unknown> {
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), seams: { ...communitySeams(), ...(seamsClassifier === undefined ? {} : { askClassifier: seamsClassifier }) }, extension, previewOn: true });
    const answer = (await app.inject({ url: URL_OF_ROUTE })).json();
    await app.close();
    return answer;
  }

  it('is the classifier of the extension when the seams hold the Community default', async () => {
    expect(await availabilityWith(withClassifier(() => stubClassifier))).toEqual({ available: true });
  });

  it('is the classifier of the seams when it is not the Community default, even if the extension has one', async () => {
    const unavailable = { availability: () => ({ available: false as const, reason: 'seam' }), classify: stubClassifier.classify };
    expect(await availabilityWith(withClassifier(() => stubClassifier), unavailable as never)).toEqual({ available: false, reason: 'seam' });
  });

  it('is the Community default when the extension has no classifier yet, or none at all', async () => {
    expect(await availabilityWith(withClassifier(() => undefined))).toEqual({ available: false, reason: 'not_in_this_edition' });
    expect(await availabilityWith(withClassifier(undefined))).toEqual({ available: false, reason: 'not_in_this_edition' });
  });
});

describe('a refusal because the audit event could not be written', () => {
  it('answers 503 AUDIT_UNAVAILABLE with no audit event and no failed-audit warning', async () => {
    const { app, lines, events } = await started(extensionOf(async () => Promise.reject(new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' }))), { previewOn: true });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect([answer.statusCode, answer.json().error.code]).toEqual([503, 'AUDIT_UNAVAILABLE']);
    expect(events).toEqual([]);
    expect(lines.filter((line) => line.includes('extension.audit_failed'))).toEqual([]);
    await app.close();
  });
});

describe('the refusals of a read of the gate', () => {
  const answers: ReadonlyArray<[string, Record<string, unknown>, number, Record<string, unknown> | undefined]> = [
    ['QUERY_BUDGET_EXCEEDED', { code: 'QUERY_BUDGET_EXCEEDED', maxPage: 50, maxHops: 2 }, 422, { maxPage: 50, maxHops: 2 }],
    ['QUERY_TIMEOUT', { code: 'QUERY_TIMEOUT', timeoutMs: 1000 }, 504, { timeoutMs: 1000 }],
    ['SOURCE_BUSY', { code: 'SOURCE_BUSY' }, 503, undefined],
    ['SOURCE_UNAVAILABLE with its reason', { code: 'SOURCE_UNAVAILABLE', reason: 'refused' }, 503, { reason: 'refused' }],
    ['SOURCE_UNAVAILABLE with the wait of the breaker', { code: 'SOURCE_UNAVAILABLE', reason: 'repeated-timeouts', retryAfterMs: 4000 }, 503, { reason: 'repeated-timeouts', retryAfterMs: 4000 }],
    ['RATE_LIMITED with its wait', { code: 'RATE_LIMITED', retryAfterMs: 2000 }, 429, { retryAfterMs: 2000 }],
    ['ACCESS_DENIED with no reason', { code: 'ACCESS_DENIED' }, 403, undefined],
    ['NOT_FOUND', { code: 'NOT_FOUND' }, 404, undefined],
    ['SOURCE_MISMATCH', { code: 'SOURCE_MISMATCH' }, 400, undefined],
    ['INVALID_REQUEST with a reason', { code: 'INVALID_REQUEST', reason: 'overlap' }, 400, undefined],
    ['ASK_INTENT_INVALID', { code: 'ASK_INTENT_INVALID' }, 422, undefined],
    ['AUDIT_UNAVAILABLE', { code: 'AUDIT_UNAVAILABLE' }, 503, undefined],
    ['EVIDENCE_PACK_DAMAGED', { code: 'EVIDENCE_PACK_DAMAGED' }, 500, undefined],
    ['ACCESS_DENIED for a pack whose access changed', { code: 'ACCESS_DENIED', reason: 'pack-access-changed' }, 403, { reason: 'pack-access-changed' }],
    ['ACCESS_DENIED for a pack whose source changed', { code: 'ACCESS_DENIED', reason: 'pack-source-changed' }, 403, { reason: 'pack-source-changed' }],
  ];

  it.each(answers)('answers %s with its status and the details the error model allows, writes no audit event and logs no failed audit', async (name, held, status, details) => {
    const { app, lines, events } = await started(extensionOf(async () => Promise.reject(new ExtensionRefusal(held as never))), { previewOn: true });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect([answer.statusCode, answer.json().error.code, answer.json().error.details]).toEqual([status, held['code'], details]);
    expect(events).toEqual([]);
    expect(lines.filter((line) => line.includes('extension.audit_failed'))).toEqual([]);
    expect(name).not.toBe('');
    await app.close();
  });

  it.each(['pack-access-changed', 'pack-source-changed'] as const)('answers the pack reason %s with its own sentence, the reason alone, and the export sentence unchanged', async (reason) => {
    const { app } = await started(extensionOf(async () => Promise.reject(new ExtensionRefusal({ code: 'ACCESS_DENIED', reason }))), { previewOn: true });
    const body = (await app.inject({ url: URL_OF_ROUTE })).json();
    expect(body.error).toMatchObject({ code: 'ACCESS_DENIED', message: ACCESS_DENIED_ENTRIES[reason].message, retryable: false, details: { reason } });
    expect(Object.keys(body.error.details)).toEqual(['reason']);
    expect(ACCESS_DENIED_ENTRIES['access-changed'].message).toBe('Your access changed since this export was made. Export again to get a file that matches your current access.');
    expect(ACCESS_DENIED_ENTRIES['export-source-changed'].message).toBe('The source of this export changed since it was made. The file is no longer available.');
    await app.close();
  });
});

describe('the action a route names for the refusals of its own reads', () => {
  async function contextsOf(refusalAction?: string): Promise<unknown[]> {
    const app = Fastify();
    const contexts: unknown[] = [];
    const given = (context: object) => (contexts.push({ ...context, principal: undefined, traceId: undefined, signal: undefined }), undefined);
    resolvePrincipals(app, { resolve: async () => ({ id: 'p-1', displayName: 'Synthetic Person', role: 'investigator' }) }, { record: async () => undefined });
    const extension: ProfileExtension = { name: 'probe', routeGroups: [{ routes: [{ method: 'GET', url: URL_OF_ROUTE, permission: 'principal', responseSchema: z.unknown(), handler: async () => 'ok', ...(refusalAction === undefined ? {} : { refusalAction }) }] }] };
    mountExtensionRoutes(app, extension, { previewOn: true, audit: { record: async () => undefined }, askClassifier: communityAskClassifier, caseSummarizer: communityCaseSummarizer, signalOf: () => new AbortController().signal, askSourceReadableFor: given, askPatternFindFor: given, checkStoredFor: given, readElementsFor: given, readSourceElementsFor: given });
    await app.inject({ url: URL_OF_ROUTE });
    await app.close();
    return contexts;
  }

  it('is given to the check of the source, to both readers of its elements, to the finder of a saved pattern and to the check of stored copies', async () => {
    const named = await contextsOf('probe.read');
    expect(named).toHaveLength(5);
    for (const context of named) expect(context).toMatchObject({ auditAction: 'probe.read' });
  });

  it('is not made up where the route names none', async () => {
    for (const context of await contextsOf()) expect(context).not.toHaveProperty('auditAction');
  });
});

describe('the check of the source that an extension is given', () => {
  async function seenWith(askSourceReadableFor: Parameters<typeof mountExtensionRoutes>[2]['askSourceReadableFor']): Promise<ExtensionRequest | undefined> {
    const app = Fastify();
    let seen: ExtensionRequest | undefined;
    resolvePrincipals(app, { resolve: async () => ({ id: 'p-1', displayName: 'Synthetic Person', role: 'investigator' }) }, { record: async () => undefined });
    mountExtensionRoutes(app, extensionOf(async (request) => ((seen = request), 'ok')), {
      previewOn: true,
      audit: { record: async () => undefined },
      askClassifier: communityAskClassifier,
      caseSummarizer: communityCaseSummarizer,
      ...(askSourceReadableFor === undefined ? {} : { askSourceReadableFor }),
    });
    await app.inject({ url: URL_OF_ROUTE });
    await app.close();
    return seen;
  }

  it('is the check the application built for this caller and trace', async () => {
    const contexts: unknown[] = [];
    const seen = await seenWith((context) => async (sourceId) => void contexts.push([context.principal.id, sourceId]));
    await seen?.askSourceReadable?.('demo');
    expect(contexts).toEqual([['p-1', 'demo']]);
  });

  it('is absent when the application gives none', async () => {
    expect((await seenWith(undefined))?.askSourceReadable).toBeUndefined();
  });
});

describe('a route that answers a file', () => {
  const BYTES = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 255, 128, 10, 13]);
  const FILE = { bytes: new Uint8Array(BYTES), filename: 'evidence-pack-p-1.zip', mediaType: 'application/zip' } as const;
  const fileRoute = (handler: (request: ExtensionRequest) => Promise<unknown>, overrides: Record<string, unknown> = {}): ProfileExtension => ({
    name: 'probe',
    routeGroups: [{ routes: [{ method: 'GET', url: URL_OF_ROUTE, permission: 'principal', responseSchema: evidencePackFileSchema, download: true, handler, ...overrides } as never] }],
  });

  it('sends the exact bytes with the media type and the attachment name, and nothing is read as text', async () => {
    const { app } = await started(fileRoute(async () => FILE), { previewOn: true });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect(answer.statusCode).toBe(200);
    expect(answer.rawPayload.equals(BYTES)).toBe(true);
    expect(answer.headers['content-type']).toBe('application/zip');
    expect(answer.headers['content-disposition']).toBe('attachment; filename="evidence-pack-p-1.zip"');
    await app.close();
  });

  it('answers a refusal as the error answer, with no attachment header and no byte of the file', async () => {
    const { app } = await started(fileRoute(async () => Promise.reject(new ExtensionRefusal({ code: 'EVIDENCE_PACK_DAMAGED' }))), { previewOn: true });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect(answer.statusCode).toBe(500);
    expect(answer.json().error.code).toBe('EVIDENCE_PACK_DAMAGED');
    expect(answer.headers['content-disposition']).toBeUndefined();
    expect(answer.headers['content-type']).toContain('application/json');
    expect(answer.rawPayload.includes(BYTES)).toBe(false);
    await app.close();
  });

  it.each([
    ['a name that is not a pack file name', { ...FILE, filename: '../x.zip' }],
    ['another media type', { ...FILE, mediaType: 'text/html' }],
    ['bytes that are text', { ...FILE, bytes: 'PK' }],
    ['a member the schema does not name', { ...FILE, extra: 1 }],
  ])('answers %s as INTERNAL_ERROR, with no attachment header and no byte', async (_name, reply) => {
    const { app } = await started(fileRoute(async () => reply), { previewOn: true });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect(answer.statusCode).toBe(500);
    expect(answer.json().error.code).toBe('INTERNAL_ERROR');
    expect(answer.headers['content-disposition']).toBeUndefined();
    await app.close();
  });

  it.each([
    ['a name made for a header', { ...FILE, filename: 'a"; x=1' }],
    ['a media type that is a header line', { ...FILE, mediaType: 'application/zip\r\nX: 1' }],
    ['no bytes', { filename: FILE.filename, mediaType: FILE.mediaType }],
  ])('checks the file itself when the route\'s own schema allows anything: %s is INTERNAL_ERROR with no attachment header', async (_name, reply) => {
    const { app } = await started(fileRoute(async () => reply, { responseSchema: z.unknown() }), { previewOn: true });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect(answer.statusCode).toBe(500);
    expect(answer.json().error.code).toBe('INTERNAL_ERROR');
    expect(answer.headers['content-disposition']).toBeUndefined();
    await app.close();
  });

  describe('when the client goes', () => {
    /** A request on a real socket, which the test destroys while the handler waits. */
    async function goneWhileHandling(outcome: 'file' | 'failure') {
      const gate: { release: () => void } = { release: () => undefined };
      const waiting = new Promise<void>((resolve) => (gate.release = resolve));
      let handlerRan = false;
      let reached: () => void = () => undefined;
      const handlerStarted = new Promise<void>((resolve) => (reached = resolve));
      const extension = fileRoute(async () => {
        handlerRan = true;
        reached();
        await waiting;
        if (outcome === 'failure') throw new Error('the client has gone');
        return FILE;
      });
      const { app, lines } = await started(extension, { previewOn: true });
      await app.listen({ port: 0, host: '127.0.0.1' });
      const address = app.server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      const request = http.get({ host: '127.0.0.1', port, path: URL_OF_ROUTE });
      request.on('error', () => undefined);
      let received = 0;
      request.on('response', (response) => response.on('data', (chunk: Buffer) => void (received += chunk.byteLength)));
      await handlerStarted;
      request.destroy();
      await new Promise((resolve) => setTimeout(resolve, 50));
      gate.release();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await app.close();
      return { lines: lines.join('\n'), handlerRan, received };
    }

    it.each(['failure', 'file'] as const)('writes no answer and no failure line when it goes while the handler works and the handler ends with a %s', async (outcome) => {
      const result = await goneWhileHandling(outcome);
      expect(result.handlerRan).toBe(true);
      expect(result.received).toBe(0);
      expect(result.lines).not.toContain('extension.handler_failed');
      expect(result.lines).not.toContain('request.failed');
      expect(result.lines).toContain('"aborted":true');
    });
  });

  it.each([
    ['a stream', { stream: { events: {}, maxMs: 1000 } }],
    ['idempotency', { idempotent: { sourceOf: () => 'x' } }],
    ['a method other than GET', { method: 'POST', requestSchema: z.object({}) }],
  ])('does not start when the route also declares %s', async (_name, overrides) => {
    await expect(started(fileRoute(async () => FILE, overrides))).rejects.toThrow(/download/);
  });

  it('leaves a route that answers JSON as it was', async () => {
    const { app } = await started(extensionOf(async () => ({ ok: true })), { previewOn: true });
    const answer = await app.inject({ url: URL_OF_ROUTE });
    expect(answer.json()).toEqual({ ok: true });
    expect(answer.headers['content-disposition']).toBeUndefined();
    await app.close();
  });
});

describe('the body a route takes', () => {
  const postOf = (bodyLimit?: number): ProfileExtension => ({
    name: 'probe',
    routeGroups: [{ routes: [{ method: 'POST', url: URL_OF_ROUTE, permission: 'principal', ...(bodyLimit === undefined ? {} : { bodyLimit }), requestSchema: z.strictObject({ text: z.string() }), responseSchema: z.unknown(), handler: async () => 'ok' }] }],
  });
  const post = (app: Awaited<ReturnType<typeof started>>['app'], length: number) => app.inject({ method: 'POST', url: URL_OF_ROUTE, payload: { text: 'x'.repeat(length) } });
  const OVERHEAD = JSON.stringify({ text: '' }).length;

  it('refuses a body over the default of one MiB for a route that sets no limit, and takes one under it', async () => {
    const { app } = await started(postOf(), { previewOn: true });
    const over = await post(app, 1_048_576 - OVERHEAD + 1);
    expect(over.statusCode).toBe(400);
    expect(over.json()).toMatchObject({ error: { code: 'INVALID_REQUEST' } });
    expect((await post(app, 1_048_576 - OVERHEAD)).statusCode).toBe(200);
    await app.close();
  });

  it('takes a body up to the limit a route sets and refuses one byte more, before its handler runs', async () => {
    let ran = 0;
    const extension = postOf(2_097_152);
    const route = extension.routeGroups[0]?.routes[0];
    if (route === undefined) throw new Error('no route');
    const { app } = await started({ ...extension, routeGroups: [{ routes: [{ ...route, handler: async () => (ran += 1, 'ok') }] }] }, { previewOn: true });
    expect((await post(app, 2_097_152 - OVERHEAD)).statusCode).toBe(200);
    expect(ran).toBe(1);
    expect((await post(app, 2_097_152 - OVERHEAD + 1)).statusCode).toBe(400);
    expect(ran).toBe(1);
    await app.close();
  });

  it.each([[0], [-1], [1.5], [Number.NaN], [Number.POSITIVE_INFINITY]])('does not start for a body limit of %s', async (limit) => {
    await expect(started(postOf(limit), { previewOn: true })).rejects.toThrow(/body limit/);
  });

  it('is set in the code of the capture route, the redeem route, the password change, the link check and the sign-in routes alone among the extensions', () => {
    const ee = new URL('../../../../ee/', import.meta.url).pathname;
    const holders = readdirSync(ee, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(ee, entry.name, 'src')))
      .flatMap((entry) => readdirSync(join(ee, entry.name, 'src'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts') && !file.includes('.test.')).map((file) => join(entry.name, 'src', file)))
      .filter((file) => /\bbodyLimit\b/.test(readFileSync(join(ee, file), 'utf8')));
    expect(holders.sort()).toEqual([join('auth', 'src', 'invites', 'redeem-route.ts'), join('auth', 'src', 'links', 'verify-route.ts'), join('auth', 'src', 'local-sign-in', 'routes.ts'), join('auth', 'src', 'password-change', 'route.ts'), join('evidence', 'src', 'capture-route.ts')]);
  });
});
