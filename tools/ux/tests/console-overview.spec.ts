import { expect, test } from '@playwright/test';
import { signedInForOverview, signedInForAdminSources, signedInForAdminUsers } from './support/console-overview.ts';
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
  await expect(sources).toContainText('All connected');
  const users = page.getByRole('region', { name: 'Users' });
  await expect(users).toContainText('12 active in the last 30 days');
  await expect(page.getByRole('region', { name: 'Reads today' })).toContainText('1,284');
  await expect(page.getByRole('region', { name: 'Access denied · 24 h' })).toContainText('Last: Viewer · Exported evidence · 09:12 UTC');
  const changes = page.getByRole('region', { name: 'Recent changes' });
  await expect(changes.getByRole('link', { name: 'Account · Jordan Pike · disabled' })).toHaveAttribute('href', '/admin/audit?from=2026-03-02&to=2026-03-02&action=user.disable&result=success');
  const attention = page.getByRole('region', { name: 'Needs attention' });
  await expect(attention).toContainText('2 Mar 2026 07:02 UTC · from 192.0.2.7');
  await expect(attention.getByRole('link', { name: 'Nov 2025' })).toBeVisible();
  const boxes = await Promise.all([sources.boundingBox(), users.boundingBox(), attention.boundingBox()]);
  const [first, second, panel] = boxes.map((box) => box ?? { x: 0, y: 0, width: 0, height: 0 });
  expect(second?.y).toBe(first?.y);
  expect(panel?.width ?? 0).toBeGreaterThan((first?.width ?? 0) * 1.8);
  expect(panel?.width ?? Infinity).toBeLessThan((first?.width ?? 0) * 2.2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await expectInsideViewport(page, { navigation, sources, users, attention, overview });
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

test('enters the Administrator list by keyboard, changes pages and can still open an ordinary source', async ({ context, page }) => {
  await signedInForAdminSources(context);
  await page.goto('/admin');
  const entry = page.getByRole('link', { name: 'Sources', exact: true });
  await entry.focus();
  await page.keyboard.press('Enter');
  const title = page.getByRole('heading', { name: 'Sources', level: 1 });
  await expect(title).toBeFocused();
  const table = page.getByRole('table', { name: 'Granted sources' });
  await expect(table).toBeVisible();
  await expectInsideViewport(page, { table, title });
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await table.getByRole('button').first().focus();
  await page.keyboard.press('Enter');
  const detail = page.locator('.source-inspector');
  await expect(detail).toHaveText(/demo.example.test:7687/);
  await expect(detail).toContainText('Read-only status unknown');
  await detail.getByRole('link', { name: 'Open in Sources' }).click();
  await expect(page).toHaveURL(/\/sources$/);
  await expect(title).toBeVisible();
});

test('recovers by keyboard from a failed management read without keeping the old host', async ({ context, page }) => {
  await signedInForAdminSources(context);
  let offline = false;
  await context.route((url) => url.pathname === '/v1/admin/sources', (route) => offline ? route.abort() : route.fallback());
  await page.goto('/admin/sources');
  await expect(page.locator('.source-inspector')).toContainText('demo.example.test');
  offline = true;
  await page.getByRole('button', { name: 'Refresh sources' }).focus();
  await page.keyboard.press('Enter');
  const retry = page.getByRole('button', { name: /try again to read the sources/i });
  await expect(retry).toBeVisible();
  await expect(page.locator('body')).not.toContainText('demo.example.test');
  await expectInsideViewport(page, { retry });
  offline = false;
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.source-inspector')).toContainText('demo.example.test');
});

test('tests the selected connection by keyboard and refreshes its UTC time without moving focus', async ({ context, page, request }) => {
  await request.post('/__support/reset');
  try {
    await signedInForAdminSources(context);
    await page.goto('/admin/sources');
    const table = page.getByRole('table', { name: 'Granted sources' });
    const action = page.getByRole('button', { name: 'Test connection' });
    await expect(action).toBeVisible();
    const reports: string[] = [];
    page.on('request', (call) => {
      if (call.method() === 'POST' && call.url().endsWith('/test')) reports.push(call.url());
    });
    await action.focus();
    await page.keyboard.press('Enter');
    await expect(table.locator('tbody time').first()).toContainText('UTC');
    expect(reports).toHaveLength(1);
    await expect(action).toBeFocused();
    await expect(page.locator('.source-inspector')).toContainText('Read-only status unknown');
    await page.reload();
    await expect(table.locator('tbody time').first()).toContainText('UTC');
    expect(reports).toHaveLength(1);
  } finally {
    await request.post('/__support/reset');
  }
});

test('shows an unknown result until a deliberate retry and prevents duplicate keyboard submissions', async ({ context, page, request }) => {
  await request.post('/__support/reset');
  await signedInForAdminSources(context);
  let calls = 0;
  let release: () => void = () => { throw new Error('expected a pending test'); };
  const paused = new Promise<void>((resolve) => { release = resolve; });
  await context.route((url) => /^\/v1\/sources\/[^/]+\/test$/.test(url.pathname), async (route) => {
    calls++;
    if (calls === 1) {
      await paused;
      return route.abort();
    }
    return route.fallback();
  });
  try {
    await page.goto('/admin/sources');
    const inspect = page.locator('.source-inspector');
    const action = inspect.getByRole('button', { name: 'Test connection' });
    await action.focus();
    await page.keyboard.press('Enter');
    const running = inspect.getByRole('button', { name: 'Testing…' });
    await expect(running).toHaveAttribute('aria-busy', 'true');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    expect(calls).toBe(1);
    release();
    await expect(inspect.getByRole('alert')).toContainText('may still finish');
    await expect(action).toBeFocused();
    expect(calls).toBe(1);
    await page.keyboard.press('Enter');
    await expect(inspect.getByRole('alert')).toHaveCount(0);
    await expect(inspect.locator('time')).toContainText('UTC');
    expect(calls).toBe(2);
    await expect(action).toBeFocused();
  } finally {
    release();
    await request.post('/__support/reset');
  }
});

test('reaches the users by keyboard, views one person’s access and changes pages within the window', async ({ context, page }) => {
  await signedInForAdminUsers(context);
  await page.goto('/admin/users');
  const title = page.getByRole('heading', { name: 'Users and source access', level: 1 });
  const table = page.getByRole('table', { name: 'Users' });
  await expect(table).toBeVisible();
  await expectInsideViewport(page, { title, table });
  const view = table.getByRole('button', { name: /View access of Maximiliana/ });
  await view.focus();
  await page.keyboard.press('Enter');
  const drawer = page.getByRole('complementary', { name: 'View access' });
  await expect(drawer.getByRole('heading', { name: 'View access' })).toBeFocused();
  await expectInsideViewport(page, { drawer, title });
  // beside the page, not over it: the list ends where the panel begins, and only the list's own box scrolls sideways
  const panel = await drawer.boundingBox();
  const list = await page.locator('.admin-user-list').boundingBox();
  expect((list?.x ?? Infinity) + (list?.width ?? 0)).toBeLessThanOrEqual(panel?.x ?? 0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.keyboard.press('Tab');
  await expectFocusVisible(page);
  await page.keyboard.press('Escape');
  await expect(view).toBeFocused();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(table.getByRole('button', { name: 'View access of Jordan Pike' })).toBeFocused();
  await expect(page.getByText('Users · 3')).toBeVisible();
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(view).toBeFocused();
});

test('changes a person’s sources by keyboard and reads the stored grants back', async ({ context, page }) => {
  await signedInForAdminUsers(context);
  await page.goto('/admin/users');
  await page.getByRole('button', { name: /View access of Taylor Reed/ }).press('Enter');
  const drawer = page.getByRole('complementary', { name: 'View access' });
  const source = drawer.getByRole('checkbox', { name: 'risk-investigations-sandbox-2' });
  await expect(source).not.toBeChecked();
  const save = drawer.getByRole('button', { name: 'Save changes' });
  await expect(save).toBeDisabled();
  await source.focus();
  await expectFocusVisible(page);
  await page.keyboard.press('Space');
  await save.focus();
  await page.keyboard.press('Enter');
  await expect(drawer.getByRole('status')).toBeVisible();
  await expect(source).toBeChecked();
  await expect(save).toBeDisabled();
  await expect(drawer.getByRole('region', { name: 'Restricted viewer preview' })).toContainText('+1 ••••••42');
  // the panel scrolls within the window; the page never scrolls sideways
  await drawer.getByRole('button', { name: 'Cancel' }).scrollIntoViewIfNeeded();
  await expect(drawer.getByRole('button', { name: 'Cancel' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});
