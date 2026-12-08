import { expect, test, type Page } from '@playwright/test';
import { agentCheckedListResponseSchema, agentPlanResponseSchema, agentRunStatusResponseSchema, CONFLICT_ENTRIES, savedCheckedListResponseSchema, type AgentCheckedListItem, type AgentCheckedListResponse, type AgentRunStatusResponse } from '@neburyx/contracts';
import { boxOf, expectContained, expectInsideViewport } from './support/regions.ts';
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
    const [runningChip, cancel] = [await boxOf(chip(page)), await boxOf(panel(page).getByRole('button', { name: 'Cancel' }))];
    expect(Math.abs(cancel.y + cancel.height / 2 - (runningChip.y + runningChip.height / 2)), 'Cancel is on the chip\'s row').toBeLessThanOrEqual(1);
    await expectContained('Cancel', panel(page).getByRole('button', { name: 'Cancel' }), panel(page));
    await expect(chip(page)).toHaveText('Finished', { timeout: 10000 });
    await expect(panel(page).getByText('0:42 · 3 of 3 phases ran')).toBeVisible();
    await panel(page).getByRole('tab', { name: 'Phases' }).click();
    await expect(panel(page).getByText('≥ 40 rows read · lower bound')).toBeVisible();
    await expectInsideViewport(page, { panel: panel(page) });
    expect(script.starts).toHaveLength(1);
    expect(script.starts[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(script.starts[0]?.body).toMatchObject({ sourceId: 'banking-demo', mask: false });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test('keeps Run again on the status row beside the longest status line, the line wrapping before the button moves', async ({ page }) => {
    const script = await openWorkspace(page, true);
    const steps: Step[] = Array.from({ length: 20 }, (_, index) => ({ key: `phase-${index + 1}`, producesLeads: index === 19, state: index === 19 ? 'done' : 'partial', count: { value: 40, quality: 'lowerBound' } }));
    const LONGEST = statusOf({ state: 'limit-reached', cause: 'time', partial: true, elapsedMs: 3599000 }, steps);
    const subject = JSON.stringify(['node', 'banking-demo', 'account', 'AC-1']);
    const lead = { rank: 1, reason: 'shared-connection', text: 'These elements share a connection: 1 element.', partial: true, notDone: [], count: { quality: 'lowerBound', value: 1 }, subject, references: [subject] };
    await page.route((url) => /^\/v1\/agent\/investigations\/[^/]+\/runs\/[^/]+\/result$/.test(url.pathname), (route) =>
      route.fulfill({ json: { runId: RUN_ID, state: 'limit-reached', planVersion: 'plan-1', partial: true, usage: { reads: { used: 40, limit: 40 } }, bounds: { hops: 2, windowsDays: [] }, leads: [lead], steps: [], patterns: [] } }),
    );
    await lookForMe(page).click();
    script.statuses = [RUNNING, LONGEST];
    await panel(page).getByRole('button', { name: 'Start' }).click();
    await expect(chip(page)).toHaveText('Limit reached', { timeout: 10000 });
    await panel(page).getByRole('button', { name: /^Show leads/ }).click();
    const head = panel(page).locator('.agent-run-head');
    await expect(head.getByText('59:59 · 20 of 20 phases ran · partial')).toBeVisible();
    const [chipBox, time, button] = [await boxOf(chip(page)), await boxOf(head.locator('.agent-time')), await boxOf(head.getByRole('button', { name: 'Run again' }))];
    expect(Math.abs(button.y + button.height / 2 - (chipBox.y + chipBox.height / 2)), 'Run again is on the chip\'s row').toBeLessThanOrEqual(1);
    expect(time.x + time.width, 'the status line ends before Run again').toBeLessThanOrEqual(button.x + 0.5);
    await expectContained('Run again', head.getByRole('button', { name: 'Run again' }), panel(page));
  });

  test('fits the checked list\'s counts on one row as the frame draws them, and wraps longer counts inside the panel', async ({ page }) => {
    const version = { plan: 'plan-1' };
    const checks = (completed: number, partial: number, failed: number, notRun: number): AgentCheckedListResponse => {
      const states = [...Array<string>(completed).fill('completed'), ...Array<string>(partial).fill('partial'), ...Array<string>(failed).fill('failed'), ...Array<string>(notRun).fill('not-run')];
      const items = states.map((state, position): AgentCheckedListItem => {
        const base = { checkId: `check-${position + 1}`, version, figures: [] };
        if (state === 'partial') return { ...base, state, notDone: ['read-budget'] } as AgentCheckedListItem;
        if (state === 'failed') return { ...base, state, failure: 'deadline' } as AgentCheckedListItem;
        if (state === 'not-run') return { ...base, state, reason: 'not-reached', reasonClass: 'execution' } as AgentCheckedListItem;
        return { ...base, state } as AgentCheckedListItem;
      });
      return agentCheckedListResponseSchema.parse({ runId: RUN_ID, runState: 'finished', planVersion: 'plan-1', counts: { completed, partial, failed, 'not-run': notRun }, items });
    };
    const lists = [checks(4, 1, 1, 1), checks(12, 10, 11, 13)];
    await page.route((url) => /^\/v1\/agent\/investigations\/[^/]+\/runs\/[^/]+\/checked-list$/.test(url.pathname), (route) => route.fulfill({ json: lists.shift() ?? checks(4, 1, 1, 1) }));
    const script = await openWorkspace(page, true);
    script.statuses = [FINISHED];
    await lookForMe(page).click();
    await panel(page).getByRole('button', { name: 'Start' }).click();
    await expect(chip(page)).toHaveText('Finished', { timeout: 10000 });
    await panel(page).getByRole('button', { name: 'Checked list' }).click();
    const row = panel(page).locator('.checked-list-counts');
    const parts = row.locator('.checked-list-total, .checked-list-chip');
    await expect(parts).toHaveCount(5);
    const tops = await parts.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2));
    expect(Math.max(...tops) - Math.min(...tops), 'the count and its four chips share one row').toBeLessThanOrEqual(1);
    await panel(page).getByRole('tab', { name: 'Phases' }).click();
    await panel(page).getByRole('tab', { name: 'Checked list' }).click();
    await expect(row.locator('.checked-list-total')).toHaveText('46 checks');
    for (const name of ['46 checks', '12 completed', '10 partial', '11 failed', '13 not run']) await expectContained(name, row.locator('.checked-list-total, .checked-list-chip').filter({ hasText: name }), panel(page).locator('.checked-list'));
    expect(await row.evaluate((node) => node.scrollWidth <= node.clientWidth), 'the longer counts wrap, never overflow').toBe(true);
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

const SAVED_LIST = savedCheckedListResponseSchema.parse({
  savedAt: '2026-12-03T22:14:00.000Z',
  saverName: 'Saver One',
  runShortId: RUN_ID.slice(0, 8),
  list: agentCheckedListResponseSchema.parse({ runId: RUN_ID, runState: 'finished', planVersion: 'plan-1', counts: { completed: 1 }, items: [{ checkId: 'widen', version: { plan: 'plan-1' }, state: 'completed', figures: [] }] }),
});

test.describe('Look for me below a state banner', () => {
  // a fixture stays on the source until a reset, and the specs that open an entity by hand read from it
  test.afterEach(async ({ page }) => void (await page.request.post('/__support/reset')));

  test('keeps the whole panel and its foot inside the window and 16 px above the canvas bottom, opened on the saved list where Look for me is greyed', async ({ page }) => {
    await routeAgent(page, true);
    const id = await openFixture(page, 'T3');
    expect((await page.request.post('/__support/set-status', { data: { id, status: 'closed' } })).status()).toBe(200);
    await page.route((url) => /^\/v1\/investigations\/[^/]+\/checked-list$/.test(url.pathname), (route) => route.fulfill({ json: SAVED_LIST }));
    await page.route((url) => url.pathname === `/v1/investigations/${id}`, async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), savedCheckedList: true } }));
    await page.reload();
    await expect(page.getByRole('region', { name: 'Request status' })).toBeVisible();
    await expect(lookForMe(page)).toHaveAttribute('aria-disabled', 'true');
    await header(page).getByRole('button', { name: 'Saved checked list' }).click();
    await expect(panel(page).locator('.saved-list-head')).toBeVisible();
    await expectInsideViewport(page, { panel: panel(page), foot: panel(page).locator('.agent-foot') }, { bottom: true });
    await expectContained('foot', panel(page).locator('.agent-foot'), page.locator('.floating-panel', { has: panel(page) }));
    const [layer, frame] = [await page.locator('.panel-layer').boundingBox(), await page.locator('.floating-panel', { has: panel(page) }).boundingBox()];
    expect(frame === null || layer === null ? Number.NaN : layer.y + layer.height - (frame.y + frame.height)).toBeGreaterThanOrEqual(16 - 0.5);
  });
});

