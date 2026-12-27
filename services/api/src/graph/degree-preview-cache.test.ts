import { rmSync } from 'node:fs';
import { communityDecision, coverageResponseSchema, errorResponseSchema } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { ExecuteOutcome } from '../gate/executor.js';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, AuditSink, PolicyProvider, Principal, Seams } from '../seams/seams.js';
import { createUsabilityRecord, type VerdictCheck } from '../source-test/usability.js';
import { memoryAppStore } from '../testing/app-store.js';
import { LOCAL_PRINCIPAL, TestExecutor } from '../testing/gate.js';
import { mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { withOnlineIndexes } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const mapping = mappingOf(sourceWith('alpha'));
const loneMapping = mappingOf(sourceWith('alpha', { relationships: [{ type: 'KNOWS', from: 'person', to: 'person' }] }));
const REACHED = { product: 'Neo4j Kernel', version: '5.26.32', edition: 'community' };
const CHECK: VerdictCheck = { sourceId: 'alpha', checkedAt: '2026-11-02T10:00:00.000Z', server: REACHED, mappingChecks: { status: 'pass', findings: [] }, degreeChecks: { status: 'not-run', foundOn: null, types: [], warnings: [] } };
const body = (mask = false) => ({ sourceId: 'alpha', ref: { entityType: 'person', stableId: 'P-1' }, mask });

async function started(options: { readonly storeDown?: () => boolean; readonly deny?: () => boolean; readonly onRead?: (record: ReturnType<typeof createUsabilityRecord>) => unknown; readonly entries?: number } = {}) {
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const record = createUsabilityRecord();
  record.observe(CHECK);
  const events: AuditEvent[] = [];
  const defaults = communitySeams();
  let admissions = 0;
  const seams: Pick<Seams, 'policy' | 'coordinator' | 'audit' | 'readAudit'> = {
    policy: { ...defaults.policy, authorizeSource: (request) => (options.deny?.() === true ? Promise.resolve({ allowed: false, reason: 'no' }) : defaults.policy.authorizeSource(request)) },
    coordinator: { acquireRead: (request) => ((admissions += 1), defaults.coordinator.acquireRead(request)) },
    audit: { record: (event) => (events.push(event), Promise.resolve()) },
    readAudit: { record: (event) => (options.storeDown?.() === true ? Promise.reject(new Error('down')) : (events.push(event), Promise.resolve())) },
  };
  const executor = new TestExecutor(
    withOnlineIndexes(source, async (): Promise<ExecuteOutcome> => {
      await options.onRead?.(record);
      return { status: 'rows', rows: [{ c0: 1, c1: 2, c2: 3 }] };
    }),
  );
  const parts = testSourceGate(mapping, { executor, seams });
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: parts.gate, seams, degreeVerdicts: record, ...(options.entries === undefined ? {} : { degreeCache: { maxEntries: options.entries } }) });
  const reads = () => executor.calls.filter((call) => call.templateId.startsWith('degree-preview')).length;
  const previews = () => events.filter((event) => event.action === 'entity.degree_preview');
  return { app, record, reads, previews, executor, admissions: () => admissions };
}

const post = (app: Awaited<ReturnType<typeof started>>['app'], payload: object) => app.inject({ method: 'POST', url: '/v1/graph/preview-expansion', payload });

