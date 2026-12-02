import { expect, test, type Browser, type Page } from '@playwright/test';
import { canvasOf, openWithDraft, positions, storedMatchesDrawn } from './support/workspace.ts';
import { styleOf } from './support/regions.ts';

const IDS = ['AC-1', 'AC-2', 'AC-3'];
const SETTLE_MS = 3_000;
const region = (page: Page) => page.getByRole('region', { name: 'Request status' });
const storedVersion = async (page: Page, id: string) => ((await (await page.request.get(`/v1/investigations/${id}`)).json()) as { draft: { version: number } }).draft.version;

async function secondTab(browser: Browser, first: Page, id: string): Promise<Page> {
  const context = await browser.newContext({ baseURL: new URL(first.url()).origin });
  const page = await context.newPage();
  await page.goto(`/explore/${id}`);
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
  return page;
}

/** Selects the first entity and moves it with the arrow keys; returns once the canvas has drawn it somewhere else and it has stopped moving. */
async function nudge(page: Page): Promise<void> {
  const before = JSON.stringify(await positions(page));
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  for (let press = 0; press < 3; press += 1) await page.keyboard.press('ArrowRight');
  let last = '';
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await positions(page));
        const settled = now === last && now !== before;
        last = now;
        return settled;
      },
      { message: 'the entity was drawn somewhere else and stopped moving' },
    )
    .toBe(true);
}

/** Two tabs on one investigation, each holding the draft as it was stored; the second is closed when the case ends, however it ends. */
async function withTwoTabs(page: Page, browser: Browser, run: (first: Page, second: Page, id: string) => Promise<void>): Promise<void> {
  const id = await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
  await page.reload();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
  const other = await secondTab(browser, page, id);
  try {
    await run(page, other, id);
  } finally {
    await other.context().close();
  }
}

test.describe('an investigation opened in two windows', () => {
  test('is not written by either window when its draft holds a camera with no canvas size, and a change of the person is written', async ({ page, browser }) => {
    const id = await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
    const stored = (await (await page.request.get(`/v1/investigations/${id}`)).json()) as { draft: { version: number; layout: object; queryContext: object; notes: string | null } };
    const written = await page.request.put(`/v1/investigations/${id}/draft`, {
      headers: { 'If-Match': `"${stored.draft.version}"` },
      data: { layout: { ...stored.draft.layout, viewport: { zoom: 1, x: 200, y: 150 } }, queryContext: stored.draft.queryContext, notes: stored.draft.notes },
    });
    expect(written.status()).toBe(200);
    const version = await storedVersion(page, id);
    await page.reload();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
    const other = await secondTab(browser, page, id);
    try {
      await page.waitForTimeout(SETTLE_MS);
      expect(await storedVersion(page, id)).toBe(version);
      await expect(region(page)).toHaveCount(0);
      await expect(region(other)).toHaveCount(0);
      await nudge(other);
      await expect.poll(() => storedVersion(other, id), { message: 'the change of the person was written', timeout: 20_000 }).toBeGreaterThan(version);
    } finally {
      await other.context().close();
    }
  });
});

