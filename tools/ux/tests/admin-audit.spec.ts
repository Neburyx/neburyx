import { expect, test } from '@playwright/test';
import { signedInForAudit, signedInForAuditExport } from './support/console-overview.ts';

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

test('the audit log is exported by keyboard and the file is saved under the name the server gave', async ({ page }) => {
  await signedInForAuditExport(page.context(), 'ready');
  await page.goto('/admin/audit');
  await expect(page.getByRole('table', { name: 'Audit events' }).getByRole('row')).toHaveCount(7);
  await expect(page.getByText('Audit exports contain event metadata only.')).toBeVisible();
  const button = page.getByRole('button', { name: 'Export audit CSV' });
  // the button stands at the end of the heading's line
  const [heading, placed] = [await page.getByRole('heading', { name: 'Audit log' }).boundingBox(), await button.boundingBox()];
  expect((placed?.x ?? 0)).toBeGreaterThan((heading?.x ?? 0) + (heading?.width ?? 0));
  await button.focus();
  const download = page.waitForEvent('download');
  await page.keyboard.press('Enter');
  expect((await download).suggestedFilename()).toBe('neburyx-audit-20260302T101736Z.csv');
  await expect(page.getByText('Audit export saved.')).toBeVisible();

  // beside the open panel neither the button nor the line runs under it
  await page.getByRole('button', { name: 'AI case summary' }).click();
  const panel = await page.getByRole('complementary', { name: 'AI case summary' }).boundingBox();
  const placedBeside = await button.boundingBox();
  expect((placedBeside?.x ?? 0) + (placedBeside?.width ?? 0)).toBeLessThanOrEqual(panel?.x ?? 0);
  // the line's box reaches under the panel by its padding, so its words are what is measured
  const words = await page.getByText('Audit exports contain event metadata only.').evaluate((line) => {
    const range = line.ownerDocument.createRange();
    range.selectNodeContents(line);
    return range.getBoundingClientRect().right;
  });
  expect(words).toBeLessThanOrEqual(panel?.x ?? 0);
});

test('a selection too large for one file is said, with the filters kept', async ({ page }) => {
  await signedInForAuditExport(page.context(), 'too-large');
  await page.goto('/admin/audit');
  await page.getByRole('button', { name: 'Export audit CSV' }).click();
  await expect(page.getByText('More than 10,000 events match, so no file was made.', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('the emergency sign-in links of the Overview open the Audit log narrowed to those sign-ins', async ({ page }) => {
  await signedInForAudit(page.context());
  const event = (number: number, at: string, action: string, result = 'success') => ({ id: `0198c0de-0000-7000-8000-00000000010${number}`, at, actor: { id: '0198c0de-0000-7000-8000-00000000000b', name: 'Emergency Administrator' }, role: 'administrator', action, result, caseRef: `CASE-SYNTHETIC-${number}`, source: null, resource: null, details: [], detailsUnavailable: false });
  const held = [
    event(1, '2026-03-02T09:00:00.000000Z', 'auth.signin'),
    event(2, '2026-03-02T07:02:00.000000Z', 'auth.break_glass.signin'),
    event(3, '2025-11-18T21:30:00.000000Z', 'auth.break_glass.signin'),
    // refused sign-ins, which the links leave out
    event(4, '2026-03-02T06:59:00.000000Z', 'auth.break_glass.signin', 'denied'),
    event(5, '2025-11-18T21:29:00.000000Z', 'auth.break_glass.signin', 'denied'),
  ];
  // answers as the server narrows, so a row shows only where the page asked for it
  await page.context().route((url) => url.pathname === '/v1/admin/audit', (route) => {
    const asked = new URL(route.request().url()).searchParams;
    const from = asked.get('from') ?? '2026-03-02';
    const to = asked.get('to') ?? '2026-03-02';
    const items = held.filter((each) => each.at.slice(0, 10) >= from && each.at.slice(0, 10) <= to && (asked.get('action') ?? each.action) === each.action && (asked.get('result') ?? each.result) === each.result);
    return route.fulfill({ json: { from, to, items, nextCursor: null, choices: { actors: { items: [], complete: true }, actions: { items: ['auth.break_glass.signin', 'auth.signin'], complete: true } } } });
  });
  const rows = page.getByRole('table', { name: 'Audit events' }).getByRole('row');

  await page.goto('/admin');
  await page.getByRole('link', { name: 'Open audit log · Break-glass sign-in' }).click();
  await expect(page).toHaveURL(/\/admin\/audit\?from=2026-03-02&to=2026-03-02&action=auth\.break_glass\.signin&result=success$/);
  await expect(page.getByLabel('Action')).toHaveValue('auth.break_glass.signin');
  await expect(page.getByLabel('Status')).toHaveValue('success');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText('CASE-SYNTHETIC-2');

  await page.goBack();
  await page.getByRole('link', { name: 'Nov 2025' }).click();
  await expect(page).toHaveURL(/from=2025-11-01&to=2025-11-30&action=auth\.break_glass\.signin&result=success$/);
  await expect(page.getByLabel('Action')).toHaveValue('auth.break_glass.signin');
  await expect(page.getByLabel('Status')).toHaveValue('success');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText('CASE-SYNTHETIC-3');
});
