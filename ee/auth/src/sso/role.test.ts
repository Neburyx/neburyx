import { describe, expect, it } from 'vitest';
import type { IdTokenClaims } from './provider.js';
import { groupsClaimOf, roleOf } from './role.js';

const roles = { administrator: ['admins'], investigator: ['investigators', 'fraud'], viewer: ['viewers'] };
const claims = (more: Record<string, unknown>) => ({ iss: 'https://id.example.test', sub: 's', aud: 'a', iat: 0, exp: 0, ...more }) as IdTokenClaims;
const roleFor = (more: Record<string, unknown>, claim?: string) => roleOf(groupsClaimOf(claims(more), claim), roles);

const entries = (count: number) => Array.from({ length: count }, (_, index) => `group-${index}`);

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
    expect(roleFor({ groups })).toBe(role);
  });

  it('is that of a single name given as text', () => {
    expect(groupsClaimOf(claims({ groups: 'fraud' }))).toEqual({ kind: 'read', groups: ['fraud'] });
    expect(roleFor({ groups: 'fraud' })).toBe('investigator');
  });

  it('is read from the configured claim alone', () => {
    expect(roleFor({ roles: ['admins'] }, 'roles')).toBe('administrator');
    expect(roleFor({ groups: ['admins'] }, 'roles')).toBeNull();
    expect(roleFor({ given_name: 'admins', email: 'admins', roles: ['viewers'] }, 'memberOf')).toBeNull();
  });

  it.each(['memberOf', 'constructor', '__proto__', 'toString'])('finds no claim in %s when the token has none of that name', (claim) => {
    expect(groupsClaimOf(claims({ groups: ['admins'] }), claim)).toEqual({ kind: 'absent' });
  });

  it('is none when no group is mapped to a role', () => {
    expect(roleOf({ kind: 'read', groups: ['admins'] }, undefined)).toBeNull();
    expect(roleOf({ kind: 'read', groups: ['admins'] }, {})).toBeNull();
  });
});

describe('a claim that cannot be read', () => {
  it.each<readonly [string, Record<string, unknown>]>([
    ['an object', { groups: { admins: true } }],
    ['a number', { groups: 7 }],
    ['nothing at all', { groups: null }],
    ['a list with a number in it', { groups: ['admins', 7] }],
    ['a list with a list in it', { groups: [['admins']] }],
    ['a list with a name holding a NUL', { groups: ['admins', 'a\u0000b'] }],
    ['a list with a name holding half a character', { groups: ['admins', '\ud800'] }],
  ])('is %s, not a list of names, and gives no role', (_, more) => {
    expect(groupsClaimOf(claims(more))).toEqual({ kind: 'unreadable', cause: 'invalid' });
    expect(roleFor(more)).toBeNull();
  });

  it.each<readonly [string, Record<string, unknown>]>([
    ['a list beside the name of an elsewhere-held list', { groups: ['admins'], _claim_names: { groups: 'src1' } }],
    ['only the name of an elsewhere-held list', { _claim_names: { groups: 'src1' } }],
    ['a list beside the mark of a cut list', { groups: ['admins'], hasgroups: true }],
    ['one name as text beside the mark of a cut list', { groups: 'admins', hasgroups: true }],
    ['only the mark of a cut list', { hasgroups: true }],
  ])('is %s, left out by the provider, and gives no role', (_, more) => {
    expect(groupsClaimOf(claims(more))).toEqual({ kind: 'unreadable', cause: 'left-out' });
    expect(roleFor(more)).toBeNull();
  });

  it.each([
    ['1,000 entries', ['admins', ...entries(999)], 'administrator'],
    ['1,001 entries', ['admins', ...entries(1000)], null],
    ['1,001 entries that repeat one mapped name', Array.from({ length: 1001 }, () => 'admins'), null],
    ['a name of 255 characters', ['admins', '𝔤'.repeat(255)], 'administrator'],
    ['a name of 256 characters', ['admins', 'g'.repeat(256)], null],
    ['a name of one character', ['admins', 'g'], 'administrator'],
    ['an empty name', ['admins', ''], null],
  ])('is bounded: %s', (_, groups, role) => {
    expect(groupsClaimOf(claims({ groups })).kind).toBe(role === null ? 'unreadable' : 'read');
    expect(roleFor({ groups })).toBe(role);
  });

  it('is not made of the mark of another claim', () => {
    expect(roleFor({ groups: ['admins'], _claim_names: { roles: 'src1' }, hasgroups: 'true' })).toBe('administrator');
  });
});
