import { rmSync } from 'node:fs';
import { communityDecision, patternRunResponseSchema, type PrincipalResolver } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { redactItems } from '../gate/redact/index.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, PolicyProvider, Principal, Seams } from '../seams/seams.js';
import { versionedPolicy } from '../testing/versioned-policy.js';
import { DERIVED_RULE, hidingRedact } from '../testing/derived-fixtures.js';
import { memoryAppStore } from '../testing/app-store.js';
import { maskingPolicy } from '../testing/masking-policy.js';
import { LOCAL_PRINCIPAL, TestExecutor } from '../testing/gate.js';
import { linkedMappingOf } from '../testing/linked-entities-fixtures.js';
import { PATTERN_ENTITIES, PATTERN_RELATIONSHIPS, noMatchRow, oneStepRow, patternMappingOf, plainMaker, plainRel } from '../testing/pattern-fixtures.js';
import { idsOf } from '../testing/export-rig.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { ruleDigestForTest } from '../testing/hidden-types-fixtures.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

interface Options {
  readonly mapping?: ReturnType<typeof patternMappingOf>;
  readonly rows?: readonly Record<string, unknown>[];
  readonly answer?: (call: ExecuteCall) => Promise<ExecuteOutcome>;
  readonly deny?: boolean;
  readonly authorize?: () => boolean;
  readonly grantsVersion?: () => number;
  /** The store of another start of the application, so a key sent to this one finds what that one kept. */
  readonly store?: ReturnType<typeof memoryAppStore>;
  readonly audit?: Seams['audit'];
  /** Where the events of the reads go: the durable store, which a read waits for. */
  readonly readAudit?: Seams['readAudit'];
  /** The stable ID of an entity the gate removes from what a read returned. */
  readonly hide?: string;
  /** Who the application says the person is, decided on by the role policy. */
  readonly principals?: PrincipalResolver;
  /** A policy in place of every other one. */
  readonly policy?: PolicyProvider;
}

async function started(options: Options = {}) {
  const mapping = options.mapping ?? patternMappingOf();
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const base = options.answer ?? ((call: ExecuteCall): Promise<ExecuteOutcome> => Promise.resolve({ status: 'rows', rows: call.templateId === 'pattern-count' ? [{ matches: 1, bounded: false, stopListed: false, supernodes: 0 }] : (options.rows ?? []) }));
  const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(source)), base));
  const defaults = communitySeams();
  const policy: Seams['policy'] = options.policy !== undefined ? options.policy : options.principals !== undefined ? createRolePolicy() : options.grantsVersion !== undefined ? versionedPolicy(options.grantsVersion) : options.deny === true ? { authorizeSource: () => Promise.resolve({ allowed: false, reason: 'no' }) } : options.authorize === undefined ? defaults.policy : { authorizeSource: () => Promise.resolve(options.authorize?.() === true ? { allowed: true } : { allowed: false, reason: 'withdrawn' }) };
  const audit = options.audit ?? defaults.audit;
  const readAudit = options.readAudit ?? audit;
  const seams = { ...defaults, policy, audit, readAudit, ...(options.principals === undefined ? {} : { principals: options.principals }) };
  const parts = testSourceGate(mapping, { executor, seams: { policy, coordinator: defaults.coordinator, audit, readAudit }, ...(options.hide === undefined ? {} : { redact: hidingRedact(options.hide, redactItems) }) });
  const store = options.store ?? memoryAppStore();
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, gate: parts.gate, seams, templateRunClock: () => new Date('2026-03-10T12:00:00.000Z') });
  return { app, executor, store };
}

/** An answer that serves the probe's count too, so the test only scripts the run. */
const withCount = (answer: (call: ExecuteCall) => Promise<ExecuteOutcome>) => (call: ExecuteCall): Promise<ExecuteOutcome> => (call.templateId === 'pattern-count' ? Promise.resolve({ status: 'rows', rows: [{ matches: 1, bounded: false, stopListed: false, supernodes: 0 }] }) : answer(call));

