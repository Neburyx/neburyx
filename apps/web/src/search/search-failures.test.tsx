import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { SearchResult } from '@neburyx/contracts';
import type { ApiResult } from '../api/client.js';
import { renderApp, renderAppWithCauses } from '../test-utils.js';
import { answerOf, deferred, hit, searchKit, searchAt } from './search-test-kit.js';
import { assertNoCodes } from '../patterns/no-codes.js';

const main = () => screen.getByRole('main');
const box = () => within(main()).getByRole('searchbox', { name: 'Search text' });
const retryButton = () => within(main()).getByRole('button', { name: 'Retry' });

const ok = (value: SearchResult): ApiResult<SearchResult> => ({ ok: true, value });
const server = (code: 'QUERY_TIMEOUT' | 'NOT_FOUND' | 'SOURCE_BUSY' | 'SOURCE_UNAVAILABLE' | 'QUERY_BUDGET_EXCEEDED', details?: { readonly maxPage?: number; readonly timeoutMs?: number }): ApiResult<never> => ({
  ok: false,
  failure: { code, message: 'A fixed message.', retryable: true, traceId: 'tr-9', ...(details === undefined ? {} : { details }) },
});
const down: ApiResult<never> = { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } };

describe('a search that timed out', () => {
  it('says how long the source allows, that the graph was not changed, and offers Retry, with the earlier results and the text still on screen', async () => {
    let calls = 0;
    const kit = searchKit(['demo'], async () => (calls++ === 0 ? ok(answerOf('demo', [hit('demo', 'FIRST')])) : server('QUERY_TIMEOUT', { timeoutMs: 5000 })));
    renderApp(searchAt('demo', 'first'), kit.client);
    await screen.findByText('Title FIRST');
    const user = userEvent.setup();
    await user.clear(box());
    await user.type(box(), 'second{Enter}');
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Search timed out after 5 s')).toBeDefined();
    expect(within(alert).getByText('Your graph was not changed.')).toBeDefined();
    expect(retryButton()).toBeDefined();
    expect(screen.getByText('Title FIRST')).toBeDefined();
    expect(screen.getByText('Showing results for “first”.')).toBeDefined();
    expect(box()).toHaveProperty('value', 'second');
  });

  it('says the timeout without a number when the error does not carry one, and in seconds with a fraction when it is not whole', async () => {
    const kit = searchKit(['demo'], async () => server('QUERY_TIMEOUT'));
    const first = renderAppWithCauses(searchAt('demo', 'first'), kit.client);
    expect(await screen.findByText('Search timed out')).toBeDefined();
    const other = searchKit(['demo'], async () => server('QUERY_TIMEOUT', { timeoutMs: 2500 }));
    const second = renderAppWithCauses(searchAt('demo', 'first'), other.client);
    expect(await screen.findByText('Search timed out after 2.5 s')).toBeDefined();
    expect(first.reported).not.toHaveBeenCalled();
    expect(second.reported).not.toHaveBeenCalled();
  });

  it('has a banner controller that records what is reported to it, so the checks above can fail', async () => {
    const kit = searchKit(['demo'], async () => server('QUERY_TIMEOUT', { timeoutMs: 5000 }));
    const view = renderAppWithCauses(searchAt('demo', 'first'), kit.client);
    expect(await screen.findByText('Search timed out after 5 s')).toBeDefined();
    act(() => void view.banner.showFailure({ code: 'QUERY_TIMEOUT', message: 'x', retryable: true, traceId: 'tr-1', details: { timeoutMs: 5000 } }, { source: 'Demo source' }));
    expect(view.reported).toHaveBeenCalledTimes(1);
    expect(view.banner.view.getState().banner?.chip).toBe('Timed out');
  });

  it('repeats the same search once with the same source, text and mask when Retry is pressed, and on success replaces the notice and the results', async () => {
    let calls = 0;
    const kit = searchKit(['demo'], async () => (calls++ === 0 ? server('QUERY_TIMEOUT', { timeoutMs: 5000 }) : ok(answerOf('demo', [hit('demo', 'AC-1')]))));
    renderApp(searchAt('demo', 'AC-1'), kit.client);
    await user().click(await within(main()).findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Title AC-1')).toBeDefined();
    expect(kit.searches).toEqual([
      { sourceId: 'demo', text: 'AC-1', startsWith: true },
      { sourceId: 'demo', text: 'AC-1', startsWith: true },
    ]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });
});

function user() {
  return userEvent.setup();
}

describe('a search that failed another way', () => {
  it.each([
    ['SOURCE_BUSY', server('SOURCE_BUSY'), 'The source is busy. No read slot freed within the wait. · trace tr-9', true],
    ['SOURCE_UNAVAILABLE', server('SOURCE_UNAVAILABLE'), 'The source did not answer. Try again shortly. · trace tr-9', true],
    ['QUERY_BUDGET_EXCEEDED', server('QUERY_BUDGET_EXCEEDED', { maxPage: 10 }), 'The source allows at most 10 results at a time. · trace tr-9', false],
    ['a network failure', down, 'The server could not be reached.', true],
  ])('says %s in words, the trace ID only when the error carries one, and Retry only when it can help, and keeps the earlier results', async (_name, failure, shown, offered) => {
    let calls = 0;
    const kit = searchKit(['demo'], async () => (calls++ === 0 ? ok(answerOf('demo', [hit('demo', 'FIRST')])) : failure));
    renderApp(searchAt('demo', 'first'), kit.client);
    await screen.findByText('Title FIRST');
    await user().clear(box());
    await user().type(box(), 'second{Enter}');
    expect((await screen.findByRole('alert')).textContent).toBe(shown);
    expect(within(main()).getByText('Your graph was not changed.')).toBeDefined();
    expect(within(main()).queryByRole('button', { name: 'Retry' }) !== null).toBe(offered);
    expect(screen.getByText('Title FIRST')).toBeDefined();
  });

  it.each([
    ['index-unavailable', 'A needed index is not there, so the read was not run.'],
    ['index-failed', 'A needed index failed, so the read was not run.'],
    ['index-list-unreadable', "The source's indexes could not be listed, so the read was not run."],
    ['authentication', 'The source refused the login. Ask an administrator.'],
    ['refused', 'The source does not allow this read for the login.'],
  ] as const)('shows the sentence of an unavailable source with the reason %s and no Retry, since a retry cannot help', async (reason, message) => {
    const kit = searchKit(['demo'], async () => ({ ok: false, failure: { code: 'SOURCE_UNAVAILABLE', message, retryable: false, traceId: 'tr-9', details: { reason } } }));
    renderApp(searchAt('demo', 'AC-1'), kit.client);
    expect((await screen.findByRole('alert')).textContent).toBe(`${message} · trace tr-9`);
    expect(within(main()).getByText('Your graph was not changed.')).toBeDefined();
    expect(within(main()).queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('shows the sentence of an index that is building, with Retry', async () => {
    const message = 'A needed index is still building, so the read is slow. Try again later.';
    const kit = searchKit(['demo'], async () => ({ ok: false, failure: { code: 'SOURCE_UNAVAILABLE', message, retryable: true, traceId: 'tr-9', details: { reason: 'index-building' } } }));
    renderApp(searchAt('demo', 'AC-1'), kit.client);
    expect((await screen.findByRole('alert')).textContent).toBe(`${message} · trace tr-9`);
    expect(retryButton()).toBeDefined();
  });

  it('shows the failure of a first search with no results and the text in the box', async () => {
    const kit = searchKit(['demo'], async () => server('SOURCE_BUSY'));
    renderApp(searchAt('demo', 'AC-1'), kit.client);
    expect((await screen.findByRole('alert')).textContent).toBe('The source is busy. No read slot freed within the wait. · trace tr-9');
    expect(box()).toHaveProperty('value', 'AC-1');
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
  });
});

describe('failures and newer searches', () => {
  it('does not show the failure of an earlier search that arrives after a later search answered', async () => {
    const answers = [deferred<ApiResult<SearchResult>>(), deferred<ApiResult<SearchResult>>()];
    let index = 0;
    const kit = searchKit(['demo'], () => answers[index++]?.promise ?? Promise.reject(new Error('a third search')));
    renderApp(searchAt('demo', 'first'), kit.client);
    await waitFor(() => expect(kit.searches).toHaveLength(1));
    await user().clear(box());
    await user().type(box(), 'second{Enter}');
    await waitFor(() => expect(kit.searches).toHaveLength(2));
    await act(async () => answers[1]?.settle(ok(answerOf('demo', [hit('demo', 'SECOND')]))));
    await act(async () => answers[0]?.settle(server('SOURCE_BUSY')));
    expect(await screen.findByText('Title SECOND')).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('the notice and Retry by keyboard', () => {
  it('announces the failure, reaches Retry with the keyboard, repeats the search with Enter, and does not lose the focus', async () => {
    let calls = 0;
    const kit = searchKit(['demo'], async () => (calls++ === 0 ? server('QUERY_TIMEOUT', { timeoutMs: 5000 }) : ok(answerOf('demo', [hit('demo', 'AC-1')]))));
    renderApp(searchAt('demo', 'AC-1'), kit.client);
    expect(await screen.findByRole('alert')).toBeDefined();
    const typing = userEvent.setup();
    await typing.click(box());
    await typing.tab();
    await typing.tab();
    expect(document.activeElement).toBe(retryButton());
    await typing.keyboard('{Enter}');
    expect(await screen.findByText('Title AC-1')).toBeDefined();
    expect(document.activeElement).not.toBe(document.body);
    expect(main().contains(document.activeElement)).toBe(true);
  });
});

describe('a search of a source the server answers as not found', () => {
  it('says that the source is not configured and nothing else of it: no code, no trace ID and no Retry', async () => {
    const kit = searchKit(['demo'], async () => server('NOT_FOUND'));
    renderApp(searchAt('demo', 'first'), kit.client);
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('The source “demo” is not configured.')).toBeDefined();
    assertNoCodes(document.body.textContent);
    expect(screen.queryByText(/This was not found/)).toBeNull();
    expect(screen.queryByText(/tr-9/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });
});
