import { expect, test, type Page } from '@playwright/test';
import { expectFootnoteGap } from './support/export-dialog.ts';

async function openInvestigation(page: Page): Promise<void> {
  await page.goto('/dev/open-entity');
  await page.getByRole('button', { name: 'banking-demo' }).click();
  const form = page.getByRole('form', { name: 'Open an entity' });
  await form.getByLabel('Stable ID').fill('AC-1');
  await form.getByRole('button', { name: 'Open' }).click();
  await expect(page).toHaveURL(/\/explore\/[0-9a-f-]{36}$/);
}

async function hold(page: Page, data: { mode?: string; count?: number; capture?: string; hold?: boolean }): Promise<void> {
  expect((await page.request.post('/__support/evidence-packs', { data })).ok()).toBe(true);
}

const exportButton = (page: Page) => page.getByRole('button', { name: 'Export', exact: true });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Export current view' });
const make = (page: Page) => dialog(page).getByRole('button', { name: 'Create evidence pack' });

async function choose(page: Page): Promise<void> {
  await openInvestigation(page);
  await exportButton(page).click();
  await dialog(page).getByRole('radio', { name: 'Evidence pack' }).check();
}

async function expectInside(page: Page): Promise<void> {
  const size = page.viewportSize();
  const box = await dialog(page).boundingBox();
  if (size === null || box === null) throw new Error('NOTHING_TO_MEASURE');
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
  // nothing is cut off sideways; at the shorter window the sheet scrolls inside itself, as it does for every format, so the last button is brought into view and must be there
  const clipped = await dialog(page).evaluate((element) => element.scrollWidth > element.clientWidth);
  expect(clipped).toBe(false);
  const last = dialog(page).getByRole('button').last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
}

test.afterEach(async ({ page }) => {
  await hold(page, {});
});

