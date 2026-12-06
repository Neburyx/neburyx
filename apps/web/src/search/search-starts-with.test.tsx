import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { GraphNode, SearchMoreAnswer, SearchMoreRequest, SearchResult, StartsWithGroup } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { renderApp } from '../test-utils.js';
import { answerOf, deferred, evidenceHit, evidenceOf, hit, relatedOf, searchAt, searchKit, type SearchKit } from './search-test-kit.js';

const main = () => screen.getByRole('main');
const ok = <Value,>(value: Value): ApiResult<Value> => ({ ok: true, value });
const DROPPED = { 'not-mapped': 0, 'ambiguous-type': 0, 'no-stable-id': 0 };
const SCOPE = 'search:startsWith';
const lowerBound = (value: number) => ({ value, quality: 'lowerBound' as const, scope: SCOPE });
const exactCount = (value: number) => ({ value, quality: 'exact' as const, scope: SCOPE });
const prefixes = (from: number, count: number): GraphNode[] => Array.from({ length: count }, (_, index) => hit('demo', `P-${String(from + index).padStart(2, '0')}`, { note: `AC note ${from + index}` }));
const matchesOf = (nodes: readonly GraphNode[]) => nodes.map((node) => ({ ref: node.ref, matchedProperties: ['note'], mode: 'prefix' as const }));

function groupOf(nodes: readonly GraphNode[], overrides: Partial<StartsWithGroup> = {}): StartsWithGroup {
  return { nodes: [...nodes], matches: matchesOf(nodes), count: exactCount(nodes.length), dropped: DROPPED, warnings: [], ...overrides };
}

const pageOf = (nodes: readonly GraphNode[], count: StartsWithGroup['count'], nextCursor?: string): SearchMoreAnswer => ({
  sourceId: 'demo',
  group: 'startsWith',
  nodes: [...nodes],
  matches: matchesOf(nodes),
  count,
  ...(nextCursor === undefined ? {} : { nextCursor }),
  dropped: DROPPED,
  warnings: [],
});

interface MoreKit extends SearchKit {
  readonly pages: SearchMoreRequest[];
}

function moreKit(first: () => Promise<ApiResult<SearchResult>>, more: (request: SearchMoreRequest) => Promise<ApiResult<SearchMoreAnswer>>): MoreKit {
  const kit = searchKit(['demo'], first);
  const pages: SearchMoreRequest[] = [];
  const client: ApiClient = {
    ...kit.client,
    searchMore: (request) => {
      pages.push(request);
      return more(request);
    },
  };
  return { ...kit, client, pages };
}

const resultOf = (overrides: Partial<SearchResult> = {}): SearchResult => answerOf('demo', [hit('demo', 'AC')], { startsWith: groupOf(prefixes(1, 2)), ...overrides });
const kitOf = (result: SearchResult = resultOf()) => searchKit(['demo'], async () => ok(result));
const headings = (): string[] => within(main()).getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent ?? '');

