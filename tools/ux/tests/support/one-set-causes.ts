import { sourceProfileSchema } from '@neburyx/contracts';
import { expect, type Page } from '@playwright/test';
import { makeFixture } from '../../src/support-fixtures.ts';
import { drawer, scope, tab, type Shape } from './fixture-shape.ts';
import { tableSets } from './table-sets.ts';
import { canvasOf } from './workspace.ts';

/** The parts of the scope lines a case states: the loaded counts, then each part that stands, and the shown count. */
export interface ScopeParts {
  readonly entities: number;
  readonly relationships: number;
  readonly shown: number;
  readonly hiddenByHand?: number;
  readonly outsideFocus?: number;
  readonly filtered?: number;
  readonly notDrawn?: number;
  readonly step?: number;
}

const plural = (count: number, one: string, many: string): string => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/** The scope lines written out from the stated parts, in the order the page writes them, and compared whole. */
export async function expectScope(page: Page, parts: ScopeParts, what: string): Promise<void> {
  const hidden = (parts.hiddenByHand ?? 0) + (parts.step ?? 0);
  const first = [
    `${plural(parts.entities, 'entity', 'entities')} · ${plural(parts.relationships, 'relationship', 'relationships')} · loaded · exact`,
    ...(parts.hiddenByHand === undefined ? [] : [`${parts.hiddenByHand} hidden from view${parts.step === undefined ? ` · Show ${hidden}` : ''}`]),
    ...(parts.outsideFocus === undefined ? [] : [`${parts.outsideFocus} outside focus · Leave focus`]),
    ...(parts.filtered === undefined ? [] : [`${parts.filtered} hidden by filters`]),
    ...(parts.notDrawn === undefined ? [] : [`${plural(parts.notDrawn, 'relationship', 'relationships')} not drawn (entity not loaded)`]),
  ].join(' · ');
  await expect(scope(page).first(), `${what}: the first scope line`).toHaveText(first);
  await expect(scope(page).nth(1), `${what}: the shown count`).toHaveText(new RegExp(`^${parts.shown} shown( · |$)`));
  if (parts.step === undefined) await expect(scope(page), `${what}: no step line`).toHaveCount(2);
  else await expect(scope(page).nth(2), `${what}: the step line`).toHaveText(`${plural(parts.step, 'entity', 'entities')} hidden by Show only these · Undo · Show ${hidden}`);
}

/** The fixture as the support server made it for this shape, to read which property holds which kind of value for which type. */
export async function fixtureOf(page: Page, shape: Shape, origin = ''): Promise<ReturnType<typeof makeFixture>> {
  const profile = sourceProfileSchema.parse(await (await page.request.get(`${origin}/v1/sources/${shape.sourceId}/profile`)).json());
  return makeFixture(shape.fixture, shape.sourceId, profile, false);
}

/**
 * Entity 1 of each type (and the relationship at place 3, whose values are the first of each kind) holds the first value of its kind in the fixture: "alpha", 1250.5, true,
 * 1 October 2026; entity 2 the second ("Beta", 9007199254740993, false, 3 October) and entity 3 none, or 0 for a number.
 */
const FIRST_VALUES = ['alpha', '1250.5', 'true', '2026-10-01', '1 Oct 2026, 09:40:00 UTC'];

/** Opens a canvas property filter by the order the Filters panel lists them and ticks the value entity 1 (or place 3) holds. */
export async function chooseFirstValue(page: Page, block: number): Promise<void> {
  const button = page.getByRole('button', { name: / · property filter/ }).nth(block);
  await button.click();
  const boxes = page.locator('.property-filter-list').getByRole('checkbox');
  const labels = await boxes.allTextContents();
  const at = labels.findIndex((label) => FIRST_VALUES.includes(label.trim()));
  if (at < 0) throw new Error(`no first value among ${JSON.stringify(labels)}`);
  await boxes.nth(at).click();
  await button.click();
}

/** The listed keys of both tabs and the scope lines, as one value to compare two ways of reaching a state. */
export async function snapshot(page: Page): Promise<{ readonly entities: readonly string[]; readonly relationships: readonly string[]; readonly scope: readonly string[] }> {
  await tab(page, 'Entities').click();
  const entities = (await tableSets(page)).listed;
  await tab(page, 'Relationships').click();
  const relationships = (await tableSets(page)).listed;
  await tab(page, 'Entities').click();
  return { entities, relationships, scope: await scope(page).allTextContents() };
}

/** Walks the canvas to an entity by the keyboard and selects it alone. */
export async function selectOnCanvas(page: Page, key: string): Promise<void> {
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  for (let step = 0; step < 20 && (await canvasOf(page).getAttribute('data-focused-element')) !== key; step += 1) await page.keyboard.press('Tab');
  await expect(canvasOf(page)).toHaveAttribute('data-focused-element', key);
  await page.keyboard.press('Space');
}

export const rowOf = (page: Page, key: string) => drawer(page).locator(`[role="row"][data-item="${key.replaceAll('"', '\\"')}"]`);
