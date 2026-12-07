import type { AgentStepFinding, AuditEvent, AuditSink } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createAgentRuns, type RunDispatchContext, type RunHandle, type RunRemaining, type StartRequest, type StepAnswer } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS, type PlanDescriptor, type RunLimits } from './model.js';
import { createMemoryAgentRunStore } from './run-store.js';
import { rowEvidence } from './run-test-support.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const DESCRIPTOR: PlanDescriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }] };
const request = (): StartRequest => ({ principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } as unknown as AuditSink, askClassifier: undefined as never, caseSummarizer: undefined as never });
const call = { callId: 'c1', name: 'a_tool', args: {} };
const FINDING: AgentStepFinding = { kind: 'group', references: ['k-1-0'], partial: false, notDone: [], size: { quality: 'exact', value: 1 } };

/** A run whose dispatch charges each step `reads` reads and returns `keys` references, and gives the dispatch context to the test. */
function rig(limits: RunLimits, reads: number, keys: number, refusedAt?: number, options: { readonly repeat?: boolean; readonly analyses?: readonly string[]; readonly analysis?: { readonly outcome: 'ok' | 'partial' | 'refused' | 'failed'; readonly findings: number } } = {}) {
  const store = createMemoryAgentRunStore();
  const contexts: RunDispatchContext[] = [];
  let steps = 0;
  let spent = 0;
  const agent = createAgentRuns({
    store,
    runEvents: rowEvidence(store),
    durable: () => ({ record: async (_event: AuditEvent) => undefined }) as unknown as AuditSink,
    queue: () => undefined,
    resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }),
    createDispatch: (context) => {
      contexts.push(context);
      return {
        run: async () => {
          steps += 1;
          if (steps === refusedAt) return { text: 't', stepId: `step-${steps}`, outcome: 'refused' as const, entry: { tool: 'a_tool', kind: 'read' as const, coverage: [], cost: { reads: 0, pages: 0, rows: 0, timeMs: 0 }, references: [] }, references: [], findings: [] };
          spent += reads;
          const references = Array.from({ length: keys }, (_unused, index) => (options.repeat === true ? `k-${index}` : `k-${steps}-${index}`));
          if (options.analysis !== undefined) {
            // an analysis whose input read many rows: its count is its findings, never those rows
            const { outcome, findings } = options.analysis;
            const used = outcome === 'ok' || outcome === 'partial';
            return { text: 't', stepId: `step-${steps}`, outcome, entry: { tool: 'find_cycles', kind: 'analysis' as const, coverage: used ? ['exact' as const] : [], cost: { reads, pages: 1, rows: 500, timeMs: 1 }, references: used ? references : [] }, references: used ? references : [], findings: Array.from({ length: used ? findings : 0 }, () => FINDING) };
          }
          return { text: 't', stepId: `step-${steps}`, outcome: 'ok' as const, entry: { tool: 'a_tool', kind: 'read' as const, coverage: ['exact' as const], cost: { reads, pages: 1, rows: 1, timeMs: 1 }, references }, references, findings: steps === 1 ? [FINDING] : [] };
        },
        counts: () => ({ steps: steps - (refusedAt !== undefined && steps >= refusedAt ? 1 : 0), rows: steps, reads: spent, reached: undefined }),
        takeFailedStep: () => undefined,
        ...(options.analyses === undefined ? {} : { analyses: options.analyses }),
      };
    },
    limits,
    ownerId: 'owner-1',
  });
  return { agent, contexts, store };
}

async function ran(r: ReturnType<typeof rig>, plan: (run: RunHandle) => Promise<void>): Promise<void> {
  let failed: unknown;
  const started = await r.agent.start({ request: request(), investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: async (run) => {
    try {
      await plan(run);
    } catch (error) {
      failed = error;
    }
    return 'finished';
  } });
  if (!started.ok) throw new Error(`start ${started.code}`);
  await started.settled;
  if (failed !== undefined) throw failed;
}

