import { rmSync } from 'node:fs';
import { ASSISTANT_EPOCH_HEADER, assistantEpochHeaderSchema } from '@neburyx/contracts';
import { createIdentityExtension } from '@neburyx/ee-auth';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { createLogger } from './logger.js';
import { checkContract, checkErrorResponses, checkOperations, type ErrorCase } from './testing/contract-check.js';
import { loadCommittedDocument, parseDocument, validatorFor } from './testing/document.js';
import { registerErrorRoutes } from './testing/error-routes.js';
import { makeWebRoot } from './testing/web-root.js';
import { memoryAppStore } from './testing/app-store.js';
import { fakeSourceTester } from './testing/source-tester.js';
import { entityRows, plainNode } from './testing/entity-fixtures.js';
import { TestExecutor } from './testing/gate.js';
import { testSourceGate } from './testing/source-gate.js';
import { parseMapping } from './mapping/load.js';
import { baseSource, fileOf } from './testing/mapping.js';
import { SSO_SECRET_ENV } from './testing/sign-in-mapping.js';
import { readinessReport } from './testing/readiness.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

async function app(): ReturnType<typeof buildApp> {
  const mapping = parseMapping(fileOf(baseSource({ id: 'demo' })), 'neburyx.yaml');
  return buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, sourceTester: fakeSourceTester(mapping).tester });
}

async function productionApp(): ReturnType<typeof buildApp> {
  const mapping = parseMapping(fileOf(baseSource({ id: 'demo' })), 'neburyx.yaml');
  const executor = new TestExecutor(() => Promise.resolve(entityRows(plainNode(['NodeA'], { id: 'A-1' }))));
  // the sign-in code with no server settings: its routes are mounted and no request is checked
  const identity = createIdentityExtension();
  const sso = { issuer: 'https://id.example.test', clientId: 'neburyx', clientSecretEnv: 'OIDC_CLIENT_SECRET' };
  await identity.configure?.({}, SSO_SECRET_ENV, { sourceIds: [], signIn: { mode: 'sso', sso, publicOrigin: 'http://localhost:8080' } });
  return buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, sourceTester: fakeSourceTester(mapping).tester, gate: testSourceGate(mapping, { executor }).gate, identity });
}

const committed = loadCommittedDocument();

function fixtureDocument(extraPaths: Record<string, unknown>): ReturnType<typeof parseDocument> {
  return parseDocument({
    paths: {
      '/healthz': committed.paths['/healthz'],
      '/readyz': committed.paths['/readyz'],
      '/v1/auth/sign-in': committed.paths['/v1/auth/sign-in'],
      '/v1/me': committed.paths['/v1/me'],
      '/v1/me/preferences': committed.paths['/v1/me/preferences'],
      '/v1/admin/ai-data': committed.paths['/v1/admin/ai-data'], '/v1/admin/ai-data/connection-test': committed.paths['/v1/admin/ai-data/connection-test'], '/v1/admin/settings': committed.paths['/v1/admin/settings'], '/v1/admin/settings/{key}': committed.paths['/v1/admin/settings/{key}'], '/v1/ai/status': committed.paths['/v1/ai/status'], '/v1/evidence-packs': committed.paths['/v1/evidence-packs'], '/v1/evidence-packs/status': committed.paths['/v1/evidence-packs/status'], '/v1/investigations/{id}/evidence-packs': committed.paths['/v1/investigations/{id}/evidence-packs'], '/v1/evidence-packs/{id}': committed.paths['/v1/evidence-packs/{id}'], '/v1/evidence-packs/{id}/download': committed.paths['/v1/evidence-packs/{id}/download'],
      '/v1/lookup/destinations': committed.paths['/v1/lookup/destinations'],
      '/v1/watchlists': committed.paths['/v1/watchlists'],
      '/v1/assistant/turns': committed.paths['/v1/assistant/turns'],
      '/v1/assistant/investigations/{id}/thread': committed.paths['/v1/assistant/investigations/{id}/thread'],
      '/v1/assistant/investigations/{id}/thread/clear': committed.paths['/v1/assistant/investigations/{id}/thread/clear'],
      '/v1/admin/audit': committed.paths['/v1/admin/audit'],
      '/v1/admin/sources': committed.paths['/v1/admin/sources'],
      '/v1/admin/overview': committed.paths['/v1/admin/overview'],
      '/v1/admin/teams': committed.paths['/v1/admin/teams'], '/v1/admin/teams/{id}/members': committed.paths['/v1/admin/teams/{id}/members'], '/v1/admin/teams/{id}': committed.paths['/v1/admin/teams/{id}'], '/v1/admin/teams/{id}/members/{userId}': committed.paths['/v1/admin/teams/{id}/members/{userId}'],
      '/v1/admin/users': committed.paths['/v1/admin/users'],
      '/v1/admin/invites': committed.paths['/v1/admin/invites'],
      '/v1/admin/invites/{id}': committed.paths['/v1/admin/invites/{id}'],
      '/v1/admin/policies/limits': committed.paths['/v1/admin/policies/limits'],
      '/v1/admin/users/{id}/role': committed.paths['/v1/admin/users/{id}/role'],
      '/v1/admin/users/{id}/reset-password': committed.paths['/v1/admin/users/{id}/reset-password'],
      '/v1/admin/users/{id}/reset-mfa': committed.paths['/v1/admin/users/{id}/reset-mfa'],
      '/v1/admin/users/{id}/disable': committed.paths['/v1/admin/users/{id}/disable'],
      '/v1/admin/users/{id}/enable': committed.paths['/v1/admin/users/{id}/enable'],
      '/v1/admin/users/{id}/transfer-investigations': committed.paths['/v1/admin/users/{id}/transfer-investigations'],
      '/v1/admin/users/{id}/grants': committed.paths['/v1/admin/users/{id}/grants'],
      '/v1/sources': committed.paths['/v1/sources'],
      '/v1/sources/{id}/profile': committed.paths['/v1/sources/{id}/profile'],
      '/v1/sources/{id}/test': committed.paths['/v1/sources/{id}/test'],
      '/v1/test/thing': {
        get: {
          responses: {
            '200': {
              content: {
                'application/json': {
                  schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' } }, additionalProperties: false },
                },
              },
            },
          },
        },
      },
      ...extraPaths,
    },
    components: {
      schemas: {
        ErrorResponse: committed.components.schemas['ErrorResponse'],
        HealthResponse: committed.components.schemas['HealthResponse'],
        MeResponse: committed.components.schemas['MeResponse'],
        SignInFacts: committed.components.schemas['SignInFacts'],
        PreferencesResponse: committed.components.schemas['PreferencesResponse'],
        PreferencesWriteRequest: committed.components.schemas['PreferencesWriteRequest'],
        AiStatusResponse: committed.components.schemas['AiStatusResponse'],
        EvidencePackStatus: committed.components.schemas['EvidencePackStatus'],
        LookupDestinationsResponse: committed.components.schemas['LookupDestinationsResponse'],
        WatchlistsResponse: committed.components.schemas['WatchlistsResponse'],
        ReadyResponse: committed.components.schemas['ReadyResponse'],
        SourcesResponse: committed.components.schemas['SourcesResponse'],
        SourceProfile: committed.components.schemas['SourceProfile'],
        SourceTestReport: committed.components.schemas['SourceTestReport'],
        Thing: { type: 'object', required: ['name'], properties: { name: { type: 'string' } }, additionalProperties: false },
      },
    },
  });
}

