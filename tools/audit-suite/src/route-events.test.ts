import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ROUTE_RULES, type AuditRule } from '../../../services/api/src/audit/route-rules.js';
import { declaresNamed } from './privileged.js';
import { documentedEvents, documentProblems, eventProblems, PROVED_BY_A_UNIT_TEST, type Expected } from './route-events.js';
import { groupProblems, ROUTE_GROUPS, type RouteGroup } from './route-groups.js';

const RULES: Readonly<Record<string, AuditRule>> = {
  'POST /a': { releases: 'application', events: [{ name: 'a.done', path: 'privileged' }] },
  'GET /b': { releases: 'application', none: 'nothing of note' },
};
const done: Expected = { action: 'a.done', result: 'success', path: 'privileged' };
const sound = { 'POST /a': { success: [{ events: [done] }] }, 'GET /b': { success: [{ events: [] }] } };
const rows = Object.keys(RULES);

describe('the check of the calls against the table', () => {
  it('accepts calls that expect what the table says', () => {
    expect(eventProblems(rows, sound, RULES)).toEqual([]);
  });

  it('takes the events the table says stand without being named, those of a read by references only where the row names it', () => {
    const byReference: Readonly<Record<string, AuditRule>> = { 'POST /a': { releases: 'source', events: [{ name: 'graph.read_refs', path: 'durable' }] } };
    const read = (action: string): Expected => ({ action, result: 'success', path: 'durable' });
    const calling = (...events: Expected[]) => ({ 'POST /a': { success: [{ events }] } });
    expect(eventProblems(['POST /a'], calling(read('graph.read_refs'), read('entity.load'), read('source.schema_indexes'), read('sensitive.access')), byReference)).toEqual([]);
    expect(eventProblems(rows, { ...sound, 'POST /a': { success: [{ events: [done, read('entity.load')] }] } }, RULES)).toEqual(['POST /a: expects entity.load durable, which the table does not say']);
    expect(eventProblems(rows, { ...sound, 'GET /b': { success: [{ events: [read('source.schema_indexes')] }] } }, RULES)).toEqual(['GET /b: expects source.schema_indexes durable, which the table does not say']);
    expect(eventProblems(['POST /a'], calling(read('graph.read_refs'), { ...read('entity.load'), path: 'queued' }), byReference)).toEqual(['POST /a: expects entity.load queued, which the table does not say']);
  });

  it('takes an event that stands without being named only beside the read it comes with, in the same call', () => {
    const byReference: Readonly<Record<string, AuditRule>> = { 'POST /a': { releases: 'source', events: [{ name: 'graph.read_refs', path: 'durable' }] } };
    const read = (action: string): Expected => ({ action, result: 'success', path: 'durable' });
    const calls = { 'POST /a': { success: [{ events: [read('graph.read_refs')] }, { events: [read('entity.load')] }] } };
    expect(eventProblems(['POST /a'], calls, byReference)).toEqual(['POST /a: expects entity.load durable, which the table does not say']);
    expect(eventProblems(rows, { ...sound, 'POST /a': { success: [{ events: [done, read('source.schema_indexes')] }] } }, RULES)).toEqual(['POST /a: expects source.schema_indexes durable, which the table does not say']);
  });

  it('takes a request for values without the mask only in a row that reads from a source', () => {
    const asked: Expected = { action: 'sensitive.access', result: 'success', path: 'durable' };
    expect(eventProblems(rows, { ...sound, 'POST /a': { success: [{ events: [done, asked] }] } }, RULES)).toEqual(['POST /a: expects sensitive.access durable, which the table does not say']);
  });

  it('leaves the events of asked reads unnamed only in a row that runs them, and those of a run only in a row that follows it', () => {
    const read = (action: string): Expected => ({ action, result: 'success', path: 'durable' });
    const asking: Readonly<Record<string, AuditRule>> = {
      'POST /a': { releases: 'source', events: [{ name: 'a.done', path: 'durable' }], runsAskedReads: true },
      'POST /v1/graph/expand': { releases: 'source', events: [{ name: 'graph.expand', path: 'durable' }, { name: 'request.replay', path: 'durable' }] },
    };
    const calls = { 'POST /a': { success: [{ events: [read('a.done'), read('graph.expand'), read('request.replay')] }] } };
    expect(eventProblems(['POST /a'], calls, asking)).toEqual(['POST /a: expects request.replay durable, which the table does not say']);
    const indexed = { 'POST /a': { success: [{ events: [read('a.done')] }, { events: [read('request.replay'), read('source.schema_indexes')] }] } };
    expect(eventProblems(['POST /a'], indexed, asking)).toEqual(['POST /a: expects request.replay durable, which the table does not say', 'POST /a: expects source.schema_indexes durable, which the table does not say']);
    const starts = 'POST /v1/agent/investigations/:id/runs';
    const cancel = `${starts}/:runId/cancel`;
    const run: Readonly<Record<string, AuditRule>> = { [cancel]: { releases: 'source', none: 'asks a run to stop' }, [starts]: { releases: 'source', events: [{ name: 'agent.run.closed', path: 'durable' }] } };
    expect(eventProblems([cancel], { [cancel]: { success: [{ events: [read('agent.run.closed')] }] } }, run)).toEqual([]);
    expect(eventProblems([cancel], { [cancel]: { success: [{ events: [read('a.done')] }] } }, run)).toEqual([`${cancel}: expects a.done durable, which the table does not say`]);
    const beginning: Readonly<Record<string, AuditRule>> = { ...run, [starts]: { releases: 'source', events: ['agent.run.started', 'request.replay'].map((name) => ({ name, path: 'durable' })) } };
    expect(eventProblems([cancel], { [cancel]: { success: [{ events: [read('agent.run.started'), read('request.replay')] }] } }, beginning)).toEqual([
      `${cancel}: expects agent.run.started durable, which the table does not say`,
      `${cancel}: expects request.replay durable, which the table does not say`,
    ]);
  });

  it('names for each event left to a unit test one that is declared', () => {
    const read = (file: string) => readFileSync(fileURLToPath(new URL(`../../../${file}`, import.meta.url)), 'utf8');
    for (const { test } of Object.values(PROVED_BY_A_UNIT_TEST)) expect(declaresNamed(test, read), test.title).toBe(true);
  });

  it('names a row with no call, and a call with no row', () => {
    expect(eventProblems(rows, { 'POST /a': sound['POST /a'], 'GET /c': { success: [{ events: [] }] } }, RULES)).toEqual(['GET /b: no call', 'GET /c: a call with no row']);
  });

  it.each([
    ['another action', { ...done, action: 'a.other' }],
    ['another path', { ...done, path: 'queued' as const }],
    ['a partial result of another action', { ...done, action: 'a.other', result: 'partial' as const }],
  ])('names an expected event of %s', (_what, event) => {
    expect(eventProblems(rows, { ...sound, 'POST /a': { success: [{ events: [event] }] } }, RULES)).toContain(`POST /a: expects ${event.action} ${event.path}, which the table does not say`);
  });

  it('names an event of a row that no call expects, and an event expected of a row that has none', () => {
    expect(eventProblems(rows, { 'POST /a': { success: [{ events: [] }] }, 'GET /b': { success: [{ events: [done] }] } }, RULES)).toEqual(['POST /a: no call expects a.done privileged', 'GET /b: expects a.done privileged, which the table does not say']);
  });
});

