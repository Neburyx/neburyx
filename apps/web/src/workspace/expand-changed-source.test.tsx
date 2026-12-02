import type { DegreePreview, ExpandRequest, ExpandResponse, InvestigationSourceState, SourceProfile } from '@neburyx/contracts';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiFailure } from '../api/client.js';
import { createExpandStore } from '../api/expand-store.js';
import { fakeClient } from '../api/fake-client.js';
import { createPreviewStore } from '../api/preview-store.js';
import { ProfileProvider } from '../canvas/profile-context.js';
import { createProfileStore } from '../canvas/profile-store.js';
import { testProfile } from '../dev/test-profile.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { ref } from '../state/test-data.js';
import { staticProfile } from '../test-utils.js';
import { loadGraph } from './context-menu-kit.js';
import { ExpandForm } from './expand-form.js';
import { NodeCard } from './node-card.js';
import { ExpandProvider } from './expand-context.js';
import { PreviewProvider } from './preview-context.js';
import { answerExpand, answerPreview, count, inPanel, nodeOf, panelRig, previewOf, response } from './supernode-kit.js';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const LINE = 'This source changed. No source reads run.';
const card = () => within(inPanel().getByRole('region', { name: 'Node' }));
const fifteen = () => previewOf({ total: count(15, 'exact'), byNeighborType: [{ entityType: 'kind-b', count: count(15, 'exact') }] });
const more = () => response({ pages: [{ neighborType: 'kind-b', returned: 1, hasMore: true, nextCursor: 'v1.one.mac', matchingTotal: { quality: 'unknown', scope: 'x' } }] });
const RANGE = { from: '2026-11-05T00:00:00.000Z', to: '2026-11-13T00:00:00.000Z' };
const emptyWindow = () =>
  response({ window: RANGE, nodes: [], edges: [], pages: [{ neighborType: 'kind-b', returned: 0, hasMore: false, matchingTotal: { value: 0, quality: 'exact', scope: 'expand:window' }, window: { applied: 'full', notAppliedTo: [], undatedLeftOut: 0 } }] });

