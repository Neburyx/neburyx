import { act, configure, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InvestigationListItem, MeResponse, OversightListItem, OversightListResponse } from '@neburyx/contracts';
import type { ApiClient, ApiFailure, ApiResult } from '../api/client.js';
import { pagedClient, rowsOf } from '../investigations-page/page-fixtures.js';
import { useReloadMeWhenProvided } from '../shell/shell-data.js';
import { createClientState } from '../state/client-state.js';
import { renderApp, stubFactory } from '../test-utils.js';
import { createSlotRegistry } from '../workspace/slots.js';
import { NOT_FOUND_TITLE, REFUSED_SOURCE_TITLE } from './messages.js';
import { accessOfSource, oversightOf, reviewer, tagsOfSource, THEIRS } from './oversight-test-data.js';
import { INVESTIGATION_B, nodeOf } from './test-data.js';

beforeAll(() => configure({ reactStrictMode: true }));
afterAll(() => configure({ reactStrictMode: false }));

const ADDRESS = `/explore/oversight/${INVESTIGATION_B}`;
const REFUSED_TEXT = 'The investigation Their case (CASE-9) is on source-b, whose grant was removed. It cannot be opened, even read-only. Grant the source again (the deployment guide shows how) to open it.';

const failure = (code: 'NOT_FOUND' | 'ACCESS_DENIED'): { readonly ok: false; readonly failure: ApiFailure } => ({ ok: false, failure: { code, message: 'No.', retryable: false, traceId: 'tr-1' } as ApiFailure });

function theirRow(overrides: Partial<OversightListItem> = {}): OversightListItem {
  const [first] = rowsOf(1);
  if (first === undefined) throw new Error('no row');
  const { nodeCount: _nodes, edgeCount: _edges, deletedAt: _deleted, purgeAfter: _purge, owner: _owner, save: _save, version: _version, ...row } = first;
  return { ...row, id: INVESTIGATION_B, sourceId: 'source-b', sourceAlias: 'source-b', title: 'Their case', caseRef: 'CASE-9', sourceState: 'available', access: 'oversight', owner: { name: 'Maya Chen' }, ...overrides } as OversightListItem;
}

const listOf = (items: readonly OversightListItem[]): OversightListResponse => ({
  items: [...items],
  nextCursor: null,
  retention: { deletedInvestigationsDays: 30 },
  matching: { value: items.length, quality: 'exact', scope: 'investigations-matching' },
  counts: { investigations: { value: items.length, quality: 'exact', scope: 'investigations' }, sources: { value: 2, quality: 'exact', scope: 'investigation-sources' }, all: { value: 1, quality: 'exact', scope: 'all-investigations' }, savedViews: { count: { value: 0, quality: 'exact', scope: 'named-views' }, lastEditedAt: null } },
});

/** What changes on the server after the list is read: who the person is, and how their next requests are answered. */
function server(row: OversightListItem = theirRow()) {
  const world = { person: reviewer() as MeResponse, rows: [row] as readonly OversightListItem[], open: failure('NOT_FOUND') as Awaited<ReturnType<ApiClient['readOversight']>>, list: undefined as ApiResult<never> | undefined };
  const asked: string[] = [];
  let holdMe: Promise<void> | undefined;
  const overrides: Partial<ApiClient> = {
    getMe: async () => {
      const person = world.person;
      await holdMe;
      return { ok: true, value: person };
    },
    getSignInFacts: async () => ({ ok: true, value: { identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: true } }),
    listOversightPage: async () => (asked.push('oversight list'), world.list ?? { ok: true, value: listOf(world.rows) }),
    readOversight: async (id) => (asked.push(`oversight ${id}`), world.open),
    // a signed-in person's read names the access it was made under
    getEntity: async (ref) => ({ ok: true, value: nodeOf(ref.sourceId, ref.entityType, ref.stableId), access: accessOfSource(ref.sourceId) }),
    readRefs: async (request) => ({ ok: true, value: { nodes: request.entities.map((ref) => nodeOf(ref.sourceId, ref.entityType, ref.stableId)), edges: [], missing: { entities: [], edges: [] }, access: accessOfSource(request.sourceId) } }),
  };
  const { client, recorded } = pagedClient(rowsOf(2, (index) => tagsOfSource(index % 2 === 0 ? 'source-a' : 'source-b') as Partial<InvestigationListItem>), [], overrides);
  return {
    client,
    recorded,
    asked,
    world,
    /** Holds every later read of the person's record until the function returned is called. */
    holdRecord(): () => void {
      let release = (): void => undefined;
      holdMe = new Promise<void>((resolve) => (release = resolve));
      return release;
    },
    loseSource() {
      world.person = { ...reviewer(), sources: reviewer().sources.filter((source) => source.sourceId !== 'source-b') };
      world.rows = [];
    },
    loseRole() {
      world.person = reviewer('investigator');
    },
  };
}

