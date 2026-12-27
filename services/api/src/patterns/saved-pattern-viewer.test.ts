import { savedPatternRunResponseSchema, type PolicyProvider, type ResolvedPrincipal, patternListResponseSchema } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import type { PatternRow } from '../db/patterns-repository.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { linkedRow } from '../testing/linked-entities-fixtures.js';
import { oneStepRow } from '../testing/pattern-fixtures.js';
import { definitionRow, presetRow } from '../testing/saved-pattern-fixtures.js';
import { codeOf, DEFINITION, patternApp, reasonOf, SHARED_PRESET, type PatternApp, type PatternAppOptions } from '../testing/saved-pattern-rig.js';

const ME = '0192f000-0000-7000-8000-000000000009';
const OTHER = '0192f000-0000-7000-8000-0000000000aa';
const OWN = '0192f000-0000-7000-8000-0000000000b1';
const OWN_PRESET = '0192f000-0000-7000-8000-0000000000b2';
const SHARED = '0192f000-0000-7000-8000-0000000000b3';
const SHARED_RUN = '0192f000-0000-7000-8000-0000000000b4';
const PRIVATE = '0192f000-0000-7000-8000-0000000000b5';
const UNKNOWN = '0192f000-0000-7000-8000-0000000000ff';
const ANCHOR = { entityType: 'maker', stableId: 'W-1' };
const KEY = 'a-key-of-sixteen-characters';

const ROWS: readonly PatternRow[] = [
  definitionRow({ id: OWN, ownerId: ME, name: 'Mine', definition: DEFINITION }),
  presetRow({ id: OWN_PRESET, ownerId: ME, name: 'Mine from a preset', presetId: SHARED_PRESET.id, templateId: 'shared-attribute' }),
  definitionRow({ id: SHARED, ownerId: OTHER, name: 'Theirs', definition: DEFINITION, visibility: 'shared' }),
  presetRow({ id: SHARED_RUN, ownerId: OTHER, name: 'Their preset run', params: { maxHops: 1 }, presetId: 'linked-makers', visibility: 'shared' }),
  definitionRow({ id: PRIVATE, ownerId: OTHER, name: 'Their own', definition: DEFINITION }),
];

interface Person {
  role: ResolvedPrincipal['role'];
  granted: boolean;
}

const answerRows = (call: ExecuteCall): Promise<ExecuteOutcome> =>
  Promise.resolve({
    status: 'rows',
    rows:
      call.templateId === 'pattern'
        ? [oneStepRow('W-1', 'W-2'), oneStepRow('W-1', 'W-3')]
        : call.templateId === 'linked-entities'
          ? [linkedRow({ anchor: 'W-1', match: 'W-2' })]
          : call.templateId === 'pattern-count'
            ? [{ matches: 2, bounded: false, stopListed: false, supernodes: 0 }]
            : call.templateId === 'linked-entities-count'
              ? [{ matches: 1, frontierBounded: false, supernodeSkipped: false }]
              : [],
  });

async function started(person: Person, options: PatternAppOptions = {}) {
  const context = await patternApp({
    policy: createRolePolicy(),
    person: () => ({ id: ME, displayName: 'A person', role: person.role, grantsVersion: 0, grants: person.granted ? [{ sourceId: 'demo', viewSensitive: false }] : [] }),
    answer: answerRows,
    ...options,
  });
  context.store.patternRows.push(...ROWS.map((row) => ({ ...row })));
  return context;
}

const table = (context: PatternApp) => JSON.stringify(context.store.patternRows);

const saveBodies = [
  ['a definition that asks for its start', { sourceId: 'demo', kind: 'definition', name: 'New', definition: DEFINITION }],
  ['a definition with a held start', { sourceId: 'demo', kind: 'definition', name: 'New', definition: DEFINITION, anchor: ANCHOR }],
  ['a preset run', { sourceId: 'demo', kind: 'preset-run', name: 'New', presetId: 'linked-makers', params: { maxHops: 1 } }],
  ['a preset run with a held start', { sourceId: 'demo', kind: 'preset-run', name: 'New', presetId: 'linked-makers', params: { maxHops: 1 }, anchor: ANCHOR }],
] as const;

