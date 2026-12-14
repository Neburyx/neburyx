const MAX_LENGTH = 2048;
/** A browser or a proxy may read these as something else than what was judged here. */
const DOUBTFUL = /[\\\u0000-\u001f\u007f-\u009f]|%2f|%5c|%2e/i;
/** The pages of the web app a person can come back to; a new page is added here, and until then answers `/`. */
const PAGES = /^\/(?:|investigations|search|patterns|sources|(?:assistant|explore)(?:\/[^/]+)?|[^/]+\/entity\/[^/]+\/[^/]+)\/?$/;
/** A link to an entity starts with the ID of its source, which is none of these. */
const NOT_SOURCES = /^\/(v1|signin|healthz|readyz|invite)(\/|$)/;

/**
 * Where to send a person after their sign-in: the path and query they came from when they are a page of the web app on the public origin, and `/` for anything
 * else. A fragment is dropped: no page reads one but the invite's, where it is a credential.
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
  const kept = `${url.pathname}${url.search}`;
  return !PAGES.test(url.pathname) || NOT_SOURCES.test(path) || kept.length > MAX_LENGTH ? '/' : kept;
}
