/** What the fragment of an invite address holds. */
export type LinkFragment = { readonly kind: 'token'; readonly token: string } | { readonly kind: 'none' } | { readonly kind: 'malformed' };

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const KEY = '#t=';

/** Reads the token of a link from the fragment, which browsers never send to a server. Anything else after `#t=` is a link that cannot be used. */
export function readLinkFragment(hash: string): LinkFragment {
  if (!hash.startsWith(KEY)) return { kind: 'none' };
  const token = hash.slice(KEY.length);
  return TOKEN.test(token) ? { kind: 'token', token } : { kind: 'malformed' };
}