describe('the degree preview cache in the endpoint', () => {
  it('takes one read slot for each read of a preview it reads, and none for a preview it answers from the cache', async () => {
    const { app, executor, admissions } = await started();
    expect((await post(app, body())).statusCode).toBe(200);
    expect(admissions()).toBe(executor.calls.length);
    expect(executor.calls.filter((call) => call.templateId.startsWith('degree-preview'))).toHaveLength(1);
    const before = admissions();
    expect((await post(app, body())).statusCode).toBe(200);
    expect(admissions()).toBe(before);
    await app.close();
  });

  it('answers the same request again without reading the source, and says the same', async () => {
    const { app, reads } = await started();
    const first = await post(app, body());
    const second = await post(app, body());
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(first.json());
    expect(reads()).toBe(1);
    await app.close();
  });

  it('answers the preview of a node whose entity type has no mapped relationship from the cache the second time', async () => {
    const [source] = mapping.sources;
    if (source === undefined) throw new Error('the mapping has no source');
    const record = createUsabilityRecord();
    record.observe(CHECK);
    const loads: string[] = [];
    const executor = new TestExecutor(
      withOnlineIndexes(source, (call): Promise<ExecuteOutcome> => {
        loads.push(call.templateId);
        return Promise.resolve({ status: 'rows', rows: [{ n: { $type: 'node', elementId: '4:fixture:1', labels: ['Order Line'], properties: { id: 'L-1' } } }] });
      }),
    );
    const events: AuditEvent[] = [];
    const defaults = communitySeams();
    const seams: Pick<Seams, 'policy' | 'coordinator' | 'audit' | 'readAudit'> = { policy: defaults.policy, coordinator: defaults.coordinator, audit: { record: (event) => (events.push(event), Promise.resolve()) }, readAudit: { record: (event) => (events.push(event), Promise.resolve()) } };
    const parts = testSourceGate(loneMapping, { executor, seams });
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping: loneMapping, gate: parts.gate, seams, degreeVerdicts: record });
    const request = { sourceId: 'alpha', ref: { entityType: 'order_line', stableId: 'L-1' } };
    expect((await post(app, request)).statusCode).toBe(200);
    expect((await post(app, request)).statusCode).toBe(200);
    expect(loads.filter((id) => id === 'entity-load')).toHaveLength(1);
    expect(events.filter((event) => event.action !== 'source.schema_indexes').map((event) => `${event.action} ${event.result}`)).toEqual(['entity.load success', 'entity.load success']);
    await app.close();
  });

  it('reads again for the other mask setting and keeps both answers', async () => {
    const { app, reads } = await started();
    await post(app, body(true));
    await post(app, body(false));
    expect(reads()).toBe(2);
    await post(app, body(true));
    await post(app, body(false));
    expect(reads()).toBe(2);
    await app.close();
  });

  it('refuses a cached answer, and returns no figures, when the event of the hit cannot be stored, and serves it again once the store takes it', async () => {
    let down = false;
    const { app, reads, previews } = await started({ storeDown: () => down });
    expect((await post(app, body())).statusCode).toBe(200);
    down = true;
    const refused = await post(app, body());
    expect(refused.statusCode).toBe(503);
    expect(refused.json().error.code).toBe('AUDIT_UNAVAILABLE');
    expect(refused.body).not.toContain('total');
    down = false;
    expect((await post(app, body())).statusCode).toBe(200);
    expect(reads()).toBe(1);
    expect(previews()).toHaveLength(2);
    await app.close();
  });

  it('records one event for a miss and one for a hit', async () => {
    const { app, previews } = await started();
    await post(app, body());
    await post(app, body());
    expect(previews().map((event) => event.result)).toEqual(['success', 'success']);
    await app.close();
  });

  it('answers NOT_FOUND from a cached answer once the person may no longer read the source, and audits the denial', async () => {
    let denied = false;
    const { app, reads, previews } = await started({ deny: () => denied });
    await post(app, body());
    denied = true;
    const response = await post(app, body());
    expect(response.statusCode).toBe(404);
    expect(reads()).toBe(1);
    expect(previews().map((event) => event.result)).toEqual(['success', 'denied']);
    await app.close();
  });

  it('serves a cached answer after a newer mapping check failed for a type that is not the node\'s, with the degree verdict unchanged', async () => {
    const { app, record, reads, previews } = await started();
    const first = await post(app, body());
    record.observe({ ...CHECK, checkedAt: '2026-11-02T10:00:10.000Z', mappingChecks: { status: 'fail', findings: [{ severity: 'fail', check: 'label', message: 'Entity type "order_line" (label "Order Line"): no node carries the label' }] } });
    const response = await post(app, body());
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(first.json());
    expect(reads()).toBe(1);
    expect(previews().map((event) => event.result)).toEqual(['success', 'success']);
    await app.close();
  });

  it('reads the source again, through the guard, while the source has a failing check, when the answer is not cached', async () => {
    const { app, record, reads } = await started();
    record.observe({ ...CHECK, checkedAt: '2026-11-02T10:00:10.000Z', mappingChecks: { status: 'fail', findings: [{ severity: 'fail', check: 'label', message: 'x' }] } });
    expect((await post(app, body())).statusCode).toBe(200);
    expect(reads()).toBe(1);
    await app.close();
  });

  it('reads again after a newer check changed the degree verdict', async () => {
    const { app, record, reads } = await started();
    await post(app, body());
    record.observe({ ...CHECK, checkedAt: '2026-11-02T10:00:10.000Z', degreeChecks: { status: 'pass', foundOn: 'x', types: [{ entityType: 'person', result: 'cheap', basis: 'degree-operator', relationshipTypes: ['KNOWS', 'HAS LINE'] }], warnings: [] } });
    await post(app, body());
    expect(reads(), 'reads once a newer check changed the degree verdict').toBe(2);
    await app.close();
  });

  it('returns but does not keep an answer read while a newer verdict arrived', async () => {
    const other = { ...body(), ref: { entityType: 'person', stableId: 'P-2' } };
    let meanwhile: ((record: ReturnType<typeof createUsabilityRecord>) => Promise<unknown>) | undefined;
    const { app, reads } = await started({
      entries: 1,
      onRead: (record) => {
        const run = meanwhile;
        meanwhile = undefined;
        return run?.(record);
      },
    });
    meanwhile = (record) => {
      record.observe({ ...CHECK, checkedAt: '2026-11-02T10:00:10.000Z', degreeChecks: { status: 'pass', foundOn: 'x', types: [{ entityType: 'person', result: 'cheap', basis: 'degree-operator', relationshipTypes: ['KNOWS', 'HAS LINE'] }], warnings: [] } });
      return post(app, other);
    };
    expect((await post(app, body())).statusCode).toBe(200);
    await post(app, other);
    expect(reads(), 'the answer kept under the newer verdict was not pushed out by the late one').toBe(2);
    await post(app, body());
    await post(app, body());
    expect(reads()).toBe(3);
    await app.close();
  });

  it('keeps nothing for a read that failed', async () => {
    const [source] = mapping.sources;
    if (source === undefined) throw new Error('no source');
    const record = createUsabilityRecord();
    record.observe(CHECK);
    let fail = true;
    const executor = new TestExecutor(withOnlineIndexes(source, () => Promise.resolve<ExecuteOutcome>(fail ? { status: 'timeout' } : { status: 'rows', rows: [{ c0: 1, c1: 2, c2: 3 }] })));
    const parts = testSourceGate(mapping, { executor });
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: parts.gate, degreeVerdicts: record });
    expect((await post(app, body())).statusCode).toBe(504);
    fail = false;
    expect((await post(app, body())).statusCode).toBe(200);
    expect(executor.calls.filter((call) => call.templateId.startsWith('degree-preview'))).toHaveLength(2);
    await app.close();
  });
});

