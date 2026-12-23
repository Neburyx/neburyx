import { matchPath } from 'react-router';
import { DEEP_LINK_ROUTE } from '../investigations/deep-link.js';

const RETURN_KEY = 'neburyx-return';
const ENDED_KEY = 'neburyx-session-ended';
const REFERRAL_KEY = 'neburyx-referral';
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

const isLink = (page: string): boolean => matchPath({ path: `/${DEEP_LINK_ROUTE}`, end: true }, new URL(page, window.location.origin).pathname) !== null;

/** Whether the page kept for after sign-in is the address of a deep link. */
export function keptIsLink(): boolean {
  const page = keptReturn();
  return page !== undefined && isLink(page);
}

/** 128 random bits as unpadded base64url. */
const newReferral = (): string => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

/**
 * The path single sign-on is asked to come back to. Nothing of a deep link is sent: for one, it is the start page with a value of this attempt, which the tab
 * keeps with the address, and `takeReferred` gives the address back for that value alone.
 */
export function returnToAsk(): string | undefined {
  const page = keptReturn();
  if (page === undefined || !isLink(page)) return page;
  const referral = newReferral();
  inTab((storage) => storage.setItem(REFERRAL_KEY, referral));
  return `/?referral=${referral}`;
}

/** The address kept with this value, given once; the start page for any other value. */
export function takeReferred(referral: string): string {
  const held = inTab((storage) => storage.getItem(REFERRAL_KEY));
  const address = takeReturn();
  return held === referral ? address : '/';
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
    storage.removeItem(REFERRAL_KEY);
    storage.removeItem(ENDED_KEY);
    return address;
  });
  return ownPath(kept) ?? '/';
}