type Started = Awaited<ReturnType<typeof started>>;
const KEY = 'a-key-of-sixteen-characters';
const post = (app: Started['app'], body: unknown, key: string | null = KEY, url = '/v1/patterns/run') => app.inject({ method: 'POST', url, payload: body as object, headers: key === null ? {} : { 'idempotency-key': key } });
const step = (over: Record<string, unknown> = {}) => ({ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'maker', ...over });
const request = (over: Record<string, unknown> = {}) => ({ sourceId: 'demo', definition: { anchorType: 'maker', steps: [step()] }, anchor: { entityType: 'maker', stableId: 'W-1' }, ...over });
const reads = (executor: TestExecutor) => executor.calls.filter((call) => call.templateId === 'pattern');
const codeOf = (response: { json(): unknown }): unknown => (response.json() as { error?: { code?: unknown } }).error?.code;

describe('POST /v1/patterns/run', () => {
  it('answers the matches with the path of each, the count with its scope, the nodes and the notices, parsed by the contract', async () => {
    const { app, executor } = await started({ rows: [oneStepRow('W-1', 'W-2'), oneStepRow('W-1', 'W-3')] });
    const response = await post(app, request());
    expect(response.statusCode).toBe(200);
    const body = patternRunResponseSchema.parse(response.json());
    if (body.status !== 'ok') throw new Error('not ok');
    expect(body.count).toEqual({ value: 2, quality: 'exact', scope: 'template:pattern' });
    expect(body.matches.map((entry) => entry.match.stableId)).toEqual(['W-2', 'W-3']);
    expect(body.matches[0]?.relationships[0]).toMatchObject({ relationshipType: 'LINKS', stableId: 'W-1>W-2' });
    expect(reads(executor)).toHaveLength(1);
    await app.close();
  });

  it('reads the run through the gate in a read call with the values as parameters and no value in the statement', async () => {
    const { app, executor } = await started({ rows: [noMatchRow('W-1')] });
    await post(app, request({ definition: { anchorType: 'maker', steps: [step({ conditions: [{ on: 'neighbor', property: 'region', op: 'eq', value: { kind: 'text', value: 'north-zz' } }], window: { days: 3 } })] } }));
    const [call] = reads(executor);
    expect(call).toMatchObject({ accessMode: 'READ' });
    expect(call?.cypher).not.toContain('north-zz');
    expect(call?.cypher).not.toContain('W-1');
    expect(JSON.stringify(call?.parameters)).toContain('north-zz');
    await app.close();
  });

  it.each([
    ['a body that is not the envelope', { sourceId: 'demo' }],
    ['an extra key', { ...request(), params: {} }],
    ['an anchor of another type than the definition starts from', request({ anchor: { entityType: 'tool', stableId: 'T-1' } })],
    ['a definition with a problem', request({ definition: { anchorType: 'maker', steps: [step({ arrivesAt: 'nothing' })] } })],
    ['five steps', request({ definition: { anchorType: 'maker', steps: Array.from({ length: 5 }, () => step()) } })],
  ])('refuses %s with INVALID_REQUEST and reads nothing', async (_name, body) => {
    const { app, executor } = await started();
    const response = await post(app, body);
    expect({ status: response.statusCode, code: codeOf(response) }).toEqual({ status: 400, code: 'INVALID_REQUEST' });
    expect(reads(executor)).toHaveLength(0);
    await app.close();
  });

  it('refuses a query string, and refuses more steps than the source allows with the cap', async () => {
    const { app, executor } = await started({ mapping: patternMappingOf({ max_hops: 2 }) });
    expect((await post(app, request(), KEY, '/v1/patterns/run?x=1')).statusCode).toBe(400);
    const three = await post(app, request({ definition: { anchorType: 'maker', steps: [step(), step(), step()] } }));
    expect({ status: three.statusCode, code: codeOf(three) }).toEqual({ status: 422, code: 'QUERY_BUDGET_EXCEEDED' });
    expect((three.json() as { error: { details?: unknown } }).error.details).toEqual({ maxHops: 2 });
    expect(reads(executor)).toHaveLength(0);
    await app.close();
  });

  it('answers a page above max_page with the maximum, and reads nothing', async () => {
    const { app, executor } = await started({ mapping: patternMappingOf({ max_page: 10 }) });
    const response = await post(app, request({ limit: 11 }));
    expect(codeOf(response)).toBe('QUERY_BUDGET_EXCEEDED');
    expect((response.json() as { error: { details?: unknown } }).error.details).toEqual({ maxPage: 10 });
    expect(reads(executor)).toHaveLength(0);
    await app.close();
  });

  it('answers NOT_FOUND for an unknown source and for one the person may not read, the same way, with no name in the body', async () => {
    const missing = await started();
    const none = await post(missing.app, request({ sourceId: 'nowhere-zz' }));
    const denied = await started({ deny: true });
    const refused = await post(denied.app, request());
    expect({ a: none.statusCode, b: codeOf(none), c: refused.statusCode, d: codeOf(refused) }).toEqual({ a: 404, b: 'NOT_FOUND', c: 404, d: 'NOT_FOUND' });
    expect(none.body).not.toContain('nowhere-zz');
    expect(reads(denied.executor)).toHaveLength(0);
    await missing.app.close();
    await denied.app.close();
  });

  it('answers NOT_FOUND for an anchor that is not found', async () => {
    const { app } = await started({ rows: [] });
    expect(codeOf(await post(app, request()))).toBe('NOT_FOUND');
    await app.close();
  });

  it('refuses a condition on a personal-data property while masking is asked, and serves it otherwise', async () => {
    const entities = PATTERN_ENTITIES.map((entity) => (entity.type === 'maker' ? { ...entity, pii: [{ property: 'region', class: 'text' }] } : entity));
    const mapping = linkedMappingOf({ entities, relationships: PATTERN_RELATIONSHIPS, derived: [DERIVED_RULE], patterns: [] });
    const definition = { anchorType: 'maker', steps: [step({ conditions: [{ on: 'neighbor', property: 'region', op: 'eq', value: { kind: 'text', value: 'x' } }] })] };
    const { app, executor } = await started({ mapping, rows: [noMatchRow('W-1')] });
    expect(codeOf(await post(app, request({ definition, mask: true }), 'masked-key-of-sixteen-1'))).toBe('INVALID_REQUEST');
    expect(reads(executor)).toHaveLength(0);
    expect((await post(app, request({ definition, mask: false }), 'masked-key-of-sixteen-2')).statusCode).toBe(200);
    await app.close();
  });

  it('masks the personal properties of the nodes when mask is asked, and shows them when it is not', async () => {
    const entities = PATTERN_ENTITIES.map((entity) => (entity.type === 'maker' ? { ...entity, pii: [{ property: 'ownerName', class: 'name' }] } : entity));
    const mapping = linkedMappingOf({ entities, relationships: PATTERN_RELATIONSHIPS, derived: [DERIVED_RULE], patterns: [] });
    const row = oneStepRow('W-1', 'W-2');
    const named = { ...row, x: { ...row.x, properties: { ...row.x.properties, ownerName: 'Secret Owner' } } };
    const { app } = await started({ mapping, rows: [named] });
    expect(JSON.stringify((await post(app, request(), 'mask-key-of-sixteen-open')).json())).toContain('Secret Owner');
    const masked = await post(app, request({ mask: true }), 'mask-key-of-sixteen-mask');
    expect(masked.statusCode).toBe(200);
    expect(JSON.stringify(masked.json())).not.toContain('Secret Owner');
    await app.close();
  });

  it('reads a first page of 25 for a continue', async () => {
    const { app, executor } = await started({ rows: [oneStepRow('W-1', 'W-2')] });
    expect((await post(app, request({ continue: true, limit: 40 }))).statusCode).toBe(200);
    expect(reads(executor)[0]?.parameters['limit']).toBe(25);
    await app.close();
  });
});

