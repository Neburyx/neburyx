import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { linkCheckRequestSchema, meResponseSchema, type LinkOutcome } from '@neburyx/contracts';
import { expectFocusVisible } from './support/controls.ts';
import { expectInsideViewport } from './support/regions.ts';

const PERSON = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Maya Chen', role: 'investigator' };
const SIGNATURE = 'a'.repeat(43);
const SIGNED = `/banking-demo/entity/account/AC-1?expires=1893456000&signature=${SIGNATURE}`;

interface Deployment {
  /** What the check of a link answers. */
  outcome: LinkOutcome;
  /** The bodies of the checks, and the opens asked for. */
  readonly checks: unknown[];
  opens: number;
}

/** Stands for a signed-in person of a deployment with single sign-on, over the support server. */
async function deployment(context: BrowserContext): Promise<Deployment> {
  const state: Deployment = { outcome: 'accepted', checks: [], opens: 0 };
  context.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/v1/investigations') state.opens += 1;
  });
  await context.route((url) => !url.pathname.startsWith('/v1/'), async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    return route.fulfill({ response, body: (await response.text()).replace('</head>', '<meta name="neburyx-identity" content="sso" /></head>') });
  });
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'session' }, body: JSON.stringify({ ...body, principal: PERSON, edition: 'enterprise', identityMode: 'sso' }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/links/verify', (route) => {
    state.checks.push(linkCheckRequestSchema.parse(route.request().postDataJSON()));
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ outcome: state.outcome }) });
  });
  return state;
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
const card = (page: Page) => page.locator('.auth-plain-card');
const home = (page: Page) => page.getByRole('button', { name: 'Go to Neburyx' });

const REFUSED = [
  { outcome: 'expired', title: 'This link has expired', text: 'Links to an investigation stop working after a time. Ask the person who sent it for a new link, or open the investigation from your list.' },
  { outcome: 'not-valid', title: 'This link is not valid', text: 'It may have been changed or copied only in part. Ask the person who sent it for the link again, or open the investigation from your list.' },
] as const;

for (const { outcome, title, text } of REFUSED) {
  test(`shows a link that ${outcome === 'expired' ? 'has expired' : 'is not valid'} as a card in the middle of the window, with nothing of the link and nothing opened`, async ({ page, context }, testInfo) => {
    const state = await deployment(context);
    state.outcome = outcome;
    await page.goto(SIGNED);
    await expect(heading(page, title)).toBeFocused();
    await expect(card(page)).toContainText(text);
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(/banking-demo|AC-1|account/);
    await expectInsideViewport(page, { card: card(page) }, { bottom: true });
    const size = page.viewportSize();
    const box = await card(page).boundingBox();
    if (size === null || box === null) throw new Error('the card has a box in a window');
    expect(box.width).toBe(460);
    expect(Math.abs(box.x + box.width / 2 - size.width / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.y + box.height / 2 - size.height / 2)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath(`link-${outcome}.png`) });
    expect(state.checks).toEqual([{ sourceId: 'banking-demo', entityType: 'account', stableId: 'AC-1', expires: '1893456000', signature: SIGNATURE }]);
    expect(state.opens).toBe(0);

    await page.keyboard.press('Tab');
    await expect(home(page)).toBeFocused();
    await expectFocusVisible(page);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/:\d+\/$/);
  });
}

test('checks a link before it opens it, and opens an accepted one', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto(SIGNED);
  await expect(page).toHaveURL(/\/explore\/[0-9a-f-]{36}$/);
  expect(state.checks).toHaveLength(1);
  expect(state.opens).toBe(1);
  await expectInsideViewport(page, { navigation: page.getByRole('navigation', { name: 'Main' }) });
  await page.keyboard.press('Tab');
  await expectFocusVisible(page);
});

test('shows a damaged link as not valid without asking anything of it', async ({ page, context }) => {
  const state = await deployment(context);
  await page.goto('/banking-demo/entity/account/AC-1?expires=1&expires=2');
  await expect(heading(page, 'This link is not valid')).toBeVisible();
  await expectInsideViewport(page, { card: card(page) }, { bottom: true });
  await page.keyboard.press('Tab');
  await expectFocusVisible(page);
  expect(state.checks).toEqual([]);
  expect(state.opens).toBe(0);
});
