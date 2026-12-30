import { expect, test } from '@playwright/test';
import { signedInForOverview } from './support/console-overview.ts';
import { expectFocusVisible } from './support/controls.ts';
import { expectInsideViewport } from './support/regions.ts';

test('opens Overview by keyboard, reads source health and shows a retry if that read fails', async ({ context, page }) => {
  await signedInForOverview(context);
  let offline = false;
  await context.route((url) => url.pathname === '/v1/sources', (route) => offline ? route.abort() : route.continue());
  await page.goto('/sources');
  const navigation = page.getByRole('navigation', { name: 'Administration' });
  const entry = navigation.getByRole('link', { name: 'Overview' });
  await expect(entry).toBeVisible();
  await page.getByRole('link', { name: 'Patterns' }).focus();
  await page.keyboard.press('Tab');
  await expect(entry).toBeFocused();
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');
  const overview = page.getByRole('heading', { name: 'Overview' });
  await expect(overview).toBeFocused();
  await expect(entry).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Needs attention' })).toBeVisible();
  const sources = page.getByRole('region', { name: 'Sources' });
  await expect(sources).toContainText('1 of 1');
  await expectInsideViewport(page, { navigation, sources, overview });
  offline = true;
  await page.reload();
  const retry = sources.getByRole('button');
  await expect(retry).toBeVisible();
  offline = false;
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(sources).toContainText('1 of 1');
  await expect(retry).toHaveCount(0);
});

test('reaches Overview without source access and keeps Sign out reachable', async ({ context, page }) => {
  await signedInForOverview(context, 'administrator', false);
  await page.goto('/');
  const open = page.getByRole('link', { name: 'Open Overview' });
  await expect(open).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expectFocusVisible(page);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeFocused();
  const source = page.getByRole('region', { name: 'Source', exact: true });
  const card = page.getByRole('region', { name: 'Sources' });
  await expect(card).toContainText('No sources granted');
  await expect(source).toContainText('No source granted');
  await expectInsideViewport(page, { source, card });
  await page.reload();
  await expect(card).toContainText('No sources granted');
});

test('denies direct entry to a Viewer and preserves Sources', async ({ page, context }) => {
  await signedInForOverview(context, 'viewer');
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Administration' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Sources' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sources' })).toBeVisible();
});
