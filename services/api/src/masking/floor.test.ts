import { rmSync } from 'node:fs';
import { createRolePolicy } from '@neburyx/ee-policy';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { resolvePrincipals } from '../identity/request-principal.js';
import { createLogger } from '../logger.js';
import { makeToken } from '../reference/token.js';
import { parseMapping } from '../mapping/load.js';
import type { MappingModel } from '../mapping/model.js';
import { communitySeams } from '../seams/community-seams.js';
import type { PolicyProvider, Principal, Seams } from '../seams/seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { entityRows, plainNode } from '../testing/entity-fixtures.js';
import { maskingPolicy } from '../testing/masking-policy.js';
import { LOCAL_PRINCIPAL, TEST_REFERENCE_KEYS, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { schemaAnswer, onlineIndexesOf, withSchema } from '../testing/search-fixtures.js';
import { postSearch, startSearchApp, widget } from '../testing/search-app.js';
import { SHARED_PRESET, sharedMappingOf, sharedRow } from '../testing/shared-attribute-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { SHARED_ATTRIBUTE_COUNT_ID } from '../gate/templates/shared-attribute-count.js';
import { MASKED_ROUTES, raiseMaskFloor } from './floor.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const viewer: Principal = { ...LOCAL_PRINCIPAL, role: 'viewer', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };

/** A policy that can be changed between two requests: the role policy while `on` answers true, else one that masks nothing. */
function switchable(on: () => boolean): PolicyProvider {
  const roles = createRolePolicy();
  const unmasked = maskingPolicy(() => false);
  const current = (): PolicyProvider => (on() ? roles : unmasked);
  return {
    authorizeSource: (request) => current().authorizeSource(request),
    decidePerson: (request) => current().decidePerson?.(request) ?? Promise.reject(new Error('the policy decides for a person')),
    decideSource: (request) => current().decideSource?.(request) ?? Promise.reject(new Error('the policy decides for a source')),
  };
}

async function appOf(mapping: MappingModel, policy: PolicyProvider, executor: TestExecutor) {
  const seams: Seams = { ...communitySeams(), policy, principals: { resolve: () => Promise.resolve(viewer) } };
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, seams, gate: testSourceGate(mapping, { executor, seams, referenceKeys: TEST_REFERENCE_KEYS }).gate, referenceKeys: TEST_REFERENCE_KEYS });
  return app;
}

const onlyTheFirstSource = (mapping: MappingModel) => {
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  return source;
};

describe('a run that is replayed under a key', () => {
  const mapping = sharedMappingOf();
  const source = onlyTheFirstSource(mapping);
  const executor = () =>
    new TestExecutor(
      withSchema(
        () => schemaAnswer(onlineIndexesOf(source)),
        (call) => Promise.resolve(call.templateId === SHARED_ATTRIBUTE_COUNT_ID ? { status: 'rows' as const, rows: [{ matches: 0, anchorBounded: false, skipped: false }] } : { status: 'rows' as const, rows: [sharedRow({ match: 'O-1', tools: ['D-1'] })] }),
      ),
    );
  const body = (mask?: boolean) => ({ sourceId: 'demo', params: { ref: { entityType: 'maker', stableId: 'A-1' } }, ...(mask === undefined ? {} : { mask }) });
  const KEY = 'a-key-of-sixteen-characters';

  async function started() {
    const floor = { on: false };
    const reads = executor();
    const app = await appOf(mapping, switchable(() => floor.on), reads);
    const run = async (mask?: boolean) => {
      const response = await app.inject({ method: 'POST', url: `/v1/templates/${SHARED_PRESET.id}/run`, payload: body(mask), headers: { 'idempotency-key': KEY } });
      return { status: response.statusCode, replayed: response.headers['idempotent-replay'] === 'true', body: response.body };
    };
    return { app, floor, run, reads };
  }

  it('hands a person under the policy an answer made under it', async () => {
    const { app, floor, run } = await started();
    floor.on = true;
    expect(await run(false)).toMatchObject({ status: 200, replayed: false });
    expect(await run(false)).toMatchObject({ status: 200, replayed: true });
    expect(await run(true)).toMatchObject({ status: 409, replayed: false });
    expect(await run()).toMatchObject({ status: 409 });
    await app.close();
  });

  it('never hands them an answer stored without it, and reads nothing for the refusal', async () => {
    const { app, floor, run, reads } = await started();
    expect(await run()).toMatchObject({ status: 200 });
    const made = reads.calls.length;
    floor.on = true;
    expect(await run()).toMatchObject({ status: 409, replayed: false });
    expect(reads.calls).toHaveLength(made);
    await app.close();
  });

  it('is unchanged with no policy', async () => {
    const { app, run } = await started();
    expect(await run(false)).toMatchObject({ status: 200, replayed: false });
    expect(await run(false)).toMatchObject({ status: 200, replayed: true });
    expect(await run(true)).toMatchObject({ status: 409 });
    await app.close();
  });
});