describe('the starts-with group on the Search results page', () => {
  it('sits after the related records and before the evidence records, headed with its count, a row for each hit', async () => {
    const kit = kitOf(resultOf({ related: relatedOf([hit('demo', 'REF-1')]), evidence: evidenceOf([evidenceHit('E-1')]) }));
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (2)' });
    const names = headings();
    expect(names.indexOf('Matches that start with the text (2)')).toBeGreaterThan(names.findIndex((name) => name.startsWith('Related records')));
    expect(names.indexOf('Matches that start with the text (2)')).toBeLessThan(names.findIndex((name) => name.startsWith('Evidence records')));
    expect(within(main()).getByText('Title P-01')).toBeDefined();
    expect(within(main()).getByText('Title P-02')).toBeDefined();
    expect(within(main()).getAllByText('Matches AC in note')).toHaveLength(2);
  });

  it('asks for the group with the flag, once, with no other change to the request', async () => {
    const kit = kitOf();
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (2)' });
    expect(kit.searches).toEqual([{ sourceId: 'demo', text: 'AC', startsWith: true }]);
  });

  it('adds its part to the summary line, and replaces the note when the group has hits', async () => {
    const kit = kitOf(resultOf({ related: relatedOf([hit('demo', 'REF-1')]) }));
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (2)' });
    expect(within(main()).getByText(/^1 exact match · 1 related record · 2 matches that start with the text · /)).toBeDefined();
    expect(within(main()).getByText('Related records reference the ID; matches that start with the text begin with it. Neither is an extra exact match.')).toBeDefined();
    expect(within(main()).queryByText('Related records reference the ID; they are not extra exact matches.')).toBeNull();
  });

  it('keeps the note of the related records when only they have hits', async () => {
    const kit = kitOf(answerOf('demo', [hit('demo', 'AC')], { related: relatedOf([hit('demo', 'REF-1')]) }));
    renderApp(searchAt('demo', 'AC'), kit.client);
    expect(await screen.findByText('Related records reference the ID; they are not extra exact matches.')).toBeDefined();
  });

  it('says a lower bound in the heading and in the summary, and a single hit in the singular', async () => {
    const lower = kitOf(resultOf({ startsWith: groupOf(prefixes(1, 2), { count: lowerBound(2), nextCursor: 'c1' }) }));
    const view = renderApp(searchAt('demo', 'AC'), lower.client);
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (≥ 2 · lower bound)' });
    expect(within(main()).getByText(/≥ 2 matches that start with the text · lower bound/)).toBeDefined();
    view.unmount();
    renderApp(searchAt('demo', 'AC'), kitOf(resultOf({ startsWith: groupOf(prefixes(1, 1)) })).client);
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (1)' });
    expect(within(main()).getByText(/1 match that starts with the text/)).toBeDefined();
  });

  it('says once for each property that its matches are not paged, after Show more and before the evidence records', async () => {
    const notPaged = [{ entityType: 'kind-a', property: 'note' }, { entityType: 'kind-b', property: 'note' }, { entityType: 'kind-a', property: 'other' }];
    const kit = kitOf(resultOf({ startsWith: groupOf(prefixes(1, 2), { count: lowerBound(2), nextCursor: 'c1', notPaged }) }));
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (≥ 2 · lower bound)' });
    expect(within(main()).getAllByText('Matches in note are not paged. Only the first page of them is shown.')).toHaveLength(1);
    expect(within(main()).getByText('Matches in other are not paged. Only the first page of them is shown.')).toBeDefined();
    expect(within(main()).getByRole('button', { name: /show more/i })).toBeDefined();
  });

  it('says nothing about paging when the group holds no property that is not paged', async () => {
    renderApp(searchAt('demo', 'AC'), kitOf(resultOf({ startsWith: groupOf(prefixes(1, 2), { count: lowerBound(2), nextCursor: 'c1' }) })).client);
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (≥ 2 · lower bound)' });
    expect(within(main()).queryByText(/are not paged/)).toBeNull();
  });

  it('does not say "No matching entities" beside hits that only the group holds', async () => {
    const kit = kitOf(answerOf('demo', [], { counts: { exact: { value: 0, quality: 'exact', scope: 'search:exact' } }, startsWith: groupOf(prefixes(1, 2)) }));
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (2)' });
    expect(screen.queryByRole('heading', { level: 2, name: 'No matching entities' })).toBeNull();
  });

  it('draws the hits with no usable ID of the group, counted, and the cut chip of a hit whose matched value was cut', async () => {
    const cutNode = { ...hit('demo', 'P-09'), properties: [{ key: 'stableCode', value: 'AC kept start…', dataClass: 'text' as const, masked: false, truncated: { limit: 1024 } }] };
    const unreferenced = { entityType: 'kind-a', title: 'no id', properties: [{ key: 'note', value: 'AC loose', dataClass: 'text' as const, masked: false }], reason: 'no-stable-id' as const };
    const kit = kitOf(resultOf({ startsWith: groupOf([cutNode], { matches: [{ ref: cutNode.ref, matchedProperties: ['stableCode'], mode: 'prefix' }], unreferenced: [unreferenced], count: exactCount(2) }) }));
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (2)' });
    expect(within(main()).getByText('Cut at 1,024 bytes')).toBeDefined();
    expect(within(main()).getByText(/Matched in the first 1,024 bytes/)).toBeDefined();
    expect(within(main()).getByText('no id', { exact: false })).toBeDefined();
  });

  it('draws nothing for an empty group whose read did not fail: no heading, no count, no note, and the page as before', async () => {
    const kit = kitOf(resultOf({ startsWith: groupOf([], { count: exactCount(0) }) }));
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: 'Exact ID match (1)' });
    expect(within(main()).queryByText(/start with the text/)).toBeNull();
    expect(within(main()).queryByText(/starts with the text/)).toBeNull();
    expect(screen.queryByRole('heading', { level: 2, name: 'No matching entities' })).toBeNull();
  });

  it('leaves the page as it was with no group in the answer, as when the chosen types leave no exact target', async () => {
    const kit = kitOf(answerOf('demo', [hit('demo', 'AC')]));
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: 'Exact ID match (1)' });
    expect(within(main()).queryByText(/start with the text/)).toBeNull();
    expect(kit.searches[0]).toEqual({ sourceId: 'demo', text: 'AC', startsWith: true });
  });
});