describe('a refused call that records something as done', () => {
  const refusedWith = (event: Expected) => ({ ...sound, 'POST /a': { success: [{ events: [done] }], refusal: [{ events: [event] }] } });

  it('is held to the events of its route, as a call that succeeds is', () => {
    expect(eventProblems(rows, refusedWith(done), RULES)).toEqual([]);
    expect(eventProblems(rows, refusedWith({ ...done, action: 'b.done' }), RULES)).toEqual(['POST /a: expects b.done privileged, which the table does not say']);
  });
});

describe('an event no call reaches', () => {
  it('is not asked of a call', () => {
    expect(eventProblems(rows, { ...sound, 'POST /a': { success: [{ events: [] }] } }, RULES, { 'POST /a': ['a.done privileged'] })).toEqual([]);
  });

  it.each([
    ['one a call expects', { 'POST /a': ['a.done privileged'] }, 'POST /a: a.done privileged is said to be reached by no call, and is not so'],
    ['one the row does not list', { 'GET /b': ['a.done durable'] }, 'GET /b: a.done durable is said to be reached by no call, and is not so'],
  ])('is named when it is %s', (_what, unreached, problem) => {
    expect(eventProblems(rows, sound, RULES, unreached)).toEqual([problem]);
  });
});

describe('the groups of the route rows', () => {
  it('hold each route of the table once', () => {
    expect(groupProblems(Object.keys(ROUTE_RULES), ROUTE_GROUPS)).toEqual([]);
  });

  it('name a route in no group, one in two, and a row that is no route', () => {
    const groups = { one: { calls: 'pending', rows: ['GET /b', 'GET /gone'] }, two: { calls: 'pending', rows: ['GET /b'] } };
    expect(groupProblems(rows, groups)).toEqual(['POST /a: in no group', 'GET /b: in two groups', 'GET /gone: a group row that is not a route of the table']);
  });

  it('name a file that holds their calls, or are pending', () => {
    const files = Object.values<RouteGroup>(ROUTE_GROUPS).flatMap((group) => (group.calls === 'pending' ? [] : [group.calls]));
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => !existsSync(fileURLToPath(new URL(file, import.meta.url))))).toEqual([]);
  });
});

