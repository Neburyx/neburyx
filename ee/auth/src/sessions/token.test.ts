import { describe, expect, it } from 'vitest';
import { hashSessionToken, isSessionToken, newSessionToken } from './token.js';

describe('a session token', () => {
  it('is the base64url text of 32 bytes, different each time', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newSessionToken()));

    expect(tokens.size).toBe(200);
    for (const token of tokens) expect(isSessionToken(token)).toBe(true);
  });

  it('accepts every text the 32 bytes can have and no other', () => {
    for (let last = 0; last < 256; last += 1) expect(isSessionToken(Buffer.alloc(32, last).toString('base64url'))).toBe(true);
    for (const other of ['A'.repeat(42), 'A'.repeat(44), `${'A'.repeat(42)}B`, `${'A'.repeat(42)}=`, `${'A'.repeat(42)}+`, '']) expect(isSessionToken(other)).toBe(false);
  });

  it('is stored as its SHA-256', () => {
    expect(hashSessionToken('abc').toString('hex')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