function referencing(schema: unknown): Record<string, unknown> {
  return {
    '/v1/test/ref': { get: { responses: { '200': { content: { 'application/json': { schema } } } } } },
  };
}

describe('the committed openapi.json on the epoch header of the assistant turn', () => {
  it('declares the header on the answer of the turn, as a whole number, for the JSON answer and the stream, and on no refusal', () => {
    const committed = loadCommittedDocument();
    const post = (committed.paths['/v1/assistant/turns'] as { post: { responses: Record<string, { headers?: Record<string, { schema: unknown }>; content?: Record<string, unknown> }> } }).post;
    expect(post.responses['200']?.headers?.[ASSISTANT_EPOCH_HEADER]?.schema).toEqual({ type: 'integer', minimum: 0 });
    expect(Object.keys(post.responses['200']?.content ?? {})).toEqual(['application/json', 'application/x-ndjson']);
    for (const status of Object.keys(post.responses).filter((code) => code !== '200')) expect(post.responses[status]?.headers).toBeUndefined();
    expect(assistantEpochHeaderSchema.safeParse('3').success).toBe(true);
    expect(assistantEpochHeaderSchema.safeParse('-3').success).toBe(false);
  });
});

describe('a probe route at the root', () => {
  it('is reported by name when it is not in the document', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    const document = fixtureDocument({});
    delete document.paths['/healthz'];
    expect(await checkOperations(server, document)).toEqual([{ route: 'GET /healthz', problem: 'the route is not in the document' }]);
  });

  it('is reported by name when its response does not match the document', async () => {
    const server = await buildApp({
      webRoot,
      logger: createLogger({ write: () => undefined }),
      store: memoryAppStore(),
    });
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    const document = fixtureDocument({});
    document.components.schemas['HealthResponse'] = { type: 'object', required: ['alive'], properties: { alive: { type: 'boolean' } }, additionalProperties: false };
    expect(await checkOperations(server, document)).toEqual([{ route: 'GET /healthz', problem: 'the response does not match the document' }]);
  });
});

