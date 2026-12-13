import { createHash, randomBytes } from 'node:crypto';
import type { SignInCookie } from '@neburyx/contracts';
import { readCookie } from '../request-proof/cookies.js';

const NAME = 'nbx_oidc';
const BYTES = 32;
const MAX_AGE_SECONDS = 600;
const VALUE = /^[A-Za-z0-9_-]{43}$/;

const nameOf = (https: boolean): string => (https ? `__Host-${NAME}` : NAME);

/** `Lax`, not `Strict`: the provider sends the browser back from another site, and this cookie must come with it. */
function cookie(value: string, maxAgeSeconds: number, https: boolean): SignInCookie {
  return { name: nameOf(https), value, path: '/', httpOnly: true, secure: https, sameSite: 'lax', maxAgeSeconds };
}

export const newBindingValue = (): string => randomBytes(BYTES).toString('base64url');

export const bindingHashOf = (value: string): string => createHash('sha256').update(value).digest('base64url');

export const bindingCookie = (value: string, https: boolean): SignInCookie => cookie(value, MAX_AGE_SECONDS, https);

/** The same attributes as when it was set, so that the browser drops it. */
export const clearedBindingCookie = (https: boolean): SignInCookie => cookie('', 0, https);

/** The value of the one binding cookie of this form; undefined when there is none or more than one. */
export const readBindingValue = (header: string | undefined, https: boolean): string | undefined => readCookie(header, nameOf(https), (value) => VALUE.test(value));
