import { expect, test, type Page } from '@playwright/test';
import { canvasSet, difference, expectSameKeys, expectWindowAgrees, tableSets } from './support/table-sets.ts';
import { drawing, openSample } from './support/workspace.ts';

const drawer = (page: Page) => page.getByRole('region', { name: 'Table', exact: true });
const groupButton = (page: Page) => page.getByRole('group', { name: 'Tools' }).getByRole('button', { name: 'Group loaded nodes' });
const groupPanel = (page: Page) => page.locator('.group-panel');

test.describe('the readouts a table check compares by key', () => {
  test('give a collapsed card the members it is drawn for and the relationships inside it, so the canvas set equals the table\'s listing', async ({ page }) => {
    await openSample(page);
    await page.locator('.table-toggle').click();
    const before = await canvasSet(page);
    await groupButton(page).click();
    await groupPanel(page).getByRole('radio', { name: 'Entity type' }).click();
    await groupPanel(page).getByRole('button', { name: 'Collapse all' }).click();
    await page.keyboard.press('Escape');
    const drawn = await drawing(page);
    expect(drawn.cards.length).toBeGreaterThan(0);
    expect(drawn.cards.every((card) => card.members.length > 0)).toBe(true);
    // collapsing draws the same items another way: every entity and relationship is still in the canvas set
    const after = await canvasSet(page);
    expectSameKeys(after.entities, before.entities, 'entities after the collapse');
    expectSameKeys(after.relationships, before.relationships, 'relationships after the collapse');
    expect(drawn.cards.some((card) => card.inside.length > 0) || drawn.edges.some((edge) => edge.standsFor.length > 0)).toBe(true);
    expectSameKeys((await tableSets(page)).listed, after.entities, 'the Entities tab against the canvas');
  });

  test('give every listed row of 5,000 in order, and the rows the window draws in the middle are the readout\'s slice there', async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto('/dev/fixture?rows=4880');
    await page.getByRole('button', { name: /^banking-demo/ }).first().click();
    await page.getByRole('button', { name: 'Load for the table' }).click();
    await page.getByRole('link', { name: 'Open Explore' }).click();
    await page.locator('.table-toggle').click({ timeout: 90_000 });
    // the canvas paints a caption for each entity for a long while; this checks the table
    await page.locator('.canvas-region').evaluate((element) => { element.style.display = 'none'; });
    await expect(drawer(page).getByRole('grid')).toHaveAttribute('aria-rowcount', '5001');
    await drawer(page).locator('.table-body').evaluate((body) => { body.scrollTop = body.scrollHeight / 2; });
    await expect.poll(async () => (await tableSets(page)).window.start).toBeGreaterThan(2000);
    const sets = await tableSets(page);
    expect(sets.listed).toHaveLength(5000);
    expect(new Set(sets.listed).size).toBe(5000);
    expectSameKeys(sets.drawn, sets.listed, 'drawn against listed', true);
    await expectWindowAgrees(page, sets);
  });

  test('(canary) the comparison fails and names the key when one listed row is dropped', async ({ page }) => {
    await openSample(page);
    await page.locator('.table-toggle').click();
    const { listed } = await tableSets(page);
    const [dropped = '', ...kept] = listed;
    expect(difference(kept, listed).missing).toEqual([dropped]);
    expect(() => expectSameKeys(kept, listed, 'canary')).toThrow(dropped);
  });
});
