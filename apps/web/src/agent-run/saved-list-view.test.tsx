import { useSyncExternalStore } from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ERROR_TABLE,
  agentCheckedListResponseSchema,
  savedCheckedListResponseSchema,
  type AgentCheckedListItem,
  type AgentCheckedListResponse,
  type ErrorCode,
  type SavedCheckedListResponse,
} from '@neburyx/contracts';
import type { AgentCallResult, ApiClient, ApiFailure } from '../api/client.js';
import { createShellData, ShellDataProvider } from '../shell/shell-data.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { createStore } from '../state/store.js';
import { aiStatus, clientWith, me } from '../test-utils.js';
import { AgentRunProvider } from './agent-context.js';
import { AgentPanel } from './agent-panel.js';
import { manualTimers, PLAN, RUN_ID, settle } from './agent-test-kit.js';
import { CHECKED_LIST_COPY, NOT_RUN_WORDS, SAVE_COPY } from './checked-list-copy.js';
import { AGENT_COPY } from './copy.js';
import { LookForMeControl } from './look-for-me-control.js';
import { createRunSessions } from './run-sessions.js';
import { createRunViewEntryRegistry } from './run-view-entries.js';
import { SavedListEntry, type SavedListBinding } from './saved-list-view.js';
import { savedListPresenceOf } from '../investigations/saved-list-presence.js';

afterEach(cleanup);

const INVESTIGATION = 'inv-1';
const PLAN_VERSION = 'look-for-me:3c9e1f0a1b2c3d4e5f607182';
const NOW = new Date('2026-12-07T23:30:00.000Z');
const version = { plan: PLAN_VERSION };

const ITEMS: readonly AgentCheckedListItem[] = [
  { checkId: 'widen', version, state: 'completed', figures: [{ kind: 'read', unit: 'relationships', count: { value: 18, quality: 'exact' } }] },
  { checkId: 'run-patterns:0', version: { ...version, patternList: 'list.1' }, label: 'Pattern one', state: 'completed', figures: [] },
  { checkId: 'run-patterns:1', version: { ...version, patternList: 'list.1' }, label: 'Pattern two', state: 'not-run', reason: 'declined', reasonClass: 'execution', figures: [] },
  { checkId: 'run-patterns:2', version: { ...version, patternList: 'list.1' }, label: 'Pattern three', state: 'not-run', reason: 'confirmation-expired', reasonClass: 'execution', figures: [] },
];

function listOf(items: readonly AgentCheckedListItem[] = ITEMS, extra: Partial<AgentCheckedListResponse> = {}): AgentCheckedListResponse {
  const counts: Record<string, number> = {};
  for (const item of items) counts[item.state] = (counts[item.state] ?? 0) + 1;
  return agentCheckedListResponseSchema.parse({ runId: RUN_ID, runState: 'finished', planVersion: PLAN_VERSION, counts, items, ...extra });
}

const savedOf = (extra: Partial<SavedCheckedListResponse> = {}, list = listOf()): AgentCallResult<SavedCheckedListResponse> => ({
  ok: true,
  value: savedCheckedListResponseSchema.parse({ savedAt: '2026-12-03T22:14:00.000Z', saverName: 'Saver One', runShortId: RUN_ID.slice(0, 8), list, ...extra }),
});
const failure = (code: ErrorCode): ApiFailure => ({ code, message: ERROR_TABLE[code].message, retryable: ERROR_TABLE[code].retryable, traceId: 't-1' }) as unknown as ApiFailure;
const refused = (value: ApiFailure): AgentCallResult<SavedCheckedListResponse> => ({ ok: false, failure: value });

function stateOf(status: 'open' | 'closed'): ClientState {
  const state = createClientState();
  state.show(
    {
      id: INVESTIGATION,
      sourceId: 'a',
      record: { title: 'Linked accounts', caseRef: null, status, readOnly: status !== 'open', version: 1, save: { kind: 'unsaved' } },
      resultKeys: [],
      nodeRefs: [],
      edgeRefs: [],
    },
    [],
  );
  return state;
}

interface Drawn {
  readonly state: ClientState;
  readonly reads: string[];
  readonly starts: number[];
}

/** The header's Look for me and Saved checked list, and the panel, over a client whose read route answers each call with the next answer. */
type Answer = AgentCallResult<SavedCheckedListResponse> | Promise<AgentCallResult<SavedCheckedListResponse>>;