const SAVED_LIST_READ = /^\/v1\/investigations\/[^/]+\/checked-list$/;

/** Opens the workspace on a path the test fixes: the open's answer says whether the investigation was made just now, and the read that follows a resumed one says what it says of a saved list. */
async function openOnPath(page: Page, created: boolean, said: boolean | undefined): Promise<{ readonly probes: string[]; readonly errors: string[] }> {
  const probes: string[] = [];
  const errors: string[] = [];
  page.on('request', (request) => {
    if (SAVED_LIST_READ.test(new URL(request.url()).pathname)) probes.push(request.url());
  });
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${message.text()} at ${new URL(message.location().url || 'about:blank').pathname}`);
  });
  // the synthetic API answers coverage only from a fixture; the product's API answers it on this path
  await page.route((url) => url.pathname === '/v1/graph/coverage', (route) => route.fulfill({ json: { notRetrieved: { value: 0, quality: 'exact', scope: 'not yet retrieved' }, uncounted: 0 } }));
  await page.route(
    (url) => url.pathname === '/v1/investigations',
    async (route) => (route.request().method() === 'POST' ? route.fulfill({ json: { ...(await (await route.fetch()).json()), created } }) : route.fallback()),
  );
  await page.route(
    (url) => /^\/v1\/investigations\/[^/]+$/.test(url.pathname),
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const { savedCheckedList: _dropped, ...read } = await (await route.fetch()).json();
      return route.fulfill({ json: said === undefined ? read : { ...read, savedCheckedList: said } });
    },
  );
  await page.route(SAVED_LIST_READ, (route) => route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not found.', retryable: false, traceId: 't' } } }));
  await page.route((url) => /^\/v1\/agent\/investigations\/[^/]+\/runs\/[^/]+\/checked-list$/.test(url.pathname), (route) => route.fulfill({ json: SAVED_LIST.list }));
  await page.route((url) => /^\/v1\/agent\/investigations\/[^/]+\/runs\/[^/]+\/result$/.test(url.pathname), (route) =>
    route.fulfill({ json: { runId: RUN_ID, state: 'finished', planVersion: 'plan-1', partial: false, usage: { reads: { used: 6, limit: 40 } }, bounds: { hops: 2, windowsDays: [] }, leads: [], steps: [], patterns: [] } }),
  );
  const script = await openWorkspace(page, true);
  script.statuses = [FINISHED];
  await lookForMe(page).click();
  await panel(page).getByRole('button', { name: 'Start' }).click();
  await expect(chip(page)).toHaveText('Finished', { timeout: 10000 });
  await panel(page).getByRole('button', { name: 'Checked list' }).first().click();
  await expect(panel(page).getByRole('button', { name: 'Save checked list' })).toBeVisible();
  return { probes, errors };
}

test.describe('Look for me where the investigation has no saved checked list', () => {
  test('makes no read of a saved list and logs no error after a run on an investigation made just now', async ({ page }) => {
    const { probes, errors } = await openOnPath(page, true, undefined);
    expect(probes).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('makes no read of a saved list and logs no error after a run on a resumed investigation whose read says there is none', async ({ page }) => {
    const { probes, errors } = await openOnPath(page, false, false);
    expect(probes).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('reads the saved list once where the read of a resumed investigation does not say', async ({ page }) => {
    const { probes } = await openOnPath(page, false, undefined);
    await expect.poll(() => probes.length).toBe(1);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    expect(probes).toHaveLength(1);
  });
});
