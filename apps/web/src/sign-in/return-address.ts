import { matchPath } from 'react-router';
import { DEEP_LINK_ROUTE } from '../investigations/deep-link.js';

const RETURN_KEY = 'neburyx-return';
const ENDED_KEY = 'neburyx-session-ended';
const STAYS = 'stays';

/** The pages a person can be sent back to. An address of the server, or of a page that takes a one-time link, is not among them. */
const PAGES = ['/', '/investigations', '/search', '/patterns', '/sources', `/${DEEP_LINK_ROUTE}`, '/assistant', '/assistant/:investigationId', '/explore', '/explore/:investigationId'];

/** The address when it is a page of this application other than sign-in; anything else is not followed. */
export function ownPath(address: string | null | undefined, origin: string = window.location.origin): string | undefined {
  if (address === null || address === undefined || !address.startsWith('/')) return undefined;
  try {
    const url = new URL(address, origin);
    if (url.origin !== origin || url.pathname.startsWith('//') || url.pathname.startsWith('/v1/')) return undefined;
    if (!PAGES.some((page) => matchPath({ path: page, end: true }, url.pathname) !== null)) return undefined;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return undefined;
  }
}

/** This tab's storage; a browser that refuses it opens the start page after sign-in and shows no notice. */
function inTab<T>(use: (storage: Storage) => T): T | undefined {
  try {
    return use(window.sessionStorage);
  } catch {
    return undefined;
  }
}

/** Keeps the page a signed-out person asked for until they have signed in. */
export function keepReturn(address: string): void {
  inTab((storage) => {
    const page = ownPath(address);
    if (page === undefined) storage.removeItem(RETURN_KEY);
    else storage.setItem(RETURN_KEY, page);
  });
}

/** The page kept for after sign-in, left in place: a sign-in that fails at the provider is tried again for the same page. */
export function keptReturn(): string | undefined {
  return ownPath(inTab((storage) => storage.getItem(RETURN_KEY)));
}

/** Marks that the session of this tab ended, so that sign-in says so. `stays`: sign-in shows even if the server still names a person. */
export function markSessionEnded(stays = false): void {
  inTab((storage) => storage.setItem(ENDED_KEY, stays ? STAYS : '1'));
}

export function sessionEndedMark(): boolean {
  return (inTab((storage) => storage.getItem(ENDED_KEY)) ?? null) !== null;
}

export function staysSignedOut(): boolean {
  return inTab((storage) => storage.getItem(ENDED_KEY)) === STAYS;
}

export function forgetSessionEnded(): void {
  inTab((storage) => storage.removeItem(ENDED_KEY));
}

/** Where to go after a sign-in, given once; what was kept is forgotten with it. */
export function takeReturn(): string {
  const kept = inTab((storage) => {
    const address = storage.getItem(RETURN_KEY);
    storage.removeItem(RETURN_KEY);
    storage.removeItem(ENDED_KEY);
    return address;
  });
  return ownPath(kept) ?? '/';
}
