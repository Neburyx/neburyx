import { createHash, randomBytes } from 'node:crypto';

const TOKEN_BYTES = 32;
/** The base64url text of 32 bytes: 43 characters, the last of which carries four bits. */
const TOKEN_FORM = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

export type RandomSource = (size: number) => Buffer;

export function newSessionToken(random: RandomSource = randomBytes): string {
  return random(TOKEN_BYTES).toString('base64url');
}

export function isSessionToken(value: string): boolean {
  return TOKEN_FORM.test(value);
}

export function hashSessionToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}
