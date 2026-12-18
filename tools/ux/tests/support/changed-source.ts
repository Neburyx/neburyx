import { expect, type Page } from '@playwright/test';
import { ERROR_TABLE, degreePreviewRequestSchema } from '@neburyx/contracts';
import { investigationOf, recordRequests } from './requests.ts';
import { canvasOf, menuOf, openOneEntity } from './workspace.ts';

export const SOURCE = 'banking-demo';
export const TYPE = 'account';
export const LINE = 'This source changed. No source reads run.';
const AUTOSAVE_DELAY_MS = 3000;
export const STATES = ['repointed', 'removed'] as const;
export type ChangedState = (typeof STATES)[number];

export const ref = (stableId: string) => ({ sourceId: SOURCE, entityType: TYPE, stableId });
export const nodeOf = (stableId: string) => ({ ref: ref(stableId), display: { title: stableId, type: TYPE }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
export const edgeOf = (from: string, to: string) => ({
  ref: { sourceId: SOURCE, type: 'TRANSFERRED_TO', from: TYPE, to: TYPE, stableId: `E-${from}-${to}` },
  from: ref(from),
  to: ref(to),
  type: 'TRANSFERRED_TO',
  direction: 'from-to',
  semantics: 'stored',
  properties: [],
  evidenceRefs: ['AUTH-77102'],
  qualityFlags: [],
});
// a code the request banner shows is not shown in the panel, so the panel's own failure line (with its Retry) comes from a code with no banner cause
export const failure = () => ({ status: ERROR_TABLE.INTERNAL_ERROR.status, json: { error: { code: 'INTERNAL_ERROR', message: ERROR_TABLE.INTERNAL_ERROR.message, retryable: ERROR_TABLE.INTERNAL_ERROR.retryable, traceId: 'tr-ux' } } });

export type DraftSaves = ReturnType<typeof recordRequests>;

/** Starts recording before any action that can schedule a draft save, so `changeSource` can wait for one that is on its way; a test whose actions change no draft needs no write. */
export const watchDraftSaves = async (page: Page): Promise<DraftSaves> => {
  await page.clock.install();
  return recordRequests(page);
};

/** Moves the page's clock past the autosave delay, so the write the draft holds back is sent, and waits for it to finish. */
export async function saveDraft(page: Page, saves: DraftSaves): Promise<void> {
  await page.clock.runFor(AUTOSAVE_DELAY_MS + 500);
  await saves.settled();
}

/**
 * The source changes on the server while the tab has the investigation open; the tab learns it the way a person's tab does: a rename is refused, and its Reload reads the record again.
 * The draft is saved first (past the autosave delay, with the recording `saves` and the clock started at the beginning of the test), as a refused autosave would tell the tab nothing.
 */
export async function changeSource(page: Page, sourceState: ChangedState, saves: DraftSaves): Promise<void> {
  await saveDraft(page, saves);
  expect((await page.request.post('/__support/set-source-state', { data: { id: investigationOf(page), sourceState } })).status()).toBe(200);
  await page.getByRole('button', { name: 'Investigation menu' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const dialog = page.getByRole('dialog', { name: 'Rename investigation' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Renamed after the change');
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Reload' }).click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('banner', { name: 'Investigation' }).getByText('Read-only', { exact: true })).toBeVisible();
}

export const pathsPanel = (page: Page) => page.getByRole('complementary', { name: 'Bounded path search' });

export async function openPaths(page: Page): Promise<void> {
  await openOneEntity(page, SOURCE, 'AC-1');
  await page.getByRole('button', { name: 'Paths', exact: true }).click();
  await expect(pathsPanel(page).getByRole('heading', { name: 'Bounded path search' })).toBeVisible();
}

export async function chooseEnd(page: Page, label: 'From' | 'To', id: string): Promise<void> {
  await pathsPanel(page).getByLabel(label, { exact: true }).fill(id);
  await pathsPanel(page).getByRole('listbox', { name: `${label} results` }).getByRole('option', { name: new RegExp(id) }).first().click();
}

export const pathsResult = (chains: readonly (readonly string[])[]) => {
  const steps = chains.map((chain) => chain.slice(1).map((to, at) => ({ from: ref(chain[at] ?? to), to: ref(to), relationshipType: 'TRANSFERRED_TO', evidenceRefs: ['AUTH-77102'] })));
  const ids = [...new Set(chains.flat())];
  return {
    json: { status: 'ok', paths: steps.map((one) => ({ hops: one.length, steps: one })), nodes: ids.map(nodeOf), edges: steps.flat().map((step) => edgeOf(step.from.stableId, step.to.stableId)), capReached: false, partial: false, elapsedMs: 420, warnings: [] },
  };
};

export const expandPanel = (page: Page) => page.getByRole('complementary', { name: 'Expand relationships' });
export const exact = (value: number) => ({ value, quality: 'exact', scope: 'relationships' });

export async function answerPreview(page: Page, fail = false): Promise<void> {
  await page.route((url) => url.pathname === '/v1/graph/preview-expansion', async (route) => {
    if (fail) return route.fulfill(failure());
    const body = degreePreviewRequestSchema.parse(route.request().postDataJSON());
    return route.fulfill({ json: { ref: { sourceId: body.sourceId, ...body.ref }, total: exact(40), byType: [], byNeighborType: [{ entityType: TYPE, count: exact(40) }], warnings: [], pageSize: 25, heavyOpThreshold: 500 } });
  });
}

export async function expandFromCanvas(page: Page): Promise<void> {
  await canvasOf(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await page.keyboard.press('ContextMenu');
  await menuOf(page).first().getByRole('menuitem', { name: 'Expand with filters…', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(expandPanel(page)).toBeVisible();
}

export async function openExpand(page: Page): Promise<void> {
  await openOneEntity(page, SOURCE, 'AC-1');
  await expandFromCanvas(page);
}
