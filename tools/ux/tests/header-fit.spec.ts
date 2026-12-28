import { meResponseSchema } from '@neburyx/contracts';
import { expect, test, type Page } from '@playwright/test';
import { ACCESS, readUnderAccess, withAccess } from './support/access.ts';
import { expectInsideViewport } from './support/regions.ts';
import { openFixture } from './support/states.ts';

const TITLE = 'Mule account sweep across three regional branches and their payees';
const CASE_REF = 'REF-2026-1041';
const SAVED = /^Saved \d\d:\d\d UTC$/;

const header = (page: Page) => page.getByRole('banner', { name: 'Investigation' });
const pill = (page: Page) => header(page).locator('.header-pill-state');

/** Signed in with that role, on an investigation with a case reference, by default one as long as real ones are. */
async function signedIn(page: Page, role: 'administrator' | 'investigator' | 'viewer', caseRef: string | null = CASE_REF): Promise<void> {
  // every control the header can hold, so that the widest header is the one checked
  await page.route((url) => url.pathname === '/v1/ai/status', (route) => route.fulfill({ json: { ask: { available: true }, summary: { available: true }, assistant: { available: true, messageWords: 1000, model: 'claude-sonnet-5-5' }, agent: { available: true } } }));
  await readUnderAccess(page);
  await page.route((url) => url.pathname === '/v1/me', async (route) => {
    const body = meResponseSchema.parse(await (await route.fetch()).json());
    const capabilities = role === 'viewer' ? ['explore'] : ['explore', 'save', 'export', 'ai'];
    await route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'proof-1' }, body: JSON.stringify({ ...body, principal: { ...body.principal, role }, capabilities, edition: 'enterprise', identityMode: 'user_based', sources: withAccess(body.sources) }) });
  });
  await page.route((url) => /^\/v1\/investigations\/[^/]+$/.test(url.pathname), async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { investigation?: { caseRef: string | null } };
    if (body.investigation !== undefined) body.investigation.caseRef = caseRef;
    await route.fulfill({ response, json: route.request().method() === 'GET' && response.ok() ? { ...body, access: ACCESS } : body });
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

const breadcrumb = (page: Page) => header(page).getByRole('navigation', { name: 'Breadcrumb' });
const connectedShown = (page: Page) => header(page).locator('.header-source p').evaluate((line) => line.querySelector('.source-status-connected')?.getBoundingClientRect().top === line.querySelector('.source-status-place')?.getBoundingClientRect().top);

/** Saved under that name, so the header holds a name, its status and every action. */
async function savedAs(page: Page, name: string): Promise<void> {
  await header(page).getByRole('button', { name: 'Save' }).click();
  const dialog = page.getByRole('dialog', { name: 'Save investigation' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('button', { name: 'Save investigation' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(pill(page)).toHaveText(SAVED);
}

/** The rail marks where the person is and is reached by keyboard, with or without the breadcrumb. */
async function expectRailLeadsThere(page: Page): Promise<void> {
  const rail = page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Investigations' });
  await expect(rail).toHaveAttribute('aria-current', 'location');
  await rail.focus();
  await expect(rail).toBeFocused();
  await expect(rail).not.toHaveAttribute('tabindex', '-1');
}

// "Investigations /" gives way under 1440 alone, and there only when the row is short of room
for (const { name, title, caseRef, givesWay } of [
  { name: 'a short name and a reference', title: 'Mule account sweep', caseRef: CASE_REF, givesWay: true },
  { name: 'a short name and no reference', title: 'Mule account sweep', caseRef: null, givesWay: false },
  { name: 'a long name and a reference', title: TITLE, caseRef: CASE_REF, givesWay: true },
  { name: 'a long name and no reference', title: TITLE, caseRef: null, givesWay: true },
]) {
  test(`shows the breadcrumb at 1440, and at 1280 only where there is room for it, with ${name}`, async ({ page, viewport }) => {
    await signedIn(page, 'investigator', caseRef);
    await openFixture(page, 'T1');
    await savedAs(page, title);
    const gone = viewport?.width !== 1440 && givesWay;
    await expect(breadcrumb(page)).toBeVisible({ visible: !gone });
    // it gives way before the name is cut, so only a name too long for the row without it is
    if (title !== TITLE) expect(await cut(page, '.header-title-text'), 'the name').toBe(false);
    if (caseRef !== null) await expect.poll(() => cut(page, '.header-reference-text'), { message: 'the case reference' }).toBe(false);
    // "· connected" went before it, and stays gone
    if (gone) expect(await connectedShown(page), '"connected"').toBe(false);
    await expectRailLeadsThere(page);
  });
}

test('keeps the state of a degraded source on the line, and gives up the breadcrumb for it at 1280', async ({ page, viewport }) => {
  await page.route((url) => url.pathname === '/v1/sources', async (route) => {
    const answered = await route.fetch();
    const body = (await answered.json()) as { items: object[] };
    await route.fulfill({ response: answered, json: { ...body, items: body.items.map((source) => ({ ...source, state: 'degraded' })) } });
  });
  // with no reference a connected source leaves the breadcrumb its room at 1280
  await signedIn(page, 'investigator', null);
  await openFixture(page, 'T1');
  await savedAs(page, 'Mule account sweep');
  const stateShown = () => header(page).locator('.header-source p').evaluate((line) => line.querySelector('.source-status-state')?.getBoundingClientRect().top === line.querySelector('.source-status-place')?.getBoundingClientRect().top);
  await expect.poll(stateShown, { message: '"degraded" on the line' }).toBe(true);
  await expect(breadcrumb(page)).toBeVisible({ visible: viewport?.width === 1440 });
});

test('brings the breadcrumb back when the window has the room again', async ({ page }) => {
  await signedIn(page, 'investigator');
  await openFixture(page, 'T1');
  await savedAs(page, 'Mule account sweep');
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(breadcrumb(page)).toBeHidden();
  // wide enough for all of it, and still under the width that keeps the breadcrumb whatever the row holds
  await page.setViewportSize({ width: 1420, height: 800 });
  await expect(breadcrumb(page)).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(breadcrumb(page)).toBeHidden();
});

// the longest reference of the ordinary length, and one far past it
const LONGEST_ORDINARY = 'REF-2026-1041-AB';
const LONG = `REF-${'7'.repeat(40)}`;

for (const caseRef of [CASE_REF, LONGEST_ORDINARY]) {
  test(`keeps every action inside the window with the case reference ${caseRef}, which is whole, as is a name of 18 characters`, async ({ page, viewport }) => {
    await signedIn(page, 'investigator', caseRef);
    await openFixture(page, 'T1');
    await header(page).getByRole('button', { name: 'Save' }).click();
    const dialog = page.getByRole('dialog', { name: 'Save investigation' });
    await dialog.getByLabel('Name').fill('Mule account sweep');
    await dialog.getByRole('button', { name: 'Save investigation' }).click();
    await expect(pill(page)).toHaveText(SAVED);
    await expect(header(page).getByText(caseRef)).toBeVisible();
    expect(await cut(page, '.header-reference-text'), 'the case reference').toBe(false);
    // at 1280 the longest ordinary reference leaves the name a few pixels short even without the breadcrumb
    if (viewport?.width === 1440 || caseRef === CASE_REF) expect(await cut(page, '.header-title-text'), 'the name').toBe(false);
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