describe('a raw value of a type keyed as personal data', () => {
  const VALUE = '+1-212-555-0100';
  const mapping = parseMapping(
    fileOf(baseSource({ id: 'demo', entities: [{ type: 'phone', label: 'Handle', stable_id: 'phoneNumber', pii: [{ property: 'phoneNumber', class: 'phone' }] }], relationships: [] })),
    'neburyx.yaml',
  );
  const source = onlyTheFirstSource(mapping);
  const reads = () => new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(source)), () => Promise.resolve(entityRows(plainNode(['Handle'], { phoneNumber: VALUE })))));

  async function lookup(policy: PolicyProvider, stableId: string, mask: boolean) {
    const executor = reads();
    const app = await appOf(mapping, policy, executor);
    const response = await app.inject({ method: 'POST', url: '/v1/entities/lookup', payload: { sourceId: 'demo', value: { entityType: 'phone', value: stableId }, mask } });
    await app.close();
    const { error } = response.json<{ error?: { code: string; message: string; details?: unknown } }>();
    return { status: response.statusCode, code: error?.code, message: error?.message, details: error?.details, reads: executor.calls.length };
  }

  it('is refused the same for a value that exists and one that does not, with no read, whatever mask was sent', async () => {
    const floored = switchable(() => true);
    const asked = await lookup(maskingPolicy(() => false), VALUE, true);
    const existing = await lookup(floored, VALUE, false);
    const absent = await lookup(floored, '+1-212-555-0199', false);
    expect(existing).toEqual(absent);
    expect(existing).toEqual(asked);
    expect(existing.status).toBeGreaterThanOrEqual(400);
    expect(existing.reads).toBe(0);
  });

  it('reads a token to the masked entity', async () => {
    const executor = reads();
    const app = await appOf(mapping, switchable(() => true), executor);
    const token = makeToken(TEST_REFERENCE_KEYS, { sourceId: 'demo', entityType: 'phone' }, VALUE);
    const response = await app.inject({ method: 'POST', url: '/v1/entities/lookup', payload: { sourceId: 'demo', ref: { entityType: 'phone', stableId: token }, mask: false } });
    await app.close();
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('555-0100');
    expect(response.body).toContain('"maskedBy":"policy"');
  });

  it('is accepted unmasked with no policy', async () => {
    expect(await lookup(maskingPolicy(() => false), VALUE, false)).toMatchObject({ status: 200 });
  });
});

