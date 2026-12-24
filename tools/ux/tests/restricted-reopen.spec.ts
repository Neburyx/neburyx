import { expect, test, type BrowserContext, type Route } from '@playwright/test';
import { investigationResponseSchema, readRefsResponseSchema } from '@neburyx/contracts';
import { canvasOf, openWithDraft } from './support/workspace.ts';

const IDS = ['AC-1', 'AC-2', 'AC-3'];
const CHANGED = 'Your access changed while this was being read.';

interface Reads {
  /** How many of the next reads of the stored references find one entity fewer than the saved answer holds. */
  short: number;
  made: number;
}

/** Stands for a server that answers a saved investigation as not reusable, and whose next reads by reference may find less than that answer holds. */
async function restricted(context: BrowserContext): Promise<Reads> {
  const reads: Reads = { short: 0, made: 0 };
  await context.route((url) => /^\/v1\/investigations\/[0-9a-f-]{36}$/.test(url.pathname), async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const read = investigationResponseSchema.parse(await response.json());
    return route.fulfill({ response, json: { ...read, reusable: false } });
  });
  await context.route((url) => url.pathname === '/v1/graph/read-refs', async (route: Route) => {
    reads.made += 1;
    if (reads.short === 0) return route.fallback();
    reads.short -= 1;
    const response = await route.fetch();
    const found = readRefsResponseSchema.parse(await response.json());
    const [, ...nodes] = found.nodes;
    const gone = found.nodes.slice(0, 1).map((node) => node.ref);
    return route.fulfill({ response, json: { ...found, nodes, missing: { ...found.missing, entities: [...found.missing.entities, ...gone] } } });
  });
  return reads;
}

test('a saved investigation that reads short once is read again and shows everything, saying nothing was missing', async ({ page, context }) => {
  await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  const reads = await restricted(context);
  reads.short = 1;
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
  expect(reads.made).toBe(2);
  await expect(page.getByText(/no longer in|not found/i)).toHaveCount(0);
});

test('one that reads short twice draws nothing and offers to try again from the keyboard, which then shows it', async ({ page, context }) => {
  await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  const reads = await restricted(context);
  reads.short = 2;
  await page.reload();
  await expect(page.getByText(CHANGED)).toBeVisible();
  expect(reads.made).toBe(2);
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '0');
  await expect(page.getByText(/AC-\d/)).toHaveCount(0);
  const again = page.getByRole('button', { name: 'Try again' });
  await again.focus();
  await expect(again).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
});
