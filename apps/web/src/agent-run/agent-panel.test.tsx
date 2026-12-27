import { heldRecord, TAGS, under } from '../access/held-kit.js';
import { createStore } from '../state/store.js';
import type { SavedListBinding } from './saved-list-view.js';
import { UNCHECKED_LINE } from '../access/copy.js';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentCheckedListResponseSchema, type AgentCheckedListItem, type AgentCheckedListResponse, type AgentRunStatusResponse } from '@neburyx/contracts';
import { createApiClient, type AgentCallResult, type ApiClient, type ApiFailure } from '../api/client.js';
import { ApiClientProvider } from '../api/client-context.js';
import { FAILURE_WORDS } from '../leads/copy.js';
import { LeadsBody } from '../leads/leads-view.js';
import { createShellData, ShellDataProvider } from '../shell/shell-data.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { key, node, ref } from '../state/test-data.js';
import { aiStatus, clientWith, me } from '../test-utils.js';
import { AgentRunProvider } from './agent-context.js';
import { AgentPanel } from './agent-panel.js';
import { manualTimers, OTHER_RUN_ID, PLAN, RUN_ID, settle, statusOf } from './agent-test-kit.js';
import { createCheckedList } from './checked-list-view.js';
import refusal from './result-no-longer-valid.fixture.json' with { type: 'json' };
import { AGENT_COPY, CAUSE_WORDS, GENERIC_STEP_NAME, REFUSAL_WORDS } from './copy.js';
import { LookForMeControl } from './look-for-me-control.js';
import { POLL_INTERVAL_MS } from './run-session.js';
import { createRunSessions, runMemoryKey, type KeyValueStorage } from './run-sessions.js';
import { createRunViewEntryRegistry, type RunViewEntryProps, type RunViewEntryRegistry } from './run-view-entries.js';

afterEach(cleanup);

const RECORD = { title: 'Linked accounts', caseRef: null, status: 'open' as const, readOnly: false, version: 1, save: { kind: 'unsaved' as const } };
const PRINCIPAL = me().principal.id;

type Status = AgentRunStatusResponse;
const ok = <T,>(value: T): AgentCallResult<T> => ({ ok: true, value });

function storage(): KeyValueStorage & { readonly items: Map<string, string> } {
  const items = new Map<string, string>();
  return { items, getItem: (name) => items.get(name) ?? null, setItem: (name, value) => void items.set(name, value), removeItem: (name) => void items.delete(name) };
}

function loadedState(mask = false): ClientState {
  const state = createClientState();
  state.setMask(mask);
  const read = { ...key('a'), mask };
  state.show({ id: 'inv-1', sourceId: 'a', record: RECORD, resultKeys: [read], nodeRefs: [ref('a', 'type-a', 'n1'), ref('a', 'type-a', 'n2')], edgeRefs: [] }, [
    { key: read, result: { sourceId: 'a', nodes: [node('a', 'n1'), node('a', 'n2')], edges: [] } },
  ]);
  return state;
}

interface Drawn {
  readonly state: ClientState;
  readonly entries: RunViewEntryRegistry;
  readonly held: ReturnType<typeof storage>;
}

function draw(
  overrides: Partial<ApiClient>,
  options: { readonly agent?: boolean; readonly remembered?: string; readonly state?: ClientState; readonly timers?: ReturnType<typeof manualTimers>; readonly closed?: boolean } = {},
): Drawn {
  const base = clientWith({ me: me(), aiStatus: { ...aiStatus({}), ...(options.agent === false ? {} : { agent: { available: true } }) } });
  const client: ApiClient = { ...base, getAgentPlan: async () => ok(PLAN), ...overrides };
  const held = storage();
  if (options.remembered !== undefined) held.items.set(runMemoryKey(PRINCIPAL, 'inv-1'), options.remembered);
  const state = options.state ?? loadedState();
  const entries = createRunViewEntryRegistry();
  const sessions = createRunSessions({ client, storage: held, timers: options.timers ?? manualTimers(), newKey: () => 'k' });
  render(
    <ShellDataProvider store={createShellData(client)}>
      <ClientStateProvider state={state}>
        <AgentRunProvider value={{ sessions, entries }}>
          <LookForMeControl />
          {options.closed === true ? null : <AgentPanel onClose={() => state.presentation.setAgentOpen(false)} />}
        </AgentRunProvider>
      </ClientStateProvider>
    </ShellDataProvider>,
  );
  return { state, entries, held };
}

const panel = () => screen.getByRole('region', { name: AGENT_COPY.title });

