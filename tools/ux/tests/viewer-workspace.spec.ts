import { expect, test, type Locator, type Page, type Request } from '@playwright/test';
import { expectInsideViewport, expectNoScroll } from './support/regions.ts';
import { asViewer, investigationShown, openFixture } from './support/states.ts';
import { openOneEntity } from './support/workspace.ts';

test.use({ baseURL: 'http://127.0.0.1:4175' });

test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

const banner = (page: Page): Locator => page.getByText('Your changes are not saved.', { exact: true });
const pill = (page: Page): Locator => page.getByText('Not saved · Viewer');
const exporting = (page: Page): Locator => page.getByRole('button', { name: 'Export', exact: true });
const tip = (page: Page): Locator => page.getByRole('tooltip').filter({ hasText: 'Your role cannot export.' });

/** The requests that would make an investigation or store what the person did to one. */
function writesOf(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (request: Request) => {
    const { pathname } = new URL(request.url());
    const creates = request.method() === 'POST' && pathname === '/v1/investigations';
    const changes = request.method() !== 'GET' && pathname.startsWith('/v1/investigations/');
    if (creates || changes) writes.push(`${request.method()} ${pathname}`);
  });
  return writes;
}

test.describe('the workspace of a Viewer', () => {
  test.beforeEach(async ({ page }) => {
    await asViewer(page);
    await openFixture(page, 'T1', { origin: 'http://127.0.0.1:4175' });
  });

  test('shows the banner, the pill and the locked controls with nothing clipped', async ({ page }) => {
    await expect(banner(page)).toBeVisible();
    await expect(page.getByText('Viewers can explore, but cannot save, export or use AI features.', { exact: true })).toBeVisible();
    const views = page.getByRole('button', { name: /^Views/ });
    const save = page.getByRole('button', { name: 'Save', exact: true });
    await expect(save).toBeDisabled();
    await expect(views).toBeDisabled();
    await expect(exporting(page)).toHaveAttribute('aria-disabled', 'true');
    await expectInsideViewport(page, { banner: banner(page), pill: pill(page), views, export: exporting(page), save }, { bottom: true });
    await expectNoScroll('the pill', pill(page));
    await expectNoScroll('the banner headline', banner(page));
  });

  test('says why Export is off on hover and on focus, inside the window, and opens no dialog', async ({ page }) => {
    await expect(tip(page)).toBeHidden();
    await exporting(page).hover();
    await expect(tip(page)).toBeVisible();
    await expect(tip(page)).toContainText('Viewers can explore, but cannot export.');
    await expectInsideViewport(page, { tooltip: tip(page) }, { bottom: true });
    // the pointer can move onto the tip
    await tip(page).hover();
    await expect(tip(page)).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(tip(page)).toBeHidden();
    await exporting(page).focus();
    await expect(tip(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tip(page)).toBeHidden();
    await exporting(page).press('Enter');
    await exporting(page).press('Space');
    await exporting(page).click({ force: true });
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('keeps the changes of the investigation menu off', async ({ page }) => {
    await page.getByRole('button', { name: 'Investigation menu' }).click();
    const rows = page.getByRole('menu').getByRole('menuitem');
    await expect(rows.first()).toBeVisible();
    for (const row of await rows.all()) await expect(row).toHaveAttribute('aria-disabled', 'true');
    await rows.first().click({ force: true });
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test.describe('what a Viewer opens', () => {
  test('a link, a pattern from Home and their own investigation make no investigation and write no draft', async ({ page }) => {
    // an investigation of their own, made while they could still save
    await openOneEntity(page, 'banking-demo', 'AC-1');
    const own = new URL(page.url()).pathname;
    await asViewer(page);
    const writes = writesOf(page);

    await page.goto('/banking-demo/entity/account/AC-2');
    await expect(pill(page)).toBeVisible();
    await expect(banner(page)).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/explore');

    await page.goto('/');
    await page.getByRole('combobox', { name: 'Patterns for' }).selectOption('banking-demo');
    await page.getByRole('button', { name: 'Run Shared devices' }).click();
    await expect(page.getByRole('complementary', { name: 'Patterns' })).toBeVisible();
    await expect(banner(page)).toBeVisible();

    await page.goto(own);
    await investigationShown(page);
    await expect(pill(page)).toBeVisible();
    await page.getByRole('button', { name: 'Investigation menu' }).click();
    await page.keyboard.press('Escape');
    // longer than the autosave waits after a change
    await page.waitForTimeout(4000);
    await page.goto('/investigations');
    await expect(page.getByRole('tab', { name: /^Investigations/ })).toBeVisible();

    expect(writes).toEqual([]);
  });

  test('the evidence packs tab says that packs are not for the role', async ({ page }) => {
    await asViewer(page);
    await page.goto('/investigations?tab=evidence');
    await expect(page.getByRole('tab', { name: 'Evidence packs · not available' })).toHaveAttribute('aria-selected', 'true');
    const panel = page.getByRole('tabpanel');
    await expect(panel).toContainText('Evidence packs are not available to your role');
    await expect(panel).toContainText('Viewers cannot create or open evidence packs. An administrator can change your role.');
    await expect(panel).toContainText('You can still explore investigations. Saving and exporting are not available to Viewers.');
    await expect(panel.getByRole('table')).toHaveCount(0);
    await expect(panel.getByRole('button')).toHaveCount(0);
    await expectInsideViewport(page, { panel });
  });
});