describe('GET /readyz when it is not ready', () => {
  it('answers 503 with a body that matches the documented ReadyResponse', async () => {
    const down = { ...memoryAppStore(), readiness: () => Promise.resolve(readinessReport({ database: 'unreachable', migrations: 'unknown' }, 'unknown')) };
    const server = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: down });
    const response = await server.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(503);
    expect(validatorFor(committed, 'ReadyResponse')(response.json())).toBe(true);
  });

  it('is reported when the 503 body no longer matches the document', async () => {
    const down = { ...memoryAppStore(), readiness: () => Promise.resolve(readinessReport({ database: 'unreachable', migrations: 'unknown' }, 'unknown')) };
    const server = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: down });
    const response = await server.inject({ method: 'GET', url: '/readyz' });
    const changed = { ...committed.components.schemas['ReadyResponse'], required: ['status', 'checks', 'extra'] };
    const document = { ...committed, components: { schemas: { ...committed.components.schemas, ReadyResponse: changed } } };
    expect(validatorFor(document, 'ReadyResponse')(response.json())).toBe(false);
  });
});

describe('a route that disagrees with its document', () => {
  it('is reported by name when the body does not match the schema', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 5 }));
    expect(await checkOperations(server, fixtureDocument({}))).toEqual([
      { route: 'GET /v1/test/thing', problem: 'the response does not match the document' },
    ]);
  });

  it('judges each route against the schema it shares with another, and reports only the one that does not match', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 5 }));
    server.get('/v1/test/twin', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    const sameSchema = fixtureDocument({}).paths['/v1/test/thing'];
    expect(await checkOperations(server, fixtureDocument({ '/v1/test/twin': sameSchema }))).toEqual([
      { route: 'GET /v1/test/thing', problem: 'the response does not match the document' },
    ]);
  });

  it('is reported by name when the status is not documented', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async (_request, reply) => reply.code(201).send({ name: 'x' }));
    expect(await checkOperations(server, fixtureDocument({}))).toEqual([
      { route: 'GET /v1/test/thing', problem: 'status 201 is not documented' },
    ]);
  });

  it('is reported by name when the route is not in the document at all', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    server.get('/v1/test/extra', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    expect(await checkOperations(server, fixtureDocument({}))).toEqual([
      { route: 'GET /v1/test/extra', problem: 'the route is not in the document' },
    ]);
  });

  it('is reported when a documented operation with a path parameter has no example', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    server.get('/v1/test/item/:id', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    const document = fixtureDocument({ '/v1/test/item/{id}': { get: { responses: { '200': {} } } } });
    expect(await checkOperations(server, document)).toEqual([
      { route: 'GET /v1/test/item/{id}', problem: 'the operation has no example request' },
    ]);
  });

  it('passes when the route matches its document', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    expect(await checkOperations(server, fixtureDocument({}))).toEqual([]);
  });

  it('reports an error response that does not match ErrorResponse', async () => {
    const server = await app();
    server.get('/v1/test/bad-error', { config: { permission: 'public' } }, async (_request, reply) => reply.code(400).send({ statusCode: 400, error: 'Bad Request' }));
    expect(await checkErrorResponses(server, fixtureDocument({}), [{ method: 'GET', url: '/v1/test/bad-error' }])).toEqual([
      { route: 'GET /v1/test/bad-error', problem: 'the error response does not match ErrorResponse' },
    ]);
  });
});

