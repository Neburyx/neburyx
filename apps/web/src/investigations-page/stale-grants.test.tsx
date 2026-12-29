import { act, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { OversightListResponse } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import { testProfile } from '../dev/test-profile.js';
import { accessOfSource, tagsOfSource } from '../investigations/oversight-test-data.js';
import { me, renderApp, source } from '../test-utils.js';
import { rowsOf, signedInClient, viewsOf } from './page-fixtures.js';
import { useInvestigationList } from './use-investigation-list.js';

const bodyRows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.investigations-table tbody tr')];
const status = (): string => document.querySelector('.investigations-status')?.textContent ?? '';
const tabLabels = (): (string | null)[] => screen.getAllByRole('tab').map((tab) => tab.textContent);
const sourceOptions = (): (string | null)[] => within(within(screen.getByRole('group', { name: 'Filter investigations' })).getByLabelText('Source')).getAllByRole('option').map((option) => option.textContent);
const underHeading = (): string => document.querySelector('.page-heading .source-note')?.textContent ?? '';

const grantOf = (sourceId: string) => ({ sourceId, viewSensitive: false, maskedByPolicy: false, canReveal: false, synthetic: true, access: accessOfSource(sourceId), ...tagsOfSource(sourceId) });
const personOf = (...sourceIds: string[]) => ({ ok: true as const, value: me({ identityMode: 'user_based', edition: 'enterprise', sources: sourceIds.map(grantOf) }) });
const invalidated = { ok: false as const, failure: { code: 'CURSOR_INVALIDATED' as const, message: 'The list changed.', retryable: false, traceId: 'tr-2' } };
const unreachable = { ok: false as const, failure: { code: 'INTERNAL_ERROR' as const, message: 'Something went wrong.', retryable: true, traceId: 'tr-9' } };

describe('the Investigations page when the list says what a person may read has changed', () => {
  it('reads the person and their sources again, offers only the granted ones and lets go of a filter on a lost one', async () => {
    let granted = ['source-a', 'source-b'];
    let sourceReads = 0;
    const rows = rowsOf(60);
    const parts = signedInClient(rows);
    const client: ApiClient = {
      ...parts.client,
      getMe: async () => personOf(...granted),
      // a later read names the source anew, so that a source list read earlier cannot pass for it
      getSources: async () => ({ ok: true, value: { items: granted.map((id) => source(id, (sourceReads += 1) > 2 ? { alias: `Renamed ${id}` } : {})), nextCursor: null } }),
      listInvestigationPage: async (query, signal) => {
        if (query.cursor !== undefined) {
          granted = ['source-b'];
          return invalidated;
        }
        const answer = await parts.client.listInvestigationPage(query, signal);
        return answer.ok ? { ok: true, value: { ...answer.value, items: answer.value.items.filter((item) => granted.includes(item.sourceId)) } } : answer;
      },
    };
    const view = renderApp('/investigations?source=source-a', client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(sourceOptions()).toEqual(['All sources', 'Source source-a', 'Source source-b']);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(sourceOptions()).toEqual(['All sources', 'Renamed source-b']));
    await waitFor(() => expect(view.router.state.location.search).toBe(''));
    expect(underHeading()).toContain('Renamed source-b');
    await screen.findByRole('link', { name: 'Case 2' });
    expect(screen.queryByRole('link', { name: 'Case 1' })).toBeNull();
  });

  it('offers no source the person\'s record does not name, whatever the source list read earlier holds', async () => {
    // a list read before the grant was removed still holds a row of the other source
    const parts = signedInClient(rowsOf(2));
    renderApp('/investigations', { ...parts.client, getMe: async () => personOf('source-b') });
    await screen.findByRole('link', { name: 'Case 2' });
    expect(screen.queryByRole('link', { name: 'Case 1' })).toBeNull();
    await waitFor(() => expect(sourceOptions()).toEqual(['All sources', 'Source source-b']));
  });

  it('keeps no row, count or further page of its own list when the page read in their place fails', async () => {
    const parts = signedInClient(rowsOf(60));
    let lost = false;
    let settle: () => void = () => undefined;
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => {
        if (query.cursor !== undefined) {
          lost = true;
          return invalidated;
        }
        if (!lost) return parts.client.listInvestigationPage(query, signal);
        return new Promise((resolve) => (settle = () => resolve(unreachable)));
      },
    };
    renderApp('/investigations', client);
    await screen.findByRole('link', { name: 'Case 1' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(bodyRows()).toHaveLength(0));
    expect(tabLabels().slice(0, 2)).toEqual(['Investigations', 'Saved views']);
    await act(async () => settle());
    await screen.findByText('The investigations could not be read.');
    expect(bodyRows()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(tabLabels().slice(0, 2)).toEqual(['Investigations', 'Saved views']);
  });

  it('keeps no saved view or count when the page read in their place fails', async () => {
    const parts = signedInClient(rowsOf(1));
    const views = viewsOf(40);
    let lost = false;
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => {
        if (lost) return unreachable;
        const answer = await parts.client.listInvestigationPage(query, signal);
        return answer.ok ? { ok: true, value: { ...answer.value, counts: { ...answer.value.counts, savedViews: { count: { value: 40, quality: 'exact', scope: 'named-views' }, lastEditedAt: null } } } } : answer;
      },
      listOwnedViews: async (page) => {
        if (page.cursor !== undefined) {
          lost = true;
          return invalidated;
        }
        return lost ? unreachable : { ok: true, value: { items: views.slice(0, 25), nextCursor: '25', count: { value: 40, quality: 'exact', scope: 'named-views' } } };
      },
    };
    renderApp('/investigations?tab=views', client);
    await screen.findByRole('button', { name: /Open “View 1”/ });
    await waitFor(() => expect(tabLabels()[1]).toBe('Saved views (40)'));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show more' }));
    await screen.findByText('The saved views could not be read.');
    expect(screen.queryByRole('button', { name: /Open “View 1”/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(tabLabels()[1]).toBe('Saved views');
  });
});

describe('the other list when the saved views say what a person may read has changed', () => {
  const views = viewsOf(40);
  const pageOfViews = { ok: true as const, value: { items: views.slice(0, 25), nextCursor: '25', count: { value: 40, quality: 'exact' as const, scope: 'named-views' as const } } };

  it('keeps none of the investigations or their count, also when the page read in their place fails', async () => {
    const parts = signedInClient(rowsOf(30));
    let lost = false;
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => (lost ? unreachable : parts.client.listInvestigationPage(query, signal)),
      listOwnedViews: async (page) => {
        if (page.cursor === undefined) return lost ? unreachable : pageOfViews;
        lost = true;
        return invalidated;
      },
    };
    renderApp('/investigations', client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await user.click(screen.getByRole('tab', { name: /^Saved views/ }));
    await screen.findByRole('button', { name: /Open “View 1”/ });
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await screen.findByText('The saved views could not be read.');
    expect(tabLabels().slice(0, 2)).toEqual(['Investigations', 'Saved views']);
    await user.click(screen.getByRole('tab', { name: 'Investigations' }));
    await screen.findByText('The investigations could not be read.');
    expect(bodyRows()).toHaveLength(0);
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Investigations' }));
  });

  it('says that no source is granted when that is what both lists then come to', async () => {
    const parts = signedInClient(rowsOf(30));
    let lost = false;
    const client: ApiClient = {
      ...parts.client,
      getMe: async () => (lost ? personOf() : personOf('source-a', 'source-b')),
      listInvestigationPage: async (query, signal) => {
        const answer = await parts.client.listInvestigationPage(query, signal);
        if (!answer.ok || !lost) return answer;
        return { ok: true, value: { ...answer.value, items: [], nextCursor: null, matching: { ...answer.value.matching, value: 0 }, counts: { ...answer.value.counts, all: { value: 0, quality: 'exact', scope: 'all-investigations' }, savedViews: { count: { value: 0, quality: 'exact', scope: 'named-views' }, lastEditedAt: null } } } };
      },
      listOwnedViews: async (page) => {
        if (page.cursor === undefined) return lost ? { ok: true, value: { items: [], nextCursor: null, count: { value: 0, quality: 'exact', scope: 'named-views' } } } : pageOfViews;
        lost = true;
        return invalidated;
      },
    };
    renderApp('/investigations', client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await user.click(screen.getByRole('tab', { name: /^Saved views/ }));
    await screen.findByRole('button', { name: /Open “View 1”/ });
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(tabLabels().slice(0, 2)).toEqual(['Investigations (0)', 'Saved views (0)']));
    await user.click(screen.getByRole('tab', { name: 'Investigations (0)' }));
    await screen.findByText('No source is granted to you');
    expect(bodyRows()).toHaveLength(0);
  });
});

describe('the saved views when the investigations say what a person may read has changed', () => {
  it('keeps none of them, also when the person is on their tab by then and the read in their place fails', async () => {
    const parts = signedInClient(rowsOf(60));
    const views = viewsOf(3);
    let lost = false;
    let settle: () => void = () => undefined;
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => {
        if (query.cursor !== undefined)
          return new Promise((resolve) => {
            settle = () => {
              lost = true;
              resolve(invalidated);
            };
          });
        return lost ? unreachable : parts.client.listInvestigationPage(query, signal);
      },
      listOwnedViews: async () => (lost ? unreachable : { ok: true, value: { items: views, nextCursor: null, count: { value: 3, quality: 'exact', scope: 'named-views' } } }),
    };
    renderApp('/investigations', client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await user.click(screen.getByRole('tab', { name: /^Saved views/ }));
    await screen.findByRole('button', { name: /Open “View 1”/ });
    await act(async () => settle());
    await screen.findByText('The saved views could not be read.');
    expect(screen.queryByRole('button', { name: /Open “View 1”/ })).toBeNull();
    expect(tabLabels()[1]).toBe('Saved views');
  });
});

describe('the investigations when a tab that was left is told what a person may read has changed', () => {
  it('keeps none of them or their count, also when the read in their place fails', async () => {
    const parts = signedInClient(rowsOf(30));
    let lost = false;
    let settle: () => void = () => undefined;
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => (lost ? unreachable : parts.client.listInvestigationPage(query, signal)),
      listOwnedViews: async (page) => {
        if (page.cursor === undefined) return { ok: true, value: { items: viewsOf(40).slice(0, 25), nextCursor: '25', count: { value: 40, quality: 'exact', scope: 'named-views' } } };
        return new Promise((resolve) => {
          settle = () => {
            lost = true;
            resolve(invalidated);
          };
        });
      },
    };
    renderApp('/investigations', client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await user.click(screen.getByRole('tab', { name: /^Saved views/ }));
    await screen.findByRole('button', { name: /Open “View 1”/ });
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await user.click(screen.getByRole('tab', { name: /^Investigations/ }));
    await screen.findByRole('link', { name: 'Case 1' });
    await act(async () => settle());
    await screen.findByText('The investigations could not be read.');
    expect(bodyRows()).toHaveLength(0);
    expect(tabLabels().slice(0, 2)).toEqual(['Investigations', 'Saved views']);
  });
});

describe('the saved views when a tab that was left and come back to is told what a person may read has changed', () => {
  it('keeps none of the views read on coming back, also when the read in their place fails', async () => {
    const parts = signedInClient(rowsOf(30));
    let lost = false;
    let settle: () => void = () => undefined;
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => (lost ? unreachable : parts.client.listInvestigationPage(query, signal)),
      listOwnedViews: async (page) => {
        if (lost) return unreachable;
        if (page.cursor === undefined) return { ok: true, value: { items: viewsOf(40).slice(0, 25), nextCursor: '25', count: { value: 40, quality: 'exact', scope: 'named-views' } } };
        return new Promise((resolve) => {
          settle = () => {
            lost = true;
            resolve(invalidated);
          };
        });
      },
    };
    renderApp('/investigations', client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await user.click(screen.getByRole('tab', { name: /^Saved views/ }));
    await screen.findByRole('button', { name: /Open “View 1”/ });
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await user.click(screen.getByRole('tab', { name: /^Investigations/ }));
    await user.click(screen.getByRole('tab', { name: /^Saved views/ }));
    await screen.findByRole('button', { name: /Open “View 1”/ });
    await act(async () => settle());
    await screen.findByText('The saved views could not be read.');
    expect(screen.queryByRole('button', { name: /Open “View 1”/ })).toBeNull();
  });
});

describe('the investigations read again for news from a tab left while they showed other filters', () => {
  it('are those of the filters on screen now', async () => {
    const parts = signedInClient([...rowsOf(1), ...rowsOf(2, () => ({ status: 'closed' })).slice(1)]);
    let settle: () => void = () => undefined;
    const asked: (string | undefined)[] = [];
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => {
        asked.push(query.status);
        return parts.client.listInvestigationPage(query, signal);
      },
      listOwnedViews: async (page) => {
        if (page.cursor === undefined) return { ok: true, value: { items: viewsOf(40).slice(0, 25), nextCursor: '25', count: { value: 40, quality: 'exact', scope: 'named-views' } } };
        return new Promise((resolve) => (settle = () => resolve(invalidated)));
      },
    };
    const view = renderApp('/investigations', client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await user.click(screen.getByRole('tab', { name: /^Saved views/ }));
    await screen.findByRole('button', { name: /Open “View 1”/ });
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await user.click(screen.getByRole('tab', { name: /^Investigations/ }));
    await act(async () => void (await view.router.navigate('/investigations?status=closed')));
    await screen.findByRole('link', { name: 'Case 2' });
    asked.length = 0;
    await act(async () => settle());
    await screen.findByRole('link', { name: 'Case 2' });
    expect(asked).toEqual(['closed']);
    expect(screen.queryByRole('link', { name: 'Case 1' })).toBeNull();
  });
});

describe('a recount of the saved views that is under way when what may be read changes', () => {
  it('is let go', async () => {
    const parts = signedInClient(rowsOf(30));
    let lost = false;
    let release: () => void = () => undefined;
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => {
        if (query.cursor !== undefined) {
          lost = true;
          return invalidated;
        }
        return lost ? unreachable : parts.client.listInvestigationPage(query, signal);
      },
      listOwnedViews: async () => new Promise((resolve) => (release = () => resolve({ ok: true, value: { items: [], nextCursor: null, count: { value: 7, quality: 'exact', scope: 'named-views' } } }))),
    };
    renderApp('/investigations', client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    await user.click(screen.getByLabelText('Actions for Case 1'));
    await user.click(within(screen.getByRole('menu')).getByText('Delete'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete investigation' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Case 1' })).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await screen.findByText('The investigations could not be read.');
    await act(async () => release());
    expect(tabLabels()[1]).toBe('Saved views');
  });

  it('is asked for after a restore too, and stands on the tab', async () => {
    const parts = signedInClient(rowsOf(2, () => ({ deletedAt: '2026-11-01T10:00:00.000Z', purgeAfter: '2026-12-01T10:00:00.000Z' })));
    const client: ApiClient = { ...parts.client, listOwnedViews: async () => ({ ok: true, value: { items: [], nextCursor: null, count: { value: 7, quality: 'exact', scope: 'named-views' } } }) };
    renderApp('/investigations?deleted=1', client);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Restore Case 1' }));
    await waitFor(() => expect(tabLabels()[1]).toBe('Saved views (7)'));
  });
});

describe('a record that comes after a newer list', () => {
  it('is read again where it names no source, so that a grant given back is not shown as missing', async () => {
    const parts = signedInClient(rowsOf(1, () => ({ status: 'closed' })));
    let reads = 0;
    let settle: () => void = () => undefined;
    const client: ApiClient = {
      ...parts.client,
      getMe: async () => {
        reads += 1;
        if (reads !== 2) return personOf('source-a');
        return new Promise((resolve) => (settle = () => resolve(personOf())));
      },
      listInvestigationPage: async (query, signal) => {
        const answer = await parts.client.listInvestigationPage(query, signal);
        if (!answer.ok || query.status === 'closed') return answer;
        return { ok: true, value: { ...answer.value, counts: { ...answer.value.counts, all: { value: 0, quality: 'exact', scope: 'all-investigations' } } } };
      },
    };
    const view = renderApp('/investigations', client);
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => void (await view.router.navigate('/investigations?status=closed')));
    await screen.findByRole('link', { name: 'Case 1' });
    await act(async () => settle());
    await waitFor(() => expect(reads).toBe(3));
    await waitFor(() => expect(sourceOptions()).toEqual(['All sources', 'Source source-a']));
    expect(screen.getByRole('region', { name: 'Source' }).textContent).not.toContain('No source granted');
  });
});

describe('a record asked for before the list that came after it', () => {
  it('is told to no one, so that no source lost since is named and the filter stays', async () => {
    const parts = signedInClient(rowsOf(1, () => ({ status: 'closed', sourceId: 'source-b' })));
    let reads = 0;
    let settle: () => void = () => undefined;
    const client: ApiClient = {
      ...parts.client,
      getMe: async (signal) => {
        reads += 1;
        if (reads === 1) return personOf('source-a', 'source-b');
        if (reads > 2) return personOf('source-b');
        // answered with what held when it was asked, and late; a read that was given up is not answered at all
        return new Promise((resolve) => (settle = () => resolve(signal?.aborted === true ? { ok: false, failure: { code: 'ABORTED' } } : personOf('source-a'))));
      },
      listInvestigationPage: async (query, signal) => {
        const answer = await parts.client.listInvestigationPage(query, signal);
        if (!answer.ok || query.status === 'closed') return answer;
        return { ok: true, value: { ...answer.value, counts: { ...answer.value.counts, all: { value: 0, quality: 'exact', scope: 'all-investigations' } } } };
      },
    };
    const view = renderApp('/investigations', client);
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => void (await view.router.navigate('/investigations?status=closed&source=source-b')));
    await screen.findByRole('link', { name: 'Case 1' });
    await act(async () => settle());
    await waitFor(() => expect(sourceOptions()).toEqual(['All sources', 'Source source-b']));
    expect(view.router.state.location.search).toBe('?status=closed&source=source-b');
  });
});

/** A person whose Open list counts nothing, so their record is read again, and who has one closed investigation. */
function countingNothingOpen(record: (read: number) => Promise<ReturnType<typeof personOf>> | ReturnType<typeof personOf> | typeof unreachable, closed: () => Promise<void>): ApiClient {
  const parts = signedInClient(rowsOf(1, () => ({ status: 'closed' })));
  let reads = 0;
  return {
    ...parts.client,
    getMe: async () => record((reads += 1)),
    listInvestigationPage: async (query, signal) => {
      const answer = await parts.client.listInvestigationPage(query, signal);
      if (query.status === 'closed') await closed();
      else if (answer.ok) return { ok: true, value: { ...answer.value, counts: { ...answer.value.counts, all: { value: 0, quality: 'exact', scope: 'all-investigations' } } } };
      return answer;
    },
  };
}

describe('a record read over a contradiction that fails', () => {
  it('is read again at the next change of filters, so that the sidebar stops saying that no source is granted', async () => {
    let reads = 0;
    const client = countingNothingOpen(
      (read) => {
        reads = read;
        if (read === 2) return personOf();
        return read === 3 ? unreachable : personOf('source-a');
      },
      async () => undefined,
    );
    const view = renderApp('/investigations', client);
    await screen.findByText('No source is granted to you');
    await act(async () => void (await view.router.navigate('/investigations?status=closed')));
    await waitFor(() => expect(reads).toBe(3));
    // the row is not drawn while no record grants its source
    expect(screen.queryByRole('link', { name: 'Case 1' })).toBeNull();
    await act(async () => void (await view.router.navigate('/investigations?status=closed&q=Case')));
    await screen.findByRole('link', { name: 'Case 1' });
    await waitFor(() => expect(sourceOptions()).toEqual(['All sources', 'Source source-a']));
    expect(screen.getByRole('region', { name: 'Source' }).textContent).not.toContain('No source granted');
  });
});

describe('a record that names fewer sources than the one before, beside other people\'s work', () => {
  const theirs = (): OversightListResponse => {
    const [row] = rowsOf(1, () => ({ sourceId: 'source-b', title: 'Theirs' }));
    if (row === undefined) throw new Error('one row is made');
    const { nodeCount: _nodes, edgeCount: _edges, deletedAt: _deleted, purgeAfter: _purge, owner: _owner, save: _save, version: _version, ...shown } = row;
    return {
      items: [{ ...shown, access: 'oversight', owner: { name: 'Maya Chen' } }],
      nextCursor: null,
      retention: { deletedInvestigationsDays: 30 },
      matching: { value: 1, quality: 'exact', scope: 'investigations-matching' },
      counts: { investigations: { value: 1, quality: 'exact', scope: 'investigations' }, sources: { value: 1, quality: 'exact', scope: 'investigation-sources' }, all: { value: 0, quality: 'exact', scope: 'all-investigations' }, savedViews: { count: { value: 0, quality: 'exact', scope: 'named-views' }, lastEditedAt: null } },
    };
  };

  it('keeps no row of the list read before, also while the read in its place is on its way', async () => {
    let lists = 0;
    let reads = 0;
    let record: () => void = () => undefined;
    const parts = signedInClient([], {}, 'administrator');
    const person = async (...sourceIds: string[]) => {
      const answer = await parts.client.getMe();
      return answer.ok ? { ok: true as const, value: { ...answer.value, sources: sourceIds.map(grantOf) } } : answer;
    };
    const client: ApiClient = {
      ...parts.client,
      getMe: async () => {
        if ((reads += 1) === 1) return person('source-a', 'source-b');
        return new Promise((resolve) => (record = () => resolve(person('source-a'))));
      },
      listOversightPage: async () => ((lists += 1) === 1 ? { ok: true, value: theirs() } : new Promise(() => undefined)),
    };
    renderApp('/investigations?oversight=1', client);
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => record());
    await waitFor(() => expect(lists).toBe(2));
    expect(screen.queryByText('Theirs')).toBeNull();
    expect(screen.queryByText('Maya Chen')).toBeNull();
  });
});

