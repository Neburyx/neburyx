import { readFileSync } from 'node:fs';
import { meResponseSchema, REVEAL_MARKER_HEADER } from '@neburyx/contracts';
import { expect, test, type Page, type Request } from '@playwright/test';
import { canvasOf } from './support/workspace.ts';

// the server that lists two sources
test.use({ baseURL: 'http://127.0.0.1:4175' });

const inspector = (page: Page) => page.getByRole('complementary', { name: 'Inspector' });
const maskSwitch = (page: Page) => inspector(page).getByRole('switch', { name: 'Mask sensitive values' });
const sourceLine = (page: Page) => page.locator('section[aria-label="Source"]');

async function reachByKeyboard(page: Page): Promise<void> {
  await inspector(page).getByRole('tab', { name: 'Properties' }).focus();
  for (let step = 0; step < 12 && !(await maskSwitch(page).evaluate((element) => element === document.activeElement)); step += 1) await page.keyboard.press('Tab');
  await expect(maskSwitch(page)).toBeFocused();
}

/** Answers `/v1/me` as for a signed-in person whose policy masks both sources and whose grant lets them reveal the first only. */
async function asGrantHolder(page: Page): Promise<void> {
  await page.route('**/v1/me', async (route) => {
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    await route.fulfill({ response, json: { ...body, sources: body.sources.map((source) => ({ ...source, maskedByPolicy: true, viewSensitive: source.sourceId === 'banking-demo', canReveal: source.sourceId === 'banking-demo' })) } });
  });
}

interface Operation {
  readonly parameters?: ReadonlyArray<{ readonly name: string }>;
  readonly requestBody?: unknown;
}

const DOCUMENT = JSON.parse(readFileSync(new URL('../../../packages/contracts/openapi.json', import.meta.url), 'utf8')) as { readonly paths: Readonly<Record<string, Readonly<Record<string, Operation>>>> };

/** Every operation of the API document that takes `mask`, so that a request that leaves the flag out is seen too. */
const TAKES_MASK = Object.entries(DOCUMENT.paths).flatMap(([path, operations]) =>
  Object.entries(operations)
    .filter(([, operation]) => operation.parameters?.some((parameter) => parameter.name === 'mask') === true || JSON.stringify(operation.requestBody ?? {}).includes('"mask":{'))
    .map(([method]) => ({ method: method.toUpperCase(), path: new RegExp(`^${path.replaceAll(/\{\w+\}/g, '[^/]+')}$`) })),
);

interface Told {
  readonly request: string;
  /** What the request says of masking; `omitted` where it says nothing. */
  readonly mask: string;
  readonly marker: string | undefined;
}

/** What each request that takes `mask` says of masking. */
function recording(page: Page): Told[] {
  const told: Told[] = [];
  page.on('request', (request: Request) => {
    const url = new URL(request.url());
    const method = request.method();
    if (url.pathname === '/v1/evidence-packs/status' || !TAKES_MASK.some((operation) => operation.method === method && operation.path.test(url.pathname))) return;
    const body = request.postData();
    const mask = body === null ? url.searchParams.get('mask') : (JSON.parse(body) as { readonly mask?: unknown }).mask;
    told.push({ request: `${method} ${url.pathname.replace(/[0-9a-f-]{36}/, ':id')}`, mask: mask === null || mask === undefined ? 'omitted' : String(mask), marker: request.headers()[REVEAL_MARKER_HEADER] });
  });
  return told;
}

/** The requests that ask for values, or carry the mark of a reveal. */
const revealing = (told: readonly Told[]): Told[] => told.filter((each) => each.mask === 'false' || each.marker !== undefined);

async function openIn(page: Page, source: string, stableId: string, caseRef: string): Promise<void> {
  await page.getByRole('button', { name: source, exact: true }).click();
  const form = page.getByRole('form', { name: 'Open an entity' });
  await form.getByLabel('Stable ID').fill(stableId);
  await form.getByLabel('Case reference (optional)').fill(caseRef);
  await form.getByRole('button', { name: 'Open' }).click();
  await expect(page).toHaveURL(/\/explore\/[0-9a-f-]{36}$/);
  await expect(sourceLine(page)).toContainText(source);
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
}

async function openProperties(page: Page): Promise<void> {
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await inspector(page).getByRole('tab', { name: 'Properties' }).click();
}

test('a reveal holds for its own source in one page: values there, the mask kept on another, and values again on return', async ({ page }) => {
  const told = recording(page);
  await asGrantHolder(page);
  await page.goto('/dev/open-entity');
  const first = `CASE-RV-${Date.now()}`;
  await openIn(page, 'banking-demo', 'pii-1', first);
  await openProperties(page);
  await expect(maskSwitch(page)).toBeChecked();
  await expect(inspector(page).getByText('A••• S•••').first()).toBeVisible();
  expect(told.length).toBeGreaterThan(0);
  expect(revealing(told), 'before the reveal no request asks for values').toEqual([]);

  await expect(inspector(page).getByText('You can show sensitive values because your grant allows it. Every reveal is recorded in the audit log.')).toBeVisible();

  told.length = 0;
  await reachByKeyboard(page);
  await page.keyboard.press('Space');
  await expect(maskSwitch(page)).not.toBeChecked();
  await expect(inspector(page).getByText('Off · your grant allows it')).toBeVisible();
  await expect(maskSwitch(page)).toBeFocused();
  await expect(inspector(page).getByText('Ana Silva').first()).toBeVisible();
  // the investigation's stored title is made without the value and stays as it was
  await expect(page.getByRole('heading', { level: 1 })).not.toContainText('Ana Silva');
  await page.locator('.table-toggle').click();
  await expect(page.getByRole('region', { name: 'Table', exact: true }).getByText('Ana Silva').first()).toBeVisible();
  await expect.poll(() => told.length).toBeGreaterThan(0);
  const marker = told[0]?.marker;
  expect(marker).toMatch(/^[0-9a-f-]{36}$/);
  expect(told.filter((each) => each.mask !== 'false' || each.marker !== marker), 'every read of the turn says the same').toEqual([]);

  told.length = 0;
  await page.goBack();
  await openIn(page, 'claims-demo', 'pii-2', `${first}-B`);
  await openProperties(page);
  await expect(maskSwitch(page)).toBeChecked();
  await expect(maskSwitch(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(inspector(page).getByText('A••• S•••').first()).toBeVisible();
  await expect(page.getByText('Ana Silva')).toHaveCount(0);
  expect(told.length).toBeGreaterThan(0);
  expect(revealing(told), 'the other source is told nothing of the reveal').toEqual([]);

  told.length = 0;
  await page.goBack();
  await openIn(page, 'banking-demo', 'pii-1', first);
  await openProperties(page);
  await expect(maskSwitch(page)).not.toBeChecked();
  await expect(inspector(page).getByText('Ana Silva').first()).toBeVisible();
  // the view was kept and is not read again, so an export is what asks the server here
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export current view' });
  await dialog.getByRole('button', { name: 'Download JSON' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => told.length).toBeGreaterThan(0);
  expect(told.filter((each) => each.mask !== 'false' || each.marker !== marker), 'the same turn of the switch keeps its marker').toEqual([]);

  told.length = 0;
  await maskSwitch(page).focus();
  await page.keyboard.press('Space');
  await expect(maskSwitch(page)).toBeChecked();
  await expect(inspector(page).getByText('A••• S•••').first()).toBeVisible();
  await expect(page.getByText('Ana Silva')).toHaveCount(0);
  expect(told.length).toBeGreaterThan(0);
  expect(revealing(told), 'masking on again').toEqual([]);
});
