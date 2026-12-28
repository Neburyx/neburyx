import { expect, test, type BrowserContext, type Route } from '@playwright/test';
import { investigationResponseSchema, meResponseSchema, sourcesResponseSchema } from '@neburyx/contracts';
import { ACCESS, readUnderAccess, withAccess } from './support/access.ts';
import { canvasOf, openWithDraft } from './support/workspace.ts';

const IDS = ['AC-1', 'AC-2', 'AC-3'];
const SOURCE_ID = 'banking-demo';
const PERSON = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: 'investigator' };

/** Stands for a deployment where people sign in, which answers nothing stored of a source that is gone. */
async function answersNothingStored(context: BrowserContext): Promise<void> {
  await readUnderAccess(context);
  await context.route((url) => url.pathname === '/v1/me', async (route: Route) => {
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'session' }, body: JSON.stringify({ ...body, principal: PERSON, edition: 'enterprise', identityMode: 'user_based', sources: withAccess(body.sources) }) });
  });
  await context.route((url) => /^\/v1\/investigations\/[0-9a-f-]{36}$/.test(url.pathname), async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const read = investigationResponseSchema.parse(await response.json());
    const draft = { ...read.draft, layout: { ...read.draft.layout, nodes: [], edges: [], groups: [] }, queryContext: { ...read.draft.queryContext, loaded: { nodes: [], edges: [] }, expansions: [] } };
    return route.fulfill({ response, json: { ...read, access: ACCESS, investigation: { ...read.investigation, title: 'Investigation', startingEntity: null }, draft } });
  });
}

/** A source that is no longer configured is in no list of sources. */
async function listsNoSource(context: BrowserContext): Promise<void> {
  await context.route((url) => url.pathname === '/v1/sources', async (route: Route) => {
    const response = await route.fetch();
    const body = sourcesResponseSchema.parse(await response.json());
    return route.fulfill({ response, json: { ...body, items: body.items.filter((source) => source.id !== SOURCE_ID) } });
  });
}

const STATES = [
  ['removed', 'Source removed', 'The source this investigation used is no longer configured.', 'No source reads run. You can delete the investigation.'],
  ['repointed', 'Source re-pointed', 'This source now points to a different database.', 'An operator must confirm the rebind. This investigation is read-only and runs no source reads.'],
] as const;

for (const [sourceState, chip, headline, line] of STATES) {
  test(`a signed-in person sees an empty canvas under the banner of a ${sourceState} source`, async ({ page, context }) => {
    const id = await openWithDraft(page, IDS, (index) => ({ x: index * 100, y: index * 50 }));
    expect((await page.request.post('/__support/set-source-state', { data: { id, sourceState } })).status()).toBe(200);
    await answersNothingStored(context);
    if (sourceState === 'removed') await listsNoSource(context);
    await page.reload();
    const banner = page.getByRole('region', { name: 'Request status' });
    await expect(banner).toContainText(chip);
    await expect(banner).toContainText(headline);
    await expect(banner).toContainText(line);
    await expect(page.getByRole('heading', { level: 1, name: 'Investigation' })).toBeVisible();
    await expect(page.getByRole('banner', { name: 'Investigation' }).getByText('Read-only', { exact: true })).toBeVisible();
    await expect(page.getByText(/AC-\d/)).toHaveCount(0);
    for (const entry of await canvasOf(page).all()) await expect(entry).toHaveAttribute('data-drawn-entities', '0');
    await expect(page.getByRole('group', { name: 'Graph scope' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Table', exact: true })).toBeVisible();
    if (sourceState === 'removed') await expect(page.getByRole('banner', { name: 'Investigation' })).toContainText(`${SOURCE_ID} · read-only · unknown`);
    const remove = banner.getByRole('button', { name: 'Delete' });
    await expect(remove).toHaveCount(sourceState === 'removed' ? 1 : 0);
    if (sourceState === 'removed') {
      await remove.focus();
      await expect(remove).toBeFocused();
    }
    await test.info().attach(sourceState, { body: await page.screenshot(), contentType: 'image/png' });
  });
}
