import { expect, test, type Page } from '@playwright/test';
import { meResponseSchema, sourceProfileSchema, sourcesResponseSchema } from '@neburyx/contracts';

const SECOND = 'second-demo';

const picker = (page: Page) => page.getByRole('combobox', { name: 'Source' });
const main = (page: Page) => page.getByRole('main');
const sourceLine = (page: Page) => page.getByRole('region', { name: 'Source', exact: true });
const healthBlocks = (page: Page) => page.locator('.source-health-block h3');

/** Stands for a server that names the sources a person may read, to the list and to the person's facts alike: one, and a second while it is granted. */
async function listing(page: Page): Promise<{ first: string; grantSecond(granted: boolean): void }> {
  let both = false;
  const { items } = sourcesResponseSchema.parse(await (await page.request.get('/v1/sources')).json());
  const [first] = items;
  if (first === undefined) throw new Error('the server lists a source');
  const me = meResponseSchema.parse(await (await page.request.get('/v1/me')).json());
  const profile = sourceProfileSchema.parse(await (await page.request.get(`/v1/sources/${first.id}/profile`)).json());
  const listed = () => (both ? [first, { ...first, id: SECOND, alias: SECOND }] : [first]);
  await page.route((url) => url.pathname === '/v1/sources', (route) => route.fulfill({ json: { items: listed(), nextCursor: null } }));
  await page.route((url) => url.pathname === '/v1/me', (route) => route.fulfill({ json: { ...me, sources: listed().map((source) => ({ sourceId: source.id, viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: source.synthetic })) } }));
  await page.route((url) => url.pathname === `/v1/sources/${SECOND}/profile`, (route) => route.fulfill({ json: { ...profile, sourceId: SECOND } }));
  return { first: first.alias, grantSecond: (granted) => void (both = granted) };
}

/** What every page shows of a person who reads one source: its name, and no way to another. */
async function showsOneSource(page: Page, first: string): Promise<void> {
  await page.goto('/');
  await expect(healthBlocks(page)).toHaveText([first]);
  await expect(sourceLine(page)).toContainText(first);
  await expect(picker(page)).toHaveCount(0);
  await page.goto('/search');
  await expect(sourceLine(page)).toContainText(first);
  await expect(picker(page)).toHaveCount(0);
  await page.goto('/patterns');
  await expect(sourceLine(page)).toContainText(first);
  await expect(page.getByRole('tablist')).toBeVisible();
  await expect(picker(page)).toHaveCount(0);
  await page.goto('/sources');
  await expect(main(page)).toContainText(first);
  await expect(page.getByText(SECOND)).toHaveCount(0);
}

test('Home, the three pickers, the sidebar and the Sources page follow the sources a person may read, after a grant and after a revoke', async ({ page }) => {
  // Home shows its sources once there is work to show: an investigation made by opening one entity
  await page.goto(`/banking-demo/entity/account/LIST-${String(Date.now()).slice(-8)}`);
  await expect(page).toHaveURL(/\/explore\//);
  const sources = await listing(page);
  await showsOneSource(page, sources.first);

  sources.grantSecond(true);
  await page.goto('/');
  await expect(healthBlocks(page)).toHaveText([sources.first, SECOND]);
  await expect(sourceLine(page)).toContainText('2 sources');
  await expect(picker(page).getByRole('option')).toHaveText([sources.first, SECOND]);
  await page.goto('/search');
  await expect(picker(page).getByRole('option')).toHaveText([sources.first, SECOND]);
  await page.goto('/patterns');
  await expect(picker(page).getByRole('option', { disabled: false })).toHaveText([sources.first, SECOND]);
  await page.goto('/sources');
  await expect(main(page)).toContainText(SECOND);

  sources.grantSecond(false);
  await showsOneSource(page, sources.first);
});
