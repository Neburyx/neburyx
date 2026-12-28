import { parseEdgeRefSegment, REVEAL_MARKER_HEADER } from '@neburyx/contracts';
import type { ClientState } from '../state/client-state.js';
import type { Fetcher, FetchInit } from './client.js';

/** Which source a request reads: the source itself, or the investigation whose source it is. */
export type RequestSource = { readonly sourceId: string } | { readonly investigationId: string };

/** The marker of the turn of the switch by which the person revealed the source of a request; nothing where they did not. */
export type RevealOf = (source: RequestSource) => string | undefined;

/** `hinted`: nothing in the request says it, so whoever sends it does. */
type Told = 'body' | 'path' | 'reference' | 'investigation' | 'body-investigation' | 'hinted';

/** Every request of the client that takes `mask`, by method and path, with where its source is told (a test holds the list to the API document). */
const READS: Readonly<Record<string, Told>> = {
  '/v1/agent/investigations/:id/runs/:runId': 'investigation',
  '/v1/agent/investigations/:id/runs/:runId/checked-list': 'investigation',
  '/v1/agent/investigations/:id/runs/:runId/continuation': 'investigation',
  '/v1/agent/investigations/:id/runs/:runId/result': 'investigation',
  '/v1/assistant/investigations/:id/thread': 'investigation',
  '/v1/edges/:ref': 'reference',
  '/v1/entities/:sourceId/:type/:stableId': 'path',
  '/v1/evidence-packs/:id': 'hinted',
  '/v1/evidence-packs/:id/download': 'hinted',
  '/v1/exports/:id/download': 'hinted',
  '/v1/investigations/:id/checked-list': 'investigation',
  '/v1/investigations/:id/draft/ai-notes': 'investigation',
  '/v1/investigations/:id/screenings/:screeningId': 'investigation',
};

const SENDS: Readonly<Record<string, Told>> = {
  '/v1/agent/investigations/:id/runs': 'investigation',
  '/v1/agent/investigations/:id/runs/:runId/continuation': 'investigation',
  '/v1/ask': 'body',
  '/v1/ask/continue': 'body',
  '/v1/assistant/turns': 'body',
  '/v1/entities/lookup': 'body',
  '/v1/graph/coverage': 'body',
  '/v1/graph/derived-neighbors': 'body',
  '/v1/graph/expand': 'body',
  '/v1/graph/paths': 'body',
  '/v1/graph/preview-expansion': 'body',
  '/v1/graph/read-refs': 'body',
  '/v1/investigations': 'body',
  '/v1/investigations/:id/checked-lists': 'investigation',
  '/v1/investigations/:id/draft/ai-notes': 'investigation',
  '/v1/investigations/:id/evidence-packs': 'investigation',
  '/v1/investigations/:id/exports': 'investigation',
  '/v1/lookup/prepare': 'body-investigation',
  '/v1/lookup/send': 'hinted',
  '/v1/patterns/:id/run': 'hinted',
  '/v1/patterns/preview': 'body',
  '/v1/patterns/run': 'body',
  '/v1/patterns/validate': 'body',
  '/v1/search/entities': 'body',
  '/v1/search/entities/more': 'body',
  '/v1/summary': 'body',
  '/v1/templates/:id/run': 'body',
};

export const MASKABLE_REQUESTS: ReadonlyArray<{ readonly method: 'GET' | 'POST'; readonly path: string; readonly told: Told }> = [
  ...Object.entries(READS).map(([path, told]) => ({ method: 'GET' as const, path, told })),
  ...Object.entries(SENDS).map(([path, told]) => ({ method: 'POST' as const, path, told })),
];

const ROUTES = MASKABLE_REQUESTS.map(({ method, path, told }) => ({ method, segments: path.split('/'), told }));

const fits = (segment: string, part: string): boolean => segment.startsWith(':') || segment === part;

/** `status` is a route of its own where the ID of a pack would stand; anywhere else it is an ID like any other. */
const PACK_STATUS = '/v1/evidence-packs/status';

const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

function bodyOf(text: string | undefined): Readonly<Record<string, unknown>> | undefined {
  if (text === undefined) return undefined;
  const value: unknown = JSON.parse(text);
  return isObject(value) ? value : undefined;
}

function sourceOf(told: Told, parts: readonly string[], body: Readonly<Record<string, unknown>> | undefined, revealSource: string | undefined): RequestSource | undefined {
  if (told === 'hinted') return revealSource === undefined ? undefined : { sourceId: revealSource };
  if (told === 'path') return { sourceId: decoded(parts[3] ?? '') };
  if (told === 'reference') {
    const sourceId = parseEdgeRefSegment(decoded(parts[3] ?? ''))?.sourceId;
    return sourceId === undefined ? undefined : { sourceId };
  }
  // the investigation is the segment after `investigations`
  if (told === 'investigation') return { investigationId: decoded(parts[parts.indexOf('investigations') + 1] ?? '') };
  const named = body?.[told === 'body' ? 'sourceId' : 'investigationId'];
  if (typeof named !== 'string') return undefined;
  return told === 'body' ? { sourceId: named } : { investigationId: named };
}

