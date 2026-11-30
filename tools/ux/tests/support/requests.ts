import { readFileSync } from 'node:fs';
import { expect, type Page, type Request } from '@playwright/test';

/** What a recorded request is, by its route in the API contract (`packages/contracts/openapi.json`). */
type RequestClass = 'source read' | 'profile read' | 'draft write' | 'other';

export interface Recorded {
  readonly method: string;
  /** The contract's route the path matched, such as `/v1/entities/{sourceId}/{entityType}/{stableId}`. */
  readonly route: string;
  /** The path with its query parameters, sorted, so that two reads that differ only in a parameter (the mask flag, say) are told apart. */
  readonly path: string;
  /** The body, which names the items a read is for. */
  readonly body: string;
  readonly kind: RequestClass;
}

const contract = JSON.parse(readFileSync(new URL('../../../../packages/contracts/openapi.json', import.meta.url), 'utf8')) as { paths: Record<string, Record<string, unknown>> };
const ROUTES = Object.keys(contract.paths).map((route) => ({ route, pattern: new RegExp(`^${route.replace(/\{[^}]+\}/g, '[^/]+')}$`) }));

/**
 * The routes that read the source through the gate: entity, relationship and evidence reads, the canvas's expansions, previews, counts, paths and reads again, the searches,
 * the template and pattern runs, Ask, the summary and an export, which reads its rows again. Each must be a route of the contract.
 */
const SOURCE_READS: readonly string[] = [
  'GET /v1/entities/{sourceId}/{entityType}/{stableId}',
  'POST /v1/entities/lookup',
  'GET /v1/edges/{ref}',
  'GET /v1/source-links/{ref}',
  'POST /v1/search/entities',
  'POST /v1/search/entities/more',
  'POST /v1/graph/preview-expansion',
  'POST /v1/graph/derived-neighbors',
  'POST /v1/graph/coverage',
  'POST /v1/graph/paths',
  'POST /v1/graph/read-refs',
  'POST /v1/graph/expand',
  'POST /v1/templates/{id}/run',
  'POST /v1/patterns/run',
  'POST /v1/patterns/{id}/run',
  'POST /v1/ask',
  'POST /v1/ask/continue',
  'POST /v1/summary',
  'POST /v1/investigations/{id}/exports',
];
for (const read of SOURCE_READS) {
  const [method = '', route = ''] = read.split(' ');
  if (contract.paths[route]?.[method.toLowerCase()] === undefined) throw new Error(`NOT_A_CONTRACT_ROUTE: ${read}`);
}

function classOf(method: string, route: string): RequestClass {
  if (SOURCE_READS.includes(`${method} ${route}`)) return 'source read';
  if (method === 'GET' && route === '/v1/sources/{id}/profile') return 'profile read';
  if (method === 'PUT' && route === '/v1/investigations/{id}/draft') return 'draft write';
  return 'other';
}

const withQuery = (url: URL): string => {
  const query = [...url.searchParams].sort(([one], [other]) => one.localeCompare(other));
  return query.length === 0 ? url.pathname : `${url.pathname}?${new URLSearchParams(query).toString()}`;
};

/**
 * Records every request to the API from now on, classified; `take` gives what was recorded since the last take, and `settled` waits until the page has painted twice and
 * no request it started is still open, so what an operation asks has been asked.
 */
export function recordRequests(page: Page): { readonly take: () => readonly Recorded[]; readonly settled: () => Promise<void> } {
  let held: Recorded[] = [];
  const open = new Set<Request>();
  const done = (request: Request): void => void open.delete(request);
  page.on('request', (request: Request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/v1/')) return;
    open.add(request);
    const route = ROUTES.find((candidate) => candidate.pattern.test(url.pathname))?.route ?? url.pathname;
    held.push({ method: request.method(), route, path: withQuery(url), body: request.postData() ?? '', kind: classOf(request.method(), route) });
  });
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  return {
    take: () => {
      const taken = held;
      held = [];
      return taken;
    },
    settled: async () => {
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await expect.poll(() => open.size, { message: 'requests still open' }).toBe(0);
    },
  };
}

/** Fails, naming the operation and each route, when an operation read the source. */
export function expectNoSourceRead(recorded: readonly Recorded[], operation: string): void {
  const reads = recorded.filter((entry) => entry.kind === 'source read');
  if (reads.length > 0) throw new Error(`${operation} read the source: ${reads.map((entry) => `${entry.method} ${entry.route}`).join(', ')}`);
}

// each start opens an investigation of its own, so its id is not part of what is asked
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** What two ways of doing one thing must ask alike: each request's method, path with its parameters and body; sorted, since reads sent together may arrive in any order. */
export const asked = (recorded: readonly Recorded[]): readonly string[] =>
  recorded
    .filter((entry) => entry.kind !== 'draft write')
    .map((entry) => `${entry.method} ${entry.path} ${entry.body}`.replace(UUID, ':id'))
    .sort();

/** How many times each source read was asked, by method and route. */
export const sourceReadCounts = (recorded: readonly Recorded[]): Readonly<Record<string, number>> =>
  recorded.filter((entry) => entry.kind === 'source read').reduce<Record<string, number>>((counts, entry) => ({ ...counts, [`${entry.method} ${entry.route}`]: (counts[`${entry.method} ${entry.route}`] ?? 0) + 1 }), {});
