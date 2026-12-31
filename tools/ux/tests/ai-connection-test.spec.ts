import { expect, test } from '@playwright/test';
import { signedInForAiPrivacy } from './support/console-overview.ts';
import { expectInsideViewport } from './support/regions.ts';

test('tests the model connection by keyboard, keeps the focus on the button and says how each model ended', async ({ context, page }) => {
  await signedInForAiPrivacy(context);
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (answer = resolve));
  let calls = 0;
  await context.route((url) => url.pathname === '/v1/admin/ai-data/connection-test', async (route) => {
    calls += 1;
    await held;
    await route.fulfill({
      json: {
        testedAt: '2026-03-01T14:05:09.000Z',
        outcomes: [
          { model: 'claude-haiku-5-5', features: ['ask'], outcome: 'ok' },
          { model: 'claude-sonnet-5-5', features: ['summary'], outcome: 'model-not-found' },
        ],
      },
    });
  });
  await page.goto('/admin/ai-privacy');
  const card = page.getByRole('region', { name: 'Model', exact: true });
  await expect(card).toContainText('Your provider may charge for it.');
  const button = card.getByRole('button');
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveText('Testing…');
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
  answer();
  await expect(button).toHaveText('Test model connection again');
  await expect(button).toBeFocused();
  await expect(card.getByRole('status')).toContainText('not every model answered');
  await expect(card).toContainText('The provider does not know this model');
  await expectInsideViewport(page, { card, button });
  expect(calls).toBe(1);
});