describe('a record that loses the last grant', () => {
  it('has the list drop the rows, the count and the further page it holds, and read nothing for them', async () => {
    let lists = 0;
    const parts = signedInClient(rowsOf(60));
    const client: ApiClient = { ...parts.client, listInvestigationPage: (query, signal) => ((lists += 1), parts.client.listInvestigationPage(query, signal)) };
    const filters = { status: 'open' as const, sourceId: undefined, text: undefined };
    const { result } = renderHook(() => useInvestigationList(client, filters));
    await waitFor(() => expect(result.current.state.items).toHaveLength(25));
    act(() => result.current.dropRows());
    expect(result.current.state).toMatchObject({ items: [], matching: undefined, nextCursor: null, loading: false });
    expect(lists).toBe(1);
  });

  it('has a first page that is on its way asked for again, so that the one read before is not listed', async () => {
    const answers: (() => void)[] = [];
    const parts = signedInClient(rowsOf(1));
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => {
        const answer = await parts.client.listInvestigationPage(query, signal);
        return new Promise((resolve) => answers.push(() => resolve(answer)));
      },
    };
    const filters = { status: 'open' as const, sourceId: undefined, text: undefined };
    const { result } = renderHook(() => useInvestigationList(client, filters));
    await waitFor(() => expect(answers).toHaveLength(1));
    act(() => result.current.dropRows());
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[0]?.());
    expect(result.current.state.items).toBeUndefined();
  });

  it('has the page give up the list it is reading when the record says so, and ask for it again', async () => {
    let reads = 0;
    const signals: (AbortSignal | undefined)[] = [];
    const parts = signedInClient(rowsOf(1));
    const client: ApiClient = {
      ...parts.client,
      getMe: async () => {
        reads += 1;
        if (reads === 1) return personOf('source-a');
        // the read that checks the grants is still on its way when other filters are asked for, so it is given up and asked again
        return reads === 2 ? new Promise(() => undefined) : personOf();
      },
      listInvestigationPage: async (query, signal) => {
        signals.push(signal);
        const answer = await parts.client.listInvestigationPage(query, signal);
        if (query.status === 'closed') return new Promise(() => undefined);
        return answer.ok ? { ok: true, value: { ...answer.value, counts: { ...answer.value.counts, all: { value: 0, quality: 'exact', scope: 'all-investigations' } } } } : answer;
      },
    };
    const view = renderApp('/investigations', client);
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => void (await view.router.navigate('/investigations?status=closed')));
    await waitFor(() => expect(signals).toHaveLength(3));
    expect(signals[1]?.aborted).toBe(true);
  });

  it('leaves the failure and the way to try again where the read asked for with the record had failed', async () => {
    let reads = 0;
    let record: () => void = () => undefined;
    let lost = false;
    const parts = signedInClient(rowsOf(60));
    const client: ApiClient = {
      ...parts.client,
      getMe: async () => ((reads += 1) === 1 ? personOf('source-a', 'source-b') : new Promise((resolve) => (record = () => resolve(personOf())))),
      listInvestigationPage: async (query, signal) => {
        if (query.cursor !== undefined) {
          lost = true;
          return invalidated;
        }
        return lost ? unreachable : parts.client.listInvestigationPage(query, signal);
      },
    };
    renderApp('/investigations', client);
    await screen.findByRole('link', { name: 'Case 1' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show more' }));
    await screen.findByText('The investigations could not be read.');
    await act(async () => record());
    expect(screen.getByText('The investigations could not be read.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('has the list read again once a grant is given back', async () => {
    let granted = ['source-a'];
    let lists = 0;
    const parts = signedInClient(rowsOf(1));
    const client: ApiClient = {
      ...parts.client,
      getMe: async () => personOf(...granted),
      getSources: async () => ({ ok: true, value: { items: granted.map((id) => source(id)), nextCursor: null } }),
      listInvestigationPage: async (query, signal) => {
        lists += 1;
        const answer = await parts.client.listInvestigationPage(query, signal);
        return answer.ok ? { ok: true, value: { ...answer.value, items: [], counts: { ...answer.value.counts, all: { value: 0, quality: 'exact', scope: 'all-investigations' } } } } : answer;
      },
    };
    const view = renderApp('/investigations', client);
    await waitFor(() => expect(sourceOptions()).toEqual(['All sources', 'Source source-a']));
    granted = [];
    await act(async () => void (await view.router.navigate('/investigations?status=closed')));
    await screen.findByText('No source is granted to you');
    granted = ['source-b'];
    const before = lists;
    await act(async () => void (await view.router.navigate('/investigations?status=archived')));
    await waitFor(() => expect(sourceOptions()).toEqual(['All sources', 'Source source-b']));
    await waitFor(() => expect(lists).toBe(before + 2));
  });
});

describe('what was read for the rows of a source whose grant was lost and given back', () => {
  const rowOf = (title: string): string => screen.getByRole('link', { name: title }).closest('tr')?.textContent ?? '';

  it.each(['had been answered', 'was still on its way'])('is read anew where it %s when the grant went', async (when) => {
    let granted = ['source-a', 'source-b'];
    let reads = 0;
    let profiles = 0;
    const late: (() => void)[] = [];
    const fresh: (() => void)[] = [];
    // an answer of the source: at once, or when the test lets it go
    const answered = <T,>(value: T, first: boolean): Promise<T> => (first && when === 'had been answered' ? Promise.resolve(value) : new Promise((resolve) => (first ? late : fresh).push(() => resolve(value))));
    const rows = rowsOf(60);
    const parts = signedInClient(rows);
    const client: ApiClient = {
      ...parts.client,
      getMe: async () => personOf(...granted),
      getSources: async () => ({ ok: true, value: { items: granted.map((id) => source(id)), nextCursor: null } }),
      getProfile: async (sourceId) => {
        const base = testProfile(sourceId);
        if (sourceId !== 'source-b') return { ok: true, value: base };
        const first = (profiles += 1) === 1;
        return answered({ ok: true as const, value: { ...base, entityTypes: base.entityTypes.map((entry) => ({ ...entry, displayName: first ? 'Old type' : 'New type' })) } }, first);
      },
      readRefs: async (request, signal) => {
        const answer = await parts.client.readRefs(request, signal);
        if (request.sourceId !== 'source-b' || !answer.ok) return answer;
        const first = (reads += 1) === 1;
        return answered({ ...answer, value: { ...answer.value, nodes: answer.value.nodes.map((node) => ({ ...node, display: { ...node.display, title: first ? 'Old label' : 'New label' } })) } }, first);
      },
      listInvestigationPage: async (query, signal) => {
        if (query.cursor !== undefined) {
          granted = granted.length === 2 ? ['source-a'] : ['source-a', 'source-b'];
          return invalidated;
        }
        const answer = await parts.client.listInvestigationPage(query, signal);
        return answer.ok ? { ok: true, value: { ...answer.value, items: answer.value.items.filter((item) => granted.includes(item.sourceId)) } } : answer;
      },
    };
    const user = userEvent.setup();
    renderApp('/investigations', client);
    await screen.findByRole('link', { name: 'Case 2' });
    if (when === 'had been answered') await waitFor(() => expect(rowOf('Case 2')).toContain('Old label'));
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Case 2' })).toBeNull());
    await screen.findByRole('link', { name: 'Case 3' });
    await waitFor(() => expect(sourceOptions()).toEqual(['All sources', 'Source source-a']));
    await act(async () => late.forEach((answer) => answer()));
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await screen.findByRole('link', { name: 'Case 2' });
    // nothing of the source has been answered since the grant came back
    await waitFor(() => expect(fresh).toHaveLength(2));
    expect(rowOf('Case 2')).not.toContain('Old label');
    expect(rowOf('Case 2')).not.toContain('Old type');
    await act(async () => fresh.forEach((answer) => answer()));
    await waitFor(() => expect(rowOf('Case 2')).toContain('New label'));
    await waitFor(() => expect(rowOf('Case 2')).toContain('New type'));
    expect(document.body.textContent).not.toContain('Old label');
    expect(document.body.textContent).not.toContain('Old type');
  });
});

describe('a record that names no source, confirmed, beside work listed before', () => {
  it('leaves no row or count of that list, also when the read in its place fails', async () => {
    let granted: string[] = ['source-a'];
    let rows: () => void = () => undefined;
    let lists = 0;
    let reads = 0;
    const parts = signedInClient(rowsOf(1, () => ({ status: 'closed' })));
    const client: ApiClient = {
      ...parts.client,
      // the page itself is shown to a person who holds a grant when they arrive
      getMe: async () => personOf(...((reads += 1) === 1 ? ['source-a'] : granted)),
      listInvestigationPage: async (query, signal) => {
        const answer = await parts.client.listInvestigationPage(query, signal);
        if (query.status !== 'closed') return answer.ok ? { ok: true, value: { ...answer.value, counts: { ...answer.value.counts, all: { value: 0, quality: 'exact', scope: 'all-investigations' } } } } : answer;
        if ((lists += 1) > 1) return unreachable;
        // read while the grant still held, and delivered after it was removed
        return new Promise((resolve) => (rows = () => resolve(answer)));
      },
    };
    granted = [];
    const view = renderApp('/investigations', client);
    await screen.findByText('No source is granted to you');
    await act(async () => void (await view.router.navigate('/investigations?status=closed')));
    await act(async () => rows());
    await screen.findByText('The investigations could not be read.');
    expect(screen.queryByRole('link', { name: 'Case 1' })).toBeNull();
    expect(bodyRows()).toHaveLength(0);
  });
});

describe('a record that names no source and a list that says otherwise', () => {
  const sidebar = (): string | null => screen.getByRole('region', { name: 'Source' }).textContent;

  it('is not told where it comes while the next list is being read', async () => {
    let record: () => void = () => undefined;
    let rows: () => void = () => undefined;
    let reads = 0;
    const client = countingNothingOpen(
      (read) => {
        reads = read;
        if (read !== 2) return personOf('source-a');
        return new Promise((resolve) => (record = () => resolve(personOf())));
      },
      () => new Promise((resolve) => (rows = resolve)),
    );
    const view = renderApp('/investigations', client);
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => void (await view.router.navigate('/investigations?status=closed')));
    await act(async () => record());
    await act(async () => rows());
    await screen.findByRole('link', { name: 'Case 1' });
    await waitFor(() => expect(sourceOptions()).toEqual(['All sources', 'Source source-a']));
    expect(sidebar()).not.toContain('No source granted');
  });

  it('is read again where the list comes after it and shows work', async () => {
    let granted: string[] = ['source-a'];
    let reads = 0;
    const client = countingNothingOpen(
      (read) => {
        reads = read;
        return personOf(...(read === 1 ? ['source-a'] : granted));
      },
      async () => void (granted = ['source-a']),
    );
    granted = [];
    const view = renderApp('/investigations', client);
    await screen.findByText('No source is granted to you');
    await act(async () => void (await view.router.navigate('/investigations?status=closed')));
    await screen.findByRole('link', { name: 'Case 1' });
    await waitFor(() => expect(sidebar()).not.toContain('No source granted'));
    expect(reads).toBe(3);
  });
});

describe('a record that still names a source lost since, on its way when the next list is asked for', () => {
  it('is given up before it can name that source or drop the filter', async () => {
    const parts = signedInClient(rowsOf(1, () => ({ status: 'closed', sourceId: 'source-b' })));
    let reads = 0;
    let record: () => void = () => undefined;
    let rows: () => void = () => undefined;
    let given: AbortSignal | undefined;
    const client: ApiClient = {
      ...parts.client,
      getMe: async (signal) => {
        reads += 1;
        if (reads === 1) return personOf('source-a', 'source-b');
        if (reads > 2) return personOf('source-b');
        given = signal;
        return new Promise((resolve) => (record = () => resolve(signal?.aborted === true ? { ok: false, failure: { code: 'ABORTED' } } : personOf('source-a'))));
      },
      listInvestigationPage: async (query, signal) => {
        const answer = await parts.client.listInvestigationPage(query, signal);
        if (query.status === 'closed') return new Promise((resolve) => (rows = () => resolve(answer)));
        return answer.ok ? { ok: true, value: { ...answer.value, counts: { ...answer.value.counts, all: { value: 0, quality: 'exact', scope: 'all-investigations' } } } } : answer;
      },
    };
    const view = renderApp('/investigations', client);
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => void (await view.router.navigate('/investigations?status=closed&source=source-b')));
    await waitFor(() => expect(given?.aborted).toBe(true));
    await act(async () => record());
    await act(async () => rows());
    await screen.findByRole('link', { name: 'Case 1' });
    await waitFor(() => expect(sourceOptions()).toEqual(['All sources', 'Source source-b']));
    expect(underHeading()).toContain('Source source-b');
    expect(view.router.state.location.search).toBe('?status=closed&source=source-b');
  });
});

