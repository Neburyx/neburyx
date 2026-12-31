import { readFileSync } from 'node:fs';
import { edgeRefSegmentOf, errorResponseSchema, sourceLinkSegmentOf, type ProfileExtension } from '@neburyx/contracts';
import { createEnterpriseExtension } from '@neburyx/ee-ask';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { startExportRig } from '../testing/export-rig.js';
import { DECLARED, hiddenMapping, restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { maskingPolicy } from '../testing/masking-policy.js';
import { startSearchApp } from '../testing/search-app.js';
import { fakeSourceTester } from '../testing/source-tester.js';
import type { Seams } from '../seams/seams.js';

const mapping = hiddenMapping();
const KEY = { 'idempotency-key': 'policy-fault-key-0001' };

interface Asked {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly payload?: object;
  readonly headers?: Record<string, string>;
}

const get = (url: string): Asked => ({ method: 'GET', url });
const post = (url: string, payload: object, headers: Record<string, string> = {}): Asked => ({ method: 'POST', url, payload, headers });
const entity = { entityType: 'person', stableId: 'p1' };
const onSource = (sourceId: string) => ({ sourceId, ...entity });
const definition = { anchorType: 'person', steps: [{ relationshipTypes: ['KNOWS'], direction: 'out', arrivesAt: 'person' }] };

/** A request of each core route that is given a source ID, by the route as the OpenAPI file names it. */
const CASES: Readonly<Record<string, (sourceId: string) => Asked>> = {
  'GET /v1/lookup/destinations': (id) => get(`/v1/lookup/destinations?sourceId=${id}`),
  'GET /v1/sources/{id}/profile': (id) => get(`/v1/sources/${id}/profile`),
  'POST /v1/sources/{id}/test': (id) => ({ method: 'POST', url: `/v1/sources/${id}/test` }),
  'GET /v1/entities/{sourceId}/{entityType}/{stableId}': (id) => get(`/v1/entities/${id}/person/p1`),
  'POST /v1/entities/lookup': (id) => post('/v1/entities/lookup', { sourceId: id, ref: entity }),
  'POST /v1/investigations': (id) => post('/v1/investigations', { sourceId: id, entity: onSource(id) }),
  'GET /v1/edges/{ref}': (id) => get(`/v1/edges/${encodeURIComponent(edgeRefSegmentOf({ sourceId: id, derived: { ruleId: 'shared-device', from: onSource(id), to: { ...onSource(id), stableId: 'p2' } } }))}`),
  'GET /v1/source-links/{ref}': (id) => get(`/v1/source-links/${encodeURIComponent(sourceLinkSegmentOf({ form: 'entity', ref: onSource(id) }))}`),
  'POST /v1/search/entities': (id) => post('/v1/search/entities', { sourceId: id, text: 'abc' }),
  'POST /v1/search/entities/more': (id) => post('/v1/search/entities/more', { sourceId: id, text: 'abc', group: 'exact', cursor: 'x' }),
  'POST /v1/graph/preview-expansion': (id) => post('/v1/graph/preview-expansion', { sourceId: id, ref: entity }),
  'POST /v1/graph/derived-neighbors': (id) => post('/v1/graph/derived-neighbors', { sourceId: id, ref: entity }),
  'POST /v1/graph/coverage': (id) => post('/v1/graph/coverage', { sourceId: id, entities: [{ ref: onSource(id), loadedRelationships: 0, loadedQuality: 'exact' }] }),
  'POST /v1/graph/paths': (id) => post('/v1/graph/paths', { sourceId: id, from: entity, to: { ...entity, stableId: 'p2' }, relTypes: ['KNOWS'], maxHops: 3, limit: 5 }),
  'POST /v1/graph/read-refs': (id) => post('/v1/graph/read-refs', { sourceId: id, entities: [onSource(id)] }),
  'POST /v1/graph/expand': (id) => post('/v1/graph/expand', { sourceId: id, ref: entity, relTypes: ['KNOWS'], neighborTypes: ['person'] }),
  'POST /v1/patterns/validate': (id) => post('/v1/patterns/validate', { sourceId: id, definition }),
  'POST /v1/patterns/preview': (id) => post('/v1/patterns/preview', { sourceId: id, definition }),
  'POST /v1/patterns/run': (id) => post('/v1/patterns/run', { sourceId: id, definition, anchor: entity }, KEY),
  'GET /v1/patterns': (id) => get(`/v1/patterns?sourceId=${id}`),
  'POST /v1/patterns': (id) => post('/v1/patterns', { sourceId: id, name: 'n', kind: 'definition', definition }),
  'GET /v1/templates': (id) => get(`/v1/templates?sourceId=${id}`),
  'POST /v1/templates/{id}/run': (id) => post('/v1/templates/shared-attribute/run', { sourceId: id, params: { ref: entity, attributeType: 'item', via: 'OWNS' } }, KEY),
};

/** Routes whose body names a source and that have no case here, and why the fault cannot tell two IDs apart there. */
const ELSEWHERE: Readonly<Record<string, string>> = {
  'GET /v1/admin/policies/limits': 'asks through `requireView` of the source access, the check every source route asks through, and answers only an Administrator',
  'PUT /v1/admin/policies/limits': 'asks through `requireView` of the source access, the check every source route asks through, and saves only for an Administrator',
  'PUT /v1/admin/users/{id}/grants': 'the ID in the body names a grant to change: the policy is not asked about it, and one that is not configured is refused from the registry',
  'POST /v1/auth/links/verify': 'checks a signature only, before anyone is signed in, and asks nothing about the source',
  'GET /v1/investigations': 'a filter over the person’s own saved investigations, which asks about the same sources whatever ID is given',
  'POST /v1/ask': 'an extension route, run below; it asks through `askSourceReadable`, which is `require` of the source access',
  'POST /v1/ask/continue': 'an extension route, run below: it checks its token before it asks, so the two differ only if something before it does',
  'POST /v1/assistant/turns': 'an extension route: it asks through `sourceReadable` before anything about the source',
  'POST /v1/agent/investigations/{id}/runs': 'a keyed extension route: the policy is asked about the named ID before the key is taken',
  'POST /v1/summary': 'a keyed extension route: the same',
  'POST /v1/investigations/{id}/evidence-packs': 'a keyed extension route, whose source is that of the stored investigation',
  'POST /v1/investigations/{id}/exports': 'the source is that of the stored investigation; the ID in the body only has to equal it',
};

type Schema = { readonly $ref?: string; readonly properties?: Record<string, Schema>; readonly items?: Schema; readonly oneOf?: readonly Schema[]; readonly anyOf?: readonly Schema[]; readonly allOf?: readonly Schema[] };
interface Operation {
  readonly parameters?: readonly { readonly name: string }[];
  readonly requestBody?: { readonly content?: Record<string, { readonly schema?: Schema }> };
}
const document = JSON.parse(readFileSync(new URL('../../../../packages/contracts/openapi.json', import.meta.url), 'utf8')) as { readonly paths: Record<string, Record<string, Operation>>; readonly components: { readonly schemas: Record<string, Schema> } };

function namesSource(schema: Schema | undefined, seen = new Set<string>()): boolean {
  if (schema === undefined) return false;
  if (schema.$ref !== undefined) {
    if (seen.has(schema.$ref)) return false;
    seen.add(schema.$ref);
    return namesSource(document.components.schemas[schema.$ref.split('/').at(-1) ?? ''], seen);
  }
  if (schema.properties?.['sourceId'] !== undefined) return true;
  return [...Object.values(schema.properties ?? {}), ...(schema.oneOf ?? []), ...(schema.anyOf ?? []), ...(schema.allOf ?? []), ...(schema.items === undefined ? [] : [schema.items])].some((inner) => namesSource(inner, seen));
}

/** Every route that can be given a source ID: in its path, its query, its body, or inside a reference in its path. */
const takingASource = Object.entries(document.paths).flatMap(([path, item]) =>
  Object.entries(item).flatMap(([method, operation]) => {
    const takes = path.startsWith('/v1/sources/{') || path.includes('{ref}') || (operation.parameters ?? []).some((parameter) => parameter.name === 'sourceId' || parameter.name === 'source') || Object.values(operation.requestBody?.content ?? {}).some((content) => namesSource(content.schema));
    return takes ? [`${method.toUpperCase()} ${path}`] : [];
  }),
);

/** Requests a route refuses on its form. What answers before that refusal must not tell two IDs apart either. */
const MALFORMED: readonly (readonly [string, (sourceId: string) => Asked])[] = [
  ['an entity lookup with a field too many', (id) => post('/v1/entities/lookup', { sourceId: id, ref: entity, extra: true })],
  ['an entity read with a mask that is neither on nor off', (id) => get(`/v1/entities/${id}/person/p1?mask=bogus`)],
  ['a template run with no idempotency key', (id) => post('/v1/templates/shared-attribute/run', { sourceId: id, params: {} })],
];

/** What the policy under test was asked: the sources it was asked about, and how often it was asked anything. */
interface Heard {
  readonly sources: string[];
  calls: number;
}

type Policy = Seams['policy'];
const failing = (heard: Heard, thrown: () => unknown) => (request: object): Promise<never> => {
  heard.calls += 1;
  if ('sourceId' in request && typeof request.sourceId === 'string') heard.sources.push(request.sourceId);
  return Promise.reject(thrown());
};
const down = (): Error => new Error('the policy is down');
const onSources = (under: () => Policy, thrown: () => unknown = down) => (heard: Heard): Policy => ({ ...under(), authorizeSource: failing(heard, thrown), decideSource: failing(heard, thrown) });
const working = (): Policy => restrictingPolicy({});

interface Fault {
  readonly name: string;
  /** Whether the policy gets as far as being asked about the source. */
  readonly reachesSource: boolean;
  readonly policy: (heard: Heard) => Policy;
}

const FAULTS: readonly Fault[] = [
  { name: 'the decision on a source', reachesSource: true, policy: onSources(working) },
  { name: 'every decision', reachesSource: false, policy: (heard) => ({ ...onSources(working)(heard), decidePerson: failing(heard, down) }) },
  { name: 'the decision on a source, throwing an error that names an answer', reachesSource: true, policy: onSources(working, () => new AppError('NOT_FOUND')) },
  { name: 'the decision on a source, throwing an error that carries a status', reachesSource: true, policy: onSources(working, () => Object.assign(down(), { statusCode: 404 })) },
  { name: 'the decision on a source for a person the policy masks', reachesSource: true, policy: onSources(() => maskingPolicy()) },
];

const FAULT = { status: 500, code: 'INTERNAL_ERROR', details: undefined, reads: 0 };

interface Answered {
  readonly inject: Awaited<ReturnType<typeof startSearchApp>>['app'];
  readonly asked: Asked;
}

async function answerOf({ inject: app, asked }: Answered, reads: () => number) {
  const response = await app.inject({ method: asked.method, url: asked.url, headers: { accept: 'application/json', ...asked.headers }, ...(asked.payload === undefined ? {} : { payload: asked.payload }) });
  const failed = errorResponseSchema.safeParse(response.json());
  // the two that differ between any two requests
  const { date: _date, 'x-trace-id': _trace, ...headers } = response.headers;
  return { status: response.statusCode, code: failed.data?.error.code, details: failed.data?.error.details, reads: reads(), headers };
}

async function answer(policy: Policy, asked: Asked) {
  const rig = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy, appOptions: { sourceTester: fakeSourceTester(mapping).tester } });
  const answered = await answerOf({ inject: rig.app, asked }, () => rig.executor.calls.length);
  await rig.app.close();
  return answered;
}

