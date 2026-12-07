import { expect, test, type Page } from '@playwright/test';
import { agentPlanResponseSchema, agentRunStatusResponseSchema, CONFLICT_ENTRIES, type AgentRunStatusResponse } from '@neburyx/contracts';
import { expectContained, expectInsideViewport } from './support/regions.ts';
import { openFixture } from './support/states.ts';
import { canvasOf } from './support/workspace.ts';

const RUN_ID = '0192f000-0000-7000-8000-000000000001';
const PLAN = agentPlanResponseSchema.parse({
  version: 'plan-1',
  steps: [
    { key: 'read-selection', producesLeads: false },
    { key: 'widen', producesLeads: false },
    { key: 'rank-and-group', producesLeads: true },
  ],
  limits: { reads: 40, timeMs: 300000, steps: 20, rows: 2000, references: 25 },
});

type Status = AgentRunStatusResponse;
type Step = Status['steps'][number];

const statusOf = (over: Partial<Status>, steps: readonly Step[]): Status =>
  agentRunStatusResponseSchema.parse({
    runId: RUN_ID,
    state: 'running',
    partial: false,
    elapsedMs: 12000,
    usage: { reads: { used: 6, limit: 40 }, timeMs: { used: 12000, limit: 300000 }, steps: { used: 2, limit: 20 }, rows: { used: 31, limit: 2000 }, refusedSteps: 0, modelCalls: 0 },
    steps,
    ...over,
  });

const RUNNING = statusOf({}, [
  { key: 'read-selection', producesLeads: false, state: 'done', count: { value: 1, quality: 'exact' } },
  { key: 'widen', producesLeads: false, state: 'running' },
  { key: 'rank-and-group', producesLeads: true, state: 'not run' },
]);

const FINISHED = statusOf({ state: 'finished', elapsedMs: 42000 }, [
  { key: 'read-selection', producesLeads: false, state: 'done', count: { value: 1, quality: 'exact' } },
  { key: 'widen', producesLeads: false, state: 'partial', count: { value: 40, quality: 'lowerBound' } },
  { key: 'rank-and-group', producesLeads: true, state: 'done', count: { value: 3, quality: 'exact' } },
]);

const CANCELLED = statusOf({ state: 'cancelled', cause: 'cancelled-by-user', elapsedMs: 15000 }, RUNNING.steps.map((step) => (step.state === 'running' ? { ...step, state: 'stopped' as const } : step)));

const header = (page: Page) => page.getByRole('banner', { name: 'Investigation' });
const lookForMe = (page: Page) => header(page).getByRole('button', { name: 'Look for me' });
const panel = (page: Page) => page.getByRole('region', { name: 'Look for me' });
const chip = (page: Page) => panel(page).locator('.agent-chip');

interface Script {
  /** The answers to the status reads, in order; the last one repeats. */
  statuses: Status[];
  starts: Array<{ body: unknown; key: string | null }>;
  cancels: number;
  startRefusal?: { status: number; body: unknown };
}

async function routeAgent(page: Page, agent: boolean): Promise<Script> {
  const script: Script = { statuses: [RUNNING], starts: [], cancels: 0 };
  await page.route((url) => url.pathname === '/v1/ai/status', (route) => route.fulfill({ json: { ask: { available: true }, summary: { available: true }, assistant: { available: false }, ...(agent ? { agent: { available: true } } : { agent: { available: false, reason: 'switched off' } }) } }));
  await page.route((url) => url.pathname === '/v1/agent/plan', (route) => route.fulfill({ json: PLAN }));
  await page.route((url) => /^\/v1\/agent\/investigations\/[^/]+\/runs$/.test(url.pathname), async (route) => {
    script.starts.push({ body: route.request().postDataJSON(), key: route.request().headers()['idempotency-key'] ?? null });
    if (script.startRefusal !== undefined) return route.fulfill({ status: script.startRefusal.status, json: script.startRefusal.body });
    return route.fulfill({ status: 202, json: { runId: RUN_ID } });
  });
  await page.route((url) => /^\/v1\/agent\/investigations\/[^/]+\/runs\/[^/]+$/.test(url.pathname), (route) => {
    const next = script.statuses.length > 1 ? script.statuses.shift() : script.statuses[0];
    return route.fulfill({ json: next });
  });
  await page.route((url) => /^\/v1\/agent\/investigations\/[^/]+\/runs\/[^/]+\/cancel$/.test(url.pathname), (route) => {
    script.cancels += 1;
    script.statuses = [CANCELLED];
    return route.fulfill({ json: { runId: RUN_ID, outcome: 'cancelling', state: 'running' } });
  });
  return script;
}

