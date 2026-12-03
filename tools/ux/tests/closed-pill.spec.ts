import { expect, test, type Page } from '@playwright/test';
import { openFixture } from './support/states.ts';

const header = (page: Page) => page.getByRole('banner', { name: 'Investigation' });
// the pill's own text, whole: a narrow header may show only part of it
const text = async (page: Page): Promise<string> => (await header(page).locator('.header-pill [role="status"]').textContent()) ?? '';

async function closeAndReload(page: Page, id: string): Promise<void> {
  expect((await page.request.post('/__support/set-status', { data: { id, status: 'closed' } })).status()).toBe(200);
  await page.reload();
  await expect(page.locator('.graph-canvas')).toHaveAttribute('data-dev-readout', /.+/);
  await expect(header(page).getByText(/^Closed · read-only/)).toBeVisible();
}

test.describe('the pill of a closed investigation', () => {
  // a fixture stays on the source until a reset, and the specs that open an entity by hand read from it
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('is exactly "Closed · read-only" after each of several reloads nobody has touched', async ({ page }) => {
    const id = await openFixture(page, 'T3');
    await page.waitForTimeout(3000);
    await closeAndReload(page, id);
    // the drawing lays out and fits after the page is shown, and a draft saved before it did holds neither
    for (let reload = 1; reload <= 4; reload += 1) {
      await page.waitForTimeout(3000);
      expect(await text(page), `the pill after reload ${reload}`).toBe('Closed · read-only');
      await page.reload();
      await expect(page.locator('.graph-canvas')).toHaveAttribute('data-dev-readout', /.+/);
    }
  });

  test('adds " · changes not saved" after a real change of the canvas, and not before', async ({ page }) => {
    const id = await openFixture(page, 'T3');
    await page.waitForTimeout(3000);
    await closeAndReload(page, id);
    await page.waitForTimeout(3000);
    expect(await text(page)).toBe('Closed · read-only');
    const canvas = page.locator('.graph-canvas');
    const box = await canvas.boundingBox();
    if (box === null) throw new Error('NO_CANVAS');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -400);
    await expect.poll(() => text(page)).toBe('Closed · read-only · changes not saved');
  });
});
