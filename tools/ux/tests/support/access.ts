import type { BrowserContext, Page } from '@playwright/test';

/** The access a signed-in server names for each source it lists, and puts on what it reads from one. A signed-in record without it reads as a source the server could decide no access on. */
export const ACCESS = 'x'.repeat(43);

export const withAccess = <T>(sources: readonly T[]): (T & { access: string })[] => sources.map((source) => ({ ...source, access: ACCESS }));

const READS = /^\/v1\/(investigations\/[0-9a-f-]{36}|entities\/.+|graph\/read-refs)$/;

/** The open of an entity answers a `POST`; a `GET` of this path is the list, whose answer names no access of its own. */
const OPEN = '/v1/investigations';

/**
 * Puts that access on the reads of a source a page makes. A spec's own route for one of them, registered later, answers instead and puts it on itself. Register this before a route that refuses,
 * so that the refusal is asked first.
 */
export async function readUnderAccess(target: Page | BrowserContext): Promise<void> {
  await target.route((url) => READS.test(url.pathname) || url.pathname === OPEN, async (route) => {
    const method = route.request().method();
    const path = new URL(route.request().url()).pathname;
    const reads = path === OPEN ? method === 'POST' : method === 'GET' || path === '/v1/graph/read-refs';
    if (!reads) return route.fallback();
    try {
      const response = await route.fetch();
      if (!response.ok()) return await route.fulfill({ response });
      return await route.fulfill({ response, json: { ...((await response.json()) as object), access: ACCESS } });
    } catch (error) {
      // a read can still be here when its test is over, with the page closed or what was fetched disposed; any other failure is one
      const gone = route.request().frame().page().isClosed() || String(error).includes('Response has been disposed');
      if (!gone) throw error;
    }
  });
}
