const MAX_LENGTH = 2048;
/** A browser or a proxy may read these as something else than what was judged here. */
const DOUBTFUL = /[\\\u0000-\u001f\u007f-\u009f]|%2f|%5c|%2e/i;
/** The pages of the web app a person can come back to; a new page is added here, and until then answers `/`. */
const PAGES = /^\/(?:|investigations|search|patterns|sources|(?:assistant|explore)(?:\/[^/]+)?|[^/]+\/entity\/[^/]+\/[^/]+)\/?$/;
/** The fields of a page's address that are kept: choices of the app's own. What a person typed, a filter's text, is not. */
const QUERY_FIELDS = new Set(['source', 'type', 'mode', 'status', 'deleted', 'tab']);
const QUERY_VALUE = /^[A-Za-z0-9_.:-]{1,64}$/;
/** The value of one sign-in attempt, which the start page's address carries back for the tab that started it: 128 bits as unpadded base64url. */
const REFERRAL = /^[A-Za-z0-9_-]{22}$/;
/** A link to an entity starts with the ID of its source, which is none of these. */
const NOT_SOURCES = /^\/(v1|signin|healthz|readyz|invite)(\/|$)/;

/**
 * Where to send a person after their sign-in: the path they came from when it is a page of the web app on the public origin, with the fields of its query that
 * are kept, and `/` for anything else. The start page also keeps a `referral` value of its form, given once. A fragment is dropped: no page reads one but the invite's, where it is a credential.
 * A path that starts with two slashes names another host, also when resolving dot segments is what made it so.
 */
export function returnPathOf(asked: string | undefined, publicOrigin: string): string {
  if (asked === undefined || !asked.startsWith('/') || DOUBTFUL.test(asked) || !URL.canParse(asked, publicOrigin)) return '/';
  const url = new URL(asked, publicOrigin);
  if (url.origin !== publicOrigin || url.pathname.startsWith('//')) return '/';
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return '/';
  }
  const fields = [...url.searchParams].filter(([name, value]) => QUERY_FIELDS.has(name) && QUERY_VALUE.test(value));
  const [referral, ...others] = url.searchParams.getAll('referral');
  if (url.pathname === '/' && referral !== undefined && others.length === 0 && REFERRAL.test(referral)) fields.push(['referral', referral]);
  const query = new URLSearchParams(fields).toString();
  const kept = query === '' ? url.pathname : `${url.pathname}?${query}`;
  return !PAGES.test(url.pathname) || NOT_SOURCES.test(path) || kept.length > MAX_LENGTH ? '/' : kept;
}
