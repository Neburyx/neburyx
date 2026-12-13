const MAX_LENGTH = 2048;
/** A browser or a proxy may read these as something else than what was judged here. */
const DOUBTFUL = /[\\\u0000-\u001f\u007f-\u009f]|%2f|%5c|%2e/i;
/** The API and its probes are not pages, and a person who just signed in is not sent to sign in. */
const NOT_PAGES = /^\/(v1|signin|healthz|readyz)(\/|$)/;

/**
 * Where to send a person after their sign-in: the path they came from when it is a page of the web app on the public origin, and `/` for anything else.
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
  const kept = `${url.pathname}${url.search}${url.hash}`;
  return NOT_PAGES.test(path) || kept.length > MAX_LENGTH ? '/' : kept;
}
