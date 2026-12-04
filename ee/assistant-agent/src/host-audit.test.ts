import { parseAuditDetail, ExtensionRefusal } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { ELEMENT, hostRig } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const call = (name: string, args: Record<string, unknown>) => ({ callId: 'c-1', name, args });
const valid = { entities: [ELEMENT], relationships: [] };
const stepsOf = (events: readonly { readonly detail?: unknown }[]) => events.map((event) => parseAuditDetail(event.detail).step);
const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;

describe('the events of the host dispatch', () => {
  it('links the step ID of a result to the step ID of its event', async () => {
    const { dispatch, events } = hostRig();
    const { stepId } = await dispatch.run({ callId: 'c-1', name: 'get_elements', args: { entities: [ELEMENT], relationships: [] } }, control());
    expect(stepsOf(events).map((step) => step?.stepId)).toEqual([stepId]);
  });

  it('records the cost of a read, the registered operation and the parameters by hash, never a value', async () => {
    const { dispatch, events } = hostRig();
    await dispatch.dispatch({ callId: 'c-1', name: 'get_elements', args: { entities: [ELEMENT], relationships: [] } }, control());
    const [step] = stepsOf(events);
    expect(step).toMatchObject({ kind: 'read', operation: 'get_elements', outcome: 'ok', cost: { reads: 1, pages: 1, rows: 1 } });
    expect(step?.parameters?.map((parameter) => parameter.name)).toEqual(['entities', 'relationships']);
    expect(JSON.stringify(events)).not.toContain('a-1');
  });

  it('names the fields, never the values, of a call refused as invalid', async () => {
    const { dispatch, events } = hostRig();
    await dispatch.dispatch({ callId: 'c-1', name: 'get_elements', args: { entities: 'SENTINEL-VALUE', relationships: [], actor: 'SENTINEL-ACTOR' } }, control());
    expect(stepsOf(events)[0]).toMatchObject({ outcome: 'invalid-arguments', fields: expect.arrayContaining(['entities', 'actor']), cost: { reads: 0 } });
    expect(JSON.stringify(events)).not.toContain('SENTINEL');
  });

  it('returns no result and stores nothing of the step when its event cannot be written, whether the writer rejects or is not attached', async () => {
    for (const writer of ['rejects', 'none'] as const) {
      const { dispatch, events } = hostRig({}, {}, writer);
      const done = dispatch.dispatch({ callId: 'c-1', name: 'get_elements', args: { entities: [ELEMENT], relationships: [] } }, control());
      await expect(done).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
      expect(events).toHaveLength(0);
    }
  });
});