describe('the check of the calls against the events table', () => {
  const guide = ['| `a.done` | success | privileged | `a.ts` | Why. |', '| `a.refused` | denied | queued | `a.ts` | Why. |', '| `a.read` | any | durable | `a.ts` | Why. |'].join('\n');
  const refused: Expected = { action: 'a.refused', result: 'denied', path: 'queued' };
  const calls = (refusal: readonly Expected[]) => ({ 'POST /a': { success: [{ events: [done] }], refusal: [{ events: refusal }] } });
  const unsaid = (event: Expected) => [`POST /a: expects ${event.action} ${event.result} ${event.path}, which the events table does not say`];

  const rules: Readonly<Record<string, AuditRule>> = {
    'POST /a': { releases: 'application', events: [{ name: 'a.done', path: 'privileged' }] },
    'GET /a': { releases: 'application', none: 'nothing of note' },
  };
  const problemsOf = (found: Parameters<typeof documentProblems>[1], notRefused: Readonly<Record<string, string>> = {}, refusedUnder: Readonly<Record<string, readonly string[]>> = { 'POST /a': ['a.refused', 'a.read'] }, callerOnly: Readonly<Record<string, string>> = {}) =>
    documentProblems(['POST /a'], found, guide, rules, notRefused, refusedUnder, callerOnly);

  it('accepts refusals the table says under an action of the route, a row of any result included', () => {
    expect(problemsOf(calls([refused, { action: 'a.read', result: 'failed', path: 'durable' }]))).toEqual([]);
  });

  it.each([
    ['a refusal on another path', { ...refused, path: 'durable' as const }],
    ['a refusal of another result', { ...refused, result: 'refused' as const }],
  ])('names %s', (_what, event) => {
    expect(problemsOf(calls([event]))).toEqual(unsaid(event));
  });

  it('names another action of the table put in the place of a refusal of the route', () => {
    const other: Expected = { action: 'a.refused', result: 'denied', path: 'queued' };
    expect(problemsOf(calls([other]), {}, {})).toEqual(['POST /a: refuses with a.refused, which is not an action of this route']);
  });

  it('names a route whose refusals are all of a request that names nobody, unless the route is said to refuse the caller only', () => {
    const nobody = calls([{ action: 'access.denied', result: 'denied', path: 'queued' }]);
    const table = `${guide}\n| \`access.denied\` | denied | queued | \`a.ts\` | Why. |`;
    expect(documentProblems(['POST /a'], nobody, table, rules)).toEqual(['POST /a: no refusal writes an event of this route']);
    expect(documentProblems(['POST /a'], nobody, table, rules, {}, {}, { 'POST /a': 'why' })).toEqual([]);
    expect(problemsOf(calls([refused]), {}, undefined, { 'POST /a': 'why' })).toEqual(['POST /a: is said to refuse the caller only, and a refusal writes an event of its own']);
  });

  it('names a row with no refusal, unless a reason is given, and a reason given for a row that has one', () => {
    const successOnly = { 'POST /a': { success: [{ events: [done] }] } };
    expect(problemsOf(successOnly)).toEqual(['POST /a: no call that is refused']);
    expect(problemsOf(successOnly, { 'POST /a': 'why' })).toEqual([]);
    expect(problemsOf(calls([refused]), { 'POST /a': 'why' })).toEqual(['POST /a: is said to have no refusal, and has a call that is refused']);
  });

  it('takes the refusals a paragraph keeps outside the table as queued and denied, and no name of another paragraph', () => {
    const said = documentedEvents('Recorded under `a.read` and `b.read`: these are listed here and not in the table above.\n\nAnother paragraph names `c.read`.');
    expect(said).toEqual([
      { action: 'a.read', result: 'denied', path: 'queued' },
      { action: 'b.read', result: 'denied', path: 'queued' },
    ]);
  });

  it('reads the events table of the public guide', () => {
    const table = documentedEvents(readFileSync(fileURLToPath(new URL('../../../docs/audit-events.md', import.meta.url)), 'utf8'));
    expect(table).toContainEqual({ action: 'access.denied', result: 'denied', path: 'queued' });
    expect(table.length).toBeGreaterThan(150);
  });
});
