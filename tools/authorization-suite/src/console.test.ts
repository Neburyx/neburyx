import { readFileSync } from 'node:fs';
import { declares } from '@neburyx/test-register';
import { describe, expect, it } from 'vitest';
import { ROUTE_RULES } from '../../../services/api/src/audit/route-rules.js';
import { WRITABLE_SETTING_KEYS } from '../../../services/api/src/settings/keys.js';
import { CONSOLE_OPERATIONS } from '../../../services/api/src/testing/console-inventory.js';
import { consoleProblems } from './console.ts';

describe('the inventory of the console’s operations', () => {
  it('holds every route of the console, and no other than the application registers', () => {
    expect(consoleProblems(ROUTE_RULES, CONSOLE_OPERATIONS)).toEqual([]);
  });

  it('changes each setting', () => {
    const changed = CONSOLE_OPERATIONS.filter((operation) => operation.route === 'PUT /v1/admin/settings/:key').map((operation) => operation.sent({} as never).url);
    expect(changed).toEqual(WRITABLE_SETTING_KEYS.map((key) => `/v1/admin/settings/${key}`));
  });

  it('names tests that exist for the changes that wait', () => {
    const named = CONSOLE_OPERATIONS.flatMap((operation) => (operation.waits !== undefined && 'test' in operation.waits ? [operation.waits.test] : []));
    expect(named.length).toBeGreaterThan(5);
    for (const each of named) {
      const [file = '', title = ''] = each.split(' :: ');
      expect(declares(readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8'), title), each).toBe(true);
    }
  });

  it('is reported when a route of the console is missing, gone, listed twice or stores without a named test', () => {
    const sent = () => ({ method: 'GET', url: '/' }) as const;
    const rules = { 'GET /v1/admin/new': {}, 'GET /v1/opened': { events: [{ name: 'investigation.open.oversight' }] }, 'POST /v1/admin/x': {}, 'GET /v1/me': {}, 'GET /v1/exports/:id': {} };
    expect(consoleProblems(rules, [{ name: 'a', route: 'POST /v1/admin/x', sent }, { name: 'a', route: 'GET /v1/gone', sent }])).toEqual([
      'GET /v1/admin/new is a route of the console and is not in the inventory',
      'GET /v1/opened is a route of the console and is not in the inventory',
      'GET /v1/exports/:id is a route of the console and is not in the inventory',
      'GET /v1/gone is in the inventory and the application registers no such route',
      'a is listed twice',
      'a stores and names no test of a demotion while it waits',
    ]);
  });
});