describe('the count on the Saved views tab', () => {
  it('is the latest the server gave, to either list', async () => {
    const parts = signedInClient(rowsOf(1));
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => {
        const answer = await parts.client.listInvestigationPage(query, signal);
        return answer.ok ? { ok: true, value: { ...answer.value, counts: { ...answer.value.counts, savedViews: { count: { value: 3, quality: 'exact', scope: 'named-views' }, lastEditedAt: null } } } } : answer;
      },
      listOwnedViews: async () => ({ ok: true, value: { items: [], nextCursor: null, count: { value: 0, quality: 'exact', scope: 'named-views' } } }),
    };
    renderApp('/investigations', client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(tabLabels()[1]).toBe('Saved views (3)');
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Saved views (3)' }));
    await waitFor(() => expect(tabLabels()[1]).toBe('Saved views (0)'));
  });

  it('is read again after an investigation is deleted, since its views went with it', async () => {
    const parts = signedInClient(rowsOf(2));
    let count = 5;
    const client: ApiClient = {
      ...parts.client,
      listInvestigationPage: async (query, signal) => {
        const answer = await parts.client.listInvestigationPage(query, signal);
        return answer.ok ? { ok: true, value: { ...answer.value, counts: { ...answer.value.counts, savedViews: { count: { value: count, quality: 'exact', scope: 'named-views' }, lastEditedAt: null } } } } : answer;
      },
      listOwnedViews: async () => ({ ok: true, value: { items: [], nextCursor: null, count: { value: count, quality: 'exact', scope: 'named-views' } } }),
      deleteInvestigation: async (id, version) => {
        count = 2;
        return parts.client.deleteInvestigation(id, version);
      },
    };
    renderApp('/investigations', client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    expect(tabLabels()[1]).toBe('Saved views (5)');
    await user.click(screen.getByLabelText('Actions for Case 1'));
    await user.click(within(screen.getByRole('menu')).getByText('Delete'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete investigation' }));
    await waitFor(() => expect(tabLabels()[1]).toBe('Saved views (2)'));
    expect(status()).toContain('Investigation deleted');
  });
});

describe('a recount of the saved views that is answered late', () => {
  it('does not stand in front of a later one', async () => {
    const parts = signedInClient(rowsOf(3));
    const counted = (value: number) => ({ ok: true as const, value: { items: [], nextCursor: null, count: { value, quality: 'exact' as const, scope: 'named-views' as const } } });
    const recounts: ((value: number) => void)[] = [];
    const client: ApiClient = { ...parts.client, listOwnedViews: async () => new Promise((resolve) => void recounts.push((value) => resolve(counted(value)))) };
    renderApp('/investigations', client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    for (const name of ['Case 1', 'Case 2']) {
      await user.click(screen.getByLabelText(`Actions for ${name}`));
      await user.click(within(screen.getByRole('menu')).getByText('Delete'));
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete investigation' }));
      await waitFor(() => expect(screen.queryByRole('link', { name })).toBeNull());
    }
    await waitFor(() => expect(recounts).toHaveLength(2));
    await act(async () => recounts[1]?.(2));
    await act(async () => recounts[0]?.(5));
    expect(tabLabels()[1]).toBe('Saved views (2)');
  });
});

describe('the status line after the last grant was removed', () => {
  it('names no investigation left by the page before', async () => {
    const parts = signedInClient([]);
    let reads = 0;
    const client: ApiClient = { ...parts.client, getMe: async () => ((reads += 1) === 1 ? personOf('source-a') : personOf()) };
    const view = renderApp('/patterns', client);
    await waitFor(() => expect(reads).toBe(1));
    await act(async () => void (await view.router.navigate('/investigations', { state: { notice: '“Alder” was deleted.' } })));
    await screen.findByText('No source is granted to you');
    expect(status()).toBe('');
  });
});