describe('the Look for me button', () => {
  it('is not drawn when the status has no agent entry or says it is not available', async () => {
    draw({}, { agent: false });
    await settle();
    expect(screen.queryByRole('button', { name: AGENT_COPY.title })).toBeNull();
  });

  it('opens and closes the panel', async () => {
    const { state } = draw({});
    await userEvent.click(await screen.findByRole('button', { name: AGENT_COPY.title }));
    expect(state.presentation.view.getState().agentOpen).toBe(true);
    expect(screen.getByRole('button', { name: AGENT_COPY.title }).getAttribute('aria-expanded')).toBe('true');
  });

  it('marks a run going while the panel is closed, in words for a screen reader', async () => {
    draw({ getAgentRunStatus: async () => ok(statusOf()) }, { remembered: RUN_ID });
    const button = await screen.findByRole('button', { name: AGENT_COPY.title });
    await settle();
    expect(button.getAttribute('aria-describedby')).toBe('agent-mark-words');
    expect(screen.getByText('A run is going.')).toBeTruthy();
  });
  it('draws nothing while the status of the AI features has not answered', async () => {
    const base = clientWith({ me: me() });
    const client: ApiClient = { ...base, getAiStatus: () => new Promise(() => undefined) };
    const state = loadedState();
    const sessions = createRunSessions({ client, storage: storage(), timers: manualTimers(), newKey: () => 'k' });
    render(
      <ShellDataProvider store={createShellData(client)}>
        <ClientStateProvider state={state}>
          <AgentRunProvider value={{ sessions, entries: createRunViewEntryRegistry() }}>
            <LookForMeControl />
          </AgentRunProvider>
        </ClientStateProvider>
      </ShellDataProvider>,
    );
    await settle();
    expect(screen.queryByRole('button', { name: AGENT_COPY.title })).toBeNull();
  });

  it.each([
    ['has not answered', () => new Promise<never>(() => undefined)],
    ['says the agent is not available', async () => ok(aiStatus({}))],
  ] as const)('makes no call of the agent while the status of the AI features %s', async (_, getAiStatus) => {
    const plan = vi.fn<ApiClient['getAgentPlan']>(async () => ok(PLAN));
    const read = vi.fn<ApiClient['getAgentRunStatus']>(async () => ok(statusOf()));
    draw({ getAiStatus: getAiStatus as ApiClient['getAiStatus'], getAgentPlan: plan, getAgentRunStatus: read }, { remembered: RUN_ID });
    await settle();
    expect(plan).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('marks a run that ended while the panel was closed until the panel is opened', async () => {
    const answers = [ok(statusOf()), ok(statusOf({ state: 'finished' }))];
    const timers = manualTimers();
    const { state } = draw({ getAgentRunStatus: async () => answers.shift() ?? ok(statusOf({ state: 'finished' })) }, { remembered: RUN_ID, timers, closed: true });
    await screen.findByText('A run is going.');
    act(() => timers.advance(1000));
    expect(await screen.findByText('The run ended. Open the panel to see how.')).toBeTruthy();
    act(() => state.presentation.setAgentOpen(true));
    expect(screen.queryByText('The run ended. Open the panel to see how.')).toBeNull();
  });
});

describe('the ready view', () => {
  it('shows a refusal that cannot be helped by trying again, and leaves Start off', async () => {
    draw({ startAgentRun: async () => ({ ok: false, failure: { code: 'CONFLICT', message: 'no', details: { reason: 'investigation-read-only' } } }) as never });
    await userEvent.click(await within(panel()).findByRole('button', { name: AGENT_COPY.start }));
    expect((await screen.findByRole('alert')).textContent).toContain(REFUSAL_WORDS['read-only'].text);
    expect((screen.getByRole('button', { name: AGENT_COPY.start }) as HTMLButtonElement).disabled).toBe(true);
  });

  const refusal = (code: string, details?: Record<string, unknown>) => async () => ({ ok: false, failure: { code, message: 'no', ...(details === undefined ? {} : { details }) } }) as never;
  const CASES: ReadonlyArray<readonly [string, Partial<ApiClient>['startAgentRun'], keyof typeof REFUSAL_WORDS]> = [
    ['not found', refusal('NOT_FOUND'), 'not-found'],
    ['access denied', refusal('ACCESS_DENIED'), 'access-denied'],
    ['source unavailable', refusal('SOURCE_UNAVAILABLE', { reason: 'run-source-unavailable' }), 'source-unavailable'],
    ['audit unavailable', refusal('AUDIT_UNAVAILABLE'), 'audit-unavailable'],
    ['invalid request', refusal('INVALID_REQUEST', { reason: 'agent-source-mismatch' }), 'invalid-request'],
    ['a key used with another body', refusal('CONFLICT'), 'key-conflict'],
    ['a server error', refusal('INTERNAL_ERROR'), 'internal-error'],
    ['no contact', async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }), 'no-contact'],
    ['an ended session', async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' }, sessionEnded: true }), 'session-ended'],
  ];

  it.each(CASES)('says %s in plain words, stays on the ready view, and offers Start again only where trying again can help', async (_, start, kind) => {
    draw({ startAgentRun: start });
    await userEvent.click(await within(panel()).findByRole('button', { name: AGENT_COPY.start }));
    expect((await within(panel()).findByRole('alert')).textContent).toBe(REFUSAL_WORDS[kind].text);
    expect((screen.getByRole('button', { name: AGENT_COPY.start }) as HTMLButtonElement).disabled).toBe(!REFUSAL_WORDS[kind].retry);
  });

  it('says a run is already going and offers nothing more when the refusal names no run', async () => {
    draw({ startAgentRun: refusal('CONFLICT', { reason: 'run-in-progress' }) });
    await userEvent.click(await within(panel()).findByRole('button', { name: AGENT_COPY.start }));
    expect((await within(panel()).findByRole('alert')).textContent).toBe(REFUSAL_WORDS['run-in-progress'].text);
    expect(screen.queryByRole('button', { name: AGENT_COPY.showThatRun })).toBeNull();
  });

  it('offers the run already going when the refusal names it', async () => {
    const read = vi.fn<ApiClient['getAgentRunStatus']>(async () => ok(statusOf({ runId: OTHER_RUN_ID })));
    draw({ startAgentRun: async () => ({ ok: false, failure: { code: 'CONFLICT', message: 'no', details: { reason: 'run-in-progress', runId: OTHER_RUN_ID } } }) as never, getAgentRunStatus: read });
    await userEvent.click(await within(panel()).findByRole('button', { name: AGENT_COPY.start }));
    await userEvent.click(await screen.findByRole('button', { name: AGENT_COPY.showThatRun }));
    expect(read).toHaveBeenCalledWith('inv-1', OTHER_RUN_ID);
    expect(await screen.findByRole('button', { name: AGENT_COPY.cancel })).toBeTruthy();
  });

  it('says there is nothing to start from when nothing is loaded, and offers no Start', async () => {
    const state = createClientState();
    state.show({ id: 'inv-1', sourceId: 'a', record: RECORD, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
    draw({}, { state });
    expect(await within(panel()).findByText('Nothing is loaded on the canvas.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: AGENT_COPY.start })).toBeNull();
  });

  it("starts from what the canvas shows with the viewer's mask, and shows the plan the server holds", async () => {
    const start = vi.fn<ApiClient['startAgentRun']>(() => new Promise(() => undefined));
    draw({ startAgentRun: start }, { state: loadedState(true) });
    expect(await within(panel()).findByText('Plan plan-1 · 3 phases')).toBeTruthy();
    expect(screen.getByText('The 2 elements loaded on the canvas · exact')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: AGENT_COPY.start }));
    expect(start.mock.calls[0]?.[1]).toMatchObject({ sourceId: 'a', mask: true });
    expect(start.mock.calls[0]?.[1].selection).toHaveLength(2);
    expect(screen.getByRole('button', { name: AGENT_COPY.starting })).toBeTruthy();
  });
});

describe('a run going', () => {
  it("shows the server's figures with their labels, each phase by its name, and a generic name for a phase the table lacks", async () => {
    const status = statusOf({}, [...statusOf().steps, { key: 'a-later-phase', producesLeads: false, state: 'not run' }]);
    draw({ getAgentRunStatus: async () => ok(status) }, { remembered: RUN_ID });
    expect(
      await within(panel()).findByText((_, element) => element?.classList.contains('agent-figures') === true && element.textContent.startsWith('Reads 2 of 40 · exact · Time 0:01 of 5:00')),
    ).toBeTruthy();
    const steps = within(screen.getByRole('list', { name: AGENT_COPY.stepsLabel }));
    expect(steps.getByText('Read the selection')).toBeTruthy();
    expect(steps.getByText('10 rows read · exact')).toBeTruthy();
    expect(steps.getByText(GENERIC_STEP_NAME)).toBeTruthy();
  });

  it('closes on Escape without cancelling the run', async () => {
    const cancel = vi.fn<ApiClient['cancelAgentRun']>();
    const { state } = draw({ getAgentRunStatus: async () => ok(statusOf()), cancelAgentRun: cancel }, { remembered: RUN_ID });
    act(() => state.presentation.setAgentOpen(true));
    await within(panel()).findByRole('button', { name: AGENT_COPY.cancel });
    screen.getByRole('button', { name: AGENT_COPY.cancel }).focus();
    await userEvent.keyboard('{Escape}');
    expect(state.presentation.view.getState().agentOpen).toBe(false);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("gives the focus to the panel's heading when Start leaves with the ready view, so Escape still closes the panel", async () => {
    const { state } = draw({ startAgentRun: async () => ok({ runId: RUN_ID }) as never, getAgentRunStatus: async () => ok(statusOf()) });
    act(() => state.presentation.setAgentOpen(true));
    await userEvent.click(await within(panel()).findByRole('button', { name: AGENT_COPY.start }));
    await within(panel()).findByRole('button', { name: AGENT_COPY.cancel });
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: AGENT_COPY.title }));
    await userEvent.keyboard('{Escape}');
    expect(state.presentation.view.getState().agentOpen).toBe(false);
  });

  it('says a failure in an alert named by its words, and says Stopping the run politely, not as an alert', async () => {
    draw({ getAgentRunStatus: async () => ok(statusOf()), cancelAgentRun: async () => ok({ runId: RUN_ID, outcome: 'cancelling', state: 'running' }) as never }, { remembered: RUN_ID });
    await userEvent.click(await within(panel()).findByRole('button', { name: AGENT_COPY.cancel }));
    expect(await within(panel()).findByText(AGENT_COPY.cancellingNotice)).toBeTruthy();
    expect(within(panel()).queryByRole('alert')).toBeNull();
    cleanup();
    draw({ getAgentRunStatus: async () => ok(statusOf()), cancelAgentRun: async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }) }, { remembered: RUN_ID });
    await userEvent.click(await within(panel()).findByRole('button', { name: AGENT_COPY.cancel }));
    const alert = await within(panel()).findByRole('alert', { name: AGENT_COPY.cancelFailed });
    expect(within(alert).getByRole('heading', { name: AGENT_COPY.cancelFailed }).tabIndex).toBe(-1);
  });

  it('announces the state once when it changes, not on every read', async () => {
    const timers = manualTimers();
    draw({ getAgentRunStatus: async () => ok(statusOf({ elapsedMs: timers.now() + 1000 })) }, { remembered: RUN_ID, timers });
    await within(panel()).findByRole('button', { name: AGENT_COPY.cancel });
    const region = within(panel())
      .getAllByRole('status')
      .find((element) => element.getAttribute('aria-live') === 'polite');
    expect(region?.textContent).toBe('Running');
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    if (region !== undefined) observer.observe(region, { childList: true, characterData: true, subtree: true });
    for (let index = 0; index < 3; index += 1) {
      act(() => timers.advance(1000));
      await settle();
    }
    observer.disconnect();
    expect(changes).toEqual([]);
  });

  it('says the session ended and claims nothing about the run on a 401', async () => {
    draw({ getAgentRunStatus: async () => ({ ok: false, failure: { code: 'UNAUTHENTICATED', message: 'no' }, sessionEnded: true }) as never }, { remembered: RUN_ID });
    expect(await within(panel()).findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(AGENT_COPY.sessionEndedRunning);
    expect(screen.queryByRole('button', { name: AGENT_COPY.cancel })).toBeNull();
  });
});

const ended = (overrides: Partial<Status>): Status =>
  statusOf({ elapsedMs: 42000, ...overrides }, [
    { key: 'read-selection', producesLeads: false, state: 'done', count: { value: 10, quality: 'exact' } },
    { key: 'widen', producesLeads: false, state: 'partial', count: { value: 40, quality: 'lowerBound' } },
    { key: 'rank-and-group', producesLeads: true, state: overrides.state === 'finished' ? 'done' : 'not run' },
  ]);

describe('how a run ended', () => {
  it('words a cancelled run from the one table, and offers the Checked list where it is registered', async () => {
    const { entries } = draw({ getAgentRunStatus: async () => ok(ended({ state: 'cancelled', cause: 'cancelled-by-user' })) }, { remembered: RUN_ID });
    entries.register('checked-list', () => <p>checked</p>);
    const words = CAUSE_WORDS['cancelled-by-user']({ reads: 40, timeMs: 300000, steps: 20, rows: 2000 });
    expect(await within(panel()).findByText(words.headline)).toBeTruthy();
    expect(screen.getByRole('tab', { name: AGENT_COPY.checkedList }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('tab', { name: AGENT_COPY.leads })).toBeNull();
    expect(screen.getByText('0:42 · 2 of 3 phases ran')).toBeTruthy();
  });

  it('points to the Checked list from the counts of a finished run only where the Checked list is offered', async () => {
    draw({ getAgentRunStatus: async () => ok(ended({ state: 'finished' })) }, { remembered: RUN_ID });
    expect(await within(panel()).findByText('2 phases completed, 1 partial, 0 not run.')).toBeTruthy();
    cleanup();
    const { entries } = draw({ getAgentRunStatus: async () => ok(ended({ state: 'finished' })) }, { remembered: RUN_ID });
    entries.register('checked-list', () => <p>checked body</p>);
    expect(await within(panel()).findByText('2 phases completed, 1 partial, 0 not run. See what was checked.')).toBeTruthy();
  });

  it('names the phase that ended partial on a finished run, so a partial ending says which phase did not finish', async () => {
    draw({ getAgentRunStatus: async () => ok(ended({ state: 'finished', partial: true })) }, { remembered: RUN_ID });
    expect(await within(panel()).findByText('Partial: Widen to related elements.')).toBeTruthy();
  });

  it('names the phases that did not run on a limit-reached or found-nothing ending, and a refused phase', async () => {
    draw({ getAgentRunStatus: async () => ok(limitAfterLeads()) }, { remembered: RUN_ID });
    expect(await within(panel()).findByText('Not run: Widen to related elements.')).toBeTruthy();
    cleanup();
    const refused = statusOf({ state: 'found-nothing', partial: true, elapsedMs: 1000 }, [
      { key: 'read-selection', producesLeads: false, state: 'done' },
      { key: 'run-patterns', producesLeads: false, state: 'refused' },
      { key: 'find-cycles', producesLeads: false, state: 'not run', reason: 'over-allowance' },
    ]);
    draw({ getAgentRunStatus: async () => ok(refused) }, { remembered: RUN_ID });
    expect(await within(panel()).findByText('Not run: Find cycles (over limit). Refused: Run the mapped patterns.')).toBeTruthy();
  });

  it('offers leads only where the run reached its lead step, and moves between tabs with the arrow keys', async () => {
    const { entries } = draw({ getAgentRunStatus: async () => ok(ended({ state: 'finished' })) }, { remembered: RUN_ID });
    entries.register('leads', () => <p>leads body</p>);
    entries.register('checked-list', () => <p>checked body</p>);
    const leads = await within(panel()).findByRole('tab', { name: AGENT_COPY.leads });
    expect(leads.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('leads body')).toBeTruthy();
    leads.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: AGENT_COPY.checkedList }).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: AGENT_COPY.checkedList }));
    await userEvent.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Phases' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('list', { name: 'Phases' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Steps' })).toBeNull();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: AGENT_COPY.leads }).getAttribute('aria-selected')).toBe('true');
  });

  it('puts a tab’s own note in the foot while that tab is shown, and lets a body open another offered tab', async () => {
    const { entries } = draw({ getAgentRunStatus: async () => ok(ended({ state: 'finished' })) }, { remembered: RUN_ID });
    entries.register(
      'leads',
      ({ offered, open }) => (
        <button type="button" onClick={() => open?.('checked-list')}>
          {`open of ${(offered ?? []).join(' ')}`}
        </button>
      ),
      () => <p>leads note</p>,
    );
    entries.register('checked-list', () => <p>checked body</p>);
    const opener = await within(panel()).findByRole('button', { name: 'open of leads checked-list' });
    expect(within(panel()).getByText('leads note')).toBeTruthy();
    expect(within(panel()).queryByText(AGENT_COPY.nothingAdded)).toBeNull();
    await userEvent.click(opener);
    expect(screen.getByRole('tab', { name: AGENT_COPY.checkedList }).getAttribute('aria-selected')).toBe('true');
    expect(within(panel()).getByText(AGENT_COPY.nothingAdded)).toBeTruthy();
    expect(within(panel()).queryByText('leads note')).toBeNull();
  });

  it('heads a finished run with the leads its result shows, and with no count when the result cannot be read', async () => {
    const result = {
      ok: true,
      value: {
        runId: RUN_ID,
        state: 'finished',
        planVersion: 'plan-1',
        partial: false,
        usage: { reads: { used: 1, limit: 40 } },
        bounds: { hops: 1, windowsDays: [] },
        leads: [{}, {}, {}],
        steps: [],
        patterns: [],
      },
    } as never;
    draw({ getAgentRunStatus: async () => ok(ended({ state: 'finished' })), getAgentRunResult: async () => result }, { remembered: RUN_ID });
    expect(await within(panel()).findByText('3 leads, ranked · exact')).toBeTruthy();
    cleanup();
    draw({ getAgentRunStatus: async () => ok(ended({ state: 'finished' })) }, { remembered: RUN_ID });
    await within(panel()).findByRole('button', { name: AGENT_COPY.runAgain });
    await settle();
    expect(within(panel()).queryByText(/leads, ranked/)).toBeNull();
  });

  const resultOf = (leads: number) =>
    ({
      ok: true,
      value: {
        runId: RUN_ID,
        state: 'limit-reached',
        planVersion: 'plan-1',
        partial: true,
        usage: { reads: { used: 1, limit: 40 } },
        bounds: { hops: 1, windowsDays: [] },
        leads: Array.from({ length: leads }, () => ({})),
        steps: [],
        patterns: [],
      },
    }) as never;
  const limitAfterLeads = (): Status =>
    statusOf({ state: 'limit-reached', cause: 'time', partial: true, elapsedMs: 300000 }, [
      { key: 'read-selection', producesLeads: false, state: 'done', count: { value: 10, quality: 'exact' } },
      { key: 'rank-and-group', producesLeads: true, state: 'done' },
      { key: 'widen', producesLeads: false, state: 'not run' },
    ]);

  // the answer is the one the real route gives, which its own test holds to this same file
  const noLongerValid = (): ApiClient => createApiClient(async () => new Response(JSON.stringify({ error: { ...refusal.error, traceId: 't' } }), { status: refusal.status }));

  it.each([
    ['finished', () => ended({ state: 'finished' })],
    ['stopped by a limit after its lead step', limitAfterLeads],
  ])('offers no lead and no Try again, and Run again first, for a run that %s and whose result is no longer valid', async (_name, status) => {
    const client = noLongerValid();
    const { entries } = draw({ getAgentRunStatus: async () => ok(status()), getAgentRunResult: client.getAgentRunResult }, { remembered: RUN_ID });
    entries.register('leads', (props) => (
      <ApiClientProvider client={client}>
        <LeadsBody {...props} />
      </ApiClientProvider>
    ));
    entries.register('checked-list', () => <p>checked list body</p>);
    const view = panel();
    expect(await within(view).findByText(FAILURE_WORDS['no-longer-valid'].sentence, { exact: false })).toBeTruthy();
    await settle();
    expect(within(view).queryByRole('button', { name: new RegExp(`${AGENT_COPY.showLeads}|${AGENT_COPY.tryAgain}`) })).toBeNull();
    expect(within(view).getByRole('button', { name: AGENT_COPY.runAgain }).className).toBe('primary');
    expect(within(view).getByRole('button', { name: AGENT_COPY.checkedList }).className).toBe('secondary');
    if (status().state === 'finished') expect(within(view).getByText(FAILURE_WORDS['no-longer-valid'].headline)).toBeTruthy();
  });

  it('offers the leads, marked partial, when a limit stopped the run after its lead step and the result released them', async () => {
    const { entries } = draw({ getAgentRunStatus: async () => ok(limitAfterLeads()), getAgentRunResult: async () => resultOf(2) }, { remembered: RUN_ID });
    entries.register('leads', () => <p>leads body</p>);
    expect(await within(panel()).findByRole('tab', { name: `${AGENT_COPY.leads} · 2 · ${AGENT_COPY.partial}` })).toBeTruthy();
    expect(screen.getByRole('button', { name: `${AGENT_COPY.showLeads} · ${AGENT_COPY.partial}` })).toBeTruthy();
    expect(screen.getByText(/the plan had reached its lead step/)).toBeTruthy();
  });

  it('says the leads could not be read when a limit stopped the run after its lead step, offers no lead, and reads them again on Try again', async () => {
    const answers = [{ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } as const, resultOf(2)];
    const read = vi.fn<ApiClient['getAgentRunResult']>(async () => answers.shift() ?? resultOf(2));
    const { entries } = draw({ getAgentRunStatus: async () => ok(limitAfterLeads()), getAgentRunResult: read }, { remembered: RUN_ID });
    entries.register('leads', () => <p>leads body</p>);
    expect(await within(panel()).findByText('2 phases had finished and the plan ranked leads, but they could not be read just now. Try again to show them.')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /Leads/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Show leads/ })).toBeNull();
    expect(screen.getByRole('button', { name: AGENT_COPY.tryAgain }).className).toBe('primary');
    await userEvent.click(screen.getByRole('button', { name: AGENT_COPY.tryAgain }));
    expect(await screen.findByRole('button', { name: `${AGENT_COPY.showLeads} · ${AGENT_COPY.partial}` })).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('keeps the focus in the panel when Checked list or Try again leaves with its row, so Escape still closes the panel', async () => {
    const { state, entries } = draw({ getAgentRunStatus: async () => ok(ended({ state: 'found-nothing' })) }, { remembered: RUN_ID });
    entries.register('checked-list', () => <p>checked body</p>);
    act(() => state.presentation.setAgentOpen(true));
    (await within(panel()).findByRole('button', { name: AGENT_COPY.checkedList })).focus();
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: AGENT_COPY.checkedList }));
    await userEvent.keyboard('{Escape}');
    expect(state.presentation.view.getState().agentOpen).toBe(false);
    cleanup();
    let calls = 0;
    const again = draw(
      {
        getAgentRunStatus: async () => ok(limitAfterLeads()),
        getAgentRunResult: () => (calls++ === 0 ? Promise.resolve({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } as const) : new Promise(() => undefined)),
      },
      { remembered: RUN_ID },
    );
    act(() => again.state.presentation.setAgentOpen(true));
    (await within(panel()).findByRole('button', { name: AGENT_COPY.tryAgain })).focus();
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: AGENT_COPY.title }));
    await userEvent.keyboard('{Escape}');
    expect(again.state.presentation.view.getState().agentOpen).toBe(false);
  });

  it('puts Run again beside the state once Show leads or the Checked list opens its tab, in place of the words and buttons', async () => {
    const { entries } = draw({ getAgentRunStatus: async () => ok(ended({ state: 'found-nothing' })) }, { remembered: RUN_ID });
    entries.register('checked-list', () => <p>checked body</p>);
    await userEvent.click(await within(panel()).findByRole('button', { name: AGENT_COPY.checkedList }));
    expect(screen.queryByText('Nothing stood out')).toBeNull();
    expect(screen.getAllByRole('button', { name: AGENT_COPY.runAgain })).toHaveLength(1);
    expect(screen.getByRole('tab', { name: AGENT_COPY.checkedList }).getAttribute('aria-selected')).toBe('true');
  });

  it.each([
    ['finished', ended({ state: 'finished' }), [AGENT_COPY.leads, AGENT_COPY.checkedList, AGENT_COPY.steps]],
    ['found nothing', ended({ state: 'found-nothing' }), [AGENT_COPY.checkedList, AGENT_COPY.steps]],
    ['cancelled', ended({ state: 'cancelled', cause: 'cancelled-by-user' }), [AGENT_COPY.checkedList, AGENT_COPY.steps]],
    ['failed', ended({ state: 'failed', cause: 'dispatch-error' }), [AGENT_COPY.checkedList, AGENT_COPY.steps]],
    ['limit reached before the lead step', ended({ state: 'limit-reached', cause: 'reads' }), [AGENT_COPY.checkedList, AGENT_COPY.steps]],
  ] as const)('offers the tabs of a run that %s', async (_, status, tabs) => {
    const { entries } = draw({ getAgentRunStatus: async () => ok(status) }, { remembered: RUN_ID });
    entries.register('leads', () => <p>leads body</p>);
    entries.register('checked-list', () => <p>checked body</p>);
    await within(panel()).findByRole('button', { name: AGENT_COPY.runAgain });
    await settle();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(tabs);
  });

  it('words a run that found nothing, with a check the person declined, and counts the declined step as not run', async () => {
    const status = statusOf({ state: 'found-nothing', elapsedMs: 42000 }, [
      { key: 'read-selection', producesLeads: false, state: 'done', count: { value: 10, quality: 'exact' } },
      { key: 'widen', producesLeads: false, state: 'not run', reason: 'declined' },
      { key: 'rank-and-group', producesLeads: true, state: 'done' },
    ]);
    const { entries } = draw({ getAgentRunStatus: async () => ok(status) }, { remembered: RUN_ID });
    entries.register('checked-list', () => <p>checked body</p>);
    expect(await within(panel()).findByText('Nothing stood out')).toBeTruthy();
    expect(screen.getByText('0:42 · 2 of 3 phases ran')).toBeTruthy();
    expect(screen.getByRole('button', { name: AGENT_COPY.checkedList }).className).toBe('primary');
    await userEvent.click(screen.getByRole('tab', { name: AGENT_COPY.steps }));
    expect(screen.getByText('Not run · declined')).toBeTruthy();
  });

  it('offers no leads when a limit stopped the run before its lead step', async () => {
    const { entries } = draw({ getAgentRunStatus: async () => ok(ended({ state: 'limit-reached', cause: 'reads' })) }, { remembered: RUN_ID });
    entries.register('leads', () => <p>leads body</p>);
    expect(await within(panel()).findByText('Stopped at the read limit (40 reads)')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: AGENT_COPY.leads })).toBeNull();
    expect(screen.queryByText('leads body')).toBeNull();
  });

  it('hands a body the mask the viewer reads under now, not the one the run started with', async () => {
    const seen: boolean[] = [];
    const Leads = ({ mask }: RunViewEntryProps) => {
      seen.push(mask);
      return <p>{mask ? 'masked value' : 'plain value'}</p>;
    };
    const { state, entries } = draw({ getAgentRunStatus: async () => ok(ended({ state: 'finished' })) }, { remembered: RUN_ID });
    entries.register('leads', Leads);
    expect(await within(panel()).findByText('plain value')).toBeTruthy();
    act(() => state.setMask(true));
    expect(await screen.findByText('masked value')).toBeTruthy();
    expect(screen.queryByText('plain value')).toBeNull();
    expect(seen.at(-1)).toBe(true);
  });

  it('goes back to the ready view on Run again and forgets the run', async () => {
    const { held } = draw({ getAgentRunStatus: async () => ok(ended({ state: 'finished' })) }, { remembered: RUN_ID });
    await userEvent.click(await within(panel()).findByRole('button', { name: AGENT_COPY.runAgain }));
    expect(await screen.findByRole('button', { name: AGENT_COPY.start })).toBeTruthy();
    expect(held.items.size).toBe(0);
  });
});