/** Written out, so that each test of the table below can be named from this file alone. */
const EVERY_MASKED_ROUTE = [
  ['GET /v1/agent/investigations/:id/runs/:runId', 'query'],
  ['GET /v1/agent/investigations/:id/runs/:runId/checked-list', 'query'],
  ['GET /v1/agent/investigations/:id/runs/:runId/continuation', 'query'],
  ['GET /v1/agent/investigations/:id/runs/:runId/result', 'query'],
  ['GET /v1/assistant/investigations/:id/thread', 'query'],
  ['GET /v1/edges/:ref', 'query'],
  ['GET /v1/entities/:sourceId/:entityType/:stableId', 'query'],
  ['GET /v1/evidence-packs/:id', 'query'],
  ['GET /v1/evidence-packs/:id/download', 'query'],
  ['GET /v1/exports/:id/download', 'query'],
  ['GET /v1/investigations/:id/checked-list', 'query'],
  ['GET /v1/investigations/:id/draft/ai-notes', 'query'],
  ['GET /v1/investigations/:id/screenings/:screeningId', 'query'],
  ['GET /v1/source-links/:ref', 'query'],
  ['POST /v1/agent/investigations/:id/runs', 'body'],
  ['POST /v1/agent/investigations/:id/runs/:runId/continuation', 'body'],
  ['POST /v1/ask', 'body'],
  ['POST /v1/ask/continue', 'body'],
  ['POST /v1/assistant/turns', 'body'],
  ['POST /v1/entities/lookup', 'body'],
  ['POST /v1/graph/coverage', 'body'],
  ['POST /v1/graph/derived-neighbors', 'body'],
  ['POST /v1/graph/expand', 'body'],
  ['POST /v1/graph/paths', 'body'],
  ['POST /v1/graph/preview-expansion', 'body'],
  ['POST /v1/graph/read-refs', 'body'],
  ['POST /v1/investigations', 'body'],
  ['POST /v1/investigations/:id/checked-lists', 'body'],
  ['POST /v1/investigations/:id/draft/ai-notes', 'body'],
  ['POST /v1/investigations/:id/evidence-packs', 'body'],
  ['POST /v1/investigations/:id/exports', 'body'],
  ['POST /v1/lookup/prepare', 'body'],
  ['POST /v1/lookup/send', 'body'],
  ['POST /v1/patterns/:id/run', 'body'],
  ['POST /v1/patterns/preview', 'body'],
  ['POST /v1/patterns/run', 'body'],
  ['POST /v1/patterns/validate', 'body'],
  ['POST /v1/search/entities', 'body'],
  ['POST /v1/search/entities/more', 'body'],
  ['POST /v1/summary', 'body'],
  ['POST /v1/templates/:id/run', 'body'],
] as const;

describe('every route that takes mask, for a person the policy masks', () => {
  it('is each in the list of this file', () => {
    expect(Object.fromEntries(EVERY_MASKED_ROUTE)).toEqual(MASKED_ROUTES);
    expect(EVERY_MASKED_ROUTE).toHaveLength(Object.keys(MASKED_ROUTES).length);
  });

  it.each(EVERY_MASKED_ROUTE)('reaches the handler of %s with the mask on, whether it was sent off, on or not at all', async (route, where) => {
    const app = Fastify();
    resolvePrincipals(app, { resolve: () => Promise.resolve(viewer) }, { record: () => Promise.resolve() });
    raiseMaskFloor(app, switchable(() => true));
    const [method, path = ''] = route.split(' ');
    app.route({ method: method === 'GET' ? 'GET' : 'POST', url: path, config: { permission: 'principal' }, handler: (request) => Promise.resolve({ body: request.body ?? null, query: request.query }) });
    const url = path.replace(/:[A-Za-z]+/g, 'x');
    for (const mask of [undefined, false, true]) {
      const response =
        where === 'body'
          ? await app.inject({ method: 'POST', url, payload: { kept: 1, ...(mask === undefined ? {} : { mask }) } })
          : await app.inject({ method: 'GET', url: `${url}?kept=1${mask === undefined ? '' : `&mask=${String(mask)}`}` });
      expect(response.json(), `mask ${String(mask)}`).toMatchObject(where === 'body' ? { body: { kept: 1, mask: true } } : { query: { kept: '1', mask: 'true' } });
      expect(response.headers['x-neburyx-mask-floor'], `mask ${String(mask)}`).toBe('policy');
    }
    await app.close();
  });

  it('says nothing of a floor, and takes nothing from the request, for a person the policy does not mask and on a route that takes no mask', async () => {
    const app = Fastify();
    let masks = false;
    resolvePrincipals(app, { resolve: () => Promise.resolve(viewer) }, { record: () => Promise.resolve() });
    raiseMaskFloor(app, switchable(() => masks));
    for (const url of ['/v1/search/entities', '/v1/other']) app.route({ method: 'POST', url, config: { permission: 'principal' }, handler: (request) => Promise.resolve({ body: request.body }) });
    const unmasked = await app.inject({ method: 'POST', url: '/v1/search/entities', payload: { kept: 1 } });
    masks = true;
    const unrelated = await app.inject({ method: 'POST', url: '/v1/other', payload: { kept: 1 } });
    for (const response of [unmasked, unrelated]) {
      expect(response.json()).toEqual({ body: { kept: 1 } });
      expect(response.headers['x-neburyx-mask-floor']).toBeUndefined();
    }
    await app.close();
  });

  it('leaves the rest of the request as it was sent, so that what the route refused it still refuses', async () => {
    const app = Fastify();
    resolvePrincipals(app, { resolve: () => Promise.resolve(viewer) }, { record: () => Promise.resolve() });
    raiseMaskFloor(app, switchable(() => true));
    app.route({ method: 'POST', url: '/v1/graph/expand', config: { permission: 'principal' }, handler: (request) => Promise.resolve({ body: request.body }) });
    const response = await app.inject({ method: 'POST', url: '/v1/graph/expand', payload: { viewImage: 'not taken here' } });
    expect(response.json()).toEqual({ body: { viewImage: 'not taken here', mask: true } });
    await app.close();
  });
});

