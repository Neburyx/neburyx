import { createReadDispatch, createRunBudget, READS, type Budget } from '@neburyx-kit/agent-kit';
import type { AskRun } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createGateReader } from './gate-reader.js';
import { never, operations, optionsOf, recordingGate, type GateScript } from './testing/gate-reader-support.js';

const ref = { entityType: 'Item', stableId: 'a-1' };

/** The adapter under the library's typed dispatch with a configured test budget of `reads`, counting every spend and every gate call. */
function turn(limit: number, script: GateScript = {}, over: Parameters<typeof optionsOf>[1] = {}) {
  const { gate, calls } = recordingGate(script);
  const run = createRunBudget({ [READS]: limit });
  const spends: string[] = [];
  const budget: Budget = { spend: (dimension, amount) => (spends.push(dimension), run.spend(dimension, amount)) };
  const dispatch = createReadDispatch({ operations: operations().map((operation) => operation.descriptor), reader: createGateReader(optionsOf(gate, over)), budget, signal: never, bindings: { expand: { operation: 'expand' }, entity: { operation: 'entity' } } });
  return { dispatch, calls, spends };
}

describe('every read is charged once, by the dispatch above the adapter', () => {
  it('charges a successful read one unit and makes one gate call', async () => {
    const { dispatch, calls, spends } = turn(3);
    expect((await dispatch.readThrough('entity', { ref })).status).toBe('ok');
    expect(spends).toEqual([READS]);
    expect(calls.runs).toHaveLength(1);
  });

  it('charges a gate failure and a heavy attempt one unit each (a heavy attempt spends a unit)', async () => {
    const failing = turn(3, { run: () => Promise.reject(new Error('boom')) });
    expect(await failing.dispatch.readThrough('entity', { ref })).toEqual({ status: 'failed', code: 'unavailable' });
    expect(failing.spends).toEqual([READS]);
    const heavy = turn(3, { run: (): AskRun => ({ status: 'ok', result: { templateId: 'linked-entities', result: { status: 'heavy' } } as never }) });
    expect((await heavy.dispatch.readThrough('expand', { ref })).status).toBe('partial');
    expect(heavy.spends).toEqual([READS]);
  });

  it('charges a verified continuation one unit and runs it with continue', async () => {
    const { dispatch, calls, spends } = turn(3, {}, { continuation: { verify: () => true } });
    await dispatch.readThrough('expand', { ref }, { continuation: 'token-1' });
    expect(spends).toEqual([READS]);
    expect(calls.runs.map((run) => run.continuing)).toEqual([true]);
  });

  it('makes no gate call once the budget is exhausted', async () => {
    const { dispatch, calls } = turn(1);
    await dispatch.readThrough('entity', { ref });
    const refused = await dispatch.readThrough('entity', { ref });
    expect(refused.status).toBe('refused');
    expect(calls.runs).toHaveLength(1);
  });

  it('charges nothing for a request the dispatch refuses before the reader is asked', async () => {
    const { dispatch, calls, spends } = turn(3);
    expect((await dispatch.readThrough('entity', { ref: 'not-a-ref' })).status).toBe('refused');
    expect(spends).toEqual([]);
    expect(calls.log).toEqual([]);
  });

  it('has no meter of its own: the reader reads the budget of nobody', () => {
    const { gate } = recordingGate();
    expect(Object.keys(createGateReader(optionsOf(gate)))).toEqual(['read']);
  });
});