describe('a pattern run after the gate has hidden what the person may not see', () => {
  it('leaves a hidden match out of the matches and out of the count', async () => {
    const { app } = await started({ rows: [oneStepRow('W-1', 'W-2'), oneStepRow('W-1', 'W-3')], hide: 'W-2' });
    const body = patternRunResponseSchema.parse((await post(app, request())).json());
    if (body.status !== 'ok') throw new Error('not ok');
    expect(body.matches.map((entry) => entry.match.stableId)).toEqual(['W-3']);
    expect(body.count).toMatchObject({ value: 1, quality: 'exact' });
    await app.close();
  });
});

const INVESTIGATOR: Principal = { ...LOCAL_PRINCIPAL, role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
const WITHDRAWN: Principal = { ...INVESTIGATOR, grantsVersion: 2, grants: [] };

describe('an idempotent pattern run', () => {
  it('answers a source withdrawn while the replay is recorded as one that is not there, with one denied event of the replay', async () => {
    let person = INVESTIGATOR;
    const principals: PrincipalResolver = { resolve: () => Promise.resolve({ ...INVESTIGATOR }), again: () => Promise.resolve(person) };
    const events: AuditEvent[] = [];
    const sink: Seams['audit'] = {
      record: (event) => {
        events.push(event);
        if (event.action === 'request.replay') person = WITHDRAWN;
        return Promise.resolve();
      },
    };
    const { app } = await started({ rows: [oneStepRow('W-1', 'W-2')], principals, audit: sink });
    const first = await post(app, request());
    expect(first.statusCode, first.body).toBe(200);
    events.length = 0;
    const answer = await post(app, request());
    expect(answer.statusCode, answer.body).toBe(404);
    expect(answer.headers['idempotent-replay']).toBeUndefined();
    expect(events.filter((event) => event.result === 'denied').map((event) => [event.action, event.sourceId])).toEqual([['request.replay', 'demo']]);
    await app.close();
  });

  it.each([
    ['the role changed', { ...INVESTIGATOR, role: 'administrator' as const }, 409, 'CONFLICT'],
    ['a grant on another source given', { ...INVESTIGATOR, grantsVersion: 2, grants: [...(INVESTIGATOR.grants ?? []), { sourceId: 'other', viewSensitive: false }] }, 409, 'CONFLICT'],
    ['the person disabled', undefined, 401, 'UNAUTHENTICATED'],
  ])('keeps the first answer back where %s while the replay of the same key is recorded, and reads nothing again', async (_name, changed, status, code) => {
    let person: Principal | undefined = INVESTIGATOR;
    const principals: PrincipalResolver = { resolve: () => Promise.resolve({ ...INVESTIGATOR }), again: () => Promise.resolve(person) };
    const sink: Seams['audit'] = {
      record: (event) => {
        if (event.action === 'request.replay') person = changed;
        return Promise.resolve();
      },
    };
    const { app, executor } = await started({ rows: [oneStepRow('W-1', 'W-2')], principals, audit: sink });
    const first = await post(app, request());
    expect(first.statusCode, first.body).toBe(200);
    const answer = await post(app, request());
    expect(answer.statusCode, answer.body).toBe(status);
    expect(codeOf(answer)).toBe(code);
    expect(answer.headers['idempotent-replay']).toBeUndefined();
    expect(reads(executor)).toHaveLength(1);
    await app.close();
  });

  it.each([['no key', null], ['a key that is too short', 'short'], ['a key with a character that is not allowed', 'a key with spaces in it!']])('is refused with INVALID_REQUEST for %s', async (_name, key) => {
    const { app, executor } = await started({ rows: [oneStepRow('W-1', 'W-2')] });
    const response = await post(app, request(), key);
    expect({ status: response.statusCode, code: codeOf(response) }).toEqual({ status: 400, code: 'INVALID_REQUEST' });
    expect(reads(executor)).toHaveLength(0);
    await app.close();
  });

  it('answers the first answer again for the same key and the same request, with the replay header, and reads once', async () => {
    const { app, executor } = await started({ rows: [oneStepRow('W-1', 'W-2')] });
    const first = await post(app, request());
    const second = await post(app, request());
    expect(first.headers['idempotent-replay']).toBeUndefined();
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(second.json()).toEqual(first.json());
    expect(reads(executor)).toHaveLength(1);
    await app.close();
  });

  it('answers CONFLICT for the same key with another request, and for a repeat while the first call is still running', async () => {
    const { app } = await started({ rows: [oneStepRow('W-1', 'W-2')] });
    await post(app, request());
    const other = await post(app, request({ limit: 5 }));
    expect({ status: other.statusCode, code: codeOf(other) }).toEqual({ status: 409, code: 'CONFLICT' });
    await app.close();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const slow = await started({ answer: withCount(async () => (await held, { status: 'rows' as const, rows: [oneStepRow('W-1', 'W-2')] })) });
    const first = post(slow.app, request(), 'slow-key-of-sixteen-chars');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const repeat = await post(slow.app, request(), 'slow-key-of-sixteen-chars');
    expect({ status: repeat.statusCode, code: codeOf(repeat) }).toEqual({ status: 409, code: 'CONFLICT' });
    release();
    expect((await first).statusCode).toBe(200);
    await slow.app.close();
  });

  it('hands the stored answer out again only after the event of the delivery is stored, refuses it while the store is down, and answers the same key once the store takes events', async () => {
    let down = false;
    const stored: { action: string; resourceType?: string }[] = [];
    const { app, executor } = await started({ rows: [oneStepRow('W-1', 'W-2')], readAudit: { record: (event) => (down && event.action === 'request.replay' ? Promise.reject(new Error('down')) : (stored.push({ action: event.action, ...(event.resourceType === undefined ? {} : { resourceType: event.resourceType }) }), Promise.resolve())) } });
    expect((await post(app, request())).statusCode).toBe(200);
    const reads = executor.calls.length;
    down = true;
    const refused = await post(app, request());
    expect(refused.statusCode).toBe(503);
    expect(codeOf(refused)).toBe('AUDIT_UNAVAILABLE');
    expect(refused.headers['idempotent-replay']).toBeUndefined();
    expect(refused.body).not.toMatch(/W-1|W-2/);
    down = false;
    const again = await post(app, request());
    expect(again.statusCode).toBe(200);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(stored.filter((event) => event.action === 'request.replay')).toEqual([{ action: 'request.replay', resourceType: 'pattern.run' }]);
    expect(executor.calls).toHaveLength(reads);
    await app.close();
  });

  it('stores a refusal and answers it again with the replay header, without a second read', async () => {
    const { app, executor } = await started({ mapping: patternMappingOf({ max_hops: 1 }) });
    const body = request({ definition: { anchorType: 'maker', steps: [step(), step()] } });
    const first = await post(app, body);
    const second = await post(app, body);
    expect({ status: first.statusCode, code: codeOf(first) }).toEqual({ status: 422, code: 'QUERY_BUDGET_EXCEEDED' });
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(second.json()).toEqual(first.json());
    expect(reads(executor)).toHaveLength(0);
    await app.close();
  });

  it('does not keep a first call that ended in a server error, so a retry runs again', async () => {
    let calls = 0;
    const { app, executor } = await started({ answer: withCount(() => Promise.resolve(++calls === 1 ? { status: 'unavailable' as const, reason: 'unreachable' as const } : { status: 'rows' as const, rows: [oneStepRow('W-1', 'W-2')] })) });
    expect((await post(app, request())).statusCode).toBeGreaterThanOrEqual(500);
    expect((await post(app, request())).statusCode).toBe(200);
    expect(reads(executor).length).toBe(2);
    await app.close();
  });

  it('answers NOT_FOUND for a replay after the access to the source was withdrawn, and CONFLICT after the policy changed', async () => {
    let allowed = true;
    const withdrawn = await started({ rows: [oneStepRow('W-1', 'W-2')], authorize: () => allowed });
    expect((await post(withdrawn.app, request())).statusCode).toBe(200);
    allowed = false;
    const replay = await post(withdrawn.app, request());
    expect({ status: replay.statusCode, code: codeOf(replay) }).toEqual({ status: 404, code: 'NOT_FOUND' });
    await withdrawn.app.close();
    let version = 1;
    const changed = await started({ rows: [oneStepRow('W-1', 'W-2')], grantsVersion: () => version });
    expect((await post(changed.app, request())).statusCode).toBe(200);
    version = 2;
    const stale = await post(changed.app, request());
    expect({ status: stale.statusCode, code: codeOf(stale) }).toEqual({ status: 409, code: 'CONFLICT' });
    expect(reads(changed.executor)).toHaveLength(1);
    await changed.app.close();
  });
});

describe('what a run says of its source to a signed-in person', () => {
  it('is what the first answer said on a replay, not what the application that sends it would say', async () => {
    // each start of the test application makes its texts with a key of its own, so a text made again would differ
    const before = await started({ rows: [oneStepRow('W-1', 'W-2')], grantsVersion: () => 1 });
    const first = patternRunResponseSchema.parse((await post(before.app, request())).json());
    const after = await started({ grantsVersion: () => 1, store: before.store });
    const replay = await post(after.app, request());
    expect(replay.headers['idempotent-replay']).toBe('true');
    expect(replay.json()).toEqual(first);
    await before.app.close();
    await after.app.close();
  });

  it('is both texts and that it may be kept, and a replay says the same', async () => {
    const { app } = await started({ rows: [oneStepRow('W-1', 'W-2')], grantsVersion: () => 1 });
    const first = patternRunResponseSchema.parse((await post(app, request())).json());
    const tag = expect.stringMatching(/^[A-Za-z0-9_-]{43}$/);
    expect({ allowanceTag: first.allowanceTag, sourceTag: first.sourceTag, reusable: first.reusable }).toEqual({ allowanceTag: tag, sourceTag: tag, reusable: true });
    const replay = await post(app, request());
    expect(replay.headers['idempotent-replay']).toBe('true');
    expect(replay.json()).toEqual(first);
    await app.close();
  });
});

describe('a pattern run whose estimate cannot be read', () => {
  it.each([
    ['times out', { status: 'timeout' as const }, 504],
    ['finds the source unavailable', { status: 'unavailable' as const, reason: 'unreachable' as const }, 503],
  ])('answers the error of the failure when the estimate %s, and sends no run', async (_name, outcome, status) => {
    const { app, executor } = await started({ answer: (call) => Promise.resolve(call.templateId === 'pattern-count' ? outcome : { status: 'rows' as const, rows: [oneStepRow('W-1', 'W-2')] }) });
    expect((await post(app, request())).statusCode).toBe(status);
    expect(reads(executor)).toHaveLength(0);
    await app.close();
  });

  it('refuses the cursor of a page once the grants of the person change, and runs no statement', async () => {
    let version = 1;
    const rows = ['W-2', 'W-3', 'W-4'].map((end) => oneStepRow('W-1', end));
    const { app, executor } = await started({ rows, grantsVersion: () => version, answer: withCount((call) => Promise.resolve({ status: 'rows', rows: rows.slice(0, call.rowLimit) })) });
    const first = patternRunResponseSchema.parse((await post(app, request({ limit: 2 }), 'first-key-of-sixteen-chars')).json());
    if (first.status !== 'ok') throw new Error('not ok');
    const before = executor.calls.length;
    version = 2;
    const next = await post(app, request({ limit: 2, cursor: first.nextCursor }), 'second-key-of-sixteen-chars');
    expect(codeOf(next) ?? 'answered').toBe('CURSOR_INVALIDATED');
    expect(executor.calls).toHaveLength(before);
    await app.close();
  });

  it('pages by cursor: a next cursor in the answer, the next page from it with another key, no estimate, and a refusal of a cursor of another request', async () => {
    const rows = ['W-2', 'W-3', 'W-4'].map((end) => oneStepRow('W-1', end));
    const { app, executor } = await started({ rows, answer: withCount((call) => Promise.resolve({ status: 'rows', rows: rows.slice(0, call.rowLimit) })) });
    const first = patternRunResponseSchema.parse((await post(app, request({ limit: 2 }), 'first-key-of-sixteen-chars')).json());
    if (first.status !== 'ok') throw new Error('not ok');
    expect(first.matches).toHaveLength(2);
    expect(typeof first.nextCursor).toBe('string');
    const probes = () => executor.calls.filter((call) => call.templateId === 'pattern-count').length;
    const before = probes();
    const second = await post(app, request({ limit: 2, cursor: first.nextCursor }), 'second-key-of-sixteen-chars');
    expect(second.statusCode).toBe(200);
    expect(probes()).toBe(before);
    const other = await post(app, request({ limit: 2, cursor: first.nextCursor, definition: { anchorType: 'maker', steps: [step({ direction: 'both' })] } }), 'third-key-of-sixteen-chars');
    expect(codeOf(other)).toBe('CURSOR_INVALIDATED');
    const empty = await post(app, request({ cursor: '' }), 'fourth-key-of-sixteen-chars');
    expect(codeOf(empty)).toBe('INVALID_REQUEST');
    await app.close();
  });
});

describe('POST /v1/patterns/run with the audit store held or down', () => {
  it('does not answer the run until the store has accepted its event, and then answers it whole', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const written: string[] = [];
    const { app } = await started({ rows: [oneStepRow('W-1', 'W-2')], readAudit: { record: async (event) => (await held, void written.push(event.action)) } });
    let answered = false;
    const pending = post(app, request()).then((response) => ((answered = true), response));
    await vi.waitFor(() => expect(written).toEqual([]));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(answered).toBe(false);
    release();
    const response = await pending;
    expect(response.statusCode).toBe(200);
    expect(patternRunResponseSchema.parse(response.json())).toMatchObject({ status: 'ok' });
    expect(written).toContain('pattern.run');
    await app.close();
  });

  it('refuses the run with AUDIT_UNAVAILABLE and returns no data when the store fails the write', async () => {
    const { app } = await started({ rows: [oneStepRow('W-1', 'W-2')], readAudit: { record: () => Promise.reject(new Error('the audit store is down')) } });
    const response = await post(app, request());
    expect(response.statusCode).toBe(503);
    expect(codeOf(response)).toBe('AUDIT_UNAVAILABLE');
    expect(response.body).not.toMatch(/W-1|W-2/);
    await app.close();
  });
});