async function openWorkspace(page: Page, agent: boolean): Promise<Script> {
  const script = await routeAgent(page, agent);
  await page.goto('/dev/open-entity');
  await page.getByRole('button', { name: 'banking-demo' }).click();
  const form = page.getByRole('form', { name: 'Open an entity' });
  await form.getByLabel('Stable ID').fill('AC-1');
  await form.getByRole('button', { name: 'Open' }).click();
  await expect(canvasOf(page)).toHaveAttribute('data-drawn-entities', '1');
  return script;
}

test.describe('Look for me, the agent run view', () => {
  test('has no button where the server says the agent is not available', async ({ page }) => {
    await openWorkspace(page, false);
    await expect(header(page).getByRole('button', { name: 'Summarize' })).toBeVisible();
    await expect(lookForMe(page)).toHaveCount(0);
  });

  test('starts from what the canvas shows, follows the run to its end with the server\'s figures, and stays inside the window', async ({ page }) => {
    const script = await openWorkspace(page, true);
    await lookForMe(page).click();
    await expect(panel(page).getByText('The 1 element loaded on the canvas · exact')).toBeVisible();
    await expect(panel(page).getByText('Plan plan-1 · 3 phases')).toBeVisible();
    await expectInsideViewport(page, { panel: panel(page) });
    script.statuses = [RUNNING, RUNNING, FINISHED];
    await panel(page).getByRole('button', { name: 'Start' }).click();
    await expect(chip(page)).toHaveText('Running');
    await expect(panel(page).getByText(/^Reads 6 of 40 · exact/)).toBeVisible();
    await expect(chip(page)).toHaveText('Finished', { timeout: 10000 });
    await expect(panel(page).getByText('0:42 · 3 of 3 phases ran')).toBeVisible();
    await panel(page).getByRole('tab', { name: 'Steps' }).click();
    await expect(panel(page).getByText('≥ 40 rows read · lower bound')).toBeVisible();
    await expectInsideViewport(page, { panel: panel(page) });
    expect(script.starts).toHaveLength(1);
    expect(script.starts[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(script.starts[0]?.body).toMatchObject({ sourceId: 'banking-demo', mask: false });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test('closes on Escape without cancelling, marks the run going on its button, and Cancel ends it', async ({ page }) => {
    const script = await openWorkspace(page, true);
    await lookForMe(page).click();
    await panel(page).getByRole('button', { name: 'Start' }).click();
    await expect(panel(page).getByRole('button', { name: 'Cancel' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
    await expect(lookForMe(page)).toBeFocused();
    await expect(lookForMe(page)).toHaveAccessibleDescription('A run is going.');
    expect(script.cancels).toBe(0);
    await lookForMe(page).click();
    await panel(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(panel(page).getByText('You stopped this run')).toBeVisible({ timeout: 10000 });
    expect(script.cancels).toBe(1);
  });

  test('says why a start was refused and keeps Start off when trying again cannot help', async ({ page }) => {
    const script = await openWorkspace(page, true);
    script.startRefusal = { status: 409, body: { error: { code: 'CONFLICT', message: CONFLICT_ENTRIES['investigation-read-only'].message, retryable: false, traceId: 't', details: { reason: 'investigation-read-only' } } } };
    await lookForMe(page).click();
    await panel(page).getByRole('button', { name: 'Start' }).click();
    await expect(panel(page).getByRole('alert')).toHaveText('This investigation is closed, so a run cannot start.');
    await expect(panel(page).getByRole('button', { name: 'Start' })).toBeDisabled();
  });
});

test.describe('Look for me below a state banner', () => {
  // a fixture stays on the source until a reset, and the specs that open an entity by hand read from it
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('keeps the whole panel and its foot inside the window and 16 px above the canvas bottom', async ({ page }) => {
    await routeAgent(page, true);
    const id = await openFixture(page, 'T3');
    expect((await page.request.post('/__support/set-status', { data: { id, status: 'closed' } })).status()).toBe(200);
    await page.reload();
    await expect(page.getByRole('region', { name: 'Request status' })).toBeVisible();
    await lookForMe(page).click();
    await expect(panel(page).getByRole('button', { name: 'Start' })).toBeVisible();
    await expectInsideViewport(page, { panel: panel(page), foot: panel(page).locator('.agent-foot') }, { bottom: true });
    await expectContained('foot', panel(page).locator('.agent-foot'), page.locator('.floating-panel', { has: panel(page) }));
    const [layer, frame] = [await page.locator('.panel-layer').boundingBox(), await page.locator('.floating-panel', { has: panel(page) }).boundingBox()];
    expect(frame === null || layer === null ? Number.NaN : layer.y + layer.height - (frame.y + frame.height)).toBeGreaterThanOrEqual(16 - 0.5);
  });
});