describe('Show more under the starts-with group', () => {
  const first = () => groupOf(prefixes(1, 2), { count: lowerBound(2), nextCursor: 'c1' });
  const show = () => within(main()).getByRole('button', { name: 'Show more: Matches that start with the text' });

  it('reads one page with the cursor of the group, appends its rows once each, moves the focus to the first added row and updates the count', async () => {
    const kit = moreKit(async () => ok(resultOf({ startsWith: first() })), async () => ok(pageOf(prefixes(3, 2), exactCount(4))));
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (≥ 2 · lower bound)' });
    await userEvent.setup().click(show());
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (4)' });
    expect(kit.pages).toEqual([{ sourceId: 'demo', text: 'AC', group: 'startsWith', cursor: 'c1' }]);
    expect(within(main()).getAllByText(/^Title P-0/).map((title) => title.textContent)).toEqual(['Title P-01', 'Title P-02', 'Title P-03', 'Title P-04']);
    expect(document.activeElement?.textContent).toContain('Title P-03');
    expect(within(main()).queryByRole('button', { name: 'Show more: Matches that start with the text' })).toBeNull();
  });

  it('keeps the link while the page has a next cursor, and says Loading more while it is read', async () => {
    const waiting = deferred<ApiResult<SearchMoreAnswer>>();
    const kit = moreKit(async () => ok(resultOf({ startsWith: first() })), () => waiting.promise);
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: /Matches that start with the text/ });
    await userEvent.setup().click(show());
    expect(within(main()).getByRole('button', { name: 'Show more: Matches that start with the text' }).textContent).toBe('Loading more…');
    await act(async () => waiting.settle(ok(pageOf(prefixes(3, 2), lowerBound(4), 'c2'))));
    await waitFor(() => expect(show().textContent).toBe('Show more'));
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (≥ 4 · lower bound)' });
  });

  it('leaves out a row the exact group holds, and a row it shows already, from a later page, and counts the distinct entities held', async () => {
    const exact = hit('demo', 'P-03', { note: 'AC exact' });
    const kit = moreKit(
      async () => ok(answerOf('demo', [hit('demo', 'AC'), exact], { counts: { exact: { value: 2, quality: 'exact', scope: 'search:exact' } }, startsWith: first() })),
      async () => ok(pageOf([...prefixes(2, 1), exact, ...prefixes(4, 1)], exactCount(5))),
    );
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: /Matches that start with the text/ });
    await userEvent.setup().click(show());
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (3)' });
    const section = within(main()).getByRole('heading', { level: 2, name: /Matches that start with the text/ }).closest('section');
    expect(within(section as HTMLElement).getAllByText(/^Title P-0/).map((title) => title.textContent)).toEqual(['Title P-01', 'Title P-02', 'Title P-04']);
    expect(document.activeElement?.textContent).toContain('Title P-04');
  });

  it('never counts an entity twice that two pages bring through two properties, whatever the server counted', async () => {
    const kit = moreKit(
      async () => ok(resultOf({ startsWith: first() })),
      async () => ok(pageOf([...prefixes(1, 2), ...prefixes(3, 1)], lowerBound(40), 'c2')),
    );
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: /Matches that start with the text/ });
    await userEvent.setup().click(show());
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (≥ 3 · lower bound)' });
    expect(within(main()).getByText(/≥ 3 matches that start with the text · lower bound/)).toBeDefined();
  });

  it('keeps a lower bound after the last page when a property is not paged', async () => {
    const kit = moreKit(
      async () => ok(resultOf({ startsWith: { ...first(), notPaged: [{ entityType: 'kind-a', property: 'note' }] } })),
      async () => ok(pageOf(prefixes(3, 1), exactCount(3))),
    );
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: /Matches that start with the text/ });
    await userEvent.setup().click(show());
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (≥ 3 · lower bound)' });
  });

  it('names the failure of a page, keeps the rows, and retries with the same cursor', async () => {
    let calls = 0;
    const kit = moreKit(
      async () => ok(resultOf({ startsWith: first() })),
      async () => (calls++ === 0 ? ok({ ...pageOf([], { quality: 'unknown', scope: SCOPE }), failure: { group: 'startsWith' as const, code: 'QUERY_TIMEOUT' as const, timeoutMs: 5000 } }) : ok(pageOf(prefixes(3, 1), exactCount(3)))),
    );
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: /Matches that start with the text/ });
    const user = userEvent.setup();
    await user.click(show());
    expect(await within(main()).findByText(/More matches that start with the text were not read: the source did not answer within 5 s/)).toBeDefined();
    expect(within(main()).getByText('Title P-01')).toBeDefined();
    await user.click(within(main()).getByRole('button', { name: 'Retry' }));
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (3)' });
    expect(kit.pages.map((page) => page.cursor)).toEqual(['c1', 'c1']);
  });

  it('says the page is no longer valid when the cursor is refused, and offers Search again', async () => {
    const kit = moreKit(async () => ok(resultOf({ startsWith: first() })), async () => ({ ok: false, failure: { code: 'CURSOR_INVALIDATED', retryable: false } }) as ApiResult<SearchMoreAnswer>);
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: /Matches that start with the text/ });
    await userEvent.setup().click(show());
    expect(await within(main()).findByText('This page of results is no longer valid. Search again to see the rest.')).toBeDefined();
    expect(within(main()).getByText('Title P-01')).toBeDefined();
  });

  it('is reached with Tab in the order of the page, after the rows of the group, and read with Enter', async () => {
    const kit = moreKit(async () => ok(resultOf({ startsWith: first() })), async () => ok(pageOf(prefixes(3, 1), exactCount(3))));
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: /Matches that start with the text/ });
    const user = userEvent.setup();
    const reached: string[] = [];
    for (let presses = 0; presses < 40 && document.activeElement !== show(); presses++) {
      await user.tab();
      reached.push((document.activeElement as HTMLElement | null)?.getAttribute('aria-label') ?? '');
    }
    expect(document.activeElement).toBe(show());
    expect(reached.filter((label) => label.startsWith('Open in graph: Title P-')).length).toBe(2);
    await user.keyboard('{Enter}');
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (3)' });
    expect(kit.pages).toHaveLength(1);
  });

  it('puts the focus on the first record with no usable ID that a page added, when it added no other hit', async () => {
    const loose = { entityType: 'kind-a', title: 'loose record', properties: [], reason: 'no-stable-id' as const };
    const kit = moreKit(async () => ok(resultOf({ startsWith: first() })), async () => ok({ ...pageOf([], exactCount(3)), unreferenced: [loose] }));
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: /Matches that start with the text/ });
    await userEvent.setup().click(show());
    await screen.findByRole('heading', { level: 2, name: 'Matches that start with the text (3)' });
    expect(document.activeElement?.textContent).toContain('loose record');
  });

  it('never shows a page that answers after a newer search was asked', async () => {
    const waiting = deferred<ApiResult<SearchMoreAnswer>>();
    const kit = moreKit(async () => ok(resultOf({ startsWith: first() })), () => waiting.promise);
    renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: /Matches that start with the text/ });
    const user = userEvent.setup();
    await user.click(show());
    const box = within(main()).getByRole('searchbox');
    await user.clear(box);
    await user.type(box, 'AD{Enter}');
    await act(async () => waiting.settle(ok(pageOf(prefixes(7, 2), exactCount(4)))));
    expect(within(main()).queryByText('Title P-07')).toBeNull();
  });
});