test.describe('making an evidence pack from the export dialog', () => {
  test('offers four formats, starts with six lines and the mask button, and fits the window', async ({ page }) => {
    await choose(page);
    await expect(dialog(page).getByRole('radio')).toHaveCount(4);
    await expect(dialog(page).getByText('Every evidence pack starts with')).toBeVisible();
    for (const line of ['source: banking-demo', 'captured: when you create it, read again through your access', 'scope: current view (partial)', 'masking: off', 'signature: Ed25519 · key 3f9c2a']) await expect(dialog(page).getByText(line)).toBeVisible();
    await expect(dialog(page).getByText(/^coverage: 1 shown · /)).toBeVisible();
    await expect(dialog(page).getByText('Off · the pack holds all values you may see')).toBeVisible();
    await expect(dialog(page).getByText('Hides fields marked pii in neburyx.yaml. Fields your policy masks stay masked. A pack also lists what it could not capture, with the reason.')).toBeVisible();
    await expect(dialog(page).getByText('A pack is a signed, point-in-time record. It is not a legal archive.')).toBeVisible();
    await expect(dialog(page).getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(make(page)).toBeVisible();
    await expectFootnoteGap(dialog(page), 'A pack is a signed, point-in-time record. It is not a legal archive.');
    await expectInside(page);
  });

  test('locks the choice with the reason under the format row when packs cannot be made', async ({ page }) => {
    await hold(page, { mode: 'key-not-configured' });
    await openInvestigation(page);
    await exportButton(page).click();
    await expect(dialog(page).getByText('Evidence packs are not available: no signing key is set up.')).toBeVisible();
    await expect(dialog(page).getByRole('radio', { name: 'Evidence pack' })).toBeDisabled();
    await expect(dialog(page).getByRole('radio', { name: 'JSON' })).toBeChecked();
    await expectInside(page);
  });

  test('says it is creating, ignores Escape meanwhile, then says what the pack holds', async ({ page }) => {
    await hold(page, { capture: 'slow', count: 3 });
    await choose(page);
    await make(page).click();
    await expect(dialog(page).getByText('Creating the evidence pack…')).toBeVisible();
    await expect(dialog(page).getByText('Reading the view again, then building and signing the pack. This can take a few seconds. Keep this window open.')).toBeVisible();
    await expect(dialog(page).getByRole('progressbar')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).getByText('Evidence pack created.')).toBeVisible();
    await expect(dialog(page).getByText(/^It holds 10 entities and 13 relationships, both exact\./)).toBeVisible();
    await expect(dialog(page).getByRole('link', { name: 'Open in Evidence packs' })).toBeVisible();
    await expect(dialog(page).getByRole('button', { name: 'Download pack' })).toBeVisible();
    await expectInside(page);
  });

  test('shows each refusal in its own words, with the dialog still usable', async ({ page }) => {
    await choose(page);
    const cases: readonly [string, string, string][] = [
      ['too-large', 'This view is too large for an evidence pack.', 'A pack holds at most 300 entities, 300 relationships and 100 aggregate relationships.'],
      ['store', 'The evidence pack could not be made.', 'The place where packs are kept is not available, so nothing was kept.'],
      ['recorded', 'The evidence pack was not made because it could not be recorded.', 'Nothing was kept. Try again.'],
      ['binding', 'The evidence pack could not be made.', 'The source or its policy changed while this pack was being made, so no pack was kept. Make the pack again.'],
    ];
    for (const [capture, title, text] of cases) {
      await hold(page, { capture });
      await dialog(page).getByRole('button', { name: /^(Create evidence pack|Try again)$/ }).click();
      await expect(dialog(page).getByText(title)).toBeVisible();
      await expect(dialog(page).getByText(text)).toBeVisible();
      await expectInside(page);
    }
  });

  test('falls back to JSON and locks the choice when the server says packs cannot be made after all', async ({ page }) => {
    await choose(page);
    await hold(page, { capture: 'locked' });
    await make(page).click();
    await expect(dialog(page).getByText('No place to keep packs is set up, so packs cannot be kept.')).toBeVisible();
    await expect(dialog(page).getByRole('radio', { name: 'JSON' })).toBeChecked();
    await expect(dialog(page).getByRole('radio', { name: 'Evidence pack' })).toBeDisabled();
  });

  test('opens with the focus on the chosen format and keeps Tab inside the dialog, before and after the pack is made', async ({ page }) => {
    await openInvestigation(page);
    await exportButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(dialog(page).getByRole('radio', { name: 'JSON' })).toBeFocused();
    await expect(dialog(page).getByRole('radio', { name: 'Evidence pack' })).toBeEnabled();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(dialog(page).getByRole('radio', { name: 'Evidence pack' })).toBeChecked();
    const inside = () => page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null);
    for (let step = 0; step < 8; step += 1) {
      await page.keyboard.press('Tab');
      expect(await inside()).toBe(true);
    }
    await make(page).focus();
    await page.keyboard.press('Enter');
    await expect(dialog(page).getByText('Evidence pack created.')).toBeVisible();
    for (let step = 0; step < 8; step += 1) {
      await page.keyboard.press('Tab');
      expect(await inside()).toBe(true);
    }
    await page.keyboard.press('Shift+Tab');
    expect(await inside()).toBe(true);
  });

  test('closes with Escape from the created state and hands the focus back to Export', async ({ page }) => {
    await choose(page);
    await make(page).click();
    await expect(dialog(page).getByText('Evidence pack created.')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(exportButton(page)).toBeFocused();
  });

  test('opens the Evidence packs tab from the created state, and the new pack is counted there', async ({ page }) => {
    await hold(page, { count: 2 });
    await choose(page);
    await make(page).click();
    await dialog(page).getByRole('link', { name: 'Open in Evidence packs' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/investigations\?tab=evidence$/);
    await expect(page.getByRole('tab', { name: 'Evidence packs (3)' })).toBeVisible();
  });

  test('downloads the pack, and a held download is cancelled with nothing saved and the pack still created', async ({ page }) => {
    await hold(page, { count: 1 });
    await choose(page);
    await make(page).click();
    const saved = page.waitForEvent('download');
    await dialog(page).getByRole('button', { name: 'Download pack' }).click();
    expect((await saved).suggestedFilename()).toMatch(/^evidence-pack-pack-\d{3}\.zip$/);
    await hold(page, { count: 2, hold: true });
    let downloads = 0;
    page.on('download', () => (downloads += 1));
    await dialog(page).getByRole('button', { name: 'Download pack' }).click();
    await expect(dialog(page).getByRole('button', { name: 'Preparing…' })).toBeVisible();
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog(page).getByRole('button', { name: 'Download pack' })).toBeEnabled();
    await expect(dialog(page).getByText('Evidence pack created.')).toBeVisible();
    await expect(dialog(page).getByText('The pack could not be downloaded.')).toHaveCount(0);
    expect(downloads).toBe(0);
  });
});
