import { expect, test } from '@playwright/test';
import { withAccess } from './support/access.ts';
import { signedInForInvites } from './support/console-overview.ts';
import { expectFocusVisible } from './support/controls.ts';

const SHOTS = process.env['NBX_TEAMS_SHOTS'];
const HEADERS = { 'x-neburyx-proof': 'proof-1' };

const id = (number: number) => `0192f000-0000-7000-8000-${String(number).padStart(12, '0')}`;
const team = (number: number, name: string, memberCount: number, dates: { createdAt?: string; syncedAt?: string }) => ({ id: id(number), name, memberCount, version: 1, createdAt: dates.createdAt ?? null, syncedAt: dates.syncedAt ?? null });
const LONG = 'regional-investigations-and-recoveries-second-line-reviewers-'.repeat(4).slice(0, 255);

for (const mode of ['user_based', 'sso'] as const) {
  test(`shows the teams of ${mode} without scrolling the page sideways, by keyboard`, async ({ context, page }, info) => {
    await signedInForInvites(context);
    const dates = mode === 'sso' ? { syncedAt: '2026-10-30T10:24:00.000Z' } : { createdAt: '2026-08-12T09:00:00.000Z' };
    const items = [team(1, 'Fraud Ops', 8, dates), team(2, 'Claims review', 0, mode === 'sso' ? dates : {}), team(3, LONG, 3, dates)];
    // the helper signs in with accounts of the application; single sign-on changes that one field of the same answer
    if (mode === 'sso')
      await context.route((url) => url.pathname === '/v1/me', async (route) => {
        const answer = await route.fetch();
        const body = (await answer.json()) as { sources: object[] };
        const principal = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role: 'administrator' };
        await route.fulfill({ headers: { 'content-type': 'application/json', ...HEADERS }, body: JSON.stringify({ ...body, principal, capabilities: ['explore', 'save', 'export'], sources: withAccess(body.sources), edition: 'enterprise', identityMode: 'sso' }) });
      });
    const person = (number: number, name: string, role: string, status: string, signInName: string) => ({ id: id(number), name, email: mode === 'sso' ? `${signInName}@example.test` : null, signInName: mode === 'sso' ? null : signInName, role, status, locked: false, syncedAt: mode === 'sso' ? '2026-10-30T10:24:00.000Z' : null });
    const members = [person(11, 'Avery Quinn', 'administrator', 'active', 'avery.quinn'), person(12, 'Maya Chen', 'investigator', 'active', 'maya.chen'), person(13, 'Taylor Reed', 'viewer', 'disabled', 'taylor.reed')];
    await context.route((url) => url.pathname === `/v1/admin/teams/${id(1)}/members`, (route) => route.fulfill({ headers: HEADERS, json: { mode, version: 1, items: members, total: { value: 3, quality: 'exact', scope: 'members' }, nextCursor: null } }));
    await context.route((url) => url.pathname === '/v1/admin/teams', (route) => route.fulfill({ headers: HEADERS, json: { mode, items, total: { value: 3, quality: 'exact', scope: 'teams' }, nextCursor: null } }));
    await page.goto('/admin/users');
    const tab = page.getByRole('button', { name: /^Teams/ });
    await tab.focus();
    await expectFocusVisible(page);
    await page.keyboard.press('Enter');
    const table = page.getByRole('table', { name: 'Teams' });
    await expect(table.getByRole('row')).toHaveCount(4);
    // one line of a header or a count is about 20px: a squeezed column breaks "Members" or a date in two
    for (const cell of await table.locator('thead th:not(:first-child):not(:empty), tbody td').all()) {
      expect(await cell.evaluate((element) => getComputedStyle(element).whiteSpace), await cell.innerText()).toBe('nowrap');
    }
    await expect(page.getByRole('button', { name: 'Teams · 3' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText(mode === 'sso' ? 'Teams come from the groups in your identity provider.' : 'A team is only a group of people. It grants no access to data.')).toBeVisible();
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/teams-${mode}-${info.project.name}-${page.viewportSize()?.width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    expect(await table.evaluate((element) => element.getBoundingClientRect().right <= document.documentElement.clientWidth)).toBe(true);

    const open = page.getByRole('button', { name: 'Members of Fraud Ops' });
    await open.focus();
    await page.keyboard.press('Enter');
    const panel = page.getByRole('complementary', { name: 'Members of Fraud Ops' });
    await expect(panel.getByRole('listitem')).toHaveCount(3);
    await expect(panel.getByRole('heading')).toBeFocused();
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/members-${mode}-${info.project.name}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    // the table keeps clear of the panel: its own box scrolls where it has no room
    expect(await page.locator('.admin-user-list').evaluate((element) => element.getBoundingClientRect().right <= (document.querySelector('.side-panel')?.getBoundingClientRect().left ?? 0))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(open).toBeFocused();

    if (mode === 'sso') {
      await expect(page.getByRole('button', { name: /New team|Rename|Delete/ })).toHaveCount(0);
      return;
    }
    // the two dialogs, opened and closed by the keyboard with nothing sent
    const sent: string[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET') sent.push(`${request.method()} ${new URL(request.url()).pathname}`);
    });
    for (const [control, dialogName, shot] of [
      ['New team', 'New team', 'create'],
      ['Rename Fraud Ops', 'Rename Fraud Ops', 'rename'],
      ['Delete Fraud Ops', 'Delete Fraud Ops?', 'delete'],
    ] as const) {
      const opener = page.getByRole('button', { name: control });
      await opener.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: dialogName });
      await expect(dialog).toBeVisible();
      await expect(shot === 'delete' ? dialog.getByRole('button', { name: 'Cancel' }) : dialog.getByRole('textbox', { name: 'Team name' })).toBeFocused();
      if (shot === 'delete') await expect(dialog.getByText('Fraud Ops has 8 members.')).toBeVisible();
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/dialog-${shot}-${info.project.name}.png` });
      expect(await dialog.evaluate((element) => element.getBoundingClientRect().bottom <= document.documentElement.clientHeight)).toBe(true);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(opener).toBeFocused();
    }
    // the search for a person to add, in the same panel
    await context.route((url) => url.pathname === '/v1/admin/users', (route) =>
      route.fulfill({ headers: HEADERS, json: { mode, items: [{ id: id(21), name: 'Noor Haddad', email: null, role: 'investigator', status: 'active', lastActiveAt: null, signInName: 'noor.haddad', locked: false, breakGlass: false, version: 1, sources: [] }], total: { value: 1, quality: 'exact', scope: 'users' }, openInvites: 0, nextCursor: null } }),
    );
    await open.click();
    await panel.getByRole('textbox', { name: 'Add a person' }).fill('noor');
    const match = panel.getByRole('button', { name: /^Noor Haddad/ });
    await expect(match).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(match).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect(panel.getByRole('button', { name: 'Add to team' })).toBeFocused();
    await expectFocusVisible(page);
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/add-person-${info.project.name}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    expect(sent).toEqual([]);
  });
}
