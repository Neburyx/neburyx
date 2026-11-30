import { readFileSync } from 'node:fs';
import { expect, type Page, type Request } from '@playwright/test';
import type { Recorded, RequestClass } from '../../src/request-compare.ts';

export { asked, sourceReadCounts, type Recorded } from '../../src/request-compare.ts';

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

const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

/**
 * Records every request to the API from now on, classified. `take` gives what was recorded since the last take. `settled` waits until nothing the page asked is open and,
 * after the answers have been handled for two frames, nothing new has been asked; it goes round again while answers keep starting requests (a read that a read's answer
 * starts), so what an operation asks has been asked. A write the page holds back on a timer (the draft's autosave) is not started yet: pass that timer with the page's
 * clock first.
 */
export function recordRequests(page: Page): { readonly take: () => readonly Recorded[]; readonly settled: () => Promise<void> } {
  let held: Recorded[] = [];
  let started = 0;
  const open = new Set<Request>();
  const done = (request: Request): void => void open.delete(request);
  page.on('request', (request: Request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/v1/')) return;
    open.add(request);
    started += 1;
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
      for (let round = 0; round < 20; round += 1) {
        const before = started;
        await frames(page);
        await expect.poll(() => open.size, { message: 'requests still open' }).toBe(0);
        await frames(page);
        if (started === before && open.size === 0) return;
      }
      throw new Error('REQUESTS_KEEP_STARTING');
    },
  };
}

/** The investigation the page shows now, which a comparison writes as one name. */
export function investigationOf(page: Page): string {
  const id = /\/explore\/([^/?#]+)/.exec(page.url())?.[1];
  if (id === undefined) throw new Error(`NOT_AN_INVESTIGATION: ${page.url()}`);
  return id;
}

/** Fails, naming the operation and each route, when an operation read the source. */
export function expectNoSourceRead(recorded: readonly Recorded[], operation: string): void {
  const reads = recorded.filter((entry) => entry.kind === 'source read');
  if (reads.length > 0) throw new Error(`${operation} read the source: ${reads.map((entry) => `${entry.method} ${entry.route}`).join(', ')}`);
}
