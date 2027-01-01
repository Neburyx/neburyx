const NAMES = { session: 'nbx_session', preSession: 'nbx_pre' } as const;
/** A browser accepts a cookie of this prefix only from this host, over TLS, for every path. */
const HOST_PREFIX = '__Host-';

export type CookieKind = keyof typeof NAMES;

export interface SecurityCookie {
  readonly name: string;
  readonly value: string;
  readonly path: '/';
  readonly httpOnly: true;
  readonly sameSite: 'strict';
  readonly secure: boolean;
  /** 0 tells the browser to drop the cookie; absent, it lasts until the browser is closed. */
  readonly maxAgeSeconds?: 0;
}

export function cookieName(kind: CookieKind, https: boolean): string {
  return https ? `${HOST_PREFIX}${NAMES[kind]}` : NAMES[kind];
}

export function setCookie(kind: CookieKind, value: string, https: boolean): SecurityCookie {
  return { name: cookieName(kind, https), value, path: '/', httpOnly: true, sameSite: 'strict', secure: https };
}

export function clearedCookie(kind: CookieKind, https: boolean): SecurityCookie {
  return { ...setCookie(kind, '', https), maxAgeSeconds: 0 };
}

/** Whether the header names that cookie at all, with either form of its name and whatever its value. */
export function namesCookie(header: string | undefined, kind: CookieKind): boolean {
  const names = [cookieName(kind, true), cookieName(kind, false)];
  return header !== undefined && header.split(';').some((part) => names.includes((part.split('=', 1)[0] ?? '').trim()));
}

/** The value of the one cookie of that name; undefined when there is none, more than one, or its text is not of the form. */
export function readCookie(header: string | undefined, name: string, isValid: (value: string) => boolean): string | undefined {
  if (header === undefined) return undefined;
  const values = header.split(';').flatMap((part) => {
    const equals = part.indexOf('=');
    return equals !== -1 && part.slice(0, equals).trim() === name ? [part.slice(equals + 1).trim()] : [];
  });
  const [value, ...others] = values;
  return value !== undefined && others.length === 0 && isValid(value) ? value : undefined;
}
