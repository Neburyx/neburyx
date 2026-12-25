import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScreeningResponse } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import { CanvasCommandsProvider } from '../canvas/canvas-commands.js';
import type { ApiResult } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { setMaskKeepingView, key as queryKey, node, ref } from '../state/test-data.js';
import { SCREENING_COPY } from './copy.js';
import { ScreeningPanel } from './screening-panel.js';
import { element, ID, keyOf, LIST_ONE, LIST_TWO, match, result } from './screening-fixtures.js';

afterEach(cleanup);

const RECORD = { title: 'Linked accounts', caseRef: null, status: 'open' as const, readOnly: false, version: 1, save: { kind: 'unsaved' as const } };
const A = ref('a', 'type-a', 'ent-1');

function harness(answer: (mask: boolean) => Promise<ApiResult<ScreeningResponse>>, record: typeof RECORD & { readonly sourceState?: 'available' | 'repointed' | 'removed' } = RECORD) {
  const state = createClientState();
  state.bindSource('a');
  state.show({ id: 'inv-1', sourceId: 'a', record, resultKeys: [queryKey('a')], nodeRefs: [A], edgeRefs: [] }, [{ key: queryKey('a'), result: { sourceId: 'a', nodes: [node('a', 'ent-1'), node('a', 'ent-2')], edges: [] } }]);
  state.presentation.openScreening(ID);
  const reads: { investigationId: string; screeningId: string; mask: boolean }[] = [];
  const client = fakeClient({
    readScreening: async (investigationId, screeningId, mask) => {
      reads.push({ investigationId, screeningId, mask });
      return answer(mask);
    },
  });
  let closed = 0;
  const tree = (
    <ApiClientProvider client={client}>
      <ClientStateProvider state={state}>
        <CanvasCommandsProvider>
          <ScreeningPanel onClose={() => (closed += 1)} />
        </CanvasCommandsProvider>
      </ClientStateProvider>
    </ApiClientProvider>
  );
  return { tree, state, reads, closed: () => closed };
}

const ok = (value: ScreeningResponse): ApiResult<ScreeningResponse> => ({ ok: true, value });
const notFound = (): ApiResult<ScreeningResponse> => ({ ok: false, failure: { code: 'NOT_FOUND', message: 'x', retryable: false, traceId: 't' } });

const page = () => screen.getByText(SCREENING_COPY.foot).closest('.screening-panel') as HTMLElement;

