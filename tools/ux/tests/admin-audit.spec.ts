import { expect, test } from '@playwright/test';
import { signedInForAudit } from './support/console-overview.ts';

test('the audit log is read, narrowed and opened by keyboard', async ({ page }) => {
  await signedInForAudit(page.context());
  await page.goto('/admin/audit');
  const table = page.getByRole('table', { name: 'Audit events' });
  await expect(table.getByRole('row')).toHaveCount(7);
  await expect(page.getByRole('link', { name: 'Audit log' })).toHaveAttribute('aria-current', 'page');

  const row = table.getByRole('button', { name: 'AI case summary' });
  await row.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('complementary', { name: 'AI case summary' });
  await expect(panel.getByRole('heading', { name: 'AI case summary' })).toBeFocused();
  await expect(panel).toContainText('synthetic-model');
  // the panel stands beside the table: nothing of a row is under it
  const [panelBox, tableBox] = [await panel.boundingBox(), await table.boundingBox()];
  expect((tableBox?.x ?? 0) + (tableBox?.width ?? 0)).toBeLessThanOrEqual(panelBox?.x ?? 0);
  const sentence = await page.getByText('Recorded events on the sources you can read.').boundingBox();
  expect((sentence?.x ?? 0) + (sentence?.width ?? 0)).toBeLessThanOrEqual(panelBox?.x ?? 0);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(row).toBeFocused();

  await page.getByText('2 Mar 2026', { exact: true }).click();
  await page.getByLabel('From').fill('2026-02-01');
  await page.getByRole('button', { name: 'Show events' }).click();
  await expect(page.getByText('1 Feb 2026 – 2 Mar 2026', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('button', { name: 'Previous' })).toBeVisible();
  await page.getByLabel('Status').selectOption('refused');
  await expect(page.getByText('No events to show for this range and these filters.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Previous' })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});