const save = (context: PatternApp, body: object) => context.app.inject({ method: 'POST', url: '/v1/patterns', payload: body });

const CHANGES = [
  ['renames', 'pattern.change', (id: string) => ({ method: 'PUT' as const, url: `/v1/patterns/${id}`, payload: { expectedVersion: 1, name: 'Another name' } })],
  ['changes the definition of', 'pattern.change', (id: string) => ({ method: 'PUT' as const, url: `/v1/patterns/${id}`, payload: { expectedVersion: 1, definition: DEFINITION } })],
  ['changes the parameters of', 'pattern.change', (id: string) => ({ method: 'PUT' as const, url: `/v1/patterns/${id}`, payload: { expectedVersion: 1, params: {} } })],
  ['changes the held start of', 'pattern.change', (id: string) => ({ method: 'PUT' as const, url: `/v1/patterns/${id}`, payload: { expectedVersion: 1, anchor: ANCHOR } })],
  ['shares', 'pattern.change', (id: string) => ({ method: 'PUT' as const, url: `/v1/patterns/${id}`, payload: { expectedVersion: 1, visibility: 'shared' } })],
  ['unshares', 'pattern.change', (id: string) => ({ method: 'PUT' as const, url: `/v1/patterns/${id}`, payload: { expectedVersion: 1, visibility: 'private' } })],
  ['deletes', 'pattern.delete', (id: string) => ({ method: 'DELETE' as const, url: `/v1/patterns/${id}`, headers: { 'if-match': '"1"' } })],
  ['copies', 'pattern.copy', (id: string) => ({ method: 'POST' as const, url: `/v1/patterns/${id}/copy` })],
] as const;

/** Each target of a change, and whether the person may see it: only then does the event name its source. */
const TARGETS = [
  ['their own pattern', OWN, true],
  ['their own preset run', OWN_PRESET, true],
  ['a shared pattern', SHARED, true],
  ['a shared preset run', SHARED_RUN, true],
  ['another person’s private pattern', PRIVATE, false],
  ['an unknown id', UNKNOWN, false],
  ['an id that is no uuid', 'not-an-id', false],
] as const;

describe('a Viewer saving a pattern', () => {
  it.each(saveBodies)('is refused for %s, with or without the grant, and nothing is written', async (_name, body) => {
    for (const granted of [true, false]) {
      const context = await started({ role: 'viewer', granted });
      const before = table(context);
      const response = await save(context, body);
      expect(response.statusCode).toBe(403);
      expect(reasonOf(response)).toBe('pattern-not-allowed');
      expect(table(context)).toBe(before);
      expect(context.store.patternEvents).toEqual([]);
      expect(context.audit.events).toEqual([{ actorId: ME, actorRole: 'viewer', action: 'pattern.save', result: 'denied', sourceId: 'demo', traceId: response.headers['x-trace-id'] }]);
      expect(context.executor.calls).toEqual([]);
      await context.app.close();
    }
  });

  it('names no source that is not configured, and is refused when the event cannot be stored', async () => {
    const unknown = await started({ role: 'viewer', granted: true });
    expect((await save(unknown, { ...saveBodies[0][1], sourceId: 'elsewhere' })).statusCode).toBe(403);
    expect(unknown.audit.events.at(-1)).not.toHaveProperty('sourceId');
    await unknown.app.close();
    const failing = await started({ role: 'viewer', granted: true }, { auditFails: true });
    const before = table(failing);
    expect((await save(failing, saveBodies[0][1])).statusCode).toBe(403);
    expect(table(failing)).toBe(before);
    expect(failing.store.patternEvents).toEqual([]);
    await failing.app.close();
  });
});