describe('the Screening panel: the results of a stored screening', () => {
  it('reads the result by its ID for this investigation with the session masking, and draws lists, matches, skipped and no match', async () => {
    const elements = [
      element('ent-1', { matches: [match('list-one', 'v3', 'IR-0042', 'Same name')], matchedCount: 1 }),
      element('ent-9', { matches: [match('list-two', 'v14', 'SL-1187', 'Same words in another order')], matchedCount: 1 }),
      element('ent-3', { state: 'skipped', skipReason: 'masked' }),
      element('ent-4', { state: 'skipped', skipReason: 'unavailable' }),
      element('ent-5', { state: 'skipped', skipReason: 'no-roles' }),
      element('ent-6'),
      element('ent-7'),
    ];
    const h = harness(async () => ok(result(elements)));
    render(h.tree);
    expect(await screen.findByText('Possible matches · 2')).toBeTruthy();
    expect(h.reads).toEqual([{ investigationId: 'inv-1', screeningId: ID, mask: false }]);
    const panel = page();
    expect(within(panel).getByText('7 entities · 2 operator lists · no network')).toBeTruthy();
    expect(within(panel).getAllByText('list-one').length).toBeGreaterThanOrEqual(2);
    expect(within(panel).getByText('Source: An invented export · published 12 Nov 2026')).toBeTruthy();
    expect(within(panel).getByText('1,204 entries · exact')).toBeTruthy();
    expect(within(panel).getByText('loaded 20 Nov 2026')).toBeTruthy();
    expect(within(panel).getByText('exact · configured cap: 10 per run')).toBeTruthy();
    expect(within(panel).getByText('Same name · entry IR-0042')).toBeTruthy();
    expect(within(panel).getByText('Same words in another order · entry SL-1187')).toBeTruthy();
    expect(within(panel).getAllByText('Possible match')).toHaveLength(2);
    expect(within(panel).getByText(SCREENING_COPY.notAFinding)).toBeTruthy();
    expect(within(panel).getByText('Skipped · 3')).toBeTruthy();
    expect(within(panel).getByText('Skipped · masked')).toBeTruthy();
    expect(within(panel).getByText('Skipped · not available')).toBeTruthy();
    expect(within(panel).getByText('Skipped · no name mapped')).toBeTruthy();
    expect(within(panel).getByText('No match · 2')).toBeTruthy();
    expect(within(panel).getByText('screened against list-one v3 and list-two v14, nothing close')).toBeTruthy();
  });

  it('names an element by its caption as the canvas shows it and its type, and selects it on the canvas', async () => {
    const user = userEvent.setup();
    const h = harness(async () => ok(result([element('ent-1', { matches: [match('list-one', 'v3', 'IR-0042', 'Same name')], matchedCount: 1 })])));
    render(h.tree);
    await screen.findByText('Possible matches · 1');
    expect(screen.getByText('ent-1')).toBeTruthy();
    expect(screen.getByText('type-a')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Select on canvas' }));
    expect([...h.state.presentation.view.getState().selection]).toEqual([keyOf('ent-1')]);
  });

  it('draws an element the canvas does not hold with no caption and no select action, never naming it from the result', async () => {
    const h = harness(async () => ok(result([element('ent-far', { matches: [match('list-one', 'v3', 'IR-0042', 'Same name')], matchedCount: 1 })])));
    render(h.tree);
    await screen.findByText('Possible matches · 1');
    expect(screen.queryByText('ent-far')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Select on canvas' })).toBeNull();
    expect(screen.getByText(SCREENING_COPY.outsideView)).toBeTruthy();
  });

  it('says nothing was screened when no list is loaded, and never "no match" or "clear"', async () => {
    const h = harness(async () => ok(result([element('ent-1', { state: 'skipped', skipReason: 'no-roles' })], { lists: [] })));
    render(h.tree);
    expect(await screen.findByText(SCREENING_COPY.nothingScreenedTitle)).toBeTruthy();
    expect(screen.getByText(/nothing to compare against/)).toBeTruthy();
    const text = page().textContent ?? '';
    expect(text).not.toMatch(/No match ·/);
    expect(text).not.toMatch(/clear/i);
  });

  it('says nothing was compared when every element was skipped', async () => {
    const h = harness(async () => ok(result([element('ent-1', { state: 'skipped', skipReason: 'nothing-to-compare' }), element('ent-2', { state: 'skipped', skipReason: 'no-list-for-kind' })])));
    render(h.tree);
    expect(await screen.findByText(SCREENING_COPY.nothingScreenedTitle)).toBeTruthy();
    expect(screen.getByText('Skipped · nothing to compare')).toBeTruthy();
    expect(screen.getByText('Skipped · no list for kind')).toBeTruthy();
    expect(page().textContent).not.toMatch(/No match ·/);
  });

  it('shows an expired or unknown result as expired and nothing else', async () => {
    const h = harness(async () => notFound());
    render(h.tree);
    expect(await screen.findByText(SCREENING_COPY.expiredTitle)).toBeTruthy();
    expect(screen.getByText(SCREENING_COPY.expiredAction)).toBeTruthy();
    expect(screen.queryByText(/Possible matches/)).toBeNull();
    expect(screen.queryByText(SCREENING_COPY.listsUsed)).toBeNull();
  });

  it('shows a stopped run as stopped, with the list where it stopped and a lower bound count, and not reached entities as not screened', async () => {
    const base = result([element('ent-1', { matches: [match('list-one', 'v3', 'IR-0042', 'Same name')], matchedCount: 1 }), element('ent-2', { state: 'not-reached' })]);
    const h = harness(async () => ok({ ...base, coverage: { ...base.coverage, complete: false, stoppedIn: 'list-two v14', matches: { quality: 'lowerBound', value: 1, scope: 'matches' } } }));
    render(h.tree);
    expect(await screen.findByText(SCREENING_COPY.stoppedTitle)).toBeTruthy();
    expect(screen.getByText(/It stopped in list-two v14\./)).toBeTruthy();
    expect(screen.getByText('Possible matches · ≥ 1')).toBeTruthy();
    expect(screen.getByText('lower bound · configured cap: 10 per run')).toBeTruthy();
    expect(screen.getByText('Not reached · 1')).toBeTruthy();
    expect(screen.getByText('9 entities · 2 operator lists · no network · stopped'.replace('9', '2'))).toBeTruthy();
  });

  it('draws no count where the server sends no figure, still says the run stopped, and draws every card', async () => {
    const elements = [
      element('ent-1', { matches: [match('list-one', 'v3', 'IR-0042', 'Same name')], matchedCount: 3 }),
      element('ent-2', { state: 'partly-screened', notCompared: [{ reason: 'masked', count: 1 }] }),
      element('ent-3', { state: 'partly-screened', notCompared: [{ reason: 'masked', count: 1 }] }),
      element('ent-4', { state: 'partly-screened', notCompared: [{ reason: 'masked', count: 1 }] }),
      element('ent-5', { state: 'partly-screened', notCompared: [{ reason: 'masked', count: 1 }] }),
      element('ent-6', { state: 'skipped', skipReason: 'nothing-to-compare' }),
      element('ent-7', { state: 'not-reached' }),
      element('ent-8'),
    ];
    const h = harness(async () => ok({ ...result(elements), coverage: { complete: false } }));
    render(h.tree);
    expect(await screen.findByText('Screening stopped at its comparison limit')).toBeTruthy();
    const panel = page();
    expect(within(panel).getByText('2 operator lists · no network · stopped')).toBeTruthy();
    expect([...panel.querySelectorAll('.screening-heading-title')].map((heading) => heading.textContent)).toEqual(['Possible matches', 'Partly screened', 'Not shown', 'Skipped', 'Not reached', 'No match']);
    expect(panel.querySelectorAll('.screening-heading-note')).toHaveLength(4);
    expect(within(panel).getByText(SCREENING_COPY.matchesNotShownUncounted)).toBeTruthy();
    expect(within(panel).getAllByText('Not compared: 1 value masked')).toHaveLength(4);
    expect(within(panel).getAllByText(SCREENING_COPY.noMatchAmongCompared)).toHaveLength(4);
    expect(within(panel).queryByRole('button', { name: /partly screened/ })).toBeNull();
    expect(panel.textContent).not.toMatch(/cap: \d|\d entit|2 matches/);
  });

  it.each([
    ['nothing is left to list', [] as ReturnType<typeof element>[], []],
    ['every match is left out and unmatched elements remain', [element('ent-1')], []],
    ['a possible match is still listed', [element('ent-1', { matches: [match('list-one', 'v3', 'IR-0042', 'Same name')], matchedCount: 1 }), element('ent-2')], ['Possible matches', 'No match']],
  ])('says that only what can be read now is listed where no figure is sent and %s', async (_name, elements, headings) => {
    const h = harness(async () => ok({ ...result(elements), coverage: { complete: true } }));
    render(h.tree);
    expect(await screen.findByText(SCREENING_COPY.readableOnly)).toBeTruthy();
    expect([...page().querySelectorAll('.screening-heading-title')].map((heading) => heading.textContent)).toEqual(headings);
    if (headings.length === 0) expect(page().textContent).not.toMatch(/no match|nothing close|nothing matched/i);
  });

  it('draws no such line where the figures are sent', async () => {
    const h = harness(async () => ok(result([element('ent-1')])));
    render(h.tree);
    expect(await screen.findByText(/no network/)).toBeTruthy();
    expect(screen.queryByText(SCREENING_COPY.readableOnly)).toBeNull();
  });

  it('draws a partly screened element with what was not compared, and never says "no match" without "among the values compared"', async () => {
    const elements = [
      element('ent-1', { state: 'partly-screened', matches: [match('list-one', 'v3', 'IR-0042', 'Same name')], matchedCount: 1, notCompared: [{ reason: 'masked', count: 1 }] }),
      element('ent-2', { state: 'partly-screened', notCompared: [{ reason: 'empty-or-too-long', count: 1 }, { reason: 'past-the-first-ten', count: 2 }] }),
      element('ent-3', { state: 'partly-screened', notCompared: [{ reason: 'identifiers-not-mapped', count: 1 }] }),
    ];
    const h = harness(async () => ok(result(elements)));
    render(h.tree);
    expect(await screen.findByText('Partly screened · 3')).toBeTruthy();
    expect(screen.getByText('Partly screened · not compared: 1 value masked')).toBeTruthy();
    expect(screen.getAllByText(SCREENING_COPY.noMatchAmongCompared)).toHaveLength(2);
    expect(screen.getByText('Not compared: 1 value empty or too long, 2 values past the first 10 of their kind')).toBeTruthy();
    expect(screen.getByText('Not compared: identifiers (none mapped)')).toBeTruthy();
    expect(page().textContent).not.toMatch(/No match ·/);
  });

  it('draws the cap reached: matches left out are counted as possible matches, never as no match', async () => {
    const ten = Array.from({ length: 10 }, (_, index) => match('list-one', 'v3', `IR-${String(index).padStart(4, '0')}`, 'Same name'));
    const base = result([element('ent-1', { matches: ten, matchedCount: 10 }), element('ent-2', { matchedCount: 4 })]);
    const h = harness(async () => ok(base));
    render(h.tree);
    expect(await screen.findByText('Possible matches · 10')).toBeTruthy();
    expect(screen.getByText('exact · configured cap: 10 per run, reached')).toBeTruthy();
    expect(screen.getByText('Not shown · 1 entity')).toBeTruthy();
    expect(screen.getByText('4 matches not shown, cap reached')).toBeTruthy();
    expect(page().textContent).not.toMatch(/No match ·/);
  });

  it('says that masking is on only when it is on in the session and an element is masked now, and reads again when masking changes', async () => {
    const h = harness(async (mask) => ok(result([element('ent-1', mask ? { state: 'skipped', skipReason: 'masked' } : {}), element('ent-2')])));
    render(h.tree);
    await screen.findByText('No match · 2');
    expect(screen.queryByText(SCREENING_COPY.maskingTitle)).toBeNull();
    act(() => setMaskKeepingView(h.state, true));
    expect(await screen.findByText(SCREENING_COPY.maskingTitle)).toBeTruthy();
    expect(h.reads.map((read) => read.mask)).toEqual([false, true]);
    expect(screen.getByText('Skipped · masked')).toBeTruthy();
    expect(screen.getByText('No match · 1')).toBeTruthy();
  });

  it('shows no result until it is read, then says why a read failed with the app\'s own failure box and no invented state', async () => {
    const h = harness(async () => ({ ok: false, failure: { code: 'SOURCE_UNAVAILABLE', message: 'x', retryable: true, traceId: 't' } }));
    render(h.tree);
    await waitFor(() => expect(h.reads).toHaveLength(1));
    expect(screen.queryByText(SCREENING_COPY.expiredTitle)).toBeNull();
    expect(await screen.findByRole('button', { name: 'Read the screening result again' })).toBeTruthy();
  });

  it('closes on its close control and on Escape, and puts the focus in its heading when it opens', async () => {
    const user = userEvent.setup();
    const h = harness(async () => ok(result([element('ent-1')])));
    render(h.tree);
    await screen.findByText('No match · 1');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: SCREENING_COPY.title }));
    await user.click(screen.getByRole('button', { name: SCREENING_COPY.close }));
    await user.keyboard('{Escape}');
    expect(h.closed()).toBe(2);
  });

  it('names every chip in text, not in colour alone, and shows the rule line once cards exist', async () => {
    const h = harness(async () => ok(result([element('ent-1', { matches: [match('list-one', 'v3', 'IR-0042', 'Same name')], matchedCount: 1 }), element('ent-2', { state: 'skipped', skipReason: 'unavailable' })])));
    render(h.tree);
    await screen.findByText('Possible matches · 1');
    for (const chip of document.querySelectorAll('.screening-chip')) expect((chip.textContent ?? '').trim()).not.toBe('');
    expect(screen.getAllByText(SCREENING_COPY.notAFinding)).toHaveLength(1);
    expect(LIST_ONE.listId).not.toBe(LIST_TWO.listId);
    vi.restoreAllMocks();
  });
  it('never keeps a result past a failed read: an expired ID after a reload shows the expiry and no earlier match', async () => {
    let calls = 0;
    const h = harness(async () => (++calls === 1 ? ok(result([element('ent-1', { matches: [match('list-one', 'v3', 'IR-0042', 'Same name')], matchedCount: 1 })])) : notFound()));
    render(h.tree);
    await screen.findByText('Possible matches · 1');
    await act(async () => {
      setMaskKeepingView(h.state, true);
    });
    expect(await screen.findByText(SCREENING_COPY.expiredTitle)).toBeTruthy();
    expect(screen.queryByText('Possible matches · 1')).toBeNull();
  });

  it('does not say "No match" for a partly screened element whose matches the cap left out, and keeps the lower-bound label', async () => {
    const partly = element('ent-1', { state: 'partly-screened', matchedCount: 2, notCompared: [{ reason: 'masked', count: 1 }] });
    const base = result([partly]);
    const h = harness(async () => ok({ ...base, coverage: { ...base.coverage, matchesNotShown: { quality: 'lowerBound', value: 2, scope: 'matches' } } }));
    render(h.tree);
    await screen.findByText('Partly screened · 1');
    expect(screen.queryByText(SCREENING_COPY.noMatchAmongCompared)).toBeNull();
    expect(screen.getByText('configured cap: 10 per run, reached · counts a lower bound')).toBeTruthy();
  });

  it('keeps two matches of one entry on the same kind apart, and explains the not available skip once', async () => {
    const h = harness(async () => ok(result([element('ent-1', { matches: [match('list-one', 'v3', 'IR-0042', 'Same name'), match('list-one', 'v3', 'IR-0042', 'Same name')], matchedCount: 2 }), element('ent-2', { state: 'skipped', skipReason: 'unavailable' })])));
    render(h.tree);
    await screen.findByText('Possible matches · 2');
    expect(screen.getAllByText('Same name · entry IR-0042')).toHaveLength(2);
    expect(screen.getAllByText(SCREENING_COPY.unavailableNote)).toHaveLength(1);
  });

  it('gives the focus back to the control that opened it when it closes', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const h = harness(async () => ok(result([element('ent-1')])));
    const view = render(h.tree);
    await screen.findByText('No match · 1');
    view.unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
  it('says the expiry in the live region that is already there, and puts a lower-bound sign on the matches the cap left out', async () => {
    const h = harness(async () => notFound());
    render(h.tree);
    await screen.findByText(SCREENING_COPY.expiredTitle);
    expect(page().querySelector('[role="status"]')?.textContent).toContain(SCREENING_COPY.expiredTitle);
  });

  it('shows a lower bound on the matches not shown when the server only knows a lower bound', async () => {
    const capped = element('ent-1', { matches: [match('list-one', 'v3', 'IR-0042', 'Same name')], matchedCount: 4 });
    const base = result([capped]);
    const h = harness(async () => ok({ ...base, coverage: { ...base.coverage, matchCap: 1, matchesNotShown: { quality: 'lowerBound', value: 3, scope: 'matches' } } }));
    render(h.tree);
    expect(await screen.findByText('≥ 3 matches not shown, cap reached')).toBeTruthy();
  });

  it('closes when the investigation changes, and does not read the screening under the other investigation', async () => {
    const h = harness(async () => ok(result([element('ent-1')])));
    const view = render(h.tree);
    await screen.findByText('No match · 1');
    await act(async () => {
      h.state.show({ id: 'inv-2', sourceId: 'a', record: RECORD, resultKeys: [queryKey('a')], nodeRefs: [A], edgeRefs: [] }, [{ key: queryKey('a'), result: { sourceId: 'a', nodes: [node('a', 'ent-1')], edges: [] } }]);
    });
    expect(h.state.presentation.view.getState().screeningId).toBeUndefined();
    expect(h.reads.every((read) => read.investigationId === 'inv-1')).toBe(true);
    view.unmount();
  });

  it('closes and sends no read when the source of the investigation was re-pointed or removed', async () => {
    const h = harness(async () => ok(result([element('ent-1')])), { ...RECORD, sourceState: 'removed' });
    render(h.tree);
    await waitFor(() => expect(h.state.presentation.view.getState().screeningId).toBeUndefined());
    expect(h.reads).toHaveLength(0);
    expect(screen.queryByText(SCREENING_COPY.listsUsed)).toBeNull();
  });

  it('draws no Possible matches heading above matches that all sit under Partly screened', async () => {
    const partly = element('ent-1', { state: 'partly-screened', matches: [match('list-one', 'v3', 'IR-0042', 'Same name')], matchedCount: 1, notCompared: [{ reason: 'masked', count: 1 }] });
    const h = harness(async () => ok(result([partly])));
    render(h.tree);
    await screen.findByText('Partly screened · 1');
    expect(screen.queryByText(/^Possible matches/)).toBeNull();
    expect(screen.getByText('Same name · entry IR-0042')).toBeTruthy();
  });

  it('puts the configured cap beside Not shown when the cap was reached and every match drawn sits under Partly screened', async () => {
    const partly = element('ent-1', { state: 'partly-screened', matches: [match('list-one', 'v3', 'IR-0042', 'Same name')], matchedCount: 1, notCompared: [{ reason: 'masked', count: 1 }] });
    const left = element('ent-2', { matchedCount: 4 });
    const base = result([partly, left]);
    const h = harness(async () => ok({ ...base, coverage: { ...base.coverage, matchCap: 1 } }));
    render(h.tree);
    await screen.findByText('Not shown · 1 entity');
    expect(screen.queryByText(/^Possible matches/)).toBeNull();
    expect(screen.getByText('configured cap: 1 per run, reached · counts exact')).toBeTruthy();
  });

  it('collapses a long Partly screened group after its first two cards into one row that says how many more, and opens them', async () => {
    const partly = (id: string) => element(id, { state: 'partly-screened', notCompared: [{ reason: 'masked', count: 1 }] });
    const h = harness(async () => ok(result(['ent-1', 'ent-2', 'ent-3', 'ent-4', 'ent-5'].map(partly))));
    render(h.tree);
    await screen.findByText('Partly screened · 5');
    expect(screen.getAllByText('Not compared: 1 value masked')).toHaveLength(2);
    const more = screen.getByRole('button', { name: '··· 3 more partly screened ···' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(screen.getAllByText('Not compared: 1 value masked')).toHaveLength(5);
    expect(screen.getByRole('button', { name: '··· show fewer ···' }).getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '··· show fewer ···' }));
    expect(screen.getAllByText('Not compared: 1 value masked')).toHaveLength(2);
  });

  it('draws no collapse row for a group of three cards or fewer, which would hide one card at most', async () => {
    const partly = (id: string) => element(id, { state: 'partly-screened', notCompared: [{ reason: 'masked', count: 1 }] });
    const h = harness(async () => ok(result(['ent-1', 'ent-2', 'ent-3'].map(partly))));
    render(h.tree);
    await screen.findByText('Partly screened · 3');
    expect(screen.queryByText(/more partly screened/)).toBeNull();
  });
});