describe('a run whose figures are not sent', () => {
  /** What the server answers for a run made under other access: the states, the reasons and the configured limits. */
  const withheld = (overrides: Partial<Status> = {}): Status => {
    const { elapsedMs: _elapsed, ...status } = statusOf(
      { usage: { reads: { limit: 40 }, timeMs: { limit: 300000 }, steps: { limit: 20 }, rows: { limit: 2000 } }, ...overrides },
      overrides.steps ?? [
        { key: 'read-selection', producesLeads: false, state: 'done' },
        { key: 'widen', producesLeads: false, state: 'partial' },
        { key: 'rank-and-group', producesLeads: true, state: 'not run', reason: 'over-allowance' },
      ],
    );
    return status;
  };
  const EMPTY_FIGURE = /undefined|NaN|Reads \d|Time \d|0:00|rows read|Budget/;

  it('draws a run going with each phase and its state, and no budget, time or figure', async () => {
    draw({ getAgentRunStatus: async () => ok(withheld()) }, { remembered: RUN_ID });
    const steps = within(await screen.findByRole('list', { name: AGENT_COPY.stepsLabel }));
    expect(steps.getByText('Read the selection')).toBeTruthy();
    expect(steps.getByText('Not run · over limit')).toBeTruthy();
    expect(within(panel()).getByRole('button', { name: AGENT_COPY.cancel })).toBeTruthy();
    expect(panel().querySelector('.agent-figures, .agent-bar, .agent-time, .agent-box')).toBeNull();
    expect(panel().textContent).not.toMatch(EMPTY_FIGURE);
  });

  it('takes the time and the budget down once a later status stops sending them', async () => {
    const timers = manualTimers();
    const statuses = [statusOf(), withheld()];
    draw({ getAgentRunStatus: async () => ok((statuses.length > 1 ? statuses.shift() : statuses[0]) as Status) }, { remembered: RUN_ID, timers });
    await within(panel()).findByText(AGENT_COPY.budgetHeading);
    await act(async () => {
      timers.advance(POLL_INTERVAL_MS);
      await settle();
    });
    expect(panel().querySelector('.agent-figures, .agent-time, .agent-box')).toBeNull();
  });

  it('says how an ended run stopped from the limits and counts its phases, with no time', async () => {
    draw({ getAgentRunStatus: async () => ok(withheld({ state: 'cancelled', cause: 'cancelled-by-user' })) }, { remembered: RUN_ID });
    const words = CAUSE_WORDS['cancelled-by-user']({ reads: 40, timeMs: 300000, steps: 20, rows: 2000 });
    expect(await within(panel()).findByText(words.headline)).toBeTruthy();
    expect(screen.getByText('2 of 3 phases ran')).toBeTruthy();
    expect(panel().querySelector('.agent-figures')).toBeNull();
    expect(panel().textContent).not.toMatch(/undefined|NaN|0:00/);
  });
});

