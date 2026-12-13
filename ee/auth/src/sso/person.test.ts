import { describe, expect, it } from 'vitest';
import { personOf } from './person.js';
import type { IdTokenClaims } from './provider.js';

const claims = (more: Record<string, unknown>): IdTokenClaims => ({ iss: 'https://id.example.test', sub: 'subject-1', aud: 'neburyx', iat: 0, exp: 0, ...more });

describe('the person an ID token names', () => {
  it.each([
    ['their name', { name: 'Vik Viewer', preferred_username: 'vik' }, 'Vik Viewer'],
    ['their preferred name when there is no name', { preferred_username: 'vik' }, 'vik'],
    ['their preferred name when the name is blank', { name: '  ', preferred_username: 'vik' }, 'vik'],
    ['the subject when neither is text', { name: 7, preferred_username: null }, 'subject-1'],
    ['the subject when the name is too long', { name: 'a'.repeat(256) }, 'subject-1'],
    ['the subject when the name holds a control character', { name: 'a\u0000b' }, 'subject-1'],
  ])('is shown by %s', (_, more, shown) => {
    expect(personOf(claims(more))?.displayName).toBe(shown);
  });

  it.each([
    ['vik@example.test', 'vik@example.test'],
    ['not an address', null],
    [`${'a'.repeat(320)}@example.test`, null],
    [7, null],
    [undefined, null],
  ])('has the email %s kept as %s', (email, kept) => {
    expect(personOf(claims({ email }))?.email).toBe(kept);
  });

  it('is kept under the issuer and the subject', () => {
    expect(personOf(claims({ name: 'Vik' }))).toEqual({ issuer: 'https://id.example.test', subject: 'subject-1', displayName: 'Vik', email: null });
    expect(personOf(claims({ sub: '𐐷'.repeat(255) }))?.subject).toHaveLength(510);
  });

  it.each(['', 'a'.repeat(256), 'a\u0000b'])('is nobody with a subject that cannot be kept (%#)', (sub) => {
    expect(personOf(claims({ sub }))).toBeUndefined();
  });
});
