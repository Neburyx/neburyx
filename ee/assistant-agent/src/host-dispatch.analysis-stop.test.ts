import { parseAuditDetail } from '@neburyx/contracts';
import type { ToolResult } from '@neburyx-kit/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { HostTool } from './host-dispatch.js';
import { hostRig } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;

/** An analysis whose run does what the test says, as the starter analysis tools do: a result, or an error. */
function analysis(run: () => Promise<ToolResult>): HostTool {
  return {
    kind: 'analysis',
    implementation: {
      descriptor: { name: 'analyse', version: '1.0.0', kind: 'analysis', costClass: 'low', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object', properties: {}, additionalProperties: false } },
      description: 'Analyses.',
      schema: z.strictObject({}),
      run,
    },
  };
}

/** The two stops of a turn: the request cancelled by the run's Cancel, and the turn's time spent. */
const STOPS = [
  { name: 'Cancel', outcome: 'cancelled', rig: () => { const request = new AbortController(); return { ...hostRig({ signal: request.signal }), stop: () => request.abort('cancel') }; } },
  { name: 'the turn\'s deadline', outcome: 'deadline', rig: () => { const deadline = new AbortController(); return { ...hostRig({}, { deadline: deadline.signal }), stop: () => deadline.abort() }; } },
] as const;

describe.each(STOPS)('an analysis that $name stopped after its step began', (stop) => {
  it('records its one step by the turn\'s reason, not as refused, and the model reads the tool\'s own result', async () => {
    const rig = stop.rig();
    rig.dispatch.addTool(analysis(async () => (rig.stop(), { status: 'refused', code: stop.outcome })));
    const ran = await rig.dispatch.run({ callId: 'c', name: 'analyse', args: {} }, control());
    expect(ran.outcome).toBe(stop.outcome);
    expect(JSON.parse(ran.text.split('\n')[0] ?? '')).toEqual({ status: 'refused', code: stop.outcome });
    expect(rig.events).toHaveLength(1);
    expect(rig.events[0]?.result).toBe('partial');
    expect(stepOf(rig.events[0])).toMatchObject({ kind: 'analysis', outcome: stop.outcome, codes: [stop.outcome] });
    expect(ran.entry.codes).toEqual([stop.outcome]);
  });

  it('records the same when the step ends by an error while it runs', async () => {
    const rig = stop.rig();
    rig.dispatch.addTool(analysis(() => (rig.stop(), Promise.reject(new Error('stopped')))));
    await expect(rig.dispatch.run({ callId: 'c', name: 'analyse', args: {} }, control())).rejects.toThrow('stopped');
    expect(rig.events).toHaveLength(1);
    expect(stepOf(rig.events[0])).toMatchObject({ kind: 'analysis', outcome: stop.outcome, codes: [stop.outcome] });
  });

  it('keeps the audit failure when the stopped step cannot be written', async () => {
    const request = new AbortController();
    const rig = hostRig({ signal: request.signal }, {}, 'rejects');
    rig.dispatch.addTool(analysis(async () => (request.abort('cancel'), { status: 'refused', code: 'cancelled' })));
    await expect(rig.dispatch.run({ callId: 'c', name: 'analyse', args: {} }, control())).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });
});

describe('an analysis refused while the turn still runs', () => {
  it('stays refused with the library\'s code when its own deadline or a limit was reached', async () => {
    for (const code of ['deadline', 'cancelled', 'limit-elements']) {
      const rig = hostRig();
      rig.dispatch.addTool(analysis(async () => ({ status: 'refused', code })));
      const ran = await rig.dispatch.run({ callId: 'c', name: 'analyse', args: {} }, control());
      expect(ran.outcome).toBe('refused');
      expect(stepOf(rig.events[0])).toMatchObject({ outcome: 'refused', codes: [code] });
    }
  });
});

describe('an analysis called after the turn had stopped', () => {
  it('is refused after a Cancel and over the time ceiling after the deadline, before anything runs', async () => {
    let ran = 0;
    const counted = analysis(async () => ((ran += 1), { status: 'refused', code: 'cancelled' }));
    const request = new AbortController();
    request.abort('cancel');
    const cancelled = hostRig({ signal: request.signal });
    cancelled.dispatch.addTool(counted);
    expect((await cancelled.dispatch.run({ callId: 'c', name: 'analyse', args: {} }, control())).outcome).toBe('refused');
    expect(stepOf(cancelled.events[0])).toMatchObject({ outcome: 'refused', codes: ['cancelled'] });
    const deadline = new AbortController();
    deadline.abort();
    const timed = hostRig({}, { deadline: deadline.signal });
    timed.dispatch.addTool(counted);
    expect(await timed.dispatch.run({ callId: 'c', name: 'analyse', args: {} }, control())).toMatchObject({ outcome: 'over-ceiling', ceiling: 'time' });
    expect(ran).toBe(0);
  });
});