describe('the Checked list in each of its states, from the keyboard', () => {
  const version = { plan: PLAN.version };
  const items: readonly AgentCheckedListItem[] = [
    { checkId: 'read-selection', version, state: 'completed', figures: [{ kind: 'read', unit: 'entities', count: { value: 10, quality: 'exact' } }] },
    { checkId: 'widen', version, state: 'partial', notDone: ['read-budget'], figures: [] },
    { checkId: 'rank-and-group', version, state: 'not-run', reason: 'not-reached', reasonClass: 'execution', figures: [] },
  ];
  const listOf = (extra: Partial<AgentCheckedListResponse> = {}): AgentCheckedListResponse =>
    agentCheckedListResponseSchema.parse({ runId: RUN_ID, runState: 'finished', planVersion: PLAN.version, counts: { completed: 1, partial: 1, 'not-run': 1 }, items: extra.source === 'audit' ? items.map((item) => ({ ...item, figures: [] })) : items, ...extra });
  const audit = listOf({ runState: 'cancelled', source: 'audit' });
  const incomplete = listOf({ runState: 'failed', source: 'audit', incomplete: true });
  const full = listOf();
  const partial = listOf({ runState: 'limit-reached', resultKind: 'partial', limit: 'time' });
  const earlier = listOf({ planChanged: true, patternsChanged: true });
  const failure = (body: Record<string, unknown>): AgentCallResult<AgentCheckedListResponse> => ({ ok: false, failure: { retryable: false, traceId: 't', message: 'm', ...body } as unknown as ApiFailure });
  const STATES: readonly (readonly [string, () => Promise<AgentCallResult<AgentCheckedListResponse>>, readonly string[], string])[] = [
    ['loading', () => new Promise(() => undefined), [], '.checked-list-card-skeleton'],
    ['an error', async () => failure({ code: 'INTERNAL_ERROR' }), [AGENT_COPY.tryAgain], '.agent-banner-red'],
    ['not available', async () => failure({ code: 'NOT_FOUND' }), [], '.checked-list-unavailable'],
    ['not ended', async () => failure({ code: 'CONFLICT', retryable: true, details: { reason: 'run-not-ended' } }), [], '.checked-list-not-ended'],
    ['a list', async () => ok(full), [], '.checked-list-card'],
    ['a partial list', async () => ok(partial), [], '.checked-list-card'],
    ['an audit list', async () => ok(audit), [], '.checked-list-card'],
    ['an incomplete audit list', async () => ok(incomplete), [], '.checked-list-card'],
    ['a list of an earlier plan', async () => ok(earlier), [], '.checked-list-card'],
  ];

  it.each(STATES)("%s: the foot holds the list's lines only under a list; focus moves to the tab, the body adds no stop but its retry, and Escape closes the panel and gives the focus back to the header button", async (_, answer, stops, drawn) => {
    const { state, entries } = draw({ getAgentRunStatus: async () => ok(ended({ state: 'finished' })), getAgentRunCheckedList: answer }, { remembered: RUN_ID });
    const checkedList = createCheckedList({ getAgentRunCheckedList: answer, saveCheckedList: () => Promise.reject(new Error('no save is pressed here')), getSavedCheckedList: async () => ({ ok: false, failure: { code: 'NOT_FOUND', retryable: false, traceId: 't', message: 'm' } as unknown as ApiFailure }) });
    entries.register('checked-list', checkedList.body, checkedList.foot);
    act(() => state.presentation.setAgentOpen(true));
    (await within(panel()).findByRole('button', { name: AGENT_COPY.checkedList })).focus();
    await userEvent.keyboard('{Enter}');
    await act(settle);
    const tab = screen.getByRole('tab', { name: AGENT_COPY.checkedList });
    expect(document.activeElement).toBe(tab);
    const body = document.querySelector<HTMLElement>('.checked-list');
    expect(body?.querySelector(drawn)).not.toBeNull();
    expect(document.querySelector('.agent-foot .checked-list-foot') !== null).toBe(drawn === '.checked-list-card');
    expect(within(document.querySelector<HTMLElement>('.agent-foot') ?? document.body).queryByText(AGENT_COPY.nothingAdded) !== null).toBe(drawn !== '.checked-list-card');
    const visited: string[] = [];
    for (let step = 0; step < 12; step++) {
      await userEvent.tab();
      const active = document.activeElement as HTMLElement | null;
      if (active === null || active === tab || !panel().contains(active)) break;
      if (body?.contains(active) === true) visited.push(active.textContent);
    }
    expect(visited).toEqual(stops);
    const last = stops.length === 0 ? tab : within(body as HTMLElement).getByRole('button', { name: stops[stops.length - 1] });
    last.focus();
    await userEvent.keyboard('{Escape}');
    expect(state.presentation.view.getState().agentOpen).toBe(false);
    expect(document.activeElement).toBe(document.querySelector('.header-agent'));
  });
});

