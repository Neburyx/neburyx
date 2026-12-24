import { act, configure, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ApiResult } from '../api/client.js';
import type { OversightOpenResponse } from '@neburyx/contracts';
import { AUTOSAVE_DELAY_MS } from '../draft/draft-sync.js';
import { createClientState } from '../state/client-state.js';
import { elementKey } from '../state/keys.js';
import { renderApp, stubFactory } from '../test-utils.js';
import { NOT_FOUND_TITLE, OPENING, TRY_AGAIN } from './messages.js';
import { MINE, oversightClient, oversightOf, reviewer, THEIRS } from './oversight-test-data.js';
import { INVESTIGATION_A, INVESTIGATION_B } from './test-data.js';

beforeAll(() => configure({ reactStrictMode: true }));
afterAll(() => configure({ reactStrictMode: false }));

const ADDRESS = `/explore/oversight/${INVESTIGATION_B}`;
const HEADLINE = 'Read-only · oversight · this open is audited';
const HIDDEN = 'Some items may be hidden by your access.';
const title = (): HTMLElement | null => screen.queryByRole('heading', { name: 'Their case', level: 1 });
const shown = async (): Promise<HTMLElement> => screen.findByRole('heading', { name: 'Their case', level: 1 });
const render = (client: Parameters<typeof renderApp>[1], path: string = ADDRESS) => {
  const state = createClientState();
  const renderer = stubFactory();
  return { ...renderApp(path, client, state, undefined, renderer.create), state, renderer };
};

describe('/explore/oversight/{id}: before the answer', () => {
  it('draws nothing of the investigation and reads nothing else of it until the oversight route answers', async () => {
    let answer: ((value: ApiResult<OversightOpenResponse>) => void) | undefined;
    const { client, asked } = oversightClient({ readOversight: () => new Promise((resolve) => (answer = resolve)) });
    render(client);
    expect(await screen.findByText(OPENING)).toBeTruthy();
    await waitFor(() => expect(answer).toBeDefined());
    expect(title()).toBeNull();
    expect(screen.queryByText(HEADLINE)).toBeNull();
    expect(asked).toEqual([]);
    await act(async () => answer?.({ ok: true, value: oversightOf(THEIRS.investigation) }));
    await shown();
  });

  it('shows the failure with Try again where the read fails, and never reads the investigation the ordinary way', async () => {
    let fails = true;
    const { client, asked } = oversightClient({
      readOversight: async () => (fails ? { ok: false, failure: { code: 'AUDIT_UNAVAILABLE', message: 'The audit log is unavailable.', retryable: true, traceId: 'tr-1' } } : { ok: true, value: oversightOf(THEIRS.investigation) }),
    });
    render(client);
    const again = await screen.findByRole('button', { name: TRY_AGAIN });
    expect(title()).toBeNull();
    expect(screen.queryByText(HEADLINE)).toBeNull();
    // with nothing to say about one's own draft, no bar is drawn under the failure
    expect(document.querySelector('.status-strip')).toBeNull();
    fails = false;
    await userEvent.click(again);
    await shown();
    expect(asked.filter((call) => call.startsWith('getInvestigation'))).toEqual([]);
  });

  it('shows the not-found state where the route finds none, as for one\'s own', async () => {
    const { client } = oversightClient({ readOversight: async () => ({ ok: false, failure: { code: 'NOT_FOUND', message: 'Not found.', retryable: false, traceId: 'tr-1' } }) });
    render(client);
    expect(await screen.findByRole('heading', { name: NOT_FOUND_TITLE })).toBeTruthy();
    expect(title()).toBeNull();
  });

  it.each(['investigator', 'viewer'] as const)('is not a page of a person of the role %s, who is asked nothing about it', async (role) => {
    const { client, asked } = oversightClient({ getMe: async () => ({ ok: true, value: reviewer(role) }) });
    render(client);
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
    expect(asked).toEqual([]);
  });
});

