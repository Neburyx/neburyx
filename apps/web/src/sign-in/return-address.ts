import { matchPath } from 'react-router';
import { ADMIN_AI_PRIVACY_PATH, ADMIN_BUDGETS_PATH, ADMIN_AUDIT_PATH, ADMIN_PATH, ADMIN_SOURCES_PATH, ADMIN_USERS_PATH } from '../shell/navigation.js';
import { DEEP_LINK_ROUTE } from '../investigations/deep-link.js';

const RETURN_KEY = 'neburyx-return';
const ENDED_KEY = 'neburyx-session-ended';
const REFERRAL_KEY = 'neburyx-referral';
const REFERRAL_PARAMETER = 'referral';
const STAYS = 'stays';

/** The pages a person can be sent back to. An address of the server, or of a page that takes a one-time link, is not among them. */
const PAGES = ['/', ADMIN_PATH, ADMIN_SOURCES_PATH, ADMIN_AUDIT_PATH, ADMIN_USERS_PATH, ADMIN_BUDGETS_PATH, ADMIN_AI_PRIVACY_PATH, '/investigations', '/search', '/patterns', '/sources', `/${DEEP_LINK_ROUTE}`, '/assistant', '/assistant/:investigationId', '/explore', '/explore/:investigationId', '/explore/oversight/:investigationId'];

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

/** The value of a return from single sign-on that a deep link asked for: the start page with that parameter exactly once. */
export function referralOf(pathname: string, search: string): string | null {
  const values = pathname === '/' ? new URLSearchParams(search).getAll(REFERRAL_PARAMETER) : [];
  return values.length === 1 ? (values[0] ?? null) : null;
}

/** Keeps the page a signed-out person asked for until they have signed in. */
export function keepReturn(address: string): void {
  const [path = '', query = ''] = address.split('#', 1)[0]?.split('?') ?? [];
  // a return from the provider that found no session is not a page somebody asked for
  const returned = path === '/' && new URLSearchParams(query).has(REFERRAL_PARAMETER);
  inTab((storage) => {
    const held = storage.getItem(REFERRAL_KEY);
    // the return of the last attempt leaves what was kept for the next one; any other return gets the start page
    if (returned && held !== null && referralOf(path, query) === held.split(' ', 1)[0]) return;
    // what was kept goes before anything takes its place, so that a write that fails leaves nothing of an earlier page
    storage.removeItem(RETURN_KEY);
    storage.removeItem(REFERRAL_KEY);
    const page = returned ? undefined : ownPath(address);
    if (page !== undefined) storage.setItem(RETURN_KEY, page);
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
  // the value and the address are one entry, so a value never brings back another address
  const held = inTab((storage) => {
    storage.setItem(REFERRAL_KEY, `${referral} ${page}`);
    return true;
  });
  return held === true ? `/?${REFERRAL_PARAMETER}=${referral}` : undefined;
}

/** The address kept with this value, given once; the start page for any other value. */
export function takeReferred(referral: string): string {
  const held = inTab((storage) => {
    const entry = storage.getItem(REFERRAL_KEY);
    // used once: an entry that cannot be removed gives nothing back
    storage.removeItem(REFERRAL_KEY);
    return entry;
  });
  const [value, page] = (held ?? '').split(' ');
  takeReturn();
  const address = ownPath(page);
  return value === referral && address !== undefined && isLink(address) ? address : '/';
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