describe('a document the check cannot trust', () => {
  it('follows a reference to a component schema, and reports a body that does not match it', async () => {
    const document = fixtureDocument(referencing({ $ref: '#/components/schemas/Thing' }));
    const good = await app();
    good.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    good.get('/v1/test/ref', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    expect(await checkOperations(good, document)).toEqual([]);
    const bad = await app();
    bad.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    bad.get('/v1/test/ref', { config: { permission: 'public' } }, async () => ({ name: 5 }));
    expect(await checkOperations(bad, document)).toEqual([
      { route: 'GET /v1/test/ref', problem: 'the response does not match the document' },
    ]);
  });

  it('reports a reference that cannot be resolved instead of passing', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    server.get('/v1/test/ref', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    const failures = await checkOperations(server, fixtureDocument(referencing({ $ref: '#/components/schemas/Missing' })));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ route: 'GET /v1/test/ref' });
    expect(failures[0]?.problem).toContain('cannot be compiled');
  });

  it('reports a reference that cannot be resolved on every route that uses it', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    server.get('/v1/test/ref', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    server.get('/v1/test/ref-again', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    const missing = { $ref: '#/components/schemas/Missing' };
    const again = { '/v1/test/ref-again': referencing(missing)['/v1/test/ref'] };
    const failures = await checkOperations(server, fixtureDocument({ ...referencing(missing), ...again }));
    expect(failures.map((failure) => failure.route)).toEqual(['GET /v1/test/ref', 'GET /v1/test/ref-again']);
    expect(failures.every((failure) => failure.problem.includes('cannot be compiled'))).toBe(true);
  });

  it('reports a schema that uses a format it cannot check', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    server.get('/v1/test/ref', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    const document = fixtureDocument(referencing({ $ref: '#/components/schemas/Email' }));
    document.components.schemas['Email'] = { type: 'object', properties: { name: { type: 'string', format: 'email' } } };
    expect(await checkOperations(server, document)).toEqual([
      { route: 'document', problem: 'the document uses a format the contract check cannot validate' },
    ]);
  });

  it('validates a date-time format and reports a value that is not a UTC ISO-8601 time', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    server.get('/v1/test/ref', { config: { permission: 'public' } }, async () => ({ at: '2026-11-01T10:00:00.250Z' }));
    server.get('/v1/test/stamp', { config: { permission: 'public' } }, async () => ({ at: 'yesterday' }));
    server.get('/v1/test/offset', { config: { permission: 'public' } }, async () => ({ at: '2026-11-01T10:00:00+02:00' }));
    server.get('/v1/test/impossible-date', { config: { permission: 'public' } }, async () => ({ at: '2026-02-30T10:00:00Z' }));
    server.get('/v1/test/hour-24', { config: { permission: 'public' } }, async () => ({ at: '2026-11-01T24:00:00Z' }));
    const stamp = { type: 'object', required: ['at'], properties: { at: { type: 'string', format: 'date-time' } }, additionalProperties: false };
    const respond = (schema: unknown): Record<string, unknown> => ({ get: { responses: { '200': { content: { 'application/json': { schema } } } } } });
    const document = fixtureDocument({
      '/v1/test/ref': respond(stamp),
      '/v1/test/stamp': respond(stamp),
      '/v1/test/offset': respond(stamp),
      '/v1/test/impossible-date': respond(stamp),
      '/v1/test/hour-24': respond(stamp),
    });
    expect(await checkOperations(server, document)).toEqual([
      { route: 'GET /v1/test/stamp', problem: 'the response does not match the document' },
      { route: 'GET /v1/test/offset', problem: 'the response does not match the document' },
      { route: 'GET /v1/test/impossible-date', problem: 'the response does not match the document' },
      { route: 'GET /v1/test/hour-24', problem: 'the response does not match the document' },
    ]);
  });

  it('validates a uuid format and reports a value that is not a UUID', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    server.get('/v1/test/ref', { config: { permission: 'public' } }, async () => ({ id: '0192f000-0000-7000-8000-000000000001' }));
    server.get('/v1/test/stamp', { config: { permission: 'public' } }, async () => ({ id: 'not-a-uuid' }));
    const identifier = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } }, additionalProperties: false };
    const respond = (schema: unknown): Record<string, unknown> => ({ get: { responses: { '200': { content: { 'application/json': { schema } } } } } });
    const document = fixtureDocument({ '/v1/test/ref': respond(identifier), '/v1/test/stamp': respond(identifier) });
    expect(await checkOperations(server, document)).toEqual([{ route: 'GET /v1/test/stamp', problem: 'the response does not match the document' }]);
  });

  it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf'])('still refuses the unsupported format named %s', async (format) => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    server.get('/v1/test/ref', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    const document = fixtureDocument(referencing({ $ref: '#/components/schemas/Odd' }));
    document.components.schemas['Odd'] = { type: 'object', properties: { name: { type: 'string', format } } };
    expect(await checkOperations(server, document)).toEqual([
      { route: 'document', problem: 'the document uses a format the contract check cannot validate' },
    ]);
  });

  it('reports a response that is not JSON and a body the document does not describe', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async (_request, reply) => reply.type('text/plain').send('{"name":"x"}'));
    server.get('/v1/test/empty', { config: { permission: 'public' } }, async () => ({ unexpected: true }));
    const document = fixtureDocument({ '/v1/test/empty': { get: { responses: { '200': {} } } } });
    expect(await checkOperations(server, document)).toEqual([
      { route: 'GET /v1/test/thing', problem: 'the response is not JSON' },
      { route: 'GET /v1/test/empty', problem: 'the response has a body the document does not describe' },
    ]);
  });

  it('reports invalid JSON and a media type that only starts like JSON', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async (_request, reply) => reply.type('application/json').send('{not json'));
    server.get('/v1/test/ref', { config: { permission: 'public' } }, async (_request, reply) => reply.type('application/json-not-really').send('{"name":"x"}'));
    const document = fixtureDocument(referencing({}));
    expect(await checkOperations(server, document)).toEqual([
      { route: 'GET /v1/test/thing', problem: 'the response body is not valid JSON' },
      { route: 'GET /v1/test/ref', problem: 'the response is not JSON' },
    ]);
  });

  it('reports an undocumented explicit HEAD route, a GET documented only through HEAD, and a TRACE operation it cannot satisfy', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    server.route({ method: 'HEAD', url: '/v1/test/head-only', config: { permission: 'public' }, handler: async () => '' });
    server.get('/v1/test/get-with-head-documented', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    server.route({ method: 'TRACE', url: '/v1/test/traced', config: { permission: 'public' }, handler: async () => ({ unexpected: true }) });
    const document = fixtureDocument({
      '/v1/test/get-with-head-documented': { head: { responses: { '200': {} } } },
      '/v1/test/traced': { trace: { responses: { '200': {} } } },
    });
    expect(await checkOperations(server, document)).toEqual([
      { route: 'TRACE /v1/test/traced', problem: 'the response has a body the document does not describe' },
      { route: 'HEAD /v1/test/head-only', problem: 'the route is not in the document' },
      { route: 'GET /v1/test/get-with-head-documented', problem: 'the route is not in the document' },
    ]);
  });

  it('reports an explicit HEAD declared in the same call as a GET', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    server.route({ method: ['GET', 'HEAD'], url: '/v1/test/both', config: { permission: 'public' }, handler: async () => '' });
    const document = fixtureDocument({ '/v1/test/both': { get: { responses: { '200': {} } } } });
    expect(await checkOperations(server, document)).toEqual([
      { route: 'HEAD /v1/test/both', problem: 'the route is not in the document' },
    ]);
  });

  it('reports a path item reference instead of skipping it', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    const document = fixtureDocument({ '/v1/test/shared': { $ref: '#/paths/~1v1~1test~1thing' } });
    expect(await checkOperations(server, document)).toEqual([
      { route: '/v1/test/shared', problem: 'a path item $ref is not supported by the contract check' },
    ]);
  });

  it('reports an unknown member of a path item', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    const document = fixtureDocument({ '/v1/test/odd': { connect: { responses: {} }, 'x-note': 'fine' } });
    expect(await checkOperations(server, document)).toEqual([
      { route: '/v1/test/odd', problem: 'the path item has an unknown member connect' },
    ]);
  });

  it('reports a malformed operation', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    const document = fixtureDocument({ '/v1/test/broken': { post: { responses: 'none' } } });
    expect(await checkOperations(server, document)).toEqual([
      { route: 'POST /v1/test/broken', problem: 'the operation is malformed in the document' },
    ]);
  });

  it('finds a route that a plugin registers', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    await server.register(async (instance) => {
      instance.get('/v1/test/from-plugin', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    });
    expect(await checkOperations(server, fixtureDocument({}))).toEqual([
      { route: 'GET /v1/test/from-plugin', problem: 'the route is not in the document' },
    ]);
  });

  it('finds a plugin route even when the document has no operations at all', async () => {
    const server = await app();
    void server.register(async (instance) => {
      instance.get('/v1/test/from-plugin', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    });
    const empty = parseDocument({
      paths: { '/v1/admin/audit': committed.paths['/v1/admin/audit'], '/v1/admin/overview': committed.paths['/v1/admin/overview'], '/v1/admin/invites': committed.paths['/v1/admin/invites'], '/v1/admin/invites/{id}': committed.paths['/v1/admin/invites/{id}'], '/v1/admin/teams': committed.paths['/v1/admin/teams'], '/v1/admin/teams/{id}/members': committed.paths['/v1/admin/teams/{id}/members'], '/v1/admin/teams/{id}': committed.paths['/v1/admin/teams/{id}'], '/v1/admin/teams/{id}/members/{userId}': committed.paths['/v1/admin/teams/{id}/members/{userId}'], '/v1/admin/users': committed.paths['/v1/admin/users'], '/v1/admin/users/{id}/role': committed.paths['/v1/admin/users/{id}/role'], '/v1/admin/users/{id}/reset-password': committed.paths['/v1/admin/users/{id}/reset-password'], '/v1/admin/users/{id}/reset-mfa': committed.paths['/v1/admin/users/{id}/reset-mfa'], '/v1/admin/users/{id}/disable': committed.paths['/v1/admin/users/{id}/disable'], '/v1/admin/users/{id}/enable': committed.paths['/v1/admin/users/{id}/enable'], '/v1/admin/users/{id}/transfer-investigations': committed.paths['/v1/admin/users/{id}/transfer-investigations'], '/v1/admin/users/{id}/grants': committed.paths['/v1/admin/users/{id}/grants'], '/v1/admin/sources': committed.paths['/v1/admin/sources'], '/v1/admin/policies/limits': committed.paths['/v1/admin/policies/limits'], '/healthz': committed.paths['/healthz'], '/readyz': committed.paths['/readyz'], '/v1/auth/sign-in': committed.paths['/v1/auth/sign-in'], '/v1/me': committed.paths['/v1/me'], '/v1/admin/ai-data': committed.paths['/v1/admin/ai-data'], '/v1/admin/ai-data/connection-test': committed.paths['/v1/admin/ai-data/connection-test'], '/v1/admin/settings': committed.paths['/v1/admin/settings'], '/v1/admin/settings/{key}': committed.paths['/v1/admin/settings/{key}'], '/v1/ai/status': committed.paths['/v1/ai/status'], '/v1/evidence-packs': committed.paths['/v1/evidence-packs'], '/v1/evidence-packs/status': committed.paths['/v1/evidence-packs/status'], '/v1/investigations/{id}/evidence-packs': committed.paths['/v1/investigations/{id}/evidence-packs'], '/v1/evidence-packs/{id}': committed.paths['/v1/evidence-packs/{id}'], '/v1/evidence-packs/{id}/download': committed.paths['/v1/evidence-packs/{id}/download'], '/v1/lookup/destinations': committed.paths['/v1/lookup/destinations'], '/v1/watchlists': committed.paths['/v1/watchlists'], '/v1/assistant/turns': committed.paths['/v1/assistant/turns'], '/v1/assistant/investigations/{id}/thread': committed.paths['/v1/assistant/investigations/{id}/thread'], '/v1/assistant/investigations/{id}/thread/clear': committed.paths['/v1/assistant/investigations/{id}/thread/clear'], '/v1/me/preferences': committed.paths['/v1/me/preferences'], '/v1/sources': committed.paths['/v1/sources'], '/v1/sources/{id}/profile': committed.paths['/v1/sources/{id}/profile'], '/v1/sources/{id}/test': committed.paths['/v1/sources/{id}/test'] },
      components: {
        schemas: {
          ErrorResponse: committed.components.schemas['ErrorResponse'],
          HealthResponse: committed.components.schemas['HealthResponse'],
          MeResponse: committed.components.schemas['MeResponse'],
        SignInFacts: committed.components.schemas['SignInFacts'],
          PreferencesResponse: committed.components.schemas['PreferencesResponse'],
          PreferencesWriteRequest: committed.components.schemas['PreferencesWriteRequest'],
          AiStatusResponse: committed.components.schemas['AiStatusResponse'],
          EvidencePackStatus: committed.components.schemas['EvidencePackStatus'],
          LookupDestinationsResponse: committed.components.schemas['LookupDestinationsResponse'],
        WatchlistsResponse: committed.components.schemas['WatchlistsResponse'],
          ReadyResponse: committed.components.schemas['ReadyResponse'],
          AdminLimitsResponse: committed.components.schemas['AdminLimitsResponse'],
          SourcesResponse: committed.components.schemas['SourcesResponse'],
          SourceProfile: committed.components.schemas['SourceProfile'],
          SourceTestReport: committed.components.schemas['SourceTestReport'],
        },
      },
    });
    expect(await checkOperations(server, empty)).toEqual([
      { route: 'GET /v1/test/from-plugin', problem: 'the route is not in the document' },
    ]);
  });

  it('checks an explicitly documented HEAD or OPTIONS operation', async () => {
    const server = await app();
    server.get('/v1/test/thing', { config: { permission: 'public' } }, async () => ({ name: 'x' }));
    server.options('/v1/test/preflight', { config: { permission: 'public' } }, async () => ({ unexpected: true }));
    const document = fixtureDocument({ '/v1/test/preflight': { options: { responses: { '200': {} } } } });
    expect(await checkOperations(server, document)).toEqual([
      { route: 'OPTIONS /v1/test/preflight', problem: 'the response has a body the document does not describe' },
    ]);
  });

  it('reports an error body that is valid in shape but has the wrong status or the wrong trace ID', async () => {
    const server = await app();
    server.get('/v1/test/wrong-status', { config: { permission: 'public' } }, async (_request, reply) =>
      reply.code(500).header('x-trace-id', 'tr-1').send({ error: { code: 'NOT_FOUND', message: 'Not found.', retryable: false, traceId: 'tr-1' } }),
    );
    server.get('/v1/test/wrong-trace', { config: { permission: 'public' } }, async (_request, reply) =>
      reply.code(404).header('x-trace-id', 'tr-2').send({ error: { code: 'NOT_FOUND', message: 'Not found.', retryable: false, traceId: 'tr-1' } }),
    );
    expect(
      await checkErrorResponses(server, fixtureDocument({}), [
        { method: 'GET', url: '/v1/test/wrong-status' },
        { method: 'GET', url: '/v1/test/wrong-trace' },
      ]),
    ).toEqual([
      { route: 'GET /v1/test/wrong-status', problem: 'the status does not match the code' },
      { route: 'GET /v1/test/wrong-trace', problem: 'the traceId is not the X-Trace-Id header' },
    ]);
  });

  it('reports an error response that is not served as JSON', async () => {
    const server = await app();
    server.get('/v1/test/text-error', { config: { permission: 'public' } }, async (_request, reply) =>
      reply.code(404).type('text/plain').header('x-trace-id', 'tr-1').send(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found.', retryable: false, traceId: 'tr-1' } })),
    );
    expect(await checkErrorResponses(server, fixtureDocument({}), [{ method: 'GET', url: '/v1/test/text-error' }])).toEqual([
      { route: 'GET /v1/test/text-error', problem: 'the error response does not match ErrorResponse' },
    ]);
  });

  it('reports an error body with a message or details that the code does not allow', async () => {
    const server = await app();
    server.get('/v1/test/leaky', { config: { permission: 'public' } }, async (_request, reply) =>
      reply.code(403).header('x-trace-id', 'tr-1').send({ error: { code: 'ACCESS_DENIED', message: 'MATCH (n) RETURN n', retryable: false, traceId: 'tr-1' } }),
    );
    server.get('/v1/test/foreign-details', { config: { permission: 'public' } }, async (_request, reply) =>
      reply.code(403).header('x-trace-id', 'tr-1').send({
        error: { code: 'ACCESS_DENIED', message: 'You do not have access to this.', retryable: false, traceId: 'tr-1', details: { maxPage: 50 } },
      }),
    );
    const failures = await checkErrorResponses(server, fixtureDocument({}), [
      { method: 'GET', url: '/v1/test/leaky' },
      { method: 'GET', url: '/v1/test/foreign-details' },
    ]);
    expect(failures.map((failure) => failure.route)).toEqual(['GET /v1/test/leaky', 'GET /v1/test/foreign-details']);
  });
});