/** `known` is what the read of the investigation said of a saved list; by default, that there is one. */
function draw(answers: readonly Answer[], status: 'open' | 'closed' = 'closed', agentAvailable = true, known = true, person = me(), getMe?: ApiClient['getMe']): Drawn {
  const reads: string[] = [];
  const starts: number[] = [];
  const base = clientWith({ me: person, aiStatus: { ...aiStatus({}), agent: agentAvailable ? { available: true } : { available: false, reason: 'switched off' } } });
  const client: ApiClient = {
    ...base,
    ...(getMe === undefined ? {} : { getMe }),
    getAgentPlan: async () => ({ ok: true, value: PLAN }),
    startAgentRun: async () => {
      starts.push(1);
      return refused(failure('INTERNAL_ERROR')) as never;
    },
    getSavedCheckedList: async (investigationId, mask) => {
      reads.push(`${investigationId} ${String(mask)}`);
      const answer = answers[Math.min(reads.length - 1, answers.length - 1)];
      if (answer === undefined) throw new Error('no answer');
      return answer;
    },
  };
  const state = stateOf(status);
  const presence = savedListPresenceOf(state);
  presence.fromRead(INVESTIGATION, known, presence.readStarted());
  const saved: SavedListBinding = { view: createStore(false), client, now: () => NOW };
  const sessions = createRunSessions({ client, storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }, timers: manualTimers(), newKey: () => 'k' });
  state.presentation.view.subscribe(() => {
    if (!state.presentation.view.getState().agentOpen) saved.view.setState(false);
  });
  render(
    <ShellDataProvider store={createShellData(client)}>
      <ClientStateProvider state={state}>
        <AgentRunProvider value={{ sessions, entries: createRunViewEntryRegistry(), saved }}>
          <LookForMeControl />
          <SavedListEntry binding={saved} />
          <PanelWhenOpen state={state} />
        </AgentRunProvider>
      </ClientStateProvider>
    </ShellDataProvider>,
  );
  return { state, reads, starts };
}

/** The panel while it is open, as the binder registers it. */
function PanelWhenOpen({ state }: { readonly state: ClientState }) {
  const open = useSyncExternalStore(state.presentation.view.subscribe, () => state.presentation.view.getState().agentOpen);
  return open ? <AgentPanel onClose={() => state.presentation.setAgentOpen(false)} /> : null;
}

const entry = () => screen.queryByRole('button', { name: SAVE_COPY.entry });
const panel = () => screen.getByRole('region', { name: AGENT_COPY.title });

async function opened(answers: readonly Answer[], status: 'open' | 'closed' = 'closed'): Promise<Drawn> {
  const drawn = draw(answers, status);
  await act(settle);
  await userEvent.click(entry() ?? document.body);
  await act(settle);
  return drawn;
}

