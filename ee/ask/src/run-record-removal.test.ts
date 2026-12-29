import type { AuditEvent, AuditSink, RunRecordRemovalContext } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryAgentRunStore, type AgentRunStore } from './agent-run/index.js';
import { createMemoryAssistantRunStore, type AssistantRunStore } from './assistant/run-store.js';
import { createMemorySummaryRunStore, type SummaryRunStore } from './case-summary/run-store.js';
import type { RunRow } from './agent-run/model.js';
import { openRunRecordRemoval, type RunRecordRemovalOptions } from './run-record-removal.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-15T12:00:00Z');
const ALL_TABLES = ['summary_runs', 'assistant_runs', 'agent_runs'];
const BASE = { actorId: 'a', sourceId: 's', traceId: 't', settings: {} };
const idOf = (n: number): string => `00000000-0000-7000-8000-00000000000${n}`;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

interface Over {
  readonly env?: Record<string, string>;
  readonly tables?: readonly string[] | (() => Promise<readonly string[]>);
  readonly summaries?: Partial<SummaryRunStore>;
  readonly turns?: Partial<AssistantRunStore>;
  readonly agents?: Partial<AgentRunStore>;
}

async function opened(over: Over = {}) {
  const warnings: unknown[] = [];
  const events: AuditEvent[] = [];
  const sink = { record: async (event: AuditEvent) => void events.push(event) } as unknown as AuditSink;
  const summaries = createMemorySummaryRunStore();
  const turns = createMemoryAssistantRunStore();
  const agents = createMemoryAgentRunStore();
  const expired = vi.fn(agents.expired);
  const cutoffs = { summary: [] as Date[], assistant: [] as Date[] };
  const closed: string[] = [];
  // one record of each kind a day older than the default age and one a day younger
  for (const [n, days] of [[1, 31], [2, 29]] as const) {
    await summaries.begin({ ...BASE, id: idOf(n), startedAt: new Date(NOW - days * DAY) });
    await turns.begin({ ...BASE, id: idOf(n), startedAt: new Date(NOW - days * DAY) });
  }
  const tables = over.tables ?? ALL_TABLES;
  const context: RunRecordRemovalContext = {
    env: over.env ?? {},
    durable: sink,
    queued: sink,
    logger: { warn: (...args: unknown[]) => void warnings.push(args) },
    databaseUrl: 'postgres://app@db.example.test:5432/neburyx',
    poolSize: 1,
    connectionTimeoutMs: 100,
    statementTimeoutMs: 100,
    queryTimeoutMs: 100,
    newId: () => 'id',
    onConnectionError: () => undefined,
  };
  const options: RunRecordRemovalOptions = {
    now: () => NOW,
    intervalMs: 1000,
    tables: typeof tables === 'function' ? tables : () => Promise.resolve(tables),
    summaryRunStore: () => ({ ...summaries, removeStartedBefore: async (moment) => (cutoffs.summary.push(moment), summaries.removeStartedBefore(moment)), close: async () => void closed.push('summaries'), ...over.summaries }),
    assistantRunStore: () => ({ ...turns, removeStartedBefore: async (moment) => (cutoffs.assistant.push(moment), turns.removeStartedBefore(moment)), close: async () => void closed.push('turns'), ...over.turns }),
    agentRunStore: () => ({ ...agents, expired, close: async () => void closed.push('agents'), ...over.agents }),
    auditReader: () => ({ read: async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 }), close: async () => void closed.push('reader') }),
  };
  const removal = openRunRecordRemoval(context, options);
  await vi.advanceTimersByTimeAsync(0);
  const left = () => ({ summary: summaries.runs.map((run) => run.id), assistant: turns.runs.map((run) => run.id) });
  return { removal, warnings, events, expired, cutoffs, closed, left };
}

const YOUNG = { summary: [idOf(2)], assistant: [idOf(2)] };

