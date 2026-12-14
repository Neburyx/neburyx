import { createHash, randomBytes } from 'node:crypto';
import type { SignInCookie } from '@neburyx/contracts';
import { readCookie } from '../request-proof/cookies.js';

const NAME = 'nbx_oidc_out';
const BYTES = 32;
const LIFETIME_SECONDS = 60;
const MAX_HELD = 1000;
const VALUE = /^[A-Za-z0-9_-]{43}$/;

const nameOf = (https: boolean): string => (https ? `__Host-${NAME}` : NAME);
const hashOf = (value: string): string => createHash('sha256').update(value).digest('base64url');

function cookie(value: string, maxAgeSeconds: number, https: boolean): SignInCookie {
  return { name: nameOf(https), value, path: '/', httpOnly: true, secure: https, sameSite: 'strict', maxAgeSeconds };
}

export const clearedSignOutCookie = (https: boolean): SignInCookie => cookie('', 0, https);

export const readSignOutValue = (header: string | undefined, https: boolean): string | undefined => readCookie(header, nameOf(https), (value) => VALUE.test(value));

/** One-time values that let the browser that has just signed out here be sent on to sign out at the provider. Lost at a restart. */
export interface SignOutPasses {
  /** The cookie that carries a new value. When as many are held as may be, the oldest gives way. */
  issue(): SignInCookie;
  /** True once for a value issued within the last minute. */
  take(value: string): boolean;
}

export function createSignOutPasses({ https, now = () => Date.now(), limit = MAX_HELD }: { readonly https: boolean; readonly now?: () => number; readonly limit?: number }): SignOutPasses {
  const held = new Map<string, number>();
  return {
    issue: () => {
      const at = now();
      for (const [hash, expiresAt] of held) if (expiresAt <= at || held.size >= limit) held.delete(hash);
      const value = randomBytes(BYTES).toString('base64url');
      held.set(hashOf(value), at + LIFETIME_SECONDS * 1000);
      return cookie(value, LIFETIME_SECONDS, https);
    },
    take: (value) => {
      const hash = hashOf(value);
      const expiresAt = held.get(hash);
      held.delete(hash);
      return expiresAt !== undefined && expiresAt > now();
    },
  };
}
