import { act, configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InvestigationListItem } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import { recheckSource } from '../access/held-access.js';
import { createClientState } from '../state/client-state.js';
import { me, renderApp, source } from '../test-utils.js';
import { pagedClient, rowsOf, signedInClient, viewsOf } from './page-fixtures.js';

beforeAll(() => configure({ reactStrictMode: true }));
afterAll(() => configure({ reactStrictMode: false }));

const bodyRows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.investigations-table tbody tr')];
const status = (): string => document.querySelector('.investigations-status')?.textContent ?? '';

/**
 * Each archives 25 rows one after another through the real menu. That takes about 0.3 s here and about 19 times that on the CI runner, which is past the default 5 s, so these two tests state a longer limit.
 * It is a limit and not a wait: they end as soon as the last step does.
 */
const MANY_ARCHIVES_MS = 20_000;

async function openPage(client: ApiClient, path = '/investigations') {
  const view = renderApp(path, client);
  return view;
}

/**
 * Archives the row of a case from its actions menu and waits for its link to leave. The queries are by label and text, not by role: a role query walks the accessibility tree of a table of 25 rows, and
 * 25 rounds of three of them made these tests cost most of their time (and several times that on a slow runner). The tests that use it also set the delay of `userEvent` to none, which skips a timer
 * between the steps of a click.
 */
async function archiveCase(user: ReturnType<typeof userEvent.setup>, index: number) {
  // the link is there before the archive, so that the wait for it to leave is a wait for something
  expect(screen.getByText(`Case ${index}`, { selector: 'a' })).toBeTruthy();
  await user.click(screen.getByLabelText(`Actions for Case ${index}`));
  await user.click(within(screen.getByRole('menu')).getByText('Archive'));
  await waitFor(() => expect(screen.queryByText(`Case ${index}`, { selector: 'a' })).toBeNull());
}

