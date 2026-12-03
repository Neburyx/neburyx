import { expect, test } from '@playwright/test';
import { openFixture } from './support/states.ts';
import { canvasOf, zoomOf } from './support/workspace.ts';

test.describe('the first open of an investigation with two parts that are not joined', () => {
  // a fixture stays on the source until a reset, and the specs that open an entity by hand read from it
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('is framed at a readable zoom, because the parts are packed next to each other', async ({ page }) => {
    await openFixture(page, 'T1');
    await expect(canvasOf(page)).toHaveAttribute('data-dev-readout', /.+/);
    await expect.poll(() => canvasOf(page).evaluate((element) => Number(element.dataset['drawnEntities'])), { timeout: 20_000 }).toBeGreaterThan(1);
    // with the parts far apart (the force step pushed them to the two sides) the frame held both at about 0.30. The longest part alone, a chain of five, sets the best frame: 0.56 measured at 1440 by 900 and 0.42 at 1280 by 720. 0.38 is above the old value by a quarter and under the 1280 measure by a tenth, so the parts together cost no more than the chain does.
    // the zoom is 1 until the first frame is fitted, so a read before it would pass; wait for the fit, then read
    await expect.poll(() => zoomOf(page), { timeout: 20_000 }).not.toBe(1);
    expect(await zoomOf(page)).toBeGreaterThan(0.38);
  });
});
