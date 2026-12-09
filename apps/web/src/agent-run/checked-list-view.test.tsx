import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { AGENT_CHECK_NOT_RUN_REASONS, agentCheckedListResponseSchema, type AgentCheckedListItem, type AgentCheckedListResponse } from '@neburyx/contracts';
import type { AgentCallResult, ApiClient, ApiFailure } from '../api/client.js';
import { RUN_ID, settle } from './agent-test-kit.js';
import { CHECKED_LIST_COPY, NOT_RUN_WORDS, SAVE_COPY } from './checked-list-copy.js';
import { AGENT_COPY } from './copy.js';
import { createCheckedList } from './checked-list-view.js';
import type { RunViewEntryProps } from './run-view-entries.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';

afterEach(cleanup);

const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const PLAN_VERSION = 'look-for-me:3c9e1f0a1b2c3d4e5f607182';
const version = { plan: PLAN_VERSION };

/** A list as the route answers it, checked against the contract so a fixture the server could not send fails here. */
function listOf(items: readonly AgentCheckedListItem[], extra: Partial<AgentCheckedListResponse> = {}): AgentCheckedListResponse {
  const counts: Record<string, number> = {};
  for (const item of items) counts[item.state] = (counts[item.state] ?? 0) + 1;
  return agentCheckedListResponseSchema.parse({ runId: RUN_ID, runState: 'finished', planVersion: PLAN_VERSION, counts, items, ...extra });
}

/** The five checks of a finished run, one in each state and two not run, in the plan's order. */
const FIVE: readonly AgentCheckedListItem[] = [
  { checkId: 'read-selection', version, state: 'completed', figures: [{ kind: 'read', unit: 'entities', count: { value: 12, quality: 'exact' } }] },
  { checkId: 'widen', version, state: 'completed', figures: [{ kind: 'read', unit: 'relationships', count: { value: 18, quality: 'exact' } }] },
  { checkId: 'run-patterns:0', version: { ...version, patternList: 'list.1' }, label: 'Pattern one', state: 'partial', notDone: ['read-budget'], figures: [{ kind: 'work', unit: 'starts', count: { value: 3, quality: 'exact' }, of: 4 }] },
  { checkId: 'find-cycles', version, state: 'failed', failure: 'deadline', figures: [] },
  { checkId: 'run-patterns:1', version: { ...version, patternList: 'list.1' }, label: 'Pattern two', state: 'not-run', reason: 'no-anchor-found', reasonClass: 'execution', figures: [] },
];

const notFound = { code: 'NOT_FOUND', message: 'Not found.', retryable: false, traceId: 't-1' } as unknown as ApiFailure;
const notEnded = { code: 'CONFLICT', message: 'Not ended.', retryable: true, traceId: 't-2', details: { reason: 'run-not-ended' } } as unknown as ApiFailure;
const internal = { code: 'INTERNAL_ERROR', message: 'Error.', retryable: true, traceId: 't-3' } as unknown as ApiFailure;

type Client = Pick<ApiClient, 'getAgentRunCheckedList' | 'saveCheckedList' | 'getSavedCheckedList'>;

/** A client whose route answers each call with the next answer, the last one for the rest; it counts the calls. */
function clientOf(...answers: AgentCallResult<AgentCheckedListResponse>[]) {
  const calls: string[] = [];
  const client: Client = {
    getAgentRunCheckedList: (investigationId, runId) => {
      calls.push(`${investigationId} ${runId}`);
      const answer = answers[Math.min(calls.length - 1, answers.length - 1)];
      if (answer === undefined) throw new Error('no answer');
      return Promise.resolve(answer);
    },
    saveCheckedList: () => Promise.reject(new Error('no save is pressed here')),
    getSavedCheckedList: () => Promise.resolve({ ok: false, failure: notFound }),
  };
  return { client, calls };
}

const ok = (list: AgentCheckedListResponse): AgentCallResult<AgentCheckedListResponse> => ({ ok: true, value: list });
const failed = (failure: ApiFailure): AgentCallResult<AgentCheckedListResponse> => ({ ok: false, failure });