/** The answer of a route of the Ask extension, which the search application does not mount. */
async function askAnswer(policy: Policy, asked: Asked) {
  const rig = await startExportRig({ extension: createEnterpriseExtension(), previewOn: true, policy });
  const before = rig.executor.calls.length;
  const answered = await answerOf({ inject: rig.app, asked }, () => rig.executor.calls.length - before);
  await rig.stop();
  return answered;
}

const ASK: readonly (readonly [string, (sourceId: string) => Asked])[] = [
  ['a question', (id) => post('/v1/ask', { sourceId: id, question: 'Who is here?' })],
  ['a continuation whose token is not one', (id) => post('/v1/ask/continue', { sourceId: id, intent: 'byId', entities: { id: 'A-1' }, continueToken: `${Date.now() + 60_000}.${'c'.repeat(64)}.${'a'.repeat(64)}` })],
];

async function both(fault: Fault, ask: (sourceId: string) => Asked, run: typeof answer) {
  const answers = [];
  for (const sourceId of ['demo', 'nowhere']) {
    const heard: Heard = { sources: [], calls: 0 };
    answers.push({ ...(await run(fault.policy(heard), ask(sourceId))), heard });
  }
  return answers;
}

describe('a policy that fails', () => {
  it('has a case, or a reason for none, for every route that is given a source ID', () => {
    expect([...Object.keys(CASES), ...Object.keys(ELSEWHERE)].sort()).toEqual([...takingASource].sort());
  });

  describe.each(FAULTS)('about $name', (fault) => {
    it.each(Object.entries(CASES))('answers %s for a configured source and an unknown one as one internal fault, and reads nothing', async (_route, ask) => {
      const [known, unknown] = await both(fault, ask, answer);
      for (const each of [known, unknown]) expect(each).toMatchObject(FAULT);
      expect(unknown?.headers).toEqual(known?.headers);
      // the fault is the policy's, not another one the route answers as internal
      expect(unknown?.heard.calls).toBeGreaterThan(0);
      if (fault.reachesSource) expect(unknown?.heard.sources).toContain('nowhere');
    });

    it.each(MALFORMED)('tells nothing of a source from %s', async (_name, ask) => {
      const [known, unknown] = await both(fault, ask, answer);
      expect({ ...unknown, heard: undefined }).toEqual({ ...known, heard: undefined });
    });

    it.each(ASK)('answers %s for a configured source and an unknown one alike', async (_name, ask) => {
      const [known, unknown] = await both(fault, ask, askAnswer);
      expect({ ...unknown, heard: undefined }).toEqual({ ...known, heard: undefined });
      expect(unknown?.reads).toBe(0);
      // a continuation is refused for its token, before the policy is asked, unless the person is masked; a question always asks
      if (_name === 'a question') {
        expect(unknown).toMatchObject(FAULT);
        expect(unknown?.heard.calls).toBeGreaterThan(0);
      }
    });
  });

  // the check an extension makes of a stored record's source, which may be one no longer configured
  it.each(['demo', 'nowhere'])('fails an extension\'s check of whether a record\'s source is readable, for %s, rather than answering that it is not', async (sourceId) => {
    const probe: ProfileExtension = {
      name: 'probe',
      routeGroups: [{ routes: [{ method: 'GET', url: '/v1/probe', permission: 'principal', responseSchema: z.unknown(), handler: async (request) => request.sourceReadable?.(sourceId).then((readable) => ({ readable }), () => ({ failed: true })) }] }],
    };
    for (const [policy, expected] of [[onSources(working)({ sources: [], calls: 0 }), { failed: true }], [working(), { readable: sourceId === 'demo' }]] as const) {
      const rig = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy, appOptions: { extension: probe } });
      expect((await rig.app.inject({ url: '/v1/probe' })).json()).toEqual(expected);
      await rig.app.close();
    }
  });

  // a route of an extension that names an investigation asks for the decision on its source before the route runs
  it('answers one fault, and runs nothing, where that decision fails for a route of an extension that names an investigation', async () => {
    const held = { down: false, ran: 0 };
    const under = working();
    const fault = (): Promise<never> => Promise.reject(Object.assign(down(), { statusCode: 404 }));
    const { decideSource } = under;
    if (decideSource === undefined) throw new Error('the policy under test decides no source');
    const policy: Policy = { ...under, authorizeSource: (request) => (held.down ? fault() : under.authorizeSource(request)), decideSource: (request) => (held.down ? fault() : decideSource(request)) };
    const probe: ProfileExtension = {
      name: 'probe',
      routeGroups: [{ routes: [{ method: 'GET', url: '/v1/probe/:id', permission: 'principal', params: z.object({ id: z.string() }), investigation: { param: 'id', missing: 'NOT_FOUND' }, responseSchema: z.unknown(), handler: async () => ({ ran: (held.ran += 1) }) }] }],
    };
    const rig = await startExportRig({ extension: probe, policy });
    const investigation = await rig.open();
    const read = () => rig.app.inject({ url: `/v1/probe/${investigation.id}` });
    expect((await read()).statusCode).toBe(200);
    held.down = true;
    const refused = await read();
    expect([refused.statusCode, errorResponseSchema.parse(refused.json()).error.code]).toEqual([500, 'INTERNAL_ERROR']);
    expect(held.ran).toBe(1);
    await rig.stop();
  });

  it.each(Object.entries(CASES))('leaves %s answering an unknown source as before while it works', async (_route, ask) => {
    expect((await answer(working(), ask('nowhere'))).status).toBe(404);
  });
});
