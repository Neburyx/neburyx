import { ERROR_TABLE, investigationResponseSchema, meResponseSchema, oversightOpenResponseSchema } from '@neburyx/contracts';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { ACCESS, readUnderAccess, withAccess } from './support/access.ts';
import { signedInForAdminSources, signedInForAiPrivacy, signedInForAudit, signedInForInvites, signedInForOverview, signedInForQueryBudgets } from './support/console-overview.ts';
import { expectFocusVisible } from './support/controls.ts';
import { openFixture } from './support/states.ts';

const HEADERS = { 'content-type': 'application/json', 'x-neburyx-proof': 'proof-1' };
const LOST = 'You no longer have access to this page.';
const OVERSIGHT_ID = '0198c0de-0000-7000-8000-0000000000f1';
const OVERSIGHT_TITLE = 'Mule account sweep';

const PAGES = [
  { path: '/admin', title: 'Overview' },
  { path: '/admin/sources', title: 'Sources' },
  { path: '/admin/users', title: 'Users and source access' },
  { path: '/admin/audit', title: 'Audit log' },
  { path: '/admin/query-budgets', title: 'Query budgets' },
  { path: '/admin/ai-privacy', title: 'AI and privacy' },
] as const;

const EVERYONE = '/investigations?oversight=1';

type Role = 'administrator' | 'investigator' | 'viewer';
type Mode = 'user_based' | 'sso';

/** Who `/v1/me` says is signed in, read at each request, so that a test can change it while a page is open. */
async function signedIn(context: BrowserContext, who: { role: Role; mode: Mode }) {
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    const principal = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: who.role };
    const capabilities = who.role === 'viewer' ? ['explore'] : ['explore', 'save', 'export', 'ai'];
    return route.fulfill({ headers: HEADERS, body: JSON.stringify({ ...body, principal, capabilities, sources: withAccess(body.sources), edition: 'enterprise', identityMode: who.mode }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ json: { identityMode: who.mode, organization: 'Example Bank (synthetic)', syntheticData: true } }));
}

/** Every request of the console's own data: the administrative reads, and another person's investigations. */
function consoleRequests(page: Page): string[] {
  const sent: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/v1/admin') || url.pathname.endsWith('/oversight') || url.searchParams.get('oversight') === 'true') sent.push(`${url.pathname}${url.search}`);
  });
  return sent;
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });

async function expectNothingOfTheConsole(page: Page) {
  await expect(page.getByRole('navigation', { name: 'Administration' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Oversight (Administrator)' })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('Avery Quinn');
}

for (const role of ['viewer', 'investigator'] as const) {
  test(`shows a signed-in ${role} no console page at any console address`, async ({ context, page }) => {
    await signedInForOverview(context);
    await signedIn(context, { role, mode: 'user_based' });
    const sent = consoleRequests(page);
    for (const { path } of PAGES) {
      await page.goto(path);
      await expect(heading(page, 'Page not found')).toBeVisible();
      await expectNothingOfTheConsole(page);
    }
    await page.goto(`/explore/oversight/${OVERSIGHT_ID}`);
    await expect(heading(page, 'Page not found')).toBeVisible();
    await expectNothingOfTheConsole(page);
    // the switch of the address is not theirs: they get their own list
    await page.goto(EVERYONE);
    await expect(heading(page, 'Investigations')).toBeVisible();
    await expectNothingOfTheConsole(page);
    expect(sent).toEqual([]);
  });
}

test('sends a signed-out person from every console address to the sign-in page', async ({ context, page }) => {
  const { status, retryable, message } = ERROR_TABLE.UNAUTHENTICATED;
  await context.route((url) => url.pathname === '/v1/me', (route) => route.fulfill({ status, headers: HEADERS, json: { error: { code: 'UNAUTHENTICATED', message, retryable, traceId: 'ux' } } }));
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ json: { identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: true } }));
  const sent = consoleRequests(page);
  for (const path of [...PAGES.map((entry) => entry.path), `/explore/oversight/${OVERSIGHT_ID}`, EVERYONE]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/signin/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectNothingOfTheConsole(page);
  }
  expect(sent).toEqual([]);
});

