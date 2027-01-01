import { expect, test } from '@playwright/test';
import { signedInForInvites } from './support/console-overview.ts';
import { expectFocusVisible } from './support/controls.ts';
import { expectInsideViewport } from './support/regions.ts';

const SHOTS = process.env['NBX_INVITE_SHOTS'];

test('invites a person, lists the invites and revokes one, by keyboard', async ({ context, page }, info) => {
  await signedInForInvites(context);
  await page.goto('/admin/users');
  const shot = async (name: string) => {
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/${name}-${info.project.name}-${page.viewportSize()?.width}.png` });
  };
  const open = page.getByRole('button', { name: 'Invite user' });
  await expect(page.getByRole('table', { name: 'Users' })).toBeVisible();
  await shot('46-users');
  await open.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Invite user' });
  await expect(dialog.getByLabel('Name', { exact: true })).toBeVisible();
  await dialog.getByLabel('Name', { exact: true }).fill('Morgan Example');
  await dialog.getByLabel('Email').fill('morgan.example@example.test');
  await dialog.getByLabel('Sign-in name').fill('morgan.example');
  await expectInsideViewport(page, { dialog });
  await shot('47-invite');
  await dialog.getByRole('button', { name: 'Create invite' }).focus();
  await page.keyboard.press('Enter');
  const done = page.getByRole('dialog', { name: 'Invite created' });
  await expect(done.getByLabel('One-time link')).toBeVisible();
  await expectInsideViewport(page, { done });
  // the pending list stands behind the link
  // by its class: what is behind a modal dialog is inert, so it has no role to find it by
  await expect(page.locator('.admin-invite-list table')).toContainText('morgan.example@example.test');
  await expect(page.locator('.admin-tab[aria-current="page"]')).toContainText('Pending invites');
  await shot('48-created');
  await expect(done.getByLabel('One-time link')).toBeFocused();
  // the ring is drawn on the box that holds the link
  expect(await done.locator('.invite-link').evaluate((box) => getComputedStyle(box).outlineStyle)).toBe('solid');
  await page.keyboard.press('Escape');
  await expect(done).toBeVisible();
  // the link, its copy button, then Done: the focus never leaves the dialog
  await page.keyboard.press('Tab');
  // a browser that gives no clipboard: the dialog says to copy by hand
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
  await page.keyboard.press('Enter');
  await expect(done.getByText('Select the link and copy it by hand.')).toBeVisible();
  await expectInsideViewport(page, { done });
  await shot('48-no-clipboard');
  await page.keyboard.press('Tab');
  await expect(done.getByRole('button', { name: 'Done' })).toBeFocused();
  // a press outside takes the focus to the dialog and closes nothing
  await page.mouse.click(5, 5);
  await expect(done).toBeVisible();
  await done.getByRole('button', { name: 'Done' }).focus();
  await page.keyboard.press('Enter');
  const tab = page.getByRole('button', { name: 'Pending invites · 3' });
  await expect(tab).toBeFocused();
  await expectFocusVisible(page);
  const table = page.getByRole('table', { name: 'Pending invites' });
  await expect(table).toContainText('Host command');
  await expectInsideViewport(page, { table });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await shot('49-pending');
  // and the table keeps inside its frame
  expect(await page.locator('.admin-invite-list table').evaluate((list) => list.scrollWidth <= (list.parentElement?.clientWidth ?? 0))).toBe(true);
  // a sender's name and the word on the button stand on one line at either width
  expect((await page.locator('.admin-invite-list tbody tr', { hasText: 'Host command' }).boundingBox())?.height).toBeLessThan(70);
  for (const button of await page.locator('.admin-invite-list td button').all()) expect((await button.boundingBox())?.height).toBeLessThan(40);
  const revoke = table.getByRole('button', { name: 'Revoke the invite for leah.novak@example.test' });
  await revoke.focus();
  await page.keyboard.press('Enter');
  const confirm = page.getByRole('dialog', { name: 'Revoke this invite?' });
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await shot('50-revoke');
  await page.keyboard.press('Escape');
  await expect(revoke).toBeFocused();
  await page.keyboard.press('Enter');
  await confirm.getByRole('button', { name: 'Revoke invite' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'was revoked' })).toBeVisible();
  await expect(revoke).toHaveCount(0);
  await expect(open).toBeFocused();
});
