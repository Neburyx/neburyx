import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ApiClient } from '../api/client.js';
import { me, renderApp, source } from '../test-utils.js';
import { rowsOf, signedInClient, viewsOf } from './page-fixtures.js';

const bodyRows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.investigations-table tbody tr')];
const status = (): string => document.querySelector('.investigations-status')?.textContent ?? '';
const tabLabels = (): (string | null)[] => screen.getAllByRole('tab').map((tab) => tab.textContent);
const sourceOptions = (): (string | null)[] => within(within(screen.getByRole('group', { name: 'Filter investigations' })).getByLabelText('Source')).getAllByRole('option').map((option) => option.textContent);
const underHeading = (): string => document.querySelector('.page-heading .source-note')?.textContent ?? '';

const grantOf = (sourceId: string) => ({ sourceId, viewSensitive: false, maskedByPolicy: false, canReveal: false, synthetic: true });
const personOf = (...sourceIds: string[]) => ({ ok: true as const, value: me({ identityMode: 'user_based', edition: 'enterprise', sources: sourceIds.map(grantOf) }) });
const invalidated = { ok: false as const, failure: { code: 'CURSOR_INVALIDATED' as const, message: 'The list changed.', retryable: false, traceId: 'tr-2' } };
const unreachable = { ok: false as const, failure: { code: 'INTERNAL_ERROR' as const, message: 'Something went wrong.', retryable: true, traceId: 'tr-9' } };

describe('the Investigations page when the list says what a person may read has changed', () => {
  it('reads the person and their sources again, offers only the granted ones and lets go of a filter on a lost one', async () => {
    let granted = ['source-a', 'source-b'];
    const parts = signedInClient(rowsOf(60));
    const client: ApiClient = {
      ...parts.client,
      getMe: async () => personOf(...granted),
      getSources: async () => ({ ok: true, value: { items: granted.map((id) => source(id)), nextCursor: null } }),
      listInvestigationPage: async (query, signal) => {
        if (query.cursor === undefined) return parts.client.listInvestigationPage(query, signal);
        granted = ['source-b'];
        return invalidated;
      },
    };
    const view = renderApp('/investigations?source=source-a', client);
    await screen.findByRole('link', { name: 'Case 1' });
    expect(sourceOptions()).toEqual(['All sources', 'Source source-a', 'Source source-b']);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(sourceOptions()).toEqual(['All sources', 'Source source-b']));
    await waitFor(() => expect(view.router.state.location.search).toBe(''));
    expect(underHeading()).toContain('Source source-b');
  });

  it('offers no source the person\'s record does not name, whatever the source list read earlier holds', async () => {
    const parts = signedInClient(rowsOf(1));
    renderApp('/investigations', { ...parts.client, getMe: async () => personOf('source-b') });
    await screen.findByRole('link', { name: 'Case 1' });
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
