import type { AgentPlanResponse, AgentRunStatusResponse } from '@neburyx/contracts';
import type { RunMemory, Timers } from './run-session.js';

export const RUN_ID = '0192f000-0000-7000-8000-000000000001';
export const OTHER_RUN_ID = '0192f000-0000-7000-8000-000000000002';

type Step = AgentRunStatusResponse['steps'][number];

export const PLAN: AgentPlanResponse = {
  version: 'plan-1',
  steps: [
    { key: 'read-selection', producesLeads: false },
    { key: 'widen', producesLeads: false },
    { key: 'rank-and-group', producesLeads: true },
  ],
  limits: { reads: 40, timeMs: 300000, steps: 20, rows: 2000, references: 25 },
};

/** A status of a run, running by default, with the plan's steps. */
export function statusOf(overrides: Partial<AgentRunStatusResponse> = {}, steps?: readonly Step[]): AgentRunStatusResponse {
  return {
    runId: RUN_ID,
    state: 'running',
    partial: false,
    elapsedMs: 1000,
    usage: { reads: { used: 2, limit: 40 }, timeMs: { used: 1000, limit: 300000 }, steps: { used: 1, limit: 20 }, rows: { used: 10, limit: 2000 }, refusedSteps: 0, modelCalls: 0 },
    steps: [
      ...(steps ?? [
        { key: 'read-selection', producesLeads: false, state: 'done', count: { value: 10, quality: 'exact' } },
        { key: 'widen', producesLeads: false, state: 'running' },
        { key: 'rank-and-group', producesLeads: true, state: 'not run' },
      ]),
    ],
    ...overrides,
  };
}

/** Timers a test moves by hand: `advance` runs the callbacks that are due. */
export function manualTimers(): Timers & { advance(ms: number): void; pending(): number } {
  let now = 0;
  let next = 0;
  const due = new Map<number, { at: number; callback: () => void }>();
  return {
    now: () => now,
    setTimeout(callback, ms) {
      next += 1;
      due.set(next, { at: now + ms, callback });
      return next;
    },
    clearTimeout(handle) {
      if (typeof handle === 'number') due.delete(handle);
    },
    advance(ms) {
      now += ms;
      for (const [handle, entry] of [...due]) {
        if (entry.at > now) continue;
        due.delete(handle);
        entry.callback();
      }
    },
    pending: () => due.size,
  };
}

export function memoryOf(initial?: string): RunMemory & { held(): string | undefined } {
  let value = initial;
  return {
    read: () => value,
    write(runId) {
      value = runId;
    },
    clear() {
      value = undefined;
    },
    held: () => value,
  };
}

/** Lets the promises already settled run their callbacks. */
export const settle = async (): Promise<void> => {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
};
