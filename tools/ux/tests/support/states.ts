import { meResponseSchema } from '@neburyx/contracts';
import { expect, type Page, type Route } from '@playwright/test';

/** The fourth support server, which lists the insurance pack's own source. */
export const INSURANCE_ORIGIN = 'http://127.0.0.1:4176';
export const INSURANCE_SOURCE = 'insurance-demo';

export type FixtureName = 'T1' | 'T2' | 'T3' | 'T4' | 'T5' | 'T6';

/**
 * Resets the server, opens an investigation of the named fixture (see the README) and waits until the page shows it: the support server answers its reads from the fixture until the next reset.
 * `maskedByPolicy` masks the third entity's personal data by policy, as a source's policy does: a masked value stands while the switch is off, and the switch holds on.
 * `personalAmount` gives the first type a personal number with a unit, which a group row summarises.
 */
export async function openFixture(page: Page, name: FixtureName, options: { readonly origin?: string; readonly sourceId?: string; readonly maskedByPolicy?: boolean; readonly maskedRow?: boolean; readonly personalAmount?: boolean; readonly sourceState?: 'repointed' | 'removed' } = {}): Promise<string> {
  const origin = options.origin ?? '';
  await page.request.post(`${origin}/__support/reset`);
  const opened = await page.request.post(`${origin}/__support/fixture`, { data: { name, ...(options.sourceId === undefined ? {} : { sourceId: options.sourceId }), ...(options.maskedByPolicy === true ? { maskedByPolicy: true } : {}), ...(options.maskedRow === true ? { maskedRow: true } : {}), ...(options.personalAmount === true ? { personalAmount: true } : {}), ...(options.sourceState === undefined ? {} : { sourceState: options.sourceState }) } });
  expect(opened.status()).toBe(200);
  const body: unknown = await opened.json();
  const investigationId: unknown = typeof body === 'object' && body !== null ? Reflect.get(body, 'investigationId') : undefined;
  if (typeof investigationId !== 'string') throw new Error(`FIXTURE_NOT_OPENED: ${JSON.stringify(body)}`);
  await page.goto(`${origin}/explore/${investigationId}`);
  await expect(page.locator('.graph-canvas')).toHaveAttribute('data-dev-readout', /.+/);
  await investigationShown(page);
  return investigationId;
}

/** Waits until the page shows the investigation it loads: its title in the header, which comes with the reset of the view that loading does, so a check made after it sees the investigation's own view. */
export async function investigationShown(page: Page): Promise<void> {
  // attached, not visible: a narrow header can squeeze the title to nothing while the investigation is shown
  await expect(page.locator('.header-bar .header-title:not(.header-title-empty)')).toHaveText(/\S/);
}

/** Something a helper set that its `undo` puts back; `undo` runs once, also after a failed test, when the spec calls it from `afterEach` or a `finally`. */
export interface Held {
  readonly undo: () => Promise<void>;
}

/** The person is a Viewer, by answering `/v1/me` with that role and what it may do; `undo` removes the route. */
export async function asViewer(page: Page): Promise<Held> {
  const handler = async (route: Route): Promise<void> => {
    const answered = await route.fetch();
    const body = meResponseSchema.parse(await answered.json());
    await route.fulfill({ response: answered, json: { ...body, principal: { ...body.principal, role: 'viewer' }, capabilities: ['explore'] } });
  };
  await page.route('**/v1/me', handler);
  return { undo: () => page.unroute('**/v1/me', handler) };
}

/** The investigation is closed on the server; `undo` opens it again. */
export async function closedInvestigation(page: Page, id: string, origin = ''): Promise<Held> {
  expect((await page.request.post(`${origin}/__support/set-status`, { data: { id, status: 'closed' } })).status()).toBe(200);
  return { undo: async () => void (await page.request.post(`${origin}/__support/set-status`, { data: { id, status: 'open' } })) };
}

/** An investigation whose source now points at another database or is gone, opened and loaded again (as `source-changed.spec.ts` opens one); the server holds it until its next reset. */
export async function changedSource(page: Page, kind: 'repointed' | 'removed'): Promise<string> {
  await page.goto('/dev/open-entity');
  await page.getByRole('button', { name: 'banking-demo' }).click();
  const form = page.getByRole('form', { name: 'Open an entity' });
  await form.getByLabel('Stable ID').fill('AC-1');
  await form.getByLabel('Case reference (optional)').fill(`${kind}-${Date.now()}`);
  await form.getByRole('button', { name: 'Open' }).click();
  await expect(page).toHaveURL(/\/explore\/[0-9a-f-]{36}$/);
  const id = page.url().split('/').pop() ?? '';
  await page.reload();
  return id;
}

/** A read held until `release`, or failed at once; `undo` releases what it still holds and removes its route. */
export interface HeldRead extends Held {
  /** How many requests it has held or failed so far. */
  readonly count: () => number;
  /** Lets every held request through. */
  readonly release: () => Promise<void>;
}

/**
 * The requests to a route held (the mask switch's read again, the profile read) or failed with a retryable error, as specs already hold and fail reads.
 * `path` is matched on the URL's path.
 */
export async function holdOrFail(page: Page, path: string, how: 'hold' | 'fail'): Promise<HeldRead> {
  const held: Route[] = [];
  let seen = 0;
  const matches = (url: URL): boolean => url.pathname === path;
  const handler = async (route: Route): Promise<void> => {
    seen += 1;
    if (how === 'fail') return route.fulfill({ status: 503, json: { error: { code: 'SOURCE_UNAVAILABLE', message: 'The source did not answer.', retryable: true, traceId: 'tr-held' } } });
    held.push(route);
  };
  await page.route(matches, handler);
  const release = async (): Promise<void> => {
    // a held request whose page has closed, or that the browser already gave up, has nothing to let through; any other failure is the test's
    for (const route of held.splice(0)) await route.continue().catch((error: unknown) => {
      if (!(error instanceof Error && /closed|already handled/i.test(error.message))) throw error;
    });
  };
  return {
    count: () => seen,
    release,
    undo: async () => {
      await release();
      await page.unroute(matches, handler);
    },
  };
}