describe('the running API against the committed openapi.json', () => {
  const productionCases: readonly ErrorCase[] = [
    { method: 'GET', url: '/v1/anything' },
    { method: 'GET', url: '/v1/entities/ACC-12345/%zz' },
    { method: 'GET', url: '/v1/entities/nope/node_a/A-1' },
    { method: 'GET', url: '/v1/entities/demo/node_a/A-1?limit=1' },
    { method: 'GET', url: '/v1/entities/demo/not_a_type/A-1' },
    { method: 'GET', url: '/v1/entities/demo/node_a/%zz' },
    { method: 'GET', url: '/v1/edges/ab+c' },
    { method: 'GET', url: `/v1/edges/${'a'.repeat(2049)}` },
    { method: 'GET', url: '/v1/edges/e30?limit=1' },
    { method: 'GET', url: '/v1/source-links/ab+c' },
    { method: 'GET', url: `/v1/source-links/${'a'.repeat(2049)}` },
    { method: 'GET', url: '/v1/source-links/e30?limit=1' },
    { method: 'POST', url: '/v1/investigations', payload: '{}', headers: { 'content-type': 'application/json' } },
    { method: 'POST', url: '/v1/investigations', payload: JSON.stringify({ sourceId: 'demo', entity: { sourceId: 'other', entityType: 'node_a', stableId: 'A-1' } }), headers: { 'content-type': 'application/json' } },
    { method: 'POST', url: '/v1/investigations', payload: 'x', headers: { 'content-type': 'application/x-unsupported' } },
    { method: 'GET', url: '/v1/investigations/not-a-uuid' },
    { method: 'PUT', url: '/v1/investigations/not-a-uuid/draft', payload: '{}', headers: { 'content-type': 'application/json' } },
    { method: 'PUT', url: '/v1/investigations/0192f000-0000-7000-8000-000000000001/draft', payload: '{}', headers: { 'content-type': 'application/json', 'if-match': '"1"' } },
    { method: 'PUT', url: '/v1/investigations/not-a-uuid', payload: JSON.stringify({ title: 'T', expectedVersion: 1 }), headers: { 'content-type': 'application/json' } },
    { method: 'PUT', url: '/v1/investigations/0192f000-0000-7000-8000-000000000001', payload: '{}', headers: { 'content-type': 'application/json' } },
    { method: 'POST', url: '/v1/investigations/not-a-uuid/status', payload: JSON.stringify({ status: 'closed', expectedVersion: 1 }), headers: { 'content-type': 'application/json' } },
    { method: 'POST', url: '/v1/investigations/0192f000-0000-7000-8000-000000000001/status', payload: '{}', headers: { 'content-type': 'application/json' } },
    { method: 'DELETE', url: '/v1/investigations/not-a-uuid', headers: { 'if-match': '"1"' } },
    { method: 'DELETE', url: '/v1/investigations/0192f000-0000-7000-8000-000000000001' },
    { method: 'POST', url: '/v1/investigations/not-a-uuid/restore', payload: JSON.stringify({ expectedVersion: 1 }), headers: { 'content-type': 'application/json' } },
    { method: 'POST', url: '/v1/investigations/0192f000-0000-7000-8000-000000000001/restore', payload: '{}', headers: { 'content-type': 'application/json' } },
    { method: 'POST', url: '/v1/investigations/0192f000-0000-7000-8000-000000000001/views/0192f000-0000-7000-8000-000000000002/delete', payload: '{}', headers: { 'content-type': 'application/json' } },
    { method: 'POST', url: '/v1/investigations/not-a-uuid/views/not-a-uuid/delete', payload: '{}', headers: { 'content-type': 'application/json', 'if-match': '"1"' } },
    { method: 'POST', url: '/v1/investigations/not-a-uuid/views', payload: '{}', headers: { 'content-type': 'application/json' } },
    { method: 'POST', url: '/v1/investigations/0192f000-0000-7000-8000-000000000001/views', payload: '{}', headers: { 'content-type': 'application/json', 'if-match': '"1"' } },
    { method: 'GET', url: '/v1/investigations/0192f000-0000-7000-8000-000000000001?x=1' },
    { method: 'GET', url: '/v1/sources/nope/profile' },
    { method: 'GET', url: '/v1/sources/%ZZ/profile' },
    { method: 'GET', url: '/v1/sources/demo/profile?limit=1' },
    { method: 'POST', url: '/v1/sources/nope/test' },
    { method: 'POST', url: '/v1/sources/demo/test?limit=1' },
    { method: 'POST', url: '/v1/sources/demo/test', payload: '{}', headers: { 'content-type': 'application/json' } },
    { method: 'POST', url: '/v1/anything', payload: '{}', headers: { 'content-type': 'application/json' } },
    { raw: 'GARBAGE\r\n\r\n' },
    { raw: 'POST /v1/anything HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ntransfer-encoding: chunked\r\n\r\nZZ\r\n' },
  ];

  it('matches for the operations it documents and for the errors it produces', async () => {
    const document = loadCommittedDocument();
    expect(await checkContract(await productionApp(), document, productionCases)).toEqual([]);
  });

  it('matches for every error case of the error model, including thrown errors and framework failures', async () => {
    const server = await app();
    registerErrorRoutes(server);
    const cases: readonly ErrorCase[] = [
      { method: 'GET', url: '/v1/test/denied' },
      { method: 'GET', url: '/v1/test/leaky-app-error' },
      { method: 'GET', url: '/v1/test/leaky-error' },
      { method: 'GET', url: `/v1/test/details?code=RATE_LIMITED&details=${encodeURIComponent('{"retryAfterMs":2000}')}` },
      { method: 'GET', url: `/v1/test/details?code=QUERY_BUDGET_EXCEEDED&details=${encodeURIComponent('{"maxPage":50}')}` },
      { method: 'GET', url: `/v1/test/details?code=QUERY_BUDGET_EXCEEDED&details=${encodeURIComponent('{"maxPage":"50","query":"MATCH (n)"}')}` },
      { method: 'GET', url: `/v1/test/details?code=RATE_LIMITED&details=${encodeURIComponent('{"unknown":1}')}` },
      { method: 'POST', url: '/v1/test/echo', payload: '{"a":', headers: { 'content-type': 'application/json' } },
      { method: 'POST', url: '/v1/test/echo', payload: 'x', headers: { 'content-type': 'application/x-unsupported' } },
      { method: 'GET', url: '/v1/test/%zz' },
      ...productionCases,
    ];
    expect(await checkErrorResponses(server, loadCommittedDocument(), cases)).toEqual([]);
  });
});

