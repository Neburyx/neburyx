import { describe, expect, it, vi } from 'vitest';
import { contentOf } from '../access/gate.js';
import type { AgentRunStatusResponse } from '@neburyx/contracts';
import type { AgentCallResult, ApiClient } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { manualTimers, memoryOf, OTHER_RUN_ID, PLAN, RUN_ID, settle, statusOf } from './agent-test-kit.js';
import { createRunSession, LOST_CONTACT_AFTER, POLL_INTERVAL_MS, startRefusalOf, type RunSession } from './run-session.js';

const INVESTIGATION = 'inv-1';
const BODY = { sourceId: 'a', selection: ['e:a:1'], mask: false };

type Status = AgentRunStatusResponse;

const ok = <T>(value: T): AgentCallResult<T> => ({ ok: true, value });
const unreachable = { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } as const;
const refused = (code: string, details?: Record<string, unknown>) => ({ ok: false, failure: { code, message: 'no', ...(details === undefined ? {} : { details }) } }) as never;
const sessionEnded = { ok: false, failure: { code: 'UNAUTHENTICATED', message: 'no' }, sessionEnded: true } as never;

function setup(overrides: Partial<ApiClient> = {}, remembered?: string) {
  const timers = manualTimers();
  const memory = memoryOf(remembered);
  let keys = 0;
  const client = fakeClient({ getAgentPlan: async () => ok(PLAN), ...overrides });
  const session: RunSession = createRunSession({ client, investigationId: INVESTIGATION, memory, timers, newKey: () => `key-${(keys += 1)}` });
  return { session, timers, memory, client };
}

const stage = (session: RunSession) => session.view.getState().stage;

describe('the refusal of a start', () => {
  it('names one kind for each code and reason the start route can answer, and no contact for a failure of the client', () => {
    expect(startRefusalOf({ failure: { code: 'NETWORK_UNAVAILABLE' } })).toEqual({ kind: 'no-contact' });
    expect(startRefusalOf({ failure: { code: 'CONFLICT', message: 'x', details: { reason: 'investigation-read-only' } } } as never)).toEqual({ kind: 'read-only' });
    expect(startRefusalOf({ failure: { code: 'CONFLICT', message: 'x', details: { reason: 'run-in-progress', runId: OTHER_RUN_ID } } } as never)).toEqual({
      kind: 'run-in-progress',
      runId: OTHER_RUN_ID,
    });
    expect(startRefusalOf({ failure: { code: 'CONFLICT', message: 'x', details: { reason: 'run-in-progress' } } } as never)).toEqual({ kind: 'run-in-progress' });
    expect(startRefusalOf({ failure: { code: 'CONFLICT', message: 'x' } } as never)).toEqual({ kind: 'key-conflict' });
    expect(startRefusalOf({ failure: { code: 'NOT_FOUND', message: 'x' } } as never)).toEqual({ kind: 'not-found' });
    expect(startRefusalOf({ failure: { code: 'ACCESS_DENIED', message: 'x' } } as never)).toEqual({ kind: 'access-denied' });
    expect(startRefusalOf({ failure: { code: 'SOURCE_UNAVAILABLE', message: 'x' } } as never)).toEqual({ kind: 'source-unavailable' });
    expect(startRefusalOf({ failure: { code: 'AUDIT_UNAVAILABLE', message: 'x' } } as never)).toEqual({ kind: 'audit-unavailable' });
    expect(startRefusalOf({ failure: { code: 'INVALID_REQUEST', message: 'x' } } as never)).toEqual({ kind: 'invalid-request' });
    expect(startRefusalOf({ failure: { code: 'INTERNAL_ERROR', message: 'x' } } as never)).toEqual({ kind: 'internal-error' });
    expect(startRefusalOf({ failure: { code: 'INTERNAL_ERROR', message: 'x' }, sessionEnded: true } as never)).toEqual({ kind: 'session-ended' });
  });
});