describe('the Investigations page: the table', () => {
  it('puts no number on the tab while a row of the list is left out', async () => {
    const tags = { allowanceTag: 'a'.repeat(43), sourceTag: 's'.repeat(43) };
    const person = me({ identityMode: 'user_based', edition: 'enterprise', sources: ['source-a', 'source-b'].map((sourceId) => ({ sourceId, viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true, ...tags })) });
    // the rows of the second source name access the record no longer gives
    const rows = rowsOf(2, (index) => (index % 2 === 0 ? tags : { ...tags, allowanceTag: 'b'.repeat(43) }) as Partial<InvestigationListItem>);
    const { client } = pagedClient(rows, [], { getMe: async () => ({ ok: true, value: person }) });
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Case 2' })).toBeNull());
    expect(screen.getAllByRole('tab')[0]?.textContent).toBe('Investigations');
    expect(status()).toBe('');
  });

  it('shows the heading, the three tabs, the columns and the first 25 of the open investigations', async () => {
    const { client } = pagedClient(rowsOf(60), []);
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(screen.getByRole('heading', { name: 'Investigations', level: 1 })).toBeTruthy();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Investigations (60)', 'Saved views (0)', 'Evidence packs']);
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Title and referral', 'Starting entity', 'Source', 'Last edited (UTC)', 'Entities / relationships (loaded)', 'Actions']);
    expect(bodyRows()).toHaveLength(25);
    expect(status()).toBe('Showing 25 of 60');
    expect(screen.getByRole('table').getAttribute('aria-busy')).toBeNull();
    expect(screen.getByRole('table', { name: 'Your investigations, most recently edited first' })).toBeTruthy();
  });

  it('reaches every one of 60 rows with Show more, moves the focus to the first new title link and removes the button at the end', async () => {
    const { client, recorded } = pagedClient(rowsOf(60), []);
    await openPage(client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(bodyRows()).toHaveLength(50));
    expect(status()).toBe('Showing 50 of 60');
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Case 26' }));
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(bodyRows()).toHaveLength(60));
    expect(status()).toBe('Showing 60 of 60');
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(recorded.pages.map((query) => query.cursor).filter((cursor) => cursor !== undefined)).toEqual(['25', '50']);
  });

  it('opens the investigation from its title link, shows the UTC time and the referral, and the counts as entities and relationships', async () => {
    const { client } = pagedClient(rowsOf(2, (index) => (index === 0 ? { caseRef: 'REF-0042', nodeCount: 10, edgeCount: 13 } : {})), []);
    await openPage(client);
    const link = await screen.findByRole('link', { name: 'Case 1' });
    expect(link.getAttribute('href')).toBe('/explore/0192f000-0000-7000-8000-000000000001');
    const row = bodyRows()[0];
    expect(row?.textContent).toContain('5 Nov 2026 12:00');
    expect(row?.textContent).toContain('Case reference');
    expect(row?.textContent).toContain('REF-0042');
    expect(row?.textContent).toContain('10 / 13');
  });

  it('shows an empty cell named "Counts not available" when the counts are null', async () => {
    const { client } = pagedClient(rowsOf(1, () => ({ nodeCount: null, edgeCount: null })), []);
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(bodyRows()[0]?.textContent).toContain('Counts not available');
    expect(bodyRows()[0]?.textContent).not.toContain('/');
  });

  it('shows a failed first read with a retry, and the rows when it works', async () => {
    const parts = pagedClient(rowsOf(3));
    let failing = true;
    const first = parts.client.listInvestigationPage;
    const client: ApiClient = { ...parts.client, listInvestigationPage: async (query, signal) => (failing ? { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } : first(query, signal)) };
    await openPage(client);
    const user = userEvent.setup();
    await screen.findByText('The investigations could not be read.');
    expect(screen.queryByRole('table')).toBeNull();
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('link', { name: 'Case 1' });
    expect(screen.queryByText('The investigations could not be read.')).toBeNull();
  });

  it('keeps the rows when Show more fails and offers the retry, which reads the same page', async () => {
    const parts = pagedClient(rowsOf(60));
    let more = 0;
    const read = parts.client.listInvestigationPage;
    const client: ApiClient = { ...parts.client, listInvestigationPage: async (query, signal) => (query.cursor !== undefined && ++more === 1 ? { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } : read(query, signal)) };
    await openPage(client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await screen.findByText('The next investigations could not be read.');
    expect(bodyRows()).toHaveLength(25);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(bodyRows()).toHaveLength(50));
  });

  it('says there are no investigations and links to Home when there are none', async () => {
    const { client } = pagedClient([]);
    await openPage(client);
    expect(await screen.findByText(/No investigations yet\. Open one from Home\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to Home' }).getAttribute('href')).toBe('/');
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('marks the table busy while the first page is read, and sends one request for two presses of Show more', async () => {
    const parts = pagedClient(rowsOf(60));
    let release: () => void = () => undefined;
    const read = parts.client.listInvestigationPage;
    let slow = false;
    let moreAsked = 0;
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => {
        if (slow && query.cursor !== undefined) {
          moreAsked += 1;
          await new Promise<void>((resolve) => (release = resolve));
        }
        return read(query, signal);
      },
    };
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    slow = true;
    const more = screen.getByRole('button', { name: 'Show more' });
    await act(async () => {
      more.click();
      more.click();
    });
    expect(moreAsked).toBe(1);
    await act(async () => release());
    await waitFor(() => expect(bodyRows()).toHaveLength(50));
  });

  it('reads no source for the rows themselves: only the list and, after the rows are drawn, the labels', async () => {
    const { client, recorded } = pagedClient(rowsOf(4));
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(recorded.pages.every((query) => query.cursor === undefined)).toBe(true);
  });
});

describe('the Investigations page: the starting-entity labels', () => {
  it('reads the labels with one call for each source of the page, after the rows are drawn, and shows each', async () => {
    const { client, recorded } = pagedClient(rowsOf(4));
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    await waitFor(() => expect(bodyRows()[0]?.textContent).toContain('Label E-1'));
    expect(recorded.readRefs.slice().sort((a, b) => a.sourceId.localeCompare(b.sourceId))).toEqual([
      { sourceId: 'source-a', refs: 2 },
      { sourceId: 'source-b', refs: 2 },
    ]);
  });

  it('shows the masked label the server gives, and the stored reference is not shown as a label', async () => {
    const parts = pagedClient(rowsOf(1));
    const client: ApiClient = { ...parts.client, readRefs: async (request) => ({ ok: true, value: { nodes: request.entities.map((ref) => ({ ref, display: { title: 'J••• L•••', type: ref.entityType }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } })), edges: [], missing: { entities: [], edges: [] } } }) };
    await openPage(client);
    await waitFor(() => expect(bodyRows()[0]?.textContent).toContain('J••• L•••'));
    expect(bodyRows()[0]?.textContent).not.toContain('E-1');
  });

  it('keeps the entity type name when a reference is not found, a read fails, or the source is busy or rate limited', async () => {
    for (const failure of [{ code: 'SOURCE_UNAVAILABLE', message: 'busy', retryable: true, traceId: 't' }, { code: 'RATE_LIMITED', message: 'slow down', retryable: true, traceId: 't' }, { code: 'NETWORK_UNAVAILABLE' }] as const) {
      const parts = pagedClient(rowsOf(1));
      const client: ApiClient = { ...parts.client, readRefs: async () => ({ ok: false, failure }) };
      const view = await openPage(client);
      await screen.findByRole('link', { name: 'Case 1' });
      await waitFor(() => expect(parts.recorded.pages.length).toBeGreaterThan(0));
      expect(bodyRows()[0]?.textContent?.toLowerCase()).toContain('kind-a');
      view.unmount();
    }
    const missing = pagedClient(rowsOf(1), [], { readRefs: async () => ({ ok: true, value: { nodes: [], edges: [], missing: { entities: [], edges: [] } } }) });
    await openPage(missing.client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(bodyRows()[0]?.textContent?.toLowerCase()).toContain('kind-a');
    expect(bodyRows()[0]?.textContent).not.toContain('Label');
  });

  it('makes no read for a row with a source that is removed or re-pointed, and reads only the new rows after Show more', async () => {
    const rows = rowsOf(30, (index) => (index === 0 ? { sourceState: 'removed' as const } : index === 1 ? { sourceState: 'repointed' as const } : {}));
    const { client, recorded } = pagedClient(rows);
    await openPage(client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await waitFor(() => expect(recorded.readRefs.length).toBeGreaterThan(0));
    expect(recorded.readRefs.reduce((sum, call) => sum + call.refs, 0)).toBe(23);
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(bodyRows()).toHaveLength(30));
    await waitFor(() => expect(recorded.readRefs.reduce((sum, call) => sum + call.refs, 0)).toBe(28));
  });

  it('shows the pill "Source re-pointed" or "Source removed" next to the title of a row whose source changed, in the accessible name of its row, and no pill for the others', async () => {
    const rows = rowsOf(4, (index) => (index === 0 ? { sourceState: 'removed' as const } : index === 1 ? { sourceState: 'repointed' as const } : {}));
    const { client, recorded } = pagedClient(rows);
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    const pillsOf = (row: HTMLElement | undefined): (string | null)[] => [...(row?.querySelectorAll('.badge') ?? [])].map((badge) => badge.textContent);
    expect(pillsOf(bodyRows()[0])).toEqual(['Source removed']);
    expect(pillsOf(bodyRows()[1])).toEqual(['Source re-pointed']);
    expect(pillsOf(bodyRows()[2])).toEqual([]);
    expect(screen.getByText('Source removed').classList.contains('badge-caution')).toBe(true);
    expect(screen.getByText('Source re-pointed').classList.contains('badge-caution')).toBe(true);
    expect(screen.getByRole('row', { name: /Case 1.*Source removed/ })).toBeTruthy();
    expect(screen.getByRole('row', { name: /Case 2.*Source re-pointed/ })).toBeTruthy();
    await waitFor(() => expect(recorded.readRefs.length).toBeGreaterThan(0));
    expect(recorded.readRefs.reduce((sum, call) => sum + call.refs, 0)).toBe(2);
    expect(screen.getByRole('link', { name: 'Case 1' }).getAttribute('href')).toMatch(/^\/explore\//);
    expect(within(bodyRows()[0] as HTMLElement).getByRole('link', { name: 'Case 1' })).toBeTruthy();
    expect(screen.getAllByText('Source removed')).toHaveLength(1);
    expect(screen.queryByText('Source no longer available as it was')).toBeNull();
  });

  it('asks a source that refuses the labels once for each list, though each refusal sets off a new read of the record', async () => {
    const tags = { allowanceTag: 'a'.repeat(43), sourceTag: 's'.repeat(43) };
    const person = me({ identityMode: 'user_based', edition: 'enterprise', sources: ['source-a', 'source-b'].map((sourceId) => ({ sourceId, viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true, ...tags })) });
    const state = createClientState();
    const asked: string[] = [];
    const parts = pagedClient(rowsOf(2, () => tags as Partial<InvestigationListItem>), [], {
      getMe: async () => ({ ok: true, value: person }),
      readRefs: async ({ sourceId }) => {
        asked.push(sourceId);
        // answers after a few, so that a loop ends and is counted
        if (asked.length > 6) return { ok: true, value: { nodes: [], edges: [], missing: { entities: [], edges: [] } } };
        recheckSource(state, { sourceId });
        return { ok: false, failure: { code: 'SOURCE_UNAVAILABLE' } } as never;
      },
    });
    renderApp('/investigations', parts.client, state);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    const first = asked.length;
    expect(first).toBe(new Set(asked).size);
    await user.type(screen.getByLabelText('Title or referral'), 'case{Enter}');
    await waitFor(() => expect(asked.length).toBeGreaterThan(first));
  });

  it('drops a label answer that comes after the filters changed and asks again when the row is shown again', async () => {
    const parts = pagedClient(rowsOf(2));
    const releases: (() => void)[] = [];
    let held = true;
    const read = parts.client.readRefs;
    const client: ApiClient = {
      ...parts.client,
      readRefs: async (request, signal) => {
        if (held) await new Promise<void>((resolve) => releases.push(resolve));
        return read(request, signal);
      },
    };
    await openPage(client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await user.type(screen.getByLabelText('Title or referral'), 'case 2{Enter}');
    await waitFor(() => expect(bodyRows()).toHaveLength(1));
    held = false;
    await act(async () => releases.forEach((release) => release()));
    await user.clear(screen.getByLabelText('Title or referral'));
    await user.type(screen.getByLabelText('Title or referral'), 'case{Enter}');
    await waitFor(() => expect(bodyRows()).toHaveLength(2));
    await waitFor(() => expect(bodyRows()[0]?.textContent).toContain('Label E-1'));
    expect(parts.recorded.readRefs.length).toBeGreaterThan(1);
  });

  it('gives a row that is in both lists its label when the old answer comes after the new list', async () => {
    const parts = pagedClient(rowsOf(2));
    const releases: (() => void)[] = [];
    let held = true;
    const read = parts.client.readRefs;
    const client: ApiClient = {
      ...parts.client,
      readRefs: async (request, signal) => {
        if (held) await new Promise<void>((resolve) => releases.push(resolve));
        return read(request, signal);
      },
    };
    await openPage(client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await user.type(screen.getByLabelText('Title or referral'), 'case 1{Enter}');
    await waitFor(() => expect(bodyRows()).toHaveLength(1));
    held = false;
    await act(async () => releases.forEach((release) => release()));
    await waitFor(() => expect(bodyRows()[0]?.textContent).toContain('Label E-1'));
  });

  it('moves no focus and announces nothing as the labels arrive', async () => {
    const { client } = pagedClient(rowsOf(4));
    await openPage(client);
    const link = await screen.findByRole('link', { name: 'Case 2' });
    link.focus();
    await waitFor(() => expect(bodyRows()[0]?.textContent).toContain('Label E-1'));
    expect(document.activeElement).toBe(link);
    expect(document.querySelector('.investigations-entity-label[aria-live], .investigations-entity [role="status"]')).toBeNull();
    expect(status()).toBe('Showing 4 of 4');
  });
});

describe('the Investigations page: the filters', () => {
  it('offers Open by default with Closed and Archived, All sources with the configured sources, and a text box', async () => {
    const { client } = pagedClient(rowsOf(3));
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(within(screen.getByRole('combobox', { name: 'Status' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['Open', 'Closed', 'Archived']);
    expect(within(screen.getByRole('combobox', { name: 'Source' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['All sources', 'Source source-a', 'Source source-b']);
    expect(screen.getByLabelText('Title or referral')).toBeTruthy();
    expect(screen.getByText('Archived investigations are hidden. Investigations you delete now stay restorable for 30 days.')).toBeTruthy();
  });

  it('finds a case reference fragment, drops the cursor, follows the exact count and keeps the filters in the address', async () => {
    const rows = rowsOf(60, (index) => (index === 41 ? { caseRef: 'REF-2026-0042' } : {}));
    const { client, recorded } = pagedClient(rows);
    const view = await openPage(client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await user.type(screen.getByLabelText('Title or referral'), '26-004');
    await waitFor(() => expect(bodyRows()).toHaveLength(1));
    expect(bodyRows()[0]?.textContent).toContain('Case 42');
    expect(status()).toBe('Showing 1 of 1');
    expect(screen.getAllByRole('tab')[0]?.textContent).toBe('Investigations (1)');
    expect(recorded.pages.at(-1)).toEqual({ status: 'open', text: '26-004' });
    expect(view.router.state.location.search).toBe('?q=26-004');
  });

  it('sends nothing for one character and says so, tied to the box', async () => {
    const { client, recorded } = pagedClient(rowsOf(3));
    await openPage(client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    const box = screen.getByLabelText('Title or referral');
    await user.type(box, 'c');
    expect(await screen.findByText('Type at least 2 characters.')).toBeTruthy();
    expect(box.getAttribute('aria-describedby')).toBe(screen.getByText('Type at least 2 characters.').id);
    const before = recorded.pages.length;
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(recorded.pages).toHaveLength(before);
    expect(recorded.pages.every((query) => query.text === undefined)).toBe(true);
  });

  it('applies the text on Enter at once, and clears it with Esc', async () => {
    const { client, recorded } = pagedClient(rowsOf(5));
    await openPage(client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    const box = screen.getByLabelText('Title or referral');
    await user.type(box, 'case 3{Enter}');
    await waitFor(() => expect(bodyRows()).toHaveLength(1));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(bodyRows()).toHaveLength(5));
    if (!(box instanceof HTMLInputElement)) throw new Error('the box is not an input');
    expect(box.value).toBe('');
    expect(recorded.pages.at(-1)).toEqual({ status: 'open' });
  });

  it('shows closed rows for Status Closed and hides the archived line, and filters by source', async () => {
    const rows = rowsOf(6, (index) => (index < 2 ? { status: 'closed' as const } : {}));
    const { client } = pagedClient(rows);
    await openPage(client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 3' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'closed');
    await waitFor(() => expect(bodyRows()).toHaveLength(2));
    expect(screen.queryByText(/Archived investigations are hidden/)).toBeNull();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'open');
    await waitFor(() => expect(bodyRows()).toHaveLength(4));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Source' }), 'source-a');
    await waitFor(() => expect(bodyRows().every((row) => row.textContent?.includes('Source source-a'))).toBe(true));
  });

  it('says no investigation matches and clears the filters', async () => {
    const { client } = pagedClient(rowsOf(3));
    await openPage(client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await user.type(screen.getByLabelText('Title or referral'), 'zzzz{Enter}');
    expect(await screen.findByText(/No investigations match these filters\./)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(bodyRows()).toHaveLength(3));
  });

  it('keeps the rows and shows the failure with a retry when a filtered read fails, and ignores an answer that comes late for earlier filters', async () => {
    const parts = pagedClient(rowsOf(5));
    const read = parts.client.listInvestigationPage;
    const slow: { release: () => void } = { release: () => undefined };
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => {
        if (query.text === 'case 1') return { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } };
        if (query.text === 'case 2') await new Promise<void>((resolve) => (slow.release = resolve));
        return read(query, signal);
      },
    };
    await openPage(client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    const box = screen.getByLabelText('Title or referral');
    await user.type(box, 'case 1{Enter}');
    await screen.findByText('The investigations could not be read.');
    expect(bodyRows()).toHaveLength(5);
    await user.clear(box);
    await user.type(box, 'case 2{Enter}');
    await user.clear(box);
    await user.type(box, 'case 4{Enter}');
    await waitFor(() => expect(bodyRows()).toHaveLength(1));
    await act(async () => slow.release());
    expect(bodyRows()[0]?.textContent).toContain('Case 4');
  });

  it('draws the filter bar as one group that can take another chip', async () => {
    const { client } = pagedClient(rowsOf(1));
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(screen.getByRole('group', { name: 'Filter investigations' })).toBeTruthy();
  });
});

describe('the Investigations page: the heading and a list that runs out of shown rows', () => {
  it('names the source in the heading with one source configured and none with several', async () => {
    const one = pagedClient(rowsOf(1), [], { getSources: async () => ({ ok: true, value: { items: [source('source-a')], nextCursor: null } }) });
    const first = await openPage(one.client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(document.querySelector('.page-heading .source-note')?.textContent).toContain('Source source-a · read-only');
    first.unmount();
    await openPage(pagedClient(rowsOf(1)).client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(document.querySelector('.page-heading .source-note')).toBeNull();
  });

  it('reads the first page again, and not an empty state, when every shown row has left while more remain', async () => {
    const { client, recorded } = pagedClient(rowsOf(30));
    await openPage(client);
    const user = userEvent.setup({ delay: null });
    await screen.findByRole('link', { name: 'Case 1' });
    for (let index = 1; index <= 25; index += 1) {
      await archiveCase(user, index);
    }
    expect(screen.queryByText(/No investigations/)).toBeNull();
    await waitFor(() => expect(recorded.pages.filter((query) => query.cursor === undefined).length).toBeGreaterThan(1));
  }, MANY_ARCHIVES_MS);

  it('shows the failure with a retry, and sends no more than one request, when the reload after the last row left fails', async () => {
    const parts = pagedClient(rowsOf(30));
    let failing = false;
    let firsts = 0;
    const read = parts.client.listInvestigationPage;
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => {
        if (query.cursor === undefined) firsts += 1;
        return failing && query.cursor === undefined ? { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } : read(query, signal);
      },
    };
    await openPage(client);
    const user = userEvent.setup({ delay: null });
    await screen.findByRole('link', { name: 'Case 1' });
    for (let index = 1; index <= 24; index += 1) {
      await archiveCase(user, index);
    }
    failing = true;
    const before = firsts;
    await user.click(screen.getByLabelText('Actions for Case 25'));
    await user.click(within(screen.getByRole('menu')).getByText('Archive'));
    await screen.findByText('The investigations could not be read.');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(firsts - before).toBe(1);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  }, MANY_ARCHIVES_MS);
});


const headers = (): (string | null)[] => screen.getAllByRole('columnheader').map((header) => header.textContent);
const ownersShown = (): (string | null | undefined)[] => bodyRows().map((row) => row.querySelectorAll('td')[4]?.textContent);

describe('the Investigations page: the owner of each row', () => {
  const owned = (count: number) => rowsOf(count, (index) => ({ owner: { name: index < 25 ? 'Avery Quinn' : 'Avery Quinn-Lee' } }));

  it('shows a signed-in person an Owner column between the last edit and the counts, on further pages too', async () => {
    const { client } = signedInClient(owned(27));
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(headers()).toEqual(['Title and referral', 'Starting entity', 'Source', 'Last edited (UTC)', 'Owner', 'Entities / relationships (loaded)', 'Actions']);
    expect(ownersShown()).toEqual(Array.from({ length: 25 }, () => 'Avery Quinn'));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(bodyRows()).toHaveLength(27));
    expect(ownersShown().slice(25)).toEqual(['Avery Quinn-Lee', 'Avery Quinn-Lee']);
  });

  it('keeps the rows and their names when another list cannot be read', async () => {
    const parts = signedInClient(owned(2));
    const client: ApiClient = { ...parts.client, listInvestigationPage: async (query, signal) => (query.status === 'closed' ? { ok: false, failure: { code: 'INTERNAL_ERROR', message: 'Something went wrong.', retryable: true, traceId: 'tr-1' } } : parts.client.listInvestigationPage(query, signal)) };
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    await userEvent.setup().selectOptions(screen.getByLabelText('Status'), 'closed');
    await screen.findByRole('button', { name: 'Try again' });
    expect(ownersShown()).toEqual(['Avery Quinn', 'Avery Quinn']);
  });

  it('has no Owner column where no one signs in', async () => {
    const { client } = pagedClient(rowsOf(2), []);
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(headers()).toEqual(['Title and referral', 'Starting entity', 'Source', 'Last edited (UTC)', 'Entities / relationships (loaded)', 'Actions']);
  });
});

const FOOTNOTE = 'A named view is a saved copy of exploration state. It never changes; restoring one copies it into your own draft. An evidence pack is a signed, point-in-time record.';
const SIGNED_IN_NOTE = 'Archived are hidden. Counts are shown only on investigations you created.';
const pill = (): string | null | undefined => document.querySelector('.page-title .page-tag')?.textContent;
const note = (): string | null | undefined => document.querySelector('.investigations-filter-note')?.textContent;
const footnote = (): string | null | undefined => document.querySelector('.investigations-list-footnote')?.textContent;
const oneOfEach = () => rowsOf(3, (index) => ({ status: (['open', 'closed', 'archived'] as const)[index] ?? 'open' }));

describe('the Investigations page of a person who signed in', () => {
  it('shows no number where a row has no counts, and zeros where there is nothing', async () => {
    const { client } = signedInClient(rowsOf(2, (index) => (index === 0 ? { nodeCount: null, edgeCount: null } : { nodeCount: 0, edgeCount: 0 })));
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(bodyRows().map((row) => row.querySelectorAll('td')[5]?.textContent)).toEqual(['Counts not available', '0 / 0']);
  });

  it('carries no edition tag by the heading', async () => {
    const { client } = signedInClient(rowsOf(1));
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(pill()).toBeUndefined();
  });

  it('says beside the filters of the open list that counts are shown only on their own investigations, and nothing for a closed or archived one', async () => {
    const { client } = signedInClient(oneOfEach());
    await openPage(client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    expect(note()).toBe(SIGNED_IN_NOTE);
    for (const [status, title] of [['closed', 'Case 2'], ['archived', 'Case 3']] as const) {
      await user.selectOptions(screen.getByLabelText('Status'), status);
      await screen.findByRole('link', { name: title });
      expect(note()).toBeUndefined();
    }
  });

  it.each([
    ['a person who signed in', signedInClient],
    ['a person on an installation with no sign-in', pagedClient],
  ] as const)('has the sentence about named views and evidence packs under the open, closed and archived lists of %s', async (_who, clientOf) => {
    const { client } = clientOf(oneOfEach());
    await openPage(client);
    const user = userEvent.setup();
    for (const [status, title] of [['open', 'Case 1'], ['closed', 'Case 2'], ['archived', 'Case 3']] as const) {
      await user.selectOptions(await screen.findByLabelText('Status'), status);
      await screen.findByRole('link', { name: title });
      expect(footnote()).toBe(FOOTNOTE);
    }
  });

  it('has no pill and the line of today where no one signs in', async () => {
    const { client } = pagedClient(rowsOf(1), []);
    await openPage(client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(pill()).toBeUndefined();
    expect(note()).toBe('Archived investigations are hidden. Investigations you delete now stay restorable for 30 days.');
  });
});

const panel = (): HTMLElement | null => document.querySelector<HTMLElement>('.investigations-nothing');
const tabLabels = (): (string | null)[] => screen.getAllByRole('tab').map((tab) => tab.textContent);
const START = 'No investigations yetStart one from Home: search for an entity or open a pattern.Go to Home';

describe('the Investigations page of a signed-in person with no investigation', () => {
  it('shows an investigator the panel in place of the filter bar, with a way to Home, the footnote and tabs that read 0', async () => {
    const { client } = signedInClient([]);
    await openPage(client);
    await waitFor(() => expect(panel()?.textContent).toBe(START));
    expect(screen.queryByRole('group', { name: 'Filter investigations' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Go to Home' }).getAttribute('href')).toBe('/');
    expect(footnote()).toBe(FOOTNOTE);
    expect(tabLabels().slice(0, 2)).toEqual(['Investigations (0)', 'Saved views (0)']);
    expect(screen.queryByText('Open one from Home.', { exact: false })).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it('keeps the filter row above the panel for an administrator', async () => {
    const { client } = signedInClient([], {}, 'administrator');
    await openPage(client);
    await waitFor(() => expect(panel()?.textContent).toBe(START));
    expect(screen.getByRole('group', { name: 'Filter investigations' })).toBeTruthy();
    expect(note()).toBe(SIGNED_IN_NOTE);
  });

  it('keeps the filter bar and the sentence of today for a person whose investigations are all elsewhere', async () => {
    const { client } = signedInClient(rowsOf(1, () => ({ status: 'closed' })));
    await openPage(client);
    await screen.findByText('No investigations yet. Open one from Home.', { exact: false });
    expect(panel()).toBeNull();
    expect(screen.getByRole('group', { name: 'Filter investigations' })).toBeTruthy();
  });

  it.each([
    ['another status', '?status=closed', 'No investigations match these filters.'],
    ['a search', '?q=nothing', 'No investigations match these filters.'],
    ['the deleted list', '?deleted=1', 'No deleted investigations.'],
  ])('reads as today for %s', async (_what, search, sentence) => {
    const { client } = signedInClient([]);
    await openPage(client, `/investigations${search}`);
    await screen.findByText(sentence, { exact: false });
    expect(panel()).toBeNull();
    expect(screen.getByRole('group', { name: 'Filter investigations' })).toBeTruthy();
  });

  it('reads as today where no one signs in', async () => {
    const { client } = pagedClient([], []);
    await openPage(client);
    await screen.findByText('No investigations yet. Open one from Home.', { exact: false });
    expect(panel()).toBeNull();
  });

  it('gives the panel the focus when it takes the place of a list that had it', async () => {
    const { client } = signedInClient([]);
    await openPage(client, '/investigations?status=closed');
    await screen.findByText('No investigations match these filters.', { exact: false });
    await userEvent.setup().selectOptions(screen.getByLabelText('Status'), 'open');
    await waitFor(() => expect(panel()).not.toBeNull());
    expect(document.activeElement).toBe(panel());
  });

  it.each(['Close', 'Archive', 'Delete'])('keeps the filter bar after %s of the last open row and focuses the sentence', async (item) => {
    const parts = signedInClient(rowsOf(1));
    await openPage(parts.client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await user.click(screen.getByLabelText('Actions for Case 1'));
    await user.click(within(screen.getByRole('menu')).getByText(item));
    if (item === 'Delete') await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete investigation' }));
    const sentence = await screen.findByText('No investigations yet.', { exact: false });
    await waitFor(() => expect(document.activeElement).toBe(sentence));
    expect(panel()).toBeNull();
    expect(screen.getByRole('group', { name: 'Filter investigations' })).toBeTruthy();
  });
});

/** A signed-in person whose record names their sources at sign-in, and afterwards what `later` answers. */
function losingGrants(role: 'administrator' | 'investigator', later: () => Promise<Awaited<ReturnType<ApiClient['getMe']>>>, rows: Parameters<typeof signedInClient>[0] = []) {
  const person = me({ identityMode: 'user_based', edition: 'enterprise' });
  const asRole = (sources: typeof person.sources) => ({ ok: true as const, value: { ...person, sources, principal: { ...person.principal, role } } });
  let reads = 0;
  const parts = signedInClient(rows, { getMe: async () => ((reads += 1) === 1 ? asRole(person.sources) : later()) }, role);
  return { ...parts, none: asRole([]), some: asRole(person.sources), reads: () => reads };
}
const title = (): string | null | undefined => panel()?.querySelector('h2')?.textContent;
const text = (): string | null | undefined => panel()?.querySelector('p')?.textContent;
const underHeading = (): string | null | undefined => document.querySelector('.page-heading .source-note')?.textContent;
const inSidebar = (): string | null | undefined => screen.getByRole('region', { name: 'Source' }).textContent;
const UNREACHABLE_FAILURE = { ok: false as const, failure: { code: 'INTERNAL_ERROR' as const, message: 'Something went wrong.', retryable: true, traceId: 'tr-9' } };

describe('the Investigations page after a person\'s last grant was removed', () => {
  it('shows neither panel while the record is read again, then the failure with Try again, which reads it again', async () => {
    let settle: (value: Awaited<ReturnType<ApiClient['getMe']>>) => void = () => undefined;
    const reads: number[] = [];
    const later = () => new Promise<Awaited<ReturnType<ApiClient['getMe']>>>((resolve) => {
      reads.push(reads.length);
      settle = resolve;
    });
    const parts = losingGrants('investigator', later);
    await openPage(parts.client);
    await waitFor(() => expect(reads.length).toBeGreaterThan(0));
    expect(panel()).toBeNull();
    expect(document.querySelector('.loading-shape')).not.toBeNull();
    expect(screen.queryByText('No investigations yet.', { exact: false })).toBeNull();
    await act(async () => settle(UNREACHABLE_FAILURE));
    await screen.findByText('The investigations could not be read.');
    expect(panel()).toBeNull();
    const before = reads.length;
    await userEvent.setup().click(within(document.querySelector<HTMLElement>('.investigations-failure') ?? document.body).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(reads.length).toBeGreaterThan(before));
    await act(async () => settle(parts.none));
    await waitFor(() => expect(title()).toBe('No source is granted to you'));
  });

  it.each([
    ['administrator', 'An investigation opens on a granted source. Grant a source (the deployment guide shows how), then start one from Home.'],
    ['investigator', 'An investigation opens on a granted source. Ask an administrator for access.'],
  ] as const)('tells an %s so, with no button, under the heading, in the sidebar and with tabs that read 0', async (role, sentence) => {
    const parts = losingGrants(role, async () => parts.none);
    await openPage(parts.client);
    await waitFor(() => expect(title()).toBe('No source is granted to you'));
    expect(text()).toBe(sentence);
    expect(panel()?.querySelector('a, button')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Filter investigations' })).toBeNull();
    expect(underHeading()).toBe('No source granted');
    expect(inSidebar()).toContain('No source granted');
    expect(tabLabels().slice(0, 2)).toEqual(['Investigations (0)', 'Saved views (0)']);
    expect(footnote()).toBe(FOOTNOTE);
    // once at sign-in and once for the list that counted nothing: the second answer asks for nothing more
    const listed = parts.recorded.pages.length;
    for (let turn = 0; turn < 5; turn += 1) await act(async () => undefined);
    expect(parts.reads()).toBe(2);
    expect(parts.recorded.pages).toHaveLength(listed);
  });

  it.each(['?status=closed', '?status=archived', '?source=source-a', '?q=nothing', '?deleted=1'])('tells so under the list %s too', async (search) => {
    const parts = losingGrants('investigator', async () => parts.none);
    await openPage(parts.client, `/investigations${search}`);
    await waitFor(() => expect(title()).toBe('No source is granted to you'));
    expect(tabLabels()[0]).toBe('Investigations (0)');
  });

  it.each([
    ['?status=closed', 'No investigations match these filters.'],
    ['?deleted=1', 'No deleted investigations.'],
  ])('reads as today under %s where the record still names a source', async (search, sentence) => {
    const parts = losingGrants('investigator', async () => parts.some);
    await openPage(parts.client, `/investigations${search}`);
    await screen.findByText(sentence, { exact: false });
    expect(panel()).toBeNull();
    expect(underHeading()).not.toBe('No source granted');
  });

  it('shows the rows a person still has, with no notice and without reading the record again', async () => {
    let again = 0;
    const parts = losingGrants('investigator', async () => {
      again += 1;
      return parts.none;
    }, rowsOf(1, () => ({ sourceState: 'removed' })));
    await openPage(parts.client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(panel()).toBeNull();
    expect(again).toBe(0);
  });

  it('shows only the list\'s failure, not the notice, when a later list cannot be read', async () => {
    const parts = losingGrants('investigator', async () => parts.none);
    let failing = false;
    const client: ApiClient = { ...parts.client, listInvestigationPage: async (query, signal) => (failing ? UNREACHABLE_FAILURE : parts.client.listInvestigationPage(query, signal)) };
    const view = await openPage(client, '/investigations?status=closed');
    await waitFor(() => expect(title()).toBe('No source is granted to you'));
    failing = true;
    await act(async () => void (await view.router.navigate('/investigations')));
    await screen.findByText('The investigations could not be read.');
    expect(panel()).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  });

  it('shows one failure when the record and then a later list cannot be read', async () => {
    const parts = losingGrants('administrator', async () => UNREACHABLE_FAILURE);
    let failing = false;
    const client: ApiClient = { ...parts.client, listInvestigationPage: async (query, signal) => (failing ? UNREACHABLE_FAILURE : parts.client.listInvestigationPage(query, signal)) };
    await openPage(client);
    await screen.findByText('The investigations could not be read.');
    failing = true;
    await userEvent.setup().selectOptions(screen.getByLabelText('Status'), 'closed');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy());
    expect(screen.getAllByText('The investigations could not be read.')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
    expect(panel()).toBeNull();
  });

  it('leaves the focus where the person has put it since they used the list', async () => {
    let settle: (value: Awaited<ReturnType<ApiClient['getMe']>>) => void = () => undefined;
    const parts = losingGrants('investigator', () => new Promise((resolve) => (settle = resolve)));
    await openPage(parts.client);
    await waitFor(() => expect(parts.reads()).toBe(2));
    const filter = screen.getByLabelText('Status');
    filter.focus();
    filter.blur();
    const outside = screen.getAllByRole('link', { name: 'Home' })[0];
    outside?.focus();
    await act(async () => settle(parts.none));
    await waitFor(() => expect(panel()).not.toBeNull());
    expect(document.activeElement).toBe(outside);
  });

  it('changes nothing with an answer that comes after the person has left the page', async () => {
    let settle: (value: Awaited<ReturnType<ApiClient['getMe']>>) => void = () => undefined;
    const parts = losingGrants('investigator', () => new Promise((resolve) => (settle = resolve)));
    const view = await openPage(parts.client);
    await waitFor(() => expect(parts.reads()).toBe(2));
    await act(async () => void (await view.router.navigate('/patterns')));
    const focused = document.activeElement;
    await act(async () => settle(parts.none));
    expect(view.router.state.location.pathname).toBe('/patterns');
    expect(screen.queryByText('No source is granted to you')).toBeNull();
    expect(document.activeElement).toBe(focused);
  });

  it('changes nothing with an answer that comes after a newer list was read', async () => {
    const waiting: ((value: Awaited<ReturnType<ApiClient['getMe']>>) => void)[] = [];
    const parts = losingGrants('administrator', () => new Promise((resolve) => void waiting.push(resolve)));
    const withRows = rowsOf(1, () => ({ status: 'closed' }));
    let reads = 0;
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => {
        const answer = await parts.client.listInvestigationPage(query, signal);
        if (!answer.ok || query.status !== 'closed') return answer;
        reads += 1;
        return { ok: true, value: { ...answer.value, items: withRows, matching: { ...answer.value.matching, value: 1 }, counts: { ...answer.value.counts, all: { value: 1, quality: 'exact', scope: 'all-investigations' } } } };
      },
    };
    await openPage(client);
    await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
    await userEvent.setup().selectOptions(screen.getByLabelText('Status'), 'closed');
    await screen.findByRole('link', { name: 'Case 1' });
    expect(reads).toBeGreaterThan(0);
    await act(async () => waiting.forEach((resolve) => resolve(parts.none)));
    expect(panel()).toBeNull();
    expect(screen.getByRole('link', { name: 'Case 1' })).toBeTruthy();
  });
});
