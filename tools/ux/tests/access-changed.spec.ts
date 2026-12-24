import { expect, test, type BrowserContext, type Route } from '@playwright/test';
import { canvasOf, openWithDraft } from './support/workspace.ts';

const IDS = ['AC-1', 'AC-2', 'AC-3'];

/** Answers the read of a saved investigation as it is answered to a person who is shown less than when the draft was saved. */
async function narrowedSince(context: BrowserContext): Promise<void> {
  await context.route((url) => /^\/v1\/investigations\/[0-9a-f-]{36}$/.test(url.pathname), async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...((await response.json()) as object), accessChanged: true } });
  });
}

test('a saved view opened under narrower access says so above the canvas, names nothing and takes no focus', async ({ page, context }) => {
  await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  await narrowedSince(context);
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
  const banner = page.getByRole('region', { name: 'Request status' });
  await expect(banner).toHaveText('Access changedYour access changed since this view was saved.It is shown as you may see it now.');
  await expect(banner).toHaveClass(/status-banner--caution/);
  await expect(banner.getByRole('button')).toHaveCount(0);
  await expect(page.locator('body')).toBeFocused();
  // the banner sits above the canvas, across the width of the workspace, as the frame draws it
  const [box, canvas, viewport] = [await banner.boundingBox(), await canvasOf(page).boundingBox(), page.viewportSize()];
  expect(box && canvas && box.y + box.height <= canvas.y + 1).toBe(true);
  expect(box && viewport && box.x + box.width).toBe(viewport?.width);
  await test.info().attach('access-changed', { body: await page.screenshot(), contentType: 'image/png' });
});
