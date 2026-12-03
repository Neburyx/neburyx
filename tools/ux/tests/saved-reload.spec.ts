import { expect, test, type Page } from '@playwright/test';
import { openFixture } from './support/states.ts';

const header = (page: Page) => page.getByRole('banner', { name: 'Investigation' });
const saved = (page: Page) => header(page).getByText(/^Saved \d\d:\d\d UTC$/);
const shown = (page: Page) => expect(page.locator('.graph-canvas')).toHaveAttribute('data-dev-readout', /.+/);

/** True once the stored draft holds the places the drawing gave its entities: the page has written it. */
async function storedPlaced(page: Page, id: string): Promise<boolean> {
  const body = (await (await page.request.get(`/v1/investigations/${id}`)).json()) as { draft: { layout: { nodes: { x?: number }[] } } };
  return body.draft.layout.nodes.some((node) => node.x !== undefined);
}

/** Waits for the write of a draft that a bad reload would make, up to a generous time: it returns the moment one lands, and runs out its time when none does. */
const draftWrite = (page: Page) => page.waitForResponse((response) => response.request().method() === 'PUT' && /\/draft$/.test(new URL(response.url()).pathname), { timeout: 8000 }).catch(() => undefined);

async function reloaded(page: Page): Promise<void> {
  const write = draftWrite(page);
  await page.reload();
  await shown(page);
  await write;
}

async function saveAs(page: Page, name: string): Promise<void> {
  await header(page).getByRole('button', { name: 'Save' }).click();
  const dialog = page.getByRole('dialog', { name: 'Save investigation' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('button', { name: 'Save investigation' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(saved(page)).toBeVisible();
}

test.describe('a saved investigation after a plain reload', () => {
  // a fixture stays on the source until a reset, and the specs that open an entity by hand read from it
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  for (const [label, settled] of [['straight after it is saved', false], ['after its draft has settled', true]] as const) {
    test(`still reads "Saved" and not "Unsaved", ${label}`, async ({ page }) => {
      const id = await openFixture(page, 'T3');
      if (settled) await expect.poll(() => storedPlaced(page, id), { timeout: 20_000 }).toBe(true);
      await saveAs(page, 'First look');
      for (let reload = 1; reload <= 2; reload += 1) {
        await reloaded(page);
        await expect(saved(page), `reload ${reload}`).toBeVisible();
        await expect(header(page).getByText('Unsaved')).toHaveCount(0);
      }
    });
  }

  test('a closed one reads exactly "Closed · read-only" after a reload, whatever its save state was when it was closed', async ({ page }) => {
    const id = await openFixture(page, 'T3');
    await expect.poll(() => storedPlaced(page, id), { timeout: 20_000 }).toBe(true);
    await saveAs(page, 'First look');
    expect((await page.request.post('/__support/set-status', { data: { id, status: 'closed' } })).status()).toBe(200);
    for (let reload = 1; reload <= 2; reload += 1) {
      await reloaded(page);
      const lines = (await header(page).innerText()).split('\n');
      expect(lines.filter((line) => /^Closed · read-only/.test(line)), `reload ${reload}`).toEqual(['Closed · read-only']);
    }
  });
});