test.describe('an investigation changed in another tab', () => {
  test('shows the banner in the second tab with its words and a Reload that has no dismiss, keeps its canvas, and Reload shows the first tab\'s change', async ({ page, browser }) => {
    await withTwoTabs(page, browser, async (first, other, id) => {
      await nudge(first);
      await expect.poll(() => storedMatchesDrawn(first, id), { message: 'the autosave caught up with the last move', timeout: 20_000 }).toBe(true);
      const firstTabMoved = await positions(first);

      await nudge(other);
      const shown = await positions(other);
      await expect(region(other)).toContainText('This investigation changed in another tab.', { timeout: 15_000 });
      await expect(region(other)).toContainText('Changes made in this tab are not saved. Reload to continue with the latest version.');
      await expect(region(other).getByRole('button', { name: 'Reload' })).toBeVisible();
      await expect(region(other).getByRole('button', { name: /dismiss|close/i })).toHaveCount(0);
      expect(await styleOf(region(other), ['background-color', 'height'])).toEqual({ 'background-color': 'rgb(255, 243, 215)', height: '56px' });
      expect(await styleOf(region(other).locator('.status-banner-chip'), ['color', 'height'])).toEqual({ color: 'rgb(153, 97, 13)', height: '19px' });
      expect(await styleOf(region(other).getByRole('button', { name: 'Reload' }), ['background-color', 'height'])).toEqual({ 'background-color': 'rgb(82, 100, 167)', height: '29px' });
      expect(await positions(other)).toEqual(shown);

      await region(other).getByRole('button', { name: 'Reload' }).click();
      await expect(region(other)).toHaveCount(0);
      await expect(canvasOf(other)).toHaveAttribute('data-drawn-entities', String(IDS.length));
      const reloaded = await positions(other);
      for (const [key, at] of Object.entries(firstTabMoved)) {
        expect(reloaded[key]?.x).toBeCloseTo(at.x, 0);
        expect(reloaded[key]?.y).toBeCloseTo(at.y, 0);
      }
    });
  });

  test('reaches Reload with the keyboard, activates it with Enter, and the keyboard goes on from the top of the reloaded page', async ({ page, browser }) => {
    await withTwoTabs(page, browser, async (first, other, id) => {
      const start = await storedVersion(first, id);
      await nudge(first);
      await expect.poll(() => storedVersion(first, id), { timeout: 15_000 }).toBeGreaterThan(start);
      await nudge(other);
      const reload = region(other).getByRole('button', { name: 'Reload' });
      await expect(reload).toBeVisible({ timeout: 15_000 });
      await reload.focus();
      await expect(reload).toBeFocused();
      await other.keyboard.press('Enter');
      await expect(region(other)).toHaveCount(0);
      await expect(canvasOf(other)).toHaveAttribute('data-drawn-entities', String(IDS.length));
      // the page was loaded again, so the focus starts over: the first Tab must land on a control, not on the page itself
      await other.keyboard.press('Tab');
      await expect.poll(() => other.evaluate(() => document.activeElement?.tagName ?? 'NONE')).not.toMatch(/^(BODY|NONE)$/);
    });
  });
});

for (const sourceState of ['repointed', 'removed'] as const) {
  test(`learns from a refused autosave that the source was ${sourceState}: the banner says the latest changes were not saved, writes stop and the edit stays`, async ({ page }) => {
    const id = await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
    await page.reload();
    await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', String(IDS.length));
    let refused = 0;
    await page.route((url) => url.pathname === `/v1/investigations/${id}/draft`, (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      refused += 1;
      return route.fulfill({ status: 409, json: { error: { code: 'CONFLICT', message: 'This source now points to a different database or is no longer configured. This investigation is read-only.', retryable: false, traceId: 'tr-forced', details: { reason: 'source-changed', sourceState } } } });
    });
    await page.route((url) => url.pathname === `/v1/investigations/${id}`, async (route) => {
      if (refused === 0 || route.request().method() !== 'GET') return route.continue();
      const read = (await (await route.fetch()).json()) as { investigation: object };
      return route.fulfill({ json: { ...read, investigation: { ...read.investigation, sourceState } } });
    });
    await nudge(page);
    await expect(region(page)).toContainText('Your latest changes in this tab were not saved.', { timeout: 20_000 });
    await expect(region(page).locator('.status-banner-chip')).toHaveText(sourceState === 'repointed' ? 'Source re-pointed' : 'Source removed');
    expect(await styleOf(region(page), ['background-color'])).toEqual({ 'background-color': 'rgb(255, 243, 215)' });
    await expect(page.getByRole('banner', { name: 'Investigation' }).getByText('Read-only', { exact: true })).toBeVisible();
    await expect(page.getByRole('banner', { name: 'Investigation' }).getByRole('button', { name: 'Save' })).toBeDisabled();
    const stays = JSON.stringify(await positions(page));
    await page.waitForTimeout(SETTLE_MS * 2);
    expect(refused).toBe(1);
    expect(JSON.stringify(await positions(page))).toBe(stays);
    await expect(page.getByText('Changes are not being saved')).toHaveCount(0);
  });
}