describe('the Saved checked list entry', () => {
  it('is shown beside a greyed Look for me on a closed investigation when the caller has a saved list, and opens the panel on it with no Save, no Run again and no tabs', async () => {
    const { reads, starts } = await opened([savedOf()]);
    const look = screen.getByRole('button', { name: AGENT_COPY.title });
    expect(look.getAttribute('aria-disabled')).toBe('true');
    expect(look.getAttribute('title')).toBe(SAVE_COPY.closedTip);
    expect(entry()?.getAttribute('aria-expanded')).toBe('true');
    expect(reads, 'the entry reads nothing; the panel reads the list once').toHaveLength(1);
    const region = panel();
    expect(within(region).queryByRole('button', { name: SAVE_COPY.save })).toBeNull();
    expect(within(region).queryByRole('button', { name: AGENT_COPY.runAgain })).toBeNull();
    expect(within(region).queryByRole('tab')).toBeNull();
    expect(starts).toEqual([]);
  });

  it('is not shown when the read of the investigation said there is no list to open, or could not tell; Look for me stays greyed and opens nothing', async () => {
    const { state, reads } = draw([savedOf()], 'closed', true, false);
    await act(settle);
    expect(entry()).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: AGENT_COPY.title }));
    expect(state.presentation.view.getState().agentOpen).toBe(false);
    expect(reads).toEqual([]);
  });

  it('appears when the investigation is known to have a list, and is gone for another investigation that has none, with no read of a list', async () => {
    const { state, reads } = draw([savedOf()], 'closed', true, false);
    await act(settle);
    expect(entry()).toBeNull();
    const presence = savedListPresenceOf(state);
    act(() => presence.fromRead(INVESTIGATION, true, presence.readStarted()));
    expect(entry()).not.toBeNull();
    act(() => presence.fromRead(INVESTIGATION, false, presence.readStarted()));
    expect(entry()).toBeNull();
    expect(reads).toEqual([]);
  });

  it('is shown and opens the saved list while the agent is switched off, with no Look for me', async () => {
    const { reads, starts } = draw([savedOf()], 'open', false);
    await act(settle);
    expect(screen.queryByRole('button', { name: AGENT_COPY.title })).toBeNull();
    await userEvent.click(entry() ?? document.body);
    await act(settle);
    expect(panel().querySelector('.saved-list-head')).not.toBeNull();
    expect(reads).toHaveLength(1);
    expect(starts).toEqual([]);
  });

  it('closes the panel on a second press, and gives the focus back to the entry on Escape', async () => {
    const { state } = await opened([savedOf()]);
    within(panel()).getByRole('heading', { name: AGENT_COPY.title }).focus();
    await userEvent.keyboard('{Escape}');
    expect(state.presentation.view.getState().agentOpen).toBe(false);
    await act(settle);
    expect(document.activeElement).toBe(entry());
    await userEvent.click(entry() ?? document.body);
    await act(settle);
    await userEvent.click(entry() ?? document.body);
    expect(state.presentation.view.getState().agentOpen).toBe(false);
  });
  it('on an open investigation Look for me is not greyed and turns the panel from the saved list to the run', async () => {
    const { state } = await opened([savedOf()], 'open');
    expect(panel().querySelector('.saved-list')).not.toBeNull();
    const look = screen.getByRole('button', { name: AGENT_COPY.title });
    expect(look.getAttribute('aria-disabled')).toBeNull();
    expect(look.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(look);
    await act(settle);
    expect(state.presentation.view.getState().agentOpen).toBe(true);
    expect(panel().querySelector('.saved-list')).toBeNull();
    expect(entry()?.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('a saved list in the panel', () => {
  it('ClosedInvestigationFrameOpenedInATest: the Saved list chip with the time and the saver, only the states it has without a total, the cards in order, and in the foot the fixed line first, then the closed sentence', async () => {
    await opened([savedOf({ savedAt: '2026-12-07T22:14:00.000Z' })]);
    const region = panel();
    expect(region.querySelector('.saved-list-head')?.textContent).toBe('Saved list22:14 UTC · Saver One');
    expect([...region.querySelectorAll('.checked-list-count-chips li')].map((chip) => chip.textContent)).toEqual(['2 completed', '2 not run']);
    expect(region.querySelector('.checked-list-total')).toBeNull();
    expect([...region.querySelectorAll('.checked-list-name')].map((name) => name.textContent)).toEqual(['Widen to related elements', 'Pattern one', 'Pattern two', 'Pattern three']);
    expect(region.querySelector('.agent-body')?.textContent).not.toContain(SAVE_COPY.fixedLine);
    expect(region.querySelector('.agent-foot .checked-list-foot > p:first-child')?.textContent).toBe(SAVE_COPY.fixedLine);
    expect(region.querySelector('.agent-foot')?.textContent).toBe(`${SAVE_COPY.fixedLine}${SAVE_COPY.closed}`);
  });

  it('OpenInvestigationVariant: on an open investigation the header has the date and the footer is the saved chip and its two sentences', async () => {
    await opened([savedOf()], 'open');
    const region = panel();
    expect(region.querySelector('.saved-list-head')?.textContent).toBe('Saved list3 Dec, 22:14 UTC · Saver One');
    expect(region.querySelector('.agent-foot .checked-list-chip')?.textContent).toBe('Saved 3 Dec, 22:14 UTC');
    expect(region.querySelector('.agent-foot')?.textContent).toBe(`${SAVE_COPY.fixedLine}Saved 3 Dec, 22:14 UTC${SAVE_COPY.kept}${SAVE_COPY.follows}`);
    expect(region.querySelector('.checked-list-foot > .checked-list-fixed + .checked-list-saved .checked-list-chip')?.textContent).toBe('Saved 3 Dec, 22:14 UTC');
    expect(within(region).queryByRole('button', { name: SAVE_COPY.save })).toBeNull();
  });

  it('CardsFromTheRouteAnswer: figures with their labels as returned, and the reasons of the copy table, declined and confirmation expired included', async () => {
    await opened([savedOf()]);
    const region = panel();
    expect(within(region).getByText('18 relationships read · exact')).toBeTruthy();
    expect(within(region).getByText(`Not run · ${NOT_RUN_WORDS.declined.chip}`)).toBeTruthy();
    expect(within(region).getByText(NOT_RUN_WORDS['confirmation-expired'].sentence)).toBeTruthy();
  });

  it('WithheldLooksLikeAbsent: a check whose figure the route withheld is drawn as a check with no figure', async () => {
    await opened([savedOf()]);
    const cards = [...panel().querySelectorAll('.checked-list-card:not(.checked-list-card-skeleton)')];
    const withheld = cards[1];
    expect(withheld?.querySelector('.checked-list-sentence')).toBeNull();
    expect(withheld?.textContent).toBe('CompletedPattern one');
    expect(panel().textContent?.replace(SAVE_COPY.fixedLine, '')).not.toMatch(/hidden|withheld|removed|redacted|masked/i);
  });

  it('SaverNameFromTheRoute: the name as the route returned it, and the chip alone when the route names no saver', async () => {
    await opened([savedOf({ saverName: undefined })]);
    expect(panel().querySelector('.saved-list-by')?.textContent).toBe('3 Dec, 22:14 UTC');
  });

  it('PartialHeadline: a saved partial list names the time limit in a plain line, with no figure the saved list does not hold, and the cards follow', async () => {
    const items: readonly AgentCheckedListItem[] = [
      { checkId: 'widen', version, state: 'completed', figures: [] },
      { checkId: 'run-patterns:0', version: { ...version, patternList: 'list.1' }, label: 'Pattern one', state: 'partial', notDone: ['deadline'], figures: [] },
    ];
    await opened([savedOf({}, listOf(items, { resultKind: 'partial', limit: 'time' }))]);
    const line = panel().querySelector('.saved-list-line');
    expect(line?.textContent).toBe('Partial: the run stopped at the time limit. What it checked is listed below.');
    expect(line?.classList.contains('checked-list-banner-amber')).toBe(false);
    expect(line?.textContent).not.toMatch(/\d/);
    expect(panel().querySelectorAll('.checked-list-card:not(.checked-list-card-skeleton)')).toHaveLength(2);
  });

  it('FlowDatesLine: a saved flow summary that read says all dates were read under its figure, and not under a plan that changed', async () => {
    const items: readonly AgentCheckedListItem[] = [
      ...ITEMS.slice(0, 1),
      { checkId: 'flow-summary', version, state: 'completed', figures: [{ kind: 'finding', unit: 'findings', count: { value: 0, quality: 'exact' }, withinInput: true }], flowWindow: 'all-dates' },
    ];
    await opened([savedOf({}, listOf(items))]);
    const card = panel().querySelectorAll('.checked-list-card')[1];
    expect([...(card?.querySelectorAll('p') ?? [])].map((line) => line.className)).toEqual(['checked-list-sentence', 'checked-list-window']);
    expect(panel().querySelectorAll('.checked-list-window')).toHaveLength(1);
    expect(card?.querySelector('.checked-list-window')?.textContent).toBe(CHECKED_LIST_COPY.flowWindowAllDates);
    cleanup();
    await opened([savedOf({}, listOf(items, { planChanged: true }))]);
    expect(panel().querySelectorAll('.checked-list-window')).toHaveLength(0);
  });

  it('RankedFigure: a saved list writes the ranked leads figure as "4 leads ranked · exact", and a found figure keeps "within the input"', async () => {
    const items: readonly AgentCheckedListItem[] = [
      { checkId: 'rank-and-group', version, state: 'completed', figures: [{ kind: 'finding', unit: 'leads', count: { value: 4, quality: 'exact' }, withinInput: true }] },
      { checkId: 'find-cycles', version, state: 'completed', figures: [{ kind: 'finding', unit: 'findings', count: { value: 2, quality: 'exact' }, withinInput: true }] },
    ];
    await opened([savedOf({}, listOf(items))]);
    expect(within(panel()).getByText('4 leads ranked · exact')).toBeTruthy();
    expect(within(panel()).getByText('2 found · exact within the input')).toBeTruthy();
  });

  it('FixedLineAndPlanChangedLine: a plan that changed adds its line, and neither line says anything was removed', async () => {
    await opened([savedOf({}, listOf(ITEMS, { planChanged: true }))]);
    expect(panel().querySelector('.checked-list-banner')?.textContent).toBe('The plan has changed since this list was saved. It shows the saved plan, 3c9e1f.');
    expect(panel().querySelector('.checked-list-counts + .checked-list-banner')).not.toBeNull();
    expect(panel().querySelector('.checked-list-fixed')?.textContent).toBe(SAVE_COPY.fixedLine);
    expect(panel().textContent).not.toMatch(/removed/i);
    expect(SAVE_COPY.fixedLine).toBe('Some checks or results may be hidden because of your access.');
  });

  it('NewestOnlyNoSwitcher: one list, with no control to choose another', async () => {
    await opened([savedOf()]);
    expect(within(panel()).queryByRole('combobox')).toBeNull();
    expect(within(panel()).queryByRole('listbox')).toBeNull();
    expect(
      within(panel())
        .queryAllByRole('button')
        .map((button) => button.getAttribute('aria-label') ?? button.textContent),
    ).toEqual([AGENT_COPY.close]);
  });
});

describe('a saved list that cannot be shown', () => {
  it.each<[string, ApiFailure]>([
    ['the audit could not be written', failure('AUDIT_UNAVAILABLE')],
    ['the source could not be read', failure('SOURCE_UNAVAILABLE')],
    ['the server failed', failure('INTERNAL_ERROR')],
    ['the network failed', { code: 'NETWORK_UNAVAILABLE' }],
  ])('ErrorsAndNotFound (%s): the heading stays, one red line, Try again asks once more, no part of a list, a polite announcement', async (_, answer) => {
    const { reads } = await opened([refused(answer), savedOf()]);
    const region = panel();
    expect(within(region).getByRole('heading', { name: AGENT_COPY.title })).toBeTruthy();
    expect(region.textContent).toContain(SAVE_COPY.couldNotShow);
    expect(region.querySelector('.saved-list [aria-live="polite"]')?.textContent).toBe('');
    expect(within(region).getByRole('alert').textContent).toBe(SAVE_COPY.couldNotShow);
    expect(region.querySelectorAll('.checked-list-card:not(.checked-list-card-skeleton)')).toHaveLength(0);
    expect(region.querySelector('.agent-foot')).toBeNull();
    await userEvent.click(within(region).getByRole('button', { name: AGENT_COPY.tryAgain }));
    await act(settle);
    expect(reads).toHaveLength(2);
    expect(panel().querySelectorAll('.checked-list-card:not(.checked-list-card-skeleton)')).toHaveLength(4);
  });

  it('ErrorsAndNotFound (not found): one neutral sentence and no part of a list', async () => {
    await opened([refused(failure('NOT_FOUND'))]);
    expect(panel().querySelector('.checked-list-unavailable')?.textContent).toBe(SAVE_COPY.notAvailable);
    expect(panel().querySelectorAll('.checked-list-card:not(.checked-list-card-skeleton)')).toHaveLength(0);
    expect(within(panel()).queryByRole('button', { name: AGENT_COPY.tryAgain })).toBeNull();
  });
});

describe('the states of a saved list in the panel', () => {
  it('BeingRequested: four placeholder bars and the reading line, with no count, no card and no fixed line', async () => {
    const pending = new Promise<AgentCallResult<SavedCheckedListResponse>>(() => undefined);
    await opened([pending]);
    const region = panel();
    expect(region.querySelectorAll('.saved-list-skeleton .skeleton-bar')).toHaveLength(4);
    expect(region.querySelector('.saved-list-reading')?.textContent).toBe('Reading the saved list…');
    expect(region.querySelector('.checked-list-counts')).toBeNull();
    expect(region.querySelector('.checked-list-fixed')).toBeNull();
  });

  it('NoChecks: the line that there are no checks, the fixed line and the foot, with no chips and nothing that says a check was removed', async () => {
    await opened([savedOf({}, listOf([]))]);
    const region = panel();
    expect(region.querySelector('.checked-list-unavailable')?.textContent).toBe('There are no checks to show.');
    expect(region.querySelector('.checked-list-counts')).toBeNull();
    expect(region.querySelector('.checked-list-fixed')?.textContent).toBe(SAVE_COPY.fixedLine);
    expect(region.textContent?.replace(SAVE_COPY.fixedLine, '')).not.toMatch(/removed|dropped|hidden/i);
  });

  it('NarrowedForTheSaver: after the masking is switched on, the figures are those the route answers now, the withheld one drawn as absent, and the fixed line stands', async () => {
    const narrowed = listOf([{ checkId: 'widen', version, state: 'completed', figures: [{ kind: 'read', unit: 'relationships', count: { value: 7, quality: 'exact' } }] }, ...ITEMS.slice(1)]);
    const { state } = await opened([savedOf(), savedOf({}, narrowed)]);
    act(() => state.setMask(true));
    await act(settle);
    const region = panel();
    expect(within(region).getByText('7 relationships read · exact')).toBeTruthy();
    expect(within(region).queryByText('18 relationships read · exact')).toBeNull();
    expect(region.querySelector('.checked-list-fixed')?.textContent).toBe('Some checks or results may be hidden because of your access.');
  });
});

describe('reading a saved list again', () => {
  it('RefetchesEveryOpenAndOnMaskChange: each open reads it again, and a mask change while it is open clears it and reads it under the new masking', async () => {
    let answer: (result: AgentCallResult<SavedCheckedListResponse>) => void = () => undefined;
    const later = new Promise<AgentCallResult<SavedCheckedListResponse>>((resolve) => {
      answer = resolve;
    });
    const { state, reads } = await opened([savedOf(), later, savedOf()]);
    expect(reads).toEqual([`${INVESTIGATION} false`]);
    act(() => state.setMask(true));
    await act(settle);
    expect(panel().querySelectorAll('.checked-list-card:not(.checked-list-card-skeleton)')).toHaveLength(0);
    expect(panel().querySelector('.saved-list')?.getAttribute('aria-busy')).toBe('true');
    await act(async () => answer(savedOf()));
    await act(settle);
    expect(reads.at(-1)).toBe(`${INVESTIGATION} true`);
    expect(panel().querySelectorAll('.checked-list-card:not(.checked-list-card-skeleton)')).toHaveLength(4);
    within(panel()).getByRole('heading', { name: AGENT_COPY.title }).focus();
    await userEvent.keyboard('{Escape}');
    await act(settle);
    const before = reads.length;
    await userEvent.click(entry() ?? document.body);
    await act(settle);
    expect(reads.length).toBe(before + 1);
  });

  it('ReadingOrderAndText: Tab skips the cards, which have no action, and the chips say their state in words', async () => {
    await opened([savedOf()]);
    const region = panel();
    expect([...region.querySelectorAll('.checked-list-card:not(.checked-list-card-skeleton)')].every((card) => card.getAttribute('tabindex') === null)).toBe(true);
    expect([...region.querySelectorAll('.checked-list-card .checked-list-chip')].map((chip) => chip.textContent)).toEqual([
      'Completed',
      'Completed',
      'Not run · declined',
      'Not run · confirmation expired',
    ]);
    expect(region.querySelector('ol.checked-list-items')).not.toBeNull();
  });
});

describe('the header entries of the agent for a person whose role may not use AI features', () => {
  const viewer = me({ capabilities: ['explore'], principal: { id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', displayName: 'Synthetic Person', role: 'viewer' } });
  const ROLE = 'AI features are not available to your role.';

  it('greys Look for me with the role reason, opens and starts nothing, and draws no saved list entry', async () => {
    const drawn = draw([savedOf()], 'open', true, true, viewer);
    await act(settle);
    const look = screen.getByRole('button', { name: AGENT_COPY.title, description: ROLE });
    expect(look.getAttribute('aria-disabled')).toBe('true');
    expect(look.getAttribute('title')).toBe(ROLE);
    const user = userEvent.setup();
    await user.click(look);
    look.focus();
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(drawn.state.presentation.view.getState().agentOpen).toBe(false);
    expect(entry()).toBeNull();
    expect(drawn.starts).toEqual([]);
    expect(drawn.reads).toEqual([]);
  });

  it.each([
    ['has not answered', () => new Promise<never>(() => undefined)],
    ['cannot be read', async () => ({ ok: false as const, failure: { code: 'NETWORK_UNAVAILABLE' as const } })],
  ])('draws neither entry and reads nothing while who the person is %s', async (_label, getMe) => {
    const drawn = draw([savedOf()], 'open', true, true, me(), getMe);
    await act(settle);
    expect(screen.queryByRole('button')).toBeNull();
    expect(drawn.reads).toEqual([]);
  });

  it('draws neither entry where the deployment has no agent', async () => {
    draw([savedOf()], 'closed', false, true, viewer);
    await act(settle);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
