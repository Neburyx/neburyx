import { act, cleanup, render, screen, within } from '@testing-library/react';
import { contentOf } from '../access/gate.js';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunContinuationResponse, AgentRunStatusResponse } from '@neburyx/contracts';
import type { AgentCallResult, ApiClient } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { CONTINUATION_UNAVAILABLE_SENTENCE, failureWords } from '../failure-words.js';
import { useStoreSelector } from '../state/store.js';
import { manualTimers, memoryOf, PLAN, RUN_ID, settle, statusOf } from './agent-test-kit.js';
import { AGENT_COPY, CALL_NOT_RUN_WORDS, STEP_REASON_WORDS } from './copy.js';
import { createRunSession, POLL_INTERVAL_MS, type RunSession } from './run-session.js';
import { RunView } from './run-view.js';

afterEach(cleanup);

type Status = AgentRunStatusResponse;
type Step = Status['steps'][number];
type Description = AgentRunContinuationResponse;

const WAIT_ID = '0192f000-0000-7000-8000-0000000000a1';
const LATER_WAIT_ID = '0192f000-0000-7000-8000-0000000000a2';
const LABEL = 'A pattern of the pack';

const ok = <T,>(value: T): AgentCallResult<T> => ({ ok: true, value });
const unreachable = { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } as const;
const refused = (code: string) => ({ ok: false, failure: { code, message: 'no' } }) as never;

const stepsWith = (patterns: Step): Step[] => [
  { key: 'read-selection', producesLeads: false, state: 'done', count: { value: 3, quality: 'exact' } },
  patterns,
  { key: 'rank-and-group', producesLeads: true, state: 'not run' },
];
const waiting = (): Status => statusOf({ state: 'waiting' }, stepsWith({ key: 'run-patterns', producesLeads: false, state: 'waiting' }));
const running = (patterns: Step = { key: 'run-patterns', producesLeads: false, state: 'running', count: { value: 4, quality: 'exact' } }): Status => statusOf({}, stepsWith(patterns));

function describedAs(overrides: Partial<Description> = {}): Description {
  return { runId: RUN_ID, waitId: WAIT_ID, stepKey: 'run-patterns', position: 2, label: LABEL, cost: { quality: 'maximum', reads: 12 }, readsLeft: 14, runTimeLeftMs: 150000, decideTimeLeftMs: 600000, decided: false, ...overrides };
}

function View({ session }: { readonly session: RunSession }) {
  const held = useStoreSelector(session.view, (state) => state);
  const { stage } = held;
  if (stage.kind !== 'following') return <p>{stage.kind}</p>;
  const { description, ...rest } = stage.continuation ?? {};
  const read = description === undefined ? undefined : contentOf(description.held);
  return (
    <RunView
      session={session}
      status={stage.status === undefined ? undefined : contentOf(stage.status.held)}
      anchor={stage.anchor}
      failedPolls={stage.failedPolls}
      cancel={stage.cancel}
      plan={held.plan}
      continuation={stage.continuation === undefined ? undefined : { ...rest, ...(read === undefined ? {} : { description: read }) }}
    />
  );
}

interface Script {
  readonly statuses?: Status[];
  readonly describe?: ApiClient['getAgentRunContinuation'];
  readonly decide?: ApiClient['decideAgentRun'];
}

async function draw(script: Script = {}) {
  const timers = manualTimers();
  const statuses = script.statuses ?? [waiting()];
  const decide = vi.fn<ApiClient['decideAgentRun']>(script.decide ?? (async () => ok({ accepted: true as const })));
  const describe = vi.fn<ApiClient['getAgentRunContinuation']>(script.describe ?? (async () => ok(describedAs())));
  const client = fakeClient({
    getAgentPlan: async () => ok(PLAN),
    getAgentRunStatus: async () => ok(statuses.length > 1 ? (statuses.shift() as Status) : (statuses[0] as Status)),
    getAgentRunContinuation: describe,
    decideAgentRun: decide,
  });
  const session = createRunSession({ client, investigationId: 'inv-1', memory: memoryOf(RUN_ID), timers, newKey: () => 'k' });
  render(<View session={session} />);
  await act(async () => {
    session.open();
    await settle();
  });
  const poll = async (): Promise<void> => {
    await act(async () => {
      timers.advance(POLL_INTERVAL_MS);
      await settle();
    });
  };
  return { session, decide, describe, poll, timers };
}