test('shows no console page where there is no sign-in', async ({ page }) => {
  const sent = consoleRequests(page);
  for (const path of [...PAGES.map((entry) => entry.path), `/explore/oversight/${OVERSIGHT_ID}`]) {
    await page.goto(path);
    await expect(heading(page, 'Page not found')).toBeVisible();
    await expectNothingOfTheConsole(page);
  }
  await page.goto(EVERYONE);
  await expect(heading(page, 'Investigations')).toBeVisible();
  await expectNothingOfTheConsole(page);
  expect(sent).toEqual([]);
});

/** Another person's investigation, as the server opens it for an Administrator, laid out as a fixture of the support server. */
async function oversightOpen(page: Page) {
  const id = await openFixture(page, 'T1');
  const read = investigationResponseSchema.parse(await (await page.request.get(`/v1/investigations/${id}`)).json());
  const { version: _version, ...investigation } = read.investigation;
  const theirs = oversightOpenResponseSchema.parse({ investigation: { ...investigation, title: OVERSIGHT_TITLE, caseRef: 'REF-2026-1041', owner: { name: 'Maya Chen' }, access: 'oversight' }, layout: read.draft.layout, queryContext: read.draft.queryContext, access: ACCESS });
  await readUnderAccess(page.context());
  await page.context().route((url) => url.pathname === `/v1/investigations/${id}/oversight`, (route) => route.fulfill({ json: theirs }));
  return id;
}

async function everyConsoleRead(context: BrowserContext) {
  await signedInForAdminSources(context);
  await signedInForInvites(context);
  await signedInForAudit(context);
  await signedInForQueryBudgets(context);
  await signedInForAiPrivacy(context);
}

test('opens Audit and AI and privacy from the navigation by keyboard', async ({ context, page }) => {
  await everyConsoleRead(context);
  await page.goto('/admin');
  const navigation = page.getByRole('navigation', { name: 'Administration' });
  for (const name of ['Audit log', 'AI and privacy']) {
    const entry = navigation.getByRole('link', { name, exact: true });
    await entry.focus();
    await expectFocusVisible(page);
    await page.keyboard.press('Enter');
    await expect(heading(page, name)).toBeFocused();
  }
});

test.describe('with sign-in at an identity provider', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('opens every console address to an Administrator', async ({ context, page }) => {
    const id = await oversightOpen(page);
    await everyConsoleRead(context);
    await signedIn(context, { role: 'administrator', mode: 'sso' });
    for (const { path, title } of PAGES) {
      await page.goto(path);
      await expect(heading(page, title)).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Administration' })).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(0);
    }
    await page.goto(`/explore/oversight/${id}`);
    await expect(page.getByRole('heading', { level: 1, name: OVERSIGHT_TITLE })).toBeAttached();
    await page.goto(EVERYONE);
    await expect(page.getByRole('button', { name: 'Oversight (Administrator)' })).toHaveAttribute('aria-pressed', 'true');
  });
});

/** From here on the server refuses the console's reads and changes, and `/v1/me` names an Investigator. */
async function demote(context: BrowserContext, who: { role: Role }) {
  who.role = 'investigator';
  const { status, retryable, message } = ERROR_TABLE.ACCESS_DENIED;
  await context.route((url) => url.pathname.startsWith('/v1/admin') || url.searchParams.get('oversight') === 'true', (route) => route.fulfill({ status, headers: HEADERS, json: { error: { code: 'ACCESS_DENIED', message, retryable, traceId: 'ux' } } }));
}

