import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../api/client.js';
import { FOUND_NOTHING_WORDS } from '../agent-run/copy.js';
import { entityKey, leadOf, resultOf } from './leads-test-kit.js';
import { namedProfile, ok, RECORD, renderLeads, readsAll, settle, stateWith } from './leads-view-kit.js';

afterEach(cleanup);

const PARTIAL_WORDS = 'Not everything was read, so there may be more.';

const leads = (count: number) => Array.from({ length: count }, (_, index) => leadOf(index + 1, [entityKey(`e-${index + 1}`)]));

describe('the leads view', () => {
  it('draws one card per lead in rank order: the rank, the title, no type where the profile is not read, the pattern line, the sentence with its markers and the cited elements line', async () => {
    const answer = resultOf([
      leadOf(2, [entityKey('b-1'), entityKey('b-2')], { text: 'These share a device.' }),
      leadOf(1, [entityKey('a-1')], { label: 'Shared device', text: 'One element stands out.' }),
    ]);
    await renderLeads(answer, { readRefs: readsAll({ 'a-1': 'ACC-100', 'b-1': 'ACC-200' }) });
    const cards = screen.getAllByRole('article');
    expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual(['Lead 1, ACC-100', 'Lead 2, ACC-200']);
    const first = within(cards[0] as HTMLElement);
    expect(first.getByText('Pattern · Shared device').closest('.lead-heading')).toBeNull();
    expect(first.getByText('1 cited element · exact')).toBeTruthy();
    expect(first.getByRole('button', { name: 'Citation 1, ACC-100' }).textContent).toBe('[1]');
    const second = within(cards[1] as HTMLElement);
    expect(second.queryByText(/^Pattern ·/)).toBeNull();
    expect(second.getByText('2 cited elements · exact')).toBeTruthy();
    expect(second.getByRole('button', { name: 'Citation 2, ACC-200' })).toBeTruthy();
    expect(second.getByRole('button', { name: 'Citation 3, b-2' })).toBeTruthy();
    expect(screen.queryByText('type-a')).toBeNull();
  });

  it('names the type as the profile does where the profile is read', async () => {
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1')])]), { readRefs: readsAll({ 'a-1': 'ACC-100' }), profile: namedProfile() });
    const card = screen.getByRole('article', { name: 'Lead 1, ACC-100, Type A' });
    expect(within(card).getByText('Type A')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Citation 1, ACC-100, Type A' })).toBeTruthy();
    expect(screen.queryByText('type-a')).toBeNull();
  });

  it('shows a partial lead’s sentence with the route’s words that not everything was read', async () => {
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1')], { partial: true, text: `One element stands out.${' '}${PARTIAL_WORDS}` })]));
    expect(screen.getByRole('article').textContent).toContain(PARTIAL_WORDS);
  });

  it('shows the first three leads and expands the rest in place with an exact number, keeping the focus on the control', async () => {
    const { state } = await renderLeads(resultOf(leads(5)));
    const before = state.loadedGraph();
    expect(screen.getAllByRole('article')).toHaveLength(3);
    const more = screen.getByRole('button', { name: 'Show 2 more leads' });
    await userEvent.click(more);
    expect(screen.getAllByRole('article')).toHaveLength(5);
    expect(document.activeElement).toBe(more);
    expect(more.textContent).toBe('Show fewer leads');
    await userEvent.keyboard('{Enter}');
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(state.loadedGraph()).toEqual(before);
  });

  it('says one more lead in the singular', async () => {
    await renderLeads(resultOf(leads(4)));
    expect(screen.getByRole('button', { name: 'Show 1 more lead' })).toBeTruthy();
  });

  it('says that more leads were found than shown under the control, alone where nothing expands, and not at all without the route saying so', async () => {
    await renderLeads(resultOf(leads(4), { leadsNotShown: { quality: 'unknown' } }));
    expect(screen.getByText('More leads were found than are shown; how many is not known.')).toBeTruthy();
    cleanup();
    await renderLeads(resultOf(leads(2), { leadsNotShown: { quality: 'unknown' } }));
    expect(screen.queryByRole('button', { name: /more lead/ })).toBeNull();
    expect(screen.getByText('More leads were found than are shown; how many is not known.')).toBeTruthy();
    cleanup();
    await renderLeads(resultOf(leads(2)));
    expect(screen.queryByText(/how many is not known/)).toBeNull();
  });

  it('reads the add footer, and the closed footer on a closed or archived investigation', async () => {
    await renderLeads(resultOf(leads(1)));
    expect(screen.getByTestId('foot').textContent).toBe('Adding a lead puts its cited elements on the canvas. Nothing changes until you click it.');
    cleanup();
    for (const status of ['closed', 'archived'] as const) {
      await renderLeads(resultOf(leads(1)), { state: stateWith([], { ...RECORD, status, readOnly: true }) });
      expect(screen.getByTestId('foot').textContent).toBe('This investigation is closed. You can read the leads and open their elements. Nothing can be added.');
      cleanup();
    }
  });

  it('shows three placeholder cards and no half card while the route is out', async () => {
    let finish: (value: Awaited<ReturnType<ApiClient['getAgentRunResult']>>) => void = () => undefined;
    const pending = new Promise<Awaited<ReturnType<ApiClient['getAgentRunResult']>>>((done) => {
      finish = done;
    });
    const { view } = await renderLeads(() => pending);
    expect(view.container.querySelectorAll('.lead-card-loading')).toHaveLength(3);
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.getByText('Reading the leads…').getAttribute('role')).toBe('status');
    finish(ok(resultOf(leads(1))));
    await settle();
    expect(screen.getAllByRole('article')).toHaveLength(1);
  });

  it.each([
    ['could not read', { code: 'NETWORK_UNAVAILABLE' }, 'The leads could not be read', 'Nothing on the canvas changed. Try again.', true],
    ['no longer valid', { code: 'CONFLICT', details: { reason: 'record-no-longer-valid' } }, 'This result is no longer valid', 'Run it again to get leads for the investigation as it is now.', false],
    ['not found', { code: 'NOT_FOUND' }, 'This result was not found', 'Run it again to get a new result.', false],
    ['unavailable', { code: 'SOURCE_UNAVAILABLE' }, 'Leads are not available right now', 'Try again in a moment.', true],
  ])('shows the %s message in place of the cards', async (_name, failure, headline, sentence, retry) => {
    const getAgentRunResult = vi.fn(async () => ({ ok: false, failure }) as Awaited<ReturnType<ApiClient['getAgentRunResult']>>);
    await renderLeads(getAgentRunResult);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(headline);
    expect(alert.textContent).toContain(sentence);
    const button = within(alert).queryByRole('button', { name: 'Try again' });
    expect(button !== null).toBe(retry);
    if (button === null) return;
    getAgentRunResult.mockImplementation(async () => ok(resultOf(leads(1))));
    await userEvent.click(button);
    await settle();
    expect(screen.getAllByRole('article')).toHaveLength(1);
  });

  it('greys an unavailable marker and counts it; with none available the card says so, with no button and no chip', async () => {
    const readRefs = vi.fn<ApiClient['readRefs']>(async (request) => {
      const answer = await readsAll()(request);
      return answer.ok ? ok({ ...answer.value, nodes: answer.value.nodes.filter((each) => !each.ref.stableId.startsWith('gone')) }) : answer;
    });
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1'), entityKey('gone-1'), entityKey('a-2')]), leadOf(2, [entityKey('gone-2'), entityKey('gone-3'), entityKey('gone-4')])]), { readRefs });
    const [some, none] = screen.getAllByRole('article') as [HTMLElement, HTMLElement];
    expect(within(some).getByText('3 cited elements · exact · 1 not available')).toBeTruthy();
    const gone = within(some).getByRole('button', { name: 'Citation 2, not available' });
    expect(gone.className).toContain('lead-marker-gone');
    expect(none.getAttribute('aria-label')).toBe('Lead 2, Not available');
    expect(within(none).getByText('No element can be shown')).toBeTruthy();
    expect(within(none).getByText('3 cited elements · exact · none available')).toBeTruthy();
    expect(within(none).getByRole('button', { name: 'Citations 4 to 6' }).className).toContain('lead-marker-gone');
    expect(within(none).queryByRole('button', { name: 'Add to canvas' })).toBeNull();
    expect(within(none).queryByText('On canvas')).toBeNull();
  });

  it('draws a masked title as the read returned it under the mask', async () => {
    await renderLeads(resultOf([leadOf(1, [entityKey('a-1')])]), { mask: true, readRefs: readsAll({ 'a-1': 'J••• L••• (synthetic)' }), state: stateWith() });
    expect(screen.getByRole('article').getAttribute('aria-label')).toBe('Lead 1, J••• L••• (synthetic)');
  });

  it('reaches the add buttons, the markers and the show more control by Tab in reading order', async () => {
    await renderLeads(resultOf([...leads(3), leadOf(4, [entityKey('e-4')])]));
    const order: string[] = [];
    for (let step = 0; step < 7; step += 1) {
      await userEvent.tab();
      order.push(document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '');
    }
    expect(order).toEqual(['Add to canvas', 'Citation 1, e-1', 'Add to canvas', 'Citation 2, e-2', 'Add to canvas', 'Citation 3, e-3', 'Show 1 more lead']);
  });
});