const card = () => screen.getByRole('group', { name: LABEL });
const confirmButton = () => screen.getByRole('button', { name: AGENT_COPY.confirmAndRun });
const declineButton = () => screen.getByRole('button', { name: AGENT_COPY.decline });
const slot = () => document.querySelector('[data-agent-slot="heavy-step"]');

describe('a decision on the waiting step, when it fails', () => {
  it.each(['confirm', 'decline'] as const)('sends one request with the wait ID for a double %s, and shows the busy state', async (decision) => {
    let answer: (value: AgentCallResult<{ accepted: true }>) => void = () => undefined;
    const { decide } = await draw({ decide: () => new Promise((resolve) => (answer = resolve)) });
    const button = decision === 'confirm' ? confirmButton() : declineButton();
    await userEvent.click(button);
    await userEvent.click(button);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide.mock.calls[0]?.slice(0, 3)).toEqual(['inv-1', RUN_ID, { waitId: WAIT_ID, decision }]);
    const busyName = decision === 'confirm' ? AGENT_COPY.confirming : AGENT_COPY.declining;
    const busy = within(card()).getByRole('button', { name: busyName });
    expect(busy.hasAttribute('disabled')).toBe(true);
    for (const other of within(card()).getAllByRole('button')) expect(other.hasAttribute('disabled')).toBe(true);
    expect(card().getAttribute('aria-busy')).toBe('true');
    expect(within(card()).getByRole('status').textContent).toBe(busyName);
    await act(async () => {
      answer(ok({ accepted: true }));
      await settle();
    });
  });

  it.each([['CONTINUATION_UNAVAILABLE', CONTINUATION_UNAVAILABLE_SENTENCE]])('shows the words of %s on a card with no buttons, which a later poll does not make live again', async (code, words) => {
    const { decide, poll } = await draw({ decide: async () => refused(code) });
    await userEvent.click(confirmButton());
    await settle();
    expect(screen.getByText(words)).toBeTruthy();
    expect(within(slot() as HTMLElement).queryAllByRole('button')).toEqual([]);
    await poll();
    expect(screen.getByText(words)).toBeTruthy();
    expect(within(slot() as HTMLElement).queryAllByRole('button')).toEqual([]);
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it('says a decision that could not be recorded was not run, brings the buttons back, never sends it again by itself, and resends the same wait ID by hand', async () => {
    const answers: AgentCallResult<{ accepted: true }>[] = [refused('AUDIT_UNAVAILABLE'), refused('AUDIT_UNAVAILABLE'), ok({ accepted: true })];
    const { decide, poll } = await draw({ decide: async () => answers.shift() ?? ok({ accepted: true }) });
    await userEvent.click(confirmButton());
    await settle();
    expect(within(card()).getByRole('alert').textContent).toBe(AGENT_COPY.decisionNotRecorded);
    expect(confirmButton().hasAttribute('disabled')).toBe(false);
    expect(declineButton().hasAttribute('disabled')).toBe(false);
    await poll();
    await poll();
    expect(decide).toHaveBeenCalledTimes(1);
    await userEvent.click(declineButton());
    await settle();
    expect(within(card()).getByRole('alert').textContent).toBe(AGENT_COPY.decisionNotRecorded);
    expect(confirmButton().hasAttribute('disabled')).toBe(false);
    await userEvent.click(confirmButton());
    await settle();
    expect(decide.mock.calls.map((call) => call[2])).toEqual([
      { waitId: WAIT_ID, decision: 'confirm' },
      { waitId: WAIT_ID, decision: 'decline' },
      { waitId: WAIT_ID, decision: 'confirm' },
    ]);
    expect(screen.getAllByText(AGENT_COPY.confirmed).length).toBe(2);
  });

  it('lets the lapse win over a decision that could not be recorded: the buttons go and the call reads as expired', async () => {
    const expired = running({ key: 'run-patterns', producesLeads: false, state: 'not run', reason: 'confirmation-expired', notRun: [{ position: 2, reason: 'confirmation-expired', label: LABEL }] });
    const { poll } = await draw({ statuses: [waiting(), waiting(), expired], decide: async () => refused('AUDIT_UNAVAILABLE') });
    await userEvent.click(confirmButton());
    await settle();
    expect(screen.getByText(AGENT_COPY.decisionNotRecorded)).toBeTruthy();
    await poll();
    expect(slot()).toBeNull();
    expect(screen.queryByRole('button', { name: AGENT_COPY.confirmAndRun })).toBeNull();
    expect(screen.queryByText(AGENT_COPY.decisionNotRecorded)).toBeNull();
    expect(screen.getByText(`${LABEL} · not run · confirmation expired`)).toBeTruthy();
  });

  it('says the run is no longer available when the decision answers NOT_FOUND', async () => {
    await draw({ decide: async () => refused('NOT_FOUND') });
    await userEvent.click(declineButton());
    await settle();
    expect(screen.getByText('gone')).toBeTruthy();
  });

  it('keeps the card live after a network failure, brings the buttons back, and sends the same wait ID on a retry', async () => {
    const answers: AgentCallResult<{ accepted: true }>[] = [unreachable, ok({ accepted: true })];
    const { decide } = await draw({ decide: async () => answers.shift() ?? ok({ accepted: true }) });
    await userEvent.click(confirmButton());
    await settle();
    expect(screen.getByRole('alert').textContent).toBe(AGENT_COPY.decisionNotSent);
    expect(confirmButton().hasAttribute('disabled')).toBe(false);
    expect(declineButton().hasAttribute('disabled')).toBe(false);
    await userEvent.click(confirmButton());
    await settle();
    expect(decide.mock.calls.map((call) => call[2])).toEqual([
      { waitId: WAIT_ID, decision: 'confirm' },
      { waitId: WAIT_ID, decision: 'confirm' },
    ]);
  });

  it('says the server failed, with the buttons back, for any other refusal', async () => {
    await draw({ decide: async () => refused('INTERNAL_ERROR') });
    await userEvent.click(confirmButton());
    await settle();
    expect(screen.getByRole('alert').textContent).toBe(failureWords({ code: 'INTERNAL_ERROR' }, '').text);
    expect(confirmButton().hasAttribute('disabled')).toBe(false);
  });

  it('draws the card again from the description of a later wait, and never sends the earlier wait ID', async () => {
    const descriptions = [describedAs(), describedAs({ waitId: LATER_WAIT_ID, label: 'Another pattern', position: 3 })];
    const { decide, poll } = await draw({ describe: async () => ok(descriptions.length > 1 ? (descriptions.shift() as Description) : (descriptions[0] as Description)) });
    expect(card()).toBeTruthy();
    await poll();
    expect(screen.queryByRole('group', { name: LABEL })).toBeNull();
    await userEvent.click(within(screen.getByRole('group', { name: 'Another pattern' })).getByRole('button', { name: AGENT_COPY.confirmAndRun }));
    await settle();
    expect(decide.mock.calls.map((call) => call[2])).toEqual([{ waitId: LATER_WAIT_ID, decision: 'confirm' }]);
  });

  it('drops the answer to a decision when the run no longer waits by the time it comes', async () => {
    let answer: (value: AgentCallResult<{ accepted: true }>) => void = () => undefined;
    const { poll } = await draw({ statuses: [waiting(), running()], decide: () => new Promise((resolve) => (answer = resolve)) });
    await userEvent.click(confirmButton());
    await poll();
    await act(async () => {
      answer(refused('CONTINUATION_UNAVAILABLE'));
      await settle();
    });
    expect(slot()).toBeNull();
    expect(screen.queryByText(CONTINUATION_UNAVAILABLE_SENTENCE)).toBeNull();
  });

  it.each([
    ['Cancel', statusOf({ state: 'cancelled', cause: 'cancelled-by-user' }, stepsWith({ key: 'run-patterns', producesLeads: false, state: 'not run' }))],
    ['the end of the window', running({ key: 'run-patterns', producesLeads: false, state: 'not run', reason: 'confirmation-expired', notRun: [{ position: 2, reason: 'confirmation-expired', label: LABEL }] })],
    ['another end', statusOf({ state: 'failed', cause: 'restart' }, stepsWith({ key: 'run-patterns', producesLeads: false, state: 'not run' }))],
  ])('takes the card away after %s', async (_, after) => {
    const { poll } = await draw({ statuses: [waiting(), after] });
    expect(card()).toBeTruthy();
    await poll();
    expect(screen.queryByRole('group', { name: LABEL })).toBeNull();
    expect(slot()).toBeNull();
    expect(screen.queryByText(AGENT_COPY.stepWaiting)).toBeNull();
  });
});

describe('the waiting step', () => {
  it('draws the card in the slot under the waiting phase only, with the label, the declared cost, the reads left and the time left to decide', async () => {
    await draw();
    const host = slot() as HTMLElement;
    expect(host.closest('li')?.textContent).toContain('Run the mapped patterns');
    expect(host.closest('li')?.querySelector('.agent-step-detail')?.textContent).toBe('Waiting for you');
    expect(within(host).getByText(LABEL)).toBeTruthy();
    expect(within(host).getByText('This check reads wider than a normal one. It needs', { exact: false }).textContent).toBe(
      'This check reads wider than a normal one. It needs up to 12 reads · maximum; 14 reads are left.',
    );
    expect(within(host).getByText('up to 12 reads · maximum').tagName).toBe('STRONG');
    expect(within(host).getByText(/^It runs once/).textContent).toBe(
      'It runs once, on the reads that are left, not on a new budget. The time limit is paused while you decide. Decline skips this check and the run goes on. The confirmation lapses if you cancel the run, after 10:00, or if the server restarts.',
    );
    expect(document.querySelectorAll('[data-agent-slot]').length).toBe(1);
  });

  it('counts the time left to decide down on the local clock between reads of the description', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const answers = [ok(describedAs({ decideTimeLeftMs: 90000 }))];
      const { timers } = await draw({ describe: () => (answers.length > 0 ? Promise.resolve(answers.shift() as AgentCallResult<Description>) : new Promise(() => undefined)) });
      expect(screen.getByText(/after 1:30,/)).toBeTruthy();
      await act(async () => {
        timers.advance(30000);
        await settle();
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByText(/after 1:00,/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says only that the check reads wider where the description sends no cost or reads left, and can still be decided', async () => {
    const { readsLeft: _left, runTimeLeftMs: _time, cost: _cost, ...rest } = describedAs();
    const { decide } = await draw({ describe: async () => ok(rest) });
    expect(within(card()).getByText('This check reads wider than a normal one.')).toBeTruthy();
    expect(card().textContent).not.toMatch(/reads? (is|are) left|maximum|not known|undefined|NaN/);
    await userEvent.click(confirmButton());
    expect(decide).toHaveBeenCalledOnce();
  });

  it('says the cost is not known when the description declares none, and has no title when the pack gives no label', async () => {
    const { label: _label, position: _position, ...rest } = describedAs({ readsLeft: 1 });
    const { cost: _cost, ...plain } = rest;
    await draw({ describe: async () => ok(plain) });
    const host = slot() as HTMLElement;
    expect(within(host).getByText(/^This check reads wider/).textContent).toBe('This check reads wider than a normal one. Its cost is not known. 1 read is left.');
    expect(screen.getByRole('group', { name: AGENT_COPY.stepWaiting })).toBeTruthy();
    expect(within(host).queryByText(LABEL)).toBeNull();
  });

  it('shows placeholder bars and no figure while the description is read', async () => {
    await draw({ describe: () => new Promise(() => undefined) });
    const host = slot() as HTMLElement;
    expect(host.textContent).toBe(AGENT_COPY.readingStep);
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(host.querySelectorAll('.agent-confirm-bar').length).toBe(2);
    expect(within(host).queryAllByRole('button')).toEqual([]);
  });

  it('shows the accepted words with no buttons while the run still waits, and the step line from the status once it runs', async () => {
    const { poll } = await draw({ statuses: [waiting(), waiting(), running()] });
    await userEvent.click(confirmButton());
    await settle();
    expect(screen.getAllByText(AGENT_COPY.confirmed).length).toBe(2);
    expect(screen.getByText(AGENT_COPY.updatesItself)).toBeTruthy();
    expect(within(slot() as HTMLElement).queryAllByRole('button')).toEqual([]);
    await poll();
    expect(slot()).toBeNull();
    expect(screen.getByText('4 rows read so far · exact')).toBeTruthy();
  });

  it('keeps the busy state of a decline answered while the run still waits, with no deadline', async () => {
    await draw({ statuses: [waiting()] });
    await userEvent.click(declineButton());
    await settle();
    const declining = within(card()).getByRole('button', { name: AGENT_COPY.declining });
    expect(declining.hasAttribute('disabled')).toBe(true);
    expect(card().getAttribute('aria-busy')).toBe('true');
    expect(within(card()).getByRole('status').textContent).toBe(AGENT_COPY.declining);
    expect(within(card()).queryByText(/^It runs once/)).toBeNull();
  });

  it('draws a wait decided outside this panel with no buttons and no deadline, and says it updates by itself', async () => {
    await draw({ describe: async () => ok(describedAs({ decided: true })) });
    expect(within(card()).queryAllByRole('button')).toEqual([]);
    expect(within(card()).getByText(AGENT_COPY.updatesItself)).toBeTruthy();
    expect(within(card()).queryByText(/^It runs once/)).toBeNull();
    expect(within(card()).queryByText(AGENT_COPY.confirmed)).toBeNull();
  });

  it.each([
    ['accepted', async () => ok({ accepted: true as const }), AGENT_COPY.confirmed, 'status'],
    ['CONTINUATION_UNAVAILABLE', async () => refused('CONTINUATION_UNAVAILABLE'), CONTINUATION_UNAVAILABLE_SENTENCE, 'alert'],
    ['AUDIT_UNAVAILABLE', async () => refused('AUDIT_UNAVAILABLE'), AGENT_COPY.decisionNotRecorded, 'alert'],
  ] as const)('announces the outcome of a decision that is %s', async (_, decide, words, role) => {
    await draw({ decide: decide as ApiClient['decideAgentRun'] });
    await userEvent.click(confirmButton());
    await settle();
    expect(within(slot() as HTMLElement).getByRole(role).textContent).toBe(words);
  });

  it('does not take the focus, announces the wait politely, orders Cancel, Confirm and run and Decline by Tab, and keeps the focus on the card after a decision', async () => {
    await draw({ statuses: [waiting()], decide: () => new Promise(() => undefined) });
    expect(document.activeElement).toBe(document.body);
    const live = screen.getByText(AGENT_COPY.stepWaiting);
    expect(live.getAttribute('aria-live')).toBe('polite');
    await userEvent.tab();
    expect(document.activeElement?.textContent).toBe(AGENT_COPY.cancel);
    await userEvent.tab();
    expect(document.activeElement).toBe(confirmButton());
    await userEvent.tab();
    expect(document.activeElement).toBe(declineButton());
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(card());
  });
});

describe('a call of the step that did not run', () => {
  it('reads as declined, by the label, with the frame sentence, and the run goes on', async () => {
    const declined = running({ key: 'run-patterns', producesLeads: false, state: 'not run', reason: 'declined', notRun: [{ position: 2, reason: 'declined', label: LABEL }] });
    const { poll, decide } = await draw({ statuses: [waiting(), declined] });
    await userEvent.click(declineButton());
    await settle();
    await poll();
    expect(decide.mock.calls[0]?.[2]).toEqual({ waitId: WAIT_ID, decision: 'decline' });
    expect(screen.getByText(`${LABEL} · not run · declined`)).toBeTruthy();
    expect(screen.getByText(CALL_NOT_RUN_WORDS.declined.sentence as string)).toBeTruthy();
    expect(screen.queryByText(STEP_REASON_WORDS.declined)).toBeNull();
    expect(screen.getByText('Running')).toBeTruthy();
  });

  it('keeps the state of the calls that ran on the phase line, with the declined call below it', async () => {
    await draw({ statuses: [running({ key: 'run-patterns', producesLeads: false, state: 'running', count: { value: 4, quality: 'exact' }, notRun: [{ position: 1, reason: 'declined', label: LABEL }] })] });
    const line = screen.getByText('Run the mapped patterns').closest('li') as HTMLElement;
    expect(within(line).getByText('4 rows read so far · exact')).toBeTruthy();
    expect(within(line).getByText(`${LABEL} · not run · declined`)).toBeTruthy();
  });

  it('reads a lapsed call as confirmation expired, by the phase name where the label is not given, and never as found nothing', async () => {
    await draw({ statuses: [running({ key: 'run-patterns', producesLeads: false, state: 'not run', reason: 'confirmation-expired', notRun: [{ position: 2, reason: 'confirmation-expired' }] })] });
    const line = screen.getByText('Run the mapped patterns').closest('li') as HTMLElement;
    expect(within(line).getByText('Run the mapped patterns · not run · confirmation expired')).toBeTruthy();
    expect(within(line).getByText(CALL_NOT_RUN_WORDS['confirmation-expired'].sentence as string)).toBeTruthy();
    expect(line.textContent).not.toMatch(/found nothing|Nothing stood out/i);
  });
});