describe.each(CHANGES)('a Viewer who %s a pattern', (_name, action, request) => {
  it.each(TARGETS)('is refused for %s, leaves the table as it was and records it', async (_target, id, seen) => {
    for (const granted of [true, false]) {
      const context = await started({ role: 'viewer', granted });
      const before = table(context);
      const response = await context.app.inject(request(id));
      expect(response.statusCode).toBe(403);
      expect(reasonOf(response)).toBe('pattern-not-allowed');
      expect(table(context)).toBe(before);
      expect(context.store.patternEvents).toEqual([]);
      expect(context.audit.events).toEqual([{ actorId: ME, actorRole: 'viewer', action, result: 'denied', ...(seen ? { sourceId: 'demo' } : {}), traceId: response.headers['x-trace-id'] }]);
      await context.app.close();
    }
  });

  it('is refused on a deleted pattern of theirs, and when the event cannot be stored', async () => {
    const person: Person = { role: 'investigator', granted: true };
    const context = await started(person);
    expect((await context.app.inject({ method: 'DELETE', url: `/v1/patterns/${OWN}`, headers: { 'if-match': '"1"' } })).statusCode).toBe(200);
    person.role = 'viewer';
    const held = table(context);
    const events = context.store.patternEvents.length;
    const response = await context.app.inject(request(OWN));
    expect(response.statusCode).toBe(403);
    expect(table(context)).toBe(held);
    expect(context.store.patternEvents).toHaveLength(events);
    expect(context.audit.events.at(-1)).not.toHaveProperty('sourceId');
    await context.app.close();
    const failing = await started({ role: 'viewer', granted: true }, { auditFails: true });
    const before = table(failing);
    expect((await failing.app.inject(request(OWN))).statusCode).toBe(403);
    expect(table(failing)).toBe(before);
    expect(failing.store.patternEvents).toEqual([]);
    await failing.app.close();
  });
});

describe('what a Viewer may not do to a pattern of their own', () => {
  it.each(['renames', 'shares', 'deletes', 'copies'] as const)('refuses one who %s it, and leaves the table as it was', async (name) => {
    const change = CHANGES.find(([each]) => each === name);
    if (change === undefined) throw new Error(`no change named ${name}`);
    const [, , request] = change;
    const context = await started({ role: 'viewer', granted: true });
    const before = table(context);
    const response = await context.app.inject(request(OWN));
    expect([response.statusCode, reasonOf(response)]).toEqual([403, 'pattern-not-allowed']);
    expect(table(context)).toBe(before);
    await context.app.close();
  });
});

describe('a policy that cannot answer', () => {
  const unable: PolicyProvider = { ...createRolePolicy(), decidePerson: () => Promise.reject(new Error('lookup failed')) };

  it.each([...CHANGES.map(([name, , request]) => [name, request(OWN)] as const), ['saves', { method: 'POST' as const, url: '/v1/patterns', payload: saveBodies[0][1] }] as const])('is a fault for a request that %s, and nothing is written', async (_name, request) => {
    const context = await started({ role: 'investigator', granted: true }, { policy: unable });
    const before = table(context);
    const response = await context.app.inject(request);
    expect(response.statusCode).toBe(500);
    expect(codeOf(response)).toBe('INTERNAL_ERROR');
    expect(table(context)).toBe(before);
    expect(context.store.patternEvents).toEqual([]);
    await context.app.close();
  });
});

describe('the creator rule where a person may save', () => {
  it.each(['investigator', 'administrator'] as const)('lets an %s with the grant change what they made, and only copy what another shared', async (role) => {
    const context = await started({ role, granted: true });
    expect((await context.app.inject({ method: 'PUT', url: `/v1/patterns/${OWN}`, payload: { expectedVersion: 1, name: 'Renamed' } })).statusCode).toBe(200);
    expect((await context.app.inject({ method: 'PUT', url: `/v1/patterns/${OWN}`, payload: { expectedVersion: 2, visibility: 'shared' } })).statusCode).toBe(200);
    expect((await context.app.inject({ method: 'PUT', url: `/v1/patterns/${OWN}`, payload: { expectedVersion: 3, visibility: 'private' } })).statusCode).toBe(200);
    expect((await context.app.inject({ method: 'DELETE', url: `/v1/patterns/${OWN}`, headers: { 'if-match': '"4"' } })).statusCode).toBe(200);
    for (const [, , request] of [CHANGES[0], CHANGES[6]]) {
      const theirs = await context.app.inject(request(SHARED));
      expect(theirs.statusCode).toBe(403);
      expect(reasonOf(theirs)).toBeUndefined();
      expect((await context.app.inject(request(PRIVATE))).statusCode).toBe(404);
      expect((await context.app.inject(request(UNKNOWN))).statusCode).toBe(404);
    }
    expect((await context.app.inject({ method: 'POST', url: `/v1/patterns/${SHARED}/copy` })).statusCode).toBe(201);
    await context.app.close();
  });

  it.each(saveBodies)('lets an Investigator with the grant save %s', async (_name, body) => {
    const context = await started({ role: 'investigator', granted: true });
    const rows = context.store.patternRows.length;
    expect((await save(context, body)).statusCode).toBe(201);
    expect(context.store.patternRows).toHaveLength(rows + 1);
    await context.app.close();
  });

  it('refuses an Investigator without the grant as before, on their own pattern too', async () => {
    const context = await started({ role: 'investigator', granted: false });
    const before = table(context);
    for (const [, , request] of [CHANGES[0], CHANGES[6], CHANGES[7]]) {
      expect((await context.app.inject(request(OWN))).statusCode).toBe(404);
    }
    expect(table(context)).toBe(before);
    await context.app.close();
  });
});