describe('a request the mask cannot raise', () => {
  const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [] })), 'neburyx.yaml');
  const executor = () => new TestExecutor(() => Promise.resolve({ status: 'rows' as const, rows: [] }));

  it.each([
    ['a mask that is not a boolean', { method: 'POST' as const, url: '/v1/entities/lookup', payload: { sourceId: 'demo', ref: { entityType: 'widget', stableId: 'W-1' }, mask: 'yes' } }],
    ['a repeated query parameter', { method: 'GET' as const, url: '/v1/entities/demo/widget/W-1?mask=true&mask=false' }],
    ['a query mask that is neither', { method: 'GET' as const, url: '/v1/entities/demo/widget/W-1?mask=yes' }],
  ])('is refused for %s as before', async (_name, request) => {
    const reads = executor();
    const app = await appOf(mapping, switchable(() => true), reads);
    const response = await app.inject(request);
    await app.close();
    expect(response.statusCode).toBe(400);
    expect(reads.calls).toEqual([]);
  });

  it('answers nothing when the policy cannot answer', async () => {
    const down: PolicyProvider = { authorizeSource: () => Promise.resolve({ allowed: true }), decidePerson: () => Promise.reject(new Error('the policy store is down')) };
    const reads = executor();
    const app = await appOf(mapping, down, reads);
    const response = await app.inject({ url: '/v1/entities/demo/widget/W-1' });
    await app.close();
    expect(response.statusCode).toBe(500);
    expect(reads.calls).toEqual([]);
  });
});

describe('a search of a person the policy masks', () => {
  const floored = maskingPolicy();
  const rows = [widget(1, { ownerName: 'Ivo Lowe' })];

  async function searched(body: Record<string, unknown>, policy?: PolicyProvider) {
    const { app, executor } = await startSearchApp({ rows, ...(policy === undefined ? {} : { policy }) });
    const response = await postSearch(app, { sourceId: 'demo', ...body });
    await app.close();
    return { status: response.statusCode, body: response.json<Record<string, unknown>>(), statements: executor.calls.map((call) => call.cypher) };
  }

  it.each([['a name', { text: 'Ivo Lowe' }], ['an identifier', { text: 'W-001' }], ['the typeahead', { text: 'Ivo', typeahead: true }]])('answers a search of %s as a masked one, whatever it asked', async (_name, body) => {
    const asked = await searched({ ...body, mask: true });
    const sent = await searched({ ...body, mask: false }, floored);
    expect(sent.status).toBe(asked.status);
    expect(sent.statements).toEqual(asked.statements);
    // the one difference: the answer says the policy masked the values
    const comparable = (answer: Record<string, unknown>): unknown => JSON.parse(JSON.stringify({ ...answer, elapsedMs: 0 }).replaceAll('"maskedBy":"policy"', '"maskedBy":"request"'));
    expect(comparable(sent.body)).toEqual(comparable(asked.body));
    expect(JSON.stringify(sent.body)).not.toContain('Ivo Lowe');
  });
});
