import { expect, test, type Page } from '@playwright/test';

async function hold(page: Page, data: { mode?: string; count?: number; changed?: number[] }): Promise<void> {
  const made = await page.request.post('/__support/evidence-packs', { data });
  expect(made.ok()).toBe(true);
}

const rows = (page: Page) => page.locator('.evidence-packs-table tbody tr');

test.afterEach(async ({ page }) => {
  await page.request.post('/__support/evidence-packs', { data: {} });
});

test.describe('the Evidence packs tab', () => {
  test('reaches all 60 packs from the keyboard, with the focus on the first new pack and the count kept', async ({ page }) => {
    await hold(page, { count: 60 });
    await page.goto('/investigations?tab=evidence');
    await expect(rows(page)).toHaveCount(25);
    await expect(page.getByRole('tab', { name: 'Evidence packs (60)' })).toBeVisible();
    const more = page.getByRole('button', { name: 'Show more' });
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(rows(page)).toHaveCount(50);
    await expect(page.getByRole('button', { name: 'Open the evidence pack of Case 26' })).toBeFocused();
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(rows(page)).toHaveCount(60);
    await expect(more).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Evidence packs (60)' })).toBeVisible();
  });

  test('shows the table without sideways scroll and the signed and changed chips with the right action', async ({ page }) => {
    await hold(page, { count: 4, changed: [2] });
    await page.goto('/investigations?tab=evidence');
    await expect(rows(page)).toHaveCount(4);
    await expect(rows(page).nth(0)).toContainText('Signed');
    await expect(rows(page).nth(1)).toContainText('Stored copy changed');
    await expect(rows(page).nth(1)).toContainText('Not available');
    await expect(rows(page).nth(0).getByRole('button', { name: /^Download/ })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);
  });

  test('says there are no packs, and says which setting is missing when packs cannot be used', async ({ page }) => {
    await hold(page, { count: 0 });
    await page.goto('/investigations?tab=evidence');
    await expect(page.getByText('No evidence packs yet.')).toBeVisible();
    await hold(page, { mode: 'key-not-configured' });
    await page.goto('/investigations?tab=evidence');
    await expect(page.getByText('Evidence packs are not available')).toBeVisible();
    await expect(page.getByText('No signing key is set up, so packs cannot be signed.')).toBeVisible();
    await expect(page.getByRole('tab', { name: /Evidence packs · not available/ })).toBeVisible();
  });

  test('opens the drawer from a row, keeps the Download pack button in view, traps Tab, and closes with Escape back to the row', async ({ page }) => {
    await hold(page, { count: 4 });
    await page.goto('/investigations?tab=evidence');
    const opener = page.getByRole('button', { name: 'Open the evidence pack of Suspicious linked accounts' });
    await opener.focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: 'Suspicious linked accounts' });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText('Captured', { exact: true })).toBeVisible();
    await expect(drawer.getByText('Elements not yet retrieved')).toBeVisible();
    const download = drawer.getByRole('button', { name: 'Download pack' });
    await expect(download).toBeInViewport();
    const box = await drawer.boundingBox();
    expect(box?.width).toBeLessThanOrEqual(520);
    for (let press = 0; press < 6; press += 1) await page.keyboard.press('Tab');
    expect(await drawer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(opener).toBeFocused();
  });

  test('shows a changed pack with the banner and a disabled download, and no lists', async ({ page }) => {
    await hold(page, { count: 4, changed: [1] });
    await page.goto('/investigations?tab=evidence');
    await page.getByRole('button', { name: 'Open the evidence pack of Suspicious linked accounts' }).click();
    const drawer = page.getByRole('dialog');
    await expect(drawer.getByText('This pack cannot be downloaded.')).toBeVisible();
    await expect(drawer.getByText('Captured', { exact: true })).toHaveCount(0);
    await expect(drawer.getByRole('button', { name: 'Download pack' })).toBeDisabled();
  });

  test('downloads a pack from a row', async ({ page }) => {
    await hold(page, { count: 4 });
    await page.goto('/investigations?tab=evidence');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download the evidence pack of Suspicious linked accounts' }).click();
    expect((await download).suggestedFilename()).toBe('evidence-pack-pack-001.zip');
  });
});
