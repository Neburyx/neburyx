import { expect, test, type Locator, type Page } from '@playwright/test';
import { aiStatusResponseSchema, meResponseSchema } from '@neburyx/contracts';
import { expectFocusVisible } from './support/controls.ts';
import { expectInsideViewport } from './support/regions.ts';
import { canvasOf } from './support/workspace.ts';

const REASON = 'AI features are not available to your role.';
const TITLE = 'AI features are not available to your role';
/** Every path of an AI feature, without the status, which only says what the deployment offers. */
const AI_ROUTE = /^\/v1\/(ask|summary|assistant|agent)(\/|$)|\/(screenings|checked-list|checked-lists|draft\/ai-notes)(\/|$)/;
const AVAILABLE = aiStatusResponseSchema.parse({ ask: { available: true }, summary: { available: true }, assistant: { available: true, messageWords: 200, model: 'synthetic-model' }, agent: { available: true } });

const header = (page: Page) => page.getByRole('banner', { name: 'Investigation' });
const control = (page: Page, name: string) => header(page).getByRole('button', { name, exact: true });
const lockedPage = (page: Page) => page.getByRole('heading', { name: TITLE });
const back = (page: Page) => page.getByRole('link', { name: 'Back to investigations' });

/** Stands for a Viewer on a deployment with every AI feature on, and keeps each request made to an AI route. */
async function asViewer(page: Page): Promise<string[]> {
  const seen: string[] = [];
  await page.route((url) => url.pathname === '/v1/me', async (route) => {
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    await route.fulfill({ json: { ...body, principal: { ...body.principal, role: 'viewer' }, capabilities: ['explore'] } });
  });
  await page.route((url) => url.pathname === '/v1/ai/status', (route) => route.fulfill({ json: AVAILABLE }));
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (AI_ROUTE.test(pathname)) seen.push(`${request.method()} ${pathname}`);
  });
  return seen;
}

async function openWorkspace(page: Page): Promise<void> {
  await page.goto('/dev/open-entity');
  await page.getByRole('button', { name: 'banking-demo' }).click();
  const form = page.getByRole('form', { name: 'Open an entity' });
  await form.getByLabel('Stable ID').fill('AC-1');
  await form.getByRole('button', { name: 'Open' }).click();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
}

async function useByMouseAndKeyboard(page: Page, button: Locator): Promise<void> {
  await button.click({ force: true });
  await button.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await expect(button).toBeFocused();
}

const fitsAcross = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test.describe('AI features for a Viewer', () => {
  test('greys every AI control of an investigation with the reason, opens no panel and sends nothing', async ({ page }) => {
    const seen = await asViewer(page);
    await openWorkspace(page);
    for (const name of ['Ask', 'Assistant', 'Summarize', 'Look for me']) {
      const button = control(page, name);
      await expect(button).toHaveAttribute('aria-disabled', 'true');
      await expect(button).toHaveAccessibleDescription(REASON);
      await expect(button).toHaveAttribute('title', REASON);
      await useByMouseAndKeyboard(page, button);
    }
    await expectFocusVisible(page);
    await expect(page.locator('.ask-panel, .assistant-panel, .summary-panel')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Look for me' })).toHaveCount(0);
    await expect(header(page).getByRole('button', { name: 'Saved checked list' })).toHaveCount(0);
    expect(await fitsAcross(page)).toBe(true);
    expect(seen).toEqual([]);
  });

  test('opens the Assistant from the sidebar on a page that says why, with the way back by keyboard', async ({ page }) => {
    const seen = await asViewer(page);
    await page.goto('/');
    await page.getByRole('link', { name: 'Assistant' }).click();
    await expect(page).toHaveURL(/\/assistant$/);
    await expect(lockedPage(page)).toBeVisible();
    await expect(page.getByText('Viewers can explore a graph, but cannot use Ask, the Assistant or case summaries. An administrator can change your role.')).toBeVisible();
    await expect(page.getByRole('textbox')).toHaveCount(0);
    await expectInsideViewport(page, { card: page.locator('.assistant-locked-card') });
    expect(await fitsAcross(page)).toBe(true);
    await back(page).focus();
    // the ring is drawn for focus the keyboard moved, so it leaves the link and comes back by key
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(back(page)).toBeFocused();
    await expectFocusVisible(page);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/investigations$/);
    expect(seen).toEqual([]);
  });

  test('shows the same page at the address of one investigation\'s chat, after a reload too', async ({ page }) => {
    const seen = await asViewer(page);
    await openWorkspace(page);
    const id = new URL(page.url()).pathname.split('/').pop();
    await page.goto(`/assistant/${id}`);
    await expect(lockedPage(page)).toBeVisible();
    await page.reload();
    await expect(lockedPage(page)).toBeVisible();
    await expect(page.getByRole('textbox')).toHaveCount(0);
    expect(seen).toEqual([]);
  });
});