/** On each page, something of its data, and what the person does that makes it read again. */
const OPEN_PAGES: readonly { readonly path: string; readonly held: (page: Page) => ReturnType<Page['locator']>; readonly next: (page: Page) => Promise<void> }[] = [
  { path: '/admin', held: (page) => page.getByText('Account · Jordan Pike · disabled'), next: (page) => page.getByRole('navigation', { name: 'Administration' }).getByRole('link', { name: 'Audit log' }).click() },
  { path: '/admin/sources', held: (page) => page.getByRole('table', { name: 'Granted sources' }), next: (page) => page.getByRole('button', { name: 'Next', exact: true }).click() },
  { path: '/admin/users', held: (page) => page.getByRole('table', { name: 'Users' }), next: (page) => page.getByRole('button', { name: 'Refresh users' }).click() },
  { path: '/admin/users', held: (page) => page.getByRole('table', { name: 'Users' }), next: (page) => page.getByRole('button', { name: /^Pending invites/ }).click() },
  { path: '/admin/audit', held: (page) => page.getByRole('table', { name: 'Audit events' }), next: (page) => page.getByRole('button', { name: 'Next', exact: true }).click() },
  { path: '/admin/query-budgets', held: (page) => page.getByRole('region', { name: 'Change history' }).getByRole('listitem').first(), next: (page) => page.getByRole('button', { name: 'Show older' }).click() },
  { path: '/admin/ai-privacy', held: (page) => page.getByRole('region', { name: 'Model', exact: true }), next: (page) => page.getByRole('switch').first().click() },
];

OPEN_PAGES.forEach(({ path, held, next }, number) => {
  test(`drops the page and its data at the next read of an Administrator who is one no longer (${path}, ${number + 1})`, async ({ context, page }) => {
    await everyConsoleRead(context);
    const who: { role: Role; mode: Mode } = { role: 'administrator', mode: 'user_based' };
    await signedIn(context, who);
    await page.goto(path);
    await expect(held(page)).toBeVisible();
    await demote(context, who);
    await next(page);
    await expect(page.getByRole('alert').filter({ hasText: LOST })).toBeVisible();
    await expect(page.locator('main')).not.toContainText('on this source');
    await expect(held(page)).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Administration' })).toHaveCount(0);
  });
});

/** A disabled person beside the Administrator, and one team, as the Users page reads them. */
async function peopleAndTeams(context: BrowserContext) {
  await everyConsoleRead(context);
  const person = (number: number, name: string, status: 'active' | 'disabled') => ({
    id: `0192f000-0000-7000-8000-00000000000${number}`,
    name,
    email: null,
    signInName: name.toLowerCase().replaceAll(' ', '.'),
    role: 'investigator' as const,
    status,
    sources: [],
    lastActiveAt: null,
    locked: false,
    breakGlass: false,
    version: 1,
  });
  const exact = (value: number, scope: string) => ({ value, quality: 'exact', scope });
  const items = [person(1, 'Maya Chen', 'active'), person(2, 'Jordan Pike', 'disabled')];
  await context.route((url) => url.pathname === '/v1/admin/users', (route) => route.fulfill({ headers: HEADERS, json: { mode: 'user_based', items, total: exact(2, 'users'), openInvites: 0, nextCursor: null } }));
  const team = { id: '0192f000-0000-7000-8000-0000000000c1', name: 'Claims review', memberCount: 2, version: 1, createdAt: '2026-03-01T09:00:00.000Z', syncedAt: null };
  await context.route((url) => url.pathname === '/v1/admin/teams', (route) => route.fulfill({ headers: HEADERS, json: { mode: 'user_based', items: [team], total: exact(1, 'teams'), nextCursor: null } }));
}

test('drops the teams at the next read of an Administrator who is one no longer', async ({ context, page }) => {
  await peopleAndTeams(context);
  const who: { role: Role; mode: Mode } = { role: 'administrator', mode: 'user_based' };
  await signedIn(context, who);
  await page.goto('/admin/users');
  await page.getByRole('button', { name: /^Teams/ }).click();
  const table = page.getByRole('table', { name: 'Teams' });
  await expect(table).toBeVisible();
  await demote(context, who);
  await page.getByRole('button', { name: 'Members of Claims review' }).click();
  await expect(page.getByRole('alert').filter({ hasText: LOST })).toBeVisible();
  await expect(table).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('Claims review');
  await expect(page.getByRole('navigation', { name: 'Administration' })).toHaveCount(0);
});

