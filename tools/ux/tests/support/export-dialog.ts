import { expect, type Locator } from '@playwright/test';

/** The footnote of the export dialog stands one dialog gap above its buttons, as the frames draw it. */
export async function expectFootnoteGap(dialog: Locator, footnote: string): Promise<void> {
  const above = await dialog.getByText(footnote).boundingBox();
  const below = await dialog.getByRole('button', { name: 'Cancel' }).boundingBox();
  if (above === null || below === null) throw new Error('NOTHING_TO_MEASURE');
  expect(below.y - (above.y + above.height)).toBeCloseTo(20, 0);
}