describe('an ended run shown again to a person for whom a type is restricted', () => {
  async function ended(restricted: boolean, run: Status['state'] = 'finished', leave: 'close' | 'saved' = 'close') {
    const read = vi.fn<ApiClient['getAgentRunStatus']>(async () => ok(under(statusOf({ state: run }), TAGS)));
    const held = storage();
    held.items.set(runMemoryKey(PRINCIPAL, 'inv-1'), RUN_ID);
    const state = loadedState();
    const record = heldRecord(state, { restricted, client: { getAiStatus: async () => ({ ok: true, value: { ...aiStatus({}), agent: { available: true } } }) } });
    await settle();
    const base = clientWith({ me: me(), aiStatus: { ...aiStatus({}), agent: { available: true } } });
    const client: ApiClient = { ...base, getAgentPlan: async () => ok(PLAN), getAgentRunStatus: read };
    const sessions = createRunSessions({ client, storage: held, timers: manualTimers(), newKey: () => 'k', sourceOf: () => state.investigation.getState().sourceId ?? undefined });
    const saved: SavedListBinding = { view: createStore(false), client: { getSavedCheckedList: () => new Promise(() => undefined) }, now: () => new Date(0) };
    const tree = () =>
      record.within(
        <ClientStateProvider state={state}>
          <AgentRunProvider value={{ sessions, entries: createRunViewEntryRegistry(), saved }}>
            <AgentPanel onClose={() => undefined} />
          </AgentRunProvider>
        </ClientStateProvider>,
      );
    const first = render(tree());
    await settle();
    let before: number;
    if (leave === 'close') {
      first.unmount();
      before = read.mock.calls.length;
      render(tree());
    } else {
      await act(async () => saved.view.setState(true));
      before = read.mock.calls.length;
      await act(async () => saved.view.setState(false));
    }
    await settle();
    return read.mock.calls.length - before;
  }

  it('is read from the server again before it is drawn', async () => {
    expect(await ended(true)).toBe(1);
  });

  it('is drawn from what was read where no type is restricted', async () => {
    expect(await ended(false)).toBe(0);
  });

  it('is read again when the person comes back from the saved list', async () => {
    expect(await ended(true, 'finished', 'saved')).toBe(1);
  });

  it('is read again while it is still going', async () => {
    expect(await ended(true, 'running')).toBe(1);
  });
});