test('drops the transfer dialog and the users when the transfer is refused to an Administrator who is one no longer', async ({ context, page }) => {
  await peopleAndTeams(context);
  const who: { role: Role; mode: Mode } = { role: 'administrator', mode: 'user_based' };
  await signedIn(context, who);
  await page.goto('/admin/users');
  await page.getByRole('button', { name: 'Actions for Jordan Pike' }).click();
  await page.getByRole('menuitem', { name: 'Transfer investigations…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Transfer investigations' });
  await dialog.getByRole('combobox', { name: 'Move to' }).selectOption('0192f000-0000-7000-8000-000000000001');
  await demote(context, who);
  await dialog.getByRole('button', { name: 'Transfer', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: LOST })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('table', { name: 'Users' })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('Jordan Pike');
  await expect(page.getByRole('navigation', { name: 'Administration' })).toHaveCount(0);
});

test('drops everyone’s work at the next read of an Administrator who is one no longer', async ({ context, page }) => {
  const who: { role: Role; mode: Mode } = { role: 'administrator', mode: 'user_based' };
  await signedInForOverview(context);
  await signedIn(context, who);
  await context.route((url) => url.pathname === '/v1/investigations' && url.searchParams.get('oversight') === 'true', (route) => {
    const counted = (value: number, scope: string) => ({ value, quality: 'exact', scope });
    const item = { id: OVERSIGHT_ID, title: OVERSIGHT_TITLE, caseRef: null, status: 'open', sourceId: 'banking-demo', sourceAlias: 'banking-demo', sourceState: 'available', startingEntity: null, createdAt: '2026-03-02T09:00:00.000Z', lastEditedAt: '2026-03-02T09:00:00.000Z', access: 'oversight', owner: { name: 'Maya Chen' } };
    return route.fulfill({ json: { items: [item], nextCursor: null, counts: { investigations: counted(1, 'investigations'), sources: counted(1, 'investigation-sources'), all: counted(0, 'all-investigations'), savedViews: { count: counted(0, 'named-views'), lastEditedAt: null } }, matching: counted(1, 'investigations-matching'), retention: { deletedInvestigationsDays: 30 } } });
  });
  await page.goto(EVERYONE);
  await expect(page.getByRole('cell', { name: 'Maya Chen' })).toBeVisible();
  await demote(context, who);
  await page.getByRole('searchbox').fill('mule');
  await expect(page.getByRole('button', { name: 'Oversight (Administrator)' })).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'Maya Chen' })).toHaveCount(0);
});

test.describe('an oversight view', () => {
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  // an open view makes no further read of the console: what is on screen was read as an Administrator, so its next read of the console is the next time the view is shown
  test('is dropped at its next read, when it is shown again to an Administrator who is one no longer', async ({ context, page }) => {
    const id = await oversightOpen(page);
    const who: { role: Role; mode: Mode } = { role: 'administrator', mode: 'user_based' };
    await signedIn(context, who);
    await page.goto(`/explore/oversight/${id}`);
    await expect(page.getByRole('heading', { level: 1, name: OVERSIGHT_TITLE })).toBeAttached();
    // the server refuses from now on, and the page has not yet heard of the change
    who.role = 'investigator';
    const { status, retryable, message } = ERROR_TABLE.ACCESS_DENIED;
    await context.route((url) => url.pathname === `/v1/investigations/${id}/oversight`, (route) => route.fulfill({ status, headers: HEADERS, json: { error: { code: 'ACCESS_DENIED', message, retryable, traceId: 'ux' } } }));
    await page.getByRole('link', { name: 'Investigations', exact: true }).first().click();
    await expect(heading(page, 'Investigations')).toBeVisible();
    const sent = consoleRequests(page);
    await page.goBack();
    await expect(heading(page, 'Page not found')).toBeVisible();
    await expect(page.locator('main')).not.toContainText(OVERSIGHT_TITLE);
    expect(sent).toEqual([`/v1/investigations/${id}/oversight`]);
  });
});
