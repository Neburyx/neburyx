import { canCarryInPath, LINK_SOURCE_ID, MAX_CASE_REF_LENGTH, MAX_LINK_ADDRESS_LENGTH, MAX_LINK_EXPIRES_LENGTH, MAX_LINK_SIGNATURE_LENGTH, MAX_STABLE_ID_LENGTH, pathSegmentOf, valueOfPathSegment } from '@neburyx/contracts';

export interface DeepLink {
  readonly sourceId: string;
  readonly entityType: string;
  readonly stableId: string;
  readonly caseRef?: string;
  /** The expiry and signature of a signed link, as the address holds them once decoded. */
  readonly expires?: string;
  readonly signature?: string;
}

/** `damaged` is a referral that cannot be read: an address of this app with the path of a deep link and something wrong in it. `path` is that address, for the page that says so. */
export type ReadLink = { readonly ok: true; readonly link: DeepLink } | { readonly ok: false; readonly reason: 'malformed' | 'foreign' } | { readonly ok: false; readonly reason: 'damaged'; readonly path: string };

const DEEP_LINK_ENTITY_SEGMENT = 'entity';
const PARAMETERS = [
  ['caseRef', MAX_CASE_REF_LENGTH],
  ['expires', MAX_LINK_EXPIRES_LENGTH],
  ['signature', MAX_LINK_SIGNATURE_LENGTH],
] as const;
type Parameters = Pick<DeepLink, (typeof PARAMETERS)[number][0]>;

/** The route of a deep link, under the start page. */
export const DEEP_LINK_ROUTE = ':sourceId/entity/:entityType/:stableId';

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const PATH = /^\/([^/?#]+)\/entity\/([^/?#]+)\/([^/?#]+)(?:\?([^#]*))?$/;
export const characters = (value: string): number => [...value].length;
const encoded = (value: string): string => encodeURIComponent(pathSegmentOf(value));
const MALFORMED: ReadLink = { ok: false, reason: 'malformed' };
const FOREIGN: ReadLink = { ok: false, reason: 'foreign' };

/** A segment of dots, written plainly or escaped, which a browser removes from an address: one that holds it is not the address it shows. */
const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/i;

/** Whether a path has the shape of a deep link, whatever its parts hold. */
function isReferral(path: string): boolean {
  const [start, source, middle, type, id, ...rest] = path.split('/');
  return start === '' && middle === DEEP_LINK_ENTITY_SEGMENT && [source, type, id].every((segment) => segment !== undefined && segment !== '' && !DOT_SEGMENT.test(segment)) && rest.every((segment) => segment === '');
}

function decoded(segment: string): string | undefined {
  try {
    return valueOfPathSegment(decodeURIComponent(segment));
  } catch {
    return undefined;
  }
}

/** The query of a link: each known parameter at most once, none empty or over its limit, and no other. */
function parametersOf(query: string | undefined): Parameters | undefined {
  const read: { -readonly [name in keyof Parameters]: string } = {};
  for (const pair of query === undefined ? [] : query.split('&')) {
    const at = pair.indexOf('=');
    const known = PARAMETERS.find(([name]) => at >= 0 && pair.slice(0, at) === name);
    if (known === undefined || read[known[0]] !== undefined) return undefined;
    const [name, longest] = known;
    try {
      // a `+` stays a `+`: a value is percent-decoded once, as a segment of the path is
      const value = decodeURIComponent(pair.slice(at + 1));
      if (value === '' || characters(value) > longest) return undefined;
      read[name] = value;
    } catch {
      return undefined;
    }
  }
  return read;
}

/** Reads text as a link of this app: a path, or an address of `origin`; the host of anything else is never followed. */
export function readDeepLink(text: string, origin: string): ReadLink {
  const trimmed = text.trim();
  if (trimmed.includes('\\') || trimmed.startsWith('//')) return FOREIGN;
  // before anything is decoded
  if (trimmed.length > MAX_LINK_ADDRESS_LENGTH) return MALFORMED;
  let local = trimmed;
  if (SCHEME.test(trimmed)) {
    let address: URL;
    try {
      address = new URL(trimmed);
    } catch {
      return FOREIGN;
    }
    if ((address.protocol !== 'http:' && address.protocol !== 'https:') || address.origin !== origin) return FOREIGN;
    local = `${address.pathname}${address.search}${address.hash}`;
  } else if (!trimmed.startsWith('/')) {
    return MALFORMED;
  }
  // the page of a link does not read a fragment, so neither does this
  const [address = ''] = local.split('#', 1);
  if (!isReferral(address.split('?', 1)[0] ?? '')) return MALFORMED;
  const damaged: ReadLink = { ok: false, reason: 'damaged', path: address };
  const matched = PATH.exec(address);
  if (matched === null) return damaged;
  const [, sourceId, rawType, rawId, query] = matched;
  const entityType = decoded(rawType ?? '');
  const stableId = decoded(rawId ?? '');
  const parameters = parametersOf(query);
  if (sourceId === undefined || !LINK_SOURCE_ID.test(sourceId) || entityType === undefined || stableId === undefined || parameters === undefined) return damaged;
  // the reference is counted in UTF-16 code units, as the contract and `linkFor` count it
  if (!canCarryInPath(stableId) || characters(entityType) > MAX_STABLE_ID_LENGTH) return damaged;
  return { ok: true, link: { sourceId, entityType, stableId, ...parameters } };
}

/** The path of a link, made with the shared path-segment pair and one percent-encoding. */
export function deepLinkPath(link: DeepLink): string {
  const pairs = PARAMETERS.flatMap(([name]) => {
    const value = link[name];
    return value === undefined ? [] : [`${name}=${encodeURIComponent(value)}`];
  });
  const query = pairs.length === 0 ? '' : `?${pairs.join('&')}`;
  return `/${link.sourceId}/${DEEP_LINK_ENTITY_SEGMENT}/${encoded(link.entityType)}/${encoded(link.stableId)}${query}`;
}
