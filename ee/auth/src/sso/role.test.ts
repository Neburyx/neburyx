import { describe, expect, it } from 'vitest';
import type { IdTokenClaims } from './provider.js';
import { roleOf } from './role.js';

const roles = { administrator: ['admins'], investigator: ['investigators', 'fraud'], viewer: ['viewers'] };
const claims = (more: Record<string, unknown>) => ({ iss: 'https://id.example.test', sub: 's', aud: 'a', iat: 0, exp: 0, ...more }) as IdTokenClaims;

describe('the role of a person’s groups', () => {
  it.each([
    [['viewers'], 'viewer'],
    [['fraud'], 'investigator'],
    [['viewers', 'admins', 'fraud'], 'administrator'],
    [['unmapped', 'viewers'], 'viewer'],
    [['unmapped'], null],
    [['Viewers', 'viewers '], null],
    [[], null],
  ])('is, for %j, %s', (groups, role) => {
    expect(roleOf(claims({ groups }), roles)).toBe(role);
  });

  it.each<readonly [string, Record<string, unknown>]>([
    ['another claim', { roles: ['admins'], memberOf: ['admins'] }],
    ['an object', { groups: { admins: true } }],
    ['a number', { groups: 7 }],
    ['a list with something else in it', { groups: ['admins', 7] }],
    ['a list beside the name of an elsewhere-held list', { groups: ['admins'], _claim_names: { groups: 'src1' } }],
    ['a list beside the mark of a cut list', { groups: ['admins'], hasgroups: true }],
  ])('is none when the mapped group is in %s', (_, more) => {
    expect(roleOf(claims(more), roles)).toBeNull();
  });

  it('is none when no group is mapped to a role', () => {
    expect(roleOf(claims({ groups: ['admins'] }), undefined)).toBeNull();
    expect(roleOf(claims({ groups: ['admins'] }), {})).toBeNull();
  });

  it('is not lost to the mark of another claim', () => {
    expect(roleOf(claims({ groups: ['admins'], _claim_names: { roles: 'src1' }, hasgroups: 'true' }), roles)).toBe('administrator');
  });
});
