import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ROUTE_RULES, type AuditRule } from '../../../services/api/src/audit/route-rules.js';
import { eventProblems, type Expected } from './route-events.js';
import { groupProblems, ROUTE_GROUPS } from './route-groups.js';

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
    const files = Object.values(ROUTE_GROUPS).flatMap((group) => (group.calls === 'pending' ? [] : [group.calls]));
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => !existsSync(fileURLToPath(new URL(file, import.meta.url))))).toEqual([]);
  });
});