describe('the found-nothing answer', () => {
  it('shows the run panel’s own words for a result with no lead, and the Checked list where it is offered', async () => {
    const { open } = await renderLeads(resultOf([]), { offered: ['leads', 'checked-list'] });
    expect(screen.getByText(FOUND_NOTHING_WORDS.headline)).toBeTruthy();
    expect(screen.getByText(FOUND_NOTHING_WORDS.sentence)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Checked list' }));
    expect(open).toHaveBeenCalledWith('checked-list');
  });

  it('keeps the sentence and draws no Checked list button where that tab is not offered', async () => {
    await renderLeads(resultOf([]), { offered: ['leads'] });
    expect(screen.getByText(FOUND_NOTHING_WORDS.sentence)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Checked list' })).toBeNull();
  });

  it('never calls the case clear or uses a word of guilt or intent', async () => {
    const { view } = await renderLeads(resultOf([]), { offered: ['leads', 'checked-list'] });
    const text = (view.container.textContent ?? '').toLowerCase();
    for (const word of [
      'clean result.',
      'no issue',
      'nothing wrong',
      'all clear',
      'is clear',
      'innocent',
      'guilty',
      'fraud',
      'suspect',
      'criminal',
      'intent',
      'nobody is involved',
      'no one is involved',
    ])
      expect(text).not.toContain(word);
    expect(text).toContain('not a clean result');
  });
});
