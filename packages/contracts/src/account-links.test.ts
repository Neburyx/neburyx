import { describe, expect, it } from 'vitest';
import { openedLinkSchema, redeemLinkRequestSchema } from './account-links.js';

const token = 'A'.repeat(43);
const code = '012345';
const takes = (body: unknown): boolean => redeemLinkRequestSchema.safeParse(body).success;
const invite = { token, password: 'p', code, ticket: 't' };
const passwordReset = { token, password: 'p', code };
const authenticatorReset = { token, currentPassword: 'p', code, ticket: 't' };

describe('the link request', () => {
  it('takes each of its four forms', () => {
    for (const body of [{ token }, invite, passwordReset, authenticatorReset]) expect(takes(body), Object.keys(body).join()).toBe(true);
  });

  it('refuses a form that is partial, mixed or has a field that is wrong', () => {
    const bodies = [
      {},
      { token: token.slice(1) },
      { token, password: 'p' },
      { token, code },
      { token, password: 'p', ticket: 't' },
      { token, currentPassword: 'p', code },
      { token, currentPassword: 'p', ticket: 't' },
      { ...invite, currentPassword: 'p' },
      { ...passwordReset, currentPassword: 'p' },
      { ...passwordReset, role: 'administrator' },
      { ...passwordReset, code: '12345' },
      { ...invite, ticket: 't'.repeat(513) },
      { ...authenticatorReset, ticket: '' },
    ];
    for (const body of bodies) expect(takes(body), JSON.stringify(body)).toBe(false);
  });

  it('counts the current password in code points once composed, up to 128', () => {
    for (const currentPassword of ['p'.repeat(128), '\u{1F511}'.repeat(128), 'e\u0301'.repeat(128)]) expect(takes({ ...authenticatorReset, currentPassword })).toBe(true);
    for (const currentPassword of ['p'.repeat(129), '\u{1F511}'.repeat(129), 'e\u0301'.repeat(129)]) expect(takes({ ...authenticatorReset, currentPassword })).toBe(false);
  });
});

describe('the answer of an opening', () => {
  const expiresAt = '2026-01-01T00:00:00.000Z';
  const authenticator = { key: 'A'.repeat(32), uri: 'otpauth://totp/x' };
  const gives = (body: unknown): boolean => openedLinkSchema.safeParse(body).success;

  it('holds what the purpose of the link needs and nothing else', () => {
    expect(gives({ purpose: 'invite', role: 'viewer', expiresAt, authenticator, ticket: 't' })).toBe(true);
    expect(gives({ purpose: 'password_reset', expiresAt })).toBe(true);
    expect(gives({ purpose: 'mfa_reset', expiresAt, authenticator, ticket: 't' })).toBe(true);
    for (const body of [
      { purpose: 'password_reset', expiresAt, authenticator },
      { purpose: 'password_reset', expiresAt, ticket: 't' },
      { purpose: 'password_reset', expiresAt, role: 'viewer' },
      { purpose: 'mfa_reset', expiresAt },
      { purpose: 'mfa_reset', expiresAt, authenticator, ticket: 't', role: 'viewer' },
      { purpose: 'invite', expiresAt, authenticator, ticket: 't' },
      { role: 'viewer', expiresAt, authenticator, ticket: 't' },
    ]) {
      expect(gives(body), JSON.stringify(body)).toBe(false);
    }
  });
});