describe('a run on screen when the record cannot be read', () => {
  it('draws nothing of its status until the record is read, and offers Try again', async () => {
    const held = storage();
    held.items.set(runMemoryKey(PRINCIPAL, 'inv-1'), RUN_ID);
    const state = loadedState();
    const record = heldRecord(state, { client: { getAiStatus: async () => ({ ok: true, value: { ...aiStatus({}), agent: { available: true } } }) } });
    await settle();
    const base = clientWith({ me: me(), aiStatus: { ...aiStatus({}), agent: { available: true } } });
    const client: ApiClient = { ...base, getAgentPlan: async () => ok(PLAN), getAgentRunStatus: async () => ok(under(statusOf({ state: 'finished' }), TAGS)) };
    const sessions = createRunSessions({ client, storage: held, timers: manualTimers(), newKey: () => 'k', sourceOf: () => state.investigation.getState().sourceId ?? undefined });
    render(
      record.within(
        <ClientStateProvider state={state}>
          <AgentRunProvider value={{ sessions, entries: createRunViewEntryRegistry() }}>
            <AgentPanel onClose={() => undefined} />
          </AgentRunProvider>
        </ClientStateProvider>,
      ),
    );
    await settle();
    const drawn = () => document.querySelector('.agent-body')?.textContent ?? '';
    const status = drawn();
    expect(status).not.toBe('');
    record.fail();
    await act(async () => record.readAgain());
    expect(screen.getByText(UNCHECKED_LINE)).toBeTruthy();
    expect(drawn()).toBe(`${UNCHECKED_LINE}Try again`);
    // nothing of the status is said either
    expect(panel().querySelector('p[role="status"]')?.textContent).toBe('');
    record.restore();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(drawn()).toBe(status);
  });
});