describe('an idempotent pattern run of a person a type is hidden from', () => {
  const HIDING: PolicyProvider = {
    authorizeSource: () => Promise.resolve({ allowed: true }),
    decidePerson: () => Promise.resolve({ ...communityDecision(), policyVersion: 'investigator.g1' }),
    decideSource: () => Promise.resolve({ ...communityDecision(), restrictedEntityTypes: ['vault'], sensitiveGrant: false, policyVersion: 'investigator.g1.s0.m0' }),
  };

  /** A run that may be rewritten as it is stored, to hold no count, and a source and an audit store the test can then take away. */
  async function hidden(options: { readonly countUnknown?: boolean } = {}) {
    const after: { gone: boolean; fails: ExecuteOutcome | undefined; unrecorded: boolean } = { gone: false, fails: undefined, unrecorded: false };
    const mapping = patternMappingOf();
    const store = memoryAppStore();
    const finish = store.finishIdempotent.bind(store);
    store.finishIdempotent = (userId, key, claim, statusCode, response, denied) => {
      const run = response as { readonly count?: { readonly scope: string } };
      return finish(userId, key, claim, statusCode, options.countUnknown === true && run.count !== undefined ? { ...run, count: { quality: 'unknown', scope: run.count.scope } } : response, denied);
    };
    const answer = (call: ExecuteCall): Promise<ExecuteOutcome> => {
      if (call.templateId === 'pattern') return Promise.resolve({ status: 'rows', rows: [oneStepRow('W-1', 'W-2')] });
      if (call.templateId === 'pattern-count') return Promise.resolve({ status: 'rows', rows: [{ matches: 1, bounded: false, stopListed: false, supernodes: 0 }] });
      if (after.fails !== undefined) return Promise.resolve(after.fails);
      if (call.templateId === 'entity-load-many') return Promise.resolve({ status: 'rows', rows: idsOf(call).flatMap((id, i) => (after.gone && id === 'W-2' ? [] : [{ i, dup: false, n: plainMaker(id) }])) });
      const [a, x] = [plainMaker('W-1'), plainMaker('W-2')];
      return Promise.resolve({ status: 'rows', rows: call.templateId === 'edge-load-many' ? idsOf(call).map((id, i) => ({ i, dup: false, a, r: plainRel('LINKS', a, x, id), b: x })) : [] });
    };
    const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(mapping.sources[0] as never)), answer));
    const defaults = communitySeams();
    const sink: Seams['audit'] = { record: (event) => (after.unrecorded && event.action === 'graph.read_refs' ? Promise.reject(new Error('down')) : Promise.resolve()) };
    const seams = { ...defaults, policy: HIDING, audit: sink, readAudit: sink };
    const declared = { entityTypes: new Set([...PATTERN_ENTITIES, 'vault'].map((entry) => (typeof entry === 'string' ? entry : entry.type))), relationshipTypes: new Set<string>(), ruleDigestOf: ruleDigestForTest };
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, gate: testSourceGate(mapping, { executor, declaredTypesOf: () => declared, seams: { policy: HIDING, coordinator: defaults.coordinator, audit: sink, readAudit: sink } }).gate, seams, declaredTypesOf: () => declared, templateRunClock: () => new Date('2026-03-10T12:00:00.000Z') });
    const loads = () => executor.calls.filter((call) => call.templateId === 'entity-load-many').length;
    return { app, executor, after, loads, mapping };
  }

  it('sends a first refusal again as it was, beside a success, and reads nothing for either refusal', async () => {
    const { app, executor, loads } = await hidden();
    const unknown = request({ definition: { anchorType: 'maker', steps: [step({ arrivesAt: 'vault' })] } });
    const refused = await post(app, unknown, 'a-second-key-of-sixteen-chars');
    expect(refused.statusCode).toBeGreaterThanOrEqual(400);
    expect((await post(app, request())).statusCode).toBe(200);
    const again = await post(app, unknown, 'a-second-key-of-sixteen-chars');
    expect({ status: again.statusCode, code: codeOf(again) }).toEqual({ status: refused.statusCode, code: codeOf(refused) });
    expect([reads(executor).length, loads()]).toEqual([1, 0]);
    await app.close();
  });

  it('is CONFLICT for the key with another request, and NOT_FOUND once the source is no longer configured', async () => {
    const { app, loads, mapping } = await hidden();
    expect((await post(app, request())).statusCode).toBe(200);
    const other = await post(app, request({ anchor: { entityType: 'maker', stableId: 'W-9' } }));
    expect({ status: other.statusCode, code: codeOf(other) }).toEqual({ status: 409, code: 'CONFLICT' });
    (mapping.sources as unknown[]).splice(0);
    const missing = await post(app, request());
    expect({ status: missing.statusCode, code: codeOf(missing) }).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(loads()).toBe(0);
    await app.close();
  });

  it('replays an unchanged answer whose count is of the matches it lists, once everything it names is read again', async () => {
    const { app, executor, loads } = await hidden();
    const first = await post(app, request());
    expect(first.statusCode).toBe(200);
    const repeat = await post(app, request());
    expect(repeat.statusCode, repeat.body).toBe(200);
    expect(repeat.headers['idempotent-replay']).toBe('true');
    expect(repeat.json()).toEqual(first.json());
    expect(loads()).toBeGreaterThan(0);
    expect(reads(executor)).toHaveLength(1);
    await app.close();
  });

  it('replays an answer that states no count once everything it names is read again, and is CONFLICT when one is gone', async () => {
    const { app, executor, after, loads } = await hidden({ countUnknown: true });
    expect((await post(app, request())).statusCode).toBe(200);
    const repeat = await post(app, request());
    expect(repeat.statusCode, repeat.body).toBe(200);
    expect(repeat.headers['idempotent-replay']).toBe('true');
    expect(loads()).toBeGreaterThan(0);
    after.gone = true;
    const gone = await post(app, request());
    expect({ status: gone.statusCode, code: codeOf(gone) }).toEqual({ status: 409, code: 'CONFLICT' });
    expect(reads(executor)).toHaveLength(1);
    await app.close();
  });

  it('answers a retryable error and keeps the key while the source cannot be read, or the read cannot be recorded', async () => {
    const { app, executor, after } = await hidden({ countUnknown: true });
    expect((await post(app, request())).statusCode).toBe(200);
    after.fails = { status: 'unavailable', reason: 'database' };
    const down = await post(app, request());
    expect({ status: down.statusCode, code: codeOf(down) }).toEqual({ status: 503, code: 'SOURCE_UNAVAILABLE' });
    after.fails = undefined;
    after.unrecorded = true;
    const unrecorded = await post(app, request());
    expect({ status: unrecorded.statusCode, code: codeOf(unrecorded) }).toEqual({ status: 503, code: 'AUDIT_UNAVAILABLE' });
    after.unrecorded = false;
    expect((await post(app, request())).headers['idempotent-replay']).toBe('true');
    expect(reads(executor)).toHaveLength(1);
    await app.close();
  });
});

describe('a pattern run replayed once the masking policy holds for the person', () => {
  it('never hands back the answer stored without it, and reads nothing for the refusal', async () => {
    const floor = { on: false };
    const { app, executor } = await started({ rows: [oneStepRow('W-1', 'W-2')], policy: maskingPolicy(() => floor.on) });
    const asked = request({ mask: true });
    expect((await post(app, asked)).statusCode).toBe(200);
    expect((await post(app, asked)).headers['idempotent-replay']).toBe('true');
    floor.on = true;
    const again = await post(app, asked);
    expect({ status: again.statusCode, code: codeOf(again), replayed: again.headers['idempotent-replay'] }).toEqual({ status: 409, code: 'CONFLICT', replayed: undefined });
    expect(reads(executor)).toHaveLength(1);
    await app.close();
  });
});
