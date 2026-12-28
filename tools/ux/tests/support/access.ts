import type { BrowserContext, Page } from '@playwright/test';

/** The access a signed-in server names for each source it lists, and puts on what it reads from one. A signed-in record without it reads as a source the server could decide no access on. */
export const ACCESS = 'x'.repeat(43);

export const withAccess = <T>(sources: readonly T[]): (T & { access: string })[] => sources.map((source) => ({ ...source, access: ACCESS }));

const READS = /^\/v1\/(investigations\/[0-9a-f-]{36}|entities\/.+|graph\/read-refs)$/;

/** Puts that access on the reads of a source a page makes. A spec's own route for one of them, registered later, answers instead and puts it on itself. */
export async function readUnderAccess(target: Page | BrowserContext): Promise<void> {
  await target.route((url) => READS.test(url.pathname), async (route) => {
    const method = route.request().method();
    if (method !== 'GET' && !route.request().url().includes('/v1/graph/read-refs')) return route.fallback();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    return route.fulfill({ response, json: { ...((await response.json()) as object), access: ACCESS } });
  });
}
