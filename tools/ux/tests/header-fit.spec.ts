import { meResponseSchema } from '@neburyx/contracts';
import { expect, test, type Page } from '@playwright/test';
import { expectInsideViewport } from './support/regions.ts';
import { openFixture } from './support/states.ts';

const TITLE = 'Mule account sweep across three regional branches and their payees';
const CASE_REF = 'REF-2026-1041';
const SAVED = /^Saved \d\d:\d\d UTC$/;

const header = (page: Page) => page.getByRole('banner', { name: 'Investigation' });
const pill = (page: Page) => header(page).locator('.header-pill-state');

/** Signed in with that role, on an investigation with a case reference, by default one as long as real ones are. */
async function signedIn(page: Page, role: 'administrator' | 'investigator' | 'viewer', caseRef = CASE_REF): Promise<void> {
  // every control the header can hold, so that the widest header is the one checked
  await page.route((url) => url.pathname === '/v1/ai/status', (route) => route.fulfill({ json: { ask: { available: true }, summary: { available: true }, assistant: { available: true, messageWords: 1000, model: 'claude-sonnet-5-5' }, agent: { available: true } } }));
  await page.route((url) => url.pathname === '/v1/me', async (route) => {
    const body = meResponseSchema.parse(await (await route.fetch()).json());
    const capabilities = role === 'viewer' ? ['explore'] : ['explore', 'save', 'export', 'ai'];
    await route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'proof-1' }, body: JSON.stringify({ ...body, principal: { ...body.principal, role }, capabilities, edition: 'enterprise', identityMode: 'user_based' }) });
  });
  await page.route((url) => /^\/v1\/investigations\/[^/]+$/.test(url.pathname), async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { investigation?: { caseRef: string | null } };
    if (body.investigation !== undefined) body.investigation.caseRef = caseRef;
    await route.fulfill({ response, json: body });
  });
}

/** No label and no action of the header ends past its padding, but the texts kept for a screen reader alone. */
async function expectAllInside(page: Page, when: string, caseRef = CASE_REF): Promise<void> {
  await expect(header(page).getByText(caseRef)).toBeAttached();
  const past = await page.evaluate(() => {
    const bar = document.querySelector('.header-bar');
    if (bar === null) return ['NO_HEADER'];
    const edge = bar.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(bar).paddingRight);
    return [...bar.querySelectorAll('.header-identity > :not(.visually-hidden), .header-actions > :not(.visually-hidden)')]
      .filter((element) => element.getBoundingClientRect().right > edge + 0.5)
      .map((element) => `${element.textContent ?? ''} ends ${Math.round(element.getBoundingClientRect().right - edge)}px past`);
  });
  expect(past, when).toEqual([]);
}

async function reloadedAs(page: Page, state: string): Promise<void> {
  await page.reload();
  await expect(pill(page)).toHaveText(state);
}

test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

for (const role of ['administrator', 'investigator'] as const) {
  test(`keeps Save and every other action inside the window whatever the status says, for an ${role}`, async ({ page }) => {
    await signedIn(page, role);
    const id = await openFixture(page, 'T1');
    for (const action of ['Ask', 'Assistant', 'Summarize', 'Look for me', 'Views', 'Export', 'Save']) await expect(header(page).getByRole('button', { name: new RegExp(`^${action}`) }), action).toBeVisible();
    await expect(pill(page)).toHaveText('Unsaved');
    await expectAllInside(page, 'unsaved');

    await header(page).getByRole('button', { name: 'Save' }).click();
    const dialog = page.getByRole('dialog', { name: 'Save investigation' });
    await dialog.getByLabel('Name').fill(TITLE);
    await dialog.getByRole('button', { name: 'Save investigation' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(pill(page)).toHaveText(SAVED);
    await expect(header(page).getByRole('heading', { level: 1 })).toHaveText(TITLE);
    await expectAllInside(page, 'saved');
    await expectInsideViewport(page, { save: header(page).getByRole('button', { name: 'Save' }) });

    for (const [status, state] of [['closed', 'Closed · read-only'], ['archived', 'Archived · read-only']] as const) {
      expect((await page.request.post('/__support/set-status', { data: { id, status } })).status()).toBe(200);
      await reloadedAs(page, state);
      await expectAllInside(page, status);
    }

    expect((await page.request.post('/__support/set-status', { data: { id, status: 'open' } })).status()).toBe(200);
    expect((await page.request.post('/__support/set-source-state', { data: { id, sourceState: 'repointed' } })).status()).toBe(200);
    await reloadedAs(page, 'Read-only');
    await expectAllInside(page, 'source re-pointed');
  });
}

/** Whether the text of that part of the header ends in an ellipsis. */
const cut = (page: Page, part: string) => header(page).locator(part).evaluate((element) => element.scrollWidth > element.clientWidth);

// the longest reference of the ordinary length, and one far past it
const LONGEST_ORDINARY = 'REF-2026-1041-AB';
const LONG = `REF-${'7'.repeat(40)}`;

for (const caseRef of [CASE_REF, LONGEST_ORDINARY]) {
  test(`keeps every action inside the window with the case reference ${caseRef}, which at 1440 is whole, as is a name of 18 characters`, async ({ page, viewport }) => {
    await signedIn(page, 'investigator', caseRef);
    await openFixture(page, 'T1');
    await header(page).getByRole('button', { name: 'Save' }).click();
    const dialog = page.getByRole('dialog', { name: 'Save investigation' });
    await dialog.getByLabel('Name').fill('Mule account sweep');
    await dialog.getByRole('button', { name: 'Save investigation' }).click();
    await expect(pill(page)).toHaveText(SAVED);
    await expect(header(page).getByText(caseRef)).toBeVisible();
    // at 1280, with every control shown, the row has no room for the whole of it
    if (viewport?.width === 1440) {
      expect(await cut(page, '.header-reference-text'), 'the case reference').toBe(false);
      expect(await cut(page, '.header-title-text'), 'the name').toBe(false);
    }
    await expectAllInside(page, 'saved', caseRef);
  });
}

test('keeps every action inside the window with a long case reference, which ends in an ellipsis', async ({ page }) => {
  await signedIn(page, 'administrator', LONG);
  const id = await openFixture(page, 'T1');
  await expectAllInside(page, 'unsaved', LONG);
  expect((await page.request.post('/__support/set-status', { data: { id, status: 'archived' } })).status()).toBe(200);
  await reloadedAs(page, 'Archived · read-only');
  await expectAllInside(page, 'archived', LONG);
  expect(await cut(page, '.header-reference-text'), 'the long reference').toBe(true);
});

test('keeps the header of a Viewer inside the window', async ({ page }) => {
  await signedIn(page, 'viewer');
  await openFixture(page, 'T1');
  await expect(pill(page)).toHaveText('Not saved · Viewer');
  await expectAllInside(page, 'view only');
});
