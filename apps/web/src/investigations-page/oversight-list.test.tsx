import { act, configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InvestigationListItem, OversightListItem, OversightListResponse } from '@neburyx/contracts';
import type { ApiClient, ApiResult, InvestigationPageQuery } from '../api/client.js';
import { me, renderApp } from '../test-utils.js';
import { rowsOf, signedInClient, pagedClient } from './page-fixtures.js';
import { reviewer, tagsOfSource } from '../investigations/oversight-test-data.js';

beforeAll(() => configure({ reactStrictMode: true }));
afterAll(() => configure({ reactStrictMode: false }));

const BANNER = "Oversight · read-only. No entity or relationship counts are shown. Opening another person's investigation is read-only and is recorded in the audit log.";
const bodyRows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.investigations-table tbody tr')];
const chip = (): HTMLElement => screen.getByRole('button', { name: 'Oversight (Administrator)' });
const noChip = (): void => expect(screen.queryByRole('button', { name: 'Oversight (Administrator)' })).toBeNull();

function oversightRow(item: InvestigationListItem, access: 'owner' | 'oversight', name: string): OversightListItem {
  const { nodeCount: _nodes, edgeCount: _edges, deletedAt: _deleted, purgeAfter: _purge, owner: _owner, save, version, ...row } = item;
  return access === 'owner' ? { ...row, save, version, access, owner: { name } } : { ...row, access, owner: { name } };
}

const everyone = (count: number, overrides?: Parameters<typeof rowsOf>[1]): OversightListItem[] =>
  rowsOf(count, overrides).map((item, index) => oversightRow({ ...item, title: `Theirs ${index + 1}` }, index === 0 ? 'owner' : 'oversight', index === 0 ? 'Avery Quinn' : 'Maya Chen'));

const listOf = (items: readonly OversightListItem[], matching: number, nextCursor: string | null): OversightListResponse => ({
  items: [...items],
  nextCursor,
  retention: { deletedInvestigationsDays: 30 },
  matching: { value: matching, quality: 'exact', scope: 'investigations-matching' },
  counts: { investigations: { value: matching, quality: 'exact', scope: 'investigations' }, sources: { value: 2, quality: 'exact', scope: 'investigation-sources' }, all: { value: 1, quality: 'exact', scope: 'all-investigations' }, savedViews: { count: { value: 4, quality: 'exact', scope: 'named-views' }, lastEditedAt: null } },
});

/** The oversight route over a list in memory, with every query it was asked. */
function oversight(rows: readonly OversightListItem[]) {
  const queries: InvestigationPageQuery[] = [];
  const listOversightPage: ApiClient['listOversightPage'] = async (query) => {
    queries.push(query);
    const found = rows.filter((row) => row.status === (query.status ?? 'open') && (query.text === undefined || row.title.includes(query.text)));
    const start = query.cursor === undefined ? 0 : Number(query.cursor);
    return { ok: true, value: listOf(found.slice(start, start + 25), found.length, start + 25 < found.length ? String(start + 25) : null) };
  };
  return { queries, listOversightPage };
}

const administrator = (own: readonly InvestigationListItem[], route: ReturnType<typeof oversight>, overrides: Partial<ApiClient> = {}) => signedInClient(own, { listOversightPage: route.listOversightPage, ...overrides }, 'administrator');

