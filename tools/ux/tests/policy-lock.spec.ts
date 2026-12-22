import { meResponseSchema, type MeResponse } from '@neburyx/contracts';
import { expect, test, type Page } from '@playwright/test';
import { canvasOf } from './support/workspace.ts';

const inspector = (page: Page) => page.getByRole('complementary', { name: 'Inspector' });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Export current view' });

/** Answers `/v1/me` as for a signed-in person whose policy masks every source. */
async function asMasked(page: Page, role: 'viewer' | 'administrator', capabilities: MeResponse['capabilities']): Promise<void> {
  await page.route('**/v1/me', async (route) => {
    const response = await route.fetch();
    const body = meResponseSchema.parse(await response.json());
    await route.fulfill({ response, json: { ...body, principal: { ...body.principal, role }, capabilities, sources: body.sources.map((source) => ({ ...source, maskedByPolicy: true })) } });
  });
}

/** A person who can save gets an investigation; a Viewer gets the workspace with none. */
async function openCustomer(page: Page, workspace: RegExp): Promise<void> {
  await page.goto('/banking-demo/entity/customer/pii-1');
  await expect(page).toHaveURL(workspace);
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
}

test('a person the policy masks sees the switch on and locked, cannot turn it off with the keyboard, and reads why', async ({ page }) => {
  await asMasked(page, 'viewer', ['explore']);
  await openCustomer(page, /\/explore$/);
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await inspector(page).getByRole('tab', { name: 'Properties' }).click();
  const control = inspector(page).getByRole('switch', { name: 'Mask sensitive values' });
  await expect(control).toBeChecked();
  await expect(control).toHaveAttribute('aria-disabled', 'true');
  await expect(inspector(page).getByText('Locked by policy · Viewer role')).toBeVisible();
  await expect(inspector(page).getByText('Your role cannot view sensitive properties. An administrator can grant access, and every reveal is audited.')).toBeVisible();
  await expect(inspector(page).getByText('A••• S•••').first()).toBeVisible();
  await expect(page.getByText('Ana Silva')).toHaveCount(0);

  await control.focus();
  await expect(control).toBeFocused();
  await page.keyboard.press('Space');
  await expect(control).toBeChecked();
  await expect(page.getByText('Ana Silva')).toHaveCount(0);
});

test('the export dialog holds masking on for a person the policy masks, and says how many fields the file masks', async ({ page }) => {
  await asMasked(page, 'administrator', ['explore', 'save', 'export', 'ai', 'viewSensitive', 'manageUsers']);
  await openCustomer(page, /\/explore\/[0-9a-f-]{36}$/);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const mask = dialog(page).getByRole('button', { name: 'Mask critical fields' });
  await expect(mask).toBeDisabled();
  await expect(mask).toHaveAttribute('aria-pressed', 'true');
  const state = dialog(page).getByText(/^On · Locked by policy · \d+ fields? masked in the file$/);
  await expect(state).toBeVisible();
  await expect(state).toHaveCSS('font-size', '12px');
  await expect(mask.locator('.icon-lock')).toHaveCSS('width', '14px');
  await expect(mask.locator('.icon-lock')).toHaveCSS('height', '14px');
  await expect(dialog(page).getByText(/^masking: \d+ critical fields masked$/)).toBeVisible();
  const sentence = dialog(page).getByText("Your organization’s policy masks these fields in every export. You cannot turn this off.");
  await expect(sentence).toBeInViewport({ ratio: 1 });
  await expect(sentence).toHaveCSS('font-size', '12px');
  await expect(dialog(page).getByRole('button', { name: 'Download JSON (masked)' })).toBeVisible();
});
