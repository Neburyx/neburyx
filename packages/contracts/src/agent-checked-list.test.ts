import { describe, expect, it } from 'vitest';
import { AGENT_CHECK_FIGURE_KINDS, agentCheckFigureSchema, agentCheckedListItemSchema, agentCheckedListResponseSchema } from './agent-checked-list.js';

const exact = (value: number) => ({ quality: 'exact' as const, value });

/** One valid figure of each kind. */
const VALID = {
  fixed: { kind: 'fixed', unit: 'patterns', count: exact(4) },
  read: { kind: 'read', unit: 'relationships', count: exact(18) },
  source: { kind: 'source', unit: 'unread', count: { quality: 'lowerBound', value: 25 } },
  finding: { kind: 'finding', unit: 'leads', count: exact(3), withinInput: true },
  work: { kind: 'work', unit: 'starts', count: exact(3), of: 4 },
} as const;

const completed = (figures: unknown[]) => ({ checkId: 'widen', version: { plan: 'plan.1' }, state: 'completed', figures });

describe('a checked list figure', () => {
  it('parses one of each kind', () => {
    for (const kind of AGENT_CHECK_FIGURE_KINDS) expect(agentCheckFigureSchema.safeParse(VALID[kind]).success).toBe(true);
  });

  it('refuses a figure with no kind, an unknown kind or a field outside the contract', () => {
    const { kind: _kind, ...noKind } = VALID.read;
    expect(agentCheckFigureSchema.safeParse(noKind).success).toBe(false);
    expect(agentCheckFigureSchema.safeParse({ ...VALID.read, kind: 'total' }).success).toBe(false);
    expect(agentCheckFigureSchema.safeParse({ ...VALID.read, value: 'x' }).success).toBe(false);
    expect(agentCheckedListItemSchema.safeParse(completed([noKind])).success).toBe(false);
  });

  it('refuses what parses but breaks a rule of its kind', () => {
    expect(agentCheckFigureSchema.safeParse({ ...VALID.source, count: exact(25) }).success).toBe(false);
    expect(agentCheckFigureSchema.safeParse({ ...VALID.read, unit: 'leads' }).success).toBe(false);
    expect(agentCheckFigureSchema.safeParse({ ...VALID.work, of: 2 }).success).toBe(false);
    expect(agentCheckFigureSchema.safeParse({ ...VALID.read, of: 20 }).success).toBe(false);
    expect(agentCheckFigureSchema.safeParse({ ...VALID.read, withinInput: true }).success).toBe(false);
    expect(agentCheckFigureSchema.safeParse({ ...VALID.work, count: { quality: 'unknown' } }).success).toBe(false);
  });
});

describe('a checked list item and its header', () => {
  it('asks a partial check what it did not do, and a failed check for its code and no figure', () => {
    expect(agentCheckedListItemSchema.safeParse({ ...completed([]), state: 'partial' }).success).toBe(false);
    expect(agentCheckedListItemSchema.safeParse({ ...completed([]), state: 'partial', notDone: ['page-limit'] }).success).toBe(true);
    expect(agentCheckedListItemSchema.safeParse({ ...completed([]), notDone: ['page-limit'] }).success).toBe(false);
    expect(agentCheckedListItemSchema.safeParse({ ...completed([]), state: 'partial', notDone: ['left-out'] }).success).toBe(false);
    expect(agentCheckedListItemSchema.safeParse({ ...completed([]), state: 'failed', failure: 'unexpected-error' }).success).toBe(true);
    expect(agentCheckedListItemSchema.safeParse({ ...completed([VALID.read]), state: 'failed', failure: 'unexpected-error' }).success).toBe(false);
    expect(agentCheckedListItemSchema.safeParse({ ...completed([]), state: 'failed', failure: 'not-a-code' }).success).toBe(false);
    expect(agentCheckedListItemSchema.safeParse({ ...completed([]), state: 'failed' }).success).toBe(false);
    expect(agentCheckedListItemSchema.safeParse({ ...completed([VALID.read]), state: 'not-run', reason: 'not-mapped' }).success).toBe(false);
  });

  it('takes the dates the flow summary read on a flow summary that read only, and only the one window', () => {
    const flow = { ...completed([]), checkId: 'flow-summary' };
    expect(agentCheckedListItemSchema.safeParse({ ...flow, flowWindow: 'all-dates' }).success).toBe(true);
    expect(agentCheckedListItemSchema.safeParse({ ...flow, state: 'partial', notDone: ['read-budget'], flowWindow: 'all-dates' }).success).toBe(true);
    expect(agentCheckedListItemSchema.safeParse({ ...flow, state: 'not-run', reason: 'not-reached', reasonClass: 'execution', flowWindow: 'all-dates' }).success).toBe(false);
    expect(agentCheckedListItemSchema.safeParse({ ...flow, state: 'failed', failure: 'deadline', flowWindow: 'all-dates' }).success).toBe(false);
    expect(agentCheckedListItemSchema.safeParse(flow).success).toBe(true);
    expect(agentCheckedListItemSchema.safeParse({ ...flow, flowWindow: 'last-30-days' }).success).toBe(false);
    expect(agentCheckedListItemSchema.safeParse({ ...completed([]), flowWindow: 'all-dates' }).success).toBe(false);
  });

  it('takes counts by state only when they are the items\' own', () => {
    const list = (counts: object) => ({ runId: '0192f000-0000-7000-8000-0000000000c1', runState: 'finished', planVersion: 'plan.1', counts, items: [completed([VALID.read]), completed([])] });
    expect(agentCheckedListResponseSchema.safeParse(list({ completed: 2 })).success).toBe(true);
    expect(agentCheckedListResponseSchema.safeParse(list({ completed: 3 })).success).toBe(false);
    expect(agentCheckedListResponseSchema.safeParse(list({ completed: 2, failed: 0 })).success).toBe(false);
    expect(agentCheckedListResponseSchema.safeParse(list({ completed: 2, steps: 6 })).success).toBe(false);
  });
});