describe('/explore/oversight/{id}: read-only', () => {
  it.each(['open', 'closed', 'archived'] as const)('marks an %s investigation as oversight, with no access-changed banner and no save state', async (status) => {
    const { client } = oversightClient({}, oversightOf({ ...THEIRS.investigation, status }));
    render(client);
    await shown();
    expect(screen.getByText('Oversight · read-only')).toBeTruthy();
    expect(screen.getByText(HEADLINE, { selector: '.status-banner-headline' })).toBeTruthy();
    expect(screen.getByText(HIDDEN, { selector: '.status-banner-text' })).toBeTruthy();
    expect(screen.getByText('CASE-9')).toBeTruthy();
    expect(screen.queryByText('Unsaved')).toBeNull();
    expect(screen.queryByText('Your changes are not saved.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull();
  });

  it('draws the items under the reader\'s own reads', async () => {
    const { client, asked } = oversightClient();
    const { renderer } = render(client);
    await shown();
    expect(await screen.findByText('1 entity · 0 relationships · loaded · exact')).toBeTruthy();
    await waitFor(() => expect(renderer.made.at(-1)?.scenes.at(-1)?.entities).toHaveLength(1));
    expect(asked.filter((call) => call.startsWith('oversight')).length).toBeGreaterThan(0);
    expect(asked.at(-1)).toBe('getEntity C-1');
  });

  it('writes no draft after a change, and leaving asks nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { client, asked } = oversightClient();
      const { state, router } = render(client);
      await shown();
      act(() => {
        state.presentation.setLayout('grid');
        state.hide(state.investigation.getState().nodeRefs.map(elementKey));
      });
      await act(async () => vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 3));
      const leaving = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(leaving);
      expect(leaving.defaultPrevented).toBe(false);
      await act(async () => router.navigate('/investigations'));
      await act(async () => vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 3));
      expect(asked.filter((call) => call.startsWith('saveDraft'))).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is never the current investigation or one to resume, and asks the route again on every showing with nothing drawn in between', async () => {
    let held: ((value: ApiResult<OversightOpenResponse>) => void) | undefined;
    let waits = false;
    const calls: string[] = [];
    const { client } = oversightClient({
      readOversight: (id) => {
        calls.push(id);
        return waits ? new Promise((resolve) => (held = resolve)) : Promise.resolve({ ok: true, value: oversightOf(THEIRS.investigation) });
      },
    });
    const { state, router } = render(client);
    await shown();
    await act(async () => router.navigate('/investigations'));
    expect(state.investigation.getState().id).toBeNull();
    expect(state.investigation.getState().record).toBeNull();
    expect(state.holds(INVESTIGATION_B)).toBe(false);
    const before = calls.length;
    waits = true;
    await act(async () => router.navigate(-1));
    await waitFor(() => expect(calls.length).toBeGreaterThan(before));
    expect(title()).toBeNull();
    expect(screen.queryByText(HEADLINE)).toBeNull();
    await act(async () => held?.({ ok: true, value: oversightOf(THEIRS.investigation) }));
    await shown();
  });

  it('leaves the person\'s own investigation as it was: it opens the ordinary way afterwards, with its own controls', async () => {
    const { client, asked } = oversightClient();
    const { state, router } = render(client, `/explore/${INVESTIGATION_A}`);
    expect(await screen.findByRole('heading', { name: 'My own case', level: 1 })).toBeTruthy();
    await act(async () => router.navigate(ADDRESS));
    await shown();
    expect(screen.queryByRole('heading', { name: 'My own case' })).toBeNull();
    await act(async () => router.navigate(`/explore/${INVESTIGATION_A}`));
    expect(await screen.findByRole('heading', { name: 'My own case', level: 1 })).toBeTruthy();
    expect(screen.queryByText(HEADLINE)).toBeNull();
    expect(screen.queryByText('Oversight · read-only')).toBeNull();
    expect(state.investigation.getState().record?.oversight).toBeUndefined();
    expect(asked.filter((call) => call === `getInvestigation ${INVESTIGATION_B}`)).toEqual([]);
    expect(state.investigation.getState().id).toBe(MINE.investigation.id);
  });
});

describe('/explore/oversight/{id}: a source that changed', () => {
  it.each([
    ['removed', 'The source this investigation used is no longer configured.'],
    ['repointed', 'This source now points to a different database.'],
  ] as const)('shows both banners over an empty canvas for a %s source, with no Delete and no read of the source', async (sourceState, headline) => {
    const layout = { layout: 'force', nodes: [{ t: 'kind-a', id: 'C-1', pinned: false, hidden: false, groupId: null }], groups: [] };
    const answer = oversightOf({ ...THEIRS.investigation, sourceState });
    const { client, asked } = oversightClient({}, { ...answer, layout: { ...answer.layout, ...layout } });
    const { state } = render(client);
    await shown();
    expect(screen.getByText(HEADLINE, { selector: '.status-banner-headline' })).toBeTruthy();
    expect(await screen.findByText(headline, { selector: '.status-banner-headline' })).toBeTruthy();
    if (sourceState === 'removed') expect(screen.getByText('No source reads run.', { selector: '.status-banner-text' })).toBeTruthy();
    expect(screen.getByText('Oversight · read-only')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(state.investigation.getState().nodeRefs).toEqual([]);
    expect(asked.filter((call) => !call.startsWith('oversight'))).toEqual([]);
  });
});