describe('the answer of a step', () => {
  it('carries the references the step recorded and its findings, and nothing for a refused step', async () => {
    const answers: StepAnswer[] = [];
    await ran(rig(DEFAULT_RUN_LIMITS, 1, 2), async (run) => {
      answers.push(await run.step('look', call));
      answers.push(await run.step('invented-key', call));
    });
    expect(answers[0]).toMatchObject({ ok: true, references: ['k-1-0', 'k-1-1'], findings: [FINDING] });
    expect(answers[1]).toEqual({ ok: false, code: 'undeclared-key' });
  });
});

describe('what a run has left', () => {
  it('is its limits less what its steps were charged, read, entry and reference alike, and the dispatch is given the same references left', async () => {
    const limits: RunLimits = { ...DEFAULT_RUN_LIMITS, reads: 40, steps: 20, references: 2_000 };
    const r = rig(limits, 6, 51);
    const seen: { remaining: RunRemaining; dispatch: number }[] = [];
    await ran(r, async (run) => {
      for (let index = 0; index < 3; index += 1) {
        await run.step('look', call);
        seen.push({ remaining: run.remaining(), dispatch: r.contexts[0]?.referencesLeft() ?? -1 });
      }
    });
    expect(seen).toEqual([1, 2, 3].map((done) => ({ remaining: { reads: 40 - 6 * done, entries: 20 - done, references: 2_000 - 51 * done, held: 51 * done, analyses: [] }, dispatch: 2_000 - 51 * done })));
  });

  it('counts a refused step\'s entry, and nothing else of it', async () => {
    const r = rig({ ...DEFAULT_RUN_LIMITS, reads: 40, steps: 20, references: 2_000 }, 6, 51, 2);
    const seen: RunRemaining[] = [];
    await ran(r, async (run) => {
      for (let index = 0; index < 3; index += 1) {
        await run.step('look', call);
        seen.push(run.remaining());
      }
    });
    expect(seen).toEqual([{ reads: 34, entries: 19, references: 1_949, held: 51, analyses: [] }, { reads: 34, entries: 18, references: 1_949, held: 51, analyses: [] }, { reads: 28, entries: 17, references: 1_898, held: 102, analyses: [] }]);
  });

  it('holds each distinct key once, however many entries name it, and lists the analyses the dispatch installed', async () => {
    const r = rig({ ...DEFAULT_RUN_LIMITS, references: 2_000 }, 1, 3, undefined, { repeat: true, analyses: ['find_cycles'] });
    let left: RunRemaining | undefined;
    await ran(r, async (run) => {
      await run.step('look', call);
      await run.step('look', call);
      left = run.remaining();
    });
    expect(left).toMatchObject({ references: 2_000 - 2 * 3, held: 3, analyses: ['find_cycles'] });
  });

  it('is never below none', async () => {
    const r = rig({ ...DEFAULT_RUN_LIMITS, reads: 5 }, 6, 0);
    let left: RunRemaining | undefined;
    await ran(r, async (run) => {
      await run.step('look', call);
      left = run.remaining();
    });
    expect(left?.reads).toBe(0);
  });
});

describe('the count of an analysis step', () => {
  const countOf = async (analysis: { readonly outcome: 'ok' | 'partial' | 'refused' | 'failed'; readonly findings: number }) => {
    const r = rig(DEFAULT_RUN_LIMITS, 1, 1, undefined, { analysis });
    await ran(r, async (run) => {
      await run.step('look', call);
    });
    const [row] = [...r.store.rows.values()];
    return row?.summary.find((entry) => entry.key === 'look')?.count;
  };

  it('is absent for a refused or failed analysis: nothing was counted (failure cases first)', async () => {
    expect(await countOf({ outcome: 'refused', findings: 0 })).toBeUndefined();
    expect(await countOf({ outcome: 'failed', findings: 0 })).toBeUndefined();
  });

  it('is its findings, never the rows its input read: a measured zero is exact, a partial result a lower bound', async () => {
    expect(await countOf({ outcome: 'ok', findings: 0 })).toEqual({ quality: 'exact', value: 0 });
    expect(await countOf({ outcome: 'ok', findings: 3 })).toEqual({ quality: 'exact', value: 3 });
    expect(await countOf({ outcome: 'partial', findings: 2 })).toEqual({ quality: 'lowerBound', value: 2 });
  });
});