function changeSource(state: ClientState, sourceState: InvestigationSourceState): void {
  act(() => state.describeInvestigation({ title: 'T', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' }, sourceState, startingEntity: { entityType: 'type-a', stableId: 'n1' } }));
}

const sourceUnavailable: ApiFailure = { code: 'SOURCE_UNAVAILABLE', message: 'x', retryable: true, traceId: 't' };
const cursorInvalidated: ApiFailure = { code: 'CURSOR_INVALIDATED', message: 'x', retryable: false, traceId: 't' };
const closeButton = () => inPanel().getByRole('button', { name: 'Close Expand relationships' });

const panelLine = (): HTMLElement => {
  const lines = inPanel().getAllByText(LINE);
  const line = lines.find((one) => one.closest('[aria-label="Node"]') === null);
  if (line === undefined) throw new Error('no panel line');
  return line;
};
const cardLine = (): HTMLElement => card().getByText(LINE);

function expectOff(control: HTMLElement, line: HTMLElement): void {
  expect(control.matches(':disabled') || control.getAttribute('aria-disabled') === 'true').toBe(true);
  expect(control.getAttribute('aria-describedby')?.split(' ')).toContain(line.id);
}

async function loadedPage(reply = more()) {
  const rig = panelRig();
  await rig.open();
  await answerPreview(rig.previews[0], fifteen());
  await userEvent.setup().click(inPanel().getByRole('button', { name: 'Load 25 per type' }));
  await answerExpand(rig.expansions[0], reply);
  return rig;
}

describe.each(['repointed', 'removed'] as const)('the Expand relationships panel and the node card when the source is %s', (sourceState) => {
  it('turns off every control of the panel and the card, each naming its own line, and keeps the counts and the pages', async () => {
    const rig = await loadedPage();
    changeSource(rig.state, sourceState);
    const line = panelLine();
    expect(line.classList.contains('neighbor-types-note')).toBe(true);
    expect(line.previousElementSibling).toBe(inPanel().getByRole('button', { name: 'Load 25 per type' }));
    expectOff(inPanel().getByRole('combobox', { name: 'Relationship type' }), line);
    for (const row of inPanel().getAllByRole('checkbox')) expectOff(row, line);
    expectOff(inPanel().getByRole('button', { name: 'Invert selection' }), line);
    expectOff(inPanel().getByRole('button', { name: 'Select all' }), line);
    expectOff(inPanel().getByRole('combobox', { name: /Time window/ }), line);
    expectOff(inPanel().getByRole('combobox', { name: 'Rank by' }), line);
    expectOff(inPanel().getByRole('button', { name: 'Add filter' }), line);
    expectOff(inPanel().getByRole('spinbutton', { name: 'Page size per type' }), line);
    expectOff(inPanel().getByRole('button', { name: 'Load 25 per type' }), line);
    const onCard = cardLine();
    expect(onCard.classList.contains('neighbor-types-note')).toBe(true);
    expect(onCard.id).not.toBe(line.id);
    expect(onCard.previousElementSibling?.className).toBe('supernode-card-loaded');
    expectOff(card().getByRole('button', { name: /^Load 25 more:/ }), onCard);
    expect(card().getAllByText('1 loaded · 14 not loaded').length).toBeGreaterThan(0);
    expect(card().getByText('Total degree 15 · exact')).toBeTruthy();
  });

  it('sends nothing when a disabled control is pressed or keyed, and Collapse still collapses', async () => {
    const rig = await loadedPage();
    changeSource(rig.state, sourceState);
    const user = userEvent.setup();
    await user.click(inPanel().getByRole('button', { name: 'Load 25 per type' }));
    await user.click(card().getByRole('button', { name: /^Load 25 more:/ }));
    card().getByRole('button', { name: /^Load 25 more:/ }).focus();
    await user.keyboard('{Enter}');
    expect(rig.expansions).toHaveLength(1);
    expect(rig.previews).toHaveLength(1);
    const collapse = card().getByRole('button', { name: 'Collapse' });
    expect(collapse.getAttribute('aria-disabled')).toBeNull();
    expect(collapse.getAttribute('aria-describedby')).toBeNull();
    await user.click(collapse);
    expect(rig.state.loadedGraph().nodes.map((node) => node.ref.stableId)).not.toContain('b1');
    expect(rig.expansions).toHaveLength(1);
  });

  it('turns off the Retry of a failed preview', async () => {
    const rig = panelRig();
    await rig.open();
    await act(async () => rig.previews[0]?.answer({ ok: false, failure: sourceUnavailable }));
    changeSource(rig.state, sourceState);
    const retry = inPanel().getByRole('button', { name: 'Retry' });
    expectOff(retry, panelLine());
    await userEvent.setup().click(retry);
    expect(rig.previews).toHaveLength(1);
  });

  it('shows the line while the preview is still loading', async () => {
    const rig = panelRig();
    await rig.open();
    changeSource(rig.state, sourceState);
    expectOff(inPanel().getByRole('combobox', { name: 'Relationship type' }), panelLine());
  });

  it('turns off the Retry of a failed expansion', async () => {
    const rig = panelRig();
    await rig.open();
    await answerPreview(rig.previews[0], fifteen());
    await userEvent.setup().click(inPanel().getByRole('button', { name: 'Load 25 per type' }));
    await act(async () => rig.expansions[0]?.answer({ ok: false, failure: sourceUnavailable }));
    changeSource(rig.state, sourceState);
    const retry = inPanel().getByRole('button', { name: 'Retry' });
    expectOff(retry, panelLine());
    await userEvent.setup().click(retry);
    expect(rig.expansions).toHaveLength(1);
  });

  it('turns off Start over for this type on the card', async () => {
    const rig = await loadedPage();
    const user = userEvent.setup();
    await user.click(card().getByRole('button', { name: /^Load 25 more:/ }));
    await act(async () => rig.expansions[1]?.answer({ ok: false, failure: cursorInvalidated }));
    changeSource(rig.state, sourceState);
    const startOver = card().getByRole('button', { name: /^Start over for this type:/ });
    expectOff(startOver, cardLine());
    await user.click(startOver);
    expect(rig.expansions).toHaveLength(2);
  });

  it('turns off Show all time in the panel and on the card', async () => {
    const rig = await loadedPage(emptyWindow());
    changeSource(rig.state, sourceState);
    const [inForm, onCard] = [inPanel().getAllByRole('button', { name: /^Show all time/ }).find((one) => one.closest('[aria-label="Node"]') === null), card().getByRole('button', { name: /^Show all time/ })];
    if (inForm === undefined) throw new Error('no Show all time in the panel');
    expectOff(inForm, panelLine());
    expectOff(onCard, cardLine());
    const user = userEvent.setup();
    await user.click(inForm);
    await user.click(onCard);
    expect(rig.expansions).toHaveLength(1);
  });

  it('moves the focus to the panel close button when the control that had it is turned off', async () => {
    const rig = await loadedPage();
    inPanel().getByRole('button', { name: 'Load 25 per type' }).focus();
    changeSource(rig.state, sourceState);
    expect(document.activeElement).toBe(closeButton());
  });

  it('moves the focus from a turned-off button of the card to the panel close button', async () => {
    const rig = await loadedPage();
    card().getByRole('button', { name: /^Load 25 more:/ }).focus();
    changeSource(rig.state, sourceState);
    expect(document.activeElement).toBe(closeButton());
  });

  it('keeps the focus on Collapse, which is not turned off', async () => {
    const rig = await loadedPage();
    const collapse = card().getByRole('button', { name: 'Collapse' });
    collapse.focus();
    changeSource(rig.state, sourceState);
    expect(document.activeElement).toBe(collapse);
  });

  it('gives every control back its own state when the source is available again', async () => {
    const rig = await loadedPage();
    await userEvent.setup().click(inPanel().getByRole('button', { name: 'Invert selection' }));
    changeSource(rig.state, sourceState);
    changeSource(rig.state, 'available');
    expect(inPanel().queryByText(LINE)).toBeNull();
    expect(inPanel().getByRole('combobox', { name: 'Relationship type' }).matches(':disabled')).toBe(false);
    expect(inPanel().getByRole('button', { name: 'Load 25 per type' }).matches(':disabled')).toBe(true);
    expect(card().getByRole('button', { name: /^Load 25 more:/ }).getAttribute('aria-disabled')).toBeNull();
  });
});

describe('the notes that come from the profile', () => {
  const notes = ['None of the relationship types here has a date, so the window does not apply.', 'These relationships have no observed time, so they are not ordered by time.', 'No property of these types can be filtered. The mapping declares which can.'];

  it('are not shown when the source is removed, as they would give a false reason', async () => {
    const rig = await loadedPage();
    for (const note of notes) expect(inPanel().getByText(note)).toBeTruthy();
    changeSource(rig.state, 'removed');
    for (const note of notes) expect(inPanel().queryByText(note)).toBeNull();
  });

  it('are shown as they are when the source is re-pointed', async () => {
    const rig = await loadedPage();
    changeSource(rig.state, 'repointed');
    for (const note of notes) expect(inPanel().getByText(note)).toBeTruthy();
  });
});

describe('the filter and rank controls on a changed source', () => {
  const base = testProfile('a', ['type-a', 'type-b']);
  const entity = (type: string, extra: Partial<SourceProfile['entityTypes'][number]>): SourceProfile['entityTypes'][number] => {
    const found = base.entityTypes.find((entry) => entry.type === type);
    if (found === undefined) throw new Error(`no entity type ${type}`);
    return { ...found, ...extra };
  };
  const profile: SourceProfile = {
    ...base,
    entityTypes: [entity('type-a', {}), entity('type-b', { filterable: ['band', 'size'], sortable: ['size'] })],
    relationshipTypes: [{ type: 'link-a', from: 'type-a', to: 'type-b', aggregate: false, observedAt: 'seenAt', filterable: ['score'], sortable: ['points'], evidence: [], properties: [], stableIdProperty: null }],
  };

  it.each(['repointed', 'removed'] as const)('turns off every filter row control, Clear filters and the rank order when the source is %s, and sends nothing', async (sourceState) => {
    const sent: ExpandRequest[] = [];
    const client = fakeClient({ previewExpansion: () => new Promise(() => undefined), expandNeighbors: (body) => new Promise(() => void sent.push(body)) });
    const state = createClientState();
    loadGraph(state, [nodeOf('type-a', 'n1')], []);
    state.presentation.setMappedTypes({ entityTypes: ['type-a', 'type-b'], relationshipTypes: ['link-a'] });
    render(
      <ClientStateProvider state={state}>
        <PreviewProvider store={createPreviewStore(client, () => 'person-1')}>
          <ProfileProvider store={staticProfile('a', profile)}>
            <ExpandProvider store={createExpandStore(client, state, () => 'person-1')}>
              <ExpandForm node={ref('a', 'type-a', 'n1')} />
            </ExpandProvider>
          </ProfileProvider>
        </PreviewProvider>
      </ClientStateProvider>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add filter' }));
    const bySize = screen.getAllByRole('option').find((option) => option.textContent?.includes('size') === true);
    if (bySize === undefined) throw new Error('no rank by size');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Rank by' }), bySize);
    changeSource(state, sourceState);
    const line = screen.getByText(LINE);
    const row = within(screen.getByRole('group', { name: 'Filter 1' }));
    for (const control of [...row.getAllByRole('combobox'), ...row.getAllByRole('textbox'), row.getByRole('button', { name: 'Remove filter 1' })]) expectOff(control, line);
    expectOff(screen.getByRole('button', { name: 'Clear filters' }), line);
    expectOff(screen.getByRole('combobox', { name: 'Order' }), line);
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByRole('group', { name: 'Filter 1' })).toBeTruthy();
    expect(sent).toEqual([]);
  });
});


describe('what the panel and the card show when the real profile store drops the profile of a removed source', () => {
  const base = testProfile('a', ['type-a', 'type-b', 'type-c', 'type-d']);
  const entityOf = (type: string, extra: Partial<SourceProfile['entityTypes'][number]>): SourceProfile['entityTypes'][number] => {
    const found = base.entityTypes.find((entry) => entry.type === type);
    if (found === undefined) throw new Error(`no entity type ${type}`);
    return { ...found, ...extra };
  };
  const link = (type: string, to: string): SourceProfile['relationshipTypes'][number] => ({ type, from: 'type-a', to, aggregate: false, observedAt: null, filterable: [], sortable: [], evidence: [], properties: [], stableIdProperty: null });
  const profile: SourceProfile = {
    ...base,
    entityTypes: base.entityTypes.map((entry) => (entry.type === 'type-b' ? entityOf('type-b', { filterable: ['band'] }) : entry)),
    relationshipTypes: [link('link-a', 'type-b'), link('link-b', 'type-c'), link('link-c', 'type-d')],
  };
  const previewListing = (...types: readonly string[]): DegreePreview => previewOf({ total: count(40, 'exact'), byType: [], byNeighborType: types.map((entityType) => ({ entityType, count: count(40, 'exact') })) });
  // the profile gave a name its display form, so names are compared without case
  const lowered = (elements: readonly HTMLElement[]): (string | null)[] => elements.map((element) => (element.textContent ?? '').toLowerCase());

  async function mount(shown: DegreePreview, answer: ExpandResponse = response()) {
    const sent: ExpandRequest[] = [];
    const client = fakeClient({
      getProfile: async () => ({ ok: true, value: profile }),
      previewExpansion: async () => ({ ok: true, value: shown }),
      expandNeighbors: async (body) => (sent.push(body), { ok: true, value: answer }),
    });
    const state = createClientState();
    loadGraph(state, [nodeOf('type-a', 'n1')], []);
    state.presentation.setMappedTypes({ entityTypes: ['type-a', 'type-b', 'type-c', 'type-d'], relationshipTypes: ['link-a', 'link-b', 'link-c'] });
    changeSource(state, 'available');
    const profiles = createProfileStore(client, state.investigation);
    render(
      <ClientStateProvider state={state}>
        <PreviewProvider store={createPreviewStore(client, () => 'person-1')}>
          <ProfileProvider store={profiles}>
            <ExpandProvider store={createExpandStore(client, state, () => 'person-1')}>
              <ExpandForm node={ref('a', 'type-a', 'n1')} />
              <NodeCard node={ref('a', 'type-a', 'n1')} />
            </ExpandProvider>
          </ProfileProvider>
        </PreviewProvider>
      </ClientStateProvider>,
    );
    await act(async () => undefined);
    await act(async () => undefined);
    return { state, profiles, sent, user: userEvent.setup() };
  }

  it('keep the rows and the options of the relationship types shown when the source changed', async () => {
    const { state, profiles, user } = await mount(
      previewOf({
        total: count(15, 'exact'),
        byType: [
          { relationshipType: 'link-a', direction: 'out', count: count(12, 'exact'), neighborTypes: ['type-b'] },
          { relationshipType: 'link-b', direction: 'out', count: count(3, 'exact'), neighborTypes: ['type-c'] },
        ],
        byNeighborType: [
          { entityType: 'type-b', count: count(12, 'exact') },
          { entityType: 'type-c', count: count(3, 'exact') },
        ],
      }),
    );
    const select = screen.getByRole('combobox', { name: 'Relationship type' });
    await user.selectOptions(select, 'link-a');
    const rows = () => lowered(screen.getAllByRole('checkbox'));
    const options = () => within(select).getAllByRole('option').map((option) => option.textContent);
    expect(rows()).toEqual(['type-bout 12 · exact']);
    const optionsBefore = options();
    expect(optionsBefore).toEqual(['All sourced types', 'link-a (out 12 · exact)', 'link-b (out 3 · exact)', 'link-c']);
    changeSource(state, 'removed');
    expect(profiles.getState().sourceId).toBeNull();
    expect(screen.getAllByText(LINE)).toHaveLength(2);
    expect(rows()).toEqual(['type-bout 12 · exact']);
    expect(options()).toEqual(optionsBefore);
  });

  it('keep a filtered count with its quality, which stands on the filter rows read from the profile at the change', async () => {
    const page = { neighborType: 'type-b', returned: 25, hasMore: true, nextCursor: 'v1.a.b', matchingTotal: count(3412, 'exact') };
    const { state, user } = await mount(previewListing('type-b'), response({ nodes: [], edges: [], pages: [page] }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Relationship type' }), 'link-a');
    await user.click(screen.getByRole('button', { name: 'Add filter' }));
    await user.type(screen.getByRole('textbox', { name: 'Filter 1: Value' }), 'high');
    await user.click(screen.getByRole('button', { name: 'Load 25 per type' }));
    const matching = () => screen.getByText(/: matching 3,412 of .* · exact$|: matching 3,412 · exact/, { selector: 'p' }).textContent?.replace(/^[^:]*: /, '');
    const before = matching();
    expect(before).toContain('3,412 ');
    changeSource(state, 'removed');
    expect(matching()).toBe(before);
    expect(screen.getByRole('textbox', { name: 'Filter 1: Value' })).toBeTruthy();
  });

  it('keep a card row that only the mapping names, as the preview does not list the type', async () => {
    const { state } = await mount(previewListing('type-b'));
    const card = () => within(screen.getByRole('region', { name: 'Node' }));
    const names = () => lowered(card().getAllByRole('listitem').map((row) => within(row).getAllByText(/^type-/i)[0] ?? row));
    expect(names()).toEqual(['type-b', 'type-c', 'type-d']);
    changeSource(state, 'removed');
    expect(names()).toEqual(['type-b', 'type-c', 'type-d']);
  });

  it('keep the choice Selected in Filters, chosen, with its rows', async () => {
    const { state, user } = await mount(previewListing('type-b', 'type-c', 'type-d'));
    act(() => state.setRelationshipTypeOff('link-c', true));
    const select = screen.getByRole('combobox', { name: 'Relationship type' });
    await user.selectOptions(select, 'Selected in Filters (2)');
    const rows = () => lowered(screen.getAllByRole('checkbox'));
    expect(rows()).toEqual(['type-b', 'type-c']);
    changeSource(state, 'removed');
    expect(screen.getByRole('option', { name: 'Selected in Filters (2)', selected: true })).toBeTruthy();
    expect(rows()).toEqual(['type-b', 'type-c']);
  });
});
