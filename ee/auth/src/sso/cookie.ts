import { createHash, randomBytes } from 'node:crypto';
import type { SignInCookie } from '@neburyx/contracts';

const NAME = 'nbx_oidc';
const BYTES = 32;
const MAX_AGE_SECONDS = 600;

/** `Lax`, not `Strict`: the provider sends the browser back from another site, and this cookie must come with it. */
function cookie(value: string, maxAgeSeconds: number, https: boolean): SignInCookie {
  return { name: https ? `__Host-${NAME}` : NAME, value, path: '/', httpOnly: true, secure: https, sameSite: 'lax', maxAgeSeconds };
}

export const newBindingValue = (): string => randomBytes(BYTES).toString('base64url');

export const bindingHashOf = (value: string): string => createHash('sha256').update(value).digest('base64url');

export const bindingCookie = (value: string, https: boolean): SignInCookie => cookie(value, MAX_AGE_SECONDS, https);
