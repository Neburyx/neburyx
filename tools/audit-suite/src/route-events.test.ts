import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ROUTE_RULES, type AuditRule } from '../../../services/api/src/audit/route-rules.js';
import { declaresNamed } from './privileged.js';
import { eventProblems, PROVED_BY_A_UNIT_TEST, type Expected } from './route-events.js';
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