const list = (context: PatternApp) => context.app.inject({ url: '/v1/patterns?sourceId=demo' });
const run = (context: PatternApp, id: string, body: object = { anchor: ANCHOR }, key = KEY) => context.app.inject({ method: 'POST', url: `/v1/patterns/${id}/run`, payload: body, headers: { 'idempotency-key': key } });

/** A run's answer without its cursor, which each application signs with a key of its own. */
const pageOf = (response: { statusCode: number; json(): unknown }) => {
  expect(response.statusCode).toBe(200);
  const body = savedPatternRunResponseSchema.parse(response.json());
  if (body.status !== 'ok') throw new Error(`the run answered ${body.status}`);
  return { rest: { ...body, nextCursor: undefined }, cursor: 'nextCursor' in body ? body.nextCursor : undefined };
};

describe('a Viewer running a pattern', () => {
  it('is answered as an Investigator is, for the list, a shared built pattern and its next page, and a shared preset run', async () => {
    const answers = async (role: 'viewer' | 'investigator') => {
      const context = await started({ role, granted: true });
      const listed = patternListResponseSchema.parse((await list(context)).json());
      const first = pageOf(await run(context, SHARED, { anchor: ANCHOR, limit: 1 }));
      expect(first.cursor).toBeDefined();
      const next = pageOf(await run(context, SHARED, { anchor: ANCHOR, limit: 1, cursor: first.cursor }, 'another-key-of-sixteen'));
      const preset = pageOf(await run(context, SHARED_RUN, { anchor: ANCHOR }, 'a-preset-key-of-sixteen'));
      await context.app.close();
      // the tag of what a source allows is made for one person, so two people never hold the same text
      return { listed, ...Object.fromEntries(Object.entries({ first: first.rest, next: next.rest, preset: preset.rest }).map(([name, rest]) => [name, Object.fromEntries(Object.entries(rest).filter(([key]) => key !== 'allowanceTag' && key !== 'sourceTag'))])) };
    };
    const viewer = await answers('viewer');
    expect(viewer).toEqual(await answers('investigator'));
    expect(viewer.listed.items).toHaveLength(4);
  });

  it('is refused without the grant: the list, a fresh run and a next page read as not there, and a repeat of an earlier run releases nothing', async () => {
    const person: Person = { role: 'viewer', granted: true };
    const context = await started(person);
    const first = pageOf(await run(context, SHARED, { anchor: ANCHOR, limit: 1 }));
    const reads = context.executor.calls.length;
    person.granted = false;
    const refused = [
      () => list(context),
      () => run(context, SHARED, { anchor: ANCHOR }, 'another-key-of-sixteen'),
      () => run(context, SHARED_RUN, { anchor: ANCHOR }, 'a-preset-key-of-sixteen'),
      () => run(context, SHARED, { anchor: ANCHOR, limit: 1, cursor: first.cursor }, 'a-third-key-of-sixteen'),
    ];
    for (const ask of refused) {
      const denials = context.audit.events.filter((event) => event.result === 'denied').length;
      const response = await ask();
      expect(response.statusCode).toBe(404);
      expect(codeOf(response)).toBe('NOT_FOUND');
      expect(context.audit.events.filter((event) => event.result === 'denied')).toHaveLength(denials + 1);
    }
    const replay = await run(context, SHARED, { anchor: ANCHOR, limit: 1 });
    expect(replay.statusCode).toBe(404);
    expect(codeOf(replay)).toBe('NOT_FOUND');
    expect(replay.json()).not.toHaveProperty('matches');
    expect(context.executor.calls).toHaveLength(reads);
    await context.app.close();
  });

  it('reads another person’s private or withdrawn pattern as not there, and an unavailable one as unavailable with nothing read', async () => {
    const context = await started({ role: 'viewer', granted: true });
    expect((await run(context, PRIVATE)).statusCode).toBe(404);
    const shared = context.store.patternRows.find((row) => row.id === SHARED);
    if (shared === undefined) throw new Error('the fixture has the shared row');
    context.store.patternRows.splice(context.store.patternRows.indexOf(shared), 1, { ...shared, definition: { ...DEFINITION, anchorType: 'gone' } });
    const unavailable = await run(context, SHARED, { anchor: ANCHOR }, 'another-key-of-sixteen');
    expect(unavailable.json()).toMatchObject({ status: 'unavailable' });
    context.store.patternRows.splice(context.store.patternRows.findIndex((row) => row.id === SHARED), 1, { ...shared, visibility: 'private' });
    expect((await run(context, SHARED, { anchor: ANCHOR }, 'a-third-key-of-sixteen')).statusCode).toBe(404);
    expect(context.executor.calls).toEqual([]);
    await context.app.close();
  });

  it('records the time of a first page of their own pattern, and of nothing else', async () => {
    const person: Person = { role: 'viewer', granted: false };
    const context = await started(person);
    const lastRun = (id: string) => context.store.patternRows.find((row) => row.id === id)?.lastRunAt;
    expect((await run(context, OWN)).statusCode).toBe(404);
    expect(lastRun(OWN)).toBeNull();
    person.granted = true;
    expect((await run(context, SHARED, { anchor: ANCHOR }, 'another-key-of-sixteen')).statusCode).toBe(200);
    expect(lastRun(SHARED)).toBeNull();
    const before = context.store.patternRows.find((row) => row.id === OWN);
    const first = pageOf(await run(context, OWN, { anchor: ANCHOR, limit: 1 }, 'a-third-key-of-sixteen'));
    const after = context.store.patternRows.find((row) => row.id === OWN);
    expect(after?.lastRunAt).not.toBeNull();
    expect({ ...after, lastRunAt: null }).toEqual(before);
    expect((await run(context, OWN, { anchor: ANCHOR, limit: 1, cursor: first.cursor }, 'a-fourth-key-of-sixteen')).statusCode).toBe(200);
    expect(lastRun(OWN)).toBe(after?.lastRunAt);
    expect((await run(context, SHARED_RUN, { anchor: ANCHOR }, 'a-fifth-key-of-sixteen')).statusCode).toBe(200);
    expect(lastRun(SHARED_RUN)).toBeNull();
    const ownRun = '0192f000-0000-7000-8000-0000000000b6';
    context.store.patternRows.push(presetRow({ id: ownRun, ownerId: ME, name: 'My preset run', params: { maxHops: 1 }, presetId: 'linked-makers' }));
    expect((await run(context, ownRun, { anchor: ANCHOR }, 'a-sixth-key-of-sixteen')).statusCode).toBe(200);
    expect(lastRun(ownRun)).not.toBeNull();
    await context.app.close();
  });

  it('records no time for their own pattern that can no longer run', async () => {
    const context = await started({ role: 'viewer', granted: true });
    const at = context.store.patternRows.findIndex((row) => row.id === OWN);
    const own = context.store.patternRows[at];
    if (own === undefined) throw new Error('the fixture has their own row');
    context.store.patternRows.splice(at, 1, { ...own, definition: { ...DEFINITION, anchorType: 'gone' } });
    const before = table(context);
    expect((await run(context, OWN)).json()).toMatchObject({ status: 'unavailable' });
    expect(table(context)).toBe(before);
    expect(context.executor.calls).toEqual([]);
    await context.app.close();
  });
});