describe('a cached preview and the decision it was read under', () => {
  const UNCOUNTED = { notRetrieved: { quality: 'unknown', scope: 'not yet retrieved' }, uncounted: 1 };
  type Grants = NonNullable<Principal['grants']>;
  const grant = (viewSensitive: boolean): Grants => [{ sourceId: 'alpha', viewSensitive }];
  const personOf = (over: Partial<Principal> = {}): Principal => ({ ...LOCAL_PRINCIPAL, role: 'administrator', grantsVersion: 1, grants: grant(true), ...over });

  /** One count for each column the statement returns, which are fewer for a person a type is hidden from. */
  const countsAskedFor = (cypher: string) => Object.fromEntries([...cypher.matchAll(/AS (c\d+)/g)].map(([, name], index) => [String(name), index + 1]));

  async function underRoles(options: { readonly policy?: PolicyProvider; readonly declaredTypesOf?: DeclaredTypesOf; readonly audit?: AuditSink } = {}) {
    const [source] = mapping.sources;
    if (source === undefined) throw new Error('the mapping has no source');
    const record = createUsabilityRecord();
    record.observe(CHECK);
    const who = { person: personOf() };
    const seams: Seams = { ...communitySeams(), ...(options.audit === undefined ? {} : { audit: options.audit, readAudit: options.audit }), policy: options.policy ?? createRolePolicy(), principals: { resolve: () => Promise.resolve(who.person) } };
    const executor = new TestExecutor(withOnlineIndexes(source, (call): Promise<ExecuteOutcome> => Promise.resolve({ status: 'rows', rows: [countsAskedFor(call.cypher)] })));
    const parts = testSourceGate(mapping, { executor, seams, declaredTypesOf: options.declaredTypesOf });
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: parts.gate, seams, degreeVerdicts: record, declaredTypesOf: options.declaredTypesOf });
    const reads = () => executor.calls.filter((call) => call.templateId.startsWith('degree-preview')).length;
    const preview = async () => (await post(app, body())).statusCode;
    const coverage = () => app.inject({ method: 'POST', url: '/v1/graph/coverage', payload: { sourceId: 'alpha', entities: [{ ref: { sourceId: 'alpha', ...body().ref }, loadedRelationships: 0, loadedQuality: 'exact' }], mask: false } });
    const uncounted = async () => (await coverage()).json<{ uncounted: number }>().uncounted;
    return { app, who, reads, preview, coverage, uncounted };
  }

  it('is neither served to nor counted for another person with the same role and grants', async () => {
    const { app, who, reads, preview, uncounted } = await underRoles();
    expect(await preview()).toBe(200);
    who.person = personOf({ id: '0192f000-0000-7000-8000-0000000000b0' });
    expect(await uncounted(), 'what is left uncounted for the other person').toBe(1);
    expect(await preview()).toBe(200);
    expect(reads()).toBe(2);
    await app.close();
  });

  it.each([
    ['the role changed', personOf({ role: 'investigator' })],
    ['a grant changed', personOf({ grantsVersion: 2 })],
    ['the sensitive-properties grant of the source was taken away', personOf({ role: 'investigator', grantsVersion: 2, grants: grant(false) })],
  ])('is not counted by coverage, nor served again, once %s', async (_name, after) => {
    const { app, who, reads, preview, uncounted } = await underRoles();
    expect(await preview()).toBe(200);
    expect(await uncounted()).toBe(0);
    who.person = after;
    expect(await uncounted()).toBe(1);
    expect(await preview()).toBe(200);
    expect(reads()).toBe(2);
    expect(await uncounted()).toBe(0);
    await app.close();
  });

  it('is not served to another person with less access', async () => {
    const { app, who, reads, preview } = await underRoles();
    expect(await preview()).toBe(200);
    who.person = personOf({ id: '0192f000-0000-7000-8000-0000000000b0', role: 'investigator', grants: grant(false) });
    expect(await preview()).toBe(200);
    expect(reads()).toBe(2);
    await app.close();
  });

  it('is neither served nor counted, and nothing is read, once the grant on the source is removed', async () => {
    const { app, who, reads, preview, coverage } = await underRoles();
    expect(await preview()).toBe(200);
    who.person = personOf({ role: 'investigator', grantsVersion: 2, grants: [] });
    expect(await preview()).toBe(404);
    expect((await coverage()).statusCode).toBe(404);
    expect(reads()).toBe(1);
    await app.close();
  });

  it('is neither stored nor served while the decision restricts a type, which only a test policy does', async () => {
    const roles = createRolePolicy();
    const restricted: PolicyProvider = {
      ...roles,
      decideSource: async (asked) => {
        const decision = (await roles.decideSource?.(asked)) ?? communityDecision();
        return decision.allowed ? { ...decision, restrictedRelationshipTypes: ['KNOWS'] } : decision;
      },
    };
    const { app, reads, preview, coverage } = await underRoles({ policy: restricted, declaredTypesOf: () => ({ entityTypes: new Set(), relationshipTypes: new Set(['KNOWS']) }) });
    expect(await preview()).toBe(200);
    expect(await preview()).toBe(200);
    expect(reads()).toBe(2);
    expect((await coverage()).json()).toEqual(UNCOUNTED);
    await app.close();
  });

  it('serves no kept answer to a view that restricts a type, even when the next decision the request asks for does not: the request is refused as changed, with no read', async () => {
    const roles = createRolePolicy();
    let restrictIn = 0;
    const changing: PolicyProvider = {
      ...roles,
      decideSource: async (asked) => {
        const decision = (await roles.decideSource?.(asked)) ?? communityDecision();
        const restrict = restrictIn === 1 && decision.allowed;
        restrictIn -= 1;
        return restrict ? { ...decision, restrictedRelationshipTypes: ['KNOWS'] } : decision;
      },
    };
    const { app, reads, preview } = await underRoles({ policy: changing, declaredTypesOf: () => ({ entityTypes: new Set(), relationshipTypes: new Set(['KNOWS']) }) });
    expect(await preview()).toBe(200);
    expect(await preview()).toBe(200);
    expect(reads()).toBe(1);
    // the request's first decision is the masking floor's, which shows nothing; the second is the one the preview is planned under
    restrictIn = 2;
    expect(await preview()).toBe(409);
    expect(reads()).toBe(1);
    await app.close();
  });

  /** The role policy, but for the view's decision of the next request after `restrict()`, which hides a relationship type: the request's first decision for the source is the masking floor's. */
  function changingOnce() {
    const roles = createRolePolicy();
    let restrictIn = 0;
    const policy: PolicyProvider = {
      ...roles,
      decideSource: async (asked) => {
        const decision = (await roles.decideSource?.(asked)) ?? communityDecision();
        const restrict = restrictIn === 1 && decision.allowed;
        restrictIn -= 1;
        return restrict ? { ...decision, restrictedRelationshipTypes: ['KNOWS'] } : decision;
      },
    };
    return { policy, restrict: () => void (restrictIn = 2) };
  }
  const HIDDEN_KNOWS: DeclaredTypesOf = () => ({ entityTypes: new Set(), relationshipTypes: new Set(['KNOWS']) });

  it('counts nothing from a preview kept before the restriction, and reads nothing, even when the next decision the request asks for is unrestricted', async () => {
    const { policy, restrict } = changingOnce();
    const { app, reads, preview, coverage } = await underRoles({ policy, declaredTypesOf: HIDDEN_KNOWS });
    expect(await preview()).toBe(200);
    expect(coverageResponseSchema.parse((await coverage()).json()).uncounted).toBe(0);
    restrict();
    expect((await coverage()).json()).toEqual(UNCOUNTED);
    expect(reads()).toBe(1);
    await app.close();
  });

  it('refuses the unknown answer too when its audit event cannot be stored', async () => {
    const { policy, restrict } = changingOnce();
    let down = false;
    const audit: AuditSink = { record: () => (down ? Promise.reject(new Error('the store is down')) : Promise.resolve()) };
    const { app, coverage } = await underRoles({ policy, declaredTypesOf: HIDDEN_KNOWS, audit });
    restrict();
    down = true;
    const response = await coverage();
    expect([response.statusCode, errorResponseSchema.parse(response.json()).error.code]).toEqual([503, 'AUDIT_UNAVAILABLE']);
    await app.close();
  });
});