describe('the mark on the closed panel’s button', () => {
  it('goes while its source gives no tag, and comes back with the tag', async () => {
    const held = storage();
    held.items.set(runMemoryKey(PRINCIPAL, 'inv-1'), RUN_ID);
    const state = loadedState();
    const record = heldRecord(state, { client: { getAiStatus: async () => ({ ok: true, value: { ...aiStatus({}), agent: { available: true } } }) } });
    await settle();
    const base = clientWith({ me: me(), aiStatus: { ...aiStatus({}), agent: { available: true } } });
    const client: ApiClient = { ...base, getAgentPlan: async () => ok(PLAN), getAgentRunStatus: async () => ok(under(statusOf({ state: 'waiting' }), TAGS)), getAgentRunContinuation: () => new Promise(() => undefined) };
    const sessions = createRunSessions({ client, storage: held, timers: manualTimers(), newKey: () => 'k', sourceOf: () => state.investigation.getState().sourceId ?? undefined });
    render(
      record.within(
        <ShellDataProvider store={createShellData(client)}>
          <ClientStateProvider state={state}>
            <AgentRunProvider value={{ sessions, entries: createRunViewEntryRegistry() }}>
              <LookForMeControl />
            </AgentRunProvider>
          </ClientStateProvider>
        </ShellDataProvider>,
      ),
    );
    await settle();
    await settle();
    const described = () => screen.getByRole('button', { name: AGENT_COPY.title }).getAttribute('aria-describedby');
    expect(described()).toBe('agent-mark-words');
    await record.change(undefined);
    await settle();
    expect(described()).toBeNull();
    expect(document.querySelector('.agent-mark')).toBeNull();
    await record.change(TAGS);
    await settle();
    await settle();
    expect(described()).toBe('agent-mark-words');
  });
});

