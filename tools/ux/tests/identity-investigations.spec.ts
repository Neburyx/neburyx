import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { investigationListResponseSchema } from '@neburyx/contracts';
import { withAccess } from './support/access.ts';
import { expectFocusVisible } from './support/controls.ts';
import { boxOf, expectInsideViewport } from './support/regions.ts';

const OWNER = 'Alexandria Montgomery-Featherstonehaugh of the Night Reviews';
const FOOTNOTE = 'A named view is a saved copy of exploration state. It never changes; restoring one copies it into your own draft. An evidence pack is a signed, point-in-time record.';

type Role = 'administrator' | 'investigator' | 'viewer';

interface Deployment {
  role: Role;
  /** `false` once the person's last grant was removed by the host command. */
  granted: boolean;
  /** How many investigations the person has on their granted sources. */
  own: number;
}

const counted = (value: number, scope: string) => ({ value, quality: 'exact', scope });

const item = (index: number) => ({
  id: `0198c0de-0000-7000-8000-${String(100 + index).padStart(12, '0')}`,
  title: `Account AC-${index}`,
  caseRef: `REF-${index}`,
  status: 'open',
  sourceId: 'demo',
  sourceAlias: 'Demo graph',
  sourceState: 'available',
  startingEntity: { entityType: 'account', stableId: `AC-${index}` },
  save: { state: 'unsaved', savedAt: null },
  nodeCount: 12,
  edgeCount: 14,
  createdAt: '2026-10-01T09:00:00.000Z',
  lastEditedAt: '2026-10-02T09:00:00.000Z',
  version: 1,
  owner: { name: OWNER },
});

/** Stands for a deployment where people sign in: who is signed in and what their lists answer, over the support server. */
async function deployment(context: BrowserContext, role: Role, own: number): Promise<Deployment> {
  const state: Deployment = { role, granted: true, own };
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { sources: object[] };
    const principal = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: state.role };
    const capabilities = state.role === 'viewer' ? ['explore'] : ['explore', 'save', 'export'];
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'proof-1' }, body: JSON.stringify({ ...body, principal, capabilities, sources: state.granted ? withAccess(body.sources) : [], edition: 'enterprise', identityMode: 'user_based' }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: true }) }));
  await context.route((url) => url.pathname === '/v1/investigations', (route) => {
    const held = state.granted ? state.own : 0;
    const open = new URL(route.request().url()).searchParams.get('status') === 'open';
    const items = open ? Array.from({ length: held }, (_, index) => item(index + 1)) : [];
    const answer = investigationListResponseSchema.parse({
      items,
      nextCursor: null,
      counts: { investigations: counted(held, 'investigations'), sources: counted(held === 0 ? 0 : 1, 'investigation-sources'), all: counted(held, 'all-investigations'), savedViews: { count: counted(0, 'named-views'), lastEditedAt: null } },
      matching: counted(items.length, 'investigations-matching'),
      retention: { deletedInvestigationsDays: 30 },
    });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(answer) });
  });
  return state;
}

const panel = (page: Page) => page.locator('.investigations-nothing');
const tabs = (page: Page) => page.getByRole('tab');
const filters = (page: Page) => page.getByRole('group', { name: 'Filter investigations' });
const sourceRegion = (page: Page) => page.getByRole('region', { name: 'Source' });

async function open(page: Page) {
  await page.goto('/investigations');
  await expect(page.getByRole('heading', { level: 1, name: /Investigations/ })).toBeVisible();
}

test('lists the person’s own work with each owner’s whole name, and opens a row by keyboard', async ({ page, context }) => {
  await deployment(context, 'administrator', 2);
  await open(page);
  await expect(page.getByRole('columnheader', { name: 'Owner' })).toBeVisible();
  await expect(page.locator('.page-title .page-tag')).toHaveCount(0);
  await expect(filters(page)).toContainText('Archived are hidden. Counts are shown only on investigations you created.');
  await expect(page.getByText(FOOTNOTE)).toBeVisible();
  const cell = page.getByRole('cell', { name: OWNER }).first();
  await expect(cell).toBeVisible();
  expect(await cell.evaluate((element) => element.scrollWidth <= element.clientWidth), 'the owner name is cut off').toBe(true);
  await page.getByRole('link', { name: 'Account AC-1' }).focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expectFocusVisible(page);
  await expectInsideViewport(page, { table: page.getByRole('table'), filters: filters(page) });
});

for (const { role, text, action } of [
  { role: 'administrator', text: 'Start one from Home: search for an entity or open a pattern.', action: true },
  { role: 'investigator', text: 'Start one from Home: search for an entity or open a pattern.', action: true },
  { role: 'viewer', text: 'Viewers can explore, but cannot start an investigation.', action: false },
] as const) {
  test(`shows the panel of a signed-in ${role} with no investigation`, async ({ page, context }) => {
    await deployment(context, role, 0);
    await open(page);
    await expect(panel(page).getByRole('heading', { name: 'No investigations yet' })).toBeVisible();
    await expect(panel(page)).toContainText(text);
    await expect(filters(page)).toHaveCount(role === 'administrator' ? 1 : 0);
    await expect(tabs(page).first()).toHaveText('Investigations (0)');
    if (role === 'administrator') {
      const above = await boxOf(filters(page));
      expect((await boxOf(panel(page))).y - (above.y + above.height), 'the gap above the panel').toBeCloseTo(24, 0);
    }
    const home = panel(page).getByRole('link', { name: 'Go to Home' });
    await expect(home).toHaveCount(action ? 1 : 0);
    const control = action ? home : tabs(page).first();
    await control.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expectFocusVisible(page);
    await expectInsideViewport(page, { panel: panel(page), footnote: page.getByText(FOOTNOTE) });
  });
}

for (const { role, text } of [
  { role: 'administrator', text: 'An investigation opens on a granted source. Grant a source (the deployment guide shows how), then start one from Home.' },
  { role: 'investigator', text: 'An investigation opens on a granted source. Ask an administrator for access.' },
  { role: 'viewer', text: 'An investigation opens on a granted source. Ask an administrator for access.' },
] as const) {
  test(`says that no source is granted to a signed-in ${role} whose last grant was removed while the page was open`, async ({ page, context }) => {
    const state = await deployment(context, role, 1);
    await open(page);
    await expect(page.getByRole('link', { name: 'Account AC-1' })).toBeVisible();
    state.granted = false;
    await page.getByLabel('Status').focus();
    await page.getByLabel('Status').selectOption('closed');
    await expect(panel(page).getByRole('heading', { name: 'No source is granted to you' })).toBeVisible();
    await expect(panel(page)).toContainText(text);
    await expect(panel(page).getByRole('link')).toHaveCount(0);
    await expect(panel(page).getByRole('button')).toHaveCount(0);
    await expect(filters(page)).toHaveCount(0);
    await expect(page.locator('.page-heading')).toContainText('No source granted');
    await expect(sourceRegion(page)).toContainText('No source granted');
    await expect(tabs(page).nth(0)).toHaveText('Investigations (0)');
    await expect(tabs(page).nth(1)).toHaveText('Saved views (0)');
    // the list that had the focus went with the filter bar, so the notice takes it
    await expect(panel(page)).toBeFocused();
    await expectFocusVisible(page);
    await expectInsideViewport(page, { panel: panel(page), footnote: page.getByText(FOOTNOTE) });
  });
}