/** The tab's body with its note in the foot, as the run panel mounts them. */
function bodyAndFoot(client: Client) {
  const { body: Body, foot: Foot } = createCheckedList(client);
  const state = createClientState();
  state.show({ id: INVESTIGATION, sourceId: 'source-a', record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' }, sourceState: 'available' }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
  return function View(props: RunViewEntryProps) {
    return (
      <ClientStateProvider state={state}>
        <Body {...props} />
        <Foot {...props} />
      </ClientStateProvider>
    );
  };
}

async function shown(client: Client, mask = false) {
  const View = bodyAndFoot(client);
  const view = render(<View investigationId={INVESTIGATION} runId={RUN_ID} mask={mask} />);
  await act(settle);
  return { View, view };
}

const cards = (): HTMLElement[] => within(screen.getByRole('list', { name: CHECKED_LIST_COPY.listLabel })).getAllByRole('listitem');

describe('Checked list: why a check did not run', () => {
  it('words every reason of the closed list on its chip and in its sentence, and never says a check found nothing', async () => {
    const items = AGENT_CHECK_NOT_RUN_REASONS.map(
      (reason, position): AgentCheckedListItem => ({ checkId: `run-patterns:${position}`, version, label: `Pattern ${position}`, state: 'not-run', reason, reasonClass: reason === 'not-mapped' || reason === 'not-offered' || reason === 'no-anchor-parameter' || reason === 'invalid-definition' || reason === 'not-recorded' ? 'plan' : 'execution', figures: [] }),
    );
    await shown(clientOf(ok(listOf(items))).client);
    const drawn = cards();
    expect(drawn).toHaveLength(AGENT_CHECK_NOT_RUN_REASONS.length);
    AGENT_CHECK_NOT_RUN_REASONS.forEach((reason, index) => {
      const card = drawn[index];
      if (card === undefined) throw new Error('missing card');
      expect(within(card).getByText(`Not run · ${NOT_RUN_WORDS[reason].chip}`)).toBeTruthy();
      expect(within(card).getByText(NOT_RUN_WORDS[reason].sentence)).toBeTruthy();
    });
    expect(screen.getByText('Not run · not mapped')).toBeTruthy();
    expect(screen.getByText('Not run · confirmation expired')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/found nothing|nothing found|no match/i);
  });
});

describe('Checked list: figures as the API gives them', () => {
  it('labels each figure, shows no number for an unknown count and no word that a figure was hidden or removed', async () => {
    const items: AgentCheckedListItem[] = [
      { checkId: 'read-selection', version, state: 'completed', figures: [{ kind: 'read', unit: 'entities', count: { value: 1200, quality: 'exact' } }] },
      { checkId: 'widen', version, state: 'completed', figures: [{ kind: 'read', unit: 'relationships', count: { value: 40, quality: 'estimated' } }, { kind: 'source', unit: 'unread', count: { value: 7, quality: 'lowerBound' } }] },
      { checkId: 'find-cycles', version, state: 'completed', figures: [{ kind: 'finding', unit: 'findings', count: { value: 2, quality: 'exact' }, withinInput: true }] },
      { checkId: 'rank-and-group', version, state: 'completed', figures: [{ kind: 'finding', unit: 'leads', count: { quality: 'unknown' } }] },
      { checkId: 'shared-identifiers', version, state: 'completed', figures: [] },
    ];
    await shown(clientOf(ok(listOf(items))).client);
    expect(screen.getByText('1,200 entities read · exact')).toBeTruthy();
    expect(screen.getByText('~40 relationships read (estimated) · ≥ 7 left unread · lower bound')).toBeTruthy();
    expect(screen.getByText('2 found · exact within the input')).toBeTruthy();
    expect(screen.getByText('The number of leads ranked is not known')).toBeTruthy();
    expect(within(cards()[4] ?? document.body).queryByRole('paragraph')).toBeNull();
    expect(document.body.textContent).not.toMatch(/hidden|removed|redacted|masked/i);
    expect(screen.getByText(CHECKED_LIST_COPY.fixedLine)).toBeTruthy();
  });

  it('writes the ranked leads figure as "4 leads ranked · exact", with no "within the input", while a found figure keeps it (frames FR-3, FR-4a)', async () => {
    const items: AgentCheckedListItem[] = [
      { checkId: 'rank-and-group', version, state: 'completed', figures: [{ kind: 'finding', unit: 'leads', count: { value: 4, quality: 'exact' }, withinInput: true }] },
      { checkId: 'find-cycles', version, state: 'completed', figures: [{ kind: 'finding', unit: 'findings', count: { value: 2, quality: 'exact' }, withinInput: true }] },
    ];
    await shown(clientOf(ok(listOf(items))).client);
    expect(screen.getByText('4 leads ranked · exact')).toBeTruthy();
    expect(screen.getByText('2 found · exact within the input')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/ranked · exact within the input/);
  });

  it('says that the entities a widening or a pattern read include its starting points, and the selection read\'s do not need saying', async () => {
    const items: AgentCheckedListItem[] = [
      { checkId: 'read-selection', version, state: 'completed', figures: [{ kind: 'read', unit: 'entities', count: { value: 2, quality: 'exact' } }] },
      { checkId: 'widen', version, state: 'completed', figures: [{ kind: 'read', unit: 'entities', count: { value: 12, quality: 'exact' } }, { kind: 'read', unit: 'relationships', count: { value: 18, quality: 'exact' } }] },
    ];
    await shown(clientOf(ok(listOf(items))).client);
    expect(screen.getByText('2 entities read · exact')).toBeTruthy();
    expect(screen.getByText('12 entities read, starting points included · exact · 18 relationships read · exact')).toBeTruthy();
  });

  it('says what a partial check did not do after its figures, and why a failed check has no result', async () => {
    await shown(clientOf(ok(listOf(FIVE))).client);
    expect(screen.getByText('3 of 4 starting points searched · the read budget ran out before the last.')).toBeTruthy();
    expect(screen.getByText('The source did not answer in time. There is no result for this check.')).toBeTruthy();
  });
});

describe('Checked list: the states of the view', () => {
  it('shows three skeleton cards while the one read is in flight, and the list is busy', async () => {
    const View = bodyAndFoot({ ...clientOf().client, getAgentRunCheckedList: () => new Promise(() => undefined) });
    const { container } = render(<View investigationId={INVESTIGATION} runId={RUN_ID} mask={false} />);
    await act(settle);
    expect(container.querySelectorAll('.checked-list-card-skeleton')).toHaveLength(3);
    expect(container.querySelector('.checked-list')?.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe(CHECKED_LIST_COPY.loading);
  });

  it('shows an alert with one Try again when the list cannot be read, keeps nothing of it and reads once more', async () => {
    const { client, calls } = clientOf(failed(internal), ok(listOf(FIVE)));
    await shown(client);
    const alert = screen.getByRole('alert');
    expect(within(alert).getByRole('heading', { name: CHECKED_LIST_COPY.couldNotRead })).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
    expect(calls).toHaveLength(1);
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await act(settle);
    expect(calls).toHaveLength(2);
    expect(cards()).toHaveLength(5);
  });

  it('treats a network failure as a list that could not be read', async () => {
    await shown(clientOf(failed({ code: 'NETWORK_UNAVAILABLE' })).client);
    expect(screen.getByRole('alert').textContent).toContain(CHECKED_LIST_COPY.couldNotRead);
  });

  it('shows one neutral line for a list that cannot be shown: no counts, no checks, no footer, no retry', async () => {
    await shown(clientOf(failed(notFound)).client);
    expect(document.querySelector('.checked-list-unavailable')?.textContent).toBe(CHECKED_LIST_COPY.notAvailable);
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(CHECKED_LIST_COPY.fixedLine)).toBeNull();
    expect(screen.getByText(AGENT_COPY.nothingAdded)).toBeTruthy();
  });

  it('says the list is available when the run ends for a run that has not ended', async () => {
    await shown(clientOf(failed(notEnded)).client);
    expect(document.querySelector('.checked-list-not-ended')?.textContent).toBe(CHECKED_LIST_COPY.notEnded);
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('draws a chip for every state, a zero one neutral, and counts checks, never phases', async () => {
    const items = FIVE.filter((item) => item.state === 'completed');
    const { view } = await shown(clientOf(ok(listOf(items))).client);
    expect(document.querySelector('.checked-list-total')?.textContent).toBe('2 checks');
    const chips = within(screen.getByRole('list', { name: CHECKED_LIST_COPY.countsLabel })).getAllByRole('listitem');
    expect(chips.map((chip) => chip.textContent)).toEqual(['2 completed', '0 partial', '0 failed', '0 not run']);
    expect(chips.map((chip) => chip.className)).toEqual(['checked-list-chip checked-list-chip-completed', 'checked-list-chip checked-list-chip-zero', 'checked-list-chip checked-list-chip-zero', 'checked-list-chip checked-list-chip-zero']);
    expect(view.container.textContent).not.toMatch(/phase/);
  });
});

describe('Checked list: a finished run', () => {
  it('reads the route once, with no polling, and shows the checks in the plan’s order with their chips, names and the footer', async () => {
    const { client, calls } = clientOf(ok(listOf(FIVE)));
    await shown(client);
    await act(settle);
    expect(calls).toEqual([`${INVESTIGATION} ${RUN_ID}`]);
    expect(document.querySelector('.checked-list-total')?.textContent).toBe('5 checks');
    expect(screen.getByRole('status').textContent).toBe('5 checks');
    expect(cards().map((card) => card.querySelector('.checked-list-chip')?.textContent)).toEqual(['Completed', 'Completed', 'Partial', 'Failed', 'Not run · no anchor found']);
    expect(cards().map((card) => card.querySelector('.checked-list-name')?.textContent)).toEqual(['Read the selection', 'Widen to related elements', 'Pattern one', 'Find cycles', 'Pattern two']);
    expect(document.querySelector('.checked-list-foot')?.textContent).toBe(`${CHECKED_LIST_COPY.fixedLine}${SAVE_COPY.save}${SAVE_COPY.untilSaved}${SAVE_COPY.whatIsSaved}`);
  });

  it('reads again under the viewer’s masking when the mask changes, and keeps no list between reads', async () => {
    const { client, calls } = clientOf(ok(listOf(FIVE)));
    const { View, view } = await shown(client, false);
    view.rerender(<View investigationId={INVESTIGATION} runId={RUN_ID} mask />);
    await act(settle);
    expect(calls).toHaveLength(2);
  });
});

describe('Checked list: the states the run panel adds', () => {
  it('says a partial list stopped at its limit and keeps every item’s state', async () => {
    await shown(clientOf(ok(listOf(FIVE, { runState: 'limit-reached', resultKind: 'partial', limit: 'time' }))).client);
    expect(screen.getByText('Partial: the run stopped at the time limit. What it checked is listed below.')).toBeTruthy();
    expect(cards()).toHaveLength(5);
  });

  it('shows a list from the audit with its banner, no counts and no figure, and keeps the fixed line', async () => {
    const items: AgentCheckedListItem[] = [
      { checkId: 'read-selection', version, state: 'completed', figures: [] },
      { checkId: 'widen', version, state: 'failed', failure: 'unknown', figures: [] },
      { checkId: 'rank-and-group', version, state: 'not-run', reason: 'not-reached', reasonClass: 'execution', figures: [] },
    ];
    await shown(clientOf(ok(listOf(items, { runState: 'cancelled', source: 'audit' }))).client);
    expect(document.querySelector('.checked-list-banner')?.textContent).toBe(CHECKED_LIST_COPY.fromAudit);
    expect(document.querySelector('.checked-list-total')).toBeNull();
    expect(screen.queryByText('3 checks')).toBeNull();
    expect(screen.queryByRole('list', { name: CHECKED_LIST_COPY.countsLabel })).toBeNull();
    expect(document.querySelectorAll('.checked-list-sentence')).toHaveLength(0);
    expect(screen.getByText('Not run · not reached')).toBeTruthy();
    expect(screen.getByText(CHECKED_LIST_COPY.fixedLine)).toBeTruthy();
  });

  it('says an incomplete list does not cover every check and guesses nothing', async () => {
    const items: AgentCheckedListItem[] = [
      { checkId: 'read-selection', version, state: 'completed', figures: [] },
      { checkId: 'widen', version, state: 'not-run', reason: 'not-recorded', reasonClass: 'plan', figures: [] },
    ];
    await shown(clientOf(ok(listOf(items, { runState: 'failed', source: 'audit', incomplete: true }))).client);
    expect(screen.getByText(CHECKED_LIST_COPY.incomplete)).toBeTruthy();
    expect(screen.getByText('Not run · not recorded')).toBeTruthy();
    expect(screen.getByText(NOT_RUN_WORDS['not-recorded'].sentence)).toBeTruthy();
  });

  it('names the run’s own plan when the plan changed, and gives a check the plan cannot name the neutral label', async () => {
    const items: AgentCheckedListItem[] = [...FIVE.slice(0, 2), { checkId: 'gone-check', version, state: 'completed', figures: [] }];
    await shown(clientOf(ok(listOf(items, { planChanged: true }))).client);
    expect(screen.getByText('The plan has changed since this run. This list shows the run’s own plan, 3c9e1f.')).toBeTruthy();
    expect(document.querySelectorAll('.checked-list-sentence')).toHaveLength(0);
    expect(cards()[1]?.querySelector('.checked-list-chip')?.textContent).toBe('Completed');
    expect(cards()[2]?.querySelector('.checked-list-name')?.textContent).toBe(CHECKED_LIST_COPY.earlierPlanCheck);
  });

  it('says the patterns changed when only the pattern list did, with the patterns unnamed, and shows no plan line', async () => {
    const unnamed: AgentCheckedListItem = { checkId: 'run-patterns:0', version: { ...version, patternList: 'list.1' }, state: 'completed', figures: [] };
    const items = [...FIVE.slice(0, 1), unnamed];
    await shown(clientOf(ok(listOf(items, { patternsChanged: true }))).client);
    expect(screen.getByText(CHECKED_LIST_COPY.patternsChanged)).toBeTruthy();
    expect(screen.queryByText(/The plan has changed/)).toBeNull();
    expect(cards()[1]?.querySelector('.checked-list-name')?.textContent).toBe(CHECKED_LIST_COPY.unnamedPattern);
  });

  it('shows no plan or pattern line on a list where neither changed', async () => {
    await shown(clientOf(ok(listOf(FIVE))).client);
    expect(document.querySelector('.checked-list-banner')).toBeNull();
  });
});

describe('Checked list: the dates the flow summary read (frame FR-3c)', () => {
  const found = { kind: 'finding', unit: 'findings', count: { value: 0, quality: 'exact' }, withinInput: true } as const;
  const flow = (over: Partial<AgentCheckedListItem>): AgentCheckedListItem => ({ checkId: 'flow-summary', version, state: 'completed', figures: [found], flowWindow: 'all-dates', ...over }) as AgentCheckedListItem;
  const around = (item: AgentCheckedListItem): AgentCheckedListItem[] => [{ checkId: 'rank-and-group', version, state: 'completed', figures: [] }, item, { checkId: 'shared-identifiers', version, state: 'completed', figures: [] }];
  const lines = (): string[] => [...document.querySelectorAll('.checked-list-window')].map((line) => line.textContent ?? '');

  it('says all dates were read under the figure of a flow summary that completed, and nowhere else on the list', async () => {
    await shown(clientOf(ok(listOf(around(flow({}))))).client);
    const card = cards()[1] ?? document.body;
    expect([...card.querySelectorAll('p')].map((line) => line.className)).toEqual(['checked-list-sentence', 'checked-list-window']);
    expect(lines()).toEqual([CHECKED_LIST_COPY.flowWindowAllDates]);
    expect(within(cards()[0] ?? document.body).queryByText(CHECKED_LIST_COPY.flowWindowAllDates)).toBeNull();
  });

  it('says it for a partial flow summary, and not for one that did not run or failed', async () => {
    await shown(clientOf(ok(listOf(around(flow({ state: 'partial', notDone: ['read-budget'] }))))).client);
    expect(lines()).toEqual([CHECKED_LIST_COPY.flowWindowAllDates]);
    cleanup();
    await shown(clientOf(ok(listOf(around({ checkId: 'flow-summary', version, state: 'not-run', reason: 'not-reached', reasonClass: 'execution', figures: [] })))).client);
    expect(lines()).toEqual([]);
    cleanup();
    await shown(clientOf(ok(listOf(around({ checkId: 'flow-summary', version, state: 'failed', failure: 'deadline', figures: [] })))).client);
    expect(lines()).toEqual([]);
  });

  it('keeps the card of an earlier plan version as it was, and says nothing on a list from the audit or of a plan that changed', async () => {
    const { flowWindow: _window, ...earlier } = flow({});
    await shown(clientOf(ok(listOf(around(earlier)))).client);
    expect(lines()).toEqual([]);
    expect((cards()[1] ?? document.body).querySelectorAll('p')).toHaveLength(1);
    cleanup();
    await shown(clientOf(ok(listOf(around(flow({})), { planChanged: true }))).client);
    expect(lines()).toEqual([]);
    cleanup();
    await shown(clientOf(ok(listOf(around(flow({ figures: [] })), { runState: 'cancelled', source: 'audit' }))).client);
    expect(lines()).toEqual([]);
  });
});
