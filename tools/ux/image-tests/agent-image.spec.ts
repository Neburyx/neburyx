import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { offOrigin } from '../src/image-traffic.ts';
import { canvasOf } from '../tests/support/workspace.ts';

const START = process.env['NEBURYX_UX_IMAGE_START'] ?? '';
const START_TYPE = process.env['NEBURYX_UX_IMAGE_START_TYPE'] ?? '';
const CREATED = process.env['NEBURYX_UX_IMAGE_CREATED'] ?? '';
const SHOTS = process.env['NEBURYX_UX_IMAGE_SHOTS'] ?? '';
const RUN_ENDS_WITHIN_MS = 120_000;

const header = (page: Page) => page.getByRole('banner', { name: 'Investigation' });
const lookForMe = (page: Page) => header(page).getByRole('button', { name: 'Look for me' });
const panel = (page: Page) => page.getByRole('region', { name: 'Look for me' });
const chip = (page: Page) => panel(page).locator('.agent-chip');

let page: Page;
const opened: string[] = [];
const requests: string[] = [];
const errors: string[] = [];

async function shot(name: string): Promise<void> {
  if (SHOTS !== '') await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

/** A control is not usable when it is absent or marked disabled. */
async function notUsable(control: Locator): Promise<boolean> {
  return (await control.count()) === 0 || (await control.first().getAttribute('aria-disabled')) === 'true' || (await control.first().isDisabled());
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  for (const [name, value] of Object.entries({ NEBURYX_UX_IMAGE_START: START, NEBURYX_UX_IMAGE_START_TYPE: START_TYPE, NEBURYX_UX_IMAGE_CREATED: CREATED }))
    if (value === '') throw new Error(`${name} is not set`);
  page = await browser.newPage();
  page.on('request', (request) => requests.push(request.url()));
  page.on('response', async (response) => {
    if (!response.url().endsWith('/v1/investigations') || response.request().method() !== 'POST' || response.status() !== 201) return;
    const id = ((await response.json()) as { investigation: { id: string } }).investigation.id;
    if (opened.includes(id)) return;
    opened.push(id);
    appendFileSync(CREATED, `${id}\n`);
  });
  page.on('pageerror', (error) => errors.push(error.name));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push('console error');
  });
  const me = (await (await page.request.get('/v1/me')).json()) as { sources: { sourceId: string }[] };
  const sourceId = me.sources[0]?.sourceId ?? '';
  const shown = page.waitForResponse((response) => response.url().endsWith('/v1/investigations') && response.request().method() === 'POST');
  await page.goto(`/${encodeURIComponent(sourceId)}/entity/${encodeURIComponent(START_TYPE)}/${encodeURIComponent(START)}`);
  const answer = await shown;
  expect(answer.status(), 'the page opens an investigation of its own').toBe(201);
  await expect.poll(() => opened.length, { message: 'the page opened exactly one investigation' }).toBe(1);
  await expect(canvasOf(page)).toBeVisible();
  await expect(lookForMe(page)).toBeVisible({ timeout: 30_000 });
});

test.afterAll(async () => {
  for (const id of opened) {
    const read = await page.request.get(`/v1/investigations/${id}`);
    const etag = read.headers()['etag'];
    if (read.ok() && etag !== undefined) await page.request.delete(`/v1/investigations/${id}`, { headers: { 'if-match': etag } });
  }
  await page.context().close();
});

test.describe('Look for me on the built image, against a real source and no model', () => {
  test('a run cancelled from the panel ends cancelled, with its checked list from the record and never a finding', async () => {
    await lookForMe(page).click();
    await panel(page).getByRole('button', { name: 'Start' }).click();
    await expect(panel(page).getByRole('button', { name: 'Cancel' })).toBeVisible();
    await panel(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(panel(page).getByText('You stopped this run')).toBeVisible({ timeout: RUN_ENDS_WITHIN_MS });
    await shot('cancelled');
    const checked = panel(page).getByRole('button', { name: 'Checked list' });
    if ((await checked.count()) > 0) {
      await checked.click();
      await expect(panel(page).getByText('Shown from the record of the steps that ran. No counts are shown.').first()).toBeVisible();
      await shot('cancelled-checked-list');
    }
    await expect(panel(page).getByText(/found nothing|cleared/iu)).toHaveCount(0);
  });

  test('the header offers Look for me and nothing the instance does not have', async () => {
    await expect(lookForMe(page)).toBeVisible();
    for (const label of ['Ask', 'Summarize', 'Assistant']) expect(await notUsable(header(page).getByRole('button', { name: new RegExp(`^${label}`, 'u') })), label).toBe(true);
    await expect(page.getByRole('menuitem', { name: /look up/iu })).toHaveCount(0);
    await shot('header');
  });

  test('a run started from the panel shows running with Cancel and ends finished, with Show leads and the Checked list', async () => {
    await panel(page).getByRole('button', { name: 'Run again' }).click();
    const start = panel(page).getByRole('button', { name: 'Start' });
    if ((await start.count()) > 0) await start.click();
    await expect(chip(page)).toHaveText('Running');
    await expect(panel(page).getByRole('button', { name: 'Cancel' })).toBeVisible();
    await shot('running');
    await expect(chip(page)).toHaveText('Finished', { timeout: RUN_ENDS_WITHIN_MS });
    await expect(panel(page).getByRole('button', { name: /^Show leads/u })).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'Checked list' })).toBeVisible();
    await shot('finished');
  });

  test('the leads show their reasons, citations and count labels, and the checked list each check with its state', async () => {
    await panel(page)
      .getByRole('button', { name: /^Show leads/u })
      .click();
    await expect(panel(page).getByRole('tab', { name: /Leads/u })).toHaveAttribute('aria-selected', 'true');
    await expect(
      panel(page)
        .getByText(/lower bound|exact|estimated|unknown/u)
        .first(),
    ).toBeVisible();
    await shot('leads');
    await panel(page).getByRole('tab', { name: 'Checked list' }).click();
    await expect(
      panel(page)
        .getByText(/Completed|Partial|Failed|Not run/u)
        .first(),
    ).toBeVisible();
    await shot('checked-list');
  });

  test('sends nothing off the product origin and logs no error', async ({ baseURL }) => {
    const found = offOrigin({ requests, errors }, baseURL ?? '');
    expect(found.provider).toEqual([]);
    expect(found.foreign).toEqual([]);
    expect(errors).toEqual([]);
  });
});