describe('the request rate in the committed openapi.json', () => {
  const counted = [
    '/v1/entities/{sourceId}/{entityType}/{stableId}',
    '/v1/entities/lookup',
    '/v1/edges/{ref}',
    '/v1/source-links/{ref}',
    '/v1/search/entities',
    '/v1/search/entities/more',
    '/v1/graph/preview-expansion',
    '/v1/graph/coverage',
    '/v1/graph/expand',
    '/v1/graph/paths',
    '/v1/investigations',
    '/v1/sources/{id}/test',
  ];

  it('documents a 429 with a Retry-After header on each of the nine routes that count', () => {
    const document = loadCommittedDocument();
    for (const path of counted) {
      const item = document.paths[path] as Record<string, { responses: Record<string, { headers?: Record<string, unknown> }> }>;
      const operation = path === '/v1/investigations' ? item['post'] : (item['get'] ?? item['post']);
      expect(operation?.responses['429']?.headers, path).toHaveProperty('Retry-After');
    }
  });

  it('answers a real refusal that matches ErrorResponse, with the status of the code and a Retry-After in whole seconds', async () => {
    const mapping = parseMapping(fileOf(baseSource({ id: 'demo', budgets: { requests_per_minute: 1 } })), 'neburyx.yaml');
    const executor = new TestExecutor(() => Promise.resolve(entityRows(plainNode(['NodeA'], { id: 'A-1' }))));
    const server = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, sourceTester: fakeSourceTester(mapping).tester, gate: testSourceGate(mapping, { executor }).gate });
    await server.inject({ method: 'GET', url: '/v1/entities/demo/node_a/A-1' });
    const refused = await server.inject({ method: 'GET', url: '/v1/entities/demo/node_a/A-1' });
    expect(refused.statusCode).toBe(429);
    expect(refused.headers['retry-after']).toMatch(/^[1-9]\d*$/);
    const cases: readonly ErrorCase[] = [{ method: 'GET', url: '/v1/entities/demo/node_a/A-1' }];
    expect(await checkErrorResponses(server, loadCommittedDocument(), cases)).toEqual([]);
  });
});