describe('a start', () => {
  it('shows the refusal and stays ready, and follows nothing', async () => {
    const { session, memory } = setup({ startAgentRun: async () => refused('CONFLICT', { reason: 'investigation-read-only' }) });
    session.start(BODY);
    expect(stage(session)).toEqual({ kind: 'ready', starting: true });
    await settle();
    expect(stage(session)).toEqual({ kind: 'ready', starting: false, refusal: { kind: 'read-only' } });
    expect(memory.held()).toBeUndefined();
  });

  it('sends the same key again only after an answer that was not kept and with the same body', async () => {
    const start = vi.fn<ApiClient['startAgentRun']>(async () => unreachable);
    const { session } = setup({ startAgentRun: start });
    session.start(BODY);
    await settle();
    session.start(BODY);
    await settle();
    session.start({ ...BODY, mask: true });
    await settle();
    expect(start.mock.calls.map((call) => call[2])).toEqual(['key-1', 'key-1', 'key-2']);
  });

  it('sends a new key after a refusal the server kept', async () => {
    const start = vi.fn<ApiClient['startAgentRun']>(async () => refused('INVALID_REQUEST'));
    const { session } = setup({ startAgentRun: start });
    session.start(BODY);
    await settle();
    session.start(BODY);
    await settle();
    expect(start.mock.calls.map((call) => call[2])).toEqual(['key-1', 'key-2']);
  });

  it('sends nothing while a start is on its way', async () => {
    const start = vi.fn<ApiClient['startAgentRun']>(() => new Promise(() => undefined));
    const { session } = setup({ startAgentRun: start });
    session.start(BODY);
    session.start(BODY);
    await settle();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('ends in the session-ended view on a 401', async () => {
    const { session } = setup({ startAgentRun: async () => sessionEnded });
    session.start(BODY);
    await settle();
    expect(stage(session)).toEqual({ kind: 'ready', starting: false, refusal: { kind: 'session-ended' } });
  });

  it('follows the run it started, remembers its ID, and reads its status', async () => {
    const { session, memory } = setup({ startAgentRun: async () => ok({ runId: RUN_ID }) as never, getAgentRunStatus: async () => ok(statusOf()) });
    session.start(BODY);
    await settle();
    expect(memory.held()).toBe(RUN_ID);
    const now = stage(session);
    expect(now.kind === 'following' && now.status?.state).toBe('running');
  });
});

describe('following a run', () => {
  it('says contact is lost after three failed reads in a row, keeps the last status, and reads again at once on Check again', async () => {
    const answers: Array<AgentCallResult<Status>> = [ok(statusOf()), unreachable, unreachable, unreachable, ok(statusOf({ elapsedMs: 5000 }))];
    const read = vi.fn<ApiClient['getAgentRunStatus']>(async () => answers.shift() ?? unreachable);
    const { session, timers } = setup({ getAgentRunStatus: read }, RUN_ID);
    session.open();
    await settle();
    for (let index = 0; index < LOST_CONTACT_AFTER; index += 1) {
      timers.advance(POLL_INTERVAL_MS);
      await settle();
    }
    const lost = stage(session);
    expect(lost.kind === 'following' && lost.failedPolls).toBe(LOST_CONTACT_AFTER);
    expect(lost.kind === 'following' && lost.status?.elapsedMs).toBe(1000);
    session.checkAgain();
    await settle();
    const back = stage(session);
    expect(back.kind === 'following' && back.failedPolls).toBe(0);
    expect(read).toHaveBeenCalledTimes(5);
  });

  it('reads once a second while the run goes and stops reading when it ends', async () => {
    const answers = [ok(statusOf()), ok(statusOf({ elapsedMs: 2000 })), ok(statusOf({ state: 'finished', cause: undefined, elapsedMs: 3000 }))];
    const read = vi.fn<ApiClient['getAgentRunStatus']>(async () => answers.shift() ?? unreachable);
    const { session, timers } = setup({ getAgentRunStatus: read }, RUN_ID);
    session.open();
    await settle();
    timers.advance(POLL_INTERVAL_MS - 1);
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    timers.advance(1);
    await settle();
    timers.advance(POLL_INTERVAL_MS);
    await settle();
    expect(read).toHaveBeenCalledTimes(3);
    expect(timers.pending()).toBe(0);
    expect(session.view.getState().endUnseen).toBe(true);
    session.markSeen();
    expect(session.view.getState().endUnseen).toBe(false);
  });

  it('does not mark a run unseen that had ended before the view first read it', async () => {
    const { session } = setup({ getAgentRunStatus: async () => ok(statusOf({ state: 'finished' })) }, RUN_ID);
    session.open();
    await settle();
    expect(session.view.getState().endUnseen).toBe(false);
  });

  it('shows the run as no longer available on NOT_FOUND and forgets it', async () => {
    const { session, memory } = setup({ getAgentRunStatus: async () => refused('NOT_FOUND') }, RUN_ID);
    session.open();
    await settle();
    expect(stage(session)).toEqual({ kind: 'gone' });
    expect(memory.held()).toBeUndefined();
  });

  it('stops reading and claims nothing on a 401', async () => {
    const { session, timers } = setup({ getAgentRunStatus: async () => sessionEnded }, RUN_ID);
    session.open();
    await settle();
    expect(stage(session)).toEqual({ kind: 'session-ended' });
    expect(timers.pending()).toBe(0);
  });

  it('drops the answer of a read made before Run again', async () => {
    let answer: ((value: AgentCallResult<Status>) => void) | undefined;
    const { session } = setup({ getAgentRunStatus: () => new Promise((resolve) => (answer = resolve)) }, RUN_ID);
    session.open();
    session.runAgain();
    answer?.(ok(statusOf()));
    await settle();
    expect(stage(session)).toEqual({ kind: 'ready', starting: false });
  });

  it('drops an older poll that answers after Check again, so a stale failure never overwrites a newer status', async () => {
    const pending: Array<(value: AgentCallResult<Status>) => void> = [];
    const answers: Array<AgentCallResult<Status>> = [ok(statusOf())];
    const { session, timers } = setup(
      {
        getAgentRunStatus: () => {
          const ready = answers.shift();
          return ready === undefined ? new Promise((resolve) => pending.push(resolve)) : Promise.resolve(ready);
        },
      },
      RUN_ID,
    );
    session.open();
    await settle();
    timers.advance(POLL_INTERVAL_MS);
    session.checkAgain();
    const [older, newer] = pending;
    newer?.(ok(statusOf({ elapsedMs: 4000 })));
    await settle();
    older?.(unreachable);
    await settle();
    const now = stage(session);
    expect(now.kind === 'following' && now.failedPolls).toBe(0);
    expect(now.kind === 'following' && now.status?.elapsedMs).toBe(4000);
  });

  it('holds the elapsed time while reads fail, and takes the server value on the next answer', async () => {
    const answers: Array<AgentCallResult<Status>> = [ok(statusOf({ elapsedMs: 1000 })), unreachable, unreachable, ok(statusOf({ elapsedMs: 1500 }))];
    const { session, timers } = setup({ getAgentRunStatus: async () => answers.shift() ?? unreachable }, RUN_ID);
    session.open();
    await settle();
    for (let index = 0; index < 3; index += 1) {
      timers.advance(POLL_INTERVAL_MS);
      await settle();
    }
    const now = stage(session);
    expect(now.kind === 'following' && now.anchor).toEqual({ ms: 1500, atMs: 3 * POLL_INTERVAL_MS, held: false });
  });

  it('reads nothing after it is disposed', async () => {
    const read = vi.fn<ApiClient['getAgentRunStatus']>(async () => ok(statusOf()));
    const { session, timers } = setup({ getAgentRunStatus: read }, RUN_ID);
    session.open();
    await settle();
    session.dispose();
    timers.advance(POLL_INTERVAL_MS * 3);
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('Cancel', () => {
  async function running(cancel: ApiClient['cancelAgentRun'], after: AgentCallResult<Status> = ok(statusOf())) {
    const answers = [ok(statusOf()), after];
    const made = setup({ getAgentRunStatus: async () => answers.shift() ?? after, cancelAgentRun: cancel }, RUN_ID);
    made.session.open();
    await settle();
    return made;
  }

  it('says Cancel failed when the cancel is not answered, and the run goes on', async () => {
    const { session } = await running(async () => unreachable);
    session.cancel();
    expect(stage(session).kind === 'following' && (stage(session) as { cancel: string }).cancel).toBe('pending');
    await settle();
    expect((stage(session) as { cancel: string }).cancel).toBe('failed');
  });

  it('shows cancelling until the status says the run ended, and reads the status at once', async () => {
    const { session } = await running(async () => ok({ runId: RUN_ID, outcome: 'cancelling', state: 'running' }));
    session.cancel();
    await settle();
    expect((stage(session) as { cancel: string }).cancel).toBe('cancelling');
  });

  it('says the run had already ended when Cancel came too late, and shows how it ended', async () => {
    const { session } = await running(async () => ok({ runId: RUN_ID, outcome: 'already-ended', state: 'finished' }), ok(statusOf({ state: 'finished' })));
    session.cancel();
    await settle();
    const now = stage(session);
    expect(now.kind === 'following' && now.alreadyEnded).toBe(true);
    expect(now.kind === 'following' && now.status?.state).toBe('finished');
  });

  it('keeps the ended status the cancel read when an older poll answers after it', async () => {
    const pending: Array<(value: AgentCallResult<Status>) => void> = [];
    const answers: Array<AgentCallResult<Status>> = [ok(statusOf())];
    const { session, timers } = setup(
      {
        getAgentRunStatus: () => {
          const ready = answers.shift();
          return ready === undefined ? new Promise((resolve) => pending.push(resolve)) : Promise.resolve(ready);
        },
        cancelAgentRun: async () => ok({ runId: RUN_ID, outcome: 'cancelling', state: 'running' }),
      },
      RUN_ID,
    );
    session.open();
    await settle();
    timers.advance(POLL_INTERVAL_MS);
    session.cancel();
    await settle();
    const [older, newer] = pending;
    newer?.(ok(statusOf({ state: 'cancelled', cause: 'cancelled-by-user' })));
    await settle();
    older?.(ok(statusOf()));
    await settle();
    const now = stage(session);
    expect(now.kind === 'following' && now.status?.state).toBe('cancelled');
    expect(timers.pending()).toBe(0);
  });

  it('sends one cancel however often it is pressed', async () => {
    const cancel = vi.fn<ApiClient['cancelAgentRun']>(() => new Promise(() => undefined));
    const { session } = await running(cancel);
    session.cancel();
    session.cancel();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe('opening a session', () => {
  it('reads the plan and shows the ready view when no run is remembered', async () => {
    const read = vi.fn<ApiClient['getAgentRunStatus']>();
    const { session } = setup({ getAgentRunStatus: read });
    session.open();
    await settle();
    expect(session.view.getState().plan).toEqual(PLAN);
    expect(stage(session)).toEqual({ kind: 'ready', starting: false });
    expect(read).not.toHaveBeenCalled();
  });

  it('follows the run a start refusal names, and Run again forgets it', async () => {
    const { session, memory } = setup({ getAgentRunStatus: async () => ok(statusOf({ runId: OTHER_RUN_ID })) });
    session.showRun(OTHER_RUN_ID);
    await settle();
    expect(memory.held()).toBe(OTHER_RUN_ID);
    session.runAgain();
    expect(memory.held()).toBeUndefined();
  });
});

describe('a run a start refusal named', () => {
  it('goes back to the refusal, offering no run, when the run cannot be read from this investigation', async () => {
    const { session, memory, timers } = setup({ getAgentRunStatus: async () => refused('NOT_FOUND') });
    session.showRun(OTHER_RUN_ID);
    await settle();
    expect(stage(session)).toEqual({ kind: 'ready', starting: false, refusal: { kind: 'run-in-progress' } });
    expect(memory.held()).toBeUndefined();
    expect(timers.pending()).toBe(0);
  });

  it('is shown as no longer available once it has been read', async () => {
    const answers: Array<AgentCallResult<Status>> = [ok(statusOf({ runId: OTHER_RUN_ID })), refused('NOT_FOUND')];
    const { session, timers } = setup({ getAgentRunStatus: async () => answers.shift() ?? unreachable });
    session.showRun(OTHER_RUN_ID);
    await settle();
    timers.advance(POLL_INTERVAL_MS);
    await settle();
    expect(stage(session)).toEqual({ kind: 'gone' });
  });
});

describe('the leads of a finished run', () => {
  const result = (leads: number, more: boolean) =>
    ({
      ok: true,
      value: {
        runId: RUN_ID,
        state: 'finished',
        planVersion: 'plan-1',
        partial: false,
        usage: { reads: { used: 1, limit: 40 } },
        bounds: { hops: 1, windowsDays: [] },
        leads: Array.from({ length: leads }, () => ({})),
        ...(more ? { leadsNotShown: { quality: 'unknown' } } : {}),
        steps: [],
        patterns: [],
      },
    }) as never;

  it('are read once from the result when the run is seen finished, and never for another ending', async () => {
    const read = vi.fn<ApiClient['getAgentRunResult']>(async () => result(4, true));
    const { session } = setup({ getAgentRunStatus: async () => ok(statusOf({ state: 'finished' })), getAgentRunResult: read }, RUN_ID);
    session.open();
    await settle();
    session.checkAgain();
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    const now = stage(session);
    expect(now.kind === 'following' && now.leads?.kind === 'shown' ? contentOf(now.leads.held) : undefined).toEqual({ shown: 4, moreNotShown: true });
    const cancelled = vi.fn<ApiClient['getAgentRunResult']>();
    const other = setup({ getAgentRunStatus: async () => ok(statusOf({ state: 'cancelled', cause: 'cancelled-by-user' })), getAgentRunResult: cancelled }, RUN_ID);
    other.session.open();
    await settle();
    expect(cancelled).not.toHaveBeenCalled();
  });

  it('are read when a limit stopped the run after its lead step, and not when it stopped before', async () => {
    const after = vi.fn<ApiClient['getAgentRunResult']>(async () => result(2, false));
    const stepsAfter = [
      { key: 'read-selection', producesLeads: false, state: 'done' },
      { key: 'rank-and-group', producesLeads: true, state: 'partial' },
    ] as const;
    const one = setup({ getAgentRunStatus: async () => ok(statusOf({ state: 'limit-reached', cause: 'time' }, stepsAfter)), getAgentRunResult: after }, RUN_ID);
    one.session.open();
    await settle();
    expect(after).toHaveBeenCalledTimes(1);
    const before = vi.fn<ApiClient['getAgentRunResult']>();
    const stepsBefore = [
      { key: 'read-selection', producesLeads: false, state: 'done' },
      { key: 'rank-and-group', producesLeads: true, state: 'not run' },
    ] as const;
    const two = setup({ getAgentRunStatus: async () => ok(statusOf({ state: 'limit-reached', cause: 'reads' }, stepsBefore)), getAgentRunResult: before }, RUN_ID);
    two.session.open();
    await settle();
    expect(before).not.toHaveBeenCalled();
  });

  it('are marked not read when the result is refused or out of reach, and end the view on a 401', async () => {
    const { session } = setup({ getAgentRunStatus: async () => ok(statusOf({ state: 'finished' })), getAgentRunResult: async () => refused('NOT_FOUND') }, RUN_ID);
    session.open();
    await settle();
    const now = stage(session);
    expect(now.kind === 'following' && now.leads).toEqual({ kind: 'not-read' });
    const ended = setup({ getAgentRunStatus: async () => ok(statusOf({ state: 'finished' })), getAgentRunResult: async () => sessionEnded }, RUN_ID);
    ended.session.open();
    await settle();
    expect(stage(ended.session)).toEqual({ kind: 'session-ended' });
  });
});
