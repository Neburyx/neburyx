import { expect, test, type Page } from '@playwright/test';

async function openInvestigation(page: Page): Promise<string> {
  await page.goto('/dev/open-entity');
  await page.getByRole('button', { name: 'banking-demo' }).click();
  const form = page.getByRole('form', { name: 'Open an entity' });
  await form.getByLabel('Stable ID').fill('AC-1');
  await form.getByRole('button', { name: 'Open' }).click();
  await expect(page).toHaveURL(/\/explore\/[0-9a-f-]{36}$/);
  return page.url().split('/').pop() ?? '';
}

const menuButton = (page: Page) => page.getByRole('button', { name: 'Investigation menu' });
const banner = (page: Page) => page.getByRole('region', { name: 'Request status' });
const title = (page: Page) => page.getByRole('banner', { name: 'Investigation' }).getByRole('heading', { level: 1 });
const renameElsewhere = async (page: Page, id: string, name: string, expectedVersion: number): Promise<void> => {
  expect((await page.request.put(`/v1/investigations/${id}`, { data: { title: name, expectedVersion } })).status()).toBe(200);
};

test.describe('the record of the investigation on screen, read again twice', () => {
  test('keeps the newer record when the older read answers last, and the next status change is sent with the newer version', async ({ page }) => {
    const id = await openInvestigation(page);
    await renameElsewhere(page, id, 'Renamed elsewhere', 1);
    await menuButton(page).click();
    await page.getByRole('menuitem', { name: 'Close' }).click();
    await expect(banner(page)).toContainText('This item was changed elsewhere. Reload to continue.');

    // the first read is answered by the server at once and held on its way to the page; the investigation changes again; the second read is answered at once
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reads = 0;
    await page.route(`**/v1/investigations/${id}`, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      reads += 1;
      if (reads > 1) return route.fallback();
      const response = await route.fetch();
      await gate;
      return route.fulfill({ response });
    });
    await banner(page).getByRole('button', { name: 'Reload' }).click();
    await expect.poll(() => reads).toBe(1);
    await renameElsewhere(page, id, 'Renamed again', 2);
    await banner(page).getByRole('button', { name: 'Reload' }).click();
    await expect(title(page)).toHaveText('Renamed again');
    await expect(banner(page)).toHaveCount(0);

    release();
    await page.waitForTimeout(500);
    await expect(title(page)).toHaveText('Renamed again');
    await expect(banner(page)).toHaveCount(0);

    // the version the page holds is the newer one: closing is accepted, not refused as changed elsewhere
    await menuButton(page).click();
    await page.getByRole('menuitem', { name: 'Close' }).click();
    await expect(banner(page).getByRole('button', { name: 'Reopen' })).toBeVisible();
    await expect(banner(page)).not.toContainText('changed elsewhere');
  });
});