describe('the oversight list: who has it', () => {
  it.each(['investigator', 'viewer'] as const)('offers a person of the role %s no switch, and reads no oversight list though the address asks for one', async (role) => {
    const route = oversight(everyone(3));
    const { client } = signedInClient(rowsOf(2), { listOversightPage: route.listOversightPage }, role);
    renderApp('/investigations?oversight=1', client);
    await screen.findByRole('link', { name: 'Case 1' });
    noChip();
    expect(screen.queryByText(BANNER)).toBeNull();
    expect(route.queries).toEqual([]);
  });

  it('offers no switch where no one signs in', async () => {
    const route = oversight(everyone(3));
    const { client } = pagedClient(rowsOf(2), [], { listOversightPage: route.listOversightPage });
    renderApp('/investigations?oversight=1', client);
    await screen.findByRole('link', { name: 'Case 1' });
    noChip();
    expect(route.queries).toEqual([]);
  });

  it('says that who is asking could not be read, instead of waiting, and lists once a second read answers', async () => {
    const route = oversight(everyone(2));
    let reads = 0;
    const person = me({ identityMode: 'user_based', edition: 'enterprise' });
    const failed = { ok: false as const, failure: { code: 'NETWORK_UNAVAILABLE' as const } };
    const { client, recorded } = administrator(rowsOf(2), route, { getMe: async () => ((reads += 1), reads === 1 ? failed : { ok: true, value: person }) });
    renderApp('/investigations?oversight=1', client);
    const failure = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('.investigations-failure');
      if (found === null) throw new Error('nothing says why');
      return found;
    });
    expect(screen.queryByText('Loading investigations…')).toBeNull();
    expect(document.querySelector('.investigations-panel [aria-busy="true"]')).toBeNull();
    expect([recorded.pages, route.queries]).toEqual([[], []]);
    await userEvent.click(within(failure).getByRole('button', { name: 'Try again' }));
    await screen.findByText('Theirs 1');
    expect(recorded.pages).toEqual([]);
  });

  it('lists nothing while who is asking is not known, and then what the address asks for', async () => {
    const route = oversight(everyone(2));
    let answer: (() => void) | undefined;
    const person = me({ identityMode: 'user_based', edition: 'enterprise' });
    const { client, recorded } = administrator(rowsOf(2), route, { getMe: () => new Promise((resolve) => (answer = () => resolve({ ok: true, value: person }))) });
    renderApp('/investigations?oversight=1', client);
    await waitFor(() => expect(answer).toBeDefined());
    expect([recorded.pages, route.queries]).toEqual([[], []]);
    await act(async () => answer?.());
    await screen.findByText('Theirs 1');
    expect(recorded.pages).toEqual([]);
  });
});