describe('the states of the starts-with group', () => {
  it('names a failed read where the group would be, with Retry, and keeps the other groups', async () => {
    const failed = resultOf({ startsWith: groupOf([], { count: { quality: 'unknown', scope: SCOPE } }), failures: [{ group: 'startsWith', code: 'QUERY_TIMEOUT', timeoutMs: 5000 }] });
    renderApp(searchAt('demo', 'AC'), kitOf(failed).client);
    await screen.findByRole('heading', { level: 2, name: 'Exact ID match (1)' });
    expect(within(main()).getByRole('alert').textContent).toMatch(/Matches that start with the text were not read: the source did not answer within 5 s/);
    expect(within(main()).getByText(/matches that start with the text not read/)).toBeDefined();
    expect(within(main()).queryByRole('heading', { level: 2, name: /Matches that start with the text/ })).toBeNull();
    expect(within(main()).getByRole('button', { name: 'Retry' })).toBeDefined();
  });

  it('does not ask for the group while masked, says so in one muted line, and never says "No matching entities"', async () => {
    const kit = kitOf(answerOf('demo', [hit('demo', 'AC')]));
    const { state } = renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: 'Exact ID match (1)' });
    act(() => state.setMask(true));
    await waitFor(() => expect(kit.searches).toHaveLength(2));
    expect(kit.searches[1]).toEqual({ sourceId: 'demo', text: 'AC', mask: true });
    expect(await screen.findByText('Matches that start with the text cannot be searched while personal data is masked. Turn masking off to search personal data.')).toBeDefined();
    expect(screen.queryByRole('heading', { level: 2, name: 'No matching entities' })).toBeNull();
    expect(within(main()).queryByText(/No matches/)).toBeNull();
  });

  it('never draws the answer of the other mask when masking is switched while an answer is still on its way', async () => {
    const waiting = deferred<ApiResult<SearchResult>>();
    let calls = 0;
    const kit = searchKit(['demo'], () => (calls++ === 0 ? waiting.promise : Promise.resolve(ok(answerOf('demo', [hit('demo', 'MASKED-ROW')])))));
    const { state } = renderApp(searchAt('demo', 'AC'), kit.client);
    await waitFor(() => expect(kit.searches).toHaveLength(1));
    act(() => state.setMask(true));
    await screen.findByText('Title MASKED-ROW');
    await act(async () => waiting.settle(ok(resultOf())));
    expect(within(main()).queryByText('Title P-01')).toBeNull();
    expect(within(main()).queryByRole('heading', { level: 2, name: /Matches that start with the text/ })).toBeNull();
    expect(within(main()).getByText(/Matches that start with the text cannot be searched/)).toBeDefined();
  });

  it('does not say "No matching entities" beside the masked line, as the group was not searched', async () => {
    const kit = kitOf(answerOf('demo', []));
    const { state } = renderApp(searchAt('demo', 'AC'), kit.client);
    act(() => state.setMask(true));
    await screen.findByText(/Matches that start with the text cannot be searched/);
    expect(screen.queryByRole('heading', { level: 2, name: 'No matching entities' })).toBeNull();
  });

  it('does not double the line where nothing at all can be searched while masked', async () => {
    const none = answerOf('demo', [], { searchable: false, counts: { exact: { quality: 'unknown', scope: 'search:exact' } } });
    const kit = kitOf(none);
    const { state } = renderApp(searchAt('demo', 'AC'), kit.client);
    act(() => state.setMask(true));
    await screen.findByText('Nothing can be searched while personal data is masked. Turn masking off to search personal data.');
    expect(within(main()).queryByText(/Matches that start with the text cannot be searched/)).toBeNull();
  });

  it('follows the mask switch: the line goes and the group is asked for again when masking is turned off', async () => {
    const kit = kitOf(answerOf('demo', [hit('demo', 'AC')]));
    const { state } = renderApp(searchAt('demo', 'AC'), kit.client);
    await screen.findByRole('heading', { level: 2, name: 'Exact ID match (1)' });
    act(() => state.setMask(true));
    await screen.findByText(/Matches that start with the text cannot be searched/);
    act(() => state.setMask(false));
    await waitFor(() => expect(kit.searches.at(-1)).toEqual({ sourceId: 'demo', text: 'AC', startsWith: true }));
    await waitFor(() => expect(within(main()).queryByText(/Matches that start with the text cannot be searched/)).toBeNull());
  });

  it.each([
    ['text of one character', 'A', ''],
    ['a selection of match modes that leaves out exact', 'AC', '&mode=related'],
  ])('sends no flag for %s, and says nothing about the group', async (_name, text, selection) => {
    const kit = kitOf(answerOf('demo', [hit('demo', 'AC')]));
    renderApp(searchAt('demo', text, selection), kit.client);
    await waitFor(() => expect(kit.searches).toHaveLength(1));
    expect(kit.searches[0]).not.toHaveProperty('startsWith');
    expect(within(main()).queryByText(/start with the text/)).toBeNull();
  });

  it('sends the flag with chosen types, and draws nothing when the server returns no group for them', async () => {
    const kit = kitOf(answerOf('demo', [hit('demo', 'AC')]));
    renderApp(searchAt('demo', 'AC', '&type=kind-a'), kit.client);
    await waitFor(() => expect(kit.searches).toHaveLength(1));
    expect(kit.searches[0]).toMatchObject({ startsWith: true, entityTypes: ['kind-a'] });
    expect(within(main()).queryByText(/start with the text/)).toBeNull();
  });
});
