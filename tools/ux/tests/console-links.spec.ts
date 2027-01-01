import { expect, test, type Page } from '@playwright/test';
import { signedInForInvites } from './support/console-overview.ts';

const TOKEN = 'qzmk'.repeat(11).slice(0, 43);
const LINK = `https://graph.example.test/recover#t=${TOKEN}`;

/** Where the page holds the token: its text and fields, its address, its history state and what the browser keeps for the site. */
const holding = (page: Page) =>
  page.evaluate(async (token) => {
    const kept = (storage: Storage) => JSON.stringify(Object.entries(storage));
    const places = {
      page: document.documentElement.outerHTML + [...document.querySelectorAll('input, textarea')].map((field) => (field as HTMLInputElement).value).join('\n'),
      address: location.href,
      history: JSON.stringify(history.state),
      localStorage: kept(localStorage),
      sessionStorage: kept(sessionStorage),
      cookies: document.cookie,
      // the application keeps no database: one that appears is reported, whatever it holds
      databases: (await indexedDB.databases()).length === 0 ? '' : token,
    };
    return Object.entries(places).flatMap(([place, text]) => (text.includes(token) ? [place] : []));
  }, TOKEN);

test('finds a link planted in each place it searches', async ({ context, page }) => {
  await signedInForInvites(context);
  await page.goto('/admin/users');
  await expect(page.getByRole('table', { name: 'Users' })).toBeVisible();
  expect(await holding(page)).toEqual([]);
  await page.evaluate(async (token) => {
    document.body.insertAdjacentHTML('beforeend', `<input value="${token}">`);
    history.replaceState({ link: token }, '', `#${token}`);
    localStorage.setItem('planted', token);
    sessionStorage.setItem('planted', token);
    document.cookie = `planted=${token}`;
    await new Promise((resolve) => (indexedDB.open('planted').onsuccess = resolve));
  }, TOKEN);
  expect(await holding(page)).toEqual(['page', 'address', 'history', 'localStorage', 'sessionStorage', 'cookies', 'databases']);
});

const ISSUED: readonly { readonly what: string; readonly issue: (page: Page) => Promise<void>; readonly dialog: string }[] = [
  {
    what: 'an invite',
    dialog: 'Invite created',
    issue: async (page) => {
      await page.getByRole('button', { name: 'Invite user' }).click();
      const dialog = page.getByRole('dialog', { name: 'Invite user' });
      await dialog.getByLabel('Name', { exact: true }).fill('Morgan Example');
      await dialog.getByLabel('Email').fill('morgan.example@example.test');
      await dialog.getByLabel('Sign-in name').fill('morgan.example');
      await dialog.getByRole('button', { name: 'Create invite' }).click();
    },
  },
  ...(['password-reset', 'authenticator-reset'] as const).map((kind) => ({
    what: `the ${kind} link`,
    dialog: `${kind === 'password-reset' ? 'Password' : 'Authenticator'}-reset link issued`,
    issue: async (page: Page) => {
      await page.getByRole('button', { name: 'Actions for Taylor Reed' }).click();
      await page.getByRole('menuitem', { name: `Issue ${kind} link` }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Issue link' }).click();
    },
  })),
];

for (const { what, issue, dialog } of ISSUED) {
  test(`keeps ${what} nowhere once its dialog is closed, and after a reload`, async ({ context, page }) => {
    await signedInForInvites(context);
    await context.route(
      (url) => /\/reset-(password|mfa)$/.test(url.pathname) || url.pathname === '/v1/admin/users',
      (route) => (route.request().method() === 'POST' ? route.fulfill({ headers: { 'x-neburyx-proof': 'proof-1' }, json: { ...(route.request().url().endsWith('/users') ? { id: '0192f000-0000-7000-8000-000000000999' } : {}), link: LINK, expiresAt: '2026-11-03T10:30:00.000Z' } }) : route.fallback()),
    );
    await page.goto('/admin/users');
    await issue(page);
    const made = page.getByRole('dialog', { name: dialog });
    await expect(made.getByRole('textbox', { name: 'One-time link' })).toHaveValue(LINK);
    // the search finds the link where it is shown, so that finding none below means it is gone
    expect(await holding(page)).toContain('page');
    await made.getByRole('button', { name: 'Done' }).click();
    await expect(made).toHaveCount(0);
    expect(await holding(page)).toEqual([]);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Users and source access' })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Users' })).toBeVisible();
    expect(await holding(page)).toEqual([]);
  });
}
