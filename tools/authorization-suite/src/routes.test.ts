import { readFileSync } from 'node:fs';
import { declares, MAY_NOT_RUN } from '@neburyx/test-register';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ROUTE_RULES } from '../../../services/api/src/audit/route-rules.js';
import { PATHS, ROUTE_LIST_TEST } from './paths.ts';
import { routeProblems, type Rules } from './routes.ts';

describe('the routes of the application', () => {
  it('are each on a read path, or listed as releasing nothing of a source', () => {
    expect(Object.keys(ROUTE_RULES).length).toBeGreaterThan(80);
    expect(routeProblems(ROUTE_RULES)).toEqual([]);
  });

  it('are taken from a list that a test holds to the registered routes', () => {
    const test = readFileSync(new URL(`../../../${ROUTE_LIST_TEST}`, import.meta.url), 'utf8');
    for (const title of ['has a row for every registered route, a HEAD following its GET', 'has no row for a route that is not registered']) expect(declares(test, title), title).toBe(true);
    expect(MAY_NOT_RUN.test(test)).toBe(false);
  });

  it('are all in that list: none of the operations of the contract is missing', () => {
    const { paths } = z.looseObject({ paths: z.record(z.string(), z.record(z.string(), z.unknown())) }).parse(JSON.parse(readFileSync(new URL('../../../packages/contracts/openapi.json', import.meta.url), 'utf8')));
    const documented = Object.entries(paths).flatMap(([path, operations]) => Object.keys(operations).filter((method) => method !== 'head').map((method) => `${method.toUpperCase()} ${path.replace(/\{([A-Za-z]+)\}/g, ':$1')}`));
    expect(documented.length).toBeGreaterThan(80);
    expect(documented.filter((route) => ROUTE_RULES[route] === undefined)).toEqual([]);
  });

  it('give each read path a route', () => {
    expect(Object.entries(PATHS).filter(([, routes]) => routes.length === 0).map(([path]) => path)).toEqual([]);
  });

  it('are reported when one is on no list, listed twice, listed and gone, or wrongly excused', () => {
    expect(routeProblems({ ...ROUTE_RULES, 'GET /v1/new': { releases: 'source' } })).toEqual(['GET /v1/new is on no read path and is not listed as releasing nothing']);
    const listed = { paths: { a: ['GET /a', 'GET /gone'], b: ['GET /a'] }, releasingNothing: { 'GET /c': '', 'GET /d': 'a probe' } };
    const rules: Rules = { 'GET /a': { releases: 'source' }, 'GET /c': { releases: 'nothing' }, 'GET /d': { releases: 'source' } };
    expect(routeProblems(rules, listed)).toEqual([
      'GET /a is listed twice',
      'GET /gone is listed and the application registers no such route',
      'GET /c is listed as releasing nothing with no reason',
      'GET /d is listed as releasing nothing and its audit rule says it releases source data',
    ]);
  });
});