const routeOf = (method: string, parts: readonly string[]): (typeof ROUTES)[number] | undefined => ROUTES.find((each) => each.method === method && each.segments.length === parts.length && each.segments.every((segment, index) => fits(segment, parts[index] ?? '')));

/** What a request reads, where its path or what it carries says it. */
export function sourceRead(input: string, init: FetchInit | undefined): RequestSource | undefined {
  const [path = ''] = input.split('?');
  const method = init?.method ?? 'GET';
  const parts = path.split('/');
  const route = routeOf(method, parts);
  if (route !== undefined) return sourceOf(route.told, parts, method === 'GET' ? undefined : bodyOf(init?.body), init?.revealSource);
  // every other path under an investigation or a source names it
  const at = parts.findIndex((part) => part === 'investigations' || part === 'sources');
  const named = at === -1 ? undefined : parts[at + 1];
  if (named === undefined || named === '') return undefined;
  return parts[at] === 'sources' ? { sourceId: decoded(named) } : { investigationId: decoded(named) };
}

/** A route that refuses a request without `mask`: there one that may not say `false` says `true`. */
const NEEDS_MASK = new Set(['GET /v1/investigations/:id/draft/ai-notes']);

interface Sent {
  readonly input: string;
  readonly init: FetchInit;
}

/**
 * The request as it may leave. On a source the person revealed it says it wants no mask, with the marker of its turn. On any other it does not say so: under sign-in those words are what reveals, so `mask=false` is taken out,
 * and the server decides. Nothing for a request that is left as it is.
 */
function rewritten(input: string, init: FetchInit, told: { readonly revealSource?: string | undefined; readonly reveal?: string | undefined }, revealOf: RevealOf, signInRequired: boolean): Sent | undefined {
  const [path = '', query] = input.split('?');
  const method = init.method ?? 'GET';
  const parts = path.split('/');
  if (path === PACK_STATUS) return undefined;
  const route = routeOf(method, parts);
  if (route === undefined) return undefined;
  const params = new URLSearchParams(query);
  const asked = params.get('mask');
  const body = method === 'GET' ? undefined : bodyOf(init.body);
  // a request that asks for the mask keeps it, and a body that is none can carry nothing
  if (method === 'GET' ? asked === 'true' : body === undefined || body['mask'] === true) return undefined;
  const source = sourceOf(route.told, parts, body, told.revealSource);
  const marker = told.reveal ?? (source === undefined ? undefined : revealOf(source));
  if (marker !== undefined) {
    const headers = { ...init.headers, [REVEAL_MARKER_HEADER]: marker };
    if (body !== undefined) return { input, init: { ...init, headers, body: JSON.stringify({ ...body, mask: false }) } };
    return { input: asked === null ? `${input}${query === undefined ? '?' : '&'}mask=false` : input, init: { ...init, headers } };
  }
  const saysFalse = body === undefined ? asked === 'false' : body['mask'] === false;
  if (!signInRequired || !saysFalse) return undefined;
  if (body !== undefined) {
    const { mask: _, ...without } = body;
    return { input, init: { ...init, body: JSON.stringify(without) } };
  }
  if (NEEDS_MASK.has(`${method} ${route.segments.join('/')}`)) params.set('mask', 'true');
  else params.delete('mask');
  const rest = params.toString();
  return { input: rest === '' ? path : `${path}?${rest}`, init };
}

/** Says `mask: false`, with the marker of the turn, on every request that takes `mask`, does not ask for it and reads a source the person revealed, or carries the marker of a reveal being read. It is done as the request is sent, so one sent after the reveal ended says nothing. */
export function revealing(transport: Fetcher, revealOf: RevealOf | undefined, signInRequired = false): Fetcher {
  if (revealOf === undefined) {
    return (input, init) => {
      if (init === undefined) return transport(input);
      const { revealSource: _source, reveal: _reveal, ...sent } = init;
      return transport(input, sent);
    };
  }
  return (input, init) => {
    if (init === undefined) {
      const changed = rewritten(input, {}, {}, revealOf, signInRequired);
      return changed === undefined ? transport(input) : transport(changed.input, changed.init);
    }
    const { revealSource, reveal, ...sent } = init;
    const changed = rewritten(input, sent, { revealSource, reveal }, revealOf, signInRequired);
    return changed === undefined ? transport(input, sent) : transport(changed.input, changed.init);
  };
}

/** What the client state says of the reveals of the session. */
export function revealsOf(state: Pick<ClientState, 'revealOf' | 'sourceOfInvestigation'>): RevealOf {
  return (source) => state.revealOf('sourceId' in source ? source.sourceId : (state.sourceOfInvestigation(source.investigationId) ?? null));
}