describe('the removal of old run records, whatever the AI settings say', () => {
  it.each([
    ['nothing set at all, so no provider key', {}],
    ['the assistant off', { NEBURYX_ASK_API_KEY: 'k', NEBURYX_ASSISTANT_ENABLED: 'off' }],
    ['the summary off', { NEBURYX_ASK_API_KEY: 'k', NEBURYX_SUMMARY_ENABLED: 'off' }],
    ['Ask off', { NEBURYX_ASK_API_KEY: 'k', NEBURYX_ASK_ENABLED: 'off' }],
    ['the agent off', { NEBURYX_ASK_API_KEY: 'k', NEBURYX_AGENT_ENABLED: 'off' }],
    ['every switch off and no key', { NEBURYX_ASK_ENABLED: 'off', NEBURYX_SUMMARY_ENABLED: 'off', NEBURYX_ASSISTANT_ENABLED: 'off', NEBURYX_AGENT_ENABLED: 'off' }],
  ])('runs at once with %s', async (_name, env) => {
    const { removal, left, cutoffs, expired, warnings } = await opened({ env });
    expect(left()).toEqual(YOUNG);
    expect(cutoffs).toEqual({ summary: [new Date(NOW - 30 * DAY)], assistant: [new Date(NOW - 30 * DAY)] });
    expect(expired).toHaveBeenCalledTimes(1);
    expect(warnings).toEqual([]);
    await removal.close();
  });

  it('runs at once with a cutoff of the retention period, 30 days by default', async () => {
    const { removal, cutoffs, left } = await opened();
    expect(cutoffs).toEqual({ summary: [new Date(NOW - 30 * DAY)], assistant: [new Date(NOW - 30 * DAY)] });
    expect(left()).toEqual(YOUNG);
    await removal.close();
  });

  it('takes a backlog of agent runs batch after batch in one pass', async () => {
    const batches = [['r1'], ['r2'], []].map((ids) => ids.map((id) => ({ id, state: 'finished', expiryLogged: true }) as unknown as RunRow));
    const expired = vi.fn(async () => batches.shift() ?? []);
    const removed: string[] = [];
    const { removal } = await opened({
      agents: {
        expired,
        removeExpired: async (ids) => {
          removed.push(...ids);
          return ids.map((id) => ({ id }) as RunRow);
        },
      },
    });
    expect(removed).toEqual(['r1', 'r2']);
    expect(expired).toHaveBeenCalledTimes(3);
    await removal.close();
  });

  it('takes no further batch of agent runs once it is closed', async () => {
    let release: () => void = () => undefined;
    const row = { id: 'r1', state: 'finished', expiryLogged: true } as unknown as RunRow;
    const expired = vi.fn(async () => [row]);
    const removeExpired = () =>
      new Promise<RunRow[]>((resolve) => {
        release = () => resolve([row]);
      });
    const { removal } = await opened({ agents: { expired, removeExpired } });
    const closing = removal.close();
    release();
    await closing;
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('logs a fixed line when the removal of agent runs fails, which the agent itself only records', async () => {
    const { removal, warnings, events, left } = await opened({ agents: { expired: () => Promise.reject(new Error('permission denied for table')) } });
    expect(warnings).toEqual([[{ event: 'agent-runs.removal_failed' }, 'the removal of old agent run records failed']]);
    expect(events.map((event) => event.action)).toEqual(['agent.run.removal-failed']);
    expect(left()).toEqual(YOUNG);
    await removal.close();
  });

  it('uses the retention days each setting names', async () => {
    const { removal, cutoffs } = await opened({ env: { NEBURYX_SUMMARY_RUN_RETENTION_DAYS: '7', NEBURYX_ASSISTANT_RUN_RETENTION_DAYS: '90' } });
    expect(cutoffs).toEqual({ summary: [new Date(NOW - 7 * DAY)], assistant: [new Date(NOW - 90 * DAY)] });
    await removal.close();
  });

  it.each(['soon', '0', '30d'])('removes nothing of a kind whose retention setting is %j, warns without the value, and removes the other kind', async (value) => {
    const { removal, left, warnings } = await opened({ env: { NEBURYX_ASSISTANT_RUN_RETENTION_DAYS: value } });
    expect(left()).toEqual({ summary: [idOf(2)], assistant: [idOf(1), idOf(2)] });
    expect(warnings).toEqual([[{ event: 'assistant-runs.retention_unreadable' }, 'the retention setting of old assistant turn records cannot be read, so none are removed']]);
    await removal.close();
  });

  it('keeps a run that started exactly at the cutoff and removes one that started a moment before', async () => {
    const store = createMemorySummaryRunStore();
    await store.begin({ ...BASE, id: idOf(3), startedAt: new Date(NOW - 30 * DAY - 1) });
    await store.begin({ ...BASE, id: idOf(4), startedAt: new Date(NOW - 30 * DAY) });
    const { removal } = await opened({ summaries: { removeStartedBefore: store.removeStartedBefore } });
    expect(store.runs.map((run) => run.id)).toEqual([idOf(4)]);
    await removal.close();
  });

  it('asks nothing of a kind whose table the database does not have', async () => {
    const { removal, left, cutoffs, expired, warnings } = await opened({ tables: ['assistant_runs'] });
    expect(left()).toEqual({ summary: [idOf(1), idOf(2)], assistant: [idOf(2)] });
    expect(cutoffs.summary).toEqual([]);
    expect(expired).not.toHaveBeenCalled();
    expect(warnings).toEqual([]);
    await removal.close();
  });

  it('runs again on the interval, and stops when it is closed', async () => {
    const { removal, cutoffs, closed } = await opened();
    await vi.advanceTimersByTimeAsync(2000);
    expect(cutoffs.assistant).toHaveLength(3);
    await removal.close();
    await removal.close();
    await vi.advanceTimersByTimeAsync(5000);
    expect(cutoffs.assistant).toHaveLength(3);
    expect(closed.sort()).toEqual(['agents', 'reader', 'summaries', 'turns']);
  });

  it('logs one fixed line, holding nothing of the failure, when a removal fails, and goes on to the other kinds', async () => {
    const { removal, warnings, left, expired } = await opened({ summaries: { removeStartedBefore: () => Promise.reject(new Error('password for actor X failed')) } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(left().assistant).toEqual([idOf(2)]);
    expect(expired).toHaveBeenCalledTimes(2);
    expect(warnings).toEqual(Array(2).fill([{ event: 'summary-runs.removal_failed' }, 'the removal of old case summary records failed']));
    await removal.close();
  });

  it('logs and tries again when the database cannot say which tables it has', async () => {
    let asked = 0;
    const { removal, warnings, left } = await opened({ tables: () => (++asked === 1 ? Promise.reject(new Error('down')) : Promise.resolve(ALL_TABLES)) });
    expect(warnings).toEqual([[{ event: 'run-records.removal_failed' }, 'the removal of old run records failed']]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(left()).toEqual(YOUNG);
    await removal.close();
  });

  it('starts no second pass while one is under way, and closes only when it has ended', async () => {
    let release: () => void = () => undefined;
    let asked = 0;
    const { removal, closed } = await opened({
      tables: () => {
        asked += 1;
        return new Promise((resolve) => {
          release = () => resolve([]);
        });
      },
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked).toBe(1);
    const closing = removal.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toEqual([]);
    release();
    await closing;
    expect(closed).toHaveLength(4);
  });
});