const render = (client: ApiClient, path: Parameters<typeof renderApp>[0] = '/investigations?oversight=1') => {
  const state = createClientState();
  return { ...renderApp(path, client, state, undefined, stubFactory().create), state };
};

const choose = async (): Promise<void> => userEvent.click(await screen.findByRole('link', { name: /Their case/ }));
const notFound = (): Promise<HTMLElement> => screen.findByRole('heading', { name: NOT_FOUND_TITLE });
const noRefusal = (): void => expect(screen.queryByText(REFUSED_SOURCE_TITLE)).toBeNull();

describe('a refused open of a row of the oversight list', () => {
  it('says that the source is no longer granted, naming the row, and goes back to the list read again without it', async () => {
    const kit = server();
    const { router } = render(kit.client);
    await screen.findByRole('link', { name: /Their case/ });
    kit.loseSource();
    await choose();
    const heading = await screen.findByRole('heading', { name: REFUSED_SOURCE_TITLE });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByText(REFUSED_TEXT)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Investigations', level: 1 })).toBeTruthy();
    expect(screen.getByText('Synthetic data')).toBeTruthy();
    // the page stays under Investigations in the side menu, though its own address is the workspace's
    expect(screen.getByRole('link', { name: 'Investigations' }).getAttribute('aria-current')).toBe('location');
    const listsBefore = kit.asked.filter((call) => call === 'oversight list').length;
    await userEvent.click(screen.getByRole('button', { name: 'Back to oversight' }));
    await waitFor(() => expect(kit.asked.filter((call) => call === 'oversight list').length).toBeGreaterThan(listsBefore));
    expect(router.state.location.search).toBe('?oversight=1');
    await waitFor(() => expect(screen.queryByRole('link', { name: /Their case/ })).toBeNull());
  });

  it('names the row to the open that was chosen and to no later visit of its address, and keeps nothing of the row in the history', async () => {
    const kit = server();
    const { router } = render(kit.client);
    await screen.findByRole('link', { name: /Their case/ });
    kit.loseSource();
    await choose();
    await screen.findByRole('heading', { name: REFUSED_SOURCE_TITLE });
    expect(JSON.stringify(router.state.location.state ?? null)).not.toContain('Their case');
    await act(async () => void (await router.navigate('/investigations')));
    await screen.findByRole('link', { name: 'Case 1' });
    await act(async () => void (await router.navigate(-1)));
    await notFound();
    noRefusal();
    expect(screen.queryByText(/CASE-9/)).toBeNull();
  });

  it('names nothing on a return to an investigation that opened, once its source is no longer granted', async () => {
    const kit = server();
    kit.world.open = { ok: true, value: oversightOf(THEIRS.investigation) };
    const { router } = render(kit.client);
    await choose();
    await screen.findByRole('heading', { name: 'Their case', level: 1 });
    await act(async () => void (await router.navigate('/investigations')));
    await screen.findByRole('link', { name: 'Case 1' });
    kit.loseSource();
    kit.world.open = failure('NOT_FOUND');
    await act(async () => void (await router.navigate(-1)));
    await notFound();
    noRefusal();
    expect(screen.queryByText(/CASE-9/)).toBeNull();
  });

  it('hands nothing to this page on a click that opens the address elsewhere', async () => {
    const kit = server();
    const { router } = render(kit.client);
    const link = await screen.findByRole('link', { name: /Their case/ });
    kit.loseSource();
    fireEvent.click(link, { metaKey: true });
    expect(router.state.location.pathname).toBe('/investigations');
    await act(async () => void (await router.navigate(ADDRESS)));
    await notFound();
    noRefusal();
  });

  it('gives no reason where the source is still named', async () => {
    const kit = server();
    render(kit.client);
    await choose();
    await notFound();
    noRefusal();
  });

  it('gives no reason for a row whose source was removed when the list was read', async () => {
    const kit = server(theirRow({ sourceState: 'removed' }));
    render(kit.client);
    await screen.findByRole('link', { name: /Their case/ });
    kit.loseSource();
    await choose();
    await notFound();
    noRefusal();
  });

  it('gives no reason at an address followed with no row', async () => {
    const kit = server();
    kit.loseSource();
    render(kit.client, ADDRESS);
    await notFound();
    noRefusal();
  });

  it('changes nothing with an answer that comes after the page was left', async () => {
    const kit = server();
    const { router } = render(kit.client);
    await screen.findByRole('link', { name: /Their case/ });
    kit.loseSource();
    const release = kit.holdRecord();
    await choose();
    await waitFor(() => expect(kit.asked).toContain(`oversight ${INVESTIGATION_B}`));
    await act(async () => void (await router.navigate('/investigations')));
    await act(async () => release());
    await screen.findByRole('link', { name: 'Case 1' });
    noRefusal();
    expect(screen.queryByRole('heading', { name: NOT_FOUND_TITLE })).toBeNull();
    expect(router.state.location.pathname).toBe('/investigations');
  });
});