describe('the oversight list: what it shows', () => {
  it('marks itself, names each owner, has no counts column, and offers only an open on each row', async () => {
    const route = oversight(everyone(3));
    const { client } = administrator(rowsOf(2), route);
    const { router } = renderApp('/investigations', client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(chip().getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(chip());
    await screen.findByText('Theirs 1');
    expect(router.state.location.search).toBe('?oversight=1');
    expect(chip().getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Every investigation on your granted sources.')).toBeTruthy();
    expect(screen.getByText(BANNER)).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Investigations (3)' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Saved views (4)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Actions for/ })).toBeNull();
    for (const [index, row] of bodyRows().entries()) {
      expect(row.textContent).toContain(index === 0 ? 'Avery Quinn' : 'Maya Chen');
      expect(row.querySelectorAll('td')).toHaveLength(6);
      expect(row.textContent).not.toContain('Counts not available');
      expect(within(row).queryByRole('link', { name: `Theirs ${index + 1}` })).toBeNull();
    }
    expect(screen.getByRole('link', { name: /^Open ?: Theirs 1$/ }).getAttribute('href')).toBe('/explore/0192f000-0000-7000-8000-000000000001');
    expect(screen.getByRole('link', { name: /^Open read-only ?: Theirs 2$/ }).getAttribute('href')).toBe('/explore/oversight/0192f000-0000-7000-8000-000000000002');
    expect(screen.getAllByRole('link', { name: /^Open read-only/ })).toHaveLength(2);
    const headers = (): (string | null)[] => screen.getAllByRole('columnheader').map((header) => header.textContent);
    expect(headers()).toEqual(['Title and referral', 'Starting entity', 'Source', 'Last edited (UTC)', 'Owner', 'Actions']);
    await userEvent.click(chip());
    await screen.findByRole('link', { name: 'Case 1' });
    expect(headers()).toContain('Entities / relationships (loaded)');
  });

  it('reads the labels of the rows as the reader\'s own masked reads, and none for a row with no entity to show or a source that is gone', async () => {
    const route = oversight(everyone(4, (index) => (index === 1 ? { startingEntity: null } : index === 2 ? { sourceState: 'removed' } : {})));
    const asked: { mask: boolean | undefined; ids: string[] }[] = [];
    const person = reviewer();
    const { client } = administrator([], route, {
      getMe: async () => ({ ok: true, value: { ...person, sources: person.sources.map((source) => ({ ...source, access: `access-of-${source.sourceId}` })) } }),
      readRefs: async (request) => {
        asked.push({ mask: request.mask, ids: request.entities.map((ref) => ref.stableId) });
        return { ok: true, value: { nodes: [], edges: [], missing: { entities: [], edges: [] }, access: `access-of-${request.sourceId}`, ...tagsOfSource(request.sourceId) } };
      },
    });
    renderApp('/investigations?oversight=1', client);
    await screen.findByText('Theirs 1');
    await waitFor(() => expect(asked.flatMap((call) => call.ids).sort()).toEqual(['E-1', 'E-4']));
    expect(asked.every((call) => call.mask === true)).toBe(true);
  });

  it('asks no source the record gives no tags for about a row, and still lists the row', async () => {
    const route = oversight(everyone(2));
    const asked: string[] = [];
    const person = reviewer();
    const { client } = administrator([], route, {
      getMe: async () => ({ ok: true, value: { ...person, sources: person.sources.filter((source) => source.sourceId !== 'source-a') } }),
      readRefs: async (request) => (asked.push(request.sourceId), { ok: true, value: { nodes: [], edges: [], missing: { entities: [], edges: [] } } }),
    });
    renderApp('/investigations?oversight=1', client);
    await screen.findByText('Theirs 1');
    expect(screen.getByText('Theirs 2')).toBeTruthy();
    await waitFor(() => expect(asked).toContain('source-b'));
    expect(asked).not.toContain('source-a');
  });

  it('goes off when Deleted is pressed, and shows the open ones when pressed on Deleted', async () => {
    const route = oversight(everyone(2));
    const { client } = administrator(rowsOf(2), route);
    const { router } = renderApp('/investigations?oversight=1', client);
    await screen.findByText('Theirs 1');
    await userEvent.click(screen.getByRole('button', { name: 'Deleted' }));
    await waitFor(() => expect(router.state.location.search).toBe('?deleted=1'));
    expect(chip().getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByText(BANNER)).toBeNull();
    expect(screen.queryByText('Theirs 1')).toBeNull();
    await userEvent.click(chip());
    await screen.findByText('Theirs 1');
    expect(router.state.location.search).toBe('?oversight=1');
    expect(route.queries.at(-1)).toMatchObject({ status: 'open' });
    expect(document.activeElement).toBe(chip());
  });
});

describe('the oversight list: empty', () => {
  it('keeps the switch above the panel of a person with no investigation of their own, and shows neither that panel nor its sentence with the switch on', async () => {
    const route = oversight(everyone(2));
    const { client } = administrator([], route);
    renderApp('/investigations', client);
    await screen.findByRole('heading', { name: 'No investigations yet' });
    expect(chip().getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(chip());
    await screen.findByText('Theirs 1');
    expect(screen.queryByRole('heading', { name: 'No investigations yet' })).toBeNull();
    expect(screen.queryByText(/Open one from Home/)).toBeNull();
  });

  it('says so where there is none on a granted source, and reads as the own list where a filter leaves none', async () => {
    const route = oversight([]);
    const { client } = administrator(rowsOf(1), route);
    renderApp('/investigations?oversight=1', client);
    await screen.findByRole('heading', { name: 'No investigation on your granted sources' });
    expect(screen.getByText('When someone opens an investigation on a source granted to you, it appears here for read-only oversight.')).toBeTruthy();
    expect(screen.getByText(BANNER)).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'closed');
    await screen.findByRole('button', { name: 'Clear filters' });
    expect(screen.queryByRole('heading', { name: 'No investigation on your granted sources' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await screen.findByRole('heading', { name: 'No investigation on your granted sources' });
    expect(chip().getAttribute('aria-pressed')).toBe('true');
  });

  it('says that no source is granted, and never that there is none on the granted ones, when the person read again holds none', async () => {
    const route = oversight([]);
    const held = me({ identityMode: 'user_based', edition: 'enterprise' });
    let reads = 0;
    const { client } = administrator(rowsOf(1), route, { getMe: async () => ((reads += 1), { ok: true, value: reads === 1 ? held : { ...held, sources: [] } }) });
    renderApp('/investigations?oversight=1', client);
    await screen.findByRole('heading', { name: 'No source is granted to you' });
    expect(screen.queryByRole('heading', { name: 'No investigation on your granted sources' })).toBeNull();
    expect(screen.queryByText(BANNER)).toBeNull();
  });
});

describe('the oversight list: waiting and failing', () => {
  const held = () => {
    const waiting: ((value: ApiResult<OversightListResponse>) => void)[] = [];
    return { waiting, route: { queries: [], listOversightPage: (() => new Promise((resolve) => waiting.push(resolve))) as ApiClient['listOversightPage'] } };
  };

  it('shows no row of the own list under the switch while its list is read, and drops an answer that comes after the switch went off', async () => {
    const { waiting, route } = held();
    const { client } = administrator(rowsOf(2), route);
    renderApp('/investigations', client);
    await screen.findByRole('link', { name: 'Case 1' });
    await userEvent.click(chip());
    expect(screen.queryByRole('link', { name: 'Case 1' })).toBeNull();
    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy();
    await userEvent.click(chip());
    await screen.findByRole('link', { name: 'Case 1' });
    await act(async () => {
      for (const answer of waiting) answer({ ok: true, value: listOf(everyone(2), 2, null) });
    });
    expect(screen.queryByText('Theirs 1')).toBeNull();
    expect(screen.queryByText(BANNER)).toBeNull();
  });

  it('shows the failure with a way to try again, and no row of the own list', async () => {
    let failing = true;
    const route = oversight(everyone(2));
    const { client } = administrator(rowsOf(2), route, {
      listOversightPage: async (query) => (failing ? { ok: false, failure: { code: 'AUDIT_UNAVAILABLE', message: 'The audit log is unavailable.', retryable: true, traceId: 'tr-1' } } : route.listOversightPage(query)),
    });
    renderApp('/investigations?oversight=1', client);
    await screen.findByText('The investigations could not be read.');
    expect(bodyRows()).toEqual([]);
    failing = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('Theirs 1');
  });

  it('reads further pages from the oversight list, and from its first page again when the cursor is no longer good', async () => {
    const rows = everyone(30);
    const route = oversight(rows);
    let invalid = true;
    const { client, recorded } = administrator([], route, {
      listOversightPage: async (query) => {
        if (query.cursor !== undefined && invalid) {
          invalid = false;
          return { ok: false, failure: { code: 'CURSOR_INVALIDATED', message: 'The list changed.', retryable: false, traceId: 'tr-2' } };
        }
        return route.listOversightPage(query);
      },
    });
    renderApp('/investigations?oversight=1', client);
    await screen.findByText('Theirs 1');
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(route.queries.filter((query) => query.cursor === undefined).length).toBeGreaterThanOrEqual(2));
    await screen.findByText('Theirs 1');
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(bodyRows()).toHaveLength(30));
    expect(document.activeElement).toBe(screen.getByRole('link', { name: /^Open read-only ?: Theirs 26$/ }));
    expect(recorded.pages).toEqual([]);
  });
});