describe('a run status that names no access, for a person who signs in', () => {
  async function shownRun(untagged: boolean, runState: Status['state'] = 'finished') {
    const held = storage();
    held.items.set(runMemoryKey(PRINCIPAL, 'inv-1'), RUN_ID);
    const state = loadedState();
    const record = heldRecord(state, { client: { getAiStatus: async () => ({ ok: true, value: { ...aiStatus({}), agent: { available: true } } }) } });
    await settle();
    if (untagged) await record.change(undefined);
    const base = clientWith({ me: me(), aiStatus: { ...aiStatus({}), agent: { available: true } } });
    let tags: typeof TAGS | undefined;
    const read = vi.fn<ApiClient['getAgentRunStatus']>(async () => ok(under(statusOf({ state: runState }), tags)));
    const client: ApiClient = { ...base, getAgentPlan: async () => ok(PLAN), getAgentRunStatus: read };
    const sessions = createRunSessions({ client, storage: held, timers: manualTimers(), newKey: () => 'k', sourceOf: () => state.investigation.getState().sourceId ?? undefined });
    render(
      record.within(
        <ClientStateProvider state={state}>
          <AgentRunProvider value={{ sessions, entries: createRunViewEntryRegistry() }}>
            <AgentPanel onClose={() => undefined} />
          </AgentRunProvider>
        </ClientStateProvider>,
      ),
    );
    // one that names no access is read again twice before the person is asked to
    await settle();
    await settle();
    return { record, read, answerUnder: (next: typeof TAGS) => (tags = next) };
  }

  it('is read again once its source has a tag, where it was seen while there was none', async () => {
    const h = await shownRun(true);
    expect(screen.getByText(UNCHECKED_LINE)).toBeTruthy();
    const before = h.read.mock.calls.length;
    h.answerUnder(TAGS);
    await h.record.change(TAGS);
    await settle();
    expect(h.read.mock.calls.length).toBeGreaterThan(before);
    expect(screen.queryByText(UNCHECKED_LINE)).toBeNull();
  });

  it.each(['finished', 'running', 'waiting'] as const)('is not drawn under the record’s tag while the run is %s, and Try again reads it again', async (runState) => {
    const h = await shownRun(false, runState);
    expect(screen.getByText(UNCHECKED_LINE)).toBeTruthy();
    const before = h.read.mock.calls.length;
    h.answerUnder(TAGS);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(h.read.mock.calls.length).toBeGreaterThan(before);
    expect(screen.queryByText(UNCHECKED_LINE)).toBeNull();
  });
});

describe('the leads of a finished run, for a person for whom a type is restricted', () => {
  async function finished(restricted: boolean) {
    const held = storage();
    held.items.set(runMemoryKey(PRINCIPAL, 'inv-1'), RUN_ID);
    const state = loadedState();
    const record = heldRecord(state, { restricted, client: { getAiStatus: async () => ({ ok: true, value: { ...aiStatus({}), agent: { available: true } } }) } });
    await settle();
    const result = under({ runId: RUN_ID, state: 'finished', planVersion: 'plan-1', partial: false, usage: { reads: { used: 1, limit: 40 } }, bounds: { hops: 1, windowsDays: [] }, leads: [{}, {}, {}], leadsNotShown: { reason: 'limit' }, steps: [], patterns: [] }, TAGS);
    const base = clientWith({ me: me(), aiStatus: { ...aiStatus({}), agent: { available: true } } });
    const client: ApiClient = { ...base, getAgentPlan: async () => ok(PLAN), getAgentRunStatus: async () => ok(under(statusOf({ state: 'finished' }), TAGS)), getAgentRunResult: async () => ({ ok: true, value: result }) as never };
    const sessions = createRunSessions({ client, storage: held, timers: manualTimers(), newKey: () => 'k', sourceOf: () => 'a' });
    const entries = createRunViewEntryRegistry();
    entries.register('leads', () => <p>the leads</p>);
    render(
      record.within(
        <ClientStateProvider state={state}>
          <AgentRunProvider value={{ sessions, entries }}>
            <AgentPanel onClose={() => undefined} />
          </AgentRunProvider>
        </ClientStateProvider>,
      ),
    );
    await settle();
    await settle();
  }

  it('says their number where no type is restricted', async () => {
    await finished(false);
    expect(panel().textContent).toContain('≥ 3 leads, ranked');
  });

  it('says no number of them, in the headline or on their tab', async () => {
    await finished(true);
    expect((await within(panel()).findByRole('tab', { name: AGENT_COPY.leads })).textContent).toBe(AGENT_COPY.leads);
    expect(panel().textContent).not.toMatch(/leads, ranked|≥/);
  });
});