describe('access lost while oversight is on screen', () => {
  it('drops the list of everyone and shows one\'s own, with no switch, when the list is refused to a person who is an Administrator no longer', async () => {
    const kit = server();
    render(kit.client);
    await screen.findByRole('link', { name: /Their case/ });
    kit.loseRole();
    kit.world.list = failure('ACCESS_DENIED');
    await userEvent.type(screen.getByRole('searchbox'), 'case{Enter}');
    await screen.findByRole('link', { name: 'Case 1' });
    expect(screen.queryByRole('link', { name: /Their case/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Oversight (Administrator)' })).toBeNull();
  });

  it('shows the not-found page when an open is refused to a person who is an Administrator no longer', async () => {
    const kit = server();
    render(kit.client);
    await screen.findByRole('link', { name: /Their case/ });
    kit.loseRole();
    kit.world.open = failure('ACCESS_DENIED');
    await choose();
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
    noRefusal();
  });

  /** Has the person's record read again, as any refused request of the page does. */
  function Reread() {
    return <button onClick={useReloadMeWhenProvided()}>Read my record again</button>;
  }

  const opened = async () => {
    const kit = server();
    kit.world.open = { ok: true, value: oversightOf(THEIRS.investigation) };
    const slots = createSlotRegistry();
    slots.register('floating', Reread);
    const state = createClientState();
    const view = renderApp('/investigations?oversight=1', kit.client, state, slots, stubFactory().create);
    await choose();
    await screen.findByRole('heading', { name: 'Their case', level: 1 });
    const reread = async (): Promise<void> => userEvent.click(screen.getByRole('button', { name: 'Read my record again' }));
    return { kit, ...view, state, reread };
  };

  /** Holds the answer of every later open until it is given. */
  const holdOpen = (kit: ReturnType<typeof server>) => {
    let answer: (value: typeof kit.world.open) => void = () => undefined;
    kit.world.open = new Promise<typeof kit.world.open>((resolve) => (answer = resolve)) as unknown as typeof kit.world.open;
    return (value: typeof kit.world.open): void => answer(value);
  };

  const nothingOfIt = (state: ReturnType<typeof createClientState>): void => {
    expect(state.investigation.getState().id).toBeNull();
    expect(screen.queryByText('Their case')).toBeNull();
  };

  it('drops an open workspace and shows the not-found page when the record says the role is gone, the grant unchanged', async () => {
    const { kit, state, reread } = await opened();
    kit.loseRole();
    const asked = kit.asked.length;
    await reread();
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
    nothingOfIt(state);
    expect(kit.asked.slice(asked)).toEqual([]);
  });

  it('keeps showing one whose source was removed from the configuration while the grant is held', async () => {
    const { kit, state, reread } = await opened();
    kit.loseSource();
    kit.world.open = { ok: true, value: oversightOf(THEIRS.investigation, { investigation: { ...oversightOf(THEIRS.investigation).investigation, sourceState: 'removed' } }) };
    await reread();
    await waitFor(() => expect(state.investigation.getState().record?.sourceState).toBe('removed'));
    await screen.findByRole('heading', { name: 'Their case', level: 1 });
    expect(screen.queryByRole('heading', { name: NOT_FOUND_TITLE })).toBeNull();
    noRefusal();
  });

  it('takes an open workspace off the screen before the next answer is here, and shows the not-found state, not the refusal of a chosen row, when the record says the grant is gone', async () => {
    const { kit, state, reread } = await opened();
    const keys = state.investigation.getState().resultKeys;
    const readOfIt = (): number => keys.filter((key) => state.server.get(key) !== undefined).length;
    expect(readOfIt()).toBeGreaterThan(0);
    // neither held beside the workspace, nor taken off it and kept, nor read and kept
    const heldNothing = (): void => expect([state.holds(INVESTIGATION_B), state.investigation.getState().concealed, readOfIt()]).toEqual([false, undefined, 0]);
    kit.loseSource();
    const answer = holdOpen(kit);
    const asked = kit.asked.length;
    await reread();
    await waitFor(() => expect(kit.asked.slice(asked)).toContain(`oversight ${INVESTIGATION_B}`));
    nothingOfIt(state);
    heldNothing();
    await act(async () => answer(failure('NOT_FOUND')));
    await notFound();
    noRefusal();
    nothingOfIt(state);
    heldNothing();
  });
});
