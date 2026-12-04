import { parseAuditDetail } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { recordStepCounts, type HostTool } from './host-dispatch.js';
import { hostRig } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });

function counting(settled: boolean[], work: () => void = () => undefined): HostTool {
  return {
    kind: 'screening',
    settled: (recorded) => void settled.push(recorded),
    lists: [{ listId: 'list-one', sha256: 'c'.repeat(64) }],
    implementation: {
      descriptor: { name: 'tally', version: '1.0.0', kind: 'screening', costClass: 'low', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object', properties: { done: { type: 'boolean' } }, required: ['done'], additionalProperties: false } },
      description: 'Tallies.',
      schema: z.strictObject({}),
      run: () => {
        recordStepCounts({ screened: 3, matched: 1 }, ['exact', 'lowerBound']);
        work();
        return Promise.resolve({ status: 'ok', output: { done: true }, citations: [] });
      },
    },
  };
}

describe('the counts a tool adds to the event of its step', () => {
  it('go to the event by name with their qualities and never into the text the model reads', async () => {
    const settled: boolean[] = [];
    const { dispatch, events } = hostRig();
    dispatch.addTool(counting(settled));
    const text = await dispatch.dispatch({ callId: 'c-1', name: 'tally', args: {} }, control());
    expect(text).not.toMatch(/screened|matched|lowerBound/);
    const step = parseAuditDetail(events[0]?.detail).step;
    expect(step?.parameters).toEqual(expect.arrayContaining([{ name: 'screened', count: 3 }, { name: 'matched', count: 1 }]));
    expect(step?.coverage).toEqual(['exact', 'lowerBound']);
    expect(step?.lists).toEqual([{ listId: 'list-one', sha256: 'c'.repeat(64) }]);
  });

  it('do nothing outside a step', () => {
    expect(() => recordStepCounts({ screened: 1 })).not.toThrow();
  });
});

describe('the tool is told whether its step was recorded', () => {
  it('after the event of the step is stored: recorded', async () => {
    const settled: boolean[] = [];
    const { dispatch, events } = hostRig();
    dispatch.addTool(counting(settled, () => expect(events).toHaveLength(0)));
    await dispatch.dispatch({ callId: 'c-1', name: 'tally', args: {} }, control());
    expect(settled).toEqual([true]);
    expect(events).toHaveLength(1);
  });

  it('when the event cannot be stored: not recorded, and the step is refused', async () => {
    const settled: boolean[] = [];
    const { dispatch } = hostRig({}, {}, 'rejects');
    dispatch.addTool(counting(settled));
    await expect(dispatch.dispatch({ callId: 'c-1', name: 'tally', args: {} }, control())).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(settled).toEqual([false]);
  });

  it('when the tool ends in an error: not recorded', async () => {
    const settled: boolean[] = [];
    const { dispatch } = hostRig();
    dispatch.addTool(counting(settled, () => {
      throw new Error('boom');
    }));
    await expect(dispatch.dispatch({ callId: 'c-1', name: 'tally', args: {} }, control())).rejects.toThrow('boom');
    expect(settled).toEqual([false]);
  });

  it('is not asked for a step that was refused before the tool ran', async () => {
    const settled: boolean[] = [];
    const { dispatch } = hostRig();
    dispatch.addTool(counting(settled));
    await dispatch.dispatch({ callId: 'c-1', name: 'tally', args: { extra: 1 } }, control());
    expect(settled).toEqual([]);
  });
});
